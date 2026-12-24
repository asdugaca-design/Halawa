/**
 * Sweets Workshop ERP Intelligence Engine (inspired by bakery-erp-pro & grocy)
 * 1. Day-of-Week Smart Production Forecast (counter history - chronic waste + confirmed pre-orders)
 * 2. Automatic Raw Material Procurement & Shortfall Planner (BOM explosion for tomorrow + min_threshold)
 */
import type {
  Order,
  PreOrder,
  Product,
  ProductRecipe,
  RawMaterial,
  Tenant,
  WasteLog,
} from '../contracts/types';
import { toLocalDateIso } from './formatters';
import { formatMoney, roundMoney } from './mathEngine';
import { explodeSoldLine } from './productBoxes';
import { addDaysToIsoDate } from './workshopOps';

export const SMART_PO_DRAFT_STORAGE_KEY = 'halawa_smart_po_draft_v1';

const ARABIC_WEEKDAYS = [
  'الأحد',
  'الإثنين',
  'الثلاثاء',
  'الأربعاء',
  'الخميس',
  'الجمعة',
  'السبت',
] as const;

export function getArabicWeekdayName(isoDate: string): { dayIndex: number; labelAr: string } {
  const parts = String(isoDate || '').split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) {
    const d = new Date();
    return { dayIndex: d.getDay(), labelAr: ARABIC_WEEKDAYS[d.getDay()] };
  }
  const d = new Date(parts[0], parts[1] - 1, parts[2], 12, 0, 0);
  const idx = d.getDay();
  return { dayIndex: idx, labelAr: ARABIC_WEEKDAYS[idx] };
}

export type ForecastConfidence = 'high' | 'medium' | 'preorder_only';

export interface ProductionForecastItem {
  productId: string | null;
  productName: string;
  emoji: string;
  unit: string;
  sameWeekdayAvgQty: number;
  recentDailyWasteAvg: number;
  wasteTrimAppliedQty: number;
  forecastCounterQty: number;
  confirmedPreOrderQty: number;
  recommendedQty: number;
  weekdaySamplesCount: number;
  confidence: ForecastConfidence;
}

export interface DailyProductionForecastReport {
  targetDateIso: string;
  weekdayAr: string;
  items: ProductionForecastItem[];
  totals: {
    totalForecastCounter: number;
    totalPreOrderQty: number;
    totalRecommendedQty: number;
    wasteTrimmedProductsCount: number;
  };
}

/**
 * Recommends exact workshop production quantities for a target date (default tomorrow) by combining:
 * - Historical POS sales on the same day of week (e.g., Fridays vs Mondays)
 * - Automatic waste dampening when an item has chronic overproduction waste (>15%)
 * - Confirmed Events Pre-Orders scheduled for delivery on `targetDateIso`
 */
