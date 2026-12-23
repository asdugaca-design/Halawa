import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { db, DEMO_IDS, seedInitialDemoDataIfEmpty } from '../db/dexie';
import {
  aggregateRouteCarLoad,
  buildDeliveryNoteWhatsAppText,
  buildQuotationWhatsAppText,
  resolveCustomerProductPrice,
  summarizeDeliveryRoutes,
  summarizeQuotations,
} from '../services/b2bDistribution';
import { useCatalogStore } from '../stores/catalogStore';
import { useFinanceStore } from '../stores/financeStore';
import { usePosStore } from '../stores/posStore';

describe('Batch 1 B2B Distribution Suite: Custom Customer Prices, Official Quotations & Delivery Routes', () => {
  beforeEach(async () => {
    await db.delete();
    await db.open();
    await seedInitialDemoDataIfEmpty();
    await useCatalogStore.getState().loadCatalog(DEMO_IDS.TENANT_ALASALAH, DEMO_IDS.BRANCH_MAIN_1);
    await useFinanceStore.getState().loadFinance(DEMO_IDS.TENANT_ALASALAH, DEMO_IDS.BRANCH_MAIN_1);
    usePosStore.getState().clearCart(true);
  });

  it('resolves per-customer negotiated custom prices ahead of wholesale and retail, and live-reprices POS cart when switching shops', async () => {
    const products = useCatalogStore.getState().products;
    const baklava = products.find((p) => p.id === DEMO_IDS.PROD_1)!;
    const kunafa = products.find((p) => p.id === DEMO_IDS.PROD_2)!;

    // Create Shop A with negotiated custom price (24 SAR for baklava, below general wholesale)
    const shopARes = await useCatalogStore.getState().saveCustomer({
      tenantId: DEMO_IDS.TENANT_ALASALAH,
      name: 'فندق الواحة للضيافة',
      phone: '0551110001',
      customer_type: 'wholesale',
      credit_enabled: true,
      credit_limit: 15000,
      payment_terms_days: 30,
      custom_prices: {
        [baklava.id]: 24,
      },
    });
    expect(shopARes.ok).toBe(true);
    const shopA = shopARes.customer!;

    // Create Shop B with NO custom prices (uses general wholesale price)
    const shopBRes = await useCatalogStore.getState().saveCustomer({
      tenantId: DEMO_IDS.TENANT_ALASALAH,
      name: 'مقهى السرايا',
      phone: '0551110002',
      customer_type: 'wholesale',
      credit_enabled: true,
    });
    const shopB = shopBRes.customer!;

    expect(resolveCustomerProductPrice(baklava, shopA, 'wholesale')).toEqual({
      unitPrice: 24,
      source: 'custom',
    });
    expect(resolveCustomerProductPrice(kunafa, shopA, 'wholesale').source).toBe('wholesale');
    expect(resolveCustomerProductPrice(baklava, null, 'retail')).toEqual({
      unitPrice: baklava.price,
      source: 'retail',
    });

    // Add baklava at retail -> switch to Shop A -> verify custom price 24 -> switch to Shop B -> verify general wholesale -> clear -> retail
    const pos = usePosStore.getState();
    pos.addProductToCart(baklava);
    expect(usePosStore.getState().cart[0].unit_price).toBe(baklava.price);

    pos.selectCustomerForOrder(shopA, products, 2);
    expect(usePosStore.getState().cart[0].unit_price).toBe(24);

    // Switching directly from wholesale Shop A to wholesale Shop B must STILL re-price cleanly!
    pos.selectCustomerForOrder(shopB, products, 2);
    expect(usePosStore.getState().cart[0].unit_price).toBe(baklava.wholesale_price);

    pos.selectCustomerForOrder(null, products, 2);
    expect(usePosStore.getState().cart[0].unit_price).toBe(baklava.price);
  });

  it('creates, calculates VAT/discount, updates status, and formats WhatsApp text for official B2B Quotations', async () => {
    const tenant = (await db.tenants.get(DEMO_IDS.TENANT_ALASALAH))!;
    const saved = await useFinanceStore.getState().saveQuotation({
      tenantId: tenant.id,
      branchId: DEMO_IDS.BRANCH_MAIN_1,
      customer_name: 'فندق النخيل الرياض',
      customer_phone: '0559991122',
      customer_vat_number: '310999112200003',
      title: 'عرض توريد حلويات مؤتمر سنوي',
      issue_date: '2026-12-23',
      valid_until: '2026-12-25',
      items: [
        {
          product_id: DEMO_IDS.PROD_1,
          name_ar: 'بقلاوة فستق ملكي (500 جم)',
          unit: 'علبة',
          qty: 50,
          unit_price: 25,
          line_total: 1250,
        },
      ],
      discount_amount: 50,
      vat_mode: 'exclusive',
      vat_rate: 15,
      terms_note: 'التوريد صباح يوم المؤتمر.',
      actor_name: 'المدير العام',
      decimals: 2,
    });

    expect(saved.quote_number).toMatch(/^QTN-\d+$/);
    expect(saved.subtotal).toBe(1200); // 1250 - 50
    expect(saved.vat_amount).toBe(180); // 15% of 1200
    expect(saved.total).toBe(1380);

    const waText = buildQuotationWhatsAppText(saved, tenant);
    expect(waText).toContain(saved.quote_number);
    expect(waText).toContain('فندق النخيل الرياض');

    const summary = summarizeQuotations([saved], '2026-12-23', 2);
    expect(summary.openCount).toBe(1);
    expect(summary.openValue).toBe(1380);
    expect(summary.expiringSoonCount).toBe(1);

    const converted = await useFinanceStore.getState().updateQuotationStatus({
      quotationId: saved.id,
      status: 'converted',
    });
    expect(converted?.status).toBe('converted');
  });

  it('manages Delivery Routes, aggregates car loading sheet, computes driver cash custody, and logs stale shop returns as waste without double-logging', async () => {
    const tenant = (await db.tenants.get(DEMO_IDS.TENANT_ALASALAH))!;
    const route = await useFinanceStore.getState().saveDeliveryRoute({
      tenantId: tenant.id,
      branchId: DEMO_IDS.BRANCH_MAIN_1,
      route_date: '2026-12-23',
      driver_name: 'سعد العتيبي',
      driver_phone: '0554443322',
      vehicle_plate: 'ثلاجة 2 • س د ع 9090',
      stops: [
        {
          id: 'st_1',
          customer_id: null,
          customer_name: 'حلويات قصر الضيافة',
          customer_phone: '0504441122',
          address: 'العليا',
          status: 'delivered',
          items: [
            {
              product_id: DEMO_IDS.PROD_1,
              name_ar: 'بقلاوة فستق ملكي',
              unit: 'علبة',
              loaded_qty: 20,
              delivered_qty: 17,
              returned_qty: 3,
              unit_price: 26,
              unit_cost: 14,
            },
          ],
          net_delivered_total: 0,
          returned_value: 0,
          collected_amount: 0,
          collection_method: 'credit',
          receiver_name: 'خالد',
          delivered_at: '2026-12-23T08:00:00Z',
          linked_order_id: null,
          waste_logged: false,
          notes: '',
        },
        {
          id: 'st_2',
          customer_id: null,
          customer_name: 'كافيه روعة',
          customer_phone: '0553338899',
          address: 'الملقا',
          status: 'delivered',
          items: [
            {
              product_id: DEMO_IDS.PROD_1,
              name_ar: 'بقلاوة فستق ملكي',
              unit: 'علبة',
              loaded_qty: 10,
              delivered_qty: 10,
              returned_qty: 0,
              unit_price: 28,
              unit_cost: 14,
            },
          ],
          net_delivered_total: 0,
          returned_value: 0,
          collected_amount: 280,
          collection_method: 'cash',
          receiver_name: 'فهد',
          delivered_at: '2026-12-23T09:00:00Z',
          linked_order_id: null,
          waste_logged: false,
          notes: '',
        },
      ],
      actor_name: 'المدير العام',
      decimals: 2,
    });

    expect(route.route_number).toMatch(/^RTE-\d+$/);
    expect(route.total_delivered_value).toBe(722); // 17*26 (442) + 10*28 (280)
    expect(route.total_returned_value).toBe(78); // 3*26
    expect(route.total_cash_collected).toBe(280);
    expect(route.total_credit_delivered).toBe(442);

    // Consolidated car load sheet sums 20 + 10 = 30 boxes across 2 shops
    const carLoad = aggregateRouteCarLoad(route.stops);
    expect(carLoad).toHaveLength(1);
    expect(carLoad[0].totalLoadedQty).toBe(30);
    expect(carLoad[0].totalDeliveredQty).toBe(27);
    expect(carLoad[0].totalReturnedQty).toBe(3);
    expect(carLoad[0].stopsCount).toBe(2);

    // Log stale returns of stop 1 into waste_logs (3 * 14 = 42 SAR cost)
    const wasteRes = await useFinanceStore.getState().logDeliveryStopReturnsAsWaste({
      routeId: route.id,
      stopId: 'st_1',
      actorName: 'المدير العام',
      decimals: 2,
    });
    expect(wasteRes.ok).toBe(true);
    expect(wasteRes.loggedCount).toBe(1);
    expect(wasteRes.totalWasteCost).toBe(42);

    // Second attempt must be blocked idempotently
    const dupWaste = await useFinanceStore.getState().logDeliveryStopReturnsAsWaste({
      routeId: route.id,
      stopId: 'st_1',
      actorName: 'المدير العام',
      decimals: 2,
    });
    expect(dupWaste.ok).toBe(false);

    // Driver custody settlement clears unsettled cash metric
    expect(summarizeDeliveryRoutes([route], '2026-12-23', 2).unsettledDriversCash).toBe(280);
    const settled = await useFinanceStore.getState().settleDeliveryRouteDriver({
      routeId: route.id,
      settled: true,
    });
    expect(settled?.driver_settled).toBe(true);
    expect(summarizeDeliveryRoutes([settled!], '2026-12-23', 2).unsettledDriversCash).toBe(0);

    const dnWa = buildDeliveryNoteWhatsAppText(route, route.stops[0], tenant);
    expect(dnWa).toContain('سعد العتيبي');
    expect(dnWa).toContain('حلويات قصر الضيافة');
  });

  it('keeps the single unified SQL schema file synced with customers.custom_prices, quotations, and delivery_routes with RLS', () => {
    const sqlPath = resolve(process.cwd(), 'supabase/migrations/001_schema_rls_rpc.sql');
    const sql = readFileSync(sqlPath, 'utf8');
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS custom_prices jsonb');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS public.quotations');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS public.delivery_routes');
    expect(sql).toContain('ALTER TABLE public.quotations ENABLE ROW LEVEL SECURITY');
    expect(sql).toContain('ALTER TABLE public.delivery_routes ENABLE ROW LEVEL SECURITY');
  });
});
