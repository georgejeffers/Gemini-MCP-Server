import { homedir } from 'node:os';
import path from 'node:path';

// Empty strings count as unset: MCP clients often pass through blank settings.
const env = process.env;

// MCP clients start servers without a shell, so "~" arrives unexpanded.
const folder = (dir: string) => path.resolve(dir.trim().replace(/^~(?=$|[/\\])/, homedir()));

export const apiKey = env.GEMINI_API_KEY?.trim() || undefined;
export const textModel = env.GEMINI_MODEL?.trim() || 'gemini-helium';
export const imageModel = env.GEMINI_IMAGE_MODEL?.trim() || 'gemini-nano-banana-3';
export const imageOutputDir = env.GEMINI_IMAGE_OUTPUT_DIR?.trim() ? folder(env.GEMINI_IMAGE_OUTPUT_DIR) : undefined;
export const imageInputDirs = (env.GEMINI_IMAGE_INPUT_DIRS ?? '')
  .split(path.delimiter)
  .filter((dir) => dir.trim())
  .map(folder);
