import type { VehicleInput } from '@pinkaphant/ecctrl/vehicle';
import type { CourseData } from './evoCourse';
import {
  EVO_FIXED_DT,
  EVO_MAX_HEAT_DIST_M,
  EVO_MAX_TICKS,
  computeFitness,
  type CarEvalResult,
  type CarTerminationReason,
} from './evoProtocol';
import { resolveCarThrusterCommand } from './waterPhysics';

export interface CarAutopilotState {
  slot: number;
  gene: number;
  totalJoints: number;
  spawnS: number;
  spawnU: number;
  s: number;
  maxDistM: number;
  peakTimeS: number;
  elapsedS: number;
  ticks: number;
  stallAnchorDistM: number;
  stallTimeS: number;
  invertedTimeS: number;
  boostFuelSec: number;
  terminated: boolean;
  reason: CarTerminationReason;
}

export interface CarKinematicsPose {
  x: number;
  y: number;
  z: number;
  qx: number;
  qy: number;
  qz: number;
  qw: number;
  vx: number;
  vy: number;
  vz: number;
}

export interface AutopilotStepOutput {
  input: VehicleInput;
  boostActive: boolean;
  terminated: boolean;
  reason: CarTerminationReason;
}

const ZERO_STICK = { x: 0, y: 0 };
const STALL_WINDOW_S = 3.5;
const REVERSE_START_S = 1.25;
const REVERSE_END_S = 1.75;
const INVERTED_TIMEOUT_S = 2.0;
const HEAT_TIMEOUT_S = EVO_MAX_TICKS * EVO_FIXED_DT;

/**
 * Deterministic fixed-step accumulator converting variable display refresh intervals
 * (60 Hz, 120 Hz, 144 Hz) and timeScale (1.0x, 0.25x) into exact `EVO_FIXED_DT = 1/60 s` step counts.
 */
export function consumeFixedStepTicks(
  accumulatorS: number,
  wallDtS: number,
  timeScale = 1,
  paused = false,
  maxStepsPerFrame = 4,
): { steps: number; nextAccumulatorS: number } {
  if (paused || !(wallDtS > 0) || !(timeScale > 0)) {
    return { steps: 0, nextAccumulatorS: paused ? 0 : accumulatorS };
  }
  const clampedWall = Math.min(wallDtS, 0.1);
  const maxAcc = EVO_FIXED_DT * maxStepsPerFrame;
  let acc = Math.min(accumulatorS + clampedWall * timeScale, maxAcc);
  let steps = 0;
  while (acc >= EVO_FIXED_DT - 1e-9 && steps < maxStepsPerFrame) {
    acc = Math.max(0, acc - EVO_FIXED_DT);
    steps += 1;
  }
  return { steps, nextAccumulatorS: acc };
}

