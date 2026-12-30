#!/usr/bin/env node
// SPDX-License-Identifier: MIT
/**
 * Deterministic, pure-Node GLB 2.0 character & creature part segmenter for OpenAssets.
 * Splits single-mesh characters, robots, mechs, monsters, animals, and drones into clean
 * articulated named child nodes (`head`, `body`, `arm_l`, `arm_r`, `leg_l`, `leg_r`,
 * `leg_fl`/`leg_fr`/`leg_rl`/`leg_rr`, `wing_l`, `wing_r`, `tail`, `rotor_*`, `turret_head`,
 * `cannon_barrel`, `base_plinth`) with exact anatomical joint pivots baked into glTF node
 * translations, preserving 100% of UVs, normals, materials, textures, triangles, and ground
 * contact as plain offline-compatible GLB 2.0 (zero Draco/Meshopt/Quantization).
 *
 * Usage:
 *   node tools/segment-characters.mjs --src <generatedRoot> --out <stagingDir> \
 *     [--packs wave9-3d-heroes-creatures,wave9-3d-animals-mounts,...] \
 *     [--update-catalog] [--manifest <manifest.json>] [--dry-run]
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkGlbBuffer, readPackFiles, writePackFile } from './catalog.mjs';

const TYPE_COMPS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
const COMP_BYTES = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };

const ARTICULATED_PART_RE = /(?:^|[_.\-\s])(?:head|neck|torso|chest|pelvis|arm|upperarm|forearm|hand|leg|thigh|shin|foot|wing|tail|rotor|prop|wheel|turret|barrel|cannon)(?:$|[_.\-\s0-9lr])/i;

const STATIC_SKIP_RE = /\b(?:charging-dock|dock-bay|gantry-frame|spare-parts-rack|charging-perch-pylon|perch-pylon|pedestal|display-rack|armor-stand|statue|trophy|plinth|brazier|pillar|totem|cage|egg|pad|hangar|bay)\b/i;

export const DEFAULT_CHARACTER_PACKS = [
  'wave9-3d-heroes-creatures',
  'wave9-3d-animals-mounts',
  'wave10-3d-monsters-robots',
  'wave16-3d-mechs-robots',
  'wave10-3d-space-mechs',
  'h2-3d-cyberpunk-neon-drones',
];

function pad4(buf, padByte = 0) {
  const rem = buf.length % 4;
  return rem ? Buffer.concat([buf, Buffer.alloc(4 - rem, padByte)]) : buf;
}

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

// ================================================================ GLB 2.0 Low-Level Reader

export function parseGlbChunks(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 20) throw new Error('Invalid GLB buffer (< 20 bytes)');
  if (buf.readUInt32LE(0) !== 0x46546c67 || buf.readUInt32LE(4) !== 2) throw new Error('Not a GLB 2.0 binary');
  let off = 12;
  let json = null;
  let bin = null;
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32LE(off);
    const type = buf.readUInt32LE(off + 4);
    const start = off + 8;
    if (type === 0x4e4f534a) json = JSON.parse(buf.subarray(start, start + len).toString('utf8'));
    else if (type === 0x004e4942) bin = buf.subarray(start, start + len);
    off = start + len;
  }
  if (!json || !bin) throw new Error('GLB missing JSON or BIN chunk');
  return { json, bin };
}

function readComp(dv, off, ct, norm) {
  if (ct === 5126) return dv.getFloat32(off, true);
  if (ct === 5121) { const v = dv.getUint8(off); return norm ? v / 255 : v; }
  if (ct === 5123) { const v = dv.getUint16(off, true); return norm ? v / 65535 : v; }
  if (ct === 5125) return dv.getUint32(off, true);
  if (ct === 5120) { const v = dv.getInt8(off); return norm ? Math.max(-1, v / 127) : v; }
  if (ct === 5122) { const v = dv.getInt16(off, true); return norm ? Math.max(-1, v / 32767) : v; }
  return 0;
}

function readAccessor(json, bin, idx, wantInt = false) {
  const acc = json.accessors?.[idx];
  if (!acc) return null;
  const comps = TYPE_COMPS[acc.type] || 1;
  const count = acc.count;
  const ct = acc.componentType;
  const cb = COMP_BYTES[ct] || 4;
  const norm = !wantInt && Boolean(acc.normalized);
  const out = wantInt ? new Uint32Array(count * comps) : new Float32Array(count * comps);
  if (acc.bufferView !== undefined) {
    const bv = json.bufferViews[acc.bufferView];
    const stride = bv.byteStride || comps * cb;
    const baseOff = (bv.byteOffset || 0) + (acc.byteOffset || 0);
    const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
    for (let i = 0; i < count; i++) {
      const row = baseOff + i * stride;
      for (let c = 0; c < comps; c++) {
        out[i * comps + c] = readComp(dv, row + c * cb, ct, norm);
      }
    }
  }
  const sp = acc.sparse;
  if (sp && sp.count > 0) {
    const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
    const ibv = json.bufferViews[sp.indices.bufferView];
    const vbv = json.bufferViews[sp.values.bufferView];
    const icb = COMP_BYTES[sp.indices.componentType] || 2;
    const iStart = (ibv.byteOffset || 0) + (sp.indices.byteOffset || 0);
    const vStart = (vbv.byteOffset || 0) + (sp.values.byteOffset || 0);
    for (let i = 0; i < sp.count; i++) {
      const ti = readComp(dv, iStart + i * icb, sp.indices.componentType, false);
      for (let c = 0; c < comps; c++) {
        out[ti * comps + c] = readComp(dv, vStart + (i * comps + c) * cb, ct, norm);
      }
    }
  }
  return { arr: out, comps, count, type: acc.type, componentType: ct, normalized: Boolean(acc.normalized) };
}

/** Check whether a GLB is already skinned, animated, or multi-part articulated. */
export function inspectGlbArticulation(buf) {
  const { json } = parseGlbChunks(buf);
  const nodes = json.nodes || [];
  const meshes = json.meshes || [];
  const skinned = Boolean(json.skins?.length);
  const animations = (json.animations || []).length;
  const namedArticulated = nodes.filter((n) => n.name && ARTICULATED_PART_RE.test(n.name)).map((n) => n.name);
  const alreadyArticulated = skinned || animations > 0 || (meshes.length >= 3 && namedArticulated.length >= 3);
  return {
    nodeCount: nodes.length,
    meshCount: meshes.length,
    skinned,
    animations,
    namedArticulated,
    alreadyArticulated,
  };
}

// ================================================================ 4x4 Transform Helpers (flatten source node transforms)

function mat4Identity() {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
}

function mat4FromTRS(t = [0, 0, 0], q = [0, 0, 0, 1], s = [1, 1, 1]) {
  const [x, y, z, w] = q;
  const x2 = x + x, y2 = y + y, z2 = z + z;
  const xx = x * x2, xy = x * y2, xz = x * z2;
  const yy = y * y2, yz = y * z2, zz = z * z2;
  const wx = w * x2, wy = w * y2, wz = w * z2;
  const [sx, sy, sz] = s;
  return [
    (1 - (yy + zz)) * sx, (xy + wz) * sx, (xz - wy) * sx, 0,
    (xy - wz) * sy, (1 - (xx + zz)) * sy, (yz + wx) * sy, 0,
    (xz + wy) * sz, (yz - wx) * sz, (1 - (xx + yy)) * sz, 0,
    t[0], t[1], t[2], 1,
  ];
}

function mat4Mul(a, b) {
  const out = new Array(16).fill(0);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      out[c * 4 + r] =
        a[0 * 4 + r] * b[c * 4 + 0]
        + a[1 * 4 + r] * b[c * 4 + 1]
        + a[2 * 4 + r] * b[c * 4 + 2]
        + a[3 * 4 + r] * b[c * 4 + 3];
    }
  }
  return out;
}

function mat4NormalMatrix3(m) {
  // Inverse-transpose of upper-left 3x3 (column-major)
  const a00 = m[0], a01 = m[4], a02 = m[8];
  const a10 = m[1], a11 = m[5], a12 = m[9];
  const a20 = m[2], a21 = m[6], a22 = m[10];
  const c00 = a11 * a22 - a12 * a21;
  const c01 = -(a10 * a22 - a12 * a20);
  const c02 = a10 * a21 - a11 * a20;
  const c10 = -(a01 * a22 - a02 * a21);
  const c11 = a00 * a22 - a02 * a20;
  const c12 = -(a00 * a21 - a01 * a20);
  const c20 = a01 * a12 - a02 * a11;
  const c21 = -(a00 * a12 - a02 * a10);
  const c22 = a00 * a11 - a01 * a10;
  const det = a00 * c00 + a01 * c01 + a02 * c02;
  if (Math.abs(det) < 1e-12) return [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const inv = 1 / det;
  // Transpose of cofactor/det = inverse; transpose of inverse = cofactor/det!
  return [
    c00 * inv, c01 * inv, c02 * inv,
    c10 * inv, c11 * inv, c12 * inv,
    c20 * inv, c21 * inv, c22 * inv,
  ];
}

function transformPoint(m, x, y, z) {
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14],
  ];
}

function transformNormal(nm, x, y, z) {
  const nx = nm[0] * x + nm[1] * y + nm[2] * z;
  const ny = nm[3] * x + nm[4] * y + nm[5] * z;
  const nz = nm[6] * x + nm[7] * y + nm[8] * z;
  const len = Math.hypot(nx, ny, nz) || 1;
  return [nx / len, ny / len, nz / len];
}

// ================================================================ Extract World Primitives & Topological Islands

