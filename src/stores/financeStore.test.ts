import 'fake-indexeddb/auto';
import { beforeAll, describe, expect, it } from 'vitest';
import type { CreditNote, Expense, Order, Purchase } from '../contracts/types';
import { db, DEMO_IDS, seedInitialDemoDataIfEmpty } from '../db/dexie';
import {
  buildEscPosDrawerKickBytes,
  buildEscPosQrCommand,
  buildEscPosReceiptBytes,
} from '../services/escpos';
import { computeManagementKpis } from '../services/mathEngine';
import { useCatalogStore } from './catalogStore';
import { useFinanceStore } from './financeStore';

function hasSubsequence(haystack: Uint8Array, needle: number[]): boolean {
  outer: for (let i = 0; i <= haystack.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return true;
  }
  return false;
}

describe('Phase 5 Finance Store, Management P&L/VAT KPIs & ESC/POS Binary Engine', () => {
  beforeAll(async () => {
    await db.open();
    await seedInitialDemoDataIfEmpty();
    await useCatalogStore.getState().loadCatalog(DEMO_IDS.TENANT_ALASALAH, DEMO_IDS.BRANCH_MAIN_1);
    await useFinanceStore.getState().loadFinance(DEMO_IDS.TENANT_ALASALAH, DEMO_IDS.BRANCH_MAIN_1);
  });

  it('saves purchase with VAT, updates BOM raw_material stock & product cost, settles credit installment, and logs expenses', async () => {
    const matBefore = await db.raw_materials.get(DEMO_IDS.MAT_BEEF);
    const stockBefore = Number(matBefore?.current_stock || 0);
    const today = new Date().toISOString().split('T')[0];

    const finance = useFinanceStore.getState();
    const supplier = await finance.saveSupplier({
      tenantId: DEMO_IDS.TENANT_ALASALAH,
      name: 'مورد اللحوم الممتازة',
      phone: '0551234567',
      vat_number: '300111222333003',
      notes: 'توريد مبرد',
    });

    const purchase = await useFinanceStore.getState().savePurchase({
      tenantId: DEMO_IDS.TENANT_ALASALAH,
      branchId: DEMO_IDS.BRANCH_MAIN_1,
      purchaseDate: today,
      supplierId: supplier.id,
      supplierName: supplier.name,
      category: 'مواد خام ومكونات',
      vatMode: 'exclusive',
      vatRate: 15,
      items: [
        {
          name: matBefore?.name || 'لحم',
          unit: matBefore?.unit || 'كجم',
          qty: 10,
          unit_cost: 22,
          line_total: 220,
          linked_material_id: DEMO_IDS.MAT_BEEF,
          linked_product_id: DEMO_IDS.PROD_1,
          update_product_cost: true,
        },
      ],
      initialPaidAmount: 100,
      paymentMethod: 'transfer',
      notes: 'توريد صباحي',
      actorName: 'المدير',
      decimals: 2,
    });

    expect(purchase.subtotal).toBe(220);
    expect(purchase.vat_amount).toBe(33);
    expect(purchase.total).toBe(253);
    expect(purchase.payment_status).toBe('partial');
    expect(purchase.paid_amount).toBe(100);
    expect(purchase.remaining_amount).toBe(153);

    const matAfter = await db.raw_materials.get(DEMO_IDS.MAT_BEEF);
    expect(Number(matAfter?.current_stock || 0)).toBe(stockBefore + 10);
    expect(Number(matAfter?.unit_cost || 0)).toBe(22);

    const updatedProd = await db.products.get(DEMO_IDS.PROD_1);
    expect(updatedProd?.cost).toBe(22);

    const movements = await db.stock_movements.where('material_id').equals(DEMO_IDS.MAT_BEEF).toArray();
    expect(
      movements.some((m) => m.ref_id === purchase.reference_number && m.reason_type === 'purchase' && m.delta_qty === 10)
    ).toBe(true);

    // Settle remaining 153 SAR
    await useFinanceStore.getState().addPurchasePayment({
      purchaseId: purchase.id,
      amount: 153,
      method: 'cash',
      date: today,
      note: 'سداد نهائي',
      decimals: 2,
    });

    const settled = await db.purchases.get(purchase.id);
    expect(settled?.payment_status).toBe('paid');
    expect(settled?.paid_amount).toBe(253);
    expect(settled?.remaining_amount).toBe(0);
    expect(settled?.payments).toHaveLength(2);

    // Expense CRUD + outbox
    const expense = await useFinanceStore.getState().saveExpense({
      tenantId: DEMO_IDS.TENANT_ALASALAH,
      branchId: DEMO_IDS.BRANCH_MAIN_1,
      title: 'فاتورة كهرباء الفرع',
      category: 'كهرباء ومياه',
      amount: 450,
      expense_date: today,
      notes: 'شهر حالي',
      decimals: 2,
    });
    expect(useFinanceStore.getState().expenses.some((e) => e.id === expense.id)).toBe(true);
    expect(await db.expenses.get(expense.id)).toBeDefined();

    await useFinanceStore.getState().deleteExpense(expense.id, DEMO_IDS.TENANT_ALASALAH);
    expect(useFinanceStore.getState().expenses.some((e) => e.id === expense.id)).toBe(false);
    expect(await db.expenses.get(expense.id)).toBeUndefined();
  });

  it('computes management P&L, VAT return & operating cashflow accurately', () => {
    const today = '2026-11-29';
    const order = {
      id: 'ord-1',
      total: 115,
      vat_amount: 15,
      total_cost: 40,
      created_at: `${today}T12:00:00.000Z`,
    } as Order;
    const creditNote = {
      id: 'cn-1',
      total: 23,
      vat_amount: 3,
      total_cost: 8,
      created_at: `${today}T14:00:00.000Z`,
    } as CreditNote;
    const purchase = {
      id: 'pur-1',
      vat_amount: 10,
      purchase_date: today,
      payments: [{ id: 'pay-1', date: today, amount: 50, method: 'transfer', note: '' }],
    } as unknown as Purchase;
    const expense = {
      id: 'exp-1',
      amount: 20,
      expense_date: today,
    } as Expense;

    const kpis = computeManagementKpis({
      orders: [order],
      creditNotes: [creditNote],
      expenses: [expense],
      purchasesInPeriod: [purchase],
      allPurchasesForCashflow: [purchase],
      isDateInPeriod: (d) => d.slice(0, 10) === today,
      decimals: 2,
    });

    // Net sales ex VAT = (115 - 15) - (23 - 3) = 80
    expect(kpis.netSalesExVat).toBe(80);
    // Net COGS = 40 - 8 = 32
    expect(kpis.totalCogs).toBe(32);
    expect(kpis.totalExpenses).toBe(20);
    // Net profit = 80 - 32 - 20 = 28
    expect(kpis.netProfit).toBe(28);
    // Output VAT = 15 - 3 = 12, Input VAT = 10 -> netVatDue = 2
    expect(kpis.outputVat).toBe(12);
    expect(kpis.inputVat).toBe(10);
    expect(kpis.netVatDue).toBe(2);
    // Operating cashflow = (115 - 23) - 50 (purchase payment) - 20 (expense) = 22
    expect(kpis.netOperatingCashflow).toBe(22);
  });

  it('generates ESC/POS binary bytes with GS ( k ZATCA QR, auto-cut, and conditional cash drawer kick', async () => {
    const tenant = (await db.tenants.get(DEMO_IDS.TENANT_ALASALAH))!;
    expect(tenant).toBeDefined();

    const cashOrder: Order = {
      id: 'ord-cash',
      client_event_id: 'evt-cash-1',
      tenant_id: tenant.id,
      branch_id: DEMO_IDS.BRANCH_MAIN_1,
      shift_id: 'shift-1',
      invoice_number: 'INV-1001',
      pager_number: '101',
      source: 'POS',
      order_type: 'dine_in',
      table_number: '4',
      customer_name: 'أحمد',
      customer_phone: '',
      notes: '',
      items: [
        {
          cart_key: 'p1',
          product_id: 'p1',
          name_ar: 'برجر',
          name_en: 'Burger',
          emoji: '🍔',
          qty: 2,
          unit_price: 25,
          unit_cost: 10,
          modifiers: [],
          removals: [],
          item_note: '',
        },
      ],
      subtotal: 50,
      discount_amount: 0,
      coupon_code: null,
      loyalty_points_redeemed: 0,
      vat_amount: 7.5,
      total: 57.5,
      total_cost: 20,
      payment_method: 'cash',
      cash_paid: 57.5,
      card_paid: 0,
      cash_received: 100,
      cash_change: 42.5,
      cashier_staff_id: DEMO_IDS.STAFF_CASHIER_1,
      cashier_name: 'كاشير',
      zatca_icv: 1,
      zatca_uuid: '00000000-0000-4000-8000-000000000001',
      zatca_hash: null,
      zatca_pih: null,
      zatca_status: 'pending_report',
      zatca_xml: null,
      created_at: '2026-11-29T10:00:00.000Z',
    };

    const qrBytes = buildEscPosQrCommand('TEST-QR');
    // GS ( k Model 2 header
    expect(hasSubsequence(qrBytes, [0x1d, 0x28, 0x6b, 0x04, 0x00, 0x31, 0x41, 0x32, 0x00])).toBe(true);

    const cashBytes = buildEscPosReceiptBytes(cashOrder, tenant, {
      driver: 'webusb',
      paperWidth: 80,
      baudRate: 9600,
      proxyUrl: 'http://127.0.0.1:9100/print',
      autoCut: true,
      drawerKick: true,
      autoPrint: false,
    });
    // ESC @ initialize
    expect(cashBytes[0]).toBe(0x1b);
    expect(cashBytes[1]).toBe(0x40);
    // GS V 66 0 cut + ESC p drawer kick present
    expect(hasSubsequence(cashBytes, [0x1d, 0x56, 0x42, 0x00])).toBe(true);
    expect(hasSubsequence(cashBytes, Array.from(buildEscPosDrawerKickBytes()))).toBe(true);

    const cardBytes = buildEscPosReceiptBytes(
      { ...cashOrder, payment_method: 'card', cash_received: 0, cash_change: 0 },
      tenant,
      {
        driver: 'proxy',
        paperWidth: 58,
        baudRate: 9600,
        proxyUrl: 'http://127.0.0.1:9100/print',
        autoCut: true,
        drawerKick: true,
        autoPrint: false,
      }
    );
    // Drawer kick should NOT fire for card payment
    expect(hasSubsequence(cardBytes, Array.from(buildEscPosDrawerKickBytes()))).toBe(false);
  });
});
