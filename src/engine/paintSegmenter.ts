import * as THREE from 'three';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { loadKhrGlb, disposeKhrBundle, type KhrAssetBundle } from '@khr3/core';
import { acceleratedRaycast, MeshBVH } from 'three-mesh-bvh';
import {
  ARCHETYPE_SPECS, DEFAULT_LOADOUT, PAINT_ROLE_OPTIONS,
  type PaintPartEntry, type VehicleArchetypeId, type VehicleSemanticRole,
} from './vehicleSpecs';
import { countObjectRawTris, extractAndDecimateMeshes } from './meshDecimator';
import { buildProceduralVehicle } from './vehicleBuilder';
import type { KolmogorovDriveTune } from './kolmogorovTune';

let sharedGarageDracoLoader: DRACOLoader | null = null;

function getSharedGarageDracoLoader(): DRACOLoader {
  if (!sharedGarageDracoLoader) {
    sharedGarageDracoLoader = new DRACOLoader();
    sharedGarageDracoLoader.setDecoderPath('https://www.gstatic.com/draco/versioned/decoders/1.5.7/');
  }
  return sharedGarageDracoLoader;
}

function createGarageGltfLoader(): GLTFLoader {
  const loader = new GLTFLoader();
  loader.setDRACOLoader(getSharedGarageDracoLoader());
  loader.setMeshoptDecoder(MeshoptDecoder);
  if (typeof document === 'undefined' && typeof createImageBitmap === 'undefined') {
    loader.register(() => ({
      name: 'garage-headless-texture-stub',
      loadTexture() {
        const tex = new THREE.Texture();
        tex.needsUpdate = false;
        return Promise.resolve(tex);
      },
    }));
  }
  return loader;
}

export type PaintDisplayMode = 'segments' | 'original';

export type PaintUndoEntry =
  | {
      kind: 'ids';
      triPartIds: Int32Array;
      parts: [number, PaintPartEntry][];
      nextPartId: number;
    }
  | {
      kind: 'mesh';
      triCount: number;
      positions: Float32Array;
      normals: Float32Array;
      smoothNormals: Float32Array;
      uvs: Float32Array | null;
      triPartIds: Int32Array;
      triMatIds: Int32Array;
      triCentroids: Float32Array;
      triNormals: Float32Array;
      parts: [number, PaintPartEntry][];
      nextPartId: number;
    };

export interface PaintableMeshSession {
  sourceName: string;
  mesh: THREE.Mesh;
  geometry: THREE.BufferGeometry;
  material: THREE.MeshStandardMaterial;
  sourceMaterials: THREE.Material[];
  displayMode: PaintDisplayMode;
  bvh?: MeshBVH;
  triCount: number;
  rawTriCount?: number;
  triPartIds: Int32Array;
  triMatIds: Int32Array;
  triCentroids: Float32Array;
  triNormals: Float32Array;
  smoothNormals: Float32Array;
  parts: Map<number, PaintPartEntry>;
  nextPartId: number;
  undoStack: PaintUndoEntry[];
  redoStack: PaintUndoEntry[];
  boundsSizeM: [number, number, number];
  tune?: KolmogorovDriveTune;
  dispose: () => void;
}

const DISTINCT_HUE_BASE = [205, 12, 138, 46, 282, 175, 336, 88, 240, 26, 158, 306];

export function pickDistinctPartColor(existingHexes: Iterable<string>, seedIndex = 0): string {
  const usedHues: number[] = [];
  const tmp = new THREE.Color();
  const hsl = { h: 0, s: 0, l: 0 };
  for (const hex of existingHexes) {
    tmp.set(hex).getHSL(hsl);
    if (hsl.s > 0.15) usedHues.push(hsl.h * 360);
  }
  let bestHue = DISTINCT_HUE_BASE[seedIndex % DISTINCT_HUE_BASE.length];
  let bestMinDist = -1;
  for (let i = 0; i < 24; i++) {
    const h = (i * 137.508 + seedIndex * 29) % 360;
    let minDist = 360;
    for (const uh of usedHues) {
      const d = Math.abs(h - uh);
      minDist = Math.min(minDist, d, 360 - d);
    }
    if (minDist > bestMinDist) {
      bestMinDist = minDist;
      bestHue = h;
    }
  }
  tmp.setHSL(bestHue / 360, 0.78, 0.52);
  return `#${tmp.getHexString()}`;
}

function snapshotParts(parts: Map<number, PaintPartEntry>): [number, PaintPartEntry][] {
  return Array.from(parts.entries()).map(([id, p]) => [id, { ...p }]);
}

function captureIdsEntry(session: PaintableMeshSession): PaintUndoEntry {
  return {
    kind: 'ids',
    triPartIds: new Int32Array(session.triPartIds),
    parts: snapshotParts(session.parts),
    nextPartId: session.nextPartId,
  };
}

function captureMeshEntry(session: PaintableMeshSession): PaintUndoEntry {
  const pos = session.geometry.attributes.position.array as Float32Array;
  const nrm = session.geometry.attributes.normal.array as Float32Array;
  const uv = session.geometry.attributes.uv ? (session.geometry.attributes.uv.array as Float32Array) : null;
  return {
    kind: 'mesh',
    triCount: session.triCount,
    positions: new Float32Array(pos),
    normals: new Float32Array(nrm),
    smoothNormals: new Float32Array(session.smoothNormals),
    uvs: uv ? new Float32Array(uv) : null,
    triPartIds: new Int32Array(session.triPartIds),
    triMatIds: new Int32Array(session.triMatIds),
    triCentroids: new Float32Array(session.triCentroids),
    triNormals: new Float32Array(session.triNormals),
    parts: snapshotParts(session.parts),
    nextPartId: session.nextPartId,
  };
}

function applyUndoEntry(session: PaintableMeshSession, entry: PaintUndoEntry): void {
  session.parts = new Map(entry.parts.map(([id, p]) => [id, { ...p }]));
  session.nextPartId = entry.nextPartId;
  if (entry.kind === 'ids' && entry.triPartIds.length === session.triCount) {
    session.triPartIds.set(entry.triPartIds);
    recountPartTris(session);
    syncPaintColors(session);
    return;
  }
  if (entry.kind === 'mesh') {
    session.triCount = entry.triCount;
    session.triPartIds = new Int32Array(entry.triPartIds);
    session.triMatIds = new Int32Array(entry.triMatIds);
    session.triCentroids = new Float32Array(entry.triCentroids);
    session.triNormals = new Float32Array(entry.triNormals);
    session.smoothNormals = new Float32Array(entry.smoothNormals);
    session.geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(entry.positions), 3));
    session.geometry.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(entry.normals), 3));
    if (entry.uvs) session.geometry.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(entry.uvs), 2));
    session.geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(entry.triCount * 9), 3));
    session.geometry.computeBoundingBox();
    session.geometry.computeBoundingSphere();
    session.bvh = entry.triCount > 0 ? new MeshBVH(session.geometry, { indirect: true }) : undefined;
    (session.geometry as THREE.BufferGeometry & { boundsTree?: MeshBVH }).boundsTree = session.bvh;
    recountPartTris(session);
    syncPaintColors(session);
    setPaintDisplayMode(session, session.displayMode);
  }
}

export function pushPaintUndo(session: PaintableMeshSession): void {
  session.undoStack.push(captureIdsEntry(session));
  if (session.undoStack.length > 32) session.undoStack.shift();
  session.redoStack.length = 0;
}

export function pushPaintMeshUndo(session: PaintableMeshSession): void {
  session.undoStack.push(captureMeshEntry(session));
  if (session.undoStack.length > 16) session.undoStack.shift();
  session.redoStack.length = 0;
}

export function undoPaint(session: PaintableMeshSession): boolean {
  const prev = session.undoStack.pop();
  if (!prev) return false;
  session.redoStack.push(prev.kind === 'mesh' || prev.triPartIds.length !== session.triCount ? captureMeshEntry(session) : captureIdsEntry(session));
  applyUndoEntry(session, prev);
  return true;
}

export function redoPaint(session: PaintableMeshSession): boolean {
  const next = session.redoStack.pop();
  if (!next) return false;
  session.undoStack.push(next.kind === 'mesh' || next.triPartIds.length !== session.triCount ? captureMeshEntry(session) : captureIdsEntry(session));
  applyUndoEntry(session, next);
  return true;
}

/** Single-triangle paint by faceIndex — zero vertex-radius bleed. */
export function paintExactFace(session: PaintableMeshSession, faceIndex: number, targetPartId: number): number {
  if (faceIndex < 0 || faceIndex >= session.triCount) return 0;
  const oldId = session.triPartIds[faceIndex];
  if (oldId === targetPartId) return 0;
  const curPart = session.parts.get(oldId);
  if (curPart && (!curPart.visible || curPart.locked)) return 0;
  const targetPart = session.parts.get(targetPartId);
  if (!targetPart || targetPart.locked) return 0;

  session.triPartIds[faceIndex] = targetPartId;
  if (curPart) curPart.triCount = Math.max(0, curPart.triCount - 1);
  targetPart.triCount++;
  syncPaintColors(session, [faceIndex, faceIndex]);
  return 1;
}

const _triClosest = new THREE.Vector3();
const _triObj = new THREE.Triangle();

export function paintBrushStroke(
  session: PaintableMeshSession,
  hitPointLocal: THREE.Vector3,
  hitNormalLocal: THREE.Vector3 | null,
  targetPartId: number,
  brushRadiusM: number,
  respectCrease = true,
  hitFaceIndex = -1
): number {
  const r2 = brushRadiusM * brushRadiusM;
  const pos = session.geometry.attributes.position.array as Float32Array;
  const n = session.triNormals, ids = session.triPartIds;
  const targetPart = session.parts.get(targetPartId);
  if (!targetPart || targetPart.locked) return 0;
  let changed = 0, minTri = session.triCount, maxTri = -1;

  const paintOne = (t: number, force = false) => {
    const oldId = ids[t];
    if (oldId === targetPartId) return;
    const curPart = session.parts.get(oldId);
    if (curPart && (!curPart.visible || curPart.locked)) return;
    if (!force) {
      const b = t * 9;
      _triObj.a.set(pos[b], pos[b + 1], pos[b + 2]);
      _triObj.b.set(pos[b + 3], pos[b + 4], pos[b + 5]);
      _triObj.c.set(pos[b + 6], pos[b + 7], pos[b + 8]);
      _triObj.closestPointToPoint(hitPointLocal, _triClosest);
      if (_triClosest.distanceToSquared(hitPointLocal) > r2) return;
      if (respectCrease && hitNormalLocal) {
        if (n[t * 3] * hitNormalLocal.x + n[t * 3 + 1] * hitNormalLocal.y + n[t * 3 + 2] * hitNormalLocal.z < 0.35) return;
      }
    }
    ids[t] = targetPartId;
    if (curPart) curPart.triCount = Math.max(0, curPart.triCount - 1);
    targetPart.triCount++;
    if (t < minTri) minTri = t;
    if (t > maxTri) maxTri = t;
    changed++;
  };

  if (hitFaceIndex >= 0 && hitFaceIndex < session.triCount) paintOne(hitFaceIndex, true);

  if (session.bvh) {
    const brushSphere = new THREE.Sphere(hitPointLocal, brushRadiusM);
    session.bvh.shapecast({
      intersectsBounds: (box) => brushSphere.intersectsBox(box),
      intersectsTriangle: (_tri, t) => { paintOne(t, false); return false; },
    });
  } else {
    for (let t = 0; t < session.triCount; t++) paintOne(t, false);
  }

  if (changed > 0) syncPaintColors(session, [minTri, maxTri]);
  return changed;
}

