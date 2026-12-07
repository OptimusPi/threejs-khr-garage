import * as THREE from 'three';
import type { ChassisColliderBox, MassSummary } from './vehicleSpecs';

export interface PartMassItem {
  massKg: number;
  center: [number, number, number];
  articulated?: boolean;
  name?: string;
}

export interface MeshMassProperties {
  center: [number, number, number];
  massKg: number;
  volumeM3: number;
  areaM2: number;
  closedMeshCount: number;
  openMeshCount: number;
}

export interface MassIntegrationOptions {
  /** Physical thickness used only for open paper-shell surfaces. */
  shellThicknessM?: number;
  /** Common material density used to combine solid and open-shell submeshes. */
  densityKgPerM3?: number;
}

const MIN_COLLIDER_EXTENT_M = 1e-4;

export function disposeObjectTree(obj: THREE.Object3D | null): void {
  if (!obj) return;
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();
  const collectTex = (val: unknown): void => {
    if (val instanceof THREE.Texture) textures.add(val);
    else if (Array.isArray(val)) val.forEach(collectTex);
    else if (val && typeof val === 'object' && 'value' in val) collectTex((val as { value: unknown }).value);
  };
  obj.traverse((child) => {
    const renderable = child as THREE.Mesh;
    if (renderable.geometry instanceof THREE.BufferGeometry) geometries.add(renderable.geometry);
    const childMaterials = Array.isArray(renderable.material) ? renderable.material : [renderable.material];
    for (const material of childMaterials) {
      if (!(material instanceof THREE.Material)) continue;
      materials.add(material);
      for (const value of Object.values(material)) collectTex(value);
      if ('uniforms' in material && material.uniforms && typeof material.uniforms === 'object') {
        for (const u of Object.values(material.uniforms as Record<string, unknown>)) collectTex(u);
      }
    }
  });
  textures.forEach((texture) => {
    if (texture.userData?.sharedWheelCache === true || texture.userData?.sharedCadCache === true) return;
    texture.dispose();
  });
  materials.forEach((material) => material.dispose());
  geometries.forEach((geometry) => geometry.dispose());
}

export function computeCompositeMass(parts: readonly PartMassItem[]): MassSummary {
  if (parts.length === 0) throw new Error('computeCompositeMass: vehicle has no mass parts');

  const clampWarnings: string[] = [];
  const resolved = parts.map((part, index) => {
    const label = part.name ?? `part ${index + 1}`;
    if (!Number.isFinite(part.massKg)) throw new Error(`computeCompositeMass: ${label} has non-finite mass`);
    if (!part.center.every(Number.isFinite)) throw new Error(`computeCompositeMass: ${label} has a non-finite center`);
    const massKg = Math.max(0.05, part.massKg);
    if (massKg !== part.massKg) clampWarnings.push(`${label}: mass clamped from ${part.massKg} kg to ${massKg} kg`);
    return { ...part, massKg };
  });

  const totalMass = resolved.reduce((sum, part) => sum + part.massKg, 0);
  const nonArticulated = resolved.filter((part) => !part.articulated);
  const bodyParts = nonArticulated.length > 0 ? nonArticulated : resolved;
  const bodyMass = bodyParts.reduce((sum, part) => sum + part.massKg, 0);
  const chassisMass = Math.max(50, nonArticulated.length > 0 ? bodyMass : totalMass);
  if (nonArticulated.length > 0 && chassisMass !== bodyMass) {
    clampWarnings.push(`Chassis: mass clamped from ${bodyMass} kg to ${chassisMass} kg`);
  }
  if (!Number.isFinite(totalMass) || !Number.isFinite(chassisMass) || totalMass <= 0 || chassisMass <= 0) {
    throw new Error('computeCompositeMass: vehicle has no finite positive-mass parts');
  }

  const center: [number, number, number] = [0, 0, 0];
  for (const part of bodyParts) {
    for (let axis = 0; axis < 3; axis++) center[axis] += part.massKg * part.center[axis];
  }
  for (let axis = 0; axis < 3; axis++) center[axis] /= bodyMass;

  return {
    totalMassKg: totalMass,
    chassisMassKg: chassisMass,
    centerOfMass: center,
    ...(clampWarnings.length > 0 ? { clampWarnings } : {}),
  };
}

function triangleIndices(geometry: THREE.BufferGeometry): { index: THREE.BufferAttribute | null; count: number } {
  const position = geometry.attributes.position;
  const index = geometry.index ?? null;
  return { index, count: Math.floor((index?.count ?? position?.count ?? 0) / 3) * 3 };
}

