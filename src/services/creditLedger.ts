import type { AccountStatementDocument, StatementLedgerRow } from '../contracts/aiTypes';
import type {
  CreditNote,
  Customer,
  CustomerPayment,
  Order,
  Tenant,
} from '../contracts/types';
import {
  formatDateTime,
  normalizePhoneForWhatsApp,
  normalizePhoneKey,
  openExternalLinkSafely,
  toLocalDateIso,
} from './formatters';
import { formatAmountNumber, formatMoney, getCurrencyInfo, roundMoney } from './mathEngine';

export interface CustomerBalanceSummary {
  openingBalance: number;
  totalCreditInvoiced: number;
  totalCreditReturns: number;
  totalCollected: number;
  currentBalance: number;
  overdueAmount: number;
  overdueInvoicesCount: number;
  creditLimit: number;
  availableCredit: number | null;
  creditOrdersCount: number;
  paymentsCount: number;
  status: 'clear' | 'due' | 'overdue' | 'over_limit';
}

export function addDaysIso(baseDateIso: string, days: number): string {
  const safeDays = Math.max(0, Math.floor(Number(days) || 0));
  const cleanBase = /^\d{4}-\d{2}-\d{2}$/.test(baseDateIso) ? baseDateIso : toLocalDateIso();
  const [y, m, d] = cleanBase.split('-').map(Number);
  const dt = new Date(y, (m || 1) - 1, (d || 1) + safeDays);
  return toLocalDateIso(dt);
}

export function getOrderCreditPortion(order: Order, decimals = 2): number {
  if (typeof order.credit_amount === 'number' && Number.isFinite(order.credit_amount)) {
    return roundMoney(Math.max(0, order.credit_amount), decimals);
  }
  if (order.payment_method === 'credit') {
    const paid = roundMoney((Number(order.cash_paid) || 0) + (Number(order.card_paid) || 0), decimals);
    return roundMoney(Math.max(0, (Number(order.total) || 0) - paid), decimals);
  }
  return 0;
}

export function doesOrderBelongToCustomer(order: Order, customer: Customer): boolean {
  if (order.customer_id && order.customer_id === customer.id) return true;
  const custPhone = normalizePhoneKey(customer.phone);
  const ordPhone = normalizePhoneKey(order.customer_phone);
  if (custPhone && ordPhone && custPhone === ordPhone) return true;
  return false;
}

export function doesPaymentBelongToCustomer(payment: CustomerPayment, customer: Customer): boolean {
  if (payment.customer_id === customer.id) return true;
  const custPhone = normalizePhoneKey(customer.phone);
  const payPhone = normalizePhoneKey(payment.customer_phone);
  if (custPhone && payPhone && custPhone === payPhone) return true;
  return false;
}

/**
 * Pure accounting ledger calculator for a wholesale/credit customer.
 * Uses FIFO settlement across opening balance + chronological credit invoices to detect overdue balances accurately.
 */
