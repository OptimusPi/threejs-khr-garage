import * as THREE from 'three';
import type { CarConfigType } from '@pinkaphant/ecctrl/vehicle';
import {
  createCadMaterial,
  extrudeProfile,
  makePlaneBasis3D,
  type Vec3,
} from './cad';
import {
  ARCHETYPE_SPECS,
  type ArchetypeSpec,
  type ChassisColliderBox,
  type CustomShapePartSpec,
  type EcctrlPropellerMeta,
  type EcctrlWheelMeta,
  type KhrJointSpec,
  type MassSummary,
  type PartOffsetMap,
  type VehicleLoadout,
} from './vehicleSpecs';
import { STATION_GAUGE } from './vehicleBlueprint';
import { computeCompositeMass, disposeObjectTree, volumeCentroid } from './massInertia';
import { applyKolmogorovTuneToRig } from './kolmogorovTune';
import {
  archetypeSpecToTruckSpec,
  buildIndexedHull,
  type HullShapeSpec,
  type IndexedHull,
} from './indexedHull';
import type { TruckSpec } from './truckSpec';
import {
  createVehicleBuildContext,
  r3,
  U,
  type ArchSpan,
  type StationGrid,
} from './parts/buildContext';
import { buildFrontClipAndChassis } from './parts/frontClip';
import { buildCabAssembly } from './parts/cab';
import { buildDoorAssemblies } from './parts/doorAssembly';
import { buildRearBodyAssembly } from './parts/rearBody';
import { buildEngineAndExhaust, buildWheelsAndThrusters } from './parts/powertrain';
import { buildInteriorAssembly } from './parts/interior';

export interface BuiltVehicleRig {
  root: THREE.Group;
  chassisGroup: THREE.Group;
  partsByName: Map<string, THREE.Object3D>;
  joints: KhrJointSpec[];
  wheels: EcctrlWheelMeta[];
  thrusters: EcctrlPropellerMeta[];
  mass: MassSummary;
  engineHp: number;
  chassisBoxSize: [number, number, number];
  chassisBoxCenter: [number, number, number];
  chassisColliders: ChassisColliderBox[];
  ikDots: { name: string; position: [number, number, number]; color: number }[];
  carConfig?: Partial<CarConfigType>;
  dispose: () => void;
}

export interface BuildVehicleOptions {
  /** Override flat/smooth shading (`true` = faceted flat default, `false` = smooth creased). */
  flatShading?: boolean;
  /** Optional `HullShapeSpec` overrides. */
  shape?: Partial<HullShapeSpec>;
}

/** Upper semicircle over the hub, 6 concentric facets via `THREE.Path.absarc`. */
export function sampleConcentricArch(
  az: number,
  ySill: number,
  yCenter: number,
  rClear: number,
  zMinClamp: number,
  zMaxClamp: number,
  maxCeilY: number,
): ArchSpan {
  const yCap = Math.max(yCenter + rClear, maxCeilY);
  const path = new THREE.Path();
  const sillAngle = Math.asin(THREE.MathUtils.clamp((ySill - yCenter) / rClear, 0, 1));
  path.absarc(az, yCenter, rClear, Math.PI - sillAngle, sillAngle, true);
  const raw = path.getPoints(STATION_GAUGE.arcDivisions);

  const curvePts: { z: number; y: number }[] = [];
  let yTop = ySill + STATION_GAUGE.archCrownAboveSillU * U;
  const zLeftLeg = THREE.MathUtils.clamp(az - rClear - U, zMinClamp, zMaxClamp);
  const zRightLeg = THREE.MathUtils.clamp(az + rClear + U, zMinClamp, zMaxClamp);
  const legY = (zLeg: number): number => {
    const dz = Math.abs(zLeg - az);
    if (dz >= rClear - 1e-3) return ySill;
    return Math.max(ySill, Math.min(yCap, yCenter + Math.sqrt(Math.max(0, rClear * rClear - dz * dz))));
  };

  if (ySill < yCenter - 1e-4 && zLeftLeg < THREE.MathUtils.clamp(raw[0]!.x, zMinClamp, zMaxClamp) - 1e-5) {
    curvePts.push({ z: zLeftLeg, y: legY(zLeftLeg) });
  }

  for (let i = 0; i < raw.length; i++) {
    const z = THREE.MathUtils.clamp(raw[i]!.x, zMinClamp, zMaxClamp);
    const isEnd = (i === 0 || i === raw.length - 1) && ySill >= yCenter - 1e-4;
    const dz = z - az;
    const yCircle = yCenter + Math.sqrt(Math.max(0, rClear * rClear - dz * dz));
    const yRaw = Math.max(raw[i]!.y, yCircle);
    const y = isEnd
      ? Math.max(ySill, Math.abs(z - raw[i]!.x) > 1e-4 ? Math.min(yCircle, yCap) : ySill)
      : Math.min(yRaw, yCap);
    if (y > yTop) yTop = y;
    if (curvePts.length === 0 || z - curvePts[curvePts.length - 1]!.z > 1e-5) {
      curvePts.push({ z, y });
    } else {
      curvePts[curvePts.length - 1] = { z: curvePts[curvePts.length - 1]!.z, y: Math.max(curvePts[curvePts.length - 1]!.y, y) };
    }
  }

  if (ySill < yCenter - 1e-4 && zRightLeg > curvePts[curvePts.length - 1]!.z + 1e-5) {
    curvePts.push({ z: zRightLeg, y: legY(zRightLeg) });
  }

  const zLo = curvePts[0]?.z ?? Math.max(zMinClamp, az - rClear);
  const zHi = curvePts[curvePts.length - 1]?.z ?? Math.min(zMaxClamp, az + rClear);
  return { az, zLo, zHi, yTop, curvePts };
}

