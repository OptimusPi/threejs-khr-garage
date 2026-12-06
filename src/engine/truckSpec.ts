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

export function computeTruckSlicePlanes(spec: TruckSpec): TruckSlicePlanes {
  const halfLen = (spec.hoodLenM + spec.cabLenM + spec.bedLenM) * 0.5;
  const zFront = halfLen;
  const zCowl = zFront - spec.hoodLenM;
  const zCabBack = zCowl - spec.cabLenM;
  const zDoorRear = zCowl - spec.cabLenM * spec.doorLenFractionOfCab;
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
