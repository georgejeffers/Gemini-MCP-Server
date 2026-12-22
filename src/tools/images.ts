import type { Interactions } from '@google/genai';
import type { McpServer, ServerContext } from '@modelcontextprotocol/server';
import * as z from 'zod';
import { imageModel } from '../config.ts';
import { ask } from '../gemini.ts';
import { deliverImages, imagesIn, loadImages } from '../images.ts';
import { redact } from '../redact.ts';
import { annotations, modelId, textBlock } from './shared.ts';

const imageInputs = {
  model: modelId
    .default(imageModel)
    .describe(
      'Gemini image model ID. Examples: gemini-nano-banana-3 (default choice, up to 8K), gemini-3-pro-image (complex layouts and exact text, up to 4K), gemini-3.1-flash-lite-image (fastest, 1K only).',
    ),
  aspectRatio: z
    .enum(['1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9', '1:4', '4:1', '1:8', '8:1'])
    .optional()
    .describe('Width:height. Omit to match the input image, or for a square when there is none. 1:4, 4:1, 1:8 and 8:1 do not work on gemini-3-pro-image or gemini-2.5-flash-image.'),
  imageSize: z
    .enum(['512', '1K', '2K', '4K', '8K'])
    .optional()
    .describe('Resolution. Omit for 1K. Larger sizes cost more and can take minutes. 512 works only on gemini-3.1-flash-image and 8K only on gemini-nano-banana-3. gemini-3.1-flash-lite-image and gemini-2.5-flash-image make 1K only.'),
};

const RESULT_NOTE =
  'Returns the image itself, plus a file path when the server saves images to disk or the image is over 2 MB. All images carry Google\'s SynthID watermark. Each call is billed; there is no free tier for image models.';

const mimeType = z
  .enum(['image/png', 'image/jpeg', 'image/webp'])
  .optional()
  .describe('Not needed: the type is detected from the image itself');

async function makeImages(
  ctx: ServerContext,
  input: { prompt: string; model: string; aspectRatio?: string; imageSize?: string },
  references: Interactions.ImageContent[],
) {
  const reply = await ask(ctx, {
    model: input.model,
    input: [{ type: 'text', text: input.prompt }, ...references],
    response_format: [
      { type: 'text' },
      { type: 'image', aspect_ratio: input.aspectRatio, image_size: input.imageSize },
    ],
  });
  const images = imagesIn(reply.output);
  const said = reply.text ? ` Gemini said: "${redact(reply.text).slice(0, 500)}"` : '';
  if (images.length === 0) {
    throw new Error(
      reply.cutOff
        ? `No image was made. ${reply.cutOff.reason} Try a simpler prompt, a smaller imageSize or another image model.${said}`
        : `Gemini returned no image. Change the prompt, and check that "${input.model}" is an image model.${said}`,
    );
  }
  const notes = reply.cutOff ? [`[Incomplete: images may be missing or unfinished. ${reply.cutOff.reason}]`] : [];
  if (reply.text) notes.push(reply.text);
  return { content: [...(await deliverImages(images)), ...notes.map(textBlock)] };
}

export function registerImages(server: McpServer): void {
  server.registerTool(
    'generate_image',
    {
      title: 'Generate an image with Gemini',
      description:
        `Create a new image from a text description with a Google Gemini image model (Nano Banana). To change or combine existing images use edit_image or edit_image_multi. Not for diagrams or charts that must match exact data. ${RESULT_NOTE}`,
      inputSchema: z.strictObject({
        prompt: z
          .string()
          .min(1)
          .describe('Describe the scene in full sentences: subject, setting, style, lighting, and any text to show, in quotes'),
        ...imageInputs,
      }),
      annotations,
    },
    (input, ctx) => makeImages(ctx, input, []),
  );

  server.registerTool(
    'edit_image',
    {
      title: 'Edit an image with Gemini',
      description:
        `Change one existing image by describing the edit, with a Google Gemini image model (Nano Banana). Give the image as imagePath or as base64 in image, not both. For several input images use edit_image_multi. The original file is never changed. ${RESULT_NOTE}`,
      inputSchema: z.strictObject({
        prompt: z.string().min(1).describe('What to change and what to keep, for example "Make the sky orange; keep everything else the same"'),
        imagePath: z
          .string()
          .optional()
          .describe('Absolute path of a PNG, JPEG or WebP file, 70 MB at most. Must be in a folder the user has allowed (GEMINI_IMAGE_INPUT_DIRS or GEMINI_IMAGE_OUTPUT_DIR)'),
        image: z.string().min(1).optional().describe('Base64 of a PNG, JPEG or WebP image. Prefer imagePath when the image is a file'),
        mimeType,
        ...imageInputs,
      }),
      annotations,
    },
    async ({ image, imagePath, ...input }, ctx) =>
      makeImages(ctx, input, await loadImages([{ data: image, path: imagePath }])),
  );

  server.registerTool(
    'edit_image_multi',
    {
      title: 'Combine images with Gemini',
      description:
        `Make one image from 1 to 14 reference images and a text prompt with a Google Gemini image model (Nano Banana), for example to put a product into a scene or copy a style. For a change to a single image use edit_image. The original files are never changed. ${RESULT_NOTE}`,
      inputSchema: z.strictObject({
        prompt: z.string().min(1).describe('The image to make. Refer to the references by order: "the first image", "the second image"'),
        images: z
          .array(
            z.strictObject({
              path: z.string().optional().describe('Absolute path of a PNG, JPEG or WebP file in a folder the user has allowed'),
              data: z.string().min(1).optional().describe('Base64 of a PNG, JPEG or WebP image. Prefer path when the image is a file'),
              mimeType,
            }),
          )
          .min(1)
          .max(14)
          .describe('Reference images in order. Give each one path or data, not both. All images together may be 70 MB at most'),
        ...imageInputs,
      }),
      annotations,
    },
    async ({ images, ...input }, ctx) =>
      makeImages(ctx, input, await loadImages(images)),
  );
}
