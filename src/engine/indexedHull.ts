import * as THREE from 'three';
import { computeUnitFaceNormal, computeUnitThicknessOffset } from './cadLoft';
import { resolveFrame, type MasterHullFrame, type MasterHullOptions } from './masterHull';
import { DOOR_SHUT_LINE_M, computeTruckSlicePlanes, type HullBodyKind, type TruckSlicePlanes, type TruckSpec } from './truckSpec';
import type { ArchetypeSpec, VehicleLoadout } from './vehicleSpecs';

/**
 * Parametric, topologically-connected pickup hull.
 *
 * The body is ONE indexed surface built on a (station × row) grid straight from the spec.
 * Every vertex exists exactly once; panels are face subsets of that surface; seams are grid
 * lines placed exactly at the spec's slice planes. Nothing is sliced, welded, or deduplicated
 * by distance afterwards, so two panels can never own coincident copies of the same surface.
 *
 * Thickening uses one mitered inward offset per shared vertex, so adjacent panels also share
 * their inner vertices. At a seam the two panels' jamb walls are the same quad with opposite
 * winding (enclosed, never visible) — not two same-facing coplanar faces.
 */

export type HullPanelId =
  | 'nose' | 'hood' | 'fender_fl' | 'fender_fr'
  | 'cab' | 'door_fl' | 'door_fr' | 'door_rl' | 'door_rr'
  | 'bed' | 'rear_quarters' | 'trunk' | 'liftgate' | 'tail_corner_l' | 'tail_corner_r' | 'tailgate'
  | 'apron'
  | 'windshield' | 'backlight' | 'glass_door_fl' | 'glass_door_fr' | 'glass_door_rl' | 'glass_door_rr' | 'glass_quarter_l' | 'glass_quarter_r';

export const HULL_GLASS_IDS: ReadonlySet<HullPanelId> = new Set<HullPanelId>([
  'windshield', 'backlight', 'glass_door_fl', 'glass_door_fr', 'glass_door_rl', 'glass_door_rr', 'glass_quarter_l', 'glass_quarter_r',
]);

export interface IndexedHull {
  spec: TruckSpec;
  frame: MasterHullFrame;
  planes: TruckSlicePlanes;
  /** Shared vertex pool (outer skin). */
  positions: [number, number, number][];
  /** Outward-wound triangles, indices into `positions`. */
  triangles: [number, number, number][];
  /** Panel owning each triangle (same length as `triangles`). */
  faceTags: HullPanelId[];
  /** Mitered inward unit-thickness offset per vertex (multiply by panel thickness). */
  offsets: [number, number, number][];
  stations: number[];
  rows: { side: number; greenhouse: number; across: number; seamRow: number };
}

export interface PanelSolid {
  id: HullPanelId;
  /** Local vertex pool: outer vertices then their inner (offset) twins. */
  positions: [number, number, number][];
  /** Closed, consistently wound 2-manifold. */
  triangles: [number, number, number][];
  /** Global hull vertex id for each local vertex (inner twins encoded as -1 - id). */
  sourceIds: number[];
}

/** Named surface-shape parameters. Every field has a unit and a legal range (`HULL_SHAPE_RANGES`). */
export interface HullShapeSpec {
  /** Radial gap between tire and wheel-arch edge (m). */
  archClearanceM: number;
  /** Rounding radius where the side wall turns into the hood / roof / deck (m). */
  shoulderRadiusM: number;
  /** Hood centreline rise above its outer edge (m). */
  hoodCrownM: number;
  /** Roof centreline rise above its outer edge (m). */
  roofCrownM: number;
  /** Character (crease) line height as a fraction of sill→belt height (–). */
  characterLineY: number;
  /** How far the character line stands proud of the side (m). */
  characterLineDepthM: number;
  /** Vertical half-width of the character line (m). */
  characterLineWidthM: number;
  /** Outward wheel-arch flare at the arch lip (m). */
  flareOutM: number;
  /** Distance over which the flare blends back into the side (m). */
  flareRunM: number;
}

