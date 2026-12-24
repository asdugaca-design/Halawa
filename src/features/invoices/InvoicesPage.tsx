import { channelLabel } from '../../services/channels';
import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { PaginationBar } from '../../components/ui';
import { TABLE_PAGINATION_SIZE } from '../../contracts/constants';
import type { CreditNote, Order } from '../../contracts/types';
import {
  computeCustomerBalanceSummary,
  getOrderCreditPortion,
} from '../../services/creditLedger';
import { hasStaffPermission, hasSubscriptionFeature } from '../../services/entitlements';
import {
  exportCsvFile,
  formatDateTime,
  normalizePhoneKey,
  shareOrderWhatsApp,
  toLocalDateIso,
} from '../../services/formatters';
import { normalizeAsciiDigits } from '../../services/phoneAuth';
import {
  formatAmountNumber,
  formatMoney,
  getCurrencyInfo,
  getOrderReturnSummary,
  roundMoney,
} from '../../services/mathEngine';
import { isTablesDisabledForTenant } from '../../services/sweetsMode';
import { isFeatureOn } from '../../services/appPrefs';
import { useAuthStore } from '../../stores/authStore';
import { useCatalogStore } from '../../stores/catalogStore';
import { useFinanceStore } from '../../stores/financeStore';
import { useOpsStore } from '../../stores/opsStore';
import { usePosStore } from '../../stores/posStore';
import { useUiStore } from '../../stores/uiStore';
import { useWords } from '../../stores/viewLevel';
import { SupervisorPinModal } from '../auth/SupervisorPinModal';
import { ReceiptModal } from '../pos/ReceiptModal';
import { CreditNoteModal } from '../shifts-returns-staff/CreditNoteModal';
import { ReturnModal } from '../shifts-returns-staff/ReturnModal';
import { CouponsManagerModal } from './CouponsManagerModal';
import { CustomersDirectoryModal } from './CustomersDirectoryModal';
import { DeliveryRoutesPanel } from './DeliveryRoutesPanel';
import { PreOrdersPanel } from './PreOrdersPanel';
import { QuotationsPanel } from './QuotationsPanel';
import { TrayCustodyPanel } from './TrayCustodyPanel';
import { summarizeDeliveryRoutes, summarizeQuotations } from '../../services/b2bDistribution';
import { summarizeTrayCustodies } from '../../services/workshopControl';
import { summarizePreOrders } from '../../services/workshopOps';

type DateRangeFilter = 'today' | 'week' | 'month' | 'all';

function matchesDateRange(iso: string, range: DateRangeFilter): boolean {
  if (range === 'all') return true;
  const ts = new Date(iso).getTime();
  if (Number.isNaN(ts)) return false;
  const now = new Date();
  const target = new Date(ts);
  if (range === 'today') {
    return (
      target.getFullYear() === now.getFullYear() &&
      target.getMonth() === now.getMonth() &&
      target.getDate() === now.getDate()
    );
  }
  if (range === 'week') {
    return ts >= Date.now() - 7 * 24 * 60 * 60 * 1000;
  }
  return target.getFullYear() === now.getFullYear() && target.getMonth() === now.getMonth();
}

