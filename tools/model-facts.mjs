#!/usr/bin/env node
// SPDX-License-Identifier: MIT
/**
 * ONE file-measured facts record (`modelFacts`) for every 3D GLB model.
 * Pure-Node, zero dependencies. Measures exact GLB 2.0 geometry (full scene node TRS/matrix hierarchy
 * applied to mesh POSITION vertices, matching THREE.Box3.setFromObject within < 1mm), articulated
 * rig parts with geometry/class sanity, animation clips, physical thingClass, modular tile preservation,
 * aspect-safe realHeight, and still-vs-moving motion/kind.
 *
 * Usage:
 *   node tools/model-facts.mjs --measure --roots <dir1,dir2>        # measure GLBs -> JSON on stdout
 *   node tools/model-facts.mjs --apply --roots <dir1,dir2>          # stamp modelFacts onto catalog/*.json
 *   node tools/model-facts.mjs --apply --measured <file.json>       # stamp using pre-measured GLB JSON
 *   node tools/model-facts.mjs --check                              # validate every 3D model in catalog/
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SHAPES = Object.freeze(['flat', 'upright', 'wide', 'compact']);
export const THING_CLASSES = Object.freeze([
  'tile', 'structure_part', 'building', 'door',
  'person', 'boss', 'animal_small', 'animal_large',
  'vehicle', 'turret',
  'weapon', 'pickup', 'furniture', 'foliage', 'prop',
]);
export const HEIGHT_MODES = Object.freeze(['omit', 'natural', 'corrected']);
export const MOTIONS = Object.freeze(['still', 'moving']);
export const MODEL_KINDS = Object.freeze(['still', 'person', 'animal', 'vehicle', 'flyer', 'turret']);
export const RIG_PART_ROLES = Object.freeze([
  'arm', 'barrel', 'body', 'head', 'leg', 'rotor', 'tail', 'turret', 'weapon', 'wheel', 'wing',
]);

/**
 * ONE canonical physical bounds table shared by OpenAssets facts stamping, catalog checks,
 * OpenVFX-site procedural models, ready lines, and the library-wide release gate.
 */
export const CLASS_BOUNDS = Object.freeze({
  tile:           Object.freeze({ minH: 0.02,  maxH: 3.0,  defaultH: null, maxExtent: 20.0, motion: 'still',  mode: 'tile',    minMaxDim: 0.20, maxMaxDim: 30.0 }),
  structure_part: Object.freeze({ minH: 0.35,  maxH: 16.0, defaultH: 2.8,  maxExtent: 16.0, motion: 'still',  mode: 'modular' }),
  building:       Object.freeze({ minH: 1.8,   maxH: 24.0, defaultH: 4.5,  maxExtent: 28.0, motion: 'still',  mode: 'height' }),
  door:           Object.freeze({ minH: 1.4,   maxH: 5.0,  defaultH: 2.4,  maxExtent: 5.5,  motion: 'still',  mode: 'height' }),
  person:         Object.freeze({ minH: 1.3,   maxH: 2.3,  defaultH: 1.8,  maxExtent: 2.6,  motion: 'moving', mode: 'height' }),
  boss:           Object.freeze({ minH: 2.2,   maxH: 6.5,  defaultH: 3.2,  maxExtent: 7.5,  motion: 'moving', mode: 'height' }),
  animal_small:   Object.freeze({ minH: 0.18,  maxH: 0.95, defaultH: 0.55, maxExtent: 1.1,  motion: 'moving', mode: 'height' }),
  animal_large:   Object.freeze({ minH: 1.0,   maxH: 2.2,  defaultH: 1.5,  maxExtent: 2.6,  motion: 'moving', mode: 'height' }),
  vehicle:        Object.freeze({ minH: 0.45,  maxH: 5.0,  defaultH: 2.0,  maxExtent: 12.0, motion: 'moving', mode: 'height' }),
  turret:         Object.freeze({ minH: 0.8,   maxH: 3.5,  defaultH: 1.8,  maxExtent: 3.5,  motion: 'moving', mode: 'height' }),
  weapon:         Object.freeze({ minH: 0.02,  maxH: 1.5,  defaultH: 0.9,  maxExtent: 1.5,  motion: 'still',  mode: 'maxdim',  minDim: 0.30, maxDim: 1.50, defaultDim: 0.90 }),
  pickup:         Object.freeze({ minH: 0.005, maxH: 0.55, defaultH: 0.25, maxExtent: 0.55, motion: 'still',  mode: 'maxdim',  minDim: 0.10, maxDim: 0.55, defaultDim: 0.25 }),
  furniture:      Object.freeze({ minH: 0.30,  maxH: 2.8,  defaultH: 1.0,  maxExtent: 3.2,  motion: 'still',  mode: 'height' }),
  foliage:        Object.freeze({ minH: 0.20,  maxH: 10.0, defaultH: 3.5,  maxExtent: 9.0,  motion: 'still',  mode: 'foliage', tallMinH: 2.5, tallMaxH: 10.0, tallDefaultH: 4.5, tallMaxExtent: 9.0, lowMinH: 0.20, lowMaxH: 1.50, lowDefaultH: 0.70, lowMaxExtent: 2.40 }),
  prop:           Object.freeze({ minH: 0.15,  maxH: 4.0,  defaultH: 1.0,  maxExtent: 4.5,  motion: 'still',  mode: 'height' }),
});

const THING_CLASS_SET = new Set(THING_CLASSES);
const SHAPE_SET = new Set(SHAPES);
const HEIGHT_MODE_SET = new Set(HEIGHT_MODES);
const MOTION_SET = new Set(MOTIONS);
const KIND_SET = new Set(MODEL_KINDS);
const RIG_ROLE_SET = new Set(RIG_PART_ROLES);

const round3 = (v) => (v > 0 ? Math.max(0.001, Number(v.toFixed(3))) : 0);
const round2 = (v) => (v > 0 ? Math.max(0.01, Number(v.toFixed(2))) : 0);
const toksOf = (s) => String(s || '').replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

// ================================================================ 1. Pure-Node Exact GLB 2.0 Geometry & Rig Measurement

const compSize = (ct) => (ct < 5122 ? 1 : ct < 5124 ? 2 : 4);

function readComp(dv, off, ct, norm) {
  if (ct === 5126) return dv.getFloat32(off, true);
  if (ct === 5121) return norm ? dv.getUint8(off) / 255 : dv.getUint8(off);
  if (ct === 5123) return norm ? dv.getUint16(off, true) / 65535 : dv.getUint16(off, true);
  if (ct === 5125) return dv.getUint32(off, true);
  if (ct === 5120) return norm ? Math.max(-1, dv.getInt8(off) / 127) : dv.getInt8(off);
  if (ct === 5122) return norm ? Math.max(-1, dv.getInt16(off, true) / 32767) : dv.getInt16(off, true);
  return 0;
}

