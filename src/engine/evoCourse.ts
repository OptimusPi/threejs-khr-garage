import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {
  SIDE_METRES,
  STOREY_METRES,
  instanceBatches,
  planSettlement,
  poseToFloat,
  triangleCorners,
  type PieceKind,
  type PlacedPiece,
  type RoadLike,
} from '@khr3/c12';
import { makeTerrain, roadFromPoints, type V3 } from '@khr3/roads';
import { mulberry32 } from './evoGenetics';
import { EVO_COURSE_LENGTH_M, EVO_ROAD_WIDTH_M } from './evoProtocol';

export type CourseZoneId = 'warmup' | 'moguls' | 'water_ford' | 'gaps' | 'rock_crawl' | 'finish';
export type CourseBiomeId = 'rainbow' | 'city_drawbridge' | 'mountain_valley';

export const EVO_EPOCH_LENGTH_M = 1200;
export const EVO_STREAM_CHUNK_M = 150;
export const EVO_STREAM_RING_SLOTS = 6;

export function courseBiomeFromSeed(courseSeed: number): CourseBiomeId {
  const nibble = (courseSeed >>> 28) & 0xf;
  if (nibble === 0xc) return 'city_drawbridge';
  if (nibble === 0xd) return 'mountain_valley';
  return 'rainbow';
}

export function makeSeedForBiome(biome: CourseBiomeId, rawEntropy: number): number {
  const low28 = (rawEntropy >>> 0) & 0x0fffffff;
  const safeLow = low28 === 0 ? 0x01a2b3c4 : low28;
  if (biome === 'city_drawbridge') return (0xc0000000 | safeLow) >>> 0;
  if (biome === 'mountain_valley') return (0xd0000000 | safeLow) >>> 0;
  return safeLow >>> 0;
}

export interface CourseGapSpec {
  rampStartS: number;
  lipS: number;
  landingS: number;
  rampHeightM: number;
  landingDropM: number;
  isDrawbridge?: boolean;
}

export interface CourseWaterBasin {
  startS: number;
  endS: number;
  maxDepthM: number;
  halfWidthM: number;
}

export interface DrawbridgeSpec {
  id: string;
  lipS: number;
  landingS: number;
  leafLengthM: number;
  widthM: number;
  thicknessM: number;
  maxOpenRad: number;
  phaseOffsetS: number;
  southHingePos: [number, number, number];
  southBaseQuat: [number, number, number, number];
  northHingePos: [number, number, number];
  northBaseQuat: [number, number, number, number];
}

export interface CityBuildingCollider {
  center: [number, number, number];
  halfExtents: [number, number, number];
  quaternion: [number, number, number, number];
}

export interface CourseBollard {
  s: number;
  u: number;
  x: number;
  y: number;
  z: number;
  center: [number, number, number];
  quaternion: [number, number, number, number];
  radius: number;
  height: number;
}

export interface CourseSample {
  s: number;
  x: number;
  y: number;
  z: number;
  tangent: THREE.Vector3;
  normal: THREE.Vector3;
  left: THREE.Vector3;
  bankRad: number;
  gradeRad: number;
  isGap: boolean;
  distToNextGap: number;
  zone: CourseZoneId;
}

export interface CourseProjection {
  s: number;
  lateralErr: number;
  sample: CourseSample;
}

export interface CourseData {
  courseSeed: number;
  biome: CourseBiomeId;
  bracketHalfWidthM: number | null;
  lengthM: number;
  totalMeshLengthM: number;
  roadWidthM: number;
  gaps: readonly CourseGapSpec[];
  waterBasins: readonly CourseWaterBasin[];
  drawbridges: readonly DrawbridgeSpec[];
  bollards: readonly CourseBollard[];
  cityColliders: readonly CityBuildingCollider[];
  sample: (s: number, target?: CourseSample) => CourseSample;
  surfaceHeightOffset: (s: number, u: number) => number;
  terrainWorldHeight: ((x: number, z: number, sHint?: number, uHint?: number) => number) | null;
  waterLevelAt: (s: number, u?: number) => number | null;
  waterLevelWorld: (x: number, z: number, hintS?: number) => number | null;
  gapsInRange: (sStart: number, sEnd: number) => CourseGapSpec[];
  waterBasinsInRange: (sStart: number, sEnd: number) => CourseWaterBasin[];
  drawbridgesInRange: (sStart: number, sEnd: number) => DrawbridgeSpec[];
  bollardsInRange: (sStart: number, sEnd: number) => CourseBollard[];
  cityCollidersInRange: (sStart: number, sEnd: number) => CityBuildingCollider[];
  isGapAt: (s: number) => boolean;
  projectPoint: (x: number, z: number, hintS?: number) => CourseProjection;
}

