import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import {
  applyRapierBodyMass,
  buildJointRuntime,
  createRapierImpulseJoint,
  disposeKhrBundle,
  ensureHeadlessFileReader,
  loadKhrGlb,
  openTargetForLimits,
  planAssembly,
  type JointRuntime,
  type KhrAssetBundle,
} from '@khr3/core';
import { exportVehicleGlb } from './glbExporter';
import {
  buildAllPanelSolids,
  buildIndexedHull,
  type IndexedHull,
  type PanelSolid,
} from './indexedHull';
import {
  GARAGE_PROJECT_STORAGE_KEY,
  loadSavedGarageProject,
  parseGarageProject,
  saveGarageProject,
  type StorageLike,
} from './garageProject';
import { DEFAULT_TRUCK_SPEC } from './truckSpec';
import { buildProceduralVehicle } from './vehicleBuilder';
import { DEFAULT_LOADOUT, type VehicleArchetypeId, type VehicleLoadout } from './vehicleSpecs';

const ARCHETYPE_MATRIX: readonly {
  label: string;
  archetype: VehicleArchetypeId;
  fourDoor?: boolean;
}[] = [
  { label: 'pickup (2-door)', archetype: 'pickup' },
  { label: 'pickup-ext (2-door)', archetype: 'pickup-ext', fourDoor: false },
  { label: 'pickup-ext (4-door)', archetype: 'pickup-ext', fourDoor: true },
  { label: 'car-2door-trunk', archetype: 'car-2door-trunk' },
  { label: 'car-4door-trunk', archetype: 'car-4door-trunk' },
  { label: 'minivan', archetype: 'minivan' },
];

function countOpenBoundaryEdges(solid: PanelSolid): number {
  const halfEdges = new Map<string, number>();
  for (const [a, b, c] of solid.triangles) {
    for (const [u, v] of [
      [a, b],
      [b, c],
      [c, a],
    ] as const) {
      const key = `${u},${v}`;
      halfEdges.set(key, (halfEdges.get(key) ?? 0) + 1);
    }
  }
  let open = 0;
  for (const key of halfEdges.keys()) {
    const [u, v] = key.split(',');
    const twin = `${v},${u}`;
    if ((halfEdges.get(twin) ?? 0) !== (halfEdges.get(key) ?? 0)) {
      open++;
    }
  }
  return open;
}

function assertCleanClosedHull(hull: IndexedHull, label: string): void {
  const solids = buildAllPanelSolids(hull);
  assert.ok(solids.length >= 10, `${label}: expected >= 10 panel solids, got ${solids.length}`);

  let totalTris = 0;
  const globalRefs = new Map<number, Set<string>>();
  for (const solid of solids) {
    totalTris += solid.triangles.length;
    const openEdges = countOpenBoundaryEdges(solid);
    assert.equal(openEdges, 0, `${label}/${solid.id}: expected 0 open boundary edges, got ${openEdges}`);
    for (const gid of solid.sourceIds) {
      if (gid < 0) continue;
      let owners = globalRefs.get(gid);
      if (!owners) {
        owners = new Set<string>();
        globalRefs.set(gid, owners);
      }
      owners.add(solid.id);
    }
  }

  assert.ok(totalTris > 500 && totalTris <= 2500, `${label}: low-poly LOD1 hull tris ${totalTris} out of budget`);

  let sharedBoundaryVerts = 0;
  for (const owners of globalRefs.values()) {
    if (owners.size > 1) sharedBoundaryVerts++;
  }
  assert.ok(sharedBoundaryVerts >= 20, `${label}: expected >= 20 shared boundary vertices, got ${sharedBoundaryVerts}`);
}

function collectObjectXBounds(obj: THREE.Object3D, excludePrefixes: string[] = []): { minX: number; maxX: number } {
  obj.updateMatrixWorld(true);
  const invRoot = obj.matrixWorld.clone().invert();
  const pt = new THREE.Vector3();
  let minX = Infinity;
  let maxX = -Infinity;

  obj.traverse((child) => {
    if (excludePrefixes.some((p) => child.name.startsWith(p))) return;
    if (!(child instanceof THREE.Mesh)) return;
    const pos = child.geometry.getAttribute('position');
    if (!pos) return;
    const toLocal = invRoot.clone().multiply(child.matrixWorld);
    for (let i = 0; i < pos.count; i++) {
      pt.fromBufferAttribute(pos, i).applyMatrix4(toLocal);
      if (pt.x < minX) minX = pt.x;
      if (pt.x > maxX) maxX = pt.x;
    }
  });
  return { minX, maxX };
}

