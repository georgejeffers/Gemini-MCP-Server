import { GoogleGenAI, type Interactions } from '@google/genai';
import type { ServerContext } from '@modelcontextprotocol/server';
import { apiKey } from './config.ts';

type Request = Omit<
  Interactions.InteractionCreateParams.CreateModelInteractionParamsNonStreaming,
  'store' | 'stream' | 'background'
>;

export interface Reply {
  steps: Interactions.Step[];
  /** Content blocks of the final output, without thoughts or tool steps. */
  output: Interactions.Content[];
  text: string;
  /** Gemini stopped at the output limit, so the reply may be cut off. */
  truncated: boolean;
}

// Google advises at least 300 s for large images; long reasoning can take longer.
const TIMEOUT_MS = 10 * 60 * 1000;
const PROGRESS_INTERVAL_MS = 10 * 1000;

export const TRUNCATED_NOTICE =
  '[Truncated: Gemini reached the output limit, so this reply is incomplete. Raise maxOutputTokens or lower thinkingLevel to get more.]';

let client: GoogleGenAI | undefined;

function getClient(): GoogleGenAI {
  if (!apiKey) {
    throw new Error(
      'GEMINI_API_KEY is not set, so no request was sent. Create a key at https://aistudio.google.com/apikey, add it to the "env" of this server in the MCP client configuration, then restart the client.',
    );
  }
  client ??= new GoogleGenAI({
    apiKey,
    // Set explicitly so a Vertex AI setup in the user's shell cannot redirect requests.
    vertexai: false,
    // 8K images, "-latest" aliases and some preview models exist only on v1beta.
    apiVersion: 'v1beta',
  });
  return client;
}

/** Sends one request to Gemini. Throws an Error whose message tells the caller what to do next. */
export async function ask(ctx: ServerContext, request: Request): Promise<Reply> {
  const ai = getClient();
  const interaction = await whileWaiting(ctx, async (signal) => {
    try {
      return await ai.interactions.create(
        // Interactions are stored at Google for up to 55 days unless store is false.
        { ...request, store: false },
        {
          fetch_options: { signal },
          // Only these two codes mean Google did not run the request, so a retry cannot be billed twice.
          retries: { strategy: 'attempt-count-backoff', maxRetries: 2, retryConnectionErrors: false },
          retry_codes: ['429', '503'],
        },
      );
    } catch (error) {
      throw new Error(await explain(error, String(request.model)), { cause: error });
    }
  });

  if (interaction.status !== 'completed' && interaction.status !== 'incomplete') {
    const reasons = interaction.errors?.map((e) => e.message ?? e.code).join('; ');
    throw new Error(`Gemini ended the request with status "${interaction.status}"${reasons ? `: ${reasons}` : ''}.`);
  }

  const steps = interaction.steps ?? [];
  const output = steps.flatMap((step) => (step.type === 'model_output' ? (step.content ?? []) : []));
  return {
    steps,
    output,
    text: output.map((part) => (part.type === 'text' ? part.text : '')).join(''),
    truncated: interaction.status === 'incomplete',
  };
}

export function emptyReplyError(reply: Reply): Error {
  return new Error(
    reply.truncated
      ? 'Gemini used its whole output limit on thinking and returned no text. Raise maxOutputTokens (thinking counts towards it) or lower thinkingLevel. The call was still billed.'
      : 'Gemini returned no text. Rephrase the prompt or try another model.',
  );
}

/**
 * Runs a request until it settles, the client cancels it or time runs out. This does not rely
 * on the SDK to stop: @google/genai 3.12.0 loses the signal once its Request copies are garbage
 * collected, after which neither cancelling nor its own timeout has any effect.
 */
