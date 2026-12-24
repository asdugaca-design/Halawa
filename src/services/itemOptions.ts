import type {
  MaterialUse,
  OrderItem,
  Product,
  ProductModifier,
  ProductRecipe,
  ProductRemoval,
  RawMaterial,
} from '../contracts/types';
import { buildCustomizedOrderItem } from './formatters';
import { roundMoney } from './mathEngine';
import { computeBoxCost } from './productBoxes';

/**
 * Sizes, choice groups, half-and-half and combo choices. All of them are product modifiers, so prices,
 * the online menu, tickets and receipts treat them like any add-on. This file adds what is special:
 * one choice per group, the materials each choice takes from stock, and what the sold item really cost.
 */
export interface OptionData {
  products: Product[];
  recipes: Array<Pick<ProductRecipe, 'product_id' | 'material_id' | 'qty_per_unit'>>;
  /** Materials of the selling branch */
  materials: RawMaterial[];
}

type Configurable = Pick<Product, 'modifiers'>;
type Chosen = Pick<OrderItem, 'product_id' | 'modifiers' | 'removals'>;

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const list = (p: Configurable | null | undefined): ProductModifier[] => (Array.isArray(p?.modifiers) ? p.modifiers : []);

export const getSizes = (p: Configurable | null | undefined): ProductModifier[] => list(p).filter((m) => m.kind === 'size');
export const getExtras = (p: Configurable | null | undefined): ProductModifier[] =>
  list(p).filter((m) => !m.kind && !m.group);

export function getChoiceGroups(p: Configurable | null | undefined): Array<{ name: string; options: ProductModifier[] }> {
  const groups = new Map<string, ProductModifier[]>();
  for (const m of list(p)) {
    if (m.kind || !m.group) continue;
    groups.set(m.group, [...(groups.get(m.group) || []), m]);
  }
  return Array.from(groups, ([name, options]) => ({ name, options }));
}

/** The cashier must pick something before this item can be added */
export function needsChoice(p: Configurable | null | undefined): boolean {
  return getSizes(p).length > 1 || getChoiceGroups(p).some((g) => g.options.length > 1);
}

/** Fills in the first size and the first option of every group left empty */
export function withDefaultChoices(p: Configurable, chosen: ProductModifier[]): ProductModifier[] {
  const sizes = getSizes(p);
  const size = chosen.find((m) => m.kind === 'size') || sizes[0];
  const groups = getChoiceGroups(p).flatMap((g) => (chosen.some((m) => m.group === g.name) ? [] : g.options[0]));
  return [...(size ? [size] : []), ...groups, ...chosen.filter((m) => m !== size)];
}

/** The size is part of the item's name, so it is not repeated among its add-ons */
export function visibleModifiers<T extends Pick<ProductModifier, 'kind'>>(modifiers: T[] | null | undefined): T[] {
  return (modifiers || []).filter((m) => m.kind !== 'size');
}

export function nameWithSize(name: string, size: string | undefined): string {
  return size && !name.endsWith(`(${size})`) ? `${name} (${size})` : name;
}

/** The same size in the other half, or null when the two cannot be joined */
function matchingSize(other: Product, size: ProductModifier | undefined): ProductModifier | undefined | null {
  const sizes = getSizes(other);
  if (!size) return sizes.length === 0 ? undefined : null;
  return sizes.find((s) => s.name_ar.trim() === size.name_ar.trim()) || null;
}

export function getHalfCandidates(product: Product, size: ProductModifier | undefined, products: Product[]): Product[] {
  if (!product.tags?.half) return [];
  return products.filter(
    (p) => p.id !== product.id && p.available && p.tags?.half && matchingSize(p, size) !== null
  );
}

export function makeHalf(
  product: Product,
  size: ProductModifier | undefined,
  other: Product,
  mode: 'max' | 'avg',
  decimals = 2
): ProductModifier {
  const otherSize = matchingSize(other, size) || undefined;
  const gap = num(other.price) + num(otherSize?.price) - num(product.price) - num(size?.price);
  return {
    id: `half:${other.id}`,
    kind: 'half',
    product_id: other.id,
    name_ar: `نصها ${other.name_ar}`,
    name_en: `Half ${other.name_en || other.name_ar}`,
    price: roundMoney(mode === 'avg' ? gap / 2 : Math.max(0, gap), decimals),
    cost: 0,
  };
}

