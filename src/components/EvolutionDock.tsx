import React from 'react';
import {
  ChevronDown,
  ChevronUp,
  FastForward,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Shuffle,
  SkipForward,
  Wrench,
} from 'lucide-react';
import type { EvoFollowSlot } from '../engine/cameraMath';
import { dailyCourseSeed } from '../engine/evoGenetics';
import { courseBiomeFromSeed, makeSeedForBiome } from '../engine/evoCourse';
import { EVO_POP_SIZE, EVO_ROUNDS_PER_GEN, type RoomSnapshot } from '../engine/evoProtocol';

export interface EvolutionDockProps {
  roomMode: 'solo' | 'daily';
  snapshot: RoomSnapshot | null;
  paused: boolean;
  slowMo: boolean;
  dockCollapsed: boolean;
  buildGeneHex: string;
  followSlot: EvoFollowSlot;
  telemetryRef: React.Ref<HTMLSpanElement>;
  onSetRoomMode: (m: 'solo' | 'daily') => void;
  onTogglePause: () => void;
  onSkipHeat: () => void;
  onBreedNow?: () => void;
  onToggleSlowMo: () => void;
  onCycleFocus: () => void;
  onSpliceBuildCar: () => void;
  onEditBest: () => void;
  onDriveBest: () => void;
  onChangePopSize: (n: number) => void;
  onChangeMutationRate: (rate: number) => void;
  onChangeCourseSeed: (seed: number) => void;
  onResetRoom: () => void;
  onToggleDock: () => void;
}

const COURSE_PRESETS: { label: string; seed: number; biome: 'rainbow' | 'city_drawbridge' | 'mountain_valley' }[] = [
  { label: 'Rainbow Road', seed: 0x05241494, biome: 'rainbow' },
  { label: 'C12 City + Bridge', seed: 0xc12c1771, biome: 'city_drawbridge' },
  { label: 'Mountain Valley', seed: 0xda11e701, biome: 'mountain_valley' },
];

