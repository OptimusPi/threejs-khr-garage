import React, { useMemo, useState } from 'react';
import { Crosshair, Play, Trophy, Wrench } from 'lucide-react';
import type { EvoFollowSlot } from '../engine/cameraMath';
import { describeGeneTraits } from '../engine/evoGenetics';
import type { ChampionRecord, RoomSnapshot } from '../engine/evoProtocol';
import { encodeKolmogorovChar, formatKolmogorovGene, packKolmogorovByte, unpackKolmogorovGene } from '../engine/vehicleBlueprint';
import type { EvolutionHudRefs } from './EvolutionSceneLayer';

export interface EvolutionHudOverlayProps {
  snapshot: RoomSnapshot | null;
  backendMode: 'cloud' | 'local';
  followSlot: EvoFollowSlot;
  hudRefs: EvolutionHudRefs;
  onFollowSlot: (slot: EvoFollowSlot) => void;
  onLoadGeneToBuild: (geneHex: string) => void;
  onDriveGeneInTest: (geneHex: string) => void;
}

function buildPolylinePoints(
  values: readonly number[],
  width: number,
  height: number,
  maxVal: number,
): string {
  if (values.length === 0) return '';
  if (values.length === 1) {
    const y = height - (Math.max(0, values[0]!) / maxVal) * (height - 4) - 2;
    return `0,${y.toFixed(1)} ${width},${y.toFixed(1)}`;
  }
  return values
    .map((v, i) => {
      const x = (i / (values.length - 1)) * width;
      const y = height - (Math.max(0, v) / maxVal) * (height - 4) - 2;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
}

export const EvolutionHudOverlay: React.FC<EvolutionHudOverlayProps> = ({
  snapshot,
  backendMode,
  followSlot,
  hudRefs,
  onFollowSlot,
  onLoadGeneToBuild,
  onDriveGeneInTest,
}) => {
  const [tab, setTab] = useState<'heat' | 'hof'>('heat');
  const [minimized, setMinimized] = useState(false);

  const history = snapshot?.bestHistory ?? [];
  const sparkMax = useMemo(() => {
    let m = 25;
    for (const h of history) {
      if (h.bestFitness > m) m = h.bestFitness;
    }
    return m * 1.08;
  }, [history]);

  const bestPoints = useMemo(
    () => buildPolylinePoints(history.map((h) => h.bestFitness), 220, 40, sparkMax),
    [history, sparkMax],
  );
  const medianPoints = useMemo(
    () => buildPolylinePoints(history.map((h) => h.medianFitness), 220, 40, sparkMax),
    [history, sparkMax],
  );

  const mergedChampions = useMemo<ChampionRecord[]>(
    () => [...(snapshot?.hallOfFame ?? [])].sort((a, b) => b.fitness - a.fitness).slice(0, 12),
    [snapshot?.hallOfFame],
  );

  const seedHex = snapshot ? formatKolmogorovGene(snapshot.courseSeed) : '0x00000000';

  if (minimized) {
    return (
      <button
        type="button"
        onClick={() => setMinimized(false)}
        className="absolute top-[max(0.625rem,env(safe-area-inset-top))] left-[max(0.625rem,env(safe-area-inset-left))] z-10 px-2.5 py-1 rounded-xs bg-[var(--surface-dock)]/95 border border-[var(--border-hairline)] text-[11px] font-mono tabular-nums text-[var(--ink-primary)] hover:border-amber-400/60 cursor-pointer"
      >
        GEN {snapshot?.generation ?? 0} · TELEMETRY
      </button>
    );
  }

  return (
    <aside className="absolute top-[max(0.625rem,env(safe-area-inset-top))] left-[max(0.625rem,env(safe-area-inset-left))] z-10 w-[292px] max-w-[calc(100vw-1.25rem)] max-h-[calc(100%-1.25rem)] flex flex-col bg-[var(--surface-dock)]/94 border border-[var(--border-hairline)] rounded-sm overflow-hidden text-[11px]">
      <div className="px-2.5 py-1.5 border-b border-[var(--border-hairline)] flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <span
            className={`w-1.5 h-1.5 rounded-full shrink-0 ${
              backendMode === 'cloud' ? 'bg-[var(--accent-valid)]' : 'bg-[var(--accent-signal)]'
            }`}
          />
          <span className="font-mono font-semibold text-[var(--ink-primary)] tabular-nums whitespace-nowrap">
            GEN {snapshot?.generation ?? 0}
          </span>
          <span className="font-mono text-[10px] text-[var(--ink-muted)] truncate tabular-nums">{seedHex}</span>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <span className="font-mono text-[9px] uppercase tracking-wider text-[var(--ink-muted)]">
            {backendMode === 'cloud' ? 'EDGE' : 'LOCAL'}
          </span>
          <button
            type="button"
            onClick={() => setMinimized(true)}
            className="text-[var(--ink-muted)] hover:text-[var(--ink-primary)] font-mono text-xs px-1 cursor-pointer"
            title="Minimize HUD"
          >
            –
          </button>
        </div>
      </div>

      <div className="px-2.5 py-1.5 border-b border-[var(--border-hairline)] space-y-0.5">
        <div className="flex items-center justify-between gap-1 text-[10px] font-mono tabular-nums text-[var(--ink-muted)]">
          <span ref={hudRefs.headerRef}>INITIALIZING…</span>
          {followSlot !== 'leader' && (
            <button
              type="button"
              onClick={() => onFollowSlot('leader')}
              className="text-cyan-300 hover:text-cyan-200 cursor-pointer"
              title="Re-lock camera onto race leader"
            >
              {typeof followSlot === 'number' ? `Cam #${followSlot + 1} ×` : 'Free Cam · Follow ×'}
            </button>
          )}
        </div>
        <span
          ref={hudRefs.leaderRef}
          className="block font-mono text-[10px] text-[var(--accent-signal)] truncate tabular-nums"
        >
          Waiting for heat start…
        </span>
      </div>

      <div className="px-2.5 py-1.5 border-b border-[var(--border-hairline)]">
        <div className="flex items-center justify-between text-[9px] font-mono tabular-nums text-[var(--ink-muted)] mb-1">
          <span>FITNESS LINEAGE ({history.length} GEN)</span>
          <span>
            <span className="text-[var(--accent-signal)]">BEST</span> / <span className="text-[var(--accent-gizmo)]">MED</span>
          </span>
        </div>
        <svg viewBox="0 0 220 40" className="w-full h-10 bg-[var(--surface-canvas)] block">
          <line x1="0" y1="20" x2="220" y2="20" stroke="#272a35" strokeWidth="1" strokeDasharray="3 3" />
          {medianPoints && (
            <polyline fill="none" stroke="#22d3ee" strokeWidth="1.2" points={medianPoints} opacity="0.85" />
          )}
          {bestPoints && (
            <polyline fill="none" stroke="#fbbf24" strokeWidth="1.6" points={bestPoints} />
          )}
        </svg>
      </div>

      <div className="flex border-b border-[var(--border-hairline)] text-[10px] font-mono tabular-nums">
        <button
          type="button"
          onClick={() => setTab('heat')}
          className={`flex-1 py-1 text-center cursor-pointer ${
            tab === 'heat' ? 'bg-[var(--surface-control)] text-[var(--ink-primary)] font-semibold' : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
          }`}
        >
          Grid ({snapshot?.genes.length ?? 10} · 5R)
        </button>
        <button
          type="button"
          onClick={() => setTab('hof')}
          className={`flex-1 py-1 text-center inline-flex items-center justify-center gap-1 cursor-pointer border-l border-[var(--border-hairline)] ${
            tab === 'hof' ? 'bg-[var(--surface-control)] text-[var(--accent-signal)] font-semibold' : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
          }`}
        >
          <Trophy className="w-2.5 h-2.5" /> Hall of Fame ({mergedChampions.length})
        </button>
      </div>

      <div className="px-2.5 py-1.5 overflow-y-auto max-h-52 space-y-1">
        {tab === 'heat' ? (
          <>
            <div ref={hudRefs.standingsRef} className="space-y-0.5 text-[10px] font-mono tabular-nums text-[var(--ink-muted)]">
              <span>Live race positions appear here…</span>
            </div>
            {snapshot && snapshot.genes.length > 0 && (
              <div className="pt-1 border-t border-[var(--border-hairline)] flex flex-wrap gap-1">
                {snapshot.genes.map((g, idx) => {
                  const u32 = Number.parseInt(g.slice(2), 16) >>> 0;
                  const traits = describeGeneTraits(u32);
                  const glyph = encodeKolmogorovChar(packKolmogorovByte(unpackKolmogorovGene(u32)));
                  const isFocused = followSlot === idx;
                  return (
                    <button
                      key={`${idx}_${g}`}
                      type="button"
                      onClick={() => onFollowSlot(isFocused ? 'leader' : idx)}
                      title={`#${idx + 1} [${glyph}] ${g}: ${traits.tags.join(' · ')}`}
                      className={`inline-flex items-center gap-1 px-1 py-0.5 rounded-xs border text-[9px] font-mono tabular-nums cursor-pointer ${
                        isFocused
                          ? 'bg-cyan-500/20 border-cyan-400 text-cyan-200'
                          : 'bg-[var(--surface-canvas)] border-[var(--border-hairline)] text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
                      }`}
                    >
                      <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: traits.swatchHex }} />
                      {idx + 1}
                    </button>
                  );
                })}
              </div>
            )}
          </>
        ) : mergedChampions.length === 0 ? (
          <div className="text-[10px] font-mono text-[var(--ink-muted)] py-2 text-center">
            Finish a heat to record champions.
          </div>
        ) : (
          mergedChampions.map((c, idx) => {
            const traits = describeGeneTraits(c.gene);
            return (
              <div
                key={c.geneHex}
                className="flex items-center justify-between gap-1.5 py-0.5 border-b border-[var(--border-hairline)] last:border-b-0"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1 font-mono text-[10px] tabular-nums">
                    <span className="text-[var(--ink-muted)]">#{idx + 1}</span>
                    <span className="w-2 h-2 rounded-xs shrink-0" style={{ backgroundColor: traits.swatchHex }} />
                    <span className="text-[var(--ink-primary)] truncate">{c.geneHex}</span>
                    {c.verified && <span className="text-[var(--accent-valid)]">✓</span>}
                  </div>
                  <div className="text-[9px] font-mono text-[var(--ink-muted)] truncate tabular-nums">
                    F {c.fitness.toFixed(1)} · {c.maxDistM.toFixed(0)}m · G{c.discoveredGen} · {traits.tags.slice(0, 3).join(' ')}
                  </div>
                </div>
                <div className="flex items-center gap-0.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => onLoadGeneToBuild(c.geneHex)}
                    className="p-1 rounded-xs bg-[var(--surface-canvas)] hover:bg-[var(--surface-control)] border border-[var(--border-hairline)] text-[var(--ink-primary)] cursor-pointer"
                    title="Load into Build"
                  >
                    <Wrench className="w-2.5 h-2.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onDriveGeneInTest(c.geneHex)}
                    className="p-1 rounded-xs bg-[var(--surface-canvas)] hover:bg-[var(--surface-control)] border border-[var(--border-hairline)] text-[var(--accent-valid)] cursor-pointer"
                    title="Drive in Test"
                  >
                    <Play className="w-2.5 h-2.5" />
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>
      {snapshot && snapshot.pendingInjections.length > 0 && (
        <div className="px-2.5 py-1 border-t border-[var(--border-hairline)] bg-[var(--surface-canvas)] flex items-center gap-1 font-mono text-[9px] text-[var(--accent-valid)] overflow-x-auto no-scrollbar">
          <Crosshair className="w-2.5 h-2.5 shrink-0" />
          <span className="whitespace-nowrap">Queue: {snapshot.pendingInjections.join(', ')}</span>
        </div>
      )}
    </aside>
  );
};
