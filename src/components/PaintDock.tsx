import React, { useState } from 'react';
import {
  Box, Car, ChevronDown, ChevronUp, CircleDot, Code2, Combine, Crosshair, DoorOpen, Eye, EyeOff,
  Layers, Lock, MousePointerClick, PaintBucket, Paintbrush, Pipette, Play,
  Plus, Redo2, RotateCw, Scissors, Sliders, Triangle, Undo2, Unlock, Upload,
} from 'lucide-react';
import type { PaintPartEntry, VehicleSemanticRole } from '../engine/vehicleSpecs';
import type { PaintToolMode } from './GarageScene';
import { PAINT_ROLE_OPTIONS } from '../engine/vehicleSpecs';
import { QUICK_CUT_TARGETS, UNIVERSAL_CAD_ACCEPT, type PaintDisplayMode, type QuickCutTargetSpec } from '../engine/paintSegmenter';
import { isDefaultKolmogorovTune, type KolmogorovDriveTune } from '../engine/kolmogorovTune';

interface PaintDockProps {
  parts: PaintPartEntry[];
  activePartId: number;
  paintTool: PaintToolMode;
  paintWireframe?: boolean;
  brushThrough: boolean;
  doorsOpen?: boolean;
  displayMode: PaintDisplayMode;
  brushRadiusM: number;
  canUndo: boolean;
  canRedo: boolean;
  boundsSizeM: [number, number, number] | null;
  totalTris: number;
  dockCollapsed: boolean;
  onSelectPartId: (id: number) => void;
  onQuickSelectTarget: (spec: QuickCutTargetSpec) => void;
  onToggleVisibility: (id: number, isolate?: boolean) => void;
  onToggleLock: (id: number) => void;
  onChangePartRole: (id: number, role: VehicleSemanticRole) => void;
  onAddNewPart: () => void;
  onMergeParts: (ids: number[]) => void;
  onSetTool: (tool: PaintToolMode) => void;
  onToggleWireframe?: () => void;
  onToggleBrushThrough: () => void;
  onToggleDoors?: () => void;
  onToggleDisplayMode: () => void;
  onSetBrushRadius: (r: number) => void;
  onAutoCut: () => void;
  onRotateY: (deg: number) => void;
  onOpenTuneLut?: () => void;
  tune?: KolmogorovDriveTune;
  onTestDrive: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onToggleDock: () => void;
  onUploadFile: (file: File) => void;
  onLoadProceduralIntoPainter: () => void;
  onLoadUncutIntoPainter?: () => void;
  onOpenStarterGate?: () => void;
}

