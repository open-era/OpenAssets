#!/usr/bin/env node
// SPDX-License-Identifier: MIT
/**
 * The catalogue in Git is one file per pack: catalog/<pack>.json. Nothing in Git lists all packs, so people and agents
 * can add or change different packs at the same time without a conflict, and an update sends only the packs it touched.
 *
 *   node tools/catalog.mjs split   catalog.json -> catalog/<pack>.json (writes only packs that changed)
 *   node tools/catalog.mjs join    catalog/<pack>.json -> catalog.json and index.json (local copies, not in Git)
 *   node tools/catalog.mjs check   validate every pack file
 *
 * A pack file leaves out what follows from the pack and the asset id: genre, type, page, licence, url and preview.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('../', import.meta.url));
const HEADER = '_library.json';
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
const ORDER = ['id', 'genre', 'type', 'format', 'name', 'description', 'tags', 'bytes', 'sha256', 'width', 'height', 'alpha',
  'game', 'gameTitle', 'sampleRate', 'channels', 'seconds', 'triangles', 'meshes', 'animations', 'skinned', 'extensions', 'textures',
  'clips', 'bpm', 'key', 'loop', 'loopStart', 'loopEnd', 'localPath', 'url', 'preview', 'page', 'license', 'licenseId', 'licenseName', 'related'];
const ordered = asset => Object.fromEntries(ORDER.filter(k => asset[k] !== undefined).map(k => [k, asset[k]]));

function packText(pack, assets, library) {
  const { count, url, manifest, licenseIds, formats, ...head } = pack;
  const rows = assets.map(asset => {
    const known = defaults(pack, asset, library);
    for (const k of Object.keys(asset)) if (!ORDER.includes(k)) throw Error(`Unknown field ${k} in ${asset.id}`);
    const own = Object.entries(ordered(asset)).filter(([k, v]) => v !== known[k]);
    // An image without a preview says so; otherwise the default would come back.
    if (known.preview && asset.preview === undefined) own.push(['preview', null]);
    return '    ' + JSON.stringify(Object.fromEntries(own));
  });
  // One asset per line: a change to one asset is a one-line diff.
  return `${JSON.stringify(head, null, 2).slice(0, -2)},\n  "assets": [\n${rows.join(',\n')}\n  ]\n}\n`;
}

/** The whole catalogue, from the pack files. `only` limits it to some packs. */
export function readCatalog(root = ROOT, only) {
  const dir = join(root, 'catalog');
  if (!existsSync(dir)) return read(join(root, 'catalog.json'));
  const { featured = [], ...library } = read(join(dir, HEADER));
  const rank = new Map(featured.map((id, i) => [id, i]));
  const ids = readdirSync(dir).filter(f => f.endsWith('.json') && f !== HEADER).map(f => f.slice(0, -5))
    .filter(id => !only || only(id))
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
  return { schemaVersion, count: assets.length, ...rest, collections, assets };
}

/** Write catalog/ from a full catalogue. Packs missing from it are removed only with `prune`. */
export function splitCatalog(catalog, root = ROOT, { prune = false } = {}) {
  const dir = join(root, 'catalog');
  mkdirSync(dir, { recursive: true });
  const { count, collections, assets, ...library } = catalog;
  const file = join(dir, HEADER);
  const featured = existsSync(file) ? read(file).featured
    : collections.filter(p => p.games?.length).map(p => p.id);
  const save = (path, text) => {
    if (existsSync(path) && readFileSync(path, 'utf8') === text) return 0;
    writeFileSync(path, text);
    return 1;
  };
  save(file, JSON.stringify({ ...library, featured }, null, 2) + '\n');
  const rows = Object.groupBy(assets, packOf);
  let written = 0, removed = 0;
  for (const pack of collections) {
    if (!/^[a-z0-9-]+$/.test(pack.id)) throw Error(`Bad pack id ${pack.id}`);
    written += save(join(dir, pack.id + '.json'), packText(pack, rows[pack.id] ?? [], library));
  }
  const keep = new Set([HEADER, ...collections.map(p => p.id + '.json')]);
  for (const name of readdirSync(dir)) if (!keep.has(name)) {
    if (!prune) throw Error(`catalog/${name} is not in catalog.json. Pull and join first, or pass --prune to remove it.`);
    rmSync(join(dir, name));
    removed++;
  }
  return { packs: collections.length, written, removed };
}

export function writeJoined(root = ROOT) {
  const catalog = readCatalog(root), { assets, ...index } = catalog;
  writeFileSync(join(root, 'catalog.json'), JSON.stringify(catalog, null, 2) + '\n');
  writeFileSync(join(root, 'index.json'), JSON.stringify(index, null, 2) + '\n');
  return { packs: index.collections.length, assets: assets.length };
}

/** Problems that would break the site or a download. */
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
  for (const a of catalog.assets) {
    if (!/^[a-z0-9-]+\/[a-z0-9-]+$/.test(a.id) || !packs.has(packOf(a))) problems.push(`Bad id ${a.id}`);
    if (!bases.some(base => a.url === `${base}files/${a.id}.${a.format}`)) problems.push(`Bad url for ${a.id}`);
    if (!Number.isSafeInteger(a.bytes) || a.bytes <= 0 || !/^[a-f0-9]{64}$/.test(a.sha256)) problems.push(`Bad size or hash for ${a.id}`);
    if (!a.name || !a.description || !a.tags?.length) problems.push(`Missing text for ${a.id}`);
  }
  for (const p of catalog.collections) if (!p.count) problems.push(`Empty pack ${p.id}`);
  return problems;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [action, ...flags] = process.argv.slice(2);
  if (action === 'split') console.log(splitCatalog(read(join(ROOT, 'catalog.json')), ROOT, { prune: flags.includes('--prune') }));
  else if (action === 'join') console.log(writeJoined());
  else if (action === 'check') {
    const catalog = readCatalog(), problems = checkCatalog(catalog);
    console.log(`${catalog.count} assets in ${catalog.collections.length} packs, ${problems.length} problems`);
    for (const p of problems.slice(0, 20)) console.error(p);
    if (problems.length) process.exitCode = 1;
  } else { console.error('Use split, join or check'); process.exitCode = 1; }
}
