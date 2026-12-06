import * as THREE from 'three';
import type { BuiltVehicleRig } from './vehicleBuilder';

const _tmpAxis = new THREE.Vector3();

/** Two-stage minivan sliding door phase split: 0..0.22 pop-out unlatch, 0.22..1.0 rearward slide. */
export const SLIDE_POP_PHASE = 0.22;

/**
 * Resolves the signed full-open target coordinate (radians for revolute, metres for prismatic)
 * directly from the joint's authored `limits: [min, max]` tuple.
 */
export function resolveJointOpenTarget(
  joint: Pick<BuiltVehicleRig['joints'][number], 'kind' | 'limits'>,
): number {
  if (joint.kind === 'fixed') return 0;
  const [lo, hi] = joint.limits;
  return Math.abs(lo) >= Math.abs(hi) && lo < 0 ? lo : hi;
}

/**
 * Resolves the effective normalized `[0..1]` actuation progress for a joint,
 * checking per-joint overrides first (including paired minivan `slide_carrier_*` <-> `door_slide_*`).
 */
export function resolveJointProgress(
  joint: Pick<BuiltVehicleRig['joints'][number], 'nodeName' | 'role'>,
  doorProgress: number,
  windowProgress: number,
  perJointProgress?: ReadonlyMap<string, number>,
): number {
  if (perJointProgress) {
    const direct = perJointProgress.get(joint.nodeName);
    if (direct !== undefined) return THREE.MathUtils.clamp(direct, 0, 1);
    if (joint.nodeName.startsWith('slide_carrier_')) {
      const side = joint.nodeName.slice('slide_carrier_'.length);
      const paired = perJointProgress.get(`door_slide_${side}`);
      if (paired !== undefined) return THREE.MathUtils.clamp(paired, 0, 1);
    } else if (joint.nodeName.startsWith('door_slide_')) {
      const side = joint.nodeName.slice('door_slide_'.length);
      const paired = perJointProgress.get(`slide_carrier_${side}`);
      if (paired !== undefined) return THREE.MathUtils.clamp(paired, 0, 1);
    }
  }
  return joint.role === 'glass'
    ? THREE.MathUtils.clamp(windowProgress, 0, 1)
    : THREE.MathUtils.clamp(doorProgress, 0, 1);
}

/**
 * Actuates every articulated joint in `targetRig` strictly within its authored `j.limits`
 * (`revolute` via unit-axis quaternion rotation, `prismatic` via linear translation from `basePositions`).
 */
export function animateRigJoints(
  targetRig: BuiltVehicleRig,
  basePositions: ReadonlyMap<string, THREE.Vector3>,
  progress: number,
  windowProgress = progress,
  perJointProgress?: ReadonlyMap<string, number>,
): void {
  const pGlobal = THREE.MathUtils.clamp(progress, 0, 1);
  const wpGlobal = THREE.MathUtils.clamp(windowProgress, 0, 1);

  for (const j of targetRig.joints) {
    const node = targetRig.partsByName.get(j.nodeName);
    if (!node || j.kind === 'fixed') continue;
    const target = resolveJointOpenTarget(j);
    const p = resolveJointProgress(j, pGlobal, wpGlobal, perJointProgress);

    if (j.kind === 'revolute') {
      _tmpAxis.set(j.axis[0], j.axis[1], j.axis[2]);
      if (_tmpAxis.lengthSq() < 1e-8) _tmpAxis.set(0, 1, 0);
      else _tmpAxis.normalize();
      const angle = THREE.MathUtils.clamp(target * p, j.limits[0], j.limits[1]);
      node.quaternion.setFromAxisAngle(_tmpAxis, angle);
    } else {
      const base = basePositions.get(j.nodeName);
      if (!base) continue;
      const travelProgress =
        j.role === 'glass'
          ? p
          : j.nodeName.startsWith('slide_carrier_')
            ? Math.min(1, p / SLIDE_POP_PHASE)
            : j.nodeName.startsWith('door_slide_')
              ? Math.max(0, (p - SLIDE_POP_PHASE) / (1 - SLIDE_POP_PHASE))
              : p;
      const disp = THREE.MathUtils.clamp(target * travelProgress, j.limits[0], j.limits[1]);
      node.position.set(
        base.x + j.axis[0] * disp,
        base.y + j.axis[1] * disp,
        base.z + j.axis[2] * disp,
      );
    }
  }
}
