import * as THREE from 'three';
import type { KhrAssetBundle } from '@khr3/core';
import {
  applyCarRecipe,
  formatKolmogorovGene,
  packKolmogorovGene,
  resetBaseArchetypeLoadout,
  unpackKolmogorovGene,
} from '../vehicleBlueprint';
import type { BuiltVehicleRig } from '../vehicleBuilder';
import {
  DEFAULT_LOADOUT,
  wheelContactPlaneY,
  type VehicleArchetypeId,
  type VehicleLoadout,
  type VehicleSemanticRole,
} from '../vehicleSpecs';

export const COMPILER_CONFORMANCE_CASES = [
  { id: 'stock-pickup', recipe: 'stock-pickup' },
  { id: 'beige-bugatti', recipe: 'beige-bugatti' },
  { id: 'baja-trophy', recipe: 'baja-trophy' },
  { id: 'kei-truck', recipe: 'kei-truck' },
  { id: 'minivan', archetype: 'minivan' },
] as const satisfies readonly { id: string; recipe?: string; archetype?: VehicleArchetypeId }[];

export function createConformanceLoadout(testCase: (typeof COMPILER_CONFORMANCE_CASES)[number]): VehicleLoadout {
  return 'recipe' in testCase
    ? applyCarRecipe(DEFAULT_LOADOUT, testCase.recipe)
    : resetBaseArchetypeLoadout(testCase.archetype);
}

function canonicalize<T>(value: T): T {
  return JSON.parse(JSON.stringify(value, (_key, entry: unknown) => {
    if (typeof entry !== 'number') return entry;
    if (!Number.isFinite(entry)) throw new Error(`Non-finite semantic value: ${String(entry)}`);
    const rounded = Math.round(entry * 1_000_000) / 1_000_000;
    return Object.is(rounded, -0) ? 0 : rounded;
  })) as T;
}

function localPose(object: THREE.Object3D): Record<string, unknown> {
  return {
    position: object.position.toArray(),
    quaternion: object.quaternion.toArray(),
    scale: object.scale.toArray(),
  };
}

function worldPosition(object: THREE.Object3D): number[] {
  return object.getWorldPosition(new THREE.Vector3()).toArray();
}