function extractWorldPrimitives(json, bin) {
  const nodes = json.nodes || [];
  const childSet = new Set();
  for (const nd of nodes) for (const c of nd.children || []) childSet.add(c);
  const roots = json.scenes?.[json.scene ?? 0]?.nodes ?? nodes.map((_, i) => i).filter((i) => !childSet.has(i));

  const prims = [];
  const visit = (nodeIdx, parentM) => {
    const nd = nodes[nodeIdx];
    if (!nd) return;
    const localM = nd.matrix?.length === 16 ? nd.matrix : mat4FromTRS(nd.translation, nd.rotation, nd.scale);
    const worldM = mat4Mul(parentM, localM);
    if (nd.mesh !== undefined && json.meshes?.[nd.mesh]) {
      const nm = mat4NormalMatrix3(worldM);
      const det =
        worldM[0] * (worldM[5] * worldM[10] - worldM[6] * worldM[9])
        - worldM[4] * (worldM[1] * worldM[10] - worldM[2] * worldM[9])
        + worldM[8] * (worldM[1] * worldM[6] - worldM[2] * worldM[5]);
      const flipWinding = det < 0;

      for (const pr of json.meshes[nd.mesh].primitives || []) {
        const mode = pr.mode ?? 4;
        if ((mode !== 4 && mode !== 5 && mode !== 6) || pr.attributes?.POSITION === undefined) continue;
        const posAcc = readAccessor(json, bin, pr.attributes.POSITION, false);
        if (!posAcc) continue;
        const normAcc = pr.attributes.NORMAL !== undefined ? readAccessor(json, bin, pr.attributes.NORMAL, false) : null;
        const uv0Acc = pr.attributes.TEXCOORD_0 !== undefined ? readAccessor(json, bin, pr.attributes.TEXCOORD_0, false) : null;
        const uv1Acc = pr.attributes.TEXCOORD_1 !== undefined ? readAccessor(json, bin, pr.attributes.TEXCOORD_1, false) : null;
        const colAcc = pr.attributes.COLOR_0 !== undefined ? readAccessor(json, bin, pr.attributes.COLOR_0, false) : null;
        const tanAcc = pr.attributes.TANGENT !== undefined ? readAccessor(json, bin, pr.attributes.TANGENT, false) : null;

        const vCount = posAcc.count;
        const pos = new Float32Array(vCount * 3);
        for (let i = 0; i < vCount; i++) {
          const [wx, wy, wz] = transformPoint(worldM, posAcc.arr[i * 3], posAcc.arr[i * 3 + 1], posAcc.arr[i * 3 + 2]);
          pos[i * 3] = wx; pos[i * 3 + 1] = wy; pos[i * 3 + 2] = wz;
        }
        let norm = null;
        if (normAcc) {
          norm = new Float32Array(vCount * 3);
          for (let i = 0; i < vCount; i++) {
            const [nx, ny, nz] = transformNormal(nm, normAcc.arr[i * 3], normAcc.arr[i * 3 + 1], normAcc.arr[i * 3 + 2]);
            norm[i * 3] = nx; norm[i * 3 + 1] = ny; norm[i * 3 + 2] = nz;
          }
        }
        let tan = null;
        if (tanAcc) {
          tan = new Float32Array(vCount * 4);
          for (let i = 0; i < vCount; i++) {
            const [tx, ty, tz] = transformNormal(nm, tanAcc.arr[i * 4], tanAcc.arr[i * 4 + 1], tanAcc.arr[i * 4 + 2]);
            tan[i * 4] = tx; tan[i * 4 + 1] = ty; tan[i * 4 + 2] = tz; tan[i * 4 + 3] = tanAcc.arr[i * 4 + 3];
          }
        }

        let rawIdx;
        if (pr.indices !== undefined) {
          rawIdx = readAccessor(json, bin, pr.indices, true).arr;
        } else {
          rawIdx = new Uint32Array(vCount);
          for (let i = 0; i < vCount; i++) rawIdx[i] = i;
        }
        let triIdx;
        if (mode === 4) {
          triIdx = rawIdx;
        } else if (mode === 5) {
          const t = [];
          for (let k = 0; k + 2 < rawIdx.length; k++) {
            if (k & 1) t.push(rawIdx[k + 1], rawIdx[k], rawIdx[k + 2]);
            else t.push(rawIdx[k], rawIdx[k + 1], rawIdx[k + 2]);
          }
          triIdx = new Uint32Array(t);
        } else {
          const t = [];
          for (let k = 1; k + 1 < rawIdx.length; k++) t.push(rawIdx[0], rawIdx[k], rawIdx[k + 1]);
          triIdx = new Uint32Array(t);
        }
        if (flipWinding) {
          const flipped = new Uint32Array(triIdx.length);
          for (let k = 0; k < triIdx.length; k += 3) {
            flipped[k] = triIdx[k];
            flipped[k + 1] = triIdx[k + 2];
            flipped[k + 2] = triIdx[k + 1];
          }
          triIdx = flipped;
        }

        prims.push({
          material: pr.material,
          pos,
          norm,
          uv0: uv0Acc ? uv0Acc.arr : null,
          uv1: uv1Acc ? uv1Acc.arr : null,
          col: colAcc ? colAcc.arr : null,
          colComps: colAcc ? colAcc.comps : 0,
          tan,
          indices: triIdx,
        });
      }
    }
    for (const c of nd.children || []) visit(c, worldM);
  };
  for (const r of roots) visit(r, mat4Identity());
  return prims;
}

function buildWeldedIslands(prims) {
  const weldMap = new Map();
  const weldCoords = [];
  const getWeldId = (x, y, z) => {
    const k = `${Math.round(x * 1000)},${Math.round(y * 1000)},${Math.round(z * 1000)}`;
    let id = weldMap.get(k);
    if (id === undefined) {
      id = weldCoords.length / 3;
      weldMap.set(k, id);
      weldCoords.push(x, y, z);
    }
    return id;
  };

  // Global bbox
  const gBox = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity, minZ: Infinity, maxZ: -Infinity };
  const triRefs = []; // { pi, ti, wa, wb, wc }

  for (let pi = 0; pi < prims.length; pi++) {
    const p = prims[pi];
    const idx = p.indices;
    const pos = p.pos;
    for (let t = 0; t + 2 < idx.length; t += 3) {
      const a = idx[t], b = idx[t + 1], c = idx[t + 2];
      const ax = pos[a * 3], ay = pos[a * 3 + 1], az = pos[a * 3 + 2];
      const bx = pos[b * 3], by = pos[b * 3 + 1], bz = pos[b * 3 + 2];
      const cx = pos[c * 3], cy = pos[c * 3 + 1], cz = pos[c * 3 + 2];
      if (ax < gBox.minX) gBox.minX = ax; if (ax > gBox.maxX) gBox.maxX = ax;
      if (ay < gBox.minY) gBox.minY = ay; if (ay > gBox.maxY) gBox.maxY = ay;
      if (az < gBox.minZ) gBox.minZ = az; if (az > gBox.maxZ) gBox.maxZ = az;
      if (bx < gBox.minX) gBox.minX = bx; if (bx > gBox.maxX) gBox.maxX = bx;
      if (by < gBox.minY) gBox.minY = by; if (by > gBox.maxY) gBox.maxY = by;
      if (bz < gBox.minZ) gBox.minZ = bz; if (bz > gBox.maxZ) gBox.maxZ = bz;
      if (cx < gBox.minX) gBox.minX = cx; if (cx > gBox.maxX) gBox.maxX = cx;
      if (cy < gBox.minY) gBox.minY = cy; if (cy > gBox.maxY) gBox.maxY = cy;
      if (cz < gBox.minZ) gBox.minZ = cz; if (cz > gBox.maxZ) gBox.maxZ = cz;
      triRefs.push({
        pi,
        t,
        wa: getWeldId(ax, ay, az),
        wb: getWeldId(bx, by, bz),
        wc: getWeldId(cx, cy, cz),
      });
    }
  }

  const nW = weldCoords.length / 3;
  const par = Int32Array.from({ length: nW }, (_, i) => i);
  const find = (x) => {
    while (par[x] !== x) { par[x] = par[par[x]]; x = par[x]; }
    return x;
  };
  const union = (a, b) => {
    const ra = find(a), rb = find(b);
    if (ra !== rb) par[ra] = rb;
  };
  for (const tr of triRefs) {
    union(tr.wa, tr.wb);
    union(tr.wb, tr.wc);
  }

  const byRoot = new Map();
  for (const tr of triRefs) {
    const r = find(tr.wa);
    let isl = byRoot.get(r);
    if (!isl) {
      isl = {
        id: byRoot.size,
        tris: [],
        minX: Infinity, maxX: -Infinity,
        minY: Infinity, maxY: -Infinity,
        minZ: Infinity, maxZ: -Infinity,
      };
      byRoot.set(r, isl);
    }
    isl.tris.push(tr);
    for (const w of [tr.wa, tr.wb, tr.wc]) {
      const x = weldCoords[w * 3], y = weldCoords[w * 3 + 1], z = weldCoords[w * 3 + 2];
      if (x < isl.minX) isl.minX = x; if (x > isl.maxX) isl.maxX = x;
      if (y < isl.minY) isl.minY = y; if (y > isl.maxY) isl.maxY = y;
      if (z < isl.minZ) isl.minZ = z; if (z > isl.maxZ) isl.maxZ = z;
    }
  }

  const islands = [...byRoot.values()].map((isl) => {
    const sx = isl.maxX - isl.minX;
    const sy = isl.maxY - isl.minY;
    const sz = isl.maxZ - isl.minZ;
    return {
      ...isl,
      cx: (isl.minX + isl.maxX) * 0.5,
      cy: (isl.minY + isl.maxY) * 0.5,
      cz: (isl.minZ + isl.maxZ) * 0.5,
      sx, sy, sz,
      vol: Math.max(1e-6, sx * sy * sz),
    };
  });

  gBox.sx = gBox.maxX - gBox.minX;
  gBox.sy = gBox.maxY - gBox.minY;
  gBox.sz = gBox.maxZ - gBox.minZ;
  gBox.cx = (gBox.minX + gBox.maxX) * 0.5;
  gBox.cy = (gBox.minY + gBox.maxY) * 0.5;
  gBox.cz = (gBox.minZ + gBox.maxZ) * 0.5;

  return { islands, gBox, totalTris: triRefs.length };
}

function boxDist3(a, b) {
  const dx = Math.max(0, a.minX - b.maxX, b.minX - a.maxX);
  const dy = Math.max(0, a.minY - b.maxY, b.minY - a.maxY);
  const dz = Math.max(0, a.minZ - b.maxZ, b.minZ - a.maxZ);
  return Math.hypot(dx, dy, dz);
}

// ================================================================ Archetype Classification

