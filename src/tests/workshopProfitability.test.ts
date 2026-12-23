import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type {
  Customer,
  CustomerPayment,
  Expense,
  Order,
  Product,
  ProductRecipe,
  Purchase,
  RawMaterial,
  RecurringExpenseTemplate,
  Tenant,
  WasteLog,
} from '../contracts/types';
import { getDefaultMenuDesignConfig, getDefaultQRDesign } from '../contracts/types';
import { db, DEMO_IDS, seedInitialDemoDataIfEmpty } from '../db/dexie';
import {
  getMissingRecurringTemplatesForMonth,
  mapOcrInvoiceToExpenseDraft,
} from '../services/expenseHelpers';
import {
  buildMonthlyPnlCsvRows,
  buildOwnerDailyPulseWhatsAppMessage,
  computeCashFlowSummary,
  computeMonthlyPnlAndBreakEven,
  computeProductProfitabilityReport,
  detectBomCostDrift,
} from '../services/financialAnalysis';
import { useFinanceStore } from '../stores/financeStore';

function makeTenant(): Tenant {
  const now = new Date().toISOString();
  return {
    id: DEMO_IDS.TENANT_ALASALAH,
    slug: 'halawa-workshop',
    name_ar: 'معمل حلويات الشرق',
    name_en: 'Al-Sharq Sweets',
    business_type: 'محل حلويات ومخبوزات',
    logo_url: '',
    logo_emoji: '🧁',
    primary_color: '#1E4D3B',
    accent_color: '#D97706',
    vat_number: '310123456700003',
    cr_number: '1010101010',
    address: 'الرياض',
    phone: '0501234567',
    footer_note: 'أهلاً بكم',
    currency_code: 'SAR',
    currency_symbol: 'ر.س',
    vat_mode: 'exclusive',
    vat_rate: 15,
    table_count: 1,
    plan_id: 'enterprise',
    subscription_status: 'active',
    expires_at: '2028-01-01',
    feature_overrides: null,
    menu_design: getDefaultMenuDesignConfig(),
    qr_design: getDefaultQRDesign(),
    zatca_config: {
      env: 'sandbox',
      icv: 1,
      last_pih: 'genesis',
      street: '',
      building: '',
      district: '',
      city: 'الرياض',
      postal_code: '',
      proxy_url: '',
    },
    created_at: now,
    updated_at: now,
  };
}

