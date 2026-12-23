import type { AccountStatementDocument, StatementLedgerRow } from '../contracts/aiTypes';
import type { Purchase, Supplier, Tenant } from '../contracts/types';
import { addDaysIso } from './creditLedger';
import { formatDateTime, normalizePhoneKey, toLocalDateIso } from './formatters';
import { formatAmountNumber, formatMoney, getCurrencyInfo, roundMoney } from './mathEngine';

export interface SupplierBalanceSummary {
  openingBalance: number;
  totalInvoiced: number;
  totalPaid: number;
  currentBalance: number;
  overdueAmount: number;
  overdueInvoicesCount: number;
  openInvoicesCount: number;
  totalInvoicesCount: number;
  paymentsCount: number;
  paymentTermsDays: number;
  creditLimit: number;
  status: 'clear' | 'due' | 'overdue';
}

export function doesPurchaseBelongToSupplier(purchase: Purchase, supplier: Supplier): boolean {
  if (purchase.supplier_id && purchase.supplier_id === supplier.id) return true;
  const supName = supplier.name.trim().toLowerCase();
  const purName = (purchase.supplier_name || '').trim().toLowerCase();
  if (!purchase.supplier_id && supName && purName && supName === purName) return true;
  return false;
}

export function getEffectivePurchaseDueDate(
  purchase: Purchase,
  supplier?: Supplier | null
): string | null {
  if (purchase.due_date && /^\d{4}-\d{2}-\d{2}$/.test(purchase.due_date)) {
    return purchase.due_date;
  }
  const terms = Math.max(0, Math.floor(Number(supplier?.payment_terms_days) || 0));
  if (terms > 0 && purchase.purchase_date) {
    return addDaysIso(purchase.purchase_date, terms);
  }
  return null;
}

/**
 * Pure B2B Accounts Payable (AP) ledger summary for a supplier.
 * Tracks opening balance + chronological purchase invoices − all payments recorded.
 */
export function computeSupplierBalanceSummary(params: {
  supplier: Supplier;
  purchases: Purchase[];
  decimals?: number;
  todayIso?: string;
}): SupplierBalanceSummary {
  const dec = params.decimals ?? 2;
  const todayIso = params.todayIso || toLocalDateIso();
  const { supplier } = params;

  const openingBalance = roundMoney(Math.max(0, Number(supplier.opening_balance) || 0), dec);
  const paymentTermsDays = Math.max(0, Math.floor(Number(supplier.payment_terms_days) || 0));
  const creditLimit = roundMoney(Math.max(0, Number(supplier.credit_limit) || 0), dec);

  const supPurchases = params.purchases
    .filter((p) => doesPurchaseBelongToSupplier(p, supplier))
    .sort((a, b) => a.purchase_date.localeCompare(b.purchase_date) || a.created_at.localeCompare(b.created_at));

  let totalInvoiced = 0;
  let totalPaid = 0;
  let paymentsCount = 0;
  let openInvoicesCount = 0;
  let overdueAmount = 0;
  let overdueInvoicesCount = 0;

  for (const p of supPurchases) {
    const invTotal = roundMoney(Math.max(0, Number(p.total) || 0), dec);
    const invPaid = roundMoney(Math.max(0, Number(p.paid_amount) || 0), dec);
    const invRem = roundMoney(Math.max(0, Number(p.remaining_amount) || 0), dec);

    totalInvoiced = roundMoney(totalInvoiced + invTotal, dec);
    totalPaid = roundMoney(totalPaid + invPaid, dec);
    paymentsCount += Array.isArray(p.payments) ? p.payments.length : 0;

    if (invRem > 0) {
      openInvoicesCount += 1;
      const due = getEffectivePurchaseDueDate(p, supplier);
      if (due && due < todayIso) {
        overdueAmount = roundMoney(overdueAmount + invRem, dec);
        overdueInvoicesCount += 1;
      }
    }
  }

  const currentBalance = roundMoney(
    Math.max(0, openingBalance + totalInvoiced - totalPaid),
    dec
  );

  const status: SupplierBalanceSummary['status'] =
    currentBalance <= 0 ? 'clear' : overdueAmount > 0 ? 'overdue' : 'due';

  return {
    openingBalance,
    totalInvoiced,
    totalPaid,
    currentBalance,
    overdueAmount,
    overdueInvoicesCount,
    openInvoicesCount,
    totalInvoicesCount: supPurchases.length,
    paymentsCount,
    paymentTermsDays,
    creditLimit,
    status,
  };
}