export function classifyArchetype(meta = {}, islands = [], gBox = null) {
  const txt = `${meta.id || ''} ${meta.name || ''} ${(meta.tags || []).join(' ')}`.toLowerCase();
  if (/\b(?:spider|scarab|beetle|crab|scorpion|arachnid)\b/.test(txt)) return 'arachnid';
  if (/\b(?:dragon|wyvern|griffin)\b/.test(txt)) return 'dragon';
  if (/\b(?:shark|whale|turtle|dolphin|fish|orca)\b/.test(txt)) return 'swimmer';
  if (/\b(?:sentry-tower|sentinel-tower|sentry-pod|laser-sentinel|turret|gun-pod|gunpod|welding-arm)\b/.test(txt)) {
    if (/\bspider\b/.test(txt)) return 'arachnid';
    if (/\bdrone\b/.test(txt) && !/\btower\b/.test(txt)) return 'drone_rotor';
    return 'turret';
  }
  if (/\b(?:quad-rotor|quadrotor|hover-security|medic-repair-drone|neodrone|drone|skimmer|interceptor|mothership|sniffer|eye-sphere|hover-rig)\b/.test(txt)) {
    return 'drone_rotor';
  }
  if (/\b(?:eagle|owl|chicken|rooster|penguin|bird|hawk|raven|crow|phoenix|bat|gargoyle)\b/.test(txt)) return 'bird_flyer';
  if (/\b(?:quadruped|hound-quad|bear|boar|cat|cow|dog|fox|horse|pig|rabbit|sheep|stag|deer|wolf|lion|tiger|elephant|camel|mammoth)\b/.test(txt)) {
    return 'quadruped';
  }
  if (/\b(?:trex|t-rex|dino|dinosaur|raptor)\b/.test(txt)) return 'biped_tailed';
  if (/\b(?:wheeled|crawler|tracked|bomb-disposal|delivery-courier|drill-crawler)\b/.test(txt)) return 'wheeled_bot';
  if (/\b(?:slime|beholder|kraken|wyrm|mimic|hydra)\b/.test(txt)) return 'creature_exotic';
  // Geometry fallback
  if (gBox && gBox.sz > gBox.sy * 1.35 && gBox.sz > gBox.sx * 1.15) return 'quadruped';
  return 'biped';
}

// ================================================================ Anatomical Island Labeling per Archetype

function assignQuadrupedParts(islands, gBox, hasWings = false, hasTurret = false) {
  const { cx: midX, minY, sy: H, sx: W, sz: D } = gBox;
  const labels = new Map(); // island -> partName

  // 1. Identify main central torso/body: largest central volume/size island in mid-upper body
  let body = null;
  let bestScore = -1;
  for (const isl of islands) {
    const xOff = Math.abs(isl.cx - midX) / Math.max(W, 1e-4);
    const yNorm = (isl.cy - minY) / Math.max(H, 1e-4);
    if (xOff > 0.25) continue;
    if (yNorm < 0.18 || yNorm > 0.85) continue;
    const score = isl.vol * (1.2 - xOff * 2) * (isl.sz / Math.max(D, 1e-4) + 0.3);
    if (score > bestScore) { bestScore = score; body = isl; }
  }
  if (!body) body = [...islands].sort((a, b) => b.vol - a.vol)[0];
  labels.set(body, 'body');

  const bodyHalfW = Math.max(body.sx * 0.42, W * 0.14);
  const bodyCz = body.cz;
  const bodyMinY = body.minY;
  const bodyMaxY = body.maxY;

  // 2. Wings (dragons / winged beasts): wide thin lateral structures extending beyond body width
  if (hasWings) {
    for (const isl of islands) {
      if (labels.has(isl)) continue;
      if (Math.abs(isl.cx - midX) > bodyHalfW * 0.9 && isl.sx > body.sx * 0.65 && isl.minY > minY + H * 0.20) {
        labels.set(isl, isl.cx < midX ? 'wing_l' : 'wing_r');
      }
    }
  }

  // 3. Artillery turret / cannon barrels on quad mechs (e.g. mech-artillery-quadruped)
  if (hasTurret) {
    for (const isl of islands) {
      if (labels.has(isl)) continue;
      if (isl.cy > bodyMaxY - H * 0.05) {
        if (isl.sz > isl.sx * 2.2 && isl.cz > bodyCz) {
          labels.set(isl, isl.cx < midX - 0.05 ? 'cannon_barrel_l' : (isl.cx > midX + 0.05 ? 'cannon_barrel_r' : 'cannon_barrel'));
        } else {
          labels.set(isl, 'turret_head');
        }
      }
    }
  }

  // 4. Four corner legs (including multi-segment mech legs with upper/lower/foot per quadrant!)
  const legQuads = { leg_fl: [], leg_fr: [], leg_rl: [], leg_rr: [] };
  for (const isl of islands) {
    if (labels.has(isl)) continue;
    const isLow = isl.minY < minY + H * 0.22 || (isl.cy < body.cy + H * 0.05 && Math.abs(isl.cx - midX) > bodyHalfW * 0.55);
    const isLateral = Math.abs(isl.cx - midX) > Math.min(bodyHalfW * 0.45, W * 0.14);
    if (isLow && isLateral && isl.maxY <= bodyMaxY + H * 0.08) {
      const side = isl.cx < midX ? 'l' : 'r';
      const fb = isl.cz >= bodyCz ? 'f' : 'r';
      const key = `leg_${fb}${side}`;
      labels.set(isl, key);
      legQuads[key].push(isl);
    }
  }

  // 5. Head (front of body, above leg tops) + Tail (rear of body)
  for (const isl of islands) {
    if (labels.has(isl)) continue;
    if (isl.cz >= bodyCz + body.sz * 0.20) {
      labels.set(isl, 'head');
    } else if (isl.cz <= bodyCz - body.sz * 0.25) {
      labels.set(isl, 'tail');
    } else if (isl.cy > bodyMaxY - H * 0.06 && Math.abs(isl.cx - midX) < bodyHalfW * 1.1) {
      labels.set(isl, 'head');
    } else {
      labels.set(isl, 'body');
    }
  }

  // Attach any small detail islands (eyes, ears, horns, snout) near head into head
  const headIslands = islands.filter((x) => labels.get(x) === 'head');
  if (headIslands.length) {
    for (const isl of islands) {
      if (labels.get(isl) !== 'body' || isl === body) continue;
      if (isl.vol < body.vol * 0.2 && headIslands.some((h) => boxDist3(isl, h) < Math.max(H, D) * 0.12)) {
        labels.set(isl, 'head');
      }
    }
  }

  return labels;
}

function assignArachnidParts(islands, gBox) {
  const { cx: midX, minY, sy: H, sx: W, sz: D } = gBox;
  const labels = new Map();

  // Central body / abdomen / cephalothorax (centered in X)
  const central = islands.filter((isl) => Math.abs(isl.cx - midX) <= W * 0.22);
  const lateral = islands.filter((isl) => Math.abs(isl.cx - midX) > W * 0.22);

  // Largest central island is body; forward central island(s) are head (or turret_head on spider turret)
  central.sort((a, b) => b.vol - a.vol);
  const mainBody = central[0] || islands[0];
  labels.set(mainBody, 'body');

  for (const isl of central.slice(1)) {
    if (isl.cz > mainBody.cz + mainBody.sz * 0.18 || (isl.cy > mainBody.maxY - H * 0.15 && isl.cz >= mainBody.cz - 0.05)) {
      labels.set(isl, 'head');
    } else {
      labels.set(isl, 'body');
    }
  }

  // Lateral legs: group by side (left/right) and sort front-to-back into leg_fl_1, leg_fl_2, leg_rl_1, ...
  const leftLegs = lateral.filter((i) => i.cx < midX).sort((a, b) => b.cz - a.cz);
  const rightLegs = lateral.filter((i) => i.cx >= midX).sort((a, b) => b.cz - a.cz);

  const labelSideLegs = (list, side) => {
    const midZ = mainBody.cz;
    // If multi-segment legs exist at similar Z, cluster within Z-band
    const clusters = [];
    for (const isl of list) {
      const hit = clusters.find((cl) => Math.abs(cl.cz - isl.cz) < Math.max(D * 0.09, 0.18));
      if (hit) {
        hit.items.push(isl);
        hit.cz = (hit.cz * (hit.items.length - 1) + isl.cz) / hit.items.length;
      } else {
        clusters.push({ cz: isl.cz, items: [isl] });
      }
    }
    clusters.sort((a, b) => b.cz - a.cz);
    let fIdx = 0, rIdx = 0;
    const frontCount = Math.ceil(clusters.length / 2);
    for (let ci = 0; ci < clusters.length; ci++) {
      const cl = clusters[ci];
      const isFront = ci < frontCount;
      const num = isFront ? ++fIdx : ++rIdx;
      const name = clusters.length <= 2
        ? `leg_${isFront ? 'f' : 'r'}${side}`
        : `leg_${isFront ? 'f' : 'r'}${side}_${num}`;
      for (const isl of cl.items) labels.set(isl, name);
    }
  };
  labelSideLegs(leftLegs, 'l');
  labelSideLegs(rightLegs, 'r');

  return labels;
}

function assignBirdFlyerParts(islands, gBox) {
  const { cx: midX, minY, sy: H, sx: W } = gBox;
  const labels = new Map();

  // Central torso: largest central island
  const central = islands.filter((isl) => Math.abs(isl.cx - midX) <= W * 0.24);
  const body = [...(central.length ? central : islands)].sort((a, b) => b.vol - a.vol)[0];
  labels.set(body, 'body');

  for (const isl of islands) {
    if (labels.has(isl)) continue;
    const xOff = Math.abs(isl.cx - midX);
    // Lateral wings (wide or high-mid lateral)
    if (xOff > Math.max(body.sx * 0.42, W * 0.15) && isl.minY > minY + H * 0.12) {
      labels.set(isl, isl.cx < midX ? 'wing_l' : 'wing_r');
    } else if (isl.minY <= minY + H * 0.12 && isl.maxY <= body.minY + H * 0.22 && xOff > W * 0.04) {
      // Standing feet/legs (owl, chicken, penguin, gargoyle)
      labels.set(isl, isl.cx < midX ? 'leg_l' : 'leg_r');
    } else if (isl.cz < body.cz - body.sz * 0.30 && isl.cy <= body.maxY + H * 0.10) {
      labels.set(isl, 'tail');
    } else if ((isl.cy >= body.maxY - H * 0.14 || isl.cz > body.cz + body.sz * 0.22) && isl.minY >= body.cy - body.sy * 0.12) {
      // Head/beak/eyes (must sit in upper half — never pull a full-height white penguin belly into head!)
      labels.set(isl, 'head');
    } else {
      labels.set(isl, 'body');
    }
  }
  return labels;
}

function assignSwimmerParts(islands, gBox) {
  const { cx: midX, sx: W } = gBox;
  const labels = new Map();
  const body = [...islands].sort((a, b) => b.vol - a.vol)[0];
  labels.set(body, 'body');
  for (const isl of islands) {
    if (labels.has(isl)) continue;
    const xOff = Math.abs(isl.cx - midX);
    if (isl.cz < body.cz - body.sz * 0.30) {
      labels.set(isl, 'tail');
    } else if (xOff > Math.max(body.sx * 0.38, W * 0.16)) {
      labels.set(isl, isl.cx < midX ? 'wing_l' : 'wing_r');
    } else if (isl.cz > body.cz + body.sz * 0.32) {
      labels.set(isl, 'head');
    } else {
      labels.set(isl, 'body');
    }
  }
  return labels;
}

