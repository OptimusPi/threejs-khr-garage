import * as THREE from 'three';
import { buildProceduralVehicle, resolveArchetypeSpec } from '../src/engine/vehicleBuilder';
import { wheelContactPlaneY, type VehicleLoadout } from '../src/engine/vehicleSpecs';
import { formatKolmogorovByte, packKolmogorovByte } from '../src/engine/vehicleBlueprint';
import {
  evalHermitePointCurve,
  isDefaultKolmogorovTune,
  resolveEffectiveTorquePoints,
} from '../src/engine/kolmogorovTune';

export const OG_WIDTH = 1200;
export const OG_HEIGHT = 630;
const SSAA = 2;
const SW = OG_WIDTH * SSAA;
const SH = OG_HEIGHT * SSAA;

interface RasterTri {
  ax: number; ay: number; az: number;
  bx: number; by: number; bz: number;
  cx: number; cy: number; cz: number;
  au?: number; av?: number;
  bu?: number; bv?: number;
  cu?: number; cv?: number;
  wheelCap?: { preset: string; rimRatio: number; lightScale: number };
  r: number; g: number; b: number;
  alpha: number;
  doubleSided: boolean;
  sortDepth: number;
}

// Crisp 5x7 uppercase + digit + symbol technical bitmap font (rows MSB..LSB of 5-bit mask)
const FONT_5X7: Record<string, readonly number[]> = {
  ' ': [0, 0, 0, 0, 0, 0, 0],
  '0': [14, 17, 19, 21, 25, 17, 14],
  '1': [4, 12, 4, 4, 4, 4, 14],
  '2': [14, 17, 1, 6, 8, 16, 31],
  '3': [30, 1, 1, 14, 1, 1, 30],
  '4': [2, 6, 10, 18, 31, 2, 2],
  '5': [31, 16, 30, 1, 1, 17, 14],
  '6': [6, 8, 16, 30, 17, 17, 14],
  '7': [31, 1, 2, 4, 8, 8, 8],
  '8': [14, 17, 17, 14, 17, 17, 14],
  '9': [14, 17, 17, 15, 1, 2, 12],
  A: [14, 17, 17, 31, 17, 17, 17],
  B: [30, 17, 17, 30, 17, 17, 30],
  C: [14, 17, 16, 16, 16, 17, 14],
  D: [30, 17, 17, 17, 17, 17, 30],
  E: [31, 16, 16, 30, 16, 16, 31],
  F: [31, 16, 16, 30, 16, 16, 16],
  G: [14, 17, 16, 23, 17, 17, 15],
  H: [17, 17, 17, 31, 17, 17, 17],
  I: [14, 4, 4, 4, 4, 4, 14],
  J: [7, 2, 2, 2, 18, 18, 12],
  K: [17, 18, 20, 24, 20, 18, 17],
  L: [16, 16, 16, 16, 16, 16, 31],
  M: [17, 27, 21, 21, 17, 17, 17],
  N: [17, 25, 21, 19, 17, 17, 17],
  O: [14, 17, 17, 17, 17, 17, 14],
  P: [30, 17, 17, 30, 16, 16, 16],
  Q: [14, 17, 17, 17, 21, 18, 13],
  R: [30, 17, 17, 30, 20, 18, 17],
  S: [15, 16, 16, 14, 1, 1, 30],
  T: [31, 4, 4, 4, 4, 4, 4],
  U: [17, 17, 17, 17, 17, 17, 14],
  V: [17, 17, 17, 17, 17, 10, 4],
  W: [17, 17, 17, 21, 21, 27, 17],
  X: [17, 17, 10, 4, 10, 17, 17],
  Y: [17, 17, 10, 4, 4, 4, 4],
  Z: [31, 1, 2, 4, 8, 16, 31],
  x: [0, 0, 17, 10, 4, 10, 17],
  '-': [0, 0, 0, 31, 0, 0, 0],
  '.': [0, 0, 0, 0, 0, 12, 12],
  ':': [0, 12, 12, 0, 12, 12, 0],
  '/': [1, 2, 2, 4, 8, 8, 16],
  '+': [0, 4, 4, 31, 4, 4, 0],
  '_': [0, 0, 0, 0, 0, 0, 31],
  '(': [2, 4, 8, 8, 8, 4, 2],
  ')': [8, 4, 2, 2, 2, 4, 8],
  '%': [25, 26, 2, 4, 8, 19, 19],
};

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(typeAscii: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) out[4 + i] = typeAscii.charCodeAt(i);
  out.set(data, 8);
  const crc = crc32(out.subarray(4, 8 + data.length));
  dv.setUint32(8 + data.length, crc, false);
  return out;
}

