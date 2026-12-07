import * as THREE from 'three';
import { exportKhrGlb, loadKhrGlb, type EcctrlWheelTag, type KhrExportNodeSpec } from '@khr3/core';
import { solveWheelLoads } from '@khr3/core/vehicle';
import type { CarConfigType } from '@pinkaphant/ecctrl/vehicle';
import type {
  ChassisColliderBox,
  CustomShapePartSpec,
  EcctrlPropellerMeta,
  EcctrlWheelMeta,
  ExportForwardAxis,
  GlbValidationReport,
  KhrJointSpec,
  MassSummary,
} from './vehicleSpecs';
import { buildCustomShapeMesh, type BuiltVehicleRig } from './vehicleBuilder';
import {
  ENGINE_TORQUE_CURVE,
  PACEJKA_LAT_SLIP_CURVE,
  PACEJKA_LNG_SLIP_CURVE,
  STEER_ANGLE_CURVE,
} from './driveCurves';

function isFlatMaterial(mat: THREE.Material | undefined): boolean {
  return Boolean(mat && 'flatShading' in mat && (mat as THREE.MeshStandardMaterial).flatShading === true);
}

function bakeFlatNormalsForExport(root: THREE.Object3D): THREE.BufferGeometry[] {
  const tempGeos: THREE.BufferGeometry[] = [];
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh) || !obj.geometry) return;
    const geo = obj.geometry.index ? obj.geometry.toNonIndexed() : obj.geometry.clone();
    const pos = geo.attributes.position as THREE.BufferAttribute | undefined;
    if (!pos || pos.count < 3) {
      geo.dispose();
      return;
    }
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    if (!geo.attributes.normal || mats.every(isFlatMaterial)) {
      geo.computeVertexNormals();
    } else if (mats.some(isFlatMaterial) && geo.groups.length > 0) {
      const flatClone = geo.clone();
      flatClone.computeVertexNormals();
      const srcNrm = flatClone.attributes.normal as THREE.BufferAttribute;
      const dstNrm = geo.attributes.normal as THREE.BufferAttribute;
      for (const grp of geo.groups) {
        if (!isFlatMaterial(mats[grp.materialIndex ?? 0] ?? mats[0])) continue;
        const end = Math.min(dstNrm.count, grp.start + grp.count);
        for (let i = grp.start; i < end; i++) dstNrm.setXYZ(i, srcNrm.getX(i), srcNrm.getY(i), srcNrm.getZ(i));
      }
      flatClone.dispose();
    } else {
      geo.normalizeNormals();
    }
    if (!Array.isArray(obj.material)) geo.clearGroups();
    geo.deleteAttribute('_cadBary');
    geo.deleteAttribute('_cadEdge');
    obj.geometry = geo;
    tempGeos.push(geo);
  });
  return tempGeos;
}

interface LocalBounds {
  center: [number, number, number];
  size: [number, number, number];
}

function measureJointBounds(root: THREE.Object3D, joints: readonly KhrJointSpec[]): Map<string, LocalBounds> {
  const map = new Map<string, LocalBounds>();
  if (joints.length === 0) return map;
  root.updateMatrixWorld(true);
  const wanted = new Set(joints.map((j) => j.nodeName));
  const invTarget = new THREE.Matrix4(), rel = new THREE.Matrix4(), v = new THREE.Vector3(), box = new THREE.Box3();
  root.traverse((obj) => {
    if (!wanted.has(obj.name) || map.has(obj.name)) return;
    invTarget.copy(obj.matrixWorld).invert();
    box.makeEmpty();
    obj.traverse((child) => {
      if (!(child instanceof THREE.Mesh) || !child.geometry) return;
      const pos = child.geometry.attributes.position;
      if (!pos || pos.count === 0) return;
      rel.multiplyMatrices(invTarget, child.matrixWorld);
      for (let i = 0; i < pos.count; i++) box.expandByPoint(v.fromBufferAttribute(pos, i).applyMatrix4(rel));
    });
    if (box.isEmpty()) return;
    const c = box.getCenter(new THREE.Vector3()), s = box.getSize(new THREE.Vector3());
    map.set(obj.name, { center: [c.x, c.y, c.z], size: [Math.max(0.04, s.x), Math.max(0.04, s.y), Math.max(0.04, s.z)] });
  });
  return map;
}

