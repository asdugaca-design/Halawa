import {
  APP_CHANNEL_PREFIX,
  CURRENCY_MAP,
  ZATCA_GENESIS_PIH,
  type CurrencyCode,
  type CurrencyInfo,
  type VatMode,
} from '../contracts/constants';
import { bytesToBase64, sha256Bytes } from './crypto';
import { normalizeTaxDigits } from './saudiCompliance';
import type {
  CreditNote,
  CreditNoteItem,
  CustomerPayment,
  Order,
  OrderItem,
  ProductRecipe,
  Purchase,
  RawMaterial,
  Shift,
  ShiftSnapshot,
  Expense,
  Tenant,
  Branch,
  WasteLog,
} from '../contracts/types';

/**
 * Pure Financial, Tax, BOM, Shift, Accounting, and ZATCA Calculation Engine.
 * Single source of truth imported across POS, KDS, Management, Shifts, and QR Menu.
 */

export function getCurrencyInfo(code?: CurrencyCode | string, symbolFallback?: string): CurrencyInfo {
  if (code && code in CURRENCY_MAP) {
    return CURRENCY_MAP[code as CurrencyCode];
  }
  if (symbolFallback) {
    const sym = String(symbolFallback).trim();
    const match = Object.values(CURRENCY_MAP).find(
      (c) => c.symbol === sym || c.code === sym.toUpperCase()
    );
    if (match) return match;
  }
  return CURRENCY_MAP.SAR;
}

/**
 * Epsilon-safe currency rounding avoiding IEEE-754 floating-point drift (e.g. 0.1 + 0.2, 35.855 -> 35.86).
 */
export function roundMoney(val: number | string | null | undefined, decimals = 2): number {
  const num = Number(val);
  if (!Number.isFinite(num)) return 0;
  const safeDecimals = Math.max(0, Math.min(4, Math.floor(decimals)));
  const factor = Math.pow(10, safeDecimals);
  const sign = num < 0 ? -1 : 1;
  const absNum = Math.abs(num);
  const str = String(absNum);
  const shifted =
    str.includes('e') || str.includes('E')
      ? absNum * factor
      : Number(`${str}e${safeDecimals}`);
  const rounded = (sign * Math.round(shifted + 1e-12)) / factor;
  return rounded === 0 ? 0 : rounded;
}

/** Non-negative item quantity at gram precision: items sold by weight carry fractions (0.750 kg). */
export function normalizeQty(val: number | string | null | undefined): number {
  return Math.max(0, roundMoney(val, 3));
}

export function formatAmountNumber(
  amount: number | string | null | undefined,
  currencyCode: CurrencyCode | string = 'SAR',
  decimalsOverride?: number
): string {
  const info = getCurrencyInfo(currencyCode);
  const decimals = decimalsOverride ?? info.decimals;
  const rounded = roundMoney(amount, decimals);
  if (decimals === 0) {
    return Math.round(rounded).toLocaleString('en-US');
  }
  return rounded.toFixed(decimals);
}

export function formatMoney(
  amount: number | string | null | undefined,
  currencyCode: CurrencyCode | string = 'SAR',
  symbolOverride?: string,
  decimalsOverride?: number
): string {
  const info = getCurrencyInfo(currencyCode, symbolOverride);
  const symbol = (symbolOverride || info.symbol).trim();
  return `${formatAmountNumber(amount, info.code, decimalsOverride ?? info.decimals)} ${symbol}`;
}

export interface TaxBreakdown {
  baseAmount: number;
  vatAmount: number;
  grandTotal: number;
}

export function calculateTaxBreakdown(
  netSubtotalAfterDiscount: number,
  vatMode: VatMode,
  vatRate: number,
  decimals = 2
): TaxBreakdown {
  const amount = roundMoney(Math.max(0, Number(netSubtotalAfterDiscount) || 0), decimals);
  const rate = Math.max(0, Number(vatRate) || 0);

  if (vatMode === 'none' || rate <= 0) {
    return {
      baseAmount: amount,
      vatAmount: 0,
      grandTotal: amount,
    };
  }

  if (vatMode === 'inclusive') {
    const baseAmount = roundMoney(amount / (1 + rate / 100), decimals);
    const vatAmount = roundMoney(amount - baseAmount, decimals);
    return {
      baseAmount,
      vatAmount,
      grandTotal: amount,
    };
  }

  // exclusive
  const vatAmount = roundMoney(amount * (rate / 100), decimals);
  return {
    baseAmount: amount,
    vatAmount,
    grandTotal: roundMoney(amount + vatAmount, decimals),
  };
}

export interface ComputedOrderTotals {
  rawSubtotal: number;
  manualDiscount: number;
  couponDiscount: number;
  loyaltyDiscount: number;
  totalDiscount: number;
  afterDiscount: number;
  baseAmount: number;
  vatAmount: number;
  grandTotal: number;
  totalCost: number;
  netProfit: number;
}

export function computeEffectiveManualDiscount(
  rawSubtotal: number,
  discountMode: 'fixed' | 'percent',
  discountValue: number,
  decimals = 2
): number {
  const sub = Math.max(0, Number(rawSubtotal) || 0);
  const val = Math.max(0, Number(discountValue) || 0);
  if (discountMode === 'percent') {
    const pct = Math.min(100, val);
    return roundMoney(sub * (pct / 100), decimals);
  }
  return roundMoney(Math.min(sub, val), decimals);
}

export function computeCouponDiscountAmount(
  coupon: { type: 'percent' | 'fixed'; value: number; min_order: number } | null | undefined,
  subtotal: number,
  decimals = 2
): number {
  if (!coupon) return 0;
  const sub = Math.max(0, Number(subtotal) || 0);
  if (sub < (Number(coupon.min_order) || 0)) return 0;
  if (coupon.type === 'percent') {
    return roundMoney(sub * (Math.min(100, Math.max(0, coupon.value)) / 100), decimals);
  }
  return roundMoney(Math.min(sub, Math.max(0, coupon.value)), decimals);
}

