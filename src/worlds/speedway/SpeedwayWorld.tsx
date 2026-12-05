import React, { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import { RigidBody, TrimeshCollider } from '@react-three/rapier';
import { KHR_TRIMESH_FLAGS } from '@khr3/core';
import { disposeObjectTree } from '../../engine/massInertia';
import { createMaterials } from './materials';
import { createSpeedway } from './track';
import { createStuntPark } from './stunt-park';
import { createEnvironment } from './environment';
import { createAccessRoad } from './access-road';
import { SpeedwayPlayground, type PlaygroundTimeScale } from './SpeedwayPlayground';

const COLLIDABLE_PREFIXES = ['speedway-', 'stunt-', 'access-', 'world-ground'] as const;

function isCollidableSurface(name: string): boolean {
  return COLLIDABLE_PREFIXES.some((prefix) => name.startsWith(prefix));
}

export interface BakedTrimeshSlice {
  key: string;
  vertices: Float32Array;
  indices: Uint32Array;
}

export function extractWorldTrimesh(mesh: THREE.Mesh, key: string): BakedTrimeshSlice | null {
  const posAttr = mesh.geometry.getAttribute('position');
  if (!posAttr || posAttr.count < 3) return null;
  mesh.updateWorldMatrix(true, false);
  const mat = mesh.matrixWorld;
  const v = new THREE.Vector3();
  const vertices = new Float32Array(posAttr.count * 3);
  for (let i = 0; i < posAttr.count; i++) {
    v.fromBufferAttribute(posAttr, i).applyMatrix4(mat);
    vertices[i * 3] = v.x;
    vertices[i * 3 + 1] = v.y;
    vertices[i * 3 + 2] = v.z;
  }
  const indexAttr = mesh.geometry.getIndex();
  let indices: Uint32Array;
  if (indexAttr) {
    indices = new Uint32Array(indexAttr.count);
    for (let i = 0; i < indexAttr.count; i++) indices[i] = indexAttr.getX(i);
  } else {
    indices = new Uint32Array(posAttr.count);
    for (let i = 0; i < posAttr.count; i++) indices[i] = i;
  }
  return indices.length >= 3 ? { key, vertices, indices } : null;
}

export interface SpeedwayWorldProps {
  paused?: boolean;
  timeScale?: PlaygroundTimeScale;
}

export const SpeedwayWorld: React.FC<SpeedwayWorldProps> = ({ paused = false, timeScale = 1 }) => {
  const { collidable, decor, trimeshes } = useMemo(() => {
    const staging = new THREE.Group();
    const materials = createMaterials();
    const speedway = createSpeedway(staging, materials);
    createStuntPark(staging, materials);
    createEnvironment(staging, materials, speedway.sampler);
    createAccessRoad(staging, materials);

    staging.updateMatrixWorld(true);
    const collidableGroup = new THREE.Group();
    collidableGroup.name = 'speedway-collidable';
    const decorGroup = new THREE.Group();
    decorGroup.name = 'speedway-decor';

    const driveableMeshes: THREE.Mesh[] = [];
    staging.traverse((obj) => {
      if (obj instanceof THREE.Mesh && isCollidableSurface(obj.name)) {
        driveableMeshes.push(obj);
      }
    });
    const bakedTrimeshes: BakedTrimeshSlice[] = [];
    for (let i = 0; i < driveableMeshes.length; i++) {
      const m = driveableMeshes[i]!;
      for (const child of [...m.children]) {
        if (!(child instanceof THREE.Mesh && isCollidableSurface(child.name))) {
          decorGroup.attach(child);
        }
      }
      collidableGroup.attach(m);
      const slice = extractWorldTrimesh(m, `${m.name}_${i}`);
      if (slice) bakedTrimeshes.push(slice);
    }
    while (staging.children.length > 0) {
      decorGroup.add(staging.children[0]!);
    }
    return { collidable: collidableGroup, decor: decorGroup, trimeshes: bakedTrimeshes };
  }, []);

  useEffect(
    () => () => {
      disposeObjectTree(collidable);
      disposeObjectTree(decor);
    },
    [collidable, decor],
  );

  return (
    <>
      <RigidBody type="fixed" colliders={false} friction={1.05} restitution={0.08}>
        {trimeshes.map((t) => (
          <TrimeshCollider
            key={t.key}
            args={[t.vertices, t.indices, KHR_TRIMESH_FLAGS] as unknown as [Float32Array, Uint32Array]}
          />
        ))}
        <primitive object={collidable} dispose={null} />
      </RigidBody>
      <primitive object={decor} dispose={null} />
      <SpeedwayPlayground paused={paused} timeScale={timeScale} />
    </>
  );
};
