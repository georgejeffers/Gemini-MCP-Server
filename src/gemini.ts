import { ContinuationInterruptedError, GoogleGenAI, type Interactions } from '@google/genai';
import type { ServerContext } from '@modelcontextprotocol/server';
import { apiKey } from './config.ts';
import { redact } from './redact.ts';

type Request = Omit<
  Interactions.InteractionCreateParams.CreateModelInteractionParamsNonStreaming,
  'store' | 'stream' | 'background'
>;

export interface Reply {
  steps: Interactions.Step[];
  /** Content blocks of the final output, without thoughts or tool steps. */
  output: Interactions.Content[];
  text: string;
  /** Set if Gemini stopped before it finished. */
  cutOff?: { reason: string; atLimit: boolean };
}

// Google advises at least 300 s for large images; long reasoning can take longer.
const TIMEOUT_MS = 10 * 60 * 1000;
const PROGRESS_INTERVAL_MS = 10 * 1000;
const MAY_BE_BILLED = 'The call may have been billed, so ask the user before repeating an expensive one.';

/** One client per request, so that its fetch can carry that request's signal. */
function createClient(signal: AbortSignal): GoogleGenAI {
  return new GoogleGenAI({
    apiKey,
    // Set explicitly so a Vertex AI setup in the user's shell cannot redirect requests.
    vertexai: false,
    httpOptions: {
      // 8K images, "-latest" aliases and some preview models exist only on v1beta.
      apiVersion: 'v1beta',
      // @google/genai 3.12.0 puts the signal and dispatcher on a Request, then clones it. Node 22 drops
      // the dispatcher from the clone, and the signal stops working once the original is garbage collected.
      // Passing both to fetch itself avoids that.
      fetch: (input, init) =>
        fetch(input, {
          ...init,
          signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal,
          dispatcher: patientDispatcher,
        } as RequestInit),
    },
  });
}

/** Node's fetch gives up after 300 s without data. This turns that off and keeps the rest, such as proxies. */
const patientDispatcher = {
  dispatch(options: object, handler: object): boolean {
    const node = (globalThis as any)[Symbol.for('undici.globalDispatcher.1')];
    return node.dispatch({ ...options, headersTimeout: 0, bodyTimeout: 0 }, handler);
  },
};

function checkApiKey(): void {
  if (!apiKey) {
    throw new Error(
      'GEMINI_API_KEY is not set, so no request was sent. Create a key at https://aistudio.google.com/apikey, add it to the "env" of this server in the MCP client configuration, then restart the client.',
    );
  }
  if (!/^[\x21-\x7e]+$/.test(apiKey)) {
    throw new Error(
      'GEMINI_API_KEY contains a space, line break or other character that no key has, so no request was sent. Paste the key again in the MCP client configuration, then restart the client.',
    );
  }
}

/** Sends one request to Gemini. Throws an Error whose message tells the caller what to do next. */
export async function ask(ctx: ServerContext, request: Request): Promise<Reply> {
  checkApiKey();
  let interrupted: string | undefined;
  const interaction = await whileWaiting(ctx, async (signal) => {
    const ai = createClient(signal);
    const reasonFor = (error: unknown) =>
      signal.aborted ? (signal.reason as Error).message : explain(error, String(request.model), ai);
    try {
      return await ai.interactions.create(
        // Interactions are stored at Google for up to 55 days unless store is false.
        { ...request, store: false },
        {
          // Only these two codes mean Google did not run the request, so a retry cannot be billed twice.
          retries: { strategy: 'attempt-count-backoff', maxRetries: 2, retryConnectionErrors: false },
          retry_codes: ['429', '503'],
        },
      );
    } catch (error) {
      // Long answers take several requests. If a later one fails, keep what the earlier ones returned.
      if (error instanceof ContinuationInterruptedError && error.partialInteraction) {
        interrupted = await reasonFor(error.cause);
        return error.partialInteraction as Interactions.Interaction;
      }
      throw new Error(await reasonFor(error), { cause: error });
    }
  });

  const steps = interaction.steps ?? [];
  const output = steps.flatMap((step) => (step.type === 'model_output' ? (step.content ?? []) : []));
  const reply: Reply = {
    steps,
    output,
    text: output.map((part) => (part.type === 'text' ? (part.text ?? '') : '')).join(''),
  };
  if (interrupted) {
    reply.cutOff = { reason: `Gemini was interrupted partway. ${interrupted}`, atLimit: false };
  } else if (interaction.status === 'incomplete') {
    reply.cutOff = { reason: 'Gemini reached its output limit.', atLimit: true };
  } else if (interaction.status !== 'completed') {
    const details = interaction.errors?.map((e) => e.message ?? e.code).join('; ');
    reply.cutOff = {
      reason: `Gemini ended the request with status "${interaction.status}"${details ? `: ${details}` : '.'}`,
      atLimit: false,
    };
  }
  return reply;
}

