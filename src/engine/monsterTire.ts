import * as THREE from 'three';

/**
 * Low-poly geometric monster-truck tire: one lathed tire+rim profile, skewed paddle lugs,
 * and a hex hub. Spin axle along local X (same convention as `buildWheelPuckGroup`), so it
 * drops onto @pinkaphant/ecctrl/vehicle <ShapeCastWheel> the same way.
 *
 * Default (12 sides, 12 split lug pairs = 24 paddles) = 352 triangles; block chevrons = 304.
 *   lathe bands  3 * 2 * sides
 *   rim dish     sides
 *   inboard cap  sides, flat disc at the back edge (skipped when openInboard)
 *   hex hub      16
 *   lugs         per lug pair by style: split 20, block 16, notch 14, tractor 12, ramp 8
 *
 * Lug styles come from sinking lug-top vertices down onto their base vertices. Every face that
 * loses an edge that way collapses to zero area and is never emitted:
 *   split    two separate paddles per pair, alternating halves (not joined)             20
 *   block    full chevron block (two arms sharing the center cross-section)            16
 *   notch    one center-top vertex (trailing side) sunk: one side face per arm -> tri    14
 *   tractor  both center-top vertices sunk: lugs tallest at the shoulders, V tip flush   12
 *   ramp     all outer-top vertices sunk: end caps vanish, lugs ramp down to the tread    8
 */
export type LugStyle = 'split' | 'block' | 'notch' | 'tractor' | 'ramp';
const LUG_TRIS: Record<LugStyle, number> = { split: 20, block: 16, notch: 14, tractor: 12, ramp: 8 };

export interface MonsterTireSpec {
  sides: number;
  /** Lug pairs: 'split' places one paddle on each half; the other styles join each pair into a chevron. */
  lugs: number;
  radius: number;
  width: number;
  /** Lug height as a fraction of radius. */
  lugHeight: number;
  /** Chevron twist of each lug across the tread, in radians. */
  lugSkew: number;
  lugStyle?: LugStyle;
  /** Antiprism twist: the back ring turns half a step, so the tread band becomes zigzag triangles (same count). */
  twist?: boolean;
  openInboard: boolean;
}

export const DEFAULT_MONSTER_TIRE: MonsterTireSpec = {
  sides: 12,
  lugs: 12,
  radius: 0.62,
  width: 0.5,
  lugHeight: 0.12,
  lugSkew: 0.22,
  lugStyle: 'split',
  twist: true,
  openInboard: false,
};

/** Same builder, different math: tire families as parameter sets. */
export const TIRE_PRESETS: Record<string, MonsterTireSpec> = {
  monster: { ...DEFAULT_MONSTER_TIRE },
  tractor: { sides: 12, lugs: 10, radius: 0.62, width: 0.42, lugHeight: 0.2, lugSkew: 0.55, lugStyle: 'tractor', openInboard: false },
  atv: { sides: 12, lugs: 18, radius: 0.32, width: 0.26, lugHeight: 0.09, lugSkew: 0.12, lugStyle: 'ramp', openInboard: false },
  crawler: { sides: 12, lugs: 9, radius: 0.5, width: 0.36, lugHeight: 0.16, lugSkew: 0.08, lugStyle: 'block', openInboard: false },
};

/** Profile (outboard = +x) as [r / radius, x / width]. Bands between points get BAND_MATERIAL. */
const PROFILE: [number, number][] = [
  [0.57, 0.42], // bead: the single teal rim dish fans in from here
  [0.86, 0.5], // sidewall bulge
  [1.0, 0.36], // outboard shoulder
  [1.0, -0.5], // tread runs straight to the inboard edge; the back is one flat disc
];
const BAND_MATERIAL = [0, 0, 0]; // 0 rubber, 1 rim, 2 hub

export function monsterTireTriangleCount(spec: MonsterTireSpec): number {
  const n = Math.round(spec.sides);
  return (PROFILE.length - 1) * 2 * n + n + (spec.openInboard ? 0 : n) + 16 + LUG_TRIS[spec.lugStyle ?? 'block'] * Math.round(spec.lugs);
}

