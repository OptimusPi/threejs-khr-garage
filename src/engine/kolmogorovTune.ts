import type { CarConfigType } from '@pinkaphant/ecctrl/vehicle';
import {
  ENGINE_TORQUE_CURVE,
  PACEJKA_LAT_SLIP_CURVE,
  PACEJKA_LNG_SLIP_CURVE,
  STEER_ANGLE_CURVE,
} from './driveCurves';
import {
  CAR_RECIPE_PRESETS,
  applyCarRecipe,
  encodeKolmogorovChar,
  formatKolmogorovByte,
  formatKolmogorovGene,
  packKolmogorovGene,
  parseKolmogorovByte,
  parseKolmogorovGene,
  unpackKolmogorovGene,
} from './vehicleBlueprint';
import { DEFAULT_LOADOUT, type EcctrlWheelMeta, type VehicleLoadout } from './vehicleSpecs';

export type HermiteCurveData = NonNullable<CarConfigType['engineTorqueCurveData']>;
export type HermitePoint = HermiteCurveData['points'][number];

/**
 * 1-Byte (`0x00 .. 0xFF`) Kolmogorov Drive-Curve & Drivetrain Descriptor:
 * - bits 0..1 (2b): Engine Torque Hermite Curve (0 = KHR-3 Nat-Asp, 1 = Twin-Turbo, 2 = Crawler Low-End, 3 = Screamer)
 * - bits 2..3 (2b): Steer Angle Hermite Curve   (0 = KHR-3 Progressive, 1 = Drift Angle, 2 = Aero Speed, 3 = Crawler Lock)
 * - bits 4..5 (2b): Drivetrain Split            (0 = AWD 28/72, 1 = RWD, 2 = FWD, 3 = AWD 50/50)
 * - bits 6..7 (2b): Grip & Final-Drive Class    (0 = Street, 1 = Semi-Slick, 2 = Rally Gravel, 3 = Baja Beadlock)
 */
export interface KolmogorovDriveTune {
  tuneByte: number;
  hpMultiplier?: number;
  gripOverride?: number;
  finalDriveOverride?: number;
  maxSteerDegOverride?: number;
  customTorquePoints?: HermitePoint[];
  customSteerPoints?: HermitePoint[];
}

export const DEFAULT_KOLMOGOROV_TUNE: KolmogorovDriveTune = {
  tuneByte: 0x00,
};

const r3 = (n: number) => Math.round(n * 1000) / 1000;

export const TORQUE_CURVE_FAMILIES: readonly { label: string; points: readonly HermitePoint[] }[] = [
  {
    label: 'KHR-3 Nat-Asp',
    points: ENGINE_TORQUE_CURVE.points,
  },
  {
    label: 'Twin-Turbo Flat',
    points: [
      { x: 0.0, y: 0.74, r_out: 0.68 },
      { x: 0.18, y: 0.98, r_in: 0.25, r_out: 0.06 },
      { x: 0.56, y: 1.0, r_in: 0.0, r_out: -0.04 },
      { x: 0.84, y: 0.95, r_in: -0.18, r_out: -0.42 },
      { x: 0.94, y: 0.76, r_in: -1.12, w_out: 0 },
      { x: 1.0, y: 0.0, w_in: 0 },
    ],
  },
  {
    label: 'Diesel / Crawler',
    points: [
      { x: 0.0, y: 0.92, r_out: 0.35 },
      { x: 0.24, y: 1.0, r_in: 0.08, r_out: -0.05 },
      { x: 0.54, y: 0.94, r_in: -0.18, r_out: -0.28 },
      { x: 0.82, y: 0.78, r_in: -0.42, r_out: -0.62 },
      { x: 0.93, y: 0.58, r_in: -1.05, w_out: 0 },
      { x: 1.0, y: 0.0, w_in: 0 },
    ],
  },
  {
    label: 'High-RPM Screamer',
    points: [
      { x: 0.0, y: 0.52, r_out: 0.32 },
      { x: 0.28, y: 0.72, r_in: 0.38, r_out: 0.48 },
      { x: 0.68, y: 0.98, r_in: 0.24, r_out: 0.12 },
      { x: 0.86, y: 1.0, r_in: 0.0, r_out: -0.52 },
      { x: 0.95, y: 0.82, r_in: -1.22, w_out: 0 },
      { x: 1.0, y: 0.0, w_in: 0 },
    ],
  },
];

