import { McpServer } from '@modelcontextprotocol/server';
import { createRequire } from 'node:module';
import { registerChat } from './tools/chat.ts';
import { registerCode } from './tools/code.ts';
import { registerImages } from './tools/images.ts';
import { registerSearch } from './tools/search.ts';
import { registerText } from './tools/text.ts';

const { version } = createRequire(import.meta.url)('../package.json') as { version: string };

export function createServer(): McpServer {
  const server = new McpServer(
    { name: 'gemini', title: 'Google Gemini', version },
    {
      instructions:
        "These tools send their input to Google's Gemini API and use the user's Gemini quota. Use them when the user asks for Gemini, or for something you cannot do yourself, such as making images or searching Google.",
    },
  );
  registerText(server);
  registerChat(server);
  registerSearch(server);
  registerCode(server);
  registerImages(server);
  return server;
}
