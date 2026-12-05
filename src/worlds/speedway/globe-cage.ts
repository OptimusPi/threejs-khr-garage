// @ts-nocheck — preserved procedural geometry from Nat's speedway sketch.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

export function createGlobeCage(parent, materials, options) {
  const { x, z, radius } = options;
  const cageRadius = radius + 0.55;
  const innerRadius = radius - 0.45;
  const ribs = [];

  for (let rib = 0; rib < 20; rib += 1) {
    const longitude = rib / 20 * Math.PI * 2;
    const points = [];
    for (let step = 0; step <= 28; step += 1) {
      const latitude = step / 28 * Math.PI / 2;
      points.push(new THREE.Vector3(
        x + Math.cos(longitude) * Math.cos(latitude) * cageRadius,
        0.2 + Math.sin(latitude) * cageRadius,
        z + Math.sin(longitude) * Math.cos(latitude) * cageRadius,
      ));
    }
    const curve = new THREE.CatmullRomCurve3(points);
    ribs.push(new THREE.TubeGeometry(curve, 28, 0.18, 6, false));
  }

  for (let ring = 0; ring < 6; ring += 1) {
    const latitude = ring / 5 * Math.PI * 0.47;
    const ringRadius = Math.cos(latitude) * cageRadius;
    const geometry = new THREE.TorusGeometry(ringRadius, 0.16, 6, 80);
    geometry.rotateX(Math.PI / 2);
    geometry.translate(x, 0.2 + Math.sin(latitude) * cageRadius, z);
    ribs.push(geometry);
  }

  const upperGeometry = mergeGeometries(ribs);
  ribs.forEach((geometry) => geometry.dispose());
  const upper = new THREE.Mesh(upperGeometry, materials.darkMetal);
  upper.castShadow = true;
  upper.receiveShadow = true;
  parent.add(upper);

  const innerRings = [];
  [-0.28, -0.55, -0.78].forEach((level) => {
    const y = innerRadius * level;
    const ringRadius = Math.sqrt(innerRadius ** 2 - y ** 2);
    const geometry = new THREE.TorusGeometry(ringRadius, 0.14, 6, 72);
    geometry.rotateX(Math.PI / 2);
    geometry.translate(x, y + 0.12, z);
    innerRings.push(geometry);
  });
  const lower = new THREE.Mesh(mergeGeometries(innerRings), materials.lightMetal);
  innerRings.forEach((geometry) => geometry.dispose());
  parent.add(lower);

  const anchors = new THREE.InstancedMesh(new THREE.BoxGeometry(1.4, 0.3, 1.4), materials.concreteDark, 20);
  const dummy = new THREE.Object3D();
  for (let index = 0; index < 20; index += 1) {
    const angle = index / 20 * Math.PI * 2;
    dummy.position.set(x + Math.cos(angle) * cageRadius, 0.2, z + Math.sin(angle) * cageRadius);
    dummy.rotation.y = -angle;
    dummy.updateMatrix();
    anchors.setMatrixAt(index, dummy.matrix);
  }
  anchors.castShadow = true;
  parent.add(anchors);
}