export const HULL_SHAPE_RANGES: { readonly [K in keyof HullShapeSpec]: readonly [number, number] } = {
  archClearanceM: [0.005, 0.08],
  // Lower bound > 0: the shoulder arc is what keeps the hood seam off the side wall.
  shoulderRadiusM: [0.01, 0.15],
  hoodCrownM: [0, 0.08],
  roofCrownM: [0, 0.08],
  characterLineY: [0.2, 0.95],
  characterLineDepthM: [0, 0.025],
  characterLineWidthM: [0.01, 0.15],
  flareOutM: [0, 0.08],
  flareRunM: [0.02, 0.4],
};

export const DEFAULT_HULL_SHAPE: HullShapeSpec = {
  archClearanceM: 0.02,
  shoulderRadiusM: 0.05,
  hoodCrownM: 0.025,
  roofCrownM: 0.02,
  characterLineY: 0.72,
  characterLineDepthM: 0.008,
  characterLineWidthM: 0.04,
  flareOutM: 0.025,
  flareRunM: 0.18,
};

export function resolveHullShape(over: Partial<HullShapeSpec> = {}): HullShapeSpec {
  const out = { ...DEFAULT_HULL_SHAPE };
  for (const k of Object.keys(HULL_SHAPE_RANGES) as (keyof HullShapeSpec)[]) {
    const [lo, hi] = HULL_SHAPE_RANGES[k];
    out[k] = THREE.MathUtils.clamp(over[k] ?? out[k], lo, hi);
  }
  return out;
}

export interface IndexedHullOptions extends MasterHullOptions {
  /** Mesh resolution only (1–4). Never changes the shape. */
  lod?: number;
  shape?: Partial<HullShapeSpec>;
}

/** All tessellation density derives from one `lod` integer. */
export function lodResolution(lod = 1) {
  const l = THREE.MathUtils.clamp(Math.round(lod), 1, 4);
  return { NS: 2 * l, NG: l, NA1: l, NA2: 2 * l, maxStepM: 0.55 / l, archSegs: 6 * l };
}

/** Face normals within this angle count as one direction when mitering offsets. */
const NORMAL_MERGE_COS = Math.cos(THREE.MathUtils.degToRad(2));
/** Stations closer than this fraction of the nominal step merge into the seam station. */
const STATION_MERGE_FRACTION = 1 / 25;
/** Dense samples per profile curve before arc-length resampling. */
const DENSE = 48;

const clamp = THREE.MathUtils.clamp;
const lerp = THREE.MathUtils.lerp;

type P2 = [number, number];

/**
 * Resample a polyline into `n` segments. Spacing measure = arc length + turning angle × (length/π),
 * so bends (shoulder, crease) attract rows instead of relying on hand-placed spacings.
 */
function resample(poly: P2[], n: number): P2[] {
  let len = 0;
  for (let i = 1; i < poly.length; i++) len += Math.hypot(poly[i][0] - poly[i - 1][0], poly[i][1] - poly[i - 1][1]);
  const bendScale = len / Math.PI;
  const w = [0];
  for (let i = 1; i < poly.length; i++) {
    const ds = Math.hypot(poly[i][0] - poly[i - 1][0], poly[i][1] - poly[i - 1][1]);
    let dth = 0;
    if (i >= 2) {
      const a1 = Math.atan2(poly[i - 1][1] - poly[i - 2][1], poly[i - 1][0] - poly[i - 2][0]);
      const a2 = Math.atan2(poly[i][1] - poly[i - 1][1], poly[i][0] - poly[i - 1][0]);
      dth = Math.abs(Math.atan2(Math.sin(a2 - a1), Math.cos(a2 - a1)));
    }
    w.push(w[i - 1] + ds + dth * bendScale);
  }
  const total = w[w.length - 1];
  const out: P2[] = [poly[0]];
  let j = 1;
  for (let k = 1; k < n; k++) {
    const target = (total * k) / n;
    while (j < w.length - 1 && w[j] < target) j++;
    const span = w[j] - w[j - 1];
    const f = span > 0 ? (target - w[j - 1]) / span : 0;
    out.push([lerp(poly[j - 1][0], poly[j][0], f), lerp(poly[j - 1][1], poly[j][1], f)]);
  }
  out.push(poly[poly.length - 1]);
  return out;
}

/** Quadratic ease: tangent-continuous with the constant section at t = 0. */
const easeIn = (t: number): number => t * t;

interface Station { z: number; prio: number }

