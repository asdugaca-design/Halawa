import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../db/dexie';
import { getDefaultMenuDesignConfig } from '../contracts/types';
import {
  computeSuggestedPriceFromMargin,
  convertRecipeQtyToMaterialUnit,
  getCompatibleRecipeUnits,
  isAutoPrintPrepEnabled,
  isSweetsOrBakeryBusiness,
  isTablesDisabledForTenant,
  pickBestDisplayRecipeUnit,
  seedSweetsStarterCatalog,
} from '../services/sweetsMode';

describe('Batch 1: Sweets-Shop Mode, Gram Recipes, Pricing Calculator & Starter Catalog', () => {
  beforeEach(async () => {
    await db.delete();
    await db.open();
  });

  it('detects no-tables sweets mode and auto prep-ticket flags accurately', () => {
    const restaurantTenant = {
      business_type: 'مطعم وكافيه',
      menu_design: getDefaultMenuDesignConfig(),
    };
    expect(isTablesDisabledForTenant(restaurantTenant)).toBe(false);
    expect(isSweetsOrBakeryBusiness(restaurantTenant)).toBe(false);
    expect(isAutoPrintPrepEnabled(restaurantTenant)).toBe(false);

    const sweetsTenant = {
      business_type: 'مخبز وحلويات',
      menu_design: {
        ...getDefaultMenuDesignConfig(),
        disableTables: true,
        autoPrintPrepTicket: true,
      },
    };
    expect(isTablesDisabledForTenant(sweetsTenant)).toBe(true);
    expect(isSweetsOrBakeryBusiness(sweetsTenant)).toBe(true);
    expect(isAutoPrintPrepEnabled(sweetsTenant)).toBe(true);
  });

  it('converts gram/ml recipe quantities accurately to kg/liter material base units and back', () => {
    const kgUnits = getCompatibleRecipeUnits('كجم');
    expect(kgUnits.map((u) => u.label)).toEqual(['جم', 'كجم']);

    // 100g of flour tracked in kg => 0.1 kg; 200g of Kiri cheese tracked in kg => 0.2 kg
    expect(convertRecipeQtyToMaterialUnit(100, 'جم', 'كجم')).toBe(0.1);
    expect(convertRecipeQtyToMaterialUnit(200, 'جم', 'كجم')).toBe(0.2);
    expect(convertRecipeQtyToMaterialUnit(1.5, 'كجم', 'كجم')).toBe(1.5);

    // 250 ml tracked in liter => 0.25 liter
    expect(convertRecipeQtyToMaterialUnit(250, 'مل', 'لتر')).toBe(0.25);

    // Friendly display unit round-trip
    expect(pickBestDisplayRecipeUnit(0.1, 'كجم')).toEqual({ displayQty: 100, unit: 'جم' });
    expect(pickBestDisplayRecipeUnit(1.25, 'كجم')).toEqual({ displayQty: 1.25, unit: 'كجم' });
    expect(pickBestDisplayRecipeUnit(0.25, 'لتر')).toEqual({ displayQty: 250, unit: 'مل' });
    expect(pickBestDisplayRecipeUnit(2, 'علبة')).toEqual({ displayQty: 2, unit: 'علبة' });
  });

  it('computes accurate suggested menu selling price from unit cost and target profit margin', () => {
    // Exclusive VAT: cost 10, target margin 60% => 10 / 0.4 = 25.00
    const excl = computeSuggestedPriceFromMargin({
      unitCost: 10,
      targetMarginPct: 60,
      vatMode: 'exclusive',
      vatRate: 15,
      decimals: 2,
    });
    expect(excl.netExVatPrice).toBe(25);
    expect(excl.suggestedMenuPrice).toBe(25);
    expect(excl.netUnitProfit).toBe(15);

    // Inclusive VAT 15%: net 25 * 1.15 = 28.75
    const incl = computeSuggestedPriceFromMargin({
      unitCost: 10,
      targetMarginPct: 60,
      vatMode: 'inclusive',
      vatRate: 15,
      decimals: 2,
    });
    expect(incl.netExVatPrice).toBe(25);
    expect(incl.suggestedMenuPrice).toBe(28.75);
    expect(incl.netUnitProfit).toBe(15);
  });

  it('seeds authentic sweets-shop starter catalog with gram BOM recipes idempotently', async () => {
    const first = await seedSweetsStarterCatalog({
      tenantId: 'tenant_sweets_1',
      branchId: 'branch_sweets_1',
    });
    expect(first.categoriesAdded).toBe(4);
    expect(first.materialsAdded).toBe(7);
    expect(first.productsAdded).toBe(6);
    expect(first.recipesAdded).toBeGreaterThan(20);

    const prods = await db.products.where('tenant_id').equals('tenant_sweets_1').toArray();
    const kunafa = prods.find((p) => p.name_ar.includes('كنافة'));
    expect(kunafa).toBeDefined();
    expect(kunafa!.cost).toBeGreaterThan(0);

    // Second run must be idempotent (zero duplicates)
    const second = await seedSweetsStarterCatalog({
      tenantId: 'tenant_sweets_1',
      branchId: 'branch_sweets_1',
    });
    expect(second.categoriesAdded).toBe(0);
    expect(second.materialsAdded).toBe(0);
    expect(second.productsAdded).toBe(0);
    expect(second.recipesAdded).toBe(0);
  });
});
