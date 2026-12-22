import type { Interactions } from '@google/genai';
import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod';
import { ask, emptyReplyError, TRUNCATED_NOTICE } from '../gemini.ts';
import { annotations, generationConfig, generationInputs, textBlock } from './shared.ts';

function listSources(output: Interactions.Content[]): string[] {
  const sources = new Map<string, { title: string; cited: Set<string> }>();
  for (const part of output) {
    if (part.type !== 'text') continue;
    const bytes = Buffer.from(part.text);
    for (const note of part.annotations ?? []) {
      if (note.type !== 'url_citation' || !note.url) continue;
      const source = sources.get(note.url) ?? { title: note.title ?? note.url, cited: new Set<string>() };
      sources.set(note.url, source);
      // Offsets count UTF-8 bytes, not characters.
      const cited = bytes.subarray(note.start_index ?? 0, note.end_index ?? 0).toString().trim();
      if (cited) source.cited.add(cited);
    }
  }
  return [...sources].map(
    ([url, { title, cited }], i) =>
      `${i + 1}. ${title}: ${url}${[...cited].map((text) => `\n   Supports: "${text}"`).join('')}`,
  );
}

export function registerSearch(server: McpServer): void {
  server.registerTool(
    'generate_with_search',
    {
      title: 'Search the web with Gemini',
      description:
        'Ask a Google Gemini model a question it answers from live Google Search results, returned with source URLs. Use it for news, prices, releases and other facts that change, ' +
        'or when the user asks for Google or Gemini search. It returns a written answer with sources, not a list of raw search results, and cannot be told to open a particular URL. ' +
        'The result says so when Gemini answered without searching. Google bills each search query on top of tokens, and current models need a paid Gemini API plan for it.',
      inputSchema: z.object({
        prompt: z.string().min(1).describe('The question, with any dates, places or names that narrow the search'),
        ...generationInputs,
      }),
      annotations,
    },
    async ({ prompt, model, ...config }, ctx) => {
      const reply = await ask(ctx, {
        model,
        input: prompt,
        tools: [{ type: 'google_search' }],
        generation_config: generationConfig(config),
      });
      if (!reply.text) throw emptyReplyError(reply);

      const sources = listSources(reply.output);
      const queries = reply.steps.flatMap((step) =>
        step.type === 'google_search_call' ? (step.arguments.queries ?? []) : [],
      );
      const suggestions = reply.steps.flatMap((step) =>
        step.type === 'google_search_result' ? step.result.flatMap((r) => r.search_suggestions ?? []) : [],
      );

      const details = [];
      if (reply.truncated) details.push(TRUNCATED_NOTICE);
      if (sources.length > 0) {
        details.push(`Sources (keep these links with the answer):\n${sources.join('\n')}`);
      } else {
        details.push(
          queries.length > 0
            ? 'Gemini searched but cited no sources, so treat this answer as unverified.'
            : 'Gemini answered without searching, so this answer has no sources and may be out of date.',
        );
      }
      if (queries.length > 0) details.push(`Google searches: ${queries.join('; ')}`);

      // Google's terms: show the answer unmodified, together with its links and Search Suggestions.
      return {
        content: [
          textBlock(reply.text),
          textBlock(details.join('\n\n')),
          ...suggestions.map((html, i) => ({
            type: 'resource' as const,
            resource: { uri: `gemini://search-suggestions/${i + 1}`, mimeType: 'text/html', text: html },
            annotations: { audience: ['user' as const] },
          })),
        ],
      };
    },
  );
}
