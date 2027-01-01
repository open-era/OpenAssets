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
  ASSET_FORMAT_POLICY,
  AssetPolicyError,
  CURATED_ASSET,
  ConcurrencyConflictError,
  IMAGE_FORMATS,
  PIPELINE_VERSION,
  SUPPORTED_FORMATS,
  VISUAL_FORMATS,
  assertFormatPolicy,
  checkCatalog,
  checkCatalogStorage,
  checkGlbBuffer,
  checkPackTaxonomy,
  checkPbrMaterialGroups,
  computePackContentHash,
  keepCurated,
  readCatalog,
  resolveCheckMode,
  splitCatalog,
  validateAssetPolicy,
  writePackFile,
} from './catalog.mjs';
import { classifyPack, enrichCatalog } from './enrich/rules.mjs';
import {
  LIFECYCLE_STATES,
  LifecycleStore,
  createPublicationReceipt,
  writePackReceiptSync,
} from './lib/ingestion-lifecycle.mjs';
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

test('CURATED_ASSET, keepCurated, splitCatalog and enrichCatalog preserve existing preview URLs across glb, hdr, cube and image assets', t => {
  assert.ok(CURATED_ASSET.includes('preview'), 'CURATED_ASSET must include preview');
  const rootDir = mkdtempSync(join(tmpdir(), 'openassets-preview-preserve-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));

  const packId = 'preview-preserve-pack';
  const sampleGlb = assets.find(a => a.format === 'glb' && a.modelFacts);
  assert.ok(sampleGlb, 'need real sample GLB with modelFacts');

  const glbPreview = 'https://openvfx.ai/assets/previews/preview-preserve-pack/hero-mech.webp';
  const hdrPreview = 'https://openvfx.ai/assets/previews/preview-preserve-pack/sunset-dome.webp';
  const cubePreview = 'https://openvfx.ai/assets/previews/preview-preserve-pack/film-grade.webp';
  const pngCustomPreview = 'https://openvfx.ai/assets/previews/preview-preserve-pack/tile-albedo.webp';

  const pack = {
    id: packId,
    slug: 'preview-preserve-pack-slug',
    title: 'Preview Preservation Reference Pack',
    name: 'Preview Preservation Reference Pack',
    genre: 'Sci-fi',
    category: 'textures',
    subcategory: 'pbr',
    type: 'texture',
    description: 'Reference assets verifying preview preservation across re-ingestion and enrichment. Contains 4 files.',
    keywords: ['preview', 'preserve', 'model', 'hdri', 'lut', 'texture', 'reference', 'verified'],
    games: [],
    url: `${index.library}${packId}/`,
    manifest: `${index.library}${packId}/index.json`,
    count: 4,
    licenseIds: ['cc0-1.0'],
    formats: ['glb', 'hdr', 'cube', 'png'],
  };
  const baseAssets = [
    {
      id: `${packId}/hero-mech`,
      genre: 'Sci-fi',
      type: 'model',
      format: 'glb',
      name: 'Hero Mech Model',
      description: 'Low-poly sci-fi walker mech model with baked rigging.',
      tags: ['mech', 'walker', 'scifi', 'model'],
      bytes: 12345,
      sha256: '1'.repeat(64),
      modelFacts: structuredClone(sampleGlb.modelFacts),
      url: `${index.library}files/${packId}/hero-mech.glb`,
      preview: glbPreview,
      page: `${index.library}${packId}/#hero-mech`,
      license: index.licenses['cc0-1.0'].url,
      licenseId: 'cc0-1.0',
      licenseName: index.licenses['cc0-1.0'].name,
    },
    {
      id: `${packId}/sunset-dome`,
      genre: 'Sci-fi',
      type: 'background',
      format: 'hdr',
      name: 'Sunset Dome HDRI',
      description: 'Equirectangular 360-degree HDRI sunset environment map.',
      tags: ['sunset', 'dome', 'hdri', 'lighting'],
      bytes: 23456,
      sha256: '2'.repeat(64),
      width: 2048,
      height: 1024,
      url: `${index.library}files/${packId}/sunset-dome.hdr`,
      preview: hdrPreview,
      page: `${index.library}${packId}/#sunset-dome`,
      license: index.licenses['cc0-1.0'].url,
      licenseId: 'cc0-1.0',
      licenseName: index.licenses['cc0-1.0'].name,
    },
    {
      id: `${packId}/film-grade`,
      genre: 'Sci-fi',
      type: 'texture',
      format: 'cube',
      name: 'Film Grade 3D LUT',
      description: 'Cinematic teal-and-amber color grading .cube 3D LUT.',
      tags: ['film', 'grade', 'lut', 'cinematic'],
      bytes: 3456,
      sha256: '3'.repeat(64),
      url: `${index.library}files/${packId}/film-grade.cube`,
      preview: cubePreview,
      page: `${index.library}${packId}/#film-grade`,
      license: index.licenses['cc0-1.0'].url,
      licenseId: 'cc0-1.0',
      licenseName: index.licenses['cc0-1.0'].name,
    },
    {
      id: `${packId}/tile-albedo`,
      genre: 'Sci-fi',
      type: 'texture',
      format: 'png',
      name: 'Tile Albedo Map',
      description: 'Seamless painted metal floor panel albedo texture.',
      tags: ['tile', 'albedo', 'metal', 'panel'],
      bytes: 4567,
      sha256: '4'.repeat(64),
      width: 512,
      height: 512,
      alpha: false,
      url: `${index.library}files/${packId}/tile-albedo.png`,
      preview: pngCustomPreview,
      page: `${index.library}${packId}/#tile-albedo`,
      license: index.licenses['cc0-1.0'].url,
      licenseId: 'cc0-1.0',
      licenseName: index.licenses['cc0-1.0'].name,
    },
  ];
  const initialCat = { ...index, count: baseAssets.length, collections: [pack], assets: baseAssets };

  // 1) enrichCatalog directly must never strip or overwrite preview or modelFacts
  const enrichedDirect = enrichCatalog([{ pack, assets: baseAssets }]);
  const byIdDirect = new Map(enrichedDirect[0].assets.map(a => [a.id, a]));
  assert.equal(byIdDirect.get(`${packId}/hero-mech`).preview, glbPreview);
  assert.deepEqual(byIdDirect.get(`${packId}/hero-mech`).modelFacts, sampleGlb.modelFacts);
  assert.equal(byIdDirect.get(`${packId}/sunset-dome`).preview, hdrPreview);
  assert.equal(byIdDirect.get(`${packId}/film-grade`).preview, cubePreview);
  assert.equal(byIdDirect.get(`${packId}/tile-albedo`).preview, pngCustomPreview);

  // 2) Write initial pack via splitCatalog
  assert.equal(splitCatalog(initialCat, rootDir).written, 1);

  // 3) Re-ingest raw catalog with preview omitted (undefined) AND modelFacts omitted
  const rawMissingPreviews = {
    ...initialCat,
    assets: baseAssets.map(({ preview: _dropPrev, modelFacts: _dropFacts, ...rest }) => rest),
  };
  splitCatalog(rawMissingPreviews, rootDir);
  const afterMissing = readCatalog(rootDir);
  const byIdMissing = new Map(afterMissing.assets.map(a => [a.id, a]));
  assert.equal(byIdMissing.get(`${packId}/hero-mech`).preview, glbPreview);
  assert.deepEqual(byIdMissing.get(`${packId}/hero-mech`).modelFacts, sampleGlb.modelFacts);
  assert.equal(byIdMissing.get(`${packId}/sunset-dome`).preview, hdrPreview);
  assert.equal(byIdMissing.get(`${packId}/film-grade`).preview, cubePreview);
  assert.equal(byIdMissing.get(`${packId}/tile-albedo`).preview, pngCustomPreview);

  // 4) Re-ingest raw catalog with preview: null — existing preview URLs MUST STILL survive!
  const rawNullPreviews = {
    ...initialCat,
    assets: baseAssets.map(a => ({ ...a, preview: null })),
  };
  splitCatalog(rawNullPreviews, rootDir);
  const afterNull = readCatalog(rootDir);
  const byIdNull = new Map(afterNull.assets.map(a => [a.id, a]));
  assert.equal(byIdNull.get(`${packId}/hero-mech`).preview, glbPreview);
  assert.equal(byIdNull.get(`${packId}/sunset-dome`).preview, hdrPreview);
  assert.equal(byIdNull.get(`${packId}/film-grade`).preview, cubePreview);
  assert.equal(byIdNull.get(`${packId}/tile-albedo`).preview, pngCustomPreview);

  // 5) Direct keepCurated unit check
  const kept = keepCurated(
    pack,
    [{ id: `${packId}/film-grade`, sha256: '3'.repeat(64), preview: null }],
    { pack, assets: [{ id: `${packId}/film-grade`, sha256: '3'.repeat(64), preview: cubePreview }] },
  );
  assert.equal(kept.assets[0].preview, cubePreview);
});

test('ASSET_FORMAT_POLICY fails closed on undeclared formats and forbids preview: null on visual formats', () => {
  // All 11 required formats declared and frozen
  for (const fmt of ['png', 'webp', 'jpg', 'jpeg', 'gif', 'glb', 'hdr', 'cube', 'wav', 'mp3', 'ogg']) {
    const p = assertFormatPolicy(fmt);
    assert.equal(p.format, fmt);
    assert.equal(Object.isFrozen(p), true);
    assert.equal(Object.isFrozen(p.allowedTypes), true);
  }
  assert.equal(Object.isFrozen(ASSET_FORMAT_POLICY), true);

  // Derived sets match policy strictly
  for (const fmt of SUPPORTED_FORMATS) {
    assert.equal(ASSET_FORMAT_POLICY[fmt].catalogSupported, true);
  }
  for (const fmt of IMAGE_FORMATS) {
    assert.equal(ASSET_FORMAT_POLICY[fmt].category, 'image');
  }
  for (const fmt of ['png', 'webp', 'jpg', 'jpeg', 'gif', 'glb', 'hdr', 'cube']) {
    assert.ok(VISUAL_FORMATS.has(fmt));
  }
  for (const fmt of ['wav', 'mp3', 'ogg']) {
    assert.ok(!VISUAL_FORMATS.has(fmt));
    assert.equal(ASSET_FORMAT_POLICY[fmt].requiresPreview, false);
    assert.equal(ASSET_FORMAT_POLICY[fmt].imageSitemapEligible, false);
  }

  // Fail-closed on undeclared formats
  for (const bad of ['fbx', 'avif', 'exr', 'exe', '', null]) {
    assert.throws(
      () => assertFormatPolicy(bad),
      err => err instanceof AssetPolicyError && err.code === 'UNDECLARED_FORMAT',
    );
  }
  assert.throws(
    () => assertFormatPolicy('gif', { requireCatalogSupported: true }),
    err => err instanceof AssetPolicyError && err.code === 'UNSUPPORTED_CATALOG_FORMAT',
  );
  assert.throws(
    () => assertFormatPolicy('jpeg', { requireCatalogSupported: true }),
    err => err instanceof AssetPolicyError && err.code === 'UNSUPPORTED_CATALOG_FORMAT',
  );

  // validateAssetPolicy forbids preview: null on visual formats, disallowed types, and invalid alpha
  const nullPreviewRes = validateAssetPolicy({ id: 'p/a', format: 'cube', type: 'texture', preview: null });
  assert.equal(nullPreviewRes.ok, false);
  assert.match(nullPreviewRes.errors.join('\n'), /preview: null is forbidden/);

  const badTypeRes = validateAssetPolicy({ id: 'p/b', format: 'glb', type: 'sound', modelFacts: {} });
  assert.equal(badTypeRes.ok, false);
  assert.match(badTypeRes.errors.join('\n'), /not allowed for format "glb"/);

  const badAlphaRes = validateAssetPolicy({ id: 'p/c', format: 'jpg', type: 'texture', alpha: true });
  assert.equal(badAlphaRes.ok, false);
  assert.match(badAlphaRes.errors.join('\n'), /does not support alpha/);

  // Audio asset without preview passes even with requirePreviews: true
  const audioOk = validateAssetPolicy({ id: 'p/sfx', format: 'wav', type: 'sound' }, { requirePreviews: true });
  assert.equal(audioOk.ok, true);
});

test('--mode production fails closed without receipts/storage/lifecycle/previews, supports OPENVFX_PRODUCTION_GATE=1 and publicationStatus: pending', async t => {
  const workDir = mkdtempSync(join(tmpdir(), 'openassets-prod-mode-'));
  t.after(() => rmSync(workDir, { recursive: true, force: true }));

  const packId = 'prod-mode-pack';
  const pendingPackId = 'pending-queue-pack';
  const pngBuf = makeTestPng(64, 64);
  const pngHash = sha256Hex(pngBuf);
  const cubeBuf = Buffer.from('TITLE "Prod LUT"\nLUT_3D_SIZE 2\n0 0 0\n1 1 1\n', 'utf8');
  const cubeHash = sha256Hex(cubeBuf);
  const previewSha = 'e'.repeat(64);

  const pack = {
    id: packId,
    slug: 'prod-mode-pack-slug',
    title: 'Production Mode Pack',
    name: 'Production Mode Pack',
    genre: 'Adventure',
    category: 'textures',
    subcategory: 'pbr',
    type: 'texture',
    description: 'Verified production test pack. Contains 1 .cube 3D LUT and 1 PNG reference strip.',
    keywords: ['production', 'verified', 'lut', 'strip', 'texture', 'gate', 'policy', 'check'],
    games: [],
    publicationStatus: 'ready',
    metadataVersion: 2,
    url: `${index.library}${packId}/`,
    manifest: `${index.library}${packId}/index.json`,
    count: 2,
    licenseIds: ['cc0-1.0'],
    formats: ['png', 'cube'],
  };
  const assetPng = {
    id: `${packId}/ref-strip`,
    genre: 'Adventure',
    type: 'texture',
    format: 'png',
    name: 'Production Reference Strip',
    description: 'Reference strip PNG image for production gate verification.',
    tags: ['production', 'reference', 'strip', 'calibration'],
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
  };
  const assetCubeNoPreview = {
    id: `${packId}/cinema-grade`,
    genre: 'Adventure',
    type: 'texture',
    format: 'cube',
    name: 'Production Cinema LUT',
    description: 'Three-dimensional color grading LUT for production gate verification.',
    tags: ['production', 'cinema', 'lut', 'grade'],
    bytes: cubeBuf.length,
    sha256: cubeHash,
    url: `${index.library}files/${packId}/cinema-grade.cube`,
    page: `${index.library}${packId}/#cinema-grade`,
    license: index.licenses['cc0-1.0'].url,
    licenseId: 'cc0-1.0',
    licenseName: index.licenses['cc0-1.0'].name,
  };
  const cat = { ...index, count: 2, collections: [pack], assets: [assetPng, assetCubeNoPreview] };

  // 1) Offline check passes with publicationStatus & metadataVersion, and rejects explicit preview: null
  assert.deepEqual(checkCatalog(cat, { mode: 'offline' }), []);
  const nullPrevErrs = checkCatalog({
    ...cat,
    assets: [assetPng, { ...assetCubeNoPreview, preview: null }],
  }, { mode: 'offline' });
  assert.ok(nullPrevErrs.some(e => /preview: null is forbidden/.test(e)), JSON.stringify(nullPrevErrs));

  // Invalid publicationStatus or metadataVersion rejected even offline
  assert.ok(checkCatalog({ ...cat, collections: [{ ...pack, publicationStatus: 'bogus' }] }).some(e => /Invalid publicationStatus/.test(e)));
  assert.ok(checkCatalog({ ...cat, collections: [{ ...pack, metadataVersion: 0 }] }).some(e => /Invalid metadataVersion/.test(e)));

  // 2) Production mode fails closed when ANY mandatory proof is omitted
  const missingAll = await checkCatalogStorage(cat, { mode: 'production' });
  assert.ok(missingAll.some(e => /--require-receipts is mandatory/.test(e)), JSON.stringify(missingAll));
  assert.ok(missingAll.some(e => /--strict-lifecycle is mandatory/.test(e)), JSON.stringify(missingAll));
  assert.ok(missingAll.some(e => /--media-root.*mandatory/.test(e)), JSON.stringify(missingAll));
  assert.ok(missingAll.some(e => /Missing required preview/.test(e)), JSON.stringify(missingAll));

  // 3) OPENVFX_PRODUCTION_GATE=1 cannot be downgraded to offline
  assert.equal(resolveCheckMode({ mode: 'offline' }, { OPENVFX_PRODUCTION_GATE: '1' }), 'production');
  const envForced = checkCatalog(cat, { mode: 'offline', env: { OPENVFX_PRODUCTION_GATE: '1' } });
  assert.ok(envForced.some(e => /Production gate failed/.test(e)), JSON.stringify(envForced));

  // 4) Wire valid mediaRoot + lifecycle (metadataVersion=2) + receipt WITH verified previewSha256 for .cube
  const mediaRoot = join(workDir, 'media');
  mkdirSync(join(mediaRoot, 'files', packId), { recursive: true });
  writeFileSync(join(mediaRoot, 'files', packId, 'ref-strip.png'), pngBuf);
  writeFileSync(join(mediaRoot, 'files', packId, 'cinema-grade.cube'), cubeBuf);

  const stateDir = join(workDir, 'lifecycle');
  const store = new LifecycleStore(stateDir);
  await store.createPack(packId, { sourceCommit: '1e12d21', metadataVersion: 2 });
  await store.transitionPack(packId, LIFECYCLE_STATES.GENERATED);
  await store.transitionPack(packId, LIFECYCLE_STATES.LOCALLY_VERIFIED, { evidence: { assetCount: 2 } });
  await store.transitionPack(packId, LIFECYCLE_STATES.UPLOADING);
  await store.transitionPack(packId, LIFECYCLE_STATES.DURABLY_STORED, { physicalStorageLocation: `s3://oa/files/${packId}` });

  const packDigest = sha256Hex(Buffer.from(`${pngHash}:${cubeHash}`));
  const receiptNoPreview = createPublicationReceipt({
    packId,
    expectedSha256: packDigest,
    actualSha256: packDigest,
    bytes: pngBuf.length + cubeBuf.length,
    format: 'cube,png',
    metadataVersion: 2,
    pipelineVersion: PIPELINE_VERSION,
    physicalStorageLocation: `s3://oa/files/${packId}`,
    sourceCommit: '1e12d21',
    releaseRevision: 'rev-prod-1',
    state: LIFECYCLE_STATES.STORAGE_VERIFIED,
    assets: [
      { assetId: `${packId}/ref-strip`, sha256: pngHash, bytes: pngBuf.length, format: 'png' },
      { assetId: `${packId}/cinema-grade`, sha256: cubeHash, bytes: cubeBuf.length, format: 'cube' },
    ],
  });
  await store.transitionPack(packId, LIFECYCLE_STATES.STORAGE_VERIFIED, { receipt: receiptNoPreview });

  // Without preview URL or previewSha256 receipt on .cube, production mode still blocks!
  const missingCubePreview = await checkCatalogStorage(cat, {
    mode: 'production',
    mediaRoot,
    requireReceipts: store.receiptsDir,
    strictLifecycle: stateDir,
  });
  assert.ok(missingCubePreview.some(e => /Missing required preview.*cinema-grade/.test(e)), JSON.stringify(missingCubePreview));

  // Recording verified build-side previewSha256 in the receipt satisfies production preview gate!
  const receiptWithPreview = createPublicationReceipt({
    packId,
    expectedSha256: packDigest,
    actualSha256: packDigest,
    bytes: pngBuf.length + cubeBuf.length,
    format: 'cube,png',
    metadataVersion: 2,
    pipelineVersion: PIPELINE_VERSION,
    physicalStorageLocation: `s3://oa/files/${packId}`,
    sourceCommit: '1e12d21',
    releaseRevision: 'rev-prod-2',
    state: LIFECYCLE_STATES.STORAGE_VERIFIED,
    assets: [
      { assetId: `${packId}/ref-strip`, sha256: pngHash, bytes: pngBuf.length, format: 'png', previewSha256: previewSha },
      { assetId: `${packId}/cinema-grade`, sha256: cubeHash, bytes: cubeBuf.length, format: 'cube', previewSha256: previewSha },
    ],
  });
  writePackReceiptSync(store.receiptsDir, receiptWithPreview);

  const prodOk = await checkCatalogStorage(cat, {
    mode: 'production',
    mediaRoot,
    requireReceipts: store.receiptsDir,
    strictLifecycle: stateDir,
  });
  assert.deepEqual(prodOk, []);

  // 5) Pending pack passes offline check, blocks production check by default, and is cleanly skipped with --exclude-pending!
  const pendingPack = {
    ...pack,
    id: pendingPackId,
    slug: 'pending-queue-pack-slug',
    title: 'Pending Queue Pack',
    name: 'Pending Queue Pack',
    publicationStatus: 'pending',
    metadataVersion: 1,
    count: 1,
    formats: ['png'],
    url: `${index.library}${pendingPackId}/`,
    manifest: `${index.library}${pendingPackId}/index.json`,
  };
  const pendingAsset = {
    ...assetPng,
    id: `${pendingPackId}/queued-tile`,
    sha256: '9'.repeat(64),
    url: `${index.library}files/${pendingPackId}/queued-tile.png`,
    preview: `${index.library}files/${pendingPackId}/queued-tile.png`,
    page: `${index.library}${pendingPackId}/#queued-tile`,
  };
  const mixedCat = { ...index, count: 3, collections: [pack, pendingPack], assets: [assetPng, assetCubeNoPreview, pendingAsset] };
  assert.deepEqual(checkCatalog(mixedCat, { mode: 'offline' }), []);
  const prodWithPending = await checkCatalogStorage(mixedCat, {
    mode: 'production',
    mediaRoot,
    requireReceipts: store.receiptsDir,
    strictLifecycle: stateDir,
  });
  assert.ok(prodWithPending.some(e => /publicationStatus "pending"/.test(e)), JSON.stringify(prodWithPending));
  const prodExcludingPending = await checkCatalogStorage(mixedCat, {
    mode: 'production',
    mediaRoot,
    requireReceipts: store.receiptsDir,
    strictLifecycle: stateDir,
    excludePending: true,
  });
  assert.deepEqual(prodExcludingPending, []);

  // 6) CLI check verifies offline notice and fail-closed production exit code
  const checkoutDir = join(workDir, 'checkout');
  splitCatalog(cat, checkoutDir);
  const catalogCli = fileURLToPath(new URL('./catalog.mjs', import.meta.url));
  const cliOffline = spawnSync(process.execPath, [catalogCli, 'check', '--root', checkoutDir], { encoding: 'utf8', windowsHide: true });
  assert.equal(cliOffline.status, 0, cliOffline.stderr);
  assert.match(cliOffline.stdout, /\[offline-check: not proof of production publication readiness\]/);

  const cliProdFail = spawnSync(
    process.execPath,
    [catalogCli, 'check', '--root', checkoutDir, '--mode', 'production'],
    { encoding: 'utf8', windowsHide: true },
  );
  assert.notEqual(cliProdFail.status, 0, 'production CLI without receipts/media/lifecycle must fail closed');
  assert.match(cliProdFail.stderr, /Production gate failed/);

  const cliProdOk = spawnSync(
    process.execPath,
    [
      catalogCli, 'check', '--root', checkoutDir, '--mode', 'production',
      '--media-root', mediaRoot, '--require-receipts', store.receiptsDir, '--strict-lifecycle', stateDir,
    ],
    { encoding: 'utf8', windowsHide: true },
  );
  assert.equal(cliProdOk.status, 0, cliProdOk.stderr || cliProdOk.stdout);
});

test('concurrent pack writes on different packs succeed while stale conflicting writes on the same pack throw ConcurrencyConflictError', async t => {
  const workDir = mkdtempSync(join(tmpdir(), 'openassets-concurrency-'));
  t.after(() => rmSync(workDir, { recursive: true, force: true }));
  const lockDir = join(workDir, 'locks');

  const collections = index.collections.slice(0, 2).map(p => ({ ...p, metadataVersion: 1 }));
  const ids = new Set(collections.map(p => p.id));
  const subAssets = assets.filter(a => ids.has(a.id.split('/')[0]));
  const mini = { ...index, count: subAssets.length, collections, assets: subAssets };
  assert.equal(splitCatalog(mini, workDir, { lockDir }).written, 2);

  const packA = collections[0];
  const packB = collections[1];
  const packAPath = join(workDir, 'catalog', `${packA.id}.json`);
  const packBPath = join(workDir, 'catalog', `${packB.id}.json`);
  const hashA0 = computePackContentHash(readFileSync(packAPath, 'utf8'));
  const hashB0 = computePackContentHash(readFileSync(packBPath, 'utf8'));

  const assetsA = JSON.parse(readFileSync(packAPath, 'utf8')).assets;
  const assetsB = JSON.parse(readFileSync(packBPath, 'utf8')).assets;

  // 1) Concurrent writes to DIFFERENT packs succeed cleanly with zero collision
  const [wA, wB] = await Promise.all([
    Promise.resolve().then(() => writePackFile(workDir, { ...packA, metadataVersion: 2 }, assetsA, { lockDir, expectedPackHash: hashA0 })),
    Promise.resolve().then(() => writePackFile(workDir, { ...packB, metadataVersion: 2 }, assetsB, { lockDir, expectedPackHash: hashB0 })),
  ]);
  assert.equal(wA, 1);
  assert.equal(wB, 1);
  assert.equal(JSON.parse(readFileSync(packAPath, 'utf8')).metadataVersion, 2);
  assert.equal(JSON.parse(readFileSync(packBPath, 'utf8')).metadataVersion, 2);

  // 2) Stale worker attempting to overwrite pack A with old expectedPackHash (hashA0) fails with ConcurrencyConflictError!
  assert.throws(
    () => writePackFile(workDir, { ...packA, metadataVersion: 3 }, assetsA, { lockDir, expectedPackHash: hashA0 }),
    err => err instanceof ConcurrencyConflictError && err.code === 'CONCURRENCY_CONFLICT',
  );
  assert.equal(JSON.parse(readFileSync(packAPath, 'utf8')).metadataVersion, 2);

  // 3) Stale worker attempting to regress pack A metadataVersion (1 < disk 2) via writePackFile or splitCatalog fails!
  assert.throws(
    () => writePackFile(workDir, { ...packA, metadataVersion: 1 }, assetsA, { lockDir }),
    err => err instanceof ConcurrencyConflictError && err.code === 'CONCURRENCY_CONFLICT',
  );
  assert.throws(
    () => splitCatalog(
      { ...mini, collections: [{ ...packA, metadataVersion: 1 }, { ...packB, metadataVersion: 2 }] },
      workDir,
      { lockDir },
    ),
    err => err instanceof ConcurrencyConflictError && err.code === 'CONCURRENCY_CONFLICT',
  );
  assert.throws(
    () => splitCatalog(
      { ...mini, collections: [{ ...packA, metadataVersion: 3 }, { ...packB, metadataVersion: 2 }] },
      workDir,
      { lockDir, expectedPackHashes: { [packA.id]: hashA0 } },
    ),
    err => err instanceof ConcurrencyConflictError && err.code === 'CONCURRENCY_CONFLICT',
  );

  // Disk still holds the newer version 2 cleanly and zero leftover .tmp files exist!
  assert.equal(JSON.parse(readFileSync(packAPath, 'utf8')).metadataVersion, 2);
  const leftovers = readdirSync(join(workDir, 'catalog')).filter(f => f.endsWith('.tmp'));
  assert.deepEqual(leftovers, []);
});
