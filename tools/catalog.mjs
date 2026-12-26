#!/usr/bin/env node
// SPDX-License-Identifier: MIT
/**
 * The catalogue in Git is one file per pack: catalog/<pack>.json. Nothing in Git lists all packs, so people and agents
 * can add or change different packs at the same time without a conflict, and an update sends only the packs it touched.
 *
 *   node tools/catalog.mjs split [--prune] [--prompts <dir>]   catalog.json -> catalog/<pack>.json (only changed packs)
 *   node tools/catalog.mjs join    catalog/<pack>.json -> catalog.json and index.json (local copies, not in Git)
 *   node tools/catalog.mjs check   validate every pack file
 *
 * A pack file leaves out what follows from the pack and the asset id: genre, type, page, licence, url and preview.
 * Split keeps the curated text of packs and assets already in catalog/ and runs tools/enrich/ rules on the rest, so a
 * raw catalogue from the asset pipeline never wipes better names, descriptions, tags, groups or categories.
 * catalog/_taxonomy.json lists the categories; files whose name starts with _ are not packs.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { badName, badTag, boilerplate, codesIn, enrichCatalog, repeatedDescriptions, validHome } from './enrich/rules.mjs';

export const ROOT = fileURLToPath(new URL('../', import.meta.url));
const HEADER = '_library.json';
const TAXONOMY = '_taxonomy.json';
const IMAGES = new Set(['png', 'webp', 'jpg']);
const read = file => JSON.parse(readFileSync(file, 'utf8'));
const packOf = asset => asset.id.split('/')[0];

function defaults(pack, asset, library) {
  const [id, item] = asset.id.split('/');
  const license = library.licenses['cc0-1.0'];
  const url = `${library.library}files/${asset.id}.${asset.format}`;
  return {
    genre: pack.genre, type: pack.type, url,
    ...(IMAGES.has(asset.format) ? { preview: url } : {}),
    page: `${library.library}${id}/#${item}`,
    license: license.url, licenseId: 'cc0-1.0', licenseName: license.name,
  };
}
// One field order everywhere, so the same data always gives the same bytes.
const ORDER = ['id', 'genre', 'type', 'category', 'subcategory', 'format', 'name', 'description', 'tags', 'group', 'groupName', 'part', 'order', 'style',
  'subject', 'bytes', 'sha256', 'width', 'height', 'alpha', 'game', 'gameTitle', 'sampleRate', 'channels', 'seconds', 'triangles',
  'meshes', 'animations', 'skinned', 'extensions', 'textures', 'clips', 'bpm', 'key', 'loop', 'loopStart', 'loopEnd', 'localPath',
  'url', 'preview', 'page', 'license', 'licenseId', 'licenseName', 'related'];
/** Asset fields people read and the rules improve. Split keeps them from catalog/ when the raw catalogue comes again. */
export const CURATED_ASSET = ['category', 'subcategory', 'name', 'description', 'tags', 'group', 'groupName', 'part', 'order', 'style', 'subject'];
/** Pack fields the rules and hand decisions set. */
export const CURATED_PACK = ['slug', 'title', 'name', 'category', 'subcategory', 'description', 'keywords'];
const PACK_ORDER = ['id', 'slug', 'title', 'name', 'genre', 'category', 'subcategory', 'type', 'description', 'keywords', 'games'];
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
      if (asset.preview === null) delete asset.preview;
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

/** Write one pack file if its text changed. Returns 1 when written. */
export function writePackFile(root, pack, assets, library = read(join(root, 'catalog', HEADER))) {
  const path = join(root, 'catalog', pack.id + '.json');
  const text = packText(pack, assets, library);
  if (existsSync(path) && readFileSync(path, 'utf8') === text) return 0;
  writeFileSync(path, text);
  return 1;
}

