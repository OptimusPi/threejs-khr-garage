import { spec as car2DoorTrunk } from './archetypes/car2DoorTrunk';
import { spec as car4DoorTrunk } from './archetypes/car4DoorTrunk';
import { spec as minivan } from './archetypes/minivan';
import { spec as suv4Door } from './archetypes/suv4Door';
import { DEFAULT_WHEEL_PUCK } from './wheelMaker';
import type { KolmogorovDriveTune } from './kolmogorovTune';
import type { HullShapeSpec } from './indexedHull';

export type VehicleArchetypeId = 'pickup' | 'pickup-ext' | 'car-2door-trunk' | 'car-4door-trunk' | 'minivan' | 'suv-4door';

/** True for every pickup-family archetype (standard cab + extended cab). */
export const isPickupArchetype = (id: VehicleArchetypeId): boolean => id === 'pickup' || id === 'pickup-ext';

export type FinishPresetId = 'cad-harlequin' | 'factory-gloss' | 'matte-primer' | 'kolmo-flat';
export type WheelPresetId = 'steelie' | 'rally' | 'five-spoke' | 'turbofan' | 'beadlock' | 'lunar-mesh';
export type ExportForwardAxis = '+Z' | '-Z';
export type GarageMode = 'build' | 'trace' | 'paint' | 'test' | 'evolve';
export type PartOffsetMap = Record<string, [number, number, number]>;

export type VehicleSemanticRole =
  | 'chassis'
  | 'hood'
  | 'fender'
  | 'engine'
  | 'radiator'
  | 'door_fl'
  | 'door_fr'
  | 'door_rl'
  | 'door_rr'
  | 'door_slide_l'
  | 'door_slide_r'
  | 'tailgate'
  | 'trunk'
  | 'moonroof'
  | 'glass'
  | 'wheel'
  | 'thruster'
  | 'mirror'
  | 'steering_wheel'
  | 'shifter'
  | 'seat'
  | 'bumper'
  | 'static_part';

export interface WheelPuckSpec {
  preset?: WheelPresetId;
  sides: number;
  radius: number;
  width: number;
  rimRatio: number;
  cullInnerBackface: boolean;
}

export type ShapeExtrudePlaneId = 'side-zy' | 'front-xy' | 'top-xz';

export interface CustomShapePartSpec {
  id: string;
  name: string;
  plane: ShapeExtrudePlaneId;
  outer: [number, number][];
  holes: [number, number][][];
  thicknessM: number;
  bevelM: number;
  cornerRadiusM?: number;
  bendAngleDeg?: number;
  bendOffsetM?: number;
  bendRadiusM?: number;
  bendAxis?: 'u' | 'v';
  mirrorX: boolean;
  position: [number, number, number];
  colorHex: string;
  role: VehicleSemanticRole;
}

export type VehicleShapeOverrides = Partial<Pick<
  ArchetypeSpec,
  | 'lengthM' | 'widthM' | 'chassisBottomY' | 'beltlineY' | 'roofY'
  | 'hoodLenM' | 'cabLenM' | 'rearLenM'
  | 'hoodSlopeDeg' | 'windshieldDeg' | 'backlightDeg' | 'tumblehomeDeg' | 'approachDeg' | 'departureDeg'
  | 'noseTaperRatio' | 'tailTaperRatio' | 'rockerTuckM' | 'trunkSlopeDeg' | 'tailRakeDeg'
  | 'baseMassKg' | 'engineHp'
>>;

export interface VehicleLoadout {
  archetype: VehicleArchetypeId;
  finish: FinishPresetId;
  drivetrain: 'rwd' | 'fwd' | 'awd';
  wheelPuck: WheelPuckSpec;
  wheelbaseScale: number;
  trackScale: number;
  rideHeightM: number;
  suspensionTravelM: number;
  dualExhaust: boolean;
  moonroof: boolean;
  fenderFlares: boolean;
  addThrusters: boolean;
  thrusterThrustN: number;
  seatStyle: 'bucket' | 'bench';
  mirrorStyle: 'stock' | 'aero' | 'tow';
  /** `pickup-ext` only: add rear doors (extended-cab 4-door option). */
  fourDoor?: boolean;
  /** Unified indexed-hull tessellation LOD (`1..4`, default `1`). */
  hullLod?: 1 | 2 | 3 | 4;
  /** Unified indexed-hull curvature & feature-line parameters (`HullShapeSpec`). */
  hullShape?: Partial<HullShapeSpec>;
  bodyColorHex?: string;
  shape?: VehicleShapeOverrides;
  customShapes?: CustomShapePartSpec[];
  tune?: KolmogorovDriveTune;
}

