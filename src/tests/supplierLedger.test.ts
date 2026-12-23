import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Purchase, Supplier, Tenant } from '../contracts/types';
import { db } from '../db/dexie';
import {
  buildSupplierStatementDocument,
  computeSupplierBalanceSummary,
} from '../services/supplierLedger';
import { useFinanceStore } from '../stores/financeStore';

const makeTenant = (): Tenant =>
  ({
    id: 'tenant_ap_1',
    slug: 'halawa-ap',
    name_ar: 'معمل وحلويات الأصالة',
    name_en: 'Al-Asalah Sweets',
    business_type: 'مخبز وحلويات',
    currency_code: 'SAR',
    currency_symbol: 'ر.س',
    vat_mode: 'exclusive',
    vat_rate: 15,
  }) as Tenant;

const makeSupplier = (overrides: Partial<Supplier> = {}): Supplier => ({
  id: 'sup_1',
  tenant_id: 'tenant_ap_1',
  name: 'شركة الشام للمكسرات والفستق',
  phone: '0501234567',
  vat_number: '300145678900003',
  opening_balance: 500,
  payment_terms_days: 14,
  credit_limit: 10000,
  notes: '',
  created_at: '2026-11-01T10:00:00.000Z',
  ...overrides,
});

const makePurchase = (overrides: Partial<Purchase>): Purchase => ({
  id: overrides.id || 'pur_1',
  client_event_id: overrides.client_event_id || `evt_${overrides.id || 'pur_1'}`,
  tenant_id: 'tenant_ap_1',
  branch_id: 'br_1',
  reference_number: overrides.reference_number || 'PUR-1001',
  purchase_date: overrides.purchase_date || '2026-11-01',
  due_date: overrides.due_date ?? null,
  supplier_id: 'sup_1',
  supplier_name: 'شركة الشام للمكسرات والفستق',
  category: 'مواد خام ومكونات',
  vat_mode: 'exclusive',
  vat_rate: 15,
  items: [
    {
      name: 'فستق حلبي أخضر',
      unit: 'كجم',
      qty: 5,
      unit_cost: 90,
      line_total: 450,
      linked_material_id: null,
      linked_product_id: null,
      update_product_cost: false,
    },
  ],
  subtotal: 450,
  vat_amount: 67.5,
  total: 517.5,
  paid_amount: 0,
  remaining_amount: 517.5,
  payment_status: 'unpaid',
  payments: [],
  notes: '',
  created_at: overrides.created_at || '2026-11-01T12:00:00.000Z',
  ...overrides,
});

