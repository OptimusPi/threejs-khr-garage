import * as THREE from 'three';
import type { CarConfigType } from '@pinkaphant/ecctrl/vehicle';
import {
  ARCHETYPE_SPECS,
  isPickupArchetype,
  HARLEQUIN_PALETTE,
  VEHICLE_GAUGE,
  buildCrownWheelMeta,
  resolvePanelColor,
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
import { computeCompositeMass, disposeObjectTree, volumeCentroid, type PartMassItem } from './massInertia';
import {
  buildLoftedCenterSolid,
  computeUnitFaceNormal,
  buildQuadShellMesh,
  mirrorFacesX,
  type ShellFace,
  type Vec3,
} from './cadLoft';
import {
  buildExtrudedShapeMesh,
  createShapeFromContours2D,
  extrudeCoplanarPolygon3D,
  filletPolygon2D,
  makePlaneBasis3D,
  type Vec2,
} from './shapeCad';
import { applyKolmogorovTuneToRig } from './kolmogorovTune';
import { buildWheelPuckGroup } from './wheelMaker';
import {
  HULL_GLASS_IDS,
  archetypeSpecToTruckSpec,
  buildIndexedHull,
  buildPanelSolid,
  computeHullPanelBounds,
  panelSolidToGeometry,
  type HullPanelId,
  type HullShapeSpec,
  type IndexedHull,
} from './indexedHull';
import { DOOR_SHUT_LINE_M, type TruckSpec } from './truckSpec';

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

const r3 = (n: number) => Math.round(n * 1000) / 1000;

/** Station-grid unit, tied to the shared body-panel manufacturing gauge. */
const U = VEHICLE_GAUGE.bodyPanelThicknessM;

function makeMat(
  name: string,
  color: number,
  flatShading: boolean,
  opts?: { roughness?: number; metalness?: number; transparent?: boolean; opacity?: number; emissive?: number; clearcoat?: number; clearcoatRoughness?: number }
): THREE.MeshPhysicalMaterial {
  return new THREE.MeshPhysicalMaterial({
    name,
    color,
    roughness: opts?.roughness ?? 0.52,
    metalness: opts?.metalness ?? 0.14,
    transparent: opts?.transparent ?? false,
    opacity: opts?.opacity ?? 1,
    emissive: opts?.emissive ? new THREE.Color(opts.emissive) : new THREE.Color(0x000000),
    emissiveIntensity: opts?.emissive ? 0.65 : 0,
    clearcoat: opts?.clearcoat ?? 0,
    clearcoatRoughness: opts?.clearcoatRoughness ?? 0.25,
    flatShading,
    side: opts?.transparent ? THREE.DoubleSide : THREE.FrontSide,
  });
}

function boxMesh(
  name: string,
  size: [number, number, number],
  pos: [number, number, number],
  mat: THREE.Material,
): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.BoxGeometry(size[0], size[1], size[2]), mat);
  m.name = name;
  m.position.set(pos[0], pos[1], pos[2]);
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

function makeEmpty(name: string, pos: readonly [number, number, number]): THREE.Object3D {
  const o = new THREE.Object3D();
  o.name = name;
  o.position.set(pos[0], pos[1], pos[2]);
  return o;
}

/** Extrudes a centered, filleted 2D rectangle on the XY plane along +Z (depth centered at `pos`). */
function buildFilletedPlateMesh(
  name: string,
  size: [number, number, number],
  pos: [number, number, number],
  mat: THREE.Material,
  filletFrac = 0.18,
): THREE.Mesh {
  const [w, h, d] = size;
  const hw = w * 0.5, hh = h * 0.5;
  const r = Math.min(hw, hh) * THREE.MathUtils.clamp(filletFrac, 0.02, 0.45);
  const pts = filletPolygon2D(
    [
      [-hw, -hh],
      [hw, -hh],
      [hw, hh],
      [-hw, hh],
    ],
    r,
    2,
  );
  const shape = createShapeFromContours2D(pts, []);
  const m = buildExtrudedShapeMesh(
    name,
    shape,
    makePlaneBasis3D([pos[0], pos[1], pos[2]], [1, 0, 0], [0, 1, 0]),
    d,
    mat,
    { offsetMode: 'centered' },
  );
  return m;
}

function flatGeo(raw: THREE.BufferGeometry): THREE.BufferGeometry {
  const g = raw.index ? raw.toNonIndexed() : raw;
  if (raw.index) raw.dispose();
  g.computeVertexNormals();
  return g;
}

/**
 * Shared 3D Station-Grid & Concentric `THREE.Path.absarc` Wheel Arch Span (`+X` Left, `+Y` Up, `+Z` Forward).
 */
interface ArchSpan {
  az: number;
  zLo: number;
  zHi: number;
  yTop: number;
  /** Sampled concentric 6-facet arch vertices sorted ascending in `z`. */
  curvePts: { z: number; y: number }[];
}

interface StationGrid {
  L: number;
  W: number;
  halfL: number;
  halfW: number;
  wheelR: number;
  wheelW: number;
  liftY: number;
  floorY: number;
  ySill: number;
  beltY: number;
  yNoseBelt: number;
  roofY: number;
  zFront: number;
  zCowl: number;
  zRoofFront: number;
  zRoofRear: number;
  zCabBack: number;
  zRear: number;
  xOut: number;
  xSill: number;
  xNoseOut: number;
  xTailOut: number;
  xSeam: number;
  xSeamFront: number;
  xSeamRear: number;
  xRoofOut: number;
  xRoofIn: number;
  xWellIn: number;
  rockerTuckM: number;
  yRearBelt: number;
  zRearTop: number;
  wallT: number;
  axlesZ: number[];
  /** Hub height. y = 0 is the tire crown, so this is `-radius`. */
  hubY: number;
  /** Tire contact. One radius below the hub. */
  contactY: number;
  /** Static spring compression. Full bump stays inside the belly clearance. */
  sag: number;
  frontArch: ArchSpan;
  rearArches: ArchSpan[];
  yBeltAtFrontClip: (z: number) => number;
  yBeltAtRearClip: (z: number) => number;
  xBeltAt: (z: number) => number;
  xSeamAt: (z: number) => number;
  xOutAt: (z: number, y: number) => number;
  xOutAtY: (y: number) => number;
}

/**
 * Upper semicircle over the hub, 6 concentric facets. In three.js `Path.absarc`,
 * clockwise from west to east passes through the crown. The other direction
 * is the tire contact, and clamping that up to the sill flattens the fender.
 */
export function sampleConcentricArch(
  az: number,
  ySill: number,
  yCenter: number,
  rClear: number,
  zMinClamp: number,
  zMaxClamp: number,
  maxCeilY: number
): ArchSpan {
  const yCap = Math.max(yCenter + rClear, maxCeilY);
  const path = new THREE.Path();
  // Start and end where the circle crosses max(ySill, yCenter); when ySill < yCenter (big tires / low sill),
  // drop vertical clearance legs at az ± rClear so the opening never pinches inward at axle height yCenter.
  const sillAngle = Math.asin(THREE.MathUtils.clamp((ySill - yCenter) / rClear, 0, 1));
  path.absarc(az, yCenter, rClear, Math.PI - sillAngle, sillAngle, true);
  // EllipseCurve doubles Path divisions: 3 produces 7 points / 6 facets.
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

  if (ySill < yCenter - 1e-4 && zLeftLeg < THREE.MathUtils.clamp(raw[0].x, zMinClamp, zMaxClamp) - 1e-5) {
    curvePts.push({ z: zLeftLeg, y: legY(zLeftLeg) });
  }

  for (let i = 0; i < raw.length; i++) {
    const z = THREE.MathUtils.clamp(raw[i].x, zMinClamp, zMaxClamp);
    const isEnd = (i === 0 || i === raw.length - 1) && ySill >= yCenter - 1e-4;
    const dz = z - az;
    const yCircle = yCenter + Math.sqrt(Math.max(0, rClear * rClear - dz * dz));
    const yRaw = Math.max(raw[i].y, yCircle);
    const y = isEnd
      ? Math.max(ySill, Math.abs(z - raw[i].x) > 1e-4 ? Math.min(yCircle, yCap) : ySill)
      : Math.min(yRaw, yCap);
    if (y > yTop) yTop = y;
    if (curvePts.length === 0 || z - curvePts[curvePts.length - 1].z > 1e-5) {
      curvePts.push({ z, y });
    } else {
      curvePts[curvePts.length - 1] = { z: curvePts[curvePts.length - 1].z, y: Math.max(curvePts[curvePts.length - 1].y, y) };
    }
  }

  if (ySill < yCenter - 1e-4 && zRightLeg > curvePts[curvePts.length - 1].z + 1e-5) {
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
  // y = 0 is the tire crown. Hub is one radius down, contact one radius below that.
  // Spec heights are meters above the contact patch.
  const hubY = -wheelR;
  const contactY = hubY - wheelR;
  // Ride / suspension: static sag and static ground clearance down to 0.14 m for low coupes/hypercars.
  const suspensionSetting = loadout.suspensionTravelM;
  const sag = Math.min(suspensionSetting * STATION_GAUGE.sagRatio, suspensionSetting * STATION_GAUGE.maxSagRatio);
  const clearance = Math.max(STATION_GAUGE.bellyBumpGapM + 0.08, spec.chassisBottomY);
  const floorY = contactY + clearance + liftY;
  const ySill = floorY + STATION_GAUGE.sillAboveFloorU * U;

  // Wheel-arch vertical envelope: circumscribe the 12-gon (`1 / cos(15°)`) so chord midpoints
  // clear the circular ShapeCastWheel tire envelope across every facet, even on 0.60 m monster tires.
  const rArch = (wheelR + STATION_GAUGE.archClearanceAboveTireU * U) / Math.cos(Math.PI / 12);
  const archCenterY = hubY;
  const minArchTopY = archCenterY + rArch;
  const minArchClearY = minArchTopY + STATION_GAUGE.archClearAboveCrownU * U;

  // Belt + roof: respect low 1.10 m coupe/hypercar roof heights while keeping greenhouse glass usable.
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

  // Greenhouse glass runs (windshield + backlight), clamped to sane ranges.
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
        cabLen * STATION_GAUGE.glassRunMaxCabFraction,
      );
  const zRoofFront = zCowl - wsRun;
  const zRoofRear = Math.min(zRoofFront - STATION_GAUGE.roofMinLengthU * U, zCabBack + blRun);

  // Front clip: hood slope lowers the nose belt below the main beltline.
  const [hoodSlopeMin, hoodSlopeMax] = STATION_GAUGE.hoodSlopeDegRange;
  const slopeDrop = hoodLen * Math.tan(THREE.MathUtils.degToRad(THREE.MathUtils.clamp(spec.hoodSlopeDeg, hoodSlopeMin, hoodSlopeMax)));
  const yNoseBelt = Math.max(floorY + STATION_GAUGE.noseBeltAboveFloorU * U, minArchClearY, beltY - slopeDrop);

  // Cross-section (X) insets & continuous plan/section fields:
  // xOut(z, y) = xBelt(z) - rockerTuck(y) is piecewise-affine in (z, y) across rear, cab, and front zones.
  const xOut = halfW;
  const xSeam = Math.max(
    STATION_GAUGE.seamMinHalfWidthU * U,
    xOut - VEHICLE_GAUGE.cabFrameWidthM,
  );
  const [tumbleMin, tumbleMax] = STATION_GAUGE.tumblehomeDegRange;
  const tumbleIn = ghH * Math.tan(THREE.MathUtils.degToRad(THREE.MathUtils.clamp(spec.tumblehomeDeg, tumbleMin, tumbleMax)));
  const xRoofOut = Math.max(STATION_GAUGE.roofMinHalfWidthU * U, xOut - tumbleIn);
  const xRoofIn = Math.max(STATION_GAUGE.roofInnerMinHalfWidthU * U, xRoofOut - STATION_GAUGE.roofGutterInsetU * U);
  const xWellIn = Math.max(
    STATION_GAUGE.wellInnerMinHalfWidthU * U,
    Math.min(xSeam - STATION_GAUGE.wellSeamGapU * U, halfW - wheelW - STATION_GAUGE.wellTireClearanceU * U),
  );
  const [tuckMin, tuckMax] = STATION_GAUGE.rockerTuckRangeM;
  const rawTuck = THREE.MathUtils.clamp(spec.rockerTuckM ?? 0, tuckMin, tuckMax);
  const xSill = Math.max(xWellIn + 2 * U, xOut - rawTuck);
  const rockerTuckM = Math.max(0, xOut - xSill);

  const [taperMin, taperMax] = STATION_GAUGE.taperRatioRange;
  const noseTaper = THREE.MathUtils.clamp(spec.noseTaperRatio ?? 0, taperMin, taperMax);
  const tailTaper = THREE.MathUtils.clamp(spec.tailTaperRatio ?? 0, taperMin, taperMax);
  const minClipOut = Math.max(
    STATION_GAUGE.seamMinHalfWidthU * U + VEHICLE_GAUGE.cabFrameWidthM,
    xWellIn + 2 * U + rockerTuckM,
  );
  const xNoseOut = Math.max(minClipOut, xOut * (1 - noseTaper));
  const xTailOut = Math.max(minClipOut, xOut * (1 - tailTaper));
  const xSeamFront = Math.max(STATION_GAUGE.seamMinHalfWidthU * U, xNoseOut - VEHICLE_GAUGE.cabFrameWidthM);
  const xSeamRear = Math.max(STATION_GAUGE.seamMinHalfWidthU * U, xTailOut - VEHICLE_GAUGE.cabFrameWidthM);
  const wallT = U;

  // Axles + concentric C12 wheel arches.
  const maxAxleZ = zFront - rArch - STATION_GAUGE.archEndGapU * U - U;
  const minAxleZ = zRear + rArch + STATION_GAUGE.archEndGapU * U + U;
  const axlesZ = spec.axleZList
    .map((z) => {
      const scaled = z * loadout.wheelbaseScale;
      return maxAxleZ > minAxleZ + 0.3 ? THREE.MathUtils.clamp(scaled, minAxleZ, maxAxleZ) : scaled;
    })
    .sort((a, b) => b - a);

  const yBeltAtFrontClip = (z: number): number => {
    const t = THREE.MathUtils.clamp((z - zCowl) / Math.max(0.08, zFront - zCowl), 0, 1);
    return beltY + (yNoseBelt - beltY) * t;
  };

  const frontCeil = yBeltAtFrontClip(axlesZ[0]);
  const frontMinClamp = axlesZ.length > 1
    ? (axlesZ[0] + axlesZ[1]) * 0.5 + STATION_GAUGE.archMidGapU * U
    : zRear + STATION_GAUGE.archEndGapU * U;
  const frontArch = sampleConcentricArch(
    axlesZ[0], ySill, archCenterY, rArch, frontMinClamp, zFront - STATION_GAUGE.archEndGapU * U, frontCeil,
  );

  const rearAzList = axlesZ.slice(1);
  const rearArches: ArchSpan[] = rearAzList.map((az, idx) => {
    const zMax = idx === 0
      ? Math.min(zFront - STATION_GAUGE.rearArchFrontStopU * U, az + rArch + U)
      : (rearAzList[idx - 1] + az) * 0.5 - STATION_GAUGE.archMidGapU * U;
    const zMin = idx + 1 < rearAzList.length
      ? (az + rearAzList[idx + 1]) * 0.5 + STATION_GAUGE.archMidGapU * U
      : zRear + STATION_GAUGE.archEndGapU * U;
    return sampleConcentricArch(az, ySill, archCenterY, rArch, zMin, zMax, beltY);
  });

  // Rear decklid slope & tail rake
  const rearLen = Math.max(0.15, zCabBack - zRear);
  const [trunkMin, trunkMax] = STATION_GAUGE.trunkSlopeDegRange;
  const trunkSlopeDeg = THREE.MathUtils.clamp(spec.trunkSlopeDeg ?? 0, trunkMin, trunkMax);
  const trunkDrop = rearLen * Math.tan(THREE.MathUtils.degToRad(trunkSlopeDeg));
  const yRearBelt = Math.max(floorY + STATION_GAUGE.rearBeltAboveFloorU * U, minArchClearY, beltY - trunkDrop);

  const [rakeMin, rakeMax] = STATION_GAUGE.tailRakeDegRange;
  const tailRakeDeg = THREE.MathUtils.clamp(spec.tailRakeDeg ?? 0, rakeMin, rakeMax);
  const rawRakeRun = (yRearBelt - ySill) * Math.tan(THREE.MathUtils.degToRad(tailRakeDeg));
  const lastRearArch = rearArches.length > 0 ? rearArches[rearArches.length - 1] : null;
  const maxRakeZ = Math.min(
    zCabBack - 0.12,
    lastRearArch ? lastRearArch.zLo - 2 * U : zCabBack - 0.12,
  );
  const zRearTop = Math.max(zRear, Math.min(maxRakeZ, zRear + rawRakeRun));

  const yBeltAtRearClip = (z: number): number => {
    const t = THREE.MathUtils.clamp((zCabBack - z) / Math.max(0.08, zCabBack - zRearTop), 0, 1);
    return beltY + (yRearBelt - beltY) * t;
  };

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
    if (y <= ySill) return xb - rockerTuckM;
    if (y <= beltY) {
      const t = THREE.MathUtils.clamp((y - ySill) / Math.max(0.1, beltY - ySill), 0, 1);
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
    rockerTuckM, yRearBelt, zRearTop, wallT,
    axlesZ, hubY, contactY, sag, frontArch, rearArches,
    yBeltAtFrontClip, yBeltAtRearClip, xBeltAt, xSeamAt, xOutAt, xOutAtY,
  };
}