export interface ChassisColliderBox {
  name: string;
  size: [number, number, number];
  center: [number, number, number];
  rotation?: [number, number, number];
}

export interface KhrJointSpec {
  nodeName: string;
  connectedNodeName: string;
  role: VehicleSemanticRole;
  kind: 'revolute' | 'prismatic' | 'fixed';
  axis: [number, number, number];
  limits: [number, number];
  stiffness: number;
  damping: number;
  massKg: number;
  breakawayImpulseNs: number;
  colliderSize?: [number, number, number];
}

export interface MassSummary {
  totalMassKg: number;
  chassisMassKg: number;
  centerOfMass: [number, number, number];
  /** Explicit design-constraint adjustments applied to requested part masses. */
  clampWarnings?: string[];
}

export interface EcctrlWheelMeta {
  name: string;
  position: [number, number, number];
  radius: number;
  width: number;
  /** Ecctrl cast length (`rayLength`), always `radius + sag` for procedural wheels. */
  travel: number;
  /** Static spring compression used by KHR to solve the crown mount. */
  sag: number;
  steer: boolean;
  drive: boolean;
  brake: boolean;
  driveTorqueWeight?: number;
  tireGripFactor?: number;
}

const r3Spec = (n: number) => Math.round(n * 1000) / 1000;

/**
 * Canonical KHR/Ecctrl wheel metadata enforcing `travel = radius + sag` so
 * `solveWheelLoads` places `ShapeCastWheel` on the tire crown (`hub + radius`).
 */
export function buildCrownWheelMeta(
  opts: Omit<EcctrlWheelMeta, 'travel' | 'radius' | 'width' | 'sag'> & { radius: number; width: number; sag: number },
): EcctrlWheelMeta {
  const radius = r3Spec(opts.radius);
  const width = r3Spec(opts.width);
  const sag = r3Spec(opts.sag);
  return {
    ...opts,
    radius,
    width,
    sag,
    travel: r3Spec(radius + sag),
  };
}

/** Root-local Y of the lowest ShapeCastWheel contact patch (hub Y minus radius). */
export function wheelContactPlaneY(wheels: readonly EcctrlWheelMeta[]): number {
  if (wheels.length === 0) return 0;
  return Math.min(...wheels.map((wheel) => wheel.position[1] - wheel.radius));
}

export interface EcctrlPropellerMeta {
  name: string;
  position: [number, number, number];
  rotation: [number, number, number];
  maxThrust: number;
  torqueRatio: number;
  invertThrust: boolean;
  invertTorque: boolean;
  boostMultiplier?: number;
  idleSpin?: number;
  parentJointNode?: string;
}

export interface GlbValidationReport {
  valid: boolean;
  errors: string[];
}

export interface ImportGateConfig {
  fileName: string;
  rawBuffer: ArrayBuffer;
  rotDeg: [number, number, number];
  targetLengthM: number;
  useOriginalUv: boolean;
  rawSizeM: [number, number, number];
  rawTriCount?: number;
  maxTargetTris?: number;
  hasNativeKhr?: boolean;
  nativeWheelCount?: number;
  nativeJointCount?: number;
}

export interface PaintPartEntry {
  id: number;
  name: string;
  role: VehicleSemanticRole;
  colorHex: string;
  visible: boolean;
  locked?: boolean;
  triCount: number;
}

/**
 * Logical 3D coordinate + angle specification for any procedural vehicle or craft:
 * - Z stations: `hoodLenM` + `cabLenM` + `rearLenM` = `lengthM` (`+Z` front, `-Z` rear)
 * - Y heights: `chassisBottomY`, `beltlineY`, `roofY` are meters above the tire contact.
 *   The built scene puts `y = 0` on the tire crown (hub at `-radius`, contact at `-2 * radius`).
 * - Explicit angles (degrees): `hoodSlopeDeg`, `windshieldDeg` (from horizontal),
 *   `backlightDeg` (from horizontal), `tumblehomeDeg` (from vertical),
 *   `approachDeg` & `departureDeg` (lower bumper ramp clearance bevels)
 */
export interface ArchetypeSpec {
  id: VehicleArchetypeId;
  label: string;
  shortLabel: string;
  lengthM: number;
  widthM: number;
  chassisBottomY: number;
  beltlineY: number;
  roofY: number;
  hoodLenM: number;
  cabLenM: number;
  rearLenM: number;
  hoodSlopeDeg: number;
  windshieldDeg: number;
  backlightDeg: number;
  tumblehomeDeg: number;
  approachDeg: number;
  departureDeg: number;
  noseTaperRatio: number;
  tailTaperRatio: number;
  rockerTuckM: number;
  trunkSlopeDeg: number;
  tailRakeDeg: number;
  axleZList: number[];
  defaultThrusters: boolean;
  baseMassKg: number;
  engineHp: number;
}