interface CornerAdjacency {
  forEachNeighbor: (tri: number, fn: (nb: number) => void) => void;
}

function buildCornerAdjacency(
  pos: THREE.BufferAttribute | THREE.InterleavedBufferAttribute,
  nTris: number,
  includeTri?: (t: number) => boolean
): CornerAdjacency {
  let activeTris = nTris;
  if (includeTri) {
    activeTris = 0;
    for (let t = 0; t < nTris; t++) if (includeTri(t)) activeTris++;
  }
  const cornerCap = Math.max(3, activeTris * 3);
  let tableSize = 64;
  while (tableSize < cornerCap * 2 && tableSize < 0x20000000) tableSize <<= 1;
  const mask = tableSize - 1;
  const head = new Int32Array(tableSize).fill(-1);
  const cornerTri = new Int32Array(cornerCap), cornerNext = new Int32Array(cornerCap);
  const cornerQx = new Int32Array(cornerCap), cornerQy = new Int32Array(cornerCap), cornerQz = new Int32Array(cornerCap);
  const triBase = includeTri ? new Int32Array(nTris).fill(-1) : null;

  let ci = 0;
  for (let t = 0; t < nTris; t++) {
    if (includeTri && !includeTri(t)) continue;
    if (triBase) triBase[t] = ci;
    const b = t * 3;
    for (let k = 0; k < 3; k++) {
      const qx = Math.round(pos.getX(b + k) * 4000);
      const qy = Math.round(pos.getY(b + k) * 4000);
      const qz = Math.round(pos.getZ(b + k) * 4000);
      const h = (Math.imul(qx, 73856093) ^ Math.imul(qy, 19349663) ^ Math.imul(qz, 83492791)) & mask;
      cornerTri[ci] = t; cornerQx[ci] = qx; cornerQy[ci] = qy; cornerQz[ci] = qz;
      cornerNext[ci] = head[h]; head[h] = ci++;
    }
  }

  return {
    forEachNeighbor(tri: number, fn: (nb: number) => void) {
      const c0 = triBase ? triBase[tri] : tri * 3;
      if (c0 < 0) return;
      for (let k = 0; k < 3; k++) {
        const idx = c0 + k, qx = cornerQx[idx], qy = cornerQy[idx], qz = cornerQz[idx];
        const h = (Math.imul(qx, 73856093) ^ Math.imul(qy, 19349663) ^ Math.imul(qz, 83492791)) & mask;
        for (let node = head[h]; node !== -1; node = cornerNext[node]) {
          if (cornerQx[node] === qx && cornerQy[node] === qy && cornerQz[node] === qz) fn(cornerTri[node]);
        }
      }
    },
  };
}

export function floodFillPart(session: PaintableMeshSession, faceIndex: number, targetPartId: number): number {
  if (faceIndex < 0 || faceIndex >= session.triCount) return 0;
  const ids = session.triPartIds, srcId = ids[faceIndex];
  if (srcId === targetPartId) return 0;
  const srcPart = session.parts.get(srcId), dstPart = session.parts.get(targetPartId);
  if ((srcPart && (!srcPart.visible || srcPart.locked)) || !dstPart || dstPart.locked) return 0;

  const adj = buildCornerAdjacency(session.geometry.attributes.position, session.triCount, (t) => ids[t] === srcId);
  const queue = new Int32Array(session.triCount);
  let qHead = 0, qTail = 0, changed = 1, minTri = faceIndex, maxTri = faceIndex;
  ids[faceIndex] = targetPartId;
  queue[qTail++] = faceIndex;

  while (qHead < qTail) {
    adj.forEachNeighbor(queue[qHead++], (nb) => {
      if (ids[nb] === srcId) {
        ids[nb] = targetPartId;
        if (nb < minTri) minTri = nb;
        if (nb > maxTri) maxTri = nb;
        changed++;
        queue[qTail++] = nb;
      }
    });
  }

  if (srcPart) srcPart.triCount = Math.max(0, srcPart.triCount - changed);
  dstPart.triCount += changed;
  syncPaintColors(session, [minTri, maxTri]);
  return changed;
}

export function findChassisPartId(session: PaintableMeshSession): number {
  for (const p of session.parts.values()) {
    if (p.role === 'chassis' && p.visible && !p.locked) return p.id;
  }
  let bestId = session.parts.keys().next().value ?? 1;
  let bestTris = -1;
  for (const p of session.parts.values()) {
    if (p.visible && !p.locked && p.role !== 'wheel' && p.triCount > bestTris) {
      bestTris = p.triCount;
      bestId = p.id;
    }
  }
  return bestId;
}

/** Floods across a vertex-welded 3D connected mesh island starting at `faceIndex`. */
export function paintTopologicalIsland(session: PaintableMeshSession, faceIndex: number, targetPartId: number): number {
  if (faceIndex < 0 || faceIndex >= session.triCount) return 0;
  const dstPart = session.parts.get(targetPartId);
  if (!dstPart || dstPart.locked) return 0;
  const startPart = session.parts.get(session.triPartIds[faceIndex]);
  if (startPart && (!startPart.visible || startPart.locked)) return 0;

  const nTris = session.triCount;
  const adj = buildCornerAdjacency(session.geometry.attributes.position, nTris);
  const visited = new Uint8Array(nTris);
  const queue = new Int32Array(nTris);
  let qHead = 0, qTail = 0, changed = 0, minTri = faceIndex, maxTri = faceIndex;
  visited[faceIndex] = 1;
  queue[qTail++] = faceIndex;

  while (qHead < qTail) {
    const cur = queue[qHead++];
    const oldId = session.triPartIds[cur];
    const oldPart = session.parts.get(oldId);
    if ((!oldPart || (oldPart.visible && !oldPart.locked)) && oldId !== targetPartId) {
      session.triPartIds[cur] = targetPartId;
      if (cur < minTri) minTri = cur;
      if (cur > maxTri) maxTri = cur;
      changed++;
    }
    adj.forEachNeighbor(cur, (nb) => {
      if (!visited[nb]) {
        visited[nb] = 1;
        queue[qTail++] = nb;
      }
    });
  }

  if (changed > 0) {
    recountPartTris(session);
    syncPaintColors(session, [minTri, maxTri]);
  }
  return changed;
}

/** Detects disconnected 3D wheel islands (4-wheel, 6-wheel, or axle-bridged pairs) with zero fender bleed. */
export function autoDetectWheelIslands(session: PaintableMeshSession, recordUndo = false): number {
  const nTris = session.triCount;
  if (nTris < 12) return 0;
  const [W, H, L] = session.boundsSizeM;
  if (W < 0.05 || H < 0.05 || L < 0.05) return 0;

  const pArr = session.geometry.attributes.position.array as Float32Array;
  const adj = buildCornerAdjacency(session.geometry.attributes.position, nTris);
  const visited = new Uint8Array(nTris);
  const queue = new Int32Array(nTris);
  const candidates: { tris: number[]; cx: number; cz: number }[] = [];
  let islandCount = 0;

  for (let seed = 0; seed < nTris; seed++) {
    if (visited[seed]) continue;
    const seedPart = session.parts.get(session.triPartIds[seed]);
    if (seedPart && (!seedPart.visible || seedPart.locked)) continue;

    islandCount++;
    let qHead = 0, qTail = 0;
    visited[seed] = 1;
    queue[qTail++] = seed;

    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

    while (qHead < qTail) {
      const cur = queue[qHead++];
      const b = cur * 9;
      for (let k = 0; k < 9; k += 3) {
        const vx = pArr[b + k], vy = pArr[b + k + 1], vz = pArr[b + k + 2];
        if (vx < minX) minX = vx; if (vx > maxX) maxX = vx;
        if (vy < minY) minY = vy; if (vy > maxY) maxY = vy;
        if (vz < minZ) minZ = vz; if (vz > maxZ) maxZ = vz;
      }
      adj.forEachNeighbor(cur, (nb) => {
        if (!visited[nb]) {
          visited[nb] = 1;
          queue[qTail++] = nb;
        }
      });
    }

    if (qTail >= nTris * 0.42 || qTail < 6) continue;
    const sx = maxX - minX, sy = maxY - minY, sz = maxZ - minZ;
    const aspect = sy / Math.max(1e-4, sz);
    if (minY > H * 0.24 || maxY > H * 0.72) continue;
    if (sy < H * 0.12 || sz < L * 0.05 || sz > L * 0.38 || aspect < 0.5 || aspect > 1.9) continue;

    const midX = (minX + maxX) * 0.5, midZ = (minZ + maxZ) * 0.5;
    if (sx <= W * 0.45 && Math.abs(midX) >= W * 0.18) {
      const tris: number[] = [];
      for (let i = 0; i < qTail; i++) tris.push(queue[i]);
      candidates.push({ tris, cx: midX, cz: midZ });
    } else if (maxX >= W * 0.28 && minX <= -W * 0.28) {
      const leftTris: number[] = [], rightTris: number[] = [];
      for (let i = 0; i < qTail; i++) {
        const t = queue[i], tx = session.triCentroids[t * 3];
        if (tx >= W * 0.18) leftTris.push(t);
        else if (tx <= -W * 0.18) rightTris.push(t);
      }
      if (leftTris.length >= 4) candidates.push({ tris: leftTris, cx: maxX * 0.7, cz: midZ });
      if (rightTris.length >= 4) candidates.push({ tris: rightTris, cx: minX * 0.7, cz: midZ });
    }
  }

  if (islandCount <= 1 || candidates.length < 2) return 0;
  if (recordUndo) pushPaintUndo(session);

  const sorted = [...candidates].sort((a, b) => b.cz - a.cz);
  const axles: typeof candidates[] = [];
  for (const c of sorted) {
    const prev = axles[axles.length - 1];
    if (prev && Math.abs(prev[0].cz - c.cz) <= L * 0.12) prev.push(c);
    else axles.push([c]);
  }

  const wheelPalette = ['#14b8a6', '#06b6d4', '#10b981', '#22c55e', '#2dd4bf', '#34d399'];
  let wheelIdx = 0;
  for (let a = 0; a < axles.length; a++) {
    for (const c of axles[a]) {
      const side = c.cx >= 0 ? 'l' : 'r';
      const wName = axles.length <= 2 ? `wheel_${a === 0 ? 'f' : 'r'}${side}` : `wheel_a${a}_${side}`;
      let pid = -1;
      for (const p of session.parts.values()) {
        if (p.name === wName) { pid = p.id; p.role = 'wheel'; p.visible = true; break; }
      }
      if (pid < 0) {
        pid = session.nextPartId++;
        session.parts.set(pid, {
          id: pid, name: wName, role: 'wheel', colorHex: wheelPalette[wheelIdx % wheelPalette.length],
          visible: true, locked: false, triCount: 0,
        });
      }
      for (const t of c.tris) session.triPartIds[t] = pid;
      wheelIdx++;
    }
  }

  recountPartTris(session);
  if (!Array.from(session.parts.values()).some((p) => p.role === 'chassis' && p.triCount > 0)) {
    const bodyPart = session.parts.get(findChassisPartId(session));
    if (bodyPart && bodyPart.triCount > 0) {
      bodyPart.role = 'chassis';
      bodyPart.name = 'chassis';
      bodyPart.colorHex = '#3f3f46';
    }
  }
  syncPaintColors(session);
  return wheelIdx;
}

