import type { BoxConfig, Product, ProductRecipe, RawMaterial } from '../contracts/types';
import { bytesToHex, sha256BytesSync } from './crypto';
import { calculateRecipeBomCost, roundMoney } from './mathEngine';

/**
 * Assorted boxes: one product sold at one price and made of other products.
 * A box keeps ordinary recipe rows (its own wrapping plus the recipes of its contents), so sales,
 * returns, and stock run through the same code locally and in the database.
 */
export type RecipeLine = Pick<ProductRecipe, 'material_id' | 'qty_per_unit'>;

const MAX_NOTE_LENGTH = 160;

export function isBox(product: Pick<Product, 'box_config'> | null | undefined): boolean {
  return Boolean(product?.box_config?.components?.length);
}

/** Stable id per box and material, so two devices rebuilding the same box write the same row */
export function boxRecipeId(boxId: string, materialId: string): string {
  const h = bytesToHex(sha256BytesSync(new TextEncoder().encode(`box-recipe:${boxId}:${materialId}`)));
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

export function buildBoxRecipeLines(
  config: BoxConfig,
  allRecipes: Array<Pick<ProductRecipe, 'product_id' | 'material_id' | 'qty_per_unit'>>,
  knownMaterialIds: Set<string>
): RecipeLine[] {
  const totals = new Map<string, number>();
  const add = (materialId: string, qty: number) => {
    if (!knownMaterialIds.has(materialId) || !Number.isFinite(qty) || qty <= 0) return;
    totals.set(materialId, (totals.get(materialId) || 0) + qty);
  };
  for (const c of config.components) {
    for (const r of allRecipes) {
      if (r.product_id === c.product_id) add(r.material_id, Number(r.qty_per_unit) * Number(c.qty));
    }
  }
  for (const p of config.packaging || []) add(p.material_id, Number(p.qty));
  return Array.from(totals, ([material_id, qty]) => ({ material_id, qty_per_unit: roundMoney(qty, 3) })).filter(
    (l) => l.qty_per_unit > 0
  );
}

/** Uses each item's own cost, so contents without a recipe are still counted */
export function computeBoxCost(
  config: BoxConfig,
  products: Array<Pick<Product, 'id' | 'cost'>>,
  materials: RawMaterial[],
  decimals = 2
): number {
  const costById = new Map(products.map((p) => [p.id, Number(p.cost) || 0]));
  const contents = config.components.reduce((s, c) => s + (costById.get(c.product_id) || 0) * Number(c.qty), 0);
  // Each branch keeps its own wrapping materials; the dearest branch sets the cost
  const packagingLines = (config.packaging || []).map((p) => ({ material_id: p.material_id, qty_per_unit: p.qty }));
  const packaging = Math.max(
    0,
    ...[...new Set(materials.map((m) => m.branch_id))].map((branchId) =>
      calculateRecipeBomCost(packagingLines, materials.filter((m) => m.branch_id === branchId), 6)
    )
  );
  return roundMoney(contents + packaging, decimals);
}

export function describeBoxContents(
  config: BoxConfig | null | undefined,
  products: Array<Pick<Product, 'id' | 'name_ar'>>
): string {
  if (!config) return '';
  const names = new Map(products.map((p) => [p.id, p.name_ar]));
  return config.components
    .filter((c) => names.has(c.product_id))
    .map((c) => `${roundMoney(c.qty, 3)}× ${names.get(c.product_id)}`)
    .join('، ');
}

/** Contents first, so the packer and the customer see them; any typed note follows */
export function withBoxContentsNote(product: Product, products: Product[], note: string): string {
  if (!isBox(product)) return note;
  const contents = describeBoxContents(product.box_config, products).slice(0, MAX_NOTE_LENGTH);
  if (!contents || note.includes(contents)) return note;
  return note.trim() ? `${contents} — ${note.trim()}`.slice(0, 240) : contents;
}

interface SoldLine {
  product_id?: string | null;
  name_ar: string;
  emoji?: string;
  unit?: string;
  qty: number;
  /** Menu items the customer chose inside a combo */
  modifiers?: Array<{ product_id?: string; group?: string }>;
}

/** Turns a sold box into the items the workshop actually baked; other lines pass through */
export function explodeSoldLine<T extends SoldLine>(line: T, productById: Map<string, Product>): SoldLine[] {
  const box = line.product_id ? productById.get(line.product_id) : undefined;
  if (!box?.box_config || !isBox(box)) return [line];
  const chosen = (line.modifiers || []).flatMap((m) => (m.group && m.product_id ? { product_id: m.product_id, qty: 1 } : []));
  return [...box.box_config.components, ...chosen].flatMap((c) => {
    const p = productById.get(c.product_id);
    return p
      ? [{ product_id: p.id, name_ar: p.name_ar, emoji: p.emoji, qty: roundMoney(Number(line.qty) * c.qty, 3) }]
      : [];
  });
}

export function findBoxesUsing(productId: string, products: Product[]): Product[] {
  return products.filter((p) => p.box_config?.components?.some((c) => c.product_id === productId));
}