export function computeOrderTotals(params: {
  items: Array<{ qty: number; unit_price: number; unit_cost: number }>;
  discountMode?: 'fixed' | 'percent';
  discountValue?: number;
  couponDiscount?: number;
  loyaltyDiscount?: number;
  vatMode: VatMode;
  vatRate: number;
  decimals?: number;
}): ComputedOrderTotals {
  const decimals = params.decimals ?? 2;
  const rawSubtotal = roundMoney(
    params.items.reduce(
      (sum, item) => sum + roundMoney((Number(item.unit_price) || 0) * (Number(item.qty) || 0), decimals),
      0
    ),
    decimals
  );

  const manualDiscount = computeEffectiveManualDiscount(
    rawSubtotal,
    params.discountMode ?? 'fixed',
    params.discountValue ?? 0,
    decimals
  );
  const couponDiscount = roundMoney(Math.max(0, params.couponDiscount ?? 0), decimals);
  const loyaltyDiscount = roundMoney(Math.max(0, params.loyaltyDiscount ?? 0), decimals);

  const totalDiscount = roundMoney(
    Math.min(rawSubtotal, manualDiscount + couponDiscount + loyaltyDiscount),
    decimals
  );
  const afterDiscount = Math.max(0, roundMoney(rawSubtotal - totalDiscount, decimals));
  const tax = calculateTaxBreakdown(afterDiscount, params.vatMode, params.vatRate, decimals);

  const totalCost = roundMoney(
    params.items.reduce(
      (sum, item) => sum + roundMoney((Number(item.unit_cost) || 0) * (Number(item.qty) || 0), decimals),
      0
    ),
    decimals
  );
  const netProfit = roundMoney(tax.baseAmount - totalCost, decimals);

  return {
    rawSubtotal,
    manualDiscount,
    couponDiscount,
    loyaltyDiscount,
    totalDiscount,
    afterDiscount,
    baseAmount: tax.baseAmount,
    vatAmount: tax.vatAmount,
    grandTotal: tax.grandTotal,
    totalCost,
    netProfit,
  };
}

export function computeSplitPayment(
  grandTotal: number,
  editedAmount: number,
  editedSide: 'cash' | 'card',
  decimals = 2
): { cashPaid: number; cardPaid: number } {
  const total = roundMoney(Math.max(0, grandTotal), decimals);
  const clamped = roundMoney(Math.min(total, Math.max(0, Number(editedAmount) || 0)), decimals);
  if (editedSide === 'cash') {
    return { cashPaid: clamped, cardPaid: roundMoney(Math.max(0, total - clamped), decimals) };
  }
  return { cashPaid: roundMoney(Math.max(0, total - clamped), decimals), cardPaid: clamped };
}

export function computeCashChange(grandTotal: number, cashReceived: number, decimals = 2): number {
  const total = roundMoney(Math.max(0, grandTotal), decimals);
  const received = roundMoney(Math.max(0, cashReceived), decimals);
  if (received <= 0 || received <= total) return 0;
  return roundMoney(received - total, decimals);
}

export interface OrderReturnSummary {
  returnedAmount: number;
  returnedQtyByKey: Record<string, number>;
  isFullyReturned: boolean;
}

export function getOrderItemKey(item: Pick<OrderItem, 'cart_key' | 'product_id'>, idx: number): string {
  return item.cart_key || `${item.product_id}_${idx}`;
}

export function getOrderReturnSummary(
  order: Pick<Order, 'id' | 'items'> | undefined,
  creditNotes: CreditNote[],
  decimals = 2
): OrderReturnSummary {
  if (!order) {
    return { returnedAmount: 0, returnedQtyByKey: {}, isFullyReturned: false };
  }
  const matching = creditNotes.filter((r) => r.original_order_id === order.id);
  const returnedQtyByKey: Record<string, number> = {};
  let returnedAmount = 0;

  for (const note of matching) {
    returnedAmount = roundMoney(returnedAmount + (Number(note.total) || 0), decimals);
    (note.items || []).forEach((item, idx) => {
      const key = item.item_key || `${item.product_id}_${idx}`;
      returnedQtyByKey[key] = (returnedQtyByKey[key] || 0) + (Number(item.qty) || 0);
    });
  }

  let totalOrigQty = 0;
  let totalRetQty = 0;
  (order.items || []).forEach((item, idx) => {
    const key = getOrderItemKey(item, idx);
    totalOrigQty += Number(item.qty) || 0;
    const matchedRet =
      returnedQtyByKey[key] ??
      (item.cart_key ? 0 : returnedQtyByKey[item.product_id] ?? 0);
    totalRetQty += matchedRet;
  });

  return {
    returnedAmount,
    returnedQtyByKey,
    isFullyReturned: totalOrigQty > 0 && normalizeQty(totalRetQty) >= normalizeQty(totalOrigQty),
  };
}

export interface DraftReturnRow {
  item_key: string;
  product_id: string;
  name_ar: string;
  name_en: string;
  emoji: string;
  unit_price: number;
  unit_cost: number;
  max_qty: number;
  return_qty: number;
}

