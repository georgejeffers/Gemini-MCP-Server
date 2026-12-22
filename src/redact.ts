import { Console } from 'node:console';
import { Writable } from 'node:stream';
import { apiKey } from './config.ts';

// A shorter value is no real key, and replacing it could garble ordinary text.
const spellings = apiKey && apiKey.length >= 8 ? [apiKey, encodeURIComponent(apiKey)] : [];

/** Google's error messages can quote the API key. Call this before shortening a text, or half a key may survive. */
export function redact(text: string): string {
  return spellings.reduce((result, key) => result.replaceAll(key, '[GEMINI_API_KEY]'), text);
}

/** Redacts every string inside a JSON value. */
export function redactAll<T>(value: T): T {
  if (typeof value === 'string') return redact(value) as T;
  if (Array.isArray(value)) return value.map(redactAll) as T;
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, redactAll(item)])) as T;
  }
  return value;
}

/**
 * stdout carries only the protocol, but some console methods write to it, and the Google SDK uses
 * them (with GOOGLE_GENAI_DEBUG it prints whole requests, key included). Sends them all to stderr.
 */
export function guardConsole(): void {
  const stderr = new Writable({
    decodeStrings: false,
    write(chunk, _encoding, done) {
      process.stderr.write(redact(String(chunk)), () => done());
    },
  });
  globalThis.console = new Console(stderr, stderr);
  process.on('uncaughtException', (error) => {
    process.stderr.write(`${redact(error.stack ?? String(error))}\n`, () => process.exit(1));
  });
}