function buildStations(
  required: Station[],
  zRear: number,
  zRearTop: number,
  zFront: number,
  maxStep: number,
  minGap: number,
): number[] {
  const inRange = required
    .filter((s) => s.z > zRearTop + minGap && s.z <= zFront)
    .sort((a, b) => a.z - b.z);
  // Merge near-coincident requirements, keeping the higher-priority (seam) station.
  // Never drop a seam station (prio >= 2) if the previous one is also a seam.
  const merged: Station[] = [];
  for (const s of inRange) {
    const last = merged[merged.length - 1];
    if (last && s.z - last.z < minGap && !(s.prio >= 2 && last.prio >= 2)) {
      if (s.prio > last.prio) merged[merged.length - 1] = s;
      continue;
    }
    merged.push(s);
  }
  if (merged.length === 0 || merged[merged.length - 1].z < zFront) merged.push({ z: zFront, prio: 3 });
  const out = [zRear];
  let prev = zRearTop;
  for (const s of merged) {
    const n = Math.max(1, Math.ceil((s.z - prev) / maxStep));
    for (let k = 1; k < n; k++) out.push(lerp(prev, s.z, k / n));
    out.push(s.z);
    prev = s.z;
  }
  return out;
}

export function archetypeSpecToTruckSpec(
  spec: ArchetypeSpec,
  loadout: Partial<Pick<VehicleLoadout, 'fourDoor' | 'wheelbaseScale' | 'trackScale'>> = {},
): TruckSpec {
  const wb = loadout.wheelbaseScale ?? 1;
  const ts = loadout.trackScale ?? 1;
  let bodyKind: HullBodyKind = 'pickup';
  let id: TruckSpec['id'] = 'pickup-2door';
  let doorLenFractionOfCab = 0.72;
  let rearDoors = false;
  let rearDoorLenFractionOfCab: number | undefined;

  if (spec.id === 'pickup-ext') {
    id = 'pickup-ext-cab';
    rearDoors = Boolean(loadout.fourDoor);
    doorLenFractionOfCab = rearDoors ? 0.56 : 0.62;
    rearDoorLenFractionOfCab = 0.26;
  } else if (spec.id === 'car-2door-trunk') {
    bodyKind = 'coupe';
    id = 'car-2door-trunk';
    doorLenFractionOfCab = 0.62;
  } else if (spec.id === 'car-4door-trunk') {
    bodyKind = 'sedan';
    id = 'car-4door-trunk';
    doorLenFractionOfCab = 0.44;
    rearDoors = true;
    rearDoorLenFractionOfCab = 0.44;
  } else if (spec.id === 'minivan') {
    bodyKind = 'minivan';
    id = 'minivan';
    doorLenFractionOfCab = 0.30;
    rearDoors = true;
    rearDoorLenFractionOfCab = 0.36;
  } else if (spec.id === 'suv-4door') {
    bodyKind = 'suv';
    id = 'suv-4door';
    doorLenFractionOfCab = 0.34;
    rearDoors = true;
    rearDoorLenFractionOfCab = 0.32;
  }

  return {
    id,
    bodyKind,
    label: spec.label,
    shortLabel: spec.shortLabel,
    lengthM: spec.lengthM * wb,
    widthM: spec.widthM * ts,
    chassisBottomY: spec.chassisBottomY,
    beltlineY: spec.beltlineY,
    roofY: spec.roofY,
    hoodLenM: spec.hoodLenM * wb,
    cabLenM: spec.cabLenM * wb,
    bedLenM: spec.rearLenM * wb,
    doorLenFractionOfCab,
    ...(rearDoors ? { rearDoors: true, rearDoorLenFractionOfCab } : {}),
    tailCornerLenM: Math.min(0.22 * wb, Math.max(0.08, spec.rearLenM * wb * 0.4)),
    hoodSeamInsetM: 0.14,
    bedFloorAboveChassisM: 0.062,
    bedWallThicknessM: 0.06,
    tailgateRakeDeg: spec.tailRakeDeg,
    hoodSlopeDeg: spec.hoodSlopeDeg,
    windshieldDeg: spec.windshieldDeg,
    backlightDeg: spec.backlightDeg,
    tumblehomeDeg: spec.tumblehomeDeg,
    approachDeg: spec.approachDeg,
    departureDeg: spec.departureDeg,
    noseTaperRatio: spec.noseTaperRatio,
    tailTaperRatio: spec.tailTaperRatio,
    rockerTuckM: spec.rockerTuckM,
    frontAxleZ: spec.axleZList[0] * wb,
    rearAxleZ: spec.axleZList[spec.axleZList.length - 1] * wb,
    panelThicknessM: 0.02,
    baseMassKg: spec.baseMassKg,
    engineHp: spec.engineHp,
  };
}

