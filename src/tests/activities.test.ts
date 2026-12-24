import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import type { CreditNote, Order, OrderItem, Product, ProductModifier, RawMaterial, Tenant } from '../contracts/types';
import { computeActivityAccounts, computeMenuCosts, computeWorkshopBoard } from '../services/activityAccounts';
import { ALL_SWITCHES, getActivityPrefs, getAppPrefs, isFeatureOn, OPTIONAL_SWITCHES, previewSwitches, toggleSwitch } from '../services/appPrefs';
import { getAppAmount, getCardAmount, withCardFees } from '../services/cardFees';
import { buildChannelInfo, getActiveChannel, getChannelOptions } from '../services/channels';
import { getExpensePresets, QUICK_SWEETS_EXPENSE_PRESETS } from '../services/expenseHelpers';
import { computeMonthlyPnlAndBreakEven } from '../services/financialAnalysis';
import {
  buildOptionItem,
  getHalfCandidates,
  makeHalf,
  needsChoice,
  resolveItemUses,
  stockLines,
  visibleModifiers,
  type OptionData,
} from '../services/itemOptions';
import { computeShiftMetrics } from '../services/mathEngine';
import { prepCost, prepShortages } from '../services/prep';
import { isSweetsOrBakeryBusiness } from '../services/sweetsMode';
import { computeStamps } from '../services/stamps';
import { usePosStore } from '../stores/posStore';

const shop = (app_prefs?: Record<string, unknown>) =>
  ({ id: 't', vat_mode: 'exclusive', vat_rate: 15, currency_code: 'SAR', menu_design: { disableTables: true }, zatca_config: app_prefs ? { app_prefs } : {} }) as unknown as Tenant;
const mat = (id: string, unit_cost: number, name = id, current_stock = 100) =>
  ({ id, name, unit: 'كجم', unit_cost, current_stock, branch_id: 'b' }) as unknown as RawMaterial;
const mod = (id: string, price: number, more: Partial<ProductModifier> = {}): ProductModifier => ({ id, name_ar: id, name_en: id, price, cost: 0, ...more });
const product = (id: string, price: number, cost: number, more: Partial<Product> = {}) =>
  ({ id, name_ar: id, name_en: id, category_id: 'c1', price, cost, available: true, modifiers: [], removals: [], tags: {}, ...more }) as unknown as Product;

const size = (id: string, name: string, price: number, factor: number, dough: number, cheese: number) =>
  mod(id, price, { name_ar: name, name_en: '', kind: 'size', group: 'المقاس', extra_factor: factor, uses: [{ material_id: 'dough', qty: dough }, { material_id: 'cheese', qty: cheese }] });
const margherita = product('مارجريتا', 20, 4, {
  tags: { half: true } as Product['tags'],
  modifiers: [size('m-s', 'وسط', 0, 1, 1, 0.1), size('m-l', 'كبير', 15, 2, 2, 0.2), mod('جبن', 5, { uses: [{ material_id: 'cheese', qty: 0.05 }] })],
});
const pepperoni = product('بيبروني', 26, 6, {
  tags: { half: true } as Product['tags'],
  modifiers: [size('p-s', 'وسط', 0, 1, 1, 0.1), mod('p-l', 18, { name_ar: 'كبير', kind: 'size', group: 'المقاس', uses: [{ material_id: 'dough', qty: 2 }, { material_id: 'cheese', qty: 0.2 }, { material_id: 'pep', qty: 0.1 }] })],
});
const burger = product('برجر', 20, 6, { removals: [{ id: 'no-onion', name_ar: 'بدون بصل', name_en: '', material_ids: ['onion'] }] });
const cola = product('كولا', 4, 1.5);
const juice = product('عصير', 6, 2);
const combo = product('كومبو', 25, 7.5, {
  box_config: { kind: 'combo', components: [{ product_id: 'برجر', qty: 1 }], packaging: [] },
  modifiers: [mod('d1', 0, { group: 'المشروب', product_id: 'كولا' }), mod('d2', 2, { group: 'المشروب', product_id: 'عصير' })],
});
const data: OptionData = {
  products: [margherita, pepperoni, burger, cola, juice, combo],
  materials: [mat('dough', 2), mat('cheese', 20), mat('pep', 30), mat('beef', 40), mat('onion', 5), mat('can', 1.5)],
  recipes: [
    { product_id: 'مارجريتا', material_id: 'dough', qty_per_unit: 1 },
    { product_id: 'برجر', material_id: 'beef', qty_per_unit: 0.15 },
    { product_id: 'برجر', material_id: 'onion', qty_per_unit: 0.02 },
    { product_id: 'كومبو', material_id: 'beef', qty_per_unit: 0.15 },
    { product_id: 'كومبو', material_id: 'onion', qty_per_unit: 0.02 },
    { product_id: 'كولا', material_id: 'can', qty_per_unit: 1 },
  ],
};
const pick = (p: Product, ...ids: string[]) => p.modifiers.filter((m) => ids.includes(m.id));
const usesOf = (i: OrderItem) => Object.fromEntries((resolveItemUses(i, data) || []).map((u) => [u.material_id, u.qty]));

