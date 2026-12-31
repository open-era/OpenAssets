#!/usr/bin/env node
// SPDX-License-Identifier: MIT
/**
 * Build the deterministic FNV-1a split keyword index (registry/k/v1/) from the catalogue
 * (plus optional keywords/synonyms.json if present).
 *
 * Usage:
 *   node tools/keywords.mjs [--root <dir>] [--out <dir>] [--buckets 32] [--page-size 100] [--force] [--json]
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import {
  KEYWORDS_GENERATOR_VERSION,
  KEYWORDS_SCHEMA_VERSION,
  computeCatalogDigest,
  readCatalog,
} from './catalog.mjs';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_BUCKETS,
  DEFAULT_PAGE_SIZE,
  FIND_FORMAT,
  bucketOf,
  buildIndex,
} from '../core/find.mjs';

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function sha256Hex(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

async function readOptionalSynonyms(root) {
  const synPath = path.join(root, 'keywords', 'synonyms.json');
  if (!existsSync(synPath)) return null;
  const raw = JSON.parse(await readFile(synPath, 'utf8'));
  const map = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw.synonyms && typeof raw.synonyms === 'object' ? raw.synonyms : raw)
    : null;
  return map;
}

/**
 * Project optional custom synonym terms from keywords/synonyms.json into postings
 * at 0.7x of their target tokens' posting weights.
 */
function applyExtraSynonyms(index, extraSynonyms) {
  if (!extraSynonyms) return;
  const { postings, bucketMaps, buckets } = index;
  let addedKeys = 0;

  const entries = Object.entries(extraSynonyms).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  for (const [rawTerm, rawTargets] of entries) {
    const term = String(rawTerm).normalize('NFKC').trim().toLowerCase();
    if (!term) continue;
    const targets = (Array.isArray(rawTargets) ? rawTargets : [rawTargets])
      .map((t) => String(t).normalize('NFKC').trim().toLowerCase())
      .filter(Boolean);
    if (!targets.length) continue;

    const merged = new Map();
    const existing = postings.get(term);
    if (existing) {
      for (let i = 0; i < existing.length; i += 2) {
        merged.set(existing[i], existing[i + 1]);
      }
    }
    for (const target of targets) {
      const pairs = postings.get(target);
      if (!pairs) continue;
      for (let i = 0; i < pairs.length; i += 2) {
        const idx = pairs[i];
        const w = Math.round(pairs[i + 1] * 0.7 * 100) / 100;
        const prev = merged.get(idx) ?? 0;
        if (w > prev) merged.set(idx, w);
      }
    }
    if (merged.size === 0) continue;

    const flat = [];
    for (const idx of [...merged.keys()].sort((a, b) => a - b)) {
      flat.push(idx, merged.get(idx));
    }
    if (!postings.has(term)) addedKeys++;
    postings.set(term, flat);
    const b = bucketOf(term, buckets);
    bucketMaps[b][term] = flat;
  }

  // Re-sort bucket keys deterministically when extra synonyms were added
  if (addedKeys > 0) {
    for (let b = 0; b < buckets; b++) {
      const sorted = {};
      for (const k of Object.keys(bucketMaps[b]).sort()) {
        sorted[k] = bucketMaps[b][k];
      }
      bucketMaps[b] = sorted;
    }
    index.keyCount = postings.size;
  }
}

async function writeIfChanged(filePath, content, force) {
  if (!force && existsSync(filePath)) {
    const prev = await readFile(filePath, 'utf8');
    if (prev === content) return false;
  }
  await writeFile(filePath, content, 'utf8');
  return true;
}

async function pruneStale(dir, keepNames) {
  if (!existsSync(dir)) return 0;
  let removed = 0;
  for (const name of await readdir(dir)) {
    if (!keepNames.has(name)) {
      await rm(path.join(dir, name), { force: true });
      removed++;
    }
  }
  return removed;
}

/**
 * Build `registry/k/v1/` deterministically from the catalogue.
 * @param {{ root?: string, outDir?: string, buckets?: number, pageSize?: number, force?: boolean }} [opts]
 */