export const STEER_CURVE_FAMILIES: readonly { label: string; points: readonly HermitePoint[] }[] = [
  {
    label: 'KHR-3 Progressive',
    points: STEER_ANGLE_CURVE.points,
  },
  {
    label: 'Drift Quick-Lock',
    points: [
      { x: 0.0, y: 1.0, r_out: 0.0 },
      { x: 0.32, y: 0.98, r_in: -0.08, r_out: -0.25 },
      { x: 0.68, y: 0.74, r_in: -0.35, r_out: -0.28 },
      { x: 1.0, y: 0.56, r_in: -0.16 },
    ],
  },
  {
    label: 'Aero High-Speed',
    points: [
      { x: 0.0, y: 1.0, r_out: -0.12 },
      { x: 0.16, y: 0.88, r_in: -0.42, r_out: -0.58 },
      { x: 0.5, y: 0.42, r_in: -0.48, r_out: -0.28 },
      { x: 1.0, y: 0.22, r_in: -0.12 },
    ],
  },
  {
    label: 'Crawler Full-Lock',
    points: [
      { x: 0.0, y: 1.0, r_out: 0.0 },
      { x: 0.4, y: 1.0, r_in: 0.0, r_out: -0.18 },
      { x: 0.75, y: 0.84, r_in: -0.26, r_out: -0.22 },
      { x: 1.0, y: 0.68, r_in: -0.15 },
    ],
  },
];

export const DRIVETRAIN_SPLITS: readonly {
  label: string;
  frontDrive: boolean;
  rearDrive: boolean;
  frontWeight: number;
  rearWeight: number;
}[] = [
  { label: 'AWD 28/72', frontDrive: true, rearDrive: true, frontWeight: 0.72, rearWeight: 1.28 },
  { label: 'RWD 0/100', frontDrive: false, rearDrive: true, frontWeight: 0, rearWeight: 1 },
  { label: 'FWD 100/0', frontDrive: true, rearDrive: false, frontWeight: 1, rearWeight: 0 },
  { label: 'AWD 50/50', frontDrive: true, rearDrive: true, frontWeight: 1, rearWeight: 1 },
];

export const GRIP_GEARING_CLASSES: readonly {
  label: string;
  tireGrip: number;
  finalDrive: number;
  hpMult: number;
  maxSteerDeg: number;
}[] = [
  { label: 'Street Sport', tireGrip: 1.48, finalDrive: 3.42, hpMult: 1.0, maxSteerDeg: 32.7 },
  { label: 'Semi-Slick GT', tireGrip: 1.78, finalDrive: 3.73, hpMult: 1.32, maxSteerDeg: 30.0 },
  { label: 'Rally Gravel', tireGrip: 1.18, finalDrive: 4.1, hpMult: 1.2, maxSteerDeg: 38.0 },
  { label: 'Baja Beadlock', tireGrip: 1.66, finalDrive: 4.56, hpMult: 1.15, maxSteerDeg: 40.0 },
];

export const TUNE_QUICK_PRESETS: readonly { label: string; tuneByte: number }[] = [
  { label: 'KHR-3 Stock', tuneByte: 0x00 },
  { label: 'Time-Attack GT', tuneByte: 0x49 },   // Twin-Turbo + Aero Steer + AWD 28/72 + Semi-Slick
  { label: 'Touge Drift', tuneByte: 0x95 },      // Twin-Turbo + Drift Steer + RWD + Gravel/Drift
  { label: 'Moab Crawler', tuneByte: 0xfe },     // Crawler Torque + Crawler Lock + AWD 50/50 + Beadlock
  { label: 'Group B Rally', tuneByte: 0x87 },    // Screamer + Drift Steer + AWD 28/72 + Rally
];

export function unpackTuneByte(byte: number): {
  torqueIdx: number;
  steerIdx: number;
  drivetrainIdx: number;
  gripIdx: number;
} {
  const b = byte & 0xff;
  return {
    torqueIdx: b & 0x3,
    steerIdx: (b >>> 2) & 0x3,
    drivetrainIdx: (b >>> 4) & 0x3,
    gripIdx: (b >>> 6) & 0x3,
  };
}