function setupRapierFromBundle(
  bundle: KhrAssetBundle,
): {
  world: RAPIER.World;
  bodiesByName: Map<string, RAPIER.RigidBody>;
  jointsByName: Map<string, JointRuntime>;
} {
  const world = new RAPIER.World({ x: 0, y: 0, z: 0 });
  world.timestep = 1 / 60;
  const plans = planAssembly(bundle);
  assert.ok(plans.length >= 1, 'expected at least 1 planned assembly root');
  const plan = plans[0];

  const bodiesByName = new Map<string, RAPIER.RigidBody>();
  const jointsByName = new Map<string, JointRuntime>();

  const rootBody = world.createRigidBody(
    RAPIER.RigidBodyDesc.kinematicPositionBased()
      .setTranslation(...plan.spec.localPosition)
      .setRotation({
        x: plan.spec.localQuaternion[0],
        y: plan.spec.localQuaternion[1],
        z: plan.spec.localQuaternion[2],
        w: plan.spec.localQuaternion[3],
      }),
  );
  bodiesByName.set(plan.spec.nodeName, rootBody);

  for (const part of plan.parts) {
    const rbDesc = RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(...part.restRelRootPos)
      .setRotation({
        x: part.restRelRootQuat[0],
        y: part.restRelRootQuat[1],
        z: part.restRelRootQuat[2],
        w: part.restRelRootQuat[3],
      })
      .setCanSleep(false);
    const rb = world.createRigidBody(rbDesc);
    applyRapierBodyMass(rb, part.lumpedMass, world);
    bodiesByName.set(part.spec.nodeName, rb);

    const parentBody = part.parent ? bodiesByName.get(part.parent.spec.nodeName) : rootBody;
    assert.ok(parentBody, `missing parent Rapier body for ${part.spec.nodeName}`);

    const imp = createRapierImpulseJoint(
      RAPIER,
      world,
      parentBody,
      rb,
      part.joint,
      part.restRelParentPos,
      [0, 0, 0],
      part.axisParent,
      part.axisChild,
      part.restRelParentQuat,
    );
    const rt = buildJointRuntime({
      rapier: RAPIER,
      world,
      nodeName: part.spec.nodeName,
      role: part.joint.role,
      kind: part.joint.kind,
      object: part.spec.object,
      axisParent: part.axisParent,
      anchorParent: part.restRelParentPos,
      limits: part.joint.limits,
      drive: part.joint.drive,
      breakaway: part.spec.breakaway,
      rapierJoint: imp,
      parentBody,
      childBody: rb,
    });
    jointsByName.set(part.spec.nodeName, rt);
  }

  return { world, bodiesByName, jointsByName };
}

test('indexedHull default LOD1 produces closed 0-open-edge solids with shared panel boundary vertices', () => {
  assertCleanClosedHull(buildIndexedHull(DEFAULT_TRUCK_SPEC), 'pickup-2door');
  assertCleanClosedHull(buildIndexedHull({ ...DEFAULT_TRUCK_SPEC, rearDoors: true }), 'pickup-4door');
});