export function computeCustomerBalanceSummary(params: {
  customer: Customer;
  orders: Order[];
  creditNotes: CreditNote[];
  payments: CustomerPayment[];
  decimals?: number;
  todayIso?: string;
}): CustomerBalanceSummary {
  const dec = params.decimals ?? 2;
  const todayIso = params.todayIso || toLocalDateIso();
  const { customer } = params;

  const openingBalance = roundMoney(Math.max(0, Number(customer.opening_balance) || 0), dec);

  const creditOrders = params.orders
    .filter((o) => doesOrderBelongToCustomer(o, customer) && getOrderCreditPortion(o, dec) > 0)
    .sort((a, b) => a.created_at.localeCompare(b.created_at));

  const creditOrderIds = new Set(creditOrders.map((o) => o.id));
  const returnsByOrderId = new Map<string, number>();
  for (const cn of params.creditNotes) {
    if (!creditOrderIds.has(cn.original_order_id)) continue;
    returnsByOrderId.set(
      cn.original_order_id,
      roundMoney((returnsByOrderId.get(cn.original_order_id) || 0) + (Number(cn.total) || 0), dec)
    );
  }

  let totalCreditInvoiced = 0;
  let totalCreditReturns = 0;
  const charges: Array<{ netCharge: number; dueDate: string | null }> = [];

  if (openingBalance > 0) {
    charges.push({ netCharge: openingBalance, dueDate: null });
  }

  for (const ord of creditOrders) {
    const creditPortion = getOrderCreditPortion(ord, dec);
    const rawRet = returnsByOrderId.get(ord.id) || 0;
    const creditRet = roundMoney(Math.min(creditPortion, rawRet), dec);
    totalCreditInvoiced = roundMoney(totalCreditInvoiced + creditPortion, dec);
    totalCreditReturns = roundMoney(totalCreditReturns + creditRet, dec);
    const netCharge = roundMoney(Math.max(0, creditPortion - creditRet), dec);
    if (netCharge > 0) {
      charges.push({ netCharge, dueDate: ord.due_date || null });
    }
  }

  const custPayments = params.payments.filter((p) => doesPaymentBelongToCustomer(p, customer));
  const totalCollected = roundMoney(
    custPayments.reduce((s, p) => s + Math.max(0, Number(p.amount) || 0), 0),
    dec
  );

  const currentBalance = roundMoney(
    Math.max(0, openingBalance + totalCreditInvoiced - totalCreditReturns - totalCollected),
    dec
  );

  // FIFO allocation of collections across opening balance & credit invoices to find overdue amount
  let remainingPaymentPool = totalCollected;
  let overdueAmount = 0;
  let overdueInvoicesCount = 0;

  for (const ch of charges) {
    const covered = Math.min(ch.netCharge, remainingPaymentPool);
    remainingPaymentPool = roundMoney(Math.max(0, remainingPaymentPool - covered), dec);
    const unpaid = roundMoney(Math.max(0, ch.netCharge - covered), dec);
    if (unpaid > 0 && ch.dueDate && ch.dueDate < todayIso) {
      overdueAmount = roundMoney(overdueAmount + unpaid, dec);
      overdueInvoicesCount += 1;
    }
  }

  const creditLimit = roundMoney(Math.max(0, Number(customer.credit_limit) || 0), dec);
  const availableCredit =
    creditLimit > 0 ? roundMoney(Math.max(0, creditLimit - currentBalance), dec) : null;

  const status: CustomerBalanceSummary['status'] =
    currentBalance <= 0
      ? 'clear'
      : creditLimit > 0 && currentBalance > creditLimit
        ? 'over_limit'
        : overdueAmount > 0
          ? 'overdue'
          : 'due';

  return {
    openingBalance,
    totalCreditInvoiced,
    totalCreditReturns,
    totalCollected,
    currentBalance,
    overdueAmount,
    overdueInvoicesCount,
    creditLimit,
    availableCredit,
    creditOrdersCount: creditOrders.length,
    paymentsCount: custPayments.length,
    status,
  };
}

