import { useEffect, useMemo } from 'react';
import { useFrame } from '@react-three/fiber';
import { Matrix4, type Object3D } from 'three';
import type { BuiltBodyRig } from '../engine/seatedDriver';
import { createSeatedDriver } from '../engine/seatedDriver';

export function SeatedDriver({ body, vehicle }: { body: BuiltBodyRig; vehicle: Object3D }) {
  const fitted = useMemo(() => {
    vehicle.updateWorldMatrix(true, true);
    return vehicle.getObjectByName('IK_Hips_Driver') ? createSeatedDriver(body, vehicle) : null;
  }, [body, vehicle]);
  const inverse = useMemo(() => new Matrix4(), []);
  useEffect(() => () => fitted?.dispose(), [fitted]);
  useFrame(() => {
    if (!fitted?.root.parent) return;
    const { root, seat } = fitted;
    seat.updateWorldMatrix(true, false);
    root.parent!.updateWorldMatrix(true, false);
    root.matrix.multiplyMatrices(inverse.copy(root.parent!.matrixWorld).invert(), seat.matrixWorld);
    root.matrixAutoUpdate = false;
    root.matrixWorldNeedsUpdate = true;
  });
  return fitted ? <primitive object={fitted.root} dispose={null} /> : null;
}
