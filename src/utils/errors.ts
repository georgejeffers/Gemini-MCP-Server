export function formatToolError(error: unknown) {
  const text = error instanceof Error ? error.message : String(error);
  return {
    content: [{ type: 'text' as const, text }],
    isError: true,
  };
}
