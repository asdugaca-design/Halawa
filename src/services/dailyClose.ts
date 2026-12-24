import type {
  CreditNote,
  CustomerPayment,
  DailyClosing,
  DailyClosingSnapshot,
  Expense,
  Order,
  Purchase,
  Shift,
  TableTab,
} from '../contracts/types';
import { getAppAmount, getCardAmount } from './cardFees';
import { isAppOrder } from './channels';
import { getOrderCreditPortion } from './creditLedger';
import { sha256BytesSync, bytesToHex } from './crypto';
import { computeShiftMetrics, refundCashByNote, roundMoney } from './mathEngine';
import { dayKey } from './ownerMoney';

/**
 * End-of-day reconciliation: recorded sales against the counted drawer and the card terminal report.
 * A business day is the date its shifts were opened, so a shift that ends after midnight stays on one day.
 */
export interface DailyCloseData {
  orders: Order[];
  creditNotes: CreditNote[];
  customerPayments: CustomerPayment[];
  shifts: Shift[];
  expenses: Expense[];
  purchases: Purchase[];
  tableTabs: TableTab[];
  closings: DailyClosing[];
  /** Rows waiting to upload from this device */
  unsyncedCount: number;
}

/** stop: cannot close; fix: records disagree; review: explain or confirm; ok: passed */
export type CheckLevel = 'stop' | 'fix' | 'review' | 'ok';

export interface DailyCheck {
  key: string;
  level: CheckLevel;
  title: string;
  /** Invoice, shift, or expense names the check refers to */
  refs?: string[];
  amount?: number;
}

export interface ShiftCashRow {
  shift: Shift;
  expected: number;
  counted: number | null;
  difference: number | null;
}

export interface DailyClose {
  date: string;
  branchId: string;
  hasActivity: boolean;
  shifts: ShiftCashRow[];
  sales: { count: number; total: number; returns: number; vat: number };
  cash: {
    opening: number;
    sales: number;
    collections: number;
    deposited: number;
    refunds: number;
    withdrawn: number;
    /** Taken out of the drawer between one shift's count and the next shift's opening */
    betweenShifts: number;
    expected: number;
    counted: number;
    difference: number;
  };
  card: { sales: number; collections: number; refunds: number; expected: number };
  /** Collected by delivery apps and paid to the shop later */
  apps: { count: number; total: number };
  transfers: { count: number; total: number };
  credit: { count: number; total: number };
  expensesTotal: number;
  suppliersPaid: number;
  checks: DailyCheck[];
  blocked: boolean;
  /** Every internal check passed (differences with the terminal are judged once it is entered) */
  recordsClean: boolean;
  snapshot: DailyClosingSnapshot;
}

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