function remapArchBaseAndPeak(arch: ArchSpan, yBaseAt: (z: number) => number, yPeakTarget?: number): { z: number; y: number }[] {
  const srcPts = arch.curvePts;
  if (srcPts.length < 2) return [];
  const srcBase = Math.min(srcPts[0].y, srcPts[srcPts.length - 1].y);
  const srcSpan = Math.max(1e-4, arch.yTop - srcBase);
  return srcPts.map((p) => {
    const yb = yBaseAt(p.z);
    if (p.y <= srcBase + 1e-5) return { z: p.z, y: yb };
    const frac = THREE.MathUtils.clamp((p.y - srcBase) / srcSpan, 0, 1);
    const peak = yPeakTarget ?? arch.yTop;
    return { z: p.z, y: Math.max(p.y, yb + (peak - yb) * frac) };
  });
}

function buildMasterArchPolyline(
  zMin: number,
  zMax: number,
  arches: readonly ArchSpan[],
  yBaseAt: (z: number) => number,
  peakOffset = 0
): { z: number; y: number }[] {
  const sorted = [...arches]
    .filter((a) => a.zHi > zMin + 1e-4 && a.zLo < zMax - 1e-4)
    .sort((a, b) => a.az - b.az);

  const pts: { z: number; y: number }[] = [{ z: zMin, y: yBaseAt(zMin) }];
  for (const a of sorted) {
    const mapped = remapArchBaseAndPeak(a, yBaseAt, a.yTop + peakOffset);
    for (const mp of mapped) {
      const cz = THREE.MathUtils.clamp(mp.z, zMin, zMax);
      if (cz - pts[pts.length - 1].z > 1e-4) {
        pts.push({ z: cz, y: mp.y });
      }
    }
  }
  if (zMax - pts[pts.length - 1].z > 1e-4) {
    pts.push({ z: zMax, y: yBaseAt(zMax) });
  } else {
    pts[pts.length - 1] = { z: zMax, y: pts[pts.length - 1].y };
  }
  return pts;
}

function evalPolylineY(pts: readonly { z: number; y: number }[], z: number): number {
  if (pts.length === 0) return 0;
  if (z <= pts[0].z) return pts[0].y;
  if (z >= pts[pts.length - 1].z) return pts[pts.length - 1].y;
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i], b = pts[i + 1];
    if (z >= a.z - 1e-7 && z <= b.z + 1e-7) {
      const span = b.z - a.z;
      if (span < 1e-7) return b.y;
      return a.y + ((b.y - a.y) * (z - a.z)) / span;
    }
  }
  return pts[pts.length - 1].y;
}

function slicePolylineStops(
  pts: readonly { z: number; y: number }[],
  zStart: number,
  zEnd: number,
  extraZStops: readonly number[] = []
): { z: number; y: number }[] {
  const zSet: number[] = [zStart, zEnd];
  for (const p of pts) {
    if (p.z > zStart + 1e-4 && p.z < zEnd - 1e-4) zSet.push(p.z);
  }
  for (const ez of extraZStops) {
    if (ez > zStart + 1e-4 && ez < zEnd - 1e-4) zSet.push(ez);
  }
  zSet.sort((a, b) => a - b);
  const uniqueZ: number[] = [];
  for (const z of zSet) {
    if (uniqueZ.length === 0 || z - uniqueZ[uniqueZ.length - 1] > 1e-4) uniqueZ.push(z);
  }
  return uniqueZ.map((z) => ({ z, y: evalPolylineY(pts, z) }));
}

