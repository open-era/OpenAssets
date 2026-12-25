// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  DEFAULT_BASE_URL,
  DEFAULT_MODEL,
  generateBatch,
  generateImage,
  loadEnv,
  main,
  parseArgs,
  parseDotEnv,
  resolveOutputPaths,
} from './generate-image.mjs';

async function workspace(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'openassets-img-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('parseArgs handles prompts, flags, --key=value, and validates integers', () => {
  const parsed = parseArgs([
    'pixel art sword',
    '--out', 'sprites/sword.png',
    '--size=1024x1024',
    '--quality', 'high',
    '--background', 'transparent',
    '--n', '2',
    '--overwrite',
    '--json',
  ]);
  assert.deepEqual(parsed.values, ['pixel art sword']);
  assert.deepEqual(parsed.flags, {
    out: 'sprites/sword.png',
    size: '1024x1024',
    quality: 'high',
    background: 'transparent',
    n: 2,
    overwrite: true,
    json: true,
  });

  assert.throws(() => parseArgs(['--unknown']), /Unknown option/);
  assert.throws(() => parseArgs(['--n', '11']), /Invalid value for --n/);
  assert.throws(() => parseArgs(['--retries', '11']), /Invalid value for --retries/);
  assert.equal(parseArgs(['--retries', '10']).flags.retries, 10);
  assert.throws(() => parseArgs(['--compression', '101']), /Invalid value for --compression/);
  assert.throws(() => parseArgs(['--out']), /Missing value/);
});

test('parseDotEnv and loadEnv load local .env without overriding explicit env', async t => {
  const dir = await workspace(t);
  assert.deepEqual(
    parseDotEnv('# comment\nIMAGE_API_KEY="secret-123"\nIMAGE_MODEL=\'gpt-image-2.6\'\nEMPTY=\n'),
    { IMAGE_API_KEY: 'secret-123', IMAGE_MODEL: 'gpt-image-2.6', EMPTY: '' },
  );

  await writeFile(path.join(dir, '.env'), 'IMAGE_API_KEY=from-file\nIMAGE_MODEL=from-file-model\n');
  const loaded = await loadEnv(dir, { IMAGE_API_KEY: 'from-process' });
  assert.equal(loaded.IMAGE_API_KEY, 'from-process');
  assert.equal(loaded.IMAGE_MODEL, 'from-file-model');
});

test('resolveOutputPaths handles file paths, directories, and multi-image suffixes', () => {
  const cwd = path.resolve('C:/tmp/test');
  assert.deepEqual(
    resolveOutputPaths('out/hero.png', 'hero sprite', 'png', 1, cwd),
    [path.join(cwd, 'out', 'hero.png')],
  );
  assert.deepEqual(
    resolveOutputPaths('out/hero.png', 'hero sprite', 'png', 2, cwd),
    [path.join(cwd, 'out', 'hero-1.png'), path.join(cwd, 'out', 'hero-2.png')],
  );
  const [autoPath] = resolveOutputPaths('out/sprites', 'Glowing Blue Potion!', 'webp', 1, cwd);
  assert.match(path.basename(autoPath), /^glowing-blue-potion-[a-f0-9]{6}\.webp$/);
});

