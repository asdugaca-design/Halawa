import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import 'fake-indexeddb/auto';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  ROLE_DEFAULT_PERMISSIONS,
  DEFAULT_PLAN_MATRIX,
  ZATCA_GENESIS_PIH,
  type CreditNote,
  type Customer,
  type Expense,
  type Order,
  type Tenant,
} from '../contracts';
import {
  db,
  DEMO_IDS,
  seedInitialDemoDataIfEmpty,
  setOutboxRuntimeContext,
  writeWithOutbox,
} from '../db/dexie';
import { sanitizeOutboxPayloadForPostgres } from '../db/syncOutbox';
import { uiLabel } from '../services/bilingual';
import { bytesToBase64, bytesToHex, hashPin, sha256BytesSync } from '../services/crypto';
import {
  canManageSpecificStaff,
  canManageStaffAccounts,
  checkSectionSubscriptionAccess,
  getTenantDaysUntilExpiry,
  isTenantSuspendedOrExpired,
  resolveTenantFeatures,
} from '../services/entitlements';
import {
  buildArabicPreCheckRasterBytes,
  buildEscPosPreCheckBytes,
  buildEscPosRasterBitmapBytes,
  buildEscPosReceiptBytes,
} from '../services/escpos';
import {
  buildNextPagerNumber,
  normalizePhoneForWhatsApp,
  normalizePhoneKey,
  toLocalDateIso,
} from '../services/formatters';
import {
  buildZatcaUbl21Xml,
  calculateMaxProduciblePortions,
  computeManagementKpis,
  computeReturnTotalsForOrder,
  computeSha256Base64,
  decodeZatcaTlvBase64,
  generateZatcaTlvBase64,
  roundMoney,
  verifyZatcaHashChain,
} from '../services/mathEngine';
import { normalizeAsciiDigits } from '../services/phoneAuth';
import {
  buildNextSubTableNumber,
  buildSentQuantitiesSnapshot,
  computeTableTabSubtotal,
  computeUnsentDeltaItems,
  mergeItemsIntoTab,
  mergeSentQuantities,
  normalizeTableNumber,
  parseTableTabRoundFromInvoice,
  reconcileSentQuantities,
  splitTableTabItems,
} from '../services/tableTabHelpers';
import { parseTenantBackupJson, restoreTenantBackupBundle } from '../services/tenantBackup';
import { useAuthStore } from '../stores/authStore';
import { useCatalogStore } from '../stores/catalogStore';
import { useFinanceStore } from '../stores/financeStore';
import { useOpsStore } from '../stores/opsStore';
import { usePosStore } from '../stores/posStore';

describe('Audit Regression Suite — Financial Math, ZATCA XML & Hash Chain', () => {
  it('rounds IEEE-754 half-way values and negative numbers symmetrically without drift', () => {
    expect(roundMoney(35.855, 2)).toBe(35.86);
    expect(roundMoney(1.005, 2)).toBe(1.01);
    expect(roundMoney(-35.855, 2)).toBe(-35.86);
    expect(roundMoney(0.1 + 0.2, 2)).toBe(0.3);
    expect(roundMoney(-0.0001, 2)).toBe(0);
    expect(Object.is(roundMoney(-0.0001, 2), -0)).toBe(false);
    expect(roundMoney(1e-7, 2)).toBe(0);
    expect(roundMoney(1.2345, 3)).toBe(1.235);
  });

  it('builds valid ZATCA UBL 2.1 XML for inclusive-VAT invoices without double-taxing lines', () => {
    const xml = buildZatcaUbl21Xml({
      docNumber: 'INV-2001',
      createdAt: '2026-12-09T10:00:00.000Z',
      total: 115,
      vatAmount: 15,
      items: [{ name_ar: 'لاتيه مختص', qty: 1, unit_price: 115 }],
      typeCode: '388',
      uuid: '11111111-1111-4111-8111-111111111111',
      icv: 1,
      pih: ZATCA_GENESIS_PIH,
      tenant: {
        name_ar: 'محمصة الاختبار',
        vat_number: '300000000000003',
        cr_number: '1010101010',
        address: 'الرياض',
        currency_code: 'SAR',
        vat_mode: 'inclusive',
        vat_rate: 15,
        zatca_config: {
          env: 'sandbox',
          street: 'King Fahd',
          building: '1234',
          district: 'Olaya',
          city: 'Riyadh',
          postal_code: '12345',
          proxy_url: '',
          icv: 1,
          last_pih: ZATCA_GENESIS_PIH,
        },
      },
      vatMode: 'inclusive',
      vatRate: 15,
    });

    // Line price and line extension must be net ex-VAT (100.00), NOT 115.00
    expect(xml).toContain('<cbc:PriceAmount currencyID="SAR">100.00</cbc:PriceAmount>');
    expect(xml).toContain('<cbc:LineExtensionAmount currencyID="SAR">100.00</cbc:LineExtensionAmount>');
    expect(xml).toContain('<cbc:Percent>15.00</cbc:Percent>');
    expect(xml).toContain('<cbc:TaxInclusiveAmount currencyID="SAR">115.00</cbc:TaxInclusiveAmount>');
  });

  it('emits AllowanceCharge on discounted invoices and PaymentMeans InstructionNote on Type 381 credit notes', () => {
    const xml = buildZatcaUbl21Xml({
      docNumber: 'CN-3001',
      originalInvoiceNumber: 'INV-2001',
      createdAt: '2026-12-09T10:15:00.000Z',
      total: 103.5,
      vatAmount: 13.5,
      items: [{ name_ar: 'برجر', qty: 2, unit_price: 50 }],
      typeCode: '381',
      uuid: '22222222-2222-4222-8222-222222222222',
      icv: 2,
      pih: 'prev-hash',
      tenant: {
        name_ar: 'مطعم الاختبار',
        vat_number: '300000000000003',
        cr_number: '1010101010',
        address: 'جدة',
        currency_code: 'SAR',
        vat_mode: 'exclusive',
        vat_rate: 15,
        zatca_config: {
          env: 'sandbox',
          street: 'Main',
          building: '10',
          district: 'Central',
          city: 'Jeddah',
          postal_code: '22222',
          proxy_url: '',
          icv: 2,
          last_pih: 'prev-hash',
        },
      },
      vatMode: 'exclusive',
      vatRate: 15,
      discountAmount: 10,
      creditNoteReason: 'خطأ في إدخال الطلب',
    });

    expect(xml).toContain('<cac:BillingReference>');
    expect(xml).toContain('<cbc:ID>INV-2001</cbc:ID>');
    expect(xml).toContain('<cac:PaymentMeans>');
    expect(xml).toContain('<cbc:InstructionNote>خطأ في إدخال الطلب</cbc:InstructionNote>');
    expect(xml).toContain('<cac:AllowanceCharge>');
    expect(xml).toContain('<cbc:AllowanceTotalAmount currencyID="SAR">10.00</cbc:AllowanceTotalAmount>');
    expect(xml).toContain('<cbc:TaxExclusiveAmount currencyID="SAR">90.00</cbc:TaxExclusiveAmount>');
  });

  it('classifies small exclusive-VAT orders accurately and caps multi-step partial returns', () => {
    // 0.15 exclusive + 15% VAT (0.02) = 0.17 (diff is 0.02 < 0.05 — previously misclassified as inclusive!)
    const smallExclusive = computeReturnTotalsForOrder(
      { subtotal: 0.15, discount_amount: 0, vat_amount: 0.02, total: 0.17 },
      [{ unit_price: 0.15, unit_cost: 0.05, return_qty: 1, max_qty: 1 }],
      2
    );
    expect(smallExclusive.vatAmount).toBe(0.02);
    expect(smallExclusive.totalRefund).toBe(0.17);

    // Multi-step 3x partial return on a 10 SAR inclusive order (VAT 1.30) must NEVER over-refund
    const order = {
      id: 'ord-multi',
      subtotal: 10,
      discount_amount: 0,
      vat_amount: 1.3,
      total: 10,
      vat_mode: 'inclusive' as const,
    };
    const r1 = computeReturnTotalsForOrder(
      order,
      [{ unit_price: 3.33, unit_cost: 1, return_qty: 1, max_qty: 3 }],
      2,
      []
    );
    const cn1: Pick<CreditNote, 'original_order_id' | 'subtotal' | 'discount_share' | 'vat_amount' | 'total'> = {
      original_order_id: 'ord-multi',
      subtotal: r1.returnedSubtotal,
      discount_share: r1.discountShare,
      vat_amount: r1.vatAmount,
      total: r1.totalRefund,
    };
    const r2 = computeReturnTotalsForOrder(
      order,
      [{ unit_price: 3.33, unit_cost: 1, return_qty: 1, max_qty: 2 }],
      2,
      [cn1]
    );
    const cn2 = {
      original_order_id: 'ord-multi',
      subtotal: r2.returnedSubtotal,
      discount_share: r2.discountShare,
      vat_amount: r2.vatAmount,
      total: r2.totalRefund,
    };
    const r3 = computeReturnTotalsForOrder(
      order,
      [{ unit_price: 3.34, unit_cost: 1, return_qty: 1, max_qty: 1 }],
      2,
      [cn1, cn2]
    );

    expect(roundMoney(r1.totalRefund + r2.totalRefund + r3.totalRefund, 2)).toBe(10);
    expect(roundMoney(r1.vatAmount + r2.vatAmount + r3.vatAmount, 2)).toBe(1.3);
  });

  it('detects ICV gaps and duplicate ICVs in verifyZatcaHashChain', () => {
    const gapRes = verifyZatcaHashChain([
      { number: 'INV-1', zatca_icv: 1, zatca_pih: ZATCA_GENESIS_PIH, zatca_hash: 'h1' },
      { number: 'INV-3', zatca_icv: 3, zatca_pih: 'h1', zatca_hash: 'h3' },
    ]);
    expect(gapRes.valid).toBe(false);
    expect(gapRes.brokenAtIcv).toBe(3);

    const dupRes = verifyZatcaHashChain([
      { number: 'INV-1', zatca_icv: 1, zatca_pih: ZATCA_GENESIS_PIH, zatca_hash: 'h1' },
      { number: 'INV-1B', zatca_icv: 1, zatca_pih: 'h1', zatca_hash: 'h2' },
    ]);
    expect(dupRes.valid).toBe(false);
  });
});

describe('Audit Regression Suite — Formatters, Entitlements & ESC/POS', () => {
  it('wraps buildNextPagerNumber from 999 back to 101 and normalizes Arabic/Gulf phone numbers', () => {
    // Pagers are ordered newest-first (as returned by posStore)
    expect(buildNextPagerNumber(['999', '998'])).toBe('101');
    expect(buildNextPagerNumber(['101', '999'])).toBe('102');
    expect(buildNextPagerNumber(['102', '101'])).toBe('103');
    expect(normalizePhoneKey('٠٥٥١٢٣٤٥٦٧')).toBe('0551234567');
    expect(normalizePhoneKey('+966 55 123 4567')).toBe('0551234567');
    expect(normalizePhoneKey('00966551234567')).toBe('0551234567');
    expect(normalizePhoneKey('+20 100 123 4567')).toBe('01001234567');
    expect(toLocalDateIso(new Date(2026, 11, 9))).toBe('2026-12-09');
  });

  it('fixes -0 expiry days and guarantees Super Admin bypass in checkSectionSubscriptionAccess', () => {
    const today = toLocalDateIso();
    const expiredTenant = {
      id: 't-exp',
      slug: 'exp',
      plan_id: 'free',
      subscription_status: 'expired',
      expires_at: today,
      feature_overrides: {},
    } as unknown as Tenant;

    const days = getTenantDaysUntilExpiry(expiredTenant);
    expect(Object.is(days, -0)).toBe(false);

    const superAccess = checkSectionSubscriptionAccess(
      'cloud-zatca',
      true,
      expiredTenant,
      DEFAULT_PLAN_MATRIX
    );
    expect(superAccess.allowed).toBe(true);

    const regularAccess = checkSectionSubscriptionAccess(
      'cloud-zatca',
      false,
      expiredTenant,
      DEFAULT_PLAN_MATRIX
    );
    expect(regularAccess.allowed).toBe(false);
  });

  it('kicks cash drawer on split orders with cash > 0 and prints VAT 0% when vat_mode is none', () => {
    const tenant = {
      id: 't-1',
      name_ar: 'مقهى',
      name_en: 'Cafe',
      vat_number: '300000000000003',
      phone: '0550000000',
      currency_code: 'SAR',
      vat_mode: 'none',
      vat_rate: 15,
      footer_note: 'Thanks',
    } as unknown as Tenant;

    const splitOrder = {
      invoice_number: 'INV-5001',
      pager_number: '101',
      order_type: 'takeaway',
      table_number: '',
      created_at: '2026-12-09T11:00:00.000Z',
      items: [
        {
          name_ar: 'قهوة',
          name_en: 'Coffee',
          qty: 1,
          unit_price: 20,
          modifiers: [],
          removals: [],
          item_note: '',
        },
      ],
      subtotal: 20,
      discount_amount: 0,
      vat_amount: 0,
      vat_mode: 'none',
      total: 20,
      payment_method: 'split',
      cash_paid: 10,
      card_paid: 10,
      cash_received: 10,
      cash_change: 0,
    } as unknown as Order;

    const bytes = buildEscPosReceiptBytes(splitOrder, tenant, {
      driver: 'webusb',
      paperWidth: 80,
      baudRate: 9600,
      proxyUrl: '',
      autoCut: true,
      drawerKick: true,
      autoPrint: false,
    });
    const decoded = new TextDecoder().decode(bytes);
    expect(decoded).toContain('VAT (0%):');
    expect(decoded).toContain('Cash Part:');
    expect(decoded).toContain('Card Part:');
    // Drawer kick command bytes ESC p 0 25 250 (0x1b 0x70 0x00 0x19 0xfa)
    const hasKick = bytes.some(
      (_, i) =>
        bytes[i] === 0x1b &&
        bytes[i + 1] === 0x70 &&
        bytes[i + 2] === 0x00 &&
        bytes[i + 3] === 0x19 &&
        bytes[i + 4] === 0xfa
    );
    expect(hasKick).toBe(true);
  });
});

describe('Audit Regression Suite — Outbox, Catalog FIFO, Purchases & Credit Notes', () => {
  beforeAll(async () => {
    await db.open();
    await seedInitialDemoDataIfEmpty();
    setOutboxRuntimeContext({ tenantId: DEMO_IDS.TENANT_ALASALAH, demoMode: false, isSuperAdmin: false });
  });

  it('coalesces duplicate client_event_id in writeWithOutbox without ConstraintError and strips protected tenant columns', async () => {
    const fixedEventId = '88888888-8888-4888-8888-888888888801';
    const exp: Expense = {
      id: '88888888-8888-4888-8888-888888888802',
      client_event_id: fixedEventId,
      tenant_id: DEMO_IDS.TENANT_ALASALAH,
      branch_id: DEMO_IDS.BRANCH_MAIN_1,
      title: 'كهرباء أولى',
      category: 'كهرباء ومياه',
      amount: 100,
      expense_date: '2026-12-09',
      notes: '',
      created_at: new Date().toISOString(),
    };

    await writeWithOutbox({
      table: db.expenses,
      record: exp,
      tenantId: exp.tenant_id,
      entityType: 'expense',
      clientEventId: fixedEventId,
    });

    // Editing the same expense with the same clientEventId must coalesce cleanly
    await expect(
      writeWithOutbox({
        table: db.expenses,
        record: { ...exp, title: 'كهرباء محدّثة', amount: 250 },
        tenantId: exp.tenant_id,
        entityType: 'expense',
        clientEventId: fixedEventId,
      })
    ).resolves.toBe(fixedEventId);

    const outboxRows = await db.sync_outbox.where('client_event_id').equals(fixedEventId).toArray();
    expect(outboxRows).toHaveLength(1);
    expect(outboxRows[0].payload.amount).toBe(250);

    // Demo mode must skip outbox enqueueing
    setOutboxRuntimeContext({ tenantId: DEMO_IDS.TENANT_ALASALAH, demoMode: true, isSuperAdmin: false });
    const demoEvId = '88888888-8888-4888-8888-888888888899';
    await writeWithOutbox({
      table: db.expenses,
      record: { ...exp, id: '88888888-8888-4888-8888-888888888898', client_event_id: demoEvId },
      tenantId: exp.tenant_id,
      entityType: 'expense',
      clientEventId: demoEvId,
    });
    expect(await db.sync_outbox.where('client_event_id').equals(demoEvId).count()).toBe(0);
    setOutboxRuntimeContext({ tenantId: DEMO_IDS.TENANT_ALASALAH, demoMode: false, isSuperAdmin: false });

    // Protected tenant columns stripped for owners, preserved for super admins
    const rawTenantPayload = {
      id: 't-1',
      name_ar: 'مقهى',
      plan_id: 'enterprise',
      subscription_status: 'active',
      expires_at: '2099-12-31',
      feature_overrides: { pos: true },
      max_branches_override: 99,
      monthly_price_override: 0,
    };
    const ownerSanitized = sanitizeOutboxPayloadForPostgres('tenant', rawTenantPayload, {
      isSuperAdmin: false,
    });
    expect(ownerSanitized.name_ar).toBe('مقهى');
    expect(ownerSanitized.plan_id).toBeUndefined();
    expect(ownerSanitized.subscription_status).toBeUndefined();
    expect(ownerSanitized.expires_at).toBeUndefined();
    expect(ownerSanitized.feature_overrides).toBeUndefined();
    expect(ownerSanitized.max_branches_override).toBeUndefined();

    const adminSanitized = sanitizeOutboxPayloadForPostgres('tenant', rawTenantPayload, {
      isSuperAdmin: true,
    });
    expect(adminSanitized.plan_id).toBe('enterprise');
    expect(adminSanitized.subscription_status).toBe('active');
  });

  it('enqueues parent product before product_recipe in FIFO outbox order and deduplicates BOM materials', async () => {
    await db.sync_outbox.clear();
    await useCatalogStore.getState().loadCatalog(DEMO_IDS.TENANT_ALASALAH, DEMO_IDS.BRANCH_MAIN_1);
    const cat = useCatalogStore.getState().categories[0];
    const mat = useCatalogStore.getState().rawMaterials[0];
    expect(cat).toBeDefined();
    expect(mat).toBeDefined();

    const prodId = '88888888-8888-4888-8888-888888888777';
    const nowIso = new Date().toISOString();
    await useCatalogStore.getState().saveProduct({
      product: {
        id: prodId,
        tenant_id: DEMO_IDS.TENANT_ALASALAH,
        category_id: cat.id,
        name_ar: 'موكا اختبار FIFO',
        name_en: 'FIFO Test Mocha',
        emoji: '☕',
        price: 22,
        cost: 6,
        barcode: '',
        description: '',
        calories: 180,
        image_url: '',
        available: true,
        allergens: [],
        tags: { spicy: false, isNew: true, veg: true },
        modifiers: [],
        removals: [],
        updated_at: nowIso,
      },
      recipes: [
        { material_id: mat.id, qty_per_unit: 0.02 },
        { material_id: mat.id, qty_per_unit: 0.03 }, // duplicate material should be merged to 0.05
      ],
    });

    const outbox = await db.sync_outbox.orderBy('id').toArray();
    const productIdx = outbox.findIndex(
      (r) => r.entity_type === 'product' && r.payload.id === prodId
    );
    const recipeRows = outbox.filter(
      (r) => r.entity_type === 'product_recipe' && r.payload.product_id === prodId
    );
    expect(productIdx).toBeGreaterThanOrEqual(0);
    expect(recipeRows).toHaveLength(1);
    expect(recipeRows[0].payload.qty_per_unit).toBe(0.05);
    expect((recipeRows[0].id ?? 0) > (outbox[productIdx].id ?? 0)).toBe(true);
  });

  it('strips inclusive VAT on purchase material cost, reverses stock on deletePurchase, and blocks deleting suppliers with unpaid AP', async () => {
    await useCatalogStore.getState().loadCatalog(DEMO_IDS.TENANT_ALASALAH, DEMO_IDS.BRANCH_MAIN_1);
    await useFinanceStore.getState().loadFinance(DEMO_IDS.TENANT_ALASALAH, DEMO_IDS.BRANCH_MAIN_1);
    const mat = useCatalogStore.getState().rawMaterials[0];
    const startStock = Number(mat.current_stock) || 0;

    const sup = await useFinanceStore.getState().saveSupplier({
      tenantId: DEMO_IDS.TENANT_ALASALAH,
      name: 'مورد اختبار ذمم',
      phone: '0559998877',
      vat_number: '',
      notes: '',
    });

    // Save inclusive-VAT purchase (115 SAR inclusive @ 15% => net unit cost = 100 SAR) with unpaid balance
    const pur = await useFinanceStore.getState().savePurchase({
      tenantId: DEMO_IDS.TENANT_ALASALAH,
      branchId: DEMO_IDS.BRANCH_MAIN_1,
      purchaseDate: '2026-12-09',
      supplierId: sup.id,
      supplierName: sup.name,
      category: 'مواد خام ومكونات',
      vatMode: 'inclusive',
      vatRate: 15,
      items: [
        {
          name: mat.name,
          unit: mat.unit,
          qty: 5,
          unit_cost: 115,
          line_total: 575,
          linked_material_id: mat.id,
          linked_product_id: null,
          update_product_cost: false,
        },
      ],
      initialPaidAmount: 100,
      paymentMethod: 'transfer',
      notes: '',
      actorName: 'مدير',
      decimals: 2,
    });

    const matAfterPurchase = await db.raw_materials.get(mat.id);
    expect(matAfterPurchase?.current_stock).toBe(roundMoney(startStock + 5, 3));
    expect(matAfterPurchase?.unit_cost).toBe(100);

    // Deleting supplier with unpaid AP must be rejected
    const blockedDel = await useFinanceStore.getState().deleteSupplier(sup.id, DEMO_IDS.TENANT_ALASALAH);
    expect(blockedDel.ok).toBe(false);

    // Deleting the purchase must reverse the +5 stock back to startStock
    await useFinanceStore.getState().deletePurchase(pur.id, DEMO_IDS.TENANT_ALASALAH, 'مدير');
    const matAfterDelete = await db.raw_materials.get(mat.id);
    expect(matAfterDelete?.current_stock).toBe(roundMoney(startStock, 3));

    // Now supplier has no unpaid purchases and can be deleted cleanly
    const allowedDel = await useFinanceStore.getState().deleteSupplier(sup.id, DEMO_IDS.TENANT_ALASALAH);
    expect(allowedDel.ok).toBe(true);
  });

  it('blocks cash credit notes without an open shift and reverses customer loyalty points on card credit note', async () => {
    const tenant = (await db.tenants.get(DEMO_IDS.TENANT_ALASALAH))!;
    const branch = (await db.branches.get(DEMO_IDS.BRANCH_MAIN_1))!;
    await useOpsStore.getState().loadOps(tenant.id, branch.id);

    // Close any open shifts in branch first
    for (const sh of useOpsStore.getState().shifts.filter((s) => s.status === 'open')) {
      await useOpsStore.getState().closeShift({
        shiftId: sh.id,
        actualCash: sh.expected_cash,
        notes: 'test close',
        staffId: DEMO_IDS.STAFF_OWNER_1,
        staffName: 'مالك',
        currencyCode: tenant.currency_code,
      });
    }

    const cust: Customer = {
      id: '77777777-7777-4777-8777-777777777701',
      tenant_id: tenant.id,
      name: 'عميل الولاء',
      phone: '0557776655',
      loyalty_points: 50,
      redeemed_points: 0,
      visits_count: 5,
      total_spent: 500,
      last_order_at: new Date().toISOString(),
      created_at: new Date().toISOString(),
    };
    await db.customers.put(cust);

    const order: Order = {
      id: '77777777-7777-4777-8777-777777777702',
      client_event_id: '77777777-7777-4777-8777-777777777703',
      tenant_id: tenant.id,
      branch_id: branch.id,
      shift_id: null,
      invoice_number: 'INV-9901',
      pager_number: '199',
      source: 'POS',
      order_type: 'takeaway',
      table_number: '',
      customer_name: cust.name,
      customer_phone: cust.phone,
      notes: '',
      items: [
        {
          cart_key: 'p-ret',
          product_id: DEMO_IDS.PROD_1,
          name_ar: 'برجر اختبار',
          name_en: 'Test Burger',
          emoji: '🍔',
          qty: 1,
          unit_price: 100,
          unit_cost: 30,
          modifiers: [],
          removals: [],
          item_note: '',
        },
      ],
      subtotal: 100,
      discount_amount: 0,
      coupon_code: null,
      vat_amount: 15,
      vat_mode: 'exclusive',
      total: 115,
      total_cost: 30,
      payment_method: 'card',
      cash_paid: 0,
      card_paid: 115,
      cash_received: 0,
      cash_change: 0,
      cashier_staff_id: DEMO_IDS.STAFF_OWNER_1,
      cashier_name: 'مالك',
      zatca_icv: null,
      zatca_uuid: null,
      zatca_hash: null,
      zatca_pih: null,
      zatca_status: 'pending_report',
      created_at: new Date().toISOString(),
    };
    await db.orders.put(order);

    const draftItems = [
      {
        item_key: 'p-ret',
        product_id: DEMO_IDS.PROD_1,
        name_ar: 'برجر اختبار',
        name_en: 'Test Burger',
        emoji: '🍔',
        unit_price: 100,
        unit_cost: 30,
        max_qty: 1,
        return_qty: 1,
      },
    ];

    // 1. Cash refund without open shift must fail
    const cashFail = await useOpsStore.getState().submitCreditNote({
      tenant,
      branch,
      order,
      draftItems,
      refundMethod: 'cash',
      reason: 'طلب العميل',
      restockBom: false,
      actorStaffId: DEMO_IDS.STAFF_OWNER_1,
      actorName: 'مالك',
    });
    expect(cashFail.ok).toBe(false);

    // 2. Card refund succeeds and reverses 11 points (floor(115 / 10)) & 115 total_spent
    const cardOk = await useOpsStore.getState().submitCreditNote({
      tenant,
      branch,
      order,
      draftItems,
      refundMethod: 'card',
      reason: 'طلب العميل',
      restockBom: false,
      actorStaffId: DEMO_IDS.STAFF_OWNER_1,
      actorName: 'مالك',
    });
    expect(cardOk.ok).toBe(true);
    const updatedCust = await db.customers.get(cust.id);
    expect(updatedCust?.loyalty_points).toBe(39);
    expect(updatedCust?.total_spent).toBe(385);
  });
});

