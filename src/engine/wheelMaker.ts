import * as THREE from 'three';
import type { WheelPresetId, WheelPuckSpec } from './vehicleSpecs';

export const WHEEL_LIBRARY_PRESETS: { id: WheelPresetId; label: string }[] = [
  { id: 'steelie', label: 'Truck Steelie' },
  { id: 'rally', label: 'Rally Gravel' },
  { id: 'five-spoke', label: '5-Spoke Alloy' },
  { id: 'turbofan', label: 'Aero Turbofan' },
  { id: 'beadlock', label: '4x4 Beadlock' },
  { id: 'lunar-mesh', label: 'Apollo Lunar Mesh' },
];

const capCache = new Map<string, THREE.CanvasTexture>();
let treadCache: THREE.CanvasTexture | null = null;

/**
 * Draws 2D wheel-face art onto a single canvas texture so a 12-gon puck renders in 48 triangles.
 * UV cap circle is centered at (0.5, 0.5) with outer tire perimeter at radius 0.5 (`C = S * 0.5`).
 * Returns null in headless Node environments lacking DOM canvas APIs.
 */
function getWheelCapTexture(preset: WheelPresetId, rimRatio: number): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const clampedRatio = THREE.MathUtils.clamp(rimRatio, 0.44, 0.76);
  const key = `${preset}:${clampedRatio.toFixed(2)}`;
  const hit = capCache.get(key);
  if (hit) return hit;

  const S = 512;
  const C = S * 0.5; // Exact UV radius 0.5 maps to pixel radius C
  const U = S / 256;
  const canvas = document.createElement('canvas');
  canvas.width = S;
  canvas.height = S;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  // 1. Full-bleed rubber tire base covering the UV square + concentric sidewall rings up to r = C
  ctx.fillStyle = '#1b1d21';
  ctx.fillRect(0, 0, S, S);
  circle(ctx, C, C, C, '#1e2126');
  circle(ctx, C, C, C * 0.94, '#252930');
  circle(ctx, C, C, C * 0.88, '#191b1f');
  strokeCircle(ctx, C, C, C * 0.82, '#2d3139', 3 * U);

  const rRim = C * clampedRatio;

  if (preset === 'steelie') {
    // Classic 90s truck silver steelie (matches refs/kolmogorov-pickup.jpg)
    circle(ctx, C, C, rRim, '#adb4be');
    strokeCircle(ctx, C, C, rRim * 0.94, '#6e7682', 5 * U);
    circle(ctx, C, C, rRim * 0.82, '#9aa2ae');
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      ctx.save();
      ctx.translate(C + Math.cos(a) * rRim * 0.61, C + Math.sin(a) * rRim * 0.61);
      ctx.rotate(a);
      ctx.fillStyle = '#202329';
      ctx.beginPath();
      ctx.roundRect(-rRim * 0.08, -rRim * 0.13, rRim * 0.16, rRim * 0.26, 4 * U);
      ctx.fill();
      ctx.restore();
    }
    circle(ctx, C, C, rRim * 0.42, '#bfc6d0');
    strokeCircle(ctx, C, C, rRim * 0.42, '#5c636e', 3 * U);
    drawLugs(ctx, C, rRim * 0.29, 5, '#2b2f36', 4.5 * U);
    circle(ctx, C, C, rRim * 0.16, '#2b2f36');
  } else if (preset === 'rally') {
    // White tarmac/gravel rally dish
    circle(ctx, C, C, rRim, '#f1f5f9');
    strokeCircle(ctx, C, C, rRim * 0.92, '#cbd5e1', 4 * U);
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      ctx.save();
      ctx.translate(C + Math.cos(a) * rRim * 0.74, C + Math.sin(a) * rRim * 0.74);
      ctx.rotate(a);
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(-rRim * 0.05, -rRim * 0.09, rRim * 0.1, rRim * 0.18);
      ctx.restore();
    }
    strokeCircle(ctx, C, C, rRim * 0.52, '#2563eb', 4 * U);
    drawLugs(ctx, C, rRim * 0.3, 5, '#334155', 4.5 * U);
    circle(ctx, C, C, rRim * 0.15, '#dc2626');
  } else if (preset === 'five-spoke') {
    // Dark barrel + front-leading red brake caliper peek + machined upright 5-spoke star
    circle(ctx, C, C, rRim, '#14161a');
    ctx.fillStyle = '#dc2626';
    ctx.beginPath();
    ctx.arc(C, C, rRim * 0.68, -0.5, 0.5);
    ctx.arc(C, C, rRim * 0.42, 0.5, -0.5, true);
    ctx.closePath();
    ctx.fill();
    strokeCircle(ctx, C, C, rRim * 0.95, '#d4d8df', 7 * U);
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2 + Math.PI; // i=0 spoke points straight UP (canvas -Y -> v=1 -> +Y car-up)
      ctx.save();
      ctx.translate(C, C);
      ctx.rotate(a);
      ctx.fillStyle = '#cbd2dc';
      ctx.beginPath();
      ctx.moveTo(-rRim * 0.14, rRim * 0.18);
      ctx.lineTo(-rRim * 0.09, rRim * 0.93);
      ctx.lineTo(rRim * 0.09, rRim * 0.93);
      ctx.lineTo(rRim * 0.14, rRim * 0.18);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
    circle(ctx, C, C, rRim * 0.28, '#949ca8');
    drawLugs(ctx, C, rRim * 0.19, 5, '#1f2329', 4.5 * U);
    circle(ctx, C, C, rRim * 0.09, '#18181b');
  } else if (preset === 'turbofan') {
    // Group B / Cyberpunk radial vane turbofan + gold lip + red centerlock
    circle(ctx, C, C, rRim, '#18181b');
    strokeCircle(ctx, C, C, rRim * 0.95, '#eab308', 6 * U);
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      ctx.strokeStyle = i % 2 === 0 ? '#e4e4e7' : '#52525b';
      ctx.lineWidth = 4 * U;
      ctx.beginPath();
      ctx.moveTo(C + Math.cos(a) * rRim * 0.28, C + Math.sin(a) * rRim * 0.28);
      ctx.lineTo(C + Math.cos(a + 0.18) * rRim * 0.88, C + Math.sin(a + 0.18) * rRim * 0.88);
      ctx.stroke();
    }
    circle(ctx, C, C, rRim * 0.26, '#27272a');
    circle(ctx, C, C, rRim * 0.15, '#ef4444');
  } else if (preset === 'lunar-mesh') {
    // Apollo Lunar Rover woven titanium wire-mesh tire + gold/orange Kapton hub dome
    ctx.fillStyle = '#3f4652';
    ctx.fillRect(0, 0, S, S);
    circle(ctx, C, C, C, '#525b68');
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * Math.PI * 2;
      ctx.strokeStyle = i % 2 === 0 ? '#cbd5e1' : '#94a3b8';
      ctx.lineWidth = 2.4 * U;
      ctx.beginPath();
      ctx.moveTo(C + Math.cos(a) * rRim, C + Math.sin(a) * rRim);
      ctx.lineTo(C + Math.cos(a + 0.26) * C * 0.98, C + Math.sin(a + 0.26) * C * 0.98);
      ctx.moveTo(C + Math.cos(a) * rRim, C + Math.sin(a) * rRim);
      ctx.lineTo(C + Math.cos(a - 0.26) * C * 0.98, C + Math.sin(a - 0.26) * C * 0.98);
      ctx.stroke();
    }
    strokeCircle(ctx, C, C, C * 0.96, '#94a3b8', 4 * U);
    circle(ctx, C, C, rRim, '#cbd5e1');
    strokeCircle(ctx, C, C, rRim * 0.93, '#475569', 4 * U);
    circle(ctx, C, C, rRim * 0.84, '#ea580c');
    circle(ctx, C, C, rRim * 0.68, '#d97706');
    circle(ctx, C, C, rRim * 0.44, '#f59e0b');
    drawLugs(ctx, C, rRim * 0.76, 8, '#1e293b', 3.6 * U);
    circle(ctx, C, C, rRim * 0.18, '#b45309');
  } else {
    // 4x4 Bronze Beadlock
    circle(ctx, C, C, rRim, '#926239');
    strokeCircle(ctx, C, C, rRim * 0.93, '#d69e2e', 9 * U);
    drawLugs(ctx, C, rRim * 0.93, 12, '#1c1917', 3.2 * U);
    circle(ctx, C, C, rRim * 0.72, '#292524');
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      circle(ctx, C + Math.cos(a) * rRim * 0.52, C + Math.sin(a) * rRim * 0.52, rRim * 0.12, '#784f2b');
    }
    circle(ctx, C, C, rRim * 0.28, '#44403c');
    drawLugs(ctx, C, rRim * 0.19, 6, '#d6d3d1', 4.5 * U);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.userData.sharedWheelCache = true;
  // Module cache owns this texture. Fiber dispose on wheel unmount must not free it.
  tex.dispose = () => {};
  tex.needsUpdate = true;
  capCache.set(key, tex);
  return tex;
}

function getWheelTreadTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  if (treadCache) return treadCache;
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  // Cylinder barrel maps U (canvas X) around circumference and V (canvas Y) across tire width
  ctx.fillStyle = '#1b1d21';
  ctx.fillRect(0, 0, 128, 128);
  ctx.fillStyle = '#111317';
  for (let x = 0; x < 128; x += 16) {
    ctx.fillRect(x, 8, 7, 50);
    ctx.fillRect((x + 8) % 128, 70, 7, 50);
  }
  ctx.fillStyle = '#252930';
  ctx.fillRect(0, 38, 128, 5);
  ctx.fillRect(0, 85, 128, 5);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.repeat.set(3, 1);
  tex.userData.sharedWheelCache = true;
  tex.dispose = () => {};
  treadCache = tex;
  return tex;
}

function circle(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, fill: string): void {
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
}

function strokeCircle(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, stroke: string, lw: number): void {
  ctx.strokeStyle = stroke;
  ctx.lineWidth = lw;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.stroke();
}

function drawLugs(ctx: CanvasRenderingContext2D, c: number, orbit: number, n: number, color: string, rad = 4.5): void {
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    circle(ctx, c + Math.cos(a) * orbit, c + Math.sin(a) * orbit, rad, color);
  }
}


export const DEFAULT_WHEEL_PUCK: WheelPuckSpec = {
  preset: 'steelie',
  sides: 12,
  radius: 0.36,
  width: 0.24,
  rimRatio: 0.58,
  cullInnerBackface: false,
};

