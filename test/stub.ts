import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';

export interface StubRequest {
  method: string;
  path: string;
  headers: IncomingMessage['headers'];
  body: any;
  /** True once the server closed the connection before getting an answer. */
  dropped: boolean;
}

type Answer =
  | { status?: number; body: unknown; delay?: { headers?: number; body?: number } }
  | 'hang' // never answers
  | 'drop'; // closes the connection instead of answering

/** Local stand-in for generativelanguage.googleapis.com. Each test sets `answer`. */
export async function startStub() {
  const stub = {
    url: '',
    requests: [] as StubRequest[],
    answer: (_request: StubRequest): Answer => ({ body: interaction([modelOutput(text('ok'))]) }),
    close: () => server.close(),
  };
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString();
    const request: StubRequest = {
      method: req.method!,
      path: req.url!,
      headers: req.headers,
      body: raw ? JSON.parse(raw) : undefined,
      dropped: false,
    };
    res.on('close', () => (request.dropped = !res.writableFinished));
    stub.requests.push(request);
    const answer = stub.answer(request);
    if (answer === 'hang') return;
    if (answer === 'drop') return void req.socket.destroy();
    await sleep(answer.delay?.headers ?? 0);
    res.writeHead(answer.status ?? 200, { 'content-type': 'application/json' });
    res.flushHeaders();
    await sleep(answer.delay?.body ?? 0);
    res.end(JSON.stringify(answer.body));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  stub.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return stub;
}

// Response shapes follow https://ai.google.dev/api/interactions-api
export const interaction = (steps: unknown[], status = 'completed', extra = {}) => ({
  id: 'v1_stub',
  object: 'interaction',
  model: 'gemini-helium',
  status,
  created: '2026-12-22T12:00:00Z',
  updated: '2026-12-22T12:00:01Z',
  steps,
  usage: { total_input_tokens: 7, total_output_tokens: 23, total_thought_tokens: 49, total_tokens: 79 },
  ...extra,
});
export const text = (value: string, annotations?: unknown[]) => ({
  type: 'text',
  text: value,
  ...(annotations && { annotations }),
});
export const image = (bytes: Buffer, mime_type = 'image/png') => ({
  type: 'image',
  mime_type,
  data: bytes.toString('base64'),
});
export const modelOutput = (...content: unknown[]) => ({ type: 'model_output', content });
export const thought = { type: 'thought', signature: 'c2lnbmF0dXJl', summary: [text('Thinking about it')] };
export const apiError = (status: number, code: string, message: string) => ({
  status,
  body: { error: { code, message } },
});

/** A valid 1x1 PNG, padded after its end marker to reach a given size. */
export const png = (size = 0) => {
  const base = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
    'base64',
  );
  return Buffer.concat([base, Buffer.alloc(Math.max(0, size - base.length))]);
};
