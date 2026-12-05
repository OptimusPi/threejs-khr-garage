import * as THREE from 'three';
import type { EcctrlVehicleHandle, PropellerInfoType, WaterConfigType } from '@pinkaphant/ecctrl/vehicle';
import type { KhrVehicleJointsHandle } from '@khr3/core/vehicle';

/**
 * First-class `EcctrlVehicle` axial thruster + amphibious water mixer config for wheeled cars:
 * - `airThrustScale: 1` lets rear `ThrustPropeller` units (`lz > 0`) fire cleanly in air when `throttle > 0`
 *   (rocket boost) AND act as amphibious waterjets/screws when submerged (`submergedFraction > 0`),
 *   completely eliminating `CAR_BOOSTER_DRONE_CONFIG`, `propeller.ly = 1`, and React `setBoostArmed` toggles.
 */
export const CAR_AMPHIBIOUS_WATER_CONFIG: Partial<WaterConfigType> = {
  minSubmersion: 0.02,
  fullSubmersion: 0.28,
  airThrustScale: 1,
  reverseThrustScale: 0.35,
  steeringSubmersion: 0.08,
  maxYawRate: 1.45,
  YAW_VEL_P: 3.6,
  lateralDragFactor: 2.8,
  brakeDragFactor: 0.85,
};

const _propWorldPos = new THREE.Vector3();
const _buoyImpulse = new THREE.Vector3();

export interface WaterStepResult {
  submergedFraction: number;
  inWater: boolean;
}

/**
 * Resolves thruster throttle command so wheeled cars keep rear boosters silent during normal dry driving,
 * fire full boost (`throttle = 1, boost = true`) on command, and automatically engage amphibious thrust
 * when wading/floating in water (`submergedFraction > 0.06`).
 */
export function resolveCarThrusterCommand(
  driveSign: number,
  boostActive: boolean,
  submergedFraction: number,
  hasThrusters: boolean,
): { throttle: number; boost: boolean } {
  if (!hasThrusters) {
    return { throttle: 0, boost: false };
  }
  if (boostActive) {
    return { throttle: 1, boost: true };
  }
  if (submergedFraction > 0.06 && driveSign !== 0) {
    return { throttle: driveSign > 0 ? 0.85 : -0.6, boost: false };
  }
  return { throttle: 0, boost: false };
}

/**
 * Updates `EcctrlVehicle.setWaterState`, gates breakaway-detached thrusters via `propeller.enable`,
 * and applies Archimedean hull buoyancy + quadratic hydrodynamic ford drag when in water.
 */
export function stepVehicleWaterAndThrusters(
  v: EcctrlVehicleHandle,
  joints: KhrVehicleJointsHandle | null,
  thrusterParentByName: ReadonlyMap<string, string | undefined>,
  waterSurfaceY: number | null,
  hullHalfHeightM: number,
  dt: number,
  terminated = false,
): WaterStepResult {
  let submergedFraction = 0;
  let nozzleRecord: Record<string, number> | undefined;

  if (waterSurfaceY !== null && Number.isFinite(waterSurfaceY)) {
    const draftSpan = Math.max(0.42, hullHalfHeightM * 1.35);
    const hullBottomY = v.currPos.y - Math.max(0.24, hullHalfHeightM * 0.78);
    submergedFraction = Math.max(0, Math.min(1, (waterSurfaceY - hullBottomY) / draftSpan));
  }

  for (const entry of v.propellersInfo.values()) {
    const propeller = entry.current as PropellerInfoType | null | undefined;
    if (!propeller) continue;
    const parentJoint = propeller.name ? thrusterParentByName.get(propeller.name) : undefined;
    const detached = Boolean(parentJoint && joints?.getJointRuntime(parentJoint)?.detached);
    propeller.enable = !terminated && !detached;

    if (waterSurfaceY !== null && propeller.name) {
      _propWorldPos.copy(propeller.thrustPos).applyQuaternion(v.currQuat).add(v.currPos);
      const diskRadius = 0.22;
      const nozzleSub = Math.max(
        0,
        Math.min(1, (waterSurfaceY - (_propWorldPos.y - diskRadius)) / (diskRadius * 2)),
      );
      if (!nozzleRecord) nozzleRecord = {};
      nozzleRecord[propeller.name] = nozzleSub;
    }
  }

  v.setWaterState({
    submergedFraction,
    nozzleSubmerged: submergedFraction,
    nozzleSubmergedByName: nozzleRecord,
  });

  if (submergedFraction > 0.01 && dt > 0 && v.body && !v.body.isSleeping()) {
    const mass = v.body.mass();
    // Displace ~2.1x vehicle weight at full lower-tub immersion (~48% draft equilibrium),
    // keeping cab/greenhouse above the waterline in deep canals while shallow fords (<0.30) keep tire bite.
    const buoyancyAccel = 9.81 * 2.1 * submergedFraction;
    const heaveDamp = -v.currLinVel.y * 4.2 * submergedFraction;
    // Quadratic hydrodynamic ford resistance penalizes low-clearance cars hitting deep water without thrusters
    const horizSpeed = Math.hypot(v.currLinVel.x, v.currLinVel.z);
    const dragCoeff = 0.55 * submergedFraction * Math.min(18, horizSpeed);
    _buoyImpulse.set(
      -v.currLinVel.x * dragCoeff * mass * dt,
      (buoyancyAccel + heaveDamp) * mass * dt,
      -v.currLinVel.z * dragCoeff * mass * dt,
    );
    v.body.applyImpulse(_buoyImpulse, false);
  }

  return {
    submergedFraction,
    inWater: submergedFraction > 0.02,
  };
}
