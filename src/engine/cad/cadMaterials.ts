import * as THREE from 'three';
import {
  HARLEQUIN_PALETTE,
  resolvePanelColor,
  type VehicleLoadout,
} from '../vehicleSpecs';

const BAYER_4X4: readonly number[] = [
  0, 8, 2, 10,
  12, 4, 14, 6,
  3, 11, 1, 9,
  15, 7, 13, 5,
];

function hash2D(x: number, y: number, seed: number): number {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(seed | 0, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function tileableValueNoise(u: number, v: number, period: number, seed: number): number {
  const gx = u * period;
  const gy = v * period;
  const x0 = Math.floor(gx);
  const y0 = Math.floor(gy);
  const fx = gx - x0;
  const fy = gy - y0;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const wrap = (n: number) => ((n % period) + period) % period;
  const x1 = wrap(x0 + 1);
  const y1 = wrap(y0 + 1);
  const wx0 = wrap(x0);
  const wy0 = wrap(y0);
  const n00 = hash2D(wx0, wy0, seed);
  const n10 = hash2D(x1, wy0, seed);
  const n01 = hash2D(wx0, y1, seed);
  const n11 = hash2D(x1, y1, seed);
  const nx0 = n00 + (n10 - n00) * sx;
  const nx1 = n01 + (n11 - n01) * sx;
  return nx0 + (nx1 - nx0) * sy;
}

/** Quantizes a normalized channel `[0, 1]` to 5-bit RGB555 (`0..31`) using 4x4 Bayer ordered dithering. */
export function quantizeRgb555Bayer(value01: number, px: number, py: number, spread = 0.85): number {
  const bx = ((px % 4) + 4) % 4;
  const by = ((py % 4) + 4) % 4;
  const threshold = (BAYER_4X4[by * 4 + bx]! + 0.5) / 16 - 0.5;
  const q5 = Math.max(0, Math.min(31, Math.round(value01 * 31 + threshold * spread)));
  return Math.round((q5 / 31) * 255);
}

export interface BayerGrimeTextureSet {
  readonly roughnessMap: THREE.DataTexture;
  readonly grimeMap: THREE.DataTexture;
}

let cachedBayerTextures: BayerGrimeTextureSet | null = null;

/**
 * Generates deterministic, tileable 64x64 RGB555 Bayer-dithered roughness and subtle micro-grime
 * textures with `THREE.NearestFilter` so every faceted triangle catches distinct light variation.
 */
export function getBayerGrimeTextures(): BayerGrimeTextureSet {
  if (cachedBayerTextures) return cachedBayerTextures;

  const size = 64;
  const roughData = new Uint8Array(size * size * 4);
  const grimeData = new Uint8Array(size * size * 4);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = y / size;
      const coarse = tileableValueNoise(u, v, 4, 17);
      const med = tileableValueNoise(u, v, 8, 53);
      const fine = tileableValueNoise(u, v, 16, 97);
      const grain = hash2D(x, y, 211);
      // Subtle directional grime/sheet-metal brushing
      const streak = tileableValueNoise(u, v * 0.5, 8, 307);

      const grimeSignal = coarse * 0.42 + med * 0.28 + fine * 0.18 + streak * 0.08 + grain * 0.04;
      // Roughness multiplier in [0.68, 1.00] quantized to RGB555 via 4x4 Bayer matrix
      const rough01 = 0.68 + grimeSignal * 0.32;
      const rByte = quantizeRgb555Bayer(rough01, x, y, 0.95);

      // Subtle neutral-warm RGB555 Bayer albedo micro-grime [0.87..1.00] so every tri reads clearly
      const baseAlbedo = 0.87 + grimeSignal * 0.13;
      const gR = quantizeRgb555Bayer(baseAlbedo, x, y, 0.9);
      const gG = quantizeRgb555Bayer(baseAlbedo * 0.996, x + 1, y, 0.9);
      const gB = quantizeRgb555Bayer(baseAlbedo * 0.99, x, y + 1, 0.9);

      const off = (y * size + x) * 4;
      roughData[off] = rByte;
      roughData[off + 1] = rByte;
      roughData[off + 2] = rByte;
      roughData[off + 3] = 255;

      grimeData[off] = gR;
      grimeData[off + 1] = gG;
      grimeData[off + 2] = gB;
      grimeData[off + 3] = 255;
    }
  }

  const configure = (data: Uint8Array, colorSpace: THREE.ColorSpace): THREE.DataTexture => {
    const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.NearestFilter;
    tex.generateMipmaps = false;
    tex.colorSpace = colorSpace;
    tex.userData = { sharedCadCache: true, rgb555Bayer: true };
    tex.needsUpdate = true;
    return tex;
  };

  cachedBayerTextures = {
    roughnessMap: configure(roughData, THREE.NoColorSpace),
    grimeMap: configure(grimeData, THREE.SRGBColorSpace),
  };
  return cachedBayerTextures;
}

