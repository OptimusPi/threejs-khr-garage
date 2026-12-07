import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import {
  applyRapierBodyMass,
  buildJointRuntime,
  computeLumpedMassProps,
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
  buildArchetypeIndexedHull,
  buildIndexedHull,
  type IndexedHull,
  type PanelSolid,
} from './indexedHull';
import {
  arrayBufferToBase64,
  GARAGE_PROJECT_STORAGE_KEY,
  loadSavedGarageProject,
  parseGarageProject,
  parseGarageProjectWithWarnings,
  saveGarageProject,
  saveGarageProjectWithResult,
  serializeGarageProject,
  type StorageLike,
} from './garageProject';
import { animateRigJoints, resolveJointOpenTarget } from './jointActuation';
import { DEFAULT_TRUCK_SPEC } from './truckSpec';
import { buildProceduralVehicle } from './vehicleBuilder';
import { hydrateBuiltVehicleRig, serializeBuiltVehicleRig } from './vehicleBuildCodec';
import { ARCHETYPE_SPECS, DEFAULT_LOADOUT, type VehicleArchetypeId, type VehicleLoadout } from './vehicleSpecs';
import { buildTestPadMovement } from './testPadInput';
import {
  buildPaintSessionFromObject,
  ingestUniversalGarageFile,
  restorePaintSession,
  serializePaintSession,
} from './paintSegmenter';
import { applyCadCreaseAttributes } from './cad/cadOps';
import { VEHICLE_GAUGE } from './specs/types';
import { autoSegmentUncutVehicle, compilePaintSessionToVehicleRig } from './paintVehicleRig';
import {
  compileTracedShellToVehicleRig,
  createEmptyTraceState,
  findOrAddTraceVertex,
  sealDraftPanel,
} from './shellTracer';
import { packKolmogorovGene, unpackKolmogorovGene } from './vehicleBlueprint';
import { breedNextGeneration, createInitialPopulation, mulberry32 } from './evoGenetics';
import { computeFitness } from './evoProtocol';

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
  { label: 'suv-4door', archetype: 'suv-4door' },
];

