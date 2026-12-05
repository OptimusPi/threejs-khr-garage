import * as THREE from 'three';

const BAYER_4X4: readonly number[] = [
  0, 8, 2, 10,
  12, 4, 14, 6,
  3, 11, 1, 9,
  15, 7, 13, 5,
];

const EXEMPT_MATERIAL_NAMES = new Set([
  'Mat_Glass',
  'Mat_MirrorPlane',
]);

export interface KolmoStyleOptions {
  diffuseBands?: number;
  diffuseBlend?: number;
  ditherAmplitude?: number;
  snapStrength?: number;
  snapGridHeight?: number;
  spectralStrength?: number;
}

export interface KolmoStyleHandle {
  readonly patchedCount: number;
  dispose: () => void;
}

export function clampKolmoSnapStrength(strength: number): number {
  if (!Number.isFinite(strength)) return 0;
  return Math.max(0, Math.min(0.45, strength));
}

export function clampKolmoSnapGridHeight(gridHeightPx: number): number {
  if (!Number.isFinite(gridHeightPx)) return 360;
  return Math.max(180, Math.min(1080, Math.round(gridHeightPx)));
}

export function quantizeDiffuseLevel(
  value: number,
  bands = 6,
  blend = 0.58,
): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  if (value >= 1) return 1;
  const safeBands = Math.max(2, Math.min(16, Math.round(bands)));
  const safeBlend = Math.max(0, Math.min(1, Number.isFinite(blend) ? blend : 0.58));
  const stepped = Math.round(value * safeBands) / safeBands;
  return value + (stepped - value) * safeBlend;
}

export function bayer4x4Threshold(x: number, y: number): number {
  const ix = ((Math.floor(x) % 4) + 4) % 4;
  const iy = ((Math.floor(y) % 4) + 4) % 4;
  return (BAYER_4X4[iy * 4 + ix]! + 0.5) / 16 - 0.5;
}

export function computeSpectralRimAccent(
  ndotv: number,
  directLuma: number,
  spectralStrength = 0.065,
): [number, number, number] {
  const clampedNdotV = Math.max(0, Math.min(1, Number.isFinite(ndotv) ? ndotv : 1));
  const clampedLuma = Math.max(0, Math.min(1.5, Number.isFinite(directLuma) ? directLuma : 0));
  const amp = Math.max(0, Math.min(0.12, Number.isFinite(spectralStrength) ? spectralStrength : 0.065));
  const fresnel = Math.pow(1 - clampedNdotV, 2.4);
  const litMix = Math.min(1, clampedLuma / 0.85);
  const violet: [number, number, number] = [0.56, 0.38, 0.96];
  const cyan: [number, number, number] = [0.22, 0.78, 0.98];
  const w = fresnel * amp;
  return [
    (violet[0] * (1 - litMix) + cyan[0] * litMix) * w,
    (violet[1] * (1 - litMix) + cyan[1] * litMix) * w,
    (violet[2] * (1 - litMix) + cyan[2] * litMix) * w,
  ];
}

export function isKolmoStyleEligible(
  mat: unknown,
): mat is THREE.MeshStandardMaterial | THREE.MeshPhysicalMaterial {
  if (
    !(mat instanceof THREE.MeshStandardMaterial) &&
    !(mat instanceof THREE.MeshPhysicalMaterial)
  ) {
    return false;
  }
  if (mat.transparent || mat.opacity < 0.999) return false;
  if (EXEMPT_MATERIAL_NAMES.has(mat.name)) return false;
  if (mat instanceof THREE.MeshPhysicalMaterial && mat.transmission > 0) return false;
  return true;
}

interface TextureRecord {
  refCount: number;
  magFilter: THREE.MagnificationTextureFilter;
  minFilter: THREE.MinificationTextureFilter;
}

interface MaterialRecord {
  refCount: number;
  onBeforeCompile: THREE.Material['onBeforeCompile'];
  customProgramCacheKey: THREE.Material['customProgramCacheKey'];
  textures: THREE.Texture[];
}

const textureRegistry = new WeakMap<THREE.Texture, TextureRecord>();
const materialRegistry = new WeakMap<THREE.Material, MaterialRecord>();

const SURFACE_MAP_KEYS = ['map', 'emissiveMap'] as const;

function retainPointSampledTexture(tex: THREE.Texture): void {
  const existing = textureRegistry.get(tex);
  if (existing) {
    existing.refCount += 1;
    return;
  }
  textureRegistry.set(tex, {
    refCount: 1,
    magFilter: tex.magFilter,
    minFilter: tex.minFilter,
  });
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter =
    tex.mipmaps && tex.mipmaps.length > 0
      ? THREE.NearestMipmapLinearFilter
      : THREE.NearestFilter;
  tex.needsUpdate = true;
}

