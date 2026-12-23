import { describe, expect, it } from 'vitest';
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
  buildUnifiedCashbook,
  computePayablesAging,
  computeReceivablesAging,
  computeVatSummary,
} from '../services/workshopAccounting';

describe('Batch 2: Workshop Accounting Hub (Aging AR/AP, Unified Cashbook & VAT Summary)', () => {
  const todayIso = '2026-12-23';

  it('buckets wholesale customer receivables accurately into current, 1-30, 31-60, and 61+ days', () => {
    const customers: Customer[] = [
      {
        id: 'c1',
        tenant_id: 't1',
        name: 'محل حلويات السعادة',
        phone: '0501111111',
        customer_type: 'wholesale',
        credit_enabled: true,
        credit_limit: 5000,
        payment_terms_days: 15,
        opening_balance: 200,
        loyalty_points: 0,
        redeemed_points: 0,
        total_spent: 0,
        visits_count: 0,
        last_order_at: null,
        created_at: '2026-09-01T10:00:00.000Z',
      },
    ];

    const orders = [
      {
        id: 'o1',
        customer_id: 'c1',
        customer_phone: '0501111111',
        invoice_number: 'INV-1',
        payment_method: 'credit',
        credit_amount: 400,
        cash_paid: 0,
        card_paid: 0,
        total: 400,
        vat_amount: 52.17,
        due_date: '2026-10-01', // 83 days overdue -> d61_plus
        created_at: '2026-09-15T10:00:00.000Z',
      },
      {
        id: 'o2',
        customer_id: 'c1',
        customer_phone: '0501111111',
        invoice_number: 'INV-2',
        payment_method: 'credit',
        credit_amount: 300,
        cash_paid: 0,
        card_paid: 0,
        total: 300,
        vat_amount: 39.13,
        due_date: '2026-12-10', // 13 days overdue -> d1_30
        created_at: '2026-11-25T10:00:00.000Z',
      },
    ] as Order[];

    const payments = [
      {
        id: 'cp1',
        customer_id: 'c1',
        customer_name: 'محل حلويات السعادة',
        customer_phone: '0501111111',
        amount: 250, // clears 200 opening + 50 of o1
        method: 'transfer',
        payment_date: '2026-12-01',
        created_at: '2026-12-01T10:00:00.000Z',
      },
    ] as CustomerPayment[];

    const report = computeReceivablesAging({
      customers,
      orders,
      creditNotes: [] as CreditNote[],
      payments,
      todayIso,
    });

    expect(report.totals.totalDue).toBe(650);
    expect(report.totals.d61_plus).toBe(350);
    expect(report.totals.d1_30).toBe(300);
    expect(report.totals.current).toBe(0);
    expect(report.totals.totalOverdue).toBe(650);
  });

  it('buckets supplier payables accurately and calculates overdue totals', () => {
    const suppliers: Supplier[] = [
      {
        id: 's1',
        tenant_id: 't1',
        name: 'مورد الفستق',
        phone: '0502222222',
        vat_number: '',
        opening_balance: 100,
        payment_terms_days: 14,
        notes: '',
        created_at: '2026-10-01T10:00:00.000Z',
      },
    ];
    const purchases = [
      {
        id: 'p1',
        supplier_id: 's1',
        supplier_name: 'مورد الفستق',
        reference_number: 'PUR-1',
        purchase_date: '2026-10-20',
        due_date: '2026-11-05', // 48 days overdue -> d31_60
        total: 500,
        paid_amount: 100,
        remaining_amount: 400,
        payment_status: 'partial',
        payments: [],
        created_at: '2026-10-20T10:00:00.000Z',
      },
    ] as unknown as Purchase[];

    const report = computePayablesAging({ suppliers, purchases, todayIso });
    expect(report.totals.current).toBe(100);
    expect(report.totals.d31_60).toBe(400);
    expect(report.totals.totalOverdue).toBe(400);
    expect(report.totals.totalDue).toBe(500);
  });

  it('builds unified cashbook and net VAT settlement summary accurately', () => {
    const orders = [
      {
        id: 'o_cash',
        invoice_number: 'INV-10',
        payment_method: 'cash',
        cash_paid: 115,
        card_paid: 0,
        vat_amount: 15,
        total: 115,
        customer_name: 'عميل مباشر',
        created_at: '2026-12-20T10:00:00.000Z',
      },
    ] as Order[];
    const creditNotes = [
      {
        id: 'cn1',
        credit_note_number: 'CRN-1',
        vat_amount: 3,
        total: 23,
        reason: 'تالف',
        created_at: '2026-12-21T10:00:00.000Z',
      },
    ] as CreditNote[];
    const customerPayments = [
      {
        id: 'cp1',
        customer_name: 'محل النور',
        amount: 200,
        method: 'transfer',
        payment_date: '2026-12-22',
        created_at: '2026-12-22T10:00:00.000Z',
      },
    ] as CustomerPayment[];
    const purchases = [
      {
        id: 'p1',
        reference_number: 'PUR-10',
        purchase_date: '2026-12-20',
        supplier_name: 'مورد السمن',
        vat_amount: 9,
        payments: [{ id: 'pay1', date: '2026-12-22', amount: 69, method: 'transfer', note: '' }],
      },
    ] as unknown as Purchase[];
    const expenses = [
      {
        id: 'e1',
        title: 'كهرباء الفرن',
        category: 'كهرباء ومياه',
        amount: 50,
        expense_date: '2026-12-23',
        created_at: '2026-12-23T08:00:00.000Z',
      },
    ] as Expense[];

    const cashbook = buildUnifiedCashbook({
      orders,
      creditNotes,
      customerPayments,
      purchases,
      expenses,
      fromDate: '2026-12-01',
      toDate: '2026-12-31',
    });

    expect(cashbook.totalInflow).toBe(315); // 115 + 200
    expect(cashbook.totalOutflow).toBe(142); // 23 + 69 + 50
    expect(cashbook.netCashflow).toBe(173);

    const vat = computeVatSummary({
      orders,
      creditNotes,
      purchases,
      fromDate: '2026-12-01',
      toDate: '2026-12-31',
    });
    expect(vat.outputVat).toBe(12); // 15 - 3
    expect(vat.inputVat).toBe(9);
    expect(vat.netVatDue).toBe(3);
  });
});
