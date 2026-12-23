import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { db, DEMO_IDS, seedInitialDemoDataIfEmpty } from '../db/dexie';
import {
  authenticateB2bPortalCustomer,
  buildB2bOrderConfirmationWhatsAppText,
  buildB2bPortalInviteWhatsAppText,
  buildB2bPortalUrl,
  fetchB2bPortalTenantInfo,
  normalizeB2bPhone,
  submitB2bPortalOrder,
} from '../services/b2bPortal';
import { useCatalogStore } from '../stores/catalogStore';

describe('Batch 3 B2B Wholesale Customer Ordering Portal (/b2b/:slug)', () => {
  beforeEach(async () => {
    await db.delete();
    await db.open();
    await seedInitialDemoDataIfEmpty();
    await useCatalogStore.getState().loadCatalog(DEMO_IDS.TENANT_ALASALAH, DEMO_IDS.BRANCH_MAIN_1);
  });

  it('exposes ONLY workshop branding before authentication (zero prices or products leaked)', async () => {
    const info = await fetchB2bPortalTenantInfo('alasalah');
    expect(info).not.toBeNull();
    expect(info!.tenant.slug).toBe('alasalah');
    expect(info!.tenant.name_ar).toBeTruthy();
    expect(info!.branches.length).toBeGreaterThan(0);

    // Public branding payload must never include catalog products, prices, or customer records
    const rawKeys = Object.keys(info!);
    expect(rawKeys).not.toContain('products');
    expect(rawKeys).not.toContain('customers');
    expect(Object.keys(info!.tenant)).not.toContain('products');
  });

  it('blocks unregistered phones, authenticates registered wholesale shops with custom prices, and enforces optional PIN (preserving leading zeros)', async () => {
    // 1. Unregistered phone must be rejected with zero catalog leakage
    const unknown = await authenticateB2bPortalCustomer({
      slug: 'alasalah',
      phone: '0599998888',
    });
    expect(unknown.ok).toBe(false);
    expect(unknown.code).toBe('CUSTOMER_NOT_FOUND');
    expect(unknown.products).toBeUndefined();

    // 2. Registered wholesale shop (with international +966 normalization) gets personalized prices
    expect(normalizeB2bPhone('+966 50 444 1122')).toBe('0504441122');

    // Set a negotiated custom price + leading-zero PIN via catalogStore
    const shop = useCatalogStore
      .getState()
      .customers.find((c) => normalizeB2bPhone(c.phone) === '0504441122')!;
    expect(shop).toBeDefined();

    const baklava = useCatalogStore.getState().products.find((p) => p.id === DEMO_IDS.PROD_1)!;
    const saved = await useCatalogStore.getState().saveCustomer({
      id: shop.id,
      tenantId: DEMO_IDS.TENANT_ALASALAH,
      name: shop.name,
      phone: shop.phone,
      customer_type: 'wholesale',
      credit_enabled: true,
      credit_limit: shop.credit_limit ?? 8000,
      payment_terms_days: shop.payment_terms_days ?? 15,
      custom_prices: { [baklava.id]: 23.5 },
      portal_pin: '0482',
    });
    expect(saved.ok).toBe(true);
    expect(saved.customer?.portal_pin).toBe('0482'); // Leading zero preserved!

    // 3. Missing PIN should prompt PIN_REQUIRED
    const noPin = await authenticateB2bPortalCustomer({
      slug: 'alasalah',
      phone: '+966504441122',
    });
    expect(noPin.ok).toBe(false);
    expect(noPin.pin_required).toBe(true);
    expect(noPin.code).toBe('PIN_REQUIRED');
    expect(noPin.products).toBeUndefined();

    // 4. Wrong PIN should be rejected
    const wrongPin = await authenticateB2bPortalCustomer({
      slug: 'alasalah',
      phone: '0504441122',
      pin: '9999',
    });
    expect(wrongPin.ok).toBe(false);
    expect(wrongPin.code).toBe('INVALID_PIN');

    // 5. Correct PIN unlocks personalized custom prices + live credit balance (and never leaks cost)
    const authed = await authenticateB2bPortalCustomer({
      slug: 'alasalah',
      phone: '0504441122',
      pin: '0482',
    });
    expect(authed.ok).toBe(true);
    expect(authed.customer?.name).toBe(shop.name);
    expect(authed.customer?.credit_enabled).toBe(true);
    expect((authed.products || []).length).toBeGreaterThan(0);

    const portalBaklava = authed.products!.find((p) => p.id === baklava.id)!;
    expect(portalBaklava.unit_price).toBe(23.5);
    expect(portalBaklava.price_source).toBe('custom');
    expect('cost' in portalBaklava).toBe(false);
  });

  it('submits B2B wholesale portal orders directly into pre_orders with authoritative pricing and sequential B2B numbering', async () => {
    const shop = useCatalogStore
      .getState()
      .customers.find((c) => normalizeB2bPhone(c.phone) === '0504441122')!;
    const baklava = useCatalogStore.getState().products.find((p) => p.id === DEMO_IDS.PROD_1)!;

    await useCatalogStore.getState().saveCustomer({
      id: shop.id,
      tenantId: DEMO_IDS.TENANT_ALASALAH,
      name: shop.name,
      phone: shop.phone,
      customer_type: 'wholesale',
      credit_enabled: true,
      custom_prices: { [baklava.id]: 25 },
      portal_pin: '',
    });

    const first = await submitB2bPortalOrder({
      slug: 'alasalah',
      phone: '0504441122',
      branchId: DEMO_IDS.BRANCH_MAIN_1,
      deliveryDate: '2026-12-24',
      deliveryTime: '06:30',
      fulfillmentType: 'delivery',
      deliveryAddress: 'طريق الملك فهد - بوابة الاستلام الخلفية',
      notes: 'يرجى التوصيل قبل 7 صباحاً',
      items: [{ product_id: baklava.id, qty: 10, unit: 'علبة' }],
    });

    expect(first.ok).toBe(true);
    expect(first.order_number).toBe('B2B-101');
    expect(first.items).toHaveLength(1);
    expect(first.items![0].unit_price).toBe(25);
    expect(first.items![0].line_total).toBe(250);

    // Persisted in db.pre_orders so PreOrdersPanel & SmartBakeryErpPanel pick it up immediately
    const stored = await db.pre_orders.get(first.id!);
    expect(stored).toBeDefined();
    expect(stored!.order_number).toBe('B2B-101');
    expect(stored!.customer_id).toBe(shop.id);
    expect(stored!.occasion_label).toBe('طلبية جملة (بوابة المحلات)');
    expect(stored!.status).toBe('booked');

    // Second order increments cleanly to B2B-102
    const second = await submitB2bPortalOrder({
      slug: 'alasalah',
      phone: '0504441122',
      branchId: DEMO_IDS.BRANCH_MAIN_1,
      deliveryDate: '2026-12-25',
      deliveryTime: '07:00',
      fulfillmentType: 'pickup',
      items: [{ product_id: baklava.id, qty: 4, unit: 'علبة' }],
    });
    expect(second.ok).toBe(true);
    expect(second.order_number).toBe('B2B-102');

    // WhatsApp invite & order confirmation builders include all key fields
    const info = (await fetchB2bPortalTenantInfo('alasalah'))!;
    const portalUrl = buildB2bPortalUrl('alasalah');
    expect(portalUrl).toContain('/b2b/alasalah');

    const inviteMsg = buildB2bPortalInviteWhatsAppText({
      customerName: shop.name,
      customerPhone: shop.phone,
      portalPin: '0482',
      tenantName: info.tenant.name_ar,
      portalUrl,
    });
    expect(inviteMsg).toContain(portalUrl);
    expect(inviteMsg).toContain('0482');

    const confirmMsg = buildB2bOrderConfirmationWhatsAppText({
      tenant: info.tenant,
      customerName: shop.name,
      orderNumber: first.order_number!,
      deliveryDate: '2026-12-24',
      deliveryTime: '06:30',
      fulfillmentType: 'delivery',
      items: first.items!,
      totalAmount: first.total_amount!,
    });
    expect(confirmMsg).toContain('B2B-101');
    expect(confirmMsg).toContain(shop.name);
  });

  it('includes portal_pin column, brute-force attempt table, and all 3 B2B Portal RPCs in the single unified SQL file', () => {
    const sqlPath = resolve(process.cwd(), 'supabase/migrations/001_schema_rls_rpc.sql');
    const sql = readFileSync(sqlPath, 'utf8');
    expect(sql).toContain('portal_pin');
    expect(sql).toContain('private.b2b_portal_attempts');
    expect(sql).toContain('private.normalize_b2b_phone_digits');
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.get_b2b_portal_tenant_info');
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.authenticate_b2b_portal_customer');
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.submit_b2b_portal_order');
    expect(sql).toContain(
      'GRANT EXECUTE ON FUNCTION public.get_b2b_portal_tenant_info(text) TO anon, authenticated;'
    );
    expect(sql).toContain(
      'GRANT EXECUTE ON FUNCTION public.authenticate_b2b_portal_customer(text, text, text) TO anon, authenticated;'
    );
    expect(sql).toContain(
      'GRANT EXECUTE ON FUNCTION public.submit_b2b_portal_order(jsonb) TO anon, authenticated;'
    );
  });
});
