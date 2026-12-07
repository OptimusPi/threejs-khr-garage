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
 * Generates deterministic, tileable 256x256 trilinear/anisotropic sheet-metal roughness and subtle
 * micro-grime textures so close-up zoom reads as crisp matte-satin metal (never giant pixel blocks),
 * paired with screen-space `1px` RGB555 Bayer dithering and `1px` `fwidth()` crease borders.
 */
export function getBayerGrimeTextures(): BayerGrimeTextureSet {
  if (cachedBayerTextures) return cachedBayerTextures;

  const size = 256;
  const roughData = new Uint8Array(size * size * 4);
  const grimeData = new Uint8Array(size * size * 4);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = y / size;
      const coarse = tileableValueNoise(u, v, 8, 17);
      const med = tileableValueNoise(u, v, 24, 53);
      const fine = tileableValueNoise(u, v, 64, 97);
      const grain = hash2D(x, y, 211);
      // Subtle directional sheet-metal brushing
      const streak = tileableValueNoise(u, v * 0.5, 32, 307);

      const grimeSignal = coarse * 0.34 + med * 0.30 + fine * 0.22 + streak * 0.09 + grain * 0.05;
      const rough01 = 0.74 + grimeSignal * 0.26;
      const rByte = quantizeRgb555Bayer(rough01, x, y, 0.55);

      // Subtle clean micro-grime [0.92..1.00] without coarse macro-checkerboarding
      const baseAlbedo = 0.92 + grimeSignal * 0.08;
      const gByte = quantizeRgb555Bayer(baseAlbedo, x, y, 0.45);

      const off = (y * size + x) * 4;
      roughData[off] = rByte;
      roughData[off + 1] = rByte;
      roughData[off + 2] = rByte;
      roughData[off + 3] = 255;

      grimeData[off] = gByte;
      grimeData[off + 1] = gByte;
      grimeData[off + 2] = gByte;
      grimeData[off + 3] = 255;
    }
  }

  const configure = (data: Uint8Array, colorSpace: THREE.ColorSpace): THREE.DataTexture => {
    const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.generateMipmaps = true;
    tex.anisotropy = 8;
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

const cadShaderPatched = new WeakSet<THREE.Material>();

/**
 * Attaches exact `1px` `fwidth()` crease/panel-edge ink borders (`_cadBary` + `_cadEdge`) and
 * `1px` screen-space RGB555 (`0..31`) `4x4` Bayer ordered dithering (`gl_FragCoord.xy`) to any
 * opaque CAD `MeshStandardMaterial` / `MeshPhysicalMaterial`.
 */
export function attachCadSurfaceShader<T extends THREE.MeshStandardMaterial | THREE.MeshPhysicalMaterial>(
  mat: T,
): T {
  if (cadShaderPatched.has(mat) || mat.transparent) return mat;
  cadShaderPatched.add(mat);

  const prevBeforeCompile = mat.onBeforeCompile;
  const prevCacheKey = mat.customProgramCacheKey;

  mat.onBeforeCompile = (shader, renderer) => {
    prevBeforeCompile.call(mat, shader, renderer);

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
attribute vec3 _cadBary;
attribute vec3 _cadEdge;
varying vec3 vCadBary;
varying vec3 vCadEdge;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
vCadBary = _cadBary;
vCadEdge = _cadEdge;`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vCadBary;
varying vec3 vCadEdge;

float cadBayer4x4( vec2 fc ) {
  ivec2 p = ivec2( mod( floor( fc ), 4.0 ) );
  int idx = p.y * 4 + p.x;
  float r = 0.0;
  if ( idx == 0 ) r = 0.0;
  else if ( idx == 1 ) r = 8.0;
  else if ( idx == 2 ) r = 2.0;
  else if ( idx == 3 ) r = 10.0;
  else if ( idx == 4 ) r = 12.0;
  else if ( idx == 5 ) r = 4.0;
  else if ( idx == 6 ) r = 14.0;
  else if ( idx == 7 ) r = 6.0;
  else if ( idx == 8 ) r = 3.0;
  else if ( idx == 9 ) r = 11.0;
  else if ( idx == 10 ) r = 1.0;
  else if ( idx == 11 ) r = 9.0;
  else if ( idx == 12 ) r = 15.0;
  else if ( idx == 13 ) r = 7.0;
  else if ( idx == 14 ) r = 13.0;
  else r = 5.0;
  return ( r + 0.5 ) / 16.0 - 0.5;
}`,
      )
      .replace(
        '#include <dithering_fragment>',
        `#include <dithering_fragment>
{
  // 1) Screen-space 1px RGB555 (5-bit 0..31) 4x4 Bayer ordered dither
  float bayer = cadBayer4x4( gl_FragCoord.xy );
  vec3 q555 = floor( clamp( gl_FragColor.rgb, 0.0, 1.0 ) * 31.0 + bayer * 0.72 + 0.5 ) / 31.0;
  gl_FragColor.rgb = mix( gl_FragColor.rgb, clamp( q555, 0.0, 1.0 ), 0.65 );

  // 2) Exact 1.0px screen-space crease & boundary border via fwidth(vCadBary)
  float hasBary = step( 0.001, vCadBary.x + vCadBary.y + vCadBary.z );
  vec3 dBary = max( fwidth( vCadBary ), vec3( 1e-5 ) );
  vec3 pxDist = vCadBary / dBary;
  vec3 edgeLine = ( 1.0 - smoothstep( 0.35, 1.25, pxDist ) ) * step( 0.5, vCadEdge ) * hasBary;
  float edgeInk = max( edgeLine.x, max( edgeLine.y, edgeLine.z ) );
  float baseLuma = dot( gl_FragColor.rgb, vec3( 0.2126, 0.7152, 0.0722 ) );
  vec3 inkColor = baseLuma < 0.06 ? vec3( 0.20, 0.25, 0.34 ) : gl_FragColor.rgb * 0.22;
  gl_FragColor.rgb = mix( gl_FragColor.rgb, inkColor, edgeInk * 0.85 );
}`,
      );
  };

  mat.customProgramCacheKey = () => {
    const base = prevCacheKey ? prevCacheKey.call(mat) : '';
    return base ? `${base}|cad-1px-rgb555-v1` : 'cad-1px-rgb555-v1';
  };
  mat.needsUpdate = true;
  return mat;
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
  const useSurfaceShader = !opts?.noGrime && !opts?.transparent;
  const mat = new THREE.MeshPhysicalMaterial({
    name,
    color,
    roughness: opts?.roughness ?? 0.52,
    metalness: opts?.metalness ?? 0.14,
    transparent: opts?.transparent ?? false,
    opacity: opts?.opacity ?? 1,
    emissive: opts?.emissive ? new THREE.Color(opts.emissive) : new THREE.Color(0x000000),
    emissiveIntensity: opts?.emissive ? 0.65 : 0,
    clearcoat: opts?.clearcoat ?? 0,
    clearcoatRoughness: opts?.clearcoatRoughness ?? 0.24,
    flatShading,
    side: opts?.transparent ? THREE.DoubleSide : THREE.FrontSide,
  });
  return useSurfaceShader ? attachCadSurfaceShader(mat) : mat;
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
