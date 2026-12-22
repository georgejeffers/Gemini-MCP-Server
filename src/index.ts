#!/usr/bin/env node
import type { JSONRPCMessage } from '@modelcontextprotocol/server';
import { serveStdio, StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { apiKey } from './config.ts';
import { guardConsole, redactAll } from './redact.ts';
import { createServer } from './server.ts';

guardConsole();

class RedactingTransport extends StdioServerTransport {
  override send(message: JSONRPCMessage): Promise<void> {
    return super.send(redactAll(message));
  }
}

const server = serveStdio(createServer, {
  // Going over this closes the connection. It leaves room to refuse too many base64 images with an error.
  transport: new RedactingTransport(undefined, undefined, { maxBufferSize: 200 * 1024 * 1024 }),
  onerror: (error) => console.error(error),
});
console.error(`Gemini MCP server ready on stdio${apiKey ? '' : ' (GEMINI_API_KEY is not set: tools can be listed but not used)'}`);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => void server.close().finally(() => process.exit(0)));
}
// Closing stdin ends the session. A request still waiting on Google would keep the process alive.
process.stdin.on('close', () => setTimeout(() => process.exit(0), 1000).unref());