async function whileWaiting<T>(ctx: ServerContext, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const { signal: cancelled, _meta } = ctx.mcpReq;
  // A chat turn may be cancelled while it waits for the one before it.
  cancelled.throwIfAborted();
  const stop = new AbortController();
  const stopped = new Promise<never>((_, reject) => {
    stop.signal.addEventListener('abort', () => reject(stop.signal.reason));
  });
  const cancel = () => stop.abort(new Error('Cancelled by the client.'));
  cancelled.addEventListener('abort', cancel);
  const deadline = setTimeout(() => {
    stop.abort(
      new Error(
        `Gemini did not answer within ${TIMEOUT_MS / 60_000} minutes. Try a lower thinkingLevel, a smaller imageSize or a faster model.`,
      ),
    );
  }, TIMEOUT_MS);

  // Many clients give up after 60 seconds without progress, though the call is still billed.
  let progress = 0;
  const progressToken = _meta?.progressToken;
  const heartbeat = setInterval(() => {
    if (progressToken === undefined) return;
    progress += PROGRESS_INTERVAL_MS / 1000;
    const params = { progressToken, progress, message: `Waiting for Gemini (${progress} s)` };
    ctx.mcpReq.notify({ method: 'notifications/progress', params }).catch(() => {});
  }, PROGRESS_INTERVAL_MS);

  try {
    return await Promise.race([run(stop.signal), stopped]);
  } finally {
    clearTimeout(deadline);
    clearInterval(heartbeat);
    cancelled.removeEventListener('abort', cancel);
  }
}

const BLOCKED_CODES = new Set([
  'safety',
  'jailbreak',
  'recitation',
  'language',
  'prohibited_content',
  'spii',
  'blocklist',
  'image_safety',
  'image_prohibited_content',
  'image_recitation',
  'image_other',
  'content_blocked',
]);

async function explain(error: unknown, model: string): Promise<string> {
  const { status, code, message } = parseApiError(error);

  if (status === undefined) {
    return `Could not reach the Gemini API: ${message}. Check the network connection, then try again.`;
  }
  if (code && BLOCKED_CODES.has(code)) {
    return `Gemini blocked this request (${code}): ${message} Change the prompt before trying again.`;
  }
  if (status === 401 || message.includes('API key')) {
    return `Google rejected GEMINI_API_KEY: ${message} The user needs to check the key in the MCP client configuration (keys: https://aistudio.google.com/apikey).`;
  }
  if (status === 402) {
    return `The Gemini account has no credit left: ${message} The user needs to add credit in Google AI Studio; retrying will not help.`;
  }
  if (status === 403) {
    return `Google denied access: ${message} The user needs to check the API key's permissions and the project's billing.`;
  }
  if (status === 404) {
    return `Gemini model "${model}" was not found: ${message} It may be retired or not open to this key.${await listModels()}`;
  }
  if (status === 429) {
    return `Gemini rate limit or quota reached: ${message} Wait before trying again, or use another model.`;
  }
  if (status >= 500) {
    return `The Gemini API failed (HTTP ${status}): ${message} This is usually temporary; try again shortly.`;
  }
  return `Gemini rejected the request (HTTP ${status}): ${message}`;
}

/**
 * The Interactions API sends {error: {code, message}}. Google's API gateway, which
 * rejects bad keys, sends the same object wrapped in an array.
 */
function parseApiError(error: unknown): { status?: number; code?: string; message: string } {
  const { status, body, message } = error as { status?: number; body?: string; message: string };
  if (status === undefined) return { message };
  try {
    const parsed = JSON.parse(body ?? '');
    const detail = (Array.isArray(parsed) ? parsed[0] : parsed).error;
    if (typeof detail.message === 'string') return { status, code: String(detail.code), message: detail.message };
  } catch {
    // Not the documented shape, for example an HTML page from a proxy.
  }
  return { status, message: message.slice(0, 500) };
}

async function listModels(): Promise<string> {
  try {
    const models = await getClient().models.list({
      config: { pageSize: 1000, httpOptions: { timeout: 10_000 } },
    });
    const ids = models.page
      .filter((m) => m.supportedActions?.includes('generateContent'))
      .map((m) => m.name?.replace('models/', ''));
    return ` Models available to this key: ${ids.join(', ')}.`;
  } catch {
    return ' See https://ai.google.dev/gemini-api/docs/models for current model IDs.';
  }
}
