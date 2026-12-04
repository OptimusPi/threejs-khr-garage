import * as THREE from 'three';

export type Vec3 = readonly [number, number, number];
export type ShellFace = readonly [Vec3, Vec3, Vec3] | readonly [Vec3, Vec3, Vec3, Vec3];

/**
 * Mirrors a CCW-outward face across X (`x -> -x`) and reverses vertex order
 * so its outward normal stays strictly outward on the opposite side of the vehicle.
 */
export function mirrorFaceX(face: ShellFace): ShellFace {
  const m = (p: Vec3): Vec3 => [-p[0], p[1], p[2]];
  if (face.length === 3) return [m(face[0]), m(face[2]), m(face[1])];
  return [m(face[0]), m(face[3]), m(face[2]), m(face[1])];
}

export function mirrorFacesX(faces: readonly ShellFace[]): ShellFace[] {
  return faces.map(mirrorFaceX);
}

/**
 * Shifts world-space shared station faces into a local pivot coordinate frame (`p - origin`)
 * so hinged panels share exact world corner coordinates with adjacent static panels.
 */
export function translateFaces(faces: readonly ShellFace[], origin: Vec3): ShellFace[] {
  const shift = (p: Vec3): Vec3 => [p[0] - origin[0], p[1] - origin[1], p[2] - origin[2]];
  return faces.map((f) =>
    f.length === 3 ? [shift(f[0]), shift(f[1]), shift(f[2])] : [shift(f[0]), shift(f[1]), shift(f[2]), shift(f[3])]
  );
}

const WELD_TOL_M = 2e-5;
const WELD_TOL_SQ = WELD_TOL_M * WELD_TOL_M;
const CELL_SIZE_M = 1e-4;
const INV_CELL_SIZE = 1 / CELL_SIZE_M;

function hashCell(cx: number, cy: number, cz: number): number {
  let h = Math.imul(cx | 0, 73856093) ^ Math.imul(cy | 0, 19349663) ^ Math.imul(cz | 0, 83492791);
  h ^= h >>> 16;
  return h;
}

/**
 * Tolerance-safe 3D vertex pool using spatial cell hashing + exact Euclidean distance checks
 * (avoids quantized string-key boundary splits and per-lookup string allocations).
 */
export class SpatialVertexIndex {
  readonly positions: [number, number, number][] = [];
  private readonly buckets = new Map<number, number[]>();

  intern(p: Vec3): number {
    const px = p[0], py = p[1], pz = p[2];
    const gx = px * INV_CELL_SIZE;
    const gy = py * INV_CELL_SIZE;
    const gz = pz * INV_CELL_SIZE;
    const cx = Math.floor(gx);
    const cy = Math.floor(gy);
    const cz = Math.floor(gz);

    const margin = WELD_TOL_M * INV_CELL_SIZE;
    const fx = gx - cx;
    const fy = gy - cy;
    const fz = gz - cz;
    const dxMin = fx < margin ? -1 : 0;
    const dxMax = fx > 1 - margin ? 1 : 0;
    const dyMin = fy < margin ? -1 : 0;
    const dyMax = fy > 1 - margin ? 1 : 0;
    const dzMin = fz < margin ? -1 : 0;
    const dzMax = fz > 1 - margin ? 1 : 0;

    for (let dx = dxMin; dx <= dxMax; dx++) {
      for (let dy = dyMin; dy <= dyMax; dy++) {
        for (let dz = dzMin; dz <= dzMax; dz++) {
          const bucket = this.buckets.get(hashCell(cx + dx, cy + dy, cz + dz));
          if (!bucket) continue;
          for (const idx of bucket) {
            const q = this.positions[idx];
            const ex = px - q[0], ey = py - q[1], ez = pz - q[2];
            if (ex * ex + ey * ey + ez * ez <= WELD_TOL_SQ) {
              return idx;
            }
          }
        }
      }
    }

    const idx = this.positions.length;
    this.positions.push([px, py, pz]);
    const key = hashCell(cx, cy, cz);
    const bucket = this.buckets.get(key);
    if (bucket) bucket.push(idx);
    else this.buckets.set(key, [idx]);
    return idx;
  }

