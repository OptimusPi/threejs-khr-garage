import React, { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { Bvh, Line } from '@react-three/drei';
import { ThreeEvent, useFrame } from '@react-three/fiber';
import { damp } from 'maath/easing';
import type { HighPolyGuideBvh } from '../engine/bvhSurfaceSnap';
import { compileTracedShellGroup, type TraceShellState } from '../engine/shellTracer';
import { sampleSurfaceIntersection } from '../engine/traceMath';

interface TraceSceneLayerProps {
  guide: HighPolyGuideBvh | null;
  traceState: TraceShellState;
  doorsOpen: boolean;
  onClickSurfaceDot: (pt: [number, number, number], normal: [number, number, number]) => void;
}

function sampleFromEvent(
  e: ThreeEvent<PointerEvent | MouseEvent>
): { point: [number, number, number]; normal: [number, number, number] } | null {
  if (!e.face) return null;
  return sampleSurfaceIntersection(e.point, e.face.normal, e.ray.direction, e.object.matrixWorld);
}

export const TraceSceneLayer: React.FC<TraceSceneLayerProps> = ({
  guide,
  traceState,
  doorsOpen,
  onClickSurfaceDot,
}) => {
  const doorProg = useRef(0);
  const hoverDotRef = useRef<THREE.Mesh | null>(null);
  const { rubberGeo, rubberLine } = useMemo(() => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3));
    const mat = new THREE.LineBasicMaterial({ color: '#fde047', depthTest: false });
    const ln = new THREE.Line(g, mat);
    ln.visible = false;
    ln.raycast = () => {};
    return { rubberGeo: g, rubberLine: ln };
  }, []);

  const compiled = useMemo(() => compileTracedShellGroup(traceState), [traceState]);

  useEffect(
    () => () => {
      rubberGeo.dispose();
      (rubberLine.material as THREE.Material).dispose();
    },
    [rubberGeo, rubberLine]
  );

  useEffect(() => {
    return () => {
      compiled.root.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.geometry?.dispose();
          if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
          else obj.material?.dispose();
        }
      });
    };
  }, [compiled]);

  useFrame((_, rawDt) => {
    damp(doorProg, 'current', doorsOpen ? 1 : 0, 0.14, rawDt);
    const p = doorProg.current;
    for (const j of compiled.joints) {
      const piv = compiled.pivotsByName.get(j.nodeName);
      if (!piv) continue;
      const angle = j.limits[0] < 0 ? j.limits[0] * p : j.limits[1] * p;
      piv.rotation.set(j.axis[0] * angle, j.axis[1] * angle, j.axis[2] * angle);
    }
  });

  const vertMap = useMemo(() => new Map(traceState.vertices.map((v) => [v.id, v])), [traceState.vertices]);
  const draftPts = useMemo(
    () =>
      traceState.draftVertexIds
        .map((id) => vertMap.get(id)?.pos)
        .filter((p): p is [number, number, number] => Boolean(p)),
    [traceState.draftVertexIds, vertMap]
  );
  const draftPtsRef = useRef(draftPts);
  draftPtsRef.current = draftPts;

  useEffect(() => {
    if (draftPts.length === 0) {
      rubberLine.visible = false;
    }
  }, [draftPts, rubberLine]);

  const draftSet = useMemo(() => new Set(traceState.draftVertexIds), [traceState.draftVertexIds]);

  const activeSharedEdgePts = useMemo(() => {
    if (traceState.openEdges.length === 0) return null;
    const edge = traceState.openEdges[traceState.activeOpenEdgeIdx % traceState.openEdges.length];
    if (!edge) return null;
    const p0 = vertMap.get(edge.v0)?.pos;
    const p1 = vertMap.get(edge.v1)?.pos;
    return p0 && p1 ? [p0, p1] : null;
  }, [traceState.openEdges, traceState.activeOpenEdgeIdx, vertMap]);

  const sharedVertSet = useMemo(() => {
    if (traceState.openEdges.length === 0) return new Set<number>();
    const edge = traceState.openEdges[traceState.activeOpenEdgeIdx % traceState.openEdges.length];
    return edge ? new Set([edge.v0, edge.v1]) : new Set<number>();
  }, [traceState.openEdges, traceState.activeOpenEdgeIdx]);

  const hideHover = () => {
    if (hoverDotRef.current) hoverDotRef.current.visible = false;
    rubberLine.visible = false;
  };

  const handleMove = (e: ThreeEvent<PointerEvent>) => {
    if (!guide) return;
    e.stopPropagation();
    const hit = sampleFromEvent(e);
    if (!hit) {
      hideHover();
      return;
    }
    const [hx, hy, hz] = hit.point;
    if (hoverDotRef.current) {
      hoverDotRef.current.position.set(hx, hy, hz);
      hoverDotRef.current.visible = true;
    }
    const pts = draftPtsRef.current;
    if (pts.length >= 1) {
      const attr = rubberGeo.attributes.position as THREE.BufferAttribute;
      const arr = attr.array as Float32Array;
      const last = pts[pts.length - 1];
      const first = pts[0];
      arr[0] = last[0]; arr[1] = last[1]; arr[2] = last[2];
      arr[3] = hx; arr[4] = hy; arr[5] = hz;
      arr[6] = first[0]; arr[7] = first[1]; arr[8] = first[2];
      attr.needsUpdate = true;
      rubberGeo.setDrawRange(0, pts.length >= 2 ? 3 : 2);
      rubberGeo.computeBoundingSphere();
      rubberLine.visible = true;
    }
  };

  const handleClick = (e: ThreeEvent<MouseEvent>) => {
    if (!guide || e.delta > 4) return;
    e.stopPropagation();
    const hit = sampleFromEvent(e);
    if (hit) onClickSurfaceDot(hit.point, hit.normal);
  };

  return (
    <group>
      {/* Translucent High-Poly Ghost Guide */}
      {guide && (
        <Bvh firstHitOnly>
          <primitive
            object={guide.ghostGroup}
            dispose={null}
            onPointerMove={handleMove}
            onClick={handleClick}
            onPointerLeave={hideHover}
          />
        </Bvh>
      )}

      {/* Extruded Watertight Paper-Shell Panels */}
      <primitive object={compiled.root} dispose={null} />

      {/* Highlighted Shared Boundary Edge Cue (Cyan Beam) */}
      {activeSharedEdgePts && (
        <Line points={activeSharedEdgePts} color="#22d3ee" lineWidth={4.5} />
      )}

      {/* Shared C0 Seam Vertices */}
      {traceState.vertices.map((v) => {
        const inDraft = draftSet.has(v.id);
        const onShared = sharedVertSet.has(v.id);
        return (
          <mesh
            key={v.id}
            position={v.pos}
            onClick={(e) => {
              if (e.delta > 4) return;
              e.stopPropagation();
              onClickSurfaceDot(v.pos, v.normal);
            }}
          >
            <octahedronGeometry args={[onShared ? 0.056 : inDraft ? 0.048 : 0.034, 0]} />
            <meshBasicMaterial color={onShared ? '#22d3ee' : inDraft ? '#facc15' : '#38bdf8'} />
          </mesh>
        );
      })}

      {/* Committed Draft Segments */}
      {draftPts.length >= 2 && (
        <Line points={draftPts} color="#facc15" lineWidth={2.5} />
      )}

      {/* Imperative Rubberband Closing Preview (zero React setState on pointer move) */}
      <primitive object={rubberLine} />

      {/* Imperative Live BVH Surface Cursor Dot */}
      <mesh ref={hoverDotRef} visible={false} raycast={() => {}}>
        <octahedronGeometry args={[0.04, 0]} />
        <meshBasicMaterial color="#4ade80" />
      </mesh>
    </group>
  );
};
