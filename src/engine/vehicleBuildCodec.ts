import * as THREE from 'three';
import type { CarConfigType } from '@pinkaphant/ecctrl/vehicle';
import { attachCadSurfaceShader } from './cad/cadMaterials';
import { applyCadCreaseAttributes } from './cad/cadOps';
import {
  buildProceduralVehicle,
  type BuiltVehicleRig,
} from './vehicleBuilder';
import type {
  ChassisColliderBox,
  EcctrlPropellerMeta,
  EcctrlWheelMeta,
  KhrJointSpec,
  MassSummary,
  PartOffsetMap,
  VehicleLoadout,
} from './vehicleSpecs';

interface SerializedMaterial {
  kind: 'physical' | 'standard';
  name: string;
  color: number;
  roughness: number;
  metalness: number;
  transparent: boolean;
  opacity: number;
  emissive: number;
  emissiveIntensity: number;
  clearcoat: number;
  clearcoatRoughness: number;
  flatShading: boolean;
  side: THREE.Side;
  vertexColors: boolean;
}

interface SerializedGeometry {
  position: Float32Array;
  normal: Float32Array | null;
  uv: Float32Array | null;
  color: Float32Array | null;
  index: Uint16Array | Uint32Array | null;
}

interface SerializedNode {
  name: string;
  position: [number, number, number];
  quaternion: [number, number, number, number];
  scale: [number, number, number];
  visible: boolean;
  castShadow: boolean;
  receiveShadow: boolean;
  userData: Record<string, unknown>;
  geoIndex: number | null;
  matIndex: number | null;
  children: SerializedNode[];
}

export interface SerializedBuiltVehicleRig {
  rootNode: SerializedNode;
  geometries: SerializedGeometry[];
  materials: SerializedMaterial[];
  partPaths: [string, number[]][];
  joints: KhrJointSpec[];
  wheels: EcctrlWheelMeta[];
  thrusters: EcctrlPropellerMeta[];
  mass: MassSummary;
  engineHp: number;
  chassisBoxSize: [number, number, number];
  chassisBoxCenter: [number, number, number];
  chassisColliders: ChassisColliderBox[];
  ikDots: { name: string; position: [number, number, number]; color: number }[];
  carConfig?: Partial<CarConfigType>;
}

function toSafeClone<T>(arr: ArrayLike<number>, Ctor: { new (len: number): T; prototype: unknown }): T {
  const out = new Ctor(arr.length);
  (out as unknown as { set: (src: ArrayLike<number>) => void }).set(arr);
  return out;
}

function serializeMaterial(mat: THREE.Material): SerializedMaterial {
  if (mat instanceof THREE.MeshPhysicalMaterial) {
    return {
      kind: 'physical',
      name: mat.name,
      color: mat.color.getHex(),
      roughness: mat.roughness,
      metalness: mat.metalness,
      transparent: mat.transparent,
      opacity: mat.opacity,
      emissive: mat.emissive.getHex(),
      emissiveIntensity: mat.emissiveIntensity,
      clearcoat: mat.clearcoat,
      clearcoatRoughness: mat.clearcoatRoughness,
      flatShading: mat.flatShading,
      side: mat.side,
      vertexColors: mat.vertexColors,
    };
  }
  const std = mat as THREE.MeshStandardMaterial;
  return {
    kind: 'standard',
    name: std.name ?? '',
    color: std.color ? std.color.getHex() : 0xffffff,
    roughness: std.roughness ?? 0.5,
    metalness: std.metalness ?? 0.1,
    transparent: Boolean(std.transparent),
    opacity: std.opacity ?? 1,
    emissive: std.emissive ? std.emissive.getHex() : 0x000000,
    emissiveIntensity: std.emissiveIntensity ?? 0,
    clearcoat: 0,
    clearcoatRoughness: 0.25,
    flatShading: Boolean(std.flatShading),
    side: std.side ?? THREE.FrontSide,
    vertexColors: Boolean(std.vertexColors),
  };
}

