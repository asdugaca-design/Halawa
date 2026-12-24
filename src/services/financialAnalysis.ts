import type {
  CreditNote,
  Customer,
  CustomerPayment,
  Expense,
  ExpenseCostType,
  Order,
  Product,
  ProductRecipe,
  Purchase,
  RawMaterial,
  Tenant,
  WasteLog,
} from '../contracts/types';
import { computeCustomerBalanceSummary, getOrderCreditPortion } from './creditLedger';
import { toLocalDateIso } from './formatters';
import {
  calculateRecipeBomCost,
  formatAmountNumber,
  formatMoney,
  getCurrencyInfo,
  roundMoney,
} from './mathEngine';

export const FIXED_EXPENSE_CATEGORY_HINTS = [
  'إيجار',
  'رواتب',
  'أجور',
  'تأمين',
  'تراخيص',
  'رسوم حكومية',
  'إنترنت',
  'اشتراك',
  'rent',
  'salary',
  'salaries',
  'insurance',
];

export const DEFAULT_EXPENSE_CATEGORIES: ReadonlyArray<{
  name: string;
  defaultCostType: ExpenseCostType;
  emoji: string;
}> = [
  { name: 'إيجار', defaultCostType: 'fixed', emoji: '🏠' },
  { name: 'رواتب', defaultCostType: 'fixed', emoji: '👥' },
  { name: 'اشتراكات وإنترنت', defaultCostType: 'fixed', emoji: '🌐' },
  { name: 'رسوم وتراخيص', defaultCostType: 'fixed', emoji: '🏛️' },
  { name: 'كهرباء ومياه', defaultCostType: 'variable', emoji: '⚡' },
  { name: 'تغليف وعبوات', defaultCostType: 'variable', emoji: '📦' },
  { name: 'توصيل وشحن', defaultCostType: 'variable', emoji: '🚚' },
  { name: 'صيانة', defaultCostType: 'variable', emoji: '🔧' },
  { name: 'تسويق', defaultCostType: 'variable', emoji: '📣' },
  { name: 'مواد خام', defaultCostType: 'variable', emoji: '🧈' },
  { name: 'أخرى', defaultCostType: 'variable', emoji: '🧾' },
] as const;

export function inferExpenseCostType(
  category: string,
  explicit?: ExpenseCostType | string | null
): ExpenseCostType {
  if (explicit === 'fixed' || explicit === 'variable') return explicit;
  const norm = String(category || '').trim().toLowerCase();
  if (!norm) return 'variable';
  for (const hint of FIXED_EXPENSE_CATEGORY_HINTS) {
    if (norm.includes(hint.toLowerCase())) return 'fixed';
  }
  return 'variable';
}

export function getExpenseCostType(expense: Pick<Expense, 'category' | 'cost_type'>): ExpenseCostType {
  return inferExpenseCostType(expense.category, expense.cost_type);
}

