// Headless software rasterizer: renders the procedural vehicle to PNG views so we can SEE the hull.
// Usage: node --import tsx render.ts <outPrefix> [indexed|legacy] [wire]
import * as THREE from 'three';
import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const [, , outPrefix = 'out', modeArg = 'indexed', wireArg = ''] = process.argv;
(globalThis as any).location = { search: modeArg === 'indexed' ? '?hull=indexed' : '' };
(globalThis as any).window = undefined;

const { buildProceduralVehicle } = await import('../src/engine/vehicleBuilder');
const loadoutMod = await import('../src/engine/vehicleSpecs').catch(() => null);

function findDefaultLoadout(): any {
  if (loadoutMod) for (const v of Object.values(loadoutMod)) if (v && typeof v === 'object' && 'archetype' in (v as any)) return v;
  throw new Error('no default loadout');
}
const loadout = { ...findDefaultLoadout(), ...(process.env.ARCH ? { archetype: process.env.ARCH } : {}) };
const rig: any = buildProceduralVehicle(loadout);
const root: THREE.Object3D = rig.root ?? rig.scene ?? rig.group ?? rig;
const windowProgress = Number(process.env.WINDOW_OPEN ?? 0);
const doorProgress = Number(process.env.DOOR_OPEN ?? 0);
for (const joint of rig.joints) {
  const node = rig.partsByName.get(joint.nodeName);
  if (!node) continue;
  if (joint.role === 'glass') {
    node.position.y += joint.axis[1] * joint.limits[1] * windowProgress;
  } else if (joint.role === 'door_fl' || joint.role === 'door_fr') {
    const target = joint.role === 'door_fl' ? -1.08 : 1.08;
    node.rotation.y = target * doorProgress;
  }
}
root.updateMatrixWorld(true);

type Tri = { p: THREE.Vector3[]; c: THREE.Color; alpha: number; name: string };
const tris: Tri[] = [];
const hide = (process.env.HIDE ?? '').split(',').filter(Boolean);
const only = (process.env.ONLY ?? '').split(',').filter(Boolean);
root.traverse((o: any) => {
  if (!o.isMesh || !o.visible) return;
  let chain = ''; for (let q: any = o; q; q = q.parent) chain += '/' + q.name;
  if (hide.some((h) => chain.includes(h))) return;
  if (only.length && !only.some((h) => chain.includes(h))) return;
  const g: THREE.BufferGeometry = o.geometry;
  const pos = g.getAttribute('position');
  if (!pos) return;
  const m = Array.isArray(o.material) ? o.material[0] : o.material;
  const c = m?.color ? (m.color as THREE.Color).clone() : new THREE.Color(0.7, 0.7, 0.7);
  const alpha = m?.transparent ? (m.opacity ?? 1) : 1;
  const idx = g.getIndex();
  const n = idx ? idx.count : pos.count;
  const v = (i: number) => new THREE.Vector3().fromBufferAttribute(pos, idx ? idx.getX(i) : i).applyMatrix4(o.matrixWorld);
  for (let i = 0; i + 2 < n; i += 3) tris.push({ p: [v(i), v(i + 1), v(i + 2)], c, alpha, name: o.name });
});

