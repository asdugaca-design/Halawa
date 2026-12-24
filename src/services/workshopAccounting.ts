import type {
  CreditNote,
  Customer,
  CustomerPayment,
  Expense,
  Order,
  Purchase,
  Supplier,
} from '../contracts/types';
import {
  computeCustomerBalanceSummary,
  doesOrderBelongToCustomer,
  getOrderCreditPortion,
} from './creditLedger';
import { toLocalDateIso } from './formatters';
import { refundCashByNote, roundMoney } from './mathEngine';
import {
  computeSupplierBalanceSummary,
  doesPurchaseBelongToSupplier,
  getEffectivePurchaseDueDate,
} from './supplierLedger';
import { isComputedCardFee } from './cardFees';

export interface AgingBuckets {
  current: number;
  d1_30: number;
  d31_60: number;
  d61_plus: number;
  totalDue: number;
  totalOverdue: number;
}

export interface PartyAgingRow extends AgingBuckets {
  id: string;
  name: string;
  phone: string;
  openCount: number;
  overdueCount: number;
}

export interface AgingReport {
  totals: AgingBuckets;
  rows: PartyAgingRow[];
}

export interface CashbookEntry {
  id: string;
  date: string;
  sortKey: string;
  direction: 'in' | 'out';
  kind: 'sale' | 'customer_collection' | 'refund' | 'supplier_payment' | 'expense';
  kindLabel: string;
  ref: string;
  party: string;
  method: 'cash' | 'card' | 'transfer' | 'mixed';
  amount: number;
  note?: string;
}

export interface UnifiedCashbookSummary {
  entries: CashbookEntry[];
  totalInflow: number;
  totalOutflow: number;
  netCashflow: number;
  byMethod: {
    cashIn: number;
    cardIn: number;
    transferIn: number;
    cashOut: number;
    cardOut: number;
    transferOut: number;
  };
}

export interface VatSettlementSummary {
  salesVat: number;
  returnsVat: number;
  outputVat: number;
  inputVat: number;
  netVatDue: number;
}

function diffDaysBetweenIso(dueDateIso: string, todayIso: string): number {
  const [y1, m1, d1] = dueDateIso.split('-').map(Number);
  const [y2, m2, d2] = todayIso.split('-').map(Number);
  const t1 = Date.UTC(y1 || 2000, (m1 || 1) - 1, d1 || 1);
  const t2 = Date.UTC(y2 || 2000, (m2 || 1) - 1, d2 || 1);
  return Math.floor((t2 - t1) / 86_400_000);
}