const VEHICLE_COL_PROPS = {
  friction: 0.6,
  restitution: 0.08,
};

export interface EcctrlSceneExtrasTune {
  tune?: Partial<CarConfigType>;
}

function buildEcctrlSceneTune(rig: BuiltVehicleRig): EcctrlSceneExtrasTune {
  const baseCarTune: Partial<CarConfigType> | undefined =
    rig.wheels.length > 0
      ? {
          controlMode: 'VELOCITY',
          engineHorsepower: Math.max(90, Math.round(rig.engineHp)),
          engineMaxRPM: 6500,
          gearRatios: [3.55, 2.18, 1.42, 1.0, 0.82],
          finalDriveRatio: 3.42,
          transmissionMode: 'auto',
          shiftUpRPM: 5600,
          shiftDownRPM: 2300,
          shiftCooldown: 0.32,
          steerRate: Math.round(Math.PI * 2.2 * 1000) / 1000,
          maxSteerAngle: Math.round((Math.PI / 5.5) * 1000) / 1000,
          reverseTorqueScale: 1,
          reverseRPMScale: 0.45,
          engineTorqueCurveData: ENGINE_TORQUE_CURVE,
          steerAngleCurveData: STEER_ANGLE_CURVE,
        }
      : undefined;

  const tune: Partial<CarConfigType> | undefined =
    baseCarTune || rig.carConfig ? { ...baseCarTune, ...rig.carConfig } : undefined;

  return tune ? { tune } : {};
}

