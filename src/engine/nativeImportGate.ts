import { inspectGlbBuffer, normalizeGlbBuffer, type GateTurns, type QuarterTurn } from '@khr3/assets/gate';
import type { KhrAssetBundle } from '@khr3/core';

export interface ImportReview {
  rotDeg: readonly [number, number, number];
  targetLengthM: number;
  orientationConfirmed: boolean;
  sizeConfirmed: boolean;
}

export function hasImportReview(review: ImportReview): boolean {
  return review.orientationConfirmed && review.sizeConfirmed &&
    review.rotDeg.every(Number.isFinite) &&
    Number.isFinite(review.targetLengthM) && review.targetLengthM >= 0.05;
}

export function nativeQuarterTurns(degrees: ImportReview['rotDeg']): GateTurns | null {
  function axis(angle: number): QuarterTurn | null {
    const turn = Math.round(angle / 90);
    return Number.isFinite(angle) && Math.abs(angle - turn * 90) < 1e-6
      ? (((turn % 4) + 4) % 4) as QuarterTurn : null;
  }
  const [x, y, z] = degrees.map(axis);
  return x == null || y == null || z == null ? null : [x, y, z];
}

export function prepareNativeGlb(source: ArrayBuffer, initialLengthM: number, review: ImportReview): ArrayBuffer {
  if (!hasImportReview(review)) throw new Error('Confirm orientation and size before driving.');
  const turns = nativeQuarterTurns(review.rotDeg);
  if (!turns) throw new Error('Use multiples of 90° to rotate a rigged vehicle.');
  const resize = review.targetLengthM !== initialLengthM;
  if (!resize && turns.every((n) => n === 0)) return source;
  const { sizeMeters: [width, , length] } = inspectGlbBuffer(source, turns);
  return normalizeGlbBuffer(source, {
    turns,
    axis: width > length ? 'widthX' : 'lengthZ',
    targetMeters: resize ? review.targetLengthM : Math.max(width, length),
  }).glb;
}

/** The normalized GLB must still decode to the same articulated rig and tune. */
export function hasSameNativeRig(before: KhrAssetBundle, after: KhrAssetBundle): boolean {
  const structure = ({ bodies, wheels, propellers, tune, droneTune, flightTune }: KhrAssetBundle) => JSON.stringify({
    bodies: bodies.map(({ nodeName, role, isKinematic, colliders, joint }) =>
      [nodeName, role, isKinematic, colliders.length, joint !== null]).sort(),
    wheels: wheels.map((w) => [
      w.nodeName, w.steer, w.steerInvert, w.drive, w.driveInvert, w.brake,
      w.springK, w.dampingC, w.maxBrakeTorque, w.maxSteeringAngle, w.rollingResistanceCoef,
      w.wheelDensity, w.driveTorqueWeight, w.tireGripFactor, w.latFrictionEllipseScale,
      w.relaxLngRate, w.relaxLatRate, w.lngSlipRatioCurveData, w.latSlipRatioCurveData,
    ]).sort(),
    propellers: propellers.map(({ nodeName }) => nodeName).sort(),
    tune, droneTune, flightTune,
  });
  return structure(before) === structure(after);
}
