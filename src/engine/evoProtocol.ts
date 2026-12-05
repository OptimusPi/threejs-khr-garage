export const EVO_POP_SIZE = 10;
export const EVO_MAX_POP_SIZE = 24;
export const EVO_ROUNDS_PER_GEN = 5;
export const EVO_COURSE_LENGTH_M = 1200;
export const EVO_ROAD_WIDTH_M = 14;
export const EVO_FIXED_DT = 1 / 60;
export const EVO_MAX_TICKS = 2700;
export const EVO_MAX_AVG_SPEED_MPS = 85;
export const EVO_MAX_HEAT_DIST_M = EVO_MAX_TICKS * EVO_FIXED_DT * EVO_MAX_AVG_SPEED_MPS;
export const EVO_QUORUM_FITNESS_TOLERANCE = 0.25;
export const EVO_POSE_FRAME_TYPE = 0x01;

// Rapier interactionGroups: upper 16 bits = membership, lower 16 bits = filter
// World is member of group 0 (0x0001) and collides with all vehicle chassis & breakaway panels (0xffff)
export const WORLD_COLLISION_GROUPS = 0x0001ffff;

export type CarTerminationReason =
  | 'running'
  | 'finished'
  | 'stall'
  | 'flipped'
  | 'oob'
  | 'bracket'
  | 'timeout';

export interface CarEvalResult {
  slot: number;
  gene: number;
  fitness: number;
  maxDistM: number;
  peakTimeS: number;
  ticks: number;
  intactJoints: number;
  totalJoints: number;
  reason: CarTerminationReason;
  roundFitnesses?: readonly number[];
}

export interface RoomConfig {
  popSize: number;
  mutationRate: number;
  eliteCount: number;
  immigrantCount: number;
  isPublic: boolean;
}

export interface GenerationHistoryPoint {
  generation: number;
  bestGene: string;
  bestFitness: number;
  medianFitness: number;
  bestDistM: number;
}

export interface ChampionRecord {
  gene: number;
  geneHex: string;
  fitness: number;
  maxDistM: number;
  peakTimeS: number;
  intactRatio: number;
  discoveredGen: number;
  roomId: string;
  verified: boolean;
}

export interface RoomSnapshot {
  roomId: string;
  courseSeed: number;
  generation: number;
  genes: string[];
  elites: string[];
  pendingInjections: string[];
  config: RoomConfig;
  bestHistory: GenerationHistoryPoint[];
  hallOfFame: ChampionRecord[];
  quorumPendingCount: number;
  headlessActive: boolean;
}

export type EvoClientMessage =
  | { type: 'GEN_RESULT'; generation: number; results: CarEvalResult[] }
  | { type: 'INJECT_GENE'; gene: string | number }
  | { type: 'CONFIG_PATCH'; mutationRate?: number; popSize?: number; courseSeed?: number; reset?: boolean }
  | { type: 'PING' };

export type EvoServerMessage =
  | { type: 'GEN_START'; snapshot: RoomSnapshot }
  | {
      type: 'GEN_COMPLETE';
      completedGen: number;
      bestGene: string;
      bestFitness: number;
      medianFitness: number;
      verified: boolean;
      snapshot: RoomSnapshot;
    }
  | { type: 'QUORUM_PROGRESS'; generation: number; pendingCount: number; requiredCount: number }
  | { type: 'INJECT_QUEUED'; gene: string; pendingCount: number }
  | { type: 'ERROR'; message: string }
  | { type: 'PONG' };

export interface CarPoseSample {
  x: number;
  y: number;
  z: number;
  qx: number;
  qy: number;
  qz: number;
  qw: number;
}

export interface DecodedPoseFrame {
  generation: number;
  tick: number;
  poses: CarPoseSample[];
}

export function computeFitness(
  maxDistM: number,
  peakTimeS: number,
  intactJoints: number,
  totalJoints: number,
): number {
  const d = Math.max(0, Math.min(EVO_MAX_HEAT_DIST_M, Number.isFinite(maxDistM) ? maxDistM : 0));
  const t = Math.max(1, Number.isFinite(peakTimeS) ? peakTimeS : 1);
  const intactRatio = totalJoints > 0 ? Math.max(0, Math.min(1, intactJoints / totalJoints)) : 1;
  return d + 2.0 * (d / t) + 5.0 * intactRatio;
}

