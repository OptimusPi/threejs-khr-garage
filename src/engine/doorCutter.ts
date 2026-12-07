import * as THREE from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { computeUnitThicknessOffset } from './cadLoft';
import type { VehicleSemanticRole } from './vehicleSpecs';
import {
  ensureSemanticPart,
  pushPaintMeshUndo,
  recountPartTris,
  setPaintDisplayMode,
  syncPaintColors,
  type PaintableMeshSession,
} from './paintSegmenter';

/** Exact dyadic `64 mm` (`2^-4 m`) jamb extrusion thickness (`1/16 = 0.0625 m` vs user-confirmed `64 mm = 0.064 m`). */
export const DOOR_JAMB_DEPTH_M = 0.064;
/** Default outer-skin depth gate (`140 mm` from smooth hull envelope) so seats/steering wheel/dash stay 100% on `Chassis`. */
export const DOOR_OUTER_SKIN_MAX_DEPTH_M = 0.14;
/** Sub-millimeter (`2^-10 m = 0.9765625 mm`) seam interning quantum strictly for cut-ring topology welding. */
export const SEAM_WELD_STEPS_PER_M = 1024;
export const SEAM_WELD_QUANTUM_M = 1 / SEAM_WELD_STEPS_PER_M;

export type SideDoorRole = 'door_fl' | 'door_fr' | 'door_rl' | 'door_rr';

export interface DoorCutPolygonOptions {
  /** Side sign: `+1` for left (`+X`, `door_fl`/`door_rl`), `-1` for right (`-X`, `door_fr`/`door_rr`). */
  readonly sideSign?: 1 | -1;
  /** Maximum depth inboard from the BVH-measured outer skin `x_skin(z, y)` (default `0.12 m`). */
  readonly skinDepthGateM?: number;
  /** Record mesh undo snapshot before mutating `session` (default `true`). */
  readonly recordUndo?: boolean;
}

export interface CutBoundarySegment {
  readonly ax: number;
  readonly ay: number;
  readonly az: number;
  readonly bx: number;
  readonly by: number;
  readonly bz: number;
  readonly polyEdgeIdx: number;
  readonly normal: readonly [number, number, number];
}

export interface DoorCutResult {
  readonly doorPartId: number;
  readonly doorTriCount: number;
  readonly chassisTriCount: number;
  /** Area of source outer-skin candidate triangles before cutting (`m^2`). */
  readonly sourceCandidateAreaM2: number;
  /** Area of resulting door + chassis split triangles from those candidates (`m^2`). */
  readonly partitionedAreaM2: number;
  /** Directed cut boundary segments lying strictly on `\partial P` (never pre-existing mesh holes). */
  readonly cutRing: readonly CutBoundarySegment[];
  /** True when the BVH interior probe found zero seat/floor/cabin geometry inboard of the cut aperture. */
  readonly needsSyntheticCabinAperture: boolean;
}

interface CutVert3 {
  px: number;
  py: number;
  pz: number;
  sx: number;
  sy: number;
  sz: number;
  u: number;
  v: number;
  /** Non-negative polygon edge index if this vertex was born on `\partial P`, else `-1`. */
  polyEdgeA: number;
  polyEdgeB: number;
}

interface HalfPlane2D {
  /** Unit inward normal `(nz, ny)` in `(z, y)` plane: `nz * z + ny * y + d >= 0` is inside. */
  nz: number;
  ny: number;
  d: number;
  /** Index of the original concave polygon boundary edge (`0..N-1`), or `-1` for internal earcut diagonal. */
  polyEdgeIdx: number;
}

function cleanPolygon2D(rawPoly: readonly [number, number][]): [number, number][] {
  const cleaned: [number, number][] = [];
  for (const pt of rawPoly) {
    const prev = cleaned[cleaned.length - 1];
    if (!prev || Math.hypot(pt[0] - prev[0], pt[1] - prev[1]) > 1e-5) {
      cleaned.push([pt[0], pt[1]]);
    }
  }
  if (cleaned.length >= 2) {
    const first = cleaned[0]!;
    const last = cleaned[cleaned.length - 1]!;
    if (Math.hypot(first[0] - last[0], first[1] - last[1]) <= 1e-5) {
      cleaned.pop();
    }
  }
  if (cleaned.length < 3) return [];

  let area2 = 0;
  for (let i = 0; i < cleaned.length; i++) {
    const a = cleaned[i]!;
    const b = cleaned[(i + 1) % cleaned.length]!;
    area2 += a[0] * b[1] - b[0] * a[1];
  }
  if (Math.abs(area2) < 1e-8) return [];
  if (area2 < 0) cleaned.reverse(); // Enforce CCW in `(z, y)`
  return cleaned;
}

function lerpCutVert3(a: CutVert3, b: CutVert3, t: number, polyEdgeIdx: number): CutVert3 {
  const tc = Math.max(0, Math.min(1, t));
  const sx = a.sx + (b.sx - a.sx) * tc;
  const sy = a.sy + (b.sy - a.sy) * tc;
  const sz = a.sz + (b.sz - a.sz) * tc;
  const sLen = Math.hypot(sx, sy, sz) || 1;
  // Inherit shared boundary edge tags if interpolating along an existing boundary edge
  const sharedA =
    polyEdgeIdx >= 0
      ? polyEdgeIdx
      : a.polyEdgeA >= 0 && (a.polyEdgeA === b.polyEdgeA || a.polyEdgeA === b.polyEdgeB)
        ? a.polyEdgeA
        : a.polyEdgeB >= 0 && (a.polyEdgeB === b.polyEdgeA || a.polyEdgeB === b.polyEdgeB)
          ? a.polyEdgeB
          : -1;
  const otherEdge =
    polyEdgeIdx >= 0 && a.polyEdgeA >= 0 && a.polyEdgeA !== polyEdgeIdx && (a.polyEdgeA === b.polyEdgeA || a.polyEdgeA === b.polyEdgeB)
      ? a.polyEdgeA
      : -1;
  return {
    px: a.px + (b.px - a.px) * tc,
    py: a.py + (b.py - a.py) * tc,
    pz: a.pz + (b.pz - a.pz) * tc,
    sx: sx / sLen,
    sy: sy / sLen,
    sz: sz / sLen,
    u: a.u + (b.u - a.u) * tc,
    v: a.v + (b.v - a.v) * tc,
    polyEdgeA: sharedA,
    polyEdgeB: otherEdge,
  };
}

