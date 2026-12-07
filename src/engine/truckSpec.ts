/**
 * Truck Spec — dedicated 3D coordinate, station, and slice-plane specification
 * for the 2-Door Pickup Truck (replaces trying to cram every vehicle type into
 * one generic `vehicleSpecs.ts` shape).
 *
 * Frame convention (`AGENTS.md`):
 *   - Right-handed SI metres (`+Y` up, `+Z` forward, `[1, 1, 1]` scale)
 *   - Built rig places `y = 0` on the tire crown (`hub = -wheelRadius`, ground contact = `-2 * wheelRadius`).
 *   - Spec heights below are meters above ground contact before crown-shift.
 */

export type HullBodyKind = 'pickup' | 'coupe' | 'sedan' | 'minivan' | 'suv';

export interface TruckSpec {
  id: 'pickup-2door' | 'pickup-ext-cab' | 'car-2door-trunk' | 'car-4door-trunk' | 'minivan' | 'suv-4door';
  bodyKind?: HullBodyKind;
  label: string;
  shortLabel: string;

  // Overall envelope (m)
  lengthM: number;
  widthM: number;
  chassisBottomY: number;
  beltlineY: number;
  roofY: number;

  // Longitudinal Z section lengths (hoodLenM + cabLenM + bedLenM = lengthM)
  hoodLenM: number;
  cabLenM: number;
  bedLenM: number;

  // Cab / door / corner slice fractions & offsets
  doorLenFractionOfCab: number;
  /** Extended-cab 4-door option: adds `door_rl`/`door_rr` between `zDoorRear` and `zRearDoorRear`. */
  rearDoors?: boolean;
  /** Rear-door length as a fraction of `cabLenM` (default 0.26 when `rearDoors`). */
  rearDoorLenFractionOfCab?: number;
  tailCornerLenM: number;
  hoodSeamInsetM: number;

  // Bed tub parameters (orange inner tub meeting outer bed rail lip)
  bedFloorAboveChassisM: number;
  bedWallThicknessM: number;
  tailgateRakeDeg: number;

  // Hull angles & tapers
  hoodSlopeDeg: number;
  windshieldDeg: number;
  backlightDeg: number;
  tumblehomeDeg: number;
  approachDeg: number;
  departureDeg: number;
  noseTaperRatio: number;
  tailTaperRatio: number;
  rockerTuckM: number;

  // Axles & drivetrain defaults
  frontAxleZ: number;
  rearAxleZ: number;
  panelThicknessM: number;
  baseMassKg: number;
  engineHp: number;
}

/** Exact Z/X slice planes derived from `TruckSpec` for slicing the single lofted outer hull. */
export interface TruckSlicePlanes {
  zFront: number;
  zCowl: number;
  zDoorRear: number;
  /** Only defined for `rearDoors` specs. */
  zRearDoorRear?: number;
  zCabBack: number;
  zTailCorner: number;
  zRear: number;
  xSeam: number;
}

export const DEFAULT_TRUCK_SPEC: TruckSpec = {
  id: 'pickup-2door',
  label: 'Pickup Truck (2-Door)',
  shortLabel: 'Pickup 2D',

  lengthM: 4.55,
  widthM: 1.78,
  chassisBottomY: 0.32,
  beltlineY: 0.92,
  roofY: 1.52,

  hoodLenM: 1.32,
  cabLenM: 1.52,
  bedLenM: 1.71,

  doorLenFractionOfCab: 0.72,
  tailCornerLenM: 0.22,
  hoodSeamInsetM: 0.14,

  // Tub floor surface rides 2 mm above the 6 cm chassis plate (= the bed-floor collider top),
  // so the visible floor and the physics floor agree and the tub shell hides inside the plate.
  bedFloorAboveChassisM: 0.062,
  bedWallThicknessM: 0.06,
  tailgateRakeDeg: 4,

  hoodSlopeDeg: 9.5,
  windshieldDeg: 52,
  backlightDeg: 76,
  tumblehomeDeg: 14.5,
  approachDeg: 36,
  departureDeg: 32,
  noseTaperRatio: 0.05,
  tailTaperRatio: 0.03,
  rockerTuckM: 0.035,

  frontAxleZ: 1.46,
  rearAxleZ: -1.36,
  panelThicknessM: 0.02,
  baseMassKg: 1460,
  engineHp: 292,
};

export interface SlicePlaneShapeContext {
  roofCrownM?: number;
  shoulderRadiusM?: number;
  wheelRadius?: number;
  ySill?: number;
  beltY?: number;
  roofY?: number;
  xRoofOut?: number;
  xRoofWallAtEdge?: number;
}

export interface CabHeaderMetrics {
  wheelRadius: number;
  contactY: number;
  floorY: number;
  ySill: number;
  beltY: number;
  roofY: number;
  roofCrown: number;
  yEdgeRoof: number;
  rSRoof: number;
  yWallTopRoof: number;
  cabHeaderHeightM: number;
}

