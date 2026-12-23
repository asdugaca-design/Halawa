import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type {
  Order,
  PreOrder,
  Product,
  ProductRecipe,
  RawMaterial,
  Tenant,
  WasteLog,
} from '../contracts/types';
import { getDefaultMenuDesignConfig, getDefaultQRDesign } from '../contracts/types';
import { DEMO_IDS } from '../db/dexie';
import {
  buildAutoProcurementWhatsAppMessage,
  computeAutoProcurementPlan,
  computeDailyProductionForecast,
} from '../services/bakeryIntelligence';
import { sendRawEscPosBytes } from '../services/escpos';
import {
  computeEan13CheckDigit,
  computeExpiryDateFromShelfLife,
  encodeMonochromeBitmapToTspl,
  encodeMonochromeBitmapToZplGfa,
  normalizeAllergensToArabic,
  normalizeBarcodeForType,
} from '../services/labelPrinter';
import { computeManagementKpis } from '../services/mathEngine';
import { formatScreenLabelAr, getTerminalDeviceId } from '../services/multiTerminalSync';
import { getTauriBridge, isTauriDesktop } from '../services/tauriBridge';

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

describe('Upgrade #1 — Sweets Box Thermal Sticker Labels (TSPL, ZPL, EAN-13 & Shelf-Life)', () => {
  it('computes valid EAN-13 check digits, normalizes barcode types, translates allergens to Arabic, and calculates expiry dates', () => {
    expect(computeEan13CheckDigit('628100123456')).toBe('6281001234562');
    expect(normalizeBarcodeForType('628100123456', 'ean13')).toBe('6281001234562');
    expect(normalizeBarcodeForType('HLW-BAKLAVA-1KG', 'code128')).toBe('HLW-BAKLAVA-1KG');
    expect(computeExpiryDateFromShelfLife('2026-06-15', 7)).toBe('2026-06-22');
    expect(normalizeAllergensToArabic(['dairy', 'gluten', 'sesame', 'nuts', 'dairy'])).toEqual([
      'حليب / سمن',
      'جلوتين (قمح)',
      'سمسم',
      'فستق / مكسرات',
    ]);

    // Verify management KPI netProfit deducts wasteLogs identically to Owner Daily Profit Pulse
    const kpiWithWaste = computeManagementKpis({
      orders: [],
      creditNotes: [],
      expenses: [],
      wasteLogs: [
        {
          id: 'w1',
          client_event_id: 'ew1',
          tenant_id: DEMO_IDS.TENANT_ALASALAH,
          branch_id: DEMO_IDS.BRANCH_MAIN_1,
          kind: 'product',
          item_id: null,
          item_name: 'بقلاوة',
          unit: 'كجم',
          qty: 1,
          unit_cost: 5,
          total_cost: 5,
          reason: 'damaged',
          waste_date: '2026-06-15',
          actor_name: 'خالد',
          notes: '',
          created_at: '2026-06-15T12:00:00Z',
        },
      ],
      purchasesInPeriod: [],
      decimals: 2,
    });
    expect(kpiWithWaste.netProfit).toBe(-5);
  });

  it('encodes 1-bit monochrome bitmaps cleanly into TSPL (Xprinter/TSC) and ZPL ^GFA (Zebra)', () => {
    // 8x2 tiny image: row 0 = first pixel black, rest white; row 1 = all white
    const rgba = new Uint8ClampedArray(8 * 2 * 4).fill(255);
    rgba[0] = 0;
    rgba[1] = 0;
    rgba[2] = 0;
    rgba[3] = 255;

    const tsplBytes = encodeMonochromeBitmapToTspl(rgba, 8, 2, '50x30', 5);
    const tsplText = new TextDecoder().decode(tsplBytes);
    expect(tsplText).toContain('SIZE 50 mm,30 mm');
    expect(tsplText).toContain('BITMAP 0,0,1,2,0,');
    expect(tsplText).toContain('PRINT 5,1');
    // TSPL bit 0 = black (MSB cleared -> 0x7F), row 1 all white -> 0xFF
    const bmpMarker = new TextEncoder().encode('BITMAP 0,0,1,2,0,');
    const idx = tsplText.indexOf('BITMAP 0,0,1,2,0,');
    expect(tsplBytes[idx + bmpMarker.length]).toBe(0x7f);
    expect(tsplBytes[idx + bmpMarker.length + 1]).toBe(0xff);

    const zplBytes = encodeMonochromeBitmapToZplGfa(rgba, 8, 2, '60x40', 3);
    const zplText = new TextDecoder().decode(zplBytes);
    expect(zplText).toContain('^XA');
    expect(zplText).toContain('^PW480');
    expect(zplText).toContain('^LL320');
    // ZPL bit 1 = black (MSB set -> 0x80), row 1 all white -> 0x00
    expect(zplText).toContain('^FO0,0^GFA,2,2,1,8000^FS');
    expect(zplText).toContain('^PQ3,0,1,Y');
    expect(zplText).toContain('^XZ');
  });
});