function buildKhrSpecsForVehicle(
  root: THREE.Object3D,
  chassisName: string,
  chassisColliders: readonly ChassisColliderBox[],
  joints: readonly KhrJointSpec[],
  mass: MassSummary,
  jointBounds: ReadonlyMap<string, LocalBounds>,
  wheelByName: ReadonlyMap<string, EcctrlWheelMeta>,
  thrusterByName: ReadonlyMap<string, EcctrlPropellerMeta>,
  maxSteerAngle?: number
): KhrExportNodeSpec[] {
  let chassisObj: THREE.Object3D | null = null;
  const objByName = new Map<string, THREE.Object3D>();
  root.traverse((obj) => {
    if (obj.name && !objByName.has(obj.name)) objByName.set(obj.name, obj);
    if (obj.name === chassisName && !chassisObj) chassisObj = obj;
  });
  const chassisTarget: THREE.Object3D = chassisObj ?? root;
  if (!chassisTarget.name) chassisTarget.name = chassisName;

  const claimed = new Set<string>([chassisTarget.name]);
  const specs: KhrExportNodeSpec[] = [
    {
      nodeName: chassisTarget.name,
      motion: { mass: mass.chassisMassKg, centerOfMass: mass.centerOfMass },
      extras: { role: 'chassis' },
    },
  ];

  for (let i = 0; i < chassisColliders.length; i++) {
    const col = chassisColliders[i];
    let colName = col.name || `${chassisTarget.name}_Col_${i}`;
    while (claimed.has(colName) || objByName.has(colName)) colName += `_${i}`;
    claimed.add(colName);

    const colNode = new THREE.Object3D();
    colNode.name = colName;
    colNode.position.set(col.center[0], col.center[1], col.center[2]);
    if (col.rotation) colNode.rotation.set(col.rotation[0], col.rotation[1], col.rotation[2]);
    chassisTarget.add(colNode);

    specs.push({
      nodeName: colName,
      collider: { shape: { type: 'box', size: col.size }, ...VEHICLE_COL_PROPS },
    });
  }

  for (const j of joints) {
    const jObj = objByName.get(j.nodeName);
    if (!jObj || claimed.has(j.nodeName)) continue;
    claimed.add(j.nodeName);

    const bounds = jointBounds.get(j.nodeName);
    const size = j.colliderSize ?? bounds?.size;
    if (!size) continue;
    const center = bounds?.center ?? [0, 0, 0];

    const colNode = new THREE.Object3D();
    colNode.name = `${j.nodeName}_Col`;
    colNode.position.set(center[0], center[1], center[2]);
    jObj.add(colNode);
    claimed.add(colNode.name);

    const jointSpec: NonNullable<KhrExportNodeSpec['joint']> =
      j.kind === 'fixed'
        ? { connectedNodeName: j.connectedNodeName, kind: 'fixed' }
        : {
            connectedNodeName: j.connectedNodeName,
            kind: j.kind,
            axis: j.axis,
            limits: j.limits,
            drive: { mode: 'acceleration', positionTarget: 0, velocityTarget: 0, stiffness: j.stiffness, damping: j.damping },
          };

    specs.push(
      {
        nodeName: j.nodeName,
        motion: { mass: j.massKg, centerOfMass: center },
        joint: jointSpec,
        extras: {
          role: j.role,
          ...(j.breakawayImpulseNs > 0 ? { breakaway: { breakImpulseNs: j.breakawayImpulseNs } } : {}),
        },
      },
      {
        nodeName: colNode.name,
        collider: { shape: { type: 'box', size }, ...VEHICLE_COL_PROPS },
      }
    );
  }

  const activeWheelTags: EcctrlWheelTag[] = [];
  for (const [name, wheel] of wheelByName) {
    const wObj = objByName.get(name);
    if (!wObj || claimed.has(name)) continue;
    claimed.add(name);
    activeWheelTags.push({
      nodeName: name,
      object: wObj,
      position: wheel.position,
      radius: wheel.radius,
      width: wheel.width,
      steer: wheel.steer,
      drive: wheel.drive,
      brake: wheel.brake,
      travel: wheel.travel,
      sag: wheel.sag,
      driveTorqueWeight: wheel.driveTorqueWeight,
      tireGripFactor: wheel.tireGripFactor,
    });
  }

  const r2 = (n: number) => Math.round(n * 100) / 100;
  const solvedWheels = solveWheelLoads(activeWheelTags, mass.totalMassKg, mass.centerOfMass);
  for (const { tag, cornerMassKg, springK, dampingC } of solvedWheels) {
    const wheel = wheelByName.get(tag.nodeName)!;
    const sk = r2(springK);
    const dc = r2(dampingC);
    const maxForce = r2(cornerMassKg * 9.81);
    const maxBrakeTorque = r2(cornerMassKg * 9.81 * wheel.radius);
    const steerAngle = wheel.steer && maxSteerAngle !== undefined ? maxSteerAngle : undefined;
    specs.push({
      nodeName: tag.nodeName,
      wheel: {
        radius: wheel.radius,
        width: wheel.width,
        steering: wheel.steer,
        propulsion: wheel.drive,
        suspensionTravel: wheel.travel,
        suspensionStiffness: sk,
        suspensionDampingCompression: dc,
        suspensionDampingRebound: dc,
        ...(wheel.brake ? { maxForce } : {}),
        ...(steerAngle !== undefined ? { maxSteeringAngle: steerAngle } : {}),
      },
      extras: {
        role: 'wheel',
        ecctrlWheel: {
          ...wheel,
          lngSlipRatioCurveData: PACEJKA_LNG_SLIP_CURVE,
          latSlipRatioCurveData: PACEJKA_LAT_SLIP_CURVE,
          springK: sk,
          dampingC: dc,
          ...(wheel.brake ? { maxBrakeTorque } : {}),
          ...(steerAngle !== undefined ? { maxSteeringAngle: steerAngle } : {}),
        },
      },
    });
  }

  for (const [name, thruster] of thrusterByName) {
    if (!objByName.has(name) || claimed.has(name)) continue;
    claimed.add(name);
    specs.push({ nodeName: name, extras: { role: 'thruster', ecctrlPropeller: thruster } });
  }

  return specs;
}

function finiteArray(value: readonly number[], length?: number): boolean {
  return (length === undefined || value.length === length) && value.every(Number.isFinite);
}

function near(actual: number, expected: number, tolerance = 1e-5): boolean {
  return Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance * Math.max(1, Math.abs(expected));
}

function validateExpectedPayload(actual: unknown, expected: unknown, path: string, errors: string[]): void {
  if (typeof expected === 'number') {
    if (typeof actual !== 'number' || !near(actual, expected)) errors.push(`${path} expected ${expected}, got ${String(actual)}`);
    return;
  }
  if (typeof expected === 'string' || typeof expected === 'boolean' || expected === null) {
    if (actual !== expected) errors.push(`${path} expected ${String(expected)}, got ${String(actual)}`);
    return;
  }
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual) || actual.length !== expected.length) {
      errors.push(`${path} expected ${expected.length} entries`);
      return;
    }
    for (let i = 0; i < expected.length; i++) validateExpectedPayload(actual[i], expected[i], `${path}[${i}]`, errors);
    return;
  }
  if (typeof expected === 'object' && expected !== null) {
    if (typeof actual !== 'object' || actual === null) {
      errors.push(`${path} is missing`);
      return;
    }
    for (const [key, value] of Object.entries(expected)) {
      if (value !== undefined) validateExpectedPayload((actual as Record<string, unknown>)[key], value, `${path}.${key}`, errors);
    }
  }
}

