import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { disposeKhrBundle, loadKhrGlb } from '@khr3/core';
import { exportVehicleGlb } from './glbExporter';
import { disposeRigBundle, rigToKhrBundle } from './rigBundle';
import {
  formatKolmogorovGene,
  packKolmogorovGene,
  unpackKolmogorovGene,
} from './vehicleBlueprint';
import { buildProceduralVehicle } from './vehicleBuilder';
import {
  COMPILER_CONFORMANCE_CASES,
  createConformanceLoadout,
  fingerprintBundle,
  fingerprintVehicle,
} from './__tests__/vehicleCompilerFingerprint';

const GOLDEN_URL = new URL('./__tests__/fixtures/vehicleCompiler.golden.json', import.meta.url);
const GOLDENS = JSON.parse(readFileSync(GOLDEN_URL, 'utf8')) as Record<string, Record<string, unknown>>;

function assertSemanticsClose(actual: unknown, expected: unknown, path = 'bundle'): void {
  if (typeof expected === 'number') {
    assert.ok(typeof actual === 'number', `${path} should be numeric`);
    const tolerance = 1e-5 * Math.max(1, Math.abs(expected));
    assert.ok(
      Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance,
      `${path}: expected ${expected}, got ${String(actual)} (tolerance ${tolerance})`,
    );
    return;
  }
  if (Array.isArray(expected)) {
    assert.ok(Array.isArray(actual), `${path} should be an array`);
    assert.equal(actual.length, expected.length, `${path} length`);
    for (let i = 0; i < expected.length; i++) assertSemanticsClose(actual[i], expected[i], `${path}[${i}]`);
    return;
  }
  if (expected && typeof expected === 'object') {
    assert.ok(actual && typeof actual === 'object' && !Array.isArray(actual), `${path} should be an object`);
    const actualObject = actual as Record<string, unknown>;
    const expectedObject = expected as Record<string, unknown>;
    assert.deepEqual(Object.keys(actualObject).sort(), Object.keys(expectedObject).sort(), `${path} keys`);
    for (const [key, value] of Object.entries(expectedObject)) {
      assertSemanticsClose(actualObject[key], value, `${path}.${key}`);
    }
    return;
  }
  assert.deepEqual(actual, expected, path);
}

for (const testCase of COMPILER_CONFORMANCE_CASES) {
  test(`compiler/export conformance: ${testCase.id}`, async () => {
    const loadout = createConformanceLoadout(testCase);
    const rig = buildProceduralVehicle(loadout);
    let native: ReturnType<typeof rigToKhrBundle> | undefined;
    let loaded: Awaited<ReturnType<typeof loadKhrGlb>> | undefined;
    try {
      native = rigToKhrBundle(rig);
      const actual = fingerprintVehicle(testCase.id, loadout, rig, native);
      assert.ok(GOLDENS[testCase.id], `Missing semantic golden for ${testCase.id}`);
      assert.deepEqual(actual, GOLDENS[testCase.id]);

      const gene = packKolmogorovGene(loadout);
      assert.equal(
        formatKolmogorovGene(packKolmogorovGene(unpackKolmogorovGene(gene, loadout))),
        formatKolmogorovGene(gene),
        'gene pack/unpack should be canonical',
      );
      assert.ok(rig.joints.some((joint) => joint.role.startsWith('door_')), 'preset should retain articulated doors');
      if (testCase.id === 'beige-bugatti') assert.equal(rig.thrusters.length, 2);
      if (testCase.id === 'minivan') {
        assert.ok(rig.joints.some((joint) => joint.role === 'door_slide_l' && joint.kind === 'prismatic'));
        assert.ok(rig.joints.some((joint) => joint.role === 'door_slide_r' && joint.kind === 'prismatic'));
      }

      const { buffer, validation } = await exportVehicleGlb(rig);
      assert.deepEqual(validation, { valid: true, errors: [] });
      assert.equal(new DataView(buffer).getUint32(0, true), 0x46546c67, 'export should be a GLB');

      loaded = await loadKhrGlb(new Uint8Array(buffer));
      assertSemanticsClose(fingerprintBundle(loaded), fingerprintBundle(native));
    } finally {
      if (loaded) disposeKhrBundle(loaded);
      if (native) disposeRigBundle(native);
      rig.dispose();
    }
  });
}