export function computeReturnTotalsForOrder(
  order: Pick<Order, 'subtotal' | 'discount_amount' | 'vat_amount' | 'total'> & {
    id?: string;
    vat_mode?: VatMode;
  },
  draftItems: Array<Pick<DraftReturnRow, 'unit_price' | 'unit_cost' | 'return_qty' | 'max_qty'>>,
  decimals = 2,
  existingCreditNotes?: Array<
    Pick<CreditNote, 'original_order_id' | 'subtotal' | 'discount_share' | 'vat_amount' | 'total'>
  >
): {
  returnedSubtotal: number;
  discountShare: number;
  vatAmount: number;
  totalRefund: number;
  totalCost: number;
} {
  const safeQty = (r: Pick<DraftReturnRow, 'return_qty' | 'max_qty'>) =>
    Math.min(normalizeQty(r.max_qty), normalizeQty(r.return_qty));

  const returnedSubtotal = roundMoney(
    draftItems.reduce((sum, r) => sum + roundMoney(r.unit_price * safeQty(r), decimals), 0),
    decimals
  );

  const origSub = Number(order.subtotal) || 0;
  const origDisc = Number(order.discount_amount) || 0;
  const discountRatio = origSub > 0 ? origDisc / origSub : 0;
  let discountShare = roundMoney(returnedSubtotal * discountRatio, decimals);
  const afterDiscount = Math.max(0, roundMoney(returnedSubtotal - discountShare, decimals));

  const origAfterDisc = Math.max(0, roundMoney(origSub - origDisc, decimals));
  const origVat = Number(order.vat_amount) || 0;
  const origTotal = Number(order.total) || 0;

  let vatAmount = 0;
  let totalRefund = afterDiscount;

  if (origVat > 0 && origAfterDisc > 0) {
    // Prefer explicit order.vat_mode; fallback to nearest-total distance comparison
    const isInclusive = order.vat_mode
      ? order.vat_mode === 'inclusive'
      : Math.abs(origTotal - origAfterDisc) < Math.abs(origTotal - (origAfterDisc + origVat));
    if (isInclusive && origTotal > 0) {
      vatAmount = roundMoney(afterDiscount * (origVat / origTotal), decimals);
      totalRefund = afterDiscount;
    } else if (!isInclusive) {
      vatAmount = roundMoney(afterDiscount * (origVat / origAfterDisc), decimals);
      totalRefund = roundMoney(afterDiscount + vatAmount, decimals);
    }
  }

  // Cap multi-step partial returns so cumulative refunds never exceed the original order
  if (existingCreditNotes && existingCreditNotes.length > 0) {
    const prior = order.id
      ? existingCreditNotes.filter((r) => r.original_order_id === order.id)
      : existingCreditNotes;
    if (prior.length > 0) {
      const prevSub = roundMoney(
        prior.reduce((s, r) => s + (Number(r.subtotal) || 0), 0),
        decimals
      );
      const prevDisc = roundMoney(
        prior.reduce((s, r) => s + (Number(r.discount_share) || 0), 0),
        decimals
      );
      const prevVat = roundMoney(
        prior.reduce((s, r) => s + (Number(r.vat_amount) || 0), 0),
        decimals
      );
      const prevTotal = roundMoney(
        prior.reduce((s, r) => s + (Number(r.total) || 0), 0),
        decimals
      );

      const remSub = roundMoney(Math.max(0, origSub - prevSub), decimals);
      const remDisc = roundMoney(Math.max(0, origDisc - prevDisc), decimals);
      const remVat = roundMoney(Math.max(0, origVat - prevVat), decimals);
      const remTotal = roundMoney(Math.max(0, origTotal - prevTotal), decimals);

      const isFinalFullRemaining =
        returnedSubtotal > 0 &&
        draftItems.length > 0 &&
        draftItems.every((r) => safeQty(r) === normalizeQty(r.max_qty)) &&
        Math.abs(returnedSubtotal - remSub) <= Math.pow(10, -decimals);

      if (isFinalFullRemaining) {
        discountShare = remDisc;
        vatAmount = remVat;
        totalRefund = remTotal;
      } else {
        discountShare = Math.min(discountShare, remDisc);
        vatAmount = Math.min(vatAmount, remVat);
        totalRefund = Math.min(totalRefund, remTotal);
      }
    }
  }

  const totalCost = roundMoney(
    draftItems.reduce((sum, r) => sum + roundMoney(r.unit_cost * safeQty(r), decimals), 0),
    decimals
  );

  return {
    returnedSubtotal,
    discountShare,
    vatAmount,
    totalRefund,
    totalCost,
  };
}

export function buildCreditNoteItemsFromDraft(draftItems: DraftReturnRow[]): CreditNoteItem[] {
  return draftItems
    .filter((r) => normalizeQty(r.return_qty) > 0)
    .map((r) => ({
      item_key: r.item_key,
      product_id: r.product_id,
      name_ar: r.name_ar,
      name_en: r.name_en,
      emoji: r.emoji,
      qty: Math.min(normalizeQty(r.max_qty), normalizeQty(r.return_qty)),
      unit_price: r.unit_price,
      unit_cost: r.unit_cost,
    }));
}

export function getOrderCreditPortion(order: Order, decimals = 2): number {
  if (typeof order.credit_amount === 'number' && Number.isFinite(order.credit_amount)) {
    return roundMoney(Math.max(0, order.credit_amount), decimals);
  }
  if (order.payment_method === 'credit') {
    const paid = roundMoney((Number(order.cash_paid) || 0) + (Number(order.card_paid) || 0), decimals);
    return roundMoney(Math.max(0, (Number(order.total) || 0) - paid), decimals);
  }
  return 0;
}

/** Returns on credit invoices cancel the customer's debt first; only the rest is money handed back. */
export function refundCashByNote(orders: Order[], creditNotes: CreditNote[], dec = 2): Map<string, number> {
  const debtLeft = new Map<string, number>();
  for (const o of orders) {
    const credit = getOrderCreditPortion(o, dec);
    if (credit > 0) debtLeft.set(o.id, credit);
  }
  const out = new Map<string, number>();
  for (const cn of [...creditNotes].sort((a, b) => a.created_at.localeCompare(b.created_at))) {
    const total = Math.max(0, Number(cn.total) || 0);
    const left = debtLeft.get(cn.original_order_id) || 0;
    const cancelled = Math.min(left, total);
    if (cancelled > 0) debtLeft.set(cn.original_order_id, roundMoney(left - cancelled, dec));
    out.set(cn.id, roundMoney(total - cancelled, dec));
  }
  return out;
}

