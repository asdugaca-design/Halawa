import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PLAN_MATRIX, ZATCA_GENESIS_PIH } from '../contracts/constants';
import {
  getDefaultMenuDesignConfig,
  getDefaultQRDesign,
  type Branch,
  type Product,
  type StaffMember,
  type Tenant,
} from '../contracts/types';
import { db } from '../db/dexie';
import {
  executeAiToolCall,
  executeConfirmedAiAction,
  getAvailableAiTools,
  matchProductByQuery,
  normalizeArabicSearch,
  type AiExecutionContext,
} from '../services/aiAssistantTools';
import { runAiAssistantTurn } from '../services/aiAssistantClient';
import { usePosStore } from '../stores/posStore';
import { useOpsStore } from '../stores/opsStore';
import { useFinanceStore } from '../stores/financeStore';
import { useCatalogStore } from '../stores/catalogStore';
import { onRequestGet, onRequestPost } from '../../functions/api/ai';

const TEST_TENANT: Tenant = {
  id: 'tenant_ai_1',
  slug: 'halawa-test',
  name_ar: 'حلويات حلاوة',
  name_en: 'Halawa Sweets',
  business_type: 'حلويات',
  currency_code: 'SAR',
  currency_symbol: 'ر.س',
  vat_mode: 'exclusive',
  vat_rate: 15,
  vat_number: '300000000000003',
  cr_number: '1010101010',
  address: 'الرياض',
  phone: '0550000000',
  logo_emoji: '🍰',
  logo_url: '',
  primary_color: '#1E4D3B',
  accent_color: '#D97706',
  footer_note: 'شكراً لزيارتكم',
  plan_id: 'enterprise',
  subscription_status: 'active',
  expires_at: '2030-12-31',
  table_count: 10,
  feature_overrides: null,
  menu_design: getDefaultMenuDesignConfig('#1E4D3B', '#D97706'),
  qr_design: getDefaultQRDesign(),
  zatca_config: {
    env: 'sandbox',
    icv: 0,
    last_pih: ZATCA_GENESIS_PIH,
    street: '',
    building: '',
    district: '',
    city: 'الرياض',
    postal_code: '',
    proxy_url: '',
  },
  active_branch_id: 'branch_ai_1',
  pos_lang_mode: 'both',
  sound_enabled: false,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
};

const TEST_BRANCH: Branch = {
  id: 'branch_ai_1',
  tenant_id: TEST_TENANT.id,
  name: 'الفرع الرئيسي',
  address: 'الرياض',
  phone: '0550000000',
  is_main: true,
  active: true,
  created_at: '2026-01-01T00:00:00.000Z',
};

const OWNER_STAFF: StaffMember = {
  id: 'staff_owner_1',
  tenant_id: TEST_TENANT.id,
  branch_id: TEST_BRANCH.id,
  auth_user_id: null,
  name: 'أبو أحمد',
  username: 'owner',
  role: 'owner',
  pin_hash: 'hash',
  active: true,
  permissions: {
    canSell: true,
    canViewKds: true,
    canDiscount: true,
    canManageShift: true,
    canViewReports: true,
    canRefund: true,
    canManageCatalog: true,
    canManagePurchases: true,
    canManageExpenses: true,
    canManageStaff: true,
  },
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
};

const LIMITED_CASHIER: StaffMember = {
  ...OWNER_STAFF,
  id: 'staff_cashier_1',
  name: 'كاشير فقط',
  username: 'cashier1',
  role: 'cashier',
  permissions: {
    canSell: true,
    canViewKds: false,
    canDiscount: false,
    canManageShift: false,
    canViewReports: false,
    canRefund: false,
    canManageCatalog: false,
    canManagePurchases: false,
    canManageExpenses: false,
    canManageStaff: false,
  },
};

const SAMPLE_PRODUCTS: Product[] = [
  {
    id: 'prod_kunafa',
    tenant_id: TEST_TENANT.id,
    category_id: 'cat_1',
    name_ar: 'كنافة بالقشطة',
    name_en: 'Kunafa Cream',
    description: '',
    barcode: '1001',
    emoji: '🍮',
    image_url: '',
    price: 20,
    cost: 8,
    calories: 350,
    tags: { spicy: false, isNew: false, veg: true },
    allergens: [],
    modifiers: [],
    removals: [],
    available: true,
    updated_at: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'prod_basbousa',
    tenant_id: TEST_TENANT.id,
    category_id: 'cat_1',
    name_ar: 'بسبوسة بالفستق',
    name_en: 'Pistachio Basbousa',
    description: '',
    barcode: '1002',
    emoji: '🍰',
    image_url: '',
    price: 15,
    cost: 5,
    calories: 280,
    tags: { spicy: false, isNew: true, veg: true },
    allergens: [],
    modifiers: [],
    removals: [],
    available: true,
    updated_at: '2026-01-01T00:00:00.000Z',
  },
];

