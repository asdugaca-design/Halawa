import { getActivities } from './appPrefs';
import type { VatMode } from '../contracts/constants';
import type { Category, Product, ProductRecipe, RawMaterial, Tenant } from '../contracts/types';
import { db, writeWithOutbox } from '../db/dexie';
import { generateUuidV4 } from './crypto';
import { roundMoney } from './mathEngine';

export interface RecipeUnitOption {
  label: string;
  /** Multiply entered quantity in this unit by `toMaterialFactor` to get quantity in the material's base unit */
  toMaterialFactor: number;
}

const MASS_BASE_GRAMS: Record<string, number> = {
  'جم': 1,
  'جرام': 1,
  'غرام': 1,
  g: 1,
  gr: 1,
  'كجم': 1000,
  'كيلو': 1000,
  'كيلوجرام': 1000,
  kg: 1000,
};

const VOL_BASE_ML: Record<string, number> = {
  'مل': 1,
  'ملل': 1,
  ml: 1,
  'لتر': 1000,
  l: 1000,
  liter: 1000,
};

export const SWEETS_RAW_MATERIAL_CATEGORIES = [
  'دقيق ومخبوزات',
  'أجبان وألبان وقشطة',
  'مكسرات وحشوات',
  'سكر وزيوت وسمن',
  'شوكولاتة ومنكهات',
  'علب وتغليف',
  'مشروبات وقهوة',
  'لحوم ودواجن',
  'خضروات وفواكه',
  'أخرى',
] as const;

export const SWEETS_REMOVAL_PRESETS = [
  'بدون سكر',
  'بدون مكسرات',
  'بدون قشطة',
  'بدون شيرة / قطر',
  'تغليف هدية',
] as const;

export const RESTAURANT_REMOVAL_PRESETS = [
  'بدون بصل',
  'بدون صوص',
  'بدون مخلل',
  'بدون ثلج',
  'بدون سكر',
] as const;

/**
 * Returns true when the tenant has explicitly enabled "No-Tables / Direct Counter Mode"
 * (ideal for sweets shops, bakeries, and takeaway-only businesses).
 */
export function isTablesDisabledForTenant(
  tenant: Pick<Tenant, 'menu_design'> | null | undefined
): boolean {
  return Boolean(tenant?.menu_design?.disableTables);
}

/**
 * Returns true when the tenant operates as a sweets shop or bakery
 * (either via business_type or via no-tables sweets mode).
 */
export function isSweetsOrBakeryBusiness(
  tenant: (Pick<Tenant, 'business_type' | 'menu_design'> & Partial<Pick<Tenant, 'zatca_config'>>) | null | undefined
): boolean {
  if (!tenant) return false;
  // A shop that said what it does is believed: a pizzeria without tables is not a bakery
  const activities = getActivities(tenant.zatca_config?.app_prefs?.activities);
  if (activities.length > 0) return activities.some((a) => a.accounts === 'workshop' || a.id === 'coffee-sweets');
  if (tenant.menu_design?.disableTables) return true;
  const bt = String(tenant.business_type || '');
  return /حلوي|مخبز|كيك|معجنات|sweet|bakery|pastry/i.test(bt);
}

/**
 * Returns true when automatic / dual customer + prep ticket printing is enabled.
 */
export function isAutoPrintPrepEnabled(
  tenant: Pick<Tenant, 'menu_design'> | null | undefined
): boolean {
  return Boolean(tenant?.menu_design?.autoPrintPrepTicket);
}

/**
 * Lists compatible input units for a BOM recipe line based on the raw material's stock unit.
 * Example: if raw material is tracked in 'كجم', offers ['جم', 'كجم'] so bakers can enter 100 جم directly.
 */
export function getCompatibleRecipeUnits(materialUnit: string): RecipeUnitOption[] {
  const clean = String(materialUnit || '').trim();
  const key = clean.toLowerCase();

  if (key in MASS_BASE_GRAMS) {
    const baseGrams = MASS_BASE_GRAMS[key];
    return [
      { label: 'جم', toMaterialFactor: 1 / baseGrams },
      { label: 'كجم', toMaterialFactor: 1000 / baseGrams },
    ];
  }

  if (key in VOL_BASE_ML) {
    const baseMl = VOL_BASE_ML[key];
    return [
      { label: 'مل', toMaterialFactor: 1 / baseMl },
      { label: 'لتر', toMaterialFactor: 1000 / baseMl },
    ];
  }

  return [{ label: clean || 'وحدة', toMaterialFactor: 1 }];
}

/**
 * Converts a recipe quantity entered in `selectedUnit` into the raw material's base stock unit.
 */
