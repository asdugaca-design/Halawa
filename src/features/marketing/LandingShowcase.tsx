import { useEffect, useId, useLayoutEffect, useRef, useState, type ComponentType, type KeyboardEvent, type SVGProps } from 'react';
import { Link } from 'react-router-dom';
import {
  IconArrowLeft,
  IconBell,
  IconBox,
  IconChartProfit,
  IconCheck,
  IconClock,
  IconCoffee,
  IconFlame,
  IconKitchenKds,
  IconPosTerminal,
  IconQrCode,
  IconReceiptTax,
  IconShieldCheck,
  IconStar,
  IconStoreBranch,
  IconUtensils,
  IconWallet,
  MiniZatcaQrSvg,
} from './LandingIcons';

type SvgIcon = ComponentType<SVGProps<SVGSVGElement>>;

interface SimItem {
  id: string;
  name: string;
  category: string;
  sku: string;
  tone: string;
  Icon: SvgIcon;
  price: number;
  bomHint: string;
}

const SIM_CATALOG: SimItem[] = [
  {
    id: 'baklava',
    name: 'بقلاوة فستق ملكي (500 جم)',
    category: 'حلويات شرقية',
    sku: 'SWT-01',
    tone: 'bg-[#EEF3F0] text-[#143629]',
    Icon: IconBox,
    price: 35,
    bomHint: '120g فستق • 80g سمن بلدي',
  },
  {
    id: 'kunafa',
    name: 'كنافة نابلسية بالجبن',
    category: 'كنافة وبسبوسة',
    sku: 'KNF-02',
    tone: 'bg-[#FDF4E7] text-[#9A5D12]',
    Icon: IconCoffee,
    price: 36,
    bomHint: '250g عجينة كنافة • 120ml قطر',
  },
  {
    id: 'maamoul',
    name: 'معمول تمر بالسمن البلدي',
    category: 'معمول وبيتي فور',
    sku: 'BKR-03',
    tone: 'bg-[#F5EFE6] text-[#7A4B1E]',
    Icon: IconBox,
    price: 34,
    bomHint: '500g تمر خلاص • علبة فاخرة',
  },
  {
    id: 'tray',
    name: 'صينية ضيافة مناسبات (2 كجم)',
    category: 'صواني مناسبات',
    sku: 'TRY-04',
    tone: 'bg-[#F2F4F2] text-[#1F3A2E]',
    Icon: IconUtensils,
    price: 145,
    bomHint: 'تشكيلة فاخرة • صينية ذهبية',
  },
];

type ShowcaseTab = 'pos' | 'qr' | 'kds' | 'finance';

const SHOWCASE_TABS: Array<{ id: ShowcaseTab; label: string; Icon: SvgIcon }> = [
  { id: 'pos', label: 'الكاشير السريع POS', Icon: IconPosTerminal },
  { id: 'qr', label: 'منيو QR والبيجر المباشر', Icon: IconQrCode },
  { id: 'kds', label: 'شاشة المطبخ KDS والمخزون', Icon: IconKitchenKds },
  { id: 'finance', label: 'الأرباح والفوترة ZATCA', Icon: IconChartProfit },
];

type BusinessPresetKey = 'cafe' | 'restaurant' | 'bakery' | 'cloud';

const BUSINESS_PRESETS: Record<
  BusinessPresetKey,
  {
    label: string;
    Icon: SvgIcon;
    headline: string;
    summary: string;
    highlights: string[];
    metricLabel: string;
    metricValue: string;
  }
> = {
  cafe: {
    label: 'المقاهي المختصة والمحامص',
    Icon: IconCoffee,
    headline: 'تحكم دقيق في إضافات الحليب والجرعات ومخزون البن بالجرام',
    summary:
      'صُمم لسرعة طابور الصباح: اختر نوع الحليب (شوفان، لوز، قليل الدسم) أو شوت إسبريسو إضافي بضغطة واحدة مع خصم تلقائي من رصيد حبوب البن وبطاقة أختام رقمية تعيد الزبائن يومياً.',
    highlights: [
      'إضافات وتعديلات سريعة (نوع الحليب، مستوى الثلج، حلاوة المشروب)',
      'بطاقة أختام وولاء رقمية داخل جوال العميل (Apple / Google Wallet)',
      'خصم تلقائي للبن والحليب والأكواب لكل كوب يُباع',
    ],
    metricLabel: 'متوسط وقت إصدار الفاتورة',
    metricValue: 'أقل من 4 ثوانٍ',
  },
  restaurant: {
    label: 'المطاعم والجلسات',
    Icon: IconUtensils,
    headline: 'إدارة طاولات سلسة وطلب مباشر من الطاولة إلى المطبخ بدون تأخير',
    summary:
      'يمسح العميل كود QR على الطاولة، يخصص وجبته ويرسل الطلب مباشرة للكاشير والمطبخ مع نداء النادل وطلب الحساب من نفس الصفحة، وتظهر حالة التجهيز له لحظياً.',
    highlights: [
      'طباعة بطاقات QR مخصصة لكل طاولة بدقة عالية (A4 أو كرت مفرد)',
      'نداء النادل / طلب الفاتورة / طلب أدوات مع تنبيه صوتي للكاشير',
      'دفع مقسّم (نقدي + شبكة مدى) ومرتجعات جزئية بإشعار دائن ZATCA',
    ],
    metricLabel: 'تقليل أخطاء الطلبات اليدوية',
    metricValue: 'حتى 85%',
  },
  bakery: {
    label: 'المخابز والحلويات',
    Icon: IconBox,
    headline: 'إدارة إنتاج يومي وتنبيهات نفاد فورية وإيقاف الصنف بضغطة زر',
    summary:
      'عند نفاد أي صنف من العرض، أوقفه فوراً بزر 86 ليختفي تلقائياً من شاشة الكاشير ومنيو QR في نفس اللحظة، مع دعم الباركود وحساب تكلفة الوصفات بدقة.',
    highlights: [
      'مسح باركود سريع للعبوات الجاهزة والمخبوزات المغلفة',
      'إيقاف الأصناف المنتهية (86) وتحديث المنيو الإلكتروني فورياً',
      'حساب دقيق لتكلفة الوصفة (Food Cost%) وهامش الربح لكل منتج',
    ],
    metricLabel: 'دقة متابعة تكلفة الإنتاج',
    metricValue: 'آلية 100%',
  },
  cloud: {
    label: 'المطابخ السحابية والفروع',
    Icon: IconStoreBranch,
    headline: 'إدارة مركزية حتى 50 فرعاً ومقارنة أرباح ومخزون كل فرع لحظياً',
    summary:
      'تحكم بجميع الفروع والأسعار والموظفين من لوحة واحدة: كل فرع له وردياته ومخزونه المستقل، والمالك يراقب صافي الأرباح والمشتريات والضرائب لكل فرع أو للشركة كاملة.',
    highlights: [
      'عزل كامل لورديات ومخزون كل فرع مع توحيد قائمة الأصناف المركزية',
      'صلاحيات دقيقة (مالك، مشرف فرع، كاشير) مع حماية موافقات PIN',
      'عمل مستمر بدون إنترنت في كل فرع ومزامنة سحابية تلقائية آمنة',
    ],
    metricLabel: 'توفير اشتراكات الأنظمة المنفصلة',
    metricValue: 'حتى 60% شهرياً',
  },
};

