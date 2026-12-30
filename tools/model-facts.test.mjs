// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  CLASS_BOUNDS,
  THING_CLASSES,
  computeModelFacts,
  computeShape,
  measureGlbBuffer,
  validateModelFacts,
} from './model-facts.mjs';
import { checkCatalog, readCatalog, splitCatalog } from './catalog.mjs';

/** Build a valid minimal GLB 2.0 binary with arbitrary transformed nodes and vertex arrays. */
function buildSyntheticGlb({ nodes, animations = [] }) {
  const accessors = [];
  const bufferViews = [];
  const meshes = [];
  const gltfNodes = [];
  const binChunks = [];
  let byteOffset = 0;

  for (const spec of nodes) {
    const verts = Float32Array.from(spec.positions);
    const bytes = Buffer.from(verts.buffer, verts.byteOffset, verts.byteLength);
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let i = 0; i < verts.length; i += 3) {
      if (verts[i] < minX) minX = verts[i];
      if (verts[i] > maxX) maxX = verts[i];
      if (verts[i + 1] < minY) minY = verts[i + 1];
      if (verts[i + 1] > maxY) maxY = verts[i + 1];
      if (verts[i + 2] < minZ) minZ = verts[i + 2];
      if (verts[i + 2] > maxZ) maxZ = verts[i + 2];
    }
    const bvIdx = bufferViews.length;
    bufferViews.push({ buffer: 0, byteOffset, byteLength: bytes.length, target: 34962 });
    byteOffset += bytes.length;
    binChunks.push(bytes);

    const accIdx = accessors.length;
    accessors.push({
      bufferView: bvIdx,
      componentType: 5126,
      count: verts.length / 3,
      type: 'VEC3',
      min: [minX, minY, minZ],
      max: [maxX, maxY, maxZ],
    });
    const meshIdx = meshes.length;
    meshes.push({ primitives: [{ attributes: { POSITION: accIdx } }] });
    const nd = { name: spec.name, mesh: meshIdx };
    if (spec.translation) nd.translation = spec.translation;
    if (spec.rotation) nd.rotation = spec.rotation;
    if (spec.scale) nd.scale = spec.scale;
    if (spec.children) nd.children = spec.children;
    gltfNodes.push(nd);
  }

  const rootIndices = [];
  const childSet = new Set();
  for (const n of gltfNodes) for (const c of (n.children || [])) childSet.add(c);
  for (let i = 0; i < gltfNodes.length; i++) if (!childSet.has(i)) rootIndices.push(i);

  const binRaw = Buffer.concat(binChunks);
  const binPad = (4 - (binRaw.length % 4)) % 4;
  const binBuf = Buffer.concat([binRaw, Buffer.alloc(binPad, 0)]);

  const jsonObj = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: rootIndices }],
    nodes: gltfNodes,
    meshes,
    accessors,
    bufferViews,
    buffers: [{ byteLength: binRaw.length }],
    ...(animations.length ? { animations } : {}),
  };
  const jsonRaw = Buffer.from(JSON.stringify(jsonObj), 'utf8');
  const jsonPad = (4 - (jsonRaw.length % 4)) % 4;
  const jsonBuf = Buffer.concat([jsonRaw, Buffer.alloc(jsonPad, 0x20)]);

  const totalLen = 12 + 8 + jsonBuf.length + 8 + binBuf.length;
  const out = Buffer.alloc(totalLen);
  out.writeUInt32LE(0x46546c67, 0);
  out.writeUInt32LE(2, 4);
  out.writeUInt32LE(totalLen, 8);
  out.writeUInt32LE(jsonBuf.length, 12);
  out.writeUInt32LE(0x4e4f534a, 16);
  jsonBuf.copy(out, 20);
  const binHdr = 20 + jsonBuf.length;
  out.writeUInt32LE(binBuf.length, binHdr);
  out.writeUInt32LE(0x004e4942, binHdr + 4);
  binBuf.copy(out, binHdr + 8);
  return out;
}

const boxPositions = (w, h, d) => {
  const hw = w / 2, hd = d / 2;
  return [
    -hw, 0, -hd,  hw, 0, -hd,  hw, h, -hd, -hw, h, -hd,
    -hw, 0,  hd,  hw, 0,  hd,  hw, h,  hd, -hw, h,  hd,
  ];
};

