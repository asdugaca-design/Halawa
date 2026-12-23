import { useEffect, useId, useMemo, useState, type FormEvent } from 'react';
import { useParams } from 'react-router-dom';
import type { PreOrderItem } from '../../contracts/types';
import {
  authenticateB2bPortalCustomer,
  buildB2bOrderConfirmationWhatsAppText,
  fetchB2bPortalTenantInfo,
  submitB2bPortalOrder,
  type B2bPortalBranch,
  type B2bPortalCategory,
  type B2bPortalCustomerProfile,
  type B2bPortalProduct,
  type B2bPortalRecentOrder,
  type B2bPortalTenantInfo,
} from '../../services/b2bPortal';
import { addDaysIso } from '../../services/creditLedger';
import { normalizePhoneForWhatsApp, toLocalDateIso } from '../../services/formatters';
import { calculateTaxBreakdown, formatMoney, getCurrencyInfo, roundMoney } from '../../services/mathEngine';
import { PRE_ORDER_STATUS_META } from '../../services/workshopOps';

const DELIVERY_TIME_PRESETS = [
  { value: '06:30', label: '🌅 توصيل فجري (6:30 ص)' },
  { value: '07:00', label: '☀️ توصيل صباحي (7:00 ص)' },
  { value: '09:00', label: '🕘 صباحي متأخر (9:00 ص)' },
  { value: '12:00', label: '🌤️ ظهراً (12:00 م)' },
  { value: '17:00', label: '🌇 مسائي (5:00 م)' },
];

