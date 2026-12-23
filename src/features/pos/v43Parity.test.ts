import 'fake-indexeddb/auto';
import { beforeAll, describe, expect, it } from 'vitest';
import { getDefaultWalletPassConfig, type QrPendingOrder } from '../../contracts/types';
import { db, DEMO_IDS, seedInitialDemoDataIfEmpty } from '../../db/dexie';
import { sanitizeOutboxPayloadForPostgres } from '../../db/syncOutbox';
import { buildEscPosZReportBytes, getEscPosConfig } from '../../services/escpos';
import { computeShiftMetrics, verifyZatcaHashChain } from '../../services/mathEngine';
import {
  isPhoneLoginIdentifier,
  normalizeLoginPhoneDigits,
  phoneDigitsToAuthEmail,
} from '../../services/phoneAuth';
import { ZATCA_GENESIS_PIH } from '../../contracts/constants';
import { fetchPublicMenuBundle } from '../menu/publicMenuHelpers';
import {
  clearTenantTransactions,
  parseTenantBackupJson,
  restoreTenantBackupBundle,
} from '../../services/tenantBackup';
import { useAuthStore } from '../../stores/authStore';
import { useCatalogStore } from '../../stores/catalogStore';
import { useFinanceStore } from '../../stores/financeStore';
import { useOpsStore } from '../../stores/opsStore';
import { usePosStore } from '../../stores/posStore';
import {
  buildApplePassSpec,
  buildGoogleWalletSpec,
  haversineDistanceMeters,
} from '../menu/CustomerWalletModal';

