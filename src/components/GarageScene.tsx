const LazySeatedDriver = React.lazy(() => import('./SeatedDriver').then((m) => ({ default: m.SeatedDriver })));
import type { BuiltBodyRig } from '../engine/seatedDriver';
import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { Canvas, ThreeEvent, useFrame, useThree } from '@react-three/fiber';
import { Bvh, Environment, GizmoHelper, GizmoViewport, Grid, Html, Lightformer, Line, OrbitControls, OrthographicCamera, PerspectiveCamera, StatsGl, TransformControls } from '@react-three/drei';
import { damp } from 'maath/easing';
import { type KhrAssetBundle } from '@khr3/core';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import { wheelContactPlaneY, type GarageMode, type PartOffsetMap, type VehicleArchetypeId } from '../engine/vehicleSpecs';
import { computeCenteredFlipY, computePerspectiveCameraFit } from '../engine/cameraMath';
import type { BuiltVehicleRig } from '../engine/vehicleBuilder';
import {
  appendFilledTriangles, findChassisPartId, findNearestMeshVertex, floodFillPart, isolatePaintPart,
  knifeCutPolygon, paintBrushStroke, paintExactFace, paintTopologicalIsland, pushPaintUndo, syncPaintColors,
  type PaintableMeshSession,
} from '../engine/paintSegmenter';
import { compilePaintSessionToVehicleRig, cutWheelCylinderAtPoint } from '../engine/paintVehicleRig';
import { animateRigJoints } from '../engine/jointActuation';
import { PhysicsOverlays } from './PhysicsOverlays';
import { KolmoStyle } from './KolmoStyle';
import { SocketGhostPreviews } from './SocketGhostPreviews';
import type { TestPadGravityId } from './TestPadSceneLayer';
import type { TestWorldId } from '../worlds/speedway/worldMath';
import type { HighPolyGuideBvh } from '../engine/bvhSurfaceSnap';
import type { TraceShellState } from '../engine/shellTracer';
import { applyHiddenPartNames, nextHiddenPartNames } from '../engine/partVisibility';
import {
  applyXrayToRig,
  clearJointScrub,
  dirtyBuildRef,
  doorsTargetRef,
  ensureLiveRigReady,
  flippedRef,
  hiddenPartsRef,
  liveBasePosMapRef,
  liveLoadoutRef,
  liveRigRef,
  partOffsetsRef,
  perJointProgressMapRef,
  perJointTargetMapRef,
  steerSweepRef,
  syncBuildRigInPlace,
  throttlePulseRef,
  windowsTargetRef,
  xrayRef,
} from '../engine/garageLiveState';
import {
  BuildPartMenuUikit,
  closeBuildPartMenuSignal,
  openBuildPartMenuSignal,
  setHiddenCountSignal,
  type BuildPartAction,
} from './BuildPartMenu';
import type { EvolutionSceneLayerProps } from './EvolutionSceneLayer';

const LazyTraceSceneLayer = React.lazy(() => import('./TraceSceneLayer').then((m) => ({ default: m.TraceSceneLayer })));
const LazyTestPadSceneLayer = React.lazy(() => import('./TestPadSceneLayer'));
const LazyEvolutionSceneLayer = React.lazy(() => import('./EvolutionSceneLayer'));
export type PaintToolMode = 'knife' | 'face' | 'island' | 'brush' | 'fill' | 'wheel' | 'hole' | 'eyedropper';
export type PaintSnapView = 'left' | 'right' | 'top' | 'front' | 'rear' | 'iso';

export interface GarageSceneProps {
  orthoCamera?: boolean;
  kolmoStyle?: boolean;
  mode: GarageMode;
  archetype?: VehicleArchetypeId;
  driver?: BuiltBodyRig | null;
  rig: BuiltVehicleRig;
  testRig: BuiltVehicleRig;
  nativeTestBundle?: KhrAssetBundle | null;
  partOffsets?: PartOffsetMap;
  paintSession: PaintableMeshSession | null;
  paintVersion?: number;
  paintWireframe?: boolean;
  doorsOpen: boolean; windowsOpen: boolean; flipped: boolean; xray: boolean;
  showPhysicsOverlays: boolean; showIkDots: boolean; steerSweep: boolean; throttlePulse: boolean;
  gravityId?: TestPadGravityId; padPaused?: boolean; padTimeScale?: number; ecctrlDebug?: boolean;
  worldId?: TestWorldId;
  fireSlugNonce?: number; resetPadNonce?: number; testTelemetryRef: React.RefObject<HTMLSpanElement | null>;
  selectedPartName: string | null; onSelectPart: (name: string | null) => void;
  onToggleDoors: () => void;
  onPartOffsetCommit: (partName: string, offset: [number, number, number]) => void;
  onResetPartOffset?: (partName: string) => void;
  paintTool: PaintToolMode;
  brushThrough: boolean;
  activePaintPartId: number;
  brushRadiusM: number;
  onPickPaintPartId: (partId: number) => void;
  onPaintMutated: (msg?: string) => void;
  traceGuide: HighPolyGuideBvh | null; traceState: TraceShellState;
  onTraceDot: (pt: [number, number, number], normal: [number, number, number]) => void;
  evoProps?: EvolutionSceneLayerProps;
}

const _tmpVec = new THREE.Vector3(), _tmpNormal = new THREE.Vector3(), _invMat = new THREE.Matrix4();
const _flipBox = new THREE.Box3();
const _dampScalar = { v: 0 };

interface InnerProps extends GarageSceneProps {
  cameraRef: React.RefObject<THREE.Camera | null>;
  snapViewRequest: { view: PaintSnapView; nonce: number } | null;
  onOpenBuildPartMenu: (partName: string, worldPos: [number, number, number]) => void;
}