test('generateImage writes b64_json output, respects overwrite protection and skipExisting', async t => {
  const cwd = await workspace(t);
  const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
  const calls = [];
  const fakeFetch = async (url, init) => {
    calls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({
      created: 1700000000,
      background: 'transparent',
      data: [{ b64_json: fakePng.toString('base64') }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  const result = await generateImage(
    { prompt: 'ruby gem icon', out: 'icons/ruby.png', size: '1024x1024', background: 'transparent' },
    { cwd, fetch: fakeFetch, apiKey: 'test-key' },
  );

  assert.equal(result.status, 'generated');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `${DEFAULT_BASE_URL}/images/generations`);
  assert.equal(calls[0].headers.Authorization, 'Bearer test-key');
  assert.deepEqual(calls[0].body, {
    model: DEFAULT_MODEL,
    prompt: 'ruby gem icon',
    size: '1024x1024',
    background: 'transparent',
  });
  assert.deepEqual(await readFile(result.files[0].path), fakePng);

  await assert.rejects(
    generateImage({ prompt: 'ruby gem icon', out: 'icons/ruby.png' }, { cwd, fetch: fakeFetch, apiKey: 'test-key' }),
    /Refusing to overwrite/,
  );

  const skipped = await generateImage(
    { prompt: 'ruby gem icon', out: 'icons/ruby.png' },
    { cwd, fetch: fakeFetch, apiKey: 'test-key', skipExisting: true },
  );
  assert.equal(skipped.status, 'skipped');
  assert.equal(calls.length, 1);
});

test('generateImage supports URL responses, retries on 503, and dry-run', async t => {
  const cwd = await workspace(t);
  const dry = await generateImage(
    { prompt: 'space ship', out: 'ship.webp', quality: 'low' },
    { cwd, dryRun: true },
  );
  assert.equal(dry.status, 'dry-run');
  assert.equal(dry.payload.output_format, 'webp');

  let attempts = 0;
  const fakeBytes = Buffer.from('FAKEWEBP');
  const fakeFetch = async url => {
    if (url.endsWith('/images/generations')) {
      attempts++;
      if (attempts === 1) return new Response('upstream busy', { status: 503 });
      return new Response(JSON.stringify({ data: [{ url: 'https://cdn.example/img.webp' }] }), { status: 200 });
    }
    return new Response(fakeBytes, { status: 200 });
  };

  const result = await generateImage(
    { prompt: 'space ship', out: 'ship.webp' },
    { cwd, fetch: fakeFetch, apiKey: 'k', retries: 1 },
  );
  assert.equal(attempts, 2);
  assert.deepEqual(await readFile(result.files[0].path), fakeBytes);
});

test('generateBatch processes manifests with defaults and CLI main outputs JSON', async t => {
  const cwd = await workspace(t);
  const manifestPath = path.join(cwd, 'batch.json');
  await writeFile(manifestPath, JSON.stringify({
    defaults: { size: '1024x1024', background: 'transparent' },
    images: [
      { prompt: 'shield icon', out: 'shield.png' },
      { prompt: 'helmet icon', out: 'helmet.png', quality: 'medium' },
    ],
  }));

  const fakeFetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    return new Response(JSON.stringify({
      data: [{ b64_json: Buffer.from(`IMG:${body.prompt}`).toString('base64') }],
    }), { status: 200 });
  };

  const logs = [];
  const origLog = console.log;
  console.log = msg => logs.push(msg);
  try {
    await main(['--batch', 'batch.json', '--out', 'assets', '--json'], {
      cwd,
      env: { IMAGE_API_KEY: 'secret', IMAGE_API_BASE_URL: 'https://example.test/v1' },
      fetch: fakeFetch,
    });
  } finally {
    console.log = origLog;
  }

  const parsed = JSON.parse(logs[0]);
  assert.equal(parsed.length, 2);
  assert.equal(await readFile(path.join(cwd, 'assets', 'shield.png'), 'utf8'), 'IMG:shield icon');
  assert.equal(await readFile(path.join(cwd, 'assets', 'helmet.png'), 'utf8'), 'IMG:helmet icon');

  const batchDirect = await generateBatch(
    [{ prompt: 'coin', out: 'coin.png' }],
    { cwd, fetch: fakeFetch, apiKey: 'secret', out: 'direct' },
  );
  assert.equal(batchDirect[0].status, 'generated');
});

test('generateBatch --continue-on-error records failures, prints live progress and summary, and sets exitCode only when all fail', async t => {
  const cwd = await workspace(t);
  const manifestPath = path.join(cwd, 'partial.json');
  await writeFile(manifestPath, JSON.stringify({
    defaults: { size: '1024x1024', background: 'transparent' },
    images: [
      { prompt: 'ok sword', out: 'icons/sword.png' },
      { prompt: 'bad prompt', out: 'icons/bad.png' },
      { prompt: 'existing shield', out: 'icons/shield.png' },
    ],
  }));

  // Pre-create one file to test skipped + generated + failed together
  const existingPath = path.join(cwd, 'generated', 'icons', 'shield.png');
  await writeFile(path.join(cwd, 'partial-all-fail.json'), JSON.stringify({
    images: [
      { prompt: 'bad one', out: 'icons/fail1.png' },
      { prompt: 'bad two', out: 'icons/fail2.png' },
    ],
  }));

  const fakeFetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    if (body.prompt.startsWith('bad')) {
      return new Response('content rejected', { status: 400 });
    }
    return new Response(JSON.stringify({
      data: [{ b64_json: Buffer.alloc(1536, 1).toString('base64') }],
    }), { status: 200 });
  };

  // Seed existing shield.png via direct generation first
  await generateImage(
    { prompt: 'existing shield', out: 'generated/icons/shield.png' },
    { cwd, fetch: fakeFetch, apiKey: 'secret' },
  );
  assert.equal((await readFile(existingPath)).length, 1536);

  // Direct generateBatch with continueOnError
  const directResults = await generateBatch(
    [
      { prompt: 'bad direct', out: 'direct/bad.png' },
      { prompt: 'ok direct', out: 'direct/ok.png' },
    ],
    { cwd, fetch: fakeFetch, apiKey: 'secret', continueOnError: true, retries: 0 },
  );
  assert.equal(directResults[0].status, 'failed');
  assert.equal(directResults[0].prompt, 'bad direct');
  assert.equal(directResults[0].out, 'direct/bad.png');
  assert.match(directResults[0].error, /HTTP 400/);
  assert.equal(directResults[1].status, 'generated');

  // CLI main with --continue-on-error --skip-existing (partial failure -> exitCode stays unset)
  const logs = [];
  const errs = [];
  const origLog = console.log;
  const origErr = console.error;
  const origExitCode = process.exitCode;
  process.exitCode = undefined;
  console.log = msg => logs.push(msg);
  console.error = msg => errs.push(msg);
  try {
    await main(
      ['--batch', 'partial.json', '--out', 'generated', '--concurrency', '1', '--skip-existing', '--continue-on-error', '--retries', '0'],
      { cwd, env: { IMAGE_API_KEY: 'secret' }, fetch: fakeFetch },
    );
    assert.equal(process.exitCode, undefined);
    assert.ok(logs.some(line => /^\[1\/3\] generated icons\/sword\.png \(1\.5 KB\)$/.test(line)), `logs: ${logs.join('\n')}`);
    assert.ok(errs.some(line => /^\[2\/3\] failed icons\/bad\.png: .*HTTP 400/.test(line)), `errs: ${errs.join('\n')}`);
    assert.ok(logs.some(line => /^\[3\/3\] skipped icons\/shield\.png$/.test(line)), `logs: ${logs.join('\n')}`);
    assert.equal(logs[logs.length - 1], '1 generated, 1 skipped, 1 failed');

    // All-failed batch sets non-zero exitCode
    logs.length = 0;
    errs.length = 0;
    await main(
      ['--batch', 'partial-all-fail.json', '--out', 'generated', '--concurrency', '1', '--continue-on-error', '--retries', '0'],
      { cwd, env: { IMAGE_API_KEY: 'secret' }, fetch: fakeFetch },
    );
    assert.equal(process.exitCode, 1);
    assert.equal(errs.length, 2);
    assert.equal(logs[logs.length - 1], '0 generated, 0 skipped, 2 failed');
  } finally {
    console.log = origLog;
    console.error = origErr;
    process.exitCode = origExitCode;
  }
});

test('generateImage retries on 408, network errors, malformed JSON, and missing data', async t => {
  const cwd = await workspace(t);
  let attempts = 0;
  const fakeBytes = Buffer.from('RECOVERED');
  const fakeFetch = async () => {
    attempts++;
    if (attempts === 1) return new Response('timeout', { status: 408 });
    if (attempts === 2) throw new TypeError('network reset');
    if (attempts === 3) return new Response('not-valid-json{', { status: 200 });
    if (attempts === 4) return new Response(JSON.stringify({ data: [] }), { status: 200 });
    return new Response(JSON.stringify({
      data: [{ b64_json: fakeBytes.toString('base64') }],
    }), { status: 200 });
  };

  const result = await generateImage(
    { prompt: 'resilient potion', out: 'potion.png' },
    { cwd, fetch: fakeFetch, apiKey: 'k', retries: 5, retryBaseDelayMs: 5 },
  );
  assert.equal(attempts, 5);
  assert.equal(result.status, 'generated');
  assert.deepEqual(await readFile(result.files[0].path), fakeBytes);

  // Non-retryable 400 fails immediately without retrying
  let badAttempts = 0;
  await assert.rejects(
    generateImage(
      { prompt: 'bad request', out: 'bad.png' },
      {
        cwd,
        fetch: async () => {
          badAttempts++;
          return new Response('invalid param', { status: 400 });
        },
        apiKey: 'k',
        retries: 5,
        retryBaseDelayMs: 5,
      },
    ),
    /HTTP 400/,
  );
  assert.equal(badAttempts, 1);
});
