// SPDX-License-Identifier: MIT
/**
 * Shared ingestion, storage verification, cleanup safety, and publication lifecycle library for OpenAssets.
 * Zero external npm dependencies (pure Node ESM). Works across all asset families (textures, PBR, terrain,
 * sprites, 3D models, SFX, music, skyboxes, HDR, LUTs) and supports concurrent per-pack agent execution
 * with atomic write-and-rename snapshots plus append-only JSONL event ledgers.
 */
import { createHash, randomBytes } from 'node:crypto';
import {
  appendFileSync,
  closeSync,
  createReadStream,
  existsSync,
  fstatSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { appendFile, mkdir, open, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import {
  ASSET_FORMAT_POLICY,
  PIPELINE_VERSION,
  SUPPORTED_FORMATS,
  assertFormatPolicy,
  getFormatPolicy,
} from './asset-policy.mjs';

export { ASSET_FORMAT_POLICY, PIPELINE_VERSION, SUPPORTED_FORMATS, assertFormatPolicy, getFormatPolicy };

export const LIFECYCLE_SCHEMA_VERSION = 2;
export const RECEIPT_SCHEMA_VERSION = 2;
export const DEFAULT_MIN_RETENTION_HOURS = 24;
export const MAX_RETRY_HISTORY = 20;

export const PREVIEW_STATUSES = Object.freeze({
  NOT_REQUIRED: 'not_required',
  PENDING: 'pending',
  GENERATED: 'generated',
  VERIFIED: 'verified',
  FAILED: 'failed',
});

export const STORAGE_VERIFICATION_STATUSES = Object.freeze({
  PENDING: 'pending',
  VERIFIED: 'verified',
  FAILED: 'failed',
});

export const WEBSITE_STATUSES = Object.freeze({
  PENDING: 'pending',
  QUEUED: 'queued',
  BUILT: 'built',
  PUBLISHED: 'published',
  FAILED: 'failed',
});

export const SEARCH_INDEX_STATUSES = Object.freeze({
  PENDING: 'pending',
  INDEXED: 'indexed',
  STALE: 'stale',
  FAILED: 'failed',
});

export const PRODUCTION_VERIFICATION_STATUSES = Object.freeze({
  PENDING: 'pending',
  VERIFIED: 'verified',
  FAILED: 'failed',
});

const EXCEPTION_STATES_SET = new Set([
  'RETRY_PENDING',
  'RECOVERY_REQUIRED',
  'FAILED',
  'SUPERSEDED',
  'RETIRED',
]);

const PACK_ID_RE = /^[a-z0-9-]+$/;
const ASSET_ID_RE = /^[a-z0-9-]+\/[a-z0-9-]+$/;
const SHA256_RE = /^[a-f0-9]{64}$/;

/** Exact 15-state ingestion and publication lifecycle state machine. */
export const LIFECYCLE_STATES = Object.freeze({
  // Happy path (10 states)
  GENERATING: 'GENERATING',
  GENERATED: 'GENERATED',
  LOCALLY_VERIFIED: 'LOCALLY_VERIFIED',
  UPLOADING: 'UPLOADING',
  DURABLY_STORED: 'DURABLY_STORED',
  STORAGE_VERIFIED: 'STORAGE_VERIFIED',
  READY_TO_PUBLISH: 'READY_TO_PUBLISH',
  PUBLISHING: 'PUBLISHING',
  PUBLICLY_VERIFIED: 'PUBLICLY_VERIFIED',
  PUBLISHED: 'PUBLISHED',
  // Exception / terminal states (5 states)
  RETRY_PENDING: 'RETRY_PENDING',
  RECOVERY_REQUIRED: 'RECOVERY_REQUIRED',
  FAILED: 'FAILED',
  SUPERSEDED: 'SUPERSEDED',
  RETIRED: 'RETIRED',
});

export const HAPPY_PATH_STATES = Object.freeze([
  LIFECYCLE_STATES.GENERATING,
  LIFECYCLE_STATES.GENERATED,
  LIFECYCLE_STATES.LOCALLY_VERIFIED,
  LIFECYCLE_STATES.UPLOADING,
  LIFECYCLE_STATES.DURABLY_STORED,
  LIFECYCLE_STATES.STORAGE_VERIFIED,
  LIFECYCLE_STATES.READY_TO_PUBLISH,
  LIFECYCLE_STATES.PUBLISHING,
  LIFECYCLE_STATES.PUBLICLY_VERIFIED,
  LIFECYCLE_STATES.PUBLISHED,
]);

export const EXCEPTION_STATES = Object.freeze([
  LIFECYCLE_STATES.RETRY_PENDING,
  LIFECYCLE_STATES.RECOVERY_REQUIRED,
  LIFECYCLE_STATES.FAILED,
  LIFECYCLE_STATES.SUPERSEDED,
  LIFECYCLE_STATES.RETIRED,
]);

export const ALL_LIFECYCLE_STATES = Object.freeze([...HAPPY_PATH_STATES, ...EXCEPTION_STATES]);
const ALL_STATES_SET = new Set(ALL_LIFECYCLE_STATES);

export const LOCALLY_VERIFIED_OR_LATER = new Set([
  LIFECYCLE_STATES.LOCALLY_VERIFIED,
  LIFECYCLE_STATES.UPLOADING,
  LIFECYCLE_STATES.DURABLY_STORED,
  LIFECYCLE_STATES.STORAGE_VERIFIED,
  LIFECYCLE_STATES.READY_TO_PUBLISH,
  LIFECYCLE_STATES.PUBLISHING,
  LIFECYCLE_STATES.PUBLICLY_VERIFIED,
  LIFECYCLE_STATES.PUBLISHED,
]);

export const STORAGE_VERIFIED_OR_LATER = new Set([
  LIFECYCLE_STATES.STORAGE_VERIFIED,
  LIFECYCLE_STATES.READY_TO_PUBLISH,
  LIFECYCLE_STATES.PUBLISHING,
  LIFECYCLE_STATES.PUBLICLY_VERIFIED,
  LIFECYCLE_STATES.PUBLISHED,
]);

export const CLEANUP_ELIGIBLE_STATES = new Set([
  LIFECYCLE_STATES.STORAGE_VERIFIED,
  LIFECYCLE_STATES.READY_TO_PUBLISH,
  LIFECYCLE_STATES.PUBLICLY_VERIFIED,
  LIFECYCLE_STATES.PUBLISHED,
]);

/**
 * Strictly enforced state transitions.
 * Happy-path transitions may advance by one step only; exception transitions cannot skip verification gates
 * because evidence invariants are also enforced on every transition.
 */
export const ALLOWED_TRANSITIONS = Object.freeze({
  [LIFECYCLE_STATES.GENERATING]: new Set([
    LIFECYCLE_STATES.GENERATED,
    LIFECYCLE_STATES.RETRY_PENDING,
    LIFECYCLE_STATES.FAILED,
    LIFECYCLE_STATES.SUPERSEDED,
  ]),
  [LIFECYCLE_STATES.GENERATED]: new Set([
    LIFECYCLE_STATES.LOCALLY_VERIFIED,
    LIFECYCLE_STATES.RETRY_PENDING,
    LIFECYCLE_STATES.RECOVERY_REQUIRED,
    LIFECYCLE_STATES.FAILED,
    LIFECYCLE_STATES.SUPERSEDED,
  ]),
  [LIFECYCLE_STATES.LOCALLY_VERIFIED]: new Set([
    LIFECYCLE_STATES.UPLOADING,
    LIFECYCLE_STATES.RETRY_PENDING,
    LIFECYCLE_STATES.RECOVERY_REQUIRED,
    LIFECYCLE_STATES.FAILED,
    LIFECYCLE_STATES.SUPERSEDED,
  ]),
  [LIFECYCLE_STATES.UPLOADING]: new Set([
    LIFECYCLE_STATES.DURABLY_STORED,
    LIFECYCLE_STATES.RETRY_PENDING,
    LIFECYCLE_STATES.RECOVERY_REQUIRED,
    LIFECYCLE_STATES.FAILED,
    LIFECYCLE_STATES.SUPERSEDED,
  ]),
  [LIFECYCLE_STATES.DURABLY_STORED]: new Set([
    LIFECYCLE_STATES.STORAGE_VERIFIED,
    LIFECYCLE_STATES.RETRY_PENDING,
    LIFECYCLE_STATES.RECOVERY_REQUIRED,
    LIFECYCLE_STATES.FAILED,
    LIFECYCLE_STATES.SUPERSEDED,
  ]),
  [LIFECYCLE_STATES.STORAGE_VERIFIED]: new Set([
    LIFECYCLE_STATES.READY_TO_PUBLISH,
    LIFECYCLE_STATES.RETRY_PENDING,
    LIFECYCLE_STATES.RECOVERY_REQUIRED,
    LIFECYCLE_STATES.FAILED,
    LIFECYCLE_STATES.SUPERSEDED,
    LIFECYCLE_STATES.RETIRED,
  ]),
  [LIFECYCLE_STATES.READY_TO_PUBLISH]: new Set([
    LIFECYCLE_STATES.PUBLISHING,
    LIFECYCLE_STATES.RETRY_PENDING,
    LIFECYCLE_STATES.RECOVERY_REQUIRED,
    LIFECYCLE_STATES.FAILED,
    LIFECYCLE_STATES.SUPERSEDED,
    LIFECYCLE_STATES.RETIRED,
  ]),
  [LIFECYCLE_STATES.PUBLISHING]: new Set([
    LIFECYCLE_STATES.PUBLICLY_VERIFIED,
    LIFECYCLE_STATES.RETRY_PENDING,
    LIFECYCLE_STATES.RECOVERY_REQUIRED,
    LIFECYCLE_STATES.FAILED,
    LIFECYCLE_STATES.SUPERSEDED,
  ]),
  [LIFECYCLE_STATES.PUBLICLY_VERIFIED]: new Set([
    LIFECYCLE_STATES.PUBLISHED,
    LIFECYCLE_STATES.RETRY_PENDING,
    LIFECYCLE_STATES.RECOVERY_REQUIRED,
    LIFECYCLE_STATES.FAILED,
    LIFECYCLE_STATES.SUPERSEDED,
  ]),
  [LIFECYCLE_STATES.PUBLISHED]: new Set([
    LIFECYCLE_STATES.RECOVERY_REQUIRED,
    LIFECYCLE_STATES.SUPERSEDED,
    LIFECYCLE_STATES.RETIRED,
  ]),
  [LIFECYCLE_STATES.RETRY_PENDING]: new Set([
    LIFECYCLE_STATES.GENERATING,
    LIFECYCLE_STATES.UPLOADING,
    LIFECYCLE_STATES.PUBLISHING,
    LIFECYCLE_STATES.RECOVERY_REQUIRED,
    LIFECYCLE_STATES.FAILED,
    LIFECYCLE_STATES.SUPERSEDED,
  ]),
  [LIFECYCLE_STATES.RECOVERY_REQUIRED]: new Set([
    LIFECYCLE_STATES.GENERATING,
    LIFECYCLE_STATES.UPLOADING,
    LIFECYCLE_STATES.RETRY_PENDING,
    LIFECYCLE_STATES.FAILED,
    LIFECYCLE_STATES.SUPERSEDED,
    LIFECYCLE_STATES.RETIRED,
  ]),
  [LIFECYCLE_STATES.FAILED]: new Set([
    LIFECYCLE_STATES.RETRY_PENDING,
    LIFECYCLE_STATES.RECOVERY_REQUIRED,
    LIFECYCLE_STATES.SUPERSEDED,
    LIFECYCLE_STATES.RETIRED,
  ]),
  [LIFECYCLE_STATES.SUPERSEDED]: new Set([
    LIFECYCLE_STATES.RETIRED,
  ]),
  [LIFECYCLE_STATES.RETIRED]: new Set([]),
});

export class LifecycleError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'LifecycleError';
    this.code = code;
    this.details = details;
  }
}

export class ConcurrencyConflictError extends LifecycleError {
  constructor(message, details = {}) {
    super('CONCURRENCY_CONFLICT', message, details);
    this.name = 'ConcurrencyConflictError';
  }
}

const cmpCodepoint = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function canonicalize(value) {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(canonicalize);
  const out = {};
  for (const k of Object.keys(value).sort(cmpCodepoint)) {
    const v = value[k];
    if (v !== undefined) out[k] = canonicalize(v);
  }
  return out;
}

function normalizeFormat(raw) {
  if (typeof raw !== 'string') return '';
  const lower = raw.trim().toLowerCase().replace(/^\./, '');
  return lower === 'jpeg' ? 'jpg' : lower;
}

function normalizeSha256(raw) {
  return typeof raw === 'string' ? raw.trim().toLowerCase() : '';
}

function assertValidPackId(packId) {
  if (typeof packId !== 'string' || !PACK_ID_RE.test(packId)) {
    throw new LifecycleError('INVALID_PACK_ID', `Invalid packId "${String(packId)}" (expected /^[a-z0-9-]+$/)`, { packId });
  }
}

function assertValidAssetId(assetId, packId = null) {
  if (typeof assetId !== 'string' || !ASSET_ID_RE.test(assetId)) {
    throw new LifecycleError('INVALID_ASSET_ID', `Invalid assetId "${String(assetId)}" (expected <packId>/<slug>)`, { assetId });
  }
  if (packId && assetId.split('/')[0] !== packId) {
    throw new LifecycleError('INVALID_ASSET_ID', `Asset "${assetId}" does not belong to pack "${packId}"`, { assetId, packId });
  }
}

export function isValidState(state) {
  return typeof state === 'string' && ALL_STATES_SET.has(state);
}

export function isValidTransition(fromState, toState) {
  if (!isValidState(fromState) || !isValidState(toState)) return false;
  return ALLOWED_TRANSITIONS[fromState].has(toState);
}

export function assertValidTransition(fromState, toState, context = {}) {
  if (!isValidState(fromState)) {
    throw new LifecycleError('INVALID_STATE', `Unknown lifecycle source state "${String(fromState)}"`, { fromState, toState, ...context });
  }
  if (!isValidState(toState)) {
    throw new LifecycleError('INVALID_STATE', `Unknown lifecycle target state "${String(toState)}"`, { fromState, toState, ...context });
  }
  if (!ALLOWED_TRANSITIONS[fromState].has(toState)) {
    throw new LifecycleError(
      'ILLEGAL_TRANSITION',
      `Illegal lifecycle transition ${fromState} -> ${toState}${context.packId ? ` for pack "${context.packId}"` : ''}`,
      { fromState, toState, allowed: [...ALLOWED_TRANSITIONS[fromState]], ...context },
    );
  }
}

function assertTransitionInvariants(record, toState, opts = {}) {
  const ctx = { packId: record.packId, assetId: record.assetId ?? null, fromState: record.state, toState };
  if (toState === LIFECYCLE_STATES.UPLOADING) {
    if (!record.localVerifiedAt) {
      throw new LifecycleError(
        'MISSING_PREREQUISITE',
        `Cannot enter UPLOADING without prior LOCALLY_VERIFIED evidence for ${record.assetId || record.packId}`,
        ctx,
      );
    }
  }
  if (toState === LIFECYCLE_STATES.STORAGE_VERIFIED) {
    const ev = opts.receipt ?? opts.evidence ?? null;
    if (ev && ev.expectedSha256 && ev.actualSha256 && normalizeSha256(ev.expectedSha256) !== normalizeSha256(ev.actualSha256)) {
      throw new LifecycleError(
        'STORAGE_VERIFICATION_FAILED',
        `Storage verification checksum mismatch for ${record.assetId || record.packId}`,
        { ...ctx, expectedSha256: ev.expectedSha256, actualSha256: ev.actualSha256 },
      );
    }
    if (opts.receipt) {
      const check = verifyPublicationReceipt(opts.receipt, {
        expectedPackId: record.packId,
        expectedAssetId: record.assetId ?? undefined,
      });
      if (!check.ok) {
        throw new LifecycleError(
          'INVALID_RECEIPT',
          `Cannot transition to STORAGE_VERIFIED with invalid receipt: ${check.errors.join('; ')}`,
          { ...ctx, errors: check.errors },
        );
      }
    }
  }
  if (toState === LIFECYCLE_STATES.READY_TO_PUBLISH) {
    if (!record.storageVerifiedAt) {
      throw new LifecycleError(
        'MISSING_PREREQUISITE',
        `Cannot enter READY_TO_PUBLISH without STORAGE_VERIFIED status for ${record.assetId || record.packId}`,
        ctx,
      );
    }
  }
  if (toState === LIFECYCLE_STATES.PUBLISHING) {
    if (!record.storageVerifiedAt || !record.readyToPublishAt) {
      throw new LifecycleError(
        'MISSING_PREREQUISITE',
        `Cannot enter PUBLISHING without STORAGE_VERIFIED and READY_TO_PUBLISH for ${record.assetId || record.packId}`,
        ctx,
      );
    }
  }
  if (toState === LIFECYCLE_STATES.PUBLISHED) {
    if (!record.storageVerifiedAt || !record.publiclyVerifiedAt) {
      throw new LifecycleError(
        'MISSING_PREREQUISITE',
        `Cannot enter PUBLISHED without STORAGE_VERIFIED and PUBLICLY_VERIFIED for ${record.assetId || record.packId}`,
        ctx,
      );
    }
  }
}

/** Stream SHA-256 and exact byte count without loading multi-GB files into RAM. */
export async function hashFileStreaming(filePath) {
  return await new Promise((resolvePromise, rejectPromise) => {
    const hash = createHash('sha256');
    let bytes = 0;
    const stream = createReadStream(filePath, { highWaterMark: 1024 * 1024 });
    stream.on('data', chunk => {
      bytes += chunk.length;
      hash.update(chunk);
    });
    stream.on('error', rejectPromise);
    stream.on('end', () => {
      resolvePromise({ sha256: hash.digest('hex'), bytes });
    });
  });
}

