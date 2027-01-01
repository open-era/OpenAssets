#!/usr/bin/env node
// SPDX-License-Identifier: MIT
/** Generate images via an OpenAI-compatible /v1/images/generations endpoint (default: gpt-image-2.6). */
import { createHash } from 'node:crypto';
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  LIFECYCLE_STATES,
  LifecycleError,
  LifecycleStore,
  canDeleteLocalOriginal,
  safeCleanupOriginals,
  verifyLocalAsset,
} from './lib/ingestion-lifecycle.mjs';

export const DEFAULT_BASE_URL = 'https://api.openai.com/v1';
export const DEFAULT_MODEL = 'gpt-image-2.6';
export const DEFAULT_FORMAT = 'png';
export const DEFAULT_TIMEOUT_SECONDS = 180;
export const DEFAULT_RETRIES = 2;

const IMAGE_EXTENSIONS = new Set(['.png', '.webp', '.jpg', '.jpeg']);
const VALID_FORMATS = new Set(['png', 'webp', 'jpeg']);
const VALID_QUALITIES = new Set(['low', 'medium', 'high', 'auto']);
const VALID_BACKGROUNDS = new Set(['transparent', 'opaque', 'auto']);

const help = `OpenAssets Image Generator · OpenAI-compatible /images/generations CLI

Usage:
  node tools/generate-image.mjs "<prompt>" --out <file-or-dir> [options]
  node tools/generate-image.mjs --batch <manifest.json> [--out <dir>] [options]

Options:
  --out <path>            Output file path or directory (default: .)
  --model <id>            Model ID (default: IMAGE_MODEL or ${DEFAULT_MODEL})
  --size <WxH|auto>       Image dimensions, e.g. 1024x1024, 1536x1024, 1024x1536, auto
  --quality <level>       low | medium | high | auto
  --background <mode>     transparent | opaque | auto
  --format <ext>          png | webp | jpeg (inferred from --out extension if omitted)
  --compression <0-100>   Compression level for jpeg/webp
  --n <count>             Number of images per prompt (1-10, default: 1)
  --batch <file>          JSON manifest: array of specs or { defaults, images }
  --concurrency <count>   Parallel requests for --batch (default: 2)
  --overwrite             Overwrite existing output files
  --skip-existing         Skip prompts whose output files already exist
  --continue-on-error     Continue batch on per-item errors instead of aborting
  --dry-run               Print request payloads and output paths without calling API
  --base-url <url>        API base URL (default: IMAGE_API_BASE_URL or ${DEFAULT_BASE_URL})
  --api-key <key>         API key (default: IMAGE_API_KEY or OPENAI_API_KEY)
  --timeout <seconds>     Per-request timeout in seconds (default: ${DEFAULT_TIMEOUT_SECONDS})
  --retries <count>       Retries on 408/429/5xx/network/malformed responses (0-10, default: ${DEFAULT_RETRIES})
  --lifecycle-dir <dir>   Durable ingestion lifecycle state directory (enables GENERATING->GENERATED->LOCALLY_VERIFIED tracking & safe-cleanup guard)
  --pack-id <id>          Pack ID for lifecycle tracking (default: generated-images)
  --asset-id <pack/slug>  Asset ID for lifecycle tracking (derived from pack-id and output stem if omitted)
  --json                  Output JSON
  --help, -h              Show this help message

Environment (.env in current working directory or repo root is loaded automatically):
  IMAGE_API_KEY           API bearer token (fallback: OPENAI_API_KEY)
  IMAGE_API_BASE_URL      Base URL (fallback: OPENAI_BASE_URL, default: ${DEFAULT_BASE_URL})
  IMAGE_MODEL             Default model (default: ${DEFAULT_MODEL})
  OPENASSETS_LIFECYCLE_DIR Optional durable lifecycle state directory

Batch manifest example (jobs.json):
  {
    "defaults": { "size": "1024x1024", "background": "transparent", "quality": "high" },
    "images": [
      { "prompt": "pixel art health potion icon", "out": "icons/potion.png" },
      { "prompt": "pixel art iron sword icon", "out": "icons/sword.png" }
    ]
  }`;

