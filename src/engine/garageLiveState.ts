import * as THREE from 'three';
import { batch, signal } from '@preact/signals-core';
import { DEFAULT_LOADOUT, type PartOffsetMap, type VehicleLoadout } from './vehicleSpecs';
import { resolveHullShape, type HullShapeSpec } from './indexedHull';
import { buildProceduralVehicle, type BuiltVehicleRig } from './vehicleBuilder';
import { applyHiddenPartNames } from './partVisibility';

const INTERNAL_XRAY_NAMES = new Set([
  'engine', 'radiator', 'gearbox', 'fuel_tank', 'dashboard', 'steering_wheel', 'shifter', 'pedals',
  'seat_fl', 'seat_fr', 'seat_bench', 'seat_rear_bench', 'chassis_floorplate',
]);

const DUMMY_EMPTY_GEO = new THREE.BufferGeometry();

/** Mutable live loadout read directly by `useFrame` and CAD inspectors. */
export const liveLoadoutRef: { current: VehicleLoadout } = { current: DEFAULT_LOADOUT };
/** Signal mirror of `liveLoadoutRef.current` for zero-re-render `@react-three/uikit` readouts & sliders. */
export const liveLoadoutSignal = signal<VehicleLoadout>(DEFAULT_LOADOUT);

/** Mutable reference to the currently mounted procedural build rig (`sceneRigHostRef` child). */
export const liveRigRef: { current: BuiltVehicleRig | null } = { current: null };
/** Captured rest positions for every named node in `liveRigRef.current` (for prismatic joints & move offsets). */
export const liveBasePosMapRef: { current: Map<string, THREE.Vector3> } = { current: new Map() };
/** Monotonic signal bumped whenever `liveRigRef.current` geometry or topology updates in place. */
export const liveRigVersionSignal = signal<number>(0);
/** Live total vehicle mass readout (kg) updated synchronously with zero React re-renders. */
export const liveMassKgSignal = signal<number>(0);

/** Transient animation targets & interactive flags read directly inside `useFrame`. */
export const doorsTargetRef: { current: number } = { current: 0 };
export const windowsTargetRef: { current: number } = { current: 0 };
export const perJointTargetMapRef: { current: Map<string, number> } = { current: new Map() };
export const perJointProgressMapRef: { current: Map<string, number> } = { current: new Map() };
export const steerSweepRef: { current: boolean } = { current: false };
export const throttlePulseRef: { current: boolean } = { current: false };
export const xrayRef: { current: boolean } = { current: false };
export const flippedRef: { current: boolean } = { current: false };
export const hiddenPartsRef: { current: Set<string> } = { current: new Set() };
export const partOffsetsRef: { current: PartOffsetMap } = { current: {} };

/** Dirty flag for synchronous in-place rebuild inside `useFrame`. */
export const dirtyBuildRef: { current: boolean } = { current: false };
export const liveRigBuildErrorSignal = signal<string | null>(null);

/** Callback registered by `App.tsx` to persist/commit `liveLoadoutRef.current` on pointer-up / idle. */
export const commitLoadoutCallbackRef: { current: ((loadout: VehicleLoadout) => void) | null } = { current: null };
/** Optional callback invoked only when rig tree topology changes (archetype switch, 4-door toggle, etc.). */
export const topologyChangeCallbackRef: { current: ((rig: BuiltVehicleRig) => void) | null } = { current: null };

let idleCommitTimer: number | null = null;

export function scheduleCommitLiveLoadout(delayMs = 180): void {
  if (typeof window === 'undefined') return;
  if (idleCommitTimer !== null) window.clearTimeout(idleCommitTimer);
  idleCommitTimer = window.setTimeout(() => {
    idleCommitTimer = null;
    commitLoadoutCallbackRef.current?.(liveLoadoutRef.current);
  }, delayMs);
}

export function flushCommitLiveLoadout(): void {
  if (typeof window !== 'undefined' && idleCommitTimer !== null) {
    window.clearTimeout(idleCommitTimer);
    idleCommitTimer = null;
  }
  commitLoadoutCallbackRef.current?.(liveLoadoutRef.current);
}

