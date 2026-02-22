import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { GoogleGenAI } from '@google/genai';
import { z } from 'zod';
import { TextModel } from '../types.js';
import { formatToolError } from '../utils/errors.js';

export function register(server: McpServer, ai: GoogleGenAI): void {
  server.registerTool(
    'generate_text',
    {
      title: 'Generate Text',
      description: 'Generate text using Google Gemini models with configurable model, temperature, and system instructions.',
      inputSchema: {
        prompt: z.string().min(1).describe('The text prompt to send to Gemini'),
        model: TextModel.default('gemini-2.5-flash').describe('Gemini model to use'),
        temperature: z.number().min(0).max(2).optional().describe('Sampling temperature (0-2)'),
        maxOutputTokens: z.number().min(1).optional().describe('Maximum number of output tokens'),
        systemInstruction: z.string().optional().describe('System instruction to guide model behavior'),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: true,
      },
    },
    async ({ prompt, model, temperature, maxOutputTokens, systemInstruction }) => {
      try {
        const response = await ai.models.generateContent({
          model,
          contents: prompt,
          config: { temperature, maxOutputTokens, systemInstruction },
        });
        return { content: [{ type: 'text' as const, text: response.text ?? '' }] };
      } catch (error) {
        return formatToolError(error);
      }
    },
  );
}
