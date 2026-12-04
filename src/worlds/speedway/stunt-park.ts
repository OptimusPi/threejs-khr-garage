// @ts-nocheck — preserved procedural geometry from Kimi Racetrack V2.1 with KHR collider tags.
import * as THREE from 'three';
import {
  circleHole,
  createBowlGeometry,
  createBumpGeometry,
  createHalfpipeGeometry,
  createWedgeGeometry,
  horizontalShapeGeometry,
} from './geometry.js';
import { createLabelTexture } from './materials.js';
import { createGlobeCage } from './globe-cage.js';

export const STUNT_PARK_SCALE = 1.5;
const BOWL_LOCAL = Object.freeze({ x: -125, z: -75, radius: 44 });
export const BOWL = Object.freeze({
  x: BOWL_LOCAL.x * STUNT_PARK_SCALE,
  z: BOWL_LOCAL.z * STUNT_PARK_SCALE,
  radius: BOWL_LOCAL.radius * STUNT_PARK_SCALE,
});
const PAD = Object.freeze({ width: 460, depth: 320, centerZ: -20 });

function addMesh(parent, geometry, material, position = [0, 0, 0], rotationY = 0) {
  const object = new THREE.Mesh(geometry, material);
  object.position.set(...position);
  object.rotation.y = rotationY;
  object.castShadow = true;
  object.receiveShadow = true;
  parent.add(object);
  return object;
}

function horizontalPlane(width, depth, material, x, z, y = 0.12, name) {
  const plane = new THREE.Mesh(new THREE.PlaneGeometry(width, depth), material);
  if (name) plane.name = name;
  plane.rotation.x = -Math.PI / 2;
  plane.position.set(x, y, z);
  plane.receiveShadow = true;
  return plane;
}

function addGroundLabel(parent, text, x, z, width = 28) {
  const material = new THREE.MeshStandardMaterial({
    map: createLabelTexture(text, { background: '#969e99', color: '#e9e7da', accent: '#d7a843', fontSize: 44 }),
    roughness: 0.92,
    side: THREE.DoubleSide,
    depthWrite: true,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -4,
  });
  const label = horizontalPlane(width, 5, material, x, z, 0.18);
  parent.add(label);
}

function createPad(materials) {
  const shape = new THREE.Shape();
  const halfW = PAD.width / 2;
  const lowY = -(PAD.centerZ + PAD.depth / 2);
  const highY = -(PAD.centerZ - PAD.depth / 2);
  shape.moveTo(-halfW, lowY);
  shape.lineTo(halfW, lowY);
  shape.lineTo(halfW, highY);
  shape.lineTo(-halfW, highY);
  shape.closePath();
  shape.holes.push(circleHole(BOWL_LOCAL.x, BOWL_LOCAL.z, BOWL_LOCAL.radius + 0.08));
  const pad = new THREE.Mesh(horizontalShapeGeometry(shape), materials.pad);
  pad.name = 'stunt-ground';
  pad.position.y = 0.04;
  pad.receiveShadow = true;
  return pad;
}

function addBowl(group, materials) {
  const material = materials.concrete.clone();
  material.side = THREE.DoubleSide;
  material.color.set(0xaebdb5);
  const bowl = addMesh(group, createBowlGeometry(BOWL_LOCAL.radius, 32, 80), material, [BOWL_LOCAL.x, 0.06, BOWL_LOCAL.z]);
  bowl.name = 'stunt-bowl';
  bowl.castShadow = false;
  const rim = addMesh(group, new THREE.TorusGeometry(BOWL_LOCAL.radius + 0.12, 0.42, 8, 80), materials.tealPaint, [BOWL_LOCAL.x, 0.15, BOWL_LOCAL.z]);
  rim.rotation.x = Math.PI / 2;
  rim.castShadow = false;
  const seamMaterial = new THREE.LineBasicMaterial({ color: 0x788a84, transparent: true, opacity: 0.55 });
  for (let spoke = 0; spoke < 16; spoke += 1) {
    const angle = (spoke / 16) * Math.PI * 2;
    const points = [];
    for (let step = 1; step <= 22; step += 1) {
      const r = (BOWL_LOCAL.radius * step) / 22;
      const y = -Math.sqrt(Math.max(0, BOWL_LOCAL.radius ** 2 - r ** 2)) + 0.09;
      points.push(new THREE.Vector3(BOWL_LOCAL.x + Math.cos(angle) * r, y, BOWL_LOCAL.z + Math.sin(angle) * r));
    }
    group.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(points), seamMaterial));
  }
}

function addHalfpipe(group, materials) {
  const center = { x: 65, z: -75 };
  const radius = 26;
  const length = 130;
  const surfaceMaterial = materials.concrete.clone();
  surfaceMaterial.side = THREE.DoubleSide;
  surfaceMaterial.color.set(0xc7c9ba);
  const pipe = addMesh(group, createHalfpipeGeometry(length, radius, 56), surfaceMaterial, [center.x, 0.12, center.z]);
  pipe.name = 'stunt-halfpipe';
  [-1, 1].forEach((side, idx) => {
    const deck = addMesh(group, new THREE.BoxGeometry(length + 2, 0.8, 5), materials.concreteDark, [center.x, radius - 0.15, center.z + side * (radius + 2.3)]);
    deck.name = `stunt-halfpipe-deck-${idx}`;
    const coping = addMesh(group, new THREE.CylinderGeometry(0.25, 0.25, length + 0.6, 10), materials.yellowPaint, [center.x, radius + 0.2, center.z + side * radius]);
    coping.rotation.z = Math.PI / 2;
  });
  for (let rib = 0; rib < 9; rib += 1) {
    const x = center.x + (rib / 8 - 0.5) * length;
    [-1, 1].forEach((side) => {
      addMesh(group, new THREE.BoxGeometry(0.65, radius, 1), materials.concreteDark, [x, radius / 2, center.z + side * (radius + 0.55)]);
      addMesh(group, new THREE.BoxGeometry(2.2, 0.45, 2.2), materials.concrete, [x, 0.22, center.z + side * (radius + 0.55)]);
    });
  }
}