/**
 * Generates a printable/exportable A4 & 80mm Supplier Account Statement (`AccountStatementDocument`)
 * reusing the existing `AccountStatementModal`.
 * Convention for Supplier AP statement:
 * - Credit (للمورد / دائن): Opening balance & Purchase invoices (increases what workshop owes supplier)
 * - Debit (مسدّد / مدين): Payments sent to supplier (decreases what workshop owes supplier)
 * - Running Balance: Cumulative net payable owed to supplier
 */
export function buildSupplierStatementDocument(params: {
  supplier: Supplier;
  purchases: Purchase[];
  tenant: Tenant;
  branchName?: string;
  fromDate?: string;
  toDate?: string;
}): AccountStatementDocument {
  const { supplier, tenant, fromDate, toDate } = params;
  const curr = getCurrencyInfo(tenant.currency_code);
  const dec = curr.decimals;
  const fmt = (v: number) => formatMoney(v, tenant.currency_code, tenant.currency_symbol);

  const supPurchases = params.purchases
    .filter((p) => doesPurchaseBelongToSupplier(p, supplier))
    .sort((a, b) => a.purchase_date.localeCompare(b.purchase_date) || a.created_at.localeCompare(b.created_at));

  const summary = computeSupplierBalanceSummary({
    supplier,
    purchases: supPurchases,
    decimals: dec,
  });

  type RawEvent = {
    sortKey: string;
    date: string;
    ref: string;
    description: string;
    debit: number;
    credit: number;
    note?: string;
  };

  const events: RawEvent[] = [];

  for (const p of supPurchases) {
    const due = getEffectivePurchaseDueDate(p, supplier);
    const itemsSummary =
      p.items.length > 0
        ? p.items
            .slice(0, 2)
            .map((it) => `${it.name} (${it.qty} ${it.unit})`)
            .join('، ') + (p.items.length > 2 ? ` +${p.items.length - 2}` : '')
        : p.category;
    events.push({
      sortKey: `${p.purchase_date}_1_${p.created_at}`,
      date: p.purchase_date,
      ref: p.reference_number,
      description: `فاتورة مشتريات — ${itemsSummary}`,
      debit: 0,
      credit: roundMoney(Math.max(0, Number(p.total) || 0), dec),
      note: due ? `استحقاق: ${due}` : p.notes || undefined,
    });

    for (const pay of p.payments || []) {
      const methodLabel =
        pay.method === 'cash' ? 'نقدي' : pay.method === 'transfer' ? 'تحويل بنكي' : 'بطاقة / مدى';
      events.push({
        sortKey: `${pay.date}_2_${pay.id}`,
        date: pay.date,
        ref: p.reference_number,
        description: `سند صرف للمورد (${methodLabel})`,
        debit: roundMoney(Math.max(0, Number(pay.amount) || 0), dec),
        credit: 0,
        note: pay.note || undefined,
      });
    }
  }

  events.sort((a, b) => a.sortKey.localeCompare(b.sortKey));

  let running = summary.openingBalance;
  const rows: StatementLedgerRow[] = [];

  if (summary.openingBalance > 0) {
    rows.push({
      date: '—',
      ref: 'OPEN',
      description: 'رصيد افتتاحي منقول للمورد',
      debit: 0,
      credit: summary.openingBalance,
      balance: running,
    });
  }

  for (const ev of events) {
    if (fromDate && ev.date < fromDate) {
      running = roundMoney(Math.max(0, running + ev.credit - ev.debit), dec);
      continue;
    }
    if (toDate && ev.date > toDate) {
      continue;
    }
    running = roundMoney(Math.max(0, running + ev.credit - ev.debit), dec);
    rows.push({
      date: ev.date,
      ref: ev.ref,
      description: ev.description,
      debit: ev.debit > 0 ? ev.debit : null,
      credit: ev.credit > 0 ? ev.credit : null,
      balance: running,
      note: ev.note,
    });
  }

  const periodLabel =
    fromDate || toDate
      ? `${fromDate || 'البداية'} ← ${toDate || toLocalDateIso()}`
      : 'كامل الفترة حتى اليوم';

  const csvHeaders = ['التاريخ', 'المرجع', 'البيان', 'مسدّد (مدين)', 'مستحق (دائن)', 'الرصيد للمورد', 'ملاحظات'];
  const csvRows = rows.map((r) => [
    r.date,
    r.ref,
    r.description,
    r.debit != null ? formatAmountNumber(r.debit, tenant.currency_code) : '',
    r.credit != null ? formatAmountNumber(r.credit, tenant.currency_code) : '',
    r.balance != null ? formatAmountNumber(r.balance, tenant.currency_code) : '',
    r.note || '',
  ]);

  const safeSlug = (normalizePhoneKey(supplier.phone) || supplier.id).slice(0, 16);

  return {
    id: `stmt_sup_${supplier.id}_${Date.now()}`,
    kind: 'supplier',
    title: 'كشف حساب مورد (الذمم الدائنة)',
    subtitle: tenant.name_ar,
    periodLabel,
    generatedAt: formatDateTime(new Date().toISOString()),
    tenantName: tenant.name_ar,
    branchName: params.branchName || '',
    currencyCode: tenant.currency_code,
    currencySymbol: tenant.currency_symbol,
    subjectName: supplier.name,
    subjectPhone: supplier.phone,
    subjectMeta: [
      supplier.vat_number ? `الرقم الضريبي: ${supplier.vat_number}` : '',
      summary.paymentTermsDays > 0 ? `مهلة السداد: ${summary.paymentTermsDays} يوم` : '',
    ]
      .filter(Boolean)
      .join(' • '),
    metrics: [
      { label: 'إجمالي المشتريات', value: fmt(summary.totalInvoiced) },
      { label: 'إجمالي المدفوع', value: fmt(summary.totalPaid), tone: 'positive' },
      {
        label: 'الرصيد المستحق للمورد',
        value: fmt(summary.currentBalance),
        tone: summary.currentBalance > 0 ? 'negative' : 'positive',
      },
      {
        label: 'فواتير متأخرة',
        value: `${summary.overdueInvoicesCount} (${fmt(summary.overdueAmount)})`,
        tone: summary.overdueAmount > 0 ? 'negative' : 'default',
      },
    ],
    rows,
    csvFilename: `supplier-statement-${safeSlug}-${toLocalDateIso()}.csv`,
    csvHeaders,
    csvRows,
  };
}

