import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Download, Plus, Trash2, X } from 'lucide-react';
import type { CustomShapePartSpec, ShapeExtrudePlaneId, VehicleSemanticRole } from '../engine/vehicleSpecs';
import { filletPolygon2D } from '../engine/shapeCad';

export interface CadShapeModalProps {
  open: boolean;
  initialSpec: CustomShapePartSpec | null;
  onClose: () => void;
  onApply: (spec: CustomShapePartSpec) => void;
  onExportGlb: (spec: CustomShapePartSpec) => void;
  onClearAll: () => void;
  activeCount: number;
}

interface ShapePresetBlueprint {
  label: string;
  name: string;
  plane: ShapeExtrudePlaneId;
  thicknessCm: number;
  bevelMm: number;
  cornerRadiusMm?: number;
  bendAngleDeg?: number;
  bendOffsetCm?: number;
  bendAxis?: 'u' | 'v';
  mirrorX: boolean;
  position: [number, number, number];
  colorHex: string;
  role: VehicleSemanticRole;
  outer: [number, number][];
  holes: [number, number][][];
}

const SHAPE_PRESETS: ShapePresetBlueprint[] = [
  {
    label: 'GT Wing Endplate',
    name: 'gt_endplate',
    plane: 'side-zy',
    thicknessCm: 3,
    bevelMm: 4,
    mirrorX: true,
    position: [0.84, 1.48, -2.02],
    colorHex: '#38bdf8',
    role: 'static_part',
    outer: [
      [-0.28, -0.14],
      [0.24, -0.06],
      [0.3, 0.16],
      [-0.18, 0.22],
      [-0.32, 0.04],
    ],
    holes: [
      [
        [-0.14, -0.04],
        [0.12, 0.0],
        [0.14, 0.1],
        [-0.1, 0.12],
      ],
    ],
  },
  {
    label: 'Baja Bullbar',
    name: 'baja_bullbar',
    plane: 'front-xy',
    thicknessCm: 8,
    bevelMm: 8,
    mirrorX: false,
    position: [0, 0.72, 2.38],
    colorHex: '#f59e0b',
    role: 'bumper',
    outer: [
      [-0.64, -0.2],
      [0.64, -0.2],
      [0.52, 0.24],
      [-0.52, 0.24],
    ],
    holes: [
      [
        [-0.44, -0.08],
        [0.44, -0.08],
        [0.36, 0.14],
        [-0.36, 0.14],
      ],
    ],
  },
  {
    label: 'Roof Cargo Basket',
    name: 'roof_basket',
    plane: 'top-xz',
    thicknessCm: 9,
    bevelMm: 6,
    mirrorX: false,
    position: [0, 1.66, -0.12],
    colorHex: '#10b981',
    role: 'static_part',
    outer: [
      [-0.54, -0.46],
      [0.54, -0.46],
      [0.48, 0.46],
      [-0.48, 0.46],
    ],
    holes: [
      [
        [-0.4, -0.34],
        [0.4, -0.34],
        [0.36, 0.34],
        [-0.36, 0.34],
      ],
    ],
  },
  {
    label: 'Louvre Side Scoop',
    name: 'side_scoop',
    plane: 'side-zy',
    thicknessCm: 9,
    bevelMm: 5,
    mirrorX: true,
    position: [0.9, 1.04, -0.68],
    colorHex: '#f43f5e',
    role: 'static_part',
    outer: [
      [-0.34, -0.12],
      [0.28, -0.12],
      [0.18, 0.14],
      [-0.3, 0.12],
    ],
    holes: [
      [
        [-0.22, -0.05],
        [0.14, -0.05],
        [0.08, 0.06],
        [-0.2, 0.05],
      ],
    ],
  },
  {
    label: 'Dorsal Aero Fin',
    name: 'dorsal_fin',
    plane: 'side-zy',
    thicknessCm: 4,
    bevelMm: 5,
    mirrorX: false,
    position: [0, 1.72, -1.25],
    colorHex: '#22d3ee',
    role: 'static_part',
    outer: [
      [-0.46, -0.16],
      [0.44, -0.16],
      [0.08, 0.28],
      [-0.42, 0.26],
    ],
    holes: [
      [
        [-0.3, -0.06],
        [0.08, -0.06],
        [-0.08, 0.14],
        [-0.28, 0.14],
      ],
    ],
  },
  {
    label: 'Bent Skidplate 38°',
    name: 'bent_skidplate',
    plane: 'top-xz',
    thicknessCm: 2,
    bevelMm: 3,
    cornerRadiusMm: 28,
    bendAngleDeg: 38,
    bendOffsetCm: -4,
    bendAxis: 'v',
    mirrorX: false,
    position: [0, 0.31, 2.18],
    colorHex: '#eab308',
    role: 'bumper',
    outer: [
      [-0.56, -0.34],
      [0.56, -0.34],
      [0.44, 0.34],
      [-0.44, 0.34],
    ],
    holes: [
      [
        [-0.28, -0.08],
        [0.28, -0.08],
        [0.24, 0.16],
        [-0.24, 0.16],
      ],
    ],
  },
  {
    label: 'Brake-Bent Canard',
    name: 'bent_canard',
    plane: 'top-xz',
    thicknessCm: 2,
    bevelMm: 2,
    cornerRadiusMm: 18,
    bendAngleDeg: 52,
    bendOffsetCm: 8,
    bendAxis: 'u',
    mirrorX: true,
    position: [0.84, 0.56, 2.16],
    colorHex: '#38bdf8',
    role: 'static_part',
    outer: [
      [-0.18, -0.22],
      [0.26, -0.14],
      [0.24, 0.2],
      [-0.14, 0.18],
    ],
    holes: [],
  },
];