export function syncLiveLoadout(next: VehicleLoadout, markDirty = true): void {
  liveLoadoutRef.current = next;
  liveLoadoutSignal.value = next;
  if (markDirty) dirtyBuildRef.current = true;
}

export function syncLivePartOffsets(next: PartOffsetMap, markDirty = true): void {
  partOffsetsRef.current = next;
  if (markDirty) dirtyBuildRef.current = true;
}

export function patchLiveLoadout(patch: Partial<VehicleLoadout>, markDirty = true): VehicleLoadout {
  const next: VehicleLoadout = { ...liveLoadoutRef.current, ...patch };
  syncLiveLoadout(next, markDirty);
  return next;
}

export function patchLiveHullShape(patch: Partial<HullShapeSpec>, markDirty = true): VehicleLoadout {
  const prev = liveLoadoutRef.current;
  const merged = resolveHullShape({ ...prev.hullShape, ...patch });
  return patchLiveLoadout({ hullShape: merged }, markDirty);
}

export function setJointScrubTarget(jointName: string, normalized: number): void {
  const clamped = THREE.MathUtils.clamp(normalized, 0, 1);
  perJointTargetMapRef.current.set(jointName, clamped);
}

export function clearJointScrub(jointName?: string): void {
  if (!jointName) {
    perJointTargetMapRef.current.clear();
    perJointProgressMapRef.current.clear();
    return;
  }
  perJointTargetMapRef.current.delete(jointName);
  perJointProgressMapRef.current.delete(jointName);
  if (jointName.startsWith('door_slide_')) {
    const side = jointName.slice('door_slide_'.length);
    perJointTargetMapRef.current.delete(`slide_carrier_${side}`);
    perJointProgressMapRef.current.delete(`slide_carrier_${side}`);
  } else if (jointName.startsWith('slide_carrier_')) {
    const side = jointName.slice('slide_carrier_'.length);
    perJointTargetMapRef.current.delete(`door_slide_${side}`);
    perJointProgressMapRef.current.delete(`door_slide_${side}`);
  }
}

export function captureRigBasePositions(rig: BuiltVehicleRig): Map<string, THREE.Vector3> {
  const map = new Map<string, THREE.Vector3>();
  for (const [name, obj] of rig.partsByName) {
    map.set(name, obj.position.clone());
  }
  return map;
}

export function applyXrayToRig(rig: BuiltVehicleRig, enabled: boolean): void {
  rig.root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const mat = obj.material as THREE.MeshStandardMaterial;
    if (!mat || mat.name === 'Mat_Glass' || mat.name === 'Mat_MirrorPlane') return;
    let isInternal = false;
    for (let cur: THREE.Object3D | null = obj; cur; cur = cur.parent) {
      if (INTERNAL_XRAY_NAMES.has(cur.name) || cur.name.startsWith('wheel_')) {
        isInternal = true;
        break;
      }
    }
    if (!isInternal) {
      if (mat.transparent !== enabled || mat.opacity !== (enabled ? 0.22 : 1.0)) {
        mat.transparent = enabled;
        mat.opacity = enabled ? 0.22 : 1.0;
        mat.depthWrite = !enabled;
        mat.needsUpdate = true;
      }
    }
  });
}

function disposeGeometryWithBvh(geo: THREE.BufferGeometry): void {
  if (geo === DUMMY_EMPTY_GEO) return;
  const bvhGeo = geo as THREE.BufferGeometry & {
    boundsTree?: unknown;
    disposeBoundsTree?: () => void;
  };
  if (typeof bvhGeo.disposeBoundsTree === 'function' && bvhGeo.boundsTree) {
    bvhGeo.disposeBoundsTree();
  }
  geo.dispose();
}

export function recomputeRigBoundsTrees(rig: BuiltVehicleRig): void {
  rig.root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const geo = obj.geometry as THREE.BufferGeometry & {
      boundsTree?: unknown;
      computeBoundsTree?: () => void;
      disposeBoundsTree?: () => void;
    };
    if (typeof geo.disposeBoundsTree === 'function' && geo.boundsTree) {
      geo.disposeBoundsTree();
    }
    if (typeof geo.computeBoundsTree === 'function') {
      geo.computeBoundsTree();
    }
  });
}