describe('v43 Full Feature Parity & Regression Suite', () => {
  beforeAll(async () => {
    await db.open();
    await seedInitialDemoDataIfEmpty();
    await useCatalogStore.getState().loadCatalog(DEMO_IDS.TENANT_ALASALAH, DEMO_IDS.BRANCH_MAIN_1);
    await useOpsStore.getState().loadOps(DEMO_IDS.TENANT_ALASALAH, DEMO_IDS.BRANCH_MAIN_1);
    await useFinanceStore.getState().loadFinance(DEMO_IDS.TENANT_ALASALAH, DEMO_IDS.BRANCH_MAIN_1);
  });

  it('preserves QR coupon/discount, maps سفري to takeaway, and enriches unit_cost in loadQrPendingOrder', async () => {
    const cat = useCatalogStore.getState();
    const prod = cat.products.find((p) => p.id === DEMO_IDS.PROD_1)!;
    expect(prod).toBeDefined();
    expect(prod.cost).toBeGreaterThan(0);

    // Ensure a test coupon exists
    await cat.saveCoupon({
      tenantId: DEMO_IDS.TENANT_ALASALAH,
      code: 'QRVIP20',
      type: 'percent',
      value: 20,
      min_order: 10,
      expires_at: '2030-12-31',
    });

    const qrOrder: QrPendingOrder = {
      id: 'qr-test-1',
      client_event_id: 'ce-qr-1',
      tenant_id: DEMO_IDS.TENANT_ALASALAH,
      branch_id: DEMO_IDS.BRANCH_MAIN_1,
      pager_number: 'P-99',
      table_number: 'سفري',
      customer_name: 'سارة الدوسري',
      customer_phone: '0559988776',
      notes: 'بدون كاتشب',
      items: [
        {
          cart_key: prod.id,
          product_id: prod.id,
          name_ar: prod.name_ar,
          name_en: prod.name_en,
          emoji: prod.emoji,
          qty: 2,
          unit_price: prod.price,
          unit_cost: 0, // Public menu omits cost; POS must enrich from catalog!
          modifiers: prod.modifiers.slice(0, 1),
          removals: [],
          item_note: '',
        },
      ],
      subtotal: prod.price * 2,
      discount_amount: 12,
      coupon_code: 'QRVIP20',
      vat_amount: 7.2,
      total: 55.2,
      status: 'pending',
      created_at: new Date().toISOString(),
    };

    usePosStore.getState().loadQrPendingOrder(qrOrder);
    const pos = usePosStore.getState();

    expect(pos.orderType).toBe('takeaway');
    expect(pos.appliedCoupon?.code).toBe('QRVIP20');
    const expectedModCost = prod.modifiers[0]?.cost || 0;
    expect(pos.cart[0].unit_cost).toBeCloseTo(prod.cost + expectedModCost, 2);

    // Fallback fixed discount when coupon code is absent
    usePosStore.getState().loadQrPendingOrder({
      ...qrOrder,
      table_number: '5',
      coupon_code: null,
      discount_amount: 10,
    });
    const posFallback = usePosStore.getState();
    expect(posFallback.orderType).toBe('dine_in');
    expect(posFallback.tableNumber).toBe('5');
    expect(posFallback.appliedCoupon).toBeNull();
    expect(posFallback.discountMode).toBe('fixed');
    expect(posFallback.discountInput).toBe(10);
    posFallback.clearCart();
  });

  it('supports 1-tap undoClearCart restoring items and customer metadata', () => {
    const prod = useCatalogStore.getState().products[0];
    const pos = usePosStore.getState();
    pos.clearCart();
    pos.addProductToCart(prod);
    pos.setCustomerName('فهد الحربي');
    pos.setOrderType('takeaway');

    pos.clearCart();
    expect(usePosStore.getState().cart).toHaveLength(0);
    expect(usePosStore.getState().lastClearedCart).not.toBeNull();

    const restored = usePosStore.getState().undoClearCart();
    expect(restored).toBe(true);
    expect(usePosStore.getState().cart).toHaveLength(1);
    expect(usePosStore.getState().customerName).toBe('فهد الحربي');
    expect(usePosStore.getState().orderType).toBe('takeaway');
    expect(usePosStore.getState().lastClearedCart).toBeNull();
    usePosStore.getState().clearCart();
  });

  it('duplicates product with modifiers, removals, and BOM recipes while enforcing quota, and reorders categories', async () => {
    const catStore = useCatalogStore.getState();
    const orig = catStore.products.find((p) => p.id === DEMO_IDS.PROD_1)!;
    const origRecipes = catStore.productRecipes.filter((r) => r.product_id === orig.id);

    // Quota block check
    const blocked = await catStore.duplicateProduct(orig.id, 1);
    expect(blocked.ok).toBe(false);

    // Allowed clone
    const clonedRes = await catStore.duplicateProduct(orig.id, 999);
    expect(clonedRes.ok).toBe(true);
    const cloned = clonedRes.product!;
    expect(cloned.id).not.toBe(orig.id);
    expect(cloned.name_ar).toContain('(نسخة)');
    expect(cloned.modifiers.length).toBe(orig.modifiers.length);

    const clonedRecipes = useCatalogStore
      .getState()
      .productRecipes.filter((r) => r.product_id === cloned.id);
    expect(clonedRecipes.length).toBe(origRecipes.length);

    // Category reorder
    const beforeFirstId = useCatalogStore.getState().categories[0].id;
    const beforeSecondId = useCatalogStore.getState().categories[1].id;
    await useCatalogStore.getState().moveCategoryOrder(beforeSecondId, 'up');
    expect(useCatalogStore.getState().categories[0].id).toBe(beforeSecondId);
    expect(useCatalogStore.getState().categories[1].id).toBe(beforeFirstId);
  });

  it('triggers quick manual pager ring and normalizes numeric pager codes', async () => {
    const res = await useOpsStore.getState().triggerManualPagerRing({
      tenantId: DEMO_IDS.TENANT_ALASALAH,
      branchId: DEMO_IDS.BRANCH_MAIN_1,
      pagerCode: '7',
    });
    expect(res.ok).toBe(true);
    expect(res.ticket?.pager_number).toBe('P-07');
    expect(res.ticket?.status).toBe('ready');
  });

  it('deletes purchase payment installment and recomputes remaining supplier payable balance', async () => {
    const fin = useFinanceStore.getState();
    const pur = await fin.savePurchase({
      tenantId: DEMO_IDS.TENANT_ALASALAH,
      branchId: DEMO_IDS.BRANCH_MAIN_1,
      purchaseDate: '2026-12-06',
      supplierId: null,
      supplierName: 'مورد اختبار الدفعات',
      category: 'مواد خام ومكونات',
      vatMode: 'none',
      vatRate: 0,
      items: [
        {
          name: 'بن كولومبي',
          unit: 'كجم',
          qty: 2,
          unit_cost: 100,
          line_total: 200,
          linked_material_id: null,
          linked_product_id: null,
          update_product_cost: false,
        },
      ],
      initialPaidAmount: 50,
      paymentMethod: 'cash',
      notes: '',
      actorName: 'مدير',
      decimals: 2,
    });

    expect(pur.payment_status).toBe('partial');
    expect(pur.remaining_amount).toBe(150);

    await useFinanceStore.getState().addPurchasePayment({
      purchaseId: pur.id,
      amount: 150,
      method: 'transfer',
      date: '2026-12-06',
      note: 'سداد المتبقي',
      decimals: 2,
    });

    const paidPur = useFinanceStore.getState().purchases.find((p) => p.id === pur.id)!;
    expect(paidPur.payment_status).toBe('paid');
    expect(paidPur.payments).toHaveLength(2);

    await useFinanceStore.getState().deletePurchasePayment({
      purchaseId: pur.id,
      paymentId: paidPur.payments[1].id,
      decimals: 2,
    });

    const revertedPur = useFinanceStore.getState().purchases.find((p) => p.id === pur.id)!;
    expect(revertedPur.paid_amount).toBe(50);
    expect(revertedPur.remaining_amount).toBe(150);
    expect(revertedPur.payment_status).toBe('partial');
  });

  it('generates Apple Wallet PKPass & Google Wallet JSON specs with GPS geofencing and builds ESC/POS Z-Report bytes', async () => {
    const tenant = (await db.tenants.get(DEMO_IDS.TENANT_ALASALAH))!;
    const wp = getDefaultWalletPassConfig(tenant.name_ar, tenant.primary_color, tenant.accent_color);
    wp.latitude = 24.7136;
    wp.longitude = 46.6753;
    wp.radiusMeters = 120;
    wp.stampsTarget = 8;

    const apple = buildApplePassSpec({
      wp,
      tenant,
      customerName: 'نورة القحطاني',
      customerPhone: '+966551234567',
      points: 45,
      visits: 11,
    });
    expect(apple.formatVersion).toBe(1);
    expect(apple.maxDistance).toBe(120);
    expect(apple.locations[0].latitude).toBe(24.7136);
    expect(apple.barcode.message).toBe('LOY-0551234567');
    expect(apple.storeCard.secondaryFields[0].value).toBe('3 / 8');

    const google = buildGoogleWalletSpec({
      wp,
      tenant,
      customerName: 'نورة القحطاني',
      customerPhone: '0551234567',
      points: 45,
    });
    expect(google.state).toBe('ACTIVE');
    expect(google.loyaltyPoints.balance.int).toBe(45);

    expect(haversineDistanceMeters(24.7136, 46.6753, 24.7136, 46.6753)).toBe(0);
    expect(haversineDistanceMeters(24.7136, 46.6753, 24.7145, 46.6753)).toBeLessThan(120);

    // ESC/POS Z-Report binary generator
    const shift = useOpsStore.getState().shifts[0];
    const metrics = computeShiftMetrics(shift, useOpsStore.getState().orders, useOpsStore.getState().creditNotes);
    const zBytes = buildEscPosZReportBytes(shift, metrics, tenant, getEscPosConfig());
    expect(zBytes[0]).toBe(0x1b);
    expect(zBytes[1]).toBe(0x40);
    expect(zBytes.length).toBeGreaterThan(80);
  });

  it('validates, restores, and clears single-tenant JSON backup without affecting other tenants', async () => {
    const tenant1 = (await db.tenants.get(DEMO_IDS.TENANT_ALASALAH))!;
    const tenant2ProductsBefore = await db.products.where('tenant_id').equals(DEMO_IDS.TENANT_RASHFA).count();
    expect(tenant2ProductsBefore).toBeGreaterThan(0);

    const bad = parseTenantBackupJson('{"type":"wrong"}');
    expect(bad.ok).toBe(false);

    const validJson = JSON.stringify({
      type: 'nuzum_single_tenant_backup_v2',
      exportedAt: new Date().toISOString(),
      tenant: tenant1,
      categories: await db.categories.where('tenant_id').equals(tenant1.id).toArray(),
      products: await db.products.where('tenant_id').equals(tenant1.id).toArray(),
      raw_materials: [],
      product_recipes: [],
      stock_movements: [],
      shifts: [],
      orders: [],
      credit_notes: [],
      coupons: [],
      customers: [],
      suppliers: [],
      purchases: [],
      expenses: [],
      feedbacks: [],
    });

    const parsed = parseTenantBackupJson(validJson);
    expect(parsed.ok).toBe(true);
    await restoreTenantBackupBundle(tenant1, parsed.bundle!);
    await clearTenantTransactions(tenant1.id);

    const tenant1OrdersAfter = await db.orders.where('tenant_id').equals(tenant1.id).count();
    const tenant2ProductsAfter = await db.products.where('tenant_id').equals(DEMO_IDS.TENANT_RASHFA).count();
    expect(tenant1OrdersAfter).toBe(0);
    expect(tenant2ProductsAfter).toBe(tenant2ProductsBefore);
  });

  it('sanitizes empty UUID fields to null and protects staff pin_hash in outbox payloads', () => {
    const kdsCleaned = sanitizeOutboxPayloadForPostgres('kds_ticket', {
      id: 'kds-1',
      order_id: '',
      branch_id: 'br-1',
      pager_number: 'P-07',
    });
    expect(kdsCleaned.order_id).toBeNull();
    expect(kdsCleaned.branch_id).toBe('br-1');

    const staffBlankPin = sanitizeOutboxPayloadForPostgres('staff_member', {
      id: 'st-1',
      auth_user_id: '',
      pin_hash: '',
      name: 'كاشير 1',
    });
    expect(staffBlankPin.auth_user_id).toBeNull();
    expect('pin_hash' in staffBlankPin).toBe(false);

    const staffWithPin = sanitizeOutboxPayloadForPostgres('staff_member', {
      id: 'st-2',
      pin_hash: 'abc123hash',
      name: 'مالك',
    });
    expect(staffWithPin.pin_hash).toBe('abc123hash');
  });

  it('maintains unbroken ZATCA Phase 2 chain across sale -> return -> sale and links kds_ticket_id & qr_order_id', async () => {
    const staleTenant = (await db.tenants.get(DEMO_IDS.TENANT_RASHFA))!;
    const branch = (await db.branches.where('tenant_id').equals(staleTenant.id).first())!;
    const staff = (await db.staff_members.where('tenant_id').equals(staleTenant.id).first())!;
    const prod = (await db.products.where('tenant_id').equals(staleTenant.id).first())!;

    await useCatalogStore.getState().loadCatalog(staleTenant.id, branch.id);
    await useOpsStore.getState().loadOps(staleTenant.id, branch.id);
    if (!useOpsStore.getState().shifts.some((s) => s.branch_id === branch.id && s.status === 'open')) {
      await useOpsStore.getState().openShift({
        tenantId: staleTenant.id,
        branchId: branch.id,
        staffId: staff.id,
        staffName: staff.name,
        openingCash: 100,
        notes: 'اختبار ZATCA',
        currencyCode: staleTenant.currency_code,
      });
    }

    // Seed a pending QR order with assigned pager number to verify linking & pager preservation
    const qrId = '11111111-2222-4333-8444-555555555555';
    const qrOrder: QrPendingOrder = {
      id: qrId,
      client_event_id: '22222222-3333-4444-8555-666666666666',
      tenant_id: staleTenant.id,
      branch_id: branch.id,
      pager_number: 'P-88',
      table_number: '3',
      customer_name: 'عميل QR',
      customer_phone: '0551112233',
      notes: '',
      items: [
        {
          cart_key: prod.id,
          product_id: prod.id,
          name_ar: prod.name_ar,
          name_en: prod.name_en,
          emoji: prod.emoji,
          qty: 2,
          unit_price: prod.price,
          unit_cost: prod.cost,
          modifiers: [],
          removals: [],
          item_note: '',
        },
      ],
      subtotal: prod.price * 2,
      discount_amount: 0,
      coupon_code: null,
      vat_amount: 0,
      total: prod.price * 2,
      status: 'pending',
      created_at: new Date().toISOString(),
    };
    await db.qr_pending_orders.put(qrOrder);
    usePosStore.getState().loadQrPendingOrder(qrOrder);

    // Sale 1 (accepting QR order)
    const sale1 = await usePosStore.getState().completeSale({
      tenant: staleTenant,
      branch,
      staff,
    });
    expect(sale1.ok).toBe(true);
    expect(sale1.order?.pager_number).toBe('P-88');

    const sale1Outbox = await db.sync_outbox
      .where('client_event_id')
      .equals(sale1.order!.client_event_id)
      .first();
    expect(sale1Outbox?.payload.qr_order_id).toBe(qrId);
    expect(typeof sale1Outbox?.payload.kds_ticket_id).toBe('string');
    const createdKds = await db.kds_tickets.get(String(sale1Outbox?.payload.kds_ticket_id));
    expect(createdKds?.order_id).toBe(sale1.order!.id);

    // Return 1 — intentionally pass the STALE tenant snapshot (before Sale 1!)
    const cnRes = await useOpsStore.getState().submitCreditNote({
      tenant: staleTenant,
      branch,
      order: sale1.order!,
      draftItems: [
        {
          item_key: sale1.order!.items[0].cart_key,
          product_id: prod.id,
          name_ar: prod.name_ar,
          name_en: prod.name_en,
          emoji: prod.emoji,
          unit_price: prod.price,
          unit_cost: prod.cost,
          max_qty: 2,
          return_qty: 1,
        },
      ],
      refundMethod: 'cash',
      reason: 'اختبار',
      restockBom: false,
      actorStaffId: staff.id,
      actorName: staff.name,
    });
    expect(cnRes.ok).toBe(true);
    expect(cnRes.creditNote!.zatca_icv).toBe((sale1.order!.zatca_icv ?? 0) + 1);
    expect(cnRes.creditNote!.zatca_pih).toBe(sale1.order!.zatca_hash);

    // Sale 2 — again intentionally pass the STALE tenant snapshot!
    usePosStore.getState().addProductToCart(prod);
    const sale2 = await usePosStore.getState().completeSale({
      tenant: staleTenant,
      branch,
      staff,
    });
    expect(sale2.ok).toBe(true);
    expect(sale2.order!.zatca_icv).toBe((cnRes.creditNote!.zatca_icv ?? 0) + 1);
    expect(sale2.order!.zatca_pih).toBe(cnRes.creditNote!.zatca_hash);

    const chainCheck = verifyZatcaHashChain(
      [
        {
          number: sale1.order!.invoice_number,
          zatca_icv: sale1.order!.zatca_icv,
          zatca_pih: sale1.order!.zatca_pih,
          zatca_hash: sale1.order!.zatca_hash,
        },
        {
          number: cnRes.creditNote!.credit_note_number,
          zatca_icv: cnRes.creditNote!.zatca_icv,
          zatca_pih: cnRes.creditNote!.zatca_pih,
          zatca_hash: cnRes.creditNote!.zatca_hash,
        },
        {
          number: sale2.order!.invoice_number,
          zatca_icv: sale2.order!.zatca_icv,
          zatca_pih: sale2.order!.zatca_pih,
          zatca_hash: sale2.order!.zatca_hash,
        },
      ],
      sale1.order!.zatca_pih || ZATCA_GENESIS_PIH
    );
    expect(chainCheck.valid).toBe(true);
    expect(chainCheck.count).toBe(3);
  });

  it('computes effective expired subscription status in fetchPublicMenuBundle local fallback', async () => {
    const rashfa = (await db.tenants.get(DEMO_IDS.TENANT_RASHFA))!;
    const origExp = rashfa.expires_at;
    try {
      await db.tenants.put({ ...rashfa, subscription_status: 'active', expires_at: '2020-01-01' });
      const bundle = await fetchPublicMenuBundle(rashfa.slug);
      expect(bundle).not.toBeNull();
      expect(bundle!.tenant.subscription_status).toBe('expired');
      expect(typeof bundle!.tenant.wallet_feature_enabled).toBe('boolean');
    } finally {
      await db.tenants.put({ ...rashfa, expires_at: origExp });
    }
  });

  it('launches isolated interactive demo without super admin access and validates phone-as-username signup', async () => {
    // Phone normalization & identifier checks (Arabic numerals, international, local)
    expect(normalizeLoginPhoneDigits('٠٥٠ ١٢٣-٤٥٦٧')).toBe('0501234567');
    expect(normalizeLoginPhoneDigits('+966 50 123 4567')).toBe('966501234567');
    expect(normalizeLoginPhoneDigits('00966501234567')).toBe('966501234567');
    expect(isPhoneLoginIdentifier('0501234567')).toBe(true);
    expect(isPhoneLoginIdentifier('٠١٠١٢٣٤٥٦٧٨')).toBe(true);
    expect(isPhoneLoginIdentifier('Moussa.druid@gmail.com')).toBe(false);
    expect(isPhoneLoginIdentifier('cashier@alasalah')).toBe(false);
    expect(phoneDigitsToAuthEmail('050 123 4567')).toBe('u0501234567@nuzumpos.app');

    const auth = useAuthStore.getState();
    const demoRes = await auth.enterInteractiveDemo();
    expect(demoRes.ok).toBe(true);
    const afterDemo = useAuthStore.getState();
    expect(afterDemo.isSuperAdmin).toBe(false);
    expect(afterDemo.session?.demo_mode).toBe(true);
    expect(afterDemo.activeTenant?.id).toBe(DEMO_IDS.TENANT_ALASALAH);

    const badPhone = await afterDemo.registerCloudTenant({
      phone: '123',
      password: 'password123',
      ownerName: 'أحمد',
      ownerPin: '1234',
      nameAr: 'مقهى الاختبار',
      slug: 'test-cafe',
      businessType: 'مقهى ومختص قهوة',
      currencyCode: 'SAR',
    });
    expect(badPhone.ok).toBe(false);

    const badPin = await afterDemo.registerCloudTenant({
      phone: '0501234567',
      password: 'password123',
      ownerName: 'أحمد',
      ownerPin: '12',
      nameAr: 'مقهى الاختبار',
      slug: 'test-cafe',
      businessType: 'مقهى ومختص قهوة',
      currencyCode: 'SAR',
    });
    expect(badPin.ok).toBe(false);

    const badSlug = await afterDemo.registerCloudTenant({
      phone: '0501234567',
      password: 'password123',
      ownerName: 'أحمد',
      ownerPin: '1234',
      nameAr: 'مقهى الاختبار',
      slug: 'ab',
      businessType: 'مقهى ومختص قهوة',
      currencyCode: 'SAR',
    });
    expect(badSlug.ok).toBe(false);

    const badResetPass = await afterDemo.resetPhoneAccountPassword({
      phone: '0501234567',
      ownerPin: '1234',
      newPassword: '123',
    });
    expect(badResetPass.ok).toBe(false);

    const badEmailReset = await afterDemo.requestEmailPasswordReset('not-an-email');
    expect(badEmailReset.ok).toBe(false);

    await useAuthStore.getState().logout();
  });
});
