#!/usr/bin/env node
// SPDX-License-Identifier: MIT
/**
 * The catalogue in Git is one file per pack: catalog/<pack>.json. Nothing in Git lists all packs, so people and agents
 * can add or change different packs at the same time without a conflict, and an update sends only the packs it touched.
 *
 *   node tools/catalog.mjs split [--prune] [--prompts <dir>] [--lifecycle-dir <dir>] [--require-storage-verified] [--lock-dir <dir>]
 *   node tools/catalog.mjs join    catalog/<pack>.json -> catalog.json and index.json (local copies, not in Git)
 *   node tools/catalog.mjs check [--mode offline|production] [--roots <dirs>] [--require-receipts <dir>] [--media-root <dir>] [--storage-proof <path|receipts>] [--strict-lifecycle <dir>] [--require-previews] [--exclude-pending]
 *
 * A pack file leaves out what follows from the pack and the asset id: genre, type, page, licence, url and preview.
 * Split keeps the curated text and verified preview URLs of packs and assets already in catalog/ and runs tools/enrich/
 * rules on the rest, so a raw catalogue from the asset pipeline never wipes better names, descriptions, tags, groups,
 * categories, or preview URLs.
 * catalog/_taxonomy.json lists the categories; files whose name starts with _ are not packs.
 */
import { createHash } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, rmSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  badName,
  badTag,
  boilerplate,
  codesIn,
  enrichCatalog,
  findMissingSpaceExtension,
  findRepetitiveText,
  repeatedDescriptions,
  validHome,
} from './enrich/rules.mjs';
import { computeModelFacts, findGlbPath, measureGlbFile, validateModelFacts } from './model-facts.mjs';
import {
  ASSET_FORMAT_POLICY,
  AssetPolicyError,
  IMAGE_FORMATS,
  PIPELINE_VERSION,
  SUPPORTED_FORMATS,
  SUPPORTED_FORMAT_RE,
  VISUAL_FORMATS,
  assertFormatPolicy,
  getFormatPolicy,
  isSupportedFormat,
  validateAssetPolicy,
} from './lib/asset-policy.mjs';
import {
  ConcurrencyConflictError,
  LifecycleStore,
  atomicWriteFileSync,
  computePackContentHash,
  hasVerifiedPreviewEvidenceSync,
  inspectFormatHeaderSync,
  verifyLocalAsset,
  verifyPackLifecycleSync,
  verifyPackReceiptSync,
  withPackLockSync,
} from './lib/ingestion-lifecycle.mjs';

export {
  ASSET_FORMAT_POLICY,
  AssetPolicyError,
  ConcurrencyConflictError,
  IMAGE_FORMATS,
  PIPELINE_VERSION,
  SUPPORTED_FORMATS,
  SUPPORTED_FORMAT_RE,
  VISUAL_FORMATS,
  assertFormatPolicy,
  computePackContentHash,
  getFormatPolicy,
  isSupportedFormat,
  validateAssetPolicy,
};

export const ROOT = fileURLToPath(new URL('../', import.meta.url));
const HEADER = '_library.json';
const TAXONOMY = '_taxonomy.json';
/** Allowed pack-level publication status values (omitted on legacy packs for backwards compatibility). */
export const PUBLICATION_STATUSES = Object.freeze(new Set(['pending', 'ready', 'published']));
/** Validation modes for `catalog.mjs check`. */
export const CHECK_MODES = Object.freeze({ OFFLINE: 'offline', PRODUCTION: 'production' });
/** Version of the keyword manifest & catalogDigest canonicalization schema. */
export const KEYWORDS_SCHEMA_VERSION = 1;
/** Version of the keyword index generator contract. */
export const KEYWORDS_GENERATOR_VERSION = 1;

const cmpCodepoint = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const read = file => JSON.parse(readFileSync(file, 'utf8'));
const packOf = asset => asset.id.split('/')[0];

function canonicalize(value) {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(canonicalize);
  const out = {};
  for (const k of Object.keys(value).sort(cmpCodepoint)) {
    const v = value[k];
    if (v !== undefined) out[k] = canonicalize(v);
  }
  return out;
}

/**
 * Compute a reproducible deterministic SHA-256 hex digest over sorted effective pack and asset records
 * (including search metadata, file integrity fields, schema version, and keyword generator version).
 * Any equal-count ID swap or metadata-only edit changes this digest.
 */
export function computeCatalogDigest(catalog, {
  schemaVersion = KEYWORDS_SCHEMA_VERSION,
  generatorVersion = KEYWORDS_GENERATOR_VERSION,
} = {}) {
  const collections = Array.isArray(catalog?.collections) ? [...catalog.collections] : [];
  collections.sort((a, b) =>
    cmpCodepoint(String(a?.id ?? ''), String(b?.id ?? '')) ||
    cmpCodepoint(String(a?.slug ?? ''), String(b?.slug ?? ''))
  );
  const packById = new Map();
  for (const pack of collections) {
    if (pack && typeof pack.id === 'string') packById.set(pack.id, pack);
  }

  const assets = Array.isArray(catalog?.assets) ? [...catalog.assets] : [];
  assets.sort((a, b) =>
    cmpCodepoint(String(a?.id ?? ''), String(b?.id ?? '')) ||
    cmpCodepoint(String(a?.sha256 ?? ''), String(b?.sha256 ?? '')) ||
    cmpCodepoint(String(a?.url ?? ''), String(b?.url ?? '')) ||
    cmpCodepoint(String(a?.name ?? ''), String(b?.name ?? ''))
  );

  const hash = createHash('sha256');
  hash.update(JSON.stringify({
    catalogSchemaVersion: catalog?.schemaVersion ?? null,
    schemaVersion,
    generatorVersion,
    packCount: collections.length,
    assetCount: assets.length,
  }) + '\n');

  hash.update('PACKS\n');
  for (const pack of collections) {
    if (!pack || typeof pack !== 'object') {
      hash.update(JSON.stringify(pack ?? null) + '\n');
      continue;
    }
    const normalizedPack = {
      ...pack,
      ...(Array.isArray(pack.formats) ? { formats: [...pack.formats].sort(cmpCodepoint) } : {}),
    };
    hash.update(JSON.stringify(canonicalize(normalizedPack)) + '\n');
  }

  hash.update('ASSETS\n');
  for (const asset of assets) {
    if (!asset || typeof asset !== 'object') {
      hash.update(JSON.stringify(asset ?? null) + '\n');
      continue;
    }
    const derivedPack = typeof asset.id === 'string' && asset.id.includes('/') ? asset.id.split('/')[0] : undefined;
    const effectivePackId = asset.pack ?? derivedPack;
    const pack = effectivePackId ? packById.get(effectivePackId) : undefined;
    const effectiveAsset = {
      ...asset,
      ...(effectivePackId !== undefined ? { pack: effectivePackId } : {}),
      ...(asset.category === undefined && pack?.category !== undefined ? { category: pack.category } : {}),
      ...(asset.subcategory === undefined && pack?.subcategory !== undefined ? { subcategory: pack.subcategory } : {}),
      ...(asset.genre === undefined && pack?.genre !== undefined ? { genre: pack.genre } : {}),
      ...(asset.type === undefined && pack?.type !== undefined ? { type: pack.type } : {}),
      ...(asset.style === undefined && pack?.style !== undefined ? { style: pack.style } : {}),
    };
    hash.update(JSON.stringify(canonicalize(effectiveAsset)) + '\n');
  }

  return hash.digest('hex');
}