/** Closed-form vertical datum and roof shoulder header height matching `resolveFrame` and `buildIndexedHull`. */
export function computeCabHeaderMetrics(
  spec: TruckSpec,
  ctx: SlicePlaneShapeContext = {},
): CabHeaderMetrics {
  const t = spec.panelThicknessM;
  const wheelRadius = ctx.wheelRadius ?? 0.36;
  const contactY = -2 * wheelRadius;
  const floorY = contactY + spec.chassisBottomY;
  const ySill = ctx.ySill ?? floorY + 3 * t;
  const archCrownY = 0.02;
  const beltY = ctx.beltY ?? Math.max(contactY + spec.beltlineY, archCrownY + 2 * t, ySill + 13 * t);
  const roofY = ctx.roofY ?? Math.max(contactY + spec.roofY, beltY + 13 * t);
  const roofCrown = Math.min(
    Math.max(0, Math.min(0.08, ctx.roofCrownM ?? 0.024)),
    0.25 * Math.max(0.05, roofY - ySill),
  );
  const yEdgeRoof = roofY - roofCrown;
  const halfW = spec.widthM * 0.5;
  const greenhouseH = Math.max(0.05, roofY - beltY);
  let xRoofWallAtEdge = ctx.xRoofWallAtEdge;
  if (xRoofWallAtEdge === undefined) {
    const xRoofOut =
      ctx.xRoofOut ??
      Math.max(0.28, halfW - greenhouseH * Math.tan((spec.tumblehomeDeg * Math.PI) / 180));
    const halfLen = Math.max(0.5, (spec.hoodLenM + spec.cabLenM + spec.bedLenM) * 0.5);
    const zCowl = halfLen - spec.hoodLenM;
    const zCabBack = zCowl - spec.cabLenM;
    const backlightRun =
      spec.backlightDeg >= 89.999
        ? 0
        : Math.min(
            spec.cabLenM * 0.42,
            Math.max(
              0.06,
              greenhouseH / Math.tan((Math.min(90, Math.max(20, spec.backlightDeg)) * Math.PI) / 180),
            ),
          );
    const zRoofRearApprox = zCabBack + backlightRun;
    const uPlan = Math.min(1, Math.max(-1, zRoofRearApprox / halfLen));
    const barrel = 0.014 * Math.cos(Math.PI * 0.5 * uPlan);
    const tt = Math.min(1, Math.max(0, (yEdgeRoof - beltY) / greenhouseH));
    xRoofWallAtEdge = halfW + barrel + (xRoofOut - halfW) * tt;
  }
  const rSRoof = Math.min(
    Math.max(0.01, Math.min(0.15, ctx.shoulderRadiusM ?? 0.058)),
    0.5 * Math.max(0.02, yEdgeRoof - ySill),
    0.5 * Math.max(0.04, xRoofWallAtEdge),
  );
  const yWallTopRoof = yEdgeRoof - rSRoof;
  const cabHeaderHeightM = Math.round((roofY - yWallTopRoof) * 1000) / 1000;
  return {
    wheelRadius,
    contactY,
    floorY,
    ySill,
    beltY,
    roofY,
    roofCrown,
    yEdgeRoof,
    rSRoof,
    yWallTopRoof,
    cabHeaderHeightM,
  };
}

export function computeTruckSlicePlanes(
  spec: TruckSpec,
  ctx?: SlicePlaneShapeContext,
): TruckSlicePlanes {
  const halfLen = (spec.hoodLenM + spec.cabLenM + spec.bedLenM) * 0.5;
  const zFront = halfLen;
  const zCowl = zFront - spec.hoodLenM;
  const zCabBack = zCowl - spec.cabLenM;
  let zDoorRear = zCowl - spec.cabLenM * spec.doorLenFractionOfCab;
  if (spec.id === 'pickup-2door' && !spec.rearDoors) {
    const { beltY, roofY, cabHeaderHeightM } = computeCabHeaderMetrics(spec, ctx);
    const greenhouseH = roofY - beltY;
    const backlightRun =
      spec.backlightDeg >= 89.999
        ? 0
        : Math.min(
            spec.cabLenM * 0.42,
            Math.max(0.06, greenhouseH / Math.tan((Math.min(90, Math.max(20, spec.backlightDeg)) * Math.PI) / 180)),
          );
    const zTarget = zCabBack + backlightRun + cabHeaderHeightM;
    zDoorRear = Math.round(Math.min(zCowl - 0.36, Math.max(zCabBack + cabHeaderHeightM, zTarget)) * 1000) / 1000;
  }
  const zRearDoorRear = spec.rearDoors
    ? Math.max(zCabBack + 0.16, zDoorRear - spec.cabLenM * (spec.rearDoorLenFractionOfCab ?? 0.26))
    : undefined;
  const zRear = -halfLen;
  const zTailCorner = Math.max(zRear + 0.05, Math.min(zCabBack - 0.03, zRear + spec.tailCornerLenM));
  const xSeam = Math.max(0.28, spec.widthM * 0.5 - spec.hoodSeamInsetM);

  return {
    zFront,
    zCowl,
    zDoorRear,
    zRearDoorRear,
    zCabBack,
    zTailCorner,
    zRear,
    xSeam,
  };
}

/** Door-to-door shut line (m) cut between a front and rear door so their jambs never share a plane. */
export const DOOR_SHUT_LINE_M = 0.006;
