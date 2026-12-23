import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  clearPasswordRecoveryAuthorized,
  getSupabaseClient,
  isPasswordRecoveryAuthorized,
} from '../../services/supabaseClient';
import { useAuthStore } from '../../stores/authStore';
import { useUiStore } from '../../stores/uiStore';
import { ensureLandingFontsLoaded } from '../../services/landingFonts';

export function ResetPasswordPage() {
  const navigate = useNavigate();
  const showToast = useUiStore((s) => s.showToast);

  const [ready, setReady] = useState(false);
  const [hasSession, setHasSession] = useState(false);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [showPass, setShowPass] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    ensureLandingFontsLoaded();
  }, []);

  useEffect(() => {
    const sb = getSupabaseClient();
    if (!sb) {
      setReady(true);
      return;
    }

    const searchParams =
      typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
    const tokenHash = searchParams?.get('token_hash') || '';
    const recoveryType = searchParams?.get('type') || '';

    const urlHasRecoveryParams =
      typeof window !== 'undefined' &&
      (window.location.search.includes('code=') ||
        Boolean(tokenHash && recoveryType === 'recovery') ||
        window.location.hash.includes('type=recovery') ||
        window.location.hash.includes('access_token='));

    let active = true;
    let settled = false;
    let fallbackTimer: ReturnType<typeof setTimeout> | null = null;

    // Security P0: NEVER fall back to sb.auth.getSession() or generic SIGNED_IN.
    // On a shared/PIN-locked POS terminal, a bystander typing /reset-password#type=recovery or ?code=1
    // must NOT inherit the logged-in owner's or Super Admin's persisted localStorage JWT.
    // Only authorize after an authentic PASSWORD_RECOVERY event or verified recovery token_hash OTP exchange.
    if (isPasswordRecoveryAuthorized()) {
      settled = true;
      setHasSession(true);
      setReady(true);
    }

    const { data: sub } = sb.auth.onAuthStateChange((event) => {
      if (!active) return;
      if (event === 'PASSWORD_RECOVERY') {
        settled = true;
        if (fallbackTimer) clearTimeout(fallbackTimer);
        setHasSession(true);
        setReady(true);
      } else if (event === 'SIGNED_OUT') {
        setHasSession(false);
      }
    });

    if (!settled) {
      if (tokenHash && recoveryType === 'recovery') {
        void sb.auth
          .verifyOtp({ token_hash: tokenHash, type: 'recovery' })
          .then(({ data, error }) => {
            if (!active || settled) return;
            settled = true;
            if (fallbackTimer) clearTimeout(fallbackTimer);
            setHasSession(!error && Boolean(data.session));
            setReady(true);
          })
          .catch(() => {
            if (!active || settled) return;
            settled = true;
            if (fallbackTimer) clearTimeout(fallbackTimer);
            setHasSession(false);
            setReady(true);
          });
      } else if (!urlHasRecoveryParams) {
        settled = true;
        setHasSession(false);
        setReady(true);
      } else {
        fallbackTimer = setTimeout(() => {
          if (active && !settled) {
            settled = true;
            setHasSession(false);
            setReady(true);
          }
        }, 5000);
      }
    }

    return () => {
      active = false;
      if (fallbackTimer) clearTimeout(fallbackTimer);
      sub.subscription.unsubscribe();
    };
  }, []);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting || !hasSession) return;
    setErrorMsg('');
    if (password.trim().length < 6) {
      setErrorMsg('كلمة المرور يجب أن لا تقل عن 6 أحرف.');
      return;
    }
    if (new TextEncoder().encode(password.trim()).length > 72) {
      setErrorMsg('كلمة المرور طويلة جداً (الحد الأقصى 72 بايت).');
      return;
    }
    if (password.trim() !== confirm.trim()) {
      setErrorMsg('كلمة المرور وتأكيدها غير متطابقتين.');
      return;
    }

    const sb = getSupabaseClient();
    if (!sb) {
      setErrorMsg('تعذر الاتصال بخدمة Supabase.');
      return;
    }

    setSubmitting(true);
    try {
      const { error } = await sb.auth.updateUser({ password: password.trim() });
      if (error) {
        setErrorMsg(`تعذر تحديث كلمة المرور: ${error.message}`);
        return;
      }
      clearPasswordRecoveryAuthorized();
      await useAuthStore.getState().logout();
      showToast('✅ تم تحديث كلمة المرور بنجاح — سجّل الدخول الآن', 'forest');
      navigate('/login', { replace: true });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'تعذر تحديث كلمة المرور.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="landing-shell min-h-screen flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-white rounded-3xl border border-[#E5E0D5] p-6 sm:p-7 space-y-5 landing-card-elevated">
        <div className="text-center space-y-1.5">
          <div className="w-12 h-12 rounded-2xl bg-[#102E22] text-[#E5B976] mx-auto flex items-center justify-center text-xl font-bold">
            🔑
          </div>
          <h1 className="landing-display text-lg font-bold text-[#131E19]">تعيين كلمة مرور جديدة</h1>
          <p className="text-xs text-[#5A6560] font-medium">
            أدخل كلمة المرور الجديدة لحسابك في حلويات POS SaaS
          </p>
        </div>

        {!ready ? (
          <p className="py-6 text-center text-xs font-semibold text-[#5A6560]">
            جاري التحقق من رابط الاستعادة...
          </p>
        ) : !hasSession ? (
          <div className="space-y-3 text-center">
            <div className="rounded-2xl p-3.5 bg-[#FDF6EB] border border-[#E7CFA6] text-[#8B5313] text-xs font-semibold">
              رابط إعادة التعيين غير صالح أو منتهي الصلاحية. اطلب رابطاً جديداً من شاشة الدخول.
            </div>
            <Link to="/login" className="btn btn-primary btn-md w-full">
              العودة لتسجيل الدخول
            </Link>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-3.5 text-xs">
            {errorMsg && (
              <div
                role="alert"
                className="rounded-xl p-3 bg-rose-50 border border-rose-200 text-rose-700 font-semibold"
              >
                {errorMsg}
              </div>
            )}

            <div>
              <label htmlFor="rp-pass" className="block font-semibold text-[#131E19] mb-1.5">
                كلمة المرور الجديدة (6 أحرف فأكثر) *
              </label>
              <div className="relative">
                <input
                  id="rp-pass"
                  name="new-password"
                  type={showPass ? 'text' : 'password'}
                  required
                  minLength={6}
                  maxLength={72}
                  autoComplete="new-password"
                  enterKeyHint="next"
                  dir="ltr"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full min-h-[42px] pr-3.5 pl-12 bg-[#F8F7F4] border border-[#E5E0D5] rounded-xl font-mono text-sm font-semibold text-right focus:outline-none focus:border-[#102E22] focus:bg-white transition-colors"
                />
                <button
                  type="button"
                  aria-pressed={showPass}
                  onClick={() => setShowPass((v) => !v)}
                  aria-label={showPass ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
                  className="absolute inset-y-0 left-1.5 my-auto px-2 h-8 rounded-lg hover:bg-[#EFECE4] text-[11px] font-semibold text-[#4A5550] flex items-center justify-center"
                >
                  {showPass ? 'إخفاء' : 'إظهار'}
                </button>
              </div>
            </div>

            <div>
              <label htmlFor="rp-confirm" className="block font-semibold text-[#131E19] mb-1.5">
                تأكيد كلمة المرور الجديدة *
              </label>
              <input
                id="rp-confirm"
                name="confirm-password"
                type={showPass ? 'text' : 'password'}
                required
                minLength={6}
                maxLength={72}
                autoComplete="new-password"
                enterKeyHint="done"
                dir="ltr"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                placeholder="••••••••"
                className="w-full min-h-[42px] px-3.5 bg-[#F8F7F4] border border-[#E5E0D5] rounded-xl font-mono text-sm font-semibold text-right focus:outline-none focus:border-[#102E22] focus:bg-white transition-colors"
              />
            </div>

            <button type="submit" disabled={submitting} className="btn btn-primary btn-md w-full">
              {submitting ? 'جاري الحفظ...' : 'حفظ كلمة المرور الجديدة'}
            </button>
          </form>
        )}
      </div>
    </main>
  );
}

export default ResetPasswordPage;