function defaults(pack, asset, library) {
  const [id, item] = asset.id.split('/');
  const license = library.licenses['cc0-1.0'];
  const url = `${library.library}files/${asset.id}.${asset.format}`;
  return {
    genre: pack.genre, type: pack.type, url,
    ...(IMAGE_FORMATS.has(asset.format) ? { preview: url } : {}),
    page: `${library.library}${id}/#${item}`,
    license: license.url, licenseId: 'cc0-1.0', licenseName: license.name,
  };
}
// One field order everywhere, so the same data always gives the same bytes.
const ORDER = ['id', 'genre', 'type', 'category', 'subcategory', 'format', 'name', 'description', 'tags', 'group', 'groupName', 'part', 'order', 'style',
  'subject', 'bytes', 'sha256', 'width', 'height', 'alpha', 'game', 'gameTitle', 'sampleRate', 'channels', 'seconds', 'triangles',
  'meshes', 'animations', 'skinned', 'extensions', 'textures', 'clips', 'modelFacts', 'bpm', 'key', 'loop', 'loopStart', 'loopEnd', 'localPath',
  'url', 'preview', 'page', 'license', 'licenseId', 'licenseName', 'related'];
/** Asset fields people read, verified previews, and fields the rules improve. Split keeps them from catalog/ when the raw catalogue comes again. */
export const CURATED_ASSET = ['category', 'subcategory', 'name', 'description', 'tags', 'group', 'groupName', 'part', 'order', 'style', 'subject', 'preview'];
/** Pack fields the rules and hand decisions set. */
export const CURATED_PACK = ['slug', 'title', 'name', 'category', 'subcategory', 'description', 'keywords'];
const PACK_ORDER = ['id', 'slug', 'title', 'name', 'genre', 'category', 'subcategory', 'type', 'description', 'keywords', 'games', 'publicationStatus', 'metadataVersion'];
const ordered = asset => Object.fromEntries(ORDER.filter(k => asset[k] !== undefined).map(k => [k, asset[k]]));
const orderedPack = pack => Object.fromEntries([...PACK_ORDER.filter(k => pack[k] !== undefined),
  ...Object.keys(pack).filter(k => !PACK_ORDER.includes(k))].map(k => [k, pack[k]]));

function packText(pack, assets, library) {
  const { count, url, manifest, licenseIds, formats, ...head } = pack;
  const rows = assets.map(asset => {
    const known = defaults(pack, asset, library);
    for (const k of Object.keys(asset)) if (!ORDER.includes(k)) throw Error(`Unknown field ${k} in ${asset.id}`);
    // Rows are in pack-file shape: a missing preview means the default one, and `preview: null` means none.
    const own = Object.entries(ordered(asset)).filter(([k, v]) => v !== known[k]);
    return '    ' + JSON.stringify(Object.fromEntries(own));
  });
  // One asset per line: a change to one asset is a one-line diff.
  return `${JSON.stringify(orderedPack(head), null, 2).slice(0, -2)},\n  "assets": [\n${rows.join(',\n')}\n  ]\n}\n`;
}

const packFiles = dir => readdirSync(dir).filter(f => f.endsWith('.json') && !f.startsWith('_')).map(f => f.slice(0, -5));

/** The whole catalogue, from the pack files. `only` limits it to some packs. */
export function readCatalog(root = ROOT, only) {
  const dir = join(root, 'catalog');
  if (!existsSync(dir)) return read(join(root, 'catalog.json'));
  const { featured = [], ...library } = read(join(dir, HEADER));
  const rank = new Map(featured.map((id, i) => [id, i]));
  const ids = packFiles(dir).filter(id => !only || only(id))
    .sort((a, b) => (rank.get(a) ?? Infinity) - (rank.get(b) ?? Infinity) || (a < b ? -1 : 1));
  const collections = [], assets = [];
  for (const id of ids) {
    const { assets: rows, ...pack } = read(join(dir, id + '.json'));
    if (pack.id !== id) throw Error(`catalog/${id}.json holds pack ${pack.id}`);
    const { games, ...head } = pack, url = `${library.library}${id}/`;
    collections.push({
      ...head, url, manifest: url + 'index.json', count: rows.length, games: games ?? [],
      licenseIds: ['cc0-1.0'], formats: [...new Set(rows.map(a => a.format))],
    });
    for (const row of rows) {
      const asset = { ...defaults(pack, row, library), ...row };
      const policy = getFormatPolicy(row.format);
      if (asset.preview === null && !policy?.requiresPreview) delete asset.preview;
      assets.push(ordered(asset));
    }
  }
  const { schemaVersion, ...rest } = library;
  const taxonomy = existsSync(join(dir, TAXONOMY)) ? read(join(dir, TAXONOMY)) : undefined;
  return { schemaVersion, count: assets.length, ...rest, ...(taxonomy ? { taxonomy } : {}), collections, assets };
}

/** The pack files as written: [{ pack, assets }] without the fields that follow from pack and id. */
export function readPackFiles(root = ROOT, only) {
  const dir = join(root, 'catalog');
  return packFiles(dir).filter(id => !only || only(id)).sort().map(id => {
    const { assets, ...pack } = read(join(dir, id + '.json'));
    return { pack, assets };
  });
}

/**
 * Write one pack file atomically if its text changed. Returns 1 when written.
 * Supports per-pack locking (`lockDir`) and optimistic concurrency (`expectedPackHash`, `expectedMetadataVersion`,
 * plus automatic protection against `metadataVersion` regression).
 */
export function writePackFile(root, pack, assets, library = undefined, opts = {}) {
  let resolvedLib = library;
  let resolvedOpts = opts;
  if (
    library
    && typeof library === 'object'
    && !library.licenses
    && !library.library
    && ('lockDir' in library || 'expectedPackHash' in library || 'expectedMetadataVersion' in library || 'allowVersionRegression' in library)
  ) {
    resolvedOpts = library;
    resolvedLib = undefined;
  }
  resolvedLib ??= read(join(root, 'catalog', HEADER));
  const filePath = join(root, 'catalog', pack.id + '.json');
  const text = packText(pack, assets, resolvedLib);

  const performWrite = () => {
    const exists = existsSync(filePath);
    const existingText = exists ? readFileSync(filePath, 'utf8') : null;
    if (resolvedOpts.expectedPackHash !== undefined) {
      const actualHash = existingText !== null ? computePackContentHash(existingText) : null;
      if (actualHash !== resolvedOpts.expectedPackHash) {
        throw new ConcurrencyConflictError(
          `Pack "${pack.id}" changed on disk before write (expected hash ${String(resolvedOpts.expectedPackHash)}, actual ${String(actualHash)})`,
          { packId: pack.id, expectedPackHash: resolvedOpts.expectedPackHash, actualPackHash: actualHash },
        );
      }
    }
    if (existingText !== null) {
      let existingPack = null;
      try {
        existingPack = JSON.parse(existingText);
      } catch {
        existingPack = null;
      }
      if (resolvedOpts.expectedMetadataVersion !== undefined && existingPack?.metadataVersion !== resolvedOpts.expectedMetadataVersion) {
        throw new ConcurrencyConflictError(
          `Pack "${pack.id}" metadataVersion mismatch on disk (expected ${resolvedOpts.expectedMetadataVersion}, actual ${String(existingPack?.metadataVersion)})`,
          { packId: pack.id, expectedMetadataVersion: resolvedOpts.expectedMetadataVersion, actualMetadataVersion: existingPack?.metadataVersion ?? null },
        );
      }
      if (
        !resolvedOpts.allowVersionRegression
        && Number.isSafeInteger(existingPack?.metadataVersion)
        && Number.isSafeInteger(pack.metadataVersion)
        && pack.metadataVersion < existingPack.metadataVersion
      ) {
        throw new ConcurrencyConflictError(
          `Refusing to overwrite pack "${pack.id}" with stale metadataVersion ${pack.metadataVersion} (disk has ${existingPack.metadataVersion})`,
          { packId: pack.id, incomingMetadataVersion: pack.metadataVersion, diskMetadataVersion: existingPack.metadataVersion },
        );
      }
    }
    if (existingText === text) return 0;
    atomicWriteFileSync(filePath, text);
    return 1;
  };

  if (resolvedOpts.lockDir) {
    return withPackLockSync(resolvedOpts.lockDir, pack.id, resolvedOpts.lockOptions ?? {}, performWrite);
  }
  return performWrite();
}

