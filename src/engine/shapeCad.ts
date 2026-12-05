import * as THREE from 'three';

export type Vec2 = readonly [number, number];
export type Vec3 = readonly [number, number, number];
export type TriOrQuad3D = readonly [Vec3, Vec3, Vec3] | readonly [Vec3, Vec3, Vec3, Vec3];

export interface PlaneBasis3D {
  origin: Vec3;
  uAxis: Vec3;
  vAxis: Vec3;
  normal: Vec3;
}

export type HoleSpec2D =
  | { kind: 'polygon'; points: readonly Vec2[] }
  | { kind: 'circle'; cx: number; cy: number; radius: number; segments?: number }
  | { kind: 'roundRect'; x: number; y: number; width: number; height: number; radius: number; segments?: number };

export interface SheetMetalBendSpec {
  /** Signed brake-press bend angle in degrees (`-90 .. +90`). Positive bends toward `+plane.normal`. */
  angleDeg: number;
  /** Bend line position in meters along the bend axis (`u` or `v`, default `0`). */
  offsetM?: number;
  /** Neutral-sheet bend radius in meters (clamped >= `0.85 * thicknessM` to prevent inner-wall cusps). */
  radiusM?: number;
  /** Axis perpendicular to the brake line (`'u'` bends the `u > offsetM` flange; `'v'` bends `v > offsetM`). */
  axis?: 'u' | 'v';
}

export interface ExtrudePlaneOptions {
  curveSegments?: number;
  bevel?: number;
  bevelSegments?: number;
  offsetMode?: 'inward' | 'centered' | 'outward';
  bend?: SheetMetalBendSpec;
}

function cleanLoop2D(pts: readonly Vec2[], eps = 1e-6): THREE.Vector2[] {
  const out: THREE.Vector2[] = [];
  const eps2 = eps * eps;
  for (const [x, y] of pts) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    const v = new THREE.Vector2(x, y);
    if (out.length === 0 || out[out.length - 1].distanceToSquared(v) > eps2) {
      out.push(v);
    }
  }
  while (out.length > 2 && out[out.length - 1].distanceToSquared(out[0]) <= eps2) {
    out.pop();
  }
  return out;
}

/**
 * Computes exact tangent-circle corner fillets of radius `radiusM` at every polygon vertex,
 * clamping tangent distances to `0.42 * min(edgePrev, edgeNext)` so adjacent fillets never cross.
 */
export function filletPolygon2D(pts: readonly Vec2[], radiusM: number, arcSegs = 4): Vec2[] {
  if (!(radiusM > 1e-4)) return pts.map((p) => [p[0], p[1]] as const);
  const loop = cleanLoop2D(pts);
  const n = loop.length;
  if (n < 3) return pts.map((p) => [p[0], p[1]] as const);

  const segs = Math.max(2, Math.min(12, Math.round(arcSegs)));
  const out: Vec2[] = [];

  for (let i = 0; i < n; i++) {
    const prev = loop[(i - 1 + n) % n]!;
    const curr = loop[i]!;
    const next = loop[(i + 1) % n]!;

    const vPrevX = prev.x - curr.x;
    const vPrevY = prev.y - curr.y;
    const vNextX = next.x - curr.x;
    const vNextY = next.y - curr.y;
    const lenPrev = Math.hypot(vPrevX, vPrevY);
    const lenNext = Math.hypot(vNextX, vNextY);
    if (lenPrev < 1e-5 || lenNext < 1e-5) {
      out.push([curr.x, curr.y]);
      continue;
    }

    const dPrevX = vPrevX / lenPrev;
    const dPrevY = vPrevY / lenPrev;
    const dNextX = vNextX / lenNext;
    const dNextY = vNextY / lenNext;
    const dot = Math.max(-1, Math.min(1, dPrevX * dNextX + dPrevY * dNextY));
    const alpha = Math.acos(dot);
    if (alpha < 1e-2 || Math.PI - alpha < 1e-2) {
      out.push([curr.x, curr.y]);
      continue;
    }

    const halfAlpha = alpha * 0.5;
    const tanHalf = Math.tan(halfAlpha);
    const sinHalf = Math.sin(halfAlpha);
    if (tanHalf < 1e-5 || sinHalf < 1e-5) {
      out.push([curr.x, curr.y]);
      continue;
    }

    const maxTanDist = 0.42 * Math.min(lenPrev, lenNext);
    const tanDist = Math.min(radiusM / tanHalf, maxTanDist);
    const rEff = tanDist * tanHalf;
    if (rEff <= 1e-4) {
      out.push([curr.x, curr.y]);
      continue;
    }

    const t1x = curr.x + dPrevX * tanDist;
    const t1y = curr.y + dPrevY * tanDist;
    const t2x = curr.x + dNextX * tanDist;
    const t2y = curr.y + dNextY * tanDist;

    const bisX = dPrevX + dNextX;
    const bisY = dPrevY + dNextY;
    const bisLen = Math.hypot(bisX, bisY);
    if (bisLen < 1e-6) {
      out.push([curr.x, curr.y]);
      continue;
    }
    const centerDist = rEff / sinHalf;
    const cx = curr.x + (bisX / bisLen) * centerDist;
    const cy = curr.y + (bisY / bisLen) * centerDist;

    const a1 = Math.atan2(t1y - cy, t1x - cx);
    const a2 = Math.atan2(t2y - cy, t2x - cx);
    let delta = a2 - a1;
    while (delta > Math.PI) delta -= Math.PI * 2;
    while (delta < -Math.PI) delta += Math.PI * 2;

    for (let s = 0; s <= segs; s++) {
      const a = a1 + (delta * s) / segs;
      out.push([cx + Math.cos(a) * rEff, cy + Math.sin(a) * rEff]);
    }
  }

  return out;
}

