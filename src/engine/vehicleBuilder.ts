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
import { buildExtCabTruckSpecOverrides } from './archetypes/pickupTruckExtCab';
import { computeCompositeMass, disposeObjectTree, volumeCentroid, type PartMassItem } from './massInertia';
import {
  buildLoftedCenterSolid,
  buildMiteredQuadFrame,
  buildQuadShellGeometry,
  computeUnitFaceNormal,
  buildQuadShellMesh,
  buildSharedShellOffsetMap,
  mirrorFacesX,
  translateFaces,
  tryMiteredQuadFrame,
  type ShellFace,
  type Vec3,
} from './cadLoft';
import {
  buildExtrudedShapeMesh,
  createShapeFromContours2D,
  extrudeCoplanarPolygon3D,
  filletPolygon2D,
  makePlaneBasis3D,
  triangulateCoplanarShapeToFaces3D,
  type Vec2,
} from './shapeCad';
import { applyKolmogorovTuneToRig } from './kolmogorovTune';
import { buildWheelPuckGroup } from './wheelMaker';
import { buildPickupTruck2Door } from './archetypes/pickupTruck2Door';
import { HULL_GLASS_IDS, buildIndexedHull, buildPanelSolid, panelSolidToGeometry, type HullPanelId, type IndexedHull } from './indexedHull';
import { DEFAULT_TRUCK_SPEC, type TruckSpec } from './truckSpec';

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
    makePlaneBasis3D([pos[0], pos[1], pos[2] - d * 0.5], [1, 0, 0], [0, 1, 0]),
    d,
    mat,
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

/**
 * Builds a left-side (`+X` outward) planar body skin over `[zStart..zEnd]` via `THREE.Shape` +
 * `ShapeUtils.triangulateShape` (`triangulateCoplanarShapeToFaces3D`), preserving exact arch cutout
 * vertices and exact boundary `topZStops` without slicing redundant vertical columns across the panel.
 */
function buildSideSkinShapeFacesWithArches(
  zStart: number,
  zEnd: number,
  yBotAt: (z: number) => number,
  yTopAt: (z: number) => number,
  xAt: (z: number, y: number) => number,
  arches: readonly ArchSpan[],
  zBodyMin: number,
  zBodyMax: number,
  topExtraZStops: readonly number[] = [],
  zTopStart = zStart
): ShellFace[] {
  if (zEnd - zStart < 1e-4) return [];
  const masterPts = buildMasterArchPolyline(zBodyMin, zBodyMax, arches, yBotAt);
  const botStops = slicePolylineStops(masterPts, zStart, zEnd);

  const topZRaw = [zTopStart, ...topExtraZStops.filter((z) => z > zTopStart + 1e-4 && z < zEnd - 1e-4), zEnd].sort((a, b) => a - b);
  const topZ: number[] = [];
  for (const z of topZRaw) {
    if (topZ.length === 0 || z - topZ[topZ.length - 1] > 1e-4) topZ.push(z);
  }

  // CCW outer loop viewed from +X: bottom edge zEnd -> zStart, then top edge zTopStart -> zEnd
  const loop3D: Vec3[] = [];
  for (let i = botStops.length - 1; i >= 0; i--) {
    const s = botStops[i];
    const yt = yTopAt(s.z);
    const yb = Math.min(s.y, yt - U);
    loop3D.push([xAt(s.z, yb), yb, s.z]);
  }
  for (let i = 0; i < topZ.length; i++) {
    const z = topZ[i];
    const yt = yTopAt(z);
    loop3D.push([xAt(z, yt), yt, z]);
  }

  return triangulateCoplanarShapeToFaces3D(loop3D, [], [1, 0, 0]);
}

/**
 * True in-plane window frame built via `THREE.Shape` outer contour + `THREE.Path` inner glass hole.
 */
function buildSymmetricWindowFrame(
  xBot: number,
  yBot: number,
  zBot: number,
  xTop: number,
  yTop: number,
  zTop: number,
  frameW: number,
  rearFacing: boolean
): { frameFaces: ShellFace[]; glassFace: ShellFace } {
  const O0: Vec3 = rearFacing ? [xBot, yBot, zBot] : [-xBot, yBot, zBot];
  const O1: Vec3 = rearFacing ? [-xBot, yBot, zBot] : [xBot, yBot, zBot];
  const O2: Vec3 = rearFacing ? [-xTop, yTop, zTop] : [xTop, yTop, zTop];
  const O3: Vec3 = rearFacing ? [xTop, yTop, zTop] : [-xTop, yTop, zTop];
  const { frameFaces, innerQuad } = buildMiteredQuadFrame(O0, O1, O2, O3, frameW);
  return { frameFaces, glassFace: innerQuad };
}

