import * as THREE from 'three';
import {
  boxPart,
  extrudeProfile,
  filletedPlate,
  finalizeGeometry,
  loftSections,
  makePlaneBasis3D,
} from '../cad';
import { VEHICLE_GAUGE } from '../vehicleSpecs';
import type { VehicleBuildContext } from './buildContext';

/**
 * Builds the cabin interior: surface-inset dashboard (never pokes through the cowl/A-pillar),
 * rearview mirror, steering wheel, pedals, shifter, and seats with KHR IK anchors.
 */
export function buildInteriorAssembly(ctx: VehicleBuildContext): void {
  const {
    loadout, grid, surface, mats, flatShading, chassisGroup, ikDots,
    floorT, floorInnerTopY, wallT, firewallCabFaceZ, isPickup,
    registerPart, makeSocket,
  } = ctx;
  const { W, floorY, beltY, roofY, zRoofFront, zCabBack, xWellIn } = grid;

  const dashMat = mats.panel('interior_dash');
  const seatMat = mats.panel('interior_seat');
  const steerMat = mats.panel('interior_wheel');

  // Surface-conforming Dashboard (strictly inset inside `safeInteriorHalfW` so zero shards poke through A-pillars)
  const dashDepth = VEHICLE_GAUGE.dashboardDepthM;
  const dashHeight = VEHICLE_GAUGE.dashboardHeightM;
  const dashZFront = firewallCabFaceZ - 0.008;
  const dashZRear = dashZFront - dashDepth;
  const dashZ = (dashZFront + dashZRear) * 0.5;
  const dashYBot = beltY - dashHeight;
  const dashYTop = beltY - wallT - 0.015;
  const dashY = (dashYBot + dashYTop) * 0.5;
  const dashClear = wallT + 0.022;

  const dash = loftSections(
    'dashboard',
    {
      z: dashZRear,
      yBot: dashYBot + 0.02,
      yTop: dashYTop - 0.01,
      halfWBot: surface.safeInteriorHalfW(dashZRear, dashYBot + 0.02, dashClear) * 0.96,
      halfWTop: surface.safeInteriorHalfW(dashZRear, dashYTop - 0.01, dashClear) * 0.92,
    },
    {
      z: dashZFront,
      yBot: dashYBot,
      yTop: dashYTop,
      halfWBot: surface.safeInteriorHalfW(dashZFront, dashYBot, dashClear),
      halfWTop: surface.safeInteriorHalfW(dashZFront, dashYTop, dashClear) * 0.96,
    },
    dashMat,
    flatShading,
  );
  chassisGroup.add(dash);
  registerPart('dashboard', dash, 14, [0, dashY, dashZ]);

  // Sleek contoured Rearview Mirror
  const rv = new THREE.Group();
  rv.name = 'mirror_rearview';
  const rvDrop = 0.085;
  rv.position.set(0, roofY - rvDrop, zRoofFront - 0.045);
  const rvHousingH = 0.048;
  const rvStemBot = rvHousingH * 0.45;
  const rvStemTop = rvDrop - wallT;
  const rvStemH = Math.max(0.02, rvStemTop - rvStemBot);
  rv.add(
    filletedPlate('mirror_rearview_body', [0.195, rvHousingH, 0.020], [0, 0, 0], mats.trim, 0.34, flatShading),
    filletedPlate('mirror_rearview_plane', [0.180, rvHousingH * 0.80, 0.005], [0, 0, -0.011], mats.mirror, 0.32, false),
    boxPart('mirror_rearview_stem', [0.011, rvStemH, 0.011], [0, rvStemBot + rvStemH * 0.5, 0.004], mats.trim, flatShading),
    filletedPlate('mirror_rearview_mount', [0.036, 0.008, 0.028], [0, rvStemTop - 0.004, 0.006], mats.trim, 0.3, flatShading),
  );
  chassisGroup.add(rv);
  registerPart('mirror_rearview', rv, 0.3, [0, roofY - rvDrop, zRoofFront - 0.045]);

  // Steering Wheel + Column + Hand IK
  const driverX = Math.min(W * 0.21, Math.max(0.16, xWellIn - 0.16));
  const steerZ = dashZ - 0.2;
  const steerY = beltY - 0.04;
  const steerTiltX = 0.38;
  const steerPivot = new THREE.Group();
  steerPivot.name = 'steering_wheel';
  steerPivot.position.set(driverX, steerY, steerZ);
  steerPivot.rotation.x = steerTiltX;
  const rimMesh = new THREE.Mesh(
    finalizeGeometry(new THREE.TorusGeometry(0.16, 0.022, 6, 12), { flatShading, forceBoxUVs: true }),
    steerMat,
  );
  rimMesh.name = 'steering_wheel_rim';
  const colShaft = new THREE.Mesh(
    finalizeGeometry(new THREE.CylinderGeometry(0.02, 0.024, 0.22, 6), { flatShading, forceBoxUVs: true }),
    mats.trim,
  );
  colShaft.name = 'steering_wheel_column';
  colShaft.rotation.x = Math.PI / 2;
  colShaft.position.z = 0.11;
  steerPivot.add(
    rimMesh,
    colShaft,
    boxPart('steering_wheel_spoke', [0.3, 0.026, 0.02], [0, 0, 0], dashMat, flatShading),
    makeSocket('IK_Hand_Steer_L', [0.155, 0.03, 0]),
    makeSocket('IK_Hand_Steer_R', [-0.155, 0.03, 0]),
  );
  chassisGroup.add(steerPivot);
  registerPart('steering_wheel', steerPivot, 2.5, [driverX, steerY, steerZ]);
  const handDy = 0.03 * Math.cos(steerTiltX);
  const handDz = 0.03 * Math.sin(steerTiltX);
  ikDots.push(
    { name: 'IK_Hand_Steer_L', position: [driverX + 0.155, steerY + handDy, steerZ + handDz], color: 0x38bdf8 },
    { name: 'IK_Hand_Steer_R', position: [driverX - 0.155, steerY + handDy, steerZ + handDz], color: 0x38bdf8 },
  );

  // Driver Pedals + Foot IK
  const pedalZ = dashZ - 0.04;
  const pedalY = floorInnerTopY + 0.08;
  const pedalMountY = Math.max(pedalY + 0.12, dashY - dashHeight * 0.45);
  const pedalMountZ = firewallCabFaceZ - 0.03;
  const pedals = new THREE.Group();
  pedals.name = 'pedals';
  const addPedalAssembly = (name: string, px: number, py: number, pz: number, w: number, h: number) => {
    const pad = boxPart(name, [w, h, 0.018], [px, py, pz], mats.trim, flatShading);
    pad.rotation.x = -0.45;
    const dy = pedalMountY - py;
    const dz = pedalMountZ - pz;
    const armLen = Math.hypot(dy, dz);
    const arm = boxPart(`${name}_arm`, [0.014, armLen, 0.014], [px, (py + pedalMountY) * 0.5, (pz + pedalMountZ) * 0.5], mats.trim, flatShading);
    arm.rotation.x = Math.atan2(dz, dy);
    pedals.add(pad, arm);
  };
  addPedalAssembly('pedal_throttle', driverX - 0.075, pedalY, pedalZ, 0.055, 0.11);
  addPedalAssembly('pedal_brake', driverX + 0.045, pedalY + 0.015, pedalZ - 0.015, 0.085, 0.075);
  pedals.add(
    boxPart('pedal_bracket', [0.18, 0.024, 0.04], [driverX - 0.015, pedalMountY, pedalMountZ], mats.trim, flatShading),
    makeSocket('IK_Foot_R', [driverX - 0.075, pedalY, pedalZ - 0.02]),
    makeSocket('IK_Foot_L', [driverX + 0.045, pedalY + 0.015, pedalZ - 0.03]),
  );
  chassisGroup.add(pedals);
  registerPart('pedals', pedals, 1.5, [driverX, pedalY, pedalZ]);
  ikDots.push(
    { name: 'IK_Foot_R', position: [driverX - 0.075, pedalY, pedalZ - 0.02], color: 0x4ade80 },
    { name: 'IK_Foot_L', position: [driverX + 0.045, pedalY + 0.015, pedalZ - 0.03], color: 0x4ade80 },
  );

  // Shifter + Hand IK
  const shifterZ = dashZ - 0.28;
  const shifterBaseY = floorY + floorT;
  const shifterPivot = new THREE.Group();
  shifterPivot.name = 'shifter';
  shifterPivot.position.set(0, shifterBaseY, shifterZ);
  const shifterBoot = boxPart('shifter_boot', [0.11, 0.06, 0.14], [0, 0.03, 0], dashMat, flatShading);
  const stick = new THREE.Mesh(
    finalizeGeometry(new THREE.CylinderGeometry(0.011, 0.014, 0.32, 6), { flatShading, forceBoxUVs: true }),
    mats.trim,
  );
  stick.name = 'shifter_stick';
  stick.position.y = 0.20;
  const knob = new THREE.Mesh(
    finalizeGeometry(new THREE.OctahedronGeometry(0.03, 0), { flatShading, forceBoxUVs: true }),
    steerMat,
  );
  knob.name = 'shifter_knob';
  knob.position.y = 0.37;
  shifterPivot.add(shifterBoot, stick, knob, makeSocket('IK_Hand_Shifter', [0, 0.38, 0]));
  chassisGroup.add(shifterPivot);
  registerPart('shifter', shifterPivot, 1.2, [0, shifterBaseY + 0.2, shifterZ]);
  ikDots.push({ name: 'IK_Hand_Shifter', position: [0, shifterBaseY + 0.38, shifterZ], color: 0xf59e0b });

  // Front & Optional Rear Seats + Hip IK
  const seatZ = Math.min(dashZ - 0.4, Math.max(zCabBack + 0.28, dashZ - 0.6));
  const seatSpanW = Math.min(W - 0.4, xWellIn * 1.92);
  const seatY = floorY + 0.18;
  const cushionH = VEHICLE_GAUGE.seatCushionThicknessM;
  const cushionD = VEHICLE_GAUGE.seatCushionDepthM;
  const pedestalFloorY = floorY + floorT;
  const pedestalTopY = seatY - cushionH * 0.5;
  const pedestalH = pedestalTopY - pedestalFloorY;
  const pedestalCenterY = pedestalFloorY + pedestalH * 0.5;
  const pedestalD = cushionD * VEHICLE_GAUGE.seatPedestalDepthFraction;
  const maxHeadRoom = Math.max(0.34, roofY - 0.09 - seatY);
  const backH = Math.min(0.46, maxHeadRoom * 0.74);

  const buildSeatCushionMesh = (name: string, w: number, xCenter: number, yCenter: number, zCenter: number) =>
    extrudeProfile(
      name,
      [
        [-cushionD * 0.5, -cushionH * 0.5],
        [cushionD * 0.5, -cushionH * 0.42],
        [cushionD * 0.5, cushionH * 0.52],
        [-cushionD * 0.5, cushionH * 0.42],
      ],
      [],
      makePlaneBasis3D([xCenter - w * 0.5, yCenter, zCenter], [0, 0, 1], [0, 1, 0]),
      w,
      seatMat,
      { cornerRadiusM: 0.022, cornerSegs: 2, flatShading },
    );

  const buildSeatBackMesh = (name: string, w: number, xCenter: number, yBot: number, zCenter: number) =>
    extrudeProfile(
      name,
      [
        [-0.046, 0],
        [0.052, 0],
        [0.012, backH * 0.58],
        [-0.014, backH],
        [-0.072, backH * 0.96],
        [-0.064, backH * 0.42],
      ],
      [],
      makePlaneBasis3D([xCenter - w * 0.5, yBot, zCenter], [0, 0, 1], [0, 1, 0]),
      w,
      seatMat,
      { cornerRadiusM: 0.022, cornerSegs: 2, flatShading },
    );

  const buildHeadrestAssembly = (prefix: string, w: number, xCenter: number, yBackTop: number, zBackTop: number) => {
    const headH = Math.min(0.115, Math.max(0.078, maxHeadRoom - backH - 0.035));
    const hw = Math.min(0.20, w * 0.54);
    const postGap = 0.022;
    const postLen = postGap + 0.028;
    const hg = new THREE.Group();
    hg.name = `${prefix}_headrest_group`;
    for (const ps of [-1, 1] as const) {
      const post = new THREE.Mesh(
        finalizeGeometry(new THREE.CylinderGeometry(0.006, 0.006, postLen, 6), { flatShading, forceBoxUVs: true }),
        mats.trim,
      );
      post.name = `${prefix}_headrest_post_${ps > 0 ? 'l' : 'r'}`;
      post.position.set(xCenter + ps * hw * 0.28, yBackTop + postGap * 0.5, zBackTop);
      post.rotation.x = -0.14;
      hg.add(post);
    }
    const pad = extrudeProfile(
      `${prefix}_headrest`,
      [
        [-0.034, 0],
        [0.038, 0.006],
        [0.030, headH],
        [-0.038, headH * 0.92],
      ],
      [],
      makePlaneBasis3D([xCenter - hw * 0.5, yBackTop + postGap, zBackTop], [0, 0, 1], [0, 1, 0]),
      hw,
      seatMat,
      { cornerRadiusM: 0.018, cornerSegs: 2, flatShading },
    );
    hg.add(pad);
    return hg;
  };

  if (loadout.seatStyle === 'bench') {
    const bench = new THREE.Group();
    bench.name = 'seat_bench';
    const yBackTop = seatY + 0.04 + backH;
    const zBackTop = seatZ - 0.21;
    bench.add(
      filletedPlate('seat_bench_pedestal', [seatSpanW * VEHICLE_GAUGE.seatPedestalWidthFraction, pedestalH, pedestalD], [0, pedestalCenterY, seatZ], mats.trim, 0.12, flatShading),
      buildSeatCushionMesh('seat_bench_cushion', seatSpanW, 0, seatY, seatZ),
      buildSeatBackMesh('seat_bench_back', Math.max(0.3, seatSpanW - 0.02), 0, seatY + 0.04, seatZ - 0.17),
      buildHeadrestAssembly('seat_bench_l', 0.38, driverX, yBackTop, zBackTop),
      buildHeadrestAssembly('seat_bench_r', 0.38, -driverX, yBackTop, zBackTop),
      makeSocket('IK_Hips_Driver', [driverX, seatY + cushionH, seatZ]),
      makeSocket('IK_Hips_Passenger', [-driverX, seatY + cushionH, seatZ]),
    );
    chassisGroup.add(bench);
    registerPart('seat_bench', bench, 32, [0, seatY + 0.2, seatZ]);
  } else {
    const bucketW = Math.min(0.42, seatSpanW * 0.45);
    const sxAbs = Math.min(driverX, seatSpanW * 0.5 - bucketW * 0.5);
    const yBackTop = seatY + 0.04 + backH;
    const zBackTop = seatZ - 0.20;
    for (const s of [-1, 1] as const) {
      const sName = s > 0 ? 'seat_fl' : 'seat_fr';
      const sx = s * sxAbs;
      const bolsterW = 0.048;
      const sg = new THREE.Group();
      sg.name = sName;
      sg.add(
        filletedPlate(`${sName}_pedestal`, [bucketW * VEHICLE_GAUGE.seatPedestalWidthFraction, pedestalH, pedestalD], [sx, pedestalCenterY, seatZ], mats.trim, 0.12, flatShading),
        buildSeatCushionMesh(`${sName}_base`, bucketW - bolsterW * 0.8, sx, seatY, seatZ),
        filletedPlate(`${sName}_bolster_l`, [bolsterW, cushionH * 1.18, cushionD * 0.92], [sx + (bucketW - bolsterW) * 0.5, seatY + 0.016, seatZ], seatMat, 0.36, flatShading),
        filletedPlate(`${sName}_bolster_r`, [bolsterW, cushionH * 1.18, cushionD * 0.92], [sx - (bucketW - bolsterW) * 0.5, seatY + 0.016, seatZ], seatMat, 0.36, flatShading),
        buildSeatBackMesh(`${sName}_back`, bucketW - 0.03, sx, seatY + 0.04, seatZ - 0.16),
        buildHeadrestAssembly(sName, bucketW, sx, yBackTop, zBackTop),
        makeSocket(s > 0 ? 'IK_Hips_Driver' : 'IK_Hips_Passenger', [sx, seatY + cushionH, seatZ]),
      );
      chassisGroup.add(sg);
      registerPart(sName, sg, 18, [sx, seatY + 0.24, seatZ]);
    }
  }
  ikDots.push(
    { name: 'IK_Hips_Driver', position: [driverX, seatY + 0.11, seatZ], color: 0xe879f9 },
    { name: 'IK_Hips_Passenger', position: [-driverX, seatY + 0.11, seatZ], color: 0xe879f9 },
  );

  const rearSeatZ = zCabBack + 0.38;
  if (!isPickup && seatZ - rearSeatZ >= 0.52) {
    const rearBench = new THREE.Group();
    rearBench.name = 'seat_rear_bench';
    rearBench.add(
      filletedPlate('seat_rear_pedestal', [seatSpanW * 0.72, pedestalH, pedestalD], [0, pedestalCenterY, rearSeatZ], seatMat, 0.12, flatShading),
      buildSeatCushionMesh('seat_rear_cushion', seatSpanW, 0, seatY, rearSeatZ),
      buildSeatBackMesh('seat_rear_back', Math.max(0.3, seatSpanW - 0.02), 0, seatY + 0.04, rearSeatZ - 0.17),
      makeSocket('IK_Hips_Rear_L', [driverX, seatY + cushionH, rearSeatZ]),
      makeSocket('IK_Hips_Rear_R', [-driverX, seatY + cushionH, rearSeatZ]),
    );
    chassisGroup.add(rearBench);
    registerPart('seat_rear_bench', rearBench, 26, [0, seatY + 0.2, rearSeatZ]);
    ikDots.push(
      { name: 'IK_Hips_Rear_L', position: [driverX, seatY + cushionH, rearSeatZ], color: 0xe879f9 },
      { name: 'IK_Hips_Rear_R', position: [-driverX, seatY + cushionH, rearSeatZ], color: 0xe879f9 },
    );
  }
}