export function isolatePaintPart(session: PaintableMeshSession, partId: number): void {
  const allParts = Array.from(session.parts.values());
  const alreadyIsolated = allParts.every((p) => (p.id === partId ? p.visible : !p.visible));
  for (const p of allParts) p.visible = alreadyIsolated ? true : p.id === partId;
  syncPaintColors(session);
}

export function mergePaintParts(session: PaintableMeshSession, partIdsToMerge: number[], intoPartId: number): void {
  if (partIdsToMerge.length < 2) return;
  pushPaintUndo(session);
  const set = new Set(partIdsToMerge);
  for (let t = 0; t < session.triCount; t++) {
    if (set.has(session.triPartIds[t])) session.triPartIds[t] = intoPartId;
  }
  for (const id of partIdsToMerge) if (id !== intoPartId) session.parts.delete(id);
  recountPartTris(session);
  syncPaintColors(session);
}

export function recountPartTris(session: PaintableMeshSession): void {
  for (const p of session.parts.values()) p.triCount = 0;
  for (let t = 0; t < session.triCount; t++) {
    const p = session.parts.get(session.triPartIds[t]);
    if (p) p.triCount++;
  }
}

export function syncPaintColors(session: PaintableMeshSession, triRange?: [number, number]): void {
  if (session.triCount === 0) return;
  const colorAttr = session.geometry.attributes.color as THREE.BufferAttribute;
  const arr = colorAttr.array as Float32Array;
  const tmpColor = new THREE.Color();
  const rgbCache = new Map<number, [number, number, number]>();

  for (const [id, part] of session.parts) {
    tmpColor.set(part.colorHex);
    rgbCache.set(id, part.visible ? [tmpColor.r, tmpColor.g, tmpColor.b] : [0.06, 0.06, 0.07]);
  }

  const startTri = triRange ? Math.max(0, triRange[0]) : 0;
  const endTri = triRange ? Math.min(session.triCount - 1, triRange[1]) : session.triCount - 1;
  for (let t = startTri; t <= endTri; t++) {
    const rgb = rgbCache.get(session.triPartIds[t]) ?? [0.5, 0.5, 0.5];
    const base = t * 9;
    arr[base] = rgb[0]; arr[base + 1] = rgb[1]; arr[base + 2] = rgb[2];
    arr[base + 3] = rgb[0]; arr[base + 4] = rgb[1]; arr[base + 5] = rgb[2];
    arr[base + 6] = rgb[0]; arr[base + 7] = rgb[1]; arr[base + 8] = rgb[2];
  }
  if (triRange && endTri >= startTri) {
    colorAttr.addUpdateRange(startTri * 9, (endTri - startTri + 1) * 9);
  }
  colorAttr.needsUpdate = true;
}

export function setPaintDisplayMode(session: PaintableMeshSession, mode: PaintDisplayMode): void {
  session.displayMode = mode;
  session.geometry.clearGroups();
  if (mode === 'original' && session.sourceMaterials.length > 0) {
    if (session.sourceMaterials.length === 1) {
      session.mesh.material = session.sourceMaterials[0];
    } else {
      let runStart = 0, runMat = session.triMatIds[0] ?? 0;
      for (let t = 1; t <= session.triCount; t++) {
        const curMat = t < session.triCount ? session.triMatIds[t] : -1;
        if (curMat !== runMat) {
          session.geometry.addGroup(runStart * 3, (t - runStart) * 3, runMat);
          runStart = t;
          runMat = curMat;
        }
      }
      session.mesh.material = session.sourceMaterials;
    }
    const nrmAttr = session.geometry.attributes.normal as THREE.BufferAttribute;
    (nrmAttr.array as Float32Array).set(session.smoothNormals);
    nrmAttr.needsUpdate = true;
  } else {
    session.mesh.material = session.material;
    const nrmAttr = session.geometry.attributes.normal as THREE.BufferAttribute;
    const flatArr = nrmAttr.array as Float32Array;
    for (let t = 0; t < session.triCount; t++) {
      const nx = session.triNormals[t * 3], ny = session.triNormals[t * 3 + 1], nz = session.triNormals[t * 3 + 2];
      const b = t * 9;
      flatArr[b] = nx; flatArr[b + 1] = ny; flatArr[b + 2] = nz;
      flatArr[b + 3] = nx; flatArr[b + 4] = ny; flatArr[b + 5] = nz;
      flatArr[b + 6] = nx; flatArr[b + 7] = ny; flatArr[b + 8] = nz;
    }
    nrmAttr.needsUpdate = true;
  }
}

export function rotatePaintSession(session: PaintableMeshSession, rxDeg: number, ryDeg: number, rzDeg: number): void {
  if (session.triCount === 0) return;
  const rotMat = new THREE.Matrix4().makeRotationFromEuler(
    new THREE.Euler(THREE.MathUtils.degToRad(rxDeg), THREE.MathUtils.degToRad(ryDeg), THREE.MathUtils.degToRad(rzDeg))
  );
  const nrmMat = new THREE.Matrix3().getNormalMatrix(rotMat);
  const posAttr = session.geometry.attributes.position as THREE.BufferAttribute;
  const posArr = posAttr.array as Float32Array;
  const v = new THREE.Vector3(), box = new THREE.Box3();

  for (let i = 0; i < posArr.length; i += 3) {
    v.set(posArr[i], posArr[i + 1], posArr[i + 2]).applyMatrix4(rotMat);
    posArr[i] = v.x; posArr[i + 1] = v.y; posArr[i + 2] = v.z;
    box.expandByPoint(v);
  }
  const c = box.getCenter(new THREE.Vector3());
  const dx = -c.x, dy = -box.min.y, dz = -c.z;
  for (let i = 0; i < posArr.length; i += 3) {
    posArr[i] += dx; posArr[i + 1] += dy; posArr[i + 2] += dz;
  }
  posAttr.needsUpdate = true;

  for (let i = 0; i < session.smoothNormals.length; i += 3) {
    v.set(session.smoothNormals[i], session.smoothNormals[i + 1], session.smoothNormals[i + 2]).applyMatrix3(nrmMat).normalize();
    session.smoothNormals[i] = v.x; session.smoothNormals[i + 1] = v.y; session.smoothNormals[i + 2] = v.z;
  }
  for (let t = 0; t < session.triCount; t++) {
    const b = t * 9;
    session.triCentroids[t * 3] = (posArr[b] + posArr[b + 3] + posArr[b + 6]) / 3;
    session.triCentroids[t * 3 + 1] = (posArr[b + 1] + posArr[b + 4] + posArr[b + 7]) / 3;
    session.triCentroids[t * 3 + 2] = (posArr[b + 2] + posArr[b + 5] + posArr[b + 8]) / 3;
    v.set(session.triNormals[t * 3], session.triNormals[t * 3 + 1], session.triNormals[t * 3 + 2]).applyMatrix3(nrmMat).normalize();
    session.triNormals[t * 3] = v.x; session.triNormals[t * 3 + 1] = v.y; session.triNormals[t * 3 + 2] = v.z;
  }

  session.geometry.computeBoundingBox();
  session.geometry.computeBoundingSphere();
  const sz = new THREE.Vector3();
  session.geometry.boundingBox?.getSize(sz);
  session.boundsSizeM = [r3(sz.x), r3(sz.y), r3(sz.z)];
  session.bvh = new MeshBVH(session.geometry, { indirect: true });
  (session.geometry as THREE.BufferGeometry & { boundsTree?: MeshBVH }).boundsTree = session.bvh;

  // Keep corner wheel part names aligned with rotated +X (left) / +Z (front) quadrants
  const wheelSums = new Map<number, { sx: number; sz: number; n: number }>();
  for (let t = 0; t < session.triCount; t++) {
    const pid = session.triPartIds[t], p = session.parts.get(pid);
    if (!p || p.role !== 'wheel') continue;
    let s = wheelSums.get(pid);
    if (!s) { s = { sx: 0, sz: 0, n: 0 }; wheelSums.set(pid, s); }
    s.sx += session.triCentroids[t * 3];
    s.sz += session.triCentroids[t * 3 + 2];
    s.n++;
  }
  if (wheelSums.size > 0 && wheelSums.size <= 4) {
    const taken = new Set<string>();
    for (const [pid, s] of wheelSums) {
      const p = session.parts.get(pid);
      if (!p || !/^wheel_(?:fl|fr|rl|rr)$/.test(p.name)) continue;
      const nextName = `wheel_${s.sz / s.n >= 0 ? 'f' : 'r'}${s.sx / s.n >= 0 ? 'l' : 'r'}`;
      if (!taken.has(nextName)) { p.name = nextName; taken.add(nextName); }
    }
  }

  setPaintDisplayMode(session, session.displayMode);
}

/** Finds the closest existing mesh vertex on `faceIndex` for hole-filler snapping. */
export function findNearestMeshVertex(session: PaintableMeshSession, pointLocal: THREE.Vector3, faceIndex = -1): [number, number, number] {
  const pos = session.geometry.attributes.position.array as Float32Array;
  let bestD2 = Infinity, bx = pointLocal.x, by = pointLocal.y, bz = pointLocal.z;
  if (faceIndex >= 0 && faceIndex < session.triCount) {
    const b = faceIndex * 9;
    for (let k = 0; k < 3; k++) {
      const vx = pos[b + k * 3], vy = pos[b + k * 3 + 1], vz = pos[b + k * 3 + 2];
      const d2 = (vx - pointLocal.x) ** 2 + (vy - pointLocal.y) ** 2 + (vz - pointLocal.z) ** 2;
      if (d2 < bestD2) { bestD2 = d2; bx = vx; by = vy; bz = vz; }
    }
  }
  return [bx, by, bz];
}

