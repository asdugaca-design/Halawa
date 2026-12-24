import type {
  CreditNote,
  Order,
  PreOrder,
  PreOrderStatus,
  Product,
  ProductRecipe,
  ProductionBatch,
  RawMaterial,
  Tenant,
  WasteLog,
} from '../contracts/types';
import { toLocalDateIso } from './formatters';
import { explodeSoldLine } from './productBoxes';
import { formatMoney, getCurrencyInfo, roundMoney } from './mathEngine';

export interface ProductionYieldMetrics {
  shrinkageQty: number;
  shrinkagePct: number;
  actualUnitCost: number;
}

/**
 * Calculates real post-oven yield metrics for a sweets workshop batch:
 * - Positive shrinkagePct = moisture/trim loss in the oven (e.g., Baklava 12%)
 * - Negative shrinkagePct = weight gain after syrup (Qatr) absorption
 * - actualUnitCost = true cost per actual sellable unit/kg after shrinkage
 */
export function computeProductionYieldMetrics(
  plannedQty: number,
  actualQty: number,
  bomCostTotal: number,
  decimals = 2
): ProductionYieldMetrics {
  const safePlanned = Number.isFinite(plannedQty) ? Math.max(0, plannedQty) : 0;
  const safeActual = Number.isFinite(actualQty) ? Math.max(0, actualQty) : 0;
  const safeCost = Number.isFinite(bomCostTotal) ? Math.max(0, bomCostTotal) : 0;

  const shrinkageQty = roundMoney(safePlanned - safeActual, 3);
  const shrinkagePct =
    safePlanned > 0 ? roundMoney(((safePlanned - safeActual) / safePlanned) * 100, 1) : 0;
  const actualUnitCost =
    safeActual > 0 ? roundMoney(safeCost / safeActual, Math.max(decimals, 2)) : 0;

  return {
    shrinkageQty,
    shrinkagePct,
    actualUnitCost,
  };
}

/**
 * Estimates unit BOM cost for a product using active branch raw materials,
 * falling back to the product's manual cost if no BOM recipes are linked.
 */
export function computeProductBomUnitCost(
  productId: string,
  recipes: ProductRecipe[],
  rawMaterials: RawMaterial[],
  fallbackProductCost = 0,
  decimals = 2
): { unitCost: number; hasBom: boolean; matchedIngredientsCount: number } {
  const prodRecipes = recipes.filter((r) => r.product_id === productId);
  if (prodRecipes.length === 0) {
    return {
      unitCost: roundMoney(Math.max(0, Number(fallbackProductCost) || 0), Math.max(decimals, 2)),
      hasBom: false,
      matchedIngredientsCount: 0,
    };
  }

  const matMap = new Map(rawMaterials.map((m) => [m.id, m]));
  let total = 0;
  let matched = 0;
  for (const r of prodRecipes) {
    const mat = matMap.get(r.material_id);
    if (!mat) continue;
    matched += 1;
    total += (Number(r.qty_per_unit) || 0) * (Number(mat.unit_cost) || 0);
  }

  if (matched === 0) {
    return {
      unitCost: roundMoney(Math.max(0, Number(fallbackProductCost) || 0), Math.max(decimals, 2)),
      hasBom: false,
      matchedIngredientsCount: 0,
    };
  }

  return {
    unitCost: roundMoney(total, Math.max(decimals, 2)),
    hasBom: true,
    matchedIngredientsCount: matched,
  };
}

export type ReconciliationAnomaly = 'ok' | 'oversold' | 'unlogged_production' | 'high_remaining';

export interface ProductionReconciliationRow {
  key: string;
  productId: string | null;
  productName: string;
  emoji: string;
  unit: string;
  plannedQty: number;
  producedQty: number;
  soldQty: number;
  wastedQty: number;
  expectedRemainingQty: number;
  productionCost: number;
  avgShrinkagePct: number;
  batchesCount: number;
  anomaly: ReconciliationAnomaly;
}

export interface DailyProductionReconciliationReport {
  dateIso: string;
  rows: ProductionReconciliationRow[];
  totals: {
    totalPlanned: number;
    totalProduced: number;
    totalSold: number;
    totalWasted: number;
    totalRemaining: number;
    totalCost: number;
    avgShrinkagePct: number;
    batchesCount: number;
    anomaliesCount: number;
  };
}

/**
 * End-of-day sweets counter reconciliation:
 * Compares Produced (actual post-oven yield) vs Net Sold (orders - credit notes) vs Logged Waste
 * to surface missing trays, unlogged batches, or unsold stock needing clearance/refrigeration.
 */