export const PaintDock: React.FC<PaintDockProps> = ({
  parts, activePartId, paintTool, paintWireframe = false, brushThrough, doorsOpen = false, displayMode, brushRadiusM,
  canUndo, canRedo, boundsSizeM, totalTris, dockCollapsed,
  onSelectPartId, onQuickSelectTarget, onToggleVisibility, onToggleLock, onChangePartRole, onAddNewPart, onMergeParts,
  onSetTool, onToggleWireframe, onToggleBrushThrough, onToggleDoors, onToggleDisplayMode, onSetBrushRadius, onAutoCut,
  onRotateY, onOpenTuneLut, tune, onTestDrive, onUndo, onRedo, onToggleDock, onUploadFile, onLoadProceduralIntoPainter, onLoadUncutIntoPainter, onOpenStarterGate,
}) => {
  const [checkedIds, setCheckedIds] = useState<number[]>([]);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const validCheckedIds = checkedIds.filter((id) => parts.some((p) => p.id === id));
  const activePart = parts.find((p) => p.id === activePartId) ?? parts[0] ?? null;

  const toggleChecked = (id: number) =>
    setCheckedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  const tools: { id: PaintToolMode; label: string; title: string; icon: React.ReactNode }[] = [
    { id: 'knife', label: 'Knife', title: 'Polygon Knife Slicer: click 3+ corners around a door/hood/wheel → Enter to slice exact straight seams', icon: <Scissors className="w-3 h-3" /> },
    { id: 'face', label: 'Tri', title: 'Click or drag exact triangles · Alt+Click erases back to Chassis', icon: <MousePointerClick className="w-3 h-3" /> },
    { id: 'island', label: 'Island', title: '1-click select connected 3D mesh island (wheels/doors/mirrors)', icon: <Box className="w-3 h-3" /> },
    { id: 'brush', label: 'Brush', title: 'Sphere triangle brush · Alt+Drag erases back to Chassis', icon: <Paintbrush className="w-3 h-3" /> },
    { id: 'fill', label: 'Fill', title: 'Flood-fill connected same-part faces', icon: <PaintBucket className="w-3 h-3" /> },
    { id: 'wheel', label: 'Wheel', title: 'Click a fused tire to cylinder-cut a wheel', icon: <CircleDot className="w-3 h-3" /> },
    { id: 'hole', label: 'Hole', title: 'Click 3+ mesh vertices to fill a hole', icon: <Triangle className="w-3 h-3" /> },
    { id: 'eyedropper', label: 'Pick', title: 'Pick part & open Hide/Isolate/Lock menu (or right-click)', icon: <Pipette className="w-3 h-3" /> },
  ];

  return (
    <div className="shrink-0 bg-[var(--surface-dock)] border-t border-[var(--border-hairline)] z-20 text-[11px] relative pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]">
      {drawerOpen && parts.length > 0 && (
        <div className="absolute right-2.5 bottom-full mb-1.5 w-80 max-h-[min(16rem,48dvh)] rounded-sm border border-[var(--border-hairline)] bg-[var(--surface-dock)] flex flex-col overflow-hidden z-30">
          <div className="px-2.5 py-1.5 border-b border-[var(--border-hairline)] flex items-center justify-between text-[11px]">
            <span className="font-mono font-semibold text-[var(--ink-primary)] tabular-nums">
              PARTS ({parts.length}) · {totalTris.toLocaleString()}T
            </span>
            <button type="button" onClick={() => setDrawerOpen(false)} className="touch-target inline-flex items-center justify-center text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer">
              Done
            </button>
          </div>
          <div className="flex-1 overflow-y-auto divide-y divide-[var(--border-hairline)]">
            {parts.map((part) => (
              <div
                key={part.id} onClick={() => onSelectPartId(part.id)}
                className={`px-2.5 py-1.5 flex items-center gap-1.5 cursor-pointer ${part.id === activePartId ? 'bg-cyan-500/15' : 'hover:bg-[var(--surface-control)]'}`}
              >
                <input
                  type="checkbox" checked={checkedIds.includes(part.id)}
                  onClick={(e) => e.stopPropagation()} onChange={() => toggleChecked(part.id)}
                  className="accent-cyan-400 shrink-0"
                />
                <span className="w-2.5 h-2.5 rounded-xs shrink-0 border border-white/20" style={{ backgroundColor: part.colorHex }} />
                <span className="truncate font-mono text-[11px] text-[var(--ink-primary)] flex-1">{part.name}</span>
                <span className="font-mono text-[10px] text-[var(--ink-muted)] tabular-nums shrink-0">{part.triCount}t</span>
                <button
                  type="button"
                  onClick={(e) => { e.stopPropagation(); onToggleLock(part.id); }}
                  className="touch-target inline-flex items-center justify-center p-0.5 text-[var(--ink-muted)] hover:text-amber-300 cursor-pointer shrink-0"
                  title={part.locked ? 'Unlock part' : 'Lock part against painting'}
                >
                  {part.locked ? <Lock className="w-3 h-3 text-amber-400" /> : <Unlock className="w-3 h-3 text-[var(--ink-muted)]" />}
                </button>
                <button
                  type="button"
                  onClick={(e) => { e.stopPropagation(); onToggleVisibility(part.id, e.altKey || e.metaKey); }}
                  className="touch-target inline-flex items-center justify-center p-0.5 text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer shrink-0"
                  title="Click to hide/show · Alt/Cmd+Click to isolate"
                >
                  {part.visible ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5 text-zinc-600" />}
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {parts.length === 0 ? (
        <div className="min-h-11 py-1 px-2.5 flex items-center justify-between gap-2 overflow-x-auto no-scrollbar">
          <div className="flex items-center gap-1.5 shrink-0">
            {onLoadUncutIntoPainter && (
              <button
                type="button" onClick={onLoadUncutIntoPainter}
                className="touch-target inline-flex items-center justify-center gap-1.5 px-2.5 py-1 rounded-xs bg-[var(--accent-signal)] text-zinc-950 font-semibold whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Scissors className="w-3.5 h-3.5" /> Slice Uncut Shell
              </button>
            )}
            <button
              type="button" onClick={onLoadProceduralIntoPainter}
              className="touch-target inline-flex items-center justify-center gap-1.5 px-2.5 py-1 rounded-xs bg-[var(--surface-control)] border border-[var(--border-hairline)] text-[var(--ink-primary)] font-medium whitespace-nowrap shrink-0 cursor-pointer hover:border-zinc-500"
            >
              <Car className="w-3.5 h-3.5" /> Load Build Car
            </button>
            {onOpenStarterGate && (
              <button
                type="button" onClick={() => onOpenStarterGate()}
                className="touch-target inline-flex items-center justify-center gap-1.5 px-2.5 py-1 rounded-xs bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-400/45 text-cyan-200 font-medium whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Code2 className="w-3.5 h-3.5" /> Starters
              </button>
            )}
          </div>
          <label className="touch-target inline-flex items-center justify-center gap-1.5 px-2.5 py-1 rounded-xs bg-[var(--surface-control)] hover:border-zinc-500 border border-[var(--border-hairline)] text-[var(--ink-primary)] font-medium whitespace-nowrap shrink-0 cursor-pointer">
            <Upload className="w-3.5 h-3.5" /> Load .glb / .gltf
            <input type="file" accept={UNIVERSAL_CAD_ACCEPT} className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) onUploadFile(f); e.target.value = ''; }} />
          </label>
        </div>
      ) : (
        <>
          <div className="min-h-9 py-1 px-2.5 flex items-center justify-between gap-2 border-b border-[var(--border-hairline)] overflow-x-auto no-scrollbar text-[11px]">
            <div className="flex items-center gap-1 shrink-0">
              <button type="button" onClick={onUndo} disabled={!canUndo} className="touch-target inline-flex items-center justify-center p-1 rounded-xs hover:bg-[var(--surface-control)] disabled:opacity-30 text-[var(--ink-primary)] shrink-0 cursor-pointer" title="Undo [Ctrl+Z]">
                <Undo2 className="w-3.5 h-3.5" />
              </button>
              <button type="button" onClick={onRedo} disabled={!canRedo} className="touch-target inline-flex items-center justify-center p-1 rounded-xs hover:bg-[var(--surface-control)] disabled:opacity-30 text-[var(--ink-primary)] shrink-0 cursor-pointer" title="Redo [Ctrl+Shift+Z]">
                <Redo2 className="w-3.5 h-3.5" />
              </button>
              <div className="w-px h-4 bg-[var(--border-hairline)] mx-0.5 shrink-0" />
              {tools.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => onSetTool(t.id)}
                  className={`touch-target inline-flex items-center justify-center gap-1 px-2 py-0.5 rounded-xs border whitespace-nowrap shrink-0 cursor-pointer ${
                    paintTool === t.id
                      ? t.id === 'knife'
                        ? 'bg-[var(--accent-signal)] text-zinc-950 border-amber-300 font-semibold'
                        : 'bg-[var(--accent-gizmo)] text-zinc-950 border-cyan-300 font-semibold'
                      : 'bg-[var(--surface-canvas)] border-[var(--border-hairline)] text-[var(--ink-primary)] hover:bg-[var(--surface-control)]'
                  }`}
                  title={t.title}
                >
                  {t.icon} {t.label}
                </button>
              ))}
              {(paintTool === 'brush' || paintTool === 'wheel') && (
                <label className="touch-target-y flex items-center gap-1.5 pl-1 shrink-0">
                  <input type="range" min={0.04} max={0.65} step={0.02} value={brushRadiusM} onChange={(e) => onSetBrushRadius(Number(e.target.value))} className="w-16 accent-cyan-400" />
                  <span className="font-mono text-[10px] text-cyan-300 min-w-[2.2rem] tabular-nums whitespace-nowrap">{Math.round(brushRadiusM * 100)}cm</span>
                </label>
              )}
              {(paintTool === 'knife' || paintTool === 'brush') && (
                <button
                  type="button"
                  onClick={onToggleBrushThrough}
                  className={`touch-target px-1.5 py-0.5 rounded-xs border whitespace-nowrap shrink-0 cursor-pointer ${brushThrough ? 'bg-amber-400/20 border-amber-400/60 text-amber-200 font-semibold' : 'bg-[var(--surface-canvas)] border-[var(--border-hairline)] text-[var(--ink-muted)]'}`}
                  title={paintTool === 'knife' ? 'Cut through both sides of the car vs front-visible surface only' : 'Paint across sharp creases'}
                >
                  {paintTool === 'knife' ? (brushThrough ? 'Through: ON' : 'Front Only') : 'Through'}
                </button>
              )}
            </div>

            <div className="flex items-center gap-1 shrink-0">
              <button type="button" onClick={onAutoCut} className="touch-target inline-flex items-center gap-1 px-2 py-0.5 rounded-xs bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-400/45 text-cyan-200 font-medium whitespace-nowrap shrink-0 cursor-pointer" title="Auto-cut 4 corner wheels + chassis">
                <Crosshair className="w-3 h-3" /> Auto-Wheels
              </button>
              <button type="button" onClick={() => onRotateY(90)} className="touch-target inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-xs bg-[var(--surface-canvas)] hover:bg-[var(--surface-control)] border border-[var(--border-hairline)] text-[var(--ink-primary)] font-mono whitespace-nowrap shrink-0 cursor-pointer" title="Rotate +90° Y">
                <RotateCw className="w-3 h-3" /> 90°
              </button>
              <button type="button" onClick={() => onRotateY(180)} className="touch-target px-1.5 py-0.5 rounded-xs bg-[var(--surface-canvas)] hover:bg-[var(--surface-control)] border border-[var(--border-hairline)] text-[var(--ink-primary)] font-mono whitespace-nowrap shrink-0 cursor-pointer" title="Flip 180° Y">
                180°
              </button>
              <button type="button" onClick={onToggleDisplayMode} className={`touch-target px-2 py-0.5 rounded-xs border whitespace-nowrap shrink-0 cursor-pointer ${displayMode === 'original' ? 'bg-amber-400/20 border-amber-400/60 text-amber-200' : 'bg-[var(--surface-canvas)] border-[var(--border-hairline)] text-[var(--ink-primary)]'}`} title="Toggle Original textures vs Segment colors">
                {displayMode === 'original' ? 'Original' : 'Segments'}
              </button>
              {onToggleWireframe && (
                <button type="button" onClick={onToggleWireframe} className={`touch-target px-2 py-0.5 rounded-xs border whitespace-nowrap shrink-0 cursor-pointer ${paintWireframe ? 'bg-cyan-500/20 border-cyan-400/60 text-cyan-200 font-semibold' : 'bg-[var(--surface-canvas)] border-[var(--border-hairline)] text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'}`} title="Toggle triangle wireframe overlay [W]">
                  Wire
                </button>
              )}
              {onToggleDoors && (
                <button
                  type="button"
                  onClick={onToggleDoors}
                  className={`touch-target inline-flex items-center gap-1 px-2 py-0.5 rounded-xs border whitespace-nowrap shrink-0 cursor-pointer ${doorsOpen ? 'bg-[var(--accent-signal)] text-zinc-950 border-amber-300 font-semibold' : 'bg-[var(--surface-canvas)] border-[var(--border-hairline)] text-[var(--ink-primary)] hover:bg-[var(--surface-control)]'}`}
                  title="Preview cut door / hood / trunk hinges right in place [O]"
                >
                  <DoorOpen className="w-3 h-3" /> Hinges [O]
                </button>
              )}
              {onOpenTuneLut && (
                <button
                  type="button"
                  onClick={onOpenTuneLut}
                  className={`touch-target inline-flex items-center gap-1 px-2 py-0.5 rounded-xs border whitespace-nowrap shrink-0 cursor-pointer ${
                    tune && !isDefaultKolmogorovTune(tune)
                      ? 'bg-amber-400/20 border-amber-400/60 text-amber-200 font-semibold'
                      : 'bg-[var(--surface-canvas)] border-[var(--border-hairline)] text-[var(--ink-primary)] hover:bg-[var(--surface-control)]'
                  }`}
                  title="Tune Kolmogorov CurveLUT torque, steering, tire grip, and drivetrain split"
                >
                  <Sliders className="w-3 h-3" /> Tune LUT
                  {tune && !isDefaultKolmogorovTune(tune) ? ` 0x${(tune.tuneByte & 0xff).toString(16).toUpperCase().padStart(2, '0')}` : ''}
                </button>
              )}
              <button type="button" onClick={onTestDrive} className="touch-target inline-flex items-center gap-1 px-2.5 py-0.5 rounded-xs bg-[var(--accent-valid)] hover:opacity-90 text-zinc-950 font-semibold whitespace-nowrap shrink-0 cursor-pointer" title="Compile and drive this car on the Rapier + ecctrl Test Pad">
                <Play className="w-3 h-3" /> Test Drive
              </button>
              <button type="button" onClick={onToggleDock} className="touch-target inline-flex items-center justify-center p-0.5 text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer shrink-0" title="Collapse/expand dock [H]">
                {dockCollapsed ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              </button>
            </div>
          </div>

          {!dockCollapsed && (
            <>
              <div className="py-1 px-2.5 flex items-center gap-1 border-b border-[var(--border-hairline)] overflow-x-auto no-scrollbar">
                <span className="text-[10px] font-mono uppercase tracking-wider text-[var(--ink-muted)] pr-1 shrink-0">Target:</span>
                {QUICK_CUT_TARGETS.map((spec) => {
                  const matched = parts.find((p) => p.name === spec.name || (spec.role !== 'wheel' && spec.role !== 'bumper' && p.role === spec.role));
                  const isActive = Boolean(activePart && matched && activePart.id === matched.id);
                  const hasTris = (matched?.triCount ?? 0) > 0;
                  return (
                    <button
                      key={spec.key}
                      type="button"
                      onClick={() => onQuickSelectTarget(spec)}
                      className={`touch-target inline-flex items-center gap-1 px-2 py-0.5 rounded-xs border whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                        isActive
                          ? 'bg-[var(--ink-primary)] text-zinc-950 border-[var(--ink-primary)] font-semibold'
                          : hasTris
                            ? 'bg-[var(--surface-control)] border-[var(--border-hairline)] text-[var(--ink-primary)] hover:border-zinc-500'
                            : 'bg-[var(--surface-canvas)] border-[var(--border-hairline)] text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
                      }`}
                      title={`Select or create ${spec.name} (${spec.role})`}
                    >
                      <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: matched?.colorHex ?? spec.colorHex }} />
                      <span>{spec.label}</span>
                      {hasTris && spec.role !== 'chassis' && (
                        <span className={`font-mono text-[9px] ${isActive ? 'text-zinc-700' : 'text-[var(--accent-valid)]'}`}>✓</span>
                      )}
                    </button>
                  );
                })}
                <button type="button" onClick={onAddNewPart} className="touch-target inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-xs bg-[var(--surface-canvas)] hover:bg-[var(--surface-control)] border border-[var(--border-hairline)] text-[var(--ink-primary)] whitespace-nowrap shrink-0 cursor-pointer" title="Add custom part">
                  <Plus className="w-3 h-3" /> Custom
                </button>
              </div>

              <div className="min-h-9 py-1 px-2.5 flex items-center justify-between gap-2 overflow-x-auto no-scrollbar">
                <div className="flex items-center gap-1.5 shrink-0 min-w-0">
                  {activePart && (
                    <>
                      <span className="w-3 h-3 rounded-xs shrink-0 border border-white/25" style={{ backgroundColor: activePart.colorHex }} />
                      <select value={activePart.id} onChange={(e) => onSelectPartId(Number(e.target.value))} className="touch-target-y bg-[var(--surface-canvas)] border border-[var(--border-hairline)] rounded-xs px-1.5 py-0.5 font-mono text-[var(--ink-primary)] max-w-[145px] shrink-0 cursor-pointer" title="Active paint target part">
                        {parts.map((p) => (<option key={p.id} value={p.id}>{p.name} ({p.triCount}t)</option>))}
                      </select>
                      <select value={activePart.role} onChange={(e) => onChangePartRole(activePart.id, e.target.value as VehicleSemanticRole)} className="touch-target-y bg-[var(--surface-canvas)] border border-[var(--border-hairline)] rounded-xs px-1.5 py-0.5 text-amber-200 max-w-[165px] shrink-0 cursor-pointer" title="Assign KHR semantic role">
                        {PAINT_ROLE_OPTIONS.map((opt) => (<option key={opt.role} value={opt.role}>{opt.label}</option>))}
                      </select>
                      <button type="button" onClick={() => onToggleLock(activePart.id)} className="touch-target inline-flex items-center justify-center p-1 rounded-xs bg-[var(--surface-canvas)] border border-[var(--border-hairline)] text-[var(--ink-muted)] hover:text-amber-300 shrink-0 cursor-pointer" title={activePart.locked ? 'Unlock active part' : 'Lock active part'}>
                        {activePart.locked ? <Lock className="w-3.5 h-3.5 text-amber-400" /> : <Unlock className="w-3.5 h-3.5 text-[var(--ink-muted)]" />}
                      </button>
                      <button type="button" onClick={(e) => onToggleVisibility(activePart.id, e.altKey || e.metaKey)} className="touch-target inline-flex items-center justify-center p-1 rounded-xs bg-[var(--surface-canvas)] border border-[var(--border-hairline)] text-[var(--ink-muted)] hover:text-[var(--ink-primary)] shrink-0 cursor-pointer" title="Click to hide/show · Alt/Cmd+Click to isolate">
                        {activePart.visible ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5 text-[var(--ink-muted)]" />}
                      </button>
                      {validCheckedIds.length >= 2 && (
                        <button type="button" onClick={() => { onMergeParts(validCheckedIds); setCheckedIds([]); }} className="touch-target inline-flex items-center gap-1 px-2 py-0.5 rounded-xs bg-[var(--surface-control)] border border-[var(--border-hairline)] text-[var(--ink-primary)] whitespace-nowrap shrink-0 cursor-pointer">
                          <Combine className="w-3 h-3" /> Merge ({validCheckedIds.length})
                        </button>
                      )}
                    </>
                  )}
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button type="button" onClick={() => setDrawerOpen((v) => !v)} className={`touch-target inline-flex items-center justify-center gap-1 px-2 py-0.5 rounded-xs border font-mono whitespace-nowrap shrink-0 cursor-pointer ${drawerOpen ? 'bg-cyan-500/20 border-cyan-400/60 text-cyan-200' : 'bg-[var(--surface-canvas)] border-[var(--border-hairline)] text-[var(--ink-primary)]'}`}>
                    <Layers className="w-3 h-3" /> List ({parts.length})
                  </button>
                  {onLoadUncutIntoPainter && (
                    <button type="button" onClick={onLoadUncutIntoPainter} className="touch-target inline-flex items-center justify-center gap-1 px-2 py-0.5 rounded-xs bg-amber-400/18 hover:bg-amber-400/28 border border-amber-400/50 text-amber-200 whitespace-nowrap shrink-0 cursor-pointer" title="Fuse current Build car into 1 uncut mesh to slice from scratch">
                      <Scissors className="w-3 h-3" /> Uncut Shell
                    </button>
                  )}
                  <button type="button" onClick={onLoadProceduralIntoPainter} className="touch-target inline-flex items-center justify-center gap-1 px-2 py-0.5 rounded-xs bg-[var(--surface-control)] border border-[var(--border-hairline)] text-[var(--ink-primary)] whitespace-nowrap shrink-0 cursor-pointer">
                    <Car className="w-3 h-3" /> Build Car
                  </button>
                  <label className="touch-target inline-flex items-center justify-center gap-1 px-2 py-0.5 rounded-xs bg-[var(--surface-control)] border border-[var(--border-hairline)] text-[var(--ink-primary)] whitespace-nowrap shrink-0 cursor-pointer" title={boundsSizeM ? `${boundsSizeM[0]}×${boundsSizeM[1]}×${boundsSizeM[2]}m` : 'Load .glb or .gltf'}>
                    <Upload className="w-3 h-3" /> .glb / .gltf
                    <input type="file" accept={UNIVERSAL_CAD_ACCEPT} className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) onUploadFile(f); e.target.value = ''; }} />
                  </label>
                </div>
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
};