/** Keep curated text and verified previews from the current pack file: raw data never replaces or wipes them. */
export function keepCurated(pack, rows, current) {
  if (!current) return { pack, assets: rows };
  if (
    Number.isSafeInteger(pack.metadataVersion)
    && Number.isSafeInteger(current.pack.metadataVersion)
    && pack.metadataVersion < current.pack.metadataVersion
  ) {
    throw new ConcurrencyConflictError(
      `Refusing to regress pack "${pack.id}" metadataVersion from ${current.pack.metadataVersion} to ${pack.metadataVersion}`,
      { packId: pack.id, incomingMetadataVersion: pack.metadataVersion, diskMetadataVersion: current.pack.metadataVersion },
    );
  }
  const head = { ...pack };
  for (const k of CURATED_PACK) if (current.pack[k] !== undefined) head[k] = current.pack[k];
  if (head.metadataVersion === undefined && current.pack.metadataVersion !== undefined) {
    head.metadataVersion = current.pack.metadataVersion;
  }
  if (head.publicationStatus === undefined && current.pack.publicationStatus !== undefined) {
    head.publicationStatus = current.pack.publicationStatus;
  }
  const byId = new Map(current.assets.map(a => [a.id, a]));
  const assets = rows.map(row => {
    const old = byId.get(row.id);
    if (!old) return row;
    const merged = { ...row };
    for (const k of CURATED_ASSET) {
      if (k === 'preview') continue;
      if (old[k] !== undefined) merged[k] = old[k];
    }
    // Preserve curated/verified preview URLs: raw re-ingestion (undefined, empty, or null) never wipes them.
    if (typeof old.preview === 'string' && old.preview.trim()) {
      const incomingMissingOrNull = merged.preview === undefined
        || merged.preview === null
        || (typeof merged.preview === 'string' && !merged.preview.trim());
      if (incomingMissingOrNull || old.sha256 === row.sha256) {
        merged.preview = old.preview;
      }
    }
    if (merged.modelFacts === undefined && old.modelFacts !== undefined && old.sha256 === row.sha256) {
      merged.modelFacts = old.modelFacts;
    }
    return merged;
  });
  return { pack: head, assets };
}

function lookupMapOrObject(container, key) {
  if (!container) return undefined;
  if (container instanceof Map) return container.has(key) ? container.get(key) : undefined;
  if (typeof container === 'object' && Object.hasOwn(container, key)) return container[key];
  return undefined;
}

/**
 * Write catalog/ from a full catalogue. Packs missing from it are removed only with `prune`.
 * Curated text and preview URLs already in catalog/ are kept, then the enrich rules fill what is missing.
 * Uses atomic writes and supports optional per-pack locking (`lockDir`) and optimistic concurrency
 * (`expectedPackHashes`, `expectedMetadataVersions`, plus automatic `metadataVersion` regression blocking).
 */
