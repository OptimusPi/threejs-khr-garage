import React, { useEffect, useMemo, useRef, type RefObject } from 'react';
import * as THREE from 'three';
import { useFrame } from '@react-three/fiber';
import {
  CuboidCollider,
  CylinderCollider,
  InstancedRigidBodies,
  RigidBody,
  type InstancedRigidBodyProps,
  type RapierRigidBody,
} from '@react-three/rapier';

export type PlaygroundTimeScale = number | RefObject<number>;

export interface SpeedwayPlaygroundProps {
  paused?: boolean;
  timeScale?: PlaygroundTimeScale;
}

const PAD_Y = 0.06;
const HALFPIPE_DECK_TOP_Y = 39.375;
const X_AXIS = new THREE.Vector3(1, 0, 0);
const Y_AXIS = new THREE.Vector3(0, 1, 0);

const _qDisk = new THREE.Quaternion();
const _qShuttle = new THREE.Quaternion();
const _qSweeper = new THREE.Quaternion();
const _qRoller = new THREE.Quaternion();

function readTimeScale(value: PlaygroundTimeScale | undefined): number {
  if (value === undefined) return 1;
  return typeof value === 'number' ? value : value.current;
}

function createInstanceStack(opts: {
  prefix: string;
  pos: [number, number, number];
  rows: number;
  rowStep: [number, number, number];
  itemStep: [number, number, number];
  startCount: number;
  countStep: number;
}): InstancedRigidBodyProps[] {
  const instances: InstancedRigidBodyProps[] = [];
  let idx = 0;
  for (let r = 0; r < opts.rows; r++) {
    const countInRow = opts.startCount + r * opts.countStep;
    const rx = opts.pos[0] + r * opts.rowStep[0];
    const ry = opts.pos[1] + r * opts.rowStep[1];
    const rz = opts.pos[2] + r * opts.rowStep[2];
    for (let c = 0; c < countInRow; c++) {
      instances.push({
        key: `${opts.prefix}_${idx++}`,
        position: [rx + c * opts.itemStep[0], ry + c * opts.itemStep[1], rz + c * opts.itemStep[2]],
      });
    }
  }
  return instances;
}

function nonIndexed(raw: THREE.BufferGeometry): THREE.BufferGeometry {
  const geo = raw.index ? raw.toNonIndexed() : raw;
  if (raw.index) raw.dispose();
  geo.computeVertexNormals();
  return geo;
}

