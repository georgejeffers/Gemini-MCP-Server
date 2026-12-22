import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, realpath, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, test } from 'node:test';
import { apiError, image, interaction, modelOutput, png, startStub, text, thought } from './stub.ts';

const SERVER = path.resolve(import.meta.dirname, '../dist/index.js');
const TOOLS = [
  'generate_text',
  'chat',
  'generate_with_search',
  'code_execution',
  'generate_image',
  'edit_image',
  'edit_image_multi',
];

let stub: Awaited<ReturnType<typeof startStub>>;
let open: Client[] = [];

before(async () => {
  assert.ok(existsSync(SERVER), 'Run "npm run build" first: these tests start the built server');
  stub = await startStub();
});
after(() => stub.close());
beforeEach(() => {
  stub.requests = [];
  stub.answer = () => ({ body: interaction([thought, modelOutput(text('ok'))]) });
});
afterEach(async () => {
  await Promise.all(open.map((client) => client.close()));
  open = [];
});

async function connect(env: Record<string, string> = {}, era?: '2026-07-28', nodeArgs: string[] = []) {
  const client = new Client(
    { name: 'test', version: '1.0.0' },
    era ? { versionNegotiation: { mode: { pin: era } } } : {},
  );
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [...nodeArgs, SERVER],
      env: { GEMINI_API_KEY: 'test-key', GOOGLE_GEMINI_BASE_URL: stub.url, ...env },
      stderr: 'ignore',
    }),
  );
  open.push(client);
  return client;
}

async function call(client: Client, name: string, args: Record<string, unknown>) {
  const result = await client.callTool({ name, arguments: args });
  const content = result.content as any[];
  return {
    isError: result.isError === true,
    content,
    structured: result.structuredContent as any,
    text: content.map((block) => block.text ?? '').join('\n'),
    images: content.filter((block) => block.type === 'image'),
  };
}

/** Starts the server without a client, sends one call and collects everything it prints. */
async function rawCall(env: Record<string, string>, nodeArgs: string[] = []) {
  const child = spawn(process.execPath, [...nodeArgs, SERVER], { env: { GOOGLE_GEMINI_BASE_URL: stub.url, ...env } });
  let [stdout, stderr] = ['', ''];
  child.stdout.on('data', (chunk) => (stdout += chunk));
  child.stderr.on('data', (chunk) => (stderr += chunk));
  const params = { name: 'generate_text', arguments: { prompt: 'hi' } };
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params })}\n`);
  while (!stdout.includes('"id":1')) await once(child.stdout, 'data');
  child.stdin.end();
  await once(child, 'exit');
  return { stdout, stderr, messages: stdout.trim().split('\n').map((line) => JSON.parse(line)) };
}

const lastBody = () => stub.requests.at(-1)!.body;
/** Node arguments that run some code in the server process before the server starts. */
const preload = (code: string) => ['--import', `data:text/javascript,${encodeURIComponent(code)}`];
const firstRequest = async () => {
  while (stub.requests.length === 0) await new Promise((resolve) => setTimeout(resolve, 10));
};
const tempDir = async () => realpath(await mkdtemp(path.join(tmpdir(), 'gmcp-test-')));

for (const era of [undefined, '2026-07-28'] as const) {
  describe(era ? `protocol ${era}` : 'protocol 2025', () => {
    test('lists the tools in a fixed order with honest annotations', async () => {
      const client = await connect({}, era);
      assert.equal(client.getProtocolEra(), era ? 'modern' : 'legacy');
      const { tools } = await client.listTools();
      assert.deepEqual(tools.map((tool) => tool.name), TOOLS);
      for (const tool of tools) {
        assert.equal(tool.annotations?.readOnlyHint, false);
        for (const [name, schema] of Object.entries(tool.inputSchema.properties ?? {})) {
          assert.ok((schema as any).description, `${tool.name}.${name} has no description`);
        }
      }
    });

    test('every tool succeeds', async () => {
      const client = await connect({}, era);
      assert.equal((await call(client, 'generate_text', { prompt: 'hi' })).text, 'ok');
      assert.equal((await call(client, 'chat', { message: 'hi' })).structured.response, 'ok');
      assert.match((await call(client, 'generate_with_search', { prompt: 'hi' })).text, /^ok/);
      assert.match((await call(client, 'code_execution', { prompt: 'hi' })).text, /^ok/);

      stub.answer = () => ({ body: interaction([modelOutput(image(png()))]) });
      const data = png().toString('base64');
      assert.equal((await call(client, 'generate_image', { prompt: 'a cat' })).images.length, 1);
      assert.equal((await call(client, 'edit_image', { prompt: 'bluer', image: data })).images.length, 1);
      assert.equal((await call(client, 'edit_image_multi', { prompt: 'mix', images: [{ data }] })).images.length, 1);
    });

    test('rejects invalid input without calling Google', async () => {
      const client = await connect({}, era);
      const result = await call(client, 'generate_text', { prompt: '' });
      assert.ok(result.isError);
      assert.match(result.text, /prompt/);
      assert.equal(stub.requests.length, 0);
    });

    test('reports an upstream failure as a tool error', async () => {
      stub.answer = () => apiError(500, 'api_error', 'Internal error.');
      const result = await call(await connect({}, era), 'generate_text', { prompt: 'hi' });
      assert.ok(result.isError);
      assert.match(result.text, /HTTP 500.*try again/);
      assert.equal(stub.requests.length, 1, 'a request that may have been billed must not be repeated');
    });
  });
}

describe('process', () => {
  test('writes only JSON-RPC to stdout and exits when stdin closes', async () => {
    const child = spawn(process.execPath, [SERVER], { env: { GOOGLE_API_KEY: 'x' } });
    let stdout = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    const send = (message: object) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
    send({
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } },
    });
    send({ method: 'notifications/initialized' });
    send({ id: 2, method: 'tools/call', params: { name: 'generate_text', arguments: { prompt: 'hi' } } });
    while (stdout.split('\n').length < 3) await once(child.stdout, 'data');
    child.stdin.end();
    assert.deepEqual(await once(child, 'exit'), [0, null]);
    const messages = stdout.trim().split('\n').map((line) => JSON.parse(line));
    assert.deepEqual(messages.map((message) => [message.jsonrpc, message.id]), [['2.0', 1], ['2.0', 2]]);
  });

  test('lists tools without an API key and explains the missing key on use', async () => {
    const client = await connect({ GEMINI_API_KEY: '' });
    assert.equal((await client.listTools()).tools.length, TOOLS.length);
    const result = await call(client, 'generate_text', { prompt: 'hi' });
    assert.ok(result.isError);
    assert.match(result.text, /GEMINI_API_KEY is not set.*aistudio\.google\.com/);
    assert.equal(stub.requests.length, 0);
  });

  test('ignores Vertex AI settings in the environment', async () => {
    const client = await connect({ GOOGLE_GENAI_USE_VERTEXAI: 'true', GOOGLE_CLOUD_PROJECT: 'p' });
    assert.equal((await call(client, 'generate_text', { prompt: 'hi' })).text, 'ok');
  });

  test('exits when stdin closes during a request', async () => {
    stub.answer = () => 'hang';
    const child = spawn(process.execPath, [SERVER], {
      env: { GEMINI_API_KEY: 'k', GOOGLE_GEMINI_BASE_URL: stub.url },
    });
    const params = { name: 'generate_text', arguments: { prompt: 'hi' } };
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params })}\n`);
    await firstRequest();
    child.stdin.end();
    assert.deepEqual(await once(child, 'exit'), [0, null]);
  });
});