export function splitCatalog(catalog, root = ROOT, {
  prune = false,
  prompts,
  files = [],
  lifecycleDir = null,
  receiptsDir = null,
  requireStorageVerified = false,
  actor = 'catalog-split',
  sourceCommit = null,
  lockDir = null,
  lockOptions = {},
  expectedPackHashes = null,
  expectedMetadataVersions = null,
} = {}) {
  const dir = join(root, 'catalog');
  mkdirSync(dir, { recursive: true });
  const { count, collections, assets, taxonomy, ...library } = catalog;
  // Refuse an older catalogue before anything is written.
  const keep = new Set(collections.map(p => p.id + '.json'));
  const extra = readdirSync(dir).filter(name => !name.startsWith('_') && !keep.has(name));
  if (extra.length && !prune) throw Error(`catalog/${extra[0]} is not in catalog.json. Pull and join first, or pass --prune to remove it.`);

  // Fail closed on undeclared or non-catalog formats before writing any files.
  for (const a of assets) {
    assertFormatPolicy(a.format, { requireCatalogSupported: true });
  }

  // Read existing packs & check optimistic concurrency expectations before writing anything.
  const current = new Map();
  const initialDiskHashes = new Map();
  for (const pack of collections) {
    if (!/^[a-z0-9-]+$/.test(pack.id)) throw Error(`Bad pack id ${pack.id}`);
    const filePath = join(dir, pack.id + '.json');
    const exists = existsSync(filePath);
    const rawText = exists ? readFileSync(filePath, 'utf8') : null;
    const diskHash = rawText !== null ? computePackContentHash(rawText) : null;
    initialDiskHashes.set(pack.id, diskHash);

    const expectedHash = lookupMapOrObject(expectedPackHashes, pack.id);
    if (expectedHash !== undefined && diskHash !== expectedHash) {
      throw new ConcurrencyConflictError(
        `Pack "${pack.id}" changed on disk before splitCatalog (expected hash ${String(expectedHash)}, actual ${String(diskHash)})`,
        { packId: pack.id, expectedPackHash: expectedHash, actualPackHash: diskHash },
      );
    }

    if (rawText !== null) {
      const { assets: a, ...p } = JSON.parse(rawText);
      const expectedVer = lookupMapOrObject(expectedMetadataVersions, pack.id);
      if (expectedVer !== undefined && p.metadataVersion !== expectedVer) {
        throw new ConcurrencyConflictError(
          `Pack "${pack.id}" metadataVersion mismatch before splitCatalog (expected ${expectedVer}, actual ${String(p.metadataVersion)})`,
          { packId: pack.id, expectedMetadataVersion: expectedVer, actualMetadataVersion: p.metadataVersion ?? null },
        );
      }
      if (
        Number.isSafeInteger(pack.metadataVersion)
        && Number.isSafeInteger(p.metadataVersion)
        && pack.metadataVersion < p.metadataVersion
      ) {
        throw new ConcurrencyConflictError(
          `Refusing to overwrite pack "${pack.id}" with stale metadataVersion ${pack.metadataVersion} (disk has ${p.metadataVersion})`,
          { packId: pack.id, incomingMetadataVersion: pack.metadataVersion, diskMetadataVersion: p.metadataVersion },
        );
      }
      current.set(pack.id, { pack: p, assets: a });
    } else {
      const expectedVer = lookupMapOrObject(expectedMetadataVersions, pack.id);
      if (expectedVer !== undefined && expectedVer !== null) {
        throw new ConcurrencyConflictError(
          `Pack "${pack.id}" missing on disk before splitCatalog (expected metadataVersion ${expectedVer})`,
          { packId: pack.id, expectedMetadataVersion: expectedVer, actualMetadataVersion: null },
        );
      }
    }
  }

  const file = join(dir, HEADER);
  const featured = existsSync(file) ? read(file).featured
    : collections.filter(p => p.games?.length).map(p => p.id);
  const save = (targetPath, text) => {
    if (existsSync(targetPath) && readFileSync(targetPath, 'utf8') === text) return 0;
    atomicWriteFileSync(targetPath, text);
    return 1;
  };
  save(file, JSON.stringify({ ...library, featured }, null, 2) + '\n');
  // The taxonomy file is laid out by hand: rewrite it only when its content differs.
  const taxFile = join(dir, TAXONOMY);
  if (taxonomy && !(existsSync(taxFile) && isDeepStrictEqual(read(taxFile), taxonomy))) save(taxFile, JSON.stringify(taxonomy, null, 2) + '\n');
  const rows = Object.groupBy(assets, packOf);
  const lib = { ...library, featured };
  // Raw rows carry every field; strip what follows from pack and id so curated pack files compare equal.
  // Never inject `preview: null` on visual formats when raw ingestion omits preview.
  const strip = (pack, asset) => {
    const known = defaults(pack, asset, lib), out = {};
    for (const [k, v] of Object.entries(asset)) if (v !== known[k] && ORDER.includes(k)) out[k] = v;
    const policy = getFormatPolicy(asset.format);
    if (out.preview === null && !policy?.requiresPreview) delete out.preview;
    return out;
  };
  const input = collections.map(({ count: c, url, manifest, licenseIds, formats, ...pack }) =>
    keepCurated(pack, (rows[pack.id] ?? []).map(a => strip(pack, a)), current.get(pack.id)));
  // Packs that were not split this time still count for slug uniqueness.
  const others = existsSync(dir) ? readPackFiles(root, id => !collections.some(p => p.id === id)) : [];
  const enriched = enrichCatalog([...others, ...input], { prompts }).slice(others.length);
  const fileRoots = Array.isArray(files) ? files.filter(Boolean) : (typeof files === 'string' && files ? [files] : []);
  const factsProblems = [];
  for (const entry of enriched) {
    const { pack, assets: list } = entry;
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      const is3d = pack.type === 'model' || a.type === 'model' || a.format === 'glb';
      if (!is3d) continue;
      if (fileRoots.length) {
        const glbPath = findGlbPath(a.id, fileRoots);
        if (glbPath) {
          const measured = measureGlbFile(glbPath, a.id);
          a.modelFacts = computeModelFacts(
            { ...a, category: a.category || pack.category, subcategory: a.subcategory || pack.subcategory },
            measured,
          );
        }
      }
      const probs = validateModelFacts(a.modelFacts, a.id);
      if (probs.length) factsProblems.push(...probs);
    }
  }
  if (factsProblems.length) {
    throw Error(`Import failed: ${factsProblems.length} 3D modelFacts problem(s) (pass --files <glb-dir> to measure new GLBs):\n  - ${factsProblems.slice(0, 10).join('\n  - ')}`);
  }
  if (requireStorageVerified && !lifecycleDir && !receiptsDir) {
    throw Error('splitCatalog with requireStorageVerified requires lifecycleDir or receiptsDir');
  }
  if (lifecycleDir || receiptsDir || requireStorageVerified) {
    const lifecycleProblems = [];
    for (const { pack, assets: list } of enriched) {
      if (lifecycleDir) {
        lifecycleProblems.push(
          ...verifyPackLifecycleSync(pack, list, lifecycleDir, {
            requireStorageVerified,
            receiptsDir,
          }),
        );
      } else if (receiptsDir) {
        lifecycleProblems.push(...verifyPackReceiptSync(pack, list, receiptsDir));
      }
    }
    if (lifecycleProblems.length) {
      throw Error(
        `Import blocked by ingestion lifecycle gate (${lifecycleProblems.length} problem(s)):\n  - ${lifecycleProblems.slice(0, 10).join('\n  - ')}`,
      );
    }
  }
  let written = 0;
  for (const { pack, assets: list } of enriched) {
    const explicitExpectedHash = lookupMapOrObject(expectedPackHashes, pack.id);
    const expectedHash = explicitExpectedHash !== undefined
      ? explicitExpectedHash
      : (lockDir ? initialDiskHashes.get(pack.id) : undefined);
    const expectedVer = lookupMapOrObject(expectedMetadataVersions, pack.id);
    written += writePackFile(root, pack, list, lib, {
      ...(lockDir ? { lockDir, lockOptions } : {}),
      ...(expectedHash !== undefined ? { expectedPackHash: expectedHash } : {}),
      ...(expectedVer !== undefined ? { expectedMetadataVersion: expectedVer } : {}),
    });
  }
  if (lifecycleDir) {
    const store = new LifecycleStore(lifecycleDir);
    for (const { pack, assets: list } of enriched) {
      store.recordCatalogRegistrationSync(pack.id, { assetCount: list.length, actor, sourceCommit });
    }
  }
  for (const name of extra) rmSync(join(dir, name));
  return { packs: collections.length, written, removed: extra.length };
}

export function writeJoined(root = ROOT) {
  const catalog = readCatalog(root), { assets, ...index } = catalog;
  atomicWriteFileSync(join(root, 'catalog.json'), JSON.stringify(catalog, null, 2) + '\n');
  atomicWriteFileSync(join(root, 'index.json'), JSON.stringify(index, null, 2) + '\n');
  return { packs: index.collections.length, assets: assets.length };
}

/** GLB extensions that offline Assets.model cannot decode (must be converted to plain GLB 2.0 before cataloguing). */
export const BLOCKED_GLB_EXTENSIONS = new Set([
  'KHR_draco_mesh_compression',
  'EXT_meshopt_compression',
  'KHR_mesh_quantization',
  'KHR_texture_basisu',
  'EXT_mesh_gpu_instancing',
]);

/** GLB extensions safe in offline Three.js / Assets.model (non-destructive material/WebP extensions). */
export const SAFE_GLB_EXTENSIONS = new Set([
  'EXT_texture_webp',
  'KHR_materials_unlit',
  'KHR_materials_specular',
  'KHR_materials_clearcoat',
  'KHR_materials_emissive_strength',
  'KHR_materials_sheen',
  'KHR_materials_transmission',
  'KHR_materials_ior',
  'KHR_materials_pbrSpecularGlossiness',
  'KHR_materials_volume',
  'KHR_texture_transform',
]);