function addRamp(group, materials, options) {
  const { name, x, z, width, length, height, rotation = 0, color = 'concrete' } = options;
  const ramp = addMesh(group, createWedgeGeometry(width, length, height), materials[color], [x, 0.08, z], rotation);
  if (name) ramp.name = name;
  const stripe = new THREE.Mesh(new THREE.PlaneGeometry(0.38, width), materials.yellowPaint);
  stripe.rotation.x = -Math.PI / 2;
  stripe.position.set(length / 2 - 0.22, height + 0.005, 0);
  ramp.add(stripe);
}

function addCones(group, positions) {
  const material = new THREE.MeshStandardMaterial({ color: 0xe86b35, roughness: 0.8 });
  const cones = new THREE.InstancedMesh(new THREE.ConeGeometry(0.42, 1.35, 8), material, positions.length);
  const bases = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 0.12, 1), material, positions.length);
  const dummy = new THREE.Object3D();
  positions.forEach(([x, z], index) => {
    dummy.position.set(x, 0.76, z);
    dummy.updateMatrix();
    cones.setMatrixAt(index, dummy.matrix);
    dummy.position.y = 0.16;
    dummy.updateMatrix();
    bases.setMatrixAt(index, dummy.matrix);
  });
  cones.castShadow = true;
  bases.castShadow = true;
  group.add(cones, bases);
}

function addSkidpad(group, materials) {
  const x = 140;
  const z = 65;
  const radius = 58;
  const disc = new THREE.Mesh(new THREE.CircleGeometry(radius, 80), materials.asphaltDecal);
  disc.name = 'stunt-skidpad';
  disc.rotation.x = -Math.PI / 2;
  disc.position.set(x, 0.13, z);
  disc.receiveShadow = true;
  group.add(disc);
  [24, 51].forEach((ringRadius) => {
    const ring = new THREE.Mesh(new THREE.RingGeometry(ringRadius, ringRadius + 0.45, 80), materials.whitePaint);
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(x, 0.19, z);
    group.add(ring);
  });
  const cones = [];
  for (let index = 0; index < 12; index += 1) {
    const angle = (index / 12) * Math.PI * 2;
    cones.push([x + Math.cos(angle) * 44, z + Math.sin(angle) * 44]);
  }
  addCones(group, cones);
}

function addTestLanes(group, materials) {
  group.add(horizontalPlane(150, 18, materials.asphaltDecal, -35, 95, 0.12, 'stunt-lane-bump'));
  group.add(horizontalPlane(150, 16, materials.asphaltDecal, -35, 25, 0.12, 'stunt-lane-slalom'));
  group.add(horizontalPlane(180, 22, materials.asphaltDecal, -120, 125, 0.12, 'stunt-lane-ramps'));

  for (let index = 0; index < 9; index += 1) {
    const material = index % 2 ? materials.darkMetal : materials.yellowPaint;
    const bump = addMesh(group, createBumpGeometry(16, 3, 0.68), material, [-80 + index * 6, 0.1, 95]);
    bump.name = `stunt-bump-${index}`;
  }
  addRamp(group, materials, { name: 'stunt-ramp-0', x: -185, z: 125, width: 10, length: 18, height: 4 });
  addRamp(group, materials, { name: 'stunt-ramp-1', x: -150, z: 125, width: 10, length: 18, height: 4, rotation: Math.PI });
  addRamp(group, materials, { name: 'stunt-ramp-2', x: -85, z: 125, width: 16, length: 28, height: 9, color: 'concreteDark' });

  const slalom = [];
  for (let index = 0; index < 14; index += 1) {
    slalom.push([-100 + index * 10, 25 + (index % 2 ? 4 : -4)]);
  }
  addCones(group, slalom);
}

export function createStuntPark(scene, materials) {
  const group = new THREE.Group();
  group.name = 'Connected vehicle testing ground';
  group.add(createPad(materials));
  addBowl(group, materials);
  createGlobeCage(group, materials, BOWL_LOCAL);
  addHalfpipe(group, materials);
  addSkidpad(group, materials);
  addTestLanes(group, materials);

  addGroundLabel(group, 'BOWL / 01', -125, -20, 26);
  addGroundLabel(group, 'HALF PIPE / 02', 65, -20, 30);
  addGroundLabel(group, 'SKIDPAD / 03', 140, 132, 28);
  addGroundLabel(group, 'SLALOM', -35, 5, 20);
  addGroundLabel(group, 'BUMP STRIP', -35, 76, 24);

  const frontBack = new THREE.BoxGeometry(PAD.width - 4, 0.08, 0.35);
  const sides = new THREE.BoxGeometry(0.35, 0.08, PAD.depth - 4);
  [-1, 1].forEach((side) => {
    addMesh(group, frontBack, materials.whitePaint, [0, 0.13, PAD.centerZ + side * (PAD.depth / 2 - 2)]);
    addMesh(group, sides, materials.whitePaint, [side * (PAD.width / 2 - 2), 0.13, PAD.centerZ]);
  });
  group.scale.setScalar(STUNT_PARK_SCALE);
  scene.add(group);
  return group;
}
