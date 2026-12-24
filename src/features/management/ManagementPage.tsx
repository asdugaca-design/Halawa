import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { PaginationBar } from '../../components/ui';
import { TABLE_PAGINATION_SIZE } from '../../contracts/constants';
import type { Tenant } from '../../contracts/types';
import {
  canManageStaffAccounts,
  canStaffAccessSection,
  checkSectionSubscriptionAccess,
  getActiveTenantLimits,
  hasStaffPermission,
  hasSubscriptionFeature,
} from '../../services/entitlements';
import { getActivities, getAppPrefs } from '../../services/appPrefs';
import { withCardFees } from '../../services/cardFees';
import { ActivityAccountsPanel } from './ActivityAccountsPanel';
import {
  computeCashFlowSummary,
  computeMonthlyPnlAndBreakEven,
  computeProductProfitabilityReport,
} from '../../services/financialAnalysis';
import {
  exportCsvFile,
  formatDateTime,
  openExternalLinkSafely,
  localDayKey,
  toLocalDateIso,
  triggerElementPrint,
} from '../../services/formatters';
import {
  computeManagementKpis,
  formatAmountNumber,
  formatMoney,
  getCurrencyInfo,
  refundCashByNote,
  roundMoney,
} from '../../services/mathEngine';
import {
  dismissBackupReminderToday,
  exportTenantBackupJson,
  shouldShowBackupReminder,
} from '../../services/tenantBackup';
import { computeCashMovement } from '../../services/ownerMoney';
import { computeTableTabSubtotal } from '../../services/tableTabHelpers';
import { isSectionOn } from '../../services/appPrefs';
import { useAuthStore } from '../../stores/authStore';
import { useCatalogStore } from '../../stores/catalogStore';
import { useFinanceStore } from '../../stores/financeStore';
import { selectActiveOpenShift, useOpsStore } from '../../stores/opsStore';
import { useUiStore } from '../../stores/uiStore';
import { CouponsManagerModal } from '../invoices/CouponsManagerModal';
import { WalletPassStudioModal } from '../qr-studio/WalletPassStudioModal';
import { ProductFormModal } from '../saas-hub/ProductFormModal';
import { OpenShiftModal } from '../shifts-returns-staff/OpenShiftModal';
import { BreakEvenDashboardCard, MonthlyPnlReportTab } from './BreakEvenAndPnlSection';
import { OwnerMoneyPanel } from './OwnerMoneyPanel';
import { QuickWasteModal } from './QuickWasteModal';
import { WorkshopAccountingPanel } from './WorkshopAccountingPanel';

type PeriodKey = 'today' | 'yesterday' | 'week' | 'month' | 'custom' | 'all';
type SubTab = 'accounting' | 'breakdown' | 'pnl' | 'insights' | 'catalog';
type SortKey = 'qty_desc' | 'profit_desc' | 'rev_desc' | 'margin_asc' | 'qty_asc';