export function B2bPortalPage() {
  const { tenantSlug = 'alasalah' } = useParams();

  const phoneInputId = useId();
  const pinInputId = useId();
  const loginHeadingId = useId();
  const searchId = useId();

  const todayIso = toLocalDateIso();
  const tomorrowIso = addDaysIso(todayIso, 1);

  const [loadingTenant, setLoadingTenant] = useState(true);
  const [tenant, setTenant] = useState<B2bPortalTenantInfo | null>(null);
  const [branches, setBranches] = useState<B2bPortalBranch[]>([]);
  const [isLocalDemo, setIsLocalDemo] = useState(false);
  const [tenantError, setTenantError] = useState('');

  // Auth gate state (prices strictly hidden until verified!)
  const [phoneInput, setPhoneInput] = useState('');
  const [pinInput, setPinInput] = useState('');
  const [showPin, setShowPin] = useState(false);
  const [pinRequired, setPinRequired] = useState(false);
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState('');

  // Authenticated wholesale shop session
  const [customer, setCustomer] = useState<B2bPortalCustomerProfile | null>(null);
  const [categories, setCategories] = useState<B2bPortalCategory[]>([]);
  const [products, setProducts] = useState<B2bPortalProduct[]>([]);
  const [recentOrders, setRecentOrders] = useState<B2bPortalRecentOrder[]>([]);

  // Ordering workspace state
  const [activeTab, setActiveTab] = useState<'catalog' | 'history'>('catalog');
  const [selectedCatId, setSelectedCatId] = useState('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [cartQtyByProductId, setCartQtyByProductId] = useState<Record<string, number>>({});
  const [selectedBranchId, setSelectedBranchId] = useState('');
  const [deliveryDate, setDeliveryDate] = useState(tomorrowIso);
  const [deliveryTime, setDeliveryTime] = useState('07:00');
  const [fulfillmentType, setFulfillmentType] = useState<'delivery' | 'pickup'>('delivery');
  const [deliveryAddress, setDeliveryAddress] = useState('');
  const [orderNotes, setOrderNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [confirmedOrder, setConfirmedOrder] = useState<{
    orderNumber: string;
    totalAmount: number;
    deliveryDate: string;
    deliveryTime: string;
    items: PreOrderItem[];
  } | null>(null);
  const [toastMsg, setToastMsg] = useState('');

  useEffect(() => {
    let active = true;
    setLoadingTenant(true);
    setTenantError('');
    setCustomer(null);
    setCartQtyByProductId({});
    setConfirmedOrder(null);

    void fetchB2bPortalTenantInfo(tenantSlug)
      .then((res) => {
        if (!active) return;
        if (!res) {
          setTenantError('لم يتم العثور على هذا المعمل — تأكد من صحة رابط بوابة الجملة.');
          setLoadingTenant(false);
          return;
        }
        setTenant(res.tenant);
        setBranches(res.branches);
        setSelectedBranchId(res.branches[0]?.id || '');
        setIsLocalDemo(res.isLocalDemo);
        setLoadingTenant(false);
      })
      .catch(() => {
        if (!active) return;
        setTenantError('تعذر الاتصال ببوابة الجملة — تحقق من اتصال الإنترنت وأعد المحاولة.');
        setLoadingTenant(false);
      });

    return () => {
      active = false;
    };
  }, [tenantSlug]);

  const showQuickToast = (msg: string) => {
    setToastMsg(msg);
    window.setTimeout(() => setToastMsg(''), 3500);
  };

  const dec = getCurrencyInfo(tenant?.currency_code || 'SAR').decimals;
  const fmt = (v: number) =>
    formatMoney(v, tenant?.currency_code || 'SAR', tenant?.currency_symbol || 'ر.س');

  const handleLogin = async (e?: FormEvent, overridePhone?: string) => {
    e?.preventDefault();
    const targetPhone = (overridePhone ?? phoneInput).trim();
    if (!targetPhone || authLoading) return;
    setAuthLoading(true);
    setAuthError('');
    try {
      const res = await authenticateB2bPortalCustomer({
        slug: tenantSlug,
        phone: targetPhone,
        pin: pinInput,
      });
      if (!res.ok || !res.customer) {
        if (res.pin_required) setPinRequired(true);
        setAuthError(res.error || 'تعذر التحقق من حساب المحل.');
        return;
      }
      if (overridePhone) setPhoneInput(overridePhone);
      setCustomer(res.customer);
      setCategories(res.categories || []);
      setProducts(res.products || []);
      setRecentOrders(res.recent_orders || []);
      setActiveTab('catalog');
      showQuickToast(`👋 أهلاً بكم ${res.customer.name} — تم تفعيل أسعاركم الخاصة`);
    } finally {
      setAuthLoading(false);
    }
  };

  const handleRepeatOrder = (pastOrder: B2bPortalRecentOrder) => {
    const validProdIds = new Set(products.map((p) => p.id));
    const nextCart: Record<string, number> = {};
    let loadedCount = 0;
    for (const it of pastOrder.items || []) {
      if (it.product_id && validProdIds.has(it.product_id) && Number(it.qty) > 0) {
        nextCart[it.product_id] = roundMoney((nextCart[it.product_id] || 0) + Number(it.qty), 3);
        loadedCount += 1;
      }
    }
    if (loadedCount === 0) {
      showQuickToast('⚠️ أصناف تلك الطلبية غير متوفرة حالياً في القائمة.');
      return;
    }
    setCartQtyByProductId(nextCart);
    setActiveTab('catalog');
    setConfirmedOrder(null);
    showQuickToast(`🔁 تم تعبئة ${loadedCount} أصناف من الطلبية #${pastOrder.order_number} بأسعارك الحالية`);
  };

  const filteredProducts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return products.filter((p) => {
      if (selectedCatId !== 'ALL' && p.category_id !== selectedCatId) return false;
      if (!q) return true;
      return `${p.name_ar} ${p.name_en} ${p.description_ar}`.toLowerCase().includes(q);
    });
  }, [products, selectedCatId, searchQuery]);

  const cartLines = useMemo(() => {
    const prodMap = new Map(products.map((p) => [p.id, p]));
    return Object.entries(cartQtyByProductId)
      .filter(([, qty]) => Number(qty) > 0)
      .map(([pid, qty]) => {
        const prod = prodMap.get(pid);
        if (!prod) return null;
        return {
          product: prod,
          qty: roundMoney(qty, 3),
          lineTotal: roundMoney(qty * prod.unit_price, dec),
        };
      })
      .filter((x): x is NonNullable<typeof x> => Boolean(x));
  }, [cartQtyByProductId, products, dec]);

  const cartSummary = useMemo(() => {
    const sum = roundMoney(
      cartLines.reduce((acc, l) => acc + l.lineTotal, 0),
      dec
    );
    const tax = calculateTaxBreakdown(
      sum,
      tenant?.vat_mode || 'exclusive',
      tenant?.vat_rate ?? 15,
      dec
    );
    const totalPieces = roundMoney(
      cartLines.reduce((acc, l) => acc + l.qty, 0),
      3
    );
    return { sum, tax, totalPieces };
  }, [cartLines, tenant?.vat_mode, tenant?.vat_rate, dec]);

  const wouldExceedCredit = Boolean(
    customer &&
      customer.credit_enabled &&
      customer.credit_limit > 0 &&
      customer.current_balance + cartSummary.tax.grandTotal > customer.credit_limit
  );

  const handleSubmitOrder = async (e: FormEvent) => {
    e.preventDefault();
    if (!tenant || !customer || submitting) return;
    if (cartLines.length === 0) {
      setSubmitError('⚠️ أضف صنفاً واحداً على الأقل إلى طلبية التوريد.');
      return;
    }
    setSubmitting(true);
    setSubmitError('');
    try {
      const res = await submitB2bPortalOrder({
        slug: tenant.slug,
        phone: customer.phone,
        pin: pinInput,
        branchId: selectedBranchId || branches[0]?.id || '',
        deliveryDate,
        deliveryTime,
        fulfillmentType,
        deliveryAddress,
        notes: orderNotes,
        items: cartLines.map((l) => ({
          product_id: l.product.id,
          qty: l.qty,
          unit: 'علبة',
        })),
      });
      if (!res.ok || !res.order_number) {
        setSubmitError(res.error || 'تعذر إرسال الطلبية — حاول مرة أخرى.');
        return;
      }

      const items = res.items || [];
      const finalTotal = res.total_amount ?? cartSummary.tax.grandTotal;
      setConfirmedOrder({
        orderNumber: res.order_number,
        totalAmount: finalTotal,
        deliveryDate: res.delivery_date || deliveryDate,
        deliveryTime: res.delivery_time || deliveryTime,
        items,
      });
      setRecentOrders((prev) => [
        {
          id: res.id || `${Date.now()}`,
          order_number: res.order_number!,
          delivery_date: res.delivery_date || deliveryDate,
          delivery_time: res.delivery_time || deliveryTime,
          fulfillment_type: fulfillmentType,
          status: 'booked',
          total_amount: finalTotal,
          items,
          notes: orderNotes,
          created_at: new Date().toISOString(),
        },
        ...prev,
      ]);
      setCartQtyByProductId({});
      setOrderNotes('');
      showQuickToast(`✅ تم استلام طلبيتكم #${res.order_number} وتحويلها مباشرة للإنتاج بالمعمل!`);
    } finally {
      setSubmitting(false);
    }
  };

  if (loadingTenant) {
    return (
      <div className="min-h-screen bg-stoneBg flex items-center justify-center p-6" dir="rtl">
        <div className="bg-white rounded-2xl border border-gray-200 px-6 py-4 text-sm font-extrabold text-forest">
          ⏳ جاري تحميل بوابة طلبات عملاء الجملة...
        </div>
      </div>
    );
  }

  if (tenantError || !tenant) {
    return (
      <div className="min-h-screen bg-stoneBg flex items-center justify-center p-6" dir="rtl">
        <div className="max-w-md w-full bg-white rounded-2xl border border-rose-200 p-6 text-center space-y-2">
          <p className="text-3xl">🏪</p>
          <h1 className="text-lg font-black text-gray-900">بوابة عملاء الجملة</h1>
          <p className="text-sm text-rose-700 font-bold">{tenantError || 'الرابط غير صالح.'}</p>
        </div>
      </div>
    );
  }

  const brandPrimary = /^#[0-9a-fA-F]{3,6}$/.test(tenant.primary_color || '')
    ? tenant.primary_color
    : '#1E4D3B';

  return (
    <div className="min-h-screen bg-stoneBg pb-20" dir="rtl">
      {/* Branded Top Header */}
      <header
        className="text-white px-4 py-4 shadow-sm"
        style={{ backgroundColor: brandPrimary }}
      >
        <div className="max-w-5xl mx-auto flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            {tenant.logo_url ? (
              <img
                src={tenant.logo_url}
                alt={tenant.name_ar}
                className="w-11 h-11 rounded-xl object-cover bg-white/10 border border-white/20"
              />
            ) : (
              <div className="w-11 h-11 rounded-xl bg-white/15 flex items-center justify-center text-2xl">
                {tenant.logo_emoji || '🧁'}
              </div>
            )}
            <div>
              <h1 className="text-base sm:text-lg font-black leading-tight">{tenant.name_ar}</h1>
              <p className="text-[11px] text-white/85 font-semibold">
                🏪 بوابة طلبات عملاء الجملة والمحلات (أسعار خاصة مخفية عن العامة)
              </p>
            </div>
          </div>

          {customer && (
            <div className="flex items-center gap-2">
              <span className="px-3 py-1 rounded-full bg-white/15 text-xs font-extrabold">
                🏪 {customer.name}
              </span>
              <button
                type="button"
                onClick={() => {
                  setCustomer(null);
                  setPinInput('');
                  setPinRequired(false);
                  setCartQtyByProductId({});
                  setConfirmedOrder(null);
                }}
                className="px-3 py-1 rounded-xl bg-white/10 hover:bg-white/20 text-xs font-bold"
              >
                تبديل المحل
              </button>
            </div>
          )}
        </div>
      </header>

      {/* Live Toast */}
      {toastMsg && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-4 inset-x-4 sm:inset-x-auto sm:left-4 z-50 bg-gray-900 text-white px-4 py-2.5 rounded-2xl shadow-lg text-xs font-extrabold max-w-md"
        >
          {toastMsg}
        </div>
      )}

      <main className="max-w-5xl mx-auto px-4 pt-5 space-y-5">
        {/* STEP 1: Unauthenticated Gate (Prices Strictly Hidden!) */}
        {!customer ? (
          <div className="max-w-lg mx-auto bg-white rounded-3xl border border-gray-200 p-6 shadow-sm space-y-5">
            <div className="text-center space-y-1.5">
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-forest-soft text-forest text-xs font-extrabold">
                🔒 دخول مخصّص لعملاء الجملة المعتمدين فقط
              </span>
              <h2 id={loginHeadingId} className="text-xl font-black text-gray-900">دخول المحل / الكافيه</h2>
              <p className="text-xs text-gray-600 leading-relaxed">
                أدخل رقم الجوال المسجّل لدى <strong>{tenant.name_ar}</strong> لعرض أسعارك الخاصة المتفق عليها، متابعة رصيدك الآجل، وإرسال طلبيتك الصباحية مباشرة لخط الإنتاج.
              </p>
            </div>

            <form aria-labelledby={loginHeadingId} onSubmit={handleLogin} className="space-y-3.5 text-xs">
              <div>
                <label htmlFor={phoneInputId} className="font-extrabold text-gray-800 block mb-1">
                  رقم الجوال المسجّل للمحل *
                </label>
                <input
                  id={phoneInputId}
                  name="b2b_phone"
                  type="tel"
                  required
                  dir="ltr"
                  inputMode="tel"
                  enterKeyHint={pinRequired ? 'next' : 'done'}
                  autoComplete="tel"
                  autoCorrect="off"
                  spellCheck={false}
                  value={phoneInput}
                  onChange={(e) => {
                    setPhoneInput(e.target.value);
                    if (authError) setAuthError('');
                  }}
                  placeholder="05XXXXXXXX"
                  className="w-full min-h-[48px] px-4 bg-stoneBg border border-gray-300 rounded-2xl text-base font-mono font-extrabold text-center focus:outline-none focus:border-forest focus:bg-white"
                />
              </div>

              {pinRequired && (
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label htmlFor={pinInputId} className="font-extrabold text-gray-800">
                      رمز الدخول الخاص بحسابكم (PIN) *
                    </label>
                    <button
                      type="button"
                      aria-pressed={showPin}
                      onClick={() => setShowPin((v) => !v)}
                      className="text-[11px] font-bold text-forest hover:underline"
                    >
                      {showPin ? '🙈 إخفاء الرمز' : '👁️ إظهار الرمز'}
                    </button>
                  </div>
                  <input
                    id={pinInputId}
                    name="b2b_pin"
                    type={showPin ? 'text' : 'password'}
                    required
                    dir="ltr"
                    inputMode="numeric"
                    enterKeyHint="done"
                    autoComplete="one-time-code"
                    autoCorrect="off"
                    spellCheck={false}
                    value={pinInput}
                    onChange={(e) => {
                      setPinInput(e.target.value);
                      if (authError) setAuthError('');
                    }}
                    placeholder="••••"
                    className="w-full min-h-[48px] px-4 bg-stoneBg border border-gray-300 rounded-2xl text-lg font-mono font-extrabold text-center tracking-widest focus:outline-none focus:border-forest focus:bg-white"
                  />
                </div>
              )}

              {authError && (
                <div
                  role="alert"
                  className="bg-rose-50 border border-rose-200 rounded-xl p-3 text-rose-800 font-bold"
                >
                  ⚠️ {authError}
                </div>
              )}

              <button
                type="submit"
                disabled={authLoading}
                className="btn btn-primary btn-lg w-full !rounded-2xl"
              >
                {authLoading ? '⏳ جاري التحقق...' : '🔓 عرض أسعاري الخاصة وتقديم طلبية'}
              </button>
            </form>

            {isLocalDemo && (
              <div className="bg-emerald-50 border border-emerald-200 rounded-2xl p-3.5 space-y-2 text-xs">
                <p className="font-extrabold text-emerald-950">
                  🧪 للتجربة الفورية في وضع المعاينة (اضغط على أي محل):
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => void handleLogin(undefined, '0504441122')}
                    className="btn btn-soft btn-sm"
                  >
                    🏪 محلات قصر الضيافة (0504441122 — أسعار خاصة ⭐)
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleLogin(undefined, '0553338899')}
                    className="btn btn-secondary btn-sm"
                  >
                    ☕ كافيه ومخبز روعة (0553338899)
                  </button>
                </div>
              </div>
            )}

            {tenant.phone && (
              <p className="text-center text-[11px] text-gray-500 font-semibold">
                هل ترغب بفتح حساب توريد جملة جديد؟ تواصل معنا على{' '}
                <a
                  href={`https://wa.me/${normalizePhoneForWhatsApp(tenant.phone, tenant.currency_code)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-forest font-extrabold underline"
                >
                  {tenant.phone}
                </a>
              </p>
            )}
          </div>
        ) : (
          /* STEP 2: Authenticated Wholesale Customer Portal */
          <>
            {/* Customer Credit & Quick Repeat Banner */}
            <div className="bg-white rounded-2xl border border-gray-200 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-base sm:text-lg font-black text-gray-900">
                    أهلاً بكم، {customer.name} 🌿
                  </h2>
                  <p className="text-xs text-gray-500 font-semibold">
                    الأسعار المعروضة أدناه مخصّصة لحسابكم فقط • مهلة السداد: {customer.payment_terms_days || 14} يوم
                  </p>
                </div>

                {recentOrders.length > 0 && (
                  <button
                    type="button"
                    onClick={() => handleRepeatOrder(recentOrders[0])}
                    className="btn btn-accent btn-md"
                  >
                    🔁 تكرار آخر طلبية بضغطة زر ({recentOrders[0].order_number})
                  </button>
                )}
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
                <div className="bg-stoneBg rounded-xl p-2.5 border border-gray-200">
                  <span className="text-[10px] font-bold text-gray-500 block">الرصيد الآجل الحالي</span>
                  <strong className="text-sm font-black text-amber-800">{fmt(customer.current_balance)}</strong>
                </div>
                <div className="bg-emerald-50 rounded-xl p-2.5 border border-emerald-200">
                  <span className="text-[10px] font-bold text-emerald-900 block">الحد الائتماني المتاح</span>
                  <strong className="text-sm font-black text-emerald-700">
                    {customer.credit_limit > 0 ? fmt(customer.available_credit) : 'مفتوح'}
                  </strong>
                </div>
                <div className="bg-rose-50 rounded-xl p-2.5 border border-rose-200">
                  <span className="text-[10px] font-bold text-rose-900 block">مبالغ متأخرة</span>
                  <strong className="text-sm font-black text-rose-700">
                    {customer.overdue_amount > 0 ? fmt(customer.overdue_amount) : '✓ لا يوجد'}
                  </strong>
                </div>
                <div className="bg-forest-soft rounded-xl p-2.5 border border-forest/20">
                  <span className="text-[10px] font-bold text-forest block">طلبية السلة الحالية</span>
                  <strong className="text-sm font-black text-forest">
                    {fmt(cartSummary.tax.grandTotal)} ({cartSummary.totalPieces} قطعة)
                  </strong>
                </div>
              </div>
            </div>

            {/* Order Confirmed Card */}
            {confirmedOrder && (
              <div className="bg-emerald-50 border-2 border-emerald-300 rounded-2xl p-5 space-y-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-base font-black text-emerald-950">
                      ✅ تم استلام طلبيتكم بنجاح — رقم #{confirmedOrder.orderNumber}
                    </h3>
                    <p className="text-emerald-900 font-bold mt-0.5">
                      موعد التجهيز والتوصيل: {confirmedOrder.deliveryDate} الساعة {confirmedOrder.deliveryTime} • الإجمالي: {fmt(confirmedOrder.totalAmount)}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {tenant.phone && (
                      <a
                        href={`https://wa.me/${normalizePhoneForWhatsApp(tenant.phone, tenant.currency_code)}?text=${encodeURIComponent(
                          buildB2bOrderConfirmationWhatsAppText({
                            tenant,
                            customerName: customer.name,
                            orderNumber: confirmedOrder.orderNumber,
                            deliveryDate: confirmedOrder.deliveryDate,
                            deliveryTime: confirmedOrder.deliveryTime,
                            fulfillmentType,
                            items: confirmedOrder.items,
                            totalAmount: confirmedOrder.totalAmount,
                          })
                        )}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="btn btn-primary btn-sm"
                      >
                        💬 إرسال نسخة للمعمل بالواتساب
                      </a>
                    )}
                    <button
                      type="button"
                      onClick={() => setConfirmedOrder(null)}
                      className="btn btn-secondary btn-sm"
                    >
                      طلبية جديدة
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Portal Sub-Tabs */}
            <div className="segmented-group overflow-x-auto max-w-full">
              <button
                type="button"
                onClick={() => setActiveTab('catalog')}
                className={`segmented-item ${activeTab === 'catalog' ? 'is-active' : ''}`}
              >
                🧁 أصناف التوريد بأسعاري ({products.length})
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('history')}
                className={`segmented-item ${activeTab === 'history' ? 'is-active' : ''}`}
              >
                📜 طلبياتي السابقة وحالتها ({recentOrders.length})
              </button>
            </div>

            {activeTab === 'history' ? (
              <div className="bg-white rounded-2xl border border-gray-200 divide-y divide-gray-100">
                {recentOrders.length === 0 ? (
                  <p className="p-8 text-center text-xs font-bold text-gray-500">
                    لا توجد طلبيات سابقة مسجّلة حتى الآن.
                  </p>
                ) : (
                  recentOrders.map((ord) => (
                    <div key={ord.id} className="p-4 flex flex-wrap items-center justify-between gap-3 text-xs">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono font-black text-forest">#{ord.order_number}</span>
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold ${
                              PRE_ORDER_STATUS_META[ord.status]?.badgeClass || 'bg-gray-100 text-gray-700'
                            }`}
                          >
                            {PRE_ORDER_STATUS_META[ord.status]?.label || ord.status}
                          </span>
                          <span className="text-gray-500 font-mono">
                            موعد التسليم: {ord.delivery_date} ({ord.delivery_time})
                          </span>
                        </div>
                        <p className="text-gray-700 font-semibold">
                          {ord.items.map((it) => `${it.name_ar} ×${it.qty}`).join(' • ')}
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        <strong className="text-sm font-black text-gray-900">{fmt(ord.total_amount)}</strong>
                        <button
                          type="button"
                          onClick={() => handleRepeatOrder(ord)}
                          className="btn btn-soft btn-sm"
                        >
                          🔁 تكرار الطلبية
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            ) : (
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
                {/* Products Catalog Column */}
                <div className="lg:col-span-8 space-y-3">
                  <div className="bg-white rounded-2xl border border-gray-200 p-3 flex flex-wrap items-center gap-2">
                    <search className="flex-1 min-w-[180px]">
                      <label htmlFor={searchId} className="visually-hidden">ابحث في أصناف التوريد</label>
                      <input
                        id={searchId}
                        type="search"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="ابحث باسم الصنف..."
                        className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl text-xs font-bold"
                      />
                    </search>
                    <div className="flex flex-wrap gap-1.5 text-xs">
                      <button
                        type="button"
                        onClick={() => setSelectedCatId('ALL')}
                        className={`px-3 py-1.5 rounded-xl font-extrabold border ${
                          selectedCatId === 'ALL'
                            ? 'bg-forest text-white border-forest'
                            : 'bg-stoneBg text-gray-700 border-gray-200'
                        }`}
                      >
                        الكل
                      </button>
                      {categories.map((c) => (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => setSelectedCatId(c.id)}
                          className={`px-3 py-1.5 rounded-xl font-extrabold border ${
                            selectedCatId === c.id
                              ? 'bg-forest text-white border-forest'
                              : 'bg-stoneBg text-gray-700 border-gray-200'
                          }`}
                        >
                          {c.emoji} {c.name_ar}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {filteredProducts.map((p) => {
                      const qty = cartQtyByProductId[p.id] || 0;
                      return (
                        <div
                          key={p.id}
                          className={`bg-white rounded-2xl p-3.5 border transition-colors flex flex-col justify-between gap-3 ${
                            qty > 0 ? 'border-forest ring-2 ring-forest/15' : 'border-gray-200'
                          }`}
                        >
                          <div className="flex items-start gap-3">
                            {p.image_url ? (
                              <img
                                src={p.image_url}
                                alt={p.name_ar}
                                className="w-16 h-16 rounded-xl object-cover shrink-0 bg-stoneBg"
                              />
                            ) : (
                              <div className="w-16 h-16 rounded-xl bg-stoneBg flex items-center justify-center text-3xl shrink-0">
                                {p.emoji || '🧁'}
                              </div>
                            )}
                            <div className="flex-1 min-w-0">
                              <h3 className="text-sm font-extrabold text-gray-900 leading-snug">
                                {p.name_ar}
                              </h3>
                              {p.description_ar && (
                                <p className="text-[11px] text-gray-500 line-clamp-2 mt-0.5">
                                  {p.description_ar}
                                </p>
                              )}
                              <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
                                <span className="text-sm font-black text-forest">
                                  {fmt(p.unit_price)}
                                </span>
                                {p.price_source === 'custom' ? (
                                  <span className="px-1.5 py-0.5 rounded-full bg-emerald-100 text-emerald-900 text-[10px] font-extrabold">
                                    ⭐ سعرك الخاص
                                  </span>
                                ) : p.price_source === 'wholesale' ? (
                                  <span className="px-1.5 py-0.5 rounded-full bg-blue-50 text-blue-800 text-[10px] font-extrabold">
                                    🏪 سعر الجملة
                                  </span>
                                ) : null}
                                {p.retail_price > p.unit_price && (
                                  <span className="text-[10px] text-gray-400 line-through">
                                    {fmt(p.retail_price)}
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>

                          <div className="flex items-center justify-between gap-2 pt-2 border-t border-gray-100">
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() =>
                                  setCartQtyByProductId((prev) => ({
                                    ...prev,
                                    [p.id]: Math.max(0, (prev[p.id] || 0) - 1),
                                  }))
                                }
                                className="w-8 h-8 rounded-xl bg-stoneBg border border-gray-200 font-black text-gray-700 hover:bg-gray-200"
                                aria-label={`إنقاص كمية ${p.name_ar}`}
                              >
                                −
                              </button>
                              <input
                                type="number"
                                min="0"
                                step="any"
                                dir="ltr"
                                aria-label={`كمية ${p.name_ar}`}
                                value={qty === 0 ? '' : qty}
                                placeholder="0"
                                onChange={(e) => {
                                  const v = Math.max(0, Number(e.target.value) || 0);
                                  setCartQtyByProductId((prev) => ({ ...prev, [p.id]: v }));
                                }}
                                className="w-16 h-8 px-2 bg-stoneBg border border-gray-200 rounded-xl text-center font-extrabold text-sm text-forest"
                              />
                              <button
                                type="button"
                                onClick={() =>
                                  setCartQtyByProductId((prev) => ({
                                    ...prev,
                                    [p.id]: (prev[p.id] || 0) + 1,
                                  }))
                                }
                                className="w-8 h-8 rounded-xl bg-forest text-white font-black hover:opacity-90"
                                aria-label={`زيادة كمية ${p.name_ar}`}
                              >
                                +
                              </button>
                            </div>
                            <button
                              type="button"
                              onClick={() =>
                                setCartQtyByProductId((prev) => ({
                                  ...prev,
                                  [p.id]: (prev[p.id] || 0) + 5,
                                }))
                              }
                              className="px-2.5 py-1 rounded-xl bg-forest-soft text-forest text-[11px] font-extrabold"
                            >
                              +5
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Sticky Order Checkout Card */}
                <div className="lg:col-span-4 lg:sticky lg:top-4 bg-white rounded-2xl border-2 border-forest/25 p-4 space-y-3.5 shadow-sm text-xs">
                  <div className="flex items-center justify-between border-b border-gray-100 pb-2">
                    <h3 className="text-sm font-black text-gray-900">
                      🛒 ملخص طلبية التوريد ({cartLines.length})
                    </h3>
                    {cartLines.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setCartQtyByProductId({})}
                        className="text-[11px] font-bold text-rose-600 hover:underline"
                      >
                        تفريغ
                      </button>
                    )}
                  </div>

                  {cartLines.length === 0 ? (
                    <p className="py-6 text-center text-gray-400 font-bold">
                      اختر الأصناف والكميات المطلوبة أو اضغط «تكرار آخر طلبية» بالأعلى.
                    </p>
                  ) : (
                    <div className="space-y-2 max-h-52 overflow-y-auto">
                      {cartLines.map((l) => (
                        <div
                          key={l.product.id}
                          className="flex items-center justify-between gap-2 bg-stoneBg rounded-xl px-2.5 py-2"
                        >
                          <div className="min-w-0">
                            <p className="font-extrabold text-gray-900 truncate">{l.product.name_ar}</p>
                            <p className="text-[10px] text-gray-500">
                              {l.qty} × {fmt(l.product.unit_price)}
                            </p>
                          </div>
                          <strong className="text-forest font-black whitespace-nowrap">
                            {fmt(l.lineTotal)}
                          </strong>
                        </div>
                      ))}
                    </div>
                  )}

                  <form onSubmit={handleSubmitOrder} className="space-y-3 pt-2 border-t border-gray-100">
                    {branches.length > 1 && (
                      <div>
                        <label htmlFor="b2b-branch" className="font-bold text-gray-700 block mb-1">
                          فرع المعمل المُجهِّز:
                        </label>
                        <select
                          id="b2b-branch"
                          value={selectedBranchId}
                          onChange={(e) => setSelectedBranchId(e.target.value)}
                          className="w-full h-9 px-2.5 bg-stoneBg border border-gray-200 rounded-xl font-bold"
                        >
                          {branches.map((b) => (
                            <option key={b.id} value={b.id}>
                              {b.name}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}

                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label htmlFor="b2b-date" className="font-bold text-gray-700 block mb-1">
                          تاريخ التوصيل:
                        </label>
                        <input
                          id="b2b-date"
                          type="date"
                          min={todayIso}
                          required
                          value={deliveryDate}
                          onChange={(e) => setDeliveryDate(e.target.value)}
                          className="w-full h-9 px-2 bg-stoneBg border border-gray-200 rounded-xl font-bold"
                        />
                      </div>
                      <div>
                        <label htmlFor="b2b-time" className="font-bold text-gray-700 block mb-1">
                          فترة التوصيل:
                        </label>
                        <select
                          id="b2b-time"
                          value={deliveryTime}
                          onChange={(e) => setDeliveryTime(e.target.value)}
                          className="w-full h-9 px-2 bg-stoneBg border border-gray-200 rounded-xl font-bold"
                        >
                          {DELIVERY_TIME_PRESETS.map((t) => (
                            <option key={t.value} value={t.value}>
                              {t.label}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        onClick={() => setFulfillmentType('delivery')}
                        className={`h-9 rounded-xl font-extrabold border ${
                          fulfillmentType === 'delivery'
                            ? 'bg-forest text-white border-forest'
                            : 'bg-stoneBg text-gray-700 border-gray-200'
                        }`}
                      >
                        🚚 توصيل للمحل
                      </button>
                      <button
                        type="button"
                        onClick={() => setFulfillmentType('pickup')}
                        className={`h-9 rounded-xl font-extrabold border ${
                          fulfillmentType === 'pickup'
                            ? 'bg-forest text-white border-forest'
                            : 'bg-stoneBg text-gray-700 border-gray-200'
                        }`}
                      >
                        🏪 استلام من المعمل
                      </button>
                    </div>

                    {fulfillmentType === 'delivery' && (
                      <input
                        type="text"
                        aria-label="عنوان المحل أو ملاحظة الموقع"
                        value={deliveryAddress}
                        onChange={(e) => setDeliveryAddress(e.target.value)}
                        placeholder="عنوان المحل أو الفرع (اختياري)..."
                        className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-bold"
                      />
                    )}

                    <input
                      type="text"
                      aria-label="ملاحظات للمعمل أو السائق"
                      value={orderNotes}
                      onChange={(e) => setOrderNotes(e.target.value)}
                      placeholder="ملاحظات للمعمل (مثل: تعبئة علب نصف كيلو)..."
                      className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-bold"
                    />

                    <div className="bg-forest-soft rounded-xl p-3 border border-forest/20 space-y-1">
                      <div className="flex justify-between text-forest font-bold">
                        <span>المجموع قبل الضريبة:</span>
                        <span>{fmt(cartSummary.tax.baseAmount)}</span>
                      </div>
                      {tenant.vat_mode !== 'none' && (
                        <div className="flex justify-between text-forest font-bold">
                          <span>ضريبة القيمة المضافة ({tenant.vat_rate}%):</span>
                          <span>{fmt(cartSummary.tax.vatAmount)}</span>
                        </div>
                      )}
                      <div className="flex justify-between text-sm font-black text-forest border-t border-forest/20 pt-1">
                        <span>الإجمالي التقديري:</span>
                        <span>{fmt(cartSummary.tax.grandTotal)}</span>
                      </div>
                    </div>

                    {wouldExceedCredit && (
                      <div
                        role="alert"
                        className="bg-amber-50 border border-amber-300 rounded-xl p-2.5 text-amber-950 font-bold"
                      >
                        ⚠️ تنبيه: قيمة هذه الطلبية مع رصيدكم الحالي تتجاوز الحد الائتماني المعتمد ({fmt(customer.credit_limit)}). سيتم إرسالها للمعمل للمراجعة.
                      </div>
                    )}

                    {submitError && (
                      <div
                        role="alert"
                        className="bg-rose-50 border border-rose-200 rounded-xl p-2.5 text-rose-800 font-bold"
                      >
                        {submitError}
                      </div>
                    )}

                    <button
                      type="submit"
                      disabled={submitting || cartLines.length === 0}
                      className="btn btn-primary btn-lg w-full !rounded-2xl"
                    >
                      {submitting
                        ? '⏳ جاري إرسال الطلبية للمعمل...'
                        : '✅ إرسال طلبية التوريد للمعمل الآن'}
                    </button>
                  </form>
                </div>
              </div>
            )}
          </>
        )}
      </main>
    </div>
  );
}

export default B2bPortalPage;