export function validateGenResultReport(
  generation: number,
  results: readonly CarEvalResult[],
  expectedGenes: readonly number[],
): { ok: true } | { ok: false; error: string } {
  if (!Number.isInteger(generation) || generation < 0) {
    return { ok: false, error: 'Invalid generation index' };
  }
  if (!Array.isArray(results) || results.length !== expectedGenes.length) {
    return { ok: false, error: `Expected ${expectedGenes.length} car results, got ${Array.isArray(results) ? results.length : 0}` };
  }
  for (let i = 0; i < results.length; i++) {
    const r = results[i]!;
    if (!r || typeof r !== 'object') return { ok: false, error: `Slot ${i} missing` };
    if (r.slot !== i) return { ok: false, error: `Slot mismatch at ${i}: got ${String(r.slot)}` };
    if ((r.gene >>> 0) !== (expectedGenes[i]! >>> 0)) {
      return { ok: false, error: `Gene mismatch at slot ${i}` };
    }
    if (!Number.isFinite(r.maxDistM) || r.maxDistM < 0 || r.maxDistM > EVO_MAX_HEAT_DIST_M + 0.5) {
      return { ok: false, error: `Invalid maxDistM at slot ${i}: ${String(r.maxDistM)}` };
    }
    if (!Number.isInteger(r.ticks) || r.ticks < 1 || r.ticks > EVO_MAX_TICKS) {
      return { ok: false, error: `Invalid ticks at slot ${i}: ${String(r.ticks)}` };
    }
    if (!Number.isFinite(r.peakTimeS) || r.peakTimeS < 0 || r.peakTimeS > 45.05) {
      return { ok: false, error: `Invalid peakTimeS at slot ${i}: ${String(r.peakTimeS)}` };
    }
    const avgSpeed = r.maxDistM / Math.max(0.5, r.peakTimeS);
    if (avgSpeed > EVO_MAX_AVG_SPEED_MPS) {
      return { ok: false, error: `Speed bound exceeded at slot ${i}: ${avgSpeed.toFixed(1)} m/s` };
    }
    if (!Number.isInteger(r.totalJoints) || r.totalJoints < 0 || r.totalJoints > 64) {
      return { ok: false, error: `Invalid totalJoints at slot ${i}` };
    }
    if (!Number.isInteger(r.intactJoints) || r.intactJoints < 0 || r.intactJoints > r.totalJoints) {
      return { ok: false, error: `Invalid intactJoints at slot ${i}` };
    }
    if (!Number.isFinite(r.fitness)) {
      return { ok: false, error: `Invalid fitness at slot ${i}` };
    }
    if (r.roundFitnesses !== undefined) {
      if (
        !Array.isArray(r.roundFitnesses) ||
        r.roundFitnesses.length < 1 ||
        r.roundFitnesses.length > EVO_ROUNDS_PER_GEN
      ) {
        return { ok: false, error: `Invalid roundFitnesses length at slot ${i}` };
      }
      const maxSingleRoundFitness = EVO_MAX_HEAT_DIST_M + 2.0 * EVO_MAX_AVG_SPEED_MPS + 5.05;
      let sumRf = 0;
      for (let k = 0; k < r.roundFitnesses.length; k++) {
        const rf = r.roundFitnesses[k]!;
        if (!Number.isFinite(rf) || rf < 0 || rf > maxSingleRoundFitness) {
          return { ok: false, error: `Invalid roundFitnesses[${k}] at slot ${i}` };
        }
        sumRf += rf;
      }
      const meanRf = sumRf / r.roundFitnesses.length;
      if (Math.abs(r.fitness - meanRf) > 0.05) {
        return { ok: false, error: `Mean fitness mismatch at slot ${i}` };
      }
    }

    if (!r.roundFitnesses || r.roundFitnesses.length === 1) {
      const expectedFitness = computeFitness(r.maxDistM, r.peakTimeS, r.intactJoints, r.totalJoints);
      if (Math.abs(r.fitness - expectedFitness) > 0.05) {
        return { ok: false, error: `Fitness mismatch at slot ${i}` };
      }
    } else {
      const minIntactRatio =
        r.totalJoints > 0 ? Math.max(0, (r.intactJoints - 0.5) / r.totalJoints) : 1;
      const maxIntactRatio =
        r.totalJoints > 0 ? Math.min(1, (r.intactJoints + 0.5) / r.totalJoints) : 1;
      const minMeanFitness = r.maxDistM + 2.0 * (r.maxDistM / 45.05) + 5.0 * minIntactRatio;
      const maxMeanFitness =
        r.maxDistM + 2.0 * Math.min(r.maxDistM, EVO_MAX_AVG_SPEED_MPS) + 5.0 * maxIntactRatio;
      if (r.fitness < minMeanFitness - 0.06 || r.fitness > maxMeanFitness + 0.06) {
        return { ok: false, error: `Fitness out of multi-round mean bounds at slot ${i}` };
      }
    }
  }
  return { ok: true };
}

