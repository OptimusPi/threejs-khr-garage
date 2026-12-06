/**
 * Kolmogorov vehicle blueprint — the named spec sheet.
 *
 * Every "random number" that used to be buried inside `vehicleBuilder.ts` as an
 * opaque multiplier (`6 * U`, `18 * U`, `wheelR * 0.72`, `0.04`, ...) lives here
 * with a NAME, a unit and a doc comment. This file is the single source of truth
 * for the pickup's shape, so a human or a bot can read and tune the recipe.
 */

// ============================================================================
// Station-grid gauges
// ============================================================================
// `U` inside vehicleBuilder is one body-panel thickness (0.02 m). Most lower-body
// heights are expressed in whole multiples of U so panels always meet on exact
// shared-corner vertices. Ratios and degree ranges are unitless.
export const STATION_GAUGE = {
  // --- Ride / suspension ------------------------------------------------------
  /** Minimum fraction of tire radius the belly must clear at full bump. */
  minBellyClearanceTireRatio: 0.72,
  /** Extra air (m) kept under the belly after suspension bump drop. */
  bellyBumpGapM: 0.04,
  /** Static suspension sag as a fraction of total travel. */
  sagRatio: 0.35,
  /** Hard cap on sag (never sink more than this even at huge travel). */
  maxSagRatio: 0.85,

  // --- Lower-body probe heights (multiples of U) ------------------------------
  /** Rocker/sill line sits this many panel thicknesses above the floor. */
  sillAboveFloorU: 3,
  /** Front nose belt drops no lower than this many U above the floor. */
  noseBeltAboveFloorU: 10,
  /** Rear decklid belt drops no lower than this many U above the floor. */
  rearBeltAboveFloorU: 10,
  /** Beltline minimum height above the floor. */
  beltAboveFloorU: 16,
  /** Minimum greenhouse (cab glass) height between belt and roof. */
  greenhouseMinHeightU: 13,
  /** Minimum roof length along Z before the backlight falls. */
  roofMinLengthU: 12,

  // --- Wheel arch -------------------------------------------------------------
  /** Arch crown stands at least this much above the sill. */
  archCrownAboveSillU: 3,
  /** Arch crown stands at least this much above ride-height lift. */
  archCrownAboveLiftU: 1,
  /** Belt stays at least this much above the arch crown. */
  archClearAboveCrownU: 2,
  /** Tight 1-gauge (2 cm) arch lip clearance over ShapeCastWheel tire (wheels are shape casts, not Rapier colliders). */
  archClearanceAboveTireU: 1,
  /** Arch ends stop this many U short of the body ends. */
  archEndGapU: 2,
  /** Half-gap between overlapping arches sharing a body side. */
  archMidGapU: 1,
  /** Rear arches stop this many U forward of the front clip. */
  rearArchFrontStopU: 10,
  /** `THREE.Path` divisions for the concentric arch (3 → 7 pts / 6 facets). */
  arcDivisions: 3,

  // --- Cross-section (X) insets (multiples of U) ------------------------------
  /** Minimum half-width of the front-clip body seam. */
  seamMinHalfWidthU: 14,
  /** Front-clip seam inset from the full half-width. */
  seamInsetFromHalfU: 7,
  /** Minimum roof half-width (keeps the green glass from pinching shut). */
  roofMinHalfWidthU: 16,
  /** Minimum inner roof (rain-gutter) half-width. */
  roofInnerMinHalfWidthU: 11,
  /** Rain-gutter inset from roof outer edge. */
  roofGutterInsetU: 3,
  /** Minimum inboard wheel-well wall half-width. */
  wellInnerMinHalfWidthU: 12,
  /** Clearance between the well wall and the front-clip seam. */
  wellSeamGapU: 1,
  /** Tight 1.5-gauge (3 cm) inboard wheel-well clearance to tire sidewall. */
  wellTireClearanceU: 1.5,

  // --- Glass runs --------------------------------------------------------------
  /** Minimum windshield run (roof overhang) along Z. */
  windshieldRunMinU: 6,
  /** Minimum backlight run along Z. */
  backlightRunMinU: 3,
  /** Max glass run expressed as a fraction of the cab length. */
  glassRunMaxCabFraction: 0.5,

  // --- Angle clamp ranges (degrees) -------------------------------------------
  windshieldDegRange: [22, 82] as const,
  backlightDegRange: [20, 90] as const,
  hoodSlopeDegRange: [0, 38] as const,
  trunkSlopeDegRange: [0, 32] as const,
  tailRakeDegRange: [0, 28] as const,
  tumblehomeDegRange: [2, 26] as const,
  taperRatioRange: [0, 0.35] as const,
  rockerTuckRangeM: [0, 0.14] as const,
} as const;

// ============================================================================
// Parameter schema (Phase 4 fuel — auto-generated sliders read this table)
// ============================================================================
export type ParamKind = 'length' | 'angle' | 'count';
export type ParamGroup = 'body' | 'cab' | 'bed' | 'stance' | 'wheels';

export interface ParamDef {
  key: string;
  label: string;
  unit: string;
  kind: ParamKind;
  group: ParamGroup;
  min: number;
  max: number;
  step: number;
  default: number;
}

/**
 * v1 knob list for the pickup. Maps onto `ArchetypeSpec` shape fields and
 * `VehicleLoadout` stance/wheel fields. Phase 4 turns this table into sliders so
 * no control is ever hand-written again.
 */
