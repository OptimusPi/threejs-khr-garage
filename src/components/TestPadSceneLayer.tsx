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
import type { EcctrlUserDataType } from '@pinkaphant/ecctrl';
import { PhysicsWorld, cloneKhrBundle, disposeKhrBundle, type KhrAssetBundle } from '@khr3/core';
import { KhrVehicle, type KhrVehicleJointsHandle } from '@khr3/core/vehicle';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import type { BuiltVehicleRig } from '../engine/vehicleBuilder';
import { disposeRigBundle, rigToKhrBundle } from '../engine/rigBundle';
import {
  CAR_AMPHIBIOUS_WATER_CONFIG,
  resolveCarThrusterCommand,
  stepVehicleWaterAndThrusters,
} from '../engine/waterPhysics';
import { EndlessC12CityWorld, evalC12CityWaterLevel } from '../worlds/c12City/EndlessC12CityWorld';
import { SpeedwayWorld } from '../worlds/speedway/SpeedwayWorld';
import { resolveWorldSpawn, type TestWorldId } from '../worlds/speedway/worldMath';
import { KolmoStyle } from './KolmoStyle';
import { SocketGhostPreviews } from './SocketGhostPreviews';
import { TestPadObstacles } from './TestPadObstacles';

export type TestPadButton = 'brake' | 'boost';
export type TestPadControl = 'forward' | 'backward' | 'leftward' | 'rightward' | TestPadButton;
export type TestPadGravityId = 'earth' | 'moon' | 'mars' | 'zero';
export const TEST_PAD_GRAVITY: Record<TestPadGravityId, number> = { earth: -9.81, moon: -1.62, mars: -3.72, zero: 0 };

export const testPadKeyMap: KeyboardControlsEntry<TestPadControl>[] = [
  { name: 'forward', keys: ['KeyW', 'ArrowUp'] },
  { name: 'backward', keys: ['KeyS', 'ArrowDown'] },
  { name: 'leftward', keys: ['KeyA', 'ArrowLeft'] },
  { name: 'rightward', keys: ['KeyD', 'ArrowRight'] },
  { name: 'brake', keys: ['KeyC'] },
  { name: 'boost', keys: ['Space', 'ShiftLeft', 'ShiftRight'] },
];

const ZERO_STICK = { x: 0, y: 0 };
const _stickScratch = { x: 0, y: 0 };

function deadzoneStick(
  x: number,
  y: number,
  out: { x: number; y: number },
  dz = 0.08,
): { x: number; y: number } {
  const r = Math.hypot(x, y);
  if (r <= dz) {
    out.x = 0;
    out.y = 0;
    return out;
  }
  const s = (Math.min(1, r) - dz) / ((1 - dz) * r);
  out.x = x * s;
  out.y = y * s;
  return out;
}