describe('Batch 1: Supplier Accounts Payable Ledger, Statements & FIFO Bulk Payment', () => {
  beforeEach(async () => {
    await db.delete();
    await db.open();
    useFinanceStore.setState({ suppliers: [], purchases: [] });
  });

  it('computes opening balance, total invoiced, paid, due, and overdue accurately', () => {
    const supplier = makeSupplier({ opening_balance: 500, payment_terms_days: 14 });
    const purchases: Purchase[] = [
      makePurchase({
        id: 'p1',
        reference_number: 'PUR-1001',
        purchase_date: '2026-11-01', // due 2026-11-15 (overdue relative to 2026-12-23)
        total: 1000,
        paid_amount: 400,
        remaining_amount: 600,
        payment_status: 'partial',
        payments: [{ id: 'pay1', date: '2026-11-05', amount: 400, method: 'transfer', note: '' }],
      }),
      makePurchase({
        id: 'p2',
        reference_number: 'PUR-1002',
        purchase_date: '2026-12-15',
        due_date: '2026-12-30', // not overdue yet
        total: 800,
        paid_amount: 0,
        remaining_amount: 800,
        payment_status: 'unpaid',
      }),
    ];

    const summary = computeSupplierBalanceSummary({
      supplier,
      purchases,
      decimals: 2,
      todayIso: '2026-12-23',
    });

    expect(summary.openingBalance).toBe(500);
    expect(summary.totalInvoiced).toBe(1800);
    expect(summary.totalPaid).toBe(400);
    expect(summary.currentBalance).toBe(1900); // 500 + 1800 - 400
    expect(summary.overdueAmount).toBe(600);
    expect(summary.overdueInvoicesCount).toBe(1);
    expect(summary.openInvoicesCount).toBe(2);
    expect(summary.status).toBe('overdue');
  });

  it('builds chronological supplier statement document with accurate running balance', () => {
    const supplier = makeSupplier({ opening_balance: 200 });
    const purchases: Purchase[] = [
      makePurchase({
        id: 'p1',
        reference_number: 'PUR-1001',
        purchase_date: '2026-12-01',
        total: 500,
        paid_amount: 300,
        remaining_amount: 200,
        payment_status: 'partial',
        payments: [{ id: 'pay1', date: '2026-12-05', amount: 300, method: 'cash', note: 'دفعة أولى' }],
      }),
    ];

    const doc = buildSupplierStatementDocument({
      supplier,
      purchases,
      tenant: makeTenant(),
      branchName: 'الفرع الرئيسي',
    });

    expect(doc.kind).toBe('supplier');
    expect(doc.rows.length).toBe(3);
    expect(doc.rows[0].ref).toBe('OPEN');
    expect(doc.rows[0].balance).toBe(200);
    expect(doc.rows[1].debit).toBe(500);
    expect(doc.rows[1].balance).toBe(700);
    expect(doc.rows[2].credit).toBe(300);
    expect(doc.rows[2].balance).toBe(400);
    expect(doc.csvRows.length).toBe(3);
  });

  it('allocates bulk supplier payment across oldest unpaid invoices using FIFO', async () => {
    const sup = await useFinanceStore.getState().saveSupplier({
      tenantId: 'tenant_ap_1',
      name: 'مورد الدقيق الفاخر',
      phone: '0551112233',
      vat_number: '310000000000003',
      opening_balance: 0,
      payment_terms_days: 10,
      credit_limit: 5000,
      notes: '',
    });

    const p1 = makePurchase({
      id: 'fifo_p1',
      reference_number: 'PUR-2001',
      purchase_date: '2026-11-01',
      supplier_id: sup.id,
      supplier_name: sup.name,
      total: 300,
      paid_amount: 0,
      remaining_amount: 300,
      payment_status: 'unpaid',
    });
    const p2 = makePurchase({
      id: 'fifo_p2',
      reference_number: 'PUR-2002',
      purchase_date: '2026-12-01',
      supplier_id: sup.id,
      supplier_name: sup.name,
      total: 500,
      paid_amount: 0,
      remaining_amount: 500,
      payment_status: 'unpaid',
    });
    await db.purchases.bulkPut([p1, p2]);
    useFinanceStore.setState({ purchases: [p2, p1] });

    const res = await useFinanceStore.getState().recordSupplierBulkPayment({
      tenantId: 'tenant_ap_1',
      supplierId: sup.id,
      amount: 450,
      method: 'transfer',
      date: '2026-12-23',
      note: 'حوالة بنكية #991',
      decimals: 2,
    });

    expect(res.ok).toBe(true);
    expect(res.allocatedCount).toBe(2);
    expect(res.totalAllocated).toBe(450);
    expect(res.remainingUnallocated).toBe(0);
    expect(res.affectedReferences).toEqual(['PUR-2001', 'PUR-2002']);

    const after1 = await db.purchases.get('fifo_p1');
    const after2 = await db.purchases.get('fifo_p2');
    expect(after1?.payment_status).toBe('paid');
    expect(after1?.remaining_amount).toBe(0);
    expect(after2?.payment_status).toBe('partial');
    expect(after2?.paid_amount).toBe(150);
    expect(after2?.remaining_amount).toBe(350);
  });
});