export const PICKUP_PARAMS: ParamDef[] = [
  // body
  { key: 'lengthM', label: 'Length', unit: 'm', kind: 'length', group: 'body', min: 3.6, max: 6.2, step: 0.05, default: 4.55 },
  { key: 'widthM', label: 'Width', unit: 'm', kind: 'length', group: 'body', min: 1.5, max: 2.3, step: 0.02, default: 1.78 },
  { key: 'beltlineY', label: 'Beltline', unit: 'm', kind: 'length', group: 'body', min: 0.7, max: 1.15, step: 0.02, default: 0.92 },
  { key: 'hoodLenM', label: 'Hood length', unit: 'm', kind: 'length', group: 'body', min: 0.7, max: 1.8, step: 0.05, default: 1.32 },
  { key: 'hoodSlopeDeg', label: 'Hood slope', unit: '°', kind: 'angle', group: 'body', min: 0, max: 20, step: 0.5, default: 9.5 },
  { key: 'noseTaperRatio', label: 'Nose taper', unit: '×', kind: 'length', group: 'body', min: 0, max: 0.35, step: 0.01, default: 0.05 },
  { key: 'tailTaperRatio', label: 'Tail taper', unit: '×', kind: 'length', group: 'body', min: 0, max: 0.35, step: 0.01, default: 0.03 },
  { key: 'rockerTuckM', label: 'Rocker tuck', unit: 'm', kind: 'length', group: 'body', min: 0, max: 0.14, step: 0.005, default: 0.035 },
  { key: 'approachDeg', label: 'Approach angle', unit: '°', kind: 'angle', group: 'body', min: 15, max: 45, step: 1, default: 36 },
  { key: 'departureDeg', label: 'Departure angle', unit: '°', kind: 'angle', group: 'body', min: 15, max: 45, step: 1, default: 32 },

  // cab
  { key: 'cabLenM', label: 'Cab length', unit: 'm', kind: 'length', group: 'cab', min: 0.9, max: 2.2, step: 0.05, default: 1.52 },
  { key: 'roofY', label: 'Roof height', unit: 'm', kind: 'length', group: 'cab', min: 1.1, max: 2.1, step: 0.02, default: 1.52 },
  { key: 'windshieldDeg', label: 'Windshield', unit: '°', kind: 'angle', group: 'cab', min: 30, max: 70, step: 1, default: 52 },
  { key: 'backlightDeg', label: 'Backlight', unit: '°', kind: 'angle', group: 'cab', min: 20, max: 90, step: 1, default: 76 },
  { key: 'tumblehomeDeg', label: 'Tumblehome', unit: '°', kind: 'angle', group: 'cab', min: 2, max: 18, step: 0.5, default: 14.5 },

  // bed / rear
  { key: 'rearLenM', label: 'Bed length', unit: 'm', kind: 'length', group: 'bed', min: 0.6, max: 2.6, step: 0.05, default: 1.71 },
  { key: 'trunkSlopeDeg', label: 'Decklid slope', unit: '°', kind: 'angle', group: 'bed', min: 0, max: 32, step: 1, default: 0 },
  { key: 'tailRakeDeg', label: 'Tail rake', unit: '°', kind: 'angle', group: 'bed', min: 0, max: 28, step: 1, default: 4 },

  // stance
  { key: 'chassisBottomY', label: 'Belly height', unit: 'm', kind: 'length', group: 'stance', min: 0.14, max: 0.55, step: 0.01, default: 0.32 },
  { key: 'wheelbaseScale', label: 'Wheelbase', unit: '×', kind: 'length', group: 'stance', min: 0.82, max: 1.25, step: 0.02, default: 1.0 },
  { key: 'trackScale', label: 'Track', unit: '×', kind: 'length', group: 'stance', min: 0.85, max: 1.25, step: 0.02, default: 1.0 },
  { key: 'rideHeightM', label: 'Lift', unit: 'm', kind: 'length', group: 'stance', min: 0, max: 0.32, step: 0.01, default: 0 },
  { key: 'suspensionTravelM', label: 'Travel', unit: 'm', kind: 'length', group: 'stance', min: 0.18, max: 0.5, step: 0.01, default: 0.36 },

  // wheels
  { key: 'wheelPuck.radius', label: 'Tire radius', unit: 'm', kind: 'length', group: 'wheels', min: 0.24, max: 0.6, step: 0.01, default: 0.36 },
  { key: 'wheelPuck.width', label: 'Tire width', unit: 'm', kind: 'length', group: 'wheels', min: 0.14, max: 0.42, step: 0.01, default: 0.24 },
  { key: 'wheelPuck.sides', label: 'Puck facets', unit: '-gon', kind: 'count', group: 'wheels', min: 5, max: 20, step: 1, default: 12 },
];

import {
  ARCHETYPE_SPECS,
  DEFAULT_LOADOUT,
  type ArchetypeSpec,
  type FinishPresetId,
  type VehicleArchetypeId,
  type VehicleLoadout,
  type VehicleShapeOverrides,
  type WheelPresetId,
} from './vehicleSpecs';

const LOADOUT_DIRECT_KEYS = new Set(['wheelbaseScale', 'trackScale', 'rideHeightM', 'suspensionTravelM']);
const r2 = (n: number) => Math.round(n * 100) / 100;

export function readBlueprintParam(
  loadout: VehicleLoadout,
  spec: ArchetypeSpec,
  def: ParamDef,
): number {
  if (def.key.startsWith('wheelPuck.')) {
    const sub = def.key.slice('wheelPuck.'.length) as 'radius' | 'width' | 'sides';
    return loadout.wheelPuck[sub];
  }
  if (LOADOUT_DIRECT_KEYS.has(def.key)) {
    return loadout[def.key as 'wheelbaseScale' | 'trackScale' | 'rideHeightM' | 'suspensionTravelM'];
  }
  const shapeKey = def.key as keyof VehicleShapeOverrides;
  return loadout.shape?.[shapeKey] ?? spec[shapeKey] ?? def.default;
}