describe('Round 2 Audit Regression Suite — Pure-JS SHA-256, Digits, Bilingual & SQL Integrity', () => {
  it('computes exact FIPS 180-4 SHA-256 vectors in pure JS matching WebCrypto for PINs and ZATCA hashes', async () => {
    const enc = (s: string) => new TextEncoder().encode(s);
    // Standard NIST SHA-256 test vectors
    expect(bytesToHex(sha256BytesSync(enc('')))).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
    );
    expect(bytesToHex(sha256BytesSync(enc('abc')))).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    );
    expect(
      bytesToHex(
        sha256BytesSync(enc('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'))
      )
    ).toBe('248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1');

    // Pure-JS sync hash must match WebCrypto async hashPin & computeSha256Base64 bit-for-bit
    const pinScope = 'tenant-uuid-1234';
    const webCryptoPinHash = await hashPin('1234', pinScope);
    const syncPinHash = bytesToHex(sha256BytesSync(enc(`${pinScope}:1234`)));
    expect(syncPinHash).toBe(webCryptoPinHash);

    const sampleXml = '<Invoice><cbc:ID>INV-١٠٤٨</cbc:ID><cbc:Name>قهوة مختصة</cbc:Name></Invoice>';
    const webCryptoXmlB64 = await computeSha256Base64(sampleXml);
    const syncXmlB64 = bytesToBase64(sha256BytesSync(enc(sampleXml)));
    expect(syncXmlB64).toBe(webCryptoXmlB64);
  });

  it('normalizes Arabic/Persian PIN digits, multi-country WhatsApp numbers, and empty-Arabic uiLabel', () => {
    expect(normalizeAsciiDigits('١٢٣٤')).toBe('1234');
    expect(normalizeAsciiDigits('۱۲۳۴abc')).toBe('1234');
    expect(normalizePhoneForWhatsApp('٠٥٥١٢٣٤٥٦٧', 'SAR')).toBe('966551234567');
    expect(normalizePhoneForWhatsApp('0501234567', 'AED')).toBe('971501234567');
    expect(normalizePhoneForWhatsApp('01001234567', 'EGP')).toBe('201001234567');
    expect(normalizePhoneForWhatsApp('0791234567', 'JOD')).toBe('962791234567');
    expect(uiLabel('', 'Iced Latte', 'ar')).toBe('Iced Latte');
    expect(uiLabel('', 'Iced Latte', 'both')).toBe('Iced Latte');
    expect(uiLabel('لاتيه', 'Latte', 'both')).toBe('لاتيه / Latte');
  });

  it('guards 001_schema_rls_rpc.sql against known runtime and idempotency regressions', () => {
    const sqlPath = resolve(process.cwd(), 'supabase/migrations/001_schema_rls_rpc.sql');
    const sql = readFileSync(sqlPath, 'utf8');

    // 1. kds_tickets has no updated_at column — TV pager board must never reference k.updated_at
    expect(sql).not.toContain('k.updated_at');
    // 2. Never DROP FUNCTION ... CASCADE on re-run (destroys dependent storage policies)
    expect(sql).not.toMatch(/DROP\s+FUNCTION\s+IF\s+EXISTS\s+private\.get_user_tenant_ids\(\)\s+CASCADE/i);
    // 3. Explicit write grants on staff_members alongside column-level SELECT
    expect(sql).toContain('GRANT INSERT, UPDATE, DELETE ON public.staff_members TO authenticated;');
    // 4. Unified customer phone normalizer exists and is granted
    expect(sql).toContain('CREATE OR REPLACE FUNCTION private.normalize_customer_phone');
    expect(sql).toContain('GRANT EXECUTE ON FUNCTION private.normalize_customer_phone(text) TO authenticated;');
    // 5. Cross-branch credit_notes cleanup inside admin_delete_branch
    expect(sql).toContain('original_order_id IN (SELECT id FROM public.orders WHERE branch_id = p_branch_id)');
  });
});

describe('Round 3 Audit Regression Suite — Multi-Branch BOM, Demo Outbox & Live KDS/Sync Guards', () => {
  it('preserves Branch 1 BOM recipes when saving a product from a branch with zero raw materials and skips outbox in demo mode', async () => {
    await db.open();
    await seedInitialDemoDataIfEmpty();

    const prodId = '66666666-6666-4666-8666-666666669991';
    const branch1MatId = '55555555-5555-4555-8555-555555559991';
    const branch1RecipeId = '77777777-7777-4777-8777-777777779991';

    await db.products.put({
      id: prodId,
      tenant_id: DEMO_IDS.TENANT_ALASALAH,
      category_id: DEMO_IDS.CAT_BURGERS,
      name_ar: 'برجر فروع متعددة',
      name_en: 'Multi-Branch Burger',
      description: '',
      barcode: '',
      emoji: '🍔',
      image_url: '',
      price: 35,
      cost: 12,
      calories: null,
      tags: { spicy: false, isNew: false, veg: false },
      allergens: [],
      modifiers: [],
      removals: [],
      available: true,
      updated_at: new Date().toISOString(),
    });
    await db.product_recipes.put({
      id: branch1RecipeId,
      tenant_id: DEMO_IDS.TENANT_ALASALAH,
      product_id: prodId,
      material_id: branch1MatId,
      qty_per_unit: 0.2,
    });

    // Simulate switching to Branch 2 which has 0 raw materials loaded
    useCatalogStore.setState({ rawMaterials: [] });

    // 1. In demo mode, saveProduct must NOT enqueue any sync_outbox rows AND must NOT wipe Branch 1's BOM
    setOutboxRuntimeContext({ tenantId: DEMO_IDS.TENANT_ALASALAH, demoMode: true, isSuperAdmin: false });
    await db.sync_outbox.clear();

    const prod = (await db.products.get(prodId))!;
    await useCatalogStore.getState().saveProduct({
      product: { ...prod, price: 39, updated_at: new Date().toISOString() },
      recipes: [],
    });

    expect(await db.sync_outbox.count()).toBe(0);
    const preservedRecipe = await db.product_recipes.get(branch1RecipeId);
    expect(preservedRecipe).toBeDefined();
    expect(preservedRecipe?.qty_per_unit).toBe(0.2);

    // 2. In normal cloud mode, saveProduct MUST enqueue the product upsert while STILL preserving Branch 1's BOM
    setOutboxRuntimeContext({ tenantId: DEMO_IDS.TENANT_ALASALAH, demoMode: false, isSuperAdmin: false });
    await useCatalogStore.getState().saveProduct({
      product: { ...prod, price: 41, updated_at: new Date().toISOString() },
      recipes: [],
    });

    const outboxItems = await db.sync_outbox.toArray();
    expect(outboxItems.some((o) => o.entity_type === 'product' && o.operation === 'upsert')).toBe(true);
    expect(outboxItems.some((o) => o.entity_type === 'product_recipe' && o.operation === 'delete')).toBe(false);
    expect(await db.product_recipes.get(branch1RecipeId)).toBeDefined();

    // Clean up test rows
    await db.product_recipes.delete(branch1RecipeId);
    await db.products.delete(prodId);
    await db.sync_outbox.clear();
  });

  it('guards Round 3 sync, standalone KDS/TV, and offline-delete invariants', () => {
    const cloudSyncSrc = readFileSync(resolve(process.cwd(), 'src/db/cloudSync.ts'), 'utf8');
    const standaloneKdsSrc = readFileSync(
      resolve(process.cwd(), 'src/features/kds-pager/StandaloneKdsPage.tsx'),
      'utf8'
    );
    const standaloneTvSrc = readFileSync(
      resolve(process.cwd(), 'src/features/kds-pager/StandaloneTvPagerPage.tsx'),
      'utf8'
    );

    // cloudSync must prevent resurrecting offline-deleted records and must reconcile feedbacks
    expect(cloudSyncSrc).toContain('pendingDeleteIds');
    expect(cloudSyncSrc).toContain('table: db.feedbacks');

    // Standalone KDS must pull cloud tickets during polling/realtime updates
    expect(standaloneKdsSrc).toContain('pullCloudKdsTickets');
    expect(standaloneKdsSrc).toContain('syncAndRefresh');

    // Standalone TV board must stabilize polling interval on boolean isCloudBoard
    expect(standaloneTvSrc).toContain('const isCloudBoard = cloudTickets !== null;');
  });
});

describe('Round 4 Audit Regression Suite — POS Demo/ZATCA Outbox, Inventory Stock Safety, Backup & SQL P0 Guards', () => {
  it('skips outbox in demo mode on POS completeSale and never enqueues redundant tenant upserts on cloud sale', async () => {
    await db.open();
    await seedInitialDemoDataIfEmpty();
    const tenant = (await db.tenants.get(DEMO_IDS.TENANT_ALASALAH))!;
    const branch = (await db.branches.get(DEMO_IDS.BRANCH_MAIN_1))!;
    const staff = (await db.staff_members.get(DEMO_IDS.STAFF_OWNER_1))!;

    await useOpsStore.getState().loadOps(tenant.id, branch.id);
    if (!useOpsStore.getState().shifts.some((s) => s.status === 'open' && s.branch_id === branch.id)) {
      await useOpsStore.getState().openShift({
        tenantId: tenant.id,
        branchId: branch.id,
        staffId: staff.id,
        staffName: staff.name,
        openingCash: 100,
        notes: 'R4 test shift',
        currencyCode: tenant.currency_code,
      });
    }

    const demoItem = {
      cart_key: 'r4_item_1',
      product_id: DEMO_IDS.PROD_1,
      name_ar: 'لاتيه اختبار',
      name_en: 'Test Latte',
      emoji: '☕',
      qty: 1,
      unit_price: 20,
      unit_cost: 6,
      modifiers: [],
      removals: [],
      item_note: '',
    };

    // 1. Demo mode must enqueue ZERO rows in sync_outbox
    setOutboxRuntimeContext({ tenantId: tenant.id, demoMode: true, isSuperAdmin: false });
    await db.sync_outbox.clear();
    usePosStore.setState({ cart: [demoItem], paymentMethod: 'cash', cashReceived: 30 });
    const demoSale = await usePosStore.getState().completeSale({
      tenant,
      branch,
      staff,
      allowTenantSync: true,
    });
    expect(demoSale.ok).toBe(true);
    expect(await db.sync_outbox.count()).toBe(0);

    // 2. Normal cloud mode must enqueue process_pos_sale RPC and MUST NOT enqueue redundant tenant upsert
    setOutboxRuntimeContext({ tenantId: tenant.id, demoMode: false, isSuperAdmin: false });
    await db.sync_outbox.clear();
    usePosStore.setState({ cart: [demoItem], paymentMethod: 'cash', cashReceived: 30 });
    const cloudSale = await usePosStore.getState().completeSale({
      tenant,
      branch,
      staff,
      allowTenantSync: true,
    });
    expect(cloudSale.ok).toBe(true);
    const outbox = await db.sync_outbox.toArray();
    expect(outbox.some((r) => r.entity_type === 'order' && r.rpc_name === 'process_pos_sale')).toBe(true);
    expect(outbox.some((r) => r.entity_type === 'tenant')).toBe(false);
    await db.sync_outbox.clear();
  });

  it('preserves concurrent raw_material current_stock when saving metadata and skips outbox on demo stock adjust', async () => {
    await db.open();
    await seedInitialDemoDataIfEmpty();

    const matId = '55555555-5555-4555-8555-555555558881';
    await db.raw_materials.put({
      id: matId,
      tenant_id: DEMO_IDS.TENANT_ALASALAH,
      branch_id: DEMO_IDS.BRANCH_MAIN_1,
      name: 'بن مختص',
      category: 'قهوة',
      unit: 'كجم',
      current_stock: 14.5,
      min_threshold: 3,
      unit_cost: 65,
      updated_at: new Date().toISOString(),
    });

    // Save metadata with a stale modal stock snapshot (20) — live stock (14.5) must be preserved
    setOutboxRuntimeContext({ tenantId: DEMO_IDS.TENANT_ALASALAH, demoMode: true, isSuperAdmin: false });
    await db.sync_outbox.clear();
    await useCatalogStore.getState().saveRawMaterial({
      id: matId,
      tenantId: DEMO_IDS.TENANT_ALASALAH,
      branchId: DEMO_IDS.BRANCH_MAIN_1,
      name: 'بن إثيوبي مختص',
      category: 'قهوة',
      unit: 'كجم',
      current_stock: 20,
      min_threshold: 4,
      unit_cost: 70,
    });
    const afterMeta = await db.raw_materials.get(matId);
    expect(afterMeta?.name).toBe('بن إثيوبي مختص');
    expect(afterMeta?.current_stock).toBe(14.5);

    // Adjusting stock in demo mode must update Dexie without enqueueing sync_outbox rows
    await useCatalogStore.getState().adjustRawMaterialStock({
      materialId: matId,
      newStock: 12.25,
      note: 'جرد اختباري',
      actorName: 'مالك',
    });
    const afterAdjust = await db.raw_materials.get(matId);
    expect(afterAdjust?.current_stock).toBe(12.25);
    expect(await db.sync_outbox.count()).toBe(0);

    await db.raw_materials.delete(matId);
  });

  it('rejects malformed backup collections and remaps cross-tenant backups when bundle.tenant is missing', async () => {
    await db.open();
    await seedInitialDemoDataIfEmpty();

    const invalidParsed = parseTenantBackupJson(
      JSON.stringify({
        type: 'nuzum_single_tenant_backup_v2',
        products: [],
        orders: [],
        categories: { broken: true },
      })
    );
    expect(invalidParsed.ok).toBe(false);

    const targetTenant = (await db.tenants.get(DEMO_IDS.TENANT_RASHFA))!;
    const foreignOrderId = '99999999-9999-4999-8999-999999991111';
    const validParsed = parseTenantBackupJson(
      JSON.stringify({
        type: 'nuzum_single_tenant_backup_v2',
        exportedAt: new Date().toISOString(),
        products: [],
        orders: [
          {
            id: foreignOrderId,
            client_event_id: '99999999-9999-4999-8999-999999992222',
            tenant_id: DEMO_IDS.TENANT_ALASALAH,
            branch_id: DEMO_IDS.BRANCH_MAIN_1,
            shift_id: null,
            invoice_number: 'INV-9001',
            pager_number: '101',
            source: 'POS',
            order_type: 'takeaway',
            table_number: '',
            customer_name: '',
            customer_phone: '',
            notes: '',
            items: [],
            subtotal: 10,
            discount_amount: 0,
            coupon_code: null,
            loyalty_points_redeemed: 0,
            vat_amount: 1.5,
            total: 11.5,
            total_cost: 3,
            payment_method: 'cash',
            cash_paid: 11.5,
            card_paid: 0,
            cash_received: 11.5,
            cash_change: 0,
            cashier_staff_id: DEMO_IDS.STAFF_OWNER_1,
            cashier_name: 'مالك',
            zatca_icv: 99,
            zatca_uuid: '99999999-9999-4999-8999-999999993333',
            zatca_hash: 'FOREIGN_HASH',
            zatca_pih: ZATCA_GENESIS_PIH,
            zatca_status: 'reported',
            zatca_xml: '<Invoice/>',
            created_at: new Date().toISOString(),
          },
        ],
      })
    );
    expect(validParsed.ok).toBe(true);
    await restoreTenantBackupBundle(targetTenant, validParsed.bundle!);
    const restoredOrders = await db.orders.where('tenant_id').equals(targetTenant.id).toArray();
    expect(restoredOrders.length).toBe(1);
    expect(restoredOrders[0].id).not.toBe(foreignOrderId);
    expect(restoredOrders[0].zatca_icv).toBeNull();
    expect(restoredOrders[0].zatca_hash).toBeNull();
    expect(restoredOrders[0].cashier_staff_id).toBe('');
  });

  it('guards Round 4 SQL & syncOutbox P0 invariants', () => {
    const sql = readFileSync(resolve(process.cwd(), 'supabase/migrations/001_schema_rls_rpc.sql'), 'utf8');
    const outboxSrc = readFileSync(resolve(process.cwd(), 'src/db/syncOutbox.ts'), 'utf8');

    // SQL P0 guards
    expect(sql).toContain("IF tbl IN ('orders', 'credit_notes', 'branches', 'shifts', 'stock_movements') THEN");
    expect(sql).toContain("RAISE EXCEPTION 'CANNOT_DELETE_LAST_BRANCH'");
    expect(sql).toContain('SET branch_id = v_fallback_branch_id');
    expect(sql).toContain("RAISE EXCEPTION 'ORIGINAL_ORDER_NOT_FOUND'");
    expect(sql).toContain("RAISE EXCEPTION 'INVALID_BRANCH_FOR_TENANT'");
    expect(sql).toContain('IF p_rating IS NULL OR p_rating < 1 OR p_rating > 5 THEN');
    expect(sql).toContain("= 'manager' AND role = 'cashier' AND auth_user_id IS NULL");

    // syncOutbox P0 guards
    expect(outboxSrc).toContain("if (item.entity_type === 'staff_member' && sanitized.id)");
    expect(outboxSrc).toContain("throw new Error('ZATCA_PARENT_NOT_SYNCED_YET')");
    expect(outboxSrc).toContain('ignoreDuplicates: true');
    expect(outboxSrc).toContain('pendingForceIgnoreBackoff');
  });
});

