// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { appendFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  ALL_LIFECYCLE_STATES,
  ALLOWED_TRANSITIONS,
  DEFAULT_MIN_RETENTION_HOURS,
  EXCEPTION_STATES,
  HAPPY_PATH_STATES,
  LIFECYCLE_STATES,
  LifecycleError,
  LifecycleStore,
  assertReadyForCatalogRegistration,
  assertReadyForPublicRelease,
  assertValidTransition,
  canDeleteLocalOriginal,
  createPublicationReceipt,
  hashFileStreaming,
  inspectFormatHeader,
  isValidTransition,
  safeCleanupOriginals,
  verifyLocalAsset,
  verifyLocalPack,
  verifyPublicationReceipt,
} from './lib/ingestion-lifecycle.mjs';
import { cleanupGeneratedOriginal, generateImage } from './generate-image.mjs';

async function tempDir(t, prefix = 'oa-lifecycle-') {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function makeMinimalPng(width = 64, height = 32) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdrLen = Buffer.alloc(4);
  ihdrLen.writeUInt32BE(13, 0);
  const ihdrType = Buffer.from('IHDR', 'ascii');
  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(width, 0);
  ihdrData.writeUInt32BE(height, 4);
  ihdrData[8] = 8; // bit depth
  ihdrData[9] = 6; // RGBA
  const ihdrCrc = Buffer.alloc(4);
  const iend = Buffer.from([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
  return Buffer.concat([sig, ihdrLen, ihdrType, ihdrData, ihdrCrc, iend]);
}

function makeMinimalCube(title = 'Test Grade', size = 2) {
  return Buffer.from([
    `TITLE "${title}"`,
    `LUT_3D_SIZE ${size}`,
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
}

function makeMinimalGlb() {
  const json = Buffer.from(JSON.stringify({ asset: { version: '2.0' } }), 'utf8');
  const pad = (4 - (json.length % 4)) % 4;
  const padded = Buffer.concat([json, Buffer.alloc(pad, 0x20)]);
  const hdr = Buffer.alloc(20);
  hdr.writeUInt32LE(0x46546c67, 0);
  hdr.writeUInt32LE(2, 4);
  hdr.writeUInt32LE(20 + padded.length, 8);
  hdr.writeUInt32LE(padded.length, 12);
  hdr.writeUInt32LE(0x4e4f534a, 16);
  return Buffer.concat([hdr, padded]);
}

function makeMinimalWebp(width = 128, height = 96) {
  const buf = Buffer.alloc(30);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(22, 4);
  buf.write('WEBP', 8, 'ascii');
  buf.write('VP8X', 12, 'ascii');
  buf.writeUInt32LE(10, 16);
  const wMinus1 = width - 1;
  const hMinus1 = height - 1;
  buf[24] = wMinus1 & 0xff;
  buf[25] = (wMinus1 >> 8) & 0xff;
  buf[26] = (wMinus1 >> 16) & 0xff;
  buf[27] = hMinus1 & 0xff;
  buf[28] = (hMinus1 >> 8) & 0xff;
  buf[29] = (hMinus1 >> 16) & 0xff;
  return buf;
}

function makeMinimalJpeg(width = 320, height = 240) {
  const buf = Buffer.alloc(17);
  buf[0] = 0xff; buf[1] = 0xd8; // SOI
  buf[2] = 0xff; buf[3] = 0xc0; // SOF0
  buf.writeUInt16BE(11, 4); // length
  buf[6] = 8; // precision
  buf.writeUInt16BE(height, 7);
  buf.writeUInt16BE(width, 9);
  buf[11] = 3;
  buf[15] = 0xff; buf[16] = 0xd9; // EOI
  return buf;
}

function makeMinimalHdr(width = 1024, height = 512) {
  return Buffer.from(`#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y ${height} +X ${width}\n\x00\x00\x00\x00`, 'latin1');
}

function makeMinimalWav() {
  const buf = Buffer.alloc(44);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  return buf;
}

function makeMinimalOgg() {
  return Buffer.from('OggS\x00\x02\x00\x00\x00\x00\x00\x00', 'latin1');
}

function makeMinimalMp3() {
  return Buffer.from('ID3\x03\x00\x00\x00\x00\x00\x00', 'latin1');
}

test('exact 15-state machine enforces full happy path and rejects every illegal skip and exception bypass', async t => {
  assert.equal(ALL_LIFECYCLE_STATES.length, 15);
  assert.equal(HAPPY_PATH_STATES.length, 10);
  assert.equal(EXCEPTION_STATES.length, 5);
  assert.deepEqual(HAPPY_PATH_STATES, [
    'GENERATING',
    'GENERATED',
    'LOCALLY_VERIFIED',
    'UPLOADING',
    'DURABLY_STORED',
    'STORAGE_VERIFIED',
    'READY_TO_PUBLISH',
    'PUBLISHING',
    'PUBLICLY_VERIFIED',
    'PUBLISHED',
  ]);
  assert.deepEqual(EXCEPTION_STATES, [
    'RETRY_PENDING',
    'RECOVERY_REQUIRED',
    'FAILED',
    'SUPERSEDED',
    'RETIRED',
  ]);

  // Every single illegal happy-path skip must be rejected by ALLOWED_TRANSITIONS.
  for (let i = 0; i < HAPPY_PATH_STATES.length; i++) {
    for (let j = i + 2; j < HAPPY_PATH_STATES.length; j++) {
      const from = HAPPY_PATH_STATES[i];
      const to = HAPPY_PATH_STATES[j];
      assert.equal(isValidTransition(from, to), false, `illegal skip ${from} -> ${to} must be rejected`);
      assert.throws(
        () => assertValidTransition(from, to, { packId: 'test-pack' }),
        err => err instanceof LifecycleError && err.code === 'ILLEGAL_TRANSITION',
      );
    }
  }

  // Explicit critical illegal skips
  const explicitDisallowed = [
    ['GENERATING', 'LOCALLY_VERIFIED'],
    ['GENERATING', 'PUBLISHED'],
    ['GENERATED', 'UPLOADING'],
    ['GENERATED', 'STORAGE_VERIFIED'],
    ['GENERATED', 'READY_TO_PUBLISH'],
    ['GENERATED', 'PUBLISHED'],
    ['LOCALLY_VERIFIED', 'STORAGE_VERIFIED'],
    ['LOCALLY_VERIFIED', 'READY_TO_PUBLISH'],
    ['LOCALLY_VERIFIED', 'PUBLISHED'],
    ['UPLOADING', 'STORAGE_VERIFIED'],
    ['UPLOADING', 'READY_TO_PUBLISH'],
    ['UPLOADING', 'PUBLISHED'],
    ['DURABLY_STORED', 'READY_TO_PUBLISH'],
    ['DURABLY_STORED', 'PUBLISHED'],
    ['STORAGE_VERIFIED', 'PUBLISHING'],
    ['STORAGE_VERIFIED', 'PUBLISHED'],
    ['READY_TO_PUBLISH', 'PUBLISHED'],
    ['PUBLISHING', 'PUBLISHED'],
    ['RETIRED', 'GENERATING'],
    ['RETIRED', 'PUBLISHED'],
    ['SUPERSEDED', 'PUBLISHED'],
  ];
  for (const [from, to] of explicitDisallowed) {
    assert.equal(ALLOWED_TRANSITIONS[from].has(to), false, `${from} -> ${to} must be forbidden`);
  }

  // Walk full happy path end-to-end in a LifecycleStore
  const dir = await tempDir(t);
  const store = new LifecycleStore(dir);
  const pngBuf = makeMinimalPng(256, 256);
  const digest = sha256(pngBuf);
  const packId = 'happy-path-pack';

  await store.createPack(packId, { actor: 'agent-1', sourceCommit: 'abc1234', assetFamily: 'texture' });
  await store.transitionPack(packId, LIFECYCLE_STATES.GENERATED, { actor: 'agent-1' });

  // Illegal jump from GENERATED -> PUBLISHED throws ILLEGAL_TRANSITION
  await assert.rejects(
    store.transitionPack(packId, LIFECYCLE_STATES.PUBLISHED),
    err => err instanceof LifecycleError && err.code === 'ILLEGAL_TRANSITION',
  );

  // Anti-bypass check: bouncing GENERATED -> RETRY_PENDING -> UPLOADING without LOCALLY_VERIFIED must fail!
  const bypassPack = 'bypass-attempt-pack';
  await store.createPack(bypassPack, { actor: 'agent-1' });
  await store.transitionPack(bypassPack, LIFECYCLE_STATES.GENERATED, { actor: 'agent-1' });
  await store.transitionPack(bypassPack, LIFECYCLE_STATES.RETRY_PENDING, { reason: 'transient error' });
  await assert.rejects(
    store.transitionPack(bypassPack, LIFECYCLE_STATES.UPLOADING),
    err => err instanceof LifecycleError && err.code === 'MISSING_PREREQUISITE',
  );
  await assert.rejects(
    store.transitionPack(bypassPack, LIFECYCLE_STATES.PUBLISHING),
    err => err instanceof LifecycleError && err.code === 'MISSING_PREREQUISITE',
  );

  // Continue full happy path on happy-path-pack
  await store.transitionPack(packId, LIFECYCLE_STATES.LOCALLY_VERIFIED, {
    actor: 'agent-1',
    evidence: { sha256: digest, bytes: pngBuf.length, format: 'png' },
  });
  await store.transitionPack(packId, LIFECYCLE_STATES.UPLOADING, { actor: 'uploader' });
  await store.transitionPack(packId, LIFECYCLE_STATES.DURABLY_STORED, {
    actor: 'uploader',
    physicalStorageLocation: 's3://openassets-media/files/happy-path-pack/albedo.png',
  });

  const receipt = createPublicationReceipt({
    packId,
    assetId: `${packId}/albedo`,
    expectedSha256: digest,
    actualSha256: digest,
    bytes: pngBuf.length,
    format: 'png',
    physicalStorageLocation: 's3://openassets-media/files/happy-path-pack/albedo.png',
    sourceCommit: 'abc1234',
    releaseRevision: 'rev-2027-01-01',
    state: LIFECYCLE_STATES.STORAGE_VERIFIED,
  });
  await store.transitionPack(packId, LIFECYCLE_STATES.STORAGE_VERIFIED, {
    actor: 'storage-verifier',
    receipt,
  });
  await store.transitionPack(packId, LIFECYCLE_STATES.READY_TO_PUBLISH, { actor: 'release-gate' });
  await store.transitionPack(packId, LIFECYCLE_STATES.PUBLISHING, { actor: 'publisher' });
  await store.transitionPack(packId, LIFECYCLE_STATES.PUBLICLY_VERIFIED, {
    actor: 'public-verifier',
    publicUrl: 'https://openvfx.ai/assets/files/happy-path-pack/albedo.png',
  });
  const finalPack = await store.transitionPack(packId, LIFECYCLE_STATES.PUBLISHED, {
    actor: 'publisher',
    releaseRevision: 'rev-2027-01-01',
  });

  assert.equal(finalPack.state, LIFECYCLE_STATES.PUBLISHED);
  assert.equal(finalPack.pendingUpload, false);
  assert.equal(finalPack.hasVerifiedRemoteCopy, true);
  assert.ok(finalPack.localVerifiedAt);
  assert.ok(finalPack.storageVerifiedAt);
  assert.ok(finalPack.publishedAt);

  const events = await store.getEvents(packId);
  assert.equal(events.length, 10); // PACK_CREATED + 9 transitions
});

test('crash/restart durability reloads mid-lifecycle state and reconstructs from JSONL ledger if snapshot is lost', async t => {
  const dir = await tempDir(t);
  const packId = 'crash-recovery-pack';

  // Process 1 advances pack to UPLOADING and exits/crashes
  {
    const store1 = new LifecycleStore(dir);
    await store1.createPack(packId, { actor: 'worker-a', sourceCommit: 'deadbeef', assetFamily: 'pbr' });
    await store1.transitionPack(packId, LIFECYCLE_STATES.GENERATED, { actor: 'worker-a' });
    await store1.transitionPack(packId, LIFECYCLE_STATES.LOCALLY_VERIFIED, {
      actor: 'worker-a',
      evidence: { assetCount: 6, totalBytes: 999999 },
    });
    await store1.transitionPack(packId, LIFECYCLE_STATES.UPLOADING, { actor: 'worker-a' });
  }

  // Process 2 reloads cleanly from disk and resumes to STORAGE_VERIFIED
  const png = makeMinimalPng(128, 128);
  const hash = sha256(png);
  const receipt = createPublicationReceipt({
    packId,
    assetId: `${packId}/albedo`,
    expectedSha256: hash,
    actualSha256: hash,
    bytes: png.length,
    format: 'png',
    physicalStorageLocation: 's3://media/files/crash-recovery-pack/albedo.png',
    sourceCommit: 'deadbeef',
    releaseRevision: 'rel-1',
    state: LIFECYCLE_STATES.STORAGE_VERIFIED,
  });

  {
    const store2 = new LifecycleStore(dir);
    const loaded = await store2.getPack(packId);
    assert.equal(loaded.state, LIFECYCLE_STATES.UPLOADING);
    assert.equal(loaded.sourceCommit, 'deadbeef');
    assert.ok(loaded.localVerifiedAt);

    await store2.transitionPack(packId, LIFECYCLE_STATES.DURABLY_STORED, {
      physicalStorageLocation: receipt.physicalStorageLocation,
    });
    await store2.transitionPack(packId, LIFECYCLE_STATES.STORAGE_VERIFIED, { receipt });
  }

  // Simulate catastrophic crash: delete snapshot JSON and append a corrupted partial JSONL line!
  const store3 = new LifecycleStore(dir);
  await rm(store3.packPath(packId));
  await appendFile(store3.eventPath(packId), '{"type":"PACK_TRANSITION","truncated_crash":', 'utf8');

  // Reloading must replay committed JSONL events, ignore truncated tail, and rebuild snapshot automatically!
  const recovered = await store3.getPack(packId);
  assert.equal(recovered.state, LIFECYCLE_STATES.STORAGE_VERIFIED);
  assert.equal(recovered.receiptId, receipt.receiptId);
  assert.equal(recovered.hasVerifiedRemoteCopy, true);
  assert.equal(existsSync(store3.packPath(packId)), true);

  // And resume to PUBLISHED
  await store3.transitionPack(packId, LIFECYCLE_STATES.READY_TO_PUBLISH);
  await store3.transitionPack(packId, LIFECYCLE_STATES.PUBLISHING);
  await store3.transitionPack(packId, LIFECYCLE_STATES.PUBLICLY_VERIFIED);
  const done = await store3.transitionPack(packId, LIFECYCLE_STATES.PUBLISHED);
  assert.equal(done.state, LIFECYCLE_STATES.PUBLISHED);
});

test('concurrent multi-agent per-pack writes advance 16 packs simultaneously with zero lock conflicts', async t => {
  const dir = await tempDir(t);
  const packCount = 16;

  await Promise.all(Array.from({ length: packCount }, async (_, idx) => {
    const store = new LifecycleStore(dir);
    const packId = `concurrent-pack-${String(idx).padStart(2, '0')}`;
    const buf = makeMinimalPng(32 + idx, 32 + idx);
    const hash = sha256(buf);
    const receipt = createPublicationReceipt({
      packId,
      assetId: `${packId}/tile`,
      expectedSha256: hash,
      actualSha256: hash,
      bytes: buf.length,
      format: 'png',
      physicalStorageLocation: `s3://media/files/${packId}/tile.png`,
      sourceCommit: `commit-${idx}`,
      releaseRevision: 'rev-concurrent',
      state: LIFECYCLE_STATES.STORAGE_VERIFIED,
    });

    await store.createPack(packId, { actor: `agent-${idx}`, assetFamily: 'texture' });
    await store.transitionPack(packId, LIFECYCLE_STATES.GENERATED, { actor: `agent-${idx}` });
    await store.transitionPack(packId, LIFECYCLE_STATES.LOCALLY_VERIFIED, {
      actor: `agent-${idx}`,
      evidence: { sha256: hash, bytes: buf.length, format: 'png' },
    });
    await store.transitionPack(packId, LIFECYCLE_STATES.UPLOADING, { actor: `agent-${idx}` });
    await store.transitionPack(packId, LIFECYCLE_STATES.DURABLY_STORED, {
      physicalStorageLocation: receipt.physicalStorageLocation,
    });
    await store.transitionPack(packId, LIFECYCLE_STATES.STORAGE_VERIFIED, { receipt });
    await store.transitionPack(packId, LIFECYCLE_STATES.READY_TO_PUBLISH);
    await store.transitionPack(packId, LIFECYCLE_STATES.PUBLISHING);
    await store.transitionPack(packId, LIFECYCLE_STATES.PUBLICLY_VERIFIED);
    await store.transitionPack(packId, LIFECYCLE_STATES.PUBLISHED);
  }));

  const verifyStore = new LifecycleStore(dir);
  const all = await verifyStore.listPacks();
  assert.equal(all.length, packCount);
  for (const pack of all) {
    assert.equal(pack.state, LIFECYCLE_STATES.PUBLISHED);
    const events = await verifyStore.getEvents(pack.packId);
    assert.equal(events.length, 10);
    const receipt = await verifyStore.getReceipt(pack.packId);
    assert.equal(verifyPublicationReceipt(receipt, { expectedPackId: pack.packId }).ok, true);
  }
});

test('streaming SHA-256 and format magic-byte verification validates all 9 formats and rejects corrupt files', async t => {
  const dir = await tempDir(t);
  const store = new LifecycleStore(dir);

  const fixtures = [
    { name: 'albedo.png', format: 'png', buf: makeMinimalPng(512, 256), width: 512, height: 256 },
    { name: 'grade.cube', format: 'cube', buf: makeMinimalCube('Cinema Warm', 2), width: null, height: null },
    { name: 'hero.glb', format: 'glb', buf: makeMinimalGlb(), width: null, height: null },
    { name: 'icon.webp', format: 'webp', buf: makeMinimalWebp(128, 96), width: 128, height: 96 },
    { name: 'sky.jpg', format: 'jpg', buf: makeMinimalJpeg(320, 240), width: 320, height: 240 },
    { name: 'dome.hdr', format: 'hdr', buf: makeMinimalHdr(1024, 512), width: 1024, height: 512 },
    { name: 'hit.wav', format: 'wav', buf: makeMinimalWav(), width: null, height: null },
    { name: 'loop.ogg', format: 'ogg', buf: makeMinimalOgg(), width: null, height: null },
    { name: 'theme.mp3', format: 'mp3', buf: makeMinimalMp3(), width: null, height: null },
  ];

  const packId = 'all-formats-pack';
  await store.createPack(packId, { assetFamily: 'mixed' });
  await store.transitionPack(packId, LIFECYCLE_STATES.GENERATED);

  const packSpecs = [];
  for (const fx of fixtures) {
    const filePath = path.join(dir, 'media', fx.name);
    await writeFile(filePath, fx.buf).catch(async () => {
      const { mkdir } = await import('node:fs/promises');
      await mkdir(path.dirname(filePath), { recursive: true });
      await writeFile(filePath, fx.buf);
    });
    const streamed = await hashFileStreaming(filePath);
    assert.equal(streamed.sha256, sha256(fx.buf));
    assert.equal(streamed.bytes, fx.buf.length);

    const hdr = await inspectFormatHeader(filePath, fx.format);
    assert.equal(hdr.ok, true, `${fx.format} header failed: ${hdr.errors.join('; ')}`);
    assert.equal(hdr.width, fx.width);
    assert.equal(hdr.height, fx.height);

    const slug = fx.name.replace('.', '-');
    const assetId = `${packId}/${slug}`;
    await store.registerAsset(packId, assetId, { format: fx.format, localPath: filePath });
    await store.transitionAsset(packId, assetId, LIFECYCLE_STATES.GENERATED);
    packSpecs.push({
      assetId,
      filePath,
      format: fx.format,
      expectedSha256: streamed.sha256,
      expectedBytes: streamed.bytes,
      expectedWidth: fx.width,
      expectedHeight: fx.height,
    });
  }

  const packResult = await verifyLocalPack({ packId, assets: packSpecs, store });
  assert.equal(packResult.ok, true, packResult.errors.join('; '));
  assert.equal(packResult.state, LIFECYCLE_STATES.LOCALLY_VERIFIED);
  assert.equal(packResult.verifiedAssets.length, fixtures.length);

  // Corrupt / mismatched files MUST fail and transition GENERATED -> FAILED
  const badPack = 'corrupt-pack';
  await store.createPack(badPack);
  await store.transitionPack(badPack, LIFECYCLE_STATES.GENERATED);

  const fakePngAsCube = path.join(dir, 'media', 'fake.cube');
  await writeFile(fakePngAsCube, makeMinimalPng(16, 16));
  const badCubeRes = await verifyLocalAsset({ filePath: fakePngAsCube, format: 'cube' });
  assert.equal(badCubeRes.ok, false);
  assert.match(badCubeRes.errors.join('\n'), /NUL bytes|LUT_3D_SIZE/);

  const fakeTextAsPng = path.join(dir, 'media', 'bad.png');
  await writeFile(fakeTextAsPng, 'not a png at all');
  await store.registerAsset(badPack, `${badPack}/bad-png`, { format: 'png', localPath: fakeTextAsPng });
  await store.transitionAsset(badPack, `${badPack}/bad-png`, LIFECYCLE_STATES.GENERATED);
  const badPackRes = await verifyLocalPack({
    packId: badPack,
    assets: [{ assetId: `${badPack}/bad-png`, filePath: fakeTextAsPng, format: 'png' }],
    store,
  });
  assert.equal(badPackRes.ok, false);
  assert.equal(badPackRes.state, LIFECYCLE_STATES.FAILED);
  assert.equal((await store.getAsset(badPack, `${badPack}/bad-png`)).state, LIFECYCLE_STATES.FAILED);

  // Empty 0-byte file rejected
  const emptyFile = path.join(dir, 'media', 'empty.png');
  await writeFile(emptyFile, Buffer.alloc(0));
  const emptyRes = await verifyLocalAsset({ filePath: emptyFile, format: 'png' });
  assert.equal(emptyRes.ok, false);
  assert.match(emptyRes.errors.join('\n'), /empty/i);

  // SHA-256 mismatch rejected
  const validPngPath = path.join(dir, 'media', 'albedo.png');
  const shaMismatchRes = await verifyLocalAsset({
    filePath: validPngPath,
    format: 'png',
    expectedSha256: '0'.repeat(64),
  });
  assert.equal(shaMismatchRes.ok, false);
  assert.match(shaMismatchRes.errors.join('\n'), /SHA-256 mismatch/);
});

test('publication receipts enforce checksum match, verified state, and tamper detection', () => {
  const digest = 'a'.repeat(64);
  const receipt = createPublicationReceipt({
    packId: 'receipt-pack',
    assetId: 'receipt-pack/item',
    expectedSha256: digest,
    actualSha256: digest,
    bytes: 4096,
    format: 'png',
    physicalStorageLocation: 's3://openassets/files/receipt-pack/item.png',
    sourceCommit: '1e12d21',
    releaseRevision: '2027-01-01.1',
    verifiedAt: '2026-12-30T00:00:00.000Z',
    state: LIFECYCLE_STATES.STORAGE_VERIFIED,
  });

  assert.equal(verifyPublicationReceipt(receipt, { expectedPackId: 'receipt-pack', expectedSha256: digest }).ok, true);

  // Tampering with any field breaks receiptSha256 verification
  const tampered = { ...receipt, physicalStorageLocation: 's3://unverified/other.png' };
  const tamperedCheck = verifyPublicationReceipt(tampered);
  assert.equal(tamperedCheck.ok, false);
  assert.match(tamperedCheck.errors.join('\n'), /integrity digest mismatch/i);

  // Mismatched checksums cannot create a receipt
  assert.throws(
    () => createPublicationReceipt({
      packId: 'receipt-pack',
      assetId: 'receipt-pack/item',
      expectedSha256: 'a'.repeat(64),
      actualSha256: 'b'.repeat(64),
      bytes: 4096,
      format: 'png',
      physicalStorageLocation: 's3://openassets/files/receipt-pack/item.png',
      sourceCommit: '1e12d21',
      releaseRevision: '2027-01-01.1',
      state: LIFECYCLE_STATES.STORAGE_VERIFIED,
    }),
    err => err instanceof LifecycleError && err.code === 'STORAGE_VERIFICATION_FAILED',
  );

  // Pre-storage states cannot produce a publication receipt
  for (const badState of ['GENERATING', 'GENERATED', 'LOCALLY_VERIFIED', 'UPLOADING', 'DURABLY_STORED', 'FAILED']) {
    assert.throws(
      () => createPublicationReceipt({
        packId: 'receipt-pack',
        assetId: 'receipt-pack/item',
        expectedSha256: digest,
        actualSha256: digest,
        bytes: 4096,
        format: 'png',
        physicalStorageLocation: 's3://openassets/files/receipt-pack/item.png',
        sourceCommit: '1e12d21',
        releaseRevision: '2027-01-01.1',
        state: badState,
      }),
      err => err instanceof LifecycleError && err.code === 'INVALID_RECEIPT',
    );
  }
});

test('cleanup safety guard blocks deletion of unverified/sole/retention-active originals and logs every attempt', async t => {
  const dir = await tempDir(t);
  const store = new LifecycleStore(dir);
  const logEntries = [];
  const logger = {
    error: (msg, rec) => logEntries.push({ level: 'error', msg, rec }),
    info: (msg, rec) => logEntries.push({ level: 'info', msg, rec }),
  };

  // 1) Block deletion across every unsafe lifecycle state: GENERATING, GENERATED, LOCALLY_VERIFIED, UPLOADING, FAILED
  for (const unsafeState of [
    LIFECYCLE_STATES.GENERATING,
    LIFECYCLE_STATES.GENERATED,
    LIFECYCLE_STATES.LOCALLY_VERIFIED,
    LIFECYCLE_STATES.UPLOADING,
    LIFECYCLE_STATES.FAILED,
  ]) {
    const packId = `unsafe-${unsafeState.toLowerCase().replace(/_/g, '-')}`;
    const origPath = path.join(dir, `${packId}.png`);
    const buf = makeMinimalPng(32, 32);
    await writeFile(origPath, buf);

    await store.createPack(packId);
    if (unsafeState === LIFECYCLE_STATES.GENERATED) {
      await store.transitionPack(packId, LIFECYCLE_STATES.GENERATED);
    } else if (unsafeState === LIFECYCLE_STATES.LOCALLY_VERIFIED) {
      await store.transitionPack(packId, LIFECYCLE_STATES.GENERATED);
      await store.transitionPack(packId, LIFECYCLE_STATES.LOCALLY_VERIFIED, { evidence: { sha256: sha256(buf), bytes: buf.length } });
    } else if (unsafeState === LIFECYCLE_STATES.UPLOADING) {
      await store.transitionPack(packId, LIFECYCLE_STATES.GENERATED);
      await store.transitionPack(packId, LIFECYCLE_STATES.LOCALLY_VERIFIED, { evidence: { sha256: sha256(buf), bytes: buf.length } });
      await store.transitionPack(packId, LIFECYCLE_STATES.UPLOADING);
    } else if (unsafeState === LIFECYCLE_STATES.FAILED) {
      await store.transitionPack(packId, LIFECYCLE_STATES.FAILED, { reason: 'boom' });
    }

    await assert.rejects(
      safeCleanupOriginals([{ filePath: origPath, packId, assetId: `${packId}/img` }], { store, logger }),
      err => err instanceof LifecycleError && err.code === 'UNSAFE_CLEANUP_BLOCKED',
    );
    assert.equal(existsSync(origPath), true, `file must NEVER be deleted in state ${unsafeState}`);
    const events = await store.getEvents(packId);
    assert.ok(events.some(e => e.type === 'CLEANUP_BLOCKED'), `blocked cleanup attempt must be logged for ${packId}`);
  }
  assert.ok(logEntries.some(e => e.level === 'error' && e.msg.includes('UNSAFE_CLEANUP_BLOCKED')));

  // 2) Block deletion when receipt exists but it is sole surviving copy, or retention < 24h, or local SHA mismatch
  const verifiedPackId = 'verified-cleanup-pack';
  const origFile = path.join(dir, 'verified-original.png');
  const origBuf = makeMinimalPng(128, 128);
  const origHash = sha256(origBuf);
  await writeFile(origFile, origBuf);

  const verifiedAt = '2026-12-30T00:00:00.000Z';
  const verifiedReceipt = createPublicationReceipt({
    packId: verifiedPackId,
    assetId: `${verifiedPackId}/albedo`,
    expectedSha256: origHash,
    actualSha256: origHash,
    bytes: origBuf.length,
    format: 'png',
    physicalStorageLocation: 's3://openassets/files/verified-cleanup-pack/albedo.png',
    sourceCommit: '1e12d21',
    releaseRevision: 'rev-1',
    verifiedAt,
    state: LIFECYCLE_STATES.STORAGE_VERIFIED,
    hasVerifiedRemoteCopy: true,
  });

  await store.createPack(verifiedPackId);
  await store.transitionPack(verifiedPackId, LIFECYCLE_STATES.GENERATED);
  await store.transitionPack(verifiedPackId, LIFECYCLE_STATES.LOCALLY_VERIFIED, { evidence: { sha256: origHash, bytes: origBuf.length } });
  await store.transitionPack(verifiedPackId, LIFECYCLE_STATES.UPLOADING);
  await store.transitionPack(verifiedPackId, LIFECYCLE_STATES.DURABLY_STORED, { physicalStorageLocation: verifiedReceipt.physicalStorageLocation });
  await store.transitionPack(verifiedPackId, LIFECYCLE_STATES.STORAGE_VERIFIED, { receipt: verifiedReceipt });

  // Sole surviving copy (hasVerifiedRemoteCopy: false) -> BLOCKED
  const soleCheck = await canDeleteLocalOriginal({
    filePath: origFile,
    packId: verifiedPackId,
    assetId: `${verifiedPackId}/albedo`,
    store,
    hasVerifiedRemoteCopy: false,
    now: Date.parse(verifiedAt) + 48 * 3_600_000,
  });
  assert.equal(soleCheck.allowed, false);
  assert.equal(soleCheck.code, 'UNSAFE_CLEANUP_BLOCKED');
  assert.match(soleCheck.reasons.join('\n'), /sole surviving copy/i);

  // Retention not yet satisfied (only 12h elapsed < 24h) -> BLOCKED
  const earlyCheck = await canDeleteLocalOriginal({
    filePath: origFile,
    packId: verifiedPackId,
    assetId: `${verifiedPackId}/albedo`,
    store,
    now: Date.parse(verifiedAt) + 12 * 3_600_000,
  });
  assert.equal(earlyCheck.allowed, false);
  assert.match(earlyCheck.reasons.join('\n'), /Retention policy not satisfied/);

  // Attempting to weaken retention below 24h -> BLOCKED
  const weakenedRetention = await canDeleteLocalOriginal({
    filePath: origFile,
    packId: verifiedPackId,
    assetId: `${verifiedPackId}/albedo`,
    store,
    minRetentionHours: 1,
    now: Date.parse(verifiedAt) + 48 * 3_600_000,
  });
  assert.equal(weakenedRetention.allowed, false);
  assert.match(weakenedRetention.reasons.join('\n'), /minimum 24h/i);

  // Local file SHA-256 mismatch -> BLOCKED
  const alteredFile = path.join(dir, 'altered-original.png');
  await writeFile(alteredFile, makeMinimalPng(256, 256));
  const mismatchCheck = await canDeleteLocalOriginal({
    filePath: alteredFile,
    packId: verifiedPackId,
    assetId: `${verifiedPackId}/albedo`,
    store,
    now: Date.parse(verifiedAt) + 30 * 3_600_000,
  });
  assert.equal(mismatchCheck.allowed, false);
  assert.match(mismatchCheck.reasons.join('\n'), /does not match verified receipt/);

  // Fail-closed batch: 1 valid + 1 blocked deletes NEITHER
  await assert.rejects(
    safeCleanupOriginals(
      [
        { filePath: origFile, packId: verifiedPackId, assetId: `${verifiedPackId}/albedo` },
        { filePath: alteredFile, packId: verifiedPackId, assetId: `${verifiedPackId}/albedo` },
      ],
      { store, now: Date.parse(verifiedAt) + 30 * 3_600_000 },
    ),
    err => err instanceof LifecycleError && err.code === 'UNSAFE_CLEANUP_BLOCKED',
  );
  assert.equal(existsSync(origFile), true, 'fail-closed batch must not delete valid file when sibling fails');

  // 3) All 4 invariants satisfied (>= 24h retention, matching streaming SHA-256, verified remote receipt, not sole copy) -> ALLOWED!
  const cleaned = await safeCleanupOriginals(
    [{ filePath: origFile, packId: verifiedPackId, assetId: `${verifiedPackId}/albedo`, expectedSha256: origHash }],
    {
      store,
      minRetentionHours: DEFAULT_MIN_RETENTION_HOURS,
      now: Date.parse(verifiedAt) + 25 * 3_600_000,
      logger,
    },
  );
  assert.equal(cleaned.deleted.length, 1);
  assert.equal(existsSync(origFile), false, 'verified original should be removed only after all safety checks pass');
});

test('enforced registration and public release gates block CATALOG_BEFORE_MEDIA', async t => {
  const dir = await tempDir(t);
  const store = new LifecycleStore(dir);
  const packId = 'gated-lut-pack';
  const cubeBuf = makeMinimalCube('Gate Test LUT', 2);
  const cubeHash = sha256(cubeBuf);
  const cubePath = path.join(dir, 'gate-test.cube');
  await writeFile(cubePath, cubeBuf);

  const catalogAssets = [
    {
      id: `${packId}/gate-test`,
      format: 'cube',
      bytes: cubeBuf.length,
      sha256: cubeHash,
    },
  ];

  // Pack in GENERATED cannot register into catalog/<pack>.json
  await store.createPack(packId);
  await store.transitionPack(packId, LIFECYCLE_STATES.GENERATED);
  await assert.rejects(
    assertReadyForCatalogRegistration({ packId, assets: catalogAssets, store }),
    err => err instanceof LifecycleError && err.code === 'CATALOG_REGISTRATION_BLOCKED',
  );

  // Verify locally -> transitions to LOCALLY_VERIFIED
  await verifyLocalPack({
    packId,
    assets: [{ assetId: `${packId}/gate-test`, filePath: cubePath, format: 'cube', expectedSha256: cubeHash, expectedBytes: cubeBuf.length }],
    store,
  });

  // Catalog registration now succeeds and records durable pendingUpload=true!
  const reg = await assertReadyForCatalogRegistration({
    packId,
    assets: catalogAssets,
    store,
    sourceCommit: '1e12d21',
  });
  assert.equal(reg.ok, true);
  assert.equal(reg.pendingUpload, true);
  const afterReg = await store.getPack(packId);
  assert.ok(afterReg.catalogRegisteredAt);
  assert.equal(afterReg.pendingUpload, true);

  // Promoting to public release WITHOUT STORAGE_VERIFIED receipt MUST FAIL (blocks CATALOG_BEFORE_MEDIA!)
  await assert.rejects(
    assertReadyForPublicRelease({ packId, assets: catalogAssets, store }),
    err => err instanceof LifecycleError && err.code === 'PUBLIC_RELEASE_BLOCKED',
  );

  // Upload and storage-verify with durable receipt -> public release gate now passes!
  await store.transitionPack(packId, LIFECYCLE_STATES.UPLOADING);
  await store.transitionPack(packId, LIFECYCLE_STATES.DURABLY_STORED, {
    physicalStorageLocation: 's3://openassets/files/gated-lut-pack/gate-test.cube',
  });
  const receipt = createPublicationReceipt({
    packId,
    assetId: null,
    expectedSha256: cubeHash,
    actualSha256: cubeHash,
    bytes: cubeBuf.length,
    format: 'cube',
    physicalStorageLocation: 's3://openassets/files/gated-lut-pack',
    sourceCommit: '1e12d21',
    releaseRevision: 'rev-2027-01',
    state: LIFECYCLE_STATES.STORAGE_VERIFIED,
    assets: [
      {
        assetId: `${packId}/gate-test`,
        expectedSha256: cubeHash,
        actualSha256: cubeHash,
        bytes: cubeBuf.length,
        format: 'cube',
        physicalStorageLocation: 's3://openassets/files/gated-lut-pack/gate-test.cube',
      },
    ],
  });
  await store.transitionPack(packId, LIFECYCLE_STATES.STORAGE_VERIFIED, { receipt });

  const rel = await assertReadyForPublicRelease({ packId, assets: catalogAssets, store });
  assert.equal(rel.ok, true);
  assert.equal(rel.state, LIFECYCLE_STATES.STORAGE_VERIFIED);
  assert.equal(rel.receiptId, receipt.receiptId);
});

test('generate-image.mjs lifecycle hooks track GENERATING->GENERATED->LOCALLY_VERIFIED and enforce safe cleanup/overwrite guards', async t => {
  const cwd = await tempDir(t, 'oa-genimg-lc-');
  const lifecycleDir = path.join(cwd, 'lifecycle-state');
  const validPng = makeMinimalPng(128, 128);
  const validHash = sha256(validPng);

  const okFetch = async () => new Response(JSON.stringify({
    data: [{ b64_json: validPng.toString('base64') }],
  }), { status: 200 });

  // 1) Valid PNG transitions GENERATING -> GENERATED -> LOCALLY_VERIFIED in lifecycle store
  const res = await generateImage(
    { prompt: 'ruby icon', out: 'icons/ruby.png', packId: 'hero-icons', assetId: 'hero-icons/ruby' },
    { cwd, fetch: okFetch, apiKey: 'test-key', lifecycleDir },
  );
  assert.equal(res.status, 'generated');
  assert.equal(res.lifecycle.packId, 'hero-icons');
  assert.equal(res.files[0].lifecycle.state, LIFECYCLE_STATES.LOCALLY_VERIFIED);
  assert.equal(res.files[0].lifecycle.width, 128);
  assert.equal(res.files[0].lifecycle.height, 128);

  const store = new LifecycleStore(lifecycleDir);
  const trackedAsset = await store.getAsset('hero-icons', 'hero-icons/ruby');
  assert.equal(trackedAsset.state, LIFECYCLE_STATES.LOCALLY_VERIFIED);
  assert.equal(trackedAsset.sha256, validHash);

  // 2) Attempting --overwrite on an unverified tracked original is blocked with UNSAFE_CLEANUP_BLOCKED!
  await assert.rejects(
    generateImage(
      { prompt: 'ruby icon v2', out: 'icons/ruby.png', packId: 'hero-icons', assetId: 'hero-icons/ruby' },
      { cwd, fetch: okFetch, apiKey: 'test-key', lifecycleDir, overwrite: true },
    ),
    err => err instanceof LifecycleError && err.code === 'UNSAFE_CLEANUP_BLOCKED',
  );

  // 3) Attempting cleanupGeneratedOriginal before STORAGE_VERIFIED is blocked
  await assert.rejects(
    cleanupGeneratedOriginal({
      filePath: res.files[0].path,
      packId: 'hero-icons',
      assetId: 'hero-icons/ruby',
      lifecycleDir,
    }),
    err => err instanceof LifecycleError && err.code === 'UNSAFE_CLEANUP_BLOCKED',
  );
  assert.equal(existsSync(res.files[0].path), true);

  // 4) Corrupt API image bytes fail local verification and mark asset FAILED
  const corruptFetch = async () => new Response(JSON.stringify({
    data: [{ b64_json: Buffer.from('NOT-A-PNG-PAYLOAD').toString('base64') }],
  }), { status: 200 });
  await assert.rejects(
    generateImage(
      { prompt: 'broken icon', out: 'icons/broken.png', packId: 'hero-icons', assetId: 'hero-icons/broken' },
      { cwd, fetch: corruptFetch, apiKey: 'test-key', lifecycleDir },
    ),
    err => err instanceof LifecycleError && err.code === 'LOCAL_VERIFICATION_FAILED',
  );
  assert.equal((await store.getAsset('hero-icons', 'hero-icons/broken')).state, LIFECYCLE_STATES.FAILED);

  // 5) After verified remote storage receipt + >= 24h retention, cleanupGeneratedOriginal succeeds
  const verifiedAt = '2026-12-30T00:00:00.000Z';
  const receipt = createPublicationReceipt({
    packId: 'hero-icons',
    assetId: 'hero-icons/ruby',
    expectedSha256: validHash,
    actualSha256: validHash,
    bytes: validPng.length,
    format: 'png',
    physicalStorageLocation: 's3://openassets/files/hero-icons/ruby.png',
    sourceCommit: '1e12d21',
    releaseRevision: 'rev-1',
    verifiedAt,
    state: LIFECYCLE_STATES.STORAGE_VERIFIED,
  });
  await store.transitionPack('hero-icons', LIFECYCLE_STATES.GENERATED);
  await store.transitionPack('hero-icons', LIFECYCLE_STATES.LOCALLY_VERIFIED, { evidence: { assetCount: 1 } });
  await store.transitionPack('hero-icons', LIFECYCLE_STATES.UPLOADING);
  await store.transitionPack('hero-icons', LIFECYCLE_STATES.DURABLY_STORED, { physicalStorageLocation: receipt.physicalStorageLocation });
  await store.transitionPack('hero-icons', LIFECYCLE_STATES.STORAGE_VERIFIED, { receipt });
  await store.transitionAsset('hero-icons', 'hero-icons/ruby', LIFECYCLE_STATES.UPLOADING);
  await store.transitionAsset('hero-icons', 'hero-icons/ruby', LIFECYCLE_STATES.DURABLY_STORED, { physicalStorageLocation: receipt.physicalStorageLocation });
  await store.transitionAsset('hero-icons', 'hero-icons/ruby', LIFECYCLE_STATES.STORAGE_VERIFIED, { receipt });

  const cleaned = await cleanupGeneratedOriginal({
    filePath: res.files[0].path,
    packId: 'hero-icons',
    assetId: 'hero-icons/ruby',
    lifecycleDir,
    now: Date.parse(verifiedAt) + 25 * 3_600_000,
  });
  assert.equal(cleaned.deleted.length, 1);
  assert.equal(existsSync(res.files[0].path), false);
});
