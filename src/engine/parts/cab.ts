import * as THREE from 'three';
import { boxPart, loftSections } from '../cad';
import { r3, type VehicleBuildContext } from './buildContext';
import { VEHICLE_GAUGE } from '../vehicleSpecs';

/**
 * Builds the cab greenhouse shell, CHMSL, surface-inset firewall/backwall bulkheads,
 * surface-inset jamb backing strips (guaranteed zero poke-through past the A-pillar/shoulder),
 * windshield/backlight/quarter glass, and optional prismatic moonroof.
 */
export function buildCabAssembly(ctx: VehicleBuildContext): void {
  const {
    spec, loadout, grid, hull, surface, mats, flatShading, chassisGroup,
    joints, wallT, hasLiftgate, registerPart, buildHullPanelMesh, buildInsetHullGlassMesh,
  } = ctx;
  const { ySill, beltY, roofY, zRoofFront, zRoofRear, xOut, xRoofOut } = grid;
  const planes = hull.planes;

  const cabGroup = new THREE.Group();
  cabGroup.name = 'cab_roof';
  const cabMesh = buildHullPanelMesh('cab_shell', 'cab', mats.panel('cab_roof'));
  if (cabMesh) cabGroup.add(cabMesh);

  const chmslH = 0.024;
  cabGroup.add(boxPart('cab_chmsl', [0.24, chmslH, 0.024], [0, roofY + chmslH * 0.5, zRoofRear + 0.036], mats.chmsl, flatShading));

  // Surface-inset B/C-pillar shut-line backing flanges: strictly inside `safeInteriorHalfW`
  // at both sill, belt, and roof stations so zero shards can ever poke through the yellow greenhouse.
  const flangeT = 0.012;
  const flangeClear = wallT + 0.016;
  const flangeZStops = [
    planes.zDoorRear,
    ...(planes.zRearDoorRear !== undefined ? [planes.zRearDoorRear] : []),
  ];
  for (let fi = 0; fi < flangeZStops.length; fi++) {
    const zFlange = flangeZStops[fi]!;
    const yLowerBot = ySill + 0.012;
    const yLowerTop = beltY - 0.012;
    const lowerH = Math.max(0.1, yLowerTop - yLowerBot);
    const xLowerSafe = Math.min(
      surface.safeInteriorHalfW(zFlange, yLowerBot, flangeClear),
      surface.safeInteriorHalfW(zFlange, yLowerTop, flangeClear),
    ) - flangeT * 0.5;

    const yUpperBot = beltY + 0.012;
    const yUpperTop = Math.min(surface.topAt(zFlange) - wallT - 0.02, roofY - 0.03);
    const upperH = yUpperTop - yUpperBot;
    const xUpperBot = surface.safeInteriorHalfW(zFlange, yUpperBot, flangeClear) - flangeT * 0.5;
    const xUpperTop = surface.safeInteriorHalfW(zFlange, yUpperTop, flangeClear) - flangeT * 0.5;

    for (const s of [1, -1] as const) {
      const tag = s > 0 ? 'l' : 'r';
      cabGroup.add(
        boxPart(
          `jamb_backing_lower_${fi}_${tag}`,
          [flangeT, lowerH, 0.038],
          [s * xLowerSafe, (yLowerBot + yLowerTop) * 0.5, zFlange],
          mats.trim,
          flatShading,
        ),
      );
      if (upperH > 0.08 && xUpperTop > 0.12) {
        const dx = xUpperBot - xUpperTop;
        const upperLen = Math.hypot(dx, upperH);
        const upperTilt = Math.atan2(dx, upperH);
        const upperPost = boxPart(
          `jamb_backing_upper_${fi}_${tag}`,
          [flangeT, upperLen, 0.032],
          [s * ((xUpperBot + xUpperTop) * 0.5), (yUpperBot + yUpperTop) * 0.5, zFlange],
          mats.trim,
          flatShading,
        );
        upperPost.rotation.z = s * upperTilt;
        cabGroup.add(upperPost);
      }
    }
  }

  chassisGroup.add(cabGroup);
  registerPart('cab_roof', cabGroup, r3(spec.baseMassKg * 0.09 + 4), [0, (beltY + roofY) * 0.5, (zRoofFront + zRoofRear) * 0.5]);

  // Surface-conforming trapezoidal firewall & rear cab bulkhead (clipped strictly inside cowl shoulder & rocker tuck)
  const bulkClear = wallT + 0.028;
  const bulkYBot = ySill + 0.004;
  const fwZRear = planes.zCowl - wallT * 2.1;
  const fwZFront = planes.zCowl - wallT * 1.2;
  const bulkYTop = Math.min(beltY, surface.topAt(fwZFront)) - wallT * 1.9;
  const firewall = loftSections(
    'cab_frontwall',
    {
      z: fwZRear,
      yBot: bulkYBot,
      yTop: bulkYTop,
      halfWBot: surface.safeInteriorHalfW(fwZRear, bulkYBot, bulkClear),
      halfWTop: surface.safeInteriorHalfW(fwZRear, bulkYTop, bulkClear),
    },
    {
      z: fwZFront,
      yBot: bulkYBot,
      yTop: bulkYTop,
      halfWBot: surface.safeInteriorHalfW(fwZFront, bulkYBot, bulkClear),
      halfWTop: surface.safeInteriorHalfW(fwZFront, bulkYTop, bulkClear),
    },
    mats.panel('cab_back'),
    flatShading,
  );
  chassisGroup.add(firewall);
  registerPart('cab_frontwall', firewall, r3(spec.baseMassKg * 0.18), [0, (bulkYBot + bulkYTop) * 0.5, planes.zCowl - wallT * 1.2]);

  const bwZRear = planes.zCabBack + wallT * 0.15;
  const bwZFront = planes.zCabBack + wallT * 1.15;
  const backwall = loftSections(
    'cab_backwall',
    {
      z: bwZRear,
      yBot: bulkYBot,
      yTop: bulkYTop,
      halfWBot: surface.safeInteriorHalfW(bwZRear, bulkYBot, bulkClear),
      halfWTop: surface.safeInteriorHalfW(bwZRear, bulkYTop, bulkClear),
    },
    {
      z: bwZFront,
      yBot: bulkYBot,
      yTop: bulkYTop,
      halfWBot: surface.safeInteriorHalfW(bwZFront, bulkYBot, bulkClear),
      halfWTop: surface.safeInteriorHalfW(bwZFront, bulkYTop, bulkClear),
    },
    mats.panel('cab_back'),
    flatShading,
  );
  chassisGroup.add(backwall);
  registerPart('cab_backwall', backwall, r3(spec.baseMassKg * 0.055), [0, (bulkYBot + bulkYTop) * 0.5, planes.zCabBack + wallT * 0.65]);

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