export function computeDailyProductionReconciliation(params: {
  dateIso: string;
  batches: ProductionBatch[];
  orders: Order[];
  creditNotes?: CreditNote[];
  wasteLogs: WasteLog[];
  products: Product[];
  decimals?: number;
}): DailyProductionReconciliationReport {
  const { dateIso, batches, orders, creditNotes = [], wasteLogs, products, decimals = 2 } = params;

  const productById = new Map(products.map((p) => [p.id, p]));
  const productByName = new Map(products.map((p) => [p.name_ar.trim().toLowerCase(), p]));

  type Bucket = {
    key: string;
    productId: string | null;
    productName: string;
    emoji: string;
    unit: string;
    plannedQty: number;
    producedQty: number;
    soldQty: number;
    wastedQty: number;
    productionCost: number;
    batchesCount: number;
  };

  const map = new Map<string, Bucket>();

  const ensureBucket = (
    productId: string | null | undefined,
    fallbackName: string,
    fallbackUnit = 'كجم',
    fallbackEmoji = '🍰'
  ): Bucket => {
    const matchedProd =
      (productId ? productById.get(productId) : undefined) ||
      productByName.get(fallbackName.trim().toLowerCase());
    const resolvedId = matchedProd?.id ?? productId ?? null;
    const key = resolvedId ? `id:${resolvedId}` : `name:${fallbackName.trim().toLowerCase()}`;
    const existing = map.get(key);
    if (existing) return existing;

    const created: Bucket = {
      key,
      productId: resolvedId,
      productName: matchedProd?.name_ar || fallbackName.trim() || 'صنف غير مسمى',
      emoji: matchedProd?.emoji || fallbackEmoji,
      unit: fallbackUnit || 'كجم',
      plannedQty: 0,
      producedQty: 0,
      soldQty: 0,
      wastedQty: 0,
      productionCost: 0,
      batchesCount: 0,
    };
    map.set(key, created);
    return created;
  };

  // 1. Daily production batches
  const dayBatches = batches.filter((b) => b.production_date === dateIso);
  for (const b of dayBatches) {
    const bucket = ensureBucket(b.product_id, b.product_name, b.unit || 'كجم');
    if (b.unit) bucket.unit = b.unit;
    bucket.plannedQty += Number(b.planned_qty) || 0;
    bucket.producedQty += Number(b.actual_qty) || 0;
    bucket.productionCost += Number(b.bom_cost_total) || 0;
    bucket.batchesCount += 1;
  }

  // 2. Daily POS/QR sales
  const dayOrders = orders.filter((o) => toLocalDateIso(o.created_at) === dateIso);
  for (const o of dayOrders) {
    for (const item of (o.items || []).flatMap((i) => explodeSoldLine(i, productById))) {
      const qty = Number(item.qty) || 0;
      if (qty <= 0) continue;
      const bucket = ensureBucket(item.product_id, item.name_ar, 'وحدة', item.emoji || '🍰');
      bucket.soldQty += qty;
    }
  }

  // 3. Subtract returned items from daily credit notes
  const dayCredits = creditNotes.filter((cn) => toLocalDateIso(cn.created_at) === dateIso);
  for (const cn of dayCredits) {
    for (const item of (cn.items || []).flatMap((i) => explodeSoldLine(i, productById))) {
      const qty = Number(item.qty) || 0;
      if (qty <= 0) continue;
      const bucket = ensureBucket(item.product_id, item.name_ar, 'وحدة', item.emoji || '🍰');
      bucket.soldQty = Math.max(0, bucket.soldQty - qty);
    }
  }

  // 4. Finished product waste logged on this date
  const dayWaste = wasteLogs.filter((w) => w.waste_date === dateIso && w.kind === 'product');
  for (const w of dayWaste) {
    const qty = Number(w.qty) || 0;
    if (qty <= 0) continue;
    const bucket = ensureBucket(w.item_id, w.item_name, w.unit || 'كجم');
    bucket.wastedQty += qty;
  }

  const rows: ProductionReconciliationRow[] = Array.from(map.values())
    .map((b) => {
      const plannedQty = roundMoney(b.plannedQty, 3);
      const producedQty = roundMoney(b.producedQty, 3);
      const soldQty = roundMoney(b.soldQty, 3);
      const wastedQty = roundMoney(b.wastedQty, 3);
      const expectedRemainingQty = roundMoney(producedQty - soldQty - wastedQty, 3);
      const productionCost = roundMoney(b.productionCost, decimals);
      const avgShrinkagePct =
        plannedQty > 0 ? roundMoney(((plannedQty - producedQty) / plannedQty) * 100, 1) : 0;

      let anomaly: ReconciliationAnomaly = 'ok';
      if (producedQty === 0 && soldQty > 0) {
        anomaly = 'unlogged_production';
      } else if (producedQty > 0 && expectedRemainingQty < -0.05) {
        anomaly = 'oversold';
      } else if (producedQty > 0 && expectedRemainingQty > producedQty * 0.4) {
        anomaly = 'high_remaining';
      }

      return {
        key: b.key,
        productId: b.productId,
        productName: b.productName,
        emoji: b.emoji,
        unit: b.unit,
        plannedQty,
        producedQty,
        soldQty,
        wastedQty,
        expectedRemainingQty,
        productionCost,
        avgShrinkagePct,
        batchesCount: b.batchesCount,
        anomaly,
      };
    })
    .sort((a, b) => {
      // Put rows with logged production first, then highest activity
      if ((b.producedQty > 0 ? 1 : 0) !== (a.producedQty > 0 ? 1 : 0)) {
        return (b.producedQty > 0 ? 1 : 0) - (a.producedQty > 0 ? 1 : 0);
      }
      return b.producedQty + b.soldQty - (a.producedQty + a.soldQty);
    });

  const totalPlanned = roundMoney(
    rows.reduce((s, r) => s + r.plannedQty, 0),
    3
  );
  const totalProduced = roundMoney(
    rows.reduce((s, r) => s + r.producedQty, 0),
    3
  );
  const totalSold = roundMoney(
    rows.reduce((s, r) => s + r.soldQty, 0),
    3
  );
  const totalWasted = roundMoney(
    rows.reduce((s, r) => s + r.wastedQty, 0),
    3
  );
  const totalRemaining = roundMoney(
    rows.reduce((s, r) => s + r.expectedRemainingQty, 0),
    3
  );
  const totalCost = roundMoney(
    rows.reduce((s, r) => s + r.productionCost, 0),
    decimals
  );
  const avgShrinkagePct =
    totalPlanned > 0 ? roundMoney(((totalPlanned - totalProduced) / totalPlanned) * 100, 1) : 0;
  const anomaliesCount = rows.filter((r) => r.anomaly !== 'ok').length;

  return {
    dateIso,
    rows,
    totals: {
      totalPlanned,
      totalProduced,
      totalSold,
      totalWasted,
      totalRemaining,
      totalCost,
      avgShrinkagePct,
      batchesCount: dayBatches.length,
      anomaliesCount,
    },
  };
}