  find(p: Vec3): number | undefined {
    const px = p[0], py = p[1], pz = p[2];
    const gx = px * INV_CELL_SIZE;
    const gy = py * INV_CELL_SIZE;
    const gz = pz * INV_CELL_SIZE;
    const cx = Math.floor(gx);
    const cy = Math.floor(gy);
    const cz = Math.floor(gz);

    const margin = WELD_TOL_M * INV_CELL_SIZE;
    const fx = gx - cx;
    const fy = gy - cy;
    const fz = gz - cz;
    const dxMin = fx < margin ? -1 : 0;
    const dxMax = fx > 1 - margin ? 1 : 0;
    const dyMin = fy < margin ? -1 : 0;
    const dyMax = fy > 1 - margin ? 1 : 0;
    const dzMin = fz < margin ? -1 : 0;
    const dzMax = fz > 1 - margin ? 1 : 0;

    for (let dx = dxMin; dx <= dxMax; dx++) {
      for (let dy = dyMin; dy <= dyMax; dy++) {
        for (let dz = dzMin; dz <= dzMax; dz++) {
          const bucket = this.buckets.get(hashCell(cx + dx, cy + dy, cz + dz));
          if (!bucket) continue;
          for (const idx of bucket) {
            const q = this.positions[idx];
            const ex = px - q[0], ey = py - q[1], ez = pz - q[2];
            if (ex * ex + ey * ey + ez * ez <= WELD_TOL_SQ) {
              return idx;
            }
          }
        }
      }
    }
    return undefined;
  }
}

export interface SharedShellOffsets {
  readonly index: SpatialVertexIndex;
  readonly offsets: readonly Vec3[];
}

export function computeUnitFaceNormal(pts: readonly Vec3[]): [number, number, number] | null {
  let nx = 0, ny = 0, nz = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    nx += (a[1] - b[1]) * (a[2] + b[2]);
    ny += (a[2] - b[2]) * (a[0] + b[0]);
    nz += (a[0] - b[0]) * (a[1] + b[1]);
  }
  const len = Math.hypot(nx, ny, nz);
  if (len < 1e-10) return null;
  return [nx / len, ny / len, nz / len];
}

function addUniqueNormal(list: [number, number, number][], fn: readonly [number, number, number]): void {
  for (const existing of list) {
    if (existing[0] * fn[0] + existing[1] * fn[1] + existing[2] * fn[2] > 0.999) return;
  }
  list.push([fn[0], fn[1], fn[2]]);
}

function solve3x3Sym(
  a00: number, a01: number, a02: number,
  a11: number, a12: number, a22: number,
  b0: number, b1: number, b2: number,
): [number, number, number] | null {
  const c00 = a11 * a22 - a12 * a12;
  const c01 = -(a01 * a22 - a12 * a02);
  const c02 = a01 * a12 - a11 * a02;
  const det = a00 * c00 + a01 * c01 + a02 * c02;
  if (Math.abs(det) < 1e-9) return null;
  const c11 = a00 * a22 - a02 * a02;
  const c12 = -(a00 * a12 - a01 * a02);
  const c22 = a00 * a11 - a01 * a01;
  const inv = 1 / det;
  return [
    (c00 * b0 + c01 * b1 + c02 * b2) * inv,
    (c01 * b0 + c11 * b1 + c12 * b2) * inv,
    (c02 * b0 + c12 * b1 + c22 * b2) * inv,
  ];
}

/**
 * Solves `N · u = -1` for the exact inner corner vertex offset `u` (per unit wall thickness)
 * where `k` planes with unit outward normals `fns` intersect at a shared corner:
 * - `k = 1`: `u = -n_0`
 * - `k = 2`: exact dihedral bisector `u = -(n_0 + n_1) / (1 + n_0 · n_1)` (`n_i · u = -1` exact)
 * - `k >= 3`: minimum-norm / exact 3-plane intersection `(N^T N) u = -N^T 1` (`n_i · u = -1` exact on 3-way corners, zero holonomy warp)
 */
