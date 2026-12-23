import { describe, expect, it } from 'vitest';
import {
  buildZatcaUbl21Xml,
  calculateMaxProduciblePortions,
  calculateRecipeBomCost,
  calculateTaxBreakdown,
  computeCashChange,
  computeManagementKpis,
  computeOrderTotals,
  computeReturnTotalsForOrder,
  computeSha256Base64,
  computeShiftMetrics,
  computeSplitPayment,
  decodeZatcaTlvBase64,
  formatMoney,
  generateZatcaTlvBase64,
  getOrderReturnSummary,
  roundMoney,
  verifyZatcaHashChain,
} from './mathEngine';
import { ZATCA_GENESIS_PIH, getDefaultMenuDesignConfig, getDefaultQRDesign } from '../contracts';
import type { CreditNote, Order, Purchase, RawMaterial, Shift } from '../contracts';

describe('mathEngine — Floating Point & Currencies', () => {
  it('avoids IEEE-754 floating point drift (0.1 + 0.2)', () => {
    expect(roundMoney(0.1 + 0.2, 2)).toBe(0.3);
    expect(roundMoney(1.005, 2)).toBe(1.01);
    expect(roundMoney(-0, 2)).toBe(0);
  });

  it('formats currencies with 2, 3, and 0 decimals accurately', () => {
    expect(formatMoney(32.5, 'SAR')).toBe('32.50 ر.س');
    expect(formatMoney(1.2346, 'KWD')).toBe('1.235 د.ك');
    expect(formatMoney(1.5, 'BHD')).toBe('1.500 د.ب');
    expect(formatMoney(12500.7, 'IQD')).toBe('12,501 د.ع');
  });
});

describe('mathEngine — VAT Breakdown (Exclusive, Inclusive, None)', () => {
  it('computes 15% exclusive VAT', () => {
    const res = calculateTaxBreakdown(100, 'exclusive', 15, 2);
    expect(res).toEqual({ baseAmount: 100, vatAmount: 15, grandTotal: 115 });
  });

  it('computes 15% inclusive VAT', () => {
    const res = calculateTaxBreakdown(115, 'inclusive', 15, 2);
    expect(res).toEqual({ baseAmount: 100, vatAmount: 15, grandTotal: 115 });
  });

  it('computes zero VAT when mode is none', () => {
    const res = calculateTaxBreakdown(100, 'none', 15, 2);
    expect(res).toEqual({ baseAmount: 100, vatAmount: 0, grandTotal: 100 });
  });

  it('computes order totals with percentage discount, coupon, and COGS profit', () => {
    const res = computeOrderTotals({
      items: [
        { qty: 2, unit_price: 32, unit_cost: 12.5 },
        { qty: 1, unit_price: 18, unit_cost: 4.5 },
      ],
      discountMode: 'percent',
      discountValue: 10,
      couponDiscount: 1.8,
      vatMode: 'exclusive',
      vatRate: 15,
      decimals: 2,
    });
    expect(res.rawSubtotal).toBe(82);
    expect(res.manualDiscount).toBe(8.2);
    expect(res.totalDiscount).toBe(10);
    expect(res.afterDiscount).toBe(72);
    expect(res.vatAmount).toBe(10.8);
    expect(res.grandTotal).toBe(82.8);
    expect(res.totalCost).toBe(29.5);
    expect(res.netProfit).toBe(42.5);
  });

  it('computes split payment and cash change safely', () => {
    expect(computeSplitPayment(115, 40, 'cash', 2)).toEqual({ cashPaid: 40, cardPaid: 75 });
    expect(computeSplitPayment(115, 200, 'cash', 2)).toEqual({ cashPaid: 115, cardPaid: 0 });
    expect(computeCashChange(82.8, 100, 2)).toBe(17.2);
    expect(computeCashChange(82.8, 50, 2)).toBe(0);
  });
});

