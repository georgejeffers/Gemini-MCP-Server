import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod';
import { ask, emptyReplyError, TRUNCATED_NOTICE } from '../gemini.ts';
import { annotations, generationConfig, generationInputs, textBlock } from './shared.ts';

export function registerText(server: McpServer): void {
  server.registerTool(
    'generate_text',
    {
      title: 'Generate text with Gemini',
      description:
        'Send one prompt to a Google Gemini model and return its text reply. Use it when the user asks for Gemini by name or wants a second opinion from another model. ' +
        'Gemini sees only what you pass here: not this conversation, local files or the web, so include all the context it needs. ' +
        'For follow-up questions use chat, for current facts use generate_with_search, and for results that must be computed use code_execution.',
      inputSchema: z.object({
        prompt: z.string().min(1).describe('The complete prompt, including any text or code Gemini should work on'),
        systemInstruction: z
          .string()
          .optional()
          .describe('Role, tone or format rules, for example "Answer in one sentence"'),
        ...generationInputs,
      }),
      annotations,
    },
    async ({ prompt, systemInstruction, model, ...config }, ctx) => {
      const reply = await ask(ctx, {
        model,
        input: prompt,
        system_instruction: systemInstruction,
        generation_config: generationConfig(config),
      });
      if (!reply.text) throw emptyReplyError(reply);
      return { content: [textBlock(reply.text), ...(reply.truncated ? [textBlock(TRUNCATED_NOTICE)] : [])] };
    },
  );
}