export function buildStationGrid(spec: ArchetypeSpec, loadout: VehicleLoadout): StationGrid {
  const L = spec.lengthM * loadout.wheelbaseScale;
  const W = spec.widthM * loadout.trackScale;
  const halfL = L * 0.5;
  const halfW = W * 0.5;
  const wheelR = loadout.wheelPuck.radius;
  const wheelW = loadout.wheelPuck.width;
  const liftY = loadout.rideHeightM;
  const hubY = -wheelR;
  const contactY = hubY - wheelR;
  const suspensionSetting = loadout.suspensionTravelM;
  const sag = Math.min(suspensionSetting * STATION_GAUGE.sagRatio, suspensionSetting * STATION_GAUGE.maxSagRatio);
  const clearance = Math.max(STATION_GAUGE.bellyBumpGapM + 0.08, spec.chassisBottomY);
  const floorY = contactY + clearance + liftY;
  const ySill = floorY + STATION_GAUGE.sillAboveFloorU * U;

  const rArch = (wheelR + STATION_GAUGE.archClearanceAboveTireU * U) / Math.cos(Math.PI / 12);
  const archCenterY = hubY;
  const minArchTopY = archCenterY + rArch;
  const minArchClearY = minArchTopY + STATION_GAUGE.archClearAboveCrownU * U;

  const minGreenhouseH = STATION_GAUGE.greenhouseMinHeightU * U;
  const specRoof = spec.roofY + contactY + liftY;
  const specBelt = Math.min(spec.beltlineY + contactY + liftY, specRoof - minGreenhouseH);
  const beltY = Math.max(floorY + STATION_GAUGE.beltAboveFloorU * U, minArchClearY, specBelt);
  const roofY = Math.max(beltY + minGreenhouseH, specRoof);

  const hoodLen = spec.hoodLenM * loadout.wheelbaseScale;
  const cabLen = spec.cabLenM * loadout.wheelbaseScale;
  const zFront = halfL;
  const zRear = -halfL;
  const zCowl = zFront - hoodLen;
  const zCabBack = zCowl - cabLen;

  const ghH = roofY - beltY;
  const [wsDegMin, wsDegMax] = STATION_GAUGE.windshieldDegRange;
  const [blDegMin, blDegMax] = STATION_GAUGE.backlightDegRange;
  const wsRad = THREE.MathUtils.degToRad(THREE.MathUtils.clamp(spec.windshieldDeg, wsDegMin, wsDegMax));
  const backlightDeg = THREE.MathUtils.clamp(spec.backlightDeg, blDegMin, blDegMax);
  const blRad = THREE.MathUtils.degToRad(backlightDeg);
  const wsRun = THREE.MathUtils.clamp(
    ghH / Math.tan(wsRad),
    STATION_GAUGE.windshieldRunMinU * U,
    cabLen * STATION_GAUGE.glassRunMaxCabFraction,
  );
  const blRun = backlightDeg === 90
    ? 0
    : THREE.MathUtils.clamp(
        ghH / Math.tan(blRad),
        STATION_GAUGE.backlightRunMinU * U,
        cabLen * 0.42,
      );
  const zRoofFront = zCowl - wsRun;
  const zRoofRear = Math.min(zRoofFront - STATION_GAUGE.roofMinLengthU * U, zCabBack + blRun);

  const [hoodSlopeMin, hoodSlopeMax] = STATION_GAUGE.hoodSlopeDegRange;
  const slopeDrop = hoodLen * Math.tan(THREE.MathUtils.degToRad(THREE.MathUtils.clamp(spec.hoodSlopeDeg, hoodSlopeMin, hoodSlopeMax)));
  const yNoseBelt = Math.max(floorY + STATION_GAUGE.noseBeltAboveFloorU * U, minArchClearY, beltY - slopeDrop);

  const xOut = halfW;
  const rockerTuckM = THREE.MathUtils.clamp(spec.rockerTuckM, STATION_GAUGE.rockerTuckRangeM[0], Math.min(STATION_GAUGE.rockerTuckRangeM[1], halfW * 0.14));
  const xSill = xOut - rockerTuckM;
  const noseTaper = THREE.MathUtils.clamp(spec.noseTaperRatio, STATION_GAUGE.taperRatioRange[0], STATION_GAUGE.taperRatioRange[1]);
  const tailTaper = THREE.MathUtils.clamp(spec.tailTaperRatio, STATION_GAUGE.taperRatioRange[0], STATION_GAUGE.taperRatioRange[1]);
  const xNoseOut = Math.max(0.32, xOut * (1 - noseTaper));
  const xTailOut = Math.max(0.32, xOut * (1 - tailTaper));
  const xSeam = Math.max(STATION_GAUGE.seamMinHalfWidthU * U, xOut - STATION_GAUGE.seamInsetFromHalfU * U);
  const xSeamFront = Math.max(0.24, Math.min(xSeam, xNoseOut - STATION_GAUGE.archEndGapU * U));
  const xSeamRear = Math.max(0.24, Math.min(xSeam, xTailOut - STATION_GAUGE.archEndGapU * U));
  const thRad = THREE.MathUtils.degToRad(THREE.MathUtils.clamp(spec.tumblehomeDeg, STATION_GAUGE.tumblehomeDegRange[0], STATION_GAUGE.tumblehomeDegRange[1]));
  const xRoofOut = Math.max(STATION_GAUGE.roofMinHalfWidthU * U, xOut - ghH * Math.tan(thRad));
  const xRoofIn = Math.max(STATION_GAUGE.roofInnerMinHalfWidthU * U, xRoofOut - STATION_GAUGE.roofGutterInsetU * U);
  const tireInboardLimit = Math.max(0.14, halfW - wheelW * 0.92 - 0.012);
  const xWellIn = Math.min(
    tireInboardLimit,
    Math.max(
      STATION_GAUGE.wellInnerMinHalfWidthU * U,
      Math.min(xSeam - STATION_GAUGE.wellSeamGapU * U, halfW - wheelW - STATION_GAUGE.wellTireClearanceU * U),
    ),
  );

  const rearSpanZ = Math.max(0.16, zCabBack - zRear);
  const trunkSlopeRad = THREE.MathUtils.degToRad(THREE.MathUtils.clamp(spec.trunkSlopeDeg, STATION_GAUGE.trunkSlopeDegRange[0], STATION_GAUGE.trunkSlopeDegRange[1]));
  const yRearBelt = Math.max(
    floorY + STATION_GAUGE.rearBeltAboveFloorU * U,
    minArchClearY,
    beltY - rearSpanZ * Math.tan(trunkSlopeRad),
  );
  const tailRakeRad = THREE.MathUtils.degToRad(THREE.MathUtils.clamp(spec.tailRakeDeg, STATION_GAUGE.tailRakeDegRange[0], STATION_GAUGE.tailRakeDegRange[1]));
  const tailRakeRun = THREE.MathUtils.clamp((yRearBelt - ySill) * Math.tan(tailRakeRad), 0, Math.max(0, rearSpanZ - 0.12));
  const zRearTop = zRear + tailRakeRun;
  const wallT = U;

  const yBeltAtFrontClip = (z: number): number => {
    const t = THREE.MathUtils.clamp((z - zCowl) / Math.max(0.08, zFront - zCowl), 0, 1);
    return beltY + (yNoseBelt - beltY) * t;
  };
  const yBeltAtRearClip = (z: number): number => {
    const t = THREE.MathUtils.clamp((zCabBack - z) / Math.max(0.08, zCabBack - zRearTop), 0, 1);
    return beltY + (yRearBelt - beltY) * t;
  };

  const axlesZ = spec.axleZList.map((z) => z * loadout.wheelbaseScale);
  const frontAz = axlesZ[0] ?? halfL * 0.65;
  const frontArch = sampleConcentricArch(
    frontAz, ySill, archCenterY, rArch,
    zCowl + STATION_GAUGE.archEndGapU * U, zFront - STATION_GAUGE.archEndGapU * U,
    Math.min(beltY, yNoseBelt) - 2 * U,
  );
  const rearArches: ArchSpan[] = axlesZ.slice(1).map((az, idx, arr) => {
    const prevAz = idx > 0 ? arr[idx - 1]! : frontAz;
    const nextAz = idx + 1 < arr.length ? arr[idx + 1]! : zRear;
    const zMinC = idx + 1 < arr.length ? (az + nextAz) * 0.5 + U : zRear + STATION_GAUGE.archEndGapU * U;
    const zMaxC = idx > 0 ? (az + prevAz) * 0.5 - U : zCabBack - STATION_GAUGE.archEndGapU * U;
    return sampleConcentricArch(az, ySill, archCenterY, rArch, zMinC, zMaxC, Math.min(beltY, yRearBelt) - 2 * U);
  });

  const xBeltAt = (z: number): number => {
    if (z >= zCowl) {
      const t = THREE.MathUtils.clamp((z - zCowl) / Math.max(0.08, zFront - zCowl), 0, 1);
      return xOut + (xNoseOut - xOut) * t;
    }
    if (z <= zCabBack) {
      const t = THREE.MathUtils.clamp((zCabBack - z) / Math.max(0.08, zCabBack - zRear), 0, 1);
      return xOut + (xTailOut - xOut) * t;
    }
    return xOut;
  };
  const xSeamAt = (z: number): number => {
    if (z >= zCowl) {
      const t = THREE.MathUtils.clamp((z - zCowl) / Math.max(0.08, zFront - zCowl), 0, 1);
      return xSeam + (xSeamFront - xSeam) * t;
    }
    if (z <= zCabBack) {
      const t = THREE.MathUtils.clamp((zCabBack - z) / Math.max(0.08, zCabBack - zRear), 0, 1);
      return xSeam + (xSeamRear - xSeam) * t;
    }
    return xSeam;
  };
  const xOutAt = (z: number, y: number): number => {
    const xb = xBeltAt(z);
    if (y <= beltY) {
      const localBelt = z >= zCowl ? yBeltAtFrontClip(z) : z <= zCabBack ? yBeltAtRearClip(z) : beltY;
      const t = THREE.MathUtils.clamp((y - ySill) / Math.max(0.1, localBelt - ySill), 0, 1);
      return xb - rockerTuckM * (1 - t);
    }
    const t = THREE.MathUtils.clamp((y - beltY) / Math.max(0.1, roofY - beltY), 0, 1);
    return xb + (xRoofOut - xOut) * t;
  };
  const xOutAtY = (y: number): number => xOutAt(0, y);

  return {
    L, W, halfL, halfW, wheelR, wheelW, liftY, floorY, ySill, beltY, yNoseBelt, roofY,
    zFront, zCowl, zRoofFront, zRoofRear, zCabBack, zRear,
    xOut, xSill, xNoseOut, xTailOut, xSeam, xSeamFront, xSeamRear, xRoofOut, xRoofIn, xWellIn,
    rockerTuckM, yRearBelt, zRearTop, wallT, axlesZ, hubY, contactY, sag,
    frontArch, rearArches, yBeltAtFrontClip, yBeltAtRearClip, xBeltAt, xSeamAt, xOutAt, xOutAtY,
  };
}

