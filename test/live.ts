// Opt-in check against the real Gemini API. Makes 5 billable requests, or 6 with --image:
//   npm run build && GEMINI_API_KEY=... npm run test:live [-- --image]
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import assert from 'node:assert/strict';
import path from 'node:path';

const key = process.env.GEMINI_API_KEY;
if (!key) {
  console.error('Set GEMINI_API_KEY to run the live test.');
  process.exit(1);
}

const client = new Client({ name: 'live-test', version: '1.0.0' });
await client.connect(
  new StdioClientTransport({
    command: process.execPath,
    args: [path.resolve(import.meta.dirname, '../dist/index.js')],
    env: { GEMINI_API_KEY: key },
  }),
);

let calls = 0;
let failures = 0;
async function check(tool: string, args: Record<string, unknown>, verify: (content: any[], structured: any) => void) {
  calls++;
  const result = await client.callTool({ name: tool, arguments: args }, { timeout: 5 * 60 * 1000 });
  const content = result.content as any[];
  try {
    assert.ok(!result.isError, content[0]?.text);
    verify(content, result.structuredContent);
    console.log(`ok    ${tool} (${args.model})`);
  } catch (error) {
    failures++;
    console.log(`FAIL  ${tool} (${args.model}): ${(error as Error).message}`);
  }
  return result.structuredContent as any;
}

const model = 'gemini-3.5-flash-lite';
// The default model, so that its retirement shows up here.
await check('generate_text', { model: 'gemini-helium', thinkingLevel: 'minimal', prompt: 'Reply with the word pong.' }, (c) =>
  assert.match(c[0].text, /pong/i),
);
const first = await check('chat', { model, message: 'My cat is called Ziggy. Reply OK.' }, (_, s) => assert.equal(s.turnCount, 1));
await check('chat', { model, message: 'What is my cat called?', sessionId: first?.sessionId }, (_, s) =>
  assert.match(s.response, /Ziggy/),
);
await check('generate_with_search', { model, prompt: 'Search Google: what is the latest Node.js LTS version?' }, (c) => {
  assert.match(c[1].text, /https?:\/\//, 'no source URLs');
  assert.ok(c.some((block) => block.type === 'resource'), 'no Search Suggestions');
});
await check('code_execution', { model, prompt: 'Run Python code to compute 1234567 * 7654321.' }, (c) => {
  assert.match(c[0].text, /```python/);
  assert.match(c[0].text.replaceAll(',', ''), /9449772114007/);
});
if (process.argv.includes('--image')) {
  await check('generate_image', { model: 'gemini-nano-banana-3', prompt: 'A plain red circle on a white background' }, (c) =>
    assert.ok(c.some((block) => block.type === 'image') || /saved to/.test(c.at(-1).text)),
  );
}

console.log(`${calls} billable Gemini calls, ${failures} failed.`);
await client.close();
process.exitCode = failures ? 1 : 0;