export function parseDotEnv(content) {
  const result = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    result[key] = value;
  }
  return result;
}

export async function loadEnv(cwd = process.cwd(), baseEnv = process.env) {
  const merged = {};
  const repoRoot = fileURLToPath(new URL('../', import.meta.url));
  const candidates = Array.from(new Set([path.resolve(repoRoot, '.env'), path.resolve(cwd, '.env')]));
  for (const file of candidates) {
    try {
      const text = await readFile(file, 'utf8');
      Object.assign(merged, parseDotEnv(text));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  return { ...merged, ...baseEnv };
}

export function parseArgs(args) {
  const values = [];
  const flags = {};
  const switches = new Set(['overwrite', 'skip-existing', 'continue-on-error', 'dry-run', 'json', 'help']);
  const valued = new Set([
    'out', 'model', 'size', 'quality', 'background', 'format',
    'compression', 'n', 'batch', 'concurrency', 'base-url', 'api-key',
    'timeout', 'retries', 'lifecycle-dir', 'pack-id', 'asset-id',
  ]);
  const integers = new Set(['compression', 'n', 'concurrency', 'timeout', 'retries']);

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '-h') {
      flags.help = true;
      continue;
    }
    if (!arg.startsWith('--')) {
      values.push(arg);
      continue;
    }
    const eq = arg.indexOf('=');
    const key = eq >= 0 ? arg.slice(2, eq) : arg.slice(2);
    if (switches.has(key)) {
      flags[key] = true;
      continue;
    }
    if (!valued.has(key)) {
      throw new Error('Unknown option --' + key);
    }
    const rawValue = eq >= 0 ? arg.slice(eq + 1) : args[++i];
    if (rawValue === undefined || (eq < 0 && rawValue.startsWith('--'))) {
      throw new Error('Missing value for --' + key);
    }
    if (integers.has(key)) {
      const num = Number(rawValue);
      const min = key === 'retries' || key === 'compression' ? 0 : 1;
      if (!Number.isInteger(num) || num < min) {
        throw new Error(`Invalid integer for --${key}: ${rawValue}`);
      }
      if (key === 'compression' && num > 100) {
        throw new Error('Invalid value for --compression (expected 0-100)');
      }
      if (key === 'n' && num > 10) {
        throw new Error('Invalid value for --n (expected 1-10)');
      }
      if (key === 'retries' && num > 10) {
        throw new Error('Invalid value for --retries (expected 0-10)');
      }
      flags[key] = num;
    } else {
      flags[key] = rawValue;
    }
  }
  return { values, flags };
}

function normalizeFormat(raw) {
  if (!raw) return undefined;
  const lower = String(raw).toLowerCase().replace(/^\./, '');
  const normalized = lower === 'jpg' ? 'jpeg' : lower;
  if (!VALID_FORMATS.has(normalized)) {
    throw new Error(`Unsupported format "${raw}" (expected png, webp, or jpeg)`);
  }
  return normalized;
}

function inferFormatFromPath(outPath) {
  const ext = path.extname(outPath).toLowerCase();
  if (!IMAGE_EXTENSIONS.has(ext)) return undefined;
  return ext === '.jpg' ? 'jpeg' : ext.slice(1);
}

export function slugifyPrompt(prompt, maxLength = 48) {
  const base = String(prompt)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLength)
    .replace(/-+$/, '') || 'image';
  const suffix = createHash('sha256').update(String(prompt)).digest('hex').slice(0, 6);
  return `${base}-${suffix}`;
}