export function convertRecipeQtyToMaterialUnit(
  qtyInSelectedUnit: number,
  selectedUnit: string,
  materialUnit: string
): number {
  const safeQty = Number.isFinite(qtyInSelectedUnit) ? Math.max(0, qtyInSelectedUnit) : 0;
  const options = getCompatibleRecipeUnits(materialUnit);
  const matched =
    options.find((o) => o.label.toLowerCase() === String(selectedUnit || '').trim().toLowerCase()) ||
    options[0];
  return roundMoney(safeQty * (matched?.toMaterialFactor ?? 1), 4);
}

/**
 * Picks the friendliest display unit for an existing stored `qty_per_unit`.
 * E.g. 0.1 كجم -> { displayQty: 100, unit: 'جم' }; 1.5 كجم -> { displayQty: 1.5, unit: 'كجم' }.
 */
export function pickBestDisplayRecipeUnit(
  qtyInMaterialUnit: number,
  materialUnit: string
): { displayQty: number; unit: string } {
  const clean = String(materialUnit || '').trim();
  const key = clean.toLowerCase();
  const safeQty = Number.isFinite(qtyInMaterialUnit) ? Math.max(0, qtyInMaterialUnit) : 0;

  if (key in MASS_BASE_GRAMS) {
    const baseGrams = MASS_BASE_GRAMS[key];
    const totalGrams = safeQty * baseGrams;
    if (totalGrams > 0 && totalGrams < 1000) {
      return { displayQty: roundMoney(totalGrams, 2), unit: 'جم' };
    }
    return { displayQty: roundMoney(totalGrams / 1000, 3), unit: 'كجم' };
  }

  if (key in VOL_BASE_ML) {
    const baseMl = VOL_BASE_ML[key];
    const totalMl = safeQty * baseMl;
    if (totalMl > 0 && totalMl < 1000) {
      return { displayQty: roundMoney(totalMl, 2), unit: 'مل' };
    }
    return { displayQty: roundMoney(totalMl / 1000, 3), unit: 'لتر' };
  }

  return { displayQty: roundMoney(safeQty, 4), unit: clean || 'وحدة' };
}

/**
 * Computes a suggested selling price given unit cost and target profit margin %.
 * Honors VAT inclusive vs exclusive mode so margin is always protected after tax.
 */
export function computeSuggestedPriceFromMargin(params: {
  unitCost: number;
  targetMarginPct: number;
  vatMode: VatMode;
  vatRate: number;
  decimals?: number;
}): { netExVatPrice: number; suggestedMenuPrice: number; netUnitProfit: number } {
  const decimals = params.decimals ?? 2;
  const cost = Math.max(0, Number(params.unitCost) || 0);
  const margin = Math.max(5, Math.min(95, Number(params.targetMarginPct) || 50));
  const netExVatPrice = roundMoney(cost / (1 - margin / 100), decimals);
  const rate = params.vatMode === 'none' ? 0 : Math.max(0, Number(params.vatRate) || 0);
  const suggestedMenuPrice =
    params.vatMode === 'inclusive' && rate > 0
      ? roundMoney(netExVatPrice * (1 + rate / 100), decimals)
      : netExVatPrice;
  const netUnitProfit = roundMoney(Math.max(0, netExVatPrice - cost), decimals);
  return { netExVatPrice, suggestedMenuPrice, netUnitProfit };
}

/**
 * Seeds a realistic Arabic sweets-shop catalog (categories, raw materials in kg/box,
 * gram-based BOM recipes, and sweets products) into the active tenant without deleting existing data.
 */
