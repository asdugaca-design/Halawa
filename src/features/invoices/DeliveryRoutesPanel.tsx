import { useId, useMemo, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import type {
  Branch,
  Customer,
  DeliveryRoute,
  DeliveryRouteStatus,
  DeliveryRouteStop,
  DeliveryStopItem,
  DeliveryStopStatus,
  OrderItem,
  Product,
  StaffMember,
  Tenant,
} from '../../contracts/types';
import {
  aggregateRouteCarLoad,
  buildDeliveryNoteWhatsAppText,
  DELIVERY_ROUTE_STATUS_META,
  DELIVERY_STOP_STATUS_META,
  normalizeDeliveryStop,
  resolveCustomerProductPrice,
  summarizeDeliveryRoutes,
} from '../../services/b2bDistribution';
import { addDaysIso } from '../../services/creditLedger';
import { generateUuidV4 } from '../../services/crypto';
import { exportCsvFile, toLocalDateIso, triggerElementPrint } from '../../services/formatters';
import {
  formatAmountNumber,
  formatMoney,
  getCurrencyInfo,
  roundMoney,
} from '../../services/mathEngine';
import { sendWhatsAppMessage } from '../../services/whatsappAutomation';
import { useFinanceStore } from '../../stores/financeStore';
import { usePosStore } from '../../stores/posStore';
import { useUiStore } from '../../stores/uiStore';

interface DeliveryRoutesPanelProps {
  tenant: Tenant;
  branch: Branch;
  staff: StaffMember | null;
  products: Product[];
  customers: Customer[];
  deliveryRoutes: DeliveryRoute[];
  canSell: boolean;
  canManage: boolean;
}

function makeDefaultStopItem(
  product?: Product | null,
  customer?: Customer | null
): DeliveryStopItem {
  const resolved = product
    ? resolveCustomerProductPrice(
        product,
        customer,
        customer?.customer_type === 'wholesale' ? 'wholesale' : 'wholesale'
      )
    : { unitPrice: 0, source: 'wholesale' as const };
  return {
    product_id: product?.id ?? null,
    name_ar: product?.name_ar ?? '',
    unit: 'علبة',
    loaded_qty: 10,
    delivered_qty: 10,
    returned_qty: 0,
    unit_price: resolved.unitPrice,
    unit_cost: product?.cost ?? 0,
  };
}

function makeStopFromCustomer(
  customer: Customer | null,
  defaultProduct?: Product | null
): DeliveryRouteStop {
  const item = makeDefaultStopItem(defaultProduct, customer);
  return normalizeDeliveryStop({
    id: generateUuidV4(),
    customer_id: customer?.id ?? null,
    customer_name: customer?.name ?? '',
    customer_phone: customer?.phone ?? '',
    address: '',
    status: 'pending',
    items: defaultProduct ? [item] : [],
    net_delivered_total: 0,
    returned_value: 0,
    collected_amount: 0,
    collection_method: customer?.credit_enabled ? 'credit' : 'cash',
    receiver_name: '',
    delivered_at: null,
    linked_order_id: null,
    waste_logged: false,
    notes: '',
  });
}

export function DeliveryRoutesPanel({
  tenant,
  branch,
  staff,
  products,
  customers,
  deliveryRoutes,
  canSell,
  canManage,
}: DeliveryRoutesPanelProps) {
  const navigate = useNavigate();
  const saveDeliveryRoute = useFinanceStore((s) => s.saveDeliveryRoute);
  const updateDeliveryRouteStatus = useFinanceStore((s) => s.updateDeliveryRouteStatus);
  const updateDeliveryRouteStop = useFinanceStore((s) => s.updateDeliveryRouteStop);
  const settleDeliveryRouteDriver = useFinanceStore((s) => s.settleDeliveryRouteDriver);
  const logDeliveryStopReturnsAsWaste = useFinanceStore((s) => s.logDeliveryStopReturnsAsWaste);
  const deleteDeliveryRoute = useFinanceStore((s) => s.deleteDeliveryRoute);
  const showToast = useUiStore((s) => s.showToast);
  const openConfirm = useUiStore((s) => s.openConfirm);

  const formHeadingId = useId();
  const searchId = useId();

  const todayIso = toLocalDateIso();
  const dec = getCurrencyInfo(tenant.currency_code).decimals;
  const fmt = (v: number) => formatMoney(v, tenant.currency_code, tenant.currency_symbol);

  const [statusFilter, setStatusFilter] = useState<'ALL' | DeliveryRouteStatus>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [formOpen, setFormOpen] = useState(false);
  const [editingRoute, setEditingRoute] = useState<DeliveryRoute | null>(null);
  const [activeRouteId, setActiveRouteId] = useState<string | null>(null);
  const [printingStop, setPrintingStop] = useState<{ route: DeliveryRoute; stop: DeliveryRouteStop } | null>(null);
  const [saving, setSaving] = useState(false);
  const [busyStopId, setBusyStopId] = useState<string | null>(null);

  // Route Form states
  const [routeDate, setRouteDate] = useState(todayIso);
  const [driverName, setDriverName] = useState('');
  const [driverPhone, setDriverPhone] = useState('');
  const [vehiclePlate, setVehiclePlate] = useState('');
  const [routeNotes, setRouteNotes] = useState('');
  const [draftStops, setDraftStops] = useState<DeliveryRouteStop[]>([]);

  const wholesaleCustomers = useMemo(
    () => customers.filter((c) => c.customer_type === 'wholesale' || c.credit_enabled),
    [customers]
  );

  const summary = useMemo(
    () => summarizeDeliveryRoutes(deliveryRoutes, todayIso, dec),
    [deliveryRoutes, todayIso, dec]
  );

  const activeRoute = useMemo(
    () => deliveryRoutes.find((r) => r.id === activeRouteId) || null,
    [deliveryRoutes, activeRouteId]
  );

  const filteredRoutes = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return deliveryRoutes.filter((r) => {
      if (statusFilter !== 'ALL' && r.status !== statusFilter) return false;
      if (!q) return true;
      const shopsTxt = r.stops.map((s) => s.customer_name).join(' ');
      return `${r.route_number} ${r.driver_name} ${r.vehicle_plate} ${shopsTxt}`
        .toLowerCase()
        .includes(q);
    });
  }, [deliveryRoutes, statusFilter, searchQuery]);

  const draftCarLoad = useMemo(() => aggregateRouteCarLoad(draftStops), [draftStops]);
  const activeRouteCarLoad = useMemo(
    () => (activeRoute ? aggregateRouteCarLoad(activeRoute.stops) : []),
    [activeRoute]
  );

  const openCreateForm = () => {
    setEditingRoute(null);
    setActiveRouteId(null);
    setPrintingStop(null);
    setRouteDate(todayIso);
    setDriverName('');
    setDriverPhone('');
    setVehiclePlate('');
    setRouteNotes('');
    const initialStops =
      wholesaleCustomers.length > 0
        ? wholesaleCustomers.slice(0, 2).map((c) => makeStopFromCustomer(c, products[0] || null))
        : [makeStopFromCustomer(null, products[0] || null)];
    setDraftStops(initialStops);
    setFormOpen(true);
  };

  const openEditForm = (r: DeliveryRoute) => {
    setEditingRoute(r);
    setActiveRouteId(null);
    setPrintingStop(null);
    setRouteDate(r.route_date);
    setDriverName(r.driver_name);
    setDriverPhone(r.driver_phone || '');
    setVehiclePlate(r.vehicle_plate || '');
    setRouteNotes(r.notes || '');
    setDraftStops(structuredClone(r.stops));
    setFormOpen(true);
  };

  const handleAddAllWholesaleShops = () => {
    if (wholesaleCustomers.length === 0) {
      showToast('⚠️ لا توجد محلات جملة مسجّلة في دليل العملاء بعد.', 'amber');
      return;
    }
    const existingIds = new Set(draftStops.map((s) => s.customer_id).filter(Boolean));
    const missing = wholesaleCustomers.filter((c) => !existingIds.has(c.id));
    if (missing.length === 0) {
      showToast('✓ جميع محلات الجملة مضافة بالفعل على هذا الخط.', 'forest');
      return;
    }
    setDraftStops((prev) => [
      ...prev,
      ...missing.map((c) => makeStopFromCustomer(c, products[0] || null)),
    ]);
    showToast(`🏪 تمت إضافة ${missing.length} محل جملة بأسعارهم الخاصة`, 'forest');
  };

  const handleSaveRoute = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    if (!driverName.trim()) {
      showToast('⚠️ أدخل اسم المندوب أو السائق.', 'amber');
      return;
    }
    const validStops = draftStops.filter((s) => s.customer_name.trim().length > 0 && s.items.length > 0);
    if (validStops.length === 0) {
      showToast('⚠️ أضف محلاً واحداً على الأقل مع أصنافه المحمّلة.', 'amber');
      return;
    }
    setSaving(true);
    try {
      const saved = await saveDeliveryRoute({
        id: editingRoute?.id,
        tenantId: tenant.id,
        branchId: branch.id,
        route_date: routeDate,
        driver_name: driverName,
        driver_phone: driverPhone,
        vehicle_plate: vehiclePlate,
        stops: validStops,
        notes: routeNotes,
        actor_name: staff?.name || 'الإدارة',
        decimals: dec,
      });
      setFormOpen(false);
      setActiveRouteId(saved.id);
      showToast(`🚚 تم حفظ خط التوزيع ${saved.route_number} (${saved.stops.length} محلات)`, 'forest');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر حفظ خط التوزيع', 'rose');
    } finally {
      setSaving(false);
    }
  };

  const handleIssuePosInvoiceFromStop = (route: DeliveryRoute, stop: DeliveryRouteStop) => {
    if (!canSell) {
      showToast('🔒 ليست لديك صلاحية البيع لإصدار فاتورة بالكاشير.', 'amber');
      return;
    }
    const deliveredItems = stop.items.filter((it) => (Number(it.delivered_qty) || 0) > 0);
    if (deliveredItems.length === 0) {
      showToast('⚠️ لا توجد كميات مُسلَّمة لهذا المحل لإصدار فاتورة بها.', 'amber');
      return;
    }
    const prodMap = new Map(products.map((p) => [p.id, p]));
    const matchedCust = stop.customer_id
      ? customers.find((c) => c.id === stop.customer_id) || null
      : null;

    const cartItems: OrderItem[] = deliveredItems.map((it, idx) => {
      const prod = it.product_id ? prodMap.get(it.product_id) : undefined;
      const productId = prod?.id || it.product_id || `route_${route.id}_${stop.id}_${idx}`;
      return {
        cart_key: `${productId}__route_${stop.id}_${idx}`,
        product_id: productId,
        name_ar: it.name_ar,
        name_en: prod?.name_en || it.name_ar,
        emoji: prod?.emoji || '🧁',
        qty: it.delivered_qty,
        unit_price: it.unit_price,
        unit_cost: it.unit_cost || prod?.cost || 0,
        modifiers: [],
        removals: [],
        item_note: `سند تسليم #${route.route_number} (${route.driver_name})`,
      };
    });

    const payMethod =
      stop.collection_method === 'credit'
        ? 'credit'
        : stop.collection_method === 'cash'
          ? 'cash'
          : 'card';

    const posStore = usePosStore.getState();
    posStore.syncScope(tenant.id, branch.id, dec);
    usePosStore.setState({
      cart: cartItems,
      orderType: 'takeaway',
      tableNumber: '1',
      guestsCount: 1,
      selectedCustomerId: matchedCust?.id || stop.customer_id || null,
      selectedCustomerCustomPrices: matchedCust?.custom_prices || {},
      pricingTier: 'wholesale',
      customerName: stop.customer_name,
      customerPhone: stop.customer_phone,
      paymentMethod: payMethod,
      creditDownPayment: payMethod === 'credit' ? stop.collected_amount : 0,
      creditDueDate: addDaysIso(route.route_date, matchedCust?.payment_terms_days ?? 14),
      notes: `توريد خط توزيع #${route.route_number} — المندوب: ${route.driver_name}${stop.receiver_name ? ` — المستلم: ${stop.receiver_name}` : ''}`,
      appliedCoupon: null,
      discountMode: 'fixed',
      discountInput: 0,
      cashReceived: payMethod === 'cash' ? stop.collected_amount : 0,
      activeQrSourceId: null,
      activeTableTabId: null,
      activeTableTabSentQty: {},
      activeTableTabUpdatedAt: null,
    });
    posStore.saveDraftCart(tenant.id, branch.id);
    showToast(`🧾 تم تحميل تسليم «${stop.customer_name}» في الكاشير لاعتماد الفاتورة`, 'forest');
    navigate('/pos');
  };

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="bg-white rounded-2xl p-4 border border-gray-200 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg sm:text-xl font-extrabold text-gray-900">
            🚚 خطوط التوزيع ومناديب التوصيل وسندات التسليم
          </h1>
          <p className="text-xs text-gray-500">
            جهّز حمولة سيارة المندوب، اطبع سندات تسليم بتوقيع المحلات، سجّل المرتجعات التالفة، وصفِّ عُهدة المندوب نهاية اليوم
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              if (filteredRoutes.length === 0) return;
              exportCsvFile(
                `خطوط-التوزيع-${todayIso}.csv`,
                ['رقم الخط', 'التاريخ', 'المندوب', 'السيارة', 'عدد المحلات', 'المحمّل', 'المُسلَّم', 'المرتجع التالف', 'كاش مع المندوب', 'آجل', 'تصفية العُهدة'],
                filteredRoutes.map((r) => [
                  r.route_number,
                  r.route_date,
                  r.driver_name,
                  r.vehicle_plate,
                  r.stops.length,
                  formatAmountNumber(r.total_loaded_value, tenant.currency_code),
                  formatAmountNumber(r.total_delivered_value, tenant.currency_code),
                  formatAmountNumber(r.total_returned_value, tenant.currency_code),
                  formatAmountNumber(r.total_cash_collected, tenant.currency_code),
                  formatAmountNumber(r.total_credit_delivered, tenant.currency_code),
                  r.driver_settled ? 'مُصفّاة' : 'غير مُصفّاة',
                ])
              );
              showToast(`✅ تم تصدير ${filteredRoutes.length} خط توزيع`, 'forest');
            }}
            className="btn btn-secondary btn-md"
          >
            ⬇️ تصدير إكسل
          </button>
          <button type="button" onClick={openCreateForm} className="btn btn-primary btn-md">
            ➕ خط توزيع جديد
          </button>
        </div>
      </div>

      {/* KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
        <div className="bg-white rounded-2xl p-3.5 border border-gray-200">
          <span className="font-bold text-gray-500">خطوط اليوم</span>
          <p className="text-xl font-black text-gray-900 mt-1">{summary.todayRoutesCount}</p>
        </div>
        <div className="bg-amber-50 rounded-2xl p-3.5 border border-amber-200">
          <span className="font-bold text-amber-900">خطوط نشطة الآن</span>
          <p className="text-xl font-black text-amber-900 mt-1">{summary.activeRoutesCount}</p>
        </div>
        <div className="bg-indigo-50 rounded-2xl p-3.5 border border-indigo-200">
          <span className="font-bold text-indigo-900">كاش بعُهدة المناديب (غير مُصفّى)</span>
          <p className="text-xl font-black text-indigo-900 mt-1">{fmt(summary.unsettledDriversCash)}</p>
        </div>
        <div className="bg-rose-50 rounded-2xl p-3.5 border border-rose-200">
          <span className="font-bold text-rose-900">إجمالي المرتجعات التالفة</span>
          <p className="text-xl font-black text-rose-700 mt-1">{fmt(summary.totalReturnsValue)}</p>
        </div>
      </div>

      {/* Inline Full-Page Printable Shop Delivery Note */}
      {printingStop && (
        <div className="bg-white rounded-2xl border-2 border-forest/30 p-5 space-y-4 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-100 pb-3">
            <h2 className="text-base font-extrabold text-gray-900">
              🖨️ سند تسليم بضاعة — {printingStop.stop.customer_name}
            </h2>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => triggerElementPrint('delivery-note-print-area', 'print-a4')}
                className="btn btn-primary btn-sm"
              >
                🖨️ طباعة سند التسليم (A4)
              </button>
              <button
                type="button"
                onClick={() => triggerElementPrint('delivery-note-print-area', 'print-thermal-80')}
                className="btn btn-secondary btn-sm"
              >
                🧾 طباعة حرارية (80 مم)
              </button>
              <button
                type="button"
                onClick={() => setPrintingStop(null)}
                className="btn btn-ghost btn-sm"
              >
                إغلاق
              </button>
            </div>
          </div>

          <div
            id="delivery-note-print-area"
            className="bg-white border border-gray-200 rounded-xl p-5 space-y-4 text-xs"
            dir="rtl"
          >
            <div className="flex flex-wrap justify-between gap-3 border-b-2 border-forest pb-3">
              <div>
                <h3 className="text-lg font-black text-forest">{tenant.name_ar}</h3>
                <p className="text-gray-600 font-semibold">سند تسليم بضاعة / إذن استلام جملة</p>
                {tenant.phone && <p className="font-mono text-gray-500">جوال المعمل: {tenant.phone}</p>}
              </div>
              <div className="text-left font-mono">
                <p className="font-black text-gray-900">خط: {printingStop.route.route_number}</p>
                <p className="text-gray-600">التاريخ: {printingStop.route.route_date}</p>
                <p className="font-sans font-bold text-gray-700">
                  المندوب: {printingStop.route.driver_name}
                  {printingStop.route.vehicle_plate ? ` (${printingStop.route.vehicle_plate})` : ''}
                </p>
              </div>
            </div>

            <div className="bg-stoneBg rounded-xl p-3 grid grid-cols-1 sm:grid-cols-2 gap-2">
              <div>
                <span className="text-gray-500 font-bold">المحل المستلم:</span>
                <p className="text-sm font-black text-gray-900">{printingStop.stop.customer_name}</p>
                {printingStop.stop.customer_phone && (
                  <p className="font-mono text-gray-600">جوال: {printingStop.stop.customer_phone}</p>
                )}
              </div>
              <div>
                <span className="text-gray-500 font-bold">طريقة الحساب:</span>
                <p className="font-extrabold text-gray-900">
                  {printingStop.stop.collection_method === 'credit'
                    ? 'آجل (على حساب المحل)'
                    : printingStop.stop.collection_method === 'cash'
                      ? 'نقدي مع المندوب'
                      : printingStop.stop.collection_method === 'transfer'
                        ? 'تحويل بنكي'
                        : 'مدى / شبكة'}
                </p>
              </div>
            </div>

            <table className="w-full text-right border-collapse border border-gray-200">
              <thead>
                <tr className="bg-stoneBg font-extrabold text-gray-700 border-b border-gray-200">
                  <th scope="col" className="py-2 px-3">الصنف</th>
                  <th scope="col" className="py-2 px-2 text-center">الوحدة</th>
                  <th scope="col" className="py-2 px-2 text-center">المحمّل</th>
                  <th scope="col" className="py-2 px-2 text-center">المُسلَّم</th>
                  <th scope="col" className="py-2 px-2 text-center">مرتجع تالف</th>
                  <th scope="col" className="py-2 px-2">السعر</th>
                  <th scope="col" className="py-2 px-3">الصافي</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-200">
                {printingStop.stop.items.map((it, idx) => (
                  <tr key={`${it.name_ar}_${idx}`}>
                    <td className="py-2 px-3 font-bold text-gray-900">{it.name_ar}</td>
                    <td className="py-2 px-2 text-center">{it.unit}</td>
                    <td className="py-2 px-2 text-center">{it.loaded_qty}</td>
                    <td className="py-2 px-2 text-center font-black text-forest">{it.delivered_qty}</td>
                    <td className="py-2 px-2 text-center font-bold text-rose-700">
                      {it.returned_qty > 0 ? it.returned_qty : '—'}
                    </td>
                    <td className="py-2 px-2">{fmt(it.unit_price)}</td>
                    <td className="py-2 px-3 font-extrabold">
                      {fmt(roundMoney(it.delivered_qty * it.unit_price, dec))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>

            <div className="flex flex-wrap justify-between items-center bg-forest-soft rounded-xl p-3 border border-forest/20 font-extrabold text-forest">
              <span>صافي قيمة البضاعة المُسلَّمة: {fmt(printingStop.stop.net_delivered_total)}</span>
              <span>المُحصَّل مع المندوب: {fmt(printingStop.stop.collected_amount)}</span>
              <span>
                المتبقي آجل: {fmt(Math.max(0, printingStop.stop.net_delivered_total - printingStop.stop.collected_amount))}
              </span>
            </div>

            <div className="grid grid-cols-2 gap-6 pt-6 border-t border-dashed border-gray-300 text-center text-[11px] font-bold text-gray-600">
              <div>
                <p>توقيع المندوب المُسلِّم</p>
                <p className="mt-6 border-t border-gray-300 pt-1">{printingStop.route.driver_name}</p>
              </div>
              <div>
                <p>توقيع وختم المستلم بالمحل</p>
                <p className="mt-6 border-t border-gray-300 pt-1">
                  {printingStop.stop.receiver_name || 'الاسم / التوقيع / الختم'}
                </p>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Inline Full-Page Create / Edit Route Form */}
      {formOpen && (
        <div className="bg-white rounded-2xl border-2 border-forest/30 p-5 space-y-4 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-100 pb-3">
            <div>
              <h2 id={formHeadingId} className="text-base sm:text-lg font-extrabold text-gray-900">
                {editingRoute ? `✏️ تعديل خط التوزيع ${editingRoute.route_number}` : '🚚 تجهيز خط توزيع جديد للمندوب'}
              </h2>
              <p className="text-xs text-gray-500">
                أضف محلات الجملة وكمية التحميل لكل محل — الأسعار الخاصة لكل محل تُعبّأ تلقائياً
              </p>
            </div>
            <button type="button" onClick={() => setFormOpen(false)} className="btn btn-secondary btn-sm">
              ← إغلاق النموذج
            </button>
          </div>

          <form aria-labelledby={formHeadingId} onSubmit={handleSaveRoute} className="space-y-4 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div>
                <label htmlFor="rte-driver" className="font-bold text-gray-700 block mb-1">
                  اسم المندوب / السائق: *
                </label>
                <input
                  id="rte-driver"
                  type="text"
                  required
                  value={driverName}
                  onChange={(e) => setDriverName(e.target.value)}
                  placeholder="مثال: أبو محمد — خط شرق الرياض"
                  className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-bold"
                />
              </div>
              <div>
                <label htmlFor="rte-phone" className="font-bold text-gray-700 block mb-1">
                  جوال المندوب:
                </label>
                <input
                  id="rte-phone"
                  type="tel"
                  dir="ltr"
                  value={driverPhone}
                  onChange={(e) => setDriverPhone(e.target.value)}
                  placeholder="05XXXXXXXX"
                  className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-mono font-bold"
                />
              </div>
              <div>
                <label htmlFor="rte-plate" className="font-bold text-gray-700 block mb-1">
                  رقم السيارة / اللوحة:
                </label>
                <input
                  id="rte-plate"
                  type="text"
                  value={vehiclePlate}
                  onChange={(e) => setVehiclePlate(e.target.value)}
                  placeholder="مثال: ثلاجة 1 — أ ب ج 1234"
                  className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-bold"
                />
              </div>
              <div>
                <label htmlFor="rte-date" className="font-bold text-gray-700 block mb-1">
                  تاريخ التوزيع:
                </label>
                <input
                  id="rte-date"
                  type="date"
                  required
                  value={routeDate}
                  onChange={(e) => setRouteDate(e.target.value)}
                  className="w-full h-9 px-2.5 bg-stoneBg border border-gray-200 rounded-xl font-bold"
                />
              </div>
            </div>

            {/* Stops Editor */}
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-extrabold text-sm text-gray-900">
                  🏪 المحلات على الخط ({draftStops.length} محل):
                </span>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={handleAddAllWholesaleShops}
                    className="btn btn-accent btn-sm"
                  >
                    ⚡ جلب كل محلات الجملة
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setDraftStops((prev) => [...prev, makeStopFromCustomer(null, products[0] || null)])
                    }
                    className="btn btn-soft btn-sm"
                  >
                    ➕ إضافة محل للخط
                  </button>
                </div>
              </div>

              {draftStops.map((stop, sIdx) => (
                <div
                  key={stop.id}
                  className="bg-stoneBg rounded-2xl p-3.5 border border-gray-200 space-y-2.5"
                >
                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                    <div className="sm:col-span-4">
                      <select
                        aria-label={`اختيار محل ${sIdx + 1}`}
                        value={stop.customer_id || ''}
                        onChange={(e) => {
                          const picked = customers.find((c) => c.id === e.target.value) || null;
                          setDraftStops((prev) =>
                            prev.map((st) => {
                              if (st.id !== stop.id) return st;
                              if (!picked) return { ...st, customer_id: null };
                              const prodMap = new Map(products.map((p) => [p.id, p]));
                              return normalizeDeliveryStop({
                                ...st,
                                customer_id: picked.id,
                                customer_name: picked.name,
                                customer_phone: picked.phone || '',
                                collection_method: picked.credit_enabled ? 'credit' : 'cash',
                                items: st.items.map((it) => {
                                  const prod = it.product_id ? prodMap.get(it.product_id) : undefined;
                                  if (!prod) return it;
                                  const res = resolveCustomerProductPrice(prod, picked, 'wholesale');
                                  return { ...it, unit_price: res.unitPrice };
                                }),
                              }, dec);
                            })
                          );
                        }}
                        className="w-full h-9 px-2 bg-white border border-gray-200 rounded-xl font-bold"
                      >
                        <option value="">— كتابة اسم محل يدوياً —</option>
                        {customers.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.customer_type === 'wholesale' ? '🏪 ' : '👤 '}
                            {c.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <input
                      type="text"
                      required
                      aria-label="اسم المحل"
                      value={stop.customer_name}
                      onChange={(e) =>
                        setDraftStops((prev) =>
                          prev.map((st) =>
                            st.id === stop.id ? { ...st, customer_name: e.target.value } : st
                          )
                        )
                      }
                      placeholder="اسم المحل..."
                      className="sm:col-span-3 h-9 px-2.5 bg-white border border-gray-200 rounded-xl font-bold"
                    />
                    <select
                      aria-label="طريقة حساب المحل"
                      value={stop.collection_method}
                      onChange={(e) =>
                        setDraftStops((prev) =>
                          prev.map((st) =>
                            st.id === stop.id
                              ? {
                                  ...st,
                                  collection_method: e.target.value as DeliveryRouteStop['collection_method'],
                                }
                              : st
                          )
                        )
                      }
                      className="sm:col-span-3 h-9 px-2 bg-white border border-gray-200 rounded-xl font-bold"
                    >
                      <option value="credit">📋 آجل (على الحساب)</option>
                      <option value="cash">💵 كاش مع المندوب</option>
                      <option value="transfer">🏦 تحويل بنكي</option>
                      <option value="card">💳 مدى / شبكة</option>
                    </select>
                    <button
                      type="button"
                      onClick={() => setDraftStops((prev) => prev.filter((st) => st.id !== stop.id))}
                      className="sm:col-span-2 btn btn-danger btn-sm"
                    >
                      حذف المحل
                    </button>
                  </div>

                  {/* Stop Items */}
                  <div className="space-y-1.5">
                    {stop.items.map((it, iIdx) => (
                      <div
                        key={`${stop.id}_item_${iIdx}`}
                        className="bg-white rounded-xl p-2 border border-gray-200 grid grid-cols-1 sm:grid-cols-12 gap-2 items-center"
                      >
                        <select
                          aria-label="اختيار صنف للتوصيل"
                          value={it.product_id || ''}
                          onChange={(e) => {
                            const prod = products.find((p) => p.id === e.target.value) || null;
                            const stopCust = stop.customer_id
                              ? customers.find((c) => c.id === stop.customer_id) || null
                              : null;
                            const res = prod
                              ? resolveCustomerProductPrice(prod, stopCust, 'wholesale')
                              : null;
                            setDraftStops((prev) =>
                              prev.map((st) => {
                                if (st.id !== stop.id) return st;
                                const nextItems = st.items.map((row, idx) =>
                                  idx === iIdx
                                    ? {
                                        ...row,
                                        product_id: prod?.id ?? null,
                                        name_ar: prod?.name_ar ?? row.name_ar,
                                        unit_price: res ? res.unitPrice : row.unit_price,
                                        unit_cost: prod?.cost ?? row.unit_cost,
                                      }
                                    : row
                                );
                                return normalizeDeliveryStop({ ...st, items: nextItems }, dec);
                              })
                            );
                          }}
                          className="sm:col-span-4 h-8 px-2 bg-stoneBg border border-gray-200 rounded-lg font-bold"
                        >
                          <option value="">— اختر صنفاً —</option>
                          {products.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.emoji} {p.name_ar}
                            </option>
                          ))}
                        </select>
                        <input
                          type="number"
                          min="0"
                          step="any"
                          dir="ltr"
                          aria-label="الكمية المحمّلة"
                          value={it.loaded_qty}
                          onChange={(e) => {
                            const qty = Math.max(0, Number(e.target.value) || 0);
                            setDraftStops((prev) =>
                              prev.map((st) => {
                                if (st.id !== stop.id) return st;
                                const nextItems = st.items.map((row, idx) =>
                                  idx === iIdx
                                    ? { ...row, loaded_qty: qty, delivered_qty: qty }
                                    : row
                                );
                                return normalizeDeliveryStop({ ...st, items: nextItems }, dec);
                              })
                            );
                          }}
                          placeholder="الكمية"
                          className="sm:col-span-2 h-8 px-2 bg-stoneBg border border-gray-200 rounded-lg text-center font-bold"
                        />
                        <input
                          type="text"
                          aria-label="الوحدة"
                          value={it.unit}
                          onChange={(e) => {
                            const val = e.target.value;
                            setDraftStops((prev) =>
                              prev.map((st) =>
                                st.id === stop.id
                                  ? {
                                      ...st,
                                      items: st.items.map((row, idx) =>
                                        idx === iIdx ? { ...row, unit: val } : row
                                      ),
                                    }
                                  : st
                              )
                            );
                          }}
                          className="sm:col-span-2 h-8 px-2 bg-stoneBg border border-gray-200 rounded-lg text-center font-bold"
                        />
                        <input
                          type="number"
                          min="0"
                          step="any"
                          dir="ltr"
                          aria-label="سعر الوحدة"
                          value={it.unit_price}
                          onChange={(e) => {
                            const price = Math.max(0, Number(e.target.value) || 0);
                            setDraftStops((prev) =>
                              prev.map((st) => {
                                if (st.id !== stop.id) return st;
                                const nextItems = st.items.map((row, idx) =>
                                  idx === iIdx ? { ...row, unit_price: price } : row
                                );
                                return normalizeDeliveryStop({ ...st, items: nextItems }, dec);
                              })
                            );
                          }}
                          className="sm:col-span-2 h-8 px-2 bg-stoneBg border border-gray-200 rounded-lg text-center font-extrabold text-forest"
                        />
                        <div className="sm:col-span-1 text-center font-bold text-gray-700 whitespace-nowrap">
                          {fmt(roundMoney(it.loaded_qty * it.unit_price, dec))}
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            setDraftStops((prev) =>
                              prev.map((st) =>
                                st.id === stop.id
                                  ? normalizeDeliveryStop(
                                      { ...st, items: st.items.filter((_, idx) => idx !== iIdx) },
                                      dec
                                    )
                                  : st
                              )
                            )
                          }
                          className="sm:col-span-1 btn btn-danger btn-icon-sm !w-full !h-8"
                          aria-label="حذف صنف من المحل"
                        >
                          ✕
                        </button>
                      </div>
                    ))}
                    <button
                      type="button"
                      onClick={() => {
                        const stopCust = stop.customer_id
                          ? customers.find((c) => c.id === stop.customer_id) || null
                          : null;
                        setDraftStops((prev) =>
                          prev.map((st) =>
                            st.id === stop.id
                              ? normalizeDeliveryStop(
                                  {
                                    ...st,
                                    items: [...st.items, makeDefaultStopItem(products[0] || null, stopCust)],
                                  },
                                  dec
                                )
                              : st
                          )
                        );
                      }}
                      className="btn btn-soft btn-sm"
                    >
                      + إضافة صنف لهذا المحل
                    </button>
                  </div>
                </div>
              ))}
            </div>

            {/* Live Car Loading Sheet Preview */}
            {draftCarLoad.length > 0 && (
              <div className="bg-forest-soft rounded-2xl p-3.5 border border-forest/20 space-y-2">
                <p className="font-extrabold text-forest">
                  📦 ملخص تحميل السيارة الإجمالي ({draftCarLoad.length} أصناف عبر {draftStops.length} محلات):
                </p>
                <div className="flex flex-wrap gap-2">
                  {draftCarLoad.map((c) => (
                    <span
                      key={c.key}
                      className="px-2.5 py-1 rounded-xl bg-white border border-forest/20 font-extrabold text-gray-900"
                    >
                      {c.name_ar}: <strong className="text-forest">{c.totalLoadedQty} {c.unit}</strong>{' '}
                      <span className="text-[10px] text-gray-500">({c.stopsCount} محل)</span>
                    </span>
                  ))}
                </div>
              </div>
            )}

            <input
              type="text"
              aria-label="ملاحظات خط التوزيع"
              value={routeNotes}
              onChange={(e) => setRouteNotes(e.target.value)}
              placeholder="ملاحظات للمندوب (مثل: وقت الخروج 6 صباحاً، حفظ الكنافة بالبراد)..."
              className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-bold"
            />

            <div className="flex items-center gap-2 pt-1">
              <button type="submit" disabled={saving} className="btn btn-primary btn-md flex-1">
                {saving ? '⏳ جاري حفظ خط التوزيع...' : '✅ اعتماد خط التوزيع وفتح شاشة التشغيل وسندات التسليم'}
              </button>
              <button type="button" onClick={() => setFormOpen(false)} className="btn btn-ghost btn-md">
                إلغاء
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Active Route Live Operations & Driver Settlement Workspace */}
      {activeRoute && !formOpen && (
        <div className="bg-white rounded-2xl border-2 border-forest/30 p-5 space-y-4 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-100 pb-3">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base sm:text-lg font-black text-gray-900">
                  🚚 خط التوزيع {activeRoute.route_number} — المندوب: {activeRoute.driver_name}
                </h2>
                <span
                  className={`px-2 py-0.5 rounded-full border text-[10px] font-extrabold ${
                    DELIVERY_ROUTE_STATUS_META[activeRoute.status].badgeClass
                  }`}
                >
                  {DELIVERY_ROUTE_STATUS_META[activeRoute.status].label}
                </span>
                {activeRoute.driver_settled && (
                  <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-900 text-[10px] font-extrabold">
                    ✅ العُهدة مُصفّاة
                  </span>
                )}
              </div>
              <p className="text-xs text-gray-500 mt-0.5">
                التاريخ: {activeRoute.route_date}
                {activeRoute.vehicle_plate ? ` • السيارة: ${activeRoute.vehicle_plate}` : ''}
                {activeRoute.driver_phone ? ` • جوال: ${activeRoute.driver_phone}` : ''}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {activeRoute.status === 'planned' && (
                <button
                  type="button"
                  onClick={() =>
                    void updateDeliveryRouteStatus({
                      routeId: activeRoute.id,
                      status: 'out_for_delivery',
                    }).then(() => showToast('🚚 تم تحديث الخط: خرج المندوب للتوزيع', 'forest'))
                  }
                  className="btn btn-accent btn-sm"
                >
                  🚚 بدء خروج المندوب
                </button>
              )}
              <button
                type="button"
                onClick={() => triggerElementPrint('car-load-sheet-print', 'print-a4')}
                className="btn btn-secondary btn-sm"
              >
                🖨️ طباعة كشف تحميل السيارة
              </button>
              <button
                type="button"
                onClick={() =>
                  void settleDeliveryRouteDriver({
                    routeId: activeRoute.id,
                    settled: !activeRoute.driver_settled,
                  }).then(() =>
                    showToast(
                      !activeRoute.driver_settled
                        ? `✅ تم تأكيد تصفية عُهدة المندوب ${activeRoute.driver_name}`
                        : '↩️ تم إعادة فتح عُهدة المندوب',
                      'forest'
                    )
                  )
                }
                className={`btn btn-sm ${activeRoute.driver_settled ? 'btn-soft' : 'btn-primary'}`}
              >
                {activeRoute.driver_settled ? '↩️ إلغاء التصفية' : '✅ تصفية عُهدة المندوب'}
              </button>
              <button
                type="button"
                onClick={() => setActiveRouteId(null)}
                className="btn btn-ghost btn-sm"
              >
                ← القائمة
              </button>
            </div>
          </div>

          {/* Driver Custody & Financial Summary + Printable Car Load Sheet */}
          <div id="car-load-sheet-print" className="space-y-3">
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 text-xs">
              <div className="bg-stoneBg rounded-xl p-2.5 border border-gray-200">
                <span className="text-[10px] font-bold text-gray-500 block">قيمة المحمّل</span>
                <strong className="text-sm font-black text-gray-900">{fmt(activeRoute.total_loaded_value)}</strong>
              </div>
              <div className="bg-emerald-50 rounded-xl p-2.5 border border-emerald-200">
                <span className="text-[10px] font-bold text-emerald-900 block">صافي المُسلَّم</span>
                <strong className="text-sm font-black text-emerald-800">{fmt(activeRoute.total_delivered_value)}</strong>
              </div>
              <div className="bg-rose-50 rounded-xl p-2.5 border border-rose-200">
                <span className="text-[10px] font-bold text-rose-900 block">مرتجع تالف/بايت</span>
                <strong className="text-sm font-black text-rose-700">{fmt(activeRoute.total_returned_value)}</strong>
              </div>
              <div className="bg-indigo-50 rounded-xl p-2.5 border border-indigo-200">
                <span className="text-[10px] font-bold text-indigo-900 block">💵 كاش بعُهدة المندوب</span>
                <strong className="text-sm font-black text-indigo-900">{fmt(activeRoute.total_cash_collected)}</strong>
              </div>
              <div className="bg-blue-50 rounded-xl p-2.5 border border-blue-200">
                <span className="text-[10px] font-bold text-blue-900 block">🏦 تحويلات/شبكة</span>
                <strong className="text-sm font-black text-blue-900">{fmt(activeRoute.total_transfer_collected)}</strong>
              </div>
              <div className="bg-amber-50 rounded-xl p-2.5 border border-amber-200">
                <span className="text-[10px] font-bold text-amber-900 block">📋 آجل على المحلات</span>
                <strong className="text-sm font-black text-amber-900">{fmt(activeRoute.total_credit_delivered)}</strong>
              </div>
            </div>

            {activeRouteCarLoad.length > 0 && (
              <div className="bg-stoneBg rounded-xl p-3 border border-gray-200 text-xs">
                <p className="font-extrabold text-gray-800 mb-1.5">📦 كشف تحميل السيارة المجمّع:</p>
                <div className="flex flex-wrap gap-2">
                  {activeRouteCarLoad.map((c) => (
                    <span key={c.key} className="px-2.5 py-1 rounded-lg bg-white border border-gray-200 font-bold">
                      {c.name_ar}: محمّل <strong className="text-forest">{c.totalLoadedQty} {c.unit}</strong>
                      {' • '}مُسلَّم <strong>{c.totalDeliveredQty}</strong>
                      {c.totalReturnedQty > 0 && (
                        <span className="text-rose-700"> • تالف {c.totalReturnedQty}</span>
                      )}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Individual Shop Stops with Live Delivery, Returns, Delivery Note & Waste Actions */}
          <div className="space-y-3">
            {activeRoute.stops.map((stop, idx) => {
              const hasReturns = stop.items.some((it) => (Number(it.returned_qty) || 0) > 0);
              return (
                <div
                  key={stop.id}
                  className="bg-stoneBg rounded-2xl p-4 border border-gray-200 space-y-3 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="w-6 h-6 rounded-full bg-forest text-white font-black inline-flex items-center justify-center text-[11px]">
                        {idx + 1}
                      </span>
                      <span className="font-black text-sm text-gray-900">🏪 {stop.customer_name}</span>
                      <span
                        className={`px-2 py-0.5 rounded-full border text-[10px] font-extrabold ${
                          DELIVERY_STOP_STATUS_META[stop.status].badgeClass
                        }`}
                      >
                        {DELIVERY_STOP_STATUS_META[stop.status].label}
                      </span>
                      {stop.waste_logged && (
                        <span className="px-2 py-0.5 rounded-full bg-rose-100 text-rose-800 text-[10px] font-extrabold">
                          ✓ رُحّل المرتجع للهالك
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <select
                        aria-label={`حالة تسليم ${stop.customer_name}`}
                        value={stop.status}
                        onChange={(e) => {
                          const nextStatus = e.target.value as DeliveryStopStatus;
                          void updateDeliveryRouteStop({
                            routeId: activeRoute.id,
                            stop: {
                              ...stop,
                              status: nextStatus,
                              delivered_at:
                                nextStatus === 'delivered' || nextStatus === 'partial'
                                  ? stop.delivered_at || new Date().toISOString()
                                  : stop.delivered_at,
                            },
                            decimals: dec,
                          });
                        }}
                        className="h-8 px-2 bg-white border border-gray-200 rounded-lg font-bold text-[11px]"
                      >
                        <option value="pending">⏳ بانتظار التسليم</option>
                        <option value="delivered">✅ تم التسليم</option>
                        <option value="partial">🌗 تسليم جزئي</option>
                        <option value="returned">↩️ مرتجع كامل</option>
                        <option value="skipped">⏭️ مؤجّل</option>
                      </select>
                      <button
                        type="button"
                        onClick={() => setPrintingStop({ route: activeRoute, stop })}
                        className="btn btn-soft btn-sm"
                      >
                        🖨️ سند تسليم
                      </button>
                      {stop.customer_phone && (
                        <button
                          type="button"
                          onClick={async () => {
                            const text = buildDeliveryNoteWhatsAppText(activeRoute, stop, tenant);
                            const res = await sendWhatsAppMessage({
                              phone: stop.customer_phone,
                              text,
                              tenant,
                              allowFallbackToWaMe: true,
                            });
                            if (res.ok && res.via !== 'wa_me') {
                              showToast(`💬 تم إرسال سند التسليم لـ ${stop.customer_name} عبر واتساب`, 'forest');
                            }
                          }}
                          className="btn btn-secondary btn-sm"
                          title="إرسال سند التسليم واتساب"
                        >
                          💬
                        </button>
                      )}
                      {canSell && (
                        <button
                          type="button"
                          onClick={() => handleIssuePosInvoiceFromStop(activeRoute, stop)}
                          className="btn btn-primary btn-sm"
                        >
                          🧾 فاتورة بالكاشير
                        </button>
                      )}
                      {hasReturns && !stop.waste_logged && (
                        <button
                          type="button"
                          disabled={busyStopId === stop.id}
                          onClick={async () => {
                            setBusyStopId(stop.id);
                            try {
                              const res = await logDeliveryStopReturnsAsWaste({
                                routeId: activeRoute.id,
                                stopId: stop.id,
                                actorName: staff?.name || 'الإدارة',
                                decimals: dec,
                              });
                              if (!res.ok) {
                                showToast(res.error || 'تعذر ترحيل الهالك', 'amber');
                                return;
                              }
                              showToast(
                                `🗑️ تم ترحيل ${res.loggedCount} صنف مرتجع تالف إلى سجل الهالك (${fmt(res.totalWasteCost)})`,
                                'forest'
                              );
                            } finally {
                              setBusyStopId(null);
                            }
                          }}
                          className="btn btn-danger btn-sm"
                        >
                          🗑️ ترحيل المرتجع للهالك
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Per-item Delivered & Stale Returned Qty controls */}
                  <div className="overflow-x-auto bg-white rounded-xl border border-gray-200">
                    <table className="w-full text-right border-collapse text-xs">
                      <thead>
                        <tr className="bg-stoneBg text-gray-600 font-extrabold border-b border-gray-200">
                          <th scope="col" className="py-2 px-3">الصنف</th>
                          <th scope="col" className="py-2 px-2 text-center">المحمّل</th>
                          <th scope="col" className="py-2 px-2 text-center">المُسلَّم فعلياً</th>
                          <th scope="col" className="py-2 px-2 text-center">مرتجع تالف / بايت</th>
                          <th scope="col" className="py-2 px-2">السعر</th>
                          <th scope="col" className="py-2 px-3">صافي المُسلَّم</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100">
                        {stop.items.map((it, iIdx) => (
                          <tr key={`${stop.id}_live_${iIdx}`}>
                            <td className="py-2 px-3 font-bold text-gray-900">
                              {it.name_ar} <span className="text-[10px] text-gray-500">({it.unit})</span>
                            </td>
                            <td className="py-2 px-2 text-center font-bold">{it.loaded_qty}</td>
                            <td className="py-2 px-2 text-center">
                              <input
                                type="number"
                                min="0"
                                step="any"
                                dir="ltr"
                                aria-label={`الكمية المسلمة من ${it.name_ar}`}
                                value={it.delivered_qty}
                                onChange={(e) => {
                                  const nextDel = Math.max(0, Number(e.target.value) || 0);
                                  const nextItems = stop.items.map((row, idx2) =>
                                    idx2 === iIdx ? { ...row, delivered_qty: nextDel } : row
                                  );
                                  void updateDeliveryRouteStop({
                                    routeId: activeRoute.id,
                                    stop: { ...stop, items: nextItems },
                                    decimals: dec,
                                  });
                                }}
                                className="w-20 h-8 px-2 bg-stoneBg border border-gray-200 rounded-lg text-center font-extrabold text-forest"
                              />
                            </td>
                            <td className="py-2 px-2 text-center">
                              <input
                                type="number"
                                min="0"
                                step="any"
                                dir="ltr"
                                aria-label={`المرتجع التالف من ${it.name_ar}`}
                                value={it.returned_qty}
                                onChange={(e) => {
                                  const nextRet = Math.max(0, Number(e.target.value) || 0);
                                  const nextItems = stop.items.map((row, idx2) =>
                                    idx2 === iIdx ? { ...row, returned_qty: nextRet } : row
                                  );
                                  void updateDeliveryRouteStop({
                                    routeId: activeRoute.id,
                                    stop: { ...stop, items: nextItems },
                                    decimals: dec,
                                  });
                                }}
                                className={`w-20 h-8 px-2 border rounded-lg text-center font-extrabold ${
                                  it.returned_qty > 0
                                    ? 'bg-rose-50 border-rose-300 text-rose-700'
                                    : 'bg-stoneBg border-gray-200 text-gray-700'
                                }`}
                              />
                            </td>
                            <td className="py-2 px-2 font-bold">{fmt(it.unit_price)}</td>
                            <td className="py-2 px-3 font-black text-gray-900">
                              {fmt(roundMoney(it.delivered_qty * it.unit_price, dec))}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {/* Collection & Receiver Footer */}
                  <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 items-center">
                    <div>
                      <label className="text-[10px] font-bold text-gray-600 block mb-0.5">
                        المُحصَّل مع المندوب ({tenant.currency_symbol}):
                      </label>
                      <input
                        type="number"
                        min="0"
                        step="any"
                        dir="ltr"
                        value={stop.collected_amount}
                        onChange={(e) => {
                          const amt = Math.max(0, Number(e.target.value) || 0);
                          void updateDeliveryRouteStop({
                            routeId: activeRoute.id,
                            stop: { ...stop, collected_amount: amt },
                            decimals: dec,
                          });
                        }}
                        className="w-full h-8 px-2 bg-white border border-gray-200 rounded-lg font-extrabold text-forest"
                      />
                    </div>
                    <div>
                      <label className="text-[10px] font-bold text-gray-600 block mb-0.5">
                        وسيلة التحصيل:
                      </label>
                      <select
                        value={stop.collection_method}
                        onChange={(e) => {
                          void updateDeliveryRouteStop({
                            routeId: activeRoute.id,
                            stop: {
                              ...stop,
                              collection_method: e.target.value as DeliveryRouteStop['collection_method'],
                            },
                            decimals: dec,
                          });
                        }}
                        className="w-full h-8 px-2 bg-white border border-gray-200 rounded-lg font-bold"
                      >
                        <option value="credit">📋 آجل على الحساب</option>
                        <option value="cash">💵 كاش مع المندوب</option>
                        <option value="transfer">🏦 تحويل بنكي</option>
                        <option value="card">💳 مدى / شبكة</option>
                      </select>
                    </div>
                    <div>
                      <label className="text-[10px] font-bold text-gray-600 block mb-0.5">
                        اسم المستلم بالمحل:
                      </label>
                      <input
                        type="text"
                        value={stop.receiver_name}
                        onChange={(e) => {
                          void updateDeliveryRouteStop({
                            routeId: activeRoute.id,
                            stop: { ...stop, receiver_name: e.target.value },
                            decimals: dec,
                          });
                        }}
                        placeholder="اسم موظف المحل المستلم"
                        className="w-full h-8 px-2 bg-white border border-gray-200 rounded-lg font-bold"
                      />
                    </div>
                    <div className="bg-white rounded-lg p-2 border border-gray-200 text-center">
                      <span className="text-[10px] text-gray-500 block font-bold">صافي المُسلَّم / المتبقي آجل</span>
                      <strong className="text-forest font-black">{fmt(stop.net_delivered_total)}</strong>
                      {' / '}
                      <strong className="text-amber-800 font-black">
                        {fmt(Math.max(0, stop.net_delivered_total - stop.collected_amount))}
                      </strong>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Routes List Table */}
      <div className="bg-white rounded-2xl border border-gray-200 overflow-hidden">
        <div className="p-4 border-b border-gray-100 flex flex-wrap items-center justify-between gap-2">
          <search className="flex-1 min-w-[200px] max-w-sm">
            <label htmlFor={searchId} className="visually-hidden">
              بحث في خطوط التوزيع
            </label>
            <input
              id={searchId}
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="ابحث برقم الخط أو اسم المندوب أو المحل..."
              className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl text-xs font-bold"
            />
          </search>
          <div className="flex flex-wrap gap-1.5 text-xs">
            {(
              [
                ['ALL', 'الكل'],
                ['planned', 'قيد التجهيز'],
                ['out_for_delivery', 'خرج للتوزيع'],
                ['completed', 'مكتمل'],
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
            <caption className="visually-hidden">جدول خطوط التوزيع اليومية ومناديب التوصيل</caption>
            <thead>
              <tr className="bg-stoneBg text-gray-600 font-extrabold border-b border-gray-200">
                <th scope="col" className="py-3 px-4">رقم الخط</th>
                <th scope="col" className="py-3 px-3">التاريخ</th>
                <th scope="col" className="py-3 px-3">المندوب والسيارة</th>
                <th scope="col" className="py-3 px-3 text-center">المحلات</th>
                <th scope="col" className="py-3 px-3">المُسلَّم</th>
                <th scope="col" className="py-3 px-3">المرتجع التالف</th>
                <th scope="col" className="py-3 px-3">كاش المندوب</th>
                <th scope="col" className="py-3 px-3 text-center">الحالة</th>
                <th scope="col" className="py-3 px-4 text-center">إجراءات</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {filteredRoutes.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-10 text-center text-gray-500 font-bold">
                    لا توجد خطوط توزيع مسجّلة بعد — اضغط «➕ خط توزيع جديد» لتجهيز أول خط توزيع للمندوب.
                  </td>
                </tr>
              ) : (
                filteredRoutes.map((r) => {
                  const meta = DELIVERY_ROUTE_STATUS_META[r.status];
                  return (
                    <tr key={r.id} className="hover:bg-stoneBg/50">
                      <th scope="row" className="py-3 px-4 font-mono font-extrabold text-forest text-right">
                        {r.route_number}
                      </th>
                      <td className="py-3 px-3 font-mono whitespace-nowrap">{r.route_date}</td>
                      <td className="py-3 px-3">
                        <div className="font-extrabold text-gray-900">🚚 {r.driver_name}</div>
                        <div className="text-[10px] text-gray-500">
                          {[r.vehicle_plate, r.driver_phone].filter(Boolean).join(' • ') || '—'}
                        </div>
                      </td>
                      <td className="py-3 px-3 text-center font-bold">
                        {r.stops.filter((s) => s.status === 'delivered' || s.status === 'partial').length} /{' '}
                        {r.stops.length}
                      </td>
                      <td className="py-3 px-3 font-extrabold text-forest whitespace-nowrap">
                        {fmt(r.total_delivered_value)}
                      </td>
                      <td className="py-3 px-3 font-bold text-rose-700 whitespace-nowrap">
                        {r.total_returned_value > 0 ? fmt(r.total_returned_value) : '—'}
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        <div className="font-extrabold text-indigo-900">{fmt(r.total_cash_collected)}</div>
                        <div className={`text-[10px] font-bold ${r.driver_settled ? 'text-emerald-700' : 'text-amber-700'}`}>
                          {r.driver_settled ? '✓ عُهدة مُصفّاة' : '⏳ بانتظار التصفية'}
                        </div>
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
                            onClick={() => {
                              setFormOpen(false);
                              setActiveRouteId(r.id);
                            }}
                            className="btn btn-primary btn-sm"
                          >
                            📋 تشغيل وسندات
                          </button>
                          {canManage && (
                            <>
                              <button
                                type="button"
                                onClick={() => openEditForm(r)}
                                className="btn btn-secondary btn-sm"
                              >
                                تعديل
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  openConfirm({
                                    title: 'حذف خط التوزيع',
                                    message: `هل تريد حذف خط التوزيع ${r.route_number}؟`,
                                    danger: true,
                                    onConfirm: async () => {
                                      await deleteDeliveryRoute(r.id, tenant.id);
                                      if (activeRouteId === r.id) setActiveRouteId(null);
                                      showToast(`🗑️ تم حذف خط التوزيع ${r.route_number}`, 'amber');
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