/** Shared manufacturing gauges for procedural ground-vehicle assemblies. */
export const VEHICLE_GAUGE = {
  bodyPanelThicknessM: 0.02,
  cabFrameWidthM: 0.06,
  glassThicknessM: 0.01,
  dashboardDepthM: 0.3,
  dashboardHeightM: 0.22,
  seatCushionThicknessM: 0.11,
  seatCushionDepthM: 0.42,
  seatPedestalWidthFraction: 0.6,
  seatPedestalDepthFraction: 0.72,
  windowLinerShaveM: 0.002,
  pickupRearWindowDropM: 0,
  moonroofMinRoofLenM: 0.42,
  moonroofHalfWidthFraction: 0.68,
  moonroofSpanFraction: 0.44,
  moonroofSpanMaxM: 0.68,
} as const;

export const ARCHETYPE_SPECS: Record<VehicleArchetypeId, ArchetypeSpec> = {
  pickup: {
    id: 'pickup', label: 'Kolmogorov Pickup', shortLabel: 'Pickup',
    lengthM: 4.55, widthM: 1.78, chassisBottomY: 0.32, beltlineY: 0.92, roofY: 1.52,
    hoodLenM: 1.32, cabLenM: 1.52, rearLenM: 1.71,
    hoodSlopeDeg: 9.5, windshieldDeg: 52, backlightDeg: 76, tumblehomeDeg: 14.5, approachDeg: 36, departureDeg: 32,
    noseTaperRatio: 0.05, tailTaperRatio: 0.03, rockerTuckM: 0.035, trunkSlopeDeg: 0, tailRakeDeg: 4,
    axleZList: [1.46, -1.36], defaultThrusters: false, baseMassKg: 1460, engineHp: 292,
  },
  'pickup-ext': {
    id: 'pickup-ext', label: 'Kolmogorov Pickup Extended Cab', shortLabel: 'Ext Cab',
    lengthM: 5.3, widthM: 1.78, chassisBottomY: 0.32, beltlineY: 0.92, roofY: 1.52,
    hoodLenM: 1.32, cabLenM: 2.1, rearLenM: 1.88,
    hoodSlopeDeg: 9.5, windshieldDeg: 52, backlightDeg: 76, tumblehomeDeg: 14.5, approachDeg: 36, departureDeg: 32,
    noseTaperRatio: 0.05, tailTaperRatio: 0.03, rockerTuckM: 0.035, trunkSlopeDeg: 0, tailRakeDeg: 4,
    axleZList: [1.8, -1.5], defaultThrusters: false, baseMassKg: 1580, engineHp: 292,
  },
  'car-2door-trunk': car2DoorTrunk,
  'car-4door-trunk': car4DoorTrunk,
  'minivan': minivan,
  'suv-4door': suv4Door,
};

export const DEFAULT_LOADOUT: VehicleLoadout = {
  archetype: 'pickup',
  finish: 'cad-harlequin',
  drivetrain: 'rwd',
  wheelPuck: { ...DEFAULT_WHEEL_PUCK },
  wheelbaseScale: 1.0,
  trackScale: 1.0,
  rideHeightM: 0.0,
  suspensionTravelM: 0.36,
  dualExhaust: false,
  moonroof: false,
  fenderFlares: false,
  addThrusters: false,
  thrusterThrustN: 8500,
  seatStyle: 'bucket',
  mirrorStyle: 'stock',
  hullLod: 1,
  hullShape: undefined,
  bodyColorHex: undefined,
  shape: undefined,
  customShapes: [],
};

export const HARLEQUIN_PALETTE: Record<string, number> = {
  chassis: 0x5eead4,
  bumper_front: 0xe25aa8,
  bumper_rear: 0x5da949,
  grille: 0x84c93b,
  hood: 0x3b6bc4,
  fender: 0x0ea5e9,
  fender_flare: 0x9b55c7,
  rocker: 0x8b4cc7,
  cab_roof: 0xf4be37,
  cab_back: 0xf472b6,
  door_front: 0xd1322c,
  door_rear: 0xc93b98,
  door_slide: 0x2d8a4e,
  bed_quarter: 0x2d8a4e,
  bed_inner: 0xe5862e,
  tailgate: 0x9b55c7,
  trunk: 0xe5862e,
  interior_seat: 0x6f737a,
  interior_dash: 0x33373f,
  interior_wheel: 0x5c3e2e,
  exhaust: 0x9ea5b0,
  thruster: 0xf97316,
  engine: 0xb91c1c,
  gearbox: 0x64748b,
  fuel_tank: 0xd97706,
};

