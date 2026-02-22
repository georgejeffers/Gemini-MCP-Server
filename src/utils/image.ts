const MAX_IMAGE_SIZE = 2 * 1024 * 1024; // 2MB — conservative limit for MCP stdio transport

export function validateImageSize(base64: string): boolean {
  const sizeInBytes = Math.ceil(base64.length * 3 / 4);
  return sizeInBytes <= MAX_IMAGE_SIZE;
}

export function extractImageFromResponse(response: any): { data: string; mimeType: string } | null {
  const parts = response?.candidates?.[0]?.content?.parts;
  if (!parts) return null;
  for (const part of parts) {
    if (part.inlineData) {
      return {
        data: part.inlineData.data,
        mimeType: part.inlineData.mimeType,
      };
    }
  }
  return null;
}