/** Validate a GLB 2.0 buffer's JSON chunk for offline compatibility (zero Draco, Meshopt, Quantization, Basis, external URIs). */
export function checkGlbBuffer(buf, label = 'model.glb') {
  const problems = [];
  if (!buf || buf.byteLength < 20) return [`Invalid GLB header (< 20 bytes) for ${label}`];
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (dv.getUint32(0, true) !== 0x46546c67 || dv.getUint32(4, true) !== 2) {
    return [`Not a GLB 2.0 binary for ${label}`];
  }
  const jsonLen = dv.getUint32(12, true);
  const jsonType = dv.getUint32(16, true);
  if (jsonType !== 0x4e4f534a || 20 + jsonLen > buf.byteLength) {
    return [`Malformed JSON chunk in GLB ${label}`];
  }
  let j;
  try {
    j = JSON.parse(Buffer.from(buf.buffer, buf.byteOffset + 20, jsonLen).toString('utf8'));
  } catch (e) {
    return [`Unparseable JSON chunk in GLB ${label}: ${e.message}`];
  }
  const req = Array.isArray(j.extensionsRequired) ? j.extensionsRequired : [];
  const used = Array.isArray(j.extensionsUsed) ? j.extensionsUsed : [];
  const badReq = req.filter(e => BLOCKED_GLB_EXTENSIONS.has(e) || (e !== 'EXT_texture_webp' && e !== 'KHR_materials_unlit'));
  if (badReq.length) problems.push(`Unsupported required GLB extension(s) [${badReq.join(', ')}] in ${label}`);
  const badUsed = used.filter(e => BLOCKED_GLB_EXTENSIONS.has(e) && !badReq.includes(e));
  if (badUsed.length) problems.push(`Blocked GLB compression extension(s) [${badUsed.join(', ')}] in ${label}`);
  for (const b of (j.buffers || [])) {
    if (b?.uri && !String(b.uri).startsWith('data:')) problems.push(`External buffer URI in GLB ${label}: ${b.uri}`);
  }
  for (const im of (j.images || [])) {
    if (im?.uri && !String(im.uri).startsWith('data:')) problems.push(`External image URI in GLB ${label}: ${im.uri}`);
    if (im?.mimeType && !/^image\/(png|jpeg|jpg|webp)$/i.test(im.mimeType)) {
      problems.push(`Unsupported image mimeType ${im.mimeType} in GLB ${label}`);
    }
  }
  return problems;
}

/** Validate a GLB file on disk by reading only its 20-byte header + JSON chunk (fast across thousands of models). */
export function checkGlbFile(filePath, label = filePath) {
  let fd;
  try {
    fd = openSync(filePath, 'r');
    const hdr = Buffer.alloc(20);
    if (readSync(fd, hdr, 0, 20, 0) < 20) return [`Invalid GLB header (< 20 bytes) for ${label}`];
    if (hdr.readUInt32LE(0) !== 0x46546c67 || hdr.readUInt32LE(4) !== 2) return [`Not a GLB 2.0 binary for ${label}`];
    const jsonLen = hdr.readUInt32LE(12);
    const jsonType = hdr.readUInt32LE(16);
    if (jsonType !== 0x4e4f534a || jsonLen > 20_000_000) return [`Malformed JSON chunk in GLB ${label}`];
    const chunk = Buffer.alloc(20 + jsonLen);
    hdr.copy(chunk, 0);
    if (readSync(fd, chunk, 20, jsonLen, 20) < jsonLen) return [`Truncated JSON chunk in GLB ${label}`];
    return checkGlbBuffer(chunk, label);
  } catch (e) {
    return [`Failed to read GLB ${label}: ${e.message}`];
  } finally {
    if (fd !== undefined) try { closeSync(fd); } catch {}
  }
}

const MOTORSPORT_FOLEY_RE = /(?:motorsport|pit[- ]?stops?|pit[- ]?lanes?|\bt[iy]res?\b|drift|skids?|kerbs?|chassis|race[- ]?engines?|racing|hover[- ]?traffic|urban[- ]?traffic)/i;
const COMBAT_SFX_RE = /\b(?:combat|weapons?|blasters?|rifles?|gunfire|swords?|melee|siege|martial|ballistics?|explosions?|boss|plasma|lasers?)\b/i;
const MOTORSPORT_AMBIENCE_MISMATCH_RE = /(?:motorsport|pit[- ]?stops?|pit[- ]?lanes?|race[- ]?engines?|racing.*engines?|hover[- ]?traffic)/i;
const VEHICLE_SPRITE_PACK_RE = /(?:\b(?:racing|rally|classic|muscle|vintage|sport)\b.*\bcars?\b|\bcars?\b.*\bracing\b|\bhovercars?\b|\bhover[- ]?sedans?\b|\bspeeders?\b)/i;
const MOTORSPORT_BG_RE = /(?:motorsport|pit[- ]?lanes?|pit[- ]?garages?|circuit[- ]?pits|formula|grand[- ]?prix|street[- ]?circuits?|rally[- ]?stages?|racetrack|speedway|touge)/i;
const RACING_MUSIC_RE = /(?:high[- ]?octane|racing|motorsport|touge|drift|grand[- ]?prix|speedway)/i;

/** Catch cross-domain taxonomy misclassifications (motorsport/vehicle foley, racing cars, pit-lane backgrounds, racing music). */
export function checkPackTaxonomy(pack) {
  const problems = [];
  const label = `${pack.id ?? ''} ${pack.title ?? pack.name ?? ''}`.toLowerCase();
  if (pack.category === 'sounds' && pack.subcategory === 'combat' && MOTORSPORT_FOLEY_RE.test(label) && !COMBAT_SFX_RE.test(label)) {
    problems.push(`Misclassified motorsport/vehicle foley pack ${pack.id} under sounds/combat (expected sounds/foley)`);
  }
  if (pack.category === 'sounds' && pack.subcategory === 'ambience' && MOTORSPORT_AMBIENCE_MISMATCH_RE.test(label)) {
    problems.push(`Misclassified motorsport/vehicle foley pack ${pack.id} under sounds/ambience (expected sounds/foley)`);
  }
  if (pack.type === 'sprite' && pack.category === 'props' && VEHICLE_SPRITE_PACK_RE.test(label)) {
    problems.push(`Misclassified vehicle sprite pack ${pack.id} under props/${pack.subcategory} (expected vehicles/*)`);
  }
  if (pack.category === 'backgrounds' && pack.subcategory === 'fantasy' && MOTORSPORT_BG_RE.test(label)) {
    problems.push(`Misclassified motorsport/racing background pack ${pack.id} under backgrounds/fantasy`);
  }
  if (pack.category === 'music' && pack.subcategory === 'cozy' && RACING_MUSIC_RE.test(label)) {
    problems.push(`Misclassified racing music pack ${pack.id} under music/cozy`);
  }
  return problems;
}

const CUBE_TEXTURE_MISLABEL_RE = /\bCUBE(?:\/PNG)?\s+textures?\b|Contains\s+\d[\d,]*\s+CUBE\b[^.]*\btextures?\b/i;
const HDR_TEXTURE_MISLABEL_RE = /\bHDR(?:\/PNG)?\s+textures?\b|Contains\s+\d[\d,]*\s+HDR\b[^.]*\btextures?\b/i;
const PBR_CHANNEL_PART_RE = /\b(albedo|base\s*color|diffuse|normal\s*map|roughness|metalness|metallic|ambient\s*occlusion|orm\b|height\s*map|heightfield|displacement|emissive)\b/i;
const PBR_ALBEDO_PART_RE = /\b(albedo|base\s*color|diffuse)\b/i;