function hashEpochSeed(baseSeed: number, epoch: number): number {
  if (epoch === 0) return (baseSeed ^ 0x51a3c9e7) >>> 0;
  let h = (baseSeed ^ Math.imul(epoch + 1, 0x9e3779b1)) >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / Math.max(1e-6, edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Deterministic bascule drawbridge cycle in true physics seconds:
 * - Closed deck -> smooth hydraulic lift up to `maxOpenRad` -> smooth lower.
 */
export function evalDrawbridgeAngleRad(
  elapsedS: number,
  phaseOffsetS: number,
  maxOpenRad: number,
): number {
  const period = 16.0;
  const t = (((elapsedS + phaseOffsetS) % period) + period) % period;
  if (t < 5.5) return 0;
  if (t < 9.5) return maxOpenRad * smoothstep(5.5, 9.5, t);
  if (t < 12.0) return maxOpenRad;
  return maxOpenRad * (1 - smoothstep(12.0, 16.0, t));
}

export function createSampleStruct(): CourseSample {
  return {
    s: 0,
    x: 0,
    y: 0,
    z: 0,
    tangent: new THREE.Vector3(0, 0, 1),
    normal: new THREE.Vector3(0, 1, 0),
    left: new THREE.Vector3(1, 0, 0),
    bankRad: 0,
    gradeRad: 0,
    isGap: false,
    distToNextGap: Infinity,
    zone: 'warmup',
  };
}

interface EpochProfile {
  epoch: number;
  baseS: number;
  baseY: number;
  endY: number;
  z1Phase: number;
  z1Harmonic: number;
  bendAmp: number;
  bendDir: 1 | -1;
  bankMaxRad: number;
  mogulPhase: number;
  rockPhase: number;
  rockFreq: number;
  gaps: CourseGapSpec[];
  waterBasins: CourseWaterBasin[];
  bollardSeeds: { s: number; offsets: number[] }[];
}

function buildEpochProfile(
  seed: number,
  biome: CourseBiomeId,
  epoch: number,
  baseY: number,
): EpochProfile {
  const rng = mulberry32(hashEpochSeed(seed, epoch));
  const baseS = epoch * EVO_EPOCH_LENGTH_M;
  const diffScale = Math.min(1.65, 1 + epoch * 0.14);

  const z1Phase = rng() * Math.PI * 2;
  const z1Harmonic = 0.22 + rng() * 0.14;
  const bendAmp = (biome === 'mountain_valley' ? 18 + rng() * 8 : 10 + rng() * 6) * Math.min(1.35, 1 + epoch * 0.08);
  const bendDir: 1 | -1 = rng() < 0.5 ? 1 : -1;
  const bankMaxRad =
    biome === 'city_drawbridge'
      ? ((5 + rng() * 3) * Math.PI) / 180
      : ((13 + rng() * 4) * Math.PI) / 180;
  const mogulPhase = rng() * Math.PI * 2;

  const gapStarts = [430 + rng() * 25, 535 + rng() * 25, 645 + rng() * 25];
  const gaps: CourseGapSpec[] =
    biome === 'mountain_valley'
      ? epoch === 0
        ? []
        : [
            {
              rampStartS: baseS + 520,
              lipS: baseS + 544,
              landingS: baseS + 544 + 7.5 * Math.min(1.4, diffScale),
              rampHeightM: 2.4,
              landingDropM: 1.1,
            },
          ]
      : biome === 'city_drawbridge'
        ? (() => {
            const b0 = baseS + 380 + rng() * 15;
            const b1 = baseS + 685 + rng() * 15;
            return [
              {
                rampStartS: b0,
                lipS: b0 + 20,
                landingS: b0 + 20 + 16.0,
                rampHeightM: 0.35,
                landingDropM: 0,
                isDrawbridge: true,
              },
              {
                rampStartS: b1,
                lipS: b1 + 20,
                landingS: b1 + 20 + 17.0,
                rampHeightM: 0.45,
                landingDropM: 0,
                isDrawbridge: true,
              },
            ];
          })()
        : gapStarts.map((startLocal, idx) => {
            const start = baseS + startLocal;
            const rampLen = 22 + idx * 2;
            const angleDeg = 16 + idx * 3 + rng() * 2;
            const rampHeightM = Math.tan((angleDeg * Math.PI) / 180) * rampLen * 0.55;
            const gapSpan = (6.5 + idx * 2.2 + rng() * 1.4) * Math.min(1.35, 1 + epoch * 0.08);
            return {
              rampStartS: start,
              lipS: start + rampLen,
              landingS: start + rampLen + gapSpan,
              rampHeightM,
              landingDropM: 1.2 + idx * 0.4,
            };
          });

  const rockPhase = rng() * Math.PI * 2;
  const rockFreq = 0.34 + rng() * 0.08;

  const bollardSeeds: { s: number; offsets: number[] }[] = [];
  for (let bsLocal = 790; bsLocal <= 1170; bsLocal += 24) {
    const lanePick = Math.floor(rng() * 3);
    const offsets = lanePick === 0 ? [2.8] : lanePick === 1 ? [-2.6] : [-4.2, 4.2];
    bollardSeeds.push({ s: baseS + bsLocal, offsets });
  }

  // Flooded amphibious water ford basin in every epoch (deepens with epoch k!)
  const fordDepth = Math.min(0.92, (biome === 'mountain_valley' ? 0.62 : 0.52) + epoch * 0.08);
  const waterBasins: CourseWaterBasin[] = [
    {
      startS: baseS + 312,
      endS: baseS + 364,
      maxDepthM: fordDepth,
      halfWidthM: EVO_ROAD_WIDTH_M * 0.5 + 3.5,
    },
  ];
  if (epoch >= 1) {
    waterBasins.push({
      startS: baseS + 712,
      endS: baseS + 758,
      maxDepthM: Math.min(1.05, fordDepth + 0.16),
      halfWidthM: EVO_ROAD_WIDTH_M * 0.5 + 3.5,
    });
  }

  // Compute exact endY at local sigma = 1200 so next epoch starts C1-continuously
  let climbDelta = 0;
  if (biome === 'city_drawbridge') {
    climbDelta = (EVO_EPOCH_LENGTH_M - 820) * 0.085;
  } else if (biome === 'mountain_valley') {
    const valleyEnd = Math.sin(((1200 - 240) / 260) * Math.PI * 2) * 3.2;
    climbDelta = valleyEnd + (EVO_EPOCH_LENGTH_M - 560) * 0.105;
  } else {
    climbDelta = (EVO_EPOCH_LENGTH_M - 750) * 0.14;
  }

  return {
    epoch,
    baseS,
    baseY,
    endY: baseY + climbDelta,
    z1Phase,
    z1Harmonic,
    bendAmp,
    bendDir,
    bankMaxRad,
    mogulPhase,
    rockPhase,
    rockFreq,
    gaps,
    waterBasins,
    bollardSeeds,
  };
}

function evalEpochCenterX(ep: EpochProfile, biome: CourseBiomeId, sigma: number): number {
  if (biome === 'mountain_valley') {
    if (sigma <= 95) return 0;
    const env = smoothstep(95, 165, sigma) * (1 - smoothstep(1120, 1185, sigma));
    return (
      ep.bendDir *
      (ep.bendAmp * Math.sin(((sigma - 100) / 310) * Math.PI * 2) +
        8.5 * Math.sin(((sigma - 100) / 155) * Math.PI * 2 + ep.z1Phase)) *
      env
    );
  }
  if (sigma <= 145) return 0;
  if (sigma < 410) {
    const env = smoothstep(145, 185, sigma) * (1 - smoothstep(370, 410, sigma));
    const u = (sigma - 150) / 250;
    return ep.bendDir * ep.bendAmp * Math.sin(u * Math.PI * 2) * env;
  }
  if (ep.epoch >= 1 && sigma > 430 && sigma < 740) {
    const env = smoothstep(430, 470, sigma) * (1 - smoothstep(700, 740, sigma));
    return -ep.bendDir * (ep.bendAmp * 0.6) * Math.sin(((sigma - 430) / 310) * Math.PI * 2) * env;
  }
  return 0;
}

function evalEpochCenterY(ep: EpochProfile, biome: CourseBiomeId, sGlobal: number, sigma: number): number {
  let y = ep.baseY;

  // Water ford depression carved smoothly into road elevation
  for (const wb of ep.waterBasins) {
    if (sGlobal > wb.startS && sGlobal < wb.endS) {
      const mid = (wb.startS + wb.endS) * 0.5;
      const halfSpan = (wb.endS - wb.startS) * 0.5;
      const q = Math.max(0, 1 - Math.abs(sGlobal - mid) / halfSpan);
      const bowl = q * q * (3 - 2 * q);
      y -= wb.maxDepthM * bowl;
    }
  }

  if (sigma <= 62) return y;

  if (biome === 'city_drawbridge') {
    const aveEnv = smoothstep(62, 125, sigma) * (1 - smoothstep(290, 310, sigma));
    y += Math.sin(((sigma - 62) / 48) * Math.PI * 2 + ep.z1Phase) * 0.28 * aveEnv;
    for (const g of ep.gaps) {
      if (sGlobal >= g.rampStartS && sGlobal <= g.lipS) {
        const t = (sGlobal - g.rampStartS) / Math.max(1, g.lipS - g.rampStartS);
        y += g.rampHeightM * smoothstep(0, 1, t);
      } else if (sGlobal > g.lipS && sGlobal < g.landingS) {
        y += g.rampHeightM;
      } else if (sGlobal >= g.landingS && sGlobal <= g.landingS + 26) {
        y += g.rampHeightM * (1 - smoothstep(g.landingS, g.landingS + 26, sGlobal));
      }
    }
    if (sigma > 820) {
      const climb = Math.min(sigma, EVO_EPOCH_LENGTH_M) - 820;
      const rIn = smoothstep(820, 875, sigma);
      y +=
        climb * 0.085 * rIn +
        Math.sin((sigma - 820) * 0.24 + ep.rockPhase) * 0.28 * rIn * (1 - smoothstep(1175, 1198, sigma));
    }
    return y;
  }

  if (biome === 'mountain_valley') {
    const env1 = smoothstep(62, 120, sigma) * (1 - smoothstep(1165, 1198, sigma));
    y += Math.sin(((sigma - 62) / 42) * Math.PI * 2 + ep.z1Phase) * 0.45 * env1;
    if (sigma > 240) {
      const valleyDip =
        Math.sin(((Math.min(sigma, EVO_EPOCH_LENGTH_M) - 240) / 260) * Math.PI * 2) *
        3.2 *
        smoothstep(240, 305, sigma);
      y += valleyDip;
    }
    if (sigma > 560) {
      const climbSpan = Math.min(sigma, EVO_EPOCH_LENGTH_M) - 560;
      const rIn = smoothstep(560, 620, sigma);
      const endFlat = 1 - smoothstep(1170, 1198, sigma);
      const ledges =
        (Math.sin((sigma - 560) * ep.rockFreq + ep.rockPhase) * 0.44 +
          Math.sin((sigma - 560) * ep.rockFreq * 1.9) * 0.18) *
        rIn *
        endFlat;
      y += climbSpan * 0.105 * rIn + ledges;
    }
    return y;
  }

  // Rainbow Road
  if (sigma < 165) {
    const env1 = smoothstep(62, 115, sigma) * (1 - smoothstep(138, 162, sigma));
    const wave =
      Math.sin(((sigma - 62) / 34) * Math.PI * 2 + ep.z1Phase) * 0.34 +
      Math.sin(((sigma - 62) / 17) * Math.PI * 2 + ep.z1Phase * 1.7) * (ep.z1Harmonic * 0.35);
    y += wave * env1;
  }

  if (sigma > 145 && sigma < 310) {
    const env2 = smoothstep(145, 185, sigma) * (1 - smoothstep(285, 310, sigma));
    y += Math.sin((sigma - 150) * 0.042) * 1.15 * env2;
  }

  let gapElevation = 0;
  for (const g of ep.gaps) {
    if (sGlobal >= g.rampStartS && sGlobal <= g.lipS) {
      const t = (sGlobal - g.rampStartS) / (g.lipS - g.rampStartS);
      gapElevation += g.rampHeightM * (t * t * (1.25 - 0.25 * t));
    } else if (sGlobal > g.lipS && sGlobal < g.landingS) {
      const bridge = smoothstep(g.lipS, g.landingS, sGlobal);
      gapElevation += g.rampHeightM * (1 - bridge) - g.landingDropM * bridge;
    } else if (sGlobal >= g.landingS) {
      const rec = 1 - smoothstep(g.landingS, g.landingS + 38, sGlobal);
      gapElevation -= g.landingDropM * rec;
    }
  }
  y += gapElevation;

  if (sigma > 750) {
    const climbSpan = Math.min(sigma, EVO_EPOCH_LENGTH_M) - 750;
    const rampIn = smoothstep(750, 795, sigma);
    const baseClimb = climbSpan * 0.14 * rampIn;
    const stairPhase = (sigma - 750) * ep.rockFreq + ep.rockPhase;
    const stairLedge = (Math.sin(stairPhase) * 0.55 + Math.sin(stairPhase * 2.0) * 0.24) * rampIn;
    const endFlatten = 1 - smoothstep(1175, 1198, sigma);
    y += baseClimb + stairLedge * endFlatten;
  }

  return y;
}

export function createCourseData(courseSeed: number): CourseData {
  const seed = courseSeed >>> 0;
  const biome = courseBiomeFromSeed(seed);
  const bracketHalfWidthM =
    biome === 'city_drawbridge' ? 16.5 : biome === 'mountain_valley' ? 18.5 : null;
  const lengthM = EVO_COURSE_LENGTH_M;
  const totalMeshLengthM = EVO_COURSE_LENGTH_M + 36;
  const roadWidthM = EVO_ROAD_WIDTH_M;

  // Lazy sequential epoch metadata (only 1 small struct per 1200m of frontier ever reached)
  const epochs: EpochProfile[] = [buildEpochProfile(seed, biome, 0, 0)];
  const getEpoch = (epochIdx: number): EpochProfile => {
    const target = Math.max(0, Math.floor(epochIdx));
    while (epochs.length <= target) {
      const prev = epochs[epochs.length - 1]!;
      epochs.push(buildEpochProfile(seed, biome, epochs.length, prev.endY));
    }
    return epochs[target]!;
  };

  const centerX = (s: number): number => {
    const clamped = Math.max(0, s);
    const epIdx = Math.floor(clamped / EVO_EPOCH_LENGTH_M);
    const ep = getEpoch(epIdx);
    return evalEpochCenterX(ep, biome, clamped - ep.baseS);
  };

  const centerY = (s: number): number => {
    const clamped = Math.max(0, s);
    const epIdx = Math.floor(clamped / EVO_EPOCH_LENGTH_M);
    const ep = getEpoch(epIdx);
    return evalEpochCenterY(ep, biome, clamped, clamped - ep.baseS);
  };

  const bankAngleAt = (s: number): number => {
    const clamped = Math.max(0, s);
    const ep = getEpoch(Math.floor(clamped / EVO_EPOCH_LENGTH_M));
    const sigma = clamped - ep.baseS;
    if (biome === 'mountain_valley') {
      if (sigma < 110 || sigma > 1160) return 0;
      const env = smoothstep(110, 160, sigma) * (1 - smoothstep(1110, 1160, sigma));
      return -ep.bendDir * ep.bankMaxRad * 0.65 * Math.cos(((sigma - 100) / 310) * Math.PI * 2) * env;
    }
    if (sigma < 150 || sigma > 405) return 0;
    const env = smoothstep(150, 185, sigma) * (1 - smoothstep(370, 405, sigma));
    const u = (sigma - 150) / 250;
    return -ep.bendDir * ep.bankMaxRad * Math.sin(u * Math.PI * 2) * env;
  };

  const surfaceHeightOffset = (s: number, u: number): number => {
    const clamped = Math.max(0, s);
    const ep = getEpoch(Math.floor(clamped / EVO_EPOCH_LENGTH_M));
    const sigma = clamped - ep.baseS;
    let offset = 0;
    if (biome === 'city_drawbridge') {
      if (sigma > 240 && sigma < 305) {
        const env = smoothstep(240, 260, sigma) * (1 - smoothstep(290, 305, sigma));
        offset += Math.sin(sigma * 0.22 + ep.mogulPhase) * 0.14 * env;
      }
      return offset;
    }
    if (sigma > 180 && sigma < 305) {
      const env = smoothstep(180, 215, sigma) * (1 - smoothstep(285, 305, sigma));
      const mogul = Math.sin(sigma * 0.26 + ep.mogulPhase) * Math.sin(u * 0.62);
      offset += mogul * 0.25 * env;
    }
    if (sigma > 775 && sigma < 1190) {
      const env = smoothstep(775, 815, sigma) * (1 - smoothstep(1165, 1190, sigma));
      const asym = Math.sin(sigma * 0.52 + u * 0.72 + ep.rockPhase) * 0.24;
      offset += asym * env;
    }
    return offset;
  };

  const isGapAt = (s: number): boolean => {
    if (s <= 0) return false;
    const ep = getEpoch(Math.floor(s / EVO_EPOCH_LENGTH_M));
    for (const g of ep.gaps) {
      if (s > g.lipS && s < g.landingS) return true;
    }
    return false;
  };

  const distToNextGapAt = (s: number): number => {
    const epIdx = Math.max(0, Math.floor(s / EVO_EPOCH_LENGTH_M));
    let best = Infinity;
    for (let k = epIdx; k <= epIdx + 1; k++) {
      const ep = getEpoch(k);
      for (const g of ep.gaps) {
        if (s <= g.lipS) {
          const d = g.lipS - s;
          if (d < best) best = d;
        }
      }
      if (best < Infinity) break;
    }
    return best;
  };

  const zoneAt = (s: number): CourseZoneId => {
    const clamped = Math.max(0, s);
    const ep = getEpoch(Math.floor(clamped / EVO_EPOCH_LENGTH_M));
    for (const wb of ep.waterBasins) {
      if (clamped >= wb.startS && clamped <= wb.endS) return 'water_ford';
    }
    const sigma = clamped - ep.baseS;
    if (sigma < 150) return 'warmup';
    if (sigma < 400) return 'moguls';
    if (sigma < 750) return 'gaps';
    return 'rock_crawl';
  };

  // ============================================================================
  // O(1) Ring-Buffered Exact Euclidean 3D Arc-Length Integrator (s in [0, +inf))
  // Fixed 8-slot pool of 240m blocks (481 samples @ 0.5m) allocated ONCE at boot!
  // ============================================================================
  const LUT_STEP = 0.5;
  const SAMPLES_PER_BLOCK = 480; // 240m per block
  const BLOCK_M = SAMPLES_PER_BLOCK * LUT_STEP;
  const RING_CAP = 12;

  interface ArcBlockSlot {
    blockIdx: number;
    xs: Float64Array;
    ys: Float64Array;
    zs: Float64Array;
  }

  const ringPool: ArcBlockSlot[] = Array.from({ length: RING_CAP }, () => ({
    blockIdx: -1,
    xs: new Float64Array(SAMPLES_PER_BLOCK + 1),
    ys: new Float64Array(SAMPLES_PER_BLOCK + 1),
    zs: new Float64Array(SAMPLES_PER_BLOCK + 1),
  }));

  // Block start checkpoints [x, y, z] (3 floats per 240m frontier)
  const blockStarts: [number, number, number][] = [[centerX(0), centerY(0), 0]];

  const populateBlock = (slot: ArcBlockSlot, bIdx: number, startXYZ: [number, number, number]): [number, number, number] => {
    slot.blockIdx = bIdx;
    const xs = slot.xs;
    const ys = slot.ys;
    const zs = slot.zs;
    xs[0] = startXYZ[0];
    ys[0] = startXYZ[1];
    zs[0] = startXYZ[2];
    const baseS = bIdx * BLOCK_M;
    const dsSq = LUT_STEP * LUT_STEP;
    for (let i = 1; i <= SAMPLES_PER_BLOCK; i++) {
      const sCur = baseS + i * LUT_STEP;
      const x0 = xs[i - 1]!;
      const y0 = ys[i - 1]!;
      const x1 = centerX(sCur);
      const y1 = centerY(sCur);
      const dx = x1 - x0;
      const dy = y1 - y0;
      const transversalSq = dx * dx + dy * dy;
      if (transversalSq >= dsSq * 0.96) {
        const scale = Math.sqrt((dsSq * 0.96) / transversalSq);
        xs[i] = x0 + dx * scale;
        ys[i] = y0 + dy * scale;
        zs[i] = zs[i - 1]! + Math.sqrt(dsSq * 0.04);
      } else {
        xs[i] = x1;
        ys[i] = y1;
        zs[i] = zs[i - 1]! + Math.sqrt(dsSq - transversalSq);
      }
    }
    return [xs[SAMPLES_PER_BLOCK]!, ys[SAMPLES_PER_BLOCK]!, zs[SAMPLES_PER_BLOCK]!];
  };

  const getArcBlock = (bIdx: number): ArcBlockSlot => {
    const safeIdx = Math.max(0, bIdx);
    const slot = ringPool[safeIdx % RING_CAP]!;
    if (slot.blockIdx === safeIdx) return slot;

    while (blockStarts.length <= safeIdx) {
      const buildIdx = blockStarts.length - 1;
      const buildSlot = ringPool[buildIdx % RING_CAP]!;
      const endPt =
        buildSlot.blockIdx === buildIdx
          ? ([
              buildSlot.xs[SAMPLES_PER_BLOCK]!,
              buildSlot.ys[SAMPLES_PER_BLOCK]!,
              buildSlot.zs[SAMPLES_PER_BLOCK]!,
            ] as [number, number, number])
          : populateBlock(buildSlot, buildIdx, blockStarts[buildIdx]!);
      blockStarts.push(endPt);
    }

    if (slot.blockIdx !== safeIdx) {
      populateBlock(slot, safeIdx, blockStarts[safeIdx]!);
    }
    return slot;
  };

  // Warm initial 6 blocks (0..1440m)
  for (let b = 0; b < 6; b++) getArcBlock(b);

  const evalPos = (s: number, out: THREE.Vector3): THREE.Vector3 => {
    const clamped = Math.max(0, s);
    const bIdx = Math.floor(clamped / BLOCK_M);
    const slot = getArcBlock(bIdx);
    const localF = (clamped - bIdx * BLOCK_M) / LUT_STEP;
    const i0 = Math.min(SAMPLES_PER_BLOCK - 1, Math.max(0, Math.floor(localF)));
    const t = Math.max(0, Math.min(1, localF - i0));
    out.set(
      slot.xs[i0]! + (slot.xs[i0 + 1]! - slot.xs[i0]!) * t,
      slot.ys[i0]! + (slot.ys[i0 + 1]! - slot.ys[i0]!) * t,
      slot.zs[i0]! + (slot.zs[i0 + 1]! - slot.zs[i0]!) * t,
    );
    return out;
  };

  const _p0 = new THREE.Vector3();
  const _p1 = new THREE.Vector3();
  const _t = new THREE.Vector3();
  const _flatLeft = new THREE.Vector3();
  const _flatUp = new THREE.Vector3();
  const _worldUp = new THREE.Vector3(0, 1, 0);

  const sample = (s: number, target?: CourseSample): CourseSample => {
    const out = target ?? createSampleStruct();
    const clamped = Math.max(0, s);
    const s0 = Math.max(0, clamped - 0.4);
    const s1 = clamped + 0.4;
    evalPos(clamped, _p0);
    evalPos(s0, _t);
    evalPos(s1, _p1);
    _t.subVectors(_p1, _t).normalize();

    _flatLeft.crossVectors(_worldUp, _t).normalize();
    _flatUp.crossVectors(_t, _flatLeft).normalize();

    const bank = bankAngleAt(clamped);
    const cosB = Math.cos(bank);
    const sinB = Math.sin(bank);

    out.s = clamped;
    out.x = _p0.x;
    out.y = _p0.y;
    out.z = _p0.z;
    out.tangent.copy(_t);
    out.left.copy(_flatLeft).multiplyScalar(cosB).addScaledVector(_flatUp, sinB).normalize();
    out.normal.crossVectors(_t, out.left).normalize();
    out.bankRad = bank;
    out.gradeRad = Math.asin(Math.max(-1, Math.min(1, _t.y)));
    out.isGap = isGapAt(clamped);
    out.distToNextGap = distToNextGapAt(clamped);
    out.zone = zoneAt(clamped);
    return out;
  };

  // Epoch-scoped @khr3/roads terrain + C12 buildings + drawbridges + bollards in a tiny modulo-3 ring cache
  interface EpochBuiltObjects {
    epoch: number;
    terrainFn: ((x: number, z: number, uHint?: number) => number) | null;
    drawbridges: DrawbridgeSpec[];
    bollards: CourseBollard[];
    cityColliders: CityBuildingCollider[];
    cityPieces: PlacedPiece[];
  }

  const epochObjRing: (EpochBuiltObjects | null)[] = [null, null, null, null];
  const getEpochObjects = (epochIdx: number): EpochBuiltObjects => {
    const eIdx = Math.max(0, Math.floor(epochIdx));
    const slotIdx = eIdx % epochObjRing.length;
    const existing = epochObjRing[slotIdx];
    if (existing && existing.epoch === eIdx) return existing;

    const ep = getEpoch(eIdx);
    const sStart = ep.baseS;
    const sEnd = ep.baseS + EVO_EPOCH_LENGTH_M + 36;
    const tmp = createSampleStruct();

    let terrainFn: ((x: number, z: number, uHint?: number) => number) | null = null;
    if (biome === 'city_drawbridge' || biome === 'mountain_valley') {
      const roadCtrlPts: V3[] = [];
      for (let s = Math.max(0, sStart - 16); s <= sEnd; s += 16) {
        sample(s, tmp);
        roadCtrlPts.push([tmp.x, tmp.y, tmp.z]);
      }
      const khrRoad = roadFromPoints(roadCtrlPts, roadWidthM * 0.5, 2);
      const khrTerrain = makeTerrain(hashEpochSeed(seed, eIdx), khrRoad, {
        amplitude: biome === 'mountain_valley' ? 26 : 7,
        noise: {
          wavelength: biome === 'mountain_valley' ? 150 : 240,
          octaves: 3,
          gain: 0.5,
          lacunarity: 2,
        },
        maxSlope: biome === 'mountain_valley' ? 0.58 : 0.34,
        minShoulder: biome === 'mountain_valley' ? 6 : 10,
        verge: biome === 'city_drawbridge' ? 11.5 : 2.5,
      });
      terrainFn = (x: number, z: number, uHint = 0): number => {
        const baseH = khrTerrain.height(x, z);
        if (biome === 'mountain_valley') {
          const absU = Math.abs(uHint);
          const valleyWall = absU > 8.5 ? Math.pow((absU - 8.5) / 14, 1.65) * 6.2 : 0;
          return baseH + valleyWall;
        }
        return baseH;
      };
    }

    const drawbridges: DrawbridgeSpec[] = [];
    if (biome === 'city_drawbridge') {
      const dbBasis = new THREE.Matrix4();
      const dbQuat = new THREE.Quaternion();
      const sLip = createSampleStruct();
      const sLand = createSampleStruct();
      ep.gaps.forEach((g, idx) => {
        if (!g.isDrawbridge) return;
        sample(g.lipS, sLip);
        sample(g.landingS, sLand);
        const spanM = Math.hypot(sLand.x - sLip.x, sLand.y - sLip.y, sLand.z - sLip.z);
        const leafLengthM = spanM * 0.5 + 0.12;
        dbBasis.makeBasis(sLip.left, sLip.normal, sLip.tangent);
        dbQuat.setFromRotationMatrix(dbBasis).normalize();
        const southBaseQuat: [number, number, number, number] = [dbQuat.x, dbQuat.y, dbQuat.z, dbQuat.w];

        dbBasis.makeBasis(sLand.left, sLand.normal, sLand.tangent);
        dbQuat.setFromRotationMatrix(dbBasis).normalize();
        const northBaseQuat: [number, number, number, number] = [dbQuat.x, dbQuat.y, dbQuat.z, dbQuat.w];

        drawbridges.push({
          id: `drawbridge_e${eIdx}_${idx}`,
          lipS: g.lipS,
          landingS: g.landingS,
          leafLengthM,
          widthM: roadWidthM - 0.5,
          thicknessM: 0.36,
          maxOpenRad: 0.48,
          phaseOffsetS: (eIdx * 2 + idx) * 5.2,
          southHingePos: [sLip.x, sLip.y, sLip.z],
          southBaseQuat,
          northHingePos: [sLand.x, sLand.y, sLand.z],
          northBaseQuat,
        });
      });
    }

    const bollards: CourseBollard[] = [];
    const bolBasis = new THREE.Matrix4();
    const bolQuat = new THREE.Quaternion();
    const radius = 0.42;
    const height = 1.65;
    for (const bSeed of ep.bollardSeeds) {
      for (const u of bSeed.offsets) {
        sample(bSeed.s, tmp);
        const hOff = surfaceHeightOffset(bSeed.s, u);
        const px = tmp.x + tmp.left.x * u + tmp.normal.x * hOff;
        const py = tmp.y + tmp.left.y * u + tmp.normal.y * hOff;
        const pz = tmp.z + tmp.left.z * u + tmp.normal.z * hOff;
        const halfH = height * 0.5;
        bolBasis.makeBasis(tmp.left, tmp.normal, tmp.tangent);
        bolQuat.setFromRotationMatrix(bolBasis).normalize();
        bollards.push({
          s: bSeed.s,
          u,
          x: px,
          y: py,
          z: pz,
          center: [
            px + tmp.normal.x * halfH,
            py + tmp.normal.y * halfH,
            pz + tmp.normal.z * halfH,
          ],
          quaternion: [bolQuat.x, bolQuat.y, bolQuat.z, bolQuat.w],
          radius,
          height,
        });
      }
    }

    const cityColliders: CityBuildingCollider[] = [];
    let cityPieces: PlacedPiece[] = [];
    if (biome === 'city_drawbridge') {
      const c12RoadLike: RoadLike = {
        halfWidth: roadWidthM * 0.5,
        length: EVO_EPOCH_LENGTH_M,
        at: (localS: number) => {
          sample(sStart + localS, tmp);
          const lLen = Math.hypot(tmp.left.x, tmp.left.z) || 1;
          const tLen = Math.hypot(tmp.tangent.x, tmp.tangent.z) || 1;
          return {
            s: localS,
            pos: [tmp.x, tmp.y, tmp.z],
            tangent: [tmp.tangent.x / tLen, 0, tmp.tangent.z / tLen],
            left: [tmp.left.x / lLen, 0, tmp.left.z / lLen],
          };
        },
      };
      const settlement = planSettlement(c12RoadLike, 'city_small', hashEpochSeed(seed, eIdx), {
        centerS: 600,
        setback: 3.5,
      });
      sample(sStart + 52, tmp);
      const minStartZ = eIdx === 0 ? tmp.z : -Infinity;
      const hazardZonesZ: number[] = [];
      for (const g of ep.gaps) {
        sample((g.lipS + g.landingS) * 0.5, tmp);
        hazardZonesZ.push(tmp.z);
      }
      for (const wb of ep.waterBasins) {
        sample((wb.startS + wb.endS) * 0.5, tmp);
        hazardZonesZ.push(tmp.z);
      }

      cityPieces = settlement.pieces.filter((p) => {
        const pf = poseToFloat(p.pose);
        if (pf.position[2] < minStartZ) return false;
        for (const hz of hazardZonesZ) {
          if (Math.abs(pf.position[2] - hz) < 26) return false;
        }
        return true;
      });

      for (const b of settlement.buildings) {
        const pf = poseToFloat(b.pose);
        const bz = pf.position[2];
        if (bz < minStartZ) continue;
        let blocked = false;
        for (const hz of hazardZonesZ) {
          if (Math.abs(bz - hz) < 26) blocked = true;
        }
        if (blocked) continue;
        const storeys = Math.max(1, b.storeys);
        const h = storeys * STOREY_METRES;
        cityColliders.push({
          center: [pf.position[0], pf.position[1] + h * 0.5, pf.position[2]],
          halfExtents: [
            Math.max(1.2, b.width * SIDE_METRES * 0.5),
            h * 0.5,
            Math.max(1.2, b.depth * SIDE_METRES * 0.5),
          ],
          quaternion: pf.quaternion,
        });
      }
    }

    const built: EpochBuiltObjects = {
      epoch: eIdx,
      terrainFn,
      drawbridges,
      bollards,
      cityColliders,
      cityPieces,
    };
    epochObjRing[slotIdx] = built;
    return built;
  };

  const ep0Obj = getEpochObjects(0);
  const ep0 = getEpoch(0);

  const terrainWorldHeight =
    biome === 'city_drawbridge' || biome === 'mountain_valley'
      ? (x: number, z: number, sHint = 0, uHint = 0): number => {
          const obj = getEpochObjects(Math.floor(Math.max(0, sHint) / EVO_EPOCH_LENGTH_M));
          return obj.terrainFn ? obj.terrainFn(x, z, uHint) : 0;
        }
      : null;

  const _waterSmp = createSampleStruct();
  const waterLevelAt = (s: number, u = 0): number | null => {
    if (s < 0) return null;
    const ep = getEpoch(Math.floor(s / EVO_EPOCH_LENGTH_M));
    for (const wb of ep.waterBasins) {
      if (s >= wb.startS && s <= wb.endS && Math.abs(u) <= wb.halfWidthM) {
        sample(wb.startS, _waterSmp);
        return _waterSmp.y - 0.06;
      }
    }
    if (biome === 'city_drawbridge') {
      for (const g of ep.gaps) {
        if (g.isDrawbridge && s >= g.lipS - 2 && s <= g.landingS + 2) {
          sample(g.lipS, _waterSmp);
          return _waterSmp.y - 2.6;
        }
      }
    }
    return null;
  };

  const _projSample = createSampleStruct();
  const projectPoint = (x: number, z: number, hintS = 0): CourseProjection => {
    const centerBlock = Math.max(0, Math.floor(Math.max(0, hintS) / BLOCK_M));
    // Ensure blocks around hintS (or advancing z) are warm
    let bSearch = centerBlock;
    let slot = getArcBlock(bSearch);
    while (z > slot.zs[SAMPLES_PER_BLOCK]! && bSearch < centerBlock + 16) {
      bSearch += 1;
      slot = getArcBlock(bSearch);
    }
    while (bSearch > 0 && z < slot.zs[0]!) {
      bSearch -= 1;
      slot = getArcBlock(bSearch);
    }

    let lo = 0;
    let hi = SAMPLES_PER_BLOCK;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >>> 1;
      if (slot.zs[mid]! <= z) lo = mid;
      else hi = mid;
    }
    const z0 = slot.zs[lo]!;
    const z1 = slot.zs[hi]!;
    const frac = z1 > z0 ? Math.max(0, Math.min(1, (z - z0) / (z1 - z0))) : 0;
    let sEst = Math.max(0, bSearch * BLOCK_M + (lo + frac) * LUT_STEP);

    for (let iter = 0; iter < 2; iter++) {
      sample(sEst, _projSample);
      const dx = x - _projSample.x;
      const dz = z - _projSample.z;
      const tHorizSq = _projSample.tangent.x * _projSample.tangent.x + _projSample.tangent.z * _projSample.tangent.z;
      if (tHorizSq > 1e-6) {
        const ds = (dx * _projSample.tangent.x + dz * _projSample.tangent.z) / Math.sqrt(tHorizSq);
        sEst = Math.max(0, sEst + ds);
      }
    }
    sample(sEst, _projSample);
    const dx = x - _projSample.x;
    const dz = z - _projSample.z;
    const lHoriz = Math.hypot(_projSample.left.x, _projSample.left.z) || 1;
    const lateralErr = (dx * _projSample.left.x + dz * _projSample.left.z) / lHoriz;
    return {
      s: sEst,
      lateralErr,
      sample: _projSample,
    };
  };

  const waterLevelWorld = (x: number, z: number, hintS = 0): number | null => {
    const proj = projectPoint(x, z, hintS);
    return waterLevelAt(proj.s, proj.lateralErr);
  };

  const epochRange = (sStart: number, sEnd: number): [number, number] => [
    Math.max(0, Math.floor(sStart / EVO_EPOCH_LENGTH_M)),
    Math.max(0, Math.floor(sEnd / EVO_EPOCH_LENGTH_M)),
  ];

  const gapsInRange = (sStart: number, sEnd: number): CourseGapSpec[] => {
    const [e0, e1] = epochRange(sStart, sEnd);
    const out: CourseGapSpec[] = [];
    for (let e = e0; e <= e1; e++) {
      for (const g of getEpoch(e).gaps) {
        if (g.landingS >= sStart && g.rampStartS <= sEnd) out.push(g);
      }
    }
    return out;
  };

  const waterBasinsInRange = (sStart: number, sEnd: number): CourseWaterBasin[] => {
    const [e0, e1] = epochRange(sStart, sEnd);
    const out: CourseWaterBasin[] = [];
    for (let e = e0; e <= e1; e++) {
      for (const wb of getEpoch(e).waterBasins) {
        if (wb.endS >= sStart && wb.startS <= sEnd) out.push(wb);
      }
    }
    return out;
  };

  const drawbridgesInRange = (sStart: number, sEnd: number): DrawbridgeSpec[] => {
    const [e0, e1] = epochRange(sStart, sEnd);
    const out: DrawbridgeSpec[] = [];
    for (let e = e0; e <= e1; e++) {
      for (const db of getEpochObjects(e).drawbridges) {
        if (db.landingS >= sStart && db.lipS <= sEnd) out.push(db);
      }
    }
    return out;
  };

  const bollardsInRange = (sStart: number, sEnd: number): CourseBollard[] => {
    const [e0, e1] = epochRange(sStart, sEnd);
    const out: CourseBollard[] = [];
    for (let e = e0; e <= e1; e++) {
      for (const b of getEpochObjects(e).bollards) {
        if (b.s >= sStart && b.s <= sEnd) out.push(b);
      }
    }
    return out;
  };

  const cityCollidersInRange = (sStart: number, sEnd: number): CityBuildingCollider[] => {
    if (biome !== 'city_drawbridge') return [];
    const sA = createSampleStruct();
    const sB = createSampleStruct();
    sample(sStart, sA);
    sample(sEnd, sB);
    const zMin = Math.min(sA.z, sB.z) - 12;
    const zMax = Math.max(sA.z, sB.z) + 12;
    const [e0, e1] = epochRange(sStart, sEnd);
    const out: CityBuildingCollider[] = [];
    for (let e = e0; e <= e1; e++) {
      for (const cb of getEpochObjects(e).cityColliders) {
        if (cb.center[2] >= zMin && cb.center[2] <= zMax) out.push(cb);
      }
    }
    return out;
  };

  // Expose internal helper for chunk piece instancing
  const courseObj: CourseData & { _cityPiecesInRange?: (sStart: number, sEnd: number) => PlacedPiece[] } = {
    courseSeed: seed,
    biome,
    bracketHalfWidthM,
    lengthM,
    totalMeshLengthM,
    roadWidthM,
    gaps: ep0.gaps,
    waterBasins: ep0.waterBasins,
    drawbridges: ep0Obj.drawbridges,
    bollards: ep0Obj.bollards,
    cityColliders: ep0Obj.cityColliders,
    sample,
    surfaceHeightOffset,
    terrainWorldHeight,
    waterLevelAt,
    waterLevelWorld,
    gapsInRange,
    waterBasinsInRange,
    drawbridgesInRange,
    bollardsInRange,
    cityCollidersInRange,
    isGapAt,
    projectPoint,
    _cityPiecesInRange: (sStart: number, sEnd: number): PlacedPiece[] => {
      if (biome !== 'city_drawbridge') return [];
      const sA = createSampleStruct();
      const sB = createSampleStruct();
      sample(sStart, sA);
      sample(sEnd, sB);
      const zMin = Math.min(sA.z, sB.z) - 8;
      const zMax = Math.max(sA.z, sB.z) + 8;
      const [e0, e1] = epochRange(sStart, sEnd);
      const out: PlacedPiece[] = [];
      for (let e = e0; e <= e1; e++) {
        for (const p of getEpochObjects(e).cityPieces) {
          const pz = poseToFloat(p.pose).position[2];
          if (pz >= zMin && pz < zMax) out.push(p);
        }
      }
      return out;
    },
  };

  return courseObj;
}

export interface RoundGridAssignment {
  row: number;
  rows: number;
  side: 'L' | 'R';
  lateralOffsetM: number;
  spawnS: number;
  badge: string;
}

function gcd(a: number, b: number): number {
  let x = Math.abs(a);
  let y = Math.abs(b);
  while (y !== 0) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x;
}

export function resolveRoundGridSlot(
  slot: number,
  popSize: number,
  round: number,
): RoundGridAssignment {
  const n = Math.max(1, popSize);
  const rows = Math.max(1, Math.ceil(n / 2));
  const r = ((Math.floor(round) % rows) + rows) % rows;
  let stepB = rows <= 2 ? 1 : 2;
  while (rows > 2 && gcd(stepB, rows) !== 1) {
    stepB += 1;
  }

  const inGroupA = slot < rows;
  const localIdx = inGroupA ? slot : slot - rows;
  const row = inGroupA ? (localIdx + r) % rows : (localIdx + stepB * r) % rows;
  const evenRound = (Math.floor(round) & 1) === 0;
  const side: 'L' | 'R' = inGroupA ? (evenRound ? 'L' : 'R') : evenRound ? 'R' : 'L';
  const lateralOffsetM = side === 'L' ? 2.35 : -2.35;
  const spawnS = 4.0 + (rows - 1 - row) * 7.2;

  return {
    row,
    rows,
    side,
    lateralOffsetM,
    spawnS,
    badge: `P${row + 1}·${side}`,
  };
}

export interface CourseSpawnPose {
  position: [number, number, number];
  rotation: [number, number, number];
  quaternion: [number, number, number, number];
  yaw: number;
  spawnS: number;
}

const _basis = new THREE.Matrix4();
const _euler = new THREE.Euler();
const _quat = new THREE.Quaternion();

export function resolveCourseSpawnPose(
  course: CourseData,
  wheels: readonly { position: readonly [number, number, number]; radius: number }[],
  spawnS = 6.0,
  lateralOffsetM = 0,
): CourseSpawnPose {
  const s = course.sample(spawnS);
  const contactY =
    wheels.length === 0 ? 0 : Math.min(...wheels.map((w) => w.position[1] - w.radius));
  const hOff = course.surfaceHeightOffset(spawnS, lateralOffsetM);
  const clearance = -contactY + 0.03 + hOff;

  _basis.makeBasis(s.left, s.normal, s.tangent);
  _quat.setFromRotationMatrix(_basis).normalize();
  _euler.setFromQuaternion(_quat, 'XYZ');

  return {
    position: [
      s.x + s.left.x * lateralOffsetM + s.normal.x * clearance,
      s.y + s.left.y * lateralOffsetM + s.normal.y * clearance,
      s.z + s.left.z * lateralOffsetM + s.normal.z * clearance,
    ],
    rotation: [_euler.x, _euler.y, _euler.z],
    quaternion: [_quat.x, _quat.y, _quat.z, _quat.w],
    yaw: Math.atan2(s.tangent.x, s.tangent.z),
    spawnS,
  };
}

export function resolveGridSlotSpawnPose(
  course: CourseData,
  wheels: readonly { position: readonly [number, number, number]; radius: number }[],
  slotIndex: number,
  roundIndex: number,
  popSize: number,
  _totalRounds = 5,
): CourseSpawnPose {
  void _totalRounds;
  const grid = resolveRoundGridSlot(slotIndex, popSize, roundIndex);
  return resolveCourseSpawnPose(course, wheels, grid.spawnS, grid.lateralOffsetM);
}

function hslToRgbTuple(h: number, s: number, l: number): [number, number, number] {
  const hue = ((h % 1) + 1) % 1;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => {
    const k = (n + hue * 12) % 12;
    return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return [f(0), f(8), f(4)];
}

function roadVertexColor(biome: CourseBiomeId, s: number, fracAcross: number): [number, number, number] {
  if (biome === 'rainbow') {
    const hue = s * 0.011 + (fracAcross - 0.5) * 0.42;
    const edgeGlow = Math.abs(fracAcross * 2 - 1) > 0.88 ? 0.14 : 0;
    return hslToRgbTuple(hue, 0.84, Math.min(0.72, 0.46 + edgeGlow));
  }
  if (biome === 'city_drawbridge') {
    return [0.16, 0.18, 0.22];
  }
  const sigma = ((s % EVO_EPOCH_LENGTH_M) + EVO_EPOCH_LENGTH_M) % EVO_EPOCH_LENGTH_M;
  if (sigma < 560) return [0.18, 0.20, 0.22];
  return [0.24, 0.22, 0.19];
}

function buildRibbonSpanGeometry(
  course: CourseData,
  sStart: number,
  sEnd: number,
  stepS: number,
  halfW: number,
  cols: number,
): THREE.BufferGeometry {
  const rows = Math.max(2, Math.ceil((sEnd - sStart) / stepS) + 1);
  const colCount = cols + 1;
  const positions = new Float32Array(rows * colCount * 3);
  const colors = new Float32Array(rows * colCount * 3);
  const indices: number[] = [];

  const smp = createSampleStruct();
  for (let r = 0; r < rows; r++) {
    const s = Math.min(sEnd, sStart + (r / (rows - 1)) * (sEnd - sStart));
    course.sample(s, smp);
    for (let c = 0; c < colCount; c++) {
      const frac = c / cols;
      const u = (frac * 2 - 1) * halfW;
      const edgeLip =
        course.biome === 'rainbow'
          ? Math.abs(frac * 2 - 1) > 0.92
            ? 0.08
            : 0
          : 0;
      const hOff = course.surfaceHeightOffset(s, u) + edgeLip;
      const idx = (r * colCount + c) * 3;
      positions[idx] = smp.x + smp.left.x * u + smp.normal.x * hOff;
      positions[idx + 1] = smp.y + smp.left.y * u + smp.normal.y * hOff;
      positions[idx + 2] = smp.z + smp.left.z * u + smp.normal.z * hOff;
      const [cr, cg, cb] = roadVertexColor(course.biome, s, frac);
      const shoulder = edgeLip > 0 ? 1.25 : 1.0;
      colors[idx] = Math.min(1, cr * shoulder);
      colors[idx + 1] = Math.min(1, cg * shoulder);
      colors[idx + 2] = Math.min(1, cb * shoulder);
    }
  }

  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols; c++) {
      const v00 = r * colCount + c;
      const v01 = r * colCount + c + 1;
      const v10 = (r + 1) * colCount + c;
      const v11 = (r + 1) * colCount + c + 1;
      indices.push(v00, v10, v01);
      indices.push(v01, v10, v11);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function buildTerrainSkirtGeometry(
  course: CourseData,
  sStart: number,
  sEnd: number,
  sideSign: 1 | -1,
): THREE.BufferGeometry | null {
  if (!course.terrainWorldHeight) return null;
  const stepS = 3.0;
  const rows = Math.max(2, Math.ceil((sEnd - sStart) / stepS) + 1);
  const uStops = [7.0, 10.5, 14.5, 18.5, 25.0, 34.0];
  const colCount = uStops.length;
  const positions = new Float32Array(rows * colCount * 3);
  const colors = new Float32Array(rows * colCount * 3);
  const indices: number[] = [];

  const smp = createSampleStruct();
  for (let r = 0; r < rows; r++) {
    const s = Math.min(sEnd, sStart + (r / (rows - 1)) * (sEnd - sStart));
    course.sample(s, smp);
    for (let c = 0; c < colCount; c++) {
      const u = sideSign * uStops[c]!;
      const wx = smp.x + smp.left.x * u;
      const wz = smp.z + smp.left.z * u;
      const wy =
        c === 0
          ? smp.y + smp.left.y * u + smp.normal.y * course.surfaceHeightOffset(s, u)
          : course.terrainWorldHeight(wx, wz, s, u);
      const idx = (r * colCount + c) * 3;
      positions[idx] = wx;
      positions[idx + 1] = wy;
      positions[idx + 2] = wz;

      const outsideBracket = course.bracketHalfWidthM !== null && Math.abs(u) > course.bracketHalfWidthM;
      if (course.biome === 'city_drawbridge') {
        colors[idx] = outsideBracket ? 0.16 : 0.24;
        colors[idx + 1] = outsideBracket ? 0.17 : 0.26;
        colors[idx + 2] = outsideBracket ? 0.20 : 0.29;
      } else {
        colors[idx] = outsideBracket ? 0.26 : 0.19;
        colors[idx + 1] = outsideBracket ? 0.23 : 0.27;
        colors[idx + 2] = outsideBracket ? 0.20 : 0.17;
      }
    }
  }

  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < colCount - 1; c++) {
      const v00 = r * colCount + c;
      const v01 = r * colCount + c + 1;
      const v10 = (r + 1) * colCount + c;
      const v11 = (r + 1) * colCount + c + 1;
      if (sideSign > 0) {
        indices.push(v00, v10, v01);
        indices.push(v01, v10, v11);
      } else {
        indices.push(v00, v01, v10);
        indices.push(v01, v11, v10);
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function toMergeablePart(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  const nonIdx = geo.index ? geo.toNonIndexed() : geo;
  if (!nonIdx.getAttribute('normal')) nonIdx.computeVertexNormals();
  if (nonIdx.getAttribute('uv')) nonIdx.deleteAttribute('uv');
  if (nonIdx !== geo) geo.dispose();
  return nonIdx;
}

function mergeParts(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const prepared = parts.map(toMergeablePart);
  const merged = mergeGeometries(prepared, false);
  for (const p of prepared) p.dispose();
  merged.computeBoundingSphere();
  return merged;
}

function buildEquilateralPrism(height: number, yBottom: number): THREE.BufferGeometry {
  const corners = triangleCorners();
  const shape = new THREE.Shape();
  shape.moveTo(corners[0][0], corners[0][2]);
  shape.lineTo(corners[1][0], corners[1][2]);
  shape.lineTo(corners[2][0], corners[2][2]);
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, { depth: height, bevelEnabled: false });
  geo.rotateX(Math.PI * 0.5);
  geo.translate(0, yBottom + height, 0);
  geo.computeVertexNormals();
  return toMergeablePart(geo);
}

export function createC12PieceGeometry(kind: PieceKind): THREE.BufferGeometry {
  switch (kind) {
    case 'FoundationSquare': {
      const base = new THREE.BoxGeometry(SIDE_METRES - 0.02, 0.82, SIDE_METRES - 0.02);
      base.translate(0, -0.24, 0);
      const cap = new THREE.BoxGeometry(SIDE_METRES + 0.04, 0.09, SIDE_METRES + 0.04);
      cap.translate(0, 0.21, 0);
      return mergeParts([base, cap]);
    }
    case 'FoundationTriangle':
      return buildEquilateralPrism(0.86, -0.64);
    case 'Street': {
      const slab = new THREE.BoxGeometry(SIDE_METRES - 0.02, 0.28, SIDE_METRES - 0.02);
      slab.translate(0, -0.04, 0);
      return toMergeablePart(slab);
    }
    case 'Wall': {
      const panel = new THREE.BoxGeometry(SIDE_METRES, STOREY_METRES - 0.14, 0.22);
      panel.translate(0, (STOREY_METRES - 0.14) * 0.5 + 0.07, 0);
      const cornice = new THREE.BoxGeometry(SIDE_METRES + 0.06, 0.14, 0.30);
      cornice.translate(0, STOREY_METRES - 0.07, 0);
      return mergeParts([panel, cornice]);
    }
    case 'Doorway': {
      const w = SIDE_METRES * 0.5;
      const dw = 0.5;
      const dh = 2.2;
      const sh = STOREY_METRES;
      const shape = new THREE.Shape();
      shape.moveTo(-w, 0);
      shape.lineTo(-dw, 0);
      shape.lineTo(-dw, dh);
      shape.lineTo(dw, dh);
      shape.lineTo(dw, 0);
      shape.lineTo(w, 0);
      shape.lineTo(w, sh);
      shape.lineTo(-w, sh);
      shape.closePath();
      const wall = new THREE.ExtrudeGeometry(shape, { depth: 0.22, bevelEnabled: false });
      wall.translate(0, 0, -0.11);
      const canopy = new THREE.BoxGeometry(1.52, 0.11, 0.58);
      canopy.translate(0, dh + 0.14, 0.20);
      return mergeParts([wall, canopy]);
    }
    case 'DoorLeaf': {
      const leaf = new THREE.BoxGeometry(0.96, 2.16, 0.07);
      leaf.translate(0, 1.1, 0.03);
      return toMergeablePart(leaf);
    }
    case 'Floor': {
      const g = new THREE.BoxGeometry(SIDE_METRES, 0.2, SIDE_METRES);
      return toMergeablePart(g);
    }
    case 'FloorTriangle':
      return buildEquilateralPrism(0.2, -0.1);
    case 'Roof': {
      const deck = new THREE.BoxGeometry(SIDE_METRES + 0.16, 0.18, SIDE_METRES + 0.16);
      deck.translate(0, 0.09, 0);
      const pSpan = SIDE_METRES + 0.14;
      const pOff = pSpan * 0.5 - 0.09;
      const pN = new THREE.BoxGeometry(pSpan, 0.22, 0.18);
      pN.translate(0, 0.28, pOff);
      const pS = new THREE.BoxGeometry(pSpan, 0.22, 0.18);
      pS.translate(0, 0.28, -pOff);
      return mergeParts([deck, pN, pS]);
    }
    case 'RoofTriangle':
      return buildEquilateralPrism(0.28, 0);
    case 'Stairs': {
      const steps: THREE.BufferGeometry[] = [];
      const nSteps = 8;
      const treadD = SIDE_METRES / nSteps;
      const riseH = STOREY_METRES / nSteps;
      for (let i = 0; i < nSteps; i++) {
        const tread = new THREE.BoxGeometry(SIDE_METRES * 0.82, riseH * 1.05, treadD * 1.08);
        tread.translate(0, (i + 0.5) * riseH, -SIDE_METRES * 0.5 + (i + 0.5) * treadD);
        steps.push(tread);
      }
      return mergeParts(steps);
    }
  }
}

export interface RoadSpanColliderData {
  positions: Float32Array;
  indices: Uint32Array;
}

export interface CourseThreeGroups {
  road: THREE.Group;
  terrain: THREE.Group;
  roadSpans: RoadSpanColliderData[];
  bollards: THREE.Group;
  collidable: THREE.Group;
  decor: THREE.Group;
  dispose: () => void;
}

/**
 * Builds Three.js visual + collider span groups for ANY bounded range `[sStart, sEnd]` along `[0, +inf)`.
 * Used both by modulo-K O(1) chunk streaming (`sEnd - sStart = 150m`) and full-window inspection.
 */
export function buildCourseRangeThreeGroups(
  course: CourseData,
  sStart: number,
  sEnd: number,
): CourseThreeGroups {
  const collidable = new THREE.Group();
  collidable.name = `evo-course-collidable-${sStart}`;
  const road = new THREE.Group();
  road.name = `evo-course-road-${sStart}`;
  const terrain = new THREE.Group();
  terrain.name = `evo-course-terrain-${sStart}`;
  const roadSpans: RoadSpanColliderData[] = [];
  const bollards = new THREE.Group();
  bollards.name = `evo-course-bollards-${sStart}`;
  collidable.add(road, terrain, bollards);
  const decor = new THREE.Group();
  decor.name = `evo-course-decor-${sStart}`;

  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];

  const roadMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: course.biome === 'rainbow' ? 0.34 : 0.86,
    metalness: course.biome === 'rainbow' ? 0.28 : 0.08,
    emissive: course.biome === 'rainbow' ? new THREE.Color('#0c1926') : new THREE.Color('#000000'),
    emissiveIntensity: course.biome === 'rainbow' ? 0.18 : 0,
    side: THREE.DoubleSide,
  });
  materials.push(roadMat);

  const localGaps = course
    .gapsInRange(sStart, sEnd)
    .filter((g) => g.landingS > sStart && g.lipS < sEnd)
    .sort((a, b) => a.lipS - b.lipS);

  const spans: [number, number][] = [];
  let cursor = sStart;
  for (const g of localGaps) {
    const clipLip = Math.max(sStart, Math.min(sEnd, g.lipS));
    const clipLand = Math.max(sStart, Math.min(sEnd, g.landingS));
    if (clipLip > cursor + 0.5) spans.push([cursor, clipLip]);
    cursor = Math.max(cursor, clipLand);
  }
  if (sEnd > cursor + 0.5) {
    spans.push([cursor, sEnd]);
  }

  const halfW = course.roadWidthM * 0.5;
  const terrMat = course.terrainWorldHeight
    ? new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.94,
        metalness: 0.04,
        flatShading: course.biome === 'mountain_valley',
        side: THREE.DoubleSide,
      })
    : null;
  if (terrMat) materials.push(terrMat);

  spans.forEach(([s0, s1], idx) => {
    const geo = buildRibbonSpanGeometry(course, s0, s1, 1.5, halfW, 8);
    geometries.push(geo);
    const posArr = geo.getAttribute('position').array as Float32Array;
    const rawIdx = geo.getIndex()!.array;
    const idxArr = rawIdx instanceof Uint32Array ? rawIdx : Uint32Array.from(rawIdx);
    roadSpans.push({ positions: posArr, indices: idxArr });
    const mesh = new THREE.Mesh(geo, roadMat);
    mesh.name = `evo-road-span-${sStart}-${idx}`;
    mesh.receiveShadow = true;
    road.add(mesh);

    if (terrMat) {
      for (const sideSign of [1, -1] as const) {
        const skirtGeo = buildTerrainSkirtGeometry(course, s0, s1, sideSign);
        if (skirtGeo) {
          geometries.push(skirtGeo);
          const skirtMesh = new THREE.Mesh(skirtGeo, terrMat);
          skirtMesh.name = `evo-terrain-skirt-${sStart}-${idx}-${sideSign > 0 ? 'l' : 'r'}`;
          skirtMesh.receiveShadow = true;
          terrain.add(skirtMesh);
        }
      }
    }
  });

  const smp = createSampleStruct();
  const dashBasis = new THREE.Matrix4();
  const dashQuat = new THREE.Quaternion();

  // Translucent amphibious water ford surfaces + side splash curbs
  const localBasins = course.waterBasinsInRange(sStart, sEnd);
  if (localBasins.length > 0) {
    const fordWaterMat = new THREE.MeshStandardMaterial({
      color: '#0284c7',
      emissive: '#0369a1',
      emissiveIntensity: 0.22,
      roughness: 0.14,
      metalness: 0.45,
      transparent: true,
      opacity: 0.78,
      side: THREE.DoubleSide,
    });
    materials.push(fordWaterMat);
    for (const wb of localBasins) {
      const midS = (wb.startS + wb.endS) * 0.5;
      if (midS < sStart || midS >= sEnd) continue;
      const waterY = course.waterLevelAt(midS, 0);
      if (waterY === null) continue;
      course.sample(midS, smp);
      const lenM = wb.endS - wb.startS - 2;
      const wGeo = new THREE.PlaneGeometry(wb.halfWidthM * 2, lenM, 4, 8);
      wGeo.rotateX(-Math.PI * 0.5);
      geometries.push(wGeo);
      const wMesh = new THREE.Mesh(wGeo, fordWaterMat);
      wMesh.position.set(smp.x, waterY, smp.z);
      wMesh.rotation.y = Math.atan2(smp.tangent.x, smp.tangent.z);
      decor.add(wMesh);
    }
  }

  // C12 Procedural City InstancedMeshes (`@khr3/c12`) along city_drawbridge boulevard
  const internalPiecesFn = (course as CourseData & { _cityPiecesInRange?: (a: number, b: number) => PlacedPiece[] })
    ._cityPiecesInRange;
  if (course.biome === 'city_drawbridge' && internalPiecesFn) {
    const keptPieces = internalPiecesFn(sStart, sEnd);
    if (keptPieces.length > 0) {
      const batches = instanceBatches(keptPieces);
      const wallMat = new THREE.MeshStandardMaterial({ color: '#cbd5e1', roughness: 0.78, metalness: 0.12 });
      const roofMat = new THREE.MeshStandardMaterial({ color: '#334155', roughness: 0.65, metalness: 0.22 });
      const baseMat = new THREE.MeshStandardMaterial({ color: '#475569', roughness: 0.88, metalness: 0.08 });
      const doorMat = new THREE.MeshStandardMaterial({ color: '#d97706', roughness: 0.5, metalness: 0.2 });
      materials.push(wallMat, roofMat, baseMat, doorMat);

      for (const batch of batches) {
        if (batch.count === 0) continue;
        const pieceGeo = createC12PieceGeometry(batch.kind);
        geometries.push(pieceGeo);
        const pMat =
          batch.kind === 'Roof' || batch.kind === 'RoofTriangle'
            ? roofMat
            : batch.kind === 'DoorLeaf'
              ? doorMat
              : batch.kind === 'Wall' || batch.kind === 'Doorway'
                ? wallMat
                : baseMat;
        const inst = new THREE.InstancedMesh(pieceGeo, pMat, batch.count);
        inst.name = `evo-c12-${sStart}-${batch.kind}`;
        inst.instanceMatrix.array.set(batch.matrices);
        inst.instanceMatrix.needsUpdate = true;
        inst.castShadow = true;
        inst.receiveShadow = true;
        decor.add(inst);
      }
    }

    const localDrawbridges = course
      .drawbridgesInRange(sStart, sEnd)
      .filter((db) => db.lipS >= sStart && db.lipS < sEnd);
    if (localDrawbridges.length > 0) {
      const waterMat = new THREE.MeshStandardMaterial({
        color: '#0369a1',
        roughness: 0.18,
        metalness: 0.55,
      });
      const towerMat = new THREE.MeshStandardMaterial({ color: '#64748b', roughness: 0.6, metalness: 0.25 });
      const waterGeo = new THREE.PlaneGeometry(84, 20);
      waterGeo.rotateX(-Math.PI * 0.5);
      const towerGeo = new THREE.BoxGeometry(1.4, 7.5, 1.8);
      geometries.push(waterGeo, towerGeo);
      materials.push(waterMat, towerMat);
      for (const db of localDrawbridges) {
        const midX = (db.southHingePos[0] + db.northHingePos[0]) * 0.5;
        const midY = Math.min(db.southHingePos[1], db.northHingePos[1]) - 3.2;
        const midZ = (db.southHingePos[2] + db.northHingePos[2]) * 0.5;
        const wMesh = new THREE.Mesh(waterGeo, waterMat);
        wMesh.position.set(midX, midY, midZ);
        decor.add(wMesh);
        for (const sideS of [-1, 1] as const) {
          for (const endPos of [db.southHingePos, db.northHingePos]) {
            const tMesh = new THREE.Mesh(towerGeo, towerMat);
            tMesh.position.set(endPos[0] + sideS * (halfW + 0.9), endPos[1] + 2.2, endPos[2]);
            tMesh.castShadow = true;
            decor.add(tMesh);
          }
        }
      }
    }
  }

  // Bollards in range
  const localBollards = course.bollardsInRange(sStart, sEnd);
  if (localBollards.length > 0) {
    const bolGeo = new THREE.CylinderGeometry(0.42, 0.44, 1.65, 10);
    const bolMat = new THREE.MeshStandardMaterial({
      color: '#f59e0b',
      roughness: 0.45,
      metalness: 0.25,
    });
    geometries.push(bolGeo);
    materials.push(bolMat);
    localBollards.forEach((b, idx) => {
      const m = new THREE.Mesh(bolGeo, bolMat);
      m.name = `evo-bollard-${sStart}-${idx}`;
      m.position.set(b.center[0], b.center[1], b.center[2]);
      m.quaternion.set(b.quaternion[0], b.quaternion[1], b.quaternion[2], b.quaternion[3]);
      m.castShadow = true;
      m.receiveShadow = true;
      bollards.add(m);
    });
  }

  // Starting grid boxes on chunk containing s = 0..45m
  if (sStart <= 42 && sEnd >= 4) {
    const gridMarkMat = new THREE.MeshBasicMaterial({ color: '#e4e4e7' });
    materials.push(gridMarkMat);
    const gridFrontBarGeo = new THREE.BoxGeometry(2.5, 0.02, 0.14);
    const gridSideBarGeo = new THREE.BoxGeometry(0.12, 0.02, 1.3);
    geometries.push(gridFrontBarGeo, gridSideBarGeo);
    for (let r = 0; r < 5; r++) {
      const boxFrontS = 4.0 + r * 7.2 + 2.4;
      if (boxFrontS < sStart || boxFrontS > sEnd) continue;
      course.sample(boxFrontS, smp);
      for (const laneU of [2.35, -2.35]) {
        const boxGroup = new THREE.Group();
        const hOff = course.surfaceHeightOffset(boxFrontS, laneU) + 0.032;
        boxGroup.position.set(
          smp.x + smp.left.x * laneU + smp.normal.x * hOff,
          smp.y + smp.left.y * laneU + smp.normal.y * hOff,
          smp.z + smp.left.z * laneU + smp.normal.z * hOff,
        );
        dashBasis.makeBasis(smp.left, smp.normal, smp.tangent);
        boxGroup.quaternion.setFromRotationMatrix(dashBasis);
        const frontBar = new THREE.Mesh(gridFrontBarGeo, gridMarkMat);
        const sideL = new THREE.Mesh(gridSideBarGeo, gridMarkMat);
        sideL.position.set(1.19, 0, -0.58);
        const sideR = new THREE.Mesh(gridSideBarGeo, gridMarkMat);
        sideR.position.set(-1.19, 0, -0.58);
        boxGroup.add(frontBar, sideL, sideR);
        decor.add(boxGroup);
      }
    }
  }

  // Corridor Engine-Kill Bracket markers
  if (course.bracketHalfWidthM !== null && course.terrainWorldHeight) {
    const brkU = course.bracketHalfWidthM;
    const brkPostGeo = new THREE.BoxGeometry(0.16, 1.3, 0.16);
    const brkCapGeo = new THREE.BoxGeometry(0.24, 0.22, 0.9);
    const brkPostMat = new THREE.MeshBasicMaterial({ color: '#fb7185' });
    geometries.push(brkPostGeo, brkCapGeo);
    materials.push(brkPostMat);
    const firstBrk = Math.max(20, Math.ceil(sStart / 20) * 20);
    for (let s = firstBrk; s < sEnd; s += 20) {
      if (course.isGapAt(s)) continue;
      course.sample(s, smp);
      for (const sideSign of [1, -1] as const) {
        const u = sideSign * brkU;
        const wx = smp.x + smp.left.x * u;
        const wz = smp.z + smp.left.z * u;
        const wy = course.terrainWorldHeight(wx, wz, s, u);
        const post = new THREE.Mesh(brkPostGeo, brkPostMat);
        post.position.set(wx, wy + 0.65, wz);
        const cap = new THREE.Mesh(brkCapGeo, brkPostMat);
        cap.position.set(wx, wy + 1.25, wz);
        dashBasis.makeBasis(smp.left, smp.normal, smp.tangent);
        cap.quaternion.setFromRotationMatrix(dashBasis);
        decor.add(post, cap);
      }
    }
  }

  // Centerline dashes
  const stripeMat = new THREE.MeshBasicMaterial({
    color: course.biome === 'rainbow' ? '#fefce8' : '#eab308',
  });
  materials.push(stripeMat);
  const dashGeo = new THREE.BoxGeometry(0.18, 0.02, 2.2);
  geometries.push(dashGeo);
  const firstDash = Math.max(4, Math.ceil((sStart - 4) / 8) * 8 + 4);
  for (let s = firstDash; s < sEnd; s += 8) {
    if (course.isGapAt(s)) continue;
    course.sample(s, smp);
    const hOff = course.surfaceHeightOffset(s, 0) + 0.035;
    const m = new THREE.Mesh(dashGeo, stripeMat);
    m.position.set(
      smp.x + smp.normal.x * hOff,
      smp.y + smp.normal.y * hOff,
      smp.z + smp.normal.z * hOff,
    );
    dashBasis.makeBasis(smp.left, smp.normal, smp.tangent);
    dashQuat.setFromRotationMatrix(dashBasis);
    m.quaternion.copy(dashQuat);
    decor.add(m);
  }

  // Periodic milestone arches across [0, +inf) (150, 400, 750, 1200 + every epoch!)
  const gateColors = ['#38bdf8', '#f59e0b', '#fb7185', '#34d399'];
  const localGateStops = [150, 400, 750, 1200];
  const [epLo, epHi] = [
    Math.max(0, Math.floor(sStart / EVO_EPOCH_LENGTH_M)),
    Math.max(0, Math.floor(sEnd / EVO_EPOCH_LENGTH_M)),
  ];
  const pillarGeo = new THREE.BoxGeometry(0.32, 4.8, 0.32);
  const headerGeo = new THREE.BoxGeometry(course.roadWidthM + 1.2, 0.42, 0.42);
  geometries.push(pillarGeo, headerGeo);

  for (let ep = epLo; ep <= epHi; ep++) {
    localGateStops.forEach((stop, idx) => {
      const gm = ep * EVO_EPOCH_LENGTH_M + stop;
      if (gm < sStart || gm >= sEnd) return;
      const gMat = new THREE.MeshStandardMaterial({
        color: gateColors[idx]!,
        emissive: gateColors[idx]!,
        emissiveIntensity: 0.25,
        roughness: 0.4,
      });
      materials.push(gMat);
      course.sample(gm, smp);
      const gateGroup = new THREE.Group();
      gateGroup.name = `evo-zone-gate-${gm}`;
      gateGroup.position.set(smp.x, smp.y, smp.z);
      dashBasis.makeBasis(smp.left, smp.normal, smp.tangent);
      gateGroup.quaternion.setFromRotationMatrix(dashBasis);

      const pL = new THREE.Mesh(pillarGeo, gMat);
      pL.position.set(halfW + 0.4, 2.4, 0);
      const pR = new THREE.Mesh(pillarGeo, gMat);
      pR.position.set(-(halfW + 0.4), 2.4, 0);
      const topBar = new THREE.Mesh(headerGeo, gMat);
      topBar.position.set(0, 4.9, 0);
      gateGroup.add(pL, pR, topBar);
      decor.add(gateGroup);
    });
  }

  const lipGeo = new THREE.BoxGeometry(course.roadWidthM * 0.9, 0.04, 0.65);
  const lipMat = new THREE.MeshBasicMaterial({ color: '#f97316' });
  geometries.push(lipGeo);
  materials.push(lipMat);
  for (const g of localGaps) {
    if (g.lipS < sStart || g.lipS >= sEnd) continue;
    course.sample(g.lipS - 0.5, smp);
    const m = new THREE.Mesh(lipGeo, lipMat);
    m.position.set(smp.x + smp.normal.x * 0.04, smp.y + smp.normal.y * 0.04, smp.z + smp.normal.z * 0.04);
    dashBasis.makeBasis(smp.left, smp.normal, smp.tangent);
    m.quaternion.setFromRotationMatrix(dashBasis);
    decor.add(m);
  }

  return {
    road,
    terrain,
    roadSpans,
    bollards,
    collidable,
    decor,
    dispose: () => {
      for (const g of geometries) g.dispose();
      for (const m of materials) m.dispose();
    },
  };
}

export function buildCourseThreeGroups(course: CourseData): CourseThreeGroups {
  return buildCourseRangeThreeGroups(course, 0, course.totalMeshLengthM);
}
