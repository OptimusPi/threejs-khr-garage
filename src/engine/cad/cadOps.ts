import * as THREE from 'three';
import { toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {
  buildLoftedCenterSolid,
  buildQuadShellMesh,
  mirrorFacesX,
  type ShellFace,
  type Vec3,
} from '../cadLoft';

export interface LoftSection {
  z: number;
  yBot: number;
  yTop: number;
  halfWBot: number;
  halfWTop: number;
}
import {
  buildExtrudedShapeMesh,
  createShapeFromContours2D,
  filletPolygon2D,
  makePlaneBasis3D,
  type ExtrudePlaneOptions,
  type HoleSpec2D,
  type PlaneBasis3D,
  type Vec2,
} from '../shapeCad';

export type { PlaneBasis3D, ShellFace, Vec2, Vec3 };
export {
  buildQuadShellMesh,
  createShapeFromContours2D,
  filletPolygon2D,
  makePlaneBasis3D,
  mirrorFacesX,
};

const _vA = new THREE.Vector3();
const _vB = new THREE.Vector3();
const _vC = new THREE.Vector3();
const _e1 = new THREE.Vector3();
const _e2 = new THREE.Vector3();
const _nrm = new THREE.Vector3();

/**
 * Generates deterministic world-scale triplanar / box UVs on any non-indexed or indexed
 * `BufferGeometry` based on each triangle's dominant face normal axis.
 * Guarantees procedural roughness/grime textures map with zero stretching across all CAD shells.
 */
export function applyBoxUVs(geometry: THREE.BufferGeometry, tileMeters = 0.55): THREE.BufferGeometry {
  const pos = geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
  if (!pos || pos.count < 3) return geometry;

  const invTile = 1 / Math.max(0.05, tileMeters);
  const uvs = new Float32Array(pos.count * 2);
  const idx = geometry.index;

  const writeVertexUv = (vi: number, ax: number, ay: number, az: number) => {
    const x = pos.getX(vi);
    const y = pos.getY(vi);
    const z = pos.getZ(vi);
    if (ax >= ay && ax >= az) {
      uvs[vi * 2] = z * invTile;
      uvs[vi * 2 + 1] = y * invTile;
    } else if (ay >= ax && ay >= az) {
      uvs[vi * 2] = x * invTile;
      uvs[vi * 2 + 1] = z * invTile;
    } else {
      uvs[vi * 2] = x * invTile;
      uvs[vi * 2 + 1] = y * invTile;
    }
  };

  const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);
  for (let t = 0; t < triCount; t++) {
    const i0 = idx ? idx.getX(t * 3) : t * 3;
    const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
    _vA.fromBufferAttribute(pos, i0);
    _vB.fromBufferAttribute(pos, i1);
    _vC.fromBufferAttribute(pos, i2);
    _e1.subVectors(_vB, _vA);
    _e2.subVectors(_vC, _vA);
    _nrm.crossVectors(_e1, _e2);
    const ax = Math.abs(_nrm.x);
    const ay = Math.abs(_nrm.y);
    const az = Math.abs(_nrm.z);
    writeVertexUv(i0, ax, ay, az);
    writeVertexUv(i1, ax, ay, az);
    writeVertexUv(i2, ax, ay, az);
  }

  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  return geometry;
}

/**
 * Computes non-indexed barycentric coordinates (`_cadBary`) and sharp-crease edge masks (`_cadEdge`)
 * so CAD materials can render an exact `1.0 px` `fwidth()` screen-space border along real 3D creases
 * and panel boundaries while hiding coplanar internal quad diagonals.
 */
