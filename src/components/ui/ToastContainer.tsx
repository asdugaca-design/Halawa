import { useEffect, useRef } from 'react';
import { useUiStore, type ToastTone } from '../../stores/uiStore';

const TONE_STYLES: Record<ToastTone, string> = {
  forest: 'bg-forest text-white border-forest-dark',
  amber: 'bg-amber-700 text-white border-amber-800',
  rose: 'bg-rose-700 text-white border-rose-800',
  blue: 'bg-slate-800 text-white border-slate-900',
};

/**
 * Top-layer toast notification stack following Modern Web Guidance (`persistent-toast-notifications`):
 * - Uses `popover="manual"` so toasts stay visible above native `<dialog>` modals in the Top Layer.
 * - Uses `role="region"` + accessible label so assistive tech can consistently locate notifications.
 * - Announces visible toast text via `ariaNotify()` when supported, with a pre-mounted `aria-live` fallback.
 */
export function ToastContainer() {
  const toasts = useUiStore((s) => s.toasts);
  const dismissToast = useUiStore((s) => s.dismissToast);
  const popoverRef = useRef<HTMLDivElement>(null);
  const announcedIdsRef = useRef<Set<string>>(new Set());
  const closeBtnRefs = useRef<Map<string, HTMLButtonElement | null>>(new Map());

  const supportsPopover =
    typeof HTMLElement !== 'undefined' && Object.hasOwn(HTMLElement.prototype, 'popover');

  const latestToastId = toasts[toasts.length - 1]?.id ?? '';

  // Promote/hide top-layer manual popover whenever a new toast appears (even at max toast cap) or empties
  useEffect(() => {
    const el = popoverRef.current;
    if (!el || !supportsPopover) return;
    try {
      if (toasts.length > 0) {
        if (el.matches(':popover-open')) {
          // Re-promote above any newly opened top-layer modal dialog
          el.hidePopover();
        }
        el.showPopover();
      } else if (el.matches(':popover-open')) {
        el.hidePopover();
      }
    } catch {
      // Ignore if element is detached during transition
    }
  }, [latestToastId, toasts.length, supportsPopover]);

  // Announce newly added toast messages via ariaNotify() when available
  useEffect(() => {
    const docWithNotify = document as Document & {
      ariaNotify?: (message: string, options?: { priority?: 'normal' | 'high' }) => void;
    };
    const latest = toasts[toasts.length - 1];
    if (!latest || announcedIdsRef.current.has(latest.id)) return;
    announcedIdsRef.current.add(latest.id);
    if (announcedIdsRef.current.size > 50) {
      const keep = new Set(toasts.map((t) => t.id));
      announcedIdsRef.current = keep;
    }
    if (typeof docWithNotify.ariaNotify === 'function') {
      try {
        docWithNotify.ariaNotify(latest.message, {
          priority: latest.tone === 'rose' ? 'high' : 'normal',
        });
      } catch {
        // Fallback live region still handles announcement
      }
    }
  }, [toasts]);

  const handleManualDismiss = (id: string, idx: number) => {
    const wasFocused = document.activeElement === closeBtnRefs.current.get(id);
    const remaining = toasts.filter((t) => t.id !== id);
    dismissToast(id);
    if (wasFocused && remaining.length > 0) {
      const nextTarget = remaining[Math.min(idx, remaining.length - 1)];
      window.requestAnimationFrame(() => {
        closeBtnRefs.current.get(nextTarget.id)?.focus();
      });
    }
  };

  const supportsAriaNotify =
    typeof document !== 'undefined' &&
    typeof (document as Document & { ariaNotify?: unknown }).ariaNotify === 'function';

  return (
    <div role="region" aria-label="الإشعارات">
      {/* Live region fallback ONLY when document.ariaNotify() is unsupported (prevents double announcement) */}
      {!supportsAriaNotify && (
        <div className="visually-hidden" aria-live="polite" aria-atomic="true">
          {toasts.length > 0 ? toasts[toasts.length - 1].message : ''}
        </div>
      )}

      <div
        ref={popoverRef}
        {...(supportsPopover ? ({ popover: 'manual' } as Record<string, string>) : {})}
        className={
          supportsPopover
            ? 'toast-popover flex flex-col gap-2 pointer-events-none'
            : 'fixed top-3 left-1/2 -translate-x-1/2 z-[120] flex flex-col gap-2 max-w-xs sm:max-w-sm w-[calc(100vw-1.5rem)] pointer-events-none'
        }
      >
        {toasts.map((t, idx) => (
          <div
            key={t.id}
            className={`toast-item pointer-events-auto rounded-2xl px-4 py-2.5 border shadow-lg text-xs font-extrabold flex items-center justify-between gap-2.5 ${TONE_STYLES[t.tone]}`}
          >
            <span className="leading-snug break-words">{t.message}</span>
            <button
              ref={(el) => {
                if (el) closeBtnRefs.current.set(t.id, el);
                else closeBtnRefs.current.delete(t.id);
              }}
              type="button"
              onClick={() => handleManualDismiss(t.id, idx)}
              aria-label="إغلاق التنبيه"
              className="opacity-85 hover:opacity-100 text-xs shrink-0 px-1.5 py-0.5 rounded-lg"
            >
              ✕
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