export interface CadMaterialOptions {
  roughness?: number;
  metalness?: number;
  transparent?: boolean;
  opacity?: number;
  emissive?: number;
  clearcoat?: number;
  clearcoatRoughness?: number;
  /** Disable procedural Bayer roughness/grime textures (used for glass, mirrors, and emissive lenses). */
  noGrime?: boolean;
}

export function createCadMaterial(
  name: string,
  color: number,
  flatShading = true,
  opts?: CadMaterialOptions,
): THREE.MeshPhysicalMaterial {
  const useGrime = !opts?.noGrime && !opts?.transparent;
  const bayer = useGrime ? getBayerGrimeTextures() : null;
  const mat = new THREE.MeshPhysicalMaterial({
    name,
    color,
    roughness: opts?.roughness ?? 0.56,
    metalness: opts?.metalness ?? 0.14,
    transparent: opts?.transparent ?? false,
    opacity: opts?.opacity ?? 1,
    emissive: opts?.emissive ? new THREE.Color(opts.emissive) : new THREE.Color(0x000000),
    emissiveIntensity: opts?.emissive ? 0.65 : 0,
    clearcoat: opts?.clearcoat ?? 0,
    clearcoatRoughness: opts?.clearcoatRoughness ?? 0.25,
    flatShading,
    side: opts?.transparent ? THREE.DoubleSide : THREE.FrontSide,
    ...(bayer ? { roughnessMap: bayer.roughnessMap, map: bayer.grimeMap } : {}),
  });
  return mat;
}

export interface VehicleMaterialPalette {
  readonly flatShading: boolean;
  panel: (slot: keyof typeof HARLEQUIN_PALETTE) => THREE.MeshPhysicalMaterial;
  readonly glass: THREE.MeshPhysicalMaterial;
  readonly mirror: THREE.MeshPhysicalMaterial;
  readonly trim: THREE.MeshPhysicalMaterial;
  readonly headlight: THREE.MeshPhysicalMaterial;
  readonly amber: THREE.MeshPhysicalMaterial;
  readonly taillight: THREE.MeshPhysicalMaterial;
  readonly chmsl: THREE.MeshPhysicalMaterial;
}

export function createVehicleMaterialPalette(
  loadout: VehicleLoadout,
  flatShadingOverride?: boolean,
): VehicleMaterialPalette {
  // Flat shading is the canonical Kolmogorov default unless explicitly switched to smooth.
  const flat = flatShadingOverride ?? (loadout.flatShading ?? true);
  const glossy = loadout.finish === 'factory-gloss';
  const coated = loadout.finish === 'cad-harlequin' || glossy;
  const bodyRough = glossy
    ? 0.28
    : loadout.finish === 'matte-primer'
      ? 0.86
      : loadout.finish === 'kolmo-flat'
        ? 0.76
        : 0.48;
  const bodyMetal = glossy ? 0.42 : loadout.finish === 'cad-harlequin' ? 0.14 : 0.12;
  const bodyClearcoat = glossy ? 0.54 : coated ? 0.24 : 0;

  const panel = (slot: keyof typeof HARLEQUIN_PALETTE) =>
    createCadMaterial(`Mat_${slot}`, resolvePanelColor(slot, loadout.finish, loadout.bodyColorHex), flat, {
      roughness: bodyRough,
      metalness: bodyMetal,
      clearcoat: bodyClearcoat,
      clearcoatRoughness: glossy ? 0.18 : 0.3,
    });

  const glass = createCadMaterial('Mat_Glass', 0x93c5fd, false, {
    roughness: 0.08,
    metalness: 0.1,
    transparent: true,
    opacity: 0.34,
    noGrime: true,
  });
  glass.depthWrite = false;
  glass.polygonOffset = true;
  glass.polygonOffsetFactor = 1;
  glass.polygonOffsetUnits = 1;

  const mirror = createCadMaterial('Mat_MirrorPlane', 0xe2e8f0, false, {
    roughness: 0.04,
    metalness: 0.96,
    noGrime: true,
  });

  const trim = createCadMaterial('Mat_TrimDark', 0x18181b, flat, {
    roughness: 0.72,
    metalness: 0.1,
  });

  const headlight = createCadMaterial('Mat_Headlight', 0xfefce8, flat, {
    emissive: 0xfef08a,
    roughness: 0.2,
    noGrime: true,
  });

  const amber = createCadMaterial('Mat_AmberSignal', 0xf59e0b, flat, {
    emissive: 0xd97706,
    roughness: 0.25,
    noGrime: true,
  });

  const taillight = createCadMaterial('Mat_Taillight', 0xdc2626, flat, {
    emissive: 0xef4444,
    roughness: 0.25,
    noGrime: true,
  });

  const chmsl = createCadMaterial('Mat_ChmslRed', 0xdc2626, flat, {
    emissive: 0xef4444,
    roughness: 0.25,
    noGrime: true,
  });

  return { flatShading: flat, panel, glass, mirror, trim, headlight, amber, taillight, chmsl };
}
