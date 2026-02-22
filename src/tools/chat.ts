import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { GoogleGenAI } from '@google/genai';
import { z } from 'zod';
import { TextModel } from '../types.js';
import { formatToolError } from '../utils/errors.js';
import { generateSessionId, getSession, storeSession } from '../gemini-client.js';

export function register(server: McpServer, ai: GoogleGenAI): void {
  server.registerTool(
    'chat',
    {
      title: 'Chat',
      description: 'Multi-turn conversation with session management. Omit sessionId to start a new session; include it to continue an existing one.',
      inputSchema: {
        message: z.string().min(1).describe('The message to send'),
        sessionId: z.string().optional().describe('Session ID from a previous response to continue that conversation'),
        model: TextModel.default('gemini-2.5-flash').describe('Gemini model to use'),
        systemInstruction: z.string().optional().describe('System instruction (only applied when starting a new session)'),
      },
      outputSchema: {
        sessionId: z.string().describe('Session ID for continuing this conversation'),
        response: z.string().describe('The model response text'),
        turnCount: z.number().describe('Number of turns in this session'),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: true,
      },
    },
    async ({ message, sessionId, model, systemInstruction }) => {
      try {
        let session = sessionId ? getSession(sessionId) : undefined;
        const id = session ? sessionId! : generateSessionId();

        if (!session) {
          const chat = ai.chats.create({
            model,
            config: systemInstruction ? { systemInstruction } : undefined,
          });
          session = { chat, turnCount: 0, lastActivity: Date.now() };
          storeSession(id, session);
        }

        const response = await session.chat.sendMessage({ message });
        session.turnCount++;
        session.lastActivity = Date.now();

        const result = {
          sessionId: id,
          response: response.text ?? '',
          turnCount: session.turnCount,
        };

        return {
          structuredContent: result,
          content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }],
        };
      } catch (error) {
        return formatToolError(error);
      }
    },
  );
}
