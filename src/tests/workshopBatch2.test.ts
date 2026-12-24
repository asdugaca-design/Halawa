import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type {
  CreditNote,
  Order,
  PreOrder,
  Product,
  ProductionBatch,
  Tenant,
  WasteLog,
} from '../contracts/types';
import { getDefaultMenuDesignConfig, getDefaultQRDesign } from '../contracts/types';
import { db, DEMO_IDS, seedInitialDemoDataIfEmpty } from '../db/dexie';
import {
  buildPreOrderWhatsAppMessage,
  computeDailyProductionReconciliation,
  computeProductionYieldMetrics,
  summarizePreOrders,
} from '../services/workshopOps';
import { useCatalogStore } from '../stores/catalogStore';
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

function extractSqlTableCols(sql: string, tableName: string): string[] {
  const re = new RegExp(`CREATE TABLE IF NOT EXISTS public\\.${tableName}\\s*\\(([\\s\\S]*?)\\r?\\n\\);`);
  const match = re.exec(sql);
  expect(match).not.toBeNull();
  return match![1]
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('--') && !/^(PRIMARY KEY|UNIQUE|CHECK|CONSTRAINT|FOREIGN KEY)\b/i.test(l))
    .map((l) => /^(\w+)\s+/.exec(l)![1])
    .sort();
}

function extractTsInterfaceCols(typesSrc: string, ifaceName: string): string[] {
  const re = new RegExp(`export interface ${ifaceName}\\s*\\{([\\s\\S]*?)\\r?\\n\\}`);
  const match = re.exec(typesSrc);
  expect(match).not.toBeNull();
  return match![1]
    .split(/\r?\n/)
    .map((l) => /^\s{2}(\w+)\??:/.exec(l)?.[1])
    .filter((x): x is string => Boolean(x))
    .sort();
}

