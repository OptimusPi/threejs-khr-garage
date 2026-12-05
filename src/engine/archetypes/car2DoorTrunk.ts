import type { ArchetypeSpec } from '../vehicleSpecs';

export const spec: ArchetypeSpec = {
    id: 'car-2door-trunk', label: 'Kolmogorov Coupe', shortLabel: 'Coupe',
    lengthM: 4.45, widthM: 1.78, chassisBottomY: 0.24, beltlineY: 0.86, roofY: 1.38,
    hoodLenM: 1.24, cabLenM: 2.16, rearLenM: 1.05,
    hoodSlopeDeg: 7.5, windshieldDeg: 54, backlightDeg: 52, tumblehomeDeg: 13, approachDeg: 26, departureDeg: 24,
    noseTaperRatio: 0.09, tailTaperRatio: 0.08, rockerTuckM: 0.05, trunkSlopeDeg: 12, tailRakeDeg: 14,
    axleZList: [1.36, -1.34], defaultThrusters: false, baseMassKg: 1360, engineHp: 272,
  };