describe('activities and switches', () => {
  it('keeps new switches off for shops that never chose them', () => {
    expect(OPTIONAL_SWITCHES.some((f) => isFeatureOn(shop(), f.key))).toBe(false);
    expect(OPTIONAL_SWITCHES.some((f) => isFeatureOn(shop({ pos_view: 'simple', off: ['boxes'] }), f.key))).toBe(false);
    expect(new Set(ALL_SWITCHES.map((f) => f.key)).size).toBe(ALL_SWITCHES.length);
  });

  it('joins what two activities need, and previews it exactly', () => {
    const next = getActivityPrefs(['pizza', 'workshop']);
    const t = shop({ pos_view: 'simple', ...next });
    for (const k of ['halfHalf', 'sizes', 'production', 'delivery'] as const) expect(isFeatureOn(t, k)).toBe(true);
    expect(isFeatureOn(t, 'stamps')).toBe(false);
    const before = getAppPrefs(shop());
    const { shown, hidden } = previewSwitches(before, next);
    expect(shown).toContain('halfHalf');
    for (const f of ALL_SWITCHES) {
      const was = isFeatureOn(shop(), f.key);
      const now = isFeatureOn(t, f.key);
      expect(shown.includes(f.key)).toBe(!was && now);
      expect(hidden.includes(f.key)).toBe(was && !now);
    }
  });

  it('flips old and new switches alike', () => {
    let p = getAppPrefs(shop());
    p = toggleSwitch(toggleSwitch(p, 'sizes'), 'boxes');
    expect(isFeatureOn(shop({ ...p }), 'sizes')).toBe(true);
    expect(isFeatureOn(shop({ ...p }), 'boxes')).toBe(false);
    p = toggleSwitch(toggleSwitch(p, 'sizes'), 'boxes');
    expect(isFeatureOn(shop({ ...p }), 'sizes')).toBe(false);
    expect(isFeatureOn(shop({ ...p }), 'boxes')).toBe(true);
  });

  it('does not call a pizzeria without tables a sweets shop', () => {
    expect(isSweetsOrBakeryBusiness(shop())).toBe(true);
    expect(isSweetsOrBakeryBusiness(shop({ activities: ['pizza'] }))).toBe(false);
    expect(isSweetsOrBakeryBusiness(shop({ activities: ['pizza', 'workshop'] }))).toBe(true);
  });

  it('offers expenses that fit the activity', () => {
    expect(getExpensePresets(shop())).toBe(QUICK_SWEETS_EXPENSE_PRESETS);
    const labels = (p: Record<string, unknown>) => getExpensePresets(shop(p)).map((e) => e.title).join();
    expect(labels({ activities: ['coffee'] })).toContain('ماكينة القهوة');
    expect(labels({ activities: ['pizza'] })).toContain('عمولة تطبيقات');
    expect(labels({ activities: ['pizza'], on: ['deliveryApps'] })).not.toContain('عمولة تطبيقات');
  });
});

