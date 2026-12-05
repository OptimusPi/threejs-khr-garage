// KHR3 drive curves, consumed by ecctrl's weighted cubic Hermite LUT.
// `r_in`/`r_out` are tangent angles in radians (slope = tan r).
import type { CarConfigType } from '@pinkaphant/ecctrl/vehicle';

type DriveCurve = NonNullable<CarConfigType['engineTorqueCurveData']>;

export interface MagicFormulaParameters {
  /** Stiffness factor. */
  B: number;
  /** Shape factor. */
  C: number;
  /** Curvature factor. */
  E: number;
}

export const LONGITUDINAL_MAGIC_FORMULA: MagicFormulaParameters = { B: 10, C: 1.9, E: 0.97 };
export const LATERAL_MAGIC_FORMULA: MagicFormulaParameters = { B: 12, C: 1.65, E: 0.95 };

/**
 * Normalized Pacejka Magic Formula, D = 1 and no vertical/load scaling:
 * y = sin(C atan(Bx - E(Bx - atan(Bx)))).
 * Ecctrl multiplies this normalized grip by normal load and its friction coefficient.
 */
export function magicFormula(slip: number, { B, C, E }: MagicFormulaParameters): number {
  const bx = B * slip;
  const inner = bx - E * (bx - Math.atan(bx));
  return Math.sin(C * Math.atan(inner));
}

/** Analytic dy/dx, also used as the Hermite tangent at every sampled point. */
export function magicFormulaDerivative(slip: number, { B, C, E }: MagicFormulaParameters): number {
  const bx = B * slip;
  const inner = bx - E * (bx - Math.atan(bx));
  const dInner = B * (1 - E + E / (1 + bx * bx));
  return Math.cos(C * Math.atan(inner)) * C * dInner / (1 + inner * inner);
}

function sampleMagicFormula(params: MagicFormulaParameters, physicalSlipAtOne: number): DriveCurve {
  const segments = 96;
  return {
    samples: 128,
    points: Array.from({ length: segments + 1 }, (_, i) => {
      const x = i / segments;
      const physicalSlip = x * physicalSlipAtOne;
      const tangent = Math.atan(magicFormulaDerivative(physicalSlip, params) * physicalSlipAtOne);
      return { x, y: magicFormula(physicalSlip, params), r_in: tangent, r_out: tangent };
    }),
  };
}

/**
 * x = wheel ω / ω at engineMaxRPM in the current gear, y = torque fraction.
 * Matches the KHR3 curve up to x = 0.94 (the point and tangent there are the exact
 * split of its last segment), then cuts to 0. Car mode applies no drag or rolling
 * resistance under throttle, and the LUT holds the last y past x = 1, so a curve
 * that ends above 0 has no top speed.
 */
export const ENGINE_TORQUE_CURVE: DriveCurve = {
  samples: 64,
  points: [
    { x: 0.0, y: 0.68, r_out: 0.45 },
    { x: 0.22, y: 0.86, r_in: 0.35, r_out: 0.32 },
    { x: 0.58, y: 1.0, r_in: 0.0, r_out: 0.0 },
    { x: 0.84, y: 0.92, r_in: -0.25, r_out: -0.45 },
    { x: 0.94, y: 0.73, r_in: -1.177, w_out: 0 },
    { x: 1.0, y: 0.0, w_in: 0 },
  ],
};

/** x = forward speed / current gear top speed, y = fraction of maxSteerAngle. */
export const STEER_ANGLE_CURVE: DriveCurve = {
  samples: 64,
  points: [
    { x: 0.0, y: 1.0, r_out: 0.0 },
    { x: 0.18, y: 0.96, r_in: -0.15, r_out: -0.35 },
    { x: 0.55, y: 0.56, r_in: -0.45, r_out: -0.32 },
    { x: 1.0, y: 0.34, r_in: -0.15 },
  ],
};

/** x = |κ|, longitudinal slip ratio. The curve is the normalized Magic Formula cap. */
export const PACEJKA_LNG_SLIP_CURVE = sampleMagicFormula(LONGITUDINAL_MAGIC_FORMULA, 1);

/** x = |α| / (π/2), normalized slip angle. Internally evaluated in radians. */
export const PACEJKA_LAT_SLIP_CURVE = sampleMagicFormula(LATERAL_MAGIC_FORMULA, Math.PI / 2);