export function dailyClosingId(branchId: string, date: string): string {
  const h = bytesToHex(sha256BytesSync(new TextEncoder().encode(`daily-closing:${branchId}:${date}`)));
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

export function dayMembership(data: DailyCloseData, branchId: string) {
  const shiftDay = new Map(
    data.shifts.filter((s) => s.branch_id === branchId).map((s) => [s.id, dayKey(s.opened_at)])
  );
  return (row: { branch_id: string; shift_id?: string | null }, fallbackDate: string): string | null => {
    if (row.branch_id !== branchId) return null;
    return (row.shift_id && shiftDay.get(row.shift_id)) || dayKey(fallbackDate);
  };
}

export function computeDailyClose(data: DailyCloseData, branchId: string, date: string, dec = 2): DailyClose {
  const r = (v: number) => roundMoney(v, dec);
  const tol = Math.pow(10, -dec) / 2;
  const dayOf = dayMembership(data, branchId);
  const sum = <T,>(rows: T[], pick: (row: T) => number) => rows.reduce((s, row) => s + pick(row), 0);

  const orders = data.orders.filter((o) => dayOf(o, o.created_at) === date);
  const returns = data.creditNotes.filter((c) => dayOf(c, c.created_at) === date);
  const payments = data.customerPayments.filter((p) => dayOf(p, p.payment_date || p.created_at) === date);
  const expenses = data.expenses.filter((e) => e.branch_id === branchId && dayKey(e.expense_date) === date);
  const shifts = data.shifts
    .filter((s) => s.branch_id === branchId && dayKey(s.opened_at) === date)
    .sort((a, b) => a.opened_at.localeCompare(b.opened_at));
  const supplierPayments = data.purchases
    .filter((p) => p.branch_id === branchId)
    .flatMap((p) => (Array.isArray(p.payments) ? p.payments : []))
    .filter((p) => dayKey(p.date) === date);

  const branchOrders = data.orders.filter((o) => o.branch_id === branchId);
  const refundCash = refundCashByNote(branchOrders, data.creditNotes, dec);
  const handedBack = (c: CreditNote) => refundCash.get(c.id) ?? num(c.total);
  const cashOf = (o: Order) =>
    o.payment_method === 'cash' ? num(o.total) : o.payment_method === 'card' ? 0 : num(o.cash_paid);
  const cashRefund = (c: CreditNote) => (c.refund_method === 'cash' ? handedBack(c) : 0);
  const moves = (list: Shift[], type: 'in' | 'out') =>
    sum(list, (s) => sum((s.cash_movements || []).filter((m) => m.type === type), (m) => num(m.amount)));

  const checks: DailyCheck[] = [];
  const add = (key: string, level: CheckLevel, title: string, extra: Partial<DailyCheck> = {}) =>
    checks.push({ key, level, title, ...extra });

  // ----- Shifts and drawer -----
  const rows: ShiftCashRow[] = shifts.map((shift) => {
    const expected = r(
      num(shift.opening_cash) +
        sum(orders.filter((o) => o.shift_id === shift.id), cashOf) +
        sum(payments.filter((p) => p.shift_id === shift.id && p.method === 'cash'), (p) => num(p.amount)) +
        moves([shift], 'in') -
        moves([shift], 'out') -
        sum(returns.filter((c) => c.shift_id === shift.id), cashRefund)
    );
    const counted = shift.status === 'closed' ? r(num(shift.actual_cash)) : null;
    return { shift, expected, counted, difference: counted === null ? null : r(counted - expected) };
  });
  const openShifts = shifts.filter((s) => s.status === 'open');
  if (openShifts.length > 0) {
    add('open-shift', 'stop', 'أغلق الوردية وعدّ النقد أولًا', { refs: openShifts.map((s) => s.shift_number) });
  } else if (shifts.length > 0) {
    add('open-shift', 'ok', 'كل الورديات مغلقة والنقد معدود');
  }

  const changedShifts = shifts.filter((s) => {
    if (s.status !== 'closed') return false;
    const now = computeShiftMetrics(
      { ...s, status: 'open', z_snapshot: null },
      data.orders,
      data.creditNotes,
      dec,
      data.customerPayments
    ).expected_cash;
    return Math.abs(now - num(s.expected_cash)) > tol;
  });
  if (changedShifts.length > 0) {
    add('shift-changed', 'fix', 'حركات أُضيفت أو حُذفت بعد إغلاق الوردية', {
      refs: changedShifts.map((s) => s.shift_number),
    });
  }

  let betweenShifts = 0;
  for (let i = 1; i < rows.length; i++) {
    const prev = rows[i - 1];
    if (prev.counted === null) continue;
    const gap = r(prev.counted - num(rows[i].shift.opening_cash));
    if (Math.abs(gap) <= tol) continue;
    betweenShifts += gap;
    const refs = [`${prev.shift.shift_number} ← ${rows[i].shift.shift_number}`];
    if (gap > 0) add(`gap-${i}`, 'review', 'نقد خرج بين ورديتين. تأكد أنك استلمته', { refs, amount: gap });
    else add(`gap-${i}`, 'fix', 'الوردية التالية فتحت بعهدة أكبر من آخر عدّ', { refs, amount: -gap });
  }

  const lastClosing = data.closings
    .filter((c) => c.branch_id === branchId && c.status === 'closed' && c.business_date < date)
    .sort((a, b) => b.business_date.localeCompare(a.business_date))[0];
  if (lastClosing && rows.length > 0) {
    const gap = r(num(rows[0].shift.opening_cash) - num(lastClosing.left_in_drawer));
    if (Math.abs(gap) > tol) {
      add('opening', gap < 0 ? 'fix' : 'review', gap < 0
        ? 'عهدة الصباح أقل من المتروك في الدرج آخر قفل'
        : 'عهدة الصباح أكبر من المتروك في الدرج آخر قفل', { amount: Math.abs(gap), refs: [lastClosing.business_date] });
    } else {
      add('opening', 'ok', 'عهدة الصباح تساوي المتروك في آخر قفل');
    }
  }

  const known = new Set(shifts.map((s) => s.id));
  const noShift = orders.filter((o) => !o.shift_id || !known.has(o.shift_id));
  if (noShift.length > 0) {
    add('no-shift', 'fix', 'فواتير غير مرتبطة بوردية', {
      refs: noShift.map((o) => o.invoice_number),
      amount: r(sum(noShift, (o) => num(o.total))),
    });
  }
  const cashNoShift = payments.filter((p) => p.method === 'cash' && (!p.shift_id || !known.has(p.shift_id)));
  if (cashNoShift.length > 0) {
    add('collection-no-shift', 'fix', 'تحصيل نقدي سُجّل بدون وردية، فلا يظهر في الدرج', {
      refs: cashNoShift.map((p) => p.customer_name),
      amount: r(sum(cashNoShift, (p) => num(p.amount))),
    });
  }

  // ----- Invoices -----
  const paidMismatch = orders.filter((o) => {
    const paid =
      o.payment_method === 'cash' || o.payment_method === 'card'
        ? num(o.total)
        : num(o.cash_paid) + num(o.card_paid) + getOrderCreditPortion(o, dec);
    return Math.abs(paid - num(o.total)) > 0.01 + tol;
  });
  if (paidMismatch.length > 0) {
    add('paid', 'fix', 'فواتير مجموع دفعها لا يساوي إجماليها', { refs: paidMismatch.map((o) => o.invoice_number) });
  }
  const badMath = orders.filter((o) => {
    const lines = sum(o.items || [], (it) => num(it.unit_price) * num(it.qty));
    const net = num(o.subtotal) - num(o.discount_amount);
    // Older invoices have no saved VAT mode; accept either treatment for them
    const inclusive = Math.abs(net - num(o.total)) <= 0.05;
    const exclusive = Math.abs(net + num(o.vat_amount) - num(o.total)) <= 0.05;
    const totalOk = o.vat_mode === 'inclusive' ? inclusive : o.vat_mode ? exclusive : inclusive || exclusive;
    return !totalOk || ((o.items || []).length > 0 && Math.abs(lines - num(o.subtotal)) > 0.05);
  });
  if (badMath.length > 0) {
    add('math', 'fix', 'فواتير مجموعها لا يطابق أصنافها', { refs: badMath.map((o) => o.invoice_number) });
  }
  if (orders.length > 0 && paidMismatch.length === 0 && badMath.length === 0) {
    add('invoices', 'ok', `${orders.length} فاتورة: المجموع والضريبة والدفع صحيحة`);
  }

  // Invoice numbers run across all branches
  const seen = new Map<string, number>();
  for (const o of data.orders) seen.set(o.invoice_number, (seen.get(o.invoice_number) || 0) + 1);
  const duplicates = [...new Set(orders.map((o) => o.invoice_number))].filter((n) => (seen.get(n) || 0) > 1);
  if (duplicates.length > 0) add('duplicate', 'fix', 'أرقام فواتير مكررة', { refs: duplicates });
  const allDay = data.orders.filter((o) => dayKey(o.created_at) === date || orders.includes(o));
  // Each device counts in its own series (INV-1001, INV-2-1001), so gaps are looked for per series
  const series = new Map<string, number[]>();
  for (const o of allDay) {
    const m = /^(INV-(?:[A-Z0-9]+-)?)(\d+)$/.exec(o.invoice_number);
    if (!m) continue;
    const numbers = series.get(m[1]);
    if (numbers) numbers.push(Number(m[2]));
    else series.set(m[1], [Number(m[2])]);
  }
  const missing: string[] = [];
  for (const [start, numbers] of series) {
    numbers.sort((a, b) => a - b);
    for (let i = 1; i < numbers.length && missing.length < 20; i++) {
      for (let n = numbers[i - 1] + 1; n < numbers[i] && missing.length < 20; n++) {
        if (!seen.has(`${start}${n}`)) missing.push(`${start}${n}`);
      }
    }
  }
  if (missing.length > 0) add('missing', 'fix', 'أرقام فواتير ناقصة من التسلسل', { refs: missing });
  else if (allDay.length > 1 && series.size > 0 && duplicates.length === 0) add('sequence', 'ok', 'تسلسل أرقام الفواتير كامل');

  const creditOrders = orders.filter((o) => getOrderCreditPortion(o, dec) > 0);
  const creditNoCustomer = creditOrders.filter((o) => !o.customer_id && !o.customer_phone);
  if (creditNoCustomer.length > 0) {
    add('credit', 'fix', 'بيع آجل بدون عميل', { refs: creditNoCustomer.map((o) => o.invoice_number) });
  }

  const returnedByOrder = new Map<string, number>();
  for (const c of data.creditNotes) {
    returnedByOrder.set(c.original_order_id, (returnedByOrder.get(c.original_order_id) || 0) + num(c.total));
  }
  const orderById = new Map(data.orders.map((o) => [o.id, o]));
  const badReturns = returns.filter((c) => {
    const original = orderById.get(c.original_order_id);
    return original && (returnedByOrder.get(original.id) || 0) > num(original.total) + 0.01;
  });
  if (badReturns.length > 0) {
    add('returns', 'fix', 'مرتجعات أكبر من الفاتورة الأصلية', { refs: badReturns.map((c) => c.credit_note_number) });
  }

  // ----- Money leaving the drawer without a matching document -----
  const withdrawn = r(moves(shifts, 'out'));
  const expensesTotal = r(sum(expenses, (e) => num(e.amount)));
  const suppliersPaid = r(sum(supplierPayments, (p) => num(p.amount)));
  const suppliersCash = sum(supplierPayments.filter((p) => p.method === 'cash'), (p) => num(p.amount));
  const undocumented = r(withdrawn - expensesTotal - suppliersCash);
  if (undocumented > tol) {
    add('withdrawals', 'review', 'نقد سُحب من الدرج بدون مصروف أو سداد مورد مقابله', {
      amount: undocumented,
      refs: shifts.flatMap((s) => (s.cash_movements || []).filter((m) => m.type === 'out').map((m) => m.reason)),
    });
  } else if (withdrawn > 0) {
    add('withdrawals', 'ok', 'سحوبات الدرج لها مصروفات أو سداد موردين');
  }

  const noCost = [
    ...new Set(orders.flatMap((o) => (o.items || []).filter((it) => num(it.unit_cost) <= 0).map((it) => it.name_ar))),
  ];
  if (noCost.length > 0) add('cost', 'review', 'أصناف مبيعة بدون تكلفة، فربح اليوم غير دقيق', { refs: noCost });

  const openTabs = data.tableTabs.filter((t) => t.branch_id === branchId && t.status === 'open' && dayKey(t.updated_at) === date);
  if (openTabs.length > 0) {
    add('tables', 'review', 'طاولات لم تُسدد', { refs: openTabs.map((t) => `طاولة ${t.table_number}`) });
  }
  if (data.unsyncedCount > 0) {
    add('sync', 'review', 'بيانات على هذا الجهاز لم تُرفع بعد. انتظر المزامنة ثم راجع', { refs: [`${data.unsyncedCount} عملية`] });
  }

  // ----- Totals -----
  const opening = r(num(rows[0]?.shift.opening_cash));
  const cashSales = r(sum(orders.filter((o) => o.shift_id && known.has(o.shift_id)), cashOf));
  const collections = r(
    sum(payments.filter((p) => p.method === 'cash' && p.shift_id && known.has(p.shift_id)), (p) => num(p.amount))
  );
  const deposited = r(moves(shifts, 'in'));
  const cashRefunds = r(sum(returns.filter((c) => c.shift_id && known.has(c.shift_id)), cashRefund));
  const expected = r(opening + cashSales + collections + deposited - cashRefunds - withdrawn - betweenShifts);
  const counted = r(num(rows[rows.length - 1]?.counted));
  const difference = r(sum(rows, (x) => x.difference ?? 0));

  const cardSales = r(sum(orders, getCardAmount));
  const cardCollections = r(sum(payments.filter((p) => p.method === 'card'), (p) => num(p.amount)));
  const appOrderIds = new Set(data.orders.filter(isAppOrder).map((o) => o.id));
  const cardRefunds = r(
    sum(returns.filter((c) => c.refund_method === 'card' && !appOrderIds.has(c.original_order_id)), handedBack)
  );
  const appOrders = orders.filter((o) => getAppAmount(o) > 0);
  const transfers = payments.filter((p) => p.method === 'transfer');
  const transfersTotal = r(sum(transfers, (p) => num(p.amount)));
  const creditTotal = r(sum(creditOrders, (o) => getOrderCreditPortion(o, dec)));
  const salesTotal = r(sum(orders, (o) => num(o.total)));
  const returnsTotal = r(sum(returns, (c) => num(c.total)));
  const cardExpected = r(cardSales + cardCollections - cardRefunds);

  return {
    date,
    branchId,
    hasActivity:
      orders.length + returns.length + payments.length + shifts.length + expenses.length + supplierPayments.length > 0,
    shifts: rows,
    sales: {
      count: orders.length,
      total: salesTotal,
      returns: returnsTotal,
      vat: r(sum(orders, (o) => num(o.vat_amount)) - sum(returns, (c) => num(c.vat_amount))),
    },
    cash: {
      opening, sales: cashSales, collections, deposited, refunds: cashRefunds, withdrawn,
      betweenShifts: r(betweenShifts), expected, counted, difference,
    },
    card: { sales: cardSales, collections: cardCollections, refunds: cardRefunds, expected: cardExpected },
    apps: { count: appOrders.length, total: r(sum(appOrders, getAppAmount)) },
    transfers: { count: transfers.length, total: transfersTotal },
    credit: { count: creditOrders.length, total: creditTotal },
    expensesTotal,
    suppliersPaid,
    checks,
    blocked: checks.some((c) => c.level === 'stop'),
    recordsClean: !checks.some((c) => c.level === 'stop' || c.level === 'fix'),
    snapshot: {
      orders_count: orders.length,
      sales_total: salesTotal,
      returns_total: returnsTotal,
      cash_expected: expected,
      cash_counted: counted,
      card_expected: cardExpected,
      transfers_total: transfersTotal,
      credit_total: creditTotal,
      collections_total: r(sum(payments, (p) => num(p.amount))),
      expenses_total: expensesTotal,
      suppliers_paid: suppliersPaid,
    },
  };
}

/** Likely explanations for a difference. Suggestions only: they never change the figures. */
export function explainDifferences(
  data: DailyCloseData,
  close: DailyClose,
  cardDifference: number | null,
  dec = 2
): string[] {
  const tol = Math.pow(10, -dec) / 2;
  const same = (a: number, b: number) => Math.abs(a - b) <= tol;
  const out: string[] = [];
  const cash = close.cash.difference;
  const dayOf = dayMembership(data, close.branchId);
  const orders = data.orders.filter((o) => dayOf(o, o.created_at) === close.date);
  const invoiceOf = (amount: number, method: 'cash' | 'card') =>
    orders.find((o) => o.payment_method === method && same(num(o.total), amount))?.invoice_number;

  if (cardDifference !== null && Math.abs(cash) > tol && same(cash, -cardDifference)) {
    const recordedAs = cash < 0 ? 'cash' : 'card';
    const inv = invoiceOf(Math.abs(cash), recordedAs);
    out.push(
      cash < 0
        ? `عجز النقد يساوي زيادة الشبكة تمامًا. غالبًا بيع شبكة سُجّل نقدي${inv ? `، وراجع ${inv}` : ''}.`
        : `زيادة النقد تساوي نقص الشبكة تمامًا. غالبًا بيع نقدي سُجّل شبكة${inv ? `، وراجع ${inv}` : ''}.`
    );
    return out;
  }
  if (cash < -tol) {
    const short = -cash;
    const expense = data.expenses.find(
      (e) => e.branch_id === close.branchId && dayKey(e.expense_date) === close.date && same(num(e.amount), short)
    );
    if (expense) out.push(`العجز يساوي مصروف «${expense.title}». غالبًا دُفع من الدرج بدون تسجيل سحب.`);
    const inv = invoiceOf(short, 'cash');
    if (inv) out.push(`العجز يساوي الفاتورة النقدية ${inv}. تأكد أن ثمنها استُلم.`);
  }
  if (cash > tol) out.push('زيادة النقد قد تعني بيعًا لم يُسجّل، أو باقيًا لم يُرجع لزبون.');
  if (cardDifference !== null && cardDifference < -tol) {
    const inv = invoiceOf(-cardDifference, 'card');
    out.push(
      inv
        ? `نقص الشبكة يساوي الفاتورة ${inv}. تأكد أن عمليتها نجحت على الجهاز.`
        : 'نقص الشبكة قد يعني عملية رُفضت على الجهاز وسُجّلت بيعًا.'
    );
  }
  if (cardDifference !== null && cardDifference > tol) {
    out.push('زيادة الشبكة قد تعني عملية على الجهاز بدون فاتورة، أو مبلغًا كُتب خطأ على الجهاز.');
  }
  return out;
}

export type SnapshotKey = keyof DailyClosingSnapshot;

/** Figures that no longer match what was frozen at closing */
export function changedSinceClosing(
  closing: DailyClosing,
  now: DailyClosingSnapshot,
  dec = 2
): Array<{ key: SnapshotKey; before: number; after: number }> {
  if (closing.status !== 'closed') return [];
  const tol = Math.pow(10, -dec) / 2;
  return (Object.keys(now) as SnapshotKey[])
    .map((key) => ({ key, before: num(closing.snapshot?.[key]), after: now[key] }))
    .filter((x) => Math.abs(x.before - x.after) > tol);
}

export interface DayStatus {
  date: string;
  state: 'matched' | 'difference' | 'changed' | 'unclosed';
  salesTotal: number;
}

/** Status of recent days that had any activity, newest first */
export function listDayStatuses(
  data: DailyCloseData,
  branchId: string,
  todayIso: string,
  days = 14,
  dec = 2
): DayStatus[] {
  const out: DayStatus[] = [];
  const [y, m, d] = todayIso.split('-').map(Number);
  for (let i = 0; i < days; i++) {
    const date = dayKey(new Date(y, m - 1, d - i, 12).toISOString());
    const close = computeDailyClose(data, branchId, date, dec);
    const closing = data.closings.find(
      (c) => c.branch_id === branchId && c.business_date === date && c.status === 'closed'
    );
    if (!close.hasActivity && !closing) continue;
    out.push({
      date,
      state: !closing
        ? 'unclosed'
        : changedSinceClosing(closing, close.snapshot, dec).length > 0
          ? 'changed'
          : closing.matched
            ? 'matched'
            : 'difference',
      salesTotal: close.sales.total,
    });
  }
  return out;
}

/** Past days needing attention. Nothing is reported before the first closing, so new users are not nagged. */
export function findDaysNeedingAttention(
  data: DailyCloseData,
  branchId: string,
  todayIso: string,
  dec = 2
): DayStatus[] {
  const first = data.closings
    .filter((c) => c.branch_id === branchId)
    .map((c) => c.business_date)
    .sort()[0];
  if (!first) return [];
  return listDayStatuses(data, branchId, todayIso, 14, dec).filter(
    (s) => s.date >= first && s.date < todayIso && (s.state === 'unclosed' || s.state === 'changed')
  );
}