function assignDroneRotorParts(islands, gBox) {
  const { cx: midX, minY, sy: H, sx: W, sz: D } = gBox;
  const labels = new Map();

  // Thin horizontal disc/blade islands near top -> rotors!
  const rotors = [];
  for (const isl of islands) {
    const flatHoriz = isl.sy < Math.min(isl.sx, isl.sz) * 0.28 && isl.maxY > minY + H * 0.55;
    if (flatHoriz && Math.max(isl.sx, isl.sz) > Math.min(W, D) * 0.16) {
      rotors.push(isl);
    }
  }
  if (rotors.length === 1) {
    labels.set(rotors[0], 'main_rotor');
  } else if (rotors.length > 1) {
    rotors.forEach((r, idx) => {
      const side = r.cx < midX - 0.02 ? 'l' : (r.cx > midX + 0.02 ? 'r' : '');
      const fb = r.cz >= gBox.cz ? 'f' : 'r';
      labels.set(r, side ? `rotor_${fb}${side}` : `rotor_${idx + 1}`);
    });
  }

  // Body = largest non-rotor central island
  const rem = islands.filter((i) => !labels.has(i));
  const body = [...rem].sort((a, b) => b.vol - a.vol)[0];
  if (body) labels.set(body, 'body');

  for (const isl of rem) {
    if (labels.has(isl)) continue;
    const xOff = Math.abs(isl.cx - midX);
    if (isl.cy > (body?.maxY ?? minY + H * 0.5) - H * 0.08 && xOff < W * 0.25) {
      labels.set(isl, 'head');
    } else if (isl.cz > (body?.cz ?? gBox.cz) + (body?.sz ?? D) * 0.28 && isl.sz > isl.sx * 1.4 && xOff < W * 0.30) {
      labels.set(isl, 'cannon_barrel');
    } else if (xOff > Math.max((body?.sx ?? W * 0.4) * 0.44, W * 0.22) && isl.minY > minY + H * 0.15) {
      labels.set(isl, isl.cx < midX ? 'arm_l' : 'arm_r');
    } else if (isl.cz > (body?.cz ?? gBox.cz) + (body?.sz ?? D) * 0.25 && xOff < W * 0.25) {
      labels.set(isl, 'head');
    } else {
      labels.set(isl, 'body');
    }
  }
  return labels;
}

function assignTurretParts(islands, gBox) {
  const { cx: midX, minY, sy: H, sx: W, sz: D } = gBox;
  const labels = new Map();
  for (const isl of islands) {
    const yNorm = (isl.cy - minY) / Math.max(H, 1e-4);
    if (isl.minY <= minY + H * 0.08 && yNorm < 0.45) {
      labels.set(isl, 'base_plinth');
    } else if (isl.cz > gBox.cz + D * 0.16 && (isl.sz > isl.sx * 1.5 || isl.sz > D * 0.30)) {
      labels.set(isl, 'cannon_barrel');
    } else {
      labels.set(isl, 'turret_head');
    }
  }
  return labels;
}

function assignWheeledBotParts(islands, gBox) {
  const { cx: midX, minY, sy: H, sx: W, sz: D } = gBox;
  const labels = new Map();
  const body = [...islands].filter((i) => Math.abs(i.cx - midX) <= W * 0.22).sort((a, b) => b.vol - a.vol)[0]
    || [...islands].sort((a, b) => b.vol - a.vol)[0];
  labels.set(body, 'body');
  for (const isl of islands) {
    if (labels.has(isl)) continue;
    const xOff = Math.abs(isl.cx - midX);
    if (isl.minY <= minY + H * 0.12 && xOff > Math.max(body.sx * 0.35, W * 0.18) && isl.maxY < minY + H * 0.55) {
      const side = isl.cx < midX ? 'l' : 'r';
      const fb = isl.cz >= gBox.cz ? 'f' : 'r';
      // Distinguish individual wheels vs full-length tank tracks (tracks have sz >> sy)
      if (isl.sz > isl.sy * 1.8) labels.set(isl, 'body');
      else labels.set(isl, `wheel_${fb}${side}`);
    } else if (isl.cy > body.maxY - H * 0.08 && xOff < W * 0.28) {
      labels.set(isl, 'head');
    } else if (xOff > Math.max(body.sx * 0.45, W * 0.22) && isl.cy >= body.minY) {
      labels.set(isl, isl.cx < midX ? 'arm_l' : 'arm_r');
    } else {
      labels.set(isl, 'body');
    }
  }
  return labels;
}

function assignExoticCreatureParts(islands, gBox) {
  const { cx: midX, minY, sy: H, sx: W } = gBox;
  const labels = new Map();
  const body = [...islands].sort((a, b) => b.vol - a.vol)[0];
  labels.set(body, 'body');
  for (const isl of islands) {
    if (labels.has(isl)) continue;
    const xOff = Math.abs(isl.cx - midX);
    if (isl.minY >= body.maxY - H * 0.12 && xOff < W * 0.36) {
      labels.set(isl, 'head');
    } else if (xOff > W * 0.26) {
      labels.set(isl, isl.cx < midX ? 'arm_l' : 'arm_r');
    } else if (isl.cz > body.cz + body.sz * 0.25 && isl.cy > body.cy) {
      labels.set(isl, 'head');
    } else {
      labels.set(isl, 'body');
    }
  }
  return labels;
}

