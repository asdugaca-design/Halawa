import { useId, useMemo, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import type { VatMode } from '../../contracts/constants';
import type {
  Branch,
  Customer,
  OrderItem,
  Product,
  Quotation,
  QuotationItem,
  QuotationStatus,
  StaffMember,
  Tenant,
} from '../../contracts/types';
import {
  buildQuotationWhatsAppText,
  QUOTATION_STATUS_META,
  resolveCustomerProductPrice,
  summarizeQuotations,
} from '../../services/b2bDistribution';
import { addDaysIso } from '../../services/creditLedger';
import { exportCsvFile, toLocalDateIso, triggerElementPrint } from '../../services/formatters';
import {
  calculateTaxBreakdown,
  formatAmountNumber,
  formatMoney,
  getCurrencyInfo,
  roundMoney,
} from '../../services/mathEngine';
import { sendWhatsAppMessage } from '../../services/whatsappAutomation';
import { useFinanceStore } from '../../stores/financeStore';
import { usePosStore } from '../../stores/posStore';
import { useUiStore } from '../../stores/uiStore';

interface QuotationsPanelProps {
  tenant: Tenant;
  branch: Branch;
  staff: StaffMember | null;
  products: Product[];
  customers: Customer[];
  quotations: Quotation[];
  canSell: boolean;
  canManage: boolean;
}

interface DraftQuoteLine {
  key: string;
  product_id: string | null;
  name_ar: string;
  unit: string;
  qty: string;
  unit_price: string;
  price_source: 'custom' | 'wholesale' | 'retail' | 'manual';
  notes: string;
}

const DEFAULT_TERMS_AR =
  '• العرض ساري المفعول حتى تاريخ الصلاحية الموضح أعلاه.\n• التوريد خلال 24 ساعة من تأكيد الطلب، والأسعار بالريال السعودي.';

function makeQuoteLine(
  product?: Product | null,
  customer?: Customer | null
): DraftQuoteLine {
  const resolved = product
    ? resolveCustomerProductPrice(product, customer, customer?.customer_type === 'wholesale' ? 'wholesale' : undefined)
    : { unitPrice: 0, source: 'retail' as const };
  return {
    key: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    product_id: product?.id ?? null,
    name_ar: product?.name_ar ?? '',
    unit: 'علبة',
    qty: '10',
    unit_price: product ? String(resolved.unitPrice) : '0',
    price_source: product ? resolved.source : 'manual',
    notes: '',
  };
}

export function QuotationsPanel({
  tenant,
  branch,
  staff,
  products,
  customers,
  quotations,
  canSell,
  canManage,
}: QuotationsPanelProps) {
  const navigate = useNavigate();
  const saveQuotation = useFinanceStore((s) => s.saveQuotation);
  const updateQuotationStatus = useFinanceStore((s) => s.updateQuotationStatus);
  const deleteQuotation = useFinanceStore((s) => s.deleteQuotation);
  const savePreOrder = useFinanceStore((s) => s.savePreOrder);
  const showToast = useUiStore((s) => s.showToast);
  const openConfirm = useUiStore((s) => s.openConfirm);

  const tableCaptionId = useId();
  const searchId = useId();
  const formHeadingId = useId();

  const todayIso = toLocalDateIso();
  const dec = getCurrencyInfo(tenant.currency_code).decimals;
  const fmt = (v: number) => formatMoney(v, tenant.currency_code, tenant.currency_symbol);

  const [statusFilter, setStatusFilter] = useState<'ALL' | 'open' | QuotationStatus>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [formOpen, setFormOpen] = useState(false);
  const [editingQuote, setEditingQuote] = useState<Quotation | null>(null);
  const [previewQuote, setPreviewQuote] = useState<Quotation | null>(null);
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  // Form states
  const [customerId, setCustomerId] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [customerVat, setCustomerVat] = useState('');
  const [title, setTitle] = useState('عرض سعر توريد حلويات للمحلات والضيافة');
  const [issueDate, setIssueDate] = useState(todayIso);
  const [validUntil, setValidUntil] = useState(addDaysIso(todayIso, 14));
  const [vatMode, setVatMode] = useState<VatMode>(tenant.vat_mode);
  const [vatRate, setVatRate] = useState(String(tenant.vat_rate ?? 15));
  const [discountAmount, setDiscountAmount] = useState('0');
  const [termsNote, setTermsNote] = useState(DEFAULT_TERMS_AR);
  const [lines, setLines] = useState<DraftQuoteLine[]>([]);

  const selectedCustomerObj = useMemo(
    () => customers.find((c) => c.id === customerId) || null,
    [customers, customerId]
  );

  const summary = useMemo(
    () => summarizeQuotations(quotations, todayIso, dec),
    [quotations, todayIso, dec]
  );

  const filteredQuotations = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return quotations.filter((item) => {
      if (statusFilter === 'open') {
        if (item.status !== 'draft' && item.status !== 'sent') return false;
      } else if (statusFilter !== 'ALL' && item.status !== statusFilter) {
        return false;
      }
      if (!q) return true;
      return `${item.quote_number} ${item.customer_name} ${item.customer_phone} ${item.title}`
        .toLowerCase()
        .includes(q);
    });
  }, [quotations, statusFilter, searchQuery]);

  const draftTotals = useMemo(() => {
    const sum = roundMoney(
      lines.reduce(
        (acc, l) =>
          acc + roundMoney(Math.max(0, Number(l.qty) || 0) * Math.max(0, Number(l.unit_price) || 0), dec),
        0
      ),
      dec
    );
    const disc = roundMoney(Math.min(sum, Math.max(0, Number(discountAmount) || 0)), dec);
    const afterDisc = roundMoney(Math.max(0, sum - disc), dec);
    const safeRate = vatMode === 'none' ? 0 : Math.max(0, Math.min(30, Number(vatRate) || 0));
    const tax = calculateTaxBreakdown(afterDisc, vatMode, safeRate, dec);
    return { itemsSum: sum, disc, tax, safeRate };
  }, [lines, discountAmount, vatMode, vatRate, dec]);

  const openCreateForm = () => {
    setEditingQuote(null);
    setPreviewQuote(null);
    const firstWholesale = customers.find((c) => c.customer_type === 'wholesale') || null;
    setCustomerId(firstWholesale?.id || '');
    setCustomerName(firstWholesale?.name || '');
    setCustomerPhone(firstWholesale?.phone || '');
    setCustomerVat(firstWholesale?.vat_number || '');
    setTitle('عرض سعر توريد حلويات بالجملة');
    setIssueDate(todayIso);
    setValidUntil(addDaysIso(todayIso, 14));
    setVatMode(tenant.vat_mode);
    setVatRate(String(tenant.vat_rate ?? 15));
    setDiscountAmount('0');
    setTermsNote(DEFAULT_TERMS_AR);
    setLines(products.length > 0 ? [makeQuoteLine(products[0], firstWholesale)] : [makeQuoteLine(null, null)]);
    setFormOpen(true);
  };

  const openEditForm = (q: Quotation) => {
    setEditingQuote(q);
    setPreviewQuote(null);
    setCustomerId(q.customer_id || '');
    setCustomerName(q.customer_name);
    setCustomerPhone(q.customer_phone || '');
    setCustomerVat(q.customer_vat_number || '');
    setTitle(q.title || '');
    setIssueDate(q.issue_date);
    setValidUntil(q.valid_until);
    setVatMode(q.vat_mode);
    setVatRate(String(q.vat_rate));
    setDiscountAmount(String(q.discount_amount || 0));
    setTermsNote(q.terms_note || '');
    setLines(
      (q.items || []).map((it, idx) => ({
        key: `${q.id}_${idx}`,
        product_id: it.product_id,
        name_ar: it.name_ar,
        unit: it.unit || 'علبة',
        qty: String(it.qty),
        unit_price: String(it.unit_price),
        price_source: 'manual',
        notes: it.notes || '',
      }))
    );
    setFormOpen(true);
  };

  const handleCustomerSelect = (nextCustomerId: string) => {
    setCustomerId(nextCustomerId);
    const picked = customers.find((c) => c.id === nextCustomerId) || null;
    if (!picked) return;
    setCustomerName(picked.name);
    setCustomerPhone(picked.phone || '');
    setCustomerVat(picked.vat_number || '');

    // Automatically re-price existing product lines to this customer's negotiated custom prices / wholesale tier
    const prodMap = new Map(products.map((p) => [p.id, p]));
    setLines((prev) =>
      prev.map((l) => {
        if (!l.product_id) return l;
        const p = prodMap.get(l.product_id);
        if (!p) return l;
        const resolved = resolveCustomerProductPrice(
          p,
          picked,
          picked.customer_type === 'wholesale' ? 'wholesale' : undefined
        );
        return {
          ...l,
          unit_price: String(resolved.unitPrice),
          price_source: resolved.source,
        };
      })
    );
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    if (!customerName.trim()) {
      showToast('⚠️ أدخل اسم العميل أو المحل أولاً.', 'amber');
      return;
    }

    const validItems: QuotationItem[] = lines
      .filter((l) => l.name_ar.trim() && (Number(l.qty) || 0) > 0)
      .map((l) => {
        const qty = roundMoney(Math.max(0.001, Number(l.qty) || 0), 3);
        const unitPrice = roundMoney(Math.max(0, Number(l.unit_price) || 0), dec);
        return {
          product_id: l.product_id,
          name_ar: l.name_ar.trim(),
          unit: l.unit.trim() || 'وحدة',
          qty,
          unit_price: unitPrice,
          line_total: roundMoney(qty * unitPrice, dec),
          ...(l.notes.trim() ? { notes: l.notes.trim() } : {}),
        };
      });

    if (validItems.length === 0) {
      showToast('⚠️ أضف صنفاً واحداً على الأقل في عرض السعر.', 'amber');
      return;
    }

    setSaving(true);
    try {
      const saved = await saveQuotation({
        id: editingQuote?.id,
        tenantId: tenant.id,
        branchId: branch.id,
        customer_id: customerId || null,
        customer_name: customerName,
        customer_phone: customerPhone,
        customer_vat_number: customerVat,
        title,
        issue_date: issueDate,
        valid_until: validUntil,
        items: validItems,
        discount_amount: Number(discountAmount) || 0,
        vat_mode: vatMode,
        vat_rate: draftTotals.safeRate,
        terms_note: termsNote,
        actor_name: staff?.name || 'الإدارة',
        decimals: dec,
      });
      setFormOpen(false);
      setPreviewQuote(saved);
      showToast(`📄 تم حفظ عرض السعر ${saved.quote_number} بنجاح`, 'forest');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر حفظ عرض السعر', 'rose');
    } finally {
      setSaving(false);
    }
  };

  const handleConvertToPosInvoice = async (q: Quotation) => {
    if (!canSell) {
      showToast('🔒 ليست لديك صلاحية البيع لتحويل العرض إلى فاتورة.', 'amber');
      return;
    }
    const prodMap = new Map(products.map((p) => [p.id, p]));
    const matchedCust = q.customer_id
      ? customers.find((c) => c.id === q.customer_id) || null
      : null;

    const cartItems: OrderItem[] = (q.items || []).map((it, idx) => {
      const prod = it.product_id ? prodMap.get(it.product_id) : undefined;
      const productId = prod?.id || it.product_id || `quote_${q.id}_${idx}`;
      return {
        cart_key: `${productId}__quote_${q.id}_${idx}`,
        product_id: productId,
        name_ar: it.name_ar,
        name_en: prod?.name_en || it.name_ar,
        emoji: prod?.emoji || '🧁',
        qty: it.qty,
        unit_price: it.unit_price,
        unit_cost: prod?.cost ?? 0,
        modifiers: [],
        removals: [],
        item_note: it.notes || `${it.unit} — عرض سعر #${q.quote_number}`,
      };
    });

    const posStore = usePosStore.getState();
    posStore.syncScope(tenant.id, branch.id, dec);
    usePosStore.setState({
      cart: cartItems,
      orderType: 'takeaway',
      tableNumber: '1',
      guestsCount: 1,
      selectedCustomerId: matchedCust?.id || q.customer_id || null,
      selectedCustomerCustomPrices: matchedCust?.custom_prices || {},
      pricingTier: matchedCust?.customer_type === 'wholesale' ? 'wholesale' : 'retail',
      customerName: q.customer_name,
      customerPhone: q.customer_phone,
      paymentMethod: matchedCust?.credit_enabled ? 'credit' : 'cash',
      creditDueDate: addDaysIso(todayIso, matchedCust?.payment_terms_days ?? 14),
      notes: `محوّل من عرض سعر #${q.quote_number}${q.title ? ` (${q.title})` : ''}`,
      appliedCoupon: null,
      discountMode: 'fixed',
      discountInput: q.discount_amount || 0,
      cashReceived: 0,
      activeQrSourceId: null,
      activeTableTabId: null,
      activeTableTabSentQty: {},
      activeTableTabUpdatedAt: null,
    });
    posStore.saveDraftCart(tenant.id, branch.id);
    await updateQuotationStatus({ quotationId: q.id, status: 'converted' });
    showToast(`🛒 تم تحويل عرض السعر ${q.quote_number} إلى فاتورة بالكاشير`, 'forest');
    navigate('/pos');
  };

  const handleConvertToPreOrder = async (q: Quotation) => {
    setBusyId(q.id);
    try {
      const po = await savePreOrder({
        tenantId: tenant.id,
        branchId: branch.id,
        customer_id: q.customer_id,
        customer_name: q.customer_name,
        customer_phone: q.customer_phone,
        occasion_label: q.title || `طلبية من عرض ${q.quote_number}`,
        delivery_date: addDaysIso(todayIso, 1),
        delivery_time: '10:00',
        fulfillment_type: 'delivery',
        delivery_address: '',
        items: q.items.map((it) => ({
          product_id: it.product_id,
          name_ar: it.name_ar,
          unit: it.unit,
          qty: it.qty,
          unit_price: it.unit_price,
          line_total: it.line_total,
          notes: it.notes,
        })),
        deposit_amount: 0,
        deposit_method: 'transfer',
        actor_name: staff?.name || 'الإدارة',
        notes: `محوّل من عرض السعر ${q.quote_number}`,
        decimals: dec,
      });
      await updateQuotationStatus({
        quotationId: q.id,
        status: 'converted',
        convertedPreOrderId: po.id,
      });
      showToast(`🎂 تم تحويل عرض السعر ${q.quote_number} إلى حجز رقم ${po.order_number}`, 'forest');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر التحويل إلى حجز', 'rose');
    } finally {
      setBusyId(null);
    }
  };

  const handleSendWhatsApp = async (q: Quotation) => {
    const text = buildQuotationWhatsAppText(q, tenant);
    const res = await sendWhatsAppMessage({
      phone: q.customer_phone,
      text,
      tenant,
      allowFallbackToWaMe: true,
    });
    if (q.status === 'draft') {
      await updateQuotationStatus({ quotationId: q.id, status: 'sent' });
    }
    if (res.ok && res.via !== 'wa_me') {
      showToast(`💬 تم إرسال عرض السعر ${q.quote_number} عبر واتساب`, 'forest');
    }
  };

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="bg-white rounded-2xl p-4 border border-gray-200 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg sm:text-xl font-extrabold text-gray-900">
            📄 عروض الأسعار الرسمية للمحلات والمناسبات
          </h1>
          <p className="text-xs text-gray-500">
            أصدر عرض سعر رسمي مطبوع A4 بأسعار العميل الخاصة وأرسله واتساب، وحوّله بضغطة زر إلى فاتورة أو حجز
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              if (filteredQuotations.length === 0) return;
              exportCsvFile(
                `عروض-الأسعار-${todayIso}.csv`,
                ['رقم العرض', 'التاريخ', 'صالح حتى', 'العميل', 'الجوال', 'الموضوع', 'الإجمالي', 'الحالة'],
                filteredQuotations.map((q) => [
                  q.quote_number,
                  q.issue_date,
                  q.valid_until,
                  q.customer_name,
                  q.customer_phone,
                  q.title,
                  formatAmountNumber(q.total, tenant.currency_code),
                  QUOTATION_STATUS_META[q.status].label,
                ])
              );
              showToast(`✅ تم تصدير ${filteredQuotations.length} عرض سعر`, 'forest');
            }}
            className="btn btn-secondary btn-md"
          >
            ⬇️ تصدير إكسل
          </button>
          <button type="button" onClick={openCreateForm} className="btn btn-primary btn-md">
            ➕ عرض سعر جديد
          </button>
        </div>
      </div>

      {/* KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
        <div className="bg-white rounded-2xl p-3.5 border border-gray-200">
          <span className="font-bold text-gray-500">إجمالي العروض</span>
          <p className="text-xl font-black text-gray-900 mt-1">{summary.totalCount}</p>
        </div>
        <div className="bg-blue-50 rounded-2xl p-3.5 border border-blue-200">
          <span className="font-bold text-blue-900">عروض سارية مفتوحة</span>
          <p className="text-xl font-black text-blue-950 mt-1">{summary.openCount}</p>
          <span className="text-[11px] font-bold text-blue-800">{fmt(summary.openValue)}</span>
        </div>
        <div className="bg-emerald-50 rounded-2xl p-3.5 border border-emerald-200">
          <span className="font-bold text-emerald-900">مقبولة ومحوّلة</span>
          <p className="text-xl font-black text-emerald-800 mt-1">{summary.acceptedOrConvertedCount}</p>
        </div>
        <div className="bg-amber-50 rounded-2xl p-3.5 border border-amber-200">
          <span className="font-bold text-amber-900">تنتهي خلال 3 أيام</span>
          <p className="text-xl font-black text-amber-800 mt-1">{summary.expiringSoonCount}</p>
        </div>
      </div>

      {/* Inline Full-Page Create / Edit Quotation Form */}
      {formOpen && (
        <div className="bg-white rounded-2xl border-2 border-forest/30 p-5 space-y-4 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-100 pb-3">
            <div>
              <h2 id={formHeadingId} className="text-base sm:text-lg font-extrabold text-gray-900">
                {editingQuote ? `✏️ تعديل عرض السعر ${editingQuote.quote_number}` : '📄 إنشاء عرض سعر رسمي جديد'}
              </h2>
              <p className="text-xs text-gray-500">
                عند اختيار عميل جملة، تُطبّق أسعاره الخاصة المتفق عليها تلقائياً على جميع الأصناف
              </p>
            </div>
            <button type="button" onClick={() => setFormOpen(false)} className="btn btn-secondary btn-sm">
              ← إغلاق النموذج
            </button>
          </div>

          <form aria-labelledby={formHeadingId} onSubmit={handleSave} className="space-y-4 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div>
                <label htmlFor="qtn-cust-sel" className="font-bold text-gray-700 block mb-1">
                  اختر من دليل العملاء (اختياري):
                </label>
                <select
                  id="qtn-cust-sel"
                  name="quotation_customer_id"
                  value={customerId}
                  onChange={(e) => handleCustomerSelect(e.target.value)}
                  className="w-full h-9 px-2.5 bg-stoneBg border border-gray-200 rounded-xl font-bold"
                >
                  <option value="">— عميل جديد / كتابة يدوية —</option>
                  {customers.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.customer_type === 'wholesale' ? '🏪 ' : '👤 '}
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="qtn-cust-name" className="font-bold text-gray-700 block mb-1">
                  اسم العميل / المحل / الفندق: *
                </label>
                <input
                  id="qtn-cust-name"
                  name="quotation_customer_name"
                  type="text"
                  required
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                  placeholder="مثال: محلات قصر الضيافة للحلويات"
                  className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-bold"
                />
              </div>
              <div>
                <label htmlFor="qtn-cust-phone" className="font-bold text-gray-700 block mb-1">
                  رقم الجوال (لواتساب):
                </label>
                <input
                  id="qtn-cust-phone"
                  name="quotation_customer_phone"
                  type="tel"
                  dir="ltr"
                  value={customerPhone}
                  onChange={(e) => setCustomerPhone(e.target.value)}
                  placeholder="05XXXXXXXX"
                  className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-mono font-bold"
                />
              </div>
              <div>
                <label htmlFor="qtn-cust-vat" className="font-bold text-gray-700 block mb-1">
                  الرقم الضريبي للعميل (اختياري):
                </label>
                <input
                  id="qtn-cust-vat"
                  name="quotation_customer_vat"
                  type="text"
                  dir="ltr"
                  value={customerVat}
                  onChange={(e) => setCustomerVat(e.target.value)}
                  placeholder="3XXXXXXXXXXXXXX"
                  className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-mono font-bold"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
              <div className="lg:col-span-2">
                <label htmlFor="qtn-title" className="font-bold text-gray-700 block mb-1">
                  موضوع عرض السعر:
                </label>
                <input
                  id="qtn-title"
                  name="quotation_title"
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-bold"
                />
              </div>
              <div>
                <label htmlFor="qtn-issue" className="font-bold text-gray-700 block mb-1">
                  تاريخ الإصدار:
                </label>
                <input
                  id="qtn-issue"
                  name="quotation_issue_date"
                  type="date"
                  required
                  value={issueDate}
                  onChange={(e) => setIssueDate(e.target.value)}
                  className="w-full h-9 px-2.5 bg-stoneBg border border-gray-200 rounded-xl font-bold"
                />
              </div>
              <div>
                <label htmlFor="qtn-valid" className="font-bold text-gray-700 block mb-1">
                  صالح حتى تاريخ:
                </label>
                <input
                  id="qtn-valid"
                  name="quotation_valid_until"
                  type="date"
                  required
                  value={validUntil}
                  onChange={(e) => setValidUntil(e.target.value)}
                  className="w-full h-9 px-2.5 bg-stoneBg border border-gray-200 rounded-xl font-bold"
                />
              </div>
              <div>
                <label htmlFor="qtn-vat-mode" className="font-bold text-gray-700 block mb-1">
                  الضريبة:
                </label>
                <div className="flex gap-1.5">
                  <select
                    id="qtn-vat-mode"
                    name="quotation_vat_mode"
                    value={vatMode}
                    onChange={(e) => setVatMode(e.target.value as VatMode)}
                    className="flex-1 h-9 px-2 bg-stoneBg border border-gray-200 rounded-xl font-bold"
                  >
                    <option value="exclusive">تُضاف ({draftTotals.safeRate}%)</option>
                    <option value="inclusive">شاملة ({draftTotals.safeRate}%)</option>
                    <option value="none">بدون ضريبة</option>
                  </select>
                  {vatMode !== 'none' && (
                    <input
                      name="quotation_vat_rate"
                      type="number"
                      min="0"
                      max="30"
                      step="0.5"
                      dir="ltr"
                      aria-label="نسبة الضريبة"
                      value={vatRate}
                      onChange={(e) => setVatRate(e.target.value)}
                      className="w-14 h-9 px-1 bg-stoneBg border border-gray-200 rounded-xl font-bold text-center"
                    />
                  )}
                </div>
              </div>
            </div>

            {/* Line Items */}
            <div className="bg-stoneBg rounded-2xl p-3.5 border border-gray-200 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-extrabold text-gray-800">أصناف عرض السعر:</span>
                <button
                  type="button"
                  onClick={() =>
                    setLines((prev) => [...prev, makeQuoteLine(products[0] || null, selectedCustomerObj)])
                  }
                  className="btn btn-soft btn-sm"
                >
                  ➕ إضافة صنف
                </button>
              </div>

              <div className="hidden sm:grid sm:grid-cols-12 gap-2 px-2 text-[11px] font-extrabold text-gray-600">
                <span className="col-span-4">الصنف</span>
                <span className="col-span-2 text-center">الوحدة</span>
                <span className="col-span-2 text-center">الكمية</span>
                <span className="col-span-2 text-center">سعر الوحدة</span>
                <span className="col-span-1 text-center">الإجمالي</span>
                <span className="col-span-1 text-center">حذف</span>
              </div>

              {lines.map((l) => {
                const lineTotal = roundMoney(
                  Math.max(0, Number(l.qty) || 0) * Math.max(0, Number(l.unit_price) || 0),
                  dec
                );
                return (
                  <div key={l.key} className="bg-white rounded-xl p-2.5 border border-gray-200 space-y-2">
                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                      <div className="sm:col-span-4 space-y-1">
                        <select
                          aria-label="اختيار صنف من القائمة"
                          value={l.product_id || ''}
                          onChange={(e) => {
                            const pid = e.target.value || null;
                            const prod = products.find((p) => p.id === pid) || null;
                            if (!prod) {
                              setLines((prev) =>
                                prev.map((x) => (x.key === l.key ? { ...x, product_id: null } : x))
                              );
                              return;
                            }
                            const resolved = resolveCustomerProductPrice(
                              prod,
                              selectedCustomerObj,
                              selectedCustomerObj?.customer_type === 'wholesale' ? 'wholesale' : undefined
                            );
                            setLines((prev) =>
                              prev.map((x) =>
                                x.key === l.key
                                  ? {
                                      ...x,
                                      product_id: prod.id,
                                      name_ar: prod.name_ar,
                                      unit_price: String(resolved.unitPrice),
                                      price_source: resolved.source,
                                    }
                                  : x
                              )
                            );
                          }}
                          className="w-full h-8 px-2 bg-stoneBg border border-gray-200 rounded-lg text-[11px] font-bold"
                        >
                          <option value="">— كتابة اسم صنف مخصص —</option>
                          {products.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.emoji} {p.name_ar}
                            </option>
                          ))}
                        </select>
                        <input
                          type="text"
                          required
                          aria-label="اسم الصنف في عرض السعر"
                          value={l.name_ar}
                          onChange={(e) =>
                            setLines((prev) =>
                              prev.map((x) => (x.key === l.key ? { ...x, name_ar: e.target.value } : x))
                            )
                          }
                          placeholder="اسم الصنف..."
                          className="w-full h-8 px-2.5 bg-white border border-gray-200 rounded-lg font-bold"
                        />
                      </div>
                      <input
                        type="text"
                        aria-label="وحدة القياس"
                        value={l.unit}
                        onChange={(e) =>
                          setLines((prev) =>
                            prev.map((x) => (x.key === l.key ? { ...x, unit: e.target.value } : x))
                          )
                        }
                        className="sm:col-span-2 h-9 px-2 bg-stoneBg border border-gray-200 rounded-lg text-center font-bold"
                      />
                      <input
                        type="number"
                        min="0.001"
                        step="any"
                        dir="ltr"
                        aria-label="الكمية"
                        value={l.qty}
                        onChange={(e) =>
                          setLines((prev) =>
                            prev.map((x) => (x.key === l.key ? { ...x, qty: e.target.value } : x))
                          )
                        }
                        className="sm:col-span-2 h-9 px-2 bg-stoneBg border border-gray-200 rounded-lg text-center font-bold"
                      />
                      <div className="sm:col-span-2 space-y-0.5">
                        <input
                          type="number"
                          min="0"
                          step="any"
                          dir="ltr"
                          aria-label="سعر الوحدة"
                          value={l.unit_price}
                          onChange={(e) =>
                            setLines((prev) =>
                              prev.map((x) =>
                                x.key === l.key
                                  ? { ...x, unit_price: e.target.value, price_source: 'manual' }
                                  : x
                              )
                            )
                          }
                          className="w-full h-9 px-2 bg-stoneBg border border-gray-200 rounded-lg text-center font-extrabold text-forest"
                        />
                        {l.price_source === 'custom' && (
                          <span className="block text-center text-[10px] font-extrabold text-indigo-700">
                            ⭐ سعر خاص للعميل
                          </span>
                        )}
                        {l.price_source === 'wholesale' && (
                          <span className="block text-center text-[10px] font-bold text-forest">
                            🏪 سعر الجملة
                          </span>
                        )}
                      </div>
                      <div className="sm:col-span-1 text-center font-extrabold text-gray-900 whitespace-nowrap">
                        {fmt(lineTotal)}
                      </div>
                      <button
                        type="button"
                        onClick={() => setLines((prev) => prev.filter((x) => x.key !== l.key))}
                        className="sm:col-span-1 btn btn-danger btn-icon-sm !w-full !h-9"
                        aria-label="حذف البند"
                      >
                        ✕
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-start">
              <div>
                <label htmlFor="qtn-disc" className="font-bold text-gray-700 block mb-1">
                  خصم إضافي ({tenant.currency_symbol}):
                </label>
                <input
                  id="qtn-disc"
                  type="number"
                  min="0"
                  step="any"
                  dir="ltr"
                  value={discountAmount}
                  onChange={(e) => setDiscountAmount(e.target.value)}
                  className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-bold"
                />
              </div>
              <div className="sm:col-span-2 bg-forest-soft rounded-xl p-3 border border-forest/20 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="text-[11px] font-bold text-forest block">
                    قبل الضريبة: {fmt(draftTotals.tax.baseAmount)} • الضريبة: {fmt(draftTotals.tax.vatAmount)}
                  </span>
                  <strong className="text-base font-black text-forest">
                    الإجمالي النهائي: {fmt(draftTotals.tax.grandTotal)}
                  </strong>
                </div>
              </div>
            </div>

            <div>
              <label htmlFor="qtn-terms" className="font-bold text-gray-700 block mb-1">
                الشروط وملاحظات التوريد (تظهر أسفل العرض المطبوع):
              </label>
              <textarea
                id="qtn-terms"
                rows={2}
                value={termsNote}
                onChange={(e) => setTermsNote(e.target.value)}
                className="w-full p-2.5 bg-stoneBg border border-gray-200 rounded-xl font-semibold"
              />
            </div>

            <div className="flex items-center gap-2 pt-1">
              <button type="submit" disabled={saving} className="btn btn-primary btn-md flex-1">
                {saving ? '⏳ جاري حفظ عرض السعر...' : '✅ حفظ عرض السعر وفتح المعاينة للطباعة'}
              </button>
              <button type="button" onClick={() => setFormOpen(false)} className="btn btn-ghost btn-md">
                إلغاء
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Inline Official A4 Printable Quotation Preview */}
      {previewQuote && (
        <div className="bg-white rounded-2xl border-2 border-forest/30 p-5 space-y-4 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-100 pb-3">
            <h2 className="text-base font-extrabold text-gray-900">
              🖨️ معاينة وطباعة عرض السعر {previewQuote.quote_number}
            </h2>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => triggerElementPrint('official-quotation-print-area', 'print-a4')}
                className="btn btn-primary btn-sm"
              >
                🖨️ طباعة A4 رسمي
              </button>
              <button
                type="button"
                onClick={() => void handleSendWhatsApp(previewQuote)}
                className="btn btn-secondary btn-sm"
              >
                💬 إرسال واتساب
              </button>
              {canSell && (
                <button
                  type="button"
                  onClick={() => void handleConvertToPosInvoice(previewQuote)}
                  className="btn btn-accent btn-sm"
                >
                  🛒 تحويل لفاتورة بالكاشير
                </button>
              )}
              <button
                type="button"
                disabled={busyId === previewQuote.id}
                onClick={() => void handleConvertToPreOrder(previewQuote)}
                className="btn btn-soft btn-sm"
              >
                🎂 تحويل لحجز مناسبة
              </button>
              <button
                type="button"
                onClick={() => setPreviewQuote(null)}
                className="btn btn-ghost btn-sm"
              >
                إغلاق
              </button>
            </div>
          </div>

          <div
            id="official-quotation-print-area"
            className="bg-white border border-gray-200 rounded-xl p-6 space-y-4 text-xs"
            dir="rtl"
          >
            <div className="flex flex-wrap items-start justify-between gap-4 border-b-2 border-forest pb-4">
              <div>
                <h3 className="text-xl font-black text-forest">{tenant.name_ar}</h3>
                {tenant.address && <p className="text-gray-600 font-semibold mt-0.5">{tenant.address}</p>}
                <p className="text-gray-600 font-mono mt-0.5">
                  {[
                    tenant.phone ? `جوال: ${tenant.phone}` : '',
                    tenant.cr_number ? `س.ت: ${tenant.cr_number}` : '',
                    tenant.vat_number ? `الرقم الضريبي: ${tenant.vat_number}` : '',
                  ]
                    .filter(Boolean)
                    .join(' • ')}
                </p>
              </div>
              <div className="text-left">
                <div className="inline-block px-3 py-1 rounded-lg bg-forest-soft text-forest font-black text-sm">
                  عرض سعر رسمي / QUOTATION
                </div>
                <p className="font-mono font-extrabold text-gray-900 mt-1.5">#{previewQuote.quote_number}</p>
                <p className="text-gray-600">تاريخ الإصدار: {previewQuote.issue_date}</p>
                <p className="text-amber-800 font-bold">صالح حتى: {previewQuote.valid_until}</p>
              </div>
            </div>

            <div className="bg-stoneBg rounded-xl p-3 grid grid-cols-1 sm:grid-cols-2 gap-2">
              <div>
                <span className="text-gray-500 font-bold">مُقدَّم إلى السادة:</span>
                <p className="text-sm font-black text-gray-900">{previewQuote.customer_name}</p>
                {previewQuote.customer_phone && (
                  <p className="font-mono text-gray-600">جوال: {previewQuote.customer_phone}</p>
                )}
                {previewQuote.customer_vat_number && (
                  <p className="font-mono text-gray-600">ضريبي: {previewQuote.customer_vat_number}</p>
                )}
              </div>
              <div>
                <span className="text-gray-500 font-bold">الموضوع:</span>
                <p className="font-extrabold text-gray-900">{previewQuote.title}</p>
              </div>
            </div>

            <table className="w-full text-right border-collapse border border-gray-200">
              <thead>
                <tr className="bg-stoneBg text-gray-700 font-extrabold border-b border-gray-200">
                  <th scope="col" className="py-2 px-3">#</th>
                  <th scope="col" className="py-2 px-3">الصنف والوصف</th>
                  <th scope="col" className="py-2 px-3 text-center">الوحدة</th>
                  <th scope="col" className="py-2 px-3 text-center">الكمية</th>
                  <th scope="col" className="py-2 px-3">سعر الوحدة</th>
                  <th scope="col" className="py-2 px-3">الإجمالي</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-200">
                {previewQuote.items.map((it, idx) => (
                  <tr key={`${it.name_ar}_${idx}`}>
                    <td className="py-2 px-3 font-mono">{idx + 1}</td>
                    <td className="py-2 px-3 font-bold text-gray-900">
                      {it.name_ar}
                      {it.notes && <span className="block text-[10px] text-gray-500">{it.notes}</span>}
                    </td>
                    <td className="py-2 px-3 text-center">{it.unit}</td>
                    <td className="py-2 px-3 text-center font-bold">{it.qty}</td>
                    <td className="py-2 px-3 font-bold">{fmt(it.unit_price)}</td>
                    <td className="py-2 px-3 font-extrabold text-forest">{fmt(it.line_total)}</td>
                  </tr>
                ))}
              </tbody>
            </table>

            <div className="flex flex-wrap justify-between gap-4 pt-2">
              <div className="flex-1 min-w-[220px] space-y-1">
                {previewQuote.terms_note && (
                  <>
                    <p className="font-extrabold text-gray-800">الشروط والملاحظات:</p>
                    <p className="whitespace-pre-line text-gray-600 leading-relaxed">
                      {previewQuote.terms_note}
                    </p>
                  </>
                )}
              </div>
              <div className="w-64 bg-stoneBg rounded-xl p-3 space-y-1.5 border border-gray-200">
                <div className="flex justify-between">
                  <span className="text-gray-600 font-bold">المجموع قبل الضريبة:</span>
                  <span className="font-bold">{fmt(previewQuote.subtotal)}</span>
                </div>
                {previewQuote.discount_amount > 0 && (
                  <div className="flex justify-between text-rose-700">
                    <span className="font-bold">الخصم:</span>
                    <span className="font-bold">-{fmt(previewQuote.discount_amount)}</span>
                  </div>
                )}
                {previewQuote.vat_mode !== 'none' && (
                  <div className="flex justify-between">
                    <span className="text-gray-600 font-bold">ضريبة القيمة المضافة ({previewQuote.vat_rate}%):</span>
                    <span className="font-bold">{fmt(previewQuote.vat_amount)}</span>
                  </div>
                )}
                <div className="flex justify-between border-t border-gray-300 pt-1.5 text-sm font-black text-forest">
                  <span>الإجمالي النهائي:</span>
                  <span>{fmt(previewQuote.total)}</span>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-6 pt-6 border-t border-dashed border-gray-300 text-center text-[11px] font-bold text-gray-600">
              <div>
                <p>إعداد واعتماد المعمل</p>
                <p className="mt-6 border-t border-gray-300 pt-1">{previewQuote.actor_name}</p>
              </div>
              <div>
                <p>موافقة وتوقيع العميل</p>
                <p className="mt-6 border-t border-gray-300 pt-1">الاسم / التوقيع / الختم</p>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Search & Quotations Table */}
      <div className="bg-white rounded-2xl border border-gray-200 overflow-hidden">
        <div className="p-4 border-b border-gray-100 flex flex-wrap items-center justify-between gap-2">
          <search className="flex-1 min-w-[200px] max-w-sm">
            <label htmlFor={searchId} className="visually-hidden">
              بحث في عروض الأسعار
            </label>
            <input
              id={searchId}
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="ابحث برقم العرض أو اسم المحل أو الجوال..."
              className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl text-xs font-bold"
            />
          </search>
          <div className="flex flex-wrap gap-1.5 text-xs">
            {(
              [
                ['ALL', 'الكل'],
                ['open', 'السارية'],
                ['accepted', 'المقبولة'],
                ['converted', 'المحوّلة'],
                ['rejected', 'المرفوضة'],
              ] as const
            ).map(([val, lbl]) => (
              <button
                key={val}
                type="button"
                onClick={() => setStatusFilter(val)}
                className={`px-3 py-1.5 rounded-xl font-extrabold border ${
                  statusFilter === val
                    ? 'bg-forest text-white border-forest'
                    : 'bg-stoneBg text-gray-700 border-gray-200 hover:bg-gray-100'
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-right border-collapse text-xs">
            <caption id={tableCaptionId} className="visually-hidden">
              جدول عروض الأسعار الرسمية للمحلات والعملاء
            </caption>
            <thead>
              <tr className="bg-stoneBg text-gray-600 font-extrabold border-b border-gray-200">
                <th scope="col" className="py-3 px-4">رقم العرض</th>
                <th scope="col" className="py-3 px-3">العميل / المحل</th>
                <th scope="col" className="py-3 px-3">التاريخ والصلاحية</th>
                <th scope="col" className="py-3 px-3 text-center">الأصناف</th>
                <th scope="col" className="py-3 px-3">الإجمالي</th>
                <th scope="col" className="py-3 px-3 text-center">الحالة</th>
                <th scope="col" className="py-3 px-4 text-center">إجراءات</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {filteredQuotations.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-gray-500 font-bold">
                    لا توجد عروض أسعار مسجّلة بعد — اضغط «➕ عرض سعر جديد» لإصدار أول عرض سعر رسمي.
                  </td>
                </tr>
              ) : (
                filteredQuotations.map((q) => {
                  const isExpired =
                    (q.status === 'draft' || q.status === 'sent') && q.valid_until < todayIso;
                  const meta = isExpired
                    ? QUOTATION_STATUS_META.expired
                    : QUOTATION_STATUS_META[q.status];
                  return (
                    <tr key={q.id} className="hover:bg-stoneBg/50">
                      <th scope="row" className="py-3 px-4 font-mono font-extrabold text-forest text-right">
                        {q.quote_number}
                      </th>
                      <td className="py-3 px-3">
                        <div className="font-extrabold text-gray-900">{q.customer_name}</div>
                        <div className="text-[11px] text-gray-500">{q.title}</div>
                      </td>
                      <td className="py-3 px-3 font-mono text-[11px] whitespace-nowrap">
                        <div>إصدار: {q.issue_date}</div>
                        <div className={isExpired ? 'text-rose-700 font-bold' : 'text-gray-500'}>
                          صالح حتى: {q.valid_until}
                        </div>
                      </td>
                      <td className="py-3 px-3 text-center font-bold">{q.items.length}</td>
                      <td className="py-3 px-3 font-black text-gray-900 whitespace-nowrap">
                        {fmt(q.total)}
                      </td>
                      <td className="py-3 px-3 text-center whitespace-nowrap">
                        <span
                          className={`inline-block px-2 py-0.5 rounded-full border text-[10px] font-extrabold ${meta.badgeClass}`}
                        >
                          {meta.label}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-center whitespace-nowrap">
                        <div className="tbl-actions">
                          <button
                            type="button"
                            onClick={() => setPreviewQuote(q)}
                            className="btn btn-soft btn-sm"
                          >
                            🖨️ عرض وطباعة
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleSendWhatsApp(q)}
                            className="btn btn-secondary btn-sm"
                            title="إرسال عرض السعر عبر واتساب"
                          >
                            💬
                          </button>
                          {canSell && q.status !== 'rejected' && (
                            <button
                              type="button"
                              onClick={() => void handleConvertToPosInvoice(q)}
                              className="btn btn-primary btn-sm"
                            >
                              🛒 فاتورة
                            </button>
                          )}
                          {q.status !== 'converted' && q.status !== 'rejected' && (
                            <button
                              type="button"
                              disabled={busyId === q.id}
                              onClick={() => void handleConvertToPreOrder(q)}
                              className="btn btn-accent btn-sm"
                            >
                              🎂 حجز
                            </button>
                          )}
                          {canManage && (
                            <>
                              <button
                                type="button"
                                onClick={() => openEditForm(q)}
                                className="btn btn-secondary btn-sm"
                              >
                                تعديل
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  openConfirm({
                                    title: 'حذف عرض السعر',
                                    message: `هل تريد حذف عرض السعر ${q.quote_number}؟`,
                                    danger: true,
                                    onConfirm: async () => {
                                      await deleteQuotation(q.id, tenant.id);
                                      if (previewQuote?.id === q.id) setPreviewQuote(null);
                                      showToast(`🗑️ تم حذف عرض السعر ${q.quote_number}`, 'amber');
                                    },
                                  })
                                }
                                className="btn btn-danger btn-sm"
                              >
                                حذف
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
