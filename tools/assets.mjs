#!/usr/bin/env node
// SPDX-License-Identifier: MIT
/** Search the local OpenAssets catalog. Only fetch needs the network. */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const catalogModuleUrl = new URL('./catalog.mjs', import.meta.url);
const catalogMod = existsSync(catalogModuleUrl) ? await import('./catalog.mjs') : null;

export const SUPPORTED_FORMATS = catalogMod?.SUPPORTED_FORMATS ?? new Set(['glb', 'png', 'webp', 'jpg', 'mp3', 'wav', 'ogg', 'hdr', 'cube']);
export const IMAGE_FORMATS = catalogMod?.IMAGE_FORMATS ?? new Set(['png', 'webp', 'jpg']);
export const SUPPORTED_FORMAT_RE = catalogMod?.SUPPORTED_FORMAT_RE ?? new RegExp(`^(${[...SUPPORTED_FORMATS].join('|')})$`);
export const isSupportedFormat = catalogMod?.isSupportedFormat ?? (format => typeof format === 'string' && SUPPORTED_FORMATS.has(format));
export const KEYWORDS_SCHEMA_VERSION = catalogMod?.KEYWORDS_SCHEMA_VERSION ?? 1;
export const KEYWORDS_GENERATOR_VERSION = catalogMod?.KEYWORDS_GENERATOR_VERSION ?? 1;

// A checkout holds one file per pack. A single catalog.json works too.
const defaultCatalog = existsSync(path.join(root, 'catalog'))
  ? (catalogMod ? catalogMod.readCatalog(root) : (() => { throw new Error('tools/catalog.mjs is required to read catalog/'); })())
  : JSON.parse(await readFile(path.join(root, 'catalog.json'), 'utf8'));
const defaultAssetsById = new Map(defaultCatalog.assets.map(asset => [asset.id, asset]));
let defaultCatalogDigest = null;

async function loadCatalogForRoot(targetRoot = root) {
  const resolved = path.resolve(targetRoot);
  if (resolved === path.resolve(root)) return defaultCatalog;
  if (existsSync(path.join(resolved, 'catalog'))) {
    if (!catalogMod) throw new Error('tools/catalog.mjs is required to read split catalog/ directories');
    return catalogMod.readCatalog(resolved);
  }
  return JSON.parse(await readFile(path.join(resolved, 'catalog.json'), 'utf8'));
}

function digestForCatalog(activeCatalog) {
  if (!catalogMod?.computeCatalogDigest) return null;
  if (activeCatalog === defaultCatalog) {
    if (defaultCatalogDigest === null) {
      defaultCatalogDigest = catalogMod.computeCatalogDigest(defaultCatalog, {
        schemaVersion: KEYWORDS_SCHEMA_VERSION,
        generatorVersion: KEYWORDS_GENERATOR_VERSION,
      });
    }
    return defaultCatalogDigest;
  }
  return catalogMod.computeCatalogDigest(activeCatalog, {
    schemaVersion: KEYWORDS_SCHEMA_VERSION,
    generatorVersion: KEYWORDS_GENERATOR_VERSION,
  });
}

const help = `OpenAssets · CC0 game art, 3D models and audio from Ant Games
${defaultCatalog.library}

node tools/assets.mjs status [--published-index <file|url>] [--json]
node tools/assets.mjs packs [--genre fantasy] [--type sprite] [--published-index <file|url>] [--json]
node tools/assets.mjs search [words] [--genre sci-fi] [--type model] [--limit 10] [--published-index <file|url>] [--json]
node tools/assets.mjs find <words> [--type sprite] [--genre fantasy] [--format png] [--transparent] [--limit 10] [--indexed] [--published-index <file|url>] [--json]
node tools/assets.mjs find --each "<q1>" "<q2>" ... [--limit 5] [--indexed] [--published-index <file|url>] [--json]
node tools/assets.mjs show <pack/item> [--published-index <file|url>] [--json]
node tools/assets.mjs fetch <pack/item> [...] --out <directory> [--json]

Filter by home with --category characters, --subcategory monsters, --style pixel
(categories: catalog/_taxonomy.json). Search filters include --format glb, --max-kb 500, --max-triangles 20000,
--min-width 1024, --transparent, --animated, --loop, --no-draco, --max-seconds 2.
Find supports plain-English & 10-language keyword search with calibrated p*q ranking,
weak-match detection. For many searches, build the split index once with
node tools/keywords.mjs (registry/k/v1/, not in Git).
Offline commands (status, packs, search, find, show) read the local source catalog
(catalog/*.json) and label results as "source catalog (offline)" without verifying live
hosted downloads. Pass --published-index <file|url> (a local JSON manifest or a published
index URL such as https://openvfx.ai/assets/index.json) to compare source records against
verified published availability.
Fetch processes each distinct ID once, in the order supplied.
All catalog assets are CC0 1.0 Universal. See LICENSE.txt or
${defaultCatalog.repository}/blob/main/LICENSE.txt`;

