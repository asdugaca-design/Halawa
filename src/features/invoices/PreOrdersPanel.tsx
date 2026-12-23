import { useId, useMemo, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { Modal } from '../../components/ui';
import type {
  Branch,
  Customer,
  OrderItem,
  PreOrder,
  PreOrderItem,
  PreOrderStatus,
  Product,
  StaffMember,
  Tenant,
} from '../../contracts/types';
import { getEscPosConfig } from '../../services/escpos';
import {
  exportCsvFile,
  formatDateTime,
  toLocalDateIso,
  triggerElementPrint,
} from '../../services/formatters';
import { formatMoney, getCurrencyInfo, roundMoney } from '../../services/mathEngine';
import { sendWhatsAppMessage } from '../../services/whatsappAutomation';
import {
  addDaysToIsoDate,
  buildPreOrderWhatsAppMessage,
  PRE_ORDER_STATUS_META,
  summarizePreOrders,
} from '../../services/workshopOps';
import { useFinanceStore } from '../../stores/financeStore';
import { usePosStore } from '../../stores/posStore';
import { useUiStore } from '../../stores/uiStore';

interface PreOrdersPanelProps {
  tenant: Tenant;
  branch: Branch;
  staff: StaffMember | null;
  products: Product[];
  customers: Customer[];
  preOrders: PreOrder[];
  canSell: boolean;
  canManage: boolean;
}

type PreOrderFilter = 'active' | 'today' | 'tomorrow' | 'upcoming' | 'ready' | 'archived';

const OCCASION_PRESETS = [
  'زواج / ملكة',
  'ضيافة عيد',
  'ضيافة مجالس',
  'حفل تخرج',
  'مناسبة شركات',
  'استقبال مولود',
];

interface DraftPreOrderLine {
  key: string;
  product_id: string | null;
  name_ar: string;
  unit: string;
  qty: string;
  unit_price: string;
  notes: string;
}

function inferDefaultUnitForProduct(product?: Product | null): string {
  const name = `${product?.name_ar || ''} ${product?.name_en || ''}`.toLowerCase();
  if (/(لاتيه|قهوة|شاي|عصير|موهيتو|إسبريسو|اسبريسو|كابتشينو|مشروب|coffee|latte|tea|juice)/i.test(name)) {
    return 'قطعة';
  }
  if (/(كيك|تورتة|cake|torte)/i.test(name)) {
    return 'كيكة';
  }
  if (/(صينية|tray)/i.test(name)) {
    return 'صينية';
  }
  return 'كجم';
}

function makeEmptyLine(product?: Product | null): DraftPreOrderLine {
  return {
    key: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    product_id: product?.id ?? null,
    name_ar: product?.name_ar ?? '',
    unit: inferDefaultUnitForProduct(product),
    qty: '1',
    unit_price: product ? String(product.price) : '0',
    notes: '',
  };
}

export function PreOrdersPanel({
  tenant,
  branch,
  staff,
  products,
  customers,
  preOrders,
  canSell,
  canManage,
}: PreOrdersPanelProps) {
  const navigate = useNavigate();
  const savePreOrder = useFinanceStore((s) => s.savePreOrder);
  const updatePreOrderStatus = useFinanceStore((s) => s.updatePreOrderStatus);
  const deletePreOrder = useFinanceStore((s) => s.deletePreOrder);
  const showToast = useUiStore((s) => s.showToast);
  const openConfirm = useUiStore((s) => s.openConfirm);

  const tableCaptionId = useId();
  const searchInputId = useId();
  const formHeadingId = useId();

  const todayIso = toLocalDateIso();
  const tomorrowIso = addDaysToIsoDate(todayIso, 1);
  const dec = getCurrencyInfo(tenant.currency_code).decimals;
  const fmt = (v: number) => formatMoney(v, tenant.currency_code, tenant.currency_symbol);

  const [filter, setFilter] = useState<PreOrderFilter>('active');
  const [searchQuery, setSearchQuery] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);

  // Create / Edit Modal state
  const [formOpen, setFormOpen] = useState(false);
  const [editingPreOrder, setEditingPreOrder] = useState<PreOrder | null>(null);
  const [customerId, setCustomerId] = useState<string>('');
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [occasionLabel, setOccasionLabel] = useState('ضيافة مجالس');
  const [deliveryDate, setDeliveryDate] = useState(tomorrowIso);
  const [deliveryTime, setDeliveryTime] = useState('17:00');
  const [fulfillmentType, setFulfillmentType] = useState<'pickup' | 'delivery'>('pickup');
  const [deliveryAddress, setDeliveryAddress] = useState('');
  const [lines, setLines] = useState<DraftPreOrderLine[]>([makeEmptyLine(null)]);
  const [quickAddProductId, setQuickAddProductId] = useState('');
  const [depositAmount, setDepositAmount] = useState('0');
  const [depositMethod, setDepositMethod] = useState<'cash' | 'card' | 'transfer'>('cash');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);

  // Print receipt / chef sheet modals
  const [receiptPreOrder, setReceiptPreOrder] = useState<PreOrder | null>(null);
  const [prepSheetDay, setPrepSheetDay] = useState<'today' | 'tomorrow' | null>(null);

  const summary = useMemo(
    () => summarizePreOrders(preOrders, todayIso, dec),
    [preOrders, todayIso, dec]
  );

  const filteredPreOrders = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return preOrders.filter((p) => {
      const isClosed = p.status === 'delivered' || p.status === 'cancelled';
      if (filter === 'active' && isClosed) return false;
      if (filter === 'archived' && !isClosed) return false;
      if (filter === 'today' && (isClosed || p.delivery_date !== todayIso)) return false;
      if (filter === 'tomorrow' && (isClosed || p.delivery_date !== tomorrowIso)) return false;
      if (filter === 'upcoming' && (isClosed || p.delivery_date <= tomorrowIso)) return false;
      if (filter === 'ready' && p.status !== 'ready') return false;

      if (!q) return true;
      const itemsText = (p.items || []).map((i) => i.name_ar).join(' ');
      const haystack = [
        p.order_number,
        p.customer_name,
        p.customer_phone,
        p.occasion_label,
        p.delivery_address,
        p.notes,
        itemsText,
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [preOrders, filter, searchQuery, todayIso, tomorrowIso]);

  const draftTotal = useMemo(() => {
    return roundMoney(
      lines.reduce((s, l) => {
        const qty = Math.max(0, Number(l.qty) || 0);
        const price = Math.max(0, Number(l.unit_price) || 0);
        return s + qty * price;
      }, 0),
      dec
    );
  }, [lines, dec]);

  const draftDeposit = roundMoney(
    Math.min(draftTotal, Math.max(0, Number(depositAmount) || 0)),
    dec
  );
  const draftRemaining = roundMoney(Math.max(0, draftTotal - draftDeposit), dec);

  const openCreateModal = () => {
    setEditingPreOrder(null);
    setCustomerId('');
    setCustomerName('');
    setCustomerPhone('');
    setOccasionLabel('ضيافة مجالس');
    setDeliveryDate(tomorrowIso);
    setDeliveryTime('17:00');
    setFulfillmentType('pickup');
    setDeliveryAddress('');
    setLines(products.length > 0 ? [makeEmptyLine(products[0])] : [makeEmptyLine(null)]);
    setQuickAddProductId(products[0]?.id || '');
    setDepositAmount('0');
    setDepositMethod('cash');
    setNotes('');
    setFormOpen(true);
  };

  const openEditModal = (po: PreOrder) => {
    setEditingPreOrder(po);
    setCustomerId(po.customer_id || '');
    setCustomerName(po.customer_name);
    setCustomerPhone(po.customer_phone);
    setOccasionLabel(po.occasion_label);
    setDeliveryDate(po.delivery_date);
    setDeliveryTime(po.delivery_time || '17:00');
    setFulfillmentType(po.fulfillment_type);
    setDeliveryAddress(po.delivery_address || '');
    setLines(
      (po.items || []).map((it, idx) => ({
        key: `${po.id}_${idx}`,
        product_id: it.product_id,
        name_ar: it.name_ar,
        unit: it.unit || 'كجم',
        qty: String(it.qty),
        unit_price: String(it.unit_price),
        notes: it.notes || '',
      }))
    );
    setQuickAddProductId(products[0]?.id || '');
    setDepositAmount(String(po.deposit_amount));
    setDepositMethod(po.deposit_method);
    setNotes(po.notes || '');
    setFormOpen(true);
  };

  const handleSubmitForm = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;

    const validItems: PreOrderItem[] = lines
      .filter((l) => l.name_ar.trim().length > 0 && (Number(l.qty) || 0) > 0)
      .map((l) => {
        const qty = roundMoney(Math.max(0.001, Number(l.qty) || 0), 3);
        const unitPrice = roundMoney(Math.max(0, Number(l.unit_price) || 0), dec);
        return {
          product_id: l.product_id,
          name_ar: l.name_ar.trim(),
          unit: l.unit.trim() || 'كجم',
          qty,
          unit_price: unitPrice,
          line_total: roundMoney(qty * unitPrice, dec),
          ...(l.notes.trim() ? { notes: l.notes.trim() } : {}),
        };
      });

    if (validItems.length === 0) {
      showToast('⚠️ أضف صنفاً واحداً على الأقل بكمية صحيحة.', 'amber');
      return;
    }

    setSaving(true);
    try {
      const saved = await savePreOrder({
        id: editingPreOrder?.id,
        tenantId: tenant.id,
        branchId: branch.id,
        customer_id: customerId || null,
        customer_name: customerName,
        customer_phone: customerPhone,
        occasion_label: occasionLabel,
        delivery_date: deliveryDate,
        delivery_time: deliveryTime,
        fulfillment_type: fulfillmentType,
        delivery_address: deliveryAddress,
        items: validItems,
        deposit_amount: Number(depositAmount) || 0,
        deposit_method: depositMethod,
        status: editingPreOrder?.status || 'booked',
        actor_name: staff?.name || 'الإدارة',
        notes,
        decimals: dec,
      });

      setFormOpen(false);
      showToast(
        editingPreOrder
          ? `✅ تم تحديث الحجز #${saved.order_number}`
          : `🎂 تم تسجيل حجز المناسبة #${saved.order_number} (المتبقي: ${fmt(saved.remaining_amount)})`,
        'forest'
      );
      if (!editingPreOrder) {
        setReceiptPreOrder(saved);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر حفظ حجز المناسبة', 'rose');
    } finally {
      setSaving(false);
    }
  };

  const handleStatusChange = async (po: PreOrder, nextStatus: PreOrderStatus) => {
    if (busyId === po.id) return;
    setBusyId(po.id);
    try {
      await updatePreOrderStatus({
        preOrderId: po.id,
        status: nextStatus,
        decimals: dec,
      });
      showToast(
        `✅ تم تحديث حالة الحجز #${po.order_number} إلى «${PRE_ORDER_STATUS_META[nextStatus].label}»`,
        'forest'
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleLoadIntoPos = (po: PreOrder) => {
    if (!canSell) {
      showToast('🔒 ليست لديك صلاحية البيع لتحميل الطلب في الكاشير.', 'amber');
      return;
    }
    const prodMap = new Map(products.map((p) => [p.id, p]));
    const cartItems: OrderItem[] = (po.items || []).map((it, idx) => {
      const matched = it.product_id ? prodMap.get(it.product_id) : undefined;
      const productId = matched?.id || it.product_id || `preorder_${po.id}_${idx}`;
      return {
        cart_key: `${productId}__preorder_${po.id}_${idx}`,
        product_id: productId,
        name_ar: it.name_ar,
        name_en: matched?.name_en || it.name_ar,
        emoji: matched?.emoji || '🎂',
        qty: it.qty,
        unit_price: it.unit_price,
        unit_cost: matched?.cost ?? 0,
        modifiers: [],
        removals: [],
        item_note: it.notes || `${it.unit} — حجز #${po.order_number}`,
      };
    });

    const posStore = usePosStore.getState();
    posStore.syncScope(tenant.id, branch.id, dec);
    usePosStore.setState({
      cart: cartItems,
      orderType: 'takeaway',
      tableNumber: '1',
      guestsCount: 1,
      selectedCustomerId: po.customer_id || null,
      customerName: po.customer_name,
      customerPhone: po.customer_phone,
      notes: `حجز مناسبة #${po.order_number} (${po.occasion_label}) — عربون مدفوع مسبقاً: ${fmt(po.deposit_amount)} • المتبقي للتحصيل: ${fmt(po.remaining_amount)}${po.notes ? ` | ${po.notes}` : ''}`,
      appliedCoupon: null,
      discountMode: 'fixed',
      discountInput: 0,
      cashReceived: po.remaining_amount,
      activeQrSourceId: null,
      activeTableTabId: null,
      activeTableTabSentQty: {},
      activeTableTabUpdatedAt: null,
    });
    posStore.saveDraftCart(tenant.id, branch.id);
    showToast(
      `🛒 تم تحميل حجز #${po.order_number} في الكاشير — العربون المدفوع: ${fmt(po.deposit_amount)} • المتبقي: ${fmt(po.remaining_amount)}`,
      'forest'
    );
    navigate('/pos');
  };

  const handleSendWhatsApp = async (po: PreOrder) => {
    const text = buildPreOrderWhatsAppMessage(po, tenant);
    const res = await sendWhatsAppMessage({
      phone: po.customer_phone,
      text,
      tenant,
      allowFallbackToWaMe: true,
    });
    if (res.ok && res.via !== 'wa_me') {
      showToast(`💬 تم إرسال تأكيد الحجز #${po.order_number} عبر واتساب`, 'forest');
    }
  };

  const handleExportCsv = () => {
    if (filteredPreOrders.length === 0) {
      showToast('⚠️ لا توجد حجوزات مطابقة للتصدير.', 'amber');
      return;
    }
    exportCsvFile(
      `حجوزات-المناسبات-${todayIso}.csv`,
      [
        'رقم الحجز',
        'العميل',
        'الجوال',
        'المناسبة',
        'تاريخ التسليم',
        'الوقت',
        'الاستلام/التوصيل',
        'العنوان',
        'الأصناف',
        'الإجمالي',
        'العربون',
        'المتبقي',
        'الحالة',
      ],
      filteredPreOrders.map((p) => [
        p.order_number,
        p.customer_name,
        p.customer_phone,
        p.occasion_label,
        p.delivery_date,
        p.delivery_time,
        p.fulfillment_type === 'delivery' ? 'توصيل' : 'استلام من الفرع',
        p.delivery_address,
        (p.items || []).map((i) => `${i.name_ar} (${i.qty} ${i.unit})`).join(' | '),
        p.total_amount,
        p.deposit_amount,
        p.remaining_amount,
        PRE_ORDER_STATUS_META[p.status].label,
      ])
    );
    showToast(`✅ تم تصدير ${filteredPreOrders.length} حجز إلى CSV`, 'forest');
  };

  const prepSheetItems =
    prepSheetDay === 'today' ? summary.todayPrepItems : summary.tomorrowPrepItems;
  const prepSheetDate = prepSheetDay === 'today' ? todayIso : tomorrowIso;

  return (
    <div className="space-y-4">
      {/* Chef's Aggregated Prep Alert Banner (Today & Tomorrow) */}
      {(summary.overdueCount > 0 ||
        summary.todayPrepItems.length > 0 ||
        summary.tomorrowPrepItems.length > 0) && (
        <div className="rounded-2xl border border-amber-200 bg-gradient-to-l from-amber-50 via-white to-emerald-50/40 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-lg">👨‍🍳</span>
              <h2 className="text-sm font-extrabold text-gray-900">
                قائمة تجهيز المعمل المجمّعة لحجوزات المناسبات
              </h2>
              {summary.overdueCount > 0 && (
                <span className="px-2.5 py-0.5 rounded-full bg-rose-100 text-rose-800 border border-rose-200 text-xs font-extrabold">
                  ⚠️ {summary.overdueCount} حجز متأخر عن موعده
                </span>
              )}
            </div>
            <div className="flex items-center gap-1.5 flex-wrap">
              {summary.todayPrepItems.length > 0 && (
                <button
                  type="button"
                  onClick={() => setPrepSheetDay('today')}
                  className="btn btn-secondary btn-sm"
                >
                  🖨️ ورقة تجهيز اليوم
                </button>
              )}
              {summary.tomorrowPrepItems.length > 0 && (
                <button
                  type="button"
                  onClick={() => setPrepSheetDay('tomorrow')}
                  className="btn btn-accent btn-sm"
                >
                  🖨️ ورقة مطلوب تحضيره غداً
                </button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            {summary.todayPrepItems.length > 0 && (
              <div className="bg-white/90 rounded-xl p-3 border border-emerald-200 space-y-2">
                <p className="text-xs font-extrabold text-emerald-900">
                  🔥 مطلوب تسليمه اليوم ({todayIso}) — {summary.dueTodayCount} حجز:
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {summary.todayPrepItems.map((it) => (
                    <span
                      key={it.key}
                      className="px-2.5 py-1 rounded-lg bg-emerald-50 border border-emerald-200 text-xs font-extrabold text-emerald-900"
                    >
                      {it.nameAr}: <strong className="text-forest">{it.totalQty} {it.unit}</strong>
                      <span className="text-[10px] font-bold text-emerald-700 ms-1">
                        ({it.ordersCount} طلب)
                      </span>
                    </span>
                  ))}
                </div>
              </div>
            )}

            {summary.tomorrowPrepItems.length > 0 && (
              <div className="bg-white/90 rounded-xl p-3 border border-amber-200 space-y-2">
                <p className="text-xs font-extrabold text-amber-900">
                  📋 مطلوب تحضيره لغدٍ بالمعمل ({tomorrowIso}) — {summary.dueTomorrowCount} حجز:
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {summary.tomorrowPrepItems.map((it) => (
                    <span
                      key={it.key}
                      className="px-2.5 py-1 rounded-lg bg-amber-50 border border-amber-200 text-xs font-extrabold text-amber-900"
                    >
                      {it.nameAr}: <strong className="text-amber-800">{it.totalQty} {it.unit}</strong>
                      <span className="text-[10px] font-bold text-amber-700 ms-1">
                        ({it.ordersCount} طلب)
                      </span>
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white rounded-2xl p-3.5 border border-gray-200">
          <p className="text-[11px] font-bold text-gray-500">حجوزات اليوم</p>
          <p className="text-xl font-extrabold text-forest mt-1">{summary.dueTodayCount}</p>
          <p className="text-[11px] text-gray-500 mt-0.5">
            جاهز للاستلام: <strong className="text-emerald-700">{summary.readyCount}</strong>
          </p>
        </div>

        <div className="bg-white rounded-2xl p-3.5 border border-gray-200">
          <p className="text-[11px] font-bold text-gray-500">مطلوب تحضيره غداً</p>
          <p className="text-xl font-extrabold text-amber-700 mt-1">{summary.dueTomorrowCount}</p>
          <p className="text-[11px] text-gray-500 mt-0.5">
            حجوزات قادمة بعدها: <strong className="text-gray-800">{summary.upcomingCount}</strong>
          </p>
        </div>

        <div className="bg-white rounded-2xl p-3.5 border border-gray-200">
          <p className="text-[11px] font-bold text-gray-500">العربون المقبوض (حجوزات نشطة)</p>
          <p className="text-xl font-extrabold text-emerald-700 mt-1">
            {fmt(summary.totalDepositsHeld)}
          </p>
          <p className="text-[11px] text-gray-500 mt-0.5">
            من إجمالي محجوز: {fmt(summary.totalBookedValue)}
          </p>
        </div>

        <div className="bg-white rounded-2xl p-3.5 border border-gray-200">
          <p className="text-[11px] font-bold text-gray-500">المتبقي للتحصيل عند التسليم</p>
          <p className="text-xl font-extrabold text-rose-600 mt-1">
            {fmt(summary.totalRemainingToCollect)}
          </p>
          <p className="text-[11px] text-gray-500 mt-0.5">
            إجمالي الحجوزات النشطة: {summary.activeCount}
          </p>
        </div>
      </div>

      {/* Search, Filters & Primary CTA */}
      <search className="bg-white rounded-2xl p-3.5 border border-gray-200 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[240px]">
          <label htmlFor={searchInputId} className="sr-only">
            البحث في حجوزات المناسبات
          </label>
          <input
            id={searchInputId}
            name="preorder_search"
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="🔍 بحث برقم الحجز، العميل، الجوال، المناسبة أو الصنف..."
            className="h-10 px-3 rounded-xl bg-stoneBg border border-gray-200 text-sm font-bold flex-1 min-w-[220px]"
          />

          <div className="segmented-group overflow-x-auto">
            {(
              [
                ['active', `النشطة (${summary.activeCount})`],
                ['today', `اليوم (${summary.dueTodayCount})`],
                ['tomorrow', `غداً (${summary.dueTomorrowCount})`],
                ['upcoming', 'قادمة'],
                ['ready', `جاهزة (${summary.readyCount})`],
                ['archived', 'المكتملة/الملغاة'],
              ] as const
            ).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                onClick={() => setFilter(k)}
                className={`segmented-item ${filter === k ? 'is-active' : ''}`}
              >
                {lbl}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-2">
          {filteredPreOrders.length > 0 && (
            <button type="button" onClick={handleExportCsv} className="btn btn-soft btn-sm">
              ⬇️ CSV
            </button>
          )}
          {(canSell || canManage) && (
            <button type="button" onClick={openCreateModal} className="btn btn-primary btn-md">
              <span>🎂</span>
              <span>حجز مناسبة جديد</span>
            </button>
          )}
        </div>
      </search>

      {/* Bookings Table */}
      <div className="bg-white rounded-2xl border border-gray-200 overflow-hidden">
        <div
          tabIndex={0}
          role="region"
          aria-labelledby={tableCaptionId}
          className="overflow-x-auto focus:outline-none focus-visible:ring-2 focus-visible:ring-forest"
        >
          <table className="w-full text-right border-collapse">
            <caption id={tableCaptionId} className="sr-only">
              جدول حجوزات المناسبات والطلبات المسبقة مع العربون والمتبقي
            </caption>
            <thead className="sticky top-0 z-10 bg-stoneBg">
              <tr className="text-gray-600 text-xs font-extrabold border-b border-gray-200">
                <th scope="col" className="py-3 px-4">الحجز والمناسبة</th>
                <th scope="col" className="py-3 px-3">العميل</th>
                <th scope="col" className="py-3 px-3">موعد التسليم</th>
                <th scope="col" className="py-3 px-3">الأصناف المطلوبة</th>
                <th scope="col" className="py-3 px-3 text-center">المالي (عربون / متبقي)</th>
                <th scope="col" className="py-3 px-3 text-center">الحالة</th>
                <th scope="col" className="py-3 px-4 text-center">الإجراءات</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 text-xs">
              {filteredPreOrders.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-12 text-center text-gray-400 font-bold">
                    لا توجد حجوزات مناسبات مطابقة للفلتر الحالي. اضغط «🎂 حجز مناسبة جديد» لتسجيل أول طلب بعربون!
                  </td>
                </tr>
              ) : (
                filteredPreOrders.map((po) => {
                  const statusMeta = PRE_ORDER_STATUS_META[po.status];
                  const isClosed = po.status === 'delivered' || po.status === 'cancelled';
                  const isOverdue = !isClosed && po.delivery_date < todayIso;
                  const isToday = !isClosed && po.delivery_date === todayIso;
                  const isTomorrow = !isClosed && po.delivery_date === tomorrowIso;

                  return (
                    <tr key={po.id} className="hover:bg-stoneBg/50 align-top">
                      <th
                        scope="row"
                        className="sticky start-0 bg-white py-3 px-4 font-extrabold text-gray-900 whitespace-nowrap"
                      >
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span dir="ltr" className="inline-block font-mono text-forest">
                            #{po.order_number}
                          </span>
                          {po.order_number.startsWith('B2B-') && (
                            <span className="px-1.5 py-0.5 rounded-full bg-indigo-50 text-indigo-800 border border-indigo-200 text-[10px] font-extrabold">
                              🏪 بوابة الجملة
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] font-bold text-amber-800 mt-0.5">
                          {po.order_number.startsWith('B2B-') ? '📦' : '🎉'} {po.occasion_label}
                        </div>
                      </th>
                      <td className="py-3 px-3 whitespace-nowrap">
                        <div className="font-extrabold text-gray-900">{po.customer_name}</div>
                        <div className="text-[11px] font-mono text-gray-500" dir="ltr">
                          {po.customer_phone || '—'}
                        </div>
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        <div className="flex items-center gap-1.5 font-extrabold text-gray-900">
                          <span>📅 {po.delivery_date}</span>
                          {po.delivery_time && (
                            <span className="font-mono text-gray-600">{po.delivery_time}</span>
                          )}
                        </div>
                        <div className="flex items-center gap-1 mt-1 flex-wrap">
                          {isOverdue && (
                            <span className="px-1.5 py-0.5 rounded bg-rose-100 text-rose-700 text-[10px] font-extrabold">
                              متأخر!
                            </span>
                          )}
                          {isToday && (
                            <span className="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[10px] font-extrabold">
                              اليوم
                            </span>
                          )}
                          {isTomorrow && (
                            <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 text-[10px] font-extrabold">
                              غداً
                            </span>
                          )}
                          <span className="text-[10px] font-bold text-gray-500">
                            {po.fulfillment_type === 'delivery' ? '🚗 توصيل' : '🛍️ استلام'}
                          </span>
                        </div>
                        {po.fulfillment_type === 'delivery' && po.delivery_address && (
                          <p className="text-[10px] text-gray-500 max-w-[180px] truncate mt-0.5" title={po.delivery_address}>
                            📍 {po.delivery_address}
                          </p>
                        )}
                      </td>
                      <td className="py-3 px-3 min-w-[200px]">
                        <div className="flex flex-wrap gap-1">
                          {(po.items || []).map((it, idx) => (
                            <span
                              key={`${po.id}_it_${idx}`}
                              className="px-2 py-0.5 rounded-md bg-stoneBg border border-gray-200 text-[11px] font-bold text-gray-800"
                            >
                              {it.name_ar} × <strong>{it.qty}</strong> {it.unit}
                            </span>
                          ))}
                        </div>
                        {po.notes && (
                          <p className="text-[10px] text-amber-800 mt-1">📝 {po.notes}</p>
                        )}
                      </td>
                      <td className="py-3 px-3 text-center whitespace-nowrap">
                        <div className="font-extrabold text-gray-900">
                          إجمالي: {fmt(po.total_amount)}
                        </div>
                        <div className="text-[11px] font-bold text-emerald-700">
                          عربون: {fmt(po.deposit_amount)}
                        </div>
                        <div
                          className={`text-[11px] font-extrabold ${
                            po.remaining_amount > 0 ? 'text-rose-600' : 'text-gray-400'
                          }`}
                        >
                          متبقي: {fmt(po.remaining_amount)}
                        </div>
                      </td>
                      <td className="py-3 px-3 text-center whitespace-nowrap">
                        <span
                          className={`inline-block px-2.5 py-1 rounded-full border text-[11px] font-extrabold ${statusMeta.badgeClass}`}
                        >
                          {statusMeta.emoji} {statusMeta.label}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-center whitespace-nowrap">
                        <div className="flex flex-wrap items-center justify-center gap-1">
                          {po.status === 'booked' && (
                            <button
                              type="button"
                              disabled={busyId === po.id}
                              onClick={() => void handleStatusChange(po, 'preparing')}
                              className="btn btn-soft btn-xs"
                              title="بدء التحضير بالمعمل"
                            >
                              👨‍🍳 تحضير
                            </button>
                          )}
                          {po.status === 'preparing' && (
                            <button
                              type="button"
                              disabled={busyId === po.id}
                              onClick={() => void handleStatusChange(po, 'ready')}
                              className="btn btn-accent btn-xs"
                              title="تجهيز للتسليم"
                            >
                              ✅ جاهز
                            </button>
                          )}
                          {!isClosed && (
                            <>
                              {canSell && (
                                <button
                                  type="button"
                                  onClick={() => handleLoadIntoPos(po)}
                                  className="btn btn-primary btn-xs"
                                  title="تحميل الأصناف للكاشير لإصدار الفاتورة النهائية"
                                >
                                  🛒 للكاشير
                                </button>
                              )}
                              <button
                                type="button"
                                disabled={busyId === po.id}
                                onClick={() => void handleStatusChange(po, 'delivered')}
                                className="btn btn-secondary btn-xs"
                                title="تحديد كمُسلَّم ومحصّل بالكامل"
                              >
                                🎉 سُلّم
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            onClick={() => void handleSendWhatsApp(po)}
                            className="btn btn-soft btn-icon-sm"
                            aria-label={`إرسال تأكيد واتساب للحجز ${po.order_number}`}
                            title="إرسال تأكيد الحجز عبر واتساب"
                          >
                            💬
                          </button>
                          <button
                            type="button"
                            onClick={() => setReceiptPreOrder(po)}
                            className="btn btn-ghost btn-icon-sm"
                            aria-label={`طباعة إيصال عربون الحجز ${po.order_number}`}
                            title="إيصال حجز العربون"
                          >
                            🖨️
                          </button>
                          {(canSell || canManage) && (
                            <button
                              type="button"
                              onClick={() => openEditModal(po)}
                              className="btn btn-ghost btn-icon-sm"
                              aria-label={`تعديل الحجز ${po.order_number}`}
                              title="تعديل الحجز"
                            >
                              ✏️
                            </button>
                          )}
                          {canManage && (
                            <button
                              type="button"
                              onClick={() =>
                                openConfirm({
                                  title: 'حذف حجز المناسبة',
                                  message: `هل تريد حذف الحجز #${po.order_number} للعميل "${po.customer_name}" نهائياً؟`,
                                  confirmLabel: 'حذف الحجز',
                                  danger: true,
                                  onConfirm: async () => {
                                    await deletePreOrder(po.id, tenant.id);
                                    showToast(`تم حذف الحجز #${po.order_number}`, 'forest');
                                  },
                                })
                              }
                              className="btn btn-ghost btn-icon-sm text-rose-600"
                              aria-label={`حذف الحجز ${po.order_number}`}
                              title="حذف الحجز"
                            >
                              🗑️
                            </button>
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

      {/* Create / Edit Pre-Order Inline Full-Page Form */}
      {formOpen && (
      <div className="bg-white rounded-2xl border-2 border-forest/30 p-5 space-y-4 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-100 pb-3">
          <div>
            <h2 className="text-base sm:text-lg font-extrabold text-gray-900">
              {editingPreOrder
                ? `✏️ تعديل حجز مناسبة #${editingPreOrder.order_number}`
                : '🎂 تسجيل حجز مناسبة / طلب مسبق بعربون'}
            </h2>
            <p className="text-xs text-gray-500">
              ينظم مواعيد التسليم ويجمع الكميات تلقائياً في قائمة مطلوب تحضيره للمعمل
            </p>
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={() => setFormOpen(false)}
            className="btn btn-secondary btn-sm"
          >
            ← إغلاق النموذج
          </button>
        </div>
        <form onSubmit={handleSubmitForm} aria-labelledby={formHeadingId} className="space-y-4 text-sm">
          <h2 id={formHeadingId} className="sr-only">
            نموذج تسجيل أو تعديل حجز مناسبة
          </h2>

          {/* Optional Existing Customer Quick Select */}
          {customers.length > 0 && (
            <div>
              <label htmlFor="po-customer-picker" className="block text-xs font-extrabold text-gray-700 mb-1">
                اختيار سريع من دليل العملاء (اختياري)
              </label>
              <select
                id="po-customer-picker"
                name="customer_id"
                value={customerId}
                onChange={(e) => {
                  const id = e.target.value;
                  setCustomerId(id);
                  const found = customers.find((c) => c.id === id);
                  if (found) {
                    setCustomerName(found.name);
                    setCustomerPhone(found.phone);
                  }
                }}
                className="w-full min-h-[44px] px-3 bg-stoneBg border border-gray-300 rounded-xl text-base font-bold"
              >
                <option value="">— عميل جديد / إدخال يدوي —</option>
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.phone})
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Customer Info */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="po-cust-name" className="block text-xs font-extrabold text-gray-700 mb-1">
                اسم العميل *
              </label>
              <input
                id="po-cust-name"
                name="customer_name"
                type="text"
                required
                autoComplete="name"
                value={customerName}
                onChange={(e) => setCustomerName(e.target.value)}
                placeholder="مثال: أبو محمد العتيبي"
                className="w-full min-h-[44px] px-3 bg-stoneBg border border-gray-300 rounded-xl text-base font-bold"
              />
            </div>

            <div>
              <label htmlFor="po-cust-phone" className="block text-xs font-extrabold text-gray-700 mb-1">
                رقم الجوال (لواتساب التأكيد) *
              </label>
              <input
                id="po-cust-phone"
                name="customer_phone"
                type="tel"
                inputMode="tel"
                autoComplete="tel"
                required
                dir="ltr"
                value={customerPhone}
                onChange={(e) => setCustomerPhone(e.target.value)}
                placeholder="05XXXXXXXX"
                className="w-full min-h-[44px] px-3 bg-stoneBg border border-gray-300 rounded-xl text-base font-bold"
              />
            </div>
          </div>

          {/* Occasion & Delivery Schedule */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label htmlFor="po-occasion" className="block text-xs font-extrabold text-gray-700 mb-1">
                نوع المناسبة
              </label>
              <input
                id="po-occasion"
                name="occasion_label"
                type="text"
                value={occasionLabel}
                onChange={(e) => setOccasionLabel(e.target.value)}
                placeholder="زواج / عيد / تخرج"
                className="w-full min-h-[44px] px-3 bg-stoneBg border border-gray-300 rounded-xl text-base font-bold"
              />
            </div>

            <div>
              <label htmlFor="po-date" className="block text-xs font-extrabold text-gray-700 mb-1">
                تاريخ التسليم *
              </label>
              <input
                id="po-date"
                name="delivery_date"
                type="date"
                required
                value={deliveryDate}
                onChange={(e) => setDeliveryDate(e.target.value)}
                className="w-full min-h-[44px] px-3 bg-stoneBg border border-gray-300 rounded-xl text-base font-bold"
              />
            </div>

            <div>
              <label htmlFor="po-time" className="block text-xs font-extrabold text-gray-700 mb-1">
                وقت التسليم *
              </label>
              <input
                id="po-time"
                name="delivery_time"
                type="time"
                required
                value={deliveryTime}
                onChange={(e) => setDeliveryTime(e.target.value)}
                className="w-full min-h-[44px] px-3 bg-stoneBg border border-gray-300 rounded-xl text-base font-bold"
              />
            </div>
          </div>

          {/* Quick Occasion Presets */}
          <div className="flex flex-wrap gap-1.5">
            {OCCASION_PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => setOccasionLabel(preset)}
                className={`px-2.5 py-1 rounded-lg text-xs font-bold border transition ${
                  occasionLabel === preset
                    ? 'bg-forest text-white border-forest'
                    : 'bg-stoneBg text-gray-700 border-gray-200 hover:border-forest/40'
                }`}
              >
                {preset}
              </button>
            ))}
          </div>

          {/* Fulfillment Type (Native Radios in Fieldset) */}
          <fieldset className="rounded-xl border border-gray-200 p-3 space-y-2.5">
            <legend className="text-xs font-extrabold text-gray-700 px-1">طريقة التسليم</legend>
            <div className="flex flex-wrap gap-4">
              <div className="flex items-center gap-2">
                <input
                  id="po-fulfill-pickup"
                  type="radio"
                  name="fulfillment_type"
                  value="pickup"
                  checked={fulfillmentType === 'pickup'}
                  onChange={() => setFulfillmentType('pickup')}
                  className="w-4 h-4 accent-forest"
                />
                <label htmlFor="po-fulfill-pickup" className="text-xs font-extrabold text-gray-800 cursor-pointer">
                  🛍️ استلام من الفرع
                </label>
              </div>
              <div className="flex items-center gap-2">
                <input
                  id="po-fulfill-delivery"
                  type="radio"
                  name="fulfillment_type"
                  value="delivery"
                  checked={fulfillmentType === 'delivery'}
                  onChange={() => setFulfillmentType('delivery')}
                  className="w-4 h-4 accent-forest"
                />
                <label htmlFor="po-fulfill-delivery" className="text-xs font-extrabold text-gray-800 cursor-pointer">
                  🚗 توصيل إلى عنوان المناسبة
                </label>
              </div>
            </div>

            {fulfillmentType === 'delivery' && (
              <div>
                <label htmlFor="po-address" className="block text-xs font-extrabold text-gray-700 mb-1">
                  عنوان التوصيل التفصيلي *
                </label>
                <textarea
                  id="po-address"
                  name="delivery_address"
                  required
                  autoComplete="street-address"
                  rows={2}
                  value={deliveryAddress}
                  onChange={(e) => setDeliveryAddress(e.target.value)}
                  placeholder="الحي، الشارع، اسم القاعة أو المنزل، ورقم للتواصل عند الوصول"
                  className="w-full p-2.5 bg-stoneBg border border-gray-300 rounded-xl text-base font-bold"
                />
              </div>
            )}
          </fieldset>

          {/* Items Builder */}
          <div className="rounded-xl border border-gray-200 p-3 space-y-2.5 bg-stoneBg/40">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-extrabold text-gray-900">
                🍰 الأصناف والكميات المطلوبة ({lines.length})
              </span>
              <div className="flex items-center gap-1.5 flex-wrap flex-1 justify-end">
                {products.length > 0 && (
                  <>
                    <select name="pre_orders_panel_select_1"
                      aria-label="اختيار صنف لإضافته"
                      value={quickAddProductId}
                      onChange={(e) => setQuickAddProductId(e.target.value)}
                      className="h-9 px-2.5 bg-white border border-gray-300 rounded-lg text-xs font-bold min-w-[200px] max-w-[280px] flex-1"
                    >
                      {products.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.emoji} {p.name_ar} ({fmt(p.price)})
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => {
                        const prod = products.find((p) => p.id === quickAddProductId) || products[0];
                        setLines((prev) => [...prev, makeEmptyLine(prod)]);
                      }}
                      className="btn btn-soft btn-sm"
                    >
                      + من المنيو
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => setLines((prev) => [...prev, makeEmptyLine(null)])}
                  className="btn btn-secondary btn-sm"
                >
                  + صنف مخصص
                </button>
              </div>
            </div>

            <div className="space-y-2 max-h-[240px] overflow-y-auto">
              {lines.map((line, idx) => (
                <div
                  key={line.key}
                  className="bg-white rounded-xl p-2.5 border border-gray-200 grid grid-cols-12 gap-2 items-end"
                >
                  <div className="col-span-12 sm:col-span-5">
                    <label
                      htmlFor={`po-item-name-${idx}`}
                      className="block text-[10px] font-bold text-gray-500 mb-0.5"
                    >
                      اسم الصنف *
                    </label>
                    <input
                      id={`po-item-name-${idx}`}
                      name={`items[${idx}].name_ar`}
                      type="text"
                      required
                      value={line.name_ar}
                      onChange={(e) =>
                        setLines((prev) =>
                          prev.map((l) => (l.key === line.key ? { ...l, name_ar: e.target.value } : l))
                        )
                      }
                      placeholder="مثال: صينية بقلاوة فستق ملكي"
                      className="w-full h-10 px-2.5 bg-stoneBg border border-gray-300 rounded-lg text-sm font-bold"
                    />
                  </div>

                  <div className="col-span-4 sm:col-span-2">
                    <label
                      htmlFor={`po-item-unit-${idx}`}
                      className="block text-[10px] font-bold text-gray-500 mb-0.5"
                    >
                      الوحدة
                    </label>
                    <select
                      id={`po-item-unit-${idx}`}
                      name={`items[${idx}].unit`}
                      value={line.unit}
                      onChange={(e) =>
                        setLines((prev) =>
                          prev.map((l) => (l.key === line.key ? { ...l, unit: e.target.value } : l))
                        )
                      }
                      className="w-full h-10 px-2 bg-stoneBg border border-gray-300 rounded-lg text-xs font-bold"
                    >
                      <option value="كجم">كجم</option>
                      <option value="صينية">صينية</option>
                      <option value="علبة">علبة</option>
                      <option value="قطعة">قطعة</option>
                      <option value="كيكة">كيكة</option>
                    </select>
                  </div>

                  <div className="col-span-4 sm:col-span-2">
                    <label
                      htmlFor={`po-item-qty-${idx}`}
                      className="block text-[10px] font-bold text-gray-500 mb-0.5"
                    >
                      الكمية
                    </label>
                    <input
                      id={`po-item-qty-${idx}`}
                      name={`items[${idx}].qty`}
                      type="number"
                      inputMode="decimal"
                      min="0.001"
                      step="0.001"
                      dir="ltr"
                      required
                      value={line.qty}
                      onChange={(e) =>
                        setLines((prev) =>
                          prev.map((l) => (l.key === line.key ? { ...l, qty: e.target.value } : l))
                        )
                      }
                      className="w-full h-10 px-2 bg-stoneBg border border-gray-300 rounded-lg text-sm font-extrabold"
                    />
                  </div>

                  <div className="col-span-3 sm:col-span-2">
                    <label
                      htmlFor={`po-item-price-${idx}`}
                      className="block text-[10px] font-bold text-gray-500 mb-0.5"
                    >
                      السعر
                    </label>
                    <input
                      id={`po-item-price-${idx}`}
                      name={`items[${idx}].unit_price`}
                      type="number"
                      inputMode="decimal"
                      min="0"
                      step="0.01"
                      dir="ltr"
                      required
                      value={line.unit_price}
                      onChange={(e) =>
                        setLines((prev) =>
                          prev.map((l) =>
                            l.key === line.key ? { ...l, unit_price: e.target.value } : l
                          )
                        )
                      }
                      className="w-full h-10 px-2 bg-stoneBg border border-gray-300 rounded-lg text-sm font-extrabold"
                    />
                  </div>

                  <div className="col-span-1 flex justify-end">
                    {lines.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setLines((prev) => prev.filter((l) => l.key !== line.key))}
                        className="btn btn-ghost btn-icon-sm text-rose-600"
                        aria-label={`حذف السطر ${idx + 1}`}
                      >
                        ✕
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Deposit & Payment Summary */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="po-deposit" className="block text-xs font-extrabold text-gray-700 mb-1">
                العربون المدفوع الآن ({tenant.currency_symbol})
              </label>
              <input
                id="po-deposit"
                name="deposit_amount"
                type="number"
                inputMode="decimal"
                min="0"
                max={draftTotal || undefined}
                step="0.01"
                dir="ltr"
                value={depositAmount}
                onChange={(e) => setDepositAmount(e.target.value)}
                className="w-full min-h-[44px] px-3 bg-stoneBg border border-gray-300 rounded-xl text-base font-extrabold text-emerald-700"
              />
              {draftTotal > 0 && (
                <div className="flex gap-1.5 mt-1.5">
                  {[
                    ['25%', 0.25],
                    ['50%', 0.5],
                    ['كامل 100%', 1],
                  ].map(([lbl, ratio]) => (
                    <button
                      key={lbl as string}
                      type="button"
                      onClick={() =>
                        setDepositAmount(String(roundMoney(draftTotal * (ratio as number), dec)))
                      }
                      className="px-2 py-0.5 rounded-md bg-stoneBg border border-gray-200 text-[11px] font-bold hover:border-forest/40"
                    >
                      {lbl as string}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <fieldset className="rounded-xl border border-gray-200 p-2.5">
              <legend className="text-xs font-extrabold text-gray-700 px-1">
                طريقة دفع العربون
              </legend>
              <div className="flex flex-wrap gap-3 pt-1">
                {(
                  [
                    ['cash', '💵 نقدي'],
                    ['card', '💳 شبكة'],
                    ['transfer', '🏦 تحويل'],
                  ] as const
                ).map(([val, lbl]) => (
                  <div key={val} className="flex items-center gap-1.5">
                    <input
                      id={`po-dep-method-${val}`}
                      type="radio"
                      name="deposit_method"
                      value={val}
                      checked={depositMethod === val}
                      onChange={() => setDepositMethod(val)}
                      className="w-4 h-4 accent-forest"
                    />
                    <label
                      htmlFor={`po-dep-method-${val}`}
                      className="text-xs font-extrabold text-gray-800 cursor-pointer"
                    >
                      {lbl}
                    </label>
                  </div>
                ))}
              </div>
            </fieldset>
          </div>

          {/* Financial Totals Preview */}
          <div className="rounded-xl bg-emerald-50/70 border border-emerald-200 p-3 grid grid-cols-3 gap-2 text-center">
            <div>
              <p className="text-[10px] font-bold text-gray-600">الإجمالي الكلي</p>
              <p className="text-sm font-extrabold text-gray-900 mt-0.5">{fmt(draftTotal)}</p>
            </div>
            <div>
              <p className="text-[10px] font-bold text-emerald-800">العربون المدفوع</p>
              <p className="text-sm font-extrabold text-emerald-700 mt-0.5">{fmt(draftDeposit)}</p>
            </div>
            <div>
              <p className="text-[10px] font-bold text-rose-800">المتبقي عند التسليم</p>
              <p className="text-sm font-extrabold text-rose-700 mt-0.5">{fmt(draftRemaining)}</p>
            </div>
          </div>

          <div>
            <label htmlFor="po-notes" className="block text-xs font-extrabold text-gray-700 mb-1">
              ملاحظات التجهيز والكتابة على الكيك / التغليف (اختياري)
            </label>
            <input
              id="po-notes"
              name="notes"
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="مثال: تغليف ذهبي فاخر + بطاقة تهنئة"
              className="w-full min-h-[44px] px-3 bg-stoneBg border border-gray-300 rounded-xl text-base font-bold"
            />
          </div>

          <div className="flex items-center gap-2 pt-1">
            <button type="submit" disabled={saving} className="btn btn-primary btn-md flex-1">
              {saving
                ? 'جاري الحفظ...'
                : editingPreOrder
                  ? '✓ حفظ تعديلات الحجز'
                  : '✓ تأكيد الحجز وإصدار إيصال العربون'}
            </button>
            <button
              type="button"
              onClick={() => setFormOpen(false)}
              disabled={saving}
              className="btn btn-ghost btn-md"
            >
              إلغاء
            </button>
          </div>
        </form>
      </div>
      )}

      {/* Printable Deposit Receipt Modal */}
      <Modal
        open={Boolean(receiptPreOrder)}
        onClose={() => setReceiptPreOrder(null)}
        title={`🧾 إيصال حجز عربون #${receiptPreOrder?.order_number || ''}`}
        maxWidthClass="max-w-sm"
      >
        {receiptPreOrder && (
          <div className="space-y-3">
            <div
              id="printable-preorder-receipt"
              className="bg-white rounded-xl border border-gray-200 p-4 text-xs space-y-2.5 text-right"
            >
              <div className="text-center border-b border-dashed border-gray-300 pb-2.5">
                <div className="text-2xl">{tenant.logo_emoji || '🧁'}</div>
                <div className="text-base font-extrabold text-gray-900">{tenant.name_ar}</div>
                <div className="text-[11px] font-bold text-gray-600">
                  إيصال حجز مناسبة / استلام عربون
                </div>
                <div className="font-mono font-extrabold text-forest text-sm mt-1">
                  #{receiptPreOrder.order_number}
                </div>
              </div>

              <div className="space-y-1 text-[11px]">
                <div className="flex justify-between">
                  <span className="text-gray-500">العميل:</span>
                  <strong className="text-gray-900">{receiptPreOrder.customer_name}</strong>
                </div>
                {receiptPreOrder.customer_phone && (
                  <div className="flex justify-between">
                    <span className="text-gray-500">الجوال:</span>
                    <strong dir="ltr">{receiptPreOrder.customer_phone}</strong>
                  </div>
                )}
                <div className="flex justify-between">
                  <span className="text-gray-500">المناسبة:</span>
                  <strong>{receiptPreOrder.occasion_label}</strong>
                </div>
                <div className="flex justify-between">
                  <span className="text-gray-500">موعد التسليم:</span>
                  <strong>
                    {receiptPreOrder.delivery_date} • {receiptPreOrder.delivery_time}
                  </strong>
                </div>
                <div className="flex justify-between">
                  <span className="text-gray-500">طريقة الاستلام:</span>
                  <strong>
                    {receiptPreOrder.fulfillment_type === 'delivery' ? 'توصيل للعنوان' : 'استلام من الفرع'}
                  </strong>
                </div>
                {receiptPreOrder.delivery_address && (
                  <p className="text-[10px] text-gray-600 bg-stoneBg p-1.5 rounded">
                    📍 {receiptPreOrder.delivery_address}
                  </p>
                )}
              </div>

              <div className="border-y border-dashed border-gray-300 py-2 space-y-1.5">
                {(receiptPreOrder.items || []).map((it, idx) => (
                  <div key={idx} className="flex justify-between gap-2">
                    <span className="font-bold text-gray-800">
                      {it.name_ar} ({it.qty} {it.unit})
                    </span>
                    <strong className="shrink-0">{fmt(it.line_total)}</strong>
                  </div>
                ))}
              </div>

              <div className="space-y-1">
                <div className="flex justify-between font-bold">
                  <span>الإجمالي الكلي:</span>
                  <span>{fmt(receiptPreOrder.total_amount)}</span>
                </div>
                <div className="flex justify-between font-extrabold text-emerald-700">
                  <span>العربون المدفوع:</span>
                  <span>{fmt(receiptPreOrder.deposit_amount)}</span>
                </div>
                <div className="flex justify-between font-extrabold text-sm text-rose-700 pt-1 border-t border-gray-200">
                  <span>المتبقي عند التسليم:</span>
                  <span>{fmt(receiptPreOrder.remaining_amount)}</span>
                </div>
              </div>

              {receiptPreOrder.notes && (
                <p className="text-[10px] text-gray-600 bg-amber-50 p-2 rounded">
                  📝 {receiptPreOrder.notes}
                </p>
              )}

              <div className="text-center text-[10px] text-gray-400 pt-2 border-t border-dashed border-gray-200">
                تاريخ الإصدار: {formatDateTime(receiptPreOrder.created_at)} • {branch.name}
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  const paperMode =
                    getEscPosConfig().paperWidth === 58 ? 'print-thermal-58' : 'print-thermal-80';
                  triggerElementPrint('printable-preorder-receipt', paperMode);
                }}
                className="btn btn-primary btn-md flex-1"
              >
                🖨️ طباعة الإيصال
              </button>
              <button
                type="button"
                onClick={() => void handleSendWhatsApp(receiptPreOrder)}
                className="btn btn-soft btn-md"
              >
                💬 واتساب
              </button>
            </div>
          </div>
        )}
      </Modal>

      {/* Printable Chef Aggregated Prep Sheet Modal */}
      <Modal
        open={Boolean(prepSheetDay)}
        onClose={() => setPrepSheetDay(null)}
        title={`👨‍🍳 ورقة تحضير المعمل (${prepSheetDate})`}
        subtitle="الكميات المجمّعة المطلوب إنتاجها وتغليفها لكل حجوزات المناسبات"
        maxWidthClass="max-w-md"
      >
        {prepSheetDay && (
          <div className="space-y-3">
            <div
              id="printable-prep-sheet"
              className="bg-white rounded-xl border border-gray-200 p-4 text-xs space-y-3"
            >
              <div className="text-center border-b border-dashed border-gray-300 pb-2">
                <div className="text-base font-extrabold text-gray-900">{tenant.name_ar}</div>
                <div className="font-extrabold text-forest text-sm mt-0.5">
                  📋 مطلوب تحضيره بالمعمل — {prepSheetDate}
                </div>
                <div className="text-[11px] text-gray-500">{branch.name}</div>
              </div>

              <div className="divide-y divide-gray-200">
                {prepSheetItems.map((it) => (
                  <div key={it.key} className="py-2 flex items-center justify-between gap-2">
                    <div>
                      <div className="font-extrabold text-gray-900 text-sm">{it.nameAr}</div>
                      <div className="text-[11px] text-gray-500">
                        موزع على {it.ordersCount} حجز مناسبة
                      </div>
                    </div>
                    <div className="px-3 py-1 rounded-lg bg-stoneBg border border-gray-300 font-extrabold text-sm text-forest">
                      {it.totalQty} {it.unit}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  const paperMode =
                    getEscPosConfig().paperWidth === 58 ? 'print-thermal-58' : 'print-thermal-80';
                  triggerElementPrint('printable-prep-sheet', paperMode);
                }}
                className="btn btn-primary btn-md flex-1"
              >
                🖨️ طباعة للشيف
              </button>
              <button
                type="button"
                onClick={() => setPrepSheetDay(null)}
                className="btn btn-ghost btn-md"
              >
                إغلاق
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