function assignBipedParts(islands, gBox, meta = {}, hasTail = false) {
  const { cx: midX, minY, maxY, sy: H, sx: W, sz: D } = gBox;
  const labels = new Map();
  const txt = `${meta.id || ''} ${meta.name || ''}`.toLowerCase();
  const mayHaveWings = /\b(?:demon|imp|gargoyle|angel|valkyrie|bat|fairy|harpy|phoenix|wraith)\b/.test(txt);

  // 1. Identify torso/body core: largest central island in mid-height yNorm in [0.25..0.82]
  let torso = null;
  let bestScore = -1;
  for (const isl of islands) {
    const xOff = Math.abs(isl.cx - midX) / Math.max(W, 1e-4);
    const yNorm = (isl.cy - minY) / Math.max(H, 1e-4);
    if (xOff > 0.28) continue;
    if (yNorm < 0.22 || yNorm > 0.84) continue;
    // Prefer broad central chest/torso (not a tiny visor or thin belt)
    const centralBonus = (1.3 - xOff * 2.4);
    const heightPref = 1.0 - Math.abs(yNorm - 0.56) * 0.9;
    const score = isl.vol * centralBonus * Math.max(0.2, heightPref);
    if (score > bestScore) { bestScore = score; torso = isl; }
  }
  if (!torso) torso = [...islands].sort((a, b) => b.vol - a.vol)[0];
  labels.set(torso, 'body');

  // Use torso centerline as symmetry axis so a wide weapon held on one side never shifts left/right detection!
  const symX = torso.cx;

  // If the "torso" literally spans the full height [minY..maxY] (like ghost-wraith robe), don't split legs out of it.
  const fullHeightRobe = (torso.minY <= minY + H * 0.08) && (torso.maxY >= maxY - H * 0.08);
  const torsoHalfW = Math.max(torso.sx * 0.48, Math.min(W * 0.22, torso.sx * 0.52));
  const hipCutY = fullHeightRobe ? minY - 1 : Math.max(torso.minY + H * 0.06, minY + H * 0.44);
  const neckCutY = fullHeightRobe ? maxY + 1 : Math.min(torso.maxY - H * 0.04, minY + H * 0.78);

  // 2. Tail (T-rex, tailed creatures): rear elongated island extending well behind torso
  if (hasTail) {
    for (const isl of islands) {
      if (labels.has(isl)) continue;
      if (Math.abs(isl.cx - symX) < torsoHalfW && isl.cz < torso.cz - torso.sz * 0.35) {
        labels.set(isl, 'tail');
      }
    }
  }

  // 3. Legs: paired left/right lower islands grounded under the hip/pelvis column!
  //    NEVER grab floating hands, glowing fists, or sword crossguards hanging laterally at arm X-offset!
  const legL = [];
  const legR = [];
  if (!fullHeightRobe) {
    const legCands = [];
    for (const isl of islands) {
      if (labels.has(isl)) continue;
      const xOff = Math.abs(isl.cx - symX);
      const touchesGround = isl.minY <= minY + H * 0.14;
      const isBelowWaist = isl.maxY <= torso.minY + H * 0.22 && isl.cy < torso.cy - H * 0.06;
      const insideHipWidth = xOff > Math.min(W * 0.02, torsoHalfW * 0.14) && xOff <= Math.max(torsoHalfW * 1.18, W * 0.36);
      if (touchesGround && isBelowWaist && insideHipWidth) {
        legCands.push(isl);
      }
    }
    const hasLeft = legCands.some((i) => i.cx < symX);
    const hasRight = legCands.some((i) => i.cx >= symX);
    if (hasLeft && hasRight) {
      for (const isl of legCands) {
        const side = isl.cx < symX ? 'leg_l' : 'leg_r';
        labels.set(isl, side);
        (side === 'leg_l' ? legL : legR).push(isl);
      }
      // Attach upper-thigh / knee segments stacked directly above a grounded leg inside the leg X column
      let grewLeg = true;
      while (grewLeg) {
        grewLeg = false;
        for (const isl of islands) {
          if (labels.has(isl)) continue;
          if (isl.maxY > torso.minY + H * 0.22 || isl.cy >= torso.cy - H * 0.06) continue;
          const xOff = Math.abs(isl.cx - symX);
          if (xOff > torsoHalfW * 1.08) continue;
          const sideList = isl.cx < symX ? legL : legR;
          const alignedAboveLeg = sideList.some((lg) => {
            const alignedX = Math.abs(isl.cx - lg.cx) <= Math.max(lg.sx * 0.55, torsoHalfW * 0.32);
            return alignedX && boxDist3(isl, lg) < H * 0.08;
          });
          if (alignedAboveLeg) {
            const side = isl.cx < symX ? 'leg_l' : 'leg_r';
            labels.set(isl, side);
            sideList.push(isl);
            grewLeg = true;
          }
        }
      }
    }
  }

  // 4. Head: central upper islands above torso top (plus neck/helmet/crest/horns/eyes)
  const headIslands = [];
  if (!fullHeightRobe) {
    for (const isl of islands) {
      if (labels.has(isl)) continue;
      const xOff = Math.abs(isl.cx - symX);
      // Must be horizontally centered over torso (so a tall sword/staff held at the side is NOT mislabeled head!)
      if (xOff <= Math.max(torsoHalfW * 0.86, W * 0.16) && isl.cy >= neckCutY && isl.minY >= torso.cy) {
        labels.set(isl, 'head');
        headIslands.push(isl);
      }
    }
  }
  // Attach eyes/horns/crest/ears/beak directly adjacent to head
  if (headIslands.length) {
    let grew = true;
    while (grew) {
      grew = false;
      for (const isl of islands) {
        if (labels.has(isl)) continue;
        const xOff = Math.abs(isl.cx - symX);
        if (xOff > Math.max(torsoHalfW * 1.05, W * 0.24)) continue;
        if (isl.cy < torso.maxY - H * 0.10) continue;
        if (headIslands.some((h) => boxDist3(isl, h) < H * 0.08)) {
          labels.set(isl, 'head');
          headIslands.push(isl);
          grew = true;
        }
      }
    }
  }

  // 5. Arms (and optional demon/gargoyle wings): lateral upper/mid islands outside torso core
  const armL = [];
  const armR = [];
  for (const isl of islands) {
    if (labels.has(isl)) continue;
    const xOff = Math.abs(isl.cx - symX);
    if (xOff > Math.max(torsoHalfW * 0.68, W * 0.14) && isl.cy >= hipCutY - H * 0.20) {
      if (mayHaveWings && isl.sz < Math.max(isl.sx, isl.sy) * 0.26 && isl.sx > torsoHalfW * 0.75) {
        labels.set(isl, isl.cx < symX ? 'wing_l' : 'wing_r');
      } else if (isl.maxZ <= torso.minZ + 0.01) {
        // Back-mounted gear/cape/pack behind the torso stays attached to body (not a detached arm)
        labels.set(isl, 'body');
      } else if (isl.cx < symX) {
        labels.set(isl, 'arm_l');
        armL.push(isl);
      } else {
        labels.set(isl, 'arm_r');
        armR.push(isl);
      }
    }
  }

  // 6. Iterative proximity flood-fill for hands, fists, sword hilts/crossguards, shields, weapon blades, belts & boots:
  //    Hands/fists/hilts hanging below waist height at arm X-offset MUST merge into arm_l / arm_r, NEVER leg_l / leg_r!
  const legOuterX = (legL.length || legR.length)
    ? Math.max(...[...legL, ...legR].map((lg) => Math.max(Math.abs(lg.minX - symX), Math.abs(lg.maxX - symX))))
    : torsoHalfW * 0.90;

  let grewRem = true;
  while (grewRem) {
    grewRem = false;
    for (const isl of islands) {
      if (labels.has(isl)) continue;
      const xOff = Math.abs(isl.cx - symX);
      // Central belt / buckle / chest emblem stays on torso
      if (xOff <= torsoHalfW * 0.65 && isl.cy >= torso.minY - H * 0.08 && isl.cy <= torso.maxY + H * 0.06) {
        labels.set(isl, 'body');
        grewRem = true;
        continue;
      }
      const dArmL = armL.length ? Math.min(...armL.map((a) => boxDist3(isl, a))) : Infinity;
      const dArmR = armR.length ? Math.min(...armR.map((a) => boxDist3(isl, a))) : Infinity;
      const dLegL = legL.length ? Math.min(...legL.map((l) => boxDist3(isl, l))) : Infinity;
      const dLegR = legR.length ? Math.min(...legR.map((l) => boxDist3(isl, l))) : Infinity;
      const dT = boxDist3(isl, torso);

      // Lateral islands outside the torso/leg column belong to the arm/weapon chain on their side!
      const isLeft = isl.cx < symX;
      const dSameArm = isLeft ? dArmL : dArmR;
      const dSameLeg = isLeft ? dLegL : dLegR;
      const outsideLegCol = xOff > Math.max(torsoHalfW * 0.90, legOuterX - 0.02);

      if (dSameArm < H * 0.14 && (outsideLegCol || dSameArm <= Math.min(dSameLeg, dT) + H * 0.03)) {
        const part = isLeft ? 'arm_l' : 'arm_r';
        labels.set(isl, part);
        (isLeft ? armL : armR).push(isl);
        grewRem = true;
      } else if (!outsideLegCol && dSameLeg < H * 0.08 && dSameLeg < dSameArm && dSameLeg < dT && isl.maxY <= torso.minY + H * 0.16) {
        const part = isLeft ? 'leg_l' : 'leg_r';
        labels.set(isl, part);
        (isLeft ? legL : legR).push(isl);
        grewRem = true;
      }
    }
  }

  // Final pass for any still-unassigned islands (e.g. distant weapon blade tip or floating pauldrons)
  for (const isl of islands) {
    if (labels.has(isl)) continue;
    const xOff = Math.abs(isl.cx - symX);
    const isLeft = isl.cx < symX;
    const dL = armL.length ? Math.min(...armL.map((a) => boxDist3(isl, a))) : Infinity;
    const dR = armR.length ? Math.min(...armR.map((a) => boxDist3(isl, a))) : Infinity;
    const dT = boxDist3(isl, torso);
    if (isLeft && dL < dR && (xOff > torsoHalfW * 0.85 || dL <= dT + H * 0.05)) {
      labels.set(isl, 'arm_l');
      armL.push(isl);
    } else if (!isLeft && dR <= dL && (xOff > torsoHalfW * 0.85 || dR <= dT + H * 0.05)) {
      labels.set(isl, 'arm_r');
      armR.push(isl);
    } else {
      labels.set(isl, 'body');
    }
  }

  return labels;
}

// ================================================================ Single-Island Watertight Mesh Spatial Fallback

function partitionSingleIslandByCentroid(prims, gBox, archetype) {
  const { cx: midX, minY, sy: H, sx: W, sz: D, cz: midZ } = gBox;
  const partTris = new Map();
  const push = (name, pi, t) => {
    let arr = partTris.get(name);
    if (!arr) { arr = []; partTris.set(name, arr); }
    arr.push({ pi, t });
  };

  for (let pi = 0; pi < prims.length; pi++) {
    const p = prims[pi];
    const idx = p.indices;
    const pos = p.pos;
    for (let t = 0; t + 2 < idx.length; t += 3) {
      const a = idx[t], b = idx[t + 1], c = idx[t + 2];
      const cx = (pos[a * 3] + pos[b * 3] + pos[c * 3]) / 3;
      const cy = (pos[a * 3 + 1] + pos[b * 3 + 1] + pos[c * 3 + 1]) / 3;
      const cz = (pos[a * 3 + 2] + pos[b * 3 + 2] + pos[c * 3 + 2]) / 3;
      const yN = (cy - minY) / Math.max(H, 1e-4);
      const xN = (cx - midX) / Math.max(W * 0.5, 1e-4);
      const zN = (cz - midZ) / Math.max(D * 0.5, 1e-4);

      let part = 'body';
      if (archetype === 'quadruped' || archetype === 'dragon') {
        if (yN < 0.36 && Math.abs(xN) > 0.16) {
          part = `leg_${zN >= 0 ? 'f' : 'r'}${xN < 0 ? 'l' : 'r'}`;
        } else if (zN > 0.42 && yN > 0.36) {
          part = 'head';
        } else if (zN < -0.52 && yN > 0.32) {
          part = 'tail';
        } else {
          part = 'body';
        }
      } else {
        // Biped spatial anatomical partition
        if (yN < 0.43) {
          part = xN < 0 ? 'leg_l' : 'leg_r';
        } else if (yN > 0.74 && Math.abs(xN) < 0.42) {
          part = 'head';
        } else if (Math.abs(xN) > 0.46) {
          part = xN < 0 ? 'arm_l' : 'arm_r';
        } else {
          part = 'body';
        }
      }
      push(part, pi, t);
    }
  }
  return partTris;
}

// ================================================================ Exact Anatomical Joint Pivot Computation

function computeJointPivot(partName, partBox, partIslands, bodyBox) {
  const cx = (partBox.minX + partBox.maxX) * 0.5;
  const cy = (partBox.minY + partBox.maxY) * 0.5;
  const cz = (partBox.minZ + partBox.maxZ) * 0.5;
  const sx = partBox.maxX - partBox.minX;
  const sy = partBox.maxY - partBox.minY;
  const sz = partBox.maxZ - partBox.minZ;
  const low = partName.toLowerCase();

  // Helper: pick the core anatomical limb island (closest to torso in X/Y) so a tall held sword/staff
  // never drags the shoulder pivot up to the sword tip!
  const pickCoreLimbBox = () => {
    if (!partIslands || partIslands.length <= 1 || !bodyBox) return partBox;
    const bodyCx = (bodyBox.minX + bodyBox.maxX) * 0.5;
    const bodyCy = (bodyBox.minY + bodyBox.maxY) * 0.5;
    const bodyCz = (bodyBox.minZ + bodyBox.maxZ) * 0.5;
    // Pick island closest to torso side (shoulder/hip connection) with reasonable thickness
    let best = partIslands[0];
    let bestD = Infinity;
    for (const isl of partIslands) {
      const dx = Math.abs(isl.cx - bodyCx);
      const dy = Math.abs(isl.cy - (low.startsWith('arm') ? bodyBox.maxY - (bodyBox.maxY - bodyBox.minY) * 0.25 : bodyBox.minY));
      const dz = Math.abs(isl.cz - bodyCz);
      const d = dx * 1.4 + dy * 1.2 + dz;
      if (d < bestD) { bestD = d; best = isl; }
    }
    return best;
  };

  if (low === 'body' || low === 'base_plinth') {
    return [cx, partBox.minY, cz];
  }
  if (low === 'head' || low === 'turret_head') {
    // Neck / turret ring pivot at bottom-center of head
    return [cx, partBox.minY + sy * 0.06, cz];
  }
  if (low.startsWith('arm_')) {
    const core = pickCoreLimbBox();
    const coreSy = core.maxY - core.minY;
    const side = low.endsWith('_l') ? -1 : 1;
    // Shoulder joint: inner-top of upper arm (clamped to torso upper shoulder band if torso exists)
    const py = bodyBox
      ? Math.min(core.maxY - coreSy * 0.12, bodyBox.maxY - (bodyBox.maxY - bodyBox.minY) * 0.10)
      : (core.maxY - coreSy * 0.14);
    const px = side < 0 ? core.maxX - (core.maxX - core.minX) * 0.25 : core.minX + (core.maxX - core.minX) * 0.25;
    const pz = (core.minZ + core.maxZ) * 0.5;
    return [px, py, pz];
  }
  if (low.startsWith('leg_')) {
    // Hip joint: top-center of leg (or inner-top for wide spider legs)
    const py = partBox.maxY - sy * 0.10;
    const px = sx > sy * 0.9 ? (cx < (bodyBox ? (bodyBox.minX + bodyBox.maxX) * 0.5 : 0) ? partBox.maxX - sx * 0.15 : partBox.minX + sx * 0.15) : cx;
    return [px, py, cz];
  }
  if (low.startsWith('wing_')) {
    // Wing root at inner X edge touching body; tall hanging flippers pivot near their upper shoulder!
    const side = low.endsWith('_l') ? -1 : 1;
    const px = side < 0 ? partBox.maxX : partBox.minX;
    const py = sy > sx * 1.25 ? partBox.maxY - sy * 0.14 : cy;
    return [px, py, cz];
  }
  if (low === 'tail') {
    // Tail root at forward-most Z edge touching body
    const pz = cz < (bodyBox ? (bodyBox.minZ + bodyBox.maxZ) * 0.5 : 0) ? partBox.maxZ : partBox.minZ;
    return [cx, cy, pz];
  }
  if (low.includes('rotor') || low.includes('wheel')) {
    // Spin right around its own shaft/axle center!
    return [cx, cy, cz];
  }
  if (low.includes('barrel') || low.includes('cannon')) {
    // Rear breech of cannon barrel
    return [cx, cy, partBox.minZ + sz * 0.15];
  }
  return [cx, cy, cz];
}

