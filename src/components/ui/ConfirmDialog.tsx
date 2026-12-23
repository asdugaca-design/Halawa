import { useId, useLayoutEffect, useRef, useState } from 'react';
import { useUiStore } from '../../stores/uiStore';

export function ConfirmDialog() {
  const confirm = useUiStore((s) => s.confirm);
  const closeConfirm = useUiStore((s) => s.closeConfirm);
  const showToast = useUiStore((s) => s.showToast);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const confirmingRef = useRef(false);
  const [confirming, setConfirming] = useState(false);
  const titleId = useId();

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || !confirm.open) return;
    // Never stack ConfirmDialog above an active POS Lock overlay in the Top Layer
    if (document.querySelector('dialog[data-pos-lock-overlay="1"][open]')) return;
    if (!dialog.open && typeof dialog.showModal === 'function') {
      try {
        dialog.showModal();
      } catch {
        // Ignore if already open or detached
      }
    }
    return () => {
      if (dialog.open) {
        dialog.close('__react_cleanup__');
      }
    };
  }, [confirm.open]);

  if (!confirm.open) return null;

  const handleCancel = () => {
    const curDlg = dialogRef.current;
    if (curDlg && (curDlg.open || curDlg.returnValue === '__react_cleanup__')) {
      curDlg.returnValue = '';
      return;
    }
    if (confirmingRef.current) {
      // Recover if Chromium's double-Esc CloseWatcher force-closed the dialog while confirming
      const dlg = dialogRef.current;
      if (dlg && !dlg.open) {
        try {
          dlg.showModal();
        } catch {
          // Ignore detached dialog
        }
      }
      return;
    }
    closeConfirm();
  };

  const handleConfirm = async () => {
    if (confirmingRef.current) return;
    const cb = confirm.onConfirm;
    if (!cb) {
      closeConfirm();
      return;
    }
    confirmingRef.current = true;
    setConfirming(true);
    try {
      await cb();
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : '⚠️ حدث خطأ غير متوقع أثناء تنفيذ العملية',
        'rose'
      );
    } finally {
      confirmingRef.current = false;
      setConfirming(false);
      // Only close if cb() didn't open a new chained confirmation dialog
      if (useUiStore.getState().confirm.onConfirm === cb) {
        closeConfirm();
      }
    }
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      {...({ closedby: confirming ? 'none' : 'closerequest' } as Record<string, string>)}
      onCancel={(e) => {
        if (confirmingRef.current) {
          e.preventDefault();
        }
      }}
      onClose={handleCancel}
      className="w-[calc(100vw-1.5rem)] max-w-sm rounded-3xl shadow-xl"
    >
      <div className="bg-white border border-gray-200 rounded-3xl p-5 space-y-4 text-right">
        <div className="space-y-1.5">
          <h2 id={titleId} className="font-extrabold text-base text-gray-900">
            {confirm.title}
          </h2>
          <p className="text-xs text-gray-600 leading-relaxed">{confirm.message}</p>
        </div>
        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            autoFocus
            disabled={confirming}
            onClick={handleCancel}
            className="btn btn-secondary btn-md"
          >
            إلغاء
          </button>
          <button
            type="button"
            disabled={confirming}
            onClick={() => void handleConfirm()}
            className={`btn btn-md ${confirm.danger ? 'btn-danger-solid' : 'btn-primary'}`}
          >
            {confirming ? '⏳ جاري...' : confirm.confirmLabel || 'تأكيد'}
          </button>
        </div>
      </div>
    </dialog>
  );
}
