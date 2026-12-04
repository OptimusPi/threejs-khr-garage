import { computeUnitFaceNormal, type ShellFace } from './cadLoft';
import { sliceTrianglesAtCoord, type Triangle3D, type Vec3 } from './shapeCad';
import { DOOR_SHUT_LINE_M, computeTruckSlicePlanes, type TruckSlicePlanes } from './truckSpec';
import type { MasterHull } from './masterHull';

export interface PickupHullPanels {
  hood: ShellFace[];
  fender_fl: ShellFace[];
  fender_fr: ShellFace[];
  cab: ShellFace[];
  door_fl: ShellFace[];
  door_fr: ShellFace[];
  door_rl: ShellFace[];
  door_rr: ShellFace[];
  bed_side_l: ShellFace[];
  bed_side_r: ShellFace[];
  lime_corner_l: ShellFace[];
  lime_corner_r: ShellFace[];
  tailgate: ShellFace[];
  cab_frontwall: ShellFace[];
  cab_backwall: ShellFace[];
}

function centroid(tri: Triangle3D): Vec3 {
  return [
    (tri[0][0] + tri[1][0] + tri[2][0]) / 3,
    (tri[0][1] + tri[1][1] + tri[2][1]) / 3,
    (tri[0][2] + tri[1][2] + tri[2][2]) / 3,
  ];
}

/**
 * Partitions the already arch-cut master hull by exact TruckSpec planes. No panel
 * geometry is authored here: classification happens only after every cut is complete.
 */
export function sliceMasterHull(
  hull: MasterHull,
  planes: TruckSlicePlanes = computeTruckSlicePlanes(hull.spec),
): PickupHullPanels {
  let triangles: Triangle3D[] = [...hull.triangles];
  const shutHalf = planes.zRearDoorRear !== undefined ? DOOR_SHUT_LINE_M * 0.5 : 0;
  const zCuts = [
    planes.zTailCorner,
    planes.zCabBack,
    ...(planes.zRearDoorRear !== undefined ? [planes.zRearDoorRear] : []),
    ...(shutHalf > 0 ? [planes.zDoorRear + shutHalf, planes.zDoorRear - shutHalf] : [planes.zDoorRear]),
    planes.zCowl,
  ]
    .filter((z) => z > planes.zRear + 1e-8 && z < planes.zFront - 1e-8)
    .sort((a, b) => a - b);
  for (const z of zCuts) triangles = sliceTrianglesAtCoord(triangles, 'z', z).all;
  for (const x of [-planes.xSeam, planes.xSeam]) {
    triangles = sliceTrianglesAtCoord(triangles, 'x', x).all;
  }
  if (shutHalf > 0) {
    // Remove the door-to-door shut-line strip so front/rear door jambs never share a plane.
    const lo = planes.zDoorRear - shutHalf, hi = planes.zDoorRear + shutHalf, e = 1e-9;
    // The roof stays one continuous skin; only the door-side strip (skin + greenhouse wall) is cut.
    triangles = triangles.filter((t) => {
      const inStrip = Math.min(t[0][2], t[1][2], t[2][2]) >= lo - e && Math.max(t[0][2], t[1][2], t[2][2]) <= hi + e;
      if (!inStrip) return true;
      const n = computeUnitFaceNormal(t) ?? [0, 0, 0];
      const cy = (t[0][1] + t[1][1] + t[2][1]) / 3;
      return cy > hull.frame.beltY + 2e-7 && n[1] > 0.55;
    });
  }

  const panels: PickupHullPanels = {
    hood: [], fender_fl: [], fender_fr: [], cab: [], door_fl: [], door_fr: [], door_rl: [], door_rr: [],
    bed_side_l: [], bed_side_r: [], lime_corner_l: [], lime_corner_r: [], tailgate: [],
    cab_frontwall: [], cab_backwall: [],
  };
  const eps = 2e-7;
  for (const tri of triangles) {
    const c = centroid(tri);
    const n = computeUnitFaceNormal(tri) ?? [0, 0, 0];
    const left = c[0] >= 0;
    const side = left ? 'l' : 'r';

    if (
      Math.abs(c[2] - planes.zCowl) < eps && Math.abs(n[2]) > 0.8 &&
      c[1] <= hull.frame.beltY + eps
    ) {
      panels.cab_frontwall.push(tri);
      continue;
    }
    if (
      Math.abs(c[2] - planes.zCabBack) < eps && Math.abs(n[2]) > 0.8 &&
      c[1] <= hull.frame.beltY + eps
    ) {
      panels.cab_backwall.push(tri);
      continue;
    }
    const onRearPlane = c[2] <= hull.frame.zRearTop + eps && n[2] < -0.42;
    if (onRearPlane) {
      if (Math.abs(c[0]) > planes.xSeam + eps) {
        panels[left ? 'lime_corner_l' : 'lime_corner_r'].push(tri);
      } else {
        panels.tailgate.push(tri);
      }
      continue;
    }
    if (c[2] >= planes.zCowl - eps) {
      if (n[1] > 0.55 && Math.abs(c[0]) <= planes.xSeam + eps) panels.hood.push(tri);
      else panels[left ? 'fender_fl' : 'fender_fr'].push(tri);
      continue;
    }
    if (c[2] >= planes.zDoorRear - eps) {
      const isRoof = c[1] > hull.frame.beltY + eps && n[1] > 0.55;
      const isWindshield = c[1] > hull.frame.beltY + eps && Math.abs(n[2]) > 0.28;
      if (!isRoof && !isWindshield) panels[left ? 'door_fl' : 'door_fr'].push(tri);
      else panels.cab.push(tri);
      continue;
    }
    if (planes.zRearDoorRear !== undefined && c[2] >= planes.zRearDoorRear - eps) {
      const isRoof = c[1] > hull.frame.beltY + eps && n[1] > 0.55;
      const isGlassSlope = c[1] > hull.frame.beltY + eps && Math.abs(n[2]) > 0.28;
      if (!isRoof && !isGlassSlope) panels[left ? 'door_rl' : 'door_rr'].push(tri);
      else panels.cab.push(tri);
      continue;
    }
    if (c[2] >= planes.zCabBack - eps) {
      panels.cab.push(tri);
      continue;
    }
    if (c[2] >= planes.zTailCorner - eps) {
      panels[`bed_side_${side}`].push(tri);
    } else {
      panels[left ? 'lime_corner_l' : 'lime_corner_r'].push(tri);
    }
  }
  return panels;
}

export const sliceTruckMasterHull = sliceMasterHull;
