import * as THREE from 'three';
import {
  ATTACHED_PANEL_INTERACTION_GROUPS,
  assertSceneIdentityWorldScale,
  disposeKhrBundle,
  resolveBodyMassFromColliders,
  type EcctrlPropellerTag,
  type EcctrlWheelTag,
  type KhrAssetBundle,
  type KhrBodySpec,
  type KhrColliderSpec,
  type KhrJointDriveSpec,
} from '@khr3/core';
import { solveWheelLoads } from '@khr3/core/vehicle';
import type { CarConfigType } from '@pinkaphant/ecctrl/vehicle';
import type { KhrJointSpec } from './vehicleSpecs';
import type { BuiltVehicleRig } from './vehicleBuilder';
import {
  ENGINE_TORQUE_CURVE,
  PACEJKA_LAT_SLIP_CURVE,
  PACEJKA_LNG_SLIP_CURVE,
  STEER_ANGLE_CURVE,
} from './driveCurves';

const SOCKET_PREFIX_RE = /^(?:socket|ik)_(.+)$/i;
const VEHICLE_COL_PROPS = { friction: 0.6, restitution: 0.08 };

interface LocalBounds {
  center: [number, number, number];
  size: [number, number, number];
}

function measureJointBounds(root: THREE.Object3D, joints: readonly KhrJointSpec[]): Map<string, LocalBounds> {
  const map = new Map<string, LocalBounds>();
  if (joints.length === 0) return map;
  const wanted = new Set(joints.map((j) => j.nodeName));
  const invTarget = new THREE.Matrix4();
  const rel = new THREE.Matrix4();
  const v = new THREE.Vector3();
  const box = new THREE.Box3();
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
    const c = box.getCenter(new THREE.Vector3());
    const s = box.getSize(new THREE.Vector3());
    map.set(obj.name, {
      center: [c.x, c.y, c.z],
      size: [Math.max(0.04, s.x), Math.max(0.04, s.y), Math.max(0.04, s.z)],
    });
  });
  return map;
}

function normalizeJointAxis(axis: readonly [number, number, number]): {
  primary: 0 | 1 | 2;
  unit: [number, number, number];
} {
  const len = Math.hypot(axis[0], axis[1], axis[2]) || 1;
  const ux = axis[0] / len;
  const uy = axis[1] / len;
  const uz = axis[2] / len;
  const ax = Math.abs(ux);
  const ay = Math.abs(uy);
  const az = Math.abs(uz);
  const primary: 0 | 1 | 2 = ax >= ay && ax >= az ? 0 : ay >= az ? 1 : 2;
  return { primary, unit: [ux, uy, uz] };
}

function buildCarTune(rig: BuiltVehicleRig): Partial<CarConfigType> | undefined {
  const base: Partial<CarConfigType> | undefined =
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
  return base || rig.carConfig ? { ...base, ...rig.carConfig } : undefined;
}