const W = 900, H = 520;
function render(eye: THREE.Vector3, target: THREE.Vector3, file: string, fovScale = 1) {
  const cam = new THREE.PerspectiveCamera(28 / fovScale, W / H, 0.05, 100);
  cam.position.copy(eye); cam.lookAt(target); cam.updateMatrixWorld(); cam.updateProjectionMatrix();
  const vp = new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
  const zbuf = new Float32Array(W * H).fill(Infinity);
  const img = new Float32Array(W * H * 3);
  for (let i = 0; i < W * H; i++) { const t = i / W / H; img.set([0.93 - 0.1 * t, 0.94 - 0.1 * t, 0.96 - 0.08 * t], i * 3); }
  const light = new THREE.Vector3(0.4, 0.8, 0.45).normalize();
  const fill = new THREE.Vector3(-0.6, 0.2, -0.5).normalize();
  const opaque = tris.filter((t) => t.alpha >= 1), clear = tris.filter((t) => t.alpha < 1);
  const draw = (t: Tri, blend: boolean) => {
    const n = new THREE.Vector3().subVectors(t.p[1], t.p[0]).cross(new THREE.Vector3().subVectors(t.p[2], t.p[0]));
    if (n.lengthSq() < 1e-16) return;
    n.normalize();
    const toEye = new THREE.Vector3().subVectors(eye, t.p[0]);
    const back = n.dot(toEye) < 0;
    const nn = back ? n.clone().negate() : n;
    let shade = 0.28 + 0.62 * Math.max(0, nn.dot(light)) + 0.18 * Math.max(0, nn.dot(fill));
    // view-dependent rim to read curvature
    const ndv = Math.abs(nn.dot(toEye.normalize()));
    shade += 0.12 * Math.pow(1 - ndv, 3);
    let col = [t.c.r * shade, t.c.g * shade, t.c.b * shade];
    if (back) col = [0.9, 0.1, 0.6]; // magenta = we are seeing a backface (inverted/missing skin)
    const s = t.p.map((p) => { const q = p.clone().applyMatrix4(vp); return [(q.x * 0.5 + 0.5) * W, (1 - (q.y * 0.5 + 0.5)) * H, q.z]; });
    const minX = Math.max(0, Math.floor(Math.min(s[0][0], s[1][0], s[2][0]))), maxX = Math.min(W - 1, Math.ceil(Math.max(s[0][0], s[1][0], s[2][0])));
    const minY = Math.max(0, Math.floor(Math.min(s[0][1], s[1][1], s[2][1]))), maxY = Math.min(H - 1, Math.ceil(Math.max(s[0][1], s[1][1], s[2][1])));
    const area = (s[1][0] - s[0][0]) * (s[2][1] - s[0][1]) - (s[2][0] - s[0][0]) * (s[1][1] - s[0][1]);
    if (Math.abs(area) < 1e-9) return;
    for (let y = minY; y <= maxY; y++) for (let x = minX; x <= maxX; x++) {
      const px = x + 0.5, py = y + 0.5;
      const w0 = ((s[1][0] - px) * (s[2][1] - py) - (s[2][0] - px) * (s[1][1] - py)) / area;
      const w1 = ((s[2][0] - px) * (s[0][1] - py) - (s[0][0] - px) * (s[2][1] - py)) / area;
      const w2 = 1 - w0 - w1;
      if (w0 < 0 || w1 < 0 || w2 < 0) continue;
      const z = w0 * s[0][2] + w1 * s[1][2] + w2 * s[2][2];
      const k = y * W + x;
      if (z >= zbuf[k]) continue;
      if (blend) { for (let c = 0; c < 3; c++) img[k * 3 + c] = img[k * 3 + c] * (1 - t.alpha) + col[c] * t.alpha; }
      else { zbuf[k] = z; img.set(col, k * 3); }
    }
    if (wireArg === 'wire' && !blend) {
      for (let e = 0; e < 3; e++) {
        const a = s[e], b = s[(e + 1) % 3];
        const steps = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]));
        for (let i = 0; i <= steps; i++) {
          const f = i / Math.max(1, steps); const x = Math.floor(a[0] + (b[0] - a[0]) * f), y = Math.floor(a[1] + (b[1] - a[1]) * f);
          if (x < 0 || y < 0 || x >= W || y >= H) continue;
          const z = a[2] + (b[2] - a[2]) * f, k = y * W + x;
          if (z <= zbuf[k] + 2e-4) img.set([0.1, 0.1, 0.12], k * 3);
        }
      }
    }
  };
  for (const t of opaque) draw(t, false);
  for (const t of clear) draw(t, true);
  const raw = Buffer.alloc((W * 3 + 1) * H);
  for (let y = 0; y < H; y++) {
    raw[y * (W * 3 + 1)] = 0;
    for (let x = 0; x < W; x++) for (let c = 0; c < 3; c++) {
      const v = Math.pow(Math.min(1, Math.max(0, img[(y * W + x) * 3 + c])), 1 / 1.1);
      raw[y * (W * 3 + 1) + 1 + x * 3 + c] = Math.round(v * 255);
    }
  }
  const crcT = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b: Buffer) => { let c = 0xffffffff; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type: string, data: Buffer) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const cr = Buffer.alloc(4); cr.writeUInt32BE(crc(td)); return Buffer.concat([len, td, cr]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4); ihdr[8] = 8; ihdr[9] = 2;
  writeFileSync(file, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
}

const box = new THREE.Box3();
for (const t of tris) for (const p of t.p) box.expandByPoint(p);
const c = box.getCenter(new THREE.Vector3());
const d = 9;
render(new THREE.Vector3(c.x + d * 0.62, c.y + d * 0.28, c.z + d * 0.72), c, `${outPrefix}_34front.png`);
render(new THREE.Vector3(c.x - d * 0.62, c.y + d * 0.32, c.z - d * 0.72), c, `${outPrefix}_34rear.png`);
render(new THREE.Vector3(c.x + d, c.y, c.z), c, `${outPrefix}_side.png`);
render(new THREE.Vector3(c.x, c.y + 0.2, c.z + d), c, `${outPrefix}_front.png`);
render(new THREE.Vector3(c.x + 0.01, c.y + d, c.z), c, `${outPrefix}_top.png`);
console.log('tris', tris.length, 'bbox', box.min.toArray().map((v) => v.toFixed(2)), box.max.toArray().map((v) => v.toFixed(2)));
