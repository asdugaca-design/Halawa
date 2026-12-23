import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  canStaffAccessSection,
  getDefaultStaffRoute,
  getSectionKeyFromPathname,
} from '../../services/entitlements';
import { normalizeAsciiDigits } from '../../services/phoneAuth';
import { useAuthStore } from '../../stores/authStore';
import { useUiStore } from '../../stores/uiStore';

function normalizePinDigit(key: string): string | null {
  if (key.length !== 1) return null;
  if (key >= '0' && key <= '9') return key;
  const code = key.charCodeAt(0);
  if (code >= 0x0660 && code <= 0x0669) return String(code - 0x0660);
  if (code >= 0x06f0 && code <= 0x06f9) return String(code - 0x06f0);
  return null;
}

export function PosLockOverlay() {
  const navigate = useNavigate();
  const location = useLocation();
  const posLocked = useAuthStore((s) => s.posLocked);
  const activeTenant = useAuthStore((s) => s.activeTenant);
  const activeStaff = useAuthStore((s) => s.activeStaff);
  const isSuperAdmin = useAuthStore((s) => s.isSuperAdmin);
  const switchStaffByPin = useAuthStore((s) => s.switchStaffByPin);
  const logout = useAuthStore((s) => s.logout);
  const showToast = useUiStore((s) => s.showToast);

  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const dialogRef = useRef<HTMLDialogElement>(null);
  const pinInputRef = useRef<HTMLInputElement>(null);
  const pinRef = useRef(pin);
  pinRef.current = pin;
  const submittingRef = useRef(submitting);
  submittingRef.current = submitting;

  const attemptUnlock = useCallback(
    async (candidatePin: string) => {
      if (submittingRef.current) return;
      const cleanPin = normalizeAsciiDigits(candidatePin).slice(0, 8);
      if (!cleanPin) {
        setError('⚠️ يرجى إدخال رمز PIN أولاً');
        pinInputRef.current?.focus();
        return;
      }
      submittingRef.current = true;
      setSubmitting(true);
      try {
        const res = await switchStaffByPin(cleanPin);
        if (!res.ok) {
          setError(res.error || '❌ رمز PIN غير صحيح');
          setPin('');
          return;
        }
        setPin('');
        setError('');
        showToast(`🔓 تم فتح الشاشة — ${res.staff?.name}`, 'forest');
        if (res.staff) {
          const currentSection = getSectionKeyFromPathname(location.pathname);
          if (currentSection && !canStaffAccessSection(currentSection, isSuperAdmin, res.staff)) {
            navigate(getDefaultStaffRoute(isSuperAdmin, res.staff).path, { replace: true });
          }
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : '❌ تعذر التحقق من رمز PIN');
        setPin('');
      } finally {
        submittingRef.current = false;
        setSubmitting(false);
      }
    },
    [switchStaffByPin, showToast, location.pathname, isSuperAdmin, navigate]
  );

  // Promote lock screen into the browser Top Layer above any already-open <dialog> modals
  useLayoutEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (posLocked) {
      if (typeof dlg.showModal === 'function') {
        if (!dlg.open) {
          try {
            dlg.showModal();
          } catch {
            dlg.setAttribute('open', '');
          }
        }
      } else {
        dlg.setAttribute('open', '');
      }
    } else if (dlg.open) {
      if (typeof dlg.close === 'function') {
        dlg.close();
      } else {
        dlg.removeAttribute('open');
      }
    }
    return () => {
      if (dlg.open) {
        if (typeof dlg.close === 'function') dlg.close();
        else dlg.removeAttribute('open');
      }
    };
  }, [posLocked]);

  useEffect(() => {
    if (!posLocked) {
      setPin('');
      setError('');
      setSubmitting(false);
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (submittingRef.current) return;

      // When the PIN input itself is focused, let native typing/paste/IME/Backspace drive onChange
      // so digits are never double-appended while still keeping physical numpad entry working anywhere else.
      if (e.target === pinInputRef.current) {
        return;
      }

      const digit = normalizePinDigit(e.key);
      if (digit !== null) {
        e.preventDefault();
        setError('');
        setPin((prev) => (prev.length < 8 ? prev + digit : prev));
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        setError('');
        setPin((prev) => prev.slice(0, -1));
      } else if (e.key === 'Enter') {
        const activeEl = document.activeElement;
        if (
          activeEl instanceof HTMLButtonElement &&
          activeEl.type === 'button' &&
          activeEl.dataset.lockAction === '1'
        ) {
          return;
        }
        e.preventDefault();
        void attemptUnlock(pinRef.current);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [posLocked, attemptUnlock]);

  if (!posLocked) return null;

  const appendDigit = (d: string) => {
    if (submitting) return;
    setError('');
    setPin((prev) => (prev.length < 8 ? prev + d : prev));
  };

  const backspace = () => {
    if (submitting) return;
    setError('');
    setPin((prev) => prev.slice(0, -1));
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    await attemptUnlock(pin);
  };

  const handleLogoutEscape = async () => {
    setPin('');
    setError('');
    await logout();
    navigate('/login', { replace: true });
    showToast('🚪 تم تسجيل الخروج بنجاح', 'amber');
  };

  return (
    <dialog
      ref={dialogRef}
      data-pos-lock-overlay="1"
      aria-label="شاشة الكاشير مقفلة"
      {...({ closedby: 'none' } as Record<string, string>)}
      onCancel={(e) => {
        // Prevent Esc from bypassing PIN lock
        e.preventDefault();
      }}
      onClose={() => {
        // Recover cleanly if Chromium's double-Esc CloseWatcher mitigation force-closes the dialog
        if (useAuthStore.getState().posLocked && dialogRef.current && !dialogRef.current.open) {
          try {
            dialogRef.current.showModal();
          } catch {
            // Ignore if already detached
          }
        }
      }}
      className="fixed inset-0 m-0 max-w-none max-h-none w-screen h-screen bg-slate-950/95 border-0 p-4 open:flex items-center justify-center backdrop:bg-slate-950/95"
    >
      <div className="bg-white rounded-3xl max-w-xs w-full p-6 text-center space-y-4 shadow-2xl border border-gray-200">
        <div className="space-y-1">
          <div className="w-14 h-14 rounded-2xl bg-forest-soft text-forest mx-auto flex items-center justify-center text-3xl">
            🔐
          </div>
          <h2 className="font-extrabold text-base text-gray-900">شاشة الكاشير مقفلة</h2>
          <p className="text-xs text-gray-500">
            {activeTenant?.name_ar} • {activeStaff?.name || 'موظف'}
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3">
          <input name="pos_lock_overlay_password_1"
            ref={pinInputRef}
            type="password"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={8}
            dir="ltr"
            value={pin}
            disabled={submitting}
            onChange={(e) => {
              if (submitting) return;
              setError('');
              setPin(normalizeAsciiDigits(e.target.value).slice(0, 8));
            }}
            placeholder="••••"
            aria-label="رمز PIN لفتح الشاشة"
            className="w-full h-12 bg-stoneBg border border-gray-200 rounded-2xl text-center text-xl font-mono font-extrabold tracking-[0.4em] focus:outline-none focus:border-forest focus:bg-white"
          />
          {error && (
            <p role="alert" className="text-xs font-extrabold text-rose-600">
              {error}
            </p>
          )}

          <div className="grid grid-cols-3 gap-2" dir="ltr">
            {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => (
              <button
                key={d}
                type="button"
                disabled={submitting}
                onClick={() => appendDigit(d)}
                className="btn btn-secondary h-11 text-base font-mono font-extrabold"
              >
                {d}
              </button>
            ))}
            <button
              type="button"
              disabled={submitting}
              onClick={backspace}
              className="btn btn-ghost h-11 text-sm font-extrabold"
            >
              ⌫
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={() => appendDigit('0')}
              className="btn btn-secondary h-11 text-base font-mono font-extrabold"
            >
              0
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="btn btn-primary h-11 text-sm font-extrabold"
            >
              {submitting ? '⏳' : 'فتح 🔓'}
            </button>
          </div>
        </form>

        <div className="pt-2 border-t border-gray-100 flex flex-col gap-1.5">
          <button
            type="button"
            data-lock-action="1"
            onClick={() => void handleLogoutEscape()}
            className="btn btn-ghost btn-sm w-full text-rose-700"
          >
            🚪 تسجيل الخروج / تبديل الحساب
          </button>
        </div>
      </div>
    </dialog>
  );
}