function appendRoundedRectPath(
  target: THREE.Shape | THREE.Path,
  x: number,
  y: number,
  width: number,
  height: number,
  rawRadius: number
): void {
  const r = Math.max(0, Math.min(rawRadius, width * 0.48, height * 0.48));
  if (r <= 1e-5) {
    target.moveTo(x, y);
    target.lineTo(x + width, y);
    target.lineTo(x + width, y + height);
    target.lineTo(x, y + height);
    target.closePath();
    return;
  }
  target.moveTo(x + r, y);
  target.lineTo(x + width - r, y);
  target.quadraticCurveTo(x + width, y, x + width, y + r);
  target.lineTo(x + width, y + height - r);
  target.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  target.lineTo(x + r, y + height);
  target.quadraticCurveTo(x, y + height, x, y + height - r);
  target.lineTo(x, y + r);
  target.quadraticCurveTo(x, y, x + r, y);
  target.closePath();
}

/**
 * Builds a canonical `THREE.Shape` with CCW outer contour and CW `THREE.Path` holes
 * matching Three.js `ShapeGeometry` / `ExtrudeGeometry` / `ShapeUtils.triangulateShape` conventions.
 */
export function createShapeFromContours2D(
  outerPts: readonly Vec2[],
  holes: readonly (readonly Vec2[] | HoleSpec2D)[] = []
): THREE.Shape {
  const outer = cleanLoop2D(outerPts);
  if (outer.length < 3) {
    return new THREE.Shape();
  }
  // In Three.js ShapeUtils, isClockWise(pts) === false means standard mathematical CCW (+Z normal).
  if (THREE.ShapeUtils.isClockWise(outer)) {
    outer.reverse();
  }

  const shape = new THREE.Shape();
  shape.moveTo(outer[0].x, outer[0].y);
  for (let i = 1; i < outer.length; i++) {
    shape.lineTo(outer[i].x, outer[i].y);
  }
  shape.closePath();

  for (const h of holes) {
    if (Array.isArray(h)) {
      const hPts = cleanLoop2D(h as readonly Vec2[]);
      if (hPts.length < 3) continue;
      if (!THREE.ShapeUtils.isClockWise(hPts)) {
        hPts.reverse();
      }
      const holePath = new THREE.Path();
      holePath.moveTo(hPts[0].x, hPts[0].y);
      for (let i = 1; i < hPts.length; i++) {
        holePath.lineTo(hPts[i].x, hPts[i].y);
      }
      holePath.closePath();
      shape.holes.push(holePath);
      continue;
    }

    const spec = h as HoleSpec2D;
    if (spec.kind === 'polygon') {
      const hPts = cleanLoop2D(spec.points);
      if (hPts.length < 3) continue;
      if (!THREE.ShapeUtils.isClockWise(hPts)) {
        hPts.reverse();
      }
      const holePath = new THREE.Path();
      holePath.moveTo(hPts[0].x, hPts[0].y);
      for (let i = 1; i < hPts.length; i++) {
        holePath.lineTo(hPts[i].x, hPts[i].y);
      }
      holePath.closePath();
      shape.holes.push(holePath);
    } else if (spec.kind === 'circle') {
      if (spec.radius <= 1e-5) continue;
      const holePath = new THREE.Path();
      holePath.absarc(spec.cx, spec.cy, spec.radius, 0, Math.PI * 2, true);
      shape.holes.push(holePath);
    } else if (spec.kind === 'roundRect') {
      if (spec.width <= 1e-4 || spec.height <= 1e-4) continue;
      const tmp = new THREE.Path();
      appendRoundedRectPath(tmp, spec.x, spec.y, spec.width, spec.height, spec.radius);
      const sampled = cleanLoop2D(tmp.getPoints(spec.segments ?? 4).map((p) => [p.x, p.y] as const));
      if (sampled.length < 3) continue;
      if (!THREE.ShapeUtils.isClockWise(sampled)) sampled.reverse();
      const holePath = new THREE.Path();
      holePath.moveTo(sampled[0].x, sampled[0].y);
      for (let i = 1; i < sampled.length; i++) holePath.lineTo(sampled[i].x, sampled[i].y);
      holePath.closePath();
      shape.holes.push(holePath);
    }
  }

  return shape;
}

