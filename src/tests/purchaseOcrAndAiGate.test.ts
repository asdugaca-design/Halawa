import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { onRequestGet, onRequestPost } from '../../functions/api/ai-ocr';
import { DEFAULT_PLAN_MATRIX, type PlanDefinition, type PlanId } from '../contracts/constants';
import type { Purchase, RawMaterial, Supplier } from '../contracts/types';
import { db, DEMO_IDS, seedInitialDemoDataIfEmpty } from '../db/dexie';
import { executeAiToolCall } from '../services/aiAssistantTools';
import { hasSubscriptionFeature, resolveTenantFeatures } from '../services/entitlements';
import {
  enrichOcrInvoiceWithCatalogAndAlerts,
  evaluatePurchaseItemPriceAlert,
  inferRawMaterialCategory,
  matchRawMaterialByName,
  matchSupplierByName,
} from '../services/purchaseOcr';
import { useCatalogStore } from '../stores/catalogStore';
import { useFinanceStore } from '../stores/financeStore';
import { usePosStore } from '../stores/posStore';

describe('Batch 4: Enterprise AI/OCR Feature Gate, Vision OCR Endpoint, Price-Spike Alerts & Credit AI Tool', () => {
  beforeEach(async () => {
    await db.delete();
    await db.open();
    await seedInitialDemoDataIfEmpty();
    await useCatalogStore.getState().loadCatalog(DEMO_IDS.TENANT_ALASALAH, DEMO_IDS.BRANCH_MAIN_1);
    usePosStore.getState().clearCart(true);
  });

  it('gates aiAssistant strictly to enterprise by default while respecting per-tenant feature_overrides and stale plan_matrix rows', () => {
    expect(hasSubscriptionFeature({ plan_id: 'free', feature_overrides: null }, DEFAULT_PLAN_MATRIX, 'aiAssistant')).toBe(false);
    expect(hasSubscriptionFeature({ plan_id: 'basic', feature_overrides: null }, DEFAULT_PLAN_MATRIX, 'aiAssistant')).toBe(false);
    expect(hasSubscriptionFeature({ plan_id: 'pro', feature_overrides: null }, DEFAULT_PLAN_MATRIX, 'aiAssistant')).toBe(false);
    expect(hasSubscriptionFeature({ plan_id: 'enterprise', feature_overrides: null }, DEFAULT_PLAN_MATRIX, 'aiAssistant')).toBe(true);

    // Super admin can grant AI to a pro/basic client via feature_overrides
    expect(
      hasSubscriptionFeature(
        { plan_id: 'pro', feature_overrides: { aiAssistant: true } },
        DEFAULT_PLAN_MATRIX,
        'aiAssistant'
      )
    ).toBe(true);
    // And disable AI for an enterprise client via feature_overrides
    expect(
      hasSubscriptionFeature(
        { plan_id: 'enterprise', feature_overrides: { aiAssistant: false } },
        DEFAULT_PLAN_MATRIX,
        'aiAssistant'
      )
    ).toBe(false);

    // Stale plan_matrix pulled from pre-migration DB (missing aiAssistant key) still resolves safely
    const staleMatrix = structuredClone(DEFAULT_PLAN_MATRIX) as Record<PlanId, PlanDefinition>;
    delete (staleMatrix.enterprise.features as Partial<Record<string, boolean>>).aiAssistant;
    delete (staleMatrix.pro.features as Partial<Record<string, boolean>>).aiAssistant;
    expect(resolveTenantFeatures({ plan_id: 'enterprise', feature_overrides: null }, staleMatrix).aiAssistant).toBe(true);
    expect(resolveTenantFeatures({ plan_id: 'pro', feature_overrides: null }, staleMatrix).aiAssistant).toBe(false);
  });

  it('matches Arabic raw materials/suppliers and detects price-increase alerts accurately across units', () => {
    const materials: RawMaterial[] = [
      {
        id: 'mat_pistachio',
        tenant_id: 't1',
        branch_id: 'b1',
        name: 'فستق حلبي مقشر',
        category: 'مكسرات',
        unit: 'كجم',
        current_stock: 5,
        min_threshold: 2,
        unit_cost: 90,
        updated_at: '2026-12-01T00:00:00Z',
      },
      {
        id: 'mat_ghee',
        tenant_id: 't1',
        branch_id: 'b1',
        name: 'سمن حيواني فاخر',
        category: 'ألبان',
        unit: 'كجم',
        current_stock: 10,
        min_threshold: 3,
        unit_cost: 50,
        updated_at: '2026-12-01T00:00:00Z',
      },
    ];

    const suppliers: Supplier[] = [
      {
        id: 'sup_1',
        tenant_id: 't1',
        name: 'مؤسسة الشام للمكسرات',
        phone: '0550001122',
        vat_number: '300000000000003',
        notes: '',
        created_at: '2026-11-01T00:00:00Z',
      },
    ];

    const historicalPurchases: Purchase[] = [
      {
        id: 'pur_old',
        client_event_id: 'ce_old',
        tenant_id: 't1',
        branch_id: 'b1',
        reference_number: 'PUR-1001',
        purchase_date: '2026-12-05',
        supplier_id: 'sup_1',
        supplier_name: 'مؤسسة الشام للمكسرات',
        category: 'مواد خام ومكونات',
        vat_mode: 'exclusive',
        vat_rate: 15,
        items: [
          {
            name: 'فستق حلبي مقشر',
            unit: 'كجم',
            qty: 5,
            unit_cost: 100, // Last purchase was 100 SAR/kg
            line_total: 500,
            linked_material_id: 'mat_pistachio',
            linked_product_id: null,
            update_product_cost: false,
          },
        ],
        subtotal: 500,
        vat_amount: 75,
        total: 575,
        paid_amount: 575,
        remaining_amount: 0,
        payment_status: 'paid',
        payments: [],
        notes: '',
        created_at: '2026-12-05T10:00:00Z',
      },
    ];

    expect(matchRawMaterialByName('فستق حلبي', materials)?.id).toBe('mat_pistachio');
    expect(matchSupplierByName('الشام للمكسرات', suppliers)?.id).toBe('sup_1');

    // Pistachio jumped from 100 to 120 SAR/kg => +20% increase alert!
    const hikeAlert = evaluatePurchaseItemPriceAlert({
      name: 'فستق حلبي',
      unit: 'كجم',
      unitCost: 120,
      linkedMaterialId: 'mat_pistachio',
      purchases: historicalPurchases,
      rawMaterials: materials,
      decimals: 2,
    });
    expect(hikeAlert.status).toBe('increase');
    expect(hikeAlert.previousUnitCost).toBe(100);
    expect(hikeAlert.changePct).toBe(20);
    expect(hikeAlert.diffAmount).toBe(20);

    // Ghee has no prior purchase -> falls back to rawMaterial.unit_cost (50 SAR/kg); buying at 45 => -10% decrease!
    const dropAlert = evaluatePurchaseItemPriceAlert({
      name: 'سمن حيواني فاخر',
      unit: 'كجم',
      unitCost: 45,
      linkedMaterialId: 'mat_ghee',
      purchases: historicalPurchases,
      rawMaterials: materials,
      decimals: 2,
    });
    expect(dropAlert.status).toBe('decrease');
    expect(dropAlert.previousUnitCost).toBe(50);
    expect(dropAlert.changePct).toBe(-10);

    // Full enrichment counts price increases & auto-links both supplier and material
    const enriched = enrichOcrInvoiceWithCatalogAndAlerts({
      invoice: {
        supplier_name: 'مؤسسة الشام للمكسرات',
        supplier_phone: '',
        supplier_vat_number: '',
        invoice_number: 'SUP-99',
        purchase_date: '2026-12-23',
        vat_mode: 'exclusive',
        vat_rate: 15,
        subtotal: 690,
        vat_amount: 103.5,
        total: 793.5,
        confidence: 'high',
        notes: '',
        items: [
          { name: 'فستق حلبي', unit: 'كجم', qty: 5, unit_cost: 120, line_total: 600, matched_material_id: null },
          { name: 'سمن حيواني فاخر', unit: 'كجم', qty: 2, unit_cost: 45, line_total: 90, matched_material_id: null },
        ],
      },
      rawMaterials: materials,
      suppliers,
      purchases: historicalPurchases,
      decimals: 2,
    });
    expect(enriched.matched_supplier_id).toBe('sup_1');
    expect(enriched.items[0].matched_material_id).toBe('mat_pistachio');
    expect(enriched.items[1].matched_material_id).toBe('mat_ghee');
    expect(enriched.priceIncreaseCount).toBe(1);
  });

  it('handles /api/ai-ocr Vision requests securely, parses Arabic OCR JSON, and falls back when primary model fails', async () => {
    // Health check when AI binding is absent
    const getUnconf = await onRequestGet({
      request: new Request('https://halawa-51w.pages.dev/api/ai-ocr', { method: 'GET' }),
      env: {},
    });
    expect((await getUnconf.json()).configured).toBe(false);

    // Blocks cross-origin CSRF
    const csrfRes = await onRequestPost({
      request: new Request('https://halawa-51w.pages.dev/api/ai-ocr', {
        method: 'POST',
        headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' },
        body: JSON.stringify({ imageDataUrl: 'data:image/jpeg;base64,AAAA' }),
      }),
      env: { AI: { run: vi.fn() } },
    });
    expect(csrfRes.status).toBe(403);

    // Primary throws -> falls back to Llama 4 Scout, parses fenced JSON with Arabic digits & computes unit_cost
    const mockRun = vi
      .fn()
      .mockRejectedValueOnce(new Error('Primary model temporarily busy'))
      .mockResolvedValueOnce({
        response: [
          '```json',
          JSON.stringify({
            supplier_name: 'مخابز الشرق',
            invoice_number: 'INV-554',
            purchase_date: '23/12/2026',
            vat_mode: 'exclusive',
            vat_rate: '١٥',
            confidence: 'high',
            items: [
              {
                name: 'كنافة شعر طازجة',
                unit: 'كجم',
                qty: '١٠',
                unit_cost: 0,
                line_total: '٢٥٠',
                matched_material_id: 'mat_valid_1',
              },
              {
                name: 'صنف بدون ربط',
                unit: 'علبة',
                qty: 2,
                unit_cost: 15,
                line_total: 0,
                matched_material_id: 'hallucinated_id',
              },
            ],
          }),
          '```',
        ].join('\n'),
      });

    const okRes = await onRequestPost({
      request: new Request('https://halawa-51w.pages.dev/api/ai-ocr', {
        method: 'POST',
        headers: {
          Origin: 'https://halawa-51w.pages.dev',
          'Sec-Fetch-Site': 'same-origin',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          imageDataUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
          currencyCode: 'SAR',
          vatMode: 'exclusive',
          vatRate: 15,
          knownMaterials: [{ id: 'mat_valid_1', name: 'عجينة كنافة', unit: 'كجم' }],
        }),
      }),
      env: { AI: { run: mockRun } },
    });

    expect(okRes.status).toBe(200);
    const body = await okRes.json();
    expect(body.ok).toBe(true);
    expect(body.model).toBe('@cf/meta/llama-4-scout-17b-16e-instruct');
    expect(body.invoice.purchase_date).toBe('2026-12-23');
    expect(body.invoice.vat_rate).toBe(15);
    expect(body.invoice.items).toHaveLength(2);
    expect(body.invoice.items[0].qty).toBe(10);
    expect(body.invoice.items[0].unit_cost).toBe(25); // 250 / 10
    expect(body.invoice.items[0].matched_material_id).toBe('mat_valid_1');
    expect(body.invoice.items[1].line_total).toBe(30); // 2 * 15
    expect(body.invoice.items[1].matched_material_id).toBeNull(); // hallucinated ID stripped!
  });

  it('executes get_credit_receivables AI tool returning live credit balances and overdue shops', async () => {
    const tenant = (await db.tenants.get(DEMO_IDS.TENANT_ALASALAH))!;
    const branch = (await db.branches.get(DEMO_IDS.BRANCH_MAIN_1))!;
    const owner = (await db.staff_members.get(DEMO_IDS.STAFF_OWNER_1))!;
    const prod = useCatalogStore.getState().products[0];

    const shopRes = await useCatalogStore.getState().saveCustomer({
      tenantId: tenant.id,
      name: 'حلويات النخبة (جملة)',
      phone: '0557778899',
      customer_type: 'wholesale',
      credit_enabled: true,
      credit_limit: 5000,
      payment_terms_days: 7,
      opening_balance: 300,
    });
    expect(shopRes.ok).toBe(true);

    // Issue a past-due credit invoice
    const pos = usePosStore.getState();
    pos.addProductToCart(prod);
    pos.selectCustomerForOrder(shopRes.customer!, useCatalogStore.getState().products, 2);
    pos.setPaymentMethod('credit');
    pos.setCreditDueDate('2025-01-01'); // overdue!
    const sale = await usePosStore.getState().completeSale({ tenant, branch, staff: owner });
    expect(sale.ok).toBe(true);

    const res = await executeAiToolCall(
      { id: 'cr1', name: 'get_credit_receivables', arguments: { only_overdue: true } },
      { tenant, branch, staff: owner, isSuperAdmin: false, planMatrix: DEFAULT_PLAN_MATRIX }
    );
    expect(res.resultForModel.ok).toBe(true);
    expect(Number(res.resultForModel.total_receivables)).toBeGreaterThan(300);
    expect(Number(res.resultForModel.overdue_customers_count)).toBeGreaterThanOrEqual(1);
  });

  it('auto-detects missing OCR items (bread+eggs exist, flour is new), avoids false Arabic substring match (دقيق أبيض ≠ بيض), and atomically creates+stocks new raw materials with FIFO cloud outbox order', async () => {
    const tenantId = '11111111-2222-4333-8444-555555555555'; // Non-demo UUID so sync_outbox FIFO is verified too!
    const branchId = '22222222-3333-4444-8555-666666666666';

    const breadMat = await useCatalogStore.getState().saveRawMaterial({
      tenantId,
      branchId,
      name: 'خبز',
      category: 'دقيق ومخبوزات',
      unit: 'حبة',
      current_stock: 10,
      min_threshold: 2,
      unit_cost: 2,
    });
    const eggMat = await useCatalogStore.getState().saveRawMaterial({
      tenantId,
      branchId,
      name: 'بيض',
      category: 'ألبان وبيض وسمن',
      unit: 'طبق',
      current_stock: 5,
      min_threshold: 1,
      unit_cost: 16,
    });

    // Ensure "دقيق أبيض" NEVER false-matches "بيض" (even though "ابيض" contains "بيض"), while "الخبز" & "البيض" match!
    const existingList = [breadMat, eggMat];
    expect(matchRawMaterialByName('الخبز', existingList)?.id).toBe(breadMat.id);
    expect(matchRawMaterialByName('بيض طازج', existingList)?.id).toBe(eggMat.id);
    expect(matchRawMaterialByName('دقيق', existingList)).toBeNull();
    expect(matchRawMaterialByName('دقيق أبيض', existingList)).toBeNull();
    expect(inferRawMaterialCategory('دقيق أبيض')).toBe('دقيق ومخبوزات');

    // Enrich an OCR invoice containing bread + eggs + new flour (plus duplicate flour line to test deduplication!)
    const enriched = enrichOcrInvoiceWithCatalogAndAlerts({
      invoice: {
        supplier_name: 'مطحنة الرياض',
        supplier_phone: '0501112222',
        supplier_vat_number: '',
        invoice_number: 'SUP-77',
        purchase_date: '2026-12-23',
        vat_mode: 'exclusive',
        vat_rate: 15,
        subtotal: 196,
        vat_amount: 29.4,
        total: 225.4,
        confidence: 'high',
        notes: '',
        items: [
          { name: 'خبز', unit: 'حبة', qty: 20, unit_cost: 2, line_total: 40, matched_material_id: null },
          { name: 'بيض', unit: 'طبق', qty: 3, unit_cost: 16, line_total: 48, matched_material_id: null },
          { name: 'دقيق أبيض', unit: 'كيس', qty: 2, unit_cost: 36, line_total: 72, matched_material_id: null },
          { name: 'الدقيق الأبيض', unit: 'كيس', qty: 1, unit_cost: 36, line_total: 36, matched_material_id: null },
        ],
      },
      rawMaterials: existingList,
      suppliers: [],
      purchases: [],
      decimals: 2,
    });

    expect(enriched.items[0].matched_material_id).toBe(breadMat.id);
    expect(enriched.items[0].isNewMaterial).toBe(false);
    expect(enriched.items[1].matched_material_id).toBe(eggMat.id);
    expect(enriched.items[1].isNewMaterial).toBe(false);
    expect(enriched.items[2].matched_material_id).toBeNull();
    expect(enriched.items[2].isNewMaterial).toBe(true);
    expect(enriched.unmatchedItemsCount).toBe(1); // Deduplicated دقيق أبيض + الدقيق الأبيض!
    expect(enriched.unmatchedItemNames).toEqual(['دقيق أبيض']);

    // Clear prior setup outbox entries so we inspect ONLY savePurchase FIFO order
    await db.sync_outbox.clear();

    const saved = await useFinanceStore.getState().savePurchase({
      tenantId,
      branchId,
      purchaseDate: '2026-12-23',
      supplierId: null,
      supplierName: 'مطحنة الرياض',
      category: 'مواد خام ومكونات',
      vatMode: 'exclusive',
      vatRate: 15,
      items: enriched.items.map((it) => ({
        name: it.name,
        unit: it.unit,
        qty: it.qty,
        unit_cost: it.unit_cost,
        line_total: it.line_total,
        linked_material_id: it.matched_material_id,
        linked_product_id: null,
        update_product_cost: false,
        auto_create_material: !it.matched_material_id,
      })),
      initialPaidAmount: 225.4,
      paymentMethod: 'transfer',
      notes: 'اختبار إضافة الصنف تلقائياً من الفاتورة',
      actorName: 'المدير',
      decimals: 2,
    });

    // Verify catalog now has exactly 3 raw materials: bread (30), eggs (8), and auto-created flour (2 + 1 = 3)!
    const allMats = await db.raw_materials
      .where('[tenant_id+branch_id]')
      .equals([tenantId, branchId])
      .toArray();
    expect(allMats).toHaveLength(3);

    const updatedBread = allMats.find((m) => m.id === breadMat.id)!;
    const updatedEggs = allMats.find((m) => m.id === eggMat.id)!;
    const createdFlour = allMats.find((m) => m.name === 'دقيق أبيض')!;

    expect(updatedBread.current_stock).toBe(30); // 10 + 20
    expect(updatedEggs.current_stock).toBe(8); // 5 + 3
    expect(createdFlour).toBeTruthy();
    expect(createdFlour.category).toBe('دقيق ومخبوزات');
    expect(createdFlour.unit).toBe('كيس');
    expect(createdFlour.current_stock).toBe(3); // 2 + 1 deduplicated!
    expect(createdFlour.unit_cost).toBe(36);

    // Saved purchase items also point to the newly created flour material ID (so deletePurchase reverses cleanly)
    expect(saved.items[2].linked_material_id).toBe(createdFlour.id);
    expect(saved.items[3].linked_material_id).toBe(createdFlour.id);

    // Verify strict FIFO cloud sync order: raw_material upsert (stock=0) MUST precede purchase & stock_movement RPCs
    const outbox = await db.sync_outbox.orderBy('id').toArray();
    const rawMatIdx = outbox.findIndex(
      (q) => q.entity_type === 'raw_material' && q.payload.id === createdFlour.id
    );
    const firstFlourDeltaIdx = outbox.findIndex(
      (q) => q.entity_type === 'stock_movement' && q.payload.material_id === createdFlour.id
    );
    expect(rawMatIdx).toBeGreaterThanOrEqual(0);
    expect(firstFlourDeltaIdx).toBeGreaterThan(rawMatIdx);
    expect(outbox[rawMatIdx].payload.current_stock).toBe(0); // Prevents double-counting when delta RPC runs on Postgres!
  });
});