export function computeUnitThicknessOffset(fns: readonly [number, number, number][]): [number, number, number] {
  if (fns.length === 0) return [0, -1, 0];
  if (fns.length === 1) {
    const [nx, ny, nz] = fns[0];
    return [-nx, -ny, -nz];
  }
  if (fns.length === 2) {
    const [a0, a1, a2] = fns[0];
    const [b0, b1, b2] = fns[1];
    const denom = 1 + (a0 * b0 + a1 * b1 + a2 * b2);
    if (denom > 0.12) {
      const s = -1 / denom;
      const ux = (a0 + b0) * s;
      const uy = (a1 + b1) * s;
      const uz = (a2 + b2) * s;
      const mag = Math.hypot(ux, uy, uz);
      const cap = mag > 2.2 ? 2.2 / mag : 1;
      return [ux * cap, uy * cap, uz * cap];
    }
  }

  // Build Gram matrix G = N^T N and rhs = -N^T 1
  let g00 = 0, g01 = 0, g02 = 0, g11 = 0, g12 = 0, g22 = 0;
  let r0 = 0, r1 = 0, r2 = 0;
  for (const [nx, ny, nz] of fns) {
    g00 += nx * nx; g01 += nx * ny; g02 += nx * nz;
    g11 += ny * ny; g12 += ny * nz; g22 += nz * nz;
    r0 -= nx; r1 -= ny; r2 -= nz;
  }

  // Only use full 3-plane inversion when normals genuinely span R^3 (`det(N^T N) >= 0.02`);
  // when 3+ normals share a 2D crease edge (`rank === 2`), solve the exact 2-plane bisector of the widest pair
  // so zero spurious offset leaks into the nullspace direction.
  const detG =
    g00 * (g11 * g22 - g12 * g12) -
    g01 * (g01 * g22 - g12 * g02) +
    g02 * (g01 * g12 - g11 * g02);
  if (detG >= 0.02) {
    const exact3 = solve3x3Sym(g00, g01, g02, g11, g12, g22, r0, r1, r2);
    if (exact3) {
      const mag = Math.hypot(exact3[0], exact3[1], exact3[2]);
      if (mag > 1e-8 && mag <= 2.0) {
        return exact3;
      }
    }
  }

  // Rank-2 crease fallback: exact dihedral bisector of the two most separated normals at this vertex
  let minDot = 2;
  let pairA = fns[0];
  let pairB = fns[1];
  for (let i = 0; i < fns.length; i++) {
    for (let j = i + 1; j < fns.length; j++) {
      const d = fns[i][0] * fns[j][0] + fns[i][1] * fns[j][1] + fns[i][2] * fns[j][2];
      if (d < minDot) {
        minDot = d;
        pairA = fns[i];
        pairB = fns[j];
      }
    }
  }
  if (1 + minDot > 0.15) {
    const s = -1 / (1 + minDot);
    const ux = (pairA[0] + pairB[0]) * s;
    const uy = (pairA[1] + pairB[1]) * s;
    const uz = (pairA[2] + pairB[2]) * s;
    const mag = Math.hypot(ux, uy, uz);
    const cap = mag > 2.0 ? 2.0 / mag : 1;
    return [ux * cap, uy * cap, uz * cap];
  }

  let sx = 0, sy = 0, sz = 0;
  for (const fn of fns) {
    sx += fn[0]; sy += fn[1]; sz += fn[2];
  }
  const len = Math.hypot(sx, sy, sz);
  if (len < 1e-10) return [0, -1, 0];
  return [-sx / len, -sy / len, -sz / len];
}

/**
 * Computes a shared world-space unit-thickness inward offset map across adjacent CAD panels
 * so separate meshes (different materials or hinged parts) share exact inner vertices & mitered jambs.
 */