/**
 * Aligns planar cap UVs on an axle-X wheel cap so `u = 0.5 + 0.5 * (z / R)` (+Z car-forward)
 * and `v = 0.5 + 0.5 * (y / R)` (+Y car-up), keeping spokes upright and tire rings exact at r = 0.5
 * on both left (+X) and right (-X) wheels.
 */
function alignCapUvsToCarYZ(geo: THREE.BufferGeometry, R: number, startVert = 0, endVert?: number): void {
  const pos = geo.attributes.position;
  const uv = geo.attributes.uv;
  if (!pos || !uv) return;
  const limit = endVert ?? pos.count;
  const inv2R = 0.5 / Math.max(1e-4, R);
  for (let i = startVert; i < limit; i++) {
    const y = pos.getY(i);
    const z = pos.getZ(i);
    uv.setXY(i, 0.5 + z * inv2R, 0.5 + y * inv2R);
  }
  uv.needsUpdate = true;
}

/**
 * Builds a single-mesh Kolmogorov N-gon wheel puck (default 12-gon = 48 tris total, or 36 with outboard-only cap)
 * with spin axle aligned along local +-X for @pinkaphant/ecctrl/vehicle <ShapeCastWheel>,
 * pairing low-poly cylinder geometry with 2D rim and tire textures.
 */