export function patchBlueprintParam(
  loadout: VehicleLoadout,
  key: string,
  rawValue: number,
): Partial<VehicleLoadout> {
  const def = PICKUP_PARAMS.find((p) => p.key === key);
  const value = def ? Math.min(def.max, Math.max(def.min, rawValue)) : rawValue;
  if (key.startsWith('wheelPuck.')) {
    const sub = key.slice('wheelPuck.'.length) as 'radius' | 'width' | 'sides';
    return { wheelPuck: { ...loadout.wheelPuck, [sub]: sub === 'sides' ? Math.round(value) : value } };
  }
  if (LOADOUT_DIRECT_KEYS.has(key)) {
    return { [key]: value } as Partial<VehicleLoadout>;
  }
  const base = ARCHETYPE_SPECS[loadout.archetype] ?? ARCHETYPE_SPECS.pickup;
  const ov = loadout.shape;
  if (key === 'lengthM') {
    const h = ov?.hoodLenM ?? base.hoodLenM;
    const c = ov?.cabLenM ?? base.cabLenM;
    const r = ov?.rearLenM ?? base.rearLenM;
    const scale = value / Math.max(0.5, h + c + r);
    const hoodLenM = r4(h * scale);
    const cabLenM = r4(c * scale);
    const rearLenM = r4(Math.max(0.2, value - hoodLenM - cabLenM));
    return { shape: { ...ov, lengthM: value, hoodLenM, cabLenM, rearLenM } };
  }
  if (key === 'hoodLenM' || key === 'cabLenM' || key === 'rearLenM') {
    const nextShape = { ...ov, [key]: value };
    const h = nextShape.hoodLenM ?? base.hoodLenM;
    const c = nextShape.cabLenM ?? base.cabLenM;
    const r = nextShape.rearLenM ?? base.rearLenM;
    return { shape: { ...nextShape, lengthM: r4(h + c + r) } };
  }
  return { shape: { ...ov, [key]: value } };
}

// ============================================================================
// 4-Byte (uint32) Kolmogorov Car Gene (Exact 2^32 Bijection)
// ============================================================================
// Packs silhouette + simplex station fractions + finish/paint palette + wheel
// preset + stance + boosters into one lossless 32-bit unsigned integer (`0xXXXXXXXX`):
//   bit  0      (1b): archetype       (0 = pickup, 1 = sedan)
//   bits 1..2   (2b): drivetrain+dual (0 = rwd, 1 = fwd, 2 = awd, 3 = awd+dualExhaust)
//   bits 3..6   (4b): paint+finish    (16-slot curated palette: Harlequin, Primer, Kolmo, Beige #d8c3a5, etc.)
//   bits 7..8   (2b): wheelPreset     (0 = steelie, 1 = five-spoke, 2 = turbofan, 3 = beadlock)
//   bits 9..11  (3b): lengthM         [3.60 .. 6.20 m]
//   bits 12..14 (3b): widthM          [1.50 .. 2.30 m]
//   bits 15..17 (3b): roofY           [1.10 .. 2.10 m]
//   bits 18..19 (2b): hoodFrac        [0.20 .. 0.36] of lengthM (min 0.72 m >= slider min)
//   bits 20..21 (2b): cabFrac         [0.26 .. 0.44] of lengthM (min 0.936 m; hood+cab <= 0.80 -> rearFrac >= 0.20)
//   bits 22..24 (3b): backlightDeg    [20 .. 90 deg]
//   bits 25..26 (2b): rideHeightM     [0.00 .. 0.32 m]
//   bits 27..29 (3b): wheelPuck.radius[0.24 .. 0.60 m]
//   bit  30     (1b): fenderFlares    (0 | 1)
//   bit  31     (1b): addThrusters    (0 | 1)
export interface GenePaintPaletteSlot {
  finish: FinishPresetId;
  bodyColorHex?: string;
  label: string;
}

export const GENE_PAINT_PALETTE: readonly GenePaintPaletteSlot[] = [
  { finish: 'cad-harlequin', label: 'Harlequin CAD' },
  { finish: 'matte-primer', bodyColorHex: '#7a808a', label: 'Matte Primer' },
  { finish: 'kolmo-flat', bodyColorHex: '#c63a2b', label: 'Kolmo Red' },
  { finish: 'factory-gloss', bodyColorHex: '#2563eb', label: 'Gloss Blue' },
  { finish: 'factory-gloss', bodyColorHex: '#d8c3a5', label: 'Beige Hyper' },
  { finish: 'factory-gloss', bodyColorHex: '#14532d', label: 'Racing Green' },
  { finish: 'factory-gloss', bodyColorHex: '#f59e0b', label: 'Signal Amber' },
  { finish: 'kolmo-flat', bodyColorHex: '#ea580c', label: 'Baja Orange' },
  { finish: 'factory-gloss', bodyColorHex: '#e4e4e7', label: 'Chalk White' },
  { finish: 'factory-gloss', bodyColorHex: '#18181b', label: 'Asphalt Stealth' },
  { finish: 'factory-gloss', bodyColorHex: '#dc2626', label: 'Crimson Gloss' },
  { finish: 'factory-gloss', bodyColorHex: '#0891b2', label: 'Teal Telemetry' },
  { finish: 'matte-primer', bodyColorHex: '#4d5d53', label: 'Olive Drab' },
  { finish: 'kolmo-flat', bodyColorHex: '#eab308', label: 'Taxi Yellow' },
  { finish: 'kolmo-flat', bodyColorHex: '#38bdf8', label: 'Kolmo Cyan' },
  { finish: 'matte-primer', bodyColorHex: '#a8a29e', label: 'Warm Putty' },
];