async function deflateZlib(raw: Uint8Array): Promise<Uint8Array> {
  const cs = new CompressionStream('deflate');
  const writer = cs.writable.getWriter();
  const writePromise = writer.write(raw as unknown as BufferSource).then(() => writer.close());
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = cs.readable.getReader();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      total += value.byteLength;
    }
  }
  await writePromise;
  const out = new Uint8Array(total);
  let off = 0;
  for (const ch of chunks) {
    out.set(ch, off);
    off += ch.byteLength;
  }
  return out;
}

async function encodeRgbToPng(rgb: Uint8Array, width: number, height: number): Promise<Uint8Array> {
  const stride = width * 3;
  const filtered = new Uint8Array(height * (1 + stride));
  for (let y = 0; y < height; y++) {
    const srcRow = y * stride;
    const dstRow = y * (1 + stride);
    // Filter 1 (Sub) compresses studio gradients & flat CAD facets tightly
    filtered[dstRow] = 1;
    for (let x = 0; x < stride; x++) {
      const prev = x >= 3 ? rgb[srcRow + x - 3]! : 0;
      filtered[dstRow + 1 + x] = (rgb[srcRow + x]! - prev) & 0xff;
    }
  }

  const idatPayload = await deflateZlib(filtered);
  const ihdr = new Uint8Array(13);
  const ihdrDv = new DataView(ihdr.buffer);
  ihdrDv.setUint32(0, width, false);
  ihdrDv.setUint32(4, height, false);
  ihdr[8] = 8; // 8-bit
  ihdr[9] = 2; // Truecolor RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const cIhdr = makePngChunk('IHDR', ihdr);
  const cIdat = makePngChunk('IDAT', idatPayload);
  const cIend = makePngChunk('IEND', new Uint8Array(0));

  const png = new Uint8Array(sig.length + cIhdr.length + cIdat.length + cIend.length);
  let p = 0;
  png.set(sig, p); p += sig.length;
  png.set(cIhdr, p); p += cIhdr.length;
  png.set(cIdat, p); p += cIdat.length;
  png.set(cIend, p);
  return png;
}

function setPixelBlend(
  rgb: Uint8Array,
  w: number,
  h: number,
  x: number,
  y: number,
  r: number,
  g: number,
  b: number,
  a = 1,
): void {
  if (x < 0 || x >= w || y < 0 || y >= h) return;
  const idx = (y * w + x) * 3;
  if (a >= 0.999) {
    rgb[idx] = r;
    rgb[idx + 1] = g;
    rgb[idx + 2] = b;
    return;
  }
  const inv = 1 - a;
  rgb[idx] = Math.round(rgb[idx]! * inv + r * a);
  rgb[idx + 1] = Math.round(rgb[idx + 1]! * inv + g * a);
  rgb[idx + 2] = Math.round(rgb[idx + 2]! * inv + b * a);
}

function fillRect(
  rgb: Uint8Array,
  w: number,
  h: number,
  x0: number,
  y0: number,
  rw: number,
  rh: number,
  r: number,
  g: number,
  b: number,
  a = 1,
): void {
  const xs = Math.max(0, Math.floor(x0));
  const ys = Math.max(0, Math.floor(y0));
  const xe = Math.min(w, Math.ceil(x0 + rw));
  const ye = Math.min(h, Math.ceil(y0 + rh));
  for (let y = ys; y < ye; y++) {
    for (let x = xs; x < xe; x++) {
      setPixelBlend(rgb, w, h, x, y, r, g, b, a);
    }
  }
}

function strokeRect1px(
  rgb: Uint8Array,
  w: number,
  h: number,
  x0: number,
  y0: number,
  rw: number,
  rh: number,
  r: number,
  g: number,
  b: number,
  a = 1,
): void {
  fillRect(rgb, w, h, x0, y0, rw, 1, r, g, b, a);
  fillRect(rgb, w, h, x0, y0 + rh - 1, rw, 1, r, g, b, a);
  fillRect(rgb, w, h, x0, y0, 1, rh, r, g, b, a);
  fillRect(rgb, w, h, x0 + rw - 1, y0, 1, rh, r, g, b, a);
}

function drawText5x7(
  rgb: Uint8Array,
  w: number,
  h: number,
  text: string,
  x0: number,
  y0: number,
  scale: number,
  r: number,
  g: number,
  b: number,
  letterSpacing = 1,
): void {
  let cursorX = Math.round(x0);
  const baseY = Math.round(y0);
  for (let i = 0; i < text.length; i++) {
    const rawCh = text[i]!;
    const glyph = FONT_5X7[rawCh] ?? FONT_5X7[rawCh.toUpperCase()] ?? FONT_5X7[' ']!;
    for (let row = 0; row < 7; row++) {
      const mask = glyph[row]!;
      if (mask === 0) continue;
      for (let col = 0; col < 5; col++) {
        if ((mask & (1 << (4 - col))) !== 0) {
          fillRect(rgb, w, h, cursorX + col * scale, baseY + row * scale, scale, scale, r, g, b, 1);
        }
      }
    }
    cursorX += (5 + letterSpacing) * scale;
  }
}