const COLOR_SWATCHES = ['#38bdf8', '#f59e0b', '#f43f5e', '#34d399', '#eab308', '#e4e4e7', '#27272a'];

const VIEW_U_MIN = -0.75;
const VIEW_U_MAX = 0.75;
const VIEW_V_MIN = -0.52;
const VIEW_V_MAX = 0.52;

const PLANE_LABELS: Record<ShapeExtrudePlaneId, { label: string; uLabel: string; vLabel: string }> = {
  'side-zy': { label: 'Side (Z-Y)', uLabel: '+Z Forward →', vLabel: '+Y Up' },
  'front-xy': { label: 'Front (X-Y)', uLabel: '+X Left →', vLabel: '+Y Up' },
  'top-xz': { label: 'Top (X-Z)', uLabel: '+X Left →', vLabel: '-Z Rear ↑' },
};

export const CadShapeModal: React.FC<CadShapeModalProps> = ({
  open,
  initialSpec,
  onClose,
  onApply,
  onExportGlb,
  onClearAll,
  activeCount,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const seed = initialSpec ?? {
    id: 'preset_0',
    name: SHAPE_PRESETS[0].name,
    plane: SHAPE_PRESETS[0].plane,
    outer: SHAPE_PRESETS[0].outer,
    holes: SHAPE_PRESETS[0].holes,
    thicknessM: SHAPE_PRESETS[0].thicknessCm / 100,
    bevelM: SHAPE_PRESETS[0].bevelMm / 1000,
    mirrorX: SHAPE_PRESETS[0].mirrorX,
    position: SHAPE_PRESETS[0].position,
    colorHex: SHAPE_PRESETS[0].colorHex,
    role: SHAPE_PRESETS[0].role,
  };

  const [name, setName] = useState(seed.name);
  const [plane, setPlane] = useState<ShapeExtrudePlaneId>(seed.plane);
  const [outer, setOuter] = useState<[number, number][]>(seed.outer);
  const [holes, setHoles] = useState<[number, number][][]>(seed.holes);
  const [editTarget, setEditTarget] = useState<'outer' | 'hole'>('outer');
  const [thicknessCm, setThicknessCm] = useState(Math.round(seed.thicknessM * 100));
  const [bevelMm, setBevelMm] = useState(Math.round(seed.bevelM * 1000));
  const [cornerRadiusMm, setCornerRadiusMm] = useState(Math.round((seed.cornerRadiusM ?? 0) * 1000));
  const [bendAngleDeg, setBendAngleDeg] = useState(Math.round(seed.bendAngleDeg ?? 0));
  const [bendOffsetCm, setBendOffsetCm] = useState(Math.round((seed.bendOffsetM ?? 0) * 100));
  const [bendAxis, setBendAxis] = useState<'u' | 'v'>(seed.bendAxis ?? 'u');
  const [mirrorX, setMirrorX] = useState(seed.mirrorX);
  const [pos, setPos] = useState<[number, number, number]>(seed.position);
  const [colorHex, setColorHex] = useState(seed.colorHex);
  const [role, setRole] = useState<VehicleSemanticRole>(seed.role);
  const [snapCm, setSnapCm] = useState<number>(2);
  const [draggingIdx, setDraggingIdx] = useState<{ target: 'outer' | 'hole'; idx: number } | null>(null);

  useEffect(() => {
    if (!open || !initialSpec) return;
    setName(initialSpec.name);
    setPlane(initialSpec.plane);
    setOuter(initialSpec.outer);
    setHoles(initialSpec.holes);
    setThicknessCm(Math.round(initialSpec.thicknessM * 100));
    setBevelMm(Math.round(initialSpec.bevelM * 1000));
    setCornerRadiusMm(Math.round((initialSpec.cornerRadiusM ?? 0) * 1000));
    setBendAngleDeg(Math.round(initialSpec.bendAngleDeg ?? 0));
    setBendOffsetCm(Math.round((initialSpec.bendOffsetM ?? 0) * 100));
    setBendAxis(initialSpec.bendAxis ?? 'u');
    setMirrorX(initialSpec.mirrorX);
    setPos(initialSpec.position);
    setColorHex(initialSpec.colorHex);
    setRole(initialSpec.role);
  }, [open, initialSpec]);

  const metersToCanvas = useCallback((u: number, v: number, w: number, h: number): [number, number] => {
    const px = ((u - VIEW_U_MIN) / (VIEW_U_MAX - VIEW_U_MIN)) * w;
    const py = ((VIEW_V_MAX - v) / (VIEW_V_MAX - VIEW_V_MIN)) * h;
    return [px, py];
  }, []);

  const canvasToMeters = useCallback(
    (px: number, py: number, w: number, h: number): [number, number] => {
      let u = VIEW_U_MIN + (px / w) * (VIEW_U_MAX - VIEW_U_MIN);
      let v = VIEW_V_MAX - (py / h) * (VIEW_V_MAX - VIEW_V_MIN);
      if (snapCm > 0) {
        const step = snapCm / 100;
        u = Math.round(u / step) * step;
        v = Math.round(v / step) * step;
      }
      return [Number(u.toFixed(3)), Number(v.toFixed(3))];
    },
    [snapCm]
  );

  const buildSpec = useCallback((): CustomShapePartSpec => {
    return {
      id: initialSpec?.id ?? `shape_${Date.now()}`,
      name: name.trim() || 'custom_shape',
      plane,
      outer,
      holes: holes.filter((h) => h.length >= 3),
      thicknessM: Math.max(0.01, thicknessCm / 100),
      bevelM: Math.max(0, bevelMm / 1000),
      ...(cornerRadiusMm > 0 ? { cornerRadiusM: cornerRadiusMm / 1000 } : {}),
      ...(Math.abs(bendAngleDeg) >= 1
        ? {
            bendAngleDeg,
            bendOffsetM: bendOffsetCm / 100,
            bendAxis,
          }
        : {}),
      mirrorX,
      position: pos,
      colorHex,
      role,
    };
  }, [initialSpec, name, plane, outer, holes, thicknessCm, bevelMm, cornerRadiusMm, bendAngleDeg, bendOffsetCm, bendAxis, mirrorX, pos, colorHex, role]);

  useEffect(() => {
    if (!open) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.fillStyle = '#141720';
    ctx.fillRect(0, 0, w, h);

    for (let uCm = -75; uCm <= 75; uCm += 5) {
      const [px] = metersToCanvas(uCm / 100, 0, w, h);
      ctx.strokeStyle =
        uCm === 0 ? 'rgba(56, 189, 248, 0.48)' : uCm % 25 === 0 ? 'rgba(161, 161, 170, 0.18)' : 'rgba(161, 161, 170, 0.06)';
      ctx.lineWidth = uCm === 0 ? 1.5 : 1;
      ctx.beginPath();
      ctx.moveTo(px, 0);
      ctx.lineTo(px, h);
      ctx.stroke();
    }

    for (let vCm = -50; vCm <= 50; vCm += 5) {
      const [, py] = metersToCanvas(0, vCm / 100, w, h);
      ctx.strokeStyle =
        vCm === 0 ? 'rgba(56, 189, 248, 0.48)' : vCm % 25 === 0 ? 'rgba(161, 161, 170, 0.18)' : 'rgba(161, 161, 170, 0.06)';
      ctx.lineWidth = vCm === 0 ? 1.5 : 1;
      ctx.beginPath();
      ctx.moveTo(0, py);
      ctx.lineTo(w, py);
      ctx.stroke();
    }

    const pInfo = PLANE_LABELS[plane];
    ctx.fillStyle = 'rgba(212, 212, 216, 0.8)';
    ctx.font = '11px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillText(pInfo.uLabel, w - 108, 18);
    ctx.fillText(`${pInfo.vLabel} (5cm grid)`, 10, 18);

    const previewOuter =
      cornerRadiusMm > 0 && outer.length >= 3
        ? filletPolygon2D(outer, cornerRadiusMm / 1000, 4)
        : outer;
    if (previewOuter.length >= 2) {
      ctx.beginPath();
      previewOuter.forEach(([u, v], idx) => {
        const [px, py] = metersToCanvas(u, v, w, h);
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      if (previewOuter.length >= 3) {
        ctx.closePath();
        ctx.fillStyle = `${colorHex}33`;
        ctx.fill();
      }
      ctx.strokeStyle = colorHex;
      ctx.lineWidth = 2.2;
      ctx.stroke();
    }

    if (Math.abs(bendAngleDeg) >= 1) {
      const bCoord = bendOffsetCm / 100;
      ctx.save();
      ctx.strokeStyle = '#34d399';
      ctx.lineWidth = 1.8;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      if (bendAxis === 'u') {
        const [bx] = metersToCanvas(bCoord, 0, w, h);
        ctx.moveTo(bx, 0);
        ctx.lineTo(bx, h);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = '#34d399';
        ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.fillText(`BRAKE ${bendAngleDeg > 0 ? '+' : ''}${bendAngleDeg}° →`, bx + 5, h - 10);
      } else {
        const [, by] = metersToCanvas(0, bCoord, w, h);
        ctx.moveTo(0, by);
        ctx.lineTo(w, by);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = '#34d399';
        ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.fillText(`BRAKE ${bendAngleDeg > 0 ? '+' : ''}${bendAngleDeg}° ↑`, 10, by - 6);
      }
      ctx.restore();
    }

    const hole = holes[0] ?? [];
    if (hole.length >= 2) {
      ctx.beginPath();
      hole.forEach(([u, v], idx) => {
        const [px, py] = metersToCanvas(u, v, w, h);
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      if (hole.length >= 3) {
        ctx.closePath();
        ctx.fillStyle = 'rgba(9, 9, 11, 0.94)';
        ctx.fill();
      }
      ctx.strokeStyle = '#f59e0b';
      ctx.lineWidth = 2;
      ctx.setLineDash([5, 3]);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    const drawNodes = (pts: [number, number][], dotColor: string, active: boolean) => {
      pts.forEach(([u, v], idx) => {
        const [px, py] = metersToCanvas(u, v, w, h);
        ctx.beginPath();
        ctx.arc(px, py, active ? 5.5 : 4, 0, Math.PI * 2);
        ctx.fillStyle = dotColor;
        ctx.fill();
        ctx.strokeStyle = '#141720';
        ctx.lineWidth = 1.5;
        ctx.stroke();
        if (active) {
          ctx.fillStyle = '#e4e4e7';
          ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
          ctx.fillText(`${idx}`, px + 7, py - 5);
        }
      });
    };

    drawNodes(outer, '#38bdf8', editTarget === 'outer');
    drawNodes(hole, '#f59e0b', editTarget === 'hole');
  }, [open, outer, holes, editTarget, plane, colorHex, cornerRadiusMm, bendAngleDeg, bendOffsetCm, bendAxis, metersToCanvas]);

  const getPointerCoords = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return [
      ((e.clientX - rect.left) * e.currentTarget.width) / rect.width,
      ((e.clientY - rect.top) * e.currentTarget.height) / rect.height,
    ] as const;
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const [px, py] = getPointerCoords(e);
    const activePts = editTarget === 'outer' ? outer : (holes[0] ?? []);

    for (let i = 0; i < activePts.length; i++) {
      const [vx, vy] = metersToCanvas(activePts[i][0], activePts[i][1], canvas.width, canvas.height);
      if (Math.hypot(px - vx, py - vy) <= 12) {
        if (e.button === 2 || e.altKey) {
          const next = activePts.filter((_, k) => k !== i);
          if (editTarget === 'outer') setOuter(next);
          else setHoles(next.length > 0 ? [next] : []);
          return;
        }
        setDraggingIdx({ target: editTarget, idx: i });
        e.currentTarget.setPointerCapture(e.pointerId);
        return;
      }
    }

    if (e.button === 2) return;
    const pt = canvasToMeters(px, py, canvas.width, canvas.height);
    if (editTarget === 'outer') setOuter((prev) => [...prev, pt]);
    else setHoles((prev) => [[...(prev[0] ?? []), pt]]);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!draggingIdx || !canvasRef.current) return;
    const [px, py] = getPointerCoords(e);
    const pt = canvasToMeters(px, py, canvasRef.current.width, canvasRef.current.height);
    if (draggingIdx.target === 'outer') {
      setOuter((prev) => prev.map((v, i) => (i === draggingIdx.idx ? pt : v)));
    } else {
      setHoles((prev) => [(prev[0] ?? []).map((v, i) => (i === draggingIdx.idx ? pt : v))]);
    }
  };

  const loadPreset = (p: ShapePresetBlueprint) => {
    setName(p.name);
    setPlane(p.plane);
    setOuter(p.outer);
    setHoles(p.holes);
    setThicknessCm(p.thicknessCm);
    setBevelMm(p.bevelMm);
    setCornerRadiusMm(p.cornerRadiusMm ?? 0);
    setBendAngleDeg(p.bendAngleDeg ?? 0);
    setBendOffsetCm(p.bendOffsetCm ?? 0);
    setBendAxis(p.bendAxis ?? 'u');
    setMirrorX(p.mirrorX);
    setPos(p.position);
    setColorHex(p.colorHex);
    setRole(p.role);
    setEditTarget('outer');
  };

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    else if (!open && dialog.open) dialog.close();
  }, [open]);

  if (!open) return null;

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="shape-cad-title"
      onClose={onClose}
      className="m-auto w-[min(58rem,calc(100vw-1.5rem))] max-h-[92dvh] rounded-sm border border-[var(--border-hairline)] bg-[var(--surface-dock)] text-[var(--ink-primary)] backdrop:bg-[var(--surface-canvas)]/80 p-0 overflow-hidden"
    >
      <div className="flex items-center justify-between px-4 py-2.5 border-b border-zinc-800/90 bg-zinc-950">
        <div className="flex items-baseline gap-2.5">
          <h2 id="shape-cad-title" className="text-xs font-semibold text-zinc-100">
            2D THREE.Shape + Cutout Hole Extruder
          </h2>
          <span className="text-[11px] font-mono text-zinc-400 hidden sm:inline">
            Click to add/drag vertices · Alt/Right-click vertex to delete
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close Shape CAD"
          className="p-1 text-zinc-400 hover:text-white bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 rounded cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-[1fr_290px] max-h-[calc(92dvh-44px)] overflow-y-auto">
        <div className="p-3 flex flex-col gap-2 border-b lg:border-b-0 lg:border-r border-zinc-800/80">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setEditTarget('outer')}
                className={`px-2.5 py-1 rounded border cursor-pointer ${
                  editTarget === 'outer'
                    ? 'bg-sky-400 text-zinc-950 border-sky-300 font-semibold'
                    : 'bg-zinc-900 border-zinc-800 text-zinc-300 hover:text-white'
                }`}
              >
                Outer Contour ({outer.length})
              </button>
              <button
                type="button"
                onClick={() => setEditTarget('hole')}
                className={`px-2.5 py-1 rounded border cursor-pointer ${
                  editTarget === 'hole'
                    ? 'bg-amber-400 text-zinc-950 border-amber-300 font-semibold'
                    : 'bg-zinc-900 border-zinc-800 text-zinc-300 hover:text-white'
                }`}
              >
                THREE.Path Hole ({(holes[0] ?? []).length})
              </button>
            </div>

            <div className="flex items-center gap-1">
              <span className="font-mono text-zinc-400">Snap</span>
              {[0, 2, 5].map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => setSnapCm(s)}
                  className={`px-2 py-0.5 font-mono rounded border cursor-pointer ${
                    snapCm === s ? 'bg-zinc-800 border-zinc-500 text-zinc-100' : 'bg-zinc-900 border-zinc-800 text-zinc-400'
                  }`}
                >
                  {s === 0 ? 'Off' : `${s}cm`}
                </button>
              ))}
              <button
                type="button"
                onClick={() => {
                  if (editTarget === 'outer') setOuter([]);
                  else setHoles([]);
                }}
                className="inline-flex items-center gap-1 px-2 py-0.5 text-zinc-300 hover:text-white bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 rounded cursor-pointer"
              >
                <Trash2 className="w-3 h-3" /> Clear Loop
              </button>
            </div>
          </div>

          <canvas
            ref={canvasRef}
            width={640}
            height={440}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={() => setDraggingIdx(null)}
            onContextMenu={(e) => e.preventDefault()}
            className="w-full h-auto rounded-lg border border-zinc-800 cursor-crosshair touch-none"
          />
        </div>

        <div className="p-3.5 flex flex-col gap-2.5 text-[11px] bg-zinc-950/60">
          <div>
            <div className="text-zinc-400 font-medium mb-1">Blueprints</div>
            <div className="grid grid-cols-2 gap-1">
              {SHAPE_PRESETS.map((p) => (
                <button
                  key={p.label}
                  type="button"
                  onClick={() => loadPreset(p)}
                  className="px-2 py-1 text-left bg-zinc-900 hover:bg-zinc-800 text-zinc-200 border border-zinc-800 rounded truncate cursor-pointer"
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <label className="flex flex-col gap-0.5">
              <span className="text-zinc-400">Part Name</span>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="px-2 py-1 font-mono bg-zinc-900 border border-zinc-800 rounded text-zinc-100"
              />
            </label>
            <label className="flex flex-col gap-0.5">
              <span className="text-zinc-400">KHR Role</span>
              <select
                value={role}
                onChange={(e) => setRole(e.target.value as VehicleSemanticRole)}
                className="px-1.5 py-1 bg-zinc-900 border border-zinc-800 rounded text-zinc-100"
              >
                <option value="static_part">Static Body Part</option>
                <option value="bumper">Breakaway Bumper</option>
                <option value="hood">Revolute Hood</option>
                <option value="trunk">Revolute Wing/Trunk</option>
                <option value="glass">Tinted Glass</option>
              </select>
            </label>
          </div>

          <div>
            <div className="text-zinc-400 mb-1">Extrusion Plane</div>
            <div className="grid grid-cols-3 gap-1">
              {(Object.keys(PLANE_LABELS) as ShapeExtrudePlaneId[]).map((pid) => (
                <button
                  key={pid}
                  type="button"
                  onClick={() => setPlane(pid)}
                  className={`px-1.5 py-1 rounded border text-center cursor-pointer ${
                    plane === pid ? 'bg-zinc-100 text-zinc-950 border-white font-semibold' : 'bg-zinc-900 border-zinc-800 text-zinc-300'
                  }`}
                >
                  {PLANE_LABELS[pid].label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2">
            <label className="flex flex-col gap-0.5">
              <div className="flex justify-between">
                <span className="text-zinc-400">Depth</span>
                <span className="font-mono text-zinc-200 tabular-nums">{thicknessCm}cm</span>
              </div>
              <input
                type="range"
                min={1}
                max={60}
                step={1}
                value={thicknessCm}
                onChange={(e) => setThicknessCm(Number(e.target.value))}
                className="accent-amber-400"
              />
            </label>
            <label className="flex flex-col gap-0.5">
              <div className="flex justify-between">
                <span className="text-zinc-400">Bevel</span>
                <span className="font-mono text-zinc-200 tabular-nums">{bevelMm}mm</span>
              </div>
              <input
                type="range"
                min={0}
                max={20}
                step={1}
                value={bevelMm}
                onChange={(e) => setBevelMm(Number(e.target.value))}
                className="accent-amber-400"
              />
            </label>
            <label className="flex flex-col gap-0.5">
              <div className="flex justify-between">
                <span className="text-zinc-400">Fillet</span>
                <span className="font-mono text-sky-300 tabular-nums">{cornerRadiusMm}mm</span>
              </div>
              <input
                type="range"
                min={0}
                max={120}
                step={2}
                value={cornerRadiusMm}
                onChange={(e) => setCornerRadiusMm(Number(e.target.value))}
                className="accent-sky-400"
              />
            </label>
          </div>

          <div className="p-2 rounded border border-zinc-800/90 bg-zinc-900/50 flex flex-col gap-1.5">
            <div className="flex items-center justify-between">
              <span className="text-zinc-300 font-medium">Sheet-Metal Brake Bend</span>
              <div className="inline-flex items-center gap-1 font-mono text-[10px]">
                {(['u', 'v'] as const).map((ax) => (
                  <button
                    key={ax}
                    type="button"
                    onClick={() => setBendAxis(ax)}
                    className={`px-1.5 py-0.5 rounded border cursor-pointer ${
                      bendAxis === ax
                        ? 'bg-emerald-500/20 border-emerald-400/60 text-emerald-200 font-semibold'
                        : 'bg-zinc-900 border-zinc-800 text-zinc-400'
                    }`}
                  >
                    Axis {ax.toUpperCase()}
                  </button>
                ))}
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <label className="flex flex-col gap-0.5">
                <div className="flex justify-between">
                  <span className="text-zinc-400">Bend Angle</span>
                  <span className="font-mono text-emerald-300 tabular-nums">{bendAngleDeg}°</span>
                </div>
                <input
                  type="range"
                  min={-90}
                  max={90}
                  step={2}
                  value={bendAngleDeg}
                  onChange={(e) => setBendAngleDeg(Number(e.target.value))}
                  className="accent-emerald-400"
                />
              </label>
              <label className="flex flex-col gap-0.5">
                <div className="flex justify-between">
                  <span className="text-zinc-400">Brake Line</span>
                  <span className="font-mono text-zinc-200 tabular-nums">{bendOffsetCm}cm</span>
                </div>
                <input
                  type="range"
                  min={-40}
                  max={40}
                  step={2}
                  value={bendOffsetCm}
                  onChange={(e) => setBendOffsetCm(Number(e.target.value))}
                  className="accent-emerald-400"
                />
              </label>
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between mb-1">
              <span className="text-zinc-400">Anchor X / Y / Z (m)</span>
              <label className="inline-flex items-center gap-1 text-zinc-300 cursor-pointer">
                <input type="checkbox" checked={mirrorX} onChange={(e) => setMirrorX(e.target.checked)} className="accent-sky-400" />
                Mirror ±X
              </label>
            </div>
            <div className="grid grid-cols-3 gap-1.5 font-mono">
              {(['X', 'Y', 'Z'] as const).map((ax, i) => (
                <label key={ax} className="flex items-center gap-1 bg-zinc-900 border border-zinc-800 rounded px-1.5 py-0.5">
                  <span className="text-zinc-500">{ax}</span>
                  <input
                    type="number"
                    step={0.05}
                    value={pos[i]}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      if (!Number.isFinite(v)) return;
                      setPos((prev) => prev.map((x, k) => (k === i ? v : x)) as [number, number, number]);
                    }}
                    className="w-full bg-transparent text-zinc-100 focus:outline-none"
                  />
                </label>
              ))}
            </div>
          </div>

          <div className="flex items-center justify-between">
            <span className="text-zinc-400">Color</span>
            <div className="flex items-center gap-1">
              {COLOR_SWATCHES.map((hex) => (
                <button
                  key={hex}
                  type="button"
                  onClick={() => setColorHex(hex)}
                  style={{ backgroundColor: hex }}
                  className={`w-4 h-4 rounded-full border cursor-pointer ${colorHex === hex ? 'border-white scale-110' : 'border-zinc-700'}`}
                />
              ))}
            </div>
          </div>

          <div className="mt-auto pt-2.5 border-t border-zinc-800 flex flex-col gap-1.5">
            <button
              type="button"
              disabled={outer.length < 3}
              onClick={() => {
                onApply(buildSpec());
                onClose();
              }}
              className="w-full inline-flex items-center justify-center gap-1.5 py-2 px-3 rounded-md bg-amber-400 hover:bg-amber-300 disabled:opacity-40 text-zinc-950 font-semibold cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" /> Extrude onto Craft
            </button>
            <div className="flex gap-1.5">
              <button
                type="button"
                disabled={outer.length < 3}
                onClick={() => onExportGlb(buildSpec())}
                className="flex-1 inline-flex items-center justify-center gap-1 py-1.5 px-2.5 rounded-md bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-200 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" /> Export Part .glb
              </button>
              {activeCount > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    onClearAll();
                    onClose();
                  }}
                  className="inline-flex items-center justify-center gap-1 py-1.5 px-2.5 rounded-md bg-rose-950/60 hover:bg-rose-900/70 border border-rose-500/40 text-rose-200 cursor-pointer"
                >
                  Clear ({activeCount})
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </dialog>
  );
};