/**
 * Builds an exact right-handed 3D plane basis `(uAxis x vAxis = normal)` from an ordered 3D contour.
 */
export function computePlaneBasisFromContour3D(
  pts: readonly Vec3[],
  hintOutward?: Vec3
): PlaneBasis3D | null {
  if (pts.length < 3) return null;
  let nx = 0, ny = 0, nz = 0;
  let ox = 0, oy = 0, oz = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    nx += (a[1] - b[1]) * (a[2] + b[2]);
    ny += (a[2] - b[2]) * (a[0] + b[0]);
    nz += (a[0] - b[0]) * (a[1] + b[1]);
    ox += a[0];
    oy += a[1];
    oz += a[2];
  }
  const nLen = Math.hypot(nx, ny, nz);
  if (nLen < 1e-10) return null;
  nx /= nLen; ny /= nLen; nz /= nLen;

  if (hintOutward) {
    const dot = nx * hintOutward[0] + ny * hintOutward[1] + nz * hintOutward[2];
    if (dot < 0) {
      nx = -nx; ny = -ny; nz = -nz;
    }
  }

  // Choose stable tangent uAxis perpendicular to normal
  let rx = 0, ry = 1, rz = 0;
  if (Math.abs(ny) > 0.9) {
    rx = 1; ry = 0; rz = 0;
  }
  // u = refUp x n
  let ux = ry * nz - rz * ny;
  let uy = rz * nx - rx * nz;
  let uz = rx * ny - ry * nx;
  const uLen = Math.hypot(ux, uy, uz) || 1;
  ux /= uLen; uy /= uLen; uz /= uLen;

  // v = n x u (so u x v = +n, det([u, v, n]) = +1)
  const vx = ny * uz - nz * uy;
  const vy = nz * ux - nx * uz;
  const vz = nx * uy - ny * ux;

  const invN = 1 / pts.length;
  return {
    origin: [ox * invN, oy * invN, oz * invN],
    uAxis: [ux, uy, uz],
    vAxis: [vx, vy, vz],
    normal: [nx, ny, nz],
  };
}

export function makePlaneBasis3D(origin: Vec3, uDir: Vec3, vDirHint: Vec3): PlaneBasis3D {
  const uLen = Math.hypot(uDir[0], uDir[1], uDir[2]) || 1;
  const ux = uDir[0] / uLen, uy = uDir[1] / uLen, uz = uDir[2] / uLen;
  // n = u x vHint
  let nx = uy * vDirHint[2] - uz * vDirHint[1];
  let ny = uz * vDirHint[0] - ux * vDirHint[2];
  let nz = ux * vDirHint[1] - uy * vDirHint[0];
  const nLen = Math.hypot(nx, ny, nz) || 1;
  nx /= nLen; ny /= nLen; nz /= nLen;
  // v = n x u
  const vx = ny * uz - nz * uy;
  const vy = nz * ux - nx * uz;
  const vz = nx * uy - ny * ux;
  return {
    origin,
    uAxis: [ux, uy, uz],
    vAxis: [vx, vy, vz],
    normal: [nx, ny, nz],
  };
}