function buildUnifiedChassisShell(
  g: StationGrid,
  zStart: number,
  zEnd: number,
  floorT: number,
  mat: THREE.Material
): THREE.Mesh {
  const { floorY, ySill, xWellIn, wallT, frontArch, rearArches, xOutAt } = g;
  const xFloorEdge = (z: number): number => xOutAt(z, ySill) - wallT;
  // Tub ceiling shares the exact outer-skin arch polyline (same z stops, same y), so the
  // skin arch edge, the tub ceiling and the rocker meet on identical vertices.
  const skinPts = buildMasterArchPolyline(zStart, zEnd, [frontArch, ...rearArches], () => ySill);
  const eps = 1e-4;
  const lifted = (y: number) => y > ySill + eps;
  const xCeil = (z: number, y: number): number => Math.min(xFloorEdge(z), xOutAt(z, y) - wallT);

  const centerFaces: ShellFace[] = [];
  const leftFaces: ShellFace[] = [];

  for (let i = 0; i + 1 < skinPts.length; i++) {
    const p0 = skinPts[i], p1 = skinPts[i + 1];
    if (p1.z - p0.z < eps) continue;
    centerFaces.push([
      [-xWellIn, floorY, p0.z],
      [xWellIn, floorY, p0.z],
      [xWellIn, floorY, p1.z],
      [-xWellIn, floorY, p1.z],
    ]);

    const up0 = lifted(p0.y), up1 = lifted(p1.y);
    const xf0 = xFloorEdge(p0.z), xf1 = xFloorEdge(p1.z);
    if (!up0 && !up1) {
      leftFaces.push([
        [xWellIn, floorY, p0.z],
        [xf0, floorY, p0.z],
        [xf1, floorY, p1.z],
        [xWellIn, floorY, p1.z],
      ]);
      continue;
    }

    const y0 = up0 ? p0.y : ySill, y1 = up1 ? p1.y : ySill;
    // Well ceiling under the skin arch edge
    leftFaces.push([
      [xWellIn, y0, p0.z],
      [xCeil(p0.z, y0), y0, p0.z],
      [xCeil(p1.z, y1), y1, p1.z],
      [xWellIn, y1, p1.z],
    ]);
    // Inboard well wall
    leftFaces.push([
      [xWellIn, floorY, p0.z],
      [xWellIn, y0, p0.z],
      [xWellIn, y1, p1.z],
      [xWellIn, floorY, p1.z],
    ]);
    // Well end walls where the arch meets the sill line (rocker ends)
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

  return buildQuadShellMesh(
    'chassis_pan',
    [...centerFaces, ...leftFaces, ...mirrorFacesX(leftFaces)],
    floorT,
    mat,
    'chassis'
  );
}

export function buildCustomShapeMesh(
  cs: CustomShapePartSpec,
  meshName: string,
  flatShading = true,
): { mesh: THREE.Mesh; material: THREE.Material } {
  const cornerR = cs.cornerRadiusM ?? 0;
  const outerPts = cornerR > 1e-4 ? filletPolygon2D(cs.outer, cornerR, 4) : cs.outer;
  const holePts =
    cornerR > 1e-4
      ? cs.holes.map((h) => filletPolygon2D(h, cornerR * 0.65, 3))
      : cs.holes;
  const shape = createShapeFromContours2D(outerPts, holePts);
  const plane =
    cs.plane === 'side-zy'
      ? makePlaneBasis3D([0, 0, 0], [0, 0, 1], [0, 1, 0])
      : cs.plane === 'top-xz'
        ? makePlaneBasis3D([0, 0, 0], [1, 0, 0], [0, 0, -1])
        : makePlaneBasis3D([0, 0, 0], [1, 0, 0], [0, 1, 0]);
  const isGlass = cs.role === 'glass' || cs.role === 'moonroof';
  const material = makeMat(`${meshName}_Mat`, new THREE.Color(cs.colorHex || '#38bdf8').getHex(), flatShading, {
    roughness: isGlass ? 0.08 : 0.44,
    metalness: cs.role === 'mirror' ? 0.92 : 0.2,
    transparent: isGlass,
    opacity: isGlass ? 0.36 : 1,
  });
  const mesh = buildExtrudedShapeMesh(meshName, shape, plane, cs.thicknessM, material, {
    offsetMode: 'centered',
    bevel: cs.bevelM,
    curveSegments: 8,
    bend:
      cs.bendAngleDeg && Math.abs(cs.bendAngleDeg) >= 0.5
        ? {
            angleDeg: cs.bendAngleDeg,
            offsetM: cs.bendOffsetM ?? 0,
            radiusM: cs.bendRadiusM,
            axis: cs.bendAxis ?? 'u',
          }
        : undefined,
  });
  return { mesh, material };
}

function attachCustomShapeParts(
  rig: BuiltVehicleRig,
  customShapes: readonly CustomShapePartSpec[] | undefined,
  offsets: PartOffsetMap,
  flatShading: boolean
): void {
  if (!customShapes || customShapes.length === 0) return;

  for (let idx = 0; idx < customShapes.length; idx++) {
    const cs = customShapes[idx];
    if (cs.outer.length < 3) continue;
    const baseName = (cs.name || `shape_part_${idx + 1}`).replace(/[^a-zA-Z0-9_-]/g, '_');
    const signs: (1 | -1)[] = cs.mirrorX && Math.abs(cs.position[0]) > 1e-3 ? [1, -1] : [1];
    for (const s of signs) {
      const pName = signs.length > 1 ? `${baseName}_${s > 0 ? 'l' : 'r'}` : baseName;
      const grp = new THREE.Group();
      grp.name = pName;
      const off = offsets[pName] ?? [0, 0, 0];
      grp.position.set(s * cs.position[0] + off[0], cs.position[1] + off[1], cs.position[2] + off[2]);

      const { mesh } = buildCustomShapeMesh(cs, `${pName}_mesh`, flatShading);
      grp.add(mesh);
      rig.chassisGroup.add(grp);
      rig.partsByName.set(pName, grp);

      if (cs.role === 'bumper' || cs.role === 'hood' || cs.role === 'trunk' || cs.role === 'tailgate') {
        const kind = cs.role === 'bumper' ? 'fixed' : 'revolute';
        rig.joints.push({
          nodeName: pName,
          connectedNodeName: 'Chassis',
          role: cs.role,
          kind,
          axis: kind === 'fixed' ? [0, 1, 0] : [1, 0, 0],
          limits: cs.role === 'trunk' ? [0, 1.0] : kind === 'fixed' ? [0, 0] : [-1.05, 0],
          stiffness: kind === 'fixed' ? 0 : 55,
          damping: kind === 'fixed' ? 0 : 12,
          massKg: 14,
          breakawayImpulseNs: 1900,
        });
        rig.mass.totalMassKg = r3(rig.mass.totalMassKg + 14);
      }
    }
  }
}

const NOMINAL_FOOTPRINT_M2 = 4.6 * 1.85;
const NOMINAL_SHELL_HEIGHT_M = 1.2;

export function resolveArchetypeSpec(loadout: VehicleLoadout): ArchetypeSpec {
  const base = ARCHETYPE_SPECS[loadout.archetype] ?? ARCHETYPE_SPECS.pickup;
  const ov = loadout.shape;
  const next: ArchetypeSpec = ov ? { ...base, ...ov } : { ...base };
  if (ov) {
    const hasStationOverride = ov.hoodLenM !== undefined || ov.cabLenM !== undefined || ov.rearLenM !== undefined;
    const stationSum = Math.max(0.5, next.hoodLenM + next.cabLenM + next.rearLenM);
    if (hasStationOverride && ov.lengthM === undefined) {
      next.lengthM = r3(stationSum);
    } else if (ov.lengthM !== undefined && (!hasStationOverride || Math.abs(ov.lengthM - stationSum) > 0.02)) {
      const scale = next.lengthM / stationSum;
      next.hoodLenM = r3(next.hoodLenM * scale);
      next.cabLenM = r3(next.cabLenM * scale);
      next.rearLenM = r3(Math.max(0.2, next.lengthM - next.hoodLenM - next.cabLenM));
    }
  }
  if (ov && Math.abs(next.lengthM - base.lengthM) > 1e-3) {
    const axleScale = next.lengthM / base.lengthM;
    next.axleZList = base.axleZList.map((z) => r3(z * axleScale));
  }
  if (ov?.baseMassKg === undefined) {
    const effL = next.lengthM * loadout.wheelbaseScale;
    const effW = next.widthM * loadout.trackScale;
    const footprintRatio = (effL * effW) / NOMINAL_FOOTPRINT_M2;
    const shellH = Math.max(0.72, next.roofY - next.chassisBottomY);
    const heightFactor = THREE.MathUtils.clamp(0.7 + 0.3 * (shellH / NOMINAL_SHELL_HEIGHT_M), 0.78, 1.3);
    const massScale = THREE.MathUtils.clamp(footprintRatio * heightFactor, 0.45, 2.5);
    next.baseMassKg = Math.round(base.baseMassKg * massScale);
  }
  return next;
}

export interface BuildVehicleOptions {
  useIndexedHull?: boolean;
  hullLod?: number;
  shape?: Partial<HullShapeSpec>;
}

/**
 * Builds a closed 2-manifold 0°-vertical roll-down window prism at `xCenter` whose `(z, y)`
 * silhouette matches the exact `indexedHull` glass opening (including sloped A-pillar cuts).
 */
function buildVerticalGlassPrismFromHull(
  hull: IndexedHull,
  glassId: HullPanelId,
  xCenter: number,
  thicknessM: number,
  pivot: readonly [number, number, number],
  sideSign: 1 | -1,
): THREE.BufferGeometry | null {
  const tris: [number, number, number][] = [];
  for (let i = 0; i < hull.triangles.length; i++) {
    if (hull.faceTags[i] === glassId) tris.push(hull.triangles[i]);
  }
  if (tris.length === 0) return null;

  const halfT = thicknessM * 0.5;
  const xOuter = xCenter + sideSign * halfT;
  const xInner = xCenter - sideSign * halfT;

  const directed = new Set<string>();
  for (const [a, b, c] of tris) {
    directed.add(`${a},${b}`);
    directed.add(`${b},${c}`);
    directed.add(`${c},${a}`);
  }

  const pos: number[] = [];
  const pushTri = (p0: [number, number, number], p1: [number, number, number], p2: [number, number, number]) => {
    pos.push(
      p0[0] - pivot[0], p0[1] - pivot[1], p0[2] - pivot[2],
      p1[0] - pivot[0], p1[1] - pivot[1], p1[2] - pivot[2],
      p2[0] - pivot[0], p2[1] - pivot[1], p2[2] - pivot[2],
    );
  };

  for (const [a, b, c] of tris) {
    const pa = hull.positions[a], pb = hull.positions[b], pc = hull.positions[c];
    const oa: [number, number, number] = [xOuter, pa[1], pa[2]];
    const ob: [number, number, number] = [xOuter, pb[1], pb[2]];
    const oc: [number, number, number] = [xOuter, pc[1], pc[2]];
    const ia: [number, number, number] = [xInner, pa[1], pa[2]];
    const ib: [number, number, number] = [xInner, pb[1], pb[2]];
    const ic: [number, number, number] = [xInner, pc[1], pc[2]];

    pushTri(oa, ob, oc);
    pushTri(ia, ic, ib);

    for (const [u, v] of [[a, b], [b, c], [c, a]] as const) {
      if (directed.has(`${v},${u}`)) continue;
      const pu = hull.positions[u], pv = hull.positions[v];
      const ou: [number, number, number] = [xOuter, pu[1], pu[2]];
      const ov: [number, number, number] = [xOuter, pv[1], pv[2]];
      const iu: [number, number, number] = [xInner, pu[1], pu[2]];
      const iv: [number, number, number] = [xInner, pv[1], pv[2]];
      pushTri(ov, ou, iu);
      pushTri(ov, iu, iv);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.computeVertexNormals();
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Builds the pickup orange inner bed tub (floor with ribs, front wall, inner side walls,
 * and smooth rear wheelhouse humps tucked cleanly under the bed-rail lip) directly from `IndexedHull`.
 */
function buildIndexedBedTubMesh(hull: IndexedHull, mat: THREE.Material): THREE.Group {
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
    if (zStops.length === 0 || z - zStops[zStops.length - 1] > 1e-4) zStops.push(z);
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
    const z0 = zStops[zi], z1 = zStops[zi + 1];
    for (let xi = 0; xi + 1 < xStops.length; xi++) {
      const x0 = xStops[xi], x1 = xStops[xi + 1];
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
    const x0 = xStops[xi], x1 = xStops[xi + 1];
    faces.push(orientQuad([
      [x0, floorAt(x0, zTubFront), zTubFront],
      [x1, floorAt(x1, zTubFront), zTubFront],
      [x1, railLipYAt(zTubFront), zTubFront],
      [x0, railLipYAt(zTubFront), zTubFront],
    ], [0, 0, -1]));
  }

  const tubGroup = new THREE.Group();
  tubGroup.name = 'bed_tub';
  tubGroup.add(buildQuadShellMesh('bed_tub_shell', faces, wallT * 0.5, mat, 'static_part'));

  // Crisp longitudinal bed-floor stiffening ribs matching `refs/kolmogorov-pickup-rear.jpg`
  const ribLen = Math.max(0.2, zTubFront - zTubRear - 0.08);
  const ribZ = (zTubFront + zTubRear) * 0.5;
  const ribCount = 5;
  for (let i = 0; i < ribCount; i++) {
    const u = ribCount > 1 ? (i / (ribCount - 1)) * 2 - 1 : 0;
    const rx = u * Math.max(0.08, humpInner - 0.06);
    tubGroup.add(boxMesh(`bed_rib_${i}`, [0.028, 0.016, ribLen], [rx, frame.bedFloorY + 0.009, ribZ], mat));
  }
  return tubGroup;
}

export function buildProceduralVehicle(
  loadout: VehicleLoadout,
  offsets: PartOffsetMap = {},
  options: BuildVehicleOptions = {}
): BuiltVehicleRig {
  const spec = resolveArchetypeSpec(loadout);
  const hullLod = THREE.MathUtils.clamp(Math.round(options.hullLod ?? loadout.hullLod ?? 1), 1, 4) as 1 | 2 | 3 | 4;
  const flat = loadout.finish === 'kolmo-flat';
  const glossy = loadout.finish === 'factory-gloss';
  const coated = loadout.finish === 'cad-harlequin' || glossy;
  const bodyRough = glossy ? 0.24 : loadout.finish === 'matte-primer' ? 0.84 : loadout.finish === 'kolmo-flat' ? 0.72 : 0.38;
  const bodyMetal = glossy ? 0.44 : loadout.finish === 'cad-harlequin' ? 0.16 : 0.12;
  const bodyClearcoat = glossy ? 0.58 : coated ? 0.32 : 0;

  const g = buildStationGrid(spec, loadout);
  const {
    L, W, halfW, wheelR, wheelW, floorY, ySill, beltY, yNoseBelt, roofY,
    zFront, zCowl, zRoofFront, zRoofRear, zCabBack, zRear,
    xOut, xSill, xTailOut, xSeam, xSeamFront, xSeamRear, xRoofOut, xWellIn,
    yRearBelt, zRearTop, wallT,
    axlesZ, hubY, sag, xOutAt,
  } = g;

  const baseHullSpec = archetypeSpecToTruckSpec(spec, loadout);
  const hullSpec: TruckSpec = {
    ...baseHullSpec,
    frontAxleZ: axlesZ[0],
    rearAxleZ: axlesZ[axlesZ.length - 1],
    panelThicknessM: wallT,
  };
  const hullShapeMerged: Partial<HullShapeSpec> | undefined =
    loadout.hullShape || options.shape ? { ...loadout.hullShape, ...options.shape } : undefined;
  const indexedHull: IndexedHull = buildIndexedHull(hullSpec, {
    wheelRadius: wheelR,
    wheelWidth: wheelW,
    hubY,
    contactY: g.contactY,
    floorY,
    ySill,
    beltY,
    roofY,
    yNoseBelt,
    yRearBelt,
    zRearTop,
    zRoofFront,
    zRoofRear,
    xRoofOut,
    xWellIn,
    moonroof: loadout.moonroof,
    lod: hullLod,
    shape: hullShapeMerged,
  });
  const planes = indexedHull.planes;
  const frame = indexedHull.frame;

  const root = new THREE.Group();
  root.name = `Kolmogorov_${spec.shortLabel.replace(/[^a-zA-Z0-9]+/g, '_')}`;
  const chassisGroup = new THREE.Group();
  chassisGroup.name = 'Chassis';
  root.add(chassisGroup);

  const partsByName = new Map<string, THREE.Object3D>();
  const massBuckets: { item: PartMassItem; node: THREE.Object3D }[] = [];
  const joints: KhrJointSpec[] = [];
  const ikDots: { name: string; position: [number, number, number]; color: number }[] = [];

  const mat = (slot: keyof typeof HARLEQUIN_PALETTE) =>
    makeMat(`Mat_${slot}`, resolvePanelColor(slot, loadout.finish, loadout.bodyColorHex), flat, {
      roughness: bodyRough,
      metalness: bodyMetal,
      clearcoat: bodyClearcoat,
      clearcoatRoughness: glossy ? 0.16 : 0.28,
    });
  const glassMat = makeMat('Mat_Glass', 0x93c5fd, false, {
    roughness: 0.08,
    metalness: 0.1,
    transparent: true,
    opacity: 0.34,
  });
  glassMat.depthWrite = false;
  glassMat.polygonOffset = true;
  glassMat.polygonOffsetFactor = 1;
  glassMat.polygonOffsetUnits = 1;
  const mirrorPlaneMat = makeMat('Mat_MirrorPlane', 0xe2e8f0, false, { roughness: 0.04, metalness: 0.96 });
  const trimMat = makeMat('Mat_TrimDark', 0x18181b, false, { roughness: 0.65 });

  const registerPart = (
    name: string,
    obj: THREE.Object3D,
    massKg: number,
    center: readonly [number, number, number],
    articulated = false
  ) => {
    const off = offsets[name];
    if (off) {
      obj.position.x += off[0];
      obj.position.y += off[1];
      obj.position.z += off[2];
    }
    partsByName.set(name, obj);
    massBuckets.push({ item: { massKg, center: [center[0], center[1], center[2]], articulated }, node: obj });
  };

  const buildHullPanelMesh = (
    meshName: string,
    panelId: HullPanelId,
    material: THREE.Material,
    pivot: readonly [number, number, number] = [0, 0, 0],
    thickness = wallT,
  ): THREE.Mesh | null => {
    const solid = buildPanelSolid(indexedHull, panelId, thickness);
    if (!solid) return null;
    const geo = panelSolidToGeometry(solid, hullLod);
    if (pivot[0] !== 0 || pivot[1] !== 0 || pivot[2] !== 0) {
      geo.translate(-pivot[0], -pivot[1], -pivot[2]);
    }
    geo.computeBoundingBox();
    geo.computeBoundingSphere();
    const mesh = new THREE.Mesh(geo, material);
    mesh.name = meshName;
    mesh.castShadow = !HULL_GLASS_IDS.has(panelId);
    mesh.receiveShadow = true;
    return mesh;
  };

  const glassT = VEHICLE_GAUGE.glassThicknessM;
  const glassChannelInset = Math.max(0.002, (wallT - glassT) * 0.5);

  const buildInsetHullGlassMesh = (
    meshName: string,
    panelId: HullPanelId,
    pivot: readonly [number, number, number] = [0, 0, 0],
  ): THREE.Mesh | null => {
    const solid = buildPanelSolid(indexedHull, panelId, glassT);
    const bounds = computeHullPanelBounds(indexedHull, panelId);
    if (!solid || !bounds) return null;
    const geo = panelSolidToGeometry(solid, hullLod);
    const n = bounds.outerAvgNormal;
    geo.translate(
      -n[0] * glassChannelInset - pivot[0],
      -n[1] * glassChannelInset - pivot[1],
      -n[2] * glassChannelInset - pivot[2],
    );
    geo.computeBoundingBox();
    geo.computeBoundingSphere();
    const mesh = new THREE.Mesh(geo, glassMat);
    mesh.name = meshName;
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    return mesh;
  };

  // ============================================================================
  // 1. UNIFIED 6 CM CHASSIS + CONNECTED INDEXED WHEELHOUSE APRON
  // ============================================================================
  const chassisMat = mat('chassis');
  const floorT = 0.06;
  const underbody = new THREE.Group();
  underbody.name = 'chassis';
  underbody.add(buildUnifiedChassisShell(g, zRear, zFront, floorT, chassisMat));
  const apronMesh = buildHullPanelMesh('chassis_apron', 'apron', chassisMat, [0, 0, 0], wallT);
  if (apronMesh) underbody.add(apronMesh);
  chassisGroup.add(underbody);
  registerPart('chassis', underbody, spec.baseMassKg * 0.34, [0, floorY + floorT * 0.5, 0]);

  const floorInnerTopY = floorY + floorT + 0.022;

  // ============================================================================
  // 2. CHAMFERED APPROACH BUMPER + SLOTTED GRILLE BEZEL + HEADLIGHTS
  // ============================================================================
  const tireTangentY = (deg: number, az: number, z: number): number => {
    const rad = THREE.MathUtils.degToRad(deg);
    return hubY - wheelR / Math.cos(rad) + Math.abs(z - az) * Math.tan(rad);
  };
  const bumperDepthM = 0.11;
  const flarePerSideM = loadout.fenderFlares ? 0.07 : 0;
  const flareExtraW = flarePerSideM * 2;
  const bumpWidthScale = W / 1.85;
  const bumpMassScale = spec.baseMassKg / 1400;
  const bumpImpulseScale = THREE.MathUtils.clamp(0.5 * bumpWidthScale + 0.5 * bumpMassScale, 0.8, 1.25);

  const zBumpFront = zFront + bumperDepthM;
  const yBumpBot = floorY - U;
  const yBumpTop = ySill;
  const bumpFrontChamferY = THREE.MathUtils.clamp(
    tireTangentY(spec.approachDeg, axlesZ[0], zBumpFront),
    yBumpBot,
    yBumpTop - 2 * U,
  );
  const xFrontBumpBot = xOutAt(zFront, yBumpBot);
  const xBumpTop = xOutAt(zFront, yBumpTop);
  const frontBumpPivot: Vec3 = [0, (yBumpBot + yBumpTop) * 0.5, zFront];
  const bumperGroup = new THREE.Group();
  bumperGroup.name = 'bumper_front';
  bumperGroup.position.set(frontBumpPivot[0], frontBumpPivot[1], frontBumpPivot[2]);
  bumperGroup.add(
    buildLoftedCenterSolid(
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
      mat('bumper_front'),
    ),
  );
  for (const s of [-1, 1] as const) {
    bumperGroup.add(
      boxMesh(
        `bumper_duct_${s > 0 ? 'l' : 'r'}`,
        [0.22, Math.min(0.06, (yBumpTop - floorY) * 0.45), 0.02],
        [s * (W * 0.25), 0, 0.105],
        trimMat,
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
  chassisGroup.add(makeEmpty('Socket_Bumper_Front', frontBumpPivot));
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

  const fasciaTopY = yNoseBelt - wallT;
  const grilleBotY = yBumpTop;
  const grilleH = Math.max(0.08, fasciaTopY - grilleBotY);
  const grilleMidY = (grilleBotY + fasciaTopY) * 0.5;
  const fasciaHalfW = Math.max(0.24, Math.min(planes.xSeam, xSeamFront));
  const grilleHalfW = fasciaHalfW * 0.62;
  const hlSpanW = fasciaHalfW - grilleHalfW;
  const hlCenterX = grilleHalfW + hlSpanW * 0.5;
  const fasciaDepth = 2 * U;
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
  const grilleShape = createShapeFromContours2D(
    [
      [-grilleHalfW, grilleBotY],
      [grilleHalfW, grilleBotY],
      [grilleHalfW, fasciaTopY],
      [-grilleHalfW, fasciaTopY],
    ],
    grilleHoles,
  );
  const grilleGroup = new THREE.Group();
  grilleGroup.name = 'grille';
  grilleGroup.add(
    buildExtrudedShapeMesh('grille_bezel', grilleShape, makePlaneBasis3D([0, 0, zFront], [1, 0, 0], [0, 1, 0]), fasciaDepth, mat('grille')),
    boxMesh('grille_radiator_screen', [slotHalfW * 2.02, Math.max(0.04, grilleH - gRim * 1.6), lensT], [0, grilleMidY, zFront - fasciaDepth - lensT * 0.5 - 0.002], trimMat),
  );
  chassisGroup.add(grilleGroup);
  registerPart('grille', grilleGroup, 6, [0, grilleMidY, zFront]);

  const hlMat = makeMat('Mat_Headlight', 0xfefce8, false, { emissive: 0xfef08a, roughness: 0.2 });
  const amberMat = makeMat('Mat_AmberSignal', 0xf59e0b, false, { emissive: 0xd97706, roughness: 0.25 });
  for (const s of [-1, 1] as const) {
    const side = s > 0 ? 'fl' : 'fr';
    const hx = s * hlCenterX;
    const pod = new THREE.Group();
    pod.name = `headlight_${side}`;
    const bezel = buildLoftedCenterSolid(
      `hl_bezel_${side}`,
      { z: zFront - fasciaDepth, yBot: grilleBotY, yTop: fasciaTopY, halfWBot: hlSpanW * 0.5, halfWTop: hlSpanW * 0.48 },
      { z: zFront, yBot: grilleBotY + 0.004, yTop: fasciaTopY - 0.004, halfWBot: hlSpanW * 0.5, halfWTop: hlSpanW * 0.5 },
      trimMat,
    );
    bezel.position.x = hx;
    pod.add(
      bezel,
      buildFilletedPlateMesh(`hl_beam_${side}`, [hlSpanW * 0.8, grilleH * 0.38, lensT], [hx, grilleMidY + grilleH * 0.18, zFront + lensT * 0.5 + 0.002], hlMat, 0.25),
      buildFilletedPlateMesh(`hl_amber_${side}`, [hlSpanW * 0.8, grilleH * 0.22, lensT], [hx, grilleMidY - grilleH * 0.22, zFront + lensT * 0.5 + 0.002], amberMat, 0.25),
      makeEmpty(`Socket_Headlight_${side.toUpperCase()}`, [hx, grilleMidY, zFront + lensT]),
    );
    chassisGroup.add(pod);
    registerPart(`headlight_${side}`, pod, 2.5, [hx, grilleMidY, zFront]);
  }

  // ============================================================================
  // 3. UNIFIED INDEXED-HULL BODY PANELS (ZERO EARCUT OUTER-SKIN STRIPES)
  // ============================================================================
  const sharedFirewallSlope = THREE.MathUtils.degToRad(
    THREE.MathUtils.clamp(spec.hoodSlopeDeg, STATION_GAUGE.hoodSlopeDegRange[0], STATION_GAUGE.hoodSlopeDegRange[1]),
  );
  const firewallCabFaceZ = zCowl - wallT * (1 + Math.sin(sharedFirewallSlope));
  const xBulkTop = xOut - wallT;
  const zBumpRear = zRear - bumperDepthM;
  const bedFloorY = floorY + floorT;
  const yRearBumpBot = floorY - U;
  const yRearBumpTop = ySill;
  const bumpRearChamferY = THREE.MathUtils.clamp(
    tireTangentY(spec.departureDeg, axlesZ[axlesZ.length - 1], zBumpRear),
    yRearBumpBot,
    yRearBumpTop - 2 * U,
  );
  const isPickup = isPickupArchetype(spec.id);
  const isMinivan = spec.id === 'minivan';
  const isSuv = spec.id === 'suv-4door';
  const hasLiftgate = isMinivan || isSuv;
  const hasRearRevoluteDoors = Boolean(hullSpec.rearDoors) && !isMinivan;

  // Underhood engine + radiator
  {
    const bayFloorY = floorY + floorT + 0.02;
    const hoodClearY = Math.max(bayFloorY + 0.16, Math.min(beltY, yNoseBelt) - wallT * 2);
    const radZ = zFront - fasciaDepth - 0.065;
    const radH = Math.max(0.14, Math.min(0.36, hoodClearY - bayFloorY));
    const radW = Math.max(0.28, Math.min(xWellIn * 1.6, grilleHalfW * 1.85));
    const radY = bayFloorY + radH * 0.5;
    const radPos: Vec3 = [0, radY, radZ];
    chassisGroup.add(makeEmpty('Socket_Radiator', radPos));
    const radGroup = new THREE.Group();
    radGroup.name = 'radiator';
    radGroup.position.set(radPos[0], radPos[1], radPos[2]);
    radGroup.add(
      boxMesh('radiator_core', [radW, Math.max(0.04, radH - 0.028), 0.04], [0, -0.014, 0], mat('gearbox')),
      boxMesh('radiator_tank_top', [radW * 1.02, 0.028, 0.052], [0, radH * 0.5 - 0.014, 0], trimMat),
      boxMesh('radiator_shroud', [radW * 0.72, radH * 0.78, 0.025], [0, 0, -0.032], trimMat),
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
    chassisGroup.add(makeEmpty('Socket_Engine', engPos));
    const engGroup = new THREE.Group();
    engGroup.name = 'engine';
    engGroup.position.set(engPos[0], engPos[1], engPos[2]);
    engGroup.add(
      boxMesh('engine_block', [engW, engH * 0.68, engLen], [0, -engH * 0.14, 0], mat('engine')),
      boxMesh('engine_plenum', [engW * 0.78, engH * 0.28, engLen * 0.86], [0, engH * 0.34, 0], mat('gearbox')),
      boxMesh('engine_pulley', [engW * 0.38, engH * 0.38, 0.03], [0, -engH * 0.08, engLen * 0.5 + 0.015], trimMat),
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
  }

  const attachRollDownWindow = (
    doorGroup: THREE.Group,
    side: string,
    glassMesh: THREE.Mesh,
    center: [number, number, number],
    massKg = 3,
  ): void => {
    const name = `window_${side}`;
    const windowGroup = new THREE.Group();
    windowGroup.name = name;
    windowGroup.add(glassMesh);
    doorGroup.add(windowGroup);
    registerPart(name, windowGroup, massKg, center, true);
    glassMesh.geometry.computeBoundingBox();
    let travel = 0.08;
    if (glassMesh.geometry.boundingBox) {
      const panelBottom = ySill - doorGroup.position.y + 0.01;
      const box = glassMesh.geometry.boundingBox;
      const glassSpanY = Math.max(0.08, box.max.y - box.min.y);
      const roomBelow = Math.max(0.08, box.min.y - panelBottom);
      travel = r3(Math.max(0.08, Math.min(glassSpanY, roomBelow)));
    }
    joints.push({
      nodeName: name,
      connectedNodeName: doorGroup.name,
      role: 'glass',
      kind: 'prismatic',
      axis: [0, 1, 0],
      limits: [-travel, 0],
      stiffness: 42,
      damping: 12,
      massKg,
      breakawayImpulseNs: 900,
    });
  };

  const makeDoorVerticalGlass = (
    meshName: string,
    glassId: HullPanelId,
    doorId: HullPanelId,
    s: 1 | -1,
    pivot: Vec3,
  ): THREE.Mesh | null => {
    const gBounds = computeHullPanelBounds(indexedHull, glassId);
    const dBounds = computeHullPanelBounds(indexedHull, doorId);
    if (!gBounds || !dBounds) return null;
    // Place the 0°-vertical roll-down pane cleanly inside the door's upper/lower frame X bounds.
    const margin = glassT * 0.55;
    const rawX = s > 0 ? gBounds.minX - glassChannelInset * 0.5 : gBounds.maxX + glassChannelInset * 0.5;
    const clampedX = THREE.MathUtils.clamp(
      rawX,
      dBounds.minX + margin,
      dBounds.maxX - margin,
    );
    const geo = buildVerticalGlassPrismFromHull(indexedHull, glassId, clampedX, glassT, pivot, s);
    if (!geo) return null;
    const mesh = new THREE.Mesh(geo, glassMat);
    mesh.name = meshName;
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    return mesh;
  };

  // Hood (hinged at cowl)
  {
    const hoodPivotPos: Vec3 = [0, beltY, planes.zCowl];
    const hoodPivot = new THREE.Group();
    hoodPivot.name = 'hood';
    hoodPivot.position.set(hoodPivotPos[0], hoodPivotPos[1], hoodPivotPos[2]);
    const hoodMesh = buildHullPanelMesh('hood_shell', 'hood', mat('hood'), hoodPivotPos);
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

  // Front fenders (breakaway fixed joints)
  const fenderMat = mat('fender');
  for (const s of [1, -1] as const) {
    const side = s > 0 ? 'fl' : 'fr';
    const name = `fender_${side}` as const;
    const piv: Vec3 = [s * xOut, (beltY + ySill) * 0.5, (planes.zCowl + planes.zFront) * 0.5];
    const fenderMassKg = r3(spec.baseMassKg * 0.045);
    chassisGroup.add(makeEmpty(`Socket_Fender_${side.toUpperCase()}`, piv));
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

  // Purple Rocker Sills (clean structured quads spanning between wheel arches)
  {
    const sortedArchesAsc = [...indexedHull.arches].sort((a, b) => a.cz - b.cz);
    const rockerFacesL: ShellFace[] = [];
    let rCursor = planes.zRear;
    const pushRockerSegment = (zA: number, zB: number) => {
      const stops = [zA];
      if (planes.zCabBack > zA + 1e-4 && planes.zCabBack < zB - 1e-4) stops.push(planes.zCabBack);
      if (planes.zCowl > zA + 1e-4 && planes.zCowl < zB - 1e-4) stops.push(planes.zCowl);
      stops.push(zB);
      for (let i = 0; i + 1 < stops.length; i++) {
        const za = stops[i], zb = stops[i + 1];
        if (zb - za < 0.008) continue;
        rockerFacesL.push([
          [xOutAt(za, floorY), floorY, za],
          [xOutAt(za, ySill), ySill, za],
          [xOutAt(zb, ySill), ySill, zb],
          [xOutAt(zb, floorY), floorY, zb],
        ]);
      }
    };
    for (const a of sortedArchesAsc) {
      const halfSpan = a.r > Math.max(0, ySill - a.cy) ? Math.sqrt(Math.max(0, a.r * a.r - Math.max(0, ySill - a.cy) ** 2)) : 0;
      const zLo = a.cz - halfSpan;
      const zHi = a.cz + halfSpan;
      const zStop = Math.min(planes.zFront, Math.max(rCursor, zLo));
      if (zStop - rCursor > 0.01) pushRockerSegment(rCursor, zStop);
      rCursor = Math.min(planes.zFront, Math.max(rCursor, zHi));
    }
    if (planes.zFront - rCursor > 0.01) pushRockerSegment(rCursor, planes.zFront);
    if (rockerFacesL.length > 0) {
      const rockerMat = mat('rocker');
      const rL = buildQuadShellMesh('rocker_l', rockerFacesL, wallT, rockerMat, 'static_part');
      const rR = buildQuadShellMesh('rocker_r', mirrorFacesX(rockerFacesL), wallT, rockerMat, 'static_part');
      chassisGroup.add(rL, rR);
      registerPart('rocker_l', rL, 10, [xSill, (floorY + ySill) * 0.5, 0]);
      registerPart('rocker_r', rR, 10, [-xSill, (floorY + ySill) * 0.5, 0]);
    }
  }

  // Optional Wheel-Arch Fender Flares (sampled cleanly along indexedHull.arches)
  if (loadout.fenderFlares) {
    const flareMat = mat('fender_flare');
    const flareOut = 0.055;
    const flareBand = 0.065;
    const segs = 6 * hullLod;
    for (let i = 0; i < indexedHull.arches.length; i++) {
      const a = indexedHull.arches[i];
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
        const [zi0, yi0] = innerPts[k], [zi1, yi1] = innerPts[k + 1];
        const [zo0, yo0] = outerPts[k], [zo1, yo1] = outerPts[k + 1];
        ribbonL.push([
          [xOutAt(zi0, yi0) + flareOut, yi0, zi0],
          [xOutAt(zo0, yo0) + 0.006, yo0, zo0],
          [xOutAt(zo1, yo1) + 0.006, yo1, zo1],
          [xOutAt(zi1, yi1) + flareOut, yi1, zi1],
        ]);
      }
      if (ribbonL.length > 0) {
        for (const s of [1, -1] as const) {
          const fName = `fender_flare_${i}_${s > 0 ? 'l' : 'r'}`;
          const flare = buildQuadShellMesh(fName, s > 0 ? ribbonL : mirrorFacesX(ribbonL), wallT * 0.8, flareMat, 'static_part');
          chassisGroup.add(flare);
          registerPart(fName, flare, 2.5, [s * (xOut + flareOut * 0.5), (ySill + a.cy + a.r) * 0.5, a.cz]);
        }
      }
    }
  }

  // Cab roof + pillars + CHMSL + inner B-pillar & door-jamb shut-line backing flanges (0 sky leak!)
  {
    const roofMat = mat('cab_roof');
    const cabGroup = new THREE.Group();
    cabGroup.name = 'cab_roof';
    const cabMesh = buildHullPanelMesh('cab_shell', 'cab', roofMat);
    if (cabMesh) cabGroup.add(cabMesh);

    const chmslMat = makeMat('Mat_ChmslRed', 0xdc2626, false, { emissive: 0xef4444, roughness: 0.25 });
    const chmslH = 0.024;
    cabGroup.add(boxMesh('cab_chmsl', [0.24, chmslH, 0.024], [0, roofY + chmslH * 0.5, zRoofRear + 0.036], chmslMat));

    // Inner B-pillar / shut-line backing flange sitting strictly inboard of outer door skins (`xOut - wallT - 0.012`)
    // so zero background light can leak through the 6 mm door shut-line in side view, with 0 coplanar overlap.
    const flangeT = 0.014;
    const flangeZStops = [
      planes.zDoorRear,
      ...(planes.zRearDoorRear !== undefined ? [planes.zRearDoorRear] : []),
    ];
    for (let fi = 0; fi < flangeZStops.length; fi++) {
      const zFlange = flangeZStops[fi];
      const lowerH = Math.max(0.12, beltY - ySill);
      const upperH = Math.max(0.12, roofY - beltY);
      const upperDx = xOut - xRoofOut;
      const upperLen = Math.hypot(upperDx, upperH);
      const upperTilt = Math.atan2(upperDx, upperH);
      const xLowerIn = Math.min(xSill, xOut) - wallT - flangeT * 0.5 - 0.004;
      const xUpperMid = (xOut + xRoofOut) * 0.5 - wallT - flangeT * 0.5 - 0.004;
      for (const s of [1, -1] as const) {
        const tag = s > 0 ? 'l' : 'r';
        cabGroup.add(
          boxMesh(
            `jamb_backing_lower_${fi}_${tag}`,
            [flangeT, lowerH, 0.048],
            [s * xLowerIn, ySill + lowerH * 0.5, zFlange],
            trimMat,
          ),
        );
        const upperPost = boxMesh(
          `jamb_backing_upper_${fi}_${tag}`,
          [flangeT, upperLen, 0.044],
          [s * xUpperMid, beltY + upperH * 0.5, zFlange],
          trimMat,
        );
        upperPost.rotation.z = s * upperTilt;
        cabGroup.add(upperPost);
      }
    }

    chassisGroup.add(cabGroup);
    registerPart('cab_roof', cabGroup, r3(spec.baseMassKg * 0.09 + 4), [0, (beltY + roofY) * 0.5, (zRoofFront + zRoofRear) * 0.5]);

    const fwW = Math.max(0.2, (Math.min(xSill, xOut) - wallT * 1.5) * 2);
    const fwH = Math.max(0.1, beltY - ySill - wallT * 0.5);
    const firewall = boxMesh('cab_frontwall', [fwW, fwH, wallT], [0, ySill + fwH * 0.5, planes.zCowl - wallT * 1.2], mat('cab_back'));
    chassisGroup.add(firewall);
    registerPart('cab_frontwall', firewall, r3(spec.baseMassKg * 0.18), [0, (ySill + beltY) * 0.5, planes.zCowl - wallT * 0.5]);

    const backwall = boxMesh('cab_backwall', [fwW, fwH, wallT], [0, ySill + fwH * 0.5, planes.zCabBack + wallT * 0.5], mat('cab_back'));
    chassisGroup.add(backwall);
    registerPart('cab_backwall', backwall, r3(spec.baseMassKg * 0.055), [0, (ySill + beltY) * 0.5, planes.zCabBack + wallT * 0.5]);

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
      moonroof.add(boxMesh('moonroof_glass', [mrHalfW * 1.96, 0.014, mrHalfLen * 1.96], [0, 0, 0], glassMat));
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

  // Front Doors (`door_fl`, `door_fr`) — indexed-hull solid + rub strip + handle + mirror + 0° vertical roll-down window
  const doorFrontMat = mat('door_front');
  const rubY = ySill + (beltY - ySill) * 0.30;
  for (const s of [1, -1] as const) {
    const side = s > 0 ? 'fl' : 'fr';
    const doorId = s > 0 ? 'door_fl' : 'door_fr';
    const glassId = s > 0 ? 'glass_door_fl' : 'glass_door_fr';
    const piv: Vec3 = [s * xOut, ySill, planes.zCowl];
    const doorGroup = new THREE.Group();
    doorGroup.name = `door_${side}`;
    doorGroup.position.set(piv[0], piv[1], piv[2]);

    const panelMesh = buildHullPanelMesh(`door_panel_${side}`, doorId, doorFrontMat, piv);
    if (panelMesh) doorGroup.add(panelMesh);

    const doorSpanZ = Math.max(0.35, planes.zCowl - planes.zDoorRear);
    const doorMidZ = (planes.zCowl + planes.zDoorRear) * 0.5;
    doorGroup.add(
      boxMesh(
        `door_rub_${side}`,
        [0.014, 0.038, Math.max(0.24, doorSpanZ - 0.06)],
        [s * (xOutAt(doorMidZ, rubY) + 0.005) - piv[0], rubY - piv[1], doorMidZ - piv[2]],
        trimMat,
      ),
    );

    const handle = boxMesh(
      `door_handle_${side}`,
      [0.022, 0.044, 0.12],
      [s * 0.018, beltY - 0.045 - piv[1], planes.zDoorRear + 0.10 - piv[2]],
      trimMat,
    );
    handle.add(makeEmpty(`IK_DoorHandle_${side.toUpperCase()}`, [s > 0 ? 0.052 : -0.052, 0, 0]));
    doorGroup.add(handle);

    const mw = loadout.mirrorStyle === 'tow' ? 0.22 : loadout.mirrorStyle === 'aero' ? 0.14 : 0.17;
    const mh = loadout.mirrorStyle === 'tow' ? 0.18 : 0.11;
    const mirrorDepth = 0.085;
    const zMirror = planes.zCowl - 0.07;
    const mg = new THREE.Group();
    mg.name = `mirror_${side}`;
    mg.position.set(0, beltY - piv[1], zMirror - piv[2]);
    const housing = buildLoftedCenterSolid(
      `mirror_housing_${side}`,
      { z: -mirrorDepth, yBot: 0.006, yTop: mh - 0.006, halfWBot: mw * 0.44, halfWTop: mw * 0.48 },
      { z: 0, yBot: mh * 0.18, yTop: mh * 0.84, halfWBot: mw * 0.36, halfWTop: mw * 0.32 },
      doorFrontMat,
    );
    housing.position.x = s * (mw * 0.5 + 0.03);
    const stalk = buildFilletedPlateMesh(
      `mirror_stalk_${side}`,
      [0.06, mh * 0.32, mirrorDepth * 0.55],
      [s * 0.015, mh * 0.36, -mirrorDepth * 0.45],
      trimMat,
      0.2,
    );
    mg.add(
      stalk,
      housing,
      buildFilletedPlateMesh(
        `mirror_plane_${side}`,
        [mw * 0.82, mh * 0.76, 0.008],
        [s * (mw * 0.5 + 0.03), mh * 0.5, -mirrorDepth - 0.002],
        mirrorPlaneMat,
        0.22,
      ),
    );
    doorGroup.add(mg);
    registerPart(`mirror_${side}`, mg, 1.8, [piv[0] + s * mw * 0.5, beltY + mh * 0.5, zMirror - mirrorDepth * 0.5], true);

    chassisGroup.add(doorGroup);
    registerPart(`door_${side}`, doorGroup, 22.5, [s * xOut, (ySill + roofY) * 0.5, doorMidZ], true);
    joints.push(
      {
        nodeName: `door_${side}`,
        connectedNodeName: 'Chassis',
        role: s > 0 ? 'door_fl' : 'door_fr',
        kind: 'revolute',
        axis: [0, 1, 0],
        limits: s > 0 ? [-1.18, 0] : [0, 1.18],
        stiffness: 65,
        damping: 14,
        massKg: 22.5,
        breakawayImpulseNs: 2400,
      },
      {
        nodeName: `mirror_${side}`,
        connectedNodeName: doorGroup.name,
        role: 'mirror',
        kind: 'fixed',
        axis: [0, 1, 0],
        limits: [0, 0],
        stiffness: 0,
        damping: 0,
        massKg: 1.8,
        breakawayImpulseNs: 180,
      },
    );

    const glassMesh = makeDoorVerticalGlass(`door_glass_${side}`, glassId, doorId, s, piv);
    if (glassMesh) {
      attachRollDownWindow(doorGroup, side, glassMesh, [s * xOut, (beltY + roofY) * 0.5, doorMidZ], 2);
    }
  }

  // Rear Revolute Doors (`pickup-ext` 4D, `car-4door-trunk`, `suv-4door`)
  if (hasRearRevoluteDoors && planes.zRearDoorRear !== undefined) {
    const doorRearMat = mat('door_rear');
    const zRearDoorFront = planes.zDoorRear - DOOR_SHUT_LINE_M * 0.5;
    const zRearDoorBack = planes.zRearDoorRear;
    const rSpanZ = Math.max(0.28, zRearDoorFront - zRearDoorBack);
    const rMidZ = (zRearDoorFront + zRearDoorBack) * 0.5;
    for (const s of [1, -1] as const) {
      const side = s > 0 ? 'rl' : 'rr';
      const doorId = s > 0 ? 'door_rl' : 'door_rr';
      const glassId = s > 0 ? 'glass_door_rl' : 'glass_door_rr';
      const piv: Vec3 = [s * xOut, ySill, zRearDoorFront];
      const doorGroup = new THREE.Group();
      doorGroup.name = `door_${side}`;
      doorGroup.position.set(piv[0], piv[1], piv[2]);

      const panelMesh = buildHullPanelMesh(`door_panel_${side}`, doorId, doorRearMat, piv);
      if (panelMesh) doorGroup.add(panelMesh);
      doorGroup.add(
        boxMesh(
          `door_rub_${side}`,
          [0.014, 0.038, Math.max(0.2, rSpanZ - 0.06)],
          [s * (xOutAt(rMidZ, rubY) + 0.005) - piv[0], rubY - piv[1], rMidZ - piv[2]],
          trimMat,
        ),
      );
      const handle = boxMesh(
        `door_handle_${side}`,
        [0.022, 0.044, 0.12],
        [s * 0.018, beltY - 0.045 - piv[1], zRearDoorBack + 0.10 - piv[2]],
        trimMat,
      );
      handle.add(makeEmpty(`IK_DoorHandle_${side.toUpperCase()}`, [s > 0 ? 0.052 : -0.052, 0, 0]));
      doorGroup.add(handle);

      chassisGroup.add(doorGroup);
      registerPart(`door_${side}`, doorGroup, 19.5, [s * xOut, (ySill + roofY) * 0.5, rMidZ], true);
      joints.push({
        nodeName: `door_${side}`,
        connectedNodeName: 'Chassis',
        role: s > 0 ? 'door_rl' : 'door_rr',
        kind: 'revolute',
        axis: [0, 1, 0],
        limits: s > 0 ? [-1.18, 0] : [0, 1.18],
        stiffness: 65,
        damping: 14,
        massKg: 19.5,
        breakawayImpulseNs: 2400,
      });

      const glassMesh = makeDoorVerticalGlass(`door_glass_${side}`, glassId, doorId, s, piv);
      if (glassMesh) {
        attachRollDownWindow(doorGroup, side, glassMesh, [s * xOut, (beltY + roofY) * 0.5, rMidZ], 2);
      }
    }
  } else if (isMinivan && planes.zRearDoorRear !== undefined) {
    // Minivan 2-stage sliding doors: `slide_carrier_l/r` outboard pop-out (0..0.09 m), then `door_slide_l/r` rearward slide!
    const doorSlideMat = mat('door_slide');
    const zSlideFront = planes.zDoorRear - DOOR_SHUT_LINE_M * 0.5;
    const zSlideBack = planes.zRearDoorRear;
    const slideSpanZ = Math.max(0.42, zSlideFront - zSlideBack);
    const slideMidZ = (zSlideFront + zSlideBack) * 0.5;
    const slideTravel = r3(Math.max(0.55, slideSpanZ * 0.88));
    for (const s of [1, -1] as const) {
      const side = s > 0 ? 'l' : 'r';
      const doorId = s > 0 ? 'door_rl' : 'door_rr';
      const glassId = s > 0 ? 'glass_door_rl' : 'glass_door_rr';
      const carrierName = `slide_carrier_${side}`;
      const slideName = `door_slide_${side}`;
      const carrierPiv: Vec3 = [s * xOut, (ySill + beltY) * 0.5, zSlideBack];

      const carrierGroup = new THREE.Group();
      carrierGroup.name = carrierName;
      carrierGroup.position.set(carrierPiv[0], carrierPiv[1], carrierPiv[2]);
      carrierGroup.add(boxMesh(`${carrierName}_rail`, [0.036, 0.045, 0.14], [-s * 0.018, 0, 0], trimMat));

      const doorGroup = new THREE.Group();
      doorGroup.name = slideName;
      const panelMesh = buildHullPanelMesh(`door_slide_panel_${side}`, doorId, doorSlideMat, carrierPiv);
      if (panelMesh) doorGroup.add(panelMesh);
      doorGroup.add(
        boxMesh(
          `door_rub_slide_${side}`,
          [0.014, 0.038, Math.max(0.24, slideSpanZ - 0.06)],
          [s * (xOutAt(slideMidZ, rubY) + 0.005) - carrierPiv[0], rubY - carrierPiv[1], slideMidZ - carrierPiv[2]],
          trimMat,
        ),
      );
      const handle = boxMesh(
        `door_handle_slide_${side}`,
        [0.022, 0.044, 0.12],
        [s * 0.018, beltY - 0.045 - carrierPiv[1], zSlideFront - 0.10 - carrierPiv[2]],
        trimMat,
      );
      handle.add(makeEmpty(`IK_DoorHandle_SLIDE_${side.toUpperCase()}`, [s > 0 ? 0.052 : -0.052, 0, 0]));
      doorGroup.add(handle);
      carrierGroup.add(doorGroup);
      chassisGroup.add(carrierGroup);

      registerPart(carrierName, carrierGroup, 3, carrierPiv, true);
      registerPart(slideName, doorGroup, 24, [s * xOut, (ySill + roofY) * 0.5, slideMidZ], true);
      joints.push(
        {
          nodeName: carrierName,
          connectedNodeName: 'Chassis',
          role: 'static_part',
          kind: 'prismatic',
          axis: [s, 0, 0],
          limits: [0, 0.09],
          stiffness: 90,
          damping: 18,
          massKg: 3,
          breakawayImpulseNs: 2200,
        },
        {
          nodeName: slideName,
          connectedNodeName: carrierName,
          role: s > 0 ? 'door_slide_l' : 'door_slide_r',
          kind: 'prismatic',
          axis: [0, 0, -1],
          limits: [0, slideTravel],
          stiffness: 65,
          damping: 14,
          massKg: 24,
          breakawayImpulseNs: 2400,
        },
      );

      const glassMesh = makeDoorVerticalGlass(`door_slide_glass_${side}`, glassId, doorId, s, carrierPiv);
      if (glassMesh) {
        attachRollDownWindow(doorGroup, `slide_${side}`, glassMesh, [s * xOut, (beltY + roofY) * 0.5, slideMidZ], 2);
      }
    }
  }

  // ============================================================================
  // 4. REAR QUARTERS / PICKUP BED + ORANGE TUB / TAILGATE / TRUNK / LIFTGATE
  // ============================================================================
  const rearMidZ = (planes.zCabBack + planes.zRear) * 0.5;
  if (isPickup) {
    const bedMat = mat('bed_quarter');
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
        boxMesh(
          `bed_rub_${s > 0 ? 'l' : 'r'}`,
          [0.014, 0.036, Math.min(bedSpanZ, Math.max(0.2, planes.zCabBack - (axlesZ[axlesZ.length - 1] + wheelR + 0.08)))],
          [s * (xOutAt(bedRubZ, rubY) + 0.005), rubY, (planes.zCabBack + axlesZ[axlesZ.length - 1] + wheelR + 0.06) * 0.5],
          trimMat,
        ),
      );
    }
    chassisGroup.add(truckbed);
    registerPart('truckbed', truckbed, r3(spec.baseMassKg * 0.11), [0, (ySill + beltY) * 0.5, rearMidZ]);

    const cornerMat = mat('grille');
    for (const s of [1, -1] as const) {
      const name = s > 0 ? 'lime_corner_l' : 'lime_corner_r';
      const panelId = s > 0 ? 'tail_corner_l' : 'tail_corner_r';
      const corner = buildHullPanelMesh(name, panelId, cornerMat);
      if (corner) {
        chassisGroup.add(corner);
        registerPart(name, corner, 3, [s * xTailOut, (ySill + yRearBelt) * 0.5, planes.zRear + 0.05]);
      }
    }

    const tubGroup = buildIndexedBedTubMesh(indexedHull, mat('bed_inner'));
    chassisGroup.add(tubGroup);
    registerPart('bed_tub', tubGroup, 18, [0, frame.bedFloorY, (planes.zCabBack + frame.zRearTop) * 0.5]);

    const tgPiv: Vec3 = [0, ySill, planes.zRear];
    const tgGroup = new THREE.Group();
    tgGroup.name = 'tailgate';
    tgGroup.position.set(tgPiv[0], tgPiv[1], tgPiv[2]);
    const tgMesh = buildHullPanelMesh('tailgate_panel', 'tailgate', mat('tailgate'), tgPiv);
    if (tgMesh) tgGroup.add(tgMesh);
    tgGroup.add(
      buildFilletedPlateMesh(
        'tailgate_latch',
        [0.18, 0.036, 0.016],
        [0, yRearBelt - 0.075 - tgPiv[1], zRearTop - tgPiv[2] - 0.008],
        trimMat,
        0.28,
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
    const rqMat = mat(isMinivan ? 'cab_back' : 'bed_quarter');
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
      const cornerMat = mat('bed_quarter');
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
      const lgPanel = buildHullPanelMesh('liftgate_panel', 'liftgate', mat('trunk'), liftgatePiv);
      if (lgPanel) liftgateGroup.add(lgPanel);
      const lgGlass = buildInsetHullGlassMesh('liftgate_glass', 'backlight', liftgatePiv);
      if (lgGlass) liftgateGroup.add(lgGlass);
      liftgateGroup.add(
        buildFilletedPlateMesh(
          'liftgate_latch',
          [0.22, 0.036, 0.018],
          [0, yRearBelt - 0.06 - liftgatePiv[1], zRearTop - liftgatePiv[2] - 0.008],
          trimMat,
          0.28,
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
      const trunkLid = buildHullPanelMesh('trunk_lid', 'trunk', mat('trunk'), trunkPiv);
      if (trunkLid) trunkGroup.add(trunkLid);
      const rearPanel = buildHullPanelMesh('trunk_rear_cap', 'tailgate', mat('trunk'), trunkPiv);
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

  const xRearBumpBot = xOutAt(zRear, yRearBumpBot);
  const xRearBumpTop = xOutAt(zRear, yRearBumpTop);
  const rearBumpPivot: Vec3 = [0, (yRearBumpBot + yRearBumpTop) * 0.5, zRear];
  const bumperRear = new THREE.Group();
  bumperRear.name = 'bumper_rear';
  bumperRear.position.set(rearBumpPivot[0], rearBumpPivot[1], rearBumpPivot[2]);
  bumperRear.add(
    buildLoftedCenterSolid(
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
      mat('bumper_rear')
    ),
    makeEmpty('Socket_TowHitch', [0, floorY + 0.04 - rearBumpPivot[1], -0.12])
  );
  const rearBumpMassKg = r3(16 * THREE.MathUtils.clamp(bumpWidthScale, 0.78, 1.35));
  const rearBumpBreakNs = Math.round(THREE.MathUtils.clamp(1980 * bumpImpulseScale, 1800, 2350));
  const rearBumpColSize: [number, number, number] = [
    r3(W + flareExtraW),
    r3(Math.max(0.12, yRearBumpTop - floorY)),
    r3(bumperDepthM),
  ];
  chassisGroup.add(bumperRear);
  chassisGroup.add(makeEmpty('Socket_Bumper_Rear', rearBumpPivot));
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

  const tlMat = makeMat('Mat_Taillight', 0xdc2626, flat, { emissive: 0xef4444, roughness: 0.25 });
  // Taillights sit on the upper rear corner pillars below yRearBelt, conformed to the raked tail plane.
  const tlH = Math.min(0.22, Math.max(0.09, yRearBelt - yRearBumpTop - 2 * U));
  const tlW = Math.max(0.04, xTailOut - xSeamRear - 0.01);
  const tlX = (xSeamRear + xTailOut) * 0.5;
  const tlDepth = U;
  const tlMidY = yRearBelt - tlH * 0.5 - U;
  const tlFrac = THREE.MathUtils.clamp((tlMidY - ySill) / Math.max(0.05, yRearBelt - ySill), 0, 1);
  const tlZ = zRear + (zRearTop - zRear) * tlFrac;
  for (const s of [-1, 1] as const) {
    const side = s > 0 ? 'rl' : 'rr';
    const tl = buildFilletedPlateMesh(`taillight_${side}`, [tlW, tlH, tlDepth], [s * tlX, tlMidY, tlZ - tlDepth * 0.5], tlMat, 0.22);
    tl.add(makeEmpty(`Socket_Taillight_${side.toUpperCase()}`, [0, 0, -tlDepth * 0.5]));
    chassisGroup.add(tl);
    registerPart(tl.name, tl, 1.5, [s * tlX, tlMidY, tlZ - tlDepth * 0.5]);
  }

  const exhaustMat = mat('exhaust');
  const exhaustStartZ = zCowl;
  const exhaustEndZ = zRear - 0.05;
  const exhaustLen = Math.max(0.6, exhaustStartZ - exhaustEndZ);
  const exhaustMidZ = (exhaustStartZ + exhaustEndZ) * 0.5;
  const exhaustY = floorY - 0.03;
  for (const s of (loadout.dualExhaust ? [-1, 1] : [-1]) as (1 | -1)[]) {
    const eName = s > 0 ? 'exhaust_l' : 'exhaust_r';
    const exX = s * Math.min(halfW * 0.42, xWellIn - 0.08);
    const pipe = new THREE.Mesh(flatGeo(new THREE.CylinderGeometry(0.026, 0.03, exhaustLen, 8)), exhaustMat);
    pipe.rotation.x = Math.PI / 2;
    pipe.name = eName;
    pipe.position.set(exX, exhaustY, exhaustMidZ);
    pipe.add(makeEmpty(`Socket_Exhaust_${s > 0 ? 'L' : 'R'}`, [0, -exhaustLen * 0.5, 0]));
    chassisGroup.add(pipe);
    registerPart(eName, pipe, 6, [exX, exhaustY, exhaustMidZ]);
  }

  // Interior Cabin + Pedals + KHR IK Anchors
  const dashMat = mat('interior_dash'), seatMat = mat('interior_seat'), steerMat = mat('interior_wheel');
  const dashDepth = VEHICLE_GAUGE.dashboardDepthM;
  const dashHeight = VEHICLE_GAUGE.dashboardHeightM;
  const dashZ = firewallCabFaceZ - dashDepth * 0.5;
  const dashW = xBulkTop * 2;
  const dashY = beltY - dashHeight * 0.5;
  const dash = buildLoftedCenterSolid(
    'dashboard',
    { z: firewallCabFaceZ - dashDepth, yBot: beltY - dashHeight + 0.02, yTop: beltY - 0.015, halfWBot: dashW * 0.48, halfWTop: dashW * 0.45 },
    { z: firewallCabFaceZ, yBot: beltY - dashHeight, yTop: beltY, halfWBot: dashW * 0.5, halfWTop: dashW * 0.48 },
    dashMat,
  );
  chassisGroup.add(dash);
  registerPart('dashboard', dash, 14, [0, dashY, dashZ]);

  const rv = new THREE.Group();
  rv.name = 'mirror_rearview';
  const rvDrop = 0.09;
  rv.position.set(0, roofY - rvDrop, zRoofFront - 0.04);
  const rvHousingH = 0.055;
  const rvStemBot = rvHousingH * 0.5;
  const rvStemTop = rvDrop - wallT;
  const rvStemH = Math.max(0.02, rvStemTop - rvStemBot);
  const rvPlane = boxMesh('mirror_rearview_plane', [0.18, 0.045, 0.006], [0, 0, -0.0155], mirrorPlaneMat);
  rv.add(
    boxMesh('mirror_rearview_body', [0.2, rvHousingH, 0.025], [0, 0, 0], trimMat),
    rvPlane,
    boxMesh('mirror_rearview_stem', [0.014, rvStemH, 0.014], [0, rvStemBot + rvStemH * 0.5, 0], trimMat),
    boxMesh('mirror_rearview_mount', [0.042, 0.008, 0.032], [0, rvStemTop - 0.004, 0], trimMat),
  );
  chassisGroup.add(rv);
  registerPart('mirror_rearview', rv, 0.3, [0, roofY - 0.09, zRoofFront - 0.04]);

  const driverX = Math.min(W * 0.21, Math.max(0.16, xWellIn - 0.16));
  const steerZ = dashZ - 0.2, steerY = beltY - 0.04;
  const steerTiltX = 0.38;
  const steerPivot = new THREE.Group();
  steerPivot.name = 'steering_wheel';
  steerPivot.position.set(driverX, steerY, steerZ);
  steerPivot.rotation.x = steerTiltX;
  const rimMesh = new THREE.Mesh(flatGeo(new THREE.TorusGeometry(0.16, 0.022, 6, 12)), steerMat);
  rimMesh.name = 'steering_wheel_rim';
  const colShaft = new THREE.Mesh(flatGeo(new THREE.CylinderGeometry(0.02, 0.024, 0.22, 6)), trimMat);
  colShaft.name = 'steering_wheel_column';
  colShaft.rotation.x = Math.PI / 2;
  colShaft.position.z = 0.11;
  steerPivot.add(
    rimMesh,
    colShaft,
    boxMesh('steering_wheel_spoke', [0.3, 0.026, 0.02], [0, 0, 0], dashMat),
    makeEmpty('IK_Hand_Steer_L', [0.155, 0.03, 0]),
    makeEmpty('IK_Hand_Steer_R', [-0.155, 0.03, 0])
  );
  chassisGroup.add(steerPivot);
  registerPart('steering_wheel', steerPivot, 2.5, [driverX, steerY, steerZ]);
  const handDy = 0.03 * Math.cos(steerTiltX), handDz = 0.03 * Math.sin(steerTiltX);
  ikDots.push(
    { name: 'IK_Hand_Steer_L', position: [driverX + 0.155, steerY + handDy, steerZ + handDz], color: 0x38bdf8 },
    { name: 'IK_Hand_Steer_R', position: [driverX - 0.155, steerY + handDy, steerZ + handDz], color: 0x38bdf8 }
  );

  // Driver Pedals (`pedals` + real under-dash pivot arms + Foot IK anchors)
  const pedalZ = dashZ - 0.04;
  const pedalY = floorInnerTopY + 0.08;
  const pedalMountY = Math.max(pedalY + 0.12, dashY - dashHeight * 0.45);
  const pedalMountZ = firewallCabFaceZ - 0.03;
  const pedals = new THREE.Group();
  pedals.name = 'pedals';
  const addPedalAssembly = (name: string, px: number, py: number, pz: number, w: number, h: number) => {
    const pad = boxMesh(name, [w, h, 0.018], [px, py, pz], trimMat);
    pad.rotation.x = -0.45;
    const dy = pedalMountY - py;
    const dz = pedalMountZ - pz;
    const armLen = Math.hypot(dy, dz);
    const arm = boxMesh(`${name}_arm`, [0.014, armLen, 0.014], [px, (py + pedalMountY) * 0.5, (pz + pedalMountZ) * 0.5], trimMat);
    arm.rotation.x = Math.atan2(dz, dy);
    pedals.add(pad, arm);
  };
  addPedalAssembly('pedal_throttle', driverX - 0.075, pedalY, pedalZ, 0.055, 0.11);
  addPedalAssembly('pedal_brake', driverX + 0.045, pedalY + 0.015, pedalZ - 0.015, 0.085, 0.075);
  pedals.add(
    boxMesh('pedal_bracket', [0.18, 0.024, 0.04], [driverX - 0.015, pedalMountY, pedalMountZ], trimMat),
    makeEmpty('IK_Foot_R', [driverX - 0.075, pedalY, pedalZ - 0.02]),
    makeEmpty('IK_Foot_L', [driverX + 0.045, pedalY + 0.015, pedalZ - 0.03])
  );
  chassisGroup.add(pedals);
  registerPart('pedals', pedals, 1.5, [driverX, pedalY, pedalZ]);
  ikDots.push(
    { name: 'IK_Foot_R', position: [driverX - 0.075, pedalY, pedalZ - 0.02], color: 0x4ade80 },
    { name: 'IK_Foot_L', position: [driverX + 0.045, pedalY + 0.015, pedalZ - 0.03], color: 0x4ade80 }
  );

  const shifterZ = dashZ - 0.28;
  const shifterBaseY = floorY + floorT;
  const shifterPivot = new THREE.Group();
  shifterPivot.name = 'shifter';
  shifterPivot.position.set(0, shifterBaseY, shifterZ);
  const shifterBoot = boxMesh('shifter_boot', [0.11, 0.06, 0.14], [0, 0.03, 0], dashMat);
  const stick = new THREE.Mesh(flatGeo(new THREE.CylinderGeometry(0.011, 0.014, 0.32, 6)), trimMat);
  stick.name = 'shifter_stick';
  stick.position.y = 0.20;
  const knob = new THREE.Mesh(new THREE.OctahedronGeometry(0.03, 0), steerMat);
  knob.name = 'shifter_knob';
  knob.position.y = 0.37;
  shifterPivot.add(shifterBoot, stick, knob, makeEmpty('IK_Hand_Shifter', [0, 0.38, 0]));
  chassisGroup.add(shifterPivot);
  registerPart('shifter', shifterPivot, 1.2, [0, shifterBaseY + 0.2, shifterZ]);
  ikDots.push({ name: 'IK_Hand_Shifter', position: [0, shifterBaseY + 0.38, shifterZ], color: 0xf59e0b });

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
    buildExtrudedShapeMesh(
      name,
      createShapeFromContours2D(
        filletPolygon2D(
          [
            [-cushionD * 0.5, -cushionH * 0.5],
            [cushionD * 0.5, -cushionH * 0.42],
            [cushionD * 0.5, cushionH * 0.52],
            [-cushionD * 0.5, cushionH * 0.42],
          ],
          0.022,
          2,
        ),
        [],
      ),
      makePlaneBasis3D([xCenter - w * 0.5, yCenter, zCenter], [0, 0, 1], [0, 1, 0]),
      w,
      seatMat,
    );
  const buildSeatBackMesh = (name: string, w: number, xCenter: number, yBot: number, zCenter: number) =>
    buildExtrudedShapeMesh(
      name,
      createShapeFromContours2D(
        filletPolygon2D(
          [
            [-0.052, 0],
            [0.048, 0],
            [0.022, backH],
            [-0.068, backH],
          ],
          0.02,
          2,
        ),
        [],
      ),
      makePlaneBasis3D([xCenter - w * 0.5, yBot, zCenter], [0, 0, 1], [0, 1, 0]),
      w,
      seatMat,
    );
  if (loadout.seatStyle === 'bench') {
    const bench = new THREE.Group();
    bench.name = 'seat_bench';
    bench.add(
      buildFilletedPlateMesh('seat_bench_pedestal', [seatSpanW * VEHICLE_GAUGE.seatPedestalWidthFraction, pedestalH, pedestalD], [0, pedestalCenterY, seatZ], seatMat, 0.12),
      buildSeatCushionMesh('seat_bench_cushion', seatSpanW, 0, seatY, seatZ),
      buildSeatBackMesh('seat_bench_back', Math.max(0.3, seatSpanW - 0.02), 0, seatY + 0.04, seatZ - 0.17),
      makeEmpty('IK_Hips_Driver', [driverX, seatY + cushionH, seatZ]),
      makeEmpty('IK_Hips_Passenger', [-driverX, seatY + cushionH, seatZ])
    );
    chassisGroup.add(bench);
    registerPart('seat_bench', bench, 32, [0, seatY + 0.2, seatZ]);
  } else {
    const headH = Math.min(0.13, Math.max(0.08, maxHeadRoom - backH - 0.04));
    const bucketW = Math.min(0.42, seatSpanW * 0.45);
    const sxAbs = Math.min(driverX, seatSpanW * 0.5 - bucketW * 0.5);
    for (const s of [-1, 1] as const) {
      const sName = s > 0 ? 'seat_fl' : 'seat_fr', sx = s * sxAbs;
      const sg = new THREE.Group();
      sg.name = sName;
      sg.add(
        buildFilletedPlateMesh(`${sName}_pedestal`, [bucketW * VEHICLE_GAUGE.seatPedestalWidthFraction, pedestalH, pedestalD], [sx, pedestalCenterY, seatZ], seatMat, 0.12),
        buildSeatCushionMesh(`${sName}_base`, bucketW, sx, seatY, seatZ),
        buildSeatBackMesh(`${sName}_back`, bucketW - 0.02, sx, seatY + 0.04, seatZ - 0.16),
        buildFilletedPlateMesh(`${sName}_headrest`, [Math.min(0.22, bucketW * 0.6), headH, 0.075], [sx, seatY + 0.06 + backH + headH * 0.5, seatZ - 0.21], seatMat, 0.26),
        makeEmpty(s > 0 ? 'IK_Hips_Driver' : 'IK_Hips_Passenger', [sx, seatY + cushionH, seatZ])
      );
      chassisGroup.add(sg);
      registerPart(sName, sg, 18, [sx, seatY + 0.24, seatZ]);
    }
  }
  ikDots.push(
    { name: 'IK_Hips_Driver', position: [driverX, seatY + 0.11, seatZ], color: 0xe879f9 },
    { name: 'IK_Hips_Passenger', position: [-driverX, seatY + 0.11, seatZ], color: 0xe879f9 }
  );

  // Rear bench seat on sedans/minivans when cabin length accommodates a second row
  const rearSeatZ = zCabBack + 0.38;
  if (!isPickup && seatZ - rearSeatZ >= 0.52) {
    const rearBench = new THREE.Group();
    rearBench.name = 'seat_rear_bench';
    rearBench.add(
      buildFilletedPlateMesh('seat_rear_pedestal', [seatSpanW * 0.72, pedestalH, pedestalD], [0, pedestalCenterY, rearSeatZ], seatMat, 0.12),
      buildSeatCushionMesh('seat_rear_cushion', seatSpanW, 0, seatY, rearSeatZ),
      buildSeatBackMesh('seat_rear_back', Math.max(0.3, seatSpanW - 0.02), 0, seatY + 0.04, rearSeatZ - 0.17),
      makeEmpty('IK_Hips_Rear_L', [driverX, seatY + cushionH, rearSeatZ]),
      makeEmpty('IK_Hips_Rear_R', [-driverX, seatY + cushionH, rearSeatZ]),
    );
    chassisGroup.add(rearBench);
    registerPart('seat_rear_bench', rearBench, 26, [0, seatY + 0.2, rearSeatZ]);
    ikDots.push(
      { name: 'IK_Hips_Rear_L', position: [driverX, seatY + cushionH, rearSeatZ], color: 0xe879f9 },
      { name: 'IK_Hips_Rear_R', position: [-driverX, seatY + cushionH, rearSeatZ], color: 0xe879f9 },
    );
  }

  // ============================================================================
  // 6. WHEELS, PROPELLERS, MASS INERTIA, & COMPOUND KHR CHASSIS COLLIDERS
  // ============================================================================
  root.updateMatrixWorld(true);
  const mass = computeCompositeMass(massBuckets.map(({ item, node }) => {
    const center = volumeCentroid(node, root);
    return center ? { ...item, center } : item;
  }));
  const wheels: EcctrlWheelMeta[] = [];

  for (let a = 0; a < axlesZ.length; a++) {
    const az = axlesZ[a];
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
      const wheelGroup = buildWheelPuckGroup(loadout.wheelPuck, s, wName, flat);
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
        ? mat('thruster')
        : makeMat('Mat_thruster', 0x272a30, flat, { roughness: 0.34, metalness: 0.68 });
    const boostY = THREE.MathUtils.clamp(
      mass.centerOfMass[1],
      Math.max(yRearBumpTop + 0.05, floorY + 0.17),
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
      const duct = new THREE.Mesh(flatGeo(new THREE.CylinderGeometry(0.11, 0.16, 0.34, 10)), tMat);
      duct.name = `${tc.name}_duct`;
      tg.add(duct);
      tg.add(boxMesh(`${tc.name}_blade`, [0.54, 0.02, 0.08], [0, 0.19, 0], dashMat));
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

  const colBotY = floorY;
  const fullBodyColW = r3(W * 0.96 + flareExtraW);
  const coreFrontZ = Math.min(zFront - 0.12, axlesZ[0] + wheelR * 0.55);
  const coreRearZ = Math.max(zRear + 0.12, axlesZ[axlesZ.length - 1] - wheelR * 0.55);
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

  if (isPickup) {
    const railOuterX = xOut + flarePerSideM;
    const railW = Math.max(0.1, railOuterX - xSeam + 0.04);
    const railH = Math.max(0.16, beltY - bedFloorY);
    const bedSpan = Math.max(0.3, zCabBack - zRear);
    const bedCenterZ = r3(zRear + bedSpan * 0.5);
    chassisColliders.push(
      {
        name: 'Chassis_Col_BedFloor',
        size: [fullBodyColW, r3(floorT), r3(bedSpan)],
        center: [0, r3(floorY + floorT * 0.5), bedCenterZ],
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
      }
    );
  } else {
    const trunkTopY = beltY - wallT;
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
    root,
    chassisGroup,
    partsByName,
    joints,
    wheels,
    thrusters,
    mass,
    engineHp: tuned.engineHp,
    chassisBoxSize: [fullBodyColW, r3(roofY - colBotY), r3(L + bumperDepthM * 2)],
    chassisBoxCenter: [0, r3((roofY + colBotY) * 0.5), 0],
    chassisColliders,
    ikDots,
    carConfig: tuned.carConfig,
    dispose: () => disposeObjectTree(root),
  };

  attachCustomShapeParts(built, loadout.customShapes, offsets, flat);
  return built;
}