export function buildCustomShapeMesh(
  cs: CustomShapePartSpec,
  meshName: string,
  flatShading = true,
): { mesh: THREE.Mesh; material: THREE.Material } {
  const basis =
    cs.plane === 'side-zy'
      ? makePlaneBasis3D([0, 0, 0], [0, 0, 1], [0, 1, 0])
      : cs.plane === 'front-xy'
        ? makePlaneBasis3D([0, 0, 0], [1, 0, 0], [0, 1, 0])
        : makePlaneBasis3D([0, 0, 0], [1, 0, 0], [0, 0, -1]);

  const material = createCadMaterial(`${meshName}_Mat`, new THREE.Color(cs.colorHex || '#38bdf8').getHex(), flatShading, {
    roughness: cs.role === 'mirror' ? 0.06 : cs.role === 'glass' ? 0.1 : 0.42,
    metalness: cs.role === 'mirror' ? 0.92 : 0.2,
    transparent: cs.role === 'glass',
    opacity: cs.role === 'glass' ? 0.38 : 1,
    noGrime: cs.role === 'glass' || cs.role === 'mirror',
  });

  const bend =
    cs.bendAngleDeg !== undefined && Math.abs(cs.bendAngleDeg) > 0.25
      ? {
          angleDeg: cs.bendAngleDeg,
          offsetM: cs.bendOffsetM ?? 0,
          radiusM: cs.bendRadiusM,
          axis: cs.bendAxis ?? 'u',
        }
      : undefined;

  const mesh = extrudeProfile(
    meshName,
    cs.outer,
    cs.holes,
    basis,
    cs.thicknessM,
    material,
    {
      bevel: cs.bevelM,
      offsetMode: 'centered',
      bend,
      cornerRadiusM: cs.cornerRadiusM ?? 0,
      cornerSegs: 4,
      flatShading,
    },
  );
  mesh.userData = { semanticRole: cs.role, customShapeId: cs.id };
  return { mesh, material };
}

