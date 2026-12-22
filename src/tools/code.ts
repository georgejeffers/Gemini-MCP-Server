import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod';
import { ask, cutOffNotice, emptyReplyError } from '../gemini.ts';
import { deliverImages, type Image, imagesIn } from '../images.ts';
import { annotations, generationConfig, generationInputs, textBlock } from './shared.ts';

const fence = (language: string, body: string) => `\`\`\`${language}\n${body.trimEnd()}\n\`\`\``;

export function registerCode(server: McpServer): void {
  server.registerTool(
    'code_execution',
    {
      title: 'Run Python with Gemini',
      description:
        "Describe a task; a Google Gemini model writes Python, runs it in Google's sandbox, and returns the code, its output and any Matplotlib charts. " +
        'Use it for calculations, data analysis or charts when you cannot run code yourself or the user asks for Gemini. ' +
        'It cannot reach local files, the network or this conversation, so put the data in the prompt. Python only, a fixed set of libraries (NumPy, pandas, SciPy, Matplotlib and others), 30 seconds per run. ' +
        'To run code on this computer, use another tool.',
      inputSchema: z.strictObject({
        prompt: z.string().min(1).describe('What to compute or plot, including the data'),
        ...generationInputs,
      }),
      annotations,
    },
    async ({ prompt, model, ...config }, ctx) => {
      const reply = await ask(ctx, {
        model,
        input: prompt,
        tools: [{ type: 'code_execution' }],
        generation_config: generationConfig(config),
      });

      const sections: string[] = [];
      const images: Image[] = [];
      let ranCode = false;
      for (const step of reply.steps) {
        if (step.type === 'model_output') {
          for (const part of step.content ?? []) if (part.type === 'text' && part.text) sections.push(part.text);
          images.push(...imagesIn(step.content ?? []));
        } else if (step.type === 'code_execution_call') {
          ranCode = true;
          sections.push(fence('python', step.arguments?.code ?? ''));
        } else if (step.type === 'code_execution_result') {
          const parts = Array.isArray(step.result) ? step.result : [{ type: 'text' as const, text: step.result ?? '' }];
          const text = parts.map((part) => (part.type === 'text' ? (part.text ?? '') : '')).join('');
          sections.push(`${step.is_error ? 'Execution failed' : 'Output'}:\n${fence('', text || '(no text output)')}`);
          images.push(...imagesIn(parts));
        }
      }
      if (sections.length === 0 && images.length === 0) throw emptyReplyError(reply);
      if (!ranCode) sections.push('[Gemini answered without running any code, so nothing here was computed.]');
      sections.push(...cutOffNotice(reply));

      return { content: [textBlock(sections.join('\n\n')), ...(await deliverImages(images))] };
    },
  );
}