export function buildArchetypeIndexedHull(
  spec: ArchetypeSpec,
  options: IndexedHullOptions = {},
  loadout?: Partial<Pick<VehicleLoadout, 'fourDoor' | 'wheelbaseScale' | 'trackScale'>>,
): IndexedHull {
  return buildIndexedHull(archetypeSpecToTruckSpec(spec, loadout), options);
}

export function buildIndexedHull(spec: TruckSpec, options: IndexedHullOptions = {}): IndexedHull {
  const bodyKind: HullBodyKind = spec.bodyKind ?? 'pickup';
  const frame = resolveFrame(spec, options);
  const planes = computeTruckSlicePlanes(spec);
  const { NS, NG, NA1, NA2, maxStepM: maxStep, archSegs } = lodResolution(options.lod);
  const shape = resolveHullShape(options.shape);
  const t = spec.panelThicknessM;
  /** Thinnest side band allowed over an arch: the skin plus its inner offset must fit. */
  const minSkinBandM = 2 * t;
  const halfW = spec.widthM * 0.5;
  const shutHalf = spec.rearDoors && planes.zRearDoorRear !== undefined ? DOOR_SHUT_LINE_M * 0.5 : 0;

  // ---- Profile functions (same design intent as masterHull) ----
  const xNoseOut = Math.max(planes.xSeam + 0.04, halfW * (1 - clamp(spec.noseTaperRatio, 0, 0.35)));
  const xTailOut = Math.max(planes.xSeam + 0.04, halfW * (1 - clamp(spec.tailTaperRatio, 0, 0.35)));
  const xBeltAt = (z: number): number => {
    if (z >= planes.zCowl) return lerp(halfW, xNoseOut, easeIn(clamp((z - planes.zCowl) / (planes.zFront - planes.zCowl), 0, 1)));
    if (z <= planes.zCabBack) return lerp(halfW, xTailOut, easeIn(clamp((planes.zCabBack - z) / (planes.zCabBack - planes.zRear), 0, 1)));
    return halfW;
  };
  const beltAt = (z: number): number => {
    if (z >= planes.zCowl) return lerp(frame.beltY, frame.yNoseBelt, easeIn(clamp((z - planes.zCowl) / (planes.zFront - planes.zCowl), 0, 1)));
    if (z <= planes.zCabBack) return lerp(frame.beltY, frame.yRearBelt, easeIn(clamp((planes.zCabBack - z) / (planes.zCabBack - frame.zRearTop), 0, 1)));
    return frame.beltY;
  };
  const xOutAt = (z: number, y: number): number => {
    const xb = xBeltAt(z);
    if (y <= frame.beltY) {
      const tt = clamp((y - frame.ySill) / (beltAt(z) - frame.ySill), 0, 1);
      return xb - spec.rockerTuckM * (1 - tt) * (1 - tt);
    }
    const tt = clamp((y - frame.beltY) / (frame.roofY - frame.beltY), 0, 1);
    return xb + (frame.xRoofOut - halfW) * tt;
  };
  const arches = [
    { cz: spec.rearAxleZ, cy: frame.hubY, r: frame.wheelRadius + shape.archClearanceM },
    { cz: spec.frontAxleZ, cy: frame.hubY, r: frame.wheelRadius + shape.archClearanceM },
  ].filter((a) => frame.ySill < a.cy + a.r);
  const bottomAt = (z: number): number => {
    let y = frame.ySill;
    for (const a of arches) {
      const dz = z - a.cz;
      if (Math.abs(dz) < a.r) y = Math.max(y, a.cy + Math.sqrt(a.r * a.r - dz * dz));
    }
    return Math.min(y, beltAt(z) - minSkinBandM);
  };
  /** Smooth bump: 1 inside `d <= 0`, cosine fall-off to 0 over `run`. */
  const falloff = (d: number, run: number): number => (d <= 0 ? 1 : d >= run ? 0 : 0.5 * (1 + Math.cos((Math.PI * d) / run)));
  const flareAt = (z: number, y: number): number => {
    let g = 0;
    for (const a of arches) {
      g = Math.max(g, falloff(Math.abs(z - a.cz) - a.r, shape.flareRunM) * falloff(y - (a.cy + a.r), shape.flareRunM));
    }
    return shape.flareOutM * g;
  };
  const creaseAt = (z: number, y: number): number => {
    const yc = frame.ySill + shape.characterLineY * (beltAt(z) - frame.ySill);
    const u = (y - yc) / shape.characterLineWidthM;
    return shape.characterLineDepthM * Math.exp(-u * u);
  };
  const wallXAt = (z: number, y: number): number => xOutAt(z, y) + creaseAt(z, y) + flareAt(z, y);
  const crownAt = (z: number): number => {
    if (z >= planes.zCowl) return shape.hoodCrownM;
    if (z >= frame.zRoofFront) return lerp(shape.roofCrownM, shape.hoodCrownM, (z - frame.zRoofFront) / (planes.zCowl - frame.zRoofFront));
    if (z >= frame.zRoofRear) return shape.roofCrownM;
    if (z > planes.zCabBack) return lerp(0, shape.roofCrownM, (z - planes.zCabBack) / (frame.zRoofRear - planes.zCabBack));
    return 0;
  };
  const topAt = (z: number): number => {
    if (z >= frame.zRoofRear && z <= frame.zRoofFront) return frame.roofY;
    if (z > frame.zRoofFront && z < planes.zCowl) return lerp(frame.roofY, frame.beltY, (z - frame.zRoofFront) / (planes.zCowl - frame.zRoofFront));
    if (z > planes.zCabBack && z < frame.zRoofRear) return lerp(frame.beltY, frame.roofY, (z - planes.zCabBack) / (frame.zRoofRear - planes.zCabBack));
    return beltAt(z);
  };
  const tailRun = frame.zRearTop - planes.zRear;
  const rearZAt = (y: number): number => planes.zRear + tailRun * clamp((y - frame.ySill) / Math.max(0.1, frame.yRearBelt - frame.ySill), 0, 1);

  // ---- Stations: every seam plane is an exact grid line ----
  const required: Station[] = [
    planes.zTailCorner, planes.zCabBack, planes.zCowl, frame.zRoofFront, frame.zRoofRear,
    ...(planes.zRearDoorRear !== undefined ? [planes.zRearDoorRear] : []),
    ...(shutHalf > 0 ? [planes.zDoorRear - shutHalf, planes.zDoorRear + shutHalf] : [planes.zDoorRear]),
  ].map((z) => ({ z, prio: 2 }));
  for (const a of arches) {
    for (let k = 0; k <= archSegs; k++) required.push({ z: a.cz + a.r * Math.cos((Math.PI * k) / archSegs), prio: 1 });
  }
  const stations = buildStations(required, planes.zRear, frame.zRearTop, planes.zFront, maxStep, maxStep * STATION_MERGE_FRACTION);

  // ---- Vertices: one per (station, row, side); collapsed greenhouse rows alias the belt vertex ----
  const R = NS + 1 + NG + NA1 + NA2; // rows per half-section, last row is the centerline
  const seamRow = NS + NG + NA1;
  const positions: [number, number, number][] = [];
  const idx: number[][][] = [[], []]; // idx[side][station][row], side 0 = +x (left), 1 = -x (right)
  const greenhouseStations: boolean[] = [];
  for (let s = 0; s < stations.length; s++) {
    const zs = stations[s];
    const isRearEnd = s === 0;
    const half: [number, number, number][] = [];
    const yBot = bottomAt(zs), yBelt = beltAt(zs), yTop = topAt(zs);
    // Section curve (half, +x): wall → shoulder arc → crowned top → centreline.
    const crown = Math.min(crownAt(zs), 0.25 * (yTop - yBot));
    const yEdge = yTop - crown; // top surface height at the shoulder tangent point
    const rS = Math.min(shape.shoulderRadiusM, 0.5 * (yEdge - yBot), 0.5 * wallXAt(zs, yEdge));
    const yWallTop = yEdge - rS;
    const hasGreenhouse = yWallTop > yBelt;
    greenhouseStations.push(hasGreenhouse);
    const wallPoly = (y0: number, y1: number): P2[] =>
      Array.from({ length: DENSE + 1 }, (_, i) => { const y = lerp(y0, y1, i / DENSE); return [wallXAt(zs, y), y]; });
    const x0 = wallXAt(zs, yWallTop);
    const xInner = x0 - rS; // shoulder ends here; crown spans xInner → 0
    const xSeamEff = Math.min(planes.xSeam, xInner); // seam never lands on the shoulder arc
    const crownY = (x: number): number => yTop - crown * (x / xInner) * (x / xInner);
    const crownPoly = (xa: number, xb: number): P2[] =>
      Array.from({ length: DENSE + 1 }, (_, i) => { const x = lerp(xa, xb, i / DENSE); return [x, crownY(x)]; });
    const arcPoly: P2[] = Array.from({ length: DENSE + 1 }, (_, i) => {
      const th = (Math.PI * 0.5 * i) / DENSE;
      return [xInner + rS * Math.cos(th), yWallTop + rS * Math.sin(th)];
    });
    const sideRows = resample(wallPoly(yBot, hasGreenhouse ? yBelt : yWallTop), NS);
    const greenRows = hasGreenhouse ? resample(wallPoly(yBelt, yWallTop), NG).slice(1) : Array.from({ length: NG }, () => sideRows[NS]);
    const outerTop = xSeamEff < xInner ? [...arcPoly, ...crownPoly(xInner, xSeamEff).slice(1)] : arcPoly;
    const outerRows = resample(outerTop, NA1).slice(1);
    const innerRows = resample(crownPoly(xSeamEff, 0), NA2).slice(1);
    innerRows[innerRows.length - 1] = [0, yTop];
    for (const [x, y] of [...sideRows, ...greenRows, ...outerRows, ...innerRows]) {
      half.push([x, y, isRearEnd ? rearZAt(y) : zs]);
    }

    for (let side = 0; side < 2; side++) {
      const row: number[] = [];
      for (let r = 0; r < R; r++) {
        if (!hasGreenhouse && r > NS && r <= NS + NG) { row.push(row[NS]); continue; }
        if (side === 1 && r === R - 1) { row.push(idx[0][s][r]); continue; }
        const [x, y, z] = half[r];
        row.push(positions.push([side === 0 ? x : -x, y, z]) - 1);
      }
      idx[side][s] = row;
    }
  }

  // ---- Faces ----
  const triangles: [number, number, number][] = [];
  const faceTags: HullPanelId[] = [];
  const pushTri = (a: number, b: number, c: number, tag: HullPanelId): void => {
    if (a === b || b === c || a === c) return; // exact topological collapse, no epsilon
    triangles.push([a, b, c]);
    faceTags.push(tag);
  };
  const tagFor = (zm: number, r: number, side: 0 | 1, station: number): HullPanelId | null => {
    const L = side === 0;
    const sideBand = r < NS;
    const green = r >= NS && r < NS + NG && greenhouseStations[station] && greenhouseStations[station + 1];
    const outer = r < seamRow;
    if (zm > planes.zCowl) return outer ? (L ? 'fender_fl' : 'fender_fr') : 'hood';
    if (zm > planes.zCabBack) {
      if (shutHalf > 0 && (sideBand || green) && Math.abs(zm - planes.zDoorRear) < shutHalf) return null; // shut line
      const doorBand = sideBand || (green && zm < frame.zRoofFront);
      const inside = r >= seamRow; // inboard of the pillars
      if (inside && zm > frame.zRoofFront) return 'windshield';
      if (inside && zm < frame.zRoofRear) return 'backlight';
      // The door opening follows the whole side quad through the sloped A pillar.
      // Stopping glass at zRoofFront turns that entire triangular side into solid cab.
      if (green && zm > planes.zDoorRear) return L ? 'glass_door_fl' : 'glass_door_fr';
      if (green && planes.zRearDoorRear !== undefined && zm > planes.zRearDoorRear) return L ? 'glass_door_rl' : 'glass_door_rr';
      const quarterAnchorZ = planes.zRearDoorRear ?? planes.zDoorRear;
      if ((bodyKind === 'coupe' || bodyKind === 'minivan' || bodyKind === 'suv') && green && zm < quarterAnchorZ - 0.04 && zm > Math.max(planes.zCabBack + 0.04, frame.zRoofRear)) {
        return L ? 'glass_quarter_l' : 'glass_quarter_r';
      }
      if (doorBand && zm > planes.zDoorRear) return L ? 'door_fl' : 'door_fr';
      if (doorBand && planes.zRearDoorRear !== undefined && zm > planes.zRearDoorRear) return L ? 'door_rl' : 'door_rr';
      return 'cab';
    }
    if (bodyKind === 'pickup') {
      // Pickup bed is open on top: only the bed rails (outer) and tailgate/corners exist, no deck lid.
      if (!outer) return null;
      if (zm > planes.zTailCorner) return 'bed';
      return L ? 'tail_corner_l' : 'tail_corner_r';
    }
    if (bodyKind === 'minivan' || bodyKind === 'suv') {
      return outer ? 'rear_quarters' : 'liftgate';
    }
    // Coupe / Sedan trunk deck behind cabin
    if (!outer) return 'trunk';
    if (zm > planes.zTailCorner) return 'rear_quarters';
    return L ? 'tail_corner_l' : 'tail_corner_r';
  };
  for (let s = 0; s + 1 < stations.length; s++) {
    const zm = 0.5 * (stations[s] + stations[s + 1]);
    for (let r = 0; r + 1 < R; r++) {
      for (const side of [0, 1] as const) {
        const tag = tagFor(zm, r, side, s);
        if (!tag) continue;
        const A = idx[side][s][r], B = idx[side][s][r + 1], C = idx[side][s + 1][r + 1], D = idx[side][s + 1][r];
        // Left: (A,B,C,D) is outward (dRow × dStation). Right half is mirrored → reversed.
        if (side === 0) { pushTri(A, B, C, tag); pushTri(A, C, D, tag); }
        else { pushTri(A, C, B, tag); pushTri(A, D, C, tag); }
      }
    }
  }

  // End caps: fan from the section centroid over the closed section loop.
  const cap = (s: number, tag: HullPanelId, outward: number): void => {
    const loop: number[] = [];
    for (let r = 0; r < R; r++) loop.push(idx[0][s][r]);
    for (let r = R - 2; r >= 0; r--) loop.push(idx[1][s][r]);
    const ring = loop.filter((v, i) => v !== loop[(i + loop.length - 1) % loop.length]);
    const c: [number, number, number] = [0, 0, 0];
    for (const v of ring) for (let k = 0; k < 3; k++) c[k] += positions[v][k] / ring.length;
    c[0] = 0;
    const ci = positions.push(c) - 1;
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length];
      const n = computeUnitFaceNormal([positions[ci], positions[a], positions[b]]);
      if (n && n[2] * outward < 0) pushTri(ci, b, a, tag);
      else pushTri(ci, a, b, tag);
    }
  };
  cap(0, bodyKind === 'minivan' || bodyKind === 'suv' ? 'liftgate' : 'tailgate', -1);
  cap(stations.length - 1, 'nose', 1);

  // Connected wheelhouse & sill apron: extrude inward from the exact bottom edge (idx[side][s][0]) to xWellIn.
  for (const side of [0, 1] as const) {
    const xIn = side === 0 ? frame.xWellIn : -frame.xWellIn;
    const innerBot: number[] = [];
    for (let s = 0; s < stations.length; s++) {
      const p = positions[idx[side][s][0]];
      innerBot.push(positions.push([xIn, p[1], p[2]]) - 1);
    }
    for (let s = 0; s + 1 < stations.length; s++) {
      const a = idx[side][s][0], b = innerBot[s], c = innerBot[s + 1], d = idx[side][s + 1][0];
      if (side === 0) { pushTri(a, c, b, 'apron'); pushTri(a, d, c, 'apron'); }
      else { pushTri(a, b, c, 'apron'); pushTri(a, c, d, 'apron'); }
    }
  }

  // ---- Shared mitered offsets ----
  const normals: [number, number, number][][] = positions.map(() => []);
  for (const tri of triangles) {
    const n = computeUnitFaceNormal(tri.map((i) => positions[i]));
    if (!n) continue;
    for (const v of tri) {
      if (!normals[v].some((m) => m[0] * n[0] + m[1] * n[1] + m[2] * n[2] > NORMAL_MERGE_COS)) normals[v].push(n);
    }
  }
  const offsets = normals.map((fns) => computeUnitThicknessOffset(fns));

  return {
    spec, frame, planes, positions, triangles, faceTags, offsets, stations,
    rows: { side: NS, greenhouse: NG, across: NA1 + NA2, seamRow },
  };
}

