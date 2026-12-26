// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkCatalog, readCatalog, readPackFiles, splitCatalog } from './catalog.mjs';
import { dropSections,
  badName, badTag, boilerplate, enrichCatalog, enrichPack, promptContent, shortSlug, singular, splitPart, validHome,
} from './enrich/rules.mjs';

const catalog = readCatalog();
const { assets, ...index } = catalog;
const packs = readPackFiles();
const assetsCli = fileURLToPath(new URL('./assets.mjs', import.meta.url));

test('every pack has a home in the taxonomy and the contract fields', () => {
  const tax = catalog.taxonomy;
  assert.ok(tax.categories.length >= 8 && tax.categories.length <= 12);
  for (const c of tax.categories) assert.ok(c.slug && c.name && c.description && c.subcategories.length, c.slug);
  for (const p of index.collections) {
    assert.ok(validHome(p.category, p.subcategory), `${p.id}: ${p.category}/${p.subcategory}`);
    assert.ok(p.title && p.slug && p.description, p.id);
    assert.ok(p.keywords.length >= 8 && p.keywords.length <= 20, p.id);
  }
  assert.equal(new Set(index.collections.map(p => p.slug)).size, index.collections.length);
  for (const a of assets) {
    assert.ok(a.tags.length >= 4 && a.tags.length <= 14, a.id);
    assert.ok(a.tags.every(t => t === t.toLowerCase()), a.id);
  }
});

test('enriching the catalogue again changes nothing', () => {
  const again = enrichCatalog(packs);
  for (let i = 0; i < packs.length; i++) {
    assert.deepEqual(again[i].pack, packs[i].pack, packs[i].pack.id);
    assert.deepEqual(again[i].assets, packs[i].assets, packs[i].pack.id);
  }
});

test('raw production names become names, groups and parts', () => {
  const pack = { id: 'demo-pack', name: 'Demo hero animations', genre: 'Fantasy', type: 'sprite', description: 'Demo.' };
  const raw = ['f01-idle-1', 'f02-idle-2', 'f03-walk-1'].map((part, i) => ({
    id: `demo-pack/w20-abm-armored-griffin-${part}`, format: 'png', name: `W20 Abm Armored Griffin ${part}`,
    description: `Armored Griffin ${part} for fantasy sprites.`, tags: ['sprite', 'w20', 'abm', 'griffin'],
    bytes: 10 + i, sha256: String(i).repeat(64), width: 256, height: 256, alpha: true,
  }));
  const { pack: p, assets: out } = enrichPack(pack, raw, { used: new Map() });
  assert.equal(out[0].group, 'armored-griffin');
  assert.equal(out[0].groupName, 'Armored griffin');
  assert.equal(out[0].part, 'frame 1 idle 1');
  assert.deepEqual(out.map(a => a.order), [1, 2, 3]);
  assert.equal(out[0].name, 'Armored griffin, frame 1 idle 1');
  for (const a of out) {
    assert.ok(!badName(a.name) && !boilerplate(a.description), a.name);
    assert.ok(a.tags.every(t => !badTag(t)), a.tags.join());
    // The fields that address the file never change.
    const before = raw.find(r => r.id === a.id);
    for (const k of ['id', 'bytes', 'sha256', 'format']) assert.equal(a[k], before[k]);
  }
  assert.equal(p.category, 'characters');
  assert.ok(p.slug && p.title && p.keywords.length >= 8);
  // A second run over its own output changes nothing.
  assert.deepEqual(enrichPack(p, out, { used: new Map() }).assets, out);
});

test('word rules: plurals, parts, slugs and prompt style clauses', () => {
  assert.equal(singular('beehives'), 'beehive');
  assert.equal(singular('wolves'), 'wolf');
  assert.equal(singular('crops'), 'crop');
  assert.deepEqual(splitPart(['asphalt', 'wet', 'albedo']), { key: ['asphalt', 'wet'], part: ['albedo'] });
  assert.deepEqual(splitPart(['knight', 'walk', 'f03']), { key: ['knight', 'walk'], part: ['f03'] });
  assert.ok(shortSlug('16-frame 2D VFX flipbooks: bonfire, cryo, plasma, aura & shockwave').length <= 48);
  assert.equal(promptContent('Crisp 16-bit pixel art game asset on strict integer pixel grid, 1px dark #141013 outline, '
    + 'cheerful goggled kid with a chrome jetpack, clean cluster shading'), 'cheerful goggled kid with a chrome jetpack');
  assert.ok(badName('W14 Hme Azure Dragoon') && !badName('Azure dragoon, attack'));
  assert.ok(badTag('w14') && badTag('hme') && badTag('f01') && !badTag('rpg') && !badTag('vfx') && !badTag('dragon'));
  assert.ok(badTag('jeep') && badTag('xbox'), 'brand names are not tags');
  assert.ok(boilerplate('Arcane Nova for fantasy sprites.') && boilerplate('Ultra-detailed 16:9 vista'));
  assert.ok(!boilerplate('A standing white stag crowned with branching blue antlers.'));
});