function makeCtx(staff: StaffMember = OWNER_STAFF): AiExecutionContext {
  return {
    tenant: TEST_TENANT,
    branch: TEST_BRANCH,
    staff,
    isSuperAdmin: false,
    planMatrix: DEFAULT_PLAN_MATRIX,
    demoMode: true,
  };
}

describe('Cloudflare Workers AI Pages Function (/api/ai)', () => {
  it('GET /api/ai reports configured=false when AI binding is missing and true when bound', async () => {
    const resMissing = await onRequestGet({
      request: new Request('https://halawa-51w.pages.dev/api/ai'),
      env: {},
    });
    const bodyMissing = (await resMissing.json()) as { ok: boolean; configured: boolean };
    expect(bodyMissing.ok).toBe(true);
    expect(bodyMissing.configured).toBe(false);

    const resReady = await onRequestGet({
      request: new Request('https://halawa-51w.pages.dev/api/ai'),
      env: { AI: { run: vi.fn() } },
    });
    const bodyReady = (await resReady.json()) as { ok: boolean; configured: boolean; model: string };
    expect(bodyReady.ok).toBe(true);
    expect(bodyReady.configured).toBe(true);
    expect(bodyReady.model).toContain('llama-3.3');
  });

  it('POST /api/ai blocks cross-origin requests with 403 and reports 503 when AI binding is absent', async () => {
    const crossOrigin = await onRequestPost({
      request: new Request('https://halawa-51w.pages.dev/api/ai', {
        method: 'POST',
        headers: { Origin: 'https://evil.example' },
        body: JSON.stringify({ messages: [{ role: 'user', content: 'مرحبا' }] }),
      }),
      env: { AI: { run: vi.fn() } },
    });
    expect(crossOrigin.status).toBe(403);

    const noBinding = await onRequestPost({
      request: new Request('https://halawa-51w.pages.dev/api/ai', {
        method: 'POST',
        headers: { Origin: 'https://halawa-51w.pages.dev' },
        body: JSON.stringify({ messages: [{ role: 'user', content: 'مرحبا' }] }),
      }),
      env: {},
    });
    expect(noBinding.status).toBe(503);
    const noBindingJson = (await noBinding.json()) as { code: string };
    expect(noBindingJson.code).toBe('AI_BINDING_MISSING');
  });

  it('POST /api/ai normalizes native tool_calls, strips disallowed tools, and retries on fallback model', async () => {
    const aiRun = vi
      .fn()
      .mockRejectedValueOnce(new Error('Primary model overloaded'))
      .mockResolvedValueOnce({
        response: '',
        tool_calls: [
          { name: 'get_sales_summary', arguments: { period: 'today' } },
          { name: 'hack_system', arguments: {} },
        ],
      });

    const res = await onRequestPost({
      request: new Request('https://halawa-51w.pages.dev/api/ai', {
        method: 'POST',
        headers: {
          Origin: 'https://halawa-51w.pages.dev',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messages: [{ role: 'user', content: 'كم مبيعات اليوم؟' }],
          tools: [
            { name: 'get_sales_summary', description: 'sales', parameters: { type: 'object', properties: {} } },
            { name: 'hack_system', description: 'disallowed', parameters: { type: 'object', properties: {} } },
          ],
          appContext: { tenantName: 'حلويات', currencySymbol: 'ر.س' },
        }),
      }),
      env: { AI: { run: aiRun } },
    });

    expect(res.status).toBe(200);
    expect(aiRun).toHaveBeenCalledTimes(2);
    const data = (await res.json()) as {
      ok: boolean;
      tool_calls: Array<{ name: string; arguments: Record<string, unknown> }>;
    };
    expect(data.ok).toBe(true);
    expect(data.tool_calls).toHaveLength(1);
    expect(data.tool_calls[0].name).toBe('get_sales_summary');
    expect(data.tool_calls[0].arguments).toEqual({ period: 'today' });
  });

  it('POST /api/ai extracts inline JSON tool calls when model embeds tool JSON in response text', async () => {
    const aiRun = vi.fn().mockResolvedValueOnce({
      response: '<|python_tag|>{"name": "get_shift_status", "parameters": {}}',
    });
    const res = await onRequestPost({
      request: new Request('https://halawa-51w.pages.dev/api/ai', {
        method: 'POST',
        body: JSON.stringify({
          messages: [{ role: 'user', content: 'حالة الوردية' }],
          tools: [{ name: 'get_shift_status', description: 'shift', parameters: { type: 'object', properties: {} } }],
        }),
      }),
      env: { AI: { run: aiRun } },
    });
    const data = (await res.json()) as {
      ok: boolean;
      response: string;
      tool_calls: Array<{ name: string }>;
    };
    expect(data.ok).toBe(true);
    expect(data.response).toBe('');
    expect(data.tool_calls).toHaveLength(1);
    expect(data.tool_calls[0].name).toBe('get_shift_status');
  });
});