export function serializeBuiltVehicleRig(rig: BuiltVehicleRig): {
  payload: SerializedBuiltVehicleRig;
  transfer: ArrayBuffer[];
} {
  const geometries: SerializedGeometry[] = [];
  const geoIndexByUuid = new Map<string, number>();
  const materials: SerializedMaterial[] = [];
  const matIndexByUuid = new Map<string, number>();
  const nodePathByObj = new Map<THREE.Object3D, number[]>();
  const transferSet = new Set<ArrayBuffer>();

  const registerGeo = (geo: THREE.BufferGeometry): number => {
    const existing = geoIndexByUuid.get(geo.uuid);
    if (existing !== undefined) return existing;
    const posAttr = geo.getAttribute('position') as THREE.BufferAttribute | undefined;
    const nrmAttr = geo.getAttribute('normal') as THREE.BufferAttribute | undefined;
    const uvAttr = geo.getAttribute('uv') as THREE.BufferAttribute | undefined;
    const colAttr = geo.getAttribute('color') as THREE.BufferAttribute | undefined;
    const idxAttr = geo.getIndex();

    const position = posAttr ? toSafeClone(posAttr.array as ArrayLike<number>, Float32Array) : new Float32Array(0);
    const normal = nrmAttr ? toSafeClone(nrmAttr.array as ArrayLike<number>, Float32Array) : null;
    const uv = uvAttr ? toSafeClone(uvAttr.array as ArrayLike<number>, Float32Array) : null;
    const color = colAttr ? toSafeClone(colAttr.array as ArrayLike<number>, Float32Array) : null;
    let index: Uint16Array | Uint32Array | null = null;
    if (idxAttr) {
      index =
        idxAttr.array instanceof Uint16Array
          ? toSafeClone(idxAttr.array, Uint16Array)
          : toSafeClone(idxAttr.array as ArrayLike<number>, Uint32Array);
    }

    if (position.buffer instanceof ArrayBuffer) transferSet.add(position.buffer);
    if (normal && normal.buffer instanceof ArrayBuffer) transferSet.add(normal.buffer);
    if (uv && uv.buffer instanceof ArrayBuffer) transferSet.add(uv.buffer);
    if (color && color.buffer instanceof ArrayBuffer) transferSet.add(color.buffer);
    if (index && index.buffer instanceof ArrayBuffer) transferSet.add(index.buffer);

    const idx = geometries.length;
    geometries.push({ position, normal, uv, color, index });
    geoIndexByUuid.set(geo.uuid, idx);
    return idx;
  };

  const registerMat = (mat: THREE.Material): number => {
    const existing = matIndexByUuid.get(mat.uuid);
    if (existing !== undefined) return existing;
    const idx = materials.length;
    materials.push(serializeMaterial(mat));
    matIndexByUuid.set(mat.uuid, idx);
    return idx;
  };

  const serializeTree = (obj: THREE.Object3D, path: number[]): SerializedNode => {
    nodePathByObj.set(obj, path);
    let geoIndex: number | null = null;
    let matIndex: number | null = null;
    if (obj instanceof THREE.Mesh) {
      geoIndex = registerGeo(obj.geometry);
      const firstMat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
      if (firstMat) matIndex = registerMat(firstMat);
    }
    return {
      name: obj.name,
      position: [obj.position.x, obj.position.y, obj.position.z],
      quaternion: [obj.quaternion.x, obj.quaternion.y, obj.quaternion.z, obj.quaternion.w],
      scale: [obj.scale.x, obj.scale.y, obj.scale.z],
      visible: obj.visible,
      castShadow: obj.castShadow,
      receiveShadow: obj.receiveShadow,
      userData: JSON.parse(JSON.stringify(obj.userData ?? {})) as Record<string, unknown>,
      geoIndex,
      matIndex,
      children: obj.children.map((child, idx) => serializeTree(child, [...path, idx])),
    };
  };

  const rootNode = serializeTree(rig.root, []);
  const partPaths: [string, number[]][] = [];
  for (const [name, obj] of rig.partsByName.entries()) {
    const path = nodePathByObj.get(obj);
    if (path) partPaths.push([name, path]);
  }

  return {
    payload: {
      rootNode,
      geometries,
      materials,
      partPaths,
      joints: rig.joints,
      wheels: rig.wheels,
      thrusters: rig.thrusters,
      mass: rig.mass,
      engineHp: rig.engineHp,
      chassisBoxSize: rig.chassisBoxSize,
      chassisBoxCenter: rig.chassisBoxCenter,
      chassisColliders: rig.chassisColliders,
      ikDots: rig.ikDots,
      carConfig: rig.carConfig,
    },
    transfer: Array.from(transferSet),
  };
}

