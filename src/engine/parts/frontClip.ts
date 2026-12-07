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
import { r3, U, type ArchSpan, type StationGrid, type VehicleBuildContext } from './buildContext';

function buildMasterArchPolyline(
  zStart: number,
  zEnd: number,
  arches: readonly ArchSpan[],
  yBaseAt: (z: number) => number,
): { z: number; y: number }[] {
  const sorted = [...arches].sort((a, b) => a.az - b.az);
  const out: { z: number; y: number }[] = [{ z: zStart, y: yBaseAt(zStart) }];
  let cursor = zStart;
  for (const a of sorted) {
    const zLo = Math.max(cursor, a.zLo);
    if (zLo > cursor + 1e-4) out.push({ z: zLo, y: yBaseAt(zLo) });
    for (const pt of a.curvePts) {
      if (pt.z < zStart - 1e-4 || pt.z > zEnd + 1e-4) continue;
      if (pt.z > out[out.length - 1]!.z + 1e-4) {
        out.push({ z: pt.z, y: Math.max(yBaseAt(pt.z), pt.y) });
      }
    }
    cursor = Math.max(cursor, Math.min(zEnd, a.zHi));
  }
  if (zEnd > out[out.length - 1]!.z + 1e-4) out.push({ z: zEnd, y: yBaseAt(zEnd) });
  return out;
}

function buildUnifiedChassisShell(
  g: StationGrid,
  hull: VehicleBuildContext['hull'],
  surface: VehicleBuildContext['surface'],
  zStart: number,
  zEnd: number,
  floorT: number,
  mat: THREE.Material,
  flatShading: boolean,
): THREE.Mesh {
  const { floorY, ySill, xWellIn, wallT } = g;
  const xFloorEdge = (z: number): number => Math.max(xWellIn + 0.02, surface.wallXAt(z, ySill) - wallT * 0.6);
  // Sample the exact same stations & wheel-arch bottom profile as `IndexedHull` so zero gaps or overlaps occur.
  const skinPts = hull.stations
    .filter((z) => z >= zStart - 1e-4 && z <= zEnd + 1e-4)
    .map((z) => ({ z, y: surface.bottomAt(z) }));
  const eps = 1e-4;
  const lifted = (y: number) => y > ySill + eps;
  const xCeil = (z: number, y: number): number => Math.max(xWellIn + 0.012, Math.min(xFloorEdge(z), surface.wallXAt(z, y) - wallT));

  const centerFaces: ShellFace[] = [];
  const leftFaces: ShellFace[] = [];

  for (let i = 0; i + 1 < skinPts.length; i++) {
    const p0 = skinPts[i]!;
    const p1 = skinPts[i + 1]!;
    if (p1.z - p0.z < eps) continue;
    centerFaces.push([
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
      leftFaces.push([
        [xWellIn, floorY, p0.z],
        [xf0, floorY, p0.z],
        [xf1, floorY, p1.z],
        [xWellIn, floorY, p1.z],
      ]);
      continue;
    }

    const y0 = up0 ? p0.y : ySill;
    const y1 = up1 ? p1.y : ySill;
    leftFaces.push([
      [xWellIn, y0, p0.z],
      [xCeil(p0.z, y0), y0, p0.z],
      [xCeil(p1.z, y1), y1, p1.z],
      [xWellIn, y1, p1.z],
    ]);
    leftFaces.push([
      [xWellIn, floorY, p0.z],
      [xWellIn, y0, p0.z],
      [xWellIn, y1, p1.z],
      [xWellIn, floorY, p1.z],
    ]);
    if (!up0) {
      leftFaces.push([
        [xWellIn, floorY, p0.z],
        [xf0, floorY, p0.z],
        [xCeil(p0.z, ySill), ySill, p0.z],
        [xWellIn, ySill, p0.z],
      ]);
    }
    if (!up1) {
      leftFaces.push([
        [xf1, floorY, p1.z],
        [xWellIn, floorY, p1.z],
        [xWellIn, ySill, p1.z],
        [xCeil(p1.z, ySill), ySill, p1.z],
      ]);
    }
  }

  return quadShellPart(
    'chassis_pan',
    [...centerFaces, ...leftFaces, ...mirrorFacesX(leftFaces)],
    floorT,
    mat,
    'chassis',
    flatShading,
  );
}

/** Builds underbody chassis + inset wheelhouse apron, front bumper, grille, headlights, hood, fenders, rockers, and optional flares. */
export function buildFrontClipAndChassis(ctx: VehicleBuildContext): void {
  const {
    spec, loadout, grid, hull, surface, mats, flatShading, chassisGroup,
    joints, wallT, floorT, bumperDepthM, flareExtraW, bumpWidthScale, bumpImpulseScale,
    fasciaDepth, grilleHalfW, registerPart, buildHullPanelMesh, tireTangentY, makeSocket,
  } = ctx;
  const { W, floorY, ySill, beltY, yNoseBelt, zFront, zRear, xOut, xSill, xSeamFront, axlesZ } = grid;
  const planes = hull.planes;

  // 1. Unified 6 cm Chassis + inset wheelhouse apron
  const chassisMat = mats.panel('chassis');
  const underbody = new THREE.Group();
  underbody.name = 'chassis';
  underbody.add(buildUnifiedChassisShell(grid, hull, surface, zRear, zFront, floorT, chassisMat, flatShading));
  const apronMesh = buildHullPanelMesh('chassis_apron', 'apron', chassisMat, [0, 0, 0], wallT * 0.75);
  if (apronMesh) underbody.add(apronMesh);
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

  // 6. Rocker Sills (clean structured quads spanning between wheel arches)
  {
    const sortedArchesAsc = [...hull.arches].sort((a, b) => a.cz - b.cz);
    const rockerFacesL: ShellFace[] = [];
    let rCursor = planes.zRear;
    const pushRockerSegment = (zA: number, zB: number) => {
      const stops = [zA];
      if (planes.zCabBack > zA + 1e-4 && planes.zCabBack < zB - 1e-4) stops.push(planes.zCabBack);
      if (planes.zCowl > zA + 1e-4 && planes.zCowl < zB - 1e-4) stops.push(planes.zCowl);
      stops.push(zB);
      for (let i = 0; i + 1 < stops.length; i++) {
        const za = stops[i]!;
        const zb = stops[i + 1]!;
        if (zb - za < 0.008) continue;
        rockerFacesL.push([
          [surface.wallXAt(za, floorY), floorY, za],
          [surface.wallXAt(za, ySill), ySill, za],
          [surface.wallXAt(zb, ySill), ySill, zb],
          [surface.wallXAt(zb, floorY), floorY, zb],
        ]);
      }
    };
    for (const a of sortedArchesAsc) {
      const halfSpan = a.r > Math.max(0, ySill - a.cy) ? Math.sqrt(Math.max(0, a.r * a.r - Math.max(0, ySill - a.cy) ** 2)) : 0;
      const zStop = Math.min(planes.zFront, Math.max(rCursor, a.cz - halfSpan));
      if (zStop - rCursor > 0.01) pushRockerSegment(rCursor, zStop);
      rCursor = Math.min(planes.zFront, Math.max(rCursor, a.cz + halfSpan));
    }
    if (planes.zFront - rCursor > 0.01) pushRockerSegment(rCursor, planes.zFront);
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
