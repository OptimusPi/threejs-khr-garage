import * as THREE from 'three';
import {
  boxPart,
  extrudeProfile,
  filletedPlate,
  makePlaneBasis3D,
  type HullSurfaceQuery,
  type Vec2,
  type Vec3,
  type VehicleMaterialPalette,
} from '../cad';
import type { IndexedHull } from '../indexedHull';
import { r3, type VehicleBuildContext } from './buildContext';
import { VEHICLE_GAUGE } from '../vehicleSpecs';

/**
 * Builds a perimeter-sealed interior bulkhead at longitudinal station `zCenter` whose contour
 * tracks the exact hull outer skin + shoulder arc + crown inset by `0.62 * wallT` (embedded inside
 * the solid 20 mm hull walls and 60 mm floor pan so 0 mm daylight leaks and 0 mm pokes outside).
 */
function buildSealedBulkheadMesh(
  ctx: VehicleBuildContext,
  name: string,
  zCenter: number,
  thicknessM: number,
  yTopCap: number,
  mat: THREE.Material,
): THREE.Mesh {
  const { grid, surface, wallT, floorT, flatShading } = ctx;
  const inset = wallT * 0.62;
  const yBotHull = surface.bottomAt(zCenter);
  const yTopHull = surface.topAt(zCenter);
  const crown = Math.min(surface.crownAt(zCenter), 0.25 * Math.max(0.05, yTopHull - yBotHull));
  const yEdge = yTopHull - crown;
  const rS = Math.min(
    surface.shape.shoulderRadiusM,
    0.5 * Math.max(0.02, yEdge - yBotHull),
    0.5 * surface.wallXAt(zCenter, yEdge),
  );
  const yWallTop = yEdge - rS;
  const xInner = Math.max(0.08, surface.wallXAt(zCenter, yWallTop) - rS);

  const outerHalfWAt = (y: number): number => {
    if (y <= yWallTop || rS <= 1e-4) return surface.wallXAt(zCenter, y);
    const dy = Math.min(rS, y - yWallTop);
    return xInner + Math.sqrt(Math.max(0, rS * rS - dy * dy));
  };
  const crownTopYAt = (absX: number): number => {
    const u = THREE.MathUtils.clamp(absX / Math.max(0.05, xInner), 0, 1);
    return yTopHull - crown * u * u;
  };

  const yCenterBot = grid.floorY + floorT * 0.5;
  const ySideBot = Math.max(grid.ySill - 0.006, yBotHull - 0.004);
  const ySideTop = Math.max(ySideBot + 0.06, Math.min(yTopCap, yEdge - inset));
  const xWell = Math.min(grid.xWellIn, Math.max(0.10, outerHalfWAt(ySideBot) - inset - 0.02));

  const sideSamples: Vec2[] = [];
  const N = 8;
  for (let i = 0; i <= N; i++) {
    const y = THREE.MathUtils.lerp(ySideBot, ySideTop, i / N);
    const x = Math.max(xWell + 0.01, outerHalfWAt(y) - inset);
    sideSamples.push([x, y]);
  }
  const xTop = sideSamples[sideSamples.length - 1]![0];

  const contour: Vec2[] = [
    [-xWell, yCenterBot],
    [xWell, yCenterBot],
  ];
  if (ySideBot > yCenterBot + 1e-3) {
    contour.push([xWell, ySideBot]);
  }
  for (const [x, y] of sideSamples) {
    contour.push([x, y]);
  }
  for (let j = 1; j <= 3; j++) {
    const xt = THREE.MathUtils.lerp(xTop, -xTop, j / 4);
    const yt = Math.max(ySideBot + 0.06, Math.min(yTopCap, crownTopYAt(Math.abs(xt)) - inset));
    contour.push([xt, yt]);
  }
  for (let i = sideSamples.length - 1; i >= 0; i--) {
    const [x, y] = sideSamples[i]!;
    contour.push([-x, y]);
  }
  if (ySideBot > yCenterBot + 1e-3) {
    contour.push([-xWell, ySideBot]);
  }

  return extrudeProfile(
    name,
    contour,
    [],
    makePlaneBasis3D([0, 0, zCenter], [1, 0, 0], [0, 1, 0]),
    thicknessM,
    mat,
    { offsetMode: 'centered', flatShading },
  );
}

