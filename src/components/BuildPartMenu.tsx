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
import { batch, computed, signal } from '@preact/signals-core';
import type { PartVisibilityAction } from '../engine/partVisibility';

export type BuildPartAction = PartVisibilityAction | 'move';

export interface BuildPartMenuState {
  partName: string;
  worldPos: [number, number, number];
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
  hiddenCountSignal.value > 0 ? `Show all (${hiddenCountSignal.value})` : 'Show all',
);

export function openBuildPartMenuSignal(partName: string, worldPos: [number, number, number]): void {
  buildPartMenuSignal.value = { partName, worldPos };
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

const DOCK_BG = withOpacity('#111215', 0.94);
const BORDER_HAIRLINE = withOpacity('#3f3f46', 0.9);
const ROSE_BORDER = withOpacity('#fb7185', 0.65);
const CYAN_BORDER = withOpacity('#22d3ee', 0.7);
const SIGNAL_AMBER = '#facc15';
const INK_PRIMARY = '#f4f4f5';
const INK_DARK = '#09090b';

const _anchor = new THREE.Vector3();
const _toCam = new THREE.Vector3();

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

  useFrame(({ camera }) => {
    const group = groupRef.current;
    if (!group) return;
    const state = buildPartMenuSignal.value;
    if (!state) return;
    _anchor.set(state.worldPos[0], state.worldPos[1], state.worldPos[2]);
    _toCam.copy(camera.position).sub(_anchor).normalize();
    group.position.copy(_anchor).addScaledVector(_toCam, 0.35);
    group.quaternion.copy(camera.quaternion);
    const dist = camera.position.distanceTo(_anchor);
    const s = THREE.MathUtils.clamp(dist * 0.16, 0.5, 2.4);
    group.scale.setScalar(s);
  });

  const trigger = (action: BuildPartAction) => {
    const current = buildPartMenuSignal.value;
    if (!current) return;
    batch(() => {
      closeBuildPartMenuSignal();
    });
    onAction(current.partName, action);
  };

  return (
    <group ref={groupRef} renderOrder={999}>
      <Root
        pixelSize={0.0045}
        depthTest={false}
        depthWrite={false}
        renderOrder={999}
      >
        <Container
          display={menuDisplaySignal}
          flexDirection="column"
          alignItems="center"
          gap={8}
        >
          {/* Top: Hide */}
          <Container
            paddingX={12}
            paddingY={6}
            borderRadius={4}
            borderWidth={1}
            borderColor={ROSE_BORDER}
            backgroundColor={DOCK_BG}
            hover={{ backgroundColor: withOpacity('#4c0519', 0.94) }}
            cursor="pointer"
            onClick={(e) => {
              e.stopPropagation();
              trigger('hide');
            }}
          >
            <Text fontSize={13} fontWeight="semi-bold" color="#fecdd3">
              Hide
            </Text>
          </Container>

          {/* Middle row: Show all | part badge | Only */}
          <Container flexDirection="row" alignItems="center" gap={8}>
            <Container
              paddingX={10}
              paddingY={6}
              borderRadius={4}
              borderWidth={1}
              borderColor={BORDER_HAIRLINE}
              backgroundColor={DOCK_BG}
              hover={{ backgroundColor: withOpacity('#27272a', 0.95) }}
              cursor="pointer"
              onClick={(e) => {
                e.stopPropagation();
                trigger('show-all');
              }}
            >
              <Text fontSize={13} fontWeight="semi-bold" color={INK_PRIMARY}>
                {showAllLabelSignal}
              </Text>
            </Container>

            <Container
              flexDirection="row"
              alignItems="center"
              gap={6}
              paddingX={10}
              paddingY={5}
              borderRadius={4}
              borderWidth={1}
              borderColor={BORDER_HAIRLINE}
              backgroundColor={DOCK_BG}
            >
              <Container width={6} height={6} borderRadius={2} backgroundColor={SIGNAL_AMBER} />
              <Text fontSize={12} color={INK_PRIMARY}>
                {menuLabelSignal}
              </Text>
              <Container
                paddingX={4}
                paddingY={1}
                borderRadius={3}
                hover={{ backgroundColor: withOpacity('#27272a', 0.95) }}
                cursor="pointer"
                onClick={(e) => {
                  e.stopPropagation();
                  closeBuildPartMenuSignal();
                }}
              >
                <Text fontSize={12} color="#a1a1aa">
                  x
                </Text>
              </Container>
            </Container>

            <Container
              paddingX={12}
              paddingY={6}
              borderRadius={4}
              borderWidth={1}
              borderColor="#fde047"
              backgroundColor={SIGNAL_AMBER}
              hover={{ backgroundColor: '#fde047' }}
              cursor="pointer"
              onClick={(e) => {
                e.stopPropagation();
                trigger('isolate');
              }}
            >
              <Text fontSize={13} fontWeight="semi-bold" color={INK_DARK}>
                Only
              </Text>
            </Container>
          </Container>

          {/* Bottom: Move */}
          <Container
            paddingX={12}
            paddingY={6}
            borderRadius={4}
            borderWidth={1}
            borderColor={CYAN_BORDER}
            backgroundColor={DOCK_BG}
            hover={{ backgroundColor: withOpacity('#164e63', 0.94) }}
            cursor="pointer"
            onClick={(e) => {
              e.stopPropagation();
              trigger('move');
            }}
          >
            <Text fontSize={13} fontWeight="semi-bold" color="#a5f3fc">
              Move
            </Text>
          </Container>
        </Container>
      </Root>
    </group>
  );
};
