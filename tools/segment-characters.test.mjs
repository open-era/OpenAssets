import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, readFileSync } from 'node:fs';
import { checkGlbBuffer } from './catalog.mjs';
import { inspectGlbArticulation, parseGlbChunks, segmentGlbBuffer } from './segment-characters.mjs';

function pad4(buf, padByte = 0) {
  const rem = buf.length % 4;
  return rem ? Buffer.concat([buf, Buffer.alloc(4 - rem, padByte)]) : buf;
}

function makeBox(wx, hy, dz, cx, cy, cz) {
  const hx = wx / 2, hh = hy / 2, hd = dz / 2;
  const faces = [
    { n: [0, 0, 1], v: [[-hx, -hh, hd], [hx, -hh, hd], [hx, hh, hd], [-hx, hh, hd]] },
    { n: [0, 0, -1], v: [[hx, -hh, -hd], [-hx, -hh, -hd], [-hx, hh, -hd], [hx, hh, -hd]] },
    { n: [1, 0, 0], v: [[hx, -hh, hd], [hx, -hh, -hd], [hx, hh, -hd], [hx, hh, hd]] },
    { n: [-1, 0, 0], v: [[-hx, -hh, -hd], [-hx, -hh, hd], [-hx, hh, hd], [-hx, hh, -hd]] },
    { n: [0, 1, 0], v: [[-hx, hh, hd], [hx, hh, hd], [hx, hh, -hd], [-hx, hh, -hd]] },
    { n: [0, -1, 0], v: [[-hx, -hh, -hd], [hx, -hh, -hd], [hx, -hh, hd], [-hx, -hh, hd]] },
  ];
  const pos = [], norm = [], uv = [], idx = [];
  let vi = 0;
  for (const f of faces) {
    for (let k = 0; k < 4; k++) {
      pos.push(f.v[k][0] + cx, f.v[k][1] + cy, f.v[k][2] + cz);
      norm.push(...f.n);
    }
    uv.push(0, 1, 1, 1, 1, 0, 0, 0);
    idx.push(vi, vi + 1, vi + 2, vi, vi + 2, vi + 3);
    vi += 4;
  }
  return { pos, norm, uv, idx };
}

function makeMergedGlb(boxes) {
  const pos = [], norm = [], uv = [], idx = [];
  for (const b of boxes) {
    const base = pos.length / 3;
    pos.push(...b.pos); norm.push(...b.norm); uv.push(...b.uv);
    for (const k of b.idx) idx.push(k + base);
  }
  const posArr = new Float32Array(pos);
  const normArr = new Float32Array(norm);
  const uvArr = new Float32Array(uv);
  const idxArr = new Uint16Array(idx);
  let minX = 1e9, maxX = -1e9, minY = 1e9, maxY = -1e9, minZ = 1e9, maxZ = -1e9;
  for (let i = 0; i < posArr.length; i += 3) {
    minX = Math.min(minX, posArr[i]); maxX = Math.max(maxX, posArr[i]);
    minY = Math.min(minY, posArr[i + 1]); maxY = Math.max(maxY, posArr[i + 1]);
    minZ = Math.min(minZ, posArr[i + 2]); maxZ = Math.max(maxZ, posArr[i + 2]);
  }
  const chunks = [];
  let binLen = 0;
  const bvs = [];
  const pushBin = (typed, target) => {
    const raw = Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength);
    const p = pad4(raw);
    const byteOffset = binLen;
    chunks.push(p);
    binLen += p.length;
    const i = bvs.length;
    bvs.push({ buffer: 0, byteOffset, byteLength: raw.length, target });
    return i;
  };
  const accs = [
    { bufferView: pushBin(posArr, 34962), componentType: 5126, count: posArr.length / 3, type: 'VEC3', min: [minX, minY, minZ], max: [maxX, maxY, maxZ] },
    { bufferView: pushBin(normArr, 34962), componentType: 5126, count: normArr.length / 3, type: 'VEC3' },
    { bufferView: pushBin(uvArr, 34962), componentType: 5126, count: uvArr.length / 2, type: 'VEC2' },
    { bufferView: pushBin(idxArr, 34963), componentType: 5123, count: idxArr.length, type: 'SCALAR' },
  ];
  const gltf = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: 'solid_mesh', mesh: 0 }],
    meshes: [{ name: 'solid_mesh', primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 }, indices: 3, material: 0 }] }],
    materials: [{ name: 'steel', pbrMetallicRoughness: { baseColorFactor: [0.6, 0.7, 0.8, 1], metallicFactor: 0.85, roughnessFactor: 0.3 } }],
    accessors: accs,
    bufferViews: bvs,
    buffers: [{ byteLength: binLen }],
  };
  const jBuf = pad4(Buffer.from(JSON.stringify(gltf), 'utf8'), 0x20);
  const bBuf = Buffer.concat(chunks);
  const hdr = Buffer.alloc(12);
  hdr.writeUInt32LE(0x46546c67, 0); hdr.writeUInt32LE(2, 4); hdr.writeUInt32LE(12 + 8 + jBuf.length + 8 + bBuf.length, 8);
  const jh = Buffer.alloc(8); jh.writeUInt32LE(jBuf.length, 0); jh.writeUInt32LE(0x4e4f534a, 4);
  const bh = Buffer.alloc(8); bh.writeUInt32LE(bBuf.length, 0); bh.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([hdr, jh, jBuf, bh, bBuf]);
}