describe('secrets and stdout', () => {
  const key = 'AIzaSy-secret/key+0123456789';

  test('SDK debug output goes to stderr, without the key', async () => {
    const { messages, stderr } = await rawCall({ GEMINI_API_KEY: key, GOOGLE_GENAI_DEBUG: 'true' });
    assert.equal(messages.length, 1);
    assert.match(stderr, /x-goog-api-key: \[GEMINI_API_KEY\]/);
    assert.ok(!stderr.includes(key));
    assert.equal(stub.requests[0]!.headers['x-goog-api-key'], key);
  });

  test('upstream messages that quote the key are redacted', async () => {
    const quotes = [key, encodeURIComponent(key), `${'x'.repeat(485)}${key}`];
    for (const quote of quotes) {
      for (const answer of [
        apiError(403, 'permission_denied', `Consumer 'api_key:${quote}' has been suspended.`),
        apiError(400, 'invalid_request', `Bad key ${quote}`),
        { status: 502, body: quote }, // not the documented error shape
        { body: interaction([modelOutput(text(`Your key is ${quote}`))]) },
        { body: interaction([], 'failed', { errors: [{ message: quote }] }) },
      ]) {
        stub.answer = () => answer;
        const { stdout, stderr } = await rawCall({ GEMINI_API_KEY: key });
        assert.ok(!/AIzaSy/.test(stdout + stderr), stdout);
      }
    }
  });

  test('a malformed key is refused without being shown', async () => {
    for (const bad of ['AIzaSy-first\nsecond-half', 'AIzaSy first', 'AIzaSy-\u201cquoted\u201d']) {
      const { stdout, stderr } = await rawCall({ GEMINI_API_KEY: bad });
      assert.match(stdout, /GEMINI_API_KEY contains a space, line break/);
      assert.ok(!/AIzaSy|second-half/.test(stdout + stderr));
    }
    assert.equal(stub.requests.length, 0);
  });

  test('a crash does not print the key', async () => {
    const child = spawn(process.execPath, [
      ...preload(`setTimeout(() => { throw new Error('bad ' + process.env.GEMINI_API_KEY) }, 500)`),
      SERVER,
    ], { env: { GEMINI_API_KEY: key } });
    let stderr = '';
    child.stderr.on('data', (chunk) => (stderr += chunk));
    assert.deepEqual(await once(child, 'exit'), [1, null]);
    assert.match(stderr, /bad \[GEMINI_API_KEY\]/);
    assert.ok(!stderr.includes(key));
  });
});