const SceneInner: React.FC<InnerProps> = ({
  orthoCamera = false, kolmoStyle = false, mode, archetype = 'pickup', driver, rig, testRig, nativeTestBundle = null, partOffsets, paintSession, paintVersion = 0, paintWireframe = false,
  doorsOpen, windowsOpen, flipped, xray, showPhysicsOverlays, showIkDots, steerSweep, throttlePulse,
  gravityId = 'earth', padPaused = false, padTimeScale = 1, ecctrlDebug = false, worldId = 'speedway',
  fireSlugNonce = 0, resetPadNonce = 0, testTelemetryRef, selectedPartName, onSelectPart,
  onToggleDoors, onPartOffsetCommit, paintTool, brushThrough, activePaintPartId, brushRadiusM,
  onPickPaintPartId, onPaintMutated, traceGuide, traceState, onTraceDot, evoProps, cameraRef, snapViewRequest,
  onOpenBuildPartMenu,
}) => {
  const { camera, controls, size } = useThree();
  cameraRef.current = camera;
  const orbit = controls as OrbitControlsImpl | null;
  const doorProgress = useRef(0), windowProgress = useRef(0), wheelSpin = useRef(0), steerPhase = useRef(0), paintingRef = useRef(false);
  const flipGroupRef = useRef<THREE.Group | null>(null);
  const sceneRigHostRef = useRef<THREE.Group | null>(null);
  const gridGroupRef = useRef<THREE.Group | null>(null);
  const flipRollRef = useRef(0);
  const flipYCurRef = useRef(0);
  const flipYTargetRef = useRef(0);
  const appliedXrayRef = useRef<boolean | null>(null);
  const mutatedRafRef = useRef<number | null>(null);
  const previewBasePosRef = useRef<Map<string, THREE.Vector3>>(new Map());
  const hoveredPartRef = useRef<string | null>(null);
  const hoverLoopRef = useRef<THREE.LineLoop | null>(null);
  const hoverFillRef = useRef<THREE.Mesh | null>(null);
  const hoverGeo = useMemo(() => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3));
    return g;
  }, []);
  useEffect(() => () => {
    if (mutatedRafRef.current !== null) cancelAnimationFrame(mutatedRafRef.current);
    hoverGeo.dispose();
  }, [hoverGeo]);
  const [holePts, setHolePts] = useState<[number, number, number][]>([]);
  const [partBubble, setPartBubble] = useState<{ partId: number; pos: [number, number, number] } | null>(null);

  const paintPreviewRig = useMemo<BuiltVehicleRig | null>(() => {
    void paintVersion;
    if (mode !== 'paint' || !paintSession || !doorsOpen) return null;
    return compilePaintSessionToVehicleRig(paintSession);
  }, [mode, paintSession, doorsOpen, paintVersion]);

  useEffect(() => {
    if (!paintPreviewRig) {
      previewBasePosRef.current = new Map();
      return;
    }
    const map = new Map<string, THREE.Vector3>();
    for (const [name, obj] of paintPreviewRig.partsByName) map.set(name, obj.position.clone());
    previewBasePosRef.current = map;
    return () => paintPreviewRig.dispose();
  }, [paintPreviewRig]);

  const schedulePaintMutated = () => {
    if (mutatedRafRef.current !== null) return;
    mutatedRafRef.current = requestAnimationFrame(() => {
      mutatedRafRef.current = null;
      onPaintMutated();
    });
  };

  useEffect(() => {
    setHolePts([]);
    if (hoverLoopRef.current) hoverLoopRef.current.visible = false;
    if (hoverFillRef.current) hoverFillRef.current.visible = false;
    setPartBubble(null);
  }, [mode, paintSession, paintTool]);

  useEffect(() => {
    if (!snapViewRequest || mode !== 'paint') return;
    const [w, h, l] = paintSession?.boundsSizeM ?? [1.8, 1.5, 4.5];
    const span = Math.max(w, h, l, 2.5);
    const cy = h * 0.46;
    const d = span * 1.38;
    switch (snapViewRequest.view) {
      case 'left': camera.position.set(d, cy + 0.1, 0); break;
      case 'right': camera.position.set(-d, cy + 0.1, 0); break;
      case 'top': camera.position.set(0, d * 1.15, -0.02); break;
      case 'front': camera.position.set(0, cy + 0.15, d); break;
      case 'rear': camera.position.set(0, cy + 0.15, -d); break;
      case 'iso': camera.position.set(d * 0.72, Math.max(1.8, d * 0.45), d * 0.78); break;
    }
    if (orbit) {
      orbit.target.set(0, cy, 0);
      orbit.update();
    } else {
      camera.lookAt(0, cy, 0);
    }
  }, [snapViewRequest, mode, paintSession, camera, orbit]);

  useEffect(() => {
    const onUp = () => {
      if (paintingRef.current) {
        paintingRef.current = false;
        if (orbit) orbit.enabled = true;
      }
    };
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      if (paintingRef.current) {
        paintingRef.current = false;
        if (orbit) orbit.enabled = true;
      }
    };
  }, [orbit]);

  // Sync discrete React toggle props into mutable live refs read directly inside `useFrame`.
  const prevDoorsOpenRef = useRef(doorsOpen);
  const prevWindowsOpenRef = useRef(windowsOpen);
  useEffect(() => {
    doorsTargetRef.current = doorsOpen ? 1 : 0;
    if (prevDoorsOpenRef.current !== doorsOpen) {
      prevDoorsOpenRef.current = doorsOpen;
      clearJointScrub();
    }
  }, [doorsOpen]);
  useEffect(() => {
    windowsTargetRef.current = windowsOpen ? 1 : 0;
    if (prevWindowsOpenRef.current !== windowsOpen) {
      prevWindowsOpenRef.current = windowsOpen;
      clearJointScrub();
    }
  }, [windowsOpen]);
  useEffect(() => {
    xrayRef.current = xray;
  }, [xray]);
  useEffect(() => {
    flippedRef.current = flipped;
    const active = liveRigRef.current ?? rig;
    flipYTargetRef.current = flipped ? computeCenteredFlipY(_flipBox.setFromObject(active.root)) : 0;
  }, [flipped, rig]);
  useEffect(() => {
    steerSweepRef.current = steerSweep;
  }, [steerSweep]);
  useEffect(() => {
    throttlePulseRef.current = throttlePulse;
  }, [throttlePulse]);

  // Mount persistent Build rig inside `sceneRigHostRef` whenever entering Build mode.
  useEffect(() => {
    if (mode !== 'build') return;
    const host = sceneRigHostRef.current;
    if (!host) return;
    const active = ensureLiveRigReady(host);
    applyHiddenPartNames(active, hiddenPartsRef.current);
    applyXrayToRig(active, xrayRef.current);
    appliedXrayRef.current = xrayRef.current;
    flipYTargetRef.current = flippedRef.current ? computeCenteredFlipY(_flipBox.setFromObject(active.root)) : 0;
    if (gridGroupRef.current) {
      gridGroupRef.current.position.y = wheelContactPlaneY(active.wheels) + 0.001;
    }
  }, [mode, rig]);

  const sizeRef = useRef(size);
  sizeRef.current = size;

  useEffect(() => {
    if (mode === 'test' || mode === 'evolve' || !(camera instanceof THREE.PerspectiveCamera)) return;
    const { width, height } = sizeRef.current;
    if (width <= 0 || height <= 0) return;
    const activeRoot = (liveRigRef.current ?? rig).root;
    const fit = computePerspectiveCameraFit(
      new THREE.Box3().setFromObject(activeRoot),
      width / height,
      camera.fov,
      [0.88, 0.46, 1]
    );
    camera.position.fromArray(fit.position);
    if (orbit) {
      orbit.target.fromArray(fit.target);
      orbit.update();
    } else {
      camera.lookAt(new THREE.Vector3(...fit.target));
    }
  }, [camera, orbit, mode, archetype]);

  useFrame((_, rawDt) => {
    const dt = Math.min(rawDt, 0.05);
    if (mode === 'paint') {
      if (!paintPreviewRig) {
        doorProgress.current = 0;
        return;
      }
      damp(doorProgress, 'current', 1, 0.14, rawDt);
      wheelSpin.current += dt * 8;
      animateRigJoints(paintPreviewRig, previewBasePosRef.current, doorProgress.current);
      for (const w of paintPreviewRig.wheels) {
        const wNode = paintPreviewRig.partsByName.get(w.name);
        if (wNode) wNode.rotation.x = wheelSpin.current;
      }
      return;
    }
    if (mode !== 'build') return;

    const host = sceneRigHostRef.current;
    if (dirtyBuildRef.current || !liveRigRef.current) {
      const synced = syncBuildRigInPlace(host, liveLoadoutRef.current, partOffsetsRef.current);
      if (synced) {
        appliedXrayRef.current = xrayRef.current;
        flipYTargetRef.current = flippedRef.current ? computeCenteredFlipY(_flipBox.setFromObject(synced.rig.root)) : 0;
        if (gridGroupRef.current) {
          gridGroupRef.current.position.y = wheelContactPlaneY(synced.rig.wheels) + 0.001;
        }
      }
    }

    const activeRig = liveRigRef.current;
    if (!activeRig) return;
    if (host && activeRig.root.parent !== host) {
      host.add(activeRig.root);
    }

    if (appliedXrayRef.current !== xrayRef.current) {
      applyXrayToRig(activeRig, xrayRef.current);
      appliedXrayRef.current = xrayRef.current;
    }

    damp(doorProgress, 'current', doorsTargetRef.current, 0.14, rawDt);
    damp(windowProgress, 'current', windowsTargetRef.current, 0.14, rawDt);

    for (const [jointName, targetVal] of perJointTargetMapRef.current.entries()) {
      const curVal = perJointProgressMapRef.current.get(jointName) ?? targetVal;
      _dampScalar.v = curVal;
      damp(_dampScalar, 'v', targetVal, 0.10, rawDt);
      perJointProgressMapRef.current.set(jointName, _dampScalar.v);
    }

    if (steerSweepRef.current) steerPhase.current += dt * 2.4;
    animateRigJoints(
      activeRig,
      liveBasePosMapRef.current,
      doorProgress.current,
      windowProgress.current,
      perJointProgressMapRef.current.size > 0 ? perJointProgressMapRef.current : undefined,
    );

    const fg = flipGroupRef.current;
    if (fg) {
      damp(flipRollRef, 'current', flippedRef.current ? Math.PI : 0, 0.14, rawDt);
      damp(flipYCurRef, 'current', flippedRef.current ? flipYTargetRef.current : 0, 0.14, rawDt);
      fg.rotation.z = flipRollRef.current;
      fg.position.y = flipYCurRef.current;
    }

    const steerAngle = steerSweepRef.current ? Math.sin(steerPhase.current) * 0.45 : 0;
    const steerWheel = activeRig.partsByName.get('steering_wheel');
    if (steerWheel) steerWheel.rotation.z = -steerAngle * 2;
    if (throttlePulseRef.current) wheelSpin.current += dt * 14;
    for (const w of activeRig.wheels) {
      const wNode = activeRig.partsByName.get(w.name);
      if (!wNode) continue;
      if (w.steer) wNode.rotation.y = steerAngle;
      if (throttlePulseRef.current && w.drive) wNode.rotation.x = wheelSpin.current;
    }
    if (throttlePulseRef.current) {
      for (const t of activeRig.thrusters) {
        const blade = activeRig.partsByName.get(t.name)?.getObjectByName(`${t.name}_blade`);
        if (blade) blade.rotation.y += dt * (t.invertTorque ? -36 : 36);
      }
    }
  });

  const activeBuildRig = liveRigRef.current ?? rig;
  const selectedObj = useMemo(
    () =>
      mode === 'build' && selectedPartName && !hiddenPartsRef.current.has(selectedPartName)
        ? activeBuildRig.partsByName.get(selectedPartName) ?? null
        : null,
    [mode, activeBuildRig, selectedPartName],
  );

  const updateHoverTri = (e: ThreeEvent<PointerEvent>) => {
    const loop = hoverLoopRef.current;
    const fill = hoverFillRef.current;
    if (!loop) return;
    if (mode !== 'paint' || !paintSession || paintPreviewRig || (paintTool !== 'face' && paintTool !== 'island' && paintTool !== 'hole')) {
      loop.visible = false;
      if (fill) fill.visible = false;
      return;
    }
    const fi = e.faceIndex ?? -1;
    if (fi < 0 || fi >= paintSession.triCount) {
      loop.visible = false;
      if (fill) fill.visible = false;
      return;
    }
    const pos = paintSession.geometry.attributes.position.array as Float32Array;
    const dstAttr = hoverGeo.attributes.position as THREE.BufferAttribute;
    const dst = dstAttr.array as Float32Array;
    const b = fi * 9;
    for (let i = 0; i < 9; i++) dst[i] = pos[b + i];
    dstAttr.needsUpdate = true;
    hoverGeo.computeBoundingSphere();
    loop.visible = true;
    if (fill) fill.visible = true;
  };

  const applyPaintAtEvent = (e: ThreeEvent<PointerEvent>, isDown: boolean) => {
    if (mode !== 'paint' || !paintSession || paintPreviewRig) return;
    if (isDown && e.button === 2) {
      e.stopPropagation();
      const fi = e.faceIndex ?? -1;
      if (fi >= 0 && fi < paintSession.triCount) {
        const pid = paintSession.triPartIds[fi];
        onPickPaintPartId(pid);
        setPartBubble({ partId: pid, pos: [e.point.x, e.point.y, e.point.z] });
      }
      return;
    }
    if (paintTool === 'knife') return;
    if (isDown && e.button !== 0) return;
    e.stopPropagation();
    const faceIdx = e.faceIndex ?? -1;
    const targetPid = e.altKey ? findChassisPartId(paintSession) : activePaintPartId;

    if (paintTool === 'eyedropper') {
      if (isDown && faceIdx >= 0 && faceIdx < paintSession.triCount) {
        const pid = paintSession.triPartIds[faceIdx];
        onPickPaintPartId(pid);
        setPartBubble({ partId: pid, pos: [e.point.x, e.point.y, e.point.z] });
      }
      return;
    }
    if (paintTool === 'hole') {
      if (isDown) {
        _invMat.copy(paintSession.mesh.matrixWorld).invert();
        _tmpVec.copy(e.point).applyMatrix4(_invMat);
        const snapped = findNearestMeshVertex(paintSession, _tmpVec, faceIdx);
        setHolePts((prev) => [...prev, snapped]);
      }
      return;
    }
    if (paintTool === 'wheel') {
      if (isDown) {
        _invMat.copy(paintSession.mesh.matrixWorld).invert();
        _tmpVec.copy(e.point).applyMatrix4(_invMat);
        if (cutWheelCylinderAtPoint(paintSession, _tmpVec, brushRadiusM) > 0) onPaintMutated();
      }
      return;
    }
    if (paintTool === 'island') {
      if (isDown && faceIdx >= 0) {
        pushPaintUndo(paintSession);
        if (paintTopologicalIsland(paintSession, faceIdx, targetPid) > 0) onPaintMutated();
      }
      return;
    }
    if (paintTool === 'fill') {
      if (isDown && faceIdx >= 0) {
        pushPaintUndo(paintSession);
        if (floodFillPart(paintSession, faceIdx, targetPid) > 0) onPaintMutated();
      }
      return;
    }
    if (isDown) {
      setPartBubble(null);
      pushPaintUndo(paintSession);
      paintingRef.current = true;
      if (orbit) orbit.enabled = false;
    }
    if (!paintingRef.current) return;
    if (paintTool === 'face') {
      if (faceIdx >= 0 && paintExactFace(paintSession, faceIdx, targetPid) > 0) {
        if (isDown) onPaintMutated();
        else schedulePaintMutated();
      }
      return;
    }
    _invMat.copy(paintSession.mesh.matrixWorld).invert();
    _tmpVec.copy(e.point).applyMatrix4(_invMat);
    if (e.face) _tmpNormal.copy(e.face.normal).normalize();
    if (paintBrushStroke(paintSession, _tmpVec, e.face ? _tmpNormal : null, targetPid, brushRadiusM, !brushThrough, faceIdx) > 0) {
      if (isDown) onPaintMutated();
      else schedulePaintMutated();
    }
  };

  const stopPainting = () => { if (paintingRef.current) { paintingRef.current = false; if (orbit) orbit.enabled = true; } };
  const bubblePart = partBubble && paintSession ? paintSession.parts.get(partBubble.partId) ?? null : null;
  const holeCentroid = useMemo<[number, number, number] | null>(() => {
    if (holePts.length === 0) return null;
    let x = 0, y = 0, z = 0;
    for (const p of holePts) { x += p[0]; y += p[1]; z += p[2]; }
    return [x / holePts.length, y / holePts.length, z / holePts.length];
  }, [holePts]);

  return (
    <>
      <color attach="background" args={[kolmoStyle ? '#161b26' : '#242936']} />
      <hemisphereLight args={['#f8fafc', '#64748b', kolmoStyle ? 1.15 : 0.8]} />
      <ambientLight intensity={kolmoStyle ? 0.55 : 0.22} />
      <directionalLight
        position={mode === 'evolve' || (mode === 'test' && worldId !== 'pad') ? [-520, 720, 380] : [10, 18, 12]}
        intensity={kolmoStyle ? 1.9 : mode === 'evolve' || (mode === 'test' && worldId !== 'pad') ? 1.85 : 1.45}
        castShadow
        shadow-mapSize={[2048, 2048]}
        shadow-camera-near={mode === 'evolve' || (mode === 'test' && worldId !== 'pad') ? 40 : 2}
        shadow-camera-far={mode === 'evolve' || (mode === 'test' && worldId !== 'pad') ? 1900 : 64}
        shadow-camera-left={mode === 'evolve' ? -700 : mode === 'test' ? (worldId !== 'pad' ? -560 : -28) : -6}
        shadow-camera-right={mode === 'evolve' ? 700 : mode === 'test' ? (worldId !== 'pad' ? 560 : 28) : 6}
        shadow-camera-top={mode === 'evolve' ? 700 : mode === 'test' ? (worldId !== 'pad' ? 560 : 28) : 6}
        shadow-camera-bottom={mode === 'evolve' ? -700 : mode === 'test' ? (worldId !== 'pad' ? -560 : -28) : -6}
        shadow-bias={-0.0003}
        shadow-normalBias={mode === 'evolve' || (mode === 'test' && worldId !== 'pad') ? 0.045 : 0.014}
      />
      <directionalLight position={[-10, 10, -12]} color={kolmoStyle ? '#bae6fd' : '#e2e8f0'} intensity={kolmoStyle ? 0.95 : 0.75} />
      <directionalLight position={[0, -8, 4]} color="#cbd5e1" intensity={kolmoStyle ? 0.65 : 0.35} />
      {!kolmoStyle && (
        <Environment resolution={64}>
          <Lightformer form="rect" intensity={2.2} color="#fff7ed" position={[0, 5, 4]} scale={[7, 3, 1]} rotation-x={Math.PI / 2} />
          <Lightformer form="rect" intensity={1.4} color="#dbeafe" position={[-5, 1, -2]} scale={[3, 5, 1]} rotation-y={Math.PI / 2} />
          <Lightformer form="rect" intensity={1.1} color="#fce7f3" position={[5, 2, 1]} scale={[2, 4, 1]} rotation-y={-Math.PI / 2} />
        </Environment>
      )}
      {mode !== 'test' && mode !== 'evolve' && (
        <group ref={gridGroupRef} position={[0, wheelContactPlaneY(activeBuildRig.wheels) + 0.001, 0]}>
          <Grid args={[24, 24]} cellSize={0.5} cellThickness={0.5} cellColor="#3b4254" sectionSize={2} sectionThickness={1} sectionColor="#525c73" fadeDistance={22} />
        </group>
      )}

      {mode === 'paint' && (
        <group position={[0, 0.015, 0]}>
          <mesh position={[0, 0, 2.7]} rotation={[Math.PI / 2, 0, 0]}>
            <cylinderGeometry args={[0.025, 0.025, 1.1, 8]} />
            <meshBasicMaterial color="#22d3ee" />
          </mesh>
          <mesh position={[0, 0, 3.35]} rotation={[Math.PI / 2, 0, 0]}>
            <coneGeometry args={[0.11, 0.28, 10]} />
            <meshBasicMaterial color="#22d3ee" />
          </mesh>
        </group>
      )}

      {mode === 'build' && (
        <Bvh firstHitOnly>
          <group
            ref={flipGroupRef}
            onClick={(e) => {
              e.stopPropagation();
              if (e.delta > 5) return;
              const active = liveRigRef.current ?? rig;
              const isVisible = (obj: THREE.Object3D | null): boolean => {
                for (let n: THREE.Object3D | null = obj; n; n = n.parent) {
                  if (!n.visible) return false;
                }
                return true;
              };
              const hit = e.intersections.find((h) => isVisible(h.object));
              if (!hit) return;
              let cur: THREE.Object3D | null = hit.object;
              while (cur && !active.partsByName.has(cur.name)) cur = cur.parent;
              if (cur && active.partsByName.has(cur.name)) {
                onOpenBuildPartMenu(cur.name, [hit.point.x, hit.point.y, hit.point.z]);
              }
            }}
            onPointerMove={(e) => {
              const active = liveRigRef.current ?? rig;
              let cur: THREE.Object3D | null = e.object;
              while (cur && !active.partsByName.has(cur.name)) cur = cur.parent;
              hoveredPartRef.current = cur && active.partsByName.has(cur.name) ? cur.name : null;
            }}
            onPointerOut={() => { hoveredPartRef.current = null; }}
            onDoubleClick={(e) => { e.stopPropagation(); onToggleDoors(); }}
          >
            <group ref={sceneRigHostRef} name="BuildRigHost" />
            {driver && (
              <Suspense fallback={null}>
                <LazySeatedDriver body={driver} vehicle={activeBuildRig.root} />
              </Suspense>
            )}
            <KolmoStyle root={activeBuildRig.root} enabled={kolmoStyle} />
            <SocketGhostPreviews
              scene={activeBuildRig.root}
              hoveredPartRef={hoveredPartRef}
              activePartName={selectedPartName}
              partOffsets={partOffsets}
            />
            <PhysicsOverlays rig={activeBuildRig} showPhysicsOverlays={showPhysicsOverlays} showIkDots={showIkDots} throttlePulse={throttlePulse} />
            {selectedObj && (
              <TransformControls
                object={selectedObj} mode="translate" size={0.65}
                onMouseUp={() => {
                  const base = liveBasePosMapRef.current.get(selectedPartName!);
                  if (base && selectedPartName) onPartOffsetCommit(selectedPartName, [selectedObj.position.x - base.x, selectedObj.position.y - base.y, selectedObj.position.z - base.z]);
                }}
              />
            )}
          </group>
        </Bvh>
      )}

      {mode === 'trace' && (
        <Suspense fallback={null}>
          <LazyTraceSceneLayer guide={traceGuide} traceState={traceState} doorsOpen={doorsOpen} onClickSurfaceDot={onTraceDot} />
        </Suspense>
      )}

      {mode === 'paint' && paintSession && paintPreviewRig && (
        <group onDoubleClick={(e) => { e.stopPropagation(); onToggleDoors(); }}>
          <primitive object={paintPreviewRig.root} dispose={null} />
          <KolmoStyle root={paintPreviewRig.root} enabled={kolmoStyle} />
          <PhysicsOverlays rig={paintPreviewRig} showPhysicsOverlays={true} showIkDots={false} throttlePulse={true} />
        </group>
      )}

      {mode === 'paint' && paintSession && !paintPreviewRig && (
        <Bvh firstHitOnly>
        <group>
          <primitive
            object={paintSession.mesh}
            dispose={null}
            onPointerDown={(e: ThreeEvent<PointerEvent>) => applyPaintAtEvent(e, true)}
            onPointerMove={(e: ThreeEvent<PointerEvent>) => { updateHoverTri(e); applyPaintAtEvent(e, false); }}
            onPointerUp={() => {
              const wasPainting = paintingRef.current;
              stopPainting();
              if (wasPainting) onPaintMutated();
            }}
            onPointerLeave={() => {
              stopPainting();
              if (hoverLoopRef.current) hoverLoopRef.current.visible = false;
              if (hoverFillRef.current) hoverFillRef.current.visible = false;
            }}
          />
          {paintWireframe && (
            <mesh geometry={paintSession.geometry} raycast={() => {}} renderOrder={1}>
              <meshBasicMaterial color="#151821" wireframe transparent opacity={0.42} depthWrite={false} />
            </mesh>
          )}
          <mesh ref={hoverFillRef} geometry={hoverGeo} raycast={() => {}} visible={false} renderOrder={2}>
            <meshBasicMaterial color="#facc15" transparent opacity={0.36} side={THREE.DoubleSide} depthTest={false} depthWrite={false} />
          </mesh>
          <lineLoop ref={hoverLoopRef} geometry={hoverGeo} raycast={() => {}} visible={false} renderOrder={3}>
            <lineBasicMaterial color="#fef08a" depthTest={false} />
          </lineLoop>
          {holePts.length >= 2 && (
            <Line points={holePts.length >= 3 ? [...holePts, holePts[0]] : holePts} color="#4ade80" lineWidth={2.5} />
          )}
          {holePts.map((p, idx) => (
            <mesh key={idx} position={p}>
              <octahedronGeometry args={[0.028, 0]} />
              <meshBasicMaterial color="#4ade80" />
            </mesh>
          ))}
          {holeCentroid && paintTool === 'hole' && (
            <Html position={[holeCentroid[0], holeCentroid[1] + 0.14, holeCentroid[2]]} center>
              <div className="flex items-center gap-1 px-2 py-1 rounded-xs bg-[var(--surface-dock)]/95 border border-emerald-500/55 text-[11px] whitespace-nowrap">
                <button
                  type="button"
                  disabled={holePts.length < 3}
                  onClick={() => {
                    if (appendFilledTriangles(paintSession, holePts, activePaintPartId) > 0) {
                      setHolePts([]);
                      onPaintMutated();
                    }
                  }}
                  className="px-2 py-0.5 rounded-xs bg-[var(--accent-valid)] disabled:opacity-35 text-zinc-950 font-semibold cursor-pointer"
                >
                  Fill ({holePts.length})
                </button>
                <button type="button" onClick={() => setHolePts((p) => p.slice(0, -1))} className="px-1.5 py-0.5 rounded-xs bg-[var(--surface-control)] border border-[var(--border-hairline)] text-[var(--ink-primary)] cursor-pointer">Pop</button>
                <button type="button" onClick={() => setHolePts([])} className="px-1.5 py-0.5 rounded-xs bg-[var(--surface-canvas)] border border-[var(--border-hairline)] text-[var(--ink-muted)] cursor-pointer">Clear</button>
              </div>
            </Html>
          )}
          {partBubble && bubblePart && (
            <Html position={[partBubble.pos[0], partBubble.pos[1] + 0.14, partBubble.pos[2]]} center>
              <div className="flex items-center gap-1 px-2 py-1 rounded-xs bg-[var(--surface-dock)]/95 border border-[var(--border-hairline)] text-[11px] whitespace-nowrap">
                <span className="w-2.5 h-2.5 rounded-xs border border-white/25" style={{ backgroundColor: bubblePart.colorHex }} />
                <span className="font-mono text-[var(--ink-primary)] pr-1">{bubblePart.name}</span>
                <button
                  type="button"
                  onClick={() => { bubblePart.visible = !bubblePart.visible; syncPaintColors(paintSession); onPaintMutated(); setPartBubble(null); }}
                  className="px-1.5 py-0.5 rounded-xs bg-[var(--surface-control)] border border-[var(--border-hairline)] text-[var(--ink-primary)] cursor-pointer"
                >
                  {bubblePart.visible ? 'Hide' : 'Show'}
                </button>
                <button
                  type="button"
                  onClick={() => { isolatePaintPart(paintSession, bubblePart.id); onPaintMutated(); setPartBubble(null); }}
                  className="px-1.5 py-0.5 rounded-xs bg-[var(--accent-gizmo)] text-zinc-950 font-semibold cursor-pointer"
                >
                  Isolate
                </button>
                <button
                  type="button"
                  onClick={() => { bubblePart.locked = !bubblePart.locked; onPaintMutated(); setPartBubble(null); }}
                  className="px-1.5 py-0.5 rounded-xs bg-[var(--surface-control)] border border-[var(--border-hairline)] text-amber-200 cursor-pointer"
                >
                  {bubblePart.locked ? 'Unlock' : 'Lock'}
                </button>
                <button type="button" onClick={() => setPartBubble(null)} className="px-1 text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer">×</button>
              </div>
            </Html>
          )}
        </group>
        </Bvh>
      )}

      {mode === 'test' && (
        <Suspense fallback={null}>
          <LazyTestPadSceneLayer driver={driver} rig={testRig} nativeBundle={nativeTestBundle} worldId={worldId} doorsOpen={doorsOpen} windowsOpen={windowsOpen} fireSlugNonce={fireSlugNonce} resetNonce={resetPadNonce} telemetryRef={testTelemetryRef} gravityId={gravityId} paused={padPaused} timeScale={padTimeScale} ecctrlDebug={ecctrlDebug} kolmoStyle={kolmoStyle} />
        </Suspense>
      )}

      {mode === 'evolve' && evoProps && (
        <Suspense fallback={null}>
          <LazyEvolutionSceneLayer {...evoProps} />
        </Suspense>
      )}

      {orthoCamera && mode !== 'test' && mode !== 'evolve' ? (
        <OrthographicCamera makeDefault position={[8.5, 4.2, 9.2]} zoom={110} near={-60} far={2000} />
      ) : (
        <PerspectiveCamera makeDefault position={[8.5, 4.2, 9.2]} fov={38} near={0.008} far={12000} />
      )}
      <OrbitControls makeDefault enableDamping dampingFactor={0.08} minDistance={0.12} maxPolarAngle={Math.PI * 0.92} maxDistance={mode === 'evolve' || worldId !== 'pad' ? 4000 : 100} />
      {mode !== 'test' && mode !== 'evolve' && (
        <GizmoHelper alignment="top-right" margin={[54, 54]}>
          <GizmoViewport axisColors={['#ef4444', '#22c55e', '#3b82f6']} labelColor="#f2efe9" />
        </GizmoHelper>
      )}
    </>
  );
};

