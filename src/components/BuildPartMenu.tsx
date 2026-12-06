import React, { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { useFrame } from '@react-three/fiber';
import {
  Container,
  Root,
  setPreferredColorScheme,
  Text,
  withOpacity,
} from '@react-three/uikit';
import { Slider } from '@react-three/uikit-default';
import { batch, computed, signal, type Signal } from '@preact/signals-core';
import { damp3 } from 'maath/easing';
import type { PartVisibilityAction } from '../engine/partVisibility';
import { resolveArchetypeSpec } from '../engine/vehicleBuilder';
import { PICKUP_PARAMS, patchBlueprintParam, readBlueprintParam } from '../engine/vehicleBlueprint';
import { DEFAULT_HULL_SHAPE, HULL_SHAPE_RANGES, resolveHullShape, type HullShapeSpec } from '../engine/indexedHull';
import { resolveJointOpenTarget, resolveJointProgress } from '../engine/jointActuation';
import type { KhrJointSpec, VehicleLoadout } from '../engine/vehicleSpecs';
import {
  clearJointScrub,
  doorsTargetRef,
  liveLoadoutRef,
  liveLoadoutSignal,
  liveRigRef,
  liveRigVersionSignal,
  patchLiveHullShape,
  patchLiveLoadout,
  perJointProgressMapRef,
  perJointTargetMapRef,
  scheduleCommitLiveLoadout,
  setJointScrubTarget,
  setLiveHullLod,
  windowsTargetRef,
} from '../engine/garageLiveState';

export type BuildPartAction = PartVisibilityAction | 'move' | 'reset';

export interface BuildPartMenuState {
  partName: string;
  worldPos: [number, number, number];
  hitLocalOffset: [number, number, number];
}

setPreferredColorScheme('dark');

export const buildPartMenuSignal = signal<BuildPartMenuState | null>(null);
export const hiddenCountSignal = signal<number>(0);

/** Active joint scrub value (`0..100`) driven strictly via signals (0 React renders). */
const jointSliderPctSignal = signal<number>(0);

interface ContextualParamDef {
  key: string;
  label: string;
  unit: string;
  min: number;
  max: number;
  step: number;
  decimals: number;
}

const HULL_CURVE_PARAM_DEFS: Record<string, ContextualParamDef> = {
  'hullShape.shoulderRadiusM': {
    key: 'hullShape.shoulderRadiusM',
    label: 'Shoulder R',
    unit: 'm',
    min: HULL_SHAPE_RANGES.shoulderRadiusM[0],
    max: HULL_SHAPE_RANGES.shoulderRadiusM[1],
    step: 0.005,
    decimals: 3,
  },
  'hullShape.hoodCrownM': {
    key: 'hullShape.hoodCrownM',
    label: 'Hood Crown',
    unit: 'm',
    min: HULL_SHAPE_RANGES.hoodCrownM[0],
    max: HULL_SHAPE_RANGES.hoodCrownM[1],
    step: 0.005,
    decimals: 3,
  },
  'hullShape.roofCrownM': {
    key: 'hullShape.roofCrownM',
    label: 'Roof Crown',
    unit: 'm',
    min: HULL_SHAPE_RANGES.roofCrownM[0],
    max: HULL_SHAPE_RANGES.roofCrownM[1],
    step: 0.005,
    decimals: 3,
  },
  'hullShape.characterLineDepthM': {
    key: 'hullShape.characterLineDepthM',
    label: 'Crease',
    unit: 'm',
    min: HULL_SHAPE_RANGES.characterLineDepthM[0],
    max: HULL_SHAPE_RANGES.characterLineDepthM[1],
    step: 0.001,
    decimals: 3,
  },
  'hullShape.flareOutM': {
    key: 'hullShape.flareOutM',
    label: 'Arch Flare',
    unit: 'm',
    min: HULL_SHAPE_RANGES.flareOutM[0],
    max: HULL_SHAPE_RANGES.flareOutM[1],
    step: 0.005,
    decimals: 3,
  },
};

function resolveContextualParamDef(key: string): ContextualParamDef | null {
  if (key in HULL_CURVE_PARAM_DEFS) return HULL_CURVE_PARAM_DEFS[key];
  const bp = PICKUP_PARAMS.find((p) => p.key === key);
  if (!bp) return null;
  return {
    key: bp.key,
    label: bp.label,
    unit: bp.unit,
    min: bp.min,
    max: bp.max,
    step: bp.step,
    decimals: bp.kind === 'count' ? 0 : bp.kind === 'angle' ? (Number.isInteger(bp.step) ? 0 : 1) : 2,
  };
}

function contextualParamKeysForPart(partName: string): readonly string[] {
  const n = partName.toLowerCase();
  if (n.startsWith('wheel_')) {
    return ['wheelPuck.radius', 'wheelPuck.width', 'wheelPuck.sides', 'rideHeightM'];
  }
  if (n.includes('hood') || n.includes('fender') || n.includes('bumper_front') || n.includes('grille') || n.includes('headlight')) {
    return ['hoodLenM', 'hoodSlopeDeg', 'noseTaperRatio', 'hullShape.hoodCrownM'];
  }
  if (n.includes('door') || n.includes('window') || n.includes('rocker') || n.includes('mirror') || n.includes('slide_carrier')) {
    return ['beltlineY', 'rockerTuckM', 'hullShape.characterLineDepthM', 'hullShape.shoulderRadiusM'];
  }
  if (n.includes('cab') || n.includes('roof') || n.includes('windshield') || n.includes('moonroof')) {
    return ['cabLenM', 'roofY', 'windshieldDeg', 'tumblehomeDeg'];
  }
  if (
    n.includes('bed') || n.includes('trunk') || n.includes('tailgate') || n.includes('liftgate') ||
    n.includes('rear_quarter') || n.includes('lime_corner') || n.includes('bumper_rear') || n.includes('taillight')
  ) {
    return ['rearLenM', 'tailRakeDeg', 'tailTaperRatio', 'hullShape.flareOutM'];
  }
  return ['lengthM', 'widthM', 'hullShape.shoulderRadiusM', 'hullShape.roofCrownM'];
}

function readContextualParamValue(loadout: VehicleLoadout, key: string): number {
  if (key.startsWith('hullShape.')) {
    const sub = key.slice('hullShape.'.length) as keyof HullShapeSpec;
    const shape = resolveHullShape(loadout.hullShape);
    return shape[sub] ?? DEFAULT_HULL_SHAPE[sub];
  }
  const bp = PICKUP_PARAMS.find((p) => p.key === key);
  if (!bp) return 0;
  const spec = resolveArchetypeSpec(loadout);
  return readBlueprintParam(loadout, spec, bp);
}

function writeContextualParamValue(key: string, value: number): void {
  if (key.startsWith('hullShape.')) {
    const sub = key.slice('hullShape.'.length) as keyof HullShapeSpec;
    patchLiveHullShape({ [sub]: value });
  } else {
    patchLiveLoadout(patchBlueprintParam(liveLoadoutRef.current, key, value));
  }
  scheduleCommitLiveLoadout(220);
}

function findJointForPart(partName: string): KhrJointSpec | null {
  const rig = liveRigRef.current;
  if (!rig) return null;
  const direct = rig.joints.find((j) => j.nodeName === partName && j.kind !== 'fixed');
  if (direct) return direct;
  let cur: THREE.Object3D | null = rig.partsByName.get(partName) ?? null;
  while (cur) {
    const match = rig.joints.find((j) => j.nodeName === cur!.name && j.kind !== 'fixed');
    if (match) return match;
    cur = cur.parent;
  }
  return null;
}

function extractPartHexColor(obj: THREE.Object3D | undefined): string {
  if (!obj) return '#facc15';
  let found: string | null = null;
  obj.traverse((child) => {
    if (found || !(child instanceof THREE.Mesh)) return;
    const mat = Array.isArray(child.material) ? child.material[0] : child.material;
    if (mat && 'color' in mat && mat.color instanceof THREE.Color) {
      found = `#${mat.color.getHexString()}`;
    }
  });
  return found ?? '#facc15';
}

const _measureBox = new THREE.Box3();
const _measureSize = new THREE.Vector3();

function measurePartDimsMm(obj: THREE.Object3D | undefined): string {
  if (!obj) return '—';
  obj.updateWorldMatrix(true, true);
  _measureBox.setFromObject(obj);
  if (_measureBox.isEmpty()) return '—';
  _measureBox.getSize(_measureSize);
  const w = Math.round(_measureSize.x * 1000);
  const h = Math.round(_measureSize.y * 1000);
  const l = Math.round(_measureSize.z * 1000);
  return `${w}×${h}×${l} mm`;
}

export const menuDisplaySignal = computed<'flex' | 'none'>(() =>
  buildPartMenuSignal.value ? 'flex' : 'none',
);
export const menuLabelSignal = computed<string>(() =>
  (buildPartMenuSignal.value?.partName ?? '').replaceAll('_', ' '),
);
export const showAllLabelSignal = computed<string>(() =>
  hiddenCountSignal.value > 0 ? `Show All (${hiddenCountSignal.value})` : 'Show All',
);

const menuColorSignal = computed<string>(() => {
  void liveRigVersionSignal.value;
  const st = buildPartMenuSignal.value;
  if (!st || !liveRigRef.current) return '#facc15';
  return extractPartHexColor(liveRigRef.current.partsByName.get(st.partName));
});

const menuMetaSignal = computed<string>(() => {
  void liveRigVersionSignal.value;
  const st = buildPartMenuSignal.value;
  const rig = liveRigRef.current;
  if (!st || !rig) return '';
  const obj = rig.partsByName.get(st.partName);
  const joint = rig.joints.find((j) => j.nodeName === st.partName);
  const dims = measurePartDimsMm(obj);
  return joint ? `${joint.massKg.toFixed(1)} kg · ${dims}` : dims;
});

const activeJointSignal = computed<KhrJointSpec | null>(() => {
  void liveRigVersionSignal.value;
  const st = buildPartMenuSignal.value;
  if (!st) return null;
  return findJointForPart(st.partName);
});

const jointRowDisplaySignal = computed<'flex' | 'none'>(() =>
  activeJointSignal.value ? 'flex' : 'none',
);

const jointLabelSignal = computed<string>(() => {
  const j = activeJointSignal.value;
  if (!j) return 'Joint';
  return `Actuate ${j.nodeName.replaceAll('_', ' ')}`;
});

const jointReadoutSignal = computed<string>(() => {
  const j = activeJointSignal.value;
  const pct = Math.round(jointSliderPctSignal.value);
  if (!j) return `${pct}%`;
  const target = Math.abs(resolveJointOpenTarget(j));
  if (j.kind === 'revolute') {
    const deg = Math.round(THREE.MathUtils.radToDeg(target * (pct / 100)));
    return `${pct}% · ${deg}°`;
  }
  const mm = Math.round(target * (pct / 100) * 1000);
  return `${pct}% · ${mm} mm`;
});

// 4 fixed contextual CAD parameter slots driven purely by `@preact/signals-core`
const SLOT_INDICES = [0, 1, 2, 3] as const;

interface ParamSlotSignals {
  def: Signal<ContextualParamDef | null>;
  display: Signal<'flex' | 'none'>;
  label: Signal<string>;
  min: Signal<number>;
  max: Signal<number>;
  step: Signal<number>;
  value: Signal<number>;
  readout: Signal<string>;
}

const paramSlots: readonly ParamSlotSignals[] = SLOT_INDICES.map((slotIdx) => {
  const def = computed<ContextualParamDef | null>(() => {
    const st = buildPartMenuSignal.value;
    if (!st) return null;
    const keys = contextualParamKeysForPart(st.partName);
    const key = keys[slotIdx];
    return key ? resolveContextualParamDef(key) : null;
  });
  const display = computed<'flex' | 'none'>(() => (def.value ? 'flex' : 'none'));
  const label = computed<string>(() => def.value?.label ?? '');
  const min = computed<number>(() => def.value?.min ?? 0);
  const max = computed<number>(() => def.value?.max ?? 1);
  const step = computed<number>(() => def.value?.step ?? 0.01);
  const value = computed<number>(() => {
    const d = def.value;
    if (!d) return 0;
    return readContextualParamValue(liveLoadoutSignal.value, d.key);
  });
  const readout = computed<string>(() => {
    const d = def.value;
    if (!d) return '';
    const v = value.value;
    return `${d.decimals === 0 ? Math.round(v) : v.toFixed(d.decimals)}${d.unit}`;
  });
  return { def, display, label, min, max, step, value, readout };
});

const LOD_VALUES = [1, 2, 3, 4] as const;
const lodBgSignals = LOD_VALUES.map((lod) =>
  computed<string>(() => ((liveLoadoutSignal.value.hullLod ?? 1) === lod ? '#38bdf8' : '#1e222d')),
);
const lodTextColorSignals = LOD_VALUES.map((lod) =>
  computed(() => ((liveLoadoutSignal.value.hullLod ?? 1) === lod ? '#09090b' : '#cbd5e1')),
);

let menuJustOpened = false;

export function openBuildPartMenuSignal(
  partName: string,
  worldPos: [number, number, number],
  hitLocalOffset?: [number, number, number],
): void {
  const rig = liveRigRef.current;
  let localOffset: [number, number, number] = hitLocalOffset ?? [0, 0, 0];
  if (!hitLocalOffset && rig) {
    const obj = rig.partsByName.get(partName);
    if (obj) {
      obj.updateWorldMatrix(true, false);
      const localPt = new THREE.Vector3(worldPos[0], worldPos[1], worldPos[2]);
      obj.worldToLocal(localPt);
      localOffset = [localPt.x, localPt.y, localPt.z];
    }
  }
  menuJustOpened = true;
  batch(() => {
    buildPartMenuSignal.value = { partName, worldPos, hitLocalOffset: localOffset };
    const joint = findJointForPart(partName);
    if (joint) {
      const curProgress = resolveJointProgress(
        joint,
        doorsTargetRef.current,
        windowsTargetRef.current,
        perJointTargetMapRef.current.size > 0 ? perJointTargetMapRef.current : perJointProgressMapRef.current,
      );
      jointSliderPctSignal.value = Math.round(curProgress * 100);
    } else {
      jointSliderPctSignal.value = 0;
    }
  });
}

export function closeBuildPartMenuSignal(): void {
  if (buildPartMenuSignal.value !== null) {
    buildPartMenuSignal.value = null;
  }
}

export function setHiddenCountSignal(count: number): void {
  if (hiddenCountSignal.value !== count) {
    hiddenCountSignal.value = count;
  }
}

const DOCK_BG = withOpacity('#0f1219', 0.95);
const PANEL_BG = withOpacity('#171c26', 0.96);
const BORDER_HAIRLINE = withOpacity('#334155', 0.9);
const ROSE_BORDER = withOpacity('#fb7185', 0.65);
const CYAN_BORDER = withOpacity('#38bdf8', 0.75);
const SIGNAL_AMBER = '#facc15';
const INK_PRIMARY = '#f4f4f5';
const INK_MUTED = '#94a3b8';
const INK_DARK = '#09090b';

const _anchor = new THREE.Vector3();
const _targetPos = new THREE.Vector3();
const _toCam = new THREE.Vector3();
const _trackBox = new THREE.Box3();

interface BuildPartMenuUikitProps {
  onAction: (partName: string, action: BuildPartAction) => void;
}

export const BuildPartMenuUikit: React.FC<BuildPartMenuUikitProps> = ({ onAction }) => {
  const groupRef = useRef<THREE.Group | null>(null);

  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.code === 'Escape') closeBuildPartMenuSignal();
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, []);

  useFrame(({ camera }, rawDt) => {
    const group = groupRef.current;
    if (!group) return;
    const state = buildPartMenuSignal.value;
    if (!state) return;

    const rig = liveRigRef.current;
    const partObj = rig?.partsByName.get(state.partName);
    if (rig && !partObj) {
      closeBuildPartMenuSignal();
      return;
    }
    if (partObj && partObj.visible) {
      partObj.updateWorldMatrix(true, false);
      _anchor
        .set(state.hitLocalOffset[0], state.hitLocalOffset[1], state.hitLocalOffset[2])
        .applyMatrix4(partObj.matrixWorld);
      if (!Number.isFinite(_anchor.x) || !Number.isFinite(_anchor.y) || !Number.isFinite(_anchor.z)) {
        _trackBox.setFromObject(partObj);
        if (!_trackBox.isEmpty()) _trackBox.getCenter(_anchor);
        else _anchor.set(state.worldPos[0], state.worldPos[1], state.worldPos[2]);
      }
    } else {
      _anchor.set(state.worldPos[0], state.worldPos[1], state.worldPos[2]);
    }

    _toCam.copy(camera.position).sub(_anchor);
    const dist = Math.max(0.5, _toCam.length());
    _toCam.divideScalar(dist);
    _targetPos.copy(_anchor).addScaledVector(_toCam, 0.42);
    _targetPos.y += 0.14;

    if (menuJustOpened) {
      group.position.copy(_targetPos);
      menuJustOpened = false;
    } else {
      damp3(group.position, _targetPos, 0.10, rawDt);
    }
    group.quaternion.copy(camera.quaternion);
    const s = THREE.MathUtils.clamp(dist * 0.145, 0.55, 2.35);
    group.scale.setScalar(s);
  });

  const triggerAction = (action: BuildPartAction) => {
    const current = buildPartMenuSignal.value;
    if (!current) return;
    if (action === 'reset') {
      const j = findJointForPart(current.partName);
      if (j) {
        clearJointScrub(j.nodeName);
        jointSliderPctSignal.value = 0;
      }
      onAction(current.partName, 'reset');
      return;
    }
    if (action === 'hide' || action === 'move') {
      closeBuildPartMenuSignal();
    }
    onAction(current.partName, action);
  };

  return (
    <group
      ref={groupRef}
      renderOrder={999}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <Root
        pixelSize={0.0042}
        depthTest={false}
        depthWrite={false}
        renderOrder={999}
      >
        <Container
          display={menuDisplaySignal}
          flexDirection="column"
          width={268}
          padding={10}
          gap={7}
          borderRadius={6}
          borderWidth={1}
          borderColor={BORDER_HAIRLINE}
          backgroundColor={DOCK_BG}
        >
          {/* Header: Semantic color dot + part name + mass/bounds + close */}
          <Container flexDirection="row" alignItems="center" justifyContent="space-between" gap={6}>
            <Container flexDirection="row" alignItems="center" gap={6} flexShrink={1}>
              <Container width={9} height={9} borderRadius={2} backgroundColor={menuColorSignal} />
              <Container flexDirection="column" gap={1}>
                <Text fontSize={12} fontWeight="semi-bold" color={INK_PRIMARY}>
                  {menuLabelSignal}
                </Text>
                <Text fontSize={9} color={INK_MUTED}>
                  {menuMetaSignal}
                </Text>
              </Container>
            </Container>
            <Container
              paddingX={6}
              paddingY={2}
              borderRadius={3}
              backgroundColor={PANEL_BG}
              hover={{ backgroundColor: withOpacity('#334155', 0.95) }}
              cursor="pointer"
              onClick={(e) => {
                e.stopPropagation();
                closeBuildPartMenuSignal();
              }}
            >
              <Text fontSize={11} color={INK_MUTED}>×</Text>
            </Container>
          </Container>

          {/* Live Joint Scrub Slider (visible when clicked part or ancestor has a KHR joint) */}
          <Container
            display={jointRowDisplaySignal}
            flexDirection="column"
            gap={4}
            padding={6}
            borderRadius={4}
            borderWidth={1}
            borderColor={withOpacity('#38bdf8', 0.45)}
            backgroundColor={PANEL_BG}
          >
            <Container flexDirection="row" justifyContent="space-between" alignItems="center">
              <Text fontSize={10} fontWeight="semi-bold" color="#7dd3fc">
                {jointLabelSignal}
              </Text>
              <Text fontSize={10} color={INK_PRIMARY}>
                {jointReadoutSignal}
              </Text>
            </Container>
            <Slider
              width="100%"
              min={0}
              max={100}
              step={1}
              value={jointSliderPctSignal}
              onValueChange={(v) => {
                const j = activeJointSignal.value;
                if (!j) return;
                jointSliderPctSignal.value = v;
                setJointScrubTarget(j.nodeName, v / 100);
              }}
            />
          </Container>

          {/* 4 Contextual CAD Parameter Sliders */}
          <Container flexDirection="column" gap={5} padding={6} borderRadius={4} backgroundColor={PANEL_BG}>
            {paramSlots.map((slot, idx) => (
              <Container key={idx} display={slot.display} flexDirection="column" gap={3}>
                <Container flexDirection="row" justifyContent="space-between" alignItems="center">
                  <Text fontSize={10} color={INK_MUTED}>{slot.label}</Text>
                  <Text fontSize={10} color={INK_PRIMARY}>{slot.readout}</Text>
                </Container>
                <Slider
                  width="100%"
                  min={slot.min}
                  max={slot.max}
                  step={slot.step}
                  value={slot.value}
                  onValueChange={(v) => {
                    const d = slot.def.value;
                    if (!d) return;
                    writeContextualParamValue(d.key, v);
                  }}
                />
              </Container>
            ))}

            {/* Quick LOD 1..4 Pills */}
            <Container flexDirection="row" alignItems="center" justifyContent="space-between" gap={4} marginTop={2}>
              <Text fontSize={10} color={INK_MUTED}>Hull LOD</Text>
              <Container flexDirection="row" gap={4}>
                {LOD_VALUES.map((lod, i) => (
                  <Container
                    key={lod}
                    paddingX={7}
                    paddingY={2}
                    borderRadius={3}
                    borderWidth={1}
                    borderColor={BORDER_HAIRLINE}
                    backgroundColor={lodBgSignals[i]}
                    cursor="pointer"
                    onClick={(e) => {
                      e.stopPropagation();
                      setLiveHullLod(lod);
                      scheduleCommitLiveLoadout(120);
                    }}
                  >
                    <Text fontSize={10} fontWeight="semi-bold" color={lodTextColorSignals[i]}>
                      {`L${lod}`}
                    </Text>
                  </Container>
                ))}
              </Container>
            </Container>
          </Container>

          {/* Part Actions Row: Hide | Only | Show All | Move | Reset */}
          <Container flexDirection="row" alignItems="center" justifyContent="space-between" gap={4}>
            <Container
              paddingX={7}
              paddingY={4}
              borderRadius={4}
              borderWidth={1}
              borderColor={ROSE_BORDER}
              backgroundColor={PANEL_BG}
              hover={{ backgroundColor: withOpacity('#4c0519', 0.94) }}
              cursor="pointer"
              onClick={(e) => {
                e.stopPropagation();
                triggerAction('hide');
              }}
            >
              <Text fontSize={10} fontWeight="semi-bold" color="#fecdd3">Hide</Text>
            </Container>

            <Container
              paddingX={7}
              paddingY={4}
              borderRadius={4}
              borderWidth={1}
              borderColor="#fde047"
              backgroundColor={SIGNAL_AMBER}
              hover={{ backgroundColor: '#fde047' }}
              cursor="pointer"
              onClick={(e) => {
                e.stopPropagation();
                triggerAction('isolate');
              }}
            >
              <Text fontSize={10} fontWeight="semi-bold" color={INK_DARK}>Only</Text>
            </Container>

            <Container
              paddingX={6}
              paddingY={4}
              borderRadius={4}
              borderWidth={1}
              borderColor={BORDER_HAIRLINE}
              backgroundColor={PANEL_BG}
              hover={{ backgroundColor: withOpacity('#27272a', 0.95) }}
              cursor="pointer"
              onClick={(e) => {
                e.stopPropagation();
                triggerAction('show-all');
              }}
            >
              <Text fontSize={10} color={INK_PRIMARY}>{showAllLabelSignal}</Text>
            </Container>

            <Container
              paddingX={7}
              paddingY={4}
              borderRadius={4}
              borderWidth={1}
              borderColor={CYAN_BORDER}
              backgroundColor={PANEL_BG}
              hover={{ backgroundColor: withOpacity('#164e63', 0.94) }}
              cursor="pointer"
              onClick={(e) => {
                e.stopPropagation();
                triggerAction('move');
              }}
            >
              <Text fontSize={10} fontWeight="semi-bold" color="#a5f3fc">Move</Text>
            </Container>

            <Container
              paddingX={6}
              paddingY={4}
              borderRadius={4}
              borderWidth={1}
              borderColor={BORDER_HAIRLINE}
              backgroundColor={PANEL_BG}
              hover={{ backgroundColor: withOpacity('#27272a', 0.95) }}
              cursor="pointer"
              onClick={(e) => {
                e.stopPropagation();
                triggerAction('reset');
              }}
            >
              <Text fontSize={10} color={INK_MUTED}>Reset</Text>
            </Container>
          </Container>
        </Container>
      </Root>
    </group>
  );
};
