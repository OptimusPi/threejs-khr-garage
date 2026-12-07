import React from 'react';
import type { TestPadGravityId, TestVehicleSource } from '../engine/testPadInput';
import type { TestWorldId } from '../worlds/speedway/worldMath';
import { ChevronDown, ChevronUp, Crosshair, DoorOpen, Gamepad2, Gauge, RotateCcw, Square } from 'lucide-react';

export type { TestVehicleSource };

export interface TestPadDockProps {
  doorsOpen: boolean;
  windowsOpen: boolean;
  dockCollapsed: boolean;
  touchControlsOn?: boolean;
  hasNativeKhrCar?: boolean;
  hasImportedCar?: boolean;
  hasTracedCar?: boolean;
  testSource?: TestVehicleSource;
  onSetTestSource?: (src: TestVehicleSource) => void;
  gravityId?: TestPadGravityId;
  worldId?: TestWorldId;
  onSetWorld?: (world: TestWorldId) => void;
  onSetGravity?: (g: TestPadGravityId) => void;
  slowMo?: boolean; onToggleSlowMo?: () => void;
  paused?: boolean; onTogglePause?: () => void;
  ecctrlDebug?: boolean; onToggleEcctrlDebug?: () => void;
  telemetryRef: React.Ref<HTMLSpanElement>;
  onToggleDoors: () => void;
  onToggleWindows: () => void;
  onFireSlug: () => void;
  onResetPad: () => void;
  onToggleDock: () => void;
  onToggleTouchControls?: () => void;
}