function bakeCrispFlatNormals(rawGeo: THREE.BufferGeometry): THREE.BufferGeometry {
  const nonIdx = rawGeo.index ? rawGeo.toNonIndexed() : rawGeo.clone();
  if (nonIdx !== rawGeo) rawGeo.dispose();

  const pos = nonIdx.attributes.position as THREE.BufferAttribute | undefined;
  if (!pos || pos.count < 3) return nonIdx;
  const uv = nonIdx.attributes.uv as THREE.BufferAttribute | undefined;

  const outPos: number[] = [];
  const outNrm: number[] = [];
  const outUv: number[] | null = uv ? [] : null;

  for (let i = 0; i + 2 < pos.count; i += 3) {
    const ax = pos.getX(i), ay = pos.getY(i), az = pos.getZ(i);
    const bx = pos.getX(i + 1), by = pos.getY(i + 1), bz = pos.getZ(i + 1);
    const cx = pos.getX(i + 2), cy = pos.getY(i + 2), cz = pos.getZ(i + 2);
    const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
    const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
    let nx = e1y * e2z - e1z * e2y;
    let ny = e1z * e2x - e1x * e2z;
    let nz = e1x * e2y - e1y * e2x;
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-11 || !Number.isFinite(len)) continue;
    nx /= len; ny /= len; nz /= len;
    outPos.push(ax, ay, az, bx, by, bz, cx, cy, cz);
    outNrm.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
    if (outUv && uv) {
      outUv.push(
        uv.getX(i), uv.getY(i),
        uv.getX(i + 1), uv.getY(i + 1),
        uv.getX(i + 2), uv.getY(i + 2)
      );
    }
  }

  nonIdx.dispose();
  const clean = new THREE.BufferGeometry();
  clean.setAttribute('position', new THREE.Float32BufferAttribute(outPos, 3));
  clean.setAttribute('normal', new THREE.Float32BufferAttribute(outNrm, 3));
  if (outUv) {
    clean.setAttribute('uv', new THREE.Float32BufferAttribute(outUv, 2));
  }
  clean.computeBoundingBox();
  clean.computeBoundingSphere();
  return clean;
}

export interface TriVertLocal {
  x: number;
  y: number;
  z: number;
  u: number;
  v: number;
}

export type Triangle3D = readonly [Vec3, Vec3, Vec3];
export type CoordAxis = 'x' | 'y' | 'z' | 'u' | 'v';
type TriLocal = [TriVertLocal, TriVertLocal, TriVertLocal];
type SliceVertex = TriVertLocal | Vec3;
type SliceTriangle<V extends SliceVertex> = [V, V, V];

export interface TriangleSlicePartition<T> {
  /** Triangles wholly on the negative side of the exact coordinate plane. */
  negative: T[];
  /** Triangles lying in the plane. */
  on: T[];
  /** Triangles wholly on the positive side of the exact coordinate plane. */
  positive: T[];
  /** Every output triangle exactly once, including split pieces and coplanar triangles. */
  all: T[];
}

function isVec3Tuple(p: SliceVertex): p is Vec3 {
  return Array.isArray(p);
}

function vertexCoords(p: SliceVertex): [number, number, number] {
  return isVec3Tuple(p) ? [p[0], p[1], p[2]] : [p.x, p.y, p.z];
}

function sliceCoord(p: SliceVertex, axis: CoordAxis): number {
  if (axis === 'u') return (p as TriVertLocal).x;
  if (axis === 'v') return (p as TriVertLocal).y;
  return vertexCoords(p)[axis === 'x' ? 0 : axis === 'y' ? 1 : 2];
}

function copyWithSliceCoord<V extends SliceVertex>(p: V, axis: CoordAxis, value: number): V {
  if (isVec3Tuple(p)) {
    const out = [p[0], p[1], p[2]] as [number, number, number];
    out[axis === 'x' ? 0 : axis === 'y' ? 1 : 2] = value;
    return out as unknown as V;
  }
  const out = { ...(p as TriVertLocal) };
  if (axis === 'u') out.x = value;
  else if (axis === 'v') out.y = value;
  else out[axis] = value;
  return out as V;
}

