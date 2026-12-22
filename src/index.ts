#!/usr/bin/env node
import { serveStdio, StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { apiKey } from './config.ts';
import { createServer } from './server.ts';

const server = serveStdio(createServer, {
  // The default of 10 MB closes the connection on a few base64 images.
  transport: new StdioServerTransport(undefined, undefined, { maxBufferSize: 100 * 1024 * 1024 }),
  onerror: (error) => console.error(error),
});
console.error(`Gemini MCP server ready on stdio${apiKey ? '' : ' (GEMINI_API_KEY is not set: tools can be listed but not used)'}`);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => void server.close().finally(() => process.exit(0)));
}
// Closing stdin ends the session. A request still waiting on Google would keep the process alive.
process.stdin.on('close', () => setTimeout(() => process.exit(0), 1000).unref());
