# Changelog

## 3.0.0 - 2026-12-22

Tool names, `GEMINI_API_KEY` and the start command (`node dist/index.js`) are unchanged.

### You may need to act

- Node.js 22 or newer is required (Google's SDK needs it).
- `gemini-3-pro-preview` and `gemini-3-pro-image-preview` have been shut down by Google. If you name them in prompts or rules, use `gemini-helium` and `gemini-3-pro-image`, or leave the model out.
- Tools are no longer marked read-only, because they send data to Google and use paid quota. Your client may ask for permission where it did not before.
- `edit_image` and `edit_image_multi` keep the shape of the input image instead of forcing a square. Pass `aspectRatio: "1:1"` for the old result.
- Unknown tool arguments are refused instead of being silently ignored.
- The Smithery install is gone: Smithery retired its CLI and hosted connections on 31 October 2026. Use the README instructions.

### Changed

- Default models are now `gemini-helium` for text and `gemini-nano-banana-3` for images. The old defaults were retired by Google. Change them with `GEMINI_MODEL` and `GEMINI_IMAGE_MODEL`.
- `model` accepts any Gemini model ID instead of a fixed list, and `edit_image_multi` now has it too.
- Requests use Google's Interactions API with storage turned off.
- `chat` sessions no longer expire after 30 minutes. They last until the server stops, up to the 100 most recently used. `model` and `systemInstruction` now take effect when passed to an existing session; before, they were ignored.
- The server supports MCP 2026-07-28 as well as the 2025 versions.
- It starts and lists its tools without an API key.

### Added

- `imagePath` on `edit_image` and `path` on `edit_image_multi`, limited to folders set in `GEMINI_IMAGE_INPUT_DIRS`.
- `GEMINI_IMAGE_OUTPUT_DIR` saves every generated image.
- `thinkingLevel` on the text tools, `temperature` and `maxOutputTokens` on `chat`, 512-pixel and 8K images, and four more aspect ratios.
- Progress updates during long calls, and cancellation.

### Fixed

- `generate_with_search` returns its sources, search queries and Google's Search Suggestions. They were dropped before.
- An unknown or expired `chat` session is an error. Before, it silently started a new conversation.
- A failed `chat` turn no longer leaves a session behind, and parallel messages to one session run in order.
- Blocked and empty replies are errors, and cut-off replies are marked. Before, they looked like successful results.
- Images over 2 MB are saved to a file instead of being thrown away after you paid for them, and every image Gemini returns is delivered, not just the first.
- Image types are detected, so a JPEG sent without `mimeType` is no longer labelled PNG.
- `code_execution` returns charts, and says so when Gemini did not run any code.
- Errors say what went wrong and what to do next, and whether the call may have been billed.
- The API key is removed from errors, results and logs. Google's messages can quote it.
- Calls longer than 5 minutes work on Node 22. A long answer that is interrupted returns the part that arrived.
- The README's configuration pointed at a file that did not exist and was not valid for any client.
