import React from 'react';
import * as THREE from 'three';
import { CuboidCollider, CylinderCollider, RigidBody } from '@react-three/rapier';

const CURB_STEPS = [0.07, 0.10, 0.14, 0.17, 0.21, 0.24] as const;
const MOGUL_Z = [8.5, 10.4, 12.3, 14.2, 16.1, 18.0] as const;
const WASHBOARD_Z = [20.4, 21.15, 21.9, 22.65, 23.4] as const;
const SLALOM_GATES: readonly [number, number, string][] = [
  [-1.8, 12, '#22d3ee'], [1.8, 20, '#f59e0b'], [-1.8, 28, '#a855f7'],
];
const BOLLARDS: readonly [number, number][] = [
  [-3.1, 35], [3.1, 35], [-1.65, 44], [1.65, 44],
];

export const TestPadObstacles: React.FC = () => {
  const deckHalfX = 80;
  const r18 = THREE.MathUtils.degToRad(18), r28 = THREE.MathUtils.degToRad(28);
  const y18 = 5 * Math.sin(r18) - 0.25 * Math.cos(r18), y28 = 5.5 * Math.sin(r28) - 0.25 * Math.cos(r28);
  const rampX18 = -7.6, rampZ18 = 26;
  const rampX28 = 7.8, rampZ28 = 30;

  return (
    <RigidBody type="fixed" colliders={false} friction={1.05} restitution={0.15}>
      <CuboidCollider args={[deckHalfX, 0.5, 80]} position={[0, -0.5, 0]} friction={1.05} />
      <mesh position={[0, -0.5, 0]} receiveShadow><boxGeometry args={[deckHalfX * 2, 1, 160]} /><meshStandardMaterial color="#18181b" roughness={0.82} metalness={0.18} flatShading /></mesh>
      <mesh position={[0, 0.014, 26]} receiveShadow><boxGeometry args={[0.28, 0.012, 132]} /><meshStandardMaterial color="#f59e0b" emissive="#d97706" emissiveIntensity={0.6} flatShading polygonOffset polygonOffsetFactor={-1} polygonOffsetUnits={-1} /></mesh>

      {[-4.6, 4.6].map((lx) => (
        <mesh key={lx} position={[lx, 0.012, 20]} receiveShadow><boxGeometry args={[0.14, 0.01, 36]} /><meshStandardMaterial color="#3f3f46" flatShading polygonOffset polygonOffsetFactor={-1} polygonOffsetUnits={-1} /></mesh>
      ))}
      {CURB_STEPS.map((h, i) => {
        const cz = 8.4 + i * 1.65;
        return (
          <React.Fragment key={`curb_${i}`}>
            <CuboidCollider args={[1.65, h * 0.5, 0.48]} position={[-4.6, h * 0.5, cz]} friction={1.1} />
            <mesh position={[-4.6, h * 0.5, cz]} castShadow receiveShadow><boxGeometry args={[3.3, h, 0.96]} /><meshStandardMaterial color={i % 2 === 0 ? '#f59e0b' : '#38bdf8'} roughness={0.5} flatShading /></mesh>
          </React.Fragment>
        );
      })}

      {/* Alternating Left/Right Suspension Moguls (cylindrical chord humps) */}
      {MOGUL_Z.map((mz, i) => {
        const mx = i % 2 === 0 ? 3.75 : 5.45, R = 0.82, crest = 0.17 + (i % 3) * 0.025;
        return (
          <React.Fragment key={`mogul_${i}`}>
            <CylinderCollider args={[0.92, R]} position={[mx, -R + crest, mz]} rotation={[0, 0, Math.PI / 2]} friction={1.1} />
            <mesh position={[mx, -R + crest, mz]} rotation={[0, 0, Math.PI / 2]} castShadow receiveShadow>
              <cylinderGeometry args={[R, R, 1.84, 14]} />
              <meshStandardMaterial color={i % 2 === 0 ? '#10b981' : '#eab308'} roughness={0.58} flatShading />
            </mesh>
          </React.Fragment>
        );
      })}

      {/* High-Frequency Washboard Ripple Strip */}
      {WASHBOARD_Z.map((wz, i) => (
        <React.Fragment key={`wash_${i}`}>
          <CylinderCollider args={[1.65, 0.3]} position={[4.6, -0.215, wz]} rotation={[0, 0, Math.PI / 2]} friction={1.08} />
          <mesh position={[4.6, -0.215, wz]} rotation={[0, 0, Math.PI / 2]} receiveShadow>
            <cylinderGeometry args={[0.3, 0.3, 3.3, 10]} />
            <meshStandardMaterial color="#a1a1aa" roughness={0.62} flatShading />
          </mesh>
        </React.Fragment>
      ))}

      {/* 3 Proving Slalom Arch Gates */}
      {SLALOM_GATES.map(([gx, gz, col], i) => (
        <group key={`gate_${i}`} position={[gx, 0, gz]}>
          <CuboidCollider args={[0.14, 1.7, 0.14]} position={[-1.95, 1.7, 0]} />
          <CuboidCollider args={[0.14, 1.7, 0.14]} position={[1.95, 1.7, 0]} />
          <mesh position={[-1.95, 1.7, 0]} castShadow><boxGeometry args={[0.26, 3.4, 0.26]} /><meshStandardMaterial color={col} roughness={0.4} flatShading /></mesh>
          <mesh position={[1.95, 1.7, 0]} castShadow><boxGeometry args={[0.26, 3.4, 0.26]} /><meshStandardMaterial color={col} roughness={0.4} flatShading /></mesh>
          <mesh position={[0, 3.48, 0]}><boxGeometry args={[4.2, 0.24, 0.3]} /><meshStandardMaterial color={col} emissive={col} emissiveIntensity={0.45} flatShading /></mesh>
        </group>
      ))}

      {/* 18 deg & 28 deg Launch Ramps (flush Y=0 entry lips facing +Z) */}
      <CuboidCollider args={[3.5, 0.25, 5]} position={[rampX18, y18, rampZ18]} rotation={[-r18, 0, 0]} friction={1.1} />
      <mesh position={[rampX18, y18, rampZ18]} rotation={[-r18, 0, 0]} castShadow receiveShadow><boxGeometry args={[7, 0.5, 10]} /><meshStandardMaterial color="#d97706" roughness={0.55} flatShading /></mesh>
      <CuboidCollider args={[3.5, 0.25, 5.5]} position={[rampX28, y28, rampZ28]} rotation={[-r28, 0, 0]} friction={1.1} />
      <mesh position={[rampX28, y28, rampZ28]} rotation={[-r28, 0, 0]} castShadow receiveShadow><boxGeometry args={[7, 0.5, 11]} /><meshStandardMaterial color="#e11d48" roughness={0.55} flatShading /></mesh>

      {/* 4 Heavy Steel Crash Bollards */}
      {BOLLARDS.map(([bx, bz], i) => (
        <React.Fragment key={`bol_${i}`}>
          <CylinderCollider args={[1.8, 0.45]} position={[bx, 1.8, bz]} restitution={0.35} />
          <mesh position={[bx, 1.8, bz]} castShadow receiveShadow><cylinderGeometry args={[0.45, 0.48, 3.6, 8]} /><meshStandardMaterial color={i % 2 === 0 ? '#f59e0b' : '#ef4444'} roughness={0.4} metalness={0.5} flatShading /></mesh>
        </React.Fragment>
      ))}
    </RigidBody>
  );
};