function structuralChildren(obj: THREE.Object3D): THREE.Object3D[] {
  return obj.children.filter((c) => !(c instanceof THREE.LineSegments));
}

function canPatchNodeTreeInPlace(cur: THREE.Object3D, next: THREE.Object3D): boolean {
  if (cur.name !== next.name) return false;
  if ((cur instanceof THREE.Mesh) !== (next instanceof THREE.Mesh)) return false;
  const curKids = structuralChildren(cur);
  const nextKids = structuralChildren(next);
  if (curKids.length !== nextKids.length) return false;
  for (let i = 0; i < curKids.length; i++) {
    if (!canPatchNodeTreeInPlace(curKids[i]!, nextKids[i]!)) return false;
  }
  return true;
}

function syncMaterialInPlace(curMat: THREE.Material, nextMat: THREE.Material): void {
  if (
    (curMat instanceof THREE.MeshPhysicalMaterial || curMat instanceof THREE.MeshStandardMaterial) &&
    (nextMat instanceof THREE.MeshPhysicalMaterial || nextMat instanceof THREE.MeshStandardMaterial)
  ) {
    curMat.name = nextMat.name;
    curMat.color.copy(nextMat.color);
    curMat.roughness = nextMat.roughness;
    curMat.metalness = nextMat.metalness;
    if (curMat.map !== nextMat.map || curMat.roughnessMap !== nextMat.roughnessMap) {
      curMat.map = nextMat.map;
      curMat.roughnessMap = nextMat.roughnessMap;
      curMat.needsUpdate = true;
    }
    curMat.emissive.copy(nextMat.emissive);
    curMat.emissiveIntensity = nextMat.emissiveIntensity;
    curMat.side = nextMat.side;
    if (curMat.name === 'Mat_Glass' || curMat.name === 'Mat_MirrorPlane') {
      curMat.transparent = nextMat.transparent;
      curMat.opacity = nextMat.opacity;
      curMat.depthWrite = nextMat.depthWrite;
    }
    if (curMat instanceof THREE.MeshPhysicalMaterial && nextMat instanceof THREE.MeshPhysicalMaterial) {
      curMat.clearcoat = nextMat.clearcoat;
      curMat.clearcoatRoughness = nextMat.clearcoatRoughness;
    }
    if (curMat.flatShading !== nextMat.flatShading) {
      curMat.flatShading = nextMat.flatShading;
      curMat.needsUpdate = true;
    }
  }
}

function patchNodeTreeInPlace(
  cur: THREE.Object3D,
  next: THREE.Object3D,
  unusedMaterials: Set<THREE.Material>,
  syncedMaterials: Set<THREE.Material>,
): void {
  cur.position.copy(next.position);
  cur.quaternion.copy(next.quaternion);
  cur.scale.copy(next.scale);
  cur.castShadow = next.castShadow;
  cur.receiveShadow = next.receiveShadow;
  cur.userData = next.userData;

  if (cur instanceof THREE.Mesh && next instanceof THREE.Mesh) {
    const oldGeo = cur.geometry;
    cur.geometry = next.geometry;
    next.geometry = DUMMY_EMPTY_GEO;
    disposeGeometryWithBvh(oldGeo);

    const curMat = Array.isArray(cur.material) ? cur.material[0] : cur.material;
    const nextMat = Array.isArray(next.material) ? next.material[0] : next.material;
    if (nextMat) unusedMaterials.add(nextMat);
    if (curMat && nextMat && !syncedMaterials.has(curMat)) {
      syncMaterialInPlace(curMat, nextMat);
      syncedMaterials.add(curMat);
    }

    // Refresh KolmoStyle ink edge overlays attached to this mesh without React re-renders.
    for (const child of cur.children) {
      if (child instanceof THREE.LineSegments) {
        const oldEdgeGeo = child.geometry;
        child.geometry = new THREE.EdgesGeometry(cur.geometry, 18);
        oldEdgeGeo.dispose();
      }
    }
  }

  const curKids = structuralChildren(cur);
  const nextKids = structuralChildren(next);
  for (let i = 0; i < curKids.length; i++) {
    patchNodeTreeInPlace(curKids[i]!, nextKids[i]!, unusedMaterials, syncedMaterials);
  }
}

