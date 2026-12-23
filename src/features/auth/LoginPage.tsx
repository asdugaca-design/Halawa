import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { DEFAULT_SUPPORT_WHATSAPP } from '../../contracts/constants';
import type { Tenant } from '../../contracts/types';
import {
  getRememberedUsername,
  isProductionCloudSaasMode,
  useAuthStore,
} from '../../stores/authStore';
import { useUiStore } from '../../stores/uiStore';
import { getDefaultStaffRoute, getPlanLabelAr } from '../../services/entitlements';
import { ensureLandingFontsLoaded } from '../../services/landingFonts';
import {
  BrandMarkIcon,
  IconArrowLeft,
  IconPlay,
  IconShieldCheck,
} from '../marketing/LandingIcons';
import { ForgotPasswordModal } from './ForgotPasswordModal';

export function LoginPage() {
  const navigate = useNavigate();
  const initialized = useAuthStore((s) => s.initialized);
  const bootstrap = useAuthStore((s) => s.bootstrap);
  const session = useAuthStore((s) => s.session);
  const activeTenant = useAuthStore((s) => s.activeTenant);
  const activeStaff = useAuthStore((s) => s.activeStaff);
  const isSuperAdmin = useAuthStore((s) => s.isSuperAdmin);
  const tenants = useAuthStore((s) => s.tenants);
  const superAdminConfig = useAuthStore((s) => s.superAdminConfig);
  const lockoutUntil = useAuthStore((s) => s.lockoutUntil);
  const loginWithCredentials = useAuthStore((s) => s.loginWithCredentials);
  const enterInteractiveDemo = useAuthStore((s) => s.enterInteractiveDemo);
  const showToast = useUiStore((s) => s.showToast);

  const [username, setUsername] = useState(() => getRememberedUsername());
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [rememberMe, setRememberMe] = useState(() => Boolean(getRememberedUsername()));
  const [errorMsg, setErrorMsg] = useState('');
  const [lockedTenant, setLockedTenant] = useState<Tenant | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [demoOpen, setDemoOpen] = useState(true);
  const [forgotOpen, setForgotOpen] = useState(false);
  const [nowTick, setNowTick] = useState(Date.now());

  useEffect(() => {
    ensureLandingFontsLoaded();
    void bootstrap();
  }, [bootstrap]);

  useEffect(() => {
    if (!initialized || !session) return;
    if ((isSuperAdmin || session.type === 'super_admin') && !session.preview_tenant_id) {
      navigate('/admin-portal', { replace: true });
    } else if (activeTenant) {
      navigate(getDefaultStaffRoute(isSuperAdmin, activeStaff).path, { replace: true });
    }
  }, [initialized, session, isSuperAdmin, activeTenant, activeStaff, navigate]);

  const remainingLockSec = Math.max(0, Math.ceil((lockoutUntil - nowTick) / 1000));

  useEffect(() => {
    if (lockoutUntil <= Date.now()) return;
    const timer = window.setInterval(() => {
      const now = Date.now();
      setNowTick(now);
      if (now >= lockoutUntil) {
        window.clearInterval(timer);
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [lockoutUntil]);

  const executeLogin = async (u: string, p: string) => {
    if (submitting) return;
    setErrorMsg('');
    setLockedTenant(null);
    setSubmitting(true);
    try {
      const res = await loginWithCredentials(u, p, rememberMe);
      if (!res.ok) {
        setErrorMsg(res.error || 'تعذر تسجيل الدخول');
        setLockedTenant(res.lockedTenant || null);
        setNowTick(Date.now());
        return;
      }
      if (res.redirect === 'admin-portal') {
        showToast('👑 أهلاً بك في لوحة مالك النظام', 'forest');
        navigate('/admin-portal', { replace: true });
      } else {
        showToast('✅ تم تسجيل الدخول بنجاح', 'forest');
        const st = useAuthStore.getState();
        navigate(getDefaultStaffRoute(st.isSuperAdmin, st.activeStaff).path, { replace: true });
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'تعذر تسجيل الدخول — حاول مجدداً');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void executeLogin(username, password);
  };

  const handleEnterDemo = async () => {
    if (submitting) return;
    setErrorMsg('');
    setSubmitting(true);
    try {
      const res = await enterInteractiveDemo();
      if (!res.ok) {
        setErrorMsg(res.error || 'تعذر فتح المعاينة التجريبية');
        return;
      }
      showToast('🧪 تم فتح المعاينة التجريبية المعزولة بنجاح', 'forest');
      const st = useAuthStore.getState();
      navigate(getDefaultStaffRoute(st.isSuperAdmin, st.activeStaff).path, { replace: true });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'تعذر فتح المعاينة التجريبية');
    } finally {
      setSubmitting(false);
    }
  };

  const cloudSaasMode = isProductionCloudSaasMode();
  const showOfflineDemoDrawer =
    !cloudSaasMode && (!superAdminConfig || superAdminConfig.show_demo_accounts !== false);
  const supportPhone =
    (superAdminConfig?.support_whatsapp || DEFAULT_SUPPORT_WHATSAPP).replace(/[^0-9]/g, '') ||
    DEFAULT_SUPPORT_WHATSAPP;

  return (
    <main className="landing-shell min-h-screen bg-[#0D241B] text-[#131E19] flex items-center justify-center p-3 sm:p-6 relative overflow-hidden">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{
          backgroundImage:
            'radial-gradient(ellipse 65% 55% at 15% 10%, rgba(24, 68, 51, 0.72), transparent 62%), radial-gradient(ellipse 55% 45% at 85% 90%, rgba(184, 115, 36, 0.18), transparent 60%)',
        }}
      />

      <div className="relative z-10 w-full max-w-md my-auto space-y-5">
        <div className="text-center text-white space-y-2">
          <Link to="/" className="inline-flex flex-col items-center gap-2.5 group">
            <BrandMarkIcon className="w-14 h-14 text-[#184433] shadow-xl rounded-2xl ring-1 ring-white/15 transition-transform group-hover:scale-[1.03]" />
            <h1 className="landing-display text-2xl font-bold text-white">نظام حلويات للمعامل والمحلات</h1>
          </Link>
          <p className="text-xs text-emerald-100/80 font-medium">
            بوابة الدخول الموحدة — إدارة المعمل، المحاسبة، والكاشير
          </p>
        </div>

        <div className="bg-white rounded-3xl p-6 sm:p-7 shadow-2xl border border-[#E5E0D5] space-y-5">
          <div className="text-center space-y-1">
            <h2 className="landing-display font-bold text-lg text-[#131E19]">
              تسجيل الدخول إلى حسابك
            </h2>
            <p className="landing-prose text-xs text-[#5A6560]">
              أدخل بياناتك للدخول إلى لوحة معملك أو شاشة الكاشير
            </p>
          </div>

          {errorMsg && (
            <div
              role="alert"
              className="rounded-2xl p-3.5 bg-rose-50 border border-rose-200 text-rose-700 text-xs font-semibold text-center leading-relaxed space-y-2.5"
            >
              <p>{errorMsg}</p>
              {lockedTenant && (
                <a
                  href={`https://wa.me/${supportPhone}?text=${encodeURIComponent(
                    `مرحباً إدارة حلويات POS، نرجو تجديد/تفعيل اشتراك منشأة "${lockedTenant.name_ar}" (${lockedTenant.slug})`
                  )}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn btn-primary btn-sm"
                >
                  تواصل لتجديد الاشتراك عبر واتساب
                </a>
              )}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label htmlFor="ul-username" className="block text-xs font-semibold text-[#131E19] mb-1.5">
                {cloudSaasMode ? 'رقم الهاتف أو البريد الإلكتروني' : 'رقم الهاتف أو اسم المستخدم'}
              </label>
              <input
                id="ul-username"
                name="username"
                type="text"
                inputMode={cloudSaasMode ? 'email' : 'text'}
                required
                autoComplete="username"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                enterKeyHint="next"
                dir="ltr"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder={cloudSaasMode ? '05XXXXXXXX أو admin@domain.com' : '05XXXXXXXX / alasalah / cashier@alasalah'}
                className="w-full min-h-[46px] px-3.5 py-2.5 bg-[#F8F7F4] border border-[#E5E0D5] rounded-2xl text-sm font-mono font-semibold text-right text-[#131E19] focus:outline-none focus:border-[#102E22] focus:bg-white transition-colors"
              />
            </div>

            <div>
              <label htmlFor="ul-password" className="block text-xs font-semibold text-[#131E19] mb-1.5">
                كلمة المرور أو رمز PIN
              </label>
              <div className="relative">
                <input
                  id="ul-password"
                  name="password"
                  type={showPassword ? 'text' : 'password'}
                  required
                  maxLength={72}
                  autoComplete="current-password"
                  enterKeyHint="done"
                  dir="ltr"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full min-h-[46px] pr-3.5 pl-12 py-2.5 bg-[#F8F7F4] border border-[#E5E0D5] rounded-2xl text-sm font-mono font-semibold text-right text-[#131E19] focus:outline-none focus:border-[#102E22] focus:bg-white transition-colors"
                />
                <button
                  type="button"
                  aria-pressed={showPassword}
                  aria-label={showPassword ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
                  onClick={() => setShowPassword((v) => !v)}
                  className="absolute inset-y-0 left-1.5 my-auto w-9 h-9 rounded-xl hover:bg-[#EFECE4] text-[#4A5550] text-xs font-semibold flex items-center justify-center transition-colors"
                >
                  {showPassword ? 'إخفاء' : 'إظهار'}
                </button>
              </div>
            </div>

            <div className="flex items-center justify-between text-xs px-0.5 gap-2">
              <label className="inline-flex items-center gap-2 cursor-pointer text-[#4A5550] font-medium">
                <input name="login_page_checkbox_1"
                  type="checkbox"
                  checked={rememberMe}
                  onChange={(e) => setRememberMe(e.target.checked)}
                  className="w-4 h-4 accent-[#102E22] rounded"
                />
                <span>تذكر رقم الهاتف</span>
              </label>
              {remainingLockSec > 0 ? (
                <span className="font-mono font-semibold text-rose-600 tabular-nums">
                  انتظر {remainingLockSec}ث
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => setForgotOpen(true)}
                  className="font-semibold text-[#102E22] hover:text-[#B87324] hover:underline transition-colors"
                >
                  نسيت كلمة السر؟
                </button>
              )}
            </div>

            <button
              type="submit"
              disabled={submitting || remainingLockSec > 0}
              className="btn btn-primary btn-lg w-full shadow-sm"
            >
              <span>{submitting ? 'جاري التحقق...' : 'تسجيل الدخول'}</span>
              <IconArrowLeft className="w-4 h-4" />
            </button>
          </form>

          {/* SaaS Onboarding & Safe Isolated Interactive Demo */}
          <div className="pt-4 border-t border-[#E5E0D5] space-y-2.5">
            <Link to="/signup" className="btn btn-secondary btn-md w-full text-[#102E22]">
              <span>معمل أو محل جديد؟ أنشئ حسابك مجاناً (7 أيام تجربة كاملة)</span>
            </Link>
            <button
              type="button"
              disabled={submitting}
              onClick={() => void handleEnterDemo()}
              className="btn bg-[#F8F7F4] hover:bg-[#EFECE4] text-[#131E19] border-[#E5E0D5] btn-md w-full"
            >
              <IconPlay className="w-3.5 h-3.5 text-[#102E22]" />
              <span>جرّب الكاشير بدون تسجيل (معاينة معزولة)</span>
            </button>
            <div className="flex items-center justify-center gap-4 pt-1 text-xs font-medium text-[#5A6560]">
              <Link to="/" className="hover:text-[#102E22] transition-colors">
                ← الصفحة الرئيسية
              </Link>
              <span aria-hidden="true" className="text-[#D4CEC2]">|</span>
              <Link to="/privacy" className="hover:text-[#102E22] transition-colors">
                الخصوصية
              </Link>
              <span aria-hidden="true" className="text-[#D4CEC2]">|</span>
              <Link to="/terms" className="hover:text-[#102E22] transition-colors">
                الشروط
              </Link>
            </div>
          </div>

          {showOfflineDemoDrawer && (
            <div className="pt-3 border-t border-gray-100 space-y-2">
              <button
                type="button"
                aria-expanded={demoOpen}
                onClick={() => setDemoOpen((o) => !o)}
                className="w-full flex items-center justify-between text-[11px] font-extrabold text-gray-500 hover:text-forest"
              >
                <span>🧪 حسابات التجربة السريعة (اضغط للدخول الفوري)</span>
                <span>{demoOpen ? '▾' : '▸'}</span>
              </button>

              {demoOpen && (
                <div className="space-y-1.5 max-h-56 overflow-y-auto pt-1">
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => {
                      setUsername(superAdminConfig?.username || 'admin');
                      setPassword('admin123');
                      void executeLogin(superAdminConfig?.username || 'admin', 'admin123');
                    }}
                    className="w-full p-2.5 rounded-2xl bg-stoneBg hover:bg-forest-soft/60 border border-gray-200 flex items-center justify-between gap-2 text-right disabled:opacity-50"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-lg shrink-0">👑</span>
                      <div className="min-w-0">
                        <p className="text-[11px] font-extrabold text-gray-900 truncate">
                          {superAdminConfig?.name || 'مالك النظام (Super Admin)'}
                        </p>
                        <p className="text-[10px] font-mono text-gray-500" dir="ltr">
                          {superAdminConfig?.username || 'admin'} / admin123
                        </p>
                      </div>
                    </div>
                    <span className="px-2 py-0.5 rounded-lg text-[9px] font-extrabold shrink-0 bg-slate-900 text-amber-300">
                      مالك النظام
                    </span>
                  </button>

                  {tenants.map((t) => (
                    <div key={t.id} className="space-y-1.5">
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => {
                          setUsername(t.slug);
                          setPassword('1234');
                          void executeLogin(t.slug, '1234');
                        }}
                        className="w-full p-2.5 rounded-2xl bg-stoneBg hover:bg-forest-soft/60 border border-gray-200 flex items-center justify-between gap-2 text-right disabled:opacity-50"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="text-lg shrink-0">{t.logo_emoji || '🏪'}</span>
                          <div className="min-w-0">
                            <p className="text-[11px] font-extrabold text-gray-900 truncate">{t.name_ar}</p>
                            <p className="text-[10px] font-mono text-gray-500" dir="ltr">
                              {t.slug} / 1234
                            </p>
                          </div>
                        </div>
                        <span className="px-2 py-0.5 rounded-lg text-[9px] font-extrabold shrink-0 bg-forest-soft text-forest">
                          مدير المنشأة • {getPlanLabelAr(t.plan_id)}
                        </span>
                      </button>
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => {
                          const cUser = `cashier@${t.slug}`;
                          setUsername(cUser);
                          setPassword('1111');
                          void executeLogin(cUser, '1111');
                        }}
                        className="w-full p-2.5 rounded-2xl bg-stoneBg hover:bg-forest-soft/60 border border-gray-200 flex items-center justify-between gap-2 text-right disabled:opacity-50"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="text-lg shrink-0">🖥️</span>
                          <div className="min-w-0">
                            <p className="text-[11px] font-extrabold text-gray-900 truncate">
                              كاشير ({t.name_ar})
                            </p>
                            <p className="text-[10px] font-mono text-gray-500" dir="ltr">
                              cashier@{t.slug} / 1111
                            </p>
                          </div>
                        </div>
                        <span className="px-2 py-0.5 rounded-lg text-[9px] font-extrabold shrink-0 bg-amber-50 text-amber-900 border border-amber-200">
                          كاشير الفرع
                        </span>
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        <p className="flex items-center justify-center gap-1.5 text-center text-xs text-emerald-100/70 font-medium">
          <IconShieldCheck className="w-3.5 h-3.5 text-[#E5B976]" />
          <span>نظام حلويات — عزل كامل للمنشآت وصلاحيات المميزات حسب الاشتراك</span>
        </p>
      </div>

      <ForgotPasswordModal
        open={forgotOpen}
        onClose={() => setForgotOpen(false)}
        initialIdentifier={username}
        supportPhone={supportPhone}
        onResetSuccess={(recoveredPhone) => {
          setUsername(recoveredPhone);
          setPassword('');
          setErrorMsg('');
          showToast('✅ تم تعيين كلمة المرور الجديدة بنجاح — سجّل الدخول الآن', 'forest');
        }}
      />
    </main>
  );
}
export default LoginPage;