function splitConvexByHalfPlaneZY(
  verts: readonly CutVert3[],
  hp: HalfPlane2D,
): { inside: CutVert3[]; outside: CutVert3[] } {
  const n = verts.length;
  if (n < 3) return { inside: [], outside: [] };
  const eps = 1e-7;
  const dists = new Float64Array(n);
  let allIn = true;
  let allOut = true;

  for (let i = 0; i < n; i++) {
    const v = verts[i]!;
    const d = hp.nz * v.pz + hp.ny * v.py + hp.d;
    dists[i] = d;
    if (d < -eps) allIn = false;
    if (d > eps) allOut = false;
  }

  if (allIn) {
    if (hp.polyEdgeIdx >= 0) {
      for (let i = 0; i < n; i++) {
        if (Math.abs(dists[i]!) <= eps) {
          const v = verts[i]!;
          if (v.polyEdgeA < 0) v.polyEdgeA = hp.polyEdgeIdx;
          else if (v.polyEdgeA !== hp.polyEdgeIdx && v.polyEdgeB < 0) v.polyEdgeB = hp.polyEdgeIdx;
        }
      }
    }
    return { inside: [...verts], outside: [] };
  }
  if (allOut) return { inside: [], outside: [...verts] };

  const inside: CutVert3[] = [];
  const outside: CutVert3[] = [];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const vi = verts[i]!;
    const vj = verts[j]!;
    const di = dists[i]!;
    const dj = dists[j]!;

    const viOn = Math.abs(di) <= eps;
    const viTagged: CutVert3 =
      viOn && hp.polyEdgeIdx >= 0 && vi.polyEdgeA !== hp.polyEdgeIdx && vi.polyEdgeB !== hp.polyEdgeIdx
        ? {
            ...vi,
            polyEdgeA: vi.polyEdgeA < 0 ? hp.polyEdgeIdx : vi.polyEdgeA,
            polyEdgeB: vi.polyEdgeA >= 0 && vi.polyEdgeB < 0 ? hp.polyEdgeIdx : vi.polyEdgeB,
          }
        : vi;

    if (di >= -eps) inside.push(viTagged);
    if (di <= eps) outside.push(viTagged);

    if ((di > eps && dj < -eps) || (di < -eps && dj > eps)) {
      const t = di / (di - dj);
      const mid = lerpCutVert3(vi, vj, t, hp.polyEdgeIdx);
      inside.push(mid);
      outside.push(mid);
    }
  }
  return {
    inside: inside.length >= 3 ? inside : [],
    outside: outside.length >= 3 ? outside : [],
  };
}

function pointInPoly2D(z: number, y: number, poly: readonly [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const zi = poly[i]![0], yi = poly[i]![1];
    const zj = poly[j]![0], yj = poly[j]![1];
    if ((yi > y) !== (yj > y) && z < ((zj - zi) * (y - yi)) / (yj - yi + 1e-18) + zi) {
      inside = !inside;
    }
  }
  return inside;
}

