// @ts-nocheck — preserved procedural geometry from Kimi Racetrack V2.1 with KHR collider tags.
import * as THREE from 'three';
import { circleHole, horizontalShapeGeometry } from './geometry.js';
import { createLightPoleInstances } from './components.js';
import { mulberry32 } from './materials.js';
import { TRACK } from './track.js';
import { BOWL } from './stunt-park.js';
import { ACCESS } from './access-road.js';

function createSky(scene) {
  const material = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      zenith: { value: new THREE.Color(0x5f8fa8) },
      horizon: { value: new THREE.Color(0xc2d1c8) },
      lower: { value: new THREE.Color(0xb7b99f) },
      sunDirection: { value: new THREE.Vector3(-0.55, 0.72, 0.42).normalize() },
    },
    vertexShader: `
      varying vec3 vDirection;
      void main() {
        vec4 world = modelMatrix * vec4(position, 1.0);
        vDirection = normalize(world.xyz - cameraPosition);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 zenith;
      uniform vec3 horizon;
      uniform vec3 lower;
      uniform vec3 sunDirection;
      varying vec3 vDirection;
      void main() {
        float h = normalize(vDirection).y;
        float skyMix = pow(clamp(h, 0.0, 1.0), 0.58);
        vec3 color = mix(horizon, zenith, skyMix);
        color = mix(lower, color, smoothstep(-0.12, 0.025, h));
        float sunDot = max(dot(normalize(vDirection), sunDirection), 0.0);
        color += vec3(1.0, 0.75, 0.43) * pow(sunDot, 420.0) * 2.2;
        color += vec3(1.0, 0.74, 0.48) * pow(sunDot, 36.0) * 0.18;
        color += vec3(1.0, 0.82, 0.62) * pow(sunDot, 6.0) * 0.055;
        gl_FragColor = vec4(color, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
  const sky = new THREE.Mesh(new THREE.SphereGeometry(6000, 32, 18), material);
  sky.frustumCulled = false;
  scene.add(sky);
}

function createGround(scene, materials) {
  const shape = new THREE.Shape();
  shape.absarc(0, 0, 4500, 0, Math.PI * 2, false);
  shape.holes.push(circleHole(BOWL.x, BOWL.z, BOWL.radius + 0.22));
  const trench = new THREE.Path();
  const left = ACCESS.x - ACCESS.width / 2 - 1;
  const right = ACCESS.x + ACCESS.width / 2 + 1;
  trench.moveTo(left, -ACCESS.insideZ);
  trench.lineTo(right, -ACCESS.insideZ);
  trench.lineTo(right, -ACCESS.outsideZ);
  trench.lineTo(left, -ACCESS.outsideZ);
  trench.closePath();
  shape.holes.push(trench);
  const ground = new THREE.Mesh(horizontalShapeGeometry(shape, 96), materials.ground);
  ground.name = 'world-ground';
  ground.position.y = -0.38;
  ground.receiveShadow = true;
  scene.add(ground);
}

function addMountainRange(scene) {
  const random = mulberry32(80321);
  const count = 42;
  const geometry = new THREE.ConeGeometry(1, 1, 5, 2);
  const material = new THREE.MeshStandardMaterial({ color: 0x84958d, roughness: 1, flatShading: true });
  const mountains = new THREE.InstancedMesh(geometry, material, count);
  const dummy = new THREE.Object3D();
  const color = new THREE.Color();
  for (let i = 0; i < count; i += 1) {
    const angle = (i / count) * Math.PI * 2 + (random() - 0.5) * 0.12;
    const distance = 2300 + random() * 900;
    const height = 180 + random() * 320;
    const width = 300 + random() * 300;
    dummy.position.set(Math.cos(angle) * distance, height / 2 - 15, Math.sin(angle) * distance);
    dummy.scale.set(width, height, width * (0.38 + random() * 0.28));
    dummy.rotation.y = random() * Math.PI;
    dummy.updateMatrix();
    mountains.setMatrixAt(i, dummy.matrix);
    color.setHSL(0.39 + random() * 0.05, 0.08 + random() * 0.09, 0.46 + random() * 0.12);
    mountains.setColorAt(i, color);
  }
  mountains.receiveShadow = true;
  scene.add(mountains);
}

function addScrub(scene, sampler) {
  const random = mulberry32(1947);
  const count = 200;
  const geometry = new THREE.DodecahedronGeometry(1, 0);
  const material = new THREE.MeshStandardMaterial({ color: 0x6f7855, roughness: 1, flatShading: true });
  const scrub = new THREE.InstancedMesh(geometry, material, count);
  const dummy = new THREE.Object3D();
  const color = new THREE.Color();
  for (let i = 0; i < count; i += 1) {
    const current = sampler.sample(random() * sampler.totalLength);
    const offset = TRACK.width / 2 + 28 + random() * 115;
    const point = current.point.clone().addScaledVector(current.normal, offset);
    const scale = 0.8 + random() * 2.3;
    dummy.position.set(point.x, scale * 0.38 - 0.2, point.z);
    dummy.scale.set(scale * 1.4, scale * 0.72, scale);
    dummy.rotation.set(random(), random() * Math.PI, random() * 0.2);
    dummy.updateMatrix();
    scrub.setMatrixAt(i, dummy.matrix);
    color.setHSL(0.18 + random() * 0.06, 0.14 + random() * 0.12, 0.34 + random() * 0.13);
    scrub.setColorAt(i, color);
  }
  scrub.castShadow = true;
  scrub.receiveShadow = true;
  scene.add(scrub);
}

export function createEnvironment(scene, materials, sampler) {
  createSky(scene);
  createGround(scene, materials);
  addMountainRange(scene);
  addScrub(scene, sampler);
  createLightPoleInstances(scene, sampler, materials);
}
