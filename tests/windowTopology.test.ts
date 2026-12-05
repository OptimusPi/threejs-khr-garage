import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { DEFAULT_LOADOUT } from '../src/engine/vehicleSpecs';
import { buildProceduralVehicle } from '../src/engine/vehicleBuilder';

function pointKeys(mesh: THREE.Mesh): Set<string> {
  const position = mesh.geometry.getAttribute('position');
  const keys = new Set<string>();
  for (let i = 0; i < position.count; i++) {
    keys.add(`${position.getX(i)},${position.getY(i)},${position.getZ(i)}`);
  }
  return keys;
}

test('front door has a fixed sloped quarterlight and a shared-seam flat moving pane', () => {
  const rig = buildProceduralVehicle(DEFAULT_LOADOUT);
  try {
    for (const side of ['fl', 'fr'] as const) {
      const door = rig.partsByName.get(`door_${side}`)!;
      const fixed = door.getObjectByName(`door_quarter_glass_${side}`) as THREE.Mesh;
      const moving = door.getObjectByName(`door_glass_${side}`) as THREE.Mesh;
      assert.ok(fixed, `${side}: missing fixed sloped quarterlight`);
      assert.ok(moving, `${side}: missing moving flat pane`);

      const movingZ = new Set<number>();
      const movingPosition = moving.geometry.getAttribute('position');
      for (let i = 0; i < movingPosition.count; i++) movingZ.add(movingPosition.getZ(i));
      assert.equal(movingZ.size, 2, `${side}: moving pane is not the flat rectangular section`);

      const position = moving.geometry.getAttribute('position');
      const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
      let broadFaceCount = 0;
      let maxBroadFaceTilt = 0;
      for (let i = 0; i < position.count; i += 3) {
        a.fromBufferAttribute(position, i);
        b.fromBufferAttribute(position, i + 1);
        c.fromBufferAttribute(position, i + 2);
        const normal = b.sub(a).cross(c.sub(a)).normalize();
        if (Math.abs(normal.x) > 0.9) {
          broadFaceCount++;
          maxBroadFaceTilt = Math.max(maxBroadFaceTilt, Math.abs(normal.y));
        }
      }
      assert.ok(broadFaceCount > 0 && maxBroadFaceTilt <= 1e-6, `${side}: glass is not perpendicular to the ground`);

      const shared = [...pointKeys(fixed)].filter((key) => pointKeys(moving).has(key));
      assert.ok(shared.length >= 2, `${side}: fixed and moving sections do not share their seam endpoints`);

      const joint = rig.joints.find((candidate) => candidate.nodeName === `window_${side}`)!;
      const panel = door.getObjectByName(`door_panel_${side}`) as THREE.Mesh;
      panel.geometry.computeBoundingBox();
      moving.geometry.computeBoundingBox();
      const panelBounds = panel.geometry.boundingBox!;
      const movingBounds = moving.geometry.boundingBox!;
      assert.ok(
        movingBounds.max.y - joint.limits[1] <= panelBounds.max.y + 1e-4,
        `${side}: lowered flat pane still projects above the lower shell`,
      );
    }
  } finally {
    rig.dispose();
  }
});

import { DEFAULT_TRUCK_SPEC } from '../src/engine/truckSpec';
import { resolveArchetypeSpec, buildStationGrid } from '../src/engine/vehicleBuilder';
import { buildPickupTruck2Door } from '../src/engine/archetypes/pickupTruck2Door';

function nearestVertexDistance(root: THREE.Object3D, target: [number, number, number]): number {
  let best = Infinity;
  const point = new THREE.Vector3(...target);
  const vertex = new THREE.Vector3();
  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    const position = object.geometry.getAttribute('position');
    for (let i = 0; i < position.count; i++) {
      vertex.fromBufferAttribute(position, i).applyMatrix4(object.matrixWorld);
      best = Math.min(best, vertex.distanceTo(point));
    }
  });
  return best;
}

test('door upper rear corner is an exact cab/roof vertex', () => {
  const spec = resolveArchetypeSpec(DEFAULT_LOADOUT);
  const grid = buildStationGrid(spec, DEFAULT_LOADOUT);
  const truckSpec = {
    ...DEFAULT_TRUCK_SPEC,
    lengthM: spec.lengthM, widthM: spec.widthM, chassisBottomY: spec.chassisBottomY,
    beltlineY: spec.beltlineY, roofY: spec.roofY, hoodLenM: spec.hoodLenM,
    cabLenM: spec.cabLenM, bedLenM: spec.rearLenM, hoodSlopeDeg: spec.hoodSlopeDeg,
    windshieldDeg: spec.windshieldDeg, backlightDeg: spec.backlightDeg,
    tumblehomeDeg: spec.tumblehomeDeg, approachDeg: spec.approachDeg,
    departureDeg: spec.departureDeg, noseTaperRatio: spec.noseTaperRatio,
    tailTaperRatio: spec.tailTaperRatio, rockerTuckM: spec.rockerTuckM,
    tailgateRakeDeg: spec.tailRakeDeg, frontAxleZ: spec.axleZList[0],
    rearAxleZ: spec.axleZList[1], panelThicknessM: 0.02,
    baseMassKg: spec.baseMassKg, engineHp: spec.engineHp,
  };
  const model = buildPickupTruck2Door(truckSpec, {
    wheelRadius: grid.wheelR, wheelWidth: grid.wheelW, hubY: grid.hubY,
    contactY: grid.contactY, floorY: grid.floorY, ySill: grid.ySill,
    beltY: grid.beltY, roofY: grid.roofY, yNoseBelt: grid.yNoseBelt,
    yRearBelt: grid.yRearBelt, zRearTop: grid.zRearTop,
    zRoofFront: grid.zRoofFront, zRoofRear: grid.zRoofRear,
    xRoofOut: grid.xRoofOut, xWellIn: grid.xWellIn, moonroof: false,
  });
  const rig = buildProceduralVehicle(DEFAULT_LOADOUT);
  try {
    rig.root.updateMatrixWorld(true);
    const corner: [number, number, number] = [
      model.masterHull.frame.xRoofOut,
      model.masterHull.frame.roofY,
      model.layout.zDoorRear,
    ];
    const distance = nearestVertexDistance(rig.partsByName.get('cab_roof')!, corner);
    assert.ok(distance <= 1e-6, `cab/roof misses the door corner by ${distance.toFixed(4)}m`);
  } finally {
    rig.dispose();
  }
});
