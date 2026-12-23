/**
 * B2B Wholesale Distribution, Custom Customer Price Lists, Quotations & Delivery Routes Engine
 * Built for Saudi sweets workshops supplying shops, cafes, hotels, and catering events.
 */
import type {
  Customer,
  DeliveryRoute,
  DeliveryRouteStatus,
  DeliveryRouteStop,
  DeliveryStopStatus,
  Product,
  Quotation,
  QuotationStatus,
  Tenant,
} from '../contracts/types';
import { formatMoney, roundMoney } from './mathEngine';

export interface ResolvedCustomerPrice {
  unitPrice: number;
  source: 'custom' | 'wholesale' | 'retail';
}

/**
 * Resolves the effective unit price for a product for a given customer & pricing tier:
 * 1. Per-customer negotiated custom price (`customer.custom_prices[product.id]`)
 * 2. General wholesale price (`product.wholesale_price`) when customer or tier is wholesale
 * 3. Standard retail price (`product.price`)
 */
export function resolveCustomerProductPrice(
  product: Pick<Product, 'id' | 'price' | 'wholesale_price'>,
  customer?: Pick<Customer, 'customer_type' | 'custom_prices'> | null,
  pricingTier?: 'retail' | 'wholesale'
): ResolvedCustomerPrice {
  const customRaw = customer?.custom_prices?.[product.id];
  const customVal = Number(customRaw);
  if (Number.isFinite(customVal) && customVal > 0) {
    return { unitPrice: customVal, source: 'custom' };
  }

  const isWholesale =
    pricingTier === 'wholesale' ||
    (pricingTier === undefined && customer?.customer_type === 'wholesale');

  if (
    isWholesale &&
    product.wholesale_price != null &&
    Number.isFinite(Number(product.wholesale_price)) &&
    Number(product.wholesale_price) > 0
  ) {
    return { unitPrice: Number(product.wholesale_price), source: 'wholesale' };
  }

  return { unitPrice: Math.max(0, Number(product.price) || 0), source: 'retail' };
}

export function countCustomerCustomPrices(customer?: Pick<Customer, 'custom_prices'> | null): number {
  if (!customer?.custom_prices || typeof customer.custom_prices !== 'object') return 0;
  return Object.values(customer.custom_prices).filter((v) => Number.isFinite(Number(v)) && Number(v) > 0)
    .length;
}

export const QUOTATION_STATUS_META: Record<
  QuotationStatus,
  { label: string; badgeClass: string }