// ================================================================ Held-Weapon Child Node Split & Quadruped Leg Socket Seating

function rayBodyYRange(x, z, bodyTris, prims) {
  let minY = Infinity, maxY = -Infinity;
  for (const ref of bodyTris) {
    const p = prims[ref.pi];
    const ia = p.indices[ref.t], ib = p.indices[ref.t + 1], ic = p.indices[ref.t + 2];
    const ax = p.pos[ia * 3], ay = p.pos[ia * 3 + 1], az = p.pos[ia * 3 + 2];
    const bx = p.pos[ib * 3], by = p.pos[ib * 3 + 1], bz = p.pos[ib * 3 + 2];
    const cx = p.pos[ic * 3], cy = p.pos[ic * 3 + 1], cz = p.pos[ic * 3 + 2];
    const v0x = cx - ax, v0z = cz - az;
    const v1x = bx - ax, v1z = bz - az;
    const v2x = x - ax, v2z = z - az;
    const den = v0x * v1z - v1x * v0z;
    if (Math.abs(den) < 1e-9) continue;
    const inv = 1 / den;
    const u = (v2x * v1z - v1x * v2z) * inv;
    const v = (v0x * v2z - v2x * v0z) * inv;
    if (u >= -1e-4 && v >= -1e-4 && u + v <= 1 + 1e-4) {
      const y = ay + u * (cy - ay) + v * (by - ay);
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  return minY <= maxY ? { minY, maxY } : null;
}

function seatQuadrupedLegsIntoBody(partsSpec, prims, archetype, bodyBox) {
  if (archetype !== 'quadruped' && archetype !== 'dragon') return;
  const bodyPart = partsSpec.find((p) => p.name === 'body');
  if (!bodyPart || !bodyPart.tris.length) return;
  const bodyH = Math.max(1e-4, bodyBox.maxY - bodyBox.minY);
  const bodyCx = (bodyBox.minX + bodyBox.maxX) * 0.5;
  const bodyCz = (bodyBox.minZ + bodyBox.maxZ) * 0.5;

  for (const leg of partsSpec) {
    if (!leg.name.startsWith('leg_')) continue;
    const lb = leg.box;
    const legH = Math.max(1e-4, lb.maxY - lb.minY);
    const legCx = (lb.minX + lb.maxX) * 0.5;
    const legCz = (lb.minZ + lb.maxZ) * 0.5;
    // Probe vertical rays from the leg top footprint (center + slightly inward toward torso core)
    const probes = [
      [legCx, legCz],
      [legCx + (bodyCx - legCx) * 0.22, legCz + (bodyCz - legCz) * 0.18],
      [legCx + (bodyCx - legCx) * 0.35, legCz],
      [legCx, legCz + (bodyCz - legCz) * 0.28],
    ];
    let bellyY = Infinity, backY = -Infinity;
    for (const [qx, qz] of probes) {
      const hit = rayBodyYRange(qx, qz, bodyPart.tris, prims);
      if (hit) {
        if (hit.minY < bellyY) bellyY = hit.minY;
        if (hit.maxY > backY) backY = hit.maxY;
      }
    }
    if (!Number.isFinite(bellyY)) {
      bellyY = bodyBox.minY + bodyH * 0.24;
      backY = bodyBox.maxY - bodyH * 0.20;
    }
    // Only adjust legs whose top sits below or barely kisses the curved torso underside
    if (lb.maxY >= bellyY + bodyH * 0.12) continue;

    const targetTopY = Math.min(
      backY - bodyH * 0.14,
      Math.max(bellyY + bodyH * 0.16, bodyBox.minY + bodyH * 0.40),
    );
    if (targetTopY <= lb.maxY + 1e-4) continue;

    const dy = targetTopY - lb.maxY;
    const capThresh = lb.maxY - legH * 0.15;
    leg.transformVert = (x, y, z) => (
      y >= capThresh
        ? [x + (bodyCx - x) * 0.14, y + dy, z + (bodyCz - z) * 0.12]
        : [x, y, z]
    );
    leg.box = { ...lb, maxY: targetTopY };
    // Place the hip/shoulder pivot solidly inside the torso socket so WALK/ATTACK never exposes a gap
    leg.pivot = [
      legCx + (bodyCx - legCx) * 0.10,
      bellyY + (targetTopY - bellyY) * 0.55,
      legCz + (bodyCz - legCz) * 0.10,
    ];
  }
}

function splitHeldWeaponsFromArms(partsSpec, prims, gBox, bodyBox) {
  const H = Math.max(1e-4, gBox.sy);
  const bodyH = Math.max(1e-4, bodyBox.maxY - bodyBox.minY);
  const bodyCz = (bodyBox.minZ + bodyBox.maxZ) * 0.5;
  const addedWeapons = [];

  for (const arm of partsSpec) {
    if ((arm.name !== 'arm_r' && arm.name !== 'arm_l') || !arm.islands || arm.islands.length < 2) continue;
    const side = arm.name.endsWith('_l') ? -1 : 1;
    const shoulderX = side < 0 ? bodyBox.minX : bodyBox.maxX;
    const shoulderY = bodyBox.maxY - bodyH * 0.25;

    // 1. Identify core arm sleeve (island closest to torso shoulder with reasonable vertical height)
    let sleeve = null;
    let bestSleeveD = Infinity;
    for (const isl of arm.islands) {
      if (isl.maxY > bodyBox.maxY + H * 0.12) continue;
      const d = Math.abs(isl.cx - shoulderX) * 1.4 + Math.abs(isl.cy - shoulderY) * 1.2 + Math.abs(isl.cz - bodyCz);
      if (d < bestSleeveD) { bestSleeveD = d; sleeve = isl; }
    }
    if (!sleeve) continue;
    const sleeveH = Math.max(1e-4, sleeve.maxY - sleeve.minY);
    const sleeveSz = Math.max(1e-4, sleeve.maxZ - sleeve.minZ);

    // 2. Identify hand/forearm islands vertically aligned with the sleeve in Z (NOT forward-offset crossguards/weapons)
    const armCore = new Set([sleeve]);
    for (const isl of arm.islands) {
      if (isl === sleeve) continue;
      const zCentered = Math.abs(isl.cz - sleeve.cz) <= sleeveSz * 0.45;
      if (zCentered && isl.cy <= sleeve.cy && isl.maxY <= sleeve.maxY + 0.02) {
        armCore.add(isl);
      }
    }

    // 3. Seed upright tall held weapons: extends well ABOVE the arm sleeve AND held in front of the arm/hand
    //    (naturally excludes shoulder pauldrons centered over the shoulder, bare fists, shields, and forward arm cannons!)
    const weaponSet = new Set();
    for (const isl of arm.islands) {
      if (armCore.has(isl)) continue;
      if (isl.maxY > sleeve.maxY + sleeveH * 0.20 && isl.cz > sleeve.cz + sleeveSz * 0.25) {
        weaponSet.add(isl);
      }
    }
    if (!weaponSet.size) continue;

    // 4. Flood-fill adjacent weapon components (crossguards, hilts, wooden shafts, glowing orbs)
    let grew = true;
    while (grew) {
      grew = false;
      for (const isl of arm.islands) {
        if (armCore.has(isl) || weaponSet.has(isl)) continue;
        const dW = Math.min(...[...weaponSet].map((w) => boxDist3(isl, w)));
        if (dW < H * 0.10 || isl.minZ > sleeve.maxZ - 0.01) {
          weaponSet.add(isl);
          grew = true;
        }
      }
    }

    // Remaining non-weapon islands stay in armCore
    for (const isl of arm.islands) {
      if (!weaponSet.has(isl)) armCore.add(isl);
    }

    // 5. Find hand grip reference (lowest core island = hand, else bottom of sleeve)
    const coreArr = [...armCore];
    coreArr.sort((a, b) => a.minY - b.minY);
    const hand = coreArr[0];
    const handSz = Math.max(1e-4, hand.maxZ - hand.minZ);
    const gripX = hand.cx;
    const gripY = hand.cy;
    const gripZ = hand.maxZ - handSz * 0.20;

    // Measure weapon Z at hand height so we eliminate any floating air gap between hand and crossguard/shaft!
    const wepTris = [];
    for (const isl of weaponSet) for (const tr of isl.tris) wepTris.push({ pi: tr.pi, t: tr.t });
    let gripBandMinZ = Infinity, overallMinZ = Infinity;
    const yLo = hand.minY - hand.sy * 0.8, yHi = hand.maxY + hand.sy * 0.8;
    for (const ref of wepTris) {
      const p = prims[ref.pi];
      for (let k = 0; k < 3; k++) {
        const vi = p.indices[ref.t + k];
        const vy = p.pos[vi * 3 + 1], vz = p.pos[vi * 3 + 2];
        if (vz < overallMinZ) overallMinZ = vz;
        if (vy >= yLo && vy <= yHi && vz < gripBandMinZ) gripBandMinZ = vz;
      }
    }
    const refMinZ = Number.isFinite(gripBandMinZ) ? gripBandMinZ : overallMinZ;
    const shiftZ = refMinZ > gripZ ? (gripZ - refMinZ) : 0;

    // Update parent arm to hold only armCore triangles (sleeve + hand)
    const armTris = [];
    for (const isl of armCore) for (const tr of isl.tris) armTris.push({ pi: tr.pi, t: tr.t });
    arm.tris = armTris;
    arm.islands = coreArr;

    // Emit weapon_r / weapon_l as a child node of arm_r / arm_l pivoted right at the hand grip!
    const wBox = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity, minZ: Infinity, maxZ: -Infinity };
    for (const isl of weaponSet) {
      if (isl.minX < wBox.minX) wBox.minX = isl.minX;
      if (isl.maxX > wBox.maxX) wBox.maxX = isl.maxX;
      if (isl.minY < wBox.minY) wBox.minY = isl.minY;
      if (isl.maxY > wBox.maxY) wBox.maxY = isl.maxY;
      if (isl.minZ + shiftZ < wBox.minZ) wBox.minZ = isl.minZ + shiftZ;
      if (isl.maxZ + shiftZ > wBox.maxZ) wBox.maxZ = isl.maxZ + shiftZ;
    }
    addedWeapons.push({
      name: side < 0 ? 'weapon_l' : 'weapon_r',
      parent: arm.name,
      tris: wepTris,
      islands: [...weaponSet],
      pivot: [gripX, gripY, gripZ],
      box: wBox,
      transformVert: shiftZ !== 0 ? (x, y, z) => [x, y, z + shiftZ] : null,
    });
  }

  for (const w of addedWeapons) partsSpec.push(w);
}

// ================================================================ GLB 2.0 Re-Packer (Zero Loss, Plain Offline GLB)

function writeSegmentedGlb(srcJson, srcBin, prims, partsSpec) {
  const binChunks = [];
  let binLen = 0;
  const bufferViews = [];
  const accessors = [];

  const appendBin = (rawBuf, target) => {
    const buf = Buffer.isBuffer(rawBuf)
      ? rawBuf
      : Buffer.from(rawBuf.buffer, rawBuf.byteOffset, rawBuf.byteLength);
    const padded = pad4(buf, 0);
    const byteOffset = binLen;
    binChunks.push(padded);
    binLen += padded.length;
    const bvIdx = bufferViews.length;
    bufferViews.push({
      buffer: 0,
      byteOffset,
      byteLength: buf.length,
      ...(target ? { target } : {}),
    });
    return bvIdx;
  };

  // Preserve embedded images, textures, samplers, materials verbatim!
  const outImages = [];
  for (const im of srcJson.images || []) {
    if (im.bufferView !== undefined) {
      const sbv = srcJson.bufferViews[im.bufferView];
      const bytes = srcBin.subarray(sbv.byteOffset || 0, (sbv.byteOffset || 0) + sbv.byteLength);
      const newBv = appendBin(bytes);
      outImages.push({
        ...(im.name ? { name: im.name } : {}),
        bufferView: newBv,
        mimeType: im.mimeType || 'image/png',
      });
    } else if (im.uri) {
      outImages.push({ ...im });
    }
  }

  const meshes = [];
  const nodes = [];
  const partChildIndices = [];
  const nodeByName = new Map();

  for (const part of partsSpec) {
    const [px, py, pz] = part.pivot;
    const xform = part.transformVert || null;
    // Group triangles by source primitive index to preserve exact materials & attribute layouts!
    const byPrim = new Map();
    for (const ref of part.tris) {
      let list = byPrim.get(ref.pi);
      if (!list) { list = []; byPrim.set(ref.pi, list); }
      list.push(ref.t);
    }

    const gltfPrims = [];
    for (const [pi, tOffsets] of byPrim) {
      const srcP = prims[pi];
      const vRemap = new Map();
      const newPos = [];
      const newNorm = srcP.norm ? [] : null;
      const newUv0 = srcP.uv0 ? [] : null;
      const newUv1 = srcP.uv1 ? [] : null;
      const newCol = srcP.col ? [] : null;
      const newTan = srcP.tan ? [] : null;
      const newIdx = [];

      let minX = Infinity, maxX = -Infinity;
      let minY = Infinity, maxY = -Infinity;
      let minZ = Infinity, maxZ = -Infinity;

      const copyVert = (oldV) => {
        let nv = vRemap.get(oldV);
        if (nv !== undefined) return nv;
        nv = newPos.length / 3;
        vRemap.set(oldV, nv);
        let wx = srcP.pos[oldV * 3], wy = srcP.pos[oldV * 3 + 1], wz = srcP.pos[oldV * 3 + 2];
        if (xform) { [wx, wy, wz] = xform(wx, wy, wz); }
        const lx = wx - px;
        const ly = wy - py;
        const lz = wz - pz;
        newPos.push(lx, ly, lz);
        if (lx < minX) minX = lx; if (lx > maxX) maxX = lx;
        if (ly < minY) minY = ly; if (ly > maxY) maxY = ly;
        if (lz < minZ) minZ = lz; if (lz > maxZ) maxZ = lz;
        if (newNorm) newNorm.push(srcP.norm[oldV * 3], srcP.norm[oldV * 3 + 1], srcP.norm[oldV * 3 + 2]);
        if (newUv0) newUv0.push(srcP.uv0[oldV * 2], srcP.uv0[oldV * 2 + 1]);
        if (newUv1) newUv1.push(srcP.uv1[oldV * 2], srcP.uv1[oldV * 2 + 1]);
        if (newCol) {
          const cc = srcP.colComps;
          for (let c = 0; c < cc; c++) newCol.push(srcP.col[oldV * cc + c]);
        }
        if (newTan) newTan.push(srcP.tan[oldV * 4], srcP.tan[oldV * 4 + 1], srcP.tan[oldV * 4 + 2], srcP.tan[oldV * 4 + 3]);
        return nv;
      };

      for (const t of tOffsets) {
        newIdx.push(
          copyVert(srcP.indices[t]),
          copyVert(srcP.indices[t + 1]),
          copyVert(srcP.indices[t + 2]),
        );
      }

      const vCount = newPos.length / 3;
      if (vCount === 0 || newIdx.length === 0) continue;

      const attrs = {};
      const posArr = new Float32Array(newPos);
      attrs.POSITION = accessors.length;
      accessors.push({
        bufferView: appendBin(posArr, 34962),
        componentType: 5126,
        count: vCount,
        type: 'VEC3',
        min: [minX, minY, minZ],
        max: [maxX, maxY, maxZ],
      });
      if (newNorm) {
        attrs.NORMAL = accessors.length;
        accessors.push({ bufferView: appendBin(new Float32Array(newNorm), 34962), componentType: 5126, count: vCount, type: 'VEC3' });
      }
      if (newUv0) {
        attrs.TEXCOORD_0 = accessors.length;
        accessors.push({ bufferView: appendBin(new Float32Array(newUv0), 34962), componentType: 5126, count: vCount, type: 'VEC2' });
      }
      if (newUv1) {
        attrs.TEXCOORD_1 = accessors.length;
        accessors.push({ bufferView: appendBin(new Float32Array(newUv1), 34962), componentType: 5126, count: vCount, type: 'VEC2' });
      }
      if (newCol) {
        attrs.COLOR_0 = accessors.length;
        accessors.push({
          bufferView: appendBin(new Float32Array(newCol), 34962),
          componentType: 5126,
          count: vCount,
          type: srcP.colComps === 4 ? 'VEC4' : 'VEC3',
        });
      }
      if (newTan) {
        attrs.TANGENT = accessors.length;
        accessors.push({ bufferView: appendBin(new Float32Array(newTan), 34962), componentType: 5126, count: vCount, type: 'VEC4' });
      }

      const useU32 = vCount > 65535;
      const idxArr = useU32 ? new Uint32Array(newIdx) : new Uint16Array(newIdx);
      const idxAcc = accessors.length;
      accessors.push({
        bufferView: appendBin(idxArr, 34963),
        componentType: useU32 ? 5125 : 5123,
        count: idxArr.length,
        type: 'SCALAR',
      });

      gltfPrims.push({
        attributes: attrs,
        indices: idxAcc,
        ...(srcP.material !== undefined ? { material: srcP.material } : {}),
      });
    }

    if (!gltfPrims.length) continue;
    const meshIdx = meshes.length;
    meshes.push({ name: part.name, primitives: gltfPrims });
    const nodeIdx = nodes.length;
    const parentRec = part.parent ? nodeByName.get(part.parent) : null;
    const tx = parentRec ? px - parentRec.pivot[0] : px;
    const ty = parentRec ? py - parentRec.pivot[1] : py;
    const tz = parentRec ? pz - parentRec.pivot[2] : pz;
    const hasT = Math.abs(tx) > 1e-6 || Math.abs(ty) > 1e-6 || Math.abs(tz) > 1e-6;
    nodes.push({
      name: part.name,
      mesh: meshIdx,
      ...(hasT ? { translation: [Number(tx.toFixed(6)), Number(ty.toFixed(6)), Number(tz.toFixed(6))] } : {}),
    });
    nodeByName.set(part.name, { nodeIdx, pivot: [px, py, pz] });
    if (parentRec) {
      const pNode = nodes[parentRec.nodeIdx];
      if (!pNode.children) pNode.children = [];
      pNode.children.push(nodeIdx);
    } else {
      partChildIndices.push(nodeIdx);
    }
  }

  // Filter out any blocked extensions (should already be clean)
  const safeExts = (arr) => (Array.isArray(arr) ? arr.filter((e) => e === 'EXT_texture_webp' || e === 'KHR_materials_unlit' || e.startsWith('KHR_materials_')) : []);
  const extUsed = safeExts(srcJson.extensionsUsed);
  const extReq = (srcJson.extensionsRequired || []).filter((e) => e === 'EXT_texture_webp' || e === 'KHR_materials_unlit');

  const outJson = {
    asset: { version: '2.0', generator: 'OpenAssets segment-characters.mjs' },
    scene: 0,
    scenes: [{ nodes: partChildIndices }],
    nodes,
    meshes,
    ...(srcJson.materials?.length ? { materials: srcJson.materials } : {}),
    ...(srcJson.textures?.length ? { textures: srcJson.textures } : {}),
    ...(outImages.length ? { images: outImages } : {}),
    ...(srcJson.samplers?.length ? { samplers: srcJson.samplers } : {}),
    ...(extUsed.length ? { extensionsUsed: extUsed } : {}),
    ...(extReq.length ? { extensionsRequired: extReq } : {}),
    accessors,
    bufferViews,
    buffers: [{ byteLength: binLen }],
  };

  const jsonBuf = pad4(Buffer.from(JSON.stringify(outJson), 'utf8'), 0x20);
  const binBuf = Buffer.concat(binChunks);
  const totalLen = 12 + 8 + jsonBuf.length + 8 + binBuf.length;

  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(totalLen, 8);
  const jsonHdr = Buffer.alloc(8);
  jsonHdr.writeUInt32LE(jsonBuf.length, 0);
  jsonHdr.writeUInt32LE(0x4e4f534a, 4);
  const binHdr = Buffer.alloc(8);
  binHdr.writeUInt32LE(binBuf.length, 0);
  binHdr.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([header, jsonHdr, jsonBuf, binHdr, binBuf]);
}

// ================================================================ Main Segmentation API

export function segmentGlbBuffer(buf, meta = {}) {
  const art = inspectGlbArticulation(buf);
  if (art.alreadyArticulated && !meta.force) {
    return { skipped: true, reason: 'already-articulated', parts: art.namedArticulated, buffer: buf };
  }

  const { json, bin } = parseGlbChunks(buf);
  const prims = extractWorldPrimitives(json, bin);
  if (!prims.length) return { skipped: true, reason: 'no-geometry', parts: [], buffer: buf };

  const { islands, gBox, totalTris } = buildWeldedIslands(prims);
  const archetype = meta.archetype || classifyArchetype(meta, islands, gBox);

  let groupedTris = new Map(); // partName -> { tris: [{pi, t}], islands: [] }

  if (islands.length >= 2) {
    let islandLabels;
    const txt = `${meta.id || ''} ${meta.name || ''}`.toLowerCase();
    if (archetype === 'quadruped') {
      islandLabels = assignQuadrupedParts(islands, gBox, false, /\bartillery\b/.test(txt));
    } else if (archetype === 'dragon') {
      islandLabels = assignQuadrupedParts(islands, gBox, true, false);
    } else if (archetype === 'arachnid') {
      islandLabels = assignArachnidParts(islands, gBox);
    } else if (archetype === 'bird_flyer') {
      islandLabels = assignBirdFlyerParts(islands, gBox);
    } else if (archetype === 'swimmer') {
      islandLabels = assignSwimmerParts(islands, gBox);
    } else if (archetype === 'drone_rotor') {
      islandLabels = assignDroneRotorParts(islands, gBox);
    } else if (archetype === 'turret') {
      islandLabels = assignTurretParts(islands, gBox);
    } else if (archetype === 'wheeled_bot') {
      islandLabels = assignWheeledBotParts(islands, gBox);
    } else if (archetype === 'creature_exotic') {
      islandLabels = assignExoticCreatureParts(islands, gBox);
    } else {
      islandLabels = assignBipedParts(islands, gBox, meta, archetype === 'biped_tailed');
    }

    for (const isl of islands) {
      const pName = islandLabels.get(isl) || 'body';
      let entry = groupedTris.get(pName);
      if (!entry) { entry = { tris: [], islands: [] }; groupedTris.set(pName, entry); }
      entry.islands.push(isl);
      for (const tr of isl.tris) entry.tris.push({ pi: tr.pi, t: tr.t });
    }
  } else {
    // Watertight single-island sculpted character fallback
    const split = partitionSingleIslandByCentroid(prims, gBox, archetype);
    for (const [pName, tris] of split) {
      groupedTris.set(pName, { tris, islands: [] });
    }
  }

  // If island clustering collapsed everything into 1 bucket, fall back to spatial partition
  if (groupedTris.size < 2) {
    const split = partitionSingleIslandByCentroid(prims, gBox, archetype);
    if (split.size >= 2) {
      groupedTris = new Map();
      for (const [pName, tris] of split) groupedTris.set(pName, { tris, islands: [] });
    } else {
      return { skipped: true, reason: 'cannot-segment', parts: [...groupedTris.keys()], buffer: buf };
    }
  }

  // Compute bounding box for each part so we can place exact joint pivots
  const partBoxes = new Map();
  for (const [pName, entry] of groupedTris) {
    const b = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity, minZ: Infinity, maxZ: -Infinity };
    for (const ref of entry.tris) {
      const p = prims[ref.pi];
      for (let k = 0; k < 3; k++) {
        const vi = p.indices[ref.t + k];
        const x = p.pos[vi * 3], y = p.pos[vi * 3 + 1], z = p.pos[vi * 3 + 2];
        if (x < b.minX) b.minX = x; if (x > b.maxX) b.maxX = x;
        if (y < b.minY) b.minY = y; if (y > b.maxY) b.maxY = y;
        if (z < b.minZ) b.minZ = z; if (z > b.maxZ) b.maxZ = z;
      }
    }
    partBoxes.set(pName, b);
  }
  const bodyBox = partBoxes.get('body') || partBoxes.get('turret_head') || gBox;

  // Deterministic canonical part ordering
  const orderRank = (n) => {
    if (n === 'body' || n === 'base_plinth') return 0;
    if (n === 'head' || n === 'turret_head') return 1;
    if (n.startsWith('arm_')) return 2;
    if (n.startsWith('leg_')) return 3;
    if (n.startsWith('wing_')) return 4;
    if (n === 'tail') return 5;
    if (n.includes('rotor')) return 6;
    if (n.includes('wheel')) return 7;
    if (n.includes('barrel') || n.includes('cannon')) return 8;
    return 9;
  };
  const partNames = [...groupedTris.keys()].sort((a, b) => orderRank(a) - orderRank(b) || (a < b ? -1 : 1));
  const partsSpec = partNames.map((name) => {
    const entry = groupedTris.get(name);
    const box = partBoxes.get(name);
    const pivot = computeJointPivot(name, box, entry.islands, bodyBox);
    return { name, tris: entry.tris, islands: entry.islands, pivot, box };
  });

  // Shared anatomical post-passes:
  // 1. Seat gapped quadruped legs into curved torso underside so IDLE/WALK/ATTACK never expose floating legs
  seatQuadrupedLegsIntoBody(partsSpec, prims, archetype, bodyBox);
  // 2. Split upright held weapons into hand-pivoted child nodes seated directly inside the hand (zero grip gap)
  splitHeldWeaponsFromArms(partsSpec, prims, gBox, bodyBox);

  const outBuf = writeSegmentedGlb(json, bin, prims, partsSpec);
  const compatErrs = checkGlbBuffer(outBuf, meta.id || 'segmented.glb');
  if (compatErrs.length) {
    throw new Error(`Segmented GLB failed offline compat: ${compatErrs.join('; ')}`);
  }

  // Verify triangle count preservation
  const verifyTris = partsSpec.reduce((s, p) => s + p.tris.length, 0);
  if (verifyTris !== totalTris) {
    throw new Error(`Triangle count mismatch for ${meta.id}: ${verifyTris} != ${totalTris}`);
  }

  const finalNames = partsSpec.map((p) => p.name);
  return {
    skipped: false,
    archetype,
    islands: islands.length,
    triangles: totalTris,
    parts: finalNames,
    pivots: Object.fromEntries(partsSpec.map((p) => [p.name, p.pivot.map((v) => Number(v.toFixed(4)))])),
    meshes: finalNames.length,
    bytes: outBuf.length,
    sha256: sha256(outBuf),
    buffer: outBuf,
  };
}

