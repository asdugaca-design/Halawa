import type {
  CreditNote,
  DeliveryRoute,
  Expense,
  Order,
  OrderItem,
  Product,
  ProductionBatch,
  ProductRecipe,
  RawMaterial,
  Stocktake,
  Tenant,
  WasteLog,
} from '../contracts/types';
import { getActivities, getAppPrefs, type AccountsProfile } from './appPrefs';
import { isComputedAppFee } from './channels';
import { getExtras, getSizes, nameWithSize, resolveItemCost, stockLines } from './itemOptions';
import { roundMoney } from './mathEngine';
import { explodeSoldLine } from './productBoxes';

/**
 * Accounts of each activity on its own: a pizzeria, a coffee shop, and a workshop under one roof.
 * Sales, material cost and app commission belong to the activity that sold; rent, salaries and the
 * like are shared, so they are taken once from the total. The final figure equals the monthly P&L.
 */
export interface ActivityData {
  tenant: Pick<Tenant, 'zatca_config' | 'vat_mode' | 'vat_rate'>;
  products: Product[];
  recipes: ProductRecipe[];
  materials: RawMaterial[];
  orders: Order[];
  creditNotes: CreditNote[];
  /** Recorded expenses together with computed card and app fees */
  expenses: Expense[];
  wasteLogs: WasteLog[];
  stocktakes: Stocktake[];
}

export interface AccountRow {
  key: string;
  name: string;
  qty: number;
  net: number;
  cost: number;
  profit: number;
  /** Material cost as % of net sales */
  costPct: number | null;
  /** Sold without a cost on record, so its profit cannot be known */
  missingCost: boolean;
}

export interface ChannelRow {
  name: string;
  orders: number;
  net: number;
  cost: number;
  fee: number;
  profit: number;
}

export interface MaterialRow {
  id: string;
  name: string;
  unit: string;
  /** What the sold items should have used */
  expected: number;
  /** Missing at stocktake (negative: more than recorded) */
  missing: number;
  missingValue: number;
}

export interface ActivityReport {
  id: string;
  name: string;
  icon: string;
  accounts: AccountsProfile;
  net: number;
  cost: number;
  appFees: number;
  profit: number;
  costPct: number | null;
  units: number;
  items: AccountRow[];
  sizes: AccountRow[];
  combos: AccountRow | null;
  extras: { qty: number; net: number };
  free: { qty: number; cost: number };
  channels: ChannelRow[];
  materials: MaterialRow[];
  missingCostNames: string[];
  beans: { name: string; unit: string; cups: number; expectedPerUnit: number; actualPerUnit: number | null } | null;
}

export interface ActivityAccounts {
  reports: ActivityReport[];
  /** Sales in categories not tied to any activity yet */
  unassigned: { net: number; profit: number; categoryIds: string[] } | null;
  /** Rent, salaries, bank fees and the rest, paid once for the whole shop */
  sharedExpenses: number;
  waste: number;
  netProfit: number;
  counted: boolean;
}

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const UNASSIGNED = '';

export function activityOfCategory(tenant: Pick<Tenant, 'zatca_config'>, categoryId: string | undefined): string {
  const prefs = getAppPrefs(tenant);
  const ids = getActivities(prefs.activities).map((a) => a.id);
  if (ids.length === 1) return ids[0];
  const mapped = categoryId ? prefs.category_activity?.[categoryId] : undefined;
  return mapped && ids.includes(mapped) ? mapped : UNASSIGNED;
}

const BEAN_WORDS = new Set(['بن', 'البن', 'قهوة', 'القهوة', 'إسبريسو', 'اسبريسو', 'coffee', 'espresso', 'beans']);
const isBeans = (m: RawMaterial) => m.name.toLowerCase().split(/[\s()\-_/،]+/).some((w) => BEAN_WORDS.has(w));