test('segmentGlbBuffer splits single-mesh humanoid into named parts with exact joint pivots, ground contact, UVs, and idempotency', () => {
  const glb = makeMergedGlb([
    makeBox(0.56, 0.68, 0.34, 0, 1.04, 0),       // torso
    makeBox(0.38, 0.40, 0.38, 0, 1.58, 0),       // head
    makeBox(0.18, 0.58, 0.18, -0.40, 1.04, 0),   // arm_l
    makeBox(0.18, 0.58, 0.18, 0.40, 1.04, 0),    // arm_r
    makeBox(0.06, 0.90, 0.04, 0.48, 1.24, 0.15), // tall sword held in arm_r!
    makeBox(0.20, 0.70, 0.22, -0.16, 0.35, 0),   // leg_l
    makeBox(0.20, 0.70, 0.22, 0.16, 0.35, 0),    // leg_r
  ]);

  const res = segmentGlbBuffer(glb, { id: 'test/hero-knight', name: 'Hero knight' });
  assert.equal(res.skipped, false);
  assert.deepEqual(res.parts, ['body', 'head', 'arm_l', 'arm_r', 'leg_l', 'leg_r', 'weapon_r']);
  assert.equal(res.triangles, 7 * 12);
  assert.deepEqual(checkGlbBuffer(res.buffer, 'hero-knight.glb'), []);

  // Verify arm_r shoulder pivot is near shoulder (~1.25), NOT dragged up to sword tip (1.69)!
  assert.ok(res.pivots.arm_r[1] > 1.10 && res.pivots.arm_r[1] < 1.38, `arm_r pivot y should be at shoulder, got ${res.pivots.arm_r[1]}`);
  // Verify world-space minY stays on y=0.000 (accumulating parent translations for child weapon nodes)
  const { json } = parseGlbChunks(res.buffer);
  const parentOf = new Map();
  json.nodes.forEach((nd, pi) => { for (const ci of nd.children || []) parentOf.set(ci, pi); });
  const worldOffset = (ni) => {
    let x = 0, y = 0, z = 0, cur = ni;
    while (cur !== undefined) {
      const t = json.nodes[cur].translation;
      if (t) { x += t[0]; y += t[1]; z += t[2]; }
      cur = parentOf.get(cur);
    }
    return [x, y, z];
  };
  let minY = Infinity;
  for (let ni = 0; ni < json.nodes.length; ni++) {
    const nd = json.nodes[ni];
    const [, ty] = worldOffset(ni);
    const acc = json.accessors[json.meshes[nd.mesh].primitives[0].attributes.POSITION];
    minY = Math.min(minY, acc.min[1] + ty);
    assert.ok(json.meshes[nd.mesh].primitives[0].attributes.TEXCOORD_0 !== undefined, 'UVs preserved');
    assert.ok(json.meshes[nd.mesh].primitives[0].attributes.NORMAL !== undefined, 'normals preserved');
  }
  assert.ok(Math.abs(minY) < 1e-4, `ground contact preserved, got minY=${minY}`);

  // Idempotent on second run
  const art = inspectGlbArticulation(res.buffer);
  assert.equal(art.alreadyArticulated, true);
  const second = segmentGlbBuffer(res.buffer, { id: 'test/hero-knight', name: 'Hero knight' });
  assert.equal(second.skipped, true);
  assert.equal(second.reason, 'already-articulated');
});

