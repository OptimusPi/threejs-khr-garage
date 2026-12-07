import * as THREE from 'three';
import {
  boxPart,
  filletedPlate,
  loftSections,
  quadShellPart,
  type ShellFace,
  type Vec3,
} from '../cad';
import { computeUnitFaceNormal } from '../cadLoft';
import type { IndexedHull } from '../indexedHull';
import { r3, U, type VehicleBuildContext } from './buildContext';

function buildIndexedBedTubMesh(
  hull: IndexedHull,
  mat: THREE.Material,
  flatShading: boolean,
): THREE.Group {
  const { spec, frame, planes, arches } = hull;
  const tubClear = 0.003;
  const wallT = spec.bedWallThicknessM;
  const zTubRear = frame.zRearTop + spec.panelThicknessM + tubClear;
  const zTubFront = planes.zCabBack - wallT - tubClear;
  const rearArch = arches[0];
  const rawZStops = [zTubRear, zTubFront];
  if (rearArch) {
    for (let k = 0; k <= 8; k++) {
      const z = rearArch.cz + rearArch.r * Math.cos((Math.PI * k) / 8);
      if (z > zTubRear + 1e-4 && z < zTubFront - 1e-4) rawZStops.push(z);
    }
    if (rearArch.cz > zTubRear + 1e-4 && rearArch.cz < zTubFront - 1e-4) rawZStops.push(rearArch.cz);
  }
  rawZStops.sort((a, b) => a - b);
  const zStops: number[] = [];
  for (const z of rawZStops) {
    if (zStops.length === 0 || z - zStops[zStops.length - 1]! > 1e-4) zStops.push(z);
  }

  const xWall = Math.max(0.24, planes.xSeam - tubClear);
  const humpInner = Math.max(0.12, Math.min(frame.xWellIn, xWall - frame.wheelWidth * 0.58));
  const xStops = [-xWall, -humpInner, 0, humpInner, xWall];

  const archYAt = (z: number): number => {
    if (!rearArch) return frame.ySill;
    const dz = Math.abs(z - rearArch.cz);
    return dz < rearArch.r ? rearArch.cy + Math.sqrt(rearArch.r * rearArch.r - dz * dz) : frame.ySill;
  };
  const railLipYAt = (z: number): number => {
    const t = THREE.MathUtils.clamp((planes.zCabBack - z) / Math.max(0.08, planes.zCabBack - frame.zRearTop), 0, 1);
    return frame.beltY + (frame.yRearBelt - frame.beltY) * t - spec.panelThicknessM - tubClear;
  };
  const floorAt = (x: number, z: number): number => {
    const t = THREE.MathUtils.clamp((Math.abs(x) - humpInner) / Math.max(0.02, xWall - humpInner), 0, 1);
    const smooth = t * t * (3 - 2 * t);
    const maxHumpY = railLipYAt(z) - 0.04;
    const humpY = Math.min(maxHumpY, Math.max(frame.bedFloorY, archYAt(z) + wallT * 0.65));
    return frame.bedFloorY + (humpY - frame.bedFloorY) * smooth;
  };
  const orientQuad = (pts: [Vec3, Vec3, Vec3, Vec3], hint: Vec3): ShellFace => {
    const n = computeUnitFaceNormal(pts);
    if (!n) return pts;
    return n[0] * hint[0] + n[1] * hint[1] + n[2] * hint[2] >= 0 ? pts : [pts[0], pts[3], pts[2], pts[1]];
  };

  const faces: ShellFace[] = [];
  for (let zi = 0; zi + 1 < zStops.length; zi++) {
    const z0 = zStops[zi]!;
    const z1 = zStops[zi + 1]!;
    for (let xi = 0; xi + 1 < xStops.length; xi++) {
      const x0 = xStops[xi]!;
      const x1 = xStops[xi + 1]!;
      faces.push(orientQuad([
        [x0, floorAt(x0, z0), z0],
        [x1, floorAt(x1, z0), z0],
        [x1, floorAt(x1, z1), z1],
        [x0, floorAt(x0, z1), z1],
      ], [0, 1, 0]));
    }
    faces.push(
      orientQuad([
        [xWall, floorAt(xWall, z0), z0],
        [xWall, railLipYAt(z0), z0],
        [xWall, railLipYAt(z1), z1],
        [xWall, floorAt(xWall, z1), z1],
      ], [-1, 0, 0]),
      orientQuad([
        [-xWall, floorAt(-xWall, z0), z0],
        [-xWall, railLipYAt(z0), z0],
        [-xWall, railLipYAt(z1), z1],
        [-xWall, floorAt(-xWall, z1), z1],
      ], [1, 0, 0]),
    );
  }
  for (let xi = 0; xi + 1 < xStops.length; xi++) {
    const x0 = xStops[xi]!;
    const x1 = xStops[xi + 1]!;
    faces.push(orientQuad([
      [x0, floorAt(x0, zTubFront), zTubFront],
      [x1, floorAt(x1, zTubFront), zTubFront],
      [x1, railLipYAt(zTubFront), zTubFront],
      [x0, railLipYAt(zTubFront), zTubFront],
    ], [0, 0, -1]));
  }

  const tubGroup = new THREE.Group();
  tubGroup.name = 'bed_tub';
  tubGroup.add(quadShellPart('bed_tub_shell', faces, wallT * 0.5, mat, 'static_part', flatShading));

  const ribLen = Math.max(0.2, zTubFront - zTubRear - 0.08);
  const ribZ = (zTubFront + zTubRear) * 0.5;
  const ribCount = 5;
  for (let i = 0; i < ribCount; i++) {
    const u = ribCount > 1 ? (i / (ribCount - 1)) * 2 - 1 : 0;
    const rx = u * Math.max(0.08, humpInner - 0.06);
    tubGroup.add(boxPart(`bed_rib_${i}`, [0.028, 0.016, ribLen], [rx, frame.bedFloorY + 0.009, ribZ], mat, flatShading));
  }
  return tubGroup;
}