describe('Sweets Workshop Batch 1 — Waste P&L, Real Cash Flow, Profitability, BOM Cost Drift & Recurring/OCR Expenses', () => {
  it('subtracts waste cost from Daily Pulse and Monthly P&L and computes true Cash Flow vs Paper Profit', () => {
    const orders: Order[] = [
      {
        id: 'o1',
        client_event_id: 'e1',
        tenant_id: DEMO_IDS.TENANT_ALASALAH,
        branch_id: DEMO_IDS.BRANCH_MAIN_1,
        shift_id: null,
        invoice_number: 'INV-1',
        pager_number: '#1',
        source: 'POS',
        order_type: 'takeaway',
        table_number: '',
        customer_id: 'c1',
        customer_name: 'متجر الهدى',
        customer_phone: '0551112222',
        notes: '',
        items: [
          {
            cart_key: 'p1',
            product_id: 'p1',
            name_ar: 'بقلاوة فستق',
            name_en: 'Baklava',
            emoji: '🥮',
            qty: 10,
            unit_price: 100,
            unit_cost: 40,
            modifiers: [],
            removals: [],
            item_note: '',
          },
        ],
        subtotal: 1000,
        discount_amount: 0,
        coupon_code: null,
        vat_amount: 150,
        total: 1150,
        total_cost: 400,
        payment_method: 'credit',
        cash_paid: 150,
        card_paid: 0,
        credit_amount: 1000,
        due_date: '2026-06-05',
        pricing_tier: 'wholesale',
        cash_received: 150,
        cash_change: 0,
        cashier_staff_id: 's1',
        cashier_name: 'خالد',
        zatca_icv: 1,
        zatca_uuid: null,
        zatca_hash: null,
        zatca_pih: null,
        zatca_status: 'reported',
        created_at: '2026-06-15T10:00:00.000Z',
      },
    ];

    const expenses: Expense[] = [
      {
        id: 'ex1',
        client_event_id: 'ee1',
        tenant_id: DEMO_IDS.TENANT_ALASALAH,
        branch_id: DEMO_IDS.BRANCH_MAIN_1,
        title: 'إيجار المعمل',
        category: 'إيجار',
        cost_type: 'fixed',
        amount: 300,
        expense_date: '2026-06-01',
        notes: '',
        created_at: '2026-06-01T08:00:00.000Z',
      },
    ];

    const wasteLogs: WasteLog[] = [
      {
        id: 'w1',
        client_event_id: 'ew1',
        tenant_id: DEMO_IDS.TENANT_ALASALAH,
        branch_id: DEMO_IDS.BRANCH_MAIN_1,
        kind: 'product',
        item_id: 'p1',
        item_name: 'بقلاوة فستق',
        unit: 'كجم',
        qty: 2,
        unit_cost: 40,
        total_cost: 80,
        reason: 'overproduction',
        waste_date: '2026-06-15',
        actor_name: 'خالد',
        notes: 'فائض آخر اليوم',
        created_at: '2026-06-15T21:00:00.000Z',
      },
    ];

    const purchases: Purchase[] = [
      {
        id: 'pur1',
        client_event_id: 'epur1',
        tenant_id: DEMO_IDS.TENANT_ALASALAH,
        branch_id: DEMO_IDS.BRANCH_MAIN_1,
        reference_number: 'PUR-1',
        purchase_date: '2026-06-15',
        supplier_id: 'sup1',
        supplier_name: 'مورد الفستق',
        category: 'مواد خام ومكونات',
        vat_mode: 'exclusive',
        vat_rate: 15,
        items: [],
        subtotal: 500,
        vat_amount: 75,
        total: 575,
        paid_amount: 200,
        remaining_amount: 375,
        payment_status: 'partial',
        payments: [{ id: 'pp1', date: '2026-06-15', amount: 200, method: 'cash', note: '' }],
        notes: '',
        created_at: '2026-06-15T09:00:00.000Z',
      },
    ];

    const customer: Customer = {
      id: 'c1',
      tenant_id: DEMO_IDS.TENANT_ALASALAH,
      name: 'متجر الهدى',
      phone: '0551112222',
      customer_type: 'wholesale',
      credit_enabled: true,
      credit_limit: 5000,
      payment_terms_days: 15,
      opening_balance: 0,
      loyalty_points: 0,
      redeemed_points: 0,
      total_spent: 1150,
      visits_count: 1,
      last_order_at: '2026-06-15T10:00:00.000Z',
      created_at: '2026-06-01T00:00:00.000Z',
    };

    const payments: CustomerPayment[] = [
      {
        id: 'cp1',
        client_event_id: 'ecp1',
        tenant_id: DEMO_IDS.TENANT_ALASALAH,
        branch_id: DEMO_IDS.BRANCH_MAIN_1,
        shift_id: null,
        customer_id: 'c1',
        customer_name: 'متجر الهدى',
        customer_phone: '0551112222',
        amount: 250,
        method: 'transfer',
        payment_date: '2026-06-15',
        reference_note: '',
        actor_staff_id: null,
        actor_name: 'خالد',
        created_at: '2026-06-15T15:00:00.000Z',
      },
    ];

    const pnl = computeMonthlyPnlAndBreakEven({
      monthKey: '2026-06',
      todayIso: '2026-06-15',
      orders,
      creditNotes: [],
      expenses,
      purchases,
      wasteLogs,
      workingDays: 30,
      decimals: 2,
    });

    // Net Revenue = 1000, COGS = 400 -> Gross Profit = 600
    // Fixed = 300, Waste = 80 -> Operating Net Profit = 600 - 300 - 80 = 220
    expect(pnl.wasteCost).toBe(80);
    expect(pnl.operatingNetProfit).toBe(220);
    // Today: Sales 1000 - COGS 400 - Waste 80 - DailyFixed (300/30=10) = 510
    expect(pnl.breakEven.todayWasteCost).toBe(80);
    expect(pnl.breakEven.todayNetProfit).toBe(510);

    const csv = buildMonthlyPnlCsvRows(pnl, 'SAR');
    expect(csv.rows.some((r) => String(r[1]).includes('الهالك'))).toBe(true);

    const cashFlow = computeCashFlowSummary({
      monthKey: '2026-06',
      todayIso: '2026-06-15',
      orders,
      creditNotes: [],
      expenses,
      purchases,
      customers: [customer],
      customerPayments: payments,
      decimals: 2,
    });

    // Cash In = 150 (down payment) + 250 (collection) = 400
    // Cash Out = 200 (purchase payment) + 300 (rent expense on June 1) = 500
    expect(cashFlow.totalCashIn).toBe(400);
    expect(cashFlow.totalCashOut).toBe(500);
    expect(cashFlow.netCashFlow).toBe(-100);
    expect(cashFlow.todayCashIn).toBe(400);
    expect(cashFlow.todayCashOut).toBe(200);
    expect(cashFlow.todayNetCash).toBe(200);
    // Remaining receivable from customer: 1000 - 250 = 750 (all overdue since due_date 2026-06-05 < 2026-06-15)
    expect(cashFlow.totalReceivablesFromCustomers).toBe(750);
    expect(cashFlow.overdueReceivablesFromCustomers).toBe(750);
    expect(cashFlow.totalPayablesToSuppliers).toBe(375);

    const pulseMsg = buildOwnerDailyPulseWhatsAppMessage({
      tenant: makeTenant(),
      pnl,
      cashFlow,
    });
    expect(pulseMsg).toContain('يوم رابح');
    expect(pulseMsg).toContain('الهالك والتالف');
    expect(pulseMsg).toContain('750');
  });

  it('classifies product profitability (star / loss / plowhorse) and detects BOM cost drift when material prices rise', () => {
    const products: Product[] = [
      {
        id: 'p-star',
        tenant_id: DEMO_IDS.TENANT_ALASALAH,
        category_id: 'c1',
        name_ar: 'كنافة بالقشطة',
        name_en: 'Kunafa',
        description: '',
        barcode: '',
        emoji: '🍮',
        image_url: '',
        price: 100,
        cost: 30,
        calories: null,
        tags: { spicy: false, isNew: false, veg: true },
        allergens: [],
        modifiers: [],
        removals: [],
        available: true,
        updated_at: '2026-06-01T00:00:00Z',
      },
      {
        id: 'p-loss',
        tenant_id: DEMO_IDS.TENANT_ALASALAH,
        category_id: 'c1',
        name_ar: 'علبة مكسرات فاخرة',
        name_en: 'Nuts Box',
        description: '',
        barcode: '',
        emoji: '🥜',
        image_url: '',
        price: 50,
        cost: 55,
        calories: null,
        tags: { spicy: false, isNew: false, veg: true },
        allergens: [],
        modifiers: [],
        removals: [],
        available: true,
        updated_at: '2026-06-01T00:00:00Z',
      },
    ];

    const orders: Order[] = [
      {
        id: 'o2',
        client_event_id: 'e2',
        tenant_id: DEMO_IDS.TENANT_ALASALAH,
        branch_id: DEMO_IDS.BRANCH_MAIN_1,
        shift_id: null,
        invoice_number: 'INV-2',
        pager_number: '#2',
        source: 'POS',
        order_type: 'takeaway',
        table_number: '',
        customer_name: '',
        customer_phone: '',
        notes: '',
        items: [
          {
            cart_key: 'p-star',
            product_id: 'p-star',
            name_ar: 'كنافة بالقشطة',
            name_en: 'Kunafa',
            emoji: '🍮',
            qty: 12,
            unit_price: 100,
            unit_cost: 30,
            modifiers: [],
            removals: [],
            item_note: '',
          },
          {
            cart_key: 'p-loss',
            product_id: 'p-loss',
            name_ar: 'علبة مكسرات فاخرة',
            name_en: 'Nuts Box',
            emoji: '🥜',
            qty: 3,
            unit_price: 50,
            unit_cost: 55,
            modifiers: [],
            removals: [],
            item_note: '',
          },
        ],
        subtotal: 1350,
        discount_amount: 0,
        coupon_code: null,
        vat_amount: 0,
        total: 1350,
        total_cost: 525,
        payment_method: 'cash',
        cash_paid: 1350,
        card_paid: 0,
        cash_received: 1350,
        cash_change: 0,
        cashier_staff_id: 's1',
        cashier_name: 'خالد',
        zatca_icv: 2,
        zatca_uuid: null,
        zatca_hash: null,
        zatca_pih: null,
        zatca_status: 'reported',
        created_at: '2026-06-15T12:00:00.000Z',
      },
    ];

    const prof = computeProductProfitabilityReport({
      monthKey: '2026-06',
      orders,
      creditNotes: [],
      products,
    });
    expect(prof[0]?.productId).toBe('p-star');
    expect(prof[0]?.classification).toBe('star');
    expect(prof[1]?.productId).toBe('p-loss');
    expect(prof[1]?.classification).toBe('loss');

    // BOM Cost Drift after pistachio price jumps from 0.08/g to 0.14/g
    const rawMaterials: RawMaterial[] = [
      {
        id: 'm-pist',
        tenant_id: DEMO_IDS.TENANT_ALASALAH,
        branch_id: DEMO_IDS.BRANCH_MAIN_1,
        name: 'فستق حلبي',
        category: 'مكسرات',
        unit: 'جم',
        current_stock: 5000,
        min_threshold: 500,
        unit_cost: 0.14,
        updated_at: '2026-06-15T00:00:00Z',
      },
    ];
    const recipes: ProductRecipe[] = [
      {
        id: 'r1',
        tenant_id: DEMO_IDS.TENANT_ALASALAH,
        product_id: 'p-star',
        material_id: 'm-pist',
        qty_per_unit: 400, // 400g * 0.14 = 56 SAR (up from stored cost 30 SAR!)
      },
    ];

    const drifts = detectBomCostDrift({
      products,
      productRecipes: recipes,
      rawMaterials,
      onlyMaterialIds: ['m-pist'],
    });
    expect(drifts).toHaveLength(1);
    expect(drifts[0]).toMatchObject({
      productId: 'p-star',
      storedCost: 30,
      newBomCost: 56,
      costDelta: 26,
      oldMarginPct: 70,
      newMarginPct: 44,
    });
  });

  it('deduplicates recurring monthly fixed expenses and maps Vision OCR receipt to an expense draft', () => {
    const templates: RecurringExpenseTemplate[] = [
      { id: 't1', title: 'إيجار المعمل', category: 'إيجار', amount: 4500, active: true },
      { id: 't2', title: 'رواتب العمال', category: 'رواتب', amount: 6500, active: true },
      { id: 't3', title: 'موقوف مؤقتاً', category: 'أخرى', amount: 500, active: false },
    ];
    const existing: Expense[] = [
      {
        id: 'ex1',
        client_event_id: 'ce1',
        tenant_id: DEMO_IDS.TENANT_ALASALAH,
        branch_id: DEMO_IDS.BRANCH_MAIN_1,
        title: 'إيجار المعمل',
        category: 'إيجار',
        cost_type: 'fixed',
        amount: 4500,
        expense_date: '2026-06-01',
        notes: '',
        created_at: '2026-06-01T00:00:00Z',
      },
    ];
    const missing = getMissingRecurringTemplatesForMonth(templates, existing, '2026-06');
    expect(missing.map((m) => m.id)).toEqual(['t2']);

    const draft = mapOcrInvoiceToExpenseDraft({
      supplier_name: 'شركة الغاز والأفران',
      supplier_phone: '',
      supplier_vat_number: '',
      invoice_number: 'GAS-882',
      purchase_date: '2026-06-15',
      vat_mode: 'inclusive',
      vat_rate: 15,
      subtotal: 150,
      vat_amount: 22.5,
      total: 172.5,
      confidence: 'high',
      notes: 'تعبئة أسطوانات غاز',
      items: [],
    });
    expect(draft.category).toBe('كهرباء ومياه');
    expect(draft.costType).toBe('variable');
    expect(draft.amount).toBe(172.5);
    expect(draft.notes).toContain('GAS-882');
  });

  it('persists WasteLog in Dexie and maintains 1:1 TS<->SQL parity with public.waste_logs in 001_schema_rls_rpc.sql', async () => {
    await db.open();
    await seedInitialDemoDataIfEmpty();
    const saved = await useFinanceStore.getState().saveWasteLog({
      tenantId: DEMO_IDS.TENANT_ALASALAH,
      branchId: DEMO_IDS.BRANCH_MAIN_1,
      kind: 'product',
      item_id: DEMO_IDS.PROD_1,
      item_name: 'صينية بسبوسة بالقشطة',
      unit: 'كجم',
      qty: 1.5,
      unit_cost: 30,
      reason: 'overproduction',
      waste_date: '2026-06-15',
      actor_name: 'خالد',
      notes: 'متبقي نهاية اليوم',
    });
    expect(saved.total_cost).toBe(45);
    expect(await db.waste_logs.get(saved.id)).toBeDefined();

    await useFinanceStore.getState().deleteWasteLog(saved.id, DEMO_IDS.TENANT_ALASALAH);
    expect(await db.waste_logs.get(saved.id)).toBeUndefined();

    const sql = readFileSync(resolve(process.cwd(), 'supabase/migrations/001_schema_rls_rpc.sql'), 'utf8');
    const typesSrc = readFileSync(resolve(process.cwd(), 'src/contracts/types.ts'), 'utf8');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS public.waste_logs');
    expect(sql).toContain('ALTER TABLE public.waste_logs ENABLE ROW LEVEL SECURITY;');

    const sqlMatch = /CREATE TABLE IF NOT EXISTS public\.waste_logs\s*\(([\s\S]*?)\r?\n\);/.exec(sql);
    const tsMatch = /export interface WasteLog\s*\{([\s\S]*?)\r?\n\}/.exec(typesSrc);
    expect(sqlMatch).not.toBeNull();
    expect(tsMatch).not.toBeNull();

    const sqlCols = sqlMatch![1]
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('--') && !/^(PRIMARY KEY|UNIQUE|CHECK|CONSTRAINT|FOREIGN KEY)\b/i.test(l))
      .map((l) => /^(\w+)\s+/.exec(l)![1])
      .sort();
    const tsCols = tsMatch![1]
      .split(/\r?\n/)
      .map((l) => /^\s{2}(\w+)\??:/.exec(l)?.[1])
      .filter((x): x is string => Boolean(x))
      .sort();

    expect(tsCols).toEqual(sqlCols);
  });
});