const GENUINE_SIX_ARCHETYPES: readonly VehicleArchetypeId[] = [
  'pickup',
  'pickup-ext',
  'car-2door-trunk',
  'car-4door-trunk',
  'minivan',
  'suv-4door',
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

function assertCleanClosedHull(hull: IndexedHull, label: string, maxTris = 3000): void {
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

  assert.ok(totalTris > 500 && totalTris <= maxTris, `${label}: hull tris ${totalTris} out of budget (max ${maxTris})`);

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

function runRapierSuspensionDriveSoak(
  bundle: KhrAssetBundle,
  dt: number,
  steps: number,
): { forwardZ: number; minUpY: number; minGroundGap: number } {
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  world.timestep = dt;

  // Flat ground plane slab: top at y = 0
  const groundBody = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, -0.5, 0));
  world.createCollider(RAPIER.ColliderDesc.cuboid(180, 0.5, 180).setFriction(1.0), groundBody);

  const chassisSpec = bundle.bodies.find((b) => !b.joint) ?? bundle.bodies[0]!;
  const maxWheelR = Math.max(...bundle.wheels.map((w) => w.radius));
  // Vehicle crown rests at y = 0 (hub at -wheelR, tire bottom at -2*wheelR);
  // lifting chassis root by 2*wheelR + 0.02 puts tire bottoms slightly above y = 0 ground.
  const spawnY = maxWheelR * 2 + 0.02;

  const chassis = world.createRigidBody(
    RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(0, spawnY, 0)
      .setLinearDamping(0.25)
      .setAngularDamping(1.2)
      .setCanSleep(false),
  );
  for (const col of chassisSpec.colliders) {
    if (col.shape.type === 'box') {
      const [sx, sy, sz] = col.shape.size;
      world.createCollider(
        RAPIER.ColliderDesc.cuboid(sx * 0.5, sy * 0.5, sz * 0.5)
          .setTranslation(...col.localPosition)
          .setFriction(0.6),
        chassis,
      );
    }
  }
  const invRoot = new THREE.Matrix4();
  const lumped = computeLumpedMassProps([chassisSpec], invRoot);
  assert.ok(lumped, 'expected non-null lumped chassis mass');
  applyRapierBodyMass(chassis, lumped, world);
  const totalMassKg = Math.max(400, lumped.mass);

  const prevCompressions = new Float64Array(bundle.wheels.length).fill(-1);
  const posV = new THREE.Vector3();
  const quatQ = new THREE.Quaternion();
  const upV = new THREE.Vector3();
  const fwdV = new THREE.Vector3();
  const rightV = new THREE.Vector3();
  const worldAttach = new THREE.Vector3();
  const velAtWheel = new THREE.Vector3();
  const forceV = new THREE.Vector3();

  let minUpY = 1;
  let minGroundGap = Infinity;

  for (let step = 0; step < steps; step++) {
    chassis.resetForces(true);
    chassis.resetTorques(true);
    const t = chassis.translation();
    const q = chassis.rotation();
    assert.ok(Number.isFinite(t.x) && Number.isFinite(t.y) && Number.isFinite(t.z), 'non-finite chassis translation');
    assert.ok(Number.isFinite(q.x) && Number.isFinite(q.y) && Number.isFinite(q.z) && Number.isFinite(q.w), 'non-finite chassis quat');

    posV.set(t.x, t.y, t.z);
    quatQ.set(q.x, q.y, q.z, q.w).normalize();
    upV.set(0, 1, 0).applyQuaternion(quatQ);
    fwdV.set(0, 0, 1).applyQuaternion(quatQ);
    rightV.set(1, 0, 0).applyQuaternion(quatQ);
    if (upV.y < minUpY) minUpY = upV.y;
    if (t.y < minGroundGap) minGroundGap = t.y;

    const lv = chassis.linvel();
    const av = chassis.angvel();
    const steerAngle = Math.sin((step / Math.max(1, steps)) * Math.PI * 2) * 0.14;

    for (let wi = 0; wi < bundle.wheels.length; wi++) {
      const w = bundle.wheels[wi]!;
      // Attach ray at wheel hub top of travel so maxRayLen = travel + radius reaches tire bottom.
      worldAttach.set(w.position[0], w.position[1] + w.travel, w.position[2]).applyQuaternion(quatQ).add(posV);
      const maxRayLen = w.travel + w.radius;
      const hit = world.castRay(
        new RAPIER.Ray({ x: worldAttach.x, y: worldAttach.y, z: worldAttach.z }, { x: -upV.x, y: -upV.y, z: -upV.z }),
        maxRayLen,
        true,
        undefined,
        undefined,
        undefined,
        chassis,
      );
      if (!hit) {
        prevCompressions[wi] = 0;
        continue;
      }

      const suspLen = Math.max(0, hit.timeOfImpact - w.radius);
      const compression = Math.max(0, w.travel - suspLen);
      const prevComp = prevCompressions[wi]!;
      const compVel = prevComp < 0 ? 0 : (compression - prevComp) / dt;
      prevCompressions[wi] = compression;

      const springK = (totalMassKg * 9.81) / (4 * Math.max(0.06, w.sag || 0.12));
      const dampingC = 2 * Math.sqrt((totalMassKg * 0.25) * springK) * 0.55;
      const normalN = Math.min(totalMassKg * 9.81 * 2.5, Math.max(0, compression * springK + compVel * dampingC));

      const rVec = worldAttach.clone().sub(posV);
      velAtWheel.set(
        lv.x + (av.y * rVec.z - av.z * rVec.y),
        lv.y + (av.z * rVec.x - av.x * rVec.z),
        lv.z + (av.x * rVec.y - av.y * rVec.x),
      );

      const wheelFwd = w.steer
        ? fwdV.clone().applyAxisAngle(upV, steerAngle)
        : fwdV;
      const wheelRight = w.steer
        ? rightV.clone().applyAxisAngle(upV, steerAngle)
        : rightV;

      const latSpeed = velAtWheel.dot(wheelRight);
      const driveN = w.drive ? normalN * 0.55 : 0;
      const latN = Math.max(-normalN * 1.2, Math.min(normalN * 1.2, -latSpeed * totalMassKg * 1.6));

      forceV
        .copy(upV)
        .multiplyScalar(normalN)
        .addScaledVector(wheelFwd, driveN)
        .addScaledVector(wheelRight, latN);

      chassis.addForceAtPoint(
        { x: forceV.x, y: forceV.y, z: forceV.z },
        { x: worldAttach.x, y: worldAttach.y, z: worldAttach.z },
        true,
      );
    }

    world.step();
  }

  const endPos = chassis.translation();
  assert.ok(Number.isFinite(endPos.x) && Number.isFinite(endPos.y) && Number.isFinite(endPos.z));
  world.free();
  return { forwardZ: endPos.z, minUpY, minGroundGap };
}

