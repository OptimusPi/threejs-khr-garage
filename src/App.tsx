import type { BuiltBodyRig } from './engine/seatedDriver';
import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { disposeKhrBundle, loadKhrGlb, type KhrAssetBundle } from '@khr3/core';
import { Car, Code2, Scissors, Upload } from 'lucide-react';
import type { ExportForwardAxis, GarageMode, GlbValidationReport, PartOffsetMap, VehicleLoadout, VehicleSemanticRole } from './engine/vehicleSpecs';
import { DEFAULT_LOADOUT } from './engine/vehicleSpecs';
import { disposeObjectTree } from './engine/massInertia';
import type { EvoFollowSlot } from './engine/cameraMath';
import { type BuiltVehicleRig } from './engine/vehicleBuilder';
import {
  commitLoadoutCallbackRef,
  ensureLiveRigReady,
  flushCommitLiveLoadout,
  liveLoadoutRef,
  liveRigBuildErrorSignal,
  liveRigRef,
  partOffsetsRef,
  syncLiveLoadout,
  syncLivePartOffsets,
  topologyChangeCallbackRef,
} from './engine/garageLiveState';
import { effect } from '@preact/signals-core';
import { exportVehicleGlb, exportStandaloneShapeGlb } from './engine/glbExporter';
import { installKolmoGarageWebMcp } from './engine/webMcp';
const CadShapeModal = React.lazy(() => import('./components/CadShapeModal').then((m) => ({ default: m.CadShapeModal })));
const TuneLutModal = React.lazy(() => import('./components/TuneLutModal').then((m) => ({ default: m.TuneLutModal })));
import { isDefaultKolmogorovTune, resolveLoadoutFromUrlToken } from './engine/kolmogorovTune';
import {
  buildPaintSessionFromObject, buildProceduralImportStarter, ensureSemanticPart, ingestUniversalGarageFile,
  isolatePaintPart, mergePaintParts, pickDistinctPartColor, redoPaint, restorePaintSession, rotatePaintSession,
  serializePaintSession, setPaintDisplayMode, syncPaintColors, undoPaint,
  UNIVERSAL_CAD_ACCEPT, type PaintableMeshSession, type QuickCutTargetSpec, type UniversalCadImportResult,
} from './engine/paintSegmenter';
import { autoSegmentUncutVehicle, compilePaintSessionToVehicleRig } from './engine/paintVehicleRig';
import { compileTracedShellToVehicleRig, RING_SEQUENCE } from './engine/shellTracer';
import { GarageScene, type PaintToolMode } from './components/GarageScene';
import { GarageHeader } from './components/GarageHeader';
import { GarageBuildDock } from './components/GarageBuildDock';
const TraceDock = React.lazy(() => import('./components/TraceDock').then((m) => ({ default: m.TraceDock })));
import type { TestPadGravityId } from './components/TestPadSceneLayer';
import type { TestWorldId } from './worlds/speedway/worldMath';
import type { TestVehicleSource } from './components/TestPadDock';
const TestPadDock = React.lazy(() => import('./components/TestPadDock').then((m) => ({ default: m.TestPadDock })));
const TestPadTouchControls = React.lazy(() => import('./components/TestPadTouchControls').then((m) => ({ default: m.TestPadTouchControls })));
import type { ImportGateModalConfig } from './components/ImportGateModal';
const ImportGateModal = React.lazy(() => import('./components/ImportGateModal').then((m) => ({ default: m.ImportGateModal })));
const PaintDock = React.lazy(() => import('./components/PaintDock').then((m) => ({ default: m.PaintDock })));
const EvolutionDock = React.lazy(() => import('./components/EvolutionDock').then((m) => ({ default: m.EvolutionDock })));
const EvolutionHudOverlay = React.lazy(() => import('./components/EvolutionHudOverlay').then((m) => ({ default: m.EvolutionHudOverlay })));
import {
  arrayBufferToBase64,
  base64ToArrayBuffer,
  loadSavedGarageProject,
  loadSavedGarageProjectAsync,
  parseGarageProject,
  saveGarageProjectIdb,
  serializeGarageProject,
  type GarageProjectDocumentV2,
} from './engine/garageProject';
import { EvoRoomClient } from './engine/evoClient';
import { dailyCourseSeed } from './engine/evoGenetics';
import { EVO_POP_SIZE, type CarEvalResult, type RoomSnapshot } from './engine/evoProtocol';
import { formatKolmogorovGene, packKolmogorovGene, parseKolmogorovGene, unpackKolmogorovGene } from './engine/vehicleBlueprint';
import { useGarageShortcuts } from './hooks/useGarageShortcuts';
import { useTraceController } from './hooks/useTraceController';

function shouldAutoShowTouchControls(): boolean {
  if (typeof window === 'undefined') return false;
  return navigator.maxTouchPoints > 0 || window.matchMedia('(pointer: coarse)').matches;
}