export function buildWheelPuckGroup(
  spec: WheelPuckSpec,
  sideSign: 1 | -1,
  name: string,
  flatShading = true
): THREE.Group {
  const sides = Math.max(5, Math.min(24, Math.round(spec.sides)));
  const R = Math.max(0.12, spec.radius);
  const W = Math.max(0.06, spec.width);
  const preset = spec.preset ?? 'steelie';
  const flat = flatShading !== false;

  const group = new THREE.Group();
  group.name = name;

  const treadTex = getWheelTreadTexture();
  const capTex = getWheelCapTexture(preset, spec.rimRatio);

  const treadMat = new THREE.MeshStandardMaterial({
    name: `${name}_TreadMat`,
    color: treadTex ? 0xffffff : 0x1e2024,
    map: treadTex,
    roughness: 0.88,
    metalness: 0.05,
    flatShading: flat,
  });

  const capMat = new THREE.MeshStandardMaterial({
    name: `${name}_FaceMat`,
    color: capTex ? 0xffffff : 0x9aa2ae,
    map: capTex,
    roughness: 0.45,
    metalness: 0.3,
    flatShading: flat,
  });

  const innerMat = new THREE.MeshStandardMaterial({
    name: `${name}_InboardMat`,
    color: 0x181a1e,
    roughness: 0.85,
    metalness: 0.1,
    flatShading: flat,
  });

  if (spec.cullInnerBackface) {
    // Open cylinder barrel (2 * sides tris) + single outboard N-gon cap (sides tris) = 36 tris at 12-gon!
    const rawBarrel = new THREE.CylinderGeometry(R, R, W, sides, 1, true);
    rawBarrel.rotateZ(Math.PI / 2);
    const barrelGeo = rawBarrel.index ? rawBarrel.toNonIndexed() : rawBarrel;
    if (rawBarrel.index) rawBarrel.dispose();
    barrelGeo.computeVertexNormals();

    const barrel = new THREE.Mesh(barrelGeo, treadMat);
    barrel.name = `${name}_PuckBarrel`;
    barrel.castShadow = true;
    barrel.receiveShadow = true;

    const rawCap = new THREE.CircleGeometry(R, sides);
    rawCap.rotateY(sideSign > 0 ? Math.PI / 2 : -Math.PI / 2);
    rawCap.translate(sideSign * W * 0.5, 0, 0);
    const capGeo = rawCap.index ? rawCap.toNonIndexed() : rawCap;
    if (rawCap.index) rawCap.dispose();
    alignCapUvsToCarYZ(capGeo, R);
    capGeo.computeVertexNormals();

    const cap = new THREE.Mesh(capGeo, capMat);
    cap.name = `${name}_PuckFace`;
    cap.castShadow = true;
    group.add(barrel, cap);
  } else {
    // Single closed CylinderGeometry: group 0 = barrel, group 1 = -X cap (after +90deg Z), group 2 = +X cap (after +90deg Z)
    const rawPuck = new THREE.CylinderGeometry(R, R, W, sides, 1, false);
    rawPuck.rotateZ(Math.PI / 2);
    const puckGeo = rawPuck.index ? rawPuck.toNonIndexed() : rawPuck;
    if (rawPuck.index) rawPuck.dispose();
    for (const grp of puckGeo.groups) {
      if (grp.materialIndex === 1 || grp.materialIndex === 2) {
        alignCapUvsToCarYZ(puckGeo, R, grp.start, grp.start + grp.count);
      }
    }
    puckGeo.computeVertexNormals();

    // After rotateZ(+PI/2): group 1 (-X) is outboard on right (sideSign < 0); group 2 (+X) is outboard on left (sideSign > 0)
    const mats = sideSign > 0 ? [treadMat, innerMat, capMat] : [treadMat, capMat, innerMat];
    const puck = new THREE.Mesh(puckGeo, mats);
    puck.name = `${name}_Puck`;
    puck.castShadow = true;
    puck.receiveShadow = true;
    group.add(puck);
  }

  return group;
}