function releasePointSampledTexture(tex: THREE.Texture): void {
  const rec = textureRegistry.get(tex);
  if (!rec) return;
  rec.refCount -= 1;
  if (rec.refCount > 0) return;
  textureRegistry.delete(tex);
  tex.magFilter = rec.magFilter;
  tex.minFilter = rec.minFilter;
  tex.needsUpdate = true;
}

function injectKolmoShaders(
  shader: THREE.WebGLProgramParametersWithUniforms,
  opts: Required<KolmoStyleOptions>,
): void {
  shader.uniforms.uKolmoDiffuseBands = { value: opts.diffuseBands };
  shader.uniforms.uKolmoDiffuseBlend = { value: opts.diffuseBlend };
  shader.uniforms.uKolmoDitherAmp = { value: opts.ditherAmplitude };
  shader.uniforms.uKolmoSnapStrength = { value: opts.snapStrength };
  shader.uniforms.uKolmoSnapGridHeight = { value: opts.snapGridHeight };
  shader.uniforms.uKolmoSpectralStrength = { value: opts.spectralStrength };

  shader.vertexShader = shader.vertexShader
    .replace(
      '#include <common>',
      `#include <common>
uniform float uKolmoSnapStrength;
uniform float uKolmoSnapGridHeight;`,
    )
    .replace(
      '#include <project_vertex>',
      `#include <project_vertex>
if ( uKolmoSnapStrength > 0.0 && gl_Position.w > 0.0001 ) {
  vec2 kolmoNdc = gl_Position.xy / gl_Position.w;
  vec2 kolmoGrid = vec2( uKolmoSnapGridHeight * 1.6, uKolmoSnapGridHeight );
  vec2 kolmoSnapped = floor( kolmoNdc * kolmoGrid + 0.5 ) / kolmoGrid;
  gl_Position.xy = mix( kolmoNdc, kolmoSnapped, clamp( uKolmoSnapStrength, 0.0, 0.45 ) ) * gl_Position.w;
}`,
    );

  shader.fragmentShader = shader.fragmentShader
    .replace(
      '#include <common>',
      `#include <common>
uniform float uKolmoDiffuseBands;
uniform float uKolmoDiffuseBlend;
uniform float uKolmoDitherAmp;
uniform float uKolmoSpectralStrength;

float kolmoQuantizeDiffuse( float v, float bands, float blendAmt ) {
  float c = clamp( v, 0.0, 1.4 );
  float stepped = floor( c * bands + 0.5 ) / bands;
  return mix( v, stepped, clamp( blendAmt, 0.0, 1.0 ) );
}

float kolmoBayer4x4( vec2 fragCoord ) {
  ivec2 p = ivec2( mod( floor( fragCoord ), 4.0 ) );
  int idx = p.y * 4 + p.x;
  float rank = 0.0;
  if ( idx == 0 ) rank = 0.0;
  else if ( idx == 1 ) rank = 8.0;
  else if ( idx == 2 ) rank = 2.0;
  else if ( idx == 3 ) rank = 10.0;
  else if ( idx == 4 ) rank = 12.0;
  else if ( idx == 5 ) rank = 4.0;
  else if ( idx == 6 ) rank = 14.0;
  else if ( idx == 7 ) rank = 6.0;
  else if ( idx == 8 ) rank = 3.0;
  else if ( idx == 9 ) rank = 11.0;
  else if ( idx == 10 ) rank = 1.0;
  else if ( idx == 11 ) rank = 9.0;
  else if ( idx == 12 ) rank = 15.0;
  else if ( idx == 13 ) rank = 7.0;
  else if ( idx == 14 ) rank = 13.0;
  else rank = 5.0;
  return ( rank + 0.5 ) / 16.0 - 0.5;
}`,
    )
    .replace(
      '#include <lights_fragment_end>',
      `#include <lights_fragment_end>
{
  float kolmoDirectLuma = dot( reflectedLight.directDiffuse, vec3( 0.2126, 0.7152, 0.0722 ) );
  if ( kolmoDirectLuma > 1e-5 ) {
    float kolmoQuantLuma = kolmoQuantizeDiffuse( kolmoDirectLuma, max( 2.0, uKolmoDiffuseBands ), uKolmoDiffuseBlend );
    reflectedLight.directDiffuse *= ( kolmoQuantLuma / kolmoDirectLuma );
  }
  #ifdef FLAT_SHADED
    vec3 kolmoN = normalize( cross( dFdx( vViewPosition ), dFdy( vViewPosition ) ) );
  #else
    vec3 kolmoN = normalize( vNormal );
  #endif
  vec3 kolmoV = normalize( vViewPosition );
  float kolmoNdotV = clamp( abs( dot( kolmoN, kolmoV ) ), 0.0, 1.0 );
  float kolmoRim = pow( 1.0 - kolmoNdotV, 2.4 ) * clamp( uKolmoSpectralStrength, 0.0, 0.12 );
  float kolmoLitMix = clamp( kolmoDirectLuma / 0.85, 0.0, 1.0 );
  vec3 kolmoSpectral = mix( vec3( 0.56, 0.38, 0.96 ), vec3( 0.22, 0.78, 0.98 ), kolmoLitMix );
  reflectedLight.indirectDiffuse += kolmoSpectral * kolmoRim;
}`,
    )
    .replace(
      '#include <dithering_fragment>',
      `#include <dithering_fragment>
gl_FragColor.rgb = clamp( gl_FragColor.rgb + vec3( kolmoBayer4x4( gl_FragCoord.xy ) * uKolmoDitherAmp ), 0.0, 1.0 );`,
    );
}

