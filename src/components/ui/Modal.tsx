import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';

interface ModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  maxWidthClass?: string;
  lightDismiss?: boolean;
  busy?: boolean;
  children: ReactNode;
}

/**
 * Accessible native <dialog> wrapper following Modern Web Guidance:
 * - Uses native showModal() for top-layer rendering, inert background & Esc handling.
 * - Avoids redundant role="dialog" / aria-modal.
 * - Includes progressive pointerdown+pointerup light-dismiss fallback when `closedBy` is unsupported.
 * - Blocks Escape / light-dismiss cleanly while `busy` is true so native dialog state never desyncs from React.
 */
export function Modal({
  open,
  onClose,
  title,
  subtitle,
  maxWidthClass = 'max-w-lg',
  lightDismiss = true,
  busy = false,
  children,
}: ModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const pressedOutsideRef = useRef(false);
  const [lightDismissArmed, setLightDismissArmed] = useState(false);
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || !open) return;

    // Never stack a normal modal above an active POS Lock screen in the Top Layer
    const lockOverlay = document.querySelector('dialog[data-pos-lock-overlay="1"][open]');
    if (lockOverlay) return;

    const handleClose = () => {
      // Ignore stale queued async `close` events fired by a prior StrictMode/effect cleanup's
      // programmatic `dialog.close()` when the dialog has already been reopened (`dialog.open === true`).
      if (dialog.open || dialog.returnValue === '__react_cleanup__') {
        dialog.returnValue = '';
        return;
      }
      dialog.returnValue = '';
      if (busyRef.current) {
        // Recover if Chromium's double-Esc CloseWatcher force-closed a busy modal
        try {
          if (!dialog.open) dialog.showModal();
        } catch {
          // Ignore detached dialog
        }
        return;
      }
      onCloseRef.current();
    };

    const isOutsideDialog = (e: PointerEvent) => {
      const rect = dialog.getBoundingClientRect();
      return (
        e.clientX < rect.left ||
        e.clientX > rect.right ||
        e.clientY < rect.top ||
        e.clientY > rect.bottom
      );
    };

    const handlePointerDown = (e: PointerEvent) => {
      if (!lightDismiss || busyRef.current) return;
      pressedOutsideRef.current = e.target === dialog && isOutsideDialog(e);
    };

    const handlePointerUp = (e: PointerEvent) => {
      if (!lightDismiss || busyRef.current) return;
      if (pressedOutsideRef.current && e.target === dialog && isOutsideDialog(e)) {
        dialog.close();
      }
      pressedOutsideRef.current = false;
    };

    dialog.addEventListener('close', handleClose);
    if (lightDismiss && !('closedBy' in HTMLDialogElement.prototype)) {
      dialog.addEventListener('pointerdown', handlePointerDown);
      dialog.addEventListener('pointerup', handlePointerUp);
    }

    // Defer arming native `closedby="any"` by one macrotask so Chromium 134+ Blink's
    // LightDismissOpenDialogs never falsely dismisses a new modal opened from a click
    // inside a previously open <dialog> (e.g. TablePicker -> PreCheck / SplitCheck / ReturnModal).
    setLightDismissArmed(false);
    const armTimer = lightDismiss
      ? window.setTimeout(() => setLightDismissArmed(true), 0)
      : null;

    if (!dialog.open && typeof dialog.showModal === 'function') {
      try {
        dialog.showModal();
      } catch {
        // Ignore if already open or detached
      }
    }

    return () => {
      if (armTimer !== null) window.clearTimeout(armTimer);
      setLightDismissArmed(false);
      // Remove close listener BEFORE programmatic close() so queued async `close` event never fires onClose()
      dialog.removeEventListener('close', handleClose);
      dialog.removeEventListener('pointerdown', handlePointerDown);
      dialog.removeEventListener('pointerup', handlePointerUp);
      if (dialog.open) {
        dialog.close('__react_cleanup__');
      }
    };
  }, [open, lightDismiss]);

  if (!open) return null;

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      {...({
        closedby: busy ? 'none' : lightDismiss && lightDismissArmed ? 'any' : 'closerequest',
      } as Record<string, string>)}
      onCancel={(e) => {
        if (busyRef.current) {
          e.preventDefault();
        }
      }}
      className={`w-[calc(100vw-1.5rem)] ${maxWidthClass} rounded-3xl overflow-hidden shadow-xl`}
    >
      <div className="bg-white border border-gray-200 rounded-3xl flex flex-col max-h-[calc(100dvh-2.5rem)] overflow-hidden text-right">
        <div className="px-5 py-3.5 border-b border-gray-100 flex items-center justify-between gap-3 bg-stoneBg/70 shrink-0">
          <div className="min-w-0">
            <h2 id={titleId} className="font-extrabold text-sm sm:text-base text-gray-900 truncate">
              {title}
            </h2>
            {subtitle && <p className="text-[11px] text-gray-500 truncate mt-0.5">{subtitle}</p>}
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              if (!busy) onClose();
            }}
            aria-label="إغلاق النافذة"
            className="btn btn-ghost btn-icon-sm disabled:opacity-40"
          >
            ✕
          </button>
        </div>
        <div className="p-4 sm:p-5 overflow-y-auto flex-1">{children}</div>
      </div>
    </dialog>
  );
}
