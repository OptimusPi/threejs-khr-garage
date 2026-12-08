import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import {
  DOOR_DETENT_STATE,
  DOOR_LATCH_CLOSE_TOL_RAD,
  applyClosedLatch,
  applyDoorDetentState,
  applyRapierBodyMass,
  buildJointRuntime,
  closedTargetForLimits,
  computeDoorSlamTorqueImpulse,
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
import { computeTruckSlicePlanes, DEFAULT_TRUCK_SPEC } from './truckSpec';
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
import { cutConcaveDoorProfileZY } from './doorCutter';
import { disposeRigBundle, rigToKhrBundle } from './rigBundle';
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

test('pickup CAD proportions, sealed cab bulkheads, planar bed_tub, sealed rear wheelhouse, and all-6-archetype unoccluded rear lenses', () => {
  const computeSignedVolume = (mesh: THREE.Mesh): number => {
    const pos = mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    const index = mesh.geometry.getIndex();
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const c = new THREE.Vector3();
    const cross = new THREE.Vector3();
    let vol6 = 0;
    const triCount = index ? index.count / 3 : pos.count / 3;
    for (let i = 0; i < triCount; i++) {
      const i0 = index ? index.getX(i * 3) : i * 3;
      const i1 = index ? index.getX(i * 3 + 1) : i * 3 + 1;
      const i2 = index ? index.getX(i * 3 + 2) : i * 3 + 2;
      a.fromBufferAttribute(pos, i0).applyMatrix4(mesh.matrixWorld);
      b.fromBufferAttribute(pos, i1).applyMatrix4(mesh.matrixWorld);
      c.fromBufferAttribute(pos, i2).applyMatrix4(mesh.matrixWorld);
      cross.crossVectors(b, c);
      vol6 += a.dot(cross);
    }
    return vol6 / 6;
  };

  const withDoubleSide = <T>(meshes: readonly THREE.Mesh[], fn: () => T): T => {
    const saved = new Map<THREE.Material, THREE.Side>();
    for (const m of meshes) {
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      for (const mat of mats) {
        if (!saved.has(mat)) {
          saved.set(mat, mat.side);
          mat.side = THREE.DoubleSide;
        }
      }
    }
    try {
      return fn();
    } finally {
      for (const [mat, side] of saved) {
        mat.side = side;
      }
    }
  };

  // 1. Parametric Slice-Plane & Header Parity Matrix across default, sharp-box, and high-crown shapes
  const shapePoints = [
    { label: 'default', shape: { roofCrownM: 0.024, shoulderRadiusM: 0.058 } },
    { label: 'sharp-box', shape: { roofCrownM: 0, shoulderRadiusM: 0.01 } },
    { label: 'high-crown', shape: { roofCrownM: 0.07, shoulderRadiusM: 0.14 } },
  ] as const;

  for (const { label, shape } of shapePoints) {
    const shapeHull = buildIndexedHull(DEFAULT_TRUCK_SPEC, { shape });
    const slicePlanes = computeTruckSlicePlanes(DEFAULT_TRUCK_SPEC, shape);
    assert.ok(
      Math.abs(slicePlanes.zDoorRear - shapeHull.planes.zDoorRear) <= 0.001,
      `${label}: computeTruckSlicePlanes.zDoorRear (${slicePlanes.zDoorRear}) != hull.planes.zDoorRear (${shapeHull.planes.zDoorRear})`,
    );

    const shapeRig = buildProceduralVehicle({ ...DEFAULT_LOADOUT, archetype: 'pickup' }, {}, { shape });
    try {
      shapeRig.root.updateMatrixWorld(true);
      const cabBox = new THREE.Box3().setFromObject(shapeRig.root.getObjectByName('cab_shell')!);
      const doorBox = new THREE.Box3().setFromObject(shapeRig.root.getObjectByName('door_fl')!);
      const rearGlassBox = new THREE.Box3().setFromObject(shapeRig.root.getObjectByName('rear_cab_glass')!);
      const sideHeaderH = cabBox.max.y - doorBox.max.y;
      const rearHeaderH = cabBox.max.y - rearGlassBox.max.y;
      const bPillarRoofW = doorBox.min.z - shapeHull.frame.zRoofRear;

      assert.ok(
        Math.abs(bPillarRoofW - shapeHull.cabHeaderHeightM) <= 0.002,
        `${label}: B-pillar roofline width ${bPillarRoofW.toFixed(4)} != cabHeaderHeightM ${shapeHull.cabHeaderHeightM.toFixed(4)}`,
      );
      assert.ok(
        Math.abs(rearHeaderH - sideHeaderH) <= 0.006,
        `${label}: rear header ${rearHeaderH.toFixed(4)} != side header ${sideHeaderH.toFixed(4)}`,
      );
    } finally {
      shapeRig.dispose();
    }
  }

  const hull = buildIndexedHull(DEFAULT_TRUCK_SPEC);
  const rig = buildProceduralVehicle({ ...DEFAULT_LOADOUT, archetype: 'pickup' });
  try {
    rig.root.updateMatrixWorld(true);
    const boxOf = (name: string): THREE.Box3 => {
      const obj = rig.root.getObjectByName(name);
      assert.ok(obj, `missing ${name}`);
      return new THREE.Box3().setFromObject(obj);
    };

    const cabBox = boxOf('cab_shell');
    const doorBox = boxOf('door_fl');
    const rearGlassBox = boxOf('rear_cab_glass');
    const chmslBox = boxOf('cab_chmsl');
    const backwallBox = boxOf('cab_backwall');
    const chassisPanBox = boxOf('chassis_pan');
    const bedTubBox = boxOf('bed_tub');
    const rockerBox = boxOf('rocker_l');
    const limeBox = boxOf('lime_corner_l');

    assert.ok(chmslBox.min.y >= rearGlassBox.max.y && chmslBox.max.y <= cabBox.max.y, 'cab_chmsl must sit inside yellow rear header');

    // 2. Closed-solid strictly positive signed volume on key structural meshes
    for (const solidName of ['chassis_pan', 'chassis_wheelhouses', 'bed_tub_shell', 'cab_backwall'] as const) {
      const mesh = rig.root.getObjectByName(solidName) as THREE.Mesh | undefined;
      assert.ok(mesh && mesh instanceof THREE.Mesh, `missing ${solidName} mesh`);
      const vol = computeSignedVolume(mesh);
      assert.ok(vol > 0, `${solidName}: expected strictly positive signed volume, got ${vol}`);
    }

    // 3. Cab backwall seals to beltline & floor pan with 0 mm daylight gap and no duplicate chassis_apron
    assert.equal(rig.root.getObjectByName('chassis_apron'), undefined);
    assert.ok(backwallBox.max.y >= rearGlassBox.min.y, 'cab_backwall must seal up to rear_cab_glass beltline');
    assert.ok(backwallBox.min.y <= chassisPanBox.max.y - 0.015, 'cab_backwall must embed into chassis floor pan');

    // 4. Chassis pan stays strictly below bed_tub floor, bed_tub covers rear chassis shelf, and 0 mm overlap with tailgate_panel
    const tailgatePanel = rig.root.getObjectByName('tailgate_panel') as THREE.Mesh | undefined;
    assert.ok(tailgatePanel && tailgatePanel instanceof THREE.Mesh, 'missing tailgate_panel mesh');
    const tgBox = new THREE.Box3().setFromObject(tailgatePanel);
    assert.ok(chassisPanBox.max.y <= doorBox.min.y + 1e-4, 'chassis_pan must not rise above sill');
    assert.ok(bedTubBox.min.z <= chassisPanBox.min.z - 0.005, 'bed_tub must cover rear chassis shelf when tailgate is hidden');
    assert.ok(
      bedTubBox.min.z <= limeBox.min.z + hull.spec.panelThicknessM + 0.008,
      `bed_tub must reach rear sill inner plane (bedTub.min.z=${bedTubBox.min.z.toFixed(4)}, lime.min.z=${limeBox.min.z.toFixed(4)})`,
    );
    // Verify 0 mm overlap between closed tailgate_panel and bed_tub at floor level
    const tgPos = tailgatePanel.geometry.getAttribute('position') as THREE.BufferAttribute;
    const tgPt = new THREE.Vector3();
    let tgFloorInnerMaxZ = -Infinity;
    for (let i = 0; i < tgPos.count; i++) {
      tgPt.fromBufferAttribute(tgPos, i).applyMatrix4(tailgatePanel.matrixWorld);
      if (tgPt.y <= hull.frame.bedFloorY + 0.015) {
        if (tgPt.z > tgFloorInnerMaxZ) tgFloorInnerMaxZ = tgPt.z;
      }
    }
    assert.ok(
      bedTubBox.min.z >= tgFloorInnerMaxZ + 0.0015,
      `tailgate_panel overlaps bed_tub at floor: bedTub.min.z=${bedTubBox.min.z.toFixed(4)} < tgFloorInnerMaxZ+1.5mm=${(tgFloorInnerMaxZ + 0.0015).toFixed(4)} (tgBox.max.z=${tgBox.max.z.toFixed(4)})`,
    );

    // 5. Rocker sill never rises above sill Y
    assert.ok(rockerBox.max.y <= doorBox.min.y + 1e-4, 'rocker_l must not rise above sill');

    // 6. Full-length bed_tub_shell inner/outer side-wall planarity + wheel-tub base concealment inside chassis_pan
    const bedTubShell = rig.root.getObjectByName('bed_tub_shell') as THREE.Mesh | undefined;
    assert.ok(bedTubShell && bedTubShell instanceof THREE.Mesh, 'missing bed_tub_shell mesh');
    const tubPos = bedTubShell.geometry.getAttribute('position') as THREE.BufferAttribute;
    const yBedFloor = hull.frame.bedFloorY;
    const vA = new THREE.Vector3();
    const vB = new THREE.Vector3();
    const vC = new THREE.Vector3();
    const eBA = new THREE.Vector3();
    const eCA = new THREE.Vector3();
    const nrm = new THREE.Vector3();
    let sideWallTriCount = 0;
    for (let t = 0; t + 2 < tubPos.count; t += 3) {
      vA.fromBufferAttribute(tubPos, t).applyMatrix4(bedTubShell.matrixWorld);
      vB.fromBufferAttribute(tubPos, t + 1).applyMatrix4(bedTubShell.matrixWorld);
      vC.fromBufferAttribute(tubPos, t + 2).applyMatrix4(bedTubShell.matrixWorld);
      const maxY = Math.max(vA.y, vB.y, vC.y);
      const absX = [Math.abs(vA.x), Math.abs(vB.x), Math.abs(vC.x)];
      const minAbsX = Math.min(...absX);
      const xSpread = Math.max(...absX) - minAbsX;
      // Outer skin stays on the authored x = ±xWall plane. The thickness miter is not that plane.
      if (maxY > yBedFloor + 0.08 && minAbsX > hull.frame.xWellIn + 0.08 && xSpread <= 1e-4) {
        eBA.subVectors(vB, vA);
        eCA.subVectors(vC, vA);
        nrm.crossVectors(eBA, eCA).normalize();
        if (Math.abs(nrm.x) > 0.5) {
          sideWallTriCount++;
          assert.ok(
            1 - Math.abs(nrm.x) <= 1e-6 && Math.abs(nrm.y) <= 1e-6 && Math.abs(nrm.z) <= 1e-6,
            `bed_tub_shell longitudinal side-wall triangle non-planar: normal=(${nrm.x}, ${nrm.y}, ${nrm.z})`,
          );
        }
      }
    }
    assert.ok(
      sideWallTriCount >= 40,
      `expected >= 40 longitudinal side-wall triangles across all 5 stops (L/R × inner/outer), got ${sideWallTriCount}`,
    );

    const rearArch = hull.arches.find((a) => a.cz < hull.planes.zCabBack);
    assert.ok(rearArch, 'missing rear arch');
    for (let i = 0; i < tubPos.count; i++) {
      vA.fromBufferAttribute(tubPos, i).applyMatrix4(bedTubShell.matrixWorld);
      if (vA.y < hull.frame.ySill - 1e-4 && Math.abs(vA.z - rearArch.cz) < rearArch.r) {
        assert.ok(
          Math.abs(vA.x) <= hull.frame.xWellIn - 0.002,
          `bed_tub_shell inboard wheel-tub lower edge protrudes outside chassis_pan: |x|=${Math.abs(vA.x).toFixed(4)} > ${(hull.frame.xWellIn - 0.002).toFixed(4)} at y=${vA.y.toFixed(4)}`,
        );
      }
    }
  } finally {
    rig.dispose();
  }

  // 7. All 6 archetypes: all 7 rear lenses unoccluded at [-1/6, 0, +1/6] width under THREE.DoubleSide
  const ray = new THREE.Raycaster();
  const isInsideWheelGroup = (obj: THREE.Object3D): boolean => {
    let cur: THREE.Object3D | null = obj;
    while (cur) {
      if (cur.name.startsWith('wheel_')) return true;
      cur = cur.parent;
    }
    return false;
  };

  const allSevenRearLenses = [
    'taillight_rl_brake',
    'taillight_rl_turn',
    'taillight_rl_rev',
    'taillight_rr_brake',
    'taillight_rr_turn',
    'taillight_rr_rev',
    'cab_chmsl_lens',
  ] as const;

  for (const archId of Object.keys(ARCHETYPE_SPECS) as VehicleArchetypeId[]) {
    const archRig = buildProceduralVehicle({ ...DEFAULT_LOADOUT, archetype: archId });
    try {
      archRig.root.updateMatrixWorld(true);
      const nonWheelMeshes: THREE.Mesh[] = [];
      archRig.root.traverse((child) => {
        if (child instanceof THREE.Mesh && !isInsideWheelGroup(child)) {
          nonWheelMeshes.push(child);
        }
      });

      withDoubleSide(nonWheelMeshes, () => {
        for (const lensName of allSevenRearLenses) {
          const lens = archRig.root.getObjectByName(lensName);
          assert.ok(lens && lens instanceof THREE.Mesh, `${archId}: missing ${lensName}`);
          const box = new THREE.Box3().setFromObject(lens);
          const center = box.getCenter(new THREE.Vector3());
          const size = box.getSize(new THREE.Vector3());
          for (const frac of [-1 / 6, 0, 1 / 6] as const) {
            const sampleX = center.x + size.x * frac;
            ray.set(new THREE.Vector3(sampleX, center.y, center.z - 1.5), new THREE.Vector3(0, 0, 1));
            const hits = ray.intersectObjects(nonWheelMeshes, false);
            assert.equal(
              hits[0]?.object.name,
              lensName,
              `${archId}/${lensName} (xOffset=${frac.toFixed(2)}) occluded by ${hits[0]?.object.name ?? 'nothing'}`,
            );
          }
        }
      });
    } finally {
      archRig.dispose();
    }
  }

  // 8. Pickup & pickup-ext: 2D (x, z) rear wheelhouse grid, zero arch-lip overhang / Z-fight, zero rocker/pan Z-fight, and 0 rear-tire penetrations
  for (const pickupId of ['pickup', 'pickup-ext'] as const) {
    const pSpec = ARCHETYPE_SPECS[pickupId];
    const pRig = buildProceduralVehicle({ ...DEFAULT_LOADOUT, archetype: pickupId });
    try {
      pRig.root.updateMatrixWorld(true);
      const wheelR = DEFAULT_LOADOUT.wheelPuck.radius;
      const wheelW = DEFAULT_LOADOUT.wheelPuck.width;
      const hubY = -wheelR;
      const rearAxleZ = pSpec.axleZList[pSpec.axleZList.length - 1]!;
      const wxAbs = pSpec.widthM * 0.5 - wheelW * 0.42;
      const tireXMin = wxAbs - wheelW * 0.5;
      const tireXMax = wxAbs + wheelW * 0.5;

      const nonWheelMeshes: THREE.Mesh[] = [];
      pRig.root.traverse((child) => {
        if (child instanceof THREE.Mesh && !isInsideWheelGroup(child)) {
          nonWheelMeshes.push(child);
        }
      });

      withDoubleSide(nonWheelMeshes, () => {
        // 2D (x, z) upward wheelhouse seal grid
        for (const dz of [-0.24, -0.12, 0, 0.12, 0.24] as const) {
          for (const xSample of [0.76, 0.78, 0.80, 0.82, 0.84, 0.86] as const) {
            ray.set(new THREE.Vector3(xSample, hubY, rearAxleZ + dz), new THREE.Vector3(0, 1, 0));
            const hits = ray.intersectObjects(nonWheelMeshes, false);
            assert.ok(hits.length > 0, `${pickupId}: upward ray at (${xSample}, dz=${dz}) missed all meshes`);
            const first = hits[0]!;
            assert.ok(
              first.object.name === 'bed_tub_shell' || first.object.name === 'chassis_wheelhouses',
              `${pickupId}@(${xSample}, dz=${dz}): expected bed_tub_shell or chassis_wheelhouses first, hit ${first.object.name} at y=${first.point.y.toFixed(4)}`,
            );
            assert.ok(
              first.point.y < 0.09,
              `${pickupId}@(${xSample}, dz=${dz}): expected seal hit strictly below y=0.09m, got y=${first.point.y.toFixed(4)} on ${first.object.name}`,
            );
          }
        }

        // Outer wheel-arch lip sweep: zero overhang and zero < 1.5 mm Z-fight between truckbed_side_l and chassis_wheelhouses
        const archLipMeshes = nonWheelMeshes.filter(
          (m) => m.name === 'truckbed_side_l' || m.name === 'chassis_wheelhouses',
        );
        for (let xi = 0; xi <= 15; xi++) {
          const xSample = 0.880 + xi * 0.003;
          for (let zi = 0; zi <= 16; zi++) {
            const zSample = rearAxleZ - 0.32 + zi * 0.04;
            ray.set(new THREE.Vector3(xSample, -0.70, zSample), new THREE.Vector3(0, 1, 0));
            const hits = ray.intersectObjects(archLipMeshes, false);
            const bedHit = hits.find((h) => h.object.name === 'truckbed_side_l');
            const linerHit = hits.find((h) => h.object.name === 'chassis_wheelhouses');
            if (bedHit && linerHit) {
              assert.ok(
                Math.abs(linerHit.distance - bedHit.distance) >= 0.0015,
                `${pickupId} arch-lip Z-fight at (${xSample.toFixed(3)}, ${zSample.toFixed(3)}): chassis_wheelhouses d=${linerHit.distance.toFixed(4)} vs truckbed_side_l d=${bedHit.distance.toFixed(4)}`,
              );
              if (bedHit.point.y < 0.06) {
                assert.ok(
                  linerHit.distance >= bedHit.distance + 0.0015,
                  `${pickupId} arch-lip overhang at (${xSample.toFixed(3)}, ${zSample.toFixed(3)}): chassis_wheelhouses d=${linerHit.distance.toFixed(4)} < truckbed_side_l d=${bedHit.distance.toFixed(4)}`,
                );
              }
            }
          }
        }

        // Rocker / chassis_pan sweep: zero < 0.5 mm coplanar hits between chassis_pan and rocker_l
        const rockerPanMeshes = nonWheelMeshes.filter(
          (m) => m.name === 'chassis_pan' || m.name === 'rocker_l',
        );
        for (let xi = 0; xi <= 15; xi++) {
          const xSample = 0.820 + xi * 0.004;
          for (let zi = 0; zi <= 16; zi++) {
            const zSample = -0.80 + zi * 0.10;
            ray.set(new THREE.Vector3(xSample, -0.70, zSample), new THREE.Vector3(0, 1, 0));
            const hits = ray.intersectObjects(rockerPanMeshes, false);
            const panHits = hits.filter((h) => h.object.name === 'chassis_pan');
            const rockerHits = hits.filter((h) => h.object.name === 'rocker_l');
            for (const ph of panHits) {
              for (const rh of rockerHits) {
                assert.ok(
                  Math.abs(ph.distance - rh.distance) >= 0.0005,
                  `${pickupId} rocker_l/chassis_pan coplanar Z-fight at (${xSample.toFixed(3)}, ${zSample.toFixed(3)}): dPan=${ph.distance.toFixed(4)} vs dRocker=${rh.distance.toFixed(4)}`,
                );
              }
            }
          }
        }
      });

      // Assert 0 vertices of bed_tub_shell and chassis_wheelhouses penetrate the r = wheelRadius rear tire cylinder
      const pt = new THREE.Vector3();
      for (const meshName of ['bed_tub_shell', 'chassis_wheelhouses'] as const) {
        const mesh = pRig.root.getObjectByName(meshName) as THREE.Mesh | undefined;
        assert.ok(mesh && mesh instanceof THREE.Mesh, `${pickupId}: missing ${meshName}`);
        const pos = mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
        for (let i = 0; i < pos.count; i++) {
          pt.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
          const absX = Math.abs(pt.x);
          if (absX >= tireXMin && absX <= tireXMax) {
            const radialDist = Math.hypot(pt.y - hubY, pt.z - rearAxleZ);
            assert.ok(
              radialDist >= wheelR - 1e-4,
              `${pickupId}/${meshName} vertex penetrated rear tire cylinder: r=${radialDist.toFixed(4)} < ${wheelR} at (${pt.x.toFixed(3)}, ${pt.y.toFixed(3)}, ${pt.z.toFixed(3)})`,
            );
          }
        }
      }
    } finally {
      pRig.dispose();
    }
  }
});

test('multi-scale 6-archetype parametric sweep: trackScale=0.70..1.45, HullShapeSpec header parity, disjoint wheelhouse + off-peak skirt, and 0 mm tailgate/bed_tub overlap', () => {
  const computeSignedVolume = (mesh: THREE.Mesh): number => {
    const pos = mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    const index = mesh.geometry.getIndex();
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const c = new THREE.Vector3();
    const cross = new THREE.Vector3();
    let vol6 = 0;
    const triCount = index ? index.count / 3 : pos.count / 3;
    for (let i = 0; i < triCount; i++) {
      const i0 = index ? index.getX(i * 3) : i * 3;
      const i1 = index ? index.getX(i * 3 + 1) : i * 3 + 1;
      const i2 = index ? index.getX(i * 3 + 2) : i * 3 + 2;
      a.fromBufferAttribute(pos, i0).applyMatrix4(mesh.matrixWorld);
      b.fromBufferAttribute(pos, i1).applyMatrix4(mesh.matrixWorld);
      c.fromBufferAttribute(pos, i2).applyMatrix4(mesh.matrixWorld);
      cross.crossVectors(b, c);
      vol6 += a.dot(cross);
    }
    return vol6 / 6;
  };

  const withDoubleSide = <T>(meshes: readonly THREE.Mesh[], fn: () => T): T => {
    const saved = new Map<THREE.Material, THREE.Side>();
    for (const m of meshes) {
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      for (const mat of mats) {
        if (!saved.has(mat)) {
          saved.set(mat, mat.side);
          mat.side = THREE.DoubleSide;
        }
      }
    }
    try {
      return fn();
    } finally {
      for (const [mat, side] of saved) mat.side = side;
    }
  };

  const isInsideWheelGroup = (obj: THREE.Object3D): boolean => {
    let cur: THREE.Object3D | null = obj;
    while (cur) {
      if (cur.name.startsWith('wheel_')) return true;
      cur = cur.parent;
    }
    return false;
  };

  const sweepCases = [
    {
      name: 'narrow-0.70-short-wb',
      trackScale: 0.70,
      wheelbaseScale: 0.78,
      rideHeightM: 0.0,
      hullShape: undefined,
    },
    {
      name: 'narrow-0.70-sharp-box',
      trackScale: 0.70,
      wheelbaseScale: 1.0,
      rideHeightM: 0.0,
      hullShape: { roofCrownM: 0, shoulderRadiusM: 0.01, flareOutM: 0 },
    },
    {
      name: 'narrow-0.70-high-crown',
      trackScale: 0.70,
      wheelbaseScale: 1.0,
      rideHeightM: 0.22,
      hullShape: { roofCrownM: 0.08, shoulderRadiusM: 0.15, archClearanceM: 0.038 },
    },
    {
      name: 'wide-1.45-long-wb-flare',
      trackScale: 1.45,
      wheelbaseScale: 1.42,
      rideHeightM: 0.30,
      hullShape: { roofCrownM: 0.05, shoulderRadiusM: 0.10, flareOutM: 0.08, archClearanceM: 0.055 },
    },
  ] as const;

  const ray = new THREE.Raycaster();
  const pt = new THREE.Vector3();
  const allSevenRearLenses = [
    'taillight_rl_brake',
    'taillight_rl_turn',
    'taillight_rl_rev',
    'taillight_rr_brake',
    'taillight_rr_turn',
    'taillight_rr_rev',
    'cab_chmsl_lens',
  ] as const;

  for (const entry of ARCHETYPE_MATRIX) {
    for (const sc of sweepCases) {
      const tag = `${entry.label}@${sc.name}`;
      const loadout: VehicleLoadout = {
        ...DEFAULT_LOADOUT,
        archetype: entry.archetype,
        ...(entry.fourDoor !== undefined ? { fourDoor: entry.fourDoor } : {}),
        trackScale: sc.trackScale,
        wheelbaseScale: sc.wheelbaseScale,
        rideHeightM: sc.rideHeightM,
        hullShape: sc.hullShape,
      };

      const hull = buildArchetypeIndexedHull(
        ARCHETYPE_SPECS[entry.archetype],
        { lod: 1, shape: sc.hullShape },
        loadout,
      );
      assertCleanClosedHull(hull, tag, 4200);
      if (sc.hullShape) {
        assert.ok(Math.abs(hull.shape.roofCrownM - sc.hullShape.roofCrownM) < 1e-6, `${tag}: hull.shape.roofCrownM desync`);
        assert.ok(Math.abs(hull.shape.shoulderRadiusM - sc.hullShape.shoulderRadiusM) < 1e-6, `${tag}: hull.shape.shoulderRadiusM desync`);
      }

      const rig = buildProceduralVehicle(loadout);
      try {
        rig.root.updateMatrixWorld(true);

        // 1. Positive signed volume on core closed solids
        const isPickup = entry.archetype === 'pickup' || entry.archetype === 'pickup-ext';
        const hasLiftgate = entry.archetype === 'minivan' || entry.archetype === 'suv-4door';
        const reqSolids = [
          'chassis_pan',
          'chassis_wheelhouses',
          ...(isPickup ? ['bed_tub_shell'] : []),
          ...(!hasLiftgate ? ['cab_backwall'] : []),
        ];
        for (const sName of reqSolids) {
          const m = rig.root.getObjectByName(sName) as THREE.Mesh | undefined;
          assert.ok(m && m instanceof THREE.Mesh, `${tag}: missing ${sName}`);
          const vol = computeSignedVolume(m);
          assert.ok(vol > 0, `${tag}/${sName}: expected positive signed volume, got ${vol}`);
        }

        // 2. HullShapeSpec-derived header height parity (never hardcoded 0.082 m)
        const cabShell = rig.root.getObjectByName('cab_shell') as THREE.Mesh | undefined;
        const doorFl = rig.root.getObjectByName('door_fl') as THREE.Object3D | undefined;
        assert.ok(cabShell && doorFl, `${tag}: missing cab_shell or door_fl`);
        const cabBox = new THREE.Box3().setFromObject(cabShell);
        const doorPanelFl = rig.root.getObjectByName('door_panel_fl') as THREE.Mesh | undefined;
        assert.ok(doorPanelFl, `${tag}: missing door_panel_fl`);
        const doorPanelBox = new THREE.Box3().setFromObject(doorPanelFl);
        const sideHeaderH = cabBox.max.y - doorPanelBox.max.y;

        if (!hasLiftgate) {
          const rearGlass = rig.root.getObjectByName('rear_cab_glass') as THREE.Mesh | undefined;
          assert.ok(rearGlass, `${tag}: missing rear_cab_glass`);
          const rearGlassBox = new THREE.Box3().setFromObject(rearGlass);
          const rearHeaderH = cabBox.max.y - rearGlassBox.max.y;
          assert.ok(
            Math.abs(rearHeaderH - sideHeaderH) <= 0.010,
            `${tag}: rear header ${rearHeaderH.toFixed(4)} != side header ${sideHeaderH.toFixed(4)}`,
          );
        }

        // 3. Zero tire cylinder penetration across ALL wheels (front + rear) even at trackScale = 0.70
        const tireCheckMeshes = ['chassis_wheelhouses', 'chassis_pan', ...(isPickup ? ['bed_tub_shell'] : [])];
        for (const w of rig.wheels) {
          const wxAbs = Math.abs(w.position[0]);
          const tireXMin = wxAbs - w.width * 0.5 + 0.001;
          const tireXMax = wxAbs + w.width * 0.5 - 0.001;
          const hubY = w.position[1];
          const az = w.position[2];
          for (const mName of tireCheckMeshes) {
            const m = rig.root.getObjectByName(mName) as THREE.Mesh;
            const pos = m.geometry.getAttribute('position') as THREE.BufferAttribute;
            for (let i = 0; i < pos.count; i++) {
              pt.fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld);
              const ax = Math.abs(pt.x);
              if (ax >= tireXMin && ax <= tireXMax) {
                const rad = Math.hypot(pt.y - hubY, pt.z - az);
                assert.ok(
                  rad >= w.radius - 1e-3,
                  `${tag}/${mName} penetrated ${w.name} cylinder: r=${rad.toFixed(4)} < ${w.radius} at (${pt.x.toFixed(3)}, ${pt.y.toFixed(3)}, ${pt.z.toFixed(3)})`,
                );
              }
            }
          }
        }

        const nonWheelMeshes: THREE.Mesh[] = [];
        rig.root.traverse((child) => {
          if (child instanceof THREE.Mesh && !isInsideWheelGroup(child)) {
            nonWheelMeshes.push(child);
          }
        });

        // 4. All 7 rear lenses unoccluded at center across extreme trackScale / wheelbaseScale
        withDoubleSide(nonWheelMeshes, () => {
          for (const lensName of allSevenRearLenses) {
            const lens = rig.root.getObjectByName(lensName);
            assert.ok(lens && lens instanceof THREE.Mesh, `${tag}: missing ${lensName}`);
            const box = new THREE.Box3().setFromObject(lens);
            const center = box.getCenter(new THREE.Vector3());
            ray.set(new THREE.Vector3(center.x, center.y, center.z - 1.5), new THREE.Vector3(0, 0, 1));
            const hits = ray.intersectObjects(nonWheelMeshes, false);
            assert.equal(
              hits[0]?.object.name,
              lensName,
              `${tag}/${lensName} occluded by ${hits[0]?.object.name ?? 'nothing'}`,
            );
          }

          // 5. Pickup-specific: disjoint bed_tub_shell vs chassis_wheelhouses, 0 off-peak arch slope gap, and 0 tailgate/bed_tub overlap
          if (isPickup) {
            const bedTubShell = rig.root.getObjectByName('bed_tub_shell') as THREE.Mesh;
            const wheelhouses = rig.root.getObjectByName('chassis_wheelhouses') as THREE.Mesh;
            const tailgateGroup = rig.root.getObjectByName('tailgate') as THREE.Group;
            const tailgatePanel = rig.root.getObjectByName('tailgate_panel') as THREE.Mesh;
            const chassisPan = rig.root.getObjectByName('chassis_pan') as THREE.Mesh;

            const tubBox = new THREE.Box3().setFromObject(bedTubShell);
            const panBox = new THREE.Box3().setFromObject(chassisPan);
            assert.ok(
              tubBox.min.z <= panBox.min.z - 0.004,
              `${tag}: bed_tub (${tubBox.min.z.toFixed(4)}) must cover chassis_pan (${panBox.min.z.toFixed(4)})`,
            );

            // 5a. Static & kinematic revolute sweep [-1.57, 0] zero-overlap check between tailgate_panel and bed_tub_shell
            const tgMeshes = [bedTubShell, tailgatePanel];
            const yFloor = tubBox.min.y + 0.020;
            const yTopCheck = tubBox.max.y - 0.025;
            for (const xFrac of [-0.5, 0, 0.5] as const) {
              const sampleX = xFrac * (tubBox.max.x - 0.04);
              ray.set(new THREE.Vector3(sampleX, yFloor + 0.004, (tubBox.min.z + tubBox.max.z) * 0.5), new THREE.Vector3(0, 0, -1));
              const floorHits = ray.intersectObjects(tgMeshes, false);
              const tgHits = floorHits.filter((h) => h.object === tailgatePanel);
              if (tgHits.length > 0) {
                const tgInnerZ = Math.max(...tgHits.map((h) => h.point.z));
                assert.ok(
                  tubBox.min.z >= tgInnerZ + 0.001,
                  `${tag}: tailgate_panel overlaps bed_tub at x=${sampleX.toFixed(3)}: tubMinZ=${tubBox.min.z.toFixed(4)} vs tgInnerZ=${tgInnerZ.toFixed(4)}`,
                );
              }
            }

            // Kinematic swing across [0, -0.45, -1.0, -1.57] rad: tailgate_panel never enters bed_tub Z envelope
            const savedRotX = tailgateGroup.rotation.x;
            try {
              const tgAttr = tailgatePanel.geometry.getAttribute('position') as THREE.BufferAttribute;
              const rearWallSlope =
                yTopCheck > yFloor + 0.05
                  ? (() => {
                      // Measure bed_tub rear side-wall min Z at yTopCheck
                      let minTopZ = Infinity;
                      const tubAttr = bedTubShell.geometry.getAttribute('position') as THREE.BufferAttribute;
                      for (let i = 0; i < tubAttr.count; i++) {
                        pt.fromBufferAttribute(tubAttr, i).applyMatrix4(bedTubShell.matrixWorld);
                        if (pt.y >= yTopCheck - 0.02) {
                          if (pt.z < minTopZ) minTopZ = pt.z;
                        }
                      }
                      return Number.isFinite(minTopZ) ? (minTopZ - tubBox.min.z) / (yTopCheck - yFloor) : 0;
                    })()
                  : 0;

              for (const alpha of [0, -0.45, -1.0, -1.57] as const) {
                tailgateGroup.rotation.x = alpha;
                tailgateGroup.updateMatrixWorld(true);
                for (let i = 0; i < tgAttr.count; i++) {
                  pt.fromBufferAttribute(tgAttr, i).applyMatrix4(tailgatePanel.matrixWorld);
                  if (pt.y >= yFloor + 0.002 && Math.abs(pt.x) <= tubBox.max.x - 0.002) {
                    const tubRearZAtY = tubBox.min.z + Math.max(0, pt.y - yFloor) * Math.max(0, rearWallSlope);
                    assert.ok(
                      pt.z <= tubRearZAtY - 0.0005,
                      `${tag}: tailgate_panel vertex penetrated bed_tub at alpha=${alpha}: pt.z=${pt.z.toFixed(4)} > tubRearZ=${tubRearZAtY.toFixed(4)} at y=${pt.y.toFixed(3)}`,
                    );
                  }
                }
              }
            } finally {
              tailgateGroup.rotation.x = savedRotX;
              tailgateGroup.updateMatrixWorld(true);
            }

            // 5b. Disjoint 3D intervals + zero off-peak arch slope gap between bed_tub_shell and chassis_wheelhouses
            const rearWheel = rig.wheels.find((w) => w.position[2] < 0 && w.position[0] > 0)!;
            const hubY = rearWheel.position[1];
            const rearAz = rearWheel.position[2];
            const wheelR = rearWheel.radius;
            const whBox = new THREE.Box3().setFromObject(wheelhouses);
            const xOuterLiner = whBox.max.x - 0.012;
            const xInnerTubWall = tubBox.max.x - 0.022;
            const sealPair = [bedTubShell, wheelhouses];

            for (const dzFrac of [-0.68, -0.45, -0.22, 0, 0.22, 0.45, 0.68] as const) {
              const zSample = rearAz + dzFrac * wheelR;
              for (let k = 0; k <= 5; k++) {
                const xSample = THREE.MathUtils.lerp(xInnerTubWall, xOuterLiner, k / 5);
                ray.set(new THREE.Vector3(xSample, hubY - 0.05, zSample), new THREE.Vector3(0, 1, 0));
                const allHits = ray.intersectObjects(nonWheelMeshes, false);
                assert.ok(allHits.length > 0, `${tag}: upward wheelhouse ray missed at (${xSample.toFixed(3)}, dz=${dzFrac})`);
                assert.ok(
                  allHits[0]!.object === bedTubShell || allHits[0]!.object === wheelhouses || allHits[0]!.object.name === 'truckbed_side_l',
                  `${tag}: unexpected upward leak at (${xSample.toFixed(3)}, dz=${dzFrac}) -> hit ${allHits[0]!.object.name}`,
                );

                // Disjointness check where both bed_tub_shell and chassis_wheelhouses overlap in (x, z)
                const pairHits = ray.intersectObjects(sealPair, false);
                const tubHits = pairHits.filter((h) => h.object === bedTubShell);
                const whHits = pairHits.filter((h) => h.object === wheelhouses);
                if (tubHits.length > 0 && whHits.length > 0) {
                  const tubMinY = Math.min(...tubHits.map((h) => h.point.y));
                  const whMaxY = Math.max(...whHits.map((h) => h.point.y));
                  assert.ok(
                    whMaxY <= tubMinY - 0.0008,
                    `${tag}: chassis_wheelhouses overlaps bed_tub_shell at (${xSample.toFixed(3)}, z=${zSample.toFixed(3)}): whMaxY=${whMaxY.toFixed(4)} vs tubMinY=${tubMinY.toFixed(4)}`,
                  );
                }
              }

              // Oblique inward-upward ray testing the off-peak arch slope closure skirt
              if (Math.abs(dzFrac) >= 0.22) {
                const origin = new THREE.Vector3(xOuterLiner - 0.004, hubY + 0.04, zSample);
                const target = new THREE.Vector3(xInnerTubWall - 0.02, tubBox.max.y - 0.04, zSample);
                const dir = target.sub(origin).normalize();
                ray.set(origin, dir);
                const obliqueHits = ray.intersectObjects(nonWheelMeshes, false);
                assert.ok(
                  obliqueHits.length > 0 &&
                    (obliqueHits[0]!.object === wheelhouses || obliqueHits[0]!.object === bedTubShell),
                  `${tag}: off-peak oblique arch ray leaked past skirt at dzFrac=${dzFrac} -> hit ${obliqueHits[0]?.object.name ?? 'sky'}`,
                );
              }
            }
          }
        });
      } finally {
        rig.dispose();
      }
    }
  }
});