function lerpSliceVertex<V extends SliceVertex>(a: V, b: V, t: number, axis: CoordAxis, planeCoord: number): V {
  let out: V;
  if (isVec3Tuple(a) && isVec3Tuple(b)) {
    out = [
      a[0] + (b[0] - a[0]) * t,
      a[1] + (b[1] - a[1]) * t,
      a[2] + (b[2] - a[2]) * t,
    ] as unknown as V;
  } else {
    const av = a as TriVertLocal;
    const bv = b as TriVertLocal;
    out = {
      x: av.x + (bv.x - av.x) * t,
      y: av.y + (bv.y - av.y) * t,
      z: av.z + (bv.z - av.z) * t,
      u: av.u + (bv.u - av.u) * t,
      v: av.v + (bv.v - av.v) * t,
    } as V;
  }
  return copyWithSliceCoord(out, axis, planeCoord);
}

function sliceVertexKey(p: SliceVertex): string {
  const [x, y, z] = vertexCoords(p);
  return isVec3Tuple(p)
    ? `${x},${y},${z}`
    : `${x},${y},${z},${p.u},${p.v}`;
}

/**
 * Slices arbitrary 3D triangles at an exact X/Y/Z coordinate plane. The `u`/`v`
 * aliases address local extrusion X/Y and are retained for sheet-metal bends.
 * Intersections are canonicalized per undirected edge, so reversed neighboring
 * triangles receive bit-identical seam vertices rather than reciprocal-lerp drift.
 */
export function sliceTrianglesAtCoord<V extends SliceVertex>(
  tris: readonly (readonly [V, V, V])[],
  axis: CoordAxis,
  planeCoord: number,
): TriangleSlicePartition<SliceTriangle<V>> {
  const eps = 1e-9;
  const out: TriangleSlicePartition<SliceTriangle<V>> = { negative: [], on: [], positive: [], all: [] };
  const intersections = new Map<string, V>();

  const signedDistance = (p: V) => sliceCoord(p, axis) - planeCoord;
  const snap = (p: V): V => Math.abs(signedDistance(p)) <= eps ? copyWithSliceCoord(p, axis, planeCoord) : p;
  const intersection = (a: V, b: V): V => {
    const ka = sliceVertexKey(a);
    const kb = sliceVertexKey(b);
    const swap = ka > kb;
    const lo = swap ? b : a;
    const hi = swap ? a : b;
    const key = swap ? `${kb}|${ka}` : `${ka}|${kb}`;
    const cached = intersections.get(key);
    if (cached !== undefined) return cached;
    const dl = signedDistance(lo);
    const dh = signedDistance(hi);
    const t = dl / (dl - dh);
    const point = lerpSliceVertex(lo, hi, t, axis, planeCoord);
    intersections.set(key, point);
    return point;
  };

  const emit = (tri: SliceTriangle<V>): void => {
    const clean = tri.map(snap) as SliceTriangle<V>;
    const d = clean.map(signedDistance);
    const hasNeg = d.some((v) => v < -eps);
    const hasPos = d.some((v) => v > eps);
    if (hasNeg && hasPos) throw new Error('sliceTrianglesAtCoord: internal clipped triangle still straddles plane');
    const [a, b, c] = clean.map(vertexCoords);
    const abx = b[0] - a[0], aby = b[1] - a[1], abz = b[2] - a[2];
    const acx = c[0] - a[0], acy = c[1] - a[1], acz = c[2] - a[2];
    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;
    if (nx * nx + ny * ny + nz * nz < 1e-20) return;
    const bucket = !hasNeg && !hasPos ? out.on : hasNeg ? out.negative : out.positive;
    bucket.push(clean);
    out.all.push(clean);
  };

  const clip = (tri: readonly [V, V, V], keepPositive: boolean): void => {
    const polygon: V[] = [];
    for (let i = 0; i < 3; i++) {
      const a = tri[i];
      const b = tri[(i + 1) % 3];
      const da = signedDistance(a);
      const db = signedDistance(b);
      const aInside = keepPositive ? da >= -eps : da <= eps;
      const bInside = keepPositive ? db >= -eps : db <= eps;
      if (aInside) polygon.push(snap(a));
      if ((da > eps && db < -eps) || (da < -eps && db > eps)) {
        polygon.push(intersection(a, b));
      } else if (aInside !== bInside && Math.abs(db) > eps && Math.abs(da) > eps) {
        polygon.push(intersection(a, b));
      }
    }
    for (let i = 1; i + 1 < polygon.length; i++) {
      emit([polygon[0], polygon[i], polygon[i + 1]]);
    }
  };

  for (const source of tris) {
    const tri = source.map(snap) as SliceTriangle<V>;
    const d = tri.map(signedDistance);
    const hasNeg = d.some((v) => v < -eps);
    const hasPos = d.some((v) => v > eps);
    if (!hasNeg || !hasPos) {
      emit(tri);
      continue;
    }
    clip(tri, false);
    clip(tri, true);
  }

  return out;
}