export function hydrateBuiltVehicleRig(payload: SerializedBuiltVehicleRig): BuiltVehicleRig {
  const hydratedGeos = payload.geometries.map((sg) => {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(sg.position, 3));
    if (sg.normal) geo.setAttribute('normal', new THREE.BufferAttribute(sg.normal, 3));
    if (sg.uv) geo.setAttribute('uv', new THREE.BufferAttribute(sg.uv, 2));
    if (sg.color) geo.setAttribute('color', new THREE.BufferAttribute(sg.color, 3));
    if (sg.index) geo.setIndex(new THREE.BufferAttribute(sg.index, 1));
    const withCreases = applyCadCreaseAttributes(geo, 18);
    withCreases.computeBoundingBox();
    withCreases.computeBoundingSphere();
    return withCreases;
  });

  const NO_SURFACE_SHADER_MATS = new Set(['Mat_Glass', 'Mat_MirrorPlane', 'Mat_Headlight', 'Mat_AmberSignal', 'Mat_Taillight', 'Mat_ChmslRed']);
  const hydratedMats = payload.materials.map((sm) => {
    const useSurfaceShader = !sm.transparent && !NO_SURFACE_SHADER_MATS.has(sm.name);
    if (sm.kind === 'physical') {
      const mat = new THREE.MeshPhysicalMaterial({
        name: sm.name,
        color: sm.color,
        roughness: sm.roughness,
        metalness: sm.metalness,
        transparent: sm.transparent,
        opacity: sm.opacity,
        emissive: sm.emissive,
        emissiveIntensity: sm.emissiveIntensity,
        clearcoat: sm.clearcoat,
        clearcoatRoughness: sm.clearcoatRoughness,
        flatShading: sm.flatShading,
        side: sm.side,
        vertexColors: sm.vertexColors,
      });
      return useSurfaceShader ? attachCadSurfaceShader(mat) : mat;
    }
    const mat = new THREE.MeshStandardMaterial({
      name: sm.name,
      color: sm.color,
      roughness: sm.roughness,
      metalness: sm.metalness,
      transparent: sm.transparent,
      opacity: sm.opacity,
      emissive: sm.emissive,
      emissiveIntensity: sm.emissiveIntensity,
      flatShading: sm.flatShading,
      side: sm.side,
      vertexColors: sm.vertexColors,
    });
    return useSurfaceShader ? attachCadSurfaceShader(mat) : mat;
  });

  const hydrateNode = (sn: SerializedNode): THREE.Object3D => {
    let obj: THREE.Object3D;
    if (sn.geoIndex !== null && sn.matIndex !== null) {
      obj = new THREE.Mesh(hydratedGeos[sn.geoIndex]!, hydratedMats[sn.matIndex]!);
    } else {
      obj = new THREE.Group();
    }
    obj.name = sn.name;
    obj.position.set(sn.position[0], sn.position[1], sn.position[2]);
    obj.quaternion.set(sn.quaternion[0], sn.quaternion[1], sn.quaternion[2], sn.quaternion[3]);
    obj.scale.set(sn.scale[0], sn.scale[1], sn.scale[2]);
    obj.visible = sn.visible;
    obj.castShadow = sn.castShadow;
    obj.receiveShadow = sn.receiveShadow;
    obj.userData = sn.userData ?? {};
    for (const child of sn.children) {
      obj.add(hydrateNode(child));
    }
    return obj;
  };

  const root = hydrateNode(payload.rootNode) as THREE.Group;
  const chassisObj = root.getObjectByName('Chassis');
  const chassisGroup = chassisObj instanceof THREE.Group ? chassisObj : root;

  const resolvePath = (path: number[]): THREE.Object3D | null => {
    let cur: THREE.Object3D = root;
    for (const idx of path) {
      const next = cur.children[idx];
      if (!next) return null;
      cur = next;
    }
    return cur;
  };

  const partsByName = new Map<string, THREE.Object3D>();
  for (const [name, path] of payload.partPaths) {
    const obj = resolvePath(path);
    if (obj) partsByName.set(name, obj);
  }

  return {
    root,
    chassisGroup,
    partsByName,
    joints: payload.joints,
    wheels: payload.wheels,
    thrusters: payload.thrusters,
    mass: payload.mass,
    engineHp: payload.engineHp,
    chassisBoxSize: payload.chassisBoxSize,
    chassisBoxCenter: payload.chassisBoxCenter,
    chassisColliders: payload.chassisColliders,
    ikDots: payload.ikDots,
    carConfig: payload.carConfig,
    dispose: () => {
      for (const geo of hydratedGeos) geo.dispose();
      for (const mat of hydratedMats) mat.dispose();
    },
  };
}