/** Triangulates a 3+ vertex loop and appends the new triangles directly into the session mesh. */
export function appendFilledTriangles(
  session: PaintableMeshSession,
  loopPts: readonly [number, number, number][],
  targetPartId: number
): number {
  if (loopPts.length < 3) return 0;
  const pts = loopPts.map((p) => new THREE.Vector3(p[0], p[1], p[2]));
  const avgN = new THREE.Vector3();
  for (let i = 0; i < pts.length; i++) {
    const cur = pts[i], nxt = pts[(i + 1) % pts.length];
    avgN.x += (cur.y - nxt.y) * (cur.z + nxt.z);
    avgN.y += (cur.z - nxt.z) * (cur.x + nxt.x);
    avgN.z += (cur.x - nxt.x) * (cur.y + nxt.y);
  }
  if (avgN.lengthSq() < 1e-10) avgN.set(0, 1, 0); else avgN.normalize();

  const refUp = Math.abs(avgN.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  const uAxis = new THREE.Vector3().crossVectors(refUp, avgN).normalize();
  const vAxis = new THREE.Vector3().crossVectors(avgN, uAxis).normalize();
  const contour2D = pts.map((p) => new THREE.Vector2(p.dot(uAxis), p.dot(vAxis)));
  const triIdx = pts.length === 3 ? [[0, 1, 2]] : THREE.ShapeUtils.triangulateShape(contour2D, []);
  if (triIdx.length === 0) return 0;

  pushPaintMeshUndo(session);

  const added = triIdx.length, oldCount = session.triCount, newCount = oldCount + added;
  const oldPos = session.geometry.attributes.position.array as Float32Array;
  const oldNrm = session.geometry.attributes.normal.array as Float32Array;
  const oldUv = session.geometry.attributes.uv?.array as Float32Array | undefined;

  const nextPos = new Float32Array(newCount * 9), nextNrm = new Float32Array(newCount * 9), nextSmooth = new Float32Array(newCount * 9);
  const nextUv = oldUv ? new Float32Array(newCount * 6) : null;
  const nextIds = new Int32Array(newCount), nextMatIds = new Int32Array(newCount);
  const nextCentroids = new Float32Array(newCount * 3), nextTriNormals = new Float32Array(newCount * 3);

  nextPos.set(oldPos); nextNrm.set(oldNrm); nextSmooth.set(session.smoothNormals);
  if (nextUv && oldUv) nextUv.set(oldUv);
  nextIds.set(session.triPartIds); nextMatIds.set(session.triMatIds);
  nextCentroids.set(session.triCentroids); nextTriNormals.set(session.triNormals);

  const e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), fn = new THREE.Vector3();
  for (let i = 0; i < added; i++) {
    const [ia, ib, ic] = triIdx[i];
    const a = pts[ia], b = pts[ib], c = pts[ic];
    e1.subVectors(b, a); e2.subVectors(c, a); fn.crossVectors(e1, e2);
    if (fn.lengthSq() > 1e-12) fn.normalize(); else fn.copy(avgN);
    const t = oldCount + i, p9 = t * 9;
    nextPos[p9] = a.x; nextPos[p9 + 1] = a.y; nextPos[p9 + 2] = a.z;
    nextPos[p9 + 3] = b.x; nextPos[p9 + 4] = b.y; nextPos[p9 + 5] = b.z;
    nextPos[p9 + 6] = c.x; nextPos[p9 + 7] = c.y; nextPos[p9 + 8] = c.z;
    for (let k = 0; k < 3; k++) {
      nextNrm[p9 + k * 3] = fn.x; nextNrm[p9 + k * 3 + 1] = fn.y; nextNrm[p9 + k * 3 + 2] = fn.z;
      nextSmooth[p9 + k * 3] = fn.x; nextSmooth[p9 + k * 3 + 1] = fn.y; nextSmooth[p9 + k * 3 + 2] = fn.z;
    }
    if (nextUv) {
      const u6 = t * 6;
      nextUv[u6 + 2] = 1; nextUv[u6 + 5] = 1;
    }
    nextIds[t] = targetPartId; nextMatIds[t] = 0;
    nextCentroids[t * 3] = (a.x + b.x + c.x) / 3;
    nextCentroids[t * 3 + 1] = (a.y + b.y + c.y) / 3;
    nextCentroids[t * 3 + 2] = (a.z + b.z + c.z) / 3;
    nextTriNormals[t * 3] = fn.x; nextTriNormals[t * 3 + 1] = fn.y; nextTriNormals[t * 3 + 2] = fn.z;
  }

  session.triCount = newCount; session.triPartIds = nextIds; session.triMatIds = nextMatIds;
  session.triCentroids = nextCentroids; session.triNormals = nextTriNormals; session.smoothNormals = nextSmooth;

  session.geometry.setAttribute('position', new THREE.BufferAttribute(nextPos, 3));
  session.geometry.setAttribute('normal', new THREE.BufferAttribute(nextNrm, 3));
  if (nextUv) session.geometry.setAttribute('uv', new THREE.BufferAttribute(nextUv, 2));
  session.geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(newCount * 9), 3));
  session.geometry.computeBoundingBox(); session.geometry.computeBoundingSphere();
  session.bvh = new MeshBVH(session.geometry, { indirect: true });
  (session.geometry as THREE.BufferGeometry & { boundsTree?: MeshBVH }).boundsTree = session.bvh;

  recountPartTris(session);
  syncPaintColors(session);
  setPaintDisplayMode(session, session.displayMode);
  return added;
}

export interface QuickCutTargetSpec {
  readonly key: string;
  readonly name: string;
  readonly label: string;
  readonly role: VehicleSemanticRole;
  readonly colorHex: string;
}

export const QUICK_CUT_TARGETS: readonly QuickCutTargetSpec[] = [
  { key: 'chassis', name: 'chassis', label: 'Chassis', role: 'chassis', colorHex: '#3f3f46' },
  { key: 'wheel_fl', name: 'wheel_fl', label: 'Wheel FL', role: 'wheel', colorHex: '#14b8a6' },
  { key: 'wheel_fr', name: 'wheel_fr', label: 'Wheel FR', role: 'wheel', colorHex: '#06b6d4' },
  { key: 'wheel_rl', name: 'wheel_rl', label: 'Wheel RL', role: 'wheel', colorHex: '#10b981' },
  { key: 'wheel_rr', name: 'wheel_rr', label: 'Wheel RR', role: 'wheel', colorHex: '#22c55e' },
  { key: 'door_fl', name: 'door_fl', label: 'Door FL', role: 'door_fl', colorHex: '#d1322c' },
  { key: 'door_fr', name: 'door_fr', label: 'Door FR', role: 'door_fr', colorHex: '#ef4444' },
  { key: 'hood', name: 'hood', label: 'Hood', role: 'hood', colorHex: '#3b6bc4' },
  { key: 'trunk', name: 'trunk', label: 'Trunk', role: 'trunk', colorHex: '#a855f7' },
  { key: 'tailgate', name: 'tailgate', label: 'Tailgate', role: 'tailgate', colorHex: '#c93b98' },
  { key: 'glass', name: 'glass', label: 'Glass', role: 'glass', colorHex: '#7dd3fc' },
  { key: 'bumper_f', name: 'bumper_front', label: 'Bumper', role: 'bumper', colorHex: '#e25aa8' },
];

export function ensureSemanticPart(
  session: PaintableMeshSession,
  role: VehicleSemanticRole,
  preferredName?: string,
  preferredHex?: string
): number {
  const targetName = preferredName || role;
  for (const p of session.parts.values()) {
    if (p.name === targetName) {
      p.role = role;
      p.visible = true;
      p.locked = false;
      return p.id;
    }
  }
  if (role !== 'wheel' && role !== 'static_part' && role !== 'bumper') {
    for (const p of session.parts.values()) {
      if (p.role === role) {
        p.visible = true;
        p.locked = false;
        return p.id;
      }
    }
  }
  const id = session.nextPartId++;
  const usedHexes = Array.from(session.parts.values()).map((p) => p.colorHex);
  const roleHex = preferredHex ?? PAINT_ROLE_OPTIONS.find((r) => r.role === role)?.colorHex;
  const colorHex = roleHex && !usedHexes.includes(roleHex) ? roleHex : pickDistinctPartColor(usedHexes, id);
  session.parts.set(id, { id, name: targetName, role, colorHex, visible: true, locked: false, triCount: 0 });
  return id;
}

interface CutAttrVert {
  px: number; py: number; pz: number;
  sx: number; sy: number; sz: number;
  u: number; v: number;
}

interface CutPlane3 {
  nx: number; ny: number; nz: number; d: number;
}

function lerpCutVert(a: CutAttrVert, b: CutAttrVert, t: number): CutAttrVert {
  const sx = a.sx + (b.sx - a.sx) * t;
  const sy = a.sy + (b.sy - a.sy) * t;
  const sz = a.sz + (b.sz - a.sz) * t;
  const sLen = Math.hypot(sx, sy, sz) || 1;
  return {
    px: a.px + (b.px - a.px) * t,
    py: a.py + (b.py - a.py) * t,
    pz: a.pz + (b.pz - a.pz) * t,
    sx: sx / sLen,
    sy: sy / sLen,
    sz: sz / sLen,
    u: a.u + (b.u - a.u) * t,
    v: a.v + (b.v - a.v) * t,
  };
}

function splitConvexPolyByPlane(verts: CutAttrVert[], pl: CutPlane3): { inside: CutAttrVert[]; outside: CutAttrVert[] } {
  const n = verts.length;
  if (n < 3) return { inside: [], outside: [] };
  const dists = new Float64Array(n);
  let allIn = true, allOut = true;
  const eps = 1e-7;
  for (let i = 0; i < n; i++) {
    const v = verts[i];
    const d = pl.nx * v.px + pl.ny * v.py + pl.nz * v.pz + pl.d;
    dists[i] = d;
    if (d < -eps) allIn = false;
    if (d > eps) allOut = false;
  }
  if (allIn) return { inside: verts, outside: [] };
  if (allOut) return { inside: [], outside: verts };

  const inside: CutAttrVert[] = [];
  const outside: CutAttrVert[] = [];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const vi = verts[i], vj = verts[j];
    const di = dists[i], dj = dists[j];
    if (di >= -eps) inside.push(vi);
    if (di <= eps) outside.push(vi);
    if ((di > eps && dj < -eps) || (di < -eps && dj > eps)) {
      const t = di / (di - dj);
      const mid = lerpCutVert(vi, vj, Math.max(0, Math.min(1, t)));
      inside.push(mid);
      outside.push(mid);
    }
  }
  return {
    inside: inside.length >= 3 ? inside : [],
    outside: outside.length >= 3 ? outside : [],
  };
}