function parse(args) {
  const values = [];
  const flags = {};
  const switches = ['json', 'transparent', 'no-draco', 'each', 'indexed', 'animated', 'loop'];
  const numeric = ['limit', 'max-kb', 'min-width', 'max-triangles', 'max-seconds'];

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg.startsWith('--')) {
      values.push(arg);
      continue;
    }
    const key = arg.slice(2);
    if (switches.includes(key)) {
      flags[key] = true;
      continue;
    }
    if (!['genre', 'type', 'format', 'out', 'category', 'subcategory', 'style', 'root', 'published-index', ...numeric].includes(key)) {
      throw new Error('Unknown option ' + arg);
    }
    const value = args[++i];
    if (!value || value.startsWith('--')) throw new Error('Missing value for ' + arg);
    if (numeric.includes(key)) {
      const number = Number(value);
      if (!Number.isFinite(number) || number <= 0 || (key === 'limit' && !Number.isInteger(number))) {
        throw new Error('Invalid number for ' + arg);
      }
      flags[key] = number;
    } else {
      flags[key] = value;
    }
  }
  return { values, flags };
}

const normalize = text => String(text).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const compact = text => normalize(text).replaceAll(' ', '');

// The labels packs used before they had a category; --type still accepts them.
const TYPE_LABELS = { sprite: 'Sprites', icon: 'Icons', model: '3D models', background: 'Backgrounds', portrait: 'Portraits',
  texture: 'Textures', ui: 'UI elements', music: 'Music', sound: 'Sound effects' };

function resolveHomeSlugs({ category, subcategory }, activeCatalog = defaultCatalog) {
  // A category is a taxonomy slug or name (catalog/_taxonomy.json): "characters", "Buildings & map tiles".
  const home = (value, list) => {
    const key = compact(value);
    return list.filter(c => compact(c.slug) === key || compact(c.name) === key).map(c => c.slug);
  };
  const cats = activeCatalog.taxonomy?.categories ?? [];
  const catSlugs = category && home(category, cats);
  const subSlugs = subcategory && home(subcategory, cats.filter(c => !catSlugs || catSlugs.includes(c.slug)).flatMap(c => c.subcategories));
  return { catSlugs, subSlugs };
}

function matchingPacks({ genre, type, category, subcategory }, activeCatalog = defaultCatalog) {
  const genreKey = genre && compact(genre);
  const typeKey = type && compact(type);
  const { catSlugs, subSlugs } = resolveHomeSlugs({ category, subcategory }, activeCatalog);
  return (activeCatalog.collections ?? []).filter(pack =>
    (!genre || compact(pack.genre) === genreKey) &&
    (!type || compact(pack.type) === typeKey || compact(TYPE_LABELS[pack.type] ?? '') === typeKey || compact(pack.category) === typeKey) &&
    (!category || catSlugs.includes(pack.category)) &&
    (!subcategory || subSlugs.includes(pack.subcategory))
  );
}

function meetsConstraints(asset, flags) {
  if (flags.format && compact(asset.format) !== compact(flags.format)) return false;
  if (flags.style && compact(asset.style ?? '') !== compact(flags.style)) return false;
  if (flags.transparent && !asset.alpha) return false;
  if (flags['no-draco'] && asset.extensions?.includes('KHR_draco_mesh_compression')) return false;
  if (flags['min-width'] && !(asset.width >= flags['min-width'])) return false;
  if (flags['max-kb'] && asset.bytes > flags['max-kb'] * 1000) return false;
  if (flags['max-triangles'] && !(asset.triangles <= flags['max-triangles'])) return false;
  if (flags['max-seconds'] && !(asset.seconds <= flags['max-seconds'])) return false;
  return true;
}

function relevance(asset, tokens, query) {
  if (!tokens.length) return 0;
  // Every token must match. Exact words outrank prefixes, with names weighted highest.
  const fields = [
    asset.name,
    asset.tags.join(' '),
    [asset.genre, asset.type, asset.format, asset.id].join(' '),
    asset.description,
  ].map(text => normalize(text).split(' '));

  let score = compact(asset.name) === query ? 30 : 0;
  for (const token of tokens) {
    let best = 0;
    for (const [i, words] of fields.entries()) {
      if (words.includes(token)) {
        best = 10 - 2 * i;
        break;
      }
      if (words.some(word => word.startsWith(token))) best = Math.max(best, 3 - i);
    }
    if (!best) return -1;
    score += best;
  }
  return score;
}

