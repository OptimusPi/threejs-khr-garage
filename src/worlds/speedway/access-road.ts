// @ts-nocheck — preserved procedural geometry from Kimi Racetrack V2.1 with KHR collider tags.
import * as THREE from 'three';
import { createLabelTexture } from './materials.js';

export const ACCESS = Object.freeze({
  x: 220,
  width: 16,
  insideZ: 315,
  tunnelStart: 345,
  tunnelEnd: 375,
  outsideZ: 410,
  endZ: 900,
  depth: -7,
});

function addBox(parent, geometry, material, position, name) {
  const mesh = new THREE.Mesh(geometry, material);
  if (name) mesh.name = name;
  mesh.position.set(...position);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

function roadGeometry(centerX, width, z0, z1, y0, y1) {
  const left = centerX - width / 2;
  const right = centerX + width / 2;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([
    left, y0, z0, right, y0, z0, left, y1, z1, right, y1, z1,
  ], 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 1, 1], 2));
  geometry.setIndex([0, 2, 1, 2, 3, 1]);
  const nonIndexed = geometry.toNonIndexed();
  geometry.dispose();
  nonIndexed.computeVertexNormals();
  return nonIndexed;
}

function addRoad(parent, material, centerX, width, z0, z1, y0, y1, name) {
  const road = new THREE.Mesh(roadGeometry(centerX, width, z0, z1, y0, y1), material);
  if (name) road.name = name;
  road.receiveShadow = true;
  parent.add(road);
  return road;
}

function addGate(parent, materials, z, roadY, label) {
  const gate = new THREE.Group();
  gate.position.set(ACCESS.x, roadY, z);
  const postGeometry = new THREE.BoxGeometry(0.55, 3.4, 0.55);
  [-1, 1].forEach((side, idx) => {
    addBox(gate, postGeometry, materials.darkMetal, [side * 8.7, 1.7, 0], `access-gate-post-${label}-${idx}`);
    const pivot = new THREE.Group();
    pivot.position.set(side * 8.7, 2.5, 0);
    pivot.rotation.y = side * Math.PI / 2;
    for (let segment = 0; segment < 8; segment += 1) {
      const material = segment % 2 ? materials.whitePaint : materials.redPaint;
      addBox(pivot, new THREE.BoxGeometry(1, 0.32, 0.28), material, [-side * (segment + 0.5), 0, 0]);
    }
    gate.add(pivot);
  });
  const signMaterial = new THREE.MeshStandardMaterial({
    map: createLabelTexture(label, { width: 256, height: 96, fontSize: 52, background: '#17383e', color: '#f0eedf', accent: '#e7ad3c' }),
    roughness: 0.8,
    side: THREE.DoubleSide,
  });
  const sign = new THREE.Mesh(new THREE.PlaneGeometry(5.5, 1.8), signMaterial);
  sign.position.set(-10.2, 3.4, 0);
  gate.add(sign);
  parent.add(gate);
}

function addPortal(parent, materials, z, tag) {
  [-1, 1].forEach((side, idx) => {
    addBox(parent, new THREE.BoxGeometry(1.3, 8.6, 1.5), materials.concrete, [ACCESS.x + side * 8.7, -3.1, z], `access-portal-pier-${tag}-${idx}`);
  });
  addBox(parent, new THREE.BoxGeometry(18.7, 1.1, 1.5), materials.concrete, [ACCESS.x, 1.1, z], `access-portal-lintel-${tag}`);
  addBox(parent, new THREE.BoxGeometry(17, 0.22, 0.35), materials.yellowPaint, [ACCESS.x, 0.42, z - 0.82]);
}

export function createAccessRoad(scene, materials) {
  const group = new THREE.Group();
  group.name = 'Descending test ground access, tunnel and outside road';
  const { x, width, insideZ, tunnelStart, tunnelEnd, outsideZ, endZ, depth } = ACCESS;

  addRoad(group, materials.asphaltDecal, x, 12, 200, 311, 0.065, 0.13, 'access-road-infield');
  addRoad(group, materials.asphaltDecal, x, width, 311, insideZ, 0.13, 0.13, 'access-road-apron');
  addRoad(group, materials.asphaltDecal, x, width, insideZ, tunnelStart, 0.13, depth, 'access-road-ramp-down');
  addRoad(group, materials.asphaltDecal, x, width, tunnelStart, tunnelEnd, depth, depth, 'access-road-tunnel-floor');
  addRoad(group, materials.asphaltDecal, x, width, tunnelEnd, outsideZ, depth, -0.3, 'access-road-ramp-up');
  addRoad(group, materials.asphaltDecal, x, 22, outsideZ, endZ, -0.3, -0.3, 'access-road-highway');

  [-1, 1].forEach((side, idx) => {
    addBox(group, new THREE.BoxGeometry(1.1, 8.4, 78), materials.concreteDark, [x + side * 8.65, -3.4, 361], `access-tunnel-wall-${idx}`);
    addRoad(group, materials.whitePaint, x + side * (width / 2 - 0.65), 0.24, insideZ, tunnelStart, 0.2, depth + 0.08);
    addRoad(group, materials.whitePaint, x + side * (width / 2 - 0.65), 0.24, tunnelStart, tunnelEnd, depth + 0.08, depth + 0.08);
    addRoad(group, materials.whitePaint, x + side * (width / 2 - 0.65), 0.24, tunnelEnd, outsideZ, depth + 0.08, -0.22);
  });
  addBox(group, new THREE.BoxGeometry(19.2, 1, 54), materials.concreteDark, [x, 0, 360], 'access-tunnel-ceiling');

  for (let z = 338; z <= 382; z += 11) {
    [-1, 1].forEach((side) => {
      addBox(group, new THREE.BoxGeometry(0.18, 0.24, 2.4), materials.lampLens, [x + side * 8.02, -1.35, z]);
    });
  }
  addPortal(group, materials, tunnelStart, 'north');
  addPortal(group, materials, tunnelEnd, 'south');
  addGate(group, materials, insideZ - 2, 0.13, 'IN');
  addGate(group, materials, outsideZ + 3, -0.3, 'OUT');

  for (let z = outsideZ + 20; z < endZ; z += 24) {
    addRoad(group, materials.whitePaint, x, 0.32, z, z + 9, -0.2, -0.2);
  }
  scene.add(group);
  return group;
}
