import { useEffect, useRef, useState } from 'react';
import {
  IconBell,
  IconChartProfit,
  IconCheck,
  IconClock,
  IconFlame,
  IconPrinter,
  IconReceiptTax,
  IconShieldCheck,
  IconWallet,
  IconWifiOff,
  IconWifiOn,
  MiniZatcaQrSvg,
} from './LandingIcons';

type HeroStageView = 'pos' | 'kds' | 'qr';

export function HeroProductStage() {
  const [view, setView] = useState<HeroStageView>('pos');

  return (
    <div className="relative mx-auto w-full max-w-[560px] lg:max-w-none">
      {/* Main Matte Deep-Pine iPad Pro Frame */}
      <div className="landing-device-shadow rounded-[28px] bg-[#0D261C] p-2.5 sm:p-3.5 border border-[#235240]/60">
        <div className="rounded-[20px] bg-[#F8F7F4] text-[#131E19] overflow-hidden border border-white/10">
          {/* Device Top Status Chrome + Live Screen Switcher */}
          <div className="px-4 py-2.5 bg-white border-b border-[#E5E0D5] flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className="w-2.5 h-2.5 rounded-full bg-emerald-600 shrink-0" aria-hidden="true" />
              <span className="text-xs font-semibold text-[#131E19] truncate">
                محمصة رشفة المختصة
              </span>
            </div>

            <div
              role="group"
              aria-label="تبديل شاشة المعاينة"
              className="inline-flex items-center gap-1 p-0.5 rounded-lg bg-[#F2EFE9] border border-[#E5E0D5]"
            >
              {(
                [
                  { id: 'pos', label: 'الكاشير' },
                  { id: 'kds', label: 'المطبخ' },
                  { id: 'qr', label: 'البيجر' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  aria-pressed={view === tab.id}
                  onClick={() => setView(tab.id)}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors ${
                    view === tab.id
                      ? 'bg-[#102E22] text-white'
                      : 'text-[#4A5550] hover:text-[#102E22]'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          {/* Inside Dynamic Device Body */}
          <div className="p-4 sm:p-5 space-y-3.5 min-h-[296px]">
            {view === 'pos' && (
              <>
                {/* Top 3 Live Metrics */}
                <div className="grid grid-cols-3 gap-2.5">
                  <div className="bg-white rounded-2xl border border-[#E5E0D5] p-3">
                    <p className="text-[11px] font-medium text-[#5A6560]">مبيعات الوردية</p>
                    <p className="landing-display text-base sm:text-lg font-bold text-[#102E22] tabular-nums mt-0.5 leading-snug">
                      4,820 <span className="text-[11px] font-medium text-[#5A6560]">ر.س</span>
                    </p>
                    <span className="text-[11px] font-semibold text-emerald-700">+18.4% اليوم</span>
                  </div>
                  <div className="bg-white rounded-2xl border border-[#E5E0D5] p-3">
                    <p className="text-[11px] font-medium text-[#5A6560]">تكلفة الطعام</p>
                    <p className="landing-display text-base sm:text-lg font-bold text-[#131E19] tabular-nums mt-0.5 leading-snug">
                      27.6%
                    </p>
                    <span className="text-[11px] font-semibold text-[#9A5D12]">نطاق مثالي</span>
                  </div>
                  <div className="bg-white rounded-2xl border border-[#E5E0D5] p-3">
                    <p className="text-[11px] font-medium text-[#5A6560]">فواتير اليوم</p>
                    <p className="landing-display text-base sm:text-lg font-bold text-[#131E19] tabular-nums mt-0.5 leading-snug">
                      142
                    </p>
                    <span className="text-[11px] font-medium text-[#5A6560]">34 عبر QR</span>
                  </div>
                </div>

                {/* Hourly Revenue Sparkline + Active Ticket Split */}
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                  {/* Mini Revenue Chart */}
                  <div className="sm:col-span-5 bg-white rounded-2xl border border-[#E5E0D5] p-3.5 flex flex-col justify-between gap-2">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-semibold text-[#131E19]">ذروة الطلبات</span>
                      <span className="font-semibold text-emerald-700">مباشر</span>
                    </div>
                    <svg viewBox="0 0 180 68" className="w-full h-16" aria-hidden="true">
                      <defs>
                        <linearGradient id="nuzumAreaGrad" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="0%" stopColor="#184433" stopOpacity="0.22" />
                          <stop offset="100%" stopColor="#184433" stopOpacity="0.01" />
                        </linearGradient>
                      </defs>
                      <path
                        d="M4 58 L28 48 L52 52 L76 34 L100 38 L126 18 L152 24 L176 8 L176 64 L4 64 Z"
                        fill="url(#nuzumAreaGrad)"
                      />
                      <path
                        d="M4 58 L28 48 L52 52 L76 34 L100 38 L126 18 L152 24 L176 8"
                        fill="none"
                        stroke="#184433"
                        strokeWidth="2.4"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                      <circle cx="176" cy="8" r="3.75" fill="#B87324" />
                    </svg>
                    <div className="flex items-center justify-between text-[11px] font-medium text-[#6B7570]">
                      <span>08 ص</span>
                      <span>02 م</span>
                      <span>09 م</span>
                    </div>
                  </div>

                  {/* Active POS Order Receipt Preview */}
                  <div className="sm:col-span-7 bg-white rounded-2xl border border-[#E5E0D5] p-3.5 space-y-2.5">
                    <div className="flex items-center justify-between border-b border-[#F0EDE6] pb-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="px-2 py-0.5 rounded-md bg-[#102E22] text-white font-mono text-[11px] font-semibold shrink-0">
                          #INV-1048
                        </span>
                        <span className="text-xs font-semibold text-[#131E19] truncate">
                          طاولة 4 · مدى
                        </span>
                      </div>
                      <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 shrink-0">
                        <IconCheck className="w-3.5 h-3.5" />
                        ZATCA
                      </span>
                    </div>

                    <div className="space-y-1.5 text-xs font-medium text-[#37433E]">
                      <div className="flex justify-between gap-2">
                        <span className="truncate">بقلاوة فستق ملكي (500 جم) ×1</span>
                        <span className="font-semibold tabular-nums text-[#131E19] shrink-0">
                          35.00 ر.س
                        </span>
                      </div>
                      <div className="flex justify-between gap-2">
                        <span className="truncate">كنافة نابلسية بالجبن ×1</span>
                        <span className="font-semibold tabular-nums text-[#131E19] shrink-0">
                          36.00 ر.س
                        </span>
                      </div>
                    </div>

                    <div className="pt-2 pb-1 sm:pb-12 border-t border-dashed border-[#DFD9CC] flex items-center justify-between gap-2 text-xs font-semibold">
                      <span className="text-[11px] text-[#5A6560] truncate">
                        خصم BOM: 120g فستق · 80g سمن
                      </span>
                      <span className="landing-display text-sm font-bold text-[#102E22] tabular-nums shrink-0">
                        81.65 ر.س
                      </span>
                    </div>
                  </div>
                </div>
              </>
            )}

            {view === 'kds' && (
              <div className="space-y-3">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-[#131E19]">تذاكر المطبخ الجارية (KDS)</span>
                  <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200 text-[11px] font-semibold">
                    تحديث لحظي
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {[
                    {
                      pager: 'P-48',
                      table: 'طلب صينية',
                      mins: 'منذ 3 د',
                      items: '1× بقلاوة فستق ملكي · 1× كنافة نابلسية بالجبن',
                      state: 'قيد التحضير',
                      tone: 'bg-[#FDF6EB] border-[#E7CFA6]',
                      badge: 'bg-[#B87324] text-white',
                    },
                    {
                      pager: 'P-49',
                      table: 'حجز مناسبة',
                      mins: 'منذ 1 د',
                      items: '1× صينية ضيافة 2 كجم · 2× معمول تمر بالسمن',
                      state: 'طلب جديد',
                      tone: 'bg-white border-[#E5E0D5]',
                      badge: 'bg-[#102E22] text-white',
                    },
                    {
                      pager: 'P-46',
                      table: 'استلام فوري',
                      mins: 'جاهز الآن',
                      items: '2× بسبوسة بالقشطة · 1× كيكة عسل روسية',
                      state: 'جاهز للاستلام',
                      tone: 'bg-emerald-50/75 border-emerald-200',
                      badge: 'bg-emerald-700 text-white',
                    },
                    {
                      pager: 'BOM',
                      table: 'تنبيه مخزون ذكي',
                      mins: 'تلقائي',
                      items: 'فستق حلبي أخضر: تبقّى 850 جم (حد الطلب 1 كجم)',
                      state: 'توريد مقترح',
                      tone: 'bg-rose-50/70 border-rose-200',
                      badge: 'bg-rose-700 text-white',
                    },
                  ].map((card) => (
                    <div key={card.pager} className={`rounded-2xl p-3 border space-y-2 ${card.tone}`}>
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5">
                          <span className="px-1.5 py-0.5 rounded bg-[#102E22] text-white font-mono text-[11px] font-semibold">
                            {card.pager}
                          </span>
                          <span className="text-xs font-semibold text-[#131E19]">{card.table}</span>
                        </div>
                        <span className="inline-flex items-center gap-1 text-[11px] text-[#5A6560]">
                          <IconClock className="w-3 h-3" />
                          {card.mins}
                        </span>
                      </div>
                      <p className="text-xs text-[#37433E] leading-relaxed">{card.items}</p>
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-semibold ${card.badge}`}
                      >
                        <IconFlame className="w-3 h-3" />
                        {card.state}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {view === 'qr' && (
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-stretch">
                <div className="sm:col-span-6 rounded-2xl bg-[#102E22] text-white p-4 flex flex-col justify-between gap-3">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-emerald-100/80 font-medium">نداء البيجر على جوال الزبون</span>
                    <span className="px-2 py-0.5 rounded-full bg-emerald-500/20 text-[#E5B976] text-[11px] font-semibold">
                      طاولة 4
                    </span>
                  </div>
                  <div className="text-center py-2 space-y-1">
                    <p className="font-mono text-3xl font-bold text-white">P-48</p>
                    <p className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#E5B976]">
                      <IconBell className="w-4 h-4" />
                      <span>طلبك جاهز — تفضّل للاستلام</span>
                    </p>
                  </div>
                  <div className="rounded-xl bg-white/10 p-2.5 text-[11px] text-emerald-100/90 text-center">
                    إشعار تلقائي فور ضغط الباريستا على «جاهز» في شاشة المطبخ
                  </div>
                </div>

                <div className="sm:col-span-6 rounded-2xl bg-white border border-[#E5E0D5] p-4 flex flex-col justify-between gap-3">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-[#131E19] inline-flex items-center gap-1.5">
                      <IconWallet className="w-4 h-4 text-[#B87324]" />
                      <span>بطاقة الولاء الرقمية</span>
                    </span>
                    <span className="font-semibold text-[#102E22] tabular-nums">6 / 8 أختام</span>
                  </div>
                  <div className="grid grid-cols-4 gap-1.5">
                    {Array.from({ length: 8 }).map((_, i) => (
                      <span
                        key={i}
                        className={`h-8 rounded-xl flex items-center justify-center ${
                          i < 6
                            ? 'bg-[#102E22] text-[#E5B976]'
                            : 'bg-[#F2EFE9] border border-[#E5E0D5]'
                        }`}
                      >
                        {i < 6 && <IconCheck className="w-4 h-4" />}
                      </span>
                    ))}
                  </div>
                  <p className="text-xs text-[#4A5550] leading-relaxed">
                    تُضاف الأختام والنقاط تلقائياً برقم جوال العميل وتعمل في Apple وGoogle Wallet.
                  </p>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Floating Customer Phone QR Pager & Wallet Companion Card (Docked Cleanly) */}
      <div className="mt-3 sm:mt-0 sm:absolute sm:-bottom-8 sm:-left-3 w-full sm:w-72 rounded-2xl bg-white border border-[#E5E0D5] p-3.5 shadow-lg">
        <div className="flex items-center gap-3">
          <MiniZatcaQrSvg className="w-11 h-11 shrink-0 rounded-lg border border-[#E5E0D5]" />
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="flex items-center justify-between gap-1.5">
              <span className="text-[11px] font-semibold text-[#5A6560]">بيجر العميل المباشر</span>
              <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200/70 text-[11px] font-semibold">
                جاهز الآن
              </span>
            </div>
            <p className="text-xs font-semibold text-[#131E19] truncate">
              طلب <span dir="ltr" className="inline-block font-mono font-bold text-[#102E22]">P-48</span> — 6/8 أختام ولاء
            </p>
            <div className="h-1.5 w-full rounded-full bg-[#EFECE4] overflow-hidden">
              <div className="h-full w-3/4 rounded-full bg-[#B87324]" />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export function BentoProofGrid() {
  const [simOffline, setSimOffline] = useState(false);
  const [queuedCount, setQueuedCount] = useState(0);
  const [justSynced, setJustSynced] = useState(false);
  const syncTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (syncTimerRef.current !== null) window.clearTimeout(syncTimerRef.current);
    };
  }, []);

  const handleToggleOffline = () => {
    if (!simOffline) {
      if (syncTimerRef.current !== null) window.clearTimeout(syncTimerRef.current);
      setSimOffline(true);
      setJustSynced(false);
      setQueuedCount(2);
    } else {
      setSimOffline(false);
      setQueuedCount(0);
      setJustSynced(true);
      if (syncTimerRef.current !== null) window.clearTimeout(syncTimerRef.current);
      syncTimerRef.current = window.setTimeout(() => setJustSynced(false), 3000);
    }
  };

  return (
    <section
      id="architecture"
      tabIndex={-1}
      aria-labelledby="bento-proof-heading"
      className="scroll-mt-20 max-w-6xl mx-auto px-4 sm:px-6 py-16 sm:py-24 space-y-10"
    >
      <div className="max-w-2xl space-y-3">
        <h2
          id="bento-proof-heading"
          className="text-[clamp(1.6rem,1.25rem+1.4vw,2.25rem)] font-bold text-[#131E19] leading-[1.32]"
        >
          بنية هندسية مصممة لضغط ساعات الذروة
        </h2>
        <p className="landing-prose text-sm sm:text-base text-[#4A5550] leading-[1.85]">
          كل جزء في المنصة صُمم لحل مشكلة تشغيلية حقيقية تواجه المطاعم والمقاهي يومياً، بسرعة فورية
          وبدون أي تعقيد.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Card 1: Interactive Offline-First Proof (7 cols) */}
        <div className="lg:col-span-7 bg-white rounded-3xl border border-[#E5E0D5] p-6 sm:p-8 flex flex-col justify-between gap-6 landing-card-elevated">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-2.5 max-w-md">
              <div className="inline-flex items-center gap-2.5 text-xs font-semibold text-[#102E22]">
                <span className="w-9 h-9 rounded-xl bg-[#EEF3F0] border border-[#DDE7E1] flex items-center justify-center">
                  {simOffline ? (
                    <IconWifiOff className="w-4 h-4 text-[#B87324]" />
                  ) : (
                    <IconWifiOn className="w-4 h-4 text-[#102E22]" />
                  )}
                </span>
                <span>معمارية Offline-First الحقيقية</span>
              </div>
              <h3 className="text-lg sm:text-xl font-bold text-[#131E19] leading-[1.38]">
                لا يتوقف طابور الكاشير أبداً عند انقطاع الإنترنت
              </h3>
              <p className="landing-prose text-xs sm:text-sm text-[#4A5550] leading-[1.8]">
                يحفظ النظام كل فاتورة وحركة مخزون محلياً داخل طابور مزامنة آمن (Sync Outbox)، ثم
                يرفعها للسحابة بالترتيب الدقيق فور عودة الشبكة دون فقدان ريال واحد.
              </p>
            </div>

            <button
              type="button"
              onClick={handleToggleOffline}
              className={`btn btn-sm shrink-0 ${simOffline ? 'btn-primary' : 'btn-secondary'}`}
            >
              {simOffline ? 'أعد الاتصال لمزامنة الطابور' : 'جرّب محاكاة انقطاع النت'}
            </button>
          </div>

          {/* Interactive Queue Visualizer */}
          <div
            className={`rounded-2xl p-4 border transition-colors ${
              simOffline
                ? 'bg-[#FDF6EB] border-[#E7CFA6]'
                : justSynced
                ? 'bg-emerald-50/80 border-emerald-200'
                : 'bg-[#F8F7F4] border-[#E5E0D5]'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2.5 text-xs font-semibold">
              <div className="flex items-center gap-2">
                <span
                  className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                    simOffline ? 'bg-[#B87324]' : 'bg-emerald-600'
                  }`}
                  aria-hidden="true"
                />
                <span className="text-[#131E19]">
                  {simOffline
                    ? 'انقطع الإنترنت — الكاشير يعمل محلياً بسلاسة'
                    : justSynced
                    ? 'عاد الاتصال — تمت مزامنة جميع الفواتير السحابية بنجاح'
                    : 'متصل بالسحابة — طابور المزامنة متطابق 100%'}
                </span>
              </div>
              {simOffline ? (
                <button
                  type="button"
                  onClick={() => setQueuedCount((c) => c + 1)}
                  className="text-xs font-semibold text-[#102E22] bg-white border border-[#DFC08D] px-3 py-1.5 rounded-xl hover:bg-[#FAF2E4] transition-colors"
                >
                  + أصدر فاتورة أوفلاين ({queuedCount} بالطابور)
                </button>
              ) : (
                <span className="font-mono text-xs text-emerald-800 inline-flex items-center gap-1">
                  {justSynced ? (
                    <>
                      <IconCheck className="w-3.5 h-3.5" />
                      Synced
                    </>
                  ) : (
                    '0 pending'
                  )}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Card 2: Signature Deep-Pine QR + Wallet Pass Showcase (5 cols) */}
        <div className="lg:col-span-5 bg-[#102E22] text-white rounded-3xl p-6 sm:p-8 flex flex-col justify-between gap-6 border border-[#1E4D3B]/60 landing-device-shadow">
          <div className="space-y-2.5">
            <div className="inline-flex items-center gap-2 text-xs font-semibold text-[#E5B976]">
              <IconWallet className="w-4 h-4" />
              <span>منيو QR + بطاقة ولاء رقمية</span>
            </div>
            <h3 className="text-lg sm:text-xl font-bold leading-[1.38] text-white">
              حوّل كل زائر عابر إلى عميل دائم من نفس كود الطاولة
            </h3>
            <p className="landing-prose text-xs sm:text-sm text-emerald-100/90 leading-[1.8]">
              يفتح المنيو في أقل من ثانية بخفة فائقة، ويمنح العميل بطاقة أختام ونقاط ولاء تعمل على
              Apple وGoogle Wallet مع تذكير جغرافي عند الاقتراب من فرعك.
            </p>
          </div>

          <div className="rounded-2xl bg-white/10 border border-white/15 p-4 space-y-3">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-white">بطاقة ولاء العميل</span>
              <span className="font-mono text-[#E5B976] font-semibold">140 نقطة · 6/8 أختام</span>
            </div>
            <div className="grid grid-cols-8 gap-1.5">
              {Array.from({ length: 8 }).map((_, i) => (
                <span
                  key={i}
                  className={`h-7 rounded-lg flex items-center justify-center ${
                    i < 6 ? 'bg-[#E5B976] text-[#102E22]' : 'bg-white/15'
                  }`}
                >
                  {i < 6 && <IconCheck className="w-3.5 h-3.5" />}
                </span>
              ))}
            </div>
          </div>
        </div>

        {/* Card 3: ZATCA & Thermal ESC/POS (6 cols) */}
        <div className="lg:col-span-6 bg-white rounded-3xl border border-[#E5E0D5] p-6 sm:p-7 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-5 landing-card-elevated">
          <div className="space-y-2.5 flex-1">
            <div className="inline-flex items-center gap-2 text-xs font-semibold text-[#102E22]">
              <IconReceiptTax className="w-4 h-4 text-[#B87324]" />
              <span>فوترة إلكترونية ZATCA وطباعة ESC/POS</span>
            </div>
            <h3 className="text-lg font-bold text-[#131E19] leading-[1.4]">
              فواتير ضريبية مطابقة وطباعة حرارية مباشرة
            </h3>
            <p className="landing-prose text-xs sm:text-sm text-[#4A5550] leading-[1.8]">
              توليد فوري لرمز QR الضريبي وسلسلة UBL 2.1 XML وإشعارات دائنة للمرتجعات، مع طباعة
              مباشرة لطابعات الكاشير 80mm و58mm وفتح درج النقد تلقائياً.
            </p>
            <div className="flex flex-wrap gap-2 pt-1 text-xs font-semibold text-[#37433E]">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#F8F7F4] border border-[#E5E0D5]">
                <IconPrinter className="w-3.5 h-3.5 text-[#102E22]" />
                WebUSB / LAN 9100
              </span>
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#F8F7F4] border border-[#E5E0D5]">
                <IconShieldCheck className="w-3.5 h-3.5 text-[#102E22]" />
                سلسلة PIH مترابطة
              </span>
            </div>
          </div>

          <div className="shrink-0 w-full sm:w-36 rounded-2xl bg-[#F8F7F4] border border-[#E5E0D5] p-3.5 flex flex-col items-center text-center gap-2">
            <MiniZatcaQrSvg className="w-16 h-16" />
            <span className="font-mono text-[11px] font-semibold text-[#102E22]">ICV #1048</span>
            <span className="text-[11px] font-semibold text-emerald-700">ZATCA TLV Valid</span>
          </div>
        </div>

        {/* Card 4: Real Food Cost & Multi-Tenant RLS (6 cols) */}
        <div className="lg:col-span-6 bg-white rounded-3xl border border-[#E5E0D5] p-6 sm:p-7 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-5 landing-card-elevated">
          <div className="space-y-2.5 flex-1">
            <div className="inline-flex items-center gap-2 text-xs font-semibold text-[#102E22]">
              <IconChartProfit className="w-4 h-4 text-[#B87324]" />
              <span>رقابة المخزون والربح الصافي الحقيقي</span>
            </div>
            <h3 className="text-lg font-bold text-[#131E19] leading-[1.4]">
              اعرف ربحك الصافي الحقيقي بعد كل كوب ووجبة
            </h3>
            <p className="landing-prose text-xs sm:text-sm text-[#4A5550] leading-[1.8]">
              ربط مباشر بين الوصفات (BOM)، المشتريات، المصروفات، والمرتجعات — لتراقب نسبة تكلفة
              الطعام وهامش الربح وصافي ضريبة القيمة المضافة في أي لحظة.
            </p>
          </div>

          {/* Crisp SVG Ring Gauge */}
          <div className="shrink-0 w-full sm:w-36 rounded-2xl bg-[#F8F7F4] border border-[#E5E0D5] p-3.5 flex flex-col items-center gap-1.5">
            <div className="relative w-20 h-20 flex items-center justify-center">
              <svg viewBox="0 0 80 80" className="w-20 h-20 -rotate-90" aria-hidden="true">
                <circle cx="40" cy="40" r="32" fill="none" stroke="#E5E0D5" strokeWidth="8" />
                <circle
                  cx="40"
                  cy="40"
                  r="32"
                  fill="none"
                  stroke="#184433"
                  strokeWidth="8"
                  strokeDasharray="201"
                  strokeDashoffset="110"
                  strokeLinecap="round"
                />
                <circle
                  cx="40"
                  cy="40"
                  r="32"
                  fill="none"
                  stroke="#B87324"
                  strokeWidth="8"
                  strokeDasharray="201"
                  strokeDashoffset="152"
                  strokeLinecap="round"
                />
              </svg>
              <div className="absolute inset-0 flex flex-col items-center justify-center">
                <span className="landing-display text-sm font-bold text-[#102E22] tabular-nums">
                  44.6%
                </span>
                <span className="text-[10px] font-medium text-[#5A6560]">صافي ربح</span>
              </div>
            </div>
            <span className="text-[11px] font-semibold text-[#4A5550]">Food Cost 28.4%</span>
          </div>
        </div>
      </div>
    </section>
  );
}