/** Tells the caller that a text reply is incomplete, and why. */
export function cutOffNotice({ cutOff }: Reply): string[] {
  if (!cutOff) return [];
  const advice = cutOff.atLimit ? ' Raise maxOutputTokens or lower thinkingLevel to get more.' : '';
  return [`[Truncated: this reply is incomplete. ${cutOff.reason}${advice}]`];
}

export function emptyReplyError({ cutOff }: Reply): Error {
  if (!cutOff) return new Error('Gemini returned no text. Rephrase the prompt or try another model.');
  return new Error(
    cutOff.atLimit
      ? `Gemini used its whole output limit on thinking and returned no text. Raise maxOutputTokens (thinking counts towards it) or lower thinkingLevel. ${MAY_BE_BILLED}`
      : `${cutOff.reason} It returned no text.`,
  );
}

/** Runs a request with a signal that fires when the client cancels or time runs out. */
async function whileWaiting<T>(ctx: ServerContext, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const { signal: cancelled, _meta } = ctx.mcpReq;
  // A chat turn may be cancelled while it waits for the one before it.
  cancelled.throwIfAborted();
  const stop = new AbortController();
  const cancel = () => stop.abort(new Error('Cancelled by the client.'));
  cancelled.addEventListener('abort', cancel);
  const deadline = setTimeout(() => {
    stop.abort(
      new Error(
        `Gemini did not answer within ${TIMEOUT_MS / 60_000} minutes. ${MAY_BE_BILLED} A lower thinkingLevel, a smaller imageSize or a faster model takes less time.`,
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
    return await run(stop.signal);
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

async function explain(error: unknown, model: string, ai: GoogleGenAI): Promise<string> {
  const { status, code, message } = parseApiError(error);

  if (status === undefined || status < 400) {
    return neverConnected(error)
      ? `Could not reach the Gemini API, so nothing was sent: ${message} Check the network connection, then try again.`
      : `The connection to Gemini failed before a usable reply arrived: ${message} ${MAY_BE_BILLED}`;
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
    return `Gemini model "${model}" was not found: ${message} It may be retired or not open to this key.${await listModels(ai)}`;
  }
  if (status === 429) {
    return `Gemini rate limit or quota reached: ${message} Wait before trying again, or use another model.`;
  }
  if (status >= 500) {
    return `The Gemini API failed (HTTP ${status}): ${message} This is usually temporary; try again shortly.`;
  }
  return `Gemini rejected the request (HTTP ${status}): ${message}`;
}

const CONNECT_ERRORS = new Set([
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNREFUSED',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
]);

function neverConnected(error: unknown): boolean {
  for (let e = error as { code?: string; cause?: unknown } | undefined; e; e = e.cause as typeof e) {
    if (e.code && CONNECT_ERRORS.has(e.code)) return true;
  }
  return false;
}

/**
 * The Interactions API sends {error: {code, message}}. Google's API gateway, which
 * rejects bad keys, sends the same object wrapped in an array.
 */
function parseApiError(error: unknown): { status?: number; code?: string; message: string } {
  const { status, body, message } = error as { status?: number; body?: string; message: string };
  try {
    const parsed = JSON.parse(body ?? '');
    const detail = (Array.isArray(parsed) ? parsed[0] : parsed).error;
    if (typeof detail.message === 'string') return { status, code: String(detail.code), message: detail.message };
  } catch {
    // Not the documented shape, for example an HTML page from a proxy.
  }
  return { status, message: redact(message).slice(0, 500) };
}

async function listModels(ai: GoogleGenAI): Promise<string> {
  try {
    const models = await ai.models.list({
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
