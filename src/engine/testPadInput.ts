import type { VehicleInput } from '@pinkaphant/ecctrl/vehicle';
import { resolveCarThrusterCommand } from './waterPhysics';

export type TestPadButton = 'brake' | 'boost';
export type TestPadControl = 'forward' | 'backward' | 'leftward' | 'rightward' | TestPadButton;
export type TestPadGravityId = 'earth' | 'moon' | 'mars' | 'zero';
export type TestVehicleSource = 'procedural' | 'imported' | 'traced' | 'native_khr';

export const TEST_PAD_GRAVITY: Record<TestPadGravityId, number> = {
  earth: -9.81,
  moon: -1.62,
  mars: -3.72,
  zero: 0,
};

export const ZERO_STICK = { x: 0, y: 0 };
const _stickScratch = { x: 0, y: 0 };
const _joyFallbackScratch = { x: 0, y: 0 };
const _moveScratch: VehicleInput = {
  forward: false,
  backward: false,
  steerLeft: false,
  steerRight: false,
  brake: false,
  throttle: 0,
  boost: false,
  throttleUp: false,
  throttleDown: false,
  joystickL: _joyFallbackScratch,
  joystickR: ZERO_STICK,
};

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
  joyOut: { x: number; y: number } = _joyFallbackScratch,
  moveOut: VehicleInput = _moveScratch,
): VehicleInput {
  const j = deadzoneStick(stick.x, stick.y, _stickScratch);
  const boostActive = keys.boost || Boolean(buttons.boost);
  const brake = (keys.brake || Boolean(buttons.brake)) && !(isWheeledCar && hasThrusters && boostActive);
  const forward = keys.forward || j.y > 0.12;
  const backward = keys.backward || j.y < -0.12;
  joyOut.x = j.x;
  joyOut.y = 0;

  moveOut.forward = forward;
  moveOut.backward = backward;
  moveOut.steerLeft = keys.leftward;
  moveOut.steerRight = keys.rightward;
  moveOut.brake = brake;
  moveOut.joystickL = joyOut;
  moveOut.joystickR = ZERO_STICK;

  if (!isWheeledCar) {
    // Pure rotorcraft / drone (no wheels)
    moveOut.throttle = 0;
    moveOut.boost = false;
    moveOut.throttleUp = boostActive || forward;
    moveOut.throttleDown = backward;
    return moveOut;
  }

  const driveSign = (forward ? 1 : 0) - (backward ? 1 : 0);
  const thrusterCmd = resolveCarThrusterCommand(
    driveSign,
    boostActive,
    submergedFraction,
    hasThrusters,
  );

  moveOut.throttle = thrusterCmd.throttle;
  moveOut.boost = thrusterCmd.boost;
  moveOut.throttleUp = false;
  moveOut.throttleDown = false;
  return moveOut;
}
