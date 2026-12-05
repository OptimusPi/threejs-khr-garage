import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Copy, Play, RotateCcw, Sliders, X } from 'lucide-react';
import {
  DEFAULT_KOLMOGOROV_TUNE,
  DRIVETRAIN_SPLITS,
  GRIP_GEARING_CLASSES,
  PACEJKA_LAT_SLIP_CURVE,
  PACEJKA_LNG_SLIP_CURVE,
  STEER_CURVE_FAMILIES,
  TORQUE_CURVE_FAMILIES,
  TUNE_QUICK_PRESETS,
  evalHermitePointCurve,
  formatTuneBadge,
  isDefaultKolmogorovTune,
  packTuneByte,
  parseTuneCode,
  resolveEffectiveSteerPoints,
  resolveEffectiveTorquePoints,
  unpackTuneByte,
  type HermitePoint,
  type KolmogorovDriveTune,
} from '../engine/kolmogorovTune';

export interface TuneLutModalProps {
  open: boolean;
  targetLabel: string;
  baseEngineHp: number;
  tune: KolmogorovDriveTune | undefined;
  onChangeTune: (next: KolmogorovDriveTune | undefined) => void;
  onClose: () => void;
  onTestDrive?: () => void;
}

type CurveTabId = 'torque' | 'steer' | 'pacejka';

const PLOT_W = 520;
const PLOT_H = 300;
const PAD_L = 42;
const PAD_R = 16;
const PAD_T = 18;
const PAD_B = 30;
const INNER_W = PLOT_W - PAD_L - PAD_R;
const INNER_H = PLOT_H - PAD_T - PAD_B;
const Y_MAX = 1.15;

function toSvgX(x: number): number {
  return PAD_L + Math.max(0, Math.min(1, x)) * INNER_W;
}

function toSvgY(y: number): number {
  return PAD_T + (1 - Math.max(0, Math.min(Y_MAX, y)) / Y_MAX) * INNER_H;
}

function buildHermitePolyline(points: readonly HermitePoint[], steps = 96, yScale = 1): string {
  const coords: string[] = [];
  for (let i = 0; i <= steps; i++) {
    const x = i / steps;
    const y = evalHermitePointCurve(points, x) * yScale;
    coords.push(`${toSvgX(x).toFixed(1)},${toSvgY(y).toFixed(1)}`);
  }
  return coords.join(' ');
}