interface Bucket {
  net: number;
  cost: number;
  fees: number;
  units: number;
  items: Map<string, AccountRow>;
  sizes: Map<string, AccountRow>;
  combos: AccountRow;
  extras: { qty: number; net: number };
  free: { qty: number; cost: number };
  channels: Map<string, ChannelRow>;
  usage: Map<string, number>;
  /** Cups that used each material */
  servings: Map<string, number>;
}

const emptyRow = (key: string, name: string): AccountRow => ({ key, name, qty: 0, net: 0, cost: 0, profit: 0, costPct: null, missingCost: false });

export function computeActivityAccounts(data: ActivityData, inPeriod: (date: string) => boolean, dec = 2): ActivityAccounts {
  const activities = getActivities(getAppPrefs(data.tenant).activities);
  const productById = new Map(data.products.map((p) => [p.id, p]));
  const recipesOf = new Map<string, ProductRecipe[]>();
  for (const r of data.recipes) recipesOf.set(r.product_id, [...(recipesOf.get(r.product_id) || []), r]);
  const r2 = (v: number) => roundMoney(v, dec);

  const buckets = new Map<string, Bucket>();
  const bucketOf = (id: string): Bucket => {
    let b = buckets.get(id);
    if (!b) {
      b = {
        net: 0, cost: 0, fees: 0, units: 0, items: new Map(), sizes: new Map(), combos: emptyRow('combos', 'كومبو'),
        extras: { qty: 0, net: 0 }, free: { qty: 0, cost: 0 }, channels: new Map(), usage: new Map(), servings: new Map(),
      };
      buckets.set(id, b);
    }
    return b;
  };
  activities.forEach((a) => bucketOf(a.id));
  const looseCategories = new Set<string>();
  const addTo = (row: AccountRow, qty: number, net: number, cost: number, missing: boolean) => {
    row.qty += qty;
    row.net += net;
    row.cost += cost;
    row.missingCost ||= missing;
  };

  const soldLines = new Map<string, OrderItem>();
  const addDoc = (
    doc: { id: string; items?: Array<OrderItem | CreditNote['items'][number]>; total: number; vat_amount: number },
    sign: 1 | -1,
    order: Order | undefined
  ) => {
    const lines = doc.items || [];
    const net = Math.max(0, num(doc.total) - num(doc.vat_amount));
    const listTotal = lines.reduce((s, it) => s + num(it.unit_price) * num(it.qty), 0);
    const ratio = listTotal > 0 ? net / listTotal : 0;
    const fee = sign > 0 ? num(order?.sale_info?.fee) : 0;
    const seen = new Set<string>();
    for (const line of lines) {
      const product = productById.get(line.product_id);
      // A returned line knows its price and materials; the options come from the sale it belongs to
      const sold = 'cart_key' in line ? line : soldLines.get(`${order?.id}:${line.item_key}`);
      const activityId = activityOfCategory(data.tenant, product?.category_id);
      const b = bucketOf(activityId);
      if (activityId === UNASSIGNED && product) looseCategories.add(product.category_id);
      const qty = sign * num(line.qty);
      const lineNet = num(line.unit_price) * qty * ratio;
      const lineCost = num(line.unit_cost) * qty;
      const lineFee = net > 0 ? (fee * lineNet) / net : 0;
      const missing = num(line.unit_cost) <= 0;
      b.net += lineNet;
      b.cost += lineCost;
      b.fees += lineFee;
      b.units += qty;

      const size = sold?.modifiers?.find((m) => m.kind === 'size');
      const half = sold?.modifiers?.some((m) => m.kind === 'half');
      const key = half ? `half:${size?.name_ar || ''}` : `${line.product_id || line.name_ar}:${size?.name_ar || ''}`;
      const name = half ? nameWithSize('نص ونص', size?.name_ar) : nameWithSize(product?.name_ar || line.name_ar, size?.name_ar);
      if (!b.items.has(key)) b.items.set(key, emptyRow(key, name));
      addTo(b.items.get(key)!, qty, lineNet, lineCost, missing);
      if (size) {
        const sizeKey = size.name_ar.trim();
        if (!b.sizes.has(sizeKey)) b.sizes.set(sizeKey, emptyRow(sizeKey, sizeKey));
        addTo(b.sizes.get(sizeKey)!, qty, lineNet, lineCost, missing);
      }
      if (product?.box_config?.kind === 'combo') addTo(b.combos, qty, lineNet, lineCost, missing);
      for (const m of getExtras(sold)) {
        b.extras.qty += qty;
        b.extras.net += num(m.price) * qty * ratio;
      }
      // A free item comes back only with its whole line, as its stamps do
      if (sold?.free_qty && (sign > 0 || num(line.qty) >= num(sold.qty))) {
        b.free.qty += sign * num(sold.free_qty);
        b.free.cost += sign * num(sold.free_qty) * num(line.unit_cost);
      }
      for (const u of stockLines(line, recipesOf.get(line.product_id) || [])) {
        b.usage.set(u.material_id, (b.usage.get(u.material_id) || 0) + qty * num(u.qty_per_unit));
        b.servings.set(u.material_id, (b.servings.get(u.material_id) || 0) + qty);
      }

      const channelName = order?.sale_info?.channel_name || 'بدون تحديد';
      const ch = b.channels.get(channelName) || { name: channelName, orders: 0, net: 0, cost: 0, fee: 0, profit: 0 };
      if (sign > 0 && !seen.has(activityId)) ch.orders += 1;
      seen.add(activityId);
      ch.net += lineNet;
      ch.cost += lineCost;
      ch.fee += lineFee;
      b.channels.set(channelName, ch);
    }
  };

  const orderById = new Map(data.orders.map((o) => [o.id, o]));
  const returns = data.creditNotes.filter((c) => inPeriod(c.created_at));
  for (const c of returns) {
    const order = orderById.get(c.original_order_id);
    order?.items?.forEach((it, i) => soldLines.set(`${order.id}:${it.cart_key || `${it.product_id}_${i}`}`, it));
  }
  for (const o of data.orders) if (inPeriod(o.created_at)) addDoc(o, 1, o);
  for (const c of returns) addDoc(c, -1, orderById.get(c.original_order_id));

  // Shortages found when the stock was counted
  const missingQty = new Map<string, { qty: number; value: number }>();
  const counts = data.stocktakes.filter((s) => inPeriod(s.stocktake_date));
  for (const s of counts) {
    for (const it of s.items || []) {
      const row = missingQty.get(it.material_id) || { qty: 0, value: 0 };
      row.qty -= num(it.variance_qty);
      row.value -= num(it.variance_value);
      missingQty.set(it.material_id, row);
    }
  }
  const mainUser = (materialId: string): string => {
    let best = UNASSIGNED;
    let most = 0;
    for (const [id, b] of buckets) {
      const used = b.usage.get(materialId) || 0;
      if (used > most) [best, most] = [id, used];
    }
    return best;
  };

  const finish = (row: AccountRow): AccountRow => ({
    ...row,
    qty: roundMoney(row.qty, 3),
    net: r2(row.net),
    cost: r2(row.cost),
    profit: r2(row.net - row.cost),
    costPct: row.net > 0 && !row.missingCost ? roundMoney((row.cost / row.net) * 100, 1) : null,
  });

  const reports = activities.map((a): ActivityReport => {
    const b = bucketOf(a.id);
    const items = [...b.items.values()].map(finish).filter((i) => i.qty > 0);
    items.sort((x, y) => Number(x.missingCost) - Number(y.missingCost) || y.profit - x.profit);
    const materials = data.materials
      .filter((m) => (b.usage.get(m.id) || 0) > 0 && mainUser(m.id) === a.id)
      .map((m): MaterialRow => {
        const gone = missingQty.get(m.id);
        return {
          id: m.id,
          name: m.name,
          unit: m.unit,
          expected: roundMoney([...buckets.values()].reduce((s, x) => s + (x.usage.get(m.id) || 0), 0), 3),
          missing: roundMoney(gone?.qty || 0, 3),
          missingValue: r2(gone?.value || 0),
        };
      })
      .sort((x, y) => y.missingValue - x.missingValue || y.expected - x.expected);

    // Items without a cost would make the share look better than it is
    const knownNet = b.net - items.filter((i) => i.missingCost).reduce((s, i) => s + i.net, 0);

    const bean = a.accounts === 'coffee' ? data.materials.filter(isBeans).sort((x, y) => (b.usage.get(y.id) || 0) - (b.usage.get(x.id) || 0))[0] : undefined;
    const beanUse = bean ? b.usage.get(bean.id) || 0 : 0;
    const beanCups = bean ? b.servings.get(bean.id) || 0 : 0;
    const beanTaken = beanUse + (bean ? missingQty.get(bean.id)?.qty || 0 : 0);

    return {
      id: a.id,
      name: a.title,
      icon: a.icon,
      accounts: a.accounts,
      net: r2(b.net),
      cost: r2(b.cost),
      appFees: r2(b.fees),
      profit: r2(b.net - b.cost - b.fees),
      costPct: knownNet > 0 ? roundMoney((b.cost / knownNet) * 100, 1) : null,
      units: roundMoney(b.units, 3),
      items,
      sizes: [...b.sizes.values()].map(finish).filter((s) => s.qty > 0).sort((x, y) => y.qty - x.qty),
      combos: b.combos.qty > 0 ? finish(b.combos) : null,
      extras: { qty: roundMoney(b.extras.qty, 3), net: r2(b.extras.net) },
      free: { qty: b.free.qty, cost: r2(b.free.cost) },
      channels: [...b.channels.values()]
        .map((c) => ({ ...c, net: r2(c.net), cost: r2(c.cost), fee: r2(c.fee), profit: r2(c.net - c.cost - c.fee) }))
        .sort((x, y) => y.net - x.net),
      materials,
      missingCostNames: items.filter((i) => i.missingCost).map((i) => i.name),
      beans:
        bean && beanUse > 0
          ? {
              name: bean.name,
              unit: bean.unit,
              cups: Math.round(beanCups),
              expectedPerUnit: Math.round(beanCups / beanUse),
              actualPerUnit: counts.length > 0 && beanTaken > 0 ? Math.round(beanCups / beanTaken) : null,
            }
          : null,
    };
  });

  const loose = buckets.get(UNASSIGNED);
  const sharedExpenses = r2(
    data.expenses.filter((e) => inPeriod(e.expense_date) && !isComputedAppFee(e)).reduce((s, e) => s + Math.max(0, num(e.amount)), 0)
  );
  const waste = r2(data.wasteLogs.filter((w) => inPeriod(w.waste_date)).reduce((s, w) => s + Math.max(0, num(w.total_cost)), 0));
  const looseProfit = loose ? loose.net - loose.cost - loose.fees : 0;
  return {
    reports,
    unassigned: loose && (Math.abs(loose.net) > 0.004 || loose.units !== 0)
      ? { net: r2(loose.net), profit: r2(looseProfit), categoryIds: [...looseCategories] }
      : null,
    sharedExpenses,
    waste,
    netProfit: r2(reports.reduce((s, x) => s + x.profit, 0) + looseProfit - sharedExpenses - waste),
    counted: counts.length > 0,
  };
}