export interface PrepAggregateItem {
  key: string;
  productId: string | null;
  nameAr: string;
  unit: string;
  totalQty: number;
  ordersCount: number;
}

export interface PreOrdersSummary {
  todayIso: string;
  tomorrowIso: string;
  activeCount: number;
  overdueCount: number;
  dueTodayCount: number;
  dueTomorrowCount: number;
  upcomingCount: number;
  readyCount: number;
  totalBookedValue: number;
  totalDepositsHeld: number;
  totalRemainingToCollect: number;
  todayPrepItems: PrepAggregateItem[];
  tomorrowPrepItems: PrepAggregateItem[];
}

export function addDaysToIsoDate(isoDate: string, days: number): string {
  const parts = String(isoDate || '').split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) {
    const d = new Date();
    d.setDate(d.getDate() + days);
    return toLocalDateIso(d);
  }
  const d = new Date(parts[0], parts[1] - 1, parts[2] + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export const PRE_ORDER_STATUS_META: Record<
  PreOrderStatus,
  { label: string; emoji: string; badgeClass: string }
> = {
  booked: {
    label: 'محجوز (بانتظار التحضير)',
    emoji: '📅',
    badgeClass: 'bg-blue-50 text-blue-700 border-blue-200',
  },
  preparing: {
    label: 'قيد التحضير بالمعمل',
    emoji: '👨‍🍳',
    badgeClass: 'bg-amber-50 text-amber-800 border-amber-200',
  },
  ready: {
    label: 'جاهز للتسليم',
    emoji: '✅',
    badgeClass: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  },
  delivered: {
    label: 'تم التسليم والتحصيل',
    emoji: '🎉',
    badgeClass: 'bg-slate-100 text-slate-700 border-slate-200',
  },
  cancelled: {
    label: 'ملغي',
    emoji: '❌',
    badgeClass: 'bg-rose-50 text-rose-700 border-rose-200',
  },
};

function aggregatePrepItems(orders: PreOrder[]): PrepAggregateItem[] {
  const map = new Map<string, PrepAggregateItem>();
  for (const order of orders) {
    const seenKeysInOrder = new Set<string>();
    for (const item of order.items || []) {
      const unit = (item.unit || 'وحدة').trim();
      const key = item.product_id
        ? `id:${item.product_id}:${unit}`
        : `name:${item.name_ar.trim().toLowerCase()}:${unit}`;
      const existing = map.get(key);
      const qty = Number(item.qty) || 0;
      if (qty <= 0) continue;
      if (existing) {
        existing.totalQty = roundMoney(existing.totalQty + qty, 3);
        if (!seenKeysInOrder.has(key)) {
          existing.ordersCount += 1;
          seenKeysInOrder.add(key);
        }
      } else {
        map.set(key, {
          key,
          productId: item.product_id,
          nameAr: item.name_ar.trim(),
          unit,
          totalQty: roundMoney(qty, 3),
          ordersCount: 1,
        });
        seenKeysInOrder.add(key);
      }
    }
  }
  return Array.from(map.values()).sort((a, b) => b.totalQty - a.totalQty);
}

/**
 * Summarizes occasion pre-orders & deposits for dashboard KPIs and chef prep schedules.
 */
export function summarizePreOrders(
  preOrders: PreOrder[],
  todayIso = toLocalDateIso(),
  decimals = 2
): PreOrdersSummary {
  const tomorrowIso = addDaysToIsoDate(todayIso, 1);
  const active = preOrders.filter((p) => p.status !== 'delivered' && p.status !== 'cancelled');

  const overdue = active.filter((p) => p.delivery_date < todayIso);
  const dueToday = active.filter((p) => p.delivery_date === todayIso);
  const dueTomorrow = active.filter((p) => p.delivery_date === tomorrowIso);
  const upcoming = active.filter((p) => p.delivery_date > tomorrowIso);
  const ready = active.filter((p) => p.status === 'ready');

  const totalBookedValue = roundMoney(
    active.reduce((s, p) => s + (Number(p.total_amount) || 0), 0),
    decimals
  );
  const totalDepositsHeld = roundMoney(
    active.reduce((s, p) => s + (Number(p.deposit_amount) || 0), 0),
    decimals
  );
  const totalRemainingToCollect = roundMoney(
    active.reduce((s, p) => s + (Number(p.remaining_amount) || 0), 0),
    decimals
  );

  return {
    todayIso,
    tomorrowIso,
    activeCount: active.length,
    overdueCount: overdue.length,
    dueTodayCount: dueToday.length,
    dueTomorrowCount: dueTomorrow.length,
    upcomingCount: upcoming.length,
    readyCount: ready.length,
    totalBookedValue,
    totalDepositsHeld,
    totalRemainingToCollect,
    todayPrepItems: aggregatePrepItems(dueToday),
    tomorrowPrepItems: aggregatePrepItems(dueTomorrow),
  };
}

export function buildPreOrderWhatsAppMessage(preOrder: PreOrder, tenant: Tenant): string {
  const dec = getCurrencyInfo(tenant.currency_code).decimals;
  const fmt = (n: number) => formatMoney(n, tenant.currency_code, tenant.currency_symbol);
  const itemsText = (preOrder.items || [])
    .map((it) => {
      const qtyTxt = Number.isInteger(it.qty) ? `${it.qty}` : `${Number(it.qty.toFixed(3))}`;
      return `• ${it.name_ar} (${qtyTxt} ${it.unit}) — ${fmt(roundMoney(it.line_total, dec))}`;
    })
    .join('\n');

  const lines = [
    `*${tenant.name_ar}* 🎂`,
    `✅ *تأكيد حجز مناسبة / طلب مسبق*`,
    `رقم الحجز: *#${preOrder.order_number}*`,
    `العميل: ${preOrder.customer_name}`,
    ...(preOrder.occasion_label ? [`المناسبة: ${preOrder.occasion_label}`] : []),
    `📅 موعد التسليم: *${preOrder.delivery_date}*${preOrder.delivery_time ? ` الساعة *${preOrder.delivery_time}*` : ''}`,
    preOrder.fulfillment_type === 'delivery'
      ? `🚗 توصيل إلى: ${preOrder.delivery_address || 'حسب العنوان المتفق عليه'}`
      : `🛍️ استلام من الفرع`,
    '━━━━━━━━━━━━',
    itemsText,
    '━━━━━━━━━━━━',
    `الإجمالي الكلي: *${fmt(preOrder.total_amount)}*`,
    ...(preOrder.status !== 'delivered' && preOrder.deposit_amount > 0
      ? [`مدفوع سابقاً: *${fmt(preOrder.deposit_amount)}*`]
      : []),
    `المطلوب عند الاستلام: *${fmt(preOrder.remaining_amount)}*`,
    ...(preOrder.notes ? [`📝 ملاحظات: ${preOrder.notes}`] : []),
    '',
    'يسعدنا خدمتكم وتجهيز طلبيتكم بأعلى جودة ✨',
    ...(tenant.phone ? [`📞 للتواصل: ${tenant.phone}`] : []),
  ];

  return lines.join('\n');
}
