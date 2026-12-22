import type { Interactions } from '@google/genai';
import type { McpServer, ServerContext } from '@modelcontextprotocol/server';
import * as z from 'zod';
import { textModel } from '../config.ts';
import { ask, cutOffNotice, emptyReplyError } from '../gemini.ts';
import { annotations, generationConfig, generationInputs, modelId, TEXT_MODELS } from './shared.ts';

interface Session {
  model: string;
  systemInstruction?: string;
  history: Interactions.Step[];
  turnCount: number;
  /** Settles when the latest turn does, so parallel calls to one session run in order. */
  lastTurn: Promise<unknown>;
}

type Turn = Parameters<typeof generationConfig>[0] & {
  message: string;
  model?: string;
  systemInstruction?: string;
};

const MAX_SESSIONS = 100;
// In order of use, least recent first.
const sessions = new Map<string, Session>();

function remember(id: string, session: Session): void {
  sessions.delete(id);
  sessions.set(id, session);
  if (sessions.size > MAX_SESSIONS) sessions.delete(sessions.keys().next().value!);
}

/** Runs one turn. The session changes only if Gemini replies. */
async function send(ctx: ServerContext, session: Session, turn: Turn) {
  const model = turn.model ?? session.model;
  const systemInstruction = turn.systemInstruction ?? session.systemInstruction;
  const history: Interactions.Step[] = [
    ...session.history,
    { type: 'user_input', content: [{ type: 'text', text: turn.message }] },
  ];
  const reply = await ask(ctx, {
    model,
    input: history,
    system_instruction: systemInstruction,
    generation_config: generationConfig(turn),
  });
  if (!reply.text) throw emptyReplyError(reply);

  // Thought steps carry signatures and must be sent back unchanged.
  session.history = [...history, ...reply.steps];
  session.model = model;
  session.systemInstruction = systemInstruction;
  session.turnCount++;
  const [notice] = cutOffNotice(reply);
  return {
    response: reply.text,
    turnCount: session.turnCount,
    truncated: notice !== undefined,
    ...(notice && { notice }),
  };
}

export function registerChat(server: McpServer): void {
  server.registerTool(
    'chat',
    {
      title: 'Chat with Gemini',
      description:
        'Hold a multi-turn conversation with a Google Gemini model that remembers earlier turns. Omit sessionId to start; pass the returned sessionId to continue. ' +
        'Use it when follow-up questions are likely; for a single question use generate_text. Gemini sees only the messages sent here, not this conversation, local files or the web. ' +
        `Sessions live in this server's memory: they end when it restarts, and only the ${MAX_SESSIONS} most recently used are kept.`,
      inputSchema: z.strictObject({
        message: z.string().min(1).describe('The next message to Gemini'),
        sessionId: z
          .string()
          .optional()
          .describe('sessionId from an earlier chat result. Omit it to start a new conversation'),
        ...generationInputs,
        model: modelId
          .optional()
          .describe(
            `Gemini model ID. Defaults to ${textModel} for a new session and to the session's model after that; a new value applies from this turn on. ${TEXT_MODELS}`,
          ),
        systemInstruction: z
          .string()
          .optional()
          .describe('Role, tone or format rules. Kept for the whole session; a new value applies from this turn on'),
      }),
      outputSchema: z.object({
        sessionId: z.string().describe('Pass this to continue the conversation'),
        response: z.string().describe("Gemini's reply"),
        turnCount: z.number().describe('Completed turns in this session'),
        truncated: z.boolean().describe('True if the reply is incomplete'),
        notice: z.string().optional().describe('Why the reply is incomplete and what to do'),
      }),
      annotations,
    },
    async ({ sessionId, ...turn }, ctx) => {
      const existing = sessionId ? sessions.get(sessionId) : undefined;
      if (sessionId && !existing) {
        throw new Error(
          `No chat session "${sessionId}". Sessions end when the server restarts. Call chat without sessionId to start again, and repeat any context Gemini needs.`,
        );
      }

      const id = sessionId ?? crypto.randomUUID();
      const session = existing ?? { model: textModel, history: [], turnCount: 0, lastTurn: Promise.resolve() };
      const result = session.lastTurn.then(() => send(ctx, session, turn));
      session.lastTurn = result.catch(() => {});

      const structuredContent = { sessionId: id, ...(await result) };
      remember(id, session);
      return {
        structuredContent,
        content: [{ type: 'text', text: JSON.stringify(structuredContent, null, 2) }],
      };
    },
  );
}