/** Validate grouped PBR material sets for duplicate channels, missing albedo, non-image formats, and mismatched dimensions. */
export function checkPbrMaterialGroups(catalog) {
  const problems = [];
  const grouped = new Map();
  for (const a of (catalog.assets ?? [])) {
    if (!a?.group || typeof a.id !== 'string' || !a.id.includes('/')) continue;
    const key = `${packOf(a)}/${a.group}`;
    let list = grouped.get(key);
    if (!list) {
      list = [];
      grouped.set(key, list);
    }
    list.push(a);
  }
  for (const [key, list] of grouped) {
    const pbrAssets = list.filter(a => PBR_CHANNEL_PART_RE.test(String(a.part ?? '')));
    if (pbrAssets.length < 2) continue;
    const seenParts = new Map();
    const dims = new Set();
    let hasAlbedo = false;
    for (const a of pbrAssets) {
      const partKey = String(a.part ?? '').trim().toLowerCase();
      if (PBR_ALBEDO_PART_RE.test(partKey)) hasAlbedo = true;
      if (seenParts.has(partKey)) {
        problems.push(`Duplicate PBR channel "${a.part}" in material group ${key}: ${seenParts.get(partKey)} and ${a.id}`);
      } else {
        seenParts.set(partKey, a.id);
      }
      if (!IMAGE_FORMATS.has(a.format)) {
        problems.push(`Invalid non-image format "${a.format}" for PBR channel ${a.id} (${a.part})`);
      }
      if (a.width !== undefined && a.height !== undefined && Number.isSafeInteger(a.width) && Number.isSafeInteger(a.height)) {
        dims.add(`${a.width}x${a.height}`);
      }
    }
    if (!hasAlbedo) {
      problems.push(`Missing albedo/base-color channel in PBR material group ${key}`);
    }
    if (dims.size > 1) {
      problems.push(`Inconsistent PBR channel dimensions [${[...dims].sort(cmpCodepoint).join(', ')}] in material group ${key}`);
    }
  }
  return problems;
}

function locateMediaFile(asset, mediaRoot) {
  const [pk, slug] = asset.id.split('/');
  const candidates = [
    join(mediaRoot, 'files', pk, `${slug}.${asset.format}`),
    join(mediaRoot, pk, `${slug}.${asset.format}`),
    join(mediaRoot, `${pk}--${slug}.${asset.format}`),
  ];
  for (const cand of candidates) {
    if (existsSync(cand)) return cand;
  }
  return null;
}

/** Enforce source metadata quality on a pack: non-empty title/slug, no stutters, no missing-space extension typos, accurate LUT/HDR terminology. */
export function checkPackMetadata(pack, packAssets = []) {
  const problems = [];
  const title = String(pack.title ?? '').trim();
  const description = String(pack.description ?? '').trim();
  if (!title) problems.push(`Missing title for pack ${pack.id}`);
  if (!String(pack.slug ?? '').trim()) problems.push(`Missing slug for pack ${pack.id}`);
  if (title) {
    const titleStutter = findRepetitiveText(title, { isTitle: true });
    if (titleStutter) problems.push(`Repetitive/stuttering title for pack ${pack.id}: "${titleStutter}" in "${title}"`);
    const titleExt = findMissingSpaceExtension(title);
    if (titleExt) problems.push(`Missing-space extension typo in title of pack ${pack.id}: ${titleExt}`);
  }
  if (description) {
    const descStutter = findRepetitiveText(description, { isTitle: false });
    if (descStutter) problems.push(`Repetitive/stuttering description for pack ${pack.id}: "${descStutter}"`);
    const descExt = findMissingSpaceExtension(description);
    if (descExt) problems.push(`Missing-space extension typo in description of pack ${pack.id}: ${descExt}`);
  }
  const formats = new Set([
    ...(Array.isArray(pack.formats) ? pack.formats : []),
    ...packAssets.map(a => a.format),
  ]);
  if (formats.has('cube') && CUBE_TEXTURE_MISLABEL_RE.test(description)) {
    problems.push(`Format-terminology mismatch for .cube LUT pack ${pack.id}: described as textures instead of .cube 3D LUTs`);
  }
  if (formats.has('hdr') && HDR_TEXTURE_MISLABEL_RE.test(description)) {
    problems.push(`Format-terminology mismatch for .hdr IBL pack ${pack.id}: described as plain textures instead of .hdr IBL environment maps`);
  }
  return problems;
}

/**
 * Resolve catalog check mode (`offline` or `production`).
 * When `OPENVFX_PRODUCTION_GATE=1` (or `'true'`), production mode is strictly enforced and cannot be downgraded.
 */
export function resolveCheckMode(opts = {}, env = process.env) {
  const envFlag = String(env?.OPENVFX_PRODUCTION_GATE ?? '').trim().toLowerCase();
  const forceProd = envFlag === '1' || envFlag === 'true';
  const requested = opts.mode ?? (forceProd ? CHECK_MODES.PRODUCTION : CHECK_MODES.OFFLINE);
  if (requested !== CHECK_MODES.OFFLINE && requested !== CHECK_MODES.PRODUCTION) {
    throw new Error(`Invalid check mode "${String(requested)}" (expected "offline" or "production")`);
  }
  return forceProd ? CHECK_MODES.PRODUCTION : requested;
}

function validateStorageProofSync(storageProof) {
  if (storageProof === 'receipts' || storageProof === true) return [];
  if (typeof storageProof === 'string' && storageProof.trim()) {
    if (!existsSync(storageProof)) {
      return [`Production gate failed: storage proof file not found at ${storageProof}`];
    }
    try {
      const parsed = JSON.parse(readFileSync(storageProof, 'utf8'));
      if (!parsed || typeof parsed !== 'object' || parsed.verified !== true) {
        return [`Production gate failed: storage proof ${storageProof} does not certify verified === true`];
      }
      return [];
    } catch (err) {
      return [`Production gate failed: unreadable storage proof ${storageProof}: ${err.message}`];
    }
  }
  if (storageProof && typeof storageProof === 'object') {
    return storageProof.verified === true
      ? []
      : ['Production gate failed: storageProof object does not certify verified === true'];
  }
  return ['Production gate failed: invalid storageProof value'];
}