export function packTuneByte(fields: {
  torqueIdx: number;
  steerIdx: number;
  drivetrainIdx: number;
  gripIdx: number;
}): number {
  return (
    ((fields.torqueIdx & 0x3) |
      ((fields.steerIdx & 0x3) << 2) |
      ((fields.drivetrainIdx & 0x3) << 4) |
      ((fields.gripIdx & 0x3) << 6)) &
    0xff
  );
}

export function formatTuneBadge(tune?: KolmogorovDriveTune): string {
  const b = (tune?.tuneByte ?? 0) & 0xff;
  return `${encodeKolmogorovChar(b)} ${formatKolmogorovByte(b)}`;
}

export function parseTuneCode(raw: string): number | null {
  return parseKolmogorovByte(raw);
}

/**
 * Exact weighted cubic Hermite segment evaluation matching `@pinkaphant/ecctrl`'s `CurveLUT.ts`.
 */
export function evalHermitePointCurve(points: readonly HermitePoint[], x: number): number {
  if (points.length === 0) return 0;
  if (points.length === 1) return points[0]!.y;
  const sorted = [...points].sort((a, b) => a.x - b.x);
  if (x <= sorted[0]!.x) return sorted[0]!.y;
  if (x >= sorted[sorted.length - 1]!.x) return sorted[sorted.length - 1]!.y;

  let i = 0;
  for (let k = 0; k < sorted.length - 1; k++) {
    if (x >= sorted[k]!.x && x <= sorted[k + 1]!.x) {
      i = k;
      break;
    }
  }
  const p0 = sorted[i]!;
  const p1 = sorted[i + 1]!;
  const dx = p1.x - p0.x;
  if (dx <= 1e-9) return p0.y;

  const t = (x - p0.x) / dx;
  const t2 = t * t;
  const t3 = t2 * t;
  const h00 = 2 * t3 - 3 * t2 + 1;
  const h10 = t3 - 2 * t2 + t;
  const h01 = -2 * t3 + 3 * t2;
  const h11 = t3 - t2;

  const m0 = p0.r_out !== undefined ? Math.tan(p0.r_out) : 0;
  const m1 = p1.r_in !== undefined ? Math.tan(p1.r_in) : 0;
  const wOut = p0.w_out ?? 1;
  const wIn = p1.w_in ?? 1;
  const linearSlope = (p1.y - p0.y) / dx;
  const wm0 = linearSlope + (m0 - linearSlope) * wOut;
  const wm1 = linearSlope + (m1 - linearSlope) * wIn;

  return h00 * p0.y + h10 * wm0 * dx + h01 * p1.y + h11 * wm1 * dx;
}

export function sampleCurveSamples(points: readonly HermitePoint[], count = 64): Float32Array {
  const out = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    out[i] = evalHermitePointCurve(points, i / Math.max(1, count - 1));
  }
  return out;
}

export function resolveEffectiveTorquePoints(tune?: KolmogorovDriveTune): HermitePoint[] {
  if (tune?.customTorquePoints && tune.customTorquePoints.length >= 2) {
    return tune.customTorquePoints.map((p) => ({ ...p }));
  }
  const { torqueIdx } = unpackTuneByte(tune?.tuneByte ?? 0);
  return TORQUE_CURVE_FAMILIES[torqueIdx]!.points.map((p) => ({ ...p }));
}

export function resolveEffectiveSteerPoints(tune?: KolmogorovDriveTune): HermitePoint[] {
  if (tune?.customSteerPoints && tune.customSteerPoints.length >= 2) {
    return tune.customSteerPoints.map((p) => ({ ...p }));
  }
  const { steerIdx } = unpackTuneByte(tune?.tuneByte ?? 0);
  return STEER_CURVE_FAMILIES[steerIdx]!.points.map((p) => ({ ...p }));
}

export function isDefaultKolmogorovTune(tune?: KolmogorovDriveTune): boolean {
  if (!tune) return true;
  return (
    (tune.tuneByte & 0xff) === 0 &&
    tune.hpMultiplier === undefined &&
    tune.gripOverride === undefined &&
    tune.finalDriveOverride === undefined &&
    tune.maxSteerDegOverride === undefined &&
    !tune.customTorquePoints &&
    !tune.customSteerPoints
  );
}

