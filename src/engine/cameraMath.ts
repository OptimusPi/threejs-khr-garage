import * as THREE from 'three';

export const GARAGE_CAMERA_FRAME_FILL = 0.72;

export interface PerspectiveCameraFit {
  position: [number, number, number];
  target: [number, number, number];
}

/** Y translation for a Z-axis half-turn around the vehicle bounds center. */
export function computeCenteredFlipY(bounds: THREE.Box3): number {
  if (bounds.isEmpty()) throw new Error('computeCenteredFlipY requires non-empty bounds');
  return bounds.min.y + bounds.max.y;
}

export function computePerspectiveCameraFit(
  bounds: THREE.Box3,
  aspect: number,
  verticalFovDegrees: number,
  viewDirection: readonly [number, number, number],
  frameFill = GARAGE_CAMERA_FRAME_FILL
): PerspectiveCameraFit {
  if (bounds.isEmpty() || aspect <= 0 || verticalFovDegrees <= 0 || verticalFovDegrees >= 180 || frameFill <= 0 || frameFill > 1) {
    throw new Error('computePerspectiveCameraFit requires non-empty bounds, a valid camera, and a frame fill in (0, 1]');
  }

  const target = bounds.getCenter(new THREE.Vector3());
  const direction = new THREE.Vector3(...viewDirection).normalize();
  if (direction.lengthSq() < 0.5) throw new Error('computePerspectiveCameraFit requires a non-zero view direction');

  const right = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), direction).normalize();
  const up = new THREE.Vector3().crossVectors(direction, right).normalize();
  const tanHalfFov = Math.tan(THREE.MathUtils.degToRad(verticalFovDegrees) * 0.5);
  const relative = new THREE.Vector3();
  let distance = 0;

  for (const x of [bounds.min.x, bounds.max.x]) {
    for (const y of [bounds.min.y, bounds.max.y]) {
      for (const z of [bounds.min.z, bounds.max.z]) {
        relative.set(x, y, z).sub(target);
        const towardCamera = relative.dot(direction);
        const horizontalDistance = Math.abs(relative.dot(right)) / (frameFill * tanHalfFov * aspect);
        const verticalDistance = Math.abs(relative.dot(up)) / (frameFill * tanHalfFov);
        distance = Math.max(distance, towardCamera + horizontalDistance, towardCamera + verticalDistance);
      }
    }
  }

  const position = target.clone().addScaledVector(direction, distance);
  return { position: position.toArray(), target: target.toArray() };
}

export type EvoFollowSlot = 'leader' | number | null;

export interface OrbitTargetControlsLike {
  target: THREE.Vector3;
  update: () => void;
}

export interface EvoFollowCameraState {
  initialized: boolean;
  unlockedByPan: boolean;
  followVec: THREE.Vector3;
  lastSyncedTarget: THREE.Vector3;
  hasSyncedTarget: boolean;
  lastFollowSlot: EvoFollowSlot;
}

export function createEvoFollowCameraState(initialSlot: EvoFollowSlot = 'leader'): EvoFollowCameraState {
  return {
    initialized: false,
    unlockedByPan: false,
    followVec: new THREE.Vector3(),
    lastSyncedTarget: new THREE.Vector3(),
    hasSyncedTarget: false,
    lastFollowSlot: initialSlot,
  };
}

const _camDelta = new THREE.Vector3();
const _defaultChaseOffset = new THREE.Vector3(-8.5, 5.8, -15.5);

/**
 * Updates the Evolution camera while respecting manual user pans on OrbitControls:
 * - Orbiting / zooming leaves `orbit.target` unchanged, keeping follow locked.
 * - Manual panning moves `orbit.target` away from `lastSyncedTarget`, immediately
 *   unlocking follow (`unlockedNow: true`) without clobbering `orbit.target` or `camera.position`.
 */
export function stepEvoFollowCamera(
  state: EvoFollowCameraState,
  followSlot: EvoFollowSlot,
  carPos: THREE.Vector3 | null,
  camera: { position: THREE.Vector3 },
  orbit: OrbitTargetControlsLike | null,
  dt: number,
): { unlockedNow: boolean; activeFollow: boolean } {
  if (followSlot !== state.lastFollowSlot) {
    state.lastFollowSlot = followSlot;
    if (followSlot !== null) {
      state.unlockedByPan = false;
      state.hasSyncedTarget = false;
      state.initialized = false;
    }
  }

  if (followSlot === null || state.unlockedByPan || !carPos) {
    orbit?.update();
    return { unlockedNow: false, activeFollow: false };
  }

  // Detect manual pan: OrbitControls pan shifts `orbit.target`, whereas orbit/zoom leaves `orbit.target` untouched
  if (state.hasSyncedTarget && orbit && orbit.target.distanceToSquared(state.lastSyncedTarget) > 1e-3) {
    state.unlockedByPan = true;
    state.hasSyncedTarget = false;
    orbit.update();
    return { unlockedNow: true, activeFollow: false };
  }

  if (!state.initialized) {
    state.initialized = true;
    state.followVec.copy(carPos);
    camera.position.copy(state.followVec).add(_defaultChaseOffset);
  } else {
    const alpha = 1 - Math.exp(-Math.max(0, dt) / 0.1);
    _camDelta.copy(state.followVec);
    state.followVec.lerp(carPos, alpha);
    _camDelta.subVectors(state.followVec, _camDelta);
    camera.position.add(_camDelta);
  }

  if (orbit) {
    orbit.target.copy(state.followVec);
    orbit.update();
    state.lastSyncedTarget.copy(orbit.target);
    state.hasSyncedTarget = true;
  }

  return { unlockedNow: false, activeFollow: true };
}
