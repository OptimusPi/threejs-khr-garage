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
import { computePickupBedEnvelope, r3, U, type VehicleBuildContext } from './buildContext';
import { buildRearHeaderChmsl } from './cab';

function buildIndexedBedTubMesh(
  hull: IndexedHull,
  surface: VehicleBuildContext['surface'],
  mat: THREE.Material,
  flatShading: boolean,
): THREE.Group {
  const q = (v: number): number => Math.round(v * 1000) / 1000;
  const env = computePickupBedEnvelope(hull, surface);
  const { tubT, yFloor, z0, z5, xWall, xIn, stops, railLipYAt, tgInnerMaxZAt } = env;

  const orientQuad = (pts: [Vec3, Vec3, Vec3, Vec3], hint: Vec3): ShellFace => {
    const n = computeUnitFaceNormal(pts);
    if (!n) return pts;
    return n[0] * hint[0] + n[1] * hint[1] + n[2] * hint[2] >= 0 ? pts : [pts[0], pts[3], pts[2], pts[1]];
  };
  const orientTri = (pts: [Vec3, Vec3, Vec3], hint: Vec3): ShellFace => {
    const n = computeUnitFaceNormal(pts);
    if (!n) return pts;
    return n[0] * hint[0] + n[1] * hint[1] + n[2] * hint[2] >= 0 ? pts : [pts[0], pts[2], pts[1]];
  };

  const faces: ShellFace[] = [];
  for (let i = 0; i + 1 < stops.length; i++) {
    const a = stops[i]!;
    const b = stops[i + 1]!;

    // 1. Flat center bed floor [-xIn, +xIn]
    faces.push(
      orientQuad(
        [
          [-xIn, yFloor, a.z],
          [xIn, yFloor, a.z],
          [xIn, yFloor, b.z],
          [-xIn, yFloor, b.z],
        ],
        [0, 1, 0],
      ),
    );

    // 2. Left & Right outer floor / planar boxed wheel-tub ramps & flat top
    faces.push(
      orientQuad(
        [
          [xIn, a.y, a.z],
          [xWall, a.y, a.z],
          [xWall, b.y, b.z],
          [xIn, b.y, b.z],
        ],
        [0, 1, 0],
      ),
      orientQuad(
        [
          [-xWall, a.y, a.z],
          [-xIn, a.y, a.z],
          [-xIn, b.y, b.z],
          [-xWall, b.y, b.z],
        ],
        [0, 1, 0],
      ),
    );

    // 3. Vertical inboard wheel-tub side walls at x = ±xIn
    const upA = a.y > yFloor + 1e-4;
    const upB = b.y > yFloor + 1e-4;
    if (upA && upB) {
      faces.push(
        orientQuad(
          [
            [xIn, yFloor, a.z],
            [xIn, yFloor, b.z],
            [xIn, b.y, b.z],
            [xIn, a.y, a.z],
          ],
          [-1, 0, 0],
        ),
        orientQuad(
          [
            [-xIn, yFloor, a.z],
            [-xIn, yFloor, b.z],
            [-xIn, b.y, b.z],
            [-xIn, a.y, a.z],
          ],
          [1, 0, 0],
        ),
      );
    } else if (!upA && upB) {
      faces.push(
        orientTri(
          [
            [xIn, yFloor, a.z],
            [xIn, yFloor, b.z],
            [xIn, b.y, b.z],
          ],
          [-1, 0, 0],
        ),
        orientTri(
          [
            [-xIn, yFloor, a.z],
            [-xIn, yFloor, b.z],
            [-xIn, b.y, b.z],
          ],
          [1, 0, 0],
        ),
      );
    } else if (upA && !upB) {
      faces.push(
        orientTri(
          [
            [xIn, yFloor, a.z],
            [xIn, yFloor, b.z],
            [xIn, a.y, a.z],
          ],
          [-1, 0, 0],
        ),
        orientTri(
          [
            [-xIn, yFloor, a.z],
            [-xIn, yFloor, b.z],
            [-xIn, a.y, a.z],
          ],
          [1, 0, 0],
        ),
      );
    }

    // 4. Full-length planar inner bed side walls at constant x = ±xWall (rear edge rakes parallel to tailgate inner skin)
    const yRearLipEst = railLipYAt(a.z);
    const zTopA = i === 0 ? q(Math.min(b.z - 0.018, Math.max(a.z, tgInnerMaxZAt(yRearLipEst) + 0.0035))) : a.z;
    const yTopA = railLipYAt(zTopA);
    const yTopB = railLipYAt(b.z);
    faces.push(
      orientQuad(
        [
          [xWall, a.y, a.z],
          [xWall, yTopA, zTopA],
          [xWall, yTopB, b.z],
          [xWall, b.y, b.z],
        ],
        [-1, 0, 0],
      ),
      orientQuad(
        [
          [-xWall, a.y, a.z],
          [-xWall, yTopA, zTopA],
          [-xWall, yTopB, b.z],
          [-xWall, b.y, b.z],
        ],
        [1, 0, 0],
      ),
    );
  }

  // 5. Sealed front headboard wall at z = z5
  const yFrontTop = railLipYAt(z5);
  const frontCols: [number, number][] = [
    [-xWall, -xIn],
    [-xIn, xIn],
    [xIn, xWall],
  ];
  for (const [x0, x1] of frontCols) {
    faces.push(
      orientQuad(
        [
          [x0, yFloor, z5],
          [x1, yFloor, z5],
          [x1, yFrontTop, z5],
          [x0, yFrontTop, z5],
        ],
        [0, 0, -1],
      ),
    );
  }

  const tubGroup = new THREE.Group();
  tubGroup.name = 'bed_tub';
  tubGroup.add(quadShellPart('bed_tub_shell', faces, tubT, mat, 'static_part', flatShading));

  const ribLen = Math.max(0.2, z5 - z0 - 0.10);
  const ribZ = (z5 + z0) * 0.5;
  const ribCount = 5;
  for (let i = 0; i < ribCount; i++) {
    const u = ribCount > 1 ? (i / (ribCount - 1)) * 2 - 1 : 0;
    const rx = u * Math.max(0.08, xIn - 0.06);
    tubGroup.add(boxPart(`bed_rib_${i}`, [0.028, 0.014, ribLen], [rx, yFloor + 0.007, ribZ], mat, flatShading));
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

    const tubGroup = buildIndexedBedTubMesh(hull, surface, mats.panel('bed_inner'), flatShading);
    chassisGroup.add(tubGroup);
    registerPart('bed_tub', tubGroup, 18, [0, frame.bedFloorY, (planes.zCabBack + planes.zRear) * 0.5]);

    const tgPiv: Vec3 = [0, ySill, planes.zRear];
    const tgGroup = new THREE.Group();
    tgGroup.name = 'tailgate';
    tgGroup.position.set(tgPiv[0], tgPiv[1], tgPiv[2]);
    const tgMesh = buildHullPanelMesh('tailgate_panel', 'tailgate', mats.panel('tailgate'), tgPiv);
    if (tgMesh) tgGroup.add(tgMesh);
    const tgLatchY = yRearBelt - 0.072;
    const tgLatchFrac = THREE.MathUtils.clamp((tgLatchY - ySill) / Math.max(0.05, yRearBelt - ySill), 0, 1);
    const tgSkinZ = planes.zRear + (zRearTop - planes.zRear) * tgLatchFrac - 0.022;
    tgGroup.add(
      filletedPlate(
        'tailgate_latch_cup',
        [0.145, 0.030, 0.005],
        [0, tgLatchY - tgPiv[1], tgSkinZ - tgPiv[2] - 0.002],
        mats.trim,
        0.32,
        flatShading,
      ),
      filletedPlate(
        'tailgate_latch',
        [0.105, 0.012, 0.009],
        [0, tgLatchY + 0.004 - tgPiv[1], tgSkinZ - tgPiv[2] - 0.006],
        mats.trim,
        0.35,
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
      const liftgatePiv: Vec3 = [0, frame.roofY, frame.zRoofRear];
      const liftgateGroup = new THREE.Group();
      liftgateGroup.name = 'liftgate';
      liftgateGroup.position.set(liftgatePiv[0], liftgatePiv[1], liftgatePiv[2]);
      const lgPanel = buildHullPanelMesh('liftgate_panel', 'liftgate', mats.panel('trunk'), liftgatePiv);
      if (lgPanel) liftgateGroup.add(lgPanel);
      const lgGlass = buildInsetHullGlassMesh('liftgate_glass', 'backlight', liftgatePiv);
      if (lgGlass) liftgateGroup.add(lgGlass);
      liftgateGroup.add(buildRearHeaderChmsl(hull, surface, mats, flatShading, liftgatePiv));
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
      registerPart('liftgate', liftgateGroup, 26, [0, (ySill + frame.roofY) * 0.5, (planes.zRear + frame.zRoofRear) * 0.5], true);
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

  // Recessed 3-segment corner taillights seated strictly inside `tail_corner` outer pillars (never overlapping tailgate!)
  const tlH = Math.min(0.20, Math.max(0.09, (yRearBelt - yRearBumpTop) * 0.58));
  const tlMidY = yRearBelt - tlH * 0.5 - 0.036;
  const xInCorner = Math.abs(surface.xSeamAt(zRear));
  const xOutCorner = Math.min(
    surface.wallXAt(zRear, tlMidY - tlH * 0.5),
    surface.wallXAt(zRear, tlMidY + tlH * 0.5),
  );
  const pillarSpanX = Math.max(0.055, xOutCorner - xInCorner);
  const tlW = Math.min(0.086, Math.max(0.038, pillarSpanX * 0.64));
  const tlX = xInCorner + pillarSpanX * 0.52;
  const tlDepth = 0.010;
  const tlFrac = THREE.MathUtils.clamp((tlMidY - ySill) / Math.max(0.05, yRearBelt - ySill), 0, 1);
  const tlRakeRad = Math.atan2(zRearTop - zRear, Math.max(0.1, yRearBelt - ySill));
  const xRearBeltRef = Math.max(0.2, surface.wallXAt(zRear, yRearBelt));
  const tlUInner = THREE.MathUtils.clamp((tlX - tlW * 0.5) / xRearBeltRef, 0, 1);
  const tlZ = zRear + (zRearTop - zRear) * tlFrac - 0.022 * (1 - tlUInner * tlUInner) - 0.002;
  const lensW = tlW * 0.82;
  const lensT = 0.005;
  const brakeH = tlH * 0.46;
  const turnH = tlH * 0.22;
  const revH = tlH * 0.16;
  for (const s of [-1, 1] as const) {
    const side = s > 0 ? 'rl' : 'rr';
    const tl = new THREE.Group();
    tl.name = `taillight_${side}`;
    tl.position.set(s * tlX, tlMidY, tlZ);
    tl.rotation.x = tlRakeRad;
    tl.add(
      filletedPlate(`taillight_${side}_bezel`, [tlW, tlH, tlDepth], [0, 0, -tlDepth * 0.35], mats.trim, 0.28, flatShading),
      filletedPlate(`taillight_${side}_brake`, [lensW, brakeH, lensT], [0, tlH * 0.23, -tlDepth * 0.72], mats.taillight, 0.24, flatShading),
      filletedPlate(`taillight_${side}_turn`, [lensW, turnH, lensT], [0, -tlH * 0.14, -tlDepth * 0.72], mats.amber, 0.24, flatShading),
      filletedPlate(`taillight_${side}_rev`, [lensW, revH, lensT], [0, -tlH * 0.36, -tlDepth * 0.72], mats.headlight, 0.24, flatShading),
      makeSocket(`Socket_Taillight_${side.toUpperCase()}`, [0, 0, -tlDepth]),
    );
    chassisGroup.add(tl);
    registerPart(tl.name, tl, 1.5, [s * tlX, tlMidY, tlZ - tlDepth * 0.5]);
  }
  void wheelR;
}