export function resolveOutputPaths(out, prompt, format = DEFAULT_FORMAT, count = 1, cwd = process.cwd()) {
  const target = out || '.';
  const ext = path.extname(target).toLowerCase();
  const isFile = IMAGE_EXTENSIONS.has(ext) && !target.endsWith('/') && !target.endsWith('\\');
  const fileExt = format === 'jpeg' ? '.jpg' : `.${format}`;

  let baseDir;
  let stem;
  let finalExt;
  if (isFile) {
    const resolved = path.resolve(cwd, target);
    baseDir = path.dirname(resolved);
    finalExt = ext;
    stem = path.basename(resolved, ext);
  } else {
    baseDir = path.resolve(cwd, target);
    finalExt = fileExt;
    stem = slugifyPrompt(prompt);
  }

  if (count === 1) return [path.join(baseDir, `${stem}${finalExt}`)];
  return Array.from({ length: count }, (_, idx) => path.join(baseDir, `${stem}-${idx + 1}${finalExt}`));
}

async function fileExists(filePath) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

export function buildRequestPayload(spec) {
  if (!spec.prompt || !String(spec.prompt).trim()) {
    throw new Error('Prompt is required');
  }
  if (spec.quality && !VALID_QUALITIES.has(spec.quality)) {
    throw new Error(`Unsupported quality "${spec.quality}" (expected low, medium, high, or auto)`);
  }
  if (spec.background && !VALID_BACKGROUNDS.has(spec.background)) {
    throw new Error(`Unsupported background "${spec.background}" (expected transparent, opaque, or auto)`);
  }

  const payload = {
    model: spec.model || DEFAULT_MODEL,
    prompt: String(spec.prompt).trim(),
  };
  if (spec.size) payload.size = spec.size;
  if (spec.quality) payload.quality = spec.quality;
  if (spec.background) payload.background = spec.background;
  if (spec.n && spec.n > 1) payload.n = spec.n;
  if (spec.explicitFormat) payload.output_format = spec.explicitFormat;
  if (spec.compression !== undefined) payload.output_compression = spec.compression;
  return payload;
}

async function sleep(ms) {
  await new Promise(resolve => setTimeout(resolve, ms));
}

async function fetchWithRetry(url, init, { timeoutMs, retries, fetchImpl, parse, retryBaseDelayMs = 1000 }) {
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const response = await fetchImpl(url, {
        ...init,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) {
        const text = await response.text().catch(() => '');
        const retryable = response.status === 408 || response.status === 429 || response.status >= 500;
        const err = new Error(`API returned HTTP ${response.status}${text ? `: ${text.slice(0, 400)}` : ''}`);
        err.status = response.status;
        err.retryable = retryable;
        if (!retryable || attempt === retries) throw err;
        lastError = err;
      } else {
        return parse ? await parse(response) : response;
      }
    } catch (error) {
      const nonRetryableHttp = error.status && error.status < 500 && error.status !== 408 && error.status !== 429;
      if (nonRetryableHttp || error.retryable === false) throw error;
      if (attempt === retries) throw error;
      lastError = error;
    }
    const baseMs = Math.min(retryBaseDelayMs * 2 ** attempt, 15000);
    const jitterMs = Math.floor(Math.random() * Math.min(500, Math.max(1, Math.floor(baseMs * 0.25))));
    const backoffMs = Math.min(baseMs + jitterMs, 15000);
    await sleep(backoffMs);
  }
  throw lastError;
}

function normalizeCatalogImageFormat(fmt) {
  return fmt === 'jpeg' ? 'jpg' : fmt;
}

function slugifyIdPart(raw, fallback = 'generated') {
  const cleaned = String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || fallback;
}

function deriveLifecycleIds(spec, config, outputPaths) {
  const packId = slugifyIdPart(spec.packId || config.packId || 'generated-images', 'generated-images');
  const assetIds = outputPaths.map((outPath, idx) => {
    if (spec.assetId && outputPaths.length === 1) return spec.assetId;
    if (spec.assetId && outputPaths.length > 1) return `${spec.assetId}-${idx + 1}`;
    const stem = path.basename(outPath, path.extname(outPath));
    return `${packId}/${slugifyIdPart(stem, `image-${idx + 1}`)}`;
  });
  return { packId, assetIds };
}

/**
 * Safely clean up a generated local original ONLY after verified remote storage receipt + retention policy pass.
 */