test('Phase 2 concave earcut BVH .glb door-cutter: mirror-spike proof, zero seat amputation, multi-material + 64mm B-pillar jambs, and Rapier CLICK-CLACK detents', async () => {
  await RAPIER.init();

  // Build a synthetic monolithic multi-material .glb-style car (`fuseUncut: true`) with:
  // - body paint outer shell (`x = ±0.90 m`)
  // - flush side window glass band (`transparent: true`, `x = ±0.90 m`)
  // - 200 mm protruding left side-mirror housing (`x = 0.90..1.10 m` right inside `door_fl` Z/Y span!)
  // - unpainted interior driver seat & steering wheel inside `Chassis` (`x = 0.42 m`, directly behind `door_fl`)
  // - 4 corner wheels
  const carRoot = new THREE.Group();
  carRoot.name = 'Monolithic_SimReady_Sedan';

  const paintMat = new THREE.MeshStandardMaterial({ name: 'BodyPaint', color: 0xdc2626, roughness: 0.35 });
  const glassMat = new THREE.MeshStandardMaterial({
    name: 'SideGlass',
    color: 0x93c5fd,
    roughness: 0.08,
    transparent: true,
    opacity: 0.32,
  });
  const trimMat = new THREE.MeshStandardMaterial({ name: 'MirrorTrim', color: 0x18181b, roughness: 0.7 });
  const wheelMat = new THREE.MeshStandardMaterial({ name: 'TireRubber', color: 0x111827, roughness: 0.85 });

  const lowerBody = new THREE.Mesh(new THREE.BoxGeometry(1.80, 0.58, 4.20, 2, 3, 12), paintMat);
  lowerBody.position.set(0, 0.56, 0);
  carRoot.add(lowerBody);

  const upperGreenhouse = new THREE.Mesh(new THREE.BoxGeometry(1.78, 0.46, 2.30, 2, 2, 8), glassMat);
  upperGreenhouse.position.set(0, 1.08, -0.05);
  carRoot.add(upperGreenhouse);

  const roofCap = new THREE.Mesh(new THREE.BoxGeometry(1.76, 0.08, 2.10, 2, 1, 6), paintMat);
  roofCap.position.set(0, 1.35, -0.08);
  carRoot.add(roofCap);

  // Protruding 200 mm side mirrors mounted on front doors (`|x| in [0.90, 1.10]`, `y in [0.83, 0.96]`, `z in [0.62, 0.78]`)
  const leftMirror = new THREE.Mesh(new THREE.BoxGeometry(0.20, 0.13, 0.16, 2, 2, 2), trimMat);
  leftMirror.position.set(1.00, 0.895, 0.70);
  carRoot.add(leftMirror);
  const rightMirror = new THREE.Mesh(new THREE.BoxGeometry(0.20, 0.13, 0.16, 2, 2, 2), trimMat);
  rightMirror.position.set(-1.00, 0.895, 0.70);
  carRoot.add(rightMirror);

  // Interior driver seat & steering wheel (untagged inside fused mesh, sitting at `x = 0.42 m` directly behind `door_fl`!)
  const driverSeat = new THREE.Mesh(new THREE.BoxGeometry(0.48, 0.62, 0.52), trimMat);
  driverSeat.position.set(0.42, 0.66, 0.22);
  carRoot.add(driverSeat);

  const steeringWheel = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.18, 0.04, 12), trimMat);
  steeringWheel.rotation.x = Math.PI * 0.36;
  steeringWheel.position.set(0.42, 0.92, 0.64);
  carRoot.add(steeringWheel);

  for (const [wx, wz, name] of [
    [0.84, 1.34, 'wheel_fl'],
    [-0.84, 1.34, 'wheel_fr'],
    [0.84, -1.34, 'wheel_rl'],
    [-0.84, -1.34, 'wheel_rr'],
  ] as const) {
    const wMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.33, 0.33, 0.22, 14), wheelMat);
    wMesh.rotation.z = Math.PI * 0.5;
    wMesh.position.set(wx, 0.33, wz);
    wMesh.name = name;
    carRoot.add(wMesh);
  }
  carRoot.updateMatrixWorld(true);

  const session = buildPaintSessionFromObject(carRoot, {
    rotDeg: [0, 0, 0],
    targetLengthM: 4.2,
    useOriginalUv: true,
    fuseUncut: true,
    sourceName: 'Monolithic_SimReady_Sedan',
  });
  try {
    const segRes = autoSegmentUncutVehicle(session);
    assert.equal(segRes.wheelCount, 4, 'expected 4 auto-segmented wheels');

    // 1. Slice concave 7-vertex front-left door (`door_fl`) with raked A-pillar (`42 deg`) sharing B-pillar `z = 0.04`
    const concaveFrontDoorZY: [number, number][] = [
      [0.04, 0.34],
      [0.92, 0.34],
      [0.92, 0.85], // Lower vertical A-pillar hinge edge (`y in [0.34, 0.85]`)
      [0.54, 1.27], // Concave/raked A-pillar windshield header
      [0.04, 1.27],
      [0.04, 0.82],
      [0.04, 0.56],
    ];
    const cutFl = cutConcaveDoorProfileZY(session, concaveFrontDoorZY, 'door_fl');
    assert.ok(cutFl.doorTriCount > 16, `expected substantial door_fl triangle count, got ${cutFl.doorTriCount}`);
    assert.ok(
      Math.abs(cutFl.partitionedAreaM2 - cutFl.sourceCandidateAreaM2) < 1e-4,
      `door_fl area conservation failed: partitioned=${cutFl.partitionedAreaM2} vs source=${cutFl.sourceCandidateAreaM2}`,
    );
    assert.equal(
      cutFl.needsSyntheticCabinAperture,
      false,
      'BVH probe must detect modeled driver seat/wheel behind door_fl and leave cabin aperture open',
    );

    // 2. Slice concave rear-left door (`door_rl`) with dogleg rear wheel-arch notch sharing B-pillar `z = 0.04`
    const concaveRearDoorZY: [number, number][] = [
      [-0.92, 0.68], // Dogleg above rear wheel arch
      [-0.64, 0.34], // Concave inward turn down to rocker sill!
      [0.04, 0.34],
      [0.04, 1.27],
      [-0.78, 1.27],
      [-0.92, 0.94],
    ];
    const cutRl = cutConcaveDoorProfileZY(session, concaveRearDoorZY, 'door_rl');
    assert.ok(cutRl.doorTriCount > 12, `expected substantial door_rl triangle count, got ${cutRl.doorTriCount}`);
    assert.ok(
      Math.abs(cutRl.partitionedAreaM2 - cutRl.sourceCandidateAreaM2) < 1e-4,
      `door_rl area conservation failed: partitioned=${cutRl.partitionedAreaM2} vs source=${cutRl.sourceCandidateAreaM2}`,
    );

    // 3. Verify ZERO interior seat/steering-wheel triangles were amputated AND ZERO mirror-shadow holes exist on `door_fl`
    const posArr = session.geometry.attributes.position.array as Float32Array;
    let mirrorBehindSkinTrisOnDoor = 0;
    let mirrorHousingTrisOnDoor = 0;
    for (let t = 0; t < session.triCount; t++) {
      const pid = session.triPartIds[t]!;
      const b9 = t * 9;
      const minX = Math.min(posArr[b9]!, posArr[b9 + 3]!, posArr[b9 + 6]!);
      const maxX = Math.max(posArr[b9]!, posArr[b9 + 3]!, posArr[b9 + 6]!);
      const cz = session.triCentroids[t * 3 + 2]!;
      const cy = session.triCentroids[t * 3 + 1]!;

      if (pid === cutFl.doorPartId || pid === cutRl.doorPartId) {
        assert.ok(
          minX >= 0.74,
          `interior seat/steering triangle amputated onto door (minX=${minX.toFixed(3)} < 0.74 m)`,
        );
      }
      if (pid === cutFl.doorPartId && cz >= 0.62 && cz <= 0.78 && cy >= 0.83 && cy <= 0.96) {
        if (maxX > 0.95) mirrorHousingTrisOnDoor++;
        if (maxX <= 0.92 && minX >= 0.86) mirrorBehindSkinTrisOnDoor++;
      }
    }
    assert.ok(mirrorHousingTrisOnDoor > 0, 'expected mounted side mirror housing to move with door_fl');
    assert.ok(
      mirrorBehindSkinTrisOnDoor > 0,
      'expected door outer skin behind protruding side mirror to stay intact on door_fl (zero mirror hole)',
    );

    // 4. Compile into live `BuiltVehicleRig` and verify multi-material groups, 64 mm B-pillar jamb + latch, and vertical hinge
    const compiled = compilePaintSessionToVehicleRig(session);
    try {
      const doorFlMesh = compiled.partsByName.get('door_fl') as THREE.Mesh | undefined;
      const doorRlMesh = compiled.partsByName.get('door_rl') as THREE.Mesh | undefined;
      assert.ok(doorFlMesh && doorFlMesh instanceof THREE.Mesh, 'compiled rig missing door_fl mesh');
      assert.ok(doorRlMesh && doorRlMesh instanceof THREE.Mesh, 'compiled rig missing door_rl mesh');

      // Multi-material preservation: paint + transparent glass + mirror trim + 64mm jamb material groups
      assert.ok(Array.isArray(doorFlMesh.material), 'expected multi-material array on multi-material cut door_fl');
      const matList = doorFlMesh.material as THREE.MeshStandardMaterial[];
      assert.ok(matList.length >= 4, `expected >= 4 materials (paint, glass, trim, jamb) on door_fl, got ${matList.length}`);
      assert.ok(matList.some((m) => m.transparent && m.opacity < 0.5), 'expected transparent window glass material preserved on door_fl');
      assert.ok(doorFlMesh.geometry.groups.length >= 4, 'expected geometry draw groups covering skin materials + jamb');

      // 4-door shared B-pillar `Socket_Latch_DoorFL` & signed outboard `IK_DoorHandle_FL`
      const latchFl = doorFlMesh.getObjectByName('Socket_Latch_DoorFL');
      const handleFl = doorFlMesh.getObjectByName('IK_DoorHandle_FL');
      assert.ok(latchFl && handleFl, 'expected Socket_Latch_DoorFL and IK_DoorHandle_FL on compiled door_fl');
      compiled.root.updateMatrixWorld(true);
      const latchWorld = latchFl.getWorldPosition(new THREE.Vector3());
      const handleWorld = handleFl.getWorldPosition(new THREE.Vector3());
      assert.ok(
        Math.abs(latchWorld.z - 0.04) < 0.14,
        `expected Socket_Latch_DoorFL on shared 4-door B-pillar z≈0.04, got z=${latchWorld.z.toFixed(3)}`,
      );
      assert.ok(
        handleWorld.x > latchWorld.x + 0.04,
        `expected IK_DoorHandle_FL outboard of recessed latch socket (${handleWorld.x.toFixed(3)} <= ${latchWorld.x.toFixed(3)})`,
      );

      // Lower vertical A-pillar hinge axis (`<= 8 deg` from vertical +Y, never tilted along 42 deg windshield!)
      const flJointSpec = compiled.joints.find((j) => j.nodeName === 'door_fl');
      assert.ok(flJointSpec, 'missing KhrJointSpec for door_fl');
      assert.ok(
        flJointSpec.axis[1] >= Math.cos((8.5 * Math.PI) / 180),
        `door_fl hinge axis tilted into raked windshield: axis=[${flJointSpec.axis.map((v) => v.toFixed(3)).join(', ')}]`,
      );

      // 5. Headless Rapier WASM 3-state CLICK-CLACK detent law (`0 -> -0.14 -> -1.05 -> 0 rad`) + striker-timed chassis roll slam!
      const bundle = rigToKhrBundle(compiled);
      try {
        const { world, jointsByName } = setupRapierFromBundle(bundle);
        const doorRt = jointsByName.get('door_fl');
        assert.ok(doorRt && doorRt.limits, 'missing Rapier JointRuntime for door_fl');

        // Detent 1: AJAR_CLICK (-0.14 rad)
        applyDoorDetentState(doorRt, DOOR_DETENT_STATE.AJAR_CLICK);
        for (let i = 0; i < 75; i++) world.step();
        const ajarAngle = doorRt.getCoordinate();
        assert.ok(
          Math.abs(ajarAngle - -0.14) < 0.035,
          `expected AJAR_CLICK near -0.14 rad, got ${ajarAngle.toFixed(4)} rad`,
        );

        // Detent 2: OPEN_DETENT (-1.05 rad, exceeding 0.75 rad physical Ecctrl boarding gate)
        applyDoorDetentState(doorRt, DOOR_DETENT_STATE.OPEN_DETENT);
        for (let i = 0; i < 110; i++) world.step();
        const openAngle = doorRt.getCoordinate();
        assert.ok(
          Math.abs(openAngle - -1.05) < 0.045 && Math.abs(openAngle) >= 0.75,
          `expected OPEN_DETENT near -1.05 rad (>= 0.75 rad boarding clearance), got ${openAngle.toFixed(4)} rad`,
        );

        // Detent 0: Slam back to LATCHED (0 rad), firing rigid `[0, 0]` latch + body-roll torque ONLY on striker arrival!
        const dynChassis = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setCanSleep(false));
        world.createCollider(RAPIER.ColliderDesc.cuboid(0.85, 0.45, 2.0).setMass(1350), dynChassis);

        applyDoorDetentState(doorRt, DOOR_DETENT_STATE.LATCHED);
        let slamStep = -1;
        const closed = closedTargetForLimits(doorRt.limits);
        for (let step = 0; step < 120; step++) {
          world.step();
          if (slamStep < 0 && Math.abs(doorRt.getCoordinate() - closed) <= DOOR_LATCH_CLOSE_TOL_RAD) {
            slamStep = step;
            doorRt.unlatched = false;
            doorRt.positionTarget = closed;
            applyClosedLatch(doorRt);
            const tau = computeDoorSlamTorqueImpulse(1, bundle.totalDynamicMass, [0, 0, 1]);
            dynChassis.applyTorqueImpulse({ x: tau[0], y: tau[1], z: tau[2] }, true);
          }
        }
        assert.ok(slamStep > 3, `expected physical swing duration before striker contact, got step=${slamStep}`);
        assert.ok(
          Math.abs(doorRt.getCoordinate() - closed) <= 0.01,
          `expected rigid closed latch at 0 rad after slam, got ${doorRt.getCoordinate().toFixed(4)}`,
        );
        assert.ok(
          dynChassis.angvel().z > 0.015,
          `expected positive +Z chassis roll response from left-door slam torque, got angvel.z=${dynChassis.angvel().z.toFixed(5)}`,
        );
      } finally {
        disposeRigBundle(bundle);
      }
    } finally {
      compiled.dispose();
    }
  } finally {
    session.dispose();
    disposeKhrBundle({ scene: carRoot, bodies: [], wheels: [], propellers: [], sockets: {}, socketPoses: {}, totalDynamicMass: 0, centerOfMass: [0, 0, 0] });
  }
});
