/**
 * Archetype 5: Minivan (4 door, with 2 sliding doors)
 *
 * INTENTIONALLY EMPTY STUB — DO NOT IMPLEMENT until `pickupTruck2Door.ts` is approved.
 * Mockup: `refs/kolmogorov-minivan.jpg`
 *
 * SLIDING DOOR MOTION HINT (when implementing later):
 * Use 2 linear motion paths to open each sliding door instead of a curve:
 *   1. Pop straight out of the van body along ±X into an `unlatched` state.
 *   2. Slide straight sideways/rearward along Z.
 * Gives a crisp mechanical "click-clack" feel and lets `unlatched` be its own popped-out state.
 */

export const ARCHETYPE_ID = 'minivan' as const;
export const ARCHETYPE_NAME = 'Minivan (4 door, with 2 sliding doors)';
export const MOCKUP_REFS = ['refs/kolmogorov-minivan.jpg'] as const;