export interface MenuCostRow {
  key: string;
  productId: string;
  name: string;
  /** Selling price before VAT */
  price: number;
  cost: number;
  costPct: number | null;
}

/** What each item and size costs at today's material prices, whether it sold or not */
export function computeMenuCosts(data: Pick<ActivityData, 'tenant' | 'products' | 'recipes' | 'materials'>, activityId: string, dec = 2): MenuCostRow[] {
  const { tenant } = data;
  const vat = tenant.vat_mode === 'inclusive' ? 1 + num(tenant.vat_rate) / 100 : 1;
  return data.products
    .filter((p) => p.available && activityOfCategory(tenant, p.category_id) === activityId)
    .flatMap((p) => {
      const sizes = getSizes(p);
      return (sizes.length > 0 ? sizes : [undefined]).map((size): MenuCostRow => {
        const price = roundMoney((num(p.price) + num(size?.price)) / vat, dec);
        const live = resolveItemCost({ product_id: p.id, modifiers: size ? [size] : [], removals: [] }, data, dec);
        const cost = roundMoney(live ?? num(p.cost), dec);
        return {
          key: `${p.id}:${size?.id || ''}`,
          productId: p.id,
          name: nameWithSize(p.name_ar, size?.name_ar),
          price,
          cost,
          costPct: cost > 0 && price > 0 ? roundMoney((cost / price) * 100, 1) : null,
        };
      });
    })
    .sort((a, b) => Number(a.costPct === null) - Number(b.costPct === null) || (b.costPct ?? 0) - (a.costPct ?? 0));
}

