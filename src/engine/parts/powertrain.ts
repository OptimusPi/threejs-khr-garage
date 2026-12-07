import * as THREE from 'three';
import {
  boxPart,
  createCadMaterial,
  finalizeGeometry,
  revolvePart,
  type Vec3,
} from '../cad';
import {
  buildCrownWheelMeta,
  type EcctrlPropellerMeta,
  type EcctrlWheelMeta,
} from '../vehicleSpecs';
import { buildWheelPuckGroup } from '../wheelMaker';
import { r3, type VehicleBuildContext } from './buildContext';

/** Builds underhood radiator + engine (breakaway fixed joints) and underbody exhaust pipe(s). */
export function buildEngineAndExhaust(ctx: VehicleBuildContext): void {
  const {
    spec, loadout, grid, mats, flatShading, chassisGroup, joints,
    floorT, wallT, fasciaDepth, grilleHalfW, registerPart, makeSocket,
  } = ctx;
  const { halfW, floorY, beltY, yNoseBelt, zFront, zCowl, zRear, xWellIn } = grid;

  // Underhood radiator + engine
  const bayFloorY = floorY + floorT + 0.02;
  const hoodClearY = Math.max(bayFloorY + 0.16, Math.min(beltY, yNoseBelt) - wallT * 2);
  const radZ = zFront - fasciaDepth - 0.065;
  const radH = Math.max(0.14, Math.min(0.36, hoodClearY - bayFloorY));
  const radW = Math.max(0.28, Math.min(xWellIn * 1.6, grilleHalfW * 1.85));
  const radY = bayFloorY + radH * 0.5;
  const radPos: Vec3 = [0, radY, radZ];
  chassisGroup.add(makeSocket('Socket_Radiator', radPos));
  const radGroup = new THREE.Group();
  radGroup.name = 'radiator';
  radGroup.position.set(radPos[0], radPos[1], radPos[2]);
  radGroup.add(
    boxPart('radiator_core', [radW, Math.max(0.04, radH - 0.028), 0.04], [0, -0.014, 0], mats.panel('gearbox'), flatShading),
    boxPart('radiator_tank_top', [radW * 1.02, 0.028, 0.052], [0, radH * 0.5 - 0.014, 0], mats.trim, flatShading),
    boxPart('radiator_shroud', [radW * 0.72, radH * 0.78, 0.025], [0, 0, -0.032], mats.trim, flatShading),
  );
  chassisGroup.add(radGroup);
  registerPart('radiator', radGroup, 14, radPos, true);
  joints.push({
    nodeName: 'radiator',
    connectedNodeName: 'Chassis',
    role: 'radiator',
    kind: 'fixed',
    axis: [0, 1, 0],
    limits: [0, 0],
    stiffness: 0,
    damping: 0,
    massKg: 14,
    breakawayImpulseNs: 1450,
  });

  const bayFrontZ = radZ - 0.08;
  const bayRearZ = zCowl + 0.06;
  const engLen = Math.max(0.22, Math.min(0.62, bayFrontZ - bayRearZ));
  const engZ = (bayFrontZ + bayRearZ) * 0.5;
  const engW = Math.max(0.22, Math.min(0.46, xWellIn * 1.12));
  const engH = Math.max(0.16, Math.min(0.36, hoodClearY - bayFloorY));
  const engY = bayFloorY + engH * 0.5;
  const engPos: Vec3 = [0, engY, engZ];
  const engMassKg = r3(Math.max(95, spec.engineHp * 0.48));
  chassisGroup.add(makeSocket('Socket_Engine', engPos));
  const engGroup = new THREE.Group();
  engGroup.name = 'engine';
  engGroup.position.set(engPos[0], engPos[1], engPos[2]);
  engGroup.add(
    boxPart('engine_block', [engW, engH * 0.68, engLen], [0, -engH * 0.14, 0], mats.panel('engine'), flatShading),
    boxPart('engine_plenum', [engW * 0.78, engH * 0.28, engLen * 0.86], [0, engH * 0.34, 0], mats.panel('gearbox'), flatShading),
    boxPart('engine_pulley', [engW * 0.38, engH * 0.38, 0.03], [0, -engH * 0.08, engLen * 0.5 + 0.015], mats.trim, flatShading),
  );
  chassisGroup.add(engGroup);
  registerPart('engine', engGroup, engMassKg, engPos, true);
  joints.push({
    nodeName: 'engine',
    connectedNodeName: 'Chassis',
    role: 'engine',
    kind: 'fixed',
    axis: [0, 1, 0],
    limits: [0, 0],
    stiffness: 0,
    damping: 0,
    massKg: engMassKg,
    breakawayImpulseNs: 2600,
  });

  // Underbody Exhaust Pipe(s)
  const exhaustMat = mats.panel('exhaust');
  const exhaustStartZ = zCowl;
  const exhaustEndZ = zRear - 0.05;
  const exhaustLen = Math.max(0.6, exhaustStartZ - exhaustEndZ);
  const exhaustMidZ = (exhaustStartZ + exhaustEndZ) * 0.5;
  const exhaustY = floorY - 0.03;
  for (const s of (loadout.dualExhaust ? [-1, 1] : [-1]) as (1 | -1)[]) {
    const eName = s > 0 ? 'exhaust_l' : 'exhaust_r';
    const exX = s * Math.min(halfW * 0.42, xWellIn - 0.08);
    const pipe = new THREE.Mesh(
      finalizeGeometry(new THREE.CylinderGeometry(0.026, 0.03, exhaustLen, 8), { flatShading, forceBoxUVs: true }),
      exhaustMat,
    );
    pipe.rotation.x = Math.PI / 2;
    pipe.name = eName;
    pipe.castShadow = true;
    pipe.receiveShadow = true;
    pipe.position.set(exX, exhaustY, exhaustMidZ);
    pipe.add(makeSocket(`Socket_Exhaust_${s > 0 ? 'L' : 'R'}`, [0, -exhaustLen * 0.5, 0]));
    chassisGroup.add(pipe);
    registerPart(eName, pipe, 6, [exX, exhaustY, exhaustMidZ]);
  }
}

