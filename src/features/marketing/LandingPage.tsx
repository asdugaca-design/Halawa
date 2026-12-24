import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  DEFAULT_PLAN_MATRIX,
  DEFAULT_SUPPORT_WHATSAPP,
  SAAS_FEATURE_CATALOG,
  type PlanId,
} from '../../contracts/constants';
import { BentoProofGrid, HeroProductStage } from './HeroProductStage';
import {
  BrandMarkIcon,
  IconArrowLeft,
  IconBox,
  IconCheck,
  IconChevronDown,
  IconClose,
  IconGlobe,
  IconLayers,
  IconMenu,
  IconMinus,
  IconPlay,
  IconPrinter,
  IconReceiptTax,
  IconShieldCheck,
  IconStoreBranch,
  IconUsers,
} from './LandingIcons';
import { BusinessFitAndRoiSection, LandingShowcase } from './LandingShowcase';
import { ensureLandingFontsLoaded } from '../../services/landingFonts';

const READINESS_SPECS = [
  {
    Icon: IconReceiptTax,
    title: 'فوترة ZATCA معتمدة',
    meta: 'المرحلة 1 و 2 — TLV QR و UBL XML',
  },
  {
    Icon: IconPrinter,
    title: 'طباعة حرارية ESC/POS',
    meta: 'دعم 80mm / 58mm وفتح درج النقد',
  },
  {
    Icon: IconGlobe,
    title: '10 عملات عربية وعالمية',
    meta: 'ضريبة مضافة، شاملة، أو معفاة',
  },
  {
    Icon: IconShieldCheck,
    title: 'عزل سحابي Multi-Tenant RLS',
    meta: 'حماية وصلاحيات مستقلة لكل منشأة',
  },
];

const BEFORE_AFTER_ROWS = {
  legacy: [
    'توقف البيع وتعطّل طابور الكاشير فور انقطاع الإنترنت.',
    '4 اشتراكات منفصلة للكاشير ومنيو QR وشاشة المطبخ والمخزون.',
    'منيو PDF بطيء لا يدعم الإضافات ولا يرتبط بالمطبخ أو المخزون.',
    'تقارير مبيعات عامة لا تكشف نسبة تكلفة الطعام أو صافي الربح الحقيقي.',
    'إصدار يدوي مرهق للفواتير الضريبية وإشعارات المرتجع لـ ZATCA.',
  ],
  nuzum: [
    'استمرارية بيع 100% محلياً (Offline-First) ومزامنة سحابية تلقائية بالترتيب.',
    'منظومة واحدة متكاملة في باقة واحدة توفّر حتى 60% من التكلفة الشهرية.',
    'منيو QR فائق الخفة مرتبط مباشرة بالبيجر الحي وبطاقة الولاء الرقمية.',
    'خصم آلي لمكونات الوصفات (BOM) وكشف لحظي للربح الصافي وصافي الضريبة.',
    'فوترة ZATCA مدمجة بسلسلة ICV وPIH وإشعارات دائنة فورية للمرتجعات.',
  ],
};

const PLAN_CARDS: Array<{
  id: PlanId;
  title: string;
  subtitle: string;
  recommended?: boolean;
}> = [
  { id: 'free', title: 'تجريبي (Free)', subtitle: 'للأكشاك والمشاريع الناشئة في بدايتها' },
  { id: 'basic', title: 'أساسي (Basic)', subtitle: 'للمقاهي والمطاعم حتى فرعين' },
  { id: 'pro', title: 'احترافي (Pro)', subtitle: 'الخيار الأفضل للمطاعم المتنامية', recommended: true },
  {
    id: 'enterprise',
    title: 'مؤسسات (Enterprise)',
    subtitle: 'للسلاسل والفروع المتعددة — تجربة 7 أيام مجاناً',
  },
];

const FAQ_ITEMS = [
  {
    q: 'ماذا أحصل عليه فور إنشاء حساب مجاني جديد؟',
    a: 'يُفتح لك حسابك السحابي فوراً على أعلى باقة (المؤسسات Enterprise) لمدة 7 أيام مجانية كاملة بجميع المميزات الـ 12 مفتوحة، شاملة الفرع الرئيسي، شاشة الكاشير، شاشة المطبخ KDS، ورابط منيو QR الحي جاهزاً للمشاركة بدون بطاقة ائتمان.',
  },
  {
    q: 'هل يتوقف الكاشير أو الطباعة إذا انقطع الإنترنت في المحل؟',
    a: 'لا يتوقف أبداً. يعمل التطبيق بمعمارية Offline-First (PWA + IndexedDB)، فيستمر في إصدار الفواتير وطباعة الإيصالات الحرارية وخصم المخزون محلياً، ثم يرفع كافة العمليات للسحابة تلقائياً بالترتيب فور عودة الاتصال.',
  },
  {
    q: 'هل يعمل النظام على أجهزة الآيباد وأجهزة الكاشير الحالية وطابعات USB؟',
    a: 'نعم، يعمل مباشرة عبر متصفح Chrome أو Edge أو Safari على أي جهاز Windows أو Mac أو iPad أو Android، ويدعم الطابعات الحرارية 80mm و58mm سواء عبر الطباعة المباشرة من المتصفح أو عبر طباعة ESC/POS (WebUSB / WebSerial / شبكة LAN).',
  },
  {
    q: 'هل يدعم النظام تعدد العملات وضرائب الدول العربية؟',
    a: 'نعم، يدعم 10 عملات عربية (الريال السعودي، الدرهم الإماراتي، الدينار الكويتي، الريال القطري، الدينار البحريني، الريال العماني، الجنيه المصري، الدينار الأردني، الليرة السورية، والدينار العراقي) مع ضبط الضريبة تلقائياً (مضافة، شاملة، أو بدون ضريبة).',
  },
  {
    q: 'ماذا يحدث لبياناتي بعد انتهاء فترة التجربة المجانية (7 أيام)؟',
    a: 'تبقى جميع أصنافك وأسعارك وفواتيرك وتقاريرك محفوظة بأمان تام في السحابة، ويمكنك اختيار الباقة المناسبة لحجم عملك والتواصل معنا لتفعيلها والاستمرار فوراً من حيث توقفت.',
  },
  {
    q: 'هل يمكنني إدارة عدة فروع وموظفين بصلاحيات محددة؟',
    a: 'نعم، يمكنك إنشاء حسابات مستقلة لكل كاشير ومشرف فرع بصلاحيات دقيقة (البيع، الخصم، المرتجع، المصروفات، المشتريات، التقارير)، مع قفل شاشة الكاشير برمز PIN وطلب موافقة المشرف على العمليات الحساسة.',
  },
];