test('indexedHull LOD1..LOD4 produce closed 0-open-edge solids across all 6 archetypes', () => {
  assertCleanClosedHull(buildIndexedHull(DEFAULT_TRUCK_SPEC), 'pickup-2door');
  assertCleanClosedHull(buildIndexedHull({ ...DEFAULT_TRUCK_SPEC, rearDoors: true }), 'pickup-4door');
  for (const lod of [1, 2, 3, 4] as const) {
    const lodBudget = lod === 1 ? 4000 : lod === 2 ? 14000 : lod === 3 ? 52000 : 200000;
    for (const id of GENUINE_SIX_ARCHETYPES) {
      const hull = buildArchetypeIndexedHull(ARCHETYPE_SPECS[id], { lod }, { fourDoor: id === 'pickup-ext' });
      assertCleanClosedHull(hull, `${id}@LOD${lod}`, lodBudget);
    }
  }
});

test('animateRigJoints actuates car-4door-trunk, minivan sliding doors, suv-4door liftgate, and custom limits strictly from j.limits', () => {
  const captureBases = (rig: ReturnType<typeof buildProceduralVehicle>) => {
    const map = new Map<string, THREE.Vector3>();
    for (const [k, obj] of rig.partsByName) map.set(k, obj.position.clone());
    return map;
  };

  // 1. car-4door-trunk: all 4 doors + trunk + hood open to exact revolute limits
  const sedan = buildProceduralVehicle({ ...DEFAULT_LOADOUT, archetype: 'car-4door-trunk' });
  try {
    const bases = captureBases(sedan);
    animateRigJoints(sedan, bases, 1.0, 0);
    for (const role of ['door_fl', 'door_fr', 'door_rl', 'door_rr', 'trunk', 'hood'] as const) {
      const j = sedan.joints.find((item) => item.role === role);
      assert.ok(j, `sedan missing ${role}`);
      const node = sedan.partsByName.get(j.nodeName)!;
      const expected = resolveJointOpenTarget(j);
      const eul = new THREE.Euler().setFromQuaternion(node.quaternion, 'XYZ');
      const actualAngle = j.axis[0] !== 0 ? eul.x : j.axis[1] !== 0 ? eul.y : eul.z;
      assert.ok(Math.abs(actualAngle - expected) < 1e-4, `sedan ${role}: got ${actualAngle}, expected ${expected}`);
    }
    // Narrowed custom limit (e.g. traced gullwing/door with max 0.52 rad) must NOT overshoot to 1.08
    const flJoint = sedan.joints.find((j) => j.role === 'door_fl')!;
    flJoint.limits = [-0.52, 0];
    animateRigJoints(sedan, bases, 1.0, 0);
    const flEul = new THREE.Euler().setFromQuaternion(sedan.partsByName.get(flJoint.nodeName)!.quaternion, 'XYZ');
    assert.ok(Math.abs(flEul.y - -0.52) < 1e-4);
  } finally {
    sedan.dispose();
  }

  // 2. minivan: sliding doors translate prismatically and do NOT rotate
  const van = buildProceduralVehicle({ ...DEFAULT_LOADOUT, archetype: 'minivan' });
  try {
    const bases = captureBases(van);
    animateRigJoints(van, bases, 1.0, 0);
    const slideJoints = van.joints.filter((j) => j.nodeName.startsWith('door_slide_'));
    assert.ok(slideJoints.length >= 2, 'expected minivan prismatic door_slide_* joints');
    for (const sj of slideJoints) {
      assert.equal(sj.kind, 'prismatic');
      const node = van.partsByName.get(sj.nodeName)!;
      const base = bases.get(sj.nodeName)!;
      assert.ok(node.position.distanceTo(base) > 0.35, `minivan ${sj.nodeName} should translate prismatically`);
      assert.ok(Math.abs(node.quaternion.w - 1) < 1e-6, `minivan ${sj.nodeName} must not rotate`);
    }
  } finally {
    van.dispose();
  }

  // 3. suv-4door: liftgate opens to its revolute limit
  const suv = buildProceduralVehicle({ ...DEFAULT_LOADOUT, archetype: 'suv-4door' });
  try {
    const bases = captureBases(suv);
    animateRigJoints(suv, bases, 1.0, 0);
    const lift = suv.joints.find((j) => j.nodeName === 'liftgate');
    assert.ok(lift, 'suv-4door missing liftgate joint');
    assert.equal(lift.kind, 'revolute');
    const liftNode = suv.partsByName.get('liftgate')!;
    const liftEul = new THREE.Euler().setFromQuaternion(liftNode.quaternion, 'XYZ');
    assert.ok(Math.abs(liftEul.x - lift.limits[1]) < 1e-4);
  } finally {
    suv.dispose();
  }
});

