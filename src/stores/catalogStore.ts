import { create } from 'zustand';
import type {
  Category,
  Coupon,
  Customer,
  InventoryBatch,
  Product,
  ProductRecipe,
  RawMaterial,
  StockMovement,
  WasteLog,
} from '../contracts/types';
import { deleteWithOutbox, db, shouldSkipOutboxForTenant, writeWithOutbox } from '../db/dexie';
import { smartTranslateFoodPhraseEn } from '../services/bilingual';
import { generateUuidV4 } from '../services/crypto';
import { findChoicesUsing } from '../services/itemOptions';
import { deleteTenantAssetImage } from '../services/imageCompressor';
import { normalizePhoneKey } from '../services/formatters';
import { getCurrencyInfo, roundMoney } from '../services/mathEngine';
import {
  boxRecipeId,
  buildBoxRecipeLines,
  computeBoxCost,
  findBoxesUsing,
  isBox,
} from '../services/productBoxes';
import { useSyncStore } from './syncStore';

interface CatalogState {
  loading: boolean;
  loadedTenantId: string | null;
  loadedKey: string | null;
  categories: Category[];
  products: Product[];
  rawMaterials: RawMaterial[];
  inventoryBatches: InventoryBatch[];
  productRecipes: ProductRecipe[];
  stockMovements: StockMovement[];
  coupons: Coupon[];
  customers: Customer[];

  loadCatalog: (tenantId: string, branchId?: string | null) => Promise<void>;
  clearCatalog: () => void;

  saveCategory: (params: {
    id?: string;
    tenantId: string;
    name_ar: string;
    name_en: string;
    emoji: string;
    sort_order: number;
    active: boolean;
  }) => Promise<Category>;
  deleteCategory: (categoryId: string, tenantId: string) => Promise<void>;
  moveCategoryOrder: (categoryId: string, direction: 'up' | 'down') => Promise<void>;

  saveProduct: (params: {
    product: Product;
    recipes: Array<{ material_id: string; qty_per_unit: number }>;
  }) => Promise<void>;
  deleteProduct: (productId: string, tenantId: string) => Promise<void>;
  /** Rebuilds the recipe and cost of boxes; pass a product to limit it to boxes containing that product */
  refreshBoxes: (tenantId: string, containing?: string) => Promise<void>;
  toggleProductAvailability: (productId: string) => Promise<Product | null>;
  duplicateProduct: (
    productId: string,
    maxProductsLimit?: number
  ) => Promise<{ ok: boolean; product?: Product; error?: string }>;
  updateProductPriceOrCost: (
    productId: string,
    field: 'price' | 'cost',
    value: number,
    decimals?: number
  ) => Promise<Product | null>;

  saveRawMaterial: (params: {
    id?: string;
    tenantId: string;
    branchId: string;
    name: string;
    category: string;
    unit: string;
    current_stock: number;
    min_threshold: number;
    unit_cost: number;
  }) => Promise<RawMaterial>;
  adjustRawMaterialStock: (params: {
    materialId: string;
    newStock: number;
    note: string;
    actorName: string;
  }) => Promise<void>;
  deleteRawMaterial: (materialId: string, tenantId: string) => Promise<void>;

  saveInventoryBatch: (params: {
    id?: string;
    tenantId: string;
    branchId: string;
    materialId: string;
    batchCode: string;
    qtyInitial: number;
    qtyRemaining?: number;
    unitCost: number;
    manufacturedDate?: string | null;
    expiryDate?: string | null;
    notes?: string;
    alsoIncreaseStock?: boolean;
    actorName?: string;
  }) => Promise<InventoryBatch | null>;
  disposeInventoryBatch: (params: {
    batchId: string;
    actorName: string;
    note?: string;
  }) => Promise<{ ok: boolean; disposedQty: number }>;
  deleteInventoryBatch: (batchId: string, tenantId: string) => Promise<void>;

  saveCoupon: (params: {
    tenantId: string;
    code: string;
    type: 'percent' | 'fixed';
    value: number;
    min_order: number;
    expires_at: string;
    decimals?: number;
  }) => Promise<{ ok: boolean; error?: string; coupon?: Coupon }>;
  toggleCouponActive: (couponId: string) => Promise<void>;
  deleteCoupon: (couponId: string, tenantId: string) => Promise<void>;
  validateCouponCode: (
    rawCode: string,
    subtotal: number,
    featureAllowed: boolean
  ) => { ok: true; coupon: Coupon } | { ok: false; error: string };
  findCustomerByPhone: (phone: string) => Customer | undefined;
  saveCustomer: (params: {
    id?: string;
    tenantId: string;
    name: string;
    phone: string;
    customer_type?: 'retail' | 'wholesale';
    credit_enabled?: boolean;
    credit_limit?: number;
    payment_terms_days?: number;
    opening_balance?: number;
    vat_number?: string;
    notes?: string;
    custom_prices?: Record<string, number>;
    portal_pin?: string;
    decimals?: number;
  }) => Promise<{ ok: boolean; customer?: Customer; error?: string }>;
  deleteCustomer: (customerId: string, tenantId: string) => Promise<{ ok: boolean; error?: string }>;
}

let catalogLoadSeq = 0;
let isDuplicatingProduct = false;
let isReorderingCategories = false;

