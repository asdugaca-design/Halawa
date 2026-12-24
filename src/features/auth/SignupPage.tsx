import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  BUSINESS_TYPES,
  CURRENCY_MAP,
  SUPPORTED_CURRENCIES,
  type BusinessType,
  type CurrencyCode,
  type PlanId,
  type VatMode,
} from '../../contracts/constants';
import { hasOwnStarter, seedActivityStarter } from '../../services/activityStarter';
import { BUSINESS_SETUP, getStarterPrefs, type PosView } from '../../services/appPrefs';
import { updateAppPrefs } from '../../services/appPrefsRepo';
import { getPlanLabelAr } from '../../services/entitlements';
import { ensureLandingFontsLoaded } from '../../services/landingFonts';
import { normalizeAsciiDigits, normalizeLoginPhoneDigits } from '../../services/phoneAuth';
import { getSupabaseClient, isSupabaseConfigured } from '../../services/supabaseClient';
import { useAuthStore } from '../../stores/authStore';
import { useUiStore } from '../../stores/uiStore';
import {
  BrandMarkIcon,
  IconArrowLeft,
  IconCheck,
  IconPlay,
  IconShieldCheck,
} from '../marketing/LandingIcons';

function slugifySuggestion(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 36);
}

const EMOJI_CHOICES = ['🧁', '🥮', '🎂', '🍰', '🍮', '🍪', '🍫', '🥐', '🍯', '☕'];

