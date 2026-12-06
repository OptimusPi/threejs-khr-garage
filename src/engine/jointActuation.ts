import * as THREE from 'three';
import type { BuiltVehicleRig } from './vehicleBuilder';

const _tmpAxis = new THREE.Vector3();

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
 * Actuates every articulated joint in `targetRig` strictly within its authored `j.limits`
 * (`revolute` via unit-axis quaternion rotation, `prismatic` via linear translation from `basePositions`).
 */
export function animateRigJoints(
  targetRig: BuiltVehicleRig,
  basePositions: ReadonlyMap<string, THREE.Vector3>,
  progress: number,
  windowProgress = progress,
): void {
  const p = THREE.MathUtils.clamp(progress, 0, 1);
  const wp = THREE.MathUtils.clamp(windowProgress, 0, 1);

  for (const j of targetRig.joints) {
    const node = targetRig.partsByName.get(j.nodeName);
    if (!node || j.kind === 'fixed') continue;
    const target = resolveJointOpenTarget(j);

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
          ? wp
          : j.nodeName.startsWith('slide_carrier_')
            ? Math.min(1, p * 4)
            : j.nodeName.startsWith('door_slide_')
              ? Math.max(0, (p - 0.25) / 0.75)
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
