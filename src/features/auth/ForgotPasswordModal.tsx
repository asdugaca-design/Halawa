import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Modal } from '../../components/ui';
import { isPhoneLoginIdentifier, normalizeAsciiDigits } from '../../services/phoneAuth';
import { useAuthStore } from '../../stores/authStore';

interface ForgotPasswordModalProps {
  open: boolean;
  onClose: () => void;
  initialIdentifier?: string;
  supportPhone: string;
  onResetSuccess: (phone: string) => void;
}

export function ForgotPasswordModal({
  open,
  onClose,
  initialIdentifier = '',
  supportPhone,
  onResetSuccess,
}: ForgotPasswordModalProps) {
  const resetPhoneAccountPassword = useAuthStore((s) => s.resetPhoneAccountPassword);
  const requestEmailPasswordReset = useAuthStore((s) => s.requestEmailPasswordReset);

  const [mode, setMode] = useState<'phone' | 'email'>('phone');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [ownerPin, setOwnerPin] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showNewPass, setShowNewPass] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [emailSentMsg, setEmailSentMsg] = useState('');
  const openSessionRef = useRef(0);

  useEffect(() => {
    openSessionRef.current += 1;
    setSubmitting(false);
    if (!open) return;
    setErrorMsg('');
    setEmailSentMsg('');
    setOwnerPin('');
    setNewPassword('');
    setConfirmPassword('');
    setShowNewPass(false);
    const trimmedInit = initialIdentifier.trim();
    if (trimmedInit.includes('@')) {
      setMode('email');
      setEmail(trimmedInit);
      setPhone('');
    } else {
      setMode('phone');
      setEmail('');
      setPhone(isPhoneLoginIdentifier(trimmedInit) ? trimmedInit : '');
    }
  }, [open, initialIdentifier]);

  const handleEmailReset = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setErrorMsg('');
    setEmailSentMsg('');
    const reqSession = openSessionRef.current;
    setSubmitting(true);
    try {
      const res = await requestEmailPasswordReset(email);
      if (reqSession !== openSessionRef.current) return;
      if (!res.ok) {
        setErrorMsg(res.error || 'تعذر إرسال رابط الاستعادة.');
        return;
      }
      setEmailSentMsg('✅ تم إرسال رابط استعادة كلمة المرور إلى بريدك الإلكتروني إن كان مسجلاً.');
    } catch (err) {
      if (reqSession !== openSessionRef.current) return;
      setErrorMsg(err instanceof Error ? err.message : 'تعذر إرسال رابط الاستعادة.');
    } finally {
      if (reqSession === openSessionRef.current) {
        setSubmitting(false);
      }
    }
  };

  const handlePhoneReset = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setErrorMsg('');
    if (newPassword.trim().length < 6) {
      setErrorMsg('كلمة المرور الجديدة يجب أن لا تقل عن 6 أحرف.');
      return;
    }
    if (new TextEncoder().encode(newPassword.trim()).length > 72) {
      setErrorMsg('كلمة المرور الجديدة طويلة جداً (الحد الأقصى 72 بايت).');
      return;
    }
    if (newPassword.trim() !== confirmPassword.trim()) {
      setErrorMsg('كلمة المرور الجديدة وتأكيدها غير متطابقتين.');
      return;
    }

    const reqSession = openSessionRef.current;
    setSubmitting(true);
    try {
      const res = await resetPhoneAccountPassword({
        phone,
        ownerPin,
        newPassword,
      });
      if (reqSession !== openSessionRef.current) return;
      if (!res.ok) {
        setErrorMsg(res.error || 'تعذر إعادة تعيين كلمة المرور.');
        return;
      }
      onResetSuccess(res.phone || phone.trim());
      onClose();
    } catch (err) {
      if (reqSession !== openSessionRef.current) return;
      setErrorMsg(err instanceof Error ? err.message : 'تعذر إعادة تعيين كلمة المرور.');
    } finally {
      if (reqSession === openSessionRef.current) {
        setSubmitting(false);
      }
    }
  };

  const waHelpUrl = `https://wa.me/${supportPhone}?text=${encodeURIComponent(
    `مرحباً دعم حلويات POS، نسيت كلمة المرور ورمز PIN لحسابي.\nرقم الهاتف: ${phone || email || '-'}`
  )}`;

  return (
    <Modal
      open={open}
      onClose={() => {
        if (!submitting) onClose();
      }}
      lightDismiss={false}
      busy={submitting}
      title="🔑 استعادة كلمة المرور"
      subtitle={
        mode === 'phone'
          ? 'أدخل رقم الهاتف ورمز PIN للمالك لتعيين كلمة مرور جديدة'
          : 'أدخل بريدك الإلكتروني لإرسال رابط آمن لإعادة تعيين كلمة المرور'
      }
      maxWidthClass="max-w-md"
    >
      <div className="space-y-4">
        <div className="segmented-group w-full grid grid-cols-2">
          <button
            type="button"
            disabled={submitting}
            onClick={() => {
              setMode('phone');
              setErrorMsg('');
              setEmailSentMsg('');
            }}
            className={`segmented-item ${mode === 'phone' ? 'is-active' : ''}`}
          >
            📱 برقم الهاتف (PIN)
          </button>
          <button
            type="button"
            disabled={submitting}
            onClick={() => {
              setMode('email');
              setErrorMsg('');
              setEmailSentMsg('');
            }}
            className={`segmented-item ${mode === 'email' ? 'is-active' : ''}`}
          >
            📧 بالبريد الإلكتروني
          </button>
        </div>

        {errorMsg && (
          <div
            role="alert"
            className="rounded-xl p-3 bg-rose-50 border border-rose-200 text-rose-700 text-xs font-extrabold leading-relaxed"
          >
            {errorMsg}
          </div>
        )}

        {emailSentMsg && (
          <div
            role="status"
            className="rounded-xl p-3 bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-extrabold leading-relaxed"
          >
            {emailSentMsg}
          </div>
        )}

        {mode === 'email' ? (
          <form onSubmit={handleEmailReset} className="space-y-3 text-xs">
            <div>
              <label htmlFor="fp-email" className="block font-extrabold text-gray-700 mb-1">
                البريد الإلكتروني المسجّل *
              </label>
              <input
                id="fp-email"
                name="email"
                type="email"
                inputMode="email"
                required
                autoComplete="email"
                dir="ltr"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="admin@domain.com"
                className="w-full min-h-[42px] px-3.5 bg-[#F8F7F4] border border-[#E5E0D5] rounded-xl font-mono text-sm font-semibold text-right text-[#102E22] focus:outline-none focus:border-[#102E22] focus:bg-white transition-colors"
              />
            </div>
            <button type="submit" disabled={submitting} className="btn btn-primary btn-md w-full">
              {submitting ? 'جاري الإرسال...' : '📧 إرسال رابط الاستعادة'}
            </button>
          </form>
        ) : (
        <form onSubmit={handlePhoneReset} className="space-y-3 text-xs">
          <div>
            <label htmlFor="fp-phone" className="block font-extrabold text-gray-700 mb-1">
              رقم الهاتف المسجّل *
            </label>
            <input
              id="fp-phone"
              name="username"
              type="tel"
              inputMode="tel"
              required
              autoComplete="username"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              enterKeyHint="next"
              dir="ltr"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="05XXXXXXXX"
              className="w-full min-h-[42px] px-3.5 bg-[#F8F7F4] border border-[#E5E0D5] rounded-xl font-mono text-sm font-semibold text-right text-[#102E22] focus:outline-none focus:border-[#102E22] focus:bg-white transition-colors"
            />
          </div>

          <div>
            <label htmlFor="fp-pin" className="block font-extrabold text-gray-700 mb-1">
              رمز PIN للمالك *
            </label>
            <input
              id="fp-pin"
              name="owner-pin"
              type="password"
              inputMode="numeric"
              required
              autoComplete="off"
              enterKeyHint="next"
              dir="ltr"
              maxLength={8}
              value={ownerPin}
              onChange={(e) => setOwnerPin(normalizeAsciiDigits(e.target.value).slice(0, 8))}
              placeholder="••••"
              className="w-full min-h-[42px] px-3.5 bg-[#F8F7F4] border border-[#E5E0D5] rounded-xl font-mono text-sm font-semibold text-center tracking-widest focus:outline-none focus:border-[#102E22] focus:bg-white transition-colors"
            />
          </div>

          <div>
            <label htmlFor="fp-new-pass" className="block font-extrabold text-gray-700 mb-1">
              كلمة المرور الجديدة (6 أحرف فأكثر) *
            </label>
            <div className="relative">
              <input
                id="fp-new-pass"
                name="new-password"
                type={showNewPass ? 'text' : 'password'}
                required
                minLength={6}
                maxLength={72}
                autoComplete="new-password"
                enterKeyHint="next"
                dir="ltr"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full min-h-[42px] pr-3.5 pl-12 bg-[#F8F7F4] border border-[#E5E0D5] rounded-xl font-mono text-sm font-semibold text-right focus:outline-none focus:border-[#102E22] focus:bg-white transition-colors"
              />
              <button
                type="button"
                aria-pressed={showNewPass}
                onClick={() => setShowNewPass((v) => !v)}
                aria-label={showNewPass ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
                className="absolute inset-y-0 left-1.5 my-auto px-2 h-8 rounded-lg hover:bg-[#EFECE4] text-[11px] font-semibold text-[#4A5550] flex items-center justify-center"
              >
                {showNewPass ? 'إخفاء' : 'إظهار'}
              </button>
            </div>
          </div>

          <div>
            <label htmlFor="fp-confirm-pass" className="block font-extrabold text-gray-700 mb-1">
              تأكيد كلمة المرور الجديدة *
            </label>
            <input
              id="fp-confirm-pass"
              name="confirm-password"
              type={showNewPass ? 'text' : 'password'}
              required
              minLength={6}
              maxLength={72}
              autoComplete="new-password"
              enterKeyHint="done"
              dir="ltr"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="••••••••"
              className="w-full min-h-[42px] px-3.5 bg-[#F8F7F4] border border-[#E5E0D5] rounded-xl font-mono text-sm font-semibold text-right focus:outline-none focus:border-[#102E22] focus:bg-white transition-colors"
            />
          </div>

          <button type="submit" disabled={submitting} className="btn btn-primary btn-md w-full">
            {submitting ? 'جاري التحقق والتحديث...' : '✅ تعيين كلمة المرور الجديدة'}
          </button>
        </form>
        )}

        <div className="pt-2 border-t border-gray-100 text-center space-y-2">
          <p className="text-[11px] font-bold text-gray-500">نسيت رمز PIN أيضاً؟</p>
          <a
            href={waHelpUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn-soft btn-sm w-full"
          >
            <span>💬</span>
            <span>تواصل مع الدعم الفني عبر واتساب للاستعادة</span>
          </a>
        </div>
      </div>
    </Modal>
  );
}
