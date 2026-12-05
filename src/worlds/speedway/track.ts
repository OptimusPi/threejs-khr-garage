// @ts-nocheck — preserved procedural geometry from Kimi Racetrack V2.1 with KHR collider tags.
import * as THREE from 'three';
import {
  bankedHeight,
  createCurbsGeometry,
  createRibbonGeometry,
  createStadiumSampler,
  createTrackGeometry,
  createWallGeometry,
} from './geometry.js';
import { createLabelTexture } from './materials.js';
import { createBleachers } from './bleachers.js';
import { ACCESS } from './access-road.js';

const TRACK_RADIUS = 340;
const TRACK_STRAIGHT_HALF = (2 * 1609.344 - 2 * Math.PI * TRACK_RADIUS) / 4;
export const TRACK = Object.freeze({
  straightHalf: TRACK_STRAIGHT_HALF,
  radius: TRACK_RADIUS,
  width: 38,
  bankHeight: 24.7,
  startHeight: 0.16,
  startDistance: TRACK_STRAIGHT_HALF,
});
const GANTRY_HEIGHT = 8.6;

function mesh(geometry, material, parent, shadows = true) {
  const object = new THREE.Mesh(geometry, material);
  object.castShadow = shadows;
  object.receiveShadow = true;
  parent.add(object);
  return object;
}

function horizontalPlane(width, depth, material) {
  const object = new THREE.Mesh(new THREE.PlaneGeometry(width, depth), material);
  object.rotation.x = -Math.PI / 2;
  object.receiveShadow = true;
  return object;
}

function addOuterFencing(group, sampler, materials) {
  const offset = TRACK.width / 2 + 2.2;
  const portalDistance = TRACK.straightHalf + ACCESS.x;
  const spans = [[0, portalDistance - 12], [portalDistance + 12, sampler.totalLength]];
  spans.forEach(([start, end]) => {
    const fence = mesh(
      createWallGeometry(sampler, offset, 3.2, 0.04, TRACK.width, TRACK.bankHeight, 2.3, 240, start, end),
      materials.fence,
      group,
      false,
    );
    fence.renderOrder = 2;
  });

  const count = 120;
  const poles = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.09, 0.12, 5.5, 6), materials.darkMetal, count);
  const dummy = new THREE.Object3D();
  for (let i = 0; i < count; i += 1) {
    const distance = (i / count) * sampler.totalLength;
    if (Math.abs(distance - portalDistance) < 13) {
      dummy.position.set(0, -1000, 0);
      dummy.updateMatrix();
      poles.setMatrixAt(i, dummy.matrix);
      continue;
    }
    const current = sampler.sample(distance);
    const point = current.point.clone().addScaledVector(current.normal, offset);
    point.y = bankedHeight(current, offset, TRACK.width, TRACK.bankHeight, 4.9);
    dummy.position.copy(point);
    dummy.updateMatrix();
    poles.setMatrixAt(i, dummy.matrix);
  }
  poles.castShadow = true;
  group.add(poles);
}

function addTrackSigns(group, sampler) {
  const labels = ['MILE HIGH', 'TEST GROUND', 'TURN 01', '5280 MOTOR CLUB', 'TURN 03', 'STATIC // 3D'];
  const offset = TRACK.width / 2 + 1.42;
  labels.forEach((label, index) => {
    const distance = ((index + 0.45) / labels.length) * sampler.totalLength;
    const current = sampler.sample(distance);
    const material = new THREE.MeshStandardMaterial({
      map: createLabelTexture(label, {
        background: index % 2 ? '#e6e4d7' : '#1e7378',
        color: index % 2 ? '#20373c' : '#f0eedf',
        accent: index % 2 ? '#d55340' : '#efb942',
      }),
      roughness: 0.8,
      side: THREE.DoubleSide,
    });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(15, 1.65), material);
    sign.position.copy(current.point).addScaledVector(current.normal, offset);
    sign.position.y = bankedHeight(current, offset, TRACK.width, TRACK.bankHeight, 1.25);
    sign.lookAt(sign.position.clone().addScaledVector(current.normal, -1));
    group.add(sign);
  });
}

function addStartFinish(group, sampler, materials) {
  const startDistance = TRACK.straightHalf;
  mesh(
    createRibbonGeometry(sampler, 0, TRACK.width - 2, TRACK.width, TRACK.bankHeight, 0.08, 2, startDistance - 1.6, startDistance + 1.6),
    materials.checker,
    group,
    false,
  );

  const gantry = new THREE.Group();
  const columnGeometry = new THREE.BoxGeometry(0.85, GANTRY_HEIGHT * 2, 0.85);
  [-1, 1].forEach((side) => {
    const column = mesh(columnGeometry, materials.darkMetal, gantry);
    column.position.set(-10, GANTRY_HEIGHT, TRACK.radius + side * (TRACK.width / 2 + 2.5));
  });
  const beam = mesh(new THREE.BoxGeometry(0.85, 1.15, TRACK.width + 6), materials.darkMetal, gantry);
  beam.position.set(-10, GANTRY_HEIGHT * 2, TRACK.radius);
  const signMaterial = new THREE.MeshStandardMaterial({
    map: createLabelTexture('MILE HIGH // TEST GROUND', { background: '#17383e', color: '#f0eedf', accent: '#e7ad3c', fontSize: 42 }),
    roughness: 0.7,
  });
  const sign = new THREE.Mesh(new THREE.PlaneGeometry(18, 2.3), signMaterial);
  sign.rotation.y = Math.PI / 2;
  sign.position.set(-9.52, GANTRY_HEIGHT * 2, TRACK.radius);
  gantry.add(sign);
  group.add(gantry);
}

