import * as THREE from 'three';

export interface SurfaceSample {
  point: [number, number, number];
  normal: [number, number, number];
}

/** Preserves the world-space intersection and returns a unit, ray-facing world normal. */
export function sampleSurfaceIntersection(
  point: THREE.Vector3,
  localFaceNormal: THREE.Vector3,
  rayDirection: THREE.Vector3,
  objectWorldMatrix: THREE.Matrix4
): SurfaceSample {
  const normal = localFaceNormal.clone()
    .applyMatrix3(new THREE.Matrix3().getNormalMatrix(objectWorldMatrix))
    .normalize();
  if (normal.lengthSq() < 0.5) throw new Error('sampleSurfaceIntersection: face normal is degenerate');
  if (normal.dot(rayDirection) > 0) normal.negate();
  return {
    point: [point.x, point.y, point.z],
    normal: [normal.x, normal.y, normal.z],
  };
}