export interface VehicleWorkerRequest {
  requestId: number;
  loadout: VehicleLoadout;
  offsets: PartOffsetMap;
}

export interface VehicleWorkerResponse {
  requestId: number;
  payload?: SerializedBuiltVehicleRig;
  error?: string;
}

let workerSingleton: Worker | null = null;
let latestRequestId = 0;
const pendingRequests = new Map<
  number,
  { resolve: (rig: BuiltVehicleRig) => void; reject: (err: Error) => void }
>();

function ensureVehicleWorker(): Worker | null {
  if (typeof Worker === 'undefined') return null;
  if (workerSingleton) return workerSingleton;
  try {
    const w = new Worker(new URL('../workers/vehicleBuild.worker.ts', import.meta.url), {
      type: 'module',
    });
    w.onmessage = (event: MessageEvent<VehicleWorkerResponse>) => {
      const { requestId, payload, error } = event.data;
      const entry = pendingRequests.get(requestId);
      if (!entry) return;
      pendingRequests.delete(requestId);
      if (requestId !== latestRequestId) {
        entry.reject(new Error('Superseded by newer build request'));
        return;
      }
      if (error || !payload) {
        entry.reject(new Error(error ?? 'Worker returned empty vehicle rig'));
        return;
      }
      entry.resolve(hydrateBuiltVehicleRig(payload));
    };
    w.onerror = (err) => {
      for (const [id, entry] of pendingRequests.entries()) {
        pendingRequests.delete(id);
        entry.reject(new Error(err.message || 'Vehicle worker error'));
      }
    };
    workerSingleton = w;
    return w;
  } catch {
    return null;
  }
}

/**
 * Computes procedural vehicle CAD + inertia on a dedicated Web Worker with transferable
 * typed-array buffers and monotonic `requestId` cancellation so rapid slider drags never
 * stall the main render loop. Falls back to synchronous build when `Worker` is unavailable.
 */
export function buildProceduralVehicleAsync(
  loadout: VehicleLoadout,
  offsets: PartOffsetMap = {},
): Promise<BuiltVehicleRig> {
  const requestId = ++latestRequestId;
  for (const [oldId, entry] of pendingRequests.entries()) {
    if (oldId < requestId) {
      pendingRequests.delete(oldId);
      entry.reject(new Error('Superseded by newer build request'));
    }
  }
  const worker = ensureVehicleWorker();
  if (!worker) {
    return Promise.resolve(buildProceduralVehicle(loadout, offsets));
  }
  return new Promise<BuiltVehicleRig>((resolve, reject) => {
    pendingRequests.set(requestId, { resolve, reject });
    const req: VehicleWorkerRequest = { requestId, loadout, offsets };
    worker.postMessage(req);
  });
}
