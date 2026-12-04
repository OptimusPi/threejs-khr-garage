// @ts-nocheck — preserved procedural geometry from Nat's speedway sketch.
import * as THREE from 'three';
import { TRACK } from './track.js';

export function createLightPoleInstances(scene, sampler, materials) {
  const count = 36;
  const shaftHeight = TRACK.bankHeight + 21;
  const parts = [
    { geometry: new THREE.CylinderGeometry(0.72, 0.88, 0.8, 10), material: materials.concrete, position: [0, 0.4, 0] },
    { geometry: new THREE.CylinderGeometry(0.13, 0.3, shaftHeight, 10), material: materials.darkMetal, position: [0, shaftHeight / 2 + 0.8, 0] },
    { geometry: new THREE.BoxGeometry(5.4, 0.24, 0.3), material: materials.darkMetal, position: [0, shaftHeight + 0.65, 0] },
    { geometry: new THREE.BoxGeometry(0.18, 1.5, 0.18), material: materials.darkMetal, position: [0, shaftHeight + 0.05, 0] },
    { geometry: new THREE.BoxGeometry(1.7, 0.5, 1.15), material: materials.lightMetal, position: [-1.75, shaftHeight + 0.35, 0] },
    { geometry: new THREE.BoxGeometry(1.7, 0.5, 1.15), material: materials.lightMetal, position: [1.75, shaftHeight + 0.35, 0] },
    { geometry: new THREE.BoxGeometry(1.45, 0.08, 0.92), material: materials.lampLens, position: [-1.75, shaftHeight + 0.06, 0] },
    { geometry: new THREE.BoxGeometry(1.45, 0.08, 0.92), material: materials.lampLens, position: [1.75, shaftHeight + 0.06, 0] },
  ];
  const instances = parts.map((part) => {
    const instance = new THREE.InstancedMesh(part.geometry, part.material, count);
    instance.castShadow = true;
    instance.receiveShadow = true;
    scene.add(instance);
    return instance;
  });
  const root = new THREE.Object3D();
  const local = new THREE.Object3D();
  const matrix = new THREE.Matrix4();
  for (let i = 0; i < count; i += 1) {
    const current = sampler.sample((i + 0.5) / count * sampler.totalLength);
    const offset = TRACK.width / 2 + 13;
    const point = current.point.clone().addScaledVector(current.normal, offset);
    root.position.set(point.x, -0.38, point.z);
    root.rotation.set(0, Math.atan2(-current.tangent.z, current.tangent.x), 0);
    root.updateMatrix();
    parts.forEach((part, partIndex) => {
      local.position.set(...part.position);
      local.updateMatrix();
      matrix.multiplyMatrices(root.matrix, local.matrix);
      instances[partIndex].setMatrixAt(i, matrix);
    });
  }
}