function attachCustomShapeParts(
  rig: BuiltVehicleRig,
  customShapes: CustomShapePartSpec[] | undefined,
  offsets: PartOffsetMap,
  flatShading: boolean,
): void {
  if (!customShapes || customShapes.length === 0) return;
  for (const cs of customShapes) {
    if (!cs.outer || cs.outer.length < 3) continue;
    const baseName = cs.name.trim().replace(/[^a-zA-Z0-9_-]+/g, '_') || `shape_${cs.id}`;
    const signs: (1 | -1)[] = cs.mirrorX && Math.abs(cs.position[0]) > 1e-3 ? [1, -1] : [1];
    for (const s of signs) {
      const pName = signs.length === 2 ? `${baseName}_${s > 0 ? 'l' : 'r'}` : baseName;
      const group = new THREE.Group();
      group.name = pName;
      const off = offsets[pName] ?? [0, 0, 0];
      group.position.set(s * Math.abs(cs.position[0]) + off[0], cs.position[1] + off[1], cs.position[2] + off[2]);
      if (s < 0) group.scale.x = -1;
      const { mesh } = buildCustomShapeMesh(cs, `${pName}_mesh`, flatShading);
      group.add(mesh);
      rig.chassisGroup.add(group);
      rig.partsByName.set(pName, group);
      if (cs.role !== 'static_part' && cs.role !== 'chassis') {
        rig.joints.push({
          nodeName: pName,
          connectedNodeName: 'Chassis',
          role: cs.role,
          kind: cs.role === 'moonroof' ? 'prismatic' : cs.role.startsWith('door_') || cs.role === 'hood' || cs.role === 'tailgate' || cs.role === 'trunk' ? 'revolute' : 'fixed',
          axis: cs.role === 'moonroof' ? [0, 0, -1] : cs.role.startsWith('door_') ? [0, 1, 0] : [1, 0, 0],
          limits: cs.role === 'moonroof' ? [0, 0.35] : cs.role.startsWith('door_') ? (s > 0 ? [-1.1, 0] : [0, 1.1]) : [-1.0, 0],
          stiffness: 60,
          damping: 12,
          massKg: 6,
          breakawayImpulseNs: 1800,
        });
      }
    }
  }
}