const GENE_WHEELS: readonly WheelPresetId[] = ['steelie', 'five-spoke', 'turbofan', 'beadlock'];
const r4 = (n: number) => Math.round(n * 10000) / 10000;

function hexRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const v = Number.parseInt(clean, 16);
  return [(v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff];
}

function encodePaintPaletteIndex(finish: FinishPresetId, bodyColorHex?: string): number {
  if (finish === 'cad-harlequin') return 0;
  const targetHex = (
    bodyColorHex && /^#?[0-9a-fA-F]{6}$/.test(bodyColorHex)
      ? `#${bodyColorHex.replace('#', '').toLowerCase()}`
      : finish === 'matte-primer'
        ? '#7a808a'
        : finish === 'kolmo-flat'
          ? '#c63a2b'
          : '#2563eb'
  );
  const [tr, tg, tb] = hexRgb(targetHex);
  let bestIdx = finish === 'matte-primer' ? 1 : finish === 'kolmo-flat' ? 2 : 3;
  let bestDist = Infinity;
  for (let i = 1; i < GENE_PAINT_PALETTE.length; i++) {
    const slot = GENE_PAINT_PALETTE[i]!;
    if (slot.finish !== finish || !slot.bodyColorHex) continue;
    const [sr, sg, sb] = hexRgb(slot.bodyColorHex);
    const d = (tr - sr) ** 2 + (tg - sg) ** 2 + (tb - sb) ** 2;
    if (d < bestDist) {
      bestDist = d;
      bestIdx = i;
    }
  }
  return bestIdx & 0xf;
}

function encodeWheelBits(preset?: WheelPresetId): number {
  if (preset === 'five-spoke' || preset === 'rally') return 1;
  if (preset === 'turbofan' || preset === 'lunar-mesh') return 2;
  if (preset === 'beadlock') return 3;
  return 0;
}

function quantizeBits(val: number, min: number, max: number, bits: number): number {
  const maxStep = (1 << bits) - 1;
  const t = Math.min(1, Math.max(0, (val - min) / (max - min)));
  return Math.round(t * maxStep) & maxStep;
}

function dequantizeExact(code: number, min: number, max: number, bits: number): number {
  const maxStep = (1 << bits) - 1;
  return min + ((code & maxStep) / maxStep) * (max - min);
}

/** The low word remains the legacy shape gene. A fifth byte preserves the body variant. */
export const GENE_WORD = 0x100000000;
const EXTENDED_ARCHETYPES = ['pickup-ext', 'pickup-ext', 'car-4door-trunk', 'minivan', 'suv-4door'] as const;
function variantCode(loadout: VehicleLoadout): number {
  if (loadout.archetype === 'pickup-ext') return loadout.fourDoor ? 2 : 1;
  if (loadout.archetype === 'car-4door-trunk') return 3;
  if (loadout.archetype === 'minivan') return 4;
  return loadout.archetype === 'suv-4door' ? 5 : 0;
}
export function packKolmogorovGene(loadout: VehicleLoadout): number {
  const base = ARCHETYPE_SPECS[loadout.archetype];
  const ov = loadout.shape;
  const hasStations = ov?.hoodLenM !== undefined || ov?.cabLenM !== undefined || ov?.rearLenM !== undefined;
  const hoodM = ov?.hoodLenM ?? base.hoodLenM;
  const cabM = ov?.cabLenM ?? base.cabLenM;
  const rearM = ov?.rearLenM ?? base.rearLenM;
  const stationSum = Math.max(1.8, hoodM + cabM + rearM);
  const lengthM = ov?.lengthM ?? (hasStations ? stationSum : base.lengthM);
  const hoodFrac = hoodM / stationSum;
  const cabFrac = cabM / stationSum;
  const widthM = ov?.widthM ?? base.widthM;
  const roofY = ov?.roofY ?? base.roofY;
  const backlightDeg = ov?.backlightDeg ?? base.backlightDeg;

  const archBit = loadout.archetype === 'car-2door-trunk' ? 1 : 0;
  const dtBits =
    loadout.drivetrain === 'fwd'
      ? 1
      : loadout.drivetrain === 'awd'
        ? loadout.dualExhaust ? 3 : 2
        : 0;
  const paintBits = encodePaintPaletteIndex(loadout.finish, loadout.bodyColorHex);
  const wheelBits = encodeWheelBits(loadout.wheelPuck.preset);
  const lenBits = quantizeBits(lengthM, 3.6, 6.2, 3);
  const widBits = quantizeBits(widthM, 1.5, 2.3, 3);
  const roofBits = quantizeBits(roofY, 1.1, 2.1, 3);
  const hoodBits = quantizeBits(hoodFrac, 0.2, 0.36, 2);
  const isTallRear = loadout.archetype === 'minivan' || loadout.archetype === 'suv-4door';
  const cabBits = quantizeBits(cabFrac, isTallRear ? 0.56 : 0.26, isTallRear ? 0.78 : 0.44, 2);
  const backBits = quantizeBits(backlightDeg, 20, 90, 3);
  const liftBits = quantizeBits(loadout.rideHeightM, 0, 0.32, 2);
  const tireBits = quantizeBits(loadout.wheelPuck.radius, 0.24, 0.6, 3);
  const flareBit = loadout.fenderFlares ? 1 : 0;
  const boostBit = loadout.addThrusters ? 1 : 0;

  return variantCode(loadout) * GENE_WORD + (
    (archBit |
      (dtBits << 1) |
      (paintBits << 3) |
      (wheelBits << 7) |
      (lenBits << 9) |
      (widBits << 12) |
      (roofBits << 15) |
      (hoodBits << 18) |
      (cabBits << 20) |
      (backBits << 22) |
      (liftBits << 25) |
      (tireBits << 27) |
      (flareBit << 30) |
      (boostBit << 31)) >>> 0
  );
}