function validateRawJointReferences(buffer: ArrayBuffer): string[] {
  const errors: string[] = [];
  try {
    const view = new DataView(buffer);
    if (buffer.byteLength < 20 || view.getUint32(0, true) !== 0x46546c67) return ['Invalid GLB header'];
    const jsonLength = view.getUint32(12, true);
    if (view.getUint32(16, true) !== 0x4e4f534a || 20 + jsonLength > buffer.byteLength) return ['Invalid GLB JSON chunk'];
    const doc = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 20, jsonLength))) as { nodes?: any[] };
    const nodes = doc.nodes ?? [];
    for (let index = 0; index < nodes.length; index++) {
      const node = nodes[index];
      const joint = node?.extensions?.KHR_physics_rigid_bodies?.joint;
      if (!joint) continue;
      const connected = joint.connectedNode;
      if (!Number.isInteger(connected) || connected < 0 || connected >= nodes.length) {
        errors.push(`Joint "${node.name ?? `node_${index}`}" targets missing connectedNode index ${String(connected)}`);
      }
    }
  } catch (err) {
    errors.push(`Invalid GLB JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
  return errors;
}

/** Reloads the exact bytes and compares their physical semantics with the source rig. */
export async function validateKhrBuffer(
  buffer: ArrayBuffer,
  rig: BuiltVehicleRig,
  sourceColliders: readonly ChassisColliderBox[],
  sceneTune: EcctrlSceneExtrasTune,
  forwardAxis: ExportForwardAxis = '+Z'
): Promise<GlbValidationReport> {
  const errors: string[] = validateRawJointReferences(buffer);
  if (errors.length > 0) return { valid: false, errors };
  try {
    const bundle = await loadKhrGlb(new Uint8Array(buffer));
    const bodyByName = new Map(bundle.bodies.map((body) => [body.nodeName, body]));
    const chassis = bodyByName.get('Chassis') ?? bundle.bodies.find((body) => body.role === 'chassis');
    if (!chassis) errors.push('Missing KHR_physics_rigid_bodies chassis body');
    if (bundle.bodies.length !== rig.joints.length + 1) {
      errors.push(`Body count expected ${rig.joints.length + 1}, got ${bundle.bodies.length}`);
    }

    for (const body of bundle.bodies) {
      const label = `Body "${body.nodeName}"`;
      if (!Number.isFinite(body.mass) || body.mass <= 0) errors.push(`${label} has invalid mass ${String(body.mass)}`);
      if (!finiteArray(body.centerOfMass, 3)) errors.push(`${label} has non-finite center of mass`);
      if (!finiteArray(body.localPosition, 3)) errors.push(`${label} has non-finite transform position`);
      if (!finiteArray(body.localQuaternion, 4) || !near(Math.hypot(...body.localQuaternion), 1)) {
        errors.push(`${label} has an invalid transform quaternion`);
      }
      if (body.colliders.length === 0) errors.push(`${label} has no collider`);
      for (let i = 0; i < body.colliders.length; i++) {
        const collider = body.colliders[i];
        if (!finiteArray(collider.localPosition, 3) || !finiteArray(collider.localQuaternion, 4)) {
          errors.push(`${label} collider ${i} has a non-finite transform`);
        }
        const shape = collider.shape;
        if (shape.type === 'box' && (!finiteArray(shape.size, 3) || shape.size.some((n) => n <= 0))) {
          errors.push(`${label} collider ${i} has invalid box dimensions`);
        }
      }
    }

    if (chassis) {
      if (!near(chassis.mass, rig.mass.chassisMassKg)) errors.push(`Chassis mass expected ${rig.mass.chassisMassKg}, got ${chassis.mass}`);
      for (let i = 0; i < 3; i++) {
        if (!near(chassis.centerOfMass[i], rig.mass.centerOfMass[i])) errors.push(`Chassis centerOfMass[${i}] does not match source`);
      }
      if (chassis.colliders.length !== sourceColliders.length) {
        errors.push(`Chassis collider count expected ${sourceColliders.length}, got ${chassis.colliders.length}`);
      }
      for (let i = 0; i < Math.min(chassis.colliders.length, sourceColliders.length); i++) {
        const actual = chassis.colliders[i];
        const expected = sourceColliders[i];
        if (actual.shape.type !== 'box') {
          errors.push(`Chassis collider "${expected.name}" expected box, got ${actual.shape.type}`);
          continue;
        }
        for (let axis = 0; axis < 3; axis++) {
          if (!near(actual.shape.size[axis], expected.size[axis])) errors.push(`Chassis collider "${expected.name}" size[${axis}] does not match source`);
          if (!near(actual.localPosition[axis], expected.center[axis])) errors.push(`Chassis collider "${expected.name}" center[${axis}] does not match source`);
        }
        const expectedQ = new THREE.Quaternion().setFromEuler(new THREE.Euler(...(expected.rotation ?? [0, 0, 0])));
        const actualQ = new THREE.Quaternion(...actual.localQuaternion);
        if (Math.abs(actualQ.dot(expectedQ)) < 1 - 1e-5) errors.push(`Chassis collider "${expected.name}" rotation does not match source`);
      }
    }

    for (const expected of rig.joints) {
      const body = bodyByName.get(expected.nodeName);
      if (!body) {
        errors.push(`Missing joint body "${expected.nodeName}"`);
        continue;
      }
      if (!body.joint) {
        errors.push(`Joint body "${expected.nodeName}" has no connected joint`);
        continue;
      }
      if (body.joint.kind !== expected.kind) errors.push(`Joint "${expected.nodeName}" kind does not match source`);
      if (body.joint.connectedNodeName !== expected.connectedNodeName) {
        errors.push(`Joint "${expected.nodeName}" expected connected node "${expected.connectedNodeName}", got "${body.joint.connectedNodeName}"`);
      }
      if (!near(body.mass, expected.massKg)) errors.push(`Joint "${expected.nodeName}" mass does not match source`);
      for (let i = 0; i < 3; i++) if (!near(body.joint.axis[i], expected.axis[i])) errors.push(`Joint "${expected.nodeName}" axis[${i}] does not match source`);
      if (expected.kind !== 'fixed') {
        if (!body.joint.limits || !near(body.joint.limits[0], expected.limits[0]) || !near(body.joint.limits[1], expected.limits[1])) {
          errors.push(`Joint "${expected.nodeName}" limits do not match source`);
        }
        if (!body.joint.drive || !near(body.joint.drive.stiffness ?? 0, expected.stiffness) || !near(body.joint.drive.damping ?? 0, expected.damping)) {
          errors.push(`Joint "${expected.nodeName}" suspension/drive tuning does not match source`);
        }
      }
    }

    const wheelByName = new Map(bundle.wheels.map((wheel) => [wheel.nodeName, wheel]));
    if (bundle.wheels.length !== rig.wheels.length) errors.push(`Wheel count expected ${rig.wheels.length}, got ${bundle.wheels.length}`);
    for (const expected of rig.wheels) {
      const actual = wheelByName.get(expected.name);
      if (!actual) {
        errors.push(`Missing wheel "${expected.name}"`);
        continue;
      }
      for (const key of ['radius', 'width', 'travel', 'sag'] as const) {
        if (!near(actual[key], expected[key])) errors.push(`Wheel "${expected.name}" ${key} does not match source`);
      }
      if (actual.steer !== expected.steer || actual.drive !== expected.drive || actual.brake !== expected.brake) {
        errors.push(`Wheel "${expected.name}" steering/drive/brake roles do not match source`);
      }
      if (!actual.lngSlipRatioCurveData?.points?.length || !actual.latSlipRatioCurveData?.points?.length) {
        errors.push(`Wheel "${expected.name}" is missing Pacejka tire curves`);
      } else {
        validateExpectedPayload(actual.lngSlipRatioCurveData, PACEJKA_LNG_SLIP_CURVE, `Wheel "${expected.name}" longitudinal tire curve`, errors);
        validateExpectedPayload(actual.latSlipRatioCurveData, PACEJKA_LAT_SLIP_CURVE, `Wheel "${expected.name}" lateral tire curve`, errors);
      }
    }

    const thrusterByName = new Map(bundle.propellers.map((thruster) => [thruster.nodeName, thruster]));
    if (bundle.propellers.length !== rig.thrusters.length) errors.push(`Thruster count expected ${rig.thrusters.length}, got ${bundle.propellers.length}`);
    for (const expected of rig.thrusters) {
      const actual = thrusterByName.get(expected.name);
      if (!actual) {
        errors.push(`Missing thruster "${expected.name}"`);
        continue;
      }
      if (!near(actual.maxThrust, expected.maxThrust) || actual.maxThrust <= 0) errors.push(`Thruster "${expected.name}" maxForce does not match source`);
      if (!finiteArray(actual.position, 3)) errors.push(`Thruster "${expected.name}" has a non-finite position`);
    }

    const axisSign = forwardAxis === '-Z' ? -1 : 1;
    rig.root.updateWorldMatrix(true, true);
    const sourcePivot = new THREE.Vector3();
    for (const expected of rig.joints) {
      const body = bodyByName.get(expected.nodeName);
      const joint = body?.joint;
      if (!body || !joint) continue;
      if (!bodyByName.has(joint.connectedNodeName)) {
        errors.push(`Joint "${expected.nodeName}" references missing connected body "${joint.connectedNodeName}"`);
      }
      if (!finiteArray(joint.anchor1, 3) || !finiteArray(joint.anchor2, 3)) {
        errors.push(`Joint "${expected.nodeName}" has non-finite anchors`);
        continue;
      }
      const sourceObject = rig.partsByName.get(expected.nodeName) ?? rig.root.getObjectByName(expected.nodeName);
      if (sourceObject) {
        const connectedObject =
          rig.partsByName.get(expected.connectedNodeName) ??
          rig.root.getObjectByName(expected.connectedNodeName) ??
          rig.chassisGroup;
        sourcePivot.setFromMatrixPosition(sourceObject.matrixWorld).applyMatrix4(connectedObject.matrixWorld.clone().invert());
        const expectedAnchor = [sourcePivot.x, sourcePivot.y, sourcePivot.z];
        for (let axis = 0; axis < 3; axis++) {
          if (!near(joint.anchor1[axis], expectedAnchor[axis])) {
            errors.push(`Joint "${expected.nodeName}" parent anchor[${axis}] does not coincide with the source pivot`);
          }
          if (!near(joint.anchor2[axis], 0)) errors.push(`Joint "${expected.nodeName}" child anchor[${axis}] is not at the exported pivot`);
        }
      }
      if (body.role !== expected.role) errors.push(`Body "${expected.nodeName}" role does not match source "${expected.role}"`);
    }
    if (chassis && chassis.role !== 'chassis') errors.push('Chassis body is missing its semantic chassis role');

    const sourceWheelTags: EcctrlWheelTag[] = rig.wheels.flatMap((expected) => {
      const object = rig.partsByName.get(expected.name) ?? rig.root.getObjectByName(expected.name);
      return object ? [{
        nodeName: expected.name,
        object,
        position: expected.position,
        radius: expected.radius,
        width: expected.width,
        steer: expected.steer,
        drive: expected.drive,
        brake: expected.brake,
        travel: expected.travel,
        sag: expected.sag,
        driveTorqueWeight: expected.driveTorqueWeight,
        tireGripFactor: expected.tireGripFactor,
      }] : [];
    });
    const solvedByName = new Map(
      solveWheelLoads(sourceWheelTags, rig.mass.totalMassKg, rig.mass.centerOfMass).map((solved) => [solved.tag.nodeName, solved])
    );
    const r2 = (value: number) => Math.round(value * 100) / 100;
    for (const expected of rig.wheels) {
      const actual = wheelByName.get(expected.name);
      if (!actual) continue;
      const expectedPosition = [axisSign * expected.position[0], expected.position[1], axisSign * expected.position[2]];
      for (let axis = 0; axis < 3; axis++) {
        if (!near(actual.position[axis], expectedPosition[axis])) {
          errors.push(`Wheel "${expected.name}" hub position[${axis}] does not match ${forwardAxis} source coordinates`);
        }
      }
      const solved = solvedByName.get(expected.name);
      if (!solved || !near(actual.springK ?? Number.NaN, r2(solved.springK)) || !near(actual.dampingC ?? Number.NaN, r2(solved.dampingC))) {
        errors.push(`Wheel "${expected.name}" spring/damping values do not match the solved source suspension`);
      }
      if (expected.steer && sceneTune.tune?.maxSteerAngle !== undefined && !near(actual.maxSteeringAngle ?? Number.NaN, sceneTune.tune.maxSteerAngle)) {
        errors.push(`Wheel "${expected.name}" maximum steering angle does not match source`);
      }
    }
    for (const expected of rig.thrusters) {
      const actual = thrusterByName.get(expected.name);
      if (!actual) continue;
      const expectedPosition = [axisSign * expected.position[0], expected.position[1], axisSign * expected.position[2]];
      for (let axis = 0; axis < 3; axis++) {
        if (!near(actual.position[axis], expectedPosition[axis])) {
          errors.push(`Thruster "${expected.name}" position[${axis}] does not match ${forwardAxis} source coordinates`);
        }
      }
    }

    if (sceneTune.tune) validateExpectedPayload(bundle.tune, sceneTune.tune, 'scene.extras.tune', errors);
    if (!Number.isFinite(bundle.totalDynamicMass) || bundle.totalDynamicMass <= 0) {
      errors.push('Exported assembly has invalid total dynamic mass');
    } else if (!near(bundle.totalDynamicMass, rig.mass.totalMassKg)) {
      errors.push(`Total dynamic mass expected ${rig.mass.totalMassKg}, got ${bundle.totalDynamicMass}`);
    }
    if (!finiteArray(bundle.centerOfMass, 3)) errors.push('Exported assembly has a non-finite center of mass');
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
  }
  return { valid: errors.length === 0, errors };
}

export async function exportVehicleGlb(
  rig: BuiltVehicleRig,
  forwardAxis: ExportForwardAxis = '+Z',
  options?: { skipValidation?: boolean }
): Promise<{ buffer: ArrayBuffer; validation: GlbValidationReport }> {
  const clone = rig.root.clone(true);
  if (forwardAxis === '-Z') clone.rotation.y = Math.PI;
  const tempGeos = bakeFlatNormalsForExport(clone);
  try {
    const jointBounds = measureJointBounds(clone, rig.joints);
    if (rig.chassisColliders.length === 0) {
      throw new Error(`exportVehicleGlb: chassis "${rig.chassisGroup.name || rig.root.name}" has no physical colliders`);
    }
    const colliders: readonly ChassisColliderBox[] = rig.chassisColliders;
    const sceneTune = buildEcctrlSceneTune(rig);
    const specs = buildKhrSpecsForVehicle(
      clone,
      'Chassis',
      colliders,
      rig.joints,
      rig.mass,
      jointBounds,
      new Map(rig.wheels.map((w) => [w.name, w])),
      new Map(rig.thrusters.map((t) => [t.name, t])),
      sceneTune.tune?.maxSteerAngle
    );
    const buffer = await exportKhrGlb(
      clone,
      specs,
      Object.keys(sceneTune).length > 0 ? (sceneTune as Record<string, unknown>) : undefined
    );
    if (options?.skipValidation) {
      const rawErrors = validateRawJointReferences(buffer);
      return { buffer, validation: { valid: rawErrors.length === 0, errors: rawErrors } };
    }
    return { buffer, validation: await validateKhrBuffer(buffer, rig, colliders, sceneTune, forwardAxis) };
  } finally {
    for (const g of tempGeos) g.dispose();
  }
}

export async function exportStandaloneShapeGlb(spec: CustomShapePartSpec): Promise<ArrayBuffer> {
  const root = new THREE.Group();
  root.name = spec.name || 'CustomShape';
  const { mesh, material } = buildCustomShapeMesh(spec, `${root.name}_mesh`, true);
  root.add(mesh);
  const tempGeos = bakeFlatNormalsForExport(root);
  try {
    mesh.geometry.computeBoundingBox();
    const sz = new THREE.Vector3();
    mesh.geometry.boundingBox?.getSize(sz);
    return await exportKhrGlb(root, [
      {
        nodeName: root.name,
        motion: { mass: 12, centerOfMass: [0, 0, 0] },
        collider: { shape: { type: 'box', size: [Math.max(0.04, sz.x), Math.max(0.04, sz.y), Math.max(0.04, sz.z)] }, ...VEHICLE_COL_PROPS },
        extras: { role: spec.role },
      },
    ]);
  } finally {
    for (const g of tempGeos) g.dispose();
    mesh.geometry.dispose();
    material.dispose();
  }
}