function drawLine2D(
  rgb: Uint8Array,
  depth: Float32Array | null,
  w: number,
  h: number,
  x0: number,
  y0: number,
  z0: number,
  x1: number,
  y1: number,
  z1: number,
  r: number,
  g: number,
  b: number,
  alpha: number,
  thickness = 1,
): void {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const steps = Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)));
  if (steps <= 0 || steps > w * 3) return;
  const halfT = Math.floor(thickness * 0.5);
  for (let s = 0; s <= steps; s++) {
    const t = s / steps;
    const px = Math.round(x0 + dx * t);
    const py = Math.round(y0 + dy * t);
    const pz = z0 + (z1 - z0) * t;
    for (let oy = -halfT; oy <= halfT; oy++) {
      for (let ox = -halfT; ox <= halfT; ox++) {
        const xx = px + ox;
        const yy = py + oy;
        if (xx < 0 || xx >= w || yy < 0 || yy >= h) continue;
        if (depth) {
          const di = yy * w + xx;
          if (pz > depth[di]!) continue;
        }
        setPixelBlend(rgb, w, h, xx, yy, r, g, b, alpha);
      }
    }
  }
}

/**
 * Renders a `1200x630` OpenGraph / Twitter `summary_large_image` PNG of the actual 3D
 * `buildProceduralVehicle(loadout)` model using a 2x2-supersampled Z-buffer studio rasterizer.
 */
