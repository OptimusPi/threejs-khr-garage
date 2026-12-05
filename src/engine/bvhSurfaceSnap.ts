import * as THREE from 'three';
import { extractAndDecimateMeshes } from './meshDecimator';

export interface HighPolyGuideBvh {
  ghostGroup: THREE.Group;
  boundsSizeM: [number, number, number];
  triCount: number;
  rawTriCount?: number;
  setGhostOpacity: (opacity: number) => void;
  dispose: () => void;
}

export function buildHighPolyGuideBvh(
  sourceRoot: THREE.Object3D,
  opts: { rotDeg: [number, number, number]; targetLengthM: number; maxTargetTris?: number },
  maxTargetTrisOverride?: number
): HighPolyGuideBvh {
  const clone = sourceRoot.clone(true);
  clone.rotation.set(
    THREE.MathUtils.degToRad(opts.rotDeg[0]),
    THREE.MathUtils.degToRad(opts.rotDeg[1]),
    THREE.MathUtils.degToRad(opts.rotDeg[2])
  );
  clone.updateMatrixWorld(true);

  const rawBox = new THREE.Box3().setFromObject(clone);
  const rawSize = new THREE.Vector3(), rawCenter = new THREE.Vector3();
  rawBox.getSize(rawSize);
  rawBox.getCenter(rawCenter);
  const isIdentityGuide =
    opts.targetLengthM <= 0 && opts.rotDeg[0] === 0 && opts.rotDeg[1] === 0 && opts.rotDeg[2] === 0;
  const scale = opts.targetLengthM > 0 ? opts.targetLengthM / Math.max(rawSize.z, rawSize.x, 1e-4) : 1;

  const bakeMat = isIdentityGuide
    ? new THREE.Matrix4()
    : new THREE.Matrix4()
        .makeScale(scale, scale, scale)
        .multiply(new THREE.Matrix4().makeTranslation(-rawCenter.x, -rawBox.min.y, -rawCenter.z));

  const maxTris = maxTargetTrisOverride ?? opts.maxTargetTris ?? 120_000;
  const { rawTriCount, triCount, positions, normals } = extractAndDecimateMeshes(clone, bakeMat, maxTris, false);

  const ghostGeo = new THREE.BufferGeometry();
  ghostGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  ghostGeo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  ghostGeo.computeBoundingBox();

  const ghostMat = new THREE.MeshStandardMaterial({
    color: 0x94a3b8, roughness: 0.7, metalness: 0.1,
    flatShading: true, transparent: true, opacity: 0.28, depthWrite: false,
  });
  const wireMat = triCount <= 45_000
    ? new THREE.MeshBasicMaterial({ color: 0x475569, wireframe: true, transparent: true, opacity: 0.16, depthWrite: false })
    : null;

  const ghostGroup = new THREE.Group();
  ghostGroup.name = 'HighPolyGhostGuide';
  ghostGroup.add(new THREE.Mesh(ghostGeo, ghostMat));
  if (wireMat) {
    const wireMesh = new THREE.Mesh(ghostGeo, wireMat);
    wireMesh.raycast = () => {};
    ghostGroup.add(wireMesh);
  }

  const sz = new THREE.Vector3();
  ghostGeo.boundingBox?.getSize(sz);

  return {
    ghostGroup,
    boundsSizeM: [round3(sz.x), round3(sz.y), round3(sz.z)],
    triCount,
    rawTriCount,
    setGhostOpacity: (opacity: number) => {
      ghostGroup.visible = opacity > 0.01;
      ghostMat.opacity = opacity;
      if (wireMat) wireMat.opacity = opacity * 0.55;
    },
    dispose: () => {
      ghostGeo.dispose();
      ghostMat.dispose();
      wireMat?.dispose();
    },
  };
}

const round3 = (n: number) => Math.round(n * 1000) / 1000;