/** Keep curated text from the current pack file: raw data never replaces it. */
export function keepCurated(pack, rows, current) {
  if (!current) return { pack, assets: rows };
  const head = { ...pack };
  for (const k of CURATED_PACK) if (current.pack[k] !== undefined) head[k] = current.pack[k];
  const byId = new Map(current.assets.map(a => [a.id, a]));
  const assets = rows.map(row => {
    const old = byId.get(row.id);
    if (!old) return row;
    const merged = { ...row };
    for (const k of CURATED_ASSET) if (old[k] !== undefined) merged[k] = old[k];
    return merged;
  });
  return { pack: head, assets };
}

/**
 * Write catalog/ from a full catalogue. Packs missing from it are removed only with `prune`.
 * Curated text already in catalog/ is kept, then the enrich rules fill what is missing (prompts: Map from loadPrompts).
 */
export function splitCatalog(catalog, root = ROOT, { prune = false, prompts } = {}) {
  const dir = join(root, 'catalog');
  mkdirSync(dir, { recursive: true });
  const { count, collections, assets, taxonomy, ...library } = catalog;
  // Refuse an older catalogue before anything is written.
  const keep = new Set(collections.map(p => p.id + '.json'));
  const extra = readdirSync(dir).filter(name => !name.startsWith('_') && !keep.has(name));
  if (extra.length && !prune) throw Error(`catalog/${extra[0]} is not in catalog.json. Pull and join first, or pass --prune to remove it.`);
  const file = join(dir, HEADER);
  const featured = existsSync(file) ? read(file).featured
    : collections.filter(p => p.games?.length).map(p => p.id);
  const save = (path, text) => {
    if (existsSync(path) && readFileSync(path, 'utf8') === text) return 0;
    writeFileSync(path, text);
    return 1;
  };
  save(file, JSON.stringify({ ...library, featured }, null, 2) + '\n');
  // The taxonomy file is laid out by hand: rewrite it only when its content differs.
  const taxFile = join(dir, TAXONOMY);
  if (taxonomy && !(existsSync(taxFile) && isDeepStrictEqual(read(taxFile), taxonomy))) save(taxFile, JSON.stringify(taxonomy, null, 2) + '\n');
  const rows = Object.groupBy(assets, packOf);
  const lib = { ...library, featured };
  const current = new Map();
  for (const pack of collections) {
    if (!/^[a-z0-9-]+$/.test(pack.id)) throw Error(`Bad pack id ${pack.id}`);
    const path = join(dir, pack.id + '.json');
    if (existsSync(path)) { const { assets: a, ...p } = read(path); current.set(pack.id, { pack: p, assets: a }); }
  }
  // Raw rows carry every field; strip what follows from pack and id so curated pack files compare equal.
  const strip = (pack, asset) => {
    const known = defaults(pack, asset, lib), out = {};
    for (const [k, v] of Object.entries(asset)) if (v !== known[k] && ORDER.includes(k)) out[k] = v;
    if (known.preview && asset.preview === undefined) out.preview = null;
    if (out.preview === null && known.preview === undefined) delete out.preview;
    return out;
  };
  const input = collections.map(({ count: c, url, manifest, licenseIds, formats, ...pack }) =>
    keepCurated(pack, (rows[pack.id] ?? []).map(a => strip(pack, a)), current.get(pack.id)));
  // Packs that were not split this time still count for slug uniqueness.
  const others = existsSync(dir) ? readPackFiles(root, id => !collections.some(p => p.id === id)) : [];
  const enriched = enrichCatalog([...others, ...input], { prompts }).slice(others.length);
  let written = 0;
  for (const { pack, assets: list } of enriched) {
    written += save(join(dir, pack.id + '.json'), packText(pack, list, lib));
  }
  for (const name of extra) rmSync(join(dir, name));
  return { packs: collections.length, written, removed: extra.length };
}

export function writeJoined(root = ROOT) {
  const catalog = readCatalog(root), { assets, ...index } = catalog;
  writeFileSync(join(root, 'catalog.json'), JSON.stringify(catalog, null, 2) + '\n');
  writeFileSync(join(root, 'index.json'), JSON.stringify(index, null, 2) + '\n');
  return { packs: index.collections.length, assets: assets.length };
}

