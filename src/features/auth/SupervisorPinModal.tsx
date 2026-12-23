import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Modal } from '../../components/ui';
import { normalizeAsciiDigits } from '../../services/phoneAuth';
import { useAuthStore } from '../../stores/authStore';

interface SupervisorPinModalProps {
  open: boolean;
  title: string;
  actionDescription: string;
  onVerified: (supervisorName: string) => void;
  onCancel: () => void;
}

/**
 * Security gate for sensitive POS operations (refunds, unauthorized discount override, cash drawer withdrawal).
 */
export function SupervisorPinModal({
  open,
  title,
  actionDescription,
  onVerified,
  onCancel,
}: SupervisorPinModalProps) {
  const verifySupervisorPin = useAuthStore((s) => s.verifySupervisorPin);
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const pinInputRef = useRef<HTMLInputElement>(null);
  const openSessionRef = useRef(0);

  useEffect(() => {
    openSessionRef.current += 1;
    if (!open) {
      setPin('');
      setError('');
      setSubmitting(false);
      return;
    }
    const raf = window.requestAnimationFrame(() => pinInputRef.current?.focus());
    return () => window.cancelAnimationFrame(raf);
  }, [open]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    const reqSession = openSessionRef.current;
    setError('');
    setSubmitting(true);
    try {
      const res = await verifySupervisorPin(normalizeAsciiDigits(pin));
      // Discard late async resolution if modal was cancelled or re-opened mid-flight
      if (openSessionRef.current !== reqSession) return;
      if (!res.ok || !res.staff) {
        setError(res.error || '❌ رمز PIN غير صحيح أو لا يملك صلاحية مشرف/مالك');
        return;
      }
      const name = res.staff.name;
      setPin('');
      onVerified(name);
    } catch (err) {
      if (openSessionRef.current !== reqSession) return;
      setError(err instanceof Error ? err.message : '❌ تعذر التحقق من رمز PIN المشرف');
    } finally {
      if (openSessionRef.current === reqSession) {
        setSubmitting(false);
      }
    }
  };

  return (
    <Modal
      open={open}
      onClose={() => {
        if (!submitting) onCancel();
      }}
      lightDismiss={false}
      busy={submitting}
      title={title}
      maxWidthClass="max-w-sm"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="bg-amber-50 border border-amber-200 rounded-2xl p-3 text-xs text-amber-950 font-bold leading-relaxed">
          🛡️ تتطلب هذه العملية الحساسة موافقة مشرف الفرع أو المالك:
          <p className="mt-1 text-gray-700 font-semibold">{actionDescription}</p>
        </div>

        {error && (
          <p role="alert" className="text-xs font-extrabold text-rose-600 text-center">
            {error}
          </p>
        )}

        <div>
          <label htmlFor="sup-pin-input" className="block text-xs font-bold text-gray-700 mb-1">
            رمز PIN للمشرف أو المالك:
          </label>
          <input
            ref={pinInputRef}
            id="sup-pin-input"
            type="password"
            required
            maxLength={8}
            autoFocus
            inputMode="numeric"
            dir="ltr"
            value={pin}
            onChange={(e) => setPin(normalizeAsciiDigits(e.target.value).slice(0, 8))}
            placeholder="••••"
            className="w-full h-11 px-3 bg-stoneBg border border-gray-200 rounded-xl text-center text-lg font-mono font-extrabold tracking-widest focus:outline-none focus:border-forest focus:bg-white"
          />
        </div>

        <div className="flex items-center gap-2">
          <button type="submit" disabled={submitting} className="btn btn-primary btn-md flex-1">
            {submitting ? 'جاري التحقق...' : '✅ تأكيد الصلاحية'}
          </button>
          <button type="button" disabled={submitting} onClick={onCancel} className="btn btn-ghost btn-md">
            إلغاء
          </button>
        </div>
      </form>
    </Modal>
  );
}
