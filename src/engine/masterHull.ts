import * as THREE from 'three';
import {
  buildMiteredQuadFrame,
  computeUnitFaceNormal,
  mirrorFaceX,
  type ShellFace,
  type Vec3,
} from './cadLoft';
import {
  triangulateCoplanarShapeToFaces3D,
  type Triangle3D,
} from './shapeCad';
import {
  DOOR_SHUT_LINE_M,
  computeCabHeaderMetrics,
  computeTruckSlicePlanes,
  type SlicePlaneShapeContext,
  type TruckSpec,
} from './truckSpec';

export interface MasterHullFrame {
  wheelRadius: number;
  wheelWidth: number;
  hubY: number;
  contactY: number;
  floorY: number;
  ySill: number;
  beltY: number;
  roofY: number;
  yNoseBelt: number;
  yRearBelt: number;
  zRearTop: number;
  zRoofFront: number;
  zRoofRear: number;
  xRoofOut: number;
  xWellIn: number;
  bedFloorY: number;
}

export interface MasterHullOptions extends Partial<MasterHullFrame> {
  moonroof?: boolean;
  roofCrownM?: number;
  shoulderRadiusM?: number;
}

export interface WheelArchCut {
  axle: 'front' | 'rear';
  centerZ: number;
  centerY: number;
  radius: number;
  points: readonly { z: number; y: number }[];
}

export interface MasterHull {
  spec: TruckSpec;
  frame: MasterHullFrame;
  triangles: Triangle3D[];
  /** One continuous outer surface; the analytic arch openings are already subtracted. */
  faces: ShellFace[];
  arches: WheelArchCut[];
  glass: {
    windshield: ShellFace;
    rear: ShellFace;
    door_fl: ShellFace;
    door_fr: ShellFace;
    moonroof?: ShellFace;
    door_rl?: ShellFace;
    door_rr?: ShellFace;
    quarter_l?: ShellFace;
    quarter_r?: ShellFace;
  };
}

const clamp = THREE.MathUtils.clamp;

function uniqueSorted(values: readonly number[], eps = 1e-7): number[] {
  const sorted = [...values].filter(Number.isFinite).sort((a, b) => a - b);
  const out: number[] = [];
  for (const value of sorted) {
    if (out.length === 0 || Math.abs(value - out[out.length - 1]) > eps) out.push(value);
  }
  return out;
}