export function computeShiftMetrics(
  shift: Shift,
  orders: Order[],
  creditNotes: CreditNote[],
  decimals = 2,
  customerPayments: CustomerPayment[] = []
): ShiftSnapshot {
  if (shift.status === 'closed' && shift.z_snapshot) {
    return shift.z_snapshot;
  }

  const shiftOrders = orders.filter((o) => o.shift_id === shift.id);
  const shiftReturns = creditNotes.filter((r) => r.shift_id === shift.id);
  const shiftPayments = customerPayments.filter((p) => p.shift_id === shift.id);

  let cashSales = 0;
  let cardSales = 0;
  let appSales = 0;
  let creditSales = 0;
  let totalVatCollected = 0;
  let totalDiscounts = 0;
  let totalSalesWithVat = 0;

  for (const o of shiftOrders) {
    const tot = Number(o.total) || 0;
    totalSalesWithVat = roundMoney(totalSalesWithVat + tot, decimals);
    totalVatCollected = roundMoney(totalVatCollected + (Number(o.vat_amount) || 0), decimals);
    totalDiscounts = roundMoney(totalDiscounts + (Number(o.discount_amount) || 0), decimals);
    if (o.payment_method === 'credit') {
      const cPaid = roundMoney(Math.max(0, Number(o.cash_paid) || 0), decimals);
      const kPaid = roundMoney(Math.max(0, Number(o.card_paid) || 0), decimals);
      const cred =
        typeof o.credit_amount === 'number'
          ? roundMoney(Math.max(0, o.credit_amount), decimals)
          : roundMoney(Math.max(0, tot - cPaid - kPaid), decimals);
      cashSales = roundMoney(cashSales + cPaid, decimals);
      cardSales = roundMoney(cardSales + kPaid, decimals);
      creditSales = roundMoney(creditSales + cred, decimals);
    } else if (o.payment_method === 'split') {
      cashSales = roundMoney(cashSales + (Number(o.cash_paid) || 0), decimals);
      cardSales = roundMoney(cardSales + (Number(o.card_paid) || 0), decimals);
    } else if (o.payment_method === 'cash') {
      cashSales = roundMoney(cashSales + tot, decimals);
    } else {
      cardSales = roundMoney(cardSales + tot, decimals);
      if (o.sale_info?.channel?.startsWith(APP_CHANNEL_PREFIX)) appSales = roundMoney(appSales + tot, decimals);
    }
  }

  let creditCashCollections = 0;
  let creditCardCollections = 0;
  for (const pay of shiftPayments) {
    const amt = roundMoney(Math.max(0, Number(pay.amount) || 0), decimals);
    if (pay.method === 'cash') {
      creditCashCollections = roundMoney(creditCashCollections + amt, decimals);
    } else {
      creditCardCollections = roundMoney(creditCardCollections + amt, decimals);
    }
  }

  let cashRefunds = 0;
  let cardRefunds = 0;
  let creditRefunds = 0;
  let totalRefundVat = 0;
  const handedBackByNote = refundCashByNote(orders, creditNotes, decimals);
  for (const r of shiftReturns) {
    const tot = Number(r.total) || 0;
    totalRefundVat = roundMoney(totalRefundVat + (Number(r.vat_amount) || 0), decimals);
    const handedBack = handedBackByNote.get(r.id) ?? tot;
    creditRefunds = roundMoney(creditRefunds + tot - handedBack, decimals);
    if (r.refund_method === 'cash') cashRefunds = roundMoney(cashRefunds + handedBack, decimals);
    else cardRefunds = roundMoney(cardRefunds + handedBack, decimals);
  }

  let totalCashIn = 0;
  let totalCashOut = 0;
  for (const m of shift.cash_movements || []) {
    if (m.type === 'in') totalCashIn = roundMoney(totalCashIn + (Number(m.amount) || 0), decimals);
    else totalCashOut = roundMoney(totalCashOut + (Number(m.amount) || 0), decimals);
  }

  const openingCash = roundMoney(shift.opening_cash, decimals);
  const expectedCash = roundMoney(
    openingCash + cashSales + creditCashCollections + totalCashIn - cashRefunds - totalCashOut,
    decimals
  );

  return {
    orders_count: shiftOrders.length,
    returns_count: shiftReturns.length,
    opening_cash: openingCash,
    cash_sales: cashSales,
    card_sales: cardSales,
    ...(appSales > 0 ? { app_sales: appSales } : {}),
    credit_sales: creditSales,
    credit_cash_collections: creditCashCollections,
    credit_card_collections: creditCardCollections,
    total_sales_with_vat: totalSalesWithVat,
    net_sales_with_vat: roundMoney(totalSalesWithVat - cashRefunds - cardRefunds - creditRefunds, decimals),
    total_vat_collected: roundMoney(totalVatCollected - totalRefundVat, decimals),
    total_discounts: totalDiscounts,
    cash_refunds: cashRefunds,
    card_refunds: cardRefunds,
    credit_refunds: creditRefunds,
    total_cash_in: totalCashIn,
    total_cash_out: totalCashOut,
    expected_cash: expectedCash,
  };
}

export interface ManagementKpis {
  netSalesExVat: number;
  grossCollectionsWithVat: number;
  outputVat: number;
  inputVat: number;
  netVatDue: number;
  totalCogs: number;
  grossProductProfit: number;
  totalExpenses: number;
  netProfit: number;
  profitMarginPct: number;
  foodCostPct: number;
  expensePct: number;
  totalPiecesSold: number;
  avgTicketWithVat: number;
  totalReturnsWithVat: number;
  periodPurchasesTotal: number;
  periodPurchasesPaid: number;
  periodPurchasesRemaining: number;
  actualPurchaseCashOut: number;
  netOperatingCashflow: number;
}