export function fingerprintBundle(bundle: KhrAssetBundle): Record<string, unknown> {
  const bodies = [...bundle.bodies].sort((a, b) => a.nodeName.localeCompare(b.nodeName)).map((body) => ({
    nodeName: body.nodeName,
    role: body.role,
    isKinematic: body.isKinematic,
    mass: body.mass,
    centerOfMass: body.centerOfMass,
    inertiaDiagonal: body.inertiaDiagonal,
    inertiaOrientation: body.inertiaOrientation,
    localPosition: body.localPosition,
    localQuaternion: body.localQuaternion,
    colliders: body.colliders.map((collider) => ({
      shape: collider.shape,
      localPosition: collider.localPosition,
      localQuaternion: collider.localQuaternion,
      friction: collider.friction,
      staticFriction: collider.staticFriction,
      dynamicFriction: collider.dynamicFriction,
      restitution: collider.restitution,
      frictionCombine: collider.frictionCombine,
      restitutionCombine: collider.restitutionCombine,
      collisionGroups: collider.collisionGroups,
    })),
    joint: body.joint ? {
      nodeName: body.joint.nodeName,
      connectedNodeName: body.joint.connectedNodeName,
      kind: body.joint.kind,
      axis: body.joint.axis,
      limits: body.joint.limits,
      limitStiffness: body.joint.limitStiffness,
      limitDamping: body.joint.limitDamping,
      enableCollision: body.joint.enableCollision,
      drive: body.joint.drive,
      drives: body.joint.drives,
      anchor1: body.joint.anchor1,
      anchor2: body.joint.anchor2,
      role: body.joint.role,
    } : null,
    breakaway: body.breakaway ? { breakImpulseNs: body.breakaway.breakImpulseNs } : undefined,
  }));

  const wheels = [...bundle.wheels].sort((a, b) => a.nodeName.localeCompare(b.nodeName)).map((wheel) => ({
    nodeName: wheel.nodeName,
    position: wheel.position,
    quaternion: wheel.quaternion,
    radius: wheel.radius,
    width: wheel.width,
    steer: wheel.steer,
    steerInvert: wheel.steerInvert,
    drive: wheel.drive,
    driveInvert: wheel.driveInvert,
    brake: wheel.brake,
    travel: wheel.travel,
    sag: wheel.sag,
    springK: wheel.springK,
    dampingC: wheel.dampingC,
    maxBrakeTorque: wheel.maxBrakeTorque,
    maxSteeringAngle: wheel.maxSteeringAngle,
    rollingResistanceCoef: wheel.rollingResistanceCoef,
    wheelDensity: wheel.wheelDensity,
    driveTorqueWeight: wheel.driveTorqueWeight,
    tireGripFactor: wheel.tireGripFactor,
    latFrictionEllipseScale: wheel.latFrictionEllipseScale,
    relaxLngRate: wheel.relaxLngRate,
    relaxLatRate: wheel.relaxLatRate,
  }));

  const propellers = [...bundle.propellers].sort((a, b) => a.nodeName.localeCompare(b.nodeName)).map((propeller) => ({
    nodeName: propeller.nodeName,
    position: propeller.position,
    quaternion: propeller.quaternion,
    maxThrust: propeller.maxThrust,
    torqueRatio: propeller.torqueRatio,
    invertThrust: propeller.invertThrust,
    invertTorque: propeller.invertTorque,
    spinVisual: propeller.spinVisual,
    boostMultiplier: propeller.boostMultiplier,
    idleSpin: propeller.idleSpin,
    maxGimbalAngle: propeller.maxGimbalAngle,
  }));

  return canonicalize({
    bodies,
    wheels,
    propellers,
    totalDynamicMass: bundle.totalDynamicMass,
    centerOfMass: bundle.centerOfMass,
    tune: bundle.tune,
  });
}

export function fingerprintVehicle(
  id: string,
  loadout: VehicleLoadout,
  rig: BuiltVehicleRig,
  bundle: KhrAssetBundle,
): Record<string, unknown> {
  rig.root.updateMatrixWorld(true);
  const bounds = new THREE.Box3().setFromObject(rig.root);
  const roleByPart = new Map<string, VehicleSemanticRole>();
  for (const name of rig.partsByName.keys()) roleByPart.set(name, 'static_part');
  for (const joint of rig.joints) roleByPart.set(joint.nodeName, joint.role);
  for (const wheel of rig.wheels) roleByPart.set(wheel.name, 'wheel');
  for (const thruster of rig.thrusters) roleByPart.set(thruster.name, 'thruster');

  const parts = [...rig.partsByName.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([name, object]) => ({
    name,
    role: object.userData.semanticRole ?? roleByPart.get(name) ?? 'static_part',
    ...localPose(object),
    worldPosition: worldPosition(object),
  }));

  const gene = packKolmogorovGene(loadout);
  const roundTripGene = packKolmogorovGene(unpackKolmogorovGene(gene, loadout));

  return canonicalize({
    id,
    gene: {
      value: gene,
      hex: formatKolmogorovGene(gene),
      roundTripHex: formatKolmogorovGene(roundTripGene),
    },
    loadout,
    root: {
      name: rig.root.name,
      ...localPose(rig.root),
      bounds: {
        min: bounds.min.toArray(),
        max: bounds.max.toArray(),
        size: bounds.getSize(new THREE.Vector3()).toArray(),
        center: bounds.getCenter(new THREE.Vector3()).toArray(),
      },
      wheelContactPlaneY: wheelContactPlaneY(rig.wheels),
    },
    parts,
    mass: rig.mass,
    engineHp: rig.engineHp,
    chassisBox: {
      size: rig.chassisBoxSize,
      center: rig.chassisBoxCenter,
    },
    sourceWheels: rig.wheels,
    sourceThrusters: rig.thrusters,
    native: fingerprintBundle(bundle),
  });
}