function addPitLane(group, materials) {
  const innerEdge = TRACK.radius - TRACK.width / 2;
  const pitZ = innerEdge - 12;
  const pitLength = (TRACK.straightHalf - 9) * 2;
  const connectorX = TRACK.straightHalf - 9;
  const pit = horizontalPlane(pitLength, 12, materials.asphaltDecal);
  pit.name = 'speedway-pit-road';
  pit.position.set(0, 0.13, pitZ);
  group.add(pit);

  [-1, 1].forEach((side) => {
    const connector = horizontalPlane(25, 11, materials.asphaltDecal);
    connector.name = `speedway-pit-connector-${side < 0 ? 'west' : 'east'}`;
    connector.position.set(side * connectorX, 0.14, innerEdge - 5.5);
    connector.rotation.z = side * 0.32;
    group.add(connector);
  });

  const wall = mesh(new THREE.BoxGeometry(pitLength * 0.66, 1.15, 0.75), materials.concrete, group);
  wall.name = 'speedway-pit-wall';
  wall.position.set(0, 0.7, innerEdge - 1.1);

  const stripeGeometry = new THREE.PlaneGeometry(0.22, 8.5);
  for (let i = 0; i < 25; i += 1) {
    const stripe = new THREE.Mesh(stripeGeometry, materials.whitePaint);
    stripe.rotation.x = -Math.PI / 2;
    stripe.position.set((i - 12) * 16, 0.19, pitZ);
    group.add(stripe);
  }

  const doorColors = [0x367c82, 0xc95542, 0xd7a843, 0x61787b];
  const unitWidth = 15.4;
  for (let i = 0; i < 24; i += 1) {
    const x = (i - 11.5) * 16;
    const garage = new THREE.Group();
    const shell = mesh(new THREE.BoxGeometry(unitWidth, 5.4, 10), materials.concrete, garage);
    shell.name = `speedway-pit-garage-${i}`;
    shell.position.set(x, 2.7, pitZ - 16);
    const roof = mesh(new THREE.BoxGeometry(unitWidth + 0.7, 0.35, 11.4), materials.darkMetal, garage);
    roof.position.set(x, 5.55, pitZ - 15.7);
    const doorMaterial = new THREE.MeshStandardMaterial({ color: doorColors[i % doorColors.length], roughness: 0.8, metalness: 0.08 });
    const door = mesh(new THREE.BoxGeometry(9.2, 3.8, 0.16), doorMaterial, garage);
    door.position.set(x, 2, pitZ - 10.92);
    const numberMaterial = new THREE.MeshStandardMaterial({
      map: createLabelTexture(`PIT ${String(i + 1).padStart(2, '0')}`, { width: 256, height: 64, fontSize: 34, background: '#e8e6d9' }),
      roughness: 0.8,
    });
    const number = new THREE.Mesh(new THREE.PlaneGeometry(4.6, 1.05), numberMaterial);
    number.position.set(x, 4.65, pitZ - 10.81);
    garage.add(number);
    group.add(garage);
  }

  const pitLabelMaterial = new THREE.MeshStandardMaterial({
    map: createLabelTexture('PIT LANE  //  40', { background: '#969e99', color: '#edeadd', accent: '#969e99', fontSize: 52 }),
    roughness: 0.9,
    depthWrite: true,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -4,
  });
  const pitLabel = horizontalPlane(26, 5, pitLabelMaterial);
  pitLabel.position.set(0, 0.2, pitZ);
  group.add(pitLabel);
}

function addGrandstand(group, materials) {
  createBleachers(group, materials, {
    width: TRACK.straightHalf * 1.54,
    baseZ: TRACK.radius + 27,
    height: TRACK.bankHeight + GANTRY_HEIGHT,
    rows: 10,
  });
}

export function createSpeedway(scene, materials) {
  const group = new THREE.Group();
  group.name = 'Enclosed banked speedway and pit complex';
  const sampler = createStadiumSampler(TRACK.straightHalf, TRACK.radius);

  const road = mesh(createTrackGeometry(sampler, TRACK.width, TRACK.bankHeight, 640), materials.asphalt, group, false);
  road.name = 'speedway-road';
  [-1, 1].forEach((side) => {
    const offset = side * (TRACK.width / 2 - 1.1);
    mesh(createRibbonGeometry(sampler, offset, 0.34, TRACK.width, TRACK.bankHeight, 0.07), materials.whitePaint, group, false);
    const curbs = mesh(
      createCurbsGeometry(sampler, side * (TRACK.width / 2 + 0.55), 1.25, TRACK.width, TRACK.bankHeight, 480),
      materials.curb,
      group,
      false,
    );
    curbs.receiveShadow = true;
  });

  const outerOffset = TRACK.width / 2 + 2.2;
  const portalDistance = TRACK.straightHalf + ACCESS.x;
  [[0, portalDistance - 12], [portalDistance + 12, sampler.totalLength]].forEach(([start, end], idx) => {
    const outerWall = mesh(
      createWallGeometry(sampler, outerOffset, TRACK.bankHeight + 2.89, 1.45, TRACK.width, TRACK.bankHeight, -TRACK.bankHeight - 0.54, 320, start, end),
      materials.concrete,
      group,
    );
    outerWall.name = `speedway-outer-wall-${idx}`;
  });
  const innerWall = mesh(
    createWallGeometry(sampler, -TRACK.width / 2 - 1.2, 1.69, 0.85, TRACK.width, TRACK.bankHeight, -0.54, 480, sampler.straightLength, sampler.totalLength),
    materials.concrete,
    group,
  );
  innerWall.name = 'speedway-inner-wall';
  addOuterFencing(group, sampler, materials);
  addTrackSigns(group, sampler);
  addStartFinish(group, sampler, materials);
  addPitLane(group, materials);
  addGrandstand(group, materials);

  scene.add(group);
  return { group, sampler };
}