/**
 * Builds a flush rear-header CHMSL assembly (`cab_chmsl` containing `cab_chmsl_bezel` and `cab_chmsl_lens`)
 * strictly anchored to `hull.frame.zRoofRear` / `hull.frame.roofY` (never unclamped `grid.zRoofRear`),
 * accounting for sloped header geometry and rear transom end-bow (`-0.022 m` when at `planes.zRear`)
 * so the bezel (`-3 mm`) and lens (`-6.5 mm`) sit proud of the outer header skin in `-Z` on all 6 archetypes.
 */
export function buildRearHeaderChmsl(
  hull: IndexedHull,
  surface: HullSurfaceQuery,
  mats: VehicleMaterialPalette,
  flatShading: boolean,
  pivot: Vec3 = [0, 0, 0],
): THREE.Group {
  const { frame, planes } = hull;
  const zRoofRear = frame.zRoofRear;
  const roofY = frame.roofY;
  const chmslGroup = new THREE.Group();
  chmslGroup.name = 'cab_chmsl';

  if (hull.zBacklightTop < zRoofRear - 0.005) {
    const isRearStation0 = Math.abs(hull.zBacklightTop - hull.stations[0]!) < 1e-3;
    const yHeaderBot = surface.topAt(hull.zBacklightTop);
    const headerSpanY = Math.max(0.024, roofY - yHeaderBot);
    const tailRun = frame.zRearTop - planes.zRear;
    const rearZAtY = (y: number): number =>
      planes.zRear +
      tailRun * THREE.MathUtils.clamp((y - frame.ySill) / Math.max(0.1, frame.yRearBelt - frame.ySill), 0, 1);
    const zHeaderBotSkin = isRearStation0 ? rearZAtY(yHeaderBot) - 0.022 : hull.zBacklightTop;
    const isRoofRearStation0 = Math.abs(zRoofRear - hull.stations[0]!) < 1e-3;
    const zHeaderTopSkin = isRoofRearStation0 ? rearZAtY(roofY) - 0.022 : zRoofRear;

    const yMid = 0.5 * (yHeaderBot + roofY);
    const zMid = 0.5 * (zHeaderBotSkin + zHeaderTopSkin) - 0.002;
    const headerSlopeRad = Math.atan2(zHeaderTopSkin - zHeaderBotSkin, headerSpanY);
    const bezelH = Math.min(0.026, Math.max(0.016, headerSpanY * 0.34));
    const lensH = bezelH * 0.62;

    chmslGroup.position.set(0 - pivot[0], yMid - pivot[1], zMid - pivot[2]);
    chmslGroup.rotation.x = headerSlopeRad;
    chmslGroup.add(
      filletedPlate('cab_chmsl_bezel', [0.25, bezelH, 0.008], [0, 0, -0.003], mats.trim, 0.35, flatShading),
      filletedPlate('cab_chmsl_lens', [0.22, lensH, 0.005], [0, 0, -0.0065], mats.chmsl, 0.35, flatShading),
    );
  } else {
    const headerH = Math.max(0.03, hull.cabHeaderHeightM);
    const bezelH = Math.min(0.026, headerH * 0.34);
    const yMid = roofY - headerH * 0.5;
    const isRearTransom = Math.abs(zRoofRear - planes.zRear) < 0.03 || Math.abs(planes.zCabBack - planes.zRear) < 0.03;
    const tailRun = frame.zRearTop - planes.zRear;
    const zTransom =
      planes.zRear +
      tailRun * THREE.MathUtils.clamp((yMid - frame.ySill) / Math.max(0.1, frame.yRearBelt - frame.ySill), 0, 1) -
      0.022;
    const zSkin = isRearTransom ? Math.min(zRoofRear, zTransom) - 0.002 : Math.min(zRoofRear, planes.zCabBack) - 0.002;

    chmslGroup.position.set(0 - pivot[0], yMid - pivot[1], zSkin - pivot[2]);
    chmslGroup.add(
      filletedPlate('cab_chmsl_bezel', [0.25, bezelH, 0.008], [0, 0, -0.003], mats.trim, 0.35, flatShading),
      filletedPlate('cab_chmsl_lens', [0.22, bezelH * 0.62, 0.005], [0, 0, -0.0065], mats.chmsl, 0.35, flatShading),
    );
  }
  return chmslGroup;
}

/**
 * Builds the cab greenhouse shell, flush header CHMSL, perimeter-sealed firewall/backwall bulkheads,
 * windshield/backlight/quarter glass, and optional prismatic moonroof.
 */