export function buildCustomerCreditStatementDocument(params: {
  tenant: Tenant;
  branchName: string;
  customer: Customer;
  orders: Order[];
  creditNotes: CreditNote[];
  payments: CustomerPayment[];
}): AccountStatementDocument {
  const { tenant, branchName, customer } = params;
  const dec = getCurrencyInfo(tenant.currency_code).decimals;
  const fmt = (v: number) => formatMoney(v, tenant.currency_code, tenant.currency_symbol);
  const todayIso = toLocalDateIso();
  const nowIso = new Date().toISOString();

  const summary = computeCustomerBalanceSummary({
    customer,
    orders: params.orders,
    creditNotes: params.creditNotes,
    payments: params.payments,
    decimals: dec,
    todayIso,
  });

  const custOrders = params.orders
    .filter((o) => doesOrderBelongToCustomer(o, customer))
    .sort((a, b) => a.created_at.localeCompare(b.created_at));
  const orderIds = new Set(custOrders.map((o) => o.id));
  const custReturns = params.creditNotes
    .filter((r) => orderIds.has(r.original_order_id))
    .sort((a, b) => a.created_at.localeCompare(b.created_at));
  const custPayments = params.payments
    .filter((p) => doesPaymentBelongToCustomer(p, customer))
    .sort((a, b) => a.payment_date.localeCompare(b.payment_date) || a.created_at.localeCompare(b.created_at));

  const entries: Array<{ sortKey: string; row: StatementLedgerRow; delta: number }> = [];

  if (summary.openingBalance > 0) {
    entries.push({
      sortKey: '0000-01-01T00:00:00',
      delta: summary.openingBalance,
      row: {
        date: customer.created_at ? customer.created_at.slice(0, 10) : todayIso,
        ref: 'OPEN',
        description: 'رصيد افتتاحي منقول لحساب العميل',
        debit: summary.openingBalance,
        credit: null,
      },
    });
  }

  for (const o of custOrders) {
    const creditPortion = getOrderCreditPortion(o, dec);
    const itemsHint = (o.items || [])
      .slice(0, 3)
      .map((i) => `${i.name_ar} ×${i.qty}`)
      .join('، ');
    const paidOnOrder = roundMoney((Number(o.cash_paid) || 0) + (Number(o.card_paid) || 0), dec);

    if (creditPortion > 0) {
      entries.push({
        sortKey: o.created_at,
        delta: creditPortion,
        row: {
          date: formatDateTime(o.created_at),
          ref: o.invoice_number,
          description: `فاتورة آجل${o.due_date ? ` (استحقاق ${o.due_date})` : ''}${
            paidOnOrder > 0 ? ` • دُفع مقدماً ${fmt(paidOnOrder)}` : ''
          }: ${itemsHint}${(o.items || []).length > 3 ? ' ...' : ''}`,
          debit: creditPortion,
          credit: null,
        },
      });
    } else {
      // Cash/card invoice recorded for full visibility with zero debt delta
      entries.push({
        sortKey: o.created_at,
        delta: 0,
        row: {
          date: formatDateTime(o.created_at),
          ref: o.invoice_number,
          description: `فاتورة مسددة فوراً (${o.payment_method === 'cash' ? 'نقدي' : o.payment_method === 'card' ? 'شبكة' : 'مقسم'}): ${itemsHint}`,
          debit: roundMoney(o.total, dec),
          credit: roundMoney(o.total, dec),
        },
      });
    }
  }

  for (const r of custReturns) {
    const orig = custOrders.find((o) => o.id === r.original_order_id);
    const origCredit = orig ? getOrderCreditPortion(orig, dec) : 0;
    const creditImpact = origCredit > 0 ? roundMoney(Math.min(origCredit, Number(r.total) || 0), dec) : 0;
    entries.push({
      sortKey: r.created_at,
      delta: -creditImpact,
      row: {
        date: formatDateTime(r.created_at),
        ref: r.credit_note_number,
        description: `إشعار دائن / مرتجع على ${r.original_invoice_number}${r.reason ? ` — ${r.reason}` : ''}`,
        debit: null,
        credit: roundMoney(r.total, dec),
      },
    });
  }

  for (const pay of custPayments) {
    const methodAr =
      pay.method === 'cash' ? 'نقدي' : pay.method === 'transfer' ? 'تحويل بنكي' : 'شبكة / مدى';
    entries.push({
      sortKey: `${pay.payment_date}T23:59:00_${pay.created_at}`,
      delta: -roundMoney(pay.amount, dec),
      row: {
        date: pay.payment_date,
        ref: 'PAY',
        description: `سند قبض / تحصيل آجل (${methodAr})${pay.reference_note ? ` — ${pay.reference_note}` : ''}`,
        debit: null,
        credit: roundMoney(pay.amount, dec),
      },
    });
  }

  entries.sort((a, b) => a.sortKey.localeCompare(b.sortKey));
  let runningDebt = 0;
  const rows: StatementLedgerRow[] = entries.map((e) => {
    runningDebt = roundMoney(Math.max(0, runningDebt + e.delta), dec);
    return { ...e.row, balance: runningDebt };
  });

  const typeLabel = customer.customer_type === 'wholesale' ? 'محل جملة' : 'عميل';
  const metaParts: string[] = [];
  if (customer.vat_number) metaParts.push(`الرقم الضريبي: ${customer.vat_number}`);
  if (summary.creditLimit > 0) metaParts.push(`الحد الائتماني: ${fmt(summary.creditLimit)}`);
  if (customer.payment_terms_days) metaParts.push(`مدة السداد: ${customer.payment_terms_days} يوم`);

  return {
    id: `stmt_credit_${customer.id}_${Date.now()}`,
    kind: 'customer',
    title: `كشف حساب ${typeLabel} — ${customer.name}`,
    subtitle: `${tenant.name_ar} — ${branchName}`,
    periodLabel: `حتى تاريخ ${todayIso}`,
    generatedAt: nowIso,
    tenantName: tenant.name_ar,
    branchName,
    currencyCode: tenant.currency_code,
    currencySymbol: tenant.currency_symbol,
    subjectName: customer.name,
    subjectPhone: customer.phone,
    subjectMeta: metaParts.join(' • ') || undefined,
    metrics: [
      ...(summary.openingBalance > 0
        ? [{ label: 'الرصيد الافتتاحي', value: fmt(summary.openingBalance) }]
        : []),
      { label: 'إجمالي فواتير الآجل', value: fmt(summary.totalCreditInvoiced) },
      { label: 'إجمالي التحصيلات المسددة', value: fmt(summary.totalCollected), tone: 'positive' },
      {
        label: 'الرصيد المستحق الحالي',
        value: fmt(summary.currentBalance),
        tone: summary.currentBalance > 0 ? 'negative' : 'positive',
      },
      ...(summary.overdueAmount > 0
        ? [{ label: `متأخرات (${summary.overdueInvoicesCount})`, value: fmt(summary.overdueAmount), tone: 'negative' as const }]
        : []),
      ...(summary.availableCredit !== null
        ? [{ label: 'المتاح من الحد الائتماني', value: fmt(summary.availableCredit), tone: 'accent' as const }]
        : []),
    ],
    rows,
    csvFilename: `كشف-حساب-آجل-${customer.name.replace(/\s+/g, '-')}-${todayIso}.csv`,
    csvHeaders: ['التاريخ', 'المرجع', 'البيان', 'مدين (فاتورة/رصيد)', 'دائن (تحصيل/مرتجع)', 'الرصيد المتبقي'],
    csvRows: rows.map((r) => [
      r.date,
      r.ref,
      r.description,
      r.debit != null ? formatAmountNumber(r.debit, tenant.currency_code) : '',
      r.credit != null ? formatAmountNumber(r.credit, tenant.currency_code) : '',
      r.balance != null ? formatAmountNumber(r.balance, tenant.currency_code) : '',
    ]),
  };
}