export function search(words, flags = {}, activeCatalog = defaultCatalog) {
  const tokens = normalize(words).split(' ').filter(Boolean);
  const query = tokens.join('');
  const packMap = new Map(matchingPacks({ genre: flags.genre, type: flags.type }, activeCatalog).map(pack => [pack.id, pack]));
  const { catSlugs, subSlugs } = resolveHomeSlugs(flags, activeCatalog);
  const matches = [];
  for (const asset of activeCatalog.assets) {
    const pack = packMap.get(asset.id.split('/')[0]);
    if (!pack) continue;
    const effCat = asset.category ?? pack.category;
    const effSub = asset.subcategory ?? pack.subcategory;
    if (flags.category && !catSlugs.includes(effCat)) continue;
    if (flags.subcategory && !subSlugs.includes(effSub)) continue;
    if (!meetsConstraints(asset, flags)) continue;
    const score = relevance(asset, tokens, query);
    if (score >= 0) matches.push({ asset, score });
  }
  return matches
    .sort((a, b) => b.score - a.score || a.asset.bytes - b.asset.bytes)
    .slice(0, flags.limit ?? 10)
    .map(match => match.asset);
}

function getAsset(id, activeCatalog = defaultCatalog) {
  const map = activeCatalog === defaultCatalog
    ? defaultAssetsById
    : new Map(activeCatalog.assets.map(asset => [asset.id, asset]));
  const asset = map.get(id);
  if (!asset) throw new Error('Unknown ID ' + id);
  return asset;
}

function verified(data, asset) {
  return data.length === asset.bytes && createHash('sha256').update(data).digest('hex') === asset.sha256;
}

export const ALLOWED_MEDIA_ORIGINS = new Set(['https://openvfx.ai', 'https://openassets.antgames.ai']);
const REDIRECT_STATUSES = new Set([301, 302, 307, 308]);
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

/** Normalize a published index manifest (index.json, catalog.json, or pack-id list) for source-vs-published comparison. */
export function normalizePublishedIndex(data, source = '<memory>') {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error(`Invalid published index ${source}: expected JSON object`);
  }
  const packIds = new Set();
  const packCounts = new Map();
  if (Array.isArray(data.collections)) {
    for (const c of data.collections) {
      if (typeof c === 'string' && c) packIds.add(c);
      else if (c && typeof c.id === 'string' && c.id) {
        packIds.add(c.id);
        if (typeof c.count === 'number') packCounts.set(c.id, c.count);
      }
    }
  } else if (Array.isArray(data.packs)) {
    for (const p of data.packs) {
      if (typeof p === 'string' && p) packIds.add(p);
      else if (p && typeof p.id === 'string' && p.id) {
        packIds.add(p.id);
        if (typeof p.count === 'number') packCounts.set(p.id, p.count);
      }
    }
  }
  let assetIds = null;
  if (Array.isArray(data.assets)) {
    assetIds = new Set();
    for (const a of data.assets) {
      const id = typeof a === 'string' ? a : a?.id;
      if (typeof id === 'string' && id.includes('/')) {
        assetIds.add(id);
        packIds.add(id.split('/')[0]);
      }
    }
  }
  let countedAssets = 0;
  for (const n of packCounts.values()) countedAssets += n;
  const assetCount = typeof data.count === 'number'
    ? data.count
    : (assetIds ? assetIds.size : countedAssets);
  return {
    source,
    packIds,
    packCounts,
    assetIds,
    packCount: packIds.size,
    assetCount,
  };
}

/** Load a published index from a local JSON file or an allowed HTTP(S) URL. */
export async function loadPublishedIndex(source) {
  if (!source || typeof source !== 'string') {
    throw new Error('Provide a file path or URL for --published-index');
  }
  if (/^https?:\/\//i.test(source)) {
    const parsed = new URL(source);
    const isLoopback = parsed.protocol === 'http:' && LOOPBACK_HOSTS.has(parsed.hostname);
    const isAllowedHttps = parsed.protocol === 'https:' && ALLOWED_MEDIA_ORIGINS.has(parsed.origin);
    if (!isAllowedHttps && !isLoopback) {
      throw new Error(`Refusing published index from disallowed origin ${parsed.origin}`);
    }
    const response = await fetch(source, { signal: AbortSignal.timeout(30000) });
    if (!response.ok) throw new Error(`${source} returned HTTP ${response.status}`);
    const data = await response.json();
    return normalizePublishedIndex(data, source);
  }
  const resolved = path.resolve(source);
  const data = JSON.parse(await readFile(resolved, 'utf8'));
  return normalizePublishedIndex(data, source);
}

/** Compute honest source-vs-published availability metadata for one asset. */
export function availabilityForAsset(asset, published = null) {
  if (!published) {
    return {
      scope: 'source catalog (offline)',
      inSourceCatalog: true,
      published: null,
      status: 'unverified-offline',
    };
  }
  const packId = asset.id.split('/')[0];
  const isPublished = published.assetIds
    ? published.assetIds.has(asset.id)
    : published.packIds.has(packId);
  return {
    scope: 'source vs published',
    inSourceCatalog: true,
    published: isPublished,
    status: isPublished ? 'published' : 'source-only (unpublished)',
    publishedIndex: published.source,
  };
}

