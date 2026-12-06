import React, { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { useFrame } from '@react-three/fiber';
import { damp } from 'maath/easing';
import type { KhrVehicleJointsHandle } from '@khr3/core/vehicle';
import type { EcctrlVehicleHandle } from '@pinkaphant/ecctrl/vehicle';

export interface SocketGhostSlot {
  socketName: string;
  partName: string;
  localPos: [number, number, number];
  size: [number, number, number];
}

const SOCKET_TO_PART: Record<string, string> = {
  Socket_Engine: 'engine',
  Socket_Radiator: 'radiator',
  Socket_Fender_FL: 'fender_fl',
  Socket_Fender_FR: 'fender_fr',
  Socket_Bumper_Front: 'bumper_front',
  Socket_Bumper_Rear: 'bumper_rear',
  Socket_Headlight_FL: 'headlight_fl',
  Socket_Headlight_FR: 'headlight_fr',
  Socket_Taillight_RL: 'taillight_rl',
  Socket_Taillight_RR: 'taillight_rr',
  Socket_Exhaust_L: 'exhaust_l',
  Socket_Exhaust_R: 'exhaust_r',
};

const _tmpBox = new THREE.Box3();
const _tmpSize = new THREE.Vector3();
const _tmpPos = new THREE.Vector3();
const _tmpQuat = new THREE.Quaternion();
const _worldPos = new THREE.Vector3();

export function collectSocketGhostSlots(scene: THREE.Object3D): SocketGhostSlot[] {
  scene.updateMatrixWorld(true);
  const chassis = scene.getObjectByName('Chassis') ?? scene;
  const chassisInv = new THREE.Matrix4().copy(chassis.matrixWorld).invert();
  const slots: SocketGhostSlot[] = [];

  scene.traverse((obj) => {
    if (!obj.name.startsWith('Socket_')) return;
    const partName = SOCKET_TO_PART[obj.name] ?? obj.name.slice('Socket_'.length).toLowerCase();
    const partObj = scene.getObjectByName(partName);
    let size: [number, number, number] = [0.28, 0.2, 0.28];
    if (partObj) {
      _tmpBox.setFromObject(partObj);
      if (!_tmpBox.isEmpty()) {
        _tmpBox.getSize(_tmpSize);
        size = [
          Math.max(0.08, _tmpSize.x),
          Math.max(0.08, _tmpSize.y),
          Math.max(0.08, _tmpSize.z),
        ];
      }
    }
    obj.getWorldPosition(_tmpPos).applyMatrix4(chassisInv);
    slots.push({
      socketName: obj.name,
      partName,
      localPos: [_tmpPos.x, _tmpPos.y, _tmpPos.z],
      size,
    });
  });

  return slots;
}

interface SocketGhostPreviewsProps {
  scene: THREE.Object3D;
  jointsRef?: React.RefObject<KhrVehicleJointsHandle | null>;
  vehicleRef?: React.RefObject<EcctrlVehicleHandle | null>;
  hoveredPartRef?: React.RefObject<string | null>;
  activePartName?: string | null;
  partOffsets?: Readonly<Record<string, [number, number, number]>>;
}

export const SocketGhostPreviews: React.FC<SocketGhostPreviewsProps> = ({
  scene,
  jointsRef,
  vehicleRef,
  hoveredPartRef,
  activePartName = null,
  partOffsets,
}) => {
  const slots = useMemo(() => collectSocketGhostSlots(scene), [scene]);
  const meshRefs = useRef<(THREE.Mesh | null)[]>([]);
  const scaleRefs = useRef<number[]>([]);
  const mat = useMemo(
    () =>
      new THREE.MeshBasicMaterial({
        color: '#38bdf8',
        opacity: 0.20,
        transparent: true,
        depthWrite: false,
      }),
    [],
  );
  useEffect(() => () => mat.dispose(), [mat]);

  useFrame((_, rawDt) => {
    const dt = Math.min(rawDt, 0.05);
    const j = jointsRef?.current ?? null;
    const v = vehicleRef?.current ?? null;
    const hovered = hoveredPartRef?.current ?? null;

    if (v?.body) {
      const t = v.body.translation();
      const q = v.body.rotation();
      _tmpPos.set(t.x, t.y, t.z);
      _tmpQuat.set(q.x, q.y, q.z, q.w);
    } else {
      const chassis = scene.getObjectByName('Chassis') ?? scene;
      chassis.getWorldPosition(_tmpPos);
      chassis.getWorldQuaternion(_tmpQuat);
    }

    for (let i = 0; i < slots.length; i++) {
      const slot = slots[i]!;
      const mesh = meshRefs.current[i];
      if (!mesh) continue;

      const rt = j ? j.getJointRuntime(slot.partName) : null;
      const isDetached = Boolean(rt?.detached);
      const off = partOffsets?.[slot.partName];
      const isOffset = Boolean(off && (Math.abs(off[0]) > 0.01 || Math.abs(off[1]) > 0.01 || Math.abs(off[2]) > 0.01));
      const isHoveredOrActive = hovered === slot.partName || hovered === slot.socketName || activePartName === slot.partName;
      const wantVisible = isDetached || isOffset || (activePartName !== null && isHoveredOrActive);

      const cur = scaleRefs.current[i] ?? 0;
      const nextObj = { s: cur };
      damp(nextObj, 's', wantVisible ? 1 : 0, 0.12, dt);
      scaleRefs.current[i] = nextObj.s;

      if (nextObj.s < 0.02) {
        mesh.visible = false;
        continue;
      }

      mesh.visible = true;
      _worldPos.set(slot.localPos[0], slot.localPos[1], slot.localPos[2]).applyQuaternion(_tmpQuat).add(_tmpPos);
      mesh.position.copy(_worldPos);
      mesh.quaternion.copy(_tmpQuat);
      mesh.scale.setScalar(nextObj.s);
    }
  });

  if (slots.length === 0) return null;

  return (
    <group name="SocketGhostPreviews">
      {slots.map((slot, i) => (
        <mesh
          key={slot.socketName}
          ref={(el) => {
            meshRefs.current[i] = el;
          }}
          name={`Ghost_${slot.socketName}`}
          visible={false}
          material={mat}
          raycast={() => {}}
          renderOrder={12}
        >
          <boxGeometry args={slot.size} />
        </mesh>
      ))}
    </group>
  );
};
