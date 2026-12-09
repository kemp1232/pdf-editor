import { Tooltip as TooltipPrimitive } from 'radix-ui';
import type { ReactElement, ReactNode } from 'react';

/** Delay before a tooltip opens (ms). */
const OPEN_DELAY = 500;

export interface HintProps {
  /** Tooltip text (the control keeps its own accessible name). */
  label: ReactNode;
  /** Keyboard shortcut shown next to the label, e.g. "Ctrl+Z". */
  shortcut?: string;
  side?: 'top' | 'right' | 'bottom' | 'left';
  /**
   * Wrap the child in a span instead of attaching to it directly. Needed for radix
   * toggles, whose `data-state` would otherwise be overwritten by the tooltip's.
   */
  wrap?: boolean;
  children: ReactElement;
}

/**
 * Tooltip with an optional shortcut hint. It never intercepts the pointer (see
 * `index.css`) and opens on hover or keyboard focus after a short delay.
 */
export function Hint({ label, shortcut, side = 'bottom', wrap = false, children }: HintProps) {
  // Each hint carries its own provider, so components work without an app-level one.
  return (
    <TooltipPrimitive.Provider delayDuration={OPEN_DELAY} disableHoverableContent>
      <TooltipPrimitive.Root>
        <TooltipPrimitive.Trigger asChild>
          {wrap ? <span className="inline-flex">{children}</span> : children}
        </TooltipPrimitive.Trigger>
        <TooltipPrimitive.Portal>
          <TooltipPrimitive.Content
            side={side}
            sideOffset={6}
            data-slot="tooltip-content"
            className="pointer-events-none z-50 flex items-center gap-2 rounded-md bg-neutral-900 px-2 py-1 text-xs text-white shadow-md select-none"
          >
            <span>{label}</span>
            {shortcut && (
              <kbd className="rounded bg-white/15 px-1 font-sans text-[11px] text-neutral-200">
                {shortcut}
              </kbd>
            )}
          </TooltipPrimitive.Content>
        </TooltipPrimitive.Portal>
      </TooltipPrimitive.Root>
    </TooltipPrimitive.Provider>
  );
}
