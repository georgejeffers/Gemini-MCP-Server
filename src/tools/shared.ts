import * as z from 'zod';
import { textModel } from '../config.ts';

// A string, not an enum: Google retires and adds models every few months.
export const modelId = z
  .string()
  .regex(/^[a-z0-9][a-z0-9._-]*$/i, 'Use a bare model ID such as "gemini-helium", without "models/"');

export const TEXT_MODELS =
  'Examples: gemini-helium (general purpose), gemini-4-neon or gemini-4-carbon (hardest problems, slower and dearer), gemini-3.5-flash-lite (fast and cheap). Any current Gemini API model ID works.';

export const thinkingLevel = z
  .enum(['minimal', 'low', 'medium', 'high', 'xhigh'])
  .optional()
  .describe(
    'How much Gemini reasons before answering. Lower is faster and cheaper. Omit for the model\'s default ("high" on gemini-helium). Not every model accepts every level.',
  );

export const generationInputs = {
  model: modelId.default(textModel).describe(`Gemini model ID. ${TEXT_MODELS}`),
  thinkingLevel,
  temperature: z
    .number()
    .min(0)
    .max(2)
    .optional()
    .describe('Leave unset. Gemini 3.5 and newer models ignore it; only older models use it.'),
  maxOutputTokens: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe('Hard limit on output tokens, including thinking, so a small value can leave no room for an answer. Usually best left unset.'),
};

export function generationConfig(input: {
  thinkingLevel?: z.infer<typeof thinkingLevel>;
  temperature?: number;
  maxOutputTokens?: number;
}) {
  return {
    thinking_level: input.thinkingLevel,
    temperature: input.temperature,
    max_output_tokens: input.maxOutputTokens,
  };
}

/**
 * Every tool sends its input to Google and uses paid quota, so none claims to be
 * read-only: hosts may run read-only tools without asking the user.
 */
export const annotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
};

export const textBlock = (text: string) => ({ type: 'text' as const, text });
