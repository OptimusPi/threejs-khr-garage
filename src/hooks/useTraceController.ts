import { useCallback, useEffect, useRef, useState } from 'react';
import type * as THREE from 'three';
import { buildHighPolyGuideBvh, type HighPolyGuideBvh } from '../engine/bvhSurfaceSnap';
import {
  createEmptyTraceState,
  cycleSharedRingEdge,
  findOrAddTraceVertex,
  RING_SEQUENCE,
  sealDraftPanel,
  type TraceShellState,
} from '../engine/shellTracer';

export function useTraceController(proceduralRoot: THREE.Group) {
  const guideRef = useRef<HighPolyGuideBvh | null>(null);
  const [guideVersion, setGuideVersion] = useState(0);
  const [traceState, setTraceState] = useState<TraceShellState>(createEmptyTraceState);
  const [stepIdx, setStepIdx] = useState(0);
  const [wallThicknessCm, setWallThicknessCm] = useState(4);
  const [ghostOpacity, setGhostOpacity] = useState(0.28);

  useEffect(() => () => guideRef.current?.dispose(), []);

  const loadGuideFromObject = useCallback(
    (root: THREE.Object3D, opts: { rotDeg: [number, number, number]; targetLengthM: number; maxTargetTris?: number }) => {
      guideRef.current?.dispose();
      const bvh = buildHighPolyGuideBvh(root, opts);
      bvh.setGhostOpacity(ghostOpacity);
      guideRef.current = bvh;
      setGuideVersion((v) => v + 1);
      return bvh;
    },
    [ghostOpacity]
  );

  const useProceduralAsGuide = useCallback(() => {
    loadGuideFromObject(proceduralRoot, { rotDeg: [0, 0, 0], targetLengthM: 0 });
  }, [loadGuideFromObject, proceduralRoot]);

  const updateGhostOpacity = useCallback((op: number) => {
    setGhostOpacity(op);
    guideRef.current?.setGhostOpacity(op);
  }, []);

  const addSurfaceDot = useCallback((pt: [number, number, number], normal: [number, number, number]) => {
    setTraceState((prev) => {
      const { state: s1, vertexId } = findOrAddTraceVertex(prev, pt, normal);
      if (s1.draftVertexIds[s1.draftVertexIds.length - 1] === vertexId) return s1;
      return { ...s1, draftVertexIds: [...s1.draftVertexIds, vertexId] };
    });
  }, []);

  const sealCurrentPanel = useCallback(() => {
    const spec = RING_SEQUENCE[stepIdx % RING_SEQUENCE.length];
    const minDots = spec.bridgeCenter ? 2 : 3;
    setTraceState((prev) => {
      if (prev.draftVertexIds.length < minDots) return prev;
      return sealDraftPanel(prev, {
        name: spec.name,
        role: spec.role,
        colorHex: spec.colorHex,
        thicknessM: wallThicknessCm / 100,
        mirrorX: spec.mirrorX,
        bridgeCenter: spec.bridgeCenter,
        hinged: spec.hinged,
      });
    });
    setStepIdx((i) => i + 1);
  }, [stepIdx, wallThicknessCm]);

  const cycleEdge = useCallback(() => {
    setTraceState((prev) => cycleSharedRingEdge(prev));
  }, []);

  const popDraftDot = useCallback(() => {
    setTraceState((prev) => ({ ...prev, draftVertexIds: prev.draftVertexIds.slice(0, -1) }));
  }, []);

  const clearDraft = useCallback(() => {
    setTraceState((prev) => ({ ...prev, draftVertexIds: [] }));
  }, []);

  const resetAll = useCallback(() => {
    setTraceState(createEmptyTraceState());
    setStepIdx(0);
  }, []);

  const restoreTraceSnapshot = useCallback(
    (snapshot: { state: TraceShellState; stepIdx: number; wallThicknessCm: number } | null) => {
      if (!snapshot) {
        setTraceState(createEmptyTraceState());
        setStepIdx(0);
        setWallThicknessCm(4);
        return;
      }
      setTraceState(snapshot.state);
      setStepIdx(snapshot.stepIdx);
      setWallThicknessCm(snapshot.wallThicknessCm);
    },
    [],
  );

  void guideVersion;
  return {
    guide: guideRef.current,
    traceState,
    stepIdx,
    wallThicknessCm,
    ghostOpacity,
    setStepIdx,
    setWallThicknessCm,
    updateGhostOpacity,
    loadGuideFromObject,
    useProceduralAsGuide,
    addSurfaceDot,
    sealCurrentPanel,
    cycleEdge,
    popDraftDot,
    clearDraft,
    resetAll,
    restoreTraceSnapshot,
  };
}