/** Compute honest source-vs-published availability metadata for one pack. */
export function availabilityForPack(pack, published = null) {
  if (!published) {
    return {
      scope: 'source catalog (offline)',
      inSourceCatalog: true,
      published: null,
      status: 'unverified-offline',
    };
  }
  const isPublished = published.packIds.has(pack.id);
  return {
    scope: 'source vs published',
    inSourceCatalog: true,
    published: isPublished,
    status: isPublished ? 'published' : 'source-only (unpublished)',
    publishedCount: published.packCounts.get(pack.id) ?? null,
    publishedIndex: published.source,
  };
}

function bytesToGb(bytes) {
  return Number((bytes / 1e9).toFixed(2));
}

function formatGbAndBytes(bytes) {
  return `${(bytes / 1e9).toFixed(2)} GB (${bytes.toLocaleString('en-US')} bytes)`;
}

/** Report live source catalog counts and, when a published index is provided, exact published vs unpublished parity. */
export function getCatalogStatus(activeCatalog = defaultCatalog, published = null) {
  const sourcePacks = activeCatalog.collections ?? [];
  const sourceAssets = activeCatalog.assets ?? [];
  let sourceBytes = 0;
  for (const a of sourceAssets) {
    if (Number.isSafeInteger(a.bytes) && a.bytes > 0) sourceBytes += a.bytes;
  }
  const sourceGb = bytesToGb(sourceBytes);
  const sourceSummary = {
    packs: sourcePacks.length,
    assets: sourceAssets.length,
    bytes: sourceBytes,
    gb: sourceGb,
    catalogDigest: digestForCatalog(activeCatalog),
  };
  const intended = {
    packs: sourcePacks.length,
    assets: sourceAssets.length,
    bytes: sourceBytes,
    gb: sourceGb,
  };
  if (!published) {
    return {
      scope: 'source catalog (offline)',
      note: 'Counts reflect local source catalog/*.json records only. Live published availability is not verified offline; pass --published-index <file|url> to compare against a published index.',
      source: sourceSummary,
      intended,
      published: null,
    };
  }
  const sourcePackIds = new Set(sourcePacks.map(p => p.id));
  const unpublishedPackIds = [];
  let verifiedPublishedPacks = 0;
  for (const p of sourcePacks) {
    if (published.packIds.has(p.id)) verifiedPublishedPacks++;
    else unpublishedPackIds.push(p.id);
  }
  let verifiedPublishedAssets = 0;
  let unpublishedSourceAssets = 0;
  let verifiedPublishedBytes = 0;
  let unpublishedSourceBytes = 0;
  for (const a of sourceAssets) {
    const assetBytes = Number.isSafeInteger(a.bytes) && a.bytes > 0 ? a.bytes : 0;
    const isPub = published.assetIds
      ? published.assetIds.has(a.id)
      : published.packIds.has(a.id.split('/')[0]);
    if (isPub) {
      verifiedPublishedAssets++;
      verifiedPublishedBytes += assetBytes;
    } else {
      unpublishedSourceAssets++;
      unpublishedSourceBytes += assetBytes;
    }
  }
  const verifiedPublishedGB = bytesToGb(verifiedPublishedBytes);
  const unpublishedSourceGB = bytesToGb(unpublishedSourceBytes);
  const publishedOnlyPackIds = [...published.packIds].filter(id => !sourcePackIds.has(id)).sort();
  const sortedUnpublishedPackIds = unpublishedPackIds.sort();
  return {
    scope: 'source vs published',
    source: sourceSummary,
    intended,
    verifiedPublished: {
      packs: verifiedPublishedPacks,
      assets: verifiedPublishedAssets,
      bytes: verifiedPublishedBytes,
      gb: verifiedPublishedGB,
    },
    unpublishedPending: {
      packs: sortedUnpublishedPackIds.length,
      assets: unpublishedSourceAssets,
      bytes: unpublishedSourceBytes,
      gb: unpublishedSourceGB,
    },
    published: {
      index: published.source,
      packs: published.packCount,
      assets: published.assetCount,
      verifiedPublishedPacks,
      unpublishedSourcePacks: sortedUnpublishedPackIds.length,
      verifiedPublishedAssets,
      unpublishedSourceAssets,
      verifiedPublishedBytes,
      verifiedPublishedGB,
      unpublishedSourceBytes,
      unpublishedSourceGB,
      missingBytes: unpublishedSourceBytes,
      missingGB: unpublishedSourceGB,
      unpublishedPackIds: sortedUnpublishedPackIds,
      ...(publishedOnlyPackIds.length ? { publishedOnlyPackIds } : {}),
    },
  };
}

