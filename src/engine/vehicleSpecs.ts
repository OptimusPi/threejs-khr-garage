import { spec as pickup } from './archetypes/pickup';
import { spec as pickupExt } from './archetypes/pickupExt';
import { spec as car2DoorTrunk } from './archetypes/car2DoorTrunk';
import { spec as car4DoorTrunk } from './archetypes/car4DoorTrunk';
import { spec as minivan } from './archetypes/minivan';
import { spec as suv4Door } from './archetypes/suv4Door';
import { DEFAULT_WHEEL_PUCK } from './wheelMaker';
import type { ArchetypeSpec, VehicleArchetypeId, VehicleLoadout } from './specs/types';

export * from './specs/types';
export * from './specs/palettes';

export const ARCHETYPE_SPECS: Record<VehicleArchetypeId, ArchetypeSpec> = {
  pickup,
  'pickup-ext': pickupExt,
  'car-2door-trunk': car2DoorTrunk,
  'car-4door-trunk': car4DoorTrunk,
  minivan,
  'suv-4door': suv4Door,
};

export const DEFAULT_LOADOUT: VehicleLoadout = {
  archetype: 'pickup',
  finish: 'cad-harlequin',
  flatShading: true,
  drivetrain: 'rwd',
  wheelPuck: { ...DEFAULT_WHEEL_PUCK },
  wheelbaseScale: 1.0,
  trackScale: 1.0,
  rideHeightM: 0.0,
  suspensionTravelM: 0.36,
  dualExhaust: false,
  moonroof: false,
  fenderFlares: false,
  addThrusters: false,
  thrusterThrustN: 8500,
  seatStyle: 'bucket',
  mirrorStyle: 'stock',
  hullShape: undefined,
  bodyColorHex: undefined,
  shape: undefined,
  customShapes: [],
};