test('all 6 archetypes have vertical 0-deg roll-down window pockets, breakaway fenders, and engine/radiator sockets', () => {
  for (const entry of ARCHETYPE_MATRIX) {
    const loadout: VehicleLoadout = {
      ...DEFAULT_LOADOUT,
      archetype: entry.archetype,
      ...(entry.fourDoor !== undefined ? { fourDoor: entry.fourDoor } : {}),
    };
    const rig = buildProceduralVehicle(loadout);
    try {
      for (const side of ['fl', 'fr'] as const) {
        const fenderName = `fender_${side}`;
        assert.ok(rig.partsByName.has(fenderName), `${entry.label}: missing ${fenderName}`);
        const fenderJoint = rig.joints.find((j) => j.nodeName === fenderName);
        assert.ok(fenderJoint, `${entry.label}: missing joint spec for ${fenderName}`);
        assert.equal(fenderJoint.role, 'fender');
        assert.equal(fenderJoint.kind, 'fixed');
        assert.ok((fenderJoint.breakawayImpulseNs ?? 0) > 0, `${entry.label}: ${fenderName} missing breakaway threshold`);
      }

      for (const reqPart of ['engine', 'radiator', 'Socket_Engine', 'Socket_Radiator'] as const) {
        assert.ok(rig.root.getObjectByName(reqPart), `${entry.label}: missing ${reqPart}`);
      }

      const windowJoints = rig.joints.filter((j) => j.nodeName.startsWith('window_'));
      assert.ok(windowJoints.length >= 2, `${entry.label}: expected >= 2 roll-down window joints`);
      for (const wj of windowJoints) {
        assert.equal(wj.kind, 'prismatic', `${entry.label}/${wj.nodeName}: expected prismatic`);
        assert.deepEqual(wj.axis, [0, 1, 0], `${entry.label}/${wj.nodeName}: expected vertical [0,1,0] axis`);
        assert.ok(wj.limits && wj.limits[0] <= -0.08 && wj.limits[1] === 0, `${entry.label}/${wj.nodeName}: invalid limits`);

        const winObj = rig.partsByName.get(wj.nodeName);
        const doorObj = rig.partsByName.get(wj.connectedNodeName);
        assert.ok(winObj && doorObj, `${entry.label}/${wj.nodeName}: missing window or door object`);

        const winBounds = collectObjectXBounds(winObj);
        assert.ok(
          winBounds.maxX - winBounds.minX <= 0.015,
          `${entry.label}/${wj.nodeName}: expected vertical 0-deg pane thickness <= 0.015m, got ${winBounds.maxX - winBounds.minX}`,
        );

        const doorFrameBounds = collectObjectXBounds(doorObj, ['window_', 'mirror_', 'door_handle_']);
        const margin = 0.002;
        assert.ok(
          winBounds.minX >= doorFrameBounds.minX - margin && winBounds.maxX <= doorFrameBounds.maxX + margin,
          `${entry.label}/${wj.nodeName}: window X [${winBounds.minX.toFixed(4)}, ${winBounds.maxX.toFixed(4)}] exceeds door X [${doorFrameBounds.minX.toFixed(4)}, ${doorFrameBounds.maxX.toFixed(4)}]`,
        );
      }
    } finally {
      rig.dispose();
    }
  }
});

