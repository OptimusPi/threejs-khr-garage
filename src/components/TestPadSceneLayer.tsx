import { SeatedDriver } from './SeatedDriver';
import type { BuiltBodyRig } from '../engine/seatedDriver';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { useFrame, useThree } from '@react-three/fiber';
import { Bvh, KeyboardControls, useKeyboardControls, type KeyboardControlsEntry } from '@react-three/drei';
import { damp3 } from 'maath/easing';
import { BallCollider, RigidBody } from '@react-three/rapier';
import { useButtonStore, useJoystickStore } from '@pinkaphant/ecctrl/input';
import type { EcctrlVehicleHandle, VehicleInput } from '@pinkaphant/ecctrl/vehicle';
import { Ecctrl, type EcctrlHandle, type EcctrlUserDataType } from '@pinkaphant/ecctrl';
import { computed, signal } from '@preact/signals-core';
import { Container, Text, withOpacity } from '@react-three/uikit';
import {
  DOOR_DETENT_STATE,
  DOOR_LATCH_CLOSE_TOL_RAD,
  applyClosedLatch,
  applyDoorDetentState,
  closedTargetForLimits,
  cloneKhrBundle,
  computeDoorSlamTorqueImpulse,
  disposeKhrBundle,
  isJointOpen,
  openTargetForLimits,
  type DoorDetentState,
  type JointRuntime,
  type KhrAssetBundle,
} from '@khr3/core';
import { PhysicsWorld } from '@khr3/core/react';
import { KhrVehicle, type KhrVehicleJointsHandle } from '@khr3/core/vehicle';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import type { BuiltVehicleRig } from '../engine/vehicleBuilder';
import { disposeRigBundle, rigToKhrBundle } from '../engine/rigBundle';
import {
  CAR_AMPHIBIOUS_WATER_CONFIG,
  stepVehicleWaterAndThrusters,
} from '../engine/waterPhysics';
import {
  TEST_PAD_GRAVITY,
  ZERO_STICK,
  buildTestPadMovement,
  type TestPadButton,
  type TestPadControl,
  type TestPadGravityId,
} from '../engine/testPadInput';
import { EndlessC12CityWorld, evalC12CityWaterLevel } from '../worlds/c12City/EndlessC12CityWorld';
import { SpeedwayWorld } from '../worlds/speedway/SpeedwayWorld';
import { resolveWorldSpawn, type TestWorldId } from '../worlds/speedway/worldMath';
import { KolmoStyle } from './KolmoStyle';
import { SocketGhostPreviews } from './SocketGhostPreviews';
import { TestPadObstacles } from './TestPadObstacles';

export {
  TEST_PAD_GRAVITY,
  buildTestPadMovement,
  type TestPadButton,
  type TestPadControl,
  type TestPadGravityId,
} from '../engine/testPadInput';

export const testPadKeyMap: KeyboardControlsEntry<TestPadControl>[] = [
  { name: 'forward', keys: ['KeyW', 'ArrowUp'] },
  { name: 'backward', keys: ['KeyS', 'ArrowDown'] },
  { name: 'leftward', keys: ['KeyA', 'ArrowLeft'] },
  { name: 'rightward', keys: ['KeyD', 'ArrowRight'] },
  { name: 'brake', keys: ['KeyC'] },
  { name: 'boost', keys: ['Space', 'ShiftLeft', 'ShiftRight'] },
];

export interface TestPadSceneLayerProps {
  driver?: BuiltBodyRig | null;
  rig: BuiltVehicleRig;
  nativeBundle?: KhrAssetBundle | null;
  doorsOpen: boolean;
  windowsOpen: boolean;
  fireSlugNonce: number;
  resetNonce: number;
  telemetryRef: React.RefObject<HTMLSpanElement | null>;
  gravityId?: TestPadGravityId;
  paused?: boolean;
  timeScale?: number;
  ecctrlDebug?: boolean;
  worldId?: TestWorldId;
  kolmoStyle?: boolean;
}

type FiredSlug = { id: number; pos: [number, number, number]; vel: [number, number, number] };
const camPrev = new THREE.Vector3(), camNext = new THREE.Vector3(), camOffset = new THREE.Vector3();
const slugAim = new THREE.Vector3(), slugFrom = new THREE.Vector3(), chassisQuat = new THREE.Quaternion();
const doorHandleWorld = new THREE.Vector3(), footPromptTarget = new THREE.Vector3(), footCamTarget = new THREE.Vector3();
const footOutwardDir = new THREE.Vector3();
const Y_AXIS = new THREE.Vector3(0, 1, 0);
const slugPool = 6, slugSpeed = 65;
const DOOR_ENTER_MAX_DIST = 2.8;
const DOOR_ENTRY_CLEAR_ANGLE_RAD = 0.75;
const FOOT_CAPSULE_HALF_HEIGHT = 0.36;
const FOOT_CAPSULE_RADIUS = 0.24;
const FOOT_FLOAT_HEIGHT = 0.28;
const slamTorqueScratch: [number, number, number] = [0, 0, 0];
const slugUserData = { ecctrl: { excludeRay: true, excludeVehicleRay: true } } satisfies EcctrlUserDataType;
const footUserData = { ecctrl: { excludeRay: true, excludeVehicleRay: true } } satisfies EcctrlUserDataType;

