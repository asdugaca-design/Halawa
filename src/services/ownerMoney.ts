import type {
  Branch,
  CreditNote,
  Customer,
  CustomerPayment,
  Expense,
  Order,
  Product,
  ProductRecipe,
  Purchase,
  RawMaterial,
  Shift,
  Supplier,
  WasteLog,
} from '../contracts/types';
import { getCardAmount, isComputedCardFee } from './cardFees';
import { addDaysIso, getOrderCreditPortion } from './creditLedger';
import { detectBomCostDrift } from './financialAnalysis';
import { toLocalDateIso } from './formatters';
import { computeManagementKpis, computeShiftMetrics, roundMoney } from './mathEngine';
import { doesPurchaseBelongToSupplier, getEffectivePurchaseDueDate } from './supplierLedger';
import {
  computePayablesAging,
  computeReceivablesAging,
  computeVatSummary,
  type PartyAgingRow,
} from './workshopAccounting';

/**
 * Owner money view: where the money is, why profit differs from cash, and what to act on first.
 * Pure functions over tenant-wide records (all branches), so the UI holds no accounting logic.
 */
export interface OwnerMoneyData {
  branches: Branch[];
  orders: Order[];
  creditNotes: CreditNote[];
  customers: Customer[];
  customerPayments: CustomerPayment[];
  suppliers: Supplier[];
  purchases: Purchase[];
  expenses: Expense[];
  wasteLogs: WasteLog[];
  shifts: Shift[];
  rawMaterials: RawMaterial[];
  products: Product[];
  productRecipes: ProductRecipe[];
}

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