export async function cleanupGeneratedOriginal({
  filePath,
  packId,
  assetId = null,
  lifecycleDir = null,
  store = null,
  receipt = null,
  expectedSha256 = null,
  minRetentionHours = 24,
  hasVerifiedRemoteCopy = undefined,
  now = Date.now(),
  dryRun = false,
  logger = null,
}) {
  const activeStore = store ?? (lifecycleDir ? new LifecycleStore(lifecycleDir) : null);
  return await safeCleanupOriginals(
    [{ filePath, packId, assetId, receipt, expectedSha256, hasVerifiedRemoteCopy }],
    { store: activeStore, minRetentionHours, now, dryRun, logger, actor: 'generate-image' },
  );
}

export async function generateImage(spec, config = {}) {
  const cwd = config.cwd || process.cwd();
  const fetchImpl = config.fetch || globalThis.fetch;
  const baseUrl = String(config.baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '');
  const apiKey = config.apiKey;
  const timeoutMs = (config.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS) * 1000;
  const retries = config.retries ?? DEFAULT_RETRIES;
  const retryBaseDelayMs = config.retryBaseDelayMs ?? 1000;
  const lifecycleStore = config.lifecycleStore
    ?? (config.lifecycleDir ? new LifecycleStore(path.resolve(cwd, config.lifecycleDir)) : null);

  const inferredFormat = spec.out ? inferFormatFromPath(spec.out) : undefined;
  const explicitFormat = spec.format ? normalizeFormat(spec.format) : (inferredFormat && inferredFormat !== 'png' ? inferredFormat : undefined);
  const format = normalizeFormat(spec.format) || inferredFormat || DEFAULT_FORMAT;
  const catalogFormat = normalizeCatalogImageFormat(format);
  const count = spec.n ?? 1;

  const outputPaths = resolveOutputPaths(spec.out, spec.prompt, format, count, cwd);
  const payload = buildRequestPayload({ ...spec, explicitFormat });

  if (config.dryRun) {
    return {
      status: 'dry-run',
      endpoint: `${baseUrl}/images/generations`,
      payload,
      outputs: outputPaths,
    };
  }

  const existing = [];
  for (const outPath of outputPaths) {
    if (await fileExists(outPath)) existing.push(outPath);
  }
  if (existing.length > 0) {
    if (config.skipExisting && existing.length === outputPaths.length) {
      return {
        status: 'skipped',
        model: payload.model,
        prompt: payload.prompt,
        files: existing.map(p => ({ path: p, status: 'skipped' })),
      };
    }
    if (!config.overwrite) {
      throw new Error(`Refusing to overwrite existing file: ${existing[0]} (pass --overwrite or --skip-existing)`);
    }
    // When durable lifecycle tracking is active, never overwrite an unverified local original without a verified remote receipt.
    if (lifecycleStore) {
      const { packId, assetIds } = deriveLifecycleIds(spec, config, outputPaths);
      for (let i = 0; i < outputPaths.length; i++) {
        const outPath = outputPaths[i];
        if (!existing.includes(outPath)) continue;
        const tracked = await lifecycleStore.getAsset(packId, assetIds[i]);
        if (tracked) {
          const check = await canDeleteLocalOriginal({
            filePath: outPath,
            packId,
            assetId: assetIds[i],
            store: lifecycleStore,
            minRetentionHours: config.minRetentionHours ?? 24,
            now: config.now ?? Date.now(),
          });
          if (!check.allowed) {
            await lifecycleStore.recordCleanupAudit({ ...check, actor: 'generate-image-overwrite' });
            throw new LifecycleError(
              'UNSAFE_CLEANUP_BLOCKED',
              `Refusing to overwrite unverified original ${outPath}: ${check.reasons.join('; ')}`,
              { check },
            );
          }
        }
      }
    }
  }

  if (!apiKey) {
    throw new Error('Missing API key. Set IMAGE_API_KEY (or OPENAI_API_KEY) in environment/.env, or pass --api-key');
  }

  let lifecycleCtx = null;
  if (lifecycleStore) {
    const { packId, assetIds } = deriveLifecycleIds(spec, config, outputPaths);
    await lifecycleStore.createPack(packId, {
      actor: 'generate-image',
      assetFamily: 'image',
      metadata: { model: payload.model },
      ifNotExists: true,
    });
    for (let i = 0; i < outputPaths.length; i++) {
      await lifecycleStore.registerAsset(packId, assetIds[i], {
        format: catalogFormat,
        localPath: outputPaths[i],
        actor: 'generate-image',
        metadata: { prompt: payload.prompt, model: payload.model },
        ifNotExists: true,
      });
    }
    lifecycleCtx = { store: lifecycleStore, packId, assetIds };
  }

  const endpoint = `${baseUrl}/images/generations`;
  let json;
  try {
    json = await fetchWithRetry(
      endpoint,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      },
      {
        timeoutMs,
        retries,
        fetchImpl,
        retryBaseDelayMs,
        parse: async response => {
          const parsed = await response.json();
          if (!Array.isArray(parsed?.data) || parsed.data.length === 0) {
            throw new Error('API response contained no image data');
          }
          return parsed;
        },
      },
    );
  } catch (err) {
    if (lifecycleCtx) {
      const targetState = err?.retryable ? LIFECYCLE_STATES.RETRY_PENDING : LIFECYCLE_STATES.FAILED;
      for (const assetId of lifecycleCtx.assetIds) {
        const cur = await lifecycleCtx.store.getAsset(lifecycleCtx.packId, assetId);
        if (cur && cur.state === LIFECYCLE_STATES.GENERATING) {
          await lifecycleCtx.store.transitionAsset(lifecycleCtx.packId, assetId, targetState, {
            actor: 'generate-image',
            reason: err instanceof Error ? err.message : String(err),
          });
        }
      }
    }
    throw err;
  }

  const files = [];
  const lifecycleAssets = [];
  for (let i = 0; i < json.data.length; i++) {
    const item = json.data[i];
    const targetPath = outputPaths[i] || resolveOutputPaths(spec.out, `${spec.prompt}-${i + 1}`, format, 1, cwd)[0];
    let buffer;
    if (item.b64_json) {
      buffer = Buffer.from(item.b64_json, 'base64');
    } else if (item.url) {
      buffer = await fetchWithRetry(
        item.url,
        { method: 'GET' },
        {
          timeoutMs,
          retries,
          fetchImpl,
          retryBaseDelayMs,
          parse: async imgResp => Buffer.from(await imgResp.arrayBuffer()),
        },
      );
    } else {
      throw new Error(`API image item ${i} contained neither b64_json nor url`);
    }

    await mkdir(path.dirname(targetPath), { recursive: true });
    await writeFile(targetPath, buffer, { flag: config.overwrite ? 'w' : 'wx' });
    const sha256 = createHash('sha256').update(buffer).digest('hex');

    let assetLifecycle = null;
    if (lifecycleCtx) {
      const assetId = lifecycleCtx.assetIds[i]
        || `${lifecycleCtx.packId}/${slugifyIdPart(path.basename(targetPath, path.extname(targetPath)), `image-${i + 1}`)}`;
      await lifecycleCtx.store.registerAsset(lifecycleCtx.packId, assetId, {
        format: catalogFormat,
        localPath: targetPath,
        actor: 'generate-image',
        ifNotExists: true,
      });
      const currentAsset = await lifecycleCtx.store.getAsset(lifecycleCtx.packId, assetId);
      if (currentAsset.state === LIFECYCLE_STATES.GENERATING) {
        await lifecycleCtx.store.transitionAsset(lifecycleCtx.packId, assetId, LIFECYCLE_STATES.GENERATED, {
          actor: 'generate-image',
          evidence: { filePath: targetPath, bytes: buffer.length, sha256, format: catalogFormat },
        });
      }
      const verification = await verifyLocalAsset({
        filePath: targetPath,
        format: catalogFormat,
        expectedSha256: sha256,
        expectedBytes: buffer.length,
        packId: lifecycleCtx.packId,
        assetId,
        store: lifecycleCtx.store,
        actor: 'generate-image',
      });
      if (!verification.ok) {
        throw new LifecycleError(
          'LOCAL_VERIFICATION_FAILED',
          `Generated image failed local verification (${targetPath}): ${verification.errors.join('; ')}`,
          { packId: lifecycleCtx.packId, assetId, verification },
        );
      }
      assetLifecycle = {
        assetId,
        state: verification.state ?? LIFECYCLE_STATES.LOCALLY_VERIFIED,
        width: verification.width,
        height: verification.height,
        verifiedAt: verification.verifiedAt,
      };
      lifecycleAssets.push(assetLifecycle);
    }

    files.push({
      path: targetPath,
      bytes: buffer.length,
      sha256,
      ...(item.revised_prompt ? { revisedPrompt: item.revised_prompt } : {}),
      ...(assetLifecycle ? { lifecycle: assetLifecycle } : {}),
    });
  }

  return {
    status: 'generated',
    model: payload.model,
    prompt: payload.prompt,
    ...(json.background ? { background: json.background } : {}),
    ...(json.usage ? { usage: json.usage } : {}),
    files,
    ...(lifecycleCtx ? {
      lifecycle: {
        stateDir: lifecycleCtx.store.stateDir,
        packId: lifecycleCtx.packId,
        assets: lifecycleAssets,
      },
    } : {}),
  };
}

