import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Customer, InventoryBatch, Order, Product, Tenant } from '../contracts/types';
import { getDefaultMenuDesignConfig, getDefaultQRDesign } from '../contracts/types';
import { db, DEMO_IDS, seedInitialDemoDataIfEmpty } from '../db/dexie';
import {
  buildReceiptLinePreview,
  encodeArabicEscPosLine,
  reorderBidiForThermalPrinter,
  shapeArabicText,
} from '../services/arabicEscPos';
import { computeCustomerBalanceSummary } from '../services/creditLedger';
import {
  computeDeliveryQuote,
  formatDeliveryOrderNote,
} from '../services/deliveryZones';
import { parseScaleSerialLine } from '../services/digitalScale';
import {
  buildArabicTextEscPosReceiptBytes,
  buildSmartEscPosReceiptBytes,
} from '../services/escpos';
import {
  classifyBatchExpiry,
  planFefoDeduction,
  sortBatchesFefo,
  summarizeBatchExpiryAlerts,
} from '../services/inventoryBatches';
import {
  computeEan13CheckDigit,
  convertMeasurementQty,
  generateScaleEan13,
  isValidEan13,
  matchProductFromBarcodeOrScale,
  parseScaleBarcode,
} from '../services/scaleBarcode';
import {
  buildCreditReminderMessage,
  buildInvoiceWhatsAppMessage,
  buildOrderReadyWhatsAppMessage,
  buildWaMeUrl,
  sendWhatsAppMessage,
} from '../services/whatsappAutomation';
import { useCatalogStore } from '../stores/catalogStore';
import { usePosStore } from '../stores/posStore';

function makeTenant(overrides: Partial<Tenant> = {}): Tenant {
  const now = new Date().toISOString();
  return {
    id: DEMO_IDS.TENANT_ALASALAH,
    slug: 'halawa-test',
    name_ar: 'حلويات الشرق',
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
    footer_note: 'أهلاً وسهلاً بكم!',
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
    whatsapp_config: {
      provider: 'wa_me',
      baseUrl: '',
      instanceName: 'default',
      apiKey: '',
      autoSendInvoice: false,
      autoSendReadyAlert: false,
    },
    created_at: now,
    updated_at: now,
    ...overrides,
  };
}

function makeSampleOrder(overrides: Partial<Order> = {}): Order {
  return {
    id: 'ord-1',
    client_event_id: 'evt-1',
    tenant_id: DEMO_IDS.TENANT_ALASALAH,
    branch_id: DEMO_IDS.BRANCH_MAIN_1,
    shift_id: null,
    invoice_number: 'INV-2026-009',
    pager_number: '#09',
    source: 'POS',
    order_type: 'takeaway',
    table_number: '',
    customer_id: 'cust-1',
    customer_name: 'بقالة الأمل',
    customer_phone: '0551112223',
    notes: '',
    items: [
      {
        cart_key: 'k1',
        product_id: 'p1',
        name_ar: 'كنافة بالقشطة',
        name_en: 'Kunafa',
        emoji: '🍮',
        qty: 1.25,
        unit_price: 80,
        unit_cost: 35,
        modifiers: [],
        removals: [],
        item_note: '',
      },
    ],
    subtotal: 100,
    discount_amount: 0,
    coupon_code: null,
    vat_amount: 15,
    total: 115,
    total_cost: 43.75,
    payment_method: 'credit',
    cash_paid: 15,
    card_paid: 0,
    credit_amount: 100,
    due_date: '2026-06-30',
    pricing_tier: 'wholesale',
    cash_received: 0,
    cash_change: 0,
    cashier_staff_id: DEMO_IDS.STAFF_OWNER_1,
    cashier_name: 'خالد',
    zatca_icv: 9,
    zatca_uuid: null,
    zatca_hash: null,
    zatca_pih: null,
    zatca_status: 'reported',
    created_at: '2026-06-15T12:00:00.000Z',
    ...overrides,
  };
}