export function resolveFrame(spec: TruckSpec, options: MasterHullOptions): MasterHullFrame {
  const wheelRadius = options.wheelRadius ?? 0.36;
  const wheelWidth = options.wheelWidth ?? 0.24;
  const hubY = options.hubY ?? -wheelRadius;
  const contactY = options.contactY ?? -2 * wheelRadius;
  const floorY = options.floorY ?? contactY + spec.chassisBottomY;
  const ySill = options.ySill ?? floorY + 3 * spec.panelThicknessM;
  const archCrownY = hubY + wheelRadius + 0.02;
  const beltY = options.beltY ?? Math.max(
    contactY + spec.beltlineY,
    archCrownY + 2 * spec.panelThicknessM,
    ySill + 13 * spec.panelThicknessM,
  );
  const roofY = options.roofY ?? Math.max(contactY + spec.roofY, beltY + 13 * spec.panelThicknessM);
  const shapeCtx: SlicePlaneShapeContext = {
    roofCrownM: options.roofCrownM,
    shoulderRadiusM: options.shoulderRadiusM,
    wheelRadius,
    ySill,
    beltY,
    roofY,
    xRoofOut: options.xRoofOut,
  };
  const planes = computeTruckSlicePlanes(spec, shapeCtx);
  const hoodRun = planes.zFront - planes.zCowl;
  const yNoseBelt = options.yNoseBelt ?? Math.max(
    ySill + 8 * spec.panelThicknessM,
    archCrownY + 2 * spec.panelThicknessM,
    beltY - hoodRun * Math.tan(THREE.MathUtils.degToRad(spec.hoodSlopeDeg)),
  );
  const yRearBelt = options.yRearBelt ?? beltY;
  const greenhouseH = roofY - beltY;
  const windshieldRun = clamp(
    greenhouseH / Math.tan(THREE.MathUtils.degToRad(clamp(spec.windshieldDeg, 22, 82))),
    0.12,
    Math.max(0.12, Math.min(spec.cabLenM * 0.46, (planes.zCowl - planes.zDoorRear) - 0.12)),
  );
  const backlightRun = spec.backlightDeg >= 89.999 ? 0 : clamp(
    greenhouseH / Math.tan(THREE.MathUtils.degToRad(clamp(spec.backlightDeg, 20, 90))),
    0.06,
    spec.cabLenM * 0.42,
  );
  // Windshield pillar must stay ahead of the front door's rear edge (positive door-frame width).
  const zRoofFront = clamp(
    options.zRoofFront ?? planes.zCowl - windshieldRun,
    Math.min(planes.zDoorRear + 0.22, planes.zCowl - 0.12),
    planes.zCowl - 0.12,
  );
  // The roof must always reach back past the last door's rear edge (positive C-pillar width),
  // otherwise shallow backlight angles fold the door corner / cab side into a bow-tie.
  const zLastDoorRear = planes.zRearDoorRear ?? planes.zDoorRear;
  const minCPillarZ = spec.id === 'pickup-2door' && !spec.rearDoors
    ? Math.min(0.05, computeCabHeaderMetrics(spec, shapeCtx).cabHeaderHeightM)
    : 0.05;
  const zRoofRear = Math.min(
    options.zRoofRear ?? Math.min(zRoofFront - 0.24, planes.zCabBack + backlightRun),
    zLastDoorRear - minCPillarZ,
  );
  const halfW = spec.widthM * 0.5;
  const xRoofOut = options.xRoofOut ?? Math.max(
    0.28,
    halfW - greenhouseH * Math.tan(THREE.MathUtils.degToRad(spec.tumblehomeDeg)),
  );
  const tireInboardLimit = Math.max(0.14, halfW - wheelWidth * 0.92 - 0.012);
  const xWellIn = options.xWellIn ?? Math.min(
    tireInboardLimit,
    Math.max(0.16, Math.min(planes.xSeam - 0.02, halfW - wheelWidth - 0.03)),
  );
  const maxTailRun = Math.max(0, planes.zCabBack - planes.zRear - 0.12);
  const tailRun = clamp(
    (yRearBelt - ySill) * Math.tan(THREE.MathUtils.degToRad(spec.tailgateRakeDeg)),
    0,
    maxTailRun,
  );
  return {
    wheelRadius,
    wheelWidth,
    hubY,
    contactY,
    floorY,
    ySill,
    beltY,
    roofY,
    yNoseBelt: Math.min(yNoseBelt, beltY),
    yRearBelt,
    zRearTop: options.zRearTop ?? planes.zRear + tailRun,
    zRoofFront,
    zRoofRear,
    xRoofOut,
    xWellIn,
    bedFloorY: options.bedFloorY ?? floorY + spec.bedFloorAboveChassisM,
  };
}

function orientTriangle(tri: Triangle3D, hint: Vec3): Triangle3D {
  const n = computeUnitFaceNormal(tri);
  if (!n) throw new Error('buildMasterOuterHull: degenerate loft triangle');
  return n[0] * hint[0] + n[1] * hint[1] + n[2] * hint[2] >= 0
    ? tri
    : [tri[0], tri[2], tri[1]];
}