export function buildCabAssembly(ctx: VehicleBuildContext): void {
  const {
    spec, loadout, grid, hull, surface, mats, flatShading, chassisGroup,
    joints, wallT, hasLiftgate, registerPart, buildHullPanelMesh, buildInsetHullGlassMesh,
  } = ctx;
  const { beltY, roofY, zRoofFront, zRoofRear, xOut, xRoofOut } = grid;
  const planes = hull.planes;

  const cabGroup = new THREE.Group();
  cabGroup.name = 'cab_roof';
  const cabMesh = buildHullPanelMesh('cab_shell', 'cab', mats.panel('cab_roof'));
  if (cabMesh) cabGroup.add(cabMesh);

  if (!hasLiftgate) {
    cabGroup.add(buildRearHeaderChmsl(hull, surface, mats, flatShading));
  }

  chassisGroup.add(cabGroup);
  registerPart('cab_roof', cabGroup, r3(spec.baseMassKg * 0.09 + 4), [0, (beltY + roofY) * 0.5, (zRoofFront + zRoofRear) * 0.5]);

  // Perimeter-sealed cowl firewall & rear cab bulkhead (0 mm gap to cab sides, beltline, and floor pan)
  const fwZ = planes.zCowl - wallT * 0.65;
  const fwYTop = Math.min(beltY, surface.topAt(fwZ)) - 0.003;
  const firewall = buildSealedBulkheadMesh(ctx, 'cab_frontwall', fwZ, wallT, fwYTop, mats.panel('cab_back'));
  chassisGroup.add(firewall);
  registerPart('cab_frontwall', firewall, r3(spec.baseMassKg * 0.18), [0, (grid.ySill + fwYTop) * 0.5, fwZ]);

  if (!hasLiftgate) {
    const bwZ = planes.zCabBack + wallT * 0.55;
    const bwYTop = beltY - 0.002;
    const backwall = buildSealedBulkheadMesh(ctx, 'cab_backwall', bwZ, wallT, bwYTop, mats.panel('cab_back'));
    chassisGroup.add(backwall);
    registerPart('cab_backwall', backwall, r3(spec.baseMassKg * 0.055), [0, (grid.ySill + bwYTop) * 0.5, bwZ]);
  }

  // Fixed greenhouse glass
  const wsMesh = buildInsetHullGlassMesh('windshield_glass', 'windshield');
  if (wsMesh) {
    chassisGroup.add(wsMesh);
    registerPart('windshield_glass', wsMesh, 11, [0, (beltY + roofY) * 0.5, (planes.zCowl + zRoofFront) * 0.5]);
  }

  if (!hasLiftgate) {
    const rearGlassMesh = buildInsetHullGlassMesh('rear_cab_glass', 'backlight');
    if (rearGlassMesh) {
      chassisGroup.add(rearGlassMesh);
      registerPart('rear_cab_glass', rearGlassMesh, 8, [0, (beltY + roofY) * 0.5, (planes.zCabBack + zRoofRear) * 0.5]);
    }
  }

  for (const [qName, qId, sx] of [
    ['cab_quarter_glass_l', 'glass_quarter_l', 1],
    ['cab_quarter_glass_r', 'glass_quarter_r', -1],
  ] as const) {
    const qMesh = buildInsetHullGlassMesh(qName, qId);
    if (qMesh) {
      chassisGroup.add(qMesh);
      registerPart(qName, qMesh, 2.5, [sx * xOut, (beltY + roofY) * 0.5, (planes.zCabBack + (planes.zRearDoorRear ?? planes.zDoorRear)) * 0.5]);
    }
  }

  const roofLenZ = zRoofFront - zRoofRear;
  if (loadout.moonroof && roofLenZ > VEHICLE_GAUGE.moonroofMinRoofLenM) {
    const mrHalfW = xRoofOut * 0.46;
    const mrHalfLen = Math.min(0.34, roofLenZ * 0.22);
    const mrCenterZ = (zRoofFront + zRoofRear) * 0.5;
    const moonroof = new THREE.Group();
    moonroof.name = 'moonroof';
    moonroof.position.set(0, roofY + 0.008, mrCenterZ);
    moonroof.add(boxPart('moonroof_glass', [mrHalfW * 1.96, 0.014, mrHalfLen * 1.96], [0, 0, 0], mats.glass, false));
    chassisGroup.add(moonroof);
    registerPart('moonroof', moonroof, 9, [0, roofY, mrCenterZ], true);
    joints.push({
      nodeName: 'moonroof',
      connectedNodeName: 'Chassis',
      role: 'moonroof',
      kind: 'prismatic',
      axis: [0, 0, -1],
      limits: [0, r3(mrHalfLen * 1.7)],
      stiffness: 40,
      damping: 8,
      massKg: 9,
      breakawayImpulseNs: 1800,
    });
  }
}