describe('Audit Regression Suite — Round 5 Deep Hardening', () => {
  it('enforces ISO expiry dates, fail-closed null tenant entitlements, and manager/cashier RBAC parity', () => {
    expect(
      isTenantSuspendedOrExpired({
        subscription_status: 'active',
        expires_at: '2020-01-01T00:00:00.000Z',
      })
    ).toBe(true);
    expect(getTenantDaysUntilExpiry({ expires_at: '2020-01-01T00:00:00.000Z' })).toBeLessThan(0);

    // Null tenant must fail closed to 'free' plan (never 'pro')
    const nullFeatures = resolveTenantFeatures(null, DEFAULT_PLAN_MATRIX);
    expect(nullFeatures.inventoryBom).toBe(false);
    expect(nullFeatures.cloudZatca).toBe(false);

    // Cashiers cannot manage staff accounts even if permissions object was mutated
    expect(
      canManageStaffAccounts(false, {
        role: 'cashier',
        permissions: { ...ROLE_DEFAULT_PERMISSIONS.cashier, canManageStaff: true },
      })
    ).toBe(false);
    expect(
      canManageStaffAccounts(false, {
        role: 'manager',
        permissions: { ...ROLE_DEFAULT_PERMISSIONS.manager, canManageStaff: false },
      })
    ).toBe(false);
    expect(
      canManageStaffAccounts(false, {
        role: 'manager',
        permissions: { ...ROLE_DEFAULT_PERMISSIONS.manager, canManageStaff: true },
      })
    ).toBe(true);
    expect(
      canManageStaffAccounts(false, {
        role: 'owner',
        permissions: ROLE_DEFAULT_PERMISSIONS.owner,
      })
    ).toBe(true);
  });

  it('prevents IEEE-754 BOM underflow, reconciles inclusive ZATCA XML line totals, and validates windowed chains', async () => {
    const portions = calculateMaxProduciblePortions(
      [{ material_id: 'm1', qty_per_unit: 0.1 }],
      [
        {
          id: 'm1',
          tenant_id: 't1',
          branch_id: 'b1',
          name: 'حليب',
          category: 'ألبان',
          unit: 'لتر',
          current_stock: 0.3,
          min_threshold: 0.1,
          unit_cost: 6,
          updated_at: '2026-12-09T00:00:00Z',
        },
      ]
    );
    expect(portions).toBe(3);

    const negPortions = calculateMaxProduciblePortions(
      [{ material_id: 'm1', qty_per_unit: 1 }],
      [
        {
          id: 'm1',
          tenant_id: 't1',
          branch_id: 'b1',
          name: 'بن',
          category: 'حبوب',
          unit: 'كجم',
          current_stock: -5,
          min_threshold: 1,
          unit_cost: 50,
          updated_at: '2026-12-09T00:00:00Z',
        },
      ]
    );
    expect(negPortions).toBe(0);

    // 3 lines of 10.00 SAR inclusive (total=30.00, vat=3.91, ex-VAT=26.09): sum of LineExtensionAmounts must equal 26.09
    const xml = buildZatcaUbl21Xml({
      docNumber: 'INV-R5-1',
      createdAt: '2026-12-09T12:00:00.000Z',
      total: 30,
      vatAmount: 3.91,
      items: [
        { name_ar: 'شاي 1', qty: 1, unit_price: 10 },
        { name_ar: 'شاي 2', qty: 1, unit_price: 10 },
        { name_ar: 'شاي 3', qty: 1, unit_price: 10 },
      ],
      typeCode: '388',
      uuid: '11111111-1111-4111-8111-111111111115',
      icv: 5,
      pih: ZATCA_GENESIS_PIH,
      tenant: {
        name_ar: 'مقهى الاختبار',
        vat_number: '300000000000003',
        cr_number: '1010101010',
        address: 'الرياض',
        currency_code: 'SAR',
        vat_mode: 'inclusive',
        vat_rate: 15,
        zatca_config: {
          env: 'sandbox',
          icv: 5,
          last_pih: ZATCA_GENESIS_PIH,
          street: 'طريق الملك فهد',
          building: '1234',
          district: 'العليا',
          city: 'الرياض',
          postal_code: '12345',
          proxy_url: '',
        },
      },
    });
    const lineExtMatches = [...xml.matchAll(/<cbc:LineExtensionAmount currencyID="SAR">([0-9.]+)<\/cbc:LineExtensionAmount>/g)];
    // First match is LegalMonetaryTotal; following 3 matches are InvoiceLine LineExtensionAmounts
    const lineExts = lineExtMatches.slice(1).map((m) => Number(m[1]));
    expect(lineExts.length).toBe(3);
    expect(roundMoney(lineExts.reduce((a, b) => a + b, 0), 2)).toBe(26.09);

    // Windowed ZATCA hash chain (starting at ICV 10 after a 500-order cap) must still verify cleanly
    const xml10 = '<Invoice>ICV10</Invoice>';
    const hash10 = await computeSha256Base64(xml10);
    const xml11 = '<Invoice>ICV11</Invoice>';
    const hash11 = await computeSha256Base64(xml11);
    const windowedRes = verifyZatcaHashChain([
      {
        number: 'INV-10',
        zatca_icv: 10,
        zatca_pih: 'PRIOR_HASH_9',
        zatca_hash: hash10,
      },
      {
        number: 'INV-11',
        zatca_icv: 11,
        zatca_pih: hash10,
        zatca_hash: hash11,
      },
    ]);
    expect(windowedRes.valid).toBe(true);
    expect(windowedRes.brokenAtIcv).toBeUndefined();
  });

  it('rejects non-finite/non-positive coupons & expenses and blocks cross-branch credit note returns', async () => {
    await db.open();
    await seedInitialDemoDataIfEmpty();
    setOutboxRuntimeContext({ tenantId: DEMO_IDS.TENANT_ALASALAH, demoMode: true, isSuperAdmin: false });

    const badCoupon = await useCatalogStore.getState().saveCoupon({
      tenantId: DEMO_IDS.TENANT_ALASALAH,
      code: 'INF50',
      type: 'fixed',
      value: Number.POSITIVE_INFINITY,
      min_order: 0,
      expires_at: '',
      decimals: 2,
    });
    expect(badCoupon.ok).toBe(false);

    const kwdCoupon = await useCatalogStore.getState().saveCoupon({
      tenantId: DEMO_IDS.TENANT_ALASALAH,
      code: 'KWD125',
      type: 'fixed',
      value: 1.255,
      min_order: 5.5,
      expires_at: '',
      decimals: 3,
    });
    expect(kwdCoupon.ok).toBe(true);
    const savedKwd = await db.coupons
      .where('tenant_id')
      .equals(DEMO_IDS.TENANT_ALASALAH)
      .filter((c) => c.code === 'KWD125')
      .first();
    expect(savedKwd?.value).toBe(1.255);
    if (savedKwd) await db.coupons.delete(savedKwd.id);

    await expect(
      useFinanceStore.getState().saveExpense({
        tenantId: DEMO_IDS.TENANT_ALASALAH,
        branchId: DEMO_IDS.BRANCH_MAIN_1,
        title: 'مصروف تالف',
        category: 'تشغيلية',
        amount: Number.POSITIVE_INFINITY,
        expense_date: '2026-12-09',
        notes: '',
        decimals: 2,
      })
    ).rejects.toThrow();

    // Cross-branch credit note return must be rejected
    const tenant = (await db.tenants.get(DEMO_IDS.TENANT_ALASALAH))!;
    const branch2 = (await db.branches.where('tenant_id').equals(DEMO_IDS.TENANT_ALASALAH).toArray())[1];
    if (branch2) {
      const crossBranchRes = await useOpsStore.getState().submitCreditNote({
        tenant,
        branch: branch2,
        order: {
          id: '88888888-8888-4888-8888-888888888881',
          client_event_id: '88888888-8888-4888-8888-888888888882',
          tenant_id: DEMO_IDS.TENANT_ALASALAH,
          branch_id: DEMO_IDS.BRANCH_MAIN_1,
          shift_id: null,
          invoice_number: 'INV-BR1',
          pager_number: '101',
          source: 'POS',
          order_type: 'takeaway',
          table_number: '',
          customer_name: '',
          customer_phone: '',
          notes: '',
          items: [
            {
              cart_key: 'k1',
              product_id: 'p1',
              name_ar: 'لاتيه',
              name_en: 'Latte',
              emoji: '☕',
              unit_price: 20,
              unit_cost: 5,
              qty: 1,
              modifiers: [],
              removals: [],
              item_note: '',
            },
          ],
          subtotal: 20,
          discount_amount: 0,
          coupon_code: null,
          loyalty_points_redeemed: 0,
          vat_amount: 3,
          total: 23,
          total_cost: 5,
          payment_method: 'cash',
          cash_paid: 23,
          card_paid: 0,
          cash_received: 23,
          cash_change: 0,
          cashier_staff_id: DEMO_IDS.STAFF_OWNER_1,
          cashier_name: 'مالك',
          zatca_icv: 1,
          zatca_uuid: '88888888-8888-4888-8888-888888888883',
          zatca_hash: null,
          zatca_pih: null,
          zatca_status: 'reported',
          zatca_xml: null,
          created_at: new Date().toISOString(),
        },
        draftItems: [
          {
            item_key: 'k1',
            product_id: 'p1',
            name_ar: 'لاتيه',
            name_en: 'Latte',
            emoji: '☕',
            unit_price: 20,
            unit_cost: 5,
            max_qty: 1,
            return_qty: 1,
          },
        ],
        refundMethod: 'cash',
        reason: 'اختبار فرع مخالف',
        restockBom: false,
        actorStaffId: DEMO_IDS.STAFF_OWNER_1,
        actorName: 'مالك',
      });
      expect(crossBranchRes.ok).toBe(false);
    }
  });

  it('seeds demo tenant cleanly even when a real production tenant already exists in Dexie', async () => {
    await db.open();
    const realTenantId = '77777777-7777-4777-8777-777777777701';
    await db.tenants.delete(DEMO_IDS.TENANT_ALASALAH);
    await db.tenants.put({
      ...((await db.tenants.get(DEMO_IDS.TENANT_RASHFA)) as Tenant),
      id: realTenantId,
      slug: 'real-prod-cafe-r5',
      name_ar: 'مقهى حقيقي',
    });

    await seedInitialDemoDataIfEmpty();
    const seededDemo = await db.tenants.get(DEMO_IDS.TENANT_ALASALAH);
    const preservedReal = await db.tenants.get(realTenantId);
    expect(seededDemo?.id).toBe(DEMO_IDS.TENANT_ALASALAH);
    expect(preservedReal?.slug).toBe('real-prod-cafe-r5');

    await db.tenants.delete(realTenantId);
  });

  it('guards Round 5 security, sync pagination, KDS/Menu offline resilience, and CSP headers', () => {
    const sql = readFileSync(resolve(process.cwd(), 'supabase/migrations/001_schema_rls_rpc.sql'), 'utf8');
    const authSrc = readFileSync(resolve(process.cwd(), 'src/stores/authStore.ts'), 'utf8');
    const cloudSyncSrc = readFileSync(resolve(process.cwd(), 'src/db/cloudSync.ts'), 'utf8');
    const lockSrc = readFileSync(resolve(process.cwd(), 'src/features/auth/PosLockOverlay.tsx'), 'utf8');
    const resetSrc = readFileSync(resolve(process.cwd(), 'src/features/auth/ResetPasswordPage.tsx'), 'utf8');
    const kdsSrc = readFileSync(resolve(process.cwd(), 'src/features/kds-pager/StandaloneKdsPage.tsx'), 'utf8');
    const menuHelpersSrc = readFileSync(resolve(process.cwd(), 'src/features/menu/publicMenuHelpers.ts'), 'utf8');
    const headersSrc = readFileSync(resolve(process.cwd(), 'public/_headers'), 'utf8');
    const viteSrc = readFileSync(resolve(process.cwd(), 'vite.config.ts'), 'utf8');

    // SQL normalized phone + currency decimals
    expect(sql).toContain('CREATE OR REPLACE FUNCTION private.trg_normalize_customer_phone()');
    expect(sql).toContain('v_decimals := CASE');

    // Auth demo isolation + localStorage POS lock
    expect(authSrc).toContain('export const POS_LOCK_PREFIX');
    expect(authSrc).not.toContain('|| (await db.tenants.toArray())[0]');

    // CloudSync pagination + outbox preservation
    expect(cloudSyncSrc).toContain('async function fetchPaginated');
    expect(cloudSyncSrc).toContain('hasPendingSaleOrReturnRpc');
    expect(cloudSyncSrc).toContain('getWindowCutoffIso');

    // Top-Layer native <dialog> POS lock & strict recovery check
    expect(lockSrc).toContain('showModal()');
    expect(resetSrc).toContain('urlHasRecoveryParams');

    // Standalone KDS outbox context + production auth guard
    expect(kdsSrc).toContain('setOutboxRuntimeContext');
    expect(kdsSrc).toContain('isTenantSuspendedOrExpired');

    // Public menu never silently dumps cloud orders into Dexie when offline
    expect(menuHelpersSrc).toContain('mapPublicRpcError');
    expect(menuHelpersSrc).toContain('isExplicitlyOffline');

    // Security headers & PWA SW Storage caching
    expect(headersSrc).toContain('Strict-Transport-Security:');
    expect(headersSrc).toContain('Content-Security-Policy:');
    expect(viteSrc).toContain('(rest|auth|realtime|functions)\\/v1\\/');
    expect(viteSrc).toContain('navigateFallbackDenylist');
  });
});