export function rigToKhrBundle(rig: BuiltVehicleRig, consumeRigRoot = false): KhrAssetBundle {
  if (rig.chassisColliders.length === 0) {
    throw new Error(`rigToKhrBundle: chassis "${rig.chassisGroup.name || rig.root.name}" has no physical colliders`);
  }

  const scene = consumeRigRoot ? rig.root : rig.root.clone(true);
  if (!consumeRigRoot) {
    const matMap = new Map<THREE.Material, THREE.Material>();
    scene.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      obj.geometry = obj.geometry.clone();
      const cloneMat = (m: THREE.Material) => {
        let hit = matMap.get(m);
        if (!hit) {
          hit = m.clone();
          matMap.set(m, hit);
        }
        return hit;
      };
      obj.material = Array.isArray(obj.material) ? obj.material.map(cloneMat) : cloneMat(obj.material);
    });
  }
  scene.updateMatrixWorld(true);
  assertSceneIdentityWorldScale(scene);

  const jointBounds = measureJointBounds(scene, rig.joints);
  const tune = buildCarTune(rig);
  const maxSteerAngle = tune?.maxSteerAngle;

  let chassisObj: THREE.Object3D | null = null;
  const objByName = new Map<string, THREE.Object3D>();
  const sockets: Record<string, [number, number, number]> = Object.create(null);
  const wp = new THREE.Vector3();
  const wq = new THREE.Quaternion();

  scene.traverse((obj) => {
    if (obj.name && !objByName.has(obj.name)) objByName.set(obj.name, obj);
    if (obj.name === 'Chassis' && !chassisObj) chassisObj = obj;
    const sockMatch = obj.name ? SOCKET_PREFIX_RE.exec(obj.name) : null;
    if (sockMatch) {
      obj.getWorldPosition(wp);
      sockets[sockMatch[1]!] = [wp.x, wp.y, wp.z];
    }
  });

  const chassisTarget: THREE.Object3D = chassisObj ?? scene;
  if (!chassisTarget.name) chassisTarget.name = 'Chassis';

  const claimed = new Set<string>([chassisTarget.name]);
  const eulerScratch = new THREE.Euler();
  const quatScratch = new THREE.Quaternion();

  const chassisColliders: KhrColliderSpec[] = rig.chassisColliders.map((col) => {
    if (col.rotation) quatScratch.setFromEuler(eulerScratch.set(col.rotation[0], col.rotation[1], col.rotation[2]));
    else quatScratch.identity();
    return {
      shape: { type: 'box', size: [col.size[0], col.size[1], col.size[2]] },
      localPosition: [col.center[0], col.center[1], col.center[2]],
      localQuaternion: [quatScratch.x, quatScratch.y, quatScratch.z, quatScratch.w],
      friction: VEHICLE_COL_PROPS.friction,
      staticFriction: VEHICLE_COL_PROPS.friction,
      dynamicFriction: VEHICLE_COL_PROPS.friction,
      restitution: VEHICLE_COL_PROPS.restitution,
    };
  });

  chassisTarget.getWorldPosition(wp);
  chassisTarget.getWorldQuaternion(wq);
  const solvedChassis = resolveBodyMassFromColliders(
    chassisColliders,
    rig.mass.chassisMassKg,
    [rig.mass.centerOfMass[0], rig.mass.centerOfMass[1], rig.mass.centerOfMass[2]],
    null,
    chassisTarget.name,
  );

  const bodies: KhrBodySpec[] = [
    {
      nodeName: chassisTarget.name,
      isKinematic: false,
      hasExplicitMotion: true,
      hasExplicitCom: true,
      hasExplicitInertia: false,
      hasExplicitInertiaOrientation: false,
      mass: rig.mass.chassisMassKg,
      centerOfMass: solvedChassis.centerOfMass,
      inertiaDiagonal: solvedChassis.inertiaDiagonal,
      inertiaOrientation: solvedChassis.inertiaOrientation,
      localPosition: [wp.x, wp.y, wp.z],
      localQuaternion: [wq.x, wq.y, wq.z, wq.w],
      colliders: chassisColliders,
      joint: null,
      object: chassisTarget,
      role: 'chassis',
    },
  ];

  const invConnQuat = new THREE.Quaternion();
  const connPos = new THREE.Vector3();
  const anchorVec = new THREE.Vector3();
  let jointIndex = 0;

  for (const j of rig.joints) {
    const jObj = objByName.get(j.nodeName);
    if (!jObj || claimed.has(j.nodeName)) continue;
    const bounds = jointBounds.get(j.nodeName);
    const size = j.colliderSize ?? bounds?.size;
    if (!size) continue;
    claimed.add(j.nodeName);

    const center: [number, number, number] = bounds ? [bounds.center[0], bounds.center[1], bounds.center[2]] : [0, 0, 0];
    const colSpec: KhrColliderSpec = {
      shape: { type: 'box', size: [size[0], size[1], size[2]] },
      localPosition: center,
      localQuaternion: [0, 0, 0, 1],
      friction: VEHICLE_COL_PROPS.friction,
      staticFriction: VEHICLE_COL_PROPS.friction,
      dynamicFriction: VEHICLE_COL_PROPS.friction,
      restitution: VEHICLE_COL_PROPS.restitution,
      collisionGroups: ATTACHED_PANEL_INTERACTION_GROUPS,
    };

    const connObj = objByName.get(j.connectedNodeName) ?? chassisTarget;
    const connName = objByName.has(j.connectedNodeName) ? j.connectedNodeName : chassisTarget.name;
    jObj.getWorldPosition(wp);
    jObj.getWorldQuaternion(wq);
    anchorVec
      .copy(wp)
      .sub(connObj.getWorldPosition(connPos))
      .applyQuaternion(connObj.getWorldQuaternion(invConnQuat).invert());

    const { primary, unit } = normalizeJointAxis(j.axis);
    const isFixed = j.kind === 'fixed';
    const drive: KhrJointDriveSpec | null = isFixed
      ? null
      : {
          type: j.kind === 'revolute' ? 'angular' : 'linear',
          mode: 'acceleration',
          axis: primary,
          positionTarget: 0,
          velocityTarget: 0,
          stiffness: j.stiffness,
          damping: j.damping,
        };

    const solvedJointBody = resolveBodyMassFromColliders([colSpec], j.massKg, center, null, j.nodeName);

    bodies.push({
      nodeName: j.nodeName,
      isKinematic: false,
      hasExplicitMotion: true,
      hasExplicitCom: true,
      hasExplicitInertia: false,
      hasExplicitInertiaOrientation: false,
      mass: j.massKg,
      centerOfMass: solvedJointBody.centerOfMass,
      inertiaDiagonal: solvedJointBody.inertiaDiagonal,
      inertiaOrientation: solvedJointBody.inertiaOrientation,
      localPosition: [wp.x, wp.y, wp.z],
      localQuaternion: [wq.x, wq.y, wq.z, wq.w],
      colliders: [colSpec],
      joint: {
        index: jointIndex++,
        nodeName: j.nodeName,
        connectedNodeName: connName,
        kind: j.kind,
        axis: unit,
        limits: isFixed ? null : [j.limits[0], j.limits[1]],
        enableCollision: false,
        drive,
        drives: drive ? [drive] : [],
        anchor1: [anchorVec.x, anchorVec.y, anchorVec.z],
        anchor2: [0, 0, 0],
        role: j.role,
      },
      ...(j.breakawayImpulseNs > 0
        ? {
            breakaway: {
              breakImpulseNs: j.breakawayImpulseNs,
              ...(j.kind !== 'fixed' && j.role?.startsWith('door_')
                ? { latchImpulseNs: Math.round(j.breakawayImpulseNs * 0.45) }
                : {}),
            },
          }
        : {}),
      object: jObj,
      role: j.role,
    });
  }

  const activeWheelTags: EcctrlWheelTag[] = [];
  for (const wheel of rig.wheels) {
    const wObj = objByName.get(wheel.name);
    if (!wObj || claimed.has(wheel.name)) continue;
    claimed.add(wheel.name);
    wObj.getWorldPosition(wp);
    wObj.getWorldQuaternion(wq);
    activeWheelTags.push({
      nodeName: wheel.name,
      object: wObj,
      position: [wp.x, wp.y, wp.z],
      quaternion: [wq.x, wq.y, wq.z, wq.w],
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
  const solvedWheels = solveWheelLoads(activeWheelTags, rig.mass.totalMassKg, rig.mass.centerOfMass);
  const wheels: EcctrlWheelTag[] = solvedWheels.map(({ tag, cornerMassKg, springK, dampingC }) => {
    const sk = r2(springK);
    const dc = r2(dampingC);
    const maxBrakeTorque = r2(cornerMassKg * 9.81 * tag.radius);
    const steerAngle = tag.steer && maxSteerAngle !== undefined ? maxSteerAngle : undefined;
    return {
      ...tag,
      springK: sk,
      dampingC: dc,
      ...(tag.brake ? { maxBrakeTorque } : {}),
      ...(steerAngle !== undefined ? { maxSteeringAngle: steerAngle } : {}),
      lngSlipRatioCurveData: PACEJKA_LNG_SLIP_CURVE,
      latSlipRatioCurveData: PACEJKA_LAT_SLIP_CURVE,
    };
  });

  const propellers: EcctrlPropellerTag[] = [];
  for (const thruster of rig.thrusters) {
    const tObj = objByName.get(thruster.name);
    if (!tObj || claimed.has(thruster.name)) continue;
    claimed.add(thruster.name);
    tObj.getWorldPosition(wp);
    tObj.getWorldQuaternion(wq);
    const propTag: EcctrlPropellerTag & { parentJointNode?: string } = {
      nodeName: thruster.name,
      object: tObj,
      position: [wp.x, wp.y, wp.z],
      quaternion: [wq.x, wq.y, wq.z, wq.w],
      maxThrust: thruster.maxThrust,
      torqueRatio: thruster.torqueRatio,
      invertThrust: thruster.invertThrust,
      invertTorque: thruster.invertTorque,
      ...(thruster.boostMultiplier !== undefined ? { boostMultiplier: thruster.boostMultiplier } : {}),
      ...(thruster.idleSpin !== undefined ? { idleSpin: thruster.idleSpin } : {}),
      ...(thruster.parentJointNode !== undefined ? { parentJointNode: thruster.parentJointNode } : {}),
    };
    propellers.push(propTag);
  }

  let totalDynamicMass = 0;
  const comWorld = new THREE.Vector3();
  const bodyComVec = new THREE.Vector3();
  const bodyQuat = new THREE.Quaternion();
  const bodyPos = new THREE.Vector3();
  for (const b of bodies) {
    if (b.isKinematic) continue;
    totalDynamicMass += b.mass;
    bodyPos.fromArray(b.localPosition);
    bodyQuat.fromArray(b.localQuaternion);
    bodyComVec.fromArray(b.centerOfMass).applyQuaternion(bodyQuat).add(bodyPos);
    comWorld.addScaledVector(bodyComVec, b.mass);
  }
  if (totalDynamicMass > 0) comWorld.divideScalar(totalDynamicMass);

  return {
    scene,
    bodies,
    wheels,
    propellers,
    sockets,
    socketPoses: {},
    totalDynamicMass,
    centerOfMass: [comWorld.x, comWorld.y, comWorld.z],
    ...(tune ? { tune } : {}),
  };
}

export function disposeRigBundle(bundle: KhrAssetBundle): void {
  for (const root of [bundle.scene, ...bundle.wheels.map((w) => w.object), ...bundle.propellers.map((p) => p.object)]) {
    root.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh) || !obj.material) return;
      for (const mat of Array.isArray(obj.material) ? obj.material : [obj.material]) {
        const std = mat as THREE.MeshStandardMaterial;
        if (std.map?.userData?.sharedWheelCache === true) std.map = null;
      }
    });
  }
  disposeKhrBundle(bundle);
}