test('car-4door-trunk and minivan GLB export round-trip + Rapier WASM joint & prismatic actuation', async () => {
  ensureHeadlessFileReader();
  await RAPIER.init();

  // 1. car-4door-trunk
  {
    const rig = buildProceduralVehicle({ ...DEFAULT_LOADOUT, archetype: 'car-4door-trunk' });
    let bundle: KhrAssetBundle | null = null;
    try {
      const exported = await exportVehicleGlb(rig);
      assert.equal(exported.validation.valid, true, exported.validation.errors.join('; '));
      bundle = await loadKhrGlb(exported.buffer);

      for (const expectedJoint of [
        'door_fl',
        'door_fr',
        'door_rl',
        'door_rr',
        'window_fl',
        'window_fr',
        'window_rl',
        'window_rr',
        'trunk',
        'fender_fl',
        'fender_fr',
      ]) {
        assert.ok(
          bundle.bodies.some((b) => b.nodeName === expectedJoint && b.joint !== null),
          `car-4door-trunk GLB missing joint body ${expectedJoint}`,
        );
      }
      assert.ok('Socket_Engine' in bundle.sockets, 'car-4door-trunk missing Socket_Engine');
      assert.ok('Socket_Radiator' in bundle.sockets, 'car-4door-trunk missing Socket_Radiator');
      assert.ok(bundle.scene.getObjectByName('IK_Hips_Rear_L'), 'car-4door-trunk missing IK_Hips_Rear_L');

      const { world, jointsByName } = setupRapierFromBundle(bundle);
      try {
        const doorFl = jointsByName.get('door_fl')!;
        const winFl = jointsByName.get('window_fl')!;
        doorFl.applyTarget(openTargetForLimits(doorFl.limits!));
        winFl.applyTarget(openTargetForLimits(winFl.limits!));

        for (let i = 0; i < 60; i++) world.step();

        const doorAngle = Math.abs(doorFl.getCoordinate());
        const winTravel = winFl.getCoordinate();
        assert.ok(doorAngle > 0.2, `car-4door-trunk door_fl did not swing open (angle=${doorAngle})`);
        assert.ok(winTravel < -0.05, `car-4door-trunk window_fl did not slide down (travel=${winTravel})`);
      } finally {
        world.free();
      }
    } finally {
      if (bundle) disposeKhrBundle(bundle);
      rig.dispose();
    }
  }

  // 2. minivan
  {
    const rig = buildProceduralVehicle({ ...DEFAULT_LOADOUT, archetype: 'minivan' });
    let bundle: KhrAssetBundle | null = null;
    try {
      const exported = await exportVehicleGlb(rig);
      assert.equal(exported.validation.valid, true, exported.validation.errors.join('; '));
      bundle = await loadKhrGlb(exported.buffer);

      for (const expectedJoint of [
        'door_fl',
        'door_fr',
        'window_fl',
        'window_fr',
        'slide_carrier_l',
        'slide_carrier_r',
        'door_slide_l',
        'door_slide_r',
        'liftgate',
        'fender_fl',
        'fender_fr',
      ]) {
        assert.ok(
          bundle.bodies.some((b) => b.nodeName === expectedJoint && b.joint !== null),
          `minivan GLB missing joint body ${expectedJoint}`,
        );
      }

      const { world, jointsByName } = setupRapierFromBundle(bundle);
      try {
        const carrierL = jointsByName.get('slide_carrier_l')!;
        const slideL = jointsByName.get('door_slide_l')!;
        const liftgate = jointsByName.get('liftgate')!;
        carrierL.applyTarget(openTargetForLimits(carrierL.limits!));
        slideL.applyTarget(openTargetForLimits(slideL.limits!));
        liftgate.applyTarget(openTargetForLimits(liftgate.limits!));

        for (let i = 0; i < 60; i++) world.step();

        assert.ok(carrierL.getCoordinate() > 0.03, `minivan slide_carrier_l did not pop out (${carrierL.getCoordinate()})`);
        assert.ok(slideL.getCoordinate() > 0.15, `minivan door_slide_l did not slide rearward (${slideL.getCoordinate()})`);
        assert.ok(Math.abs(liftgate.getCoordinate()) > 0.2, `minivan liftgate did not open (${liftgate.getCoordinate()})`);
      } finally {
        world.free();
      }
    } finally {
      if (bundle) disposeKhrBundle(bundle);
      rig.dispose();
    }
  }
});

test('GarageProjectDocumentV1 serializes, persists, and validates schemaVersion', () => {
  const backing = new Map<string, string>();
  const storage: StorageLike = {
    getItem: (k) => backing.get(k) ?? null,
    setItem: (k, v) => {
      backing.set(k, v);
    },
  };

  const savedOk = saveGarageProject(
    {
      loadout: {
        ...DEFAULT_LOADOUT,
        archetype: 'minivan',
        finish: 'kolmo-flat',
        wheelbaseScale: 1.08,
        addThrusters: true,
      },
      partOffsets: { hood: [0.01, 0.02, -0.03] },
      kolmoStyle: true,
      forwardAxis: '-Z',
      worldId: 'speedway',
      gravityId: 'moon',
    },
    storage,
  );
  assert.equal(savedOk, true);
  assert.ok(backing.has(GARAGE_PROJECT_STORAGE_KEY));

  const restored = loadSavedGarageProject(storage);
  assert.ok(restored);
  assert.equal(restored.schemaVersion, 1);
  assert.equal(restored.loadout.archetype, 'minivan');
  assert.equal(restored.loadout.finish, 'kolmo-flat');
  assert.equal(restored.loadout.wheelbaseScale, 1.08);
  assert.equal(restored.loadout.addThrusters, true);
  assert.deepEqual(restored.partOffsets, { hood: [0.01, 0.02, -0.03] });
  assert.equal(restored.kolmoStyle, true);
  assert.equal(restored.forwardAxis, '-Z');
  assert.equal(restored.worldId, 'speedway');
  assert.equal(restored.gravityId, 'moon');

  assert.throws(() => parseGarageProject('{"schemaVersion":999}'), /Unsupported garage project schemaVersion/);
});