export function applyCadCreaseAttributes(
  rawGeo: THREE.BufferGeometry,
  creaseDeg = 18,
): THREE.BufferGeometry {
  const geo = rawGeo.index ? rawGeo.toNonIndexed() : rawGeo;
  if (geo !== rawGeo) rawGeo.dispose();
  const pos = geo.getAttribute('position') as THREE.BufferAttribute | undefined;
  if (!pos || pos.count < 3) return geo;

  const triCount = Math.floor(pos.count / 3);
  const faceNormals = new Float32Array(triCount * 3);
  const vertKeys = new Array<string>(pos.count);
  const quant = (v: number): number => Math.round(v * 5000); // 0.2 mm spatial snap for edge adjacency

  for (let i = 0; i < pos.count; i++) {
    vertKeys[i] = `${quant(pos.getX(i))},${quant(pos.getY(i))},${quant(pos.getZ(i))}`;
  }

  const edgeTris = new Map<string, number[]>();
  const makeEdgeKey = (a: string, b: string): string => (a < b ? `${a}|${b}` : `${b}|${a}`);

  for (let t = 0; t < triCount; t++) {
    const i0 = t * 3;
    const i1 = i0 + 1;
    const i2 = i0 + 2;
    _vA.fromBufferAttribute(pos, i0);
    _vB.fromBufferAttribute(pos, i1);
    _vC.fromBufferAttribute(pos, i2);
    _e1.subVectors(_vB, _vA);
    _e2.subVectors(_vC, _vA);
    _nrm.crossVectors(_e1, _e2);
    const len = _nrm.length();
    if (len > 1e-10) {
      faceNormals[t * 3] = _nrm.x / len;
      faceNormals[t * 3 + 1] = _nrm.y / len;
      faceNormals[t * 3 + 2] = _nrm.z / len;
    }
    const k0 = vertKeys[i0]!;
    const k1 = vertKeys[i1]!;
    const k2 = vertKeys[i2]!;
    for (const ek of [makeEdgeKey(k1, k2), makeEdgeKey(k2, k0), makeEdgeKey(k0, k1)]) {
      const list = edgeTris.get(ek);
      if (list) list.push(t);
      else edgeTris.set(ek, [t]);
    }
  }

  const cosThresh = Math.cos(THREE.MathUtils.degToRad(creaseDeg));
  const isCreaseEdge = (t: number, ek: string): number => {
    const list = edgeTris.get(ek);
    if (!list || list.length !== 2) return 1; // open boundary or non-manifold seam
    const other = list[0] === t ? list[1]! : list[0]!;
    const dot =
      faceNormals[t * 3]! * faceNormals[other * 3]! +
      faceNormals[t * 3 + 1]! * faceNormals[other * 3 + 1]! +
      faceNormals[t * 3 + 2]! * faceNormals[other * 3 + 2]!;
    return dot < cosThresh ? 1 : 0;
  };

  const bary = new Float32Array(pos.count * 3);
  const edgeMask = new Float32Array(pos.count * 3);

  for (let t = 0; t < triCount; t++) {
    const i0 = t * 3;
    const i1 = i0 + 1;
    const i2 = i0 + 2;
    const k0 = vertKeys[i0]!;
    const k1 = vertKeys[i1]!;
    const k2 = vertKeys[i2]!;
    // Edge m0 is opposite v0 (k1-k2, where bary.x == 0); m1 opposite v1 (k2-k0); m2 opposite v2 (k0-k1)
    const m0 = isCreaseEdge(t, makeEdgeKey(k1, k2));
    const m1 = isCreaseEdge(t, makeEdgeKey(k2, k0));
    const m2 = isCreaseEdge(t, makeEdgeKey(k0, k1));

    bary[i0 * 3] = 1; bary[i0 * 3 + 1] = 0; bary[i0 * 3 + 2] = 0;
    bary[i1 * 3] = 0; bary[i1 * 3 + 1] = 1; bary[i1 * 3 + 2] = 0;
    bary[i2 * 3] = 0; bary[i2 * 3 + 1] = 0; bary[i2 * 3 + 2] = 1;

    for (const vi of [i0, i1, i2]) {
      edgeMask[vi * 3] = m0;
      edgeMask[vi * 3 + 1] = m1;
      edgeMask[vi * 3 + 2] = m2;
    }
  }

  geo.setAttribute('_cadBary', new THREE.BufferAttribute(bary, 3));
  geo.setAttribute('_cadEdge', new THREE.BufferAttribute(edgeMask, 3));
  return geo;
}

export interface FinalizeGeometryOptions {
  /** Crisp faceted flat shading (default `true`); when `false`, computes creased smooth normals via Three.js `toCreasedNormals`. */
  flatShading?: boolean;
  /** Crease angle threshold in degrees when `flatShading` is `false` (default `38°`). */
  creaseDeg?: number;
  /** World-space UV tile size in meters (default `0.55`). */
  uvTileM?: number;
  /** Optional translation into a local pivot coordinate frame. */
  translate?: Vec3;
  /** Recompute UVs even if an existing `uv` attribute is present. */
  forceBoxUVs?: boolean;
}