function inspectFormatBuffer(buf, totalBytes, declaredFormat) {
  const format = normalizeFormat(declaredFormat);
  const errors = [];
  let width = null;
  let height = null;

  if (!SUPPORTED_FORMATS.has(format)) {
    errors.push(`Unsupported format "${declaredFormat}"`);
    return { ok: false, format, width, height, errors };
  }
  if (!Number.isSafeInteger(totalBytes) || totalBytes <= 0) {
    errors.push('File is empty (0 bytes)');
    return { ok: false, format, width, height, errors };
  }

  switch (format) {
    case 'png': {
      const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
      if (buf.length < 24 || !PNG_SIG.every((b, i) => buf[i] === b)) {
        errors.push('Invalid PNG magic bytes');
      } else if (buf.subarray(12, 16).toString('ascii') !== 'IHDR') {
        errors.push('Missing PNG IHDR chunk');
      } else {
        width = buf.readUInt32BE(16);
        height = buf.readUInt32BE(20);
        if (width <= 0 || height <= 0) errors.push(`Invalid PNG dimensions ${width}x${height}`);
      }
      break;
    }
    case 'webp': {
      if (buf.length < 16 || buf.subarray(0, 4).toString('ascii') !== 'RIFF' || buf.subarray(8, 12).toString('ascii') !== 'WEBP') {
        errors.push('Invalid WebP RIFF/WEBP magic bytes');
      } else {
        const chunk = buf.subarray(12, 16).toString('ascii');
        if (chunk === 'VP8X' && buf.length >= 30) {
          width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
          height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
        } else if (chunk === 'VP8L' && buf.length >= 25 && buf[20] === 0x2f) {
          const bits = buf.readUInt32LE(21);
          width = (bits & 0x3fff) + 1;
          height = ((bits >> 14) & 0x3fff) + 1;
        } else if (chunk === 'VP8 ' && buf.length >= 30 && buf[23] === 0x9d && buf[24] === 0x01 && buf[25] === 0x2a) {
          width = buf.readUInt16LE(26) & 0x3fff;
          height = buf.readUInt16LE(28) & 0x3fff;
        }
        if ((width !== null && width <= 0) || (height !== null && height <= 0)) {
          errors.push(`Invalid WebP dimensions ${width}x${height}`);
        }
      }
      break;
    }
    case 'jpg': {
      if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff) {
        errors.push('Invalid JPEG magic bytes');
      } else {
        let offset = 2;
        while (offset + 4 <= buf.length) {
          if (buf[offset] !== 0xff) break;
          while (offset < buf.length && buf[offset] === 0xff) offset++;
          if (offset >= buf.length) break;
          const marker = buf[offset++];
          if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
            continue;
          }
          if (offset + 2 > buf.length) break;
          const segLen = buf.readUInt16BE(offset);
          if (segLen < 2) break;
          const isSof = (marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7)
            || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf);
          if (isSof && offset + 7 <= buf.length) {
            height = buf.readUInt16BE(offset + 3);
            width = buf.readUInt16BE(offset + 5);
            if (width <= 0 || height <= 0) errors.push(`Invalid JPEG dimensions ${width}x${height}`);
            break;
          }
          offset += segLen;
        }
      }
      break;
    }
    case 'glb': {
      if (buf.length < 20) {
        errors.push('Invalid GLB header (< 20 bytes)');
      } else {
        const magic = buf.readUInt32LE(0);
        const version = buf.readUInt32LE(4);
        const declaredLen = buf.readUInt32LE(8);
        const jsonLen = buf.readUInt32LE(12);
        const jsonType = buf.readUInt32LE(16);
        if (magic !== 0x46546c67 || version !== 2) {
          errors.push('Invalid GLB 2.0 magic/version header');
        } else if (jsonType !== 0x4e4f534a || declaredLen > totalBytes || 20 + jsonLen > totalBytes) {
          errors.push('Malformed GLB JSON chunk header');
        }
      }
      break;
    }
    case 'wav': {
      if (buf.length < 12 || buf.subarray(0, 4).toString('ascii') !== 'RIFF' || buf.subarray(8, 12).toString('ascii') !== 'WAVE') {
        errors.push('Invalid WAV RIFF/WAVE magic bytes');
      }
      break;
    }
    case 'ogg': {
      if (buf.length < 4 || buf.subarray(0, 4).toString('ascii') !== 'OggS') {
        errors.push('Invalid OGG OggS magic bytes');
      }
      break;
    }
    case 'mp3': {
      const isId3 = buf.length >= 3 && buf.subarray(0, 3).toString('ascii') === 'ID3';
      const isFrameSync = buf.length >= 2 && buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0
        && ((buf[1] >> 3) & 0x03) !== 0x01 && ((buf[1] >> 1) & 0x03) !== 0x00;
      if (!isId3 && !isFrameSync) {
        errors.push('Invalid MP3 magic bytes (expected ID3 tag or MPEG frame sync)');
      }
      break;
    }
    case 'hdr': {
      const headText = buf.subarray(0, Math.min(buf.length, 4096)).toString('latin1');
      if (!headText.startsWith('#?RADIANCE') && !headText.startsWith('#?RGBE')) {
        errors.push('Invalid Radiance HDR magic header (expected #?RADIANCE or #?RGBE)');
      } else {
        const resMatch = headText.match(/(?:^|\r?\n)\s*[+-][YX]\s+(\d+)\s+[+-][XY]\s+(\d+)\s*(?:\r?\n|$)/);
        if (resMatch) {
          const firstAxis = headText.match(/(?:^|\r?\n)\s*([+-][YX])\s+(\d+)\s+([+-][XY])\s+(\d+)/);
          if (firstAxis) {
            if (firstAxis[1].endsWith('Y')) {
              height = Number(firstAxis[2]);
              width = Number(firstAxis[4]);
            } else {
              width = Number(firstAxis[2]);
              height = Number(firstAxis[4]);
            }
          }
        }
      }
      break;
    }
    case 'cube': {
      if (buf.includes(0x00)) {
        errors.push('Invalid .cube LUT file (contains binary NUL bytes)');
      } else {
        const text = buf.subarray(0, Math.min(buf.length, 16384)).toString('utf8');
        const size3d = text.match(/(?:^|\r?\n)\s*LUT_3D_SIZE\s+(\d+)\b/);
        const size1d = text.match(/(?:^|\r?\n)\s*LUT_1D_SIZE\s+(\d+)\b/);
        if (!size3d && !size1d) {
          errors.push('Invalid .cube LUT header (missing LUT_3D_SIZE or LUT_1D_SIZE)');
        } else if (size3d) {
          const n = Number(size3d[1]);
          if (!Number.isInteger(n) || n < 2 || n > 256) errors.push(`Invalid LUT_3D_SIZE ${size3d[1]}`);
        } else if (size1d) {
          const n = Number(size1d[1]);
          if (!Number.isInteger(n) || n < 2 || n > 65536) errors.push(`Invalid LUT_1D_SIZE ${size1d[1]}`);
        }
      }
      break;
    }
  }

  return { ok: errors.length === 0, format, width, height, errors };
}

/** Synchronously inspect a file's magic bytes and header dimensions (reads at most 64 KiB). */
export function inspectFormatHeaderSync(filePath, declaredFormat) {
  let fd;
  try {
    fd = openSync(filePath, 'r');
    const st = fstatSync(fd);
    const totalBytes = st.size;
    const readLen = Math.min(totalBytes, 65536);
    const buf = Buffer.alloc(readLen);
    if (readLen > 0) readSync(fd, buf, 0, readLen, 0);
    return { ...inspectFormatBuffer(buf, totalBytes, declaredFormat), bytes: totalBytes };
  } catch (err) {
    return {
      ok: false,
      format: normalizeFormat(declaredFormat),
      width: null,
      height: null,
      bytes: 0,
      errors: [`Unable to read file ${filePath}: ${err.message}`],
    };
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch {}
    }
  }
}

/** Asynchronously inspect a file's magic bytes and header dimensions (reads at most 64 KiB). */
export async function inspectFormatHeader(filePath, declaredFormat) {
  let fh;
  try {
    fh = await open(filePath, 'r');
    const st = await fh.stat();
    const totalBytes = st.size;
    const readLen = Math.min(totalBytes, 65536);
    const buf = Buffer.alloc(readLen);
    if (readLen > 0) await fh.read(buf, 0, readLen, 0);
    return { ...inspectFormatBuffer(buf, totalBytes, declaredFormat), bytes: totalBytes };
  } catch (err) {
    return {
      ok: false,
      format: normalizeFormat(declaredFormat),
      width: null,
      height: null,
      bytes: 0,
      errors: [`Unable to read file ${filePath}: ${err.message}`],
    };
  } finally {
    if (fh) {
      try { await fh.close(); } catch {}
    }
  }
}

function sleep(ms) {
  return new Promise(resolvePromise => setTimeout(resolvePromise, ms));
}

const SYNC_WAIT_BUF = new Int32Array(new SharedArrayBuffer(4));
function sleepSync(ms) {
  if (ms <= 0) return;
  Atomics.wait(SYNC_WAIT_BUF, 0, 0, ms);
}

/** Deterministic SHA-256 content digest for optimistic concurrency checks on pack files or canonical objects. */
export function computePackContentHash(contentOrObj) {
  if (typeof contentOrObj === 'string' || Buffer.isBuffer(contentOrObj)) {
    return createHash('sha256').update(contentOrObj).digest('hex');
  }
  return createHash('sha256').update(JSON.stringify(canonicalize(contentOrObj))).digest('hex');
}

/**
 * Atomic file write using unique per-PID/random temporary files + fsync + Windows EPERM/EBUSY-safe rename retry.
 * Concurrent workers never collide on shared `.tmp` paths.
 */
export function atomicWriteFileSync(filePath, content, { encoding = 'utf8', maxRetries = 6 } = {}) {
  mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  let fd;
  try {
    fd = openSync(tmpPath, 'w');
    if (Buffer.isBuffer(content)) {
      writeFileSync(fd, content);
    } else {
      writeFileSync(fd, String(content), encoding);
    }
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    let lastErr = null;
    for (let attempt = 0; attempt < maxRetries; attempt++) {
      try {
        renameSync(tmpPath, filePath);
        lastErr = null;
        break;
      } catch (err) {
        if ((err.code === 'EPERM' || err.code === 'EBUSY' || err.code === 'EACCES') && attempt < maxRetries - 1) {
          lastErr = err;
          sleepSync(10 * (attempt + 1));
          continue;
        }
        throw err;
      }
    }
    if (lastErr) throw lastErr;
  } catch (err) {
    if (fd !== undefined) {
      try { closeSync(fd); } catch {}
    }
    try { rmSync(tmpPath, { force: true }); } catch {}
    throw err;
  }
}

function readExistingLockMetaSync(lockPath) {
  try {
    const raw = readFileSync(lockPath, 'utf8');
    const parsed = JSON.parse(raw);
    const acquiredAtMs = Number.isFinite(parsed?.acquiredAtMs)
      ? parsed.acquiredAtMs
      : (parsed?.acquiredAt ? Date.parse(parsed.acquiredAt) : NaN);
    return { ...parsed, acquiredAtMs };
  } catch {
    try {
      const st = statSync(lockPath);
      return { acquiredAtMs: st.mtimeMs, corrupt: true };
    } catch {
      return null;
    }
  }
}

function tryTryAcquirePackLockOnceSync(lockPath, lockDirResolved, packId, owner, staleMs, nowMs) {
  const token = randomBytes(8).toString('hex');
  const acquiredAt = new Date(nowMs).toISOString();
  const meta = {
    packId,
    pid: process.pid,
    owner,
    token,
    acquiredAt,
    acquiredAtMs: nowMs,
    staleMs,
  };
  let fd;
  try {
    // Exclusive atomic creation (O_CREAT | O_EXCL | O_WRONLY)
    fd = openSync(lockPath, 'wx');
    writeFileSync(fd, JSON.stringify(meta, null, 2) + '\n', 'utf8');
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    return {
      acquired: true,
      lock: {
        lockPath,
        lockDir: lockDirResolved,
        packId,
        pid: process.pid,
        owner,
        token,
        acquiredAt,
        acquiredAtMs: nowMs,
        staleMs,
        released: false,
      },
    };
  } catch (err) {
    if (fd !== undefined) {
      try { closeSync(fd); } catch {}
    }
    if (err.code !== 'EEXIST') throw err;
    const existing = readExistingLockMetaSync(lockPath);
    if (!existing) {
      return { acquired: false, retryImmediately: true, holder: null };
    }
    const existingStaleMs = Number.isFinite(staleMs) ? staleMs : 120_000;
    const ageMs = Number.isFinite(existing.acquiredAtMs) ? (nowMs - existing.acquiredAtMs) : Infinity;
    if (ageMs >= existingStaleMs) {
      // Atomic stale-lock recovery: only one racing worker wins the rename and removes the stale lock.
      const staleTmp = `${lockPath}.stale.${process.pid}.${randomBytes(4).toString('hex')}`;
      try {
        renameSync(lockPath, staleTmp);
        try { rmSync(staleTmp, { force: true }); } catch {}
      } catch {
        // Another worker already recovered or released the lock.
      }
      return { acquired: false, retryImmediately: true, holder: existing };
    }
    return { acquired: false, retryImmediately: false, holder: existing };
  }
}

/**
 * Acquire an exclusive per-pack lockfile (`O_CREAT | O_EXCL`) with PID/owner/timestamp metadata
 * and automatic stale-lock recovery.
 */
export function acquirePackLockSync(lockDir, packId, {
  owner = `pid-${process.pid}`,
  staleMs = 120_000,
  waitMs = 5_000,
  pollMs = 20,
  now = null,
} = {}) {
  if (!lockDir || typeof lockDir !== 'string') {
    throw new LifecycleError('INVALID_LOCK_DIR', 'acquirePackLockSync requires a lockDir path');
  }
  assertValidPackId(packId);
  const lockDirResolved = path.resolve(lockDir);
  mkdirSync(lockDirResolved, { recursive: true });
  const lockPath = path.join(lockDirResolved, `${packId}.lock.json`);
  const getNow = typeof now === 'function' ? now : (typeof now === 'number' ? () => now : () => Date.now());
  const deadline = Date.now() + Math.max(0, Number(waitMs) || 0);
  let lastHolder = null;

  for (let attempt = 0; attempt < 10_000; attempt++) {
    const res = tryTryAcquirePackLockOnceSync(lockPath, lockDirResolved, packId, owner, staleMs, getNow());
    if (res.acquired) return res.lock;
    lastHolder = res.holder;
    if (res.retryImmediately) continue;
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      throw new LifecycleError(
        'PACK_LOCK_TIMEOUT',
        `Timed out after ${waitMs}ms acquiring pack lock "${packId}" held by ${lastHolder?.owner ?? 'unknown'} (pid ${lastHolder?.pid ?? '?'})`,
        { packId, lockPath, holder: lastHolder, waitMs },
      );
    }
    sleepSync(Math.min(Math.max(1, pollMs), remaining));
  }
  throw new LifecycleError('PACK_LOCK_TIMEOUT', `Exceeded retry budget acquiring pack lock "${packId}"`, {
    packId,
    lockPath,
    holder: lastHolder,
  });
}

/** Async per-pack lock acquisition (non-blocking polling so concurrent in-process Promises never deadlock). */
export async function acquirePackLock(lockDir, packId, {
  owner = `pid-${process.pid}`,
  staleMs = 120_000,
  waitMs = 5_000,
  pollMs = 15,
  now = null,
} = {}) {
  if (!lockDir || typeof lockDir !== 'string') {
    throw new LifecycleError('INVALID_LOCK_DIR', 'acquirePackLock requires a lockDir path');
  }
  assertValidPackId(packId);
  const lockDirResolved = path.resolve(lockDir);
  mkdirSync(lockDirResolved, { recursive: true });
  const lockPath = path.join(lockDirResolved, `${packId}.lock.json`);
  const getNow = typeof now === 'function' ? now : (typeof now === 'number' ? () => now : () => Date.now());
  const deadline = Date.now() + Math.max(0, Number(waitMs) || 0);
  let lastHolder = null;

  for (let attempt = 0; attempt < 10_000; attempt++) {
    const res = tryTryAcquirePackLockOnceSync(lockPath, lockDirResolved, packId, owner, staleMs, getNow());
    if (res.acquired) return res.lock;
    lastHolder = res.holder;
    if (res.retryImmediately) continue;
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      throw new LifecycleError(
        'PACK_LOCK_TIMEOUT',
        `Timed out after ${waitMs}ms acquiring pack lock "${packId}" held by ${lastHolder?.owner ?? 'unknown'} (pid ${lastHolder?.pid ?? '?'})`,
        { packId, lockPath, holder: lastHolder, waitMs },
      );
    }
    await sleep(Math.min(Math.max(1, pollMs), remaining));
  }
  throw new LifecycleError('PACK_LOCK_TIMEOUT', `Exceeded retry budget acquiring pack lock "${packId}"`, {
    packId,
    lockPath,
    holder: lastHolder,
  });
}

/** Release a per-pack lock handle only if this handle still owns the lock token. */
export function releasePackLockSync(lock) {
  if (!lock || lock.released) return false;
  lock.released = true;
  try {
    if (!existsSync(lock.lockPath)) return false;
    const current = readExistingLockMetaSync(lock.lockPath);
    if (current && current.token && lock.token && current.token !== lock.token) {
      return false;
    }
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        rmSync(lock.lockPath, { force: true });
        return true;
      } catch (err) {
        if ((err.code === 'EPERM' || err.code === 'EBUSY' || err.code === 'EACCES') && attempt < 4) {
          sleepSync(8 * (attempt + 1));
          continue;
        }
        throw err;
      }
    }
    return true;
  } catch (err) {
    if (err.code === 'ENOENT') return false;
    throw err;
  }
}

/** Execute a synchronous callback while holding an exclusive per-pack lock. */
export function withPackLockSync(lockDir, packId, optsOrFn, maybeFn) {
  const opts = typeof optsOrFn === 'function' ? {} : (optsOrFn ?? {});
  const fn = typeof optsOrFn === 'function' ? optsOrFn : maybeFn;
  if (typeof fn !== 'function') {
    throw new LifecycleError('INVALID_ARGUMENT', 'withPackLockSync requires a callback function');
  }
  const lock = acquirePackLockSync(lockDir, packId, opts);
  try {
    return fn(lock);
  } finally {
    releasePackLockSync(lock);
  }
}

/** Execute an async or sync callback while holding an exclusive per-pack lock. */
export async function withPackLock(lockDir, packId, optsOrFn, maybeFn) {
  const opts = typeof optsOrFn === 'function' ? {} : (optsOrFn ?? {});
  const fn = typeof optsOrFn === 'function' ? optsOrFn : maybeFn;
  if (typeof fn !== 'function') {
    throw new LifecycleError('INVALID_ARGUMENT', 'withPackLock requires a callback function');
  }
  const lock = await acquirePackLock(lockDir, packId, opts);
  try {
    return await fn(lock);
  } finally {
    releasePackLockSync(lock);
  }
}

function atomicWriteJsonSync(filePath, payload) {
  atomicWriteFileSync(filePath, JSON.stringify(payload, null, 2) + '\n');
}