/** Closed solid for one panel: outer skin + shared-offset inner skin + jamb walls on its boundary. */
export function buildPanelSolid(hull: IndexedHull, id: HullPanelId, thicknessM = hull.spec.panelThicknessM): PanelSolid | null {
  const faces = hull.triangles.filter((_, i) => hull.faceTags[i] === id);
  if (faces.length === 0) return null;
  const local = new Map<number, number>();
  const positions: [number, number, number][] = [];
  const sourceIds: number[] = [];
  const outer = (g: number): number => {
    let l = local.get(g);
    if (l === undefined) { l = positions.push(hull.positions[g]) - 1; sourceIds.push(g); local.set(g, l); }
    return l;
  };
  const innerMap = new Map<number, number>();
  const inner = (g: number): number => {
    let l = innerMap.get(g);
    if (l === undefined) {
      const p = hull.positions[g], o = hull.offsets[g];
      l = positions.push([p[0] + o[0] * thicknessM, p[1] + o[1] * thicknessM, p[2] + o[2] * thicknessM]) - 1;
      sourceIds.push(-1 - g);
      innerMap.set(g, l);
    }
    return l;
  };
  const triangles: [number, number, number][] = [];
  const directed = new Set<string>();
  for (const [a, b, c] of faces) { directed.add(`${a},${b}`); directed.add(`${b},${c}`); directed.add(`${c},${a}`); }
  for (const [a, b, c] of faces) {
    triangles.push([outer(a), outer(b), outer(c)]);
    triangles.push([inner(a), inner(c), inner(b)]);
    for (const [u, v] of [[a, b], [b, c], [c, a]]) {
      if (directed.has(`${v},${u}`)) continue; // interior edge
      // Boundary edge u→v: wall uses v→u on the outer skin and u'→v' on the inner skin.
      triangles.push([outer(v), outer(u), inner(u)]);
      triangles.push([outer(v), inner(u), inner(v)]);
    }
  }
  return { id, positions, triangles, sourceIds };
}

