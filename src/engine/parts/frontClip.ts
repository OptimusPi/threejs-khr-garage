import * as THREE from 'three';
import {
  boxPart,
  extrudeProfile,
  filletedPlate,
  loftSections,
  makePlaneBasis3D,
  mirrorFacesX,
  quadShellPart,
  type ShellFace,
  type Vec2,
  type Vec3,
} from '../cad';
import { computePickupBedEnvelope, qDown, r3, U, type StationGrid, type VehicleBuildContext } from './buildContext';

/** One wheel well: arch crown plus the inner wall down to the sill. Left is mirrored for the right. */
function pushWheelWell(
  faces: ShellFace[],
  z0: number,
  z1: number,
  y0: number,
  y1: number,
  xInner0: number,
  xInner1: number,
  xOuter0: number,
  xOuter1: number,
  yWallBot: number,
): void {
  faces.push([
    [xInner0, y0, z0],
    [xOuter0, y0, z0],
    [xOuter1, y1, z1],
    [xInner1, y1, z1],
  ]);
  const eps = 1e-4;
  const up0 = y0 > yWallBot + eps;
  const up1 = y1 > yWallBot + eps;
  if (up0 && up1) {
    faces.push([
      [xInner0, yWallBot, z0],
      [xInner0, y0, z0],
      [xInner1, y1, z1],
      [xInner1, yWallBot, z1],
    ]);
  } else if (up1) {
    faces.push([
      [xInner0, yWallBot, z0],
      [xInner1, y1, z1],
      [xInner1, yWallBot, z1],
    ]);
  } else if (up0) {
    faces.push([
      [xInner0, yWallBot, z0],
      [xInner0, y0, z0],
      [xInner1, yWallBot, z1],
    ]);
  }
}