export function unpackKolmogorovGene(gene: number, baseLoadout: VehicleLoadout = DEFAULT_LOADOUT): VehicleLoadout {
  const u = gene >>> 0;
  const variant = Math.floor(gene / GENE_WORD);
  const archetype: VehicleArchetypeId = EXTENDED_ARCHETYPES[variant - 1] ?? ((u & 1) === 1 ? 'car-2door-trunk' : 'pickup');
  const baseSpec = ARCHETYPE_SPECS[archetype];
  const dtCode = (u >>> 1) & 0x3;
  const drivetrain: VehicleLoadout['drivetrain'] = dtCode === 1 ? 'fwd' : dtCode >= 2 ? 'awd' : 'rwd';
  const dualExhaust = dtCode === 3;
  const paintSlot = GENE_PAINT_PALETTE[(u >>> 3) & 0xf]!;
  const wheelPreset = GENE_WHEELS[(u >>> 7) & 0x3]!;
  const lengthM = dequantizeExact((u >>> 9) & 0x7, 3.6, 6.2, 3);
  const widthM = dequantizeExact((u >>> 12) & 0x7, 1.5, 2.3, 3);
  const roofY = dequantizeExact((u >>> 15) & 0x7, 1.1, 2.1, 3);
  const hoodFrac = dequantizeExact((u >>> 18) & 0x3, 0.2, 0.36, 2);
  const isTallRear = archetype === 'minivan' || archetype === 'suv-4door';
  const cabFrac = Math.min(0.95 - hoodFrac, dequantizeExact((u >>> 20) & 0x3, isTallRear ? 0.56 : 0.26, isTallRear ? 0.78 : 0.44, 2));
  const hoodLenM = r4(lengthM * hoodFrac);
  const cabLenM = r4(lengthM * cabFrac);
  const rearLenM = r4(lengthM - hoodLenM - cabLenM); // rearFrac in [0.20 .. 0.54] -> rearLenM >= 0.72 m
  const backlightDeg = Math.round(dequantizeExact((u >>> 22) & 0x7, 20, 90, 3));
  const rideHeightM = r4(dequantizeExact((u >>> 25) & 0x3, 0, 0.32, 2));
  const radius = r4(dequantizeExact((u >>> 27) & 0x7, 0.24, 0.6, 3));
  const fenderFlares = ((u >>> 30) & 1) === 1;
  const addThrusters = ((u >>> 31) & 1) === 1;

  const beltlineY = r2(Math.max(0.7, Math.min(baseSpec.beltlineY, roofY - 0.34)));
  const chassisBottomY = r2(Math.min(baseSpec.chassisBottomY, Math.max(0.14, beltlineY - 0.52)));
  const tireWidth = wheelPreset === 'beadlock' ? 0.34 : wheelPreset === 'turbofan' ? 0.32 : baseLoadout.wheelPuck.width;
  const wheelSides = wheelPreset === 'turbofan' ? 16 : baseLoadout.wheelPuck.sides;

  return {
    ...baseLoadout,
    archetype,
    fourDoor: variant === 2,
    drivetrain,
    dualExhaust,
    finish: paintSlot.finish,
    bodyColorHex: paintSlot.bodyColorHex,
    rideHeightM,
    fenderFlares,
    addThrusters,
    wheelPuck: {
      ...baseLoadout.wheelPuck,
      preset: wheelPreset,
      radius,
      width: tireWidth,
      sides: wheelSides,
    },
    shape: {
      lengthM: r4(lengthM),
      widthM: r4(widthM),
      chassisBottomY,
      roofY: r4(roofY),
      beltlineY,
      hoodLenM,
      cabLenM,
      rearLenM,
      backlightDeg,
    },
  };
}

export function formatKolmogorovGene(gene: number): string {
  return `0x${gene.toString(16).toUpperCase().padStart(gene >= GENE_WORD ? 10 : 8, '0')}`;
}

// ============================================================================
// 1-Byte (uint8 / 1-Char Glyph) Kolmogorov Micro-Gene (Exact 2^8 = 256 Bijection)
// ============================================================================
// Packs 256 complete vehicles into 8 bits (`0xXX` or a single printable glyph):
//   bit  0     (1b): archetype    (0 = pickup, 1 = sedan)
//   bit  1     (1b): drivetrain   (0 = rwd, 1 = awd + dualExhaust)
//   bits 2..3  (2b): stanceClass  (0 = steelie stock, 1 = five-spoke street, 2 = turbofan aero, 3 = beadlock baja)
//   bits 4..6  (3b): paintIdx3    (0..7: Harlequin, Primer, Kolmo Red, Gloss Blue, Beige Hyper, Racing Green, Amber, Baja Orange)
//   bit  7     (1b): boostPack    (0 = N/A, 1 = 6DOF Thrusters)
const BYTE_STANCE_PRESETS: readonly {
  lenBits: number;
  widBits: number;
  roofBits: number;
  hoodBits: number;
  cabBits: number;
  backBitsPickup: number;
  backBitsSedan: number;
  liftBits: number;
  tireBits: number;
  flareBit: number;
}[] = [
  // 0: Stock Steelie
  { lenBits: 3, widBits: 3, roofBits: 4, hoodBits: 2, cabBits: 1, backBitsPickup: 6, backBitsSedan: 3, liftBits: 0, tireBits: 3, flareBit: 0 },
  // 1: Street Sport (five-spoke)
  { lenBits: 2, widBits: 4, roofBits: 2, hoodBits: 2, cabBits: 2, backBitsPickup: 5, backBitsSedan: 2, liftBits: 0, tireBits: 2, flareBit: 0 },
  // 2: Hyper / Rally Aero (turbofan + widebody)
  { lenBits: 3, widBits: 5, roofBits: 1, hoodBits: 1, cabBits: 2, backBitsPickup: 4, backBitsSedan: 1, liftBits: 0, tireBits: 3, flareBit: 1 },
  // 3: Lifted Baja Crawler (beadlock + widebody)
  { lenBits: 4, widBits: 6, roofBits: 5, hoodBits: 2, cabBits: 1, backBitsPickup: 6, backBitsSedan: 4, liftBits: 3, tireBits: 6, flareBit: 1 },
];

