// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkCatalog, checkGlbBuffer, checkPackTaxonomy, readCatalog, splitCatalog } from './catalog.mjs';
import { classifyPack } from './enrich/rules.mjs';

const root = new URL('../', import.meta.url);
const text = name => readFile(new URL(name, root), 'utf8');
const catalog = readCatalog();
const { assets, ...index } = catalog;
const readme = await text('README.md');
const instructions = await text('llms.txt');

test('the package, catalog and guides point to the public projects', async () => {
  const pkg = JSON.parse(await text('package.json'));
  const organization = 'https://github.com/open-era';
  assert.equal(index.repository, organization + '/OpenAssets');
  assert.equal(index.library, 'https://openvfx.ai/assets/');
  assert.equal(index.deprecatedLibrary, 'https://openassets.antgames.ai/');
  assert.equal(index.mediaBase, 'https://openassets.antgames.ai/');
  assert.equal(index.catalog, index.library + 'catalog.json');
  assert.equal(index.instructions, index.library + 'llms.txt');
  assert.equal(pkg.homepage, index.library);
  assert.equal(pkg.repository, index.repository + '.git');
  assert.ok((await text('CONTRIBUTING.md')).includes(`](${index.repository})`));
  const canonicalOpenGamesWarn = 'use OpenGames (retired)';
  for (const doc of [readme, instructions]) {
    assert.ok(doc.includes('**Using OpenVFX and OpenAssets in a game**'), 'must contain canonical one-route block');
    assert.ok(doc.includes('find_assets') && doc.includes('format=js'), 'must teach one-step find_assets + format=js route');
    assert.ok(doc.includes(index.library));
    assert.doesNotMatch(doc, /\bgit\s+clone\b/i, 'agent guides must not recommend git clone');
    assert.doesNotMatch(doc, /openassets\.antgames\.ai/i, 'agent guides must not link retired host');
    assert.doesNotMatch(doc, /assets\/index\.json|catalog\.json|llms-full\.txt/i, 'agent guides must not link list/index files');
    assert.doesNotMatch(doc, /\b110,000\b|use a Draco decoder|DRACOLoader|there are no archives/i, 'agent guides must not repeat stale claims');
  }

  const companions = { OpenVFX: 'https://openvfx.ai/' };
  for (const [name, site] of Object.entries(companions)) {
    assert.ok(readme.includes(`[${name}](${site})`));
    for (const doc of [readme, instructions]) assert.ok(doc.includes(`${organization}/${name}`));
  }
  for (const doc of [readme, instructions]) {
    assert.doesNotMatch(doc.replaceAll(canonicalOpenGamesWarn, ''), /opengames/i);
  }
});

test('the asset dedication and CLI license are linked separately', async () => {
  const notice = await text('NOTICE.txt');
  assert.deepEqual(Object.keys(index.licenses), ['cc0-1.0']);
  const terms = index.licenses['cc0-1.0'];
  assert.equal(terms.spdx, 'CC0-1.0');
  assert.equal(terms.url, 'https://creativecommons.org/publicdomain/zero/1.0/');
  assert.equal(terms.notice, index.repository + '/blob/main/NOTICE.txt');
  assert.equal(terms.attributionRequired, false);
  for (const right of ['personalUse', 'commercialUse', 'modification', 'standaloneRedistribution', 'standaloneResale']) {
    assert.equal(terms[right], true, right);
  }
  for (const doc of [await text('LICENSE.txt'), notice, readme, instructions]) {
    assert.ok(doc.includes('CC0 1.0 Universal'));
  }
  assert.ok(notice.includes(terms.legalcode));
  assert.ok(notice.includes(index.library + 'license.txt'));
  assert.doesNotMatch(notice, /opengames/i);
  assert.ok(readme.includes('](NOTICE.txt)') && readme.includes('](tools/LICENSE)'));
  assert.match(await text('tools/LICENSE'), /^MIT License/);
});

test('every pack file is valid and every id, address and file appears once', () => {
  assert.deepEqual(checkCatalog(catalog), []);
  assert.equal(index.count, assets.length);
  for (const asset of assets) {
    assert.equal(asset.license, index.licenses[asset.licenseId].url);
    assert.equal(asset.licenseName, index.licenses[asset.licenseId].name);
  }
  for (const pack of index.collections) {
    assert.equal(pack.manifest, `${index.library}${pack.id}/index.json`);
    assert.ok(pack.name && pack.genre && pack.type && pack.description, pack.id);
  }
});

test('the check reports duplicates, bad addresses and missing text', () => {
  const [a, b] = assets, check = rows => checkCatalog({ ...index, assets: rows }).filter(p => !p.startsWith('Empty pack'));
  assert.deepEqual(check([a, b]), []);
  assert.match(check([a, { ...b, sha256: a.sha256 }])[0], /Duplicate sha256/);
  assert.match(check([{ ...a, url: 'https://example.com/x.png' }])[0], /Bad url/);
  assert.match(check([{ ...a, tags: [] }])[0], /Missing text/);
  assert.deepEqual(check([{ ...a, category: 'vehicles', subcategory: 'air' }]), []);
  assert.match(check([{ ...a, category: 'vehicles' }])[0], /Missing category for asset/);
  assert.match(check([{ ...a, category: 'vehicles', subcategory: 'nowhere' }])[0], /Unknown category vehicles\/nowhere for asset/);
});