export function LandingShowcase() {
  const baseId = useId();
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const panelRefs = useRef<Record<ShowcaseTab, HTMLDivElement | null>>({
    pos: null,
    qr: null,
    kds: null,
    finance: null,
  });

  const [activeTab, setActiveTab] = useState<ShowcaseTab>('pos');
  const [simCart, setSimCart] = useState<Array<{ item: SimItem; qty: number }>>([
    { item: SIM_CATALOG[0], qty: 2 },
    { item: SIM_CATALOG[2], qty: 1 },
  ]);
  const [lastIssuedNum, setLastIssuedNum] = useState<number>(1048);
  const [issuedFlash, setIssuedFlash] = useState(false);
  const issuedTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (issuedTimerRef.current !== null) window.clearTimeout(issuedTimerRef.current);
    };
  }, []);

  // Interactive QR & KDS simulator state
  const [qrStage, setQrStage] = useState<'preparing' | 'ready' | 'completed'>('preparing');
  const [kdsTickets, setKdsTickets] = useState<
    Array<{
      id: string;
      pager: string;
      table: string;
      items: string;
      mins: number;
      status: 'pending' | 'preparing' | 'ready';
    }>
  >([
    {
      id: 't1',
      pager: 'P-48',
      table: 'استلام فوري',
      items: '2× بقلاوة فستق ملكي • 1× معمول تمر',
      mins: 3,
      status: 'preparing',
    },
    {
      id: 't2',
      pager: 'P-49',
      table: 'حجز مناسبة',
      items: '1× صينية ضيافة 2 كجم • 1× كنافة نابلسية',
      mins: 1,
      status: 'pending',
    },
    {
      id: 't3',
      pager: 'P-46',
      table: 'استلام',
      items: '2× بسبوسة بالقشطة • 1× غريبة فستق',
      mins: 6,
      status: 'ready',
    },
  ]);

  // Sync true HTML hidden="until-found" attribute synchronously before first paint (prevents panel overlap flash)
  useLayoutEffect(() => {
    for (const tab of SHOWCASE_TABS) {
      const el = panelRefs.current[tab.id];
      if (!el) continue;
      if (activeTab === tab.id) {
        el.removeAttribute('hidden');
      } else {
        el.setAttribute('hidden', 'until-found');
      }
    }
  }, [activeTab]);

  // Listen for native find-in-page beforematch on hidden="until-found" panels
  useEffect(() => {
    const cleanups: Array<() => void> = [];
    for (const tab of SHOWCASE_TABS) {
      const el = panelRefs.current[tab.id];
      if (!el) continue;
      const onBeforeMatch = () => setActiveTab(tab.id);
      el.addEventListener('beforematch', onBeforeMatch);
      cleanups.push(() => el.removeEventListener('beforematch', onBeforeMatch));
    }
    return () => cleanups.forEach((fn) => fn());
  }, []);

  const selectTab = (tabId: ShowcaseTab, idx: number, focusIt = false) => {
    setActiveTab(tabId);
    const btn = tabRefs.current[idx];
    if (btn) {
      if (focusIt) btn.focus();
      btn.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  };

  const handleTabKeyDown = (e: KeyboardEvent<HTMLButtonElement>, idx: number) => {
    // RTL aware: ArrowLeft moves forward, ArrowRight moves backward
    let nextIdx = idx;
    if (e.key === 'ArrowLeft') nextIdx = (idx + 1) % SHOWCASE_TABS.length;
    else if (e.key === 'ArrowRight') nextIdx = (idx - 1 + SHOWCASE_TABS.length) % SHOWCASE_TABS.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = SHOWCASE_TABS.length - 1;
    else return;

    e.preventDefault();
    selectTab(SHOWCASE_TABS[nextIdx].id, nextIdx, true);
  };

  const addToSimCart = (item: SimItem) => {
    setSimCart((prev) => {
      const idx = prev.findIndex((x) => x.item.id === item.id);
      if (idx >= 0) {
        return prev.map((x, i) => (i === idx ? { ...x, qty: x.qty + 1 } : x));
      }
      return [...prev, { item, qty: 1 }];
    });
  };

  const updateSimQty = (itemId: string, delta: number) => {
    setSimCart((prev) =>
      prev
        .map((x) => (x.item.id === itemId ? { ...x, qty: x.qty + delta } : x))
        .filter((x) => x.qty > 0)
    );
  };

  const simSubtotal = simCart.reduce((s, x) => s + x.item.price * x.qty, 0);
  const simVat = Number((simSubtotal * 0.15).toFixed(2));
  const simTotal = Number((simSubtotal + simVat).toFixed(2));

  const issueSimSale = () => {
    if (simCart.length === 0) return;
    const nextNum = lastIssuedNum + 1;
    setLastIssuedNum(nextNum);
    const summary = simCart.map((x) => `${x.qty}× ${x.item.name}`).join(' • ');
    setKdsTickets((prev) => [
      {
        id: `t_${nextNum}`,
        pager: `P-${String(nextNum).slice(-2)}`,
        table: 'طاولة 6',
        items: summary,
        mins: 0,
        status: 'pending',
      },
      ...prev.slice(0, 3),
    ]);
    setIssuedFlash(true);
    if (issuedTimerRef.current !== null) window.clearTimeout(issuedTimerRef.current);
    issuedTimerRef.current = window.setTimeout(() => setIssuedFlash(false), 3200);
  };

  const advanceSimTicket = (id: string) => {
    setKdsTickets((prev) =>
      prev.map((t) => {
        if (t.id !== id) return t;
        const next = t.status === 'pending' ? 'preparing' : t.status === 'preparing' ? 'ready' : 'pending';
        return { ...t, status: next };
      })
    );
  };

  return (
    <section
      id="interactive-studio"
      tabIndex={-1}
      aria-labelledby={`${baseId}-studio-heading`}
      className="scroll-mt-20 bg-white border-y border-[#E5E0D5] py-16 sm:py-24"
    >
      <div className="max-w-6xl mx-auto px-4 sm:px-6 space-y-8">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
          <div className="max-w-2xl space-y-3">
            <span className="inline-flex items-center gap-2 text-xs font-semibold text-[#102E22]">
              <span className="w-2 h-2 rounded-full bg-emerald-600" aria-hidden="true" />
              معاينة تفاعلية مباشرة
            </span>
            <h2
              id={`${baseId}-studio-heading`}
              className="text-[clamp(1.6rem,1.25rem+1.4vw,2.25rem)] font-bold text-[#131E19] leading-[1.32]"
            >
              تفاعل مع شاشات النظام الآن قبل إنشاء حسابك
            </h2>
            <p className="landing-prose text-sm sm:text-base text-[#4A5550] leading-[1.85]">
              أضف أصنافاً وأصدر فاتورة ضريبية في الكاشير أدناه، ثم انتقل إلى تبويب المطبخ أو منيو QR
              لترى كيف تتكامل الشاشات لحظياً دون تأخير.
            </p>
          </div>
          <span className="hidden sm:inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-[#F8F7F4] border border-[#E5E0D5] text-xs font-semibold text-[#4A5550] shrink-0">
            <IconShieldCheck className="w-4 h-4 text-[#102E22]" />
            محاكاة فورية بدون تسجيل دخول
          </span>
        </div>

        <div className="bg-white rounded-3xl border border-[#E5E0D5] overflow-hidden landing-card-elevated">
          {/* Accessible Single-Row Scrollable Tablist */}
          <div
            role="tablist"
            aria-label="استعراض شاشات نظام حلويات POS"
            className="landing-tablist no-scrollbar max-w-full min-w-0 px-3 sm:px-5 bg-[#FAF9F6]"
          >
            {SHOWCASE_TABS.map((tab, idx) => {
              const selected = activeTab === tab.id;
              const TabIcon = tab.Icon;
              return (
                <button
                  key={tab.id}
                  ref={(el) => {
                    tabRefs.current[idx] = el;
                  }}
                  id={`${baseId}-tab-${tab.id}`}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  aria-controls={`${baseId}-panel-${tab.id}`}
                  tabIndex={selected ? 0 : -1}
                  onClick={() => selectTab(tab.id, idx)}
                  onKeyDown={(e) => handleTabKeyDown(e, idx)}
                  className="landing-tab"
                >
                  <TabIcon className="w-4 h-4 shrink-0" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>

          {/* Panels rendered in shared grid cell with hidden="until-found" and styling on inner wrapper */}
          <div className="grid">
            {/* TAB 1: LIVE INTERACTIVE MINI POS */}
            <div
              ref={(el) => {
                panelRefs.current.pos = el;
              }}
              id={`${baseId}-panel-pos`}
              role="tabpanel"
              aria-labelledby={`${baseId}-tab-pos`}
              tabIndex={activeTab === 'pos' ? 0 : undefined}
              className="col-start-1 row-start-1"
            >
              <div className="p-5 sm:p-7 grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
                <div className="lg:col-span-7 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs font-bold text-gray-800">
                      اضغط على أي صنف لإضافته إلى السلة التجريبية:
                    </p>
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-emerald-800 bg-emerald-50 border border-emerald-200 px-2.5 py-0.5 rounded-full">
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-600" aria-hidden="true" />
                      يعمل حتى بدون إنترنت
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {SIM_CATALOG.map((item) => {
                      const ItemIcon = item.Icon;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => addToSimCart(item)}
                          className="group text-right p-4 rounded-2xl bg-[#F8F7F4] hover:bg-white border border-[#E5E0D5] hover:border-[#102E22]/45 hover:shadow-sm transition-all flex items-center justify-between gap-3"
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <span
                              className={`w-11 h-11 rounded-xl ${item.tone} border border-black/5 flex items-center justify-center shrink-0 transition-transform group-hover:scale-105`}
                            >
                              <ItemIcon className="w-5 h-5" />
                            </span>
                            <div className="min-w-0 space-y-0.5">
                              <div className="flex items-center gap-1.5">
                                <span className="text-[11px] font-medium text-[#5A6560]">
                                  {item.category}
                                </span>
                                <span className="font-mono text-[10px] text-[#7A847E]">{item.sku}</span>
                              </div>
                              <p className="font-bold text-xs sm:text-sm text-[#131E19] truncate">
                                {item.name}
                              </p>
                              <p className="text-[11px] font-medium text-[#5A6560] truncate">
                                خصم BOM: {item.bomHint}
                              </p>
                            </div>
                          </div>
                          <span className="landing-display font-bold text-xs sm:text-sm text-[#102E22] tabular-nums shrink-0">
                            {item.price} ر.س
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  {issuedFlash && (
                    <div
                      role="status"
                      className="rounded-2xl bg-emerald-50 border border-emerald-200 p-3.5 text-xs font-bold text-emerald-900 flex flex-wrap items-center justify-between gap-2"
                    >
                      <span className="inline-flex items-center gap-2">
                        <span className="w-5 h-5 rounded-full bg-emerald-600 text-white inline-flex items-center justify-center shrink-0">
                          <IconCheck className="w-3 h-3" />
                        </span>
                        <span>
                          تم إصدار الفاتورة #INV-{lastIssuedNum} وإرسالها تلقائياً إلى شاشة المطبخ KDS
                        </span>
                      </span>
                      <button
                        type="button"
                        onClick={() => selectTab('kds', 2)}
                        className="inline-flex items-center gap-1 underline text-[#143629] font-bold"
                      >
                        <span>شاهدها في المطبخ</span>
                        <IconArrowLeft className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}
                </div>

                <div className="lg:col-span-5 rounded-2xl bg-[#F8F7F4] border border-[#E5E0D5] p-4 sm:p-5 space-y-3.5">
                  <div className="flex items-center justify-between border-b border-[#E5E0D5] pb-3">
                    <div className="flex items-center gap-2">
                      <IconReceiptTax className="w-4 h-4 text-[#102E22]" />
                      <span className="font-bold text-xs text-[#131E19]">سلة الكاشير الحيّة</span>
                    </div>
                    <span className="font-mono text-[11px] font-semibold text-[#102E22] bg-white px-2 py-0.5 rounded-md border border-[#E5E0D5]">
                      #INV-{lastIssuedNum + 1}
                    </span>
                  </div>

                  {simCart.length === 0 ? (
                    <p className="py-7 text-center text-xs font-semibold text-gray-500">
                      السلة فارغة — اضغط على أي صنف يميناً للتجربة
                    </p>
                  ) : (
                    <div className="space-y-2">
                      {simCart.map((row) => {
                        const RowIcon = row.item.Icon;
                        return (
                          <div
                            key={row.item.id}
                            className="bg-white rounded-xl p-2.5 border border-[#E5E8E2] flex items-center justify-between gap-2 text-xs"
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              <span
                                className={`w-8 h-8 rounded-lg ${row.item.tone} flex items-center justify-center shrink-0`}
                              >
                                <RowIcon className="w-4 h-4" />
                              </span>
                              <div className="min-w-0">
                                <p className="font-bold text-[#15201B] truncate">{row.item.name}</p>
                                <p className="text-[11px] font-semibold text-gray-500 tabular-nums">
                                  {(row.item.price * row.qty).toFixed(2)} ر.س
                                </p>
                              </div>
                            </div>
                            <div className="flex items-center gap-1 shrink-0">
                              <button
                                type="button"
                                aria-label={`تقليل كمية ${row.item.name}`}
                                onClick={() => updateSimQty(row.item.id, -1)}
                                className="w-7 h-7 rounded-lg bg-[#F6F7F3] border border-[#E5E8E2] font-bold hover:bg-gray-200 transition-colors"
                              >
                                −
                              </button>
                              <span className="w-6 text-center font-bold tabular-nums">{row.qty}</span>
                              <button
                                type="button"
                                aria-label={`زيادة كمية ${row.item.name}`}
                                onClick={() => updateSimQty(row.item.id, 1)}
                                className="w-7 h-7 rounded-lg bg-[#143629] text-white font-bold hover:bg-[#1E4D3B] transition-colors"
                              >
                                +
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  <div className="pt-2.5 border-t border-dashed border-gray-300 space-y-1.5 text-xs">
                    <div className="flex justify-between text-gray-600 font-semibold">
                      <span>المجموع قبل الضريبة</span>
                      <span className="tabular-nums">{simSubtotal.toFixed(2)} ر.س</span>
                    </div>
                    <div className="flex justify-between text-gray-600 font-semibold">
                      <span>ضريبة القيمة المضافة (15%)</span>
                      <span className="tabular-nums">{simVat.toFixed(2)} ر.س</span>
                    </div>
                    <div className="flex justify-between text-sm font-bold text-[#143629] pt-1">
                      <span>الإجمالي النهائي</span>
                      <span className="tabular-nums">{simTotal.toFixed(2)} ر.س</span>
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled={simCart.length === 0}
                    onClick={issueSimSale}
                    className="btn btn-primary btn-md w-full"
                  >
                    <IconReceiptTax className="w-4 h-4" />
                    <span>إصدار فاتورة تجريبية وإرسالها للمطبخ</span>
                  </button>
                </div>
              </div>
            </div>

            {/* TAB 2: QR MENU & LIVE PAGER */}
            <div
              ref={(el) => {
                panelRefs.current.qr = el;
              }}
              id={`${baseId}-panel-qr`}
              role="tabpanel"
              aria-labelledby={`${baseId}-tab-qr`}
              tabIndex={activeTab === 'qr' ? 0 : undefined}
              className="col-start-1 row-start-1"
            >
              <div className="p-5 sm:p-7 grid grid-cols-1 lg:grid-cols-12 gap-6 items-center">
                <div className="lg:col-span-6 space-y-4">
                  <h3 className="text-lg sm:text-xl font-bold text-[#15201B]">
                    تجربة طلب رقمية فائقة السرعة على جوال كل زبون
                  </h3>
                  <p className="text-xs sm:text-sm text-gray-600 leading-relaxed">
                    يفتح منيو QR في أقل من ثانية بوزن 10 KB فقط، يدعم العربية والإنجليزية، يعرض
                    السعرات ومسببات الحساسية، ويتابع حالة الطلب بالبيجر الحي مع بطاقة أختام رقمية
                    لزيادة تكرار الزيارات.
                  </p>
                  <ul className="space-y-2 text-xs sm:text-sm font-semibold text-gray-700">
                    {[
                      'مصمم ألوان وهوية متكامل + 3 قوالب عرض احترافية',
                      'نداء النادل وطلب الحساب مباشرة من الطاولة',
                      'بطاقة ولاء Apple / Google Wallet وتذكير جغرافي بالقرب من الفرع',
                    ].map((point) => (
                      <li key={point} className="flex items-start gap-2">
                        <IconCheck className="w-4 h-4 text-[#143629] shrink-0 mt-0.5" />
                        <span>{point}</span>
                      </li>
                    ))}
                  </ul>

                  <div className="pt-2 space-y-2.5">
                    <p className="text-[11px] font-bold text-gray-500">
                      جرّب تغيير حالة بيجر الزبون الحي في المعاينة:
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {(
                        [
                          { id: 'preparing', label: 'قيد التحضير', Icon: IconFlame },
                          { id: 'ready', label: 'جاهز للاستلام', Icon: IconBell },
                          { id: 'completed', label: 'تم التسليم + تقييم', Icon: IconStar },
                        ] as const
                      ).map(({ id, label, Icon }) => (
                        <button
                          key={id}
                          type="button"
                          onClick={() => setQrStage(id)}
                          className={`btn btn-sm ${qrStage === id ? 'btn-primary' : 'btn-secondary'}`}
                        >
                          <Icon className="w-3.5 h-3.5" />
                          <span>{label}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                <div className="lg:col-span-6 flex justify-center">
                  <div className="w-full max-w-[300px] rounded-[2rem] bg-[#10291F] p-2.5 landing-device-shadow">
                    <div className="rounded-[1.6rem] bg-[#F6F7F3] p-4 space-y-3">
                      <div className="flex items-center justify-between">
                        <span className="inline-flex items-center gap-1.5 text-xs font-bold text-[#143629]">
                          <IconCoffee className="w-3.5 h-3.5" />
                          محمصة رشفة
                        </span>
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-white border border-[#E5E8E2] text-gray-700">
                          طاولة 4
                        </span>
                      </div>

                      <div
                        className={`rounded-2xl p-4 text-center space-y-1.5 border transition-colors ${
                          qrStage === 'ready'
                            ? 'bg-emerald-700 text-white border-emerald-800'
                            : qrStage === 'completed'
                            ? 'bg-amber-50 text-amber-950 border-amber-200'
                            : 'bg-white text-[#15201B] border-[#E5E8E2]'
                        }`}
                      >
                        <p className="text-[10px] font-semibold opacity-80">بيجر الطلب المباشر</p>
                        <p className="text-2xl font-mono font-bold tracking-tight">P-48</p>
                        <div className="inline-flex items-center justify-center gap-1.5 text-xs font-bold">
                          {qrStage === 'preparing' ? (
                            <>
                              <IconFlame className="w-3.5 h-3.5 text-amber-600" />
                              <span>الباريستا يحضّر طلبك الآن...</span>
                            </>
                          ) : qrStage === 'ready' ? (
                            <>
                              <IconBell className="w-3.5 h-3.5 text-amber-300" />
                              <span>طلبك جاهز — تفضّل للاستلام</span>
                            </>
                          ) : (
                            <>
                              <IconStar className="w-3.5 h-3.5 text-amber-600" />
                              <span>نرجو تقييم تجربتك معنا (5/5)</span>
                            </>
                          )}
                        </div>
                      </div>

                      <div className="rounded-2xl bg-[#102E22] text-white p-3.5 space-y-2.5">
                        <div className="flex items-center justify-between text-[11px] font-semibold">
                          <span className="inline-flex items-center gap-1.5">
                            <IconWallet className="w-3.5 h-3.5 text-[#E5B976]" />
                            بطاقة ولاء العميل
                          </span>
                          <span className="text-[#E5B976] tabular-nums">6 / 8 أختام</span>
                        </div>
                        <div className="grid grid-cols-8 gap-1">
                          {Array.from({ length: 8 }).map((_, i) => (
                            <span
                              key={i}
                              className={`h-5 rounded-md flex items-center justify-center ${
                                i < 6 ? 'bg-[#E5B976] text-[#102E22]' : 'bg-white/15'
                              }`}
                            >
                              {i < 6 && <IconCheck className="w-3 h-3" />}
                            </span>
                          ))}
                        </div>
                        <p className="text-[11px] text-emerald-100/90">
                          تبقّى ختمان فقط للحصول على مشروب مجاني
                        </p>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* TAB 3: KDS & SMART BOM INVENTORY */}
            <div
              ref={(el) => {
                panelRefs.current.kds = el;
              }}
              id={`${baseId}-panel-kds`}
              role="tabpanel"
              aria-labelledby={`${baseId}-tab-kds`}
              tabIndex={activeTab === 'kds' ? 0 : undefined}
              className="col-start-1 row-start-1"
            >
              <div className="p-5 sm:p-7 grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
                <div className="lg:col-span-8 space-y-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="font-bold text-sm text-[#15201B]">
                      تذاكر شاشة المطبخ الحيّة (اضغط على أي تذكرة لتحديث حالتها)
                    </h3>
                    <span className="text-[11px] font-semibold text-gray-500">
                      متزامن لحظياً مع شاشة التلفاز
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {kdsTickets.map((t) => (
                      <div
                        key={t.id}
                        className={`rounded-2xl p-4 border space-y-3 transition-colors ${
                          t.status === 'ready'
                            ? 'bg-emerald-50/75 border-emerald-300'
                            : t.status === 'preparing'
                            ? 'bg-amber-50/70 border-amber-300'
                            : 'bg-[#F8F9F6] border-[#E5E8E2]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="px-2 py-0.5 rounded-lg bg-[#143629] text-white font-mono text-xs font-bold">
                              {t.pager}
                            </span>
                            <span className="text-xs font-bold text-[#15201B]">{t.table}</span>
                          </div>
                          <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-gray-500 tabular-nums">
                            <IconClock className="w-3 h-3" />
                            منذ {t.mins} د
                          </span>
                        </div>
                        <p className="text-xs font-semibold text-gray-700 leading-relaxed">{t.items}</p>
                        <button
                          type="button"
                          onClick={() => advanceSimTicket(t.id)}
                          className={`btn btn-sm w-full ${
                            t.status === 'ready' ? 'btn-soft' : 'btn-primary'
                          }`}
                        >
                          {t.status === 'pending' ? (
                            <>
                              <IconFlame className="w-3.5 h-3.5" />
                              <span>ابدأ التحضير</span>
                            </>
                          ) : t.status === 'preparing' ? (
                            <>
                              <IconBell className="w-3.5 h-3.5" />
                              <span>جاهز (رنين البيجر)</span>
                            </>
                          ) : (
                            <>
                              <IconCheck className="w-3.5 h-3.5" />
                              <span>جاهز للاستلام — إعادة</span>
                            </>
                          )}
                        </button>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="lg:col-span-4 rounded-2xl bg-[#F6F7F3] border border-[#E5E8E2] p-5 space-y-4">
                  <div className="flex items-center gap-2">
                    <IconBox className="w-4 h-4 text-[#143629]" />
                    <h3 className="font-bold text-xs text-[#15201B]">مراقبة المخزون الذكي (BOM)</h3>
                  </div>
                  <div className="space-y-3">
                    {[
                      { name: 'حبوب بن إثيوبي مختص', qty: '4,250 جم', pct: 76, tone: 'bg-[#143629]' },
                      { name: 'حليب طازج كامل الدسم', qty: '14.5 لتر', pct: 58, tone: 'bg-[#1E4D3B]' },
                      { name: 'أكواب قهوة باردة 12oz', qty: '42 كوب (قارب النفاد)', pct: 18, tone: 'bg-rose-600' },
                    ].map((m) => (
                      <div key={m.name} className="space-y-1.5">
                        <div className="flex justify-between gap-2 text-[11px] font-semibold">
                          <span className="text-gray-800">{m.name}</span>
                          <span
                            className={`tabular-nums ${
                              m.pct < 25 ? 'text-rose-700 font-bold' : 'text-gray-600'
                            }`}
                          >
                            {m.qty}
                          </span>
                        </div>
                        <div className="h-2 rounded-full bg-white border border-[#E5E8E2] overflow-hidden">
                          <div className={`h-full rounded-full ${m.tone}`} style={{ width: `${m.pct}%` }} />
                        </div>
                      </div>
                    ))}
                  </div>
                  <p className="text-[11px] text-gray-600 leading-relaxed pt-1 border-t border-[#E5E8E2]">
                    يُخصم كل مكون آلياً مع كل فاتورة، ويُضاف تلقائياً عند تسجيل فواتير المشتريات.
                  </p>
                </div>
              </div>
            </div>

            {/* TAB 4: FINANCE, PROFIT & ZATCA */}
            <div
              ref={(el) => {
                panelRefs.current.finance = el;
              }}
              id={`${baseId}-panel-finance`}
              role="tabpanel"
              aria-labelledby={`${baseId}-tab-finance`}
              tabIndex={activeTab === 'finance' ? 0 : undefined}
              className="col-start-1 row-start-1"
            >
              <div className="p-5 sm:p-7 grid grid-cols-1 lg:grid-cols-12 gap-6 items-center">
                <div className="lg:col-span-7 grid grid-cols-2 sm:grid-cols-3 gap-3">
                  {[
                    { label: 'صافي المبيعات (بدون ضريبة)', val: '42,600 ر.س', note: 'هذا الشهر' },
                    { label: 'تكلفة البضاعة (Food Cost)', val: '12,354 ر.س', note: '29% مثالي' },
                    { label: 'صافي الربح التشغيلي', val: '19,846 ر.س', note: 'هامش 46.5%', accent: true },
                    { label: 'ضريبة المخرجات (VAT)', val: '6,390 ر.س', note: 'مرتبطة بـ ZATCA' },
                    { label: 'ضريبة المدخلات (المشتريات)', val: '1,920 ر.س', note: 'قابلة للاسترداد' },
                    { label: 'صافي الضريبة المستحقة', val: '4,470 ر.س', note: 'جاهز للإقرار' },
                  ].map((kpi) => (
                    <div
                      key={kpi.label}
                      className={`rounded-2xl p-4 border ${
                        kpi.accent
                          ? 'bg-[#102E22] text-white border-[#102E22]'
                          : 'bg-[#F8F7F4] text-[#131E19] border-[#E5E0D5]'
                      }`}
                    >
                      <p className={`text-[11px] font-medium ${kpi.accent ? 'text-emerald-200' : 'text-[#5A6560]'}`}>
                        {kpi.label}
                      </p>
                      <p className="landing-display text-base sm:text-lg font-bold tabular-nums mt-1">
                        {kpi.val}
                      </p>
                      <p className={`text-[11px] font-semibold mt-0.5 ${kpi.accent ? 'text-[#E5B976]' : 'text-emerald-700'}`}>
                        {kpi.note}
                      </p>
                    </div>
                  ))}
                </div>

                <div className="lg:col-span-5 rounded-2xl bg-[#F6F7F3] border border-[#E5E8E2] p-5 space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <MiniZatcaQrSvg className="w-8 h-8 rounded-md border border-[#E5E8E2]" />
                      <span className="font-bold text-xs text-[#15201B]">جاهزية فوترة ZATCA</span>
                    </div>
                    <span className="px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-bold">
                      Phase 1 & 2 Ready
                    </span>
                  </div>
                  <ul className="space-y-2 text-xs font-semibold text-gray-700">
                    {[
                      'رمز QR ضريبي TLV فوري على كل فاتورة حرارية',
                      'توليد ملفات UBL 2.1 XML مع عدّاد ICV وسلسلة PIH',
                      'إشعارات دائنة رسمية (Type 381) للمرتجعات',
                      'تصدير Excel / CSV للمبيعات والمصروفات والموردين',
                    ].map((line) => (
                      <li key={line} className="flex items-start gap-2">
                        <IconCheck className="w-3.5 h-3.5 text-[#143629] shrink-0 mt-0.5" />
                        <span>{line}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

export function BusinessFitAndRoiSection() {
  const [selectedBiz, setSelectedBiz] = useState<BusinessPresetKey>('cafe');
  const [branches, setBranches] = useState<number>(1);
  const [usesSeparateQr, setUsesSeparateQr] = useState(true);
  const [usesSeparateKds, setUsesSeparateKds] = useState(true);
  const [usesSeparateInv, setUsesSeparateInv] = useState(true);

  const biz = BUSINESS_PRESETS[selectedBiz];
  const BizIcon = biz.Icon;

  // Typical fragmented market monthly cost per branch in SAR
  const legacyPerBranch =
    320 + (usesSeparateQr ? 140 : 0) + (usesSeparateKds ? 110 : 0) + (usesSeparateInv ? 150 : 0);
  const legacyMonthly = legacyPerBranch * branches;
  // Basic supports up to 2 branches without BOM inventory; Pro supports up to 5 branches with all 12 features
  const recommendedPlan =
    branches <= 2 && !usesSeparateInv
      ? { name: 'أساسي (Basic)', price: 149 }
      : branches <= 5
      ? { name: 'احترافي (Pro)', price: 299 }
      : { name: 'مؤسسات (Enterprise)', price: 599 };
  const monthlySaving = Math.max(0, legacyMonthly - recommendedPlan.price);
  const yearlySaving = monthlySaving * 12;
  const savingPct = legacyMonthly > 0 ? Math.round((monthlySaving / legacyMonthly) * 100) : 0;

  return (
    <section className="bg-white border-y border-[#E5E0D5] py-16 sm:py-24">
      <div className="max-w-6xl mx-auto px-4 sm:px-6 space-y-16">
        {/* Part 1: Tailored by Business Type */}
        <div className="space-y-6">
          <div className="max-w-2xl space-y-3">
            <h2 className="text-[clamp(1.6rem,1.25rem+1.4vw,2.25rem)] font-bold text-[#131E19] leading-[1.32]">
              مصمم ليناسب طبيعة نشاطك بدقة
            </h2>
            <p className="landing-prose text-sm sm:text-base text-[#4A5550] leading-[1.85]">
              اختر نوع مشروعك لتشاهد كيف يتكيف النظام مع يوم عملك الحقيقي.
            </p>
          </div>

          <div className="flex flex-wrap gap-2.5">
            {(Object.keys(BUSINESS_PRESETS) as BusinessPresetKey[]).map((key) => {
              const item = BUSINESS_PRESETS[key];
              const PresetIcon = item.Icon;
              const active = selectedBiz === key;
              return (
                <button
                  key={key}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setSelectedBiz(key)}
                  className={`btn btn-md ${active ? 'btn-primary' : 'btn-secondary'}`}
                >
                  <PresetIcon className="w-4 h-4" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
            <div className="lg:col-span-8 rounded-3xl bg-[#F8F7F4] border border-[#E5E0D5] p-6 sm:p-8 space-y-4">
              <h3 className="text-lg sm:text-xl font-bold text-[#131E19] leading-[1.4]">
                {biz.headline}
              </h3>
              <p className="landing-prose text-sm text-[#4A5550] leading-[1.85]">{biz.summary}</p>
              <ul className="space-y-2.5 pt-1 text-xs sm:text-sm font-medium text-[#131E19]">
                {biz.highlights.map((h) => (
                  <li key={h} className="flex items-start gap-2.5">
                    <span className="w-5 h-5 rounded-full bg-[#102E22]/10 text-[#102E22] inline-flex items-center justify-center shrink-0 mt-1">
                      <IconCheck className="w-3 h-3" />
                    </span>
                    <span>{h}</span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="lg:col-span-4 rounded-3xl bg-[#102E22] text-white p-6 sm:p-8 flex flex-col justify-between gap-6 border border-[#1E4D3B]/60 landing-device-shadow">
              <div className="space-y-3">
                <span className="w-11 h-11 rounded-2xl bg-white/10 border border-white/15 inline-flex items-center justify-center text-[#E5B976]">
                  <BizIcon className="w-5 h-5" />
                </span>
                <p className="text-xs text-emerald-200 font-medium">{biz.metricLabel}</p>
                <p className="landing-display text-3xl font-bold text-[#E5B976] leading-tight">
                  {biz.metricValue}
                </p>
              </div>
              <Link
                to="/signup"
                className="btn bg-white text-[#102E22] hover:bg-emerald-50 border-white btn-md w-full"
              >
                <span>ابدأ 7 أيام مجاناً لنشاطك</span>
                <IconArrowLeft className="w-4 h-4" />
              </Link>
            </div>
          </div>
        </div>

        {/* Part 2: Interactive SaaS ROI & Savings Calculator */}
        <div className="rounded-3xl bg-[#F8F7F4] border border-[#E5E0D5] p-6 sm:p-9 grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
          <div className="lg:col-span-7 space-y-5">
            <div className="space-y-2">
              <h2 className="text-xl sm:text-2xl font-bold text-[#131E19] leading-[1.35]">
                كم توفّر سنوياً عند توحيد أنظمتك في حلويات POS؟
              </h2>
              <p className="landing-prose text-xs sm:text-sm text-[#4A5550] leading-[1.85]">
                بدلاً من دفع 4 اشتراكات منفصلة (كاشير، منيو QR، شاشة مطبخ، ومخزون وفوترة)، كل شيء في
                باقة واحدة متكاملة.
              </p>
            </div>

            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-semibold">
                <label htmlFor="roi-branches-range" className="text-[#131E19]">
                  عدد فروع مشروعك:
                </label>
                <div className="flex items-center gap-1.5">
                  {[1, 2, 5, 10].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setBranches(preset)}
                      className={`px-2.5 py-1 rounded-lg text-xs font-semibold border transition-colors tabular-nums ${
                        branches === preset
                          ? 'bg-[#102E22] text-white border-[#102E22]'
                          : 'bg-white text-[#4A5550] border-[#E5E0D5] hover:border-[#102E22]/40'
                      }`}
                    >
                      {preset}
                    </button>
                  ))}
                  <span className="px-3 py-1 rounded-xl bg-white border border-[#E5E0D5] text-[#102E22] font-bold tabular-nums">
                    {branches} {branches === 1 ? 'فرع' : branches === 2 ? 'فرعان' : 'فروع'}
                  </span>
                </div>
              </div>
              <input
                id="roi-branches-range"
                type="range"
                min={1}
                max={12}
                value={branches}
                onChange={(e) => setBranches(Number(e.target.value))}
                className="landing-range"
              />
            </div>

            <div className="flex flex-wrap gap-2.5 text-xs font-semibold">
              {[
                { label: 'اشتراك منيو QR منفصل', checked: usesSeparateQr, set: setUsesSeparateQr },
                { label: 'نظام مطبخ / بيجر KDS', checked: usesSeparateKds, set: setUsesSeparateKds },
                { label: 'مخزون وصفات وفوترة ZATCA', checked: usesSeparateInv, set: setUsesSeparateInv },
              ].map((opt) => (
                <label
                  key={opt.label}
                  className={`inline-flex items-center gap-2 px-3.5 py-2.5 rounded-xl border cursor-pointer transition-colors ${
                    opt.checked
                      ? 'bg-white border-[#102E22] text-[#131E19] shadow-xs'
                      : 'bg-transparent border-[#DFD9CC] text-[#5A6560]'
                  }`}
                >
                  <input name="landing_showcase_checkbox_1"
                    type="checkbox"
                    checked={opt.checked}
                    onChange={(e) => opt.set(e.target.checked)}
                    className="w-4 h-4 accent-[#102E22] rounded"
                  />
                  <span>{opt.label}</span>
                </label>
              ))}
            </div>
          </div>

          <div className="lg:col-span-5 bg-white rounded-2xl border border-[#E5E0D5] p-6 space-y-4 landing-card-elevated">
            <div className="space-y-2.5">
              <div className="flex justify-between gap-2 text-xs font-medium text-[#5A6560]">
                <span>متوسط تكلفة الأنظمة المتفرقة</span>
                <span className="line-through tabular-nums">
                  {legacyMonthly.toLocaleString('en-US')} ر.س / شهر
                </span>
              </div>
              <div className="flex justify-between gap-2 text-xs font-semibold text-[#131E19]">
                <span>باقة حلويات الأنسب ({recommendedPlan.name})</span>
                <span className="text-[#102E22] font-bold tabular-nums">
                  {recommendedPlan.price} ر.س / شهر
                </span>
              </div>
            </div>

            <div className="pt-4 border-t border-[#E5E0D5] space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-medium text-[#5A6560]">توفيرك السنوي التقديري</p>
                {savingPct > 0 && (
                  <span className="px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200 text-[11px] font-semibold tabular-nums">
                    وفّر {savingPct}%
                  </span>
                )}
              </div>
              <p className="landing-display text-3xl sm:text-4xl font-bold text-[#102E22] tabular-nums leading-tight">
                {yearlySaving.toLocaleString('en-US')}{' '}
                <span className="text-sm font-semibold text-[#5A6560]">ر.س / سنوياً</span>
              </p>
              <p className="text-xs font-semibold text-emerald-700 tabular-nums">
                بمعدل توفير {monthlySaving.toLocaleString('en-US')} ر.س كل شهر
              </p>
            </div>

            <Link to="/signup" className="btn btn-primary btn-md w-full">
              <span>جرّب 7 أيام مجاناً وابدأ التوفير</span>
              <IconArrowLeft className="w-4 h-4" />
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}