const KOLMOGOROV_256_GLYPHS: string = (() => {
  let s = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz!#$%&()*+,-./:;<=>?@[]^_{|}~¢£¥§';
  for (let cp = 0x00c0; cp <= 0x00ff; cp++) s += String.fromCharCode(cp); // 64 Latin-1 letters
  for (let cp = 0x0391; cp <= 0x03a9; cp++) s += String.fromCharCode(cp); // 25 Uppercase Greek
  for (let cp = 0x03b1; cp <= 0x03c9; cp++) s += String.fromCharCode(cp); // 25 Lowercase Greek
  for (let cp = 0x2500; cp <= 0x252f; cp++) s += String.fromCharCode(cp); // 48 Box-Drawing CAD glyphs
  return s;
})();

const GLYPH_TO_BYTE = new Map<string, number>(
  Array.from(KOLMOGOROV_256_GLYPHS, (ch, idx) => [ch, idx]),
);

export function encodeKolmogorovChar(byte: number): string {
  return KOLMOGOROV_256_GLYPHS[byte & 0xff]!;
}

export function decodeKolmogorovChar(ch: string): number | null {
  if (ch.length !== 1) return null;
  return GLYPH_TO_BYTE.get(ch) ?? null;
}

export function formatKolmogorovByte(byte: number): string {
  return `0x${(byte & 0xff).toString(16).toUpperCase().padStart(2, '0')}`;
}

export function byteToKolmogorovGene(byte: number): number {
  const b = byte & 0xff;
  const archBit = b & 1;
  const dtBits = ((b >>> 1) & 1) === 1 ? 3 : 0;
  const stanceIdx = (b >>> 2) & 0x3;
  const paintBits = (b >>> 4) & 0x7;
  const boostBit = (b >>> 7) & 1;
  const st = BYTE_STANCE_PRESETS[stanceIdx]!;
  const backBits = archBit === 1 ? st.backBitsSedan : st.backBitsPickup;

  return (
    (archBit |
      (dtBits << 1) |
      (paintBits << 3) |
      (stanceIdx << 7) |
      (st.lenBits << 9) |
      (st.widBits << 12) |
      (st.roofBits << 15) |
      (st.hoodBits << 18) |
      (st.cabBits << 20) |
      (backBits << 22) |
      (st.liftBits << 25) |
      (st.tireBits << 27) |
      (st.flareBit << 30) |
      (boostBit << 31)) >>> 0
  );
}

export function packKolmogorovByte(loadout: VehicleLoadout): number {
  const archBit = loadout.archetype === 'car-2door-trunk' ? 1 : 0;
  const awdBit = loadout.drivetrain === 'awd' ? 1 : 0;
  const stanceBits = encodeWheelBits(loadout.wheelPuck.preset) & 0x3;
  const paintBits = encodePaintPaletteIndex(loadout.finish, loadout.bodyColorHex) & 0x7;
  const boostBit = loadout.addThrusters ? 1 : 0;
  return (archBit | (awdBit << 1) | (stanceBits << 2) | (paintBits << 4) | (boostBit << 7)) & 0xff;
}

export function unpackKolmogorovByte(byte: number, baseLoadout: VehicleLoadout = DEFAULT_LOADOUT): VehicleLoadout {
  return unpackKolmogorovGene(byteToKolmogorovGene(byte & 0xff), baseLoadout);
}

/** Original glyphs remain one character. Extended bodies prefix the glyph with a variant digit. */
export function formatCompactGene(loadout: VehicleLoadout): string {
  const variant = variantCode(loadout);
  const glyph = encodeKolmogorovChar(packKolmogorovByte(loadout));
  return variant ? `v${variant}:${glyph}` : glyph;
}

export function parseKolmogorovByte(input: string | number): number | null {
  if (typeof input === 'number') return Number.isFinite(input) ? input & 0xff : null;
  const raw = input.trim();
  if (!raw) return null;
  if (raw.length === 1) return decodeKolmogorovChar(raw);
  if (/^@(.)$/u.test(raw)) return decodeKolmogorovChar(raw.slice(1));
  if (/^0x[0-9a-fA-F]{2}$/.test(raw)) return Number.parseInt(raw.slice(2), 16) & 0xff;
  if (/^1b:0x[0-9a-fA-F]{1,2}$/i.test(raw)) return Number.parseInt(raw.slice(5), 16) & 0xff;
  return null;
}