function segsIntersect2D(
  az: number, ay: number, bz: number, by: number,
  cz: number, cy: number, dz: number, dy: number,
): boolean {
  const cross = (pz: number, py: number, qz: number, qy: number, rz: number, ry: number) =>
    (qz - pz) * (ry - py) - (qy - py) * (rz - pz);
  const d1 = cross(cz, cy, dz, dy, az, ay);
  const d2 = cross(cz, cy, dz, dy, bz, by);
  const d3 = cross(az, ay, bz, by, cz, cy);
  const d4 = cross(az, ay, bz, by, dz, dy);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

function pointInTri2D(
  pz: number, py: number,
  az: number, ay: number, bz: number, by: number, cz: number, cy: number,
): boolean {
  const s1 = (bz - az) * (py - ay) - (by - ay) * (pz - az);
  const s2 = (cz - bz) * (py - by) - (cy - by) * (pz - bz);
  const s3 = (az - cz) * (py - cy) - (ay - cy) * (pz - cz);
  return !((s1 < 0 || s2 < 0 || s3 < 0) && (s1 > 0 || s2 > 0 || s3 > 0));
}

function triArea3D(a: CutVert3, b: CutVert3, c: CutVert3): number {
  const e1x = b.px - a.px, e1y = b.py - a.py, e1z = b.pz - a.pz;
  const e2x = c.px - a.px, e2y = c.py - a.py, e2z = c.pz - a.pz;
  const cx = e1y * e2z - e1z * e2y;
  const cy = e1z * e2x - e1x * e2z;
  const cz = e1x * e2y - e1y * e2x;
  return 0.5 * Math.hypot(cx, cy, cz);
}

function sharedPolyEdge(a: CutVert3, b: CutVert3): number {
  if (a.polyEdgeA >= 0 && (a.polyEdgeA === b.polyEdgeA || a.polyEdgeA === b.polyEdgeB)) return a.polyEdgeA;
  if (a.polyEdgeB >= 0 && (a.polyEdgeB === b.polyEdgeA || a.polyEdgeB === b.polyEdgeB)) return a.polyEdgeB;
  return -1;
}

/**
 * Interns seam vertices born on `\partial P` at `h_seam = 2^-10 m` (`0.9765625 mm`) so `doorPieces`
 * and `chassisPieces` share bit-identical coordinates along the cut seam without perturbing untouched
 * curved `.glb` vertices off their source triangle planes.
 */
class SeamVertexWelder {
  private readonly map = new Map<string, [number, number, number]>();

  weldIfOnBoundary(v: CutVert3): void {
    if (v.polyEdgeA < 0 && v.polyEdgeB < 0) return;
    const qx = Math.round(v.px * SEAM_WELD_STEPS_PER_M);
    const qy = Math.round(v.py * SEAM_WELD_STEPS_PER_M);
    const qz = Math.round(v.pz * SEAM_WELD_STEPS_PER_M);
    const key = `${qx},${qy},${qz}`;
    const hit = this.map.get(key);
    if (hit) {
      v.px = hit[0];
      v.py = hit[1];
      v.pz = hit[2];
    } else {
      this.map.set(key, [v.px, v.py, v.pz]);
    }
  }
}

/**
 * Measures all inward ray hits at `(z, y)` along `(-s, 0, 0)` sorted descending by signed lateral coordinate `s * x`,
 * skipping `role === 'mirror'` triangles for the reference door-hull skin calculation so protruding side mirrors
 * never shadow out the door panel behind them.
 */
function collectSkinRayHitsAtZY(
  bvh: MeshBVH,
  session: PaintableMeshSession | null,
  sideSign: 1 | -1,
  xOrigin: number,
  y: number,
  z: number,
  rayScratch: THREE.Ray,
  hitScratch: THREE.Vector3,
): number[] {
  rayScratch.origin.set(sideSign * xOrigin, y, z);
  rayScratch.direction.set(-sideSign, 0, 0);
  const signedXs: number[] = [];

  bvh.shapecast({
    intersectsBounds: (box) => rayScratch.intersectsBox(box),
    intersectsTriangle: (tri, triIndex) => {
      if (session) {
        const p = session.parts.get(session.triPartIds[triIndex]!);
        if (p && (!p.visible || p.role === 'mirror' || p.role === 'wheel')) return false;
      }
      if (rayScratch.intersectTriangle(tri.a, tri.b, tri.c, false, hitScratch)) {
        const sx = xOrigin - rayScratch.origin.distanceTo(hitScratch);
        let dup = false;
        for (let i = 0; i < signedXs.length; i++) {
          if (Math.abs(signedXs[i]! - sx) < 0.008) {
            dup = true;
            break;
          }
        }
        if (!dup) signedXs.push(sx);
      }
      return false;
    },
  });

  signedXs.sort((a, b) => b - a);
  return signedXs;
}

/**
 * Resolves the smooth door-body hull reference `x_hull` at `(z, y)` against the vertical column baseline `colHullSignedX`:
 * if the outermost hit protrudes `> 0.075 m` past `colHullSignedX` (e.g., an untagged side-mirror housing),
 * steps inward to the actual door skin hit underneath it so zero mirror-shaped holes are punched in `door_fl`
 * while the protruding mirror itself (`s * x >= x_hull`) still passes `maxTriSignedX >= x_hull - skinDepthGateM`!
 */
function probeOuterSkinAtZY(
  bvh: MeshBVH,
  session: PaintableMeshSession | null,
  sideSign: 1 | -1,
  xOrigin: number,
  y: number,
  z: number,
  colHullSignedX: number | null,
  rayScratch: THREE.Ray,
  hitScratch: THREE.Vector3,
): { outerSignedX: number | null; hasInteriorBehind: boolean } {
  const hits = collectSkinRayHitsAtZY(bvh, session, sideSign, xOrigin, y, z, rayScratch, hitScratch);
  if (hits.length === 0) {
    return { outerSignedX: null, hasInteriorBehind: false };
  }
  let hullSkinX = hits[0]!;
  if (colHullSignedX !== null && hullSkinX > colHullSignedX + 0.075) {
    // Outermost hit is a localized outboard mirror/handle spike; step to the door skin directly behind it if present
    const nextHit = hits.find((hx) => hx <= colHullSignedX + 0.075 && hx >= colHullSignedX - 0.16);
    hullSkinX = nextHit ?? colHullSignedX;
  }
  const hasInteriorBehind = hits.some((hx) => hx < hullSkinX - 0.15 && hx > -0.35);
  return { outerSignedX: hullSkinX, hasInteriorBehind };
}

function buildColumnHullEnvelope(
  bvh: MeshBVH,
  session: PaintableMeshSession,
  sideSign: 1 | -1,
  xOrigin: number,
  polyMinZ: number,
  polyMaxZ: number,
  polyMinY: number,
  polyMaxY: number,
  rayScratch: THREE.Ray,
  hitScratch: THREE.Vector3,
): (z: number) => number | null {
  const cols = 12;
  const colMedians: (number | null)[] = new Array(cols).fill(null);
  const spanZ = Math.max(0.05, polyMaxZ - polyMinZ);
  const spanY = Math.max(0.05, polyMaxY - polyMinY);

  for (let ci = 0; ci < cols; ci++) {
    const z = polyMinZ + ((ci + 0.5) / cols) * spanZ;
    const samples: number[] = [];
    // Sample lower & mid door body (`15%..65%` of door height) where sheet metal is continuous and free of beltline mirrors
    for (let yi = 0; yi < 5; yi++) {
      const y = polyMinY + (0.15 + (yi / 4) * 0.50) * spanY;
      const hits = collectSkinRayHitsAtZY(bvh, session, sideSign, xOrigin, y, z, rayScratch, hitScratch);
      if (hits.length > 0 && hits[0]! > 0.05) {
        samples.push(hits[0]!);
      }
    }
    if (samples.length > 0) {
      samples.sort((a, b) => a - b);
      // Lower-median (`floor((n-1)*0.45)`) rejects isolated mirror/flare spikes even if a mirror dips below 65% height
      colMedians[ci] = samples[Math.floor((samples.length - 1) * 0.45)]!;
    }
  }

  let globalFallback: number | null = null;
  const valid = colMedians.filter((v): v is number => v !== null).sort((a, b) => a - b);
  if (valid.length > 0) {
    globalFallback = valid[Math.floor(valid.length * 0.5)]!;
  }

  return (z: number): number | null => {
    const idx = Math.max(0, Math.min(cols - 1, Math.floor(((z - polyMinZ) / spanZ) * cols)));
    return colMedians[idx] ?? globalFallback;
  };
}

/** Probes whether a static chassis BVH contains real cabin interior geometry behind a cut door aperture. */
export function hasInteriorGeometryBehindAperture(
  chassisStaticBvh: MeshBVH | null,
  segments: readonly CutBoundarySegment[],
  sideSign: 1 | -1,
): boolean {
  if (!chassisStaticBvh || segments.length === 0) return false;
  let minZ = Infinity, maxZ = -Infinity, minY = Infinity, maxY = -Infinity, maxSignedX = -Infinity;
  for (const seg of segments) {
    minZ = Math.min(minZ, seg.az, seg.bz);
    maxZ = Math.max(maxZ, seg.az, seg.bz);
    minY = Math.min(minY, seg.ay, seg.by);
    maxY = Math.max(maxY, seg.ay, seg.by);
    maxSignedX = Math.max(maxSignedX, sideSign * seg.ax, sideSign * seg.bx);
  }
  const ray = new THREE.Ray();
  const hit = new THREE.Vector3();
  const startSignedX = maxSignedX - DOOR_OUTER_SKIN_MAX_DEPTH_M;
  if (startSignedX <= 0.02) return false;

  let hits = 0;
  for (let gz = 1; gz <= 3; gz++) {
    for (let gy = 1; gy <= 3; gy++) {
      const sz = minZ + ((maxZ - minZ) * gz) / 4;
      const sy = minY + ((maxY - minY) * gy) / 4;
      ray.origin.set(sideSign * startSignedX, sy, sz);
      ray.direction.set(-sideSign, 0, 0);
      const maxProbeDist = startSignedX + 0.25; // Stops before reaching opposite-side outer door skin!
      let found = false;
      chassisStaticBvh.shapecast({
        intersectsBounds: (box) => ray.intersectsBox(box),
        intersectsTriangle: (tri) => {
          if (ray.intersectTriangle(tri.a, tri.b, tri.c, false, hit)) {
            const d = ray.origin.distanceTo(hit);
            if (d > 0.01 && d < maxProbeDist) {
              found = true;
              return true;
            }
          }
          return false;
        },
      });
      if (found) hits++;
    }
  }
  return hits > 0;
}

/**
 * Slices a concave 2.5D `(z, y)` Sharpie door profile `polyZY` out of `session`:
 * 1. Decomposes concave `polyZY` via earcut (`THREE.ShapeUtils.triangulateShape`) into exact convex triangles `Q_m`.
 * 2. Gates candidate triangles via `MeshBVH` outer-skin visibility (`s * x >= s * x_skin(z, y) - d_door`)
 *    so driver seats, steering wheels, and dashboards are never amputated onto the door.
 * 3. Lifts every cut point strictly onto its source triangle plane via exact barycentric interpolation
 *    and welds shared `\partial P` seam vertices at `2^-10 m` (`0.976 mm`) for zero-T-junction area conservation.
 */
export function cutConcaveDoorProfileZY(
  session: PaintableMeshSession,
  polyZY: readonly [number, number][],
  role: SideDoorRole,
  options: DoorCutPolygonOptions = {},
): DoorCutResult {
  const sideSign: 1 | -1 = options.sideSign ?? (role === 'door_fl' || role === 'door_rl' ? 1 : -1);
  const skinDepthGateM = Math.max(0.03, options.skinDepthGateM ?? DOOR_OUTER_SKIN_MAX_DEPTH_M);
  const cleaned = cleanPolygon2D(polyZY);
  const doorPartId = ensureSemanticPart(session, role, role);

  if (cleaned.length < 3 || session.triCount === 0) {
    return {
      doorPartId,
      doorTriCount: 0,
      chassisTriCount: session.triCount,
      sourceCandidateAreaM2: 0,
      partitionedAreaM2: 0,
      cutRing: [],
      needsSyntheticCabinAperture: false,
    };
  }

  let polyMinZ = Infinity, polyMaxZ = -Infinity, polyMinY = Infinity, polyMaxY = -Infinity;
  for (const [z, y] of cleaned) {
    if (z < polyMinZ) polyMinZ = z;
    if (z > polyMaxZ) polyMaxZ = z;
    if (y < polyMinY) polyMinY = y;
    if (y > polyMaxY) polyMaxY = y;
  }

  // Earcut decomposition P = \bigsqcup_m Q_m
  const contourVec2 = cleaned.map(([z, y]) => new THREE.Vector2(z, y));
  const earTris = cleaned.length === 3 ? [[0, 1, 2]] : THREE.ShapeUtils.triangulateShape(contourVec2, []);
  if (earTris.length === 0) {
    return {
      doorPartId,
      doorTriCount: 0,
      chassisTriCount: session.triCount,
      sourceCandidateAreaM2: 0,
      partitionedAreaM2: 0,
      cutRing: [],
      needsSyntheticCabinAperture: false,
    };
  }

  const boundaryEdgeLookup = new Map<string, number>();
  for (let i = 0; i < cleaned.length; i++) {
    const j = (i + 1) % cleaned.length;
    boundaryEdgeLookup.set(`${i},${j}`, i);
    boundaryEdgeLookup.set(`${j},${i}`, i);
  }

  const convexPieces: [HalfPlane2D, HalfPlane2D, HalfPlane2D][] = [];
  for (const [i0, i1, i2] of earTris) {
    const idxs = [i0!, i1!, i2!];
    // Ensure CCW order in `(z, y)`
    const p0 = cleaned[idxs[0]!]!, p1 = cleaned[idxs[1]!]!, p2 = cleaned[idxs[2]!]!;
    const area2 = (p1[0] - p0[0]) * (p2[1] - p0[1]) - (p2[0] - p0[0]) * (p1[1] - p0[1]);
    if (Math.abs(area2) < 1e-10) continue;
    if (area2 < 0) {
      const tmp = idxs[1]!;
      idxs[1] = idxs[2]!;
      idxs[2] = tmp;
    }

    const planes: HalfPlane2D[] = [];
    for (let e = 0; e < 3; e++) {
      const ia = idxs[e]!;
      const ib = idxs[(e + 1) % 3]!;
      const ic = idxs[(e + 2) % 3]!;
      const a = cleaned[ia]!;
      const b = cleaned[ib]!;
      const c = cleaned[ic]!;
      const dz = b[0] - a[0];
      const dy = b[1] - a[1];
      const len = Math.hypot(dz, dy);
      if (len < 1e-9) break;
      // Inward normal for CCW `(z, y)` edge `a -> b` is `(-dy, dz) / len`
      let nz = -dy / len;
      let ny = dz / len;
      let d = -(nz * a[0] + ny * a[1]);
      if (nz * c[0] + ny * c[1] + d < 0) {
        nz = -nz;
        ny = -ny;
        d = -d;
      }
      const polyEdgeIdx = boundaryEdgeLookup.get(`${ia},${ib}`) ?? -1;
      planes.push({ nz, ny, d, polyEdgeIdx });
    }
    if (planes.length === 3) {
      convexPieces.push([planes[0]!, planes[1]!, planes[2]!]);
    }
  }

  if (!session.bvh && session.triCount > 0) {
    session.bvh = new MeshBVH(session.geometry, { indirect: true });
  }
  const bvh = session.bvh!;
  session.geometry.computeBoundingBox();
  const bbox = session.geometry.boundingBox ?? new THREE.Box3(new THREE.Vector3(-1, 0, -2), new THREE.Vector3(1, 1.5, 2));
  const xRayOrigin = Math.max(Math.abs(bbox.min.x), Math.abs(bbox.max.x)) + 0.6;
  const rayScratch = new THREE.Ray();
  const hitScratch = new THREE.Vector3();

  const colHullAtZ = buildColumnHullEnvelope(
    bvh,
    session,
    sideSign,
    xRayOrigin,
    polyMinZ,
    polyMaxZ,
    polyMinY,
    polyMaxY,
    rayScratch,
    hitScratch,
  );

  // Sample 3x3 interior grid inside `polyZY` to detect whether the .glb already has interior geometry
  let interiorHits = 0;
  let interiorProbes = 0;
  for (let gz = 1; gz <= 3; gz++) {
    for (let gy = 1; gy <= 3; gy++) {
      const sz = polyMinZ + ((polyMaxZ - polyMinZ) * gz) / 4;
      const sy = polyMinY + ((polyMaxY - polyMinY) * gy) / 4;
      if (!pointInPoly2D(sz, sy, cleaned)) continue;
      interiorProbes++;
      const probe = probeOuterSkinAtZY(bvh, session, sideSign, xRayOrigin, sy, sz, colHullAtZ(sz), rayScratch, hitScratch);
      if (probe.hasInteriorBehind) interiorHits++;
    }
  }
  const needsSyntheticCabinAperture = interiorProbes > 0 && interiorHits === 0;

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
  const cutRing: CutBoundarySegment[] = [];
  const welder = new SeamVertexWelder();

  let sourceCandidateAreaM2 = 0;
  let partitionedAreaM2 = 0;
  let doorTriCount = 0;
  let pushedUndo = false;

  const emitOriginalTri = (t: number, partId: number) => {
    const b9 = t * 9, b3 = t * 3;
    const nx = oldTriNormals[b3]!, ny = oldTriNormals[b3 + 1]!, nz = oldTriNormals[b3 + 2]!;
    for (let k = 0; k < 9; k++) outPos.push(oldPos[b9 + k]!);
    outNrm.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
    for (let k = 0; k < 9; k++) outSmooth.push(oldSmooth[b9 + k]!);
    if (outUv && oldUv) {
      const u6 = t * 6;
      for (let k = 0; k < 6; k++) outUv.push(oldUv[u6 + k]!);
    }
    outIds.push(partId);
    outMatIds.push(oldMatIds[t]!);
    outCentroids.push(oldCentroids[b3]!, oldCentroids[b3 + 1]!, oldCentroids[b3 + 2]!);
    outTriNormals.push(nx, ny, nz);
    if (partId === doorPartId) doorTriCount++;
  };

  const e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), fn = new THREE.Vector3();
  const emitPolyFan = (
    poly: CutVert3[],
    partId: number,
    matId: number,
    fallbackNx: number,
    fallbackNy: number,
    fallbackNz: number,
    collectCutRing: boolean,
  ): number => {
    for (const v of poly) welder.weldIfOnBoundary(v);

    if (collectCutRing) {
      for (let i = 0; i < poly.length; i++) {
        const va = poly[i]!;
        const vb = poly[(i + 1) % poly.length]!;
        const edgeIdx = sharedPolyEdge(va, vb);
        if (edgeIdx >= 0 && Math.hypot(vb.px - va.px, vb.py - va.py, vb.pz - va.pz) > 1e-6) {
          cutRing.push({
            ax: va.px,
            ay: va.py,
            az: va.pz,
            bx: vb.px,
            by: vb.py,
            bz: vb.pz,
            polyEdgeIdx: edgeIdx,
            normal: [fallbackNx, fallbackNy, fallbackNz],
          });
        }
      }
    }

    let areaSum = 0;
    const a = poly[0]!;
    for (let i = 1; i + 1 < poly.length; i++) {
      const b = poly[i]!;
      const c = poly[i + 1]!;
      e1.set(b.px - a.px, b.py - a.py, b.pz - a.pz);
      e2.set(c.px - a.px, c.py - a.py, c.pz - a.pz);
      fn.crossVectors(e1, e2);
      const area2Sq = fn.lengthSq();
      if (area2Sq < 1e-14) continue;
      const area2 = Math.sqrt(area2Sq);
      areaSum += 0.5 * area2;
      fn.divideScalar(area2);
      if (fn.x * fallbackNx + fn.y * fallbackNy + fn.z * fallbackNz < 0) {
        fn.set(fallbackNx, fallbackNy, fallbackNz);
      }

      outPos.push(a.px, a.py, a.pz, b.px, b.py, b.pz, c.px, c.py, c.pz);
      outNrm.push(fn.x, fn.y, fn.z, fn.x, fn.y, fn.z, fn.x, fn.y, fn.z);
      outSmooth.push(a.sx, a.sy, a.sz, b.sx, b.sy, b.sz, c.sx, c.sy, c.sz);
      if (outUv) outUv.push(a.u, a.v, b.u, b.v, c.u, c.v);
      outIds.push(partId);
      outMatIds.push(matId);
      outCentroids.push((a.px + b.px + c.px) / 3, (a.py + b.py + c.py) / 3, (a.pz + b.pz + c.pz) / 3);
      outTriNormals.push(fn.x, fn.y, fn.z);
      if (partId === doorPartId) doorTriCount++;
    }
    return areaSum;
  };

  for (let t = 0; t < oldCount; t++) {
    const oldId = oldIds[t]!;
    const curPart = session.parts.get(oldId);
    if (
      oldId === doorPartId ||
      (curPart && (!curPart.visible || curPart.locked || curPart.role === 'wheel' || curPart.role === 'seat' || curPart.role === 'steering_wheel'))
    ) {
      emitOriginalTri(t, oldId);
      continue;
    }

    const b9 = t * 9, b3 = t * 3;
    const x0 = oldPos[b9]!, y0 = oldPos[b9 + 1]!, z0 = oldPos[b9 + 2]!;
    const x1 = oldPos[b9 + 3]!, y1 = oldPos[b9 + 4]!, z1 = oldPos[b9 + 5]!;
    const x2 = oldPos[b9 + 6]!, y2 = oldPos[b9 + 7]!, z2 = oldPos[b9 + 8]!;

    const tMinZ = Math.min(z0, z1, z2), tMaxZ = Math.max(z0, z1, z2);
    const tMinY = Math.min(y0, y1, y2), tMaxY = Math.max(y0, y1, y2);
    if (tMaxZ < polyMinZ - 1e-6 || tMinZ > polyMaxZ + 1e-6 || tMaxY < polyMinY - 1e-6 || tMinY > polyMaxY + 1e-6) {
      emitOriginalTri(t, oldId);
      continue;
    }

    // Side & normal check: must lie on the requested side of the vehicle and not face strongly inboard
    const cx = oldCentroids[b3]!, cy = oldCentroids[b3 + 1]!, cz = oldCentroids[b3 + 2]!;
    const nx = oldTriNormals[b3]!, ny = oldTriNormals[b3 + 1]!, nz = oldTriNormals[b3 + 2]!;
    if (sideSign * cx < 0.02 || sideSign * nx < -0.25) {
      emitOriginalTri(t, oldId);
      continue;
    }

    // BVH Outer-Skin Envelope Gate: measure smooth `x_hull(cz, cy)` so protruding mirrors don't punch holes in `door_fl`,
    // while requiring ALL 3 triangle vertices (`minTriSignedX`) to lie within `skinDepthGateM` of the outer hull skin so
    // horizontal roof/floor/bulkhead slabs spanning toward the vehicle centerline (`x -> 0`) and interior seats stay on `Chassis`.
    const sampleZ = Math.max(polyMinZ, Math.min(polyMaxZ, cz));
    const sampleY = Math.max(polyMinY, Math.min(polyMaxY, cy));
    const probe = probeOuterSkinAtZY(bvh, session, sideSign, xRayOrigin, sampleY, sampleZ, colHullAtZ(sampleZ), rayScratch, hitScratch);
    const minTriSignedX = Math.min(sideSign * x0, sideSign * x1, sideSign * x2);
    if (probe.outerSignedX === null || minTriSignedX < probe.outerSignedX - skinDepthGateM) {
      emitOriginalTri(t, oldId);
      continue;
    }

    const u6 = t * 6;
    const triVerts: [CutVert3, CutVert3, CutVert3] = [
      {
        px: x0, py: y0, pz: z0,
        sx: oldSmooth[b9]!, sy: oldSmooth[b9 + 1]!, sz: oldSmooth[b9 + 2]!,
        u: oldUv ? oldUv[u6]! : 0, v: oldUv ? oldUv[u6 + 1]! : 0,
        polyEdgeA: -1, polyEdgeB: -1,
      },
      {
        px: x1, py: y1, pz: z1,
        sx: oldSmooth[b9 + 3]!, sy: oldSmooth[b9 + 4]!, sz: oldSmooth[b9 + 5]!,
        u: oldUv ? oldUv[u6 + 2]! : 0, v: oldUv ? oldUv[u6 + 3]! : 0,
        polyEdgeA: -1, polyEdgeB: -1,
      },
      {
        px: x2, py: y2, pz: z2,
        sx: oldSmooth[b9 + 6]!, sy: oldSmooth[b9 + 7]!, sz: oldSmooth[b9 + 8]!,
        u: oldUv ? oldUv[u6 + 4]! : 0, v: oldUv ? oldUv[u6 + 5]! : 0,
        polyEdgeA: -1, polyEdgeB: -1,
      },
    ];
    const origArea = triArea3D(triVerts[0], triVerts[1], triVerts[2]);

    let crossesBoundary = false;
    for (let i = 0; i < cleaned.length && !crossesBoundary; i++) {
      const p0 = cleaned[i]!;
      const p1 = cleaned[(i + 1) % cleaned.length]!;
      if (
        segsIntersect2D(z0, y0, z1, y1, p0[0], p0[1], p1[0], p1[1]) ||
        segsIntersect2D(z1, y1, z2, y2, p0[0], p0[1], p1[0], p1[1]) ||
        segsIntersect2D(z2, y2, z0, y0, p0[0], p0[1], p1[0], p1[1]) ||
        pointInTri2D(p0[0], p0[1], z0, y0, z1, y1, z2, y2)
      ) {
        crossesBoundary = true;
      }
    }

    if (!crossesBoundary) {
      if (pointInPoly2D(cz, cy, cleaned)) {
        if (options.recordUndo !== false && !pushedUndo) {
          pushPaintMeshUndo(session);
          pushedUndo = true;
        }
        sourceCandidateAreaM2 += origArea;
        partitionedAreaM2 += origArea;
        // Tag any vertex lying directly on `\partial P` so exact-edge cuts still emit jamb segments
        for (let i = 0; i < cleaned.length; i++) {
          const a = cleaned[i]!, b = cleaned[(i + 1) % cleaned.length]!;
          const dz = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dz, dy);
          if (len < 1e-8) continue;
          const pnz = -dy / len, pny = dz / len, pd = -(pnz * a[0] + pny * a[1]);
          for (const tv of triVerts) {
            const dist = Math.abs(pnz * tv.pz + pny * tv.py + pd);
            const proj = ((tv.pz - a[0]) * dz + (tv.py - a[1]) * dy) / (len * len);
            if (dist <= 1e-5 && proj >= -1e-5 && proj <= 1 + 1e-5) {
              if (tv.polyEdgeA < 0) tv.polyEdgeA = i;
              else if (tv.polyEdgeA !== i && tv.polyEdgeB < 0) tv.polyEdgeB = i;
            }
          }
        }
        emitPolyFan(triVerts, doorPartId, oldMatIds[t]!, nx, ny, nz, true);
      } else {
        emitOriginalTri(t, oldId);
      }
      continue;
    }

    // Exact partition across convex earcut pieces Q_m: `doorPolys = \bigsqcup_m (T \cap Q_m)` and `rem = T \setminus P`
    let rem: CutVert3[][] = [triVerts];
    const doorPolys: CutVert3[][] = [];
    for (const [hp0, hp1, hp2] of convexPieces) {
      const nextRem: CutVert3[][] = [];
      for (const poly of rem) {
        const s0 = splitConvexByHalfPlaneZY(poly, hp0);
        if (s0.outside.length >= 3) nextRem.push(s0.outside);
        if (s0.inside.length < 3) continue;
        const s1 = splitConvexByHalfPlaneZY(s0.inside, hp1);
        if (s1.outside.length >= 3) nextRem.push(s1.outside);
        if (s1.inside.length < 3) continue;
        const s2 = splitConvexByHalfPlaneZY(s1.inside, hp2);
        if (s2.outside.length >= 3) nextRem.push(s2.outside);
        if (s2.inside.length >= 3) doorPolys.push(s2.inside);
      }
      rem = nextRem;
    }

    if (doorPolys.length === 0) {
      emitOriginalTri(t, oldId);
      continue;
    }

    if (options.recordUndo !== false && !pushedUndo) {
      pushPaintMeshUndo(session);
      pushedUndo = true;
    }
    sourceCandidateAreaM2 += origArea;
    const matId = oldMatIds[t]!;
    for (const dp of doorPolys) {
      partitionedAreaM2 += emitPolyFan(dp, doorPartId, matId, nx, ny, nz, true);
    }
    for (const cp of rem) {
      partitionedAreaM2 += emitPolyFan(cp, oldId, matId, nx, ny, nz, false);
    }
  }

  if (doorTriCount > 0) {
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
  }

  return {
    doorPartId,
    doorTriCount,
    chassisTriCount: session.triCount - doorTriCount,
    sourceCandidateAreaM2,
    partitionedAreaM2,
    cutRing,
    needsSyntheticCabinAperture,
  };
}