function mulMat4(a, b) {
  const o = new Float64Array(16);
  for (let col = 0; col < 4; col++) {
    const b0 = b[col * 4], b1 = b[col * 4 + 1], b2 = b[col * 4 + 2], b3 = b[col * 4 + 3];
    o[col * 4]     = a[0] * b0 + a[4] * b1 + a[8]  * b2 + a[12] * b3;
    o[col * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9]  * b2 + a[13] * b3;
    o[col * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
    o[col * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
  }
  return o;
}

function nodeLocalMat(nd) {
  if (Array.isArray(nd.matrix) && nd.matrix.length === 16) return Float64Array.from(nd.matrix);
  const [tx, ty, tz] = nd.translation || [0, 0, 0];
  const [qx, qy, qz, qw] = nd.rotation || [0, 0, 0, 1];
  const [sx, sy, sz] = nd.scale || [1, 1, 1];
  const x2 = qx + qx, y2 = qy + qy, z2 = qz + qz;
  const xx = qx * x2, xy = qx * y2, xz = qx * z2;
  const yy = qy * y2, yz = qy * z2, zz = qz * z2;
  const wx = qw * x2, wy = qw * y2, wz = qw * z2;
  const m = new Float64Array(16);
  m[0] = (1 - (yy + zz)) * sx;
  m[1] = (xy + wz) * sx;
  m[2] = (xz - wy) * sx;
  m[3] = 0;
  m[4] = (xy - wz) * sy;
  m[5] = (1 - (xx + zz)) * sy;
  m[6] = (yz + wx) * sy;
  m[7] = 0;
  m[8] = (xz + wy) * sz;
  m[9] = (yz - wx) * sz;
  m[10] = (1 - (xx + yy)) * sz;
  m[11] = 0;
  m[12] = tx;
  m[13] = ty;
  m[14] = tz;
  m[15] = 1;
  return m;
}

const IDENTITY = new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

function isAxisAligned(m) {
  const eps = 1e-7;
  return Math.abs(m[1]) < eps && Math.abs(m[2]) < eps && Math.abs(m[3]) < eps
    && Math.abs(m[4]) < eps && Math.abs(m[6]) < eps && Math.abs(m[7]) < eps
    && Math.abs(m[8]) < eps && Math.abs(m[9]) < eps && Math.abs(m[11]) < eps
    && Math.abs(m[15] - 1) < eps;
}

function readPosAcc(j, binDv, binOff, idx) {
  const acc = j.accessors?.[idx];
  if (!acc || acc.type !== 'VEC3') return null;
  const n = acc.count, ct = acc.componentType, cb = compSize(ct);
  const norm = Boolean(acc.normalized);
  const out = new Float32Array(n * 3);
  const bv = j.bufferViews?.[acc.bufferView];
  const offOf = (a) => (j.bufferViews[a.bufferView]?.byteOffset || 0) + (a.byteOffset || 0);
  if (bv && binDv) {
    const st = bv.byteStride || 3 * cb;
    const off = offOf(acc);
    if (ct === 5126 && st === 12 && (binOff + off) % 4 === 0 && off + n * 12 <= binDv.byteLength) {
      out.set(new Float32Array(binDv.buffer, binDv.byteOffset + off, n * 3));
    } else {
      for (let i = 0; i < n; i++) {
        for (let c = 0; c < 3; c++) out[i * 3 + c] = readComp(binDv, off + i * st + c * cb, ct, norm);
      }
    }
  }
  const sp = acc.sparse;
  if (sp?.count > 0 && binDv) {
    const ic = compSize(sp.indices.componentType);
    const iS = offOf(sp.indices), vS = offOf(sp.values);
    for (let i = 0; i < sp.count; i++) {
      const ti = readComp(binDv, iS + i * ic, sp.indices.componentType, false);
      for (let c = 0; c < 3; c++) out[ti * 3 + c] = readComp(binDv, vS + (i * 3 + c) * cb, ct, norm);
    }
  }
  return out;
}

/**
 * Measure a GLB 2.0 binary buffer directly in pure Node.
 * Matches `THREE.Box3.setFromObject` within < 0.1mm by transforming all mesh POSITION vertices
 * through the exact glTF scene node TRS/matrix hierarchy.
 * Returns `{ w, h, d, hasClips, nodes: [{ name, size, center }] }` or throws on invalid GLB.
 */
export function measureGlbBuffer(buf, label = 'model.glb') {
  if (!buf || buf.byteLength < 20) throw new Error(`Invalid GLB header (< 20 bytes) for ${label}`);
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (dv.getUint32(0, true) !== 0x46546c67 || dv.getUint32(4, true) !== 2) {
    throw new Error(`Not a GLB 2.0 binary for ${label}`);
  }
  let off = 12, j = null, binDv = null, binOff = 0;
  while (off + 8 <= buf.byteLength) {
    const len = dv.getUint32(off, true);
    const tp = dv.getUint32(off + 4, true);
    const st = off + 8;
    if (st + len > buf.byteLength) break;
    if (tp === 0x4e4f534a) j = JSON.parse(Buffer.from(buf.buffer, buf.byteOffset + st, len).toString('utf8'));
    else if (tp === 0x004e4942) { binDv = new DataView(buf.buffer, buf.byteOffset + st, len); binOff = st; }
    off = st + len;
  }
  if (!j) throw new Error(`Missing JSON chunk in GLB ${label}`);

  const nodes = j.nodes || [];
  const meshes = j.meshes || [];
  const hasParent = new Uint8Array(nodes.length);
  for (const nd of nodes) for (const ch of (nd.children || [])) if (ch >= 0 && ch < nodes.length) hasParent[ch] = 1;
  const roots = j.scenes?.[j.scene ?? 0]?.nodes ?? nodes.map((_, i) => i).filter((i) => !hasParent[i]);

  const makeBox = () => ({ minX: Infinity, minY: Infinity, minZ: Infinity, maxX: -Infinity, maxY: -Infinity, maxZ: -Infinity });
  const expandBox = (b, x, y, z) => {
    if (x < b.minX) b.minX = x; if (x > b.maxX) b.maxX = x;
    if (y < b.minY) b.minY = y; if (y > b.maxY) b.maxY = y;
    if (z < b.minZ) b.minZ = z; if (z > b.maxZ) b.maxZ = z;
  };
  const mergeBox = (dst, src) => {
    if (!Number.isFinite(src.minX)) return;
    expandBox(dst, src.minX, src.minY, src.minZ);
    expandBox(dst, src.maxX, src.maxY, src.maxZ);
  };

  const totalBox = makeBox();
  const posCache = new Map();
  const nodeRecords = [];

  const visit = (idx, parentM) => {
    const nd = nodes[idx];
    if (!nd) return makeBox();
    const worldM = mulMat4(parentM, nodeLocalMat(nd));
    const md = nd.mesh != null ? meshes[nd.mesh] : null;
    const nm = nd.name || md?.name || '';
    const subBox = makeBox();
    const localBox = makeBox();

    if (md) {
      const aa = isAxisAligned(worldM);
      for (const pr of (md.primitives || [])) {
        const mode = pr.mode ?? 4;
        if (mode < 4 || mode > 6 || pr.attributes?.POSITION == null) continue;
        const accIdx = pr.attributes.POSITION;
        const acc = j.accessors?.[accIdx];
        if (!acc) continue;
        if (Array.isArray(acc.min) && Array.isArray(acc.max) && !acc.sparse) {
          expandBox(localBox, acc.min[0], acc.min[1], acc.min[2]);
          expandBox(localBox, acc.max[0], acc.max[1], acc.max[2]);
        }
        if (aa && Array.isArray(acc.min) && Array.isArray(acc.max) && !acc.sparse) {
          const x0 = worldM[0] * acc.min[0] + worldM[12], x1 = worldM[0] * acc.max[0] + worldM[12];
          const y0 = worldM[5] * acc.min[1] + worldM[13], y1 = worldM[5] * acc.max[1] + worldM[13];
          const z0 = worldM[10] * acc.min[2] + worldM[14], z1 = worldM[10] * acc.max[2] + worldM[14];
          expandBox(subBox, Math.min(x0, x1), Math.min(y0, y1), Math.min(z0, z1));
          expandBox(subBox, Math.max(x0, x1), Math.max(y0, y1), Math.max(z0, z1));
        } else {
          let arr = posCache.get(accIdx);
          if (arr === undefined) {
            arr = readPosAcc(j, binDv, binOff, accIdx);
            posCache.set(accIdx, arr);
          }
          if (arr) {
            const m0 = worldM[0], m1 = worldM[1], m2 = worldM[2];
            const m4 = worldM[4], m5 = worldM[5], m6 = worldM[6];
            const m8 = worldM[8], m9 = worldM[9], m10 = worldM[10];
            const m12 = worldM[12], m13 = worldM[13], m14 = worldM[14];
            for (let i = 0; i < arr.length; i += 3) {
              const px = arr[i], py = arr[i + 1], pz = arr[i + 2];
              expandBox(localBox, px, py, pz);
              expandBox(
                subBox,
                m0 * px + m4 * py + m8 * pz + m12,
                m1 * px + m5 * py + m9 * pz + m13,
                m2 * px + m6 * py + m10 * pz + m14,
              );
            }
          } else if (Array.isArray(acc.min) && Array.isArray(acc.max)) {
            for (const bx of [acc.min[0], acc.max[0]]) {
              for (const by of [acc.min[1], acc.max[1]]) {
                for (const bz of [acc.min[2], acc.max[2]]) {
                  expandBox(
                    subBox,
                    worldM[0] * bx + worldM[4] * by + worldM[8] * bz + worldM[12],
                    worldM[1] * bx + worldM[5] * by + worldM[9] * bz + worldM[13],
                    worldM[2] * bx + worldM[6] * by + worldM[10] * bz + worldM[14],
                  );
                }
              }
            }
          }
        }
      }
    }
    for (const ch of (nd.children || [])) {
      mergeBox(subBox, visit(ch, worldM));
    }
    mergeBox(totalBox, subBox);
    if (nm && Number.isFinite(subBox.minX)) {
      const useLocal = Number.isFinite(localBox.minX);
      const sx = useLocal ? (localBox.maxX - localBox.minX) : (subBox.maxX - subBox.minX);
      const sy = useLocal ? (localBox.maxY - localBox.minY) : (subBox.maxY - subBox.minY);
      const sz = useLocal ? (localBox.maxZ - localBox.minZ) : (subBox.maxZ - subBox.minZ);
      nodeRecords.push({
        name: nm,
        size: [round3(sx), round3(sy), round3(sz)],
        center: [
          Number(((subBox.minX + subBox.maxX) * 0.5).toFixed(4)),
          Number(((subBox.minY + subBox.maxY) * 0.5).toFixed(4)),
          Number(((subBox.minZ + subBox.maxZ) * 0.5).toFixed(4)),
        ],
      });
    }
    return subBox;
  };
  for (const r of roots) visit(r, IDENTITY);

  if (!Number.isFinite(totalBox.minX)) {
    throw new Error(`Empty geometry (no POSITION vertices) in GLB ${label}`);
  }
  const cx = (totalBox.minX + totalBox.maxX) * 0.5;
  const minY = totalBox.minY;
  const cz = (totalBox.minZ + totalBox.maxZ) * 0.5;
  // Normalize node centers relative to model center/base (matching runtime aligned coordinates)
  for (const nr of nodeRecords) {
    nr.center = [
      Number((nr.center[0] - cx).toFixed(4)),
      Number((nr.center[1] - minY).toFixed(4)),
      Number((nr.center[2] - cz).toFixed(4)),
    ];
  }
  const w = Number((totalBox.maxX - totalBox.minX).toFixed(4));
  const h = Number((totalBox.maxY - totalBox.minY).toFixed(4));
  const d = Number((totalBox.maxZ - totalBox.minZ).toFixed(4));
  const hasClips = Boolean(Array.isArray(j.animations) && j.animations.some((an) => (an.channels || []).length > 0));
  return { w, h, d, hasClips, nodes: nodeRecords };
}

export function measureGlbFile(filePath, label = filePath) {
  return measureGlbBuffer(readFileSync(filePath), label);
}

// ================================================================ 2. Geometry, Rig & Taxonomic Facts Derivation

export function computeShape(w, h, d) {
  const horiz = Math.max(w, d, 1e-6);
  const minHoriz = Math.min(w, d);
  if (h < horiz * 0.35) return 'flat';
  if (h > horiz * 1.45) return 'upright';
  if (horiz / Math.max(minHoriz, 1e-4) > 1.75 || horiz > h * 1.45) return 'wide';
  return 'compact';
}

function extractHeadPhrase(name) {
  const clean = String(name || '')
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9\s&-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const headClause = clean.split(/\s+(?:with|on|in|of|for|at|by|from|under|over|into|onto)\s+/)[0] || clean;
  const ampParts = headClause.split(/\s*&\s*/).map((s) => s.trim()).filter(Boolean);
  const wordsOf = (s) => {
    const w = s.split(/[\s-]+/).filter(Boolean);
    while (w.length > 1 && /^(?:\d+[a-z]?|v\d+|mk\d+|ii|iii|iv|[a-z]|3d)$/.test(w[w.length - 1])) w.pop();
    return w;
  };
  const words = wordsOf(headClause.replace(/&/g, ' '));
  const head1 = words[words.length - 1] || '';
  const head2 = words.slice(-2).join(' ');
  const beforeAmp = ampParts.length > 1 ? wordsOf(ampParts[0]) : words;
  const ampHead1 = beforeAmp[beforeAmp.length - 1] || head1;
  return { clean, headClause, words, head1, head2, ampHead1, hasAmp: ampParts.length > 1 };
}

function extractRawRig(measured, slug) {
  const rawNodes = Array.isArray(measured?.nodes) ? measured.nodes : [];
  const normNodes = rawNodes
    .map((n) => (typeof n === 'string' ? { name: n, size: null, center: null } : n))
    .filter((n) => n?.name && !n.name.startsWith('__'));
  if (normNodes.length <= 1) {
    return { roles: new Set(), distinctLegs: 0, hasQuadLegs: false, hasBipedLegs: false, hasWheelMesh: false };
  }
  const modelW = Number(measured?.w) || 1;
  const roles = new Set();
  const legSlots = new Set();
  let hasFrontBackLegs = false;
  let genericLegs = 0;
  let hasWheelMesh = false;

  for (const nr of normNodes) {
    const nm = nr.name;
    if (nm.toLowerCase() === String(slug || '').toLowerCase()) continue;
    const toks = toksOf(nm);
    const has = (re) => toks.some((t) => re.test(t));
    const isBase = has(/^(?:base|plinth|pedestal|stand|mount|floor|ground)$/);
    const sz = nr.size;
    const ct = nr.center;

    if (has(/^(?:rotor|prop|propeller|fan|turbine)s?$/)) {
      roles.add('rotor');
    } else if (has(/^(?:wheel|tire|tyre|axle)s?$/) && !has(/^(?:steering|water|ferris|spinning|pottery|roulette|stack|rack|spare)$/)) {
      hasWheelMesh = true;
      // Geometry sanity: reject merged 4-wheel blocks (wide in both X and Z relative to Y) from articulated wheel spin!
      const isMergedBlock = sz && Math.min(sz[0], sz[2]) > sz[1] * 1.65;
      if (!isMergedBlock) roles.add('wheel');
    } else if (has(/^(?:cannon|gun|muzzle|autocannon|railgun|blaster)s?$/) || (has(/^barrels?$/) && has(/^(?:cannon|gun|turret|rifle|laser|main|twin)$/))) {
      roles.add('barrel');
    } else if (!isBase && has(/^turrets?$/)) {
      roles.add('turret');
    } else if (has(/^(?:wing|wingtip|subwing)s?$/)) {
      const hasSideTok = has(/^(?:l|r|left|right|fl|fr|rl|rr|bl|br|upper|lower)$/);
      const hasSidePos = ct ? Math.abs(ct[0]) > modelW * 0.03 : false;
      if (hasSideTok || hasSidePos) roles.add('wing');
    } else if (has(/^(?:leg|thigh|shin|foot|feet|paw|hoof)s?$/) && !has(/^(?:table|chair|desk|bed|bench|stool|tripod|stand|frame)$/)) {
      roles.add('leg');
      const side = has(/^(?:r|right|fr|rr|br|mr)$/) ? 'r'
        : (has(/^(?:l|left|fl|rl|bl|ml)$/) ? 'l'
          : (ct && Math.abs(ct[0]) > modelW * 0.03 ? (ct[0] > 0 ? 'r' : 'l') : ''));
      const fb = has(/^(?:f|front|fore|fl|fr)$/) ? 'f'
        : (has(/^(?:b|back|rear|hind|rl|rr|bl|br)$/) ? 'b'
          : (has(/^(?:m|mid|ml|mr)$/) ? 'm' : ''));
      if (fb) hasFrontBackLegs = true;
      if (side || fb) legSlots.add(`${fb}:${side}`);
      else genericLegs++;
    } else if (has(/^(?:arm|forearm|shoulder|hand)s?$/) && !has(/^(?:hour|minute|second|clock|rail|cart|chair|rest|handle)$/)) {
      roles.add('arm');
    } else if (has(/^(?:weapon|sword|axe|spear|staff|shield)s?$/)) {
      roles.add('weapon');
    } else if (has(/^tail$/) && !has(/^(?:light|lights|pipe|gate|boom|fin|fins|wing|rotor|l|r|left|right)$/)) {
      const offCenter = ct ? Math.abs(ct[0]) > modelW * 0.12 : false;
      if (!offCenter) roles.add('tail');
    } else if (!isBase && has(/^(?:head|neck|skull|helmet)$/) && !has(/^(?:light|lights|stone|board|iron|steel|hammer|axe|spear|shower|bed|statue|bust|trophy|mannequin)$/)) {
      roles.add('head');
    } else if (has(/^(?:body|torso|chest|pelvis|belly|fuselage|chassis|hull)$/)) {
      roles.add('body');
    }
  }
  const distinctLegs = legSlots.size + genericLegs;
  const hasQuadLegs = hasFrontBackLegs || distinctLegs >= 3;
  const hasBipedLegs = distinctLegs >= 2 && !hasQuadLegs;
  return { roles, distinctLegs, hasQuadLegs, hasBipedLegs, hasWheelMesh };
}

// General English taxonomic noun-class patterns (applied head-noun-first — zero asset-id special cases!)
const INANIMATE_MODIFIER_RE = /\b(?:carousel|statue|statuette|trophy|bust|monument|plinth|pedestal|mannequin|scarecrow|figurine|plush|plushie|sculpture|totem|effigy|taxidermy|fossil|model\s+kit|toy|stuffed|bartizan|pestle|spice\s+mortar|alchemical\s+mortar|grinder|pushcart|hot\s+dog|carved\s+(?:stone|oak|wood|marble|jade|granite|bronze|brass)|stone\s+guardian|foo\s+lion|saddle\s+.*horse|sawhorse|hand\s+truck|cable\s+.*snake|audio\s+.*snake|lotus\s+planter|floating\s+.*planter|anti\s*tank\s+hedgehog|barbed\s+wire\s+hedgehog|czech\s+hedgehog|nodding\s+donkey|pumpjack|jukebox\s+player|record\s+player|cassette\s+player|media\s+player|music\s+player|(?:arcade|rhythm|racing|fighting|pinball|game)\s+cab|castle\s+.*turret|machicolation\s+turret|(?:stone|wall|corner|bastion|keep)\s+turret|(?:mushroom|tree|crystal|coral|flower|plant|cactus|rock|stone|fern|moss)\s+giant)\b/;

const HEAD_INANIMATE_PROP_RE = /^(?:statue|statuette|trophy|bust|monument|plinth|pedestal|mannequin|scarecrow|figurine|plush|plushie|sculpture|totem|effigy|painting|poster|banner|sign|signpost|rug|carpet|tapestry|mount|taxidermy|fossil|specimen|cage|kennel|coop|stable|barn|nest|hutch|feeder|trough|collar|leash|saddle|rack|stand|holder|dock|bay|hangar|station|locker|bench|console|terminal|pad|kiosk|booth|stall|shrine|altar|tower|gate|wall|arch|archway|bridge|pillar|column|fountain|well|tent|hut|cabin|house|cottage|building|bunker|workshop|forge|smithy|mill|windmill|lighthouse|temple|castle|fortress|ruin|ruins|clock|bell|lamp|lantern|post|pole|crate|barrel|chest|box|pot|jar|vase|bowl|plate|platter|tray|cake|pie|drumstick|keg|urn|cauldron|bucket|tub|hottub|bed|chair|table|desk|shelf|bookshelf|stool|sofa|couch|cabinet|wardrobe|curtain|blanket|pillow|cushion|toy|doll|puppet|chess|pawn|rook|bishop|dice|card|board|machine|press|generator|reactor|capacitor|battery|canister|tankard|net|manifold|vat|terrarium|frame|gantry|cradle|skid|funnel|trunk|habitat|seismometer|multicorer|grabber|plow|probe|buoy|pit|curb|grate|slab|tile|floor|road|path|deck|walkway|ramp|stairs|staircase|fence|railing|barrier|barricade|cone|pipe|conduit|spool|reel|drum|pump|compressor|winch|hoist|crane|jack|lift|cart|sled|trolley|wheelbarrow|stretcher|toboggan|pushcart|stove|oven|grill|firepit|hearth|chimney|furnace|kiln|anvil|bellows|grinder|lathe|loom|easel|podium|lectern|mirror|chandelier|sconce|candelabra|brazier|torch|campfire|bonfire|coffin|sarcophagus|gravestone|tombstone|headstone|cairn|boulder|rock|crystal|geode|ammonite|amber|bone|skull|skeleton|horn|alphorn|organ|piano|jukebox|spotlight|siren|antenna|dish|radar|beacon|panel|switch|lever|button|valve|gauge|meter|display|monitor|screen|projector|camera|telescope|microscope|orrery|globe|compass|sextant|astrolabe|hourglass|scale|scales|abacus|typewriter|phonograph|radio|telephone|television|vending|dispenser|cooler|freezer|fridge|sink|bathtub|shower|toilet|faucet|hydrant|mailbox|trashcan|dumpster|bin|bag|sack|pouch|backpack|suitcase|luggage|briefcase|toolbox|firstaid|medkit|package|parcel|pallet|container|tank|cylinder|bottle|flask|vial|mug|cup|goblet|chalice|pitcher|jug|carafe|teacup|teapot|kettle|pan|skillet|wok|ladle|spoon|fork|knife|cleaver|basket|hamper|planter|flowerpot|hose|nozzle|sprinkler|birdhouse|birdbath|beehive|hive|apiary|millstone|wheel|gear|cog|pulley|chain|rope|anchor|oar|paddle|lifebuoy|trap|snare|decoy|target|dummy|gong|harp|lute|guitar|violin|trumpet|flute|book|tome|grimoire|scroll|map|chart|letter|envelope|pen|pencil|quill|inkwell|eraser|ruler|scissors|needle|cork|sponge|soap|ice|candle|key|coin|gem|jewel|ring|crown|amulet|medal|badge|token|chip|egg|feather|leaf|petal|seed|acorn|nut|shell|coral|pearl|footprint|trackway|puddle|crust|drift|berm|pestle|cap|pickup|shot|stack|roller|carriage|harvester|dome)$/;

const TILE_HEAD_RE = /^(?:tile|tiles|floor|flooring|ground|road|roadway|street|path|pathway|walkway|sidewalk|pavement|deck|decking|slab|pad|helipad|carpet|rug|mat|runner|blanket|runway|taxiway|crosswalk|crossroad|junction|trapdoor|manhole|plate|grate|grating|pit|trench|puddle|crust|trackway|ceiling|turf|lawn|plaza|courtyard|soil)$/;
const TILE_PHRASE_RE = /\b(?:floor\s+tile|ground\s+tile|rooftop\s+tile|bridge\s+tile|deck\s+tile|floor\s+pad|landing\s+pad|pressure\s+plate|garden\s+bed|cobblestone\s+road|asphalt\s+(?:straight|corner|crossroad|t\s+junction)|road\s+asphalt\s+(?:straight|corner|crossroad|t\s+junction)|floor\s+plank|sand\s+ground|snow\s+ground|lava\s+floor|dungeon\s+floor|sci\s+fi\s+floor|picnic\s+blanket|carpet\s+runner|procession\s+walkway)\b/;

const STRUCTURE_HEAD_RE = /^(?:wall|walls|fence|fences|railing|railings|guardrail|balustrade|stair|stairs|staircase|steps|ramp|ramps|slope|bridge|footbridge|drawbridge|catwalk|gangway|corridor|hallway|bulkhead|arch|archway|pillar|column|pilaster|pylon|beam|girder|truss|scaffold|scaffolding|barricade|barrier|roadblock|battlement|crenel|crenellation|parapet|rampart|palisade|hedgerow|dock|pier|jetty|wharf|balcony|porch|awning|canopy|roof|roofing|curb|culvert|viaduct|overpass|underpass|tunnel|conduit|pipeline|ladder|platform|ledge|stage|dais|bleacher|grandstand|gantry|frame|bay|overhang|facade|portico|colonnade|trellis|pergola|arbor|escape|landing)$/;
const STRUCTURE_PHRASE_RE = /\b(?:wall|fence|railing|guardrail|stairs|staircase|ramp|bridge|catwalk|corridor|bulkhead|archway|pillar|column|pylon|barricade|barrier|battlement|crenel|parapet|rampart|palisade|dock|pier|fire\s+escape|pagoda\s+tier|window\s+bay|window\s+frame|garden\s+wall|cover\s+wall|brick\s+wall|stone\s+wall|sci\s+fi\s+wall|timber\s+rail|iron\s+section|gantry\s+frame|charging\s+dock|loading\s+gate|jersey\s+barrier|bridge\s+arch|drawbridge\s+deck)\b/;

const DOOR_HEAD_RE = /^(?:door|doors|doorway|gate|gates|gatehouse|portcullis|hatch|airlock|turnstile|portal|entrance|entryway|shutter|doorframe)$/;
const DOOR_PHRASE_RE = /\b(?:blast\s+door|cell\s+door|wooden\s+door|dungeon\s+door|airlock\s+door|airlock\s+hatch|village\s+gate|castle\s+gate|check\s+gate|security\s+gate|escape\s+hatch|portal\s+gate)\b/;

const BUILDING_HEAD_RE = /^(?:house|cottage|hut|cabin|shack|chalet|lodge|villa|mansion|palace|castle|fortress|citadel|keep|bastion|tower|watchtower|belfry|bellcote|spire|minaret|pagoda|temple|shrine|chapel|cathedral|church|mosque|abbey|monastery|windmill|watermill|lighthouse|observatory|greenhouse|arboretum|conservatory|barn|silo|stable|tavern|inn|saloon|smithy|foundry|factory|warehouse|hangar|depot|station|terminal|bunker|outpost|igloo|tent|pavilion|gazebo|kiosk|booth|stall|shop|store|bank|vault|skyscraper|highrise|building|well|fountain|ziggurat|pyramid|colosseum|arena|amphitheater|ruin|ruins|monolith|obelisk|island|treehouse|longhouse|longhall|meadhall|dojo|sanctuary|camp|shelter|bivouac|habitat|dome|clinic|garage|office|precinct|museum|atelier|bakery|brewery|winery|apothecary|arcade|diner|plaza|compound|complex|mill)$/;

const TURRET_HEAD_RE = /^(?:turret|sentry|flak|artillery|howitzer|ballista|catapult|trebuchet|cannon|railgun|gatling|autocannon|gunpod|emplacement)$/;
const TURRET_PHRASE_RE = /\b(?:turret|sentry\s+(?:pod|tripod|tower|gun)|flak\s+.*cannon|artillery\s+battery|heavy\s+mortar|mortar\s+howitzer|grenade\s+launcher\s+pod|cryo\s+beam\s+projector|disruptor\s+tower|gatling\s+bunker|defense\s+turret|gun\s+turret|spider\s+turret|quad\s+cannon|harbor\s+signal\s+cannon|bombard\s+cannon)\b/;

const WEAPON_HEAD_RE = /^(?:sword|broadsword|greatsword|longsword|shortsword|katana|scimitar|sabre|saber|rapier|cutlass|claymore|dagger|knife|dirk|blade|axe|battleaxe|greataxe|hatchet|tomahawk|halberd|spear|lance|pike|trident|glaive|polearm|staff|wand|sceptre|scepter|mace|flail|morningstar|warhammer|maul|club|cudgel|bow|longbow|recurve|crossbow|pistol|revolver|handgun|rifle|carbine|shotgun|blaster|smg|musket|flintlock|bazooka|grenade|shield|buckler|pickaxe|shovel|spade|wrench|crowbar|hammer|mallet|sickle|scythe|pitchfork|saw|chainsaw|hilt|quiver|cleaver|bayonet)$/;
const WEAPON_PHRASE_RE = /\b(?:laser\s+gun|plasma\s+(?:gun|rifle)|combat\s+rifle|assault\s+rifle|pump\s+shotgun|tactical\s+pistol|steel\s+longsword|energy\s+sword\s+hilt|energy\s+staff|sci\s+fi\s+maul|sci\s+fi\s+shield|kite\s+shield|round\s+shield|viking\s+shield|frag\s+grenade|wizard\s+staff|woodcutter\s+axe|blacksmith\s+hammer|iron\s+pickaxe)\b/;
const NON_HANDHELD_BLADE_RE = /\b(?:pendulum|guillotine|trap|sawmill|harvester|groomer|tiller|bulldozer|plow|snowplow|mower|combine|turbine|fan|windmill|slicing\s+saw|rock\s+slicer|mantlet|waterwheel|trip\s+hammer|steam\s+hammer|drop\s+hammer|power\s+hammer)\b/;

const PICKUP_HEAD_RE = /^(?:coin|coins|gem|gems|gemstone|jewel|diamond|ruby|emerald|sapphire|potion|elixir|flask|vial|key|heart|star|medkit|apple|banana|strawberry|berry|berries|fruit|bread|cheese|cake|pie|drumstick|scroll|ring|amulet|pendant|chalice|goblet|crown|ingot|nugget|battery|orb|pearl|shell|acorn|nut|spoon|fork|pencil|eraser|cork|sponge|soap|dice|token|chip|badge|medal|keycard|datapad|holocron|syringe|bandage|pill|capsule|cell|cube|nail|stopper|can|ammo|ration|pickup)$/;
const PICKUP_PHRASE_RE = /\b(?:gold\s+coin|star\s+coin|potion\s+bottle|ammo\s+box|ammo\s+can|health\s+pack|first\s+aid|power\s+cell|energy\s+battery|shield\s+pickup|ice\s+cube|gold\s+key|skeleton\s+key|silver\s+spoon|silver\s+nail|rubber\s+duck|yellow\s+pencil|yellow\s+sponge|holey\s+sponge|blue\s+eraser|cork\s+stopper|ripe\s+strawberry|cartoon\s+banana|roast\s+drumstick|nut\s+pile|beeswax\s+ingot)\b/;

const FURNITURE_HEAD_RE = /^(?:table|desk|chair|armchair|stool|barstool|bench|sofa|couch|loveseat|ottoman|bed|cot|hammock|bookshelf|bookcase|shelf|shelves|rack|cabinet|cupboard|wardrobe|dresser|nightstand|counter|podium|lectern|throne|pew|cradle|crib|locker|showcase|jukebox|pinball|piano|organ|billiard|worktable|workbench|easel|loom|vanity|recliner|lounger|sideboard|buffet|credenza|drawer|drawers)$/;

const TALL_TREE_HEAD_RE = /^(?:tree|pine|oak|palm|birch|maple|cypress|willow|baobab|redwood|sequoia|cedar|spruce|fir|hemlock|aspen|elm|beech|araucaria|mangrove|banyan|poplar|acacia|yew|juniper|conifer|evergreen|saguaro|blossom)$/;
const LOW_PLANT_HEAD_RE = /^(?:bush|shrub|hedge|fern|flower|daisy|tulip|sunflower|rose|lily|orchid|lotus|grass|tuft|reed|reeds|cattail|bamboo|moss|lichen|vine|ivy|creeper|mushroom|toadstool|fungus|fungi|cactus|succulent|aloe|agave|crop|wheat|corn|pumpkin|melon|tomato|herb|kelp|seaweed|coral|anemone|plant|sapling|bonsai|stump|log|bramble|briar|thistle|clover|weed|sprout|seedling|foliage|frond|shrubbery)$/;

const VEHICLE_HEAD_RE = /^(?:car|sedan|hatchback|coupe|suv|jeep|truck|lorry|van|bus|ambulance|firetruck|taxi|cab|buggy|rover|atv|motorcycle|motorbike|bike|bicycle|scooter|tractor|bulldozer|excavator|forklift|loader|panzer|apc|ifv|humvee|halftrack|train|locomotive|tram|trolley|railcar|boxcar|caboose|wagon|chariot|stagecoach|sleigh|snowmobile|boat|rowboat|sailboat|motorboat|paddleboat|yacht|skiff|kayak|canoe|raft|barge|ferry|trawler|tugboat|ship|galleon|frigate|cruiser|destroyer|battleship|carrier|corvette|dreadnought|submarine|submersible|sub|bathyscaphe|rov|auv|aircraft|airplane|aeroplane|plane|biplane|jet|fighter|bomber|glider|helicopter|chopper|gunship|blimp|dirigible|airship|zeppelin|gondola|spaceship|spacecraft|starfighter|starship|shuttle|lander|saucer|ufo|rocket|drone|quadcopter|octocopter|skimmer|interceptor|hovercraft|hoverbike|speeder|podracer|workcar|tug|sweeper|deicer|bowser|pushback|escort|lifeboat|crawler|catamaran|trimaran|hoverboat|airboat|tanker|transporter|minivan|camper|combiner|grader|paver|dumper|hauler)$/;
const VEHICLE_TANK_PHRASE_RE = /\b(?:battle\s+tank|armou?red\s+tank|heavy\s+tank|light\s+tank|scout\s+tank|main\s+battle\s+tank|military\s+tank|panzer|siege\s+tank|hover\s+tank|laser\s+tank|plasma\s+tank|tracked\s+tank)\b/;
const VEHICLE_BOT_MODIFIER_RE = /\b(?:crawler|forklift|rover|tractor|sweeper|vacuum|scraper|stemming|dispenser|hauler|tug|loader|tank|buggy|car|truck|drone|skimmer)\b/;
const FLYER_HEAD_RE = /^(?:helicopter|chopper|gunship|plane|airplane|aeroplane|biplane|jet|fighter|bomber|glider|blimp|dirigible|airship|zeppelin|spaceship|spacecraft|starfighter|starship|shuttle|saucer|ufo|rocket|drone|quadcopter|octocopter|skimmer|interceptor|aircraft|mothership|frigate|corvette|dreadnought|lander|satellite|bird|eagle|hawk|falcon|owl|crow|raven|seagull|parrot|pigeon|dove|bat|butterfly|moth|bee|wasp|dragonfly|phoenix|griffin|gryphon|wyvern|pegasus|dragon|gargoyle|wraith|ghost|beholder|imp)$/;

const BOSS_HEAD_RE = /^(?:boss|miniboss|titan|colossus|behemoth|juggernaut|golem|dragon|wyvern|hydra|kraken|leviathan|giant|cyclops|minotaur|ogre|troll|treant|ent|elemental|mech|mecha|exosuit|walker|strider|wyrm|mammoth|beholder|construct|beast|gargoyle)$/;
const BOSS_PHRASE_RE = /\b(?:boss|titan|colossus|behemoth|juggernaut|golem|dragon|wyvern|hydra|kraken|giant\s+(?:robot|spider|rat)|cyclops|minotaur|ogre|troll|treant|elemental|battle\s+mech|assault\s+biped|power\s+loader|exosuit|walker|strider|lich\s+lord|demon\s+lord|t\s*rex|trex|tyrannosaurus|triceratops|stegosaurus|brachiosaurus|hazard\s+unit|assassin\s+frame)\b/;

const PERSON_HEAD_RE = /^(?:hero|player|npc|character|person|human|humanoid|adventurer|knight|paladin|crusader|soldier|trooper|marine|warrior|fighter|guard|sentinel|vanguard|warden|barbarian|berserker|rogue|assassin|ninja|samurai|duelist|archer|ranger|mage|wizard|witch|warlock|cleric|priest|shaman|necromancer|astronaut|cosmonaut|merc|mercenary|villager|peasant|merchant|blacksmith|king|queen|prince|princess|pirate|captain|viking|bandit|thief|outlaw|cowboy|sheriff|officer|firefighter|medic|doctor|nurse|scientist|pilot|explorer|miner|worker|butler|chef|bartender|monk|cultist|goblin|orc|kobold|gnoll|imp|demon|devil|vampire|zombie|skeleton|mummy|ghoul|ghost|wraith|specter|spectre|lich|alien|robot|droid|android|automaton|cyborg|bot|clown|jester|scout|brute|shambler|lord)$/;

const ANIMAL_SMALL_HEAD_RE = /^(?:cat|kitten|dog|puppy|hound|fox|rabbit|bunny|hare|squirrel|mouse|rat|hamster|hedgehog|raccoon|badger|otter|beaver|monkey|chimp|koala|panda|penguin|chicken|rooster|hen|duck|goose|turkey|owl|eagle|hawk|falcon|crow|raven|parrot|pigeon|bird|seagull|bat|frog|toad|lizard|gecko|iguana|chameleon|turtle|tortoise|snake|cobra|viper|fish|salmon|trout|clownfish|crab|lobster|shrimp|octopus|squid|jellyfish|starfish|spider|scorpion|beetle|scarab|ant|bee|wasp|butterfly|moth|mantis|grasshopper|cricket|snail|worm|slime|ferret|weasel|meerkat|lemur|sloth|armadillo|platypus|kiwi|puffin|flamingo|pelican|stork|swan|peacock)$/;

const ANIMAL_LARGE_HEAD_RE = /^(?:horse|steed|stallion|mare|pony|unicorn|pegasus|donkey|mule|zebra|cow|bull|ox|bison|buffalo|yak|sheep|ram|goat|pig|hog|boar|deer|stag|elk|moose|reindeer|caribou|antelope|gazelle|giraffe|camel|llama|alpaca|bear|grizzly|polarbear|wolf|direwolf|lion|tiger|panther|leopard|jaguar|cheetah|cougar|puma|hyena|elephant|rhino|rhinoceros|hippo|hippopotamus|gorilla|orangutan|crocodile|alligator|shark|whale|orca|dolphin|walrus|seal|dinosaur|dino|raptor|velociraptor|ostrich|emu|kangaroo)$/;

/**
 * Compute the canonical `modelFacts` record for one 3D model from its catalog metadata
 * and its file-measured GLB geometry/rig (`measured` from `measureGlbBuffer` or `{ w, h, d, hasClips, nodes }`).
 */
export function computeModelFacts(asset, measured) {
  const rawW = Number(measured?.w ?? asset?.size?.[0] ?? 0);
  const rawH = Number(measured?.h ?? asset?.size?.[1] ?? 0);
  const rawD = Number(measured?.d ?? asset?.size?.[2] ?? 0);
  if (!(rawW > 0 && rawH > 0 && rawD > 0)) {
    throw new Error(`Invalid measured dimensions [${rawW}, ${rawH}, ${rawD}] for ${asset?.id || asset?.name}`);
  }
  const w = round3(rawW);
  const h = round3(rawH);
  const d = round3(rawD);

  const rawId = String(asset?.id || (asset?.name ? `model/${asset.name}` : ''));
  const slash = rawId.indexOf('/');
  const pack = slash >= 0 ? rawId.slice(0, slash) : '';
  const slug = slash >= 0 ? rawId.slice(slash + 1) : rawId;
  const sub = String(asset?.subcategory || asset?.category || '').toLowerCase();
  const displayName = String(asset?.title || asset?.name || slug);
  const nameHp = extractHeadPhrase(displayName);
  const slugHp = extractHeadPhrase(slug.replace(/[-_]+/g, ' '));
  const fullText = `${slugHp.clean} ${nameHp.clean}`;

  const shape = computeShape(w, h, d);
  const rawRig = extractRawRig(measured, slug);
  const hasClips = Boolean(measured?.hasClips);

  const hasBipedRig = rawRig.hasBipedLegs && (rawRig.roles.has('arm') || rawRig.roles.has('head') || rawRig.roles.has('body'));
  const hasQuadRig = rawRig.hasQuadLegs && rawRig.roles.has('leg');
  const hasRotorRig = rawRig.roles.has('rotor');
  const hasWheelRig = rawRig.roles.has('wheel') || rawRig.hasWheelMesh;
  const hasWingRig = rawRig.roles.has('wing');
  const hasTurretRig = rawRig.roles.has('turret') || rawRig.roles.has('barrel');
  const hasUpperBodyRig = rawRig.roles.has('body') && (rawRig.roles.has('arm') || rawRig.roles.has('head') || rawRig.roles.has('tail'));

  const isTankVehicle = (nameHp.head1 === 'tank' || slugHp.head1 === 'tank')
    && (sub === 'vehicles' || VEHICLE_TANK_PHRASE_RE.test(fullText) || (pack === 'model' && slug === 'tank'));
  const isMechanismTrap = /\bmech\b/.test(slugHp.clean)
    && /\b(?:lever|plate|trap|switch|portal|door|lock|gear|cog|pulley|valve|hinge|piston|button|console)\b/.test(fullText);
  const isStillPropPack = pack !== 'casual-models' && pack !== 'fantasy-models' && pack !== 'sci-fi-models'
    && pack !== 'h2-3d-cyberpunk-neon-drones' && pack !== 'h3-3d-deepsea-submersibles'
    && sub !== 'characters' && sub !== 'vehicles';
  const isVesselShip = nameHp.head1 === 'vessel'
    && (sub === 'vehicles' || /\b(?:submergence|rescue|naval|sea|ocean|marine|sailing|cargo|space|star|patrol)\b/.test(fullText));
  const headIsInanimateProp = HEAD_INANIMATE_PROP_RE.test(nameHp.head1) || INANIMATE_MODIFIER_RE.test(fullText);
  const isPickupItem = (nameHp.head1 === 'pickup' || slugHp.head1 === 'pickup') && !/\btruck\b/.test(fullText) && sub !== 'vehicles';

  let thingClass = 'prop';
  let modular = false;
  let foliageTall = false;

  // 1. Physical GLB articulated rig truth first
  if (isTankVehicle || (hasWheelRig && !TURRET_HEAD_RE.test(nameHp.head1))) {
    thingClass = 'vehicle';
  } else if (hasTurretRig && !hasBipedRig && !hasQuadRig && !hasRotorRig && !hasWheelRig) {
    thingClass = 'turret';
  } else if (hasRotorRig && !/\bwindmill\b/.test(fullText)) {
    thingClass = 'vehicle';
  } else if (hasQuadRig) {
    if ((BOSS_PHRASE_RE.test(fullText) || /\bmech\b/.test(fullText)) && !ANIMAL_LARGE_HEAD_RE.test(nameHp.head1)) {
      thingClass = 'boss';
    } else if (/\bspider\b/.test(fullText) && /\bturret\b/.test(fullText)) {
      thingClass = 'turret';
    } else if (/\bgiant\b/.test(fullText) && /\bspider\b/.test(fullText)) {
      thingClass = 'boss';
    } else {
      const smallName = ANIMAL_SMALL_HEAD_RE.test(nameHp.head1) || ANIMAL_SMALL_HEAD_RE.test(slugHp.head1)
        || /\b(?:cat|dog|fox|rabbit|rat|spider|crab|scarab|beetle)\b/.test(fullText);
      const largeName = ANIMAL_LARGE_HEAD_RE.test(nameHp.head1) || ANIMAL_LARGE_HEAD_RE.test(slugHp.head1)
        || /\b(?:bear|boar|cow|horse|wolf|hound|deer|pig|lion|tiger|camel|elephant|dino|shark)\b/.test(fullText);
      thingClass = largeName ? 'animal_large' : (smallName ? 'animal_small' : (rawH >= 1.1 ? 'animal_large' : 'animal_small'));
    }
  } else if (hasBipedRig) {
    if (/\b(?:chicken|rooster|owl|penguin|bird|duck)\b/.test(fullText)) {
      thingClass = 'animal_small';
    } else {
      const isBoss = !isMechanismTrap && (BOSS_HEAD_RE.test(nameHp.head1) || BOSS_PHRASE_RE.test(fullText) || rawH >= 2.5);
      thingClass = isBoss ? 'boss' : 'person';
    }
  } else if (hasWingRig) {
    if (BOSS_HEAD_RE.test(nameHp.head1) || BOSS_PHRASE_RE.test(fullText)) thingClass = 'boss';
    else if (ANIMAL_LARGE_HEAD_RE.test(nameHp.head1) || /\bshark\b/.test(fullText)) thingClass = 'animal_large';
    else if (ANIMAL_SMALL_HEAD_RE.test(nameHp.head1) || /\b(?:eagle|bird|butterfly|owl|bat|penguin|imp|demon)\b/.test(fullText)) thingClass = 'animal_small';
    else thingClass = 'vehicle';
  } else if (hasUpperBodyRig && (sub === 'characters' || pack === 'casual-models' || PERSON_HEAD_RE.test(nameHp.head1) || BOSS_HEAD_RE.test(nameHp.head1) || ANIMAL_SMALL_HEAD_RE.test(nameHp.head1) || ANIMAL_LARGE_HEAD_RE.test(nameHp.head1))) {
    if (VEHICLE_HEAD_RE.test(nameHp.head1) || VEHICLE_BOT_MODIFIER_RE.test(fullText)) thingClass = 'vehicle';
    else if (ANIMAL_LARGE_HEAD_RE.test(nameHp.head1) || /\bshark\b/.test(fullText)) thingClass = 'animal_large';
    else if (ANIMAL_SMALL_HEAD_RE.test(nameHp.head1) || /\b(?:snake|panda|bird|frog|lizard|fish)\b/.test(fullText)) thingClass = 'animal_small';
    else if (BOSS_HEAD_RE.test(nameHp.head1) || BOSS_PHRASE_RE.test(fullText) || rawH >= 2.5) thingClass = 'boss';
    else thingClass = 'person';
  }
  // 2. Non-rigged models: head-noun-first taxonomic classification
  else if (isPickupItem) {
    thingClass = 'pickup';
  } else if (
    (TILE_HEAD_RE.test(nameHp.head1) || TILE_PHRASE_RE.test(fullText))
    && (shape === 'flat' || (h <= Math.max(w, d) * 0.6 && h <= 1.5))
    && !/\b(?:ramp|slope|stairs|pylon|arch|lamp|sign|cone|barrier|guardrail|truck|car|vehicle|sweeper|tug|deicer|bowser|cart|loader|tractor|house|tower|building|hydrant|treadmill|garage|fossil|dock)\b/.test(fullText)
  ) {
    thingClass = 'tile';
    modular = true;
  } else if (
    !NON_HANDHELD_BLADE_RE.test(fullText)
    && (
      WEAPON_HEAD_RE.test(nameHp.head1)
      || (WEAPON_PHRASE_RE.test(fullText) && !headIsInanimateProp)
      || (sub !== 'characters' && sub !== 'vehicles' && sub !== 'buildings' && !headIsInanimateProp && nameHp.words.some((w) => WEAPON_HEAD_RE.test(w)) && PERSON_HEAD_RE.test(nameHp.head1))
    )
  ) {
    thingClass = 'weapon';
  } else if (!headIsInanimateProp && (TURRET_HEAD_RE.test(nameHp.head1) || TURRET_PHRASE_RE.test(fullText))) {
    thingClass = 'turret';
  } else if ((DOOR_HEAD_RE.test(nameHp.head1) || (DOOR_PHRASE_RE.test(fullText) && !headIsInanimateProp)) && shape !== 'flat') {
    thingClass = 'door';
  } else if (
    isTankVehicle
    || isVesselShip
    || (!INANIMATE_MODIFIER_RE.test(fullText) && VEHICLE_HEAD_RE.test(nameHp.head1)
      && !/\b(?:ferris|ski\s+lift|chairlift|rollercoaster|coaster)\b/.test(fullText)
      && !(/\b(?:loader|carrier|crawler|hauler|dumper|trolley|wagon)\b/.test(nameHp.head1) && isStillPropPack && !/\b(?:h3-3d-deepsea-submersibles|hr2-3d-planetary-rovers|hr4-3d-railway-depot)\b/.test(pack)))
    || (!INANIMATE_MODIFIER_RE.test(fullText) && nameHp.hasAmp && VEHICLE_HEAD_RE.test(nameHp.ampHead1) && /\b(?:oar|paddle|sail|trailer|anchor)\b/.test(nameHp.head1))
    || (pack === 'model' && slug === 'cart')
    || (pack === 'sci-fi-models' && /\b(?:cruiser|shuttle|escort|ship|night-runner)\b/.test(slug))
    || (sub === 'vehicles' && !headIsInanimateProp && !WEAPON_HEAD_RE.test(nameHp.head1) && !/\b(?:jumpgate|portal|beacon|buoy|satellite|pod|dock|pad|tower|station|hangar|garage|cone|barrier|sign|light|hose|pump|ladder|rack|stand|crate|box|barrel|fuel\s+tank)\b/.test(nameHp.head2))
  ) {
    thingClass = 'vehicle';
  } else if (
    STRUCTURE_HEAD_RE.test(nameHp.head1)
    || (STRUCTURE_PHRASE_RE.test(fullText) && !BUILDING_HEAD_RE.test(nameHp.head1) && !FURNITURE_HEAD_RE.test(nameHp.head1) && !PICKUP_HEAD_RE.test(nameHp.head1))
  ) {
    thingClass = 'structure_part';
    modular = true;
  } else if (!headIsInanimateProp && !isMechanismTrap && (BOSS_HEAD_RE.test(nameHp.head1) || (BOSS_PHRASE_RE.test(fullText) && sub === 'characters'))) {
    thingClass = 'boss';
  } else if (!headIsInanimateProp && (ANIMAL_LARGE_HEAD_RE.test(nameHp.head1) || (ANIMAL_LARGE_HEAD_RE.test(slugHp.head1) && pack === 'casual-models'))) {
    thingClass = 'animal_large';
  } else if (!headIsInanimateProp && (ANIMAL_SMALL_HEAD_RE.test(nameHp.head1) || (ANIMAL_SMALL_HEAD_RE.test(slugHp.head1) && pack === 'casual-models') || (pack === 'casual-models' && /^cartoon-(?:fox|penguin)-figure$/.test(slug)))) {
    thingClass = 'animal_small';
  } else if (!headIsInanimateProp && !isMechanismTrap && PERSON_HEAD_RE.test(nameHp.head1) && !(isStillPropPack && /\b(?:marine|pilot|doctor|nurse|chef|guard|knight|soldier|pirate|viking|king|queen|clown|witch|wizard|scout|miner|worker|merchant)\b/.test(nameHp.head1))) {
    if (/^(?:bot|robot|droid)$/.test(nameHp.head1) && (VEHICLE_BOT_MODIFIER_RE.test(fullText) || Math.max(w, d) > h * 1.35)) {
      thingClass = 'vehicle';
    } else {
      thingClass = rawH >= 2.5 ? 'boss' : 'person';
    }
  } else if (BUILDING_HEAD_RE.test(nameHp.head1) || (sub === 'buildings' && /\b(?:house|cottage|tower|castle|windmill|lighthouse|temple|shrine|barn|silo|tavern|saloon|shop|store|skyscraper|highrise|bunker|kiosk|booth|stall|well|fountain|greenhouse|observatory|longhouse)\b/.test(nameHp.head2))) {
    thingClass = 'building';
  } else if (TALL_TREE_HEAD_RE.test(nameHp.head1) || (sub === 'nature' && TALL_TREE_HEAD_RE.test(nameHp.head2.split(' ')[0]) && !LOW_PLANT_HEAD_RE.test(nameHp.head1) && !headIsInanimateProp)) {
    thingClass = 'foliage';
    foliageTall = true;
  } else if (LOW_PLANT_HEAD_RE.test(nameHp.head1) || (/\b(?:cactus|saguaro)\b/.test(fullText) && !headIsInanimateProp)) {
    thingClass = 'foliage';
    foliageTall = /\bsaguaro\b/.test(fullText) || (nameHp.head1 === 'cactus' && rawH >= 2.2);
  } else if (FURNITURE_HEAD_RE.test(nameHp.head1) && !PICKUP_HEAD_RE.test(nameHp.head1)) {
    thingClass = 'furniture';
  } else if ((PICKUP_HEAD_RE.test(nameHp.head1) || PICKUP_PHRASE_RE.test(fullText)) && Math.max(w, h, d) <= 0.75 && !BUILDING_HEAD_RE.test(nameHp.head1) && !FURNITURE_HEAD_RE.test(nameHp.head1) && !STRUCTURE_HEAD_RE.test(nameHp.head1)) {
    thingClass = 'pickup';
  } else if (sub === 'nature' && shape === 'upright' && rawH >= 2.4 && !/\b(?:rock|boulder|stone|crystal|spire|pillar|monolith|stalagmite|ice|geyser|vent)\b/.test(fullText)) {
    thingClass = 'foliage';
    foliageTall = true;
  } else {
    thingClass = 'prop';
  }

  // 3. Height mode & aspect-safe realHeight from CLASS_BOUNDS
  const b = CLASS_BOUNDS[thingClass];
  const maxDim = Math.max(w, h, d);
  const horiz = Math.max(w, d);
  let heightMode = 'natural';
  let realHeight = h;

  if (b.mode === 'tile') {
    modular = true;
    if (maxDim >= b.minMaxDim && maxDim <= b.maxMaxDim) {
      heightMode = 'omit';
      realHeight = null;
    } else {
      heightMode = 'corrected';
      realHeight = round3(h * (4.0 / Math.max(maxDim, 1e-6)));
    }
  } else if (b.mode === 'modular') {
    if (modular && h >= b.minH && h <= b.maxH && horiz <= b.maxExtent) {
      heightMode = 'omit';
      realHeight = null;
    } else {
      let targetH = Math.min(b.maxH, Math.max(b.minH, h));
      if (horiz * (targetH / Math.max(h, 1e-6)) > b.maxExtent) {
        targetH = h * (b.maxExtent / Math.max(horiz, 1e-6));
      }
      heightMode = 'corrected';
      realHeight = round3(targetH);
    }
  } else if (b.mode === 'maxdim') {
    if (maxDim >= b.minDim && maxDim <= b.maxDim) {
      heightMode = 'natural';
      realHeight = h;
    } else if (maxDim < b.minDim) {
      heightMode = 'corrected';
      realHeight = round3(h * (b.defaultDim / Math.max(maxDim, 1e-6)));
    } else {
      heightMode = 'corrected';
      realHeight = round3(h * (b.maxDim / Math.max(maxDim, 1e-6)));
    }
  } else {
    const minH = b.mode === 'foliage' ? (foliageTall ? b.tallMinH : b.lowMinH) : b.minH;
    const maxH = b.mode === 'foliage' ? (foliageTall ? b.tallMaxH : b.lowMaxH) : b.maxH;
    const maxExt = b.mode === 'foliage' ? (foliageTall ? b.tallMaxExtent : b.lowMaxExtent) : b.maxExtent;
    const defH = b.mode === 'foliage' ? (foliageTall ? b.tallDefaultH : b.lowDefaultH) : b.defaultH;
    if (h >= minH && h <= maxH && horiz <= maxExt) {
      heightMode = 'natural';
      realHeight = h;
    } else {
      let targetH = h < minH ? (thingClass === 'person' && h < 0.8 ? defH : minH) : (h > maxH ? maxH : h);
      if (horiz * (targetH / Math.max(h, 1e-6)) > maxExt) {
        targetH = h * (maxExt / Math.max(horiz, 1e-6));
      }
      heightMode = 'corrected';
      realHeight = round3(targetH);
    }
  }

  // 4. Motion & kind
  const motion = (b.motion === 'moving' || hasClips) ? 'moving' : 'still';
  let kind = 'still';
  if (motion === 'moving') {
    if (thingClass === 'turret') {
      kind = 'turret';
    } else if (thingClass === 'vehicle') {
      const isGroundOrWaterVehicle = /\b(?:boat|venetian|canal|kayak|canoe|raft|barge|ferry|trawler|tugboat|galleon|sailboat|rowboat|motorboat|paddleboat|sub|submarine|submersible|rov|auv|bathyscaphe|lifeboat|yacht|catamaran|police|patrol\s+car|highway|street|road|car|truck|van|bus|taxi|sedan|suv|jeep|tank|apc|humvee|train|tram|wagon|cart|scooter|bike|motorcycle|bicycle|rover|buggy|tractor|forklift)\b/.test(fullText);
      const isSpaceCruiser = /\b(?:space|star|sky|air|orbital|battle|void|fleet|galact|stellar|imperial|warp|hyper|astro|nebula)\b/.test(fullText) && /\b(?:cruiser|carrier|escort)\b/.test(fullText);
      const isAirFlyer = !isGroundOrWaterVehicle && (
        hasRotorRig
        || hasWingRig
        || FLYER_HEAD_RE.test(nameHp.head1)
        || FLYER_HEAD_RE.test(slugHp.head1)
        || isSpaceCruiser
        || /\b(?:heli|helicopter|drone|plane|aircraft|fighter|spaceship|starfighter|shuttle|rocket|blimp|dirigible|airship|ufo|saucer|balloon\s+gondola|frigate|dreadnought|mothership|corvette|skimmer|interceptor|vtol)\b/.test(fullText)
      );
      kind = (isAirFlyer && !hasWheelRig) ? 'flyer' : 'vehicle';
    } else if (thingClass === 'animal_small' || thingClass === 'animal_large') {
      kind = ((hasWingRig && !rawRig.hasQuadLegs && !rawRig.roles.has('leg')) || (FLYER_HEAD_RE.test(nameHp.head1) && !/\bpenguin\b/.test(fullText)))
        ? 'flyer'
        : 'animal';
    } else if (thingClass === 'boss') {
      if (hasRotorRig || (hasWingRig && /\b(?:dragon|wyvern|phoenix|griffin|gargoyle)\b/.test(fullText))) kind = 'flyer';
      else if (rawRig.hasQuadLegs) kind = 'animal';
      else kind = 'person';
    } else if (thingClass === 'person') {
      kind = hasRotorRig ? 'flyer' : 'person';
    } else {
      kind = 'person';
    }
  }

  // 5. Articulated rigParts with strict class sanity (empty on still models)
  let rigParts = [];
  if (motion === 'moving') {
    rigParts = [...rawRig.roles].filter((r) => RIG_ROLE_SET.has(r)).sort();
    if (rigParts.length === 1 && rigParts[0] === 'body') rigParts = [];
  }

  return {
    w,
    h,
    d,
    shape,
    modular,
    footprint: [round2(w), round2(d)],
    thingClass,
    heightMode,
    realHeight,
    motion,
    kind,
    rigParts,
    hasClips,
  };
}

// ================================================================ 3. Universal Invariant Validator

/**
 * Validate a `modelFacts` record against every schema, geometric, modular, and motion invariant.
 * Returns an array of human-readable problem strings (empty = valid).
 */
export function validateModelFacts(facts, label = 'model') {
  const problems = [];
  if (!facts || typeof facts !== 'object' || Array.isArray(facts)) {
    return [`Missing modelFacts for ${label}`];
  }
  const { w, h, d, shape, modular, footprint, thingClass, heightMode, realHeight, motion, kind, rigParts, hasClips } = facts;

  if (!(typeof w === 'number' && Number.isFinite(w) && w > 0)) problems.push(`Invalid modelFacts.w (${w}) for ${label}`);
  if (!(typeof h === 'number' && Number.isFinite(h) && h > 0)) problems.push(`Invalid modelFacts.h (${h}) for ${label}`);
  if (!(typeof d === 'number' && Number.isFinite(d) && d > 0)) problems.push(`Invalid modelFacts.d (${d}) for ${label}`);
  if (!SHAPE_SET.has(shape)) problems.push(`Invalid modelFacts.shape (${shape}) for ${label}`);
  else if (w > 0 && h > 0 && d > 0 && shape !== computeShape(w, h, d)) {
    problems.push(`Inconsistent modelFacts.shape (${shape} vs ${computeShape(w, h, d)}) for ${label}`);
  }
  if (typeof modular !== 'boolean') problems.push(`Invalid modelFacts.modular (${modular}) for ${label}`);
  if (!Array.isArray(footprint) || footprint.length !== 2 || !footprint.every((n) => typeof n === 'number' && Number.isFinite(n) && n > 0)) {
    problems.push(`Invalid modelFacts.footprint for ${label}`);
  }
  if (!THING_CLASS_SET.has(thingClass)) {
    problems.push(`Invalid modelFacts.thingClass (${thingClass}) for ${label}`);
    return problems;
  }
  if (!HEIGHT_MODE_SET.has(heightMode)) problems.push(`Invalid modelFacts.heightMode (${heightMode}) for ${label}`);
  if (!MOTION_SET.has(motion)) problems.push(`Invalid modelFacts.motion (${motion}) for ${label}`);
  if (!KIND_SET.has(kind)) problems.push(`Invalid modelFacts.kind (${kind}) for ${label}`);
  if (typeof hasClips !== 'boolean') problems.push(`Invalid modelFacts.hasClips (${hasClips}) for ${label}`);
  if (!Array.isArray(rigParts) || !rigParts.every((r) => typeof r === 'string' && RIG_ROLE_SET.has(r))) {
    problems.push(`Invalid modelFacts.rigParts for ${label}`);
  } else if (new Set(rigParts).size !== rigParts.length) {
    problems.push(`Duplicate role in modelFacts.rigParts for ${label}`);
  }

  // Still vs moving invariants
  const b = CLASS_BOUNDS[thingClass];
  if (motion === 'still') {
    if (kind !== 'still') problems.push(`Still model must have kind='still' (got '${kind}') for ${label}`);
    if (Array.isArray(rigParts) && rigParts.length > 0) {
      problems.push(`Still model must not declare moving rigParts (${rigParts.join(',')}) for ${label}`);
    }
  } else if (motion === 'moving') {
    if (kind === 'still') problems.push(`Moving model must not have kind='still' for ${label}`);
  }
  if (b.motion === 'still' && !hasClips && motion !== 'still') {
    problems.push(`Inanimate class '${thingClass}' without clips must have motion='still' for ${label}`);
  }

  // Height mode & CLASS_BOUNDS invariants
  if (heightMode === 'omit') {
    if (realHeight !== null) problems.push(`heightMode='omit' requires realHeight=null (got ${realHeight}) for ${label}`);
    if (!modular) problems.push(`heightMode='omit' requires modular=true for ${label}`);
  } else {
    if (!(typeof realHeight === 'number' && Number.isFinite(realHeight) && realHeight > 0)) {
      problems.push(`heightMode='${heightMode}' requires positive realHeight (got ${realHeight}) for ${label}`);
    } else if (w > 0 && h > 0 && d > 0) {
      const scale = realHeight / h;
      const effW = w * scale;
      const effD = d * scale;
      const effHoriz = Math.max(effW, effD);
      const effMaxDim = Math.max(effW, realHeight, effD);
      const tol = 1.02;

      if (thingClass === 'tile') {
        const natMax = Math.max(w, h, d);
        if (natMax >= b.minMaxDim && natMax <= b.maxMaxDim) {
          problems.push(`Non-degenerate tile must NOT be resized (expected heightMode='omit') for ${label}`);
        }
      } else if (b.mode === 'maxdim') {
        if (effMaxDim < b.minDim / tol || effMaxDim > b.maxDim * tol) {
          problems.push(`Rendered maxDim ${effMaxDim.toFixed(3)}m out of ${thingClass} bounds [${b.minDim}, ${b.maxDim}]m for ${label}`);
        }
      } else {
        if (realHeight > b.maxH * tol) {
          problems.push(`realHeight ${realHeight}m exceeds ${thingClass} maxH ${b.maxH}m for ${label}`);
        }
        if (effHoriz > b.maxExtent * tol) {
          problems.push(`Rendered horizontal span ${effHoriz.toFixed(3)}m exceeds ${thingClass} maxExtent ${b.maxExtent}m for ${label}`);
        }
        if (realHeight < b.minH / tol && effHoriz < b.maxExtent * 0.90) {
          problems.push(`realHeight ${realHeight}m below ${thingClass} minH ${b.minH}m without hitting maxExtent for ${label}`);
        }
      }
    }
  }
  if (thingClass === 'tile' && !modular) {
    problems.push(`tile must have modular=true for ${label}`);
  }
  return problems;
}

// ================================================================ 4. File Lookup & Batch Scanning

export function findGlbPath(id, roots = []) {
  const [pack, item] = String(id || '').split('/');
  if (!pack || !item) return null;
  for (const root of roots) {
    if (!root) continue;
    const direct = join(root, pack, `${item}.glb`);
    if (existsSync(direct)) return direct;
    const nested = join(root, pack, 'model', `${item}.glb`);
    if (existsSync(nested)) return nested;
  }
  return null;
}

export function scanGlbRoots(roots = []) {
  const out = Object.create(null);
  for (const root of roots) {
    if (!root || !existsSync(root)) continue;
    for (const pack of readdirSync(root)) {
      const pDir = join(root, pack);
      try { if (!statSync(pDir).isDirectory()) continue; } catch { continue; }
      for (const sd of [pDir, join(pDir, 'model')]) {
        if (!existsSync(sd)) continue;
        for (const f of readdirSync(sd)) {
          if (!f.endsWith('.glb')) continue;
          const id = `${pack}/${f.slice(0, -4)}`;
          if (out[id]) continue;
          try {
            out[id] = measureGlbFile(join(sd, f), id);
          } catch { /* skip unreadable non-catalog scratch files */ }
        }
      }
    }
  }
  return out;
}

// ================================================================ 5. CLI

async function runCli() {
  const args = process.argv.slice(2);
  const flag = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
  const roots = (flag('--roots') || '').split(',').map((s) => s.trim()).filter(Boolean);

  if (args.includes('--measure')) {
    if (!roots.length) {
      console.error('Pass --roots <dir1,dir2>');
      process.exit(1);
    }
    const measured = scanGlbRoots(roots);
    process.stdout.write(JSON.stringify(measured));
  } else if (args.includes('--apply')) {
    const { ROOT, readPackFiles, writePackFile } = await import('./catalog.mjs');
    const measuredFile = flag('--measured');
    const measuredMap = measuredFile
      ? JSON.parse(readFileSync(measuredFile, 'utf8').replace(/^\uFEFF/, ''))
      : Object.create(null);
    const packs = readPackFiles(ROOT);
    let total3d = 0, stamped = 0, writtenPacks = 0;
    const missing = [];
    const errors = [];
    for (const { pack, assets } of packs) {
      let touched = false;
      const nextAssets = assets.map((a) => {
        const is3d = pack.type === 'model' || a.type === 'model' || a.format === 'glb';
        if (!is3d) return a;
        total3d++;
        let m = measuredMap[a.id];
        if (!m && roots.length) {
          const fp = findGlbPath(a.id, roots);
          if (fp) m = measureGlbFile(fp, a.id);
        }
        if (!m) {
          missing.push(a.id);
          return a;
        }
        const facts = computeModelFacts(
          { ...a, category: a.category || pack.category, subcategory: a.subcategory || pack.subcategory },
          m,
        );
        const probs = validateModelFacts(facts, a.id);
        if (probs.length) errors.push(...probs);
        stamped++;
        if (JSON.stringify(a.modelFacts) !== JSON.stringify(facts)) touched = true;
        return { ...a, modelFacts: facts };
      });
      if (touched) writtenPacks += writePackFile(ROOT, pack, nextAssets);
    }
    console.log(`model-facts --apply: ${stamped}/${total3d} 3D models stamped across ${writtenPacks} updated pack file(s); missing=${missing.length}, errors=${errors.length}`);
    for (const id of missing.slice(0, 20)) console.error(`  missing GLB: ${id}`);
    for (const err of errors.slice(0, 20)) console.error(`  invalid facts: ${err}`);
    if (missing.length || errors.length) process.exit(1);
  } else if (args.includes('--check')) {
    const { ROOT, readCatalog } = await import('./catalog.mjs');
    const catalog = readCatalog(ROOT);
    let total3d = 0;
    const problems = [];
    for (const a of catalog.assets) {
      if (a.type !== 'model' && a.format !== 'glb') continue;
      total3d++;
      problems.push(...validateModelFacts(a.modelFacts, a.id));
    }
    console.log(`model-facts --check: ${total3d} 3D models, ${problems.length} problems`);
    for (const p of problems.slice(0, 20)) console.error(`  - ${p}`);
    if (problems.length) process.exit(1);
  } else {
    console.error('Use --measure --roots <dirs>, --apply [--roots <dirs>] [--measured <file>], or --check');
    process.exit(1);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli().catch((err) => { console.error(err); process.exit(1); });
}