/** Problems that would break the site or a download, or make the text useless to people. */
export function checkCatalog(catalog, opts = {}) {
  const problems = [], bases = [catalog.library, catalog.mediaBase];
  const roots = Array.isArray(opts.roots) ? opts.roots.filter(Boolean) : [];
  const mode = resolveCheckMode(opts, opts.env ?? process.env);
  const isProduction = mode === CHECK_MODES.PRODUCTION;
  const requirePreviews = Boolean(opts.requirePreviews) || isProduction;
  const excludePending = Boolean(opts.excludePending);
  const expectedPipelineVersion = opts.expectedPipelineVersion ?? PIPELINE_VERSION;

  if (isProduction) {
    if (!opts.requireReceipts) {
      problems.push('Production gate failed: --require-receipts is mandatory in production mode');
    }
    if (!opts.strictLifecycle) {
      problems.push('Production gate failed: --strict-lifecycle is mandatory in production mode');
    }
    const hasStorageProof = Boolean(opts.mediaRoot || opts._hasExternalMediaRoot || opts.storageProof || opts.verifiedStorageProof);
    if (!hasStorageProof) {
      problems.push('Production gate failed: --media-root (or verified --storage-proof) is mandatory in production mode');
    } else if (opts.storageProof || opts.verifiedStorageProof) {
      problems.push(...validateStorageProofSync(opts.storageProof ?? opts.verifiedStorageProof));
    }
  }

  for (const key of ['id', 'url', 'sha256']) {
    const seen = new Map();
    for (const asset of catalog.assets) {
      if (seen.has(asset[key])) problems.push(`Duplicate ${key}: ${seen.get(asset[key])} and ${asset.id}`);
      seen.set(asset[key], asset.id);
    }
  }
  const packs = new Set();
  const pendingPacks = new Set();
  for (const p of catalog.collections) {
    if (!p.id || !/^[a-z0-9-]+$/.test(p.id)) problems.push(`Bad pack id ${p.id}`);
    else if (packs.has(p.id)) problems.push(`Duplicate pack id ${p.id}`);
    else packs.add(p.id);
    if (p.publicationStatus === 'pending') pendingPacks.add(p.id);
  }
  const packAssetsById = new Map();
  const repeated = repeatedDescriptions(catalog.assets);
  const groups = new Map();
  const tax = catalog.taxonomy;
  for (const a of catalog.assets) {
    const pid = packOf(a);
    if (!packAssetsById.has(pid)) packAssetsById.set(pid, []);
    packAssetsById.get(pid).push(a);
    if (!/^[a-z0-9-]+\/[a-z0-9-]+$/.test(a.id) || !packs.has(pid)) problems.push(`Bad id ${a.id}`);
    if (!isSupportedFormat(a.format)) {
      problems.push(`Unsupported format ${a.format} for ${a.id}`);
    } else {
      const policy = getFormatPolicy(a.format);
      const enforcePreviewForAsset = requirePreviews && !(excludePending && pendingPacks.has(pid));
      const needsReceiptPreviewCheck = enforcePreviewForAsset
        && policy?.requiresPreview
        && a.preview !== null
        && !(typeof a.preview === 'string' && a.preview.trim().length > 0);
      const hasVerifiedPreviewReceipt = needsReceiptPreviewCheck
        ? hasVerifiedPreviewEvidenceSync(pid, a.id, {
          receiptsDir: opts.requireReceipts ?? null,
          lifecycleDir: opts.strictLifecycle ?? null,
          expectedPipelineVersion,
        })
        : false;
      const policyRes = validateAssetPolicy(a, {
        requireCatalogSupported: true,
        requirePreviews: enforcePreviewForAsset,
        hasVerifiedPreviewReceipt,
        checkModelFacts: false,
      });
      if (!policyRes.ok) problems.push(...policyRes.errors);
    }
    if (!bases.some(base => a.url === `${base}files/${a.id}.${a.format}`)) problems.push(`Bad url for ${a.id}`);
    if (!Number.isSafeInteger(a.bytes) || a.bytes <= 0 || !/^[a-f0-9]{64}$/.test(a.sha256)) problems.push(`Bad size or hash for ${a.id}`);
    if (a.width !== undefined && (!Number.isSafeInteger(a.width) || a.width <= 0)) problems.push(`Bad width ${a.width} for ${a.id}`);
    if (a.height !== undefined && (!Number.isSafeInteger(a.height) || a.height <= 0)) problems.push(`Bad height ${a.height} for ${a.id}`);
    if (!a.license || !a.licenseId || (catalog.licenses && !Object.hasOwn(catalog.licenses, a.licenseId))) {
      problems.push(`Missing or unknown license for ${a.id}`);
    }
    if (a.type === 'model' || a.format === 'glb') {
      problems.push(...validateModelFacts(a.modelFacts, a.id));
    }
    if (a.format === 'glb' && Array.isArray(a.extensions)) {
      const badExts = a.extensions.filter(e => BLOCKED_GLB_EXTENSIONS.has(e) || !SAFE_GLB_EXTENSIONS.has(e));
      if (badExts.length) problems.push(`Unsupported offline GLB extension(s) [${badExts.join(', ')}] for ${a.id} — convert to plain GLB 2.0`);
    }
    if (a.format === 'glb' && roots.length) {
      const [pk, slug] = a.id.split('/');
      for (const r of roots) {
        const cand = join(r, pk, `${slug}.glb`);
        if (existsSync(cand)) { problems.push(...checkGlbFile(cand, a.id)); break; }
      }
    }
    if (tax && (a.category !== undefined || a.subcategory !== undefined)) {
      if (!a.category || !a.subcategory) problems.push(`Missing category for asset ${a.id}`);
      else if (!validHome(a.category, a.subcategory, compileTaxonomy(tax))) problems.push(`Unknown category ${a.category}/${a.subcategory} for asset ${a.id}`);
    }
    if (!a.name || !a.description || !a.tags?.length) { problems.push(`Missing text for ${a.id}`); continue; }
    if (badName(a.name)) problems.push(`Production code in name of ${a.id}: ${a.name}`);
    const codeTags = a.tags.filter(t => badTag(t));
    if (codeTags.length) problems.push(`Production code in tags of ${a.id}: ${codeTags.join(', ')}`);
    if (boilerplate(a.description) || repeated.has(a.description)) problems.push(`Boilerplate description for ${a.id}: ${a.description.slice(0, 80)}`);
    const assetExt = findMissingSpaceExtension(a.name) || findMissingSpaceExtension(a.description);
    if (assetExt) problems.push(`Missing-space extension typo in ${a.id}: ${assetExt}`);
    if (a.group !== undefined) {
      if (!a.group || !/^[a-z0-9-]+$/.test(a.group) || !a.groupName || !a.part) problems.push(`Incomplete group for ${a.id}`);
      const key = `${pid}/${a.group}`;
      groups.set(key, (groups.get(key) ?? 0) + 1);
    }
  }
  for (const [key, n] of groups) if (n < 2) problems.push(`Empty group ${key}: one file`);
  const slugs = new Map();
  for (const p of catalog.collections) {
    if (!p.count) problems.push(`Empty pack ${p.id}`);
    if (p.publicationStatus !== undefined && !PUBLICATION_STATUSES.has(p.publicationStatus)) {
      problems.push(`Invalid publicationStatus "${p.publicationStatus}" for pack ${p.id} (expected pending, ready, or published)`);
    }
    if (p.metadataVersion !== undefined && (!Number.isSafeInteger(p.metadataVersion) || p.metadataVersion < 1)) {
      problems.push(`Invalid metadataVersion ${String(p.metadataVersion)} for pack ${p.id} (expected positive integer)`);
    }
    const skipProductionForPending = excludePending && p.publicationStatus === 'pending';
    if (isProduction && p.publicationStatus === 'pending' && !excludePending) {
      problems.push(`Pack ${p.id} has publicationStatus "pending" and is not eligible for production publication (pass --exclude-pending to validate publishable packs only)`);
    }
    const licenseIds = Array.isArray(p.licenseIds) ? p.licenseIds : (p.licenseId ? [p.licenseId] : []);
    const hasLicense = licenseIds.length > 0
      ? licenseIds.every(id => typeof id === 'string' && id && (!catalog.licenses || Object.hasOwn(catalog.licenses, id)))
      : Boolean(typeof p.license === 'string' && p.license.trim());
    if (!hasLicense) problems.push(`Missing or unknown license for pack ${p.id}`);
    if (Array.isArray(p.formats)) {
      const badFormats = p.formats.filter(f => !isSupportedFormat(f));
      if (badFormats.length) problems.push(`Unsupported format(s) [${badFormats.join(', ')}] in pack ${p.id}`);
    }
    if (tax) {
      if (!p.category || !p.subcategory) problems.push(`Missing category for pack ${p.id}`);
      else if (!validHome(p.category, p.subcategory, compileTaxonomy(tax))) problems.push(`Unknown category ${p.category}/${p.subcategory} for pack ${p.id}`);
      else problems.push(...checkPackTaxonomy(p));
    }
    if (p.slug) {
      if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(p.slug)) problems.push(`Bad slug ${p.slug} for pack ${p.id}`);
      if (slugs.has(p.slug)) problems.push(`Duplicate slug ${p.slug}: ${slugs.get(p.slug)} and ${p.id}`);
      slugs.set(p.slug, p.id);
    }
    if (p.title !== undefined && codesIn(p.title).length) problems.push(`Production code in title of pack ${p.id}`);
    if (p.keywords !== undefined && p.keywords.some(k => badTag(k))) problems.push(`Production code in keywords of pack ${p.id}`);
    if (Array.isArray(p.keywords) && p.keywords.length > 20) problems.push(`Too many keywords (${p.keywords.length} > 20) for pack ${p.id}`);
    problems.push(...checkPackMetadata(p, packAssetsById.get(p.id) ?? []));
    if (!skipProductionForPending) {
      if (opts.requireReceipts) {
        problems.push(
          ...verifyPackReceiptSync(p, packAssetsById.get(p.id) ?? [], opts.requireReceipts, {
            expectedPipelineVersion,
          }),
        );
      }
      if (opts.strictLifecycle) {
        problems.push(
          ...verifyPackLifecycleSync(p, packAssetsById.get(p.id) ?? [], opts.strictLifecycle, {
            requireStorageVerified: true,
            receiptsDir: opts.requireReceipts ?? null,
            expectedPipelineVersion,
          }),
        );
      }
    }
  }
  problems.push(...checkPbrMaterialGroups(catalog));
  if (opts.mediaRoot) {
    for (const a of catalog.assets) {
      if (excludePending && pendingPacks.has(packOf(a))) continue;
      const filePath = locateMediaFile(a, opts.mediaRoot);
      if (!filePath) {
        problems.push(`Missing media file for ${a.id} under ${opts.mediaRoot}`);
        continue;
      }
      const hdr = inspectFormatHeaderSync(filePath, a.format);
      if (!hdr.ok) problems.push(`Invalid media header for ${a.id}: ${hdr.errors.join('; ')}`);
      if (hdr.bytes !== a.bytes) problems.push(`Media byte length mismatch for ${a.id}: catalog ${a.bytes}, disk ${hdr.bytes}`);
      if (a.width !== undefined && hdr.width !== null && hdr.width !== a.width) {
        problems.push(`Media width mismatch for ${a.id}: catalog ${a.width}, disk ${hdr.width}`);
      }
      if (a.height !== undefined && hdr.height !== null && hdr.height !== a.height) {
        problems.push(`Media height mismatch for ${a.id}: catalog ${a.height}, disk ${hdr.height}`);
      }
      if (a.format === 'glb') problems.push(...checkGlbFile(filePath, a.id));
    }
  }
  try {
    const digest = computeCatalogDigest(catalog);
    if (!/^[a-f0-9]{64}$/.test(digest)) problems.push(`Malformed catalog digest: ${digest}`);
  } catch (err) {
    problems.push(`Failed to compute catalog digest: ${err.message}`);
  }
  return problems;
}

