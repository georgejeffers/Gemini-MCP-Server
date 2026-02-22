import { z } from 'zod';

export const TextModel = z.enum([
  'gemini-2.5-flash',
  'gemini-2.5-pro',
  'gemini-3-flash-preview',
  'gemini-3-pro-preview',
  'gemini-3.1-pro-preview',
]);
export type TextModel = z.infer<typeof TextModel>;

export const ImageModel = z.enum([
  'gemini-2.5-flash-image',
  'gemini-3-pro-image-preview',
]);
export type ImageModel = z.infer<typeof ImageModel>;

export const AspectRatio = z.enum([
  '1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9',
]);
export type AspectRatio = z.infer<typeof AspectRatio>;

export const ImageSize = z.enum(['1K', '2K', '4K']);
export type ImageSize = z.infer<typeof ImageSize>;