class CanvasErrorBoundary extends React.Component<
  { children: React.ReactNode; onReset: () => void },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    if (this.state.error) {
      return (
        <div className="w-full h-full flex items-center justify-center p-4 bg-[var(--surface-canvas)]">
          <div className="max-w-sm w-full rounded-sm border border-rose-500/40 bg-[var(--surface-dock)] p-4 text-center space-y-2">
            <div className="text-xs font-semibold text-rose-300">3D Viewport Recovery</div>
            <p className="text-[11px] font-mono text-[var(--ink-muted)] break-words">{this.state.error.message}</p>
            <button
              type="button"
              onClick={() => { this.setState({ error: null }); this.props.onReset(); }}
              className="touch-target px-3 py-1 rounded-xs bg-[var(--ink-primary)] text-zinc-950 text-xs font-semibold cursor-pointer"
            >
              Reload 3D Viewport
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export const GarageScene: React.FC<GarageSceneProps> = (props) => {
  const [canvasKey, setCanvasKey] = useState(0);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const cameraRef = useRef<THREE.Camera | null>(null);
  const downClientRef = useRef<{ x: number; y: number; alt: boolean } | null>(null);
  const [knifePts, setKnifePts] = useState<[number, number][]>([]);
  const cursorNdcRef = useRef<[number, number] | null>(null);
  const knifePolyRef = useRef<SVGPolygonElement | null>(null);
  const knifeLineRef = useRef<SVGLineElement | null>(null);
  const [snapViewRequest, setSnapViewRequest] = useState<{ view: PaintSnapView; nonce: number } | null>(null);

  const knifeActive = props.mode === 'paint' && Boolean(props.paintSession) && !props.doorsOpen && props.paintTool === 'knife';
  const activePart = props.paintSession?.parts.get(props.activePaintPartId) ?? null;

  useEffect(() => {
    setKnifePts([]);
    cursorNdcRef.current = null;
  }, [props.mode, props.paintSession, props.paintTool, props.doorsOpen, props.activePaintPartId]);

  // Only close the Build part inspector when leaving Build mode (never on rig/geometry rebuilds).
  useEffect(() => {
    if (props.mode !== 'build') closeBuildPartMenuSignal();
  }, [props.mode]);

  const openBuildPartMenu = useCallback((partName: string, worldPos: [number, number, number]) => {
    openBuildPartMenuSignal(partName, worldPos);
  }, []);

  const runBuildPartAction = useCallback((partName: string, action: BuildPartAction) => {
    const active = liveRigRef.current ?? props.rig;
    if (action === 'move') {
      props.onSelectPart(partName);
      return;
    }
    if (action === 'reset') {
      if (partOffsetsRef.current[partName]) {
        const nextOffsets = { ...partOffsetsRef.current };
        delete nextOffsets[partName];
        partOffsetsRef.current = nextOffsets;
        dirtyBuildRef.current = true;
      }
      props.onResetPartOffset?.(partName);
      if (props.selectedPartName === partName) props.onSelectPart(null);
      return;
    }
    const nextHidden = nextHiddenPartNames(active, partName, hiddenPartsRef.current, action);
    hiddenPartsRef.current = nextHidden;
    applyHiddenPartNames(active, nextHidden);
    setHiddenCountSignal(nextHidden.size);
    if (action === 'hide' && props.selectedPartName === partName) {
      props.onSelectPart(null);
    }
  }, [props.rig, props.onSelectPart, props.onResetPartOffset, props.selectedPartName]);

  const executeKnifeCut = useCallback(
    (pts: readonly [number, number][], eraseToChassis = false) => {
      const s = props.paintSession;
      const cam = cameraRef.current;
      if (!s || !cam || pts.length < 3) return;
      const targetId = eraseToChassis ? findChassisPartId(s) : props.activePaintPartId;
      const targetName = s.parts.get(targetId)?.name ?? 'part';
      const cutCount = knifeCutPolygon(s, pts, cam, targetId, props.brushThrough);
      setKnifePts([]);
      if (cutCount > 0) {
        props.onPaintMutated(`Sliced ${cutCount} tris → ${targetName}`);
      } else {
        props.onPaintMutated(`No visible faces inside cut (${props.brushThrough ? 'Through' : 'Front Only'})`);
      }
    },
    [props]
  );

  useEffect(() => {
    if (!knifeActive) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.code === 'Enter' && knifePts.length >= 3) {
        e.preventDefault();
        executeKnifeCut(knifePts, e.altKey);
      } else if (e.code === 'Backspace' && knifePts.length > 0) {
        e.preventDefault();
        setKnifePts((prev) => prev.slice(0, -1));
      } else if (e.code === 'Escape' && knifePts.length > 0) {
        e.preventDefault();
        setKnifePts([]);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [knifeActive, knifePts, executeKnifeCut]);

  const toNdc = (clientX: number, clientY: number): [number, number] | null => {
    const el = containerRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width < 4 || rect.height < 4) return null;
    return [
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -(((clientY - rect.top) / rect.height) * 2 - 1),
    ];
  };

  const ndcToSvgPct = (pt: readonly [number, number]): [number, number] => [
    (pt[0] + 1) * 50,
    (1 - pt[1]) * 50,
  ];

  const triggerSnap = (view: PaintSnapView) => {
    setKnifePts([]);
    setSnapViewRequest((prev) => ({ view, nonce: (prev?.nonce ?? 0) + 1 }));
  };

  const syncKnifeCursorDom = (pts: readonly [number, number][], cursor: [number, number] | null) => {
    const poly = knifePolyRef.current;
    if (poly && pts.length >= 2) {
      poly.setAttribute(
        'points',
        [...pts, ...(cursor ? [cursor] : [])].map((p) => ndcToSvgPct(p).join(',')).join(' '),
      );
    }
    const line = knifeLineRef.current;
    if (line && pts.length === 1) {
      if (cursor) {
        const [x1, y1] = ndcToSvgPct(pts[0]);
        const [x2, y2] = ndcToSvgPct(cursor);
        line.setAttribute('x1', String(x1));
        line.setAttribute('y1', String(y1));
        line.setAttribute('x2', String(x2));
        line.setAttribute('y2', String(y2));
        line.style.display = '';
      } else {
        line.style.display = 'none';
      }
    }
  };

  return (
    <div
      ref={containerRef}
      className="relative flex-1 w-full h-full select-none"
      onContextMenu={(e) => { if (props.mode === 'paint') e.preventDefault(); }}
      onPointerDown={(e) => {
        if (!knifeActive || e.button !== 0) return;
        if ((e.target as HTMLElement)?.closest('[data-knife-ui]')) return;
        downClientRef.current = { x: e.clientX, y: e.clientY, alt: e.altKey };
      }}
      onPointerMove={(e) => {
        if (!knifeActive || knifePts.length === 0) return;
        const ndc = toNdc(e.clientX, e.clientY);
        if (ndc) {
          cursorNdcRef.current = ndc;
          syncKnifeCursorDom(knifePts, ndc);
        }
      }}
      onPointerUp={(e) => {
        if (!knifeActive || e.button !== 0 || !downClientRef.current) return;
        if ((e.target as HTMLElement)?.closest('[data-knife-ui]')) {
          downClientRef.current = null;
          return;
        }
        const dist = Math.hypot(e.clientX - downClientRef.current.x, e.clientY - downClientRef.current.y);
        const alt = downClientRef.current.alt || e.altKey;
        downClientRef.current = null;
        if (dist > 5) return; // Dragged to orbit camera — ignore as knife click
        const ndc = toNdc(e.clientX, e.clientY);
        if (!ndc) return;
        if (knifePts.length >= 3) {
          const el = containerRef.current;
          const w = el?.clientWidth || 800, h = el?.clientHeight || 600;
          const dxPx = ((ndc[0] - knifePts[0][0]) * 0.5) * w;
          const dyPx = ((ndc[1] - knifePts[0][1]) * 0.5) * h;
          if (Math.hypot(dxPx, dyPx) <= 16) {
            executeKnifeCut(knifePts, alt);
            return;
          }
        }
        setKnifePts((prev) => [...prev, ndc]);
      }}
    >
      {/* Top-Left Camera Snap Pills in Paint Mode */}
      {props.mode === 'paint' && props.paintSession && (
        <div
          data-knife-ui
          className="absolute top-2.5 left-2.5 z-20 flex items-center gap-1 p-1 rounded-xs bg-[var(--surface-dock)]/95 border border-[var(--border-hairline)] text-[10px]"
        >
          {(
            [
              { id: 'left', label: 'Left' },
              { id: 'right', label: 'Right' },
              { id: 'top', label: 'Top' },
              { id: 'front', label: 'Front' },
              { id: 'rear', label: 'Rear' },
              { id: 'iso', label: '3D' },
            ] as const
          ).map((v) => (
            <button
              key={v.id}
              type="button"
              onClick={() => triggerSnap(v.id)}
              className="px-2 py-0.5 rounded-xs bg-[var(--surface-control)] hover:border-zinc-500 border border-[var(--border-hairline)] text-[var(--ink-primary)] font-medium cursor-pointer"
              title={`Snap camera to ${v.label} view`}
            >
              {v.label}
            </button>
          ))}
          {knifeActive && activePart && (
            <span className="hidden sm:inline-flex items-center gap-1 pl-1.5 pr-1 text-[var(--ink-muted)] border-l border-[var(--border-hairline)]">
              <span className="w-2 h-2 rounded-full" style={{ backgroundColor: activePart.colorHex }} />
              <span>Click 3+ pts → <kbd className="text-amber-300 font-mono">Enter</kbd> to slice <strong className="text-[var(--ink-primary)] font-mono">{activePart.name}</strong> · Drag to orbit</span>
            </span>
          )}
        </div>
      )}

      {/* 2D Screen-Space Polygon Knife Overlay */}
      {knifeActive && knifePts.length > 0 && (
        <>
          <svg
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            className="absolute inset-0 w-full h-full pointer-events-none z-10"
          >
            {knifePts.length >= 2 && (
              <polygon
                ref={knifePolyRef}
                points={[...knifePts, ...(cursorNdcRef.current ? [cursorNdcRef.current] : [])]
                  .map((p) => ndcToSvgPct(p).join(','))
                  .join(' ')}
                fill={activePart?.colorHex ?? '#facc15'}
                fillOpacity={0.18}
                stroke={activePart?.colorHex ?? '#facc15'}
                strokeWidth={0.28}
              />
            )}
            {knifePts.length === 1 && (
              <line
                ref={knifeLineRef}
                x1={ndcToSvgPct(knifePts[0])[0]}
                y1={ndcToSvgPct(knifePts[0])[1]}
                x2={ndcToSvgPct(cursorNdcRef.current ?? knifePts[0])[0]}
                y2={ndcToSvgPct(cursorNdcRef.current ?? knifePts[0])[1]}
                style={{ display: cursorNdcRef.current ? '' : 'none' }}
                stroke="#facc15"
                strokeWidth={0.28}
                strokeDasharray="0.8 0.6"
              />
            )}
          </svg>
          {knifePts.map((pt, idx) => {
            const [leftPct, topPct] = ndcToSvgPct(pt);
            const isFirst = idx === 0 && knifePts.length >= 3;
            return (
              <div
                key={idx}
                style={{ left: `${leftPct}%`, top: `${topPct}%` }}
                className={`absolute -translate-x-1/2 -translate-y-1/2 pointer-events-none z-10 rounded-xs border ${
                  isFirst
                    ? 'w-3 h-3 bg-emerald-400 border-zinc-950 ring-1 ring-emerald-200'
                    : 'w-2 h-2 bg-amber-300 border-zinc-950'
                }`}
              />
            );
          })}
          <div
            data-knife-ui
            className="absolute bottom-3 left-1/2 -translate-x-1/2 z-20 flex items-center gap-1.5 px-2.5 py-1 rounded-xs bg-[var(--surface-dock)]/95 border border-amber-400/55 text-[11px]"
          >
            <span className="font-mono text-[var(--ink-primary)] tabular-nums">{knifePts.length} pts</span>
            <button
              type="button"
              disabled={knifePts.length < 3}
              onClick={() => executeKnifeCut(knifePts, false)}
              className="px-2 py-0.5 rounded-xs bg-[var(--accent-signal)] disabled:opacity-35 text-zinc-950 font-semibold cursor-pointer"
            >
              Slice {activePart?.name ?? 'Part'} [Enter]
            </button>
            <button
              type="button"
              onClick={() => setKnifePts((p) => p.slice(0, -1))}
              className="px-2 py-0.5 rounded-xs bg-[var(--surface-control)] border border-[var(--border-hairline)] text-[var(--ink-primary)] cursor-pointer"
            >
              Undo Pt
            </button>
            <button
              type="button"
              onClick={() => setKnifePts([])}
              className="px-2 py-0.5 rounded-xs bg-[var(--surface-canvas)] border border-[var(--border-hairline)] text-[var(--ink-muted)] cursor-pointer"
            >
              Clear
            </button>
          </div>
        </>
      )}

      <CanvasErrorBoundary onReset={() => setCanvasKey((k) => k + 1)}>
        <Canvas
          key={canvasKey}
          dpr={[1, 2]}
          shadows
          style={{ touchAction: 'none', cursor: knifeActive ? 'crosshair' : 'default' }}
          onCreated={({ gl }) => {
            gl.domElement.style.touchAction = 'none';
            gl.domElement.addEventListener('webglcontextlost', (e) => e.preventDefault(), false);
          }}
          camera={{ position: [8.5, 4.2, 9.2], fov: 38, near: 0.008, far: 12000 }}
          onPointerMissed={() => {
            if (props.mode === 'build') {
              props.onSelectPart(null);
              closeBuildPartMenuSignal();
            }
          }}
        >
          <SceneInner
            {...props}
            cameraRef={cameraRef}
            snapViewRequest={snapViewRequest}
            onOpenBuildPartMenu={openBuildPartMenu}
          />
          {props.mode === 'build' && <BuildPartMenuUikit onAction={runBuildPartAction} />}
          {import.meta.env.DEV && <StatsGl className="garage-stats" />}
        </Canvas>
      </CanvasErrorBoundary>
    </div>
  );
};