function pointInPoly2D(x: number, y: number, poly: readonly [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], yi = poly[i][1];
    const xj = poly[j][0], yj = poly[j][1];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-18) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function segsIntersect2D(
  ax: number, ay: number, bx: number, by: number,
  cx: number, cy: number, dx: number, dy: number
): boolean {
  const cross = (px: number, py: number, qx: number, qy: number, rx: number, ry: number) =>
    (qx - px) * (ry - py) - (qy - py) * (rx - px);
  const d1 = cross(cx, cy, dx, dy, ax, ay);
  const d2 = cross(cx, cy, dx, dy, bx, by);
  const d3 = cross(ax, ay, bx, by, cx, cy);
  const d4 = cross(ax, ay, bx, by, dx, dy);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

function pointInTri2D(
  px: number, py: number,
  ax: number, ay: number, bx: number, by: number, cx: number, cy: number
): boolean {
  const s1 = (bx - ax) * (py - ay) - (by - ay) * (px - ax);
  const s2 = (cx - bx) * (py - by) - (cy - by) * (px - bx);
  const s3 = (ax - cx) * (py - cy) - (ay - cy) * (px - cx);
  return !((s1 < 0 || s2 < 0 || s3 < 0) && (s1 > 0 || s2 > 0 || s3 > 0));
}

/**
 * Slices `session` triangles along an exact screen-space polygon (`screenPolyNdc` in `[-1, 1]^2`),
 * splitting straddling seam triangles cleanly along 3D camera frustum planes with zero sawtooth jaggedness.
 * When `cutThrough` is false, BVH ray-occlusion ensures only visible front surfaces are cut.
 */
export function knifeCutPolygon(
  session: PaintableMeshSession,
  screenPolyNdc: readonly [number, number][],
  camera: THREE.Camera,
  targetPartId: number,
  cutThrough = false
): number {
  const dstPart = session.parts.get(targetPartId);
  if (!dstPart || dstPart.locked || session.triCount === 0) return 0;

  const cleaned: [number, number][] = [];
  for (const pt of screenPolyNdc) {
    const prev = cleaned[cleaned.length - 1];
    if (!prev || Math.hypot(pt[0] - prev[0], pt[1] - prev[1]) > 1e-4) {
      cleaned.push([pt[0], pt[1]]);
    }
  }
  if (cleaned.length >= 2) {
    const first = cleaned[0], last = cleaned[cleaned.length - 1];
    if (Math.hypot(first[0] - last[0], first[1] - last[1]) <= 1e-4) cleaned.pop();
  }
  if (cleaned.length < 3) return 0;

  let signedArea = 0;
  for (let i = 0; i < cleaned.length; i++) {
    const a = cleaned[i], b = cleaned[(i + 1) % cleaned.length];
    signedArea += a[0] * b[1] - b[0] * a[1];
  }
  if (Math.abs(signedArea) < 1e-6) return 0;
  if (signedArea < 0) cleaned.reverse();

  let polyMinX = Infinity, polyMinY = Infinity, polyMaxX = -Infinity, polyMaxY = -Infinity;
  for (const [x, y] of cleaned) {
    if (x < polyMinX) polyMinX = x;
    if (x > polyMaxX) polyMaxX = x;
    if (y < polyMinY) polyMinY = y;
    if (y > polyMaxY) polyMaxY = y;
  }

  camera.updateMatrixWorld(true);
  session.mesh.updateMatrixWorld(true);
  const meshWorld = session.mesh.matrixWorld;
  const invMeshWorld = meshWorld.clone().invert();

  const raycaster = new THREE.Raycaster();
  const ndcVec = new THREE.Vector2();
  const rays = cleaned.map(([nx, ny]) => {
    raycaster.setFromCamera(ndcVec.set(nx, ny), camera);
    const r = raycaster.ray.clone().applyMatrix4(invMeshWorld);
    r.direction.normalize();
    return { o: r.origin.clone(), d: r.direction.clone() };
  });

  const contour2D = cleaned.map(([x, y]) => new THREE.Vector2(x, y));
  const triIndices = cleaned.length === 3 ? [[0, 1, 2]] : THREE.ShapeUtils.triangulateShape(contour2D, []);
  if (triIndices.length === 0) return 0;

  const cones: [CutPlane3, CutPlane3, CutPlane3][] = [];
  const tmpU = new THREE.Vector3(), tmpN = new THREE.Vector3(), tmpMid = new THREE.Vector3();
  for (const [i0, i1, i2] of triIndices) {
    const idxs = [i0, i1, i2];
    const planes: CutPlane3[] = [];
    let validCone = true;
    for (let e = 0; e < 3; e++) {
      const ra = rays[idxs[e]], rb = rays[idxs[(e + 1) % 3]], rc = rays[idxs[(e + 2) % 3]];
      tmpU.copy(rb.o).add(rb.d).sub(ra.o);
      tmpN.crossVectors(tmpU, ra.d);
      const len = tmpN.length();
      if (len < 1e-10) { validCone = false; break; }
      tmpN.divideScalar(len);
      let d = -tmpN.dot(ra.o);
      tmpMid.copy(rc.o).add(rc.d);
      if (tmpN.dot(tmpMid) + d < 0) {
        tmpN.negate();
        d = -d;
      }
      planes.push({ nx: tmpN.x, ny: tmpN.y, nz: tmpN.z, d });
    }
    if (validCone && planes.length === 3) cones.push([planes[0], planes[1], planes[2]]);
  }
  if (cones.length === 0) return 0;

  const oldCount = session.triCount;
  const oldPos = session.geometry.attributes.position.array as Float32Array;
  const oldSmooth = session.smoothNormals;
  const oldUv = session.geometry.attributes.uv ? (session.geometry.attributes.uv.array as Float32Array) : null;
  const oldIds = session.triPartIds;
  const oldMatIds = session.triMatIds;
  const oldCentroids = session.triCentroids;
  const oldTriNormals = session.triNormals;

  const outPos: number[] = [];
  const outNrm: number[] = [];
  const outSmooth: number[] = [];
  const outUv: number[] | null = oldUv ? [] : null;
  const outIds: number[] = [];
  const outMatIds: number[] = [];
  const outCentroids: number[] = [];
  const outTriNormals: number[] = [];

  const emitOriginalTri = (t: number, partId: number) => {
    const b9 = t * 9, b3 = t * 3;
    const nx = oldTriNormals[b3], ny = oldTriNormals[b3 + 1], nz = oldTriNormals[b3 + 2];
    for (let k = 0; k < 9; k++) outPos.push(oldPos[b9 + k]);
    outNrm.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
    for (let k = 0; k < 9; k++) outSmooth.push(oldSmooth[b9 + k]);
    if (outUv && oldUv) {
      const u6 = t * 6;
      for (let k = 0; k < 6; k++) outUv.push(oldUv[u6 + k]);
    }
    outIds.push(partId);
    outMatIds.push(oldMatIds[t]);
    outCentroids.push(oldCentroids[b3], oldCentroids[b3 + 1], oldCentroids[b3 + 2]);
    outTriNormals.push(nx, ny, nz);
  };

  const e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), fn = new THREE.Vector3();
  const emitPolyFan = (poly: CutAttrVert[], partId: number, matId: number, fallbackNx: number, fallbackNy: number, fallbackNz: number) => {
    const a = poly[0];
    for (let i = 1; i + 1 < poly.length; i++) {
      const b = poly[i], c = poly[i + 1];
      e1.set(b.px - a.px, b.py - a.py, b.pz - a.pz);
      e2.set(c.px - a.px, c.py - a.py, c.pz - a.pz);
      fn.crossVectors(e1, e2);
      const area2Sq = fn.lengthSq();
      if (area2Sq < 1e-13) continue;
      fn.divideScalar(Math.sqrt(area2Sq));
      if (fn.x * fallbackNx + fn.y * fallbackNy + fn.z * fallbackNz < 0) fn.set(fallbackNx, fallbackNy, fallbackNz);

      outPos.push(a.px, a.py, a.pz, b.px, b.py, b.pz, c.px, c.py, c.pz);
      outNrm.push(fn.x, fn.y, fn.z, fn.x, fn.y, fn.z, fn.x, fn.y, fn.z);
      outSmooth.push(a.sx, a.sy, a.sz, b.sx, b.sy, b.sz, c.sx, c.sy, c.sz);
      if (outUv) outUv.push(a.u, a.v, b.u, b.v, c.u, c.v);
      outIds.push(partId);
      outMatIds.push(matId);
      outCentroids.push((a.px + b.px + c.px) / 3, (a.py + b.py + c.py) / 3, (a.pz + b.pz + c.pz) / 3);
      outTriNormals.push(fn.x, fn.y, fn.z);
    }
  };

  const vProj = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  const cProj = new THREE.Vector3();
  const occRay = new THREE.Ray();
  const skinProbeRay = new THREE.Ray();
  const skinProbeHit = new THREE.Vector3();
  const isSideDoorCut =
    dstPart.role === 'door_fl' || dstPart.role === 'door_fr' || dstPart.role === 'door_rl' || dstPart.role === 'door_rr';
  const sideDoorSign: 1 | -1 = dstPart.role === 'door_fr' || dstPart.role === 'door_rr' ? -1 : 1;
  session.geometry.computeBoundingBox();
  const xSkinOrigin = Math.max(
    Math.abs(session.geometry.boundingBox?.min.x ?? -1),
    Math.abs(session.geometry.boundingBox?.max.x ?? 1),
  ) + 0.6;
  const seamWeldMap = new Map<string, [number, number, number]>();
  const weldCutVert = (v: CutAttrVert) => {
    const qx = Math.round(v.px * 1024);
    const qy = Math.round(v.py * 1024);
    const qz = Math.round(v.pz * 1024);
    const k = `${qx},${qy},${qz}`;
    const hit = seamWeldMap.get(k);
    if (hit) {
      v.px = hit[0]; v.py = hit[1]; v.pz = hit[2];
    } else {
      seamWeldMap.set(k, [v.px, v.py, v.pz]);
    }
  };
  let changed = 0;

  const isOccludedAtLocal = (lx: number, ly: number, lz: number, triIndex: number): { occluded: boolean; backfacing: boolean } => {
    cProj.set(lx, ly, lz).applyMatrix4(meshWorld).project(camera);
    raycaster.setFromCamera(ndcVec.set(cProj.x, cProj.y), camera);
    occRay.copy(raycaster.ray).applyMatrix4(invMeshWorld);
    occRay.direction.normalize();

    const dx = lx - occRay.origin.x, dy = ly - occRay.origin.y, dz = lz - occRay.origin.z;
    const distToTarget = dx * occRay.direction.x + dy * occRay.direction.y + dz * occRay.direction.z;
    if (distToTarget <= 1e-4) return { occluded: false, backfacing: false };

    const tnx = oldTriNormals[triIndex * 3], tny = oldTriNormals[triIndex * 3 + 1], tnz = oldTriNormals[triIndex * 3 + 2];
    if (tnx * occRay.direction.x + tny * occRay.direction.y + tnz * occRay.direction.z > 0.25) {
      return { occluded: false, backfacing: true };
    }

    if (!session.bvh) return { occluded: false, backfacing: false };
    const maxCheckDist = distToTarget - Math.max(0.028, distToTarget * 0.008);
    if (maxCheckDist <= 1e-4) return { occluded: false, backfacing: false };

    let blocked = false;
    const hitPt = new THREE.Vector3();
    session.bvh.shapecast({
      intersectsBounds: (box) => occRay.intersectsBox(box),
      intersectsTriangle: (tri, hitIdx) => {
        if (hitIdx === triIndex) return false;
        const hp = session.parts.get(oldIds[hitIdx]);
        if (hp && !hp.visible) return false;
        if (occRay.intersectTriangle(tri.a, tri.b, tri.c, false, hitPt) && occRay.origin.distanceTo(hitPt) < maxCheckDist) {
          blocked = true;
          return true;
        }
        return false;
      },
    });
    return { occluded: blocked, backfacing: false };
  };

  let pushedUndo = false;

  for (let t = 0; t < oldCount; t++) {
    const oldId = oldIds[t];
    const curPart = session.parts.get(oldId);
    if (oldId === targetPartId || (curPart && (!curPart.visible || curPart.locked))) {
      emitOriginalTri(t, oldId);
      continue;
    }

    const b9 = t * 9, b3 = t * 3;
    let tMinX = Infinity, tMinY = Infinity, tMaxX = -Infinity, tMaxY = -Infinity;
    let behindCam = false;
    for (let k = 0; k < 3; k++) {
      const vp = vProj[k];
      vp.set(oldPos[b9 + k * 3], oldPos[b9 + k * 3 + 1], oldPos[b9 + k * 3 + 2]).applyMatrix4(meshWorld).project(camera);
      if (vp.z > 1.0 || !Number.isFinite(vp.x) || !Number.isFinite(vp.y)) { behindCam = true; break; }
      if (vp.x < tMinX) tMinX = vp.x;
      if (vp.x > tMaxX) tMaxX = vp.x;
      if (vp.y < tMinY) tMinY = vp.y;
      if (vp.y > tMaxY) tMaxY = vp.y;
    }
    if (behindCam || tMaxX < polyMinX || tMinX > polyMaxX || tMaxY < polyMinY || tMinY > polyMaxY) {
      emitOriginalTri(t, oldId);
      continue;
    }

    if (!cutThrough) {
      const { occluded, backfacing } = isOccludedAtLocal(oldCentroids[b3], oldCentroids[b3 + 1], oldCentroids[b3 + 2], t);
      if (occluded || backfacing) {
        emitOriginalTri(t, oldId);
        continue;
      }
    } else if (isSideDoorCut && session.bvh) {
      // BVH outer-skin depth gate (`d_door = 0.14 m`) with lower-panel hull baseline to filter protruding side mirrors
      const cx = oldCentroids[b3], cy = oldCentroids[b3 + 1], cz = oldCentroids[b3 + 2];
      if (sideDoorSign * cx < 0.02 || (curPart && (curPart.role === 'seat' || curPart.role === 'steering_wheel' || curPart.role === 'wheel'))) {
        emitOriginalTri(t, oldId);
        continue;
      }
      const bbox = session.geometry.boundingBox;
      const yLowRef = bbox ? bbox.min.y + (bbox.max.y - bbox.min.y) * 0.35 : cy;
      skinProbeRay.origin.set(sideDoorSign * xSkinOrigin, yLowRef, cz);
      skinProbeRay.direction.set(-sideDoorSign, 0, 0);
      let colMinDist = Infinity;
      session.bvh.shapecast({
        intersectsBounds: (box) => skinProbeRay.intersectsBox(box),
        intersectsTriangle: (tri, hitIdx) => {
          const hp = session.parts.get(oldIds[hitIdx]);
          if (hp && (!hp.visible || hp.role === 'mirror' || hp.role === 'wheel')) return false;
          if (skinProbeRay.intersectTriangle(tri.a, tri.b, tri.c, false, skinProbeHit)) {
            const d = skinProbeRay.origin.distanceTo(skinProbeHit);
            if (d < colMinDist) colMinDist = d;
          }
          return false;
        },
      });
      const colHullSignedX = Number.isFinite(colMinDist) ? xSkinOrigin - colMinDist : null;

      skinProbeRay.origin.set(sideDoorSign * xSkinOrigin, cy, cz);
      skinProbeRay.direction.set(-sideDoorSign, 0, 0);
      const rayHits: number[] = [];
      session.bvh.shapecast({
        intersectsBounds: (box) => skinProbeRay.intersectsBox(box),
        intersectsTriangle: (tri, hitIdx) => {
          const hp = session.parts.get(oldIds[hitIdx]);
          if (hp && (!hp.visible || hp.role === 'mirror' || hp.role === 'wheel')) return false;
          if (skinProbeRay.intersectTriangle(tri.a, tri.b, tri.c, false, skinProbeHit)) {
            rayHits.push(xSkinOrigin - skinProbeRay.origin.distanceTo(skinProbeHit));
          }
          return false;
        },
      });
      if (rayHits.length === 0) {
        emitOriginalTri(t, oldId);
        continue;
      }
      rayHits.sort((a, b) => b - a);
      let outerSignedX = rayHits[0]!;
      if (colHullSignedX !== null && outerSignedX > colHullSignedX + 0.075) {
        const behindMirror = rayHits.find((hx) => hx <= colHullSignedX + 0.075 && hx >= colHullSignedX - 0.16);
        outerSignedX = behindMirror ?? colHullSignedX;
      }
      const minTriSignedX = Math.min(
        sideDoorSign * oldPos[b9],
        sideDoorSign * oldPos[b9 + 3],
        sideDoorSign * oldPos[b9 + 6],
      );
      if (minTriSignedX < outerSignedX - 0.14) {
        emitOriginalTri(t, oldId);
        continue;
      }
    }

    const ax = vProj[0].x, ay = vProj[0].y;
    const bx = vProj[1].x, by = vProj[1].y;
    const cx = vProj[2].x, cy = vProj[2].y;

    let crossesBoundary = false;
    for (let i = 0; i < cleaned.length && !crossesBoundary; i++) {
      const p0 = cleaned[i], p1 = cleaned[(i + 1) % cleaned.length];
      if (
        segsIntersect2D(ax, ay, bx, by, p0[0], p0[1], p1[0], p1[1]) ||
        segsIntersect2D(bx, by, cx, cy, p0[0], p0[1], p1[0], p1[1]) ||
        segsIntersect2D(cx, cy, ax, ay, p0[0], p0[1], p1[0], p1[1]) ||
        pointInTri2D(p0[0], p0[1], ax, ay, bx, by, cx, cy)
      ) {
        crossesBoundary = true;
      }
    }

    if (!crossesBoundary) {
      const mx = (ax + bx + cx) / 3, my = (ay + by + cy) / 3;
      if (pointInPoly2D(mx, my, cleaned)) {
        if (!pushedUndo) { pushPaintMeshUndo(session); pushedUndo = true; }
        emitOriginalTri(t, targetPartId);
        changed++;
      } else {
        emitOriginalTri(t, oldId);
      }
      continue;
    }

    const u6 = t * 6;
    const triVerts: CutAttrVert[] = [0, 1, 2].map((k) => ({
      px: oldPos[b9 + k * 3], py: oldPos[b9 + k * 3 + 1], pz: oldPos[b9 + k * 3 + 2],
      sx: oldSmooth[b9 + k * 3], sy: oldSmooth[b9 + k * 3 + 1], sz: oldSmooth[b9 + k * 3 + 2],
      u: oldUv ? oldUv[u6 + k * 2] : 0, v: oldUv ? oldUv[u6 + k * 2 + 1] : 0,
    }));

    let rem: CutAttrVert[][] = [triVerts];
    const inPolys: CutAttrVert[][] = [];
    for (const [p0, p1, p2] of cones) {
      const nextRem: CutAttrVert[][] = [];
      for (const q of rem) {
        const s0 = splitConvexPolyByPlane(q, p0);
        if (s0.outside.length >= 3) nextRem.push(s0.outside);
        if (s0.inside.length < 3) continue;
        const s1 = splitConvexPolyByPlane(s0.inside, p1);
        if (s1.outside.length >= 3) nextRem.push(s1.outside);
        if (s1.inside.length < 3) continue;
        const s2 = splitConvexPolyByPlane(s1.inside, p2);
        if (s2.outside.length >= 3) nextRem.push(s2.outside);
        if (s2.inside.length >= 3) inPolys.push(s2.inside);
      }
      rem = nextRem;
    }

    if (inPolys.length === 0) {
      emitOriginalTri(t, oldId);
      continue;
    }

    if (!pushedUndo) { pushPaintMeshUndo(session); pushedUndo = true; }
    const nx = oldTriNormals[b3], ny = oldTriNormals[b3 + 1], nz = oldTriNormals[b3 + 2];
    const matId = oldMatIds[t];
    for (const ip of inPolys) {
      for (const v of ip) weldCutVert(v);
      emitPolyFan(ip, targetPartId, matId, nx, ny, nz);
    }
    for (const op of rem) {
      for (const v of op) weldCutVert(v);
      emitPolyFan(op, oldId, matId, nx, ny, nz);
    }
    changed++;
  }

  if (changed === 0) return 0;

  const newCount = outIds.length;
  session.triCount = newCount;
  session.triPartIds = new Int32Array(outIds);
  session.triMatIds = new Int32Array(outMatIds);
  session.triCentroids = new Float32Array(outCentroids);
  session.triNormals = new Float32Array(outTriNormals);
  session.smoothNormals = new Float32Array(outSmooth);

  session.geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(outPos), 3));
  session.geometry.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(outNrm), 3));
  if (outUv) session.geometry.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(outUv), 2));
  session.geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(newCount * 9), 3));
  session.geometry.computeBoundingBox();
  session.geometry.computeBoundingSphere();
  session.bvh = newCount > 0 ? new MeshBVH(session.geometry, { indirect: true }) : undefined;
  (session.geometry as THREE.BufferGeometry & { boundsTree?: MeshBVH }).boundsTree = session.bvh;

  recountPartTris(session);
  syncPaintColors(session);
  setPaintDisplayMode(session, session.displayMode);
  return changed;
}