/**
 * Applies an exact sheet-metal brake-press cylindrical bend in local extrusion space `(x=u, y=v, z=w)`
 * before transforming into 3D world space, subdividing straddling triangles across the bend arc so
 * both caps and side walls stay watertight 2-manifold with constant sheet gauge thickness.
 */
function applySheetMetalBendLocal(
  rawGeo: THREE.BufferGeometry,
  totalT: number,
  bend: SheetMetalBendSpec,
): THREE.BufferGeometry {
  const clampedDeg = Math.max(-135, Math.min(135, bend.angleDeg));
  const theta = (clampedDeg * Math.PI) / 180;
  const alpha = Math.abs(theta);
  if (alpha < 1e-3) return rawGeo;

  const sigma = theta >= 0 ? 1 : -1;
  const axis: 'u' | 'v' = bend.axis ?? 'u';
  const s0 = bend.offsetM ?? 0;
  const R = Math.max(totalT * 0.85, bend.radiusM ?? Math.max(0.028, totalT * 1.25));
  const arcLen = R * alpha;
  const arcSteps = Math.max(4, Math.min(12, Math.ceil(Math.abs(clampedDeg) / 10)));

  const nonIdx = rawGeo.index ? rawGeo.toNonIndexed() : rawGeo;
  if (nonIdx !== rawGeo) rawGeo.dispose();

  const pos = nonIdx.attributes.position as THREE.BufferAttribute | undefined;
  if (!pos || pos.count < 3) return nonIdx;
  const uv = nonIdx.attributes.uv as THREE.BufferAttribute | undefined;

  let tris: TriLocal[] = [];
  for (let i = 0; i + 2 < pos.count; i += 3) {
    const v0: TriVertLocal = {
      x: pos.getX(i), y: pos.getY(i), z: pos.getZ(i),
      u: uv ? uv.getX(i) : 0, v: uv ? uv.getY(i) : 0,
    };
    const v1: TriVertLocal = {
      x: pos.getX(i + 1), y: pos.getY(i + 1), z: pos.getZ(i + 1),
      u: uv ? uv.getX(i + 1) : 0, v: uv ? uv.getY(i + 1) : 0,
    };
    const v2: TriVertLocal = {
      x: pos.getX(i + 2), y: pos.getY(i + 2), z: pos.getZ(i + 2),
      u: uv ? uv.getX(i + 2) : 0, v: uv ? uv.getY(i + 2) : 0,
    };
    tris.push([v0, v1, v2]);
  }
  nonIdx.dispose();

  for (let k = 0; k <= arcSteps; k++) {
    const planeS = s0 + (arcLen * k) / arcSteps;
    tris = sliceTrianglesAtCoord(tris, axis, planeS).all;
  }

  const cosA = Math.cos(alpha);
  const sinA = Math.sin(alpha);

  const bendPoint = (pt: TriVertLocal): void => {
    const s = axis === 'u' ? pt.x : pt.y;
    const w = pt.z;
    if (s <= s0) return;

    let sPrime: number;
    let wPrime: number;
    const rEff = R - sigma * w;
    if (s <= s0 + arcLen) {
      const phi = (s - s0) / R;
      const sinP = Math.sin(phi);
      const cosP = Math.cos(phi);
      sPrime = s0 + rEff * sinP;
      wPrime = sigma * R * (1 - cosP) + w * cosP;
    } else {
      const ds = s - (s0 + arcLen);
      sPrime = s0 + rEff * sinA + ds * cosA;
      wPrime = sigma * R * (1 - cosA) + w * cosA + ds * sigma * sinA;
    }

    if (axis === 'u') pt.x = sPrime;
    else pt.y = sPrime;
    pt.z = wPrime;
  };

  const outPos = new Float32Array(tris.length * 9);
  const outUv = uv ? new Float32Array(tris.length * 6) : null;
  for (let t = 0; t < tris.length; t++) {
    const tri = tris[t]!;
    for (let k = 0; k < 3; k++) {
      const p = { ...tri[k]! };
      bendPoint(p);
      const b3 = t * 9 + k * 3;
      outPos[b3] = p.x;
      outPos[b3 + 1] = p.y;
      outPos[b3 + 2] = p.z;
      if (outUv) {
        const b2 = t * 6 + k * 2;
        outUv[b2] = p.u;
        outUv[b2 + 1] = p.v;
      }
    }
  }

  const bent = new THREE.BufferGeometry();
  bent.setAttribute('position', new THREE.BufferAttribute(outPos, 3));
  if (outUv) bent.setAttribute('uv', new THREE.BufferAttribute(outUv, 2));
  return bent;
}

