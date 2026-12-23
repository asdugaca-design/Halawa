import type {
  CreditNote,
  Expense,
  ExpenseCostType,
  Order,
  Product,
  Purchase,
  Tenant,
} from '../contracts/types';
import { getOrderCreditPortion } from './creditLedger';
import { toLocalDateIso } from './formatters';
import { formatAmountNumber, getCurrencyInfo, roundMoney } from './mathEngine';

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

  const totalExpenses = roundMoney(fixedExpenses + variableExpenses, dec);
  const operatingNetProfit = roundMoney(grossProfit - totalExpenses, dec);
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

  const totalVariableCosts = roundMoney(totalCogs + variableExpenses, dec);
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
  const todayNetProfit = roundMoney(
    todayNetSalesExVat - todayCogs - todayVariableExpenses - dailyFixedShare,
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
