// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { search } from './assets.mjs';
import { readCatalog } from './catalog.mjs';

const cli = fileURLToPath(new URL('./assets.mjs', import.meta.url));
const { assets: _, ...index } = readCatalog();

async function workspace(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'openassets-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function run(args, cwd, expected = 0) {
  const result = spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, expected, result.stderr || result.stdout);
  const output = expected ? result.stderr : result.stdout;
  return args.includes('--json') ? JSON.parse(output) : output.trim();
}

test('model search respects file budgets and geometry constraints', () => {
  const results = search('fox', { genre: 'casual', type: 'model', 'max-triangles': 20000, 'max-kb': 250 });
  assert.ok(results.length > 0 && results.every(asset => asset.bytes <= 250000 && asset.triangles <= 20000));
  const plainFox = search('fox', { genre: 'casual', type: 'model', 'max-triangles': 20000, 'max-kb': 700 });
  assert.equal(plainFox[0].id, 'casual-models/fox');
  assert.ok(plainFox.every(asset => asset.bytes <= 700000 && asset.triangles <= 20000));
  const plain = search('fox', { type: 'model', 'no-draco': true });
  assert.ok(plain.length > 0 && plain.every(asset => !(asset.extensions || []).includes('KHR_draco_mesh_compression')));
  assert.equal(search('fox', { type: 'sound' }).length, 0);
});

test('sprite, audio and background search uses technical metadata', () => {
  const sprites = search('frost stag', { type: 'sprite', transparent: true });
  assert.ok(sprites.length > 0 && sprites.every(asset => asset.alpha === true));
  assert.ok(sprites.some(asset => asset.id === 'fantasy-sprites/frost-stag'));
  assert.ok(search('', { genre: 'sci-fi', type: 'background', 'min-width': 3840 }).length > 1);
  const sounds = search('', { type: 'sound', 'max-seconds': 1 });
  assert.ok(sounds.length > 0 && sounds.every(asset => asset.seconds <= 1));
});

test('search ranks exact names first and accepts category labels and prefixes', () => {
  assert.equal(search('Frost Stag', { type: 'Sprites', format: 'PNG' })[0].id, 'fantasy-sprites/frost-stag');
  assert.equal(search('fo', { type: '3D models', genre: 'Casual', limit: 1 }).length, 1);
  assert.equal(search('fox missingword').length, 0);
  assert.deepEqual(search('', { genre: 'Sci Fi' }), search('', { genre: 'sci-fi' }));
});

test('CLI help and pack listings use the catalog links and file counts', () => {
  const help = run(['--help']);
  assert.ok(help.includes(index.library));
  assert.ok(help.includes(index.repository + '/blob/main/LICENSE.txt'));
  const lines = run(['packs']).split(/\r?\n/);
  assert.equal(lines.length, index.collections.length);
  for (const { id, count, manifest } of index.collections) {
    const line = lines.find(s => s.startsWith(id + ' '));
    assert.deepEqual(line?.split(/\s+/).slice(-3), [String(count), count === 1 ? 'file' : 'files', manifest], id);
  }
});

test('CLI uses its own catalog and protects existing files relative to the caller', async t => {
  const cwd = await workspace(t);
  const [pack] = run(['packs', '--genre', 'casual', '--type', 'model', '--json'], cwd);
  assert.equal(pack.id, 'casual-models');
  const [fox] = run(['search', 'fox', '--type', 'model', '--limit', '1', '--json'], cwd);
  assert.equal(fox.id, 'casual-models/fox');
  assert.deepEqual(run(['show', fox.id, '--json'], cwd), fox);
  const file = path.join(cwd, 'casual-models--fox.glb');
  await writeFile(file, 'existing work');
  const failure = (...args) => run([...args, '--json'], cwd, 1).error;
  assert.ok(failure('fetch', fox.id, '--out', '.').includes('Refusing to overwrite ' + file));
  assert.equal(await readFile(file, 'utf8'), 'existing work');
  assert.match(failure('show', 'unknown/id'), /Unknown ID/);
  assert.match(failure('show', fox.id, fox.id), /Supply an asset ID/);
  assert.match(failure('search', '--limit', 'bad'), /Invalid number/);
  assert.match(failure('fetch', fox.id), /--out/);
});

test('standalone fetch handles each ID once, verifies content and reuses matching files', async t => {
  // Use a tiny checkout so downloads can be verified offline without storing any catalog media.
  const dir = await workspace(t);
  const entry = path.join(dir, 'tools', 'assets.mjs');
  await mkdir(path.dirname(entry));
  await copyFile(cli, entry);
  // Same name and filename, different packs. Each ID must keep its own output.
  const assets = ['casual-icons/star', 'fantasy-icons/star'].map(id => ({
    id, name: 'Star', format: 'png', url: `${index.library}files/${id}.png`,
    licenseId: 'cc0-1.0', license: index.licenses['cc0-1.0'].url,
    bytes: id.length, sha256: createHash('sha256').update(id).digest('hex'),
  }));
  await writeFile(path.join(dir, 'catalog.json'), JSON.stringify({ ...index, count: assets.length, assets }));
  const { main } = await import(pathToFileURL(entry));
  const output = t.mock.method(console, 'log', () => {});
  const download = t.mock.method(globalThis, 'fetch', async url => {
    const asset = assets.find(item => item.url === url);
    return new Response(asset.id);
  });
  const out = path.join(dir, 'downloads');
  const fetchIds = (...ids) => main(['fetch', ...ids, '--out', out, '--json']);
  const [casual, fantasy] = assets;

  await assert.rejects(fetchIds(casual.id, 'unknown/id'), /Unknown ID/);
  assert.equal(download.mock.callCount(), 0);
  await fetchIds(fantasy.id, casual.id, fantasy.id, casual.id);
  assert.deepEqual(download.mock.calls.map(call => call.arguments[0]), [fantasy.url, casual.url]);
  const first = JSON.parse(output.mock.calls[0].arguments[0]);
  assert.deepEqual(first.map(row => row.id), [fantasy.id, casual.id]);
  for (const row of first) {
    assert.equal(row.status, 'downloaded');
    assert.equal(await readFile(row.path, 'utf8'), row.id);
  }

  await fetchIds(casual.id, casual.id);
  assert.equal(download.mock.callCount(), 2);
  assert.deepEqual(JSON.parse(output.mock.calls[1].arguments[0]), [{ ...first[1], status: 'verified' }]);

  await rm(first[1].path);
  download.mock.mockImplementation(async () => new Response('x'.repeat(casual.bytes)));
  await assert.rejects(fetchIds(casual.id), /Checksum failed/);
  assert.deepEqual(await readdir(out), [path.basename(first[0].path)]);
});