/**
 * Extrudes a `THREE.Shape` (with optional `THREE.Path` holes) via `THREE.ExtrudeGeometry`
 * directly onto an arbitrary right-handed 3D plane basis `det([uAxis, vAxis, normal]) = +1`.
 *
 * - `'inward'` (default): outer cap sits flush at `z_local = 0` on `plane.origin`, extruding `-thicknessM` along `-plane.normal`.
 * - `'centered'`: centered symmetrically across `[-thicknessM/2, +thicknessM/2]`.
 * - `'outward'`: inner cap sits at `0`, extruding `+thicknessM` along `+plane.normal`.
 */
export function extrudeShapeOnPlane3D(
  shape: THREE.Shape,
  plane: PlaneBasis3D,
  thicknessM: number,
  opts?: ExtrudePlaneOptions
): THREE.BufferGeometry {
  const totalT = Math.max(0.002, thicknessM);
  const rawBevel = opts?.bevel ?? 0;
  const useBevel = rawBevel > 0.0004;
  const b = useBevel ? Math.min(rawBevel, totalT * 0.28) : 0;
  const coreDepth = Math.max(0.0008, totalT - b * 2);

  const rawGeo = new THREE.ExtrudeGeometry(shape, {
    depth: coreDepth,
    steps: 1,
    curveSegments: opts?.curveSegments ?? 8,
    bevelEnabled: useBevel,
    bevelThickness: b,
    bevelSize: b,
    bevelOffset: 0,
    bevelSegments: opts?.bevelSegments ?? 1,
  });

  const mode = opts?.offsetMode ?? 'inward';
  // With bevel=b, ExtrudeGeometry spans z in [-b, coreDepth + b] (total thickness = coreDepth + 2b = totalT).
  const zShift =
    mode === 'inward'
      ? -(coreDepth + b)
      : mode === 'centered'
        ? -coreDepth * 0.5
        : b;
  rawGeo.translate(0, 0, zShift);
  const localGeo =
    opts?.bend && Math.abs(opts.bend.angleDeg) >= 0.5
      ? applySheetMetalBendLocal(rawGeo, totalT, opts.bend)
      : rawGeo;

  const basisMat = new THREE.Matrix4().set(
    plane.uAxis[0], plane.vAxis[0], plane.normal[0], plane.origin[0],
    plane.uAxis[1], plane.vAxis[1], plane.normal[1], plane.origin[1],
    plane.uAxis[2], plane.vAxis[2], plane.normal[2], plane.origin[2],
    0, 0, 0, 1
  );
  localGeo.applyMatrix4(basisMat);

  return bakeCrispFlatNormals(localGeo);
}

/**
 * Projects a coplanar 3D polygon + optional 3D hole loops onto its exact tangent plane,
 * builds a `THREE.Shape` + `THREE.Path` holes, and extrudes a watertight 2-manifold solid via `THREE.ExtrudeGeometry`.
 */
