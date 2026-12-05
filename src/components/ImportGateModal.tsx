import React, { useEffect, useMemo, useState } from 'react';
import * as THREE from 'three';
import { Canvas } from '@react-three/fiber';
import { Center, GizmoHelper, GizmoViewport, Grid, OrbitControls, PivotControls, Resize } from '@react-three/drei';
import { Check, Code2, Cpu, Play, RotateCcw, RotateCw, Ruler, X } from 'lucide-react';
import type { ImportGateConfig } from '../engine/vehicleSpecs';
import { hasImportReview, nativeQuarterTurns, type ImportReview } from '../engine/nativeImportGate';
import { GARAGE_PROCEDURAL_IMPORT_PRESETS } from '../engine/paintSegmenter';

export type ImportGateModalConfig = ImportGateConfig;

interface ImportGateModalProps {
  config: ImportGateModalConfig | null;
  previewRoot: THREE.Object3D | null;
  onSelectStarter?: (presetId: string) => void;
  onDriveNativeKhr?: (review: ImportReview) => void;
  nativeBusy?: boolean;
  nativeError?: string | null;
  onCancel: () => void;
  onConfirm: (opts: ImportReview & {
    rotDeg: [number, number, number];
    targetLengthM: number;
    useOriginalUv: boolean;
    maxTargetTris: number;
  }) => void;
}

const GROUND_PRESETS = [
  { label: '1.8m Kart', m: 1.8 },
  { label: '4.05m Kei', m: 4.05 },
  { label: '4.25m Coupe', m: 4.25 },
  { label: '4.55m Pickup', m: 4.55 },
  { label: '4.76m Baja', m: 4.76 },
  { label: '5.45m 6x6', m: 5.45 },
];

const POLY_BUDGET_PRESETS = [
  { label: 'Original', tris: 0 },
  { label: '1.5k Low', tris: 1_500 },
  { label: '5k Crisp', tris: 5_000 },
  { label: '10k T2', tris: 10_000 },
  { label: '35k High', tris: 35_000 },
];

const _tmpEuler = new THREE.Euler();
const _tmpQuat = new THREE.Quaternion();
const _tmpPos = new THREE.Vector3();
const _tmpScl = new THREE.Vector3();

const ImportPreviewScene: React.FC<{
  sourceRoot: THREE.Object3D;
  rotDeg: [number, number, number];
  onRotDegChange: (next: [number, number, number]) => void;
}> = ({ sourceRoot, rotDeg, onRotDegChange }) => {
  const previewClone = useMemo(() => sourceRoot.clone(true), [sourceRoot]);

  const pivotMatrix = useMemo(() => {
    const m = new THREE.Matrix4();
    m.makeRotationFromEuler(
      new THREE.Euler(
        THREE.MathUtils.degToRad(rotDeg[0]),
        THREE.MathUtils.degToRad(rotDeg[1]),
        THREE.MathUtils.degToRad(rotDeg[2])
      )
    );
    return m;
  }, [rotDeg]);

  return (
    <>
      <color attach="background" args={['#0c0d11']} />
      <ambientLight intensity={0.85} />
      <directionalLight position={[6, 10, 8]} intensity={1.5} />
      <directionalLight position={[-6, 4, -6]} intensity={0.6} />

      <Grid
        args={[16, 16]}
        cellSize={0.5}
        cellThickness={0.5}
        cellColor="#27272a"
        sectionSize={2}
        sectionThickness={1}
        sectionColor="#3f3f46"
        fadeDistance={16}
        position={[0, -1.2, 0]}
      />

      {/* +Z Forward indicator arrow on the floor */}
      <group position={[0, -1.18, 0]}>
        <mesh position={[0, 0, 1.35]} rotation={[Math.PI / 2, 0, 0]}>
          <cylinderGeometry args={[0.035, 0.035, 1.5, 8]} />
          <meshBasicMaterial color="#22d3ee" />
        </mesh>
        <mesh position={[0, 0, 2.25]} rotation={[Math.PI / 2, 0, 0]}>
          <coneGeometry args={[0.14, 0.34, 10]} />
          <meshBasicMaterial color="#22d3ee" />
        </mesh>
      </group>

      <PivotControls
        matrix={pivotMatrix}
        autoTransform={false}
        disableAxes
        disableSliders
        disableScaling
        depthTest={false}
        scale={1.8}
        onDrag={(local) => {
          local.decompose(_tmpPos, _tmpQuat, _tmpScl);
          _tmpEuler.setFromQuaternion(_tmpQuat, 'XYZ');
          onRotDegChange([
            Math.round(THREE.MathUtils.radToDeg(_tmpEuler.x)),
            Math.round(THREE.MathUtils.radToDeg(_tmpEuler.y)),
            Math.round(THREE.MathUtils.radToDeg(_tmpEuler.z)),
          ]);
        }}
      />
      <group
        rotation={[
          THREE.MathUtils.degToRad(rotDeg[0]),
          THREE.MathUtils.degToRad(rotDeg[1]),
          THREE.MathUtils.degToRad(rotDeg[2]),
        ]}
      >
        <Resize scale={3.2}>
          <Center>
            <primitive object={previewClone} dispose={null} />
          </Center>
        </Resize>
      </group>

      <OrbitControls makeDefault enableDamping dampingFactor={0.08} />
      <GizmoHelper alignment="top-right" margin={[48, 48]}>
        <GizmoViewport axisColors={['#ef4444', '#22c55e', '#3b82f6']} labelColor="#f2efe9" />
      </GizmoHelper>
    </>
  );
};