export const useCatalogStore = create<CatalogState>((set, get) => ({
  loading: false,
  loadedTenantId: null,
  loadedKey: null,
  categories: [],
  products: [],
  rawMaterials: [],
  inventoryBatches: [],
  productRecipes: [],
  stockMovements: [],
  coupons: [],
  customers: [],

  loadCatalog: async (tenantId, branchId = null) => {
    const seq = ++catalogLoadSeq;
    set({ loading: true });
    try {
      const [cats, prods, mats, batches, recipes, movements, coupons, customers] = await Promise.all([
        db.categories.where('tenant_id').equals(tenantId).toArray(),
        db.products.where('tenant_id').equals(tenantId).toArray(),
        db.raw_materials.where('tenant_id').equals(tenantId).toArray(),
        db.inventory_batches.where('tenant_id').equals(tenantId).toArray(),
        db.product_recipes.where('tenant_id').equals(tenantId).toArray(),
        db.stock_movements.where('tenant_id').equals(tenantId).toArray(),
        db.coupons.where('tenant_id').equals(tenantId).toArray(),
        db.customers.where('tenant_id').equals(tenantId).toArray(),
      ]);

      if (seq !== catalogLoadSeq) return;

      cats.sort((a, b) => a.sort_order - b.sort_order);
      prods.sort((a, b) => a.name_ar.localeCompare(b.name_ar, 'ar'));
      const filteredMats = branchId ? mats.filter((m) => m.branch_id === branchId) : mats;
      filteredMats.sort((a, b) => a.name.localeCompare(b.name, 'ar'));
      const filteredBatches = branchId ? batches.filter((b) => b.branch_id === branchId) : batches;
      filteredBatches.sort((a, b) =>
        (a.expiry_date || '9999-12-31').localeCompare(b.expiry_date || '9999-12-31')
      );
      const filteredMovs = (branchId ? movements.filter((m) => m.branch_id === branchId) : movements)
        .sort((a, b) => b.created_at.localeCompare(a.created_at))
        .slice(0, 120);
      coupons.sort((a, b) => b.created_at.localeCompare(a.created_at));
      customers.sort((a, b) => b.total_spent - a.total_spent);

      set({
        loading: false,
        loadedTenantId: tenantId,
        loadedKey: `${tenantId}:${branchId ?? 'all'}`,
        categories: cats,
        products: prods,
        rawMaterials: filteredMats,
        inventoryBatches: filteredBatches,
        productRecipes: recipes,
        stockMovements: filteredMovs,
        coupons,
        customers,
      });
    } finally {
      if (seq === catalogLoadSeq) {
        set({ loading: false });
      }
    }
  },

  clearCatalog: () => {
    catalogLoadSeq += 1;
    set({
      loading: false,
      loadedTenantId: null,
      loadedKey: null,
      categories: [],
      products: [],
      rawMaterials: [],
      inventoryBatches: [],
      productRecipes: [],
      stockMovements: [],
      coupons: [],
      customers: [],
    });
  },

  saveCategory: async ({ id, tenantId, name_ar, name_en, emoji, sort_order, active }) => {
    const cleanAr = name_ar.trim();
    const record: Category = {
      id: id || generateUuidV4(),
      tenant_id: tenantId,
      name_ar: cleanAr,
      name_en: name_en.trim() || smartTranslateFoodPhraseEn(cleanAr) || cleanAr,
      emoji: emoji.trim() || '🍽️',
      sort_order,
      active,
      updated_at: new Date().toISOString(),
    };
    await writeWithOutbox({
      table: db.categories,
      record,
      tenantId,
      entityType: 'category',
    });
    set((state) => {
      const exists = state.categories.some((c) => c.id === record.id);
      const next = exists
        ? state.categories.map((c) => (c.id === record.id ? record : c))
        : [...state.categories, record];
      next.sort((a, b) => a.sort_order - b.sort_order);
      return { categories: next };
    });
    void useSyncStore.getState().refreshStats();
    return record;
  },

  deleteCategory: async (categoryId, tenantId) => {
    const affectedProducts = await db.products
      .where('tenant_id')
      .equals(tenantId)
      .filter((p) => p.category_id === categoryId)
      .toArray();
    const affectedProductIds = new Set(affectedProducts.map((p) => p.id));
    const brokenBoxes = get().products.filter(
      (b) => !affectedProductIds.has(b.id) && b.box_config?.components?.some((c) => affectedProductIds.has(c.product_id))
    );
    if (brokenBoxes.length > 0) {
      throw new Error(
        `⚠️ أصناف من هذا القسم موجودة داخل: ${brokenBoxes.map((b) => b.name_ar).join('، ')}. عدّل العلبة أولاً ثم احذف القسم.`
      );
    }

    await deleteWithOutbox({
      table: db.categories,
      id: categoryId,
      tenantId,
      entityType: 'category',
    });

    // Mirror Postgres ON DELETE CASCADE locally so deleted categories don't leave ghost products
    if (affectedProducts.length > 0) {
      await db.transaction('rw', [db.products, db.product_recipes], async () => {
        for (const p of affectedProducts) {
          await db.product_recipes.where('product_id').equals(p.id).delete();
          await db.products.delete(p.id);
        }
      });
    }

    set((state) => ({
      categories: state.categories.filter((c) => c.id !== categoryId),
      products: state.products.filter((p) => !affectedProductIds.has(p.id)),
      productRecipes: state.productRecipes.filter((r) => !affectedProductIds.has(r.product_id)),
    }));
    void useSyncStore.getState().refreshStats();
  },

  moveCategoryOrder: async (categoryId, direction) => {
    if (isReorderingCategories) return;
    isReorderingCategories = true;
    try {
      const sorted = [...get().categories].sort((a, b) => a.sort_order - b.sort_order);
      const idx = sorted.findIndex((c) => c.id === categoryId);
      if (idx === -1) return;
      const swapIdx = direction === 'up' ? idx - 1 : idx + 1;
      if (swapIdx < 0 || swapIdx >= sorted.length) return;

      const nowIso = new Date().toISOString();
      const normalized = sorted.map((c, i) => ({ ...c, sort_order: i + 1 }));
      const temp = normalized[idx];
      normalized[idx] = { ...normalized[swapIdx], sort_order: idx + 1, updated_at: nowIso };
      normalized[swapIdx] = { ...temp, sort_order: swapIdx + 1, updated_at: nowIso };

      // Persist every category whose sort_order actually changed so reload preserves exact order
      const originalSortById = new Map(sorted.map((c) => [c.id, c.sort_order]));
      for (const cat of normalized) {
        if (
          cat.id === normalized[idx].id ||
          cat.id === normalized[swapIdx].id ||
          originalSortById.get(cat.id) !== cat.sort_order
        ) {
          await writeWithOutbox({
            table: db.categories,
            record: { ...cat, updated_at: nowIso },
            tenantId: cat.tenant_id,
            entityType: 'category',
          });
        }
      }

      set({ categories: normalized });
      void useSyncStore.getState().refreshStats();
    } finally {
      isReorderingCategories = false;
    }
  },

  saveProduct: async ({ product: submitted, recipes }) => {
    let product = submitted;
    const prevProduct = await db.products.get(product.id);
    const branchMaterialIds = new Set(get().rawMaterials.map((m) => m.id));
    const allProductRecipes = await db.product_recipes.where('product_id').equals(product.id).toArray();
    const boxConfig = isBox(product) ? product.box_config : null;
    if (boxConfig) {
      if (findBoxesUsing(product.id, get().products).length > 0) {
        throw new Error('⚠️ هذا الصنف موجود داخل علبة أخرى، فلا يمكن تحويله إلى علبة.');
      }
      const [tenantRecipes, tenantMaterials, tenantProducts, tenant] = await Promise.all([
        db.product_recipes.where('tenant_id').equals(product.tenant_id).toArray(),
        db.raw_materials.where('tenant_id').equals(product.tenant_id).toArray(),
        db.products.where('tenant_id').equals(product.tenant_id).toArray(),
        db.tenants.get(product.tenant_id),
      ]);
      const decimals = getCurrencyInfo(tenant?.currency_code ?? 'SAR').decimals;
      product = { ...product, cost: computeBoxCost(boxConfig, tenantProducts, tenantMaterials, decimals) };
      recipes = buildBoxRecipeLines(boxConfig, tenantRecipes, new Set(tenantMaterials.map((m) => m.id)));
    }

    // Deduplicate & merge duplicate material_id entries; validate finiteness & enforce rounded > 0
    // so Postgres CHECK (qty_per_unit > 0) and UNIQUE(product_id, material_id) never reject sync
    const rawDedupMap = new Map<string, number>();
    for (const r of recipes) {
      if (!r.material_id || !Number.isFinite(r.qty_per_unit) || r.qty_per_unit <= 0) continue;
      rawDedupMap.set(r.material_id, (rawDedupMap.get(r.material_id) || 0) + r.qty_per_unit);
    }
    const dedupMap = new Map<string, number>();
    for (const [materialId, rawSum] of rawDedupMap.entries()) {
      const rounded = roundMoney(rawSum, 3);
      if (Number.isFinite(rounded) && rounded > 0) {
        dedupMap.set(materialId, rounded);
      }
    }

    // Scope recipe replacement strictly to active branch's materials (or explicitly submitted material_ids)
    // so editing a product in a branch with 0 raw materials NEVER wipes another branch's BOM!
    // A box recipe is generated for every branch at once, so it is replaced as a whole.
    const existingRecipes = allProductRecipes.filter(
      (r) =>
        boxConfig ||
        prevProduct?.box_config ||
        branchMaterialIds.has(r.material_id) ||
        dedupMap.has(r.material_id)
    );

    const newRecipes: ProductRecipe[] = Array.from(dedupMap.entries()).map(([material_id, qty]) => ({
      id: boxConfig ? boxRecipeId(product.id, material_id) : generateUuidV4(),
      tenant_id: product.tenant_id,
      product_id: product.id,
      material_id,
      qty_per_unit: qty,
    }));
    const keptIds = new Set(newRecipes.map((r) => r.id));

    const replacedIds = new Set(existingRecipes.map((r) => r.id));
    const skipOutbox = shouldSkipOutboxForTenant(product.tenant_id);

    await db.transaction('rw', [db.products, db.product_recipes, db.sync_outbox], async () => {
      await db.products.put(product);
      if (!skipOutbox) {
        // CRITICAL FIFO ORDER: Enqueue parent `product` upsert BEFORE child `product_recipe` upserts
        await db.sync_outbox.put({
          client_event_id: generateUuidV4(),
          tenant_id: product.tenant_id,
          entity_type: 'product',
          operation: 'upsert',
          payload: product as unknown as Record<string, unknown>,
          status: 'pending',
          retry_count: 0,
          last_error: null,
          next_retry_at: Date.now(),
          created_at: new Date().toISOString(),
        });
      }

      for (const oldR of existingRecipes) {
        if (keptIds.has(oldR.id)) continue; // Upserted below under the same id
        await db.product_recipes.delete(oldR.id);
        if (!skipOutbox) {
          await db.sync_outbox.put({
            client_event_id: generateUuidV4(),
            tenant_id: product.tenant_id,
            entity_type: 'product_recipe',
            operation: 'delete',
            payload: { id: oldR.id, tenant_id: product.tenant_id },
            status: 'pending',
            retry_count: 0,
            last_error: null,
            next_retry_at: Date.now(),
            created_at: new Date().toISOString(),
          });
        }
      }
      if (newRecipes.length > 0) {
        await db.product_recipes.bulkPut(newRecipes);
        if (!skipOutbox) {
          for (const nr of newRecipes) {
            await db.sync_outbox.put({
              client_event_id: generateUuidV4(),
              tenant_id: product.tenant_id,
              entity_type: 'product_recipe',
              operation: 'upsert',
              payload: nr as unknown as Record<string, unknown>,
              status: 'pending',
              retry_count: 0,
              last_error: null,
              next_retry_at: Date.now(),
              created_at: new Date().toISOString(),
            });
          }
        }
      }
    });

    set((state) => {
      const exists = state.products.some((p) => p.id === product.id);
      const nextProds = exists
        ? state.products.map((p) => (p.id === product.id ? product : p))
        : [...state.products, product];
      nextProds.sort((a, b) => a.name_ar.localeCompare(b.name_ar, 'ar'));
      const nextRecipes = [
        ...state.productRecipes.filter((r) => !replacedIds.has(r.id)),
        ...newRecipes,
      ];
      return { products: nextProds, productRecipes: nextRecipes };
    });
    // Best-effort cleanup of replaced Storage product photo so old uploads do not leak quota (M-10)
    if (prevProduct?.image_url && prevProduct.image_url !== product.image_url) {
      void deleteTenantAssetImage(prevProduct.image_url, product.tenant_id);
    }
    if (!boxConfig) await get().refreshBoxes(product.tenant_id, product.id);
    if (!skipOutbox) {
      useSyncStore.getState().scheduleAutoSync();
    }
  },

  refreshBoxes: async (tenantId, containing) => {
    const products = await db.products.where('tenant_id').equals(tenantId).toArray();
    const boxes = (containing ? findBoxesUsing(containing, products) : products).filter(isBox);
    if (boxes.length === 0) return;
    const [recipes, materials, tenant] = await Promise.all([
      db.product_recipes.where('tenant_id').equals(tenantId).toArray(),
      db.raw_materials.where('tenant_id').equals(tenantId).toArray(),
      db.tenants.get(tenantId),
    ]);
    const known = new Set(materials.map((m) => m.id));
    const decimals = getCurrencyInfo(tenant?.currency_code ?? 'SAR').decimals;
    const signature = (lines: Array<{ material_id: string; qty_per_unit: number }>) =>
      lines
        .map((l) => `${l.material_id}:${Number(l.qty_per_unit)}`)
        .sort()
        .join('|');

    for (const box of boxes) {
      const config = box.box_config!;
      const cost = computeBoxCost(config, products, materials, decimals);
      const wanted = signature(buildBoxRecipeLines(config, recipes, known));
      const current = signature(recipes.filter((r) => r.product_id === box.id));
      if (wanted === current && cost === Number(box.cost)) continue;
      const updated: Product = { ...box, cost, updated_at: new Date().toISOString() };
      if (wanted !== current) {
        await get().saveProduct({ product: updated, recipes: [] });
        continue;
      }
      await writeWithOutbox({ table: db.products, record: updated, tenantId, entityType: 'product' });
      set((state) => ({ products: state.products.map((p) => (p.id === box.id ? updated : p)) }));
    }
  },

  deleteProduct: async (productId, tenantId) => {
    const usedIn = findBoxesUsing(productId, get().products);
    if (usedIn.length > 0) {
      throw new Error(`⚠️ الصنف موجود داخل: ${usedIn.map((b) => b.name_ar).join('، ')}. عدّل العلبة أولاً ثم احذفه.`);
    }
    const choiceIn = findChoicesUsing(productId, get().products);
    if (choiceIn.length > 0) {
      throw new Error(`⚠️ الصنف اختيار داخل: ${choiceIn.map((p) => p.name_ar).join('، ')}. احذفه من اختياراتها أولاً.`);
    }
    const existingProd =
      (await db.products.get(productId)) || get().products.find((p) => p.id === productId);
    const existingRecipes = await db.product_recipes.where('product_id').equals(productId).toArray();
    for (const r of existingRecipes) {
      await deleteWithOutbox({
        table: db.product_recipes,
        id: r.id,
        tenantId,
        entityType: 'product_recipe',
      });
    }
    await deleteWithOutbox({
      table: db.products,
      id: productId,
      tenantId,
      entityType: 'product',
    });
    if (existingProd?.image_url) {
      void deleteTenantAssetImage(existingProd.image_url, tenantId);
    }
    set((state) => ({
      products: state.products.filter((p) => p.id !== productId),
      productRecipes: state.productRecipes.filter((r) => r.product_id !== productId),
    }));
    void useSyncStore.getState().refreshStats();
  },

  toggleProductAvailability: async (productId) => {
    const existing = get().products.find((p) => p.id === productId);
    if (!existing) return null;

    const updated: Product = {
      ...existing,
      available: !existing.available,
      updated_at: new Date().toISOString(),
    };

    await writeWithOutbox({
      table: db.products,
      record: updated,
      tenantId: existing.tenant_id,
      entityType: 'product',
    });

    set((state) => ({
      products: state.products.map((p) => (p.id === productId ? updated : p)),
    }));
    void useSyncStore.getState().refreshStats();
    return updated;
  },

  duplicateProduct: async (productId, maxProductsLimit) => {
    if (isDuplicatingProduct) {
      return { ok: false, error: 'جاري نسخ الصنف بالفعل...' };
    }
    isDuplicatingProduct = true;
    try {
      const state = get();
      const orig = state.products.find((p) => p.id === productId);
      if (!orig) return { ok: false, error: 'الصنف غير موجود' };
      const exactCount = await db.products.where('tenant_id').equals(orig.tenant_id).count();
      if (typeof maxProductsLimit === 'number' && exactCount >= maxProductsLimit) {
        return {
          ok: false,
          error: `وصلت للحد الأقصى لعدد الأصناف المسموح به في باقتك (${maxProductsLimit})`,
        };
      }

      const nowIso = new Date().toISOString();
      const clonedProduct: Product = {
        ...orig,
        id: generateUuidV4(),
        name_ar: `${orig.name_ar} (نسخة)`,
        name_en: orig.name_en ? `${orig.name_en} (Copy)` : '',
        barcode: '',
        modifiers: (orig.modifiers || []).map((m) => ({ ...m, id: generateUuidV4() })),
        removals: (orig.removals || []).map((r) => ({ ...r, id: generateUuidV4() })),
        updated_at: nowIso,
      };

      const origRecipes = state.productRecipes
        .filter((r) => r.product_id === orig.id)
        .map((r) => ({ material_id: r.material_id, qty_per_unit: r.qty_per_unit }));

      await get().saveProduct({ product: clonedProduct, recipes: origRecipes });
      return { ok: true, product: clonedProduct };
    } finally {
      isDuplicatingProduct = false;
    }
  },

  updateProductPriceOrCost: async (productId, field, value, decimals = 3) => {
    const existing = get().products.find((p) => p.id === productId);
    if (!existing) return null;
    const rawNum = Number(value);
    if (!Number.isFinite(rawNum) || rawNum < 0) return null;
    const cleanVal = roundMoney(Math.min(1_000_000, rawNum), decimals);
    const updated: Product = {
      ...existing,
      [field]: cleanVal,
      updated_at: new Date().toISOString(),
    };
    await writeWithOutbox({
      table: db.products,
      record: updated,
      tenantId: existing.tenant_id,
      entityType: 'product',
    });
    set((state) => ({
      products: state.products.map((p) => (p.id === productId ? updated : p)),
    }));
    void useSyncStore.getState().refreshStats();
    if (field === 'cost' && !isBox(existing)) await get().refreshBoxes(existing.tenant_id, productId);
    return updated;
  },

  saveRawMaterial: async ({
    id,
    tenantId,
    branchId,
    name,
    category,
    unit,
    current_stock,
    min_threshold,
    unit_cost,
  }) => {
    // When editing an existing raw material's metadata, preserve latest live stock from Dexie
    // so concurrent POS sales or purchases aren't silently overwritten by a stale modal snapshot
    const existing = id ? await db.raw_materials.get(id) : undefined;
    const safeStock = existing
      ? Number(existing.current_stock) || 0
      : roundMoney(Math.max(0, Number.isFinite(current_stock) ? current_stock : 0), 3);

    const record: RawMaterial = {
      id: id || generateUuidV4(),
      tenant_id: tenantId,
      branch_id: branchId,
      name: name.trim(),
      category: category.trim() || 'مواد خام',
      unit: unit.trim() || 'كجم',
      current_stock: safeStock,
      min_threshold: roundMoney(Math.max(0, Number.isFinite(min_threshold) ? min_threshold : 0), 3),
      unit_cost: roundMoney(Math.max(0, Number.isFinite(unit_cost) ? unit_cost : 0), 3),
      updated_at: new Date().toISOString(),
    };

    // When editing metadata on an existing raw material, omit `current_stock` from outboxPayload
    // so concurrent POS BOM deductions on other terminals are never overwritten (M-15).
    await writeWithOutbox({
      table: db.raw_materials,
      record,
      tenantId,
      entityType: 'raw_material',
      ...(existing
        ? {
            outboxPayload: {
              id: record.id,
              tenant_id: record.tenant_id,
              branch_id: record.branch_id,
              name: record.name,
              category: record.category,
              unit: record.unit,
              min_threshold: record.min_threshold,
              unit_cost: record.unit_cost,
              updated_at: record.updated_at,
            },
          }
        : {}),
    });

    set((state) => {
      const exists = state.rawMaterials.some((m) => m.id === record.id);
      const next = exists
        ? state.rawMaterials.map((m) => (m.id === record.id ? record : m))
        : [...state.rawMaterials, record];
      next.sort((a, b) => a.name.localeCompare(b.name, 'ar'));
      return { rawMaterials: next };
    });
    void useSyncStore.getState().refreshStats();
    return record;
  },

  adjustRawMaterialStock: async ({ materialId, newStock, note, actorName }) => {
    if (!Number.isFinite(newStock) || newStock < 0) return;
    const cleanNew = roundMoney(Math.max(0, newStock), 3);
    const nowIso = new Date().toISOString();

    let updatedMat: RawMaterial | null = null;
    let movement: StockMovement | null = null;
    let skipOutbox = false;

    await db.transaction('rw', [db.raw_materials, db.stock_movements, db.sync_outbox], async () => {
      const mat = await db.raw_materials.get(materialId);
      if (!mat) return;
      const delta = roundMoney(cleanNew - (Number(mat.current_stock) || 0), 3);
      updatedMat = {
        ...mat,
        current_stock: cleanNew,
        updated_at: nowIso,
      };
      movement = {
        id: generateUuidV4(),
        tenant_id: mat.tenant_id,
        branch_id: mat.branch_id,
        material_id: mat.id,
        material_name: mat.name,
        unit: mat.unit,
        delta_qty: delta,
        balance_after: cleanNew,
        reason_type: 'manual_adjust',
        ref_id: 'ADJ',
        actor_name: actorName,
        note: note.trim() || 'جرد وتعديل مخزون يدوي',
        created_at: nowIso,
      };
      skipOutbox = shouldSkipOutboxForTenant(mat.tenant_id);
      await db.raw_materials.put(updatedMat);
      await db.stock_movements.put(movement);
      if (!skipOutbox) {
        // Apply stock delta atomically server-side (H-08) so concurrent POS BOM deductions are never clobbered
        await db.sync_outbox.put({
          client_event_id: movement.id,
          tenant_id: mat.tenant_id,
          entity_type: 'stock_movement',
          operation: 'rpc',
          rpc_name: 'apply_raw_material_stock_delta',
          payload: {
            movement_id: movement.id,
            tenant_id: mat.tenant_id,
            branch_id: mat.branch_id,
            material_id: mat.id,
            material_name: movement.material_name,
            unit: movement.unit,
            delta_qty: delta,
            unit_cost: null,
            reason_type: movement.reason_type,
            ref_id: movement.ref_id,
            actor_name: movement.actor_name,
            note: movement.note,
            created_at: movement.created_at,
          },
          status: 'pending',
          retry_count: 0,
          last_error: null,
          next_retry_at: Date.now(),
          created_at: nowIso,
        });
      }
    });

    if (!updatedMat || !movement) return;
    const finalMat = updatedMat;
    const finalMove = movement;
    set((state) => ({
      rawMaterials: state.rawMaterials.map((m) => (m.id === materialId ? finalMat : m)),
      stockMovements: [finalMove, ...state.stockMovements].slice(0, 120),
    }));
    void useSyncStore.getState().refreshStats();
    if (!skipOutbox) {
      useSyncStore.getState().scheduleAutoSync();
    }
  },

  deleteRawMaterial: async (materialId, tenantId) => {
    await deleteWithOutbox({
      table: db.raw_materials,
      id: materialId,
      tenantId,
      entityType: 'raw_material',
    });
    // Mirror Postgres ON DELETE CASCADE locally to eliminate orphaned recipe, batch & stock movement rows
    await Promise.all([
      db.product_recipes.where('material_id').equals(materialId).delete(),
      db.inventory_batches.where('material_id').equals(materialId).delete(),
      db.stock_movements.where('material_id').equals(materialId).delete(),
    ]);
    set((state) => ({
      rawMaterials: state.rawMaterials.filter((m) => m.id !== materialId),
      inventoryBatches: state.inventoryBatches.filter((b) => b.material_id !== materialId),
      productRecipes: state.productRecipes.filter((r) => r.material_id !== materialId),
      stockMovements: state.stockMovements.filter((sm) => sm.material_id !== materialId),
    }));
    void useSyncStore.getState().refreshStats();
  },

  saveInventoryBatch: async ({
    id,
    tenantId,
    branchId,
    materialId,
    batchCode,
    qtyInitial,
    qtyRemaining,
    unitCost,
    manufacturedDate = null,
    expiryDate = null,
    notes = '',
    alsoIncreaseStock = false,
    actorName = 'مدير المخزون',
  }) => {
    const mat = await db.raw_materials.get(materialId);
    if (!mat || mat.tenant_id !== tenantId) return null;
    const nowIso = new Date().toISOString();
    const existing = id ? await db.inventory_batches.get(id) : undefined;
    const cleanInit = roundMoney(Math.max(0.001, Number.isFinite(qtyInitial) ? qtyInitial : 0), 3);
    const cleanRem =
      qtyRemaining !== undefined
        ? roundMoney(Math.max(0, Math.min(cleanInit, Number(qtyRemaining) || 0)), 3)
        : existing
          ? existing.qty_remaining
          : cleanInit;

    const record: InventoryBatch = {
      id: id || generateUuidV4(),
      tenant_id: tenantId,
      branch_id: branchId,
      material_id: mat.id,
      material_name: mat.name,
      unit: mat.unit,
      batch_code: batchCode.trim() || `LOT-${nowIso.slice(2, 10).replace(/-/g, '')}`,
      qty_initial: cleanInit,
      qty_remaining: cleanRem,
      unit_cost: roundMoney(Math.max(0, Number.isFinite(unitCost) ? unitCost : mat.unit_cost), 3),
      manufactured_date: manufacturedDate?.trim() || null,
      expiry_date: expiryDate?.trim() || null,
      status: cleanRem <= 0 ? 'depleted' : existing?.status === 'disposed' ? 'disposed' : 'active',
      notes: notes.trim(),
      created_at: existing?.created_at || nowIso,
      updated_at: nowIso,
    };

    await writeWithOutbox({
      table: db.inventory_batches,
      record,
      tenantId,
      entityType: 'inventory_batch',
    });

    if (!existing && alsoIncreaseStock && cleanInit > 0) {
      const nextStock = roundMoney((Number(mat.current_stock) || 0) + cleanInit, 3);
      await get().adjustRawMaterialStock({
        materialId: mat.id,
        newStock: nextStock,
        note: `توريد دفعة #${record.batch_code}${record.expiry_date ? ` (صلاحية ${record.expiry_date})` : ''}`,
        actorName,
      });
    }

    set((state) => {
      const exists = state.inventoryBatches.some((b) => b.id === record.id);
      const next = exists
        ? state.inventoryBatches.map((b) => (b.id === record.id ? record : b))
        : [record, ...state.inventoryBatches];
      next.sort((a, b) => (a.expiry_date || '9999-12-31').localeCompare(b.expiry_date || '9999-12-31'));
      return { inventoryBatches: next };
    });
    void useSyncStore.getState().refreshStats();
    return record;
  },

  disposeInventoryBatch: async ({ batchId, actorName, note }) => {
    const batch = await db.inventory_batches.get(batchId);
    if (!batch || batch.status === 'disposed') {
      return { ok: false, disposedQty: 0 };
    }
    const disposedQty = roundMoney(Math.max(0, Number(batch.qty_remaining) || 0), 3);
    const nowIso = new Date().toISOString();
    const updatedBatch: InventoryBatch = {
      ...batch,
      qty_remaining: 0,
      status: 'disposed',
      notes: [batch.notes, note?.trim() || 'إتلاف هالك / انتهاء صلاحية'].filter(Boolean).join(' • '),
      updated_at: nowIso,
    };

    let updatedMat: RawMaterial | null = null;
    let movement: StockMovement | null = null;
    const skipOutbox = shouldSkipOutboxForTenant(batch.tenant_id);

    await db.transaction(
      'rw',
      [db.inventory_batches, db.raw_materials, db.stock_movements, db.waste_logs, db.sync_outbox],
      async () => {
        await db.inventory_batches.put(updatedBatch);
        if (!skipOutbox) {
          await db.sync_outbox.put({
            client_event_id: generateUuidV4(),
            tenant_id: batch.tenant_id,
            entity_type: 'inventory_batch',
            operation: 'upsert',
            payload: updatedBatch as unknown as Record<string, unknown>,
            status: 'pending',
            retry_count: 0,
            last_error: null,
            next_retry_at: Date.now(),
            created_at: nowIso,
          });
        }

        if (disposedQty > 0) {
          const wasteEntry: WasteLog = {
            id: generateUuidV4(),
            client_event_id: generateUuidV4(),
            tenant_id: batch.tenant_id,
            branch_id: batch.branch_id,
            kind: 'material',
            item_id: batch.material_id,
            item_name: batch.material_name,
            unit: batch.unit,
            qty: disposedQty,
            unit_cost: roundMoney(Math.max(0, Number(batch.unit_cost) || 0), 3),
            total_cost: roundMoney(disposedQty * Math.max(0, Number(batch.unit_cost) || 0), 3),
            reason: 'expired',
            waste_date: nowIso.slice(0, 10),
            actor_name: actorName || 'مدير المخزون',
            notes: note?.trim() || `إتلاف دفعة منتهية #${batch.batch_code}`,
            created_at: nowIso,
          };
          await db.waste_logs.put(wasteEntry);
          if (!skipOutbox) {
            await db.sync_outbox.put({
              client_event_id: wasteEntry.client_event_id,
              tenant_id: batch.tenant_id,
              entity_type: 'waste_log',
              operation: 'upsert',
              payload: wasteEntry as unknown as Record<string, unknown>,
              status: 'pending',
              retry_count: 0,
              last_error: null,
              next_retry_at: Date.now(),
              created_at: nowIso,
            });
          }
          const mat = await db.raw_materials.get(batch.material_id);
          if (mat) {
            const nextStock = roundMoney(Math.max(0, (Number(mat.current_stock) || 0) - disposedQty), 3);
            const actualDelta = roundMoney(nextStock - (Number(mat.current_stock) || 0), 3);
            updatedMat = { ...mat, current_stock: nextStock, updated_at: nowIso };
            movement = {
              id: generateUuidV4(),
              tenant_id: mat.tenant_id,
              branch_id: mat.branch_id,
              material_id: mat.id,
              material_name: mat.name,
              unit: mat.unit,
              delta_qty: actualDelta,
              balance_after: nextStock,
              reason_type: 'waste',
              ref_id: batch.batch_code,
              actor_name: actorName || 'مدير المخزون',
              note: note?.trim() || `إتلاف دفعة منتهية #${batch.batch_code}`,
              created_at: nowIso,
            };
            await db.raw_materials.put(updatedMat);
            await db.stock_movements.put(movement);
            if (!skipOutbox) {
              await db.sync_outbox.put({
                client_event_id: movement.id,
                tenant_id: mat.tenant_id,
                entity_type: 'stock_movement',
                operation: 'rpc',
                rpc_name: 'apply_raw_material_stock_delta',
                payload: {
                  movement_id: movement.id,
                  tenant_id: mat.tenant_id,
                  branch_id: mat.branch_id,
                  material_id: mat.id,
                  material_name: movement.material_name,
                  unit: movement.unit,
                  delta_qty: actualDelta,
                  unit_cost: null,
                  reason_type: 'waste',
                  ref_id: movement.ref_id,
                  actor_name: movement.actor_name,
                  note: movement.note,
                  created_at: movement.created_at,
                },
                status: 'pending',
                retry_count: 0,
                last_error: null,
                next_retry_at: Date.now(),
                created_at: nowIso,
              });
            }
          }
        }
      }
    );

    const finalMat = updatedMat as RawMaterial | null;
    const finalMove = movement as StockMovement | null;
    set((state) => ({
      inventoryBatches: state.inventoryBatches.map((b) => (b.id === batchId ? updatedBatch : b)),
      rawMaterials: finalMat
        ? state.rawMaterials.map((m) => (m.id === finalMat.id ? finalMat : m))
        : state.rawMaterials,
      stockMovements: finalMove ? [finalMove, ...state.stockMovements].slice(0, 120) : state.stockMovements,
    }));
    void useSyncStore.getState().refreshStats();
    if (!skipOutbox) {
      useSyncStore.getState().scheduleAutoSync();
    }
    return { ok: true, disposedQty };
  },

  deleteInventoryBatch: async (batchId, tenantId) => {
    await deleteWithOutbox({
      table: db.inventory_batches,
      id: batchId,
      tenantId,
      entityType: 'inventory_batch',
    });
    set((state) => ({
      inventoryBatches: state.inventoryBatches.filter((b) => b.id !== batchId),
    }));
    void useSyncStore.getState().refreshStats();
  },

  saveCoupon: async ({ tenantId, code, type, value, min_order, expires_at, decimals = 2 }) => {
    const cleanCode = code.trim().toUpperCase().replace(/\s+/g, '');
    if (!cleanCode) return { ok: false, error: 'أدخل كود الخصم' };

    const rawVal = Number(value);
    const rawMin = Number(min_order);
    if (!Number.isFinite(rawVal) || rawVal <= 0) {
      return { ok: false, error: '⚠️ أدخل قيمة خصم صحيحة أكبر من صفر' };
    }
    if (type === 'percent' && rawVal > 100) {
      return { ok: false, error: '⚠️ نسبة الخصم يجب أن لا تتجاوز 100%' };
    }
    if (type === 'fixed' && rawVal > 1_000_000) {
      return { ok: false, error: '⚠️ قيمة الخصم الثابت كبيرة جداً' };
    }
    if (!Number.isFinite(rawMin) || rawMin < 0 || rawMin > 10_000_000) {
      return { ok: false, error: '⚠️ أدخل حداً أدنى للطلب صحيحاً' };
    }

    const duplicate = get().coupons.some(
      (c) => c.tenant_id === tenantId && c.code.toUpperCase() === cleanCode
    );
    if (duplicate) return { ok: false, error: '⚠️ هذا الكود مسجّل مسبقاً' };

    const minUnit = decimals === 0 ? 1 : Number((1 / Math.pow(10, decimals)).toFixed(decimals));
    const numericVal =
      type === 'percent'
        ? roundMoney(Math.min(100, Math.max(0.1, rawVal)), 2)
        : roundMoney(Math.max(minUnit, rawVal), decimals);
    if (numericVal <= 0) {
      return { ok: false, error: '⚠️ قيمة الخصم غير صالحة' };
    }
    const coupon: Coupon = {
      id: generateUuidV4(),
      tenant_id: tenantId,
      code: cleanCode,
      type,
      value: numericVal,
      min_order: roundMoney(Math.max(0, rawMin), decimals),
      expires_at: expires_at.trim(),
      active: true,
      uses_count: 0,
      created_at: new Date().toISOString(),
    };

    await writeWithOutbox({
      table: db.coupons,
      record: coupon,
      tenantId,
      entityType: 'coupon',
    });

    set((state) => ({ coupons: [coupon, ...state.coupons] }));
    void useSyncStore.getState().refreshStats();
    return { ok: true, coupon };
  },

  toggleCouponActive: async (couponId) => {
    const existing = get().coupons.find((c) => c.id === couponId);
    if (!existing) return;
    const updated: Coupon = { ...existing, active: !existing.active };
    await writeWithOutbox({
      table: db.coupons,
      record: updated,
      tenantId: existing.tenant_id,
      entityType: 'coupon',
      // Narrow payload so toggling active never overwrites concurrent remote uses_count increments
      outboxPayload: {
        id: updated.id,
        tenant_id: updated.tenant_id,
        active: updated.active,
      },
    });
    set((state) => ({
      coupons: state.coupons.map((c) => (c.id === couponId ? updated : c)),
    }));
    void useSyncStore.getState().refreshStats();
  },

  deleteCoupon: async (couponId, tenantId) => {
    await deleteWithOutbox({
      table: db.coupons,
      id: couponId,
      tenantId,
      entityType: 'coupon',
    });
    set((state) => ({
      coupons: state.coupons.filter((c) => c.id !== couponId),
    }));
    void useSyncStore.getState().refreshStats();
  },

  validateCouponCode: (rawCode, subtotal, featureAllowed) => {
    if (!featureAllowed) {
      return { ok: false, error: 'أكواد الخصم غير مفعلة في الباقة الحالية' };
    }
    const clean = String(rawCode || '').trim().toUpperCase();
    if (!clean) return { ok: false, error: 'أدخل كود الخصم أولاً' };

    const cpn = get().coupons.find((c) => c.code.toUpperCase() === clean);
    if (!cpn) return { ok: false, error: 'كود الخصم غير صحيح أو غير موجود' };
    if (!cpn.active) return { ok: false, error: 'هذا الكود متوقف حالياً' };

    if (cpn.expires_at) {
      const expTs = new Date(`${cpn.expires_at}T23:59:59`).getTime();
      if (!Number.isNaN(expTs) && Date.now() > expTs) {
        return { ok: false, error: 'انتهت صلاحية كود الخصم' };
      }
    }

    if (subtotal < (Number(cpn.min_order) || 0)) {
      return { ok: false, error: `الحد الأدنى للطلب لهذا الكود هو ${cpn.min_order}` };
    }

    return { ok: true, coupon: cpn };
  },

  findCustomerByPhone: (phone) => {
    const key = normalizePhoneKey(phone);
    if (!key) return undefined;
    return get().customers.find((c) => normalizePhoneKey(c.phone) === key);
  },

  saveCustomer: async ({
    id,
    tenantId,
    name,
    phone,
    customer_type = 'retail',
    credit_enabled = false,
    credit_limit = 0,
    payment_terms_days = 30,
    opening_balance = 0,
    vat_number = '',
    notes = '',
    custom_prices,
    portal_pin,
    decimals = 2,
  }) => {
    const cleanName = name.trim();
    const cleanPhone = normalizePhoneKey(phone);
    if (!cleanName) {
      return { ok: false, error: '⚠️ يرجى إدخال اسم العميل أو المحل.' };
    }
    if (!cleanPhone || cleanPhone.length < 7) {
      return { ok: false, error: '⚠️ يرجى إدخال رقم جوال صحيح للعميل (7 أرقام على الأقل).' };
    }

    const allCusts = await db.customers.where('tenant_id').equals(tenantId).toArray();
    const existing = id
      ? allCusts.find((c) => c.id === id)
      : allCusts.find((c) => normalizePhoneKey(c.phone) === cleanPhone);

    const dupPhone = allCusts.find(
      (c) => c.id !== existing?.id && normalizePhoneKey(c.phone) === cleanPhone
    );
    if (dupPhone) {
      return { ok: false, error: `⚠️ رقم الجوال مسجل مسبقاً للعميل «${dupPhone.name}».` };
    }

    const safeLimit = roundMoney(Math.max(0, Number.isFinite(credit_limit) ? credit_limit : 0), decimals);
    const safeOpening = roundMoney(
      Math.max(0, Number.isFinite(opening_balance) ? opening_balance : 0),
      decimals
    );
    const safeTerms = Math.max(0, Math.min(365, Math.floor(Number(payment_terms_days) || 0)));

    const rawCustom = custom_prices !== undefined ? custom_prices : existing?.custom_prices;
    const cleanCustomPrices: Record<string, number> = {};
    if (rawCustom && typeof rawCustom === 'object') {
      for (const [pid, rawVal] of Object.entries(rawCustom)) {
        const num = Number(rawVal);
        if (pid.trim() && Number.isFinite(num) && num > 0 && num <= 10_000_000) {
          cleanCustomPrices[pid.trim()] = roundMoney(num, decimals);
        }
      }
    }

    const rawPortalPin = portal_pin !== undefined ? portal_pin : existing?.portal_pin ?? '';
    const cleanPortalPin = normalizePhoneKey(rawPortalPin).slice(0, 8);

    const record: Customer = {
      id: existing?.id || id || generateUuidV4(),
      tenant_id: tenantId,
      name: cleanName,
      phone: cleanPhone,
      customer_type,
      credit_enabled: Boolean(credit_enabled),
      credit_limit: safeLimit,
      payment_terms_days: safeTerms,
      opening_balance: safeOpening,
      vat_number: vat_number.trim(),
      notes: notes.trim(),
      custom_prices: cleanCustomPrices,
      portal_pin: cleanPortalPin,
      loyalty_points: existing?.loyalty_points ?? 0,
      redeemed_points: existing?.redeemed_points ?? 0,
      total_spent: existing?.total_spent ?? 0,
      visits_count: existing?.visits_count ?? 0,
      last_order_at: existing?.last_order_at ?? null,
      created_at: existing?.created_at || new Date().toISOString(),
    };

    await writeWithOutbox({
      table: db.customers,
      record,
      tenantId,
      entityType: 'customer',
    });

    set((state) => {
      const exists = state.customers.some((c) => c.id === record.id);
      const next = exists
        ? state.customers.map((c) => (c.id === record.id ? record : c))
        : [record, ...state.customers];
      return { customers: next };
    });
    void useSyncStore.getState().refreshStats();
    return { ok: true, customer: record };
  },

  deleteCustomer: async (customerId, tenantId) => {
    const existing = await db.customers.get(customerId);
    if (!existing || existing.tenant_id !== tenantId) {
      return { ok: false, error: 'العميل غير موجود.' };
    }
    const [custOrders, custNotes, custPays] = await Promise.all([
      db.orders.where('tenant_id').equals(tenantId).toArray(),
      db.credit_notes.where('tenant_id').equals(tenantId).toArray(),
      db.customer_payments.where('[tenant_id+customer_id]').equals([tenantId, customerId]).toArray(),
    ]);
    const { computeCustomerBalanceSummary } = await import('../services/creditLedger');
    const summary = computeCustomerBalanceSummary({
      customer: existing,
      orders: custOrders,
      creditNotes: custNotes,
      payments: custPays,
    });
    if (summary.currentBalance > 0) {
      return {
        ok: false,
        error: `⚠️ لا يمكن حذف العميل «${existing.name}» لوجود رصيد آجل مستحق (${summary.currentBalance}).`,
      };
    }
    await deleteWithOutbox({
      table: db.customers,
      id: customerId,
      tenantId,
      entityType: 'customer',
    });
    set((state) => ({
      customers: state.customers.filter((c) => c.id !== customerId),
    }));
    void useSyncStore.getState().refreshStats();
    return { ok: true };
  },
}));