describe('GitHub Upgrades Suite — Arabic ESC/POS, Scales, WhatsApp, FEFO Batches & Delivery Zones', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    usePosStore.getState().resetSessionState();
  });

  // 1. Arabic ESC/POS & iPad Support
  it('shapes Arabic text with Lam-Alef ligatures, preserves LTR numbers in Bidi, and encodes CP864/Win1256 bytes', () => {
    const shaped = shapeArabicText('حلاوة السلام');
    expect(shaped).toContain('\uFEFC'); // final Lam-Alef ligature (ـلا) in السلام
    const bidi = reorderBidiForThermalPrinter('الإجمالي: 115.00 SAR');
    expect(bidi).toContain('115.00');
    expect(bidi).toContain('SAR');

    const cp864Bytes = encodeArabicEscPosLine('كنافة بالقشطة 115.00', 'cp864');
    expect(cp864Bytes[cp864Bytes.length - 1]).toBe(0x0a);
    expect(cp864Bytes.some((b) => b >= 0x80)).toBe(true);

    const win1256Bytes = encodeArabicEscPosLine('بقلاوة فستق', 'win1256');
    expect(win1256Bytes.some((b) => b >= 0xc0)).toBe(true);

    const tenant = makeTenant();
    const order = makeSampleOrder();
    const cpBytes = buildArabicTextEscPosReceiptBytes(order, tenant, {
      driver: 'webbluetooth',
      paperWidth: 80,
      arabicMode: 'cp864',
      codepageByte: 37,
      baudRate: 9600,
      proxyUrl: 'http://127.0.0.1:9100/print',
      autoCut: true,
      drawerKick: true,
      autoPrint: false,
    });
    // Starts with ESC @ (1B 40) then ESC t 37 (1B 74 25)
    expect(cpBytes[0]).toBe(0x1b);
    expect(cpBytes[1]).toBe(0x40);
    expect(cpBytes[2]).toBe(0x1b);
    expect(cpBytes[3]).toBe(0x74);
    expect(cpBytes[4]).toBe(37);

    const smartCp = buildSmartEscPosReceiptBytes(order, tenant, {
      driver: 'webusb',
      paperWidth: 58,
      arabicMode: 'win1256',
      codepageByte: 22,
      baudRate: 9600,
      proxyUrl: 'http://127.0.0.1:9100/print',
      autoCut: false,
      drawerKick: false,
      autoPrint: false,
    });
    expect(smartCp.length).toBeGreaterThan(50);

    const preview = buildReceiptLinePreview(order, tenant, 80);
    expect(preview).toContain('حلويات الشرق');
    expect(preview).toContain('1.25 كجم');
    expect(preview).toContain('آجل');
  });

  // 2. Digital Weight Scales, EAN-13 Scale Barcodes & Multi-Unit Conversion
  it('parses variable-weight and variable-price EAN-13 scale barcodes, serial frames, unit conversions, and fractional cart qty', () => {
    const weightCode = generateScaleEan13('105', 1.25, { prefix: '21', mode: 'weight' });
    expect(weightCode).toHaveLength(13);
    expect(isValidEan13(weightCode)).toBe(true);
    expect(computeEan13CheckDigit(weightCode.slice(0, 12))).toBe(Number(weightCode[12]));

    const parsedWeight = parseScaleBarcode(weightCode, { requireValidChecksum: true });
    expect(parsedWeight).not.toBeNull();
    expect(parsedWeight?.mode).toBe('weight');
    expect(parsedWeight?.pluTrimmed).toBe('105');
    expect(parsedWeight?.weightKg).toBe(1.25);

    const priceCode = generateScaleEan13('204', 45.5, { prefix: '27', mode: 'price' });
    const parsedPrice = parseScaleBarcode(priceCode, { requireValidChecksum: true });
    expect(parsedPrice?.mode).toBe('price');
    expect(parsedPrice?.embeddedPrice).toBe(45.5);

    const kunafa: Product = {
      id: 'prod-kunafa',
      tenant_id: DEMO_IDS.TENANT_ALASALAH,
      category_id: 'cat-1',
      name_ar: 'كنافة نابلسية بالكيلو',
      name_en: 'Nabulsi Kunafa',
      description: '',
      barcode: '105',
      emoji: '🍮',
      image_url: '',
      price: 80,
      wholesale_price: 65,
      cost: 32,
      calories: null,
      tags: { spicy: false, isNew: false, veg: true },
      allergens: [],
      modifiers: [],
      removals: [],
      available: true,
      updated_at: new Date().toISOString(),
    };
    const baklava: Product = { ...kunafa, id: 'prod-baklava', name_ar: 'بقلاوة فستق', barcode: '00204', price: 91 };

    const weightMatch = matchProductFromBarcodeOrScale(weightCode, [kunafa, baklava]);
    expect(weightMatch?.source).toBe('scale_weight');
    expect(weightMatch?.product.id).toBe('prod-kunafa');
    expect(weightMatch?.qty).toBe(1.25);

    const priceMatch = matchProductFromBarcodeOrScale(priceCode, [kunafa, baklava]);
    expect(priceMatch?.source).toBe('scale_price');
    expect(priceMatch?.product.id).toBe('prod-baklava');
    expect(priceMatch?.qty).toBe(0.5); // 45.50 / 91 = 0.5 kg

    // Live serial scale protocol parsing
    expect(parseScaleSerialLine('ST,GS,+  1.450kg')).toMatchObject({ weightKg: 1.45, stable: true });
    expect(parseScaleSerialLine('US,NT,  750 g')).toMatchObject({ weightKg: 0.75, stable: false, unit: 'g' });
    expect(parseScaleSerialLine('S S    0.500 kg')).toMatchObject({ weightKg: 0.5, stable: true });

    // Unit conversion helper
    expect(convertMeasurementQty(2.5, 'كجم', 'جم')).toEqual({ qty: 2500, converted: true, factor: 1000 });
    expect(convertMeasurementQty(500, 'مل', 'لتر')).toEqual({ qty: 0.5, converted: true, factor: 0.001 });

    // Fractional weight cart arithmetic in posStore
    usePosStore.getState().addProductToCart(kunafa, [], [], '', 1.25);
    expect(usePosStore.getState().cart[0]?.qty).toBe(1.25);
    usePosStore.getState().addProductToCart(kunafa, [], [], '', 0.5);
    expect(usePosStore.getState().cart[0]?.qty).toBe(1.75);
    usePosStore.getState().setItemExactQty(usePosStore.getState().cart[0].cart_key, 0.75);
    expect(usePosStore.getState().cart[0]?.qty).toBe(0.75);
  });

  // 3. WhatsApp Automation (Invoices, Credit Reminders, Order Ready, Evolution/WAHA Proxy)
  it('formats Arabic WhatsApp messages and dispatches via /api/whatsapp or wa.me cleanly', async () => {
    const tenant = makeTenant({
      whatsapp_config: {
        provider: 'evolution_api',
        baseUrl: 'https://evo.halawa.test',
        instanceName: 'halawa-main',
        apiKey: 'secret-key',
        autoSendInvoice: true,
        autoSendReadyAlert: true,
      },
    });
    const order = makeSampleOrder();
    const invMsg = buildInvoiceWhatsAppMessage(order, tenant);
    expect(invMsg).toContain('INV-2026-009');
    expect(invMsg).toContain('آجل');
    expect(invMsg).toContain('2026-06-30');

    const cust: Customer = {
      id: 'cust-1',
      tenant_id: tenant.id,
      name: 'بقالة الأمل',
      phone: '0551112223',
      customer_type: 'wholesale',
      credit_enabled: true,
      credit_limit: 5000,
      payment_terms_days: 15,
      opening_balance: 0,
      loyalty_points: 10,
      redeemed_points: 0,
      total_spent: 115,
      visits_count: 1,
      last_order_at: order.created_at,
      created_at: order.created_at,
    };
    const summary = computeCustomerBalanceSummary({
      customer: cust,
      orders: [order],
      creditNotes: [],
      payments: [],
      todayIso: '2026-07-05',
    });
    const reminder = buildCreditReminderMessage(cust, summary, tenant);
    expect(reminder).toContain('بقالة الأمل');
    expect(reminder).toContain('المبلغ المتأخر عن الاستحقاق');
    expect(reminder).toContain('1 فاتورة متأخرة');

    const readyMsg = buildOrderReadyWhatsAppMessage(
      { invoice_number: 'INV-2026-009', pager_number: '#09', table_number: '', order_type: 'takeaway' },
      tenant
    );
    expect(readyMsg).toContain('#09');

    expect(buildWaMeUrl('0551112223', 'مرحبا', 'SAR')).toContain('https://wa.me/966551112223?text=');

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ ok: true, provider: 'evolution_api' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    const res = await sendWhatsAppMessage({
      phone: '0551112223',
      text: reminder,
      tenant,
      allowFallbackToWaMe: false,
    });
    expect(res.ok).toBe(true);
    expect(res.via).toBe('evolution_api');
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/whatsapp',
      expect.objectContaining({ method: 'POST' })
    );
  });

  // 4. FEFO Inventory Batches, Waste Disposal & Self-Delivery Zones
  it('classifies and sorts FEFO expiry batches, plans deductions, disposes expired waste in Dexie, and computes delivery quotes', async () => {
    const today = '2026-06-15';
    const baseBatch = (id: string, exp: string, qty: number): InventoryBatch => ({
      id,
      tenant_id: DEMO_IDS.TENANT_ALASALAH,
      branch_id: DEMO_IDS.BRANCH_MAIN_1,
      material_id: DEMO_IDS.MAT_MILK,
      material_name: 'قشطة طازجة',
      unit: 'جم',
      batch_code: `LOT-${id}`,
      qty_initial: qty,
      qty_remaining: qty,
      unit_cost: 0.05,
      manufactured_date: '2026-06-01',
      expiry_date: exp,
      status: 'active',
      notes: '',
      created_at: '2026-06-01T00:00:00Z',
      updated_at: '2026-06-01T00:00:00Z',
    });

    const bExpired = baseBatch('exp', '2026-06-12', 500);
    const bCritical = baseBatch('crit', '2026-06-17', 400);
    const bWarning = baseBatch('warn', '2026-06-21', 600);
    const bHealthy = baseBatch('ok', '2026-07-20', 1000);

    expect(classifyBatchExpiry(bExpired, today).health).toBe('expired');
    expect(classifyBatchExpiry(bCritical, today).health).toBe('critical');
    expect(classifyBatchExpiry(bWarning, today).health).toBe('warning');
    expect(classifyBatchExpiry(bHealthy, today).health).toBe('healthy');

    const sorted = sortBatchesFefo([bHealthy, bWarning, bExpired, bCritical], today);
    expect(sorted.map((x) => x.batch.id)).toEqual(['exp', 'crit', 'warn', 'ok']);

    const summary = summarizeBatchExpiryAlerts([bHealthy, bWarning, bExpired, bCritical], today);
    expect(summary.expiredCount).toBe(1);
    expect(summary.criticalCount).toBe(1);
    expect(summary.warningCount).toBe(1);
    expect(summary.healthyCount).toBe(1);

    // FEFO deduction skips expired batches and pulls soonest non-expired first
    const plan = planFefoDeduction([bExpired, bCritical, bWarning], DEMO_IDS.MAT_MILK, 700, today);
    expect(plan).toEqual([
      { batchId: 'crit', deductQty: 400, remainingAfter: 0 },
      { batchId: 'warn', deductQty: 300, remainingAfter: 300 },
    ]);

    // Dexie end-to-end batch creation + waste disposal deducts raw_materials & writes 'waste' movement
    await db.open();
    await seedInitialDemoDataIfEmpty();
    const beforeMat = await db.raw_materials.get(DEMO_IDS.MAT_MILK);
    expect(beforeMat).toBeDefined();
    const saved = await useCatalogStore.getState().saveInventoryBatch({
      tenantId: DEMO_IDS.TENANT_ALASALAH,
      branchId: DEMO_IDS.BRANCH_MAIN_1,
      materialId: DEMO_IDS.MAT_MILK,
      batchCode: 'LOT-CREAM-99',
      qtyInitial: 250,
      unitCost: 0.01,
      expiryDate: '2026-06-10',
      alsoIncreaseStock: false,
    });
    expect(saved?.id).toBeTruthy();

    const disposal = await useCatalogStore.getState().disposeInventoryBatch({
      batchId: saved!.id,
      actorName: 'خالد',
      note: 'انتهاء الصلاحية',
    });
    expect(disposal).toEqual({ ok: true, disposedQty: 250 });
    const afterBatch = await db.inventory_batches.get(saved!.id);
    expect(afterBatch?.status).toBe('disposed');
    expect(afterBatch?.qty_remaining).toBe(0);
    const afterMat = await db.raw_materials.get(DEMO_IDS.MAT_MILK);
    expect(afterMat?.current_stock).toBe((beforeMat!.current_stock || 0) - 250);

    // Delivery Zones quote calculation (TastyIgniter pattern)
    const delivCfg = {
      enabled: true,
      free_delivery_threshold: 150,
      default_eta_minutes: 35,
      zones: [
        { id: 'z1', name_ar: 'حي الريان', fee: 12, min_order: 40, eta_minutes: 25, active: true },
        { id: 'z2', name_ar: 'حي النهضة', fee: 18, min_order: 60, eta_minutes: 45, active: true },
      ],
    };
    const lowQuote = computeDeliveryQuote({ config: delivCfg, zoneId: 'z1', orderSubtotal: 25 });
    expect(lowQuote.valid).toBe(false);
    expect(lowQuote.minOrderShortfall).toBe(15);

    const stdQuote = computeDeliveryQuote({ config: delivCfg, zoneId: 'z1', orderSubtotal: 80 });
    expect(stdQuote.valid).toBe(true);
    expect(stdQuote.deliveryFee).toBe(12);
    expect(stdQuote.isFreeDelivery).toBe(false);

    const freeQuote = computeDeliveryQuote({ config: delivCfg, zoneId: 'z2', orderSubtotal: 160 });
    expect(freeQuote.valid).toBe(true);
    expect(freeQuote.deliveryFee).toBe(0);
    expect(freeQuote.isFreeDelivery).toBe(true);

    const note = formatDeliveryOrderNote({
      zoneName: 'حي الريان',
      address: 'شارع عثمان بن عفان مبنى 12',
      deliveryFee: 12,
      currencySymbol: 'ر.س',
      etaMinutes: 25,
    });
    expect(note).toContain('حي الريان');
    expect(note).toContain('12 ر.س');
  });

  // 5. Single Unified SQL Schema 1:1 Parity & Idempotency Guard for New Entities
  it('enforces 1:1 TS<->SQL parity on InventoryBatch & CustomerPayment and idempotent guards in unified 001_schema_rls_rpc.sql', () => {
    const sql = readFileSync(resolve(process.cwd(), 'supabase/migrations/001_schema_rls_rpc.sql'), 'utf8');
    const typesSrc = readFileSync(resolve(process.cwd(), 'src/contracts/types.ts'), 'utf8');

    expect(sql).toContain('ADD COLUMN IF NOT EXISTS whatsapp_config jsonb');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS public.inventory_batches');
    expect(sql).toContain('stock_movements_reason_type_check');
    expect(sql).toContain("'waste'");
    expect(sql).toContain('ALTER TABLE public.inventory_batches ENABLE ROW LEVEL SECURITY;');

    const parseTableCols = (tableName: string): Set<string> => {
      const m = new RegExp(`CREATE TABLE IF NOT EXISTS public\\.${tableName}\\s*\\(([\\s\\S]*?)\\r?\\n\\);`).exec(sql);
      expect(m, `Missing SQL table ${tableName}`).not.toBeNull();
      const cols = new Set<string>();
      for (const raw of m![1].split(/\r?\n/)) {
        const line = raw.trim();
        if (!line || line.startsWith('--') || /^(PRIMARY KEY|UNIQUE|CHECK|CONSTRAINT|FOREIGN KEY)\b/i.test(line)) continue;
        const cm = /^(\w+)\s+/.exec(line);
        if (cm) cols.add(cm[1]);
      }
      return cols;
    };

    const parseTsFields = (ifaceName: string): Set<string> => {
      const m = new RegExp(`export interface ${ifaceName}\\s*\\{([\\s\\S]*?)\\r?\\n\\}`).exec(typesSrc);
      expect(m, `Missing TS interface ${ifaceName}`).not.toBeNull();
      const fields = new Set<string>();
      for (const line of m![1].split(/\r?\n/)) {
        const fm = /^\s{2}(\w+)\??:/.exec(line);
        if (fm) fields.add(fm[1]);
      }
      return fields;
    };

    for (const [iface, tbl] of [
      ['InventoryBatch', 'inventory_batches'],
      ['CustomerPayment', 'customer_payments'],
    ] as const) {
      const ts = parseTsFields(iface);
      const dbCols = parseTableCols(tbl);
      expect([...ts].sort()).toEqual([...dbCols].sort());
    }
  });
});