/** Builds procedural wheels (`EcctrlWheelMeta`) and optional rear boost thrusters (`EcctrlPropellerMeta`). */
export function buildWheelsAndThrusters(
  ctx: VehicleBuildContext,
  centerOfMassY: number,
): { wheels: EcctrlWheelMeta[]; thrusters: EcctrlPropellerMeta[] } {
  const { spec, loadout, grid, mats, flatShading, root, chassisGroup, partsByName } = ctx;
  const { halfW, wheelR, wheelW, floorY, ySill, beltY, zRear, axlesZ, hubY, sag } = grid;

  const wheels: EcctrlWheelMeta[] = [];
  for (let a = 0; a < axlesZ.length; a++) {
    const az = axlesZ[a]!;
    const isFront = a === 0;
    const isDrive =
      loadout.drivetrain === 'awd' ||
      (loadout.drivetrain === 'fwd' && isFront) ||
      (loadout.drivetrain === 'rwd' && !isFront);
    const torqueWeight = loadout.drivetrain === 'awd' ? (isFront ? 0.72 : 1.28) : 1;

    for (const s of [1, -1] as const) {
      const tag = axlesZ.length === 2 ? `${isFront ? 'f' : 'r'}${s > 0 ? 'l' : 'r'}` : `a${a}_${s > 0 ? 'l' : 'r'}`;
      const wName = `wheel_${tag}`;
      const wx = s * (halfW - wheelW * 0.42);
      const wheelGroup = buildWheelPuckGroup(loadout.wheelPuck, s, wName, flatShading);
      wheelGroup.position.set(wx, hubY, az);
      root.add(wheelGroup);
      partsByName.set(wName, wheelGroup);

      wheels.push(buildCrownWheelMeta({
        name: wName,
        position: [wx, hubY, az],
        radius: wheelR,
        width: wheelW,
        sag,
        steer: isFront,
        drive: isDrive,
        brake: true,
        driveTorqueWeight: torqueWeight,
        tireGripFactor: 1.48,
      }));
    }
  }

  const thrusters: EcctrlPropellerMeta[] = [];
  if (spec.defaultThrusters || loadout.addThrusters) {
    const tMat =
      loadout.finish === 'cad-harlequin'
        ? mats.panel('thruster')
        : createCadMaterial('Mat_thruster', 0x272a30, flatShading, { roughness: 0.34, metalness: 0.68 });
    const dashMat = mats.panel('interior_dash');
    const boostY = THREE.MathUtils.clamp(
      centerOfMassY,
      Math.max(ySill + 0.05, floorY + 0.17),
      beltY - 0.06,
    );
    const propCoords: { name: string; pos: [number, number, number]; rot: [number, number, number]; invertTorque: boolean; thrust: number; idleSpin: number; boostMultiplier: number }[] = [
      { name: 'thruster_boost_l', pos: [halfW * 0.42, boostY, zRear - 0.13], rot: [Math.PI / 2, 0, 0], invertTorque: false, thrust: loadout.thrusterThrustN, idleSpin: 0, boostMultiplier: 1.5 },
      { name: 'thruster_boost_r', pos: [-halfW * 0.42, boostY, zRear - 0.13], rot: [Math.PI / 2, 0, 0], invertTorque: true, thrust: loadout.thrusterThrustN, idleSpin: 0, boostMultiplier: 1.5 },
    ];

    for (const tc of propCoords) {
      const tg = new THREE.Group();
      tg.name = tc.name;
      tg.position.set(tc.pos[0], tc.pos[1], tc.pos[2]);
      tg.rotation.set(tc.rot[0], tc.rot[1], tc.rot[2]);
      const duct = revolvePart(
        `${tc.name}_duct`,
        [
          [0.16, -0.17],
          [0.11, 0.17],
          [0.085, 0.17],
          [0.13, -0.17],
        ],
        10,
        tMat,
        flatShading,
      );
      tg.add(duct);
      tg.add(boxPart(`${tc.name}_blade`, [0.54, 0.02, 0.08], [0, 0.19, 0], dashMat, flatShading));
      chassisGroup.add(tg);
      partsByName.set(tc.name, tg);
      thrusters.push({
        name: tc.name,
        position: tc.pos.slice() as [number, number, number],
        rotation: tc.rot.map(r3) as [number, number, number],
        maxThrust: tc.thrust,
        torqueRatio: 0,
        invertThrust: false,
        invertTorque: tc.invertTorque,
        idleSpin: tc.idleSpin,
        boostMultiplier: tc.boostMultiplier,
      });
    }
  }

  return { wheels, thrusters };
}