export function applyKolmoStyle(
  root: THREE.Object3D,
  options: KolmoStyleOptions = {},
): KolmoStyleHandle {
  const resolved: Required<KolmoStyleOptions> = {
    diffuseBands: Math.max(2, Math.min(16, Math.round(options.diffuseBands ?? 6))),
    diffuseBlend: Math.max(0, Math.min(1, options.diffuseBlend ?? 0.58)),
    ditherAmplitude: Math.max(0, Math.min(0.05, options.ditherAmplitude ?? 0.016)),
    snapStrength: clampKolmoSnapStrength(options.snapStrength ?? 0.22),
    snapGridHeight: clampKolmoSnapGridHeight(options.snapGridHeight ?? 360),
    spectralStrength: Math.max(0, Math.min(0.12, options.spectralStrength ?? 0.06)),
  };

  const cacheSig = `kolmo-style:${resolved.diffuseBands}:${resolved.diffuseBlend.toFixed(2)}:${resolved.ditherAmplitude.toFixed(3)}:${resolved.snapStrength.toFixed(2)}:${resolved.snapGridHeight}:${resolved.spectralStrength.toFixed(3)}`;
  const retainedMaterials: (THREE.MeshStandardMaterial | THREE.MeshPhysicalMaterial)[] = [];
  const visitedInCall = new Set<THREE.Material>();

  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const rawMats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const candidate of rawMats) {
      if (!isKolmoStyleEligible(candidate) || visitedInCall.has(candidate)) continue;
      visitedInCall.add(candidate);
      retainedMaterials.push(candidate);

      const existing = materialRegistry.get(candidate);
      if (existing) {
        existing.refCount += 1;
        continue;
      }

      const prevBeforeCompile = candidate.onBeforeCompile;
      const prevCacheKey = candidate.customProgramCacheKey;
      const textures: THREE.Texture[] = [];
      for (const key of SURFACE_MAP_KEYS) {
        const tex = candidate[key];
        if (tex instanceof THREE.Texture) {
          retainPointSampledTexture(tex);
          textures.push(tex);
        }
      }

      materialRegistry.set(candidate, {
        refCount: 1,
        onBeforeCompile: prevBeforeCompile,
        customProgramCacheKey: prevCacheKey,
        textures,
      });

      candidate.onBeforeCompile = (shader, renderer) => {
        prevBeforeCompile.call(candidate, shader, renderer);
        injectKolmoShaders(shader, resolved);
      };
      candidate.customProgramCacheKey = () => {
        const base = prevCacheKey ? prevCacheKey.call(candidate) : '';
        return base ? `${base}|${cacheSig}` : cacheSig;
      };
      candidate.needsUpdate = true;
    }
  });

  let disposed = false;
  return {
    patchedCount: retainedMaterials.length,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      for (const mat of retainedMaterials) {
        const rec = materialRegistry.get(mat);
        if (!rec) continue;
        rec.refCount -= 1;
        if (rec.refCount > 0) continue;
        materialRegistry.delete(mat);
        mat.onBeforeCompile = rec.onBeforeCompile;
        mat.customProgramCacheKey = rec.customProgramCacheKey;
        for (const tex of rec.textures) releasePointSampledTexture(tex);
        mat.needsUpdate = true;
      }
    },
  };
}