export const EvolutionDock: React.FC<EvolutionDockProps> = ({
  roomMode,
  snapshot,
  paused,
  slowMo,
  dockCollapsed,
  buildGeneHex,
  followSlot,
  telemetryRef,
  onSetRoomMode,
  onTogglePause,
  onSkipHeat,
  onBreedNow,
  onToggleSlowMo,
  onCycleFocus,
  onSpliceBuildCar,
  onEditBest,
  onDriveBest,
  onChangePopSize,
  onChangeMutationRate,
  onChangeCourseSeed,
  onResetRoom,
  onToggleDock,
}) => {
  const daily = dailyCourseSeed();
  const popSize = snapshot?.config.popSize ?? EVO_POP_SIZE;
  const mutRate = snapshot?.config.mutationRate ?? 0.08;
  const curSeed = (snapshot?.courseSeed ?? daily.courseSeed) >>> 0;
  const hasChampion = Boolean(snapshot?.hallOfFame?.length || snapshot?.bestHistory?.length);
  const isPublicLocked = Boolean(snapshot?.config.isPublic);

  return (
    <div className="shrink-0 bg-[var(--surface-dock)] border-t border-[var(--border-hairline)] z-20 text-[11px] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]">
      <div className="min-h-9 py-1 px-2.5 flex items-center justify-between gap-2 border-b border-[var(--border-hairline)]">
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar min-w-0 flex-1">
          <div className="inline-flex items-center gap-0.5 p-0.5 rounded-xs bg-[var(--surface-canvas)] border border-[var(--border-hairline)] shrink-0">
            <button
              type="button"
              onClick={() => onSetRoomMode('solo')}
              className={`touch-target px-2 py-0.5 rounded-xs cursor-pointer ${
                roomMode === 'solo' ? 'bg-[var(--accent-signal)] text-zinc-950 font-semibold' : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
              }`}
            >
              Solo Arena
            </button>
            <button
              type="button"
              onClick={() => onSetRoomMode('daily')}
              className={`touch-target px-2 py-0.5 rounded-xs cursor-pointer ${
                roomMode === 'daily' ? 'bg-[var(--accent-valid)] text-zinc-950 font-semibold' : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
              }`}
            >
              Daily Public
            </button>
          </div>

          <button
            type="button"
            onClick={onTogglePause}
            className={`touch-target inline-flex items-center gap-1 px-2.5 py-0.5 rounded-xs border whitespace-nowrap shrink-0 cursor-pointer ${
              paused
                ? 'bg-[var(--accent-valid)] text-zinc-950 border-emerald-300 font-semibold'
                : 'bg-[var(--surface-control)] border-[var(--border-hairline)] hover:border-zinc-500 text-[var(--ink-primary)]'
            }`}
          >
            {paused ? <Play className="w-3 h-3" /> : <Pause className="w-3 h-3" />}
            {paused ? 'Resume' : 'Pause'}
          </button>

          <button
            type="button"
            onClick={onSkipHeat}
            className="touch-target inline-flex items-center gap-1 px-2 py-0.5 rounded-xs bg-[var(--surface-control)] hover:border-zinc-500 border border-[var(--border-hairline)] text-[var(--ink-primary)] whitespace-nowrap shrink-0 cursor-pointer"
            title="Seal current round and rotate L/R starting grid for the next round"
          >
            <SkipForward className="w-3 h-3" /> Next Round
          </button>

          {onBreedNow && (
            <button
              type="button"
              onClick={onBreedNow}
              className="touch-target inline-flex items-center gap-1 px-2 py-0.5 rounded-xs bg-[var(--surface-canvas)] hover:bg-[var(--surface-control)] border border-[var(--border-hairline)] text-[var(--ink-muted)] hover:text-[var(--ink-primary)] whitespace-nowrap shrink-0 cursor-pointer"
              title="Aggregate completed rounds immediately and breed next generation"
            >
              <FastForward className="w-3 h-3" /> Breed Gen
            </button>
          )}

          <button
            type="button"
            onClick={onToggleSlowMo}
            className={`touch-target px-2 py-0.5 rounded-xs border font-mono whitespace-nowrap shrink-0 cursor-pointer ${
              slowMo
                ? 'bg-[var(--accent-gizmo)] text-zinc-950 border-cyan-300 font-semibold'
                : 'bg-[var(--surface-canvas)] border-[var(--border-hairline)] text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
            }`}
          >
            0.25x
          </button>

          <button
            type="button"
            onClick={onCycleFocus}
            className={`touch-target px-2 py-0.5 rounded-xs border whitespace-nowrap shrink-0 cursor-pointer ${
              typeof followSlot === 'number'
                ? 'bg-cyan-500/20 border-cyan-400/55 text-cyan-200 font-semibold'
                : followSlot === null
                  ? 'bg-amber-400/15 border-amber-400/50 text-amber-200 font-semibold'
                  : 'bg-[var(--surface-canvas)] border-[var(--border-hairline)] text-[var(--ink-primary)] hover:bg-[var(--surface-control)]'
            }`}
            title="Cycle camera focus through cars, free cam, or follow leader"
          >
            {typeof followSlot === 'number'
              ? `Cam #${followSlot + 1}`
              : followSlot === null
                ? 'Free Cam'
                : 'Follow Leader'}
          </button>

          <div className="w-px h-4 bg-[var(--border-hairline)] mx-0.5 shrink-0" />

          <button
            type="button"
            onClick={onSpliceBuildCar}
            className="touch-target inline-flex items-center gap-1 px-2.5 py-0.5 rounded-xs bg-amber-400/15 hover:bg-amber-400/25 border border-amber-400/45 text-amber-200 font-mono tabular-nums whitespace-nowrap shrink-0 cursor-pointer"
            title="Splice your Build-dock car gene into the next generation"
          >
            <Plus className="w-3 h-3" /> Splice {buildGeneHex}
          </button>

          {hasChampion && (
            <>
              <button
                type="button"
                onClick={onEditBest}
                className="touch-target inline-flex items-center gap-1 px-2 py-0.5 rounded-xs bg-[var(--surface-canvas)] hover:bg-[var(--surface-control)] border border-[var(--border-hairline)] text-[var(--ink-primary)] whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Wrench className="w-3 h-3" /> Edit Best
              </button>
              <button
                type="button"
                onClick={onDriveBest}
                className="touch-target inline-flex items-center gap-1 px-2 py-0.5 rounded-xs bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-[var(--accent-valid)] whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Play className="w-3 h-3" /> Drive Best
              </button>
            </>
          )}
        </div>

        <div className="flex items-center gap-1.5 font-mono text-[var(--ink-primary)] shrink-0 pl-2 border-l border-[var(--border-hairline)]">
          <span
            ref={telemetryRef}
            className="inline-block min-w-[14rem] text-right max-w-[34vw] sm:max-w-[280px] md:max-w-none truncate whitespace-nowrap text-[10px] text-[var(--accent-signal)] tabular-nums"
          />
          <button
            type="button"
            onClick={onToggleDock}
            className="touch-target inline-flex items-center justify-center p-0.5 text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer"
            title="Collapse/expand dock [H]"
          >
            {dockCollapsed ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>

      {!dockCollapsed && (
        <div className="min-h-10 py-1 px-2.5 flex items-center justify-between gap-3 overflow-x-auto no-scrollbar">
          <div
            className={`flex items-center gap-2.5 shrink-0 ${isPublicLocked ? 'opacity-50' : ''}`}
            title={isPublicLocked ? 'Public room config is locked — switch to Solo Arena to customize' : undefined}
          >
            <div className="flex items-center gap-1">
              <span className="text-[var(--ink-muted)]">Pop</span>
              {[8, 10, 16, 24].map((n) => (
                <button
                  key={n}
                  type="button"
                  disabled={isPublicLocked}
                  onClick={() => onChangePopSize(n)}
                  className={`touch-target px-1.5 py-0.5 rounded-xs border font-mono tabular-nums cursor-pointer disabled:cursor-not-allowed ${
                    popSize === n
                      ? 'bg-[var(--ink-primary)] text-zinc-950 border-[var(--ink-primary)] font-semibold'
                      : 'bg-[var(--surface-canvas)] border-[var(--border-hairline)] text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  {n}
                </button>
              ))}
            </div>

            <label className="touch-target-y flex items-center gap-1.5 shrink-0">
              <span className="text-[var(--ink-muted)] whitespace-nowrap">Mutate</span>
              <input
                type="range"
                min={0.02}
                max={0.25}
                step={0.01}
                disabled={isPublicLocked}
                value={mutRate}
                onChange={(e) => onChangeMutationRate(Number(e.target.value))}
                className="w-20 accent-amber-400 disabled:cursor-not-allowed"
              />
              <span className="font-mono text-[var(--ink-primary)] min-w-[2.5rem] tabular-nums">
                {Math.round(mutRate * 100)}%
              </span>
            </label>

            <div className="w-px h-4 bg-[var(--border-hairline)] shrink-0" />

            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                disabled={isPublicLocked}
                onClick={() => onChangeCourseSeed(daily.courseSeed)}
                className={`touch-target px-2 py-0.5 rounded-xs border whitespace-nowrap cursor-pointer disabled:cursor-not-allowed ${
                  curSeed === daily.courseSeed
                    ? 'bg-emerald-500/20 border-emerald-400/50 text-emerald-200'
                    : 'bg-[var(--surface-canvas)] border-[var(--border-hairline)] text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
                }`}
              >
                Daily
              </button>
              {COURSE_PRESETS.map((p) => {
                const activeBiome = courseBiomeFromSeed(curSeed);
                const isSelected = curSeed === p.seed || (p.biome !== 'rainbow' && activeBiome === p.biome);
                return (
                  <button
                    key={p.seed}
                    type="button"
                    disabled={isPublicLocked}
                    onClick={() => onChangeCourseSeed(p.seed)}
                    className={`touch-target px-2 py-0.5 rounded-xs border whitespace-nowrap cursor-pointer disabled:cursor-not-allowed ${
                      isSelected
                        ? 'bg-amber-400/20 border-amber-400/50 text-amber-200 font-medium'
                        : 'bg-[var(--surface-canvas)] border-[var(--border-hairline)] text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
                    }`}
                  >
                    {p.label}
                  </button>
                );
              })}
              <button
                type="button"
                disabled={isPublicLocked}
                onClick={() => {
                  const activeBiome = courseBiomeFromSeed(curSeed);
                  const entropy = (Math.floor(Math.random() * 0x0fffffff) >>> 0) || 1;
                  onChangeCourseSeed(makeSeedForBiome(activeBiome, entropy));
                }}
                className="touch-target inline-flex items-center gap-1 px-2 py-0.5 rounded-xs bg-[var(--surface-canvas)] hover:bg-[var(--surface-control)] border border-[var(--border-hairline)] text-[var(--ink-primary)] whitespace-nowrap cursor-pointer disabled:cursor-not-allowed"
              >
                <Shuffle className="w-3 h-3" /> Random Seed
              </button>
              <button
                type="button"
                disabled={isPublicLocked}
                onClick={onResetRoom}
                className="touch-target inline-flex items-center gap-1 px-2 py-0.5 rounded-xs bg-[var(--surface-canvas)] hover:bg-[var(--surface-control)] border border-[var(--border-hairline)] text-[var(--ink-muted)] hover:text-[var(--ink-primary)] whitespace-nowrap cursor-pointer disabled:cursor-not-allowed"
                title={isPublicLocked ? 'Public room config is locked' : 'Reset room to Generation 0'}
              >
                <RotateCcw className="w-3 h-3" /> Gen 0
              </button>
            </div>
          </div>

          <div className="hidden lg:flex items-center gap-2 text-[10px] font-mono text-[var(--ink-muted)] whitespace-nowrap shrink-0">
            {snapshot?.config.isPublic && (
              <span className="text-[var(--accent-valid)] tabular-nums">
                2-of-N Quorum ({snapshot.quorumPendingCount}/2)
              </span>
            )}
            <span>Endless O(1) Gauntlet ∞ · Water Fords · {EVO_ROUNDS_PER_GEN}-Round Contact</span>
          </div>
        </div>
      )}
    </div>
  );
};