function extractCornerWheelTag(rawName: string): string | null {
  const n = rawName.toLowerCase();
  const m = n.match(/(?:^|[^a-z0-9])(?:wheel|tire|tyre|rim)[_-]?(fl|fr|rl|rr|a\d+_[lr])(?:[^a-z0-9]|$)/);
  if (m) return `wheel_${m[1]!}`;
  return null;
}

const SINGULAR_CLOSURE_ROLES = new Set<VehicleSemanticRole>([
  'hood',
  'tailgate',
  'trunk',
  'moonroof',
  'door_fl',
  'door_fr',
  'door_rl',
  'door_rr',
  'door_slide_l',
  'door_slide_r',
]);

function guessRoleFromName(rawName: string): VehicleSemanticRole {
  const n = rawName.toLowerCase();
  if (n.includes('steer')) {
    return n.includes('col') || n.includes('shaft') || n.includes('rack') ? 'static_part' : 'steering_wheel';
  }
  if (n.includes('shifter')) return 'shifter';
  if (n.includes('wheel_well') || n.includes('well_liner') || n.includes('chassis') || n.includes('floor')) return 'chassis';
  if (n.includes('wheel_tub')) return 'static_part';
  if (extractCornerWheelTag(n) || n.includes('wheel') || n.includes('tire') || n.includes('tyre') || n.includes('rim')) return 'wheel';
  if (n.includes('mirror_rearview') || n.includes('rearview')) return 'static_part';
  if (n.includes('mirror')) return 'mirror';
  if (n.includes('moonroof') || n.includes('sunroof')) return 'moonroof';
  // Primary hood/trunk/door assemblies act as hinged panels; ornaments/bulges/handles/trim stay attached to their assembly or chassis
  if ((n.includes('hood') || n.includes('bonnet')) && !n.includes('ornament') && !n.includes('bulge') && !n.includes('badge') && !n.includes('scoop') && !n.includes('latch')) {
    return 'hood';
  }
  if (n.includes('tailgate') && !n.includes('latch') && !n.includes('handle') && !n.includes('trim')) return 'tailgate';
  if ((n.includes('trunk') || n.includes('boot')) && !n.includes('trim') && !n.includes('badge') && !n.includes('latch')) return 'trunk';
  if (n.includes('slide') && n.includes('door')) return /(?:^|_)r(?:_|$)/.test(n) ? 'door_slide_r' : 'door_slide_l';
  if (
    n.includes('door') &&
    !n.includes('molding') &&
    !n.includes('chrome') &&
    !n.includes('handle') &&
    !n.includes('rub') &&
    !n.includes('trim') &&
    !n.includes('sill') &&
    !n.includes('jamb')
  ) {
    return /(?:^|_)rl(?:_|$)/.test(n)
      ? 'door_rl'
      : /(?:^|_)rr(?:_|$)/.test(n)
        ? 'door_rr'
        : /(?:^|_)fr(?:_|$)|_r$/.test(n)
          ? 'door_fr'
          : 'door_fl';
  }
  if (n.includes('glass') || n.includes('windshield')) return 'glass';
  if (n.includes('seat')) return 'seat';
  if (n.includes('bumper') && !n.includes('amber') && !n.includes('signal') && !n.includes('light') && !n.includes('lamp')) return 'bumper';
  if (n.includes('thruster') || (n.includes('prop') && !n.includes('propellant'))) return 'thruster';
  return 'static_part';
}