export function shareCustomerStatementWhatsApp(params: {
  tenant: Tenant;
  customer: Customer;
  summary: CustomerBalanceSummary;
}): void {
  const { tenant, customer, summary } = params;
  const fmt = (v: number) => formatMoney(v, tenant.currency_code, tenant.currency_symbol);
  const lines = [
    `📑 *كشف حساب عميل — ${tenant.name_ar}*`,
    `العميل: ${customer.name}` + (customer.customer_type === 'wholesale' ? ' (جملة)' : ''),
    `التاريخ: ${toLocalDateIso()}`,
    '----------------',
    summary.openingBalance > 0 ? `الرصيد الافتتاحي: ${fmt(summary.openingBalance)}` : '',
    `إجمالي فواتير الآجل (${summary.creditOrdersCount}): ${fmt(summary.totalCreditInvoiced)}`,
    summary.totalCreditReturns > 0 ? `المرتجعات: -${fmt(summary.totalCreditReturns)}` : '',
    `إجمالي التحصيلات (${summary.paymentsCount}): -${fmt(summary.totalCollected)}`,
    '----------------',
    `*💰 الرصيد المستحق الحالي: ${fmt(summary.currentBalance)}*`,
    summary.overdueAmount > 0 ? `⚠️ مبالغ متأخرة السداد: ${fmt(summary.overdueAmount)}` : '',
    summary.creditLimit > 0 ? `الحد الائتماني المعتمد: ${fmt(summary.creditLimit)}` : '',
    '',
    'شكراً لتعاملكم معنا!',
  ].filter(Boolean);

  const waPhone = normalizePhoneForWhatsApp(customer.phone, tenant.currency_code);
  const url = waPhone
    ? `https://wa.me/${waPhone}?text=${encodeURIComponent(lines.join('\n'))}`
    : `https://wa.me/?text=${encodeURIComponent(lines.join('\n'))}`;
  openExternalLinkSafely(url);
}
