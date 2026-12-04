import * as THREE from 'three';
import { wheelContactPlaneY, type EcctrlWheelMeta } from '../../engine/vehicleSpecs';
import { bankedHeight, createStadiumSampler } from './geometry';
import { TRACK } from './track';

export { TRACK };

export type TestWorldId = 'c12-city' | 'pad' | 'speedway' | 'infield';
export interface WorldSpawn {
  position: [number, number, number];
  rotation: [number, number, number];
  yaw: number;
}

const _basis = new THREE.Matrix4();
const _euler = new THREE.Euler();
const _ex = new THREE.Vector3();
const _ey = new THREE.Vector3();
const _ez = new THREE.Vector3();

/**
 * Computes exact tire-flush spawn pose for Test Pad (flat y = 0), Mile High Speedway
 * (orthonormal Darboux frame tangent to the 34.55-deg banked road surface), or
 * Mile High Infield Playground (flat y = 0.06 facing the moving contraptions).
 */
export function resolveWorldSpawn(worldId: TestWorldId, wheels: readonly EcctrlWheelMeta[]): WorldSpawn {
  const contactY = wheelContactPlaneY(wheels);
  const clearance = -contactY + 0.03;

  if (worldId === 'pad' || worldId === 'c12-city') {
    return {
      position: [0, clearance + (worldId === 'c12-city' ? 0.02 : 0), 0],
      rotation: [0, 0, 0],
      yaw: 0,
    };
  }

  if (worldId === 'infield') {
    return {
      position: [0, 0.06 + clearance, 0],
      rotation: [0, 0, 0],
      yaw: 0,
    };
  }

  const sampler = createStadiumSampler(TRACK.straightHalf, TRACK.radius);
  const current = sampler.sample(TRACK.startDistance + 24);
  const surfY = bankedHeight(current, 0, TRACK.width, TRACK.bankHeight);
  const bankSlope = (1.35 * current.curve * TRACK.bankHeight * Math.pow(0.5, 0.35)) / TRACK.width;

  _ez.copy(current.tangent).normalize();
  _ex.set(-current.normal.x, -bankSlope, -current.normal.z).normalize();
  _ey.crossVectors(_ez, _ex).normalize();
  _ex.crossVectors(_ey, _ez).normalize();

  _basis.makeBasis(_ex, _ey, _ez);
  _euler.setFromRotationMatrix(_basis, 'XYZ');

  return {
    position: [
      current.point.x + _ey.x * clearance,
      surfY + _ey.y * clearance,
      current.point.z + _ey.z * clearance,
    ],
    rotation: [_euler.x, _euler.y, _euler.z],
    yaw: Math.atan2(_ez.x, _ez.z),
  };
}