const footPromptVisibleSignal = signal(false);
const footPromptTextSignal = signal('[E] Enter Vehicle');
const footPromptDisplaySignal = computed<'flex' | 'none'>(() =>
  footPromptVisibleSignal.value ? 'flex' : 'none',
);

function getDriverDoorWorldPos(
  scene: THREE.Object3D,
  vehicle: EcctrlVehicleHandle,
  hullHalfWidthM: number,
  out: THREE.Vector3,
): THREE.Vector3 {
  const handle = scene.getObjectByName('IK_DoorHandle_FL');
  if (handle) {
    handle.updateWorldMatrix(true, false);
    return handle.getWorldPosition(out);
  }
  return out
    .copy(vehicle.currPos)
    .addScaledVector(vehicle.bodyXAxis, hullHalfWidthM + 0.95)
    .addScaledVector(vehicle.upAxis, 0.5);
}

function FootPromptUikit({
  scene,
  vehicleRef,
  halfWidth,
}: {
  scene: THREE.Object3D;
  vehicleRef: React.RefObject<EcctrlVehicleHandle | null>;
  halfWidth: number;
}) {
  const groupRef = useRef<THREE.Group>(null);
  useFrame(({ camera }, rawDt) => {
    const g = groupRef.current;
    const v = vehicleRef.current;
    if (!g || !v) return;
    if (!footPromptVisibleSignal.value) {
      g.visible = false;
      return;
    }
    g.visible = true;
    getDriverDoorWorldPos(scene, v, halfWidth, footPromptTarget);
    footPromptTarget.y += 0.48;
    if (g.position.lengthSq() === 0) g.position.copy(footPromptTarget);
    else damp3(g.position, footPromptTarget, 0.08, Math.min(rawDt, 0.05));
    g.quaternion.copy(camera.quaternion);
  });
  return (
    <group ref={groupRef} visible={false}>
      <Container
        display={footPromptDisplaySignal}
        pixelSize={0.0042}
        flexDirection="row"
        paddingX={12}
        paddingY={6}
        borderRadius={6}
        borderWidth={1}
        borderColor={withOpacity('#22d3ee', 0.72)}
        backgroundColor={withOpacity('#080e1a', 0.88)}
      >
        <Text fontSize={16} fontWeight="semi-bold" color="#e2f7ff">
          {footPromptTextSignal}
        </Text>
      </Container>
    </group>
  );
}

function PilotBody({ ecctrlRef }: { ecctrlRef: React.RefObject<EcctrlHandle | null> }) {
  const legLRef = useRef<THREE.Mesh>(null);
  const legRRef = useRef<THREE.Mesh>(null);
  const armLRef = useRef<THREE.Mesh>(null);
  const armRRef = useRef<THREE.Mesh>(null);
  const phaseRef = useRef(0);

  useFrame((_, rawDt) => {
    const dt = Math.min(rawDt, 0.05);
    const spd = ecctrlRef.current?.moveSpeed ?? 0;
    const moving = spd > 0.15;
    if (moving) phaseRef.current += dt * (4.5 + spd * 1.4);
    else phaseRef.current = 0;
    const swing = moving ? Math.sin(phaseRef.current) * Math.min(0.65, spd * 0.14) : 0;
    if (legLRef.current) legLRef.current.rotation.x = swing;
    if (legRRef.current) legRRef.current.rotation.x = -swing;
    if (armLRef.current) armLRef.current.rotation.x = -swing * 0.8;
    if (armRRef.current) armRRef.current.rotation.x = swing * 0.8;
  });

  return (
    <group position={[0, -0.05, 0]}>
      {/* Torso */}
      <mesh position={[0, 0.06, 0]} castShadow>
        <boxGeometry args={[0.34, 0.46, 0.2]} />
        <meshStandardMaterial color="#1e293b" roughness={0.55} metalness={0.25} />
      </mesh>
      {/* Helmet + visor */}
      <mesh position={[0, 0.42, 0]} castShadow>
        <sphereGeometry args={[0.15, 16, 12]} />
        <meshStandardMaterial color="#e2e8f0" roughness={0.25} metalness={0.4} />
      </mesh>
      <mesh position={[0, 0.42, 0.09]}>
        <boxGeometry args={[0.2, 0.09, 0.12]} />
        <meshStandardMaterial color="#0891b2" emissive="#06b6d4" emissiveIntensity={0.45} roughness={0.15} metalness={0.8} />
      </mesh>
      {/* Arms */}
      <mesh ref={armLRef} position={[-0.23, 0.06, 0]} castShadow>
        <boxGeometry args={[0.1, 0.4, 0.1]} />
        <meshStandardMaterial color="#334155" roughness={0.6} />
      </mesh>
      <mesh ref={armRRef} position={[0.23, 0.06, 0]} castShadow>
        <boxGeometry args={[0.1, 0.4, 0.1]} />
        <meshStandardMaterial color="#334155" roughness={0.6} />
      </mesh>
      {/* Legs */}
      <mesh ref={legLRef} position={[-0.09, -0.34, 0]} castShadow>
        <boxGeometry args={[0.12, 0.42, 0.12]} />
        <meshStandardMaterial color="#0f172a" roughness={0.7} />
      </mesh>
      <mesh ref={legRRef} position={[0.09, -0.34, 0]} castShadow>
        <boxGeometry args={[0.12, 0.42, 0.12]} />
        <meshStandardMaterial color="#0f172a" roughness={0.7} />
      </mesh>
    </group>
  );
}