export function buildSupplierStatementWhatsAppText(params: {
  supplier: Supplier;
  summary: SupplierBalanceSummary;
  tenant: Tenant;
}): string {
  const { supplier, summary, tenant } = params;
  const fmt = (v: number) => formatMoney(v, tenant.currency_code, tenant.currency_symbol);
  return [
    `*${tenant.name_ar}*`,
    `📑 *ملخص كشف حساب المورد*`,
    `المورد: *${supplier.name}*`,
    `التاريخ: ${toLocalDateIso()}`,
    '━━━━━━━━━━━━',
    ...(summary.openingBalance > 0 ? [`• الرصيد الافتتاحي: ${fmt(summary.openingBalance)}`] : []),
    `• إجمالي المشتريات: ${fmt(summary.totalInvoiced)}`,
    `• إجمالي المسدّد: ${fmt(summary.totalPaid)}`,
    `• *الرصيد المتبقي الحالي: ${fmt(summary.currentBalance)}*`,
    ...(summary.overdueAmount > 0
      ? [`• ⚠️ مستحق متأخر: ${fmt(summary.overdueAmount)} (${summary.overdueInvoicesCount} فاتورة)`]
      : []),
    '━━━━━━━━━━━━',
    'شكراً لتعاونكم معنا.',
  ].join('\n');
}

export function buildSupplierPaymentWhatsAppText(params: {
  supplier: Supplier;
  amount: number;
  method: 'cash' | 'transfer' | 'card';
  date: string;
  affectedRefs: string[];
  newBalance: number;
  tenant: Tenant;
  note?: string;
}): string {
  const { supplier, amount, method, date, affectedRefs, newBalance, tenant, note } = params;
  const fmt = (v: number) => formatMoney(v, tenant.currency_code, tenant.currency_symbol);
  const methodLabel = method === 'cash' ? 'نقدي' : method === 'transfer' ? 'تحويل بنكي' : 'بطاقة / مدى';
  return [
    `*${tenant.name_ar}*`,
    `💵 *إشعار سداد دفعة (سند صرف)*`,
    `المورد: *${supplier.name}*`,
    `التاريخ: ${date}`,
    '━━━━━━━━━━━━',
    `• المبلغ المسدّد: *${fmt(amount)}*`,
    `• طريقة الدفع: ${methodLabel}`,
    ...(affectedRefs.length > 0 ? [`• الفواتير المسوّاة: ${affectedRefs.join('، ')}`] : []),
    ...(note ? [`• ملاحظة: ${note}`] : []),
    `• الرصيد المتبقي بعد السداد: *${fmt(newBalance)}*`,
    '━━━━━━━━━━━━',
    'نرجو تأكيد الاستلام ومطابقة الحساب.',
  ].join('\n');
}
