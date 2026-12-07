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
import { computed, signal } from '@preact/signals-core';
import { damp3 } from 'maath/easing';
import type { PartVisibilityAction } from '../engine/partVisibility';
import { liveRigRef } from '../engine/garageLiveState';

export type BuildPartAction = PartVisibilityAction | 'move' | 'reset';

export interface BuildPartMenuState {
  partName: string;
  worldPos: [number, number, number];
  hitLocalOffset: [number, number, number];
}

setPreferredColorScheme('dark');

export const buildPartMenuSignal = signal<BuildPartMenuState | null>(null);
export const hiddenCountSignal = signal<number>(0);

export const menuDisplaySignal = computed<'flex' | 'none'>(() =>
  buildPartMenuSignal.value ? 'flex' : 'none',
);
export const menuLabelSignal = computed<string>(() =>
  (buildPartMenuSignal.value?.partName ?? '').replaceAll('_', ' '),
);
export const showAllLabelSignal = computed<string>(() =>
  hiddenCountSignal.value > 0 ? `Show All (${hiddenCountSignal.value})` : 'Show All',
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
  buildPartMenuSignal.value = { partName, worldPos, hitLocalOffset: localOffset };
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

const PIXEL_SIZE = 0.0042;
const DOCK_BG = withOpacity('#0f1219', 0.94);
const PANEL_BG = withOpacity('#171c26', 0.95);
const BORDER_HAIRLINE = withOpacity('#334155', 0.9);
const ROSE_BORDER = withOpacity('#fb7185', 0.65);
const CYAN_BORDER = withOpacity('#38bdf8', 0.75);
const SIGNAL_AMBER = '#facc15';
const INK_PRIMARY = '#f4f4f5';
const INK_DARK = '#09090b';

const _anchor = new THREE.Vector3();
const _targetPos = new THREE.Vector3();
const _toCam = new THREE.Vector3();
const _trackBox = new THREE.Box3();

interface BuildPartMenuUikitProps {
  onAction: (partName: string, action: BuildPartAction) => void;
}

/**
 * Compact 4-way click menu (`Hide / Show All | part_name | Only / Move`) with exact
 * constant-screen-pixel perspective scaling so 1 UI pixel === 1 screen pixel at any zoom.
 */
export const BuildPartMenuUikit: React.FC<BuildPartMenuUikitProps> = ({ onAction }) => {
  const groupRef = useRef<THREE.Group | null>(null);

  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.code === 'Escape') closeBuildPartMenuSignal();
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, []);

  useFrame(({ camera, size }, rawDt) => {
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
    const dist = Math.max(0.08, _toCam.length());
    _toCam.divideScalar(dist);
    // Cap toward-camera pull so close zooms never push the card into the lens.
    const pull = Math.min(0.15, dist * 0.2);
    _targetPos.copy(_anchor).addScaledVector(_toCam, pull);

    if (menuJustOpened) {
      group.position.copy(_targetPos);
      menuJustOpened = false;
    } else {
      damp3(group.position, _targetPos, 0.10, rawDt);
    }
    group.quaternion.copy(camera.quaternion);

    // Exact constant-screen-pixel scale from actual camera-to-panel distance:
    // 1 uikit pixel = 1 screen pixel at every zoom distance.
    const dPanel = Math.max(0.05, camera.position.distanceTo(group.position));
    let worldPerPx: number;
    if (camera instanceof THREE.PerspectiveCamera) {
      const fovRad = THREE.MathUtils.degToRad(camera.fov);
      worldPerPx = (2 * dPanel * Math.tan(fovRad * 0.5)) / Math.max(1, size.height);
    } else if (camera instanceof THREE.OrthographicCamera) {
      worldPerPx = (camera.top - camera.bottom) / Math.max(1e-4, camera.zoom) / Math.max(1, size.height);
    } else {
      worldPerPx = PIXEL_SIZE;
    }
    group.scale.setScalar(worldPerPx / PIXEL_SIZE);
  });

  const triggerAction = (action: BuildPartAction) => {
    const current = buildPartMenuSignal.value;
    if (!current) return;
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
        pixelSize={PIXEL_SIZE}
        depthTest={false}
        depthWrite={false}
        renderOrder={999}
      >
        <Container
          display={menuDisplaySignal}
          flexDirection="row"
          alignItems="center"
          gap={4}
          paddingX={6}
          paddingY={4}
          borderRadius={5}
          borderWidth={1}
          borderColor={BORDER_HAIRLINE}
          backgroundColor={DOCK_BG}
        >
          {/* Left: Hide / Show All */}
          <Container flexDirection="column" gap={3}>
            <Container
              paddingX={7}
              paddingY={3}
              borderRadius={3}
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
              paddingY={3}
              borderRadius={3}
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
          </Container>

          {/* Center: Part Name */}
          <Container
            paddingX={8}
            paddingY={4}
            borderRadius={3}
            backgroundColor={PANEL_BG}
            alignItems="center"
            justifyContent="center"
            cursor="pointer"
            onClick={(e) => {
              e.stopPropagation();
              closeBuildPartMenuSignal();
            }}
          >
            <Text fontSize={11} fontWeight="semi-bold" color={INK_PRIMARY}>
              {menuLabelSignal}
            </Text>
          </Container>

          {/* Right: Only / Move */}
          <Container flexDirection="column" gap={3}>
            <Container
              paddingX={7}
              paddingY={3}
              borderRadius={3}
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
              paddingX={7}
              paddingY={3}
              borderRadius={3}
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
          </Container>
        </Container>
      </Root>
    </group>
  );
};
