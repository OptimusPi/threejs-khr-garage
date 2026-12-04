// @ts-nocheck — preserved procedural geometry from Nat's speedway sketch.
import * as THREE from 'three';

export function mulberry32(seed) {
  return function random() {
    let a = (seed + 0x6d2b79f5) | 0;
    seed = a;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function canvasTexture(size, paint, repeat = [1, 1]) {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const context = canvas.getContext('2d');
  paint(context, size);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(...repeat);
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.anisotropy = 4;
  return texture;
}

function noisySurface(seed, base, flecks, repeat) {
  const random = mulberry32(seed);
  return canvasTexture(128, (context, size) => {
    context.fillStyle = base;
    context.fillRect(0, 0, size, size);
    for (let i = 0; i < 1900; i += 1) {
      const shade = flecks[Math.floor(random() * flecks.length)];
      const pixel = random() > 0.82 ? 2 : 1;
      context.globalAlpha = 0.12 + random() * 0.3;
      context.fillStyle = shade;
      context.fillRect(random() * size, random() * size, pixel, pixel);
    }
    context.globalAlpha = 1;
  }, repeat);
}

export function createLabelTexture(text, options = {}) {
  const {
    width = 512,
    height = 128,
    background = '#e8e6d9',
    color = '#18313a',
    accent = '#e25c43',
    fontSize = 58,
  } = options;
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  context.fillStyle = background;
  context.fillRect(0, 0, width, height);
  context.fillStyle = accent;
  context.fillRect(0, 0, width, Math.max(7, height * 0.09));
  context.fillStyle = color;
  context.font = `700 ${fontSize}px "Arial Narrow", "Trebuchet MS", sans-serif`;
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.fillText(text, width / 2, height * 0.57, width * 0.92);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.magFilter = THREE.NearestFilter;
  texture.anisotropy = 4;
  return texture;
}

export function createMaterials() {
  const asphaltMap = noisySurface(41, '#596064', ['#30383c', '#92948e', '#697174'], [24, 3]);
  const concreteMap = noisySurface(82, '#b7b7aa', ['#6c746f', '#e2dfcc', '#969b91'], [7, 7]);
  const groundMap = noisySurface(123, '#a29e81', ['#70785c', '#c9b98c', '#8b8b70'], [0.035, 0.035]);
  const padMap = noisySurface(164, '#969e99', ['#5b6864', '#c8c8b8', '#7f8983'], [0.12, 0.12]);
  const checkerMap = canvasTexture(128, (context, size) => {
    const cells = 8;
    const cell = size / cells;
    for (let z = 0; z < cells; z += 1) {
      for (let x = 0; x < cells; x += 1) {
        context.fillStyle = (x + z) % 2 ? '#e8e7dc' : '#263238';
        context.fillRect(x * cell, z * cell, cell, cell);
      }
    }
  }, [1, 1]);

  const materials = {
    asphalt: new THREE.MeshStandardMaterial({ map: asphaltMap, color: 0xdde0db, roughness: 0.96 }),
    concrete: new THREE.MeshStandardMaterial({ map: concreteMap, color: 0xd7d5c7, roughness: 0.93 }),
    concreteDark: new THREE.MeshStandardMaterial({ map: concreteMap, color: 0x8b9893, roughness: 0.96 }),
    pad: new THREE.MeshStandardMaterial({ map: padMap, color: 0xc2c8bd, roughness: 0.94 }),
    ground: new THREE.MeshStandardMaterial({ map: groundMap, color: 0xc8bea0, roughness: 1 }),
    curb: new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.82 }),
    whitePaint: new THREE.MeshStandardMaterial({ color: 0xe9e8d9, roughness: 0.8 }),
    yellowPaint: new THREE.MeshStandardMaterial({ color: 0xf1bb45, roughness: 0.78 }),
    redPaint: new THREE.MeshStandardMaterial({ color: 0xc94f3e, roughness: 0.82 }),
    tealPaint: new THREE.MeshStandardMaterial({ color: 0x267d81, roughness: 0.76 }),
    darkMetal: new THREE.MeshStandardMaterial({ color: 0x26373c, roughness: 0.68, metalness: 0.28 }),
    lightMetal: new THREE.MeshStandardMaterial({ color: 0x9ca9a5, roughness: 0.62, metalness: 0.22 }),
    checker: new THREE.MeshStandardMaterial({ map: checkerMap, roughness: 0.85 }),
    glass: new THREE.MeshStandardMaterial({ color: 0x6e9aa2, roughness: 0.3, metalness: 0.2 }),
    lampLens: new THREE.MeshStandardMaterial({ color: 0xf1e7c5, emissive: 0xd9c992, emissiveIntensity: 0.35, roughness: 0.42 }),
    fence: new THREE.MeshStandardMaterial({
      color: 0x81908d,
      roughness: 0.7,
      transparent: true,
      opacity: 0.2,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
  };

  const decal = (material, factor, units) => {
    material.depthWrite = true;
    material.polygonOffset = true;
    material.polygonOffsetFactor = factor;
    material.polygonOffsetUnits = units;
    return material;
  };
  materials.asphaltDecal = decal(materials.asphalt.clone(), -1, -1);
  decal(materials.curb, -1, -1);
  decal(materials.whitePaint, -2, -2);
  decal(materials.checker, -2, -2);
  return materials;
}