export const ImportGateModal: React.FC<ImportGateModalProps> = ({
  config, previewRoot, onSelectStarter, onDriveNativeKhr, nativeBusy, nativeError, onCancel, onConfirm,
}) => {
  const [rotDeg, setRotDeg] = useState<[number, number, number]>(config?.rotDeg ?? [0, 0, 0]);
  const [targetLengthM, setTargetLengthM] = useState<number>(config?.targetLengthM ?? 4.55);
  const [useOriginalUv, setUseOriginalUv] = useState<boolean>(config?.useOriginalUv ?? true);
  const [maxTargetTris, setMaxTargetTris] = useState<number>(config?.maxTargetTris ?? 0);
  const [orientationConfirmed, setOrientationConfirmed] = useState(false);
  const [sizeConfirmed, setSizeConfirmed] = useState(false);
  const changeRotation = (value: [number, number, number]) => {
    if (nativeBusy) return;
    setRotDeg(value);
    setOrientationConfirmed(false);
    setSizeConfirmed(false);
  };
  const changeSize = (value: number) => {
    if (nativeBusy) return;
    setTargetLengthM(value);
    setSizeConfirmed(false);
  };

  useEffect(() => {
    if (!config) return;
    setRotDeg(config.rotDeg);
    setTargetLengthM(config.targetLengthM);
    setUseOriginalUv(config.useOriginalUv);
    setMaxTargetTris(config.maxTargetTris ?? 0);
    setOrientationConfirmed(false);
    setSizeConfirmed(false);
  }, [config]);

  const previewDims = useMemo(() => {
    if (!config) return [0, 0, 0];
    const box = new THREE.Box3();
    if (previewRoot) {
      previewRoot.updateMatrixWorld(true);
      const matrix = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(...rotDeg.map(THREE.MathUtils.degToRad) as [number, number, number]));
      const objectToOriented = new THREE.Matrix4(), localBounds = new THREE.Box3();
      previewRoot.traverse((object) => {
        if (!(object instanceof THREE.Mesh)) return;
        if (!object.geometry.boundingBox) object.geometry.computeBoundingBox();
        if (!object.geometry.boundingBox) return;
        objectToOriented.multiplyMatrices(matrix, object.matrixWorld);
        box.union(localBounds.copy(object.geometry.boundingBox).applyMatrix4(objectToOriented));
      });
    }
    const [w, h, l] = box.isEmpty() ? config.rawSizeM : box.getSize(new THREE.Vector3()).toArray();
    const nativeScale = config.hasNativeKhr && targetLengthM === config.targetLengthM;
    const s = nativeScale ? 1 : targetLengthM / Math.max(w, l, 1e-4);
    return [w, h, l].map((v) => Math.round(v * s * 100) / 100);
  }, [config, previewRoot, rotDeg, targetLengthM]);

  if (!config) return null;

  const nativeLen = config.hasNativeKhr ? config.targetLengthM : Math.max(0.05, Math.round(Math.max(config.rawSizeM[0], config.rawSizeM[2]) * 100) / 100);
  const presets = [{ label: `Native (${nativeLen.toFixed(2)} m)`, m: nativeLen }, ...GROUND_PRESETS];
  const sliderMax = Math.max(8.0, targetLengthM);
  const rawTris = config.rawTriCount;
  const willDecimate = maxTargetTris > 0 && rawTris !== undefined && rawTris > maxTargetTris;
  const starterList = GARAGE_PROCEDURAL_IMPORT_PRESETS;
  const needsReview = config.rawBuffer.byteLength > 0;
  const review = { rotDeg, targetLengthM, orientationConfirmed, sizeConfirmed };
  const reviewed = !needsReview || hasImportReview(review);
  const nativeRotation = nativeQuarterTurns(rotDeg);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--surface-canvas)]/84 p-3">
      <div className="w-full max-w-4xl max-h-[92dvh] rounded-sm border border-[var(--border-hairline)] bg-[var(--surface-dock)] flex flex-col overflow-hidden">
        <div className="shrink-0 flex items-center justify-between gap-2 px-3.5 py-2 border-b border-zinc-800">
          <div className="flex items-center gap-2 text-xs font-semibold text-zinc-100 min-w-0">
            <Ruler className="w-4 h-4 text-amber-400 shrink-0" />
            <span className="truncate">Import Gate — {config.fileName}</span>
            <span className="text-[10px] font-normal text-cyan-300 whitespace-nowrap">Point nose along cyan +Z arrow</span>
          </div>
          <button type="button" onClick={onCancel} className="touch-target inline-flex items-center justify-center p-1 text-zinc-400 hover:text-zinc-100 cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 min-h-0 grid grid-cols-1 md:grid-cols-[1.25fr_1fr] overflow-hidden">
          {/* Live 3D Orientation Viewport */}
          <div className="relative min-h-[240px] md:min-h-[380px] bg-[#0c0d11] border-b md:border-b-0 md:border-r border-zinc-800">
            {previewRoot ? (
              <Canvas dpr={[1, 2]} camera={{ position: [3.2, 2.2, 4.4], fov: 38, near: 0.01, far: 1000 }}>
                <ImportPreviewScene sourceRoot={previewRoot} rotDeg={rotDeg} onRotDegChange={nativeBusy ? () => {} : changeRotation} />
              </Canvas>
            ) : (
              <div className="w-full h-full flex items-center justify-center text-xs text-zinc-500">No 3D preview</div>
            )}
            <div className="absolute bottom-2 left-2 pointer-events-none flex items-center gap-1.5 px-2 py-1 rounded bg-zinc-950/85 border border-zinc-800 text-[10px] text-zinc-300">
              <span className="inline-block w-2 h-2 rounded-full bg-cyan-400" />
              <span>+Z Forward · Drag gizmo rings or use +90° / 180°</span>
            </div>
          </div>

          {/* Step 1 Orient + Step 2 Size Controls */}
          <div className="overflow-y-auto p-3.5 space-y-3 text-xs">
            {onSelectStarter && (
              <div className="space-y-1.5">
                <span className="inline-flex items-center gap-1 font-medium text-[var(--ink-primary)]">
                  <Code2 className="w-3.5 h-3.5 text-cyan-400" /> Starters
                </span>
                <div className="flex items-center gap-1 overflow-x-auto no-scrollbar pb-0.5">
                  {starterList.map((st) => (
                    <button
                      key={st.id} type="button" title={st.description}
                      onClick={() => onSelectStarter(st.id)}
                      className={`touch-target inline-flex items-center justify-center px-2 py-0.5 rounded border text-[11px] whitespace-nowrap shrink-0 cursor-pointer ${config.fileName.startsWith(st.id.split(':')[1]!) ? 'bg-cyan-500/20 border-cyan-400 text-cyan-200 font-medium' : 'bg-zinc-900 border-zinc-800 text-zinc-300 hover:border-zinc-700'}`}
                    >
                      {st.label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="rounded-lg bg-zinc-900/90 border border-zinc-800 px-3 py-2 flex items-center justify-between gap-2">
              <div>
                <div className="text-[10px] text-zinc-400">Raw {rawTris !== undefined ? `· ${rawTris.toLocaleString()} tris` : ''}</div>
                <div className="font-mono text-[11px] text-zinc-200 whitespace-nowrap">{config.rawSizeM[0]} × {config.rawSizeM[1]} × {config.rawSizeM[2]} m</div>
              </div>
              <div className="text-right">
                <div className="text-[10px] text-amber-400 font-medium">SI Output (minY=0)</div>
                <div className="font-mono text-[11px] text-zinc-100 whitespace-nowrap">W {previewDims[0]} × H {previewDims[1]} × L {previewDims[2]} m</div>
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-1">
                <span className="font-medium text-zinc-300">1. Orient (+Z Forward, +Y Up)</span>
                <div className="flex items-center gap-1">
                  <button type="button" onClick={() => changeRotation([rotDeg[0], (rotDeg[1] + 90) % 360, rotDeg[2]])} className="touch-target inline-flex items-center gap-1 px-2 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer">
                    <RotateCw className="w-3 h-3" /> +90°
                  </button>
                  <button type="button" onClick={() => changeRotation([rotDeg[0], (rotDeg[1] + 180) % 360, rotDeg[2]])} className="touch-target inline-flex items-center px-2 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer">
                    180°
                  </button>
                  <button type="button" onClick={() => changeRotation([0, 0, 0])} className="touch-target inline-flex items-center p-1 rounded bg-zinc-900 hover:bg-zinc-800 text-zinc-400 cursor-pointer" title="Reset rotation">
                    <RotateCcw className="w-3 h-3" />
                  </button>
                </div>
              </div>
              <div className="grid grid-cols-3 gap-2">
                {(['X', 'Y', 'Z'] as const).map((axis, i) => (
                  <label key={axis} className="touch-target-y flex items-center gap-1.5 bg-zinc-900 border border-zinc-800 rounded px-2 py-1">
                    <span className="font-mono text-zinc-400">{axis}°</span>
                    <input
                      type="number" step={15} value={rotDeg[i]}
                      onChange={(e) => { const next: [number, number, number] = [...rotDeg]; next[i] = Number(e.target.value) || 0; changeRotation(next); }}
                      className="w-full bg-transparent text-zinc-100 font-mono focus:outline-none"
                    />
                  </label>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="font-medium text-zinc-300">2. Size (SI Meters)</span>
                <span className="font-mono text-amber-300 whitespace-nowrap">{targetLengthM.toFixed(2)} m</span>
              </div>
              <input type="range" min={0.05} max={sliderMax} step={0.05} value={targetLengthM} onChange={(e) => changeSize(Number(e.target.value))} className="w-full accent-amber-400" />
              <div className="flex items-center gap-1 overflow-x-auto no-scrollbar pb-0.5">
                {presets.map((p) => (
                  <button key={p.label} type="button" onClick={() => changeSize(p.m)} className={`touch-target inline-flex items-center justify-center px-2 py-0.5 rounded border text-[11px] whitespace-nowrap shrink-0 cursor-pointer ${Math.abs(targetLengthM - p.m) < 0.03 ? 'bg-amber-400/20 border-amber-400 text-amber-200 font-medium' : 'bg-zinc-900 border-zinc-800 text-zinc-400 hover:text-zinc-200'}`}>{p.label}</button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1 font-medium text-zinc-300"><Cpu className="w-3.5 h-3.5 text-cyan-400" /> Mesh Poly Budget</span>
                <span className="font-mono text-[11px] text-cyan-300 whitespace-nowrap">
                  {willDecimate
                    ? `Decimate → ≤${maxTargetTris >= 1000 ? `${(maxTargetTris / 1000).toFixed(maxTargetTris % 1000 === 0 ? 0 : 1)}k` : maxTargetTris}`
                    : maxTargetTris > 0
                      ? `≤${maxTargetTris.toLocaleString()} tris`
                      : 'Keep Original'}
                </span>
              </div>
              <div className="grid grid-cols-5 gap-1">
                {POLY_BUDGET_PRESETS.map((b) => (
                  <button key={b.tris} type="button" onClick={() => setMaxTargetTris(b.tris)} className={`touch-target inline-flex items-center justify-center px-1.5 py-1 rounded border text-[11px] whitespace-nowrap cursor-pointer ${maxTargetTris === b.tris ? 'bg-cyan-500/20 border-cyan-400 text-cyan-200 font-semibold' : 'bg-zinc-900 border-zinc-800 text-zinc-400 hover:text-zinc-200'}`}>{b.label}</button>
                ))}
              </div>
              <div className="flex items-center gap-2 pt-0.5">
                <span className="text-[10px] font-mono text-zinc-500 whitespace-nowrap">500</span>
                <input
                  type="range"
                  min={500}
                  max={65000}
                  step={500}
                  value={maxTargetTris > 0 ? maxTargetTris : 10000}
                  onChange={(e) => setMaxTargetTris(Number(e.target.value))}
                  className="w-full accent-cyan-400"
                />
                <span className="text-[10px] font-mono text-zinc-500 whitespace-nowrap">65k</span>
              </div>
            </div>

            {needsReview && (
              <fieldset disabled={nativeBusy} className="space-y-2 border-t border-zinc-800 pt-2">
                <legend className="sr-only">Import checks</legend>
                <label className="flex items-center gap-2 text-zinc-200">
                  <input type="checkbox" className="accent-cyan-400" checked={orientationConfirmed} onChange={(e) => setOrientationConfirmed(e.target.checked)} />
                  Front is +Z and up is +Y
                </label>
                <label className="flex items-center gap-2 text-zinc-200">
                  <input type="checkbox" className="accent-cyan-400" checked={sizeConfirmed} onChange={(e) => setSizeConfirmed(e.target.checked)} />
                  The dimensions in meters are correct
                </label>
              </fieldset>
            )}
            {config.hasNativeKhr && onDriveNativeKhr && (
              <p className="text-zinc-400">Drive keeps the native rig and its tune. Use 90° increments to turn a rigged vehicle. Mesh detail and UV options apply only to Bake.</p>
            )}
            {nativeError && <p role="alert" className="text-amber-300">{nativeError}</p>}
            <div className="flex items-center justify-between flex-wrap gap-2 pt-2 border-t border-zinc-800">
              <label className="touch-target-y inline-flex items-center gap-1.5 text-zinc-300 whitespace-nowrap cursor-pointer">
                <input type="checkbox" checked={useOriginalUv} onChange={(e) => setUseOriginalUv(e.target.checked)} className="accent-cyan-400" />
                Preserve UV
              </label>
              <div className="flex items-center gap-2">
                <button type="button" onClick={onCancel} className="touch-target inline-flex items-center justify-center px-3 py-1 rounded-md bg-zinc-800 hover:bg-zinc-700 text-zinc-200 whitespace-nowrap cursor-pointer">Cancel</button>
                {config.hasNativeKhr && onDriveNativeKhr && (
                  <button
                    type="button"
                    disabled={!reviewed || !nativeRotation || nativeBusy}
                    onClick={() => onDriveNativeKhr(review)}
                    className="touch-target inline-flex items-center justify-center gap-1 px-3 py-1 rounded-md bg-emerald-400 hover:bg-emerald-300 text-zinc-950 font-semibold whitespace-nowrap cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                    title={`Mount native KHR_physics_rigid_bodies + ecctrl bundle directly (${config.nativeWheelCount ?? 0} wheels · ${config.nativeJointCount ?? 0} joints)`}
                  >
                    <Play className="w-3.5 h-3.5" /> {nativeBusy ? 'Preparing rig…' : 'Drive in TestPad'}
                  </button>
                )}
                <button
                  type="button"
                  disabled={!reviewed || nativeBusy}
                  onClick={() => onConfirm({ ...review, useOriginalUv, maxTargetTris })}
                  className="touch-target inline-flex items-center justify-center gap-1 px-3.5 py-1 rounded-md bg-amber-400 hover:bg-amber-300 text-zinc-950 font-semibold whitespace-nowrap cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <Check className="w-3.5 h-3.5" /> Confirm &amp; Bake
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