describe('Halawa POS AI Assistant Tools & Execution', () => {
  beforeEach(async () => {
    await db.delete();
    await db.open();
    await db.tenants.put(TEST_TENANT);
    await db.branches.put(TEST_BRANCH);
    await db.staff_members.bulkPut([OWNER_STAFF, LIMITED_CASHIER]);
    await db.products.bulkPut(SAMPLE_PRODUCTS);
    usePosStore.getState().resetSessionState();
    useOpsStore.getState().clearOps();
    useFinanceStore.getState().clearFinance();
    useCatalogStore.getState().clearCatalog();
  });

  it('matches Arabic product names accurately despite ة/ه and hamza spelling differences', () => {
    expect(normalizeArabicSearch('كُنافه بالقشطه')).toBe('كنافه بالقشطه');
    const match = matchProductByQuery(SAMPLE_PRODUCTS, '', 'كنافه بالقشطه');
    expect(match.product?.id).toBe('prod_kunafa');
  });

  it('enforces RBAC: hides restricted tools and blocks unauthorized financial statements & expenses', async () => {
    const cashierCtx = makeCtx(LIMITED_CASHIER);
    const cashierToolNames = getAvailableAiTools(cashierCtx).map((t) => t.name);
    expect(cashierToolNames).toContain('create_invoice');
    expect(cashierToolNames).not.toContain('record_expense');
    expect(cashierToolNames).not.toContain('open_shift');
    expect(cashierToolNames).not.toContain('toggle_product_availability');

    const finRes = await executeAiToolCall(
      { id: 'c1', name: 'generate_account_statement', arguments: { statement_type: 'financial' } },
      cashierCtx
    );
    expect(finRes.resultForModel.ok).toBe(false);

    const expRes = await executeAiToolCall(
      { id: 'c2', name: 'record_expense', arguments: { title: 'إيجار', amount: 500 } },
      cashierCtx
    );
    expect(expRes.resultForModel.ok).toBe(false);
  });

  it('creates an invoice confirmation action, executes completeSale on confirm without losing existing cart, and reports accurate sales + customer statement', async () => {
    const ownerCtx = makeCtx(OWNER_STAFF);

    // 1. Open shift via confirmed AI action
    const shiftCall = await executeAiToolCall(
      { id: 's1', name: 'open_shift', arguments: { opening_cash: 250, notes: 'وردية صباحية' } },
      ownerCtx
    );
    expect(shiftCall.pendingAction?.kind).toBe('open_shift');
    const shiftExec = await executeConfirmedAiAction(shiftCall.pendingAction!, ownerCtx);
    expect(shiftExec.ok).toBe(true);

    // Put an unrelated manual item in POS cart to verify AI invoice doesn't wipe it
    usePosStore.getState().addProductToCart(SAMPLE_PRODUCTS[1]);
    expect(usePosStore.getState().cart).toHaveLength(1);

    // 2. Prepare invoice via AI tool (2 Kunafa @ 20 = 40 + 15% VAT = 46 SAR)
    const invCall = await executeAiToolCall(
      {
        id: 'i1',
        name: 'create_invoice',
        arguments: {
          items: [{ product_name: 'كنافه', qty: 2 }],
          payment_method: 'cash',
          customer_name: 'أحمد العتيبي',
          customer_phone: '0551234567',
        },
      },
      ownerCtx
    );
    expect(invCall.pendingAction?.kind).toBe('create_invoice');
    if (invCall.pendingAction?.kind === 'create_invoice') {
      expect(invCall.pendingAction.payload.grandTotal).toBe(46);
      expect(invCall.pendingAction.payload.vatAmount).toBe(6);
      expect(invCall.pendingAction.payload.hasOpenShift).toBe(true);
    }

    const invExec = await executeConfirmedAiAction(invCall.pendingAction!, ownerCtx);
    expect(invExec.ok).toBe(true);
    expect(invExec.order?.total).toBe(46);
    expect(invExec.order?.invoice_number).toMatch(/^INV-/);
    // Existing manual POS cart must remain preserved
    expect(usePosStore.getState().cart).toHaveLength(1);
    expect(usePosStore.getState().cart[0].product_id).toBe('prod_basbousa');

    // 3. Query sales summary
    const salesRes = await executeAiToolCall(
      { id: 'q1', name: 'get_sales_summary', arguments: { period: 'today' } },
      ownerCtx
    );
    expect(salesRes.resultForModel.ok).toBe(true);
    expect(salesRes.resultForModel.orders_count).toBe(1);
    expect(salesRes.resultForModel.gross_collections_with_vat).toBe(46);

    // 4. Generate printable customer account statement
    const stmtRes = await executeAiToolCall(
      {
        id: 'st1',
        name: 'generate_account_statement',
        arguments: { statement_type: 'customer', query: 'أحمد' },
      },
      ownerCtx
    );
    expect(stmtRes.statement).toBeDefined();
    expect(stmtRes.statement?.kind).toBe('customer');
    expect(stmtRes.statement?.rows).toHaveLength(1);
    expect(stmtRes.resultForModel.net_spent).toBe(46);
  });

  it('runs a multi-round tool-calling loop via runAiAssistantTurn', async () => {
    const ownerCtx = makeCtx(OWNER_STAFF);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ok: true,
            model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
            response: '',
            tool_calls: [
              { id: 'tc1', name: 'get_sales_summary', arguments: { period: 'today' } },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ok: true,
            model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
            response: 'إجمالي مبيعات اليوم هو 0.00 ر.س عبر 0 فواتير.',
            tool_calls: [],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      );

    vi.stubGlobal('fetch', fetchMock);
    try {
      const { assistantMessage } = await runAiAssistantTurn({
        history: [],
        userText: 'كم مبيعات اليوم؟',
        ctx: ownerCtx,
        currentRoute: '/pos',
      });
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(assistantMessage.error).toBeFalsy();
      expect(assistantMessage.toolsUsed).toContain('get_sales_summary');
      expect(assistantMessage.content).toContain('0.00 ر.س');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('executes new sweets workshop accounting & operations AI tools end-to-end with confirmation cards and RBAC', async () => {
    const ownerCtx = makeCtx(OWNER_STAFF);
    const cashierCtx = makeCtx(LIMITED_CASHIER);

    // 1. Add wholesale customer via AI tool + confirmation
    const addCustCall = await executeAiToolCall(
      {
        id: 'tc_add_cust',
        name: 'add_customer_or_supplier',
        arguments: {
          party_kind: 'customer',
          name: 'حلويات قصر الشام',
          phone: '0507771122',
          customer_type: 'wholesale',
          credit_limit: 5000,
          payment_terms_days: 15,
          opening_balance: 600,
        },
      },
      ownerCtx
    );
    expect(addCustCall.pendingAction?.kind).toBe('add_customer_or_supplier');
    const addCustRes = await executeConfirmedAiAction(addCustCall.pendingAction!, ownerCtx);
    expect(addCustRes.ok).toBe(true);

    // 2. Add supplier via AI tool + confirmation
    const addSupCall = await executeAiToolCall(
      {
        id: 'tc_add_sup',
        name: 'add_customer_or_supplier',
        arguments: {
          party_kind: 'supplier',
          name: 'شركة المكسرات الذهبية',
          phone: '0558881122',
          payment_terms_days: 14,
          opening_balance: 250,
        },
      },
      ownerCtx
    );
    expect(addSupCall.pendingAction?.kind).toBe('add_customer_or_supplier');
    const addSupRes = await executeConfirmedAiAction(addSupCall.pendingAction!, ownerCtx);
    expect(addSupRes.ok).toBe(true);

    const sup = (await db.suppliers.where('tenant_id').equals(TEST_TENANT.id).toArray())[0];
    expect(sup).toBeDefined();

    // Seed an open purchase invoice for FIFO supplier payment test
    await db.purchases.put({
      id: 'ai_pur_1',
      client_event_id: 'ai_pur_evt_1',
      tenant_id: TEST_TENANT.id,
      branch_id: TEST_BRANCH.id,
      reference_number: 'PUR-9001',
      purchase_date: '2026-12-01',
      due_date: '2026-12-15',
      supplier_id: sup.id,
      supplier_name: sup.name,
      category: 'مواد خام ومكونات',
      vat_mode: 'exclusive',
      vat_rate: 15,
      items: [],
      subtotal: 400,
      vat_amount: 60,
      total: 460,
      paid_amount: 0,
      remaining_amount: 460,
      payment_status: 'unpaid',
      payments: [],
      notes: '',
      created_at: '2026-12-01T10:00:00.000Z',
    });

    // 3. Query Financial Position, Aging, Cashbook & VAT Summary
    const finPos = await executeAiToolCall(
      { id: 'tc_fin', name: 'get_financial_position_and_aging', arguments: { period: 'all_time' } },
      ownerCtx
    );
    expect(finPos.resultForModel.ok).toBe(true);
    expect((finPos.resultForModel.receivables_from_shops as { totalDue: number }).totalDue).toBe(600);
    expect((finPos.resultForModel.payables_to_suppliers as { totalDue: number }).totalDue).toBe(710);
    expect(finPos.resultForModel.net_credit_position).toBe(-110);

    // 4. Record Customer Payment (Receipt Voucher)
    const cPayCall = await executeAiToolCall(
      {
        id: 'tc_cpay',
        name: 'record_customer_payment',
        arguments: { customer_query: 'قصر الشام', amount: 250, method: 'transfer', reference_note: 'حوالة #12' },
      },
      ownerCtx
    );
    expect(cPayCall.pendingAction?.kind).toBe('record_customer_payment');
    const cPayRes = await executeConfirmedAiAction(cPayCall.pendingAction!, ownerCtx);
    expect(cPayRes.ok).toBe(true);

    // 5. Record Supplier FIFO Payment (Payment Voucher)
    const sPayCall = await executeAiToolCall(
      {
        id: 'tc_spay',
        name: 'record_supplier_payment',
        arguments: { supplier_query: 'المكسرات الذهبية', amount: 300, method: 'transfer' },
      },
      ownerCtx
    );
    expect(sPayCall.pendingAction?.kind).toBe('record_supplier_payment');
    const sPayRes = await executeConfirmedAiAction(sPayCall.pendingAction!, ownerCtx);
    expect(sPayRes.ok).toBe(true);
    const updatedPur = await db.purchases.get('ai_pur_1');
    expect(updatedPur?.paid_amount).toBe(300);
    expect(updatedPur?.remaining_amount).toBe(160);

    // 6. Query Pre-Orders, Production & Smart Forecast
    const prodInfo = await executeAiToolCall(
      { id: 'tc_prod', name: 'get_preorders_and_production', arguments: {} },
      ownerCtx
    );
    expect(prodInfo.resultForModel.ok).toBe(true);
    expect(prodInfo.resultForModel.pre_orders).toBeDefined();

    // 7. Record Waste Log via AI + confirmation
    const wasteCall = await executeAiToolCall(
      {
        id: 'tc_waste',
        name: 'record_waste',
        arguments: { kind: 'product', item_name: SAMPLE_PRODUCTS[0].name_ar, qty: 2, reason: 'damaged' },
      },
      ownerCtx
    );
    expect(wasteCall.pendingAction?.kind).toBe('record_waste');
    const wasteRes = await executeConfirmedAiAction(wasteCall.pendingAction!, ownerCtx);
    expect(wasteRes.ok).toBe(true);

    // 8. Verify RBAC blocks limited cashier from supplier payments
    const blocked = await executeAiToolCall(
      { id: 'tc_deny', name: 'record_supplier_payment', arguments: { supplier_query: 'المكسرات', amount: 50 } },
      cashierCtx
    );
    expect(blocked.resultForModel.ok).toBe(false);
  });
});
