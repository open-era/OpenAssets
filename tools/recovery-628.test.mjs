// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import http from 'node:http';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  NON_IMAGE_FORMATS,
  availabilityForAsset,
  availabilityForPack,
  checkIndexFreshness,
  findAssets,
  getCatalogStatus,
  getFile,
  loadPublishedIndex,
  validateAssetForFetch,
} from './assets.mjs';
import {
  IMAGE_FORMATS,
  KEYWORDS_GENERATOR_VERSION,
  KEYWORDS_SCHEMA_VERSION,
  SUPPORTED_FORMATS,
  SUPPORTED_FORMAT_RE,
  checkCatalog,
  checkPackMetadata,
  computeCatalogDigest,
  isSupportedFormat,
  readCatalog,
} from './catalog.mjs';
import {
  cleanPackDescription,
  cleanPackTitle,
  enrichPack,
  findMissingSpaceExtension,
  findRepetitiveText,
} from './enrich/rules.mjs';
import { buildKeywordIndex } from './keywords.mjs';

const rootDir = fileURLToPath(new URL('../', import.meta.url));
const cliPath = fileURLToPath(new URL('./assets.mjs', import.meta.url));
const realCatalog = readCatalog();

async function tempDir(t, prefix = 'openassets-rec628-') {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function runCli(args, expected = 0) {
  const res = spawnSync(process.execPath, [cliPath, ...args], {
    cwd: rootDir,
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(res.status, expected, `status=${res.status}\nstdout=${res.stdout}\nstderr=${res.stderr}`);
  const out = expected ? res.stderr : res.stdout;
  return args.includes('--json') ? JSON.parse(out) : out.trim();
}

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

async function startLoopbackServer(t, handler) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const addr = server.address();
  return { server, port: addr.port, baseUrl: `http://127.0.0.1:${addr.port}` };
}

function makeMiniCheckoutCatalog(assets, packOverrides = {}) {
  const library = {
    schemaVersion: 2,
    licenses: realCatalog.licenses,
    library: realCatalog.library,
    deprecatedLibrary: realCatalog.deprecatedLibrary,
    mediaBase: realCatalog.mediaBase,
    catalog: realCatalog.catalog,
    instructions: realCatalog.instructions,
    repository: realCatalog.repository,
    featured: [],
  };
  const taxonomy = realCatalog.taxonomy;
  const packsById = new Map();
  for (const a of assets) {
    const packId = a.id.split('/')[0];
    if (!packsById.has(packId)) {
      packsById.set(packId, {
        id: packId,
        slug: `${packId}-slug`,
        title: `Title for ${packId}`,
        name: `Name for ${packId}`,
        genre: a.genre ?? 'Adventure',
        category: a.category ?? 'textures',
        subcategory: a.subcategory ?? 'pbr',
        type: a.type ?? 'texture',
        description: `Fixture pack description for ${packId}.`,
        keywords: ['fixture', 'test', 'game', 'art', 'pack', 'sample', 'cc0', packId],
        games: [],
        ...(packOverrides[packId] ?? {}),
        assets: [],
      });
    }
    packsById.get(packId).assets.push(a);
  }
  return { library, taxonomy, packs: [...packsById.values()] };
}

async function writeSplitCheckout(dir, { library, taxonomy, packs }) {
  const catalogDir = path.join(dir, 'catalog');
  await mkdir(catalogDir, { recursive: true });
  await writeFile(path.join(catalogDir, '_library.json'), JSON.stringify(library, null, 2) + '\n');
  await writeFile(path.join(catalogDir, '_taxonomy.json'), JSON.stringify(taxonomy, null, 2) + '\n');
  for (const pack of packs) {
    await writeFile(path.join(catalogDir, `${pack.id}.json`), JSON.stringify(pack, null, 2) + '\n');
  }
}

test('all distinct formats across all 3,697 catalog packs are in SUPPORTED_FORMATS and accepted by validators', async () => {
  assert.ok(realCatalog.collections.length >= 3697, `expected >= 3697 packs, got ${realCatalog.collections.length}`);
  const distinctFormats = new Set();
  const sampleByFormat = new Map();
  for (const asset of realCatalog.assets) {
    distinctFormats.add(asset.format);
    if (!sampleByFormat.has(asset.format)) sampleByFormat.set(asset.format, asset);
  }
  for (const pack of realCatalog.collections) {
    for (const fmt of pack.formats) distinctFormats.add(fmt);
  }

  assert.ok(distinctFormats.has('cube'), 'real catalog must include .cube format');
  assert.ok(distinctFormats.has('hdr'), 'real catalog must include .hdr format');
  assert.ok(SUPPORTED_FORMATS.has('ogg'), 'SUPPORTED_FORMATS preserves .ogg compatibility');

  for (const fmt of distinctFormats) {
    assert.ok(SUPPORTED_FORMATS.has(fmt), `format "${fmt}" missing from SUPPORTED_FORMATS`);
    assert.ok(SUPPORTED_FORMAT_RE.test(fmt), `format "${fmt}" rejected by SUPPORTED_FORMAT_RE`);
    assert.equal(isSupportedFormat(fmt), true, `format "${fmt}" rejected by isSupportedFormat`);
    const sample = sampleByFormat.get(fmt);
    assert.ok(sample, `missing sample asset for format "${fmt}"`);
    assert.doesNotThrow(() => validateAssetForFetch(sample), `validateAssetForFetch rejected real ${fmt} asset ${sample.id}`);
  }

  // Verify the specific baseline .cube asset from Section 4.3 passes validation and metadata lookups.
  const cubeId = 'h3-lut-cinematic-film-grades/lut3d-h3-cin-autumn-rust-melancholy';
  const cubeAsset = realCatalog.assets.find((a) => a.id === cubeId);
  assert.ok(cubeAsset, `missing baseline cube asset ${cubeId}`);
  assert.equal(cubeAsset.format, 'cube');
  assert.doesNotThrow(() => validateAssetForFetch(cubeAsset));

  // Verify NON_IMAGE_FORMATS covers cube and hdr (no spurious PNG image-generation hint).
  for (const nonImg of ['cube', 'hdr', 'glb', 'mp3', 'wav', 'ogg']) {
    assert.ok(NON_IMAGE_FORMATS.has(nonImg), `expected ${nonImg} in NON_IMAGE_FORMATS`);
  }
  for (const img of IMAGE_FORMATS) {
    assert.ok(!NON_IMAGE_FORMATS.has(img), `did not expect ${img} in NON_IMAGE_FORMATS`);
  }
  const weakCube = await findAssets('zzqwxk-unmatched-token-999', { format: 'cube' });
  assert.equal(weakCube.weak, true);
  assert.equal(weakCube.hint, undefined);
  const weakHdr = await findAssets('zzqwxk-unmatched-token-999', { format: 'hdr' });
  assert.equal(weakHdr.weak, true);
  assert.equal(weakHdr.hint, undefined);

  // Positive lookup of the baseline .cube asset works via CLI show and find --format cube.
  const shownCube = runCli(['show', cubeId, '--json']);
  assert.equal(shownCube.id, cubeId);
  assert.equal(shownCube.format, 'cube');
  const foundCube = runCli(['find', 'autumn rust', '--format', 'cube', '--limit', '5', '--json']);
  assert.ok(foundCube.matches.some((m) => m.id === cubeId), `expected ${cubeId} in cube find results`);

  // checkCatalog must reject unsupported formats on both asset and pack records.
  const badAsset = { ...cubeAsset, format: 'exe', url: `${realCatalog.library}files/${cubeAsset.id}.exe` };
  const assetProblems = checkCatalog({ ...realCatalog, assets: [badAsset] }).filter((p) => !p.startsWith('Empty pack'));
  assert.ok(assetProblems.some((p) => /Unsupported format exe/.test(p)), JSON.stringify(assetProblems));

  const badPack = { ...realCatalog.collections[0], formats: ['png', 'html'] };
  const packProblems = checkCatalog({ ...realCatalog, collections: [badPack], assets: [] });
  assert.ok(packProblems.some((p) => /Unsupported format\(s\) \[html\]/.test(p)), JSON.stringify(packProblems));
});

test('.cube fixture downloads via local loopback HTTP server with full integrity, redirect, origin, extension and non-overwrite checks', async (t) => {
  const cubePayload = Buffer.from([
    '# Synthetic CC0 3D LUT fixture',
    'TITLE "Autumn Rust Melancholy Fixture"',
    'LUT_3D_SIZE 2',
    '0.000000 0.000000 0.000000',
    '1.000000 0.000000 0.000000',
    '0.000000 1.000000 0.000000',
    '1.000000 1.000000 0.000000',
    '0.000000 0.000000 1.000000',
    '1.000000 0.000000 1.000000',
    '0.000000 1.000000 1.000000',
    '1.000000 1.000000 1.000000',
    '',
  ].join('\n'), 'utf8');
  const cubeHash = sha256(cubePayload);

  let mode = 'ok';
  let hits = 0;
  const { baseUrl } = await startLoopbackServer(t, (req, res) => {
    hits++;
    if (mode === 'ok') {
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
      res.end(cubePayload);
      return;
    }
    if (mode === 'redirect-allowed') {
      if (req.url.startsWith('/legacy/')) {
        res.writeHead(301, {
          location: 'https://openvfx.ai/assets/files/h3-lut-cinematic-film-grades/lut3d-h3-cin-autumn-rust-melancholy.cube',
        });
        res.end();
        return;
      }
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
      res.end(cubePayload);
      return;
    }
    if (mode === 'redirect-evil') {
      res.writeHead(302, { location: 'https://evil.example/assets/files/h3-lut-cinematic-film-grades/evil.cube' });
      res.end();
      return;
    }
    if (mode === 'redirect-downgrade') {
      res.writeHead(302, {
        location: 'http://openvfx.ai/assets/files/h3-lut-cinematic-film-grades/lut3d-h3-cin-autumn-rust-melancholy.cube',
      });
      res.end();
      return;
    }
    if (mode === 'redirect-loop') {
      res.writeHead(302, {
        location: 'https://openvfx.ai/assets/files/h3-lut-cinematic-film-grades/lut3d-h3-cin-autumn-rust-melancholy.cube',
      });
      res.end();
      return;
    }
    if (mode === 'sha-mismatch') {
      const corrupted = Buffer.from(cubePayload);
      corrupted[corrupted.length - 2] = corrupted[corrupted.length - 2] === 0x30 ? 0x31 : 0x30;
      assert.equal(corrupted.length, cubePayload.length);
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
      res.end(corrupted);
      return;
    }
    if (mode === 'truncated') {
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
      res.end(cubePayload.subarray(0, cubePayload.length - 12));
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });

  // Route ONLY allowed production origins to the local loopback server; block all real network calls.
  const origFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const parsed = new URL(String(url));
    if (parsed.origin === 'https://openvfx.ai') {
      return origFetch(`${baseUrl}${parsed.pathname}${parsed.search}`, init);
    }
    if (parsed.origin === 'https://openassets.antgames.ai') {
      return origFetch(`${baseUrl}/legacy${parsed.pathname}${parsed.search}`, init);
    }
    throw new Error(`Blocked external network access in offline test: ${url}`);
  });

  const cubeAsset = {
    id: 'h3-lut-cinematic-film-grades/lut3d-h3-cin-autumn-rust-melancholy',
    format: 'cube',
    url: 'https://openvfx.ai/assets/files/h3-lut-cinematic-film-grades/lut3d-h3-cin-autumn-rust-melancholy.cube',
    bytes: cubePayload.length,
    sha256: cubeHash,
    licenseId: 'cc0-1.0',
    license: realCatalog.licenses['cc0-1.0'].url,
  };

  const outDir = await tempDir(t, 'openassets-cube-out-');

  // 1) Valid .cube download via loopback server
  const downloaded = await getFile(cubeAsset, outDir, realCatalog);
  assert.equal(downloaded.status, 'downloaded');
  assert.equal(downloaded.bytes, cubePayload.length);
  assert.equal(downloaded.sha256, cubeHash);
  assert.equal(path.basename(downloaded.path), 'h3-lut-cinematic-film-grades--lut3d-h3-cin-autumn-rust-melancholy.cube');
  assert.deepEqual(await readFile(downloaded.path), cubePayload);
  assert.equal(hits, 1);

  // 2) Existing matching file is verified without re-downloading
  const reused = await getFile(cubeAsset, outDir, realCatalog);
  assert.equal(reused.status, 'verified');
  assert.equal(hits, 1);

  // 3) Existing file with different bytes triggers non-overwrite protection
  await writeFile(downloaded.path, 'local edits that must never be overwritten');
  await assert.rejects(getFile(cubeAsset, outDir, realCatalog), /Refusing to overwrite/);
  assert.equal(await readFile(downloaded.path, 'utf8'), 'local edits that must never be overwritten');
  assert.equal(hits, 1);

  // 4) Safe redirect from legacy origin to openvfx.ai succeeds
  await rm(downloaded.path);
  mode = 'redirect-allowed';
  const legacyCube = {
    ...cubeAsset,
    url: 'https://openassets.antgames.ai/files/h3-lut-cinematic-film-grades/lut3d-h3-cin-autumn-rust-melancholy.cube',
  };
  const redirected = await getFile(legacyCube, outDir, realCatalog);
  assert.equal(redirected.status, 'downloaded');
  assert.deepEqual(await readFile(redirected.path), cubePayload);

  // 5) SHA-256 mismatch fails and writes nothing
  await rm(redirected.path);
  mode = 'sha-mismatch';
  await assert.rejects(getFile(cubeAsset, outDir, realCatalog), /Checksum failed/);
  assert.deepEqual(await readdir(outDir), []);

  // 6) Truncated file fails and writes nothing
  mode = 'truncated';
  await assert.rejects(getFile(cubeAsset, outDir, realCatalog), /Checksum failed/);
  assert.deepEqual(await readdir(outDir), []);

  // 7) Redirect to disallowed origin fails and writes nothing
  mode = 'redirect-evil';
  await assert.rejects(getFile(cubeAsset, outDir, realCatalog), /Refusing redirect to disallowed origin https:\/\/evil\.example/);
  assert.deepEqual(await readdir(outDir), []);

  // 8) Redirect HTTP downgrade fails and writes nothing
  mode = 'redirect-downgrade';
  await assert.rejects(getFile(cubeAsset, outDir, realCatalog), /Refusing redirect to disallowed origin http:\/\/openvfx\.ai/);
  assert.deepEqual(await readdir(outDir), []);

  // 9) Excessive redirect hops fail
  mode = 'redirect-loop';
  await assert.rejects(getFile(cubeAsset, outDir, realCatalog), /exceeded maximum redirects/);
  assert.deepEqual(await readdir(outDir), []);

  // 10) Disallowed extensions, bad IDs, non-HTTPS, disallowed origins, unexpected paths fail before network
  const hitsBeforeInvalid = hits;
  for (const badExt of ['exe', 'html', 'js', 'svg', 'zip', 'CUBE', '']) {
    await assert.rejects(
      getFile({ ...cubeAsset, format: badExt, url: `https://openvfx.ai/assets/files/${cubeAsset.id}.${badExt}` }, outDir, realCatalog),
      /Invalid asset address: unsupported format/
    );
  }
  for (const badId of ['../escape/file', 'pack/bad.name', 'Pack/Upper', 'no-slash']) {
    await assert.rejects(
      getFile({ ...cubeAsset, id: badId, url: `https://openvfx.ai/assets/files/${badId}.cube` }, outDir, realCatalog),
      /Invalid asset address: bad id/
    );
  }
  for (const badUrl of [
    `http://openvfx.ai/assets/files/${cubeAsset.id}.cube`,
    `https://evil.example/assets/files/${cubeAsset.id}.cube`,
    `https://openvfx.ai.evil.example/assets/files/${cubeAsset.id}.cube`,
  ]) {
    await assert.rejects(
      getFile({ ...cubeAsset, url: badUrl }, outDir, realCatalog),
      /Invalid asset address: disallowed origin/
    );
  }
  for (const badPath of [
    `https://openvfx.ai/assets/files/${cubeAsset.id}.cube?download=1`,
    `https://openvfx.ai/files/${cubeAsset.id}.cube`,
    `https://openassets.antgames.ai/assets/files/${cubeAsset.id}.cube`,
  ]) {
    await assert.rejects(
      getFile({ ...cubeAsset, url: badPath }, outDir, realCatalog),
      /Invalid asset address: unexpected path/
    );
  }
  assert.equal(hits, hitsBeforeInvalid, 'invalid addresses must be rejected before any HTTP fetch');
});

test('standalone tools/assets.mjs copy without tools/catalog.mjs still supports .cube and preserves checks', async (t) => {
  const dir = await tempDir(t, 'openassets-standalone-cube-');
  const entry = path.join(dir, 'tools', 'assets.mjs');
  await mkdir(path.dirname(entry), { recursive: true });
  await copyFile(cliPath, entry);
  const payload = 'TITLE "Standalone Cube"\nLUT_3D_SIZE 2\n';
  const cubeAsset = {
    id: 'h3-lut-cinematic-film-grades/standalone-cube',
    name: 'Standalone Cube',
    format: 'cube',
    url: 'https://openvfx.ai/assets/files/h3-lut-cinematic-film-grades/standalone-cube.cube',
    licenseId: 'cc0-1.0',
    license: realCatalog.licenses['cc0-1.0'].url,
    bytes: Buffer.byteLength(payload),
    sha256: sha256(payload),
  };
  await writeFile(
    path.join(dir, 'catalog.json'),
    JSON.stringify({ ...realCatalog, collections: [], count: 1, assets: [cubeAsset] })
  );
  const mod = await import(pathToFileURL(entry));
  assert.deepEqual([...mod.SUPPORTED_FORMATS].sort(), [...SUPPORTED_FORMATS].sort());
  t.mock.method(console, 'log', () => {});
  t.mock.method(globalThis, 'fetch', async () => new Response(payload));
  const out = path.join(dir, 'out');
  await mod.main(['fetch', cubeAsset.id, '--out', out, '--json']);
  assert.equal(await readFile(path.join(out, 'h3-lut-cinematic-film-grades--standalone-cube.cube'), 'utf8'), payload);
});

test('computeCatalogDigest is deterministic across ordering and sensitive to every metadata and version field', () => {
  const basePackA = {
    id: 'alpha-pack',
    slug: 'alpha-slug',
    title: 'Alpha Title',
    name: 'Alpha Name',
    description: 'Alpha pack description.',
    category: 'textures',
    subcategory: 'pbr',
    style: 'realistic',
    genre: 'Adventure',
    type: 'texture',
    formats: ['cube', 'png'],
    keywords: ['alpha', 'grade', 'film', 'cinema', 'lut', 'color', 'tone', 'curve'],
    attribution: 'CC0 Author',
    count: 1,
  };
  const basePackB = {
    id: 'beta-pack',
    slug: 'beta-slug',
    title: 'Beta Title',
    name: 'Beta Name',
    description: 'Beta pack description.',
    category: 'icons',
    subcategory: 'items',
    style: 'pixel',
    genre: 'Fantasy',
    type: 'icon',
    formats: ['png'],
    keywords: ['beta', 'icon', 'item', 'pixel', 'loot', 'fantasy', 'rpg', 'gem'],
    count: 1,
  };
  const assetA = {
    id: 'alpha-pack/grade-one',
    pack: 'alpha-pack',
    name: 'Grade One',
    title: 'Grade One Title',
    description: 'Warm cinema grade.',
    tags: ['warm', 'cinema', 'grade', 'lut'],
    category: 'textures',
    subcategory: 'pbr',
    style: 'realistic',
    slug: 'grade-one',
    genre: 'Adventure',
    type: 'texture',
    format: 'cube',
    bytes: 512,
    sha256: 'a'.repeat(64),
    url: 'https://openvfx.ai/assets/files/alpha-pack/grade-one.cube',
    preview: null,
    license: 'https://creativecommons.org/publicdomain/zero/1.0/',
    attribution: 'Ant Games',
  };
  const assetB = {
    id: 'beta-pack/ruby-gem',
    pack: 'beta-pack',
    name: 'Ruby Gem',
    description: 'Sparkling crimson gem.',
    tags: ['ruby', 'gem', 'red', 'loot'],
    category: 'icons',
    subcategory: 'items',
    style: 'pixel',
    genre: 'Fantasy',
    type: 'icon',
    format: 'png',
    bytes: 256,
    sha256: 'b'.repeat(64),
    url: 'https://openvfx.ai/assets/files/beta-pack/ruby-gem.png',
    preview: 'https://openvfx.ai/assets/files/beta-pack/ruby-gem.png',
    license: 'https://creativecommons.org/publicdomain/zero/1.0/',
  };
  const base = {
    schemaVersion: 2,
    count: 2,
    collections: [basePackA, basePackB],
    assets: [assetA, assetB],
  };

  const baseline = computeCatalogDigest(base);
  assert.match(baseline, /^[a-f0-9]{64}$/);

  // Reordering collections, assets, pack formats, and object key order must yield the exact same digest.
  const reorderedAssetA = Object.fromEntries(Object.entries(assetA).reverse());
  const reorderedPackA = Object.fromEntries(Object.entries({ ...basePackA, formats: ['png', 'cube'] }).reverse());
  const reordered = {
    schemaVersion: 2,
    count: 2,
    collections: [basePackB, reorderedPackA],
    assets: [assetB, reorderedAssetA],
  };
  assert.equal(computeCatalogDigest(reordered), baseline);

  // Version changes must change the digest.
  assert.notEqual(computeCatalogDigest({ ...base, schemaVersion: 3 }), baseline);
  assert.notEqual(computeCatalogDigest(base, { schemaVersion: KEYWORDS_SCHEMA_VERSION + 1 }), baseline);
  assert.notEqual(computeCatalogDigest(base, { generatorVersion: KEYWORDS_GENERATOR_VERSION + 1 }), baseline);

  // Every required asset metadata field mutation must change the digest while keeping count equal.
  const assetMutations = [
    ['id', 'alpha-pack/grade-two'],
    ['pack', 'other-pack'],
    ['name', 'Grade One Revised'],
    ['title', 'Grade One Revised Title'],
    ['description', 'Cool cinema grade.'],
    ['tags', ['cool', 'cinema', 'grade', 'lut']],
    ['category', 'ui'],
    ['subcategory', 'hud'],
    ['style', 'retro'],
    ['slug', 'grade-one-alt'],
    ['genre', 'Sci-fi'],
    ['type', 'sprite'],
    ['format', 'hdr'],
    ['bytes', 513],
    ['sha256', 'c'.repeat(64)],
    ['url', 'https://openassets.antgames.ai/files/alpha-pack/grade-one.cube'],
    ['preview', 'https://openvfx.ai/assets/files/alpha-pack/grade-one.png'],
    ['license', 'https://creativecommons.org/publicdomain/zero/1.0/legalcode'],
    ['attribution', 'Different Attribution'],
  ];
  for (const [field, value] of assetMutations) {
    const mutated = {
      ...base,
      assets: [{ ...assetA, [field]: value }, assetB],
    };
    assert.notEqual(
      computeCatalogDigest(mutated),
      baseline,
      `mutating asset.${field} failed to change catalogDigest`
    );
  }

  // Every required pack metadata field mutation must change the digest while keeping count equal.
  const packMutations = [
    ['id', 'gamma-pack'],
    ['slug', 'alpha-slug-v2'],
    ['title', 'Alpha Title v2'],
    ['name', 'Alpha Name v2'],
    ['description', 'Changed pack description.'],
    ['category', 'backgrounds'],
    ['subcategory', 'nature'],
    ['style', 'cartoon'],
    ['genre', 'Horror'],
    ['type', 'background'],
    ['keywords', ['alpha', 'grade', 'film', 'cinema', 'lut', 'color', 'tone', 'edited']],
    ['attribution', 'Other CC0 Author'],
  ];
  for (const [field, value] of packMutations) {
    const mutated = {
      ...base,
      collections: [{ ...basePackA, [field]: value }, basePackB],
    };
    assert.notEqual(
      computeCatalogDigest(mutated),
      baseline,
      `mutating pack.${field} failed to change catalogDigest`
    );
  }
});

test('equal-count ID swap invalidates registry/k/v1/manifest.json: --indexed fails and default find falls back to fresh catalog', async (t) => {
  const dir = await tempDir(t, 'openassets-swap-');
  const asset1 = {
    id: 'alpha-pack/cobalt-lantern',
    format: 'png',
    name: 'Cobalt Lantern',
    description: 'Glowing cobalt lantern sprite for dungeon corridors.',
    tags: ['cobalt', 'lantern', 'lamp', 'dungeon'],
    style: 'pixel',
    bytes: 1024,
    sha256: '1'.repeat(64),
    width: 512,
    height: 512,
    alpha: true,
  };
  const asset2 = {
    id: 'beta-pack/silver-shield',
    format: 'png',
    name: 'Silver Shield',
    description: 'Polished silver kite shield for fantasy knights.',
    tags: ['silver', 'shield', 'armor', 'knight'],
    style: 'pixel',
    bytes: 2048,
    sha256: '2'.repeat(64),
    width: 512,
    height: 512,
    alpha: true,
  };
  const swappedAsset1 = {
    id: 'alpha-pack/crimson-compass',
    format: 'png',
    name: 'Crimson Compass',
    description: 'Ornate crimson brass compass for sea navigation.',
    tags: ['crimson', 'compass', 'brass', 'navigation'],
    style: 'pixel',
    bytes: 1024,
    sha256: '3'.repeat(64),
    width: 512,
    height: 512,
    alpha: true,
  };

  await writeSplitCheckout(dir, makeMiniCheckoutCatalog([asset1, asset2]));
  const built = await buildKeywordIndex({ root: dir });
  const manifestPath = path.join(dir, 'registry', 'k', 'v1', 'manifest.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));

  assert.equal(manifest.count, 2);
  assert.equal(manifest.schemaVersion, KEYWORDS_SCHEMA_VERSION);
  assert.equal(manifest.generatorVersion, KEYWORDS_GENERATOR_VERSION);
  assert.equal(manifest.catalogDigest, built.catalogDigest);
  assert.match(manifest.catalogDigest, /^[a-f0-9]{64}$/);

  // Before swap: --indexed succeeds and finds cobalt-lantern.
  const before = runCli(['find', 'cobalt lantern', '--root', dir, '--indexed', '--json']);
  assert.equal(before.indexed, true);
  assert.equal(before.staleIndex, undefined);
  assert.equal(before.matches[0].id, 'alpha-pack/cobalt-lantern');

  // Perform equal-count ID swap (count stays 2, pack count stays 2) without rebuilding registry/k/v1/.
  await writeSplitCheckout(dir, makeMiniCheckoutCatalog([swappedAsset1, asset2]));
  const swappedCatalog = readCatalog(dir);
  assert.equal(swappedCatalog.count, manifest.count, 'swap must keep asset count identical');
  assert.notEqual(computeCatalogDigest(swappedCatalog), manifest.catalogDigest);

  // --indexed MUST fail explicitly naming catalogDigest mismatch.
  const indexedFail = runCli(['find', 'crimson compass', '--root', dir, '--indexed', '--json'], 1);
  assert.match(indexedFail.error, /Stale keyword index/);
  assert.match(indexedFail.error, /catalogDigest mismatch/);

  // Default find (without --indexed) MUST safely fall back to the fresh catalog and return the swapped ID!
  const fallbackJson = runCli(['find', 'crimson compass', '--root', dir, '--json']);
  assert.equal(fallbackJson.indexed, false);
  assert.match(fallbackJson.staleIndex, /catalogDigest mismatch/);
  assert.equal(fallbackJson.matches[0].id, 'alpha-pack/crimson-compass');

  // Human-readable output also succeeds, reports stale notice, and shows the swapped ID.
  const fallbackText = runCli(['find', 'crimson compass', '--root', dir]);
  assert.match(fallbackText, /local keyword index is stale/i);
  assert.match(fallbackText, /alpha-pack\/crimson-compass/);

  // Rebuilding the index restores fresh --indexed behavior for the swapped ID.
  const rebuilt = await buildKeywordIndex({ root: dir });
  assert.notEqual(rebuilt.catalogDigest, built.catalogDigest);
  const afterRebuild = runCli(['find', 'crimson compass', '--root', dir, '--indexed', '--json']);
  assert.equal(afterRebuild.indexed, true);
  assert.equal(afterRebuild.staleIndex, undefined);
  assert.equal(afterRebuild.matches[0].id, 'alpha-pack/crimson-compass');
});

test('metadata-only update and legacy/version-mismatched manifests invalidate stale equal-count index', async (t) => {
  const dir = await tempDir(t, 'openassets-meta-');
  const asset1 = {
    id: 'alpha-pack/amber-crystal',
    format: 'png',
    name: 'Amber Crystal',
    description: 'Warm amber crystal shard for cavern pickups.',
    tags: ['amber', 'crystal', 'shard', 'pickup'],
    style: 'pixel',
    bytes: 1200,
    sha256: '4'.repeat(64),
    width: 512,
    height: 512,
    alpha: true,
  };
  const asset2 = {
    id: 'beta-pack/iron-helmet',
    format: 'png',
    name: 'Iron Helmet',
    description: 'Riveted iron knight helmet.',
    tags: ['iron', 'helmet', 'armor', 'knight'],
    style: 'pixel',
    bytes: 1400,
    sha256: '5'.repeat(64),
    width: 512,
    height: 512,
    alpha: true,
  };

  await writeSplitCheckout(dir, makeMiniCheckoutCatalog([asset1, asset2]));
  const initialBuild = await buildKeywordIndex({ root: dir });
  const manifestPath = path.join(dir, 'registry', 'k', 'v1', 'manifest.json');

  // 1) Metadata-only update: identical pack IDs, asset IDs, counts, bytes, sha256; changed title/description/tags.
  const updatedAsset1 = {
    ...asset1,
    description: 'Radiant zephyrite arcane shard glowing with emerald runes.',
    tags: ['zephyrite', 'arcane', 'crystal', 'rune'],
  };
  await writeSplitCheckout(
    dir,
    makeMiniCheckoutCatalog([updatedAsset1, asset2], {
      'alpha-pack': { title: 'Updated Zephyrite Relics Title' },
    })
  );
  const updatedCatalog = readCatalog(dir);
  assert.equal(updatedCatalog.count, initialBuild.count);
  assert.deepEqual(
    updatedCatalog.assets.map((a) => a.id).sort(),
    ['alpha-pack/amber-crystal', 'beta-pack/iron-helmet']
  );
  const updatedDigest = computeCatalogDigest(updatedCatalog);
  assert.notEqual(updatedDigest, initialBuild.catalogDigest);

  // --indexed rejects stale metadata-only update
  const metaFail = runCli(['find', 'zephyrite', '--root', dir, '--indexed', '--json'], 1);
  assert.match(metaFail.error, /catalogDigest mismatch/);

  // Default find falls back to fresh catalog and matches the newly added metadata token "zephyrite"
  const metaFallback = runCli(['find', 'zephyrite', '--root', dir, '--json']);
  assert.equal(metaFallback.indexed, false);
  assert.match(metaFallback.staleIndex, /catalogDigest mismatch/);
  assert.equal(metaFallback.matches[0].id, 'alpha-pack/amber-crystal');

  // 2) Rebuild so digest matches again, then test missing catalogDigest (legacy manifest with equal count)
  const freshBuild = await buildKeywordIndex({ root: dir });
  const freshManifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  assert.equal(checkIndexFreshness(freshManifest, updatedCatalog).fresh, true);

  const legacyManifest = { ...freshManifest };
  delete legacyManifest.catalogDigest;
  delete legacyManifest.schemaVersion;
  delete legacyManifest.generatorVersion;
  await writeFile(manifestPath, JSON.stringify(legacyManifest, null, 2) + '\n');

  const legacyFail = runCli(['find', 'zephyrite', '--root', dir, '--indexed', '--json'], 1);
  assert.match(legacyFail.error, /catalogDigest missing/);
  const legacyFallback = runCli(['find', 'zephyrite', '--root', dir, '--json']);
  assert.equal(legacyFallback.indexed, false);
  assert.match(legacyFallback.staleIndex, /catalogDigest missing/);
  assert.equal(legacyFallback.matches[0].id, 'alpha-pack/amber-crystal');

  // 3) Schema version or generator version mismatch (even when count & catalogDigest match)
  await writeFile(
    manifestPath,
    JSON.stringify({ ...freshManifest, schemaVersion: KEYWORDS_SCHEMA_VERSION + 1 }, null, 2) + '\n'
  );
  const schemaFail = runCli(['find', 'zephyrite', '--root', dir, '--indexed', '--json'], 1);
  assert.match(schemaFail.error, /schemaVersion mismatch/);
  assert.equal(runCli(['find', 'zephyrite', '--root', dir, '--json']).indexed, false);

  await writeFile(
    manifestPath,
    JSON.stringify({ ...freshManifest, generatorVersion: KEYWORDS_GENERATOR_VERSION + 1 }, null, 2) + '\n'
  );
  const genFail = runCli(['find', 'zephyrite', '--root', dir, '--indexed', '--json'], 1);
  assert.match(genFail.error, /generatorVersion mismatch/);
  assert.equal(runCli(['find', 'zephyrite', '--root', dir, '--json']).indexed, false);

  // Restore clean fresh manifest and verify --indexed passes again
  await writeFile(manifestPath, JSON.stringify(freshManifest, null, 2) + '\n');
  const restored = runCli(['find', 'zephyrite', '--root', dir, '--indexed', '--json']);
  assert.equal(restored.indexed, true);
  assert.equal(restored.matches[0].id, 'alpha-pack/amber-crystal');
  assert.equal(freshBuild.manifest.catalogDigest, updatedDigest);
});

test('checkCatalog and checkPackMetadata reject repetitive titles, missing-space typos, LUT/HDR texture mislabelling and missing/duplicate core fields', () => {
  const lutPack = realCatalog.collections.find((p) => p.id === 'h3-lut-cinematic-film-grades');
  assert.ok(lutPack, 'baseline LUT pack must exist');
  const lutAssets = realCatalog.assets.filter((a) => a.id.startsWith(`${lutPack.id}/`));
  const hdrPack = realCatalog.collections.find((p) => p.id === 'hr4-hdr-ibl-alpine-arctic-solar');
  assert.ok(hdrPack, 'baseline HDR pack must exist');
  const hdrAssets = realCatalog.assets.filter((a) => a.id.startsWith(`${hdrPack.id}/`));

  const checkOne = (pack, packAssets) =>
    checkCatalog({ ...realCatalog, collections: [pack], assets: packAssets });

  // Clean baseline packs pass with 0 problems
  assert.deepEqual(checkOne(lutPack, lutAssets), []);
  assert.deepEqual(checkOne(hdrPack, hdrAssets), []);

  // 1) Repetitive / stuttering titles
  for (const badTitle of [
    'Cinematic Film Print & Theatrical Color-Grading color grades',
    'Combat Action Sound Effects sound effects',
    'Sci-Fi Orbital LUTs LUTs',
    'Stone Wall Textures textures',
    'Downhill Mountain-Bike Bike Parks & Trails',
    'Retro Arcade SFX sound effects',
  ]) {
    const errs = checkOne({ ...lutPack, title: badTitle }, lutAssets);
    assert.ok(
      errs.some((e) => /Repetitive\/stuttering title/.test(e)),
      `expected repetitive title rejection for "${badTitle}", got ${JSON.stringify(errs)}`
    );
  }

  // 2) Repetitive / stuttering descriptions & broken HDR artifacts
  for (const badDesc of [
    'Studio-grade .cube 3D color-grading color grades for cinema. Contains 16 .cube 3D LUTs and 16 PNG reference strips, mostly 1089×33.',
    'Sixteen 33×33×33 3D LUT 3D color-grading LUTs for sci-fi. Contains 16 .cube 3D LUTs and 16 PNG reference strips, mostly 1089×33.',
    'Mastered stereo stereo cinema LUT suite. Contains 16 .cube 3D LUTs and 16 PNG reference strips, mostly 1089×33.',
    'True scene-referred (.high-dynamic-range) -degree lighting probes. Contains 16 .cube 3D LUTs and 16 PNG reference strips, mostly 1089×33.',
  ]) {
    const errs = checkOne({ ...lutPack, description: badDesc }, lutAssets);
    assert.ok(
      errs.some((e) => /Repetitive\/stuttering description/.test(e)),
      `expected repetitive description rejection for "${badDesc}", got ${JSON.stringify(errs)}`
    );
  }

  // 3) Missing-space extension typos in title, pack description, and asset description
  for (const badText of [
    'Studio-grade.cube 3D color-grading LUTs',
    'Sixteen 33x33x33.cube 3D LUTs',
    'Lossless preview.png reference strips',
    'Low-poly mesh.glb models',
    'Mastered effect.wav audio clips',
    'Looping score.mp3 soundtrack',
    '360 Radiance.HDR Float32 Skyboxes',
  ]) {
    const titleErrs = checkOne({ ...lutPack, title: badText }, lutAssets);
    assert.ok(
      titleErrs.some((e) => /Missing-space extension typo in title/.test(e)),
      `expected missing-space title rejection for "${badText}", got ${JSON.stringify(titleErrs)}`
    );
    const descErrs = checkOne({ ...lutPack, description: `${badText}. Contains 16 .cube 3D LUTs and 16 PNG reference strips.` }, lutAssets);
    assert.ok(
      descErrs.some((e) => /Missing-space extension typo in description/.test(e)),
      `expected missing-space description rejection for "${badText}", got ${JSON.stringify(descErrs)}`
    );
  }
  const badAssetExt = { ...lutAssets[0], description: 'Autumn grade from Studio-grade.cube collection.' };
  const assetExtErrs = checkOne(lutPack, [badAssetExt, ...lutAssets.slice(1)]);
  assert.ok(
    assetExtErrs.some((e) => /Missing-space extension typo in/.test(e)),
    `expected asset extension typo rejection, got ${JSON.stringify(assetExtErrs)}`
  );
  // Legitimate underscored filename suffixes (_mask16.png) and properly spaced extensions (.cube, (.hdr)) must pass
  assert.equal(findMissingSpaceExtension('Height stamps (_mask16.png) and Studio-grade .cube LUTs (.hdr)'), null);

  // 4) Format-terminology mislabelling (.cube LUT pack as CUBE/PNG textures; .hdr IBL pack as plain textures)
  const cubeMislabelled = checkOne(
    { ...lutPack, description: 'Studio-grade .cube 3D LUTs for cinema. Contains 32 CUBE/PNG textures, mostly 1089×33.' },
    lutAssets
  );
  assert.ok(
    cubeMislabelled.some((e) => /Format-terminology mismatch for \.cube LUT pack/.test(e)),
    `expected .cube texture mislabelling rejection, got ${JSON.stringify(cubeMislabelled)}`
  );
  const hdrMislabelled = checkOne(
    { ...hdrPack, description: 'Alpine lighting domes. Contains 24 HDR/PNG textures, mostly 4096×2048.' },
    hdrAssets
  );
  assert.ok(
    hdrMislabelled.some((e) => /Format-terminology mismatch for \.hdr IBL pack/.test(e)),
    `expected .hdr texture mislabelling rejection, got ${JSON.stringify(hdrMislabelled)}`
  );

  // 5) Required pack fields: non-empty title, slug, license, unique ID, unique slug, keyword cap
  assert.ok(checkOne({ ...lutPack, title: '   ' }, lutAssets).some((e) => /Missing title/.test(e)));
  assert.ok(checkOne({ ...lutPack, slug: '' }, lutAssets).some((e) => /Missing slug/.test(e)));
  assert.ok(checkOne({ ...lutPack, licenseIds: [] }, lutAssets).some((e) => /Missing or unknown license/.test(e)));
  assert.ok(
    checkOne({ ...lutPack, keywords: Array.from({ length: 21 }, (_, i) => `kw${i}word`) }, lutAssets)
      .some((e) => /Too many keywords/.test(e))
  );
  const dupPackId = checkCatalog({ ...realCatalog, collections: [lutPack, { ...lutPack, slug: 'other-slug' }], assets: lutAssets });
  assert.ok(dupPackId.some((e) => /Duplicate pack id/.test(e)), JSON.stringify(dupPackId));

  // 6) Shared enricher rules cleanly fix fresh synthetic LUT/HDR/keyword defects and stay idempotent
  const syntheticLutPack = {
    id: 'fresh-synth-cinema-luts',
    name: 'Fresh Drama Color-Grading color grades',
    title: 'Fresh Drama Color-Grading color grades',
    genre: 'Adventure',
    type: 'texture',
    description: 'Cinema-grade.cube 3D color-grading color grades for cutscenes. Contains 2 CUBE/PNG textures, mostly 1089×33.',
    keywords: Array.from({ length: 22 }, (_, i) => `gradeword${i}`),
  };
  const syntheticLutAssets = [
    {
      id: 'fresh-synth-cinema-luts/amber-drama',
      format: 'cube',
      name: 'Amber Drama LUT',
      description: 'Warm amber look from fresh drama color-grading color grades.',
      tags: ['amber', 'drama', 'cinema', 'lut'],
      bytes: 2048,
      sha256: 'a'.repeat(64),
    },
    {
      id: 'fresh-synth-cinema-luts/amber-drama-strip',
      format: 'png',
      name: 'Amber Drama LUT Strip',
      description: 'Reference strip for amber drama tone curve.',
      tags: ['amber', 'drama', 'strip', 'lut'],
      bytes: 4096,
      sha256: 'b'.repeat(64),
      width: 1089,
      height: 33,
    },
  ];
  const enrichedLut = enrichPack(syntheticLutPack, syntheticLutAssets, { used: new Map() });
  assert.equal(enrichedLut.pack.title, 'Fresh Drama Color-Grading LUTs');
  assert.equal(enrichedLut.pack.keywords.length, 20);
  assert.match(enrichedLut.pack.description, /Cinema-grade \.cube 3D color-grading LUTs/);
  assert.match(enrichedLut.pack.description, /Contains 1 \.cube 3D LUT and 1 PNG reference strip, mostly 1089×33\./);
  assert.doesNotMatch(enrichedLut.pack.description, /CUBE\/PNG textures/i);
  assert.doesNotMatch(enrichedLut.assets[0].description, /color-grading color grades/i);
  assert.deepEqual(checkPackMetadata({ ...enrichedLut.pack, formats: ['cube', 'png'] }, enrichedLut.assets), []);
  // Idempotent on second run
  assert.deepEqual(enrichPack(enrichedLut.pack, enrichedLut.assets, { used: new Map() }), enrichedLut);

  // Fresh synthetic HDR pack cleaning
  assert.equal(
    cleanPackTitle('Alpine Summit & Snow Ridge environment lighting Probes'),
    'Alpine Summit & Snow Ridge Environment Lighting Probes'
  );
  assert.equal(
    cleanPackDescription('True scene-referred (.high-dynamic-range) -degree alpine domes.'),
    'True scene-referred (.hdr) 360-degree alpine domes.'
  );
});

test('zero packs across all 3,697 real catalog/*.json files have repetitive titles, missing-space typos, or .cube/.hdr texture mislabelling', () => {
  assert.ok(realCatalog.collections.length >= 3697, `expected >= 3697 packs, got ${realCatalog.collections.length}`);
  assert.deepEqual(checkCatalog(realCatalog), []);

  let cubePackCount = 0;
  let hdrPackCount = 0;
  for (const pack of realCatalog.collections) {
    assert.equal(findRepetitiveText(pack.title, { isTitle: true }), null, `repetitive title in ${pack.id}: ${pack.title}`);
    assert.equal(findRepetitiveText(pack.description, { isTitle: false }), null, `repetitive description in ${pack.id}: ${pack.description}`);
    assert.equal(findMissingSpaceExtension(pack.title), null, `missing-space extension in title of ${pack.id}: ${pack.title}`);
    assert.equal(findMissingSpaceExtension(pack.description), null, `missing-space extension in description of ${pack.id}: ${pack.description}`);
    if (pack.formats.includes('cube')) {
      cubePackCount++;
      assert.doesNotMatch(pack.description, /\bCUBE(?:\/PNG)?\s+textures?\b/i, pack.id);
      assert.match(pack.description, /\.cube 3D LUTs?/i, pack.id);
    }
    if (pack.formats.includes('hdr')) {
      hdrPackCount++;
      assert.doesNotMatch(pack.description, /\bHDR(?:\/PNG)?\s+textures?\b/i, pack.id);
      assert.match(pack.description, /\.hdr IBL environment maps?/i, pack.id);
    }
  }
  assert.ok(cubePackCount >= 41, `expected >= 41 .cube LUT packs, got ${cubePackCount}`);
  assert.ok(hdrPackCount >= 53, `expected >= 53 .hdr IBL packs, got ${hdrPackCount}`);

  // Verify previously broken baseline LUT pack is clean
  const filmPack = realCatalog.collections.find((p) => p.id === 'h3-lut-cinematic-film-grades');
  assert.equal(filmPack.title, 'Cinematic Film Print & Theatrical Color-Grading LUTs');
  assert.match(filmPack.description, /^Studio-grade \.cube 3D color-grading LUTs /);
  assert.match(filmPack.description, /Contains 16 \.cube 3D LUTs and 16 PNG reference strips, mostly 1089×33\.$/);
});

test('assets.mjs distinguishes offline source catalog availability vs published availability from partial index fixtures', async (t) => {
  const dir = await tempDir(t, 'openassets-pub-');
  const pubAsset = {
    id: 'published-pack/golden-lantern',
    format: 'png',
    name: 'Golden Lantern',
    description: 'Warm golden lantern sprite verified in published index.',
    tags: ['golden', 'lantern', 'lamp', 'published'],
    style: 'pixel',
    bytes: 1024,
    sha256: '6'.repeat(64),
    width: 512,
    height: 512,
    alpha: true,
  };
  const unpubAsset = {
    id: 'unpublished-pack/cobalt-lantern',
    format: 'cube',
    name: 'Cobalt Lantern LUT',
    description: 'Source-only lantern color grade not yet uploaded to published index.',
    tags: ['cobalt', 'lantern', 'lut', 'grade'],
    style: 'realistic',
    bytes: 2048,
    sha256: '7'.repeat(64),
  };

  await writeSplitCheckout(dir, makeMiniCheckoutCatalog([pubAsset, unpubAsset]));

  // Partial published index fixture listing ONLY published-pack (unpublished-pack is source-only)
  const publishedFixture = {
    schemaVersion: 2,
    count: 1,
    collections: [{ id: 'published-pack', count: 1 }],
  };
  const fixturePath = path.join(dir, 'published-index.json');
  await writeFile(fixturePath, JSON.stringify(publishedFixture, null, 2) + '\n');

  // 1) Offline status (no --published-index) clearly labels source catalog (offline)
  const offlineStatusJson = runCli(['status', '--root', dir, '--json']);
  assert.equal(offlineStatusJson.scope, 'source catalog (offline)');
  assert.equal(offlineStatusJson.source.packs, 2);
  assert.equal(offlineStatusJson.source.assets, 2);
  assert.equal(offlineStatusJson.published, null);

  const offlineStatusText = runCli(['status', '--root', dir]);
  assert.match(offlineStatusText, /source catalog \(offline\)/i);
  assert.match(offlineStatusText, /not verified offline/i);

  // 2) Status with partial published index fixture reports exact published vs unpublished parity
  const pubStatusJson = runCli(['status', '--root', dir, '--published-index', fixturePath, '--json']);
  assert.equal(pubStatusJson.scope, 'source vs published');
  assert.equal(pubStatusJson.source.packs, 2);
  assert.equal(pubStatusJson.source.assets, 2);
  assert.equal(pubStatusJson.published.verifiedPublishedPacks, 1);
  assert.equal(pubStatusJson.published.unpublishedSourcePacks, 1);
  assert.equal(pubStatusJson.published.verifiedPublishedAssets, 1);
  assert.equal(pubStatusJson.published.unpublishedSourceAssets, 1);
  assert.deepEqual(pubStatusJson.published.unpublishedPackIds, ['unpublished-pack']);

  const pubStatusText = runCli(['status', '--root', dir, '--published-index', fixturePath]);
  assert.match(pubStatusText, /Verified published from source: 1 packs, 1 assets/);
  assert.match(pubStatusText, /Source-only \(unpublished\): 1 packs, 1 assets/);
  assert.match(pubStatusText, /unpublished-pack/);

  // 3) Offline find clearly labels source catalog (offline); --published-index distinguishes published vs unpublished
  const offlineFindJson = runCli(['find', 'lantern', '--root', dir, '--json']);
  assert.equal(offlineFindJson.catalogScope, 'source catalog (offline)');
  const offlineFindText = runCli(['find', 'lantern', '--root', dir]);
  assert.match(offlineFindText, /\[source catalog \(offline\)\]/);

  const pubFindJson = runCli(['find', 'lantern', '--root', dir, '--published-index', fixturePath, '--json']);
  assert.equal(pubFindJson.catalogScope, 'source vs published');
  const pubMatch = pubFindJson.matches.find((m) => m.id === pubAsset.id);
  const unpubMatch = pubFindJson.matches.find((m) => m.id === unpubAsset.id);
  assert.equal(pubMatch.availability.published, true);
  assert.equal(pubMatch.availability.status, 'published');
  assert.equal(unpubMatch.availability.published, false);
  assert.equal(unpubMatch.availability.status, 'source-only (unpublished)');

  const pubFindText = runCli(['find', 'lantern', '--root', dir, '--published-index', fixturePath]);
  assert.match(pubFindText, /\[published\]/);
  assert.match(pubFindText, /\[source-only \(unpublished\)\]/);
  assert.match(pubFindText, /source-only \(not in published index/);

  // 4) show and packs with --published-index clearly report published vs unpublished availability
  const shownPub = runCli(['show', pubAsset.id, '--root', dir, '--published-index', fixturePath, '--json']);
  assert.equal(shownPub.availability.published, true);
  assert.equal(shownPub.availability.status, 'published');

  const shownUnpub = runCli(['show', unpubAsset.id, '--root', dir, '--published-index', fixturePath, '--json']);
  assert.equal(shownUnpub.availability.published, false);
  assert.equal(shownUnpub.availability.status, 'source-only (unpublished)');

  const shownOfflinePretty = JSON.parse(runCli(['show', unpubAsset.id, '--root', dir]));
  assert.equal(shownOfflinePretty.availability.scope, 'source catalog (offline)');
  assert.equal(shownOfflinePretty.availability.published, null);

  const packsPub = runCli(['packs', '--root', dir, '--published-index', fixturePath, '--json']);
  assert.equal(packsPub.find((p) => p.id === 'published-pack').availability.published, true);
  assert.equal(packsPub.find((p) => p.id === 'unpublished-pack').availability.published, false);

  // 5) --published-index also works over local loopback HTTP (100% network-free) and rejects disallowed origins
  const { baseUrl } = await startLoopbackServer(t, (req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(publishedFixture));
  });
  const loadedHttp = await loadPublishedIndex(`${baseUrl}/index.json`);
  const miniCat = readCatalog(dir);
  const statusFromHttp = getCatalogStatus(miniCat, loadedHttp);
  assert.equal(statusFromHttp.published.verifiedPublishedPacks, 1);
  assert.equal(statusFromHttp.published.unpublishedSourcePacks, 1);
  assert.equal(availabilityForPack(miniCat.collections.find((p) => p.id === 'published-pack'), loadedHttp).published, true);
  assert.equal(availabilityForAsset(miniCat.assets.find((a) => a.id === unpubAsset.id), loadedHttp).published, false);
  await assert.rejects(loadPublishedIndex('https://evil.example/index.json'), /disallowed origin/);

  // 6) README.md honestly distinguishes source catalog records from live published inventory
  const readmeText = await readFile(path.join(rootDir, 'README.md'), 'utf8');
  assert.match(readmeText, /Source catalog vs\. live published inventory/i);
  assert.match(readmeText, /catalog\/\*\.json/);
  assert.match(readmeText, /--published-index/);
});