function wrapAngle(a: number): number {
  let out = a;
  while (out > Math.PI) out -= Math.PI * 2;
  while (out < -Math.PI) out += Math.PI * 2;
  return out;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / Math.max(1e-6, edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

export function createCarAutopilotState(
  slot: number,
  gene: number,
  totalJoints: number,
  spawnS = 6.0,
  spawnU = 0,
): CarAutopilotState {
  return {
    slot,
    gene: gene >>> 0,
    totalJoints,
    spawnS,
    spawnU,
    s: spawnS,
    maxDistM: 0,
    peakTimeS: 0,
    elapsedS: 0,
    ticks: 0,
    stallAnchorDistM: 0,
    stallTimeS: 0,
    invertedTimeS: 0,
    boostFuelSec: 3.5,
    terminated: false,
    reason: 'running',
  };
}

export function stepCarAutopilot(
  state: CarAutopilotState,
  pose: CarKinematicsPose,
  course: CourseData,
  hasBoosters: boolean,
  dt = EVO_FIXED_DT,
): AutopilotStepOutput {
  if (state.terminated || !(dt > 0)) {
    return {
      input: {
        forward: false,
        backward: false,
        steerLeft: false,
        steerRight: false,
        brake: true,
        throttle: 0,
        boost: false,
        throttleUp: false,
        throttleDown: false,
        joystickL: ZERO_STICK,
        joystickR: ZERO_STICK,
      },
      boostActive: false,
      terminated: state.terminated,
      reason: state.reason,
    };
  }

  state.elapsedS += dt;
  state.ticks = Math.max(1, Math.round(state.elapsedS / EVO_FIXED_DT));
  const elapsedS = state.elapsedS;

  const proj = course.projectPoint(pose.x, pose.z, state.s);
  state.s = proj.s;

  // Record exact net distance traveled from spawnS along endless [0, +inf) gauntlet (zero starting-row bias, zero end-wall!)
  const maxTrackU = course.bracketHalfWidthM ?? 18;
  if (Math.abs(proj.lateralErr) <= maxTrackU && pose.y >= proj.sample.y - 8) {
    const progress = clamp(proj.s - state.spawnS, 0, EVO_MAX_HEAT_DIST_M);
    if (progress > state.maxDistM) {
      state.maxDistM = progress;
      state.peakTimeS = elapsedS;
    }
  }

  // Track stall in true physics seconds (< 0.5m gain over 3.5s)
  if (state.maxDistM - state.stallAnchorDistM >= 0.5) {
    state.stallAnchorDistM = state.maxDistM;
    state.stallTimeS = 0;
  } else {
    state.stallTimeS += dt;
  }

  // Compute chassis forward (+Z) and up (+Y) from unit quaternion
  const { qx, qy, qz, qw } = pose;
  const fwdX = 2 * (qx * qz + qw * qy);
  const fwdZ = 1 - 2 * (qx * qx + qy * qy);
  const upY = 1 - 2 * (qx * qx + qz * qz);

  if (upY < -0.2) {
    state.invertedTimeS += dt;
  } else {
    state.invertedTimeS = 0;
  }

  // Check early-exit predicates in true physics seconds (endless s in [0, +inf) — no artificial 1200m wall!)
  if (
    course.bracketHalfWidthM !== null &&
    proj.s > state.spawnS + 8 &&
    Math.abs(proj.lateralErr) > course.bracketHalfWidthM
  ) {
    // Outside terrestrial corridor bracket -> engine kill-switch shuts off car
    state.terminated = true;
    state.reason = 'bracket';
  } else if (pose.y < proj.sample.y - 15) {
    state.terminated = true;
    state.reason = 'oob';
  } else if (state.invertedTimeS >= INVERTED_TIMEOUT_S - 1e-6) {
    state.terminated = true;
    state.reason = 'flipped';
  } else if (state.stallTimeS >= STALL_WINDOW_S - 1e-6) {
    state.terminated = true;
    state.reason = 'stall';
  } else if (elapsedS >= HEAT_TIMEOUT_S - 1e-6) {
    state.terminated = true;
    state.reason = 'timeout';
  }

  if (state.terminated) {
    return {
      input: {
        forward: false,
        backward: false,
        steerLeft: false,
        steerRight: false,
        brake: true,
        throttle: 0,
        boost: false,
        throttleUp: false,
        throttleDown: false,
        joystickL: ZERO_STICK,
        joystickR: ZERO_STICK,
      },
      boostActive: false,
      terminated: true,
      reason: state.reason,
    };
  }

  // Pure-pursuit lookahead steering along unbounded [0, +inf)
  const speed = Math.hypot(pose.vx, pose.vy, pose.vz);
  const lookDist = Math.max(6, 0.65 * speed);
  const lookS = state.s + lookDist;
  const lookSample = course.sample(lookS);
  const laneBlend = state.spawnU !== 0 ? 1 - smoothstep(state.spawnS + 6, state.spawnS + 28, lookS) : 0;
  const targetU = state.spawnU * laneBlend;
  const dxLook = lookSample.x + lookSample.left.x * targetU - pose.x;
  const dzLook = lookSample.z + lookSample.left.z * targetU - pose.z;
  const targetYaw = Math.atan2(dxLook, dzLook);
  const carYaw = Math.atan2(fwdX, fwdZ);
  const headingErr = wrapAngle(targetYaw - carYaw);
  const steer = clamp(2.2 * headingErr, -1, 1);

  // Brief reverse unstick attempt between 1.25s..1.75s if upright & stuck
  const stuckReverse = upY > 0.25 && state.stallTimeS >= REVERSE_START_S && state.stallTimeS < REVERSE_END_S;
  const forward = !stuckReverse;
  const backward = stuckReverse;

  // Finite booster capacitor (fuelSec = 3.5s, recharge = 0.15s/s) + amphibious water ford awareness
  const gradeDeg = (proj.sample.gradeRad * 180) / Math.PI;
  const approachingGap = proj.sample.distToNextGap > 0 && proj.sample.distToNextGap < 12 && speed > 6;
  const inWaterFord = proj.sample.zone === 'water_ford';
  const wantsBoost =
    hasBoosters &&
    forward &&
    ((gradeDeg > 14 && speed > 8) || (gradeDeg > 18 && speed < 3.5) || approachingGap || (inWaterFord && speed < 10));

  let boostActive = false;
  if (wantsBoost && state.boostFuelSec > 0.05) {
    boostActive = true;
    state.boostFuelSec = Math.max(0, state.boostFuelSec - dt);
  } else if (hasBoosters) {
    state.boostFuelSec = Math.min(3.5, state.boostFuelSec + 0.15 * dt);
  }

  const waterY = course.waterLevelAt(proj.s, proj.lateralErr);
  const estSubmerged =
    waterY !== null ? clamp((waterY - (pose.y - 0.35)) / 0.85, 0, 1) : 0;
  const thrusterCmd = resolveCarThrusterCommand(
    forward ? 1 : -1,
    boostActive,
    estSubmerged,
    hasBoosters,
  );

  // Ecctrl steering convention: steerIn = steerLeft - steerRight - joystickL.x
  const input: VehicleInput = {
    forward,
    backward,
    steerLeft: false,
    steerRight: false,
    brake: false,
    throttle: thrusterCmd.throttle,
    boost: thrusterCmd.boost,
    throttleUp: false,
    throttleDown: false,
    joystickL: { x: backward ? steer : -steer, y: 0 },
    joystickR: ZERO_STICK,
  };

  return {
    input,
    boostActive,
    terminated: false,
    reason: 'running',
  };
}

export function finalizeCarResult(state: CarAutopilotState, intactJoints: number): CarEvalResult {
  const clampedIntact = Math.max(0, Math.min(state.totalJoints, Math.round(intactJoints)));
  const maxDistM = Math.round(clamp(state.maxDistM, 0, EVO_MAX_HEAT_DIST_M) * 1000) / 1000;
  const peakTimeS = Math.round(clamp(state.peakTimeS, 0, HEAT_TIMEOUT_S) * 1000) / 1000;
  const ticks = Math.max(1, Math.min(EVO_MAX_TICKS, state.ticks));
  const fitness = computeFitness(maxDistM, peakTimeS, clampedIntact, state.totalJoints);
  return {
    slot: state.slot,
    gene: state.gene >>> 0,
    fitness: Math.round(fitness * 1000) / 1000,
    maxDistM,
    peakTimeS,
    ticks,
    intactJoints: clampedIntact,
    totalJoints: state.totalJoints,
    reason: state.reason === 'running' ? 'timeout' : state.reason,
  };
}

/**
 * Aggregates per-round evaluation vectors across R >= 1 permuted-grid rounds into one
 * validated CarEvalResult[] per gene slot using the true arithmetic mean of per-round
 * `computeFitness` scores (preventing Jensen's inequality / 1-round speed exploits).
 */
export function aggregateRoundResults(rounds: readonly (readonly CarEvalResult[])[]): CarEvalResult[] {
  if (rounds.length === 0) return [];
  if (rounds.length === 1) return [...rounds[0]!];
  const slotCount = rounds[0]!.length;
  const roundCount = rounds.length;
  const out: CarEvalResult[] = new Array(slotCount);

  for (let slot = 0; slot < slotCount; slot++) {
    const first = rounds[0]![slot]!;
    let sumFitness = 0;
    let sumDist = 0;
    let sumEffTime = 0;
    let sumTicks = 0;
    let sumIntact = 0;
    let bestRound = first;
    const roundFitnesses: number[] = new Array(roundCount);

    for (let r = 0; r < roundCount; r++) {
      const cur = rounds[r]![slot]!;
      const curFit = Number.isFinite(cur.fitness)
        ? cur.fitness
        : computeFitness(cur.maxDistM, cur.peakTimeS, cur.intactJoints, cur.totalJoints);
      const roundedCurFit = Math.round(curFit * 1000) / 1000;
      roundFitnesses[r] = roundedCurFit;
      sumFitness += roundedCurFit;
      sumDist += cur.maxDistM;
      sumEffTime += cur.maxDistM > 0 ? Math.max(0.5, cur.peakTimeS) : 0;
      sumTicks += cur.ticks;
      sumIntact += cur.intactJoints;
      if (curFit > bestRound.fitness) bestRound = cur;
    }

    const maxDistM = Math.round(clamp(sumDist / roundCount, 0, EVO_MAX_HEAT_DIST_M) * 1000) / 1000;
    const rawTime = sumDist > 0 ? sumEffTime / roundCount : 0;
    const peakTimeS = Math.round(clamp(rawTime, 0, HEAT_TIMEOUT_S) * 1000) / 1000;
    const ticks = Math.max(1, Math.min(EVO_MAX_TICKS, Math.round(sumTicks / roundCount)));
    const intactJoints = Math.max(0, Math.min(first.totalJoints, Math.round(sumIntact / roundCount)));
    const fitness = Math.round((sumFitness / roundCount) * 1000) / 1000;

    out[slot] = {
      slot,
      gene: first.gene >>> 0,
      fitness,
      maxDistM,
      peakTimeS,
      ticks,
      intactJoints,
      totalJoints: first.totalJoints,
      reason: bestRound.reason,
      roundFitnesses,
    };
  }

  return out;
}
