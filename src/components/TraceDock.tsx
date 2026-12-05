import React from 'react';
import { ArrowRight, Check, ChevronDown, ChevronUp, Code2, Play, Shuffle, Trash2, Upload } from 'lucide-react';
import { RING_SEQUENCE, type TraceShellState } from '../engine/shellTracer';
import { UNIVERSAL_CAD_ACCEPT } from '../engine/paintSegmenter';

interface TraceDockProps {
  hasGuide: boolean;
  traceState: TraceShellState;
  stepIdx: number;
  wallThicknessCm: number;
  ghostOpacity: number;
  doorsOpen: boolean;
  dockCollapsed: boolean;
  onSelectStep: (idx: number) => void;
  onSealCurrentPanel: () => void;
  onCycleSharedEdge: () => void;
  onUndoDraftDot: () => void;
  onClearDraft: () => void;
  onResetAll: () => void;
  onSetWallThicknessCm: (cm: number) => void;
  onSetGhostOpacity: (op: number) => void;
  onToggleDoors: () => void;
  onToggleDock: () => void;
  onUploadGuideGlb: (file: File) => void;
  onUseProceduralAsGuide: () => void;
  onOpenStarterGate?: () => void;
  onTestDrive?: () => void;
}

const SHORT_RING_LABELS = [
  '01 Door FL', '02 Roof', '03 Glass', '04 Hood',
  '05 Fender', '06 Bumper', '07 Rocker', '08 Quarter', '09 Tailgate',
];

