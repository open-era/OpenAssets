# Image Generation Guide

Generate custom images using [`tools/generate-image.mjs`](../tools/generate-image.mjs) against an OpenAI-compatible `/v1/images/generations` endpoint (defaults to `https://api.openai.com/v1` and model `gpt-image-2.6`). Requires Node.js 22+ with zero external dependencies.

## Setup

Create a local `.env` in the repo root (gitignored; see [`.env.example`](../.env.example)) or export the variables in your shell:

```env
IMAGE_API_BASE_URL=https://api.openai.com/v1
IMAGE_API_KEY=your-api-key-here
IMAGE_MODEL=gpt-image-2.6
```

`OPENAI_API_KEY` and `OPENAI_BASE_URL` are also accepted as fallbacks. Existing environment variables take precedence over `.env`.

## CLI Usage

### Single image

```sh
node tools/generate-image.mjs "<prompt>" --out <file-or-dir> [options]
```

Examples:

```sh
# Transparent PNG icon/sprite
node tools/generate-image.mjs "pixel art health potion icon, centered" \
  --out my-game/assets/potion.png \
  --size 1024x1024 \
  --background transparent \
  --quality high

# Auto-named variations into a directory
node tools/generate-image.mjs "sci-fi ringed planet background" \
  --out my-game/backgrounds \
  --size 1536x1024 \
  --n 2

# Preview request payload and target paths without calling the API
node tools/generate-image.mjs "golden coin icon" --out my-game/coin.png --dry-run
```

### Batch generation

Create a JSON manifest (either an array of specs or `{ defaults, images }`):

```json
{
  "defaults": {
    "size": "1024x1024",
    "background": "transparent",
    "quality": "medium"
  },
  "images": [
    { "prompt": "iron shield RPG icon", "out": "icons/shield.png" },
    { "prompt": "steel helmet RPG icon", "out": "icons/helmet.png" }
  ]
}
```

Run it with bounded concurrency and idempotent skipping:

```sh
node tools/generate-image.mjs --batch jobs.json --out my-game/assets --concurrency 2 --skip-existing
```

## Options

| Flag | Description | Default |
| --- | --- | --- |
| `--out <path>` | Output file path or directory (auto-slugs filename when given a directory) | `.` |
| `--model <id>` | Model ID | `IMAGE_MODEL` or `gpt-image-2.6` |
| `--size <WxH\|auto>` | Image size (e.g. `1024x1024`, `1536x1024`, `1024x1536`, `auto`) | API default |
| `--quality <level>` | `low`, `medium`, `high`, or `auto` | API default |
| `--background <mode>` | `transparent`, `opaque`, or `auto` | API default |
| `--format <ext>` | `png`, `webp`, or `jpeg` (inferred from `--out` extension if omitted) | `png` |
| `--compression <0-100>` | Compression level for `jpeg`/`webp` | API default |
| `--n <1-10>` | Number of images per prompt (`-1`, `-2`, ... appended to filename) | `1` |
| `--batch <file>` | Path to JSON batch manifest | — |
| `--concurrency <n>` | Max parallel requests in `--batch` mode | `2` |
| `--overwrite` | Allow overwriting existing files (otherwise refuses) | `false` |
| `--skip-existing` | Skip prompts whose output file(s) already exist | `false` |
| `--dry-run` | Print payload and target paths without making API calls | `false` |
| `--base-url <url>` | Override API base URL | `IMAGE_API_BASE_URL` |
| `--api-key <key>` | Override API key | `IMAGE_API_KEY` |
| `--timeout <seconds>` | Per-request timeout in seconds | `180` |
| `--retries <count>` | Retries on HTTP 429 / 5xx / network errors | `2` |
| `--json` | Print machine-readable JSON output | `false` |

## Programmatic Usage

```js
import { generateImage, loadEnv } from './tools/generate-image.mjs';

const env = await loadEnv();
const result = await generateImage(
  {
    prompt: 'fantasy crystal gem icon, centered',
    out: 'my-game/assets/gem.png',
    size: '1024x1024',
    background: 'transparent',
    quality: 'medium',
  },
  {
    apiKey: env.IMAGE_API_KEY,
    baseUrl: env.IMAGE_API_BASE_URL,
  },
);
```