test('a catalogue survives the split into pack files, and a change touches one file', t => {
  const root = mkdtempSync(join(tmpdir(), 'openassets-split-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const collections = index.collections.slice(0, 4), ids = new Set(collections.map(p => p.id));
  const small = { ...index, collections, assets: assets.filter(a => ids.has(a.id.split('/')[0])) };
  small.count = small.assets.length;
  assert.equal(splitCatalog(small, root).written, 4);
  assert.deepEqual(readCatalog(root), small);
  assert.equal(splitCatalog(small, root).written, 0);
  // An older local copy never undoes the improved text; new file data does come through.
  const stale = { ...small, assets: small.assets.map((a, i) => i ? a : { ...a, name: 'W12 Abc Old Name' }) };
  assert.equal(splitCatalog(stale, root).written, 0);
  small.assets = small.assets.map((a, i) => i ? a : { ...a, bytes: a.bytes + 1 });
  const before = readdirSync(join(root, 'catalog')).map(f => readFileSync(join(root, 'catalog', f), 'utf8'));
  assert.equal(splitCatalog(small, root).written, 1);
  const after = readdirSync(join(root, 'catalog')).map(f => readFileSync(join(root, 'catalog', f), 'utf8'));
  assert.equal(after.filter((body, i) => body !== before[i]).length, 1);
  // Someone else's pack is never dropped by a split from an older local catalogue.
  writeFileSync(join(root, 'catalog', 'new-pack.json'), '{}');
  assert.throws(() => splitCatalog(small, root), /Pull and join first/);
});

test('the check rejects Draco, Meshopt, Quantization, Basis, and external-URI GLB models', () => {
  const sampleGlbAsset = assets.find(a => a.format === 'glb');
  assert.ok(sampleGlbAsset, 'catalog should have at least one GLB model');
  const checkOne = extList => checkCatalog({ ...index, assets: [{ ...sampleGlbAsset, extensions: extList }] }).filter(p => !p.startsWith('Empty pack'));
  assert.deepEqual(checkOne(['EXT_texture_webp']), []);
  assert.deepEqual(checkOne([]), []);
  for (const bad of ['KHR_draco_mesh_compression', 'EXT_meshopt_compression', 'KHR_mesh_quantization', 'KHR_texture_basisu']) {
    const errs = checkOne([bad]);
    assert.ok(errs.some(e => e.includes(bad)), `expected checkCatalog to reject ${bad}, got ${JSON.stringify(errs)}`);
  }

  const mkGlb = (jsonObj) => {
    const jRaw = Buffer.from(JSON.stringify(jsonObj), 'utf8');
    const pad = (4 - (jRaw.length % 4)) % 4;
    const jBuf = Buffer.concat([jRaw, Buffer.alloc(pad, 0x20)]);
    const hdr = Buffer.alloc(20);
    hdr.writeUInt32LE(0x46546c67, 0);
    hdr.writeUInt32LE(2, 4);
    hdr.writeUInt32LE(20 + jBuf.length, 8);
    hdr.writeUInt32LE(jBuf.length, 12);
    hdr.writeUInt32LE(0x4e4f534a, 16);
    return Buffer.concat([hdr, jBuf]);
  };
  assert.deepEqual(checkGlbBuffer(mkGlb({ asset: { version: '2.0' }, extensionsRequired: ['EXT_texture_webp'], extensionsUsed: ['EXT_texture_webp'] }), 'ok.glb'), []);
  assert.ok(checkGlbBuffer(mkGlb({ asset: { version: '2.0' }, extensionsRequired: ['KHR_draco_mesh_compression'] }), 'draco.glb').some(e => /KHR_draco_mesh_compression/.test(e)));
  assert.ok(checkGlbBuffer(mkGlb({ asset: { version: '2.0' }, extensionsRequired: ['EXT_meshopt_compression'] }), 'meshopt.glb').some(e => /EXT_meshopt_compression/.test(e)));
  assert.ok(checkGlbBuffer(mkGlb({ asset: { version: '2.0' }, extensionsRequired: ['KHR_mesh_quantization'] }), 'quant.glb').some(e => /KHR_mesh_quantization/.test(e)));
  assert.ok(checkGlbBuffer(mkGlb({ asset: { version: '2.0' }, extensionsUsed: ['KHR_draco_mesh_compression'] }), 'draco-used.glb').some(e => /KHR_draco_mesh_compression/.test(e)));
  assert.ok(checkGlbBuffer(mkGlb({ asset: { version: '2.0' }, buffers: [{ uri: 'external.bin' }] }), 'ext.glb').some(e => /External buffer URI/.test(e)));
});

test('taxonomy rules and checkCatalog reject motorsport/vehicle foley under combat and racing misclassifications', () => {
  // Fresh synthetic packs must classify into the right homes via pack-rules.json.
  assert.deepEqual(
    classifyPack({ id: 'fresh-sfx-tyre-kerb-chassis-impact', name: 'Formula tyre squeals, kerbs & chassis impact SFX', type: 'sound' }),
    { category: 'sounds', subcategory: 'foley' },
  );
  assert.deepEqual(
    classifyPack({ id: 'fresh-sfx-pit-lane-wheel-guns', name: 'Pit lane wheel guns, air jacks & engine loops', type: 'sound' }),
    { category: 'sounds', subcategory: 'foley' },
  );
  assert.deepEqual(
    classifyPack({ id: 'fresh-sfx-race-engines-crowd', name: 'Race engines, turbo shifts & grandstand crowd', type: 'sound' }),
    { category: 'sounds', subcategory: 'foley' },
  );
  assert.deepEqual(
    classifyPack({ id: 'fresh-2d-classic-rally-cars', name: 'Classic rally cars & vintage grand tourers', type: 'sprite' }),
    { category: 'vehicles', subcategory: 'ground' },
  );
  assert.deepEqual(
    classifyPack({ id: 'fresh-2d-cyber-hovercars', name: 'Cyberpunk hover-sedans & street speeders', type: 'sprite' }),
    { category: 'vehicles', subcategory: 'ground' },
  );
  assert.deepEqual(
    classifyPack({ id: 'fresh-bg-formula-pit-garages', name: 'Floodlit Formula Pit-Lane Garages', type: 'background' }),
    { category: 'backgrounds', subcategory: 'city' },
  );
  assert.deepEqual(
    classifyPack({ id: 'fresh-bg-ice-rally-stages', name: 'Arctic Ice Rally Stages & Frozen Lake Tracks', type: 'background' }),
    { category: 'backgrounds', subcategory: 'nature' },
  );
  assert.deepEqual(
    classifyPack({ id: 'fresh-music-high-octane-racing', name: 'High-Octane Racing & Midnight Touge', type: 'music' }),
    { category: 'music', subcategory: 'electronic' },
  );
  // Genuine combat weapon SFX must still classify under sounds/combat.
  assert.deepEqual(
    classifyPack({ id: 'fresh-sfx-plasma-weapons-impact', name: 'Plasma rifle blasts & armor impact SFX', type: 'sound' }),
    { category: 'sounds', subcategory: 'combat' },
  );

  // checkPackTaxonomy / checkCatalog must reject every misclassified racing/vehicle class.
  assert.match(
    checkPackTaxonomy({ id: 'x-tire-impact', title: 'Racing tire squeals & chassis impact SFX', type: 'sound', category: 'sounds', subcategory: 'combat' }).join('\n'),
    /sounds\/combat/,
  );
  assert.match(
    checkPackTaxonomy({ id: 'x-pitstop-engines', title: 'Motorsport pitstop wheel guns & race loops', type: 'sound', category: 'sounds', subcategory: 'ambience' }).join('\n'),
    /sounds\/ambience/,
  );
  assert.match(
    checkPackTaxonomy({ id: 'x-classic-cars-racing', title: 'Vintage rally cars & muscle cars', type: 'sprite', category: 'props', subcategory: 'themed' }).join('\n'),
    /props\/themed/,
  );
  assert.match(
    checkPackTaxonomy({ id: 'x-formula-pit-garages', title: 'Formula Pit-Lane Garages', type: 'background', category: 'backgrounds', subcategory: 'fantasy' }).join('\n'),
    /backgrounds\/fantasy/,
  );
  assert.match(
    checkPackTaxonomy({ id: 'x-high-octane-racing', title: 'High-Octane Racing Soundtracks', type: 'music', category: 'music', subcategory: 'cozy' }).join('\n'),
    /music\/cozy/,
  );

  // Verify checkCatalog surfaces taxonomy errors on a catalog pack entry.
  const tirePack = index.collections.find(p => p.id === 'hr3-sfx-tire-drift-chassis-physics');
  assert.ok(tirePack, 'hr3-sfx-tire-drift-chassis-physics must exist');
  assert.equal(tirePack.category, 'sounds');
  assert.equal(tirePack.subcategory, 'foley');
  const sampleAsset = assets.find(a => a.id.startsWith(tirePack.id + '/'));
  const badCheck = checkCatalog({
    ...index,
    collections: [{ ...tirePack, subcategory: 'combat', count: 1 }],
    assets: [sampleAsset],
  });
  assert.ok(badCheck.some(e => /sounds\/combat/.test(e)), `expected checkCatalog to reject sounds/combat for racing tire pack, got ${JSON.stringify(badCheck)}`);
});
