import React from 'react';
import { Download, FolderOpen, Save, Share2 } from 'lucide-react';
import type { ExportForwardAxis, GarageMode, GlbValidationReport } from '../engine/vehicleSpecs';

interface GarageHeaderProps {
  mode: GarageMode;
  kolmoStyle?: boolean;
  forwardAxis: ExportForwardAxis;
  exporting?: boolean;
  lastValidation: GlbValidationReport | null;
  onSetMode: (m: GarageMode) => void;
  onToggleKolmoStyle?: () => void;
  onSetForwardAxis: (axis: ExportForwardAxis) => void;
  onShareUrl?: () => void;
  onSaveProject?: () => void;
  onLoadProject?: (file: File) => void;
  onExportGlb: () => void;
}

export const GarageHeader: React.FC<GarageHeaderProps> = ({
  mode, kolmoStyle = false, forwardAxis, exporting = false, lastValidation,
  onSetMode, onToggleKolmoStyle, onSetForwardAxis, onShareUrl, onSaveProject, onLoadProject, onExportGlb,
}) => (
  <header className="min-h-9 shrink-0 flex items-center justify-between gap-2 py-1 pt-[max(0.25rem,env(safe-area-inset-top))] pl-[max(0.625rem,env(safe-area-inset-left))] pr-[max(0.625rem,env(safe-area-inset-right))] bg-[var(--surface-canvas)] border-b border-[var(--border-hairline)] z-30 overflow-x-auto no-scrollbar">
    <div className="flex items-center gap-2 shrink-0">
      <span className="hidden md:inline-flex items-baseline gap-1.5 whitespace-nowrap">
        <span className="text-[11px] font-bold tracking-wider uppercase text-[var(--ink-primary)]">
          Kolmogorov
        </span>
        <span className="font-mono text-[10px] text-[var(--ink-muted)]">KHR-3</span>
      </span>

      <nav className="flex items-center gap-0.5 p-0.5 rounded-sm bg-[var(--surface-dock)] border border-[var(--border-hairline)] text-[11px] font-medium">
        {([
          { id: 'build', label: 'Build' },
          { id: 'trace', label: 'Trace' },
          { id: 'paint', label: 'Paint' },
          { id: 'test', label: 'Test' },
          { id: 'evolve', label: 'Evolve' },
        ] as const).map((tab) => (
          <button
            key={tab.id} type="button" onClick={() => onSetMode(tab.id)}
            className={`touch-target inline-flex items-center justify-center px-2.5 py-0.5 rounded-xs whitespace-nowrap cursor-pointer transition-colors ${
              mode === tab.id
                ? tab.id === 'test'
                  ? 'bg-[var(--accent-valid)] text-zinc-950 font-semibold'
                  : tab.id === 'evolve'
                    ? 'bg-[var(--accent-signal)] text-zinc-950 font-semibold'
                    : 'bg-[var(--ink-primary)] text-zinc-950 font-semibold'
                : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </nav>
    </div>

    <div className="flex items-center gap-1.5 text-[11px] shrink-0">
      {lastValidation && (
        <span
          className={`px-1.5 py-0.5 rounded-xs font-mono text-[10px] whitespace-nowrap shrink-0 border ${
            lastValidation.valid
              ? 'bg-emerald-500/12 text-[var(--accent-valid)] border-emerald-500/35'
              : 'bg-rose-500/15 text-rose-300 border-rose-500/40'
          }`}
          title={lastValidation.valid ? 'Binary glTF + KHR_physics_rigid_bodies valid' : lastValidation.errors.join(', ')}
        >
          {lastValidation.valid ? 'KHR✓' : 'ERR'}
        </span>
      )}
      {onSaveProject && (
        <button
          type="button"
          onClick={onSaveProject}
          className="touch-target inline-flex items-center justify-center gap-1 px-2 py-0.5 rounded-xs bg-[var(--surface-dock)] border border-[var(--border-hairline)] text-[var(--ink-primary)] hover:border-zinc-500 whitespace-nowrap shrink-0 cursor-pointer"
          title="Save .kolmo-garage.json project"
        >
          <Save className="w-3 h-3" /> Save
        </button>
      )}
      {onLoadProject && (
        <label
          className="touch-target inline-flex items-center justify-center gap-1 px-2 py-0.5 rounded-xs bg-[var(--surface-dock)] border border-[var(--border-hairline)] text-[var(--ink-primary)] hover:border-zinc-500 whitespace-nowrap shrink-0 cursor-pointer"
          title="Load .kolmo-garage.json project"
        >
          <FolderOpen className="w-3 h-3" /> Load
          <input
            type="file"
            accept=".kolmo-garage.json,.json,application/json"
            className="hidden"
            onChange={(e) => {
              const f = e.currentTarget.files?.[0];
              e.currentTarget.value = '';
              if (f) onLoadProject(f);
            }}
          />
        </label>
      )}
      {onShareUrl && (
        <button
          type="button"
          onClick={onShareUrl}
          className="touch-target inline-flex items-center justify-center gap-1 px-2 py-0.5 rounded-xs bg-[var(--surface-dock)] border border-[var(--border-hairline)] text-cyan-200 hover:border-cyan-400/50 whitespace-nowrap shrink-0 cursor-pointer"
          title="Copy shareable entry URL with live 1200×630 3D car OpenGraph card for Discord & Twitter/X"
        >
          <Share2 className="w-3 h-3" /> Share
        </button>
      )}
      <button
        type="button" onClick={() => onSetForwardAxis(forwardAxis === '+Z' ? '-Z' : '+Z')}
        className="touch-target inline-flex items-center justify-center px-2 py-0.5 rounded-xs bg-[var(--surface-dock)] border border-[var(--border-hairline)] text-[var(--ink-primary)] font-mono whitespace-nowrap shrink-0 cursor-pointer hover:bg-[var(--surface-control)]"
        title="Toggle +Z (glTF/Three.js/ecctrl) vs -Z (Godot/Blender/Unity)"
      >
        {forwardAxis}
      </button>
      <button
        type="button" disabled={exporting} onClick={onExportGlb}
        className="touch-target inline-flex items-center justify-center gap-1 px-2.5 py-0.5 font-semibold bg-[var(--ink-primary)] hover:opacity-90 disabled:opacity-40 text-zinc-950 rounded-xs whitespace-nowrap shrink-0 cursor-pointer"
        title="Export binary .glb"
      >
        <Download className="w-3 h-3" /> {exporting ? 'Export…' : '.glb'}
      </button>
    </div>
  </header>
);