function archPoints(
  axle: 'front' | 'rear',
  centerZ: number,
  centerY: number,
  radius: number,
  yBase: number,
): WheelArchCut {
  const points: { z: number; y: number }[] = [];
  const baseOffset = Math.max(0, yBase - centerY);
  if (baseOffset >= radius) {
    // The sill is above the complete wheel crown: retain the true arch for
    // wheelhouse/flare consumers, while the side-loft caller omits this cut.
    for (let i = 0; i <= 6; i++) {
      const theta = Math.PI - (Math.PI * i) / 6;
      points.push({ z: centerZ + radius * Math.cos(theta), y: centerY + radius * Math.sin(theta) });
    }
    return { axle, centerZ, centerY, radius, points };
  }
  const alpha = Math.asin(clamp(baseOffset / radius, 0, 1));
  const start = Math.PI - alpha;
  const end = alpha;
  const segments = 6;
  for (let i = 0; i <= segments; i++) {
    const theta = start + ((end - start) * i) / segments;
    points.push({
      z: centerZ + radius * Math.cos(theta),
      y: i === 0 || i === segments
        ? Math.max(yBase, centerY)
        : centerY + radius * Math.sin(theta),
    });
  }
  if (yBase < centerY) {
    points[0].y = centerY;
    points[points.length - 1].y = centerY;
  }
  return { axle, centerZ, centerY, radius, points };
}

