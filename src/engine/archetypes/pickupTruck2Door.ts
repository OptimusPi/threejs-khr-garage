import * as THREE from 'three';
import {
  buildSharedShellOffsetMap,
  computeUnitFaceNormal,
  type SharedShellOffsets,
  type ShellFace,
  type Vec3,
} from '../cadLoft';
import { buildMasterOuterHull, type MasterHull, type MasterHullOptions } from '../masterHull';
import { sliceMasterHull, type PickupHullPanels } from '../hullSlicer';
import { DEFAULT_TRUCK_SPEC, DOOR_SHUT_LINE_M, computeTruckSlicePlanes, type TruckSpec } from '../truckSpec';

/**
 * Archetype 1: Pickup Truck (2 door)
 *
 * The only source of outer pickup panels is the continuous master hull. No other
 * archetype is imported or built here.
 */
export const ARCHETYPE_ID = 'pickup-2door' as const;
export const ARCHETYPE_NAME = 'Pickup Truck (2 door)';
export const MOCKUP_REFS = [
  'refs/kolmogorov-pickup.jpg',
  'refs/kolmogorov-pickup-rear.jpg',
] as const;

export interface PickupTruckLayout {
  xSeam: number;
  xOut: number;
  xRoofOut: number;
  xWellIn: number;
  beltY: number;
  roofY: number;
  floorY: number;
  ySill: number;
  bedFloorY: number;
  rearWheelhousePeakY: number;
  yNoseBelt: number;
  yRearBelt: number;
  zFront: number;
  zCowl: number;
  zDoorRear: number;
  zRearDoorRear?: number;
  zCabBack: number;
  zTailCorner: number;
  zRear: number;
  zRearTop: number;
  zRoofFront: number;
  zRoofRear: number;
  moonroof?: { halfW: number; halfLen: number; centerZ: number; y: number };
}

export interface PickupTruck2DoorModel {
  masterHull: MasterHull;
  panels: PickupHullPanels;
  sharedOffsets: SharedShellOffsets;
  bedTubFaces: ShellFace[];
  layout: PickupTruckLayout;
  hinges: {
    hood: Vec3;
    door_fl: Vec3;
    door_fr: Vec3;
    tailgate: Vec3;
    /** Present only for 4-door extended cabs; hinged at each rear door's front edge. */
    door_rl?: Vec3;
    door_rr?: Vec3;
  };
}

function uniqueSorted(values: readonly number[]): number[] {
  const sorted = [...values].sort((a, b) => a - b);
  const out: number[] = [];
  for (const value of sorted) {
    if (out.length === 0 || Math.abs(value - out[out.length - 1]) > 1e-7) out.push(value);
  }
  return out;
}

function orientedQuad(points: readonly [Vec3, Vec3, Vec3, Vec3], hint: Vec3): ShellFace {
  const n = computeUnitFaceNormal(points);
  if (!n) throw new Error('buildOrangeBedTub: degenerate tub quad');
  return n[0] * hint[0] + n[1] * hint[1] + n[2] * hint[2] >= 0
    ? points
    : [points[0], points[3], points[2], points[1]];
}

/** Hidden air gap (m) between the thickened tub and every outer-hull face it sits behind. */
export const TUB_CLEARANCE_M = 0.002;

/** Y of the tub's rail lip: just under the hull's thickened bed-rail skin, never coplanar with it. */
export function bedTubRailLipY(spec: TruckSpec, beltYAtStation: number): number {
  return beltYAtStation - spec.panelThicknessM - TUB_CLEARANCE_M;
}