function isRevoluteSideDoor(rt: JointRuntime): boolean {
  return (
    rt.kind === 'revolute' &&
    (rt.role === 'door_fl' || rt.role === 'door_fr' || rt.role === 'door_rl' || rt.role === 'door_rr')
  );
}

function findDriverDoorRuntime(j: KhrVehicleJointsHandle | null): JointRuntime | null {
  if (!j) return null;
  for (const name of j.jointNames) {
    const rt = j.getJointRuntime(name);
    if (rt && !rt.detached && rt.role === 'door_fl' && rt.limits) return rt;
  }
  return null;
}

function driveDoorToDetent(
  rt: JointRuntime,
  detent: DoorDetentState,
  detentMap: Map<string, DoorDetentState>,
  pendingSlamSet: Set<string>,
): void {
  if (rt.detached || !rt.limits) return;
  detentMap.set(rt.nodeName, detent);
  if (!isRevoluteSideDoor(rt)) {
    rt.applyTarget(detent === DOOR_DETENT_STATE.LATCHED ? closedTargetForLimits(rt.limits) : openTargetForLimits(rt.limits));
    return;
  }
  const closed = closedTargetForLimits(rt.limits);
  const wasOpen = Math.abs(rt.getCoordinate() - closed) > DOOR_LATCH_CLOSE_TOL_RAD;
  applyDoorDetentState(rt, detent);
  if (detent === DOOR_DETENT_STATE.LATCHED && wasOpen) {
    pendingSlamSet.add(rt.nodeName);
  } else {
    pendingSlamSet.delete(rt.nodeName);
  }
}

function setRolePrefixOpen(
  j: KhrVehicleJointsHandle,
  rolePrefix: string,
  open: boolean,
  detentMap: Map<string, DoorDetentState>,
  pendingSlamSet: Set<string>,
): void {
  for (const name of j.jointNames) {
    const rt = j.getJointRuntime(name);
    if (!rt || rt.detached || !rt.limits || !rt.drive || rt.drive.stiffness === undefined) continue;
    if (!rt.role?.startsWith(rolePrefix)) continue;
    if (isRevoluteSideDoor(rt)) {
      const targetDetent = open ? DOOR_DETENT_STATE.OPEN_DETENT : DOOR_DETENT_STATE.LATCHED;
      if (detentMap.get(rt.nodeName) !== targetDetent || isJointOpen(rt) !== open) {
        driveDoorToDetent(rt, targetDetent, detentMap, pendingSlamSet);
      }
    } else if (isJointOpen(rt) !== open) {
      rt.applyTarget(open ? openTargetForLimits(rt.limits) : closedTargetForLimits(rt.limits));
    }
  }
}

function cycleJointRuntimeDetent(
  rt: JointRuntime | null | undefined,
  detentMap: Map<string, DoorDetentState>,
  pendingSlamSet: Set<string>,
): void {
  if (!rt || rt.detached || !rt.limits || !rt.drive || rt.drive.stiffness === undefined) return;
  if (isRevoluteSideDoor(rt)) {
    const cur = detentMap.get(rt.nodeName) ?? (isJointOpen(rt) ? DOOR_DETENT_STATE.OPEN_DETENT : DOOR_DETENT_STATE.LATCHED);
    const next: DoorDetentState =
      cur === DOOR_DETENT_STATE.LATCHED
        ? DOOR_DETENT_STATE.AJAR_CLICK
        : cur === DOOR_DETENT_STATE.AJAR_CLICK
          ? DOOR_DETENT_STATE.OPEN_DETENT
          : DOOR_DETENT_STATE.LATCHED;
    driveDoorToDetent(rt, next, detentMap, pendingSlamSet);
    return;
  }
  const target = isJointOpen(rt) ? closedTargetForLimits(rt.limits) : openTargetForLimits(rt.limits);
  rt.applyTarget(target);
}