function dateOnly(iso: string): string {
  const s = String(iso || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  if (!s) return '';
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return s.slice(0, 10);
  return toLocalDateIso(d);
}

/**
 * Pure AR Aging Report for wholesale/credit customers (0 / 1-30 / 31-60 / 61+ days overdue).
 */
export function computeReceivablesAging(params: {
  customers: Customer[];
  orders: Order[];
  creditNotes: CreditNote[];
  payments: CustomerPayment[];
  decimals?: number;
  todayIso?: string;
}): AgingReport {
  const dec = params.decimals ?? 2;
  const todayIso = params.todayIso || toLocalDateIso();

  const rows: PartyAgingRow[] = [];
  const totals: AgingBuckets = {
    current: 0,
    d1_30: 0,
    d31_60: 0,
    d61_plus: 0,
    totalDue: 0,
    totalOverdue: 0,
  };

  // Most invoices are paid on the spot; only the credit ones matter to any customer below
  const creditInvoices = params.orders.filter((o) => getOrderCreditPortion(o, dec) > 0);
  const returnsByOrder = new Map<string, number>();
  for (const cn of params.creditNotes) {
    returnsByOrder.set(
      cn.original_order_id,
      roundMoney((returnsByOrder.get(cn.original_order_id) || 0) + (Number(cn.total) || 0), dec)
    );
  }

  for (const cust of params.customers) {
    const summary = computeCustomerBalanceSummary({
      customer: cust,
      orders: creditInvoices,
      creditNotes: params.creditNotes,
      payments: params.payments,
      decimals: dec,
      todayIso,
    });
    if (summary.currentBalance <= 0) continue;

    // FIFO bucket assignment using opening balance + credit orders
    const creditOrders = creditInvoices
      .filter((o) => doesOrderBelongToCustomer(o, cust))
      .sort((a, b) => a.created_at.localeCompare(b.created_at));
    let pool = summary.totalCollected;
    const row: PartyAgingRow = {
      id: cust.id,
      name: cust.name,
      phone: cust.phone || '',
      current: 0,
      d1_30: 0,
      d31_60: 0,
      d61_plus: 0,
      totalDue: 0,
      totalOverdue: 0,
      openCount: 0,
      overdueCount: 0,
    };

    const charges: Array<{ net: number; dueDate: string | null }> = [];
    if (summary.openingBalance > 0) {
      charges.push({ net: summary.openingBalance, dueDate: null });
    }
    for (const ord of creditOrders) {
      const credit = getOrderCreditPortion(ord, dec);
      const ret = Math.min(credit, returnsByOrder.get(ord.id) || 0);
      const net = roundMoney(Math.max(0, credit - ret), dec);
      if (net > 0) charges.push({ net, dueDate: ord.due_date || null });
    }

    for (const ch of charges) {
      const covered = Math.min(ch.net, pool);
      pool = roundMoney(Math.max(0, pool - covered), dec);
      const unpaid = roundMoney(Math.max(0, ch.net - covered), dec);
      if (unpaid <= 0) continue;

      row.openCount += 1;
      row.totalDue = roundMoney(row.totalDue + unpaid, dec);
      if (!ch.dueDate || ch.dueDate >= todayIso) {
        row.current = roundMoney(row.current + unpaid, dec);
      } else {
        const overdueDays = diffDaysBetweenIso(ch.dueDate, todayIso);
        row.overdueCount += 1;
        row.totalOverdue = roundMoney(row.totalOverdue + unpaid, dec);
        if (overdueDays <= 30) {
          row.d1_30 = roundMoney(row.d1_30 + unpaid, dec);
        } else if (overdueDays <= 60) {
          row.d31_60 = roundMoney(row.d31_60 + unpaid, dec);
        } else {
          row.d61_plus = roundMoney(row.d61_plus + unpaid, dec);
        }
      }
    }

    if (row.totalDue > 0) {
      rows.push(row);
      totals.current = roundMoney(totals.current + row.current, dec);
      totals.d1_30 = roundMoney(totals.d1_30 + row.d1_30, dec);
      totals.d31_60 = roundMoney(totals.d31_60 + row.d31_60, dec);
      totals.d61_plus = roundMoney(totals.d61_plus + row.d61_plus, dec);
      totals.totalDue = roundMoney(totals.totalDue + row.totalDue, dec);
      totals.totalOverdue = roundMoney(totals.totalOverdue + row.totalOverdue, dec);
    }
  }

  rows.sort((a, b) => b.totalOverdue - a.totalOverdue || b.totalDue - a.totalDue);
  return { totals, rows };
}

/**
 * Pure AP Aging Report for suppliers (0 / 1-30 / 31-60 / 61+ days overdue).
 */
export function computePayablesAging(params: {
  suppliers: Supplier[];
  purchases: Purchase[];
  decimals?: number;
  todayIso?: string;
}): AgingReport {
  const dec = params.decimals ?? 2;
  const todayIso = params.todayIso || toLocalDateIso();

  const rows: PartyAgingRow[] = [];
  const totals: AgingBuckets = {
    current: 0,
    d1_30: 0,
    d31_60: 0,
    d61_plus: 0,
    totalDue: 0,
    totalOverdue: 0,
  };

  for (const sup of params.suppliers) {
    const summary = computeSupplierBalanceSummary({
      supplier: sup,
      purchases: params.purchases,
      decimals: dec,
      todayIso,
    });
    if (summary.currentBalance <= 0) continue;

    const row: PartyAgingRow = {
      id: sup.id,
      name: sup.name,
      phone: sup.phone || '',
      current: 0,
      d1_30: 0,
      d31_60: 0,
      d61_plus: 0,
      totalDue: 0,
      totalOverdue: 0,
      openCount: 0,
      overdueCount: 0,
    };

    if (summary.openingBalance > 0) {
      row.openCount += 1;
      row.current = roundMoney(row.current + summary.openingBalance, dec);
      row.totalDue = roundMoney(row.totalDue + summary.openingBalance, dec);
    }

    const supPurchases = params.purchases.filter((p) => doesPurchaseBelongToSupplier(p, sup));
    for (const p of supPurchases) {
      const rem = roundMoney(Math.max(0, Number(p.remaining_amount) || 0), dec);
      if (rem <= 0) continue;

      row.openCount += 1;
      row.totalDue = roundMoney(row.totalDue + rem, dec);
      const due = getEffectivePurchaseDueDate(p, sup);
      if (!due || due >= todayIso) {
        row.current = roundMoney(row.current + rem, dec);
      } else {
        const overdueDays = diffDaysBetweenIso(due, todayIso);
        row.overdueCount += 1;
        row.totalOverdue = roundMoney(row.totalOverdue + rem, dec);
        if (overdueDays <= 30) {
          row.d1_30 = roundMoney(row.d1_30 + rem, dec);
        } else if (overdueDays <= 60) {
          row.d31_60 = roundMoney(row.d31_60 + rem, dec);
        } else {
          row.d61_plus = roundMoney(row.d61_plus + rem, dec);
        }
      }
    }

    if (row.totalDue > 0) {
      rows.push(row);
      totals.current = roundMoney(totals.current + row.current, dec);
      totals.d1_30 = roundMoney(totals.d1_30 + row.d1_30, dec);
      totals.d31_60 = roundMoney(totals.d31_60 + row.d31_60, dec);
      totals.d61_plus = roundMoney(totals.d61_plus + row.d61_plus, dec);
      totals.totalDue = roundMoney(totals.totalDue + row.totalDue, dec);
      totals.totalOverdue = roundMoney(totals.totalOverdue + row.totalOverdue, dec);
    }
  }

  rows.sort((a, b) => b.totalOverdue - a.totalOverdue || b.totalDue - a.totalDue);
  return { totals, rows };
}

/**
 * Builds a unified cash & bank ledger combining sales, credit collections, refunds, supplier payments, and expenses.
 */
export function buildUnifiedCashbook(params: {
  orders: Order[];
  creditNotes: CreditNote[];
  customerPayments: CustomerPayment[];
  purchases: Purchase[];
  expenses: Expense[];
  fromDate?: string;
  toDate?: string;
  decimals?: number;
}): UnifiedCashbookSummary {
  const dec = params.decimals ?? 2;
  const { fromDate, toDate } = params;
  const inRange = (d: string) => {
    if (!d) return false;
    if (fromDate && d < fromDate) return false;
    if (toDate && d > toDate) return false;
    return true;
  };

  const entries: CashbookEntry[] = [];
  const byMethod = {
    cashIn: 0,
    cardIn: 0,
    transferIn: 0,
    cashOut: 0,
    cardOut: 0,
    transferOut: 0,
  };

  for (const ord of params.orders) {
    const d = dateOnly(ord.created_at);
    if (!inRange(d)) continue;
    const cashPaid = roundMoney(Math.max(0, Number(ord.cash_paid) || 0), dec);
    const cardPaid = roundMoney(Math.max(0, Number(ord.card_paid) || 0), dec);
    const paidTotal = roundMoney(cashPaid + cardPaid, dec);
    if (paidTotal <= 0) continue; // pure credit invoices are tracked in AR, not cashbook until collected!

    byMethod.cashIn = roundMoney(byMethod.cashIn + cashPaid, dec);
    byMethod.cardIn = roundMoney(byMethod.cardIn + cardPaid, dec);

    entries.push({
      id: `ord_${ord.id}`,
      date: d,
      sortKey: `${d}_1_${ord.created_at}`,
      direction: 'in',
      kind: 'sale',
      kindLabel: ord.payment_method === 'credit' ? 'دفعة مقدمة من فاتورة آجلة' : 'مبيعات فورية',
      ref: ord.invoice_number,
      party: ord.customer_name || 'عميل مباشر',
      method: cashPaid > 0 && cardPaid > 0 ? 'mixed' : cardPaid > 0 ? 'card' : 'cash',
      amount: paidTotal,
      note: ord.notes || undefined,
    });
  }

  for (const cp of params.customerPayments) {
    const d = dateOnly(cp.payment_date || cp.created_at);
    if (!inRange(d)) continue;
    const amt = roundMoney(Math.max(0, Number(cp.amount) || 0), dec);
    if (amt <= 0) continue;

    if (cp.method === 'cash') byMethod.cashIn = roundMoney(byMethod.cashIn + amt, dec);
    else if (cp.method === 'card') byMethod.cardIn = roundMoney(byMethod.cardIn + amt, dec);
    else byMethod.transferIn = roundMoney(byMethod.transferIn + amt, dec);

    entries.push({
      id: `cp_${cp.id}`,
      date: d,
      sortKey: `${d}_2_${cp.created_at}`,
      direction: 'in',
      kind: 'customer_collection',
      kindLabel: 'سند قبض (تحصيل آجل)',
      ref: cp.id.slice(0, 8).toUpperCase(),
      party: cp.customer_name,
      method: cp.method,
      amount: amt,
      note: cp.reference_note || undefined,
    });
  }

  const handedBackByNote = refundCashByNote(params.orders, params.creditNotes, dec);
  for (const cn of params.creditNotes) {
    const d = dateOnly(cn.created_at);
    if (!inRange(d)) continue;
    // Only money actually handed back; returns on unpaid credit invoices reduce AR, not the cashbook
    const amt = handedBackByNote.get(cn.id) ?? 0;
    if (amt <= 0) continue;

    if (cn.refund_method === 'card') byMethod.cardOut = roundMoney(byMethod.cardOut + amt, dec);
    else byMethod.cashOut = roundMoney(byMethod.cashOut + amt, dec);
    entries.push({
      id: `cn_${cn.id}`,
      date: d,
      sortKey: `${d}_3_${cn.created_at}`,
      direction: 'out',
      kind: 'refund',
      kindLabel: 'مرتجع / إشعار دائن',
      ref: cn.credit_note_number,
      party: cn.reason || 'مرتجع مبيعات',
      method: cn.refund_method === 'card' ? 'card' : 'cash',
      amount: amt,
    });
  }

  for (const p of params.purchases) {
    for (const pay of p.payments || []) {
      const d = dateOnly(pay.date || p.purchase_date);
      if (!inRange(d)) continue;
      const amt = roundMoney(Math.max(0, Number(pay.amount) || 0), dec);
      if (amt <= 0) continue;

      if (pay.method === 'cash') byMethod.cashOut = roundMoney(byMethod.cashOut + amt, dec);
      else if (pay.method === 'card') byMethod.cardOut = roundMoney(byMethod.cardOut + amt, dec);
      else byMethod.transferOut = roundMoney(byMethod.transferOut + amt, dec);

      entries.push({
        id: `pp_${p.id}_${pay.id}`,
        date: d,
        sortKey: `${d}_4_${pay.id}`,
        direction: 'out',
        kind: 'supplier_payment',
        kindLabel: 'سند صرف (سداد مورد)',
        ref: p.reference_number,
        party: p.supplier_name,
        method: pay.method,
        amount: amt,
        note: pay.note || undefined,
      });
    }
  }

  for (const exp of params.expenses) {
    const d = dateOnly(exp.expense_date || exp.created_at);
    if (!inRange(d)) continue;
    const amt = roundMoney(Math.max(0, Number(exp.amount) || 0), dec);
    if (amt <= 0) continue;

    const isCardFee = isComputedCardFee(exp);
    if (isCardFee) byMethod.cardOut = roundMoney(byMethod.cardOut + amt, dec);
    else byMethod.cashOut = roundMoney(byMethod.cashOut + amt, dec);
    entries.push({
      id: `exp_${exp.id}`,
      date: d,
      sortKey: `${d}_5_${exp.created_at}`,
      direction: 'out',
      kind: 'expense',
      kindLabel: `مصروف تشغيلي (${exp.category})`,
      ref: isCardFee ? 'محسوبة' : exp.id.slice(0, 8).toUpperCase(),
      party: exp.title,
      method: isCardFee ? 'card' : 'cash',
      amount: amt,
      note: exp.notes || undefined,
    });
  }

  entries.sort((a, b) => b.sortKey.localeCompare(a.sortKey));

  const totalInflow = roundMoney(
    entries.filter((e) => e.direction === 'in').reduce((s, e) => s + e.amount, 0),
    dec
  );
  const totalOutflow = roundMoney(
    entries.filter((e) => e.direction === 'out').reduce((s, e) => s + e.amount, 0),
    dec
  );
  const netCashflow = roundMoney(totalInflow - totalOutflow, dec);

  return { entries, totalInflow, totalOutflow, netCashflow, byMethod };
}

/**
 * Pure VAT settlement summary: Sales VAT − Returns VAT − Recoverable Purchase VAT = Net VAT Due.
 */
export function computeVatSummary(params: {
  orders: Order[];
  creditNotes: CreditNote[];
  purchases: Purchase[];
  fromDate?: string;
  toDate?: string;
  decimals?: number;
}): VatSettlementSummary {
  const dec = params.decimals ?? 2;
  const { fromDate, toDate } = params;
  const inRange = (d: string) => {
    if (!d) return false;
    if (fromDate && d < fromDate) return false;
    if (toDate && d > toDate) return false;
    return true;
  };

  const salesVat = roundMoney(
    params.orders
      .filter((o) => inRange(dateOnly(o.created_at)))
      .reduce((s, o) => s + Math.max(0, Number(o.vat_amount) || 0), 0),
    dec
  );
  const returnsVat = roundMoney(
    params.creditNotes
      .filter((cn) => inRange(dateOnly(cn.created_at)))
      .reduce((s, cn) => s + Math.max(0, Number(cn.vat_amount) || 0), 0),
    dec
  );
  const outputVat = roundMoney(Math.max(0, salesVat - returnsVat), dec);
  const inputVat = roundMoney(
    params.purchases
      .filter((p) => inRange(dateOnly(p.purchase_date)))
      .reduce((s, p) => s + Math.max(0, Number(p.vat_amount) || 0), 0),
    dec
  );
  const netVatDue = roundMoney(outputVat - inputVat, dec);

  return { salesVat, returnsVat, outputVat, inputVat, netVatDue };
}
