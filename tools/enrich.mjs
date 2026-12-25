#!/usr/bin/env node
// SPDX-License-Identifier: MIT
/**
 * Apply the catalogue rules in tools/enrich/ to the pack files: clean names, factual descriptions, tags, groups of
 * frames / maps / views / states, style, subject, and each pack's title, slug, category, keywords and description.
 *
 *   node tools/enrich.mjs [<pack id>...] [--prompts <dir>] [--dry-run] [--json]
 *
 * Fields that are already good are left alone, so a second run changes nothing and hand edits survive.
 * --prompts reads generation manifests (JSON files with prompt and output path) from a folder outside this repository;
 * only the text derived from them is written to the catalogue. OPENASSETS_PROMPTS sets the same folder.
 * Hand decisions per pack: tools/enrich/packs.json. Categories: catalog/_taxonomy.json.
 */
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROOT, readPackFiles, writePackFile } from './catalog.mjs';
import { enrichCatalog } from './enrich/rules.mjs';
import { loadPrompts } from './enrich/prompts.mjs';

export function enrich(root = ROOT, { only, prompts, dryRun = false } = {}) {
  const all = readPackFiles(root);
  const result = enrichCatalog(all, { prompts });
  let written = 0, changedAssets = 0;
  for (let i = 0; i < all.length; i++) {
    const before = all[i], after = result[i];
    if (only && !only.has(before.pack.id)) continue;
    const old = new Map(before.assets.map(a => [a.id, JSON.stringify(a)]));
    changedAssets += after.assets.filter(a => old.get(a.id) !== JSON.stringify(a)).length;
    if (!dryRun) written += writePackFile(root, after.pack, after.assets);
    else if (JSON.stringify(before) !== JSON.stringify(after)) written++;
  }
  return { packs: all.length, written, changedAssets };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const values = name => args.flatMap((a, i) => (a === name ? [args[i + 1]] : []));
  const dir = values('--prompts')[0] ?? process.env.OPENASSETS_PROMPTS;
  // Pack ids given alone or after --pack limit the writes to those packs (all packs still count for unique slugs).
  const flagged = new Set(['--prompts', '--pack']);
  const ids = [...values('--pack'), ...args.filter((a, i) => !a.startsWith('--') && !flagged.has(args[i - 1]))];
  const only = ids.length ? new Set(ids) : undefined;
  const known = new Set(readPackFiles(ROOT).map(p => p.pack.id));
  for (const id of only ?? []) if (!known.has(id)) { console.error(`No pack file catalog/${id}.json`); process.exit(1); }
  const res = enrich(ROOT, { only, prompts: dir ? loadPrompts(dir) : undefined, dryRun: args.includes('--dry-run') });
  console.log(args.includes('--json') ? JSON.stringify(res)
    : `${res.packs} packs, ${res.written} pack files ${args.includes('--dry-run') ? 'would change' : 'written'}, ${res.changedAssets} assets changed.`);
}