/** Dropped pickup backlight with explicit zero-T-junction mitered quads on the backlight plane. */
function buildPickupRearWindowFrame(
  xBot: number,
  sideBottomY: number,
  droppedBottomY: number,
  zBot: number,
  xTop: number,
  yTop: number,
  zTop: number,
  frameW: number
): { frameFaces: ShellFace[]; glassFace: ShellFace } {
  const dySpan = Math.max(1e-4, yTop - sideBottomY);
  const zDrop = zBot + ((droppedBottomY - sideBottomY) * (zTop - zBot)) / dySpan;
  const base = buildSymmetricWindowFrame(xBot, droppedBottomY, zDrop, xTop, yTop, zTop, frameW, true);
  if (base.glassFace.length !== 4) return base;
  const [I0, I1, I2, I3] = base.glassFace;
  const O_RB: Vec3 = [xBot, sideBottomY, zBot];
  const O_RD: Vec3 = [I0[0], droppedBottomY, zDrop];
  const O_LD: Vec3 = [I1[0], droppedBottomY, zDrop];
  const O_LB: Vec3 = [-xBot, sideBottomY, zBot];
  const O_LT: Vec3 = [-xTop, yTop, zTop];
  const O_RT: Vec3 = [xTop, yTop, zTop];
  return {
    frameFaces: [
      [O_RD, O_LD, I1, I0],
      [O_LD, O_LB, I1],
      [O_LB, O_LT, I2, I1],
      [O_LT, O_RT, I3, I2],
      [O_RT, O_RB, I0, I3],
      [O_RB, O_RD, I0],
    ],
    glassFace: base.glassFace,
  };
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

function resolvePickupTruckSpec(spec: ArchetypeSpec, loadout: VehicleLoadout): TruckSpec {
  const wheelbaseScale = loadout.wheelbaseScale;
  const trackScale = loadout.trackScale;
  const ext = loadout.archetype === 'pickup-ext';
  return {
    ...DEFAULT_TRUCK_SPEC,
    ...(ext ? buildExtCabTruckSpecOverrides(!!loadout.fourDoor) : {}),
    lengthM: spec.lengthM * wheelbaseScale,
    widthM: spec.widthM * trackScale,
    chassisBottomY: spec.chassisBottomY,
    beltlineY: spec.beltlineY,
    roofY: spec.roofY,
    hoodLenM: spec.hoodLenM * wheelbaseScale,
    cabLenM: spec.cabLenM * wheelbaseScale,
    bedLenM: spec.rearLenM * wheelbaseScale,
    tailCornerLenM: DEFAULT_TRUCK_SPEC.tailCornerLenM * wheelbaseScale,
    hoodSlopeDeg: spec.hoodSlopeDeg,
    windshieldDeg: spec.windshieldDeg,
    backlightDeg: spec.backlightDeg,
    tumblehomeDeg: spec.tumblehomeDeg,
    approachDeg: spec.approachDeg,
    departureDeg: spec.departureDeg,
    noseTaperRatio: spec.noseTaperRatio,
    tailTaperRatio: spec.tailTaperRatio,
    rockerTuckM: spec.rockerTuckM,
    tailgateRakeDeg: spec.tailRakeDeg,
    frontAxleZ: spec.axleZList[0] * wheelbaseScale,
    rearAxleZ: spec.axleZList[spec.axleZList.length - 1] * wheelbaseScale,
    panelThicknessM: VEHICLE_GAUGE.bodyPanelThicknessM,
    baseMassKg: spec.baseMassKg,
    engineHp: spec.engineHp,
  };
}

export interface BuildVehicleOptions {
  useIndexedHull?: boolean;
  hullLod?: number;
}

export function buildProceduralVehicle(
  loadout: VehicleLoadout,
  offsets: PartOffsetMap = {},
  options: BuildVehicleOptions = {}
): BuiltVehicleRig {
  const spec = resolveArchetypeSpec(loadout);

  const flat = loadout.finish === 'kolmo-flat';
  const glossy = loadout.finish === 'factory-gloss';
  const coated = loadout.finish === 'cad-harlequin' || glossy;
  const bodyRough = glossy ? 0.24 : loadout.finish === 'matte-primer' ? 0.84 : loadout.finish === 'kolmo-flat' ? 0.72 : 0.38;
  const bodyMetal = glossy ? 0.44 : loadout.finish === 'cad-harlequin' ? 0.18 : 0.12;
  const bodyClearcoat = glossy ? 0.58 : coated ? 0.34 : 0;

  const g = buildStationGrid(spec, loadout);
  const {
    L, W, halfW, wheelR, wheelW, liftY, floorY, ySill, beltY, yNoseBelt, roofY,
    zFront, zCowl, zRoofFront, zRoofRear, zCabBack, zRear,
    xOut, xSill, xNoseOut, xTailOut, xSeam, xSeamFront, xSeamRear, xRoofOut, xRoofIn, xWellIn,
    yRearBelt, zRearTop, wallT,
    axlesZ, hubY, sag, frontArch, rearArches, yBeltAtFrontClip, yBeltAtRearClip, xSeamAt, xOutAt, xOutAtY,
  } = g;

  const basePickupSpec = resolvePickupTruckSpec(spec, loadout);
  const pickupSpec: TruckSpec = {
    ...basePickupSpec,
    frontAxleZ: axlesZ[0],
    rearAxleZ: axlesZ[axlesZ.length - 1],
  };
  const pickupHullOptions = {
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
      };
  const pickup = isPickupArchetype(spec.id) ? buildPickupTruck2Door(pickupSpec, pickupHullOptions) : null;
  const indexedHull =
    pickup && options.useIndexedHull
      ? buildIndexedHull(pickupSpec, { ...pickupHullOptions, lod: options.hullLod ?? 1 })
      : null;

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
  const glassMat = makeMat('Mat_Glass', 0x93c5fd, flat, { roughness: 0.08, metalness: 0.1, transparent: true, opacity: 0.34 });
  const mirrorPlaneMat = makeMat('Mat_MirrorPlane', 0xe2e8f0, flat, { roughness: 0.04, metalness: 0.96 });
  const trimMat = makeMat('Mat_TrimDark', 0x18181b, flat, { roughness: 0.65 });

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

  // ============================================================================
  // 1. UNIFIED 6 CM CHASSIS + CONCENTRIC C12 WHEEL WELLS + INNER STRUCTURAL WALLS
  // ============================================================================
  const chassisMat = mat('chassis');
  const floorT = 0.06;
  const allArches = [frontArch, ...rearArches];

  const underbody = new THREE.Group();
  underbody.name = 'chassis';
  underbody.add(buildUnifiedChassisShell(g, zRear, zFront, floorT, chassisMat));
  // Teal inner structural apron walls rising from the 6 cm floorplate / wheel wells
  // straight up to the underside of the 6 cm front & rear body rails.
  const frontApronFacesL = buildSideSkinShapeFacesWithArches(
    zCowl,
    zFront - wallT,
    () => floorY + floorT,
    (z) => yBeltAtFrontClip(z) - wallT,
    (z) => xSeamAt(z),
    allArches,
    zRear,
    zFront,
  );
  if (frontApronFacesL.length > 0) {
    underbody.add(
      buildQuadShellMesh('chassis_apron_fl', frontApronFacesL, wallT, chassisMat, 'chassis'),
      buildQuadShellMesh('chassis_apron_fr', mirrorFacesX(frontApronFacesL), wallT, chassisMat, 'chassis'),
    );
  }
  if (!isPickupArchetype(spec.id) && zCabBack > zRear + wallT + 1e-4) {
    const rearApronFacesL = buildSideSkinShapeFacesWithArches(
      zRear + wallT,
      zCabBack,
      () => floorY + floorT,
      (z) => yBeltAtRearClip(z) - wallT,
      (z) => xSeamAt(z),
      allArches,
      zRear,
      zFront,
      [],
      Math.max(zRear + wallT, zRearTop),
    );
    if (rearApronFacesL.length > 0) {
      const xLipOuter = Math.max(xSeamRear + 0.002, xOutAt(zRear, ySill) - wallT);
      const yRearLipBot = floorY + floorT;
      const rearLipCapL: ShellFace[] =
        ySill > yRearLipBot + 1e-4 && xLipOuter > xSeamRear + 1e-4
          ? [
              [
                [xLipOuter, yRearLipBot, zRear],
                [xSeamRear, yRearLipBot, zRear],
                [xSeamRear, ySill, zRear],
                [xLipOuter, ySill, zRear],
              ],
            ]
          : [];
      underbody.add(
        buildQuadShellMesh('chassis_apron_rl', rearApronFacesL, wallT, chassisMat, 'chassis'),
        buildQuadShellMesh('chassis_apron_rr', mirrorFacesX(rearApronFacesL), wallT, chassisMat, 'chassis'),
        ...(rearLipCapL.length > 0
          ? [
              buildQuadShellMesh('chassis_lip_rl', rearLipCapL, wallT, chassisMat, 'chassis'),
              buildQuadShellMesh('chassis_lip_rr', mirrorFacesX(rearLipCapL), wallT, chassisMat, 'chassis'),
            ]
          : []),
      );
    }
  }
  chassisGroup.add(underbody);
  registerPart('chassis', underbody, spec.baseMassKg * 0.34, [0, floorY + floorT * 0.5, 0]);

  const floorInnerTopY = floorY + floorT + 0.022;

  // ============================================================================
  // 2. CHAMFERED APPROACH BUMPER + `THREE.Shape` SLOTTED GRILLE BEZEL + HEADLIGHTS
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
      mat('bumper_front')
    )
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
  const fasciaHalfW = Math.max(0.24, pickup?.layout.xSeam ?? xSeamFront);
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
    grilleHoles
  );
  const grilleGroup = new THREE.Group();
  grilleGroup.name = 'grille';
  grilleGroup.add(
    buildExtrudedShapeMesh('grille_bezel', grilleShape, makePlaneBasis3D([0, 0, zFront], [1, 0, 0], [0, 1, 0]), fasciaDepth, mat('grille')),
    boxMesh('grille_radiator_screen', [slotHalfW * 2.02, Math.max(0.04, grilleH - gRim * 1.6), lensT], [0, grilleMidY, zFront - fasciaDepth - lensT * 0.5 - 0.002], trimMat)
  );
  chassisGroup.add(grilleGroup);
  registerPart('grille', grilleGroup, 6, [0, grilleMidY, zFront]);

  const hlMat = makeMat('Mat_Headlight', 0xfefce8, flat, { emissive: 0xfef08a, roughness: 0.2 });
  const amberMat = makeMat('Mat_AmberSignal', 0xf59e0b, flat, { emissive: 0xd97706, roughness: 0.25 });
  for (const s of [-1, 1] as const) {
    const side = s > 0 ? 'fl' : 'fr';
    const hx = s * hlCenterX;
    const pod = new THREE.Group();
    pod.name = `headlight_${side}`;
    const bezel = buildLoftedCenterSolid(
      `hl_bezel_${side}`,
      {
        z: zFront - fasciaDepth,
        yBot: grilleBotY,
        yTop: fasciaTopY,
        halfWBot: hlSpanW * 0.5,
        halfWTop: hlSpanW * 0.48,
      },
      {
        z: zFront,
        yBot: grilleBotY + 0.004,
        yTop: fasciaTopY - 0.004,
        halfWBot: hlSpanW * 0.5,
        halfWTop: hlSpanW * 0.5,
      },
      trimMat,
    );
    bezel.position.x = hx;
    pod.add(
      bezel,
      buildFilletedPlateMesh(`hl_beam_${side}`, [hlSpanW * 0.8, grilleH * 0.38, lensT], [hx, grilleMidY + grilleH * 0.18, zFront + lensT * 0.5 + 0.002], hlMat, 0.25),
      buildFilletedPlateMesh(`hl_amber_${side}`, [hlSpanW * 0.8, grilleH * 0.22, lensT], [hx, grilleMidY - grilleH * 0.22, zFront + lensT * 0.5 + 0.002], amberMat, 0.25),
      makeEmpty(`Socket_Headlight_${side.toUpperCase()}`, [hx, grilleMidY, zFront + lensT])
    );
    chassisGroup.add(pod);
    registerPart(`headlight_${side}`, pod, 2.5, [hx, grilleMidY, zFront]);
  }

  // ============================================================================
  // 3. SHARED-CORNER HOOD + `THREE.Shape` FRONT FENDERS + ROCKER SILLS + FLARES
  // ============================================================================
  const allOuterBodyFaces: ShellFace[] = [];
  const pendingShells: Array<{
    mesh: THREE.Mesh;
    facesWorld: readonly ShellFace[];
    thickness: number;
    pivot: Vec3;
  }> = [];
  const addSharedShell = (
    parent: THREE.Object3D,
    name: string,
    facesWorld: readonly ShellFace[],
    thickness: number,
    shellMat: THREE.Material,
    pivot: Vec3 = [0, 0, 0],
  ): THREE.Mesh => {
    allOuterBodyFaces.push(...facesWorld);
    const mesh = new THREE.Mesh(new THREE.BufferGeometry(), shellMat);
    mesh.name = name;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    parent.add(mesh);
    pendingShells.push({ mesh, facesWorld, thickness, pivot });
    return mesh;
  };
  const addMirroredShellPair = (
    parent: THREE.Object3D,
    leftName: string,
    rightName: string,
    facesL: readonly ShellFace[],
    thickness: number,
    shellMat: THREE.Material,
    reg?: { massKg: number; centerL: [number, number, number] },
  ): void => {
    const leftMesh = addSharedShell(parent, leftName, facesL, thickness, shellMat, [0, 0, 0]);
    const rightMesh = addSharedShell(parent, rightName, mirrorFacesX(facesL), thickness, shellMat, [0, 0, 0]);
    if (reg) {
      registerPart(leftName, leftMesh, reg.massKg, reg.centerL);
      registerPart(rightName, rightMesh, reg.massKg, [-reg.centerL[0], reg.centerL[1], reg.centerL[2]]);
    }
  };
  const flushSharedShells = () => {
    const sharedOffsets = pickup?.sharedOffsets ?? buildSharedShellOffsetMap(allOuterBodyFaces);
    for (const s of pendingShells) {
      const localFaces =
        s.pivot[0] === 0 && s.pivot[1] === 0 && s.pivot[2] === 0
          ? s.facesWorld
          : translateFaces(s.facesWorld, s.pivot);
      s.mesh.geometry.dispose();
      s.mesh.geometry = buildQuadShellGeometry(localFaces, s.thickness, sharedOffsets, s.pivot);
    }
    if (indexedHull) applyIndexedHull(indexedHull);
  };
  /** Replace legacy pickup shell geometry with indexed-hull panel solids (same nodes, pivots, joints). */
  const INDEXED_PANEL_FOR_MESH: Record<string, HullPanelId | null> = {
    hood_shell: 'hood', fender_fl_shell: 'fender_fl', fender_fr_shell: 'fender_fr',
    truckbed_side_l: 'bed', truckbed_side_r: null,
    lime_corner_l: 'tail_corner_l', lime_corner_r: 'tail_corner_r', tailgate_panel: 'tailgate',
  };
  const applyIndexedHull = (hull: IndexedHull) => {
    // Door + cab + roof stay on the canonical master assembly so their shared
    // outer corners and mitered inner offsets are generated by the same system.
    const used = new Set<HullPanelId>(['cab', 'door_fl', 'door_fr', 'door_rl', 'door_rr']);
    for (const s of pendingShells) {
      if (!(s.mesh.name in INDEXED_PANEL_FOR_MESH)) continue;
      const id = INDEXED_PANEL_FOR_MESH[s.mesh.name];
      const solid = id ? buildPanelSolid(hull, id, s.thickness) : null;
      s.mesh.geometry.dispose();
      if (!solid || !id) {
        const empty = new THREE.BufferGeometry();
        empty.setAttribute('position', new THREE.Float32BufferAttribute([], 3));
        s.mesh.geometry = empty;
        continue;
      }
      used.add(id);
      const geo = panelSolidToGeometry(solid);
      geo.translate(-s.pivot[0], -s.pivot[1], -s.pivot[2]);
      s.mesh.geometry = geo;
    }
    // Legacy flat glass quads don't fit the crowned skin: keep each glass node (registered parts,
    // door parenting) but replace its geometry with the indexed hull's glass opening.
    const GLASS_NODE: Record<string, HullPanelId | null> = {
      windshield_glass: 'windshield', rear_cab_glass: 'backlight',
      cab_quarter_glass_l: 'glass_quarter_l', cab_quarter_glass_r: 'glass_quarter_r',
    };
    for (const [n, id] of Object.entries(GLASS_NODE)) {
      const o = chassisGroup.getObjectByName(n);
      if (!(o instanceof THREE.Mesh)) continue;
      const solid = id ? buildPanelSolid(hull, id, VEHICLE_GAUGE.glassThicknessM) : null;
      o.geometry.dispose();
      if (solid) {
        o.geometry = panelSolidToGeometry(solid);
        // Glass sits inside its channel, not coplanar with the painted frame.
        const surface = hull.triangles.find((_, i) => hull.faceTags[i] === id);
        const normal = surface ? computeUnitFaceNormal(surface.map((v) => hull.positions[v])) : null;
        if (normal) {
          const channelInset = Math.max(0.002, (wallT - VEHICLE_GAUGE.glassThicknessM) * 0.5);
          o.geometry.translate(-normal[0] * channelInset, -normal[1] * channelInset, -normal[2] * channelInset);
        }
      } else {
        const empty = new THREE.BufferGeometry();
        empty.setAttribute('position', new THREE.Float32BufferAttribute([], 3));
        o.geometry = empty;
      }
      // Door glass lives in the door's pivot frame, including any nested window carrier.
      const parent = o.parent;
      if (solid && parent && parent !== chassisGroup) {
        const pivot = new THREE.Vector3();
        for (let ancestor: THREE.Object3D | null = parent; ancestor && ancestor !== chassisGroup; ancestor = ancestor.parent) {
          pivot.add(ancestor.position);
        }
        o.geometry.translate(-pivot.x, -pivot.y, -pivot.z);
      }
      if (id) used.add(id);
    }
    for (const id of HULL_GLASS_IDS) used.add(id);
    // Remove legacy disconnected aprons when indexedHull provides the connected apron.
    for (const legacyName of ['chassis_apron_fl', 'chassis_apron_fr', 'chassis_apron_rl', 'chassis_apron_rr']) {
      const legacy = chassisGroup.getObjectByName(legacyName);
      if (legacy instanceof THREE.Mesh) {
        legacy.geometry.dispose();
        const empty = new THREE.BufferGeometry();
        empty.setAttribute('position', new THREE.Float32BufferAttribute([], 3));
        legacy.geometry = empty;
      }
    }
    // Panels with no legacy node (nose, apron, tailgate if absent) get their own static mesh.
    for (const id of new Set(hull.faceTags)) {
      if (used.has(id) || partsByName.has(id)) continue;
      const solid = buildPanelSolid(hull, id, wallT);
      if (!solid) continue;
      const isGlass = id.startsWith('glass_');
      const ws = isGlass ? chassisGroup.getObjectByName('windshield_glass') : null;
      const m = ws instanceof THREE.Mesh ? ws.material : mat('hood');
      const mesh = new THREE.Mesh(panelSolidToGeometry(solid), m);
      mesh.name = `indexed_${id}`;
      if (id === 'nose') mesh.position.z = -wallT;
      mesh.castShadow = !isGlass;
      mesh.receiveShadow = true;
      chassisGroup.add(mesh);
    }
  };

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
  const glassT = VEHICLE_GAUGE.glassThicknessM;
  const glassChannelInset = Math.max(0.002, (wallT - glassT) * 0.5);
  const maxVerticalGlassX = Math.min(xSill - wallT - glassT, xRoofOut - glassChannelInset);
  const offsetFaceInward = (face: ShellFace, insetM: number): ShellFace => {
    const n = computeUnitFaceNormal(face);
    if (!n) return face;
    return face.map((p) => [p[0] - n[0] * insetM, p[1] - n[1] * insetM, p[2] - n[2] * insetM] as Vec3) as unknown as ShellFace;
  };

  const attachBreakawayFender = (s: 1 | -1, faces: readonly ShellFace[], fenderMat: THREE.Material): void => {
    const name = s > 0 ? 'fender_fl' : 'fender_fr';
    const piv: Vec3 = [s * xOut, (beltY + ySill) * 0.5, (zCowl + zFront) * 0.5];
    const fenderMassKg = r3(spec.baseMassKg * 0.045);
    chassisGroup.add(makeEmpty(`Socket_Fender_${s > 0 ? 'FL' : 'FR'}`, piv));
    const fenderGroup = new THREE.Group();
    fenderGroup.name = name;
    fenderGroup.position.set(piv[0], piv[1], piv[2]);
    addSharedShell(fenderGroup, `${name}_shell`, faces, wallT, fenderMat, piv);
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
  };

  const attachUnderhoodEngineAndRadiator = (): void => {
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
      boxMesh('radiator_core', [radW, radH, 0.04], [0, 0, 0], mat('gearbox')),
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
  };

  /**
   * Projects a left-side door glass quad onto a strictly vertical (`0°` rake) inboard plane
   * inside the lower door cavity, splitting any sloped A-pillar or C-pillar corner triangle
   * into a fixed quarterlight and a rectangular roll-down pane.
   */
  const partitionDoorGlassVertical = (face: ShellFace): { fixed: ShellFace | null; moving: ShellFace; verticalX: number } => {
    if (face.length !== 4) throw new Error('partitionDoorGlassVertical: expected quad glass opening');
    const verticalX = Math.min(...face.map((point) => point[0]), maxVerticalGlassX);
    const verticalFace = face.map((point) => [verticalX, point[1], point[2]] as Vec3) as unknown as ShellFace;
    const [rearBottom, rearTop, frontTop, frontBottom] = verticalFace as [Vec3, Vec3, Vec3, Vec3];
    if (frontBottom[2] - frontTop[2] > 0.02) {
      const zSeam = frontTop[2];
      const span = rearBottom[2] - frontBottom[2];
      if (Math.abs(span) > 1e-6) {
        const t = THREE.MathUtils.clamp((zSeam - frontBottom[2]) / span, 0, 1);
        const seamBottom: Vec3 = [
          verticalX,
          THREE.MathUtils.lerp(frontBottom[1], rearBottom[1], t),
          zSeam,
        ];
        return {
          fixed: [frontTop, frontBottom, seamBottom],
          moving: [rearBottom, rearTop, frontTop, seamBottom],
          verticalX,
        };
      }
    }
    if (rearTop[2] - rearBottom[2] > 0.02) {
      const zSeam = rearTop[2];
      const span = frontBottom[2] - rearBottom[2];
      if (Math.abs(span) > 1e-6) {
        const t = THREE.MathUtils.clamp((zSeam - rearBottom[2]) / span, 0, 1);
        const seamBottom: Vec3 = [
          verticalX,
          THREE.MathUtils.lerp(rearBottom[1], frontBottom[1], t),
          zSeam,
        ];
        return {
          fixed: [rearTop, rearBottom, seamBottom],
          moving: [seamBottom, rearTop, frontTop, frontBottom],
          verticalX,
        };
      }
    }
    return { fixed: null, moving: verticalFace, verticalX };
  };

  const attachInnerWindowPocket = (
    doorGroup: THREE.Group,
    s: 1 | -1,
    side: string,
    verticalX: number,
    zRearEdge: number,
    zFrontEdge: number,
    piv: Vec3,
  ): void => {
    const pocketSpanZ = Math.max(0.12, zFrontEdge - zRearEdge - 0.02);
    const innerSkinX = xOut - wallT;
    const pocketW = Math.max(0.02, innerSkinX - (verticalX - glassT));
    const pocketMidX = s * ((innerSkinX + (verticalX - glassT)) * 0.5);
    const pocketMidZ = (zFrontEdge + zRearEdge) * 0.5;
    doorGroup.add(
      boxMesh(
        `door_window_pocket_${side}`,
        [pocketW, wallT * 0.65, pocketSpanZ],
        [pocketMidX - piv[0], beltY - wallT * 0.45 - piv[1], pocketMidZ - piv[2]],
        trimMat,
      ),
    );
  };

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

  attachUnderhoodEngineAndRadiator();

  if (pickup) {
    const model = pickup;
    const p = model.panels;

    const hoodPivotPos = model.hinges.hood;
    const hoodPivot = new THREE.Group();
    hoodPivot.name = 'hood';
    hoodPivot.position.set(...hoodPivotPos);
    addSharedShell(hoodPivot, 'hood_shell', p.hood, wallT, mat('hood'), hoodPivotPos);
    chassisGroup.add(hoodPivot);
    registerPart('hood', hoodPivot, 22, [0, (beltY + yNoseBelt) * 0.5, (zCowl + zFront) * 0.5], true);
    joints.push({
      nodeName: 'hood', connectedNodeName: 'Chassis', role: 'hood',
      kind: 'revolute', axis: [1, 0, 0], limits: [-1.05, 0],
      stiffness: 300, damping: 24, massKg: 22, breakawayImpulseNs: 2800,
    });

    for (const s of [1, -1] as const) {
      attachBreakawayFender(s, s > 0 ? p.fender_fl : p.fender_fr, mat('fender'));
    }

    const cabGroup = new THREE.Group();
    cabGroup.name = 'cab_roof';
    addSharedShell(cabGroup, 'cab_shell', p.cab, wallT, mat('cab_roof'));
    chassisGroup.add(cabGroup);
    registerPart('cab_roof', cabGroup, r3(spec.baseMassKg * 0.09 + 4), [0, (beltY + roofY) * 0.5, (zRoofFront + zRoofRear) * 0.5]);

    const firewall = addSharedShell(chassisGroup, 'cab_frontwall', p.cab_frontwall, wallT, mat('cab_back'));
    registerPart('cab_frontwall', firewall, r3(spec.baseMassKg * 0.18), [0, (ySill + beltY) * 0.5, zCowl - wallT * 0.5]);
    const backwall = addSharedShell(chassisGroup, 'cab_backwall', p.cab_backwall, wallT, mat('cab_back'));
    registerPart('cab_backwall', backwall, r3(spec.baseMassKg * 0.055), [0, (ySill + beltY) * 0.5, zCabBack + wallT * 0.5]);

    const wsMesh = buildQuadShellMesh(
      'windshield_glass', [offsetFaceInward(model.masterHull.glass.windshield, glassChannelInset)], glassT, glassMat, 'glass',
    );
    chassisGroup.add(wsMesh);
    registerPart('windshield_glass', wsMesh, 11, [0, (beltY + roofY) * 0.5, (zCowl + zRoofFront) * 0.5]);
    const rearGlassMesh = buildQuadShellMesh(
      'rear_cab_glass', [offsetFaceInward(model.masterHull.glass.rear, glassChannelInset)], glassT, glassMat, 'glass',
    );
    chassisGroup.add(rearGlassMesh);
    registerPart('rear_cab_glass', rearGlassMesh, 8, [0, (beltY + roofY) * 0.5, (zCabBack + zRoofRear) * 0.5]);

    if (model.layout.moonroof) {
      const mr = model.layout.moonroof;
      const moonroof = new THREE.Group();
      moonroof.name = 'moonroof';
      moonroof.position.set(0, mr.y - wallT * 0.35, mr.centerZ);
      moonroof.add(boxMesh('moonroof_glass', [mr.halfW * 1.98, 0.014, mr.halfLen * 1.96], [0, 0, 0], glassMat));
      chassisGroup.add(moonroof);
      registerPart('moonroof', moonroof, 9, [0, mr.y, mr.centerZ], true);
      joints.push({
        nodeName: 'moonroof', connectedNodeName: 'Chassis', role: 'moonroof', kind: 'prismatic',
        axis: [0, 0, -1], limits: [0, r3(mr.halfLen * 1.7)], stiffness: 40, damping: 8,
        massKg: 9, breakawayImpulseNs: 1800,
      });
    }

    for (const s of [1, -1] as const) {
      const side = s > 0 ? 'fl' : 'fr';
      const piv = s > 0 ? model.hinges.door_fl : model.hinges.door_fr;
      const faces = s > 0 ? p.door_fl : p.door_fr;
      const doorGroup = new THREE.Group();
      doorGroup.name = `door_${side}`;
      doorGroup.position.set(...piv);
      addSharedShell(doorGroup, `door_panel_${side}`, faces, wallT, mat('door_front'), piv);
      const glassParts = partitionDoorGlassVertical(offsetFaceInward(model.masterHull.glass.door_fl, glassChannelInset));
      if (glassParts.fixed) {
        const fixedGlassWorld = s > 0 ? glassParts.fixed : mirrorFacesX([glassParts.fixed])[0];
        const fixedGlassLocal = translateFaces([fixedGlassWorld], piv);
        const fixedGlass = buildQuadShellMesh(`door_quarter_glass_${side}`, fixedGlassLocal, glassT, glassMat, 'glass');
        doorGroup.add(fixedGlass);
        registerPart(`door_quarter_glass_${side}`, fixedGlass, 1, [s * xOut, (beltY + roofY) * 0.5, (zCowl + model.layout.zDoorRear) * 0.5]);
      }
      const movingGlassWorld = s > 0 ? glassParts.moving : mirrorFacesX([glassParts.moving])[0];
      const glassLocal = translateFaces([movingGlassWorld], piv);
      const glassMesh = buildQuadShellMesh(`door_glass_${side}`, glassLocal, glassT, glassMat, 'glass');
      attachInnerWindowPocket(doorGroup, s, side, glassParts.verticalX, model.layout.zDoorRear, zCowl, piv);
      const handle = boxMesh(
        `door_handle_${side}`, [0.022, 0.044, 0.12],
        [s * 0.018, beltY - 0.02 - piv[1], model.layout.zDoorRear + 0.08 - piv[2]], trimMat,
      );
      handle.add(makeEmpty(`IK_DoorHandle_${side.toUpperCase()}`, [s > 0 ? 0.052 : -0.052, 0, 0]));
      doorGroup.add(handle);
      chassisGroup.add(doorGroup);
      registerPart(`door_${side}`, doorGroup, 21.2, [s * xOut, (ySill + roofY) * 0.5, (zCowl + model.layout.zDoorRear) * 0.5], true);
      joints.push({
        nodeName: `door_${side}`, connectedNodeName: 'Chassis', role: s > 0 ? 'door_fl' : 'door_fr',
        kind: 'revolute', axis: [0, 1, 0], limits: s > 0 ? [-1.18, 0] : [0, 1.18],
        stiffness: 65, damping: 14, massKg: 21.2, breakawayImpulseNs: 2400,
      });
      attachRollDownWindow(
        doorGroup,
        side,
        glassMesh,
        [s * xOut, (beltY + roofY) * 0.5, (zCowl + model.layout.zDoorRear) * 0.5],
        2,
      );

      const mw = loadout.mirrorStyle === 'tow' ? 0.22 : loadout.mirrorStyle === 'aero' ? 0.14 : 0.17;
      const mh = loadout.mirrorStyle === 'tow' ? 0.18 : 0.11;
      const mirrorDepth = 0.085;
      const mg = new THREE.Group();
      mg.name = `mirror_${side}`;
      mg.position.set(piv[0], beltY, zRoofFront);
      const housing = buildLoftedCenterSolid(
        `mirror_housing_${side}`,
        { z: -mirrorDepth, yBot: 0.006, yTop: mh - 0.006, halfWBot: mw * 0.44, halfWTop: mw * 0.48 },
        { z: 0, yBot: mh * 0.18, yTop: mh * 0.84, halfWBot: mw * 0.36, halfWTop: mw * 0.32 },
        mat('door_front'),
      );
      housing.position.x = s * (mw * 0.5 + 0.03);
      const stalk = buildFilletedPlateMesh(
        `mirror_stalk_${side}`, [0.06, mh * 0.32, mirrorDepth * 0.55],
        [s * 0.015, mh * 0.36, -mirrorDepth * 0.45], trimMat, 0.2,
      );
      mg.add(
        stalk,
        housing,
        buildFilletedPlateMesh(
          `mirror_plane_${side}`, [mw * 0.82, mh * 0.76, 0.008],
          [s * (mw * 0.5 + 0.03), mh * 0.5, -mirrorDepth - 0.002], mirrorPlaneMat, 0.22,
        ),
      );
      chassisGroup.add(mg);
      registerPart(`mirror_${side}`, mg, 1.8, [piv[0] + s * mw * 0.5, beltY + mh * 0.5, zRoofFront - mirrorDepth * 0.5], true);
      joints.push({
        nodeName: `mirror_${side}`, connectedNodeName: 'Chassis', role: 'mirror', kind: 'fixed',
        axis: [0, 1, 0], limits: [0, 0], stiffness: 0, damping: 0, massKg: 1.8, breakawayImpulseNs: 180,
      });
    }

    if (model.layout.moonroof === undefined && (model.masterHull.glass.quarter_l || model.masterHull.glass.quarter_r)) {
      for (const [gname, gface] of [['cab_quarter_glass_l', model.masterHull.glass.quarter_l], ['cab_quarter_glass_r', model.masterHull.glass.quarter_r]] as const) {
        if (!gface) continue;
        const qMesh = buildQuadShellMesh(gname, [offsetFaceInward(gface, glassChannelInset)], glassT, glassMat, 'glass');
        chassisGroup.add(qMesh);
        registerPart(gname, qMesh, 3, [gname.endsWith('_l') ? xOut : -xOut, (beltY + roofY) * 0.5, (model.layout.zDoorRear + zCabBack) * 0.5]);
      }
    }

    if (model.hinges.door_rl && model.hinges.door_rr && model.layout.zRearDoorRear !== undefined) {
      for (const s of [1, -1] as const) {
        const side = s > 0 ? 'rl' : 'rr';
        const piv = s > 0 ? model.hinges.door_rl : model.hinges.door_rr;
        const faces = s > 0 ? p.door_rl : p.door_rr;
        const doorGroup = new THREE.Group();
        doorGroup.name = `door_${side}`;
        doorGroup.position.set(...piv);
        addSharedShell(doorGroup, `door_panel_${side}`, faces, wallT, mat('door_rear'), piv);
        const glassSrcL = model.masterHull.glass.door_rl;
        let glassMesh: THREE.Mesh | null = null;
        if (glassSrcL) {
          const glassParts = partitionDoorGlassVertical(offsetFaceInward(glassSrcL, glassChannelInset));
          if (glassParts.fixed) {
            const fixedWorld = s > 0 ? glassParts.fixed : mirrorFacesX([glassParts.fixed])[0];
            const fixedMesh = buildQuadShellMesh(`door_quarter_glass_${side}`, translateFaces([fixedWorld], piv), glassT, glassMat, 'glass');
            doorGroup.add(fixedMesh);
            registerPart(`door_quarter_glass_${side}`, fixedMesh, 1, [s * xOut, (beltY + roofY) * 0.5, (model.layout.zDoorRear + model.layout.zRearDoorRear) * 0.5]);
          }
          const movingWorld = s > 0 ? glassParts.moving : mirrorFacesX([glassParts.moving])[0];
          glassMesh = buildQuadShellMesh(`door_glass_${side}`, translateFaces([movingWorld], piv), glassT, glassMat, 'glass');
          attachInnerWindowPocket(doorGroup, s, side, glassParts.verticalX, model.layout.zRearDoorRear, model.layout.zDoorRear, piv);
        }
        const handle = boxMesh(
          `door_handle_${side}`, [0.022, 0.044, 0.12],
          [s * 0.018, beltY - 0.02 - piv[1], model.layout.zRearDoorRear + 0.08 - piv[2]], trimMat,
        );
        handle.add(makeEmpty(`IK_DoorHandle_${side.toUpperCase()}`, [s > 0 ? 0.052 : -0.052, 0, 0]));
        doorGroup.add(handle);
        chassisGroup.add(doorGroup);
        registerPart(`door_${side}`, doorGroup, 19, [s * xOut, (ySill + roofY) * 0.5, (model.layout.zDoorRear + model.layout.zRearDoorRear) * 0.5], true);
        // Hinged at the front edge; same sign convention as the front doors (swings out, trailing edge rearward).
        joints.push({
          nodeName: `door_${side}`, connectedNodeName: 'Chassis', role: s > 0 ? 'door_rl' : 'door_rr',
          kind: 'revolute', axis: [0, 1, 0], limits: s > 0 ? [-1.18, 0] : [0, 1.18],
          stiffness: 65, damping: 14, massKg: 19, breakawayImpulseNs: 2400,
        });
        if (glassMesh) {
          attachRollDownWindow(
            doorGroup,
            side,
            glassMesh,
            [s * xOut, (beltY + roofY) * 0.5, (model.layout.zDoorRear + model.layout.zRearDoorRear) * 0.5],
          );
        }
      }
    }

    const truckbed = new THREE.Group();
    truckbed.name = 'truckbed';
    for (const s of [1, -1] as const) {
      const name = s > 0 ? 'truckbed_side_l' : 'truckbed_side_r';
      const mesh = addSharedShell(truckbed, name, s > 0 ? p.bed_side_l : p.bed_side_r, wallT, mat('bed_quarter'));
      partsByName.set(name, mesh);
    }
    chassisGroup.add(truckbed);
    registerPart('truckbed', truckbed, r3(spec.baseMassKg * 0.11), [0, (ySill + beltY) * 0.5, (zCabBack + zRear) * 0.5]);
    for (const s of [1, -1] as const) {
      const name = s > 0 ? 'lime_corner_l' : 'lime_corner_r';
      const corner = addSharedShell(chassisGroup, name, s > 0 ? p.lime_corner_l : p.lime_corner_r, wallT, mat('grille'));
      registerPart(name, corner, 3, [s * xTailOut, (ySill + yRearBelt) * 0.5, zRear + 0.05]);
    }
    const tubMesh = buildQuadShellMesh('bed_tub', model.bedTubFaces, pickupSpec.bedWallThicknessM, mat('bed_inner'), 'static_part');
    chassisGroup.add(tubMesh);
    registerPart('bed_tub', tubMesh, 18, [0, model.layout.bedFloorY, (zCabBack + zRearTop) * 0.5]);

    const tgPiv = model.hinges.tailgate;
    const tgGroup = new THREE.Group();
    tgGroup.name = 'tailgate';
    tgGroup.position.set(...tgPiv);
    addSharedShell(tgGroup, 'tailgate_panel', p.tailgate, wallT, mat('tailgate'), tgPiv);
    tgGroup.add(buildFilletedPlateMesh(
      'tailgate_latch', [0.18, 0.036, 0.016],
      [0, yRearBelt - 0.075 - tgPiv[1], zRearTop - tgPiv[2] - 0.008], trimMat, 0.28,
    ));
    chassisGroup.add(tgGroup);
    registerPart('tailgate', tgGroup, 20, [0, (ySill + yRearBelt) * 0.5, zRear], true);
    joints.push({
      nodeName: 'tailgate', connectedNodeName: 'Chassis', role: 'tailgate', kind: 'revolute',
      axis: [1, 0, 0], limits: [-1.57, 0], stiffness: 55, damping: 10,
      massKg: 20, breakawayImpulseNs: 2200,
    });

    if (loadout.fenderFlares) {
      const flareMat = mat('fender_flare');
      for (let i = 0; i < model.masterHull.arches.length; i++) {
        const arch = model.masterHull.arches[i];
        const inner = arch.points.map((pt) => [pt.z, pt.y] as [number, number]);
        const outer = arch.points.map((pt) => {
          const dz = pt.z - arch.centerZ;
          const dy = pt.y - arch.centerY;
          const len = Math.hypot(dz, dy) || 1;
          return [pt.z + (dz / len) * 0.06, pt.y + (dy / len) * 0.06] as [number, number];
        });
        const FLARE_PROUD = 0.07;
        const ribbonL: ShellFace[] = [];
        for (let k = 0; k + 1 < inner.length; k++) {
          // Outer edge lies flush on the real hull skin; inner (arch-lip) edge stands proud.
          const bodyX = (pt: [number, number]) => xOutAt(pt[0], Math.min(pt[1], beltY));
          ribbonL.push([
            [bodyX(inner[k]) + FLARE_PROUD, inner[k][1], inner[k][0]],
            [bodyX(outer[k]), outer[k][1], outer[k][0]],
            [bodyX(outer[k + 1]), outer[k + 1][1], outer[k + 1][0]],
            [bodyX(inner[k + 1]) + FLARE_PROUD, inner[k + 1][1], inner[k + 1][0]],
          ]);
        }
        for (const s of [1, -1] as const) {
          const name = `fender_flare_${i}_${s > 0 ? 'l' : 'r'}`;
          const flare = buildQuadShellMesh(
            name, s > 0 ? ribbonL : mirrorFacesX(ribbonL), wallT, flareMat, 'static_part',
          );
          chassisGroup.add(flare);
          registerPart(name, flare, 2.5, [s * (xOut + 0.035), (ySill + beltY) * 0.5, arch.centerZ]);
        }
      }
    }
    flushSharedShells();
  } else {
  const hoodPivotPos: Vec3 = [0, beltY, zCowl];
  const xHoodSplit = Math.min(xSeam, Math.max(0.05, xOut - VEHICLE_GAUGE.cabFrameWidthM));
  const xHoodSplitFront = Math.min(xSeamFront, Math.max(0.05, xNoseOut - VEHICLE_GAUGE.cabFrameWidthM));
  const hoodFacesWorld: ShellFace[] =
    xSeam - xHoodSplit > 1e-4 && xSeamFront - xHoodSplitFront > 1e-4
      ? [
          [
            [xSeam, beltY, zCowl],
            [xHoodSplit, beltY, zCowl],
            [xHoodSplitFront, yNoseBelt, zFront],
            [xSeamFront, yNoseBelt, zFront],
          ],
          [
            [xHoodSplit, beltY, zCowl],
            [-xHoodSplit, beltY, zCowl],
            [-xHoodSplitFront, yNoseBelt, zFront],
            [xHoodSplitFront, yNoseBelt, zFront],
          ],
          [
            [-xHoodSplit, beltY, zCowl],
            [-xSeam, beltY, zCowl],
            [-xSeamFront, yNoseBelt, zFront],
            [-xHoodSplitFront, yNoseBelt, zFront],
          ],
        ]
      : [
          [
            [xSeam, beltY, zCowl],
            [-xSeam, beltY, zCowl],
            [-xSeamFront, yNoseBelt, zFront],
            [xSeamFront, yNoseBelt, zFront],
          ],
        ];
  const hoodPivot = new THREE.Group();
  hoodPivot.name = 'hood';
  hoodPivot.position.set(hoodPivotPos[0], hoodPivotPos[1], hoodPivotPos[2]);
  addSharedShell(hoodPivot, 'hood_shell', hoodFacesWorld, wallT, mat('hood'), hoodPivotPos);
  chassisGroup.add(hoodPivot);
  registerPart('hood', hoodPivot, 22, [0, (beltY + yNoseBelt) * 0.5, (zCowl + zFront) * 0.5], true);
  joints.push({
    nodeName: 'hood', connectedNodeName: 'Chassis', role: 'hood',
    kind: 'revolute', axis: [1, 0, 0],
    limits: [-1.05, 0], stiffness: 300, damping: 24, massKg: 22, breakawayImpulseNs: 2800,
  });

  const xNoseSill = xOutAt(zFront, ySill);
  const fenderSideFaces = buildSideSkinShapeFacesWithArches(
    zCowl,
    zFront,
    () => ySill,
    yBeltAtFrontClip,
    xOutAt,
    allArches,
    zRear,
    zFront
  );
  const fenderFacesL: ShellFace[] = [
    ...fenderSideFaces,
    [[xOut, beltY, zCowl], [xSeam, beltY, zCowl], [xSeamFront, yNoseBelt, zFront], [xNoseOut, yNoseBelt, zFront]],
    [[xSeamFront, ySill, zFront], [xNoseSill, ySill, zFront], [xNoseOut, yNoseBelt, zFront], [xSeamFront, yNoseBelt, zFront]],
  ];
  for (const s of [1, -1] as const) {
    attachBreakawayFender(s, s > 0 ? fenderFacesL : mirrorFacesX(fenderFacesL), mat('fender'));
  }

  const sortedArchesAsc = [...allArches].sort((a, b) => a.az - b.az);
  const rockerFacesL: ShellFace[] = [];
  let rCursor = zRear;
  const pushRockerSegment = (zA: number, zB: number) => {
    const stops = [zA];
    if (zCabBack > zA + 1e-4 && zCabBack < zB - 1e-4) stops.push(zCabBack);
    if (zCowl > zA + 1e-4 && zCowl < zB - 1e-4) stops.push(zCowl);
    stops.push(zB);
    for (let i = 0; i + 1 < stops.length; i++) {
      const za = stops[i], zb = stops[i + 1];
      if (zb - za < 0.005) continue;
      rockerFacesL.push([
        [xOutAt(za, floorY), floorY, za],
        [xOutAt(za, ySill), ySill, za],
        [xOutAt(zb, ySill), ySill, zb],
        [xOutAt(zb, floorY), floorY, zb],
      ]);
    }
  };
  for (const a of sortedArchesAsc) {
    const zStop = Math.min(zFront, Math.max(rCursor, a.zLo));
    if (zStop - rCursor > 0.01) {
      pushRockerSegment(rCursor, zStop);
    }
    rCursor = Math.min(zFront, Math.max(rCursor, a.zHi));
  }
  if (zFront - rCursor > 0.01) {
    pushRockerSegment(rCursor, zFront);
  }
  if (rockerFacesL.length > 0) {
    addMirroredShellPair(chassisGroup, 'rocker_l', 'rocker_r', rockerFacesL, wallT, mat('rocker'), {
      massKg: 10,
      centerL: [xSill, (floorY + ySill) * 0.5, 0],
    });
  }

  if (loadout.fenderFlares) {
    const flareMat = mat('fender_flare');
    const flareOut = 2 * U;
    for (let i = 0; i < allArches.length; i++) {
      const a = allArches[i];
      if (a.curvePts.length < 2) continue;
      const ptsIn: [number, number][] = a.curvePts.map((cp, idx) => {
        const dz = idx === 0 ? -wallT : idx === a.curvePts.length - 1 ? wallT : 0;
        const dy = idx === 0 || idx === a.curvePts.length - 1 ? 0 : wallT;
        return [cp.z + dz, Math.min(beltY - U, cp.y + dy)];
      });
      const ptsLip: [number, number][] = a.curvePts.map((cp, idx) => {
        const dz = idx === 0 ? -3 * U : idx === a.curvePts.length - 1 ? 3 * U : 0;
        const dy = idx === 0 || idx === a.curvePts.length - 1 ? 0 : 3 * U;
        return [cp.z + dz, Math.min(beltY - U, cp.y + dy)];
      });
      const flareFacesL: ShellFace[] = [];
      for (let k = 0; k + 1 < ptsIn.length; k++) {
        const [zi0, yi0] = ptsIn[k], [zi1, yi1] = ptsIn[k + 1];
        const [zo0, yo0] = ptsLip[k], [zo1, yo1] = ptsLip[k + 1];
        flareFacesL.push([
          [xOutAt(zi0, yi0) + flareOut, yi0, zi0],
          [xOutAt(zo0, yo0) + wallT * 0.5, yo0, zo0],
          [xOutAt(zo1, yo1) + wallT * 0.5, yo1, zo1],
          [xOutAt(zi1, yi1) + flareOut, yi1, zi1],
        ]);
      }
      for (const s of [1, -1] as const) {
        const fName = `fender_flare_${i}_${s > 0 ? 'l' : 'r'}`;
        const flare = buildQuadShellMesh(fName, s > 0 ? flareFacesL : mirrorFacesX(flareFacesL), wallT, flareMat, 'static_part');
        chassisGroup.add(flare);
        registerPart(fName, flare, 2.5, [s * (xOut + flareOut * 0.5), (ySill + a.yTop) * 0.5, a.az]);
      }
    }
  }

  // ============================================================================
  // 4. GREENHOUSE CABIN (`THREE.Shape` ROOF + MOONROOF HOLE, GLASS FRAMES, DOORS)
  // ============================================================================
  const roofMat = mat('cab_roof');
  const cabGroup = new THREE.Group();
  cabGroup.name = 'cab_roof';

  const bandW = VEHICLE_GAUGE.cabFrameWidthM;
  const frameW = bandW;
  const pillarW = bandW;
  const G = VEHICLE_GAUGE;
  const isCoupe = spec.id === 'car-2door-trunk';
  const isSedan = spec.id === 'car-4door-trunk';
  const isMinivan = spec.id === 'minivan';
  const isSuv = spec.id === 'suv-4door';
  const hasRearRevoluteDoors = isSedan || isSuv;
  const hasLiftgate = isMinivan || isSuv;
  const shutHalf = 0.003;
  const cabLenZ = Math.max(0.8, zCowl - zCabBack);

  const rawFDoorRear = isCoupe
    ? zCowl - cabLenZ * 0.62
    : isSedan
      ? zCowl - cabLenZ * 0.44
      : isSuv
        ? zCowl - cabLenZ * 0.34
        : isMinivan
          ? zCowl - cabLenZ * 0.30
          : zCabBack + pillarW;
  const zDoorRear = THREE.MathUtils.clamp(rawFDoorRear, zCabBack + pillarW * 3, zCowl - 0.52);
  const zDoorRearTop = THREE.MathUtils.clamp(zDoorRear, zRoofRear + pillarW * 2.5, zRoofFront - pillarW * 2);

  const zBPillarFrontBot = zDoorRear - shutHalf;
  const zBPillarFrontTop = zDoorRearTop - shutHalf;
  const zBPillarRearBot = zBPillarFrontBot - pillarW;
  const zBPillarRearTop = zBPillarFrontTop - pillarW;

  const zRDoorFrontBot = zBPillarRearBot - shutHalf;
  const zRDoorFrontTop = zBPillarRearTop - shutHalf;
  const zRDoorRearBot = isSedan
    ? zCabBack + pillarW
    : isSuv
      ? Math.max(zCabBack + 0.44, zRDoorFrontBot - cabLenZ * 0.32)
      : isMinivan
        ? Math.max(zCabBack + 0.52, zRDoorFrontBot - cabLenZ * 0.36)
        : zBPillarRearBot;
  const zRDoorRearTop = hasRearRevoluteDoors || isMinivan
    ? Math.min(zRDoorFrontTop - pillarW * 2, Math.max(zRDoorRearBot, zRoofRear + pillarW))
    : zBPillarRearTop;

  const roofZRaw = [
    zRoofRear,
    zRDoorRearTop,
    zBPillarRearTop,
    zDoorRearTop,
    zRoofFront - pillarW,
    zRoofFront,
  ]
    .filter((z) => z >= zRoofRear - 1e-6 && z <= zRoofFront + 1e-6)
    .sort((a, b) => a - b);
  const roofZStops: number[] = [];
  for (const z of roofZRaw) {
    if (roofZStops.length === 0 || z - roofZStops[roofZStops.length - 1] > 1e-4) roofZStops.push(z);
  }

  const roofLenZ = zRoofFront - zRoofRear;
  const hasMoonroof = loadout.moonroof && roofLenZ > G.moonroofMinRoofLenM;
  const mrHalfW = xRoofIn * G.moonroofHalfWidthFraction;
  const mrSpanZ = Math.min(G.moonroofSpanMaxM, roofLenZ * G.moonroofSpanFraction);
  const mrCenterZ = (zRoofFront + zRoofRear) * 0.5;
  const mrZ0 = mrCenterZ - mrSpanZ * 0.5;
  const mrZ1 = mrCenterZ + mrSpanZ * 0.5;

  const xPillarInBot = xOut - frameW;
  const xPillarInTop = xRoofOut - frameW;
  const rearWindowDropM = isPickupArchetype(spec.id) ? G.pickupRearWindowDropM : 0;
  // Must strictly exceed `wallT` (`>= 1.5 * U`) so 90° backlight top bars never collapse their inner mitered quad to zero height.
  const windowFrameW = Math.max(1.5 * U, frameW - G.windowLinerShaveM);
  const roofRearY = roofY - rearWindowDropM;

  const roofMainStartZ = rearWindowDropM > 0 ? zDoorRearTop : zRoofRear;
  const roofMainZStops = roofZStops.filter((z) => z >= roofMainStartZ - 1e-6);
  const roofOuterLoop: Vec3[] = [
    ...roofMainZStops.map((z) => [xRoofOut, roofY, z] as Vec3),
    [xPillarInTop, roofY, zRoofFront],
    [-xPillarInTop, roofY, zRoofFront],
    ...roofMainZStops.slice().reverse().map((z) => [-xRoofOut, roofY, z] as Vec3),
    [-xPillarInTop, roofY, roofMainStartZ],
    [xPillarInTop, roofY, roofMainStartZ],
  ];
  const roofHoles: Vec3[][] = hasMoonroof
    ? [[[mrHalfW, roofY, mrZ0], [-mrHalfW, roofY, mrZ0], [-mrHalfW, roofY, mrZ1], [mrHalfW, roofY, mrZ1]]]
    : [];
  const roofRearFaces: ShellFace[] = [];
  if (rearWindowDropM > 0) {
    const rearXs = [-xRoofOut, -xPillarInTop, xPillarInTop, xRoofOut];
    for (let i = 0; i + 1 < rearXs.length; i++) {
      const xLeft = rearXs[i], xRight = rearXs[i + 1];
      roofRearFaces.push([[xRight, roofRearY, zRoofRear], [xLeft, roofRearY, zRoofRear], [xLeft, roofY, zDoorRearTop], [xRight, roofY, zDoorRearTop]]);
    }
  }
  const roofFaces: ShellFace[] = [
    ...triangulateCoplanarShapeToFaces3D(roofOuterLoop, roofHoles, [0, 1, 0]),
    ...roofRearFaces,
  ];

  const aPillarFacesL: ShellFace[] = [
    [[xOut, beltY, zCowl - pillarW], [xRoofOut, roofY, zRoofFront - pillarW], [xRoofOut, roofY, zRoofFront], [xOut, beltY, zCowl]],
    [[xPillarInBot, beltY, zCowl], [xOut, beltY, zCowl], [xRoofOut, roofY, zRoofFront], [xPillarInTop, roofY, zRoofFront]],
  ];

  const bPillarFacesL: ShellFace[] = [
    [[xOut, beltY, zBPillarRearBot], [xRoofOut, roofY, zBPillarRearTop], [xRoofOut, roofY, zBPillarFrontTop], [xOut, beltY, zBPillarFrontBot]],
    ...(hasRearRevoluteDoors || isMinivan
      ? buildSideSkinShapeFacesWithArches(zBPillarRearBot, zBPillarFrontBot, () => ySill, () => beltY, xOutAt, allArches, zRear, zFront)
      : []),
  ];

  const cPillarStartBot = hasRearRevoluteDoors || isMinivan ? zRDoorRearBot - shutHalf : zBPillarRearBot;
  const cPillarStartTop = hasRearRevoluteDoors || isMinivan ? zRDoorRearTop - shutHalf : zBPillarRearTop;
  let cabQuarterGlassL: ShellFace | null = null;
  let cPillarFacesL: ShellFace[] = [];
  if ((isCoupe || isMinivan || isSuv) && cPillarStartBot - zCabBack > pillarW * 2.2 && cPillarStartTop - zRoofRear > pillarW * 2.2) {
    const qOuter: [Vec3, Vec3, Vec3, Vec3] = [
      [xOut, beltY, zCabBack],
      [xRoofOut, roofRearY, zRoofRear],
      [xRoofOut, roofY, cPillarStartTop],
      [xOut, beltY, cPillarStartBot],
    ];
    const qFrameW = Math.min(bandW, Math.max(0.025, Math.min(cPillarStartBot - zCabBack, cPillarStartTop - zRoofRear) * 0.25));
    const qFramed = tryMiteredQuadFrame(...qOuter, qFrameW);
    if (qFramed) {
      cPillarFacesL = triangulateCoplanarShapeToFaces3D(qOuter, [qFramed.innerQuad], [1, 0.15, 0]);
      cabQuarterGlassL = qFramed.innerQuad;
    } else {
      cPillarFacesL = [qOuter];
    }
  } else {
    cPillarFacesL = [
      [[xOut, beltY, zCabBack], [xRoofOut, roofRearY, zRoofRear], [xRoofOut, roofY, cPillarStartTop], [xOut, beltY, cPillarStartBot]],
      [[xOut, beltY, zCabBack], [xPillarInBot, beltY, zCabBack], [xPillarInTop, roofRearY, zRoofRear], [xRoofOut, roofRearY, zRoofRear]],
    ];
  }

  const wsSpec = buildSymmetricWindowFrame(xPillarInBot, beltY, zCowl, xPillarInTop, roofY, zRoofFront, windowFrameW, false);
  const rwSpec =
    rearWindowDropM > 0
      ? buildPickupRearWindowFrame(xPillarInBot, beltY, beltY - rearWindowDropM, zCabBack, xPillarInTop, roofRearY, zRoofRear, windowFrameW)
      : buildSymmetricWindowFrame(xPillarInBot, beltY, zCabBack, xPillarInTop, roofRearY, zRoofRear, windowFrameW, true);

  const wsFrameMat = makeMat('Mat_WindshieldFrame', 0x4b636e, flat, { roughness: 0.52, metalness: 0.2 });
  const chmslMat = makeMat('Mat_ChmslRed', 0xdc2626, flat, { emissive: 0xef4444, roughness: 0.25 });

  const hoodRearNormal = computeUnitFaceNormal(hoodFacesWorld[0]);
  if (!hoodRearNormal) throw new Error('buildProceduralVehicle: hood rear face is degenerate');
  const firewallTopY = beltY - hoodRearNormal[1] * wallT;
  const firewallOuterZ = zCowl - hoodRearNormal[2] * wallT;
  const fwBotY = floorY + floorT;
  const xBulkBot = xSill - wallT;
  const xBulkTop = xOut - wallT;
  const xSplashClear = Math.max(0.08, Math.min(xBulkBot - U, xWellIn - U));
  const chassisArchPts = buildMasterArchPolyline(zRear, zFront, allArches, () => ySill).map((p) => ({ z: p.z, y: p.y > ySill + 1e-4 ? p.y : fwBotY }));
  const firewallCabFaceZ = firewallOuterZ - wallT;
  const maxArchOverSpan = (zA: number, zB: number): number => {
    const lo = Math.min(zA, zB), hi = Math.max(zA, zB);
    let ym = Math.max(evalPolylineY(chassisArchPts, lo), evalPolylineY(chassisArchPts, hi));
    for (const p of chassisArchPts) {
      if (p.z >= lo && p.z <= hi && p.y > ym) ym = p.y;
    }
    return ym;
  };
  const yFwOuter = Math.min(firewallTopY - U, Math.max(fwBotY, maxArchOverSpan(firewallCabFaceZ, firewallOuterZ) + U));
  const firewallLoop: Vec3[] =
    yFwOuter > fwBotY + 1e-4 && xSplashClear < xBulkBot - 1e-4
      ? [
          [-xSplashClear, fwBotY, firewallOuterZ],
          [xSplashClear, fwBotY, firewallOuterZ],
          [xSplashClear, yFwOuter, firewallOuterZ],
          [xBulkBot, yFwOuter, firewallOuterZ],
          [xBulkTop, firewallTopY, firewallOuterZ],
          [-xBulkTop, firewallTopY, firewallOuterZ],
          [-xBulkBot, yFwOuter, firewallOuterZ],
          [-xSplashClear, yFwOuter, firewallOuterZ],
        ]
      : [
          [-xBulkBot, fwBotY, firewallOuterZ],
          [xBulkBot, fwBotY, firewallOuterZ],
          [xBulkTop, firewallTopY, firewallOuterZ],
          [-xBulkTop, firewallTopY, firewallOuterZ],
        ];
  const firewallMesh = new THREE.Mesh(
    extrudeCoplanarPolygon3D(firewallLoop, [], wallT, { hintOutward: [0, 0, 1] }),
    mat('cab_back'),
  );
  firewallMesh.name = 'cab_frontwall';
  firewallMesh.castShadow = true;
  firewallMesh.receiveShadow = true;

  const cabBackSideFacesL: ShellFace[] = buildSideSkinShapeFacesWithArches(
    zCabBack,
    cPillarStartBot,
    () => ySill,
    () => beltY,
    xOutAt,
    allArches,
    zRear,
    zFront,
  );

  addSharedShell(cabGroup, 'roof_cap', roofFaces, wallT, roofMat);
  addMirroredShellPair(cabGroup, 'a_pillar_front_l', 'a_pillar_front_r', aPillarFacesL, wallT, roofMat);
  addMirroredShellPair(cabGroup, 'b_pillar_l', 'b_pillar_r', bPillarFacesL, wallT, roofMat);
  addSharedShell(cabGroup, 'windshield_frame', wsSpec.frameFaces, wallT, wsFrameMat);
  addMirroredShellPair(cabGroup, 'c_pillar_l', 'c_pillar_r', [...cPillarFacesL, ...cabBackSideFacesL], wallT, roofMat);
  if (!isMinivan) {
    addSharedShell(cabGroup, 'rear_window_frame', rwSpec.frameFaces, wallT, wsFrameMat);
  }
  const chmslH = 0.024;
  cabGroup.add(boxMesh('cab_chmsl', [0.24, chmslH, 0.024], [0, roofY + chmslH * 0.5, zRoofRear + 0.036], chmslMat));
  chassisGroup.add(cabGroup, firewallMesh);
  registerPart('cab_roof', cabGroup, r3(spec.baseMassKg * 0.09 + 4), [0, (beltY + roofY) * 0.5, (zRoofFront + zRoofRear) * 0.5]);
  registerPart('cab_frontwall', firewallMesh, r3(spec.baseMassKg * 0.18), [0, (fwBotY + firewallTopY) * 0.5, firewallOuterZ - wallT * 0.5]);

  // Exact cross-section cab-back bulkhead clearing rear wheel arches and pickup dropped rear window
  {
    const yBwCenterTop = beltY - rearWindowDropM;
    const yBwOuter = Math.min(yBwCenterTop - U, Math.max(fwBotY, maxArchOverSpan(zCabBack, zCabBack + wallT) + U));
    const xWinStep = Math.min(xBulkTop - 1e-4, xPillarInBot);
    const cabBackLoop: Vec3[] = [];
    if (yBwOuter > fwBotY + 1e-4 && xSplashClear < xBulkBot - 1e-4) {
      cabBackLoop.push(
        [xSplashClear, fwBotY, zCabBack],
        [-xSplashClear, fwBotY, zCabBack],
        [-xSplashClear, yBwOuter, zCabBack],
        [-xBulkBot, yBwOuter, zCabBack],
      );
    } else {
      cabBackLoop.push(
        [xBulkBot, fwBotY, zCabBack],
        [-xBulkBot, fwBotY, zCabBack],
      );
    }
    if (rearWindowDropM > 1e-4 && xWinStep > 1e-4) {
      cabBackLoop.push(
        [-xBulkTop, beltY, zCabBack],
        [-xWinStep, beltY, zCabBack],
        [-xWinStep, yBwCenterTop, zCabBack],
        [xWinStep, yBwCenterTop, zCabBack],
        [xWinStep, beltY, zCabBack],
        [xBulkTop, beltY, zCabBack],
      );
    } else {
      cabBackLoop.push(
        [-xBulkTop, beltY, zCabBack],
        [xBulkTop, beltY, zCabBack],
      );
    }
    if (yBwOuter > fwBotY + 1e-4 && xSplashClear < xBulkBot - 1e-4) {
      cabBackLoop.push(
        [xBulkBot, yBwOuter, zCabBack],
        [xSplashClear, yBwOuter, zCabBack],
      );
    }
    const cabBackMesh = new THREE.Mesh(
      extrudeCoplanarPolygon3D(cabBackLoop, [], wallT, { hintOutward: [0, 0, -1] }),
      mat('cab_back'),
    );
    cabBackMesh.name = 'cab_backwall';
    cabBackMesh.castShadow = true;
    cabBackMesh.receiveShadow = true;
    chassisGroup.add(cabBackMesh);
    registerPart('cab_backwall', cabBackMesh, r3(spec.baseMassKg * 0.055), [0, (fwBotY + yBwCenterTop) * 0.5, zCabBack + wallT * 0.5]);
  }

  // Seat glass panes cleanly centered inside the frame channel (no overlap with frame inner lips).
  const wsMesh = buildQuadShellMesh('windshield_glass', [offsetFaceInward(wsSpec.glassFace, glassChannelInset)], glassT, glassMat, 'glass');
  chassisGroup.add(wsMesh);
  registerPart('windshield_glass', wsMesh, 11, [0, (beltY + roofY) * 0.5, (zCowl + zRoofFront) * 0.5]);

  if (!hasLiftgate) {
    const rearGlassMesh = buildQuadShellMesh('rear_cab_glass', [offsetFaceInward(rwSpec.glassFace, glassChannelInset)], glassT, glassMat, 'glass');
    chassisGroup.add(rearGlassMesh);
    registerPart('rear_cab_glass', rearGlassMesh, 8, [0, (beltY + roofY) * 0.5, (zCabBack + zRoofRear) * 0.5]);
  }
  if (cabQuarterGlassL) {
    for (const s of [1, -1] as const) {
      const qName = s > 0 ? 'cab_quarter_glass_l' : 'cab_quarter_glass_r';
      const qFaces = s > 0 ? [offsetFaceInward(cabQuarterGlassL, glassChannelInset)] : mirrorFacesX([offsetFaceInward(cabQuarterGlassL, glassChannelInset)]);
      const qMesh = buildQuadShellMesh(qName, qFaces, glassT, glassMat, 'glass');
      chassisGroup.add(qMesh);
      registerPart(qName, qMesh, 2.5, [s * xOut, (beltY + roofY) * 0.5, (zCabBack + cPillarStartBot) * 0.5]);
    }
  }

  if (hasMoonroof) {
    const mrH = 0.014;
    const mr = new THREE.Group();
    mr.name = 'moonroof';
    mr.position.set(0, roofY - wallT * 0.35, mrCenterZ);
    const mrGlass = boxMesh('moonroof_glass', [mrHalfW * 1.98, mrH, mrSpanZ * 0.98], [0, 0, 0], glassMat);
    mr.add(mrGlass);
    chassisGroup.add(mr);
    registerPart('moonroof', mr, 9, [0, roofY, mrCenterZ], true);
    joints.push({
      nodeName: 'moonroof', connectedNodeName: 'Chassis', role: 'moonroof',
      kind: 'prismatic', axis: [0, 0, -1],
      limits: [0, r3(mrSpanZ * 0.85)], stiffness: 40, damping: 8, massKg: 9, breakawayImpulseNs: 1800,
    });
  }

  // Doors built with `THREE.Shape` lower arch skin + `THREE.Shape` upper window frame with `THREE.Path` hole
  const buildDoorWindowFrameQuadsL = (
    zFrontBot: number,
    zFrontTop: number,
    zBackBot: number,
    zBackTop: number,
    zWinFrontBot = zFrontBot,
    zWinFrontTop = zFrontTop
  ): { doorFaces: ShellFace[]; glassFace: ShellFace | null } => {
    const lowerFaces = buildSideSkinShapeFacesWithArches(
      zBackBot,
      zFrontBot,
      () => ySill,
      () => beltY,
      xOutAt,
      allArches,
      zRear,
      zFront,
      zWinFrontBot < zFrontBot - 1e-4 ? [zWinFrontBot] : []
    );

    const topSpan = zWinFrontTop - zBackTop;
    const botSpan = zWinFrontBot - zBackBot;
    if (topSpan <= 1e-3 || botSpan <= 1e-3) {
      return { doorFaces: lowerFaces, glassFace: null };
    }
    const O0: Vec3 = [xOut, beltY, zBackBot];
    const O1: Vec3 = [xRoofOut, roofY, zBackTop];
    const O2: Vec3 = [xRoofOut, roofY, zWinFrontTop];
    const O3: Vec3 = [xOut, beltY, zWinFrontBot];

    const doorBandW = Math.min(bandW, Math.max(0.02, (Math.min(topSpan, botSpan) - 0.045) * 0.42));
    const framed = tryMiteredQuadFrame(O0, O1, O2, O3, doorBandW);
    if (!framed) {
      return { doorFaces: [...lowerFaces, [O0, O1, O2, O3]], glassFace: null };
    }
    const upperFrameFaces = triangulateCoplanarShapeToFaces3D([O0, O1, O2, O3], [framed.innerQuad], [1, 0.2, 0]);
    return { doorFaces: [...lowerFaces, ...upperFrameFaces], glassFace: framed.innerQuad };
  };

  const zFDoorFrontBot = zCowl;
  const zFDoorFrontTop = zRoofFront;
  const zFDoorRearBot = zDoorRear;
  const zFDoorRearTop = zDoorRearTop;
  const fDoorSpecL = buildDoorWindowFrameQuadsL(
    zFDoorFrontBot,
    zFDoorFrontTop,
    zFDoorRearBot,
    zFDoorRearTop,
    zCowl - pillarW,
    zRoofFront - pillarW
  );
  const doorFrontMat = mat('door_front');
  const doorShellFacesL: ShellFace[] = fDoorSpecL.doorFaces;

  for (const s of [1, -1] as const) {
    const side = s > 0 ? 'fl' : 'fr';
    const piv: Vec3 = [s * xOut, ySill, zFDoorFrontBot];
    const facesWorld = s > 0 ? doorShellFacesL : mirrorFacesX(doorShellFacesL);
    const doorGroup = new THREE.Group();
    doorGroup.name = `door_${side}`;
    doorGroup.position.set(piv[0], piv[1], piv[2]);
    addSharedShell(doorGroup, `door_panel_${side}`, facesWorld, wallT, doorFrontMat, piv);
    let glassMesh: THREE.Mesh | null = null;
    if (fDoorSpecL.glassFace) {
      const glassParts = partitionDoorGlassVertical(offsetFaceInward(fDoorSpecL.glassFace, glassChannelInset));
      if (glassParts.fixed) {
        const fixedWorld = s > 0 ? glassParts.fixed : mirrorFacesX([glassParts.fixed])[0];
        const fixedGlass = buildQuadShellMesh(`door_quarter_glass_${side}`, translateFaces([fixedWorld], piv), glassT, glassMat, 'glass');
        doorGroup.add(fixedGlass);
        registerPart(`door_quarter_glass_${side}`, fixedGlass, 1, [s * xOut, (beltY + roofY) * 0.5, (zFDoorFrontBot + zFDoorRearBot) * 0.5]);
      }
      const movingWorld = s > 0 ? glassParts.moving : mirrorFacesX([glassParts.moving])[0];
      glassMesh = buildQuadShellMesh(`door_glass_${side}`, translateFaces([movingWorld], piv), glassT, glassMat, 'glass');
      attachInnerWindowPocket(doorGroup, s, side, glassParts.verticalX, zFDoorRearBot, zFDoorFrontBot, piv);
    }

    // Door group origin is the hinge. Children are in that frame. Shell geometry does not exist until flushSharedShells.
    const [handleW, handleH, handleLen] = [0.022, 0.044, 0.12];
    const handleShape = createShapeFromContours2D(
      filletPolygon2D(
        [
          [-handleLen * 0.5, -handleH * 0.5],
          [handleLen * 0.5, -handleH * 0.5],
          [handleLen * 0.5, handleH * 0.5],
          [-handleLen * 0.5, handleH * 0.5],
        ],
        handleH * 0.28,
        2,
      ),
      [],
    );
    const handle = buildExtrudedShapeMesh(
      `door_handle_${side}`,
      handleShape,
      makePlaneBasis3D(
        [s > 0 ? 0 : -handleW, (beltY - 0.02) - piv[1], (zFDoorRearBot + handleLen * 0.5) - piv[2]],
        [0, 0, 1],
        [0, 1, 0],
      ),
      handleW,
      trimMat,
    );
    handle.add(makeEmpty(`IK_DoorHandle_${side.toUpperCase()}`, [s > 0 ? handleW + 0.03 : -0.03, 0, 0]));
    doorGroup.add(handle);

    const mw = loadout.mirrorStyle === 'tow' ? 0.22 : loadout.mirrorStyle === 'aero' ? 0.14 : 0.17;
    const mh = loadout.mirrorStyle === 'tow' ? 0.18 : 0.11;
    const mirrorDepth = 0.085;
    const mirrorPlaneT = 0.008;
    const zWindowFront = fDoorSpecL.glassFace
      ? Math.max(...fDoorSpecL.glassFace.map((p) => p[2]))
      : zCowl - pillarW;
    const mg = new THREE.Group();
    mg.name = `mirror_${side}`;
    mg.position.set(piv[0], beltY, zWindowFront);
    const mHousing = buildLoftedCenterSolid(
      `mirror_housing_${side}`,
      { z: -mirrorDepth, yBot: 0.006, yTop: mh - 0.006, halfWBot: mw * 0.44, halfWTop: mw * 0.48 },
      { z: 0, yBot: mh * 0.18, yTop: mh * 0.84, halfWBot: mw * 0.36, halfWTop: mw * 0.32 },
      doorFrontMat,
    );
    mHousing.position.x = s * mw * 0.5;
    mg.add(mHousing);
    mg.add(buildFilletedPlateMesh(
      `mirror_plane_${side}`,
      [mw * 0.82, mh * 0.76, mirrorPlaneT],
      [s * mw * 0.5, mh * 0.5, -mirrorDepth - mirrorPlaneT * 0.5],
      mirrorPlaneMat,
      0.22,
    ));
    chassisGroup.add(mg);
    registerPart(`mirror_${side}`, mg, 1.8, [piv[0] + s * mw * 0.5, beltY + mh * 0.5, zWindowFront - mirrorDepth * 0.5], true);

    chassisGroup.add(doorGroup);
    registerPart(`door_${side}`, doorGroup, 24.2, [s * xOut, (ySill + roofY) * 0.5, (zFDoorFrontBot + zFDoorRearBot) * 0.5], true);
    joints.push(
      {
        nodeName: `door_${side}`, connectedNodeName: 'Chassis',
        role: s > 0 ? 'door_fl' : 'door_fr', kind: 'revolute', axis: [0, 1, 0],
        limits: s > 0 ? [-1.18, 0] : [0, 1.18], stiffness: 65, damping: 14, massKg: 24.2, breakawayImpulseNs: 2400,
      },
      {
        nodeName: `mirror_${side}`, connectedNodeName: 'Chassis',
        role: 'mirror', kind: 'fixed', axis: [0, 1, 0],
        limits: [0, 0], stiffness: 0, damping: 0, massKg: 1.8, breakawayImpulseNs: 180,
      },
    );
    if (glassMesh) {
      attachRollDownWindow(
        doorGroup,
        side,
        glassMesh,
        [s * xOut, (beltY + roofY) * 0.5, (zFDoorFrontBot + zFDoorRearBot) * 0.5],
        2,
      );
    }
  }

  if (hasRearRevoluteDoors) {
    const rDoorSpecL = buildDoorWindowFrameQuadsL(zRDoorFrontBot, zRDoorFrontTop, zRDoorRearBot, zRDoorRearTop);
    const doorRearMat = mat('door_rear');
    for (const s of [1, -1] as const) {
      const side = s > 0 ? 'rl' : 'rr';
      const piv: Vec3 = [s * xOut, ySill, zRDoorFrontBot];
      const facesWorld = s > 0 ? rDoorSpecL.doorFaces : mirrorFacesX(rDoorSpecL.doorFaces);
      const doorGroup = new THREE.Group();
      doorGroup.name = `door_${side}`;
      doorGroup.position.set(piv[0], piv[1], piv[2]);
      addSharedShell(doorGroup, `door_panel_${side}`, facesWorld, wallT, doorRearMat, piv);
      let glassMesh: THREE.Mesh | null = null;
      if (rDoorSpecL.glassFace) {
        const glassParts = partitionDoorGlassVertical(offsetFaceInward(rDoorSpecL.glassFace, glassChannelInset));
        if (glassParts.fixed) {
          const fixedWorld = s > 0 ? glassParts.fixed : mirrorFacesX([glassParts.fixed])[0];
          const fixedGlass = buildQuadShellMesh(`door_quarter_glass_${side}`, translateFaces([fixedWorld], piv), glassT, glassMat, 'glass');
          doorGroup.add(fixedGlass);
          registerPart(`door_quarter_glass_${side}`, fixedGlass, 1, [s * xOut, (beltY + roofY) * 0.5, (zRDoorFrontBot + zRDoorRearBot) * 0.5]);
        }
        const movingWorld = s > 0 ? glassParts.moving : mirrorFacesX([glassParts.moving])[0];
        glassMesh = buildQuadShellMesh(`door_glass_${side}`, translateFaces([movingWorld], piv), glassT, glassMat, 'glass');
        attachInnerWindowPocket(doorGroup, s, side, glassParts.verticalX, zRDoorRearBot, zRDoorFrontBot, piv);
      }
      const handle = boxMesh(
        `door_handle_${side}`, [0.022, 0.044, 0.12],
        [s * 0.018, beltY - 0.02 - piv[1], zRDoorRearBot + 0.08 - piv[2]], trimMat,
      );
      handle.add(makeEmpty(`IK_DoorHandle_${side.toUpperCase()}`, [s > 0 ? 0.052 : -0.052, 0, 0]));
      doorGroup.add(handle);
      chassisGroup.add(doorGroup);
      registerPart(`door_${side}`, doorGroup, 19.5, [s * xOut, (ySill + roofY) * 0.5, (zRDoorFrontBot + zRDoorRearBot) * 0.5], true);
      joints.push({
        nodeName: `door_${side}`, connectedNodeName: 'Chassis',
        role: s > 0 ? 'door_rl' : 'door_rr', kind: 'revolute', axis: [0, 1, 0],
        limits: s > 0 ? [-1.18, 0] : [0, 1.18], stiffness: 65, damping: 14, massKg: 19.5, breakawayImpulseNs: 2400,
      });
      if (glassMesh) {
        attachRollDownWindow(
          doorGroup,
          side,
          glassMesh,
          [s * xOut, (beltY + roofY) * 0.5, (zRDoorFrontBot + zRDoorRearBot) * 0.5],
          2,
        );
      }
    }
  } else if (hasLiftgate) {
    const slideSpecL = buildDoorWindowFrameQuadsL(zRDoorFrontBot, zRDoorFrontTop, zRDoorRearBot, zRDoorRearTop);
    const doorSlideMat = mat('door_slide');
    const slideTravel = r3(Math.max(0.55, (zRDoorFrontBot - zRDoorRearBot) * 0.88));
    for (const s of [1, -1] as const) {
      const side = s > 0 ? 'l' : 'r';
      const carrierName = `slide_carrier_${side}`;
      const slideName = `door_slide_${side}`;
      const carrierPiv: Vec3 = [s * xOut, (ySill + beltY) * 0.5, zRDoorRearBot];
      const carrierGroup = new THREE.Group();
      carrierGroup.name = carrierName;
      carrierGroup.position.set(carrierPiv[0], carrierPiv[1], carrierPiv[2]);
      carrierGroup.add(boxMesh(`${carrierName}_rail`, [0.036, 0.045, 0.14], [-s * 0.018, 0, 0], trimMat));

      const doorGroup = new THREE.Group();
      doorGroup.name = slideName;
      const facesWorld = s > 0 ? slideSpecL.doorFaces : mirrorFacesX(slideSpecL.doorFaces);
      addSharedShell(doorGroup, `door_slide_panel_${side}`, facesWorld, wallT, doorSlideMat, carrierPiv);
      const handle = boxMesh(
        `door_handle_slide_${side}`, [0.022, 0.044, 0.12],
        [s * 0.018, beltY - 0.02 - carrierPiv[1], zRDoorFrontBot - 0.08 - carrierPiv[2]], trimMat,
      );
      handle.add(makeEmpty(`IK_DoorHandle_SLIDE_${side.toUpperCase()}`, [s > 0 ? 0.052 : -0.052, 0, 0]));
      doorGroup.add(handle);
      carrierGroup.add(doorGroup);
      chassisGroup.add(carrierGroup);

      registerPart(carrierName, carrierGroup, 3, carrierPiv, true);
      registerPart(slideName, doorGroup, 24, [s * xOut, (ySill + roofY) * 0.5, (zRDoorFrontBot + zRDoorRearBot) * 0.5], true);
      joints.push(
        {
          nodeName: carrierName, connectedNodeName: 'Chassis',
          role: 'static_part', kind: 'prismatic', axis: [s, 0, 0],
          limits: [0, 0.09], stiffness: 90, damping: 18, massKg: 3, breakawayImpulseNs: 2200,
        },
        {
          nodeName: slideName, connectedNodeName: carrierName,
          role: s > 0 ? 'door_slide_l' : 'door_slide_r', kind: 'prismatic', axis: [0, 0, -1],
          limits: [0, slideTravel], stiffness: 65, damping: 14, massKg: 24, breakawayImpulseNs: 2400,
        },
      );
      if (slideSpecL.glassFace) {
        const glassParts = partitionDoorGlassVertical(offsetFaceInward(slideSpecL.glassFace, glassChannelInset));
        const movingWorld = s > 0 ? glassParts.moving : mirrorFacesX([glassParts.moving])[0];
        const glassMesh = buildQuadShellMesh(`door_slide_glass_${side}`, translateFaces([movingWorld], carrierPiv), glassT, glassMat, 'glass');
        attachInnerWindowPocket(doorGroup, s, `slide_${side}`, glassParts.verticalX, zRDoorRearBot, zRDoorFrontBot, carrierPiv);
        attachRollDownWindow(
          doorGroup,
          `slide_${side}`,
          glassMesh,
          [s * xOut, (beltY + roofY) * 0.5, (zRDoorFrontBot + zRDoorRearBot) * 0.5],
          2,
        );
      }
    }
  }

  // ============================================================================
  // 5. REAR QUARTERS / PICKUP BED / TAILGATE / VAN LIFTGATE / TRUNK + INTERIOR
  // ============================================================================
  const rearQuarterFrontZ = zCabBack;
  const xTailSill = xOutAt(zRear, ySill);
  const bedInnerSideFacesL: ShellFace[] =
    isPickup && zCabBack > zRear + 1e-4
      ? buildSideSkinShapeFacesWithArches(
          zRear,
          rearQuarterFrontZ,
          () => bedFloorY,
          yBeltAtRearClip,
          (z) => xSeamAt(z),
          allArches,
          zRear,
          zFront,
          [zCabBack],
          zRearTop,
        ).map((f): ShellFace => (f.length === 3 ? [f[0], f[2], f[1]] : [f[0], f[3], f[2], f[1]]))
      : [];
  const rearQuarterFacesL: ShellFace[] = [
    ...buildSideSkinShapeFacesWithArches(
      zRear,
      rearQuarterFrontZ,
      () => ySill,
      yBeltAtRearClip,
      xOutAt,
      allArches,
      zRear,
      zFront,
      zCabBack > zRear + 1e-4 ? [zCabBack] : [],
      zRearTop,
    ),
    ...bedInnerSideFacesL,
    ...(zCabBack > zRear + 1e-4
      ? ([
          [
            [xTailOut, yRearBelt, zRearTop],
            [xSeamRear, yRearBelt, zRearTop],
            [xSeam, beltY, rearQuarterFrontZ],
            [xOut, beltY, rearQuarterFrontZ],
          ],
          [
            [xTailSill, ySill, zRear],
            [xSeamRear, ySill, zRear],
            [xSeamRear, yRearBelt, zRearTop],
            [xTailOut, yRearBelt, zRearTop],
          ],
        ] as ShellFace[])
      : []),
  ];
  const shellName = isPickup ? 'truckbed' : 'rear_quarters';
  const bedQuarterMat = mat('bed_quarter');
  const uShell = new THREE.Group();
  uShell.name = shellName;
  addMirroredShellPair(uShell, `${shellName}_side_l`, `${shellName}_side_r`, rearQuarterFacesL, wallT, bedQuarterMat);
  chassisGroup.add(uShell);
  registerPart(shellName, uShell, r3(spec.baseMassKg * 0.11), [0, (ySill + beltY) * 0.5, (rearQuarterFrontZ + zRear) * 0.5]);

  const tailgateT = wallT;
  const zBedRearInner = zRear + tailgateT;
  const zBedFrontInner = zCabBack;
  const rearMidZ = (zBedFrontInner + zBedRearInner) * 0.5;

  if (isPickup) {
    const tgPiv: Vec3 = [0, ySill, zRear];
    const tgFacesW: ShellFace[] = [[
      [xSeamRear, ySill, zRear],
      [-xSeamRear, ySill, zRear],
      [-xSeamRear, yRearBelt, zRearTop],
      [xSeamRear, yRearBelt, zRearTop],
    ]];
    const tgGroup = new THREE.Group();
    tgGroup.name = 'tailgate';
    tgGroup.position.set(tgPiv[0], tgPiv[1], tgPiv[2]);
    addSharedShell(tgGroup, 'tailgate_panel', tgFacesW, tailgateT, mat('tailgate'), tgPiv);
    tgGroup.add(
      buildFilletedPlateMesh('tailgate_latch', [0.18, 0.036, 0.016], [0, yRearBelt - 0.075 - tgPiv[1], zRearTop - zRear - 0.008], trimMat, 0.28),
    );
    chassisGroup.add(tgGroup);
    registerPart('tailgate', tgGroup, 20, [0, (ySill + yRearBelt) * 0.5, zRear], true);
    joints.push({
      nodeName: 'tailgate', connectedNodeName: 'Chassis', role: 'tailgate',
      kind: 'revolute', axis: [1, 0, 0],
      limits: [-1.57, 0], stiffness: 55, damping: 10, massKg: 20, breakawayImpulseNs: 2200,
    });
  } else if (hasLiftgate) {
    const liftgatePiv: Vec3 = [0, roofY, zRoofRear];
    const liftgateLowerFaces: ShellFace[] = [
      [
        [xSeamRear, ySill, zRear],
        [-xSeamRear, ySill, zRear],
        [-xSeamRear, yRearBelt, zRearTop],
        [xSeamRear, yRearBelt, zRearTop],
      ],
      [
        [xSeamRear, yRearBelt, zRearTop],
        [-xSeamRear, yRearBelt, zRearTop],
        [-xSeam, beltY, zCabBack],
        [xSeam, beltY, zCabBack],
      ],
    ];
    const liftgateGroup = new THREE.Group();
    liftgateGroup.name = 'liftgate';
    liftgateGroup.position.set(liftgatePiv[0], liftgatePiv[1], liftgatePiv[2]);
    addSharedShell(liftgateGroup, 'liftgate_panel', [...rwSpec.frameFaces, ...liftgateLowerFaces], wallT, mat('trunk'), liftgatePiv);
    const lgGlassLocal = translateFaces([offsetFaceInward(rwSpec.glassFace, glassChannelInset)], liftgatePiv);
    liftgateGroup.add(buildQuadShellMesh('liftgate_glass', lgGlassLocal, glassT, glassMat, 'glass'));
    liftgateGroup.add(
      buildFilletedPlateMesh('liftgate_latch', [0.22, 0.036, 0.018], [0, yRearBelt - 0.06 - liftgatePiv[1], zRearTop - liftgatePiv[2] - 0.008], trimMat, 0.28),
    );
    chassisGroup.add(liftgateGroup);
    registerPart('liftgate', liftgateGroup, 26, [0, (ySill + roofY) * 0.5, (zRear + zRoofRear) * 0.5], true);
    joints.push({
      nodeName: 'liftgate', connectedNodeName: 'Chassis', role: 'trunk',
      kind: 'revolute', axis: [1, 0, 0],
      limits: [0, 1.38], stiffness: 55, damping: 10, massKg: 26, breakawayImpulseNs: 2400,
    });
  } else {
    const trunkPiv: Vec3 = [0, beltY, zCabBack];
    const trunkFaces: ShellFace[] = [
      [
        [-xSeam, beltY, zCabBack],
        [xSeam, beltY, zCabBack],
        [xSeamRear, yRearBelt, zRearTop],
        [-xSeamRear, yRearBelt, zRearTop],
      ],
      [
        [xSeamRear, ySill, zRear],
        [-xSeamRear, ySill, zRear],
        [-xSeamRear, yRearBelt, zRearTop],
        [xSeamRear, yRearBelt, zRearTop],
      ],
    ];
    const trunkGroup = new THREE.Group();
    trunkGroup.name = 'trunk';
    trunkGroup.position.set(trunkPiv[0], trunkPiv[1], trunkPiv[2]);
    addSharedShell(trunkGroup, 'trunk_lid', trunkFaces, wallT, mat('trunk'), trunkPiv);
    chassisGroup.add(trunkGroup);
    registerPart('trunk', trunkGroup, 18, [0, (beltY + yRearBelt) * 0.5, rearMidZ], true);
    joints.push({
      nodeName: 'trunk', connectedNodeName: 'Chassis', role: 'trunk',
      kind: 'revolute', axis: [1, 0, 0],
      limits: [0, 1.05], stiffness: 55, damping: 10, massKg: 18, breakawayImpulseNs: 2200,
    });
  }
  flushSharedShells();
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