export function computeDailyProductionForecast(params: {
  targetDateIso: string;
  orders: Order[];
  preOrders: PreOrder[];
  wasteLogs: WasteLog[];
  products: Product[];
  lookbackDays?: number;
}): DailyProductionForecastReport {
  const {
    targetDateIso,
    orders,
    preOrders,
    wasteLogs,
    products,
    lookbackDays = 42,
  } = params;

  const { dayIndex: targetDayIdx, labelAr: weekdayAr } = getArabicWeekdayName(targetDateIso);
  const cutoffIso = addDaysToIsoDate(targetDateIso, -Math.max(7, lookbackDays));
  const wasteCutoffIso = addDaysToIsoDate(targetDateIso, -14);

  const productById = new Map(products.map((p) => [p.id, p]));
  const productByName = new Map(products.map((p) => [p.name_ar.trim().toLowerCase(), p]));

  type SalesStats = {
    productId: string | null;
    productName: string;
    emoji: string;
    unit: string;
    sameWeekdayByDate: Map<string, number>;
    allDaysByDate: Map<string, number>;
    wasteTotal14d: number;
    wasteDaysCount: Set<string>;
    confirmedPreOrderQty: number;
  };

  const map = new Map<string, SalesStats>();
  const allActiveDates = new Set<string>();
  const sameWeekdayActiveDates = new Set<string>();

  const ensure = (
    productId: string | null | undefined,
    fallbackName: string,
    fallbackEmoji = '🍰',
    fallbackUnit = 'وحدة'
  ): SalesStats => {
    const matched =
      (productId ? productById.get(productId) : undefined) ||
      productByName.get(fallbackName.trim().toLowerCase());
    const resolvedId = matched?.id ?? productId ?? null;
    const key = resolvedId ? `id:${resolvedId}` : `name:${fallbackName.trim().toLowerCase()}`;
    const existing = map.get(key);
    if (existing) return existing;
    const created: SalesStats = {
      productId: resolvedId,
      productName: matched?.name_ar || fallbackName.trim() || 'صنف',
      emoji: matched?.emoji || fallbackEmoji,
      unit: fallbackUnit,
      sameWeekdayByDate: new Map(),
      allDaysByDate: new Map(),
      wasteTotal14d: 0,
      wasteDaysCount: new Set(),
      confirmedPreOrderQty: 0,
    };
    map.set(key, created);
    return created;
  };

  // 1. Aggregate POS historical sales within lookback window
  for (const ord of orders) {
    const ordDate = toLocalDateIso(ord.created_at);
    if (ordDate < cutoffIso || ordDate >= targetDateIso) continue;
    allActiveDates.add(ordDate);
    const isSameWeekday = getArabicWeekdayName(ordDate).dayIndex === targetDayIdx;
    if (isSameWeekday) sameWeekdayActiveDates.add(ordDate);

    for (const item of (ord.items || []).flatMap((i) => explodeSoldLine(i, productById))) {
      const qty = Number(item.qty) || 0;
      if (qty <= 0) continue;
      const bucket = ensure(item.product_id, item.name_ar, item.emoji || '🍰', 'وحدة');
      bucket.allDaysByDate.set(ordDate, (bucket.allDaysByDate.get(ordDate) || 0) + qty);
      if (isSameWeekday) {
        bucket.sameWeekdayByDate.set(ordDate, (bucket.sameWeekdayByDate.get(ordDate) || 0) + qty);
      }
    }
  }

  // 2. Aggregate recent finished-product waste (last 14 days) to dampen chronic overproduction
  for (const w of wasteLogs) {
    if (w.kind !== 'product') continue;
    if (w.waste_date < wasteCutoffIso || w.waste_date >= targetDateIso) continue;
    const qty = Number(w.qty) || 0;
    if (qty <= 0) continue;
    const bucket = ensure(w.item_id, w.item_name, '🍰', w.unit || 'كجم');
    bucket.wasteTotal14d += qty;
    bucket.wasteDaysCount.add(w.waste_date);
  }

  // 3. Add confirmed Pre-Orders due on targetDateIso
  for (const po of preOrders) {
    if (po.status === 'delivered' || po.status === 'cancelled') continue;
    if (po.delivery_date !== targetDateIso) continue;
    for (const item of (po.items || []).flatMap((i) => explodeSoldLine(i, productById))) {
      const qty = Number(item.qty) || 0;
      if (qty <= 0) continue;
      const bucket = ensure(item.product_id, item.name_ar, '🎂', item.unit || 'كجم');
      if (item.unit) bucket.unit = item.unit;
      bucket.confirmedPreOrderQty += qty;
    }
  }

  const sameWeekdaySamplePool = Math.max(1, sameWeekdayActiveDates.size);
  const allDaysSamplePool = Math.max(1, allActiveDates.size);

  const items: ProductionForecastItem[] = Array.from(map.values())
    .map((s) => {
      const sameWeekdayTotal = Array.from(s.sameWeekdayByDate.values()).reduce((a, b) => a + b, 0);
      const allDaysTotal = Array.from(s.allDaysByDate.values()).reduce((a, b) => a + b, 0);

      const hasSameWeekdayData = sameWeekdayActiveDates.size > 0 && sameWeekdayTotal > 0;
      const baseCounterAvg = hasSameWeekdayData
        ? sameWeekdayTotal / sameWeekdaySamplePool
        : allDaysTotal > 0
          ? allDaysTotal / allDaysSamplePool
          : 0;

      const recentDailyWasteAvg =
        s.wasteDaysCount.size > 0
          ? roundMoney(s.wasteTotal14d / Math.max(s.wasteDaysCount.size, 3), 2)
          : 0;

      // Trim excess overproduction if recent daily waste exceeds 15% of counter sales
      let wasteTrimAppliedQty = 0;
      if (baseCounterAvg > 0 && recentDailyWasteAvg > baseCounterAvg * 0.15) {
        wasteTrimAppliedQty = roundMoney(
          Math.min(baseCounterAvg * 0.35, recentDailyWasteAvg * 0.6),
          2
        );
      }

      const forecastCounterQty = roundMoney(Math.max(0, baseCounterAvg - wasteTrimAppliedQty), 2);
      const confirmedPreOrderQty = roundMoney(s.confirmedPreOrderQty, 2);
      const recommendedQty = roundMoney(forecastCounterQty + confirmedPreOrderQty, 2);

      const weekdaySamplesCount = s.sameWeekdayByDate.size;
      const confidence: ForecastConfidence =
        weekdaySamplesCount >= 3
          ? 'high'
          : baseCounterAvg > 0
            ? 'medium'
            : 'preorder_only';

      return {
        productId: s.productId,
        productName: s.productName,
        emoji: s.emoji,
        unit: s.unit,
        sameWeekdayAvgQty: roundMoney(baseCounterAvg, 2),
        recentDailyWasteAvg,
        wasteTrimAppliedQty,
        forecastCounterQty,
        confirmedPreOrderQty,
        recommendedQty,
        weekdaySamplesCount,
        confidence,
      };
    })
    .filter((it) => it.recommendedQty > 0)
    .sort((a, b) => b.recommendedQty - a.recommendedQty);

  return {
    targetDateIso,
    weekdayAr,
    items,
    totals: {
      totalForecastCounter: roundMoney(
        items.reduce((s, i) => s + i.forecastCounterQty, 0),
        2
      ),
      totalPreOrderQty: roundMoney(
        items.reduce((s, i) => s + i.confirmedPreOrderQty, 0),
        2
      ),
      totalRecommendedQty: roundMoney(
        items.reduce((s, i) => s + i.recommendedQty, 0),
        2
      ),
      wasteTrimmedProductsCount: items.filter((i) => i.wasteTrimAppliedQty > 0).length,
    },
  };
}

