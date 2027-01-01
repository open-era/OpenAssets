// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  checkCatalog,
  checkCatalogStorage,
  checkGlbBuffer,
  checkPackTaxonomy,
  checkPbrMaterialGroups,
  readCatalog,
  splitCatalog,
} from './catalog.mjs';
import { classifyPack } from './enrich/rules.mjs';
import { LIFECYCLE_STATES, LifecycleStore, createPublicationReceipt } from './lib/ingestion-lifecycle.mjs';
import { getCatalogStatus, normalizePublishedIndex } from './assets.mjs';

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

function makeTestPng(width = 64, height = 64) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdrLen = Buffer.alloc(4);
  ihdrLen.writeUInt32BE(13, 0);
  const ihdrType = Buffer.from('IHDR', 'ascii');
  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(width, 0);
  ihdrData.writeUInt32BE(height, 4);
  ihdrData[8] = 8;
  ihdrData[9] = 6;
  const ihdrCrc = Buffer.alloc(4);
  const iend = Buffer.from([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
  return Buffer.concat([sig, ihdrLen, ihdrType, ihdrData, ihdrCrc, iend]);
}

function sha256Hex(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

test('checkPbrMaterialGroups catches duplicate channels, missing albedo, non-image PBR formats, and dimension mismatches', () => {
  const pbrPack = index.collections.find(p => p.id === 'h2-pbr4k-carved-sandstone-relief');
  assert.ok(pbrPack, 'sample PBR pack must exist');
  const pbrAssets = assets.filter(a => a.id.startsWith(`${pbrPack.id}/`));
  const firstGroup = pbrAssets[0].group;
  const groupAssets = pbrAssets.filter(a => a.group === firstGroup);
  assert.ok(groupAssets.length >= 4);

  // Valid group passes cleanly
  assert.deepEqual(checkPbrMaterialGroups({ assets: groupAssets }), []);

  // Duplicate PBR channel part
  const dupChannel = groupAssets.map((a, i) => (i === 1 ? { ...a, part: groupAssets[0].part } : a));
  assert.ok(checkPbrMaterialGroups({ assets: dupChannel }).some(e => /Duplicate PBR channel/.test(e)));

  // Mismatched dimensions within material group
  const badDim = groupAssets.map((a, i) => (i === 1 ? { ...a, width: 2048, height: 2048 } : a));
  assert.ok(checkPbrMaterialGroups({ assets: badDim }).some(e => /Inconsistent PBR channel dimensions/.test(e)));

  // Missing albedo / base color channel
  const noAlbedo = groupAssets.filter(a => !/albedo/i.test(a.part));
  assert.ok(checkPbrMaterialGroups({ assets: noAlbedo }).some(e => /Missing albedo\/base-color channel/.test(e)));

  // Non-image format on PBR channel
  const badFmt = groupAssets.map((a, i) => (i === 1 ? { ...a, format: 'mp3' } : a));
  assert.ok(checkPbrMaterialGroups({ assets: badFmt }).some(e => /Invalid non-image format/.test(e)));
});

test('storage-aware catalog check (--require-receipts, --media-root, --strict-lifecycle) and splitCatalog lifecycle gate', async t => {
  const workDir = mkdtempSync(join(tmpdir(), 'openassets-storage-check-'));
  t.after(() => rmSync(workDir, { recursive: true, force: true }));

  const packId = 'storage-gate-pack';
  const pngBuf = makeTestPng(64, 64);
  const pngHash = sha256Hex(pngBuf);
  const cubeBuf = Buffer.from('TITLE "Gate LUT"\nLUT_3D_SIZE 2\n0 0 0\n1 1 1\n', 'utf8');
  const cubeHash = sha256Hex(cubeBuf);

  const syntheticPack = {
    id: packId,
    slug: 'storage-gate-pack-slug',
    title: 'Storage Gate Reference Pack',
    name: 'Storage Gate Reference Pack',
    genre: 'Adventure',
    category: 'textures',
    subcategory: 'pbr',
    type: 'texture',
    description: 'Verified test fixtures combining .cube 3D LUTs and PNG reference strips. Contains 1 .cube 3D LUT and 1 PNG reference strip.',
    keywords: ['storage', 'gate', 'verified', 'lut', 'strip', 'texture', 'reference', 'test'],
    games: [],
    url: `${index.library}${packId}/`,
    manifest: `${index.library}${packId}/index.json`,
    count: 2,
    licenseIds: ['cc0-1.0'],
    formats: ['png', 'cube'],
  };
  const syntheticAssets = [
    {
      id: `${packId}/ref-strip`,
      genre: 'Adventure',
      type: 'texture',
      format: 'png',
      name: 'Storage Gate Reference Strip',
      description: 'Reference strip PNG image for storage-aware catalog verification.',
      tags: ['storage', 'reference', 'strip', 'calibration'],
      bytes: pngBuf.length,
      sha256: pngHash,
      width: 64,
      height: 64,
      alpha: false,
      url: `${index.library}files/${packId}/ref-strip.png`,
      preview: `${index.library}files/${packId}/ref-strip.png`,
      page: `${index.library}${packId}/#ref-strip`,
      license: index.licenses['cc0-1.0'].url,
      licenseId: 'cc0-1.0',
      licenseName: index.licenses['cc0-1.0'].name,
    },
    {
      id: `${packId}/cinema-grade`,
      genre: 'Adventure',
      type: 'texture',
      format: 'cube',
      name: 'Storage Gate Cinema LUT',
      description: 'Three-dimensional color grading LUT for storage-aware catalog verification.',
      tags: ['storage', 'cinema', 'lut', 'grade'],
      bytes: cubeBuf.length,
      sha256: cubeHash,
      url: `${index.library}files/${packId}/cinema-grade.cube`,
      page: `${index.library}${packId}/#cinema-grade`,
      license: index.licenses['cc0-1.0'].url,
      licenseId: 'cc0-1.0',
      licenseName: index.licenses['cc0-1.0'].name,
    },
  ];
  const syntheticCatalog = {
    ...index,
    count: syntheticAssets.length,
    collections: [syntheticPack],
    assets: syntheticAssets,
  };

  // Offline metadata check passes cleanly
  assert.deepEqual(checkCatalog(syntheticCatalog), []);

  // Prepare media root and lifecycle state dir
  const mediaRoot = join(workDir, 'media');
  mkdirSync(join(mediaRoot, 'files', packId), { recursive: true });
  writeFileSync(join(mediaRoot, 'files', packId, 'ref-strip.png'), pngBuf);
  writeFileSync(join(mediaRoot, 'files', packId, 'cinema-grade.cube'), cubeBuf);

  const stateDir = join(workDir, 'lifecycle');
  const store = new LifecycleStore(stateDir);
  await store.createPack(packId, { sourceCommit: '1e12d21', assetFamily: 'lut' });
  await store.transitionPack(packId, LIFECYCLE_STATES.GENERATED);
  await store.transitionPack(packId, LIFECYCLE_STATES.LOCALLY_VERIFIED, {
    evidence: { assetCount: 2, totalBytes: pngBuf.length + cubeBuf.length },
  });

  // Before STORAGE_VERIFIED: --strict-lifecycle and --require-receipts MUST reject!
  const beforeStrict = checkCatalog(syntheticCatalog, { strictLifecycle: stateDir });
  assert.ok(beforeStrict.some(p => /LOCALLY_VERIFIED.*STORAGE_VERIFIED/.test(p)), JSON.stringify(beforeStrict));
  const beforeReceipts = checkCatalog(syntheticCatalog, { requireReceipts: store.receiptsDir });
  assert.ok(beforeReceipts.some(p => /Missing STORAGE_VERIFIED publication receipt/.test(p)), JSON.stringify(beforeReceipts));

  // splitCatalog with requireStorageVerified MUST block unverified packs before writing any file!
  const checkoutDir = join(workDir, 'checkout');
  assert.throws(
    () => splitCatalog(syntheticCatalog, checkoutDir, { lifecycleDir: stateDir, requireStorageVerified: true }),
    /Import blocked by ingestion lifecycle gate/,
  );

  // Advance to STORAGE_VERIFIED with valid durable receipt covering both assets
  await store.transitionPack(packId, LIFECYCLE_STATES.UPLOADING);
  await store.transitionPack(packId, LIFECYCLE_STATES.DURABLY_STORED, {
    physicalStorageLocation: `s3://openassets/files/${packId}`,
  });
  const packDigest = sha256Hex(Buffer.from(`${pngHash}:${cubeHash}`));
  const receipt = createPublicationReceipt({
    packId,
    assetId: null,
    expectedSha256: packDigest,
    actualSha256: packDigest,
    bytes: pngBuf.length + cubeBuf.length,
    format: 'cube,png',
    physicalStorageLocation: `s3://openassets/files/${packId}`,
    sourceCommit: '1e12d21',
    releaseRevision: 'rev-2027-01',
    state: LIFECYCLE_STATES.STORAGE_VERIFIED,
    assets: [
      {
        assetId: `${packId}/ref-strip`,
        expectedSha256: pngHash,
        actualSha256: pngHash,
        bytes: pngBuf.length,
        format: 'png',
      },
      {
        assetId: `${packId}/cinema-grade`,
        expectedSha256: cubeHash,
        actualSha256: cubeHash,
        bytes: cubeBuf.length,
        format: 'cube',
      },
    ],
  });
  await store.transitionPack(packId, LIFECYCLE_STATES.STORAGE_VERIFIED, { receipt });

  // Now checkCatalogStorage with ALL three gates passes with 0 problems!
  const allClean = await checkCatalogStorage(syntheticCatalog, {
    mediaRoot,
    requireReceipts: store.receiptsDir,
    strictLifecycle: stateDir,
  });
  assert.deepEqual(allClean, []);

  // splitCatalog with lifecycleDir + requireStorageVerified now succeeds and records catalogRegisteredAt!
  const splitRes = splitCatalog(syntheticCatalog, checkoutDir, {
    lifecycleDir: stateDir,
    requireStorageVerified: true,
    sourceCommit: '1e12d21',
  });
  assert.equal(splitRes.written, 1);
  assert.ok(store.getPackSync(packId).catalogRegisteredAt);

  // CLI `node tools/catalog.mjs check` with --root, --media-root, --require-receipts, --strict-lifecycle passes!
  const catalogCli = fileURLToPath(new URL('./catalog.mjs', import.meta.url));
  const cliOk = spawnSync(
    process.execPath,
    [catalogCli, 'check', '--root', checkoutDir, '--media-root', mediaRoot, '--require-receipts', store.receiptsDir, '--strict-lifecycle', stateDir],
    { encoding: 'utf8', windowsHide: true },
  );
  assert.equal(cliOk.status, 0, cliOk.stderr || cliOk.stdout);
  assert.match(cliOk.stdout, /2 assets in 1 packs, 0 problems/);

  // Corrupting a file on disk under mediaRoot MUST be caught by streaming SHA-256 check!
  const corruptedPng = makeTestPng(64, 64);
  corruptedPng[corruptedPng.length - 1] ^= 0xff;
  writeFileSync(join(mediaRoot, 'files', packId, 'ref-strip.png'), corruptedPng);
  const corruptProblems = await checkCatalogStorage(syntheticCatalog, { mediaRoot });
  assert.ok(corruptProblems.some(p => /SHA-256 mismatch/.test(p)), JSON.stringify(corruptProblems));

  // Verify assets.mjs status accurately computes intended, verified published, and unpublished missing bytes & GB
  const partialPub = normalizePublishedIndex({
    collections: [{ id: index.collections[0].id, count: index.collections[0].count }],
  }, 'fixture-partial');
  const miniCat = {
    ...index,
    collections: index.collections.slice(0, 2),
    assets: assets.filter(a => a.id.startsWith(`${index.collections[0].id}/`) || a.id.startsWith(`${index.collections[1].id}/`)),
  };
  miniCat.count = miniCat.assets.length;
  const status = getCatalogStatus(miniCat, partialPub);
  const expectedPubBytes = miniCat.assets
    .filter(a => a.id.startsWith(`${index.collections[0].id}/`))
    .reduce((sum, a) => sum + a.bytes, 0);
  const expectedMissingBytes = miniCat.assets
    .filter(a => a.id.startsWith(`${index.collections[1].id}/`))
    .reduce((sum, a) => sum + a.bytes, 0);
  assert.equal(status.intended.bytes, expectedPubBytes + expectedMissingBytes);
  assert.equal(status.verifiedPublished.bytes, expectedPubBytes);
  assert.equal(status.unpublishedPending.bytes, expectedMissingBytes);
  assert.equal(status.published.missingBytes, expectedMissingBytes);
  assert.equal(status.published.missingGB, Number((expectedMissingBytes / 1e9).toFixed(2)));
});
