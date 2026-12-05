import type { ArchetypeSpec } from '../vehicleSpecs';

export const spec: ArchetypeSpec = {
    id: 'minivan', label: 'Kolmogorov Minivan', shortLabel: 'Minivan',
    lengthM: 4.98, widthM: 1.94, chassisBottomY: 0.24, beltlineY: 1.04, roofY: 1.86,
    hoodLenM: 0.98, cabLenM: 3.68, rearLenM: 0.32,
    hoodSlopeDeg: 7.5, windshieldDeg: 54, backlightDeg: 84, tumblehomeDeg: 6, approachDeg: 26, departureDeg: 24,
    noseTaperRatio: 0.09, tailTaperRatio: 0.08, rockerTuckM: 0.05, trunkSlopeDeg: 0, tailRakeDeg: 14,
    axleZList: [1.52, -1.56], defaultThrusters: false, baseMassKg: 1820, engineHp: 272,
  };