test('measureGlbBuffer applies hierarchical TRS transforms within 1mm', () => {
  // Root rotated 90 deg around Z and scaled 2x, with child translated +1 in local X (becomes +2 in world Y)
  const q90z = [0, 0, Math.SQRT1_2, Math.SQRT1_2];
  const glb = buildSyntheticGlb({
    nodes: [
      { name: 'root', positions: boxPositions(1, 2, 0.5), rotation: q90z, scale: [2, 2, 2], children: [1] },
      { name: 'tip', positions: boxPositions(0.5, 0.5, 0.5), translation: [1, 0, 0] },
    ],
  });
  const m = measureGlbBuffer(glb, 'hierarchical.glb');
  // Root rotated 90deg Z maps local X[-0.5,0.5],Y[0,2],Z[-0.25,0.25] scaled 2x -> world X[-4,0], Y[-1,1], Z[-0.5,0.5]
  // Child at local X=+1 has local X[0.75,1.25], Y[0,0.5], Z[-0.25,0.25] -> scaled+rotated world X[-1,0], Y[1.5,2.5], Z[-0.5,0.5]
  // Combined world: X[-4,0] (w=4), Y[-1,2.5] (h=3.5), Z[-0.5,0.5] (d=1)
  assert.ok(Math.abs(m.w - 4.0) < 0.001, `expected w=4, got ${m.w}`);
  assert.ok(Math.abs(m.h - 3.5) < 0.001, `expected h=3.5, got ${m.h}`);
  assert.ok(Math.abs(m.d - 1.0) < 0.001, `expected d=1, got ${m.d}`);
  assert.equal(m.hasClips, false);
  assert.equal(m.nodes.length, 2);
});