const NAV_LINKS = [
  { href: '#architecture', label: 'البنية الهندسية' },
  { href: '#interactive-studio', label: 'جرّب الشاشات' },
  { href: '#comparison', label: 'المقارنة' },
  { href: '#pricing', label: 'الباقات والأسعار' },
  { href: '#faq', label: 'الأسئلة الشائعة' },
];

export function LandingPage() {
  const navigate = useNavigate();
  const faqSectionRef = useRef<HTMLElement>(null);
  const desktopNavRef = useRef<HTMLElement>(null);
  const [launchingDemo, setLaunchingDemo] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [annualBilling, setAnnualBilling] = useState(false);
  const [selectedPlan, setSelectedPlan] = useState<PlanId>('pro');
  const [hoveredPlan, setHoveredPlan] = useState<PlanId | null>(null);
  const [showCompareTable, setShowCompareTable] = useState(false);
  const [allFaqsOpen, setAllFaqsOpen] = useState(false);
  const activePlan: PlanId = hoveredPlan ?? selectedPlan;

  const salesWhatsAppUrl = `https://wa.me/${DEFAULT_SUPPORT_WHATSAPP}?text=${encodeURIComponent(
    'مرحباً فريق حلويات POS SaaS، أرغب بالاستفسار عن الباقات والتجربة المجانية.'
  )}`;

  useEffect(() => {
    ensureLandingFontsLoaded();
  }, []);

  useEffect(() => {
    if (!mobileNavOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileNavOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileNavOpen]);

  // Native CSS scroll-target-group aria-current mirror + IntersectionObserver fallback for Safari/Firefox
  useEffect(() => {
    const nav = desktopNavRef.current;
    if (!nav || typeof window === 'undefined') return;
    const links = Array.from(nav.querySelectorAll<HTMLAnchorElement>('a[href^="#"]'));
    if (links.length === 0) return;

    const supportsNative =
      typeof CSS !== 'undefined' &&
      typeof CSS.supports === 'function' &&
      CSS.supports('scroll-target-group: auto');

    if (supportsNative) {
      const syncAriaCurrent = () => {
        const currentLink = nav.querySelector('a:target-current');
        links.forEach((link) => {
          link.setAttribute('aria-current', link === currentLink ? 'true' : 'false');
        });
      };
      syncAriaCurrent();
      document.addEventListener('scrollend', syncAriaCurrent);
      return () => document.removeEventListener('scrollend', syncAriaCurrent);
    }

    const sectionIds = links.map((l) => l.getAttribute('href')?.slice(1) || '').filter(Boolean);
    const sections = sectionIds
      .map((id) => document.getElementById(id))
      .filter((el): el is HTMLElement => Boolean(el));
    if (sections.length === 0 || typeof IntersectionObserver === 'undefined') return;

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const activeHash = `#${entry.target.id}`;
          links.forEach((link) => {
            const isActive = link.getAttribute('href') === activeHash;
            link.classList.toggle('target-current', isActive);
            link.setAttribute('aria-current', isActive ? 'true' : 'false');
          });
        }
      },
      { rootMargin: '-45% 0px -45% 0px', threshold: 0 }
    );
    sections.forEach((sec) => observer.observe(sec));
    return () => observer.disconnect();
  }, []);

  const handleTryDemo = async () => {
    if (launchingDemo) return;
    setLaunchingDemo(true);
    try {
      const { useAuthStore } = await import('../../stores/authStore');
      const res = await useAuthStore.getState().enterInteractiveDemo();
      if (res.ok) {
        navigate('/home');
      } else {
        navigate('/login');
      }
    } catch {
      navigate('/login');
    } finally {
      setLaunchingDemo(false);
    }
  };

  const syncFaqButtonState = () => {
    const items = faqSectionRef.current?.querySelectorAll('details');
    if (!items || items.length === 0) return;
    setAllFaqsOpen(Array.from(items).every((d) => d.open));
  };

  const handleToggleAllFaqs = () => {
    const items = faqSectionRef.current?.querySelectorAll('details');
    if (!items) return;
    const nextOpen = !allFaqsOpen;
    items.forEach((d) => {
      d.open = nextOpen;
    });
    setAllFaqsOpen(nextOpen);
  };

  const formatPlanPrice = (monthlyPrice: number) => {
    if (monthlyPrice === 0) return 0;
    return annualBilling ? Math.round(monthlyPrice * 0.8) : monthlyPrice;
  };

  return (
    <div className="landing-shell min-h-screen flex flex-col overflow-x-clip">
      {/* Executive Alabaster Translucent Header */}
      <header className="sticky top-0 z-40 bg-[#F8F7F4]/[0.92] backdrop-blur-md border-b border-[#E5E0D5]">
        <div className="max-w-6xl mx-auto px-3 sm:px-6 min-h-[64px] sm:min-h-[68px] py-2 flex items-center justify-between gap-2 sm:gap-3">
          <Link to="/" className="flex items-center gap-2 sm:gap-3 min-w-0 shrink">
            <BrandMarkIcon className="w-8 h-8 sm:w-9 sm:h-9 text-[#102E22] shrink-0" />
            <div className="min-w-0">
              <span className="landing-display block font-bold text-sm sm:text-base text-[#131E19] leading-snug truncate">
                حلويات POS
              </span>
              <span className="hidden sm:block text-[11px] font-medium text-[#5A6560] leading-tight truncate">
                منصة نقاط البيع والمنيو السحابي
              </span>
            </div>
          </Link>

          <nav
            ref={desktopNavRef}
            aria-label="أقسام الصفحة"
            className="landing-nav hidden lg:flex items-center gap-1"
          >
            {NAV_LINKS.map((item) => (
              <a key={item.href} href={item.href} className="landing-nav-link">
                {item.label}
              </a>
            ))}
          </nav>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <Link to="/login" className="hidden sm:inline-flex btn btn-secondary btn-sm sm:btn-md">
              تسجيل الدخول
            </Link>
            <Link to="/signup" className="btn btn-primary btn-sm sm:btn-md">
              ابدأ مجاناً
            </Link>
            <button
              type="button"
              aria-label={mobileNavOpen ? 'إغلاق قائمة التنقل' : 'فتح قائمة التنقل'}
              aria-expanded={mobileNavOpen}
              onClick={() => setMobileNavOpen((v) => !v)}
              className="lg:hidden inline-flex items-center justify-center w-10 h-10 sm:w-11 sm:h-11 rounded-xl bg-white border border-[#E5E0D5] text-[#131E19] hover:bg-[#F2EFE9] transition-colors shrink-0"
            >
              {mobileNavOpen ? <IconClose className="w-5 h-5" /> : <IconMenu className="w-5 h-5" />}
            </button>
          </div>
        </div>

        {mobileNavOpen && (
          <nav
            aria-label="قائمة الجوال"
            className="lg:hidden border-t border-[#E5E0D5] bg-white px-4 py-4 space-y-1.5 shadow-lg"
          >
            {NAV_LINKS.map((item) => (
              <a
                key={item.href}
                href={item.href}
                onClick={() => setMobileNavOpen(false)}
                className="block px-3 py-2.5 rounded-xl text-sm font-semibold text-[#131E19] hover:bg-[#F8F7F4]"
              >
                {item.label}
              </a>
            ))}
            <div className="grid grid-cols-2 gap-2 pt-2 border-t border-[#E5E0D5]">
              <Link
                to="/login"
                onClick={() => setMobileNavOpen(false)}
                className="btn btn-secondary btn-sm w-full"
              >
                تسجيل الدخول
              </Link>
              <Link
                to="/signup"
                onClick={() => setMobileNavOpen(false)}
                className="btn btn-primary btn-sm w-full"
              >
                ابدأ مجاناً
              </Link>
            </div>
            <a
              href={salesWhatsAppUrl}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => setMobileNavOpen(false)}
              className="block px-3 py-2.5 rounded-xl text-sm font-semibold text-[#102E22] bg-[#F2EFE9]"
            >
              تواصل مع المبيعات عبر واتساب
            </a>
          </nav>
        )}
      </header>

      <main className="flex-1">
        {/* Flagship Asymmetric Hero Section */}
        <section className="landing-hero-surface border-b border-[#E5E0D5]">
          <div className="max-w-6xl mx-auto px-4 sm:px-6 pt-12 pb-16 sm:pt-20 sm:pb-24">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-center">
              {/* Hero Editorial Copy */}
              <div className="lg:col-span-6 space-y-6 landing-hero-copy">
                <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-white border border-[#E5E0D5] text-[#102E22] text-xs font-semibold shadow-sm">
                  <span className="w-2 h-2 rounded-full bg-[#B87324] shrink-0" aria-hidden="true" />
                  <span>تجربة مجانية 7 أيام على باقة المؤسسات دون بطاقة ائتمان</span>
                </div>

                <h1 className="text-[clamp(2rem,1.35rem+2.35vw,3.3rem)] font-bold text-[#131E19] leading-[1.28]">
                  نظام الكاشير والمنيو السحابي الذي يعمل مع مطعمك{' '}
                  <span className="text-[#184433]">حتى عند انقطاع الإنترنت</span>
                </h1>

                <p className="landing-prose text-[0.95rem] sm:text-[1.0625rem] text-[#4A5550] leading-[1.85] max-w-[54ch]">
                  اجمع الكاشير السريع، منيو QR بالبيجر الحي وبطاقة الولاء، شاشة المطبخ KDS، خصم
                  المخزون بالوصفات، وفوترة ZATCA الضريبية في منصة عربية واحدة — جهّز فرعك وابدأ
                  البيع خلال دقيقة.
                </p>

                <div className="flex flex-wrap items-center gap-3 pt-1">
                  <Link to="/signup" className="btn btn-primary btn-lg px-6 shadow-sm">
                    <span>أنشئ حساب مطعمك مجاناً</span>
                    <IconArrowLeft className="w-4 h-4" />
                  </Link>
                  <button
                    type="button"
                    disabled={launchingDemo}
                    onClick={() => void handleTryDemo()}
                    className="btn btn-secondary btn-lg px-5"
                  >
                    <IconPlay className="w-3.5 h-3.5 text-[#102E22]" />
                    <span>
                      {launchingDemo ? 'جاري فتح المعاينة...' : 'جرّب الكاشير بدون تسجيل'}
                    </span>
                  </button>
                </div>

                <ul className="pt-2 flex flex-wrap items-center gap-x-6 gap-y-2.5 text-xs sm:text-[13px] font-medium text-[#4A5550]">
                  {[
                    'تفعيل فوري خلال 30 ثانية',
                    'يعمل على الآيباد والويندوز',
                    'منيو QR حيّ جاهز للطباعة',
                  ].map((item) => (
                    <li key={item} className="inline-flex items-center gap-2">
                      <IconCheck className="w-4 h-4 text-[#184433] shrink-0" />
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
              </div>

              {/* Hero Multi-Device Flagship Product Stage */}
              <div className="lg:col-span-6 lg:pb-6 landing-hero-stage">
                <HeroProductStage />
              </div>
            </div>
          </div>
        </section>

        {/* Architectural Industry Readiness & Compliance Strip */}
        <section aria-label="المعايير التشغيلية والجاهزية" className="bg-white border-b border-[#E5E0D5]">
          <div className="max-w-6xl mx-auto px-4 sm:px-6 py-6">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5 lg:gap-0 lg:divide-x lg:divide-x-reverse lg:divide-[#E5E0D5]">
              {READINESS_SPECS.map(({ Icon, title, meta }) => (
                <div key={title} className="flex items-center gap-3.5 lg:px-5 first:lg:pr-0 last:lg:pl-0">
                  <span className="w-10 h-10 rounded-xl bg-[#F8F7F4] border border-[#E5E0D5] text-[#102E22] flex items-center justify-center shrink-0">
                    <Icon className="w-5 h-5" />
                  </span>
                  <div className="min-w-0">
                    <p className="text-[13px] font-bold text-[#131E19] truncate">{title}</p>
                    <p className="text-xs font-medium text-[#5A6560] truncate">{meta}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Bento Architectural Proof Grid */}
        <BentoProofGrid />

        {/* Interactive 4-Screen Live Product Studio */}
        <LandingShowcase />

        {/* Executive Before vs. After Comparison */}
        <section
          id="comparison"
          tabIndex={-1}
          aria-labelledby="comparison-heading"
          className="scroll-mt-20 max-w-6xl mx-auto px-4 sm:px-6 py-16 sm:py-24 space-y-10"
        >
          <div className="max-w-2xl space-y-3">
            <h2
              id="comparison-heading"
              className="text-[clamp(1.6rem,1.25rem+1.4vw,2.25rem)] font-bold text-[#131E19] leading-[1.32]"
            >
              لماذا ينتقل أصحاب المطاعم من الأنظمة المتفرقة إلى حلويات POS؟
            </h2>
            <p className="landing-prose text-sm sm:text-base text-[#4A5550] leading-[1.85]">
              مقارنة مباشرة بين الاعتماد على اشتراكات متفرقة وبين إدارة مشروعك من منصة موحدة سريعة.
            </p>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-stretch">
            {/* Legacy Systems */}
            <div className="rounded-3xl bg-white border border-[#E5E0D5] p-6 sm:p-8 space-y-5 landing-card-elevated">
              <div className="flex items-center justify-between gap-2 border-b border-[#E5E0D5] pb-4">
                <div>
                  <p className="text-xs font-semibold text-[#6B7570]">قبل التوحيد</p>
                  <h3 className="text-lg font-bold text-[#131E19] mt-0.5">
                    الأنظمة التقليدية المتفرقة
                  </h3>
                </div>
                <span className="px-3 py-1 rounded-lg bg-[#F8F7F4] border border-[#E5E0D5] text-xs font-semibold text-[#5A6560] shrink-0">
                  تكلفة وتشتّت أعلى
                </span>
              </div>
              <ul className="space-y-3.5 text-xs sm:text-sm text-[#4A5550] leading-[1.8]">
                {BEFORE_AFTER_ROWS.legacy.map((row) => (
                  <li key={row} className="flex items-start gap-3">
                    <span className="w-5 h-5 rounded-full bg-[#F2EFE9] text-[#8E9690] inline-flex items-center justify-center shrink-0 mt-1">
                      <IconMinus className="w-3.5 h-3.5" />
                    </span>
                    <span>{row}</span>
                  </li>
                ))}
              </ul>
            </div>

            {/* Nuzum POS Unified */}
            <div className="rounded-3xl bg-[#102E22] text-white border border-[#1E4D3B]/60 p-6 sm:p-8 space-y-5 landing-device-shadow">
              <div className="flex items-center justify-between gap-2 border-b border-white/15 pb-4">
                <div>
                  <p className="text-xs font-semibold text-[#E5B976]">منظومة واحدة متكاملة</p>
                  <h3 className="text-lg font-bold text-white mt-0.5">منصة حلويات POS السحابية</h3>
                </div>
                <span className="px-3 py-1 rounded-lg bg-[#E5B976] text-[#102E22] text-xs font-bold shrink-0">
                  جاهز للتوسّع
                </span>
              </div>
              <ul className="space-y-3.5 text-xs sm:text-sm text-emerald-50/95 leading-[1.8]">
                {BEFORE_AFTER_ROWS.nuzum.map((row) => (
                  <li key={row} className="flex items-start gap-3">
                    <span className="w-5 h-5 rounded-full bg-[#E5B976]/20 text-[#E5B976] inline-flex items-center justify-center shrink-0 mt-1">
                      <IconCheck className="w-3.5 h-3.5" />
                    </span>
                    <span>{row}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </section>

        {/* Business Type Fit & Interactive ROI Calculator */}
        <BusinessFitAndRoiSection />

        {/* 3-Step Onboarding Sequence */}
        <section
          id="steps"
          className="scroll-mt-20 max-w-6xl mx-auto px-4 sm:px-6 py-16 sm:py-24 space-y-10"
        >
          <div className="max-w-2xl space-y-3">
            <h2 className="text-[clamp(1.6rem,1.25rem+1.4vw,2.25rem)] font-bold text-[#131E19] leading-[1.32]">
              انتقل إلى حلويات خلال 3 دقائق فقط
            </h2>
            <p className="landing-prose text-sm sm:text-base text-[#4A5550] leading-[1.85]">
              لا توجد رسوم تأسيس ولا حاجة لمندوب تركيب — كل خطوة واضحة وتلقائية.
            </p>
          </div>

          <ol className="relative grid grid-cols-1 md:grid-cols-3 gap-6">
            {[
              {
                num: '01',
                title: 'أنشئ حساب منشأتك مجاناً',
                desc: 'سجّل اسم المطعم ورقم الجوال واختر رابط المنيو المميز (/m/your-cafe) وعملتك، فتُفتح لك 7 أيام مجانية على باقة المؤسسات فوراً.',
              },
              {
                num: '02',
                title: 'خصّص أصنافك أو ابدأ بالجاهز',
                desc: 'أضف منتجاتك بصورها وإضافاتها وربطها بالوصفات، أو استخدم قائمة البداية الجاهزة لتجربة البيع والمطبخ مباشرة.',
              },
              {
                num: '03',
                title: 'اطبع QR الطاولات وابدأ البيع',
                desc: 'صدّر بطاقات QR المخصصة لكل طاولة بضغطة زر، وافتح شاشة الكاشير والمطبخ على أي جهاز أو آيباد.',
              },
            ].map((s) => (
              <li
                key={s.num}
                className="bg-white rounded-3xl border border-[#E5E0D5] p-6 sm:p-7 space-y-4 landing-card-elevated"
              >
                <span className="w-11 h-11 rounded-2xl bg-[#102E22] text-[#E5B976] font-mono text-sm font-bold inline-flex items-center justify-center">
                  {s.num}
                </span>
                <h3 className="font-bold text-base sm:text-lg text-[#131E19] leading-[1.4]">
                  {s.title}
                </h3>
                <p className="landing-prose text-xs sm:text-sm text-[#4A5550] leading-[1.85]">
                  {s.desc}
                </p>
              </li>
            ))}
          </ol>
        </section>

        {/* Pricing Section + Full 12-Feature Comparison Matrix */}
        <section
          id="pricing"
          tabIndex={-1}
          className="scroll-mt-20 deferred-section bg-white border-y border-[#E5E0D5] py-16 sm:py-24"
        >
          <div className="max-w-6xl mx-auto px-4 sm:px-6 space-y-10">
            <div className="flex flex-col md:flex-row md:items-end justify-between gap-5">
              <div className="space-y-3 max-w-xl">
                <h2 className="text-[clamp(1.6rem,1.25rem+1.4vw,2.25rem)] font-bold text-[#131E19] leading-[1.32]">
                  باقات واضحة بلا رسوم خفية
                </h2>
                <p className="landing-prose text-sm sm:text-base text-[#4A5550] leading-[1.85]">
                  ابدأ دائماً بـ{' '}
                  <strong className="text-[#131E19] font-semibold">
                    7 أيام مجانية كاملة على باقة المؤسسات (Enterprise)
                  </strong>
                  ، ثم اختر الباقة الأنسب لحجم مشروعك.
                </p>
              </div>

              {/* Monthly / Annual Billing Switch */}
              <div className="segmented-group self-start md:self-auto" role="group" aria-label="دورة الفوترة">
                <button
                  type="button"
                  aria-pressed={!annualBilling}
                  onClick={() => setAnnualBilling(false)}
                  className={`segmented-item ${!annualBilling ? 'is-active' : ''}`}
                >
                  دفع شهري
                </button>
                <button
                  type="button"
                  aria-pressed={annualBilling}
                  onClick={() => setAnnualBilling(true)}
                  className={`segmented-item ${annualBilling ? 'is-active' : ''}`}
                >
                  دفع سنوي (وفر 20%)
                </button>
              </div>
            </div>

            <div
              onMouseLeave={() => setHoveredPlan(null)}
              className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5"
            >
              {PLAN_CARDS.map((card) => {
                const def = DEFAULT_PLAN_MATRIX[card.id];
                const price = formatPlanPrice(def.monthly_price);
                const annualTotal = price * 12;
                const annualSaved = Math.max(0, def.monthly_price * 12 - annualTotal);
                const enabledCount = SAAS_FEATURE_CATALOG.filter((f) => def.features[f.key]).length;
                const isActive = activePlan === card.id;
                return (
                  <div
                    key={card.id}
                    tabIndex={0}
                    onMouseEnter={() => setHoveredPlan(card.id)}
                    onFocus={() => setHoveredPlan(card.id)}
                    onBlur={(e) => {
                      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                        setHoveredPlan(null);
                      }
                    }}
                    onClick={() => setSelectedPlan(card.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        if ((e.target as HTMLElement).tagName !== 'A') {
                          e.preventDefault();
                          setSelectedPlan(card.id);
                        }
                      }
                    }}
                    className={`rounded-3xl p-6 flex flex-col justify-between gap-5 border cursor-pointer transition-all duration-200 motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-[#102E22] focus-visible:outline-offset-2 ${
                      isActive
                        ? 'bg-[#102E22] text-white border-[#102E22] shadow-xl ring-2 ring-[#102E22]/15 motion-safe:-translate-y-1.5'
                        : 'bg-[#F8F7F4] text-[#131E19] border-[#E5E0D5] hover:border-[#102E22]/40'
                    }`}
                  >
                    <div className="space-y-4">
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="font-bold text-base leading-snug">{card.title}</h3>
                        {card.recommended ? (
                          <span className="px-2.5 py-0.5 rounded-full bg-[#E5B976] text-[#102E22] text-[11px] font-bold shrink-0">
                            الأكثر اختياراً
                          </span>
                        ) : isActive ? (
                          <span className="px-2.5 py-0.5 rounded-full bg-white/15 text-[#E5B976] text-[11px] font-semibold shrink-0">
                            محددة
                          </span>
                        ) : null}
                      </div>

                      <p
                        className={`text-xs leading-[1.7] transition-colors duration-200 ${
                          isActive ? 'text-emerald-100/90' : 'text-[#4A5550]'
                        }`}
                      >
                        {card.subtitle}
                      </p>

                      <div>
                        <div className="flex items-baseline gap-1.5">
                          <span className="landing-display text-3xl font-bold tabular-nums">
                            {price}
                          </span>
                          <span
                            className={`text-xs font-medium transition-colors duration-200 ${
                              isActive ? 'text-emerald-100/90' : 'text-[#5A6560]'
                            }`}
                          >
                            ر.س / شهرياً
                          </span>
                        </div>
                        {annualBilling && def.monthly_price > 0 && (
                          <p
                            className={`text-[11px] font-semibold mt-1.5 tabular-nums ${
                              isActive ? 'text-[#E5B976]' : 'text-emerald-700'
                            }`}
                          >
                            {annualTotal.toLocaleString('en-US')} ر.س سنوياً · وفّر{' '}
                            {annualSaved.toLocaleString('en-US')} ر.س
                          </p>
                        )}
                      </div>

                      <div
                        className={`rounded-2xl p-3.5 text-xs space-y-2 font-medium transition-colors duration-200 ${
                          isActive
                            ? 'bg-white/10 text-white border border-white/15'
                            : 'bg-white border border-[#E5E0D5] text-[#131E19]'
                        }`}
                      >
                        <p className="flex items-center gap-2 tabular-nums">
                          <IconStoreBranch
                            className={`w-3.5 h-3.5 shrink-0 ${
                              isActive ? 'text-[#E5B976]' : 'text-[#102E22]'
                            }`}
                          />
                          <span>حتى {def.max_branches} فرع</span>
                        </p>
                        <p className="flex items-center gap-2 tabular-nums">
                          <IconUsers
                            className={`w-3.5 h-3.5 shrink-0 ${
                              isActive ? 'text-[#E5B976]' : 'text-[#102E22]'
                            }`}
                          />
                          <span>حتى {def.max_staff} موظف</span>
                        </p>
                        <p className="flex items-center gap-2 tabular-nums">
                          <IconBox
                            className={`w-3.5 h-3.5 shrink-0 ${
                              isActive ? 'text-[#E5B976]' : 'text-[#102E22]'
                            }`}
                          />
                          <span>حتى {def.max_products.toLocaleString('en-US')} صنف</span>
                        </p>
                        <p className="flex items-center gap-2 tabular-nums">
                          <IconLayers
                            className={`w-3.5 h-3.5 shrink-0 ${
                              isActive ? 'text-[#E5B976]' : 'text-[#102E22]'
                            }`}
                          />
                          <span>
                            {enabledCount} من {SAAS_FEATURE_CATALOG.length} ميزة
                          </span>
                        </p>
                      </div>

                      <ul className="space-y-2 text-xs font-medium">
                        {SAAS_FEATURE_CATALOG.slice(0, 7).map((feat) => {
                          const on = Boolean(def.features[feat.key]);
                          return (
                            <li
                              key={feat.key}
                              className={`flex items-center gap-2 transition-colors duration-200 ${
                                on
                                  ? isActive
                                    ? 'text-white'
                                    : 'text-[#131E19]'
                                  : isActive
                                  ? 'text-emerald-100/80 line-through'
                                  : 'text-[#5A6560] line-through'
                              }`}
                            >
                              {on ? (
                                <IconCheck
                                  className={`w-3.5 h-3.5 shrink-0 ${
                                    isActive ? 'text-[#E5B976]' : 'text-[#102E22]'
                                  }`}
                                />
                              ) : (
                                <IconMinus className="w-3.5 h-3.5 shrink-0 opacity-60" />
                              )}
                              <span className="truncate">{feat.name}</span>
                            </li>
                          );
                        })}
                      </ul>
                    </div>

                    <Link
                      to={`/signup?plan=${card.id}`}
                      onClick={(e) => e.stopPropagation()}
                      className={`btn btn-md w-full ${
                        isActive
                          ? 'bg-white text-[#102E22] hover:bg-emerald-50 border-white'
                          : 'btn-primary'
                      }`}
                    >
                      <span>ابدأ 7 أيام مجاناً</span>
                      <IconArrowLeft className="w-4 h-4" />
                    </Link>
                  </div>
                );
              })}
            </div>

            {/* Expandable Full 12-Feature Responsive Comparison Table */}
            <div className="pt-2 space-y-4">
              <div className="text-center">
                <button
                  type="button"
                  aria-expanded={showCompareTable}
                  onClick={() => setShowCompareTable((v) => !v)}
                  className="btn btn-secondary btn-md"
                >
                  <IconChevronDown
                    className={`w-4 h-4 transition-transform duration-200 ${
                      showCompareTable ? 'rotate-180' : ''
                    }`}
                  />
                  <span>
                    {showCompareTable
                      ? 'إخفاء جدول المقارنة التفصيلي'
                      : 'مقارنة جميع المميزات الـ 12 بين الباقات'}
                  </span>
                </button>
              </div>

              {showCompareTable && (
                <div className="overflow-x-auto rounded-2xl border border-[#E5E0D5]">
                  <table className="w-full text-right border-collapse text-xs sm:text-sm">
                    <caption className="visually-hidden">
                      مقارنة تفصيلية لجميع مميزات باقات حلويات POS SaaS
                    </caption>
                    <thead>
                      <tr className="bg-[#F8F7F4] border-b border-[#E5E0D5] text-[#131E19]">
                        <th scope="col" className="py-3.5 px-4 font-bold">
                          الميزة / السعة
                        </th>
                        {(
                          [
                            ['free', 'تجريبي'],
                            ['basic', 'أساسي'],
                            ['pro', 'احترافي'],
                            ['enterprise', 'مؤسسات'],
                          ] as const
                        ).map(([pid, lbl]) => (
                          <th
                            key={pid}
                            scope="col"
                            className={`py-3.5 px-3 text-center font-bold transition-colors ${
                              activePlan === pid ? 'bg-[#102E22] text-white' : ''
                            }`}
                          >
                            {lbl}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#E5E0D5] bg-white">
                      {SAAS_FEATURE_CATALOG.map((feat) => (
                        <tr key={feat.key} className="hover:bg-[#FAF9F6]">
                          <th scope="row" className="py-3 px-4 font-semibold text-[#131E19]">
                            <span className="inline-flex items-center gap-2">
                              <span
                                className="w-1.5 h-1.5 rounded-full bg-[#102E22]/60 shrink-0"
                                aria-hidden="true"
                              />
                              <span>{feat.name}</span>
                            </span>
                          </th>
                          {(['free', 'basic', 'pro', 'enterprise'] as PlanId[]).map((pid) => {
                            const ok = Boolean(DEFAULT_PLAN_MATRIX[pid].features[feat.key]);
                            return (
                              <td
                                key={pid}
                                className={`py-3 px-3 text-center transition-colors ${
                                  activePlan === pid ? 'bg-[#EEF3F0]/70' : ''
                                }`}
                              >
                                {ok ? (
                                  <span
                                    className="inline-flex items-center justify-center w-6 h-6 rounded-full bg-emerald-50 text-emerald-700"
                                    aria-label="متاح"
                                  >
                                    <IconCheck className="w-3.5 h-3.5" />
                                  </span>
                                ) : (
                                  <span
                                    className="inline-flex items-center justify-center text-gray-300"
                                    aria-label="غير متاح"
                                  >
                                    <IconMinus className="w-4 h-4" />
                                  </span>
                                )}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </section>

        {/* Native Accessible <details> FAQ Accordion */}
        <section
          id="faq"
          tabIndex={-1}
          ref={faqSectionRef}
          aria-labelledby="faq-heading"
          className="scroll-mt-20 deferred-section landing-accordion max-w-4xl mx-auto px-4 sm:px-6 py-16 sm:py-24 space-y-7"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2
              id="faq-heading"
              className="text-[clamp(1.6rem,1.25rem+1.4vw,2.25rem)] font-bold text-[#131E19] leading-[1.32]"
            >
              الأسئلة الشائعة
            </h2>
            <button
              type="button"
              aria-expanded={allFaqsOpen}
              onClick={handleToggleAllFaqs}
              className="btn btn-secondary btn-sm"
            >
              {allFaqsOpen ? 'طي جميع الأسئلة' : 'توسيع جميع الأسئلة'}
            </button>
          </div>

          <div className="space-y-3">
            {FAQ_ITEMS.map((item, idx) => (
              <details key={item.q} open={idx === 0} onToggle={syncFaqButtonState}>
                <summary>{item.q}</summary>
                <div className="px-5 pb-5 pt-0 text-sm text-[#4A5550] leading-[1.85] border-t border-[#F2EFE9]">
                  <p className="landing-prose pt-3.5">{item.a}</p>
                </div>
              </details>
            ))}
          </div>
        </section>

        {/* High-Conversion Executive Closing CTA Band */}
        <section className="max-w-6xl mx-auto px-4 sm:px-6 pb-16 sm:pb-24">
          <div className="rounded-3xl bg-[#102E22] text-white p-7 sm:p-12 flex flex-col lg:flex-row items-start lg:items-center justify-between gap-7 border border-[#1E4D3B]/60 landing-device-shadow">
            <div className="space-y-3 max-w-xl">
              <span className="inline-flex items-center gap-2 text-xs font-semibold text-[#E5B976]">
                <span className="w-2 h-2 rounded-full bg-[#E5B976]" aria-hidden="true" />
                ابدأ بدون أي التزام مالي
              </span>
              <h2 className="text-[clamp(1.5rem,1.2rem+1.3vw,2.15rem)] font-bold leading-[1.35] text-white">
                جاهز لتجربة كاشير ومنيو أسرع لمطعمك اليوم؟
              </h2>
              <p className="landing-prose text-xs sm:text-sm text-emerald-100/90 leading-[1.85]">
                افتح حسابك السحابي في 30 ثانية واحصل على 7 أيام مجانية كاملة على باقة المؤسسات
                (Enterprise) مع منيو QR جاهز للطباعة.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-3 shrink-0">
              <Link
                to="/signup"
                className="btn bg-white text-[#102E22] hover:bg-emerald-50 border-white btn-lg px-6"
              >
                <span>أنشئ حسابك مجاناً الآن</span>
                <IconArrowLeft className="w-4 h-4" />
              </Link>
              <button
                type="button"
                disabled={launchingDemo}
                onClick={() => void handleTryDemo()}
                className="btn bg-white/10 text-white hover:bg-white/20 border-white/25 btn-lg px-5"
              >
                <IconPlay className="w-3.5 h-3.5" />
                <span>معاينة بدون تسجيل</span>
              </button>
            </div>
          </div>
        </section>
      </main>

      {/* Executive 3-Column SaaS Footer */}
      <footer className="bg-[#0B2017] text-emerald-100/80 border-t border-white/10 py-12">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 space-y-8">
          <div className="grid grid-cols-1 md:grid-cols-12 gap-8 text-xs sm:text-[13px]">
            <div className="md:col-span-5 space-y-3">
              <div className="flex items-center gap-3">
                <BrandMarkIcon className="w-9 h-9 text-[#1E4D3B] shrink-0" />
                <div>
                  <p className="landing-display font-bold text-white text-base">حلويات POS SaaS</p>
                  <p className="text-xs text-emerald-200/75">
                    منصة نقاط البيع السحابية للمطاعم والمقاهي
                  </p>
                </div>
              </div>
              <p className="landing-prose text-xs text-emerald-100/75 leading-[1.8] max-w-sm">
                كاشير Offline-First، منيو QR فوري بالبيجر المباشر وبطاقة الولاء، شاشة مطبخ KDS،
                مخزون BOM، وفوترة ZATCA في نظام عربي واحد.
              </p>
            </div>

            <div className="md:col-span-3 space-y-2.5">
              <p className="landing-display font-semibold text-white text-sm">استكشف المنصة</p>
              <ul className="space-y-2">
                {NAV_LINKS.map((item) => (
                  <li key={item.href}>
                    <a
                      href={item.href}
                      className="text-emerald-100/80 hover:text-[#E5B976] transition-colors"
                    >
                      {item.label}
                    </a>
                  </li>
                ))}
              </ul>
            </div>

            <div className="md:col-span-4 space-y-3">
              <p className="landing-display font-semibold text-white text-sm">ابدأ وتواصل معنا</p>
              <div className="flex flex-wrap gap-2.5">
                <Link
                  to="/signup"
                  className="btn bg-white text-[#102E22] hover:bg-emerald-50 border-white btn-sm"
                >
                  إنشاء حساب (7 أيام مجاناً)
                </Link>
                <Link
                  to="/login"
                  className="btn bg-white/10 text-white hover:bg-white/20 border-white/20 btn-sm"
                >
                  تسجيل الدخول
                </Link>
              </div>
              <a
                href={salesWhatsAppUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-2 text-xs font-semibold text-[#E5B976] hover:underline pt-1"
              >
                <span>تواصل عبر واتساب للمبيعات والدعم</span>
                <span dir="ltr" className="font-mono">
                  +966 55 685 4162
                </span>
              </a>
            </div>
          </div>

          <div className="pt-6 border-t border-white/10 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-emerald-200/70">
            <p>© {new Date().getFullYear()} حلويات POS SaaS — جميع الحقوق محفوظة.</p>
            <div className="flex flex-wrap items-center gap-4 font-medium">
              <Link to="/terms" className="hover:text-[#E5B976] transition-colors">
                الشروط والأحكام
              </Link>
              <Link to="/privacy" className="hover:text-[#E5B976] transition-colors">
                سياسة الخصوصية
              </Link>
              <span>دعم كامل للغة العربية (RTL)</span>
            </div>
          </div>
        </div>
      </footer>
    </div>
  );
}

export default LandingPage;
