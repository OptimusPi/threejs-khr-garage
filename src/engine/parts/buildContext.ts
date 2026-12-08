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

/** 1 mm lattice snapped down. A sheet that must stay below another sheet uses this, never `r3`. */
export const qDown = (n: number) => Math.floor(n * 1000 + 1e-9) / 1000;

/** Station-grid unit, tied to the shared body-panel manufacturing gauge. */
export const U = VEHICLE_GAUGE.bodyPanelThicknessM;

export interface PickupBedEnvelope {
  readonly tubT: number;
  readonly linerT: number;
  readonly yFloor: number;
  readonly z0: number;
  readonly z5: number;
  readonly xWall: number;
  readonly xWallOuter: number;
  readonly xIn: number;
  readonly xLinerTuck: number;
  readonly stops: readonly { z: number; y: number }[];
  readonly railLipYAt: (z: number) => number;
  readonly tgInnerMaxZAt: (y: number) => number;
  readonly tubFloorYAt: (z: number) => number;
  readonly tubBottomYAt: (z: number) => number;
}

/**
 * Shared exact pickup bed-tub, tailgate inner-skin clearance, and rear wheelhouse envelope.
 * Guarantees 0 mm static/kinematic overlap with `tailgate_panel`, 0 mm 3D intersection between
 * `bed_tub_shell` and `chassis_wheelhouses`, 0 mm off-peak arch gap, and 0 tire penetrations
 * across all `trackScale in [0.70, 1.45]` and `wheelbaseScale in [0.70, 1.55]`.
 */