/**
 * Storage-aware catalog validation with streaming SHA-256 verification against `--media-root`
 * (never loads multi-GB packs into RAM), plus durable receipts, preview policy, and strict lifecycle gates.
 */
export async function checkCatalogStorage(catalog, opts = {}) {
  const problems = checkCatalog(catalog, {
    ...opts,
    mediaRoot: undefined,
    _hasExternalMediaRoot: Boolean(opts.mediaRoot),
  });
  const excludePending = Boolean(opts.excludePending);
  const pendingPacks = excludePending
    ? new Set((catalog.collections ?? []).filter(p => p.publicationStatus === 'pending').map(p => p.id))
    : new Set();
  if (opts.mediaRoot) {
    for (const a of catalog.assets) {
      if (excludePending && pendingPacks.has(packOf(a))) continue;
      const filePath = locateMediaFile(a, opts.mediaRoot);
      if (!filePath) {
        problems.push(`Missing media file for ${a.id} under ${opts.mediaRoot}`);
        continue;
      }
      const verified = await verifyLocalAsset({
        filePath,
        format: a.format,
        expectedSha256: a.sha256,
        expectedBytes: a.bytes,
        expectedWidth: a.width ?? null,
        expectedHeight: a.height ?? null,
        assetId: a.id,
      });
      if (!verified.ok) {
        for (const err of verified.errors) problems.push(`Media verification failed for ${a.id}: ${err}`);
      }
      if (a.format === 'glb') {
        problems.push(...checkGlbFile(filePath, a.id));
      }
    }
  }
  return problems;
}

const compiled = new WeakMap();
function compileTaxonomy(tax) {
  if (!compiled.has(tax)) compiled.set(tax, { categories: new Map(tax.categories.map(c => [c.slug, c])) });
  return compiled.get(tax);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [action, ...flags] = process.argv.slice(2);
  const flag = name => { const i = flags.indexOf(name); return i >= 0 ? flags[i + 1] : undefined; };
  if (action === 'split') {
    const dir = flag('--prompts') ?? process.env.OPENASSETS_PROMPTS;
    const prompts = dir ? (await import('./enrich/prompts.mjs')).loadPrompts(dir) : undefined;
    const filesFlag = flag('--files');
    const files = filesFlag ? filesFlag.split(',').map(s => s.trim()).filter(Boolean) : [];
    const lifecycleDir = flag('--lifecycle-dir') ?? process.env.OPENASSETS_LIFECYCLE_DIR ?? null;
    const receiptsDir = flag('--receipts-dir') ?? null;
    const lockDir = flag('--lock-dir') ?? process.env.OPENASSETS_LOCK_DIR ?? null;
    const sourceCommit = flag('--source-commit') ?? null;
    const requireStorageVerified = flags.includes('--require-storage-verified');
    console.log(splitCatalog(read(join(ROOT, 'catalog.json')), ROOT, {
      prune: flags.includes('--prune'),
      prompts,
      files,
      lifecycleDir,
      receiptsDir,
      lockDir,
      requireStorageVerified,
      sourceCommit,
    }));
  } else if (action === 'join') console.log(writeJoined());
  else if (action === 'check') {
    const mode = resolveCheckMode({ mode: flag('--mode') });
    const rootsFlag = flag('--roots');
    const roots = rootsFlag ? rootsFlag.split(',').map(s => s.trim()).filter(Boolean) : [];
    const requireReceipts = flag('--require-receipts') ?? null;
    const mediaRoot = flag('--media-root') ?? null;
    const storageProof = flag('--storage-proof') ?? null;
    const strictLifecycle = flag('--strict-lifecycle') ?? null;
    const requirePreviews = flags.includes('--require-previews') || mode === CHECK_MODES.PRODUCTION;
    const excludePending = flags.includes('--exclude-pending');
    const targetRoot = flag('--root') ? resolve(flag('--root')) : ROOT;
    const catalog = readCatalog(targetRoot);
    const checkOpts = {
      mode,
      roots,
      mediaRoot,
      storageProof,
      requireReceipts,
      strictLifecycle,
      requirePreviews,
      excludePending,
    };
    const problems = (mediaRoot || mode === CHECK_MODES.PRODUCTION)
      ? await checkCatalogStorage(catalog, checkOpts)
      : checkCatalog(catalog, checkOpts);
    if (mode === CHECK_MODES.OFFLINE) {
      console.log('[offline-check: not proof of production publication readiness]');
    } else {
      console.log('[production-check: mandatory receipts, lifecycle, storage, and preview gates enforced]');
    }
    console.log(`${catalog.count} assets in ${catalog.collections.length} packs, ${problems.length} problems`);
    for (const p of problems.slice(0, 20)) console.error(p);
    if (problems.length) process.exitCode = 1;
  } else { console.error('Use split, join or check'); process.exitCode = 1; }
}