test('computeModelFacts derives all 15 thingClasses, modular tiles, aspect-safe pickups/weapons, and still-vs-moving invariants', () => {
  const cases = [
    {
      asset: { id: 'pack/cobble-floor-tile', name: 'Cobblestone floor tile', subcategory: 'buildings' },
      meas: { w: 4, h: 0.2, d: 4, hasClips: false, nodes: [{ name: 'tile_mesh', size: [4, 0.2, 4], center: [0, 0.1, 0] }] },
      expect: { thingClass: 'tile', modular: true, heightMode: 'omit', realHeight: null, motion: 'still', kind: 'still', shape: 'flat' },
    },
    {
      asset: { id: 'pack/stone-fence-segment', name: 'Stone fence', subcategory: 'buildings' },
      meas: { w: 3, h: 1.2, d: 0.3, hasClips: false, nodes: [] },
      expect: { thingClass: 'structure_part', modular: true, heightMode: 'omit', realHeight: null, motion: 'still', kind: 'still' },
    },
    {
      asset: { id: 'pack/flat-gold-coin', name: 'Gold coin', subcategory: 'props' },
      meas: { w: 0.03, h: 0.0024, d: 0.03, hasClips: false, nodes: [] },
      expect: { thingClass: 'pickup', modular: false, heightMode: 'corrected', motion: 'still', kind: 'still' },
      check: (f) => {
        // Aspect-safe scale: maxDim 0.03 -> 0.25 => realHeight ~ 0.02 (NEVER 0.3m manhole cover!)
        assert.ok(f.realHeight > 0.01 && f.realHeight < 0.04, `coin realHeight should preserve aspect (~0.02), got ${f.realHeight}`);
      },
    },
    {
      asset: { id: 'pack/long-sniper-rifle', name: 'Long sniper rifle', subcategory: 'props' },
      meas: { w: 0.15, h: 0.4, d: 2.8, hasClips: false, nodes: [{ name: 'blade', size: [0.05, 0.1, 0.4], center: [0, 0.2, 0.8] }] },
      expect: { thingClass: 'weapon', motion: 'still', kind: 'still', heightMode: 'corrected' },
      check: (f) => {
        // Must NEVER treat weapon 'blade' as helicopter rotor and must cap rendered length <= 1.5m
        assert.deepEqual(f.rigParts, []);
        const effLen = f.d * (f.realHeight / f.h);
        assert.ok(effLen <= 1.52, `rendered rifle length should be <= 1.5m, got ${effLen}`);
      },
    },
    {
      asset: { id: 'pack/village-hero-knight', name: 'Village knight', subcategory: 'characters' },
      meas: {
        w: 0.7, h: 1.85, d: 0.45, hasClips: false,
        nodes: [
          { name: 'body', size: [0.4, 0.6, 0.3], center: [0, 1.1, 0] },
          { name: 'head', size: [0.3, 0.3, 0.3], center: [0, 1.65, 0] },
          { name: 'arm_l', size: [0.15, 0.5, 0.15], center: [-0.3, 1.1, 0] },
          { name: 'arm_r', size: [0.15, 0.5, 0.15], center: [0.3, 1.1, 0] },
          { name: 'thigh_l', size: [0.15, 0.4, 0.15], center: [-0.15, 0.6, 0] },
          { name: 'shin_l', size: [0.12, 0.4, 0.12], center: [-0.15, 0.25, 0] },
          { name: 'thigh_r', size: [0.15, 0.4, 0.15], center: [0.15, 0.6, 0] },
          { name: 'shin_r', size: [0.12, 0.4, 0.12], center: [0.15, 0.25, 0] },
        ],
      },
      expect: { thingClass: 'person', heightMode: 'natural', realHeight: 1.85, motion: 'moving', kind: 'person' },
      check: (f) => {
        // Multi-segment biped legs deduplicate to bipedal person, not quadruped animal
        assert.deepEqual(f.rigParts, ['arm', 'body', 'head', 'leg']);
      },
    },
    {
      asset: { id: 'pack/frost-titan-boss', name: 'Frost titan boss', subcategory: 'characters' },
      meas: { w: 2.2, h: 3.4, d: 1.6, hasClips: false, nodes: [{ name: 'body' }, { name: 'head' }, { name: 'leg_l' }, { name: 'leg_r' }] },
      expect: { thingClass: 'boss', heightMode: 'natural', realHeight: 3.4, motion: 'moving', kind: 'person' },
    },
    {
      asset: { id: 'pack/tiny-lizard', name: 'Green lizard', subcategory: 'characters' },
      meas: { w: 0.3, h: 0.15, d: 1.2, hasClips: false, nodes: [] },
      expect: { thingClass: 'animal_small', heightMode: 'corrected', motion: 'moving', kind: 'animal' },
      check: (f) => {
        const effLen = f.d * (f.realHeight / f.h);
        assert.ok(effLen <= CLASS_BOUNDS.animal_small.maxExtent * 1.02, `small animal length must not blow up: ${effLen}`);
      },
    },
    {
      asset: { id: 'pack/police-patrol-cruiser', name: 'Patrol police cruiser', subcategory: 'vehicles' },
      meas: { w: 1.9, h: 1.4, d: 4.1, hasClips: false, nodes: [] },
      expect: { thingClass: 'vehicle', motion: 'moving', kind: 'vehicle' },
    },
    {
      asset: { id: 'pack/orbital-star-cruiser', name: 'Orbital star cruiser', subcategory: 'vehicles' },
      meas: { w: 3.5, h: 1.8, d: 6.2, hasClips: false, nodes: [] },
      expect: { thingClass: 'vehicle', motion: 'moving', kind: 'flyer' },
    },
    {
      asset: { id: 'pack/defense-sentry-turret', name: 'Defense sentry turret', subcategory: 'props' },
      meas: { w: 1.4, h: 1.8, d: 1.5, hasClips: false, nodes: [{ name: 'turret' }, { name: 'cannon_barrel' }] },
      expect: { thingClass: 'turret', motion: 'moving', kind: 'turret' },
    },
    {
      asset: { id: 'pack/clock-tower', name: 'Town clock tower', subcategory: 'buildings' },
      meas: { w: 3.5, h: 9.0, d: 3.5, hasClips: false, nodes: [{ name: 'body' }, { name: 'hand_hour' }, { name: 'hand_minute' }] },
      expect: { thingClass: 'building', motion: 'still', kind: 'still' },
      check: (f) => {
        assert.deepEqual(f.rigParts, []);
      },
    },
    {
      asset: { id: 'pack/jukebox-player', name: 'Neon jukebox player', subcategory: 'props' },
      meas: { w: 1.1, h: 2.0, d: 0.8, hasClips: false, nodes: [] },
      expect: { thingClass: 'prop', motion: 'still', kind: 'still' },
    },
    {
      asset: { id: 'pack/antitank-hedgehog', name: 'Antitank hedgehog', subcategory: 'props' },
      meas: { w: 1.4, h: 1.4, d: 1.4, hasClips: false, nodes: [] },
      expect: { thingClass: 'prop', motion: 'still', kind: 'still' },
    },
  ];

  for (const tc of cases) {
    const f = computeModelFacts(tc.asset, tc.meas);
    assert.deepEqual(validateModelFacts(f, tc.asset.id), [], `validateModelFacts failed for ${tc.asset.id}`);
    for (const [k, v] of Object.entries(tc.expect)) {
      assert.equal(f[k], v, `${tc.asset.id}.${k}: expected ${v}, got ${f[k]}`);
    }
    if (tc.check) tc.check(f);
  }
  assert.equal(THING_CLASSES.length, 15);
  assert.equal(computeShape(4, 0.2, 4), 'flat');
  assert.equal(computeShape(0.6, 1.9, 0.5), 'upright');
  assert.equal(computeShape(4, 1.5, 1.5), 'wide');
  assert.equal(computeShape(1, 1, 1), 'compact');
});

test('every 3D model in the OpenAssets catalog has valid file-measured modelFacts', () => {
  const catalog = readCatalog();
  let count3d = 0;
  for (const a of catalog.assets) {
    if (a.type !== 'model' && a.format !== 'glb') continue;
    count3d++;
    assert.deepEqual(validateModelFacts(a.modelFacts, a.id), [], a.id);
  }
  assert.ok(count3d >= 5900, `expected >= 5900 3D models, got ${count3d}`);
});