export function dayKey(value: string | null | undefined): string {
  const s = String(value || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  if (!s) return '';
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? s.slice(0, 10) : toLocalDateIso(d);
}

function shiftDay(iso: string, days: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  return toLocalDateIso(new Date(y, m - 1, d + days));
}

// ---------------------------------------------------------------------------
// 1) Cash movement and the profit → cash bridge
// ---------------------------------------------------------------------------

function paidAtSale(o: Order, dec: number): number {
  if (o.payment_method === 'credit' || o.payment_method === 'split') {
    return roundMoney(num(o.cash_paid) + num(o.card_paid), dec);
  }
  return roundMoney(Math.max(0, num(o.total)), dec);
}

/** Returns on credit invoices cancel the customer's debt first; only the rest is money handed back. */
export function refundCashByNote(orders: Order[], creditNotes: CreditNote[], dec: number): Map<string, number> {
  const debtLeft = new Map<string, number>();
  for (const o of orders) {
    const credit = getOrderCreditPortion(o, dec);
    if (credit > 0) debtLeft.set(o.id, credit);
  }
  const out = new Map<string, number>();
  for (const cn of [...creditNotes].sort((a, b) => a.created_at.localeCompare(b.created_at))) {
    const total = Math.max(0, num(cn.total));
    const left = debtLeft.get(cn.original_order_id) || 0;
    const cancelled = Math.min(left, total);
    if (cancelled > 0) debtLeft.set(cn.original_order_id, roundMoney(left - cancelled, dec));
    out.set(cn.id, roundMoney(total - cancelled, dec));
  }
  return out;
}

export interface CashMovementSummary {
  salesIn: number;
  collectionsIn: number;
  suppliersOut: number;
  expensesOut: number;
  refundsOut: number;
  net: number;
  /** Card sales and card collections before fees */
  cardGross: number;
  transfersIn: number;
  /** Computed card fees, already included in expensesOut */
  cardFees: number;
  /** Card (after fees and refunds) and transfer money that should have reached the bank */
  bankIn: number;
}

export function computeCashMovement(
  data: Pick<OwnerMoneyData, 'orders' | 'creditNotes' | 'customerPayments' | 'purchases' | 'expenses'>,
  inPeriod: (date: string) => boolean,
  dec = 2
): CashMovementSummary {
  let salesIn = 0;
  let collectionsIn = 0;
  let suppliersOut = 0;
  let expensesOut = 0;
  let refundsOut = 0;
  let bankIn = 0;
  let cardGross = 0;
  let transfersIn = 0;
  let cardFees = 0;

  for (const o of data.orders) {
    if (!inPeriod(dayKey(o.created_at))) continue;
    salesIn += paidAtSale(o, dec);
    const card = getCardAmount(o);
    cardGross += card;
    bankIn += card;
  }
  for (const p of data.customerPayments) {
    if (!inPeriod(dayKey(p.payment_date || p.created_at))) continue;
    const amt = Math.max(0, num(p.amount));
    collectionsIn += amt;
    if (p.method !== 'cash') bankIn += amt;
    if (p.method === 'card') cardGross += amt;
    if (p.method === 'transfer') transfersIn += amt;
  }
  for (const p of data.purchases) {
    const payments = Array.isArray(p.payments) ? p.payments : [];
    if (payments.length > 0) {
      for (const pay of payments) {
        if (inPeriod(dayKey(pay.date || p.purchase_date))) suppliersOut += Math.max(0, num(pay.amount));
      }
    } else if (num(p.paid_amount) > 0 && inPeriod(dayKey(p.purchase_date))) {
      suppliersOut += num(p.paid_amount);
    }
  }
  for (const e of data.expenses) {
    if (!inPeriod(dayKey(e.expense_date))) continue;
    const amt = Math.max(0, num(e.amount));
    expensesOut += amt;
    if (isComputedCardFee(e)) {
      cardFees += amt;
      bankIn -= amt;
    }
  }
  const refundCash = refundCashByNote(data.orders, data.creditNotes, dec);
  for (const cn of data.creditNotes) {
    if (!inPeriod(dayKey(cn.created_at))) continue;
    const cash = refundCash.get(cn.id) || 0;
    refundsOut += cash;
    if (cn.refund_method === 'card') bankIn -= cash;
  }

  const r = (v: number) => roundMoney(v, dec);
  return {
    salesIn: r(salesIn),
    collectionsIn: r(collectionsIn),
    suppliersOut: r(suppliersOut),
    expensesOut: r(expensesOut),
    refundsOut: r(refundsOut),
    net: r(salesIn + collectionsIn - suppliersOut - expensesOut - refundsOut),
    cardGross: r(cardGross),
    transfersIn: r(transfersIn),
    cardFees: r(cardFees),
    bankIn: r(bankIn),
  };
}

export type BridgeKey = 'newDebt' | 'collections' | 'vat' | 'stock';

export interface ProfitCashBridge {
  profit: number;
  cash: CashMovementSummary;
  /** Signed effect of each reason on cash; profit + all effects = cash.net */
  steps: Array<{ key: BridgeKey; effect: number }>;
}

export function computeProfitCashBridge(
  data: OwnerMoneyData,
  inPeriod: (date: string) => boolean,
  dec = 2
): ProfitCashBridge {
  const orders = data.orders.filter((o) => inPeriod(dayKey(o.created_at)));
  const returns = data.creditNotes.filter((c) => inPeriod(dayKey(c.created_at)));
  const kpis = computeManagementKpis({
    orders,
    creditNotes: returns,
    expenses: data.expenses.filter((e) => inPeriod(dayKey(e.expense_date))),
    wasteLogs: data.wasteLogs.filter((w) => inPeriod(dayKey(w.waste_date))),
    purchasesInPeriod: [],
    decimals: dec,
  });
  const cash = computeCashMovement(data, inPeriod, dec);
  const soldTotal = orders.reduce((s, o) => s + Math.max(0, num(o.total)), 0);
  const returnedTotal = returns.reduce((s, c) => s + Math.max(0, num(c.total)), 0);

  const newDebt = roundMoney(soldTotal - cash.salesIn - (returnedTotal - cash.refundsOut), dec);
  const collections = cash.collectionsIn;
  const vat = kpis.outputVat;
  // The rest is goods: cost of what was sold or wasted, minus what was actually paid to suppliers.
  const stock = roundMoney(cash.net - kpis.netProfit + newDebt - collections - vat, dec);

  return {
    profit: kpis.netProfit,
    cash,
    steps: [
      { key: 'newDebt', effect: roundMoney(-newDebt, dec) },
      { key: 'collections', effect: collections },
      { key: 'vat', effect: vat },
      { key: 'stock', effect: stock },
    ],
  };
}

// ---------------------------------------------------------------------------
// 2) Where the money is right now
// ---------------------------------------------------------------------------

export interface DrawerRow {
  branchId: string;
  branchName: string;
  amount: number;
  /** live: open shift (expected cash); counted: last closing count; none: no shift yet */
  basis: 'live' | 'counted' | 'none';
  at: string | null;
}

export interface MoneyPosition {
  drawers: DrawerRow[];
  drawerTotal: number;
  bank: number | null;
  receivables: number;
  receivablesOverdue: number;
  stock: number;
  payables: number;
  payablesOverdue: number;
  vatHeld: number;
  net: number;
}

function quarterStart(todayIso: string): string {
  const m = Number(todayIso.slice(5, 7));
  const start = Math.floor((m - 1) / 3) * 3 + 1;
  return `${todayIso.slice(0, 4)}-${String(start).padStart(2, '0')}-01`;
}

export function computeMoneyPosition(
  data: OwnerMoneyData,
  opts: { todayIso: string; bank: number | null; chargesVat: boolean; dec?: number }
): MoneyPosition {
  const dec = opts.dec ?? 2;
  const drawers: DrawerRow[] = data.branches
    .filter((b) => b.active !== false)
    .map((b) => {
      const mine = data.shifts.filter((s) => s.branch_id === b.id);
      const open = mine.filter((s) => s.status === 'open');
      if (open.length > 0) {
        const amount = open.reduce(
          (sum, s) =>
            sum +
            computeShiftMetrics(s, data.orders, data.creditNotes, dec, data.customerPayments).expected_cash,
          0
        );
        return { branchId: b.id, branchName: b.name, amount: roundMoney(amount, dec), basis: 'live', at: null };
      }
      const last = mine
        .filter((s) => s.status === 'closed')
        .sort((x, y) => String(y.closed_at || '').localeCompare(String(x.closed_at || '')))[0];
      if (!last) return { branchId: b.id, branchName: b.name, amount: 0, basis: 'none', at: null };
      return {
        branchId: b.id,
        branchName: b.name,
        amount: roundMoney(num(last.actual_cash ?? last.expected_cash), dec),
        basis: 'counted',
        at: last.closed_at,
      };
    });
  const drawerTotal = roundMoney(drawers.reduce((s, d) => s + d.amount, 0), dec);

  const ar = computeReceivablesAging({
    customers: data.customers,
    orders: data.orders,
    creditNotes: data.creditNotes,
    payments: data.customerPayments,
    decimals: dec,
    todayIso: opts.todayIso,
  }).totals;
  const ap = computePayablesAging({
    suppliers: data.suppliers,
    purchases: data.purchases,
    decimals: dec,
    todayIso: opts.todayIso,
  }).totals;
  // Purchases typed without a saved supplier still have to be paid
  const orphanDue = data.purchases
    .filter((p) => num(p.remaining_amount) > 0 && !data.suppliers.some((s) => doesPurchaseBelongToSupplier(p, s)))
    .reduce((s, p) => s + num(p.remaining_amount), 0);

  const stock = roundMoney(
    data.rawMaterials.reduce((s, m) => s + Math.max(0, num(m.current_stock)) * Math.max(0, num(m.unit_cost)), 0),
    dec
  );
  const vatHeld = opts.chargesVat
    ? Math.max(
        0,
        computeVatSummary({
          orders: data.orders,
          creditNotes: data.creditNotes,
          purchases: data.purchases,
          fromDate: quarterStart(opts.todayIso),
          toDate: opts.todayIso,
          decimals: dec,
        }).netVatDue
      )
    : 0;
  const payables = roundMoney(ap.totalDue + orphanDue, dec);

  return {
    drawers,
    drawerTotal,
    bank: opts.bank,
    receivables: ar.totalDue,
    receivablesOverdue: ar.totalOverdue,
    stock,
    payables,
    payablesOverdue: ap.totalOverdue,
    vatHeld,
    net: roundMoney(drawerTotal + (opts.bank ?? 0) + ar.totalDue + stock - payables - vatHeld, dec),
  };
}

// ---------------------------------------------------------------------------
// 3) Decisions, ranked by urgency then by amount
// ---------------------------------------------------------------------------

export type DecisionTone = 'now' | 'plan' | 'review';

export type MoneyDecision = { tone: DecisionTone; amount: number } & (
  | { kind: 'collect'; party: PartyAgingRow; oldest: '1-30' | '31-60' | '60+' }
  | { kind: 'paySuppliers'; overdue: number; available: number; names: string[]; bankKnown: boolean }
  | { kind: 'sellingAtLoss'; productId: string; name: string; qty: number; avgNet: number; unitCost: number }
  | { kind: 'costRose'; count: number; names: string[] }
  | { kind: 'frozenStock'; items: Array<{ name: string; value: number; unused: boolean }> }
  | { kind: 'waste'; topName: string; topCost: number; pctOfSales: number }
  | { kind: 'discounts'; cashier: string; rate: number; othersRate: number }
  | { kind: 'drawerShort'; person: string; shifts: number }
  | { kind: 'drawerOut'; count: number; topReason: string }
  | { kind: 'missingCost'; count: number; names: string[] }
  | { kind: 'cardFeesUnset' }
  | { kind: 'daysToClose'; unclosed: number; changed: number; dates: string[] }
);

const WINDOW_DAYS = 30;
const STOCK_COVER_DAYS = 60;

export function computeMoneyDecisions(
  data: OwnerMoneyData,
  opts: { todayIso: string; position: MoneyPosition; cardFeesSet?: boolean; dec?: number }
): MoneyDecision[] {
  const dec = opts.dec ?? 2;
  const r = (v: number) => roundMoney(v, dec);
  const { todayIso, position } = opts;
  const from = shiftDay(todayIso, -(WINDOW_DAYS - 1));
  const recent = (d: string) => d >= from && d <= todayIso;
  const out: MoneyDecision[] = [];

  const orders = data.orders.filter((o) => recent(dayKey(o.created_at)));
  const returns = data.creditNotes.filter((c) => recent(dayKey(c.created_at)));

  // Card sales look fully received until the bank's fee is known
  if (opts.cardFeesSet === false) {
    const card = r(orders.reduce((s, o) => s + getCardAmount(o), 0));
    if (card > 0) out.push({ kind: 'cardFeesUnset', tone: 'now', amount: card });
  }

  // Collect overdue debts
  const ar = computeReceivablesAging({
    customers: data.customers,
    orders: data.orders,
    creditNotes: data.creditNotes,
    payments: data.customerPayments,
    decimals: dec,
    todayIso,
  });
  for (const row of ar.rows.filter((x) => x.totalOverdue > 0).slice(0, 3)) {
    out.push({
      kind: 'collect',
      tone: 'now',
      amount: row.totalOverdue,
      party: row,
      oldest: row.d61_plus > 0 ? '60+' : row.d31_60 > 0 ? '31-60' : '1-30',
    });
  }

  // Supplier payments due within a week
  const weekEnd = addDaysIso(todayIso, 7);
  const dueBySupplier = new Map<string, number>();
  let overdueToSuppliers = 0;
  for (const p of data.purchases) {
    const left = num(p.remaining_amount);
    if (left <= 0) continue;
    const sup = data.suppliers.find((s) => doesPurchaseBelongToSupplier(p, s)) || null;
    const due = getEffectivePurchaseDueDate(p, sup);
    if (!due || due > weekEnd) continue;
    const name = sup?.name || p.supplier_name || 'مورد غير محدد';
    dueBySupplier.set(name, (dueBySupplier.get(name) || 0) + left);
    if (due < todayIso) overdueToSuppliers += left;
  }
  const dueSoon = r([...dueBySupplier.values()].reduce((s, v) => s + v, 0));
  if (dueSoon > 0) {
    const available = r(position.drawerTotal + (position.bank ?? 0));
    out.push({
      kind: 'paySuppliers',
      tone: overdueToSuppliers > 0 || available < dueSoon ? 'now' : 'plan',
      amount: dueSoon,
      overdue: r(overdueToSuppliers),
      available,
      bankKnown: position.bank !== null,
      names: [...dueBySupplier.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([n]) => n),
    });
  }

  const netSales = Math.max(
    0,
    orders.reduce((s, o) => s + num(o.total) - num(o.vat_amount), 0) -
      returns.reduce((s, c) => s + num(c.total) - num(c.vat_amount), 0)
  );

  // Net revenue and cost per product after discounts, VAT, and returns
  const perProduct = new Map<string, { name: string; qty: number; net: number; cost: number }>();
  const addLines = (
    doc: { items?: Array<{ product_id: string; name_ar: string; qty: number; unit_price: number; unit_cost: number }>; total: number; vat_amount: number },
    sign: 1 | -1
  ) => {
    const lines = doc.items || [];
    const listTotal = lines.reduce((s, it) => s + num(it.unit_price) * num(it.qty), 0);
    const ratio = listTotal > 0 ? Math.max(0, num(doc.total) - num(doc.vat_amount)) / listTotal : 0;
    for (const it of lines) {
      const key = it.product_id || it.name_ar;
      const row = perProduct.get(key) || { name: it.name_ar, qty: 0, net: 0, cost: 0 };
      row.qty += sign * num(it.qty);
      row.net += sign * num(it.unit_price) * num(it.qty) * ratio;
      row.cost += sign * num(it.unit_cost) * num(it.qty);
      perProduct.set(key, row);
    }
  };
  orders.forEach((o) => addLines(o, 1));
  returns.forEach((c) => addLines(c, -1));

  const missingCost: Array<{ name: string; net: number }> = [];
  for (const [productId, p] of perProduct) {
    if (p.qty <= 0) continue;
    if (p.cost <= 0) {
      if (p.net > 0) missingCost.push({ name: p.name, net: p.net });
      continue;
    }
    const loss = r(p.cost - p.net);
    if (loss > 0) {
      out.push({
        kind: 'sellingAtLoss',
        tone: loss >= netSales * 0.01 ? 'now' : 'plan',
        amount: loss,
        productId,
        name: p.name,
        qty: roundMoney(p.qty, 3),
        avgNet: r(p.net / p.qty),
        unitCost: r(p.cost / p.qty),
      });
    }
  }
  if (missingCost.length > 0) {
    missingCost.sort((a, b) => b.net - a.net);
    out.push({
      kind: 'missingCost',
      tone: 'review',
      amount: r(missingCost.reduce((s, m) => s + m.net, 0)),
      count: missingCost.length,
      names: missingCost.slice(0, 3).map((m) => m.name),
    });
  }

  // Ingredients got more expensive but product costs still use the old figure
  const drift = detectBomCostDrift({
    products: data.products,
    productRecipes: data.productRecipes,
    rawMaterials: data.rawMaterials,
    decimals: dec,
  })
    .map((d) => ({ name: d.productName, extra: d.costDelta * Math.max(0, perProduct.get(d.productId)?.qty || 0) }))
    .filter((d) => d.extra > 0)
    .sort((a, b) => b.extra - a.extra);
  if (drift.length > 0) {
    out.push({
      kind: 'costRose',
      tone: 'plan',
      amount: r(drift.reduce((s, d) => s + d.extra, 0)),
      count: drift.length,
      names: drift.slice(0, 3).map((d) => d.name),
    });
  }

  // Money frozen in ingredients. Judged only with two weeks of sales history, and only for
  // ingredients linked to a recipe, because usage of the others is unknown.
  const firstSale = data.orders.reduce((min, o) => {
    const d = dayKey(o.created_at);
    return !min || d < min ? d : min;
  }, '');
  if (firstSale && firstSale <= shiftDay(todayIso, -14)) {
    const historyFrom = firstSale > from ? firstSale : from;
    const historyDays = Math.max(
      14,
      Math.round((Date.parse(`${todayIso}T00:00:00Z`) - Date.parse(`${historyFrom}T00:00:00Z`)) / 86_400_000) + 1
    );
    const materialById = new Map(data.rawMaterials.map((m) => [m.id, m]));
    const nameKey = (n: string) => n.trim().toLowerCase();
    // Usage is pooled by ingredient name because each branch keeps its own copy of the material
    const usage = new Map<string, number>();
    const linked = new Set<string>();
    for (const rec of data.productRecipes) {
      const mat = materialById.get(rec.material_id);
      if (!mat) continue;
      const key = nameKey(mat.name);
      linked.add(key);
      usage.set(key, (usage.get(key) || 0) + Math.max(0, perProduct.get(rec.product_id)?.qty || 0) * num(rec.qty_per_unit));
    }
    const pooled = new Map<string, { name: string; qty: number; value: number }>();
    for (const m of data.rawMaterials) {
      const key = nameKey(m.name);
      const qty = Math.max(0, num(m.current_stock));
      if (!linked.has(key) || qty <= 0) continue;
      const row = pooled.get(key) || { name: m.name, qty: 0, value: 0 };
      row.qty += qty;
      row.value += qty * Math.max(0, num(m.unit_cost));
      pooled.set(key, row);
    }
    const frozen = [...pooled.entries()]
      .map(([key, row]) => {
        const used = usage.get(key) || 0;
        const need = (used / historyDays) * STOCK_COVER_DAYS;
        const excess = Math.max(0, row.qty - need);
        return { name: row.name, value: r((excess / row.qty) * row.value), unused: used <= 0 };
      })
      .filter((x) => x.value > 0)
      .sort((a, b) => b.value - a.value);
    if (frozen.length > 0) {
      out.push({
        kind: 'frozenStock',
        tone: 'plan',
        amount: r(frozen.reduce((s, x) => s + x.value, 0)),
        items: frozen.slice(0, 3),
      });
    }
  }

  // Waste worth acting on: 2% of sales or more
  const wasteByItem = new Map<string, number>();
  for (const w of data.wasteLogs) {
    if (recent(dayKey(w.waste_date))) {
      wasteByItem.set(w.item_name, (wasteByItem.get(w.item_name) || 0) + Math.max(0, num(w.total_cost)));
    }
  }
  const wasteTotal = r([...wasteByItem.values()].reduce((s, v) => s + v, 0));
  if (wasteTotal > 0 && wasteTotal >= netSales * 0.02) {
    const [topName, topCost] = [...wasteByItem.entries()].sort((a, b) => b[1] - a[1])[0];
    out.push({
      kind: 'waste',
      tone: 'plan',
      amount: wasteTotal,
      topName,
      topCost: r(topCost),
      pctOfSales: netSales > 0 ? roundMoney((wasteTotal / netSales) * 100, 1) : 100,
    });
  }

  // Cashiers whose discount rate is far above their colleagues'
  const byCashier = new Map<string, { gross: number; discount: number; count: number }>();
  for (const o of orders) {
    const name = o.cashier_name || 'غير محدد';
    const row = byCashier.get(name) || { gross: 0, discount: 0, count: 0 };
    row.gross += num(o.subtotal);
    row.discount += Math.max(0, num(o.discount_amount));
    row.count += 1;
    byCashier.set(name, row);
  }
  const all = [...byCashier.values()].reduce(
    (s, c) => ({ gross: s.gross + c.gross, discount: s.discount + c.discount }),
    { gross: 0, discount: 0 }
  );
  for (const [cashier, c] of byCashier) {
    const othersGross = all.gross - c.gross;
    if (c.count < 20 || c.gross <= 0 || othersGross <= 0) continue;
    const rate = c.discount / c.gross;
    const othersRate = (all.discount - c.discount) / othersGross;
    if (rate >= 0.05 && rate >= othersRate * 2) {
      out.push({
        kind: 'discounts',
        tone: 'review',
        amount: r(c.discount),
        cashier,
        rate: roundMoney(rate * 100, 1),
        othersRate: roundMoney(othersRate * 100, 1),
      });
    }
  }

  // Drawer shortages and withdrawals
  const shortBy = new Map<string, { amount: number; shifts: number }>();
  let outTotal = 0;
  let outCount = 0;
  const outReasons = new Map<string, number>();
  for (const s of data.shifts) {
    if (s.status === 'closed' && num(s.variance) < 0 && recent(dayKey(s.closed_at))) {
      const person = s.closed_by_name || s.opened_by_name || 'غير محدد';
      const row = shortBy.get(person) || { amount: 0, shifts: 0 };
      row.amount += Math.abs(num(s.variance));
      row.shifts += 1;
      shortBy.set(person, row);
    }
    for (const mv of s.cash_movements || []) {
      if (mv.type !== 'out' || !recent(dayKey(mv.created_at))) continue;
      outTotal += num(mv.amount);
      outCount += 1;
      const reason = mv.reason?.trim() || 'بدون سبب مكتوب';
      outReasons.set(reason, (outReasons.get(reason) || 0) + num(mv.amount));
    }
  }
  for (const [person, row] of shortBy) {
    out.push({ kind: 'drawerShort', tone: 'review', amount: r(row.amount), person, shifts: row.shifts });
  }
  if (outTotal > 0) {
    out.push({
      kind: 'drawerOut',
      tone: 'review',
      amount: r(outTotal),
      count: outCount,
      topReason: [...outReasons.entries()].sort((a, b) => b[1] - a[1])[0][0],
    });
  }

  const rank: Record<DecisionTone, number> = { now: 0, plan: 1, review: 2 };
  return out.sort((a, b) => rank[a.tone] - rank[b.tone] || b.amount - a.amount);
}

// ---------------------------------------------------------------------------
// 4) Branch comparison
// ---------------------------------------------------------------------------

export interface BranchResult {
  id: string;
  name: string;
  orders: number;
  netSales: number;
  profit: number;
  marginPct: number;
  waste: number;
  shortage: number;
}

export function compareBranches(
  data: OwnerMoneyData,
  inPeriod: (date: string) => boolean,
  dec = 2
): BranchResult[] {
  return data.branches
    .filter((b) => b.active !== false)
    .map((b) => {
      const here = <T extends { branch_id: string }>(rows: T[], date: (row: T) => string | null) =>
        rows.filter((row) => row.branch_id === b.id && inPeriod(dayKey(date(row))));
      const orders = here(data.orders, (o) => o.created_at);
      const waste = here(data.wasteLogs, (w) => w.waste_date);
      const k = computeManagementKpis({
        orders,
        creditNotes: here(data.creditNotes, (c) => c.created_at),
        expenses: here(data.expenses, (e) => e.expense_date),
        wasteLogs: waste,
        purchasesInPeriod: [],
        decimals: dec,
      });
      return {
        id: b.id,
        name: b.name,
        orders: orders.length,
        netSales: k.netSalesExVat,
        profit: k.netProfit,
        marginPct: k.profitMarginPct,
        waste: roundMoney(waste.reduce((s, w) => s + num(w.total_cost), 0), dec),
        shortage: roundMoney(
          here(data.shifts, (s) => s.closed_at)
            .filter((s) => s.status === 'closed' && num(s.variance) < 0)
            .reduce((s, x) => s + Math.abs(num(x.variance)), 0),
          dec
        ),
      };
    })
    .sort((a, b) => b.profit - a.profit);
}