export async function renderVehicleOgPng(
  loadout: VehicleLoadout,
  geneHex: string,
  opts?: { view?: 'front' | 'rear' },
): Promise<Uint8Array> {
  const renderLoadout: VehicleLoadout =
    loadout.finish === 'cad-harlequin' && !loadout.bodyColorHex
      ? loadout
      : loadout;

  const rig = buildProceduralVehicle(renderLoadout);
  const ssRgb = new Uint8Array(SW * SH * 3);
  const ssDepth = new Float32Array(SW * SH);
  ssDepth.fill(1e9);

  try {
    rig.root.updateMatrixWorld(true);
    const spec = resolveArchetypeSpec(renderLoadout);
    const contactY = wheelContactPlaneY(rig.wheels);
    const fullBox = new THREE.Box3().setFromObject(rig.root);
    const boxCenter = fullBox.getCenter(new THREE.Vector3());
    const boxSize = fullBox.getSize(new THREE.Vector3());

    // 1. Studio Cyclorama Background (Poimandres dark asphalt neutral, zero purple)
    const horizonY = Math.round(SH * 0.46);
    for (let y = 0; y < SH; y++) {
      let br: number, bg: number, bb: number;
      if (y < horizonY) {
        const t = y / Math.max(1, horizonY);
        br = 15 + t * 9;
        bg = 18 + t * 11;
        bb = 24 + t * 14;
      } else {
        const t = (y - horizonY) / Math.max(1, SH - horizonY);
        br = 24 - t * 9;
        bg = 29 - t * 11;
        bb = 38 - t * 14;
      }
      for (let x = 0; x < SW; x++) {
        // Subtle warm-amber/cool-cyan studio spotlight behind the car on the right-center
        const dx = (x - SW * 0.62) / (SW * 0.42);
        const dy = (y - SH * 0.5) / (SH * 0.48);
        const glow = Math.max(0, 1 - (dx * dx + dy * dy)) * 13;
        const idx = (y * SW + x) * 3;
        ssRgb[idx] = Math.min(255, Math.round(br + glow * 0.95));
        ssRgb[idx + 1] = Math.min(255, Math.round(bg + glow * 1.05));
        ssRgb[idx + 2] = Math.min(255, Math.round(bb + glow * 1.2));
      }
    }

    // 2. Perspective Studio Camera framing the car cleanly to the right of the left telemetry card
    const span = Math.max(3.8, Math.max(boxSize.x, boxSize.z));
    const viewSignZ = opts?.view === 'rear' ? -1 : 1;
    const camPos = new THREE.Vector3(span * 0.96, contactY + boxSize.y * 1.06 + 0.42, viewSignZ * span * 1.14);
    const camTarget = new THREE.Vector3(boxCenter.x, contactY + boxSize.y * 0.44, boxCenter.z);
    const worldUp = new THREE.Vector3(0, 1, 0);

    const forward = camTarget.clone().sub(camPos).normalize();
    const right = forward.clone().cross(worldUp).normalize();
    const camUp = right.clone().cross(forward).normalize();
    const focalPx = SH / (2 * Math.tan((30 * Math.PI) / 180 / 2));
    const ppX = SW * 0.68;
    const ppY = SH * 0.51;

    const projectPoint = (wx: number, wy: number, wz: number): [number, number, number] | null => {
      const rx = wx - camPos.x;
      const ry = wy - camPos.y;
      const rz = wz - camPos.z;
      const cz = rx * forward.x + ry * forward.y + rz * forward.z;
      if (cz <= 0.25) return null;
      const cx = rx * right.x + ry * right.y + rz * right.z;
      const cy = rx * camUp.x + ry * camUp.y + rz * camUp.z;
      const sx = ppX + (cx / cz) * focalPx;
      const sy = ppY - (cy / cz) * focalPx;
      return [sx, sy, cz];
    };

    // 3. Elliptical Ground Ambient-Occlusion Shadow + CAD Floor Grid on y = contactY
    const halfFootX = boxSize.x * 0.54;
    const halfFootZ = boxSize.z * 0.52;
    for (let gz = -4.5; gz <= 4.5; gz += 0.045) {
      for (let gx = -2.4; gx <= 2.4; gx += 0.045) {
        const nx = (gx - boxCenter.x) / Math.max(0.4, halfFootX);
        const nz = (gz - boxCenter.z) / Math.max(0.6, halfFootZ);
        const r2 = nx * nx + nz * nz;
        if (r2 > 1.35) continue;
        const p = projectPoint(gx, contactY + 0.002, gz);
        if (!p) continue;
        const strength = Math.max(0, 1 - r2 / 1.35) * 0.42;
        fillRect(ssRgb, SW, SH, p[0] - 3, p[1] - 2, 7, 5, 6, 7, 10, strength);
      }
    }

    for (let g = -6; g <= 6; g += 0.5) {
      const major = Math.abs(g - Math.round(g)) < 1e-4;
      const alpha = major ? 0.22 : 0.09;
      const p0 = projectPoint(g, contactY, -6);
      const p1 = projectPoint(g, contactY, 6);
      if (p0 && p1) {
        drawLine2D(ssRgb, null, SW, SH, p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], 96, 114, 138, alpha, major ? 2 : 1);
      }
      const q0 = projectPoint(-6, contactY, g);
      const q1 = projectPoint(6, contactY, g);
      if (q0 && q1) {
        drawLine2D(ssRgb, null, SW, SH, q0[0], q0[1], q0[2], q1[0], q1[1], q1[2], 96, 114, 138, alpha, major ? 2 : 1);
      }
    }

    // 4. Extract & Shade 3D Mesh Triangles
    const keyDir = new THREE.Vector3(0.54, 0.76, 0.36 * viewSignZ).normalize();
    const fillDir = new THREE.Vector3(-0.66, 0.42, -0.62 * viewSignZ).normalize();
    const vA = new THREE.Vector3();
    const vB = new THREE.Vector3();
    const vC = new THREE.Vector3();
    const e1 = new THREE.Vector3();
    const e2 = new THREE.Vector3();
    const triNormal = new THREE.Vector3();
    const viewVec = new THREE.Vector3();
    const halfVec = new THREE.Vector3();

    const opaqueTris: RasterTri[] = [];
    const alphaTris: RasterTri[] = [];

    rig.root.traverseVisible((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      const geo = obj.geometry as THREE.BufferGeometry;
      const posAttr = geo.attributes.position as THREE.BufferAttribute | undefined;
      if (!posAttr || posAttr.count < 3) return;
      const uvAttr = geo.attributes.uv as THREE.BufferAttribute | undefined;
      const idxAttr = geo.index;
      const matList = (Array.isArray(obj.material) ? obj.material : [obj.material]) as THREE.MeshPhysicalMaterial[];
      if (matList.length === 0) return;

      const isWheelCapMesh = obj.name.startsWith('wheel_') || obj.parent?.name.startsWith('wheel_');
      const wheelPreset = renderLoadout.wheelPuck.preset ?? 'steelie';
      const wheelRimRatio = renderLoadout.wheelPuck.rimRatio ?? 0.58;

      const triCount = idxAttr ? Math.floor(idxAttr.count / 3) : Math.floor(posAttr.count / 3);
      const wm = obj.matrixWorld;
      const groups = geo.groups.length > 0 ? geo.groups : [{ start: 0, count: idxAttr ? idxAttr.count : posAttr.count, materialIndex: 0 }];

      const resolveMatForVertexStart = (vertIdx: number): { mat: THREE.MeshPhysicalMaterial; matIdx: number } => {
        for (const g of groups) {
          if (vertIdx >= g.start && vertIdx < g.start + g.count) {
            const mi = g.materialIndex ?? 0;
            return { mat: matList[mi] ?? matList[0]!, matIdx: mi };
          }
        }
        return { mat: matList[0]!, matIdx: 0 };
      };

      for (let t = 0; t < triCount; t++) {
        const { mat, matIdx } = resolveMatForVertexStart(t * 3);
        if (!mat || mat.visible === false) continue;

        const baseColor = mat.color ?? new THREE.Color(0x9ca3af);
        const emissive = mat.emissive ?? new THREE.Color(0x000000);
        const emIntensity = mat.emissiveIntensity ?? 0;
        const roughness = mat.roughness ?? 0.5;
        const metalness = mat.metalness ?? 0.15;
        const clearcoat = mat.clearcoat ?? 0;
        const isAlpha = Boolean(mat.transparent && (mat.opacity ?? 1) < 0.96);
        const opacity = isAlpha ? Math.max(0.28, mat.opacity ?? 0.36) : 1;
        const doubleSided = mat.side === THREE.DoubleSide || isAlpha;

        const i0 = idxAttr ? idxAttr.getX(t * 3) : t * 3;
        const i1 = idxAttr ? idxAttr.getX(t * 3 + 1) : t * 3 + 1;
        const i2 = idxAttr ? idxAttr.getX(t * 3 + 2) : t * 3 + 2;

        vA.fromBufferAttribute(posAttr, i0).applyMatrix4(wm);
        vB.fromBufferAttribute(posAttr, i1).applyMatrix4(wm);
        vC.fromBufferAttribute(posAttr, i2).applyMatrix4(wm);

        const pA = projectPoint(vA.x, vA.y, vA.z);
        const pB = projectPoint(vB.x, vB.y, vB.z);
        const pC = projectPoint(vC.x, vC.y, vC.z);
        if (!pA || !pB || !pC) continue;

        e1.subVectors(vB, vA);
        e2.subVectors(vC, vA);
        triNormal.crossVectors(e1, e2);
        const nLen = triNormal.length();
        if (nLen < 1e-9) continue;
        triNormal.multiplyScalar(1 / nLen);

        const cx = (vA.x + vB.x + vC.x) / 3;
        const cy = (vA.y + vB.y + vC.y) / 3;
        const cz = (vA.z + vB.z + vC.z) / 3;
        viewVec.set(camPos.x - cx, camPos.y - cy, camPos.z - cz).normalize();

        if (doubleSided && triNormal.dot(viewVec) < 0) {
          triNormal.negate();
        }

        const ndlKey = Math.max(0, triNormal.dot(keyDir));
        const ndlFill = Math.max(0, triNormal.dot(fillDir));
        const hemi = triNormal.y * 0.5 + 0.5;

        halfVec.addVectors(keyDir, viewVec).normalize();
        const ndh = Math.max(0, triNormal.dot(halfVec));
        const shininess = 18 + (1 - roughness) * 90 + clearcoat * 60;
        const specPow = Math.pow(ndh, shininess) * (0.14 + (1 - roughness) * 0.36 + clearcoat * 0.35 + metalness * 0.22);
        const fresnel = isAlpha ? Math.pow(1 - Math.max(0, triNormal.dot(viewVec)), 3) * 0.45 : 0;

        const diff = 0.26 + hemi * 0.25 + ndlKey * 0.72 + ndlFill * 0.26;
        // sRGB gamma lift so Three.js linear hex colors read true to viewport
        const linR = baseColor.r * diff + specPow * 0.96 + fresnel * 0.65 + emissive.r * emIntensity * 0.9;
        const linG = baseColor.g * diff + specPow * 0.98 + fresnel * 0.82 + emissive.g * emIntensity * 0.9;
        const linB = baseColor.b * diff + specPow * 1.04 + fresnel * 0.98 + emissive.b * emIntensity * 0.9;

        const toSrgbByte = (v: number) => Math.max(0, Math.min(255, Math.round(Math.pow(Math.max(0, v), 0.88) * 255)));
        const isWheelCap = Boolean(isWheelCapMesh && uvAttr && mat.name.endsWith('_FaceMat'));
        const rt: RasterTri = {
          ax: pA[0], ay: pA[1], az: pA[2],
          bx: pB[0], by: pB[1], bz: pB[2],
          cx: pC[0], cy: pC[1], cz: pC[2],
          ...(isWheelCap && uvAttr
            ? {
                au: uvAttr.getX(i0), av: uvAttr.getY(i0),
                bu: uvAttr.getX(i1), bv: uvAttr.getY(i1),
                cu: uvAttr.getX(i2), cv: uvAttr.getY(i2),
                wheelCap: {
                  preset: wheelPreset,
                  rimRatio: wheelRimRatio,
                  lightScale: Math.min(1.25, 0.45 + ndlKey * 0.65 + ndlFill * 0.28),
                },
              }
            : {}),
          r: toSrgbByte(linR),
          g: toSrgbByte(linG),
          b: toSrgbByte(linB),
          alpha: Math.min(0.88, opacity + fresnel * 0.5),
          doubleSided,
          sortDepth: (pA[2] + pB[2] + pC[2]) / 3,
        };

        if (isAlpha) alphaTris.push(rt);
        else opaqueTris.push(rt);
      }
    });

    const evalWheelCapRgb = (
      u: number,
      v: number,
      wc: NonNullable<RasterTri['wheelCap']>,
    ): [number, number, number] => {
      const du = (u - 0.5) * 2;
      const dv = (v - 0.5) * 2;
      const r = Math.hypot(du, dv);
      const ang = Math.atan2(dv, du);
      let cr = 34, cg = 38, cb = 46; // tire rubber sidewall
      const rr = wc.rimRatio;
      if (r > rr) {
        // Subtle tire sidewall rib
        if (Math.abs(r - (rr + (1 - rr) * 0.45)) < 0.035) {
          cr = 48; cg = 53; cb = 64;
        }
      } else {
        const rn = r / Math.max(0.15, rr);
        if (wc.preset === 'turbofan') {
          if (rn > 0.88) { cr = 234; cg = 179; cb = 8; } // gold outer lip
          else if (rn < 0.2) { cr = 239; cg = 68; cb = 68; } // red centerlock
          else if (rn < 0.3) { cr = 42; cg = 45; cb = 52; }
          else {
            const vane = Math.sin(ang * 16 + rn * 2.2) > 0;
            cr = vane ? 216 : 68; cg = vane ? 220 : 72; cb = vane ? 228 : 82;
          }
        } else if (wc.preset === 'beadlock') {
          if (rn > 0.84) { cr = 214; cg = 158; cb = 46; } // gold beadlock ring
          else if (rn < 0.28) { cr = 68; cg = 64; cb = 60; }
          else { cr = 146; cg = 98; cb = 57; } // bronze dish
        } else if (wc.preset === 'five-spoke' || wc.preset === 'rally') {
          if (rn > 0.9) { cr = 212; cg = 218; cb = 228; }
          else if (rn < 0.26) { cr = 164; cg = 172; cb = 184; }
          else {
            const nSpokes = wc.preset === 'rally' ? 10 : 5;
            const spokeWave = Math.cos(ang * nSpokes);
            if (spokeWave > (wc.preset === 'rally' ? 0.55 : 0.68)) {
              cr = 210; cg = 216; cb = 226;
            } else {
              cr = 26; cg = 29; cb = 36;
            }
          }
        } else {
          // Steelie silver-slate dish + vent ring + hubcap
          if (rn > 0.9) { cr = 198; cg = 205; cb = 216; }
          else if (rn > 0.62 && rn < 0.78 && Math.cos(ang * 8) > 0.35) { cr = 30; cg = 36; cb = 46; }
          else if (rn < 0.17) { cr = 220; cg = 38; cb = 38; }
          else if (rn > 0.48 && rn < 0.55) { cr = 59; cg = 130; cb = 246; }
          else { cr = 176; cg = 184; cb = 198; }
        }
      }
      const s = wc.lightScale;
      return [
        Math.min(255, Math.round(cr * s)),
        Math.min(255, Math.round(cg * s)),
        Math.min(255, Math.round(cb * s)),
      ];
    };

    const rasterizeTri = (tri: RasterTri, writeDepth: boolean) => {
      // Screen-space Y-down: CCW 3D front-face projects to negative signed area; doubleSided accepts both
      const area = (tri.bx - tri.ax) * (tri.cy - tri.ay) - (tri.by - tri.ay) * (tri.cx - tri.ax);
      if (Math.abs(area) < 0.05) return;
      if (!tri.doubleSided && area > 0) return;

      const xMin = Math.max(0, Math.floor(Math.min(tri.ax, tri.bx, tri.cx)));
      const xMax = Math.min(SW - 1, Math.ceil(Math.max(tri.ax, tri.bx, tri.cx)));
      const yMin = Math.max(0, Math.floor(Math.min(tri.ay, tri.by, tri.cy)));
      const yMax = Math.min(SH - 1, Math.ceil(Math.max(tri.ay, tri.by, tri.cy)));
      if (xMin > xMax || yMin > yMax) return;

      const invArea = 1 / area;
      const invZa = 1 / tri.az;
      const invZb = 1 / tri.bz;
      const invZc = 1 / tri.cz;
      const wc = tri.wheelCap;

      for (let py = yMin; py <= yMax; py++) {
        const sy = py + 0.5;
        for (let px = xMin; px <= xMax; px++) {
          const sx = px + 0.5;
          const w0 = ((tri.cx - tri.bx) * (sy - tri.by) - (tri.cy - tri.by) * (sx - tri.bx)) * invArea;
          const w1 = ((tri.ax - tri.cx) * (sy - tri.cy) - (tri.ay - tri.cy) * (sx - tri.cx)) * invArea;
          const w2 = 1 - w0 - w1;
          if (w0 < -1e-5 || w1 < -1e-5 || w2 < -1e-5) continue;

          const z = 1 / (w0 * invZa + w1 * invZb + w2 * invZc);
          const di = py * SW + px;
          if (z > ssDepth[di]!) continue;

          if (writeDepth) {
            ssDepth[di] = z;
            const ci = di * 3;
            if (wc && tri.au !== undefined && tri.bu !== undefined && tri.cu !== undefined && tri.av !== undefined && tri.bv !== undefined && tri.cv !== undefined) {
              const u = (w0 * tri.au * invZa + w1 * tri.bu * invZb + w2 * tri.cu * invZc) * z;
              const v = (w0 * tri.av * invZa + w1 * tri.bv * invZb + w2 * tri.cv * invZc) * z;
              const [wr, wg, wb] = evalWheelCapRgb(u, v, wc);
              ssRgb[ci] = wr;
              ssRgb[ci + 1] = wg;
              ssRgb[ci + 2] = wb;
            } else {
              ssRgb[ci] = tri.r;
              ssRgb[ci + 1] = tri.g;
              ssRgb[ci + 2] = tri.b;
            }
          } else {
            setPixelBlend(ssRgb, SW, SH, px, py, tri.r, tri.g, tri.b, tri.alpha);
          }
        }
      }
    };

    for (const tri of opaqueTris) rasterizeTri(tri, true);
    alphaTris.sort((a, b) => b.sortDepth - a.sortDepth);
    for (const tri of alphaTris) rasterizeTri(tri, false);

    // 5. Downsample 2x2 SSAA -> crisp 1200x630 RGB
    const outRgb = new Uint8Array(OG_WIDTH * OG_HEIGHT * 3);
    for (let y = 0; y < OG_HEIGHT; y++) {
      const sy0 = y * 2;
      const sy1 = sy0 + 1;
      for (let x = 0; x < OG_WIDTH; x++) {
        const sx0 = x * 2;
        const sx1 = sx0 + 1;
        const i00 = (sy0 * SW + sx0) * 3;
        const i10 = (sy0 * SW + sx1) * 3;
        const i01 = (sy1 * SW + sx0) * 3;
        const i11 = (sy1 * SW + sx1) * 3;
        const oi = (y * OG_WIDTH + x) * 3;
        outRgb[oi] = (ssRgb[i00]! + ssRgb[i10]! + ssRgb[i01]! + ssRgb[i11]! + 2) >> 2;
        outRgb[oi + 1] = (ssRgb[i00 + 1]! + ssRgb[i10 + 1]! + ssRgb[i01 + 1]! + ssRgb[i11 + 1]! + 2) >> 2;
        outRgb[oi + 2] = (ssRgb[i00 + 2]! + ssRgb[i10 + 2]! + ssRgb[i01 + 2]! + ssRgb[i11 + 2]! + 2) >> 2;
      }
    }

    // 6. Poimandres Technical Telemetry Overlay at native 1200x630
    strokeRect1px(outRgb, OG_WIDTH, OG_HEIGHT, 16, 16, OG_WIDTH - 32, OG_HEIGHT - 32, 42, 49, 64, 0.9);

    // Left HUD Panel backdrop (semi-translucent dark graphite, 1px hairline, zero glow)
    const hudX = 36;
    const hudY = 36;
    const hudW = 356;
    const hudH = 442;
    fillRect(outRgb, OG_WIDTH, OG_HEIGHT, hudX, hudY, hudW, hudH, 16, 19, 26, 0.84);
    strokeRect1px(outRgb, OG_WIDTH, OG_HEIGHT, hudX, hudY, hudW, hudH, 46, 53, 68, 1);

    // Brand Eyebrow
    fillRect(outRgb, OG_WIDTH, OG_HEIGHT, hudX + 18, hudY + 18, 8, 14, 251, 191, 36, 1);
    drawText5x7(outRgb, OG_WIDTH, OG_HEIGHT, 'KOLMOGOROV // KHR-3', hudX + 34, hudY + 18, 2, 232, 234, 239);

    // 32-Bit Gene Hex Hero Readout
    drawText5x7(outRgb, OG_WIDTH, OG_HEIGHT, geneHex, hudX + 18, hudY + 50, 4, 52, 211, 153, 1);

    // Archetype & Drivetrain Pill Row
    const archTitle = `${spec.shortLabel.toUpperCase()}  /  ${renderLoadout.drivetrain.toUpperCase()}${renderLoadout.addThrusters ? ' + 6DOF' : ''}`;
    drawText5x7(outRgb, OG_WIDTH, OG_HEIGHT, archTitle, hudX + 18, hudY + 92, 2, 251, 191, 36);

    fillRect(outRgb, OG_WIDTH, OG_HEIGHT, hudX + 18, hudY + 116, hudW - 36, 1, 44, 51, 66, 1);

    // Tabular Spec Rows
    const byteCode = formatKolmogorovByte(packKolmogorovByte(renderLoadout));
    const lenM = (spec.lengthM * renderLoadout.wheelbaseScale).toFixed(2);
    const widM = (spec.widthM * renderLoadout.trackScale).toFixed(2);
    const rows: readonly [string, string][] = [
      ['1B CODE', byteCode],
      ['MASS', `${Math.round(rig.mass.totalMassKg)} KG`],
      ['POWER', `${Math.round(rig.engineHp)} HP`],
      ['STANCE', `${lenM} X ${widM} M`],
      ['WHEELS', `${(renderLoadout.wheelPuck.preset ?? 'STEELIE').toUpperCase()} ${Math.round(renderLoadout.wheelPuck.radius * 2000)}MM`],
    ];
    rows.forEach(([k, v], idx) => {
      const ry = hudY + 132 + idx * 28;
      drawText5x7(outRgb, OG_WIDTH, OG_HEIGHT, k, hudX + 18, ry, 2, 138, 146, 162);
      drawText5x7(outRgb, OG_WIDTH, OG_HEIGHT, v, hudX + 142, ry, 2, 232, 235, 242);
    });

    // Mini Weighted-Hermite Engine Torque CurveLUT Plot
    const plotX = hudX + 18;
    const plotY = hudY + 286;
    const plotW = hudW - 36;
    const plotH = 136;
    fillRect(outRgb, OG_WIDTH, OG_HEIGHT, plotX, plotY, plotW, plotH, 12, 14, 20, 0.95);
    strokeRect1px(outRgb, OG_WIDTH, OG_HEIGHT, plotX, plotY, plotW, plotH, 42, 49, 64, 1);

    const tuneTag =
      renderLoadout.tune && !isDefaultKolmogorovTune(renderLoadout.tune)
        ? `TORQUE LUT 0x${(renderLoadout.tune.tuneByte & 0xff).toString(16).toUpperCase().padStart(2, '0')}`
        : 'TORQUE LUT STOCK';
    drawText5x7(outRgb, OG_WIDTH, OG_HEIGHT, tuneTag, plotX + 10, plotY + 10, 2, 148, 156, 172);

    for (let g = 1; g <= 3; g++) {
      const gy = plotY + 28 + Math.round(((plotH - 38) * g) / 4);
      fillRect(outRgb, OG_WIDTH, OG_HEIGHT, plotX + 8, gy, plotW - 16, 1, 34, 40, 52, 1);
    }

    const torquePts = resolveEffectiveTorquePoints(renderLoadout.tune);
    let prevPx = 0;
    let prevPy = 0;
    const curveSteps = 64;
    for (let i = 0; i <= curveSteps; i++) {
      const tx = i / curveSteps;
      const ty = Math.max(0, Math.min(1.08, evalHermitePointCurve(torquePts, tx)));
      const cx = plotX + 10 + tx * (plotW - 20);
      const cy = plotY + plotH - 12 - (ty / 1.08) * (plotH - 42);
      if (i > 0) {
        drawLine2D(outRgb, null, OG_WIDTH, OG_HEIGHT, prevPx, prevPy, 0, cx, cy, 0, 251, 191, 36, 1, 2);
      }
      prevPx = cx;
      prevPy = cy;
    }

    // Bottom Technical Footer Strip
    drawText5x7(
      outRgb,
      OG_WIDTH,
      OG_HEIGHT,
      'KHR_PHYSICS_RIGID_BODIES // ECCTRL SHAPECASTWHEEL // RAPIER WASM',
      36,
      OG_HEIGHT - 40,
      2,
      132,
      140,
      156,
    );

    return encodeRgbToPng(outRgb, OG_WIDTH, OG_HEIGHT);
  } finally {
    rig.dispose();
  }
}