export function reportsMeetQuorum(
  a: readonly CarEvalResult[],
  b: readonly CarEvalResult[],
  tolerance = EVO_QUORUM_FITNESS_TOLERANCE,
): boolean {
  if (a.length !== b.length || a.length === 0) return false;
  for (let i = 0; i < a.length; i++) {
    if ((a[i]!.gene >>> 0) !== (b[i]!.gene >>> 0)) return false;
    if (Math.abs(a[i]!.fitness - b[i]!.fitness) > tolerance) return false;
  }
  return true;
}

const INV_SQRT2 = 1 / Math.SQRT2;
const SCALE_10BIT = 511;

function packSmallestThreeQuat(qx: number, qy: number, qz: number, qw: number): number {
  const len = Math.hypot(qx, qy, qz, qw) || 1;
  const comps = [qx / len, qy / len, qz / len, qw / len];
  let maxIdx = 0;
  let maxAbs = Math.abs(comps[0]!);
  for (let i = 1; i < 4; i++) {
    const a = Math.abs(comps[i]!);
    if (a > maxAbs) {
      maxAbs = a;
      maxIdx = i;
    }
  }
  const sign = comps[maxIdx]! < 0 ? -1 : 1;
  const encoded: number[] = [];
  for (let i = 0; i < 4; i++) {
    if (i === maxIdx) continue;
    const norm = Math.max(-1, Math.min(1, (comps[i]! * sign) / INV_SQRT2));
    const q = Math.max(-SCALE_10BIT, Math.min(SCALE_10BIT, Math.round(norm * SCALE_10BIT)));
    encoded.push((q + SCALE_10BIT) & 0x3ff);
  }
  return ((maxIdx & 0x3) | (encoded[0]! << 2) | (encoded[1]! << 12) | (encoded[2]! << 22)) >>> 0;
}

function unpackSmallestThreeQuat(packed: number): [number, number, number, number] {
  const maxIdx = packed & 0x3;
  const c0 = (((packed >>> 2) & 0x3ff) - SCALE_10BIT) / SCALE_10BIT * INV_SQRT2;
  const c1 = (((packed >>> 12) & 0x3ff) - SCALE_10BIT) / SCALE_10BIT * INV_SQRT2;
  const c2 = (((packed >>> 22) & 0x3ff) - SCALE_10BIT) / SCALE_10BIT * INV_SQRT2;
  const vals = [c0, c1, c2];
  const sumSq = c0 * c0 + c1 * c1 + c2 * c2;
  const missing = Math.sqrt(Math.max(0, 1 - sumSq));
  const out: [number, number, number, number] = [0, 0, 0, 1];
  let src = 0;
  for (let i = 0; i < 4; i++) {
    out[i] = i === maxIdx ? missing : vals[src++]!;
  }
  return out;
}

export function encodePoseFrame(
  generation: number,
  tick: number,
  poses: readonly CarPoseSample[],
): ArrayBuffer {
  const carCount = Math.min(255, poses.length);
  const buf = new ArrayBuffer(8 + carCount * 16);
  const view = new DataView(buf);
  view.setUint8(0, EVO_POSE_FRAME_TYPE);
  view.setUint8(1, carCount);
  view.setUint16(2, generation & 0xffff, true);
  view.setUint32(4, tick >>> 0, true);
  for (let i = 0; i < carCount; i++) {
    const p = poses[i]!;
    const off = 8 + i * 16;
    view.setFloat32(off, p.x, true);
    view.setFloat32(off + 4, p.y, true);
    view.setFloat32(off + 8, p.z, true);
    view.setUint32(off + 12, packSmallestThreeQuat(p.qx, p.qy, p.qz, p.qw), true);
  }
  return buf;
}

export function decodePoseFrame(buffer: ArrayBuffer | Uint8Array): DecodedPoseFrame | null {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (bytes.byteLength < 8) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint8(0) !== EVO_POSE_FRAME_TYPE) return null;
  const carCount = view.getUint8(1);
  if (bytes.byteLength !== 8 + carCount * 16) return null;
  const generation = view.getUint16(2, true);
  const tick = view.getUint32(4, true);
  const poses: CarPoseSample[] = new Array(carCount);
  for (let i = 0; i < carCount; i++) {
    const off = 8 + i * 16;
    const [qx, qy, qz, qw] = unpackSmallestThreeQuat(view.getUint32(off + 12, true));
    poses[i] = {
      x: view.getFloat32(off, true),
      y: view.getFloat32(off + 4, true),
      z: view.getFloat32(off + 8, true),
      qx,
      qy,
      qz,
      qw,
    };
  }
  return { generation, tick, poses };
}