export function resolveArchetypeSpec(loadout: VehicleLoadout): ArchetypeSpec {
  const base = ARCHETYPE_SPECS[loadout.archetype] ?? ARCHETYPE_SPECS.pickup;
  const ov = loadout.shape;
  if (!ov) return base;
  const merged: ArchetypeSpec = { ...base };
  const keys = [
    'lengthM', 'widthM', 'chassisBottomY', 'beltlineY', 'roofY',
    'hoodLenM', 'cabLenM', 'rearLenM',
    'hoodSlopeDeg', 'windshieldDeg', 'backlightDeg', 'tumblehomeDeg', 'approachDeg', 'departureDeg',
    'noseTaperRatio', 'tailTaperRatio', 'rockerTuckM', 'trunkSlopeDeg', 'tailRakeDeg',
    'baseMassKg', 'engineHp',
  ] as const;
  for (const k of keys) {
    const v = ov[k];
    if (typeof v === 'number' && Number.isFinite(v)) {
      merged[k] = v;
    }
  }
  const hasSegOverride = ov.hoodLenM !== undefined || ov.cabLenM !== undefined || ov.rearLenM !== undefined;
  const sumSeg = merged.hoodLenM + merged.cabLenM + merged.rearLenM;
  if (hasSegOverride && ov.lengthM === undefined) {
    merged.lengthM = sumSeg;
  } else if (sumSeg > 0.2 && Math.abs(sumSeg - merged.lengthM) > 1e-3) {
    const scale = merged.lengthM / sumSeg;
    merged.hoodLenM *= scale;
    merged.cabLenM *= scale;
    merged.rearLenM *= scale;
  }
  if (Math.abs(merged.lengthM - base.lengthM) > 1e-3) {
    const zScale = merged.lengthM / base.lengthM;
    merged.axleZList = base.axleZList.map((z) => z * zScale);
  }
  return merged;
}