describe('mathEngine — Returns & Credit Notes', () => {
  const sampleOrder: Order = {
    id: 'ord-1',
    client_event_id: '00000000-0000-4000-8000-000000000001',
    tenant_id: 't-1',
    branch_id: 'b-1',
    shift_id: 's-1',
    invoice_number: 'INV-1001',
    pager_number: '101',
    source: 'POS',
    order_type: 'dine_in',
    table_number: '1',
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
        qty: 2,
        unit_price: 50,
        unit_cost: 20,
        modifiers: [],
        removals: [],
        item_note: '',
      },
    ],
    subtotal: 100,
    discount_amount: 10,
    coupon_code: null,
    vat_amount: 13.5,
    total: 103.5,
    total_cost: 40,
    payment_method: 'cash',
    cash_paid: 103.5,
    card_paid: 0,
    cash_received: 103.5,
    cash_change: 0,
    cashier_staff_id: 'stf-1',
    cashier_name: 'أحمد',
    zatca_icv: 1,
    zatca_uuid: null,
    zatca_hash: null,
    zatca_pih: null,
    zatca_status: 'pending_report',
    created_at: new Date().toISOString(),
  };

  it('calculates proportional discount and VAT for partial returns', () => {
    const calc = computeReturnTotalsForOrder(sampleOrder, [
      { unit_price: 50, unit_cost: 20, return_qty: 1, max_qty: 2 },
    ]);
    expect(calc.returnedSubtotal).toBe(50);
    expect(calc.discountShare).toBe(5);
    expect(calc.vatAmount).toBe(6.75);
    expect(calc.totalRefund).toBe(51.75);
    expect(calc.totalCost).toBe(20);
  });

  it('tracks remaining returnable quantities across multiple credit notes', () => {
    const priorCn: CreditNote = {
      id: 'cn-1',
      client_event_id: '00000000-0000-4000-8000-000000000002',
      tenant_id: 't-1',
      branch_id: 'b-1',
      shift_id: 's-1',
      original_order_id: 'ord-1',
      original_invoice_number: 'INV-1001',
      credit_note_number: 'CN-1001',
      reason: 'خطأ في الطلب',
      refund_method: 'cash',
      restock_bom: false,
      items: [
        {
          item_key: 'p1',
          product_id: 'p1',
          name_ar: 'برجر',
          name_en: 'Burger',
          emoji: '🍔',
          qty: 2,
          unit_price: 50,
          unit_cost: 20,
        },
      ],
      subtotal: 100,
      discount_share: 10,
      vat_amount: 13.5,
      total: 103.5,
      total_cost: 40,
      actor_staff_id: 'stf-1',
      actor_name: 'سارة',
      zatca_icv: 2,
      zatca_uuid: null,
      zatca_hash: null,
      zatca_pih: null,
      zatca_status: 'pending_report',
      created_at: new Date().toISOString(),
    };
    const summary = getOrderReturnSummary(sampleOrder, [priorCn]);
    expect(summary.isFullyReturned).toBe(true);
    expect(summary.returnedAmount).toBe(103.5);
  });
});