function recipeOf(productId: string, data: OptionData): MaterialUse[] {
  return data.recipes
    .filter((r) => r.product_id === productId)
    .map((r) => ({ material_id: r.material_id, qty: num(r.qty_per_unit) }));
}

function baseUses(productId: string, size: ProductModifier | undefined, data: OptionData): MaterialUse[] {
  // A size written in another branch lists that branch's materials; the plain recipe covers this one
  return size?.uses?.some((u) => data.materials.some((m) => m.id === u.material_id)) ? size.uses : recipeOf(productId, data);
}

/** Today's version of a choice, so a recipe corrected after the item was added still counts */
function currentModifier(m: ProductModifier, product: Product | undefined): ProductModifier {
  return list(product).find((x) => x.id === m.id) || m;
}

interface Parts {
  product: Product | undefined;
  size: ProductModifier | undefined;
  half: { product: Product; size: ProductModifier | undefined } | null;
  extras: ProductModifier[];
  removed: Set<string>;
  factor: number;
}

function split(item: Chosen, data: OptionData): Parts {
  const product = data.products.find((p) => p.id === item.product_id);
  const mods = (item.modifiers || []).map((m) => currentModifier(m, product));
  const size = mods.find((m) => m.kind === 'size');
  const halfMod = mods.find((m) => m.kind === 'half');
  const other = halfMod ? data.products.find((p) => p.id === halfMod.product_id) : undefined;
  const removed = new Set(
    (item.removals || []).flatMap(
      (r) => (product?.removals || []).find((x) => x.id === r.id)?.material_ids || r.material_ids || []
    )
  );
  return {
    product,
    size,
    half: other ? { product: other, size: matchingSize(other, size) || undefined } : null,
    extras: mods.filter((m) => !m.kind),
    removed,
    factor: num(size?.extra_factor) > 0 ? num(size?.extra_factor) : 1,
  };
}

/** Whether this item takes something other than its plain recipe */
function isSpecial(p: Parts): boolean {
  return Boolean(p.size || p.half || p.removed.size > 0 || p.extras.some((m) => m.uses?.length || m.product_id));
}

/** What one sold unit takes from this branch's stock, or null when its plain recipe already says it */
export function resolveItemUses(item: Chosen, data: OptionData): MaterialUse[] | null {
  const parts = split(item, data);
  if (!isSpecial(parts)) return null;
  const known = new Set(data.materials.map((m) => m.id));
  const totals = new Map<string, number>();
  const add = (uses: MaterialUse[], times: number, skip?: Set<string>) => {
    for (const u of uses) {
      if (!known.has(u.material_id) || skip?.has(u.material_id)) continue;
      const qty = num(u.qty) * times;
      if (qty > 0) totals.set(u.material_id, (totals.get(u.material_id) || 0) + qty);
    }
  };
  const share = parts.half ? 0.5 : 1;
  add(baseUses(item.product_id, parts.size, data), share, parts.removed);
  if (parts.half) add(baseUses(parts.half.product.id, parts.half.size, data), share, parts.removed);
  for (const m of parts.extras) {
    if (m.product_id) add(recipeOf(m.product_id, data), 1);
    else add(m.uses || [], parts.factor);
  }
  return Array.from(totals, ([material_id, qty]) => ({ material_id, qty: roundMoney(qty, 4) }));
}

/** Cost of the listed materials at today's prices, or null when any of them has no price here */
export function costOfUses(uses: MaterialUse[] | undefined, materials: RawMaterial[]): number | null {
  const here = (uses || []).flatMap((u) => {
    const mat = materials.find((m) => m.id === u.material_id);
    return mat ? [{ qty: num(u.qty), cost: num(mat.unit_cost) }] : [];
  });
  if (here.length === 0 || here.some((x) => x.cost <= 0)) return null;
  return here.reduce((s, x) => s + x.qty * x.cost, 0);
}