/** One connected floor/front-wall/inner-wall loft with integrated rear wheelhouse humps. */
export function buildOrangeBedTub(hull: MasterHull): {
  faces: ShellFace[];
  rearWheelhousePeakY: number;
} {
  const { spec, frame } = hull;
  const planes = computeTruckSlicePlanes(spec);
  const rearArch = hull.arches.find((a) => a.axle === 'rear');
  // Tub stops clear of the closed (raked) tailgate inner face and of the cab back wall.
  const zTubRear = frame.zRearTop + spec.panelThicknessM + TUB_CLEARANCE_M;
  const zTubFront = planes.zCabBack - spec.bedWallThicknessM - TUB_CLEARANCE_M;
  const zStops = uniqueSorted([
    zTubRear,
    ...(rearArch?.points.map((p) => p.z) ?? []),
    spec.rearAxleZ,
    zTubFront,
  ]).filter((z) => z >= zTubRear - 1e-7 && z <= zTubFront + 1e-7);
  const humpInner = Math.max(
    0.12,
    Math.min(frame.xWellIn, planes.xSeam - frame.wheelWidth * 0.55),
  );
  const xStops = uniqueSorted([
    -planes.xSeam, -humpInner, 0, humpInner, planes.xSeam,
  ]);
  const archYAt = (z: number): number => {
    if (!rearArch || z < rearArch.points[0].z || z > rearArch.points[rearArch.points.length - 1].z) {
      return frame.ySill;
    }
    for (let i = 0; i + 1 < rearArch.points.length; i++) {
      const a = rearArch.points[i], b = rearArch.points[i + 1];
      if (z >= a.z - 1e-8 && z <= b.z + 1e-8) {
        const t = (z - a.z) / Math.max(1e-9, b.z - a.z);
        return a.y + (b.y - a.y) * t;
      }
    }
    return frame.ySill;
  };
  const floorAt = (x: number, z: number): number => {
    const t = THREE.MathUtils.clamp((Math.abs(x) - humpInner) / Math.max(0.02, planes.xSeam - humpInner), 0, 1);
    const smooth = t * t * (3 - 2 * t);
    const humpY = Math.max(frame.bedFloorY, archYAt(z) + spec.bedWallThicknessM);
    return frame.bedFloorY + (humpY - frame.bedFloorY) * smooth;
  };
  const railYAt = (z: number): number => {
    const t = THREE.MathUtils.clamp(
      (planes.zCabBack - z) / Math.max(0.08, planes.zCabBack - frame.zRearTop),
      0,
      1,
    );
    return bedTubRailLipY(spec, frame.beltY + (frame.yRearBelt - frame.beltY) * t);
  };
  const faces: ShellFace[] = [];
  for (let zi = 0; zi + 1 < zStops.length; zi++) {
    const z0 = zStops[zi], z1 = zStops[zi + 1];
    for (let xi = 0; xi + 1 < xStops.length; xi++) {
      const x0 = xStops[xi], x1 = xStops[xi + 1];
      faces.push(orientedQuad([
        [x0, floorAt(x0, z0), z0], [x1, floorAt(x1, z0), z0],
        [x1, floorAt(x1, z1), z1], [x0, floorAt(x0, z1), z1],
      ], [0, 1, 0]));
    }
    faces.push(
      orientedQuad([
        [planes.xSeam, floorAt(planes.xSeam, z0), z0],
        [planes.xSeam, railYAt(z0), z0],
        [planes.xSeam, railYAt(z1), z1],
        [planes.xSeam, floorAt(planes.xSeam, z1), z1],
      ], [-1, 0, 0]),
      orientedQuad([
        [-planes.xSeam, floorAt(-planes.xSeam, z0), z0],
        [-planes.xSeam, railYAt(z0), z0],
        [-planes.xSeam, railYAt(z1), z1],
        [-planes.xSeam, floorAt(-planes.xSeam, z1), z1],
      ], [1, 0, 0]),
    );
  }
  const zFrontWall = zTubFront;
  for (let xi = 0; xi + 1 < xStops.length; xi++) {
    const x0 = xStops[xi], x1 = xStops[xi + 1];
    faces.push(orientedQuad([
      [x0, floorAt(x0, zFrontWall), zFrontWall],
      [x1, floorAt(x1, zFrontWall), zFrontWall],
      [x1, railYAt(zFrontWall), zFrontWall],
      [x0, railYAt(zFrontWall), zFrontWall],
    ], [0, 0, -1]));
  }
  return {
    faces,
    rearWheelhousePeakY: floorAt(planes.xSeam, spec.rearAxleZ),
  };
}

export function buildPickupTruck2Door(
  spec: TruckSpec = DEFAULT_TRUCK_SPEC,
  options: MasterHullOptions = {},
): PickupTruck2DoorModel {
  const masterHull = buildMasterOuterHull(spec, options);
  const panels = sliceMasterHull(masterHull);
  const sharedOffsets = buildSharedShellOffsetMap(Object.values(panels).flat());
  const tub = buildOrangeBedTub(masterHull);
  const planes = computeTruckSlicePlanes(spec);
  const roofLen = masterHull.frame.zRoofFront - masterHull.frame.zRoofRear;
  const moonroof = options.moonroof && roofLen > 0.42
    ? {
        halfW: masterHull.frame.xRoofOut * 0.46,
        halfLen: Math.min(0.34, roofLen * 0.22),
        centerZ: (masterHull.frame.zRoofFront + masterHull.frame.zRoofRear) * 0.5,
        y: masterHull.frame.roofY,
      }
    : undefined;
  return {
    masterHull,
    panels,
    sharedOffsets,
    bedTubFaces: tub.faces,
    layout: {
      xSeam: planes.xSeam,
      xOut: spec.widthM * 0.5,
      xRoofOut: masterHull.frame.xRoofOut,
      xWellIn: masterHull.frame.xWellIn,
      beltY: masterHull.frame.beltY,
      roofY: masterHull.frame.roofY,
      floorY: masterHull.frame.floorY,
      ySill: masterHull.frame.ySill,
      bedFloorY: masterHull.frame.bedFloorY,
      rearWheelhousePeakY: tub.rearWheelhousePeakY,
      yNoseBelt: masterHull.frame.yNoseBelt,
      yRearBelt: masterHull.frame.yRearBelt,
      zFront: planes.zFront,
      zCowl: planes.zCowl,
      zDoorRear: planes.zDoorRear,
      zRearDoorRear: planes.zRearDoorRear,
      zCabBack: planes.zCabBack,
      zTailCorner: planes.zTailCorner,
      zRear: planes.zRear,
      zRearTop: masterHull.frame.zRearTop,
      zRoofFront: masterHull.frame.zRoofFront,
      zRoofRear: masterHull.frame.zRoofRear,
      moonroof,
    },
    hinges: {
      hood: [0, masterHull.frame.beltY, planes.zCowl],
      door_fl: [spec.widthM * 0.5, masterHull.frame.ySill, planes.zCowl],
      door_fr: [-spec.widthM * 0.5, masterHull.frame.ySill, planes.zCowl],
      tailgate: [0, masterHull.frame.ySill, planes.zRear],
      ...(planes.zRearDoorRear !== undefined
        ? {
            door_rl: [spec.widthM * 0.5, masterHull.frame.ySill, planes.zDoorRear - DOOR_SHUT_LINE_M * 0.5] as Vec3,
            door_rr: [-spec.widthM * 0.5, masterHull.frame.ySill, planes.zDoorRear - DOOR_SHUT_LINE_M * 0.5] as Vec3,
          }
        : {}),
    },
  };
}

export { DEFAULT_TRUCK_SPEC, computeTruckSlicePlanes, type TruckSpec };