export const SpeedwayPlayground: React.FC<SpeedwayPlaygroundProps> = ({ paused = false, timeScale = 1 }) => {
  const diskRef = useRef<RapierRigidBody>(null);
  const elevatorRef = useRef<RapierRigidBody>(null);
  const shuttleRef = useRef<RapierRigidBody>(null);
  const sweeperRef = useRef<RapierRigidBody>(null);
  const rollerRef = useRef<RapierRigidBody>(null);
  const mapTime = useRef(0);

  const assets = useMemo(() => {
    const matDarkSteel = new THREE.MeshStandardMaterial({ color: '#273338', roughness: 0.56, metalness: 0.42, flatShading: true });
    const matTeal = new THREE.MeshStandardMaterial({ color: '#1e7378', roughness: 0.62, metalness: 0.2, flatShading: true });
    const matAmber = new THREE.MeshStandardMaterial({ color: '#efb942', roughness: 0.52, metalness: 0.16, flatShading: true });
    const matOxide = new THREE.MeshStandardMaterial({ color: '#d55340', roughness: 0.58, metalness: 0.14, flatShading: true });
    const matConcrete = new THREE.MeshStandardMaterial({ color: '#c4c7b8', roughness: 0.88, metalness: 0.04, flatShading: true });
    const matConcreteDark = new THREE.MeshStandardMaterial({ color: '#8a948e', roughness: 0.86, metalness: 0.06, flatShading: true });

    const apronGeo = nonIndexed(new THREE.CylinderGeometry(14.05, 17.0, 0.36, 48, 1, true));
    const diskSliceGeo = nonIndexed(new THREE.CylinderGeometry(14, 14, 0.32, 10, 1, false, 0, Math.PI / 3));
    const hubGeo = nonIndexed(new THREE.CylinderGeometry(1.9, 2.3, 1.0, 16));
    const kickerGeo = nonIndexed(new THREE.BoxGeometry(4.4, 0.5, 7.2));

    const crateGeo = nonIndexed(new THREE.BoxGeometry(1.65, 1.65, 1.65));
    const ballGeo = nonIndexed(new THREE.IcosahedronGeometry(1.35, 2));

    const rollerGeo = nonIndexed(new THREE.CylinderGeometry(2.4, 2.4, 20, 20));
    const rollerRibGeo = nonIndexed(new THREE.BoxGeometry(20.1, 0.28, 5.05));
    const sweeperBoomGeo = nonIndexed(new THREE.CylinderGeometry(0.52, 0.52, 25, 12));

    return {
      mats: [matDarkSteel, matTeal, matAmber, matOxide, matConcrete, matConcreteDark],
      geos: [apronGeo, diskSliceGeo, hubGeo, kickerGeo, crateGeo, ballGeo, rollerGeo, rollerRibGeo, sweeperBoomGeo],
      matDarkSteel,
      matTeal,
      matAmber,
      matOxide,
      matConcrete,
      matConcreteDark,
      apronGeo,
      diskSliceGeo,
      hubGeo,
      kickerGeo,
      crateGeo,
      ballGeo,
      rollerGeo,
      rollerRibGeo,
      sweeperBoomGeo,
    };
  }, []);

  useEffect(
    () => () => {
      for (const g of assets.geos) g.dispose();
      for (const m of assets.mats) m.dispose();
    },
    [assets],
  );

  const crateInstances = useMemo(
    () =>
      createInstanceStack({
        prefix: 'crate',
        pos: [9.6, PAD_Y + 0.84, 178],
        rows: 6,
        rowStep: [0.88, 1.66, 0],
        itemStep: [1.76, 0, 0],
        startCount: 6,
        countStep: -1,
      }),
    [],
  );

  const sphereInstances = useMemo(
    () =>
      createInstanceStack({
        prefix: 'ball',
        pos: [48, PAD_Y + 1.38, 86],
        rows: 4,
        rowStep: [-1.48, 0, 2.55],
        itemStep: [2.96, 0, 0],
        startCount: 1,
        countStep: 1,
      }),
    [],
  );

  useFrame((_, delta) => {
    if (paused) return;
    mapTime.current += Math.min(delta, 1 / 30) * Math.max(0, readTimeScale(timeScale));
    const time = mapTime.current;

    if (diskRef.current) {
      diskRef.current.setNextKinematicRotation(_qDisk.setFromAxisAngle(Y_AXIS, time * -0.45));
    }

    if (elevatorRef.current) {
      // Smooth-dwell shuttle lift modeled on ecctrl/example TestMap platform01:
      // pauses dead-still at ground level (PAD_Y) and at Halfpipe top deck (39.375 m).
      const s = 0.5 * Math.sin(time * 0.36) + 0.5;
      const f = THREE.MathUtils.clamp((s - 0.14) / 0.72, 0, 1);
      const u = f * f * (3 - 2 * f);
      const yBot = PAD_Y + 0.22;
      const yTop = HALFPIPE_DECK_TOP_Y - 0.3;
      elevatorRef.current.setNextKinematicTranslation({
        x: 212 - u * 9.6,
        y: yBot + u * (yTop - yBot),
        z: -70.05,
      });
    }

    if (shuttleRef.current) {
      shuttleRef.current.setNextKinematicTranslation({
        x: -62,
        y: PAD_Y + 0.22,
        z: -35 + 22 * Math.sin(-time * 0.32),
      });
      shuttleRef.current.setNextKinematicRotation(_qShuttle.setFromAxisAngle(Y_AXIS, time * 0.28));
    }

    if (sweeperRef.current) {
      sweeperRef.current.setNextKinematicRotation(_qSweeper.setFromAxisAngle(Y_AXIS, time * 0.62));
    }

    if (rollerRef.current) {
      rollerRef.current.setNextKinematicRotation(_qRoller.setFromAxisAngle(X_AXIS, time * 1.45));
    }
  });

  const ramp12 = THREE.MathUtils.degToRad(12);
  const ramp16 = THREE.MathUtils.degToRad(16);

  return (
    <group name="speedway-infield-playground">
      {/* 1. Giant 28m Spinning Centrifuge Turntable + Hollow 360-deg Beveled Apron (18, 92) */}
      <RigidBody type="fixed" colliders="trimesh" friction={1.1} restitution={0.05}>
        <mesh position={[18, PAD_Y + 0.18, 92]} geometry={assets.apronGeo} material={assets.matConcreteDark} receiveShadow />
      </RigidBody>
      <RigidBody ref={diskRef} type="kinematicPosition" colliders={false} position={[18, PAD_Y + 0.2, 92]} friction={1.28} restitution={0.05}>
        <CylinderCollider args={[0.16, 14]} friction={1.28} />
        <CylinderCollider args={[0.55, 2.2]} position={[0, 0.58, 0]} friction={0.9} />
        <CuboidCollider args={[2.2, 0.25, 3.6]} position={[9.4, 0.62, 0]} rotation={[-ramp16, 0, 0]} friction={1.2} />
        <CuboidCollider args={[2.2, 0.25, 3.6]} position={[-9.4, 0.62, 0]} rotation={[ramp16, 0, 0]} friction={1.2} />
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <mesh
            key={i}
            rotation={[0, (i * Math.PI) / 3, 0]}
            geometry={assets.diskSliceGeo}
            material={i % 2 === 1 ? assets.matDarkSteel : i === 0 ? assets.matAmber : assets.matTeal}
            receiveShadow
          />
        ))}
        <mesh position={[0, 0.58, 0]} geometry={assets.hubGeo} material={assets.matOxide} castShadow receiveShadow />
        <mesh position={[9.4, 0.62, 0]} rotation={[-ramp16, 0, 0]} geometry={assets.kickerGeo} material={assets.matAmber} castShadow receiveShadow />
        <mesh position={[-9.4, 0.62, 0]} rotation={[ramp16, 0, 0]} geometry={assets.kickerGeo} material={assets.matOxide} castShadow receiveShadow />
      </RigidBody>

      {/* 2. Smooth-Dwell Halfpipe Sky-Elevator (212 -> 202.4, -70.05) */}
      <RigidBody type="fixed" colliders={false} friction={1.1}>
        {([-5.8, 5.8] as const).map((dz) => (
          <React.Fragment key={dz}>
            <CuboidCollider args={[0.55, 20.5, 0.55]} position={[212, PAD_Y + 20.5, -70.05 + dz]} />
            <mesh position={[212, PAD_Y + 20.5, -70.05 + dz]} material={assets.matDarkSteel} castShadow receiveShadow>
              <boxGeometry args={[1.1, 41, 1.1]} />
            </mesh>
          </React.Fragment>
        ))}
        <CuboidCollider args={[0.6, 0.45, 6.4]} position={[212, PAD_Y + 40.8, -70.05]} />
        <mesh position={[212, PAD_Y + 40.8, -70.05]} material={assets.matAmber} castShadow>
          <boxGeometry args={[1.2, 0.9, 12.8]} />
        </mesh>
      </RigidBody>
      <RigidBody ref={elevatorRef} type="kinematicPosition" colliders={false} position={[212, PAD_Y + 0.22, -70.05]} friction={1.25}>
        <CuboidCollider args={[5.4, 0.3, 4.6]} friction={1.25} />
        <CuboidCollider args={[1.6, 0.12, 4.5]} position={[6.7, -0.12, 0]} rotation={[0, 0, -ramp12]} friction={1.2} />
        <CuboidCollider args={[1.6, 0.12, 4.5]} position={[-6.7, -0.12, 0]} rotation={[0, 0, ramp12]} friction={1.2} />
        <mesh material={assets.matTeal} castShadow receiveShadow>
          <boxGeometry args={[10.8, 0.6, 9.2]} />
        </mesh>
        <mesh position={[6.7, -0.12, 0]} rotation={[0, 0, -ramp12]} material={assets.matAmber} castShadow receiveShadow>
          <boxGeometry args={[3.2, 0.24, 9.0]} />
        </mesh>
        <mesh position={[-6.7, -0.12, 0]} rotation={[0, 0, ramp12]} material={assets.matAmber} castShadow receiveShadow>
          <boxGeometry args={[3.2, 0.24, 9.0]} />
        </mesh>
      </RigidBody>

      {/* 3. Translating + Rotating Shuttle Island (-62, -35 +- 22) */}
      <RigidBody ref={shuttleRef} type="kinematicPosition" colliders={false} position={[-62, PAD_Y + 0.22, -35]} friction={1.22}>
        <CuboidCollider args={[6.0, 0.24, 6.0]} friction={1.22} />
        <CuboidCollider args={[6.0, 0.1, 1.5]} position={[0, -0.1, 7.3]} rotation={[ramp12, 0, 0]} friction={1.2} />
        <CuboidCollider args={[6.0, 0.1, 1.5]} position={[0, -0.1, -7.3]} rotation={[-ramp12, 0, 0]} friction={1.2} />
        <CuboidCollider args={[1.5, 0.1, 6.0]} position={[7.3, -0.1, 0]} rotation={[0, 0, -ramp12]} friction={1.2} />
        <CuboidCollider args={[1.5, 0.1, 6.0]} position={[-7.3, -0.1, 0]} rotation={[0, 0, ramp12]} friction={1.2} />
        <mesh material={assets.matDarkSteel} castShadow receiveShadow>
          <boxGeometry args={[12, 0.48, 12]} />
        </mesh>
        <mesh position={[0, 0.25, 0]} material={assets.matTeal} receiveShadow>
          <boxGeometry args={[8.4, 0.04, 8.4]} />
        </mesh>
        <mesh position={[0, -0.1, 7.3]} rotation={[ramp12, 0, 0]} material={assets.matAmber} receiveShadow><boxGeometry args={[12, 0.2, 3]} /></mesh>
        <mesh position={[0, -0.1, -7.3]} rotation={[-ramp12, 0, 0]} material={assets.matAmber} receiveShadow><boxGeometry args={[12, 0.2, 3]} /></mesh>
        <mesh position={[7.3, -0.1, 0]} rotation={[0, 0, -ramp12]} material={assets.matAmber} receiveShadow><boxGeometry args={[3, 0.2, 12]} /></mesh>
        <mesh position={[-7.3, -0.1, 0]} rotation={[0, 0, ramp12]} material={assets.matAmber} receiveShadow><boxGeometry args={[3, 0.2, 12]} /></mesh>
      </RigidBody>

      {/* 4. Sweeper Boom + Bunny-Hop Kickers (42, 174) */}
      <RigidBody type="fixed" colliders={false} friction={1.1}>
        <CylinderCollider args={[1.2, 1.5]} position={[42, PAD_Y + 1.2, 174]} />
        <mesh position={[42, PAD_Y + 1.2, 174]} material={assets.matDarkSteel} castShadow receiveShadow>
          <cylinderGeometry args={[1.35, 1.6, 2.4, 14]} />
        </mesh>
        {([-16.5, 16.5] as const).map((dz) => {
          const sign = dz > 0 ? 1 : -1;
          return (
            <React.Fragment key={dz}>
              <CuboidCollider args={[3.6, 0.2, 3.2]} position={[42, PAD_Y + 0.45, 174 + dz]} rotation={[sign * ramp16, 0, 0]} friction={1.15} />
              <mesh position={[42, PAD_Y + 0.45, 174 + dz]} rotation={[sign * ramp16, 0, 0]} material={assets.matConcrete} castShadow receiveShadow>
                <boxGeometry args={[7.2, 0.4, 6.4]} />
              </mesh>
            </React.Fragment>
          );
        })}
      </RigidBody>
      <RigidBody ref={sweeperRef} type="kinematicPosition" colliders={false} position={[42, PAD_Y + 0.92, 174]} friction={0.5} restitution={0.45}>
        <CylinderCollider args={[12.5, 0.52]} rotation={[0, 0, Math.PI / 2]} restitution={0.45} />
        <mesh rotation={[0, 0, Math.PI / 2]} geometry={assets.sweeperBoomGeo} material={assets.matOxide} castShadow receiveShadow />
      </RigidBody>

      {/* 5. Hot-Wheels Booster Roller Log (-24, 92) */}
      <RigidBody type="fixed" colliders={false} friction={1.12}>
        {([-7.4, 7.4] as const).map((dz) => {
          const sign = dz > 0 ? 1 : -1;
          return (
            <React.Fragment key={dz}>
              <CuboidCollider args={[10.2, 0.22, 4.4]} position={[-24, PAD_Y + 0.52, 92 + dz]} rotation={[sign * ramp12, 0, 0]} friction={1.15} />
              <mesh position={[-24, PAD_Y + 0.52, 92 + dz]} rotation={[sign * ramp12, 0, 0]} material={assets.matConcreteDark} castShadow receiveShadow>
                <boxGeometry args={[20.4, 0.44, 8.8]} />
              </mesh>
            </React.Fragment>
          );
        })}
      </RigidBody>
      <RigidBody ref={rollerRef} type="kinematicPosition" colliders={false} position={[-24, PAD_Y - 0.92, 92]} friction={1.45}>
        <CylinderCollider args={[10, 2.4]} rotation={[0, 0, Math.PI / 2]} friction={1.45} />
        <mesh rotation={[0, 0, Math.PI / 2]} geometry={assets.rollerGeo} material={assets.matTeal} castShadow receiveShadow />
        <mesh geometry={assets.rollerRibGeo} material={assets.matAmber} receiveShadow />
        <mesh rotation={[Math.PI / 2, 0, 0]} geometry={assets.rollerRibGeo} material={assets.matAmber} receiveShadow />
      </RigidBody>

      {/* 6. Heavy Vehicle Seesaw Teeter-Totter Bridge (-16, 174) */}
      <RigidBody type="fixed" colliders={false} friction={1.2}>
        <CuboidCollider args={[4.8, 0.35, 1.8]} position={[-16, PAD_Y + 0.35, 174]} friction={1.4} />
        <mesh position={[-16, PAD_Y + 0.35, 174]} material={assets.matConcreteDark} castShadow receiveShadow>
          <boxGeometry args={[9.6, 0.7, 3.6]} />
        </mesh>
        {/* Lateral & longitudinal cradle stanchions keeping the dynamic bridge centered */}
        {([-4.55, 4.55] as const).map((dx) =>
          ([-5.5, 5.5] as const).map((dz) => (
            <React.Fragment key={`${dx}_${dz}`}>
              <CuboidCollider args={[0.25, 1.7, 0.35]} position={[-16 + dx, PAD_Y + 1.7, 174 + dz]} friction={0.05} />
              <mesh position={[-16 + dx, PAD_Y + 1.7, 174 + dz]} material={assets.matDarkSteel} castShadow>
                <boxGeometry args={[0.5, 3.4, 0.7]} />
              </mesh>
            </React.Fragment>
          )),
        )}
        {([-1.65, 1.65] as const).map((dz) => (
          <CuboidCollider key={dz} args={[4.4, 0.65, 0.22]} position={[-16, PAD_Y + 1.15, 174 + dz]} friction={0.1} />
        ))}
      </RigidBody>
      <RigidBody
        type="dynamic"
        colliders={false}
        position={[-16, PAD_Y + 0.72, 174]}
        rotation={[0.14, 0, 0]}
        linearDamping={0.85}
        angularDamping={1.2}
      >
        <CuboidCollider args={[4.1, 0.22, 13]} position={[0, 1.92, 0]} density={18} friction={1.18} />
        <CylinderCollider args={[4.1, 0.85]} position={[0, 0.85, 0]} rotation={[0, 0, Math.PI / 2]} density={26} friction={1.45} />
        <mesh position={[0, 1.92, 0]} material={assets.matAmber} castShadow receiveShadow>
          <boxGeometry args={[8.2, 0.44, 26]} />
        </mesh>
        <mesh position={[0, 2.16, 0]} material={assets.matDarkSteel} receiveShadow>
          <boxGeometry args={[7.4, 0.05, 25.2]} />
        </mesh>
        <mesh position={[0, 0.85, 0]} rotation={[0, 0, Math.PI / 2]} material={assets.matOxide} castShadow receiveShadow>
          <cylinderGeometry args={[0.85, 0.85, 8.2, 16]} />
        </mesh>
      </RigidBody>

      {/* 7. Smashable 21-Crate Pyramid & 10 Giant Bowling Spheres (InstancedRigidBodies) */}
      <InstancedRigidBodies instances={crateInstances} colliders="cuboid" mass={32} friction={0.65} restitution={0.22}>
        <instancedMesh args={[assets.crateGeo, assets.matAmber, crateInstances.length]} count={crateInstances.length} castShadow receiveShadow frustumCulled={false} />
      </InstancedRigidBodies>
      <InstancedRigidBodies instances={sphereInstances} colliders="ball" mass={85} friction={0.35} restitution={0.72}>
        <instancedMesh args={[assets.ballGeo, assets.matOxide, sphereInstances.length]} count={sphereInstances.length} castShadow receiveShadow frustumCulled={false} />
      </InstancedRigidBodies>
    </group>
  );
};