/** The cost follows material prices, for the item itself or for something inside its box */
function followsPrices(product: Product, data: OptionData): boolean {
  return Boolean(
    product.tags?.auto_cost ||
      product.box_config?.components.some((c) => data.products.find((p) => p.id === c.product_id)?.tags?.auto_cost)
  );
}

/** Cost of one unit sold as it is. Costs the owner typed by hand are left alone */
export function productCost(product: Product | undefined, data: OptionData): number {
  if (!product) return 0;
  if (!followsPrices(product, data)) return num(product.cost);
  if (product.box_config) {
    const inside = new Set(product.box_config.components.map((c) => c.product_id));
    const parts = data.products.filter((p) => inside.has(p.id)).map((p) => ({ id: p.id, cost: productCost(p, data) }));
    return computeBoxCost(product.box_config, parts, data.materials, 6);
  }
  return costOfUses(recipeOf(product.id, data), data.materials) ?? num(product.cost);
}

function baseCost(product: Product | undefined, size: ProductModifier | undefined, data: OptionData): number {
  return costOfUses(size?.uses, data.materials) ?? productCost(product, data) + num(size?.cost);
}

export function resolveItemCost(item: Chosen, data: OptionData, decimals = 2): number | null {
  const parts = split(item, data);
  if (!parts.product || !(isSpecial(parts) || followsPrices(parts.product, data))) return null;
  const own = baseCost(parts.product, parts.size, data);
  let cost = parts.half ? (own + baseCost(parts.half.product, parts.half.size, data)) / 2 : own;
  for (const m of parts.extras) {
    if (m.product_id) {
      const other = data.products.find((p) => p.id === m.product_id);
      cost += other ? productCost(other, data) : num(m.cost);
    }
    else cost += (costOfUses(m.uses, data.materials) ?? num(m.cost)) * (m.uses?.length ? parts.factor : 1);
  }
  if (parts.removed.size > 0) {
    const share = parts.half ? 0.5 : 1;
    const saved = [
      ...baseUses(item.product_id, parts.size, data),
      ...(parts.half ? baseUses(parts.half.product.id, parts.half.size, data) : []),
    ].filter((u) => parts.removed.has(u.material_id));
    cost -= (costOfUses(saved, data.materials) ?? 0) * share;
  }
  return roundMoney(Math.max(0, cost), decimals);
}

/** A cart line with its choices completed, its size in the name, and its real cost */
export function buildOptionItem(
  product: Product,
  modifiers: ProductModifier[],
  removals: ProductRemoval[],
  note: string,
  qty: number,
  decimals: number,
  data: OptionData
): OrderItem {
  const chosen = withDefaultChoices(product, modifiers);
  const item = buildCustomizedOrderItem(product, chosen, removals, note, qty, decimals);
  return describeItem(item, data, decimals);
}

export function describeItem(item: OrderItem, data: OptionData, decimals: number): OrderItem {
  const size = (item.modifiers || []).find((m) => m.kind === 'size');
  return {
    ...item,
    name_ar: nameWithSize(item.name_ar, size?.name_ar),
    name_en: nameWithSize(item.name_en, size ? size.name_en || size.name_ar : undefined),
    unit_cost: resolveItemCost(item, data, decimals) ?? item.unit_cost,
  };
}

export interface SoldUses {
  product_id: string;
  uses?: MaterialUse[];
}

/** Lines to take from (or give back to) stock for one unit of a sold item */
export function stockLines(
  item: SoldUses,
  recipes: OptionData['recipes']
): Array<{ material_id: string; qty_per_unit: number }> {
  if (Array.isArray(item.uses)) return item.uses.map((u) => ({ material_id: u.material_id, qty_per_unit: num(u.qty) }));
  return recipes.filter((r) => r.product_id === item.product_id);
}

export function findChoicesUsing(productId: string, products: Product[]): Product[] {
  return products.filter((p) => list(p).some((m) => m.product_id === productId));
}