export function computeManagementKpis(params: {
  orders: Order[];
  creditNotes: CreditNote[];
  expenses: Expense[];
  wasteLogs?: WasteLog[];
  purchasesInPeriod: Purchase[];
  allPurchasesForCashflow?: Purchase[];
  isDateInPeriod?: (dateStr: string) => boolean;
  decimals?: number;
}): ManagementKpis {
  const decimals = params.decimals ?? 2;

  let netSalesExVat = 0;
  let grossCollectionsWithVat = 0;
  let outputVat = 0;
  let totalCogs = 0;
  let totalPiecesSold = 0;

  for (const ord of params.orders) {
    const ordTotal = Number(ord.total) || 0;
    const ordVat = Number(ord.vat_amount) || 0;
    const ordNet = Math.max(0, roundMoney(ordTotal - ordVat, decimals));
    netSalesExVat = roundMoney(netSalesExVat + ordNet, decimals);
    grossCollectionsWithVat = roundMoney(grossCollectionsWithVat + ordTotal, decimals);
    outputVat = roundMoney(outputVat + ordVat, decimals);
    totalCogs = roundMoney(totalCogs + (Number(ord.total_cost) || 0), decimals);
    for (const item of ord.items || []) {
      totalPiecesSold += Number(item.qty) || 0;
    }
  }

  let totalReturnsWithVat = 0;
  for (const ret of params.creditNotes) {
    const retTotal = Number(ret.total) || 0;
    const retVat = Number(ret.vat_amount) || 0;
    const retNet = Math.max(0, roundMoney(retTotal - retVat, decimals));
    totalReturnsWithVat = roundMoney(totalReturnsWithVat + retTotal, decimals);
    netSalesExVat = roundMoney(netSalesExVat - retNet, decimals);
    grossCollectionsWithVat = roundMoney(grossCollectionsWithVat - retTotal, decimals);
    outputVat = roundMoney(outputVat - retVat, decimals);
    // Only reverse COGS when returned items are actually restocked (preserve undefined for legacy/mock records)
    if (ret.restock_bom !== false) {
      totalCogs = roundMoney(totalCogs - (Number(ret.total_cost) || 0), decimals);
    }
    for (const item of ret.items || []) {
      totalPiecesSold -= Number(item.qty) || 0;
    }
  }

  const totalExpenses = roundMoney(
    params.expenses.reduce((s, e) => s + (Number(e.amount) || 0), 0),
    decimals
  );
  const totalWasteCost = roundMoney(
    (params.wasteLogs || []).reduce((s, w) => s + (Number(w.total_cost) || 0), 0),
    decimals
  );
  const grossProductProfit = roundMoney(netSalesExVat - totalCogs, decimals);
  const netProfit = roundMoney(grossProductProfit - totalExpenses - totalWasteCost, decimals);

  const profitMarginPct = netSalesExVat > 0 ? Math.round((netProfit / netSalesExVat) * 100) : 0;
  const foodCostPct = netSalesExVat > 0 ? Math.round((totalCogs / netSalesExVat) * 100) : 0;
  const expensePct = netSalesExVat > 0 ? Math.round((totalExpenses / netSalesExVat) * 100) : 0;
  const avgTicketWithVat =
    params.orders.length > 0
      ? roundMoney(Math.max(0, grossCollectionsWithVat) / params.orders.length, decimals)
      : 0;

  const periodPurchasesTotal = roundMoney(
    params.purchasesInPeriod.reduce((s, p) => s + (Number(p.total) || 0), 0),
    decimals
  );
  const periodPurchasesPaid = roundMoney(
    params.purchasesInPeriod.reduce((s, p) => s + (Number(p.paid_amount) || 0), 0),
    decimals
  );
  const periodPurchasesRemaining = roundMoney(
    params.purchasesInPeriod.reduce((s, p) => s + (Number(p.remaining_amount) || 0), 0),
    decimals
  );
  const inputVat = roundMoney(
    params.purchasesInPeriod.reduce((s, p) => s + (Number(p.vat_amount) || 0), 0),
    decimals
  );
  const netVatDue = roundMoney(outputVat - inputVat, decimals);

  const cashflowSource = params.allPurchasesForCashflow ?? params.purchasesInPeriod;
  let actualPurchaseCashOut = 0;
  for (const pur of cashflowSource) {
    for (const pay of pur.payments || []) {
      if (!params.isDateInPeriod || params.isDateInPeriod(pay.date)) {
        actualPurchaseCashOut = roundMoney(actualPurchaseCashOut + (Number(pay.amount) || 0), decimals);
      }
    }
  }

  const netOperatingCashflow = roundMoney(
    grossCollectionsWithVat - actualPurchaseCashOut - totalExpenses,
    decimals
  );

  return {
    netSalesExVat,
    grossCollectionsWithVat,
    outputVat,
    inputVat,
    netVatDue,
    totalCogs,
    grossProductProfit,
    totalExpenses,
    netProfit,
    profitMarginPct,
    foodCostPct,
    expensePct,
    totalPiecesSold,
    avgTicketWithVat,
    totalReturnsWithVat,
    periodPurchasesTotal,
    periodPurchasesPaid,
    periodPurchasesRemaining,
    actualPurchaseCashOut,
    netOperatingCashflow,
  };
}

export function calculateRecipeBomCost(
  recipe: Array<Pick<ProductRecipe, 'material_id' | 'qty_per_unit'>>,
  materials: RawMaterial[],
  decimals = 2
): number {
  const sum = recipe.reduce((acc, ing) => {
    const mat = materials.find((m) => m.id === ing.material_id);
    if (!mat) return acc;
    return acc + (Number(ing.qty_per_unit) || 0) * (Number(mat.unit_cost) || 0);
  }, 0);
  return roundMoney(sum, decimals);
}

export function calculateMaxProduciblePortions(
  recipe: Array<Pick<ProductRecipe, 'material_id' | 'qty_per_unit'>>,
  materials: RawMaterial[]
): number | null {
  if (!Array.isArray(recipe) || recipe.length === 0) return null;
  let minPortions = Infinity;
  for (const ing of recipe) {
    const mat = materials.find((m) => m.id === ing.material_id);
    const need = Number(ing.qty_per_unit) || 0;
    if (!mat || need <= 0) continue;
    const possible = Math.max(
      0,
      Math.floor(Math.max(0, Number(mat.current_stock) || 0) / need + 1e-9)
    );
    if (possible < minPortions) minPortions = possible;
  }
  return minPortions === Infinity ? null : minPortions;
}

/**
 * Real ZATCA Phase 1 TLV (Tag-Length-Value) UTF-8 Base64 Generator.
 * Supports Arabic & multi-byte UTF-8 seller names cleanly.
 */