export function bumpLiveRigVersion(): void {
  const massKg = liveRigRef.current?.mass.totalMassKg ?? 0;
  batch(() => {
    liveMassKgSignal.value = massKg;
    liveRigVersionSignal.value += 1;
  });
}

/**
 * Rebuilds the procedural vehicle synchronously and either patches `mesh.geometry` + local
 * transforms in-place on the persistent `Object3D` tree (0 unmount / 0 identity churn during
 * slider drags) or imperatively swaps `host`'s child only when node topology changes
 * (archetype switch, 4-door toggle, rim preset, custom shapes, thrusters).
 */
export function syncBuildRigInPlace(
  host: THREE.Group | null,
  loadout: VehicleLoadout = liveLoadoutRef.current,
  offsets: PartOffsetMap = partOffsetsRef.current,
): { rig: BuiltVehicleRig; topologyChanged: boolean } | null {
  dirtyBuildRef.current = false;
  let nextRig: BuiltVehicleRig;
  try {
    nextRig = buildProceduralVehicle(loadout, offsets);
    if (liveRigBuildErrorSignal.value !== null) liveRigBuildErrorSignal.value = null;
  } catch (err) {
    liveRigBuildErrorSignal.value = err instanceof Error ? err.message : String(err);
    return liveRigRef.current ? { rig: liveRigRef.current, topologyChanged: false } : null;
  }

  const curRig = liveRigRef.current;
  if (curRig && canPatchNodeTreeInPlace(curRig.root, nextRig.root)) {
    const unusedMaterials = new Set<THREE.Material>();
    const syncedMaterials = new Set<THREE.Material>();
    patchNodeTreeInPlace(curRig.root, nextRig.root, unusedMaterials, syncedMaterials);
    for (const mat of unusedMaterials) mat.dispose();

    curRig.joints = nextRig.joints;
    curRig.wheels = nextRig.wheels;
    curRig.thrusters = nextRig.thrusters;
    curRig.mass = nextRig.mass;
    curRig.engineHp = nextRig.engineHp;
    curRig.chassisBoxSize = nextRig.chassisBoxSize;
    curRig.chassisBoxCenter = nextRig.chassisBoxCenter;
    curRig.chassisColliders = nextRig.chassisColliders;
    curRig.ikDots = nextRig.ikDots;
    curRig.carConfig = nextRig.carConfig;

    if (host && curRig.root.parent !== host) {
      curRig.root.removeFromParent();
      host.add(curRig.root);
    }

    liveBasePosMapRef.current = captureRigBasePositions(curRig);
    applyHiddenPartNames(curRig, hiddenPartsRef.current);
    applyXrayToRig(curRig, xrayRef.current);
    recomputeRigBoundsTrees(curRig);
    bumpLiveRigVersion();
    return { rig: curRig, topologyChanged: false };
  }

  // Topology changed or initial mount: swap child under `host` imperatively.
  if (curRig) {
    curRig.root.removeFromParent();
    curRig.dispose();
  }
  if (host) {
    host.add(nextRig.root);
  }
  liveRigRef.current = nextRig;
  liveBasePosMapRef.current = captureRigBasePositions(nextRig);
  applyHiddenPartNames(nextRig, hiddenPartsRef.current);
  applyXrayToRig(nextRig, xrayRef.current);
  recomputeRigBoundsTrees(nextRig);
  bumpLiveRigVersion();
  topologyChangeCallbackRef.current?.(nextRig);
  return { rig: nextRig, topologyChanged: true };
}

/**
 * Ensures `liveRigRef.current` exists and reflects `liveLoadoutRef.current` + `partOffsetsRef.current`,
 * even when called outside Build mode (e.g. TestPad mount, GLB export, Painter handoff).
 */
export function ensureLiveRigReady(host: THREE.Group | null = null): BuiltVehicleRig {
  if (!liveRigRef.current || dirtyBuildRef.current) {
    const res = syncBuildRigInPlace(host, liveLoadoutRef.current, partOffsetsRef.current);
    if (res) return res.rig;
  }
  const existing = liveRigRef.current!;
  if (host && existing.root.parent !== host) {
    existing.root.removeFromParent();
    host.add(existing.root);
    recomputeRigBoundsTrees(existing);
  }
  return existing;
}