function formatBytes(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

export async function generateBatch(manifest, config = {}) {
  const items = Array.isArray(manifest) ? manifest : manifest?.images;
  const defaults = Array.isArray(manifest) ? {} : (manifest?.defaults || {});
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error('Batch manifest must be a non-empty array or an object with a non-empty "images" array');
  }

  const concurrency = Math.max(1, config.concurrency ?? 2);
  const baseOut = config.out;
  const results = new Array(items.length);
  let cursor = 0;
  let completed = 0;

  async function worker() {
    while (cursor < items.length) {
      const index = cursor++;
      const merged = { ...defaults, ...items[index] };
      if (baseOut && merged.out && !path.isAbsolute(merged.out)) {
        merged.out = path.join(baseOut, merged.out);
      } else if (baseOut && !merged.out) {
        merged.out = baseOut;
      }
      if (config.model && !items[index].model) merged.model = config.model;
      if (config.size && !items[index].size) merged.size = config.size;
      if (config.quality && !items[index].quality) merged.quality = config.quality;
      if (config.background && !items[index].background) merged.background = config.background;
      if (config.format && !items[index].format) merged.format = config.format;
      if (config.compression !== undefined && items[index].compression === undefined) merged.compression = config.compression;
      if (config.n && !items[index].n) merged.n = config.n;

      let result;
      if (config.continueOnError) {
        try {
          result = await generateImage(merged, config);
        } catch (err) {
          result = {
            status: 'failed',
            prompt: merged.prompt,
            out: merged.out,
            error: err instanceof Error ? err.message : String(err),
          };
        }
      } else {
        result = await generateImage(merged, config);
      }

      results[index] = result;
      completed++;
      if (typeof config.onProgress === 'function') {
        config.onProgress({
          index,
          completed,
          total: items.length,
          item: merged,
          result,
        });
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()));
  return results;
}

export async function main(args, { cwd = process.cwd(), env, fetch: fetchImpl } = {}) {
  const { values, flags } = parseArgs(args);
  if (flags.help || (!flags.batch && values.length === 0)) {
    console.log(help);
    return;
  }

  const loadedEnv = env || await loadEnv(cwd);
  const config = {
    cwd,
    fetch: fetchImpl || globalThis.fetch,
    baseUrl: flags['base-url'] || loadedEnv.IMAGE_API_BASE_URL || loadedEnv.OPENAI_BASE_URL || DEFAULT_BASE_URL,
    apiKey: flags['api-key'] || loadedEnv.IMAGE_API_KEY || loadedEnv.OPENAI_API_KEY,
    timeoutSeconds: flags.timeout ?? DEFAULT_TIMEOUT_SECONDS,
    retries: flags.retries ?? DEFAULT_RETRIES,
    overwrite: Boolean(flags.overwrite),
    skipExisting: Boolean(flags['skip-existing']),
    continueOnError: Boolean(flags['continue-on-error']),
    dryRun: Boolean(flags['dry-run']),
    concurrency: flags.concurrency ?? 2,
    out: flags.out,
    model: flags.model || loadedEnv.IMAGE_MODEL || DEFAULT_MODEL,
    size: flags.size,
    quality: flags.quality,
    background: flags.background,
    format: flags.format,
    compression: flags.compression,
    n: flags.n,
    lifecycleDir: flags['lifecycle-dir'] || loadedEnv.OPENASSETS_LIFECYCLE_DIR,
    packId: flags['pack-id'],
    assetId: flags['asset-id'],
  };

  let results;
  let printedLiveProgress = false;
  if (flags.batch) {
    const manifestPath = path.resolve(cwd, flags.batch);
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    if (!flags.json && !flags['dry-run']) {
      printedLiveProgress = true;
      const baseDisplayDir = flags.out ? path.resolve(cwd, flags.out) : cwd;
      const formatDisplayPath = targetPath => {
        if (!targetPath) return '(unknown)';
        const resolved = path.resolve(cwd, targetPath);
        const rel = path.relative(baseDisplayDir, resolved);
        const chosen = rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : targetPath;
        return chosen.replace(/\\/g, '/');
      };
      config.onProgress = ({ completed, total, item, result }) => {
        const prefix = `[${completed}/${total}]`;
        if (result.status === 'failed') {
          console.error(`${prefix} failed ${formatDisplayPath(result.out || item.out)}: ${result.error}`);
        } else if (result.status === 'skipped') {
          for (const file of result.files) {
            console.log(`${prefix} skipped ${formatDisplayPath(file.path)}`);
          }
        } else if (result.status === 'generated') {
          for (const file of result.files) {
            console.log(`${prefix} generated ${formatDisplayPath(file.path)} (${formatBytes(file.bytes)})`);
          }
        }
      };
    }
    results = await generateBatch(manifest, config);
  } else {
    const prompt = values.join(' ');
    const result = await generateImage(
      {
        prompt,
        out: flags.out,
        model: config.model,
        size: flags.size,
        quality: flags.quality,
        background: flags.background,
        format: flags.format,
        compression: flags.compression,
        n: flags.n,
        packId: flags['pack-id'],
        assetId: flags['asset-id'],
      },
      config,
    );
    results = [result];
  }

  const generatedCount = results.filter(r => r.status === 'generated').length;
  const skippedCount = results.filter(r => r.status === 'skipped').length;
  const failedCount = results.filter(r => r.status === 'failed').length;
  if (failedCount > 0 && failedCount === results.length) {
    process.exitCode = 1;
  }

  if (flags.json) {
    console.log(JSON.stringify(flags.batch ? results : results[0], null, 2));
    return;
  }

  if (printedLiveProgress) {
    console.log(`${generatedCount} generated, ${skippedCount} skipped, ${failedCount} failed`);
    return;
  }

  for (const result of results) {
    if (result.status === 'dry-run') {
      console.log(`[dry-run] POST ${result.endpoint}`);
      console.log(`  payload: ${JSON.stringify(result.payload)}`);
      for (const outPath of result.outputs) console.log(`  output:  ${outPath}`);
      continue;
    }
    if (result.status === 'failed') {
      console.error(`failed    ${result.out || '(unknown)'}: ${result.error}`);
      continue;
    }
    for (const file of result.files) {
      if (file.status === 'skipped') {
        console.log(`skipped   ${file.path}`);
      } else {
        console.log(`generated ${file.path} (${file.bytes} bytes)`);
      }
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(error => {
    console.error(process.argv.includes('--json') ? JSON.stringify({ error: error.message }) : error.message);
    process.exitCode = 1;
  });
}