function resolveCanonicalImportAssembly(rawPath: string): { key: string; role: VehicleSemanticRole } | null {
  const segments = rawPath.split('/').filter(Boolean);
  const leaf = segments[segments.length - 1] ?? rawPath;
  const leafLower = leaf.toLowerCase();
  const isSteerShaftLeaf =
    leafLower.includes('steer') && (leafLower.includes('col') || leafLower.includes('shaft') || leafLower.includes('rack'));
  for (let i = 0; i + 1 < segments.length; i++) {
    const seg = segments[i]!;
    const wTag = extractCornerWheelTag(seg);
    if (wTag) return { key: wTag, role: 'wheel' };
    const pRole = guessRoleFromName(seg);
    if (SINGULAR_CLOSURE_ROLES.has(pRole)) {
      return { key: pRole, role: pRole };
    }
    if (pRole === 'steering_wheel' && !isSteerShaftLeaf) {
      return { key: 'steering_wheel', role: 'steering_wheel' };
    }
    if (pRole === 'bumper') {
      const bKey = /(?:rear|_r(?:ear)?\b)/i.test(seg) ? 'bumper_rear' : 'bumper_front';
      return { key: bKey, role: 'bumper' };
    }
    if (pRole === 'mirror') {
      const mKey = /(?:_fr|_r$)/i.test(seg) ? 'mirror_fr' : /(?:_fl|_l$)/i.test(seg) ? 'mirror_fl' : seg.toLowerCase();
      return { key: mKey, role: 'mirror' };
    }
  }
  const leafWheel = extractCornerWheelTag(leaf);
  if (leafWheel) return { key: leafWheel, role: 'wheel' };
  const leafRole = guessRoleFromName(leaf);
  if (SINGULAR_CLOSURE_ROLES.has(leafRole)) {
    return { key: leafRole, role: leafRole };
  }
  if (leafRole === 'bumper') {
    const bKey = /(?:rear|_r(?:ear)?\b)/i.test(leaf) ? 'bumper_rear' : 'bumper_front';
    return { key: bKey, role: 'bumper' };
  }
  return null;
}

export const UNIVERSAL_CAD_ACCEPT = '.glb,.gltf';

export const GARAGE_PROCEDURAL_IMPORT_PRESETS = Object.values(ARCHETYPE_SPECS).map((s) => ({
  id: `ground:${s.id}`,
  label: s.shortLabel,
  description: `${s.lengthM}m ${s.label}`,
  archetype: s.id,
}));

export interface UniversalCadImportResult {
  root: THREE.Group;
  fileName: string;
  rawBuffer: ArrayBuffer;
  sizeM: [number, number, number];
  rawTriCount: number;
  format: 'glb' | 'gltf' | 'procedural';
  nativeKhrBundle?: KhrAssetBundle | null;
}

export async function tryLoadNativeKhrVehicleBundle(rawBuffer: ArrayBuffer): Promise<KhrAssetBundle | null> {
  if (rawBuffer.byteLength < 20) return null;
  try {
    const bundle = await loadKhrGlb(new Uint8Array(rawBuffer));
    const hasDynamicChassis = bundle.bodies.some((b) => !b.isKinematic && b.joint === null && b.colliders.length > 0);
    const hasRotors = bundle.wheels.length > 0 || bundle.propellers.length > 0;
    if (hasDynamicChassis && hasRotors) {
      return bundle;
    }
    disposeKhrBundle(bundle);
    return null;
  } catch {
    return null;
  }
}

function measureRootBounds(root: THREE.Group): { sizeM: [number, number, number]; rawTriCount: number } {
  root.updateMatrixWorld(true);
  const sz = new THREE.Vector3();
  new THREE.Box3().setFromObject(root).getSize(sz);
  return {
    sizeM: [Math.max(1e-4, r3(sz.x)), Math.max(1e-4, r3(sz.y)), Math.max(1e-4, r3(sz.z))],
    rawTriCount: countObjectRawTris(root),
  };
}

export function buildProceduralImportStarter(presetId: string): UniversalCadImportResult {
  const key = presetId.includes(':') ? presetId.split(':')[1]! : presetId;
  const archetype: VehicleArchetypeId = key in ARCHETYPE_SPECS ? (key as VehicleArchetypeId) : 'pickup';
  const rig = buildProceduralVehicle({ ...DEFAULT_LOADOUT, archetype });
  return {
    root: rig.root,
    fileName: `${archetype}.procedural`,
    rawBuffer: new ArrayBuffer(0),
    ...measureRootBounds(rig.root),
    format: 'procedural',
  };
}

export async function ingestUniversalGarageFile(
  input: File | { name: string; data: ArrayBuffer }
): Promise<UniversalCadImportResult> {
  const fileName = input.name;
  const lower = fileName.toLowerCase();
  const rawBuffer = input instanceof File ? await input.arrayBuffer() : input.data;
  if (lower.endsWith('.procedural') || rawBuffer.byteLength === 0) {
    return buildProceduralImportStarter(fileName.replace(/\.procedural$/i, ''));
  }
  if (!lower.endsWith('.gltf') && !lower.endsWith('.glb')) {
    throw new Error(`ingestUniversalGarageFile: unsupported file "${fileName}"`);
  }
  const format = lower.endsWith('.gltf') ? 'gltf' : 'glb';
  const loader = createGarageGltfLoader();
  const gltf = format === 'gltf'
    ? await loader.parseAsync(new TextDecoder('utf-8').decode(rawBuffer), '')
    : await loader.parseAsync(rawBuffer, '');
  const nativeKhrBundle = format === 'glb' ? await tryLoadNativeKhrVehicleBundle(rawBuffer) : null;
  return {
    root: gltf.scene,
    fileName,
    rawBuffer,
    ...measureRootBounds(gltf.scene),
    format,
    nativeKhrBundle,
  };
}

