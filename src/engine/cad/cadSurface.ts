import * as THREE from 'three';
import type { IndexedHull, HullShapeSpec } from '../indexedHull';
import { resolveHullShape } from '../indexedHull';

const clamp = THREE.MathUtils.clamp;
const lerp = THREE.MathUtils.lerp;

/**
 * Exact continuous surface queries matching `IndexedHull`'s outer skin equations.
 * Every interior bulkhead, dashboard, jamb flange, mirror stalk, and roll-down window
 * queries this surface so zero internal geometry can ever protrude through the hull.
 */
export interface HullSurfaceQuery {
  readonly hull: IndexedHull;
  readonly shape: HullShapeSpec;
  /** Exact outer half-width at `(z, y)` including taper, rocker tuck, tumblehome, crease, and arch flare. */
  wallXAt: (z: number, y: number) => number;
  /** Exact hood/deck lateral seam half-width at longitudinal station `z`. */
  xSeamAt: (z: number) => number;
  /** Exact beltline height `y` at longitudinal station `z`. */
  beltAt: (z: number) => number;
  /** Exact outer top height `y` at longitudinal station `z`. */
  topAt: (z: number) => number;
  /** Exact bottom arch/sill height `y` at longitudinal station `z`. */
  bottomAt: (z: number) => number;
  /** Exact crown rise at longitudinal station `z`. */
  crownAt: (z: number) => number;
  /**
   * Exact maximum safe interior half-width at `(z, y)` with `clearanceM` inboard margin,
   * accounting for both the outer wall slope and the shoulder rounding arc (`shoulderRadiusM`).
   */
  safeInteriorHalfW: (z: number, y: number, clearanceM?: number) => number;
  /** Exact 3D point on the outer body skin (`side = +1` left, `-1` right). */
  outerSkinPoint: (z: number, y: number, side: 1 | -1) => [number, number, number];
}