describe('slow and broken connections', () => {
  test("Node's own 300 s limits are off for every request", async () => {
    const spy = `
      await fetch('data:,x');
      const node = globalThis[Symbol.for('undici.globalDispatcher.1')];
      const dispatch = node.dispatch;
      node.dispatch = function (options, handler) {
        process.stderr.write('LIMITS ' + options.headersTimeout + ' ' + options.bodyTimeout + '\\n');
        return dispatch.call(this, options, handler);
      };`;
    const { stderr } = await rawCall({ GEMINI_API_KEY: 'test-key' }, preload(spy));
    assert.deepEqual(stderr.match(/LIMITS.*/g), ['LIMITS 0 0']);
  });

  test('waits longer than 300 s for the headers or the body', { skip: !process.env.SLOW_TESTS }, async () => {
    stub.answer = ({ body }) => ({
      delay: { [body.input as 'headers' | 'body']: 310_000 },
      body: interaction([modelOutput(text('ok'))]),
    });
    const client = await connect();
    const results = await Promise.all(
      ['headers', 'body'].map((prompt) =>
        client.callTool({ name: 'generate_text', arguments: { prompt } }, { timeout: 400_000 }),
      ),
    );
    for (const result of results) assert.deepEqual(result.content, [{ type: 'text', text: 'ok' }]);
  });

  test('cancelling stops the request, also after garbage collection', async () => {
    stub.answer = () => 'hang';
    const client = await connect({}, undefined, ['--expose-gc', ...preload('setInterval(gc, 20).unref()')]);
    const abort = new AbortController();
    const pending = client.callTool({ name: 'generate_text', arguments: { prompt: 'hi' } }, { signal: abort.signal });
    await firstRequest();
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(stub.requests[0]!.dropped, false);
    abort.abort();
    await assert.rejects(pending);
    for (let i = 0; i < 100 && !stub.requests[0]!.dropped; i++) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.ok(stub.requests[0]!.dropped);
  });

  test('a connection lost after sending warns that the call may have been billed, and is not repeated', async () => {
    stub.answer = () => 'drop';
    const result = await call(await connect(), 'generate_text', { prompt: 'hi' });
    assert.ok(result.isError);
    assert.match(result.text, /may have been billed/);
    assert.equal(stub.requests.length, 1);
  });

  test('a timeout warns that the call may have been billed', async () => {
    stub.answer = () => 'hang';
    // Shortens only the 10 minute limit.
    const hurry = preload(`
      const real = globalThis.setTimeout;
      globalThis.setTimeout = (run, ms, ...rest) => real(run, ms === 600000 ? 300 : ms, ...rest);`);
    const result = await call(await connect({}, undefined, hurry), 'generate_text', { prompt: 'hi' });
    assert.ok(result.isError);
    assert.match(result.text, /did not answer within 10 minutes.*may have been billed/);
  });
});