/**
 * Standard Three.js CAD geometry finisher:
 * - Translates into pivot frame if requested
 * - Generates flat non-indexed face normals (flat mode) or `BufferGeometryUtils.toCreasedNormals` (smooth mode)
 * - Guarantees clean box UVs for Bayer roughness/grime textures
 * - Recomputes bounding box & bounding sphere
 */
export function finalizeGeometry(
  rawGeo: THREE.BufferGeometry,
  opts: FinalizeGeometryOptions = {},
): THREE.BufferGeometry {
  const flatShading = opts.flatShading ?? true;
  const creaseDeg = opts.creaseDeg ?? 38;
  const uvTileM = opts.uvTileM ?? 0.55;

  let geo: THREE.BufferGeometry;
  if (flatShading) {
    geo = rawGeo.index ? rawGeo.toNonIndexed() : rawGeo;
    if (geo !== rawGeo) rawGeo.dispose();
    if (opts.translate && (opts.translate[0] !== 0 || opts.translate[1] !== 0 || opts.translate[2] !== 0)) {
      geo.translate(opts.translate[0], opts.translate[1], opts.translate[2]);
    }
    geo.computeVertexNormals();
  } else {
    if (opts.translate && (opts.translate[0] !== 0 || opts.translate[1] !== 0 || opts.translate[2] !== 0)) {
      rawGeo.translate(opts.translate[0], opts.translate[1], opts.translate[2]);
    }
    const creased = toCreasedNormals(rawGeo, THREE.MathUtils.degToRad(creaseDeg));
    if (creased !== rawGeo) rawGeo.dispose();
    geo = creased;
  }

  if (opts.forceBoxUVs || !geo.getAttribute('uv')) {
    applyBoxUVs(geo, uvTileM);
  }
  geo = applyCadCreaseAttributes(geo, 18);
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

/** Standard CAD box mesh with box UVs and shadow flags. */
export function boxPart(
  name: string,
  size: [number, number, number],
  pos: [number, number, number],
  material: THREE.Material,
  flatShading = true,
): THREE.Mesh {
  const geo = finalizeGeometry(new THREE.BoxGeometry(size[0], size[1], size[2]), {
    flatShading,
    forceBoxUVs: true,
  });
  const mesh = new THREE.Mesh(geo, material);
  mesh.name = name;
  mesh.position.set(pos[0], pos[1], pos[2]);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

/** Standard KHR socket / IK anchor empty `THREE.Object3D`. */
export function makeSocket(name: string, pos: readonly [number, number, number]): THREE.Object3D {
  const o = new THREE.Object3D();
  o.name = name;
  o.position.set(pos[0], pos[1], pos[2]);
  return o;
}

/** Standard 2D polygon extrusion on any `PlaneBasis3D` with optional corner fillet & UVs. */
export function extrudeProfile(
  name: string,
  outer: readonly Vec2[],
  holes: readonly (readonly Vec2[] | HoleSpec2D)[],
  basis: PlaneBasis3D,
  depthM: number,
  material: THREE.Material,
  opts?: ExtrudePlaneOptions & { cornerRadiusM?: number; cornerSegs?: number; flatShading?: boolean },
): THREE.Mesh {
  const contour =
    opts?.cornerRadiusM && opts.cornerRadiusM > 1e-4
      ? filletPolygon2D(outer, opts.cornerRadiusM, opts.cornerSegs ?? 2)
      : outer;
  const shape = createShapeFromContours2D(contour, holes);
  const mesh = buildExtrudedShapeMesh(name, shape, basis, depthM, material, opts);
  mesh.geometry = finalizeGeometry(mesh.geometry, {
    flatShading: opts?.flatShading ?? true,
    forceBoxUVs: true,
  });
  return mesh;
}

/** Extrudes a centered, filleted rectangular plate on the XY plane along +Z. */
export function filletedPlate(
  name: string,
  size: [number, number, number],
  pos: [number, number, number],
  material: THREE.Material,
  filletFrac = 0.18,
  flatShading = true,
): THREE.Mesh {
  const [w, h, d] = size;
  const hw = w * 0.5;
  const hh = h * 0.5;
  const r = Math.min(hw, hh) * THREE.MathUtils.clamp(filletFrac, 0.02, 0.45);
  return extrudeProfile(
    name,
    [
      [-hw, -hh],
      [hw, -hh],
      [hw, hh],
      [-hw, hh],
    ],
    [],
    makePlaneBasis3D([pos[0], pos[1], pos[2]], [1, 0, 0], [0, 1, 0]),
    d,
    material,
    { offsetMode: 'centered', cornerRadiusM: r, cornerSegs: 2, flatShading },
  );
}

/** Standard lofted solid between two symmetric rectangular/trapezoidal cross-sections along Z. */
export function loftSections(
  name: string,
  rear: LoftSection,
  front: LoftSection,
  material: THREE.Material,
  flatShading = true,
): THREE.Mesh {
  const mesh = buildLoftedCenterSolid(name, rear, front, material);
  mesh.geometry = finalizeGeometry(mesh.geometry, {
    flatShading,
    forceBoxUVs: true,
  });
  return mesh;
}

/** Standard quad-shell panel mesh with box UVs and shading finalization. */
export function quadShellPart(
  name: string,
  faces: readonly ShellFace[],
  thicknessM: number,
  material: THREE.Material,
  role = 'static_part',
  flatShading = true,
): THREE.Mesh {
  const mesh = buildQuadShellMesh(name, faces, thicknessM, material, role);
  mesh.geometry = finalizeGeometry(mesh.geometry, {
    flatShading,
    forceBoxUVs: true,
  });
  return mesh;
}

/** Standard revolved solid using Three.js `LatheGeometry` (around Y axis). */
export function revolvePart(
  name: string,
  profile2D: readonly Vec2[],
  segments: number,
  material: THREE.Material,
  flatShading = true,
): THREE.Mesh {
  const pts = profile2D.map(([r, y]) => new THREE.Vector2(Math.max(0, r), y));
  const geo = finalizeGeometry(new THREE.LatheGeometry(pts, Math.max(6, Math.round(segments))), {
    flatShading,
    forceBoxUVs: true,
  });
  const mesh = new THREE.Mesh(geo, material);
  mesh.name = name;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

/** Standard cylindrical / tubular rail swept along 3D points using Three.js `TubeGeometry`. */
export function sweepPipe(
  name: string,
  points: readonly Vec3[],
  radius: number,
  material: THREE.Material,
  opts?: { tubularSegments?: number; radialSegments?: number; flatShading?: boolean },
): THREE.Mesh {
  const curve = new THREE.CatmullRomCurve3(points.map(([x, y, z]) => new THREE.Vector3(x, y, z)));
  const geo = finalizeGeometry(
    new THREE.TubeGeometry(curve, opts?.tubularSegments ?? 12, radius, opts?.radialSegments ?? 8, false),
    { flatShading: opts?.flatShading ?? true, forceBoxUVs: true },
  );
  const mesh = new THREE.Mesh(geo, material);
  mesh.name = name;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

/**
 * Live flat-vs-smooth shading toggle for any built vehicle rig (rebuilds normals in place
 * using Three.js `toCreasedNormals` vs flat non-indexed normals and updates `material.flatShading`).
 */
export function applyShadingToObject(root: THREE.Object3D, flatShading: boolean, creaseDeg = 38): void {
  const visitedMats = new Set<THREE.Material>();
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const mat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
    if (!mat) return;
    if (mat.name === 'Mat_Glass' || mat.name === 'Mat_MirrorPlane') return;

    if (!visitedMats.has(mat)) {
      visitedMats.add(mat);
      if ('flatShading' in mat) {
        const std = mat as THREE.MeshStandardMaterial;
        if (std.flatShading !== flatShading) {
          std.flatShading = flatShading;
          std.needsUpdate = true;
        }
      }
    }

    if (obj.geometry instanceof THREE.BufferGeometry && obj.geometry.getAttribute('position')) {
      const nextGeo = finalizeGeometry(obj.geometry.clone(), {
        flatShading,
        creaseDeg,
        forceBoxUVs: !obj.geometry.getAttribute('uv'),
      });
      const oldGeo = obj.geometry;
      obj.geometry = nextGeo;
      oldGeo.dispose();
    }
  });
}