function buildUnifiedChassisStructures(
  g: StationGrid,
  hull: VehicleBuildContext['hull'],
  surface: VehicleBuildContext['surface'],
  isPickup: boolean,
  floorT: number,
  mat: THREE.Material,
  flatShading: boolean,
): THREE.Mesh[] {
  const { floorY, ySill, xWellIn, wallT } = g;
  const planes = hull.planes;
  const pickupBed = isPickup ? computePickupBedEnvelope(hull, surface) : null;
  const zStart = pickupBed ? r3(pickupBed.z0 + 0.006) : r3(planes.zRear + 0.006);
  const zEnd = r3(planes.zFront - 0.006);
  const xFloorEdge = (z: number): number => Math.max(xWellIn + 0.02, surface.wallXAt(z, ySill) - wallT * 0.6);

  const rawStops = [
    zStart,
    ...hull.stations.filter((z) => z > zStart + 0.001 && z < zEnd - 0.001),
    ...(pickupBed ? pickupBed.stops.map((s) => s.z) : []),
    planes.zCabBack,
    planes.zCowl,
    zEnd,
  ]
    .filter((z) => z >= zStart - 1e-5 && z <= zEnd + 1e-5)
    .sort((a, b) => a - b);
  const zStops: number[] = [];
  for (const z of rawStops) {
    const qz = r3(z);
    if (zStops.length === 0 || qz - zStops[zStops.length - 1]! >= 0.001) {
      zStops.push(qz);
    } else if (Math.abs(qz - zEnd) < 1e-5) {
      zStops[zStops.length - 1] = qz;
    }
  }

  const skinPts = zStops.map((z) => ({ z, y: surface.bottomAt(z) }));
  const eps = 1e-4;
  const lifted = (y: number) => y > ySill + eps;

  const floorCenterFaces: ShellFace[] = [];
  const floorSideFacesL: ShellFace[] = [];
  const archFacesL: ShellFace[] = [];

  for (let i = 0; i + 1 < skinPts.length; i++) {
    const p0 = skinPts[i]!;
    const p1 = skinPts[i + 1]!;
    if (p1.z - p0.z < eps) continue;
    floorCenterFaces.push([
      [-xWellIn, floorY, p0.z],
      [xWellIn, floorY, p0.z],
      [xWellIn, floorY, p1.z],
      [-xWellIn, floorY, p1.z],
    ]);

    const up0 = lifted(p0.y);
    const up1 = lifted(p1.y);
    const xf0 = xFloorEdge(p0.z);
    const xf1 = xFloorEdge(p1.z);
    if (!up0 && !up1) {
      floorSideFacesL.push([
        [xWellIn, floorY, p0.z],
        [xf0, floorY, p0.z],
        [xf1, floorY, p1.z],
        [xWellIn, floorY, p1.z],
      ]);
      continue;
    }

    const yEdge0 = up0 ? p0.y : ySill;
    const yEdge1 = up1 ? p1.y : ySill;
    const underBed = pickupBed != null && (p0.z + p1.z) * 0.5 < planes.zCabBack;
    const yOpen0 = r3(Math.min(g.beltY - wallT - 0.004, Math.max(ySill, up0 ? yEdge0 + 0.004 : ySill)));
    const yOpen1 = r3(Math.min(g.beltY - wallT - 0.004, Math.max(ySill, up1 ? yEdge1 + 0.004 : ySill)));
    const yA0 = underBed && pickupBed ? qDown(Math.min(yOpen0, pickupBed.tubBottomYAt(p0.z)) - 0.004) : yOpen0;
    const yA1 = underBed && pickupBed ? qDown(Math.min(yOpen1, pickupBed.tubBottomYAt(p1.z)) - 0.004) : yOpen1;
    // Rear liner starts outboard of the bed tub. Front liner owns the whole well.
    const xInner = underBed && pickupBed ? pickupBed.xLinerTuck : xWellIn;
    const rearArch = hull.arches.find((a) => a.cz < planes.zCabBack);
    const halfW = hull.spec.widthM * 0.5;
    const wxAbs = Math.max(0.14, halfW - hull.frame.wheelWidth * 0.42);
    const tireIn = wxAbs - hull.frame.wheelWidth * 0.5;
    const tireOut = wxAbs + hull.frame.wheelWidth * 0.5;
    const segmentInTire =
      underBed &&
      rearArch != null &&
      xInner > tireIn - 0.002 &&
      xInner < tireOut + 0.002 &&
      Math.min(p0.z, p1.z) < rearArch.cz + rearArch.r &&
      Math.max(p0.z, p1.z) > rearArch.cz - rearArch.r;
    const yWallBot = segmentInTire ? Math.max(yA0, yA1) + 1 : r3(ySill - 0.002);
    const xSkin0 = r3(Math.max(xInner + 0.012, surface.wallXAt(p0.z, yOpen0) - wallT * 0.5));
    const xSkin1 = r3(Math.max(xInner + 0.012, surface.wallXAt(p1.z, yOpen1) - wallT * 0.5));
    if (underBed && pickupBed) {
      const xTub = pickupBed.xWallOuter + 0.002;
      const xJoin0 = r3(Math.min(xSkin0, xTub));
      const xJoin1 = r3(Math.min(xSkin1, xTub));
      pushWheelWell(archFacesL, p0.z, p1.z, yA0, yA1, xInner, xInner, xJoin0, xJoin1, yWallBot);
      if (xSkin0 > xJoin0 + 0.004 && xSkin1 > xJoin1 + 0.004) {
        pushWheelWell(
          archFacesL, p0.z, p1.z, yOpen0, yOpen1,
          xJoin0, xJoin1, xSkin0, xSkin1,
          Math.max(yOpen0, yOpen1) + 1,
        );
      }
    } else {
      pushWheelWell(archFacesL, p0.z, p1.z, yA0, yA1, xInner, xInner, xSkin0, xSkin1, yWallBot);
    }
  }

  const meshes: THREE.Mesh[] = [
    quadShellPart(
      'chassis_pan',
      [...floorCenterFaces, ...floorSideFacesL, ...mirrorFacesX(floorSideFacesL)],
      Math.max(0.01, floorT - 0.0015),
      mat,
      'chassis',
      flatShading,
    ),
  ];
  if (archFacesL.length > 0) {
    meshes.push(
      quadShellPart(
        'chassis_wheelhouses',
        [...archFacesL, ...mirrorFacesX(archFacesL)],
        wallT * 0.75,
        mat,
        'chassis',
        flatShading,
      ),
    );
  }
  return meshes;
}