function getLocalDateKey(isoOrDate: string | null | undefined): string {
  const s = String(isoOrDate || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  if (!s) return '';
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return s.slice(0, 10);
  return toLocalDateIso(d);
}

export function formatMonthLabelAr(monthKey: string): string {
  if (!/^\d{4}-\d{2}$/.test(monthKey)) return monthKey;
  const [y, m] = monthKey.split('-').map(Number);
  const dt = new Date(y, (m || 1) - 1, 1);
  return dt.toLocaleDateString('ar-SA', { year: 'numeric', month: 'long' });
}

export interface CategoryBreakdownItem {
  category: string;
  amount: number;
  count: number;
  costType: ExpenseCostType;
}

export interface BreakEvenMetrics {
  monthKey: string;
  todayIso: string;
  workingDays: number;
  loggedFixedExpenses: number;
  effectiveFixedCosts: number;
  usedFixedOverride: boolean;
  variableExpenses: number;
  totalCogs: number;
  totalVariableCosts: number;
  netSalesExVat: number;
  contributionMargin: number;
  /** Ratio 0..1 (or negative if variable costs exceed revenue) */
  contributionMarginRatio: number;
  contributionMarginPct: number;
  variableCostPct: number;
  cmSource: 'actual_sales' | 'catalog_estimate' | 'none';
  isReachable: boolean;
  monthlyBreakEvenSales: number | null;
  dailyBreakEvenSales: number | null;
  dailyFixedShare: number;
  monthlyAchievedPct: number;
  monthlyGapToBreakEven: number;
  monthlySafetyMargin: number;
  monthlyStatus: 'above' | 'below' | 'unreachable' | 'no_fixed_costs';
  todayNetSalesExVat: number;
  todayCogs: number;
  todayVariableExpenses: number;
  todayWasteCost: number;
  todayNetProfit: number;
  todayAchievedPct: number;
  todayGapToBreakEven: number;
  todaySafetyMargin: number;
  todayStatus: 'above' | 'below' | 'unreachable' | 'no_fixed_costs';
}

export interface MonthlyPnlReport {
  monthKey: string;
  monthLabelAr: string;
  ordersCount: number;
  returnsCount: number;
  totalPiecesSold: number;
  avgTicketExVat: number;
  grossSalesExVat: number;
  returnsExVat: number;
  netRevenueExVat: number;
  grossCollectionsWithVat: number;
  cashSalesWithVat: number;
  cardSalesWithVat: number;
  creditSalesWithVat: number;
  wholesaleSalesExVat: number;
  retailSalesExVat: number;
  totalCogs: number;
  grossProfit: number;
  grossMarginPct: number;
  fixedExpenses: number;
  variableExpenses: number;
  wasteCost: number;
  wasteCount: number;
  totalExpenses: number;
  fixedBreakdown: CategoryBreakdownItem[];
  variableBreakdown: CategoryBreakdownItem[];
  operatingNetProfit: number;
  netProfitMarginPct: number;
  outputVat: number;
  inputVat: number;
  netVatDue: number;
  purchasesTotal: number;
  purchasesUnpaid: number;
  breakEven: BreakEvenMetrics;
}

/**
 * Estimates average catalog contribution margin ratio (ex-VAT) when a month has zero sales yet.
 */
function estimateCatalogContributionRatio(
  products: Product[],
  vatMode: Tenant['vat_mode'],
  vatRate: number,
  decimals: number
): number {
  const activeWithPrice = products.filter((p) => p.available && (Number(p.price) || 0) > 0);
  const pool = activeWithPrice.length > 0 ? activeWithPrice : products.filter((p) => (Number(p.price) || 0) > 0);
  if (pool.length === 0) return 0;

  let sumNetPrice = 0;
  let sumCost = 0;
  const divisor = vatMode === 'inclusive' && vatRate > 0 ? 1 + vatRate / 100 : 1;

  for (const p of pool) {
    const netP = roundMoney((Number(p.price) || 0) / divisor, decimals);
    const cost = Math.max(0, Number(p.cost) || 0);
    sumNetPrice += netP;
    sumCost += cost;
  }

  if (sumNetPrice <= 0) return 0;
  return (sumNetPrice - sumCost) / sumNetPrice;
}

/**
 * Computes textbook-accurate Contribution Margin Break-Even (Monthly & Daily)
 * plus full Monthly Profit & Loss (Income Statement).
 *
 * Formulas:
 *   Net Revenue (ex-VAT)         = Gross Sales (ex-VAT) - Returns (ex-VAT)
 *   Total Variable Costs         = Net COGS + Variable Operating Expenses
 *   Contribution Margin          = Net Revenue - Total Variable Costs
 *   Contribution Margin Ratio    = Contribution Margin / Net Revenue   (= 1 - Variable Cost %)
 *   Monthly Break-Even Sales     = Monthly Fixed Costs / Contribution Margin Ratio
 *   Daily Break-Even Sales       = Monthly Break-Even Sales / Working Days per Month
 *   Today Actual Net Profit/Loss = Today Net Sales - Today COGS - Today Variable Exp - (Monthly Fixed / Working Days)
 */
export function computeMonthlyPnlAndBreakEven(params: {
  monthKey: string;
  todayIso?: string;
  orders: Order[];
  creditNotes: CreditNote[];
  expenses: Expense[];
  purchases: Purchase[];
  wasteLogs?: WasteLog[];
  products?: Product[];
  vatMode?: Tenant['vat_mode'];
  vatRate?: number;
  workingDays?: number;
  fixedOverheadOverride?: number | null;
  decimals?: number;
}): MonthlyPnlReport {
  const dec = params.decimals ?? 2;
  const monthKey = /^\d{4}-\d{2}$/.test(params.monthKey)
    ? params.monthKey
    : toLocalDateIso().slice(0, 7);
  const todayIso = params.todayIso && /^\d{4}-\d{2}-\d{2}$/.test(params.todayIso)
    ? params.todayIso
    : toLocalDateIso();
  const workingDays = Math.min(31, Math.max(1, Math.round(Number(params.workingDays) || 30)));

  const monthOrders = params.orders.filter((o) => getLocalDateKey(o.created_at).slice(0, 7) === monthKey);
  const monthReturns = params.creditNotes.filter((r) => getLocalDateKey(r.created_at).slice(0, 7) === monthKey);
  const monthExpenses = params.expenses.filter((e) => getLocalDateKey(e.expense_date).slice(0, 7) === monthKey);
  const monthPurchases = params.purchases.filter((p) => getLocalDateKey(p.purchase_date).slice(0, 7) === monthKey);
  const allWasteLogs = params.wasteLogs || [];
  const monthWasteLogs = allWasteLogs.filter((w) => getLocalDateKey(w.waste_date).slice(0, 7) === monthKey);

  // 1. Revenue & Channel Breakdown
  let grossSalesExVat = 0;
  let grossCollectionsOrdersWithVat = 0;
  let outputVatOrders = 0;
  let orderCogs = 0;
  let cashSalesWithVat = 0;
  let cardSalesWithVat = 0;
  let creditSalesWithVat = 0;
  let wholesaleSalesExVat = 0;
  let retailSalesExVat = 0;
  let soldPieces = 0;

  for (const o of monthOrders) {
    const total = Number(o.total) || 0;
    const vat = Number(o.vat_amount) || 0;
    const exVat = Math.max(0, roundMoney(total - vat, dec));
    grossSalesExVat = roundMoney(grossSalesExVat + exVat, dec);
    grossCollectionsOrdersWithVat = roundMoney(grossCollectionsOrdersWithVat + total, dec);
    outputVatOrders = roundMoney(outputVatOrders + vat, dec);
    orderCogs = roundMoney(orderCogs + (Number(o.total_cost) || 0), dec);
    soldPieces += (o.items || []).reduce((s, it) => s + (Number(it.qty) || 0), 0);

    if (o.pricing_tier === 'wholesale') {
      wholesaleSalesExVat = roundMoney(wholesaleSalesExVat + exVat, dec);
    } else {
      retailSalesExVat = roundMoney(retailSalesExVat + exVat, dec);
    }

    if (o.payment_method === 'credit') {
      cashSalesWithVat = roundMoney(cashSalesWithVat + (Number(o.cash_paid) || 0), dec);
      cardSalesWithVat = roundMoney(cardSalesWithVat + (Number(o.card_paid) || 0), dec);
      creditSalesWithVat = roundMoney(creditSalesWithVat + getOrderCreditPortion(o, dec), dec);
    } else if (o.payment_method === 'split') {
      cashSalesWithVat = roundMoney(cashSalesWithVat + (Number(o.cash_paid) || 0), dec);
      cardSalesWithVat = roundMoney(cardSalesWithVat + (Number(o.card_paid) || 0), dec);
    } else if (o.payment_method === 'cash') {
      cashSalesWithVat = roundMoney(cashSalesWithVat + total, dec);
    } else {
      cardSalesWithVat = roundMoney(cardSalesWithVat + total, dec);
    }
  }

  let returnsExVat = 0;
  let returnsWithVat = 0;
  let returnsVat = 0;
  let returnsCogs = 0;
  let returnedPieces = 0;

  for (const r of monthReturns) {
    const total = Number(r.total) || 0;
    const vat = Number(r.vat_amount) || 0;
    returnsExVat = roundMoney(returnsExVat + Math.max(0, roundMoney(total - vat, dec)), dec);
    returnsWithVat = roundMoney(returnsWithVat + total, dec);
    returnsVat = roundMoney(returnsVat + vat, dec);
    returnsCogs = roundMoney(returnsCogs + (Number(r.total_cost) || 0), dec);
    returnedPieces += (r.items || []).reduce((s, it) => s + (Number(it.qty) || 0), 0);
  }

  const netRevenueExVat = Math.max(0, roundMoney(grossSalesExVat - returnsExVat, dec));
  const grossCollectionsWithVat = Math.max(
    0,
    roundMoney(grossCollectionsOrdersWithVat - returnsWithVat, dec)
  );
  const totalCogs = Math.max(0, roundMoney(orderCogs - returnsCogs, dec));
  const grossProfit = roundMoney(netRevenueExVat - totalCogs, dec);
  const grossMarginPct =
    netRevenueExVat > 0 ? roundMoney((grossProfit / netRevenueExVat) * 100, 1) : 0;

  // 2. Fixed vs Variable Expenses Breakdown
  const fixedMap = new Map<string, { amount: number; count: number }>();
  const varMap = new Map<string, { amount: number; count: number }>();
  let fixedExpenses = 0;
  let variableExpenses = 0;

  for (const exp of monthExpenses) {
    const amt = Math.max(0, Number(exp.amount) || 0);
    const cat = String(exp.category || 'أخرى').trim() || 'أخرى';
    const ct = getExpenseCostType(exp);
    if (ct === 'fixed') {
      fixedExpenses = roundMoney(fixedExpenses + amt, dec);
      const prev = fixedMap.get(cat) || { amount: 0, count: 0 };
      prev.amount = roundMoney(prev.amount + amt, dec);
      prev.count += 1;
      fixedMap.set(cat, prev);
    } else {
      variableExpenses = roundMoney(variableExpenses + amt, dec);
      const prev = varMap.get(cat) || { amount: 0, count: 0 };
      prev.amount = roundMoney(prev.amount + amt, dec);
      prev.count += 1;
      varMap.set(cat, prev);
    }
  }

  const fixedBreakdown: CategoryBreakdownItem[] = Array.from(fixedMap.entries())
    .map(([category, info]) => ({ category, amount: info.amount, count: info.count, costType: 'fixed' as const }))
    .sort((a, b) => b.amount - a.amount);
  const variableBreakdown: CategoryBreakdownItem[] = Array.from(varMap.entries())
    .map(([category, info]) => ({ category, amount: info.amount, count: info.count, costType: 'variable' as const }))
    .sort((a, b) => b.amount - a.amount);

  const wasteCost = roundMoney(
    monthWasteLogs.reduce((s, w) => s + Math.max(0, Number(w.total_cost) || 0), 0),
    dec
  );
  const wasteCount = monthWasteLogs.length;

  const totalExpenses = roundMoney(fixedExpenses + variableExpenses, dec);
  const operatingNetProfit = roundMoney(grossProfit - totalExpenses - wasteCost, dec);
  const netProfitMarginPct =
    netRevenueExVat > 0 ? roundMoney((operatingNetProfit / netRevenueExVat) * 100, 1) : 0;

  // 3. VAT & Purchases Memo
  const outputVat = Math.max(0, roundMoney(outputVatOrders - returnsVat, dec));
  const inputVat = roundMoney(
    monthPurchases.reduce((s, p) => s + (Number(p.vat_amount) || 0), 0),
    dec
  );
  const netVatDue = roundMoney(outputVat - inputVat, dec);
  const purchasesTotal = roundMoney(
    monthPurchases.reduce((s, p) => s + (Number(p.total) || 0), 0),
    dec
  );
  const purchasesUnpaid = roundMoney(
    monthPurchases.reduce((s, p) => s + (Number(p.remaining_amount) || 0), 0),
    dec
  );

  // 4. Break-Even Point Calculation (Contribution Margin Ratio Method)
  const rawOverride = Number(params.fixedOverheadOverride);
  const usedFixedOverride = Number.isFinite(rawOverride) && rawOverride > 0;
  const effectiveFixedCosts = usedFixedOverride ? roundMoney(rawOverride, dec) : fixedExpenses;

  const totalVariableCosts = roundMoney(totalCogs + variableExpenses + wasteCost, dec);
  const contributionMargin = roundMoney(netRevenueExVat - totalVariableCosts, dec);

  let cmRatio = 0;
  let cmSource: BreakEvenMetrics['cmSource'] = 'none';
  if (netRevenueExVat > 0) {
    cmRatio = contributionMargin / netRevenueExVat;
    cmSource = 'actual_sales';
  } else if (params.products && params.products.length > 0) {
    cmRatio = estimateCatalogContributionRatio(
      params.products,
      params.vatMode || 'exclusive',
      params.vatRate ?? 0,
      dec
    );
    if (cmRatio > 0) cmSource = 'catalog_estimate';
  }

  const contributionMarginPct = roundMoney(cmRatio * 100, 1);
  const variableCostPct =
    cmSource === 'none' ? 0 : roundMoney((1 - cmRatio) * 100, 1);

  const isReachable = cmRatio > 0.001;
  const monthlyBreakEvenSales =
    effectiveFixedCosts <= 0
      ? 0
      : isReachable
        ? roundMoney(effectiveFixedCosts / cmRatio, dec)
        : null;
  const dailyBreakEvenSales =
    monthlyBreakEvenSales !== null ? roundMoney(monthlyBreakEvenSales / workingDays, dec) : null;
  const dailyFixedShare = roundMoney(effectiveFixedCosts / workingDays, dec);

  const monthlyAchievedPct =
    monthlyBreakEvenSales === null
      ? 0
      : monthlyBreakEvenSales === 0
        ? netRevenueExVat > 0
          ? 100
          : 0
        : roundMoney(Math.min(999, (netRevenueExVat / monthlyBreakEvenSales) * 100), 1);

  const monthlyGapToBreakEven =
    monthlyBreakEvenSales !== null
      ? roundMoney(Math.max(0, monthlyBreakEvenSales - netRevenueExVat), dec)
      : 0;
  const monthlySafetyMargin =
    monthlyBreakEvenSales !== null
      ? roundMoney(Math.max(0, netRevenueExVat - monthlyBreakEvenSales), dec)
      : 0;

  const monthlyStatus: BreakEvenMetrics['monthlyStatus'] =
    effectiveFixedCosts <= 0
      ? 'no_fixed_costs'
      : !isReachable
        ? 'unreachable'
        : netRevenueExVat >= (monthlyBreakEvenSales || 0)
          ? 'above'
          : 'below';

  // 5. Today's Daily Break-Even & Live Net Profit/Loss
  const todayOrders = params.orders.filter((o) => getLocalDateKey(o.created_at) === todayIso);
  const todayReturns = params.creditNotes.filter((r) => getLocalDateKey(r.created_at) === todayIso);
  const todayExpenses = params.expenses.filter((e) => getLocalDateKey(e.expense_date) === todayIso);

  const todaySalesOrders = todayOrders.reduce(
    (s, o) => s + Math.max(0, roundMoney((Number(o.total) || 0) - (Number(o.vat_amount) || 0), dec)),
    0
  );
  const todaySalesReturns = todayReturns.reduce(
    (s, r) => s + Math.max(0, roundMoney((Number(r.total) || 0) - (Number(r.vat_amount) || 0), dec)),
    0
  );
  const todayNetSalesExVat = Math.max(0, roundMoney(todaySalesOrders - todaySalesReturns, dec));

  const todayCogs = Math.max(
    0,
    roundMoney(
      todayOrders.reduce((s, o) => s + (Number(o.total_cost) || 0), 0) -
        todayReturns.reduce((s, r) => s + (Number(r.total_cost) || 0), 0),
      dec
    )
  );
  const todayVariableExpenses = roundMoney(
    todayExpenses
      .filter((e) => getExpenseCostType(e) === 'variable')
      .reduce((s, e) => s + Math.max(0, Number(e.amount) || 0), 0),
    dec
  );
  const todayWasteCost = roundMoney(
    allWasteLogs
      .filter((w) => getLocalDateKey(w.waste_date) === todayIso)
      .reduce((s, w) => s + Math.max(0, Number(w.total_cost) || 0), 0),
    dec
  );
  const todayNetProfit = roundMoney(
    todayNetSalesExVat - todayCogs - todayVariableExpenses - todayWasteCost - dailyFixedShare,
    dec
  );

  const todayAchievedPct =
    dailyBreakEvenSales === null
      ? 0
      : dailyBreakEvenSales === 0
        ? todayNetSalesExVat > 0
          ? 100
          : 0
        : roundMoney(Math.min(999, (todayNetSalesExVat / dailyBreakEvenSales) * 100), 1);

  const todayGapToBreakEven =
    dailyBreakEvenSales !== null
      ? roundMoney(Math.max(0, dailyBreakEvenSales - todayNetSalesExVat), dec)
      : 0;
  const todaySafetyMargin =
    dailyBreakEvenSales !== null
      ? roundMoney(Math.max(0, todayNetSalesExVat - dailyBreakEvenSales), dec)
      : 0;

  const todayStatus: BreakEvenMetrics['todayStatus'] =
    effectiveFixedCosts <= 0
      ? 'no_fixed_costs'
      : !isReachable
        ? 'unreachable'
        : todayNetSalesExVat >= (dailyBreakEvenSales || 0)
          ? 'above'
          : 'below';

  return {
    monthKey,
    monthLabelAr: formatMonthLabelAr(monthKey),
    ordersCount: monthOrders.length,
    returnsCount: monthReturns.length,
    totalPiecesSold: Math.max(0, soldPieces - returnedPieces),
    avgTicketExVat:
      monthOrders.length > 0 ? roundMoney(netRevenueExVat / monthOrders.length, dec) : 0,
    grossSalesExVat,
    returnsExVat,
    netRevenueExVat,
    grossCollectionsWithVat,
    cashSalesWithVat,
    cardSalesWithVat,
    creditSalesWithVat,
    wholesaleSalesExVat,
    retailSalesExVat,
    totalCogs,
    grossProfit,
    grossMarginPct,
    fixedExpenses,
    variableExpenses,
    wasteCost,
    wasteCount,
    totalExpenses,
    fixedBreakdown,
    variableBreakdown,
    operatingNetProfit,
    netProfitMarginPct,
    outputVat,
    inputVat,
    netVatDue,
    purchasesTotal,
    purchasesUnpaid,
    breakEven: {
      monthKey,
      todayIso,
      workingDays,
      loggedFixedExpenses: fixedExpenses,
      effectiveFixedCosts,
      usedFixedOverride,
      variableExpenses,
      totalCogs,
      totalVariableCosts,
      netSalesExVat: netRevenueExVat,
      contributionMargin,
      contributionMarginRatio: cmRatio,
      contributionMarginPct,
      variableCostPct,
      cmSource,
      isReachable,
      monthlyBreakEvenSales,
      dailyBreakEvenSales,
      dailyFixedShare,
      monthlyAchievedPct,
      monthlyGapToBreakEven,
      monthlySafetyMargin,
      monthlyStatus,
      todayNetSalesExVat,
      todayCogs,
      todayVariableExpenses,
      todayWasteCost,
      todayNetProfit,
      todayAchievedPct,
      todayGapToBreakEven,
      todaySafetyMargin,
      todayStatus,
    },
  };
}

export function buildMonthlyPnlCsvRows(
  pnl: MonthlyPnlReport,
  currencyCode: Tenant['currency_code']
): { headers: string[]; rows: Array<Array<string | number>> } {
  const f = (v: number) => formatAmountNumber(v, currencyCode);
  const pct = (v: number) =>
    pnl.netRevenueExVat > 0 ? `${roundMoney((v / pnl.netRevenueExVat) * 100, 1)}%` : '0%';
  const rows: Array<Array<string | number>> = [
    ['الإيرادات', 'إجمالي المبيعات (قبل الضريبة)', f(pnl.grossSalesExVat), ''],
    ['الإيرادات', '(-) المرتجعات وإشعارات الدائن (قبل الضريبة)', f(-pnl.returnsExVat), ''],
    ['الإيرادات', 'صافي الإيرادات (Net Revenue)', f(pnl.netRevenueExVat), '100%'],
    ['التكاليف المباشرة', '(-) تكلفة البضاعة والمكونات (COGS)', f(-pnl.totalCogs), pct(pnl.totalCogs)],
    ...(pnl.wasteCost > 0
      ? [['التكاليف المباشرة', `(-) تكلفة الهالك والتالف والضيافة (${pnl.wasteCount})`, f(-pnl.wasteCost), pct(pnl.wasteCost)]]
      : []),
    ['الربح الإجمالي', 'مجمل الربح (Gross Profit)', f(pnl.grossProfit), `${pnl.grossMarginPct}%`],
    ...pnl.fixedBreakdown.map((item) => [
      'مصروفات ثابتة',
      `${item.category} (${item.count})`,
      f(-item.amount),
      pct(item.amount),
    ]),
    ['مصروفات ثابتة', 'إجمالي المصروفات الثابتة', f(-pnl.fixedExpenses), pct(pnl.fixedExpenses)],
    ...pnl.variableBreakdown.map((item) => [
      'مصروفات متغيرة',
      `${item.category} (${item.count})`,
      f(-item.amount),
      pct(item.amount),
    ]),
    ['مصروفات متغيرة', 'إجمالي المصروفات المتغيرة', f(-pnl.variableExpenses), pct(pnl.variableExpenses)],
    ['المصروفات', 'إجمالي المصروفات التشغيلية', f(-pnl.totalExpenses), pct(pnl.totalExpenses)],
    ['النتيجة النهائية', 'صافي الربح / الخسارة التشغيلية (Net Profit)', f(pnl.operatingNetProfit), `${pnl.netProfitMarginPct}%`],
    ['نقطة التعادل', 'نسبة هامش المساهمة', `${pnl.breakEven.contributionMarginPct}%`, ''],
    [
      'نقطة التعادل',
      'نقطة التعادل الشهرية (مبيعات قبل الضريبة)',
      pnl.breakEven.monthlyBreakEvenSales !== null ? f(pnl.breakEven.monthlyBreakEvenSales) : 'غير قابلة للتحقق',
      '',
    ],
    [
      'نقطة التعادل',
      `نقطة التعادل اليومية (${pnl.breakEven.workingDays} يوم عمل)`,
      pnl.breakEven.dailyBreakEvenSales !== null ? f(pnl.breakEven.dailyBreakEvenSales) : 'غير قابلة للتحقق',
      '',
    ],
    ['الضريبة (تقديري)', 'ضريبة المخرجات (المبيعات)', f(pnl.outputVat), ''],
    ['الضريبة (تقديري)', 'ضريبة المدخلات (المشتريات)', f(-pnl.inputVat), ''],
    ['الضريبة (تقديري)', 'صافي الضريبة المستحقة', f(pnl.netVatDue), ''],
  ];

  const curr = getCurrencyInfo(currencyCode);
  return {
    headers: ['القسم', 'البند', `المبلغ (${curr.symbol})`, 'النسبة من المبيعات'],
    rows,
  };
}

// ============================================================================
// REAL CASH FLOW (LIQUIDITY) ENGINE — Cash In Hand vs Paper Profit
// ============================================================================

export interface CashFlowSummary {
  monthKey: string;
  todayIso: string;
  // Monthly actual cash inflows (with VAT, actual money received)
  salesCashAndCardIn: number;
  creditCollectionsIn: number;
  totalCashIn: number;
  // Monthly actual cash outflows
  purchasesPaidOut: number;
  expensesPaidOut: number;
  refundsPaidOut: number;
  totalCashOut: number;
  netCashFlow: number;
  // Today's real cash pulse
  todayCashIn: number;
  todayCashOut: number;
  todayNetCash: number;
  // Balance-sheet working capital snapshot (all-time open balances)
  totalReceivablesFromCustomers: number;
  overdueReceivablesFromCustomers: number;
  totalPayablesToSuppliers: number;
}

export function computeCashFlowSummary(params: {
  monthKey: string;
  todayIso?: string;
  orders: Order[];
  creditNotes: CreditNote[];
  expenses: Expense[];
  purchases: Purchase[];
  customers: Customer[];
  customerPayments: CustomerPayment[];
  decimals?: number;
}): CashFlowSummary {
  const dec = params.decimals ?? 2;
  const monthKey = /^\d{4}-\d{2}$/.test(params.monthKey)
    ? params.monthKey
    : toLocalDateIso().slice(0, 7);
  const todayIso =
    params.todayIso && /^\d{4}-\d{2}-\d{2}$/.test(params.todayIso)
      ? params.todayIso
      : toLocalDateIso();

  const orderPaidNow = (o: Order): number => {
    if (o.payment_method === 'credit') {
      return roundMoney((Number(o.cash_paid) || 0) + (Number(o.card_paid) || 0), dec);
    }
    if (o.payment_method === 'split') {
      return roundMoney((Number(o.cash_paid) || 0) + (Number(o.card_paid) || 0), dec);
    }
    return roundMoney(Math.max(0, Number(o.total) || 0), dec);
  };

  let salesCashAndCardIn = 0;
  let todayCashIn = 0;
  for (const o of params.orders) {
    const d = getLocalDateKey(o.created_at);
    const paid = orderPaidNow(o);
    if (d.slice(0, 7) === monthKey) {
      salesCashAndCardIn = roundMoney(salesCashAndCardIn + paid, dec);
    }
    if (d === todayIso) {
      todayCashIn = roundMoney(todayCashIn + paid, dec);
    }
  }

  let creditCollectionsIn = 0;
  for (const cp of params.customerPayments) {
    const d = getLocalDateKey(cp.payment_date || cp.created_at);
    const amt = Math.max(0, Number(cp.amount) || 0);
    if (d.slice(0, 7) === monthKey) {
      creditCollectionsIn = roundMoney(creditCollectionsIn + amt, dec);
    }
    if (d === todayIso) {
      todayCashIn = roundMoney(todayCashIn + amt, dec);
    }
  }

  let purchasesPaidOut = 0;
  let todayCashOut = 0;
  for (const p of params.purchases) {
    const payments = Array.isArray(p.payments) ? p.payments : [];
    if (payments.length > 0) {
      for (const pay of payments) {
        const d = getLocalDateKey(pay.date || p.purchase_date);
        const amt = Math.max(0, Number(pay.amount) || 0);
        if (d.slice(0, 7) === monthKey) {
          purchasesPaidOut = roundMoney(purchasesPaidOut + amt, dec);
        }
        if (d === todayIso) {
          todayCashOut = roundMoney(todayCashOut + amt, dec);
        }
      }
    } else if ((Number(p.paid_amount) || 0) > 0) {
      const d = getLocalDateKey(p.purchase_date);
      const amt = Math.max(0, Number(p.paid_amount) || 0);
      if (d.slice(0, 7) === monthKey) {
        purchasesPaidOut = roundMoney(purchasesPaidOut + amt, dec);
      }
      if (d === todayIso) {
        todayCashOut = roundMoney(todayCashOut + amt, dec);
      }
    }
  }

  let expensesPaidOut = 0;
  for (const e of params.expenses) {
    const d = getLocalDateKey(e.expense_date);
    const amt = Math.max(0, Number(e.amount) || 0);
    if (d.slice(0, 7) === monthKey) {
      expensesPaidOut = roundMoney(expensesPaidOut + amt, dec);
    }
    if (d === todayIso) {
      todayCashOut = roundMoney(todayCashOut + amt, dec);
    }
  }

  let refundsPaidOut = 0;
  for (const r of params.creditNotes) {
    const d = getLocalDateKey(r.created_at);
    const amt = Math.max(0, Number(r.total) || 0);
    if (d.slice(0, 7) === monthKey) {
      refundsPaidOut = roundMoney(refundsPaidOut + amt, dec);
    }
    if (d === todayIso) {
      todayCashOut = roundMoney(todayCashOut + amt, dec);
    }
  }

  let totalReceivablesFromCustomers = 0;
  let overdueReceivablesFromCustomers = 0;
  for (const cust of params.customers) {
    const summary = computeCustomerBalanceSummary({
      customer: cust,
      orders: params.orders,
      creditNotes: params.creditNotes,
      payments: params.customerPayments,
      decimals: dec,
      todayIso,
    });
    if (summary.currentBalance > 0) {
      totalReceivablesFromCustomers = roundMoney(
        totalReceivablesFromCustomers + summary.currentBalance,
        dec
      );
    }
    if (summary.overdueAmount > 0) {
      overdueReceivablesFromCustomers = roundMoney(
        overdueReceivablesFromCustomers + summary.overdueAmount,
        dec
      );
    }
  }

  const totalPayablesToSuppliers = roundMoney(
    params.purchases.reduce((s, p) => s + Math.max(0, Number(p.remaining_amount) || 0), 0),
    dec
  );

  const totalCashIn = roundMoney(salesCashAndCardIn + creditCollectionsIn, dec);
  const totalCashOut = roundMoney(purchasesPaidOut + expensesPaidOut + refundsPaidOut, dec);

  return {
    monthKey,
    todayIso,
    salesCashAndCardIn,
    creditCollectionsIn,
    totalCashIn,
    purchasesPaidOut,
    expensesPaidOut,
    refundsPaidOut,
    totalCashOut,
    netCashFlow: roundMoney(totalCashIn - totalCashOut, dec),
    todayCashIn,
    todayCashOut,
    todayNetCash: roundMoney(todayCashIn - todayCashOut, dec),
    totalReceivablesFromCustomers,
    overdueReceivablesFromCustomers,
    totalPayablesToSuppliers,
  };
}

// ============================================================================
// PRODUCT PROFITABILITY & MENU ENGINEERING ENGINE
// ============================================================================

export type ProductProfitClass = 'star' | 'plowhorse' | 'puzzle' | 'dog' | 'loss';

export interface ProductProfitabilityItem {
  productId: string;
  nameAr: string;
  emoji: string;
  qtySold: number;
  revenue: number;
  totalCost: number;
  grossProfit: number;
  marginPct: number;
  classification: ProductProfitClass;
  classificationLabel: string;
}

export function computeProductProfitabilityReport(params: {
  monthKey: string;
  orders: Order[];
  creditNotes: CreditNote[];
  products: Product[];
  decimals?: number;
}): ProductProfitabilityItem[] {
  const dec = params.decimals ?? 2;
  const prodMap = new Map(params.products.map((p) => [p.id, p]));
  const acc = new Map<
    string,
    { productId: string; nameAr: string; emoji: string; qtySold: number; revenue: number; totalCost: number }
  >();

  const monthOrders = params.orders.filter(
    (o) => getLocalDateKey(o.created_at).slice(0, 7) === params.monthKey
  );
  const monthReturns = params.creditNotes.filter(
    (r) => getLocalDateKey(r.created_at).slice(0, 7) === params.monthKey
  );

  for (const o of monthOrders) {
    for (const it of o.items || []) {
      const pid = it.product_id || it.name_ar;
      const qty = Math.max(0, Number(it.qty) || 0);
      const rev = roundMoney(qty * Math.max(0, Number(it.unit_price) || 0), dec);
      const cost = roundMoney(qty * Math.max(0, Number(it.unit_cost) || 0), dec);
      const prev = acc.get(pid) || {
        productId: pid,
        nameAr: prodMap.get(pid)?.name_ar || it.name_ar,
        emoji: prodMap.get(pid)?.emoji || it.emoji || '🧁',
        qtySold: 0,
        revenue: 0,
        totalCost: 0,
      };
      prev.qtySold = Number((prev.qtySold + qty).toFixed(3));
      prev.revenue = roundMoney(prev.revenue + rev, dec);
      prev.totalCost = roundMoney(prev.totalCost + cost, dec);
      acc.set(pid, prev);
    }
  }

  for (const r of monthReturns) {
    for (const it of r.items || []) {
      const pid = it.product_id || it.name_ar;
      const prev = acc.get(pid);
      if (!prev) continue;
      const qty = Math.max(0, Number(it.qty) || 0);
      prev.qtySold = Math.max(0, Number((prev.qtySold - qty).toFixed(3)));
      prev.revenue = Math.max(0, roundMoney(prev.revenue - qty * (Number(it.unit_price) || 0), dec));
      prev.totalCost = Math.max(0, roundMoney(prev.totalCost - qty * (Number(it.unit_cost) || 0), dec));
    }
  }

  const rows = Array.from(acc.values()).filter((x) => x.qtySold > 0 || x.revenue > 0);
  if (rows.length === 0) return [];

  const avgQty = rows.reduce((s, r) => s + r.qtySold, 0) / rows.length;
  const avgMarginPct =
    rows.reduce((s, r) => s + (r.revenue > 0 ? ((r.revenue - r.totalCost) / r.revenue) * 100 : 0), 0) /
    rows.length;

  return rows
    .map((r) => {
      const grossProfit = roundMoney(r.revenue - r.totalCost, dec);
      const marginPct = r.revenue > 0 ? roundMoney((grossProfit / r.revenue) * 100, 1) : 0;
      let classification: ProductProfitClass;
      let classificationLabel: string;
      if (marginPct <= 0) {
        classification = 'loss';
        classificationLabel = '🚨 خاسر (ارفع السعر)';
      } else if (r.qtySold >= avgQty && marginPct >= avgMarginPct) {
        classification = 'star';
        classificationLabel = '🌟 صنف ذهبي';
      } else if (r.qtySold >= avgQty && marginPct < avgMarginPct) {
        classification = 'plowhorse';
        classificationLabel = '⚠️ مبيع عالٍ وهامش ضعيف';
      } else if (r.qtySold < avgQty && marginPct >= avgMarginPct) {
        classification = 'puzzle';
        classificationLabel = '💎 هامش ممتاز (روّج له)';
      } else {
        classification = 'dog';
        classificationLabel = '🧊 مبيع ضعيف (راكد)';
      }
      return {
        productId: r.productId,
        nameAr: r.nameAr,
        emoji: r.emoji,
        qtySold: r.qtySold,
        revenue: r.revenue,
        totalCost: r.totalCost,
        grossProfit,
        marginPct,
        classification,
        classificationLabel,
      };
    })
    .sort((a, b) => b.grossProfit - a.grossProfit);
}

// ============================================================================
// BOM COST DRIFT DETECTOR (Alerts owner when raw material inflation squeezes margins)
// ============================================================================

export interface BomCostDriftItem {
  productId: string;
  productName: string;
  sellingPrice: number;
  storedCost: number;
  newBomCost: number;
  costDelta: number;
  oldMarginPct: number;
  newMarginPct: number;
}

export function detectBomCostDrift(params: {
  products: Product[];
  productRecipes: ProductRecipe[];
  rawMaterials: RawMaterial[];
  onlyMaterialIds?: string[];
  decimals?: number;
}): BomCostDriftItem[] {
  const dec = params.decimals ?? 2;
  const filterMatSet =
    params.onlyMaterialIds && params.onlyMaterialIds.length > 0
      ? new Set(params.onlyMaterialIds)
      : null;

  const driftItems: BomCostDriftItem[] = [];
  for (const prod of params.products) {
    if (prod.box_config) continue; // Box cost follows its contents automatically
    const recipes = params.productRecipes.filter((r) => r.product_id === prod.id);
    if (recipes.length === 0) continue;
    if (filterMatSet && !recipes.some((r) => filterMatSet.has(r.material_id))) continue;

    const newBomCost = calculateRecipeBomCost(recipes, params.rawMaterials, dec);
    const storedCost = roundMoney(Math.max(0, Number(prod.cost) || 0), dec);
    const delta = roundMoney(newBomCost - storedCost, dec);
    if (Math.abs(delta) < 0.05) continue;

    const price = Math.max(0, Number(prod.price) || 0);
    const oldMarginPct = price > 0 ? roundMoney(((price - storedCost) / price) * 100, 1) : 0;
    const newMarginPct = price > 0 ? roundMoney(((price - newBomCost) / price) * 100, 1) : 0;

    driftItems.push({
      productId: prod.id,
      productName: prod.name_ar,
      sellingPrice: price,
      storedCost,
      newBomCost,
      costDelta: delta,
      oldMarginPct,
      newMarginPct,
    });
  }

  return driftItems.sort((a, b) => b.costDelta - a.costDelta);
}

// ============================================================================
// OWNER DAILY PULSE WHATSAPP SUMMARY
// ============================================================================

export function buildOwnerDailyPulseWhatsAppMessage(params: {
  tenant: Tenant;
  pnl: MonthlyPnlReport;
  cashFlow: CashFlowSummary;
}): string {
  const { tenant, pnl, cashFlow } = params;
  const be = pnl.breakEven;
  const fmt = (v: number) => formatMoney(v, tenant.currency_code, tenant.currency_symbol);
  const verdict =
    be.todayNetProfit >= 0
      ? `✅ يوم رابح: +${fmt(be.todayNetProfit)}`
      : `⚠️ يوم بخسارة تقديرية: ${fmt(be.todayNetProfit)}`;
  const beLine =
    be.dailyBreakEvenSales !== null && be.dailyBreakEvenSales > 0
      ? be.todayStatus === 'above'
        ? `🎯 التعادل اليومي: تحقق! (+${fmt(be.todaySafetyMargin)} فوق الهدف)`
        : `🎯 التعادل اليومي: متبقي ${fmt(be.todayGapToBreakEven)} (الهدف ${fmt(be.dailyBreakEvenSales)})`
      : `🎯 التعادل اليومي: لم تُسجّل مصروفات ثابتة بعد`;

  return [
    `📊 *ملخص نبض اليوم — ${tenant.name_ar}*`,
    `📅 التاريخ: ${be.todayIso}`,
    '━━━━━━━━━━━━',
    `*${verdict}*`,
    beLine,
    `• صافي مبيعات اليوم (قبل الضريبة): ${fmt(be.todayNetSalesExVat)}`,
    `• تكلفة المكونات: ${fmt(be.todayCogs)}`,
    ...(be.todayWasteCost > 0 ? [`• 🗑️ الهالك والتالف اليوم: ${fmt(be.todayWasteCost)}`] : []),
    `• نصيب اليوم من الثابتة: ${fmt(be.dailyFixedShare)} • متغيرة اليوم: ${fmt(be.todayVariableExpenses)}`,
    '━━━━━━━━━━━━',
    `💵 *السيولة اليوم:* داخل ${fmt(cashFlow.todayCashIn)} | خارج ${fmt(cashFlow.todayCashOut)} | الصافي ${fmt(cashFlow.todayNetCash)}`,
    `📈 *الشهر حتى الآن (${pnl.monthLabelAr}):* صافي الربح ${fmt(pnl.operatingNetProfit)} (${pnl.netProfitMarginPct}%)`,
    ...(cashFlow.overdueReceivablesFromCustomers > 0
      ? [`⚠️ ذمم آجل متأخرة عند العملاء: ${fmt(cashFlow.overdueReceivablesFromCustomers)}`]
      : []),
  ].join('\n');
}