export function buildAllPanelSolids(hull: IndexedHull): PanelSolid[] {
  const ids = [...new Set(hull.faceTags)];
  return ids.map((id) => buildPanelSolid(hull, id)).filter((p): p is PanelSolid => p !== null);
}

export function panelSolidToGeometry(solid: PanelSolid): THREE.BufferGeometry {
  const posFlat = solid.positions.flat();
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(posFlat, 3));
  geo.setIndex(solid.triangles.flat());
  // Flat shading look for hard jambs & inner faces; smooth normals computed only on exterior skin.
  const flat = geo.toNonIndexed();
  flat.computeVertexNormals();
  geo.dispose();

  const outerIdx: number[] = [];
  const isOuterTri: boolean[] = new Array(solid.triangles.length);
  for (let t = 0; t < solid.triangles.length; t++) {
    const [a, b, c] = solid.triangles[t];
    const outer = solid.sourceIds[a] >= 0 && solid.sourceIds[b] >= 0 && solid.sourceIds[c] >= 0;
    isOuterTri[t] = outer;
    if (outer) outerIdx.push(a, b, c);
  }
  if (outerIdx.length > 0) {
    const smoothOuter = new THREE.BufferGeometry();
    smoothOuter.setAttribute('position', new THREE.Float32BufferAttribute(posFlat, 3));
    smoothOuter.setIndex(outerIdx);
    smoothOuter.computeVertexNormals();
    const smoothNrm = smoothOuter.attributes.normal as THREE.BufferAttribute;
    const dstNrm = flat.attributes.normal as THREE.BufferAttribute;
    for (let t = 0; t < solid.triangles.length; t++) {
      if (!isOuterTri[t]) continue;
      const [a, b, c] = solid.triangles[t];
      const base = t * 3;
      dstNrm.setXYZ(base, smoothNrm.getX(a), smoothNrm.getY(a), smoothNrm.getZ(a));
      dstNrm.setXYZ(base + 1, smoothNrm.getX(b), smoothNrm.getY(b), smoothNrm.getZ(b));
      dstNrm.setXYZ(base + 2, smoothNrm.getX(c), smoothNrm.getY(c), smoothNrm.getZ(c));
    }
    dstNrm.needsUpdate = true;
    smoothOuter.dispose();
  }
  return flat;
}
