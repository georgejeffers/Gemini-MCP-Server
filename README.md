# Gemini MCP Server

An MCP server that lets Claude, Cursor, VS Code, Codex and other [Model Context Protocol](https://modelcontextprotocol.io) clients use Google's Gemini API. Your assistant can ask Gemini a question, hold a multi-turn chat with it, search Google with sources, run Python in Google's sandbox, and create or edit images with Nano Banana.

It is for people who already work in an MCP client and want Gemini available inside it. It runs on your computer over stdio with your own Gemini API key. It is a community project, not a Google product.

<a href="https://glama.ai/mcp/servers/ejwvacw7s0">
  <img width="380" height="200" src="https://glama.ai/mcp/servers/ejwvacw7s0/badge" alt="Gemini MCP Server on Glama" />
</a>

## Tools

| Tool | What it does | Default model |
| --- | --- | --- |
| `generate_text` | Sends one prompt and returns Gemini's reply | `gemini-helium` |
| `chat` | Multi-turn conversation; pass the returned `sessionId` to continue | `gemini-helium` |
| `generate_with_search` | Answers from live Google Search, with source URLs and the text each one supports | `gemini-helium` |
| `code_execution` | Gemini writes Python and runs it in Google's sandbox; returns code, output and charts | `gemini-helium` |
| `generate_image` | Creates an image from text | `gemini-nano-banana-3` |
| `edit_image` | Changes one image | `gemini-nano-banana-3` |
| `edit_image_multi` | Makes one image from 1 to 14 reference images | `gemini-nano-banana-3` |

Every tool takes an optional `model`, so you can use any current Gemini API model without waiting for an update here.

## Install

You need [Node.js](https://nodejs.org) 22 or newer, Git, and a [Gemini API key](https://aistudio.google.com/apikey).

The package is not on npm. The npm package called `gemini-mcp-server` is a different project.

```bash
git clone https://github.com/georgejeffers/Gemini-MCP-Server.git
cd Gemini-MCP-Server
npm ci
npm run build
pwd
```

`pwd` prints the folder to use in place of `/absolute/path/to/Gemini-MCP-Server` below.

### Claude Desktop, Cursor and most other clients

Add this to the client's MCP configuration, then restart the client. In Claude Desktop, open Settings > Developer > Edit Config. In Cursor, the file is `~/.cursor/mcp.json`.

```json
{
  "mcpServers": {
    "gemini": {
      "command": "node",
      "args": ["/absolute/path/to/Gemini-MCP-Server/dist/index.js"],
      "env": {
        "GEMINI_API_KEY": "your-api-key"
      }
    }
  }
}
```

### Claude Code

```bash
claude mcp add gemini --scope user --env GEMINI_API_KEY=your-api-key -- node /absolute/path/to/Gemini-MCP-Server/dist/index.js
```

### Codex

```bash
codex mcp add gemini --env GEMINI_API_KEY=your-api-key -- node /absolute/path/to/Gemini-MCP-Server/dist/index.js
```

### VS Code

Put this in `.vscode/mcp.json`. VS Code asks for the key and stores it for you.

```json
{
  "inputs": [
    { "type": "promptString", "id": "gemini-key", "description": "Gemini API key", "password": true }
  ],
  "servers": {
    "gemini": {
      "type": "stdio",
      "command": "node",
      "args": ["/absolute/path/to/Gemini-MCP-Server/dist/index.js"],
      "env": { "GEMINI_API_KEY": "${input:gemini-key}" }
    }
  }
}
```

### Without cloning

`npx` can build and run it straight from GitHub. The first start is slow because it installs and compiles, and you get whatever is on the default branch. npm 12 and newer refuse GitHub packages without `--allow-git=root`; older versions ignore it.

```json
{
  "mcpServers": {
    "gemini": {
      "command": "npx",
      "args": ["-y", "--allow-git=root", "github:georgejeffers/Gemini-MCP-Server"],
      "env": {
        "GEMINI_API_KEY": "your-api-key"
      }
    }
  }
}
```

### Docker

Run `docker build -t gemini-mcp-server .` in the cloned folder, then:

```json
{
  "mcpServers": {
    "gemini": {
      "command": "docker",
      "args": ["run", "-i", "--rm", "-e", "GEMINI_API_KEY", "gemini-mcp-server"],
      "env": {
        "GEMINI_API_KEY": "your-api-key"
      }
    }
  }
}
```

Image files stay inside the container unless you mount a folder and point the settings below at it.

## Settings

Set these in the same `env` block as the key.

| Variable | Purpose | Default |
| --- | --- | --- |
| `GEMINI_API_KEY` | Your Gemini API key. Needed to use the tools, not to list them | none |
| `GEMINI_MODEL` | Default model for the text tools | `gemini-helium` |
| `GEMINI_IMAGE_MODEL` | Default model for the image tools | `gemini-nano-banana-3` |
| `GEMINI_IMAGE_OUTPUT_DIR` | Folder where every generated image is saved | off |
| `GEMINI_IMAGE_INPUT_DIRS` | Folders the image tools may read from, separated by `:` (`;` on Windows) | off |

To edit images by file path, set the last two, for example:

```json
{
  "GEMINI_API_KEY": "your-api-key",
  "GEMINI_IMAGE_OUTPUT_DIR": "~/Pictures/gemini",
  "GEMINI_IMAGE_INPUT_DIRS": "~/Pictures:~/Downloads"
}
```

## Example prompts

- "Ask Gemini to review this function and tell me where you disagree with it."
- "Start a chat with Gemini about our database schema, then ask it follow-up questions."
- "Use Gemini to search for the latest Node.js release and give me the sources."
- "Have Gemini plot this CSV data and work out the correlation."
- "Make a 16:9 picture of a lighthouse at dawn."
- "Make the sky purple in ~/Pictures/beach.jpg."

A search result has this layout. The text here is made up to show the format.

```text
Spain won Euro 2024, defeating England 2-1 in the final.

Sources (keep these links with the answer):
1. uefa.com: https://www.uefa.com/euro2024/news/example
   Supports: "Spain won Euro 2024, defeating England 2-1 in the final."

Google searches: UEFA Euro 2024 winner
```

## Choosing a model

These were current on 22 December 2026. Google's [model list](https://ai.google.dev/gemini-api/docs/models) and [deprecations page](https://ai.google.dev/gemini-api/docs/deprecations) are the authority.

| Model | Good for |
| --- | --- |
| `gemini-helium` | Most text work |
| `gemini-4-neon`, `gemini-4-carbon` | The hardest problems; slower and dearer |
| `gemini-3.5-flash-lite` | Simple or high-volume text work; much cheaper than `gemini-helium` |
| `gemini-nano-banana-3` | Most image work, up to 8K |
| `gemini-3-pro-image` | Complex layouts and exact text, up to 4K |
| `gemini-3.1-flash-lite-image` | Fast images, 1K only |
| `gemini-3.1-flash-image` | Small 512-pixel images, also up to 4K |

If a model has been retired, the error lists the models your key can use. `gemini-flash-latest` is Google's own alias for its newest Flash model, if you would rather follow that than pick one.

Text tools also take `thinkingLevel` (`minimal`, `low`, `medium`, `high`, `xhigh`). `gemini-helium` defaults to `high`; lower levels are faster and cheaper. `temperature` still works for older models, but Gemini 3.5 and newer ignore it.

## Limits

- Chat sessions live in the server's memory. They end when the client restarts the server, and only the 100 most recently used are kept.
- Gemini sees only what is passed to the tool. It cannot see your conversation, files or screen.
- `code_execution` runs Python only, for up to 30 seconds per run, with a [fixed set of libraries](https://ai.google.dev/gemini-api/docs/code-execution#supported-libraries).
- Input images must be PNG, JPEG or WebP, and at most 70 MB in total per call. That fits Google's [100 MB per request](https://ai.google.dev/gemini-api/docs/file-input-methods), since sending an image adds a third to its size. One Google page still says 20 MB, so Google may turn down large requests; the error will say so.
- Images are returned inline up to 2 MB per call. Larger ones are saved to `GEMINI_IMAGE_OUTPUT_DIR`, or to a temporary folder if that is not set, and the tool returns the path.
- A call stops after 10 minutes. Google may still bill it. If a long answer is interrupted, you get the part that arrived, marked as truncated.
- Audio, video, PDFs, embeddings and Vertex AI are not supported.

## Questions

### What does it cost?

The server is free. Google bills your API key at its [Gemini API prices](https://ai.google.dev/gemini-api/docs/pricing). `gemini-helium` and `gemini-3.5-flash-lite` have a free tier for text. On the current default models, image generation and Google Search need a paid plan. Search is billed per query, and one prompt can run several.

### What happens to my data?

Your prompts and images go to Google under the [Gemini API terms](https://ai.google.dev/gemini-api/terms). The server asks Google not to store each interaction (`store: false`). Google still processes it, may use free-tier content to improve its products, and keeps search prompts and answers for 30 days. The server itself has no telemetry and writes nothing to disk except images. Your API key is removed from everything it returns or logs.

### Can it read files on my computer?

Only images, and only after you set `GEMINI_IMAGE_INPUT_DIRS` or `GEMINI_IMAGE_OUTPUT_DIR`. It resolves symbolic links before checking the folder, and checks the file's content, so a renamed document is refused. Anything it reads is sent to Google, so allow only folders you are happy to share. Generated images get new names and never replace a file.

### Why does my client ask before running a tool?

The tools are not marked read-only, because each call sends data to Google and can cost money. Most clients let you allow a tool permanently.

### May I show search results to other people?

Google's [terms for Grounding with Google Search](https://ai.google.dev/gemini-api/terms#grounding-with-google-search) say that grounded results may be displayed only together with their Search Suggestions, and only to the end user who submitted the prompt. They also forbid changing the results, and limit storing them. Read them before you publish, share or automate anything built on `generate_with_search`. The tool returns the Search Suggestions as an HTML resource next to the answer; not every MCP client displays it.

## Troubleshooting

| Problem | Fix |
| --- | --- |
| "GEMINI_API_KEY is not set" | Put the key in the `env` block of this server's configuration and restart the client. Keys exported in your shell often do not reach desktop apps |
| The client cannot start the server | Check the path in `args` is absolute and ends in `dist/index.js`, and that you ran `npm run build`. If `node` is not found, use the full path that `which node` prints |
| "Model was not found" | The model is retired or not open to your key. Pick one from the list in the error, or change `GEMINI_MODEL` or `GEMINI_IMAGE_MODEL` |
| "Rate limit or quota reached" | Wait, use another model, or check your [limits in AI Studio](https://aistudio.google.com/rate-limit) |
| "The call may have been billed" | The connection broke or time ran out after the request was sent. Check your usage in AI Studio before repeating a large image or a long prompt |
| Calls time out | Lower `thinkingLevel`, pick a faster model, or raise the client's tool timeout. The server reports progress every 10 seconds to clients that ask for it |
| "Reading image files is off" | Set `GEMINI_IMAGE_INPUT_DIRS` |

## Development

```bash
npm ci
npm run typecheck
npm run build
npm test
```

If you set `GOOGLE_GENAI_DEBUG=true`, the Google SDK logs every request and reply to stderr, prompts included.

The tests start the built server and use the real Google SDK against a local stub, so they need no key. They cover MCP protocol versions 2025 and 2026-07-28. `SLOW_TESTS=1 npm test` adds a five-minute check of long waits. To check against the real API, which makes 5 billable calls:

```bash
GEMINI_API_KEY=your-api-key npm run test:live
```

Add `-- --image` for one image call as well.

Changes are listed in [CHANGELOG.md](CHANGELOG.md).

## License

[MIT](LICENSE.txt)