async function atomicWriteJson(filePath, payload) {
  await mkdir(path.dirname(filePath), { recursive: true });
  const text = JSON.stringify(payload, null, 2) + '\n';
  const tmpPath = `${filePath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  let fh;
  try {
    fh = await open(tmpPath, 'w');
    await fh.writeFile(text, 'utf8');
    await fh.sync();
    await fh.close();
    fh = undefined;
    let lastErr;
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        await rename(tmpPath, filePath);
        lastErr = null;
        break;
      } catch (err) {
        if ((err.code === 'EPERM' || err.code === 'EBUSY' || err.code === 'EACCES') && attempt < 4) {
          lastErr = err;
          await sleep(8 * (attempt + 1));
          continue;
        }
        throw err;
      }
    }
    if (lastErr) throw lastErr;
  } catch (err) {
    if (fh) {
      try { await fh.close(); } catch {}
    }
    try { await rm(tmpPath, { force: true }); } catch {}
    throw err;
  }
}

function parseJsonlEvents(text) {
  const events = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    try {
      events.push(JSON.parse(line));
    } catch {
      // Ignore a partial trailing crash-line in the append-only ledger while keeping valid committed events.
    }
  }
  return events;
}

function defaultPreviewStatusForFormat(format) {
  if (!format) return PREVIEW_STATUSES.PENDING;
  const parts = String(format).split(',').map(normalizeFormat).filter(Boolean);
  if (!parts.length) return PREVIEW_STATUSES.PENDING;
  const anyNeedsPreview = parts.some(f => {
    const policy = getFormatPolicy(f);
    return policy ? policy.requiresPreview : true;
  });
  return anyNeedsPreview ? PREVIEW_STATUSES.PENDING : PREVIEW_STATUSES.NOT_REQUIRED;
}

function appendRetryEntry(existing, entry) {
  const list = Array.isArray(existing) ? [...existing] : [];
  const next = {
    at: entry.at ?? new Date().toISOString(),
    stage: entry.stage ?? 'UNKNOWN',
    reason: String(entry.reason ?? 'unspecified'),
    attempt: Number.isInteger(entry.attempt) && entry.attempt > 0 ? entry.attempt : list.length + 1,
  };
  list.push(next);
  return list.length > MAX_RETRY_HISTORY ? list.slice(list.length - MAX_RETRY_HISTORY) : list;
}

/**
 * Strictly compute `publicationEligible` and `sitemapEligible` for a pack or asset processing record
 * from format policy + storage verification + preview status + metadata validity + pipeline version.
 */
export function computePublicationEligibility(record, opts = {}) {
  const reasons = [];
  if (!record || typeof record !== 'object') {
    return { eligible: false, sitemapEligible: false, reasons: ['Missing processing record'] };
  }
  const expectedPipelineVersion = opts.expectedPipelineVersion ?? PIPELINE_VERSION;
  const isAsset = Boolean(record.assetId);

  if (EXCEPTION_STATES_SET.has(record.state)) {
    reasons.push(`Record is in non-publishable state ${record.state}`);
  }
  if (!STORAGE_VERIFIED_OR_LATER.has(record.state) || record.storageVerificationStatus !== STORAGE_VERIFICATION_STATUSES.VERIFIED) {
    reasons.push(`Storage verification is not complete (state=${record.state}, storageVerificationStatus=${record.storageVerificationStatus})`);
  }
  if (record.metadataValid === false) {
    reasons.push('Metadata validity check failed');
  }
  if (!Number.isSafeInteger(record.metadataVersion) || record.metadataVersion < 1) {
    reasons.push(`Invalid metadataVersion (${String(record.metadataVersion)})`);
  }
  if (!record.pipelineVersion || record.pipelineVersion !== expectedPipelineVersion) {
    reasons.push(`Pipeline version "${String(record.pipelineVersion ?? 'missing')}" does not match current "${expectedPipelineVersion}"`);
  }

  let policySitemapEligible = true;
  if (isAsset) {
    const policy = record.format ? getFormatPolicy(record.format) : null;
    if (!policy) {
      reasons.push(`Undeclared or missing asset format "${String(record.format)}"`);
      policySitemapEligible = false;
    } else {
      policySitemapEligible = Boolean(policy.sitemapEligible);
      if (record.assetType && !policy.allowedTypes.includes(record.assetType)) {
        reasons.push(`Asset type "${record.assetType}" not allowed for format "${policy.format}"`);
      }
      if (policy.requiresPreview) {
        if (record.previewStatus !== PREVIEW_STATUSES.VERIFIED) {
          reasons.push(`Preview status "${String(record.previewStatus)}" is not verified for visual format "${policy.format}"`);
        }
        if (record.previewUrl === null || (!record.previewUrl && !record.previewSha256)) {
          reasons.push(`Verified preview evidence (previewUrl or previewSha256) is missing for visual format "${policy.format}"`);
        }
      } else if (record.previewStatus === PREVIEW_STATUSES.FAILED) {
        reasons.push(`Preview status is failed for ${record.assetId}`);
      }
    }
    const bytes = record.expectedBytes ?? record.bytes;
    if (!Number.isSafeInteger(bytes) || bytes <= 0) {
      reasons.push(`Missing valid byte count for ${record.assetId}`);
    }
    if (!SHA256_RE.test(normalizeSha256(record.sha256))) {
      reasons.push(`Missing valid sha256 for ${record.assetId}`);
    }
  } else {
    const assetRecords = record.assets && typeof record.assets === 'object' ? Object.values(record.assets) : [];
    if (assetRecords.length > 0) {
      for (const asset of assetRecords) {
        const sub = computePublicationEligibility(asset, opts);
        if (!sub.eligible) {
          reasons.push(`Asset ${asset.assetId} is not publication eligible: ${sub.reasons[0]}`);
        }
      }
    } else {
      if (record.previewStatus !== PREVIEW_STATUSES.VERIFIED && record.previewStatus !== PREVIEW_STATUSES.NOT_REQUIRED) {
        reasons.push(`Pack previewStatus "${String(record.previewStatus)}" is neither verified nor not_required`);
      }
    }
  }

  const eligible = reasons.length === 0;
  return {
    eligible,
    sitemapEligible: eligible && policySitemapEligible,
    reasons,
  };
}

function syncDerivedProcessingFields(record, { isPack = false } = {}) {
  if (!record || typeof record !== 'object') return record;
  if (record.assetType === undefined) record.assetType = isPack ? (record.assetFamily ?? null) : null;
  if (record.format === undefined) record.format = null;
  if (record.sourceStoragePath === undefined) {
    record.sourceStoragePath = record.physicalStorageLocation ?? record.localPath ?? null;
  } else if (record.physicalStorageLocation && !record.sourceStoragePath) {
    record.sourceStoragePath = record.physicalStorageLocation;
  }
  if (record.expectedBytes === undefined) {
    record.expectedBytes = Number.isSafeInteger(record.bytes) ? record.bytes : null;
  } else if (record.bytes !== undefined && record.bytes !== null && record.expectedBytes === null) {
    record.expectedBytes = record.bytes;
  }
  if (record.sha256 === undefined) record.sha256 = null;
  if (!Number.isSafeInteger(record.metadataVersion) || record.metadataVersion < 1) {
    record.metadataVersion = 1;
  }
  if (record.metadataValid === undefined) record.metadataValid = true;
  if (!record.pipelineVersion) record.pipelineVersion = PIPELINE_VERSION;
  if (record.previewUrl === undefined) record.previewUrl = null;
  if (record.previewSha256 === undefined) record.previewSha256 = null;
  if (!record.previewStatus) {
    record.previewStatus = defaultPreviewStatusForFormat(record.format);
  }
  if (!record.storageVerificationStatus) {
    if (STORAGE_VERIFIED_OR_LATER.has(record.state)) {
      record.storageVerificationStatus = STORAGE_VERIFICATION_STATUSES.VERIFIED;
    } else if (record.state === LIFECYCLE_STATES.FAILED || record.state === LIFECYCLE_STATES.RECOVERY_REQUIRED) {
      record.storageVerificationStatus = STORAGE_VERIFICATION_STATUSES.FAILED;
    } else {
      record.storageVerificationStatus = STORAGE_VERIFICATION_STATUSES.PENDING;
    }
  }
  if (!record.websiteStatus) {
    record.websiteStatus = record.state === LIFECYCLE_STATES.PUBLISHED
      ? WEBSITE_STATUSES.PUBLISHED
      : WEBSITE_STATUSES.PENDING;
  }
  if (!record.searchIndexStatus) {
    record.searchIndexStatus = SEARCH_INDEX_STATUSES.PENDING;
  }
  if (!record.productionVerificationStatus) {
    record.productionVerificationStatus = (
      record.state === LIFECYCLE_STATES.PUBLICLY_VERIFIED || record.state === LIFECYCLE_STATES.PUBLISHED
    )
      ? PRODUCTION_VERIFICATION_STATUSES.VERIFIED
      : PRODUCTION_VERIFICATION_STATUSES.PENDING;
  }
  if (record.lastProcessedAt === undefined) {
    record.lastProcessedAt = record.updatedAt ?? record.createdAt ?? null;
  }
  if (record.failureReason === undefined) {
    record.failureReason = record.lastError ?? null;
  }
  if (!Array.isArray(record.retryHistory)) {
    record.retryHistory = [];
  } else if (record.retryHistory.length > MAX_RETRY_HISTORY) {
    record.retryHistory = record.retryHistory.slice(record.retryHistory.length - MAX_RETRY_HISTORY);
  }

  if (isPack && record.assets && typeof record.assets === 'object') {
    const assetValues = Object.values(record.assets);
    for (const asset of assetValues) {
      syncDerivedProcessingFields(asset, { isPack: false });
    }
    if (assetValues.length > 0) {
      const statuses = assetValues.map(a => a.previewStatus);
      if (statuses.some(s => s === PREVIEW_STATUSES.FAILED)) {
        record.previewStatus = PREVIEW_STATUSES.FAILED;
      } else if (statuses.every(s => s === PREVIEW_STATUSES.NOT_REQUIRED)) {
        record.previewStatus = PREVIEW_STATUSES.NOT_REQUIRED;
      } else if (statuses.every(s => s === PREVIEW_STATUSES.VERIFIED || s === PREVIEW_STATUSES.NOT_REQUIRED)) {
        record.previewStatus = PREVIEW_STATUSES.VERIFIED;
      } else if (statuses.some(s => s === PREVIEW_STATUSES.GENERATED || s === PREVIEW_STATUSES.VERIFIED)) {
        record.previewStatus = PREVIEW_STATUSES.GENERATED;
      } else {
        record.previewStatus = PREVIEW_STATUSES.PENDING;
      }
    }
  }

  const eligibility = computePublicationEligibility(record, { expectedPipelineVersion: PIPELINE_VERSION });
  record.publicationEligible = eligibility.eligible;
  record.sitemapEligible = eligibility.sitemapEligible;
  return record;
}

function applyProcessingPatch(record, patch = {}, timestamp = null) {
  if (!patch || typeof patch !== 'object') return;
  if (patch.assetType !== undefined) record.assetType = patch.assetType;
  if (patch.format !== undefined) {
    record.format = patch.format ? normalizeFormat(patch.format) : null;
  }
  if (patch.sourceStoragePath !== undefined) record.sourceStoragePath = patch.sourceStoragePath;
  if (patch.expectedBytes !== undefined) record.expectedBytes = patch.expectedBytes;
  if (patch.sha256 !== undefined) record.sha256 = patch.sha256 ? normalizeSha256(patch.sha256) : null;
  if (patch.metadataValid !== undefined) record.metadataValid = Boolean(patch.metadataValid);
  if (patch.pipelineVersion !== undefined) record.pipelineVersion = patch.pipelineVersion;
  if (patch.previewStatus !== undefined) record.previewStatus = patch.previewStatus;
  if (patch.previewUrl !== undefined) record.previewUrl = patch.previewUrl;
  if (patch.previewSha256 !== undefined) record.previewSha256 = patch.previewSha256 ? normalizeSha256(patch.previewSha256) : null;
  if (patch.storageVerificationStatus !== undefined) record.storageVerificationStatus = patch.storageVerificationStatus;
  if (patch.websiteStatus !== undefined) record.websiteStatus = patch.websiteStatus;
  if (patch.searchIndexStatus !== undefined) record.searchIndexStatus = patch.searchIndexStatus;
  if (patch.productionVerificationStatus !== undefined) record.productionVerificationStatus = patch.productionVerificationStatus;
  if (patch.failureReason !== undefined) {
    record.failureReason = patch.failureReason;
    if (patch.failureReason !== null) record.lastError = patch.failureReason;
  }
  if (patch.retryEntry && typeof patch.retryEntry === 'object') {
    record.retryHistory = appendRetryEntry(record.retryHistory, {
      at: timestamp ?? new Date().toISOString(),
      ...patch.retryEntry,
    });
  }
  if (patch.metadata && typeof patch.metadata === 'object') {
    record.metadata = { ...(record.metadata ?? {}), ...patch.metadata };
  }
  if (patch.incrementMetadataVersion) {
    record.metadataVersion = (Number.isSafeInteger(record.metadataVersion) ? record.metadataVersion : 1) + 1;
    if (record.searchIndexStatus === SEARCH_INDEX_STATUSES.INDEXED) {
      record.searchIndexStatus = SEARCH_INDEX_STATUSES.STALE;
    }
  } else if (Number.isSafeInteger(patch.metadataVersion) && patch.metadataVersion >= 1) {
    record.metadataVersion = patch.metadataVersion;
  }
  if (timestamp) {
    record.updatedAt = timestamp;
    record.lastProcessedAt = timestamp;
  }
}

function applyLifecycleTimestamps(record, toState, timestamp, opts = {}) {
  const fromState = record.state;
  record.state = toState;
  record.updatedAt = timestamp;
  record.lastProcessedAt = timestamp;
  if (toState === LIFECYCLE_STATES.GENERATED) record.generatedAt = timestamp;
  if (toState === LIFECYCLE_STATES.LOCALLY_VERIFIED) {
    record.localVerifiedAt = timestamp;
    if (opts.evidence) {
      record.localVerification = opts.evidence;
      if (opts.evidence.bytes !== undefined) record.expectedBytes = opts.evidence.bytes;
      if (opts.evidence.totalBytes !== undefined && record.expectedBytes === null) record.expectedBytes = opts.evidence.totalBytes;
      if (opts.evidence.sha256 !== undefined) record.sha256 = normalizeSha256(opts.evidence.sha256);
      if (opts.evidence.filePath !== undefined) record.sourceStoragePath = opts.evidence.filePath;
    }
  }
  if (toState === LIFECYCLE_STATES.UPLOADING) record.uploadingAt = timestamp;
  if (toState === LIFECYCLE_STATES.DURABLY_STORED) {
    record.durablyStoredAt = timestamp;
    if (opts.physicalStorageLocation) {
      record.physicalStorageLocation = opts.physicalStorageLocation;
      record.sourceStoragePath = opts.physicalStorageLocation;
    }
  }
  if (toState === LIFECYCLE_STATES.STORAGE_VERIFIED) {
    record.storageVerifiedAt = timestamp;
    record.storageVerificationStatus = STORAGE_VERIFICATION_STATUSES.VERIFIED;
    record.hasVerifiedRemoteCopy = true;
    record.pendingUpload = false;
    record.failureReason = null;
    if (opts.physicalStorageLocation) {
      record.physicalStorageLocation = opts.physicalStorageLocation;
      record.sourceStoragePath = opts.physicalStorageLocation;
    }
    if (opts.receipt) {
      record.receiptId = opts.receipt.receiptId;
      record.physicalStorageLocation = opts.receipt.physicalStorageLocation;
      record.sourceStoragePath = opts.receipt.physicalStorageLocation;
      record.hasVerifiedRemoteCopy = opts.receipt.hasVerifiedRemoteCopy !== false;
      if (opts.receipt.pipelineVersion) record.pipelineVersion = opts.receipt.pipelineVersion;
      if (Number.isSafeInteger(opts.receipt.metadataVersion)) record.metadataVersion = opts.receipt.metadataVersion;
      if (opts.receipt.previewSha256) {
        record.previewSha256 = normalizeSha256(opts.receipt.previewSha256);
        record.previewStatus = PREVIEW_STATUSES.VERIFIED;
      }
      if (opts.receipt.previewUrl) {
        record.previewUrl = opts.receipt.previewUrl;
        if (!record.previewStatus || record.previewStatus === PREVIEW_STATUSES.PENDING) {
          record.previewStatus = PREVIEW_STATUSES.VERIFIED;
        }
      }
      if (record.assets && Array.isArray(opts.receipt.assets)) {
        for (const entry of opts.receipt.assets) {
          const tracked = record.assets[entry.assetId];
          if (!tracked) continue;
          tracked.storageVerificationStatus = STORAGE_VERIFICATION_STATUSES.VERIFIED;
          tracked.expectedBytes = entry.bytes;
          tracked.bytes = entry.bytes;
          tracked.sha256 = normalizeSha256(entry.actualSha256);
          if (entry.physicalStorageLocation) tracked.sourceStoragePath = entry.physicalStorageLocation;
          if (entry.previewSha256) {
            tracked.previewSha256 = normalizeSha256(entry.previewSha256);
            tracked.previewStatus = PREVIEW_STATUSES.VERIFIED;
          }
          if (entry.previewUrl) {
            tracked.previewUrl = entry.previewUrl;
            if (tracked.previewStatus !== PREVIEW_STATUSES.FAILED) {
              tracked.previewStatus = PREVIEW_STATUSES.VERIFIED;
            }
          }
        }
      }
    }
  }
  if (toState === LIFECYCLE_STATES.READY_TO_PUBLISH) record.readyToPublishAt = timestamp;
  if (toState === LIFECYCLE_STATES.PUBLISHING) {
    record.publishingAt = timestamp;
    record.websiteStatus = WEBSITE_STATUSES.QUEUED;
  }
  if (toState === LIFECYCLE_STATES.PUBLICLY_VERIFIED) {
    record.publiclyVerifiedAt = timestamp;
    record.productionVerificationStatus = PRODUCTION_VERIFICATION_STATUSES.VERIFIED;
    if (opts.publicUrl) record.publicUrl = opts.publicUrl;
  }
  if (toState === LIFECYCLE_STATES.PUBLISHED) {
    record.publishedAt = timestamp;
    record.pendingUpload = false;
    record.websiteStatus = WEBSITE_STATUSES.PUBLISHED;
    record.productionVerificationStatus = PRODUCTION_VERIFICATION_STATUSES.VERIFIED;
    if (opts.releaseRevision) record.releaseRevision = opts.releaseRevision;
  }
  if (toState === LIFECYCLE_STATES.FAILED || toState === LIFECYCLE_STATES.RECOVERY_REQUIRED || toState === LIFECYCLE_STATES.RETRY_PENDING) {
    const reason = opts.reason ?? toState;
    if (opts.reason) record.lastError = opts.reason;
    record.failureReason = reason;
    record.retryHistory = appendRetryEntry(record.retryHistory, {
      at: timestamp,
      stage: fromState ?? toState,
      reason,
    });
    if (toState === LIFECYCLE_STATES.FAILED || toState === LIFECYCLE_STATES.RECOVERY_REQUIRED) {
      if (record.storageVerificationStatus !== STORAGE_VERIFICATION_STATUSES.VERIFIED || toState === LIFECYCLE_STATES.RECOVERY_REQUIRED) {
        record.storageVerificationStatus = STORAGE_VERIFICATION_STATUSES.FAILED;
      }
    }
  }
  if (opts.sourceCommit) record.sourceCommit = opts.sourceCommit;
  if (opts.releaseRevision) record.releaseRevision = opts.releaseRevision;
  applyProcessingPatch(record, opts, null);
  syncDerivedProcessingFields(record, { isPack: !record.assetId });
}

function replayPackFromEvents(packId, events) {
  let pack = null;
  for (const ev of events) {
    if (ev.type === 'PACK_CREATED') {
      pack = syncDerivedProcessingFields({
        schemaVersion: LIFECYCLE_SCHEMA_VERSION,
        packId,
        state: LIFECYCLE_STATES.GENERATING,
        assetFamily: ev.assetFamily ?? null,
        assetType: ev.assetType ?? ev.assetFamily ?? null,
        format: ev.format ?? null,
        sourceStoragePath: ev.sourceStoragePath ?? null,
        expectedBytes: ev.expectedBytes ?? null,
        sha256: ev.sha256 ?? null,
        metadataVersion: ev.metadataVersion ?? 1,
        metadataValid: ev.metadataValid ?? true,
        pipelineVersion: ev.pipelineVersion ?? PIPELINE_VERSION,
        previewStatus: ev.previewStatus ?? defaultPreviewStatusForFormat(ev.format),
        previewUrl: ev.previewUrl ?? null,
        previewSha256: ev.previewSha256 ?? null,
        storageVerificationStatus: STORAGE_VERIFICATION_STATUSES.PENDING,
        publicationEligible: false,
        websiteStatus: WEBSITE_STATUSES.PENDING,
        searchIndexStatus: SEARCH_INDEX_STATUSES.PENDING,
        sitemapEligible: false,
        productionVerificationStatus: PRODUCTION_VERIFICATION_STATUSES.PENDING,
        sourceCommit: ev.sourceCommit ?? null,
        releaseRevision: null,
        physicalStorageLocation: null,
        hasVerifiedRemoteCopy: false,
        pendingUpload: true,
        receiptId: null,
        createdAt: ev.timestamp,
        updatedAt: ev.timestamp,
        lastProcessedAt: ev.timestamp,
        localVerifiedAt: null,
        storageVerifiedAt: null,
        readyToPublishAt: null,
        publiclyVerifiedAt: null,
        publishedAt: null,
        catalogRegisteredAt: null,
        lastError: null,
        failureReason: null,
        retryHistory: [],
        metadata: ev.metadata ?? {},
        assets: {},
      }, { isPack: true });
    } else if (ev.type === 'PACK_TRANSITION' && pack) {
      applyLifecycleTimestamps(pack, ev.toState, ev.timestamp, {
        reason: ev.reason,
        evidence: ev.evidence,
        metadata: ev.metadata,
        physicalStorageLocation: ev.physicalStorageLocation,
        sourceCommit: ev.sourceCommit,
        releaseRevision: ev.releaseRevision,
        publicUrl: ev.publicUrl,
        previewStatus: ev.previewStatus,
        previewUrl: ev.previewUrl,
        previewSha256: ev.previewSha256,
        websiteStatus: ev.websiteStatus,
        searchIndexStatus: ev.searchIndexStatus,
        productionVerificationStatus: ev.productionVerificationStatus,
        receipt: ev.receiptId
          ? {
            receiptId: ev.receiptId,
            physicalStorageLocation: ev.physicalStorageLocation,
            hasVerifiedRemoteCopy: true,
            pipelineVersion: ev.pipelineVersion,
            metadataVersion: ev.metadataVersion,
            previewSha256: ev.previewSha256,
            previewUrl: ev.previewUrl,
          }
          : undefined,
      });
    } else if (ev.type === 'PACK_METADATA_UPDATED' && pack) {
      applyProcessingPatch(pack, {
        metadata: ev.metadata,
        metadataValid: ev.metadataValid,
        metadataVersion: ev.metadataVersion,
        searchIndexStatus: ev.searchIndexStatus,
      }, ev.timestamp);
      syncDerivedProcessingFields(pack, { isPack: true });
    } else if (ev.type === 'PACK_PROCESSING_UPDATED' && pack) {
      applyProcessingPatch(pack, ev.patch ?? {}, ev.timestamp);
      syncDerivedProcessingFields(pack, { isPack: true });
    } else if (ev.type === 'ASSET_REGISTERED' && pack) {
      pack.assets[ev.assetId] = syncDerivedProcessingFields({
        packId,
        assetId: ev.assetId,
        assetType: ev.assetType ?? null,
        state: LIFECYCLE_STATES.GENERATING,
        format: ev.format ?? null,
        localPath: ev.localPath ?? null,
        sourceStoragePath: ev.sourceStoragePath ?? ev.localPath ?? null,
        bytes: ev.expectedBytes ?? null,
        expectedBytes: ev.expectedBytes ?? null,
        sha256: ev.sha256 ?? null,
        width: null,
        height: null,
        metadataVersion: ev.metadataVersion ?? pack.metadataVersion ?? 1,
        metadataValid: ev.metadataValid ?? true,
        pipelineVersion: ev.pipelineVersion ?? PIPELINE_VERSION,
        previewStatus: ev.previewStatus ?? defaultPreviewStatusForFormat(ev.format),
        previewUrl: ev.previewUrl ?? null,
        previewSha256: ev.previewSha256 ?? null,
        storageVerificationStatus: STORAGE_VERIFICATION_STATUSES.PENDING,
        publicationEligible: false,
        websiteStatus: WEBSITE_STATUSES.PENDING,
        searchIndexStatus: SEARCH_INDEX_STATUSES.PENDING,
        sitemapEligible: false,
        productionVerificationStatus: PRODUCTION_VERIFICATION_STATUSES.PENDING,
        createdAt: ev.timestamp,
        updatedAt: ev.timestamp,
        lastProcessedAt: ev.timestamp,
        localVerifiedAt: null,
        storageVerifiedAt: null,
        readyToPublishAt: null,
        publiclyVerifiedAt: null,
        publishedAt: null,
        lastError: null,
        failureReason: null,
        retryHistory: [],
        metadata: ev.metadata ?? {},
      }, { isPack: false });
      pack.updatedAt = ev.timestamp;
      pack.lastProcessedAt = ev.timestamp;
      syncDerivedProcessingFields(pack, { isPack: true });
    } else if (ev.type === 'ASSET_TRANSITION' && pack && pack.assets[ev.assetId]) {
      const asset = pack.assets[ev.assetId];
      applyLifecycleTimestamps(asset, ev.toState, ev.timestamp, {
        reason: ev.reason,
        evidence: ev.evidence,
        metadata: ev.metadata,
        physicalStorageLocation: ev.physicalStorageLocation,
        sourceCommit: ev.sourceCommit,
        releaseRevision: ev.releaseRevision,
        publicUrl: ev.publicUrl,
        previewStatus: ev.previewStatus,
        previewUrl: ev.previewUrl,
        previewSha256: ev.previewSha256,
        websiteStatus: ev.websiteStatus,
        searchIndexStatus: ev.searchIndexStatus,
        productionVerificationStatus: ev.productionVerificationStatus,
      });
      if (ev.evidence) {
        if (ev.evidence.bytes !== undefined) {
          asset.bytes = ev.evidence.bytes;
          asset.expectedBytes = ev.evidence.bytes;
        }
        if (ev.evidence.sha256 !== undefined) asset.sha256 = ev.evidence.sha256;
        if (ev.evidence.format !== undefined) asset.format = ev.evidence.format;
        if (ev.evidence.width !== undefined) asset.width = ev.evidence.width;
        if (ev.evidence.height !== undefined) asset.height = ev.evidence.height;
        if (ev.evidence.filePath !== undefined) {
          asset.localPath = ev.evidence.filePath;
          if (!asset.sourceStoragePath) asset.sourceStoragePath = ev.evidence.filePath;
        }
      }
      pack.updatedAt = ev.timestamp;
      pack.lastProcessedAt = ev.timestamp;
      syncDerivedProcessingFields(pack, { isPack: true });
    } else if (ev.type === 'ASSET_PROCESSING_UPDATED' && pack && pack.assets[ev.assetId]) {
      applyProcessingPatch(pack.assets[ev.assetId], ev.patch ?? {}, ev.timestamp);
      pack.updatedAt = ev.timestamp;
      pack.lastProcessedAt = ev.timestamp;
      syncDerivedProcessingFields(pack, { isPack: true });
    } else if (ev.type === 'CATALOG_REGISTERED' && pack) {
      pack.catalogRegisteredAt = ev.timestamp;
      pack.pendingUpload = !STORAGE_VERIFIED_OR_LATER.has(pack.state);
      pack.updatedAt = ev.timestamp;
      pack.lastProcessedAt = ev.timestamp;
      syncDerivedProcessingFields(pack, { isPack: true });
    }
  }
  return pack;
}

/**
 * Compute deterministic integrity digest over canonical publication receipt payload.
 */
export function computeReceiptDigest(receipt) {
  const { receiptSha256: _ignored, ...body } = receipt;
  return createHash('sha256').update(JSON.stringify(canonicalize(body))).digest('hex');
}

/**
 * Create and validate a durable publication receipt linking pack/asset checksums, storage location,
 * source commit, release revision, verification timestamp, and lifecycle state.
 */
export function createPublicationReceipt(input, { store = null } = {}) {
  if (!input || typeof input !== 'object') {
    throw new LifecycleError('INVALID_RECEIPT', 'Publication receipt input must be an object');
  }
  assertValidPackId(input.packId);
  const assetId = input.assetId ?? null;
  if (assetId !== null) assertValidAssetId(assetId, input.packId);

  const expectedSha256 = normalizeSha256(input.expectedSha256);
  const actualSha256 = normalizeSha256(input.actualSha256);
  if (!SHA256_RE.test(expectedSha256) || !SHA256_RE.test(actualSha256)) {
    throw new LifecycleError('INVALID_RECEIPT', 'Receipt expectedSha256 and actualSha256 must be valid 64-hex SHA-256 digests', {
      packId: input.packId,
      assetId,
    });
  }
  if (expectedSha256 !== actualSha256) {
    throw new LifecycleError('STORAGE_VERIFICATION_FAILED', 'Receipt actualSha256 does not match expectedSha256', {
      packId: input.packId,
      assetId,
      expectedSha256,
      actualSha256,
    });
  }

  const bytes = input.bytes;
  if (!Number.isSafeInteger(bytes) || bytes <= 0) {
    throw new LifecycleError('INVALID_RECEIPT', `Receipt bytes must be a positive safe integer (got ${String(bytes)})`, {
      packId: input.packId,
      assetId,
    });
  }

  const formatRaw = input.format;
  let format;
  if (typeof formatRaw === 'string' && formatRaw.trim()) {
    const parts = formatRaw.split(',').map(normalizeFormat).filter(Boolean);
    if (!parts.length || parts.some(p => !SUPPORTED_FORMATS.has(p))) {
      throw new LifecycleError('INVALID_RECEIPT', `Unsupported receipt format "${formatRaw}"`, { packId: input.packId, format: formatRaw });
    }
    format = [...new Set(parts)].sort(cmpCodepoint).join(',');
  } else {
    throw new LifecycleError('INVALID_RECEIPT', 'Receipt format is required', { packId: input.packId });
  }

  const physicalStorageLocation = typeof input.physicalStorageLocation === 'string' ? input.physicalStorageLocation.trim() : '';
  if (!physicalStorageLocation) {
    throw new LifecycleError('INVALID_RECEIPT', 'Receipt physicalStorageLocation is required', { packId: input.packId });
  }

  const sourceCommit = typeof input.sourceCommit === 'string' ? input.sourceCommit.trim() : '';
  if (!sourceCommit) {
    throw new LifecycleError('INVALID_RECEIPT', 'Receipt sourceCommit is required', { packId: input.packId });
  }

  const releaseRevision = typeof input.releaseRevision === 'string' ? input.releaseRevision.trim() : '';
  if (!releaseRevision) {
    throw new LifecycleError('INVALID_RECEIPT', 'Receipt releaseRevision is required', { packId: input.packId });
  }

  const state = input.state ?? LIFECYCLE_STATES.STORAGE_VERIFIED;
  if (!STORAGE_VERIFIED_OR_LATER.has(state)) {
    throw new LifecycleError(
      'INVALID_RECEIPT',
      `Publication receipt requires state in [${[...STORAGE_VERIFIED_OR_LATER].join(', ')}], got "${String(state)}"`,
      { packId: input.packId, state },
    );
  }

  const verifiedAt = input.verifiedAt ?? new Date().toISOString();
  if (typeof verifiedAt !== 'string' || !Number.isFinite(Date.parse(verifiedAt))) {
    throw new LifecycleError('INVALID_RECEIPT', `Invalid verifiedAt timestamp "${String(verifiedAt)}"`, { packId: input.packId });
  }

  const hasVerifiedRemoteCopy = input.hasVerifiedRemoteCopy !== undefined ? Boolean(input.hasVerifiedRemoteCopy) : true;
  const metadataVersion = input.metadataVersion !== undefined ? input.metadataVersion : 1;
  if (!Number.isSafeInteger(metadataVersion) || metadataVersion < 1) {
    throw new LifecycleError('INVALID_RECEIPT', `Receipt metadataVersion must be a positive integer (got ${String(metadataVersion)})`, {
      packId: input.packId,
      metadataVersion,
    });
  }
  const pipelineVersion = typeof input.pipelineVersion === 'string' && input.pipelineVersion.trim()
    ? input.pipelineVersion.trim()
    : PIPELINE_VERSION;

  let previewSha256 = null;
  if (input.previewSha256 !== undefined && input.previewSha256 !== null) {
    const normPrev = normalizeSha256(input.previewSha256);
    if (!SHA256_RE.test(normPrev)) {
      throw new LifecycleError('INVALID_RECEIPT', `Receipt previewSha256 must be a valid 64-hex SHA-256 digest`, {
        packId: input.packId,
        assetId,
      });
    }
    previewSha256 = normPrev;
  }
  const previewUrl = typeof input.previewUrl === 'string' && input.previewUrl.trim() ? input.previewUrl.trim() : null;

  let normalizedAssets;
  if (Array.isArray(input.assets)) {
    normalizedAssets = input.assets.map(entry => {
      assertValidAssetId(entry.assetId, input.packId);
      const aExp = normalizeSha256(entry.expectedSha256 ?? entry.sha256);
      const aAct = normalizeSha256(entry.actualSha256 ?? entry.sha256);
      if (!SHA256_RE.test(aExp) || !SHA256_RE.test(aAct) || aExp !== aAct) {
        throw new LifecycleError('STORAGE_VERIFICATION_FAILED', `Asset receipt checksum invalid or mismatched for ${entry.assetId}`, {
          packId: input.packId,
          assetId: entry.assetId,
        });
      }
      if (!Number.isSafeInteger(entry.bytes) || entry.bytes <= 0) {
        throw new LifecycleError('INVALID_RECEIPT', `Asset receipt bytes invalid for ${entry.assetId}`, { assetId: entry.assetId });
      }
      const aFmt = normalizeFormat(entry.format);
      if (!SUPPORTED_FORMATS.has(aFmt)) {
        throw new LifecycleError('INVALID_RECEIPT', `Asset receipt unsupported format "${entry.format}" for ${entry.assetId}`, { assetId: entry.assetId });
      }
      const aMetaVer = entry.metadataVersion !== undefined ? entry.metadataVersion : metadataVersion;
      if (!Number.isSafeInteger(aMetaVer) || aMetaVer < 1) {
        throw new LifecycleError('INVALID_RECEIPT', `Asset receipt metadataVersion invalid for ${entry.assetId}`, { assetId: entry.assetId });
      }
      const aPipeVer = typeof entry.pipelineVersion === 'string' && entry.pipelineVersion.trim()
        ? entry.pipelineVersion.trim()
        : pipelineVersion;
      let aPreviewSha = null;
      if (entry.previewSha256 !== undefined && entry.previewSha256 !== null) {
        const normPrev = normalizeSha256(entry.previewSha256);
        if (!SHA256_RE.test(normPrev)) {
          throw new LifecycleError('INVALID_RECEIPT', `Asset receipt previewSha256 invalid for ${entry.assetId}`, { assetId: entry.assetId });
        }
        aPreviewSha = normPrev;
      }
      const aPreviewUrl = typeof entry.previewUrl === 'string' && entry.previewUrl.trim() ? entry.previewUrl.trim() : null;
      const loc = typeof entry.physicalStorageLocation === 'string' && entry.physicalStorageLocation.trim()
        ? entry.physicalStorageLocation.trim()
        : `${physicalStorageLocation.replace(/\/+$/, '')}/${entry.assetId}.${aFmt}`;
      return {
        assetId: entry.assetId,
        expectedSha256: aExp,
        actualSha256: aAct,
        bytes: entry.bytes,
        format: aFmt,
        metadataVersion: aMetaVer,
        pipelineVersion: aPipeVer,
        physicalStorageLocation: loc,
        ...(aPreviewSha ? { previewSha256: aPreviewSha } : {}),
        ...(aPreviewUrl ? { previewUrl: aPreviewUrl } : {}),
      };
    });
  }

  const receiptId = input.receiptId || `rcpt-${input.packId}-${createHash('sha256')
    .update(`${input.packId}:${assetId ?? '*'}:${actualSha256}:${metadataVersion}:${pipelineVersion}:${releaseRevision}:${verifiedAt}`)
    .digest('hex')
    .slice(0, 16)}`;

  const receipt = {
    schemaVersion: RECEIPT_SCHEMA_VERSION,
    receiptId,
    packId: input.packId,
    assetId,
    expectedSha256,
    actualSha256,
    bytes,
    format,
    metadataVersion,
    pipelineVersion,
    physicalStorageLocation,
    sourceCommit,
    releaseRevision,
    verifiedAt,
    state,
    hasVerifiedRemoteCopy,
    ...(previewSha256 ? { previewSha256 } : {}),
    ...(previewUrl ? { previewUrl } : {}),
    ...(normalizedAssets ? { assets: normalizedAssets } : {}),
  };
  receipt.receiptSha256 = computeReceiptDigest(receipt);

  if (store) {
    store.saveReceiptSync(receipt);
  }
  return receipt;
}

/**
 * Atomically validate and write a durable pack verification receipt to `receiptsDir` (or a `LifecycleStore`).
 * Receipts are bound to per-asset `sha256`, `bytes`, `metadataVersion`, `pipelineVersion`, and optional `previewSha256`.
 */
export function writePackReceiptSync(receiptsDirOrStore, receipt) {
  const check = verifyPublicationReceipt(receipt);
  if (!check.ok) {
    throw new LifecycleError('INVALID_RECEIPT', `Refusing to write invalid pack receipt: ${check.errors.join('; ')}`, {
      errors: check.errors,
    });
  }
  if (receiptsDirOrStore && typeof receiptsDirOrStore === 'object' && typeof receiptsDirOrStore.saveReceiptSync === 'function') {
    return receiptsDirOrStore.saveReceiptSync(receipt, { writePackReceipt: true });
  }
  if (!receiptsDirOrStore || typeof receiptsDirOrStore !== 'string') {
    throw new LifecycleError('INVALID_RECEIPT_DIR', 'writePackReceiptSync requires a receiptsDir path or LifecycleStore');
  }
  const dir = path.resolve(receiptsDirOrStore);
  mkdirSync(dir, { recursive: true });
  const target = path.join(dir, `${receipt.packId}.json`);
  atomicWriteJsonSync(target, receipt);
  return target;
}

/**
 * Verify a publication receipt's schema, checksum parity, cryptographic tamper digest, state,
 * pipelineVersion/metadataVersion binding, and optional expected pack/asset/checksum/byte/preview constraints.
 */
export function verifyPublicationReceipt(receipt, opts = {}) {
  const errors = [];
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) {
    return { ok: false, errors: ['Receipt is missing or not an object'], receipt: null };
  }
  const allowedStates = opts.allowedStates ?? STORAGE_VERIFIED_OR_LATER;
  if (typeof receipt.packId !== 'string' || !PACK_ID_RE.test(receipt.packId)) {
    errors.push(`Invalid receipt packId "${String(receipt.packId)}"`);
  }
  if (receipt.assetId !== null && receipt.assetId !== undefined) {
    if (typeof receipt.assetId !== 'string' || !ASSET_ID_RE.test(receipt.assetId)) {
      errors.push(`Invalid receipt assetId "${String(receipt.assetId)}"`);
    } else if (receipt.packId && receipt.assetId.split('/')[0] !== receipt.packId) {
      errors.push(`Receipt assetId "${receipt.assetId}" does not match packId "${receipt.packId}"`);
    }
  }
  if (opts.expectedPackId && receipt.packId !== opts.expectedPackId) {
    errors.push(`Receipt packId "${receipt.packId}" does not match expected "${opts.expectedPackId}"`);
  }
  const exp = normalizeSha256(receipt.expectedSha256);
  const act = normalizeSha256(receipt.actualSha256);
  if (!SHA256_RE.test(exp) || !SHA256_RE.test(act)) {
    errors.push('Receipt expectedSha256 or actualSha256 is not a valid 64-hex SHA-256');
  } else if (exp !== act) {
    errors.push(`Receipt checksum mismatch (expected ${exp}, actual ${act})`);
  }
  if (!Number.isSafeInteger(receipt.bytes) || receipt.bytes <= 0) {
    errors.push(`Invalid receipt bytes (${String(receipt.bytes)})`);
  }
  if (typeof receipt.format !== 'string' || !receipt.format.trim()) {
    errors.push('Missing receipt format');
  } else {
    const parts = receipt.format.split(',').map(normalizeFormat).filter(Boolean);
    if (!parts.length || parts.some(p => !SUPPORTED_FORMATS.has(p))) {
      errors.push(`Unsupported receipt format "${receipt.format}"`);
    }
  }
  if (receipt.metadataVersion !== undefined && (!Number.isSafeInteger(receipt.metadataVersion) || receipt.metadataVersion < 1)) {
    errors.push(`Invalid receipt metadataVersion (${String(receipt.metadataVersion)})`);
  }
  if (receipt.pipelineVersion !== undefined && (typeof receipt.pipelineVersion !== 'string' || !receipt.pipelineVersion.trim())) {
    errors.push(`Invalid receipt pipelineVersion (${String(receipt.pipelineVersion)})`);
  }
  if (receipt.previewSha256 !== undefined && receipt.previewSha256 !== null && !SHA256_RE.test(normalizeSha256(receipt.previewSha256))) {
    errors.push('Invalid receipt previewSha256 (expected 64-hex SHA-256)');
  }
  if (typeof receipt.physicalStorageLocation !== 'string' || !receipt.physicalStorageLocation.trim()) {
    errors.push('Missing receipt physicalStorageLocation');
  }
  if (typeof receipt.sourceCommit !== 'string' || !receipt.sourceCommit.trim()) {
    errors.push('Missing receipt sourceCommit');
  }
  if (typeof receipt.releaseRevision !== 'string' || !receipt.releaseRevision.trim()) {
    errors.push('Missing receipt releaseRevision');
  }
  if (typeof receipt.verifiedAt !== 'string' || !Number.isFinite(Date.parse(receipt.verifiedAt))) {
    errors.push(`Invalid receipt verifiedAt "${String(receipt.verifiedAt)}"`);
  }
  if (!allowedStates.has(receipt.state)) {
    errors.push(`Receipt state "${String(receipt.state)}" is not allowed (expected one of ${[...allowedStates].join(', ')})`);
  }
  if (typeof receipt.receiptSha256 !== 'string' || !SHA256_RE.test(receipt.receiptSha256)) {
    errors.push('Missing or malformed receiptSha256 tamper digest');
  } else if (computeReceiptDigest(receipt) !== receipt.receiptSha256) {
    errors.push('Receipt integrity digest mismatch (receipt may have been modified or corrupted)');
  }

  const expectedPipe = opts.expectedPipelineVersion ?? (opts.requireCurrentPipelineVersion ? PIPELINE_VERSION : undefined);
  if (expectedPipe !== undefined && receipt.pipelineVersion !== expectedPipe) {
    errors.push(
      `Receipt is stale/invalid: pipelineVersion "${String(receipt.pipelineVersion ?? 'missing')}" does not match expected "${expectedPipe}"`,
    );
  }
  if (opts.expectedMetadataVersion !== undefined && receipt.metadataVersion !== opts.expectedMetadataVersion) {
    errors.push(
      `Receipt is stale/invalid: metadataVersion ${String(receipt.metadataVersion ?? 'missing')} does not match expected ${opts.expectedMetadataVersion}`,
    );
  }

  let matchedAsset = null;
  if (Array.isArray(receipt.assets)) {
    for (const entry of receipt.assets) {
      if (!entry || typeof entry.assetId !== 'string' || !ASSET_ID_RE.test(entry.assetId)) {
        errors.push(`Invalid asset entry in receipt ${receipt.receiptId ?? receipt.packId}`);
        continue;
      }
      if (entry.assetId.split('/')[0] !== receipt.packId) {
        errors.push(`Receipt asset ${entry.assetId} belongs to wrong pack (expected ${receipt.packId})`);
      }
      const aExp = normalizeSha256(entry.expectedSha256);
      const aAct = normalizeSha256(entry.actualSha256);
      if (!SHA256_RE.test(aExp) || !SHA256_RE.test(aAct) || aExp !== aAct) {
        errors.push(`Receipt asset ${entry.assetId} checksum invalid or mismatched`);
      }
      if (!Number.isSafeInteger(entry.bytes) || entry.bytes <= 0) {
        errors.push(`Receipt asset ${entry.assetId} bytes invalid`);
      }
      if (!SUPPORTED_FORMATS.has(normalizeFormat(entry.format))) {
        errors.push(`Receipt asset ${entry.assetId} has unsupported format "${entry.format}"`);
      }
      if (entry.metadataVersion !== undefined && (!Number.isSafeInteger(entry.metadataVersion) || entry.metadataVersion < 1)) {
        errors.push(`Receipt asset ${entry.assetId} metadataVersion invalid`);
      }
      if (entry.previewSha256 !== undefined && entry.previewSha256 !== null && !SHA256_RE.test(normalizeSha256(entry.previewSha256))) {
        errors.push(`Receipt asset ${entry.assetId} previewSha256 invalid`);
      }
      if (opts.expectedAssetId && entry.assetId === opts.expectedAssetId) {
        matchedAsset = entry;
      }
    }
  }

  if (opts.expectedAssetId) {
    if (receipt.assetId === opts.expectedAssetId) {
      matchedAsset = {
        assetId: receipt.assetId,
        expectedSha256: exp,
        actualSha256: act,
        bytes: receipt.bytes,
        format: receipt.format,
        metadataVersion: receipt.metadataVersion,
        pipelineVersion: receipt.pipelineVersion,
        physicalStorageLocation: receipt.physicalStorageLocation,
        previewSha256: receipt.previewSha256 ?? null,
        previewUrl: receipt.previewUrl ?? null,
      };
    } else if (!matchedAsset) {
      errors.push(`Receipt does not cover expected asset "${opts.expectedAssetId}"`);
    }
  }

  const targetSha = matchedAsset ? normalizeSha256(matchedAsset.actualSha256) : act;
  const targetBytes = matchedAsset ? matchedAsset.bytes : receipt.bytes;
  const targetPreviewSha = matchedAsset ? normalizeSha256(matchedAsset.previewSha256) : normalizeSha256(receipt.previewSha256);
  if (opts.expectedSha256 && normalizeSha256(opts.expectedSha256) !== targetSha) {
    errors.push(`Receipt SHA-256 ${targetSha} does not match expected ${normalizeSha256(opts.expectedSha256)}`);
  }
  if (opts.expectedBytes !== undefined && targetBytes !== opts.expectedBytes) {
    errors.push(`Receipt bytes ${targetBytes} does not match expected ${opts.expectedBytes}`);
  }
  if (opts.expectedPreviewSha256 && normalizeSha256(opts.expectedPreviewSha256) !== targetPreviewSha) {
    errors.push(`Receipt previewSha256 ${targetPreviewSha || 'missing'} does not match expected ${normalizeSha256(opts.expectedPreviewSha256)}`);
  }

  return { ok: errors.length === 0, errors, receipt, matchedAsset };
}

/**
 * Durable per-pack lifecycle store using atomic JSON snapshots + append-only JSONL event ledgers.
 * Each pack owns isolated files (<stateDir>/packs/<packId>.json, <stateDir>/events/<packId>.jsonl,
 * <stateDir>/receipts/<packId>.json), enabling concurrent multi-agent execution with zero cross-pack lock contention.
 */
export class LifecycleStore {
  constructor(stateDir) {
    if (!stateDir || typeof stateDir !== 'string') {
      throw new LifecycleError('INVALID_STATE_DIR', 'LifecycleStore requires a stateDir path');
    }
    this.stateDir = path.resolve(stateDir);
    this.packsDir = path.join(this.stateDir, 'packs');
    this.eventsDir = path.join(this.stateDir, 'events');
    this.receiptsDir = path.join(this.stateDir, 'receipts');
    this.assetReceiptsDir = path.join(this.receiptsDir, 'assets');
    this._packQueues = new Map();
  }

  packPath(packId) {
    assertValidPackId(packId);
    return path.join(this.packsDir, `${packId}.json`);
  }

  eventPath(packId) {
    assertValidPackId(packId);
    return path.join(this.eventsDir, `${packId}.jsonl`);
  }

  receiptPath(packId, assetId = null) {
    assertValidPackId(packId);
    if (assetId) {
      assertValidAssetId(assetId, packId);
      return path.join(this.assetReceiptsDir, `${assetId.replace('/', '--')}.json`);
    }
    return path.join(this.receiptsDir, `${packId}.json`);
  }

  initSync() {
    mkdirSync(this.packsDir, { recursive: true });
    mkdirSync(this.eventsDir, { recursive: true });
    mkdirSync(this.receiptsDir, { recursive: true });
    mkdirSync(this.assetReceiptsDir, { recursive: true });
  }

  async init() {
    await mkdir(this.packsDir, { recursive: true });
    await mkdir(this.eventsDir, { recursive: true });
    await mkdir(this.receiptsDir, { recursive: true });
    await mkdir(this.assetReceiptsDir, { recursive: true });
  }

  _serializePack(packId, fn) {
    const prev = this._packQueues.get(packId) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    this._packQueues.set(packId, next.catch(() => {}));
    return next;
  }

  async _appendEvent(packId, event) {
    await mkdir(this.eventsDir, { recursive: true });
    const filePath = packId ? this.eventPath(packId) : path.join(this.eventsDir, '_cleanup-audit.jsonl');
    await appendFile(filePath, JSON.stringify(event) + '\n', 'utf8');
  }

  _appendEventSync(packId, event) {
    mkdirSync(this.eventsDir, { recursive: true });
    const filePath = packId ? this.eventPath(packId) : path.join(this.eventsDir, '_cleanup-audit.jsonl');
    appendFileSync(filePath, JSON.stringify(event) + '\n', 'utf8');
  }

  getEventsSync(packId) {
    const filePath = this.eventPath(packId);
    if (!existsSync(filePath)) return [];
    return parseJsonlEvents(readFileSync(filePath, 'utf8'));
  }

  async getEvents(packId) {
    const filePath = this.eventPath(packId);
    try {
      const text = await readFile(filePath, 'utf8');
      return parseJsonlEvents(text);
    } catch (err) {
      if (err.code === 'ENOENT') return [];
      throw err;
    }
  }

  getPackSync(packId) {
    const snapPath = this.packPath(packId);
    if (existsSync(snapPath)) {
      try {
        return syncDerivedProcessingFields(JSON.parse(readFileSync(snapPath, 'utf8')), { isPack: true });
      } catch {
        // Fall through to crash-recovery replay from append-only event ledger.
      }
    }
    const events = this.getEventsSync(packId);
    if (!events.length) return null;
    const rebuilt = replayPackFromEvents(packId, events);
    if (rebuilt) atomicWriteJsonSync(snapPath, rebuilt);
    return rebuilt;
  }

  async getPack(packId) {
    const snapPath = this.packPath(packId);
    try {
      return syncDerivedProcessingFields(JSON.parse(await readFile(snapPath, 'utf8')), { isPack: true });
    } catch (err) {
      if (err.code !== 'ENOENT' && !(err instanceof SyntaxError)) throw err;
    }
    const events = await this.getEvents(packId);
    if (!events.length) return null;
    const rebuilt = replayPackFromEvents(packId, events);
    if (rebuilt) await atomicWriteJson(snapPath, rebuilt);
    return rebuilt;
  }

  async listPacks() {
    await this.init();
    const ids = new Set();
    for (const file of await readdir(this.packsDir)) {
      if (file.endsWith('.json') && !file.startsWith('_')) ids.add(file.slice(0, -5));
    }
    for (const file of await readdir(this.eventsDir)) {
      if (file.endsWith('.jsonl') && !file.startsWith('_')) ids.add(file.slice(0, -6));
    }
    const out = [];
    for (const id of [...ids].sort(cmpCodepoint)) {
      if (!PACK_ID_RE.test(id)) continue;
      const rec = await this.getPack(id);
      if (rec) out.push(rec);
    }
    return out;
  }

  async createPack(packId, {
    actor = 'system',
    sourceCommit = null,
    assetFamily = null,
    assetType = null,
    format = null,
    sourceStoragePath = null,
    expectedBytes = null,
    sha256 = null,
    metadataVersion = 1,
    metadataValid = true,
    pipelineVersion = PIPELINE_VERSION,
    previewStatus = undefined,
    previewUrl = null,
    previewSha256 = null,
    metadata = {},
    ifNotExists = false,
    timestamp,
  } = {}) {
    assertValidPackId(packId);
    return await this._serializePack(packId, async () => {
      await this.init();
      const existing = await this.getPack(packId);
      if (existing) {
        if (ifNotExists) return existing;
        throw new LifecycleError('PACK_ALREADY_EXISTS', `Lifecycle record for pack "${packId}" already exists`, {
          packId,
          state: existing.state,
        });
      }
      const now = timestamp ?? new Date().toISOString();
      const normFmt = format ? normalizeFormat(format) : null;
      const resolvedPreviewStatus = previewStatus ?? defaultPreviewStatusForFormat(normFmt);
      const record = syncDerivedProcessingFields({
        schemaVersion: LIFECYCLE_SCHEMA_VERSION,
        packId,
        state: LIFECYCLE_STATES.GENERATING,
        assetFamily,
        assetType: assetType ?? assetFamily ?? null,
        format: normFmt,
        sourceStoragePath,
        expectedBytes,
        sha256: sha256 ? normalizeSha256(sha256) : null,
        metadataVersion,
        metadataValid,
        pipelineVersion,
        previewStatus: resolvedPreviewStatus,
        previewUrl,
        previewSha256: previewSha256 ? normalizeSha256(previewSha256) : null,
        storageVerificationStatus: STORAGE_VERIFICATION_STATUSES.PENDING,
        publicationEligible: false,
        websiteStatus: WEBSITE_STATUSES.PENDING,
        searchIndexStatus: SEARCH_INDEX_STATUSES.PENDING,
        sitemapEligible: false,
        productionVerificationStatus: PRODUCTION_VERIFICATION_STATUSES.PENDING,
        sourceCommit,
        releaseRevision: null,
        physicalStorageLocation: null,
        hasVerifiedRemoteCopy: false,
        pendingUpload: true,
        receiptId: null,
        createdAt: now,
        updatedAt: now,
        lastProcessedAt: now,
        localVerifiedAt: null,
        storageVerifiedAt: null,
        readyToPublishAt: null,
        publiclyVerifiedAt: null,
        publishedAt: null,
        catalogRegisteredAt: null,
        lastError: null,
        failureReason: null,
        retryHistory: [],
        metadata: { ...metadata },
        assets: {},
      }, { isPack: true });
      const event = {
        type: 'PACK_CREATED',
        packId,
        toState: LIFECYCLE_STATES.GENERATING,
        actor,
        sourceCommit,
        assetFamily,
        assetType: record.assetType,
        format: normFmt,
        sourceStoragePath,
        expectedBytes,
        sha256: record.sha256,
        metadataVersion: record.metadataVersion,
        metadataValid: record.metadataValid,
        pipelineVersion: record.pipelineVersion,
        previewStatus: record.previewStatus,
        previewUrl: record.previewUrl,
        previewSha256: record.previewSha256,
        metadata,
        timestamp: now,
      };
      await this._appendEvent(packId, event);
      await atomicWriteJson(this.packPath(packId), record);
      return record;
    });
  }

  async registerAsset(packId, assetId, {
    assetType = null,
    format = null,
    localPath = null,
    sourceStoragePath = null,
    expectedBytes = null,
    sha256 = null,
    metadataVersion = undefined,
    metadataValid = true,
    pipelineVersion = PIPELINE_VERSION,
    previewStatus = undefined,
    previewUrl = null,
    previewSha256 = null,
    metadata = {},
    actor = 'system',
    ifNotExists = true,
    timestamp,
  } = {}) {
    assertValidPackId(packId);
    assertValidAssetId(assetId, packId);
    return await this._serializePack(packId, async () => {
      const pack = await this.getPack(packId);
      if (!pack) {
        throw new LifecycleError('RECORD_NOT_FOUND', `Pack "${packId}" not found in lifecycle store`, { packId });
      }
      if (pack.assets[assetId]) {
        if (ifNotExists) return pack.assets[assetId];
        throw new LifecycleError('ASSET_ALREADY_EXISTS', `Asset "${assetId}" already exists in pack "${packId}"`, { packId, assetId });
      }
      const now = timestamp ?? new Date().toISOString();
      const normFmt = format ? normalizeFormat(format) : null;
      const resolvedMetaVer = metadataVersion ?? pack.metadataVersion ?? 1;
      const resolvedPreviewStatus = previewStatus ?? defaultPreviewStatusForFormat(normFmt);
      const assetRecord = syncDerivedProcessingFields({
        packId,
        assetId,
        assetType,
        state: LIFECYCLE_STATES.GENERATING,
        format: normFmt,
        localPath,
        sourceStoragePath: sourceStoragePath ?? localPath,
        bytes: expectedBytes,
        expectedBytes,
        sha256: sha256 ? normalizeSha256(sha256) : null,
        width: null,
        height: null,
        metadataVersion: resolvedMetaVer,
        metadataValid,
        pipelineVersion,
        previewStatus: resolvedPreviewStatus,
        previewUrl,
        previewSha256: previewSha256 ? normalizeSha256(previewSha256) : null,
        storageVerificationStatus: STORAGE_VERIFICATION_STATUSES.PENDING,
        publicationEligible: false,
        websiteStatus: WEBSITE_STATUSES.PENDING,
        searchIndexStatus: SEARCH_INDEX_STATUSES.PENDING,
        sitemapEligible: false,
        productionVerificationStatus: PRODUCTION_VERIFICATION_STATUSES.PENDING,
        createdAt: now,
        updatedAt: now,
        lastProcessedAt: now,
        localVerifiedAt: null,
        storageVerifiedAt: null,
        readyToPublishAt: null,
        publiclyVerifiedAt: null,
        publishedAt: null,
        lastError: null,
        failureReason: null,
        retryHistory: [],
        metadata: { ...metadata },
      }, { isPack: false });
      pack.assets[assetId] = assetRecord;
      pack.updatedAt = now;
      pack.lastProcessedAt = now;
      syncDerivedProcessingFields(pack, { isPack: true });
      await this._appendEvent(packId, {
        type: 'ASSET_REGISTERED',
        packId,
        assetId,
        assetType,
        toState: LIFECYCLE_STATES.GENERATING,
        format: normFmt,
        localPath,
        sourceStoragePath: assetRecord.sourceStoragePath,
        expectedBytes,
        sha256: assetRecord.sha256,
        metadataVersion: resolvedMetaVer,
        metadataValid,
        pipelineVersion,
        previewStatus: resolvedPreviewStatus,
        previewUrl,
        previewSha256: assetRecord.previewSha256,
        actor,
        metadata,
        timestamp: now,
      });
      await atomicWriteJson(this.packPath(packId), pack);
      return assetRecord;
    });
  }

  async transitionPack(packId, toState, opts = {}) {
    assertValidPackId(packId);
    return await this._serializePack(packId, async () => {
      const pack = await this.getPack(packId);
      if (!pack) {
        throw new LifecycleError('RECORD_NOT_FOUND', `Pack "${packId}" not found in lifecycle store`, { packId });
      }
      if (opts.expectedMetadataVersion !== undefined && pack.metadataVersion !== opts.expectedMetadataVersion) {
        throw new ConcurrencyConflictError(
          `Pack "${packId}" metadataVersion conflict (expected ${opts.expectedMetadataVersion}, actual ${pack.metadataVersion})`,
          { packId, expectedMetadataVersion: opts.expectedMetadataVersion, actualMetadataVersion: pack.metadataVersion },
        );
      }
      const fromState = pack.state;
      assertValidTransition(fromState, toState, { packId });
      assertTransitionInvariants(pack, toState, opts);

      const now = opts.timestamp ?? new Date().toISOString();
      if (opts.receipt) {
        await this.saveReceipt(opts.receipt, { writePackReceipt: true });
      }
      applyLifecycleTimestamps(pack, toState, now, opts);

      const event = {
        type: 'PACK_TRANSITION',
        packId,
        fromState,
        toState,
        actor: opts.actor ?? 'system',
        ...(opts.reason ? { reason: opts.reason } : {}),
        ...(opts.evidence ? { evidence: opts.evidence } : {}),
        ...(opts.physicalStorageLocation ? { physicalStorageLocation: opts.physicalStorageLocation } : {}),
        ...(opts.sourceCommit ? { sourceCommit: opts.sourceCommit } : {}),
        ...(opts.releaseRevision ? { releaseRevision: opts.releaseRevision } : {}),
        ...(opts.publicUrl ? { publicUrl: opts.publicUrl } : {}),
        ...(opts.previewStatus ? { previewStatus: opts.previewStatus } : {}),
        ...(opts.previewUrl ? { previewUrl: opts.previewUrl } : {}),
        ...(opts.previewSha256 ? { previewSha256: opts.previewSha256 } : {}),
        ...(opts.websiteStatus ? { websiteStatus: opts.websiteStatus } : {}),
        ...(opts.searchIndexStatus ? { searchIndexStatus: opts.searchIndexStatus } : {}),
        ...(opts.productionVerificationStatus ? { productionVerificationStatus: opts.productionVerificationStatus } : {}),
        ...(opts.receipt ? {
          receiptId: opts.receipt.receiptId,
          physicalStorageLocation: opts.receipt.physicalStorageLocation,
          pipelineVersion: opts.receipt.pipelineVersion,
          metadataVersion: opts.receipt.metadataVersion,
          ...(opts.receipt.previewSha256 ? { previewSha256: opts.receipt.previewSha256 } : {}),
          ...(opts.receipt.previewUrl ? { previewUrl: opts.receipt.previewUrl } : {}),
        } : {}),
        ...(opts.metadata ? { metadata: opts.metadata } : {}),
        timestamp: now,
      };
      await this._appendEvent(packId, event);
      await atomicWriteJson(this.packPath(packId), pack);
      return pack;
    });
  }

  async transitionAsset(packId, assetId, toState, opts = {}) {
    assertValidPackId(packId);
    assertValidAssetId(assetId, packId);
    return await this._serializePack(packId, async () => {
      const pack = await this.getPack(packId);
      if (!pack) {
        throw new LifecycleError('RECORD_NOT_FOUND', `Pack "${packId}" not found in lifecycle store`, { packId });
      }
      const asset = pack.assets[assetId];
      if (!asset) {
        throw new LifecycleError('RECORD_NOT_FOUND', `Asset "${assetId}" not registered in pack "${packId}"`, { packId, assetId });
      }
      if (opts.expectedMetadataVersion !== undefined && asset.metadataVersion !== opts.expectedMetadataVersion) {
        throw new ConcurrencyConflictError(
          `Asset "${assetId}" metadataVersion conflict (expected ${opts.expectedMetadataVersion}, actual ${asset.metadataVersion})`,
          { packId, assetId, expectedMetadataVersion: opts.expectedMetadataVersion, actualMetadataVersion: asset.metadataVersion },
        );
      }
      const fromState = asset.state;
      assertValidTransition(fromState, toState, { packId, assetId });
      assertTransitionInvariants(asset, toState, opts);

      const now = opts.timestamp ?? new Date().toISOString();
      if (opts.receipt) {
        await this.saveReceipt(opts.receipt);
      }
      applyLifecycleTimestamps(asset, toState, now, opts);
      if (opts.evidence) {
        if (opts.evidence.bytes !== undefined) {
          asset.bytes = opts.evidence.bytes;
          asset.expectedBytes = opts.evidence.bytes;
        }
        if (opts.evidence.sha256 !== undefined) asset.sha256 = opts.evidence.sha256;
        if (opts.evidence.format !== undefined) asset.format = normalizeFormat(opts.evidence.format);
        if (opts.evidence.width !== undefined) asset.width = opts.evidence.width;
        if (opts.evidence.height !== undefined) asset.height = opts.evidence.height;
        if (opts.evidence.filePath !== undefined) {
          asset.localPath = opts.evidence.filePath;
          if (!asset.sourceStoragePath) asset.sourceStoragePath = opts.evidence.filePath;
        }
      }
      syncDerivedProcessingFields(asset, { isPack: false });
      pack.updatedAt = now;
      pack.lastProcessedAt = now;
      syncDerivedProcessingFields(pack, { isPack: true });

      await this._appendEvent(packId, {
        type: 'ASSET_TRANSITION',
        packId,
        assetId,
        fromState,
        toState,
        actor: opts.actor ?? 'system',
        ...(opts.reason ? { reason: opts.reason } : {}),
        ...(opts.evidence ? { evidence: opts.evidence } : {}),
        ...(opts.physicalStorageLocation ? { physicalStorageLocation: opts.physicalStorageLocation } : {}),
        ...(opts.sourceCommit ? { sourceCommit: opts.sourceCommit } : {}),
        ...(opts.releaseRevision ? { releaseRevision: opts.releaseRevision } : {}),
        ...(opts.publicUrl ? { publicUrl: opts.publicUrl } : {}),
        ...(opts.previewStatus ? { previewStatus: opts.previewStatus } : {}),
        ...(opts.previewUrl ? { previewUrl: opts.previewUrl } : {}),
        ...(opts.previewSha256 ? { previewSha256: opts.previewSha256 } : {}),
        ...(opts.websiteStatus ? { websiteStatus: opts.websiteStatus } : {}),
        ...(opts.searchIndexStatus ? { searchIndexStatus: opts.searchIndexStatus } : {}),
        ...(opts.productionVerificationStatus ? { productionVerificationStatus: opts.productionVerificationStatus } : {}),
        ...(opts.metadata ? { metadata: opts.metadata } : {}),
        timestamp: now,
      });
      await atomicWriteJson(this.packPath(packId), pack);
      return asset;
    });
  }

  /**
   * Update pack metadata with optimistic concurrency control (`expectedMetadataVersion`).
   * Increments `metadataVersion` so any older verification receipt is automatically treated as stale.
   */
  async updatePackMetadata(packId, {
    metadata = {},
    metadataValid = undefined,
    expectedMetadataVersion = undefined,
    incrementVersion = true,
    actor = 'system',
    timestamp,
  } = {}) {
    assertValidPackId(packId);
    return await this._serializePack(packId, async () => {
      const pack = await this.getPack(packId);
      if (!pack) {
        throw new LifecycleError('RECORD_NOT_FOUND', `Pack "${packId}" not found in lifecycle store`, { packId });
      }
      if (expectedMetadataVersion !== undefined && pack.metadataVersion !== expectedMetadataVersion) {
        throw new ConcurrencyConflictError(
          `Pack "${packId}" metadataVersion conflict (expected ${expectedMetadataVersion}, actual ${pack.metadataVersion})`,
          { packId, expectedMetadataVersion, actualMetadataVersion: pack.metadataVersion },
        );
      }
      const now = timestamp ?? new Date().toISOString();
      applyProcessingPatch(pack, {
        metadata,
        ...(metadataValid !== undefined ? { metadataValid } : {}),
        incrementMetadataVersion: Boolean(incrementVersion),
      }, now);
      syncDerivedProcessingFields(pack, { isPack: true });
      await this._appendEvent(packId, {
        type: 'PACK_METADATA_UPDATED',
        packId,
        metadataVersion: pack.metadataVersion,
        metadataValid: pack.metadataValid,
        searchIndexStatus: pack.searchIndexStatus,
        metadata,
        actor,
        timestamp: now,
      });
      await atomicWriteJson(this.packPath(packId), pack);
      return pack;
    });
  }

  /** Update durable processing fields on a pack record and recompute publication/sitemap eligibility. */
  async updatePackProcessing(packId, patch = {}) {
    assertValidPackId(packId);
    return await this._serializePack(packId, async () => {
      const pack = await this.getPack(packId);
      if (!pack) {
        throw new LifecycleError('RECORD_NOT_FOUND', `Pack "${packId}" not found in lifecycle store`, { packId });
      }
      if (patch.expectedMetadataVersion !== undefined && pack.metadataVersion !== patch.expectedMetadataVersion) {
        throw new ConcurrencyConflictError(
          `Pack "${packId}" metadataVersion conflict (expected ${patch.expectedMetadataVersion}, actual ${pack.metadataVersion})`,
          { packId, expectedMetadataVersion: patch.expectedMetadataVersion, actualMetadataVersion: pack.metadataVersion },
        );
      }
      const now = patch.timestamp ?? new Date().toISOString();
      const { actor = 'system', timestamp: _ts, expectedMetadataVersion: _exp, ...cleanPatch } = patch;
      applyProcessingPatch(pack, cleanPatch, now);
      syncDerivedProcessingFields(pack, { isPack: true });
      await this._appendEvent(packId, {
        type: 'PACK_PROCESSING_UPDATED',
        packId,
        patch: cleanPatch,
        actor,
        timestamp: now,
      });
      await atomicWriteJson(this.packPath(packId), pack);
      return pack;
    });
  }

  /** Update durable processing fields on an asset record and recompute both asset and parent pack eligibility. */
  async updateAssetProcessing(packId, assetId, patch = {}) {
    assertValidPackId(packId);
    assertValidAssetId(assetId, packId);
    return await this._serializePack(packId, async () => {
      const pack = await this.getPack(packId);
      if (!pack) {
        throw new LifecycleError('RECORD_NOT_FOUND', `Pack "${packId}" not found in lifecycle store`, { packId });
      }
      const asset = pack.assets[assetId];
      if (!asset) {
        throw new LifecycleError('RECORD_NOT_FOUND', `Asset "${assetId}" not registered in pack "${packId}"`, { packId, assetId });
      }
      if (patch.expectedMetadataVersion !== undefined && asset.metadataVersion !== patch.expectedMetadataVersion) {
        throw new ConcurrencyConflictError(
          `Asset "${assetId}" metadataVersion conflict (expected ${patch.expectedMetadataVersion}, actual ${asset.metadataVersion})`,
          { packId, assetId, expectedMetadataVersion: patch.expectedMetadataVersion, actualMetadataVersion: asset.metadataVersion },
        );
      }
      const now = patch.timestamp ?? new Date().toISOString();
      const { actor = 'system', timestamp: _ts, expectedMetadataVersion: _exp, ...cleanPatch } = patch;
      applyProcessingPatch(asset, cleanPatch, now);
      syncDerivedProcessingFields(asset, { isPack: false });
      pack.updatedAt = now;
      pack.lastProcessedAt = now;
      syncDerivedProcessingFields(pack, { isPack: true });
      await this._appendEvent(packId, {
        type: 'ASSET_PROCESSING_UPDATED',
        packId,
        assetId,
        patch: cleanPatch,
        actor,
        timestamp: now,
      });
      await atomicWriteJson(this.packPath(packId), pack);
      return asset;
    });
  }

  async getAsset(packId, assetId) {
    const pack = await this.getPack(packId);
    return pack?.assets?.[assetId] ?? null;
  }

  saveReceiptSync(receipt, { writePackReceipt = false } = {}) {
    const check = verifyPublicationReceipt(receipt);
    if (!check.ok) {
      throw new LifecycleError('INVALID_RECEIPT', `Refusing to save invalid publication receipt: ${check.errors.join('; ')}`, {
        errors: check.errors,
      });
    }
    this.initSync();
    const target = this.receiptPath(receipt.packId, receipt.assetId ?? null);
    atomicWriteJsonSync(target, receipt);
    if (writePackReceipt && receipt.assetId) {
      atomicWriteJsonSync(this.receiptPath(receipt.packId, null), receipt);
    }
    return target;
  }

  async saveReceipt(receipt, { writePackReceipt = false } = {}) {
    const check = verifyPublicationReceipt(receipt);
    if (!check.ok) {
      throw new LifecycleError('INVALID_RECEIPT', `Refusing to save invalid publication receipt: ${check.errors.join('; ')}`, {
        errors: check.errors,
      });
    }
    await this.init();
    const target = this.receiptPath(receipt.packId, receipt.assetId ?? null);
    await atomicWriteJson(target, receipt);
    if (writePackReceipt && receipt.assetId) {
      await atomicWriteJson(this.receiptPath(receipt.packId, null), receipt);
    }
    return target;
  }

  getReceiptSync(packId, assetId = null) {
    assertValidPackId(packId);
    if (assetId) {
      const assetFile = this.receiptPath(packId, assetId);
      if (existsSync(assetFile)) return JSON.parse(readFileSync(assetFile, 'utf8'));
    }
    const packFile = this.receiptPath(packId, null);
    if (existsSync(packFile)) return JSON.parse(readFileSync(packFile, 'utf8'));
    return null;
  }

  async getReceipt(packId, assetId = null) {
    assertValidPackId(packId);
    if (assetId) {
      const assetFile = this.receiptPath(packId, assetId);
      try {
        return JSON.parse(await readFile(assetFile, 'utf8'));
      } catch (err) {
        if (err.code !== 'ENOENT') throw err;
      }
    }
    const packFile = this.receiptPath(packId, null);
    try {
      return JSON.parse(await readFile(packFile, 'utf8'));
    } catch (err) {
      if (err.code === 'ENOENT') return null;
      throw err;
    }
  }

  async recordCleanupAudit(entry) {
    const packId = entry.packId && PACK_ID_RE.test(entry.packId) ? entry.packId : null;
    await this._appendEvent(packId, {
      type: entry.allowed ? 'CLEANUP_ALLOWED' : 'CLEANUP_BLOCKED',
      ...entry,
      timestamp: entry.timestamp ?? new Date().toISOString(),
    });
  }

  recordCatalogRegistrationSync(packId, {
    assetCount = 0,
    actor = 'catalog-split',
    sourceCommit = null,
    expectedMetadataVersion = undefined,
    timestamp,
  } = {}) {
    assertValidPackId(packId);
    const pack = this.getPackSync(packId);
    if (!pack) {
      throw new LifecycleError('CATALOG_REGISTRATION_BLOCKED', `Pack "${packId}" has no lifecycle record`, { packId });
    }
    if (expectedMetadataVersion !== undefined && pack.metadataVersion !== expectedMetadataVersion) {
      throw new ConcurrencyConflictError(
        `Pack "${packId}" metadataVersion conflict during catalog registration (expected ${expectedMetadataVersion}, actual ${pack.metadataVersion})`,
        { packId, expectedMetadataVersion, actualMetadataVersion: pack.metadataVersion },
      );
    }
    if (!LOCALLY_VERIFIED_OR_LATER.has(pack.state)) {
      throw new LifecycleError(
        'CATALOG_REGISTRATION_BLOCKED',
        `Pack "${packId}" is in state ${pack.state}; LOCALLY_VERIFIED or later is required before catalog registration`,
        { packId, state: pack.state },
      );
    }
    const now = timestamp ?? new Date().toISOString();
    pack.catalogRegisteredAt = now;
    pack.pendingUpload = !STORAGE_VERIFIED_OR_LATER.has(pack.state);
    if (sourceCommit) pack.sourceCommit = sourceCommit;
    pack.updatedAt = now;
    pack.lastProcessedAt = now;
    syncDerivedProcessingFields(pack, { isPack: true });
    this._appendEventSync(packId, {
      type: 'CATALOG_REGISTERED',
      packId,
      state: pack.state,
      pendingUpload: pack.pendingUpload,
      assetCount,
      actor,
      sourceCommit,
      timestamp: now,
    });
    atomicWriteJsonSync(this.packPath(packId), pack);
    return pack;
  }
}

/**
 * Verify one local asset file via streaming SHA-256, exact byte length, format magic bytes,
 * and dimensions where applicable. Optionally transitions lifecycle state in `store`.
 */
export async function verifyLocalAsset({
  filePath,
  format,
  expectedSha256 = null,
  expectedBytes = null,
  expectedWidth = null,
  expectedHeight = null,
  minWidth = null,
  minHeight = null,
  packId = null,
  assetId = null,
  store = null,
  actor = 'local-verifier',
  onMismatchState = null,
}) {
  const errors = [];
  const normFormat = normalizeFormat(format || path.extname(String(filePath || '')).slice(1));
  const verifiedAt = new Date().toISOString();

  if (!filePath || typeof filePath !== 'string') {
    errors.push('Missing filePath');
  }

  let st = null;
  if (!errors.length) {
    try {
      st = await stat(filePath);
      if (!st.isFile()) errors.push(`Path is not a regular file: ${filePath}`);
    } catch (err) {
      errors.push(`Local file missing or unreadable (${filePath}): ${err.message}`);
    }
  }

  let bytes = 0;
  let sha256 = null;
  let width = null;
  let height = null;

  if (!errors.length) {
    if (st.size <= 0) {
      errors.push(`File is empty (0 bytes): ${filePath}`);
    }
    const header = await inspectFormatHeader(filePath, normFormat);
    width = header.width;
    height = header.height;
    if (!header.ok) errors.push(...header.errors);

    const streamed = await hashFileStreaming(filePath);
    bytes = streamed.bytes;
    sha256 = streamed.sha256;

    if (bytes !== st.size) {
      errors.push(`Streamed byte count (${bytes}) differed from file size (${st.size})`);
    }
    if (expectedBytes !== null && expectedBytes !== undefined && bytes !== expectedBytes) {
      errors.push(`Byte length mismatch for ${assetId || filePath}: expected ${expectedBytes}, got ${bytes}`);
    }
    if (expectedSha256) {
      const normExp = normalizeSha256(expectedSha256);
      if (!SHA256_RE.test(normExp)) {
        errors.push(`Invalid expectedSha256 "${expectedSha256}"`);
      } else if (sha256 !== normExp) {
        errors.push(`SHA-256 mismatch for ${assetId || filePath}: expected ${normExp}, got ${sha256}`);
      }
    }
    if (expectedWidth !== null && expectedWidth !== undefined) {
      if (width !== expectedWidth) errors.push(`Width mismatch for ${assetId || filePath}: expected ${expectedWidth}, got ${width}`);
    }
    if (expectedHeight !== null && expectedHeight !== undefined) {
      if (height !== expectedHeight) errors.push(`Height mismatch for ${assetId || filePath}: expected ${expectedHeight}, got ${height}`);
    }
    if (minWidth !== null && minWidth !== undefined && !(width >= minWidth)) {
      errors.push(`Width ${width} below minWidth ${minWidth} for ${assetId || filePath}`);
    }
    if (minHeight !== null && minHeight !== undefined && !(height >= minHeight)) {
      errors.push(`Height ${height} below minHeight ${minHeight} for ${assetId || filePath}`);
    }
  }

  const ok = errors.length === 0;
  let state = null;
  if (store && packId && assetId) {
    const current = await store.getAsset(packId, assetId);
    if (current) {
      if (ok) {
        if (current.state === LIFECYCLE_STATES.GENERATED) {
          const updated = await store.transitionAsset(packId, assetId, LIFECYCLE_STATES.LOCALLY_VERIFIED, {
            actor,
            timestamp: verifiedAt,
            evidence: { filePath, format: normFormat, bytes, sha256, width, height, verifiedAt },
          });
          state = updated.state;
        } else {
          state = current.state;
        }
      } else {
        const failTarget = onMismatchState
          ?? (LOCALLY_VERIFIED_OR_LATER.has(current.state) ? LIFECYCLE_STATES.RECOVERY_REQUIRED : LIFECYCLE_STATES.FAILED);
        if (isValidTransition(current.state, failTarget)) {
          const updated = await store.transitionAsset(packId, assetId, failTarget, {
            actor,
            reason: errors.join('; '),
            timestamp: verifiedAt,
            evidence: { filePath, format: normFormat, bytes, sha256, width, height, errors },
          });
          state = updated.state;
        } else {
          state = current.state;
        }
      }
    }
  }

  return { ok, filePath, format: normFormat, bytes, sha256, width, height, errors, verifiedAt, ...(state ? { state } : {}) };
}

/**
 * Verify all local files belonging to a pack via streaming SHA-256 + magic bytes + byte lengths + dimensions.
 * Transitions pack `GENERATED -> LOCALLY_VERIFIED` on complete pass, or `FAILED`/`RECOVERY_REQUIRED` on any mismatch.
 */
export async function verifyLocalPack({
  packId,
  assets,
  store = null,
  actor = 'local-verifier',
  onMismatchState = null,
}) {
  assertValidPackId(packId);
  const verifiedAssets = [];
  const failedAssets = [];
  const errors = [];

  if (!Array.isArray(assets) || assets.length === 0) {
    errors.push(`Pack "${packId}" contains no assets to verify`);
  } else {
    for (const item of assets) {
      const res = await verifyLocalAsset({
        ...item,
        packId,
        store,
        actor,
        onMismatchState,
      });
      if (res.ok) verifiedAssets.push({ assetId: item.assetId ?? null, ...res });
      else {
        failedAssets.push({ assetId: item.assetId ?? null, ...res });
        errors.push(...res.errors);
      }
    }
  }

  const ok = errors.length === 0 && verifiedAssets.length > 0;
  const verifiedAt = new Date().toISOString();
  let state = null;

  if (store) {
    const pack = await store.getPack(packId);
    if (pack) {
      if (ok) {
        if (pack.state === LIFECYCLE_STATES.GENERATED) {
          const totalBytes = verifiedAssets.reduce((sum, a) => sum + a.bytes, 0);
          const updated = await store.transitionPack(packId, LIFECYCLE_STATES.LOCALLY_VERIFIED, {
            actor,
            timestamp: verifiedAt,
            evidence: {
              assetCount: verifiedAssets.length,
              totalBytes,
              verifiedAt,
              assets: verifiedAssets.map(a => ({
                assetId: a.assetId,
                sha256: a.sha256,
                bytes: a.bytes,
                format: a.format,
                width: a.width,
                height: a.height,
              })),
            },
          });
          state = updated.state;
        } else {
          state = pack.state;
        }
      } else {
        const failTarget = onMismatchState
          ?? (LOCALLY_VERIFIED_OR_LATER.has(pack.state) ? LIFECYCLE_STATES.RECOVERY_REQUIRED : LIFECYCLE_STATES.FAILED);
        if (isValidTransition(pack.state, failTarget)) {
          const updated = await store.transitionPack(packId, failTarget, {
            actor,
            reason: errors.join('; '),
            timestamp: verifiedAt,
            evidence: { failedCount: failedAssets.length, errors },
          });
          state = updated.state;
        } else {
          state = pack.state;
        }
      }
    }
  }

  return { ok, packId, verifiedAssets, failedAssets, errors, verifiedAt, ...(state ? { state } : {}) };
}

/**
 * Mandatory cleanup safety guard.
 * Refuses deleting a local original UNLESS all four invariants hold:
 *   1. Verified publication receipt exists in state STORAGE_VERIFIED, READY_TO_PUBLISH, PUBLICLY_VERIFIED, or PUBLISHED
 *      (and live store state, if tracked, is also cleanup-eligible),
 *   2. Receipt's actualSha256 matches the local file's streaming SHA-256 (and catalog expectedSha256 if provided),
 *   3. Retention policy (>= 24h after verifiedAt) is satisfied,
 *   4. It is NOT the sole surviving copy (hasVerifiedRemoteCopy === true with durable physicalStorageLocation).
 */
export async function canDeleteLocalOriginal({
  filePath,
  packId,
  assetId = null,
  receipt = null,
  store = null,
  expectedSha256 = null,
  expectedPipelineVersion = PIPELINE_VERSION,
  expectedMetadataVersion = undefined,
  minRetentionHours = DEFAULT_MIN_RETENTION_HOURS,
  hasVerifiedRemoteCopy = undefined,
  now = Date.now(),
}) {
  const reasons = [];
  let resolvedReceipt = receipt;

  if (!resolvedReceipt && store && packId && PACK_ID_RE.test(packId)) {
    resolvedReceipt = await store.getReceipt(packId, assetId);
  }

  if (!resolvedReceipt) {
    reasons.push(`Missing verified publication receipt for ${assetId || packId || filePath}`);
  }

  let livePack = null;
  if (store && packId && PACK_ID_RE.test(packId)) {
    livePack = await store.getPack(packId);
    if (livePack && !CLEANUP_ELIGIBLE_STATES.has(livePack.state)) {
      reasons.push(`Pack "${packId}" live lifecycle state is ${livePack.state} (must be in ${[...CLEANUP_ELIGIBLE_STATES].join(', ')})`);
    }
    if (livePack && assetId && livePack.assets[assetId] && !CLEANUP_ELIGIBLE_STATES.has(livePack.assets[assetId].state)) {
      reasons.push(`Asset "${assetId}" live lifecycle state is ${livePack.assets[assetId].state} (must be in ${[...CLEANUP_ELIGIBLE_STATES].join(', ')})`);
    }
  }

  const effectiveMetaVer = expectedMetadataVersion !== undefined
    ? expectedMetadataVersion
    : (livePack ? livePack.metadataVersion : undefined);

  let receiptCheck = null;
  if (resolvedReceipt) {
    receiptCheck = verifyPublicationReceipt(resolvedReceipt, {
      allowedStates: CLEANUP_ELIGIBLE_STATES,
      expectedPackId: packId || undefined,
      expectedAssetId: assetId || undefined,
      expectedPipelineVersion,
      requireCurrentPipelineVersion: true,
      ...(effectiveMetaVer !== undefined ? { expectedMetadataVersion: effectiveMetaVer } : {}),
    });
    if (!receiptCheck.ok) {
      reasons.push(...receiptCheck.errors);
    }
  }

  const remoteCopyFlag = hasVerifiedRemoteCopy !== undefined
    ? hasVerifiedRemoteCopy
    : resolvedReceipt?.hasVerifiedRemoteCopy;
  if (remoteCopyFlag !== true || !resolvedReceipt?.physicalStorageLocation) {
    reasons.push('Refusing to delete sole surviving copy (hasVerifiedRemoteCopy must be true with verified remote physicalStorageLocation)');
  }

  const requestedHours = Number(minRetentionHours);
  if (!Number.isFinite(requestedHours) || requestedHours < DEFAULT_MIN_RETENTION_HOURS) {
    reasons.push(`Invalid retention policy minRetentionHours=${String(minRetentionHours)} (minimum ${DEFAULT_MIN_RETENTION_HOURS}h enforced)`);
  }
  const requiredRetentionHours = Number.isFinite(requestedHours) && requestedHours >= DEFAULT_MIN_RETENTION_HOURS
    ? requestedHours
    : DEFAULT_MIN_RETENTION_HOURS;

  const nowMs = now instanceof Date ? now.getTime() : (typeof now === 'string' ? Date.parse(now) : Number(now));
  let elapsedHours = null;
  if (resolvedReceipt?.verifiedAt) {
    const verifiedMs = Date.parse(resolvedReceipt.verifiedAt);
    if (!Number.isFinite(verifiedMs) || !Number.isFinite(nowMs)) {
      reasons.push('Unable to evaluate retention window due to invalid timestamp');
    } else {
      elapsedHours = (nowMs - verifiedMs) / 3_600_000;
      if (elapsedHours < requiredRetentionHours) {
        reasons.push(
          `Retention policy not satisfied: only ${elapsedHours.toFixed(2)}h elapsed since ${resolvedReceipt.verifiedAt} (requires >= ${requiredRetentionHours}h)`,
        );
      }
    }
  }

  let localSha256 = null;
  let localBytes = null;
  const receiptTargetSha = receiptCheck?.matchedAsset
    ? normalizeSha256(receiptCheck.matchedAsset.actualSha256)
    : normalizeSha256(resolvedReceipt?.actualSha256);

  if (filePath) {
    try {
      const streamed = await hashFileStreaming(filePath);
      localSha256 = streamed.sha256;
      localBytes = streamed.bytes;
    } catch (err) {
      reasons.push(`Unable to hash local file ${filePath}: ${err.message}`);
    }
  }

  if (localSha256 && receiptTargetSha && localSha256 !== receiptTargetSha) {
    reasons.push(`Local file SHA-256 (${localSha256}) does not match verified receipt actualSha256 (${receiptTargetSha})`);
  }
  if (expectedSha256) {
    const normExp = normalizeSha256(expectedSha256);
    if (receiptTargetSha && normExp !== receiptTargetSha) {
      reasons.push(`Catalog expectedSha256 (${normExp}) does not match receipt actualSha256 (${receiptTargetSha})`);
    }
    if (localSha256 && normExp !== localSha256) {
      reasons.push(`Local file SHA-256 (${localSha256}) does not match catalog expectedSha256 (${normExp})`);
    }
  }

  const allowed = reasons.length === 0;
  return {
    allowed,
    code: allowed ? 'CLEANUP_ALLOWED' : 'UNSAFE_CLEANUP_BLOCKED',
    packId: packId ?? resolvedReceipt?.packId ?? null,
    assetId: assetId ?? resolvedReceipt?.assetId ?? null,
    filePath: filePath ?? null,
    receiptId: resolvedReceipt?.receiptId ?? null,
    receiptState: resolvedReceipt?.state ?? null,
    localSha256,
    localBytes,
    receiptSha256: receiptTargetSha || null,
    pipelineVersion: resolvedReceipt?.pipelineVersion ?? null,
    expectedPipelineVersion,
    elapsedHours,
    requiredRetentionHours,
    reasons,
  };
}

/** Alias for `canDeleteLocalOriginal`: enforces verified receipt for exact current `sha256` + `pipelineVersion`, retention, and remote copy invariants. */
export const canCleanupLocalSource = canDeleteLocalOriginal;

/**
 * Safely clean up local original files ONLY after passing `canDeleteLocalOriginal` for every target.
 * Fail-closed: if ANY target is blocked, nothing is deleted, every blocked attempt is logged,
 * and `LifecycleError('UNSAFE_CLEANUP_BLOCKED')` is thrown.
 */
export async function safeCleanupOriginals(targets, opts = {}) {
  const list = Array.isArray(targets) ? targets : [targets];
  if (!list.length) {
    return { deleted: [], blocked: [], dryRun: Boolean(opts.dryRun) };
  }

  const evaluations = [];
  for (const target of list) {
    const res = await canDeleteLocalOriginal({
      ...target,
      store: target.store ?? opts.store ?? null,
      minRetentionHours: target.minRetentionHours ?? opts.minRetentionHours ?? DEFAULT_MIN_RETENTION_HOURS,
      now: target.now ?? opts.now ?? Date.now(),
    });
    evaluations.push(res);
  }

  const blocked = evaluations.filter(e => !e.allowed);
  const logAudit = async entry => {
    const record = {
      ...entry,
      actor: opts.actor ?? 'cleanup-guard',
      timestamp: new Date().toISOString(),
    };
    if (opts.store) {
      await opts.store.recordCleanupAudit(record);
    }
    if (opts.auditLogPath) {
      await mkdir(path.dirname(opts.auditLogPath), { recursive: true });
      await appendFile(opts.auditLogPath, JSON.stringify(record) + '\n', 'utf8');
    }
    if (opts.logger) {
      const msg = `[${record.code}] ${record.filePath || record.assetId || record.packId}: ${record.reasons?.join('; ') || 'allowed'}`;
      if (record.allowed) {
        if (typeof opts.logger.info === 'function') opts.logger.info(msg, record);
      } else if (typeof opts.logger.error === 'function') {
        opts.logger.error(msg, record);
      } else if (typeof opts.logger.warn === 'function') {
        opts.logger.warn(msg, record);
      }
    }
  };

  if (blocked.length > 0) {
    for (const item of blocked) await logAudit(item);
    throw new LifecycleError(
      'UNSAFE_CLEANUP_BLOCKED',
      `Blocked unsafe deletion of ${blocked.length} unverified/protected local original(s): ${blocked[0].reasons.join('; ')}`,
      { blocked, evaluated: evaluations },
    );
  }

  const deleted = [];
  for (const item of evaluations) {
    if (!opts.dryRun && item.filePath) {
      await rm(item.filePath, { force: false });
    }
    await logAudit({ ...item, dryRun: Boolean(opts.dryRun), deleted: !opts.dryRun });
    deleted.push(item);
  }

  return { deleted, blocked: [], dryRun: Boolean(opts.dryRun) };
}

/**
 * Enforced catalog registration gate.
 * Registering source metadata into `catalog/<pack>.json` requires `LOCALLY_VERIFIED`
 * (streaming SHA-256 + magic bytes + non-empty bytes) and records a durable pending lifecycle record
 * so unfinished uploads can never disappear silently.
 */
export async function assertReadyForCatalogRegistration({
  packId,
  assets = [],
  store = null,
  localFiles = null,
  actor = 'catalog-register',
  sourceCommit = null,
  requireStorageVerified = false,
  receipt = null,
  receiptsDir = null,
}) {
  assertValidPackId(packId);
  if (!Array.isArray(assets) || assets.length === 0) {
    throw new LifecycleError('CATALOG_REGISTRATION_BLOCKED', `Cannot register empty pack "${packId}"`, { packId });
  }

  for (const asset of assets) {
    if (!asset?.id || !ASSET_ID_RE.test(asset.id) || asset.id.split('/')[0] !== packId) {
      throw new LifecycleError('CATALOG_REGISTRATION_BLOCKED', `Invalid asset id "${String(asset?.id)}" for pack "${packId}"`, { packId });
    }
    if (!Number.isSafeInteger(asset.bytes) || asset.bytes <= 0 || !SHA256_RE.test(normalizeSha256(asset.sha256))) {
      throw new LifecycleError('CATALOG_REGISTRATION_BLOCKED', `Asset "${asset.id}" has invalid bytes or sha256`, { packId, assetId: asset.id });
    }
    if (!SUPPORTED_FORMATS.has(normalizeFormat(asset.format))) {
      throw new LifecycleError('CATALOG_REGISTRATION_BLOCKED', `Asset "${asset.id}" has unsupported format "${String(asset.format)}"`, {
        packId,
        assetId: asset.id,
      });
    }
  }

  let verifiedFromFiles = false;
  if (localFiles) {
    const resolveFile = typeof localFiles === 'function'
      ? localFiles
      : (id => (localFiles instanceof Map ? localFiles.get(id) : localFiles[id]));
    const specs = assets.map(a => ({
      assetId: a.id,
      filePath: resolveFile(a.id),
      format: a.format,
      expectedSha256: a.sha256,
      expectedBytes: a.bytes,
      expectedWidth: a.width ?? null,
      expectedHeight: a.height ?? null,
    }));
    const localCheck = await verifyLocalPack({ packId, assets: specs, store: null, actor });
    if (!localCheck.ok) {
      throw new LifecycleError(
        'CATALOG_REGISTRATION_BLOCKED',
        `Local verification failed for pack "${packId}": ${localCheck.errors.join('; ')}`,
        { packId, errors: localCheck.errors, failedAssets: localCheck.failedAssets },
      );
    }
    verifiedFromFiles = true;
  }

  let state = null;
  let pendingUpload = true;
  if (store) {
    let pack = await store.getPack(packId);
    if (!pack && verifiedFromFiles) {
      pack = await store.createPack(packId, { actor, sourceCommit, metadata: { assetCount: assets.length } });
      await store.transitionPack(packId, LIFECYCLE_STATES.GENERATED, { actor });
      pack = await store.transitionPack(packId, LIFECYCLE_STATES.LOCALLY_VERIFIED, {
        actor,
        evidence: { assetCount: assets.length, verifiedFromFiles: true },
      });
    }
    if (!pack) {
      throw new LifecycleError(
        'CATALOG_REGISTRATION_BLOCKED',
        `Pack "${packId}" has no LOCALLY_VERIFIED lifecycle record in store`,
        { packId },
      );
    }
    if (!LOCALLY_VERIFIED_OR_LATER.has(pack.state)) {
      throw new LifecycleError(
        'CATALOG_REGISTRATION_BLOCKED',
        `Pack "${packId}" is in state ${pack.state}; LOCALLY_VERIFIED is required before registering catalog/<pack>.json`,
        { packId, state: pack.state },
      );
    }
    const updated = store.recordCatalogRegistrationSync(packId, { assetCount: assets.length, actor, sourceCommit });
    state = updated.state;
    pendingUpload = updated.pendingUpload;
  } else if (!verifiedFromFiles) {
    throw new LifecycleError(
      'CATALOG_REGISTRATION_BLOCKED',
      `Pack "${packId}" cannot be registered without either a LOCALLY_VERIFIED LifecycleStore record or verified localFiles`,
      { packId },
    );
  } else {
    state = LIFECYCLE_STATES.LOCALLY_VERIFIED;
  }

  if (requireStorageVerified) {
    await assertReadyForPublicRelease({ packId, assets, receipt, store, receiptsDir });
    pendingUpload = false;
  }

  return { ok: true, packId, state, pendingUpload, verifiedAssetCount: assets.length };
}

function resolveReceiptFileSync(receiptsDir, packId) {
  const direct = path.join(receiptsDir, `${packId}.json`);
  if (existsSync(direct)) return direct;
  const nested = path.join(receiptsDir, 'receipts', `${packId}.json`);
  if (existsSync(nested)) return nested;
  return null;
}

/**
 * Inspect verified receipts or lifecycle state to determine whether build-side preview generation
 * has been explicitly verified for `assetId` (via a verified `previewSha256` / `previewStatus === 'verified'`).
 */
export function hasVerifiedPreviewEvidenceSync(packId, assetId, {
  receiptsDir = null,
  lifecycleDir = null,
  expectedPipelineVersion = PIPELINE_VERSION,
} = {}) {
  if (!packId || !PACK_ID_RE.test(packId) || !assetId || !ASSET_ID_RE.test(assetId)) return false;
  if (receiptsDir) {
    const file = resolveReceiptFileSync(receiptsDir, packId);
    if (file) {
      try {
        const receipt = JSON.parse(readFileSync(file, 'utf8'));
        const check = verifyPublicationReceipt(receipt, {
          expectedPackId: packId,
          expectedAssetId: assetId,
          expectedPipelineVersion,
          requireCurrentPipelineVersion: true,
        });
        if (check.ok) {
          const prevSha = check.matchedAsset?.previewSha256 ?? receipt.previewSha256 ?? null;
          const prevUrl = check.matchedAsset?.previewUrl ?? receipt.previewUrl ?? null;
          if ((prevSha && SHA256_RE.test(normalizeSha256(prevSha))) || (typeof prevUrl === 'string' && prevUrl.trim())) {
            return true;
          }
        }
      } catch {}
    }
  }
  if (lifecycleDir) {
    try {
      const store = new LifecycleStore(lifecycleDir);
      const pack = store.getPackSync(packId);
      const asset = pack?.assets?.[assetId];
      if (asset && asset.previewStatus === PREVIEW_STATUSES.VERIFIED && (asset.previewSha256 || asset.previewUrl)) {
        return true;
      }
    } catch {}
  }
  return false;
}

/**
 * Synchronously verify a pack and its catalog assets against a durable receipt in `receiptsDir` (or a receipt object).
 * Automatically treats receipts as INVALID / STALE whenever any asset's `sha256`, `bytes`, `metadataVersion`,
 * `pipelineVersion`, or required `previewSha256` drifts from the receipt.
 * Returns an array of problem strings (empty array = valid).
 */
export function verifyPackReceiptSync(pack, packAssets, receiptsDirOrReceipt, {
  allowedStates = STORAGE_VERIFIED_OR_LATER,
  expectedPipelineVersion = PIPELINE_VERSION,
  expectedMetadataVersion = undefined,
  expectedPreviewSha256ByAsset = null,
  requirePreviewSha256 = false,
} = {}) {
  const problems = [];
  const packId = typeof pack === 'string' ? pack : pack?.id;
  if (!packId || !PACK_ID_RE.test(packId)) {
    return [`Invalid pack id "${String(packId)}" for receipt check`];
  }

  let receipt = null;
  if (typeof receiptsDirOrReceipt === 'string') {
    const file = resolveReceiptFileSync(receiptsDirOrReceipt, packId);
    if (!file) {
      return [`Missing STORAGE_VERIFIED publication receipt for pack ${packId} in ${receiptsDirOrReceipt}`];
    }
    try {
      receipt = JSON.parse(readFileSync(file, 'utf8'));
    } catch (err) {
      return [`Unreadable publication receipt for pack ${packId}: ${err.message}`];
    }
  } else {
    receipt = receiptsDirOrReceipt;
  }

  const targetMetaVer = expectedMetadataVersion !== undefined
    ? expectedMetadataVersion
    : (typeof pack === 'object' && pack?.metadataVersion !== undefined ? pack.metadataVersion : undefined);

  const check = verifyPublicationReceipt(receipt, {
    expectedPackId: packId,
    allowedStates,
    expectedPipelineVersion,
    requireCurrentPipelineVersion: true,
    ...(targetMetaVer !== undefined ? { expectedMetadataVersion: targetMetaVer } : {}),
  });
  if (!check.ok) {
    for (const err of check.errors) problems.push(`Invalid publication receipt for pack ${packId}: ${err}`);
    return problems;
  }

  if (receipt.hasVerifiedRemoteCopy !== true) {
    problems.push(`Publication receipt for pack ${packId} does not confirm verified remote copy`);
  }

  const lookupExpectedPreviewSha = asset => {
    if (expectedPreviewSha256ByAsset instanceof Map && expectedPreviewSha256ByAsset.has(asset.id)) {
      return expectedPreviewSha256ByAsset.get(asset.id);
    }
    if (expectedPreviewSha256ByAsset && typeof expectedPreviewSha256ByAsset === 'object' && Object.hasOwn(expectedPreviewSha256ByAsset, asset.id)) {
      return expectedPreviewSha256ByAsset[asset.id];
    }
    return asset.previewSha256 ?? null;
  };

  if (Array.isArray(packAssets) && packAssets.length > 0) {
    if (Array.isArray(receipt.assets) && receipt.assets.length > 0) {
      const byId = new Map(receipt.assets.map(a => [a.assetId, a]));
      for (const asset of packAssets) {
        const entry = byId.get(asset.id);
        if (!entry) {
          problems.push(`Missing verified receipt entry for asset ${asset.id}`);
          continue;
        }
        if (normalizeSha256(entry.actualSha256) !== normalizeSha256(asset.sha256)) {
          problems.push(`Receipt is stale/invalid: SHA-256 mismatch for ${asset.id} (catalog ${asset.sha256}, receipt ${entry.actualSha256})`);
        }
        if (entry.bytes !== asset.bytes) {
          problems.push(`Receipt is stale/invalid: byte length mismatch for ${asset.id} (catalog ${asset.bytes}, receipt ${entry.bytes})`);
        }
        if (normalizeFormat(entry.format) !== normalizeFormat(asset.format)) {
          problems.push(`Receipt format mismatch for ${asset.id} (catalog ${asset.format}, receipt ${entry.format})`);
        }
        const entryPipe = entry.pipelineVersion ?? receipt.pipelineVersion;
        if (entryPipe !== expectedPipelineVersion) {
          problems.push(`Receipt is stale/invalid: pipelineVersion mismatch for ${asset.id} (expected ${expectedPipelineVersion}, receipt ${entryPipe ?? 'missing'})`);
        }
        const assetTargetMetaVer = asset.metadataVersion !== undefined ? asset.metadataVersion : targetMetaVer;
        if (assetTargetMetaVer !== undefined) {
          const entryMetaVer = entry.metadataVersion ?? receipt.metadataVersion;
          if (entryMetaVer !== assetTargetMetaVer) {
            problems.push(`Receipt is stale/invalid: metadataVersion mismatch for ${asset.id} (expected ${assetTargetMetaVer}, receipt ${entryMetaVer ?? 'missing'})`);
          }
        }
        const policy = getFormatPolicy(asset.format);
        const expectedPrevSha = lookupExpectedPreviewSha(asset);
        if (expectedPrevSha) {
          if (normalizeSha256(entry.previewSha256) !== normalizeSha256(expectedPrevSha)) {
            problems.push(`Receipt is stale/invalid: previewSha256 mismatch for ${asset.id} (expected ${expectedPrevSha}, receipt ${entry.previewSha256 ?? 'missing'})`);
          }
        } else if (requirePreviewSha256 && policy?.requiresPreview && !SHA256_RE.test(normalizeSha256(entry.previewSha256))) {
          problems.push(`Receipt missing required previewSha256 for visual asset ${asset.id} (${asset.format})`);
        }
      }
    } else if (packAssets.length === 1 && receipt.assetId === packAssets[0].id) {
      const asset = packAssets[0];
      if (normalizeSha256(receipt.actualSha256) !== normalizeSha256(asset.sha256)) {
        problems.push(`Receipt is stale/invalid: SHA-256 mismatch for ${asset.id}`);
      }
      if (receipt.bytes !== asset.bytes) {
        problems.push(`Receipt is stale/invalid: byte length mismatch for ${asset.id}`);
      }
      if (normalizeFormat(receipt.format) !== normalizeFormat(asset.format)) {
        problems.push(`Receipt format mismatch for ${asset.id}`);
      }
      const assetTargetMetaVer = asset.metadataVersion !== undefined ? asset.metadataVersion : targetMetaVer;
      if (assetTargetMetaVer !== undefined && receipt.metadataVersion !== assetTargetMetaVer) {
        problems.push(`Receipt is stale/invalid: metadataVersion mismatch for ${asset.id} (expected ${assetTargetMetaVer}, receipt ${receipt.metadataVersion ?? 'missing'})`);
      }
      const policy = getFormatPolicy(asset.format);
      const expectedPrevSha = lookupExpectedPreviewSha(asset);
      if (expectedPrevSha && normalizeSha256(receipt.previewSha256) !== normalizeSha256(expectedPrevSha)) {
        problems.push(`Receipt is stale/invalid: previewSha256 mismatch for ${asset.id}`);
      } else if (requirePreviewSha256 && policy?.requiresPreview && !SHA256_RE.test(normalizeSha256(receipt.previewSha256))) {
        problems.push(`Receipt missing required previewSha256 for visual asset ${asset.id} (${asset.format})`);
      }
    } else {
      problems.push(`Publication receipt for pack ${packId} does not enumerate verified per-asset checksums for its ${packAssets.length} catalog asset(s)`);
    }
  }

  return problems;
}

/**
 * Synchronously verify a pack's lifecycle state and (when required) its STORAGE_VERIFIED publication receipt.
 * Returns an array of problem strings (empty array = valid).
 */
export function verifyPackLifecycleSync(pack, packAssets, stateDir, {
  requireStorageVerified = true,
  receiptsDir = null,
  expectedPipelineVersion = PIPELINE_VERSION,
  expectedMetadataVersion = undefined,
  requirePreviewSha256 = false,
} = {}) {
  const packId = typeof pack === 'string' ? pack : pack?.id;
  if (!packId || !PACK_ID_RE.test(packId)) {
    return [`Invalid pack id "${String(packId)}" for lifecycle check`];
  }
  const store = new LifecycleStore(stateDir);
  const record = store.getPackSync(packId);
  if (!record) {
    return [`Missing lifecycle record for pack ${packId} in ${stateDir}`];
  }
  const allowed = requireStorageVerified ? STORAGE_VERIFIED_OR_LATER : LOCALLY_VERIFIED_OR_LATER;
  if (!allowed.has(record.state)) {
    const expectedLabel = requireStorageVerified ? 'STORAGE_VERIFIED or later' : 'LOCALLY_VERIFIED or later';
    return [`Pack ${packId} lifecycle state is ${record.state} (requires ${expectedLabel})`];
  }
  if (record.pipelineVersion !== expectedPipelineVersion) {
    return [`Pack ${packId} lifecycle record is stale: pipelineVersion "${record.pipelineVersion ?? 'missing'}" does not match "${expectedPipelineVersion}"`];
  }
  const targetMetaVer = expectedMetadataVersion !== undefined
    ? expectedMetadataVersion
    : (typeof pack === 'object' && pack?.metadataVersion !== undefined ? pack.metadataVersion : record.metadataVersion);
  if (typeof pack === 'object' && pack?.metadataVersion !== undefined && record.metadataVersion !== pack.metadataVersion) {
    return [`Pack ${packId} lifecycle metadataVersion (${record.metadataVersion}) does not match catalog metadataVersion (${pack.metadataVersion})`];
  }
  if (!requireStorageVerified) return [];

  return verifyPackReceiptSync(pack, packAssets, receiptsDir ?? store.receiptsDir, {
    expectedPipelineVersion,
    expectedMetadataVersion: targetMetaVer,
    requirePreviewSha256,
  });
}

/**
 * Enforced public release gate.
 * Promoting a pack as publicly downloadable (`READY_TO_PUBLISH` / `PUBLISHED`) STRICTLY requires
 * a valid `STORAGE_VERIFIED`+ receipt covering every asset in the pack for the current `pipelineVersion`.
 */
export async function assertReadyForPublicRelease({
  packId,
  assets = [],
  receipt = null,
  store = null,
  receiptsDir = null,
  expectedSha256 = null,
  expectedPipelineVersion = PIPELINE_VERSION,
  expectedMetadataVersion = undefined,
  requirePubliclyVerified = false,
  requirePreviewSha256 = false,
}) {
  assertValidPackId(packId);
  const allowedStates = requirePubliclyVerified
    ? new Set([LIFECYCLE_STATES.PUBLICLY_VERIFIED, LIFECYCLE_STATES.PUBLISHED])
    : STORAGE_VERIFIED_OR_LATER;

  let resolvedReceipt = receipt;
  if (!resolvedReceipt && store) {
    resolvedReceipt = await store.getReceipt(packId, null);
  }
  if (!resolvedReceipt && receiptsDir) {
    const file = resolveReceiptFileSync(receiptsDir, packId);
    if (file) resolvedReceipt = JSON.parse(await readFile(file, 'utf8'));
  }

  if (!resolvedReceipt) {
    throw new LifecycleError(
      'PUBLIC_RELEASE_BLOCKED',
      `Cannot release pack "${packId}" publicly without a STORAGE_VERIFIED publication receipt`,
      { packId },
    );
  }

  let livePack = null;
  if (store) {
    livePack = await store.getPack(packId);
    if (!livePack) {
      throw new LifecycleError('PUBLIC_RELEASE_BLOCKED', `Pack "${packId}" has no lifecycle record in store`, { packId });
    }
    if (!allowedStates.has(livePack.state)) {
      throw new LifecycleError(
        'PUBLIC_RELEASE_BLOCKED',
        `Pack "${packId}" lifecycle state is ${livePack.state}; cannot promote to public release without STORAGE_VERIFIED`,
        { packId, state: livePack.state },
      );
    }
  }

  const targetMetaVer = expectedMetadataVersion !== undefined
    ? expectedMetadataVersion
    : (livePack ? livePack.metadataVersion : undefined);

  const check = verifyPublicationReceipt(resolvedReceipt, {
    expectedPackId: packId,
    expectedSha256: expectedSha256 ?? undefined,
    expectedPipelineVersion,
    requireCurrentPipelineVersion: true,
    ...(targetMetaVer !== undefined ? { expectedMetadataVersion: targetMetaVer } : {}),
    allowedStates,
  });
  if (!check.ok) {
    throw new LifecycleError(
      'PUBLIC_RELEASE_BLOCKED',
      `Publication receipt failed verification for pack "${packId}": ${check.errors.join('; ')}`,
      { packId, errors: check.errors },
    );
  }

  const assetProblems = verifyPackReceiptSync(packId, assets, resolvedReceipt, {
    allowedStates,
    expectedPipelineVersion,
    expectedMetadataVersion: targetMetaVer,
    requirePreviewSha256,
  });
  if (assetProblems.length) {
    throw new LifecycleError(
      'PUBLIC_RELEASE_BLOCKED',
      `Public release blocked for pack "${packId}": ${assetProblems.join('; ')}`,
      { packId, problems: assetProblems },
    );
  }

  return {
    ok: true,
    packId,
    state: resolvedReceipt.state,
    receiptId: resolvedReceipt.receiptId,
    pipelineVersion: resolvedReceipt.pipelineVersion,
    metadataVersion: resolvedReceipt.metadataVersion,
    verifiedAssetCount: Array.isArray(assets) && assets.length ? assets.length : (resolvedReceipt.assets?.length ?? 1),
  };
}