export const TraceDock: React.FC<TraceDockProps> = ({
  hasGuide, traceState, stepIdx, wallThicknessCm, ghostOpacity, doorsOpen, dockCollapsed,
  onSelectStep, onSealCurrentPanel, onCycleSharedEdge, onUndoDraftDot, onClearDraft,
  onResetAll, onSetWallThicknessCm, onSetGhostOpacity, onToggleDoors, onToggleDock,
  onUploadGuideGlb, onUseProceduralAsGuide, onOpenStarterGate, onTestDrive,
}) => {
  const seq = RING_SEQUENCE;
  const curIdx = stepIdx % seq.length;
  const curStep = seq[curIdx];
  const minDots = curStep.bridgeCenter ? 2 : 3;
  const canSeal = traceState.draftVertexIds.length >= minDots;
  const activeEdge = traceState.openEdges[traceState.activeOpenEdgeIdx % Math.max(1, traceState.openEdges.length)];
  const sharedLocked = Boolean(
    activeEdge && traceState.draftVertexIds.length >= 2 &&
    traceState.draftVertexIds[0] === activeEdge.v0 && traceState.draftVertexIds[1] === activeEdge.v1
  );

  return (
    <div className="shrink-0 bg-[var(--surface-dock)] border-t border-[var(--border-hairline)] z-20 text-[11px] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]">
      <div className="min-h-9 py-1 px-2.5 flex items-center justify-between gap-2 border-b border-[var(--border-hairline)]">
        <div className="flex items-center gap-1 overflow-x-auto no-scrollbar min-w-0 flex-1">
          {seq.map((s, idx) => {
            const done = traceState.panels.some((p) => p.name === s.name);
            const active = idx === curIdx;
            return (
              <button
                key={s.name} type="button" onClick={() => onSelectStep(idx)} title={s.label}
                className={`touch-target inline-flex items-center justify-center gap-1.5 px-2 py-0.5 rounded-xs border font-mono text-[10px] whitespace-nowrap shrink-0 cursor-pointer ${
                  active ? 'bg-[var(--accent-signal)] text-zinc-950 border-amber-300 font-semibold'
                    : done ? 'bg-emerald-500/12 text-[var(--accent-valid)] border-emerald-500/40'
                      : 'bg-[var(--surface-canvas)] text-[var(--ink-muted)] border-[var(--border-hairline)] hover:text-[var(--ink-primary)]'
                }`}
              >
                <span className="w-2 h-2 rounded-xs shrink-0" style={{ backgroundColor: s.colorHex }} />
                {SHORT_RING_LABELS[idx] ?? s.name}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-1.5 shrink-0 pl-1.5 border-l border-[var(--border-hairline)]">
          <button
            type="button" onClick={onUseProceduralAsGuide}
            className={`touch-target inline-flex items-center justify-center px-2 py-0.5 rounded-xs border whitespace-nowrap shrink-0 cursor-pointer ${
              hasGuide
                ? 'bg-[var(--surface-control)] border-[var(--border-hairline)] text-[var(--ink-primary)]'
                : 'bg-[var(--accent-gizmo)] border-cyan-300 text-zinc-950 font-semibold'
            }`}
            title="Sync ghost guide to current Build craft/vehicle"
          >
            {hasGuide ? 'Sync Ghost' : 'Ghost Car'}
          </button>
          {onOpenStarterGate && (
            <button
              type="button" onClick={() => onOpenStarterGate()}
              className="touch-target inline-flex items-center justify-center gap-1 px-2 py-0.5 rounded-xs bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-400/45 text-cyan-200 whitespace-nowrap shrink-0 cursor-pointer"
              title="Open Procedural Starters as Ghost Guide"
            >
              <Code2 className="w-3 h-3" /> Starters
            </button>
          )}
          <label className="touch-target inline-flex items-center justify-center gap-1 px-2 py-0.5 rounded-xs bg-[var(--surface-control)] border border-[var(--border-hairline)] text-[var(--ink-primary)] whitespace-nowrap shrink-0 cursor-pointer" title="Load .glb or .gltf guide">
            <Upload className="w-3 h-3" /> .glb / .gltf
            <input type="file" accept={UNIVERSAL_CAD_ACCEPT} className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) onUploadGuideGlb(f); e.target.value = ''; }} />
          </label>
          {onTestDrive && traceState.panels.length > 0 && (
            <button
              type="button"
              onClick={onTestDrive}
              className="touch-target inline-flex items-center gap-1 px-2.5 py-0.5 rounded-xs bg-[var(--accent-valid)] hover:opacity-90 text-zinc-950 font-semibold whitespace-nowrap shrink-0 cursor-pointer"
              title="Compile traced paper-shell with Kolmogorov wheels and drive on Test Pad"
            >
              <Play className="w-3 h-3" /> Test Drive
            </button>
          )}
          <button type="button" onClick={onToggleDock} className="touch-target inline-flex items-center justify-center p-0.5 text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer" title="Collapse/expand dock [H]">
            {dockCollapsed ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>

      {!dockCollapsed && (
        <div className="min-h-10 py-1 px-2.5 flex items-center justify-between gap-2.5 overflow-x-auto no-scrollbar">
          <div className="flex items-center gap-1.5 shrink-0">
            <span className="font-mono text-[var(--ink-muted)] tabular-nums whitespace-nowrap">
              Dots <strong className="text-amber-300">{traceState.draftVertexIds.length}/{minDots}+</strong>
            </span>
            {sharedLocked && (
              <span className="px-1.5 py-0.5 rounded-xs bg-cyan-500/15 border border-cyan-400/45 text-cyan-300 font-mono text-[10px] tabular-nums whitespace-nowrap shrink-0" title={`Locked onto shared boundary edge from ${activeEdge?.fromPanel}`}>
                Edge #{(traceState.activeOpenEdgeIdx % traceState.openEdges.length) + 1}
              </span>
            )}
            <button type="button" disabled={!canSeal} onClick={onSealCurrentPanel} className="touch-target inline-flex items-center justify-center gap-1 px-2.5 py-0.5 rounded-xs bg-[var(--accent-valid)] hover:opacity-90 disabled:opacity-30 text-zinc-950 font-semibold whitespace-nowrap shrink-0 cursor-pointer">
              <Check className="w-3 h-3" /> Seal [Enter] <ArrowRight className="w-3 h-3" />
            </button>
            <button type="button" disabled={traceState.openEdges.length === 0} onClick={onCycleSharedEdge} className="touch-target inline-flex items-center justify-center gap-1 px-2 py-0.5 rounded-xs bg-[var(--surface-control)] border border-[var(--border-hairline)] disabled:opacity-30 text-cyan-200 font-mono tabular-nums whitespace-nowrap shrink-0 cursor-pointer" title="Cycle open C0 boundary edge [Tab]">
              <Shuffle className="w-3 h-3" /> Edge [Tab] ({traceState.openEdges.length})
            </button>
            <button type="button" disabled={traceState.draftVertexIds.length === 0} onClick={onUndoDraftDot} className="touch-target inline-flex items-center justify-center px-2 py-0.5 rounded-xs bg-[var(--surface-control)] border border-[var(--border-hairline)] disabled:opacity-30 text-[var(--ink-primary)] whitespace-nowrap shrink-0 cursor-pointer">
              Pop [Bksp]
            </button>
            {sharedLocked && (
              <button type="button" onClick={onClearDraft} className="touch-target inline-flex items-center justify-center px-1.5 py-0.5 rounded-xs bg-[var(--surface-canvas)] border border-[var(--border-hairline)] text-[var(--ink-muted)] whitespace-nowrap shrink-0 cursor-pointer" title="Detach from shared edge">
                Unpin
              </button>
            )}
            <button type="button" onClick={onToggleDoors} className={`touch-target inline-flex items-center justify-center px-2 py-0.5 rounded-xs border whitespace-nowrap shrink-0 cursor-pointer ${doorsOpen ? 'bg-[var(--accent-signal)] text-zinc-950 border-amber-300 font-semibold' : 'bg-[var(--surface-control)] border-[var(--border-hairline)] text-[var(--ink-primary)]'}`}>
              Doors [D]
            </button>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <label className="touch-target-y flex items-center gap-1.5 shrink-0">
              <span className="text-[var(--ink-muted)] whitespace-nowrap">Wall</span>
              <input type="range" min={1} max={20} step={1} value={wallThicknessCm} onChange={(e) => onSetWallThicknessCm(Number(e.target.value))} className="w-20 accent-amber-400" />
              <span className="font-mono text-amber-300 min-w-[2.6rem] tabular-nums whitespace-nowrap">{wallThicknessCm} cm</span>
            </label>
            <label className="touch-target-y flex items-center gap-1.5 shrink-0">
              <span className="text-[var(--ink-muted)] whitespace-nowrap">Ghost</span>
              <input type="range" min={0} max={0.85} step={0.05} value={ghostOpacity} onChange={(e) => onSetGhostOpacity(Number(e.target.value))} className="w-16 accent-cyan-400" />
              <span className="font-mono text-[var(--ink-primary)] min-w-[2.2rem] tabular-nums whitespace-nowrap">{Math.round(ghostOpacity * 100)}%</span>
            </label>
            {traceState.panels.length > 0 && (
              <button type="button" onClick={onResetAll} className="touch-target inline-flex items-center justify-center gap-1 px-2 py-0.5 rounded-xs bg-[var(--surface-canvas)] hover:bg-rose-950/60 border border-[var(--border-hairline)] text-rose-400 font-mono tabular-nums whitespace-nowrap shrink-0 cursor-pointer" title="Clear all traced panels">
                <Trash2 className="w-3 h-3" /> ({traceState.panels.length})
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