test('segmentGlbBuffer splits single-mesh quadruped into head, body, tail, and 4 legs', () => {
  const glb = makeMergedGlb([
    makeBox(0.54, 0.44, 1.12, 0, 0.72, 0),       // body
    makeBox(0.36, 0.34, 0.38, 0, 0.96, 0.70),    // head
    makeBox(0.14, 0.16, 0.56, 0, 0.84, -0.80),   // tail
    makeBox(0.14, 0.54, 0.15, -0.22, 0.27, 0.42),
    makeBox(0.14, 0.54, 0.15, 0.22, 0.27, 0.42),
    makeBox(0.15, 0.54, 0.17, -0.22, 0.27, -0.40),
    makeBox(0.15, 0.54, 0.17, 0.22, 0.27, -0.40),
  ]);
  const res = segmentGlbBuffer(glb, { id: 'test/wolf-timber', name: 'Timber wolf' });
  assert.equal(res.skipped, false);
  assert.deepEqual(res.parts, ['body', 'head', 'leg_fl', 'leg_fr', 'leg_rl', 'leg_rr', 'tail']);
  assert.equal(res.triangles, 7 * 12);
});

test('segmentGlbBuffer falls back to spatial partition on watertight single-island character meshes', () => {
  // Single monolithic tall box (1 island)
  const glb = makeMergedGlb([makeBox(0.8, 1.8, 0.4, 0, 0.9, 0)]);
  const res = segmentGlbBuffer(glb, { id: 'test/monolith-bot', name: 'Robot' });
  assert.equal(res.skipped, false);
  assert.ok(res.parts.length >= 2, `spatial fallback splits single-island mesh, got ${res.parts.join(',')}`);
  assert.equal(res.triangles, 12);
});

test('segmentGlbBuffer assigns low-hanging hands, magma fists, and sword crossguards to arm_l/arm_r, NEVER leg_l/leg_r', () => {
  const glb = makeMergedGlb([
    makeBox(0.50, 0.65, 0.30, 0, 1.02, 0),       // torso: Y=[0.70..1.35], X=[-0.25..0.25]
    makeBox(0.32, 0.32, 0.32, 0, 1.54, 0),       // head:  Y=[1.38..1.70]
    makeBox(0.16, 0.70, 0.16, -0.15, 0.35, 0),   // leg_l: Y=[0.00..0.70], X=[-0.23..-0.07]
    makeBox(0.16, 0.70, 0.16,  0.15, 0.35, 0),   // leg_r: Y=[0.00..0.70], X=[0.07..0.23]
    makeBox(0.16, 0.56, 0.16, -0.38, 1.02, 0),   // arm_l sleeve: Y=[0.74..1.30], X=[-0.46..-0.30]
    makeBox(0.16, 0.56, 0.16,  0.38, 1.02, 0),   // arm_r sleeve: Y=[0.74..1.30], X=[0.30..0.46]
    // Floating hands & sword crossguard hanging BELOW torso.minY (0.70) at arm X-offset (±0.38)!
    makeBox(0.14, 0.14, 0.14, -0.38, 0.64, 0),   // left hand/fist: Y=[0.57..0.71]
    makeBox(0.14, 0.14, 0.14,  0.38, 0.64, 0),   // right hand/fist: Y=[0.57..0.71]
    makeBox(0.22, 0.06, 0.06,  0.42, 0.68, 0.14),// sword crossguard slightly in front of right hand: Y=[0.65..0.71], Z=[0.11..0.17]
    makeBox(0.05, 0.85, 0.05,  0.42, 1.12, 0.14),// sword blade rising above crossguard: Y=[0.70..1.55]
  ]);
  const res = segmentGlbBuffer(glb, { id: 'test/hero-paladin', name: 'Hero Paladin' });
  assert.equal(res.skipped, false);
  const { json } = parseGlbChunks(res.buffer);
  const parentOf = new Map();
  json.nodes.forEach((nd, pi) => { for (const ci of nd.children || []) parentOf.set(ci, pi); });
  const worldBoundsOf = (nodeName) => {
    const ni = json.nodes.findIndex((n) => n.name === nodeName);
    assert.ok(ni >= 0, `missing node ${nodeName}`);
    let tx = 0, ty = 0, tz = 0, cur = ni;
    while (cur !== undefined) {
      const t = json.nodes[cur].translation;
      if (t) { tx += t[0]; ty += t[1]; tz += t[2]; }
      cur = parentOf.get(cur);
    }
    const m = json.meshes[json.nodes[ni].mesh];
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const pr of m.primitives) {
      const acc = json.accessors[pr.attributes.POSITION];
      minX = Math.min(minX, acc.min[0] + tx); maxX = Math.max(maxX, acc.max[0] + tx);
      minY = Math.min(minY, acc.min[1] + ty); maxY = Math.max(maxY, acc.max[1] + ty);
      minZ = Math.min(minZ, acc.min[2] + tz); maxZ = Math.max(maxZ, acc.max[2] + tz);
    }
    return { minX, maxX, minY, maxY, minZ, maxZ };
  };
  const legL = worldBoundsOf('leg_l');
  const legR = worldBoundsOf('leg_r');
  const armL = worldBoundsOf('arm_l');
  const armR = worldBoundsOf('arm_r');
  const wepR = worldBoundsOf('weapon_r');
  // Legs must NEVER steal hand/crossguard geometry from the arm X-column!
  assert.ok(legL.minX > -0.28, `leg_l must not steal left hand (minX=${legL.minX})`);
  assert.ok(legR.maxX < 0.28, `leg_r must not steal right hand/crossguard (maxX=${legR.maxX})`);
  // Arms MUST include the low hands (minY <= 0.60), and child weapon_r holds crossguard + blade seated in hand!
  assert.ok(armL.minY <= 0.60, `arm_l must include low hanging left hand (minY=${armL.minY})`);
  assert.ok(armR.minY <= 0.60, `arm_r must include low hanging right hand (minY=${armR.minY})`);
  assert.ok(wepR.minY <= 0.68 && wepR.maxY >= 1.50, `weapon_r must hold crossguard + blade (Y=[${wepR.minY}..${wepR.maxY}])`);
  assert.ok(wepR.minZ <= armR.maxZ + 0.01, `weapon_r must sit seated in hand with zero gap (wepMinZ=${wepR.minZ} <= armMaxZ=${armR.maxZ})`);
  const armRIdx = json.nodes.findIndex((n) => n.name === 'arm_r');
  const wepRIdx = json.nodes.findIndex((n) => n.name === 'weapon_r');
  assert.ok(json.nodes[armRIdx].children?.includes(wepRIdx), 'weapon_r must be a child of arm_r');
});