describe('Audit Regression Suite — Round 6 Security, RBAC, CSP & Concurrency', () => {
  it('guarantees strict idempotency of normalizePhoneKey across GCC/Egypt formats with leading zero after country code', () => {
    const samples: Array<[string, string]> = [
      ['+966 050 123 4567', '0501234567'],
      ['009660501234567', '0501234567'],
      ['966501234567', '0501234567'],
      ['0501234567', '0501234567'],
      ['٠٥٠١٢٣٤٥٦٧', '0501234567'],
      ['+20 01012345678', '01012345678'],
      ['00201012345678', '01012345678'],
    ];
    for (const [input, expected] of samples) {
      const first = normalizePhoneKey(input);
      expect(first).toBe(expected);
      expect(normalizePhoneKey(first)).toBe(first);
    }
  });

  it('enforces canManageSpecificStaff parity with Postgres RLS (blocks manager edits on cloud-linked cashiers)', () => {
    const owner = { role: 'owner' as const, permissions: ROLE_DEFAULT_PERMISSIONS.owner };
    const manager = {
      role: 'manager' as const,
      permissions: { ...ROLE_DEFAULT_PERMISSIONS.manager, canManageStaff: true },
    };
    const localCashier = { role: 'cashier' as const, auth_user_id: null };
    const cloudCashier = { role: 'cashier' as const, auth_user_id: '11111111-1111-4111-8111-111111111199' };
    const otherManager = { role: 'manager' as const, auth_user_id: null };

    expect(canManageSpecificStaff(false, manager, localCashier)).toBe(true);
    expect(canManageSpecificStaff(false, manager, cloudCashier)).toBe(false);
    expect(canManageSpecificStaff(false, manager, otherManager)).toBe(false);
    expect(canManageSpecificStaff(false, owner, cloudCashier)).toBe(true);
    expect(canManageSpecificStaff(true, null, cloudCashier)).toBe(true);
  });

  it('rejects weak or repeating owner PINs during cloud tenant signup', async () => {
    for (const weakPin of ['1234', '0000', '111111', '999999']) {
      const res = await useAuthStore.getState().registerCloudTenant({
        phone: '0501234567',
        password: 'StrongPassword123',
        nameAr: 'مقهى الاختبار',
        slug: 'test-cafe-r6',
        ownerName: 'مالك الاختبار',
        ownerPin: weakPin,
        businessType: 'cafe',
        currencyCode: 'SAR',
      });
      expect(res.ok).toBe(false);
      expect(res.error).toContain('PIN');
    }
  });

  it('detects cross-tenant backup mismatches in secondary tables and resets ZATCA chain state cleanly', async () => {
    await db.open();
    await seedInitialDemoDataIfEmpty();

    const targetTenant = (await db.tenants.get(DEMO_IDS.TENANT_RASHFA))!;
    // Seed non-zero ZATCA state on target tenant to verify cross-tenant restore resets it
    await db.tenants.put({
      ...targetTenant,
      zatca_config: {
        ...targetTenant.zatca_config,
        icv: 42,
        last_pih: 'NON_GENESIS_PREVIOUS_HASH',
      },
    });
    const hydratedTarget = (await db.tenants.get(DEMO_IDS.TENANT_RASHFA))!;

    const foreignExpenseId = '66666666-6666-4666-8666-666666666601';
    const parsed = parseTenantBackupJson(
      JSON.stringify({
        type: 'nuzum_single_tenant_backup_v2',
        exportedAt: new Date().toISOString(),
        products: [],
        orders: [],
        expenses: [
          {
            id: foreignExpenseId,
            tenant_id: DEMO_IDS.TENANT_ALASALAH,
            branch_id: DEMO_IDS.BRANCH_MAIN_1,
            title: 'مصروف مستورد من منشأة أخرى',
            category: 'تشغيلية',
            amount: 55,
            expense_date: '2026-12-09',
            notes: '',
            created_at: new Date().toISOString(),
          },
        ],
      })
    );
    expect(parsed.ok).toBe(true);

    await restoreTenantBackupBundle(hydratedTarget, parsed.bundle!);

    const updatedTenant = (await db.tenants.get(DEMO_IDS.TENANT_RASHFA))!;
    expect(updatedTenant.zatca_config.icv).toBe(0);
    expect(updatedTenant.zatca_config.last_pih).toBe(ZATCA_GENESIS_PIH);

    const restoredExpenses = await db.expenses.where('tenant_id').equals(DEMO_IDS.TENANT_RASHFA).toArray();
    expect(restoredExpenses.length).toBe(1);
    expect(restoredExpenses[0].id).not.toBe(foreignExpenseId);
    expect(restoredExpenses[0].branch_id).toBe(updatedTenant.active_branch_id);
  });

  it('returns structured error/success results from opsStore.deleteCashMovement', async () => {
    await db.open();
    await seedInitialDemoDataIfEmpty();
    setOutboxRuntimeContext({ tenantId: DEMO_IDS.TENANT_ALASALAH, demoMode: true, isSuperAdmin: false });

    const missingShiftRes = await useOpsStore.getState().deleteCashMovement({
      shiftId: '00000000-0000-4000-8000-000000000099',
      movementId: 'mv-missing',
    });
    expect(missingShiftRes.ok).toBe(false);

    const shiftId = '55555555-5555-4555-8555-555555555501';
    const movementId = '55555555-5555-4555-8555-555555555502';
    await db.shifts.put({
      id: shiftId,
      tenant_id: DEMO_IDS.TENANT_ALASALAH,
      branch_id: DEMO_IDS.BRANCH_MAIN_1,
      shift_number: 'SH-R6-1',
      opened_by_staff_id: DEMO_IDS.STAFF_OWNER_1,
      opened_by_name: 'مالك',
      closed_by_staff_id: null,
      closed_by_name: '',
      status: 'open',
      opening_cash: 200,
      expected_cash: 250,
      actual_cash: null,
      variance: null,
      z_snapshot: null,
      cash_movements: [
        {
          id: movementId,
          type: 'in',
          amount: 50,
          reason: 'تغذية درج',
          actor_name: 'مالك',
          created_at: new Date().toISOString(),
        },
      ],
      notes: '',
      opened_at: new Date().toISOString(),
      closed_at: null,
    });

    const missingMoveRes = await useOpsStore.getState().deleteCashMovement({
      shiftId,
      movementId: 'non-existent-mv',
    });
    expect(missingMoveRes.ok).toBe(false);

    const okRes = await useOpsStore.getState().deleteCashMovement({
      shiftId,
      movementId,
      currencyCode: 'SAR',
    });
    expect(okRes.ok).toBe(true);
    const updatedShift = await db.shifts.get(shiftId);
    expect(updatedShift?.cash_movements).toHaveLength(0);
    expect(updatedShift?.expected_cash).toBe(200);

    await db.shifts.delete(shiftId);
  });

  it('guards Round 6 SQL privilege/concurrency locks, CSP print safety, WhatsApp tab safety, and zod bundle split', () => {
    const sql = readFileSync(resolve(process.cwd(), 'supabase/migrations/001_schema_rls_rpc.sql'), 'utf8');
    const menuDesignerSrc = readFileSync(resolve(process.cwd(), 'src/features/menu-studio/MenuDesignerModal.tsx'), 'utf8');
    const signupSrc = readFileSync(resolve(process.cwd(), 'src/features/auth/SignupPage.tsx'), 'utf8');
    const lockSrc = readFileSync(resolve(process.cwd(), 'src/features/auth/PosLockOverlay.tsx'), 'utf8');
    const modalSrc = readFileSync(resolve(process.cwd(), 'src/components/ui/Modal.tsx'), 'utf8');
    const formattersSrc = readFileSync(resolve(process.cwd(), 'src/services/formatters.ts'), 'utf8');
    const headersSrc = readFileSync(resolve(process.cwd(), 'public/_headers'), 'utf8');
    const contractsIdxSrc = readFileSync(resolve(process.cwd(), 'src/contracts/index.ts'), 'utf8');
    const viteSrc = readFileSync(resolve(process.cwd(), 'vite.config.ts'), 'utf8');

    // SQL P0 security, fiscal immutability & concurrency invariants
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.protect_staff_auth_user_column()');
    expect(sql).toContain('CREATE TRIGGER trg_protect_staff_auth_user');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS private.pin_verify_attempts');
    expect(sql).toContain("RAISE EXCEPTION 'BRANCH_HAS_FISCAL_RECORDS'");
    expect(sql).toContain("RAISE EXCEPTION 'REFUND_EXCEEDS_ORDER_TOTAL'");
    expect(sql).toContain('pg_advisory_xact_lock');
    expect(sql).toContain('SET search_path = pg_catalog, extensions, public');
    expect(sql).toContain("coalesce(u.raw_app_meta_data ->> 'role', '') <> 'super_admin'");
    expect(sql).toContain('v_old_icv > v_new_icv');
    expect(sql).toContain('tenants_lower_slug_uidx');
    expect(sql).toContain('coupons_tenant_upper_code_uidx');
    expect(sql).toContain('staff_tenant_lower_username_uidx');
    expect(sql).toContain('private.get_user_can_manage_staff');
    expect(sql).not.toContain('expires_at::date');

    // CSP-safe print (no inline onclick) & narrow ZATCA-preserving outbox payload
    expect(menuDesignerSrc).not.toContain('onclick="window.print()"');
    expect(menuDesignerSrc).toContain("addEventListener('click'");
    expect(menuDesignerSrc).toContain('outboxPayload');

    // Auth signup, top-layer POS lock & zero-authStore Modal isolation
    expect(signupSrc).not.toContain("useState('1234')");
    expect(lockSrc).toContain('data-pos-lock-overlay="1"');
    expect(lockSrc).toContain("closedby: 'none'");
    expect(modalSrc).not.toContain('authStore');
    expect(modalSrc).toContain('data-pos-lock-overlay');

    // WhatsApp safe external navigation (no noopener null-handle redirect hijack)
    const managementSrc = readFileSync(resolve(process.cwd(), 'src/features/management/ManagementPage.tsx'), 'utf8');
    expect(formattersSrc).toContain('export function openExternalLinkSafely');
    expect(formattersSrc.replace(/\/\*[\s\S]*?\*\//g, '')).not.toContain('window.location.assign');
    expect(managementSrc).toContain('openExternalLinkSafely');
    expect(managementSrc).not.toContain('window.location.assign');

    // CSP & bundle split
    expect(headersSrc).toContain("object-src 'none'");
    expect(headersSrc).toContain('wss:');
    expect(contractsIdxSrc).not.toContain('./schemas');
    expect(viteSrc).toContain("return 'vendor-zod'");
  });
});

describe('Audit Regression Suite — Round 7 Deep Verification & Security', () => {
  it('blocks deleted coupons from resurrecting in completeSale, resets tender on order recall, and isolates branch carts via syncScope', async () => {
    await db.open();
    await seedInitialDemoDataIfEmpty();
    setOutboxRuntimeContext({ tenantId: DEMO_IDS.TENANT_ALASALAH, demoMode: true, isSuperAdmin: false });

    const tenant = (await db.tenants.get(DEMO_IDS.TENANT_ALASALAH))!;
    const branches = await db.branches.where('tenant_id').equals(DEMO_IDS.TENANT_ALASALAH).toArray();
    const branch1 = branches[0]!;
    const staff = (await db.staff_members.get(DEMO_IDS.STAFF_OWNER_1))!;
    const product = (await db.products.where('tenant_id').equals(DEMO_IDS.TENANT_ALASALAH).first())!;

    // Ensure open shift exists for branch1
    const existingOpen = await db.shifts
      .where('[tenant_id+branch_id+status]')
      .equals([tenant.id, branch1.id, 'open'])
      .first();
    let createdShiftId: string | null = null;
    if (!existingOpen) {
      createdShiftId = '44444444-4444-4444-8444-444444444401';
      await db.shifts.put({
        id: createdShiftId,
        tenant_id: tenant.id,
        branch_id: branch1.id,
        shift_number: 'SH-R7-TEST',
        status: 'open',
        opened_by_staff_id: staff.id,
        opened_by_name: staff.name,
        closed_by_staff_id: null,
        closed_by_name: '',
        opening_cash: 100,
        cash_movements: [],
        expected_cash: 100,
        actual_cash: null,
        variance: null,
        z_snapshot: null,
        notes: '',
        opened_at: new Date().toISOString(),
        closed_at: null,
      });
    }

    const deletedCouponId = '44444444-4444-4444-8444-444444444402';
    const deletedCoupon = {
      id: deletedCouponId,
      tenant_id: tenant.id,
      code: 'GHOST50',
      type: 'percent' as const,
      value: 50,
      min_order: 0,
      expires_at: '',
      active: true,
      uses_count: 0,
      created_at: new Date().toISOString(),
    };

    const pos = usePosStore.getState();
    pos.resetSessionState();
    pos.addProductToCart(product);
    pos.applyCoupon(deletedCoupon);

    // Coupon does NOT exist in db.coupons (deleted) -> sale must fail cleanly and NOT resurrect it
    const res = await usePosStore.getState().completeSale({ tenant, branch: branch1, staff });
    expect(res.ok).toBe(false);
    expect(usePosStore.getState().appliedCoupon).toBeNull();
    expect(await db.coupons.get(deletedCouponId)).toBeUndefined();

    // Stale cashReceived must reset when loading a reorder / held order
    usePosStore.getState().setCashReceived(250);
    usePosStore.getState().setDiscountMode('percent');
    usePosStore.getState().loadOrderForReorder({
      id: '44444444-4444-4444-8444-444444444403',
      client_event_id: '44444444-4444-4444-8444-444444444404',
      tenant_id: tenant.id,
      branch_id: branch1.id,
      shift_id: null,
      invoice_number: 'INV-R7',
      pager_number: '101',
      source: 'POS',
      order_type: 'takeaway',
      table_number: '',
      customer_name: '',
      customer_phone: '',
      notes: '',
      items: usePosStore.getState().cart,
      subtotal: product.price,
      discount_amount: 0,
      coupon_code: null,
      loyalty_points_redeemed: 0,
      vat_amount: 0,
      total: product.price,
      total_cost: 0,
      payment_method: 'cash',
      cash_paid: product.price,
      card_paid: 0,
      cash_received: product.price,
      cash_change: 0,
      cashier_staff_id: staff.id,
      cashier_name: staff.name,
      zatca_icv: 1,
      zatca_uuid: '44444444-4444-4444-8444-444444444405',
      zatca_hash: null,
      zatca_pih: null,
      zatca_status: 'reported',
      zatca_xml: null,
      created_at: new Date().toISOString(),
    });
    expect(usePosStore.getState().cashReceived).toBe(0);
    expect(usePosStore.getState().discountMode).toBe('fixed');

    // syncScope isolates cart across branch switches
    usePosStore.getState().resetSessionState();
    usePosStore.getState().syncScope(tenant.id, 'branch-a');
    usePosStore.getState().addProductToCart(product);
    expect(usePosStore.getState().cart.length).toBe(1);
    const switched = usePosStore.getState().syncScope(tenant.id, 'branch-b');
    expect(switched).toBe(true);
    expect(usePosStore.getState().cart.length).toBe(0);
    usePosStore.getState().resetSessionState();

    if (createdShiftId) await db.shifts.delete(createdShiftId);
  });

  it('drops sub-0.0005 and NaN BOM recipe quantities instead of writing qty_per_unit=0 and keeps category sort_order 1-based', async () => {
    await db.open();
    await seedInitialDemoDataIfEmpty();
    setOutboxRuntimeContext({ tenantId: DEMO_IDS.TENANT_ALASALAH, demoMode: true, isSuperAdmin: false });
    await useCatalogStore.getState().loadCatalog(DEMO_IDS.TENANT_ALASALAH, DEMO_IDS.BRANCH_MAIN_1);

    const existingProd = useCatalogStore.getState().products[0]!;
    const existingMat = useCatalogStore.getState().rawMaterials[0]!;
    const testProdId = '44444444-4444-4444-8444-444444444410';

    await useCatalogStore.getState().saveProduct({
      product: { ...existingProd, id: testProdId, name_ar: 'صنف اختبار BOM' },
      recipes: [
        { material_id: existingMat.id, qty_per_unit: 0.0004 },
        { material_id: existingMat.id, qty_per_unit: Number.NaN },
      ],
    });
    const savedRecipes = await db.product_recipes.where('product_id').equals(testProdId).toArray();
    expect(savedRecipes).toHaveLength(0);
    await db.products.delete(testProdId);

    // Category reorder must produce 1-based sort_order (>= 1), never 0
    const catsBefore = useCatalogStore.getState().categories;
    if (catsBefore.length >= 2) {
      await useCatalogStore.getState().moveCategoryOrder(catsBefore[1].id, 'up');
      const catsAfter = useCatalogStore.getState().categories;
      expect(Math.min(...catsAfter.map((c) => c.sort_order))).toBeGreaterThanOrEqual(1);
    }
  });

  it('preserves customized super_admin_config when seedInitialDemoDataIfEmpty re-seeds demo tenants', async () => {
    await db.open();
    await seedInitialDemoDataIfEmpty();

    const customWhatsapp = '966599887766';
    const existingCfg = await db.app_meta.get('super_admin_config');
    await db.app_meta.put({
      key: 'super_admin_config',
      value: {
        ...((existingCfg?.value as Record<string, unknown>) || {}),
        support_whatsapp: customWhatsapp,
      },
    });
    await db.tenants.delete(DEMO_IDS.TENANT_ALASALAH);

    await seedInitialDemoDataIfEmpty();
    const afterSeed = await db.app_meta.get('super_admin_config');
    expect((afterSeed?.value as { support_whatsapp?: string })?.support_whatsapp).toBe(customWhatsapp);
  });

  it('guards Round 7 P0/P1 invariants across SQL signup trigger, ResetPasswordPage, StandaloneKdsPage, CommandPalette, syncOutbox, cloudSync & CSS print', () => {
    const sql = readFileSync(resolve(process.cwd(), 'supabase/migrations/001_schema_rls_rpc.sql'), 'utf8');
    const resetSrc = readFileSync(resolve(process.cwd(), 'src/features/auth/ResetPasswordPage.tsx'), 'utf8');
    const sbClientSrc = readFileSync(resolve(process.cwd(), 'src/services/supabaseClient.ts'), 'utf8');
    const kdsStandaloneSrc = readFileSync(resolve(process.cwd(), 'src/features/kds-pager/StandaloneKdsPage.tsx'), 'utf8');
    const authShellSrc = readFileSync(resolve(process.cwd(), 'src/features/auth/AuthenticatedShell.tsx'), 'utf8');
    const cmdPaletteSrc = readFileSync(resolve(process.cwd(), 'src/components/layout/CommandPaletteModal.tsx'), 'utf8');
    const posSrc = readFileSync(resolve(process.cwd(), 'src/features/pos/PosPage.tsx'), 'utf8');
    const invSrc = readFileSync(resolve(process.cwd(), 'src/features/invoices/InvoicesPage.tsx'), 'utf8');
    const outboxSrc = readFileSync(resolve(process.cwd(), 'src/db/syncOutbox.ts'), 'utf8');
    const cloudSyncSrc = readFileSync(resolve(process.cwd(), 'src/db/cloudSync.ts'), 'utf8');
    const cssSrc = readFileSync(resolve(process.cwd(), 'src/styles/index.css'), 'utf8');
    const menuHelpersSrc = readFileSync(resolve(process.cwd(), 'src/features/menu/publicMenuHelpers.ts'), 'utf8');
    const purchasesSrc = readFileSync(resolve(process.cwd(), 'src/features/purchases-suppliers/PurchasesPage.tsx'), 'utf8');
    const imgCompSrc = readFileSync(resolve(process.cwd(), 'src/services/imageCompressor.ts'), 'utf8');

    // SQL P0/P1/P2 invariants
    expect(sql).toContain("pg_catalog.set_config('nuzum.allow_staff_auth_link', v_uid::text, true)");
    expect(sql).toContain("pg_catalog.current_setting('nuzum.allow_staff_auth_link', true) = NEW.auth_user_id::text");
    expect(sql).toContain('AND rm.tenant_id = v_tenant_id');
    expect(sql).toContain('v_kds_enabled boolean := false;');
    expect(sql).toContain('loyalty_points_redeemed bigint NOT NULL DEFAULT 0');
    expect(sql).toContain('v_points bigint := 0;');
    expect(sql).toContain("least(50, floor((v_item ->> 'qty')::numeric)))::integer");

    // ResetPasswordPage P0 takeover closure
    const resetCode = resetSrc.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(resetCode).not.toContain('getSession');
    expect(resetCode).not.toContain("event === 'SIGNED_IN'");
    expect(resetCode).toContain('isPasswordRecoveryAuthorized');
    expect(sbClientSrc).toContain("event === 'PASSWORD_RECOVERY'");

    // StandaloneKdsPage P0 outbox restoration & AuthenticatedShell guard
    expect(kdsStandaloneSrc).toContain('getOutboxRuntimeContext()');
    expect(kdsStandaloneSrc).toContain('modifiedOutboxCtx');
    expect(authShellSrc).toContain('setOutboxRuntimeContext');

    // Native <dialog> CommandPalette + POS/Invoices RBAC & lock isolation
    expect(cmdPaletteSrc).toContain('<dialog');
    expect(cmdPaletteSrc).toContain('dialog.showModal()');
    expect(cmdPaletteSrc).not.toContain('role="dialog"');
    expect(posSrc).toContain('canSell');
    expect(posSrc).not.toContain('discountAuthorizedByPin');
    expect(posSrc).toContain('authorizedDiscount');
    expect(invSrc).toContain('posLocked');
    expect(invSrc).toContain('canSell');

    // Sync outbox, TOCTOU, CSS multi-page print, pager reconnect, 3-decimal purchase cost & Safari JPEG backdrop
    expect(outboxSrc).toContain('refund_exceeds_order_total');
    expect(outboxSrc).toContain('auth_user_link_protected');
    expect(outboxSrc).toContain('latest.created_at === item.created_at');
    expect(cloudSyncSrc).toContain('preFetchOutbox');
    expect(cssSrc).toContain('@media screen');
    expect(cssSrc).toContain('html:has(.print-area-active)');
    expect(menuHelpersSrc).toContain("window.addEventListener('online', handleOnline)");
    expect(purchasesSrc).toContain('roundMoney(c, 3)');
    expect(imgCompSrc).toContain("globalCompositeOperation = 'destination-over'");
  });
});

describe('Audit Regression Suite — Round 8 Adversarial SQL, TLV & Outbox Safety', () => {
  it('truncates long Arabic ZATCA TLV seller names cleanly on UTF-8 boundaries and supports 3-decimal currencies', () => {
    const longArabicName = 'مطعم ومقهى الأصالة للقهوة المختصة '.repeat(12);
    expect(new TextEncoder().encode(longArabicName).length).toBeGreaterThan(255);

    const b64 = generateZatcaTlvBase64(
      longArabicName,
      '300000000000003',
      '2026-12-10T12:00:00.000Z',
      12.345,
      1.852,
      3
    );
    const decoded = decodeZatcaTlvBase64(b64);
    expect(decoded[1]).not.toContain('\uFFFD');
    expect(new TextEncoder().encode(decoded[1]).length).toBeLessThanOrEqual(255);
    expect(decoded[4]).toBe('12.345');
    expect(decoded[5]).toBe('1.852');
  });

  it('preserves auth_user_id sanitization on staff_member payloads and strips auth_user_id on non-super-admin staff updates in dispatchOutboxItem', () => {
    const payload = {
      id: 'st-1',
      tenant_id: 't-1',
      name: 'مالك',
      auth_user_id: '',
      pin_hash: 'abcd1234',
    };
    const sanitized = sanitizeOutboxPayloadForPostgres('staff_member', payload, { isSuperAdmin: false });
    expect(sanitized.auth_user_id).toBeNull();
    expect(sanitized.name).toBe('مالك');

    const outboxSrc = readFileSync(resolve(process.cwd(), 'src/db/syncOutbox.ts'), 'utf8');
    expect(outboxSrc).toContain('delete updatePayload.auth_user_id');
    expect(outboxSrc).toContain('auth_user_id: null');
  });

  it('guards Round 8 SQL trigger field safety, plan_matrix.plan_id lookup, Storage RBAC, and print clone hygiene', () => {
    const sql = readFileSync(resolve(process.cwd(), 'supabase/migrations/001_schema_rls_rpc.sql'), 'utf8');
    const formattersSrc = readFileSync(resolve(process.cwd(), 'src/services/formatters.ts'), 'utf8');

    // Extract each trigger function body and verify ONLY protect_staff_auth_user_column references NEW.auth_user_id
    const extractFn = (name: string) => {
      const start = sql.indexOf(`CREATE OR REPLACE FUNCTION public.${name}()`);
      expect(start).toBeGreaterThan(-1);
      const end = sql.indexOf('$$;', start);
      expect(end).toBeGreaterThan(start);
      return sql.slice(start, end);
    };

    expect(extractFn('protect_tenant_subscription_columns')).not.toContain('NEW.auth_user_id');
    expect(extractFn('protect_order_fiscal_columns')).not.toContain('NEW.auth_user_id');
    expect(extractFn('protect_credit_note_fiscal_columns')).not.toContain('NEW.auth_user_id');
    expect(extractFn('protect_staff_auth_user_column')).toContain('NEW.auth_user_id');

    // plan_matrix primary key is plan_id (never pm.id)
    expect(sql).not.toMatch(/\bpm\.id\b/);
    expect(sql).toContain('FROM public.plan_matrix pm WHERE pm.plan_id = v_tenant.plan_id');

    // Storage write policies scoped to owner/manager/super_admin
    expect(sql).toContain("WHERE (SELECT private.get_user_role_for_tenant(t)) IN ('owner', 'manager')");

    // Print clone strips duplicate IDs and uses 60s fallback timer
    expect(formattersSrc).toContain("clone.removeAttribute('id')");
    expect(formattersSrc).toContain('60_000');
  });
});

describe('Audit Regression Suite — Round 9 SQL-Client Parity, Cost Redaction & UUID Safety', () => {
  it('sanitizes non-UUID sentinel values like super-admin on nullable UUID outbox columns while preserving valid UUIDs', () => {
    const validUuid = '11111111-1111-4111-8111-111111111199';
    const cleaned = sanitizeOutboxPayloadForPostgres('credit_note', {
      id: validUuid,
      actor_staff_id: 'super-admin',
      shift_id: '  ',
      cashier_staff_id: validUuid,
    });
    expect(cleaned.actor_staff_id).toBeNull();
    expect(cleaned.shift_id).toBeNull();
    expect(cleaned.cashier_staff_id).toBe(validUuid);
  });

  it('guards Round 9 modifier cost redaction, coffee generic removals, cross-branch SQL return check, and isolated public storage parsing', () => {
    const sql = readFileSync(resolve(process.cwd(), 'supabase/migrations/001_schema_rls_rpc.sql'), 'utf8');
    const outboxSrc = readFileSync(resolve(process.cwd(), 'src/db/syncOutbox.ts'), 'utf8');
    const invoicesSrc = readFileSync(resolve(process.cwd(), 'src/features/invoices/InvoicesPage.tsx'), 'utf8');
    const publicMenuSrc = readFileSync(resolve(process.cwd(), 'src/features/menu/PublicMenuPage.tsx'), 'utf8');

    // Public menu bundle strips wholesale modifier cost and the materials behind each choice
    expect(sql).toContain("SELECT jsonb_agg(m - 'cost' - 'uses')");

    // Generic removals match across SQL & PublicMenuPage (including coffee shop gen_sugar & gen_ice)
    for (const id of ['gen_sauce', 'gen_salt', 'gen_sugar', 'gen_ice']) {
      expect(sql).toContain(`"id":"${id}"`);
      expect(publicMenuSrc).toContain(`id: '${id}'`);
    }

    // Server-side cross-branch return guard + permanent error mapping
    expect(sql).toContain("RAISE EXCEPTION 'CROSS_BRANCH_RETURN_NOT_ALLOWED'");
    expect(outboxSrc).toContain('cross_branch_return_not_allowed');

    // No non-UUID 'super-admin' sentinel passed as actor_staff_id
    expect(invoicesSrc).not.toContain("'super-admin'");

    // Public menu localStorage keys are parsed independently via safeReadLocalJson
    expect(publicMenuSrc).toContain('function safeReadLocalJson');
  });
});

describe('Audit Regression Suite — Round 10 Schema Parity, Overflow Safety & Stable List Keys', () => {
  it('guards savePurchase against Postgres numeric(12,3) overflow and clamps out-of-range vat_rate', async () => {
    await db.open();
    await seedInitialDemoDataIfEmpty();
    setOutboxRuntimeContext({ tenantId: DEMO_IDS.TENANT_ALASALAH, demoMode: true, isSuperAdmin: false });

    // 1. Overflow (> 999,999,999) must reject before writing to Dexie/outbox
    await expect(
      useFinanceStore.getState().savePurchase({
        tenantId: DEMO_IDS.TENANT_ALASALAH,
        branchId: DEMO_IDS.BRANCH_MAIN_1,
        purchaseDate: '2026-12-10',
        supplierId: null,
        supplierName: 'مورد اختبار',
        category: 'مواد خام ومكونات',
        vatMode: 'exclusive',
        vatRate: 15,
        items: [
          {
            name: 'توريد ضخم',
            unit: 'كجم',
            qty: 100_000,
            unit_cost: 20_000,
            line_total: 2_000_000_000,
            linked_material_id: null,
            linked_product_id: null,
            update_product_cost: false,
          },
        ],
        initialPaidAmount: 0,
        paymentMethod: 'transfer',
        notes: '',
        actorName: 'مالك',
        decimals: 2,
      })
    ).rejects.toThrow(/999,999,999/);

    // 2. Out-of-range vatRate (> 100) must clamp to 100; vatMode='none' must force 0
    const clampedPurchase = await useFinanceStore.getState().savePurchase({
      tenantId: DEMO_IDS.TENANT_ALASALAH,
      branchId: DEMO_IDS.BRANCH_MAIN_1,
      purchaseDate: '2026-12-10',
      supplierId: null,
      supplierName: 'مورد اختبار',
      category: 'مواد خام ومكونات',
      vatMode: 'exclusive',
      vatRate: 250,
      items: [
        {
          name: 'قهوة مختصة',
          unit: 'كجم',
          qty: 2,
          unit_cost: 50,
          line_total: 100,
          linked_material_id: null,
          linked_product_id: null,
          update_product_cost: false,
        },
      ],
      initialPaidAmount: 200,
      paymentMethod: 'cash',
      notes: 'R10 clamp check',
      actorName: 'مالك',
      decimals: 2,
    });
    expect(clampedPurchase.vat_rate).toBe(100);
    expect(clampedPurchase.total).toBe(200);
    await db.purchases.delete(clampedPurchase.id);
    useFinanceStore.setState((s) => ({
      purchases: s.purchases.filter((p) => p.id !== clampedPurchase.id),
    }));
  });

  it('maintains 100% 1:1 column parity between all 22 TypeScript entity interfaces and 001_schema_rls_rpc.sql', () => {
    const sql = readFileSync(resolve(process.cwd(), 'supabase/migrations/001_schema_rls_rpc.sql'), 'utf8');
    const typesSrc = readFileSync(resolve(process.cwd(), 'src/contracts/types.ts'), 'utf8');

    const sqlTables: Record<string, Set<string>> = {};
    const tableRe = /CREATE TABLE IF NOT EXISTS public\.(\w+)\s*\(([\s\S]*?)\r?\n\);/g;
    let m: RegExpExecArray | null;
    while ((m = tableRe.exec(sql)) !== null) {
      const cols = new Set<string>();
      for (const rawLine of m[2].split(/\r?\n/)) {
        const line = rawLine.trim();
        if (
          !line ||
          line.startsWith('--') ||
          /^(PRIMARY KEY|UNIQUE|CHECK|CONSTRAINT|FOREIGN KEY)\b/i.test(line)
        ) {
          continue;
        }
        const colMatch = /^(\w+)\s+/.exec(line);
        if (colMatch) cols.add(colMatch[1]);
      }
      sqlTables[m[1]] = cols;
    }

    const entityToTable: Record<string, string> = {
      Tenant: 'tenants',
      Branch: 'branches',
      StaffMember: 'staff_members',
      Category: 'categories',
      Product: 'products',
      RawMaterial: 'raw_materials',
      ProductRecipe: 'product_recipes',
      StockMovement: 'stock_movements',
      Shift: 'shifts',
      Order: 'orders',
      CreditNote: 'credit_notes',
      QrPendingOrder: 'qr_pending_orders',
      KdsTicket: 'kds_tickets',
      WaiterCall: 'waiter_calls',
      Coupon: 'coupons',
      Customer: 'customers',
      Supplier: 'suppliers',
      Purchase: 'purchases',
      Expense: 'expenses',
      Feedback: 'feedbacks',
      AuditLog: 'audit_logs',
      TableTab: 'table_tabs',
      AttendanceRecord: 'staff_attendance',
    };

    const diffs: string[] = [];
    for (const [ifaceName, tableName] of Object.entries(entityToTable)) {
      const ifaceMatch = new RegExp(`export interface ${ifaceName}\\s*\\{([\\s\\S]*?)\\r?\\n\\}`).exec(typesSrc);
      expect(ifaceMatch, `Missing interface ${ifaceName}`).not.toBeNull();
      const tsFields = new Set<string>();
      for (const line of ifaceMatch![1].split(/\r?\n/)) {
        const fm = /^\s{2}(\w+)\??:/.exec(line);
        if (fm) tsFields.add(fm[1]);
      }
      const sqlCols = sqlTables[tableName];
      expect(sqlCols, `Missing SQL table ${tableName}`).toBeDefined();
      for (const f of tsFields) {
        if (!sqlCols.has(f)) diffs.push(`${ifaceName}.${f} missing in SQL public.${tableName}`);
      }
      for (const c of sqlCols) {
        if (!tsFields.has(c)) diffs.push(`SQL public.${tableName}.${c} missing in TS ${ifaceName}`);
      }
    }
    expect(diffs).toEqual([]);
  });

  it('guards Round 10 SQL domain CHECK bounds and stable _rowKey keys on editable form lists', () => {
    const sql = readFileSync(resolve(process.cwd(), 'supabase/migrations/001_schema_rls_rpc.sql'), 'utf8');
    const purchasesSrc = readFileSync(
      resolve(process.cwd(), 'src/features/purchases-suppliers/PurchasesPage.tsx'),
      'utf8'
    );
    const productModalSrc = readFileSync(
      resolve(process.cwd(), 'src/features/saas-hub/ProductFormModal.tsx'),
      'utf8'
    );

    // SQL DDL domain bounds & idempotent constraint upgrades
    expect(sql).toContain('tenants_vat_rate_max_chk');
    expect(sql).toContain('purchases_vat_rate_range_chk');
    expect(sql).toContain('coupons_percent_max_chk');
    expect(sql).toContain('coupons_uses_count_chk');
    expect(sql).toContain('orders_loyalty_points_redeemed_chk');
    expect(sql).toContain('loyalty_points bigint NOT NULL DEFAULT 0 CHECK (loyalty_points >= 0)');
    expect(sql).toContain('total_spent numeric(16, 3) NOT NULL DEFAULT 0 CHECK (total_spent >= 0)');

    // Editable row lists use stable UUID _rowKey instead of shifting array index
    expect(purchasesSrc).toContain('key={it._rowKey}');
    expect(purchasesSrc).toContain('sanitizedTax.grandTotal > 999_999_999');
    expect(productModalSrc).toContain('key={row._rowKey}');
    expect(productModalSrc).not.toContain('<div key={idx}');
  });
});

describe('Audit Regression Suite — Round 11 Deep RLS, Public Menu Category Isolation, Session Revocation & Bcrypt Limits', () => {
  it('excludes inactive-category products and strips wholesale modifier costs in fetchPublicMenuBundle local fallback', async () => {
    await db.open();
    await seedInitialDemoDataIfEmpty();
    const { fetchPublicMenuBundle } = await import('../features/menu/publicMenuHelpers');

    const inactiveCatId = 'cccccccc-cccc-4ccc-8ccc-cccccccc1111';
    const hiddenProdId = 'dddddddd-dddd-4ddd-8ddd-dddddddd1111';
    const activeProdId = 'dddddddd-dddd-4ddd-8ddd-dddddddd2222';

    await db.categories.put({
      id: inactiveCatId,
      tenant_id: DEMO_IDS.TENANT_ALASALAH,
      name_ar: 'قسم مخفي اختبار',
      name_en: 'Hidden Cat',
      emoji: '🚫',
      sort_order: 99,
      active: false,
      updated_at: new Date().toISOString(),
    });
    await db.products.bulkPut([
      {
        id: hiddenProdId,
        tenant_id: DEMO_IDS.TENANT_ALASALAH,
        category_id: inactiveCatId,
        name_ar: 'صنف داخل قسم معطل',
        name_en: 'Hidden Cat Item',
        description: '',
        barcode: '',
        emoji: '🚫',
        image_url: '',
        price: 25,
        cost: 9,
        calories: null,
        tags: { spicy: false, isNew: false, veg: false },
        allergens: [],
        modifiers: [],
        removals: [],
        available: true,
        updated_at: new Date().toISOString(),
      },
      {
        id: activeProdId,
        tenant_id: DEMO_IDS.TENANT_ALASALAH,
        category_id: DEMO_IDS.CAT_BURGERS,
        name_ar: 'صنف اختبار تكلفة الإضافات',
        name_en: 'Modifier Cost Check',
        description: '',
        barcode: '',
        emoji: '🍔',
        image_url: '',
        price: 30,
        cost: 12,
        calories: null,
        tags: { spicy: false, isNew: false, veg: false },
        allergens: [],
        modifiers: [{ id: 'm-secret', name_ar: 'جبن', name_en: 'Cheese', price: 5, cost: 2.5 }],
        removals: [],
        available: true,
        updated_at: new Date().toISOString(),
      },
    ]);

    try {
      const bundle = await fetchPublicMenuBundle('alasalah');
      expect(bundle).not.toBeNull();
      expect(bundle!.products.some((p) => p.id === hiddenProdId)).toBe(false);
      const visible = bundle!.products.find((p) => p.id === activeProdId);
      expect(visible).toBeDefined();
      expect(visible!.cost).toBe(0);
      expect(visible!.modifiers[0]?.cost).toBe(0);
    } finally {
      await db.products.bulkDelete([hiddenProdId, activeProdId]);
      await db.categories.delete(inactiveCatId);
    }
  });

  it('rejects passwords exceeding bcrypt 72-byte limit on signup and phone password reset', async () => {
    const tooLongPass = 'A'.repeat(73);
    const regRes = await useAuthStore.getState().registerCloudTenant({
      phone: '0551234567',
      password: tooLongPass,
      ownerName: 'أحمد',
      ownerPin: '4829',
      nameAr: 'مقهى اختبار',
      slug: 'test-cafe-r11',
      businessType: 'مقهى',
      currencyCode: 'SAR',
      vatMode: 'exclusive',
      vatRate: 15,
      logoEmoji: '☕',
      seedStarterMenu: true,
    });
    expect(regRes.ok).toBe(false);
    expect(regRes.error).toContain('72');

    const resetRes = await useAuthStore.getState().resetPhoneAccountPassword({
      phone: '0551234567',
      ownerPin: '4829',
      newPassword: tooLongPass,
    });
    expect(resetRes.ok).toBe(false);
    expect(resetRes.error).toContain('72');
  });

  it('guards Round 11 SQL RLS immutability, public RPC isolation, session revocation & timer hygiene', () => {
    const sql = readFileSync(resolve(process.cwd(), 'supabase/migrations/001_schema_rls_rpc.sql'), 'utf8');
    const walletStudioSrc = readFileSync(
      resolve(process.cwd(), 'src/features/qr-studio/WalletPassStudioModal.tsx'),
      'utf8'
    );
    const productModalSrc = readFileSync(
      resolve(process.cwd(), 'src/features/saas-hub/ProductFormModal.tsx'),
      'utf8'
    );

    // 1. Shifts and stock_movements are super-admin-only DELETE (protects Z-Reports & inventory audit log)
    expect(sql).toContain("IF tbl IN ('orders', 'credit_notes', 'branches', 'shifts', 'stock_movements') THEN");

    // 2. Public menu & QR ordering require active categories
    expect(sql).toContain('WHERE c.id = p.category_id AND c.tenant_id = v_tenant.id AND c.active = true');
    expect(sql).toContain('WHERE c.id = public.products.category_id AND c.tenant_id = v_tenant.id AND c.active = true');

    // 3. Public loyalty checks active subscription & walletPass entitlement
    const loyaltyBody = sql.slice(
      sql.indexOf('CREATE OR REPLACE FUNCTION public.get_public_customer_loyalty('),
      sql.indexOf('CREATE OR REPLACE FUNCTION public.get_public_order_status(')
    );
    expect(loyaltyBody).toContain("subscription_status NOT IN ('suspended', 'expired')");
    expect(loyaltyBody).toContain("walletPass");

    // 4. Public TV pager board filters active branches only
    const tvBody = sql.slice(
      sql.indexOf('CREATE OR REPLACE FUNCTION public.get_public_tv_pager_board('),
      sql.indexOf('-- Grants & least-privilege revocations for RPCs')
    );
    expect(tvBody).toContain('WHERE b.id = k.branch_id AND b.tenant_id = v_tenant.id AND b.active = true');

    // 5. Password reset enforces bcrypt 72-byte ceiling and revokes active auth.sessions
    expect(sql).toContain('octet_length(v_pass) > 72');
    expect(sql).toContain('DELETE FROM auth.sessions WHERE user_id = v_staff.auth_user_id;');

    // 6. admin_delete_tenant cleans private rate-limit tables; admin_delete_branch protects cross-branch ZATCA credit notes
    expect(sql).toContain('DELETE FROM private.pin_verify_attempts WHERE tenant_id = p_tenant_id;');
    expect(sql).toContain('DELETE FROM private.password_reset_attempts WHERE phone_key = ANY(v_phone_keys);');

    // 7. Client timer cleanup & safe cloning
    expect(walletStudioSrc).toContain('pingTimerRef');
    expect(productModalSrc).not.toContain('JSON.parse(JSON.stringify(');
  });

  it('guards Landing Page refined Arabic typography (Readex Pro + IBM Plex), CLS fallbacks, and anchor scroll-margin UX', () => {
    const html = readFileSync(resolve(process.cwd(), 'index.html'), 'utf8');
    const css = readFileSync(resolve(process.cwd(), 'src/styles/index.css'), 'utf8');
    const landingSrc = readFileSync(resolve(process.cwd(), 'src/features/marketing/LandingPage.tsx'), 'utf8');
    const heroSrc = readFileSync(resolve(process.cwd(), 'src/features/marketing/HeroProductStage.tsx'), 'utf8');

    // Self-hosted variable Cairo preloaded with crossorigin (0 render-blocking Google Fonts in index.html)
    // and refined Landing font pairing loaded asynchronously via landingFonts.ts
    const landingFontsSrc = readFileSync(resolve(process.cwd(), 'src/services/landingFonts.ts'), 'utf8');
    expect(html).toContain('href="/fonts/cairo-arabic.woff2" as="font" type="font/woff2" crossorigin');
    expect(html).not.toContain('fonts.googleapis.com');
    expect(landingFontsSrc).toContain('Readex+Pro:wght@500;600;700');
    expect(landingFontsSrc).toContain('IBM+Plex+Sans+Arabic:wght@400;500;600;700');

    // Modern Web Guidance typography & font-stability rules + mandatory @supports fallback
    expect(css).toContain("--font-landing-display: 'Readex Pro'");
    expect(css).toContain('font-size-adjust: from-font;');
    expect(css).toContain('@supports not (font-size-adjust: from-font)');
    expect(css).toContain('font-synthesis-weight: none;');
    expect(css).toContain('text-wrap: balance;');
    expect(css).toContain('text-wrap: pretty;');

    // Sticky-header anchor offset & live above-the-fold switcher
    expect(landingSrc).toContain('scroll-mt-20');
    expect(heroSrc).toContain('scroll-mt-20');
    expect(heroSrc).toContain('aria-label="تبديل شاشة المعاينة"');
  });

  it('guards SaaS Legal routes, scrollspy navigation accessibility, auth autofill attributes, and ?plan= signup handoff', () => {
    const appSrc = readFileSync(resolve(process.cwd(), 'src/App.tsx'), 'utf8');
    const css = readFileSync(resolve(process.cwd(), 'src/styles/index.css'), 'utf8');
    const landingSrc = readFileSync(resolve(process.cwd(), 'src/features/marketing/LandingPage.tsx'), 'utf8');
    const legalSrc = readFileSync(resolve(process.cwd(), 'src/features/marketing/LegalPage.tsx'), 'utf8');
    const loginSrc = readFileSync(resolve(process.cwd(), 'src/features/auth/LoginPage.tsx'), 'utf8');
    const signupSrc = readFileSync(resolve(process.cwd(), 'src/features/auth/SignupPage.tsx'), 'utf8');

    // Lazy Legal routes & zero heavy imports
    expect(appSrc).toContain('path="/privacy"');
    expect(appSrc).toContain('path="/terms"');
    expect(legalSrc).not.toContain('dexie');
    expect(legalSrc).not.toContain('supabaseClient');
    expect(legalSrc).not.toContain('authStore');

    // Native CSS Scrollspy + :is() selector + aria-current + IntersectionObserver fallback
    expect(css).toContain('scroll-target-group: auto;');
    expect(css).toContain(':is(:target-current, .target-current)');
    expect(landingSrc).toContain("CSS.supports('scroll-target-group: auto')");
    expect(landingSrc).toContain('IntersectionObserver');
    expect(landingSrc).toContain('aria-current');
    expect(landingSrc).toContain('to="/terms"');
    expect(landingSrc).toContain('to="/privacy"');

    // Autofill & mobile keyboard hints on Login & Signup + ?plan= handoff
    expect(loginSrc).toContain('autoComplete="username"');
    expect(loginSrc).toContain('autoComplete="current-password"');
    expect(loginSrc).toContain('enterKeyHint="done"');
    expect(signupSrc).toContain('autoComplete="organization"');
    expect(signupSrc).toContain('autoComplete="username"');
    expect(signupSrc).toContain('autoComplete="new-password"');
    expect(signupSrc).toContain("searchParams.get('plan')");
  });
});

describe('Audit Regression Suite — Round 12 Security, Auth, Dexie v2, Finance, ZATCA & UI Hardening', () => {
  it('supports [tenant_id+branch_id] compound queries across all 10 branch-scoped Dexie v2 tables without SchemaError (C-11)', async () => {
    await db.open();
    await seedInitialDemoDataIfEmpty();
    const key = [DEMO_IDS.TENANT_ALASALAH, DEMO_IDS.BRANCH_MAIN_1];
    const counts = await Promise.all([
      db.orders.where('[tenant_id+branch_id]').equals(key).count(),
      db.credit_notes.where('[tenant_id+branch_id]').equals(key).count(),
      db.shifts.where('[tenant_id+branch_id]').equals(key).count(),
      db.held_orders.where('[tenant_id+branch_id]').equals(key).count(),
      db.qr_pending_orders.where('[tenant_id+branch_id]').equals(key).count(),
      db.kds_tickets.where('[tenant_id+branch_id]').equals(key).count(),
      db.waiter_calls.where('[tenant_id+branch_id]').equals(key).count(),
      db.purchases.where('[tenant_id+branch_id]').equals(key).count(),
      db.expenses.where('[tenant_id+branch_id]').equals(key).count(),
      db.stock_movements.where('[tenant_id+branch_id]').equals(key).count(),
    ]);
    for (const c of counts) {
      expect(typeof c).toBe('number');
      expect(c).toBeGreaterThanOrEqual(0);
    }
  });

  it('converts purchase units (كجم <-> جم) accurately when updating & deleting raw material stock (H-08)', async () => {
    await db.open();
    await seedInitialDemoDataIfEmpty();
    setOutboxRuntimeContext({ tenantId: DEMO_IDS.TENANT_ALASALAH, demoMode: true, isSuperAdmin: false });

    const matId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeee1208';
    await db.raw_materials.put({
      id: matId,
      tenant_id: DEMO_IDS.TENANT_ALASALAH,
      branch_id: DEMO_IDS.BRANCH_MAIN_1,
      name: 'بن مختص اختبار وحدة',
      category: 'بن ومشروبات',
      unit: 'جم',
      current_stock: 500,
      min_threshold: 100,
      unit_cost: 0.04,
      updated_at: new Date().toISOString(),
    });

    let createdPurchaseId: string | null = null;
    try {
      const saved = await useFinanceStore.getState().savePurchase({
        tenantId: DEMO_IDS.TENANT_ALASALAH,
        branchId: DEMO_IDS.BRANCH_MAIN_1,
        purchaseDate: '2026-12-12',
        supplierId: null,
        supplierName: 'محمصة اختبار',
        category: 'مواد خام ومكونات',
        vatMode: 'none',
        vatRate: 0,
        items: [
          {
            name: 'بن مختص',
            unit: 'كجم',
            qty: 2,
            unit_cost: 50,
            line_total: 100,
            linked_material_id: matId,
            linked_product_id: null,
            update_product_cost: false,
          },
        ],
        initialPaidAmount: 100,
        paymentMethod: 'cash',
        notes: 'R12 unit conversion test',
        actorName: 'مالك',
        decimals: 2,
      });
      createdPurchaseId = saved.id;

      const afterBuy = await db.raw_materials.get(matId);
      expect(afterBuy?.current_stock).toBe(2500); // 500g + 2kg (2000g)
      expect(afterBuy?.unit_cost).toBe(0.05); // 50 SAR/kg = 0.05 SAR/g

      await useFinanceStore.getState().deletePurchase(saved.id, DEMO_IDS.TENANT_ALASALAH);
      createdPurchaseId = null;

      const afterDel = await db.raw_materials.get(matId);
      expect(afterDel?.current_stock).toBe(500);
    } finally {
      if (createdPurchaseId) {
        await db.purchases.delete(createdPurchaseId);
      }
      await db.stock_movements.where('material_id').equals(matId).delete();
      await db.raw_materials.delete(matId);
    }
  });

  it('keeps COGS intact on non-restocked food returns (restock_bom=false) and reverses COGS when restocked (H-09)', () => {
    const order: Order = {
      id: 'ord-r12-1',
      client_event_id: 'evt-r12-1',
      tenant_id: DEMO_IDS.TENANT_ALASALAH,
      branch_id: DEMO_IDS.BRANCH_MAIN_1,
      shift_id: null,
      invoice_number: 'INV-R12-1',
      source: 'POS',
      order_type: 'takeaway',
      table_number: '',
      pager_number: '101',
      customer_name: '',
      customer_phone: '',
      notes: '',
      items: [
        {
          cart_key: 'p1',
          product_id: 'p1',
          name_ar: 'برجر',
          name_en: 'Burger',
          emoji: '🍔',
          qty: 1,
          unit_price: 100,
          unit_cost: 40,
          modifiers: [],
          removals: [],
          item_note: '',
        },
      ],
      subtotal: 100,
      discount_amount: 0,
      coupon_code: null,
      loyalty_points_redeemed: 0,
      vat_mode: 'exclusive',
      vat_amount: 15,
      total: 115,
      total_cost: 40,
      payment_method: 'cash',
      cash_paid: 115,
      card_paid: 0,
      cash_received: 115,
      cash_change: 0,
      cashier_staff_id: '11111111-1111-4111-8111-111111111290',
      cashier_name: 'كاشير',
      zatca_uuid: 'u-1',
      zatca_icv: 1,
      zatca_pih: ZATCA_GENESIS_PIH,
      zatca_hash: 'h-1',
      zatca_status: 'pending_report',
      created_at: '2026-12-12T10:00:00.000Z',
    };

    const baseReturn: CreditNote = {
      id: 'cn-r12-1',
      client_event_id: 'evt-cn-r12-1',
      tenant_id: DEMO_IDS.TENANT_ALASALAH,
      branch_id: DEMO_IDS.BRANCH_MAIN_1,
      shift_id: null,
      credit_note_number: 'CN-R12-1',
      original_order_id: order.id,
      original_invoice_number: order.invoice_number,
      reason: 'طعام غير قابل لإعادة التخزين',
      refund_method: 'cash',
      restock_bom: false,
      items: [
        {
          item_key: 'p1',
          product_id: 'p1',
          name_ar: 'برجر',
          name_en: 'Burger',
          emoji: '🍔',
          qty: 1,
          unit_price: 100,
          unit_cost: 40,
        },
      ],
      subtotal: 100,
      discount_share: 0,
      vat_amount: 15,
      total: 115,
      total_cost: 40,
      actor_staff_id: '11111111-1111-4111-8111-111111111290',
      actor_name: 'مالك',
      zatca_uuid: 'u-2',
      zatca_icv: 2,
      zatca_pih: 'h-1',
      zatca_hash: 'h-2',
      zatca_status: 'pending_report',
      created_at: '2026-12-12T11:00:00.000Z',
    };

    const kpiSpoiled = computeManagementKpis({
      orders: [order],
      creditNotes: [baseReturn],
      expenses: [],
      purchasesInPeriod: [],
      decimals: 2,
    });
    expect(kpiSpoiled.netSalesExVat).toBe(0);
    expect(kpiSpoiled.totalCogs).toBe(40);
    expect(kpiSpoiled.grossProductProfit).toBe(-40);
    expect(kpiSpoiled.avgTicketWithVat).toBeGreaterThanOrEqual(0);

    const kpiRestocked = computeManagementKpis({
      orders: [order],
      creditNotes: [{ ...baseReturn, restock_bom: true }],
      expenses: [],
      purchasesInPeriod: [],
      decimals: 2,
    });
    expect(kpiRestocked.totalCogs).toBe(0);
    expect(kpiRestocked.grossProductProfit).toBe(0);
  });

  it('ignores null/undefined keys in resolveTenantFeatures to match SQL COALESCE behavior (M-14)', () => {
    const tenant = {
      id: 't-null-ov',
      plan_id: 'pro',
      feature_overrides: {
        qrMenu: null as unknown as boolean,
        kdsPager: false,
      },
    } as unknown as Tenant;

    const features = resolveTenantFeatures(tenant, DEFAULT_PLAN_MATRIX);
    expect(features.qrMenu).toBe(Boolean(DEFAULT_PLAN_MATRIX.pro.features.qrMenu));
    expect(features.kdsPager).toBe(false);
  });

  it('emits ZATCA Phase 2 dual TaxTotal, card PaymentMeansCode=48 on credit notes, and S tax code on 100%-discounted taxable orders (H-13)', () => {
    const sampleTenant = {
      name_ar: 'مقهى الأصالة',
      vat_number: '300000000000003',
      cr_number: '1010101010',
      address: 'الرياض',
      currency_code: 'SAR' as const,
      zatca_config: {
        env: 'sandbox' as const,
        icv: 1,
        last_pih: ZATCA_GENESIS_PIH,
        street: 'طريق الملك فهد',
        building: '1234',
        district: 'العليا',
        city: 'الرياض',
        postal_code: '12211',
        proxy_url: '',
      },
      vat_mode: 'exclusive' as const,
      vat_rate: 15,
    };

    const cnXml = buildZatcaUbl21Xml({
      docNumber: 'CN-2026-01',
      originalInvoiceNumber: 'INV-2026-01',
      createdAt: '2026-12-12T10:00:00.000Z',
      total: 115,
      vatAmount: 15,
      items: [{ name_ar: 'لاتيه', qty: 1, unit_price: 100 }],
      typeCode: '381',
      uuid: '11111111-1111-4111-8111-111111111201',
      icv: 2,
      pih: ZATCA_GENESIS_PIH,
      tenant: sampleTenant,
      paymentMethod: 'card',
      creditNoteReason: 'إرجاع شبكة',
    });

    // 2 document-level <cac:TaxTotal> (accounting-currency total + tax subtotal) + 1 line-level <cac:TaxTotal>
    const taxTotalMatches = cnXml.match(/<cac:TaxTotal>/g) || [];
    expect(taxTotalMatches.length).toBe(3);
    expect(cnXml).toContain('</cac:TaxTotal>\n  <cac:TaxTotal>');
    expect(cnXml).toContain('<cbc:PaymentMeansCode>48</cbc:PaymentMeansCode>');

    const fullDiscountXml = buildZatcaUbl21Xml({
      docNumber: 'INV-2026-FREE',
      createdAt: '2026-12-12T10:30:00.000Z',
      total: 0,
      vatAmount: 0,
      discountAmount: 20,
      items: [{ name_ar: 'قهوة اليوم', qty: 1, unit_price: 20 }],
      typeCode: '388',
      uuid: '11111111-1111-4111-8111-111111111202',
      icv: 3,
      pih: ZATCA_GENESIS_PIH,
      tenant: sampleTenant,
      vatMode: 'exclusive',
      vatRate: 15,
    });
    expect(fullDiscountXml).toContain('<cbc:ID>S</cbc:ID>');
    expect(fullDiscountXml).toContain('<cbc:Percent>15.00</cbc:Percent>');
  });

  it('locks POS terminal instead of escalating a deactivated cashier to owner in refreshTenantContext (C-07)', async () => {
    await db.open();
    await seedInitialDemoDataIfEmpty();
    const deactivatedId = 'ffffffff-ffff-4fff-8fff-ffffffff1207';
    await db.staff_members.put({
      id: deactivatedId,
      tenant_id: DEMO_IDS.TENANT_ALASALAH,
      branch_id: DEMO_IDS.BRANCH_MAIN_1,
      auth_user_id: null,
      name: 'كاشير معطل',
      username: 'disabled_cashier_r12',
      role: 'cashier',
      pin_hash: '0000',
      active: false,
      permissions: ROLE_DEFAULT_PERMISSIONS.cashier,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });

    const prevState = useAuthStore.getState();
    try {
      useAuthStore.setState({ isSuperAdmin: false, posLocked: false });
      await useAuthStore.getState().refreshTenantContext(DEMO_IDS.TENANT_ALASALAH, deactivatedId);
      const after = useAuthStore.getState();
      expect(after.activeStaff).toBeNull();
      expect(after.posLocked).toBe(true);
    } finally {
      await db.staff_members.delete(deactivatedId);
      useAuthStore.setState({
        activeStaff: prevState.activeStaff,
        activeTenant: prevState.activeTenant,
        activeBranch: prevState.activeBranch,
        isSuperAdmin: prevState.isSuperAdmin,
        posLocked: prevState.posLocked,
        staffList: prevState.staffList,
        branches: prevState.branches,
      });
    }
  });

  it('detects secondary-table PK collisions and remaps cart_key/item_key on cross-tenant backup restore (H-15)', async () => {
    await db.open();
    await seedInitialDemoDataIfEmpty();
    const tenantA = (await db.tenants.get(DEMO_IDS.TENANT_ALASALAH))!;
    const tenantBId = '11111111-1111-4111-8111-111111111299';
    const tenantBBranchId = '22222222-2222-4222-8222-222222221299';
    const tenantB: Tenant = {
      ...tenantA,
      id: tenantBId,
      slug: 'tenant-b-backup-r12',
      name_ar: 'منشأة اختبار استعادة',
      active_branch_id: tenantBBranchId,
    };
    const existingRaw = (await db.raw_materials.where('tenant_id').equals(DEMO_IDS.TENANT_ALASALAH).first())!;
    const existingProd = (await db.products.where('tenant_id').equals(DEMO_IDS.TENANT_ALASALAH).first())!;
    const origRawTenant = existingRaw.tenant_id;

    const fakeBackupJson = JSON.stringify({
      type: 'nuzum_single_tenant_backup_v2',
      exportedAt: new Date().toISOString(),
      tenant: tenantA,
      categories: [],
      products: [
        {
          ...existingProd,
          id: 'aaaa1111-1111-4111-8111-111111111299',
        },
      ],
      raw_materials: [
        {
          ...existingRaw,
          // Deliberately collide with Tenant A's raw_material PK!
          name: 'مادة متصادمة في نسخة أخرى',
        },
      ],
      product_recipes: [],
      stock_movements: [],
      shifts: [],
      orders: [
        {
          id: 'bbbb1111-1111-4111-8111-111111111299',
          client_event_id: 'cccc1111-1111-4111-8111-111111111299',
          tenant_id: DEMO_IDS.TENANT_ALASALAH,
          branch_id: DEMO_IDS.BRANCH_MAIN_1,
          shift_id: null,
          invoice_number: 'INV-BK-1',
          order_type: 'takeaway',
          table_number: '',
          pager_number: '105',
          customer_id: null,
          customer_name: '',
          customer_phone: '',
          notes: '',
          items: [
            {
              cart_key: 'aaaa1111-1111-4111-8111-111111111299__m:mod1',
              product_id: 'aaaa1111-1111-4111-8111-111111111299',
              name_ar: existingProd.name_ar,
              name_en: existingProd.name_en,
              emoji: existingProd.emoji,
              qty: 1,
              unit_price: 20,
              unit_cost: 5,
              modifiers: [],
              removals: [],
              item_note: '',
            },
          ],
          subtotal: 20,
          discount_amount: 0,
          coupon_code: null,
          loyalty_points_redeemed: 0,
          vat_mode: 'none',
          vat_rate: 0,
          vat_amount: 0,
          total: 20,
          payment_method: 'cash',
          cash_paid: 20,
          card_paid: 0,
          cash_received: 20,
          cash_change: 0,
          cashier_staff_id: null,
          cashier_name: 'مالك',
          zatca_uuid: 'dddd1111-1111-4111-8111-111111111299',
          zatca_icv: 1,
          zatca_pih: ZATCA_GENESIS_PIH,
          zatca_hash: 'h-bk-1',
          zatca_tlv: 'tlv',
          created_at: new Date().toISOString(),
        },
      ],
      credit_notes: [
        {
          id: 'eeee1111-1111-4111-8111-111111111299',
          client_event_id: 'ffff1111-1111-4111-8111-111111111299',
          tenant_id: DEMO_IDS.TENANT_ALASALAH,
          branch_id: DEMO_IDS.BRANCH_MAIN_1,
          shift_id: null,
          credit_note_number: 'CN-BK-1',
          original_order_id: 'bbbb1111-1111-4111-8111-111111111299',
          original_invoice_number: 'INV-BK-1',
          reason: 'اختبار',
          refund_method: 'cash',
          restock_bom: false,
          items: [
            {
              item_key: 'aaaa1111-1111-4111-8111-111111111299__m:mod1',
              product_id: 'aaaa1111-1111-4111-8111-111111111299',
              name_ar: existingProd.name_ar,
              name_en: existingProd.name_en,
              emoji: existingProd.emoji,
              qty: 1,
              unit_price: 20,
              unit_cost: 5,
            },
          ],
          subtotal: 20,
          vat_amount: 0,
          total: 20,
          actor_staff_id: null,
          actor_name: 'مالك',
          zatca_uuid: '99991111-1111-4111-8111-111111111299',
          zatca_icv: 2,
          zatca_pih: 'h-bk-1',
          zatca_hash: 'h-bk-2',
          zatca_tlv: 'tlv',
          created_at: new Date().toISOString(),
        },
      ],
      coupons: [],
      customers: [],
      suppliers: [],
      purchases: [],
      expenses: [],
      feedbacks: [],
    });

    const parsed = parseTenantBackupJson(fakeBackupJson);
    expect(parsed.ok).toBe(true);

    try {
      await db.tenants.put(tenantB);
      await db.branches.put({
        id: tenantBBranchId,
        tenant_id: tenantBId,
        name: 'فرع ب',
        address: '',
        phone: '',
        is_main: true,
        active: true,
        created_at: new Date().toISOString(),
      });
      await restoreTenantBackupBundle(tenantB, parsed.bundle!);
      // Original Tenant A raw material must NOT be overwritten
      const stillTenantA = await db.raw_materials.get(existingRaw.id);
      expect(stillTenantA?.tenant_id).toBe(origRawTenant);
      expect(stillTenantA?.name).toBe(existingRaw.name);

      // Restored Tenant B order item cart_key & credit note item_key must be remapped to Tenant B's new product UUID
      const restoredProds = await db.products.where('tenant_id').equals(tenantBId).toArray();
      expect(restoredProds.length).toBe(1);
      const newProdId = restoredProds[0].id;
      expect(newProdId).not.toBe('aaaa1111-1111-4111-8111-111111111299');

      const restoredOrders = await db.orders.where('tenant_id').equals(tenantBId).toArray();
      expect(restoredOrders[0].items[0].product_id).toBe(newProdId);
      expect(restoredOrders[0].items[0].cart_key).toBe(`${newProdId}__m:mod1`);

      const restoredCns = await db.credit_notes.where('tenant_id').equals(tenantBId).toArray();
      expect(restoredCns[0].items[0].product_id).toBe(newProdId);
      expect(restoredCns[0].items[0].item_key).toBe(`${newProdId}__m:mod1`);
    } finally {
      await Promise.all([
        db.tenants.delete(tenantBId),
        db.branches.where('tenant_id').equals(tenantBId).delete(),
        db.products.where('tenant_id').equals(tenantBId).delete(),
        db.raw_materials.where('tenant_id').equals(tenantBId).delete(),
        db.orders.where('tenant_id').equals(tenantBId).delete(),
        db.credit_notes.where('tenant_id').equals(tenantBId).delete(),
        db.sync_outbox.where('tenant_id').equals(tenantBId).delete(),
      ]);
    }
  });

  it('guards Round 12 security, SQL RBAC/quotas/FKs, ESC/POS origin block, PWA precache, CSS layers, and KDS/UI invariants', () => {
    const sql = readFileSync(resolve(process.cwd(), 'supabase/migrations/001_schema_rls_rpc.sql'), 'utf8');
    const authSrc = readFileSync(resolve(process.cwd(), 'src/stores/authStore.ts'), 'utf8');
    const lockSrc = readFileSync(resolve(process.cwd(), 'src/features/auth/PosLockOverlay.tsx'), 'utf8');
    const layoutSrc = readFileSync(resolve(process.cwd(), 'src/components/layout/AppLayout.tsx'), 'utf8');
    const escposSrc = readFileSync(resolve(process.cwd(), 'src/services/escpos.ts'), 'utf8');
    const receiptSrc = readFileSync(resolve(process.cwd(), 'src/features/pos/ReceiptModal.tsx'), 'utf8');
    const creditNoteSrc = readFileSync(
      resolve(process.cwd(), 'src/features/shifts-returns-staff/CreditNoteModal.tsx'),
      'utf8'
    );
    const saasHubSrc = readFileSync(resolve(process.cwd(), 'src/features/saas-hub/SaasHubPage.tsx'), 'utf8');
    const viteSrc = readFileSync(resolve(process.cwd(), 'vite.config.ts'), 'utf8');
    const cssSrc = readFileSync(resolve(process.cwd(), 'src/styles/index.css'), 'utf8');
    const kdsStandaloneSrc = readFileSync(
      resolve(process.cwd(), 'src/features/kds-pager/StandaloneKdsPage.tsx'),
      'utf8'
    );
    const cmdPaletteSrc = readFileSync(
      resolve(process.cwd(), 'src/components/layout/CommandPaletteModal.tsx'),
      'utf8'
    );

    // C-01 & C-08: No PIN hash or tenant_id in JWT signup metadata + transient network error check in bootstrap
    const signUpBlock = authSrc.slice(
      authSrc.indexOf('const safeAuthMetadata ='),
      authSrc.indexOf('if (signUpErr)')
    );
    expect(signUpBlock).toContain('data: safeAuthMetadata');
    expect(signUpBlock).not.toContain('owner_pin_hash');
    expect(signUpBlock).not.toContain('tenant_id');
    expect(authSrc).toContain('error: staffErr');
    expect(authSrc).toContain('TERMINAL_STAFF_PREFIX');

    // C-03, C-04, C-05, C-10, M-05, M-07: SQL server-side RBAC, plan quotas, cross-tenant FK, REPLICA IDENTITY FULL, health RPC
    expect(sql).toContain('CREATE OR REPLACE FUNCTION private.has_user_permission(');
    expect(sql).toContain('CREATE OR REPLACE FUNCTION private.is_tenant_subscription_active(');
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.enforce_tenant_plan_quotas()');
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.enforce_same_tenant_fk()');
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.protect_staff_invariants()');
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.ping_health()');
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.check_staff_pin_in_use(');
    expect(sql).toContain('REPLICA IDENTITY FULL');
    expect(sql).toContain('shifts_one_open_per_branch_idx');
    expect(sql).not.toContain('FOR SELECT TO anon, authenticated USING (true)');

    // H-01 & H-02: PWA JS precache & Tailwind @layer components cascade safety
    expect(viteSrc).toContain('**/*.{js,css,svg,png,woff2}');
    expect(viteSrc).toContain('maximumFileSizeToCacheInBytes');
    expect(viteSrc).toContain('cleanupOutdatedCaches: true');
    expect(cssSrc).toContain('@layer components');

    // H-11: No unauthenticated Super Admin escape on locked POS screen + cross-tab staff sync
    expect(lockSrc).not.toContain('returnToSuperAdminPortal');
    expect(layoutSrc).toContain('TERMINAL_STAFF_PREFIX');

    // H-12: ESC/POS bridge origin & content-type 403 enforcement
    expect(escposSrc).toContain('res.statusCode = 403;');
    expect(escposSrc).toContain("includes('application/json')");

    // H-13: All ZATCA TLV callers pass currency decimals
    expect(escposSrc).toContain('getCurrencyInfo(tenant.currency_code).decimals');
    expect(receiptSrc).toContain('getCurrencyInfo(tenant.currency_code).decimals');
    expect(creditNoteSrc).toContain('getCurrencyInfo(tenant.currency_code).decimals');
    expect(saasHubSrc).toContain('Math.max(2, draftDec)');

    // M-06, M-13, L-06: Standalone KDS bootstrap + online flush & CommandPalette active-category + logout guard
    expect(kdsStandaloneSrc).toContain('useAuthStore.getState().bootstrap()');
    expect(kdsStandaloneSrc).toContain("window.addEventListener('online', handleOnline)");
    expect(cmdPaletteSrc).toContain('activeCategoryIds.has(p.category_id)');
    expect(cmdPaletteSrc).toContain('onRequestLogout');

    // C-02/C-10/L-01/H-01/M-10/M-14/M-15/M-18 deep hardening guards
    const htmlSrc = readFileSync(resolve(process.cwd(), 'index.html'), 'utf8');
    const outboxSrc = readFileSync(resolve(process.cwd(), 'src/db/syncOutbox.ts'), 'utf8');
    const imgCompSrc = readFileSync(resolve(process.cwd(), 'src/services/imageCompressor.ts'), 'utf8');
    const qrStudioSrc = readFileSync(resolve(process.cwd(), 'src/features/qr-studio/QrStudioPage.tsx'), 'utf8');
    const cloudZatcaSrc = readFileSync(
      resolve(process.cwd(), 'src/features/zatca-escpos/CloudZatcaPage.tsx'),
      'utf8'
    );

    expect(sql).toContain('CREATE TABLE IF NOT EXISTS private.public_rpc_rate_limits');
    expect(sql).toContain('CREATE OR REPLACE FUNCTION private.check_public_rate_limit(');
    expect(sql).toContain('CREATE OR REPLACE FUNCTION private.cleanup_ephemeral_tables()');
    expect(sql).toContain('CREATE OR REPLACE FUNCTION private.uri_encode_component(');
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.apply_raw_material_stock_delta(');
    expect(sql).toContain("pg_catalog.set_config('nuzum.allow_fiscal_insert'");
    expect(sql).toContain("pg_catalog.current_setting(''nuzum.allow_fiscal_insert'', true)");
    expect(sql).toContain("gen_salt('bf', 10)");
    expect(sql).toContain('v_pts_to_restore');
    expect(escposSrc).toContain('X-Bridge-Token');
    expect(escposSrc).toContain('export function buildArabicReceiptRasterBytes(');
    expect(htmlSrc).toContain('apple-touch-icon.png');
    expect(viteSrc).toContain('/pwa-192.png');
    expect(viteSrc).toContain('/pwa-512.png');
    expect(imgCompSrc).toContain('export async function uploadDataUrlToSupabaseStorage(');
    expect(outboxSrc).toContain('uploadDataUrlToSupabaseStorage(');
    expect(outboxSrc).toContain("!('current_stock' in sanitized)");
    expect(qrStudioSrc).toContain("hasSubscriptionFeature(activeTenant, planMatrix, 'qrMenu')");
    expect(cloudZatcaSrc).toContain('PRINTER_IP=192.168.x.x');
  });

  it('omits current_stock from outboxPayload when editing existing raw_material metadata (M-15)', async () => {
    await db.open();
    await seedInitialDemoDataIfEmpty();
    const tid = '11111111-1111-4111-8111-111111111288';
    const bid = '22222222-2222-4222-8222-222222221288';
    const matId = '33333333-3333-4333-8333-333333331288';
    setOutboxRuntimeContext({ tenantId: tid, demoMode: false, isSuperAdmin: false });
    try {
      await db.raw_materials.put({
        id: matId,
        tenant_id: tid,
        branch_id: bid,
        name: 'حليب طازج',
        category: 'ألبان',
        unit: 'لتر',
        current_stock: 42,
        min_threshold: 5,
        unit_cost: 6,
        updated_at: new Date().toISOString(),
      });
      await useCatalogStore.getState().saveRawMaterial({
        id: matId,
        tenantId: tid,
        branchId: bid,
        name: 'حليب طازج كامل الدسم',
        category: 'ألبان',
        unit: 'لتر',
        current_stock: 10, // stale modal value must NOT overwrite live stock or enter outboxPayload
        min_threshold: 8,
        unit_cost: 6.5,
      });
      const localMat = await db.raw_materials.get(matId);
      expect(localMat?.current_stock).toBe(42);
      expect(localMat?.name).toBe('حليب طازج كامل الدسم');
      const queued = await db.sync_outbox.where('tenant_id').equals(tid).toArray();
      expect(queued.length).toBe(1);
      expect('current_stock' in queued[0].payload).toBe(false);
      expect(queued[0].payload.name).toBe('حليب طازج كامل الدسم');
    } finally {
      await db.raw_materials.delete(matId);
      await db.sync_outbox.where('tenant_id').equals(tid).delete();
      setOutboxRuntimeContext({ tenantId: DEMO_IDS.TENANT_ALASALAH, demoMode: true, isSuperAdmin: false });
    }
  });

  it('queues atomic apply_raw_material_stock_delta RPC on stock adjustments and encodes GS v 0 ESC/POS raster bitmaps (H-08 & H-12)', async () => {
    // 1. Verify ESC/POS GS v 0 1-bit raster encoding for an 8x2 monochrome bitmap
    const pixels = new Uint8ClampedArray(8 * 2 * 4);
    pixels.fill(255); // start white
    // Row 0: dark pixels at x=0 and x=7 => 0b10000001 = 0x81
    for (const x of [0, 7]) {
      const i = x * 4;
      pixels[i] = 0; pixels[i + 1] = 0; pixels[i + 2] = 0; pixels[i + 3] = 255;
    }
    // Row 1: dark pixels at x=1 and x=2 => 0b01100000 = 0x60
    for (const x of [1, 2]) {
      const i = (8 + x) * 4;
      pixels[i] = 10; pixels[i + 1] = 10; pixels[i + 2] = 10; pixels[i + 3] = 255;
    }
    const raster = buildEscPosRasterBitmapBytes({ width: 8, height: 2, data: pixels });
    expect(Array.from(raster)).toEqual([0x1d, 0x76, 0x30, 0x00, 0x01, 0x00, 0x02, 0x00, 0x81, 0x60]);

    // 2. Verify adjustRawMaterialStock enqueues atomic delta RPC rather than overwriting raw_materials.current_stock
    await db.open();
    const tid = '11111111-1111-4111-8111-111111111277';
    const bid = '22222222-2222-4222-8222-222222221277';
    const matId = '33333333-3333-4333-8333-333333331277';
    setOutboxRuntimeContext({ tenantId: tid, demoMode: false, isSuperAdmin: false });
    try {
      await db.raw_materials.put({
        id: matId,
        tenant_id: tid,
        branch_id: bid,
        name: 'سكر أبيض',
        category: 'مواد جافة',
        unit: 'كجم',
        current_stock: 10,
        min_threshold: 2,
        unit_cost: 4,
        updated_at: new Date().toISOString(),
      });
      await useCatalogStore.getState().adjustRawMaterialStock({
        materialId: matId,
        newStock: 13.5,
        note: 'تعديل جرد',
        actorName: 'مالك',
      });
      const queued = await db.sync_outbox.where('tenant_id').equals(tid).toArray();
      expect(queued.length).toBe(1);
      expect(queued[0].operation).toBe('rpc');
      expect(queued[0].rpc_name).toBe('apply_raw_material_stock_delta');
      expect(queued[0].payload.delta_qty).toBe(3.5);
      expect(queued[0].payload.material_id).toBe(matId);
    } finally {
      await db.raw_materials.delete(matId);
      await db.stock_movements.where('material_id').equals(matId).delete();
      await db.sync_outbox.where('tenant_id').equals(tid).delete();
      setOutboxRuntimeContext({ tenantId: DEMO_IDS.TENANT_ALASALAH, demoMode: true, isSuperAdmin: false });
    }
  });
});

describe('Open Table Tabs (Pay-After-Eating) Full Lifecycle & Zero-Regression Suite', () => {
  const makeItem = (id: string, name: string, price: number, qty: number, cost = 5) => ({
    cart_key: id,
    product_id: id,
    name_ar: name,
    name_en: name,
    emoji: '🍔',
    qty,
    unit_price: price,
    unit_cost: cost,
    modifiers: [],
    removals: [],
    item_note: '',
  });

  it('computes exact unsent delta items across multi-round orders without duplicate kitchen tickets', () => {
    expect(normalizeTableNumber('٥')).toBe('5');
    expect(normalizeTableNumber('٥-B')).toBe('5-B');
    expect(normalizeTableNumber('  ')).toBe('1');

    const r1 = [makeItem('burger', 'برجر', 30, 2), makeItem('latte', 'لاتيه', 18, 1)];
    const sentAfterR1 = buildSentQuantitiesSnapshot(r1);
    expect(sentAfterR1).toEqual({ burger: 2, latte: 1 });
    expect(computeUnsentDeltaItems(r1, sentAfterR1)).toEqual([]);

    // Round 2 adds +1 burger and +1 cake
    const r2Merged = mergeItemsIntoTab(r1, [makeItem('burger', 'برجر', 30, 1), makeItem('cake', 'كيك', 24, 1)]);
    expect(r2Merged.find((i) => i.cart_key === 'burger')?.qty).toBe(3);
    expect(r2Merged.find((i) => i.cart_key === 'cake')?.qty).toBe(1);

    const deltaR2 = computeUnsentDeltaItems(r2Merged, sentAfterR1);
    expect(deltaR2).toHaveLength(2);
    expect(deltaR2.find((i) => i.cart_key === 'burger')?.qty).toBe(1);
    expect(deltaR2.find((i) => i.cart_key === 'cake')?.qty).toBe(1);
    expect(deltaR2.find((i) => i.cart_key === 'latte')).toBeUndefined();

    // Reducing qty reconciles sent_quantities safely
    const reduced = [makeItem('burger', 'برجر', 30, 1)];
    expect(reconcileSentQuantities(reduced, sentAfterR1)).toEqual({ burger: 1 });

    // Merging sent maps combines quantities accurately
    expect(mergeSentQuantities({ burger: 2, latte: 1 }, { burger: 1, cake: 2 })).toEqual({
      burger: 3,
      latte: 1,
      cake: 2,
    });
    expect(computeTableTabSubtotal(r2Merged, 2)).toBe(132);
  });

  it('supports Dexie v3 compound indexes on table_tabs and sanitizes nullable UUID outbox fields', async () => {
    await db.open();
    await seedInitialDemoDataIfEmpty();
    const key = [DEMO_IDS.TENANT_ALASALAH, DEMO_IDS.BRANCH_MAIN_1];
    const countByBranch = await db.table_tabs.where('[tenant_id+branch_id]').equals(key).count();
    const countOpen = await db.table_tabs
      .where('[tenant_id+branch_id+status]')
      .equals([DEMO_IDS.TENANT_ALASALAH, DEMO_IDS.BRANCH_MAIN_1, 'open'])
      .count();
    expect(countByBranch).toBeGreaterThanOrEqual(0);
    expect(countOpen).toBeGreaterThanOrEqual(0);

    const sanitized = sanitizeOutboxPayloadForPostgres('table_tab', {
      id: '11111111-1111-4111-8111-111111111901',
      tenant_id: DEMO_IDS.TENANT_ALASALAH,
      branch_id: DEMO_IDS.BRANCH_MAIN_1,
      settled_order_id: '',
      opened_by_staff_id: 'not-a-uuid',
      table_number: '5',
    });
    expect(sanitized.settled_order_id).toBeNull();
    expect(sanitized.opened_by_staff_id).toBeNull();
  });

  it('executes full Pay-After-Eating lifecycle (Round 1 -> Round 2 delta KDS -> Transfer -> Merge -> Settlement with 0 dupes & partial unsent delta) without affecting regular Pay-First sales', async () => {
    await db.open();
    await seedInitialDemoDataIfEmpty();

    const tid = '99999999-9999-4999-8999-999999990001';
    const bid = '99999999-9999-4999-8999-999999990002';
    const staffId = '99999999-9999-4999-8999-999999990003';
    const shiftId = '99999999-9999-4999-8999-999999990004';
    const nowIso = new Date().toISOString();

    const demoTenant = await db.tenants.get(DEMO_IDS.TENANT_ALASALAH);
    expect(demoTenant).toBeDefined();
    const testTenant: Tenant = {
      ...demoTenant!,
      id: tid,
      slug: 'table-tab-test-tenant',
      active_branch_id: bid,
      vat_mode: 'exclusive',
      vat_rate: 15,
      zatca_config: { ...demoTenant!.zatca_config, icv: 0, last_pih: ZATCA_GENESIS_PIH },
    };
    const testBranch = {
      id: bid,
      tenant_id: tid,
      name: 'فرع اختبار الطاولات',
      address: 'الرياض',
      phone: '0500000000',
      is_main: true,
      active: true,
      created_at: nowIso,
    };
    const testStaff = {
      id: staffId,
      tenant_id: tid,
      branch_id: bid,
      auth_user_id: null,
      name: 'مضيف اختبار',
      username: 'waiter_tab_test',
      pin_hash: '',
      role: 'owner' as const,
      permissions: ROLE_DEFAULT_PERMISSIONS.owner,
      active: true,
      created_at: nowIso,
      updated_at: nowIso,
    };

    setOutboxRuntimeContext({ tenantId: tid, demoMode: false, isSuperAdmin: false });
    await db.tenants.put(testTenant);
    await db.branches.put(testBranch);
    await db.staff_members.put(testStaff);
    await db.shifts.put({
      id: shiftId,
      tenant_id: tid,
      branch_id: bid,
      shift_number: 'SHF-9001',
      status: 'open',
      opened_by_staff_id: staffId,
      opened_by_name: testStaff.name,
      closed_by_staff_id: null,
      closed_by_name: '',
      opening_cash: 100,
      cash_movements: [],
      expected_cash: 100,
      actual_cash: null,
      variance: null,
      z_snapshot: null,
      notes: '',
      opened_at: nowIso,
      closed_at: null,
    });

    try {
      usePosStore.getState().resetSessionState();
      await useOpsStore.getState().loadOps(tid, bid);

      // 1. Round 1 on Table 5 (2 Burgers + 1 Latte) -> Opens tab + fires KDS ticket #1
      const r1 = await useOpsStore.getState().sendRoundToTableTab({
        tenantId: tid,
        branchId: bid,
        tableNumber: '5',
        items: [makeItem('p-burger', 'برجر', 30, 2), makeItem('p-latte', 'لاتيه', 15, 1)],
        staffId,
        staffName: testStaff.name,
      });
      expect(r1.ok).toBe(true);
      expect(r1.tab?.rounds_count).toBe(1);
      expect(r1.sentItemsCount).toBe(3);
      expect(r1.kdsTicket?.order_id).toBe('');
      expect(r1.kdsTicket?.invoice_number).toBe('TAB-5#1');
      expect(r1.kdsTicket?.items).toHaveLength(2);

      // 2. Round 2 on Table 5 (+1 Burger + 1 Cake) -> Updates SAME tab + fires ONLY delta items to KDS!
      const r2 = await useOpsStore.getState().sendRoundToTableTab({
        tenantId: tid,
        branchId: bid,
        tableNumber: '5',
        items: [makeItem('p-burger', 'برجر', 30, 1), makeItem('p-cake', 'كيك', 25, 1)],
        staffId,
        staffName: testStaff.name,
        replaceFullItems: false,
      });
      expect(r2.ok).toBe(true);
      expect(r2.tab?.id).toBe(r1.tab?.id);
      expect(r2.tab?.rounds_count).toBe(2);
      expect(r2.sentItemsCount).toBe(2); // ONLY 1 Burger + 1 Cake!
      expect(r2.kdsTicket?.invoice_number).toBe('TAB-5#2');
      expect(r2.kdsTicket?.items.find((i) => i.cart_key === 'p-burger')?.qty).toBe(1);
      expect(r2.kdsTicket?.items.find((i) => i.cart_key === 'p-cake')?.qty).toBe(1);
      expect(r2.kdsTicket?.items.find((i) => i.cart_key === 'p-latte')).toBeUndefined();

      // 3. Open Table 9 (1 Coffee) to test Transfer collision + Merge
      const t9 = await useOpsStore.getState().sendRoundToTableTab({
        tenantId: tid,
        branchId: bid,
        tableNumber: '9',
        items: [makeItem('p-coffee', 'قهوة', 20, 1)],
        staffId,
        staffName: testStaff.name,
      });
      expect(t9.ok).toBe(true);

      // Transfer Table 5 -> Occupied Table 9 MUST fail cleanly
      const badTransfer = await useOpsStore.getState().transferTableTab({
        tabId: r2.tab!.id,
        targetTableNumber: '9',
        tenantId: tid,
        branchId: bid,
      });
      expect(badTransfer.ok).toBe(false);

      // Transfer Table 5 -> Empty Table 8 succeeds
      const goodTransfer = await useOpsStore.getState().transferTableTab({
        tabId: r2.tab!.id,
        targetTableNumber: '8',
        tenantId: tid,
        branchId: bid,
      });
      expect(goodTransfer.ok).toBe(true);
      expect(goodTransfer.tab?.table_number).toBe('8');

      // 4. Merge Table 9 into Table 8
      const merged = await useOpsStore.getState().mergeTableTabs({
        sourceTabId: t9.tab!.id,
        targetTabId: goodTransfer.tab!.id,
        tenantId: tid,
      });
      expect(merged.ok).toBe(true);
      expect(merged.tab?.items).toHaveLength(4);
      const voidedT9 = await db.table_tabs.get(t9.tab!.id);
      expect(voidedT9?.status).toBe('void');

      // 5. Settlement Case A: All items already sent to kitchen -> ZERO duplicate KDS ticket!
      const kdsCountBeforeSettleA = (await db.kds_tickets.where('tenant_id').equals(tid).toArray()).length;
      usePosStore.getState().loadTableTab(merged.tab!);
      usePosStore.getState().setPaymentMethod('card');
      const settleA = await usePosStore.getState().completeSale({
        tenant: testTenant,
        branch: testBranch,
        staff: testStaff,
      });
      expect(settleA.ok).toBe(true);
      expect(settleA.order).toBeDefined();
      // Subtotal: 3*30 + 1*15 + 1*25 + 1*20 = 150; VAT 15% = 22.5 -> Total = 172.5
      expect(settleA.order?.subtotal).toBe(150);
      expect(settleA.order?.total).toBe(172.5);

      const closedTabA = await db.table_tabs.get(merged.tab!.id);
      expect(closedTabA?.status).toBe('closed');
      expect(closedTabA?.settled_order_id).toBe(settleA.order?.id);

      const kdsCountAfterSettleA = (await db.kds_tickets.where('tenant_id').equals(tid).toArray()).length;
      expect(kdsCountAfterSettleA).toBe(kdsCountBeforeSettleA); // ZERO duplicate KDS ticket!

      const outboxA = await db.sync_outbox.where('tenant_id').equals(tid).toArray();
      const saleRpcA = outboxA.find(
        (x) => x.rpc_name === 'process_pos_sale' && x.payload.id === settleA.order?.id
      );
      expect(saleRpcA?.payload.table_tab_id).toBe(merged.tab!.id);
      expect(saleRpcA?.payload.skip_kds).toBe(true);
      expect(saleRpcA?.payload.kds_items).toEqual([]);

      // 6. Settlement Case B: 1 new unsent dessert added at checkout -> KDS fires ONLY that 1 item!
      const t10 = await useOpsStore.getState().sendRoundToTableTab({
        tenantId: tid,
        branchId: bid,
        tableNumber: '10',
        items: [makeItem('p-burger', 'برجر', 30, 1)],
        staffId,
        staffName: testStaff.name,
      });
      expect(t10.ok).toBe(true);

      usePosStore.getState().loadTableTab(t10.tab!);
      usePosStore.setState((prev) => ({
        cart: [...prev.cart, makeItem('p-cake', 'كيك', 25, 1)],
      }));
      usePosStore.getState().setPaymentMethod('cash');
      const settleB = await usePosStore.getState().completeSale({
        tenant: testTenant,
        branch: testBranch,
        staff: testStaff,
      });
      expect(settleB.ok).toBe(true);
      const kdsForB = await db.kds_tickets.where('order_id').equals(settleB.order!.id).first();
      expect(kdsForB).toBeDefined();
      expect(kdsForB?.items).toHaveLength(1);
      expect(kdsForB?.items[0].cart_key).toBe('p-cake');
      expect(kdsForB?.items[0].qty).toBe(1);
      expect(settleB.order?.subtotal).toBe(55); // Full check (Burger 30 + Cake 25) billed on 1 ZATCA invoice!

      // 7. Regular Pay-First Takeaway Regression Guard: full KDS ticket & clean backward-compatible RPC payload
      usePosStore.setState({
        cart: [makeItem('p-latte', 'لاتيه', 15, 2)],
        orderType: 'takeaway',
        paymentMethod: 'card',
        activeTableTabId: null,
        activeTableTabSentQty: {},
      });
      const regularSale = await usePosStore.getState().completeSale({
        tenant: testTenant,
        branch: testBranch,
        staff: testStaff,
      });
      expect(regularSale.ok).toBe(true);
      const kdsRegular = await db.kds_tickets.where('order_id').equals(regularSale.order!.id).first();
      expect(kdsRegular?.items).toHaveLength(1);
      expect(kdsRegular?.items[0].qty).toBe(2);
      const outboxAll = await db.sync_outbox.where('tenant_id').equals(tid).toArray();
      const regularRpc = outboxAll.find(
        (x) => x.rpc_name === 'process_pos_sale' && x.payload.id === regularSale.order?.id
      );
      expect(regularRpc?.payload.table_tab_id).toBeUndefined();
      expect(regularRpc?.payload.skip_kds).toBeUndefined();
    } finally {
      await db.orders.where('tenant_id').equals(tid).delete();
      await db.kds_tickets.where('tenant_id').equals(tid).delete();
      await db.table_tabs.where('tenant_id').equals(tid).delete();
      await db.shifts.where('tenant_id').equals(tid).delete();
      await db.staff_members.where('tenant_id').equals(tid).delete();
      await db.branches.where('tenant_id').equals(tid).delete();
      await db.tenants.delete(tid);
      await db.sync_outbox.where('tenant_id').equals(tid).delete();
      usePosStore.getState().resetSessionState();
      useOpsStore.getState().clearOps();
      setOutboxRuntimeContext({ tenantId: DEMO_IDS.TENANT_ALASALAH, demoMode: true, isSuperAdmin: false });
    }
  });

  it('merges pending QR dine-in orders into Open Table Tabs with catalog COGS and supports voiding open tabs', async () => {
    await db.open();
    await seedInitialDemoDataIfEmpty();

    const tid = DEMO_IDS.TENANT_ALASALAH;
    const bid = DEMO_IDS.BRANCH_MAIN_1;
    const qrId = '88888888-8888-4888-8888-888888880012';
    const nowIso = new Date().toISOString();
    setOutboxRuntimeContext({ tenantId: tid, demoMode: true, isSuperAdmin: false });
    await useCatalogStore.getState().loadCatalog(tid, bid);
    await useOpsStore.getState().loadOps(tid, bid);

    await db.qr_pending_orders.put({
      id: qrId,
      client_event_id: '88888888-8888-4888-8888-888888880099',
      tenant_id: tid,
      branch_id: bid,
      table_number: '12',
      customer_name: 'سالم',
      customer_phone: '0550001122',
      notes: 'بدون بصل',
      items: [makeItem(DEMO_IDS.PROD_1, 'برجر الأصالة كلاسيك', 32, 2, 0)], // QR sends unit_cost=0
      subtotal: 64,
      discount_amount: 0,
      coupon_code: null,
      vat_amount: 9.6,
      total: 73.6,
      status: 'pending',
      pager_number: '',
      created_at: nowIso,
    });

    let createdTabId: string | null = null;
    let createdKdsId: string | null = null;
    try {
      const qr = await db.qr_pending_orders.get(qrId);
      expect(qr).toBeDefined();
      const mergeRes = await useOpsStore.getState().mergeQrOrderIntoTableTab({
        qrOrder: qr!,
        tenantId: tid,
        branchId: bid,
        staffId: DEMO_IDS.STAFF_OWNER_1,
        staffName: 'المالك',
      });
      expect(mergeRes.ok).toBe(true);
      expect(mergeRes.tab?.table_number).toBe('12');
      expect(mergeRes.tab?.items[0].unit_cost).toBeGreaterThan(0); // Enriched from catalog!
      expect(mergeRes.sentItemsCount).toBe(2);
      createdTabId = mergeRes.tab!.id;
      createdKdsId = mergeRes.kdsTicket?.id ?? null;

      const acceptedQr = await db.qr_pending_orders.get(qrId);
      expect(acceptedQr?.status).toBe('accepted');

      // Void tab cleanly
      const voidRes = await useOpsStore.getState().voidTableTab({ tabId: createdTabId, tenantId: tid });
      expect(voidRes.ok).toBe(true);
      const voidedRow = await db.table_tabs.get(createdTabId);
      expect(voidedRow?.status).toBe('void');
      expect(useOpsStore.getState().tableTabs.some((t) => t.id === createdTabId)).toBe(false);
    } finally {
      await db.qr_pending_orders.delete(qrId);
      if (createdTabId) await db.table_tabs.delete(createdTabId);
      if (createdKdsId) await db.kds_tickets.delete(createdKdsId);
    }
  });

  it('guards SQL schema, unique open-table index, RLS, Realtime, and backward-compatible process_pos_sale hooks for table_tabs', () => {
    const sql = readFileSync(resolve(process.cwd(), 'supabase/migrations/001_schema_rls_rpc.sql'), 'utf8');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS public.table_tabs');
    expect(sql).toContain('table_tabs_one_open_per_table_idx');
    expect(sql).toContain('ALTER TABLE public.table_tabs ENABLE ROW LEVEL SECURITY;');
    expect(sql).toContain("'table_tabs'");
    expect(sql).toContain("v_skip_kds boolean := coalesce((p_payload ->> 'skip_kds')::boolean, false);");
    expect(sql).toContain("v_kds_items_json jsonb := CASE WHEN jsonb_typeof(p_payload -> 'kds_items') = 'array'");
    expect(sql).toContain('v_table_tab_id uuid := CASE');
    expect(sql).toContain('UPDATE public.table_tabs');
  });

  it('splits open table checks proportionally into sub-tabs and settles each without duplicate KDS cooking', async () => {
    // Pure helper conservation & naming checks
    const origItems = [makeItem('burger', 'برجر', 30, 3), makeItem('latte', 'لاتيه', 15, 2)];
    const origSent = { burger: 3, latte: 2 };
    const splitRes = splitTableTabItems(origItems, origSent, { burger: 1, latte: 1 });
    expect(splitRes.splitItems.map((i) => [i.cart_key, i.qty])).toEqual([
      ['burger', 1],
      ['latte', 1],
    ]);
    expect(splitRes.remainingItems.map((i) => [i.cart_key, i.qty])).toEqual([
      ['burger', 2],
      ['latte', 1],
    ]);
    expect(splitRes.splitSentQuantities).toEqual({ burger: 1, latte: 1 });
    expect(splitRes.remainingSentQuantities).toEqual({ burger: 2, latte: 1 });
    expect(buildNextSubTableNumber('5', ['5', '5-B'])).toBe('5-C');
    expect(parseTableTabRoundFromInvoice('TAB-5#2')).toEqual({ tableNumber: '5', round: 2 });
    expect(parseTableTabRoundFromInvoice('INV-1001')).toBeNull();

    // End-to-end Dexie split & dual settlement
    await db.open();
    await seedInitialDemoDataIfEmpty();
    const tid = '99999999-9999-4999-8999-999999990021';
    const bid = '99999999-9999-4999-8999-999999990022';
    const staffId = '99999999-9999-4999-8999-999999990023';
    const shiftId = '99999999-9999-4999-8999-999999990024';
    const nowIso = new Date().toISOString();

    const demoTenant = await db.tenants.get(DEMO_IDS.TENANT_ALASALAH);
    const testTenant: Tenant = {
      ...demoTenant!,
      id: tid,
      slug: 'split-tab-test-tenant',
      active_branch_id: bid,
      vat_mode: 'exclusive',
      vat_rate: 15,
      zatca_config: { ...demoTenant!.zatca_config, icv: 0, last_pih: ZATCA_GENESIS_PIH },
    };
    const testBranch = {
      id: bid,
      tenant_id: tid,
      name: 'فرع اختبار التقسيم',
      address: 'جدة',
      phone: '0500000001',
      is_main: true,
      active: true,
      created_at: nowIso,
    };
    const testStaff = {
      id: staffId,
      tenant_id: tid,
      branch_id: bid,
      auth_user_id: null,
      name: 'كاشير تقسيم',
      username: 'split_cashier',
      pin_hash: '',
      role: 'owner' as const,
      permissions: ROLE_DEFAULT_PERMISSIONS.owner,
      active: true,
      created_at: nowIso,
      updated_at: nowIso,
    };

    setOutboxRuntimeContext({ tenantId: tid, demoMode: false, isSuperAdmin: false });
    await db.tenants.put(testTenant);
    await db.branches.put(testBranch);
    await db.staff_members.put(testStaff);
    await db.shifts.put({
      id: shiftId,
      tenant_id: tid,
      branch_id: bid,
      shift_number: 'SHF-9021',
      status: 'open',
      opened_by_staff_id: staffId,
      opened_by_name: testStaff.name,
      closed_by_staff_id: null,
      closed_by_name: '',
      opening_cash: 100,
      cash_movements: [],
      expected_cash: 100,
      actual_cash: null,
      variance: null,
      z_snapshot: null,
      notes: '',
      opened_at: nowIso,
      closed_at: null,
    });

    try {
      usePosStore.getState().resetSessionState();
      await useOpsStore.getState().loadOps(tid, bid);

      const opened = await useOpsStore.getState().sendRoundToTableTab({
        tenantId: tid,
        branchId: bid,
        tableNumber: '5',
        guestsCount: 4,
        items: origItems,
        staffId,
        staffName: testStaff.name,
      });
      expect(opened.ok).toBe(true);
      const kdsBeforeSplit = (await db.kds_tickets.where('tenant_id').equals(tid).toArray()).length;
      expect(kdsBeforeSplit).toBe(1);

      const split = await useOpsStore.getState().splitTableTab({
        sourceTabId: opened.tab!.id,
        tenantId: tid,
        branchId: bid,
        splitQtyMap: { burger: 1, latte: 1 },
        staffId,
        staffName: testStaff.name,
      });
      expect(split.ok).toBe(true);
      expect(split.splitTab?.table_number).toBe('5-B');
      expect(split.remainingTab?.table_number).toBe('5');

      // Settle split sub-tab 5-B (1 Burger 30 + 1 Latte 15 = 45 subtotal) -> ZERO new KDS ticket!
      usePosStore.getState().loadTableTab(split.splitTab!);
      usePosStore.getState().setPaymentMethod('card');
      const paySplit = await usePosStore.getState().completeSale({
        tenant: testTenant,
        branch: testBranch,
        staff: testStaff,
      });
      expect(paySplit.ok).toBe(true);
      expect(paySplit.order?.subtotal).toBe(45);
      expect((await db.table_tabs.get(split.splitTab!.id))?.status).toBe('closed');
      expect((await db.table_tabs.get(split.remainingTab!.id))?.status).toBe('open');
      expect((await db.kds_tickets.where('tenant_id').equals(tid).toArray()).length).toBe(1);

      // Settle remaining Table 5 (2 Burgers 60 + 1 Latte 15 = 75 subtotal) -> STILL ZERO new KDS ticket!
      const freshRemaining = await db.table_tabs.get(split.remainingTab!.id);
      usePosStore.getState().loadTableTab(freshRemaining!);
      usePosStore.getState().setPaymentMethod('cash');
      const payRem = await usePosStore.getState().completeSale({
        tenant: testTenant,
        branch: testBranch,
        staff: testStaff,
      });
      expect(payRem.ok).toBe(true);
      expect(payRem.order?.subtotal).toBe(75);
      expect((await db.table_tabs.get(split.remainingTab!.id))?.status).toBe('closed');
      expect((await db.kds_tickets.where('tenant_id').equals(tid).toArray()).length).toBe(1);
    } finally {
      await db.orders.where('tenant_id').equals(tid).delete();
      await db.kds_tickets.where('tenant_id').equals(tid).delete();
      await db.table_tabs.where('tenant_id').equals(tid).delete();
      await db.shifts.where('tenant_id').equals(tid).delete();
      await db.staff_members.where('tenant_id').equals(tid).delete();
      await db.branches.where('tenant_id').equals(tid).delete();
      await db.tenants.delete(tid);
      await db.sync_outbox.where('tenant_id').equals(tid).delete();
      usePosStore.getState().resetSessionState();
      useOpsStore.getState().clearOps();
      setOutboxRuntimeContext({ tenantId: DEMO_IDS.TENANT_ALASALAH, demoMode: true, isSuperAdmin: false });
    }
  });

  it('blocks stale multi-device cart billing and overwrite via optimistic concurrency updated_at check', async () => {
    await db.open();
    await seedInitialDemoDataIfEmpty();
    const tid = '99999999-9999-4999-8999-999999990031';
    const bid = '99999999-9999-4999-8999-999999990032';
    const staffId = '99999999-9999-4999-8999-999999990033';
    const shiftId = '99999999-9999-4999-8999-999999990034';
    const nowIso = new Date().toISOString();

    const demoTenant = await db.tenants.get(DEMO_IDS.TENANT_ALASALAH);
    const testTenant: Tenant = {
      ...demoTenant!,
      id: tid,
      slug: 'concurrency-tab-test-tenant',
      active_branch_id: bid,
      vat_mode: 'exclusive',
      vat_rate: 15,
      zatca_config: { ...demoTenant!.zatca_config, icv: 0, last_pih: ZATCA_GENESIS_PIH },
    };
    const testBranch = {
      id: bid,
      tenant_id: tid,
      name: 'فرع اختبار التزامن',
      address: 'الدمام',
      phone: '0500000002',
      is_main: true,
      active: true,
      created_at: nowIso,
    };
    const testStaff = {
      id: staffId,
      tenant_id: tid,
      branch_id: bid,
      auth_user_id: null,
      name: 'مدير',
      username: 'conc_owner',
      pin_hash: '',
      role: 'owner' as const,
      permissions: ROLE_DEFAULT_PERMISSIONS.owner,
      active: true,
      created_at: nowIso,
      updated_at: nowIso,
    };

    setOutboxRuntimeContext({ tenantId: tid, demoMode: false, isSuperAdmin: false });
    await db.tenants.put(testTenant);
    await db.branches.put(testBranch);
    await db.staff_members.put(testStaff);
    await db.shifts.put({
      id: shiftId,
      tenant_id: tid,
      branch_id: bid,
      shift_number: 'SHF-9031',
      status: 'open',
      opened_by_staff_id: staffId,
      opened_by_name: testStaff.name,
      closed_by_staff_id: null,
      closed_by_name: '',
      opening_cash: 100,
      cash_movements: [],
      expected_cash: 100,
      actual_cash: null,
      variance: null,
      z_snapshot: null,
      notes: '',
      opened_at: nowIso,
      closed_at: null,
    });

    try {
      usePosStore.getState().resetSessionState();
      await useOpsStore.getState().loadOps(tid, bid);

      const r1 = await useOpsStore.getState().sendRoundToTableTab({
        tenantId: tid,
        branchId: bid,
        tableNumber: '7',
        items: [makeItem('burger', 'برجر', 30, 1)],
        staffId,
        staffName: testStaff.name,
      });
      expect(r1.ok).toBe(true);

      // Cashier loads Round 1 into cart
      usePosStore.getState().loadTableTab(r1.tab!);
      const staleTimestamp = r1.tab!.updated_at;

      // Waiter on another device adds Cake with a newer updated_at
      const newerIso = new Date(Date.parse(staleTimestamp) + 5000).toISOString();
      const updatedByWaiter = {
        ...r1.tab!,
        items: [makeItem('burger', 'برجر', 30, 1), makeItem('cake', 'كيك', 25, 1)],
        sent_quantities: { burger: 1, cake: 1 },
        rounds_count: 2,
        updated_at: newerIso,
      };
      await db.table_tabs.put(updatedByWaiter);

      // Stale overwrite via sendRoundToTableTab MUST be blocked
      const staleSave = await useOpsStore.getState().sendRoundToTableTab({
        tenantId: tid,
        branchId: bid,
        tableNumber: '7',
        items: [makeItem('burger', 'برجر', 30, 1)],
        staffId,
        staffName: testStaff.name,
        existingTabId: r1.tab!.id,
        expectedUpdatedAt: staleTimestamp,
        replaceFullItems: true,
      });
      expect(staleSave.ok).toBe(false);
      expect(staleSave.error).toContain('جهاز آخر');

      // Stale checkout via completeSale MUST also be blocked (prevents under-billing Cake!)
      usePosStore.getState().setPaymentMethod('card');
      const staleSale = await usePosStore.getState().completeSale({
        tenant: testTenant,
        branch: testBranch,
        staff: testStaff,
      });
      expect(staleSale.ok).toBe(false);
      expect(staleSale.error).toContain('جهاز آخر');

      // Reloading latest tab unblocks checkout and bills full 55 subtotal (Burger 30 + Cake 25)
      usePosStore.getState().loadTableTab(updatedByWaiter);
      usePosStore.getState().setPaymentMethod('card');
      const freshSale = await usePosStore.getState().completeSale({
        tenant: testTenant,
        branch: testBranch,
        staff: testStaff,
      });
      expect(freshSale.ok).toBe(true);
      expect(freshSale.order?.subtotal).toBe(55);
    } finally {
      await db.orders.where('tenant_id').equals(tid).delete();
      await db.kds_tickets.where('tenant_id').equals(tid).delete();
      await db.table_tabs.where('tenant_id').equals(tid).delete();
      await db.shifts.where('tenant_id').equals(tid).delete();
      await db.staff_members.where('tenant_id').equals(tid).delete();
      await db.branches.where('tenant_id').equals(tid).delete();
      await db.tenants.delete(tid);
      await db.sync_outbox.where('tenant_id').equals(tid).delete();
      usePosStore.getState().resetSessionState();
      useOpsStore.getState().clearOps();
      setOutboxRuntimeContext({ tenantId: DEMO_IDS.TENANT_ALASALAH, demoMode: true, isSuperAdmin: false });
    }
  });

  it('builds ESC/POS Pre-Check bytes clearly marked NOT A TAX INVOICE without kicking the cash drawer', async () => {
    await db.open();
    await seedInitialDemoDataIfEmpty();
    const demoTenant = await db.tenants.get(DEMO_IDS.TENANT_ALASALAH);
    expect(demoTenant).toBeDefined();

    const nowIso = new Date().toISOString();
    const bytes = buildEscPosPreCheckBytes(
      {
        id: '77777777-7777-4777-8777-777777770001',
        tenant_id: demoTenant!.id,
        branch_id: DEMO_IDS.BRANCH_MAIN_1,
        table_number: '5',
        status: 'open',
        guests_count: 3,
        customer_name: '',
        customer_phone: '',
        notes: '',
        items: [makeItem('burger', 'Classic Burger', 30, 3)],
        sent_quantities: { burger: 3 },
        rounds_count: 1,
        coupon_code: null,
        discount_mode: 'fixed',
        discount_input: 0,
        opened_by_staff_id: null,
        opened_by_name: 'Waiter',
        opened_at: nowIso,
        updated_at: nowIso,
        closed_at: null,
        settled_order_id: null,
      },
      demoTenant!,
      { rawSubtotal: 90, totalDiscount: 0, vatAmount: 13.5, grandTotal: 103.5 },
      {
        driver: 'webusb',
        paperWidth: 80,
        baudRate: 9600,
        proxyUrl: '',
        autoCut: true,
        drawerKick: true,
        autoPrint: false,
      }
    );

    const text = new TextDecoder().decode(bytes);
    expect(text).toContain('PROVISIONAL CHECK');
    expect(text).toContain('NOT A TAX INVOICE');
    expect(text).toContain('#5');
    expect(text).toContain('Est. / Guest (x3):');
    expect(text).toContain('103.50');
    // Must NEVER contain ESC p (0x1b 0x70) cash drawer kick on an unpaid provisional check!
    let hasDrawerKick = false;
    for (let i = 0; i < bytes.length - 1; i++) {
      if (bytes[i] === 0x1b && bytes[i + 1] === 0x70) {
        hasDrawerKick = true;
        break;
      }
    }
    expect(hasDrawerKick).toBe(false);
  });

  it('preserves guests_count on append, clears removed coupon/customer on replace, resets sub-table number after clearCart, and falls back cleanly on buildArabicPreCheckRasterBytes', async () => {
    await db.open();
    await seedInitialDemoDataIfEmpty();
    const tid = DEMO_IDS.TENANT_ALASALAH;
    const bid = DEMO_IDS.BRANCH_MAIN_1;
    setOutboxRuntimeContext({ tenantId: tid, demoMode: true, isSuperAdmin: false });
    await useOpsStore.getState().loadOps(tid, bid);

    let createdTabId: string | null = null;
    const createdKdsIds: string[] = [];
    try {
      // 1. Open Table 19 with 4 guests, coupon WELCOME10, and customer name 'خالد'
      const r1 = await useOpsStore.getState().sendRoundToTableTab({
        tenantId: tid,
        branchId: bid,
        tableNumber: '19',
        guestsCount: 4,
        customerName: 'خالد',
        customerPhone: '0551112233',
        couponCode: 'WELCOME10',
        items: [makeItem('burger', 'برجر', 30, 2)],
        staffId: DEMO_IDS.STAFF_OWNER_1,
        staffName: 'المالك',
      });
      expect(r1.ok).toBe(true);
      createdTabId = r1.tab!.id;
      if (r1.kdsTicket) createdKdsIds.push(r1.kdsTicket.id);
      expect(r1.tab?.guests_count).toBe(4);
      expect(r1.tab?.coupon_code).toBe('WELCOME10');

      // 2. Append Round 2 with default guestsCount=1 & empty customer -> MUST preserve 4 guests, name, and coupon!
      const r2 = await useOpsStore.getState().sendRoundToTableTab({
        tenantId: tid,
        branchId: bid,
        tableNumber: '19',
        guestsCount: 1,
        replaceFullItems: false,
        items: [makeItem('latte', 'لاتيه', 15, 1)],
        staffId: DEMO_IDS.STAFF_OWNER_1,
        staffName: 'المالك',
      });
      expect(r2.ok).toBe(true);
      if (r2.kdsTicket) createdKdsIds.push(r2.kdsTicket.id);
      expect(r2.tab?.guests_count).toBe(4);
      expect(r2.tab?.customer_name).toBe('خالد');
      expect(r2.tab?.coupon_code).toBe('WELCOME10');

      // 3. Edit loaded tab (replaceFullItems: true) clearing coupon & customer name -> MUST clear them (no resurrection!)
      const r3 = await useOpsStore.getState().sendRoundToTableTab({
        tenantId: tid,
        branchId: bid,
        tableNumber: '19',
        existingTabId: r2.tab!.id,
        expectedUpdatedAt: r2.tab!.updated_at,
        replaceFullItems: true,
        guestsCount: 2,
        customerName: '',
        customerPhone: '',
        couponCode: null,
        items: r2.tab!.items,
        staffId: DEMO_IDS.STAFF_OWNER_1,
        staffName: 'المالك',
      });
      expect(r3.ok).toBe(true);
      expect(r3.tab?.guests_count).toBe(2);
      expect(r3.tab?.customer_name).toBe('');
      expect(r3.tab?.customer_phone).toBe('');
      expect(r3.tab?.coupon_code).toBeNull();

      // 4. Clearing cart when on a split sub-table ('19-B') resets tableNumber back to '1'
      usePosStore.setState({ tableNumber: '19-B', cart: [makeItem('latte', 'لاتيه', 15, 1)] });
      usePosStore.getState().clearCart(true);
      expect(usePosStore.getState().tableNumber).toBe('1');

      // 5. buildArabicPreCheckRasterBytes falls back cleanly in non-DOM test env
      const demoTenant = await db.tenants.get(tid);
      const fallbackBytes = buildArabicPreCheckRasterBytes(
        r3.tab!,
        demoTenant!,
        { rawSubtotal: 75, totalDiscount: 0, vatAmount: 11.25, grandTotal: 86.25 }
      );
      expect(new TextDecoder().decode(fallbackBytes)).toContain('NOT A TAX INVOICE');

      // 6. Remotely closed/voided tab MUST reject sendRoundToTableTab when existingTabId is passed (no duplicate re-open!)
      await useOpsStore.getState().voidTableTab({ tabId: r3.tab!.id, tenantId: tid });
      const kdsBeforeClosedAttempt = (await db.kds_tickets.where('tenant_id').equals(tid).toArray()).length;
      const closedTabEditRes = await useOpsStore.getState().sendRoundToTableTab({
        tenantId: tid,
        branchId: bid,
        tableNumber: '19',
        existingTabId: r3.tab!.id,
        replaceFullItems: true,
        items: r3.tab!.items,
        staffId: DEMO_IDS.STAFF_OWNER_1,
        staffName: 'المالك',
      });
      expect(closedTabEditRes.ok).toBe(false);
      expect(closedTabEditRes.error).toContain('إغلاق');
      expect((await db.kds_tickets.where('tenant_id').equals(tid).toArray()).length).toBe(
        kdsBeforeClosedAttempt
      );
    } finally {
      if (createdTabId) await db.table_tabs.delete(createdTabId);
      if (createdKdsIds.length) await db.kds_tickets.bulkDelete(createdKdsIds);
      usePosStore.getState().resetSessionState();
    }
  });
});

describe('Live Production QA Audit Regression Suite — PosLock Input, Mobile 390px Containment & WCAG AA Contrast', () => {
  it('allows direct numeric typing/pasting on PosLockOverlay PIN input and avoids silent empty submits', () => {
    const lockSrc = readFileSync(resolve(process.cwd(), 'src/features/auth/PosLockOverlay.tsx'), 'utf8');

    // Must never lock down the PIN textbox with readOnly (breaks paste, mobile keyboards, and a11y input)
    expect(lockSrc).not.toMatch(/\breadOnly\b/);
    expect(lockSrc).toContain('inputMode="numeric"');
    expect(lockSrc).toContain('normalizeAsciiDigits(e.target.value)');
    // Guard against double-appending digits when input itself is focused
    expect(lockSrc).toContain('if (e.target === pinInputRef.current)');
    // Must give clear user-visible error feedback when submitted empty
    expect(lockSrc).toContain('يرجى إدخال رمز PIN أولاً');
  });

  it('prevents 390px mobile horizontal overflow in AppLayout, LandingPage, LandingShowcase, and PosPage', () => {
    const appLayoutSrc = readFileSync(resolve(process.cwd(), 'src/components/layout/AppLayout.tsx'), 'utf8');
    const landingSrc = readFileSync(resolve(process.cwd(), 'src/features/marketing/LandingPage.tsx'), 'utf8');
    const showcaseSrc = readFileSync(resolve(process.cwd(), 'src/features/marketing/LandingShowcase.tsx'), 'utf8');
    const posSrc = readFileSync(resolve(process.cwd(), 'src/features/pos/PosPage.tsx'), 'utf8');

    // AppLayout must use overflow-x-clip (preserving sticky header) and dedicated mobile primary nav strip
    expect(appLayoutSrc).toContain('overflow-x-clip');
    expect(appLayoutSrc).toContain('aria-label="التنقل الرئيسي للجوال"');
    expect(appLayoutSrc).toContain('hidden lg:flex items-center gap-1 min-w-0');

    // LandingPage must contain overflow-x-clip and move secondary login link into mobile drawer on <sm
    expect(landingSrc).toContain('landing-shell min-h-screen flex flex-col overflow-x-clip');
    expect(landingSrc).toContain('hidden sm:inline-flex btn btn-secondary');
    expect(showcaseSrc).toContain('landing-tablist no-scrollbar max-w-full min-w-0');

    // PosPage grid tracks must use min-w-0 so horizontal category strips never widen mobile viewport
    expect(posSrc).toContain('lg:col-span-7 xl:col-span-8 min-w-0 space-y-3');
    expect(posSrc).toContain('lg:col-span-5 xl:col-span-4 min-w-0 bg-white');
  });

  it('maintains WCAG 2.1 AA color contrast on Landing pricing cards, POS empty cart, and Public Menu category counters', () => {
    const landingSrc = readFileSync(resolve(process.cwd(), 'src/features/marketing/LandingPage.tsx'), 'utf8');
    const posSrc = readFileSync(resolve(process.cwd(), 'src/features/pos/PosPage.tsx'), 'utf8');
    const menuSrc = readFileSync(resolve(process.cwd(), 'src/features/menu/PublicMenuPage.tsx'), 'utf8');

    expect(landingSrc).not.toContain('text-gray-400 line-through');
    expect(landingSrc).not.toContain('text-emerald-200/45 line-through');
    expect(landingSrc).toContain('text-[#5A6560] line-through');

    expect(posSrc).not.toContain('<p className="text-[11px] text-gray-400">اضغط على أي صنف لإضافته فوراً</p>');
    expect(posSrc).toContain('<p className="text-[11px] text-gray-600">اضغط على أي صنف لإضافته فوراً</p>');

    expect(menuSrc).not.toContain('text-[11px] opacity-60 font-bold');
  });

  it('guarantees WCAG 2.1 AA contrast for .btn-accent, Dark Slate KDS surfaces, and QR card pills', async () => {
    const cssSrc = readFileSync(resolve(process.cwd(), 'src/styles/index.css'), 'utf8');
    const qrMod = await import('../services/qrCanvas');

    // .btn-accent must use the WCAG AA darkened accent token (5.25:1 with white), not raw amber #D97706 (3.19:1)
    expect(cssSrc).toContain('background-color: rgb(var(--accent-dark-rgb));');
    // Dark Slate mode must override KDS /60 backgrounds and text-emerald-900
    expect(cssSrc).toContain('.bg-amber-50\\/60');
    expect(cssSrc).toContain('.bg-blue-50\\/60');
    expect(cssSrc).toContain('.bg-emerald-50\\/60');
    expect(cssSrc).toContain('.text-emerald-900');

    // QR card pill text must auto-pick high-contrast dark text on light/amber backgrounds and white on dark
    const defaultPal = qrMod.getQrCardPalette(
      { cardTheme: 'royal_brand' } as never,
      '#1E4D3B',
      '#D97706'
    );
    expect(defaultPal.pillText).toBe('#111827');
    const darkPal = qrMod.getQrCardPalette(
      { cardTheme: 'luxury_dark' } as never,
      '#1E4D3B',
      '#D97706'
    );
    expect(darkPal.pillBg).toBe('#B45309');
    expect(darkPal.pillText).toBe('#FFFFFF');
  });

  it('positions ToastContainer top-center (never blocking RTL POS checkout buttons), enforces WCAG amber contrast, and wraps StandaloneKdsPage on mobile', () => {
    const cssSrc = readFileSync(resolve(process.cwd(), 'src/styles/index.css'), 'utf8');
    const toastSrc = readFileSync(resolve(process.cwd(), 'src/components/ui/ToastContainer.tsx'), 'utf8');
    const kdsStandaloneSrc = readFileSync(
      resolve(process.cwd(), 'src/features/kds-pager/StandaloneKdsPage.tsx'),
      'utf8'
    );

    // Top-center toast popover instead of bottom-left (which obstructed RTL POS Checkout CTAs)
    expect(cssSrc).not.toContain('inset: auto auto 1rem 1rem;');
    expect(cssSrc).toContain('inset: 0.75rem 0 auto 0;');
    expect(toastSrc).toContain('bg-amber-700 text-white border-amber-800');
    expect(toastSrc).not.toContain('bg-amber-600 text-white');

    // StandaloneKdsPage mobile 390px containment
    expect(kdsStandaloneSrc).toContain('overflow-x-clip');
    expect(kdsStandaloneSrc).toContain('flex flex-wrap items-center gap-2 max-w-full');
  });

  it('guards Supabase Advisors SQL hardening: RLS initplan, non-overlapping policies, trigger REVOKE, and covering FK indexes', () => {
    const sql = readFileSync(resolve(process.cwd(), 'supabase/migrations/001_schema_rls_rpc.sql'), 'utf8');

    // 1A. auth_rls_initplan fix on fiscal insert policies
    expect(sql).toContain(
      "(SELECT pg_catalog.current_setting(''nuzum.allow_fiscal_insert'', true)) = tenant_id::text"
    );

    // 1B. No overlapping FOR ALL + FOR SELECT policies on plan_matrix or public_order_status
    expect(sql).not.toContain('CREATE POLICY plan_matrix_admin_all');
    expect(sql).toContain('CREATE POLICY plan_matrix_insert_admin ON public.plan_matrix');
    expect(sql).toContain('CREATE POLICY plan_matrix_update_admin ON public.plan_matrix');
    expect(sql).toContain('CREATE POLICY plan_matrix_delete_admin ON public.plan_matrix');
    expect(sql).not.toContain('CREATE POLICY public_order_status_write_auth');
    expect(sql).toContain('CREATE POLICY public_order_status_insert_auth ON public.public_order_status');
    expect(sql).toContain('CREATE POLICY public_order_status_update_auth ON public.public_order_status');
    expect(sql).toContain('CREATE POLICY public_order_status_delete_auth ON public.public_order_status');

    // 2. Internal SECURITY DEFINER triggers are not directly callable via PostgREST RPC
    for (const fn of [
      'public.protect_staff_invariants()',
      'public.enforce_tenant_plan_quotas()',
      'public.enforce_same_tenant_fk()',
      'public.sync_kds_to_public_order_status()',
      'public.sync_qr_order_to_public_order_status()',
    ]) {
      expect(sql).toContain(`REVOKE ALL ON FUNCTION ${fn} FROM PUBLIC, anon, authenticated;`);
    }

    // 3. Covering FK indexes (including all 3 FKs on table_tabs)
    for (const idx of [
      'table_tabs_branch_id_idx',
      'table_tabs_opened_by_staff_id_idx',
      'table_tabs_settled_order_id_idx',
      'orders_cashier_staff_id_idx',
      'credit_notes_branch_id_idx',
      'tenants_plan_id_idx',
    ]) {
      expect(sql).toContain(`CREATE INDEX IF NOT EXISTS ${idx}`);
    }
  });

  it('guards Round 4 WCAG 2.1 AA fixes in CommandPaletteModal, ProductFormModal BOM rows, ShiftsPage returns select, and StaffPinModal', () => {
    const cmdSrc = readFileSync(
      resolve(process.cwd(), 'src/components/layout/CommandPaletteModal.tsx'),
      'utf8'
    );
    const prodSrc = readFileSync(
      resolve(process.cwd(), 'src/features/saas-hub/RecipeRowsEditor.tsx'),
      'utf8'
    );
    const shiftsSrc = readFileSync(
      resolve(process.cwd(), 'src/features/shifts-returns-staff/ShiftsPage.tsx'),
      'utf8'
    );
    const pinSrc = readFileSync(
      resolve(process.cwd(), 'src/features/auth/StaffPinModal.tsx'),
      'utf8'
    );

    expect(cmdSrc).toContain('aria-label="بحث سريع في الأوامر والأصناف والفواتير"');
    expect(cmdSrc).toContain('bg-stoneBg border-t border-gray-100 flex items-center justify-between text-[10px] font-bold text-gray-600');
    expect(prodSrc).toContain('aria-label={`المادة الخام في الوصفة ${idx + 1}`}');
    expect(prodSrc).toContain('aria-label={`الكمية المستخدمة في الوصفة ${idx + 1}`}');
    expect(shiftsSrc).toContain('htmlFor="return-order-select"');
    expect(shiftsSrc).toContain('id="return-order-select"');
    expect(pinSrc).not.toContain('text-[10px] text-gray-500 font-mono');
  });

  it('guards Round 5 final WCAG 2.1 AA sweep across all remaining modal and admin TSX files', () => {
    const planSrc = readFileSync(resolve(process.cwd(), 'src/features/auth/PlanModals.tsx'), 'utf8');
    const heldSrc = readFileSync(resolve(process.cwd(), 'src/features/pos/HeldOrdersModal.tsx'), 'utf8');
    const splitSrc = readFileSync(resolve(process.cwd(), 'src/features/pos/SplitTableTabModal.tsx'), 'utf8');
    const pickerSrc = readFileSync(resolve(process.cwd(), 'src/features/pos/TablePickerModal.tsx'), 'utf8');
    const adminSrc = readFileSync(resolve(process.cwd(), 'src/features/admin-portal/AdminPortalPage.tsx'), 'utf8');

    expect(planSrc).not.toContain('bg-gray-50 border-gray-200 text-gray-400');
    expect(heldSrc).not.toContain('text-gray-400');
    expect(splitSrc).toContain('aria-label="اختيار الطاولة الفارغة لنقل الأصناف المفصولة"');
    expect(pickerSrc).toContain('htmlFor="table-transfer-target"');
    expect(pickerSrc).toContain('htmlFor="table-merge-target"');
    expect(adminSrc).toContain('aria-label="بحث بالمطعم أو المعرف"');
    expect(adminSrc).toContain('htmlFor={`plan-${pk}-price`}');
  });

  it('guards hybrid self-hosted Cairo PWA fonts, deferred registerSW, bfcache headers, and trimmed Workbox precache', () => {
    const html = readFileSync(resolve(process.cwd(), 'index.html'), 'utf8');
    const css = readFileSync(resolve(process.cwd(), 'src/styles/index.css'), 'utf8');
    const viteSrc = readFileSync(resolve(process.cwd(), 'vite.config.ts'), 'utf8');
    const headersSrc = readFileSync(resolve(process.cwd(), 'public/_headers'), 'utf8');
    const landingSrc = readFileSync(resolve(process.cwd(), 'src/features/marketing/LandingPage.tsx'), 'utf8');

    expect(html).not.toContain('fonts.googleapis.com');
    expect(html).toContain('href="/fonts/cairo-arabic.woff2" as="font" type="font/woff2" crossorigin');
    expect(css).toContain("url('/fonts/cairo-arabic.woff2') format('woff2')");
    expect(css).toContain("url('/fonts/cairo-latin.woff2') format('woff2')");
    expect(css).toContain('font-weight: 400 800;');
    expect(landingSrc).toContain('ensureLandingFontsLoaded()');

    expect(viteSrc).toContain("injectRegister: 'script-defer'");
    expect(viteSrc).toContain("'**/LandingPage-*.js'");
    expect(viteSrc).toContain("'**/AdminPortalPage-*.js'");

    expect(headersSrc).toContain('/fonts/*');
    expect(headersSrc).not.toContain('/index.html\n  Cache-Control: no-cache, no-store');
  });

  it('guards KDS-only permission matrix, sub-tab isolation, and smart /kds redirects', () => {
    const staffPanelSrc = readFileSync(
      resolve(process.cwd(), 'src/features/shifts-returns-staff/StaffManagerPanel.tsx'),
      'utf8'
    );
    const kdsPageSrc = readFileSync(
      resolve(process.cwd(), 'src/features/kds-pager/KdsInventoryPage.tsx'),
      'utf8'
    );
    const routeGuardSrc = readFileSync(
      resolve(process.cwd(), 'src/features/auth/RouteGuard.tsx'),
      'utf8'
    );
    const loginSrc = readFileSync(resolve(process.cwd(), 'src/features/auth/LoginPage.tsx'), 'utf8');
    const pinModalSrc = readFileSync(
      resolve(process.cwd(), 'src/features/auth/StaffPinModal.tsx'),
      'utf8'
    );
    const lockOverlaySrc = readFileSync(
      resolve(process.cwd(), 'src/features/auth/PosLockOverlay.tsx'),
      'utf8'
    );

    // StaffManagerPanel exposes KDS-only preset, canViewKds propagation, and empty-permission guard
    expect(staffPanelSrc).toContain('KDS_ONLY_PERMISSIONS');
    expect(staffPanelSrc).toContain("openCreateModal('cashier', 'kds_only')");
    expect(staffPanelSrc).toContain("canViewKds: hasStaffPermission(target, 'canViewKds')");
    expect(staffPanelSrc).toContain("canViewKds: Boolean(permissions.canViewKds && hasStaffPermission(activeStaff, 'canViewKds'))");
    expect(staffPanelSrc).toContain('!Object.values(finalPermissions).some(Boolean)');

    // KdsInventoryPage gates KDS/Pager tabs by canViewKdsBoard and Inventory/BOM tabs strictly by canManageInventory
    expect(kdsPageSrc).toContain("const canViewKdsBoard = isSuperAdmin || hasStaffPermission(activeStaff, 'canViewKds');");
    expect(kdsPageSrc).toContain("{canViewKdsBoard && tabOn('kds') && (");
    expect(kdsPageSrc).toContain('{canManageInventory && (');
    expect(kdsPageSrc).toContain("tab === 'inventory' && canShowInventoryTabs");
    expect(kdsPageSrc).toContain("tab === 'recipes' && canShowInventoryTabs");

    // RouteGuard, LoginPage, StaffPinModal, and PosLockOverlay use getDefaultStaffRoute for smart /kds landing
    expect(routeGuardSrc).toContain("if (section === 'pos' && fallbackRoute.section !== 'pos')");
    // LoginPage goes to /home, which sends everyone but beginners to their own screen
    expect(loginSrc).toContain("navigate('/home', { replace: true })");
    expect(readFileSync(resolve(process.cwd(), 'src/features/start/HomePage.tsx'), 'utf8')).toContain('getDefaultStaffRoute(isSuperAdmin, staff)');
    expect(pinModalSrc).toContain('getDefaultStaffRoute(isSuperAdmin, res.staff)');
    expect(lockOverlaySrc).toContain('getDefaultStaffRoute(isSuperAdmin, res.staff)');
  });
});