export async function buildKeywordIndex(opts = {}) {
  const root = path.resolve(opts.root ?? DEFAULT_ROOT);
  const outDir = path.resolve(opts.outDir ?? path.join(root, 'registry', 'k', 'v1'));
  const buckets = Number.isInteger(opts.buckets) && opts.buckets > 0 ? opts.buckets : DEFAULT_BUCKETS;
  const pageSize = Number.isInteger(opts.pageSize) && opts.pageSize > 0 ? opts.pageSize : DEFAULT_PAGE_SIZE;
  const force = Boolean(opts.force);

  const catalog = readCatalog(root);
  const assets = Array.isArray(catalog.assets) ? catalog.assets : [];
  const catalogDigest = computeCatalogDigest(catalog, {
    schemaVersion: KEYWORDS_SCHEMA_VERSION,
    generatorVersion: KEYWORDS_GENERATOR_VERSION,
  });

  const index = buildIndex(assets, { buckets, pageSize });
  const extraSynonyms = await readOptionalSynonyms(root);
  if (extraSynonyms) applyExtraSynonyms(index, extraSynonyms);

  const tDir = path.join(outDir, 't');
  const aDir = path.join(outDir, 'a');
  await mkdir(tDir, { recursive: true });
  await mkdir(aDir, { recursive: true });

  const filesT = {};
  const filesA = {};
  const keepT = new Set();
  const keepA = new Set();
  let written = 0;

  // Write token buckets: t/<n>.<hash>.json
  for (let b = 0; b < index.buckets; b++) {
    const map = index.bucketMaps[b];
    if (Object.keys(map).length === 0) continue;
    const json = JSON.stringify(map);
    const hash = sha256Hex(json).slice(0, 8);
    const fileName = `${b}.${hash}.json`;
    const relPath = `t/${fileName}`;
    filesT[String(b)] = relPath;
    keepT.add(fileName);
    if (await writeIfChanged(path.join(tDir, fileName), json, force)) written++;
  }

  // Write compact asset pages: a/<p>.<hash>.json
  for (let p = 0; p < index.pages.length; p++) {
    const json = JSON.stringify(index.pages[p]);
    const hash = sha256Hex(json).slice(0, 8);
    const fileName = `${p}.${hash}.json`;
    const relPath = `a/${fileName}`;
    filesA[String(p)] = relPath;
    keepA.add(fileName);
    if (await writeIfChanged(path.join(aDir, fileName), json, force)) written++;
  }

  // Compute deterministic revision from format, versions, catalogDigest, counts, and content-addressed file map
  const revSeed = JSON.stringify({
    format: FIND_FORMAT,
    schemaVersion: KEYWORDS_SCHEMA_VERSION,
    generatorVersion: KEYWORDS_GENERATOR_VERSION,
    catalogSchemaVersion: catalog.schemaVersion ?? null,
    catalogDigest,
    count: index.count,
    buckets: index.buckets,
    pageSize: index.pageSize,
    files: { t: filesT, a: filesA },
  });
  const revision = sha256Hex(revSeed).slice(0, 12);

  const manifest = {
    format: FIND_FORMAT,
    version: FIND_FORMAT,
    schemaVersion: KEYWORDS_SCHEMA_VERSION,
    generatorVersion: KEYWORDS_GENERATOR_VERSION,
    ...(catalog.schemaVersion !== undefined ? { catalogSchemaVersion: catalog.schemaVersion } : {}),
    catalogDigest,
    revision,
    count: index.count,
    buckets: index.buckets,
    pageSize: index.pageSize,
    files: {
      t: filesT,
      a: filesA,
    },
  };

  const manifestJson = JSON.stringify(manifest, null, 2) + '\n';
  if (await writeIfChanged(path.join(outDir, 'manifest.json'), manifestJson, force)) written++;

  const removed = (await pruneStale(tDir, keepT)) + (await pruneStale(aDir, keepA));

  return {
    format: FIND_FORMAT,
    version: FIND_FORMAT,
    schemaVersion: KEYWORDS_SCHEMA_VERSION,
    generatorVersion: KEYWORDS_GENERATOR_VERSION,
    catalogDigest,
    revision,
    count: index.count,
    buckets: index.buckets,
    activeBuckets: Object.keys(filesT).length,
    pageSize: index.pageSize,
    pages: index.pages.length,
    keys: index.keyCount,
    written,
    removed,
    outDir,
    manifest,
  };
}

export async function main(argv) {
  const flag = (name) => {
    const at = argv.indexOf(name);
    return at >= 0 ? argv[at + 1] : undefined;
  };
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(
      'Usage: node tools/keywords.mjs [--root <dir>] [--out <dir>] [--buckets 32] [--page-size 100] [--force] [--json]'
    );
    return 0;
  }
  const bucketsRaw = flag('--buckets');
  const pageSizeRaw = flag('--page-size');
  const opts = {
    root: flag('--root'),
    outDir: flag('--out'),
    force: argv.includes('--force'),
    ...(bucketsRaw ? { buckets: Number(bucketsRaw) } : {}),
    ...(pageSizeRaw ? { pageSize: Number(pageSizeRaw) } : {}),
  };

  const res = await buildKeywordIndex(opts);
  if (argv.includes('--json')) {
    console.log(JSON.stringify(res));
  } else {
    console.log(
      `OpenAssets k/v1 index revision ${res.revision} (digest ${res.catalogDigest.slice(0, 12)}): ${res.count} assets, ${res.keys} keys across ${res.activeBuckets}/${res.buckets} buckets and ${res.pages} pages (written ${res.written}, removed ${res.removed}).`
    );
  }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    }
  );
}