export function SignupPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const rawPlanParam = searchParams.get('plan');
  const requestedPlan: PlanId | null =
    rawPlanParam === 'free' ||
    rawPlanParam === 'basic' ||
    rawPlanParam === 'pro' ||
    rawPlanParam === 'enterprise'
      ? rawPlanParam
      : null;
  const initialized = useAuthStore((s) => s.initialized);
  const bootstrap = useAuthStore((s) => s.bootstrap);
  const session = useAuthStore((s) => s.session);
  const activeTenant = useAuthStore((s) => s.activeTenant);
  const isSuperAdmin = useAuthStore((s) => s.isSuperAdmin);
  const registerCloudTenant = useAuthStore((s) => s.registerCloudTenant);
  const enterInteractiveDemo = useAuthStore((s) => s.enterInteractiveDemo);
  const showToast = useUiStore((s) => s.showToast);

  useEffect(() => {
    ensureLandingFontsLoaded();
    void bootstrap();
  }, [bootstrap]);

  // While the account is being set up, the submit handler decides when to leave this page
  const settingUpRef = useRef(false);
  useEffect(() => {
    if (settingUpRef.current || !initialized || !session || session.demo_mode) return;
    if (isSuperAdmin && !activeTenant) {
      navigate('/admin-portal', { replace: true });
    } else if (activeTenant) {
      navigate('/home', { replace: true });
    }
  }, [initialized, session, isSuperAdmin, activeTenant, navigate]);

  const [nameAr, setNameAr] = useState('');
  const [slug, setSlug] = useState('');
  const [slugTouched, setSlugTouched] = useState(false);
  const [businessTypes, setBusinessTypes] = useState<BusinessType[]>([]);
  const [level, setLevel] = useState<PosView>('simple');
  const [currencyCode, setCurrencyCode] = useState<CurrencyCode>('SAR');
  const [vatMode, setVatMode] = useState<VatMode>('exclusive');
  const [pickedEmoji, setPickedEmoji] = useState('');
  const [ownerName, setOwnerName] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [ownerPin, setOwnerPin] = useState('');
  const [showPin, setShowPin] = useState(false);
  const [seedStarterMenu, setSeedStarterMenu] = useState(true);

  const [phoneState, setPhoneState] = useState<{
    checking: boolean;
    available: boolean | null;
    message: string;
  }>({ checking: false, available: null, message: '' });

  const [slugState, setSlugState] = useState<{
    checking: boolean;
    available: boolean | null;
    message: string;
  }>({ checking: false, available: null, message: '' });

  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const cloudReady = isSupabaseConfigured();
  const selectedCurrency = CURRENCY_MAP[currencyCode] || CURRENCY_MAP.SAR;
  const originHost =
    typeof window !== 'undefined' ? window.location.origin : '';

  // Live debounced phone availability check (Phone = Username)
  useEffect(() => {
    const digits = normalizeLoginPhoneDigits(phone);
    if (!digits) {
      setPhoneState({ checking: false, available: null, message: '' });
      return;
    }
    if (digits.length < 6 || digits.length > 15) {
      setPhoneState({
        checking: false,
        available: false,
        message: 'أدخل رقم هاتف صحيح (6 إلى 15 رقماً)',
      });
      return;
    }

    const sbClient = getSupabaseClient();
    if (!sbClient || (typeof navigator !== 'undefined' && !navigator.onLine)) {
      setPhoneState({ checking: false, available: true, message: '' });
      return;
    }

    let cancelled = false;
    setPhoneState({ checking: true, available: null, message: 'جاري التحقق من الرقم...' });
    const timer = window.setTimeout(async () => {
      try {
        const { data, error } = await sbClient.rpc('check_phone_available', { p_phone: digits });
        if (cancelled) return;
        if (error) {
          setPhoneState({ checking: false, available: null, message: '' });
          return;
        }
        const res = data as { available?: boolean; reason?: string } | null;
        if (res?.available) {
          setPhoneState({ checking: false, available: true, message: '✓ الرقم متاح ويمكن استخدامه للدخول' });
        } else {
          setPhoneState({
            checking: false,
            available: false,
            message: res?.reason || 'رقم الهاتف هذا مستخدم بالفعل لحساب آخر',
          });
        }
      } catch {
        if (!cancelled) setPhoneState({ checking: false, available: null, message: '' });
      }
    }, 350);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [phone]);

  // Live debounced slug availability check
  useEffect(() => {
    const clean = slug
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-]/g, '')
      .replace(/-{2,}/g, '-')
      .replace(/^-+|-+$/g, '');
    if (!clean) {
      setSlugState({ checking: false, available: null, message: '' });
      return;
    }
    if (clean.length < 3) {
      setSlugState({
        checking: false,
        available: false,
        message: 'أدخل 3 أحرف إنجليزية أو أرقام على الأقل',
      });
      return;
    }

    const sbClient = getSupabaseClient();
    if (!sbClient || (typeof navigator !== 'undefined' && !navigator.onLine)) {
      setSlugState({ checking: false, available: true, message: '' });
      return;
    }

    let cancelled = false;
    setSlugState({ checking: true, available: null, message: 'جاري التحقق من التوفر...' });
    const timer = window.setTimeout(async () => {
      try {
        const { data, error } = await sbClient.rpc('check_slug_available', { p_slug: clean });
        if (cancelled) return;
        if (error) {
          setSlugState({ checking: false, available: null, message: '' });
          return;
        }
        const res = data as { available?: boolean; reason?: string } | null;
        if (res?.available) {
          setSlugState({ checking: false, available: true, message: '✓ الرابط متاح ومميز لمنشأتك' });
        } else {
          setSlugState({
            checking: false,
            available: false,
            message: res?.reason || 'هذا الرابط مستخدم بالفعل',
          });
        }
      } catch {
        if (!cancelled) setSlugState({ checking: false, available: null, message: '' });
      }
    }, 350);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [slug]);

  const activityIcons = businessTypes.map((t) => BUSINESS_SETUP[t].icon);
  const logoEmoji = pickedEmoji || activityIcons[0] || EMOJI_CHOICES[0];
  const emojiChoices = [...new Set([...activityIcons, ...EMOJI_CHOICES])];

  const handleCurrencyChange = (code: CurrencyCode) => {
    setCurrencyCode(code);
    const info = CURRENCY_MAP[code];
    if (info) {
      setVatMode(info.defaultVat > 0 ? 'exclusive' : 'none');
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    if (businessTypes.length === 0) {
      setErrorMsg('اختر نشاطك أولًا، حتى نجهّز لك الشاشات والحسابات المناسبة.');
      return;
    }
    setErrorMsg('');
    setSubmitting(true);
    settingUpRef.current = true;
    const ownStarters = businessTypes.map((t) => BUSINESS_SETUP[t].id).filter(hasOwnStarter);
    try {
      const res = await registerCloudTenant({
        phone,
        password,
        ownerName: ownerName || `مدير ${nameAr}`,
        ownerPin,
        nameAr,
        slug,
        businessType: businessTypes[0],
        currencyCode,
        vatMode,
        vatRate: vatMode === 'none' ? 0 : selectedCurrency.defaultVat,
        logoEmoji,
        seedStarterMenu: seedStarterMenu && ownStarters.length === 0,
      });

      if (!res.ok) {
        setErrorMsg(res.error || 'تعذر إنشاء الحساب');
        return;
      }

      const created = useAuthStore.getState().activeTenant;
      if (created) {
        try {
          const starter = getStarterPrefs(businessTypes, level);
          await updateAppPrefs(created, (prev) => ({ ...prev, ...starter }));
          if (seedStarterMenu && ownStarters.length > 0) {
            const category_activity = await seedActivityStarter(created, ownStarters);
            if (businessTypes.length > 1) {
              await updateAppPrefs(useAuthStore.getState().activeTenant || created, (prev) => ({ ...prev, category_activity }));
            }
          }
        } catch {
          // The account is ready either way
          showToast('تم إنشاء الحساب، لكن لم نقدر نضبط الشاشات لنشاطك. اضبطها من «تشغيل وإيقاف المميزات».', 'amber');
        }
      }

      showToast(
        '🎉 تم إنشاء حسابك وتفعيل تجربة 7 أيام مجانية بجميع المميزات!',
        'forest'
      );
      navigate('/home', { replace: true });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'تعذر إنشاء الحساب — حاول مجدداً');
    } finally {
      settingUpRef.current = false;
      setSubmitting(false);
    }
  };

  const handleTryDemo = async () => {
    if (submitting) return;
    setErrorMsg('');
    setSubmitting(true);
    try {
      const res = await enterInteractiveDemo();
      if (res.ok) {
        showToast('🧪 تم فتح المعاينة التجريبية المعزولة بنجاح', 'forest');
        navigate('/home');
      } else {
        setErrorMsg(res.error || 'تعذر فتح المعاينة التجريبية');
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'تعذر فتح المعاينة التجريبية');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="landing-shell min-h-screen flex flex-col">
      {/* Compact Alabaster Header */}
      <header className="sticky top-0 z-30 bg-[#F8F7F4]/[0.92] backdrop-blur-md border-b border-[#E5E0D5]">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 min-h-[64px] py-2.5 flex items-center justify-between gap-2">
          <Link to="/" className="flex items-center gap-2.5 shrink-0">
            <BrandMarkIcon className="w-9 h-9 text-[#102E22]" />
            <div>
              <span className="landing-display block font-bold text-sm sm:text-base text-[#131E19] leading-snug">
                نظام حلويات
              </span>
              <span className="hidden sm:block text-[11px] font-medium text-[#5A6560]">
                إنشاء حساب منشأة سحابي جديد
              </span>
            </div>
          </Link>
          <div className="flex items-center gap-2">
            <Link to="/login" className="btn btn-secondary btn-sm">
              تسجيل الدخول
            </Link>
            <button
              type="button"
              disabled={submitting}
              onClick={() => void handleTryDemo()}
              className="btn bg-[#EEF3F0] text-[#102E22] hover:bg-[#102E22] hover:text-white border-[#DDE7E1] btn-sm"
            >
              <IconPlay className="w-3 h-3" />
              <span>معاينة بدون تسجيل</span>
            </button>
          </div>
        </div>
      </header>

      <div className="flex-1 max-w-5xl w-full mx-auto px-4 sm:px-6 py-8 sm:py-12 grid grid-cols-1 lg:grid-cols-12 gap-7 items-start">
        {/* Right/Primary Form */}
        <div className="lg:col-span-7 bg-white rounded-3xl border border-[#E5E0D5] p-6 sm:p-8 space-y-5 landing-card-elevated">
          <div className="space-y-2">
            <span className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-[#FDF6EB] border border-[#E7CFA6] text-[#8B5313] text-xs font-semibold">
              <span className="w-2 h-2 rounded-full bg-[#B87324] shrink-0" aria-hidden="true" />
              <span>
                {requestedPlan
                  ? `الباقة المختارة: ${getPlanLabelAr(requestedPlan)} — تبدأ بـ 7 أيام مجانية بجميع المميزات`
                  : 'تجربة مجانية 7 أيام بجميع المميزات مفتوحة — بدون بطاقة بنكية'}
              </span>
            </span>
            <h1 className="text-xl sm:text-2xl font-bold text-[#131E19] leading-[1.35]">
              أنشئ حساب محلك الآن
            </h1>
            <p className="landing-prose text-xs sm:text-sm text-[#4A5550] leading-[1.8]">
              سجّل برقم جوالك فقط — يُجهّز النظام تلقائياً شاشة الكاشير، وحسابات العملاء والموردين، والمنيو الإلكتروني خلال ثوانٍ.
            </p>
          </div>

              {!cloudReady && (
                <div className="rounded-2xl p-3.5 bg-[#FDF6EB] border border-[#E7CFA6] text-[#8B5313] text-xs font-semibold">
                  التسجيل السحابي يتطلب تهيئة Supabase أولاً — يمكنك استخدام{' '}
                  <button
                    type="button"
                    onClick={() => void handleTryDemo()}
                    className="underline font-bold"
                  >
                    المعاينة التجريبية المحلية
                  </button>
                  .
                </div>
              )}

              {errorMsg && (
                <div
                  role="alert"
                  className="rounded-2xl p-3.5 bg-rose-50 border border-rose-200 text-rose-700 text-xs font-semibold leading-relaxed"
                >
                  {errorMsg}
                </div>
              )}

              <form onSubmit={handleSubmit} className="space-y-4 text-xs">
                {/* Business Info */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <label htmlFor="su-name" className="block font-semibold text-[#131E19] mb-1.5">
                      اسم المحل / المنشأة *
                    </label>
                    <input
                      id="su-name"
                      name="organization"
                      type="text"
                      required
                      minLength={2}
                      autoComplete="organization"
                      enterKeyHint="next"
                      value={nameAr}
                      onChange={(e) => {
                        setNameAr(e.target.value);
                        if (!slugTouched) {
                          const s = slugifySuggestion(e.target.value);
                          if (s) setSlug(s);
                        }
                      }}
                      placeholder="مثال: محمصة رشفة المختصة"
                      className="w-full min-h-[42px] px-3.5 bg-[#F8F7F4] border border-[#E5E0D5] rounded-xl text-sm font-medium text-[#131E19] focus:outline-none focus:border-[#102E22] focus:bg-white transition-colors"
                    />
                  </div>

                  <div>
                    <label htmlFor="su-slug" className="block font-semibold text-[#131E19] mb-1.5">
                      رابط المنيو العام (إنجليزي فقط) *
                    </label>
                    <input
                      id="su-slug"
                      name="slug"
                      type="text"
                      required
                      dir="ltr"
                      minLength={3}
                      maxLength={40}
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      enterKeyHint="next"
                      value={slug}
                      onChange={(e) => {
                        setSlugTouched(true);
                        setSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''));
                      }}
                      placeholder="rashfa-coffee"
                      className="w-full min-h-[42px] px-3.5 bg-[#F8F7F4] border border-[#E5E0D5] rounded-xl font-mono text-sm font-semibold text-[#102E22] focus:outline-none focus:border-[#102E22] focus:bg-white transition-colors"
                    />
                    <div className="flex items-center justify-between gap-2 mt-1.5 text-[11px]">
                      <span dir="ltr" className="font-mono text-[#5A6560] truncate">
                        {originHost}/m/{slug || 'your-cafe'}
                      </span>
                      {slugState.message && (
                        <span
                          className={`font-semibold shrink-0 ${
                            slugState.available === true
                              ? 'text-emerald-700'
                              : slugState.available === false
                              ? 'text-rose-600'
                              : 'text-[#5A6560]'
                          }`}
                        >
                          {slugState.message}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                <fieldset className="space-y-2">
                  <legend className="block font-semibold text-[#131E19] mb-1.5">نشاطك إيه؟ (ممكن أكتر من واحد)</legend>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                    {BUSINESS_TYPES.map((bt) => (
                      <button
                        key={bt}
                        type="button"
                        aria-pressed={businessTypes.includes(bt)}
                        onClick={() =>
                          setBusinessTypes((prev) => {
                            return prev.includes(bt) ? prev.filter((x) => x !== bt) : [...prev, bt];
                          })
                        }
                        className={`rounded-xl border p-2.5 text-right transition-colors ${
                          businessTypes.includes(bt)
                            ? 'bg-[#EEF3F0] border-[#102E22] ring-2 ring-[#102E22]/15'
                            : 'bg-[#F8F7F4] border-[#E5E0D5] hover:bg-white'
                        }`}
                      >
                        <span aria-hidden="true" className="block text-xl">{BUSINESS_SETUP[bt].icon}</span>
                        <span className="block text-xs font-bold text-[#131E19]">{bt}</span>
                        <span className="block text-[11px] text-[#5A6560] mt-0.5">{BUSINESS_SETUP[bt].hint}</span>
                      </button>
                    ))}
                  </div>
                </fieldset>

                <fieldset className="space-y-2">
                  <legend className="block font-semibold text-[#131E19] mb-1.5">استخدمت نظام كاشير قبل كده؟</legend>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {(
                      [
                        ['simple', '🌱 لا، أول مرة', 'شاشات بسيطة، ونشغّل لك ما يناسب نشاطك فقط.'],
                        ['pro', '⭐ نعم، عندي خبرة', 'الشاشة الاحترافية وكل المميزات من البداية.'],
                      ] as const
                    ).map(([v, label, hint]) => (
                      <button
                        key={v}
                        type="button"
                        aria-pressed={level === v}
                        onClick={() => setLevel(v)}
                        className={`rounded-xl border p-2.5 text-right transition-colors ${
                          level === v
                            ? 'bg-[#EEF3F0] border-[#102E22] ring-2 ring-[#102E22]/15'
                            : 'bg-[#F8F7F4] border-[#E5E0D5] hover:bg-white'
                        }`}
                      >
                        <span className="block text-xs font-bold text-[#131E19]">{label}</span>
                        <span className="block text-[11px] text-[#5A6560] mt-0.5">{hint}</span>
                      </button>
                    ))}
                  </div>
                  <p className="text-[11px] text-[#5A6560]">تقدر تغيّر كل هذا بعدين من الإعدادات.</p>
                </fieldset>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="su-curr" className="block font-semibold text-[#131E19] mb-1.5">
                      الدولة والعملة
                    </label>
                    <select
                      id="su-curr"
                      name="currency"
                      value={currencyCode}
                      onChange={(e) => handleCurrencyChange(e.target.value as CurrencyCode)}
                      className="w-full min-h-[42px] px-3 bg-[#F8F7F4] border border-[#E5E0D5] rounded-xl text-xs font-semibold text-[#131E19] focus:outline-none focus:border-[#102E22] focus:bg-white"
                    >
                      {SUPPORTED_CURRENCIES.map((c) => (
                        <option key={c.code} value={c.code}>
                          {c.flag} {c.nameAr} ({c.symbol})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label htmlFor="su-vat" className="block font-semibold text-[#131E19] mb-1.5">
                      الضريبة (VAT {selectedCurrency.defaultVat}%)
                    </label>
                    <select
                      id="su-vat"
                      name="vat-mode"
                      value={vatMode}
                      onChange={(e) => setVatMode(e.target.value as VatMode)}
                      className="w-full min-h-[42px] px-3 bg-[#F8F7F4] border border-[#E5E0D5] rounded-xl text-xs font-semibold text-[#131E19] focus:outline-none focus:border-[#102E22] focus:bg-white"
                    >
                      <option value="exclusive">تُضاف على السعر</option>
                      <option value="inclusive">شاملة في السعر</option>
                      <option value="none">بدون ضريبة</option>
                    </select>
                  </div>
                </div>

                {/* Emoji picker */}
                <div>
                  <span className="block font-semibold text-[#131E19] mb-1.5">أيقونة الهوية المبدئية</span>
                  <div className="flex flex-wrap gap-1.5">
                    {emojiChoices.map((em) => (
                      <button
                        key={em}
                        type="button"
                        aria-pressed={logoEmoji === em}
                        onClick={() => setPickedEmoji(em)}
                        className={`w-10 h-10 rounded-xl border text-lg flex items-center justify-center transition-colors ${
                          logoEmoji === em
                            ? 'bg-[#EEF3F0] border-[#102E22] ring-2 ring-[#102E22]/15'
                            : 'bg-[#F8F7F4] border-[#E5E0D5] hover:bg-white'
                        }`}
                      >
                        {em}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Account Credentials (Phone = Username) */}
                <div className="pt-3 border-t border-[#E5E0D5] grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <label htmlFor="su-owner" className="block font-semibold text-[#131E19] mb-1.5">
                      اسم المدير / المالك
                    </label>
                    <input
                      id="su-owner"
                      name="name"
                      type="text"
                      autoComplete="name"
                      enterKeyHint="next"
                      value={ownerName}
                      onChange={(e) => setOwnerName(e.target.value)}
                      placeholder="مثال: أحمد العتيبي"
                      className="w-full min-h-[42px] px-3.5 bg-[#F8F7F4] border border-[#E5E0D5] rounded-xl text-sm font-medium text-[#131E19] focus:outline-none focus:border-[#102E22] focus:bg-white transition-colors"
                    />
                  </div>
                  <div>
                    <label htmlFor="su-phone" className="block font-semibold text-[#131E19] mb-1.5">
                      رقم الهاتف للدخول (اسم المستخدم) *
                    </label>
                    <input
                      id="su-phone"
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
                    {phoneState.message ? (
                      <p
                        className={`mt-1.5 text-[11px] font-semibold ${
                          phoneState.available === true
                            ? 'text-emerald-700'
                            : phoneState.available === false
                            ? 'text-rose-600'
                            : 'text-[#5A6560]'
                        }`}
                      >
                        {phoneState.message}
                      </p>
                    ) : (
                      <p className="mt-1.5 text-[11px] text-[#5A6560]">
                        يقبل أي رقم هاتف عادي ويُستخدم كاسم مستخدم لتسجيل الدخول
                      </p>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <label htmlFor="su-pass" className="block font-semibold text-[#131E19] mb-1.5">
                      كلمة المرور (6 أحرف فأكثر) *
                    </label>
                    <div className="relative">
                      <input
                        id="su-pass"
                        name="new-password"
                        type={showPassword ? 'text' : 'password'}
                        required
                        minLength={6}
                        maxLength={72}
                        autoComplete="new-password"
                        enterKeyHint="next"
                        dir="ltr"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="••••••••"
                        className="w-full min-h-[42px] pr-3.5 pl-12 bg-[#F8F7F4] border border-[#E5E0D5] rounded-xl font-mono text-sm font-semibold text-right text-[#131E19] focus:outline-none focus:border-[#102E22] focus:bg-white transition-colors"
                      />
                      <button
                        type="button"
                        aria-pressed={showPassword}
                        onClick={() => setShowPassword((v) => !v)}
                        aria-label={showPassword ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
                        className="absolute inset-y-0 left-1.5 my-auto px-2 h-8 rounded-lg hover:bg-[#EFECE4] text-[11px] font-semibold text-[#4A5550] flex items-center justify-center"
                      >
                        {showPassword ? 'إخفاء' : 'إظهار'}
                      </button>
                    </div>
                  </div>

                  <div>
                    <label htmlFor="su-pin" className="block font-semibold text-[#131E19] mb-1.5">
                      رمز PIN السري للمالك (4-8 أرقام) *
                    </label>
                    <div className="relative">
                      <input
                        id="su-pin"
                        name="owner-pin"
                        type={showPin ? 'text' : 'password'}
                        inputMode="numeric"
                        autoComplete="off"
                        pattern="[0-9]{4,8}"
                        required
                        enterKeyHint="done"
                        dir="ltr"
                        maxLength={8}
                        value={ownerPin}
                        onChange={(e) => setOwnerPin(normalizeAsciiDigits(e.target.value).slice(0, 8))}
                        placeholder="أدخل 4-8 أرقام خاصة بك"
                        className="w-full min-h-[42px] pr-3.5 pl-12 bg-[#F8F7F4] border border-[#E5E0D5] rounded-xl font-mono text-sm font-semibold text-[#102E22] focus:outline-none focus:border-[#102E22] focus:bg-white transition-colors"
                      />
                      <button
                        type="button"
                        aria-pressed={showPin}
                        onClick={() => setShowPin((v) => !v)}
                        aria-label={showPin ? 'إخفاء رمز PIN' : 'إظهار رمز PIN'}
                        className="absolute inset-y-0 left-1.5 my-auto px-2 h-8 rounded-lg hover:bg-[#EFECE4] text-[11px] font-semibold text-[#4A5550] flex items-center justify-center"
                      >
                        {showPin ? 'إخفاء' : 'إظهار'}
                      </button>
                    </div>
                    <p className="text-[11px] text-[#5A6560] mt-1.5">
                      يُستخدم لفتح الكاشير واستعادة الحساب — تجنب الأرقام السهلة مثل 1234.
                    </p>
                  </div>
                </div>

                <label className="flex items-center gap-2.5 pt-1 cursor-pointer font-semibold text-[#131E19]">
                  <input name="signup_page_checkbox_1"
                    type="checkbox"
                    checked={seedStarterMenu}
                    onChange={(e) => setSeedStarterMenu(e.target.checked)}
                    className="w-4 h-4 accent-[#102E22] rounded"
                  />
                  <span>إضافة 4 أصناف بداية جاهزة لتجربة الكاشير والمنيو فوراً</span>
                </label>

                <button
                  type="submit"
                  disabled={
                    submitting ||
                    !cloudReady ||
                    phoneState.available === false ||
                    slugState.available === false
                  }
                  className="btn btn-primary btn-lg w-full shadow-sm"
                >
                  <span>
                    {submitting
                      ? 'جاري إنشاء حسابك وتفعيل التجربة...'
                      : 'إنشاء الحساب وتفعيل 7 أيام مجاناً'}
                  </span>
                  <IconArrowLeft className="w-4 h-4" />
                </button>

                <p className="text-center text-[11px] text-[#5A6560]">
                  بإنشاء حسابك فإنك توافق على{' '}
                  <Link to="/terms" className="text-[#102E22] font-semibold hover:underline">
                    الشروط والأحكام
                  </Link>{' '}
                  و
                  <Link to="/privacy" className="text-[#102E22] font-semibold hover:underline">
                    سياسة الخصوصية
                  </Link>
                  .
                </p>
              </form>

              <p className="text-center text-xs font-medium text-[#5A6560] pt-1 border-t border-[#F0EDE6]">
                لديك حساب بالفعل؟{' '}
                <Link to="/login" className="text-[#102E22] font-bold hover:underline">
                  سجّل الدخول من هنا
                </Link>
              </p>
        </div>

        {/* Side Trial Summary Card */}
        <aside className="lg:col-span-5 space-y-5">
          <div className="bg-[#102E22] text-white rounded-3xl p-6 sm:p-7 space-y-5 border border-[#1E4D3B]/60 landing-device-shadow">
            <div className="space-y-2">
              <span className="inline-block px-3 py-0.5 rounded-full bg-[#E5B976] text-[#102E22] text-[11px] font-bold">
                مجاناً بالكامل لمدة 7 أيام
              </span>
              <h2 className="text-lg font-bold text-white leading-[1.4]">
                ماذا يشمل حسابك التجريبي المجاني؟
              </h2>
            </div>

            <ul className="space-y-2.5 text-xs sm:text-[13px] text-emerald-50/95 font-medium">
              <li className="flex items-start gap-2">
                <IconCheck className="w-4 h-4 text-[#E5B976] shrink-0 mt-0.5" />
                <span>كاشير فائق السرعة يعمل أونلاين وأوفلاين (قطاعي وجملة وآجل)</span>
              </li>
              <li className="flex items-start gap-2">
                <IconCheck className="w-4 h-4 text-[#E5B976] shrink-0 mt-0.5" />
                <span>
                  رابط منيو إلكتروني فوري{' '}
                  <code dir="ltr" className="bg-white/15 px-1.5 py-0.5 rounded font-mono text-[11px]">
                    /m/{slug || 'your-sweets'}
                  </code>
                </span>
              </li>
              <li className="flex items-start gap-2">
                <IconCheck className="w-4 h-4 text-[#E5B976] shrink-0 mt-0.5" />
                <span>شاشة التحضير وتشغيل ما يناسب نشاطك من المميزات</span>
              </li>
              <li className="flex items-start gap-2">
                <IconCheck className="w-4 h-4 text-[#E5B976] shrink-0 mt-0.5" />
                <span>مخزون المواد الخام وخصم المقادير تلقائياً عند البيع</span>
              </li>
              <li className="flex items-start gap-2">
                <IconCheck className="w-4 h-4 text-[#E5B976] shrink-0 mt-0.5" />
                <span>فواتير ضريبية (هيئة الزكاة والضريبة) + طباعة حرارية مباشرة</span>
              </li>
              <li className="flex items-start gap-2">
                <IconCheck className="w-4 h-4 text-[#E5B976] shrink-0 mt-0.5" />
                <span>حسابات المحلات والموردين وكشوف الحساب وأعمار الديون والخزينة</span>
              </li>
              <li className="flex items-start gap-2">
                <IconCheck className="w-4 h-4 text-[#E5B976] shrink-0 mt-0.5" />
                <span>بطاقة ولاء رقمية وكوبونات خصم وتقييمات عملاء</span>
              </li>
              <li className="flex items-start gap-2">
                <IconCheck className="w-4 h-4 text-[#E5B976] shrink-0 mt-0.5" />
                <span>حتى 50 فرع و100 موظف و9,999 صنف</span>
              </li>
            </ul>

            <div className="rounded-2xl bg-white/10 border border-white/15 p-3.5 text-xs text-emerald-100/90 leading-[1.8] flex items-start gap-2.5">
              <IconShieldCheck className="w-4 h-4 text-[#E5B976] shrink-0 mt-1" />
              <span>
                جميع بيانات محلك معزولة بالكامل في السحابة، ويمكنك ترقية الباقة أو تنزيل نسخة احتياطية من بياناتك في أي وقت.
              </span>
            </div>
          </div>

          <div className="bg-white rounded-3xl border border-[#E5E0D5] p-6 space-y-3 landing-card-elevated">
            <h3 className="font-bold text-sm text-[#131E19]">تريد تجربة سريعة بدون إنشاء حساب؟</h3>
            <p className="landing-prose text-xs text-[#4A5550] leading-[1.8]">
              ادخل فوراً إلى معمل حلويات تجريبي جاهز بالأصناف والحسابات لاستكشاف الشاشات قبل تسجيل معملك.
            </p>
            <button
              type="button"
              disabled={submitting}
              onClick={() => void handleTryDemo()}
              className="btn btn-secondary btn-md w-full"
            >
              <IconPlay className="w-3.5 h-3.5 text-[#102E22]" />
              <span>{submitting ? 'جاري فتح المعاينة...' : 'فتح المعاينة التجريبية الفورية'}</span>
            </button>
          </div>
        </aside>
      </div>
    </main>
  );
}

export default SignupPage;