// ================================================================ CLI Entrypoint

function shouldSegmentAsset(packId, asset) {
  const slug = asset.id.split('/')[1] || '';
  if (STATIC_SKIP_RE.test(slug)) return false;
  if (packId === 'wave10-3d-space-mechs' && !/^mech-/.test(slug)) return false;
  return true;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const flag = (name, def = null) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : def;
  };
  const repoRoot = resolve(flag('--repo', fileURLToPath(new URL('../', import.meta.url))));
  const srcRoot = resolve(flag('--src', process.env.OPENASSETS_SRC || repoRoot));
  const outRoot = resolve(flag('--out', process.env.OPENASSETS_OUT || join(repoRoot, '.segmented-out')));
  const packsArg = flag('--packs', DEFAULT_CHARACTER_PACKS.join(','));
  const targetPacks = new Set(packsArg.split(',').map((s) => s.trim()).filter(Boolean));
  const updateCatalog = args.includes('--update-catalog');
  const dryRun = args.includes('--dry-run');
  const manifestPath = flag('--manifest', join(outRoot, 'manifest.json'));

  const packFiles = readPackFiles(repoRoot, (id) => targetPacks.has(id));
  const manifest = {
    generatedAt: new Date().toISOString(),
    generator: 'OpenAssets/tools/segment-characters.mjs',
    srcRoot,
    outRoot,
    convertedCount: 0,
    skippedCount: 0,
    items: [],
  };

  for (const { pack, assets } of packFiles) {
    let packChanged = false;
    const nextAssets = assets.map((asset) => {
      if ((asset.type || pack.type) !== 'model' && asset.format !== 'glb') return asset;
      if (!shouldSegmentAsset(pack.id, asset)) {
        manifest.skippedCount++;
        return asset;
      }
      const rel = asset.localPath || `generated/${pack.id}/model/${asset.id.split('/')[1]}.glb`;
      const srcPath = join(srcRoot, rel);
      if (!existsSync(srcPath)) {
        manifest.skippedCount++;
        return asset;
      }
      const origBuf = readFileSync(srcPath);
      const res = segmentGlbBuffer(origBuf, { id: asset.id, name: asset.name, tags: asset.tags });
      if (res.skipped) {
        manifest.skippedCount++;
        return asset;
      }
      const slug = asset.id.split('/')[1];
      const dstPath = join(outRoot, pack.id, `${slug}.glb`);
      if (!dryRun) {
        mkdirSync(dirname(dstPath), { recursive: true });
        writeFileSync(dstPath, res.buffer);
      }
      manifest.convertedCount++;
      manifest.items.push({
        id: asset.id,
        pack: pack.id,
        slug,
        name: asset.name,
        archetype: res.archetype,
        islands: res.islands,
        triangles: res.triangles,
        parts: res.parts,
        meshes: res.meshes,
        origBytes: origBuf.length,
        bytes: res.bytes,
        sha256: res.sha256,
        localPath: rel,
        stagedPath: dstPath,
      });
      packChanged = true;
      return {
        ...asset,
        bytes: res.bytes,
        sha256: res.sha256,
        meshes: res.meshes,
      };
    });

    if (updateCatalog && packChanged && !dryRun) {
      writePackFile(repoRoot, pack, nextAssets);
    }
  }

  if (!dryRun) {
    mkdirSync(dirname(manifestPath), { recursive: true });
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  }
  console.log(`Segmented ${manifest.convertedCount} character/creature GLBs (${manifest.skippedCount} skipped) across ${packFiles.length} packs.`);
  for (const it of manifest.items.slice(0, 25)) {
    console.log(`  ${it.id.padEnd(56)} [${it.archetype.padEnd(12)}] -> ${it.parts.join(', ')}`);
  }
  if (manifest.items.length > 25) console.log(`  ... +${manifest.items.length - 25} more (see ${manifestPath})`);
}