export function buildSharedShellOffsetMap(faces: readonly ShellFace[]): SharedShellOffsets {
  const index = new SpatialVertexIndex();
  const normalsById: [number, number, number][][] = [];
  for (const f of faces) {
    const fn = computeUnitFaceNormal(f);
    if (!fn) continue;
    for (const p of f) {
      const id = index.intern(p);
      while (normalsById.length <= id) normalsById.push([]);
      addUniqueNormal(normalsById[id], fn);
    }
  }
  const offsets: Vec3[] = normalsById.map((fns) => computeUnitThicknessOffset(fns));
  return { index, offsets };
}

/**
 * Exact 3D planar mitered quad inset: offsets all 4 edges of CCW quad `[O0, O1, O2, O3]`
 * inward by perpendicular distance `frameW` in the quad's tangent plane.
 */
export function tryMiteredQuadFrame(
  O0: Vec3,
  O1: Vec3,
  O2: Vec3,
  O3: Vec3,
  frameW: number
): { frameFaces: ShellFace[]; innerQuad: ShellFace } | null {
  const outer: readonly Vec3[] = [O0, O1, O2, O3];
  const n = computeUnitFaceNormal(outer);
  if (!n) return null;

  const dirs: [number, number, number][] = [];
  const ins: [number, number, number][] = [];
  for (let i = 0; i < 4; i++) {
    const a = outer[i];
    const b = outer[(i + 1) % 4];
    const ex = b[0] - a[0], ey = b[1] - a[1], ez = b[2] - a[2];
    const elen = Math.hypot(ex, ey, ez);
    if (elen < 1e-6) return null;
    const dx = ex / elen, dy = ey / elen, dz = ez / elen;
    dirs.push([dx, dy, dz]);
    // n x d points inward for CCW outer loop
    const ix = n[1] * dz - n[2] * dy;
    const iy = n[2] * dx - n[0] * dz;
    const iz = n[0] * dy - n[1] * dx;
    const ilen = Math.hypot(ix, iy, iz);
    if (ilen < 1e-6) return null;
    ins.push([ix / ilen, iy / ilen, iz / ilen]);
  }

  const inner: Vec3[] = [];
  for (let i = 0; i < 4; i++) {
    const prev = (i + 3) % 4;
    const d = dirs[i];
    const inCurr = ins[i];
    const inPrev = ins[prev];
    const denom = d[0] * inPrev[0] + d[1] * inPrev[1] + d[2] * inPrev[2];
    if (Math.abs(denom) < 1e-4) return null;
    const inDot = inCurr[0] * inPrev[0] + inCurr[1] * inPrev[1] + inCurr[2] * inPrev[2];
    const alpha = (frameW * (1 - inDot)) / denom;
    const o = outer[i];
    inner.push([
      o[0] + alpha * d[0] + frameW * inCurr[0],
      o[1] + alpha * d[1] + frameW * inCurr[1],
      o[2] + alpha * d[2] + frameW * inCurr[2],
    ]);
  }

  // Verify inner quad has non-degenerate positive edge lengths along original edge directions
  for (let i = 0; i < 4; i++) {
    const a = inner[i], b = inner[(i + 1) % 4];
    const d = dirs[i];
    const proj = (b[0] - a[0]) * d[0] + (b[1] - a[1]) * d[1] + (b[2] - a[2]) * d[2];
    if (proj < 0.04) return null;
  }

  const [I0, I1, I2, I3] = inner;
  return {
    frameFaces: [
      [O0, O1, I1, I0],
      [O1, O2, I2, I1],
      [O2, O3, I3, I2],
      [O3, O0, I0, I3],
    ],
    innerQuad: [I0, I1, I2, I3],
  };
}

export function buildMiteredQuadFrame(
  O0: Vec3,
  O1: Vec3,
  O2: Vec3,
  O3: Vec3,
  frameW: number
): { frameFaces: ShellFace[]; innerQuad: ShellFace } {
  const res = tryMiteredQuadFrame(O0, O1, O2, O3, frameW);
  if (!res) throw new Error('buildMiteredQuadFrame: degenerate or invalid quad frame');
  return res;
}