export interface WorkshopBoard {
  batches: number;
  planned: number;
  produced: number;
  shrinkagePct: number | null;
  productionCost: number;
  rows: Array<{ key: string; name: string; unit: string; produced: number; sold: number; wasted: number; left: number }>;
  /** Cash couriers collected and have not handed over */
  courierCash: number;
  openRoutes: number;
}

export function computeWorkshopBoard(
  data: Pick<ActivityData, 'products' | 'orders' | 'creditNotes' | 'wasteLogs'> & { batches: ProductionBatch[]; routes: DeliveryRoute[] },
  inPeriod: (date: string) => boolean,
  dec = 2
): WorkshopBoard {
  const productById = new Map(data.products.map((p) => [p.id, p]));
  const batches = data.batches.filter((b) => inPeriod(b.production_date));
  const rows = new Map<string, WorkshopBoard['rows'][number]>();
  // Only what the workshop made is followed; bought-in items have no batch to compare with
  for (const b of batches) {
    const key = b.product_id || b.product_name.trim();
    const row = rows.get(key) || { key, name: b.product_name, unit: b.unit, produced: 0, sold: 0, wasted: 0, left: 0 };
    row.produced += num(b.actual_qty);
    rows.set(key, row);
  }
  const sell = (items: Array<OrderItem | CreditNote['items'][number]> | undefined, sign: 1 | -1) => {
    for (const line of (items || []).flatMap((i) => explodeSoldLine(i, productById))) {
      const row = rows.get(line.product_id || '') || rows.get(line.name_ar.trim());
      if (row) row.sold += sign * num(line.qty);
    }
  };
  data.orders.filter((o) => inPeriod(o.created_at)).forEach((o) => sell(o.items, 1));
  data.creditNotes.filter((c) => inPeriod(c.created_at)).forEach((c) => sell(c.items, -1));
  for (const w of data.wasteLogs) {
    if (w.kind !== 'product' || !inPeriod(w.waste_date)) continue;
    const row = rows.get(w.item_id || '') || rows.get(w.item_name.trim());
    if (row) row.wasted += num(w.qty);
  }
  const planned = batches.reduce((s, b) => s + num(b.planned_qty), 0);
  const produced = batches.reduce((s, b) => s + num(b.actual_qty), 0);
  const openRoutes = data.routes.filter((x) => !x.driver_settled && num(x.total_cash_collected) > 0);
  const q = (v: number) => roundMoney(v, 3);
  return {
    batches: batches.length,
    planned: q(planned),
    produced: q(produced),
    shrinkagePct: planned > 0 ? roundMoney(((planned - produced) / planned) * 100, 1) : null,
    productionCost: roundMoney(batches.reduce((s, b) => s + num(b.bom_cost_total), 0), dec),
    rows: [...rows.values()]
      .map((x) => ({ ...x, produced: q(x.produced), sold: q(x.sold), wasted: q(x.wasted), left: q(x.produced - x.sold - x.wasted) }))
      .sort((a, b) => b.produced - a.produced),
    courierCash: roundMoney(openRoutes.reduce((s, x) => s + num(x.total_cash_collected), 0), dec),
    openRoutes: openRoutes.length,
  };
}