export type ProcurementUrgency = 'critical' | 'high' | 'planned';

export interface AutoProcurementItem {
  materialId: string;
  materialName: string;
  category: string;
  unit: string;
  currentStock: number;
  minThreshold: number;
  requiredForPreOrders: number;
  requiredForForecast: number;
  totalRequired: number;
  recommendedBuyQty: number;
  unitCost: number;
  estimatedCost: number;
  urgency: ProcurementUrgency;
  reasonLabel: string;
}

export interface AutoProcurementPlan {
  targetDateIso: string;
  items: AutoProcurementItem[];
  totals: {
    criticalCount: number;
    highCount: number;
    totalItemsCount: number;
    totalEstimatedCost: number;
  };
}

/**
 * Grocy-inspired automatic procurement planner:
 * Explodes BOM recipes for confirmed pre-orders (and optional counter forecast) on `targetDateIso`,
 * merges with low-stock `min_threshold` alerts, and outputs exact raw material purchase quantities.
 */
export function computeAutoProcurementPlan(params: {
  targetDateIso: string;
  rawMaterials: RawMaterial[];
  productRecipes: ProductRecipe[];
  preOrders: PreOrder[];
  forecastItems?: ProductionForecastItem[];
  includeForecastDemand?: boolean;
  decimals?: number;
}): AutoProcurementPlan {
  const {
    targetDateIso,
    rawMaterials,
    productRecipes,
    preOrders,
    forecastItems = [],
    includeForecastDemand = true,
    decimals = 2,
  } = params;

  const recipesByProduct = new Map<string, ProductRecipe[]>();
  for (const r of productRecipes) {
    const arr = recipesByProduct.get(r.product_id) || [];
    arr.push(r);
    recipesByProduct.set(r.product_id, arr);
  }

  const reqPreOrderByMat = new Map<string, number>();
  for (const po of preOrders) {
    if (po.status === 'delivered' || po.status === 'cancelled') continue;
    if (po.delivery_date !== targetDateIso) continue;
    for (const item of po.items || []) {
      if (!item.product_id) continue;
      const recs = recipesByProduct.get(item.product_id) || [];
      for (const r of recs) {
        const needed = (Number(item.qty) || 0) * (Number(r.qty_per_unit) || 0);
        if (needed > 0) {
          reqPreOrderByMat.set(r.material_id, (reqPreOrderByMat.get(r.material_id) || 0) + needed);
        }
      }
    }
  }

  const reqForecastByMat = new Map<string, number>();
  if (includeForecastDemand) {
    for (const fi of forecastItems) {
      if (!fi.productId || fi.forecastCounterQty <= 0) continue;
      const recs = recipesByProduct.get(fi.productId) || [];
      for (const r of recs) {
        const needed = fi.forecastCounterQty * (Number(r.qty_per_unit) || 0);
        if (needed > 0) {
          reqForecastByMat.set(r.material_id, (reqForecastByMat.get(r.material_id) || 0) + needed);
        }
      }
    }
  }

  const items: AutoProcurementItem[] = [];
  for (const mat of rawMaterials) {
    const currentStock = Math.max(0, Number(mat.current_stock) || 0);
    const minThreshold = Math.max(0, Number(mat.min_threshold) || 0);
    const unitCost = Math.max(0, Number(mat.unit_cost) || 0);

    const requiredForPreOrders = roundMoney(reqPreOrderByMat.get(mat.id) || 0, 3);
    const requiredForForecast = roundMoney(reqForecastByMat.get(mat.id) || 0, 3);
    const totalRequired = roundMoney(requiredForPreOrders + requiredForForecast, 3);

    const isLowStock = currentStock <= minThreshold;
    const preOrderShortfall = roundMoney(Math.max(0, requiredForPreOrders - currentStock), 3);
    const totalShortfall = roundMoney(Math.max(0, totalRequired - currentStock), 3);
    const minStockRefill = isLowStock
      ? roundMoney(Math.max(0, Math.max(minThreshold * 2, 1) - currentStock), 3)
      : 0;

    // Target enough to cover totalRequired + keep minThreshold buffer when triggered
    const neededWithBuffer =
      totalShortfall > 0
        ? roundMoney(totalRequired + minThreshold - currentStock, 3)
        : minStockRefill;

    const recommendedBuyQty = roundMoney(Math.max(preOrderShortfall, neededWithBuffer), 3);
    if (recommendedBuyQty <= 0) continue;

    let urgency: ProcurementUrgency = 'planned';
    let reasonLabel = 'تغطية إنتاج وتوقع اليوم المستهدف';

    if (preOrderShortfall > 0 || currentStock === 0) {
      urgency = 'critical';
      reasonLabel =
        preOrderShortfall > 0
          ? 'نقص حرج لتغطية حجوزات المناسبات المؤكدة'
          : 'نفاد تام من المخزون (رصيد 0)';
    } else if (isLowStock) {
      urgency = 'high';
      reasonLabel = 'الرصيد تحت الحد الأدنى للتنبيه';
    }

    items.push({
      materialId: mat.id,
      materialName: mat.name,
      category: mat.category,
      unit: mat.unit,
      currentStock: roundMoney(currentStock, 3),
      minThreshold: roundMoney(minThreshold, 3),
      requiredForPreOrders,
      requiredForForecast,
      totalRequired,
      recommendedBuyQty,
      unitCost,
      estimatedCost: roundMoney(recommendedBuyQty * unitCost, decimals),
      urgency,
      reasonLabel,
    });
  }

  const rank: Record<ProcurementUrgency, number> = { critical: 0, high: 1, planned: 2 };
  items.sort((a, b) => rank[a.urgency] - rank[b.urgency] || b.estimatedCost - a.estimatedCost);

  return {
    targetDateIso,
    items,
    totals: {
      criticalCount: items.filter((i) => i.urgency === 'critical').length,
      highCount: items.filter((i) => i.urgency === 'high').length,
      totalItemsCount: items.length,
      totalEstimatedCost: roundMoney(
        items.reduce((s, i) => s + i.estimatedCost, 0),
        decimals
      ),
    },
  };
}

export function buildAutoProcurementWhatsAppMessage(
  items: AutoProcurementItem[],
  tenant: Tenant,
  targetDateIso: string
): string {
  const fmt = (n: number) => formatMoney(n, tenant.currency_code, tenant.currency_symbol);
  const lines = [
    `*${tenant.name_ar}* 📦`,
    `🛒 *طلب توريد خامات ومكونات للمعمل*`,
    `تاريخ الاحتياج: *${targetDateIso}*`,
    '━━━━━━━━━━━━',
    ...items.map(
      (it, idx) =>
        `${idx + 1}. *${it.materialName}*: الكمية المطلوبة *${it.recommendedBuyQty} ${it.unit}*${it.urgency === 'critical' ? ' (عاجل ⚠️)' : ''}`
    ),
    '━━━━━━━━━━━━',
    `التكلفة التقديرية: ${fmt(items.reduce((s, i) => s + i.estimatedCost, 0))}`,
    'نأمل تأكيد التوفر وموعد التوصيل، وشكراً لتعاونكم 🌿',
  ];
  return lines.join('\n');
}