function formatHour12Ar(hour24: number): string {
  const h = ((hour24 % 24) + 24) % 24;
  const suffix = h < 12 ? 'ص' : 'م';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:00 ${suffix}`;
}

/** Only the open view is mounted, so its hidden twin never slows the device down */
export function ManagementPage() {
  const activeTenant = useAuthStore((s) => s.activeTenant);
  const activeStaff = useAuthStore((s) => s.activeStaff);
  const isSuperAdmin = useAuthStore((s) => s.isSuperAdmin);
  const hasActivity = getActivities(getAppPrefs(activeTenant).activities).length > 0;
  const [picked, setPicked] = useState<'activity' | 'money' | 'reports' | null>(null);
  const view = picked === null || (picked === 'activity' && !hasActivity) ? (hasActivity ? 'activity' : 'money') : picked;
  if (!activeTenant) return null;
  if (!isSuperAdmin && activeStaff?.role !== 'owner') return <DetailedReports viewSwitch={null} />;

  const viewSwitch = (
    <div data-tour="money-switch" className="segmented-group w-full sm:w-auto sm:inline-flex print:hidden">
      {(
        [
          ...(hasActivity ? [['activity', 'حسابات نشاطي'] as const] : []),
          ['money', 'أموالي وقراراتي'] as const,
          ['reports', 'التقارير التفصيلية'] as const,
        ]
      ).map(([k, label]) => (
        <button
          key={k}
          type="button"
          onClick={() => setPicked(k)}
          className={`segmented-item flex-1 sm:flex-none ${view === k ? 'is-active' : ''}`}
        >
          {label}
        </button>
      ))}
    </div>
  );
  if (view === 'activity') return <ActivityAccountsView tenant={activeTenant} viewSwitch={viewSwitch} />;
  return view === 'money' ? (
    <OwnerMoneyView tenant={activeTenant} viewSwitch={viewSwitch} />
  ) : (
    <DetailedReports viewSwitch={viewSwitch} />
  );
}

function ActivityAccountsView({ tenant, viewSwitch }: { tenant: Tenant; viewSwitch: ReactNode }) {
  const [editingProdId, setEditingProdId] = useState<string | null>(null);
  const product = useCatalogStore((s) => s.products.find((p) => p.id === editingProdId) || null);
  return (
    <div className="space-y-5">
      {viewSwitch}
      <ActivityAccountsPanel tenant={tenant} onEditProduct={setEditingProdId} />
      <ProductFormModal open={Boolean(editingProdId)} onClose={() => setEditingProdId(null)} product={product} />
    </div>
  );
}

function OwnerMoneyView({ tenant, viewSwitch }: { tenant: Tenant; viewSwitch: ReactNode }) {
  const branchId = useAuthStore((s) => s.activeBranch?.id ?? null);
  const { products, rawMaterials, loadCatalog, loading: catalogBusy } = useCatalogStore();
  const { orders, creditNotes, shifts, loadOps, loading: opsBusy } = useOpsStore();
  const { customerPayments, purchases, expenses, wasteLogs, loadFinance, loading: financeBusy } = useFinanceStore();
  const [editingProdId, setEditingProdId] = useState<string | null>(null);

  useEffect(() => {
    setEditingProdId(null);
    void loadCatalog(tenant.id, branchId);
    void loadOps(tenant.id, branchId);
    void loadFinance(tenant.id, branchId);
  }, [tenant.id, branchId, loadCatalog, loadOps, loadFinance]);

  // A new object whenever money-related records change, telling the owner view to reload
  const moneyRefresh = useMemo(
    () => ({ orders, creditNotes, customerPayments, purchases, expenses, wasteLogs, shifts, rawMaterials, products }),
    [orders, creditNotes, customerPayments, purchases, expenses, wasteLogs, shifts, rawMaterials, products]
  );

  return (
    <div className="space-y-5">
      {viewSwitch}
      <OwnerMoneyPanel
        tenant={tenant}
        refreshToken={moneyRefresh}
        busy={catalogBusy || opsBusy || financeBusy}
        onEditProduct={setEditingProdId}
      />
      <ProductFormModal
        open={Boolean(editingProdId)}
        onClose={() => setEditingProdId(null)}
        product={editingProdId ? products.find((p) => p.id === editingProdId) || null : null}
      />
    </div>
  );
}

function DetailedReports({ viewSwitch }: { viewSwitch: ReactNode }) {
  const navigate = useNavigate();
  const activeTenant = useAuthStore((s) => s.activeTenant);
  const activeBranch = useAuthStore((s) => s.activeBranch);
  const activeStaff = useAuthStore((s) => s.activeStaff);
  const planMatrix = useAuthStore((s) => s.planMatrix);
  const isSuperAdmin = useAuthStore((s) => s.isSuperAdmin);
  const openFeatureLockedModal = useAuthStore((s) => s.openFeatureLockedModal);

  const categories = useCatalogStore((s) => s.categories);
  const products = useCatalogStore((s) => s.products);
  const rawMaterials = useCatalogStore((s) => s.rawMaterials);
  const customers = useCatalogStore((s) => s.customers);
  const coupons = useCatalogStore((s) => s.coupons);
  const loadCatalog = useCatalogStore((s) => s.loadCatalog);
  const updateProductPriceOrCost = useCatalogStore((s) => s.updateProductPriceOrCost);
  const toggleProductAvailability = useCatalogStore((s) => s.toggleProductAvailability);
  const duplicateProduct = useCatalogStore((s) => s.duplicateProduct);
  const deleteProduct = useCatalogStore((s) => s.deleteProduct);

  const shifts = useOpsStore((s) => s.shifts);
  const orders = useOpsStore((s) => s.orders);
  const creditNotes = useOpsStore((s) => s.creditNotes);
  const qrPendingOrders = useOpsStore((s) => s.qrPendingOrders);
  const kdsTickets = useOpsStore((s) => s.kdsTickets);
  const tableTabs = useOpsStore((s) => s.tableTabs);
  const feedbacks = useOpsStore((s) => s.feedbacks);
  const loadOps = useOpsStore((s) => s.loadOps);
  const openShift = useOpsStore((s) => s.openShift);

  const purchases = useFinanceStore((s) => s.purchases);
  const suppliers = useFinanceStore((s) => s.suppliers);
  const recordedExpenses = useFinanceStore((s) => s.expenses);
  const wasteLogs = useFinanceStore((s) => s.wasteLogs);
  const customerPayments = useFinanceStore((s) => s.customerPayments);
  const deleteWasteLog = useFinanceStore((s) => s.deleteWasteLog);
  const loadFinance = useFinanceStore((s) => s.loadFinance);

  const showToast = useUiStore((s) => s.showToast);
  const openConfirm = useUiStore((s) => s.openConfirm);

  const todayIso = toLocalDateIso();
  const yesterdayIso = toLocalDateIso(new Date(Date.now() - 86400000));

  const [period, setPeriod] = useState<PeriodKey>('month');
  const [customFrom, setCustomFrom] = useState(`${todayIso.slice(0, 8)}01`);
  const [customTo, setCustomTo] = useState(todayIso);
  const [pnlMonthKey, setPnlMonthKey] = useState(todayIso.slice(0, 7));
  const [previewWorkingDays, setPreviewWorkingDays] = useState<number | null>(null);
  const [previewFixedOverride, setPreviewFixedOverride] = useState<number | null | undefined>(
    undefined
  );
  const [wasteModalOpen, setWasteModalOpen] = useState(false);

  const [subTab, setSubTab] = useState<SubTab>('accounting');
  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [catFilter, setCatFilter] = useState('ALL');
  const [sortKey, setSortKey] = useState<SortKey>('qty_desc');
  const [page, setPage] = useState(1);
  const [catalogPage, setCatalogPage] = useState(1);

  const [editingProdId, setEditingProdId] = useState<string | null>(null);
  const [createProdOpen, setCreateProdOpen] = useState(false);
  const [couponsModalOpen, setCouponsModalOpen] = useState(false);
  const [walletStudioOpen, setWalletStudioOpen] = useState(false);
  const [openShiftOpen, setOpenShiftOpen] = useState(false);
  const [backupReminderDismissed, setBackupReminderDismissed] = useState(false);
  const [busyProdIds, setBusyProdIds] = useState<Set<string>>(() => new Set());

  const canManageCatalogNow = isSuperAdmin || hasStaffPermission(activeStaff, 'canManageCatalog');

  useEffect(() => {
    setPage(1);
    setCatalogPage(1);
    setSearchInput('');
    setDebouncedQuery('');
    setCatFilter('ALL');
    setEditingProdId(null);
    setCreateProdOpen(false);
    setCouponsModalOpen(false);
    setWalletStudioOpen(false);
    setOpenShiftOpen(false);
    setBackupReminderDismissed(false);
    setPreviewWorkingDays(null);
    setPreviewFixedOverride(undefined);
    if (!activeTenant) return;
    void loadCatalog(activeTenant.id, activeBranch?.id ?? null);
    void loadOps(activeTenant.id, activeBranch?.id ?? null);
    void loadFinance(activeTenant.id, activeBranch?.id ?? null);
  }, [activeTenant?.id, activeBranch?.id, loadCatalog, loadOps, loadFinance]);

  useEffect(() => {
    setEditingProdId(null);
    setCreateProdOpen(false);
    setCouponsModalOpen(false);
    setWalletStudioOpen(false);
    setOpenShiftOpen(false);
    if (!canManageCatalogNow) {
      setSubTab((prev) => (prev === 'catalog' ? 'breakdown' : prev));
    }
  }, [activeStaff?.id, canManageCatalogNow]);

  useEffect(() => {
    const t = window.setTimeout(() => {
      setDebouncedQuery(searchInput.trim().toLowerCase());
      setPage(1);
      setCatalogPage(1);
    }, 150);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  const dec = getCurrencyInfo(activeTenant?.currency_code || 'SAR').decimals;

  // Recorded expenses plus computed card fees, so every profit figure below is after the bank's cut
  const expenses = useMemo(
    () =>
      withCardFees(recordedExpenses, {
        tenant: activeTenant,
        orders,
        customerPayments,
        branchId: activeBranch?.id ?? null,
        decimals: dec,
      }),
    [recordedExpenses, activeTenant, orders, customerPayments, activeBranch?.id, dec]
  );

  const isDateInPeriod = useMemo(() => {
    return (dateOrIso: string): boolean => {
      if (period === 'all') return true;
      const dStr = localDayKey(dateOrIso);
      if (!dStr) return false;
      if (period === 'today') return dStr === todayIso;
      if (period === 'yesterday') return dStr === yesterdayIso;
      if (period === 'week') {
        const weekAgo = toLocalDateIso(new Date(Date.now() - 6 * 86400000));
        return dStr >= weekAgo && dStr <= todayIso;
      }
      if (period === 'month') {
        return dStr.slice(0, 7) === todayIso.slice(0, 7);
      }
      return (!customFrom || dStr >= customFrom) && (!customTo || dStr <= customTo);
    };
  }, [period, todayIso, yesterdayIso, customFrom, customTo]);

  const periodOrders = useMemo(
    () => orders.filter((o) => isDateInPeriod(o.created_at)),
    [orders, isDateInPeriod]
  );
  const periodReturns = useMemo(
    () => creditNotes.filter((c) => isDateInPeriod(c.created_at)),
    [creditNotes, isDateInPeriod]
  );
  const periodExpenses = useMemo(
    () => expenses.filter((e) => isDateInPeriod(e.expense_date)),
    [expenses, isDateInPeriod]
  );
  const periodPurchases = useMemo(
    () => purchases.filter((p) => isDateInPeriod(p.purchase_date)),
    [purchases, isDateInPeriod]
  );
  const periodWasteLogs = useMemo(
    () => wasteLogs.filter((w) => isDateInPeriod(w.waste_date)),
    [wasteLogs, isDateInPeriod]
  );

  const effectiveWorkingDays =
    previewWorkingDays ?? activeTenant?.menu_design?.workingDaysPerMonth ?? 30;
  const effectiveFixedOverride =
    previewFixedOverride !== undefined
      ? previewFixedOverride
      : activeTenant?.menu_design?.monthlyFixedOverheadOverride ?? null;

  const currentMonthBreakEvenPnl = useMemo(
    () =>
      computeMonthlyPnlAndBreakEven({
        monthKey: todayIso.slice(0, 7),
        todayIso,
        orders,
        creditNotes,
        expenses,
        purchases,
        wasteLogs,
        products,
        vatMode: activeTenant?.vat_mode || 'exclusive',
        vatRate: activeTenant?.vat_rate ?? 0,
        workingDays: effectiveWorkingDays,
        fixedOverheadOverride: effectiveFixedOverride,
        decimals: dec,
      }),
    [
      todayIso,
      orders,
      creditNotes,
      expenses,
      purchases,
      wasteLogs,
      products,
      activeTenant?.vat_mode,
      activeTenant?.vat_rate,
      effectiveWorkingDays,
      effectiveFixedOverride,
      dec,
    ]
  );

  const selectedMonthPnl = useMemo(
    () =>
      pnlMonthKey === todayIso.slice(0, 7)
        ? currentMonthBreakEvenPnl
        : computeMonthlyPnlAndBreakEven({
            monthKey: pnlMonthKey,
            todayIso,
            orders,
            creditNotes,
            expenses,
            purchases,
            wasteLogs,
            products,
            vatMode: activeTenant?.vat_mode || 'exclusive',
            vatRate: activeTenant?.vat_rate ?? 0,
            workingDays: effectiveWorkingDays,
            fixedOverheadOverride: effectiveFixedOverride,
            decimals: dec,
          }),
    [
      pnlMonthKey,
      todayIso,
      currentMonthBreakEvenPnl,
      orders,
      creditNotes,
      expenses,
      purchases,
      wasteLogs,
      products,
      activeTenant?.vat_mode,
      activeTenant?.vat_rate,
      effectiveWorkingDays,
      effectiveFixedOverride,
      dec,
    ]
  );

  const currentMonthCashFlow = useMemo(
    () =>
      computeCashFlowSummary({
        monthKey: todayIso.slice(0, 7),
        todayIso,
        orders,
        creditNotes,
        expenses,
        purchases,
        customers,
        customerPayments,
        decimals: dec,
      }),
    [todayIso, orders, creditNotes, expenses, purchases, customers, customerPayments, dec]
  );

  const selectedMonthCashFlow = useMemo(
    () =>
      pnlMonthKey === todayIso.slice(0, 7)
        ? currentMonthCashFlow
        : computeCashFlowSummary({
            monthKey: pnlMonthKey,
            todayIso,
            orders,
            creditNotes,
            expenses,
            purchases,
            customers,
            customerPayments,
            decimals: dec,
          }),
    [
      pnlMonthKey,
      todayIso,
      currentMonthCashFlow,
      orders,
      creditNotes,
      expenses,
      purchases,
      customers,
      customerPayments,
      dec,
    ]
  );

  const selectedMonthProfitability = useMemo(
    () =>
      computeProductProfitabilityReport({
        monthKey: pnlMonthKey,
        orders,
        creditNotes,
        products,
        decimals: dec,
      }),
    [pnlMonthKey, orders, creditNotes, products, dec]
  );

  const selectedMonthWasteLogs = useMemo(
    () => wasteLogs.filter((w) => (w.waste_date || '').slice(0, 7) === pnlMonthKey),
    [wasteLogs, pnlMonthKey]
  );

  const kpis = useMemo(
    () =>
      computeManagementKpis({
        orders: periodOrders,
        creditNotes: periodReturns,
        expenses: periodExpenses,
        wasteLogs: periodWasteLogs,
        purchasesInPeriod: periodPurchases,
        allPurchasesForCashflow: purchases,
        isDateInPeriod,
        decimals: dec,
      }),
    [periodOrders, periodReturns, periodExpenses, periodWasteLogs, periodPurchases, purchases, isDateInPeriod, dec]
  );

  const totalPieces = useMemo(() => {
    const sold = periodOrders.reduce(
      (sum, o) => sum + (o.items || []).reduce((s, it) => s + (it.qty || 0), 0),
      0
    );
    const returned = periodReturns.reduce(
      (sum, r) => sum + (r.items || []).reduce((s, it) => s + (it.qty || 0), 0),
      0
    );
    return Math.max(0, sold - returned);
  }, [periodOrders, periodReturns]);

  // Last 7 days lightweight trend bars (net sales ex-VAT minus returns & COGS & expenses)
  const last7Days = useMemo(() => {
    const days: Array<{ iso: string; label: string; sales: number; profit: number }> = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date(Date.now() - i * 86400000);
      const iso = toLocalDateIso(d);
      const dayOrders = orders.filter((o) => localDayKey(o.created_at) === iso);
      const dayReturns = creditNotes.filter((r) => localDayKey(r.created_at) === iso);
      const orderNetSales = dayOrders.reduce(
        (s, o) => s + Math.max(0, roundMoney((Number(o.total) || 0) - (Number(o.vat_amount) || 0), dec)),
        0
      );
      const retNetSales = dayReturns.reduce(
        (s, r) => s + Math.max(0, roundMoney((Number(r.total) || 0) - (Number(r.vat_amount) || 0), dec)),
        0
      );
      const daySales = Math.max(0, roundMoney(orderNetSales - retNetSales, dec));
      const orderCogs = dayOrders.reduce((s, o) => s + (Number(o.total_cost) || 0), 0);
      const retCogs = dayReturns.reduce((s, r) => s + (Number(r.total_cost) || 0), 0);
      const dayCogs = Math.max(0, roundMoney(orderCogs - retCogs, dec));
      const dayExp = roundMoney(
        expenses
          .filter((e) => localDayKey(e.expense_date) === iso)
          .reduce((s, e) => s + (Number(e.amount) || 0), 0),
        dec
      );
      const dayWaste = roundMoney(
        wasteLogs
          .filter((w) => localDayKey(w.waste_date) === iso)
          .reduce((s, w) => s + (Number(w.total_cost) || 0), 0),
        dec
      );
      const label = d.toLocaleDateString('ar-SA', { weekday: 'short' });
      days.push({
        iso,
        label,
        sales: daySales,
        profit: roundMoney(daySales - dayCogs - dayExp - dayWaste, dec),
      });
    }
    return days;
  }, [orders, creditNotes, expenses, wasteLogs, dec]);

  const maxDaySales = Math.max(1, ...last7Days.map((d) => d.sales));

  // Product Breakdown (net ex-VAT revenue after discounts & returns)
  const productRows = useMemo(() => {
    const statsMap = new Map<string, { qty: number; rev: number; cost: number }>();
    for (const o of periodOrders) {
      const ordItemsSum = (o.items || []).reduce(
        (s, it) => s + (Number(it.unit_price) || 0) * (Number(it.qty) || 0),
        0
      );
      const ordNetExVat = Math.max(
        0,
        roundMoney((Number(o.total) || 0) - (Number(o.vat_amount) || 0), dec)
      );
      const revRatio = ordItemsSum > 0 ? ordNetExVat / ordItemsSum : 1;
      for (const it of o.items || []) {
        const cur = statsMap.get(it.product_id) || { qty: 0, rev: 0, cost: 0 };
        cur.qty += it.qty;
        cur.rev = roundMoney(cur.rev + it.unit_price * it.qty * revRatio, dec);
        cur.cost = roundMoney(cur.cost + it.unit_cost * it.qty, dec);
        statsMap.set(it.product_id, cur);
      }
    }
    for (const r of periodReturns) {
      const retItemsSum = (r.items || []).reduce(
        (s, it) => s + (Number(it.unit_price) || 0) * (Number(it.qty) || 0),
        0
      );
      const retNetExVat = Math.max(
        0,
        roundMoney((Number(r.total) || 0) - (Number(r.vat_amount) || 0), dec)
      );
      const revRatio = retItemsSum > 0 ? retNetExVat / retItemsSum : 1;
      for (const it of r.items || []) {
        const cur = statsMap.get(it.product_id) || { qty: 0, rev: 0, cost: 0 };
        cur.qty = Math.max(0, cur.qty - it.qty);
        cur.rev = Math.max(0, roundMoney(cur.rev - it.unit_price * it.qty * revRatio, dec));
        cur.cost = Math.max(0, roundMoney(cur.cost - it.unit_cost * it.qty, dec));
        statsMap.set(it.product_id, cur);
      }
    }

    return products
      .filter((p) => {
        if (catFilter !== 'ALL' && p.category_id !== catFilter) return false;
        if (!debouncedQuery) return true;
        return `${p.name_ar} ${p.name_en} ${p.barcode}`.toLowerCase().includes(debouncedQuery);
      })
      .map((p) => {
        const st = statsMap.get(p.id) || { qty: 0, rev: 0, cost: 0 };
        const profit = roundMoney(st.rev - st.cost, dec);
        const netUnitPrice =
          activeTenant?.vat_mode === 'inclusive' && (activeTenant.vat_rate || 0) > 0
            ? roundMoney(p.price / (1 + activeTenant.vat_rate / 100), dec)
            : p.price;
        const unitMargin =
          netUnitPrice > 0 ? Math.round(((netUnitPrice - p.cost) / netUnitPrice) * 100) : 0;
        return { product: p, qty: st.qty, rev: st.rev, cost: st.cost, profit, unitMargin };
      })
      .sort((a, b) => {
        if (sortKey === 'profit_desc') return b.profit - a.profit;
        if (sortKey === 'rev_desc') return b.rev - a.rev;
        if (sortKey === 'margin_asc') return a.unitMargin - b.unitMargin;
        if (sortKey === 'qty_asc') return a.qty - b.qty;
        return b.qty - a.qty;
      });
  }, [
    products,
    periodOrders,
    periodReturns,
    catFilter,
    debouncedQuery,
    sortKey,
    dec,
    activeTenant?.vat_mode,
    activeTenant?.vat_rate,
  ]);

  // Category Performance Insights (net ex-VAT after returns)
  const categoryInsights = useMemo(() => {
    const prodCatMap = new Map(products.map((p) => [p.id, p.category_id]));
    const catStats = new Map<string, { qty: number; rev: number; cost: number }>();

    for (const o of periodOrders) {
      const ordItemsSum = (o.items || []).reduce(
        (s, it) => s + (Number(it.unit_price) || 0) * (Number(it.qty) || 0),
        0
      );
      const ordNetExVat = Math.max(
        0,
        roundMoney((Number(o.total) || 0) - (Number(o.vat_amount) || 0), dec)
      );
      const revRatio = ordItemsSum > 0 ? ordNetExVat / ordItemsSum : 1;
      for (const it of o.items || []) {
        const cid = prodCatMap.get(it.product_id) || 'uncategorized';
        const cur = catStats.get(cid) || { qty: 0, rev: 0, cost: 0 };
        cur.qty += it.qty;
        cur.rev = roundMoney(cur.rev + it.unit_price * it.qty * revRatio, dec);
        cur.cost = roundMoney(cur.cost + it.unit_cost * it.qty, dec);
        catStats.set(cid, cur);
      }
    }
    for (const r of periodReturns) {
      const retItemsSum = (r.items || []).reduce(
        (s, it) => s + (Number(it.unit_price) || 0) * (Number(it.qty) || 0),
        0
      );
      const retNetExVat = Math.max(
        0,
        roundMoney((Number(r.total) || 0) - (Number(r.vat_amount) || 0), dec)
      );
      const revRatio = retItemsSum > 0 ? retNetExVat / retItemsSum : 1;
      for (const it of r.items || []) {
        const cid = prodCatMap.get(it.product_id) || 'uncategorized';
        const cur = catStats.get(cid) || { qty: 0, rev: 0, cost: 0 };
        cur.qty = Math.max(0, cur.qty - it.qty);
        cur.rev = Math.max(0, roundMoney(cur.rev - it.unit_price * it.qty * revRatio, dec));
        cur.cost = Math.max(0, roundMoney(cur.cost - it.unit_cost * it.qty, dec));
        catStats.set(cid, cur);
      }
    }

    const totalRev = Array.from(catStats.values()).reduce((s, c) => s + c.rev, 0);
    const knownCatIds = new Set(categories.map((c) => c.id));
    const list = categories.map((c) => {
      const st = catStats.get(c.id) || { qty: 0, rev: 0, cost: 0 };
      const profit = roundMoney(st.rev - st.cost, dec);
      const sharePct = totalRev > 0 ? Math.round((st.rev / totalRev) * 100) : 0;
      return { category: c, qty: st.qty, rev: st.rev, profit, sharePct };
    });

    // Aggregate uncategorized / quick-item / deleted-product sales so category shares sum cleanly
    let uncQty = 0;
    let uncRev = 0;
    let uncCost = 0;
    for (const [cid, st] of catStats.entries()) {
      if (!knownCatIds.has(cid)) {
        uncQty += st.qty;
        uncRev = roundMoney(uncRev + st.rev, dec);
        uncCost = roundMoney(uncCost + st.cost, dec);
      }
    }
    if (uncRev > 0 || uncQty > 0) {
      list.push({
        category: {
          id: 'uncategorized',
          tenant_id: activeTenant?.id || '',
          name_ar: 'أصناف سريعة / أخرى',
          name_en: 'Quick / Other Items',
          emoji: '⚡',
          sort_order: 9999,
          active: true,
          updated_at: '',
        },
        qty: uncQty,
        rev: uncRev,
        profit: roundMoney(uncRev - uncCost, dec),
        sharePct: totalRev > 0 ? Math.round((uncRev / totalRev) * 100) : 0,
      });
    }

    return list.sort((a, b) => b.rev - a.rev);
  }, [categories, products, periodOrders, periodReturns, dec, activeTenant?.id]);

  // Operations Mix & Time-of-day slots (net of returns)
  const opsMix = useMemo(() => {
    let cashTotal = 0;
    let cardTotal = 0;
    let posCount = 0;
    let qrCount = 0;
    let dineInCount = 0;
    let takeawayCount = 0;
    const hoursCount = new Array(24).fill(0) as number[];
    const slots = [
      { id: 'morning', label: '🌅 الصباح (6ص–12م)', orders: 0, sales: 0 },
      { id: 'noon', label: '☀️ الظهر (12م–4م)', orders: 0, sales: 0 },
      { id: 'afternoon', label: '🌤️ العصر (4م–8م)', orders: 0, sales: 0 },
      { id: 'evening', label: '🌙 المساء (8م–12ص)', orders: 0, sales: 0 },
      { id: 'late', label: '🌌 آخر الليل (12ص–6ص)', orders: 0, sales: 0 },
    ];

    for (const o of periodOrders) {
      if (o.payment_method === 'cash') cashTotal += o.total;
      else if (o.payment_method === 'card') cardTotal += o.total;
      else {
        cashTotal += o.cash_paid;
        cardTotal += o.card_paid;
      }
      if (o.source === 'QR') qrCount += 1;
      else posCount += 1;
      if (o.order_type === 'takeaway') takeawayCount += 1;
      else dineInCount += 1;

      const hr = new Date(o.created_at).getHours();
      if (hr >= 0 && hr < 24) {
        hoursCount[hr] += 1;
        const slotIdx = hr >= 6 && hr < 12 ? 0 : hr >= 12 && hr < 16 ? 1 : hr >= 16 && hr < 20 ? 2 : hr >= 20 ? 3 : 4;
        slots[slotIdx].orders += 1;
        slots[slotIdx].sales = roundMoney(slots[slotIdx].sales + o.total, dec);
      }
    }

    const handedBackByNote = refundCashByNote(orders, creditNotes, dec);
    for (const r of periodReturns) {
      const handedBack = handedBackByNote.get(r.id) ?? r.total;
      if (r.refund_method === 'cash') cashTotal = Math.max(0, roundMoney(cashTotal - handedBack, dec));
      else cardTotal = Math.max(0, roundMoney(cardTotal - handedBack, dec));
      const hr = new Date(r.created_at).getHours();
      if (hr >= 0 && hr < 24) {
        const slotIdx = hr >= 6 && hr < 12 ? 0 : hr >= 12 && hr < 16 ? 1 : hr >= 16 && hr < 20 ? 2 : hr >= 20 ? 3 : 4;
        slots[slotIdx].sales = Math.max(0, roundMoney(slots[slotIdx].sales - r.total, dec));
      }
    }

    const totPay = cashTotal + cardTotal;
    const cashPct = totPay > 0 ? Math.round((cashTotal / totPay) * 100) : 0;
    const qrPct = periodOrders.length > 0 ? Math.round((qrCount / periodOrders.length) * 100) : 0;
    let peakHour = 12;
    let peakCount = 0;
    hoursCount.forEach((cnt, h) => {
      if (cnt > peakCount) {
        peakCount = cnt;
        peakHour = h;
      }
    });

    const topCategory = categoryInsights[0] && categoryInsights[0].rev > 0 ? categoryInsights[0] : null;

    return {
      cashPct,
      cardPct: totPay > 0 ? 100 - cashPct : 0,
      posCount,
      qrCount,
      qrPct,
      dineInCount,
      takeawayCount,
      peakHour,
      peakCount,
      topCategory,
      slots,
    };
  }, [periodOrders, periodReturns, categoryInsights, dec]);

  // Cashier Insights (net of returns issued for each cashier's orders)
  const cashierInsights = useMemo(() => {
    const returnsByActor = new Map<string, number>();
    const orderCashierMap = new Map(orders.map((o) => [o.id, o.cashier_name || 'كاشير']));
    const refundTotalByCashier = new Map<string, number>();
    for (const cn of periodReturns) {
      const actor = cn.actor_name || 'كاشير';
      returnsByActor.set(actor, (returnsByActor.get(actor) || 0) + 1);
      const origCashier = orderCashierMap.get(cn.original_order_id) || actor;
      refundTotalByCashier.set(
        origCashier,
        roundMoney((refundTotalByCashier.get(origCashier) || 0) + (Number(cn.total) || 0), dec)
      );
    }

    const map = new Map<string, { count: number; total: number; lastAt: string }>();
    for (const o of periodOrders) {
      const name = o.cashier_name || 'كاشير';
      const prev = map.get(name) || { count: 0, total: 0, lastAt: '' };
      prev.count += 1;
      prev.total = roundMoney(prev.total + o.total, dec);
      if (o.created_at > prev.lastAt) prev.lastAt = o.created_at;
      map.set(name, prev);
    }

    const entries = Array.from(map.entries()).map(([name, info]) => {
      const netTotal = Math.max(0, roundMoney(info.total - (refundTotalByCashier.get(name) || 0), dec));
      return {
        name,
        count: info.count,
        total: netTotal,
        avgTicket: info.count > 0 ? roundMoney(netTotal / info.count, dec) : 0,
        returnsCount: returnsByActor.get(name) || 0,
        lastAt: info.lastAt,
      };
    });
    const grandNetSales = entries.reduce((s, e) => s + e.total, 0);

    return entries
      .map((e) => ({
        ...e,
        sharePct: grandNetSales > 0 ? Math.round((e.total / grandNetSales) * 100) : 0,
      }))
      .sort((a, b) => b.total - a.total);
  }, [orders, periodOrders, periodReturns, dec]);

  // Actual money in and out for the period. Credit sales count only once collected.
  const periodCash = useMemo(
    () =>
      computeCashMovement(
        { orders, creditNotes, customerPayments, purchases, expenses },
        isDateInPeriod,
        dec
      ),
    [orders, creditNotes, customerPayments, purchases, expenses, isDateInPeriod, dec]
  );

  if (!activeTenant) return null;

  const fmt = (v: number) =>
    formatMoney(v, activeTenant.currency_code, activeTenant.currency_symbol);

  const activeOpenShift = selectActiveOpenShift(shifts, activeBranch?.id ?? null);
  const lowStockCount = rawMaterials.filter((m) => m.current_stock <= m.min_threshold).length;
  const unpaidSupplierTotal = roundMoney(
    purchases.reduce((s, p) => s + (Number(p.remaining_amount) || 0), 0),
    dec
  );
  const activeKdsCount = kdsTickets.filter((k) => k.status !== 'completed').length;
  const openTabsRunningTotal = roundMoney(
    tableTabs.reduce((sum, t) => sum + computeTableTabSubtotal(t.items || [], dec), 0),
    dec
  );
  const avgCsat =
    feedbacks.length > 0
      ? (feedbacks.reduce((s, f) => s + f.rating, 0) / feedbacks.length).toFixed(1)
      : null;

  const showBackupBanner =
    !backupReminderDismissed && shouldShowBackupReminder(activeTenant.id, orders.length);

  const canManageCatalog = isSuperAdmin || hasStaffPermission(activeStaff, 'canManageCatalog');
  const canOpenExpenses =
    canStaffAccessSection('expenses', isSuperAdmin, activeStaff) &&
    checkSectionSubscriptionAccess('expenses', isSuperAdmin, activeTenant, planMatrix).allowed &&
    isSectionOn(activeTenant, 'expenses');
  const canOpenPurchases =
    canStaffAccessSection('purchases', isSuperAdmin, activeStaff) &&
    checkSectionSubscriptionAccess('purchases', isSuperAdmin, activeTenant, planMatrix).allowed &&
    isSectionOn(activeTenant, 'purchases');
  const hasShiftsFeature = checkSectionSubscriptionAccess('shifts', isSuperAdmin, activeTenant, planMatrix).allowed;
  const canViewShiftsSection = canStaffAccessSection('shifts', isSuperAdmin, activeStaff) && hasShiftsFeature;
  const canManageShift = (isSuperAdmin || hasStaffPermission(activeStaff, 'canManageShift')) && hasShiftsFeature;
  const canManageStaff = canManageStaffAccounts(isSuperAdmin, activeStaff);
  const canOpenPos = canStaffAccessSection('pos', isSuperAdmin, activeStaff);
  const canOpenKds =
    canStaffAccessSection('kds', isSuperAdmin, activeStaff) &&
    checkSectionSubscriptionAccess('kds', isSuperAdmin, activeTenant, planMatrix).allowed &&
    isSectionOn(activeTenant, 'kds');
  const canOpenQrStudio =
    canStaffAccessSection('qr-studio', isSuperAdmin, activeStaff) && isSectionOn(activeTenant, 'qr-studio');
  const maxProductsLimit = getActiveTenantLimits(activeTenant, planMatrix).max_products;

  const shareWhatsApp = () => {
    const lines = [
      `📊 *ملخص الأرباح — ${activeTenant.name_ar}*`,
      `🧾 الفواتير: ${periodOrders.length} (${totalPieces} قطعة)`,
      `💵 صافي المبيعات (بدون الضريبة): ${fmt(kpis.netSalesExVat)}`,
      `📦 تكلفة البضاعة (COGS): ${fmt(kpis.totalCogs)}`,
      `💸 المصروفات: ${fmt(kpis.totalExpenses)}`,
      `*💰 صافي الربح النهائي: ${fmt(kpis.netProfit)} (${kpis.profitMarginPct}%)*`,
      `🏛️ صافي الضريبة التقديري: ${fmt(kpis.netVatDue)}`,
    ].join('\n');
    const url = `https://wa.me/?text=${encodeURIComponent(lines)}`;
    openExternalLinkSafely(url);
  };

  const pagedBreakdown = productRows.slice(
    (page - 1) * TABLE_PAGINATION_SIZE,
    page * TABLE_PAGINATION_SIZE
  );
  const pagedCatalog = productRows.slice(
    (catalogPage - 1) * TABLE_PAGINATION_SIZE,
    catalogPage * TABLE_PAGINATION_SIZE
  );

  return (
    <div id="printable-mgmt-report" className="space-y-5">
      {viewSwitch}
      {/* Smart Conditional Backup Reminder Banner */}
      {showBackupBanner && (
        <div className="bg-amber-50 border border-amber-300 rounded-2xl p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs print:hidden">
          <div className="flex items-center gap-2.5">
            <span className="text-xl">🗄️</span>
            <div>
              <p className="font-extrabold text-amber-950">
                تذكير ذكي: لم يتم حفظ نسخة احتياطية محلية لبيانات المنشأة منذ أكثر من 7 أيام
              </p>
              <p className="text-[11px] text-amber-800">
                ننصح بتحميل نسخة JSON دورية للاحتفاظ بسجل الفواتير والأصناف بأمان إضافي ({orders.length} فاتورة).
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                void exportTenantBackupJson(activeTenant)
                  .then(() => {
                    setBackupReminderDismissed(true);
                    showToast('✅ تم تحميل النسخة الاحتياطية بنجاح', 'forest');
                  })
                  .catch(() => showToast('تعذر تحميل النسخة الاحتياطية', 'rose'));
              }}
              className="btn btn-accent btn-sm"
            >
              ⬇️ حفظ نسخة الآن
            </button>
            <button
              type="button"
              onClick={() => {
                dismissBackupReminderToday(activeTenant.id);
                setBackupReminderDismissed(true);
              }}
              className="btn btn-ghost btn-sm"
            >
              تذكيري لاحقاً
            </button>
          </div>
        </div>
      )}

      {/* Header & Period Switcher */}
      <div className="bg-white rounded-2xl p-4 border border-gray-200 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-lg sm:text-xl font-extrabold text-gray-900">
              📊 لوحة الإدارة والمبيعات والأرباح والتدفقات
            </h1>
            <p className="text-xs text-gray-500">
              تحليل صافي الربح (المبيعات − COGS − المصروفات)، ضريبة الإقرار التقديرية، ومركز المتابعة التشغيلية
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 print:hidden">
            <button
              type="button"
              onClick={() => triggerElementPrint('printable-mgmt-report', 'print-a4')}
              className="btn btn-secondary btn-md"
            >
              🖨️ طباعة A4
            </button>
            <button type="button" onClick={shareWhatsApp} className="btn btn-primary btn-md">
              💬 ملخص واتساب
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 print:hidden">
          <div className="segmented-group overflow-x-auto max-w-full">
            {(
              [
                ['today', 'اليوم'],
                ['yesterday', 'أمس'],
                ['week', 'آخر 7 أيام'],
                ['month', 'هذا الشهر'],
                ['custom', 'فترة مخصصة'],
                ['all', 'الكل'],
              ] as const
            ).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                onClick={() => {
                  setPeriod(k);
                  setPage(1);
                }}
                className={`segmented-item ${period === k ? 'is-active' : ''}`}
              >
                {lbl}
              </button>
            ))}
          </div>

          {period === 'custom' && (
            <div className="flex items-center gap-2 text-xs">
              <input name="management_page_date_1"
                type="date"
                value={customFrom}
                onChange={(e) => setCustomFrom(e.target.value)}
                className="h-9 px-2 bg-stoneBg border border-gray-200 rounded-xl font-bold"
              />
              <span>إلى</span>
              <input name="management_page_date_2"
                type="date"
                value={customTo}
                onChange={(e) => setCustomTo(e.target.value)}
                className="h-9 px-2 bg-stoneBg border border-gray-200 rounded-xl font-bold"
              />
            </div>
          )}
        </div>
      </div>

      {/* Management Live Action Center */}
      <div className="bg-white rounded-2xl p-4 border border-gray-200 space-y-3 text-xs print:hidden">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-extrabold text-gray-800">⚡ مركز المتابعة والإجراءات السريعة:</span>
          <div className="flex flex-wrap items-center gap-1.5">
            {canOpenExpenses && (
              <Link to="/expenses" className="btn btn-soft btn-sm">
                + مصروف
              </Link>
            )}
            {canOpenPurchases && (
              <Link to="/purchases" className="btn btn-soft btn-sm">
                + مشتريات
              </Link>
            )}
            {canManageStaff && (
              <Link to="/shifts?tab=staff" className="btn btn-secondary btn-sm">
                👥 الكاشيرون
              </Link>
            )}
            {canManageCatalog && (
              <button
                type="button"
                onClick={() => {
                  if (!isSuperAdmin && !hasSubscriptionFeature(activeTenant, planMatrix, 'couponsLoyalty')) {
                    openFeatureLockedModal('couponsLoyalty');
                    return;
                  }
                  setCouponsModalOpen(true);
                }}
                className="btn btn-secondary btn-sm"
              >
                🎟️ الكوبونات ({coupons.length})
              </button>
            )}
            {canManageCatalog && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    if (!isSuperAdmin && !hasSubscriptionFeature(activeTenant, planMatrix, 'walletPass')) {
                      openFeatureLockedModal('walletPass');
                      return;
                    }
                    setWalletStudioOpen(true);
                  }}
                  className="btn btn-secondary btn-sm"
                >
                  💳 بطاقة المحفظة
                </button>
                <button
                  type="button"
                  onClick={() => setCreateProdOpen(true)}
                  className="btn btn-primary btn-sm"
                >
                  + صنف جديد
                </button>
              </>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-gray-100">
          {activeOpenShift ? (
            canViewShiftsSection ? (
              <Link
                to="/shifts"
                className="px-3 py-1.5 rounded-xl bg-emerald-50 text-emerald-800 border border-emerald-200 font-extrabold hover:bg-emerald-100"
              >
                🟢 الوردية {activeOpenShift.shift_number} مفتوحة ({activeOpenShift.opened_by_name})
              </Link>
            ) : (
              <span className="px-3 py-1.5 rounded-xl bg-emerald-50 text-emerald-800 border border-emerald-200 font-extrabold">
                🟢 الوردية {activeOpenShift.shift_number} مفتوحة ({activeOpenShift.opened_by_name})
              </span>
            )
          ) : canManageShift ? (
            <button
              type="button"
              onClick={() => setOpenShiftOpen(true)}
              className="px-3 py-1.5 rounded-xl bg-rose-50 text-rose-700 border border-rose-200 font-extrabold hover:bg-rose-100"
            >
              🔴 لا توجد وردية مفتوحة — افتح وردية الآن
            </button>
          ) : (
            <span className="px-3 py-1.5 rounded-xl bg-rose-50 text-rose-700 border border-rose-200 font-extrabold">
              🔴 لا توجد وردية مفتوحة حالياً
            </span>
          )}

          {tableTabs.length > 0 &&
            (canOpenPos ? (
              <Link
                to="/pos"
                className="px-3 py-1.5 rounded-xl bg-emerald-50 text-forest border border-forest/30 font-extrabold hover:bg-emerald-100"
              >
                🍽️ {tableTabs.length} طاولة مفتوحة حالياً ({fmt(openTabsRunningTotal)})
              </Link>
            ) : (
              <span className="px-3 py-1.5 rounded-xl bg-emerald-50 text-forest border border-forest/30 font-extrabold">
                🍽️ {tableTabs.length} طاولة مفتوحة حالياً ({fmt(openTabsRunningTotal)})
              </span>
            ))}

          {lowStockCount > 0 &&
            (canOpenPurchases ? (
              <button
                type="button"
                onClick={() => navigate('/purchases?autofill=low-stock')}
                className="px-3 py-1.5 rounded-xl bg-amber-50 text-amber-900 border border-amber-300 font-extrabold hover:bg-amber-100"
              >
                ⚠️ {lowStockCount} مواد خام منخفضة — توريد سريع ←
              </button>
            ) : (
              <span className="px-3 py-1.5 rounded-xl bg-amber-50 text-amber-900 border border-amber-300 font-extrabold">
                ⚠️ {lowStockCount} مواد خام منخفضة
              </span>
            ))}

          {unpaidSupplierTotal > 0 &&
            (canOpenPurchases ? (
              <button
                type="button"
                onClick={() => navigate('/purchases?status=due')}
                className="px-3 py-1.5 rounded-xl bg-rose-50 text-rose-800 border border-rose-200 font-extrabold hover:bg-rose-100"
              >
                🧾 ذمم موردين مستحقة: {fmt(unpaidSupplierTotal)}
              </button>
            ) : (
              <span className="px-3 py-1.5 rounded-xl bg-rose-50 text-rose-800 border border-rose-200 font-extrabold">
                🧾 ذمم موردين مستحقة: {fmt(unpaidSupplierTotal)}
              </span>
            ))}

          {qrPendingOrders.length > 0 && canOpenPos && (
            <Link
              to="/pos"
              className="px-3 py-1.5 rounded-xl bg-amber-100 text-amber-950 border border-amber-300 font-extrabold"
            >
              📱 {qrPendingOrders.length} طلبات QR بالانتظار
            </Link>
          )}

          {activeKdsCount > 0 && canOpenKds && (
            <Link
              to="/kds"
              className="px-3 py-1.5 rounded-xl bg-blue-50 text-blue-800 border border-blue-200 font-extrabold"
            >
              👨‍🍳 {activeKdsCount} تذاكر مطبخ قيد التحضير
            </Link>
          )}

          {avgCsat &&
            (canOpenQrStudio ? (
              <Link
                to="/qr-studio"
                className="px-3 py-1.5 rounded-xl bg-stoneBg text-gray-800 border border-gray-200 font-extrabold"
              >
                ⭐ رضا الزبائن: {avgCsat}/5 ({feedbacks.length})
              </Link>
            ) : (
              <span className="px-3 py-1.5 rounded-xl bg-stoneBg text-gray-800 border border-gray-200 font-extrabold">
                ⭐ رضا الزبائن: {avgCsat}/5 ({feedbacks.length})
              </span>
            ))}
        </div>
      </div>

      {/* 5 Main KPIs */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3.5">
        <div className="bg-white rounded-2xl p-4 border border-gray-200">
          <span className="text-xs font-bold text-gray-500">صافي المبيعات (قبل الضريبة)</span>
          <p className="text-xl font-extrabold text-gray-900 mt-1">{fmt(kpis.netSalesExVat)}</p>
          <p className="text-[11px] text-gray-600 mt-0.5">
            التحصيل الشامل: {fmt(kpis.grossCollectionsWithVat)}
          </p>
        </div>

        <div className="bg-white rounded-2xl p-4 border border-gray-200">
          <span className="text-xs font-bold text-gray-500">الفواتير والقطع</span>
          <p className="text-xl font-extrabold text-forest mt-1">{periodOrders.length} فاتورة</p>
          <p className="text-[11px] text-gray-500 mt-0.5">
            {totalPieces} قطعة • متوسط: {fmt(kpis.avgTicketWithVat)}
          </p>
        </div>

        <div className="bg-white rounded-2xl p-4 border border-gray-200">
          <span className="text-xs font-bold text-gray-500">تكلفة البضاعة (COGS)</span>
          <p className="text-xl font-extrabold text-amber-700 mt-1">{fmt(kpis.totalCogs)}</p>
          <p className="text-[11px] text-gray-500 mt-0.5">
            نسبة تكلفة الطعام: {kpis.foodCostPct}%
          </p>
        </div>

        <div className="bg-white rounded-2xl p-4 border border-gray-200">
          <span className="text-xs font-bold text-gray-500">إجمالي المصروفات</span>
          <p className="text-xl font-extrabold text-rose-600 mt-1">{fmt(kpis.totalExpenses)}</p>
          <p className="text-[11px] text-gray-500 mt-0.5">نسبة المصروفات: {kpis.expensePct}%</p>
        </div>

        <div
          className={`rounded-2xl p-4 text-white ${
            kpis.netProfit >= 0 ? 'bg-forest' : 'bg-rose-700'
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-white">صافي الربح النهائي</span>
            <span dir="ltr" className="inline-block px-2 py-0.5 rounded-full text-[11px] font-extrabold bg-white/20">
              {kpis.profitMarginPct}%
            </span>
          </div>
          <p className="text-xl font-extrabold mt-1">
            <span dir="ltr" className="inline-block">
              {fmt(kpis.netProfit)}
            </span>
          </p>
          <p className="text-[11px] text-white mt-0.5">المبيعات − COGS − المصروفات − الهالك</p>
        </div>
      </div>

      {/* Accounting Summary Strip */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
        <div className="bg-white rounded-2xl p-4 border border-gray-200 space-y-1">
          <div className="flex items-center justify-between">
            <span className="text-xs font-extrabold text-gray-700">🛒 مشتريات الفترة</span>
            {canOpenPurchases && (
              <Link to="/purchases" className="text-[11px] font-bold text-forest hover:underline print:hidden">
                إدارة المشتريات ←
              </Link>
            )}
          </div>
          <p className="text-lg font-extrabold text-gray-900">{fmt(kpis.periodPurchasesTotal)}</p>
          <p className="text-[11px] text-gray-500">
            مدفوع: {fmt(kpis.periodPurchasesPaid)} • آجل: {fmt(kpis.periodPurchasesRemaining)}
          </p>
        </div>

        <div className="bg-white rounded-2xl p-4 border border-gray-200 space-y-1">
          <span className="text-xs font-extrabold text-gray-700 block">
            🏛️ صافي الإقرار الضريبي التقديري (VAT)
          </span>
          <p className="text-lg font-extrabold text-amber-700">
            <span dir="ltr" className="inline-block">
              {fmt(kpis.netVatDue)}
            </span>
          </p>
          <p className="text-[11px] text-gray-500">
            مخرجات: {fmt(kpis.outputVat)} − مدخلات: {fmt(kpis.inputVat)}
          </p>
        </div>

        <div className="bg-white rounded-2xl p-4 border border-gray-200 space-y-1">
          <span className="text-xs font-extrabold text-gray-700 block">
            💵 التدفق النقدي التشغيلي الفعلي
          </span>
          <p className="text-lg font-extrabold text-forest">
            <span dir="ltr" className="inline-block">
              {fmt(periodCash.net)}
            </span>
          </p>
          <p className="text-[11px] text-gray-500">
            ما وصلك فعلًا (بدون الآجل غير المحصّل) − الموردون − المصروفات − المرتجعات
          </p>
        </div>
      </div>

      {/* Daily & Monthly Break-Even Point & Owner Daily Pulse Card */}
      <BreakEvenDashboardCard
        tenant={activeTenant}
        pnl={currentMonthBreakEvenPnl}
        breakEven={currentMonthBreakEvenPnl.breakEven}
        cashFlow={currentMonthCashFlow}
        canEditConfig={isSuperAdmin || activeStaff?.role === 'owner'}
        canOpenExpenses={canOpenExpenses}
        onOpenPnlTab={() => setSubTab('pnl')}
        onOpenWasteModal={() => setWasteModalOpen(true)}
        onPreviewConfigChange={(days, fixedBudget) => {
          setPreviewWorkingDays(days);
          setPreviewFixedOverride(fixedBudget);
        }}
      />

      {/* Zero-Dependency Lightweight Analytics Row */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
        <div className="lg:col-span-7 bg-white rounded-2xl p-4 sm:p-5 border border-gray-200 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="font-extrabold text-sm text-gray-900">
              📊 أداء آخر 7 أيام (المبيعات مقابل صافي الربح)
            </h3>
            <div className="flex items-center gap-3 text-[11px] font-bold">
              <span className="text-forest">■ المبيعات</span>
              <span className="text-amber-700">■ الربح</span>
            </div>
          </div>

          <div className="grid grid-cols-7 gap-2 items-end h-36 pt-4 px-1 border-b border-gray-100">
            {last7Days.map((d) => {
              const hSales = Math.max(4, Math.round((d.sales / maxDaySales) * 100));
              const hProfit = Math.max(
                2,
                Math.min(100, Math.round((Math.abs(d.profit) / maxDaySales) * 100))
              );
              const isLoss = d.profit < 0;
              return (
                <div key={d.iso} className="flex flex-col items-center gap-1 h-full justify-end">
                  <div className="flex items-end gap-1 h-24 w-full justify-center">
                    <div
                      className="w-3 sm:w-4 bg-forest rounded-t"
                      style={{ height: `${hSales}%` }}
                      title={`المبيعات: ${fmt(d.sales)}`}
                    />
                    <div
                      className={`w-2.5 sm:w-3 rounded-t ${isLoss ? 'bg-rose-500' : 'bg-amberAccent'}`}
                      style={{ height: `${hProfit}%` }}
                      title={`${isLoss ? 'صافي خسارة' : 'الربح'}: ${fmt(d.profit)}`}
                    />
                  </div>
                  <span className="text-[10px] font-bold text-gray-500">{d.label}</span>
                </div>
              );
            })}
          </div>
        </div>

        <div className="lg:col-span-5 bg-white rounded-2xl p-4 sm:p-5 border border-gray-200 space-y-3 text-xs">
          <h3 className="font-extrabold text-sm text-gray-900">🧭 ملخص التشغيل للفترة</h3>
          <div className="space-y-2.5">
            <div>
              <div className="flex justify-between font-bold mb-1">
                <span>💵 نقدي ({opsMix.cashPct}%)</span>
                <span>💳 شبكة ({opsMix.cardPct}%)</span>
              </div>
              <div className="h-2.5 bg-blue-100 rounded-full overflow-hidden">
                <div className="h-full bg-emerald-600" style={{ width: `${opsMix.cashPct}%` }} />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2 pt-1">
              <div className="bg-stoneBg rounded-xl p-2.5 border border-gray-200">
                <span className="text-[11px] text-gray-600 font-bold">قنوات الطلب</span>
                <p className="font-extrabold text-gray-900 mt-0.5">
                  POS: {opsMix.posCount} • QR: {opsMix.qrCount} ({opsMix.qrPct}%)
                </p>
              </div>
              <div className="bg-stoneBg rounded-xl p-2.5 border border-gray-200">
                <span className="text-[11px] text-gray-600 font-bold">محلي / سفري</span>
                <p className="font-extrabold text-gray-900 mt-0.5">
                  🍽️ {opsMix.dineInCount} • 🥡 {opsMix.takeawayCount}
                </p>
              </div>
              <div className="bg-stoneBg rounded-xl p-2.5 border border-gray-200">
                <span className="text-[11px] text-gray-600 font-bold">ساعة الذروة</span>
                <p className="font-extrabold text-forest mt-0.5">
                  {opsMix.peakCount > 0
                    ? `${formatHour12Ar(opsMix.peakHour)} (${opsMix.peakCount} طلب)`
                    : '--'}
                </p>
              </div>
              <div className="bg-stoneBg rounded-xl p-2.5 border border-gray-200">
                <span className="text-[11px] text-gray-600 font-bold">أعلى قسم إيراداً</span>
                <p className="font-extrabold text-amber-800 mt-0.5 truncate">
                  {opsMix.topCategory
                    ? `${opsMix.topCategory.category.emoji} ${opsMix.topCategory.category.name_ar} (${opsMix.topCategory.sharePct}%)`
                    : '--'}
                </p>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Sub-Tabs */}
      <div className="segmented-group overflow-x-auto max-w-full print:hidden">
        <button
          type="button"
          onClick={() => setSubTab('accounting')}
          className={`segmented-item ${subTab === 'accounting' ? 'is-active' : ''}`}
        >
          📒 الحسابات والذمم والخزينة
        </button>
        <button
          type="button"
          onClick={() => setSubTab('breakdown')}
          className={`segmented-item ${subTab === 'breakdown' ? 'is-active' : ''}`}
        >
          📈 أرباح الأصناف والمبيعات
        </button>
        <button
          type="button"
          onClick={() => setSubTab('pnl')}
          className={`segmented-item ${subTab === 'pnl' ? 'is-active' : ''}`}
        >
          📑 الأرباح والخسائر الشهرية
        </button>
        <button
          type="button"
          onClick={() => setSubTab('insights')}
          className={`segmented-item ${subTab === 'insights' ? 'is-active' : ''}`}
        >
          👥 أداء الأقسام والموظفين
        </button>
        {canManageCatalog && (
          <button
            type="button"
            onClick={() => setSubTab('catalog')}
            className={`segmented-item ${subTab === 'catalog' ? 'is-active' : ''}`}
          >
            ⚡ تعديل الأسعار السريع ({products.length})
          </button>
        )}
      </div>

      {/* TAB 0: Workshop Accounting Hub (AR/AP Aging, Unified Cashbook & VAT Summary) */}
      {subTab === 'accounting' && (
        <WorkshopAccountingPanel
          tenant={activeTenant}
          orders={orders}
          creditNotes={creditNotes}
          customers={customers}
          customerPayments={customerPayments}
          suppliers={suppliers}
          purchases={purchases}
          expenses={expenses}
        />
      )}

      {/* TAB 1: Menu Engineering & Product Profit Breakdown */}
      {subTab === 'breakdown' && (
        <div className="bg-white rounded-2xl border border-gray-200 overflow-hidden">
          <div className="p-4 border-b border-gray-100 flex flex-wrap items-center justify-between gap-2 print:hidden">
            <div className="flex flex-wrap items-center gap-2 flex-1">
              <input name="management_page_text_3"
                type="text"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="بحث باسم الصنف..."
                className="w-48 h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl text-xs font-bold"
              />
              <select name="management_page_select_4"
                aria-label="تصفية الأصناف حسب القسم"
                value={catFilter}
                onChange={(e) => {
                  setCatFilter(e.target.value);
                  setPage(1);
                }}
                className="h-9 px-2.5 bg-stoneBg border border-gray-200 rounded-xl text-xs font-bold"
              >
                <option value="ALL">كل الأقسام</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name_ar}
                  </option>
                ))}
              </select>
              <select name="management_page_select_5"
                aria-label="ترتيب الأصناف في التقرير"
                value={sortKey}
                onChange={(e) => {
                  setSortKey(e.target.value as SortKey);
                  setPage(1);
                }}
                className="h-9 px-2.5 bg-stoneBg border border-gray-200 rounded-xl text-xs font-extrabold text-forest"
              >
                <option value="qty_desc">الأكثر مبيعاً</option>
                <option value="profit_desc">الأعلى ربحاً</option>
                <option value="rev_desc">الأعلى إيراداً</option>
                <option value="margin_asc">أقل هامش (تنبيه تسعير)</option>
                <option value="qty_asc">الأقل مبيعاً (راكدة)</option>
              </select>
            </div>
            <button
              type="button"
              onClick={() => {
                exportCsvFile(
                  `أرباح-الأصناف-${todayIso}.csv`,
                  ['الصنف', 'سعر البيع', 'التكلفة', 'الكمية المباعة', 'الإيراد', 'إجمالي التكلفة', 'الربح', 'الهامش %'],
                  productRows.map((r) => [
                    r.product.name_ar,
                    r.product.price,
                    r.product.cost,
                    r.qty,
                    formatAmountNumber(r.rev, activeTenant.currency_code),
                    formatAmountNumber(r.cost, activeTenant.currency_code),
                    formatAmountNumber(r.profit, activeTenant.currency_code),
                    `${r.unitMargin}%`,
                  ])
                );
                showToast('✅ تم تصدير تقرير أرباح الأصناف إلى CSV', 'forest');
              }}
              className="btn btn-soft btn-sm"
            >
              ⬇️ تصدير Excel
            </button>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-right border-collapse">
              <thead>
                <tr className="bg-stoneBg text-gray-600 text-xs font-extrabold border-b border-gray-200">
                  <th className="py-3 px-4">المنتج</th>
                  <th className="py-3 px-3">سعر البيع</th>
                  <th className="py-3 px-3">التكلفة</th>
                  <th className="py-3 px-3 text-center">الهامش</th>
                  <th className="py-3 px-3 text-center">المباع</th>
                  <th className="py-3 px-3">المبيعات</th>
                  <th className="py-3 px-4">صافي الربح</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 text-xs sm:text-sm">
                {pagedBreakdown.map((r) => (
                  <tr key={r.product.id} className="hover:bg-stoneBg/60">
                    <td className="py-3 px-4 font-extrabold text-gray-900 whitespace-nowrap">
                      {canManageCatalog ? (
                        <button
                          type="button"
                          onClick={() => setEditingProdId(r.product.id)}
                          className="hover:text-forest hover:underline text-right"
                        >
                          {r.product.emoji} {r.product.name_ar}
                        </button>
                      ) : (
                        <span>
                          {r.product.emoji} {r.product.name_ar}
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-3 font-bold whitespace-nowrap">{fmt(r.product.price)}</td>
                    <td className="py-3 px-3 font-bold text-amber-700 whitespace-nowrap">
                      {fmt(r.product.cost)}
                    </td>
                    <td className="py-3 px-3 text-center whitespace-nowrap">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[11px] font-extrabold ${
                          r.unitMargin < 30
                            ? 'bg-rose-50 text-rose-700'
                            : 'bg-emerald-50 text-emerald-700'
                        }`}
                      >
                        {r.unitMargin}%
                      </span>
                    </td>
                    <td className="py-3 px-3 text-center font-extrabold">{r.qty}</td>
                    <td className="py-3 px-3 font-bold whitespace-nowrap">{fmt(r.rev)}</td>
                    <td className="py-3 px-4 font-extrabold text-forest whitespace-nowrap">
                      {fmt(r.profit)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <PaginationBar page={page} totalItems={productRows.length} onPageChange={setPage} />
        </div>
      )}

      {/* TAB 2: Official Monthly P&L Income Statement */}
      {subTab === 'pnl' && (
        <MonthlyPnlReportTab
          tenant={activeTenant}
          branch={activeBranch}
          pnl={selectedMonthPnl}
          cashFlow={selectedMonthCashFlow}
          profitability={selectedMonthProfitability}
          monthWasteLogs={selectedMonthWasteLogs}
          monthKey={pnlMonthKey}
          onChangeMonthKey={setPnlMonthKey}
          onOpenWasteModal={() => setWasteModalOpen(true)}
          onDeleteWasteLog={(wasteId) =>
            openConfirm({
              title: 'حذف حركة الهالك',
              message: 'هل تريد حذف حركة الهالك هذه من سجل الأرباح والخسائر؟',
              confirmLabel: 'حذف',
              danger: true,
              onConfirm: async () => {
                await deleteWasteLog(wasteId, activeTenant.id);
                showToast('تم حذف حركة الهالك', 'forest');
              },
            })
          }
        />
      )}

      {/* TAB 3: Categories, Peak Time Slots & Cashiers */}
      {subTab === 'insights' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Category Performance */}
            <div className="bg-white rounded-2xl border border-gray-200 overflow-hidden">
              <div className="p-4 border-b border-gray-100">
                <h3 className="font-extrabold text-sm text-gray-900">📂 أداء الأقسام وحصة المبيعات</h3>
              </div>
              <div className="p-4 space-y-3 text-xs">
                {categoryInsights.length === 0 ? (
                  <p className="text-center text-gray-400 py-4 font-bold">لا توجد أقسام مسجلة</p>
                ) : (
                  categoryInsights.map((c) => (
                    <div key={c.category.id} className="space-y-1">
                      <div className="flex items-center justify-between font-bold">
                        <span className="text-gray-900">
                          {c.category.emoji} {c.category.name_ar}{' '}
                          <span className="text-[11px] text-gray-400">({c.qty} قطعة)</span>
                        </span>
                        <span className="text-forest font-extrabold">
                          {fmt(c.rev)} ({c.sharePct}%)
                        </span>
                      </div>
                      <div className="h-2 bg-stoneBg rounded-full overflow-hidden border border-gray-100">
                        <div
                          className="h-full bg-forest rounded-full"
                          style={{ width: `${Math.max(c.sharePct, c.rev > 0 ? 3 : 0)}%` }}
                        />
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>

            {/* Time-of-Day Peak Slots */}
            <div className="bg-white rounded-2xl border border-gray-200 overflow-hidden">
              <div className="p-4 border-b border-gray-100">
                <h3 className="font-extrabold text-sm text-gray-900">
                  ⏰ توزيع الطلبات والإيراد حسب فترات اليوم
                </h3>
              </div>
              <div className="p-4 space-y-2.5 text-xs">
                {opsMix.slots.map((sl) => {
                  const pct =
                    periodOrders.length > 0 ? Math.round((sl.orders / periodOrders.length) * 100) : 0;
                  return (
                    <div
                      key={sl.id}
                      className="bg-stoneBg rounded-xl p-2.5 border border-gray-200 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <p className="font-extrabold text-gray-900">{sl.label}</p>
                        <p className="text-[11px] text-gray-500">
                          {sl.orders} فاتورة ({pct}%)
                        </p>
                      </div>
                      <span className="font-extrabold text-forest whitespace-nowrap">
                        {fmt(sl.sales)}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Cashier Performance Table */}
          <div className="bg-white rounded-2xl border border-gray-200 overflow-hidden">
            <div className="p-4 border-b border-gray-100">
              <h3 className="font-extrabold text-base text-gray-900">👥 ملخص أداء الكاشيرين والموظفين</h3>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-right border-collapse">
                <thead>
                  <tr className="bg-stoneBg text-gray-600 text-xs font-extrabold border-b border-gray-200">
                    <th className="py-3 px-4">الكاشير / الموظف</th>
                    <th className="py-3 px-3 text-center">الفواتير</th>
                    <th className="py-3 px-3">إجمالي المبيعات</th>
                    <th className="py-3 px-3">متوسط الفاتورة</th>
                    <th className="py-3 px-3 text-center">المرتجعات</th>
                    <th className="py-3 px-3 text-center">الحصة</th>
                    <th className="py-3 px-3">آخر نشاط</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 text-xs sm:text-sm">
                  {cashierInsights.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-8 text-center text-gray-400 font-bold">
                        لا توجد مبيعات في الفترة المحددة
                      </td>
                    </tr>
                  ) : (
                    cashierInsights.map((info) => (
                      <tr key={info.name} className="hover:bg-stoneBg/60">
                        <td className="py-3 px-4 font-extrabold text-gray-900">{info.name}</td>
                        <td className="py-3 px-3 text-center font-bold">{info.count}</td>
                        <td className="py-3 px-3 font-extrabold text-forest">{fmt(info.total)}</td>
                        <td className="py-3 px-3 font-bold text-gray-700">{fmt(info.avgTicket)}</td>
                        <td className="py-3 px-3 text-center font-bold text-rose-700">
                          {info.returnsCount}
                        </td>
                        <td className="py-3 px-3 text-center">
                          <span className="px-2 py-0.5 rounded-full bg-forest-soft text-forest text-[11px] font-extrabold">
                            {info.sharePct}%
                          </span>
                        </td>
                        <td className="py-3 px-3 text-xs text-gray-500">{formatDateTime(info.lastAt)}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: Quick Inline Price/Cost Catalog Editor */}
      {subTab === 'catalog' && canManageCatalog && (
        <div className="bg-white rounded-2xl border border-gray-200 overflow-hidden print:hidden">
          <div className="p-4 border-b border-gray-100 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 flex-1">
              <input name="management_page_text_6"
                type="text"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="بحث بالاسم أو الباركود..."
                className="w-52 h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl text-xs font-bold"
              />
              <select name="management_page_select_7"
                value={catFilter}
                onChange={(e) => {
                  setCatFilter(e.target.value);
                  setCatalogPage(1);
                }}
                className="h-9 px-2.5 bg-stoneBg border border-gray-200 rounded-xl text-xs font-bold"
              >
                <option value="ALL">كل الأقسام</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.emoji} {c.name_ar}
                  </option>
                ))}
              </select>
            </div>
            <button
              type="button"
              onClick={() => setCreateProdOpen(true)}
              className="btn btn-primary btn-sm"
            >
              ➕ إضافة صنف جديد
            </button>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-right border-collapse">
              <thead>
                <tr className="bg-stoneBg text-gray-600 text-xs font-extrabold border-b border-gray-200">
                  <th className="py-3 px-4">الصنف</th>
                  <th className="py-3 px-3">القسم</th>
                  <th className="py-3 px-3">سعر البيع (تعديل فوري)</th>
                  <th className="py-3 px-3">التكلفة (تعديل فوري)</th>
                  <th className="py-3 px-3 text-center">الهامش</th>
                  <th className="py-3 px-3 text-center">التوفر</th>
                  <th className="py-3 px-4 text-center">إجراءات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 text-xs">
                {pagedCatalog.map(({ product: p, unitMargin }) => {
                  const cat = categories.find((c) => c.id === p.category_id);
                  return (
                    <tr key={p.id} className="hover:bg-stoneBg/60">
                      <td className="py-2.5 px-4 font-extrabold text-gray-900 whitespace-nowrap">
                        {p.emoji} {p.name_ar}
                      </td>
                      <td className="py-2.5 px-3 text-gray-600 font-bold whitespace-nowrap">
                        {cat ? `${cat.emoji} ${cat.name_ar}` : '--'}
                      </td>
                      <td className="py-2.5 px-3">
                        <input name="management_page_number_8"
                          key={`${p.id}-price-${p.price}`}
                          type="number"
                          min="0"
                          step="any"
                          dir="ltr"
                          defaultValue={p.price}
                          onBlur={(e) => {
                            const trimmed = e.target.value.trim();
                            const raw = Number(trimmed);
                            if (!trimmed || !Number.isFinite(raw) || raw < 0 || raw > 1_000_000) {
                              e.target.value = String(p.price);
                              return;
                            }
                            const nextVal = roundMoney(raw, dec);
                            if (nextVal !== p.price) {
                              void updateProductPriceOrCost(p.id, 'price', nextVal, dec)
                                .then(() => showToast(`💾 تم تحديث سعر ${p.name_ar}`, 'forest'))
                                .catch(() => showToast('تعذر تحديث سعر الصنف', 'rose'));
                            }
                          }}
                          className="w-24 h-8 px-2 bg-stoneBg border border-gray-200 rounded-lg font-extrabold text-forest text-center"
                        />
                      </td>
                      <td className="py-2.5 px-3">
                        <input name="management_page_number_9"
                          key={`${p.id}-cost-${p.cost}`}
                          type="number"
                          min="0"
                          step="any"
                          dir="ltr"
                          defaultValue={p.cost}
                          onBlur={(e) => {
                            const trimmed = e.target.value.trim();
                            const raw = Number(trimmed);
                            if (!trimmed || !Number.isFinite(raw) || raw < 0 || raw > 1_000_000) {
                              e.target.value = String(p.cost);
                              return;
                            }
                            const nextVal = roundMoney(raw, dec);
                            if (nextVal !== p.cost) {
                              void updateProductPriceOrCost(p.id, 'cost', nextVal, dec)
                                .then(() => showToast(`💾 تم تحديث تكلفة ${p.name_ar}`, 'forest'))
                                .catch(() => showToast('تعذر تحديث تكلفة الصنف', 'rose'));
                            }
                          }}
                          className="w-24 h-8 px-2 bg-stoneBg border border-gray-200 rounded-lg font-bold text-amber-700 text-center"
                        />
                      </td>
                      <td className="py-2.5 px-3 text-center">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[11px] font-extrabold ${
                            unitMargin < 30
                              ? 'bg-rose-50 text-rose-700'
                              : 'bg-emerald-50 text-emerald-700'
                          }`}
                        >
                          {unitMargin}%
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-center">
                        <button
                          type="button"
                          disabled={busyProdIds.has(p.id)}
                          onClick={async () => {
                            if (busyProdIds.has(p.id)) return;
                            setBusyProdIds((prev) => new Set(prev).add(p.id));
                            try {
                              await toggleProductAvailability(p.id);
                            } catch (err) {
                              showToast(
                                err instanceof Error ? err.message : 'تعذر تحديث توفر الصنف',
                                'rose'
                              );
                            } finally {
                              setBusyProdIds((prev) => {
                                const next = new Set(prev);
                                next.delete(p.id);
                                return next;
                              });
                            }
                          }}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-extrabold ${
                            p.available
                              ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                              : 'bg-rose-50 text-rose-700 border border-rose-200'
                          }`}
                        >
                          {p.available ? '✓ متوفر' : '✕ نافد'}
                        </button>
                      </td>
                      <td className="py-2.5 px-4 text-center whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => setEditingProdId(p.id)}
                            className="btn btn-secondary btn-sm"
                            title="تعديل كامل"
                          >
                            ✏️
                          </button>
                          <button
                            type="button"
                            disabled={busyProdIds.has(p.id)}
                            onClick={async () => {
                              if (busyProdIds.has(p.id)) return;
                              setBusyProdIds((prev) => new Set(prev).add(p.id));
                              try {
                                const res = await duplicateProduct(
                                  p.id,
                                  isSuperAdmin ? undefined : maxProductsLimit
                                );
                                if (res.ok) {
                                  showToast(`📋 تم نسخ الصنف: ${res.product?.name_ar}`, 'forest');
                                } else {
                                  showToast(res.error || 'تعذر نسخ الصنف', 'rose');
                                }
                              } catch (err) {
                                showToast(
                                  err instanceof Error ? err.message : 'تعذر نسخ الصنف',
                                  'rose'
                                );
                              } finally {
                                setBusyProdIds((prev) => {
                                  const next = new Set(prev);
                                  next.delete(p.id);
                                  return next;
                                });
                              }
                            }}
                            className="btn btn-soft btn-sm"
                            title="نسخ الصنف مع الوصفة والإضافات"
                          >
                            📋
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              openConfirm({
                                title: 'حذف الصنف',
                                message: `هل تريد حذف «${p.name_ar}» نهائياً؟`,
                                danger: true,
                                confirmLabel: 'حذف',
                                onConfirm: async () => {
                                  await deleteProduct(p.id, activeTenant.id);
                                  showToast('🗑️ تم حذف الصنف', 'amber');
                                },
                              })
                            }
                            className="btn btn-danger btn-sm"
                            title="حذف"
                          >
                            🗑️
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <PaginationBar
            page={catalogPage}
            totalItems={productRows.length}
            onPageChange={setCatalogPage}
          />
        </div>
      )}

      <ProductFormModal
        open={Boolean(editingProdId) || createProdOpen}
        onClose={() => {
          setEditingProdId(null);
          setCreateProdOpen(false);
        }}
        product={editingProdId ? products.find((p) => p.id === editingProdId) || null : null}
      />

      <CouponsManagerModal
        open={couponsModalOpen}
        onClose={() => setCouponsModalOpen(false)}
        coupons={coupons}
        tenant={activeTenant}
      />

      <WalletPassStudioModal
        open={walletStudioOpen}
        onClose={() => setWalletStudioOpen(false)}
      />

      {activeBranch && activeStaff && (
        <QuickWasteModal
          open={wasteModalOpen}
          onClose={() => setWasteModalOpen(false)}
          tenant={activeTenant}
          branchId={activeBranch.id}
          actorName={activeStaff.name}
          products={products}
          rawMaterials={rawMaterials}
        />
      )}

      {activeBranch && activeStaff && canManageShift && (
        <OpenShiftModal
          open={openShiftOpen}
          onClose={() => setOpenShiftOpen(false)}
          staffName={activeStaff.name}
          currencyCode={activeTenant.currency_code}
          currencySymbol={activeTenant.currency_symbol}
          onSubmit={async ({ openingCash, notes }) => {
            try {
              const res = await openShift({
                tenantId: activeTenant.id,
                branchId: activeBranch.id,
                staffId: activeStaff.id,
                staffName: activeStaff.name,
                openingCash,
                notes,
                currencyCode: activeTenant.currency_code,
              });
              if (res.ok) {
                showToast(`🟢 تم فتح الوردية ${res.shift?.shift_number}`, 'forest');
                return true;
              }
              showToast(res.error || 'تعذر فتح الوردية', 'rose');
              return false;
            } catch (err) {
              showToast(err instanceof Error ? err.message : 'تعذر فتح الوردية', 'rose');
              return false;
            }
          }}
        />
      )}
    </div>
  );
}

export default ManagementPage;