/** Builds underbody chassis + inset wheelhouse apron, front bumper, grille, headlights, hood, fenders, rockers, and optional flares. */
export function buildFrontClipAndChassis(ctx: VehicleBuildContext): void {
  const {
    spec, loadout, grid, hull, surface, mats, flatShading, chassisGroup,
    joints, wallT, floorT, bumperDepthM, flareExtraW, bumpWidthScale, bumpImpulseScale,
    fasciaDepth, grilleHalfW, isPickup, registerPart, buildHullPanelMesh, tireTangentY, makeSocket,
  } = ctx;
  const { W, floorY, ySill, beltY, yNoseBelt, zFront, xOut, xSill, xSeamFront, axlesZ } = grid;
  const planes = hull.planes;

  // 1. Unified 6 cm Chassis floor pan + slim 15 mm front/quarter wheelhouse liners (no duplicate apron)
  const chassisMat = mats.panel('chassis');
  const underbody = new THREE.Group();
  underbody.name = 'chassis';
  for (const m of buildUnifiedChassisStructures(grid, hull, surface, isPickup, floorT, chassisMat, flatShading)) {
    underbody.add(m);
  }
  chassisGroup.add(underbody);
  registerPart('chassis', underbody, spec.baseMassKg * 0.34, [0, floorY + floorT * 0.5, 0]);

  // 2. Chamfered Approach Front Bumper
  const zBumpFront = zFront + bumperDepthM;
  const yBumpBot = floorY - U;
  const yBumpTop = ySill;
  const bumpFrontChamferY = THREE.MathUtils.clamp(
    tireTangentY(spec.approachDeg, axlesZ[0]!, zBumpFront),
    yBumpBot,
    yBumpTop - 2 * U,
  );
  const xFrontBumpBot = surface.wallXAt(zFront, yBumpBot);
  const xBumpTop = surface.wallXAt(zFront, yBumpTop);
  const frontBumpPivot: Vec3 = [0, (yBumpBot + yBumpTop) * 0.5, zFront];
  const bumperGroup = new THREE.Group();
  bumperGroup.name = 'bumper_front';
  bumperGroup.position.set(frontBumpPivot[0], frontBumpPivot[1], frontBumpPivot[2]);
  bumperGroup.add(
    loftSections(
      'bumper_front_beam',
      {
        z: 0,
        yBot: yBumpBot - frontBumpPivot[1],
        yTop: yBumpTop - frontBumpPivot[1],
        halfWBot: xFrontBumpBot,
        halfWTop: xBumpTop,
      },
      {
        z: bumperDepthM,
        yBot: bumpFrontChamferY - frontBumpPivot[1],
        yTop: yBumpTop - frontBumpPivot[1],
        halfWBot: xFrontBumpBot - 0.04,
        halfWTop: xBumpTop - 0.03,
      },
      mats.panel('bumper_front'),
      flatShading,
    ),
  );
  for (const s of [-1, 1] as const) {
    bumperGroup.add(
      boxPart(
        `bumper_duct_${s > 0 ? 'l' : 'r'}`,
        [0.22, Math.min(0.06, (yBumpTop - floorY) * 0.45), 0.02],
        [s * (W * 0.25), 0, 0.105],
        mats.trim,
        flatShading,
      ),
    );
  }
  const frontBumpMassKg = r3(18 * THREE.MathUtils.clamp(bumpWidthScale, 0.78, 1.35));
  const frontBumpBreakNs = Math.round(THREE.MathUtils.clamp(2100 * bumpImpulseScale, 1850, 2400));
  const frontBumpColSize: [number, number, number] = [
    r3(W + flareExtraW),
    r3(Math.max(0.12, yBumpTop - floorY)),
    r3(bumperDepthM),
  ];
  chassisGroup.add(bumperGroup);
  chassisGroup.add(makeSocket('Socket_Bumper_Front', frontBumpPivot));
  registerPart('bumper_front', bumperGroup, frontBumpMassKg, [0, frontBumpPivot[1], zFront + bumperDepthM * 0.5], true);
  joints.push({
    nodeName: 'bumper_front',
    connectedNodeName: 'Chassis',
    role: 'bumper',
    kind: 'fixed',
    axis: [0, 1, 0],
    limits: [0, 0],
    stiffness: 0,
    damping: 0,
    massKg: frontBumpMassKg,
    breakawayImpulseNs: frontBumpBreakNs,
    colliderSize: frontBumpColSize,
  });

  // 3. Slotted Grille Bezel + Headlights
  const fasciaTopY = yNoseBelt - wallT;
  const grilleBotY = yBumpTop;
  const grilleH = Math.max(0.08, fasciaTopY - grilleBotY);
  const grilleMidY = (grilleBotY + fasciaTopY) * 0.5;
  const fasciaHalfW = Math.max(0.24, Math.min(surface.xSeamAt(zFront), xSeamFront));
  const hlSpanW = fasciaHalfW - grilleHalfW;
  const hlCenterX = grilleHalfW + hlSpanW * 0.5;
  const lensT = U * 0.5;

  const gRim = Math.min(0.026, grilleH * 0.2);
  const slotHalfW = Math.max(0.06, grilleHalfW - gRim * 1.4);
  const slotGapY = Math.min(0.016, grilleH * 0.12);
  const slotH = Math.max(0.014, (grilleH - gRim * 2 - slotGapY) * 0.5);
  const grilleHoles: Vec2[][] =
    grilleH >= 0.11
      ? [
          [[-slotHalfW, grilleMidY + slotGapY * 0.5], [slotHalfW, grilleMidY + slotGapY * 0.5], [slotHalfW, grilleMidY + slotGapY * 0.5 + slotH], [-slotHalfW, grilleMidY + slotGapY * 0.5 + slotH]],
          [[-slotHalfW, grilleMidY - slotGapY * 0.5 - slotH], [slotHalfW, grilleMidY - slotGapY * 0.5 - slotH], [slotHalfW, grilleMidY - slotGapY * 0.5], [-slotHalfW, grilleMidY - slotGapY * 0.5]],
        ]
      : [];
  const grilleGroup = new THREE.Group();
  grilleGroup.name = 'grille';
  grilleGroup.add(
    extrudeProfile(
      'grille_bezel',
      [
        [-grilleHalfW, grilleBotY],
        [grilleHalfW, grilleBotY],
        [grilleHalfW, fasciaTopY],
        [-grilleHalfW, fasciaTopY],
      ],
      grilleHoles,
      makePlaneBasis3D([0, 0, zFront], [1, 0, 0], [0, 1, 0]),
      fasciaDepth,
      mats.panel('grille'),
      { flatShading },
    ),
    boxPart(
      'grille_radiator_screen',
      [slotHalfW * 2.02, Math.max(0.04, grilleH - gRim * 1.6), lensT],
      [0, grilleMidY, zFront - fasciaDepth - lensT * 0.5 - 0.002],
      mats.trim,
      flatShading,
    ),
  );
  chassisGroup.add(grilleGroup);
  registerPart('grille', grilleGroup, 6, [0, grilleMidY, zFront]);

  for (const s of [-1, 1] as const) {
    const side = s > 0 ? 'fl' : 'fr';
    const hx = s * hlCenterX;
    const pod = new THREE.Group();
    pod.name = `headlight_${side}`;
    const bezel = loftSections(
      `hl_bezel_${side}`,
      { z: zFront - fasciaDepth, yBot: grilleBotY, yTop: fasciaTopY, halfWBot: hlSpanW * 0.5, halfWTop: hlSpanW * 0.48 },
      { z: zFront, yBot: grilleBotY + 0.004, yTop: fasciaTopY - 0.004, halfWBot: hlSpanW * 0.5, halfWTop: hlSpanW * 0.5 },
      mats.trim,
      flatShading,
    );
    bezel.position.x = hx;
    pod.add(
      bezel,
      filletedPlate(`hl_beam_${side}`, [hlSpanW * 0.8, grilleH * 0.38, lensT], [hx, grilleMidY + grilleH * 0.18, zFront + lensT * 0.5 + 0.002], mats.headlight, 0.25, flatShading),
      filletedPlate(`hl_amber_${side}`, [hlSpanW * 0.8, grilleH * 0.22, lensT], [hx, grilleMidY - grilleH * 0.22, zFront + lensT * 0.5 + 0.002], mats.amber, 0.25, flatShading),
      makeSocket(`Socket_Headlight_${side.toUpperCase()}`, [hx, grilleMidY, zFront + lensT]),
    );
    chassisGroup.add(pod);
    registerPart(`headlight_${side}`, pod, 2.5, [hx, grilleMidY, zFront]);
  }

  // 4. Hood (hinged at cowl)
  {
    const hoodPivotPos: Vec3 = [0, beltY, planes.zCowl];
    const hoodPivot = new THREE.Group();
    hoodPivot.name = 'hood';
    hoodPivot.position.set(hoodPivotPos[0], hoodPivotPos[1], hoodPivotPos[2]);
    const hoodMesh = buildHullPanelMesh('hood_shell', 'hood', mats.panel('hood'), hoodPivotPos);
    if (hoodMesh) hoodPivot.add(hoodMesh);
    chassisGroup.add(hoodPivot);
    registerPart('hood', hoodPivot, 22, [0, (beltY + yNoseBelt) * 0.5, (planes.zCowl + planes.zFront) * 0.5], true);
    joints.push({
      nodeName: 'hood',
      connectedNodeName: 'Chassis',
      role: 'hood',
      kind: 'revolute',
      axis: [1, 0, 0],
      limits: [-1.05, 0],
      stiffness: 300,
      damping: 24,
      massKg: 22,
      breakawayImpulseNs: 2800,
    });
  }

  // 5. Front Fenders (breakaway fixed joints)
  const fenderMat = mats.panel('fender');
  for (const s of [1, -1] as const) {
    const side = s > 0 ? 'fl' : 'fr';
    const name = `fender_${side}` as const;
    const piv: Vec3 = [s * xOut, (beltY + ySill) * 0.5, (planes.zCowl + planes.zFront) * 0.5];
    const fenderMassKg = r3(spec.baseMassKg * 0.045);
    chassisGroup.add(makeSocket(`Socket_Fender_${side.toUpperCase()}`, piv));
    const fenderGroup = new THREE.Group();
    fenderGroup.name = name;
    fenderGroup.position.set(piv[0], piv[1], piv[2]);
    const mesh = buildHullPanelMesh(`${name}_shell`, name, fenderMat, piv);
    if (mesh) fenderGroup.add(mesh);
    chassisGroup.add(fenderGroup);
    registerPart(name, fenderGroup, fenderMassKg, piv, true);
    joints.push({
      nodeName: name,
      connectedNodeName: 'Chassis',
      role: 'fender',
      kind: 'fixed',
      axis: [0, 1, 0],
      limits: [0, 0],
      stiffness: 0,
      damping: 0,
      massKg: fenderMassKg,
      breakawayImpulseNs: 1850,
    });
  }

  // 6. Rocker Sills (sampled at every hull station so top edge matches lower body skin to 0 mm)
  {
    const sortedArchesAsc = [...hull.arches].sort((a, b) => a.cz - b.cz);
    const rockerFacesL: ShellFace[] = [];
    const zRearLimit = planes.zRear + 0.006;
    const zFrontLimit = planes.zFront - 0.006;
    let rCursor = zRearLimit;
    const pushRockerSegment = (zA: number, zB: number) => {
      const rawStops = [
        zA,
        ...hull.stations.filter((z) => z > zA + 1e-4 && z < zB - 1e-4),
        zB,
      ].sort((a, b) => a - b);
      const stops: number[] = [];
      for (const z of rawStops) {
        if (stops.length === 0 || z - stops[stops.length - 1]! > 1e-4) stops.push(z);
      }
      for (let i = 0; i + 1 < stops.length; i++) {
        const za = stops[i]!;
        const zb = stops[i + 1]!;
        if (zb - za < 0.004) continue;
        const xSillA = r3(surface.wallXAt(za, ySill));
        const xSillB = r3(surface.wallXAt(zb, ySill));
        const yRockerBot = floorY + 0.0015;
        rockerFacesL.push([
          [xSillA, yRockerBot, r3(za)],
          [xSillA, ySill, r3(za)],
          [xSillB, ySill, r3(zb)],
          [xSillB, yRockerBot, r3(zb)],
        ]);
      }
    };
    for (const a of sortedArchesAsc) {
      const halfSpan = a.r > Math.max(0, ySill - a.cy) ? Math.sqrt(Math.max(0, a.r * a.r - Math.max(0, ySill - a.cy) ** 2)) : 0;
      const zStop = Math.min(zFrontLimit, Math.max(rCursor, a.cz - halfSpan));
      if (zStop - rCursor > 0.01) pushRockerSegment(rCursor, zStop);
      rCursor = Math.min(zFrontLimit, Math.max(rCursor, a.cz + halfSpan));
    }
    if (zFrontLimit - rCursor > 0.01) pushRockerSegment(rCursor, zFrontLimit);
    if (rockerFacesL.length > 0) {
      const rockerMat = mats.panel('rocker');
      const rL = quadShellPart('rocker_l', rockerFacesL, wallT, rockerMat, 'static_part', flatShading);
      const rR = quadShellPart('rocker_r', mirrorFacesX(rockerFacesL), wallT, rockerMat, 'static_part', flatShading);
      chassisGroup.add(rL, rR);
      registerPart('rocker_l', rL, 10, [xSill, (floorY + ySill) * 0.5, 0]);
      registerPart('rocker_r', rR, 10, [-xSill, (floorY + ySill) * 0.5, 0]);
    }
  }

  // 7. Optional Wheel-Arch Fender Flares
  if (loadout.fenderFlares) {
    const flareMat = mats.panel('fender_flare');
    const flareOut = 0.055;
    const flareBand = 0.065;
    const segs = 6;
    for (let i = 0; i < hull.arches.length; i++) {
      const a = hull.arches[i]!;
      const ribbonL: ShellFace[] = [];
      const innerPts: [number, number][] = [];
      const outerPts: [number, number][] = [];
      for (let k = 0; k <= segs; k++) {
        const th = (Math.PI * k) / segs;
        const cz = a.cz + a.r * Math.cos(th);
        const cy = a.cy + a.r * Math.sin(th);
        if (cy < ySill - 0.01) continue;
        const clampedY = Math.min(beltY - U, Math.max(ySill, cy));
        const oz = a.cz + (a.r + flareBand) * Math.cos(th);
        const oy = Math.min(beltY - U * 0.5, Math.max(ySill, a.cy + (a.r + flareBand) * Math.sin(th)));
        innerPts.push([cz, clampedY]);
        outerPts.push([oz, oy]);
      }
      for (let k = 0; k + 1 < innerPts.length; k++) {
        const [zi0, yi0] = innerPts[k]!;
        const [zi1, yi1] = innerPts[k + 1]!;
        const [zo0, yo0] = outerPts[k]!;
        const [zo1, yo1] = outerPts[k + 1]!;
        ribbonL.push([
          [surface.wallXAt(zi0, yi0) + flareOut, yi0, zi0],
          [surface.wallXAt(zo0, yo0) + 0.006, yo0, zo0],
          [surface.wallXAt(zo1, yo1) + 0.006, yo1, zo1],
          [surface.wallXAt(zi1, yi1) + flareOut, yi1, zi1],
        ]);
      }
      if (ribbonL.length > 0) {
        for (const s of [1, -1] as const) {
          const fName = `fender_flare_${i}_${s > 0 ? 'l' : 'r'}`;
          const flare = quadShellPart(fName, s > 0 ? ribbonL : mirrorFacesX(ribbonL), wallT * 0.8, flareMat, 'static_part', flatShading);
          chassisGroup.add(flare);
          registerPart(fName, flare, 2.5, [s * (xOut + flareOut * 0.5), (ySill + a.cy + a.r) * 0.5, a.cz]);
        }
      }
    }
  }
}
