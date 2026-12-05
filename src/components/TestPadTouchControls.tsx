import React from 'react';
import { Crosshair, DoorOpen, RotateCcw, Square } from 'lucide-react';
import { Joystick, VirtualButton } from '@pinkaphant/ecctrl/input';
import type { TestPadButton } from './TestPadSceneLayer';

export interface TestPadTouchControlsProps {
  doorsOpen: boolean;
  windowsOpen: boolean;
  onToggleDoors: () => void;
  onToggleWindows: () => void;
  onFireSlug: () => void;
  onResetPad: () => void;
}

const holdButtons: { id: TestPadButton; label: string }[] = [
  { id: 'brake', label: 'Brake' },
  { id: 'boost', label: 'Boost' },
];

const actionBtn = 'min-w-[44px] min-h-[44px] px-2.5 rounded-sm border text-[11px] font-semibold flex items-center justify-center gap-1 select-none touch-none active:scale-95 pointer-events-auto cursor-pointer';
const relative: React.CSSProperties = { position: 'relative', left: 'auto', right: 'auto', bottom: 'auto', top: 'auto' };

export const TestPadTouchControls: React.FC<TestPadTouchControlsProps> = ({ doorsOpen, windowsOpen, onToggleDoors, onToggleWindows, onFireSlug, onResetPad }) => (
  <div className="absolute inset-0 z-10 pointer-events-none select-none">
    <div className="pointer-events-auto absolute bottom-[max(0.5rem,env(safe-area-inset-bottom))] left-[max(0.75rem,env(safe-area-inset-left))]">
      <Joystick joystickWrapperStyle={relative} />
    </div>
    <div className="absolute bottom-[max(0.5rem,env(safe-area-inset-bottom))] right-[max(0.75rem,env(safe-area-inset-right))] flex flex-col items-end gap-1.5">
      <div className="flex items-center gap-1.5">
        <button type="button" onClick={onToggleDoors} className={`${actionBtn} ${doorsOpen ? 'bg-[var(--accent-signal)] text-zinc-950 border-amber-300' : 'bg-[var(--surface-dock)]/90 border-[var(--border-hairline)] text-[var(--ink-primary)]'}`}><DoorOpen className="w-3.5 h-3.5" /> Doors</button>
        <button type="button" onClick={onToggleWindows} className={`${actionBtn} ${windowsOpen ? 'bg-[var(--accent-signal)] text-zinc-950 border-amber-300' : 'bg-[var(--surface-dock)]/90 border-[var(--border-hairline)] text-[var(--ink-primary)]'}`}><Square className="w-3.5 h-3.5" /> Windows</button>
        <button type="button" onClick={onFireSlug} className={`${actionBtn} bg-cyan-500/20 border-cyan-400/60 text-cyan-200`}><Crosshair className="w-3.5 h-3.5" /> Slug</button>
        <button type="button" onClick={onResetPad} className={`${actionBtn} bg-[var(--surface-dock)]/90 border-[var(--border-hairline)] text-[var(--ink-primary)]`}><RotateCcw className="w-3.5 h-3.5" /> Reset</button>
      </div>
      <div className="pointer-events-auto flex items-center gap-1.5">
        {holdButtons.map((b) => (
          <VirtualButton key={b.id} id={b.id} label={b.label} buttonWrapperStyle={relative} />
        ))}
      </div>
    </div>
  </div>
);
