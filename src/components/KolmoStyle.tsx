import React, { useEffect } from 'react';
import * as THREE from 'three';
import { applyKolmoStyle } from '../engine/kolmoStyle';
import { KolmoEdgeOverlay } from './KolmoEdgeOverlay';

export interface KolmoStyleProps {
  root: THREE.Object3D;
  enabled: boolean;
}

export const KolmoStyle: React.FC<KolmoStyleProps> = ({
  root,
  enabled,
}) => {
  useEffect(() => {
    if (!enabled) return;
    const handle = applyKolmoStyle(root);
    return () => handle.dispose();
  }, [root, enabled]);

  if (!enabled) return null;
  return <KolmoEdgeOverlay root={root} />;
};