export interface JambExtrusionResult {
  readonly doorJambGeometry: THREE.BufferGeometry;
  readonly chassisJambGeometry: THREE.BufferGeometry;
  /** World/root-frame striker latch socket position `[x, y, z]` at the rear vertical latch edge. */
  readonly latchSocketPos: [number, number, number];
}

/**
 * Extrudes a mitered `64 mm` (`2^-4 m`) inward jamb strip along the cut boundary ring `\Gamma`
 * using `computeUnitThicknessOffset` at ring corners:
 * - `doorJambGeometry`: outward-facing jamb flange + rear striker plate on the cut door
 * - `chassisJambGeometry`: opposite-winding weatherstrip jamb + optional recessed dark cabin aperture cap
 *   when `needsSyntheticCabinAperture` is true (sealed exterior-only `.glb`).
 */
export function buildDoorCutJambGeometries(
  segments: readonly CutBoundarySegment[],
  sideSign: 1 | -1,
  jambDepthM = DOOR_JAMB_DEPTH_M,
  buildSyntheticApertureCap = false,
): JambExtrusionResult | null {
  if (segments.length === 0) return null;

  // Weld ring vertices at 0.5 mm to accumulate adjacent face + cut-plane normals for exact corner miters
  const quant = (v: number) => Math.round(v * 2000);
  const vertNormals = new Map<string, [number, number, number][]>();
  const keyOf = (x: number, y: number, z: number) => `${quant(x)},${quant(y)},${quant(z)}`;
  const addNormal = (key: string, fn: readonly [number, number, number]) => {
    let list = vertNormals.get(key);
    if (!list) {
      list = [];
      vertNormals.set(key, list);
    }
    for (const ex of list) {
      if (ex[0] * fn[0] + ex[1] * fn[1] + ex[2] * fn[2] > 0.995) return;
    }
    list.push([fn[0], fn[1], fn[2]]);
  };

  let minZ = Infinity, maxZ = -Infinity, minY = Infinity, maxY = -Infinity;
  let latchX = 0, latchY = 0, latchZ = Infinity, latchWeight = 0;

  for (const seg of segments) {
    const ka = keyOf(seg.ax, seg.ay, seg.az);
    const kb = keyOf(seg.bx, seg.by, seg.bz);
    addNormal(ka, [sideSign, 0, 0]);
    addNormal(kb, [sideSign, 0, 0]);
    addNormal(ka, seg.normal);
    addNormal(kb, seg.normal);

    minZ = Math.min(minZ, seg.az, seg.bz);
    maxZ = Math.max(maxZ, seg.az, seg.bz);
    minY = Math.min(minY, seg.ay, seg.by);
    maxY = Math.max(maxY, seg.ay, seg.by);
  }

  const latchZoneMaxZ = minZ + Math.max(0.08, (maxZ - minZ) * 0.2);
  for (const seg of segments) {
    const mz = 0.5 * (seg.az + seg.bz);
    const my = 0.5 * (seg.ay + seg.by);
    const mx = 0.5 * (seg.ax + seg.bx);
    if (mz <= latchZoneMaxZ) {
      const len = Math.hypot(seg.bx - seg.ax, seg.by - seg.ay, seg.bz - seg.az);
      latchX += mx * len;
      latchY += my * len;
      latchZ = Math.min(latchZ, mz);
      latchWeight += len;
    }
  }

  const computeInward = (x: number, y: number, z: number): [number, number, number] => {
    const fns = vertNormals.get(keyOf(x, y, z));
    const unitOff = fns ? computeUnitThicknessOffset(fns) : [-sideSign, 0, 0];
    // Anchor lateral inward depth strictly to `-sideSign * jambDepthM` while preserving miter Y/Z relief (capped to 25% of jambDepthM)
    const capYZ = jambDepthM * 0.25;
    const oy = Math.max(-capYZ, Math.min(capYZ, unitOff[1] * jambDepthM * 0.35));
    const oz = Math.max(-capYZ, Math.min(capYZ, unitOff[2] * jambDepthM * 0.35));
    return [x - sideSign * jambDepthM, y + oy, z + oz];
  };

  const doorPos: number[] = [];
  const doorNrm: number[] = [];
  const chasPos: number[] = [];
  const chasNrm: number[] = [];

  const pushTri = (
    posOut: number[],
    nrmOut: number[],
    a: readonly [number, number, number],
    b: readonly [number, number, number],
    c: readonly [number, number, number],
  ) => {
    const e1x = b[0] - a[0], e1y = b[1] - a[1], e1z = b[2] - a[2];
    const e2x = c[0] - a[0], e2y = c[1] - a[1], e2z = c[2] - a[2];
    let nx = e1y * e2z - e1z * e2y;
    let ny = e1z * e2x - e1x * e2z;
    let nz = e1x * e2y - e1y * e2x;
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-11) return;
    nx /= len; ny /= len; nz /= len;
    posOut.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    nrmOut.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
  };

  const innerPts: [number, number, number][] = [];
  for (const seg of segments) {
    const a: [number, number, number] = [seg.ax, seg.ay, seg.az];
    const b: [number, number, number] = [seg.bx, seg.by, seg.bz];
    const ai = computeInward(a[0], a[1], a[2]);
    const bi = computeInward(b[0], b[1], b[2]);
    innerPts.push(ai);

    // Door jamb strip
    pushTri(doorPos, doorNrm, a, ai, bi);
    pushTri(doorPos, doorNrm, a, bi, b);

    // Chassis weatherstrip jamb (opposite winding, recessed 1.5 mm inboard to prevent coplanar z-fighting when closed)
    const epsX = -sideSign * 0.0015;
    const ca: [number, number, number] = [a[0] + epsX, a[1], a[2]];
    const cb: [number, number, number] = [b[0] + epsX, b[1], b[2]];
    const cai: [number, number, number] = [ai[0] + epsX, ai[1], ai[2]];
    const cbi: [number, number, number] = [bi[0] + epsX, bi[1], bi[2]];
    pushTri(chasPos, chasNrm, ca, cbi, cai);
    pushTri(chasPos, chasNrm, ca, cb, cbi);
  }

  // Optional recessed dark cabin backing plate ONLY when BVH confirmed the `.glb` has zero interior geometry.
  // Ordered boundary-loop earcut (`THREE.ShapeUtils.triangulateShape`) prevents concave wheel-arch star-fan folds!
  if (buildSyntheticApertureCap && segments.length >= 3) {
    // Chain directed segments into ordered 2D `(z, y)` loops at `x_cap`
    const capOffset = -sideSign * 0.015;
    const adj = new Map<string, { nextKey: string; pt: [number, number, number]; used: boolean }[]>();
    const ptByKey = new Map<string, [number, number, number]>();
    for (const seg of segments) {
      const ai = computeInward(seg.ax, seg.ay, seg.az);
      const bi = computeInward(seg.bx, seg.by, seg.bz);
      const ka = keyOf(ai[0], ai[1], ai[2]);
      const kb = keyOf(bi[0], bi[1], bi[2]);
      if (ka === kb) continue;
      const pa: [number, number, number] = [ai[0] + capOffset, ai[1], ai[2]];
      const pb: [number, number, number] = [bi[0] + capOffset, bi[1], bi[2]];
      ptByKey.set(ka, pa);
      ptByKey.set(kb, pb);
      let list = adj.get(ka);
      if (!list) { list = []; adj.set(ka, list); }
      list.push({ nextKey: kb, pt: pb, used: false });
    }

    for (const [startKey, edges] of adj) {
      for (const firstEdge of edges) {
        if (firstEdge.used) continue;
        const loop3D: [number, number, number][] = [ptByKey.get(startKey)!];
        firstEdge.used = true;
        let curKey = firstEdge.nextKey;
        let guard = 0;
        while (curKey !== startKey && guard++ < segments.length + 2) {
          const p = ptByKey.get(curKey);
          if (!p) break;
          loop3D.push(p);
          const nextEdges = adj.get(curKey);
          const avail = nextEdges?.find((e) => !e.used);
          if (!avail) break;
          avail.used = true;
          curKey = avail.nextKey;
        }
        if (curKey === startKey && loop3D.length >= 3) {
          // Deduplicate consecutive near-collinear points in `(z, y)` before earcut
          const poly3: [number, number, number][] = [];
          for (const p of loop3D) {
            const prev = poly3[poly3.length - 1];
            if (!prev || Math.hypot(p[2] - prev[2], p[1] - prev[1]) > 1e-4) {
              poly3.push(p);
            }
          }
          if (poly3.length >= 3) {
            let signedA = 0;
            for (let i = 0; i < poly3.length; i++) {
              const a = poly3[i]!, b = poly3[(i + 1) % poly3.length]!;
              signedA += a[2] * b[1] - b[2] * a[1];
            }
            if (Math.abs(signedA) > 1e-6) {
              if (signedA < 0) poly3.reverse();
              const contour2 = poly3.map((p) => new THREE.Vector2(p[2], p[1]));
              const capTris = poly3.length === 3 ? [[0, 1, 2]] : THREE.ShapeUtils.triangulateShape(contour2, []);
              for (const [i0, i1, i2] of capTris) {
                const v0 = poly3[i0!]!, v1 = poly3[i1!]!, v2 = poly3[i2!]!;
                // Face outward toward `+sideSign * X`
                if (sideSign > 0) pushTri(chasPos, chasNrm, v0, v2, v1);
                else pushTri(chasPos, chasNrm, v0, v1, v2);
              }
            }
          }
        }
      }
    }
  }

  const resolvedLatchPos: [number, number, number] =
    latchWeight > 1e-6
      ? [latchX / latchWeight - sideSign * (jambDepthM * 0.5), latchY / latchWeight, latchZ]
      : [sideSign * 0.8, 0.5 * (minY + maxY), minZ];

  const doorJambGeometry = new THREE.BufferGeometry();
  doorJambGeometry.setAttribute('position', new THREE.Float32BufferAttribute(doorPos, 3));
  doorJambGeometry.setAttribute('normal', new THREE.Float32BufferAttribute(doorNrm, 3));
  doorJambGeometry.computeBoundingBox();

  const chassisJambGeometry = new THREE.BufferGeometry();
  chassisJambGeometry.setAttribute('position', new THREE.Float32BufferAttribute(chasPos, 3));
  chassisJambGeometry.setAttribute('normal', new THREE.Float32BufferAttribute(chasNrm, 3));
  chassisJambGeometry.computeBoundingBox();

  return {
    doorJambGeometry,
    chassisJambGeometry,
    latchSocketPos: resolvedLatchPos,
  };
}