export function generateZatcaTlvBase64(
  sellerName: string,
  vatNumber: string,
  isoTimestamp: string,
  totalWithVat: number,
  vatAmount: number,
  decimals = 2
): string {
  const safeDec = Math.max(2, Math.min(3, Math.floor(decimals)));
  const encoder = new TextEncoder();
  const fields: Array<[number, string]> = [
    [1, String(sellerName || 'Store')],
    [2, String(vatNumber || '')],
    [3, String(isoTimestamp || new Date().toISOString())],
    [4, roundMoney(totalWithVat, safeDec).toFixed(safeDec)],
    [5, roundMoney(vatAmount, safeDec).toFixed(safeDec)],
  ];

  const chunks: Uint8Array[] = [];
  let totalLen = 0;

  for (const [tag, val] of fields) {
    const valBytes = encoder.encode(val);
    let len = Math.min(255, valBytes.length);
    // Avoid splitting a multi-byte UTF-8 character (e.g. Arabic) across the 255-byte TLV boundary
    if (len < valBytes.length) {
      while (len > 0 && (valBytes[len] & 0xc0) === 0x80) {
        len -= 1;
      }
    }
    const chunk = new Uint8Array(2 + len);
    chunk[0] = tag;
    chunk[1] = len;
    chunk.set(valBytes.subarray(0, len), 2);
    chunks.push(chunk);
    totalLen += chunk.length;
  }

  const combined = new Uint8Array(totalLen);
  let offset = 0;
  for (const c of chunks) {
    combined.set(c, offset);
    offset += c.length;
  }

  let binary = '';
  for (let i = 0; i < combined.length; i++) {
    binary += String.fromCharCode(combined[i]);
  }
  return btoa(binary);
}

export function decodeZatcaTlvBase64(base64: string): Record<number, string> {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const decoder = new TextDecoder();
  const result: Record<number, string> = {};
  let idx = 0;
  while (idx + 2 <= bytes.length) {
    const tag = bytes[idx];
    const len = bytes[idx + 1];
    const end = Math.min(bytes.length, idx + 2 + len);
    result[tag] = decoder.decode(bytes.subarray(idx + 2, end));
    idx = end;
  }
  return result;
}

