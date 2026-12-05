import React, { useEffect } from 'react';
import * as THREE from 'three';

export const KolmoEdgeOverlay: React.FC<{ root: THREE.Object3D }> = ({ root }) => {
  useEffect(() => {
    const darkInkMat = new THREE.LineBasicMaterial({ color: 0x05070d, transparent: true, opacity: 0.88, depthWrite: false });
    const cyanInkMat = new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.58, depthWrite: false });

    const geos: THREE.EdgesGeometry[] = [];
    const attached: { seg: THREE.LineSegments; src: THREE.Mesh }[] = [];

    root.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh) || !obj.geometry) return;
      const m = Array.isArray(obj.material) ? obj.material[0] : obj.material;
      const std = m as THREE.MeshStandardMaterial | undefined;
      if (!std || std.transparent || std.name === 'Mat_Glass' || std.name === 'Mat_MirrorPlane') return;
      const lum = std.color ? 0.2126 * std.color.r + 0.7152 * std.color.g + 0.0722 * std.color.b : 0.5;
      const eGeo = new THREE.EdgesGeometry(obj.geometry, 18);
      const seg = new THREE.LineSegments(eGeo, lum < 0.07 ? cyanInkMat : darkInkMat);
      seg.renderOrder = 1;
      seg.scale.setScalar(1.001);
      seg.raycast = () => {};
      obj.add(seg);
      geos.push(eGeo);
      attached.push({ seg, src: obj });
    });

    return () => {
      for (const { seg, src } of attached) src.remove(seg);
      for (const g of geos) g.dispose();
      darkInkMat.dispose();
      cyanInkMat.dispose();
    };
  }, [root]);

  return null;
};