describe('Upgrade #6 — Smart Bakery ERP Forecast & Auto-Procurement (bakery-erp-pro / grocy)', () => {
  it('forecasts day-of-week production, trims chronic waste, and explodes BOM shortfalls into auto-PO', () => {
    const products: Product[] = [
      {
        id: 'p-baklava',
        tenant_id: DEMO_IDS.TENANT_ALASALAH,
        category_id: 'c1',
        name_ar: 'بقلاوة فستق',
        name_en: 'Baklava',
        description: '',
        barcode: '200100',
        emoji: '🥮',
        image_url: '',
        price: 120,
        cost: 45,
        calories: 400,
        tags: { spicy: false, isNew: false, veg: false },
        allergens: ['فستق'],
        modifiers: [],
        removals: [],
        available: true,
        updated_at: '2026-06-15T00:00:00Z',
      },
    ];

    // Two prior Fridays (2026-06-05 and 2026-06-12), targeting Friday 2026-06-19
    const makeOrder = (id: string, createdAt: string, qty: number): Order => ({
      id,
      client_event_id: `e-${id}`,
      tenant_id: DEMO_IDS.TENANT_ALASALAH,
      branch_id: DEMO_IDS.BRANCH_MAIN_1,
      shift_id: null,
      invoice_number: `INV-${id}`,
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
          qty,
          unit_price: 120,
          unit_cost: 45,
          modifiers: [],
          removals: [],
          item_note: '',
        },
      ],
      subtotal: qty * 120,
      discount_amount: 0,
      coupon_code: null,
      vat_amount: 0,
      total: qty * 120,
      total_cost: qty * 45,
      payment_method: 'cash',
      cash_paid: qty * 120,
      card_paid: 0,
      cash_received: qty * 120,
      cash_change: 0,
      cashier_staff_id: 's1',
      cashier_name: 'كاشير',
      zatca_icv: 1,
      zatca_uuid: null,
      zatca_hash: null,
      zatca_pih: null,
      zatca_status: 'reported',
      created_at: createdAt,
    });

    const orders = [
      makeOrder('o1', '2026-06-05T14:00:00', 10),
      makeOrder('o2', '2026-06-12T14:00:00', 14),
    ];

    // Heavy recent waste (9 kg over 3 days -> 3 kg/day avg > 15% of 12 kg avg!)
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
        qty: 3,
        unit_cost: 45,
        total_cost: 135,
        reason: 'overproduction',
        waste_date: '2026-06-16',
        actor_name: 'خالد',
        notes: '',
        created_at: '2026-06-16T22:00:00',
      },
      {
        id: 'w2',
        client_event_id: 'ew2',
        tenant_id: DEMO_IDS.TENANT_ALASALAH,
        branch_id: DEMO_IDS.BRANCH_MAIN_1,
        kind: 'product',
        item_id: 'p-baklava',
        item_name: 'بقلاوة فستق',
        unit: 'كجم',
        qty: 3,
        unit_cost: 45,
        total_cost: 135,
        reason: 'overproduction',
        waste_date: '2026-06-17',
        actor_name: 'خالد',
        notes: '',
        created_at: '2026-06-17T22:00:00',
      },
      {
        id: 'w3',
        client_event_id: 'ew3',
        tenant_id: DEMO_IDS.TENANT_ALASALAH,
        branch_id: DEMO_IDS.BRANCH_MAIN_1,
        kind: 'product',
        item_id: 'p-baklava',
        item_name: 'بقلاوة فستق',
        unit: 'كجم',
        qty: 3,
        unit_cost: 45,
        total_cost: 135,
        reason: 'overproduction',
        waste_date: '2026-06-18',
        actor_name: 'خالد',
        notes: '',
        created_at: '2026-06-18T22:00:00',
      },
    ];

    const preOrders: PreOrder[] = [
      {
        id: 'po1',
        client_event_id: 'epo1',
        tenant_id: DEMO_IDS.TENANT_ALASALAH,
        branch_id: DEMO_IDS.BRANCH_MAIN_1,
        order_number: 'PRE-201',
        customer_id: null,
        customer_name: 'أبو سلطان',
        customer_phone: '0551112222',
        occasion_label: 'زواج',
        delivery_date: '2026-06-19',
        delivery_time: '18:00',
        fulfillment_type: 'pickup',
        delivery_address: '',
        items: [
          {
            product_id: 'p-baklava',
            name_ar: 'بقلاوة فستق',
            unit: 'كجم',
            qty: 8,
            unit_price: 120,
            line_total: 960,
          },
        ],
        total_amount: 960,
        deposit_amount: 400,
        deposit_method: 'cash',
        remaining_amount: 560,
        status: 'booked',
        settled_order_id: null,
        actor_name: 'خالد',
        notes: '',
        created_at: '2026-06-15T10:00:00Z',
        updated_at: '2026-06-15T10:00:00Z',
      },
    ];

    const forecast = computeDailyProductionForecast({
      targetDateIso: '2026-06-19', // Friday
      orders,
      preOrders,
      wasteLogs,
      products,
    });

    expect(forecast.weekdayAr).toBe('الجمعة');
    expect(forecast.items).toHaveLength(1);
    const bak = forecast.items[0];
    // Friday avg = (10 + 14) / 2 = 12; waste avg = 3 -> trim = 3 * 0.6 = 1.8 -> counter = 10.2; + preOrder 8 = 18.2
    expect(bak.sameWeekdayAvgQty).toBe(12);
    expect(bak.wasteTrimAppliedQty).toBe(1.8);
    expect(bak.forecastCounterQty).toBe(10.2);
    expect(bak.confirmedPreOrderQty).toBe(8);
    expect(bak.recommendedQty).toBe(18.2);

    // BOM Explosion into Auto-Procurement Plan
    const rawMaterials: RawMaterial[] = [
      {
        id: 'm-pistachio',
        tenant_id: DEMO_IDS.TENANT_ALASALAH,
        branch_id: DEMO_IDS.BRANCH_MAIN_1,
        name: 'فستق حلبي أخضر',
        category: 'مكسرات وفستق',
        unit: 'كجم',
        current_stock: 2,
        min_threshold: 3,
        unit_cost: 100,
        updated_at: '2026-06-18T00:00:00Z',
      },
    ];
    const productRecipes: ProductRecipe[] = [
      {
        id: 'r1',
        tenant_id: DEMO_IDS.TENANT_ALASALAH,
        product_id: 'p-baklava',
        material_id: 'm-pistachio',
        qty_per_unit: 0.5, // 8 kg pre-order alone needs 4 kg (> 2 kg stock -> CRITICAL!)
      },
    ];

    const plan = computeAutoProcurementPlan({
      targetDateIso: '2026-06-19',
      rawMaterials,
      productRecipes,
      preOrders,
      forecastItems: forecast.items,
      includeForecastDemand: true,
      decimals: 2,
    });

    expect(plan.items).toHaveLength(1);
    expect(plan.items[0].urgency).toBe('critical');
    expect(plan.items[0].requiredForPreOrders).toBe(4);
    expect(plan.items[0].requiredForForecast).toBe(5.1);
    // Total required = 9.1 + min buffer 3 - stock 2 = 10.1 kg
    expect(plan.items[0].recommendedBuyQty).toBe(10.1);
    expect(plan.items[0].estimatedCost).toBe(1010);

    const wa = buildAutoProcurementWhatsAppMessage(plan.items, makeTenant(), '2026-06-19');
    expect(wa).toContain('فستق حلبي أخضر');
    expect(wa).toContain('10.1');
    expect(wa).toContain('2026-06-19');
  });
});