export function parseKolmogorovGene(input: string | number): number | null {
  if (typeof input === 'number') return Number.isSafeInteger(input) && input >= 0 && input < 5 * GENE_WORD ? input : null;
  const trimmed = input.trim();
  const compact = /^v([1-4]):(.)$/u.exec(trimmed);
  if (compact) {
    const byte = decodeKolmogorovChar(compact[2]);
    return byte === null ? null : Number(compact[1]) * GENE_WORD + byteToKolmogorovGene(byte);
  }
  if (!trimmed) return null;
  // Support 1-byte (`0xXX` 2-hex-digit) or 1-char (`@X` or single non-decimal glyph) micro-genes
  if (/^0x[0-9a-fA-F]{2}$/.test(trimmed) || /^@(.)$/u.test(trimmed) || /^1b:/i.test(trimmed)) {
    const b = parseKolmogorovByte(trimmed);
    return b !== null ? byteToKolmogorovGene(b) : null;
  }
  if (trimmed.length === 1 && !/^[0-9]$/.test(trimmed)) {
    const b = decodeKolmogorovChar(trimmed);
    if (b !== null) return byteToKolmogorovGene(b);
  }
  const parsed = /^0x[0-9a-f]{1,10}$/i.test(trimmed)
    ? Number.parseInt(trimmed.slice(2), 16)
    : /^[0-9a-fA-F]{8}$/.test(trimmed)
      ? Number.parseInt(trimmed, 16)
      : Number(trimmed);
  return parseKolmogorovGene(parsed);
}

// ============================================================================
// Flat Declarative Car Recipe API (for humans, CLI templates, and LLMs)
// ============================================================================
export interface CarRecipe extends VehicleShapeOverrides {
  gene?: number | string;
  archetype?: VehicleArchetypeId | 'sedan';
  fourDoor?: boolean;
  finish?: FinishPresetId;
  bodyColorHex?: string;
  drivetrain?: VehicleLoadout['drivetrain'];
  wheelPreset?: WheelPresetId;
  tireRadius?: number;
  tireWidth?: number;
  wheelSides?: number;
  wheelbaseScale?: number;
  trackScale?: number;
  rideHeightM?: number;
  suspensionTravelM?: number;
  fenderFlares?: boolean;
  moonroof?: boolean;
  dualExhaust?: boolean;
  addThrusters?: boolean;
  seatStyle?: VehicleLoadout['seatStyle'];
  mirrorStyle?: VehicleLoadout['mirrorStyle'];
}

export const CAR_RECIPE_PRESETS: Record<string, { label: string; recipe: CarRecipe }> = {
  'stock-pickup': {
    label: 'Stock Pickup',
    recipe: {
      archetype: 'pickup',
      finish: 'cad-harlequin',
      drivetrain: 'rwd',
      wheelPreset: 'steelie',
      tireRadius: 0.36,
      tireWidth: 0.24,
      wheelSides: 12,
      rideHeightM: 0,
      fenderFlares: false,
      addThrusters: false,
      dualExhaust: false,
    },
  },
  'street-sedan': {
    label: 'Street Sedan',
    recipe: {
      archetype: 'car-2door-trunk',
      finish: 'factory-gloss',
      bodyColorHex: '#2563eb',
      drivetrain: 'rwd',
      wheelPreset: 'five-spoke',
      tireRadius: 0.33,
      tireWidth: 0.23,
      rideHeightM: 0,
      dualExhaust: true,
      mirrorStyle: 'aero',
    },
  },
  'beige-bugatti': {
    label: 'Beige Hyper',
    recipe: {
      archetype: 'car-2door-trunk',
      finish: 'factory-gloss',
      bodyColorHex: '#d8c3a5',
      drivetrain: 'awd',
      lengthM: 4.54,
      widthM: 2.04,
      chassisBottomY: 0.24,
      beltlineY: 0.84,
      roofY: 1.3,
      hoodLenM: 1.18,
      cabLenM: 1.82,
      rearLenM: 1.54,
      hoodSlopeDeg: 11,
      windshieldDeg: 62,
      backlightDeg: 22,
      tumblehomeDeg: 15,
      engineHp: 780,
      baseMassKg: 1520,
      wheelPreset: 'turbofan',
      tireRadius: 0.36,
      tireWidth: 0.32,
      wheelSides: 16,
      trackScale: 1.04,
      rideHeightM: 0,
      fenderFlares: true,
      dualExhaust: true,
      addThrusters: true,
      mirrorStyle: 'aero',
    },
  },
  'baja-trophy': {
    label: 'Baja Trophy',
    recipe: {
      archetype: 'pickup',
      finish: 'kolmo-flat',
      bodyColorHex: '#ea580c',
      drivetrain: 'awd',
      widthM: 2.08,
      rideHeightM: 0.18,
      suspensionTravelM: 0.46,
      approachDeg: 42,
      departureDeg: 38,
      engineHp: 560,
      wheelPreset: 'beadlock',
      tireRadius: 0.46,
      tireWidth: 0.34,
      fenderFlares: true,
      dualExhaust: true,
      mirrorStyle: 'tow',
    },
  },
  'kei-truck': {
    label: 'Kei Mini',
    recipe: {
      archetype: 'pickup',
      finish: 'factory-gloss',
      bodyColorHex: '#e4e4e7',
      drivetrain: 'awd',
      lengthM: 3.6,
      widthM: 1.5,
      chassisBottomY: 0.26,
      beltlineY: 0.88,
      roofY: 1.66,
      hoodLenM: 0.72,
      cabLenM: 1.12,
      rearLenM: 1.76,
      windshieldDeg: 64,
      backlightDeg: 90,
      engineHp: 135,
      baseMassKg: 920,
      wheelPreset: 'steelie',
      tireRadius: 0.28,
      tireWidth: 0.18,
      wheelSides: 10,
    },
  },
  'ae86-coupe': {
    label: '86 Touge',
    recipe: {
      archetype: 'car-2door-trunk',
      finish: 'kolmo-flat',
      bodyColorHex: '#e4e4e7',
      drivetrain: 'rwd',
      lengthM: 4.18,
      widthM: 1.66,
      chassisBottomY: 0.2,
      beltlineY: 0.82,
      roofY: 1.32,
      hoodLenM: 1.24,
      cabLenM: 1.46,
      rearLenM: 1.48,
      windshieldDeg: 48,
      backlightDeg: 32,
      engineHp: 210,
      baseMassKg: 980,
      wheelPreset: 'five-spoke',
      tireRadius: 0.3,
      tireWidth: 0.21,
      wheelSides: 12,
      mirrorStyle: 'aero',
    },
  },
  'group-b-rally': {
    label: 'Group B',
    recipe: {
      archetype: 'car-2door-trunk',
      finish: 'kolmo-flat',
      bodyColorHex: '#eab308',
      drivetrain: 'awd',
      lengthM: 4.22,
      widthM: 1.88,
      chassisBottomY: 0.26,
      beltlineY: 0.88,
      roofY: 1.38,
      hoodLenM: 1.22,
      cabLenM: 1.58,
      rearLenM: 1.42,
      backlightDeg: 38,
      engineHp: 540,
      baseMassKg: 1120,
      wheelPreset: 'turbofan',
      tireRadius: 0.35,
      tireWidth: 0.28,
      rideHeightM: 0.06,
      fenderFlares: true,
      dualExhaust: true,
    },
  },
  'rock-crawler': {
    label: 'Moab Crawler',
    recipe: {
      archetype: 'pickup',
      finish: 'matte-primer',
      bodyColorHex: '#4d5d53',
      drivetrain: 'awd',
      lengthM: 4.35,
      widthM: 2.12,
      rideHeightM: 0.28,
      suspensionTravelM: 0.5,
      approachDeg: 45,
      departureDeg: 45,
      engineHp: 460,
      wheelPreset: 'beadlock',
      tireRadius: 0.54,
      tireWidth: 0.38,
      fenderFlares: true,
      mirrorStyle: 'tow',
    },
  },
};