/** Builds pickup bed + tub + tailgate OR trunk/hatch rear quarters + lid, rear bumper, and taillights. */
export function buildRearBodyAssembly(ctx: VehicleBuildContext): void {
  const {
    spec, grid, hull, surface, mats, flatShading, chassisGroup, partsByName, joints,
    bumperDepthM, flareExtraW, bumpWidthScale, bumpImpulseScale,
    isPickup, isMinivan, hasLiftgate,
    registerPart, buildHullPanelMesh, buildInsetHullGlassMesh, tireTangentY, makeSocket,
  } = ctx;
  const { W, wheelR, floorY, ySill, beltY, roofY, zRoofRear, zRear, xTailOut, xSeamRear, yRearBelt, zRearTop, axlesZ } = grid;
  const planes = hull.planes;
  const frame = hull.frame;

  const rubY = ySill + (beltY - ySill) * 0.30;
  const rearMidZ = (planes.zCabBack + planes.zRear) * 0.5;

  if (isPickup) {
    const bedMat = mats.panel('bed_quarter');
    const truckbed = new THREE.Group();
    truckbed.name = 'truckbed';
    for (const s of [1, -1] as const) {
      const name = s > 0 ? 'truckbed_side_l' : 'truckbed_side_r';
      const panelId = s > 0 ? 'bed_l' : 'bed_r';
      const mesh = buildHullPanelMesh(name, panelId, bedMat);
      if (mesh) {
        truckbed.add(mesh);
        partsByName.set(name, mesh);
      }
      const bedSpanZ = Math.max(0.24, planes.zCabBack - planes.zTailCorner - 0.08);
      const bedRubZ = (planes.zCabBack + planes.zTailCorner) * 0.5;
      truckbed.add(
        boxPart(
          `bed_rub_${s > 0 ? 'l' : 'r'}`,
          [0.014, 0.036, Math.min(bedSpanZ, Math.max(0.2, planes.zCabBack - (axlesZ[axlesZ.length - 1]! + wheelR + 0.08)))],
          [s * (surface.wallXAt(bedRubZ, rubY) + 0.005), rubY, (planes.zCabBack + axlesZ[axlesZ.length - 1]! + wheelR + 0.06) * 0.5],
          mats.trim,
          flatShading,
        ),
      );
    }
    chassisGroup.add(truckbed);
    registerPart('truckbed', truckbed, r3(spec.baseMassKg * 0.11), [0, (ySill + beltY) * 0.5, rearMidZ]);

    const cornerMat = mats.panel('grille');
    for (const s of [1, -1] as const) {
      const name = s > 0 ? 'lime_corner_l' : 'lime_corner_r';
      const panelId = s > 0 ? 'tail_corner_l' : 'tail_corner_r';
      const corner = buildHullPanelMesh(name, panelId, cornerMat);
      if (corner) {
        chassisGroup.add(corner);
        registerPart(name, corner, 3, [s * xTailOut, (ySill + yRearBelt) * 0.5, planes.zRear + 0.05]);
      }
    }

    const tubGroup = buildIndexedBedTubMesh(hull, mats.panel('bed_inner'), flatShading);
    chassisGroup.add(tubGroup);
    registerPart('bed_tub', tubGroup, 18, [0, frame.bedFloorY, (planes.zCabBack + frame.zRearTop) * 0.5]);

    const tgPiv: Vec3 = [0, ySill, planes.zRear];
    const tgGroup = new THREE.Group();
    tgGroup.name = 'tailgate';
    tgGroup.position.set(tgPiv[0], tgPiv[1], tgPiv[2]);
    const tgMesh = buildHullPanelMesh('tailgate_panel', 'tailgate', mats.panel('tailgate'), tgPiv);
    if (tgMesh) tgGroup.add(tgMesh);
    tgGroup.add(
      filletedPlate(
        'tailgate_latch',
        [0.18, 0.036, 0.016],
        [0, yRearBelt - 0.075 - tgPiv[1], zRearTop - tgPiv[2] - 0.008],
        mats.trim,
        0.28,
        flatShading,
      ),
    );
    chassisGroup.add(tgGroup);
    registerPart('tailgate', tgGroup, 20, [0, (ySill + yRearBelt) * 0.5, planes.zRear], true);
    joints.push({
      nodeName: 'tailgate',
      connectedNodeName: 'Chassis',
      role: 'tailgate',
      kind: 'revolute',
      axis: [1, 0, 0],
      limits: [-1.57, 0],
      stiffness: 55,
      damping: 10,
      massKg: 20,
      breakawayImpulseNs: 2200,
    });
  } else {
    const rqMat = mats.panel(isMinivan ? 'cab_back' : 'bed_quarter');
    const uShell = new THREE.Group();
    uShell.name = 'rear_quarters';
    for (const s of [1, -1] as const) {
      const name = s > 0 ? 'rear_quarters_side_l' : 'rear_quarters_side_r';
      const panelId = s > 0 ? 'rear_quarter_l' : 'rear_quarter_r';
      const mesh = buildHullPanelMesh(name, panelId, rqMat);
      if (mesh) {
        uShell.add(mesh);
        partsByName.set(name, mesh);
      }
    }
    chassisGroup.add(uShell);
    registerPart('rear_quarters', uShell, r3(spec.baseMassKg * 0.11), [0, (ySill + beltY) * 0.5, rearMidZ]);

    if (!hasLiftgate) {
      const cornerMat = mats.panel('bed_quarter');
      for (const s of [1, -1] as const) {
        const name = s > 0 ? 'lime_corner_l' : 'lime_corner_r';
        const panelId = s > 0 ? 'tail_corner_l' : 'tail_corner_r';
        const corner = buildHullPanelMesh(name, panelId, cornerMat);
        if (corner) {
          chassisGroup.add(corner);
          registerPart(name, corner, 2.5, [s * xTailOut, (ySill + yRearBelt) * 0.5, planes.zRear + 0.05]);
        }
      }
    }

    if (hasLiftgate) {
      const liftgatePiv: Vec3 = [0, roofY, zRoofRear];
      const liftgateGroup = new THREE.Group();
      liftgateGroup.name = 'liftgate';
      liftgateGroup.position.set(liftgatePiv[0], liftgatePiv[1], liftgatePiv[2]);
      const lgPanel = buildHullPanelMesh('liftgate_panel', 'liftgate', mats.panel('trunk'), liftgatePiv);
      if (lgPanel) liftgateGroup.add(lgPanel);
      const lgGlass = buildInsetHullGlassMesh('liftgate_glass', 'backlight', liftgatePiv);
      if (lgGlass) liftgateGroup.add(lgGlass);
      liftgateGroup.add(
        filletedPlate(
          'liftgate_latch',
          [0.22, 0.036, 0.018],
          [0, yRearBelt - 0.06 - liftgatePiv[1], zRearTop - liftgatePiv[2] - 0.008],
          mats.trim,
          0.28,
          flatShading,
        ),
      );
      chassisGroup.add(liftgateGroup);
      registerPart('liftgate', liftgateGroup, 26, [0, (ySill + roofY) * 0.5, (planes.zRear + zRoofRear) * 0.5], true);
      joints.push({
        nodeName: 'liftgate',
        connectedNodeName: 'Chassis',
        role: 'trunk',
        kind: 'revolute',
        axis: [1, 0, 0],
        limits: [0, 1.38],
        stiffness: 55,
        damping: 10,
        massKg: 26,
        breakawayImpulseNs: 2400,
      });
    } else {
      const trunkPiv: Vec3 = [0, beltY, planes.zCabBack];
      const trunkGroup = new THREE.Group();
      trunkGroup.name = 'trunk';
      trunkGroup.position.set(trunkPiv[0], trunkPiv[1], trunkPiv[2]);
      const trunkLid = buildHullPanelMesh('trunk_lid', 'trunk', mats.panel('trunk'), trunkPiv);
      if (trunkLid) trunkGroup.add(trunkLid);
      const rearPanel = buildHullPanelMesh('trunk_rear_cap', 'tailgate', mats.panel('trunk'), trunkPiv);
      if (rearPanel) trunkGroup.add(rearPanel);
      chassisGroup.add(trunkGroup);
      registerPart('trunk', trunkGroup, 18, [0, (beltY + yRearBelt) * 0.5, rearMidZ], true);
      joints.push({
        nodeName: 'trunk',
        connectedNodeName: 'Chassis',
        role: 'trunk',
        kind: 'revolute',
        axis: [1, 0, 0],
        limits: [0, 1.05],
        stiffness: 55,
        damping: 10,
        massKg: 18,
        breakawayImpulseNs: 2200,
      });
    }
  }

  // Rear Bumper + Tow Hitch Socket
  const zBumpRear = zRear - bumperDepthM;
  const yRearBumpBot = floorY - U;
  const yRearBumpTop = ySill;
  const bumpRearChamferY = THREE.MathUtils.clamp(
    tireTangentY(spec.departureDeg, axlesZ[axlesZ.length - 1]!, zBumpRear),
    yRearBumpBot,
    yRearBumpTop - 2 * U,
  );
  const xRearBumpBot = surface.wallXAt(zRear, yRearBumpBot);
  const xRearBumpTop = surface.wallXAt(zRear, yRearBumpTop);
  const rearBumpPivot: Vec3 = [0, (yRearBumpBot + yRearBumpTop) * 0.5, zRear];
  const bumperRear = new THREE.Group();
  bumperRear.name = 'bumper_rear';
  bumperRear.position.set(rearBumpPivot[0], rearBumpPivot[1], rearBumpPivot[2]);
  bumperRear.add(
    loftSections(
      'bumper_rear_beam',
      {
        z: -bumperDepthM,
        yBot: bumpRearChamferY - rearBumpPivot[1],
        yTop: yRearBumpTop - rearBumpPivot[1],
        halfWBot: xRearBumpBot - 0.04,
        halfWTop: xRearBumpTop - 0.03,
      },
      {
        z: 0,
        yBot: yRearBumpBot - rearBumpPivot[1],
        yTop: yRearBumpTop - rearBumpPivot[1],
        halfWBot: xRearBumpBot,
        halfWTop: xRearBumpTop,
      },
      mats.panel('bumper_rear'),
      flatShading,
    ),
    makeSocket('Socket_TowHitch', [0, floorY + 0.04 - rearBumpPivot[1], -0.12]),
  );
  const rearBumpMassKg = r3(16 * THREE.MathUtils.clamp(bumpWidthScale, 0.78, 1.35));
  const rearBumpBreakNs = Math.round(THREE.MathUtils.clamp(1980 * bumpImpulseScale, 1800, 2350));
  const rearBumpColSize: [number, number, number] = [
    r3(W + flareExtraW),
    r3(Math.max(0.12, yRearBumpTop - floorY)),
    r3(bumperDepthM),
  ];
  chassisGroup.add(bumperRear);
  chassisGroup.add(makeSocket('Socket_Bumper_Rear', rearBumpPivot));
  registerPart('bumper_rear', bumperRear, rearBumpMassKg, [0, rearBumpPivot[1], zRear - bumperDepthM * 0.5], true);
  joints.push({
    nodeName: 'bumper_rear',
    connectedNodeName: 'Chassis',
    role: 'bumper',
    kind: 'fixed',
    axis: [0, 1, 0],
    limits: [0, 0],
    stiffness: 0,
    damping: 0,
    massKg: rearBumpMassKg,
    breakawayImpulseNs: rearBumpBreakNs,
    colliderSize: rearBumpColSize,
  });

  // Taillights
  const tlH = Math.min(0.22, Math.max(0.09, yRearBelt - yRearBumpTop - 2 * U));
  const tlW = Math.max(0.04, xTailOut - xSeamRear - 0.01);
  const tlX = (xSeamRear + xTailOut) * 0.5;
  const tlDepth = U;
  const tlMidY = yRearBelt - tlH * 0.5 - U;
  const tlFrac = THREE.MathUtils.clamp((tlMidY - ySill) / Math.max(0.05, yRearBelt - ySill), 0, 1);
  const tlZ = zRear + (zRearTop - zRear) * tlFrac;
  for (const s of [-1, 1] as const) {
    const side = s > 0 ? 'rl' : 'rr';
    const tl = filletedPlate(`taillight_${side}`, [tlW, tlH, tlDepth], [s * tlX, tlMidY, tlZ - tlDepth * 0.5], mats.taillight, 0.22, flatShading);
    tl.add(makeSocket(`Socket_Taillight_${side.toUpperCase()}`, [0, 0, -tlDepth * 0.5]));
    chassisGroup.add(tl);
    registerPart(tl.name, tl, 1.5, [s * tlX, tlMidY, tlZ - tlDepth * 0.5]);
  }
}