export function buildTestPadMovement(
  keys: Record<TestPadControl, boolean>,
  stick: { x: number; y: number } = ZERO_STICK,
  buttons: Partial<Record<TestPadButton, boolean>> = {},
  isWheeledCar = true,
  hasThrusters = false,
  submergedFraction = 0,
  joyOut: { x: number; y: number } = { x: 0, y: 0 },
): VehicleInput {
  const j = deadzoneStick(stick.x, stick.y, _stickScratch);
  const boostActive = keys.boost || Boolean(buttons.boost);
  const brake = (keys.brake || Boolean(buttons.brake)) && !(isWheeledCar && hasThrusters && boostActive);
  const forward = keys.forward || j.y > 0.12;
  const backward = keys.backward || j.y < -0.12;
  joyOut.x = j.x;
  joyOut.y = 0;

  if (!isWheeledCar) {
    // Pure rotorcraft / drone (no wheels)
    return {
      forward,
      backward,
      steerLeft: keys.leftward,
      steerRight: keys.rightward,
      brake,
      throttleUp: boostActive || forward,
      throttleDown: backward,
      joystickL: joyOut,
      joystickR: ZERO_STICK,
    };
  }

  const driveSign = (forward ? 1 : 0) - (backward ? 1 : 0);
  const thrusterCmd = resolveCarThrusterCommand(
    driveSign,
    boostActive,
    submergedFraction,
    hasThrusters,
  );

  return {
    forward,
    backward,
    steerLeft: keys.leftward,
    steerRight: keys.rightward,
    brake,
    throttle: thrusterCmd.throttle,
    boost: thrusterCmd.boost,
    throttleUp: false,
    throttleDown: false,
    joystickL: joyOut,
    joystickR: ZERO_STICK,
  };
}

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
const Y_AXIS = new THREE.Vector3(0, 1, 0);
const slugPool = 6, slugSpeed = 65;
const slugUserData = { ecctrl: { excludeVehicleRay: true } } satisfies EcctrlUserDataType;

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

  const { cameraSpan, hullHalfHeightM } = useMemo(() => {
    if (!nativeBundle) {
      return {
        cameraSpan: Math.max(...rig.chassisBoxSize, 5),
        hullHalfHeightM: Math.max(0.32, rig.chassisBoxSize[1] * 0.5),
      };
    }
    const sz = new THREE.Box3().setFromObject(bundle.scene).getSize(new THREE.Vector3());
    return {
      cameraSpan: Math.max(sz.x, sz.y, sz.z, 5),
      hullHalfHeightM: Math.max(0.32, sz.y * 0.5),
    };
  }, [nativeBundle, bundle.scene, rig.chassisBoxSize]);

  const { camera, controls } = useThree();
  const [, getKeys] = useKeyboardControls<TestPadControl>();
  const vehicle = useRef<EcctrlVehicleHandle>(null);
  const joints = useRef<KhrVehicleJointsHandle>(null);
  const doorsApplied = useRef(false);
  const windowsApplied = useRef(false);
  const actuationInitialized = useRef(false);
  const [firedSlugs, setFiredSlugs] = useState<FiredSlug[]>([]);
  const follow = useRef<THREE.Vector3 | null>(null);
  const hudClock = useRef(0);
  const submergedRef = useRef(0);
  const joyScratchRef = useRef({ x: 0, y: 0 });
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

  const syncActuation = () => {
    const j = joints.current;
    if (!j) return;
    if (doorsApplied.current !== doorsOpen) {
      doorsApplied.current = doorsOpen;
      for (const role of ['door_fl', 'door_fr', 'door_rl', 'door_rr', 'hood', 'trunk', 'tailgate', 'moonroof']) j.toggleRolePrefix(role);
    }
    if (windowsApplied.current !== windowsOpen) {
      windowsApplied.current = windowsOpen;
      j.toggleRolePrefix('glass');
    }
  };

  useEffect(syncActuation, [doorsOpen, windowsOpen]);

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
    v.setMovement(
      buildTestPadMovement(
        keyState,
        stick,
        buttons,
        isWheeledCar,
        hasThrusters,
        submergedRef.current,
        joyScratchRef.current,
      ),
    );

    if (!follow.current) {
      const dist = cameraSpan * 1.12 + 3;
      follow.current = new THREE.Vector3(v.currPos.x, v.currPos.y, v.currPos.z);
      camOffset.set(-dist * 0.26, dist * 0.38, -dist * 1.05).applyAxisAngle(Y_AXIS, spawn.yaw);
      camera.position.copy(follow.current).add(camOffset);
    }
    camPrev.copy(follow.current);
    damp3(follow.current, camNext.copy(v.currPos), 0.1, rawDt);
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
      hud.textContent = `${spd.toFixed(1)} m/s · ${bundle.wheels.length ? `${Math.round(v.engineRPM)} RPM G${v.gearIndex + 1} · ` : ''}${(thrustN / 1000).toFixed(1)} kN · ${intact}/${j.jointNames.length} joints${wetTag}`;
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
          onClick={(e) => { e.stopPropagation(); joints.current?.toggleHitObject(e.object); }}
          onPointerOver={(e) => { hoveredPartRef.current = e.object.name || null; }}
          onPointerOut={() => { hoveredPartRef.current = null; }}
        >
          {driver && <SeatedDriver body={driver} vehicle={bundle.scene} />}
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