test('real OpenAssets character GLB (paladin, dragon, bear, assault mech) segment cleanly when OPENASSETS_SRC is provided', () => {
  const srcRoot = process.env.OPENASSETS_SRC || '';
  if (!srcRoot || !existsSync(srcRoot)) return;
  const samples = [
    ['generated/wave9-3d-heroes-creatures/model/char-hero-paladin.glb', 'wave9-3d-heroes-creatures/char-hero-paladin', ['body', 'head', 'arm_l', 'arm_r', 'leg_l', 'leg_r']],
    ['generated/wave9-3d-heroes-creatures/model/char-hero-astronaut.glb', 'wave9-3d-heroes-creatures/char-hero-astronaut', ['body', 'head', 'arm_l', 'arm_r', 'leg_l', 'leg_r']],
    ['generated/wave9-3d-heroes-creatures/model/enm-goblin-scout.glb', 'wave9-3d-heroes-creatures/enm-goblin-scout', ['body', 'head', 'arm_l', 'arm_r', 'leg_l', 'leg_r']],
    ['generated/wave10-3d-monsters-robots/model/mob-magma-golem-boss.glb', 'wave10-3d-monsters-robots/mob-magma-golem-boss', ['body', 'head', 'arm_l', 'arm_r', 'leg_l', 'leg_r']],
    ['generated/wave9-3d-heroes-creatures/model/enm-dragon-boss.glb', 'wave9-3d-heroes-creatures/enm-dragon-boss', ['body', 'head', 'leg_fl', 'leg_fr', 'leg_rl', 'leg_rr', 'wing_l', 'wing_r', 'tail']],
    ['generated/wave9-3d-animals-mounts/model/ani-bear-grizzly.glb', 'wave9-3d-animals-mounts/ani-bear-grizzly', ['body', 'head', 'leg_fl', 'leg_fr', 'leg_rl', 'leg_rr', 'tail']],
    ['generated/wave16-3d-mechs-robots/model/mech-assault-biped-heavy.glb', 'wave16-3d-mechs-robots/mech-assault-biped-heavy', ['body', 'arm_l', 'arm_r', 'leg_l', 'leg_r']],
  ];
  for (const [rel, id, wantParts] of samples) {
    const fp = `${srcRoot}/${rel}`;
    if (!existsSync(fp)) continue;
    const res = segmentGlbBuffer(readFileSync(fp), { id, name: id.split('/')[1] });
    assert.equal(res.skipped, false);
    for (const p of wantParts) {
      assert.ok(res.parts.includes(p), `${id} missing expected part "${p}" (got: ${res.parts.join(', ')})`);
    }
    assert.deepEqual(checkGlbBuffer(res.buffer, id), []);
    // Invariant for humanoids/magma golem: legs must stay narrower than arm outer X (no detached fists/hands on legs!)
    if (res.parts.includes('leg_r') && res.parts.includes('arm_r')) {
      const { json } = parseGlbChunks(res.buffer);
      const maxXOf = (nm) => {
        const nd = json.nodes.find((n) => n.name === nm);
        const t = nd.translation || [0, 0, 0];
        return Math.max(...json.meshes[nd.mesh].primitives.map((pr) => json.accessors[pr.attributes.POSITION].max[0] + t[0]));
      };
      const legRMaxX = maxXOf('leg_r');
      const armRMaxX = maxXOf('arm_r');
      assert.ok(legRMaxX < armRMaxX - 0.08, `${id}: leg_r maxX (${legRMaxX.toFixed(2)}) must stay strictly inside arm_r maxX (${armRMaxX.toFixed(2)})`);
    }
    // Invariant for weapon humanoids: upright sword splits into child weapon_r under arm_r with zero hand-to-hilt Z gap
    if (id.includes('paladin')) {
      assert.ok(res.parts.includes('weapon_r'), `${id} should emit child weapon_r`);
      const { json } = parseGlbChunks(res.buffer);
      const armIdx = json.nodes.findIndex((n) => n.name === 'arm_r');
      const wepIdx = json.nodes.findIndex((n) => n.name === 'weapon_r');
      assert.ok(json.nodes[armIdx].children?.includes(wepIdx), `${id}: weapon_r must be a child node of arm_r`);
      const arm = json.nodes[armIdx], wep = json.nodes[wepIdx];
      const armMaxZ = Math.max(...json.meshes[arm.mesh].primitives.map((pr) => json.accessors[pr.attributes.POSITION].max[2]));
      const wepMinZ = Math.min(...json.meshes[wep.mesh].primitives.map((pr) => json.accessors[pr.attributes.POSITION].min[2] + (wep.translation?.[2] || 0)));
      assert.ok(wepMinZ <= armMaxZ + 0.01, `${id}: weapon_r must sit seated inside hand (wepMinZ=${wepMinZ.toFixed(3)} <= armMaxZ=${armMaxZ.toFixed(3)})`);
    }
    // Invariant for gapped quadrupeds: leg tops seat solidly into curved torso belly (>= 35% of body height)
    if (id.includes('bear-grizzly')) {
      const { json } = parseGlbChunks(res.buffer);
      const yRange = (nm) => {
        const nd = json.nodes.find((n) => n.name === nm);
        const ty = nd.translation?.[1] || 0;
        const mins = json.meshes[nd.mesh].primitives.map((pr) => json.accessors[pr.attributes.POSITION].min[1] + ty);
        const maxs = json.meshes[nd.mesh].primitives.map((pr) => json.accessors[pr.attributes.POSITION].max[1] + ty);
        return { minY: Math.min(...mins), maxY: Math.max(...maxs), pivY: ty };
      };
      const body = yRange('body');
      const bodyH = body.maxY - body.minY;
      for (const ln of ['leg_fl', 'leg_fr', 'leg_rl', 'leg_rr']) {
        const lg = yRange(ln);
        const overlap = (lg.maxY - body.minY) / bodyH;
        assert.ok(overlap >= 0.35 && overlap <= 0.70, `${id} ${ln} overlap=${(overlap * 100).toFixed(1)}% must be cleanly inside torso belly`);
        assert.ok(lg.pivY > body.minY + bodyH * 0.20, `${id} ${ln} pivot (${lg.pivY.toFixed(2)}) must sit inside torso socket`);
      }
    }
  }
});