export interface SolvedDoorHinge {
  /** Gooseneck-cleared hinge pivot `[x, y, z]` in vehicle root frame. */
  readonly pivot: [number, number, number];
  /** Unit hinge axis `[ax, ay, az]` anchored strictly to the lower vertical A/B-pillar door edge (never the raked windshield). */
  readonly axis: [number, number, number];
  /** Signed open limit tuple `[min, max]` in radians (`[-1.05, 0]` for left `+X`, `[0, 1.05]` for right `-X`). */
  readonly limits: [number, number];
  /** Outboard gooseneck clearance shift applied (`m`) so the leading door edge clears the front fender over `0..1.05 rad`. */
  readonly outboardClearanceShiftM: number;
}

const _rotVec = new THREE.Vector3();
const _axisVec = new THREE.Vector3();
const _pivVec = new THREE.Vector3();
const _quatScratch = new THREE.Quaternion();
const _segRay = new THREE.Ray();
const _segHit = new THREE.Vector3();
const _sweepBox = new THREE.Box3();

/**
 * Solves the true lower A/B-pillar door hinge axis (strictly inside the lower `[ySill, yBelt]` vertical band,
 * never tilted along the raked windshield A-pillar) and verifies fender swing clearance over `\theta \in [0, 1.05 rad]`
 * against `chassisBvh`, shifting the pivot outboard like a real automotive gooseneck hinge if needed.
 */