> = {
  draft: { label: '📝 مسودة', badgeClass: 'bg-gray-100 text-gray-700 border-gray-200' },
  sent: { label: '📤 مرسل للعميل', badgeClass: 'bg-blue-50 text-blue-700 border-blue-200' },
  accepted: { label: '✅ مقبول', badgeClass: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  converted: { label: '🧾 تم التحويل', badgeClass: 'bg-forest-soft text-forest border-forest/20' },
  rejected: { label: '❌ مرفوض', badgeClass: 'bg-rose-50 text-rose-700 border-rose-200' },
  expired: { label: '⏰ منتهي الصلاحية', badgeClass: 'bg-amber-50 text-amber-800 border-amber-200' },
};

export const DELIVERY_ROUTE_STATUS_META: Record<
  DeliveryRouteStatus,
  { label: string; badgeClass: string }
> = {
  planned: { label: '📋 قيد التجهيز', badgeClass: 'bg-gray-100 text-gray-700 border-gray-200' },
  out_for_delivery: {
    label: '🚚 خرج للتوزيع',
    badgeClass: 'bg-amber-50 text-amber-800 border-amber-200',
  },
  completed: {
    label: '✅ مكتمل',
    badgeClass: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  },
  cancelled: { label: '❌ ملغي', badgeClass: 'bg-rose-50 text-rose-700 border-rose-200' },
};

export const DELIVERY_STOP_STATUS_META: Record<
  DeliveryStopStatus,
  { label: string; badgeClass: string }
> = {
  pending: { label: '⏳ بانتظار التسليم', badgeClass: 'bg-gray-100 text-gray-700 border-gray-200' },
  delivered: {
    label: '✅ تم التسليم',
    badgeClass: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  },
  partial: { label: '🌗 تسليم جزئي', badgeClass: 'bg-amber-50 text-amber-800 border-amber-200' },
  returned: { label: '↩️ مرتجع كامل', badgeClass: 'bg-rose-50 text-rose-700 border-rose-200' },
  skipped: { label: '⏭️ مؤجّل', badgeClass: 'bg-gray-100 text-gray-500 border-gray-200' },
};

export interface QuotationsSummary {
  totalCount: number;
  openCount: number;
  openValue: number;
  acceptedOrConvertedCount: number;
  expiringSoonCount: number;
}

export function summarizeQuotations(
  quotations: Quotation[],
  todayIso: string,
  decimals = 2
): QuotationsSummary {
  let openCount = 0;
  let openValue = 0;
  let acceptedOrConvertedCount = 0;
  let expiringSoonCount = 0;

  const todayMs = Date.parse(`${todayIso}T00:00:00Z`);

  for (const q of quotations) {
    const isExpiredByDate =
      (q.status === 'draft' || q.status === 'sent') &&
      Boolean(q.valid_until) &&
      q.valid_until < todayIso;

    if ((q.status === 'draft' || q.status === 'sent') && !isExpiredByDate) {
      openCount += 1;
      openValue = roundMoney(openValue + (Number(q.total) || 0), decimals);
      if (q.valid_until) {
        const diffDays = Math.ceil((Date.parse(`${q.valid_until}T00:00:00Z`) - todayMs) / 86_400_000);
        if (diffDays >= 0 && diffDays <= 3) expiringSoonCount += 1;
      }
    }
    if (q.status === 'accepted' || q.status === 'converted') {
      acceptedOrConvertedCount += 1;
    }
  }

  return {
    totalCount: quotations.length,
    openCount,
    openValue,
    acceptedOrConvertedCount,
    expiringSoonCount,
  };
}

export function normalizeDeliveryStop(
  stop: DeliveryRouteStop,
  decimals = 2
): DeliveryRouteStop {
  const cleanItems = (stop.items || []).map((it) => {
    const loaded = roundMoney(Math.max(0, Number(it.loaded_qty) || 0), 3);
    const delivered = roundMoney(Math.max(0, Number(it.delivered_qty) || 0), 3);
    const returned = roundMoney(Math.max(0, Number(it.returned_qty) || 0), 3);
    const unitPrice = roundMoney(Math.max(0, Number(it.unit_price) || 0), 3);
    const unitCost = roundMoney(Math.max(0, Number(it.unit_cost) || 0), 3);
    return {
      ...it,
      loaded_qty: loaded,
      delivered_qty: delivered,
      returned_qty: returned,
      unit_price: unitPrice,
      unit_cost: unitCost,
    };
  });

  const netDeliveredTotal = roundMoney(
    cleanItems.reduce((sum, it) => sum + roundMoney(it.delivered_qty * it.unit_price, decimals), 0),
    decimals
  );
  const returnedValue = roundMoney(
    cleanItems.reduce((sum, it) => sum + roundMoney(it.returned_qty * it.unit_price, decimals), 0),
    decimals
  );
  const collected = roundMoney(Math.max(0, Number(stop.collected_amount) || 0), decimals);

  return {
    ...stop,
    items: cleanItems,
    net_delivered_total: netDeliveredTotal,
    returned_value: returnedValue,
    collected_amount: collected,
  };
}

export interface DeliveryRouteTotals {
  stops: DeliveryRouteStop[];
  total_loaded_value: number;
  total_delivered_value: number;
  total_returned_value: number;
  total_cash_collected: number;
  total_transfer_collected: number;
  total_credit_delivered: number;
}

export function recalculateDeliveryRouteTotals(
  rawStops: DeliveryRouteStop[],
  decimals = 2
): DeliveryRouteTotals {
  const stops = rawStops.map((s) => normalizeDeliveryStop(s, decimals));
  let totalLoaded = 0;
  let totalDelivered = 0;
  let totalReturned = 0;
  let totalCash = 0;
  let totalTransfer = 0;
  let totalCredit = 0;

  for (const s of stops) {
    const stopLoaded = roundMoney(
      s.items.reduce((acc, it) => acc + roundMoney(it.loaded_qty * it.unit_price, decimals), 0),
      decimals
    );
    totalLoaded = roundMoney(totalLoaded + stopLoaded, decimals);
    totalDelivered = roundMoney(totalDelivered + s.net_delivered_total, decimals);
    totalReturned = roundMoney(totalReturned + s.returned_value, decimals);

    if (s.collection_method === 'cash') {
      totalCash = roundMoney(totalCash + s.collected_amount, decimals);
    } else if (s.collection_method === 'transfer' || s.collection_method === 'card') {
      totalTransfer = roundMoney(totalTransfer + s.collected_amount, decimals);
    }

    const unpaidPortion = roundMoney(Math.max(0, s.net_delivered_total - s.collected_amount), decimals);
    if (s.collection_method === 'credit' || unpaidPortion > 0) {
      totalCredit = roundMoney(totalCredit + unpaidPortion, decimals);
    }
  }

  return {
    stops,
    total_loaded_value: totalLoaded,
    total_delivered_value: totalDelivered,
    total_returned_value: totalReturned,
    total_cash_collected: totalCash,
    total_transfer_collected: totalTransfer,
    total_credit_delivered: totalCredit,
  };
}

export interface CarLoadSummaryItem {
  key: string;
  product_id: string | null;
  name_ar: string;
  unit: string;
  totalLoadedQty: number;
  totalDeliveredQty: number;
  totalReturnedQty: number;
  stopsCount: number;
}

/**
 * Aggregates every stop's items into one consolidated Car Loading Sheet for the driver.
 */
export function aggregateRouteCarLoad(stops: DeliveryRouteStop[]): CarLoadSummaryItem[] {
  const map = new Map<string, CarLoadSummaryItem>();
  for (const stop of stops) {
    const seenInStop = new Set<string>();
    for (const it of stop.items || []) {
      const key = `${it.product_id || it.name_ar.trim().toLowerCase()}::${it.unit.trim()}`;
      const existing = map.get(key);
      if (existing) {
        existing.totalLoadedQty = roundMoney(existing.totalLoadedQty + (Number(it.loaded_qty) || 0), 3);
        existing.totalDeliveredQty = roundMoney(
          existing.totalDeliveredQty + (Number(it.delivered_qty) || 0),
          3
        );
        existing.totalReturnedQty = roundMoney(
          existing.totalReturnedQty + (Number(it.returned_qty) || 0),
          3
        );
        if (!seenInStop.has(key)) {
          existing.stopsCount += 1;
          seenInStop.add(key);
        }
      } else {
        seenInStop.add(key);
        map.set(key, {
          key,
          product_id: it.product_id,
          name_ar: it.name_ar,
          unit: it.unit || 'وحدة',
          totalLoadedQty: roundMoney(Number(it.loaded_qty) || 0, 3),
          totalDeliveredQty: roundMoney(Number(it.delivered_qty) || 0, 3),
          totalReturnedQty: roundMoney(Number(it.returned_qty) || 0, 3),
          stopsCount: 1,
        });
      }
    }
  }
  return Array.from(map.values()).sort((a, b) => b.totalLoadedQty - a.totalLoadedQty);
}

export interface DeliveryRoutesSummary {
  todayRoutesCount: number;
  activeRoutesCount: number;
  unsettledDriversCash: number;
  totalReturnsValue: number;
}

export function summarizeDeliveryRoutes(
  routes: DeliveryRoute[],
  todayIso: string,
  decimals = 2
): DeliveryRoutesSummary {
  let todayRoutesCount = 0;
  let activeRoutesCount = 0;
  let unsettledDriversCash = 0;
  let totalReturnsValue = 0;

  for (const r of routes) {
    if (r.status === 'cancelled') continue;
    if (r.route_date === todayIso) todayRoutesCount += 1;
    if (r.status === 'planned' || r.status === 'out_for_delivery') activeRoutesCount += 1;
    if (!r.driver_settled) {
      unsettledDriversCash = roundMoney(
        unsettledDriversCash + (Number(r.total_cash_collected) || 0),
        decimals
      );
    }
    totalReturnsValue = roundMoney(totalReturnsValue + (Number(r.total_returned_value) || 0), decimals);
  }

  return {
    todayRoutesCount,
    activeRoutesCount,
    unsettledDriversCash,
    totalReturnsValue,
  };
}

export function buildQuotationWhatsAppText(quote: Quotation, tenant: Tenant): string {
  const fmt = (n: number) => formatMoney(n, tenant.currency_code, tenant.currency_symbol);
  const lines = [
    `*عرض سعر رسمي — ${tenant.name_ar}* 📄`,
    `رقم العرض: *${quote.quote_number}*`,
    ...(quote.title ? [`الموضوع: ${quote.title}`] : []),
    `العميل: *${quote.customer_name}*`,
    `تاريخ الإصدار: ${quote.issue_date} • صالح حتى: *${quote.valid_until}*`,
    '━━━━━━━━━━━━',
    ...quote.items.map(
      (it) =>
        `• ${it.name_ar} (${it.qty} ${it.unit}) × ${fmt(it.unit_price)} = ${fmt(it.line_total)}`
    ),
    '━━━━━━━━━━━━',
    ...(quote.discount_amount > 0 ? [`الخصم: -${fmt(quote.discount_amount)}`] : []),
    ...(quote.vat_mode !== 'none'
      ? [`الضريبة (${quote.vat_rate}%): ${fmt(quote.vat_amount)}`]
      : []),
    `*الإجمالي النهائي: ${fmt(quote.total)}*`,
    ...(quote.terms_note ? ['', `الشروط: ${quote.terms_note}`] : []),
    '',
    'يسعدنا اعتمادكم للعرض للبدء الفوري بالتجهيز والتوريد 🌿',
  ];
  return lines.join('\n');
}

export function buildDeliveryNoteWhatsAppText(
  route: DeliveryRoute,
  stop: DeliveryRouteStop,
  tenant: Tenant
): string {
  const fmt = (n: number) => formatMoney(n, tenant.currency_code, tenant.currency_symbol);
  const lines = [
    `*سند تسليم بضاعة — ${tenant.name_ar}* 🚚`,
    `خط التوزيع: *${route.route_number}* • التاريخ: ${route.route_date}`,
    `المندوب: ${route.driver_name}${route.driver_phone ? ` (${route.driver_phone})` : ''}`,
    `المحل / العميل: *${stop.customer_name}*`,
    '━━━━━━━━━━━━',
    ...stop.items.map((it) => {
      const retTxt = it.returned_qty > 0 ? ` | مرتجع تالف: ${it.returned_qty}` : '';
      return `• ${it.name_ar}: مُسلَّم *${it.delivered_qty} ${it.unit}*${retTxt}`;
    }),
    '━━━━━━━━━━━━',
    `صافي قيمة المُسلَّم: *${fmt(stop.net_delivered_total)}*`,
    ...(stop.returned_value > 0 ? [`قيمة المرتجع التالف: ${fmt(stop.returned_value)}`] : []),
    ...(stop.collected_amount > 0 ? [`المبلغ المُحصَّل مع المندوب: ${fmt(stop.collected_amount)}`] : []),
    ...(stop.net_delivered_total - stop.collected_amount > 0
      ? [`المتبقي على الحساب (آجل): *${fmt(Math.max(0, stop.net_delivered_total - stop.collected_amount))}*`]
      : []),
    ...(stop.receiver_name ? [`المستلم بالمحل: ${stop.receiver_name}`] : []),
  ];
  return lines.join('\n');
}