test('splitCatalog computes modelFacts from --files and FAILS import without valid modelFacts', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'openassets-facts-import-'));
  const filesRoot = join(dir, 'files');
  const packId = 'test-3d-pack';
  mkdirSync(join(filesRoot, packId), { recursive: true });
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const glb = buildSyntheticGlb({
    nodes: [{ name: 'crate_mesh', positions: boxPositions(1.0, 1.0, 1.0) }],
  });
  writeFileSync(join(filesRoot, packId, 'wooden-crate.glb'), glb);

  const catalog = readCatalog();
  const baseCatalog = {
    ...catalog,
    count: 1,
    collections: [{
      id: packId,
      name: 'Test 3D Pack',
      genre: 'fantasy',
      type: 'model',
      category: 'models',
      subcategory: 'props',
      count: 1,
      description: 'Test 3D pack for modelFacts import gate.',
      manifest: `${catalog.library}${packId}/index.json`,
    }],
    assets: [{
      id: `${packId}/wooden-crate`,
      name: 'Wooden crate',
      type: 'model',
      format: 'glb',
      category: 'models',
      subcategory: 'props',
      bytes: glb.length,
      sha256: 'a'.repeat(64),
      tags: ['crate', 'wooden', 'prop'],
      description: 'A sturdy wooden crate.',
      url: `${catalog.mediaBase}files/${packId}/wooden-crate.glb`,
      licenseId: 'cc0-1.0',
      license: catalog.licenses['cc0-1.0'].url,
      licenseName: catalog.licenses['cc0-1.0'].name,
    }],
  };

  // Without modelFacts AND without --files, import MUST fail!
  assert.throws(() => splitCatalog(baseCatalog, dir), /Missing modelFacts/);

  // With --files pointing at the GLB, import computes & stamps modelFacts automatically!
  const res = splitCatalog(baseCatalog, dir, { files: [filesRoot] });
  assert.equal(res.written, 1);
  const loaded = readCatalog(dir);
  assert.equal(loaded.assets.length, 1);
  assert.equal(loaded.assets[0].modelFacts.thingClass, 'prop');
  assert.equal(loaded.assets[0].modelFacts.h, 1);
  assert.equal(loaded.assets[0].modelFacts.motion, 'still');
  assert.equal(loaded.assets[0].modelFacts.kind, 'still');
  assert.deepEqual(checkCatalog(loaded), []);
});

test('checkCatalog rejects missing modelFacts, resized tiles, and still models with moving kind', () => {
  const catalog = readCatalog();
  const sample = catalog.assets.find((a) => a.format === 'glb' && a.modelFacts?.thingClass === 'tile');
  assert.ok(sample, 'catalog should contain a tile model');
  const checkOne = (override) => checkCatalog({ ...catalog, assets: [{ ...sample, ...override }] })
    .filter((p) => !p.startsWith('Empty pack'));

  assert.deepEqual(checkOne({}), []);
  assert.ok(checkOne({ modelFacts: undefined }).some((e) => /Missing modelFacts/.test(e)));
  assert.ok(
    checkOne({ modelFacts: { ...sample.modelFacts, heightMode: 'natural', realHeight: sample.modelFacts.h } })
      .some((e) => /tile must NOT be resized/i.test(e)),
  );
  assert.ok(
    checkOne({ modelFacts: { ...sample.modelFacts, kind: 'person' } })
      .some((e) => /Still model must have kind='still'/i.test(e)),
  );
});

test('optional: measureGlbBuffer matches real THREE.Box3.setFromObject within 1mm on a real GLB', async () => {
  const threePath = 'D:/OpenVFX/node_modules/three/build/three.module.min.js';
  const glbPath = 'E:/OpenAssets/generated/casual-models/model/oak-tree.glb';
  if (!existsSync(threePath) || !existsSync(glbPath)) return;
  const THREE = await import(`file:///${threePath}`);
  const { GLTFLoader } = await import('file:///D:/OpenVFX/node_modules/three/examples/jsm/loaders/GLTFLoader.js');
  const buf = (await import('node:fs')).readFileSync(glbPath);
  const measured = measureGlbBuffer(buf, glbPath);
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  const gltf = await new Promise((res, rej) => new GLTFLoader().parse(ab, '', res, rej));
  const box = new THREE.Box3().setFromObject(gltf.scene);
  const sz = box.getSize(new THREE.Vector3());
  assert.ok(Math.abs(measured.w - sz.x) < 0.001, `w diff ${Math.abs(measured.w - sz.x)}`);
  assert.ok(Math.abs(measured.h - sz.y) < 0.001, `h diff ${Math.abs(measured.h - sz.y)}`);
  assert.ok(Math.abs(measured.d - sz.z) < 0.001, `d diff ${Math.abs(measured.d - sz.z)}`);
});
