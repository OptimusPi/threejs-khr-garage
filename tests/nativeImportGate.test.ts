import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectGlbBuffer } from '@khr3/assets/gate';
import { loadKhrGlb, disposeKhrBundle } from '@khr3/core';
import { hasImportReview, hasSameNativeRig, nativeQuarterTurns, prepareNativeGlb, type ImportReview } from '../src/engine/nativeImportGate';

const confirmed: ImportReview = {
  rotDeg: [0, 0, 0], targetLengthM: 4, orientationConfirmed: true, sizeConfirmed: true,
};

// An in-memory untextured GLB exercises the actual KHR decoder and normalizer without a network fixture.
function rigFixture(): ArrayBuffer {
  const positions = new Float32Array([-1, 0, -2, 1, 0, -2, 1, 1, 2]);
  const wheelTag = { radius: .31, width: .22, travel: .4, sag: .09, steer: true, drive: true, brake: true,
    lngSlipRatioCurveData: { samples: 16, points: [{ x: 0, y: 0 }, { x: .2, y: 1 }] },
    latSlipRatioCurveData: { samples: 16, points: [{ x: 0, y: 0 }, { x: .12, y: 1 }] } };
  const khr = 'KHR_physics_rigid_bodies', shapes = 'KHR_implicit_shapes';
  const json = {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }],
    extensionsUsed: [khr, shapes], extensions: { [shapes]: { shapes: [{ type: 'box', box: { size: [2, 1, 4] } }] } },
    nodes: [
      { name: 'Chassis', children: [1, 2], mesh: 0, extensions: { [khr]: {
        motion: { isKinematic: false, mass: 1200 }, collider: { geometry: { shape: 0 } },
      } } },
      { name: 'Wheel_FL', translation: [-.8, .31, 1.4], extras: { ecctrlWheel: wheelTag } },
      { name: 'Wheel_RL', translation: [-.8, .31, -1.4], extras: { ecctrlWheel: { ...wheelTag, steer: false } } },
    ],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [-1, 0, -2], max: [1, 1, 2] }],
    bufferViews: [{ buffer: 0, byteLength: positions.byteLength }], buffers: [{ byteLength: positions.byteLength }],
  };
  const text = new TextEncoder().encode(JSON.stringify(json));
  const pad = Math.ceil(text.length / 4) * 4;
  const result = new ArrayBuffer(28 + pad + positions.byteLength);
  const dv = new DataView(result), bytes = new Uint8Array(result);
  [0x46546c67, 2, result.byteLength, pad, 0x4e4f534a].forEach((n, i) => dv.setUint32(i * 4, n, true));
  bytes.fill(32, 20, 20 + pad);
  bytes.set(text, 20);
  dv.setUint32(20 + pad, positions.byteLength, true);
  dv.setUint32(24 + pad, 0x004e4942, true);
  bytes.set(new Uint8Array(positions.buffer), 28 + pad);
  return result;
}

test('a native import requires both confirmations and a valid size', () => {
  for (const invalid of [
    { orientationConfirmed: false }, { sizeConfirmed: false }, { targetLengthM: NaN },
    { targetLengthM: .049 }, { rotDeg: [0, Infinity, 0] as const },
  ]) {
    const opts = { ...confirmed, ...invalid } as ImportReview;
    assert.equal(hasImportReview(opts), false);
    assert.throws(() => prepareNativeGlb(rigFixture(), 4, opts), /Confirm orientation and size/);
  }
});
test('native dimensions and orientation keep the exact source bytes', () => {
  const source = rigFixture();
  assert.strictEqual(prepareNativeGlb(source, 4, confirmed), source);
  assert.deepEqual(nativeQuarterTurns([-90, 450, 720]), [3, 1, 0]);
  assert.throws(() => prepareNativeGlb(source, 4, { ...confirmed, rotDeg: [0, 15, 0] }), /90°/);
});
test('rotating and resizing a KHR GLB preserves wheel identities and both tire LUTs', async () => {
  const source = rigFixture();
  const out = prepareNativeGlb(source, 4, { ...confirmed, rotDeg: [0, 180, 0], targetLengthM: 6 });
  const { min, sizeMeters } = inspectGlbBuffer(out);
  assert.ok(Math.abs(min[1]) < 1e-6);
  assert.ok(Math.abs(sizeMeters[2] - 6) < 1e-5);
  const before = await loadKhrGlb(source);
  const after = await loadKhrGlb(out);
  try {
    assert.equal(before.wheels.length, 2);
    assert.equal(before.bodies[0]?.colliders.length, 1);
    assert.ok(hasSameNativeRig(before, after));
    const find = (bundle: typeof before) => bundle.wheels.find((w) => w.nodeName === 'Wheel_FL')!;
    const start = find(before), end = find(after);
    assert.ok(Math.abs(end.radius - start.radius * 1.5) < 1e-6);
    assert.ok(start.position[2] > 0 && end.position[2] < 0);
    assert.ok(end.latSlipRatioCurveData?.points.length);
    end.latSlipRatioCurveData = undefined;
    assert.equal(hasSameNativeRig(before, after), false);
  } finally {
    disposeKhrBundle(before);
    disposeKhrBundle(after);
  }
});