test('the check reports codes, categories, slugs, boilerplate and empty groups', () => {
  const [p0, p1] = index.collections;
  const a = assets.find(x => x.id.startsWith(p0.id + '/'));
  const check = (rows, collections = [p0]) => checkCatalog({ ...index, collections, assets: rows });
  assert.deepEqual(check([a]).filter(x => !x.startsWith('Empty group')), []);
  assert.match(check([{ ...a, name: 'W20 Abm Griffin' }]).join('\n'), /Production code in name/);
  assert.match(check([{ ...a, tags: ['griffin', 'abm', 'w20', 'beast'] }]).join('\n'), /Production code in tags/);
  assert.match(check([{ ...a, description: 'Griffin for fantasy sprites.' }]).join('\n'), /Boilerplate description/);
  assert.match(check([{ ...a, group: 'lonely', groupName: 'Lonely', part: 'A' }]).join('\n'), /Empty group/);
  assert.match(check([{ ...a, group: 'x', groupName: '', part: '' }]).join('\n'), /Incomplete group/);
  assert.match(check([a], [{ ...p0, category: undefined }]).join('\n'), /Missing category/);
  assert.match(check([a], [{ ...p0, category: 'nowhere', subcategory: 'none' }]).join('\n'), /Unknown category/);
  const b = assets.find(x => x.id.startsWith(p1.id + '/'));
  assert.match(check([a, b], [p0, { ...p1, slug: p0.slug }]).join('\n'), /Duplicate slug/);
  assert.match(check([a], [{ ...p0, slug: 'Bad Slug' }]).join('\n'), /Bad slug/);
  assert.match(check([a], [{ ...p0, keywords: ['griffin', 'hme'] }]).join('\n'), /Production code in keywords/);
});

test('split keeps curated text when the raw catalogue comes again', t => {
  const root = mkdtempSync(join(tmpdir(), 'openassets-enrich-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const collections = index.collections.slice(0, 3), ids = new Set(collections.map(p => p.id));
  const small = { ...index, collections, assets: assets.filter(a => ids.has(a.id.split('/')[0])) };
  small.count = small.assets.length;
  splitCatalog(small, root);
  const curated = readCatalog(root);
  assert.deepEqual(curated, small);
  // The pipeline sends the old production text: the curated names, descriptions and tags stay.
  const raw = structuredClone(small);
  for (const a of raw.assets) Object.assign(a, { name: 'W20 Abm Raw', description: 'Raw for fantasy sprites.', tags: ['w20', 'abm'] });
  for (const p of raw.collections) Object.assign(p, { category: 'Sprites', subcategory: undefined, keywords: undefined });
  assert.equal(splitCatalog(raw, root).written, 0);
  assert.deepEqual(readCatalog(root), curated);
});

test('asset search filters by category, subcategory and style and keeps old type labels', () => {
  const run = (...args) => {
    const r = spawnSync(process.execPath, [assetsCli, ...args, '--json'], { encoding: 'utf8', windowsHide: true });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  const homes = new Map(index.collections.map(p => [p.id, p]));
  const packsOf = rows => rows.map(a => homes.get(a.id.split('/')[0]));
  const monsters = run('search', '', '--category', 'characters', '--subcategory', 'monsters', '--limit', '20');
  assert.ok(monsters.length && packsOf(monsters).every(p => p.category === 'characters' && p.subcategory === 'monsters'));
  const byName = run('search', '', '--category', 'Characters & creatures', '--limit', '5');
  assert.ok(byName.length && packsOf(byName).every(p => p.category === 'characters'));
  const pixel = run('find', 'skeleton', '--style', 'pixel', '--limit', '5');
  assert.ok(pixel.matches.length && pixel.matches.every(m => assets.find(a => a.id === m.id).style === 'pixel'));
  const music = run('packs', '--category', 'music');
  assert.ok(music.length && music.every(p => p.type === 'music'));
  assert.ok(run('search', 'stag', '--type', 'Sprites', '--limit', '3').length > 0);
  // Per-asset category/subcategory overrides take precedence over the pack home.
  const airliner = run('search', 'airliner', '--category', 'vehicles', '--subcategory', 'air', '--limit', '10');
  assert.ok(airliner.some(a => a.id === 'modern-scifi-fantasy-vehicle-sprites/w7-air-airliner'));
  const airlinerInGround = run('search', 'airliner', '--category', 'vehicles', '--subcategory', 'ground', '--limit', '10');
  assert.ok(!airlinerInGround.some(a => a.id === 'modern-scifi-fantasy-vehicle-sprites/w7-air-airliner'));
  const kiosk = run('search', 'kiosk', '--category', 'buildings', '--subcategory', 'modern', '--limit', '20');
  assert.ok(kiosk.some(a => a.id === 'modular-world-building-sprites/arch-cyb-kiosk'));
  const mech = run('search', 'assault battle mech', '--category', 'vehicles', '--subcategory', 'mechs', '--limit', '10');
  assert.ok(mech.some(a => a.id === 'npc-mount-vehicle-sprites/mech-assault-biped'));
});

test('a sheet section in front of a name is dropped, and variants of one item are left alone', () => {
  const item = (name, i) => ({ id: `p/a${i}`, name, description: `${name}, a sprite.`, tags: ['x'] });
  const names = ['Barrels crates salt fish box', 'Barrels crates wooden pallet stack', 'Barrels crates tall rum cask', 'Barrels crates open apple crate', 'Barrels crates sealed oil drum',
    ...['Red', 'Blue', 'Green', 'Gold', 'Pink'].map(c => `Chocolate chip cookies box ${c}`)];
  const { packs, dropped } = dropSections([{ pack: { id: 'p', type: 'sprite' }, assets: names.map(item) }]);
  assert.equal(dropped, 5);
  assert.equal(packs[0].assets[0].name, 'Salt fish box');
  assert.equal(packs[0].assets[0].description, 'Salt fish box, a sprite.');
  assert.equal(packs[0].assets[5].name, 'Chocolate chip cookies box Red');
});