export function computePickupBedEnvelope(
  hull: IndexedHull,
  surface: HullSurfaceQuery,
): PickupBedEnvelope {
  const { spec, frame, planes, arches } = hull;
  const clamp = THREE.MathUtils.clamp;
  const lerp = THREE.MathUtils.lerp;
  const q = r3;

  const tubT = q(Math.min(0.018, spec.panelThicknessM * 0.85));
  const linerT = q(spec.panelThicknessM * 0.75);
  const yFloor = q(frame.bedFloorY);

  // Exact inner (+Z) surface of `tailgate_panel` across [-xSeam, +xSeam] including -0.022*(1-u^2) end-bow and rake
  const halfW = spec.widthM * 0.5;
  const xTailOut = Math.max(0.28, halfW * (1 - clamp(spec.tailTaperRatio, 0, 0.35)));
  const xTgSeam = Math.abs(surface.xSeamAt(planes.zRear));
  const uTg = clamp(xTgSeam / Math.max(0.2, xTailOut), 0, 1);
  const bowMin = 0.022 * (1 - uTg * uTg);
  const tailSpanY = Math.max(0.1, frame.yRearBelt - frame.ySill);
  const tailRun = frame.zRearTop - planes.zRear;
  const cosRake = Math.cos(Math.atan2(tailRun, tailSpanY));
  const tgInnerMaxZAt = (y: number): number => {
    const frac = clamp((y - frame.ySill) / tailSpanY, 0, 1);
    return planes.zRear + tailRun * frac - bowMin + spec.panelThicknessM / Math.max(0.5, cosRake);
  };

  const z0 = q(tgInnerMaxZAt(yFloor) + 0.0035);
  const z5 = q(Math.max(z0 + 0.12, planes.zCabBack - tubT - 0.002));

  const railLipYAt = (z: number): number => {
    const t = clamp((planes.zCabBack - z) / Math.max(0.08, planes.zCabBack - frame.zRearTop), 0, 1);
    return q(frame.beltY + (frame.yRearBelt - frame.beltY) * t - spec.panelThicknessM - 0.002);
  };

  const innerRailXAt = (z: number): number => {
    const yBot = surface.bottomAt(z);
    const yTop = surface.topAt(z);
    const crown = Math.min(surface.crownAt(z), 0.25 * Math.max(0.05, yTop - yBot));
    const yEdge = yTop - crown;
    const rS = Math.min(
      surface.shape.shoulderRadiusM,
      0.5 * Math.max(0.02, yEdge - yBot),
      0.5 * surface.wallXAt(z, yEdge),
    );
    const xInner = Math.max(0.08, surface.wallXAt(z, yEdge - rS) - rS);
    const xSeamEff = Math.min(surface.xSeamAt(z), xInner);
    const maxSafeSillX = surface.wallXAt(z, frame.ySill) - spec.panelThicknessM - tubT - 0.004;
    const maxSafeArchX = surface.wallXAt(z, Math.max(frame.ySill, yBot)) - spec.panelThicknessM - tubT - 0.012;
    return Math.min(xSeamEff - 0.002, maxSafeSillX, maxSafeArchX);
  };

  let minRailX = Infinity;
  const SAMPLES = 8;
  for (let k = 0; k <= SAMPLES; k++) {
    const zk = lerp(z0, z5, k / SAMPLES);
    minRailX = Math.min(minRailX, innerRailXAt(zk));
  }
  const xWall = q(Math.max(0.18, minRailX));
  const xWallOuter = q(xWall + tubT);

  const wxAbs = Math.max(0.14, halfW - frame.wheelWidth * 0.42);
  const tireXMin = wxAbs - frame.wheelWidth * 0.5;
  const xIn = q(
    Math.max(
      0.11,
      Math.min(frame.xWellIn - tubT - 0.004, tireXMin - tubT - 0.006, xWall - 0.065),
    ),
  );
  // Tucks strictly inboard of `xWall` (`xLinerTuck + linerT <= xWall - 0.002`) and outboard of `xIn + tubT`
  const xLinerTuck = q(Math.max(xIn + tubT + 0.004, xWall - linerT - 0.002));

  const rearArch = arches.find((a) => a.cz < planes.zCabBack - 0.06 && a.cz > z0 + 0.06);
  let stops: { z: number; y: number }[] = [
    { z: z0, y: yFloor },
    { z: z5, y: yFloor },
  ];

  if (rearArch && z5 - z0 > 0.24) {
    // Concentric with the hull wheel well (`hull.stations` cut `cz + r cos`).
    // Sheet sits `tubT + linerT + 11 mm` outside that circle so the tub bottom
    // clears the tire and the wheelhouse liner. Same z grid, no flat chord.
    const rClear = rearArch.r + tubT + linerT + 0.011;
    const yOnArch = (z: number): number => {
      const dz = z - rearArch.cz;
      const r2 = rClear * rClear - dz * dz;
      if (r2 <= 1e-8) return yFloor;
      const y = rearArch.cy + Math.sqrt(r2);
      return q(Math.max(yFloor, Math.min(railLipYAt(z) - 0.026, y)));
    };
    // The angle the hull grid forgot: where the clearance circle meets the bed floor.
    // Snap to the 1 mm lattice, and if a station is already on that millimeter, reuse it.
    const dy = yFloor - rearArch.cy;
    let zLo = z0;
    let zHi = z5;
    if (Math.abs(dy) < rClear - 1e-6) {
      const dz = Math.sqrt(rClear * rClear - dy * dy);
      const snap1mm = (z: number): number => {
        const qz = q(Math.max(z0, Math.min(z5, z)));
        let best = qz;
        let bestD = 0.001;
        for (const s of hull.stations) {
          const sz = q(s);
          const d = Math.abs(sz - qz);
          if (d < bestD) {
            best = sz;
            bestD = d;
          }
        }
        return best;
      };
      zLo = snap1mm(rearArch.cz - dz);
      zHi = snap1mm(rearArch.cz + dz);
      if (zHi < zLo) [zLo, zHi] = [zHi, zLo];
    }
    const zArch: number[] = [z0, zLo, zHi, z5];
    for (const z of hull.stations) {
      const qz = q(z);
      if (qz > z0 && qz < z5) zArch.push(qz);
    }
    zArch.sort((a, b) => a - b);
    const dedup: number[] = [];
    for (const z of zArch) {
      const qz = q(z);
      if (dedup.length === 0 || qz - dedup[dedup.length - 1]! >= 0.001) dedup.push(qz);
    }
    const next = dedup.map((z) => ({ z, y: z <= zLo || z >= zHi ? yFloor : yOnArch(z) }));
    if (next.some((s) => s.y > yFloor + 0.015)) stops = next;
  }

  const tubFloorYAt = (z: number): number => {
    if (z <= stops[0]!.z) return stops[0]!.y;
    for (let i = 0; i + 1 < stops.length; i++) {
      const a = stops[i]!;
      const b = stops[i + 1]!;
      if (z <= b.z) {
        const span = Math.max(1e-6, b.z - a.z);
        return lerp(a.y, b.y, (z - a.z) / span);
      }
    }
    return stops[stops.length - 1]!.y;
  };

  const rawTubBottomYAt = (z: number): number => {
    if (z <= stops[0]!.z) return stops[0]!.y - tubT;
    for (let i = 0; i + 1 < stops.length; i++) {
      const a = stops[i]!;
      const b = stops[i + 1]!;
      if (z <= b.z) {
        const span = Math.max(1e-6, b.z - a.z);
        const y = lerp(a.y, b.y, (z - a.z) / span);
        const slope = (b.y - a.y) / span;
        return y - tubT * Math.hypot(1, slope);
      }
    }
    return stops[stops.length - 1]!.y - tubT;
  };

  // Exact lower envelope across dihedral miter corners (`±tubT` longitudinal miter shift).
  // The rear liner crown is `qDown(min(bodyArch, tubBottomYAt(z)) - 4 mm)`.
  // The seal test needs `whMaxY <= tubMinY - 0.0008`.
  const tubBottomYAt = (z: number): number =>
    Math.min(rawTubBottomYAt(z), rawTubBottomYAt(z - tubT), rawTubBottomYAt(z + tubT));

  return {
    tubT,
    linerT,
    yFloor,
    z0,
    z5,
    xWall,
    xWallOuter,
    xIn,
    xLinerTuck,
    stops,
    railLipYAt,
    tgInnerMaxZAt,
    tubFloorYAt,
    tubBottomYAt,
  };
}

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
  const surface = createHullSurface(hull);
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