describe('Sweets Workshop Batch 2 — Daily Production Yield/Reconciliation & Events Pre-Orders', () => {
  it('computes oven shrinkage, syrup weight gain, and true actual unit cost after baking', () => {
    const baked = computeProductionYieldMetrics(10, 8.5, 170, 2);
    expect(baked.shrinkageQty).toBe(1.5);
    expect(baked.shrinkagePct).toBe(15);
    expect(baked.actualUnitCost).toBe(20); // 170 / 8.5 = 20 SAR/kg true cost

    const syruped = computeProductionYieldMetrics(10, 11, 220, 2);
    expect(syruped.shrinkageQty).toBe(-1);
    expect(syruped.shrinkagePct).toBe(-10); // gained 10% weight from syrup
    expect(syruped.actualUnitCost).toBe(20); // 220 / 11 = 20 SAR/kg
  });

  it('reconciles Produced vs Net Sold (minus Credit Notes) vs Logged Waste and flags anomalies', () => {
    const products: Product[] = [
      {
        id: 'p-baklava',
        tenant_id: DEMO_IDS.TENANT_ALASALAH,
        category_id: 'c1',
        name_ar: 'بقلاوة فستق',
        name_en: 'Pistachio Baklava',
        description: '',
        price: 120,
        cost: 45,
        emoji: '🥮',
        image_url: '',
        calories: 0,
        tags: { spicy: false, isNew: false, veg: false },
        allergens: [],
        modifiers: [],
        removals: [],
        available: true,
        barcode: '',
        updated_at: '2026-06-15T00:00:00Z',
      },
      {
        id: 'p-kunafa',
        tenant_id: DEMO_IDS.TENANT_ALASALAH,
        category_id: 'c1',
        name_ar: 'كنافة نابلسية',
        name_en: 'Nabulsi Kunafa',
        description: '',
        price: 85,
        cost: 30,
        emoji: '🧀',
        image_url: '',
        calories: 0,
        tags: { spicy: false, isNew: false, veg: false },
        allergens: [],
        modifiers: [],
        removals: [],
        available: true,
        barcode: '',
        updated_at: '2026-06-15T00:00:00Z',
      },
      {
        id: 'p-basbousa',
        tenant_id: DEMO_IDS.TENANT_ALASALAH,
        category_id: 'c1',
        name_ar: 'بسبوسة قشطة',
        name_en: 'Basbousa',
        description: '',
        price: 60,
        cost: 20,
        emoji: '🍮',
        image_url: '',
        calories: 0,
        tags: { spicy: false, isNew: false, veg: false },
        allergens: [],
        modifiers: [],
        removals: [],
        available: true,
        barcode: '',
        updated_at: '2026-06-15T00:00:00Z',
      },
    ];

    const batches: ProductionBatch[] = [
      {
        id: 'b1',
        client_event_id: 'eb1',
        tenant_id: DEMO_IDS.TENANT_ALASALAH,
        branch_id: DEMO_IDS.BRANCH_MAIN_1,
        product_id: 'p-baklava',
        product_name: 'بقلاوة فستق',
        unit: 'كجم',
        planned_qty: 12,
        actual_qty: 10,
        shrinkage_pct: 16.7,
        bom_cost_total: 450,
        unit_cost_actual: 45,
        deducted_bom: true,
        production_date: '2026-06-15',
        actor_name: 'الشيف',
        notes: '',
        created_at: '2026-06-15T06:00:00Z',
      },
      {
        id: 'b2',
        client_event_id: 'eb2',
        tenant_id: DEMO_IDS.TENANT_ALASALAH,
        branch_id: DEMO_IDS.BRANCH_MAIN_1,
        product_id: 'p-kunafa',
        product_name: 'كنافة نابلسية',
        unit: 'صينية',
        planned_qty: 5,
        actual_qty: 5,
        shrinkage_pct: 0,
        bom_cost_total: 150,
        unit_cost_actual: 30,
        deducted_bom: false,
        production_date: '2026-06-15',
        actor_name: 'الشيف',
        notes: '',
        created_at: '2026-06-15T07:00:00Z',
      },
    ];

    const orders: Order[] = [
      {
        id: 'o1',
        client_event_id: 'eo1',
        tenant_id: DEMO_IDS.TENANT_ALASALAH,
        branch_id: DEMO_IDS.BRANCH_MAIN_1,
        shift_id: null,
        invoice_number: 'INV-10',
        pager_number: '#1',
        source: 'POS',
        order_type: 'takeaway',
        table_number: '',
        customer_name: '',
        customer_phone: '',
        notes: '',
        items: [
          {
            cart_key: 'p-baklava',
            product_id: 'p-baklava',
            name_ar: 'بقلاوة فستق',
            name_en: 'Baklava',
            emoji: '🥮',
            qty: 8,
            unit_price: 120,
            unit_cost: 45,
            modifiers: [],
            removals: [],
            item_note: '',
          },
          {
            cart_key: 'p-kunafa',
            product_id: 'p-kunafa',
            name_ar: 'كنافة نابلسية',
            name_en: 'Kunafa',
            emoji: '🧀',
            qty: 6.5,
            unit_price: 85,
            unit_cost: 30,
            modifiers: [],
            removals: [],
            item_note: '',
          },
          {
            cart_key: 'p-basbousa',
            product_id: 'p-basbousa',
            name_ar: 'بسبوسة قشطة',
            name_en: 'Basbousa',
            emoji: '🍮',
            qty: 3,
            unit_price: 60,
            unit_cost: 20,
            modifiers: [],
            removals: [],
            item_note: '',
          },
        ],
        subtotal: 1692.5,
        discount_amount: 0,
        coupon_code: null,
        vat_amount: 0,
        total: 1692.5,
        total_cost: 615,
        payment_method: 'cash',
        cash_paid: 1692.5,
        card_paid: 0,
        cash_received: 1700,
        cash_change: 7.5,
        cashier_staff_id: 's1',
        cashier_name: 'كاشير',
        zatca_icv: 1,
        zatca_uuid: null,
        zatca_hash: null,
        zatca_pih: null,
        zatca_status: 'reported',
        created_at: '2026-06-15T12:00:00',
      },
    ];

    const creditNotes: CreditNote[] = [
      {
        id: 'cn1',
        client_event_id: 'ecn1',
        tenant_id: DEMO_IDS.TENANT_ALASALAH,
        branch_id: DEMO_IDS.BRANCH_MAIN_1,
        shift_id: null,
        original_order_id: 'o1',
        original_invoice_number: 'INV-10',
        credit_note_number: 'CN-1',
        reason: 'مرتجع جزئي',
        refund_method: 'cash',
        restock_bom: false,
        items: [
          {
            item_key: 'p-baklava',
            product_id: 'p-baklava',
            name_ar: 'بقلاوة فستق',
            name_en: 'Baklava',
            emoji: '🥮',
            qty: 1,
            unit_price: 120,
            unit_cost: 45,
          },
        ],
        subtotal: 120,
        discount_share: 0,
        vat_amount: 0,
        total: 120,
        total_cost: 45,
        actor_staff_id: 's1',
        actor_name: 'مدير',
        zatca_icv: 2,
        zatca_uuid: null,
        zatca_hash: null,
        zatca_pih: null,
        zatca_status: 'reported',
        created_at: '2026-06-15T15:00:00',
      },
    ];

    const wasteLogs: WasteLog[] = [
      {
        id: 'w1',
        client_event_id: 'ew1',
        tenant_id: DEMO_IDS.TENANT_ALASALAH,
        branch_id: DEMO_IDS.BRANCH_MAIN_1,
        kind: 'product',
        item_id: 'p-baklava',
        item_name: 'بقلاوة فستق',
        unit: 'كجم',
        qty: 1,
        unit_cost: 45,
        total_cost: 45,
        reason: 'overproduction',
        waste_date: '2026-06-15',
        actor_name: 'مدير',
        notes: '',
        created_at: '2026-06-15T22:00:00',
      },
    ];

    const report = computeDailyProductionReconciliation({
      dateIso: '2026-06-15',
      batches,
      orders,
      creditNotes,
      wasteLogs,
      products,
      decimals: 2,
    });

    const baklava = report.rows.find((r) => r.productId === 'p-baklava')!;
    const kunafa = report.rows.find((r) => r.productId === 'p-kunafa')!;
    const basbousa = report.rows.find((r) => r.productId === 'p-basbousa')!;

    // Baklava: 10 produced - (8 sold - 1 returned = 7) - 1 wasted = 2 remaining -> ok (20% remaining)
    expect(baklava.producedQty).toBe(10);
    expect(baklava.soldQty).toBe(7);
    expect(baklava.wastedQty).toBe(1);
    expect(baklava.expectedRemainingQty).toBe(2);
    expect(baklava.anomaly).toBe('ok');

    // Kunafa: 5 produced - 6.5 sold = -1.5 -> oversold!
    expect(kunafa.expectedRemainingQty).toBe(-1.5);
    expect(kunafa.anomaly).toBe('oversold');

    // Basbousa: 0 produced, 3 sold -> unlogged_production!
    expect(basbousa.anomaly).toBe('unlogged_production');

    expect(report.totals.totalProduced).toBe(15);
    expect(report.totals.totalCost).toBe(600);
    expect(report.totals.anomaliesCount).toBe(2);
  });

  it('summarizes events pre-orders, aggregates tomorrow chef prep quantities, and formats WhatsApp receipt', () => {
    const preOrders: PreOrder[] = [
      {
        id: 'po1',
        client_event_id: 'epo1',
        tenant_id: DEMO_IDS.TENANT_ALASALAH,
        branch_id: DEMO_IDS.BRANCH_MAIN_1,
        order_number: 'PRE-101',
        customer_id: null,
        customer_name: 'أبو فهد',
        customer_phone: '0551112222',
        occasion_label: 'زواج',
        delivery_date: '2026-06-16', // tomorrow
        delivery_time: '18:00',
        fulfillment_type: 'delivery',
        delivery_address: 'قاعة النخيل - الرياض',
        items: [
          { product_id: 'p1', name_ar: 'بقلاوة فستق', unit: 'كجم', qty: 5, unit_price: 120, line_total: 600 },
        ],
        total_amount: 600,
        deposit_amount: 250,
        deposit_method: 'transfer',
        remaining_amount: 350,
        status: 'booked',
        settled_order_id: null,
        actor_name: 'خالد',
        notes: 'تغليف ذهبي',
        created_at: '2026-06-15T09:00:00Z',
        updated_at: '2026-06-15T09:00:00Z',
      },
      {
        id: 'po2',
        client_event_id: 'epo2',
        tenant_id: DEMO_IDS.TENANT_ALASALAH,
        branch_id: DEMO_IDS.BRANCH_MAIN_1,
        order_number: 'PRE-102',
        customer_id: null,
        customer_name: 'أم سارة',
        customer_phone: '0553334444',
        occasion_label: 'حفل تخرج',
        delivery_date: '2026-06-16', // tomorrow (same sweet should aggregate!)
        delivery_time: '19:30',
        fulfillment_type: 'pickup',
        delivery_address: '',
        items: [
          { product_id: 'p1', name_ar: 'بقلاوة فستق', unit: 'كجم', qty: 3, unit_price: 120, line_total: 360 },
          { product_id: 'p2', name_ar: 'صينية كنافة', unit: 'صينية', qty: 2, unit_price: 90, line_total: 180 },
        ],
        total_amount: 540,
        deposit_amount: 200,
        deposit_method: 'cash',
        remaining_amount: 340,
        status: 'preparing',
        settled_order_id: null,
        actor_name: 'خالد',
        notes: '',
        created_at: '2026-06-15T10:00:00Z',
        updated_at: '2026-06-15T10:00:00Z',
      },
      {
        id: 'po3',
        client_event_id: 'epo3',
        tenant_id: DEMO_IDS.TENANT_ALASALAH,
        branch_id: DEMO_IDS.BRANCH_MAIN_1,
        order_number: 'PRE-100',
        customer_id: null,
        customer_name: 'عميل مكتمل',
        customer_phone: '0559998888',
        occasion_label: 'ضيافة',
        delivery_date: '2026-06-15',
        delivery_time: '14:00',
        fulfillment_type: 'pickup',
        delivery_address: '',
        items: [
          { product_id: 'p1', name_ar: 'بقلاوة فستق', unit: 'كجم', qty: 2, unit_price: 120, line_total: 240 },
        ],
        total_amount: 240,
        deposit_amount: 240,
        deposit_method: 'card',
        remaining_amount: 0,
        status: 'delivered',
        settled_order_id: null,
        actor_name: 'خالد',
        notes: '',
        created_at: '2026-06-14T10:00:00Z',
        updated_at: '2026-06-15T14:00:00Z',
      },
    ];

    const summary = summarizePreOrders(preOrders, '2026-06-15', 2);
    expect(summary.activeCount).toBe(2);
    expect(summary.dueTodayCount).toBe(0); // po3 is delivered
    expect(summary.dueTomorrowCount).toBe(2);
    expect(summary.totalBookedValue).toBe(1140);
    expect(summary.totalDepositsHeld).toBe(450);
    expect(summary.totalRemainingToCollect).toBe(690);

    // Aggregated tomorrow prep list: Baklava 5 + 3 = 8 kg across 2 orders
    const baklavaPrep = summary.tomorrowPrepItems.find((i) => i.productId === 'p1')!;
    expect(baklavaPrep.totalQty).toBe(8);
    expect(baklavaPrep.ordersCount).toBe(2);

    const wa = buildPreOrderWhatsAppMessage(preOrders[0], makeTenant());
    expect(wa).toContain('#PRE-101');
    expect(wa).toContain('أبو فهد');
    expect(wa).toContain('2026-06-16');
    expect(wa).toContain('250');
    expect(wa).toContain('350');
    expect(wa).toContain('قاعة النخيل');
  });

  it('persists ProductionBatch (with BOM stock deduction) & PreOrder in Dexie v7 and passes 1:1 TS<->SQL parity', async () => {
    await db.open();
    await seedInitialDemoDataIfEmpty();
    await useCatalogStore.getState().loadCatalog(DEMO_IDS.TENANT_ALASALAH, DEMO_IDS.BRANCH_MAIN_1);

    // Pick a demo product that has a linked recipe in seed data (or create a fresh material + recipe)
    const testMat = await useCatalogStore.getState().saveRawMaterial({
      tenantId: DEMO_IDS.TENANT_ALASALAH,
      branchId: DEMO_IDS.BRANCH_MAIN_1,
      name: 'فستق حلبي اختبار إنتاج',
      category: 'مكسرات وفستق',
      unit: 'كجم',
      current_stock: 20,
      min_threshold: 3,
      unit_cost: 90,
    });
    const prod = (await db.products.get(DEMO_IDS.PROD_1))!;
    await db.product_recipes.put({
      id: 'rec-batch2-test',
      tenant_id: DEMO_IDS.TENANT_ALASALAH,
      product_id: prod.id,
      material_id: testMat.id,
      qty_per_unit: 0.5,
    });

    const { batch, deductedMaterialsCount } = await useFinanceStore.getState().saveProductionBatch({
      tenantId: DEMO_IDS.TENANT_ALASALAH,
      branchId: DEMO_IDS.BRANCH_MAIN_1,
      product_id: prod.id,
      product_name: prod.name_ar,
      unit: 'كجم',
      planned_qty: 10,
      actual_qty: 9,
      bom_cost_total: 450,
      deductBom: true,
      production_date: '2026-06-15',
      actor_name: 'شيف المعمل',
      notes: 'طبخة صباحية',
    });

    expect(deductedMaterialsCount).toBeGreaterThanOrEqual(1);
    expect(batch.deducted_bom).toBe(true);
    expect(batch.shrinkage_pct).toBe(10);
    expect(batch.unit_cost_actual).toBe(50);
    expect(await db.production_batches.get(batch.id)).toBeDefined();

    // Verify 0.5 * 10 = 5 kg deducted from 20 kg -> 15 kg remaining
    const matAfter = await db.raw_materials.get(testMat.id);
    expect(matAfter?.current_stock).toBe(15);

    await useFinanceStore.getState().deleteProductionBatch(batch.id, DEMO_IDS.TENANT_ALASALAH);
    expect(await db.production_batches.get(batch.id)).toBeUndefined();

    // PreOrder lifecycle
    const savedPo = await useFinanceStore.getState().savePreOrder({
      tenantId: DEMO_IDS.TENANT_ALASALAH,
      branchId: DEMO_IDS.BRANCH_MAIN_1,
      customer_name: 'عميل مناسبة',
      customer_phone: '0509991122',
      occasion_label: 'ضيافة عيد',
      delivery_date: '2026-06-20',
      delivery_time: '16:30',
      fulfillment_type: 'pickup',
      items: [
        { product_id: prod.id, name_ar: prod.name_ar, unit: 'كجم', qty: 4, unit_price: 100, line_total: 400 },
      ],
      deposit_amount: 150,
      deposit_method: 'cash',
      actor_name: 'خالد',
    });
    expect(savedPo.order_number.startsWith('PRE-')).toBe(true);
    // Prices exclude VAT for this tenant: 400 + 15%, the same total the cashier invoices
    expect(savedPo.total_amount).toBe(460);
    expect(savedPo.remaining_amount).toBe(310);
    expect(await db.pre_orders.get(savedPo.id)).toBeDefined();

    const deliveredPo = await useFinanceStore.getState().updatePreOrderStatus({
      preOrderId: savedPo.id,
      status: 'delivered',
    });
    expect(deliveredPo?.status).toBe('delivered');
    expect(deliveredPo?.remaining_amount).toBe(0);

    await useFinanceStore.getState().deletePreOrder(savedPo.id, DEMO_IDS.TENANT_ALASALAH);
    expect(await db.pre_orders.get(savedPo.id)).toBeUndefined();

    // 1:1 TS <-> SQL parity for production_batches and pre_orders in 001_schema_rls_rpc.sql
    const sql = readFileSync(resolve(process.cwd(), 'supabase/migrations/001_schema_rls_rpc.sql'), 'utf8');
    const typesSrc = readFileSync(resolve(process.cwd(), 'src/contracts/types.ts'), 'utf8');

    expect(sql).toContain('ALTER TABLE public.production_batches ENABLE ROW LEVEL SECURITY;');
    expect(sql).toContain('ALTER TABLE public.pre_orders ENABLE ROW LEVEL SECURITY;');
    expect(extractTsInterfaceCols(typesSrc, 'ProductionBatch')).toEqual(
      extractSqlTableCols(sql, 'production_batches')
    );
    expect(extractTsInterfaceCols(typesSrc, 'PreOrder')).toEqual(
      extractSqlTableCols(sql, 'pre_orders')
    );
  });
});