function renderStatusText(status) {
  const lines = [
    `Scope: ${status.scope}`,
    `Intended source catalog (catalog/*.json): ${status.source.packs.toLocaleString('en-US')} packs, ${status.source.assets.toLocaleString('en-US')} assets, ${formatGbAndBytes(status.source.bytes)}`,
  ];
  if (!status.published) {
    lines.push('Published index: not verified offline (pass --published-index <file|url> to check live availability)');
  } else {
    const p = status.published;
    lines.push(`Published index (${p.index}): ${p.packs.toLocaleString('en-US')} packs, ${p.assets.toLocaleString('en-US')} assets`);
    lines.push(`Verified published from source: ${p.verifiedPublishedPacks.toLocaleString('en-US')} packs, ${p.verifiedPublishedAssets.toLocaleString('en-US')} assets, ${formatGbAndBytes(p.verifiedPublishedBytes)}`);
    lines.push(`Source-only (unpublished): ${p.unpublishedSourcePacks.toLocaleString('en-US')} packs, ${p.unpublishedSourceAssets.toLocaleString('en-US')} assets, ${formatGbAndBytes(p.unpublishedSourceBytes)} missing`);
    if (p.unpublishedPackIds.length) {
      const sample = p.unpublishedPackIds.slice(0, 10).join(', ');
      const extra = p.unpublishedPackIds.length > 10 ? ` (+${p.unpublishedPackIds.length - 10} more)` : '';
      lines.push(`Unpublished packs: ${sample}${extra}`);
    }
  }
  return lines.join('\n');
}

export function validateAssetForFetch(asset) {
  if (!asset || typeof asset !== 'object') {
    throw new Error('Invalid asset address: missing asset metadata');
  }
  const { id, format, url } = asset;
  if (typeof id !== 'string' || !/^[a-z0-9-]+\/[a-z0-9-]+$/.test(id)) {
    throw new Error(`Invalid asset address: bad id ${String(id)}`);
  }
  if (!isSupportedFormat(format)) {
    throw new Error(`Invalid asset address: unsupported format ${String(format)}`);
  }
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`Invalid asset address: malformed url ${String(url)}`);
  }
  if (parsed.protocol !== 'https:' || !ALLOWED_MEDIA_ORIGINS.has(parsed.origin)) {
    throw new Error(`Invalid asset address: disallowed origin ${parsed.origin}`);
  }
  const allowedUrls = [
    `https://openvfx.ai/assets/files/${id}.${format}`,
    `https://openassets.antgames.ai/files/${id}.${format}`,
  ];
  if (!allowedUrls.includes(url)) {
    throw new Error(`Invalid asset address: unexpected path ${url}`);
  }
  return { id, format, url };
}

export async function fetchMedia(startUrl) {
  let initial;
  try {
    initial = new URL(startUrl);
  } catch {
    throw new Error('Invalid asset address: malformed url ' + String(startUrl));
  }
  if (initial.protocol !== 'https:' || !ALLOWED_MEDIA_ORIGINS.has(initial.origin)) {
    throw new Error('Refusing fetch from disallowed origin ' + initial.origin);
  }
  let current = startUrl;
  for (let hop = 0; hop <= 2; hop++) {
    const response = await fetch(current, { redirect: 'manual', signal: AbortSignal.timeout(180000) });
    if (REDIRECT_STATUSES.has(response.status)) {
      if (hop === 2) throw new Error(startUrl + ' exceeded maximum redirects');
      const location = response.headers?.get('location');
      if (!location) throw new Error(current + ' returned redirect without Location');
      const next = new URL(location, current);
      if (next.protocol !== 'https:' || !ALLOWED_MEDIA_ORIGINS.has(next.origin)) {
        throw new Error('Refusing redirect to disallowed origin ' + next.origin);
      }
      current = next.href;
      continue;
    }
    if (!response.ok) throw new Error(current + ' returned HTTP ' + response.status);
    return Buffer.from(await response.arrayBuffer());
  }
  throw new Error(startUrl + ' exceeded maximum redirects');
}

export async function getFile(asset, directory, activeCatalog = defaultCatalog) {
  validateAssetForFetch(asset);
  const { id, format, url, bytes, sha256, licenseId, license } = asset;
  if (!Number.isSafeInteger(bytes) || bytes <= 0 || typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256)) {
    throw new Error('Invalid asset integrity metadata for ' + id);
  }

  const dest = path.resolve(directory, id.replace('/', '--') + '.' + format);
  const { name: licenseName, legalcode } = activeCatalog.licenses[licenseId];
  const details = { id, path: dest, bytes, sha256, licenseId, license, licenseName, legalcode };
  try {
    const existing = await readFile(dest);
    if (!verified(existing, asset)) throw new Error('Refusing to overwrite ' + dest);
    return { ...details, status: 'verified' };
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  const data = await fetchMedia(url);
  if (!verified(data, asset)) throw new Error('Checksum failed for ' + id);
  await mkdir(path.dirname(dest), { recursive: true });
  await writeFile(dest, data, { flag: 'wx' });
  return { ...details, status: 'downloaded' };
}

