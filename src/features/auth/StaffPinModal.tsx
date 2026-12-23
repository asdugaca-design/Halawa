import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Modal } from '../../components/ui';
import {
  canManageStaffAccounts,
  canStaffAccessSection,
  getDefaultStaffRoute,
  getRoleLabelAr,
  getSectionKeyFromPathname,
  isKdsOnlyStaff,
} from '../../services/entitlements';
import { normalizeAsciiDigits } from '../../services/phoneAuth';
import { useAuthStore } from '../../stores/authStore';
import { useUiStore } from '../../stores/uiStore';

interface StaffPinModalProps {
  open: boolean;
  onClose: () => void;
}

export function StaffPinModal({ open, onClose }: StaffPinModalProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const staffList = useAuthStore((s) => s.staffList);
  const activeStaff = useAuthStore((s) => s.activeStaff);
  const isSuperAdmin = useAuthStore((s) => s.isSuperAdmin);
  const switchStaffByPin = useAuthStore((s) => s.switchStaffByPin);
  const setPosLocked = useAuthStore((s) => s.setPosLocked);
  const logout = useAuthStore((s) => s.logout);
  const showToast = useUiStore((s) => s.showToast);

  const [pin, setPin] = useState('');
  const [showPin, setShowPin] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const pinInputRef = useRef<HTMLInputElement>(null);
  const openSessionRef = useRef(0);

  useEffect(() => {
    openSessionRef.current += 1;
    if (!open) {
      setPin('');
      setShowPin(false);
      setSubmitting(false);
      return;
    }
    const raf = window.requestAnimationFrame(() => pinInputRef.current?.focus());
    return () => window.cancelAnimationFrame(raf);
  }, [open]);

  const canManage = canManageStaffAccounts(isSuperAdmin, activeStaff);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    const reqSession = openSessionRef.current;
    setSubmitting(true);
    try {
      const res = await switchStaffByPin(normalizeAsciiDigits(pin));
      if (!res.ok) {
        if (openSessionRef.current !== reqSession) return;
        showToast(res.error || 'رمز PIN غير صحيح', 'rose');
        return;
      }
      setPin('');
      onClose();
      if (res.staff) {
        const roleLabel = isKdsOnlyStaff(res.staff)
          ? 'مطبخ فقط (KDS)'
          : getRoleLabelAr(res.staff.role);
        showToast(`🔑 مرحباً ${res.staff.name} (${roleLabel})`, 'forest');
        const currentSection = getSectionKeyFromPathname(location.pathname);
        if (currentSection && !canStaffAccessSection(currentSection, isSuperAdmin, res.staff)) {
          navigate(getDefaultStaffRoute(isSuperAdmin, res.staff).path, { replace: true });
        }
      }
    } catch (err) {
      if (openSessionRef.current !== reqSession) return;
      showToast(err instanceof Error ? err.message : 'تعذر التحقق من رمز PIN', 'rose');
    } finally {
      if (openSessionRef.current === reqSession) {
        setSubmitting(false);
      }
    }
  };

  const handleLock = () => {
    setPosLocked(true);
    onClose();
  };

  const handleLogout = async () => {
    onClose();
    await logout();
    navigate('/login', { replace: true });
    showToast('🚪 تم تسجيل الخروج بنجاح', 'amber');
  };

  return (
    <Modal open={open} onClose={onClose} title="🔑 تبديل الموظف والدخول برمز PIN" maxWidthClass="max-w-md">
      <div className="space-y-4">
        <div className="space-y-2">
          {canManage && (
            <button
              type="button"
              onClick={() => {
                onClose();
                navigate('/shifts?tab=staff');
              }}
              className="btn btn-soft btn-md w-full"
            >
              <span>👥</span>
              <span>إدارة حسابات الكاشيرين والموظفين (+ / حذف)</span>
            </button>
          )}
          <button type="button" onClick={handleLock} className="btn btn-secondary btn-md w-full">
            <span>🔒</span>
            <span>قفل شاشة الكاشير الآن (F10)</span>
          </button>
          <button type="button" onClick={() => void handleLogout()} className="btn btn-danger btn-md w-full">
            <span>🚪</span>
            <span>تسجيل الخروج الكامل إلى شاشة الدخول</span>
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-2 border-t border-gray-100 pt-3">
          <label htmlFor="modal-staff-pin" className="block text-xs font-bold text-gray-700">
            أدخل رمز الدخول السري للموظف (PIN):
          </label>
          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <input
                ref={pinInputRef}
                id="modal-staff-pin"
                type={showPin ? 'text' : 'password'}
                required
                maxLength={8}
                inputMode="numeric"
                autoFocus
                dir="ltr"
                value={pin}
                onChange={(e) => setPin(normalizeAsciiDigits(e.target.value).slice(0, 8))}
                placeholder="••••"
                className="w-full h-10 pl-4 pr-10 bg-stoneBg border border-gray-200 rounded-xl text-center text-lg font-mono font-extrabold tracking-widest focus:outline-none focus:border-forest focus:bg-white"
              />
              <button
                type="button"
                aria-label="إظهار / إخفاء الرمز"
                onClick={() => setShowPin((v) => !v)}
                className="absolute inset-y-0 right-2 my-auto w-7 h-7 rounded-lg hover:bg-gray-200 text-gray-500 text-xs flex items-center justify-center"
              >
                {showPin ? '🙈' : '👁️'}
              </button>
            </div>
            <button type="submit" disabled={submitting} className="btn btn-primary btn-md px-5">
              {submitting ? '...' : 'دخول'}
            </button>
          </div>
        </form>

        <div className="border-t border-gray-100 pt-3 space-y-2">
          <p className="text-[11px] font-bold text-gray-600">
            الموظفون النشطون في هذه المنشأة (الرموز مشفرة بأمان ولا تُعرض):
          </p>
          <div className="space-y-1.5 max-h-48 overflow-y-auto">
            {staffList
              .filter((s) => s.active)
              .map((s) => {
                const isCurrent = s.id === activeStaff?.id;
                return (
                  <div
                    key={s.id}
                    className={`flex items-center justify-between gap-2 px-3 py-2 rounded-xl border text-right ${
                      isCurrent
                        ? 'bg-forest-soft border-forest/40 text-forest'
                        : 'bg-stoneBg/70 border-gray-200 text-gray-800'
                    }`}
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-extrabold truncate">
                        {s.name} {isCurrent ? '(الحالي)' : ''}
                      </p>
                      <p className="text-[10px] text-gray-600 font-mono" dir="ltr">
                        {s.username} • {isKdsOnlyStaff(s) ? 'مطبخ فقط (KDS)' : getRoleLabelAr(s.role)}
                      </p>
                    </div>
                    <span className="px-2 py-0.5 rounded-lg bg-white border border-gray-200 text-[10px] font-extrabold text-gray-600 shrink-0">
                      {isCurrent ? '✓ نشط' : '🔒 أدخل PIN'}
                    </span>
                  </div>
                );
              })}
          </div>
        </div>
      </div>
    </Modal>
  );
}