export function buildProceduralVehicle(
  loadout: VehicleLoadout,
  offsets: PartOffsetMap = {},
  options: BuildVehicleOptions = {},
): BuiltVehicleRig {
  const spec = resolveArchetypeSpec(loadout);
  // Flat shading is default; user can flip to smooth via header toggle (`loadout.flatShading === false`).
  const flatShading = options.flatShading ?? loadout.flatShading ?? true;
  const grid = buildStationGrid(spec, loadout);

  const baseHullSpec = archetypeSpecToTruckSpec(spec, loadout);
  const hullSpec: TruckSpec = {
    ...baseHullSpec,
    frontAxleZ: grid.axlesZ[0]!,
    rearAxleZ: grid.axlesZ[grid.axlesZ.length - 1]!,
    panelThicknessM: grid.wallT,
  };
  const hullShapeMerged: Partial<HullShapeSpec> | undefined =
    loadout.hullShape || options.shape ? { ...loadout.hullShape, ...options.shape } : undefined;
  const indexedHull: IndexedHull = buildIndexedHull(hullSpec, {
    lod: loadout.hullLod ?? 1,
    wheelRadius: grid.wheelR,
    wheelWidth: grid.wheelW,
    hubY: grid.hubY,
    contactY: grid.contactY,
    floorY: grid.floorY,
    ySill: grid.ySill,
    beltY: grid.beltY,
    roofY: grid.roofY,
    yNoseBelt: grid.yNoseBelt,
    yRearBelt: grid.yRearBelt,
    zRearTop: grid.zRearTop,
    zRoofFront: grid.zRoofFront,
    zRoofRear: grid.zRoofRear,
    xRoofOut: grid.xRoofOut,
    xWellIn: grid.xWellIn,
    moonroof: loadout.moonroof,
    shape: hullShapeMerged,
  });

  const ctx = createVehicleBuildContext({
    spec,
    hullSpec,
    loadout,
    offsets,
    grid,
    hull: indexedHull,
    flatShading,
  });

  // Compose all vehicle subsystems cleanly from shared CAD primitives & surface queries
  buildFrontClipAndChassis(ctx);
  buildEngineAndExhaust(ctx);
  buildCabAssembly(ctx);
  buildDoorAssemblies(ctx);
  buildRearBodyAssembly(ctx);
  buildInteriorAssembly(ctx);

  // Compute composite mass/CoM, then attach wheels & optional thrusters
  ctx.root.updateMatrixWorld(true);
  const mass = computeCompositeMass(ctx.massBuckets.map(({ item, node }) => {
    const center = volumeCentroid(node, ctx.root);
    return center ? { ...item, center } : item;
  }));
  const { wheels, thrusters } = buildWheelsAndThrusters(ctx, mass.centerOfMass[1]);

  // Compound KHR / Rapier chassis colliders
  const { W, L, wheelR, floorY, beltY, yNoseBelt, roofY, zFront, zCowl, zRoofFront, zRoofRear, zCabBack, zRear, xOut, xSeam, xRoofOut, xWellIn, axlesZ } = grid;
  const colBotY = floorY;
  const fullBodyColW = r3(W * 0.96 + ctx.flareExtraW);
  const coreFrontZ = Math.min(zFront - 0.12, axlesZ[0]! + wheelR * 0.55);
  const coreRearZ = Math.max(zRear + 0.12, axlesZ[axlesZ.length - 1]! - wheelR * 0.55);
  const coreH = Math.max(0.18, beltY - colBotY);
  const frontClipSpanZ = Math.max(0.24, zFront - zCowl);
  const chassisColliders: ChassisColliderBox[] = [
    {
      name: 'Chassis_Col_Underbody',
      size: [r3(xWellIn * 2), r3(coreH * 0.65), r3(Math.max(0.5, coreFrontZ - coreRearZ))],
      center: [0, r3(colBotY + coreH * 0.325), r3((coreFrontZ + coreRearZ) * 0.5)],
    },
    {
      name: 'Chassis_Col_FrontClip',
      size: [fullBodyColW, r3(Math.max(0.18, yNoseBelt - (colBotY + 0.08))), r3(frontClipSpanZ)],
      center: [0, r3((colBotY + 0.08 + yNoseBelt) * 0.5), r3(zFront - frontClipSpanZ * 0.5)],
    },
    {
      name: 'Chassis_Col_Cab',
      size: [r3(xRoofOut * 1.96), r3(Math.max(0.28, roofY - beltY)), r3(Math.max(0.32, zCowl - zCabBack - 0.08))],
      center: [0, r3((beltY + roofY) * 0.5), r3((zRoofFront + zRoofRear) * 0.5)],
    },
  ];

  const bedFloorY = floorY + ctx.floorT;
  if (ctx.isPickup) {
    const railOuterX = xOut + ctx.flarePerSideM;
    const railW = Math.max(0.1, railOuterX - xSeam + 0.04);
    const railH = Math.max(0.16, beltY - bedFloorY);
    const bedSpan = Math.max(0.3, zCabBack - zRear);
    const bedCenterZ = r3(zRear + bedSpan * 0.5);
    chassisColliders.push(
      {
        name: 'Chassis_Col_BedFloor',
        size: [fullBodyColW, r3(ctx.floorT), r3(bedSpan)],
        center: [0, r3(floorY + ctx.floorT * 0.5), bedCenterZ],
      },
      {
        name: 'Chassis_Col_BedRailL',
        size: [r3(railW), r3(railH), r3(bedSpan)],
        center: [r3(railOuterX - railW * 0.5), r3(bedFloorY + railH * 0.5), bedCenterZ],
      },
      {
        name: 'Chassis_Col_BedRailR',
        size: [r3(railW), r3(railH), r3(bedSpan)],
        center: [r3(-(railOuterX - railW * 0.5)), r3(bedFloorY + railH * 0.5), bedCenterZ],
      },
    );
  } else {
    const trunkTopY = beltY - ctx.wallT;
    const trunkBotY = Math.min(bedFloorY, trunkTopY - 0.16);
    const trunkH = Math.max(0.16, trunkTopY - trunkBotY);
    const trunkSpan = Math.max(0.3, zCabBack - zRear);
    const trunkCenterZ = r3(zRear + trunkSpan * 0.5);
    chassisColliders.push({
      name: 'Chassis_Col_Trunk',
      size: [fullBodyColW, r3(trunkH), r3(trunkSpan)],
      center: [0, r3(trunkBotY + trunkH * 0.5), trunkCenterZ],
    });
  }

  const tuned = applyKolmogorovTuneToRig(loadout.tune, spec.engineHp, wheels);

  const built: BuiltVehicleRig = {
    root: ctx.root,
    chassisGroup: ctx.chassisGroup,
    partsByName: ctx.partsByName,
    joints: ctx.joints,
    wheels,
    thrusters,
    mass,
    engineHp: tuned.engineHp,
    chassisBoxSize: [fullBodyColW, r3(roofY - colBotY), r3(L + ctx.bumperDepthM * 2)],
    chassisBoxCenter: [0, r3((roofY + colBotY) * 0.5), 0],
    chassisColliders,
    ikDots: ctx.ikDots,
    carConfig: tuned.carConfig,
    dispose: () => disposeObjectTree(ctx.root),
  };

  attachCustomShapeParts(built, loadout.customShapes, offsets, flatShading);
  return built;
}