const NON_IMAGE_TYPES = new Set(['sound', 'music', 'model']);
export const NON_IMAGE_FORMATS = new Set([...SUPPORTED_FORMATS].filter(f => !IMAGE_FORMATS.has(f)));

function buildGenerateHint(query, result) {
  const type = result.filters?.type;
  const format = result.filters?.format;
  if ((type && NON_IMAGE_TYPES.has(type)) || (format && NON_IMAGE_FORMATS.has(format))) {
    return null;
  }
  const slugBase = String(query || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    || (result.parsed?.tokens?.filter((t) => /^[a-z0-9-]+$/.test(t)).join('-'))
    || 'custom-asset';
  const slug = slugBase.slice(0, 48);
  const isBg = type === 'background';
  const isOpaque = isBg || type === 'texture' || type === 'portrait';
  const size = isBg ? '1536x1024' : '1024x1024';
  const bgFlag = isOpaque && !result.filters?.transparent ? '' : ' --background transparent';
  return {
    tool: 'tools/generate-image.mjs',
    reason: result.matches.length
      ? `Weak catalog match (best p=${result.bestP} < 0.5)`
      : 'No strong catalog match found',
    command: `node tools/generate-image.mjs ${JSON.stringify(query)} --out my-game/assets/${slug}.png --size ${size}${bgFlag}`,
  };
}

function createIndexStore(indexDir) {
  const cache = new Map();
  return {
    async get(relPath) {
      if (cache.has(relPath)) return cache.get(relPath);
      const fullPath = path.join(indexDir, relPath);
      const data = JSON.parse(await readFile(fullPath, 'utf8'));
      cache.set(relPath, data);
      return data;
    },
  };
}

function formatFindResult(query, raw, indexed, staleReason = null, published = null) {
  const matches = raw.matches.map((m) => ({
    id: m.id,
    name: m.asset.name,
    genre: m.asset.genre,
    type: m.asset.type,
    format: m.asset.format,
    bytes: m.asset.bytes,
    url: m.asset.url,
    ...(m.asset.preview ? { preview: m.asset.preview } : {}),
    p: m.p,
    q: m.q,
    score: m.score,
    weak: m.weak,
    why: m.why,
    ...(m.asset.width !== undefined ? { width: m.asset.width, height: m.asset.height } : {}),
    ...(m.asset.alpha !== undefined ? { alpha: m.asset.alpha } : {}),
    ...(m.asset.triangles !== undefined ? { triangles: m.asset.triangles } : {}),
    ...(m.asset.seconds !== undefined ? { seconds: m.asset.seconds } : {}),
    ...(m.asset.bpm !== undefined ? { bpm: m.asset.bpm } : {}),
    ...(m.asset.loop !== undefined ? { loop: m.asset.loop } : {}),
    tags: m.asset.tags,
    description: m.asset.description,
    ...(published ? { availability: availabilityForAsset(m.asset, published) } : {}),
  }));
  const hint = raw.weak ? buildGenerateHint(query, raw) : null;
  return {
    query,
    catalogScope: published ? 'source vs published' : 'source catalog (offline)',
    ...(published ? { publishedIndex: published.source } : {}),
    filters: raw.filters,
    indexed,
    ...(staleReason ? { staleIndex: staleReason } : {}),
    weak: raw.weak,
    bestP: raw.bestP,
    total: raw.total,
    matches,
    ...(hint ? { hint } : {}),
  };
}

function renderFindText(res) {
  const lines = [];
  const filterEntries = Object.entries(res.filters ?? {});
  const filterNote = filterEntries.length
    ? ` [${filterEntries.map(([k, v]) => (v === true ? k : `${k}=${v}`)).join(', ')}]`
    : '';
  const scopeTag = res.catalogScope ? `  [${res.catalogScope}]` : '';
  lines.push(`Query: ${res.query || '(all)'}${filterNote}  (${res.total} total, best p=${res.bestP}${res.weak ? ', WEAK' : ''})${scopeTag}`);
  if (res.staleIndex) {
    lines.push(`Note: local keyword index is stale (${res.staleIndex}); searched catalog directly.`);
  }
  if (!res.matches.length) {
    lines.push('  No matches.');
  } else {
    for (const m of res.matches) {
      const weakTag = m.weak ? ' [weak]' : '';
      const pubTag = m.availability ? ` [${m.availability.status}]` : '';
      lines.push(`  ${m.id}  ${m.name}  ${m.genre}/${m.type}  ${m.format}  p=${m.p} q=${m.q}${weakTag}${pubTag}`);
      lines.push(`    why: ${m.why.join(', ')}`);
      if (m.availability && m.availability.published === false) {
        lines.push(`    source-only (not in published index ${m.availability.publishedIndex}; planned url: ${m.url})`);
      } else {
        lines.push(`    ${m.url}`);
      }
    }
  }
  if (res.weak && res.hint) {
    lines.push(`  Hint (${res.hint.reason}):`);
    lines.push(`    ${res.hint.command}`);
  }
  return lines.join('\n');
}

export function checkIndexFreshness(manifest, activeCatalog = defaultCatalog) {
  const expectedDigest = digestForCatalog(activeCatalog);
  if (!expectedDigest) {
    return {
      fresh: false,
      reason: 'catalogDigest verifier unavailable',
      expectedDigest: null,
      actualDigest: manifest?.catalogDigest ?? null,
    };
  }
  if (!manifest || typeof manifest !== 'object') {
    return { fresh: false, reason: 'invalid manifest object', expectedDigest, actualDigest: null };
  }
  const reasons = [];
  if (typeof manifest.catalogDigest !== 'string' || !/^[a-f0-9]{64}$/.test(manifest.catalogDigest)) {
    reasons.push(`catalogDigest missing or malformed (expected ${expectedDigest})`);
  } else if (manifest.catalogDigest !== expectedDigest) {
    reasons.push(`catalogDigest mismatch (index: ${manifest.catalogDigest}, catalog: ${expectedDigest})`);
  }
  if (manifest.schemaVersion !== KEYWORDS_SCHEMA_VERSION) {
    reasons.push(`schemaVersion mismatch (index: ${manifest.schemaVersion ?? 'missing'}, expected: ${KEYWORDS_SCHEMA_VERSION})`);
  }
  if (manifest.generatorVersion !== KEYWORDS_GENERATOR_VERSION) {
    reasons.push(`generatorVersion mismatch (index: ${manifest.generatorVersion ?? 'missing'}, expected: ${KEYWORDS_GENERATOR_VERSION})`);
  }
  if (manifest.count !== activeCatalog.count) {
    reasons.push(`count mismatch (index: ${manifest.count}, catalog: ${activeCatalog.count})`);
  }
  if (reasons.length) {
    return {
      fresh: false,
      reason: reasons.join('; '),
      expectedDigest,
      actualDigest: manifest.catalogDigest ?? null,
    };
  }
  return { fresh: true, reason: null, expectedDigest, actualDigest: manifest.catalogDigest };
}

export async function findAssets(query, flags = {}, sharedStore = null, opts = {}) {
  const { rank, findIndexed } = await import('../core/find.mjs');
  const targetRoot = opts.root ?? flags.root ?? root;
  const activeCatalog = opts.catalog ?? await loadCatalogForRoot(targetRoot);
  const published = opts.published ?? (flags['published-index'] ? await loadPublishedIndex(flags['published-index']) : null);
  const indexDir = opts.indexDir ?? path.join(targetRoot, 'registry', 'k', 'v1');
  const manifestPath = path.join(indexDir, 'manifest.json');
  const hasIndex = existsSync(manifestPath);
  if (flags.indexed && !hasIndex) {
    throw new Error('Keyword index not found at registry/k/v1/manifest.json. Run: node tools/keywords.mjs');
  }
  // Verify index freshness by catalogDigest + schema/generator version (count equality alone is insufficient).
  let freshness = null;
  if (hasIndex) {
    try {
      const manifest = sharedStore
        ? await sharedStore.get('manifest.json')
        : JSON.parse(await readFile(manifestPath, 'utf8'));
      freshness = checkIndexFreshness(manifest, activeCatalog);
    } catch (error) {
      freshness = {
        fresh: false,
        reason: `unreadable manifest.json (${error instanceof Error ? error.message : String(error)})`,
        expectedDigest: digestForCatalog(activeCatalog),
        actualDigest: null,
      };
    }
  }
  const current = Boolean(hasIndex && freshness?.fresh);
  if (flags.indexed && !current) {
    throw new Error(`Stale keyword index (${freshness?.reason ?? 'out of date'}). Run: node tools/keywords.mjs`);
  }
  // Category, subcategory and style filters run on the catalogue itself (the split index does not hold them yet).
  const homeFilter = flags.category || flags.subcategory || flags.style;
  if (flags.indexed && homeFilter) throw new Error('--category, --subcategory and --style work without --indexed');
  const useIndex = current && flags.indexed !== false && !homeFilter;
  if (useIndex) {
    const store = sharedStore ?? createIndexStore(indexDir);
    const raw = await findIndexed(query, store, flags);
    return formatFindResult(query, raw, true, null, published);
  }
  let pool = activeCatalog.assets;
  if (homeFilter) {
    const packs = new Set(matchingPacks(flags, activeCatalog).map(pack => pack.id));
    pool = pool.filter(asset => packs.has(asset.id.split('/')[0]) && (!flags.style || compact(asset.style ?? '') === compact(flags.style)));
  }
  const raw = rank(pool, query, flags);
  const staleReason = hasIndex && freshness && !freshness.fresh ? freshness.reason : null;
  return formatFindResult(query, raw, false, staleReason, published);
}

export async function main([command, ...args]) {
  if (!command || command === 'help' || command === '--help') {
    console.log(help);
    return;
  }
  const { values, flags } = parse(args);
  const targetRoot = flags.root ?? root;
  const activeCatalog = await loadCatalogForRoot(targetRoot);
  const published = flags['published-index'] ? await loadPublishedIndex(flags['published-index']) : null;
  function print(rows, format) {
    console.log(flags.json ? JSON.stringify(rows) : rows.map(format).join('\n') || 'No matches.');
  }

  switch (command) {
    case 'status': {
      const status = getCatalogStatus(activeCatalog, published);
      console.log(flags.json ? JSON.stringify(status) : renderStatusText(status));
      return;
    }
    case 'packs': {
      const rows = matchingPacks(flags, activeCatalog);
      const out = published ? rows.map(pack => ({ ...pack, availability: availabilityForPack(pack, published) })) : rows;
      return print(out, pack => {
        const base = `${pack.id}  ${pack.genre} / ${pack.category}${pack.subcategory ? '/' + pack.subcategory : ''}  ${pack.count} ${pack.count === 1 ? 'file' : 'files'}  ${pack.manifest}`;
        return pack.availability ? `${base}  [${pack.availability.status}]` : base;
      });
    }
    case 'search': {
      const rows = search(values.join(' '), flags, activeCatalog);
      const out = published ? rows.map(asset => ({ ...asset, availability: availabilityForAsset(asset, published) })) : rows;
      return print(out, asset => {
        const tag = asset.availability ? `[${asset.availability.status}]` : '[source catalog (offline)]';
        const urlLine = asset.availability && asset.availability.published === false
          ? `  source-only (not in published index ${asset.availability.publishedIndex}; planned url: ${asset.url})`
          : `  ${asset.url}`;
        return `${asset.id}  ${asset.name}  ${asset.format}  ${asset.bytes} bytes  ${asset.licenseId}  ${tag}\n  ${asset.description}\n${urlLine}`;
      });
    }
    case 'find': {
      const indexDir = path.join(targetRoot, 'registry', 'k', 'v1');
      const hasIndex = existsSync(path.join(indexDir, 'manifest.json'));
      const store = hasIndex ? createIndexStore(indexDir) : null;
      const findOpts = { root: targetRoot, catalog: activeCatalog, indexDir, published };
      if (flags.each) {
        if (!values.length) throw new Error('Provide at least one query for --each');
        const perFlags = { ...flags, limit: flags.limit ?? 5 };
        const results = [];
        for (const q of values) results.push(await findAssets(q, perFlags, store, findOpts));
        if (flags.json) {
          const staleIndex = results.find(r => r.staleIndex)?.staleIndex;
          console.log(JSON.stringify({
            catalogScope: published ? 'source vs published' : 'source catalog (offline)',
            ...(published ? { publishedIndex: published.source } : {}),
            indexed: results[0]?.indexed ?? false,
            ...(staleIndex ? { staleIndex } : {}),
            results,
          }));
        } else {
          console.log(results.map(renderFindText).join('\n\n'));
        }
        return;
      }
      const query = values.join(' ');
      const result = await findAssets(query, { ...flags, limit: flags.limit ?? 10 }, store, findOpts);
      console.log(flags.json ? JSON.stringify(result) : renderFindText(result));
      return;
    }
    case 'show': {
      if (values.length !== 1) throw new Error('Supply an asset ID');
      const asset = getAsset(values[0], activeCatalog);
      const out = published
        ? { ...asset, availability: availabilityForAsset(asset, published) }
        : (flags.json ? asset : { ...asset, availability: availabilityForAsset(asset, null) });
      console.log(JSON.stringify(out, null, flags.json ? 0 : 2));
      return;
    }
    case 'fetch': {
      if (!values.length) throw new Error('Supply an asset ID');
      // Resolve the whole request before writing any files.
      const assets = Array.from(new Set(values), id => getAsset(id, activeCatalog));
      if (!flags.out) throw new Error('Provide --out <directory>');
      const results = [];
      for (const asset of assets) results.push(await getFile(asset, flags.out, activeCatalog));
      return print(results, file => `${file.status} ${file.path}\n  ${file.licenseName} ${file.legalcode}`);
    }
    default:
      throw new Error('Unknown command. Try node tools/assets.mjs --help');
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(error => {
    console.error(process.argv.includes('--json') ? JSON.stringify({ error: error.message }) : error.message);
    process.exitCode = 1;
  });
}