/** Problems that would break the site or a download, or make the text useless to people. */
export function checkCatalog(catalog) {
  const problems = [], bases = [catalog.library, catalog.mediaBase];
  for (const key of ['id', 'url', 'sha256']) {
    const seen = new Map();
    for (const asset of catalog.assets) {
      if (seen.has(asset[key])) problems.push(`Duplicate ${key}: ${seen.get(asset[key])} and ${asset.id}`);
      seen.set(asset[key], asset.id);
    }
  }
  const packs = new Set(catalog.collections.map(p => p.id));
  const repeated = repeatedDescriptions(catalog.assets);
  const groups = new Map();
  const tax = catalog.taxonomy;
  for (const a of catalog.assets) {
    if (!/^[a-z0-9-]+\/[a-z0-9-]+$/.test(a.id) || !packs.has(packOf(a))) problems.push(`Bad id ${a.id}`);
    if (!bases.some(base => a.url === `${base}files/${a.id}.${a.format}`)) problems.push(`Bad url for ${a.id}`);
    if (!Number.isSafeInteger(a.bytes) || a.bytes <= 0 || !/^[a-f0-9]{64}$/.test(a.sha256)) problems.push(`Bad size or hash for ${a.id}`);
    if (tax && (a.category !== undefined || a.subcategory !== undefined)) {
      if (!a.category || !a.subcategory) problems.push(`Missing category for asset ${a.id}`);
      else if (!validHome(a.category, a.subcategory, compileTaxonomy(tax))) problems.push(`Unknown category ${a.category}/${a.subcategory} for asset ${a.id}`);
    }
    if (!a.name || !a.description || !a.tags?.length) { problems.push(`Missing text for ${a.id}`); continue; }
    if (badName(a.name)) problems.push(`Production code in name of ${a.id}: ${a.name}`);
    const codeTags = a.tags.filter(t => badTag(t));
    if (codeTags.length) problems.push(`Production code in tags of ${a.id}: ${codeTags.join(', ')}`);
    if (boilerplate(a.description) || repeated.has(a.description)) problems.push(`Boilerplate description for ${a.id}: ${a.description.slice(0, 80)}`);
    if (a.group !== undefined) {
      if (!a.group || !/^[a-z0-9-]+$/.test(a.group) || !a.groupName || !a.part) problems.push(`Incomplete group for ${a.id}`);
      const key = `${packOf(a)}/${a.group}`;
      groups.set(key, (groups.get(key) ?? 0) + 1);
    }
  }
  for (const [key, n] of groups) if (n < 2) problems.push(`Empty group ${key}: one file`);
  const slugs = new Map();
  for (const p of catalog.collections) {
    if (!p.count) problems.push(`Empty pack ${p.id}`);
    if (tax) {
      if (!p.category || !p.subcategory) problems.push(`Missing category for pack ${p.id}`);
      else if (!validHome(p.category, p.subcategory, compileTaxonomy(tax))) problems.push(`Unknown category ${p.category}/${p.subcategory} for pack ${p.id}`);
    }
    if (p.slug !== undefined) {
      if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(p.slug)) problems.push(`Bad slug ${p.slug} for pack ${p.id}`);
      if (slugs.has(p.slug)) problems.push(`Duplicate slug ${p.slug}: ${slugs.get(p.slug)} and ${p.id}`);
      slugs.set(p.slug, p.id);
    }
    if (p.title !== undefined && codesIn(p.title).length) problems.push(`Production code in title of pack ${p.id}`);
    if (p.keywords !== undefined && p.keywords.some(k => badTag(k))) problems.push(`Production code in keywords of pack ${p.id}`);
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
    console.log(splitCatalog(read(join(ROOT, 'catalog.json')), ROOT, { prune: flags.includes('--prune'), prompts }));
  } else if (action === 'join') console.log(writeJoined());
  else if (action === 'check') {
    const catalog = readCatalog(), problems = checkCatalog(catalog);
    console.log(`${catalog.count} assets in ${catalog.collections.length} packs, ${problems.length} problems`);
    for (const p of problems.slice(0, 20)) console.error(p);
    if (problems.length) process.exitCode = 1;
  } else { console.error('Use split, join or check'); process.exitCode = 1; }
}