function toggleHitObjectJoint(
  j: KhrVehicleJointsHandle,
  hit: THREE.Object3D | null,
  detentMap: Map<string, DoorDetentState>,
  pendingSlamSet: Set<string>,
): void {
  cycleJointRuntimeDetent(j.resolveHitJoint(hit), detentMap, pendingSlamSet);
}

function TestPadSim({
  driver, rig,
  nativeBundle = null,
  doorsOpen,
  windowsOpen,
  fireSlugNonce,
  telemetryRef,
  ecctrlDebug = false,
  worldId = 'c12-city',
  kolmoStyle = false,
  paused = false,
  timeScaleRef,
}: Omit<TestPadSceneLayerProps, 'resetNonce' | 'timeScale'> & { timeScaleRef: React.RefObject<number> }) {
  const bundle = useMemo(
    () => (nativeBundle ? cloneKhrBundle(nativeBundle) : rigToKhrBundle(rig)),
    [nativeBundle, rig],
  );
  const mountedBundleRef = useRef<typeof bundle | null>(null);
  useEffect(() => {
    const isNativeClone = Boolean(nativeBundle);
    mountedBundleRef.current = bundle;
    return () => {
      if (mountedBundleRef.current === bundle) mountedBundleRef.current = null;
      queueMicrotask(() => {
        if (mountedBundleRef.current !== bundle) {
          if (isNativeClone) disposeKhrBundle(bundle);
          else disposeRigBundle(bundle);
        }
      });
    };
  }, [bundle, nativeBundle]);

  const spawn = useMemo(() => {
    if (!nativeBundle) return resolveWorldSpawn(worldId, rig.wheels);
    const khrWheels = bundle.wheels.map((w) => ({
      name: w.nodeName,
      position: [w.position[0], w.position[1], w.position[2]] as [number, number, number],
      radius: w.radius,
      width: w.width,
      travel: w.travel,
      sag: w.sag,
      steer: w.steer,
      drive: w.drive,
      brake: w.brake,
    }));
    return resolveWorldSpawn(worldId, khrWheels);
  }, [worldId, nativeBundle, bundle, rig.wheels]);

  const thrusterParentByName = useMemo(() => {
    if (!nativeBundle) return new Map(rig.thrusters.map((t) => [t.name, t.parentJointNode]));
    return new Map(
      bundle.propellers.map((p) => [p.nodeName, (p as { parentJointNode?: string }).parentJointNode]),
    );
  }, [nativeBundle, bundle.propellers, rig]);

  const isWheeledCar = bundle.wheels.length > 0;
  const hasThrusters = bundle.propellers.length > 0;

  const { cameraSpan, hullHalfHeightM, hullHalfWidthM } = useMemo(() => {
    if (!nativeBundle) {
      return {
        cameraSpan: Math.max(...rig.chassisBoxSize, 5),
        hullHalfHeightM: Math.max(0.32, rig.chassisBoxSize[1] * 0.5),
        hullHalfWidthM: Math.max(0.65, rig.chassisBoxSize[0] * 0.5),
      };
    }
    const sz = new THREE.Box3().setFromObject(bundle.scene).getSize(new THREE.Vector3());
    return {
      cameraSpan: Math.max(sz.x, sz.y, sz.z, 5),
      hullHalfHeightM: Math.max(0.32, sz.y * 0.5),
      hullHalfWidthM: Math.max(0.65, sz.x * 0.5),
    };
  }, [nativeBundle, bundle.scene, rig.chassisBoxSize]);

  const { camera, controls } = useThree();
  const [, getKeys] = useKeyboardControls<TestPadControl>();
  const vehicle = useRef<EcctrlVehicleHandle>(null);
  const joints = useRef<KhrVehicleJointsHandle>(null);
  const ecctrlRef = useRef<EcctrlHandle>(null);
  const [controlMode, setControlMode] = useState<'drive' | 'foot'>('drive');
  const [footSpawn] = useState<[number, number, number]>(() => [
    spawn.position[0] + hullHalfWidthM + 1.1,
    spawn.position[1] + 1.2,
    spawn.position[2],
  ]);
  const nearDoorRef = useRef(false);
  const boardingPendingRef = useRef(false);
  const doorDetentMapRef = useRef(new Map<string, DoorDetentState>());
  const pendingSlamSetRef = useRef(new Set<string>());
  const autoCloseTimerRef = useRef<number | null>(null);
  const footKeysRef = useRef({ run: false, jump: false });
  const doorsApplied = useRef(false);
  const windowsApplied = useRef(false);
  const actuationInitialized = useRef(false);
  const [firedSlugs, setFiredSlugs] = useState<FiredSlug[]>([]);
  const follow = useRef<THREE.Vector3 | null>(null);
  const hudClock = useRef(0);
  const submergedRef = useRef(0);
  const joyScratchRef = useRef({ x: 0, y: 0 });
  const movementScratchRef = useRef<VehicleInput>({
    forward: false,
    backward: false,
    steerLeft: false,
    steerRight: false,
    brake: false,
    throttle: 0,
    boost: false,
    throttleUp: false,
    throttleDown: false,
    joystickL: joyScratchRef.current,
    joystickR: ZERO_STICK,
  });
  const hoveredPartRef = useRef<string | null>(null);

  useEffect(() => {
    if (fireSlugNonce <= 0) return;
    const v = vehicle.current, j = joints.current;
    if (!v?.body || !j) return;
    const intact = j.jointNames.filter((n) => !j.getJointRuntime(n)?.detached);
    const t = (intact.length ? j.getBody(intact[fireSlugNonce % intact.length]!) : null)?.translation() ?? v.body.translation();
    const q = v.body.rotation();
    slugAim.set(t.x, t.y, t.z);
    slugFrom.set(fireSlugNonce % 2 ? -6.8 : 6.8, 2.4, 5.2).applyQuaternion(chassisQuat.set(q.x, q.y, q.z, q.w)).add(slugAim);
    const vel = slugAim.sub(slugFrom).setLength(slugSpeed);
    setFiredSlugs((prev) => [
      ...prev.slice(-(slugPool - 1)),
      { id: fireSlugNonce, pos: [slugFrom.x, slugFrom.y, slugFrom.z], vel: [vel.x, vel.y, vel.z] },
    ]);
  }, [fireSlugNonce]);

  const completeSeatBoarding = (j: KhrVehicleJointsHandle | null) => {
    const ec = ecctrlRef.current;
    if (ec) {
      ec.resetMovement();
      if (ec.body) {
        ec.body.setLinvel({ x: 0, y: 0, z: 0 }, false);
        ec.body.setAngvel({ x: 0, y: 0, z: 0 }, false);
        ec.body.setEnabled(false);
      }
    }
    boardingPendingRef.current = false;
    nearDoorRef.current = false;
    footPromptVisibleSignal.value = false;
    setControlMode('drive');

    if (j) {
      if (autoCloseTimerRef.current !== null) window.clearTimeout(autoCloseTimerRef.current);
      autoCloseTimerRef.current = window.setTimeout(() => {
        autoCloseTimerRef.current = null;
        if (joints.current && !doorsApplied.current) {
          setRolePrefixOpen(joints.current, 'door_fl', false, doorDetentMapRef.current, pendingSlamSetRef.current);
        }
      }, 480);
    }
  };

  const syncActuation = () => {
    const j = joints.current;
    if (!j) return;
    if (doorsApplied.current !== doorsOpen) {
      doorsApplied.current = doorsOpen;
      for (const role of ['door_fl', 'door_fr', 'door_rl', 'door_rr', 'hood', 'trunk', 'tailgate', 'moonroof']) {
        setRolePrefixOpen(j, role, doorsOpen, doorDetentMapRef.current, pendingSlamSetRef.current);
      }
    }
    if (windowsApplied.current !== windowsOpen) {
      windowsApplied.current = windowsOpen;
      setRolePrefixOpen(j, 'glass', windowsOpen, doorDetentMapRef.current, pendingSlamSetRef.current);
    }
  };

  useEffect(syncActuation, [doorsOpen, windowsOpen]);

  useEffect(() => {
    return () => {
      footPromptVisibleSignal.value = false;
      if (autoCloseTimerRef.current !== null) {
        window.clearTimeout(autoCloseTimerRef.current);
        autoCloseTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    const isEditable = (target: EventTarget | null) =>
      target instanceof HTMLElement &&
      (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable);

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') footKeysRef.current.run = true;
      if (e.code === 'Space') footKeysRef.current.jump = true;
      if (e.code !== 'KeyE' || e.repeat || isEditable(e.target)) return;

      const v = vehicle.current;
      const j = joints.current;
      if (!v) return;

      if (controlMode === 'drive') {
        if (autoCloseTimerRef.current !== null) {
          window.clearTimeout(autoCloseTimerRef.current);
          autoCloseTimerRef.current = null;
        }
        boardingPendingRef.current = false;
        if (j) setRolePrefixOpen(j, 'door_fl', true, doorDetentMapRef.current, pendingSlamSetRef.current);
        getDriverDoorWorldPos(bundle.scene, v, hullHalfWidthM, doorHandleWorld);
        footOutwardDir.subVectors(doorHandleWorld, v.currPos).setY(0);
        if (footOutwardDir.lengthSq() > 1e-4) footOutwardDir.normalize();
        else footOutwardDir.copy(v.bodyXAxis).setY(0).normalize();
        doorHandleWorld.addScaledVector(footOutwardDir, 0.65);
        const spawnY = Math.max(
          doorHandleWorld.y,
          v.currPos.y - hullHalfHeightM + FOOT_CAPSULE_HALF_HEIGHT + FOOT_FLOAT_HEIGHT + 0.25,
        );
        const ec = ecctrlRef.current;
        if (ec?.body) {
          ec.resetMovement();
          ec.body.setEnabled(true);
          ec.body.setTranslation({ x: doorHandleWorld.x, y: spawnY, z: doorHandleWorld.z }, true);
          const lv = v.body ? v.body.linvel() : { x: 0, y: 0, z: 0 };
          ec.body.setLinvel({ x: lv.x, y: lv.y, z: lv.z }, true);
          ec.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
        }
        footPromptVisibleSignal.value = false;
        setControlMode('foot');
        return;
      }

      const ec = ecctrlRef.current;
      if (!ec) return;
      getDriverDoorWorldPos(bundle.scene, v, hullHalfWidthM, doorHandleWorld);
      const canEnter = nearDoorRef.current || ec.currPos.distanceTo(doorHandleWorld) <= DOOR_ENTER_MAX_DIST;
      if (!canEnter) return;

      const driverDoor = findDriverDoorRuntime(j);
      if (driverDoor && driverDoor.limits) {
        const closed = closedTargetForLimits(driverDoor.limits);
        const maxOpenSpan = Math.abs(openTargetForLimits(driverDoor.limits) - closed);
        const reqClearAngle = Math.min(DOOR_ENTRY_CLEAR_ANGLE_RAD, maxOpenSpan * 0.72);
        const curOpenSpan = Math.abs(driverDoor.getCoordinate() - closed);
        if (curOpenSpan < reqClearAngle) {
          // Physical clearance gate: unlatch and swing `door_fl` open past 0.75 rad before seating pilot
          driveDoorToDetent(driverDoor, DOOR_DETENT_STATE.OPEN_DETENT, doorDetentMapRef.current, pendingSlamSetRef.current);
          boardingPendingRef.current = true;
          footPromptTextSignal.value = 'Opening Door...';
          return;
        }
      }

      completeSeatBoarding(j);
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') footKeysRef.current.run = false;
      if (e.code === 'Space') footKeysRef.current.jump = false;
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [controlMode, bundle.scene, hullHalfWidthM, hullHalfHeightM]);

  useFrame((_, rawDt) => {
    const dt = Math.min(rawDt, 0.05);
    const v = vehicle.current, j = joints.current;
    if (!v?.body || !j) return;
    for (const side of ['l', 'r']) {
      const carrier = j.getJointRuntime('slide_carrier_' + side);
      const slider = j.getJointRuntime('door_slide_' + side);
      if (!carrier?.limits || !slider?.limits || carrier.detached || slider.detached) continue;
      const out = carrier.limits[1];
      const rear = slider.limits[1];
      const carrierTarget = doorsOpen || slider.getCoordinate() > 0.015 ? out : 0;
      const sliderTarget = doorsOpen && carrier.getCoordinate() >= out - 0.015 ? rear : 0;
      if (carrier.positionTarget !== carrierTarget) carrier.applyTarget(carrierTarget);
      if (slider.positionTarget !== sliderTarget) slider.applyTarget(sliderTarget);
    }
    if (!actuationInitialized.current) {
      actuationInitialized.current = true;
      syncActuation();
    }

    const simDt = !paused && rawDt > 0 ? Math.min(rawDt, 1 / 30) * Math.max(0, timeScaleRef.current) : 0;

    if (isWheeledCar) {
      const waterSurfaceY =
        worldId === 'c12-city' ? evalC12CityWaterLevel(v.currPos.x, v.currPos.z) : null;
      const ws = stepVehicleWaterAndThrusters(
        v,
        j,
        thrusterParentByName,
        waterSurfaceY,
        hullHalfHeightM,
        simDt,
      );
      submergedRef.current = ws.submergedFraction;
    }

    const keyState = getKeys();
    const stick = useJoystickStore.getState().joysticks.default ?? ZERO_STICK;
    const buttons = useButtonStore.getState().buttons as Partial<Record<TestPadButton, boolean>>;
    const ec = ecctrlRef.current;

    // Poll pending door-slam striker arrivals: engage rigid `[closed, closed]` latch + fire chassis roll impulse on contact!
    if (pendingSlamSetRef.current.size > 0) {
      for (const slamName of Array.from(pendingSlamSetRef.current)) {
        const rt = j.getJointRuntime(slamName);
        if (!rt || rt.detached || !rt.limits) {
          pendingSlamSetRef.current.delete(slamName);
          continue;
        }
        const closed = closedTargetForLimits(rt.limits);
        if (Math.abs(rt.getCoordinate() - closed) <= DOOR_LATCH_CLOSE_TOL_RAD) {
          pendingSlamSetRef.current.delete(slamName);
          rt.unlatched = false;
          rt.positionTarget = closed;
          applyClosedLatch(rt);
          const sideSign: 1 | -1 = rt.role === 'door_fr' || rt.role === 'door_rr' ? -1 : 1;
          computeDoorSlamTorqueImpulse(
            sideSign,
            bundle.totalDynamicMass || 1400,
            [v.bodyZAxis.x, v.bodyZAxis.y, v.bodyZAxis.z],
            slamTorqueScratch,
          );
          v.body.applyTorqueImpulse(
            { x: slamTorqueScratch[0], y: slamTorqueScratch[1], z: slamTorqueScratch[2] },
            true,
          );
        }
      }
    }

    if (controlMode === 'foot') {
      v.resetMovement();
      if (ec?.body && !ec.body.isEnabled()) {
        ec.body.setEnabled(true);
      }
      getDriverDoorWorldPos(bundle.scene, v, hullHalfWidthM, doorHandleWorld);
      const near = ec ? ec.currPos.distanceTo(doorHandleWorld) <= DOOR_ENTER_MAX_DIST : false;
      nearDoorRef.current = near;
      footPromptVisibleSignal.value = near;
      const driverDoor = findDriverDoorRuntime(j);
      const reqClearAngle =
        driverDoor && driverDoor.limits
          ? Math.min(
              DOOR_ENTRY_CLEAR_ANGLE_RAD,
              Math.abs(openTargetForLimits(driverDoor.limits) - closedTargetForLimits(driverDoor.limits)) * 0.72,
            )
          : 0;
      const curOpenSpan =
        driverDoor && driverDoor.limits
          ? Math.abs(driverDoor.getCoordinate() - closedTargetForLimits(driverDoor.limits))
          : Infinity;

      if (boardingPendingRef.current) {
        if (!near) {
          boardingPendingRef.current = false;
        } else if (curOpenSpan >= reqClearAngle) {
          completeSeatBoarding(j);
          return;
        }
      }
      if (!boardingPendingRef.current) {
        footPromptTextSignal.value = curOpenSpan >= reqClearAngle ? '[E] Climb Into Driver Seat' : '[E] Open Door & Enter';
      }
      if (ec) {
        ec.setMovement({
          forward: keyState.forward,
          backward: keyState.backward,
          leftward: keyState.leftward,
          rightward: keyState.rightward,
          joystick: stick,
          run: footKeysRef.current.run || Boolean(buttons.boost),
          jump: footKeysRef.current.jump,
        });
        footCamTarget.copy(ec.currPos);
        footCamTarget.y += 0.45;
      } else {
        footCamTarget.copy(v.currPos);
      }
    } else {
      if (ec?.body && ec.body.isEnabled()) {
        ec.resetMovement();
        ec.body.setLinvel({ x: 0, y: 0, z: 0 }, false);
        ec.body.setAngvel({ x: 0, y: 0, z: 0 }, false);
        ec.body.setEnabled(false);
      }
      nearDoorRef.current = false;
      footPromptVisibleSignal.value = false;
      v.setMovement(
        buildTestPadMovement(
          keyState,
          stick,
          buttons,
          isWheeledCar,
          hasThrusters,
          submergedRef.current,
          joyScratchRef.current,
          movementScratchRef.current,
        ),
      );
      footCamTarget.copy(v.currPos);
    }

    if (!follow.current) {
      const dist = cameraSpan * 1.12 + 3;
      follow.current = new THREE.Vector3(footCamTarget.x, footCamTarget.y, footCamTarget.z);
      camOffset.set(-dist * 0.26, dist * 0.38, -dist * 1.05).applyAxisAngle(Y_AXIS, spawn.yaw);
      camera.position.copy(follow.current).add(camOffset);
    }
    camPrev.copy(follow.current);
    damp3(follow.current, camNext.copy(footCamTarget), 0.1, rawDt);
    camera.position.add(camPrev.subVectors(follow.current, camPrev));
    const orbit = controls as OrbitControlsImpl | null;
    if (orbit) {
      orbit.target.copy(follow.current);
      orbit.update();
    }

    hudClock.current += dt;
    const hud = telemetryRef.current;
    if (hud && hudClock.current >= 0.08) {
      hudClock.current = 0;
      const spd = v.currLinVel.length();
      let thrustN = 0;
      for (const p of v.propellersInfo.values()) thrustN += (p.current.maxThrust ?? 0) * p.current.finalThrottle;
      const intact = j.jointNames.filter((n) => !j.getJointRuntime(n)?.detached).length;
      const wetTag = submergedRef.current > 0.03 ? ` · WET ${Math.round(submergedRef.current * 100)}%` : '';
      if (controlMode === 'foot') {
        const footSpd = ec?.moveSpeed ?? 0;
        const groundTag = ec ? (ec.isOnGround ? ' · GND' : ' · AIR') : '';
        hud.textContent = `ON FOOT · ${footSpd.toFixed(1)} m/s${groundTag} · ${intact}/${j.jointNames.length} joints${wetTag}`;
      } else {
        hud.textContent = `${spd.toFixed(1)} m/s · ${bundle.wheels.length ? `${Math.round(v.engineRPM)} RPM G${v.gearIndex + 1} · ` : ''}${(thrustN / 1000).toFixed(1)} kN · ${intact}/${j.jointNames.length} joints${wetTag}`;
      }
    }
  });

  return (
    <>
      {worldId === 'c12-city' ? (
        <EndlessC12CityWorld vehicleRef={vehicle} />
      ) : worldId === 'pad' ? (
        <TestPadObstacles />
      ) : (
        <SpeedwayWorld paused={paused} timeScale={timeScaleRef} />
      )}
      <Bvh firstHitOnly>
        <group
          onClick={(e) => {
            e.stopPropagation();
            if (joints.current) {
              toggleHitObjectJoint(joints.current, e.object, doorDetentMapRef.current, pendingSlamSetRef.current);
            }
          }}
          onPointerOver={(e) => { hoveredPartRef.current = e.object.name || null; }}
          onPointerOut={() => { hoveredPartRef.current = null; }}
        >
          {driver && controlMode === 'drive' && <SeatedDriver body={driver} vehicle={bundle.scene} />}
          <KolmoStyle root={bundle.scene} enabled={kolmoStyle} />
          <KhrVehicle
            ref={vehicle}
            jointsRef={joints}
            bundle={bundle}
            position={spawn.position}
            rotation={spawn.rotation}
            waterConfig={isWheeledCar ? CAR_AMPHIBIOUS_WATER_CONFIG : undefined}
            wheelConfig={{ debug: ecctrlDebug, debuggerArrowScale: 0.02 }}
            propellerConfig={{ debug: ecctrlDebug }}
          />
          <SocketGhostPreviews
            scene={bundle.scene}
            jointsRef={joints}
            vehicleRef={vehicle}
            hoveredPartRef={hoveredPartRef}
          />
        </group>
      </Bvh>
      <FootPromptUikit scene={bundle.scene} vehicleRef={vehicle} halfWidth={hullHalfWidthM} />
      <Ecctrl
        ref={ecctrlRef}
        enable={controlMode === 'foot'}
        position={footSpawn}
        capsuleHalfHeight={FOOT_CAPSULE_HALF_HEIGHT}
        capsuleRadius={FOOT_CAPSULE_RADIUS}
        floatHeight={FOOT_FLOAT_HEIGHT}
        density={150}
        springK={5000}
        dampingC={650}
        autoBalanceSpringK={40}
        autoBalanceDampingC={2.5}
        autoBalanceSpringOnY={6}
        autoBalanceDampingOnY={0.6}
        maxWalkVel={3.2}
        maxRunVel={6.8}
        jumpVel={5.5}
        enableToggleRun={false}
        userData={footUserData}
      >
        <group visible={controlMode === 'foot'}>
          <PilotBody ecctrlRef={ecctrlRef} />
        </group>
      </Ecctrl>
      {firedSlugs.map((s) => (
        <RigidBody key={s.id} type="dynamic" colliders={false} ccd position={s.pos} linearVelocity={s.vel} userData={slugUserData}>
          <BallCollider args={[0.22]} mass={95} restitution={0.45} friction={0.4} />
          <mesh castShadow>
            <octahedronGeometry args={[0.24, 1]} />
            <meshStandardMaterial color="#22d3ee" emissive="#06b6d4" emissiveIntensity={2.4} flatShading />
          </mesh>
        </RigidBody>
      ))}
    </>
  );
}

export default function TestPadSceneLayer({ rig, nativeBundle = null, resetNonce, gravityId = 'earth', paused = false, timeScale = 1, worldId = 'c12-city', ...sim }: TestPadSceneLayerProps) {
  const timeScaleRef = useRef(timeScale);
  timeScaleRef.current = timeScale;
  const worldKey = `${nativeBundle ? `khr_${nativeBundle.scene.uuid}` : rig.root.uuid}_${worldId}_${resetNonce}`;
  return (
    <KeyboardControls map={testPadKeyMap}>
      <PhysicsWorld key={worldKey} gravity={[0, TEST_PAD_GRAVITY[gravityId], 0]} paused={paused} timeScale={timeScaleRef}>
        <TestPadSim rig={rig} nativeBundle={nativeBundle} worldId={worldId} paused={paused} timeScaleRef={timeScaleRef} {...sim} />
      </PhysicsWorld>
    </KeyboardControls>
  );
}
