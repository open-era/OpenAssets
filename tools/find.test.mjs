// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_BUCKETS,
  DEFAULT_PAGE_SIZE,
  FIND_FORMAT,
  SYNONYMS,
  WEAK_P,
  bucketOf,
  buildIndex,
  findIndexed,
  packAssetRow,
  parseQuery,
  rank,
  unpackAssetRow,
} from '../core/find.mjs';
import { buildKeywordIndex } from './keywords.mjs';
import { findAssets } from './assets.mjs';
import {
  KEYWORDS_GENERATOR_VERSION,
  KEYWORDS_SCHEMA_VERSION,
  computeCatalogDigest,
  readCatalog,
} from './catalog.mjs';

const rootDir = fileURLToPath(new URL('../', import.meta.url));
const cliPath = fileURLToPath(new URL('./assets.mjs', import.meta.url));
const catalog = readCatalog();

async function tempDir(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'openassets-find-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function runCli(args, expected = 0) {
  const res = spawnSync(process.execPath, [cliPath, ...args], {
    cwd: rootDir,
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(res.status, expected, res.stderr || res.stdout);
  const out = expected ? res.stderr : res.stdout;
  return args.includes('--json') ? JSON.parse(out) : out.trim();
}

test('FNV-1a bucketOf matches the shared k/v1 wire specification', () => {
  assert.equal(FIND_FORMAT, 1);
  assert.equal(WEAK_P, 0.5);
  const referenceFnv1a = (s, buckets = 32) => {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0) % buckets;
  };
  for (const token of ['fox', 'potion', 'turret', 'sci-fi', '=casual-models/fox', '金币', 'music']) {
    assert.equal(bucketOf(token, 32), referenceFnv1a(token, 32), token);
    assert.ok(bucketOf(token, 32) >= 0 && bucketOf(token, 32) < 32);
  }
  assert.equal(bucketOf('fox'), bucketOf('fox', DEFAULT_BUCKETS));
});

test('parseQuery extracts inferred filters and subject tokens across scripts', () => {
  const q1 = parseQuery('fox 3d model');
  assert.equal(q1.filters.type, 'model');
  assert.deepEqual(q1.tokens, ['fox']);

  const q2 = parseQuery('transparent sci-fi turret sprite');
  assert.equal(q2.filters.genre, 'sci-fi');
  assert.equal(q2.filters.type, 'sprite');
  assert.equal(q2.filters.transparent, true);
  assert.deepEqual(q2.tokens, ['turret']);

  const q3 = parseQuery('looping fantasy music');
  assert.equal(q3.filters.genre, 'fantasy');
  assert.equal(q3.filters.type, 'music');
  assert.equal(q3.filters.loop, true);
  assert.deepEqual(q3.tokens, []);

  const q4 = parseQuery('pixel red fire castle');
  assert.equal(q4.filters.style, 'pixel');
  assert.equal(q4.filters.color, 'red');
  assert.equal(q4.filters.element, 'fire');
  assert.deepEqual(q4.tokens, ['castle']);

  const q5 = parseQuery('animated glb fox');
  assert.equal(q5.filters.animated, true);
  assert.equal(q5.filters.format, 'glb');
  assert.equal(q5.filters.type, 'model');
  assert.deepEqual(q5.tokens, ['fox']);

  // Unspaced Chinese compound segmentation
  const zh = parseQuery('红色药水');
  assert.equal(zh.filters.color, 'red');
  assert.deepEqual(zh.tokens, ['potion']);
});

test('rank boosts exact ID and name matches, weights fields properly, and calibrates p/q/weak', () => {
  const exactId = rank(catalog.assets, 'casual-models/fox');
  assert.equal(exactId.matches[0].id, 'casual-models/fox');
  assert.equal(exactId.matches[0].p, 1);
  assert.equal(exactId.weak, false);
  assert.ok(exactId.matches[0].why.includes('exact id'));

  const redPotion = rank(catalog.assets, 'red potion');
  assert.ok(/potion/i.test(redPotion.matches[0].asset.name), redPotion.matches[0].id);
  assert.ok(redPotion.matches[0].why.includes('color:red'), redPotion.matches[0].id);
  assert.ok(redPotion.matches.some((m) => m.id === 'fantasy-icons/ruby-potion'));
  assert.equal(redPotion.weak, false);
  assert.ok(redPotion.bestP >= WEAK_P && redPotion.bestP <= 1);
  assert.ok(redPotion.matches[0].q > 0 && redPotion.matches[0].q <= 1);
  assert.equal(
    redPotion.matches[0].score,
    Math.round(redPotion.matches[0].p * redPotion.matches[0].q * 10000) / 10000
  );

  // Field weight ordering: name (10) > tag (8) > description (3)
  const synthetic = [
    {
      id: 'test-icons/desc-only',
      name: 'Plain object',
      genre: 'Casual',
      type: 'icon',
      format: 'png',
      bytes: 1000,
      url: 'https://example.test/a.png',
      tags: ['icon', 'item', 'basic', 'test'],
      description: 'Contains a hidden crystal inside.',
      width: 512,
      height: 512,
      sha256: 'a'.repeat(64),
    },
    {
      id: 'test-icons/tag-only',
      name: 'Shiny shard',
      genre: 'Casual',
      type: 'icon',
      format: 'png',
      bytes: 1000,
      url: 'https://example.test/b.png',
      tags: ['icon', 'crystal', 'magic', 'test'],
      description: 'A glowing shard.',
      width: 512,
      height: 512,
      sha256: 'b'.repeat(64),
    },
    {
      id: 'test-icons/crystal-name',
      name: 'Crystal gem',
      genre: 'Casual',
      type: 'icon',
      format: 'png',
      bytes: 1000,
      url: 'https://example.test/c.png',
      tags: ['icon', 'magic', 'item', 'test'],
      description: 'A bright stone.',
      width: 512,
      height: 512,
      sha256: 'c'.repeat(64),
    },
  ];
  const ordered = rank(synthetic, 'crystal');
  assert.deepEqual(
    ordered.matches.map((m) => m.id),
    ['test-icons/crystal-name', 'test-icons/tag-only', 'test-icons/desc-only']
  );
  assert.ok(ordered.matches[0].p > ordered.matches[1].p);
  assert.ok(ordered.matches[1].p > ordered.matches[2].p);

  // Synonym 0.7x scoring: "jewel" -> "gem"/"crystal" scores lower p than direct "crystal"
  const directSyn = rank(synthetic, 'crystal', { limit: 1 });
  const expandedSyn = rank(synthetic, 'jewel', { limit: 1 });
  assert.equal(expandedSyn.matches[0].id, 'test-icons/crystal-name');
  assert.ok(expandedSyn.bestP < directSyn.bestP);
  assert.equal(expandedSyn.weak, false);
  assert.ok(expandedSyn.matches[0].why.some((w) => w.includes('syn:')));
});

test('multilingual queries work across all 10 languages in SYNONYMS', () => {
  // Ensure core brief terms exist in SYNONYMS
  for (const term of ['爆炸', '金币', '药水', '剑', '狐狸', '像素', '音效', '音乐', '背景', '图标', '模型']) {
    assert.ok(Object.hasOwn(SYNONYMS, term), `Missing SYNONYMS entry for ${term}`);
  }

  const cases = [
    ['zh', '金币', (m) => m.id.includes('coin')],
    ['zh', '狐狸', (m) => m.id === 'casual-models/fox'],
    ['zh', '药水', (m) => /potion|tonic|elixir/i.test(`${m.id} ${m.asset.name}`)],
    ['zh', '科幻炮塔', (m) => m.asset.genre === 'Sci-fi' && /turret/i.test(`${m.id} ${m.asset.name}`)],
    ['es', 'zorro modelo', (m) => m.id === 'casual-models/fox'],
    ['es', 'poción roja', (m) => /potion|tonic|elixir/i.test(`${m.id} ${m.asset.name}`)],
    ['ja', 'キツネ', (m) => m.id === 'casual-models/fox'],
    ['ja', 'ポーション', (m) => /potion|tonic|elixir/i.test(`${m.id} ${m.asset.name}`)],
    ['ko', '여우', (m) => m.id === 'casual-models/fox'],
    ['ko', '포션', (m) => /potion|tonic|elixir/i.test(`${m.id} ${m.asset.name}`)],
    ['pt', 'raposa', (m) => m.id === 'casual-models/fox'],
    ['fr', 'renard', (m) => m.id === 'casual-models/fox'],
    ['de', 'Fuchs', (m) => m.id === 'casual-models/fox'],
    ['ru', 'лиса', (m) => m.id === 'casual-models/fox'],
    ['ar', 'ثعلب', (m) => m.id === 'casual-models/fox'],
  ];

  for (const [lang, query, check] of cases) {
    const res = rank(catalog.assets, query, { limit: 5 });
    assert.ok(res.matches.length > 0, `${lang} query "${query}" returned 0 matches`);
    assert.equal(res.weak, false, `${lang} query "${query}" unexpectedly weak (p=${res.bestP})`);
    assert.ok(check(res.matches[0]), `${lang} query "${query}" top hit was ${res.matches[0].id}`);
  }
});

test('weak-match detection flags missing concepts and unmatched art styles', () => {
  const noVoxel = catalog.assets.filter((a) => !/\bvoxel\b/i.test(`${a.id} ${a.name} ${a.description} ${a.tags.join(' ')}`));
  const voxelCastle = rank(noVoxel, 'voxel castle');
  assert.equal(voxelCastle.weak, true);
  assert.ok(voxelCastle.bestP < WEAK_P);
  assert.ok(voxelCastle.matches.length > 0);
  assert.ok(voxelCastle.matches.some((m) => /castle/i.test(`${m.id} ${m.asset.name}`)));
  assert.ok(voxelCastle.matches[0].why.some((w) => w.includes('style-miss:voxel')));

  const storybookOnly = catalog.assets.filter((a) => a.id === 'casual-sprites/storybook-castle');
  const pixelCastle = rank(storybookOnly, 'pixel castle');
  assert.equal(pixelCastle.weak, true);
  assert.equal(pixelCastle.matches[0].id, 'casual-sprites/storybook-castle');
  assert.ok(pixelCastle.matches[0].why.some((w) => w.includes('style-miss:pixel')));

  const noExplosion = catalog.assets.filter((a) => !/explosion|blast/i.test(`${a.id} ${a.name} ${a.description} ${a.tags.join(' ')}`));
  const explosion = rank(noExplosion, '爆炸');
  assert.equal(explosion.weak, true);
  assert.equal(explosion.matches.length, 0);
  assert.equal(explosion.bestP, 0);

  const nonsense = rank(catalog.assets, 'quantum toaster spaceship');
  assert.equal(nonsense.weak, true);
});

test('buildIndex wire format and findIndexed parity with rank()', async () => {
  const built = buildIndex(catalog.assets, { buckets: DEFAULT_BUCKETS, pageSize: DEFAULT_PAGE_SIZE });
  assert.equal(built.format, FIND_FORMAT);
  assert.equal(built.count, catalog.assets.length);
  assert.equal(built.buckets, 32);
  assert.equal(built.pageSize, 100);
  assert.equal(built.pages.length, Math.ceil(catalog.assets.length / 100));

  // Verify 19-element compact row round-trip
  const sample = catalog.assets[0];
  const packed = packAssetRow(sample);
  assert.equal(packed.length, 19);
  const unpacked = unpackAssetRow(packed);
  assert.equal(unpacked.id, sample.id);
  assert.equal(unpacked.sha256, sample.sha256);
  assert.equal(unpacked.bytes, sample.bytes);

  // Build an in-memory store matching the k/v1/ layout and track fetched files
  const filesT = {};
  const filesA = {};
  const blobs = new Map();
  for (let b = 0; b < built.buckets; b++) {
    if (Object.keys(built.bucketMaps[b]).length === 0) continue;
    const rel = `t/${b}.deadbeef.json`;
    filesT[String(b)] = rel;
    blobs.set(rel, built.bucketMaps[b]);
  }
  for (let p = 0; p < built.pages.length; p++) {
    const rel = `a/${p}.cafebabe.json`;
    filesA[String(p)] = rel;
    blobs.set(rel, built.pages[p]);
  }
  const manifest = {
    format: FIND_FORMAT,
    revision: 'testrev000001',
    count: built.count,
    buckets: built.buckets,
    pageSize: built.pageSize,
    files: { t: filesT, a: filesA },
  };
  blobs.set('manifest.json', manifest);

  const fetched = [];
  const store = {
    async get(rel) {
      fetched.push(rel);
      return blobs.get(rel);
    },
  };

  for (const query of ['red potion', 'fox 3d model', 'sci-fi turret', 'fantasy music', 'pixel castle', '金币']) {
    fetched.length = 0;
    const idxRes = await findIndexed(query, store, { limit: 5 });
    const memRes = rank(catalog.assets, query, { limit: 5 });
    assert.deepEqual(
      idxRes.matches.map((m) => [m.id, m.p]),
      memRes.matches.map((m) => [m.id, m.p]),
      `Parity mismatch for "${query}"`
    );
    assert.equal(idxRes.weak, memRes.weak, `Weak mismatch for "${query}"`);
    // Verify split index read only a small subset of the 32 buckets
    const tReads = fetched.filter((f) => f.startsWith('t/'));
    assert.ok(tReads.length < 10, `Too many bucket reads (${tReads.length}) for "${query}"`);
  }
});

test('buildKeywordIndex generates deterministic k/v1/ files and supports keywords/synonyms.json', async (t) => {
  const dir = await tempDir(t);
  const miniAssets = catalog.assets.slice(0, 12);
  await writeFile(path.join(dir, 'catalog.json'), JSON.stringify({ count: miniAssets.length, assets: miniAssets }));
  await mkdir(path.join(dir, 'keywords'), { recursive: true });
  await writeFile(
    path.join(dir, 'keywords', 'synonyms.json'),
    JSON.stringify({ 'custom-alias-token': ['planet'] })
  );

  const outDir = path.join(dir, 'registry', 'k', 'v1');
  const first = await buildKeywordIndex({ root: dir, outDir });
  assert.equal(first.format, FIND_FORMAT);
  assert.equal(first.count, miniAssets.length);
  assert.ok(first.written > 0);
  assert.ok(existsSync(path.join(outDir, 'manifest.json')));

  // Second run with identical inputs is 100% deterministic and writes 0 files
  const second = await buildKeywordIndex({ root: dir, outDir });
  assert.equal(second.revision, first.revision);
  assert.equal(second.written, 0);
  assert.equal(second.removed, 0);

  // Verify custom synonym from keywords/synonyms.json is queryable via findIndexed
  const store = {
    async get(rel) {
      return JSON.parse(await readFile(path.join(outDir, rel), 'utf8'));
    },
  };
  const customHit = await findIndexed('custom-alias-token', store);
  assert.ok(customHit.matches.length > 0);
  assert.equal(customHit.matches[0].id, 'sci-fi-backgrounds/ringed-planet');
});

test('the built registry/k/v1/ index is valid and CLI find / find --each work end-to-end', async () => {
  await buildKeywordIndex({ root: rootDir });
  const manifestPath = path.join(rootDir, 'registry', 'k', 'v1', 'manifest.json');
  assert.ok(existsSync(manifestPath), 'registry/k/v1/manifest.json must be built');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  assert.equal(manifest.format, 1);
  assert.equal(manifest.version, 1);
  assert.equal(manifest.schemaVersion, KEYWORDS_SCHEMA_VERSION);
  assert.equal(manifest.generatorVersion, KEYWORDS_GENERATOR_VERSION);
  assert.equal(manifest.catalogDigest, computeCatalogDigest(catalog));
  assert.equal(manifest.count, catalog.count);
  assert.equal(manifest.buckets, 32);
  assert.equal(manifest.pageSize, 100);
  assert.equal(Object.keys(manifest.files.t).length, 32);
  assert.equal(Object.keys(manifest.files.a).length, Math.ceil(catalog.count / 100));

  // Single find --json (auto-uses registry/k/v1/)
  const potion = runCli(['find', 'red potion', '--indexed', '--json']);
  assert.equal(potion.indexed, true);
  assert.equal(potion.weak, false);
  assert.ok(/potion/i.test(potion.matches[0].name), potion.matches[0].id);
  assert.ok(potion.matches[0].why.includes('color:red'), potion.matches[0].id);
  assert.ok(potion.matches.some((m) => m.id === 'fantasy-icons/ruby-potion'));
  assert.equal(potion.hint, undefined);

  const fox = runCli(['find', 'fox 3d model', '--json']);
  assert.equal(fox.weak, false);
  assert.equal(fox.matches[0].id, 'casual-models/fox');
  assert.ok(fox.matches.every((m) => m.type === 'model'));

  // Batch --each --json
  const batch = runCli(['find', '--each', 'sci-fi turret', 'fantasy music', 'quantum toaster spaceship', '--limit', '3', '--json']);
  assert.equal(batch.indexed, true);
  assert.equal(batch.results.length, 3);

  assert.equal(batch.results[0].weak, false);
  assert.ok(batch.results[0].matches[0].genre === 'Sci-fi');
  assert.equal(batch.results[1].weak, false);
  assert.ok(batch.results[1].matches.every((m) => m.genre === 'Fantasy' && m.type === 'music'));

  // Weak image query includes generate-image.mjs hint
  assert.equal(batch.results[2].weak, true);
  assert.ok(batch.results[2].hint?.command.includes('generate-image.mjs'));
  assert.ok(batch.results[2].hint?.command.includes('quantum toaster spaceship'));

  // Weak audio query does NOT emit image-generation hint
  const weakAudio = runCli(['find', 'quantum toaster sound', '--json']);
  assert.equal(weakAudio.weak, true);
  assert.equal(weakAudio.hint, undefined);

  // Explicit CLI filter flags work on find
  const filtered = runCli(['find', 'fox', '--type', 'sprite', '--transparent', '--json']);
  assert.ok(filtered.matches.length > 0);
  assert.ok(filtered.matches.every((m) => m.type === 'sprite' && m.alpha === true));

  // Human-readable output includes hint for weak image query
  const textOut = runCli(['find', 'quantum toaster spaceship', '--limit', '1']);
  assert.ok(textOut.includes('WEAK'));
  assert.ok(textOut.includes('generate-image.mjs'));

  // Programmatic export findAssets works
  const prog = await findAssets('金币', { limit: 2 });
  assert.equal(prog.weak, false);
  assert.ok(prog.matches[0].id.includes('coin'));
});

test('assets.mjs getFile follows safe redirects between openassets.antgames.ai and openvfx.ai and blocks others', async (t) => {
  const { createHash } = await import('node:crypto');
  const { copyFile } = await import('node:fs/promises');
  const { pathToFileURL } = await import('node:url');

  const dir = await tempDir(t);
  const entry = path.join(dir, 'tools', 'assets.mjs');
  await mkdir(path.dirname(entry), { recursive: true });
  await copyFile(cliPath, entry);

  const payload = 'redirected-star-bytes';
  const sha256 = createHash('sha256').update(payload).digest('hex');
  const { assets: _, ...index } = catalog;
  const assets = [
    {
      id: 'casual-icons/star',
      name: 'Star',
      format: 'png',
      url: 'https://openassets.antgames.ai/files/casual-icons/star.png',
      licenseId: 'cc0-1.0',
      license: index.licenses['cc0-1.0'].url,
      bytes: payload.length,
      sha256,
    },
    {
      id: 'fantasy-icons/star',
      name: 'Star',
      format: 'png',
      url: 'https://openvfx.ai/assets/files/fantasy-icons/star.png',
      licenseId: 'cc0-1.0',
      license: index.licenses['cc0-1.0'].url,
      bytes: payload.length,
      sha256,
    },
  ];
  await writeFile(path.join(dir, 'catalog.json'), JSON.stringify({ ...index, count: assets.length, assets }));

  const { main } = await import(pathToFileURL(entry));
  t.mock.method(console, 'log', () => {});
  const out = path.join(dir, 'downloads');

  // 1) Safe 301 redirect from openassets.antgames.ai -> openvfx.ai succeeds
  const fetchMock = t.mock.method(globalThis, 'fetch', async (url) => {
    if (url === 'https://openassets.antgames.ai/files/casual-icons/star.png') {
      return new Response(null, {
        status: 301,
        headers: { location: 'https://openvfx.ai/assets/files/casual-icons/star.png' },
      });
    }
    return new Response(payload);
  });
  await main(['fetch', 'casual-icons/star', 'fantasy-icons/star', '--out', out, '--json']);
  assert.equal(await readFile(path.join(out, 'casual-icons--star.png'), 'utf8'), payload);
  assert.equal(await readFile(path.join(out, 'fantasy-icons--star.png'), 'utf8'), payload);

  // 2) Redirect to disallowed external origin is rejected
  await rm(path.join(out, 'casual-icons--star.png'));
  fetchMock.mock.mockImplementation(async () =>
    new Response(null, { status: 302, headers: { location: 'https://evil.example/payload.png' } })
  );
  await assert.rejects(
    main(['fetch', 'casual-icons/star', '--out', out, '--json']),
    /disallowed origin/
  );
});