export const TuneLutModal: React.FC<TuneLutModalProps> = ({
  open,
  targetLabel,
  baseEngineHp,
  tune,
  onChangeTune,
  onClose,
  onTestDrive,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [tab, setTab] = useState<CurveTabId>('torque');
  const [dragKnotIdx, setDragKnotIdx] = useState<number | null>(null);
  const [codeDraft, setCodeDraft] = useState('');
  const [copied, setCopied] = useState(false);

  const cur = tune ?? DEFAULT_KOLMOGOROV_TUNE;
  const fields = unpackTuneByte(cur.tuneByte);
  const grpClass = GRIP_GEARING_CLASSES[fields.gripIdx]!;

  const effHpMult = cur.hpMultiplier ?? grpClass.hpMult;
  const effHp = Math.max(90, Math.round(baseEngineHp * effHpMult));
  const effGrip = cur.gripOverride ?? grpClass.tireGrip;
  const effFinalDrive = cur.finalDriveOverride ?? grpClass.finalDrive;
  const effSteerDeg = cur.maxSteerDegOverride ?? grpClass.maxSteerDeg;

  const torquePts = useMemo(() => resolveEffectiveTorquePoints(cur), [cur]);
  const steerPts = useMemo(() => resolveEffectiveSteerPoints(cur), [cur]);
  const stockTorquePts = TORQUE_CURVE_FAMILIES[0]!.points;
  const stockSteerPts = STEER_CURVE_FAMILIES[0]!.points;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    else if (!open && dialog.open) dialog.close();
  }, [open]);

  if (!open) return null;

  const commitTune = (next: KolmogorovDriveTune) => {
    onChangeTune(isDefaultKolmogorovTune(next) ? undefined : next);
  };

  const setByteField = (patch: Partial<typeof fields>) => {
    const nextFields = { ...fields, ...patch };
    const nextByte = packTuneByte(nextFields);
    commitTune({
      ...cur,
      tuneByte: nextByte,
      ...(patch.torqueIdx !== undefined ? { customTorquePoints: undefined } : {}),
      ...(patch.steerIdx !== undefined ? { customSteerPoints: undefined } : {}),
    });
  };

  const applyPresetByte = (b: number) => {
    commitTune({ tuneByte: b & 0xff });
  };

  const commitCodeDraft = () => {
    const trimmed = codeDraft.trim();
    if (!trimmed) return;
    const parsed = parseTuneCode(trimmed);
    if (parsed !== null) {
      commitTune({
        ...cur,
        tuneByte: parsed,
        customTorquePoints: undefined,
        customSteerPoints: undefined,
      });
      setCodeDraft('');
    }
  };

  const activePoints = tab === 'torque' ? torquePts : steerPts;

  const handleSvgPointerDown = (idx: number, e: React.PointerEvent<SVGCircleElement>) => {
    if (tab === 'pacejka') return;
    // Keep torque redline cutoff (last knot x=1, y=0) anchored for valid rev-limiter physics
    if (tab === 'torque' && idx === activePoints.length - 1) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragKnotIdx(idx);
  };

  const handleSvgPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (dragKnotIdx === null || !svgRef.current || tab === 'pacejka') return;
    const rect = svgRef.current.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / rect.width) * PLOT_W;
    const py = ((e.clientY - rect.top) / rect.height) * PLOT_H;
    const rawX = (px - PAD_L) / INNER_W;
    const rawY = (1 - (py - PAD_T) / INNER_H) * Y_MAX;

    const pts = (tab === 'torque' ? torquePts : steerPts).map((p) => ({ ...p }));
    const knot = pts[dragKnotIdx];
    if (!knot) return;

    const isFirst = dragKnotIdx === 0;
    const isLast = dragKnotIdx === pts.length - 1;
    const minX = isFirst ? 0 : (pts[dragKnotIdx - 1]!.x + 0.04);
    const maxX = isLast ? 1 : (pts[dragKnotIdx + 1]!.x - 0.04);

    knot.x = isFirst ? 0 : isLast ? 1 : Math.round(Math.max(minX, Math.min(maxX, rawX)) * 1000) / 1000;
    knot.y = Math.round(Math.max(0.05, Math.min(1.08, rawY)) * 1000) / 1000;

    if (tab === 'torque') {
      commitTune({ ...cur, customTorquePoints: pts });
    } else {
      commitTune({ ...cur, customSteerPoints: pts });
    }
  };

  const badge = formatTuneBadge(cur);
  const byteHex = `0x${(cur.tuneByte & 0xff).toString(16).toUpperCase().padStart(2, '0')}`;

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="tune-lut-title"
      onClose={onClose}
      className="m-auto w-[min(60rem,calc(100vw-1.5rem))] max-h-[92dvh] rounded-sm border border-[var(--border-hairline)] bg-[var(--surface-dock)] text-[var(--ink-primary)] backdrop:bg-[var(--surface-canvas)]/80 p-0 overflow-hidden"
    >
      {/* Header */}
      <div className="flex items-center justify-between px-3.5 py-2 border-b border-[var(--border-hairline)] bg-[var(--surface-canvas)]">
        <div className="flex items-center gap-2 min-w-0">
          <Sliders className="w-3.5 h-3.5 text-[var(--accent-signal)] shrink-0" />
          <h2 id="tune-lut-title" className="text-xs font-semibold tracking-wide uppercase text-[var(--ink-primary)] truncate">
            Kolmogorov CurveLUT &amp; Drivetrain Tuner
          </h2>
          <span className="px-1.5 py-0.5 rounded-xs border border-[var(--border-hairline)] bg-[var(--surface-dock)] font-mono text-[10px] text-cyan-300 whitespace-nowrap">
            {targetLabel}
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close CurveLUT Tuner"
          className="p-1 text-[var(--ink-muted)] hover:text-[var(--ink-primary)] bg-[var(--surface-dock)] border border-[var(--border-hairline)] rounded-xs cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* 1-Byte Kolmogorov Tune Bar */}
      <div className="px-3.5 py-1.5 border-b border-[var(--border-hairline)] bg-[var(--surface-canvas)]/60 flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <div className="flex items-center gap-1.5 flex-wrap">
          <span className="font-mono text-[10px] uppercase tracking-wider text-[var(--ink-muted)]">1B Tune:</span>
          <button
            type="button"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(byteHex);
                setCopied(true);
                window.setTimeout(() => setCopied(false), 1100);
              } catch {
                setCopied(false);
              }
            }}
            className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-xs bg-[var(--surface-dock)] border border-[var(--border-hairline)] hover:border-amber-400/50 font-mono text-[11px] text-amber-200 tabular-nums cursor-pointer"
            title="Click to copy 1-byte Kolmogorov Tune code"
          >
            {copied ? <Check className="w-3 h-3 text-[var(--accent-valid)]" /> : <Copy className="w-3 h-3 text-[var(--ink-muted)]" />}
            <span>{badge}</span>
          </button>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              commitCodeDraft();
            }}
            className="inline-flex items-center gap-1"
          >
            <input
              type="text"
              value={codeDraft}
              onChange={(e) => setCodeDraft(e.target.value)}
              onBlur={commitCodeDraft}
              placeholder="0x49 or glyph"
              className="w-24 px-1.5 py-0.5 rounded-xs bg-[var(--surface-canvas)] border border-[var(--border-hairline)] font-mono text-[11px] text-[var(--ink-primary)]"
            />
          </form>
        </div>

        <div className="flex items-center gap-1 flex-wrap">
          {TUNE_QUICK_PRESETS.map((p) => {
            const active =
              (cur.tuneByte & 0xff) === p.tuneByte &&
              !cur.customTorquePoints &&
              !cur.customSteerPoints &&
              cur.hpMultiplier === undefined &&
              cur.gripOverride === undefined;
            return (
              <button
                key={p.label}
                type="button"
                onClick={() => applyPresetByte(p.tuneByte)}
                className={`px-2 py-0.5 rounded-xs border font-mono text-[10px] whitespace-nowrap cursor-pointer ${
                  active
                    ? 'bg-[var(--accent-signal)] text-zinc-950 border-amber-300 font-semibold'
                    : 'bg-[var(--surface-canvas)] border-[var(--border-hairline)] text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
                }`}
              >
                {p.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Main Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-[1fr_300px] max-h-[calc(92dvh-92px)] overflow-y-auto">
        {/* Left: Weighted Cubic Hermite CurveLUT Editor */}
        <div className="p-3 flex flex-col gap-2 border-b lg:border-b-0 lg:border-r border-[var(--border-hairline)]">
          <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11px]">
            <div className="flex items-center gap-1">
              {(
                [
                  { id: 'torque', label: 'Engine Torque LUT' },
                  { id: 'steer', label: 'Steer Angle LUT' },
                  { id: 'pacejka', label: 'Pacejka Slip (Ref)' },
                ] as const
              ).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setTab(t.id)}
                  className={`px-2.5 py-1 rounded-xs border cursor-pointer ${
                    tab === t.id
                      ? 'bg-[var(--ink-primary)] text-zinc-950 border-[var(--ink-primary)] font-semibold'
                      : 'bg-[var(--surface-canvas)] border-[var(--border-hairline)] text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            {tab !== 'pacejka' && (
              <button
                type="button"
                onClick={() => {
                  if (tab === 'torque') commitTune({ ...cur, customTorquePoints: undefined });
                  else commitTune({ ...cur, customSteerPoints: undefined });
                }}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-xs bg-[var(--surface-canvas)] border border-[var(--border-hairline)] text-[var(--ink-muted)] hover:text-[var(--ink-primary)] font-mono text-[10px] cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" /> Reset Knots
              </button>
            )}
          </div>

          <svg
            ref={svgRef}
            viewBox={`0 0 ${PLOT_W} ${PLOT_H}`}
            onPointerMove={handleSvgPointerMove}
            onPointerUp={() => setDragKnotIdx(null)}
            onPointerLeave={() => setDragKnotIdx(null)}
            className="w-full h-auto rounded-xs border border-[var(--border-hairline)] bg-[#12141a] select-none touch-none"
          >
            {/* Technical Grid */}
            {[0, 0.25, 0.5, 0.75, 1.0].map((gx) => {
              const x = toSvgX(gx);
              return (
                <g key={`gx_${gx}`}>
                  <line x1={x} y1={PAD_T} x2={x} y2={PLOT_H - PAD_B} stroke="rgba(161,161,170,0.12)" strokeWidth={1} />
                  <text x={x} y={PLOT_H - 10} textAnchor="middle" fill="#8b909a" fontSize="10" fontFamily="IBM Plex Mono, monospace">
                    {tab === 'torque' ? `${Math.round(gx * 6500)}` : gx.toFixed(2)}
                  </text>
                </g>
              );
            })}
            {[0, 0.25, 0.5, 0.75, 1.0].map((gy) => {
              const y = toSvgY(gy);
              return (
                <g key={`gy_${gy}`}>
                  <line x1={PAD_L} y1={y} x2={PLOT_W - PAD_R} y2={y} stroke="rgba(161,161,170,0.12)" strokeWidth={1} />
                  <text x={PAD_L - 6} y={y + 3} textAnchor="end" fill="#8b909a" fontSize="10" fontFamily="IBM Plex Mono, monospace">
                    {gy.toFixed(2)}
                  </text>
                </g>
              );
            })}

            <text x={PAD_L + 6} y={PAD_T + 13} fill="#a1a6b3" fontSize="10" fontFamily="IBM Plex Mono, monospace">
              {tab === 'torque'
                ? `HERMITE 64-SAMPLE LUT · PEAK ${effHp} HP @ 6500 RPM`
                : tab === 'steer'
                  ? `SPEED-SENSITIVE STEER LUT · MAX LOCK ${effSteerDeg.toFixed(1)}°`
                  : `PACEJKA TIRE SLIP (LNG + LAT) · GRIP μ = ${effGrip.toFixed(2)}`}
            </text>

            {tab === 'torque' && (
              <>
                <polyline
                  fill="none"
                  stroke="rgba(148,163,184,0.35)"
                  strokeWidth={1.5}
                  strokeDasharray="4 3"
                  points={buildHermitePolyline(stockTorquePts)}
                />
                <polyline
                  fill="none"
                  stroke="#fbbf24"
                  strokeWidth={2.5}
                  points={buildHermitePolyline(torquePts)}
                />
                {torquePts.map((pt, idx) => {
                  const locked = idx === torquePts.length - 1;
                  return (
                    <circle
                      key={`tk_${idx}`}
                      cx={toSvgX(pt.x)}
                      cy={toSvgY(pt.y)}
                      r={locked ? 4 : 6}
                      fill={locked ? '#52525b' : '#fbbf24'}
                      stroke="#12141a"
                      strokeWidth={1.8}
                      className={locked ? 'cursor-not-allowed' : 'cursor-grab'}
                      onPointerDown={(e) => handleSvgPointerDown(idx, e)}
                    />
                  );
                })}
              </>
            )}

            {tab === 'steer' && (
              <>
                <polyline
                  fill="none"
                  stroke="rgba(148,163,184,0.35)"
                  strokeWidth={1.5}
                  strokeDasharray="4 3"
                  points={buildHermitePolyline(stockSteerPts)}
                />
                <polyline
                  fill="none"
                  stroke="#22d3ee"
                  strokeWidth={2.5}
                  points={buildHermitePolyline(steerPts)}
                />
                {steerPts.map((pt, idx) => (
                  <circle
                    key={`sk_${idx}`}
                    cx={toSvgX(pt.x)}
                    cy={toSvgY(pt.y)}
                    r={6}
                    fill="#22d3ee"
                    stroke="#12141a"
                    strokeWidth={1.8}
                    className="cursor-grab"
                    onPointerDown={(e) => handleSvgPointerDown(idx, e)}
                  />
                ))}
              </>
            )}

            {tab === 'pacejka' && (
              <>
                <polyline
                  fill="none"
                  stroke="#fbbf24"
                  strokeWidth={2.2}
                  points={buildHermitePolyline(PACEJKA_LNG_SLIP_CURVE.points, 96, Math.min(1.08, effGrip / 1.75))}
                />
                <polyline
                  fill="none"
                  stroke="#22d3ee"
                  strokeWidth={2.2}
                  points={buildHermitePolyline(PACEJKA_LAT_SLIP_CURVE.points, 96, Math.min(1.08, effGrip / 1.75))}
                />
                <text x={PLOT_W - PAD_R - 8} y={PAD_T + 14} textAnchor="end" fill="#fbbf24" fontSize="10" fontFamily="IBM Plex Mono, monospace">
                  — LNG TRACTION
                </text>
                <text x={PLOT_W - PAD_R - 8} y={PAD_T + 28} textAnchor="end" fill="#22d3ee" fontSize="10" fontFamily="IBM Plex Mono, monospace">
                  — LAT CORNERING
                </text>
              </>
            )}
          </svg>

          <div className="flex items-center justify-between text-[10px] font-mono text-[var(--ink-muted)]">
            <span>
              {tab === 'pacejka'
                ? 'Canonical KHR-3 Pacejka curves scaled by wheel tireGripFactor'
                : 'Drag Hermite knots directly · dashed line = KHR-3 stock reference'}
            </span>
            <span className="tabular-nums text-[var(--ink-primary)]">
              {effHp} hp · {DRIVETRAIN_SPLITS[fields.drivetrainIdx]!.label} · {effFinalDrive.toFixed(2)}:1 · μ {effGrip.toFixed(2)}
            </span>
          </div>
        </div>

        {/* Right: 4×2b Bitplane Matrix + Fine Calibration */}
        <div className="p-3.5 flex flex-col gap-2.5 text-[11px] bg-[var(--surface-canvas)]/45">
          <div>
            <div className="font-mono text-[10px] uppercase tracking-wider text-[var(--ink-muted)] mb-1">
              bits 0..1 · Torque Curve
            </div>
            <div className="grid grid-cols-2 gap-1">
              {TORQUE_CURVE_FAMILIES.map((f, idx) => (
                <button
                  key={f.label}
                  type="button"
                  onClick={() => setByteField({ torqueIdx: idx })}
                  className={`px-2 py-1 rounded-xs border text-left truncate cursor-pointer ${
                    fields.torqueIdx === idx && !cur.customTorquePoints
                      ? 'bg-amber-400/20 border-amber-400/60 text-amber-200 font-semibold'
                      : 'bg-[var(--surface-dock)] border-[var(--border-hairline)] text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <div className="font-mono text-[10px] uppercase tracking-wider text-[var(--ink-muted)] mb-1">
              bits 2..3 · Steer Lock Curve
            </div>
            <div className="grid grid-cols-2 gap-1">
              {STEER_CURVE_FAMILIES.map((f, idx) => (
                <button
                  key={f.label}
                  type="button"
                  onClick={() => setByteField({ steerIdx: idx })}
                  className={`px-2 py-1 rounded-xs border text-left truncate cursor-pointer ${
                    fields.steerIdx === idx && !cur.customSteerPoints
                      ? 'bg-cyan-500/20 border-cyan-400/60 text-cyan-200 font-semibold'
                      : 'bg-[var(--surface-dock)] border-[var(--border-hairline)] text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <div className="font-mono text-[10px] uppercase tracking-wider text-[var(--ink-muted)] mb-1">
              bits 4..5 · Drivetrain Split
            </div>
            <div className="grid grid-cols-2 gap-1">
              {DRIVETRAIN_SPLITS.map((d, idx) => (
                <button
                  key={d.label}
                  type="button"
                  onClick={() => setByteField({ drivetrainIdx: idx })}
                  className={`px-2 py-1 rounded-xs border text-left truncate cursor-pointer ${
                    fields.drivetrainIdx === idx
                      ? 'bg-emerald-500/20 border-emerald-400/60 text-emerald-200 font-semibold'
                      : 'bg-[var(--surface-dock)] border-[var(--border-hairline)] text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  {d.label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <div className="font-mono text-[10px] uppercase tracking-wider text-[var(--ink-muted)] mb-1">
              bits 6..7 · Tire &amp; Final Drive
            </div>
            <div className="grid grid-cols-2 gap-1">
              {GRIP_GEARING_CLASSES.map((g, idx) => (
                <button
                  key={g.label}
                  type="button"
                  onClick={() =>
                    commitTune({
                      ...cur,
                      tuneByte: packTuneByte({ ...fields, gripIdx: idx }),
                      hpMultiplier: undefined,
                      gripOverride: undefined,
                      finalDriveOverride: undefined,
                      maxSteerDegOverride: undefined,
                    })
                  }
                  className={`px-2 py-1 rounded-xs border text-left truncate cursor-pointer ${
                    fields.gripIdx === idx
                      ? 'bg-[var(--ink-primary)] text-zinc-950 border-[var(--ink-primary)] font-semibold'
                      : 'bg-[var(--surface-dock)] border-[var(--border-hairline)] text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  {g.label}
                </button>
              ))}
            </div>
          </div>

          {/* Fine Sliders */}
          <div className="pt-1.5 border-t border-[var(--border-hairline)] grid grid-cols-2 gap-2 font-mono text-[10px]">
            <label className="flex flex-col gap-0.5">
              <div className="flex justify-between">
                <span className="text-[var(--ink-muted)]">Power</span>
                <span className="text-[var(--ink-primary)] tabular-nums">{effHp} hp</span>
              </div>
              <input
                type="range"
                min={0.6}
                max={2.0}
                step={0.05}
                value={effHpMult}
                onChange={(e) => commitTune({ ...cur, hpMultiplier: Number(e.target.value) })}
                className="accent-amber-400"
              />
            </label>

            <label className="flex flex-col gap-0.5">
              <div className="flex justify-between">
                <span className="text-[var(--ink-muted)]">Tire μ</span>
                <span className="text-[var(--ink-primary)] tabular-nums">{effGrip.toFixed(2)}</span>
              </div>
              <input
                type="range"
                min={0.8}
                max={2.4}
                step={0.04}
                value={effGrip}
                onChange={(e) => commitTune({ ...cur, gripOverride: Number(e.target.value) })}
                className="accent-cyan-400"
              />
            </label>

            <label className="flex flex-col gap-0.5">
              <div className="flex justify-between">
                <span className="text-[var(--ink-muted)]">Final Drive</span>
                <span className="text-[var(--ink-primary)] tabular-nums">{effFinalDrive.toFixed(2)}:1</span>
              </div>
              <input
                type="range"
                min={2.6}
                max={5.2}
                step={0.05}
                value={effFinalDrive}
                onChange={(e) => commitTune({ ...cur, finalDriveOverride: Number(e.target.value) })}
                className="accent-amber-400"
              />
            </label>

            <label className="flex flex-col gap-0.5">
              <div className="flex justify-between">
                <span className="text-[var(--ink-muted)]">Max Steer</span>
                <span className="text-[var(--ink-primary)] tabular-nums">{effSteerDeg.toFixed(1)}°</span>
              </div>
              <input
                type="range"
                min={20}
                max={48}
                step={0.5}
                value={effSteerDeg}
                onChange={(e) => commitTune({ ...cur, maxSteerDegOverride: Number(e.target.value) })}
                className="accent-cyan-400"
              />
            </label>
          </div>

          <div className="mt-auto pt-2 border-t border-[var(--border-hairline)] flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => onChangeTune(undefined)}
              className="inline-flex items-center justify-center gap-1 py-1.5 px-2.5 rounded-xs bg-[var(--surface-dock)] border border-[var(--border-hairline)] text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer"
              title="Reset to KHR-3 stock curves (0x00)"
            >
              <RotateCcw className="w-3 h-3" /> Stock
            </button>
            {onTestDrive && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onTestDrive();
                }}
                className="flex-1 inline-flex items-center justify-center gap-1.5 py-1.5 px-3 rounded-xs bg-[var(--accent-valid)] hover:opacity-90 text-zinc-950 font-semibold cursor-pointer"
              >
                <Play className="w-3.5 h-3.5" /> Drive Tuned Rig
              </button>
            )}
          </div>
        </div>
      </div>
    </dialog>
  );
};
