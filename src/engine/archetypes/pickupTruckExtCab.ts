import { DEFAULT_TRUCK_SPEC, type TruckSpec } from '../truckSpec';
import { buildPickupTruck2Door, type PickupTruck2DoorModel } from './pickupTruck2Door';
import type { MasterHullOptions } from '../masterHull';

/**
 * Archetype 2: Pickup Truck Extended Cab (2-door, optional 4-door).
 *
 * Same loft-once -> plane-slice -> shared-offset-thicken pipeline as the standard
 * cab; only the TruckSpec differs. 4-door adds one slice plane (`zRearDoorRear`)
 * and the `door_rl` / `door_rr` panels. 2-door gets a real rear-quarter window opening.
 */
export const ARCHETYPE_ID = 'pickup-ext-cab' as const;
export const ARCHETYPE_NAME = 'Pickup Truck Extended Cab (optional: 4 doors)';
export const MOCKUP_REFS = ['refs/kolmogorov-pickup.jpg', 'refs/kolmogorov-pickup-rear.jpg'] as const;

export function buildExtCabTruckSpecOverrides(fourDoor: boolean): Partial<TruckSpec> {
  return {
    id: 'pickup-ext-cab',
    label: fourDoor ? 'Pickup Truck Extended Cab (4-Door)' : 'Pickup Truck Extended Cab (2-Door)',
    shortLabel: fourDoor ? 'Ext Cab 4D' : 'Ext Cab 2D',
    lengthM: 5.3,
    hoodLenM: 1.32,
    cabLenM: 2.1,
    bedLenM: 1.88,
    doorLenFractionOfCab: fourDoor ? 0.44 : 0.52,
    rearDoors: fourDoor,
    rearDoorLenFractionOfCab: 0.28,
    frontAxleZ: 1.8,
    rearAxleZ: -1.5,
    baseMassKg: 1580,
  };
}

export function buildExtCabTruckSpec(fourDoor = false): TruckSpec {
  return { ...DEFAULT_TRUCK_SPEC, ...buildExtCabTruckSpecOverrides(fourDoor) } as TruckSpec;
}

export function buildPickupTruckExtCab(
  fourDoor = false,
  options: MasterHullOptions = {},
): PickupTruck2DoorModel {
  return buildPickupTruck2Door(buildExtCabTruckSpec(fourDoor), options);
}