export function resolvePanelColor(
  slot: keyof typeof HARLEQUIN_PALETTE,
  finish: FinishPresetId,
  bodyColorHex?: string,
): number {
  if (finish === 'cad-harlequin') return HARLEQUIN_PALETTE[slot] ?? 0x71717a;
  const customBody =
    bodyColorHex && /^#?[0-9a-fA-F]{6}$/.test(bodyColorHex)
      ? Number.parseInt(bodyColorHex.replace('#', ''), 16)
      : undefined;
  if (slot === 'exhaust') return 0x9ea5b0;
  if (finish === 'matte-primer') {
    if (slot === 'chassis' || slot === 'bumper_front' || slot === 'bumper_rear' || slot === 'fender_flare' || slot === 'rocker') return 0x23262b;
    if (slot === 'grille') return 0x181a1e;
    if (slot.startsWith('interior_')) return HARLEQUIN_PALETTE[slot];
    return customBody ?? 0x7a808a;
  }
  if (finish === 'kolmo-flat') {
    if (slot === 'bumper_front' || slot === 'bumper_rear' || slot === 'fender_flare' || slot === 'rocker') return 0x262626;
    if (slot === 'bed_inner') return 0x2c2c2c;
    if (slot.startsWith('interior_')) return HARLEQUIN_PALETTE[slot];
    return customBody ?? 0xc63a2b;
  }
  if (slot === 'chassis' || slot === 'fender_flare' || slot === 'rocker' || slot === 'bumper_front' || slot === 'bumper_rear') return 0x202328;
  if (slot === 'grille') return 0x1b1e23;
  if (slot === 'bed_inner') return 0x25282e;
  if (slot.startsWith('interior_')) return HARLEQUIN_PALETTE[slot];
  return customBody ?? 0x2563eb;
}

export const PAINT_ROLE_OPTIONS: { role: VehicleSemanticRole; label: string; colorHex: string }[] = [
  { role: 'chassis', label: 'Chassis / Floorplate', colorHex: '#3f3f46' },
  { role: 'hood', label: 'Hood (Revolute)', colorHex: '#3b6bc4' },
  { role: 'fender', label: 'Fender (Breakaway)', colorHex: '#0ea5e9' },
  { role: 'engine', label: 'Engine (Breakaway)', colorHex: '#b91c1c' },
  { role: 'radiator', label: 'Radiator (Breakaway)', colorHex: '#64748b' },
  { role: 'door_fl', label: 'Door FL (Revolute)', colorHex: '#d1322c' },
  { role: 'door_fr', label: 'Door FR (Revolute)', colorHex: '#ef4444' },
  { role: 'door_rl', label: 'Door RL (Revolute)', colorHex: '#ea580c' },
  { role: 'door_rr', label: 'Door RR (Revolute)', colorHex: '#f97316' },
  { role: 'door_slide_l', label: 'Sliding Door L (Prismatic)', colorHex: '#dc2626' },
  { role: 'door_slide_r', label: 'Sliding Door R (Prismatic)', colorHex: '#b91c1c' },
  { role: 'tailgate', label: 'Tailgate (Revolute)', colorHex: '#c93b98' },
  { role: 'trunk', label: 'Trunk / Liftgate (Revolute)', colorHex: '#a855f7' },
  { role: 'moonroof', label: 'Moonroof (Prismatic)', colorHex: '#38bdf8' },
  { role: 'glass', label: 'Glass / Windshield', colorHex: '#7dd3fc' },
  { role: 'wheel', label: 'Wheel (ShapeCastWheel)', colorHex: '#14b8a6' },
  { role: 'thruster', label: 'Thruster (ThrustPropeller)', colorHex: '#f59e0b' },
  { role: 'mirror', label: 'Mirror (with Plane AABB)', colorHex: '#ec4899' },
  { role: 'steering_wheel', label: 'Steering Wheel (+IK)', colorHex: '#a16207' },
  { role: 'shifter', label: 'Shifter (+IK)', colorHex: '#ca8a04' },
  { role: 'seat', label: 'Seat (+IK)', colorHex: '#6b7280' },
  { role: 'bumper', label: 'Bumper / Boom (Breakaway)', colorHex: '#e25aa8' },
  { role: 'static_part', label: 'Static Body Panel', colorHex: '#2d8a4e' },
];