export function extrudeCoplanarPolygon3D(
  outer3D: readonly Vec3[],
  holes3D: readonly (readonly Vec3[])[],
  thicknessM: number,
  opts?: ExtrudePlaneOptions & { hintOutward?: Vec3 }
): THREE.BufferGeometry {
  const plane = computePlaneBasisFromContour3D(outer3D, opts?.hintOutward);
  if (!plane) return new THREE.BufferGeometry();

  const project = (p: Vec3): Vec2 => {
    const dx = p[0] - plane.origin[0];
    const dy = p[1] - plane.origin[1];
    const dz = p[2] - plane.origin[2];
    return [
      dx * plane.uAxis[0] + dy * plane.uAxis[1] + dz * plane.uAxis[2],
      dx * plane.vAxis[0] + dy * plane.vAxis[1] + dz * plane.vAxis[2],
    ];
  };

  const shape = createShapeFromContours2D(
    outer3D.map(project),
    holes3D.map((h) => h.map(project))
  );
  return extrudeShapeOnPlane3D(shape, plane, thicknessM, opts);
}

/**
 * Triangulates a coplanar 3D outer contour + 3D hole loops via `THREE.Shape` + `THREE.Path` +
 * `ShapeUtils.triangulateShape`, preserving exact original 3D vertex coordinates so multi-plane
 * welded shells (`cadLoft.ts`) share bit-identical boundary seam vertices with zero T-junctions.
 */
export function triangulateCoplanarShapeToFaces3D(
  outer3D: readonly Vec3[],
  holes3D: readonly (readonly Vec3[])[] = [],
  hintOutward?: Vec3
): TriOrQuad3D[] {
  const plane = computePlaneBasisFromContour3D(outer3D, hintOutward);
  if (!plane) return [];

  const projectVec2 = (p: Vec3): THREE.Vector2 => {
    const dx = p[0] - plane.origin[0];
    const dy = p[1] - plane.origin[1];
    const dz = p[2] - plane.origin[2];
    return new THREE.Vector2(
      dx * plane.uAxis[0] + dy * plane.uAxis[1] + dz * plane.uAxis[2],
      dx * plane.vAxis[0] + dy * plane.vAxis[1] + dz * plane.vAxis[2]
    );
  };

  const outerPairs = outer3D.map((p3) => ({ p3, p2: projectVec2(p3) }));
  if (outerPairs.length < 3) return [];
  if (THREE.ShapeUtils.isClockWise(outerPairs.map((x) => x.p2))) {
    outerPairs.reverse();
  }

  const shape = new THREE.Shape(outerPairs.map((x) => x.p2));
  const holeVerts3D: Vec3[][] = [];
  const holeVerts2D: THREE.Vector2[][] = [];

  for (const h3 of holes3D) {
    if (h3.length < 3) continue;
    const hPairs = h3.map((p3) => ({ p3, p2: projectVec2(p3) }));
    if (!THREE.ShapeUtils.isClockWise(hPairs.map((x) => x.p2))) {
      hPairs.reverse();
    }
    const holePath = new THREE.Path(hPairs.map((x) => x.p2));
    holePath.closePath();
    shape.holes.push(holePath);
    holeVerts3D.push(hPairs.map((x) => x.p3));
    holeVerts2D.push(hPairs.map((x) => x.p2));
  }

  const contour2D = outerPairs.map((x) => x.p2);
  const facesIdx = THREE.ShapeUtils.triangulateShape(contour2D, holeVerts2D);

  const all3D: Vec3[] = outerPairs.map((x) => x.p3);
  const all2D: THREE.Vector2[] = [...contour2D];
  for (let i = 0; i < holeVerts3D.length; i++) {
    all3D.push(...holeVerts3D[i]);
    all2D.push(...holeVerts2D[i]);
  }

  const out: TriOrQuad3D[] = [];
  for (const [ia, ib, ic] of facesIdx) {
    const a2 = all2D[ia], b2 = all2D[ib], c2 = all2D[ic];
    const cross = (b2.x - a2.x) * (c2.y - a2.y) - (b2.y - a2.y) * (c2.x - a2.x);
    if (Math.abs(cross) < 1e-10) continue;
    if (cross > 0) {
      out.push([all3D[ia], all3D[ib], all3D[ic]]);
    } else {
      out.push([all3D[ia], all3D[ic], all3D[ib]]);
    }
  }
  return out;
}

export function buildExtrudedShapeMesh(
  name: string,
  shape: THREE.Shape,
  plane: PlaneBasis3D,
  thicknessM: number,
  mat: THREE.Material,
  opts?: ExtrudePlaneOptions
): THREE.Mesh {
  const geo = extrudeShapeOnPlane3D(shape, plane, thicknessM, opts);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = name;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}