describe('Upgrade #7 — Tauri v2 Desktop Native Printing Bridge & Multi-Cashier Live Sync', () => {
  it('routes ESC/POS bytes through Tauri v2 Rust commands when __TAURI_INTERNALS__ is present', async () => {
    expect(isTauriDesktop()).toBe(false);

    const invokeMock = vi.fn(async (cmd: string) => {
      if (cmd === 'list_system_printers') return ['XP-80C', 'Xprinter XP-365B'];
      return undefined;
    });
    const g = globalThis as unknown as { window?: Record<string, unknown> };
    const winObj = g.window ?? {};
    const hadWindow = 'window' in globalThis;
    if (!hadWindow) {
      g.window = winObj;
    }
    winObj.__TAURI_INTERNALS__ = { invoke: invokeMock };

    try {
      expect(isTauriDesktop()).toBe(true);
      const printers = await getTauriBridge().listSystemPrinters();
      expect(printers).toEqual(['XP-80C', 'Xprinter XP-365B']);

      const tcpRes = await sendRawEscPosBytes(new Uint8Array([0x1b, 0x40]), {
        driver: 'tauri_tcp',
        paperWidth: 80,
        baudRate: 9600,
        proxyUrl: '',
        tauriPrinterIp: '192.168.1.200',
        tauriPrinterPort: 9100,
        autoCut: true,
        drawerKick: true,
        autoPrint: false,
      });
      expect(tcpRes.ok).toBe(true);
      expect(invokeMock).toHaveBeenCalledWith('print_raw_tcp', {
        ip: '192.168.1.200',
        port: 9100,
        data: [0x1b, 0x40],
      });

      const winRes = await sendRawEscPosBytes(new Uint8Array([0x1b, 0x70, 0x00, 0x19, 0xfa]), {
        driver: 'tauri_windows',
        paperWidth: 80,
        baudRate: 9600,
        proxyUrl: '',
        tauriPrinterName: 'XP-80C',
        autoCut: true,
        drawerKick: true,
        autoPrint: false,
      });
      expect(winRes.ok).toBe(true);
      expect(invokeMock).toHaveBeenCalledWith('print_raw_windows_printer', {
        printerName: 'XP-80C',
        data: [0x1b, 0x70, 0x00, 0x19, 0xfa],
      });
    } finally {
      delete winObj.__TAURI_INTERNALS__;
      if (!hadWindow) {
        delete (globalThis as Record<string, unknown>).window;
      }
    }
  });

  it('verifies Tauri v2 desktop files and expanded Supabase Realtime publication tables', () => {
    const cargo = readFileSync(resolve(process.cwd(), 'src-tauri/Cargo.toml'), 'utf8');
    const rustLib = readFileSync(resolve(process.cwd(), 'src-tauri/src/lib.rs'), 'utf8');
    const tauriConf = readFileSync(resolve(process.cwd(), 'src-tauri/tauri.conf.json'), 'utf8');
    const sql = readFileSync(resolve(process.cwd(), 'supabase/migrations/001_schema_rls_rpc.sql'), 'utf8');

    expect(cargo).toContain('tauri = { version = "2"');
    expect(tauriConf).toContain('"frontendDist": "../dist"');
    expect(rustLib).toContain('fn print_raw_tcp');
    expect(rustLib).toContain('fn open_cash_drawer_tcp');
    expect(rustLib).toContain('fn print_raw_windows_printer');
    expect(rustLib).toContain('fn list_system_printers');

    expect(getTerminalDeviceId().startsWith('term_')).toBe(true);
    expect(formatScreenLabelAr('/kds')).toBe('المطبخ والإنتاج');
    expect(formatScreenLabelAr('/invoices')).toBe('الفواتير والحجوزات');

    expect(sql).toContain("'raw_materials'");
    expect(sql).toContain("'production_batches'");
    expect(sql).toContain("'pre_orders'");
    expect(sql).toContain("'shifts'");
  });
});
