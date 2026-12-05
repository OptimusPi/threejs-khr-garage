import React, { useState } from 'react';
import { Check, ChevronDown, ChevronUp, Copy, Dna, Paintbrush, RotateCcw, Shapes, Sliders, Terminal } from 'lucide-react';
import { isDefaultKolmogorovTune } from '../engine/kolmogorovTune';
import {
  ARCHETYPE_SPECS,
  DEFAULT_LOADOUT,
  type FinishPresetId,
  type VehicleArchetypeId,
  type VehicleLoadout,
  type WheelPresetId,
} from '../engine/vehicleSpecs';
import { resolveArchetypeSpec, type BuiltVehicleRig } from '../engine/vehicleBuilder';
import {
  CAR_RECIPE_PRESETS,
  PICKUP_PARAMS,
  applyCarRecipe,
  encodeKolmogorovChar,
  formatKolmogorovByte,
  formatKolmogorovGene,
  packKolmogorovByte,
  packKolmogorovGene,
  parseKolmogorovByte,
  parseKolmogorovGene,
  patchBlueprintParam,
  readBlueprintParam,
  resetBaseArchetypeLoadout,
  unpackKolmogorovByte,
  unpackKolmogorovGene,
  type ParamDef,
} from '../engine/vehicleBlueprint';
import { WHEEL_LIBRARY_PRESETS } from '../engine/wheelMaker';

export interface GarageBuildDockProps {
  loadout: VehicleLoadout;
  rig: BuiltVehicleRig;
  doorsOpen: boolean;
  windowsOpen: boolean;
  flipped: boolean;
  xray: boolean;
  showPhysicsOverlays: boolean;
  showIkDots: boolean;
  steerSweep: boolean;
  throttlePulse: boolean;
  dockCollapsed: boolean;
  selectedPartName: string | null;
  onUpdateLoadout: (patch: Partial<VehicleLoadout>) => void;
  onToggleDoors: () => void;
  onToggleWindows: () => void;
  onToggleFlip: () => void;
  onToggleXray: () => void;
  onTogglePhysics: () => void;
  onToggleIkDots: () => void;
  onToggleSteer: () => void;
  onToggleThrottle: () => void;
  onToggleDock: () => void;
  onResetOffsets: () => void;
  onSendToPaint: () => void;
  onOpenShapeCad: () => void;
  onOpenTuneLut?: () => void;
  onEnterEvolutionArena?: () => void;
}

type SubDrawer = 'archetype' | 'body' | 'cab' | 'chassis' | 'wheels' | 'swaps';

function formatParamValue(def: ParamDef, value: number): string {
  if (def.kind === 'count') return `${Math.round(value)}${def.unit}`;
  if (def.kind === 'angle') return `${Number.isInteger(def.step) ? Math.round(value) : value.toFixed(1)}${def.unit}`;
  return `${value.toFixed(2)}${def.unit}`;
}