function isClosedTriangleMesh(geometry: THREE.BufferGeometry): boolean {
  const position = geometry.attributes.position as THREE.BufferAttribute | undefined;
  if (!position) return false;
  const { index, count } = triangleIndices(geometry);
  if (count === 0) return false;

  const vertexIds = new Map<string, number>();
  const edgeUse = new Map<string, { count: number; directionSum: number }>();
  let nextVertexId = 0;
  const ids = new Int32Array(count);

  for (let i = 0; i < count; i++) {
    const sourceIndex = index ? index.getX(i) : i;
    const key = `${position.getX(sourceIndex)},${position.getY(sourceIndex)},${position.getZ(sourceIndex)}`;
    let id = vertexIds.get(key);
    if (id === undefined) {
      id = nextVertexId++;
      vertexIds.set(key, id);
    }
    ids[i] = id;
  }

  for (let i = 0; i < count; i += 3) {
    if (ids[i] === ids[i + 1] || ids[i] === ids[i + 2] || ids[i + 1] === ids[i + 2]) continue;
    for (const [a, b] of [[ids[i], ids[i + 1]], [ids[i + 1], ids[i + 2]], [ids[i + 2], ids[i]]]) {
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      const use = edgeUse.get(key) ?? { count: 0, directionSum: 0 };
      use.count++;
      use.directionSum += a < b ? 1 : -1;
      edgeUse.set(key, use);
    }
  }
  return edgeUse.size > 0 && Array.from(edgeUse.values()).every(({ count, directionSum }) => count === 2 && directionSum === 0);
}

/**
 * Integrates each mesh in `root` local space. Closed, consistently wound solids use signed tetrahedron
 * volume and first moments after the complete affine world transform. Open panels
 * use exact triangle area/centroids and an explicit shell-thickness mass model.
 */
export function integrateObjectMassProperties(
  obj: THREE.Object3D,
  root: THREE.Object3D,
  options: MassIntegrationOptions = {}
): MeshMassProperties | null {
  const shellThicknessM = options.shellThicknessM ?? 0.02;
  const densityKgPerM3 = options.densityKgPerM3 ?? 1;
  if (!Number.isFinite(shellThicknessM) || shellThicknessM <= 0) {
    throw new Error('integrateObjectMassProperties: shellThicknessM must be finite and positive');
  }
  if (!Number.isFinite(densityKgPerM3) || densityKgPerM3 <= 0) {
    throw new Error('integrateObjectMassProperties: densityKgPerM3 must be finite and positive');
  }

  root.updateWorldMatrix(true, true);
  const invRoot = root.matrixWorld.clone().invert();
  const relative = new THREE.Matrix4();
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const ab = new THREE.Vector3(), ac = new THREE.Vector3(), cross = new THREE.Vector3();

  let integratedMass = 0;
  let volumeM3 = 0;
  let areaM2 = 0;
  let closedMeshCount = 0;
  let openMeshCount = 0;
  const weightedCenter = new THREE.Vector3();

  obj.traverse((child) => {
    if (!(child instanceof THREE.Mesh) || !child.geometry) return;
    const position = child.geometry.attributes.position as THREE.BufferAttribute | undefined;
    if (!position || position.count < 3) return;
    const { index, count } = triangleIndices(child.geometry);
    if (count === 0) return;
    relative.multiplyMatrices(invRoot, child.matrixWorld);

    const closed = isClosedTriangleMesh(child.geometry);
    let signedVolume6 = 0;
    let signedVolume = 0;
    const volumeMoment = new THREE.Vector3();
    let area = 0;
    const areaMoment = new THREE.Vector3();

    for (let i = 0; i < count; i += 3) {
      const ia = index ? index.getX(i) : i;
      const ib = index ? index.getX(i + 1) : i + 1;
      const ic = index ? index.getX(i + 2) : i + 2;
      for (const vertexIndex of [ia, ib, ic]) {
        if (!Number.isFinite(position.getX(vertexIndex)) || !Number.isFinite(position.getY(vertexIndex)) || !Number.isFinite(position.getZ(vertexIndex))) {
          throw new Error(`integrateObjectMassProperties: mesh "${child.name || child.uuid}" has a non-finite vertex at index ${vertexIndex}`);
        }
      }
      a.fromBufferAttribute(position, ia).applyMatrix4(relative);
      b.fromBufferAttribute(position, ib).applyMatrix4(relative);
      c.fromBufferAttribute(position, ic).applyMatrix4(relative);

      cross.crossVectors(b, c);
      const tetra6 = a.dot(cross);
      signedVolume6 += tetra6;
      volumeMoment.x += tetra6 * (a.x + b.x + c.x) / 4;
      volumeMoment.y += tetra6 * (a.y + b.y + c.y) / 4;
      volumeMoment.z += tetra6 * (a.z + b.z + c.z) / 4;

      ab.subVectors(b, a);
      ac.subVectors(c, a);
      cross.crossVectors(ab, ac);
      const triangleArea = cross.length() * 0.5;
      area += triangleArea;
      areaMoment.x += triangleArea * (a.x + b.x + c.x) / 3;
      areaMoment.y += triangleArea * (a.y + b.y + c.y) / 3;
      areaMoment.z += triangleArea * (a.z + b.z + c.z) / 3;
    }

    signedVolume = signedVolume6 / 6;
    areaM2 += area;
    const useSolid = closed && Math.abs(signedVolume) > 1e-12;
    const meshMass = useSolid
      ? Math.abs(signedVolume) * densityKgPerM3
      : area * shellThicknessM * densityKgPerM3;
    if (!Number.isFinite(meshMass) || meshMass <= 1e-12) return;

    if (useSolid) {
      volumeM3 += Math.abs(signedVolume);
      closedMeshCount++;
      const solidMass = Math.abs(signedVolume) * densityKgPerM3;
      weightedCenter.x += solidMass * (volumeMoment.x / signedVolume6);
      weightedCenter.y += solidMass * (volumeMoment.y / signedVolume6);
      weightedCenter.z += solidMass * (volumeMoment.z / signedVolume6);
    } else {
      openMeshCount++;
      weightedCenter.addScaledVector(areaMoment, shellThicknessM * densityKgPerM3);
    }
    integratedMass += meshMass;
  });

  if (!Number.isFinite(integratedMass) || integratedMass <= 1e-12) return null;
  return {
    center: [weightedCenter.x / integratedMass, weightedCenter.y / integratedMass, weightedCenter.z / integratedMass],
    massKg: integratedMass,
    volumeM3,
    areaM2,
    closedMeshCount,
    openMeshCount,
  };
}