describe('sizes, halves, extras and combos', () => {
  const large = pick(margherita, 'm-l');

  it('prices, names and costs a size with its own recipe', () => {
    const i = buildOptionItem(margherita, large, [], '', 1, 2, data);
    expect(i).toMatchObject({ name_ar: 'مارجريتا (كبير)', unit_price: 35, unit_cost: 8 });
    expect(usesOf(i)).toEqual({ dough: 2, cheese: 0.2 });
    expect(visibleModifiers(i.modifiers)).toHaveLength(0);
  });

  it('takes more cheese for an extra on a large than on a medium', () => {
    const onLarge = buildOptionItem(margherita, [...large, ...pick(margherita, 'جبن')], [], '', 1, 2, data);
    const onMedium = buildOptionItem(margherita, pick(margherita, 'm-s', 'جبن'), [], '', 1, 2, data);
    expect(usesOf(onLarge).cheese).toBeCloseTo(0.3);
    expect(usesOf(onMedium).cheese).toBeCloseTo(0.15);
    expect(onLarge.unit_cost).toBe(10);
    expect(onLarge.unit_price).toBe(40);
  });

  it('follows a new cheese price on every size', () => {
    const dearer = { ...data, materials: data.materials.map((m) => (m.id === 'cheese' ? { ...m, unit_cost: 40 } : m)) };
    expect(buildOptionItem(margherita, large, [], '', 1, 2, dearer).unit_cost).toBe(12);
    expect(buildOptionItem(margherita, pick(margherita, 'm-s'), [], '', 1, 2, dearer).unit_cost).toBe(6);
  });

  it('sells half and half at the dearer price, or the average, and at half the cost of each', () => {
    expect(getHalfCandidates(margherita, large[0], data.products).map((p) => p.id)).toEqual(['بيبروني']);
    const dear = buildOptionItem(margherita, [...large, makeHalf(margherita, large[0], pepperoni, 'max')], [], '', 1, 2, data);
    expect(dear.unit_price).toBe(44);
    expect(dear.unit_cost).toBe(9.5);
    expect(usesOf(dear)).toEqual({ dough: 2, cheese: 0.2, pep: 0.05 });
    const avg = buildOptionItem(margherita, [...large, makeHalf(margherita, large[0], pepperoni, 'avg')], [], '', 1, 2, data);
    expect(avg.unit_price).toBe(39.5);
    // Starting from the dearer half gives the same price
    const pepLarge = pick(pepperoni, 'p-l');
    expect(buildOptionItem(pepperoni, [...pepLarge, makeHalf(pepperoni, pepLarge[0], margherita, 'max')], [], '', 1, 2, data).unit_price).toBe(44);
  });

  it('leaves the onion in stock when the customer does not want it', () => {
    const i = buildOptionItem(burger, [], burger.removals, '', 1, 2, data);
    expect(usesOf(i)).toEqual({ beef: 0.15 });
    expect(i.unit_cost).toBe(5.9);
    expect(resolveItemUses(buildOptionItem(burger, [], [], '', 1, 2, data), data)).toBeNull();
  });

  it('adds the chosen drink to a combo, in price, cost and stock', () => {
    expect(needsChoice(combo)).toBe(true);
    const plain = buildOptionItem(combo, [], [], '', 1, 2, data);
    expect(plain).toMatchObject({ unit_price: 25, unit_cost: 9 });
    expect(usesOf(plain)).toEqual({ beef: 0.15, onion: 0.02, can: 1 });
    expect(buildOptionItem(combo, pick(combo, 'd2'), [], '', 1, 2, data)).toMatchObject({ unit_price: 27, unit_cost: 9.5 });
  });

  it('follows meat prices for a burger costed from its recipe, alone and inside a combo', () => {
    const auto = { ...burger, cost: 1, tags: { ...burger.tags, auto_cost: true } };
    const at = (beef: number): OptionData => ({
      ...data,
      products: data.products.map((p) => (p.id === auto.id ? auto : p)),
      materials: data.materials.map((m) => (m.id === 'beef' ? { ...m, unit_cost: beef } : m)),
    });
    expect(buildOptionItem(auto, [], [], '', 1, 2, at(40)).unit_cost).toBe(6.1);
    expect(buildOptionItem(auto, [], [], '', 1, 2, at(60)).unit_cost).toBe(9.1);
    expect(buildOptionItem(auto, [], auto.removals, '', 1, 2, at(60)).unit_cost).toBe(9);
    expect(buildOptionItem(combo, [], [], '', 1, 2, at(60)).unit_cost).toBe(10.6);
    // A cost typed by hand stays as it is
    expect(buildOptionItem(burger, [], [], '', 1, 2, { ...data, materials: at(60).materials }).unit_cost).toBe(6);
  });

  it('uses the recorded materials, or the plain recipe when none were recorded', () => {
    expect(stockLines({ product_id: 'برجر', uses: [{ material_id: 'beef', qty: 0.3 }] }, data.recipes)).toEqual([{ material_id: 'beef', qty_per_unit: 0.3 }]);
    expect(stockLines({ product_id: 'برجر' }, data.recipes)).toHaveLength(2);
    expect(stockLines({ product_id: 'برجر', uses: [] }, data.recipes)).toHaveLength(0);
  });
});

