import React, { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import * as THREE from 'three';
import { useFrame } from '@react-three/fiber';
import { signal } from '@preact/signals-core';
import { CuboidCollider, RigidBody } from '@react-three/rapier';
import type { EcctrlVehicleHandle } from '@pinkaphant/ecctrl/vehicle';
import {
  SIDE_METRES,
  STOREY_METRES,
  buildFootprint,
  instanceBatches,
  poseToFloat,
  steps,
  vec,
  wrapYaw,
  type PieceKind,
  type PlacedPiece,
  type Yaw,
} from '@khr3/c12';
import { createC12PieceGeometry } from '../../engine/evoCourse';
import { mulberry32 } from '../../engine/evoGenetics';
import { WORLD_COLLISION_GROUPS } from '../../engine/evoProtocol';

export const C12_CITY_TILE_M = 96; // Exact 24 x 4m C12 modules
export const C12_CITY_VISUAL_RADIUS = 2; // 5x5 = 25 modulo-K visual tiles (480m x 480m horizon)
export const C12_CITY_COLLIDER_RADIUS = 1; // 3x3 = 9 modulo-K active physics tiles (288m x 288m)
export const C12_CANAL_WATER_Y = -0.14;
export const C12_CANAL_BED_Y = -0.92;

const STEP_M = 0.25; // @khr3/c12 exact step quantum (MODULE_METRES / MODULE_STEPS = 4 / 16)
const VISUAL_RING_DIM = C12_CITY_VISUAL_RADIUS * 2 + 1; // 5
const COLLIDER_RING_DIM = C12_CITY_COLLIDER_RADIUS * 2 + 1; // 3

const ALL_PIECE_KINDS: readonly PieceKind[] = [
  'FoundationSquare',
  'FoundationTriangle',
  'Street',
  'Wall',
  'Doorway',
  'DoorLeaf',
  'Floor',
  'FloorTriangle',
  'Roof',
  'RoofTriangle',
  'Stairs',
];

export interface BoxColliderSpec {
  center: [number, number, number];
  halfExtents: [number, number, number];
  rotation?: [number, number, number];
  quaternion?: [number, number, number, number];
  color?: string;
}

export interface C12CityTileData {
  ix: number;
  iz: number;
  cx: number;
  cz: number;
  hasCanal: boolean;
  pieces: PlacedPiece[];
  colliders: BoxColliderSpec[];
  visualBoxes: {
    center: [number, number, number];
    size: [number, number, number];
    rotation?: [number, number, number];
    kind: 'asphalt' | 'stripe' | 'bridge' | 'ramp' | 'water' | 'plaza';
  }[];
}

export function worldToC12TileIndex(coord: number): number {
  return Math.floor((coord + C12_CITY_TILE_M * 0.5) / C12_CITY_TILE_M);
}

export function isC12CanalRow(iz: number): boolean {
  return ((iz % 3) + 3) % 3 === 1;
}

export function hashC12TileSeed(ix: number, iz: number, salt = 0xc12c1771): number {
  let h = (salt ^ Math.imul(ix, 0x9e3779b1) ^ Math.imul(iz, 0x85ebca6b)) >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d) >>> 0;
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

/**
 * Closed-form O(1) water surface elevation at any `(x, z)` in `R^2` across the endless C12 city.
 * Returns `C12_CANAL_WATER_Y` inside flooded E-W canals (excluding the elevated Grand Boulevard bridge),
 * or `null` on dry streets/plazas/bridges.
 */
export function evalC12CityWaterLevel(x: number, z: number): number | null {
  const iz = worldToC12TileIndex(z);
  if (!isC12CanalRow(iz)) return null;
  const ix = worldToC12TileIndex(x);
  const lx = x - ix * C12_CITY_TILE_M;
  const lz = z - iz * C12_CITY_TILE_M;
  // Grand Boulevard bridge spans lx in [-8.2, 8.2] clear above the canal
  if (Math.abs(lx) <= 8.2) return null;
  // Canal water channel occupies lz in [-29, -11]
  if (lz >= -29 && lz <= -11) {
    return C12_CANAL_WATER_Y;
  }
  return null;
}

const CYCLOTOMIC_YAWS: readonly Yaw[] = [0, 1, 2, 3, 6, 9, 10, 11];

/**
 * Deterministically synthesizes one 96m x 96m Z[zeta_12] C12 city tile `(ix, iz)` in O(1) time.
 */
export function buildC12CityTile(ix: number, iz: number): C12CityTileData {
  const cx = ix * C12_CITY_TILE_M;
  const cz = iz * C12_CITY_TILE_M;
  const hasCanal = isC12CanalRow(iz);
  const rng = mulberry32(hashC12TileSeed(ix, iz));

  const pieces: PlacedPiece[] = [];
  const colliders: BoxColliderSpec[] = [];
  const visualBoxes: C12CityTileData['visualBoxes'] = [];

  const halfT = C12_CITY_TILE_M * 0.5; // 48m

  if (!hasCanal) {
    // Solid 96x96m urban block ground slab
    colliders.push({
      center: [cx, -0.5, cz],
      halfExtents: [halfT, 0.5, halfT],
    });
    visualBoxes.push({
      center: [cx, -0.04, cz],
      size: [C12_CITY_TILE_M, 0.08, C12_CITY_TILE_M],
      kind: 'plaza',
    });
  } else {
    // Canal row: canal channel runs E-W across lz in [-28, -12] (center lz = -20, width = 16m)
    // South bank: lz in [-48, -28] (len 20m, center lz = -38)
    colliders.push({
      center: [cx, -0.5, cz - 38],
      halfExtents: [halfT, 0.5, 10],
    });
    visualBoxes.push({
      center: [cx, -0.04, cz - 38],
      size: [C12_CITY_TILE_M, 0.08, 20],
      kind: 'plaza',
    });

    // North bank: lz in [-12, 48] (len 60m, center lz = +18)
    colliders.push({
      center: [cx, -0.5, cz + 18],
      halfExtents: [halfT, 0.5, 30],
    });
    visualBoxes.push({
      center: [cx, -0.04, cz + 18],
      size: [C12_CITY_TILE_M, 0.08, 60],
      kind: 'plaza',
    });

    // Submerged canal bed: lz in [-30, -10] at y = C12_CANAL_BED_Y (-0.92m)
    colliders.push({
      center: [cx, C12_CANAL_BED_Y - 0.4, cz - 20],
      halfExtents: [halfT, 0.4, 12],
    });

    // Smooth amphibious splash ramps on both sides of the N-S bridge (lx in [-44, -10] and [10, 44])
    const splashAngle = THREE.MathUtils.degToRad(13);
    for (const sideX of [-27, 27]) {
      // South bank down-slope into canal (lz = -28 -> -24)
      colliders.push({
        center: [cx + sideX, -0.46, cz - 26.2],
        halfExtents: [16, 0.18, 2.3],
        rotation: [splashAngle, 0, 0],
      });
      visualBoxes.push({
        center: [cx + sideX, -0.46, cz - 26.2],
        size: [32, 0.36, 4.6],
        rotation: [splashAngle, 0, 0],
        kind: 'ramp',
      });
      // North bank up-slope out of canal (lz = -16 -> -12)
      colliders.push({
        center: [cx + sideX, -0.46, cz - 13.8],
        halfExtents: [16, 0.18, 2.3],
        rotation: [-splashAngle, 0, 0],
      });
      visualBoxes.push({
        center: [cx + sideX, -0.46, cz - 13.8],
        size: [32, 0.36, 4.6],
        rotation: [-splashAngle, 0, 0],
        kind: 'ramp',
      });
    }

    // Translucent canal water surface across the tile
    visualBoxes.push({
      center: [cx, C12_CANAL_WATER_Y, cz - 20],
      size: [C12_CITY_TILE_M, 0.04, 19.5],
      kind: 'water',
    });

    // Vaulted N-S Grand Boulevard Canal Bridge (lx in [-8, 8], spanning lz in [-36, -4])
    const brAngle = THREE.MathUtils.degToRad(10.5);
    // South bridge ramp: lz in [-35, -26], rising 0 -> +1.15m
    colliders.push({
      center: [cx, 0.42, cz - 30.5],
      halfExtents: [8, 0.24, 4.8],
      rotation: [-brAngle, 0, 0],
    });
    visualBoxes.push({
      center: [cx, 0.42, cz - 30.5],
      size: [16, 0.48, 9.6],
      rotation: [-brAngle, 0, 0],
      kind: 'bridge',
    });
    // Flat bridge crown deck: lz in [-26.2, -13.8] at y = +1.12m
    colliders.push({
      center: [cx, 1.0, cz - 20],
      halfExtents: [8, 0.24, 6.4],
    });
    visualBoxes.push({
      center: [cx, 1.0, cz - 20],
      size: [16, 0.48, 12.8],
      kind: 'bridge',
    });
    // North bridge ramp: lz in [-14, -5], descending +1.15m -> 0
    colliders.push({
      center: [cx, 0.42, cz - 9.5],
      halfExtents: [8, 0.24, 4.8],
      rotation: [brAngle, 0, 0],
    });
    visualBoxes.push({
      center: [cx, 0.42, cz - 9.5],
      size: [16, 0.48, 9.6],
      rotation: [brAngle, 0, 0],
      kind: 'bridge',
    });
  }

  // N-S Grand Boulevard & E-W Cross Avenue tarmac ribbons + centerlines
  if (!hasCanal) {
    visualBoxes.push({
      center: [cx, 0.012, cz],
      size: [16, 0.02, C12_CITY_TILE_M],
      kind: 'asphalt',
    });
  } else {
    visualBoxes.push({
      center: [cx, 0.012, cz + 21],
      size: [16, 0.02, 54],
      kind: 'asphalt',
    });
    visualBoxes.push({
      center: [cx, 0.012, cz - 41.5],
      size: [16, 0.02, 13],
      kind: 'asphalt',
    });
  }
  visualBoxes.push({
    center: [cx, 0.014, cz],
    size: [C12_CITY_TILE_M, 0.02, 16],
    kind: 'asphalt',
  });

  // Boulevard centerline dashes
  for (let d = -40; d <= 40; d += 12) {
    if (!hasCanal || d > -4 || d < -36) {
      visualBoxes.push({
        center: [cx, 0.028, cz + d],
        size: [0.22, 0.015, 3.6],
        kind: 'stripe',
      });
    }
    if (Math.abs(d) > 8) {
      visualBoxes.push({
        center: [cx + d, 0.028, cz],
        size: [3.6, 0.015, 0.22],
        kind: 'stripe',
      });
    }
  }

  // 4 Quadrant C12 Cyclotomic Building / Stunt Plazas (keeping origin spawn (0,0) wide open!)
  for (const qx of [-1, 1] as const) {
    for (const qz of [-1, 1] as const) {
      if (hasCanal && qz < 0) continue; // South quadrant hosts the canal & splash ramps

      const blockX = cx + qx * 27;
      const blockZ = cz + qz * 27;

      // Every 4th quadrant is an open cyclotomic stunt plaza with an 18-deg launch kicker + C12 Street pad!
      const isStuntPlaza = ((Math.abs(ix * 3 + iz * 5 + (qx > 0 ? 1 : 0) + (qz > 0 ? 2 : 0))) % 4) === 0;
      if (isStuntPlaza) {
        const rampRad = THREE.MathUtils.degToRad(18);
        const rampYaw = qz > 0 ? 0 : Math.PI;
        colliders.push({
          center: [blockX, 0.62, blockZ],
          halfExtents: [3.2, 0.22, 4.4],
          rotation: [qz > 0 ? -rampRad : rampRad, rampYaw, 0],
        });
        visualBoxes.push({
          center: [blockX, 0.62, blockZ],
          size: [6.4, 0.44, 8.8],
          rotation: [qz > 0 ? -rampRad : rampRad, rampYaw, 0],
          kind: 'ramp',
        });
        // Ring of C12 Street tiles around plaza
        const pxSteps = Math.round(blockX / STEP_M);
        const pzSteps = Math.round((blockZ - qz * 9) / STEP_M);
        pieces.push({
          id: `st_${ix}_${iz}_${qx}_${qz}`,
          kind: 'Street',
          pose: { pos: vec(steps(pxSteps), steps(0), steps(pzSteps)), yaw: wrapYaw(1) },
        });
        continue;
      }

      // Build 1 or 2 exact @khr3/c12 buildings with Z[zeta_12] cyclotomic yaws (0, 30, 60, 90 deg!)
      const bCount = rng() < 0.55 ? 2 : 1;
      for (let bIdx = 0; bIdx < bCount; bIdx++) {
        const subOffX = bCount === 1 ? 0 : (bIdx === 0 ? -7.5 : 7.5);
        const subOffZ = bCount === 1 ? 0 : (bIdx === 0 ? -6.5 : 6.5);
        const bx = blockX + subOffX;
        const bz = blockZ + subOffZ;

        // Pick exact cyclotomic yaw: diagonal 30/60 deg towers on corner lots, orthogonal on avenues
        const yawPick = CYCLOTOMIC_YAWS[Math.floor(rng() * CYCLOTOMIC_YAWS.length)]!;
        const w = bCount === 1 ? 2 + Math.floor(rng() * 2) : 2;
        const d = bCount === 1 ? 2 + Math.floor(rng() * 2) : 2;
        const distTier = Math.min(6, Math.floor(Math.hypot(ix, iz)));
        const storeys = 1 + Math.floor(rng() * (3 + distTier));

        const xSteps = Math.round(bx / STEP_M);
        const zSteps = Math.round(bz / STEP_M);
        const pose = {
          pos: vec(steps(xSteps), steps(0), steps(zSteps)),
          yaw: wrapYaw(yawPick),
        };
        const building = buildFootprint(`b_${ix}_${iz}_${qx}_${qz}_${bIdx}`, pose, w, d, storeys);
        for (const p of building.pieces) pieces.push(p);

        const pf = poseToFloat(building.pose);
        const h = storeys * STOREY_METRES;
        colliders.push({
          center: [pf.position[0], pf.position[1] + h * 0.5, pf.position[2]],
          halfExtents: [
            w * SIDE_METRES * 0.5,
            h * 0.5,
            d * SIDE_METRES * 0.5,
          ],
          quaternion: pf.quaternion,
        });
      }
    }
  }

  return {
    ix,
    iz,
    cx,
    cz,
    hasCanal,
    pieces,
    colliders,
    visualBoxes,
  };
}

const MAX_PIECE_INSTANCES: Record<PieceKind, number> = {
  FoundationSquare: 2400,
  FoundationTriangle: 512,
  Street: 512,
  Wall: 12000,
  Doorway: 600,
  DoorLeaf: 600,
  Floor: 4800,
  FloorTriangle: 256,
  Roof: 2400,
  RoofTriangle: 256,
  Stairs: 1800,
};

const MAX_BOX_INSTANCES: Record<C12CityTileData['visualBoxes'][number]['kind'], number> = {
  plaza: 128,
  asphalt: 256,
  stripe: 1200,
  bridge: 128,
  ramp: 256,
  water: 64,
};

function C12ColliderRingTile({ tile }: { tile: C12CityTileData }) {
  return (
    <RigidBody
      type="fixed"
      colliders={false}
      collisionGroups={WORLD_COLLISION_GROUPS}
      solverGroups={WORLD_COLLISION_GROUPS}
      friction={1.05}
      restitution={0.08}
    >
      {tile.colliders.map((c, idx) => (
        <CuboidCollider
          key={idx}
          args={c.halfExtents}
          position={c.center}
          rotation={c.rotation}
          quaternion={c.quaternion}
        />
      ))}
    </RigidBody>
  );
}

/**
 * Unbounded `(-inf, +inf)^2` Z[zeta_12] C12 Cyclotomic City streamed over an O(1) modulo-K ring buffer:
 * - Pre-allocates all GPU `InstancedMesh` pools ONCE on mount (zero runtime `new BufferGeometry` / `dispose()`, 0.0ms GC).
 * - Updates matrices only when `(carTileX, carTileZ)` steps across a 96m C12 tile boundary.
 */
export function EndlessC12CityWorld({
  vehicleRef,
}: {
  vehicleRef: React.RefObject<EcctrlVehicleHandle | null>;
}) {
  const centerTileSig = useMemo(() => signal<[number, number]>([0, 0]), []);
  const subscribeCenterTile = useCallback(
    (onStoreChange: () => void) => {
      let queued = false;
      return centerTileSig.subscribe(() => {
        if (queued) return;
        queued = true;
        queueMicrotask(() => {
          queued = false;
          onStoreChange();
        });
      });
    },
    [centerTileSig],
  );
  const centerTile = useSyncExternalStore(subscribeCenterTile, () => centerTileSig.peek());
  const centerTileRef = useRef<[number, number]>([0, 0]);

  // Fixed 25-slot O(1) modulo-5x5 tile cache (zero unbounded Map growth!)
  const tileRingRef = useRef<(C12CityTileData | null)[]>(
    new Array<C12CityTileData | null>(VISUAL_RING_DIM * VISUAL_RING_DIM).fill(null),
  );

  const getTileFromRing = (ix: number, iz: number): C12CityTileData => {
    const mx = ((ix % VISUAL_RING_DIM) + VISUAL_RING_DIM) % VISUAL_RING_DIM;
    const mz = ((iz % VISUAL_RING_DIM) + VISUAL_RING_DIM) % VISUAL_RING_DIM;
    const slot = mx * VISUAL_RING_DIM + mz;
    const cached = tileRingRef.current[slot];
    if (cached && cached.ix === ix && cached.iz === iz) return cached;
    const built = buildC12CityTile(ix, iz);
    tileRingRef.current[slot] = built;
    return built;
  };

  // Pre-allocate GPU InstancedMeshes ONCE at mount (120 FPS lock!)
  const instancedScene = useMemo(() => {
    const root = new THREE.Group();
    root.name = 'endless-c12-city-instanced';
    const geometries: THREE.BufferGeometry[] = [];
    const materials: THREE.Material[] = [];

    const wallMat = new THREE.MeshStandardMaterial({ color: '#cbd5e1', roughness: 0.76, metalness: 0.12 });
    const roofMat = new THREE.MeshStandardMaterial({ color: '#334155', roughness: 0.62, metalness: 0.24 });
    const baseMat = new THREE.MeshStandardMaterial({ color: '#475569', roughness: 0.86, metalness: 0.08 });
    const doorMat = new THREE.MeshStandardMaterial({ color: '#f59e0b', roughness: 0.45, metalness: 0.25 });
    materials.push(wallMat, roofMat, baseMat, doorMat);

    const pieceMeshes = new Map<PieceKind, THREE.InstancedMesh>();
    for (const kind of ALL_PIECE_KINDS) {
      const geo = createC12PieceGeometry(kind);
      geometries.push(geo);
      const mat =
        kind === 'Roof' || kind === 'RoofTriangle'
          ? roofMat
          : kind === 'DoorLeaf'
            ? doorMat
            : kind === 'Wall' || kind === 'Doorway'
              ? wallMat
              : baseMat;
      const cap = MAX_PIECE_INSTANCES[kind];
      const mesh = new THREE.InstancedMesh(geo, mat, cap);
      mesh.count = 0;
      mesh.frustumCulled = false;
      mesh.castShadow = kind === 'Wall' || kind === 'Roof' || kind === 'Doorway';
      mesh.receiveShadow = true;
      root.add(mesh);
      pieceMeshes.set(kind, mesh);
    }

    const unitBox = new THREE.BoxGeometry(1, 1, 1);
    geometries.push(unitBox);
    const boxMats: Record<C12CityTileData['visualBoxes'][number]['kind'], THREE.Material> = {
      plaza: new THREE.MeshStandardMaterial({ color: '#27272a', roughness: 0.92, metalness: 0.05 }),
      asphalt: new THREE.MeshStandardMaterial({ color: '#18181b', roughness: 0.82, metalness: 0.12 }),
      stripe: new THREE.MeshBasicMaterial({ color: '#fbbf24' }),
      bridge: new THREE.MeshStandardMaterial({ color: '#475569', roughness: 0.58, metalness: 0.32 }),
      ramp: new THREE.MeshStandardMaterial({ color: '#d97706', roughness: 0.5, metalness: 0.28 }),
      water: new THREE.MeshStandardMaterial({
        color: '#0284c7',
        emissive: '#0369a1',
        emissiveIntensity: 0.24,
        roughness: 0.14,
        metalness: 0.48,
        transparent: true,
        opacity: 0.8,
      }),
    };
    materials.push(...Object.values(boxMats));

    const boxMeshes = new Map<C12CityTileData['visualBoxes'][number]['kind'], THREE.InstancedMesh>();
    for (const kind of Object.keys(MAX_BOX_INSTANCES) as (keyof typeof MAX_BOX_INSTANCES)[]) {
      const mesh = new THREE.InstancedMesh(unitBox, boxMats[kind], MAX_BOX_INSTANCES[kind]);
      mesh.count = 0;
      mesh.frustumCulled = false;
      mesh.castShadow = kind === 'bridge' || kind === 'ramp';
      mesh.receiveShadow = kind !== 'water' && kind !== 'stripe';
      root.add(mesh);
      boxMeshes.set(kind, mesh);
    }

    return {
      root,
      pieceMeshes,
      boxMeshes,
      dispose: () => {
        for (const g of geometries) g.dispose();
        for (const m of materials) m.dispose();
      },
    };
  }, []);

  useEffect(() => () => instancedScene.dispose(), [instancedScene]);

  // Populate 5x5 visual window + return 3x3 collider ring slots whenever centerTile shifts
  const colliderRingTiles = useMemo(() => {
    const [cix, ciz] = centerTile;
    const allPieces: PlacedPiece[] = [];
    const boxLists: Record<C12CityTileData['visualBoxes'][number]['kind'], C12CityTileData['visualBoxes']> = {
      plaza: [],
      asphalt: [],
      stripe: [],
      bridge: [],
      ramp: [],
      water: [],
    };

    for (let dx = -C12_CITY_VISUAL_RADIUS; dx <= C12_CITY_VISUAL_RADIUS; dx++) {
      for (let dz = -C12_CITY_VISUAL_RADIUS; dz <= C12_CITY_VISUAL_RADIUS; dz++) {
        const tile = getTileFromRing(cix + dx, ciz + dz);
        for (const p of tile.pieces) allPieces.push(p);
        for (const vb of tile.visualBoxes) boxLists[vb.kind].push(vb);
      }
    }

    // Update C12 piece InstancedMeshes in-place (zero allocations on GPU!)
    for (const m of instancedScene.pieceMeshes.values()) {
      m.count = 0;
    }
    const batches = instanceBatches(allPieces);
    for (const b of batches) {
      const mesh = instancedScene.pieceMeshes.get(b.kind);
      if (!mesh) continue;
      const cap = MAX_PIECE_INSTANCES[b.kind];
      const count = Math.min(cap, b.count);
      mesh.instanceMatrix.array.set(b.matrices.subarray(0, count * 16));
      mesh.count = count;
      mesh.instanceMatrix.needsUpdate = true;
    }

    // Update visual box InstancedMeshes in-place
    const mat4 = new THREE.Matrix4();
    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    const euler = new THREE.Euler();
    const scl = new THREE.Vector3();
    for (const kind of Object.keys(boxLists) as (keyof typeof boxLists)[]) {
      const mesh = instancedScene.boxMeshes.get(kind)!;
      const list = boxLists[kind];
      const count = Math.min(MAX_BOX_INSTANCES[kind], list.length);
      for (let i = 0; i < count; i++) {
        const item = list[i]!;
        pos.set(item.center[0], item.center[1], item.center[2]);
        if (item.rotation) {
          euler.set(item.rotation[0], item.rotation[1], item.rotation[2], 'XYZ');
          quat.setFromEuler(euler);
        } else {
          quat.identity();
        }
        scl.set(item.size[0], item.size[1], item.size[2]);
        mat4.compose(pos, quat, scl);
        mat4.toArray(mesh.instanceMatrix.array, i * 16);
      }
      mesh.count = count;
      mesh.instanceMatrix.needsUpdate = true;
    }

    // Modulo-3x3 physics collider ring around (cix, ciz)
    const physSlots = new Array<C12CityTileData>(COLLIDER_RING_DIM * COLLIDER_RING_DIM);
    for (let dx = -C12_CITY_COLLIDER_RADIUS; dx <= C12_CITY_COLLIDER_RADIUS; dx++) {
      for (let dz = -C12_CITY_COLLIDER_RADIUS; dz <= C12_CITY_COLLIDER_RADIUS; dz++) {
        const tix = cix + dx;
        const tiz = ciz + dz;
        const mx = ((tix % COLLIDER_RING_DIM) + COLLIDER_RING_DIM) % COLLIDER_RING_DIM;
        const mz = ((tiz % COLLIDER_RING_DIM) + COLLIDER_RING_DIM) % COLLIDER_RING_DIM;
        physSlots[mx * COLLIDER_RING_DIM + mz] = getTileFromRing(tix, tiz);
      }
    }
    return physSlots;
  }, [centerTile, instancedScene]);

  useFrame(() => {
    const v = vehicleRef.current;
    if (!v) return;
    const nix = worldToC12TileIndex(v.currPos.x);
    const niz = worldToC12TileIndex(v.currPos.z);
    if (nix !== centerTileRef.current[0] || niz !== centerTileRef.current[1]) {
      centerTileRef.current = [nix, niz];
      centerTileSig.value = [nix, niz];
    }
  });

  return (
    <>
      <primitive object={instancedScene.root} dispose={null} />
      {colliderRingTiles.map((tile, ringSlot) => (
        <C12ColliderRingTile key={`c12_phys_${ringSlot}_${tile.ix}_${tile.iz}`} tile={tile} />
      ))}
    </>
  );
}