export interface MeasuredMeshMassProperties {
  center: [number, number, number];
  closed: boolean;
  volumeM3: number;
  surfaceAreaM2: number;
  /** Geometric mass weight at unit density, including open-shell thickness. */
  massWeightM3: number;
}

/** Single-call measurement API used by assembly checks and numerical tests. */
export function measureMeshMassProperties(
  obj: THREE.Object3D,
  root: THREE.Object3D,
  shellThicknessM = 0.02
): MeasuredMeshMassProperties | null {
  const measured = integrateObjectMassProperties(obj, root, { shellThicknessM });
  if (!measured) return null;
  return {
    center: measured.center,
    closed: measured.closedMeshCount > 0 && measured.openMeshCount === 0,
    volumeM3: measured.volumeM3,
    surfaceAreaM2: measured.areaM2,
    massWeightM3: measured.massKg,
  };
}

/** Center of one assigned mass bucket in `root` local space. */
export function volumeCentroid(obj: THREE.Object3D, root: THREE.Object3D): [number, number, number] | null {
  return integrateObjectMassProperties(obj, root)?.center ?? null;
}

/**
 * Conservative compound collision boxes. Every eligible mesh contributes one exact
 * root-space AABB measured from every vertex; no stride sampling or shrink factors
 * are used. Articulated and wheel subtrees are excluded only by the explicit callback.
 */
export function buildCompoundCollidersFromObject(
  chassisRoot: THREE.Object3D,
  _maxWheelR: number,
  skipSubtree?: (obj: THREE.Object3D) => boolean
): ChassisColliderBox[] {
  chassisRoot.updateWorldMatrix(true, true);
  const invRoot = chassisRoot.matrixWorld.clone().invert();
  const relative = new THREE.Matrix4();
  const vertex = new THREE.Vector3();
  const output: ChassisColliderBox[] = [];
  const claimedNames = new Set<string>();

  const walk = (obj: THREE.Object3D): void => {
    if (skipSubtree?.(obj)) return;
    if (obj instanceof THREE.Mesh && obj.geometry) {
      const position = obj.geometry.attributes.position as THREE.BufferAttribute | undefined;
      if (position && position.count > 0) {
        relative.multiplyMatrices(invRoot, obj.matrixWorld);
        const bounds = new THREE.Box3();
        for (let i = 0; i < position.count; i++) {
          if (!Number.isFinite(position.getX(i)) || !Number.isFinite(position.getY(i)) || !Number.isFinite(position.getZ(i))) {
            throw new Error(`buildCompoundCollidersFromObject: mesh "${obj.name || obj.uuid}" has a non-finite vertex at index ${i}`);
          }
          bounds.expandByPoint(vertex.fromBufferAttribute(position, i).applyMatrix4(relative));
        }
        if (!bounds.isEmpty()) {
          const center = bounds.getCenter(new THREE.Vector3());
          const size = bounds.getSize(new THREE.Vector3());
          const baseName = `Chassis_Col_${obj.name || `Mesh_${output.length + 1}`}`;
          let name = baseName;
          let suffix = 2;
          while (claimedNames.has(name)) name = `${baseName}_${suffix++}`;
          claimedNames.add(name);
          output.push({
            name,
            size: [
              Math.max(MIN_COLLIDER_EXTENT_M, size.x),
              Math.max(MIN_COLLIDER_EXTENT_M, size.y),
              Math.max(MIN_COLLIDER_EXTENT_M, size.z),
            ],
            center: [center.x, center.y, center.z],
          });
        }
      }
    }
    for (const child of obj.children) walk(child);
  };
  walk(chassisRoot);

  if (output.length === 0) {
    throw new Error(
      `buildCompoundCollidersFromObject: chassis "${chassisRoot.name || chassisRoot.uuid}" has no finite mesh vertices after articulated/wheel exclusions`
    );
  }
  return output;
}