test('all 6 VehicleArchetypeIds have vertical 0-deg roll-down window pockets, breakaway fenders, sockets, and SUV 4D structure', () => {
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

      if (entry.archetype === 'suv-4door') {
        for (const req of [
          'door_fl',
          'door_fr',
          'door_rl',
          'door_rr',
          'window_fl',
          'window_fr',
          'window_rl',
          'window_rr',
          'cab_quarter_glass_l',
          'cab_quarter_glass_r',
          'liftgate',
          'IK_Hips_Rear_L',
          'IK_Hips_Rear_R',
        ]) {
          assert.ok(rig.root.getObjectByName(req), `suv-4door missing ${req}`);
        }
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

test('car-4door-trunk, minivan, and suv-4door GLB export round-trip + Rapier WASM joint actuation', async () => {
  ensureHeadlessFileReader();
  await RAPIER.init();

  for (const arch of ['car-4door-trunk', 'minivan', 'suv-4door'] as const) {
    const rig = buildProceduralVehicle({ ...DEFAULT_LOADOUT, archetype: arch });
    let bundle: KhrAssetBundle | null = null;
    try {
      const exported = await exportVehicleGlb(rig);
      assert.equal(exported.validation.valid, true, exported.validation.errors.join('; '));
      bundle = await loadKhrGlb(exported.buffer);

      assert.ok('Socket_Engine' in bundle.sockets, `${arch} missing Socket_Engine`);
      assert.ok('Socket_Radiator' in bundle.sockets, `${arch} missing Socket_Radiator`);
      assert.ok(bundle.scene.getObjectByName('IK_Hips_Rear_L'), `${arch} missing IK_Hips_Rear_L`);

      const { world, jointsByName } = setupRapierFromBundle(bundle);
      try {
        if (arch === 'minivan') {
          const carrierL = jointsByName.get('slide_carrier_l')!;
          const slideL = jointsByName.get('door_slide_l')!;
          const liftgate = jointsByName.get('liftgate')!;
          carrierL.applyTarget(openTargetForLimits(carrierL.limits!));
          slideL.applyTarget(openTargetForLimits(slideL.limits!));
          liftgate.applyTarget(openTargetForLimits(liftgate.limits!));
          for (let i = 0; i < 60; i++) world.step();
          assert.ok(carrierL.getCoordinate() > 0.03, `minivan slide_carrier_l did not pop out`);
          assert.ok(slideL.getCoordinate() > 0.15, `minivan door_slide_l did not slide rearward`);
          assert.ok(Math.abs(liftgate.getCoordinate()) > 0.2, `minivan liftgate did not open`);
        } else {
          const doorFl = jointsByName.get('door_fl')!;
          const doorRl = jointsByName.get('door_rl')!;
          const winFl = jointsByName.get('window_fl')!;
          const rearLid = jointsByName.get(arch === 'suv-4door' ? 'liftgate' : 'trunk')!;
          doorFl.applyTarget(openTargetForLimits(doorFl.limits!));
          doorRl.applyTarget(openTargetForLimits(doorRl.limits!));
          winFl.applyTarget(openTargetForLimits(winFl.limits!));
          rearLid.applyTarget(openTargetForLimits(rearLid.limits!));
          for (let i = 0; i < 60; i++) world.step();
          assert.ok(Math.abs(doorFl.getCoordinate()) > 0.2, `${arch} door_fl did not swing open`);
          assert.ok(Math.abs(doorRl.getCoordinate()) > 0.2, `${arch} door_rl did not swing open`);
          assert.ok(winFl.getCoordinate() < -0.05, `${arch} window_fl did not slide down`);
          assert.ok(Math.abs(rearLid.getCoordinate()) > 0.2, `${arch} rear lid did not open`);
        }
      } finally {
        world.free();
      }
    } finally {
      if (bundle) disposeKhrBundle(bundle);
      rig.dispose();
    }
  }
});

test('all 6 VehicleArchetypeIds survive 180-step Rapier WASM drive/steer/suspension soak and variable dt stability', async () => {
  ensureHeadlessFileReader();
  await RAPIER.init();

  for (const arch of GENUINE_SIX_ARCHETYPES) {
    const rig = buildProceduralVehicle({ ...DEFAULT_LOADOUT, archetype: arch });
    let bundle: KhrAssetBundle | null = null;
    try {
      const exported = await exportVehicleGlb(rig);
      assert.equal(exported.validation.valid, true);
      bundle = await loadKhrGlb(exported.buffer);

      const soak = runRapierSuspensionDriveSoak(bundle, 1 / 60, 180);
      assert.ok(soak.forwardZ > 2.0, `${arch}: expected forward displacement > 2.0m, got ${soak.forwardZ.toFixed(3)}`);
      assert.ok(soak.minUpY > 0.75, `${arch}: expected bounded roll/pitch (up.y=${soak.minUpY.toFixed(3)})`);
      assert.ok(soak.minGroundGap > -0.25, `${arch}: sank through floor (${soak.minGroundGap.toFixed(3)})`);
    } finally {
      if (bundle) disposeKhrBundle(bundle);
      rig.dispose();
    }
  }

  // Variable timestep stability check (dt = 1/120, 1/60, 1/30) across identical 2.0s physical window
  const rig = buildProceduralVehicle({ ...DEFAULT_LOADOUT, archetype: 'suv-4door' });
  let bundle: KhrAssetBundle | null = null;
  try {
    const exported = await exportVehicleGlb(rig);
    bundle = await loadKhrGlb(exported.buffer);
    for (const [dt, steps] of [
      [1 / 120, 240],
      [1 / 60, 120],
      [1 / 30, 60],
    ] as const) {
      const res = runRapierSuspensionDriveSoak(bundle, dt, steps);
      assert.ok(res.forwardZ > 1.2, `dt=${dt}: expected forward displacement > 1.2m, got ${res.forwardZ.toFixed(3)}`);
      assert.ok(res.minUpY > 0.75, `dt=${dt}: unstable tilt (${res.minUpY.toFixed(3)})`);
    }
  } finally {
    if (bundle) disposeKhrBundle(bundle);
    rig.dispose();
  }
});

test('buildTestPadMovement mutates buffers in-place with zero per-frame allocations', () => {
  const joyOut = { x: 0, y: 0 };
  const moveOut = {
    forward: false,
    backward: false,
    steerLeft: false,
    steerRight: false,
    brake: false,
    throttle: 0,
    boost: false,
    throttleUp: false,
    throttleDown: false,
    joystickL: joyOut,
    joystickR: { x: 0, y: 0 },
  };
  const keys = {
    forward: true,
    backward: false,
    leftward: false,
    rightward: true,
    brake: false,
    boost: true,
  };
  const res = buildTestPadMovement(keys, { x: 0.4, y: 0.5 }, { boost: true }, true, true, 0, joyOut, moveOut);
  assert.strictEqual(res, moveOut);
  assert.strictEqual(res.joystickL, joyOut);
  assert.equal(res.forward, true);
  assert.equal(res.steerRight, true);
  assert.equal(res.boost, true);
  assert.ok(res.joystickL!.x > 0);
  assert.equal(res.joystickL!.y, 0);

  const droneRes = buildTestPadMovement(
    { forward: false, backward: true, leftward: false, rightward: false, brake: false, boost: false },
    { x: 0, y: 0 },
    {},
    false,
    false,
    0,
    joyOut,
    moveOut,
  );
  assert.strictEqual(droneRes, moveOut);
  assert.equal(droneRes.throttleDown, true);
});

test('worker vehicle build serialization + Paint segmentation + Shell Tracer round-trips', () => {
  // 1. Worker serialize/hydrate codec parity
  const sourceRig = buildProceduralVehicle({ ...DEFAULT_LOADOUT, archetype: 'suv-4door' });
  try {
    const { payload, transfer } = serializeBuiltVehicleRig(sourceRig);
    assert.ok(transfer.length > 0);
    const hydrated = hydrateBuiltVehicleRig(payload);
    try {
      assert.equal(hydrated.joints.length, sourceRig.joints.length);
      assert.equal(hydrated.wheels.length, sourceRig.wheels.length);
      assert.equal(hydrated.mass.totalMassKg, sourceRig.mass.totalMassKg);
      assert.ok(hydrated.partsByName.has('door_rl'));
      assert.ok(hydrated.partsByName.has('liftgate'));
    } finally {
      hydrated.dispose();
    }
  } finally {
    sourceRig.dispose();
  }

  // 2. Paint segmentation -> compilePaintSessionToVehicleRig
  const paintRig = buildProceduralVehicle({ ...DEFAULT_LOADOUT, archetype: 'pickup' });
  const session = buildPaintSessionFromObject(paintRig.root, {
    rotDeg: [0, 0, 0],
    targetLengthM: 0,
    fuseUncut: true,
    sourceName: 'TestPickup',
  });
  paintRig.dispose();
  try {
    const { wheelCount } = autoSegmentUncutVehicle(session);
    assert.ok(wheelCount >= 4, `expected >= 4 auto-cut wheels, got ${wheelCount}`);
    const compiledPaintRig = compilePaintSessionToVehicleRig(session);
    try {
      assert.ok(compiledPaintRig.wheels.length >= 4);
      assert.ok(compiledPaintRig.mass.totalMassKg > 200);
    } finally {
      compiledPaintRig.dispose();
    }
  } finally {
    session.dispose();
  }

  // 3. Shell Tracer -> compileTracedShellToVehicleRig
  let trace = createEmptyTraceState();
  const pts: [number, number, number][] = [
    [0.85, 0.9, 1.3],
    [0.85, 1.45, 0.9],
    [0.85, 1.45, -0.5],
    [0.85, 0.9, -0.8],
  ];
  for (const p of pts) {
    const res = findOrAddTraceVertex(trace, p, [1, 0, 0]);
    trace = { ...res.state, draftVertexIds: [...res.state.draftVertexIds, res.vertexId] };
  }
  trace = sealDraftPanel(trace, {
    name: 'door_fl',
    role: 'door_fl',
    colorHex: '#d1322c',
    thicknessM: 0.04,
    mirrorX: true,
    bridgeCenter: false,
    hinged: true,
  });
  assert.equal(trace.panels.length, 1);
  const tracedRig = compileTracedShellToVehicleRig(trace, [1.8, 1.5, 4.5]);
  try {
    assert.equal(tracedRig.wheels.length, 4);
    assert.ok(tracedRig.root.getObjectByName('door_fl'));
    assert.ok(tracedRig.root.getObjectByName('door_fr'));
  } finally {
    tracedRig.dispose();
  }
});

test('BoxCar 3D Evolution gene pack/unpack across all 6 archetypes + deterministic breeding', () => {
  for (const arch of GENUINE_SIX_ARCHETYPES) {
    const base: VehicleLoadout = {
      ...DEFAULT_LOADOUT,
      archetype: arch,
      fourDoor: arch === 'pickup-ext',
    };
    const gene = packKolmogorovGene(base);
    const unpacked = unpackKolmogorovGene(gene, DEFAULT_LOADOUT);
    assert.equal(unpacked.archetype, arch, `gene round-trip failed for ${arch}`);
    if (arch === 'pickup-ext') assert.equal(unpacked.fourDoor, true);
  }

  const popA = createInitialPopulation(0x12345678, 8);
  const popB = createInitialPopulation(0x12345678, 8);
  assert.deepEqual(Array.from(popA), Array.from(popB));

  const fitness = new Float32Array(8);
  for (let i = 0; i < 8; i++) {
    fitness[i] = computeFitness(50 + i * 25, 10, 4, 4);
  }
  const nextA = breedNextGeneration(popA, fitness, mulberry32(99), {
    eliteCount: 2,
    immigrantCount: 2,
    tournamentK: 3,
    mutationRate: 0.1,
  });
  const nextB = breedNextGeneration(popB, fitness, mulberry32(99), {
    eliteCount: 2,
    immigrantCount: 2,
    tournamentK: 3,
    mutationRate: 0.1,
  });
  assert.deepEqual(Array.from(nextA), Array.from(nextB));
  assert.equal(nextA[0], popA[7]);
});

test('GarageProjectDocumentV2 lossless round-trip, V1 migration, non-destructive storage failure, and SI clamping', async () => {
  ensureHeadlessFileReader();
  const rig = buildProceduralVehicle({ ...DEFAULT_LOADOUT, archetype: 'suv-4door' });
  const exported = await exportVehicleGlb(rig);
  const session = buildPaintSessionFromObject(rig.root, {
    rotDeg: [0, 0, 0],
    targetLengthM: 0,
    fuseUncut: true,
    sourceName: 'SavedSuv',
  });
  rig.dispose();

  let trace = createEmptyTraceState();
  const t1 = findOrAddTraceVertex(trace, [0.8, 0.9, 1.0], [1, 0, 0]);
  const t2 = findOrAddTraceVertex(t1.state, [0.8, 1.4, 0.6], [1, 0, 0]);
  const t3 = findOrAddTraceVertex(t2.state, [0.8, 0.9, -0.4], [1, 0, 0]);
  trace = sealDraftPanel(
    { ...t3.state, draftVertexIds: [t1.vertexId, t2.vertexId, t3.vertexId] },
    { name: 'door_fl', role: 'door_fl', colorHex: '#d1322c', thicknessM: 0.04, mirrorX: false, bridgeCenter: false, hinged: true },
  );

  try {
    const serializedJson = serializeGarageProject({
      mode: 'test',
      testSource: 'native_khr',
      loadout: {
        ...DEFAULT_LOADOUT,
        archetype: 'suv-4door',
        wheelbaseScale: 99,
        trackScale: 0.01,
        rideHeightM: 12,
        suspensionTravelM: 9,
        thrusterThrustN: 999999,
      },
      partOffsets: {
        hood: [10, -10, 0.5],
      },
      kolmoStyle: true,
      forwardAxis: '-Z',
      worldId: 'speedway',
      gravityId: 'moon',
      nativeKhrCar: {
        fileName: 'suv_saved.glb',
        glbBase64: arrayBufferToBase64(exported.buffer),
      },
      paintSession: serializePaintSession(session),
      traceState: { state: trace, stepIdx: 1, wallThicknessCm: 6 },
    });

    const parsed = parseGarageProject(serializedJson);
    assert.equal(parsed.schemaVersion, 2);
    assert.equal(parsed.mode, 'test');
    assert.equal(parsed.testSource, 'native_khr');
    assert.equal(parsed.loadout.archetype, 'suv-4door');
    // Clamping verification
    assert.equal(parsed.loadout.wheelbaseScale, 1.55);
    assert.equal(parsed.loadout.trackScale, 0.70);
    assert.equal(parsed.loadout.rideHeightM, 0.85);
    assert.equal(parsed.loadout.suspensionTravelM, 0.65);
    assert.equal(parsed.loadout.thrusterThrustN, 150000);
    assert.deepEqual(parsed.partOffsets.hood, [2.5, -2.5, 0.5]);

    assert.equal(parsed.nativeKhrCar?.fileName, 'suv_saved.glb');
    assert.ok(parsed.paintSession && parsed.paintSession.triCount === session.triCount);
    assert.ok(parsed.traceState && parsed.traceState.state.panels.length === 1);

    const restoredPaint = restorePaintSession(parsed.paintSession!);
    try {
      assert.equal(restoredPaint.triCount, session.triCount);
    } finally {
      restoredPaint.dispose();
    }

    // V1 migration test + property-level clamp warning verification
    const v1WithWarnings = parseGarageProjectWithWarnings(
      JSON.stringify({
        schemaVersion: 1,
        loadout: { ...DEFAULT_LOADOUT, archetype: 'minivan', wheelbaseScale: 1.1, rideHeightM: 9.2 },
        partOffsets: {},
        kolmoStyle: true,
        forwardAxis: '-Z',
        worldId: 'pad',
        gravityId: 'mars',
      }),
    );
    assert.equal(v1WithWarnings.migratedFromV1, true);
    assert.equal(v1WithWarnings.document.schemaVersion, 2);
    assert.equal(v1WithWarnings.document.loadout.archetype, 'minivan');
    assert.equal(v1WithWarnings.document.loadout.rideHeightM, 0.85);
    assert.equal(v1WithWarnings.document.nativeKhrCar, null);
    assert.ok(v1WithWarnings.warnings.some((w) => w.includes('rideHeightM')));

    // Non-destructive quota error handling preserves existing storage untouched
    const backing = new Map<string, string>();
    const smallStore: StorageLike = {
      getItem: (k) => backing.get(k) ?? null,
      setItem: (k, v) => backing.set(k, v),
    };
    assert.equal(
      saveGarageProject(
        {
          loadout: { ...DEFAULT_LOADOUT, archetype: 'minivan' },
          partOffsets: {},
          kolmoStyle: false,
          forwardAxis: '+Z',
          worldId: 'c12-city',
          gravityId: 'earth',
        },
        smallStore,
      ),
      true,
    );
    const snapshotBeforeFail = backing.get(GARAGE_PROJECT_STORAGE_KEY);
    const failingStore: StorageLike = {
      getItem: (k) => backing.get(k) ?? null,
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    };
    const failRes = saveGarageProjectWithResult(parsed, failingStore);
    assert.equal(failRes.ok, false);
    assert.equal(backing.get(GARAGE_PROJECT_STORAGE_KEY), snapshotBeforeFail);
    assert.equal(loadSavedGarageProject(smallStore)?.loadout.archetype, 'minivan');
    assert.throws(() => parseGarageProject('{"schemaVersion":999}'), /Unsupported garage project schemaVersion/);
  } finally {
    session.dispose();
  }
});

test('1px crease mask, scalar PBR export, and direct .glb file ingest', async () => {
  ensureHeadlessFileReader();
  assert.ok(VEHICLE_GAUGE.glassThicknessM <= 0.01, 'expected bounded automotive glass thickness');

  // 1) 1px crease attribute hides internal flat quad diagonals (0) and marks 90-deg box corners (1)
  const boxGeo = applyCadCreaseAttributes(new THREE.BoxGeometry(1, 1, 1), 18);
  const cadEdge = boxGeo.getAttribute('_cadEdge') as THREE.BufferAttribute;
  assert.equal(cadEdge.count, 36);
  let zeroCount = 0;
  let oneCount = 0;
  for (let i = 0; i < cadEdge.count; i++) {
    for (const comp of [cadEdge.getX(i), cadEdge.getY(i), cadEdge.getZ(i)]) {
      if (comp === 0) zeroCount++;
      else if (comp === 1) oneCount++;
    }
  }
  // Each of the 12 triangles on a cube has 2 sharp 90-deg edges (1) and 1 coplanar quad diagonal (0)
  assert.equal(zeroCount, 36);
  assert.equal(oneCount, 72);
  boxGeo.dispose();

  // 2) Direct .glb ingest via ingestUniversalGarageFile
  const rig = buildProceduralVehicle({ ...DEFAULT_LOADOUT, archetype: 'pickup' });
  try {
    const exported = await exportVehicleGlb(rig);
    const ingested = await ingestUniversalGarageFile({ name: 'test_pickup.glb', data: exported.buffer });
    assert.equal(ingested.format, 'glb');
    assert.ok(ingested.rawTriCount > 100);
    assert.ok(ingested.nativeKhrBundle, 'expected native KHR bundle recognized on .glb import');
    disposeKhrBundle(ingested.nativeKhrBundle!);
  } finally {
    rig.dispose();
  }
});