describe('order channels and app commission', () => {
  const t = shop({ on: ['channels', 'deliveryApps'], delivery_apps: [{ id: 'x', name: 'تطبيق', rate: 20 }] });

  it('records the commission once, at the rate of the day', () => {
    expect(getChannelOptions(shop())).toHaveLength(0);
    expect(getActiveChannel(shop(), '', 'takeaway')).toBeUndefined();
    expect(getActiveChannel(t, '', 'takeaway')?.id).toBe('takeaway');
    expect(buildChannelInfo(getActiveChannel(t, 'app:x', 'takeaway'), 50)).toEqual({ channel: 'app:x', channel_name: 'تطبيق', fee_rate: 20, fee: 10 });
  });

  it('counts app money apart from the card terminal, and its fee in every profit figure', () => {
    const o = { id: 'o', branch_id: 'b', payment_method: 'card', total: 115, created_at: '2026-12-01T10:00:00', sale_info: { channel: 'app:x', fee: 20 } } as unknown as Order;
    expect([getCardAmount(o), getAppAmount(o)]).toEqual([0, 115]);
    const fees = withCardFees([], { tenant: t, orders: [o], customerPayments: [] });
    expect(fees).toHaveLength(1);
    expect(fees[0].amount).toBe(20);
  });
});

describe('payment follows the order type', () => {
  const at = () => [usePosStore.getState().channel, usePosStore.getState().paymentMethod];
  const item = { product_id: 'x', cart_key: 'x', qty: 1, unit_price: 5 } as OrderItem;

  it('never leaves the next cash sale marked as card after an app order is set aside', () => {
    const pos = usePosStore.getState();
    pos.resetSessionState();
    usePosStore.setState({ cart: [item] });
    pos.setChannel('app:x');
    expect(at()).toEqual(['app:x', 'card']);
    pos.clearCart();
    expect(at()).toEqual(['', 'cash']);
    pos.undoClearCart();
    expect(at()).toEqual(['app:x', 'card']);
    pos.loadOrderForReorder({ id: 'o', order_type: 'takeaway', items: [item] } as unknown as Order);
    expect(at()).toEqual(['', 'cash']);
    pos.loadHeldOrder({ id: 'h', tenant_id: 't', order_type: 'takeaway', channel: 'app:x', items: [item] } as never);
    expect(at()).toEqual(['app:x', 'card']);
  });

  it('leaves a card sale alone when no app is involved', () => {
    const pos = usePosStore.getState();
    pos.resetSessionState();
    pos.setPaymentMethod('card');
    pos.setChannel('takeaway');
    pos.clearCart();
    expect(at()).toEqual(['', 'card']);
    pos.resetSessionState();
  });
});

describe('shift close', () => {
  it('tells the cashier how much of the card total never touched the terminal', () => {
    const shift = { id: 's', status: 'open', opening_cash: 100, cash_movements: [] } as never;
    const o = (id: string, payment_method: string, total: number, channel?: string) => ({ id, shift_id: 's', payment_method, total, items: [], sale_info: channel ? { channel } : {} }) as unknown as Order;
    const m = computeShiftMetrics(shift, [o('1', 'cash', 50), o('2', 'card', 30), o('3', 'card', 20, 'app:x')], []);
    expect(m).toMatchObject({ card_sales: 50, app_sales: 20, expected_cash: 150 });
    expect(computeShiftMetrics(shift, [o('2', 'card', 30)], [])).not.toHaveProperty('app_sales');
  });
});