export const GarageBuildDock: React.FC<GarageBuildDockProps> = ({
  loadout, rig, doorsOpen, windowsOpen, flipped, xray, showPhysicsOverlays, showIkDots, steerSweep, throttlePulse,
  dockCollapsed, selectedPartName,
  onUpdateLoadout, onToggleDoors, onToggleWindows, onToggleFlip, onToggleXray, onTogglePhysics, onToggleIkDots,
  onToggleSteer, onToggleThrottle, onToggleDock, onResetOffsets, onSendToPaint, onOpenShapeCad, onOpenTuneLut, onEnterEvolutionArena,
}) => {
  const [drawer, setDrawer] = useState<SubDrawer>('archetype');
  const [copiedId, setCopiedId] = useState<'1b' | '4b' | null>(null);
  const [editingGene, setEditingGene] = useState(false);
  const [geneDraft, setGeneDraft] = useState('');

  const wSpec = loadout.wheelPuck;
  const spec = resolveArchetypeSpec(loadout);
  const updateWheel = (patch: Partial<typeof wSpec>) => onUpdateLoadout({ wheelPuck: { ...wSpec, ...patch } });
  const customShapeCount = loadout.customShapes?.length ?? 0;

  const geneU32 = packKolmogorovGene(loadout);
  const geneHex = formatKolmogorovGene(geneU32);
  const byteU8 = packKolmogorovByte(loadout);
  const byteHex = formatKolmogorovByte(byteU8);
  const byteGlyph = encodeKolmogorovChar(byteU8);

  const renderBlueprintSliders = (groups: readonly ParamDef['group'][]) =>
    PICKUP_PARAMS.filter((def) => groups.includes(def.group)).map((def) => {
      const value = readBlueprintParam(loadout, spec, def);
      return (
        <label key={def.key} className="touch-target-y flex items-center gap-1.5 shrink-0">
          <span className="text-[var(--ink-muted)] whitespace-nowrap">{def.label}</span>
          <input
            type="range"
            min={def.min}
            max={def.max}
            step={def.step}
            value={value}
            onChange={(e) => onUpdateLoadout(patchBlueprintParam(loadout, def.key, Number(e.target.value)))}
            className="w-20 accent-amber-400"
          />
          <span className="font-mono text-[var(--ink-primary)] min-w-[3.2rem] tabular-nums whitespace-nowrap">
            {formatParamValue(def, value)}
          </span>
        </label>
      );
    });

  const copyText = (txt: string, tag: '1b' | '4b') => {
    navigator.clipboard?.writeText(txt).catch(() => {});
    setCopiedId(tag);
    window.setTimeout(() => setCopiedId((cur) => (cur === tag ? null : cur)), 1100);
  };

  const commitGeneInput = () => {
    const trimmed = geneDraft.trim();
    setEditingGene(false);
    if (!trimmed) return;
    if (CAR_RECIPE_PRESETS[trimmed]) {
      onUpdateLoadout(applyCarRecipe(loadout, trimmed));
      return;
    }
    if (trimmed.length === 1 || /^0x[0-9a-fA-F]{2}$/.test(trimmed) || /^@(.)$/u.test(trimmed)) {
      const b = parseKolmogorovByte(trimmed);
      if (b !== null) {
        onUpdateLoadout(unpackKolmogorovByte(b, loadout));
        return;
      }
    }
    const parsed = parseKolmogorovGene(trimmed);
    if (parsed !== null) onUpdateLoadout(unpackKolmogorovGene(parsed, loadout));
  };

  return (
    <div className="shrink-0 bg-[var(--surface-dock)] border-t border-[var(--border-hairline)] z-20 text-[11px] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]">
      {/* Row 1: Quick actions and drawer tabs */}
      <div className="min-h-9 py-1 px-2.5 flex flex-wrap sm:flex-nowrap items-center justify-between gap-1.5 sm:gap-2 border-b border-[var(--border-hairline)]">
        <div className="flex items-center gap-1 overflow-x-auto no-scrollbar min-w-0 flex-1">
          {([
            { id: 'archetype', label: 'Model' },
            { id: 'body', label: 'Body' },
            { id: 'cab', label: 'Cab' },
            { id: 'chassis', label: 'Stance' },
            { id: 'wheels', label: `Wheels (${wSpec.sides}g)` },
            { id: 'swaps', label: 'Parts' },
          ] as const).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => { setDrawer(t.id); if (dockCollapsed) onToggleDock(); }}
              className={`touch-target inline-flex items-center justify-center px-2 py-0.5 rounded-xs border whitespace-nowrap shrink-0 cursor-pointer ${
                !dockCollapsed && drawer === t.id
                  ? 'bg-[var(--ink-primary)] text-zinc-950 border-[var(--ink-primary)] font-semibold'
                  : 'bg-[var(--surface-control)] border-[var(--border-hairline)] text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
              }`}
            >
              {t.label}
            </button>
          ))}
          <div className="w-px h-4 bg-[var(--border-hairline)] mx-0.5 shrink-0" />
          <button type="button" onClick={onToggleDoors} className={`touch-target inline-flex items-center justify-center px-2 py-0.5 rounded-xs border whitespace-nowrap shrink-0 cursor-pointer ${doorsOpen ? 'bg-[var(--accent-signal)] text-zinc-950 border-amber-300 font-semibold' : 'bg-[var(--surface-control)] border-[var(--border-hairline)] text-[var(--ink-primary)] hover:border-zinc-500'}`}>Doors [D]</button>
          <button type="button" onClick={onToggleWindows} className={`touch-target inline-flex items-center justify-center px-2 py-0.5 rounded-xs border whitespace-nowrap shrink-0 cursor-pointer ${windowsOpen ? 'bg-[var(--accent-signal)] text-zinc-950 border-amber-300 font-semibold' : 'bg-[var(--surface-control)] border-[var(--border-hairline)] text-[var(--ink-primary)] hover:border-zinc-500'}`}>Windows [W]</button>
          <button type="button" onClick={onToggleFlip} className={`touch-target inline-flex items-center justify-center px-2 py-0.5 rounded-xs border whitespace-nowrap shrink-0 cursor-pointer ${flipped ? 'bg-rose-500 text-zinc-950 border-rose-400 font-semibold' : 'bg-[var(--surface-control)] border-[var(--border-hairline)] text-[var(--ink-primary)] hover:border-zinc-500'}`}>Flip [U]</button>
          <button type="button" onClick={onToggleXray} className={`touch-target inline-flex items-center justify-center px-2 py-0.5 rounded-xs border whitespace-nowrap shrink-0 cursor-pointer ${xray ? 'bg-[var(--accent-gizmo)] text-zinc-950 border-cyan-300 font-semibold' : 'bg-[var(--surface-control)] border-[var(--border-hairline)] text-[var(--ink-primary)] hover:border-zinc-500'}`}>X-Ray [T]</button>
          <button type="button" onClick={onToggleThrottle} className={`touch-target inline-flex items-center justify-center px-2 py-0.5 rounded-xs border whitespace-nowrap shrink-0 cursor-pointer ${throttlePulse ? 'bg-[var(--accent-signal)] text-zinc-950 border-amber-300 font-semibold' : 'bg-[var(--surface-control)] border-[var(--border-hairline)] text-[var(--ink-primary)] hover:border-zinc-500'}`} title="Toggle wheel & thruster spin [Space]">Spin</button>
          <button type="button" onClick={onToggleSteer} className={`touch-target inline-flex items-center justify-center px-2 py-0.5 rounded-xs border whitespace-nowrap shrink-0 cursor-pointer ${steerSweep ? 'bg-[var(--accent-gizmo)] text-zinc-950 border-cyan-300 font-semibold' : 'bg-[var(--surface-control)] border-[var(--border-hairline)] text-[var(--ink-primary)] hover:border-zinc-500'}`} title="Toggle steering sweep [S]">Steer</button>
          <button type="button" onClick={onTogglePhysics} className={`touch-target inline-flex items-center justify-center px-1.5 py-0.5 rounded-xs border whitespace-nowrap shrink-0 cursor-pointer ${showPhysicsOverlays ? 'bg-cyan-500/20 text-cyan-200 border-cyan-400/50' : 'bg-[var(--surface-canvas)] border-[var(--border-hairline)] text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'}`} title="Show ShapeCastWheel & CoM gizmos">Casts</button>
          <button type="button" onClick={onToggleIkDots} className={`touch-target inline-flex items-center justify-center px-1.5 py-0.5 rounded-xs border whitespace-nowrap shrink-0 cursor-pointer ${showIkDots ? 'bg-emerald-500/20 text-emerald-200 border-emerald-400/50' : 'bg-[var(--surface-canvas)] border-[var(--border-hairline)] text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'}`} title="Show KHR driver IK sockets">IK</button>
          {selectedPartName && (
            <button type="button" onClick={onResetOffsets} className="touch-target inline-flex items-center justify-center gap-1 px-2 py-0.5 rounded-xs bg-amber-400/15 border border-amber-400/45 text-amber-200 whitespace-nowrap shrink-0 cursor-pointer" title="Reset part offsets">
              <RotateCcw className="w-3 h-3" /> {selectedPartName}
            </button>
          )}
        </div>

        <div className="flex items-center gap-1 font-mono text-[var(--ink-muted)] shrink-0 pl-1.5 border-l border-[var(--border-hairline)]">
          {onEnterEvolutionArena && (
            <button
              type="button"
              onClick={onEnterEvolutionArena}
              className="touch-target inline-flex items-center gap-1 px-2 py-0.5 rounded-xs bg-amber-400/15 hover:bg-amber-400/25 border border-amber-400/45 text-amber-200 text-[10px] font-sans font-semibold whitespace-nowrap cursor-pointer"
              title="Enter this car gene into the live Evolution Arena"
            >
              <Dna className="w-3 h-3" /> Evolve
            </button>
          )}

          {editingGene ? (
            <form
              onSubmit={(e) => { e.preventDefault(); commitGeneInput(); }}
              className="inline-flex items-center gap-1"
            >
              <input
                type="text"
                autoFocus
                value={geneDraft}
                onChange={(e) => setGeneDraft(e.target.value)}
                onBlur={commitGeneInput}
                onKeyDown={(e) => { if (e.key === 'Escape') setEditingGene(false); }}
                placeholder="1-char, 0xXX, 0xXXXXXXXX"
                className="w-32 px-1.5 py-0.5 rounded-xs bg-[var(--surface-canvas)] border border-amber-400/70 text-[10px] font-mono text-[var(--ink-primary)]"
              />
            </form>
          ) : (
            <>
              <button
                type="button"
                onClick={() => copyText(byteGlyph, '1b')}
                onContextMenu={(e) => { e.preventDefault(); onUpdateLoadout(unpackKolmogorovByte((byteU8 + 1) & 0xff, loadout)); }}
                className="touch-target inline-flex items-center gap-1 px-1.5 py-0.5 rounded-xs bg-[var(--surface-canvas)] hover:bg-[var(--surface-control)] border border-[var(--border-hairline)] text-cyan-300 text-[10px] tabular-nums cursor-pointer"
                title={`8-bit 1-char car '${byteGlyph}' (${byteHex}) — click to copy glyph, right-click to step +1/256`}
              >
                {copiedId === '1b' ? <Check className="w-2.5 h-2.5" /> : <span className="text-[var(--ink-muted)]">1B</span>}
                <span className="text-[var(--ink-primary)] font-semibold">{byteGlyph}</span>
                <span className="text-[var(--ink-muted)]">{byteHex}</span>
              </button>
              <button
                type="button"
                onClick={() => copyText(geneHex, '4b')}
                onContextMenu={(e) => { e.preventDefault(); setGeneDraft(geneHex); setEditingGene(true); }}
                className="touch-target inline-flex items-center gap-1 px-1.5 py-0.5 rounded-xs bg-[var(--surface-canvas)] hover:bg-[var(--surface-control)] border border-[var(--border-hairline)] text-[var(--accent-valid)] text-[10px] tabular-nums cursor-pointer"
                title="32-bit uint32 Kolmogorov gene (click to copy, right-click to edit)"
              >
                {copiedId === '4b' ? <Check className="w-2.5 h-2.5" /> : <Copy className="w-2.5 h-2.5" />}
                {geneHex}
              </button>
              <button
                type="button"
                onClick={() => { setGeneDraft(''); setEditingGene(true); }}
                className="touch-target inline-flex items-center justify-center p-1 rounded-xs bg-[var(--surface-canvas)] hover:bg-[var(--surface-control)] border border-[var(--border-hairline)] text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer"
                title="Type a 1-char glyph, 1-byte 0xXX, 4-byte 0xXXXXXXXX, or preset slug"
              >
                <Terminal className="w-3 h-3" />
              </button>
            </>
          )}

          <span className="whitespace-nowrap text-[10px] min-w-[3.4rem] text-right tabular-nums">{rig.mass.totalMassKg}kg</span>
          <button type="button" onClick={onToggleDock} className="touch-target inline-flex items-center justify-center p-0.5 text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer" title="Collapse/expand dock [H]">
            {dockCollapsed ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>

      {/* Row 2: Horizontal parameter drawer */}
      {!dockCollapsed && (
        <div className="min-h-10 py-1 px-2.5 flex items-center justify-between gap-2 overflow-x-auto no-scrollbar">
          {drawer === 'archetype' && (
            <>
              <div className="flex items-center gap-1 shrink-0">
                {(Object.keys(ARCHETYPE_SPECS) as VehicleArchetypeId[]).map((id) => {
                  const s = ARCHETYPE_SPECS[id];
                  const isBase =
                    loadout.archetype === id &&
                    !loadout.shape &&
                    loadout.finish === DEFAULT_LOADOUT.finish &&
                    !loadout.bodyColorHex &&
                    loadout.drivetrain === DEFAULT_LOADOUT.drivetrain &&
                    !loadout.fenderFlares &&
                    !loadout.addThrusters &&
                    !loadout.dualExhaust &&
                    !loadout.moonroof &&
                    loadout.rideHeightM === 0 &&
                    (loadout.wheelPuck.preset ?? 'steelie') === (DEFAULT_LOADOUT.wheelPuck.preset ?? 'steelie');
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => onUpdateLoadout(resetBaseArchetypeLoadout(id, loadout.customShapes))}
                      className={`touch-target inline-flex items-center justify-center px-2 py-0.5 rounded-xs border whitespace-nowrap shrink-0 cursor-pointer ${
                        isBase
                          ? 'bg-[var(--accent-signal)] text-zinc-950 border-amber-300 font-semibold'
                          : 'bg-[var(--surface-control)] border-[var(--border-hairline)] text-[var(--ink-primary)] hover:border-zinc-500'
                      }`}
                    >
                      {s.shortLabel}
                    </button>
                  );
                })}
              </div>
              {loadout.archetype === 'pickup-ext' && (
                <label className="inline-flex items-center gap-1 shrink-0 text-[10px] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={!!loadout.fourDoor}
                    onChange={(e) => onUpdateLoadout({ fourDoor: e.target.checked })}
                  />
                  4-door
                </label>
              )}
              <div className="flex items-center gap-1 shrink-0">
                <input
                  type="color"
                  value={loadout.bodyColorHex ?? '#2563eb'}
                  onChange={(e) =>
                    onUpdateLoadout({
                      bodyColorHex: e.target.value,
                      finish: loadout.finish === 'cad-harlequin' ? 'factory-gloss' : loadout.finish,
                    })
                  }
                  className="w-6 h-6 rounded-xs border border-[var(--border-hairline)] bg-[var(--surface-control)] cursor-pointer shrink-0"
                  title="Body paint color"
                />
                {onOpenTuneLut && (
                  <button
                    type="button"
                    onClick={onOpenTuneLut}
                    className={`touch-target inline-flex items-center justify-center gap-1 px-2 py-0.5 rounded-xs border whitespace-nowrap shrink-0 cursor-pointer ${
                      loadout.tune && !isDefaultKolmogorovTune(loadout.tune)
                        ? 'bg-amber-400/20 text-amber-200 border-amber-400/60 font-semibold'
                        : 'bg-[var(--surface-control)] hover:border-zinc-500 border border-[var(--border-hairline)] text-[var(--ink-primary)]'
                    }`}
                    title="Tune Kolmogorov CurveLUT Hermite engine torque & steering curves"
                  >
                    <Sliders className="w-3 h-3" /> Tune LUT
                    {loadout.tune && !isDefaultKolmogorovTune(loadout.tune) ? ` 0x${(loadout.tune.tuneByte & 0xff).toString(16).toUpperCase().padStart(2, '0')}` : ''}
                  </button>
                )}
                <button
                  type="button"
                  onClick={onOpenShapeCad}
                  className="touch-target inline-flex items-center justify-center gap-1 px-2 py-0.5 rounded-xs bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-400/45 text-cyan-200 whitespace-nowrap shrink-0 cursor-pointer"
                  title="Author custom 2D THREE.Shape + Cutout Hole CAD extrusion"
                >
                  <Shapes className="w-3 h-3" /> 2D Shape{customShapeCount > 0 ? ` (${customShapeCount})` : ''}
                </button>
                <button
                  type="button"
                  onClick={onSendToPaint}
                  className="touch-target inline-flex items-center justify-center gap-1 px-2 py-0.5 rounded-xs bg-[var(--surface-control)] hover:border-zinc-500 border border-[var(--border-hairline)] text-[var(--ink-primary)] whitespace-nowrap shrink-0 cursor-pointer"
                  title="Load this procedural car directly into 3D Face Paintbrush"
                >
                  <Paintbrush className="w-3 h-3" /> Paint
                </button>
              </div>
            </>
          )}

          {drawer === 'body' && (
            <div className="flex items-center gap-3 w-full min-w-max">
              {renderBlueprintSliders(['body', 'bed'])}
              {loadout.shape && (
                <button
                  type="button"
                  onClick={() => onUpdateLoadout({ shape: undefined })}
                  className="touch-target inline-flex items-center gap-1 px-2 py-0.5 rounded-xs bg-[var(--surface-control)] border border-[var(--border-hairline)] text-[var(--ink-primary)] whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" /> Reset Shape
                </button>
              )}
            </div>
          )}

          {drawer === 'cab' && (
            <div className="flex items-center gap-3 w-full min-w-max">
              {renderBlueprintSliders(['cab'])}
              {loadout.shape && (
                <button
                  type="button"
                  onClick={() => onUpdateLoadout({ shape: undefined })}
                  className="touch-target inline-flex items-center gap-1 px-2 py-0.5 rounded-xs bg-[var(--surface-control)] border border-[var(--border-hairline)] text-[var(--ink-primary)] whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" /> Reset Shape
                </button>
              )}
            </div>
          )}

          {drawer === 'chassis' && (
            <div className="flex items-center gap-3 w-full min-w-max">
              {renderBlueprintSliders(['stance'])}
              <div className="flex items-center gap-1 shrink-0">
                {([
                  { id: 'rwd', label: 'Rear' },
                  { id: 'fwd', label: 'Front' },
                  { id: 'awd', label: 'AWD' },
                ] as const).map((dt) => (
                  <button
                    key={dt.id}
                    type="button"
                    onClick={() => onUpdateLoadout({ drivetrain: dt.id })}
                    className={`touch-target inline-flex items-center justify-center px-2 py-0.5 rounded-xs border whitespace-nowrap shrink-0 cursor-pointer ${
                      loadout.drivetrain === dt.id
                        ? 'bg-cyan-500/20 text-cyan-200 border-cyan-400/50 font-semibold'
                        : 'bg-[var(--surface-canvas)] text-[var(--ink-muted)] border-[var(--border-hairline)] hover:text-[var(--ink-primary)]'
                    }`}
                  >
                    {dt.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {drawer === 'wheels' && (
            <div className="flex items-center gap-2.5 w-full min-w-max">
              <select
                value={wSpec.preset ?? 'steelie'}
                onChange={(e) => updateWheel({ preset: e.target.value as WheelPresetId })}
                className="touch-target-y bg-[var(--surface-canvas)] border border-[var(--border-hairline)] rounded-xs px-1.5 py-0.5 text-amber-200 whitespace-nowrap shrink-0 cursor-pointer"
                title="Procedural wheel rim geometry"
              >
                {WHEEL_LIBRARY_PRESETS.map((p) => (
                  <option key={p.id} value={p.id}>{p.label}</option>
                ))}
              </select>
              {renderBlueprintSliders(['wheels'])}
              <label className="touch-target inline-flex items-center gap-1 text-[var(--ink-muted)] whitespace-nowrap shrink-0 cursor-pointer">
                <input type="checkbox" checked={wSpec.cullInnerBackface} onChange={(e) => updateWheel({ cullInnerBackface: e.target.checked })} className="accent-amber-400" />
                Cull Inner
              </label>
            </div>
          )}

          {drawer === 'swaps' && (
            <div className="flex items-center gap-2.5 w-full min-w-max">
              <label className="touch-target inline-flex items-center gap-1 text-[var(--ink-primary)] whitespace-nowrap shrink-0 cursor-pointer"><input type="checkbox" checked={loadout.fenderFlares} onChange={(e) => onUpdateLoadout({ fenderFlares: e.target.checked })} className="accent-amber-400" />Flares</label>
              <label className="touch-target inline-flex items-center gap-1 text-[var(--ink-primary)] whitespace-nowrap shrink-0 cursor-pointer"><input type="checkbox" checked={loadout.moonroof} onChange={(e) => onUpdateLoadout({ moonroof: e.target.checked })} className="accent-cyan-400" />Moonroof</label>
              <label className="touch-target inline-flex items-center gap-1 text-[var(--ink-primary)] whitespace-nowrap shrink-0 cursor-pointer"><input type="checkbox" checked={loadout.dualExhaust} onChange={(e) => onUpdateLoadout({ dualExhaust: e.target.checked })} className="accent-zinc-300" />Dual Exhaust</label>
              <label className="touch-target inline-flex items-center gap-1 text-amber-300 whitespace-nowrap shrink-0 cursor-pointer"><input type="checkbox" checked={loadout.addThrusters} onChange={(e) => onUpdateLoadout({ addThrusters: e.target.checked })} className="accent-amber-400" />6DOF Thrusters</label>
              <select value={loadout.seatStyle} onChange={(e) => onUpdateLoadout({ seatStyle: e.target.value as 'bucket' | 'bench' })} className="touch-target-y bg-[var(--surface-canvas)] border border-[var(--border-hairline)] rounded-xs px-1.5 py-0.5 text-[var(--ink-primary)] whitespace-nowrap shrink-0 cursor-pointer">
                <option value="bucket">Bucket Seats</option>
                <option value="bench">Bench Seat</option>
              </select>
              <select value={loadout.mirrorStyle} onChange={(e) => onUpdateLoadout({ mirrorStyle: e.target.value as 'stock' | 'aero' | 'tow' })} className="touch-target-y bg-[var(--surface-canvas)] border border-[var(--border-hairline)] rounded-xs px-1.5 py-0.5 text-[var(--ink-primary)] whitespace-nowrap shrink-0 cursor-pointer">
                <option value="stock">Stock Mirrors</option>
                <option value="aero">Aero Mirrors</option>
                <option value="tow">Tow Mirrors</option>
              </select>
              <button
                type="button"
                onClick={onOpenShapeCad}
                className="touch-target inline-flex items-center justify-center gap-1 px-2 py-0.5 rounded-xs bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-400/45 text-cyan-200 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Shapes className="w-3 h-3" /> + 2D Shape CAD{customShapeCount > 0 ? ` (${customShapeCount})` : ''}
              </button>
              {customShapeCount > 0 && (
                <button
                  type="button"
                  onClick={() => onUpdateLoadout({ customShapes: [] })}
                  className="touch-target inline-flex items-center justify-center px-2 py-0.5 rounded-xs bg-rose-950/50 hover:bg-rose-900/60 border border-rose-500/40 text-rose-200 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Clear Shapes
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
