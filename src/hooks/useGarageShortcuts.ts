import { useEffect, useRef } from 'react';
import type { GarageMode } from '../engine/vehicleSpecs';

interface ShortcutHandlers {
  mode: GarageMode;
  onUndo: () => void;
  onRedo: () => void;
  onToggleDoors: () => void;
  onToggleWindows: () => void;
  onToggleFlip: () => void;
  onToggleXray: () => void;
  onToggleSteer: () => void;
  onToggleThrottle: () => void;
  onToggleIkDots?: () => void;
  onToggleDock: () => void;
  onFireSlug?: () => void;
  onResetPad?: () => void;
  onToggleEvoPause?: () => void;
  onTraceSeal?: () => void;
  onTraceCycleEdge?: () => void;
  onTracePopDot?: () => void;
  onTogglePaintWire?: () => void;
  onEscape: () => void;
}

export function useGarageShortcuts(handlers: ShortcutHandlers): void {
  const ref = useRef(handlers);
  ref.current = handlers;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLSelectElement ||
        e.target instanceof HTMLTextAreaElement
      ) return;
      const h = ref.current;
      if (h.mode === 'paint') {
        if ((e.metaKey || e.ctrlKey) && e.code === 'KeyZ') {
          e.preventDefault();
          if (e.shiftKey) h.onRedo();
          else h.onUndo();
        } else if (e.code === 'KeyO') h.onToggleDoors();
        else if (e.code === 'KeyW') h.onTogglePaintWire?.();
        else if (e.code === 'KeyH') h.onToggleDock();
        else if (e.code === 'Escape') h.onEscape();
        return;
      }
      if (h.mode === 'test') {
        if (e.code === 'KeyF') h.onFireSlug?.();
        else if (e.code === 'KeyR') h.onResetPad?.();
        else if (e.code === 'KeyO') h.onToggleDoors();
        else if (e.code === 'KeyW') h.onToggleWindows();
        else if (e.code === 'KeyH') h.onToggleDock();
        else if (e.code === 'Escape') h.onEscape();
        else if (e.code === 'Space') e.preventDefault();
        return;
      }
      if (h.mode === 'evolve') {
        if (e.code === 'Space') { e.preventDefault(); h.onToggleEvoPause?.(); }
        else if (e.code === 'KeyH') h.onToggleDock();
        else if (e.code === 'Escape') h.onEscape();
        return;
      }
      if (h.mode === 'trace') {
        if (e.code === 'Enter') { e.preventDefault(); h.onTraceSeal?.(); }
        else if (e.code === 'Tab') { e.preventDefault(); h.onTraceCycleEdge?.(); }
        else if (e.code === 'Backspace') { e.preventDefault(); h.onTracePopDot?.(); }
        else if (e.code === 'KeyD' || e.code === 'KeyO') h.onToggleDoors();
        else if (e.code === 'KeyH') h.onToggleDock();
        else if (e.code === 'Escape') h.onEscape();
        return;
      }
      if (e.code === 'KeyD' || e.code === 'KeyO') h.onToggleDoors();
      else if (e.code === 'KeyW') h.onToggleWindows();
      else if (e.code === 'KeyI') h.onToggleIkDots?.();
      else if (e.code === 'KeyU') h.onToggleFlip();
      else if (e.code === 'KeyT') h.onToggleXray();
      else if (e.code === 'KeyS') h.onToggleSteer();
      else if (e.code === 'Space') { e.preventDefault(); h.onToggleThrottle(); }
      else if (e.code === 'KeyH') h.onToggleDock();
      else if (e.code === 'Escape') h.onEscape();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}
