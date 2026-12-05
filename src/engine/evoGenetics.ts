import { ARCHETYPE_SPECS, type VehicleArchetypeId } from './vehicleSpecs';
import {
  GENE_PAINT_PALETTE, GENE_WORD,
  formatKolmogorovGene,
  unpackKolmogorovGene,
} from './vehicleBlueprint';

export interface FieldDesc {
  readonly shift: number;
  readonly bits: number;
  readonly scalar: boolean; // true = ordered numeric register, false = categorical/flag
}

export const GENE_FIELDS: readonly FieldDesc[] = [
  { shift: 0, bits: 1, scalar: false },  // archetype
  { shift: 1, bits: 2, scalar: false },  // drivetrain + dualExhaust
  { shift: 3, bits: 4, scalar: false },  // paintPalette (16)
  { shift: 7, bits: 2, scalar: false },  // wheelPreset (4)
  { shift: 9, bits: 3, scalar: true },   // lengthM
  { shift: 12, bits: 3, scalar: true },  // widthM
  { shift: 15, bits: 3, scalar: true },  // roofY
  { shift: 18, bits: 2, scalar: true },  // hoodFrac
  { shift: 20, bits: 2, scalar: true },  // cabFrac
  { shift: 22, bits: 3, scalar: true },  // backlightDeg
  { shift: 25, bits: 2, scalar: true },  // rideHeightM
  { shift: 27, bits: 3, scalar: true },  // tireRadius
  { shift: 30, bits: 1, scalar: false }, // fenderFlares
  { shift: 31, bits: 1, scalar: false }, // addThrusters
];

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function crossoverGenes(parentA: number, parentB: number, rng: () => number): number {
  let mask = 0;
  for (const f of GENE_FIELDS) {
    if (rng() < 0.5) mask |= (((1 << f.bits) - 1) << f.shift);
  }
  const variant = Math.floor(((mask & 1) ? parentA : parentB) / GENE_WORD);
  return variant * GENE_WORD + (((parentA & mask) | (parentB & ~mask)) >>> 0);
}

export function mutateGene(gene: number, rng: () => number, fieldMutRate = 0.08): number {
  let out = gene >>> 0;
  for (const f of GENE_FIELDS) {
    if (rng() >= fieldMutRate) continue;
    const maxVal = (1 << f.bits) - 1;
    const cur = (out >>> f.shift) & maxVal;
    let next: number;
    if (f.scalar && maxVal > 1 && rng() < 0.75) {
      const delta = rng() < 0.5 ? -1 : 1;
      next = Math.max(0, Math.min(maxVal, cur + delta));
      if (next === cur) next = cur === 0 ? 1 : maxVal - 1;
    } else {
      next = Math.floor(rng() * (maxVal + 1)) & maxVal;
      if (next === cur) next = (cur + 1) & maxVal;
    }
    out = ((out & ~(maxVal << f.shift)) | (next << f.shift)) >>> 0;
  }
  return Math.floor(gene / GENE_WORD) * GENE_WORD + out;
}

export interface BreedOptions {
  eliteCount: number;
  immigrantCount: number;
  tournamentK: number;
  mutationRate: number;
  injectedGenes?: readonly number[];
}

export function breedNextGeneration(
  genes: Float64Array,
  fitness: Float32Array,
  rng: () => number,
  opts: Partial<BreedOptions> = {},
): Float64Array {
  const eliteCount = Math.max(0, opts.eliteCount ?? 2);
  const immigrantCount = Math.max(0, opts.immigrantCount ?? 2);
  const tournamentK = Math.max(1, opts.tournamentK ?? 3);
  const mutationRate = Math.max(0, Math.min(1, opts.mutationRate ?? 0.08));
  const injectedGenes = opts.injectedGenes ?? [];

  const n = genes.length;
  const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => fitness[b]! - fitness[a]!);
  const next = new Float64Array(n);
  const seen = new Set<number>();

  let w = 0;
  // 1. Elitism (preserve top performers verbatim)
  for (let i = 0; i < eliteCount && w < n; i++) {
    const g = genes[order[i]!]!;
    next[w++] = g;
    seen.add(g);
  }

  // 2. Spliced player genes + random immigrants (capped strictly at immigrantCount so bred slots are never starved)
  const spliceQueue = injectedGenes;
  const totalImmigrantSlots = Math.min(immigrantCount, Math.max(0, n - w));
  let sIdx = 0;
  for (let i = 0; i < totalImmigrantSlots && w < n; i++) {
    const g =
      sIdx < spliceQueue.length
        ? spliceQueue[sIdx++]!
        : (Math.floor(rng() * 0x100000000) >>> 0);
    next[w++] = g;
    seen.add(g);
  }

  // 3. Tournament selection + field crossover + creep mutation
  const pickParent = (): number => {
    let best = Math.floor(rng() * n);
    for (let k = 1; k < tournamentK; k++) {
      const cand = Math.floor(rng() * n);
      if (fitness[cand]! > fitness[best]!) best = cand;
    }
    return genes[best]!;
  };

  while (w < n) {
    const pA = pickParent();
    const pB = pickParent();
    let child = rng() < 0.85 ? crossoverGenes(pA, pB, rng) : pA;
    child = mutateGene(child, rng, mutationRate);
    // Deduplicate clones when possible by nudging mutation once
    if (seen.has(child)) child = mutateGene(child, rng, 0.25);
    next[w++] = child;
    seen.add(child);
  }

  return next;
}