export function createHullSurface(
  hull: IndexedHull,
  shapeOverride?: Partial<HullShapeSpec>,
): HullSurfaceQuery {
  const { spec, frame, planes, arches } = hull;
  const shape = shapeOverride ? resolveHullShape({ ...hull.shape, ...shapeOverride }) : hull.shape;
  const halfW = spec.widthM * 0.5;
  const t = spec.panelThicknessM;
  const minSkinBandM = 2 * t;

  const halfL = Math.max(0.5, spec.lengthM * 0.5);
  const xNoseOut = Math.max(0.28, halfW * (1 - clamp(spec.noseTaperRatio, 0, 0.35)));
  const xTailOut = Math.max(0.28, halfW * (1 - clamp(spec.tailTaperRatio, 0, 0.35)));
  const smoothTaper = (u: number): number => u * (0.35 + 0.65 * u);
  const planBarrelAt = (z: number): number => 0.014 * Math.cos(Math.PI * 0.5 * clamp(z / halfL, -1, 1));

  const xBeltAt = (z: number): number => {
    const barrel = planBarrelAt(z);
    if (z >= planes.zCowl) {
      const u = clamp((z - planes.zCowl) / Math.max(0.05, planes.zFront - planes.zCowl), 0, 1);
      return lerp(halfW, xNoseOut, smoothTaper(u)) + barrel * (1 - u);
    }
    if (z <= planes.zCabBack) {
      const u = clamp((planes.zCabBack - z) / Math.max(0.05, planes.zCabBack - planes.zRear), 0, 1);
      return lerp(halfW, xTailOut, smoothTaper(u)) + barrel * (1 - u);
    }
    return halfW + barrel;
  };

  const xSeamAt = (z: number): number => planes.xSeam * (xBeltAt(z) / Math.max(0.2, halfW));

  const beltAt = (z: number): number => {
    if (z >= planes.zCowl) {
      return lerp(frame.beltY, frame.yNoseBelt, clamp((z - planes.zCowl) / Math.max(0.05, planes.zFront - planes.zCowl), 0, 1));
    }
    if (z <= planes.zCabBack) {
      return lerp(frame.beltY, frame.yRearBelt, clamp((planes.zCabBack - z) / Math.max(0.05, planes.zCabBack - frame.zRearTop), 0, 1));
    }
    return frame.beltY;
  };

  const xOutAt = (z: number, y: number): number => {
    const xb = xBeltAt(z);
    if (y <= frame.beltY) {
      const denom = Math.max(0.05, beltAt(z) - frame.ySill);
      const tt = clamp((y - frame.ySill) / denom, 0, 1);
      const belly = 0.014 * Math.sin(Math.PI * tt);
      return xb - spec.rockerTuckM * (1 - tt) * (1 - 0.35 * tt) + belly;
    }
    const denom = Math.max(0.05, frame.roofY - frame.beltY);
    const tt = clamp((y - frame.beltY) / denom, 0, 1);
    return xb + (frame.xRoofOut - halfW) * tt;
  };

  const bottomAt = (z: number): number => {
    let y = frame.ySill;
    for (const a of arches) {
      const dz = z - a.cz;
      if (Math.abs(dz) < a.r) y = Math.max(y, a.cy + Math.sqrt(a.r * a.r - dz * dz));
    }
    return Math.min(y, beltAt(z) - minSkinBandM);
  };

  const falloff = (d: number, run: number): number =>
    d <= 0 ? 1 : d >= run ? 0 : 0.5 * (1 + Math.cos((Math.PI * d) / run));

  const flareAt = (z: number, y: number): number => {
    let g = 0;
    for (const a of arches) {
      g = Math.max(
        g,
        falloff(Math.abs(z - a.cz) - a.r, shape.flareRunM) *
          falloff(y - (a.cy + a.r), shape.flareRunM),
      );
    }
    return shape.flareOutM * g;
  };

  const creaseAt = (z: number, y: number): number => {
    const yc = frame.ySill + shape.characterLineY * (beltAt(z) - frame.ySill);
    const u = (y - yc) / shape.characterLineWidthM;
    return shape.characterLineDepthM * Math.exp(-u * u);
  };

  const wallXAt = (z: number, y: number): number => xOutAt(z, y) + creaseAt(z, y) + flareAt(z, y);

  const rearDeckCrown = (spec.bodyKind ?? 'pickup') === 'pickup' ? 0 : shape.hoodCrownM * 0.65;
  const crownAt = (z: number): number => {
    if (z >= planes.zCowl) return shape.hoodCrownM;
    if (z >= frame.zRoofFront) {
      return lerp(shape.roofCrownM, shape.hoodCrownM, (z - frame.zRoofFront) / Math.max(0.05, planes.zCowl - frame.zRoofFront));
    }
    if (z >= frame.zRoofRear) return shape.roofCrownM;
    if (z > planes.zCabBack) {
      return lerp(rearDeckCrown, shape.roofCrownM, (z - planes.zCabBack) / Math.max(0.05, frame.zRoofRear - planes.zCabBack));
    }
    return rearDeckCrown;
  };

  const topAt = (z: number): number => {
    if (z >= frame.zRoofRear && z <= frame.zRoofFront) return frame.roofY;
    if (z > frame.zRoofFront && z < planes.zCowl) {
      return lerp(frame.roofY, frame.beltY, (z - frame.zRoofFront) / Math.max(0.05, planes.zCowl - frame.zRoofFront));
    }
    if (z > planes.zCabBack && z < frame.zRoofRear) {
      return lerp(frame.beltY, frame.roofY, (z - planes.zCabBack) / Math.max(0.05, frame.zRoofRear - planes.zCabBack));
    }
    return beltAt(z);
  };

  const safeInteriorHalfW = (z: number, y: number, clearanceM = t + 0.012): number => {
    const yBot = bottomAt(z);
    const yTop = topAt(z);
    const crown = Math.min(crownAt(z), 0.25 * Math.max(0.05, yTop - yBot));
    const yEdge = yTop - crown;
    const rS = Math.min(shape.shoulderRadiusM, 0.5 * Math.max(0.02, yEdge - yBot), 0.5 * wallXAt(z, yEdge));
    const yWallTop = yEdge - rS;
    let xSkin = wallXAt(z, y);
    if (y > yWallTop && rS > 1e-4) {
      const dy = Math.min(rS, y - yWallTop);
      const xBase = wallXAt(z, yWallTop) - rS;
      xSkin = Math.min(xSkin, xBase + Math.sqrt(Math.max(0, rS * rS - dy * dy)));
    }
    // Also respect the base outer skin without positive crease/flare bumps so interior parts never rely on exterior flares
    xSkin = Math.min(xSkin, xOutAt(z, y));
    return Math.max(0.06, xSkin - clearanceM);
  };

  const outerSkinPoint = (z: number, y: number, side: 1 | -1): [number, number, number] => [
    side * wallXAt(z, y),
    y,
    z,
  ];

  return {
    hull,
    shape,
    wallXAt,
    xSeamAt,
    beltAt,
    topAt,
    bottomAt,
    crownAt,
    safeInteriorHalfW,
    outerSkinPoint,
  };
}