export function solveLowerPillarDoorHinge(
  doorWorldGeometry: THREE.BufferGeometry,
  role: SideDoorRole | VehicleSemanticRole,
  chassisBvh?: MeshBVH | null,
  maxOpenAngleRad = 1.05,
): SolvedDoorHinge {
  const sideSign: 1 | -1 = role === 'door_fr' || role === 'door_rr' ? -1 : 1;
  doorWorldGeometry.computeBoundingBox();
  const box = doorWorldGeometry.boundingBox ?? new THREE.Box3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0.1, 0.8, 1.0));
  const minY = box.min.y, maxY = box.max.y;
  const minZ = box.min.z, maxZ = box.max.z;
  const spanY = Math.max(0.1, maxY - minY);
  const spanZ = Math.max(0.1, maxZ - minZ);

  // Lower vertical front edge band: y in `[minY + 5%, minY + 54%]` (strictly below raked windshield beltline!)
  const yBandLo = minY + spanY * 0.05;
  const yBandHi = minY + spanY * 0.54;
  const zFrontBand = maxZ - Math.min(0.14, spanZ * 0.18);

  const pos = doorWorldGeometry.attributes.position as THREE.BufferAttribute;
  let botY = Infinity, botX = sideSign > 0 ? box.max.x : box.min.x, botZ = maxZ;
  let topY = -Infinity, topX = botX, topZ = maxZ;
  const leadingVerts: [number, number, number][] = [];

  for (let i = 0; i < pos.count; i++) {
    const vx = pos.getX(i), vy = pos.getY(i), vz = pos.getZ(i);
    if (vz >= zFrontBand) {
      if (leadingVerts.length < 96) leadingVerts.push([vx, vy, vz]);
      if (vy >= yBandLo && vy <= yBandHi) {
        if (vy < botY) {
          botY = vy; botX = vx; botZ = vz;
        }
        if (vy > topY) {
          topY = vy; topX = vx; topZ = vz;
        }
      }
    }
  }

  let axis: [number, number, number] = [0, 1, 0];
  let basePivot: [number, number, number] = [
    sideSign > 0 ? box.max.x : box.min.x,
    minY + spanY * 0.30,
    maxZ,
  ];

  if (topY - botY >= 0.08) {
    let dx = topX - botX;
    const dy = topY - botY;
    let dz = topZ - botZ;
    // Clamp longitudinal rake to <= 8 deg (`tan 8° = 0.1405`) so hinge never tilts into the windshield A-pillar
    const maxHoriz = dy * 0.1405;
    dx = Math.max(-maxHoriz, Math.min(maxHoriz, dx));
    dz = Math.max(-maxHoriz, Math.min(maxHoriz, dz));
    const len = Math.hypot(dx, dy, dz) || 1;
    axis = [dx / len, dy / len, dz / len];
    basePivot = [0.5 * (botX + topX), 0.5 * (botY + topY), Math.max(botZ, topZ)];
  }

  // Sweep leading-edge vertices over \theta \in (0, maxOpenAngleRad] against `chassisBvh`
  let maxPenetrationM = 0;
  if (chassisBvh && leadingVerts.length > 0) {
    _axisVec.set(axis[0], axis[1], axis[2]).normalize();
    _pivVec.set(basePivot[0], basePivot[1], basePivot[2]);
    const angles = [0.22, 0.48, 0.78, maxOpenAngleRad];

    for (const theta of angles) {
      const signedAngle = -sideSign * theta;
      _quatScratch.setFromAxisAngle(_axisVec, signedAngle);

      for (const [vx, vy, vz] of leadingVerts) {
        _rotVec.set(vx - _pivVec.x, vy - _pivVec.y, vz - _pivVec.z).applyQuaternion(_quatScratch).add(_pivVec);
        // Only check points that swung forward past `maxZ + 2 mm` into potential front-fender territory
        if (_rotVec.z <= maxZ + 0.002) continue;

        // Cast lateral clearance probe from outboard inward to check if `_rotVec` lies inboard of fender outer skin
        const probeOutX = sideSign * (Math.abs(_pivVec.x) + 0.35);
        _segRay.origin.set(probeOutX, _rotVec.y, _rotVec.z);
        _segRay.direction.set(-sideSign, 0, 0);
        const targetDepth = Math.abs(probeOutX - _rotVec.x);
        _sweepBox.min.set(Math.min(probeOutX, _rotVec.x) - 0.01, _rotVec.y - 0.01, _rotVec.z - 0.01);
        _sweepBox.max.set(Math.max(probeOutX, _rotVec.x) + 0.01, _rotVec.y + 0.01, _rotVec.z + 0.01);

        chassisBvh.shapecast({
          intersectsBounds: (b) => b.intersectsBox(_sweepBox),
          intersectsTriangle: (tri) => {
            if (_segRay.intersectTriangle(tri.a, tri.b, tri.c, false, _segHit)) {
              // Ignore rear-facing or door-aperture triangles at `z <= maxZ + 4 mm`
              if (_segHit.z <= maxZ + 0.004) return false;
              const hitDist = _segRay.origin.distanceTo(_segHit);
              if (hitDist < targetDepth) {
                const pen = targetDepth - hitDist;
                if (pen > maxPenetrationM && pen < 0.085) {
                  maxPenetrationM = pen;
                }
              }
            }
            return false;
          },
        });
      }
    }
  }

  const outboardClearanceShiftM = maxPenetrationM > 1e-4 ? Math.min(0.065, maxPenetrationM + 0.003) : 0;
  const pivot: [number, number, number] = [
    basePivot[0] + sideSign * outboardClearanceShiftM,
    basePivot[1],
    basePivot[2],
  ];
  const limits: [number, number] = sideSign > 0 ? [-maxOpenAngleRad, 0] : [0, maxOpenAngleRad];

  return {
    pivot,
    axis,
    limits,
    outboardClearanceShiftM,
  };
}