describe('mathEngine — Shifts, Management P&L & BOM', () => {
  it('computes live shift drawer expected cash accurately', () => {
    const shift: Shift = {
      id: 's-1',
      tenant_id: 't-1',
      branch_id: 'b-1',
      shift_number: 'SHF-1001',
      status: 'open',
      opened_by_staff_id: 'stf-1',
      opened_by_name: 'أحمد',
      closed_by_staff_id: null,
      closed_by_name: '',
      opening_cash: 250,
      cash_movements: [
        { id: 'cm-1', type: 'in', amount: 50, reason: 'فكة', actor_name: 'أحمد', created_at: '' },
        { id: 'cm-2', type: 'out', amount: 30, reason: 'ثلج', actor_name: 'أحمد', created_at: '' },
      ],
      expected_cash: 250,
      actual_cash: null,
      variance: null,
      z_snapshot: null,
      notes: '',
      opened_at: '',
      closed_at: null,
    };
    const orders: Order[] = [
      {
        id: 'o-1',
        client_event_id: '1',
        tenant_id: 't-1',
        branch_id: 'b-1',
        shift_id: 's-1',
        invoice_number: 'INV-1',
        pager_number: '101',
        source: 'POS',
        order_type: 'dine_in',
        table_number: '1',
        customer_name: '',
        customer_phone: '',
        notes: '',
        items: [],
        subtotal: 100,
        discount_amount: 0,
        coupon_code: null,
        vat_amount: 15,
        total: 115,
        total_cost: 40,
        payment_method: 'split',
        cash_paid: 55,
        card_paid: 60,
        cash_received: 55,
        cash_change: 0,
        cashier_staff_id: 'stf-1',
        cashier_name: 'أحمد',
        zatca_icv: null,
        zatca_uuid: null,
        zatca_hash: null,
        zatca_pih: null,
        zatca_status: 'pending_report',
        created_at: '',
      },
    ];

    const snap = computeShiftMetrics(shift, orders, []);
    expect(snap.cash_sales).toBe(55);
    expect(snap.card_sales).toBe(60);
    expect(snap.expected_cash).toBe(325); // 250 + 55 + 50 - 30
  });

  it('computes net profit without double-counting purchases and separates operating cashflow', () => {
    const orders: Order[] = [
      {
        id: 'o-1',
        client_event_id: '1',
        tenant_id: 't-1',
        branch_id: 'b-1',
        shift_id: 's-1',
        invoice_number: 'INV-1',
        pager_number: '101',
        source: 'POS',
        order_type: 'takeaway',
        table_number: '',
        customer_name: '',
        customer_phone: '',
        notes: '',
        items: [{ cart_key: 'p1', product_id: 'p1', name_ar: 'قهوة', name_en: 'Coffee', emoji: '☕', qty: 10, unit_price: 20, unit_cost: 5, modifiers: [], removals: [], item_note: '' }],
        subtotal: 200,
        discount_amount: 0,
        coupon_code: null,
        vat_amount: 30,
        total: 230,
        total_cost: 50,
        payment_method: 'card',
        cash_paid: 0,
        card_paid: 230,
        cash_received: 0,
        cash_change: 0,
        cashier_staff_id: 'stf-1',
        cashier_name: 'أحمد',
        zatca_icv: null,
        zatca_uuid: null,
        zatca_hash: null,
        zatca_pih: null,
        zatca_status: 'pending_report',
        created_at: '',
      },
    ];
    const purchases: Purchase[] = [
      {
        id: 'pur-1',
        client_event_id: '2',
        tenant_id: 't-1',
        branch_id: 'b-1',
        reference_number: 'PUR-1',
        purchase_date: '2026-11-29',
        supplier_id: null,
        supplier_name: 'مورد',
        category: 'مواد خام',
        vat_mode: 'exclusive',
        vat_rate: 15,
        items: [],
        subtotal: 100,
        vat_amount: 15,
        total: 115,
        paid_amount: 60,
        remaining_amount: 55,
        payment_status: 'partial',
        payments: [{ id: 'p1', date: '2026-11-29', amount: 60, method: 'cash', note: '' }],
        notes: '',
        created_at: '',
      },
    ];
    const kpis = computeManagementKpis({
      orders,
      creditNotes: [],
      expenses: [{ id: 'e1', client_event_id: '3', tenant_id: 't-1', branch_id: 'b-1', title: 'كهرباء', category: 'مرافق', amount: 25, expense_date: '2026-11-29', notes: '', created_at: '' }],
      purchasesInPeriod: purchases,
    });
    expect(kpis.netSalesExVat).toBe(200);
    expect(kpis.totalCogs).toBe(50);
    expect(kpis.netProfit).toBe(125); // 200 - 50 - 25
    expect(kpis.netVatDue).toBe(15); // 30 output - 15 input
    expect(kpis.netOperatingCashflow).toBe(145); // 230 - 60 - 25
  });

  it('computes BOM recipe cost and max producible portions', () => {
    const mats: RawMaterial[] = [
      { id: 'm1', tenant_id: 't1', branch_id: 'b1', name: 'لحم', category: 'لحوم', unit: 'جم', current_stock: 1000, min_threshold: 200, unit_cost: 0.05, updated_at: '' },
      { id: 'm2', tenant_id: 't1', branch_id: 'b1', name: 'خبز', category: 'مخبوزات', unit: 'حبة', current_stock: 12, min_threshold: 5, unit_cost: 1.5, updated_at: '' },
    ];
    const recipe = [
      { material_id: 'm1', qty_per_unit: 150 },
      { material_id: 'm2', qty_per_unit: 1 },
    ];
    expect(calculateRecipeBomCost(recipe, mats)).toBe(9); // 150*0.05 + 1.5
    expect(calculateMaxProduciblePortions(recipe, mats)).toBe(6); // floor(1000/150) = 6
  });
});