export function applyKolmogorovTuneToRig(
  tune: KolmogorovDriveTune | undefined,
  baseEngineHp: number,
  wheels: EcctrlWheelMeta[],
): { engineHp: number; carConfig?: Partial<CarConfigType> } {
  if (!tune || isDefaultKolmogorovTune(tune)) {
    return { engineHp: baseEngineHp };
  }

  const { torqueIdx, steerIdx, drivetrainIdx, gripIdx } = unpackTuneByte(tune.tuneByte);
  const dt = DRIVETRAIN_SPLITS[drivetrainIdx]!;
  const grp = GRIP_GEARING_CLASSES[gripIdx]!;

  const hpMult = tune.hpMultiplier ?? grp.hpMult;
  const engineHp = Math.max(90, Math.round(baseEngineHp * hpMult));
  const finalDriveRatio = r3(tune.finalDriveOverride ?? grp.finalDrive);
  const maxSteerAngle = r3(((tune.maxSteerDegOverride ?? grp.maxSteerDeg) * Math.PI) / 180);
  const tireGrip = r3(tune.gripOverride ?? grp.tireGrip);

  // Apply wheel drivetrain split and tireGripFactor when non-default
  if (drivetrainIdx !== 0 || tune.gripOverride !== undefined || gripIdx !== 0) {
    const meanZ =
      wheels.length > 0 ? wheels.reduce((acc, w) => acc + w.position[2], 0) / wheels.length : 0;
    for (const w of wheels) {
      const isFront = w.position[2] >= meanZ;
      if (drivetrainIdx !== 0) {
        w.drive = isFront ? dt.frontDrive : dt.rearDrive;
        w.driveTorqueWeight = isFront ? dt.frontWeight : dt.rearWeight;
      }
      w.tireGripFactor = tireGrip;
    }
  }

  const useCustomTorque = Boolean(tune.customTorquePoints?.length) || torqueIdx !== 0;
  const useCustomSteer = Boolean(tune.customSteerPoints?.length) || steerIdx !== 0;

  const carConfig: Partial<CarConfigType> = {
    engineHorsepower: engineHp,
    finalDriveRatio,
    maxSteerAngle,
    ...(useCustomTorque
      ? {
          engineTorqueCurveData: {
            samples: 64,
            points: resolveEffectiveTorquePoints(tune),
          },
        }
      : {}),
    ...(useCustomSteer
      ? {
          steerAngleCurveData: {
            samples: 64,
            points: resolveEffectiveSteerPoints(tune),
          },
        }
      : {}),
  };

  return { engineHp, carConfig };
}

export { PACEJKA_LAT_SLIP_CURVE, PACEJKA_LNG_SLIP_CURVE };

/**
 * Resolves a `VehicleLoadout` + canonical `0xXXXXXXXX` gene string from any URL token:
 * - 4-byte hex gene (`0x6566E61A` or `6566E61A`)
 * - 1-byte hex/glyph (`0x49`, `@I`, `1b:0x49`, or single glyph)
 * - Named recipe slug (`beige-bugatti`, `baja-raptor`, `street-sedan`, `stock-pickup`, etc.)
 * plus an optional `tune` query code (`0x00 .. 0xFF` or glyph).
 */
export function resolveLoadoutFromUrlToken(
  rawToken?: string | null,
  rawTune?: string | null,
): { loadout: VehicleLoadout; geneU32: number; geneHex: string } {
  let loadout: VehicleLoadout = { ...DEFAULT_LOADOUT };
  const cleaned = rawToken ? decodeURIComponent(rawToken).trim() : '';

  if (cleaned) {
    if (CAR_RECIPE_PRESETS[cleaned]) {
      loadout = { ...loadout, ...applyCarRecipe(loadout, cleaned) };
    } else {
      const parsed = parseKolmogorovGene(cleaned);
      if (parsed !== null) {
        loadout = unpackKolmogorovGene(parsed, loadout);
      }
    }
  }

  if (rawTune) {
    const tb = parseTuneCode(decodeURIComponent(rawTune).trim());
    if (tb !== null && tb !== 0) {
      loadout = { ...loadout, tune: { tuneByte: tb } };
    }
  }

  const geneU32 = packKolmogorovGene(loadout);
  const geneHex = formatKolmogorovGene(geneU32);
  return { loadout, geneU32, geneHex };
}
