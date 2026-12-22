import type { Interactions } from '@google/genai';
import type { ContentBlock } from '@modelcontextprotocol/server';
import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, mkdtemp, open, realpath, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { imageInputDirs, imageOutputDir } from './config.ts';

export interface Image {
  data: string;
  mimeType: string;
}

const MB = 1024 * 1024;
// Google accepts 100 MB per request, and base64 adds a third.
const MAX_INPUT_BYTES = 70 * MB;
// Larger results break some MCP clients, so the rest goes to files.
const MAX_INLINE_BYTES = 2 * MB;

export function imagesIn(content: Interactions.Content[]): Image[] {
  return content.flatMap((part) =>
    part.type === 'image' && part.data ? [{ data: part.data, mimeType: part.mime_type ?? 'image/png' }] : [],
  );
}

function detectType(bytes: Buffer): string | undefined {
  if (bytes.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) return 'image/png';
  if (bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'image/jpeg';
  if (bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return undefined;
}

/** Turns tool arguments into Gemini input. Checks content, not file names, so other files cannot be sent. */
export async function loadImages(sources: { data?: string; path?: string }[]): Promise<Interactions.ImageContent[]> {
  const images: Interactions.ImageContent[] = [];
  let left = MAX_INPUT_BYTES;
  // One at a time, so that the size limit applies before more is read into memory.
  for (const [i, source] of sources.entries()) {
    const label = sources.length > 1 ? `Image ${i + 1}` : 'The input image';
    if ((source.data === undefined) === (source.path === undefined)) {
      throw new Error(`${label}: give either base64 data or a file path, not both.`);
    }
    const bytes =
      source.path !== undefined
        ? await readAllowedFile(source.path, left)
        : Buffer.from(source.data!.replace(/^data:[^,]*,/, ''), 'base64');
    left -= bytes.length;
    if (left < 0) throw tooLarge();
    const mimeType = detectType(bytes);
    if (!mimeType) throw new Error(`${label} is not a PNG, JPEG or WebP image, so nothing was sent to Gemini.`);
    images.push({ type: 'image', mime_type: mimeType, data: bytes.toString('base64') });
  }
  return images;
}

const tooLarge = () =>
  new Error(
    `The input images are over ${MAX_INPUT_BYTES / MB} MB in total, the most one request can hold, so nothing was sent to Gemini. Use fewer or smaller images.`,
  );

async function readAllowedFile(file: string, maxBytes: number): Promise<Buffer> {
  const allowed = [...imageInputDirs, ...(imageOutputDir ? [imageOutputDir] : [])];
  if (allowed.length === 0) {
    throw new Error(
      'Reading image files is off. The user can allow it by setting GEMINI_IMAGE_INPUT_DIRS to one or more folders in the MCP client configuration. Until then, pass the image as base64.',
    );
  }
  // One message for missing and forbidden files, so this cannot be used to probe the disk.
  const refused = new Error(
    `Cannot read "${file}". Give the absolute path of an image inside an allowed folder: ${allowed.join(', ')}.`,
  );
  if (!path.isAbsolute(file)) throw refused;

  const roots = await Promise.all(allowed.map((dir) => realpath(dir).catch(() => undefined)));
  // Resolves symlinks first: a link inside an allowed folder may point outside it.
  const resolve = async () => {
    const real = await realpath(file).catch(() => undefined);
    if (!real || !roots.some((root) => root && isInside(root, real))) throw refused;
    return real;
  };

  // O_NONBLOCK: opening a named pipe would otherwise wait for a writer. Windows does not have it.
  const handle = await open(await resolve(), constants.O_RDONLY | (constants.O_NONBLOCK ?? 0)).catch(() => {
    throw refused;
  });
  try {
    const opened = await handle.stat({ bigint: true });
    if (!opened.isFile()) throw refused;
    // A folder may have been swapped for a link before open, so check that this is still the same file.
    const current = await stat(await resolve(), { bigint: true }).catch(() => undefined);
    if (current?.dev !== opened.dev || current.ino !== opened.ino) throw refused;
    if (opened.size > maxBytes) throw tooLarge();
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

function isInside(root: string, file: string): boolean {
  const relative = path.relative(root, file);
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

/** Returns every image Gemini made: inline while small enough, and as files if configured or too large. */
export async function deliverImages(images: Image[]): Promise<ContentBlock[]> {
  const blocks: ContentBlock[] = [];
  const notes: string[] = [];
  let inlineBytes = 0;

  for (const [i, image] of images.entries()) {
    const name = images.length > 1 ? `Image ${i + 1}` : 'Image';
    const bytes = Buffer.from(image.data, 'base64');
    const fits = inlineBytes + bytes.length <= MAX_INLINE_BYTES;
    let saved = false;
    if (imageOutputDir) {
      try {
        notes.push(`${name} saved to ${await save(imageOutputDir, image, bytes)}`);
        saved = true;
      } catch (error) {
        notes.push(`${name} could not be saved to GEMINI_IMAGE_OUTPUT_DIR: ${(error as Error).message}`);
      }
    }
    if (!fits && !saved) {
      try {
        const file = await save(await mkdtemp(path.join(tmpdir(), 'gemini-mcp-')), image, bytes);
        notes.push(
          `${name} (${(bytes.length / MB).toFixed(1)} MB) is too large to return inline, so it was saved to a temporary file: ${file}`,
        );
        saved = true;
      } catch {
        // Better a result that may be too large for the client than losing an image that was paid for.
      }
    }
    if (fits || !saved) {
      inlineBytes += bytes.length;
      blocks.push({ type: 'image', data: image.data, mimeType: image.mimeType });
    }
  }
  if (notes.length > 0) blocks.push({ type: 'text', text: notes.join('\n') });
  return blocks;
}

async function save(dir: string, image: Image, bytes: Buffer): Promise<string> {
  const extension = image.mimeType === 'image/jpeg' ? 'jpg' : (/^image\/(\w+)/.exec(image.mimeType)?.[1] ?? 'bin');
  const stamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, '');
  const file = path.resolve(dir, `gemini-${stamp}-${randomBytes(3).toString('hex')}.${extension}`);
  await mkdir(dir, { recursive: true });
  await writeFile(file, bytes, { flag: 'wx' });
  return file;
}