/** Builds one arch-cut, station-lofted outer surface shared by every pickup panel. */
export function buildMasterOuterHull(spec: TruckSpec, options: MasterHullOptions = {}): MasterHull {
  const frame = resolveFrame(spec, options);
  const planes = computeTruckSlicePlanes(spec, {
    roofCrownM: options.roofCrownM,
    shoulderRadiusM: options.shoulderRadiusM,
    wheelRadius: options.wheelRadius,
  });
  const rArch = frame.wheelRadius + 0.02;
  const arches = [
    archPoints('rear', spec.rearAxleZ, frame.hubY, rArch, frame.ySill),
    archPoints('front', spec.frontAxleZ, frame.hubY, rArch, frame.ySill),
  ];
  const halfW = spec.widthM * 0.5;
  const xNoseOut = Math.max(planes.xSeam + 0.04, halfW * (1 - clamp(spec.noseTaperRatio, 0, 0.35)));
  const xTailOut = Math.max(planes.xSeam + 0.04, halfW * (1 - clamp(spec.tailTaperRatio, 0, 0.35)));

  const xBeltAt = (z: number): number => {
    if (z >= planes.zCowl) {
      const t = clamp((z - planes.zCowl) / Math.max(0.08, planes.zFront - planes.zCowl), 0, 1);
      return halfW + (xNoseOut - halfW) * t;
    }
    if (z <= planes.zCabBack) {
      const t = clamp((planes.zCabBack - z) / Math.max(0.08, planes.zCabBack - planes.zRear), 0, 1);
      return halfW + (xTailOut - halfW) * t;
    }
    return halfW;
  };
  const beltAt = (z: number): number => {
    if (z >= planes.zCowl) {
      const t = clamp((z - planes.zCowl) / Math.max(0.08, planes.zFront - planes.zCowl), 0, 1);
      return frame.beltY + (frame.yNoseBelt - frame.beltY) * t;
    }
    if (z <= planes.zCabBack) {
      const t = clamp((planes.zCabBack - z) / Math.max(0.08, planes.zCabBack - frame.zRearTop), 0, 1);
      return frame.beltY + (frame.yRearBelt - frame.beltY) * t;
    }
    return frame.beltY;
  };
  const xOutAt = (z: number, y: number): number => {
    const xb = xBeltAt(z);
    if (y <= frame.beltY) {
      const localBelt = beltAt(z);
      const t = clamp((y - frame.ySill) / Math.max(0.1, localBelt - frame.ySill), 0, 1);
      return xb - spec.rockerTuckM * (1 - t);
    }
    const t = clamp((y - frame.beltY) / Math.max(0.1, frame.roofY - frame.beltY), 0, 1);
    return xb + (frame.xRoofOut - halfW) * t;
  };

  const bottom: { z: number; y: number }[] = [{ z: planes.zRear, y: frame.ySill }];
  for (const arch of arches) {
    if (frame.ySill >= arch.centerY + arch.radius - 1e-6) continue;
    const first = arch.points[0];
    const last = arch.points[arch.points.length - 1];
    if (first.z > bottom[bottom.length - 1].z + 1e-6) {
      bottom.push({ z: first.z, y: frame.ySill });
    }
    if (frame.ySill < frame.hubY) bottom.push({ z: first.z, y: frame.hubY });
    bottom.push(...arch.points.map((p) => ({ ...p })));
    if (frame.ySill < frame.hubY) bottom.push({ z: last.z, y: frame.ySill });
    else bottom.push({ z: last.z, y: frame.ySill });
  }
  bottom.push({ z: planes.zFront, y: frame.ySill });
  const topStops = uniqueSorted([
    frame.zRearTop,
    ...bottom.map((p) => p.z),
    planes.zTailCorner,
    planes.zCabBack,
    planes.zDoorRear,
    ...(planes.zRearDoorRear !== undefined ? [planes.zRearDoorRear] : []),
    planes.zCowl,
    planes.zFront,
  ]).filter((z) => z >= frame.zRearTop - 1e-8 && z <= planes.zFront + 1e-8);

  const sideContour: Vec3[] = [];
  for (let i = bottom.length - 1; i >= 0; i--) {
    const p = bottom[i];
    const y = Math.min(p.y, beltAt(p.z) - spec.panelThicknessM);
    sideContour.push([0, y, p.z]);
  }
  for (const z of topStops) sideContour.push([0, beltAt(z), z]);
  const sideBase = triangulateCoplanarShapeToFaces3D(sideContour, [], [1, 0, 0]);
  const sideL: Triangle3D[] = sideBase.map((tri) => orientTriangle(
    tri.map((p) => [xOutAt(p[2], p[1]), p[1], p[2]] as Vec3) as unknown as Triangle3D,
    [1, 0, 0],
  ));
  const triangles: Triangle3D[] = [];
  const emit = (tri: Triangle3D, hint: Vec3): void => {
    try {
      triangles.push(orientTriangle(tri, hint));
    } catch {
      // Shape triangulation can emit a zero-area sliver at a coincident station.
    }
  };
  const quad = (pts: readonly [Vec3, Vec3, Vec3, Vec3], hint: Vec3): void => {
    emit([pts[0], pts[1], pts[2]], hint);
    emit([pts[0], pts[2], pts[3]], hint);
  };
  triangles.push(...sideL);
  for (const tri of sideL) triangles.push(mirrorFaceX(tri) as Triangle3D);

  for (let i = 0; i + 1 < topStops.length; i++) {
    const z0 = topStops[i];
    const z1 = topStops[i + 1];
    if (z1 - z0 < 1e-7) continue;
    const y0 = beltAt(z0), y1 = beltAt(z1);
    const xo0 = xBeltAt(z0), xo1 = xBeltAt(z1);
    if (z0 >= planes.zCowl - 1e-8) {
      quad([
        [planes.xSeam, y0, z0], [-planes.xSeam, y0, z0],
        [-planes.xSeam, y1, z1], [planes.xSeam, y1, z1],
      ], [0, 1, 0]);
      const left: readonly [Vec3, Vec3, Vec3, Vec3] = [
        [xo0, y0, z0], [planes.xSeam, y0, z0],
        [planes.xSeam, y1, z1], [xo1, y1, z1],
      ];
      quad(left, [0, 1, 0]);
      quad(mirrorFaceX(left) as unknown as readonly [Vec3, Vec3, Vec3, Vec3], [0, 1, 0]);
    } else if (z1 <= planes.zCabBack + 1e-8) {
      const left: readonly [Vec3, Vec3, Vec3, Vec3] = [
        [xo0, y0, z0], [planes.xSeam, y0, z0],
        [planes.xSeam, y1, z1], [xo1, y1, z1],
      ];
      quad(left, [0, 1, 0]);
      quad(mirrorFaceX(left) as unknown as readonly [Vec3, Vec3, Vec3, Vec3], [0, 1, 0]);
    }
  }

  // Cab firewall and backwall are interior stations of the same loft, not separate coordinate patches.
  // Cab station walls use the same analytic arch envelope where a short cab overlaps a tire.
  const buildStationWall = (z: number, hint: Vec3): void => {
    // The wall is a membrane BEHIND the hood/fender/door/bed-rail plates: its top sits one gauge
    // under their belt edge and its sides sit 2.5 gauges inboard (past the 2x mitered offset cap), so its end caps can never share
    // a plane (or volume) with theirs.
    const wallInset = 2.5 * spec.panelThicknessM;
    const xBottom = xOutAt(z, frame.ySill) - wallInset;
    const wheelX = halfW - frame.wheelWidth * 0.42;
    const tireHalfW = frame.wheelWidth * 0.5 + 0.012;
    const intervals: { lo: number; hi: number; clearY: number }[] = [];
    for (const arch of arches) {
      const dz = Math.abs(z - arch.centerZ);
      if (dz >= arch.radius) continue;
      const clearY = Math.min(
        beltAt(z) - spec.panelThicknessM,
        frame.hubY + Math.sqrt(Math.max(0, arch.radius * arch.radius - dz * dz)) + spec.panelThicknessM,
      );
      if (clearY <= frame.ySill + 1e-6) continue;
      for (const side of [-1, 1]) {
        const cx = side * wheelX;
        const lo = Math.max(-xBottom, cx - tireHalfW);
        const hi = Math.min(xBottom, cx + tireHalfW);
        if (hi > lo + 1e-5) intervals.push({ lo, hi, clearY });
      }
    }
    intervals.sort((a, b) => a.lo - b.lo);
    const merged: typeof intervals = [];
    for (const interval of intervals) {
      const last = merged[merged.length - 1];
      if (last && interval.lo <= last.hi + 1e-6) {
        last.hi = Math.max(last.hi, interval.hi);
        last.clearY = Math.max(last.clearY, interval.clearY);
      } else {
        merged.push({ ...interval });
      }
    }
    const contour: Vec3[] = [];
    for (const interval of merged) {
      if (contour.length === 0 && interval.lo > -xBottom + 1e-6) {
        contour.push([-xBottom, frame.ySill, z], [interval.lo, frame.ySill, z]);
      } else if (contour.length > 0 && interval.lo > contour[contour.length - 1][0] + 1e-6) {
        contour.push([interval.lo, frame.ySill, z]);
      }
      contour.push([interval.lo, interval.clearY, z], [interval.hi, interval.clearY, z]);
      if (interval.hi < xBottom - 1e-6) contour.push([interval.hi, frame.ySill, z]);
    }
    if (contour.length === 0 || contour[contour.length - 1][0] < xBottom - 1e-6) {
      contour.push([xBottom, frame.ySill, z]);
    }
    const yTop = beltAt(z) - spec.panelThicknessM;
    contour.push([halfW - wallInset, yTop, z], [-halfW + wallInset, yTop, z]);
    for (const tri of triangulateCoplanarShapeToFaces3D(contour, [], hint)) {
      emit(tri as Triangle3D, hint);
    }
  };
  buildStationWall(planes.zCowl, [0, 0, 1]);
  buildStationWall(planes.zCabBack, [0, 0, -1]);

  const frameW = Math.max(1.5 * spec.panelThicknessM, 0.058);
  const windshield = buildMiteredQuadFrame(
    [-halfW, frame.beltY, planes.zCowl],
    [halfW, frame.beltY, planes.zCowl],
    [frame.xRoofOut, frame.roofY, frame.zRoofFront],
    [-frame.xRoofOut, frame.roofY, frame.zRoofFront],
    frameW,
  );
  for (const f of windshield.frameFaces) {
    if (f.length === 4) quad(f as readonly [Vec3, Vec3, Vec3, Vec3], [0, 0.4, 1]);
    else emit(f as Triangle3D, [0, 0.4, 1]);
  }
  const backlight = buildMiteredQuadFrame(
    [halfW, frame.beltY, planes.zCabBack],
    [-halfW, frame.beltY, planes.zCabBack],
    [-frame.xRoofOut, frame.roofY, frame.zRoofRear],
    [frame.xRoofOut, frame.roofY, frame.zRoofRear],
    frameW,
  );
  for (const f of backlight.frameFaces) {
    if (f.length === 4) quad(f as readonly [Vec3, Vec3, Vec3, Vec3], [0, 0.4, -1]);
    else emit(f as Triangle3D, [0, 0.4, -1]);
  }

  // With rear doors the front/rear door rings stop half a shut line either side of zDoorRear.
  const shutHalf = planes.zRearDoorRear !== undefined ? DOOR_SHUT_LINE_M * 0.5 : 0;
  const zFrontDoorRearEdge = planes.zDoorRear + shutHalf;
  const doorOuterL: readonly [Vec3, Vec3, Vec3, Vec3] = [
    [halfW, frame.beltY, zFrontDoorRearEdge],
    [frame.xRoofOut, frame.roofY, zFrontDoorRearEdge],
    [frame.xRoofOut, frame.roofY, frame.zRoofFront],
    [halfW, frame.beltY, planes.zCowl],
  ];
  const doorFrame = buildMiteredQuadFrame(...doorOuterL, frameW);
  const doorFrameTris = triangulateCoplanarShapeToFaces3D(doorOuterL, [doorFrame.innerQuad], [1, 0.15, 0]);
  for (const tri of doorFrameTris) {
    const oriented = orientTriangle(tri as Triangle3D, [1, 0.15, 0]);
    triangles.push(oriented, mirrorFaceX(oriented) as Triangle3D);
  }
  const zCabSideFront = planes.zRearDoorRear ?? planes.zDoorRear;
  const glassExtra: { rear_door_fl?: ShellFace; rear_door_fr?: ShellFace; quarter_l?: ShellFace; quarter_r?: ShellFace } = {};
  if (planes.zRearDoorRear !== undefined) {
    const rearDoorOuterL: readonly [Vec3, Vec3, Vec3, Vec3] = [
      [halfW, frame.beltY, planes.zRearDoorRear],
      [frame.xRoofOut, frame.roofY, planes.zRearDoorRear],
      [frame.xRoofOut, frame.roofY, planes.zDoorRear - shutHalf],
      [halfW, frame.beltY, planes.zDoorRear - shutHalf],
    ];
    const rearDoorFrame = buildMiteredQuadFrame(...rearDoorOuterL, frameW);
    for (const tri of triangulateCoplanarShapeToFaces3D(rearDoorOuterL, [rearDoorFrame.innerQuad], [1, 0.15, 0])) {
      const oriented = orientTriangle(tri as Triangle3D, [1, 0.15, 0]);
      triangles.push(oriented, mirrorFaceX(oriented) as Triangle3D);
    }
    glassExtra.rear_door_fl = rearDoorFrame.innerQuad;
    glassExtra.rear_door_fr = mirrorFaceX(rearDoorFrame.innerQuad);
  }
  const cabSideL: readonly [Vec3, Vec3, Vec3, Vec3] = [
    [halfW, frame.beltY, planes.zCabBack],
    [frame.xRoofOut, frame.roofY, frame.zRoofRear],
    [frame.xRoofOut, frame.roofY, zCabSideFront],
    [halfW, frame.beltY, zCabSideFront],
  ];
  let quarterFrame: ReturnType<typeof buildMiteredQuadFrame> | null = null;
  if (planes.zRearDoorRear === undefined && spec.id === 'pickup-ext-cab') {
    // Extended-cab 2-door: static rear quarter with a real window opening.
    try {
      quarterFrame = buildMiteredQuadFrame(...cabSideL, frameW);
    } catch {
      quarterFrame = null;
    }
  }
  if (quarterFrame) {
    for (const tri of triangulateCoplanarShapeToFaces3D(cabSideL, [quarterFrame.innerQuad], [1, 0.1, 0])) {
      const oriented = orientTriangle(tri as Triangle3D, [1, 0.1, 0]);
      triangles.push(oriented, mirrorFaceX(oriented) as Triangle3D);
    }
    glassExtra.quarter_l = quarterFrame.innerQuad;
    glassExtra.quarter_r = mirrorFaceX(quarterFrame.innerQuad);
  } else {
    quad(cabSideL, [1, 0.1, 0]);
    quad(mirrorFaceX(cabSideL) as unknown as readonly [Vec3, Vec3, Vec3, Vec3], [-1, 0.1, 0]);
  }

  const roofStops = uniqueSorted([frame.zRoofRear, ...(planes.zRearDoorRear !== undefined ? [planes.zRearDoorRear] : []), planes.zDoorRear, frame.zRoofFront])
    .filter((z) => z >= frame.zRoofRear - 1e-8 && z <= frame.zRoofFront + 1e-8);
  if (options.moonroof && frame.zRoofFront - frame.zRoofRear > 0.42) {
    const outer: Vec3[] = [
      ...roofStops.map((z) => [frame.xRoofOut, frame.roofY, z] as Vec3),
      ...roofStops.slice().reverse().map((z) => [-frame.xRoofOut, frame.roofY, z] as Vec3),
    ];
    const roofLen = frame.zRoofFront - frame.zRoofRear;
    const halfHoleW = frame.xRoofOut * 0.46;
    const halfHoleL = Math.min(0.34, roofLen * 0.22);
    const centerZ = (frame.zRoofFront + frame.zRoofRear) * 0.5;
    const hole: Vec3[] = [
      [halfHoleW, frame.roofY, centerZ - halfHoleL],
      [-halfHoleW, frame.roofY, centerZ - halfHoleL],
      [-halfHoleW, frame.roofY, centerZ + halfHoleL],
      [halfHoleW, frame.roofY, centerZ + halfHoleL],
    ];
    for (const tri of triangulateCoplanarShapeToFaces3D(outer, [hole], [0, 1, 0])) emit(tri as Triangle3D, [0, 1, 0]);
  } else {
    for (let i = 0; i + 1 < roofStops.length; i++) {
      const z0 = roofStops[i], z1 = roofStops[i + 1];
      quad([
        [frame.xRoofOut, frame.roofY, z0], [-frame.xRoofOut, frame.roofY, z0],
        [-frame.xRoofOut, frame.roofY, z1], [frame.xRoofOut, frame.roofY, z1],
      ], [0, 1, 0]);
    }
  }

  // Raked rear plane, sliced into tailgate and the two lime corner caps.
  const rearZAt = (y: number): number => {
    const t = clamp((y - frame.ySill) / Math.max(0.1, frame.yRearBelt - frame.ySill), 0, 1);
    return planes.zRear + (frame.zRearTop - planes.zRear) * t;
  };
  const rearXs = [-xTailOut, -planes.xSeam, planes.xSeam, xTailOut];
  for (let i = 0; i + 1 < rearXs.length; i++) {
    const x0 = rearXs[i], x1 = rearXs[i + 1];
    quad([
      [x0, frame.ySill, rearZAt(frame.ySill)],
      [x0, frame.yRearBelt, rearZAt(frame.yRearBelt)],
      [x1, frame.yRearBelt, rearZAt(frame.yRearBelt)],
      [x1, frame.ySill, rearZAt(frame.ySill)],
    ], [0, 0, -1]);
  }

  return {
    spec,
    frame,
    triangles,
    faces: triangles,
    arches,
    glass: {
      windshield: windshield.innerQuad,
      rear: backlight.innerQuad,
      door_fl: doorFrame.innerQuad,
      door_fr: mirrorFaceX(doorFrame.innerQuad),
      door_rl: glassExtra.rear_door_fl,
      door_rr: glassExtra.rear_door_fr,
      quarter_l: glassExtra.quarter_l,
      quarter_r: glassExtra.quarter_r,
    },
  };
}

export const buildMasterHull = buildMasterOuterHull;