export function escapeXml(str: string): string {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export async function computeSha256Base64(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(String(text || ''));
  const digest = await sha256Bytes(bytes);
  return bytesToBase64(digest);
}

export function buildZatcaUbl21Xml(params: {
  docNumber: string;
  originalInvoiceNumber?: string;
  createdAt: string;
  total: number;
  vatAmount: number;
  items: Array<{ name_ar: string; qty: number; unit_price: number }>;
  typeCode: '388' | '381';
  uuid: string;
  icv: number;
  pih: string;
  tenant: Pick<
    Tenant,
    'name_ar' | 'vat_number' | 'cr_number' | 'address' | 'currency_code' | 'zatca_config'
  > & { vat_mode?: VatMode; vat_rate?: number };
  branch?: Pick<Branch, 'name' | 'address'> | null;
  vatMode?: VatMode;
  vatRate?: number;
  discountAmount?: number;
  creditNoteReason?: string;
  paymentMethod?: 'cash' | 'card' | 'split';
}): string {
  const { tenant, typeCode, uuid, icv, pih } = params;
  const curr = getCurrencyInfo(tenant.currency_code);
  const currencyCode = curr.code;
  const countryCode = curr.countryCode;
  const decimals = Math.max(2, curr.decimals);
  const parsedTs = new Date(params.createdAt || Date.now());
  const ts = Number.isNaN(parsedTs.getTime()) ? new Date() : parsedTs;
  const issueDate = ts.toISOString().split('T')[0];
  const issueTime = ts.toISOString().split('T')[1].slice(0, 8) + 'Z';

  const totalWithVat = roundMoney(params.total, decimals);
  const vatAmount = roundMoney(params.vatAmount, decimals);
  const taxExclusive = roundMoney(Math.max(0, totalWithVat - vatAmount), decimals);
  const configuredRate =
    typeof params.vatRate === 'number'
      ? params.vatRate
      : typeof tenant.vat_rate === 'number'
      ? tenant.vat_rate
      : undefined;
  const effectiveVatMode: VatMode =
    params.vatMode ?? tenant.vat_mode ?? (vatAmount > 0 ? 'exclusive' : 'none');
  const vatPct =
    effectiveVatMode === 'none'
      ? 0
      : vatAmount > 0
      ? configuredRate && configuredRate > 0
        ? roundMoney(configuredRate, 2)
        : taxExclusive > 0
        ? roundMoney((vatAmount / taxExclusive) * 100, 2)
        : 0
      : configuredRate && configuredRate > 0 && (Number(params.discountAmount) || 0) > 0
      ? roundMoney(configuredRate, 2)
      : 0;
  const stripLineVat = effectiveVatMode === 'inclusive' && vatPct > 0;
  const vatDivisor = stripLineVat ? 1 + vatPct / 100 : 1;

  const tlvQr = generateZatcaTlvBase64(
    tenant.name_ar,
    normalizeTaxDigits(tenant.vat_number),
    ts.toISOString(),
    totalWithVat,
    vatAmount,
    decimals
  );

  const z2 = tenant.zatca_config;
  const billingRefXml =
    typeCode === '381'
      ? `  <cac:BillingReference>
    <cac:InvoiceDocumentReference>
      <cbc:ID>${escapeXml(params.originalInvoiceNumber || '')}</cbc:ID>
    </cac:InvoiceDocumentReference>
  </cac:BillingReference>
`
      : '';

  const paymentMeansCode = params.paymentMethod === 'card' ? '48' : '10';
  const paymentMeansXml =
    typeCode === '381'
      ? `  <cac:PaymentMeans>
    <cbc:PaymentMeansCode>${paymentMeansCode}</cbc:PaymentMeansCode>
    <cbc:InstructionNote>${escapeXml(params.creditNoteReason || 'مرتجع مبيعات')}</cbc:InstructionNote>
  </cac:PaymentMeans>
`
      : '';

  const rawDiscount = Math.max(0, Number(params.discountAmount) || 0);
  const netDiscountFromParam = rawDiscount > 0 ? roundMoney(rawDiscount / vatDivisor, decimals) : 0;

  const computedLines = (params.items || []).map((item) => {
    const qty = Number(item.qty) || 0;
    const rawUnit = Number(item.unit_price) || 0;
    const netUnit = stripLineVat ? roundMoney(rawUnit / vatDivisor, 4) : rawUnit;
    const lineExt = stripLineVat
      ? roundMoney((rawUnit * qty) / vatDivisor, decimals)
      : roundMoney(rawUnit * qty, decimals);
    return { item, qty, netUnit, lineExt };
  });

  let sumOfLineExtensions = roundMoney(
    computedLines.reduce((acc, l) => acc + l.lineExt, 0),
    decimals
  );

  // Reconcile 0.01 inclusive-VAT rounding drift on the last line when there is no document discount
  // so SUM(InvoiceLine/LineExtensionAmount) === LegalMonetaryTotal/LineExtensionAmount (ZATCA BR-CO-10)
  if (netDiscountFromParam <= 0 && computedLines.length > 0 && sumOfLineExtensions > 0) {
    const residual = roundMoney(taxExclusive - sumOfLineExtensions, decimals);
    const maxStep = Math.pow(10, -decimals) * computedLines.length;
    if (residual !== 0 && Math.abs(residual) <= Math.max(0.05, maxStep)) {
      const last = computedLines[computedLines.length - 1];
      if (last.lineExt + residual >= 0) {
        last.lineExt = roundMoney(last.lineExt + residual, decimals);
        sumOfLineExtensions = roundMoney(sumOfLineExtensions + residual, decimals);
      }
    }
  }

  const linesXml = computedLines
    .map(({ item, qty, netUnit, lineExt }, idx) => {
      const lineTax = roundMoney(lineExt * (vatPct / 100), decimals);
      const lineRounding = roundMoney(lineExt + lineTax, decimals);
      const priceDecimals =
        stripLineVat && Math.abs(netUnit - roundMoney(netUnit, decimals)) > 1e-6 ? 4 : decimals;
      return `  <cac:InvoiceLine>
    <cbc:ID>${idx + 1}</cbc:ID>
    <cbc:InvoicedQuantity unitCode="PCE">${qty}</cbc:InvoicedQuantity>
    <cbc:LineExtensionAmount currencyID="${currencyCode}">${lineExt.toFixed(decimals)}</cbc:LineExtensionAmount>
    <cac:TaxTotal>
      <cbc:TaxAmount currencyID="${currencyCode}">${lineTax.toFixed(decimals)}</cbc:TaxAmount>
      <cbc:RoundingAmount currencyID="${currencyCode}">${lineRounding.toFixed(decimals)}</cbc:RoundingAmount>
    </cac:TaxTotal>
    <cac:Item>
      <cbc:Name>${escapeXml(item.name_ar)}</cbc:Name>
      <cac:ClassifiedTaxCategory>
        <cbc:ID>${vatPct > 0 ? 'S' : 'Z'}</cbc:ID>
        <cbc:Percent>${vatPct.toFixed(2)}</cbc:Percent>
        <cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme>
      </cac:ClassifiedTaxCategory>
    </cac:Item>
    <cac:Price>
      <cbc:PriceAmount currencyID="${currencyCode}">${netUnit.toFixed(priceDecimals)}</cbc:PriceAmount>
    </cac:Price>
  </cac:InvoiceLine>`;
    })
    .join('\n');

  const lineExtTotal = sumOfLineExtensions > 0 ? sumOfLineExtensions : taxExclusive;
  const allowanceTotal =
    netDiscountFromParam > 0
      ? roundMoney(Math.max(0, lineExtTotal - taxExclusive), decimals)
      : 0;

  const allowanceXml =
    allowanceTotal > 0
      ? `  <cac:AllowanceCharge>
    <cbc:ChargeIndicator>false</cbc:ChargeIndicator>
    <cbc:AllowanceChargeReason>Discount</cbc:AllowanceChargeReason>
    <cbc:Amount currencyID="${currencyCode}">${allowanceTotal.toFixed(decimals)}</cbc:Amount>
    <cac:TaxCategory>
      <cbc:ID>${vatPct > 0 ? 'S' : 'Z'}</cbc:ID>
      <cbc:Percent>${vatPct.toFixed(2)}</cbc:Percent>
      <cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme>
    </cac:TaxCategory>
  </cac:AllowanceCharge>
`
      : '';

  const allowanceTotalTag =
    allowanceTotal > 0
      ? `\n    <cbc:AllowanceTotalAmount currencyID="${currencyCode}">${allowanceTotal.toFixed(decimals)}</cbc:AllowanceTotalAmount>`
      : '';

  const legalLineExtension = allowanceTotal > 0 ? lineExtTotal : taxExclusive;

  return `<?xml version="1.0" encoding="UTF-8"?>
<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"
         xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2"
         xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">
  <cbc:ProfileID>reporting:1.0</cbc:ProfileID>
  <cbc:ID>${escapeXml(params.docNumber)}</cbc:ID>
  <cbc:UUID>${escapeXml(uuid)}</cbc:UUID>
  <cbc:IssueDate>${issueDate}</cbc:IssueDate>
  <cbc:IssueTime>${issueTime}</cbc:IssueTime>
  <cbc:InvoiceTypeCode name="0200000">${typeCode}</cbc:InvoiceTypeCode>
  <cbc:DocumentCurrencyCode>${currencyCode}</cbc:DocumentCurrencyCode>
  <cbc:TaxCurrencyCode>${currencyCode}</cbc:TaxCurrencyCode>
${billingRefXml}  <cac:AdditionalDocumentReference>
    <cbc:ID>ICV</cbc:ID>
    <cbc:UUID>${icv}</cbc:UUID>
  </cac:AdditionalDocumentReference>
  <cac:AdditionalDocumentReference>
    <cbc:ID>PIH</cbc:ID>
    <cac:Attachment>
      <cbc:EmbeddedDocumentBinaryObject mimeCode="text/plain">${escapeXml(pih)}</cbc:EmbeddedDocumentBinaryObject>
    </cac:Attachment>
  </cac:AdditionalDocumentReference>
  <cac:AdditionalDocumentReference>
    <cbc:ID>QR</cbc:ID>
    <cac:Attachment>
      <cbc:EmbeddedDocumentBinaryObject mimeCode="text/plain">${escapeXml(tlvQr)}</cbc:EmbeddedDocumentBinaryObject>
    </cac:Attachment>
  </cac:AdditionalDocumentReference>
  <cac:AccountingSupplierParty>
    <cac:Party>
      <cac:PartyIdentification>
        <cbc:ID schemeID="CRN">${escapeXml(normalizeTaxDigits(tenant.cr_number))}</cbc:ID>
      </cac:PartyIdentification>
      <cac:PostalAddress>
        <cbc:StreetName>${escapeXml(z2?.street || tenant.address || '')}</cbc:StreetName>
        <cbc:BuildingNumber>${escapeXml(z2?.building || '')}</cbc:BuildingNumber>
        <cbc:CitySubdivisionName>${escapeXml(z2?.district || '')}</cbc:CitySubdivisionName>
        <cbc:CityName>${escapeXml(z2?.city || '')}</cbc:CityName>
        <cbc:PostalZone>${escapeXml(z2?.postal_code || '')}</cbc:PostalZone>
        <cac:Country><cbc:IdentificationCode>${escapeXml(countryCode)}</cbc:IdentificationCode></cac:Country>
      </cac:PostalAddress>
      <cac:PartyTaxScheme>
        <cbc:CompanyID>${escapeXml(normalizeTaxDigits(tenant.vat_number))}</cbc:CompanyID>
        <cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme>
      </cac:PartyTaxScheme>
      <cac:PartyLegalEntity>
        <cbc:RegistrationName>${escapeXml(tenant.name_ar)}</cbc:RegistrationName>
      </cac:PartyLegalEntity>
    </cac:Party>
  </cac:AccountingSupplierParty>
${paymentMeansXml}${allowanceXml}  <cac:TaxTotal>
    <cbc:TaxAmount currencyID="${currencyCode}">${vatAmount.toFixed(decimals)}</cbc:TaxAmount>
  </cac:TaxTotal>
  <cac:TaxTotal>
    <cbc:TaxAmount currencyID="${currencyCode}">${vatAmount.toFixed(decimals)}</cbc:TaxAmount>
    <cac:TaxSubtotal>
      <cbc:TaxableAmount currencyID="${currencyCode}">${taxExclusive.toFixed(decimals)}</cbc:TaxableAmount>
      <cbc:TaxAmount currencyID="${currencyCode}">${vatAmount.toFixed(decimals)}</cbc:TaxAmount>
      <cac:TaxCategory>
        <cbc:ID>${vatPct > 0 ? 'S' : 'Z'}</cbc:ID>
        <cbc:Percent>${vatPct.toFixed(2)}</cbc:Percent>
        <cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme>
      </cac:TaxCategory>
    </cac:TaxSubtotal>
  </cac:TaxTotal>
  <cac:LegalMonetaryTotal>
    <cbc:LineExtensionAmount currencyID="${currencyCode}">${legalLineExtension.toFixed(decimals)}</cbc:LineExtensionAmount>
    <cbc:TaxExclusiveAmount currencyID="${currencyCode}">${taxExclusive.toFixed(decimals)}</cbc:TaxExclusiveAmount>
    <cbc:TaxInclusiveAmount currencyID="${currencyCode}">${totalWithVat.toFixed(decimals)}</cbc:TaxInclusiveAmount>${allowanceTotalTag}
    <cbc:PayableAmount currencyID="${currencyCode}">${totalWithVat.toFixed(decimals)}</cbc:PayableAmount>
  </cac:LegalMonetaryTotal>
${linesXml}
</Invoice>`;
}

export function verifyZatcaHashChain(
  docs: Array<{ number: string; zatca_icv: number | null; zatca_pih: string | null; zatca_hash: string | null }>,
  genesisPih = ZATCA_GENESIS_PIH
): { valid: boolean; count: number; brokenAtIcv?: number; brokenDocNumber?: string } {
  // Each device keeps its own chain, marked by the middle part of its numbers (INV-2-1001)
  const chains = new Map<string, typeof docs>();
  for (const d of docs) {
    const code = /^(?:INV|CN)-([A-Z0-9]+)-\d+$/.exec(d.number)?.[1] ?? '';
    const chain = chains.get(code);
    if (chain) chain.push(d);
    else chains.set(code, [d]);
  }
  if (chains.size > 1) {
    let count = 0;
    for (const chain of chains.values()) {
      const res = verifyZatcaHashChain(chain, genesisPih);
      if (!res.valid) return res;
      count += res.count;
    }
    return { valid: true, count };
  }

  const stamped = docs
    .filter((d) => d.zatca_icv !== null && d.zatca_pih && d.zatca_hash)
    .sort((a, b) => (a.zatca_icv ?? 0) - (b.zatca_icv ?? 0));

  if (stamped.length === 0) {
    return { valid: true, count: 0 };
  }

  const firstIcv = stamped[0].zatca_icv ?? 1;
  // If history is windowed (starts at ICV > 1), verify all internal consecutive links without falsely
  // requiring the window's first document to point to ZATCA_GENESIS_PIH.
  let expectedPih = firstIcv <= 1 ? genesisPih : stamped[0].zatca_pih!;
  let expectedIcv = firstIcv;
  for (let i = 0; i < stamped.length; i++) {
    const entry = stamped[i];
    const icv = entry.zatca_icv ?? 0;
    if (i > 0 && icv !== expectedIcv) {
      return {
        valid: false,
        count: stamped.length,
        brokenAtIcv: icv,
        brokenDocNumber: entry.number,
      };
    }
    if (entry.zatca_pih !== expectedPih) {
      return {
        valid: false,
        count: stamped.length,
        brokenAtIcv: icv,
        brokenDocNumber: entry.number,
      };
    }
    expectedPih = entry.zatca_hash!;
    expectedIcv = icv + 1;
  }
  return { valid: true, count: stamped.length };
}
