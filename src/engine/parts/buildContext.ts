import * as THREE from 'three';
import {
  createHullSurface,
  createVehicleMaterialPalette,
  finalizeGeometry,
  makeSocket,
  type HullSurfaceQuery,
  type Vec3,
  type VehicleMaterialPalette,
} from '../cad';
import {
  HULL_GLASS_IDS,
  buildPanelSolid,
  computeHullPanelBounds,
  panelSolidToGeometry,
  type HullPanelId,
  type IndexedHull,
} from '../indexedHull';
import type { PartMassItem } from '../massInertia';
import type { TruckSpec } from '../truckSpec';
import {
  VEHICLE_GAUGE,
  isPickupArchetype,
  type ArchetypeSpec,
  type KhrJointSpec,
  type PartOffsetMap,
  type VehicleLoadout,
} from '../vehicleSpecs';

export const r3 = (n: number) => Math.round(n * 1000) / 1000;

/** Station-grid unit, tied to the shared body-panel manufacturing gauge. */
export const U = VEHICLE_GAUGE.bodyPanelThicknessM;

export interface ArchSpan {
  az: number;
  zLo: number;
  zHi: number;
  yTop: number;
  curvePts: { z: number; y: number }[];
}

export interface StationGrid {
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
  hubY: number;
  contactY: number;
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

export interface VehicleBuildContext {
  readonly spec: ArchetypeSpec;
  readonly hullSpec: TruckSpec;
  readonly loadout: VehicleLoadout;
  readonly offsets: PartOffsetMap;
  readonly grid: StationGrid;
  readonly hull: IndexedHull;
  readonly surface: HullSurfaceQuery;
  readonly mats: VehicleMaterialPalette;
  readonly flatShading: boolean;
  readonly root: THREE.Group;
  readonly chassisGroup: THREE.Group;
  readonly partsByName: Map<string, THREE.Object3D>;
  readonly massBuckets: { item: PartMassItem; node: THREE.Object3D }[];
  readonly joints: KhrJointSpec[];
  readonly ikDots: { name: string; position: [number, number, number]; color: number }[];
  readonly floorT: number;
  readonly floorInnerTopY: number;
  readonly wallT: number;
  readonly glassT: number;
  readonly glassChannelInset: number;
  readonly bumperDepthM: number;
  readonly flarePerSideM: number;
  readonly flareExtraW: number;
  readonly bumpWidthScale: number;
  readonly bumpImpulseScale: number;
  readonly fasciaDepth: number;
  readonly grilleHalfW: number;
  readonly firewallCabFaceZ: number;
  readonly isPickup: boolean;
  readonly isMinivan: boolean;
  readonly isSuv: boolean;
  readonly hasLiftgate: boolean;
  readonly hasRearRevoluteDoors: boolean;
  registerPart: (
    name: string,
    obj: THREE.Object3D,
    massKg: number,
    center: readonly [number, number, number],
    articulated?: boolean,
  ) => void;
  buildHullPanelMesh: (
    meshName: string,
    panelId: HullPanelId,
    material: THREE.Material,
    pivot?: readonly [number, number, number],
    thickness?: number,
  ) => THREE.Mesh | null;
  buildInsetHullGlassMesh: (
    meshName: string,
    panelId: HullPanelId,
    pivot?: readonly [number, number, number],
  ) => THREE.Mesh | null;
  tireTangentY: (deg: number, az: number, z: number) => number;
  makeSocket: typeof makeSocket;
}

export function createVehicleBuildContext(params: {
  spec: ArchetypeSpec;
  hullSpec: TruckSpec;
  loadout: VehicleLoadout;
  offsets: PartOffsetMap;
  grid: StationGrid;
  hull: IndexedHull;
  flatShading: boolean;
}): VehicleBuildContext {
  const { spec, hullSpec, loadout, offsets, grid, hull, flatShading } = params;
  const surface = createHullSurface(hull, loadout.hullShape);
  const mats = createVehicleMaterialPalette(loadout, flatShading);

  const root = new THREE.Group();
  root.name = `Kolmogorov_${spec.shortLabel.replace(/[^a-zA-Z0-9]+/g, '_')}`;
  const chassisGroup = new THREE.Group();
  chassisGroup.name = 'Chassis';
  root.add(chassisGroup);

  const partsByName = new Map<string, THREE.Object3D>();
  const massBuckets: { item: PartMassItem; node: THREE.Object3D }[] = [];
  const joints: KhrJointSpec[] = [];
  const ikDots: { name: string; position: [number, number, number]; color: number }[] = [];

  const wallT = grid.wallT;
  const floorT = 0.06;
  const floorInnerTopY = grid.floorY + floorT + 0.022;
  const glassT = VEHICLE_GAUGE.glassThicknessM;
  const glassChannelInset = Math.max(0.002, (wallT - glassT) * 0.5);
  const bumperDepthM = 0.11;
  const flarePerSideM = loadout.fenderFlares ? 0.07 : 0;
  const flareExtraW = flarePerSideM * 2;
  const bumpWidthScale = grid.W / 1.85;
  const bumpMassScale = spec.baseMassKg / 1400;
  const bumpImpulseScale = THREE.MathUtils.clamp(0.5 * bumpWidthScale + 0.5 * bumpMassScale, 0.8, 1.25);
  const fasciaHalfW = Math.max(0.24, Math.min(hull.planes.xSeam, grid.xSeamFront));
  const grilleHalfW = fasciaHalfW * 0.62;
  const fasciaDepth = 2 * U;
  const sharedFirewallSlope = THREE.MathUtils.degToRad(THREE.MathUtils.clamp(spec.hoodSlopeDeg, 0, 24));
  const firewallCabFaceZ = hull.planes.zCowl - wallT * (1 + Math.sin(sharedFirewallSlope));

  const isPickup = isPickupArchetype(spec.id);
  const isMinivan = spec.id === 'minivan';
  const isSuv = spec.id === 'suv-4door';
  const hasLiftgate = isMinivan || isSuv;
  const hasRearRevoluteDoors = Boolean(hullSpec.rearDoors) && !isMinivan;

  const registerPart: VehicleBuildContext['registerPart'] = (
    name,
    obj,
    massKg,
    center,
    articulated = false,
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

  const buildHullPanelMesh: VehicleBuildContext['buildHullPanelMesh'] = (
    meshName,
    panelId,
    material,
    pivot = [0, 0, 0],
    thickness = wallT,
  ) => {
    const solid = buildPanelSolid(hull, panelId, thickness);
    if (!solid) return null;
    const isGlass = HULL_GLASS_IDS.has(panelId);
    const geo = panelSolidToGeometry(solid, isGlass ? false : flatShading);
    if (pivot[0] !== 0 || pivot[1] !== 0 || pivot[2] !== 0) {
      geo.translate(-pivot[0], -pivot[1], -pivot[2]);
      geo.computeBoundingBox();
      geo.computeBoundingSphere();
    }
    const mesh = new THREE.Mesh(geo, material);
    mesh.name = meshName;
    mesh.castShadow = !isGlass;
    mesh.receiveShadow = true;
    return mesh;
  };

  const buildInsetHullGlassMesh: VehicleBuildContext['buildInsetHullGlassMesh'] = (
    meshName,
    panelId,
    pivot = [0, 0, 0],
  ) => {
    const solid = buildPanelSolid(hull, panelId, glassT);
    const bounds = computeHullPanelBounds(hull, panelId);
    if (!solid || !bounds) return null;
    const geo = finalizeGeometry(panelSolidToGeometry(solid, false), {
      flatShading: false,
      translate: [
        -bounds.outerAvgNormal[0] * glassChannelInset - pivot[0],
        -bounds.outerAvgNormal[1] * glassChannelInset - pivot[1],
        -bounds.outerAvgNormal[2] * glassChannelInset - pivot[2],
      ] as Vec3,
    });
    const mesh = new THREE.Mesh(geo, mats.glass);
    mesh.name = meshName;
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    return mesh;
  };

  const tireTangentY = (deg: number, az: number, z: number): number => {
    const rad = THREE.MathUtils.degToRad(deg);
    return grid.hubY - grid.wheelR / Math.cos(rad) + Math.abs(z - az) * Math.tan(rad);
  };

  return {
    spec,
    hullSpec,
    loadout,
    offsets,
    grid,
    hull,
    surface,
    mats,
    flatShading,
    root,
    chassisGroup,
    partsByName,
    massBuckets,
    joints,
    ikDots,
    floorT,
    floorInnerTopY,
    wallT,
    glassT,
    glassChannelInset,
    bumperDepthM,
    flarePerSideM,
    flareExtraW,
    bumpWidthScale,
    bumpImpulseScale,
    fasciaDepth,
    grilleHalfW,
    firewallCabFaceZ,
    isPickup,
    isMinivan,
    isSuv,
    hasLiftgate,
    hasRearRevoluteDoors,
    registerPart,
    buildHullPanelMesh,
    buildInsetHullGlassMesh,
    tireTangentY,
    makeSocket,
  };
}