export function resetBaseArchetypeLoadout(
  id: VehicleArchetypeId,
  customShapes: VehicleLoadout['customShapes'] = [],
): VehicleLoadout {
  return {
    ...DEFAULT_LOADOUT,
    archetype: id,
    wheelPuck: { ...DEFAULT_LOADOUT.wheelPuck },
    bodyColorHex: undefined,
    shape: undefined,
    customShapes: customShapes ? [...customShapes] : [],
  };
}

export function applyCarRecipe(current: VehicleLoadout, input: CarRecipe | string): VehicleLoadout {
  if (typeof input === 'string') {
    const preset = CAR_RECIPE_PRESETS[input];
    if (preset) {
      return applyCarRecipe({ ...DEFAULT_LOADOUT, customShapes: current.customShapes }, preset.recipe);
    }
    const parsedGene = parseKolmogorovGene(input);
    if (parsedGene !== null) return unpackKolmogorovGene(parsedGene, current);
    throw new Error(`Unknown car recipe or gene "${input}"`);
  }

  let next: VehicleLoadout =
    input.gene !== undefined
      ? (() => {
          const g = parseKolmogorovGene(input.gene);
          return g !== null ? unpackKolmogorovGene(g, current) : { ...current };
        })()
      : { ...current, wheelPuck: { ...current.wheelPuck }, shape: current.shape ? { ...current.shape } : undefined };

  if (input.archetype && input.archetype !== next.archetype && input.gene === undefined) {
    next.archetype = input.archetype === 'sedan' ? 'car-2door-trunk' : input.archetype;
    next.shape = undefined;
  }
  if (input.fourDoor !== undefined && next.archetype === 'pickup-ext') next.fourDoor = input.fourDoor;
  if (input.finish) next.finish = input.finish;
  if (input.bodyColorHex !== undefined) next.bodyColorHex = input.bodyColorHex;
  if (input.drivetrain) next.drivetrain = input.drivetrain;
  if (input.wheelPreset) next.wheelPuck = { ...next.wheelPuck, preset: input.wheelPreset };
  if (input.tireRadius !== undefined) next = { ...next, ...patchBlueprintParam(next, 'wheelPuck.radius', input.tireRadius) };
  if (input.tireWidth !== undefined) next = { ...next, ...patchBlueprintParam(next, 'wheelPuck.width', input.tireWidth) };
  if (input.wheelSides !== undefined) next = { ...next, ...patchBlueprintParam(next, 'wheelPuck.sides', input.wheelSides) };
  if (input.fenderFlares !== undefined) next.fenderFlares = input.fenderFlares;
  if (input.moonroof !== undefined) next.moonroof = input.moonroof;
  if (input.dualExhaust !== undefined) next.dualExhaust = input.dualExhaust;
  if (input.addThrusters !== undefined) next.addThrusters = input.addThrusters;
  if (input.seatStyle) next.seatStyle = input.seatStyle;
  if (input.mirrorStyle) next.mirrorStyle = input.mirrorStyle;

  for (const def of PICKUP_PARAMS) {
    const raw = (input as Record<string, unknown>)[def.key];
    if (typeof raw === 'number' && Number.isFinite(raw)) {
      next = { ...next, ...patchBlueprintParam(next, def.key, raw) };
    }
  }
  if (typeof input.engineHp === 'number') next.shape = { ...next.shape, engineHp: input.engineHp };
  if (typeof input.baseMassKg === 'number') next.shape = { ...next.shape, baseMassKg: input.baseMassKg };
  return next;
}