export function InvoicesPage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const activeTenant = useAuthStore((s) => s.activeTenant);
  const activeBranch = useAuthStore((s) => s.activeBranch);
  const activeStaff = useAuthStore((s) => s.activeStaff);
  const planMatrix = useAuthStore((s) => s.planMatrix);
  const isSuperAdmin = useAuthStore((s) => s.isSuperAdmin);
  const posLocked = useAuthStore((s) => s.posLocked);
  const openFeatureLockedModal = useAuthStore((s) => s.openFeatureLockedModal);
  const recordAuditEvent = useAuthStore((s) => s.recordAuditEvent);
  const reloadPlanMatrixAndTenants = useAuthStore((s) => s.reloadPlanMatrixAndTenants);

  const orders = useOpsStore((s) => s.orders);
  const creditNotes = useOpsStore((s) => s.creditNotes);
  const loadOps = useOpsStore((s) => s.loadOps);
  const submitCreditNote = useOpsStore((s) => s.submitCreditNote);
  const ringPagerForOrder = useOpsStore((s) => s.ringPagerForOrder);

  const coupons = useCatalogStore((s) => s.coupons);
  const customers = useCatalogStore((s) => s.customers);
  const products = useCatalogStore((s) => s.products);
  const loadCatalog = useCatalogStore((s) => s.loadCatalog);

  const customerPayments = useFinanceStore((s) => s.customerPayments);
  const preOrders = useFinanceStore((s) => s.preOrders);
  const quotations = useFinanceStore((s) => s.quotations);
  const deliveryRoutes = useFinanceStore((s) => s.deliveryRoutes);
  const trayCustodies = useFinanceStore((s) => s.trayCustodies);
  const loadFinance = useFinanceStore((s) => s.loadFinance);

  const loadOrderForReorder = usePosStore((s) => s.loadOrderForReorder);
  const w = useWords();
  const showToast = useUiStore((s) => s.showToast);

  const tabParam = searchParams.get('tab');
  type InvoicesSection = 'invoices' | 'customers' | 'routes' | 'quotations' | 'preorders' | 'trays' | 'coupons';
  const requestedSection: InvoicesSection =
    tabParam === 'customers'
      ? 'customers'
      : tabParam === 'routes'
        ? 'routes'
        : tabParam === 'quotations'
          ? 'quotations'
          : tabParam === 'preorders'
            ? 'preorders'
            : tabParam === 'trays'
              ? 'trays'
              : tabParam === 'coupons'
                ? 'coupons'
                : 'invoices';
  const setActiveSection = (next: InvoicesSection) => {
    const nextParams = new URLSearchParams(searchParams);
    if (next === 'invoices') {
      nextParams.delete('tab');
    } else {
      nextParams.set('tab', next);
    }
    setSearchParams(nextParams, { replace: true });
  };

  const [dateRange, setDateRange] = useState<DateRangeFilter>('all');
  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [paymentFilter, setPaymentFilter] = useState('ALL');
  const [typeFilter, setTypeFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [page, setPage] = useState(1);

  const [receiptOrder, setReceiptOrder] = useState<Order | null>(null);
  const [returnTargetOrder, setReturnTargetOrder] = useState<Order | null>(null);
  const [returnAuthorizedBySupOrderId, setReturnAuthorizedBySupOrderId] = useState<string | null>(null);
  const [pendingSupReturnOrder, setPendingSupReturnOrder] = useState<Order | null>(null);
  const [previewCreditNote, setPreviewCreditNote] = useState<CreditNote | null>(null);
  const [ringingOrderIds, setRingingOrderIds] = useState<Set<string>>(() => new Set());

  // Close all modals & clear supervisor refund grants on tenant, branch, staff switch, or POS PIN lock
  useEffect(() => {
    setReceiptOrder(null);
    setReturnTargetOrder(null);
    setReturnAuthorizedBySupOrderId(null);
    setPendingSupReturnOrder(null);
    setPreviewCreditNote(null);
  }, [activeTenant?.id, activeBranch?.id, activeStaff?.id, posLocked]);

  useEffect(() => {
    setPage(1);
    if (activeTenant) {
      void loadOps(activeTenant.id, activeBranch?.id ?? null);
      void loadCatalog(activeTenant.id, activeBranch?.id ?? null);
      void loadFinance(activeTenant.id, activeBranch?.id ?? null);
    }
  }, [activeTenant?.id, activeBranch?.id, loadOps, loadCatalog, loadFinance]);

  useEffect(() => {
    const t = window.setTimeout(() => {
      setDebouncedQuery(searchInput.trim().toLowerCase());
      setPage(1);
    }, 150);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  const dec = getCurrencyInfo(activeTenant?.currency_code || 'SAR').decimals;
  const preOrderSummary = useMemo(
    () => summarizePreOrders(preOrders, toLocalDateIso(), dec),
    [preOrders, dec]
  );

  const filteredOrders = useMemo(() => {
    return orders.filter((ord) => {
      if (!matchesDateRange(ord.created_at, dateRange)) return false;
      if (paymentFilter !== 'ALL' && ord.payment_method !== paymentFilter) return false;
      if (typeFilter === 'with_customer' && !(ord.customer_name || ord.customer_phone)) return false;
      if (typeFilter === 'wholesale' && ord.pricing_tier !== 'wholesale') return false;
      if ((typeFilter === 'POS' || typeFilter === 'QR') && ord.source !== typeFilter) return false;
      if ((typeFilter === 'dine_in' || typeFilter === 'takeaway') && ord.order_type !== typeFilter) {
        return false;
      }

      if (statusFilter !== 'ALL') {
        const ret = getOrderReturnSummary(ord, creditNotes, dec);
        if (statusFilter === 'clean' && ret.returnedAmount > 0) return false;
        if (statusFilter === 'returned' && ret.returnedAmount <= 0) return false;
      }

      if (debouncedQuery) {
        const asciiQuery = normalizeAsciiDigits(debouncedQuery).toLowerCase();
        const normQueryPhone = normalizePhoneKey(debouncedQuery);
        const itemNames = (ord.items || []).map((i) => `${i.name_ar} ${i.name_en}`).join(' ');
        const haystack = [
          ord.invoice_number,
          ord.pager_number,
          ord.customer_name,
          ord.customer_phone,
          ord.table_number,
          ord.cashier_name,
          ord.notes,
          itemNames,
        ]
          .join(' ')
          .toLowerCase();
        const normOrderPhone = ord.customer_phone ? normalizePhoneKey(ord.customer_phone) : '';
        const textMatched = haystack.includes(debouncedQuery) || haystack.includes(asciiQuery);
        const phoneMatched = Boolean(normQueryPhone && normOrderPhone && normOrderPhone.includes(normQueryPhone));
        if (!textMatched && !phoneMatched) return false;
      }
      return true;
    });
  }, [orders, creditNotes, dateRange, paymentFilter, typeFilter, statusFilter, debouncedQuery, dec]);

  const kpis = useMemo(() => {
    let totalPieces = 0;
    let totalGross = 0;
    let totalCash = 0;
    let totalCard = 0;
    let totalCredit = 0;
    let totalVat = 0;
    let totalReturned = 0;

    for (const ord of filteredOrders) {
      const gross = Number(ord.total) || 0;
      const vat = Number(ord.vat_amount) || 0;
      const pieces = (ord.items || []).reduce((s, i) => s + (Number(i.qty) || 0), 0);
      const ret = getOrderReturnSummary(ord, creditNotes, dec);

      totalPieces += pieces;
      totalGross = roundMoney(totalGross + gross, dec);
      totalVat = roundMoney(totalVat + vat, dec);
      totalReturned = roundMoney(totalReturned + ret.returnedAmount, dec);

      if (ord.payment_method === 'credit') {
        totalCash = roundMoney(totalCash + (Number(ord.cash_paid) || 0), dec);
        totalCard = roundMoney(totalCard + (Number(ord.card_paid) || 0), dec);
        totalCredit = roundMoney(totalCredit + getOrderCreditPortion(ord, dec), dec);
      } else if (ord.payment_method === 'split') {
        totalCash = roundMoney(totalCash + (Number(ord.cash_paid) || 0), dec);
        totalCard = roundMoney(totalCard + (Number(ord.card_paid) || 0), dec);
      } else if (ord.payment_method === 'cash') {
        totalCash = roundMoney(totalCash + gross, dec);
      } else {
        totalCard = roundMoney(totalCard + gross, dec);
      }
    }

    return {
      totalPieces,
      totalGross,
      totalCash,
      totalCard,
      totalCredit,
      totalVat,
      totalReturned,
      netBeforeVat: Math.max(0, roundMoney(totalGross - totalVat, dec)),
      netAfterReturns: Math.max(0, roundMoney(totalGross - totalReturned, dec)),
    };
  }, [filteredOrders, creditNotes, dec]);

  const totalOpenReceivables = useMemo(() => {
    return roundMoney(
      customers.reduce((sum, c) => {
        const s = computeCustomerBalanceSummary({
          customer: c,
          orders,
          creditNotes,
          payments: customerPayments,
          decimals: dec,
        });
        return sum + s.currentBalance;
      }, 0),
      dec
    );
  }, [customers, orders, creditNotes, customerPayments, dec]);
  const routesSummary = summarizeDeliveryRoutes(deliveryRoutes, toLocalDateIso(), dec);
  const traysSummary = summarizeTrayCustodies(trayCustodies, toLocalDateIso(), dec);

  // Money or goods still out keep their section visible until settled, even when it is switched off
  const sectionOn: Record<InvoicesSection, boolean> = {
    invoices: true,
    customers:
      isFeatureOn(activeTenant, 'customers') || isFeatureOn(activeTenant, 'creditSales') || totalOpenReceivables > 0,
    routes: isFeatureOn(activeTenant, 'delivery') || routesSummary.activeRoutesCount > 0,
    quotations: isFeatureOn(activeTenant, 'quotations'),
    preorders: isFeatureOn(activeTenant, 'bookings') || preOrderSummary.activeCount > 0,
    trays: isFeatureOn(activeTenant, 'trays') || traysSummary.totalTraysOut > 0,
    coupons: isFeatureOn(activeTenant, 'discounts'),
  };
  const activeSection: InvoicesSection = sectionOn[requestedSection] ? requestedSection : 'invoices';

  if (!activeTenant || !activeBranch || (!activeStaff && !isSuperAdmin)) return null;

  const actorStaffId = activeStaff?.id || '';
  const actorStaffName = activeStaff?.name || 'مالك النظام';

  const fmt = (v: number) =>
    formatMoney(v, activeTenant.currency_code, activeTenant.currency_symbol);
  const canSell = isSuperAdmin || hasStaffPermission(activeStaff, 'canSell');
  const canRefund = isSuperAdmin || hasStaffPermission(activeStaff, 'canRefund');
  const canManageCatalog = isSuperAdmin || hasStaffPermission(activeStaff, 'canManageCatalog');
  const hasCouponsFeature =
    isSuperAdmin || hasSubscriptionFeature(activeTenant, planMatrix, 'couponsLoyalty');
  const hasReturnsFeature =
    isSuperAdmin || hasSubscriptionFeature(activeTenant, planMatrix, 'shiftsReturns');
  const hasKdsFeature =
    isSuperAdmin || hasSubscriptionFeature(activeTenant, planMatrix, 'kdsPager');

  const hasAnyFilter = Boolean(
    searchInput ||
      paymentFilter !== 'ALL' ||
      typeFilter !== 'ALL' ||
      statusFilter !== 'ALL' ||
      dateRange !== 'all'
  );

  const resetFilters = () => {
    setSearchInput('');
    setDebouncedQuery('');
    setPaymentFilter('ALL');
    setTypeFilter('ALL');
    setStatusFilter('ALL');
    setDateRange('all');
    setPage(1);
  };

  const pagedOrders = filteredOrders.slice(
    (page - 1) * TABLE_PAGINATION_SIZE,
    page * TABLE_PAGINATION_SIZE
  );

  const handleOpenReturn = (ord: Order) => {
    if (!hasReturnsFeature) {
      openFeatureLockedModal('shiftsReturns');
      return;
    }
    if (canRefund) {
      setReturnAuthorizedBySupOrderId(null);
      setReturnTargetOrder(ord);
    } else {
      setPendingSupReturnOrder(ord);
    }
  };

  const handleRingOrder = async (ord: Order) => {
    if (!hasKdsFeature) {
      openFeatureLockedModal('kdsPager');
      return;
    }
    if (ringingOrderIds.has(ord.id)) return;
    setRingingOrderIds((prev) => new Set(prev).add(ord.id));
    try {
      const res = await ringPagerForOrder(ord.id);
      if (res.ok) {
        showToast(`🔔 تم إرسال نداء لبيجر #${ord.pager_number || ord.invoice_number}`, 'forest');
      } else {
        showToast(res.error || 'لا توجد تذكرة مطبخ لإرسال النداء', 'amber');
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر إرسال نداء البيجر', 'rose');
    } finally {
      setRingingOrderIds((prev) => {
        const next = new Set(prev);
        next.delete(ord.id);
        return next;
      });
    }
  };

  const handleReorder = (ord: Order) => {
    if (!canSell) {
      showToast('🔒 ليس لديك صلاحية البيع لتكرار الطلب في شاشة الكاشير', 'amber');
      return;
    }
    usePosStore.getState().syncScope(activeTenant.id, activeBranch.id);
    loadOrderForReorder(ord);
    showToast(`🔁 تم تحميل أصناف #${ord.invoice_number} في سلة الكاشير`, 'forest');
    navigate('/pos');
  };

  const handleExportCsv = () => {
    if (filteredOrders.length === 0) {
      showToast('⚠️ لا توجد فواتير مطابقة للتصدير حالياً', 'amber');
      return;
    }
    const today = toLocalDateIso();
    exportCsvFile(
      `سجل-الفواتير-${today}.csv`,
      [
        'رقم الفاتورة',
        'رقم البيجر',
        'التاريخ والوقت',
        'اسم العميل',
        'رقم الجوال',
        'المصدر',
        isTablesDisabledForTenant(activeTenant) ? 'النوع' : 'النوع / الطاولة',
        'طريقة الدفع',
        'عدد القطع',
        'الأصناف',
        'المجموع الفرعي',
        'الخصم',
        'الضريبة',
        'الإجمالي النهائي',
        'المرتجع',
        'الكاشير',
      ],
      filteredOrders.map((ord) => {
        const pieces = (ord.items || []).reduce((s, i) => s + (Number(i.qty) || 0), 0);
        const itemsText = (ord.items || []).map((i) => `${i.name_ar} (x${i.qty})`).join(' | ');
        const ret = getOrderReturnSummary(ord, creditNotes, dec);
        return [
          ord.invoice_number,
          ord.pager_number || '',
          formatDateTime(ord.created_at),
          ord.customer_name || '',
          ord.customer_phone || '',
          ord.source === 'QR' ? 'منيو QR' : 'كاشير POS',
          channelLabel(ord) || (ord.order_type === 'dine_in' ? `طاولة ${ord.table_number || '1'}` : 'سفري'),
          ord.payment_method === 'credit'
            ? `آجل (متبقي ${formatAmountNumber(getOrderCreditPortion(ord, dec), activeTenant.currency_code)})`
            : ord.payment_method === 'split'
            ? `مقسّم (نقدي ${formatAmountNumber(ord.cash_paid, activeTenant.currency_code)} + شبكة ${formatAmountNumber(ord.card_paid, activeTenant.currency_code)})`
            : ord.payment_method === 'cash'
            ? 'نقدي'
            : 'شبكة',
          pieces,
          itemsText,
          formatAmountNumber(ord.subtotal, activeTenant.currency_code),
          formatAmountNumber(ord.discount_amount, activeTenant.currency_code),
          formatAmountNumber(ord.vat_amount, activeTenant.currency_code),
          formatAmountNumber(ord.total, activeTenant.currency_code),
          formatAmountNumber(ret.returnedAmount, activeTenant.currency_code),
          ord.cashier_name || '',
        ];
      })
    );
    showToast(`✅ تم تصدير ${filteredOrders.length} فاتورة إلى ملف CSV`, 'forest');
  };

  return (
    <div className="space-y-5">
      {/* Top Section Switcher: Invoices, Customers & Credit, Pre-Orders, Coupons */}
      <div className="segmented-group overflow-x-auto max-w-full">
        <button
          type="button"
          onClick={() => setActiveSection('invoices')}
          className={`segmented-item ${activeSection === 'invoices' ? 'is-active' : ''}`}
        >
          🧾 سجل الفواتير ({orders.length})
        </button>
        {sectionOn.customers && (
        <button
          type="button"
          onClick={() => setActiveSection('customers')}
          className={`segmented-item ${activeSection === 'customers' ? 'is-active' : ''}`}
        >
          🏪 العملاء والآجل
          {totalOpenReceivables > 0 && (
            <span className="ms-1.5 px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-900 text-[10px] font-black">
              {formatAmountNumber(totalOpenReceivables, activeTenant.currency_code)}
            </span>
          )}
        </button>
        )}
        {sectionOn.routes && (
        <button
          type="button"
          onClick={() => setActiveSection('routes')}
          className={`segmented-item ${activeSection === 'routes' ? 'is-active' : ''}`}
        >
          🚚 التوزيع والمناديب ({routesSummary.activeRoutesCount || deliveryRoutes.length})
        </button>
        )}
        {sectionOn.quotations && (
        <button
          type="button"
          onClick={() => setActiveSection('quotations')}
          className={`segmented-item ${activeSection === 'quotations' ? 'is-active' : ''}`}
        >
          📄 عروض الأسعار ({summarizeQuotations(quotations, toLocalDateIso(), dec).openCount || quotations.length})
        </button>
        )}
        {sectionOn.preorders && (
        <button
          type="button"
          onClick={() => setActiveSection('preorders')}
          className={`segmented-item ${activeSection === 'preorders' ? 'is-active' : ''}`}
        >
          🎂 حجوزات المناسبات ({preOrderSummary.activeCount})
          {preOrderSummary.dueTodayCount + preOrderSummary.dueTomorrowCount > 0 && (
            <span className="ms-1.5 px-1.5 py-0.5 rounded-full bg-amberAccent text-white text-[10px] font-extrabold">
              {preOrderSummary.dueTodayCount + preOrderSummary.dueTomorrowCount} قريب
            </span>
          )}
        </button>
        )}
        {sectionOn.trays && (
        <button
          type="button"
          onClick={() => setActiveSection('trays')}
          className={`segmented-item ${activeSection === 'trays' ? 'is-active' : ''}`}
        >
          🍽️ عُهدة الصواني ({traysSummary.totalTraysOut})
        </button>
        )}
        {canManageCatalog && sectionOn.coupons && (
          <button
            type="button"
            onClick={() => {
              if (!hasCouponsFeature) {
                openFeatureLockedModal('couponsLoyalty');
                return;
              }
              setActiveSection('coupons');
            }}
            className={`segmented-item ${activeSection === 'coupons' ? 'is-active' : ''}`}
          >
            🎟️ أكواد الخصم ({coupons.length})
          </button>
        )}
      </div>

      {activeSection === 'customers' ? (
        <CustomersDirectoryModal
          open
          inline
          onClose={() => setActiveSection('invoices')}
          orders={orders}
          creditNotes={creditNotes}
          customers={customers}
          customerPayments={customerPayments}
          tenant={activeTenant}
          branch={activeBranch}
          onFilterByCustomer={(q) => {
            setSearchInput(q);
            setDebouncedQuery(q.trim().toLowerCase());
            setDateRange('all');
            setPage(1);
            setActiveSection('invoices');
          }}
        />
      ) : activeSection === 'coupons' && canManageCatalog ? (
        <CouponsManagerModal
          open
          inline
          onClose={() => setActiveSection('invoices')}
          coupons={coupons}
          tenant={activeTenant}
        />
      ) : activeSection === 'routes' ? (
        <DeliveryRoutesPanel
          tenant={activeTenant}
          branch={activeBranch}
          staff={activeStaff}
          products={products}
          customers={customers}
          deliveryRoutes={deliveryRoutes}
          canSell={canSell}
          canManage={isSuperAdmin || hasStaffPermission(activeStaff, 'canManageCatalog') || hasStaffPermission(activeStaff, 'canManageShift')}
        />
      ) : activeSection === 'quotations' ? (
        <QuotationsPanel
          tenant={activeTenant}
          branch={activeBranch}
          staff={activeStaff}
          products={products}
          customers={customers}
          quotations={quotations}
          canSell={canSell}
          canManage={isSuperAdmin || hasStaffPermission(activeStaff, 'canManageCatalog') || hasStaffPermission(activeStaff, 'canManageShift')}
        />
      ) : activeSection === 'trays' ? (
        <TrayCustodyPanel
          tenant={activeTenant}
          branch={activeBranch}
          staff={activeStaff}
          customers={customers}
          trayCustodies={trayCustodies}
          canManage={isSuperAdmin || hasStaffPermission(activeStaff, 'canManageCatalog') || hasStaffPermission(activeStaff, 'canManageShift')}
        />
      ) : activeSection === 'preorders' ? (
        <PreOrdersPanel
          tenant={activeTenant}
          branch={activeBranch}
          staff={activeStaff}
          products={products}
          customers={customers}
          preOrders={preOrders}
          canSell={canSell}
          canManage={isSuperAdmin || hasStaffPermission(activeStaff, 'canManageCatalog') || hasStaffPermission(activeStaff, 'canManageShift')}
        />
      ) : (
        <>
      {/* Header & Controls */}
      <div className="bg-white rounded-2xl p-4 border border-gray-200 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg sm:text-xl font-extrabold text-gray-900 flex items-center gap-2">
            <span>🧾</span>
            <span>سجل الفواتير والعملاء</span>
          </h1>
          <p className="text-xs text-gray-500">
            بحث فوري برقم الفاتورة، اسم العميل، الجوال، أو الصنف مع الطباعة والمرتجع وتصدير إكسل
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="segmented-group overflow-x-auto">
            {(
              [
                ['today', 'اليوم'],
                ['week', 'آخر 7 أيام'],
                ['month', 'هذا الشهر'],
                ['all', 'الكل'],
              ] as const
            ).map(([val, lbl]) => (
              <button
                key={val}
                type="button"
                onClick={() => {
                  setDateRange(val);
                  setPage(1);
                }}
                className={`segmented-item ${dateRange === val ? 'is-active' : ''}`}
              >
                {lbl}
              </button>
            ))}
          </div>

          <button type="button" onClick={handleExportCsv} className="btn btn-secondary btn-md">
            <span>⬇️</span>
            <span>تصدير إكسل</span>
          </button>
        </div>
      </div>

      {/* 4 Filtered KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="bg-white rounded-2xl p-4 border border-gray-200">
          <div className="flex items-center justify-between mb-1.5">
            <span className="text-xs font-bold text-gray-500">عدد الفواتير المطابقة</span>
            <span className="w-8 h-8 rounded-xl bg-forest-soft text-forest flex items-center justify-center text-base">
              🧾
            </span>
          </div>
          <p className="text-xl font-extrabold text-gray-900">{filteredOrders.length} فاتورة</p>
          <p className="text-[11px] text-gray-600 mt-0.5">إجمالي {kpis.totalPieces} قطعة مباعة</p>
        </div>

        <div className="bg-white rounded-2xl p-4 border border-gray-200">
          <div className="flex items-center justify-between mb-1.5">
            <span className="text-xs font-bold text-gray-500">إجمالي التحصيل (شامل الضريبة)</span>
            <span className="w-8 h-8 rounded-xl bg-emerald-50 text-emerald-700 flex items-center justify-center text-base">
              💰
            </span>
          </div>
          <p className="text-xl font-extrabold text-forest">{fmt(kpis.totalGross)}</p>
          <p className="text-[11px] text-gray-500 mt-0.5">
            نقدي: {formatAmountNumber(kpis.totalCash, activeTenant.currency_code)} • شبكة:{' '}
            {formatAmountNumber(kpis.totalCard, activeTenant.currency_code)}
            {kpis.totalCredit > 0
              ? ` • آجل: ${formatAmountNumber(kpis.totalCredit, activeTenant.currency_code)}`
              : ''}
          </p>
        </div>

        <div className="bg-white rounded-2xl p-4 border border-gray-200">
          <div className="flex items-center justify-between mb-1.5">
            <span className="text-xs font-bold text-gray-500">ضريبة القيمة المضافة (VAT)</span>
            <span className="w-8 h-8 rounded-xl bg-blue-50 text-blue-700 flex items-center justify-center text-base">
              🏛️
            </span>
          </div>
          <p className="text-xl font-extrabold text-blue-700">{fmt(kpis.totalVat)}</p>
          <p className="text-[11px] text-gray-600 mt-0.5">قبل الضريبة: {fmt(kpis.netBeforeVat)}</p>
        </div>

        <div className="bg-white rounded-2xl p-4 border border-gray-200">
          <div className="flex items-center justify-between mb-1.5">
            <span className="text-xs font-bold text-gray-500">صافي بعد المرتجعات</span>
            <span className="w-8 h-8 rounded-xl bg-amber-50 text-amber-700 flex items-center justify-center text-base">
              📊
            </span>
          </div>
          <p className="text-xl font-extrabold text-gray-900">{fmt(kpis.netAfterReturns)}</p>
          <p className="text-[11px] text-rose-600 font-bold mt-0.5">
            المرتجعات: {fmt(kpis.totalReturned)}
          </p>
        </div>
      </div>

      {/* Filters + Invoices Table */}
      <div className="bg-white rounded-2xl border border-gray-200 overflow-hidden">
        <div className="p-4 border-b border-gray-100">
          <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5 items-center">
            <div className="md:col-span-5 relative">
              <span className="absolute inset-y-0 right-3.5 flex items-center text-gray-400 pointer-events-none">
                🔍
              </span>
              <input name="invoices_page_text_1"
                type="text"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="ابحث برقم الفاتورة، اسم العميل، رقم الجوال، أو الصنف..."
                className="w-full h-10 pr-10 pl-3.5 bg-stoneBg border border-gray-200 rounded-xl text-xs font-bold focus:outline-none focus:border-forest focus:bg-white"
              />
            </div>

            <div className="md:col-span-2">
              <select name="invoices_page_select_2"
                aria-label="تصفية حسب طريقة الدفع"
                value={paymentFilter}
                onChange={(e) => {
                  setPaymentFilter(e.target.value);
                  setPage(1);
                }}
                className="w-full h-10 px-3 bg-stoneBg border border-gray-200 rounded-xl text-xs font-bold focus:outline-none focus:border-forest"
              >
                <option value="ALL">كل طرق الدفع</option>
                <option value="cash">💵 نقدي (Cash)</option>
                <option value="card">💳 شبكة / مدى</option>
                <option value="split">🔀 مقسّم</option>
                <option value="credit">📋 {w('creditMethod')}</option>
              </select>
            </div>

            <div className="md:col-span-3">
              <select name="invoices_page_select_3"
                aria-label="تصفية حسب مصدر ونوع الطلب"
                value={typeFilter}
                onChange={(e) => {
                  setTypeFilter(e.target.value);
                  setPage(1);
                }}
                className="w-full h-10 px-3 bg-stoneBg border border-gray-200 rounded-xl text-xs font-bold focus:outline-none focus:border-forest"
              >
                <option value="ALL">كل الطلبات والمصادر</option>
                <option value="wholesale">🏪 فواتير الجملة</option>
                <option value="with_customer">👤 طلبات مسجّل لها عميل/جوال</option>
                <option value="POS">🖥️ شاشة الكاشير (POS)</option>
                <option value="QR">📱 منيو الزبون (QR)</option>
                {!isTablesDisabledForTenant(activeTenant) && (
                  <option value="dine_in">🍽️ محلي (طاولة)</option>
                )}
                <option value="takeaway">🛍️ سفري / استلام</option>
              </select>
            </div>

            <div className="md:col-span-2 flex items-center gap-1.5">
              <select name="invoices_page_select_4"
                aria-label="تصفية حسب حالة الفاتورة"
                value={statusFilter}
                onChange={(e) => {
                  setStatusFilter(e.target.value);
                  setPage(1);
                }}
                className="w-full h-10 px-2.5 bg-stoneBg border border-gray-200 rounded-xl text-xs font-bold focus:outline-none focus:border-forest"
              >
                <option value="ALL">كل الحالات</option>
                <option value="clean">✓ مكتملة</option>
                <option value="returned">↩️ بها مرتجع</option>
              </select>
              {hasAnyFilter && (
                <button
                  type="button"
                  onClick={resetFilters}
                  title="إعادة ضبط الفلاتر"
                  className="btn btn-danger btn-icon shrink-0"
                >
                  ✕
                </button>
              )}
            </div>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-right border-collapse">
            <thead>
              <tr className="bg-stoneBg text-gray-600 text-xs font-extrabold border-b border-gray-200">
                <th className="py-3 px-4">رقم الفاتورة / البيجر</th>
                <th className="py-3 px-3">التاريخ والكاشير</th>
                <th className="py-3 px-3">العميل والجوال</th>
                <th className="py-3 px-3">المصدر والنوع</th>
                <th className="py-3 px-3">الأصناف</th>
                <th className="py-3 px-3 text-center">الدفع</th>
                <th className="py-3 px-3">الإجمالي والضريبة</th>
                <th className="py-3 px-4 text-center">إجراءات</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 text-xs sm:text-sm">
              {pagedOrders.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-10 text-center text-gray-600 font-bold text-xs">
                    🧾 لا توجد فواتير مطابقة لمعايير البحث الحالية
                  </td>
                </tr>
              ) : (
                pagedOrders.map((ord) => {
                  const items = ord.items || [];
                  const piecesCount = items.reduce((s, i) => s + (Number(i.qty) || 0), 0);
                  const itemsPreview =
                    items
                      .slice(0, 2)
                      .map((i) => `${i.name_ar} ×${i.qty}`)
                      .join('، ') + (items.length > 2 ? ` (+${items.length - 2})` : '');
                  const retSummary = getOrderReturnSummary(ord, creditNotes, dec);

                  return (
                    <tr key={ord.id} className="hover:bg-stoneBg/60">
                      <td className="py-3 px-4 whitespace-nowrap">
                        <div className="flex items-center flex-wrap gap-1">
                          <span className="font-mono font-extrabold text-forest">
                            {ord.invoice_number}
                          </span>
                        </div>
                        {retSummary.isFullyReturned ? (
                          <span className="inline-block mt-1 px-1.5 py-0.5 rounded-md bg-rose-100 text-rose-700 text-[10px] font-extrabold">
                            مرتجع كلي
                          </span>
                        ) : retSummary.returnedAmount > 0 ? (
                          <span className="inline-block mt-1 px-1.5 py-0.5 rounded-md bg-amber-100 text-amber-800 text-[10px] font-extrabold">
                            مرتجع جزئي (-{formatAmountNumber(retSummary.returnedAmount, activeTenant.currency_code)})
                          </span>
                        ) : null}
                      </td>

                      <td className="py-3 px-3 whitespace-nowrap">
                        <p className="text-xs font-bold text-gray-700">{formatDateTime(ord.created_at)}</p>
                        {ord.cashier_name && (
                          <p className="text-[10px] text-gray-600 mt-0.5">الكاشير: {ord.cashier_name}</p>
                        )}
                      </td>

                      <td className="py-3 px-3 whitespace-nowrap">
                        {ord.customer_name || ord.customer_phone ? (
                          <div>
                            <p className="font-extrabold text-gray-900 text-xs">
                              👤 {ord.customer_name || 'عميل'}
                            </p>
                            {ord.customer_phone && (
                              <p dir="ltr" className="text-[11px] font-mono font-bold text-forest mt-0.5">
                                📱 {ord.customer_phone}
                              </p>
                            )}
                          </div>
                        ) : (
                          <span className="text-[11px] text-gray-600">عميل مباشر</span>
                        )}
                      </td>

                      <td className="py-3 px-3 whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`px-2 py-0.5 rounded-lg text-[10px] font-extrabold ${
                              ord.source === 'QR'
                                ? 'bg-amber-100 text-amber-800'
                                : 'bg-forest-soft text-forest'
                            }`}
                          >
                            {ord.source === 'QR' ? '📱 QR' : '🖥️ POS'}
                          </span>
                          <span className="text-[11px] font-bold text-gray-600">
                            {channelLabel(ord) ||
                              (ord.order_type === 'dine_in' ? `🍽️ طاولة ${ord.table_number || '1'}` : '🛍️ سفري')}
                          </span>
                        </div>
                      </td>

                      <td className="py-3 px-3 max-w-[210px]">
                        <p className="text-xs font-extrabold text-gray-800">{piecesCount} قطعة</p>
                        <p className="text-[11px] text-gray-500 truncate" title={itemsPreview}>
                          {itemsPreview}
                        </p>
                      </td>

                      <td className="py-3 px-3 text-center whitespace-nowrap">
                        {ord.payment_method === 'credit' ? (
                          <div className="space-y-0.5">
                            <span className="inline-block px-2 py-0.5 rounded-lg bg-amber-100 text-amber-900 border border-amber-300 text-[10px] font-extrabold">
                              📋 آجل
                            </span>
                            {ord.due_date && (
                              <p className="text-[10px] text-amber-800 font-bold">
                                استحقاق {ord.due_date}
                              </p>
                            )}
                          </div>
                        ) : ord.payment_method === 'split' ? (
                          <span className="px-2 py-0.5 rounded-lg bg-amber-50 text-amber-800 border border-amber-200 text-[10px] font-extrabold">
                            🔀 مقسّم
                          </span>
                        ) : ord.payment_method === 'cash' ? (
                          <span className="px-2 py-0.5 rounded-lg bg-emerald-50 text-emerald-700 border border-emerald-200 text-[11px] font-extrabold">
                            💵 نقدي
                          </span>
                        ) : (
                          <span className="px-2 py-0.5 rounded-lg bg-blue-50 text-blue-700 border border-blue-200 text-[11px] font-extrabold">
                            💳 شبكة
                          </span>
                        )}
                        {ord.pricing_tier === 'wholesale' && (
                          <span className="block mt-0.5 text-[10px] font-extrabold text-indigo-700">
                            🏪 جملة
                          </span>
                        )}
                      </td>

                      <td className="py-3 px-3 whitespace-nowrap">
                        <p className="font-extrabold text-gray-900">{fmt(ord.total)}</p>
                        <p className="text-[10px] text-gray-600">
                          ضريبة: {fmt(ord.vat_amount)}
                          {ord.discount_amount > 0 ? ` • خصم: ${formatAmountNumber(ord.discount_amount, activeTenant.currency_code)}` : ''}
                        </p>
                      </td>

                      <td className="py-3 px-4 text-center whitespace-nowrap">
                        <div className="tbl-actions">
                          <button
                            type="button"
                            onClick={() => setReceiptOrder(ord)}
                            className="btn btn-soft btn-sm"
                          >
                            🖨️ عرض
                          </button>
                          {canSell && (
                            <button
                              type="button"
                              onClick={() => handleReorder(ord)}
                              title="تكرار نفس الطلب في شاشة الكاشير"
                              className="btn btn-secondary btn-icon-sm"
                            >
                              🔁
                            </button>
                          )}
                          {ord.customer_phone && (
                            <button
                              type="button"
                              onClick={() => shareOrderWhatsApp(ord, activeTenant)}
                              title="إرسال الفاتورة عبر واتساب"
                              className="btn btn-secondary btn-icon-sm"
                            >
                              💬
                            </button>
                          )}
                          {!retSummary.isFullyReturned && (
                            <button
                              type="button"
                              onClick={() => handleOpenReturn(ord)}
                              className="btn btn-danger btn-sm"
                            >
                              ↩️ مرتجع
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

        <PaginationBar
          page={page}
          totalItems={filteredOrders.length}
          onPageChange={setPage}
        />
      </div>

      {/* Receipt Modal */}
      <ReceiptModal
        open={Boolean(receiptOrder)}
        onClose={() => setReceiptOrder(null)}
        order={receiptOrder}
        tenant={activeTenant}
        langMode={activeTenant.pos_lang_mode || 'both'}
        canRefund={true}
        isFullyReturned={
          receiptOrder
            ? getOrderReturnSummary(receiptOrder, creditNotes, dec).isFullyReturned
            : false
        }
        onRingPager={handleRingOrder}
        onOpenReturn={(ord) => handleOpenReturn(ord)}
      />

      {/* Return Modal */}
      <ReturnModal
        open={Boolean(returnTargetOrder)}
        onClose={() => {
          setReturnTargetOrder(null);
          setReturnAuthorizedBySupOrderId(null);
        }}
        order={returnTargetOrder}
        creditNotes={creditNotes}
        tenant={activeTenant}
        onSubmit={async ({ order, draftItems, refundMethod, reason, restockBom }) => {
          if (!hasReturnsFeature) {
            openFeatureLockedModal('shiftsReturns');
            return false;
          }
          if (!canRefund && returnAuthorizedBySupOrderId !== order.id) {
            showToast('🔒 يتطلب إصدار المرتجع صلاحية مرتجعات أو موافقة مشرف', 'rose');
            setReturnTargetOrder(null);
            return false;
          }
          const res = await submitCreditNote({
            tenant: activeTenant,
            branch: activeBranch,
            order,
            draftItems,
            refundMethod,
            reason,
            restockBom,
            actorStaffId,
            actorName: actorStaffName,
            allowTenantSync: isSuperAdmin || activeStaff?.role === 'owner',
            onTenantZatcaUpdated: (updatedTenant) => {
              useAuthStore.setState((prev) => ({
                activeTenant:
                  prev.activeTenant?.id === updatedTenant.id ? updatedTenant : prev.activeTenant,
              }));
            },
          });
          if (res.ok && res.creditNote) {
            await reloadPlanMatrixAndTenants();
            await recordAuditEvent(
              'refund',
              actorStaffName,
              `إصدار إشعار دائن ${res.creditNote.credit_note_number} للفاتورة ${order.invoice_number}`,
              activeTenant.id
            );
            showToast(`↩️ ${w('returnDone')} ${res.creditNote.credit_note_number}`, 'forest');
            setReturnAuthorizedBySupOrderId(null);
            setPreviewCreditNote(res.creditNote);
            return true;
          } else {
            showToast(res.error || 'تعذر إصدار المرتجع', 'rose');
            return false;
          }
        }}
      />

      <CreditNoteModal
        open={Boolean(previewCreditNote)}
        onClose={() => setPreviewCreditNote(null)}
        creditNote={previewCreditNote}
        tenant={activeTenant}
      />

      <SupervisorPinModal
        open={Boolean(pendingSupReturnOrder)}
        title="موافقة المشرف لإصدار مرتجع"
        actionDescription={
          pendingSupReturnOrder
            ? `إصدار مرتجع للفاتورة #${pendingSupReturnOrder.invoice_number}`
            : ''
        }
        onVerified={async (supName) => {
          const ord = pendingSupReturnOrder;
          setPendingSupReturnOrder(null);
          await recordAuditEvent(
            'pin_override',
            supName,
            `تفويض مرتجع للفاتورة #${ord?.invoice_number || ''}`,
            activeTenant.id
          );
          if (ord) {
            setReturnAuthorizedBySupOrderId(ord.id);
            setReturnTargetOrder(ord);
          }
        }}
        onCancel={() => setPendingSupReturnOrder(null)}
      />
        </>
      )}
    </div>
  );
}

export default InvoicesPage;