export const TestPadDock: React.FC<TestPadDockProps> = ({
  doorsOpen,
  windowsOpen,
  dockCollapsed,
  touchControlsOn = false,
  hasNativeKhrCar = false,
  hasImportedCar = false,
  hasTracedCar = false,
  testSource = 'procedural',
  onSetTestSource,
  gravityId = 'earth', worldId = 'speedway', onSetWorld, onSetGravity, slowMo = false, onToggleSlowMo, paused = false, onTogglePause, ecctrlDebug = false, onToggleEcctrlDebug,
  telemetryRef,
  onToggleDoors,
  onToggleWindows,
  onFireSlug,
  onResetPad,
  onToggleDock,
  onToggleTouchControls,
}) => (
  <div className="shrink-0 bg-[var(--surface-dock)] border-t border-[var(--border-hairline)] z-20 text-[11px] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]">
    <div className="min-h-9 py-1 px-2.5 flex items-center justify-between gap-2 border-b border-[var(--border-hairline)]">
      <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar min-w-0 flex-1">
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-xs bg-emerald-500/12 border border-emerald-500/35 text-[var(--accent-valid)] font-mono text-[10px] whitespace-nowrap shrink-0">
          <Gauge className="w-3 h-3" /> RAPIER + ECCTRL
        </span>

        {onSetWorld && (
          <div className="inline-flex items-center gap-0.5 p-0.5 rounded-xs bg-[var(--surface-canvas)] border border-[var(--border-hairline)] shrink-0" aria-label="Driving world">
            {([
              { id: 'c12-city', label: 'C12 City ∞' },
              { id: 'pad', label: 'Test Pad' },
              { id: 'speedway', label: 'Mile High' },
              { id: 'infield', label: 'Infield' },
            ] as const).map((w) => (
              <button key={w.id} type="button" onClick={() => onSetWorld(w.id)} className={`touch-target inline-flex items-center justify-center px-2 py-0.5 rounded-xs cursor-pointer ${worldId === w.id ? 'bg-[var(--accent-valid)] text-zinc-950 font-semibold' : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'}`}>
                {w.label}
              </button>
            ))}
          </div>
        )}

        {(hasNativeKhrCar || hasImportedCar || hasTracedCar) && onSetTestSource && (
          <div className="inline-flex items-center gap-0.5 p-0.5 rounded-xs bg-[var(--surface-canvas)] border border-[var(--border-hairline)] shrink-0">
            {hasNativeKhrCar && (
              <button
                type="button"
                onClick={() => onSetTestSource('native_khr')}
                className={`touch-target inline-flex items-center justify-center px-2 py-0.5 rounded-xs cursor-pointer ${testSource === 'native_khr' ? 'bg-[var(--accent-valid)] text-zinc-950 font-semibold' : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'}`}
              >
                KHR .glb
              </button>
            )}
            {hasImportedCar && (
              <button
                type="button"
                onClick={() => onSetTestSource('imported')}
                className={`touch-target inline-flex items-center justify-center px-2 py-0.5 rounded-xs cursor-pointer ${testSource === 'imported' ? 'bg-[var(--accent-signal)] text-zinc-950 font-semibold' : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'}`}
              >
                Painted
              </button>
            )}
            {hasTracedCar && (
              <button
                type="button"
                onClick={() => onSetTestSource('traced')}
                className={`touch-target inline-flex items-center justify-center px-2 py-0.5 rounded-xs cursor-pointer ${testSource === 'traced' ? 'bg-[var(--accent-gizmo)] text-zinc-950 font-semibold' : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'}`}
              >
                Traced
              </button>
            )}
            <button
              type="button"
              onClick={() => onSetTestSource('procedural')}
              className={`touch-target inline-flex items-center justify-center px-2 py-0.5 rounded-xs cursor-pointer ${testSource === 'procedural' ? 'bg-[var(--ink-primary)] text-zinc-950 font-semibold' : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'}`}
            >
              Build
            </button>
          </div>
        )}

        <div className="w-px h-4 bg-[var(--border-hairline)] mx-0.5 shrink-0" />

        <button
          type="button"
          onClick={onToggleDoors}
          className={`touch-target inline-flex items-center justify-center gap-1 px-2 py-0.5 rounded-xs border whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
            doorsOpen ? 'bg-[var(--accent-signal)] text-zinc-950 border-amber-300 font-semibold' : 'bg-[var(--surface-control)] border-[var(--border-hairline)] text-[var(--ink-primary)] hover:border-zinc-500'
          }`}
          title="Actuate revolute/prismatic KHR joints via Rapier motors [O]"
        >
          <DoorOpen className="w-3 h-3" /> Doors [O]
        </button>

        <button
          type="button"
          onClick={onToggleWindows}
          className={`touch-target inline-flex items-center justify-center gap-1 px-2 py-0.5 rounded-xs border whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
            windowsOpen ? 'bg-[var(--accent-signal)] text-zinc-950 border-amber-300 font-semibold' : 'bg-[var(--surface-control)] border-[var(--border-hairline)] text-[var(--ink-primary)] hover:border-zinc-500'
          }`}
          title="Actuate door-glass prismatic KHR joints via Rapier motors [W]"
        >
          <Square className="w-3 h-3" /> Windows [W]
        </button>

        <button
          type="button"
          onClick={onFireSlug}
          className="touch-target inline-flex items-center justify-center gap-1 px-2 py-0.5 rounded-xs bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-400/50 text-cyan-200 font-semibold whitespace-nowrap shrink-0 cursor-pointer transition-colors"
          title="Launch a 65 m/s Rapier kinetic slug at an attached KHR breakaway part [F]"
        >
          <Crosshair className="w-3 h-3 text-cyan-300" /> Slug [F]
        </button>

        <button
          type="button"
          onClick={onResetPad}
          className="touch-target inline-flex items-center justify-center gap-1 px-2 py-0.5 rounded-xs bg-[var(--surface-control)] hover:border-zinc-500 border border-[var(--border-hairline)] text-[var(--ink-primary)] whitespace-nowrap shrink-0 cursor-pointer transition-colors"
          title="Respawn vehicle and restore breakaway parts [R]"
        >
          <RotateCcw className="w-3 h-3" /> Respawn [R]
        </button>

        <div className="w-px h-4 bg-[var(--border-hairline)] mx-0.5 shrink-0" />
        {onSetGravity && (['earth', 'moon', 'mars', 'zero'] as const).map((g) => (
          <button
            key={g}
            type="button"
            onClick={() => onSetGravity(g)}
            className={`touch-target inline-flex items-center justify-center px-2 py-0.5 rounded-xs border whitespace-nowrap shrink-0 cursor-pointer ${
              gravityId === g
                ? 'bg-[var(--accent-signal)] text-zinc-950 border-amber-300 font-semibold'
                : 'bg-[var(--surface-canvas)] border-[var(--border-hairline)] text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
            }`}
            title="Gravity preset (resets pad)"
          >
            {g === 'zero' ? 'Zero-G' : g[0].toUpperCase() + g.slice(1)}
          </button>
        ))}
        {onToggleSlowMo && <button type="button" onClick={onToggleSlowMo} className={`touch-target inline-flex items-center justify-center px-2 py-0.5 rounded-xs border font-mono whitespace-nowrap shrink-0 cursor-pointer ${slowMo ? 'bg-[var(--accent-gizmo)] text-zinc-950 border-cyan-300 font-semibold' : 'bg-[var(--surface-canvas)] border-[var(--border-hairline)] text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'}`} title="TimeControl 0.25x">0.25x</button>}
        {onTogglePause && <button type="button" onClick={onTogglePause} className={`touch-target inline-flex items-center justify-center px-2 py-0.5 rounded-xs border whitespace-nowrap shrink-0 cursor-pointer ${paused ? 'bg-rose-500 text-zinc-950 border-rose-400 font-semibold' : 'bg-[var(--surface-canvas)] border-[var(--border-hairline)] text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'}`} title="Pause physics">Pause</button>}
        {onToggleEcctrlDebug && <button type="button" onClick={onToggleEcctrlDebug} className={`touch-target inline-flex items-center justify-center px-2 py-0.5 rounded-xs border whitespace-nowrap shrink-0 cursor-pointer ${ecctrlDebug ? 'bg-[var(--accent-valid)] text-zinc-950 border-emerald-300 font-semibold' : 'bg-[var(--surface-canvas)] border-[var(--border-hairline)] text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'}`} title="Ecctrl debug arrows">Debug</button>}

        {onToggleTouchControls && (
          <button
            type="button"
            onClick={onToggleTouchControls}
            className={`touch-target inline-flex items-center justify-center gap-1 px-2 py-0.5 rounded-xs border whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
              touchControlsOn ? 'bg-cyan-500/20 border-cyan-400/60 text-cyan-200 font-semibold' : 'bg-[var(--surface-canvas)] border-[var(--border-hairline)] text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
            }`}
            title="Toggle mobile touch stick & action buttons"
          >
            <Gamepad2 className="w-3 h-3" /> Touch
          </button>
        )}
      </div>

      <div className="flex items-center gap-1.5 font-mono text-[var(--ink-primary)] shrink-0 pl-2 border-l border-[var(--border-hairline)]">
        <span ref={telemetryRef} className="inline-block min-w-[14rem] text-right max-w-[34vw] sm:max-w-[260px] md:max-w-none truncate whitespace-nowrap text-[10px] text-cyan-300 tabular-nums" />
        <button
          type="button"
          onClick={onToggleDock}
          className="touch-target inline-flex items-center justify-center p-0.5 text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer"
          title="Collapse/expand test dock [H]"
        >
          {dockCollapsed ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
        </button>
      </div>
    </div>

    {!dockCollapsed && (
      <div className="min-h-10 py-1 px-2.5 flex items-center justify-between gap-3 overflow-x-auto no-scrollbar text-[var(--ink-muted)]">
        <div className="flex items-center gap-2 whitespace-nowrap shrink-0">
          <span><kbd className="px-1.5 py-0.5 rounded-xs bg-[var(--surface-canvas)] border border-[var(--border-hairline)] font-mono text-[var(--ink-primary)]">WASD</kbd> Drive</span>
          <span>·</span>
          <span><kbd className="px-1.5 py-0.5 rounded-xs bg-[var(--surface-canvas)] border border-[var(--border-hairline)] font-mono text-cyan-300">Space/Shift</kbd> Boost</span>
          <span>·</span>
          <span><kbd className="px-1.5 py-0.5 rounded-xs bg-[var(--surface-canvas)] border border-[var(--border-hairline)] font-mono text-amber-300">C</kbd> Brake</span>
          <span>·</span>
          <span><kbd className="px-1.5 py-0.5 rounded-xs bg-[var(--surface-canvas)] border border-[var(--border-hairline)] font-mono text-[var(--ink-primary)]">[O]</kbd> Joints</span>
          <span>·</span>
          <span><kbd className="px-1.5 py-0.5 rounded-xs bg-[var(--surface-canvas)] border border-[var(--border-hairline)] font-mono text-cyan-300">[E]</kbd> Foot / Drive</span>
        </div>

        <div className="hidden lg:flex items-center gap-2 text-[10px] font-mono text-[var(--ink-muted)] whitespace-nowrap shrink-0">
          <span>18° / 28° Ramps</span>
          <span>·</span>
          <span>4 Crash Bollards</span>
          <span>·</span>
          <span className="text-cyan-300">KHR Breakaway</span>
        </div>
      </div>
    )}
  </div>
);

export default TestPadDock;