export function buildPaintSessionFromObject(
  sourceRoot: THREE.Object3D,
  opts: {
    rotDeg: [number, number, number];
    targetLengthM: number;
    maxTargetTris?: number;
    useOriginalUv?: boolean;
    sourceName?: string;
    fuseUncut?: boolean;
  }
): PaintableMeshSession {
  const clone = sourceRoot.clone(true);
  clone.rotation.set(...(opts.rotDeg.map(THREE.MathUtils.degToRad) as [number, number, number]));
  clone.updateMatrixWorld(true);

  const rawBox = new THREE.Box3().setFromObject(clone);
  const rawSize = new THREE.Vector3(), rawCenter = new THREE.Vector3();
  rawBox.getSize(rawSize); rawBox.getCenter(rawCenter);
  const rawMaxHoriz = Math.max(rawSize.z, rawSize.x, 1e-4);
  const isIdentity = opts.targetLengthM <= 0 && opts.rotDeg.every((d) => d === 0);
  const scaleFactor =
    opts.targetLengthM > 0 && Math.abs(opts.targetLengthM - rawMaxHoriz) >= 0.01
      ? opts.targetLengthM / rawMaxHoriz
      : 1;
  const bakeMatrix = isIdentity
    ? new THREE.Matrix4()
    : new THREE.Matrix4().makeScale(scaleFactor, scaleFactor, scaleFactor).multiply(new THREE.Matrix4().makeTranslation(-rawCenter.x, -rawBox.min.y, -rawCenter.z));

  const capTris = opts.maxTargetTris && opts.maxTargetTris > 0 ? opts.maxTargetTris : 0;
  const includeUvs = opts.useOriginalUv ?? true;
  const { rawTriCount, triCount, positions, normals, smoothNormals, uvs, triPartIds: rawPartIds, triMatIds, materials: sourceMaterials, partStats } =
    extractAndDecimateMeshes(clone, bakeMatrix, capTris, includeUvs);

  const parts = new Map<number, PaintPartEntry>();
  const usedColors: string[] = [];
  let nextPartId = 1;
  let triPartIds: Int32Array;

  if (opts.fuseUncut) {
    parts.set(1, { id: 1, name: 'chassis', role: 'chassis', colorHex: '#3f3f46', visible: true, locked: false, triCount });
    nextPartId = 2;
    triPartIds = new Int32Array(triCount).fill(1);
  } else {
    const partIdRemap = new Map<number, number>();
    const canonicalPartByKey = new Map<string, number>();
    for (const st of partStats) {
      const rawLabel = st.rawName || st.name;
      const canonical = resolveCanonicalImportAssembly(rawLabel);
      if (canonical) {
        const existingId = canonicalPartByKey.get(canonical.key);
        if (existingId !== undefined) {
          partIdRemap.set(st.id, existingId);
          const existingEntry = parts.get(existingId)!;
          existingEntry.triCount += st.triCount;
          continue;
        }
        const presetHex = PAINT_ROLE_OPTIONS.find((r) => r.role === canonical.role)?.colorHex;
        const colorHex = presetHex && !usedColors.includes(presetHex) ? presetHex : pickDistinctPartColor(usedColors, st.id);
        usedColors.push(colorHex);
        parts.set(st.id, {
          id: st.id,
          name: canonical.key,
          role: canonical.role,
          colorHex,
          visible: true,
          locked: false,
          triCount: st.triCount,
        });
        canonicalPartByKey.set(canonical.key, st.id);
        partIdRemap.set(st.id, st.id);
        if (st.id >= nextPartId) nextPartId = st.id + 1;
        continue;
      }
      const leafLabel = rawLabel.split('/').pop() || st.name;
      const role = guessRoleFromName(leafLabel);
      const presetHex = PAINT_ROLE_OPTIONS.find((r) => r.role === role)?.colorHex;
      const colorHex = presetHex && !usedColors.includes(presetHex) ? presetHex : pickDistinctPartColor(usedColors, st.id);
      usedColors.push(colorHex);
      parts.set(st.id, { id: st.id, name: st.name, role, colorHex, visible: true, locked: false, triCount: st.triCount });
      partIdRemap.set(st.id, st.id);
      if (st.id >= nextPartId) nextPartId = st.id + 1;
    }
    triPartIds = new Int32Array(triCount);
    for (let t = 0; t < triCount; t++) {
      const origPid = rawPartIds[t]!;
      triPartIds[t] = partIdRemap.get(origPid) ?? origPid;
    }
    if (!Array.from(parts.values()).some((p) => p.role === 'chassis' && p.triCount > 0)) {
      let largestStatic: PaintPartEntry | null = null;
      for (const p of parts.values()) {
        if (p.role === 'static_part' && (!largestStatic || p.triCount > largestStatic.triCount)) {
          largestStatic = p;
        }
      }
      if (largestStatic && largestStatic.triCount > 0) {
        largestStatic.role = 'chassis';
      }
    }
  }
  const triCentroids = new Float32Array(triCount * 3);
  const triNormals = new Float32Array(triCount * 3);
  for (let t = 0; t < triCount; t++) {
    const b = t * 9;
    triCentroids[t * 3] = (positions[b] + positions[b + 3] + positions[b + 6]) / 3;
    triCentroids[t * 3 + 1] = (positions[b + 1] + positions[b + 4] + positions[b + 7]) / 3;
    triCentroids[t * 3 + 2] = (positions[b + 2] + positions[b + 5] + positions[b + 8]) / 3;
    triNormals[t * 3] = normals[b]; triNormals[t * 3 + 1] = normals[b + 1]; triNormals[t * 3 + 2] = normals[b + 2];
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  if (includeUvs) geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(triCount * 9), 3));
  geometry.computeBoundingBox(); geometry.computeBoundingSphere();

  const bvh = triCount > 0 ? new MeshBVH(geometry, { indirect: true }) : undefined;
  (geometry as THREE.BufferGeometry & { boundsTree?: MeshBVH }).boundsTree = bvh;

  const material = new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.55, metalness: 0.1, flatShading: true,
    side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
  });
  for (const sm of sourceMaterials) {
    sm.polygonOffset = true;
    sm.polygonOffsetFactor = 1;
    sm.polygonOffsetUnits = 1;
  }
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'PaintableVehicleMesh'; mesh.castShadow = true; mesh.receiveShadow = true;
  if (bvh) mesh.raycast = acceleratedRaycast;

  const finalSize = new THREE.Vector3();
  geometry.boundingBox?.getSize(finalSize);
  const session: PaintableMeshSession = {
    sourceName: opts.sourceName || sourceRoot.name || 'Imported_Vehicle',
    mesh, geometry, material, sourceMaterials, displayMode: 'segments',
    bvh, triCount, rawTriCount, triPartIds, triMatIds, triCentroids, triNormals, smoothNormals,
    parts, nextPartId, undoStack: [], redoStack: [],
    boundsSizeM: [r3(finalSize.x), r3(finalSize.y), r3(finalSize.z)],
    dispose: () => {
      (geometry as THREE.BufferGeometry & { boundsTree?: MeshBVH }).boundsTree = undefined;
      geometry.dispose();
      material.dispose();
      for (const m of sourceMaterials) m.dispose();
    },
  };
  const hasNamedWheel = Array.from(parts.values()).some((p) => p.role === 'wheel');
  if (!opts.fuseUncut && !hasNamedWheel && triCount >= 12) {
    const found = autoDetectWheelIslands(session, false);
    if (found > 0) {
      for (const [id, p] of session.parts) {
        if (p.triCount === 0 && p.role === 'static_part') session.parts.delete(id);
      }
    }
  }
  syncPaintColors(session);
  return session;
}

export interface SerializedPaintSession {
  sourceName: string;
  displayMode: PaintDisplayMode;
  boundsSizeM: [number, number, number];
  nextPartId: number;
  rawTriCount?: number;
  tune?: KolmogorovDriveTune;
  parts: PaintPartEntry[];
  triCount: number;
  positionsBase64: string;
  normalsBase64: string;
  smoothNormalsBase64: string;
  uvsBase64: string | null;
  indicesBase64: string | null;
  facePartIdsBase64: string;
  triMatIdsBase64: string;
}

function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
  }
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function base64ToBytes(b64: string): Uint8Array {
  if (typeof b64 !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(b64) || b64.length % 4 !== 0) {
    throw new Error('Invalid base64 payload in paint session');
  }
  if (typeof Buffer !== 'undefined') {
    const buf = Buffer.from(b64, 'base64');
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function typedToBase64(view: ArrayBufferView): string {
  return bytesToBase64(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
}

function base64ToFloat32(b64: string): Float32Array {
  const bytes = base64ToBytes(b64);
  if (bytes.byteLength % 4 !== 0) throw new Error('Corrupt Float32 payload length');
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Float32Array(copy.buffer);
}

function base64ToInt32(b64: string): Int32Array {
  const bytes = base64ToBytes(b64);
  if (bytes.byteLength % 4 !== 0) throw new Error('Corrupt Int32 payload length');
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Int32Array(copy.buffer);
}

function base64ToUint32(b64: string): Uint32Array {
  const bytes = base64ToBytes(b64);
  if (bytes.byteLength % 4 !== 0) throw new Error('Corrupt Uint32 payload length');
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Uint32Array(copy.buffer);
}

export function serializePaintSession(session: PaintableMeshSession): SerializedPaintSession {
  const posAttr = session.geometry.attributes.position.array as Float32Array;
  const nrmAttr = session.geometry.attributes.normal.array as Float32Array;
  const uvAttr = session.geometry.attributes.uv ? (session.geometry.attributes.uv.array as Float32Array) : null;
  const idxAttr = session.geometry.index ? (session.geometry.index.array as ArrayLike<number>) : null;
  const idxTyped = idxAttr ? Uint32Array.from(idxAttr) : null;

  return {
    sourceName: session.sourceName,
    displayMode: session.displayMode,
    boundsSizeM: [...session.boundsSizeM],
    nextPartId: session.nextPartId,
    ...(session.rawTriCount !== undefined ? { rawTriCount: session.rawTriCount } : {}),
    ...(session.tune ? { tune: session.tune } : {}),
    parts: Array.from(session.parts.values()).map((p) => ({ ...p })),
    triCount: session.triCount,
    positionsBase64: typedToBase64(posAttr),
    normalsBase64: typedToBase64(nrmAttr),
    smoothNormalsBase64: typedToBase64(session.smoothNormals),
    uvsBase64: uvAttr ? typedToBase64(uvAttr) : null,
    indicesBase64: idxTyped ? typedToBase64(idxTyped) : null,
    facePartIdsBase64: typedToBase64(session.triPartIds),
    triMatIdsBase64: typedToBase64(session.triMatIds),
  };
}

export function restorePaintSession(serialized: SerializedPaintSession): PaintableMeshSession {
  const positions = base64ToFloat32(serialized.positionsBase64);
  const normals = base64ToFloat32(serialized.normalsBase64);
  const smoothNormals = base64ToFloat32(serialized.smoothNormalsBase64);
  const uvs = serialized.uvsBase64 ? base64ToFloat32(serialized.uvsBase64) : null;
  const indices = serialized.indicesBase64 ? base64ToUint32(serialized.indicesBase64) : null;
  const triPartIds = base64ToInt32(serialized.facePartIdsBase64);
  const triMatIds = base64ToInt32(serialized.triMatIdsBase64);

  if (positions.length === 0 || positions.length % 3 !== 0) {
    throw new Error('Paint session positions must be a non-empty vec3 array');
  }
  if (normals.length !== positions.length || smoothNormals.length !== positions.length) {
    throw new Error('Paint session normals length mismatch');
  }
  for (let i = 0; i < positions.length; i++) {
    if (!Number.isFinite(positions[i]) || !Number.isFinite(normals[i])) {
      throw new Error('Paint session contains non-finite geometry values');
    }
  }
  const triCount = indices ? Math.floor(indices.length / 3) : Math.floor(positions.length / 9);
  if (triCount <= 0 || triPartIds.length !== triCount || triMatIds.length !== triCount) {
    throw new Error('Paint session triangle/part count mismatch');
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  if (uvs && uvs.length === (positions.length / 3) * 2) {
    geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  }
  if (indices) geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(positions.length), 3));
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();

  const bvh = new MeshBVH(geometry, { indirect: true });
  (geometry as THREE.BufferGeometry & { boundsTree?: MeshBVH }).boundsTree = bvh;

  const material = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.55,
    metalness: 0.1,
    flatShading: true,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'PaintableVehicleMesh';
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.raycast = acceleratedRaycast;

  const triCentroids = new Float32Array(triCount * 3);
  const triNormals = new Float32Array(triCount * 3);
  for (let t = 0; t < triCount; t++) {
    const ia = indices ? indices[t * 3]! * 3 : t * 9;
    const ib = indices ? indices[t * 3 + 1]! * 3 : t * 9 + 3;
    const ic = indices ? indices[t * 3 + 2]! * 3 : t * 9 + 6;
    triCentroids[t * 3] = (positions[ia] + positions[ib] + positions[ic]) / 3;
    triCentroids[t * 3 + 1] = (positions[ia + 1] + positions[ib + 1] + positions[ic + 1]) / 3;
    triCentroids[t * 3 + 2] = (positions[ia + 2] + positions[ib + 2] + positions[ic + 2]) / 3;
    triNormals[t * 3] = normals[ia];
    triNormals[t * 3 + 1] = normals[ia + 1];
    triNormals[t * 3 + 2] = normals[ia + 2];
  }

  const parts = new Map<number, PaintPartEntry>();
  for (const p of serialized.parts) {
    parts.set(p.id, { ...p });
  }

  const session: PaintableMeshSession = {
    sourceName: serialized.sourceName || 'Restored_Vehicle',
    mesh,
    geometry,
    material,
    sourceMaterials: [],
    displayMode: serialized.displayMode === 'original' ? 'original' : 'segments',
    bvh,
    triCount,
    rawTriCount: serialized.rawTriCount ?? triCount,
    triPartIds,
    triMatIds,
    triCentroids,
    triNormals,
    smoothNormals,
    parts,
    nextPartId: Math.max(2, serialized.nextPartId || parts.size + 1),
    undoStack: [],
    redoStack: [],
    boundsSizeM: serialized.boundsSizeM,
    ...(serialized.tune ? { tune: serialized.tune } : {}),
    dispose: () => {
      (geometry as THREE.BufferGeometry & { boundsTree?: MeshBVH }).boundsTree = undefined;
      geometry.dispose();
      material.dispose();
    },
  };
  recountPartTris(session);
  syncPaintColors(session);
  return session;
}

const r3 = (n: number) => Math.round(n * 1000) / 1000;