/**
 * Builds a closed, flat-faceted 2-manifold CAD panel solid from explicit indexed vertex topology
 * (`vertices` + CCW outward `indexedFaces` of 3 or 4 vertex indices).
 */
export function buildIndexedQuadShellGeometry(
  vertices: readonly Vec3[],
  indexedFaces: readonly (readonly number[])[],
  thicknessM: number,
  sharedOffsets?: SharedShellOffsets,
  worldOrigin: Vec3 = [0, 0, 0]
): THREE.BufferGeometry {
  const vertFaceNormals: [number, number, number][][] = vertices.map(() => []);
  const polys: { ids: readonly number[] }[] = [];

  for (const ids of indexedFaces) {
    if (ids.length < 3) continue;
    const fn = computeUnitFaceNormal(ids.map((id) => vertices[id]));
    if (!fn) continue;
    polys.push({ ids });
    for (const id of ids) {
      addUniqueNormal(vertFaceNormals[id], fn);
    }
  }

  const wallT = Math.max(0.004, thicknessM);
  const innerPos: [number, number, number][] = vertices.map((p, idx) => {
    const sharedIdx = sharedOffsets?.index.find([
      p[0] + worldOrigin[0],
      p[1] + worldOrigin[1],
      p[2] + worldOrigin[2],
    ]);
    const off =
      sharedIdx !== undefined
        ? sharedOffsets!.offsets[sharedIdx]
        : computeUnitThicknessOffset(vertFaceNormals[idx]);
    return [p[0] + off[0] * wallT, p[1] + off[1] * wallT, p[2] + off[2] * wallT];
  });

  const positions: number[] = [];
  const normals: number[] = [];

  const emitTri = (
    a: readonly [number, number, number],
    b: readonly [number, number, number],
    c: readonly [number, number, number]
  ) => {
    const e1x = b[0] - a[0], e1y = b[1] - a[1], e1z = b[2] - a[2];
    const e2x = c[0] - a[0], e2y = c[1] - a[1], e2z = c[2] - a[2];
    let nx = e1y * e2z - e1z * e2y;
    let ny = e1z * e2x - e1x * e2z;
    let nz = e1x * e2y - e1y * e2x;
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-11) return;
    nx /= len; ny /= len; nz /= len;
    positions.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    normals.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
  };

  // Track directed half-edges by integer vertex IDs so internal shared seams cancel
  const stride = Math.max(1, vertices.length);
  const halfEdges = new Set<number>();
  const dirEdges: [number, number][] = [];

  for (const poly of polys) {
    const { ids } = poly;
    if (ids.length === 3) {
      const [i0, i1, i2] = ids;
      emitTri(vertices[i0], vertices[i1], vertices[i2]);
      emitTri(innerPos[i0], innerPos[i2], innerPos[i1]);
    } else {
      const [i0, i1, i2, i3] = ids;
      const d02 = distSq(vertices[i0], vertices[i2]);
      const d13 = distSq(vertices[i1], vertices[i3]);
      if (d02 <= d13 + 1e-7) {
        emitTri(vertices[i0], vertices[i1], vertices[i2]);
        emitTri(vertices[i0], vertices[i2], vertices[i3]);
        emitTri(innerPos[i0], innerPos[i2], innerPos[i1]);
        emitTri(innerPos[i0], innerPos[i3], innerPos[i2]);
      } else {
        emitTri(vertices[i0], vertices[i1], vertices[i3]);
        emitTri(vertices[i1], vertices[i2], vertices[i3]);
        emitTri(innerPos[i0], innerPos[i3], innerPos[i1]);
        emitTri(innerPos[i1], innerPos[i3], innerPos[i2]);
      }
    }
    for (let i = 0; i < ids.length; i++) {
      const u = ids[i], v = ids[(i + 1) % ids.length];
      if (u === v) continue;
      halfEdges.add(u * stride + v);
      dirEdges.push([u, v]);
    }
  }

  for (const [u, v] of dirEdges) {
    if (halfEdges.has(v * stride + u)) continue;
    emitTri(vertices[u], innerPos[u], innerPos[v]);
    emitTri(vertices[u], innerPos[v], vertices[v]);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Builds a closed, flat-faceted 2-manifold CAD panel solid from shared-corner CCW outward faces.
 * Interns shared vertices via `SpatialVertexIndex` to compute mitered inward wall offsets,
 * cancels internal shared edges, and seals only perimeter / cutout boundary edges with crisp jamb walls.
 */
export function buildQuadShellGeometry(
  faces: readonly ShellFace[],
  thicknessM: number,
  sharedOffsets?: SharedShellOffsets,
  worldOrigin: Vec3 = [0, 0, 0]
): THREE.BufferGeometry {
  const index = new SpatialVertexIndex();
  const indexedFaces = faces.map((f) => f.map((p) => index.intern(p)));
  return buildIndexedQuadShellGeometry(index.positions, indexedFaces, thicknessM, sharedOffsets, worldOrigin);
}

/**
 * Builds a closed, flat-faceted 2-manifold CAD panel solid from shared-corner CCW outward faces.
 * Welds shared vertices to compute mitered inward wall offsets, cancels internal shared edges,
 * and seals only perimeter / cutout boundary edges with crisp jamb walls.
 */
export function buildQuadShellMesh(
  name: string,
  faces: readonly ShellFace[],
  thicknessM: number,
  mat: THREE.Material,
  _unusedRole?: string,
  sharedOffsets?: SharedShellOffsets,
  worldOrigin: Vec3 = [0, 0, 0]
): THREE.Mesh {
  const geo = buildQuadShellGeometry(faces, thicknessM, sharedOffsets, worldOrigin);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = name;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

/**
 * Builds a closed, flat-faceted polygonal arch strip (wheel-well liner or fender flare)
 * from matching N-point `innerZY` and `outerZY` polylines across `[xInner, xOuter]`.
 */
export function buildArchStripSolid(
  name: string,
  innerZY: readonly [number, number][],
  outerZY: readonly [number, number][],
  xInner: number,
  xOuter: number,
  mat: THREE.Material
): THREE.Mesh {
  const n = Math.min(innerZY.length, outerZY.length);
  const xMin = Math.min(xInner, xOuter);
  const xMax = Math.max(xInner, xOuter);
  const faces: ShellFace[] = [];

  for (let i = 0; i + 1 < n; i++) {
    const [iz0, iy0] = innerZY[i], [iz1, iy1] = innerZY[i + 1];
    const [oz0, oy0] = outerZY[i], [oz1, oy1] = outerZY[i + 1];
    const iMax0: Vec3 = [xMax, iy0, iz0], iMax1: Vec3 = [xMax, iy1, iz1];
    const iMin0: Vec3 = [xMin, iy0, iz0], iMin1: Vec3 = [xMin, iy1, iz1];
    const oMax0: Vec3 = [xMax, oy0, oz0], oMax1: Vec3 = [xMax, oy1, oz1];
    const oMin0: Vec3 = [xMin, oy0, oz0], oMin1: Vec3 = [xMin, oy1, oz1];

    faces.push(
      [iMin0, iMax0, iMax1, iMin1],
      [oMin1, oMax1, oMax0, oMin0],
      [iMax0, oMax0, oMax1, iMax1],
      [oMin0, iMin0, iMin1, oMin1]
    );
  }
  const [izS, iyS] = innerZY[0], [ozS, oyS] = outerZY[0];
  faces.push([[xMin, oyS, ozS], [xMax, oyS, ozS], [xMax, iyS, izS], [xMin, iyS, izS]]);
  const [izE, iyE] = innerZY[n - 1], [ozE, oyE] = outerZY[n - 1];
  faces.push([[xMin, iyE, izE], [xMax, iyE, izE], [xMax, oyE, ozE], [xMin, oyE, ozE]]);

  const positions: number[] = [];
  for (const [a, b, c, d] of faces as [Vec3, Vec3, Vec3, Vec3][]) {
    positions.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    positions.push(a[0], a[1], a[2], c[0], c[1], c[2], d[0], d[1], d[2]);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  ensureOutwardWinding(geo);
  geo.computeVertexNormals();
  geo.computeBoundingBox();

  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = name;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

/**
 * Lofts two lateral cross-sections (`s0.z` -> `s1.z`) across symmetric X into a closed hexahedron.
 */
export function buildLoftedCenterSolid(
  name: string,
  s0: { z: number; yBot: number; yTop: number; halfWBot: number; halfWTop: number },
  s1: { z: number; yBot: number; yTop: number; halfWBot: number; halfWTop: number },
  mat: THREE.Material
): THREE.Mesh {
  const [a, b] = s1.z >= s0.z ? [s0, s1] : [s1, s0];
  const p: Vec3[] = [
    [a.halfWBot, a.yBot, a.z],
    [-a.halfWBot, a.yBot, a.z],
    [-a.halfWTop, a.yTop, a.z],
    [a.halfWTop, a.yTop, a.z],
    [b.halfWBot, b.yBot, b.z],
    [-b.halfWBot, b.yBot, b.z],
    [-b.halfWTop, b.yTop, b.z],
    [b.halfWTop, b.yTop, b.z],
  ];
  const quads: [number, number, number, number][] = [
    [3, 2, 6, 7], // +Y top
    [0, 4, 5, 1], // -Y bottom
    [4, 7, 6, 5], // +Z front
    [0, 1, 2, 3], // -Z rear
    [0, 3, 7, 4], // +X left
    [2, 1, 5, 6], // -X right
  ];
  const positions: number[] = [];
  for (const [i0, i1, i2, i3] of quads) {
    const v0 = p[i0], v1 = p[i1], v2 = p[i2], v3 = p[i3];
    positions.push(v0[0], v0[1], v0[2], v1[0], v1[1], v1[2], v2[0], v2[1], v2[2]);
    positions.push(v0[0], v0[1], v0[2], v2[0], v2[1], v2[2], v3[0], v3[1], v3[2]);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.computeVertexNormals();
  geo.computeBoundingBox();

  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = name;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

export function ensureOutwardWinding(geo: THREE.BufferGeometry): void {
  const pos = geo.attributes.position;
  if (!pos || pos.count < 3) return;
  let cx = 0, cy = 0, cz = 0;
  for (let i = 0; i < pos.count; i++) {
    cx += pos.getX(i); cy += pos.getY(i); cz += pos.getZ(i);
  }
  cx /= pos.count; cy /= pos.count; cz /= pos.count;
  let vol6 = 0;
  for (let i = 0; i + 2 < pos.count; i += 3) {
    const ax = pos.getX(i) - cx, ay = pos.getY(i) - cy, az = pos.getZ(i) - cz;
    const bx = pos.getX(i + 1) - cx, by = pos.getY(i + 1) - cy, bz = pos.getZ(i + 1) - cz;
    const dx = pos.getX(i + 2) - cx, dy = pos.getY(i + 2) - cy, dz = pos.getZ(i + 2) - cz;
    vol6 += ax * (by * dz - bz * dy) + ay * (bz * dx - bx * dz) + az * (bx * dy - by * dx);
  }
  if (vol6 < 0) {
    for (let i = 0; i + 2 < pos.count; i += 3) {
      const bx = pos.getX(i + 1), by = pos.getY(i + 1), bz = pos.getZ(i + 1);
      pos.setXYZ(i + 1, pos.getX(i + 2), pos.getY(i + 2), pos.getZ(i + 2));
      pos.setXYZ(i + 2, bx, by, bz);
    }
  }
}

function distSq(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  const dx = a[0] - b[0], dy = a[1] - b[1], dz = a[2] - b[2];
  return dx * dx + dy * dy + dz * dz;
}