export function buildMonsterTireGeometry(spec: MonsterTireSpec, sideSign: 1 | -1 = 1): THREE.BufferGeometry {
  const n = Math.max(6, Math.min(32, Math.round(spec.sides)));
  const lugCount = Math.max(0, Math.min(48, Math.round(spec.lugs)));
  const R = spec.radius;
  const W = spec.width;
  const s = sideSign;

  const pos: number[] = [];
  const triMat: number[] = [];
  const a = new THREE.Vector3();
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();

  // Adds a triangle, flipping its winding so the face normal points along `outward`.
  const tri = (p: THREE.Vector3, q: THREE.Vector3, r: THREE.Vector3, outward: THREE.Vector3, mat: number) => {
    e1.subVectors(q, p);
    e2.subVectors(r, p);
    e1.cross(e2);
    if (e1.lengthSq() < 1e-14) return; // collapsed by a sunk vertex: zero area, never emitted
    const flip = e1.dot(outward) < 0;
    const [v1, v2] = flip ? [r, q] : [q, r];
    pos.push(p.x, p.y, p.z, v1.x, v1.y, v1.z, v2.x, v2.y, v2.z);
    triMat.push(mat);
  };
  const quad = (p00: THREE.Vector3, p01: THREE.Vector3, p11: THREE.Vector3, p10: THREE.Vector3, outward: THREE.Vector3, mat: number) => {
    tri(p00, p01, p11, outward, mat);
    tri(p00, p11, p10, outward, mat);
  };
  const lathe = (r: number, x: number, th: number) => new THREE.Vector3(s * x, r * Math.cos(th), r * Math.sin(th));
  // Back ring turned half a step (antiprism): the tread becomes zigzag triangles at zero extra cost.
  const ringOff = (i: number) => (spec.twist && i === PROFILE.length - 1 ? Math.PI / n : 0); // only the back ring turns

  // 1) Lathed tire + rim bands.
  for (let i = 0; i < PROFILE.length - 1; i++) {
    const [ra, xa] = PROFILE[i];
    const [rb, xb] = PROFILE[i + 1];
    // Outward normal of the profile segment in (x, r), pointing away from the tire's solid.
    const dx = (xb - xa) * W;
    const dr = (rb - ra) * R;
    for (let k = 0; k < n; k++) {
      const t0 = (k / n) * Math.PI * 2;
      const t1 = ((k + 1) / n) * Math.PI * 2;
      const tm = (t0 + t1) / 2;
      const outward = new THREE.Vector3(s * dr, -dx * Math.cos(tm), -dx * Math.sin(tm));
      const oa = ringOff(i);
      const ob = ringOff(i + 1);
      quad(lathe(ra * R, xa * W, t0 + oa), lathe(ra * R, xa * W, t1 + oa), lathe(rb * R, xb * W, t1 + ob), lathe(rb * R, xb * W, t0 + ob), outward, BAND_MATERIAL[i]);
    }
  }

  // 2) Rim dish (outboard, faces +X) and optional inboard cap (faces -X).
  const [r0, x0] = PROFILE[0];
  const dishX = x0 - 0.12; // one recessed teal cone: the only rim layer
  const [rL, xL] = PROFILE[PROFILE.length - 1];
  const outPlus = new THREE.Vector3(s, 0, 0);
  const outMinus = new THREE.Vector3(-s, 0, 0);
  for (let k = 0; k < n; k++) {
    const t0 = (k / n) * Math.PI * 2;
    const t1 = ((k + 1) / n) * Math.PI * 2;
    tri(new THREE.Vector3(s * dishX * W, 0, 0), lathe(r0 * R, x0 * W, t0), lathe(r0 * R, x0 * W, t1), outPlus, 1);
    if (!spec.openInboard) {
      const oL = ringOff(PROFILE.length - 1);
      tri(new THREE.Vector3(s * xL * W, 0, 0), lathe(rL * R, xL * W, t0 + oL), lathe(rL * R, xL * W, t1 + oL), outMinus, 0);
    }
  }

  // 3) Hex hub: tapered open-backed prism (12 side tris + 4 cap tris).
  const hubBack = 0.24 * R;
  const hubFront = 0.19 * R;
  const hx0 = (dishX - 0.01) * W;
  const hx1 = (dishX + 0.18) * W;
  const hex = (r: number, x: number, j: number) => lathe(r, x, (j / 6) * Math.PI * 2 + Math.PI / 6);
  for (let j = 0; j < 6; j++) {
    const tm = ((j + 0.5) / 6) * Math.PI * 2 + Math.PI / 6;
    const outward = new THREE.Vector3(0, Math.cos(tm), Math.sin(tm));
    quad(hex(hubBack, hx0, j), hex(hubBack, hx0, j + 1), hex(hubFront, hx1, j + 1), hex(hubFront, hx1, j), outward, 2);
  }
  for (let j = 1; j < 5; j++) tri(hex(hubFront, hx1, 0), hex(hubFront, hx1, j), hex(hubFront, hx1, j + 1), outPlus, 2);

  // 4) Chevron lugs: a left arm and a right arm meet at the tread centerline and share that
  //    cross-section, so the two inner end caps disappear: 16 tris per chevron instead of 2 x 10.
  //    Three cross-sections (outer-left, center, outer-right) of 4 verts each; no hidden bottom faces.
  const treadMinR = R * Math.cos(Math.PI / n); // flat chord dips inward between lathe vertices
  const base = treadMinR - 0.005 * R;
  const top = R * (1 + spec.lugHeight);
  const outerBase = 0.88 * R * Math.cos(Math.PI / n); // outer ends slope down so open bottoms stay buried
  const halfAng = (0.42 * Math.PI) / Math.max(1, lugCount);
  const style: LugStyle = spec.lugStyle ?? 'block';
  // Ramp lugs land on the tread at the shoulders; the others slope their buried ends onto the sidewall.
  const outerX = style === 'ramp' ? 0.36 : 0.48;
  const outerBaseR = style === 'ramp' ? base : outerBase;
  const sections = [
    // Inboard end (-x): ride the flat tread to the back edge and overhang it slightly, like 'split'.
    style === 'ramp'
      ? { x: -outerX * W, baseR: outerBaseR, topR: top - 0.04 * R }
      : { x: -0.505 * W, baseR: base, topR: top - 0.04 * R },
    { x: 0, baseR: base, topR: top },
    { x: outerX * W, baseR: outerBaseR, topR: top - 0.04 * R },
  ];
  // Which lug-top vertices get pushed down onto their base vertex (k = section, ti = 0 leading / 1 trailing).
  const sunk = (k: number, ti: number) =>
    (style === 'notch' && k === 1 && ti === 1) || (style === 'tractor' && k === 1) || (style === 'ramp' && k !== 1);
  if (style === 'split') {
    // Separate paddles alternating left/right halves, each sized by its own half's spacing.
    const paddles = lugCount * 2;
    for (let i = 0; i < paddles; i++) {
      const tc = ((i + 0.5) / paddles) * Math.PI * 2;
      const side = i % 2 === 0 ? 1 : -1;
      // Outboard ends slope into the bulged sidewall; inboard ends ride the flat tread out to the back
      // edge and overhang it by 1% of the width, flush to the eye but never coplanar (no z-fighting).
      const xs = [side * -0.06 * W, side > 0 ? 0.48 * W : -0.505 * W];
      const baseR = [base, side > 0 ? outerBase : base];
      const topR = [top, top - 0.04 * R];
      const v = (xi: number, ti: number, ri: number) => {
        const x = xs[xi];
        const th = tc + (ti === 0 ? -halfAng : halfAng) + spec.lugSkew * (x / W) * side;
        return lathe(ri === 0 ? baseR[xi] : topR[xi], x, th);
      };
      const center = new THREE.Vector3();
      for (const xi of [0, 1]) for (const ti of [0, 1]) for (const ri of [0, 1]) center.add(v(xi, ti, ri));
      center.multiplyScalar(1 / 8);
      const face = (p: THREE.Vector3[]) => {
        a.set(0, 0, 0);
        for (const q of p) a.add(q);
        a.multiplyScalar(1 / p.length).sub(center);
        quad(p[0], p[1], p[2], p[3], a.clone(), 0);
      };
      face([v(0, 0, 1), v(0, 1, 1), v(1, 1, 1), v(1, 0, 1)]); // top
      face([v(0, 0, 0), v(0, 1, 0), v(0, 1, 1), v(0, 0, 1)]); // inner end
      face([v(1, 0, 0), v(1, 1, 0), v(1, 1, 1), v(1, 0, 1)]); // outer end (sloped into the sidewall)
      face([v(0, 0, 0), v(1, 0, 0), v(1, 0, 1), v(0, 0, 1)]); // leading side
      face([v(0, 1, 0), v(1, 1, 0), v(1, 1, 1), v(0, 1, 1)]); // trailing side
    }
  }
  for (let i = 0; style !== 'split' && i < lugCount; i++) {
    const tc = ((i + 0.5) / lugCount) * Math.PI * 2;
    // Both arms sweep back from the center tip, making a V.
    const v = (k: number, ti: number, ri: number) => {
      const sec = sections[k];
      const th = tc + (ti === 0 ? -halfAng : halfAng) + spec.lugSkew * (Math.abs(sec.x) / W);
      return lathe(ri === 0 || sunk(k, ti) ? sec.baseR : sec.topR, sec.x, th);
    };
    for (let k = 0; k < 2; k++) {
      const center = new THREE.Vector3();
      for (const kk of [k, k + 1]) for (const ti of [0, 1]) for (const ri of [0, 1]) center.add(v(kk, ti, ri));
      center.multiplyScalar(1 / 8);
      const face = (p: THREE.Vector3[]) => {
        a.set(0, 0, 0);
        for (const q of p) a.add(q);
        a.multiplyScalar(1 / p.length).sub(center);
        quad(p[0], p[1], p[2], p[3], a.clone(), 0);
      };
      face([v(k, 0, 1), v(k, 1, 1), v(k + 1, 1, 1), v(k + 1, 0, 1)]); // top
      face([v(k, 0, 0), v(k + 1, 0, 0), v(k + 1, 0, 1), v(k, 0, 1)]); // leading side
      face([v(k, 1, 0), v(k + 1, 1, 0), v(k + 1, 1, 1), v(k, 1, 1)]); // trailing side
      const endK = k === 0 ? 0 : 2; // outer end cap of this arm
      face([v(endK, 0, 0), v(endK, 1, 0), v(endK, 1, 1), v(endK, 0, 1)]);
    }
  }

  // Sort triangles by material so each material is one contiguous draw group.
  const order = triMat.map((m, i) => [m, i] as const).sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  const sorted = new Float32Array(pos.length);
  order.forEach(([, i], o) => sorted.set(pos.slice(i * 9, i * 9 + 9), o * 9));
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(sorted, 3));
  let start = 0;
  for (const m of [0, 1, 2]) {
    const count = triMat.filter((t) => t === m).length * 3;
    if (count) geo.addGroup(start, count, m);
    start += count;
  }
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return geo;
}

/** Tire group with rubber / rim / hub materials, named like `buildWheelPuckGroup` output. */
export function buildMonsterTireGroup(
  spec: MonsterTireSpec,
  sideSign: 1 | -1,
  name: string,
  colors: { rubber?: THREE.ColorRepresentation; rim?: THREE.ColorRepresentation; hub?: THREE.ColorRepresentation } = {},
): THREE.Group {
  const mat = (color: THREE.ColorRepresentation, suffix: string, metalness: number, roughness: number) =>
    new THREE.MeshStandardMaterial({ name: `${name}_${suffix}`, color, metalness, roughness, flatShading: true });
  const mesh = new THREE.Mesh(buildMonsterTireGeometry(spec, sideSign), [
    mat(colors.rubber ?? 0x26282c, 'Rubber', 0.05, 0.9),
    mat(colors.rim ?? 0x3aa0c0, 'Rim', 0.3, 0.45),
    mat(colors.hub ?? 0xd9b4c0, 'Hub', 0.4, 0.4),
  ]);
  mesh.name = `${name}_MonsterTire`;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  const group = new THREE.Group();
  group.name = name;
  group.add(mesh);
  return group;
}
