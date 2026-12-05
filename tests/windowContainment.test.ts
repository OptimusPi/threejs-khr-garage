import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_LOADOUT } from '../src/engine/vehicleSpecs';
import { buildProceduralVehicle } from '../src/engine/vehicleBuilder';

function localBounds(mesh: any): { minY: number; maxY: number } {
  mesh.geometry.computeBoundingBox();
  return { minY: mesh.geometry.boundingBox.min.y, maxY: mesh.geometry.boundingBox.max.y };
}

test('fully lowered door glass is contained by the final indexed door panel', () => {
  const rig = buildProceduralVehicle(DEFAULT_LOADOUT);
  try {
    for (const side of ['fl', 'fr'] as const) {
      const door = rig.partsByName.get(`door_${side}`)!;
      const joint = rig.joints.find((candidate) => candidate.nodeName === `window_${side}`)!;
      const panel = localBounds(door.getObjectByName(`door_panel_${side}`));
      const glass = localBounds(door.getObjectByName(`door_glass_${side}`));
      const travel = joint.limits[1];

      assert.ok(
        glass.maxY - travel <= panel.maxY + 1e-4,
        `${side}: glass top remains ${(glass.maxY - travel - panel.maxY).toFixed(4)}m above the door panel`,
      );
      assert.ok(
        glass.minY - travel >= panel.minY - 1e-4,
        `${side}: glass bottom passes below the door panel`,
      );
    }
  } finally {
    rig.dispose();
  }
});