function downloadBuffer(buffer: ArrayBuffer, fileName: string): void {
  const url = URL.createObjectURL(new Blob([buffer], { type: 'model/gltf-binary' }));
  const a = document.createElement('a'); a.href = url; a.download = fileName; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function initialUrlParams(): {
  mode: GarageMode;
  loadout: VehicleLoadout;
  hasUrlOverride: boolean;
  roomMode: 'solo' | 'daily';
  roomId: string;
} {
  const dailyRoom = 'daily';
  const defaultSolo = `solo-${Math.random().toString(36).slice(2, 8)}`;
  if (typeof window === 'undefined') {
    return { mode: 'build', loadout: DEFAULT_LOADOUT, hasUrlOverride: false, roomMode: 'solo', roomId: defaultSolo };
  }
  const sp = new URLSearchParams(window.location.search);
  const gMatch = window.location.pathname.match(/^\/g\/([^/]+)/);
  const rawToken = (gMatch ? gMatch[1] : null) ?? sp.get('gene') ?? sp.get('preset');
  const rawTune = sp.get('tune');
  const hasUrlOverride = Boolean(rawToken || rawTune);
  const loadout =
    hasUrlOverride
      ? resolveLoadoutFromUrlToken(rawToken, rawTune).loadout
      : DEFAULT_LOADOUT;
  const rawMode = sp.get('mode');
  const mode: GarageMode =
    rawMode === 'evolve' || rawMode === 'test' || rawMode === 'paint' || rawMode === 'trace'
      ? rawMode
      : 'build';
  const rawRoom = sp.get('room')?.trim();
  if (rawRoom === dailyRoom) {
    return { mode, loadout, hasUrlOverride, roomMode: 'daily', roomId: dailyRoom };
  }
  return { mode, loadout, hasUrlOverride, roomMode: 'solo', roomId: rawRoom || defaultSolo };
}

export default function App() {
  const initUrl = useMemo(() => initialUrlParams(), []);
  const savedProject = useMemo(() => (initUrl.hasUrlOverride ? null : loadSavedGarageProject()), [initUrl.hasUrlOverride]);
  const [mode, setMode] = useState<GarageMode>(initUrl.mode);
  const [testSource, setTestSource] = useState<TestVehicleSource>('procedural');
  const [nativeKhrCar, setNativeKhrCar] = useState<{ bundle: KhrAssetBundle; rawBuffer: ArrayBuffer; fileName: string } | null>(null);
  const nativeKhrCarRef = useRef<{ bundle: KhrAssetBundle; rawBuffer: ArrayBuffer; fileName: string } | null>(null);
  nativeKhrCarRef.current = nativeKhrCar;
  const pendingNativeKhrRef = useRef<{ bundle: KhrAssetBundle; rawBuffer: ArrayBuffer; fileName: string } | null>(null);
  const testTelemetryRef = useRef<HTMLSpanElement>(null);
  const evoTelemetryRef = useRef<HTMLSpanElement>(null);
  const evoHudHeaderRef = useRef<HTMLSpanElement>(null);
  const evoHudLeaderRef = useRef<HTMLSpanElement>(null);
  const evoHudStandingsRef = useRef<HTMLDivElement>(null);
  const evoHudRefs = useMemo(
    () => ({ headerRef: evoHudHeaderRef, leaderRef: evoHudLeaderRef, standingsRef: evoHudStandingsRef }),
    [],
  );
  const [kolmoStyle, setKolmoStyle] = useState<boolean>(() => savedProject?.kolmoStyle ?? false);
  const [orthoCamera, setOrthoCamera] = useState<boolean>(false);
  const [shapeCadOpen, setShapeCadOpen] = useState(false);
  const [tuneLutOpen, setTuneLutOpen] = useState(false);
  const [gravityId, setGravityId] = useState<TestPadGravityId>(() => savedProject?.gravityId ?? 'earth');
  const [worldId, setWorldId] = useState<TestWorldId>(() => savedProject?.worldId ?? 'c12-city');
  const [padSlowMo, setPadSlowMo] = useState(false), [padPaused, setPadPaused] = useState(false), [ecctrlDebug, setEcctrlDebug] = useState(false);
  const [driver, setDriver] = useState<BuiltBodyRig | null>(null);
  const driverRequest = useRef(0);
  useEffect(() => () => { driverRequest.current++; }, []);
  useEffect(() => () => driver?.dispose(), [driver]);
  async function loadDriver(file: File) {
    const request = ++driverRequest.current;
    try {
      const { importBodyAsset } = await import('./engine/seatedDriver');
      const body = await importBodyAsset(file.name, await file.arrayBuffer(), {
        heightM: 1.72,
      });
      if (request !== driverRequest.current) { body.dispose(); return; }
      if (!body.bones.hips) { body.dispose(); throw new Error('Humanoid hips missing'); }
      setDriver(body);
      setStatusMessage('Driver fitted: ' + file.name);
    } catch (error) {
      if (request === driverRequest.current) setStatusMessage('Driver import error: ' + String(error));
    }
  }
  const [groundLoadout, setGroundLoadout] = useState<VehicleLoadout>(() => savedProject?.loadout ?? initUrl.loadout);

  // Evolution Arena state
  const [evoRoomMode, setEvoRoomMode] = useState<'solo' | 'daily'>(initUrl.roomMode);
  const [evoSoloRoomId] = useState(initUrl.roomId);
  const [evoSnapshot, setEvoSnapshot] = useState<RoomSnapshot | null>(null);
  const [evoBackendMode, setEvoBackendMode] = useState<'cloud' | 'local'>('cloud');
  const [evoPaused, setEvoPaused] = useState(false);
  const [evoSlowMo, setEvoSlowMo] = useState(false);
  const [evoFollowSlot, setEvoFollowSlot] = useState<EvoFollowSlot>('leader');
  const [evoSkipHeatNonce, setEvoSkipHeatNonce] = useState(0);
  const [evoBreedNowNonce, setEvoBreedNowNonce] = useState(0);
  const [evoDesiredPopSize, setEvoDesiredPopSize] = useState(EVO_POP_SIZE);
  const [evoDesiredMutRate, setEvoDesiredMutRate] = useState(0.08);
  const [evoDesiredSeed, setEvoDesiredSeed] = useState(() => dailyCourseSeed().courseSeed);
  const evoClientRef = useRef<EvoRoomClient | null>(null);
  const pendingArenaSpliceRef = useRef<string | null>(null);
  const [groundOffsets, setGroundOffsets] = useState<PartOffsetMap>(() => savedProject?.partOffsets ?? {});
  const [selectedPartName, setSelectedPartName] = useState<string | null>(null);
  const [doorsOpen, setDoorsOpen] = useState(false), [windowsOpen, setWindowsOpen] = useState(false), [flipped, setFlipped] = useState(false), [xray, setXray] = useState(false);
  const [showPhysicsOverlays, setShowPhysicsOverlays] = useState(false), [showIkDots, setShowIkDots] = useState(false);
  const [steerSweep, setSteerSweep] = useState(false), [throttlePulse, setThrottlePulse] = useState(false);
  const toggleDoors = useCallback(() => setDoorsOpen((v) => !v), []);
  const toggleWindows = useCallback(() => setWindowsOpen((v) => !v), []);
  const [fireSlugNonce, setFireSlugNonce] = useState(0), [resetPadNonce, setResetPadNonce] = useState(0);
  const [dockCollapsed, setDockCollapsed] = useState(() => typeof window !== 'undefined' && window.innerHeight <= 450);
  const manualTouchRef = useRef(false);
  const [touchControlsOn, setTouchControlsOn] = useState(() => shouldAutoShowTouchControls());
  useEffect(() => {
    const sync = () => { if (!manualTouchRef.current) setTouchControlsOn(shouldAutoShowTouchControls()); };
    window.addEventListener('resize', sync);
    return () => window.removeEventListener('resize', sync);
  }, []);
  const [forwardAxis, setForwardAxis] = useState<ExportForwardAxis>(() => savedProject?.forwardAxis ?? '+Z');
  const [exporting, setExporting] = useState(false);
  const [lastValidation, setLastValidation] = useState<GlbValidationReport | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null), [dragOver, setDragOver] = useState(false);
  const dragDepthRef = useRef(0);
  const [importGate, setImportGate] = useState<(ImportGateModalConfig & { targetMode: 'paint' | 'trace' }) | null>(null);
  const parsedImportRootRef = useRef<THREE.Group | null>(null), paintSessionRef = useRef<PaintableMeshSession | null>(null);
  const [paintVersion, setPaintVersion] = useState(0);
  const [paintTool, setPaintTool] = useState<PaintToolMode>('knife');
  const [paintWireframe, setPaintWireframe] = useState(false);
  const [brushThrough, setBrushThrough] = useState(false);
  const [activePaintPartId, setActivePaintPartId] = useState(1), [brushRadiusM, setBrushRadiusM] = useState(0.28);

  useEffect(() => () => {
    paintSessionRef.current?.dispose();
    disposeObjectTree(parsedImportRootRef.current);
    if (pendingNativeKhrRef.current && pendingNativeKhrRef.current.bundle !== nativeKhrCarRef.current?.bundle) {
      disposeKhrBundle(pendingNativeKhrRef.current.bundle);
      pendingNativeKhrRef.current = null;
    }
    if (nativeKhrCarRef.current) {
      disposeKhrBundle(nativeKhrCarRef.current.bundle);
      nativeKhrCarRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (!statusMessage) return;
    const ms = /error|rejected/i.test(statusMessage) ? 7000 : 4000;
    const t = setTimeout(() => setStatusMessage(null), ms);
    return () => clearTimeout(t);
  }, [statusMessage]);

  const [rig, setRig] = useState<BuiltVehicleRig>(() => {
    const initialLoadout = savedProject?.loadout ?? initUrl.loadout;
    const initialOffsets = savedProject?.partOffsets ?? {};
    syncLiveLoadout(initialLoadout, true);
    syncLivePartOffsets(initialOffsets, true);
    try {
      return ensureLiveRigReady(null);
    } catch {
      syncLiveLoadout(DEFAULT_LOADOUT, true);
      syncLivePartOffsets({}, true);
      return ensureLiveRigReady(null);
    }
  });

  const modeRef = useRef(mode);
  modeRef.current = mode;

  const updateLoadoutExternal = useCallback(
    (updater: VehicleLoadout | ((prev: VehicleLoadout) => VehicleLoadout)) => {
      const next = typeof updater === 'function' ? updater(liveLoadoutRef.current) : updater;
      syncLiveLoadout(next, true);
      setGroundLoadout(next);
      if (modeRef.current !== 'build') {
        const synced = ensureLiveRigReady(null);
        setRig(synced);
      }
    },
    [],
  );

  const updateOffsetsExternal = useCallback(
    (updater: PartOffsetMap | ((prev: PartOffsetMap) => PartOffsetMap)) => {
      const next = typeof updater === 'function' ? updater(partOffsetsRef.current) : updater;
      syncLivePartOffsets(next, true);
      setGroundOffsets(next);
      if (modeRef.current !== 'build') {
        const synced = ensureLiveRigReady(null);
        setRig(synced);
      }
    },
    [],
  );

  useEffect(() => {
    commitLoadoutCallbackRef.current = (committed) => {
      setGroundLoadout(committed);
    };
    topologyChangeCallbackRef.current = (nextRig) => {
      setRig(nextRig);
    };
    const disposeErrEffect = effect(() => {
      const err = liveRigBuildErrorSignal.value;
      if (err) setStatusMessage(`Build error: ${err}`);
    });
    return () => {
      commitLoadoutCallbackRef.current = null;
      topologyChangeCallbackRef.current = null;
      disposeErrEffect();
    };
  }, []);

  useEffect(() => {
    if (mode !== 'build') {
      flushCommitLiveLoadout();
      const synced = ensureLiveRigReady(null);
      setRig(synced);
    }
  }, [mode]);

  useEffect(() => () => {
    liveRigRef.current?.dispose();
    liveRigRef.current = null;
  }, []);

  const mcpHostRef = useRef({ loadout: groundLoadout, mode });
  mcpHostRef.current = { loadout: liveLoadoutRef.current, mode };
  useEffect(() => installKolmoGarageWebMcp({
    getLoadout: () => liveLoadoutRef.current,
    setLoadout: (patch) => updateLoadoutExternal((prev) => ({ ...prev, ...patch })),
    getMode: () => mcpHostRef.current.mode,
    setMode,
  }), [updateLoadoutExternal]);
  const trace = useTraceController(rig.root);

  const buildCurrentProjectPayload = useCallback(() => ({
    mode,
    testSource,
    loadout: groundLoadout,
    partOffsets: groundOffsets,
    kolmoStyle,
    forwardAxis,
    worldId,
    gravityId,
    nativeKhrCar: nativeKhrCar
      ? {
          fileName: nativeKhrCar.fileName,
          glbBase64: arrayBufferToBase64(nativeKhrCar.rawBuffer),
        }
      : null,
    paintSession: paintSessionRef.current ? serializePaintSession(paintSessionRef.current) : null,
    traceState:
      trace.traceState.panels.length > 0 || trace.traceState.vertices.length > 0
        ? {
            state: trace.traceState,
            stepIdx: trace.stepIdx,
            wallThicknessCm: trace.wallThicknessCm,
          }
        : null,
  }), [
    mode,
    testSource,
    groundLoadout,
    groundOffsets,
    kolmoStyle,
    forwardAxis,
    worldId,
    gravityId,
    nativeKhrCar,
    trace.traceState,
    trace.stepIdx,
    trace.wallThicknessCm,
  ]);

  const applyProjectDocument = useCallback(async (doc: GarageProjectDocumentV2) => {
    let stagedNative: { bundle: KhrAssetBundle; rawBuffer: ArrayBuffer; fileName: string } | null = null;
    let stagedPaint: PaintableMeshSession | null = null;

    try {
      if (doc.nativeKhrCar) {
        const rawBuffer = base64ToArrayBuffer(doc.nativeKhrCar.glbBase64);
        const bundle = await loadKhrGlb(rawBuffer);
        stagedNative = { bundle, rawBuffer, fileName: doc.nativeKhrCar.fileName };
      }
      if (doc.paintSession) {
        stagedPaint = restorePaintSession(doc.paintSession);
      }
    } catch (err) {
      if (stagedNative) disposeKhrBundle(stagedNative.bundle);
      stagedPaint?.dispose();
      throw err;
    }

    const prevNative = nativeKhrCarRef.current;
    nativeKhrCarRef.current = stagedNative;
    setNativeKhrCar(stagedNative);
    if (prevNative && prevNative.bundle !== stagedNative?.bundle) {
      disposeKhrBundle(prevNative.bundle);
    }

    const prevPaint = paintSessionRef.current;
    paintSessionRef.current = stagedPaint;
    if (prevPaint && prevPaint !== stagedPaint) {
      prevPaint.dispose();
    }
    setActivePaintPartId(stagedPaint ? (stagedPaint.parts.keys().next().value ?? 1) : 1);
    setPaintVersion((v) => v + 1);

    trace.restoreTraceSnapshot(doc.traceState);

    updateLoadoutExternal(doc.loadout);
    updateOffsetsExternal(doc.partOffsets);
    setKolmoStyle(doc.kolmoStyle);
    setForwardAxis(doc.forwardAxis);
    setWorldId(doc.worldId);
    setGravityId(doc.gravityId);
    setTestSource(doc.testSource);
    setMode(doc.mode);
  }, [trace]);

  const idbRestoreAttemptedRef = useRef(false);
  useEffect(() => {
    if (initUrl.hasUrlOverride || idbRestoreAttemptedRef.current) return;
    idbRestoreAttemptedRef.current = true;
    void loadSavedGarageProjectAsync().then((doc) => {
      if (!doc) return;
      if (!doc.nativeKhrCar && !doc.paintSession && !doc.traceState) return;
      return applyProjectDocument(doc);
    }).catch((err) => {
      setStatusMessage(`Project restore warning: ${err instanceof Error ? err.message : String(err)}`);
    });
  }, [initUrl.hasUrlOverride, applyProjectDocument]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void saveGarageProjectIdb(buildCurrentProjectPayload()).then((res) => {
        if (!res.ok && res.reason) {
          setStatusMessage(`Auto-save warning: ${res.reason}`);
        }
      });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [buildCurrentProjectPayload, paintVersion]);

  const importedRig = useMemo<BuiltVehicleRig | null>(() => {
    void paintVersion;
    if (!paintSessionRef.current || mode !== 'test' || testSource !== 'imported') return null;
    return compilePaintSessionToVehicleRig(paintSessionRef.current);
  }, [paintVersion, mode, testSource]);
  useEffect(() => () => importedRig?.dispose(), [importedRig]);

  const tracedRig = useMemo<BuiltVehicleRig | null>(() => {
    if (trace.traceState.panels.length === 0 || mode !== 'test' || testSource !== 'traced') return null;
    return compileTracedShellToVehicleRig(trace.traceState, trace.guide?.boundsSizeM ?? null);
  }, [trace.traceState, trace.guide, mode, testSource]);
  useEffect(() => () => tracedRig?.dispose(), [tracedRig]);

  const activeTestRig =
    testSource === 'imported' && importedRig
      ? importedRig
      : testSource === 'traced' && tracedRig
        ? tracedRig
        : rig;

  const activeEvoRoomId = evoRoomMode === 'daily' ? 'daily' : evoSoloRoomId;
  const buildGeneHex = useMemo(() => formatKolmogorovGene(packKolmogorovGene(groundLoadout)), [groundLoadout]);

  useEffect(() => {
    if (mode !== 'evolve') return;
    let cancelled = false;
    const client = new EvoRoomClient(activeEvoRoomId, {
      onSnapshot: (snap) => {
        if (cancelled) return;
        setEvoSnapshot(snap);
        setEvoFollowSlot((prev) =>
          typeof prev === 'number' && prev >= snap.genes.length ? 'leader' : prev,
        );
      },
      onStatus: (msg) => {
        if (!cancelled) setStatusMessage(msg);
      },
      onModeChange: (bm) => {
        if (!cancelled) setEvoBackendMode(bm);
      },
    });
    evoClientRef.current = client;

    client
      .connect(
        evoRoomMode === 'daily'
          ? undefined
          : {
              courseSeed: evoDesiredSeed,
              popSize: evoDesiredPopSize,
              mutationRate: evoDesiredMutRate,
              isPublic: false,
            },
      )
      .then(async () => {
        if (cancelled) return;
        if (pendingArenaSpliceRef.current) {
          const g = pendingArenaSpliceRef.current;
          pendingArenaSpliceRef.current = null;
          await client.injectGene(g);
        }
      })
      .catch((err) => {
        if (!cancelled) setStatusMessage(`Evolution error: ${err instanceof Error ? err.message : String(err)}`);
      });

    return () => {
      cancelled = true;
      client.close();
      if (evoClientRef.current === client) evoClientRef.current = null;
    };
  }, [mode, activeEvoRoomId, evoRoomMode]);

  const handleEvoHeatComplete = useCallback(async (generation: number, results: CarEvalResult[]) => {
    const client = evoClientRef.current;
    if (!client) return;
    await client.submitGenResult(generation, results);
  }, []);

  const handleEnterEvolutionArena = useCallback(() => {
    pendingArenaSpliceRef.current = buildGeneHex;
    setMode('evolve');
  }, [buildGeneHex]);

  const handleLoadGeneToBuild = useCallback((geneHex: string) => {
    const parsed = parseKolmogorovGene(geneHex);
    if (parsed === null) return;
    updateLoadoutExternal((prev) => unpackKolmogorovGene(parsed, prev));
    setMode('build');
    setStatusMessage(`Loaded ${formatKolmogorovGene(parsed)} into Build dock`);
  }, [updateLoadoutExternal]);

  const handleDriveGeneInTest = useCallback((geneHex: string) => {
    const parsed = parseKolmogorovGene(geneHex);
    if (parsed === null) return;
    updateLoadoutExternal((prev) => unpackKolmogorovGene(parsed, prev));
    setTestSource('procedural');
    setWorldId('c12-city');
    setMode('test');
    setStatusMessage(`Driving ${formatKolmogorovGene(parsed)} in Endless C12 City ∞`);
  }, [updateLoadoutExternal]);

  const bestChampionGeneHex =
    evoSnapshot?.hallOfFame[0]?.geneHex ??
    evoSnapshot?.bestHistory[evoSnapshot.bestHistory.length - 1]?.bestGene ??
    buildGeneHex;

  const handleShareEntryUrl = useCallback(async () => {
    if (typeof window === 'undefined') return;
    const shareGene = mode === 'evolve' ? bestChampionGeneHex : buildGeneHex;
    const tune = groundLoadout.tune;
    const tuneHex =
      tune && !isDefaultKolmogorovTune(tune)
        ? `0x${(tune.tuneByte & 0xff).toString(16).toUpperCase().padStart(2, '0')}`
        : null;
    const params = new URLSearchParams();
    if (mode === 'evolve') {
      params.set('mode', 'evolve');
      if (evoRoomMode === 'daily') params.set('room', 'daily');
    } else if (mode === 'test') {
      params.set('mode', 'test');
    }
    if (tuneHex) params.set('tune', tuneHex);
    const qs = params.toString();
    const relPath = `/g/${shareGene}${qs ? `?${qs}` : ''}`;
    const fullUrl = `${window.location.origin}${relPath}`;
    window.history.replaceState(null, '', relPath);
    if (!navigator.clipboard?.writeText) {
      setStatusMessage(`Share URL: ${fullUrl}`);
      return;
    }
    try {
      await navigator.clipboard.writeText(fullUrl);
      setStatusMessage(`Copied share URL + 3D OG card: ${fullUrl}`);
    } catch {
      setStatusMessage(`Clipboard denied. Share URL: ${fullUrl}`);
    }
  }, [mode, bestChampionGeneHex, buildGeneHex, groundLoadout.tune, evoRoomMode]);

  const handleSaveProject = useCallback(async () => {
    const projectPayload = buildCurrentProjectPayload();
    const saveRes = await saveGarageProjectIdb(projectPayload);
    const json = serializeGarageProject(projectPayload);
    const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `${groundLoadout.archetype}.kolmo-garage.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setStatusMessage(
      saveRes.ok
        ? `Saved ${groundLoadout.archetype}.kolmo-garage.json`
        : `Downloaded file (storage warning: ${saveRes.reason ?? 'unavailable'})`,
    );
  }, [buildCurrentProjectPayload, groundLoadout.archetype]);

  const clearPendingNativeKhr = useCallback(() => {
    const pending = pendingNativeKhrRef.current;
    pendingNativeKhrRef.current = null;
    if (pending && pending.bundle !== nativeKhrCarRef.current?.bundle) {
      disposeKhrBundle(pending.bundle);
    }
  }, []);

  const mountNativeKhrCar = useCallback((entry: { bundle: KhrAssetBundle; rawBuffer: ArrayBuffer; fileName: string }) => {
    const prev = nativeKhrCarRef.current;
    if (prev && prev.bundle !== entry.bundle) {
      disposeKhrBundle(prev.bundle);
    }
    nativeKhrCarRef.current = entry;
    setNativeKhrCar(entry);
    setDoorsOpen(false);
    setTestSource('native_khr');
    setMode('test');
    const jointCount = entry.bundle.bodies.filter((b) => b.joint !== null).length;
    setStatusMessage(
      `Driving native KHR ${entry.fileName} (${entry.bundle.wheels.length}W${jointCount > 0 ? ` · ${jointCount}J` : ''})`,
    );
  }, []);

  const applyIngestedToGate = useCallback((res: UniversalCadImportResult, targetMode: 'paint' | 'trace' | 'test') => {
    clearPendingNativeKhr();
    if (targetMode === 'test' && res.nativeKhrBundle) {
      disposeObjectTree(res.root);
      mountNativeKhrCar({ bundle: res.nativeKhrBundle, rawBuffer: res.rawBuffer, fileName: res.fileName });
      return;
    }
    if (parsedImportRootRef.current && parsedImportRootRef.current !== res.root) {
      disposeObjectTree(parsedImportRootRef.current);
    }
    parsedImportRootRef.current = res.root;
    if (res.nativeKhrBundle) {
      pendingNativeKhrRef.current = { bundle: res.nativeKhrBundle, rawBuffer: res.rawBuffer, fileName: res.fileName };
    }
    const nativeM = Math.max(0.08, Math.round(Math.max(res.sizeM[0], res.sizeM[2]) * 100) / 100);
    const isSiVehicleScale =
      res.format === 'procedural' || Boolean(res.nativeKhrBundle) || (nativeM >= 1.4 && nativeM <= 8.5);
    const defaultLen = isSiVehicleScale ? nativeM : 4.55;
    // Keep crisp Tripo T2 low-poly meshes (<=120k) untouched; default 5M H3.5 high-poly imports to 10k
    const defaultBudget = res.rawTriCount && res.rawTriCount > 120_000 ? 10_000 : 0;
    const gateTarget: 'paint' | 'trace' = targetMode === 'trace' ? 'trace' : 'paint';
    const nativeJointCount = res.nativeKhrBundle
      ? res.nativeKhrBundle.bodies.filter((b) => b.joint !== null).length
      : 0;
    setImportGate({
      fileName: res.fileName,
      rawBuffer: res.rawBuffer,
      rotDeg:
        !res.nativeKhrBundle && res.sizeM[0] > res.sizeM[2] * 1.15 && res.format === 'glb' ? [0, 90, 0] : [0, 0, 0],
      targetLengthM: defaultLen,
      useOriginalUv: true,
      rawSizeM: res.sizeM,
      rawTriCount: res.rawTriCount,
      maxTargetTris: defaultBudget,
      hasNativeKhr: Boolean(res.nativeKhrBundle),
      nativeWheelCount: res.nativeKhrBundle?.wheels.length ?? 0,
      nativeJointCount,
      targetMode: gateTarget,
    });
  }, [clearPendingNativeKhr, mountNativeKhrCar]);

  const handleLoadProject = useCallback(async (file: File) => {
    try {
      const lower = file.name.toLowerCase();
      const headBuf = await file.slice(0, 4).arrayBuffer();
      const isGlbMagic = headBuf.byteLength === 4 && new DataView(headBuf).getUint32(0, true) === 0x46546c67;
      if (isGlbMagic || lower.endsWith('.glb') || lower.endsWith('.gltf')) {
        const target: 'paint' | 'trace' | 'test' =
          mode === 'trace' ? 'trace' : mode === 'test' ? 'test' : 'paint';
        applyIngestedToGate(await ingestUniversalGarageFile(file), target);
        return;
      }
      const parsed = parseGarageProject(await file.text());
      await applyProjectDocument(parsed);
      const saveRes = await saveGarageProjectIdb(parsed);
      setStatusMessage(
        saveRes.ok
          ? `Loaded project ${file.name} (${parsed.loadout.archetype})`
          : `Loaded ${file.name} (storage warning: ${saveRes.reason ?? 'unavailable'})`,
      );
    } catch (err) {
      setStatusMessage(`Load error: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, [applyProjectDocument, applyIngestedToGate, mode]);

  const closeImportGate = useCallback(() => {
    clearPendingNativeKhr();
    disposeObjectTree(parsedImportRootRef.current);
    parsedImportRootRef.current = null;
    setImportGate(null);
  }, [clearPendingNativeKhr]);

  const handleDriveNativeKhr = useCallback(() => {
    const pending = pendingNativeKhrRef.current;
    if (!pending) return;
    pendingNativeKhrRef.current = null;
    disposeObjectTree(parsedImportRootRef.current);
    parsedImportRootRef.current = null;
    setImportGate(null);
    mountNativeKhrCar(pending);
  }, [mountNativeKhrCar]);

  const loadProceduralIntoPainter = useCallback(() => {
    flushCommitLiveLoadout();
    const active = ensureLiveRigReady(null);
    paintSessionRef.current?.dispose();
    const s = buildPaintSessionFromObject(active.root, { rotDeg: [0, 0, 0], targetLengthM: 0, maxTargetTris: 0, sourceName: active.root.name });
    paintSessionRef.current = s; setActivePaintPartId(s.parts.keys().next().value ?? 1);
    setDoorsOpen(false);
    setPaintVersion((v) => v + 1); setMode('paint'); setStatusMessage(`Loaded ${active.root.name} (${s.triCount.toLocaleString()} tris)`);
  }, []);

  const loadUncutIntoPainter = useCallback(() => {
    flushCommitLiveLoadout();
    const active = ensureLiveRigReady(null);
    paintSessionRef.current?.dispose();
    const s = buildPaintSessionFromObject(active.root, { rotDeg: [0, 0, 0], targetLengthM: 0, maxTargetTris: 0, sourceName: `${active.root.name}_Uncut`, fuseUncut: true });
    paintSessionRef.current = s;
    const doorFlId = ensureSemanticPart(s, 'door_fl', 'door_fl', '#d1322c');
    setActivePaintPartId(doorFlId);
    setPaintTool('knife');
    setDoorsOpen(false);
    setPaintWireframe(true);
    setPaintVersion((v) => v + 1);
    setMode('paint');
    setStatusMessage(`Loaded uncut ${active.root.name} shell (${s.triCount.toLocaleString()} tris) — pick a Cut Target & slice with Knife`);
  }, []);

  const handleQuickSelectTarget = useCallback((spec: QuickCutTargetSpec) => {
    const s = paintSessionRef.current;
    if (!s) return;
    const pid = ensureSemanticPart(s, spec.role, spec.name, spec.colorHex);
    setActivePaintPartId(pid);
    setDoorsOpen(false);
    if (paintTool === 'eyedropper' || paintTool === 'hole') setPaintTool('knife');
    setPaintVersion((v) => v + 1);
  }, [paintTool]);

  const handleUploadFile = useCallback(async (file: File, targetMode: 'paint' | 'trace' | 'test') => {
    try { applyIngestedToGate(await ingestUniversalGarageFile(file), targetMode); }
    catch (err) { setStatusMessage(`Import error: ${String(err)}`); }
  }, [applyIngestedToGate]);

  const openStarterGate = useCallback((targetMode: 'paint' | 'trace') => {
    try { applyIngestedToGate(buildProceduralImportStarter('ground:pickup'), targetMode); }
    catch (err) { setStatusMessage(`Starter error: ${String(err)}`); }
  }, [applyIngestedToGate]);

  const handleConfirmImportGate = useCallback(async (opts: { rotDeg: [number, number, number]; targetLengthM: number; useOriginalUv: boolean; maxTargetTris: number }) => {
    if (!importGate) return;
    clearPendingNativeKhr();
    try {
      const root = parsedImportRootRef.current ?? (await ingestUniversalGarageFile({ name: importGate.fileName, data: importGate.rawBuffer })).root;
      parsedImportRootRef.current = null;
      if (importGate.targetMode === 'trace') {
        const bvh = trace.loadGuideFromObject(root, opts);
        setImportGate(null); setMode('trace');
        setStatusMessage(`Ghost (${bvh.triCount.toLocaleString()} tris)`);
        return;
      }
      paintSessionRef.current?.dispose();
      const s = buildPaintSessionFromObject(root, { ...opts, sourceName: importGate.fileName.replace(/\.(glb|gltf|usd|usda|usdc|usdz|py|procedural)$/i, '') });
      paintSessionRef.current = s;
      setActivePaintPartId(s.parts.keys().next().value ?? 1);
      setPaintWireframe(s.triCount <= 16_000);
      setPaintVersion((v) => v + 1);
      setImportGate(null);
      setMode('paint');
      const wheelIslands = Array.from(s.parts.values()).filter((p) => p.role === 'wheel').length;
      setStatusMessage(
        `Loaded ${importGate.fileName} (${s.triCount.toLocaleString()} tris${wheelIslands > 0 ? ` · ${wheelIslands} wheel islands rigged` : ''})`
      );
    } catch (err) { setStatusMessage(`Bake error: ${String(err)}`); }
  }, [importGate, trace, clearPendingNativeKhr]);

  const handleExportGlb = useCallback(async () => {
    if (exporting) return;
    setExporting(true);
    try {
      if (mode === 'test' && testSource === 'native_khr' && nativeKhrCar) {
        const fname = nativeKhrCar.fileName.toLowerCase().endsWith('.glb')
          ? nativeKhrCar.fileName
          : `${nativeKhrCar.fileName.replace(/\.[^.]+$/, '')}_khr.glb`;
        setLastValidation({ valid: true, errors: [] });
        downloadBuffer(nativeKhrCar.rawBuffer, fname);
        setStatusMessage(`Exported native KHR ${fname} (${Math.round(nativeKhrCar.rawBuffer.byteLength / 1024)} KB)`);
        return;
      }
      let res;
      let fname;
      if (mode === 'trace' || (mode === 'test' && testSource === 'traced' && trace.traceState.panels.length > 0)) {
        const compiled = compileTracedShellToVehicleRig(trace.traceState, trace.guide?.boundsSizeM ?? null);
        try {
          res = await exportVehicleGlb(compiled, forwardAxis);
        } finally {
          compiled.dispose();
        }
        fname = 'kolmogorov_traced_khr.glb';
      } else if ((mode === 'paint' || (mode === 'test' && testSource === 'imported')) && paintSessionRef.current) {
        const s = paintSessionRef.current;
        const hasRotor = Array.from(s.parts.values()).some((p) => p.visible && p.triCount > 0 && (p.role === 'wheel' || p.role === 'thruster'));
        if (!hasRotor) {
          autoSegmentUncutVehicle(s);
          setPaintVersion((v) => v + 1);
        }
        const compiled = compilePaintSessionToVehicleRig(s);
        try {
          res = await exportVehicleGlb(compiled, forwardAxis);
        } finally {
          compiled.dispose();
        }
        fname = `${s.sourceName.toLowerCase().replace(/[^a-z0-9_-]/g, '_')}_khr.glb`;
      } else {
        flushCommitLiveLoadout();
        const active = ensureLiveRigReady(null);
        res = await exportVehicleGlb(active, forwardAxis);
        fname = `${active.root.name.toLowerCase()}.glb`;
      }
      setLastValidation(res.validation);
      if (!res.validation.valid) {
        setStatusMessage(`Export rejected: ${res.validation.errors.join(' · ')}`);
        return;
      }
      downloadBuffer(res.buffer, fname);
      setStatusMessage(`Exported ${fname} (${Math.round(res.buffer.byteLength / 1024)} KB)`);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setLastValidation({ valid: false, errors: [message] });
      setStatusMessage(`Export error: ${message}`);
    }
    finally { setExporting(false); }
  }, [exporting, mode, testSource, nativeKhrCar, rig, forwardAxis, trace.traceState, trace.guide]);

  useGarageShortcuts({
    mode,
    onUndo: () => { if (paintSessionRef.current && undoPaint(paintSessionRef.current)) setPaintVersion((v) => v + 1); },
    onRedo: () => { if (paintSessionRef.current && redoPaint(paintSessionRef.current)) setPaintVersion((v) => v + 1); },
    onToggleDoors: toggleDoors, onToggleWindows: toggleWindows, onToggleFlip: () => setFlipped((v) => !v), onToggleXray: () => setXray((v) => !v),
    onToggleSteer: () => setSteerSweep((v) => !v), onToggleThrottle: () => setThrottlePulse((v) => !v), onToggleIkDots: () => setShowIkDots((v) => !v),
    onToggleDock: () => setDockCollapsed((v) => !v), onFireSlug: () => setFireSlugNonce((n) => n + 1), onResetPad: () => setResetPadNonce((n) => n + 1),
    onToggleEvoPause: () => setEvoPaused((v) => !v),
    onTraceSeal: trace.sealCurrentPanel, onTraceCycleEdge: trace.cycleEdge, onTracePopDot: trace.popDraftDot,
    onTogglePaintWire: () => setPaintWireframe((v) => !v),
    onEscape: () => { setSelectedPartName(null); setEvoFollowSlot('leader'); closeImportGate(); },
  });

  const paintParts = useMemo(() => { void paintVersion; return paintSessionRef.current ? Array.from(paintSessionRef.current.parts.values()) : []; }, [paintVersion]);
  const curTraceSpec = RING_SEQUENCE[trace.stepIdx % RING_SEQUENCE.length], minTraceDots = curTraceSpec.bridgeCenter ? 2 : 3;
  const sharedBuildProps = {
    rig, doorsOpen, windowsOpen, flipped, xray, showPhysicsOverlays, showIkDots, steerSweep, throttlePulse, dockCollapsed, selectedPartName,
    onToggleDoors: toggleDoors, onToggleWindows: toggleWindows, onToggleFlip: () => setFlipped((v) => !v), onToggleXray: () => setXray((v) => !v),
    onTogglePhysics: () => setShowPhysicsOverlays((v) => !v), onToggleIkDots: () => setShowIkDots((v) => !v),
    onToggleSteer: () => setSteerSweep((v) => !v), onToggleThrottle: () => setThrottlePulse((v) => !v),
    onToggleDock: () => setDockCollapsed((v) => !v), onSendToPaint: loadProceduralIntoPainter,
    onEnterEvolutionArena: handleEnterEvolutionArena,
  };

  return (
    <div
      className="w-full h-dvh flex flex-col bg-[var(--surface-canvas)] text-zinc-100 relative overflow-hidden"
      onDragEnter={(e) => { e.preventDefault(); dragDepthRef.current += 1; setDragOver(true); }}
      onDragOver={(e) => e.preventDefault()}
      onDragLeave={() => { dragDepthRef.current = Math.max(0, dragDepthRef.current - 1); if (dragDepthRef.current === 0) setDragOver(false); }}
      onDrop={(e) => { e.preventDefault(); dragDepthRef.current = 0; setDragOver(false); const f = e.dataTransfer.files?.[0]; if (f) handleUploadFile(f, mode === 'trace' ? 'trace' : mode === 'test' ? 'test' : 'paint'); }}
    >
      <GarageHeader mode={mode} flatShading={groundLoadout.flatShading ?? true} orthoCamera={orthoCamera} kolmoStyle={kolmoStyle} forwardAxis={forwardAxis} exporting={exporting} lastValidation={lastValidation} onSetMode={(m) => { setMode(m); if (m === 'trace' && !trace.guide) trace.useProceduralAsGuide(); }} onToggleFlatShading={() => updateLoadoutExternal((p) => ({ ...p, flatShading: !(p.flatShading ?? true) }))} onToggleOrthoCamera={() => setOrthoCamera((v) => !v)} onToggleKolmoStyle={() => setKolmoStyle((v) => !v)} onSetForwardAxis={setForwardAxis} onShareUrl={handleShareEntryUrl} onSaveProject={handleSaveProject} onLoadProject={handleLoadProject} onExportGlb={handleExportGlb} />

      <div className="relative flex-1 min-h-0 flex">
        {statusMessage && (
          <button
            type="button"
            onClick={() => setStatusMessage(null)}
            className={`absolute top-2.5 left-1/2 -translate-x-1/2 z-30 max-w-[90vw] truncate px-2.5 py-1 rounded-xs border text-[11px] font-mono cursor-pointer ${
              /error|rejected/i.test(statusMessage)
                ? 'bg-rose-950/95 border-rose-500/50 text-rose-200'
                : 'bg-[var(--surface-dock)]/95 border-[var(--border-hairline)] text-[var(--accent-valid)]'
            }`}
            title="Click to dismiss"
          >
            {statusMessage}
          </button>
        )}
        {(mode === 'build' || mode === 'test') && <div className="absolute bottom-3 left-3 z-20 flex gap-2 bg-zinc-900/90 px-3 py-2 text-xs">
          <label className="cursor-pointer">{driver ? 'Replace driver' : 'Import driver'}
            <input className="sr-only" type="file" accept=".vrm,.glb" onChange={e => {
              const file = e.currentTarget.files?.[0]; e.currentTarget.value = ''; if (file) void loadDriver(file);
            }} />
          </label>
          {driver && <button onClick={() => { driverRequest.current++; setDriver(null); }}>Remove driver</button>}
        </div>}
        <GarageScene driver={driver}
          orthoCamera={orthoCamera} kolmoStyle={kolmoStyle} partOffsets={groundOffsets} testTelemetryRef={testTelemetryRef} mode={mode} archetype={groundLoadout.archetype} rig={rig} testRig={activeTestRig}
          nativeTestBundle={testSource === 'native_khr' ? nativeKhrCar?.bundle ?? null : null}
          paintSession={paintSessionRef.current} paintVersion={paintVersion} paintWireframe={paintWireframe} doorsOpen={doorsOpen} windowsOpen={windowsOpen} flipped={flipped} xray={xray}
          showPhysicsOverlays={showPhysicsOverlays} showIkDots={showIkDots} steerSweep={steerSweep} throttlePulse={throttlePulse}
          gravityId={gravityId} worldId={worldId} padPaused={padPaused} padTimeScale={padSlowMo ? 0.25 : 1} ecctrlDebug={ecctrlDebug}
          fireSlugNonce={fireSlugNonce} resetPadNonce={resetPadNonce} selectedPartName={selectedPartName} onSelectPart={setSelectedPartName}
          onToggleDoors={toggleDoors}
          onPartOffsetCommit={(n, off) => updateOffsetsExternal((p) => ({ ...p, [n]: off }))}
          onResetPartOffset={(n) => updateOffsetsExternal((p) => { const next = { ...p }; delete next[n]; return next; })}
          paintTool={paintTool} brushThrough={brushThrough} activePaintPartId={activePaintPartId} brushRadiusM={brushRadiusM}
          onPickPaintPartId={setActivePaintPartId} onPaintMutated={(msg) => { setPaintVersion((v) => v + 1); if (msg) setStatusMessage(msg); }}
          traceGuide={trace.guide} traceState={trace.traceState} onTraceDot={trace.addSurfaceDot}
          evoProps={
            mode === 'evolve' && evoSnapshot
              ? {
                  courseSeed: evoSnapshot.courseSeed,
                  generation: evoSnapshot.generation,
                  genes: evoSnapshot.genes,
                  paused: evoPaused,
                  timeScale: evoSlowMo ? 0.25 : 1,
                  followSlot: evoFollowSlot,
                  onFollowSlotChange: setEvoFollowSlot,
                  skipHeatNonce: evoSkipHeatNonce,
                  breedNowNonce: evoBreedNowNonce,
                  telemetryRef: evoTelemetryRef,
                  hudRefs: evoHudRefs,
                  kolmoStyle,
                  onHeatComplete: handleEvoHeatComplete,
                }
              : undefined
          }
        />

        <Suspense fallback={null}>
          {mode === 'evolve' && (
            <EvolutionHudOverlay
              snapshot={evoSnapshot}
              backendMode={evoBackendMode}
              followSlot={evoFollowSlot}
              hudRefs={evoHudRefs}
              onFollowSlot={setEvoFollowSlot}
              onLoadGeneToBuild={handleLoadGeneToBuild}
              onDriveGeneInTest={handleDriveGeneInTest}
            />
          )}

          {mode === 'test' && touchControlsOn && (
            <TestPadTouchControls doorsOpen={doorsOpen} windowsOpen={windowsOpen} onToggleDoors={toggleDoors} onToggleWindows={toggleWindows} onFireSlug={() => setFireSlugNonce((n) => n + 1)} onResetPad={() => setResetPadNonce((n) => n + 1)} />
          )}
        </Suspense>

        {mode === 'trace' && (
          <div className="absolute top-[max(0.625rem,env(safe-area-inset-top))] left-[max(0.625rem,env(safe-area-inset-left))] max-w-[calc(100%-1.25rem)] z-10 pointer-events-none flex items-center gap-2 px-2.5 py-1 rounded-xs bg-[var(--surface-dock)]/95 border border-[var(--border-hairline)] text-[11px]">
            <span className="w-2.5 h-2.5 rounded-xs shrink-0" style={{ backgroundColor: curTraceSpec.colorHex }} />
            <span className="font-semibold text-[var(--ink-primary)] whitespace-nowrap">{curTraceSpec.label}</span>
            <span className="text-[var(--ink-muted)] font-mono text-[10px] whitespace-nowrap hidden sm:inline">· Click {minTraceDots}+ dots {trace.traceState.openEdges.length > 0 ? '(cyan = shared seam)' : 'on ghost'} → Enter</span>
          </div>
        )}

        {mode === 'paint' && paintParts.length === 0 && (
          <div className="absolute inset-0 z-10 flex items-center justify-center p-3 overflow-y-auto pointer-events-none">
            <div className="pointer-events-auto max-w-xs w-full max-h-full overflow-y-auto rounded-sm border border-[var(--border-hairline)] bg-[var(--surface-dock)]/96 p-3.5 space-y-2">
              <div className="flex items-baseline justify-between border-b border-[var(--border-hairline)] pb-1.5">
                <span className="text-xs font-semibold text-[var(--ink-primary)]">Mesh Slicer &amp; KHR Rig</span>
                <span className="font-mono text-[10px] text-[var(--ink-muted)]">01 // PAINT</span>
              </div>
              <p className="text-[11px] text-[var(--ink-muted)] leading-relaxed">Drop <code className="text-[var(--ink-primary)]">.glb</code> or <code className="text-[var(--ink-primary)]">.gltf</code> to orient, slice panels, and compile KHR bodies.</p>
              <label className="touch-target w-full inline-flex items-center justify-center gap-1.5 py-1.5 px-3 rounded-xs bg-[var(--accent-signal)] text-zinc-950 text-xs font-semibold whitespace-nowrap cursor-pointer">
                <Upload className="w-3.5 h-3.5" /> Load .glb / .gltf
                <input type="file" accept={UNIVERSAL_CAD_ACCEPT} className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) handleUploadFile(f, 'paint'); e.target.value = ''; }} />
              </label>
              <button type="button" onClick={loadUncutIntoPainter} className="touch-target w-full inline-flex items-center justify-center gap-1.5 py-1.5 px-3 rounded-xs bg-[var(--accent-valid)] text-zinc-950 text-xs font-semibold whitespace-nowrap cursor-pointer"><Scissors className="w-3.5 h-3.5" />Slice Uncut Build Shell</button>
              <button type="button" onClick={loadProceduralIntoPainter} className="touch-target w-full inline-flex items-center justify-center gap-1.5 py-1.5 px-3 rounded-xs bg-[var(--surface-control)] border border-[var(--border-hairline)] text-[var(--ink-primary)] text-xs font-medium whitespace-nowrap cursor-pointer"><Car className="w-3.5 h-3.5" />Load Pre-Cut Build Car</button>
              <button type="button" onClick={() => openStarterGate('paint')} className="touch-target w-full inline-flex items-center justify-center gap-1.5 py-1.5 px-3 rounded-xs bg-[var(--surface-canvas)] border border-[var(--border-hairline)] text-[var(--ink-muted)] hover:text-[var(--ink-primary)] text-xs whitespace-nowrap cursor-pointer"><Code2 className="w-3.5 h-3.5" /> Starters</button>
            </div>
          </div>
        )}

        {dragOver && (
          <div className="absolute inset-0 z-40 bg-amber-400/8 border border-dashed border-[var(--accent-signal)] flex items-center justify-center pointer-events-none">
            <div className="px-3 py-1.5 rounded-xs bg-[var(--surface-dock)] border border-[var(--border-hairline)] text-amber-200 font-mono text-xs whitespace-nowrap">Drop .glb / .gltf → Import Gate</div>
          </div>
        )}
      </div>

      {mode === 'build' && (
        <GarageBuildDock
          {...sharedBuildProps}
          loadout={groundLoadout}
          onUpdateLoadout={(patch) => updateLoadoutExternal((prev) => ({ ...prev, ...patch }))}
          onResetOffsets={() => { updateOffsetsExternal({}); setSelectedPartName(null); }}
          onOpenShapeCad={() => setShapeCadOpen(true)}
          onOpenTuneLut={() => setTuneLutOpen(true)}
        />
      )}

      <Suspense fallback={null}>
        {mode === 'trace' && (
          <TraceDock
            hasGuide={Boolean(trace.guide)} traceState={trace.traceState} stepIdx={trace.stepIdx} wallThicknessCm={trace.wallThicknessCm}
            ghostOpacity={trace.ghostOpacity} doorsOpen={doorsOpen} dockCollapsed={dockCollapsed}
            onSelectStep={trace.setStepIdx} onSealCurrentPanel={trace.sealCurrentPanel} onCycleSharedEdge={trace.cycleEdge}
            onUndoDraftDot={trace.popDraftDot} onClearDraft={trace.clearDraft} onResetAll={trace.resetAll}
            onSetWallThicknessCm={trace.setWallThicknessCm} onSetGhostOpacity={trace.updateGhostOpacity}
            onToggleDoors={toggleDoors} onToggleDock={() => setDockCollapsed((v) => !v)}
            onUploadGuideGlb={(f) => handleUploadFile(f, 'trace')} onUseProceduralAsGuide={trace.useProceduralAsGuide}
            onOpenStarterGate={() => openStarterGate('trace')}
            onTestDrive={() => { setTestSource('traced'); setMode('test'); }}
          />
        )}

        {mode === 'paint' && (
          <PaintDock
            parts={paintParts} activePartId={activePaintPartId} paintTool={paintTool} paintWireframe={paintWireframe} brushThrough={brushThrough} doorsOpen={doorsOpen}
            displayMode={paintSessionRef.current?.displayMode ?? 'segments'} brushRadiusM={brushRadiusM}
            canUndo={(paintSessionRef.current?.undoStack.length ?? 0) > 0} canRedo={(paintSessionRef.current?.redoStack.length ?? 0) > 0}
            boundsSizeM={paintSessionRef.current?.boundsSizeM ?? null} totalTris={paintSessionRef.current?.triCount ?? 0} dockCollapsed={dockCollapsed}
            onSelectPartId={setActivePaintPartId}
            onQuickSelectTarget={handleQuickSelectTarget}
            onToggleVisibility={(id, isolate) => {
              const s = paintSessionRef.current;
              if (!s) return;
              if (isolate) { isolatePaintPart(s, id); setPaintVersion((v) => v + 1); return; }
              const p = s.parts.get(id);
              if (p) { p.visible = !p.visible; syncPaintColors(s); setPaintVersion((v) => v + 1); }
            }}
            onToggleLock={(id) => { const s = paintSessionRef.current; const p = s?.parts.get(id); if (p) { p.locked = !p.locked; setPaintVersion((v) => v + 1); } }}
            onChangePartRole={(id, role: VehicleSemanticRole) => { const s = paintSessionRef.current; const p = s?.parts.get(id); if (s && p) { p.role = role; syncPaintColors(s); setPaintVersion((v) => v + 1); } }}
            onAddNewPart={() => {
              const s = paintSessionRef.current; if (!s) return;
              const id = s.nextPartId++;
              const colorHex = pickDistinctPartColor(Array.from(s.parts.values()).map((p) => p.colorHex), id);
              s.parts.set(id, { id, name: `part_${id}`, role: 'static_part', colorHex, visible: true, locked: false, triCount: 0 });
              setActivePaintPartId(id); setPaintVersion((v) => v + 1);
            }}
            onMergeParts={(ids) => { const s = paintSessionRef.current; if (!s || ids.length < 2) return; mergePaintParts(s, ids, ids[0]); setActivePaintPartId(ids[0]); setPaintVersion((v) => v + 1); }}
            onSetTool={(t) => { setDoorsOpen(false); setPaintTool(t); }}
            onToggleWireframe={() => setPaintWireframe((v) => !v)}
            onToggleBrushThrough={() => setBrushThrough((v) => !v)}
            onToggleDoors={toggleDoors}
            onToggleDisplayMode={() => {
              const s = paintSessionRef.current; if (!s) return;
              setPaintDisplayMode(s, s.displayMode === 'original' ? 'segments' : 'original');
              setPaintVersion((v) => v + 1);
            }}
            onSetBrushRadius={setBrushRadiusM}
            onAutoCut={() => {
              const s = paintSessionRef.current; if (!s) return;
              setDoorsOpen(false);
              const { wheelCount } = autoSegmentUncutVehicle(s);
              setPaintVersion((v) => v + 1);
              setStatusMessage(`Auto-cut ${wheelCount} wheels + chassis`);
            }}
            onRotateY={(deg) => {
              const s = paintSessionRef.current; if (!s) return;
              setDoorsOpen(false);
              rotatePaintSession(s, 0, deg, 0);
              setPaintVersion((v) => v + 1);
            }}
            tune={paintSessionRef.current?.tune}
            onOpenTuneLut={() => setTuneLutOpen(true)}
            onTestDrive={() => {
              const s = paintSessionRef.current;
              if (!s) return;
              setDoorsOpen(false);
              const hasRotor = Array.from(s.parts.values()).some((p) => p.visible && p.triCount > 0 && (p.role === 'wheel' || p.role === 'thruster'));
              if (!hasRotor) {
                autoSegmentUncutVehicle(s);
                setPaintVersion((v) => v + 1);
              }
              setTestSource('imported');
              setMode('test');
            }}
            onUndo={() => { if (paintSessionRef.current && undoPaint(paintSessionRef.current)) setPaintVersion((v) => v + 1); }}
            onRedo={() => { if (paintSessionRef.current && redoPaint(paintSessionRef.current)) setPaintVersion((v) => v + 1); }}
            onToggleDock={() => setDockCollapsed((v) => !v)} onUploadFile={(f) => handleUploadFile(f, 'paint')}
            onLoadProceduralIntoPainter={loadProceduralIntoPainter} onLoadUncutIntoPainter={loadUncutIntoPainter} onOpenStarterGate={() => openStarterGate('paint')}
          />
        )}

        {mode === 'test' && (
          <TestPadDock
            telemetryRef={testTelemetryRef} doorsOpen={doorsOpen} windowsOpen={windowsOpen} dockCollapsed={dockCollapsed} touchControlsOn={touchControlsOn}
            hasNativeKhrCar={Boolean(nativeKhrCar)} hasImportedCar={paintParts.length > 0} hasTracedCar={trace.traceState.panels.length > 0}
            testSource={testSource} onSetTestSource={setTestSource}
            gravityId={gravityId} worldId={worldId} onSetWorld={setWorldId} onSetGravity={setGravityId} slowMo={padSlowMo} onToggleSlowMo={() => setPadSlowMo((v) => !v)}
            paused={padPaused} onTogglePause={() => setPadPaused((v) => !v)} ecctrlDebug={ecctrlDebug} onToggleEcctrlDebug={() => setEcctrlDebug((v) => !v)}
            onToggleDoors={toggleDoors} onToggleWindows={toggleWindows} onFireSlug={() => setFireSlugNonce((n) => n + 1)}
            onResetPad={() => setResetPadNonce((n) => n + 1)} onToggleDock={() => setDockCollapsed((v) => !v)}
            onToggleTouchControls={() => { manualTouchRef.current = true; setTouchControlsOn((v) => !v); }}
          />
        )}

        {mode === 'evolve' && (
          <EvolutionDock
            roomMode={evoRoomMode}
            snapshot={evoSnapshot}
            paused={evoPaused}
            slowMo={evoSlowMo}
            dockCollapsed={dockCollapsed}
            buildGeneHex={buildGeneHex}
            followSlot={evoFollowSlot}
            telemetryRef={evoTelemetryRef}
            onSetRoomMode={setEvoRoomMode}
            onTogglePause={() => setEvoPaused((v) => !v)}
            onSkipHeat={() => setEvoSkipHeatNonce((n) => n + 1)}
            onBreedNow={() => setEvoBreedNowNonce((n) => n + 1)}
            onToggleSlowMo={() => setEvoSlowMo((v) => !v)}
            onCycleFocus={() => {
              const count = evoSnapshot?.genes.length ?? EVO_POP_SIZE;
              setEvoFollowSlot((prev) =>
                prev === 'leader'
                  ? 0
                  : prev === null
                    ? 'leader'
                    : prev + 1 >= count
                      ? null
                      : prev + 1,
              );
            }}
            onSpliceBuildCar={() => {
              evoClientRef.current?.injectGene(buildGeneHex);
            }}
            onEditBest={() => handleLoadGeneToBuild(bestChampionGeneHex)}
            onDriveBest={() => handleDriveGeneInTest(bestChampionGeneHex)}
            onChangePopSize={(popSize) => {
              setEvoDesiredPopSize(popSize);
              evoClientRef.current?.patchConfig({ popSize });
            }}
            onChangeMutationRate={(mutationRate) => {
              setEvoDesiredMutRate(mutationRate);
              evoClientRef.current?.patchConfig({ mutationRate });
            }}
            onChangeCourseSeed={(courseSeed) => {
              setEvoDesiredSeed(courseSeed);
              evoClientRef.current?.patchConfig({ courseSeed });
            }}
            onResetRoom={() => evoClientRef.current?.patchConfig({ reset: true })}
            onToggleDock={() => setDockCollapsed((v) => !v)}
          />
        )}
      </Suspense>

      <Suspense fallback={null}>
        <TuneLutModal
          open={tuneLutOpen}
        targetLabel={
          mode === 'paint' && paintSessionRef.current
            ? `PAINT // ${paintSessionRef.current.sourceName}`
            : `BUILD // ${buildGeneHex}`
        }
        baseEngineHp={
          mode === 'paint' && paintSessionRef.current
            ? 320
            : rig.engineHp / Math.max(0.5, groundLoadout.tune?.hpMultiplier ?? 1)
        }
        tune={
          mode === 'paint' && paintSessionRef.current
            ? paintSessionRef.current.tune
            : groundLoadout.tune
        }
        onChangeTune={(nextTune) => {
          if (mode === 'paint' && paintSessionRef.current) {
            paintSessionRef.current.tune = nextTune;
            setPaintVersion((v) => v + 1);
          } else {
            updateLoadoutExternal((prev) => ({ ...prev, tune: nextTune }));
          }
        }}
        onClose={() => setTuneLutOpen(false)}
        onTestDrive={() => {
          if (mode === 'paint' && paintSessionRef.current) {
            const s = paintSessionRef.current;
            const hasRotor = Array.from(s.parts.values()).some((p) => p.visible && p.triCount > 0 && (p.role === 'wheel' || p.role === 'thruster'));
            if (!hasRotor) autoSegmentUncutVehicle(s);
            setPaintVersion((v) => v + 1);
            setTestSource('imported');
          } else {
            setTestSource('procedural');
          }
          setMode('test');
        }}
        />
      </Suspense>

      <Suspense fallback={null}>
        <CadShapeModal
          open={shapeCadOpen}
        initialSpec={null}
        activeCount={groundLoadout.customShapes?.length ?? 0}
        onClose={() => setShapeCadOpen(false)}
        onApply={(spec) => updateLoadoutExternal((prev) => ({ ...prev, customShapes: [...(prev.customShapes ?? []), spec] }))}
        onClearAll={() => updateLoadoutExternal((prev) => ({ ...prev, customShapes: [] }))}
        onExportGlb={async (spec) => { try { downloadBuffer(await exportStandaloneShapeGlb(spec), `${spec.name}.glb`); } catch (err) { setStatusMessage(`Export error: ${String(err)}`); } }}
        />
      </Suspense>

      <Suspense fallback={null}>
        <ImportGateModal
          config={importGate}
          previewRoot={parsedImportRootRef.current}
          onSelectStarter={(pid) => { if (importGate) applyIngestedToGate(buildProceduralImportStarter(pid), importGate.targetMode); }}
          onDriveNativeKhr={importGate?.hasNativeKhr ? handleDriveNativeKhr : undefined}
          onCancel={closeImportGate}
          onConfirm={handleConfirmImportGate}
        />
      </Suspense>
    </div>
  );
}