describe('stamp card', () => {
  const latte = { product_id: 'l', cart_key: 'l', qty: 1, unit_price: 14 } as OrderItem;
  const cake = { product_id: 'k', cart_key: 'k', qty: 1, unit_price: 9 } as OrderItem;
  const products = [{ id: 'l', category_id: 'drinks' }, { id: 'k', category_id: 'cakes' }];
  const config = { target: 9, category_ids: ['drinks'] };

  it('gives the tenth cup free and starts again', () => {
    const early = computeStamps({ config, items: [latte], products, saved: 8, useFree: true });
    expect(early).toMatchObject({ canUse: false, earned: 1, discount: 0 });
    expect(computeStamps({ config, items: [latte, cake], products, saved: 9, useFree: true })).toMatchObject({ canUse: true, earned: 0, used: 9, discount: 14, freeKey: 'l' });
    expect(computeStamps({ config, items: [{ ...latte, qty: 10 }], products, saved: 0, useFree: true })).toMatchObject({ earned: 9, used: 9 });
    expect(computeStamps({ config, items: [cake], products, saved: 20, useFree: true }).eligible).toBe(0);
  });
});

describe('kitchen preparations', () => {
  it('prices a batch and warns about missing stock', () => {
    const mats = [mat('flour', 3, 'دقيق', 10), mat('yeast', 20, 'خميرة', 0.05)];
    const lines = [{ material_id: 'flour', qty: 10 }, { material_id: 'yeast', qty: 0.1 }];
    expect(prepCost(lines, mats)).toBe(32);
    expect(prepShortages(lines, mats).map((m) => m.id)).toEqual(['yeast']);
  });
});