export function createInitialPopulation(
  courseSeed: number,
  popSize = 10,
  injectedGenes: readonly number[] = [],
): Float64Array {
  const rng = mulberry32((courseSeed ^ 0x4b485233) >>> 0);
  const genes = new Float64Array(popSize);
  let w = 0;
  for (const g of injectedGenes) {
    if (w >= popSize) break;
    genes[w++] = g;
  }
  while (w < popSize) {
    genes[w++] = Math.floor(rng() * 0x100000000) >>> 0;
  }
  return genes;
}

export function dailyCourseSeed(date = new Date()): { slug: string; label: string; courseSeed: number } {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  const slug = `daily-${y}-${m}-${d}`;
  // FNV-1a 32-bit hash
  let hash = 0x811c9dc5;
  for (let i = 0; i < slug.length; i++) {
    hash ^= slug.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return {
    slug,
    label: `Daily ${y}-${m}-${d}`,
    courseSeed: (hash & 0x0fffffff) >>> 0,
  };
}

export interface GeneTraitSummary {
  geneHex: string;
  archetype: VehicleArchetypeId;
  drivetrain: 'rwd' | 'fwd' | 'awd';
  dualExhaust: boolean;
  paintLabel: string;
  swatchHex: string;
  wheelPreset: string;
  lengthM: number;
  widthM: number;
  roofY: number;
  rideHeightM: number;
  tireRadius: number;
  fenderFlares: boolean;
  addThrusters: boolean;
  tags: string[];
}

export function describeGeneTraits(gene: number): GeneTraitSummary {
  const u = gene;
  const loadout = unpackKolmogorovGene(u);
  const paintIdx = (u >>> 3) & 0xf;
  const paintSlot = GENE_PAINT_PALETTE[paintIdx]!;
  const swatchHex = paintSlot.bodyColorHex ?? '#f4be37';
  const dtTag = loadout.drivetrain.toUpperCase();
  const tags = [
    ARCHETYPE_SPECS[loadout.archetype].shortLabel,
    dtTag,
    `${Math.round(loadout.wheelPuck.radius * 100)}cm ${loadout.wheelPuck.preset ?? 'steelie'}`,
    ...(loadout.addThrusters ? ['6DOF Boost'] : []),
    ...(loadout.fenderFlares ? ['Widebody'] : []),
  ];
  return {
    geneHex: formatKolmogorovGene(u),
    archetype: loadout.archetype,
    drivetrain: loadout.drivetrain,
    dualExhaust: loadout.dualExhaust,
    paintLabel: paintSlot.label,
    swatchHex,
    wheelPreset: loadout.wheelPuck.preset ?? 'steelie',
    lengthM: loadout.shape?.lengthM ?? 4.55,
    widthM: loadout.shape?.widthM ?? 1.78,
    roofY: loadout.shape?.roofY ?? 1.56,
    rideHeightM: loadout.rideHeightM,
    tireRadius: loadout.wheelPuck.radius,
    fenderFlares: loadout.fenderFlares,
    addThrusters: loadout.addThrusters,
    tags,
  };
}

export function packUint32LE(arr: Uint32Array): Uint8Array {
  const out = new Uint8Array(arr.length * 4);
  const view = new DataView(out.buffer);
  for (let i = 0; i < arr.length; i++) {
    view.setUint32(i * 4, arr[i]! >>> 0, true);
  }
  return out;
}

export function unpackUint32LE(bytes: Uint8Array): Uint32Array {
  const count = Math.floor(bytes.byteLength / 4);
  const out = new Uint32Array(count);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 0; i < count; i++) {
    out[i] = view.getUint32(i * 4, true) >>> 0;
  }
  return out;
}

export function packFloat32LE(arr: Float32Array): Uint8Array {
  const out = new Uint8Array(arr.length * 4);
  const view = new DataView(out.buffer);
  for (let i = 0; i < arr.length; i++) {
    view.setFloat32(i * 4, arr[i]!, true);
  }
  return out;
}

export function unpackFloat32LE(bytes: Uint8Array): Float32Array {
  const count = Math.floor(bytes.byteLength / 4);
  const out = new Float32Array(count);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 0; i < count; i++) {
    out[i] = view.getFloat32(i * 4, true);
  }
  return out;
}

export function toUint8Array(raw: unknown): Uint8Array {
  if (raw instanceof Uint8Array) return raw;
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  if (ArrayBuffer.isView(raw)) {
    return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  }
  if (Array.isArray(raw)) {
    return Uint8Array.from(raw as number[]);
  }
  throw new Error('Expected binary BLOB value');
}