export async function seedSweetsStarterCatalog(params: {
  tenantId: string;
  branchId: string;
}): Promise<{
  categoriesAdded: number;
  materialsAdded: number;
  productsAdded: number;
  recipesAdded: number;
}> {
  const { tenantId, branchId } = params;
  const nowIso = new Date().toISOString();

  const [existingCats, existingMats, existingProds] = await Promise.all([
    db.categories.where('tenant_id').equals(tenantId).toArray(),
    db.raw_materials.where('[tenant_id+branch_id]').equals([tenantId, branchId]).toArray(),
    db.products.where('tenant_id').equals(tenantId).toArray(),
  ]);

  const catByName = new Map(existingCats.map((c) => [c.name_ar.trim(), c]));
  const matByName = new Map(existingMats.map((m) => [m.name.trim(), m]));
  const prodByName = new Map(existingProds.map((p) => [p.name_ar.trim(), p]));

  const starterCategories = [
    { name_ar: 'الحلويات الشرقية', name_en: 'Oriental Sweets', emoji: '🍮' },
    { name_ar: 'البوكسات والتوزيعات', name_en: 'Gift Boxes & Assortments', emoji: '🎁' },
    { name_ar: 'المخبوزات والكرواسون', name_en: 'Bakery & Croissants', emoji: '🥐' },
    { name_ar: 'الكيك والتشيز كيك', name_en: 'Cakes & Cheesecake', emoji: '🍰' },
  ];

  let categoriesAdded = 0;
  let sortIdx = existingCats.length + 1;
  for (const sc of starterCategories) {
    if (catByName.has(sc.name_ar)) continue;
    const rec: Category = {
      id: generateUuidV4(),
      tenant_id: tenantId,
      name_ar: sc.name_ar,
      name_en: sc.name_en,
      emoji: sc.emoji,
      sort_order: sortIdx++,
      active: true,
      updated_at: nowIso,
    };
    await writeWithOutbox({ table: db.categories, record: rec, tenantId, entityType: 'category' });
    catByName.set(sc.name_ar, rec);
    categoriesAdded += 1;
  }

  const starterMaterials = [
    { name: 'دقيق فاخر', category: 'دقيق ومخبوزات', unit: 'كجم', current_stock: 50, min_threshold: 10, unit_cost: 6 },
    { name: 'جبن كيري / كريمي', category: 'أجبان وألبان وقشطة', unit: 'كجم', current_stock: 15, min_threshold: 3, unit_cost: 42 },
    { name: 'قشطة طازجة', category: 'أجبان وألبان وقشطة', unit: 'كجم', current_stock: 18, min_threshold: 4, unit_cost: 28 },
    { name: 'فستق حلبي', category: 'مكسرات وحشوات', unit: 'كجم', current_stock: 8, min_threshold: 2, unit_cost: 110 },
    { name: 'سمن بلدي / زبدة', category: 'سكر وزيوت وسمن', unit: 'كجم', current_stock: 14, min_threshold: 3, unit_cost: 45 },
    { name: 'سكر وشيرة', category: 'سكر وزيوت وسمن', unit: 'كجم', current_stock: 30, min_threshold: 6, unit_cost: 5 },
    { name: 'علبة حلويات فاخرة', category: 'علب وتغليف', unit: 'علبة', current_stock: 120, min_threshold: 25, unit_cost: 2.5 },
  ];

  let materialsAdded = 0;
  for (const sm of starterMaterials) {
    if (matByName.has(sm.name)) continue;
    const rec: RawMaterial = {
      id: generateUuidV4(),
      tenant_id: tenantId,
      branch_id: branchId,
      name: sm.name,
      category: sm.category,
      unit: sm.unit,
      current_stock: sm.current_stock,
      min_threshold: sm.min_threshold,
      unit_cost: sm.unit_cost,
      updated_at: nowIso,
    };
    await writeWithOutbox({
      table: db.raw_materials,
      record: rec,
      tenantId,
      entityType: 'raw_material',
    });
    matByName.set(sm.name, rec);
    materialsAdded += 1;
  }

  const starterProducts: Array<{
    cat: string;
    name_ar: string;
    name_en: string;
    emoji: string;
    price: number;
    barcode: string;
    description: string;
    recipe: Array<{ mat: string; qtyBase: number }>;
  }> = [
    {
      cat: 'الحلويات الشرقية',
      name_ar: 'كنافة بالقشطة والجبن',
      name_en: 'Cream & Cheese Kunafa',
      emoji: '🍮',
      price: 38,
      barcode: 'SW-101',
      description: 'كنافة ساخنة محشوة بالقشطة الطازجة والجبن الكريمي ورشة فستق حلبي',
      recipe: [
        { mat: 'دقيق فاخر', qtyBase: 0.1 }, // 100 جم
        { mat: 'جبن كيري / كريمي', qtyBase: 0.12 }, // 120 جم
        { mat: 'قشطة طازجة', qtyBase: 0.1 }, // 100 جم
        { mat: 'سمن بلدي / زبدة', qtyBase: 0.05 }, // 50 جم
        { mat: 'فستق حلبي', qtyBase: 0.02 }, // 20 جم
        { mat: 'علبة حلويات فاخرة', qtyBase: 1 },
      ],
    },
    {
      cat: 'الحلويات الشرقية',
      name_ar: 'بسبوسة بالقشطة والفستق',
      name_en: 'Pistachio Cream Basbousa',
      emoji: '🍯',
      price: 32,
      barcode: 'SW-102',
      description: 'بسبوسة ذهبية ناعمة محشوة بالقشطة ومغطاة بالفستق الحلبي',
      recipe: [
        { mat: 'دقيق فاخر', qtyBase: 0.12 },
        { mat: 'قشطة طازجة', qtyBase: 0.12 },
        { mat: 'سمن بلدي / زبدة', qtyBase: 0.05 },
        { mat: 'فستق حلبي', qtyBase: 0.025 },
        { mat: 'سكر وشيرة', qtyBase: 0.08 },
        { mat: 'علبة حلويات فاخرة', qtyBase: 1 },
      ],
    },
    {
      cat: 'الحلويات الشرقية',
      name_ar: 'بقلاوة فستق ملكية (نصف كيلو)',
      name_en: 'Royal Pistachio Baklava (500g)',
      emoji: '🥮',
      price: 68,
      barcode: 'SW-103',
      description: 'بقلاوة مقرمشة بالسمن البلدي محشوة بالفستق الحلبي الفاخر',
      recipe: [
        { mat: 'دقيق فاخر', qtyBase: 0.2 },
        { mat: 'فستق حلبي', qtyBase: 0.15 },
        { mat: 'سمن بلدي / زبدة', qtyBase: 0.08 },
        { mat: 'سكر وشيرة', qtyBase: 0.1 },
        { mat: 'علبة حلويات فاخرة', qtyBase: 1 },
      ],
    },
    {
      cat: 'المخبوزات والكرواسون',
      name_ar: 'بوكس كرواسون مشكل (6 قطع)',
      name_en: 'Assorted Croissant Box (6 pcs)',
      emoji: '🥐',
      price: 54,
      barcode: 'SW-201',
      description: '6 قطع كرواسون طازج بالزبدة والجبن والفستق مناسب للمناسبات والجملة',
      recipe: [
        { mat: 'دقيق فاخر', qtyBase: 0.35 },
        { mat: 'سمن بلدي / زبدة', qtyBase: 0.14 },
        { mat: 'جبن كيري / كريمي', qtyBase: 0.1 },
        { mat: 'علبة حلويات فاخرة', qtyBase: 1 },
      ],
    },
    {
      cat: 'البوكسات والتوزيعات',
      name_ar: 'بوكس ضيافة حلويات شرقية كبير',
      name_en: 'Grand Hospitality Sweets Box',
      emoji: '🎁',
      price: 120,
      barcode: 'SW-301',
      description: 'تشكيلة فاخرة من الكنافة والبقلاوة والبسبوسة للضيافة والهدايا ومحلات الجملة',
      recipe: [
        { mat: 'دقيق فاخر', qtyBase: 0.35 },
        { mat: 'قشطة طازجة', qtyBase: 0.2 },
        { mat: 'فستق حلبي', qtyBase: 0.18 },
        { mat: 'سمن بلدي / زبدة', qtyBase: 0.12 },
        { mat: 'علبة حلويات فاخرة', qtyBase: 1 },
      ],
    },
    {
      cat: 'الكيك والتشيز كيك',
      name_ar: 'تشيز كيك كريمي (قطعة)',
      name_en: 'Creamy Cheesecake Slice',
      emoji: '🍰',
      price: 24,
      barcode: 'SW-401',
      description: 'تشيز كيك غني بجبن الكيري الطازج مع طبقة بسكويت مقرمش',
      recipe: [
        { mat: 'جبن كيري / كريمي', qtyBase: 0.15 },
        { mat: 'قشطة طازجة', qtyBase: 0.06 },
        { mat: 'سكر وشيرة', qtyBase: 0.04 },
      ],
    },
  ];

  let productsAdded = 0;
  let recipesAdded = 0;

  for (const sp of starterProducts) {
    if (prodByName.has(sp.name_ar)) continue;
    const cat = catByName.get(sp.cat);
    if (!cat) continue;

    let computedCost = 0;
    const recipeRows: ProductRecipe[] = [];
    const prodId = generateUuidV4();

    for (const r of sp.recipe) {
      const mat = matByName.get(r.mat);
      if (!mat) continue;
      computedCost += r.qtyBase * mat.unit_cost;
      recipeRows.push({
        id: generateUuidV4(),
        tenant_id: tenantId,
        product_id: prodId,
        material_id: mat.id,
        qty_per_unit: r.qtyBase,
      });
    }

    const prod: Product = {
      id: prodId,
      tenant_id: tenantId,
      category_id: cat.id,
      name_ar: sp.name_ar,
      name_en: sp.name_en,
      description: sp.description,
      barcode: sp.barcode,
      emoji: sp.emoji,
      image_url: '',
      price: sp.price,
      cost: roundMoney(computedCost, 2),
      calories: null,
      tags: { spicy: false, isNew: true, veg: true },
      allergens: ['gluten', 'dairy'],
      modifiers: [],
      removals: [
        { id: generateUuidV4(), name_ar: 'بدون مكسرات', name_en: 'No Nuts' },
        { id: generateUuidV4(), name_ar: 'بدون شيرة / قطر', name_en: 'No Syrup' },
      ],
      available: true,
      updated_at: nowIso,
    };

    await writeWithOutbox({ table: db.products, record: prod, tenantId, entityType: 'product' });
    productsAdded += 1;

    for (const rec of recipeRows) {
      await writeWithOutbox({
        table: db.product_recipes,
        record: rec,
        tenantId,
        entityType: 'product_recipe',
      });
      recipesAdded += 1;
    }
  }

  return { categoriesAdded, materialsAdded, productsAdded, recipesAdded };
}
