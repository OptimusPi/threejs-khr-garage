import React from 'react';
import type { BuiltVehicleRig } from '../engine/vehicleBuilder';

interface PhysicsOverlaysProps {
  rig: BuiltVehicleRig;
  showPhysicsOverlays: boolean;
  showIkDots: boolean;
  throttlePulse?: boolean;
}

export const PhysicsOverlays: React.FC<PhysicsOverlaysProps> = ({
  rig,
  showPhysicsOverlays,
  showIkDots,
  throttlePulse = false,
}) => {
  const comRadius = Math.max(0.09, Math.min(0.26, rig.chassisBoxSize[0] * 0.05));

  return (
    <>
      {showPhysicsOverlays && (
        <group name="PhysicsOverlays">
          {/* Compound KHR Chassis Colliders */}
          {rig.chassisColliders.map((col) => (
            <mesh
              key={col.name}
              position={col.center}
              rotation={col.rotation ?? [0, 0, 0]}
            >
              <boxGeometry args={col.size} />
              <meshBasicMaterial color="#4ade80" wireframe transparent opacity={0.45} />
            </mesh>
          ))}

          {/* Chassis Center of Mass */}
          <mesh position={rig.mass.centerOfMass}>
            <sphereGeometry args={[comRadius, 12, 12]} />
            <meshBasicMaterial color="#facc15" wireframe />
          </mesh>

          {/* ShapeCastWheel Origin at Y=0 Tire Crown (`hub + radius`) casting DOWN by `-travel` */}
          {rig.wheels.map((w) => {
            const crownPos: [number, number, number] = [
              w.position[0],
              w.position[1] + w.radius,
              w.position[2],
            ];
            return (
              <group key={w.name} position={crownPos}>
                {/* Cast origin marker at top of wheel (Y = 0) */}
                <mesh>
                  <octahedronGeometry args={[0.045, 1]} />
                  <meshBasicMaterial color="#fbbf24" />
                </mesh>
                {/* Downward rayLength cast vector from Y=0 crown */}
                <mesh position={[0, -w.travel * 0.5, 0]}>
                  <cylinderGeometry args={[0.014, 0.014, Math.max(0.05, w.travel), 6]} />
                  <meshBasicMaterial color="#38bdf8" />
                </mesh>
                {/* Swept ShapeCast cylinder at static rest (-radius below crown) */}
                <mesh position={[0, -w.radius, 0]} rotation={[0, 0, Math.PI / 2]}>
                  <cylinderGeometry args={[w.radius, w.radius, w.width, 12]} />
                  <meshBasicMaterial color="#22d3ee" wireframe />
                </mesh>
              </group>
            );
          })}

          {rig.thrusters.map((t) => {
            const vecLen = Math.max(0.75, Math.min(2.4, t.maxThrust / 22000));
            return (
              <group key={t.name} position={t.position} rotation={t.rotation}>
                <mesh position={[0, vecLen * 0.5, 0]}>
                  <cylinderGeometry args={[0.025, 0.025, vecLen, 6]} />
                  <meshBasicMaterial color="#fb923c" />
                </mesh>
                <mesh position={[0, vecLen + 0.09, 0]}>
                  <coneGeometry args={[0.07, 0.18, 6]} />
                  <meshBasicMaterial color="#fdba74" />
                </mesh>
              </group>
            );
          })}
        </group>
      )}

      {throttlePulse && rig.thrusters.length > 0 && (
        <group name="ThrusterPlumes">
          {rig.thrusters.map((t) => {
            const plumeLen = Math.max(0.65, Math.min(2.1, t.maxThrust / 20000));
            return (
              <group key={`plume_${t.name}`} position={t.position} rotation={t.rotation}>
                <mesh position={[0, -plumeLen * 0.55, 0]} rotation={[Math.PI, 0, 0]}>
                  <coneGeometry args={[0.16, plumeLen, 8]} />
                  <meshBasicMaterial color="#38bdf8" transparent opacity={0.62} />
                </mesh>
              </group>
            );
          })}
        </group>
      )}

      {showIkDots && (
        <group name="IkDotsOverlay">
          {rig.ikDots.map((dot) => (
            <mesh key={dot.name} position={dot.position}>
              <sphereGeometry args={[0.048, 10, 10]} />
              <meshBasicMaterial color={dot.color} />
            </mesh>
          ))}
        </group>
      )}
    </>
  );
};