describe('accounts of each activity', () => {
  const beans = mat('beans', 100, 'بن برازيلي');
  const latte = product('لاتيه', 10, 2, { category_id: 'c2', modifiers: [mod('l-s', 0, { name_ar: 'صغير', kind: 'size', group: 'المقاس', uses: [{ material_id: 'beans', qty: 0.02 }] })] });
  const free = product('كيك', 10, 0, { category_id: 'c3' });
  const all: OptionData = { ...data, products: [...data.products, latte, free], materials: [...data.materials, beans] };
  const t = shop({ activities: ['pizza', 'coffee'], category_activity: { c1: 'pizza', c2: 'coffee' } });
  const line = (p: Product, mods: ProductModifier[], qty: number, more: Partial<OrderItem> = {}) => {
    const i = buildOptionItem(p, mods, [], '', qty, 2, all);
    const uses = resolveItemUses(i, all);
    return { ...i, ...(uses ? { uses } : {}), ...more };
  };
  const order = (id: string, items: OrderItem[], net: number, info: Order['sale_info'] = {}) =>
    ({
      id, branch_id: 'b', created_at: '2026-12-05T12:00:00', items, total: net * 1.15, vat_amount: net * 0.15, payment_method: 'cash',
      total_cost: items.reduce((s, i) => s + i.unit_cost * i.qty, 0), sale_info: info,
    }) as unknown as Order;
  const large = line(margherita, pick(margherita, 'm-l'), 2);
  const orders = [
    order('a', [large, line(latte, [], 1)], 80, { channel: 'app:x', channel_name: 'تطبيق', fee: 16 }),
    order('b', [line(latte, [], 10, { free_qty: 1 })], 90),
    order('c', [line(free, [], 1)], 10),
  ];
  const back = [{ id: 'r', original_order_id: 'a', created_at: '2026-12-06T10:00:00', total: 35 * 1.15, vat_amount: 35 * 0.15, total_cost: 8, items: [{ item_key: large.cart_key, product_id: 'مارجريتا', name_ar: 'مارجريتا (كبير)', qty: 1, unit_price: 35, unit_cost: 8, uses: large.uses }] }] as unknown as CreditNote[];
  const recorded = [{ id: 'rent', branch_id: 'b', amount: 30, expense_date: '2026-12-01', category: 'إيجار', title: 'إيجار', cost_type: 'fixed' }] as never[];
  const expenses = withCardFees(recorded, { tenant: t, orders, customerPayments: [] });
  const wasteLogs = [{ total_cost: 5, waste_date: '2026-12-03', kind: 'raw' }] as never[];
  const stocktakes = [{ stocktake_date: '2026-12-20', items: [{ material_id: 'beans', variance_qty: -0.055, variance_value: -5.5 }] }] as never[];
  const input = { tenant: t, products: all.products, recipes: all.recipes as never[], materials: all.materials, orders, creditNotes: back, expenses, wasteLogs, stocktakes };
  const acc = computeActivityAccounts(input, (d) => d.startsWith('2026-12'));
  const [pizza, coffee] = acc.reports;

  it('splits sales, cost and commission by activity', () => {
    expect(pizza).toMatchObject({ id: 'pizza', net: 35, cost: 8, appFees: 14 });
    expect(coffee).toMatchObject({ id: 'coffee', net: 100, cost: 22, appFees: 2, costPct: 22 });
    expect(pizza.items[0]).toMatchObject({ name: 'مارجريتا (كبير)', qty: 1, net: 35 });
    expect(pizza.channels.find((c) => c.name === 'تطبيق')).toMatchObject({ orders: 1, fee: 14 });
  });

  it('shows sales whose category has no activity, instead of losing them', () => {
    expect(acc.unassigned).toMatchObject({ net: 10, categoryIds: ['c3'] });
  });

  it('ends with the same net profit as the monthly report', () => {
    const pnl = computeMonthlyPnlAndBreakEven({
      monthKey: '2026-12', todayIso: '2026-12-24', orders, creditNotes: back, expenses, purchases: [], wasteLogs, products: all.products,
      vatMode: 'exclusive', vatRate: 15, workingDays: 30, fixedOverheadOverride: null, decimals: 2,
    });
    expect(acc.netProfit).toBe(pnl.operatingNetProfit);
    expect(acc.sharedExpenses).toBe(30);
  });

  it('tells how many cups a kilo of beans really made', () => {
    expect(coffee.beans).toMatchObject({ cups: 11, expectedPerUnit: 50, actualPerUnit: 40 });
    expect(coffee.free).toEqual({ qty: 1, cost: 2 });
    expect(coffee.materials[0]).toMatchObject({ id: 'beans', missing: 0.055, missingValue: 5.5 });
  });

  it('never shows a profit for an item without a cost', () => {
    const one = computeActivityAccounts({ ...input, tenant: shop({ activities: ['coffee'] }) }, () => true);
    expect(one.unassigned).toBeNull();
    expect(one.reports[0].missingCostNames).toEqual(['كيك']);
    expect(one.reports[0].items.find((i) => i.name === 'كيك')?.costPct).toBeNull();
    expect(one.netProfit).toBe(acc.netProfit);
  });

  it('lists the cost of every size at today prices', () => {
    const menu = computeMenuCosts(input, 'pizza');
    expect(menu.find((m) => m.name === 'مارجريتا (كبير)')).toMatchObject({ price: 35, cost: 8 });
    expect(menu.find((m) => m.name === 'مارجريتا (وسط)')).toMatchObject({ price: 20, cost: 4 });
  });

  it('compares what the workshop made with what was sold', () => {
    const board = computeWorkshopBoard(
      {
        ...input,
        batches: [{ product_id: 'لاتيه', product_name: 'لاتيه', unit: 'حبة', planned_qty: 20, actual_qty: 18, bom_cost_total: 40, production_date: '2026-12-05' }] as never[],
        routes: [{ driver_settled: false, total_cash_collected: 70 }, { driver_settled: true, total_cash_collected: 10 }] as never[],
      },
      () => true
    );
    expect(board).toMatchObject({ shrinkagePct: 10, productionCost: 40, courierCash: 70, openRoutes: 1 });
    expect(board.rows[0]).toMatchObject({ produced: 18, sold: 11, left: 7 });
  });
});