describe('answers that take several requests', () => {
  const firstHalf = interaction([thought, modelOutput(text('First half'))], 'requires_continuation', {
    continuation_token: 'next',
  });

  test('are joined', async () => {
    stub.answer = ({ body }) => ({
      body: body.continuation_token ? interaction([modelOutput(text(', second half'))]) : firstHalf,
    });
    assert.equal((await call(await connect(), 'generate_text', { prompt: 'hi' })).text, 'First half, second half');
  });

  test('keep the part that arrived when a later request fails', async () => {
    stub.answer = ({ body }) => (body.continuation_token ? apiError(500, 'api_error', 'It broke.') : { body: firstHalf });
    const client = await connect();
    const result = await call(client, 'generate_text', { prompt: 'hi' });
    assert.equal(result.isError, false);
    assert.equal(result.content[0].text, 'First half');
    assert.match(result.content[1].text, /Truncated.*interrupted partway.*HTTP 500.*It broke/);
    assert.ok(!result.text.includes('maxOutputTokens'));

    const chat = await call(client, 'chat', { message: 'hi' });
    assert.equal(chat.structured.response, 'First half');
    assert.equal(chat.structured.truncated, true);
    assert.match(chat.structured.notice, /It broke/);
  });

  test('keep partial text from any unfinished status', async () => {
    stub.answer = () => ({ body: interaction([modelOutput(text('Part'))], 'budget_exceeded') });
    const result = await call(await connect(), 'generate_text', { prompt: 'hi' });
    assert.equal(result.isError, false);
    assert.match(result.text, /^Part\n\[Truncated.*budget_exceeded/);
  });
});

describe('arguments and replies outside the schema', () => {
  test('unknown arguments are refused by every tool', async () => {
    const client = await connect();
    const data = png().toString('base64');
    const calls: [string, Record<string, unknown>][] = [
      ['generate_text', { prompt: 'x' }],
      ['chat', { message: 'x' }],
      ['generate_with_search', { prompt: 'x' }],
      ['code_execution', { prompt: 'x' }],
      ['generate_image', { prompt: 'x' }],
      ['edit_image', { prompt: 'x', image: data }],
      ['edit_image_multi', { prompt: 'x', images: [{ data }] }],
    ];
    for (const [name, args] of calls) {
      const result = await call(client, name, { ...args, maxTokens: 5 });
      assert.ok(result.isError, name);
      assert.match(result.text, /maxTokens/);
    }
    assert.ok((await call(client, 'edit_image_multi', { prompt: 'x', images: [{ data, url: 'y' }] })).isError);
    assert.equal(stub.requests.length, 0);
  });

  test('replies with missing fields do not lose the answer', async () => {
    const client = await connect();
    const sparse = [
      { type: 'thought' },
      { type: 'google_search_call', id: 's' },
      { type: 'google_search_result', call_id: 's' },
      { type: 'google_search_result', call_id: 's', result: [{}] },
      { type: 'code_execution_call', id: 'c' },
      { type: 'code_execution_result', call_id: 'c' },
      { type: 'model_output' },
      modelOutput({ type: 'text' }, { type: 'image' }, text('Answer', [{ type: 'url_citation' }])),
    ];
    stub.answer = () => ({ body: interaction(sparse) });
    for (const name of ['generate_text', 'generate_with_search', 'code_execution']) {
      const result = await call(client, name, { prompt: 'x' });
      assert.equal(result.isError, false, result.text);
      assert.match(result.text, /Answer/);
    }
    assert.equal((await call(client, 'chat', { message: 'x' })).structured.response, 'Answer');
  });
});

describe('text requests', () => {
  test('sends current defaults and never stores the prompt at Google', async () => {
    await call(await connect(), 'generate_text', { prompt: 'hi', systemInstruction: 'Be brief', thinkingLevel: 'low' });
    const [request] = stub.requests;
    assert.equal(`${request!.method} ${request!.path}`, 'POST /v1beta/interactions');
    assert.equal(request!.headers['x-goog-api-key'], 'test-key');
    assert.deepEqual(request!.body, {
      model: 'gemini-helium',
      input: 'hi',
      system_instruction: 'Be brief',
      generation_config: { thinking_level: 'low' },
      store: false,
    });
  });

  test('accepts models it has never heard of, per call and from the environment', async () => {
    const client = await connect({ GEMINI_MODEL: 'gemini-9-neon' });
    await call(client, 'generate_text', { prompt: 'hi' });
    assert.equal(lastBody().model, 'gemini-9-neon');
    await call(client, 'generate_text', { prompt: 'hi', model: 'gemini-10.5-preview' });
    assert.equal(lastBody().model, 'gemini-10.5-preview');
  });

  test('marks a truncated reply', async () => {
    stub.answer = () => ({ body: interaction([modelOutput(text('Half an ans'))], 'incomplete') });
    const result = await call(await connect(), 'generate_text', { prompt: 'hi', maxOutputTokens: 5 });
    assert.equal(result.isError, false);
    assert.equal(result.content[0].text, 'Half an ans');
    assert.match(result.content[1].text, /Truncated/);
  });

  test('an empty reply is an error', async () => {
    const client = await connect();
    stub.answer = () => ({ body: interaction([thought], 'incomplete') });
    const spent = await call(client, 'generate_text', { prompt: 'hi', maxOutputTokens: 5 });
    assert.ok(spent.isError);
    assert.match(spent.text, /maxOutputTokens/);
    stub.answer = () => ({ body: interaction([thought]) });
    assert.ok((await call(client, 'generate_text', { prompt: 'hi' })).isError);
  });

  test('a failed interaction is an error', async () => {
    stub.answer = () => ({ body: interaction([], 'failed', { errors: [{ code: 'x', message: 'It broke' }] }) });
    const result = await call(await connect(), 'generate_text', { prompt: 'hi' });
    assert.ok(result.isError);
    assert.match(result.text, /failed.*It broke/);
  });
});

describe('upstream errors say what to do next', () => {
  const cases: [string, ReturnType<typeof apiError>, RegExp][] = [
    ['blocked content', apiError(400, 'safety', 'Request blocked.'), /blocked this request \(safety\)/],
    [
      // Captured from the live API: the gateway wraps the error in an array.
      'bad key',
      { status: 400, body: [{ error: { code: 400, message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT' } }] } as any,
      /rejected GEMINI_API_KEY: API key not valid/,
    ],
    ['no credit', apiError(402, 'payment_required', 'Prepay balance is depleted.'), /no credit left/],
    ['bad parameter', apiError(400, 'invalid_request', 'xhigh is not supported.'), /HTTP 400.*xhigh is not supported/],
  ];
  for (const [name, answer, expected] of cases) {
    test(name, async () => {
      stub.answer = () => answer;
      const result = await call(await connect(), 'generate_text', { prompt: 'hi' });
      assert.ok(result.isError);
      assert.match(result.text, expected);
      assert.ok(!result.text.includes('test-key'));
    });
  }

  test('a retired model lists the models that do exist', async () => {
    stub.answer = ({ method }) =>
      method === 'GET'
        ? {
            body: {
              models: [
                { name: 'models/gemini-helium', supportedGenerationMethods: ['generateContent'] },
                { name: 'models/gemini-embedding-2', supportedGenerationMethods: ['embedContent'] },
              ],
            },
          }
        : apiError(404, 'model_not_found', 'Model not found.');
    const result = await call(await connect(), 'generate_text', { prompt: 'hi', model: 'gemini-3-pro-preview' });
    assert.ok(result.isError);
    assert.match(result.text, /"gemini-3-pro-preview" was not found.*Models available to this key: gemini-helium\./);
  });

  test('a rate limit is retried, then reported', async () => {
    stub.answer = () => apiError(429, 'rate_limit_exceeded', 'Too many requests.');
    const result = await call(await connect(), 'generate_text', { prompt: 'hi' });
    assert.ok(result.isError);
    assert.match(result.text, /rate limit.*Wait/);
    assert.equal(stub.requests.length, 3);
  });

  test('an unreachable API', async () => {
    const result = await call(await connect({ GOOGLE_GEMINI_BASE_URL: 'http://127.0.0.1:59999' }), 'generate_text', { prompt: 'hi' });
    assert.ok(result.isError);
    assert.match(result.text, /Could not reach the Gemini API, so nothing was sent/);
  });
});

describe('chat', () => {
  test('sends the whole history back, thought signatures included', async () => {
    const client = await connect();
    const first = await call(client, 'chat', { message: 'one', systemInstruction: 'Be brief', model: 'gemini-4-neon' });
    const second = await call(client, 'chat', { message: 'two', sessionId: first.structured.sessionId });
    assert.equal(second.structured.sessionId, first.structured.sessionId);
    assert.equal(second.structured.turnCount, 2);
    assert.deepEqual(JSON.parse(second.text), second.structured);
    const body = lastBody();
    assert.equal(body.store, false);
    assert.equal(body.model, 'gemini-4-neon');
    assert.equal(body.system_instruction, 'Be brief');
    assert.deepEqual(body.input, [
      { type: 'user_input', content: [{ type: 'text', text: 'one' }] },
      thought,
      { type: 'model_output', content: [{ type: 'text', text: 'ok' }] },
      { type: 'user_input', content: [{ type: 'text', text: 'two' }] },
    ]);
  });

  test('an unknown session is an error, not a new conversation', async () => {
    const result = await call(await connect(), 'chat', { message: 'hi', sessionId: 'gone' });
    assert.ok(result.isError);
    assert.match(result.text, /No chat session "gone"/);
    assert.equal(stub.requests.length, 0);
  });

  test('a failed turn leaves the session as it was', async () => {
    const client = await connect();
    const { sessionId } = (await call(client, 'chat', { message: 'one' })).structured;
    const good = stub.answer;
    stub.answer = () => apiError(400, 'safety', 'Request blocked.');
    assert.ok((await call(client, 'chat', { message: 'bad', sessionId, model: 'gemini-other' })).isError);
    stub.answer = good;
    assert.equal((await call(client, 'chat', { message: 'two', sessionId })).structured.turnCount, 2);
    assert.ok(!JSON.stringify(lastBody()).includes('bad'));
    assert.equal(lastBody().model, 'gemini-helium');
  });

  test('parallel messages to one session run in order', async () => {
    const client = await connect();
    const { sessionId } = (await call(client, 'chat', { message: 'one' })).structured;
    const results = await Promise.all(['two', 'three'].map((message) => call(client, 'chat', { message, sessionId })));
    assert.deepEqual(results.map((result) => result.structured.turnCount), [2, 3]);
    assert.equal(lastBody().input.filter((step: any) => step.type === 'user_input').length, 3);
  });

  test('cancelling a turn frees the session for the next one', async () => {
    const client = await connect();
    const { sessionId } = (await call(client, 'chat', { message: 'one' })).structured;
    const good = stub.answer;
    stub.requests = [];
    stub.answer = () => 'hang';
    const abort = new AbortController();
    const pending = client.callTool(
      { name: 'chat', arguments: { message: 'stuck', sessionId } },
      { signal: abort.signal },
    );
    await firstRequest();
    abort.abort();
    await assert.rejects(pending);
    stub.answer = good;
    assert.equal((await call(client, 'chat', { message: 'two', sessionId })).structured.turnCount, 2);
    assert.ok(!JSON.stringify(lastBody()).includes('stuck'));
  });

  test('a turn cancelled while queued is never sent', async () => {
    const client = await connect();
    const { sessionId } = (await call(client, 'chat', { message: 'one' })).structured;
    const good = stub.answer;
    stub.requests = [];
    stub.answer = () => 'hang';
    const [first, second] = [new AbortController(), new AbortController()];
    const turns = [first, second].map(({ signal }, i) =>
      client.callTool({ name: 'chat', arguments: { message: `turn ${i}`, sessionId } }, { signal }),
    );
    await firstRequest();
    second.abort();
    first.abort();
    await Promise.allSettled(turns);
    stub.answer = good;
    assert.equal((await call(client, 'chat', { message: 'two', sessionId })).structured.turnCount, 2);
    assert.equal(stub.requests.length, 2);
  });

  test('flags a truncated reply, with advice that chat can follow', async () => {
    stub.answer = () => ({ body: interaction([modelOutput(text('Half'))], 'incomplete') });
    const client = await connect();
    const { structured } = await call(client, 'chat', { message: 'hi', maxOutputTokens: 5 });
    assert.equal(structured.truncated, true);
    assert.match(structured.notice, /maxOutputTokens/);
    assert.equal(lastBody().generation_config.max_output_tokens, 5);
  });
});

describe('search', () => {
  const answer = 'Málaga won 2–1. The final was in Berlin.';
  const offset = (part: string) => Buffer.byteLength(answer.slice(0, answer.indexOf(part)));
  const cite = (part: string, url: string) => ({
    type: 'url_citation',
    url,
    title: new URL(url).hostname,
    start_index: offset(part),
    end_index: offset(part) + Buffer.byteLength(part),
  });

  test('returns the answer untouched, its sources, the queries and the Search Suggestions', async () => {
    const html = '<div class="container">suggestions</div>';
    stub.answer = () => ({
      body: interaction([
        thought,
        { type: 'google_search_call', id: 's1', arguments: { queries: ['who won'] } },
        { type: 'google_search_result', call_id: 's1', result: [{ search_suggestions: html }] },
        modelOutput(
          text(answer, [
            cite('Málaga won 2–1.', 'https://a.example/1'),
            cite('The final was in Berlin.', 'https://a.example/1'),
            cite('The final was in Berlin.', 'https://b.example/2'),
          ]),
        ),
      ]),
    });
    const { content } = await call(await connect(), 'generate_with_search', { prompt: 'Who won?' });
    assert.deepEqual(lastBody().tools, [{ type: 'google_search' }]);
    assert.equal(content[0].text, answer);
    assert.equal(
      content[1].text,
      `Sources (show these links with the answer):
1. a.example: https://a.example/1
   Supports: "Málaga won 2–1."
   Supports: "The final was in Berlin."
2. b.example: https://b.example/2
   Supports: "The final was in Berlin."

Google searches: who won`,
    );
    assert.equal(content[2].resource.text, html);
    assert.equal(content[2].resource.mimeType, 'text/html');
  });

  test('says so when Gemini did not search', async () => {
    const result = await call(await connect(), 'generate_with_search', { prompt: 'hi' });
    assert.match(result.text, /answered without searching/);
  });
});

describe('code execution', () => {
  test('returns code, output, failures and charts', async () => {
    stub.answer = () => ({
      body: interaction([
        { type: 'code_execution_call', id: 'c1', arguments: { language: 'python', code: 'print(1/0)' } },
        { type: 'code_execution_result', call_id: 'c1', is_error: true, result: 'ZeroDivisionError' },
        { type: 'code_execution_call', id: 'c2', arguments: { language: 'python', code: 'print(55)' } },
        { type: 'code_execution_result', call_id: 'c2', result: [text('55\n'), image(png())] },
        modelOutput(text('The sum is 55.')),
      ]),
    });
    const result = await call(await connect(), 'code_execution', { prompt: 'sum 1..10' });
    assert.deepEqual(lastBody().tools, [{ type: 'code_execution' }]);
    assert.equal(
      result.content[0].text,
      '```python\nprint(1/0)\n```\n\nExecution failed:\n```\nZeroDivisionError\n```\n\n```python\nprint(55)\n```\n\nOutput:\n```\n55\n```\n\nThe sum is 55.',
    );
    assert.equal(result.images.length, 1);
  });

  test('says so when no code ran', async () => {
    assert.match((await call(await connect(), 'code_execution', { prompt: 'hi' })).text, /without running any code/);
  });
});

describe('image output', () => {
  test('uses a current default model and only sends the size options it was given', async () => {
    stub.answer = () => ({ body: interaction([modelOutput(image(png()))]) });
    const client = await connect();
    await call(client, 'generate_image', { prompt: 'a cat' });
    assert.equal(lastBody().model, 'gemini-nano-banana-3');
    assert.deepEqual(lastBody().response_format, [{ type: 'text' }, { type: 'image' }]);
    await call(client, 'generate_image', { prompt: 'a cat', aspectRatio: '16:9', imageSize: '8K' });
    assert.deepEqual(lastBody().response_format[1], { type: 'image', aspect_ratio: '16:9', image_size: '8K' });
  });

  test('returns every image and the text, but no draft images from thinking', async () => {
    const draft = { type: 'thought', summary: [image(png(500))] };
    stub.answer = () => ({
      body: interaction([draft, modelOutput(text('Two cats'), image(png()), image(png(), 'image/jpeg'))]),
    });
    const result = await call(await connect(), 'generate_image', { prompt: 'two cats' });
    assert.deepEqual(result.images.map((block) => block.mimeType), ['image/png', 'image/jpeg']);
    assert.equal(result.images[0].data, png().toString('base64'));
    assert.match(result.text, /Two cats/);
  });

  test('keeps an image that is too large to return inline', async () => {
    const big = png(3 * 1024 * 1024);
    stub.answer = () => ({ body: interaction([modelOutput(image(big))]) });
    const result = await call(await connect(), 'generate_image', { prompt: 'a cat' });
    assert.equal(result.isError, false);
    assert.equal(result.images.length, 0);
    const file = /temporary file: (.+\.png)/.exec(result.text)![1]!;
    assert.ok((await readFile(file)).equals(big));
  });

  test('saves to the configured folder, creating it, and still returns the image', async () => {
    const dir = path.join(await tempDir(), 'new', 'images');
    stub.answer = () => ({ body: interaction([modelOutput(image(png(), 'image/jpeg'))]) });
    const client = await connect({ GEMINI_IMAGE_OUTPUT_DIR: dir });
    const result = await call(client, 'generate_image', { prompt: 'a cat' });
    const [file] = await readdir(dir);
    assert.match(file!, /\.jpg$/);
    assert.ok(result.text.includes(path.join(dir, file!)));
    assert.equal(result.images.length, 1);

    const edited = await call(client, 'edit_image', { prompt: 'bluer', imagePath: path.join(dir, file!) });
    assert.equal(edited.isError, false);
  });

  test('a folder that cannot be written does not lose the image', async () => {
    const file = path.join(await tempDir(), 'file');
    await writeFile(file, '');
    stub.answer = () => ({ body: interaction([modelOutput(image(png()))]) });
    const result = await call(await connect({ GEMINI_IMAGE_OUTPUT_DIR: file }), 'generate_image', { prompt: 'a cat' });
    assert.equal(result.images.length, 1);
    assert.match(result.text, /could not be saved/);
  });

  test('unfinished image replies are marked, without advice about output tokens', async () => {
    const client = await connect();
    stub.answer = () => ({ body: interaction([modelOutput(image(png()))], 'incomplete') });
    const partial = await call(client, 'generate_image', { prompt: 'two cats' });
    assert.equal(partial.images.length, 1);
    assert.match(partial.text, /Incomplete/);
    stub.answer = () => ({ body: interaction([modelOutput(text('Working on it'))], 'incomplete') });
    const none = await call(client, 'generate_image', { prompt: 'two cats' });
    assert.ok(none.isError);
    assert.match(none.text, /No image was made.*output limit.*smaller imageSize.*Working on it/);
    assert.ok(!`${partial.text}${none.text}`.includes('maxOutputTokens'));
  });

  test('an image is returned inline when no file can be written', async () => {
    stub.answer = () => ({ body: interaction([modelOutput(image(png(3 * 1024 * 1024)))]) });
    const client = await connect({ TMPDIR: '/nonexistent', TMP: '/nonexistent', TEMP: '/nonexistent' });
    assert.equal((await call(client, 'generate_image', { prompt: 'a cat' })).images.length, 1);
  });

  test('text instead of an image is an error that quotes the text', async () => {
    const result = await call(await connect(), 'generate_image', { prompt: 'a cat' });
    assert.ok(result.isError);
    assert.match(result.text, /Gemini said: "ok"/);
  });
});

describe('image input', () => {
  beforeEach(() => {
    stub.answer = () => ({ body: interaction([modelOutput(image(png()))]) });
  });

  test('sends images in order after the prompt, with the type taken from the bytes', async () => {
    const client = await connect();
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
    const result = await call(client, 'edit_image_multi', {
      prompt: 'mix',
      images: [
        { data: `data:image/png;base64,${png().toString('base64')}` },
        { data: jpeg.toString('base64'), mimeType: 'image/png' },
      ],
    });
    assert.equal(result.isError, false);
    assert.equal(lastBody().model, 'gemini-nano-banana-3');
    assert.deepEqual(lastBody().input, [
      { type: 'text', text: 'mix' },
      image(png()),
      image(jpeg, 'image/jpeg'),
    ]);
  });

  test('accepts more than 10 MB of base64', async () => {
    const data = png(9 * 1024 * 1024).toString('base64');
    assert.equal((await call(await connect(), 'edit_image', { prompt: 'x', image: data })).isError, false);
  });

  test('rejects data that is not an image, and a missing or doubled source, before calling Google', async () => {
    const client = await connect();
    const data = png().toString('base64');
    for (const args of [{ image: 'aGVsbG8=' }, {}, { image: data, imagePath: '/x.png' }]) {
      assert.ok((await call(client, 'edit_image', { prompt: 'x', ...args })).isError);
    }
    assert.equal(stub.requests.length, 0);
  });

  test('refuses more than 70 MB of images in total before calling Google', async () => {
    const dir = await tempDir();
    const file = path.join(dir, 'a.png');
    await writeFile(file, png(6 * 1024 * 1024));
    const client = await connect({ GEMINI_IMAGE_INPUT_DIRS: dir });
    const mix = (count: number) =>
      call(client, 'edit_image_multi', { prompt: 'mix', images: Array(count).fill({ path: file }) });
    const over = await mix(12);
    assert.ok(over.isError);
    assert.match(over.text, /over 70 MB in total/);
    const data = png(45 * 1024 * 1024).toString('base64');
    assert.match((await call(client, 'edit_image_multi', { prompt: 'x', images: [{ data }, { data }] })).text, /over 70 MB/);
    assert.equal(stub.requests.length, 0);
    assert.equal((await mix(11)).isError, false);
    assert.ok(JSON.stringify(lastBody()).length < 100_000_000);
  });

  test('refuses a named pipe instead of waiting for it', async () => {
    const dir = await tempDir();
    execFileSync('mkfifo', [path.join(dir, 'a.png')]);
    const client = await connect({ GEMINI_IMAGE_INPUT_DIRS: dir });
    assert.ok((await call(client, 'edit_image', { prompt: 'x', imagePath: path.join(dir, 'a.png') })).isError);
  });

  for (const swapBack of [false, true]) {
    test(`refuses a folder swapped for a link while opening${swapBack ? ', then swapped back' : ''}`, async () => {
      const root = await tempDir();
      const [allowed, outside] = [path.join(root, 'allowed'), path.join(root, 'outside')];
      await mkdir(path.join(allowed, 'sub'), { recursive: true });
      await mkdir(outside);
      await writeFile(path.join(allowed, 'sub', 'a.png'), png());
      await writeFile(path.join(outside, 'a.png'), png(200));
      const sub = JSON.stringify(path.join(allowed, 'sub'));
      const swap = preload(`
        import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module';
        const open = fs.promises.open;
        fs.promises.open = async (file, ...rest) => {
          if (!String(file).startsWith(${sub})) return open(file, ...rest);
          fs.renameSync(${sub}, ${sub} + '-moved');
          fs.symlinkSync(${JSON.stringify(outside)}, ${sub});
          const handle = await open(file, ...rest);
          if (${swapBack}) { fs.unlinkSync(${sub}); fs.renameSync(${sub} + '-moved', ${sub}); }
          return handle;
        };
        syncBuiltinESMExports();`);
      const client = await connect({ GEMINI_IMAGE_INPUT_DIRS: allowed }, undefined, swap);
      const result = await call(client, 'edit_image', { prompt: 'x', imagePath: path.join(allowed, 'sub', 'a.png') });
      assert.ok(result.isError);
      assert.match(result.text, /inside an allowed folder/);
      assert.equal(existsSync(path.join(allowed, 'sub-moved')), !swapBack, 'the swap did not run');
      assert.equal(stub.requests.length, 0);
    });
  }

  test('reads files only when the user has allowed a folder', async () => {
    const file = path.join(await tempDir(), 'a.png');
    await writeFile(file, png());
    const result = await call(await connect(), 'edit_image', { prompt: 'x', imagePath: file });
    assert.ok(result.isError);
    assert.match(result.text, /GEMINI_IMAGE_INPUT_DIRS/);
    assert.equal(stub.requests.length, 0);
  });

  test('stays inside the allowed folders and sends only images', async () => {
    const root = await tempDir();
    const [allowed, second, outside] = ['allowed', 'second', 'allowed-not'].map((name) => path.join(root, name)) as [string, string, string];
    for (const dir of [allowed, second, outside]) {
      await mkdir(dir);
      await writeFile(path.join(dir, 'a.png'), png());
    }
    await writeFile(path.join(allowed, 'secret.png'), 'PRIVATE KEY');
    await symlink(path.join(outside, 'a.png'), path.join(allowed, 'link.png'));
    const client = await connect({ GEMINI_IMAGE_INPUT_DIRS: [allowed, second].join(path.delimiter) });
    const edit = (imagePath: string) => call(client, 'edit_image', { prompt: 'x', imagePath });

    assert.equal((await edit(path.join(allowed, 'a.png'))).isError, false);
    assert.equal((await edit(path.join(second, 'a.png'))).isError, false);
    assert.equal(stub.requests.length, 2);

    for (const bad of [
      path.join(outside, 'a.png'),
      `${allowed}/../allowed-not/a.png`,
      path.join(allowed, 'link.png'),
      path.join(allowed, 'missing.png'),
      allowed,
      'a.png',
    ]) {
      const result = await edit(bad);
      assert.ok(result.isError, bad);
      assert.match(result.text, /inside an allowed folder/);
    }
    assert.match((await edit(path.join(allowed, 'secret.png'))).text, /not a PNG, JPEG or WebP/);
    assert.equal(stub.requests.length, 2);
  });
});