describe('mathEngine — ZATCA Phase 1 TLV & Phase 2 XML/PIH Chain', () => {
  it('encodes and decodes UTF-8 Arabic seller names in ZATCA TLV Base64', () => {
    const b64 = generateZatcaTlvBase64(
      'مطعم ومقهى الأصالة',
      '310123456700003',
      '2026-11-29T08:00:00Z',
      115,
      15
    );
    const decoded = decodeZatcaTlvBase64(b64);
    expect(decoded[1]).toBe('مطعم ومقهى الأصالة');
    expect(decoded[2]).toBe('310123456700003');
    expect(decoded[3]).toBe('2026-11-29T08:00:00Z');
    expect(decoded[4]).toBe('115.00');
    expect(decoded[5]).toBe('15.00');
  });

  it('builds UBL 2.1 XML and verifies intact & tampered PIH chains', async () => {
    const tenant = {
      name_ar: 'مطعم الأصالة',
      vat_number: '310123456700003',
      cr_number: '1010456789',
      address: 'الرياض',
      currency_code: 'SAR' as const,
      zatca_config: {
        env: 'sandbox' as const,
        icv: 0,
        last_pih: ZATCA_GENESIS_PIH,
        street: 'طريق الملك',
        building: '1234',
        district: 'الريان',
        city: 'بريدة',
        postal_code: '52379',
        proxy_url: '',
      },
    };
    const xml1 = buildZatcaUbl21Xml({
      docNumber: 'INV-1001',
      createdAt: '2026-11-29T08:00:00Z',
      total: 115,
      vatAmount: 15,
      items: [{ name_ar: 'برجر', qty: 2, unit_price: 50 }],
      typeCode: '388',
      uuid: '11111111-1111-4111-8111-111111111111',
      icv: 1,
      pih: ZATCA_GENESIS_PIH,
      tenant,
    });
    expect(xml1).toContain('<cbc:InvoiceTypeCode name="0200000">388</cbc:InvoiceTypeCode>');
    expect(xml1).toContain('<cbc:ID>INV-1001</cbc:ID>');

    const h1 = await computeSha256Base64(xml1);
    const h2 = await computeSha256Base64(xml1 + ' ');
    const intact = verifyZatcaHashChain([
      { number: 'INV-1001', zatca_icv: 1, zatca_pih: ZATCA_GENESIS_PIH, zatca_hash: h1 },
      { number: 'INV-1002', zatca_icv: 2, zatca_pih: h1, zatca_hash: h2 },
    ]);
    expect(intact).toEqual({ valid: true, count: 2 });

    const broken = verifyZatcaHashChain([
      { number: 'INV-1001', zatca_icv: 1, zatca_pih: ZATCA_GENESIS_PIH, zatca_hash: h1 },
      { number: 'INV-1002', zatca_icv: 2, zatca_pih: 'TAMPERED_PIH', zatca_hash: h2 },
    ]);
    expect(broken.valid).toBe(false);
    expect(broken.brokenAtIcv).toBe(2);
    expect(getDefaultMenuDesignConfig().layout).toBe('cards');
    expect(getDefaultQRDesign().cardTheme).toBe('royal_brand');
  });
});
