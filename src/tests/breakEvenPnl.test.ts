import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_PLAN_MATRIX } from '../contracts/constants';
import type { CreditNote, Expense, Order, Product, Purchase } from '../contracts/types';
import { db, DEMO_IDS, seedInitialDemoDataIfEmpty } from '../db/dexie';
import { executeAiToolCall } from '../services/aiAssistantTools';
import {
  buildMonthlyPnlCsvRows,
  computeMonthlyPnlAndBreakEven,
  getExpenseCostType,
  inferExpenseCostType,
} from '../services/financialAnalysis';
import { useFinanceStore } from '../stores/financeStore';

function makeOrder(overrides: Partial<Order>): Order {
  return {
    id: 'ord_1',
    client_event_id: 'ce_1',
    tenant_id: 't1',
    branch_id: 'b1',
    shift_id: null,
    invoice_number: 'INV-1',
    pager_number: '',
    source: 'POS',
    order_type: 'takeaway',
    table_number: '',
    customer_name: '',
    customer_phone: '',
    notes: '',
    items: [
      {
        cart_key: 'p1',
        product_id: 'p1',
        name_ar: 'صينية كنافة',
        name_en: 'Kunafa Tray',
        emoji: '🥧',
        qty: 1,
        unit_price: 100,
        unit_cost: 30,
        modifiers: [],
        removals: [],
        item_note: '',
      },
    ],
    subtotal: 100,
    discount_amount: 0,
    coupon_code: null,
    vat_amount: 15,
    total: 115,
    total_cost: 30,
    payment_method: 'cash',
    cash_paid: 115,
    card_paid: 0,
    cash_received: 115,
    cash_change: 0,
    cashier_staff_id: 'stf_1',
    cashier_name: 'Owner',
    zatca_icv: null,
    zatca_uuid: null,
    zatca_hash: null,
    zatca_pih: null,
    zatca_status: 'pending_report',
    zatca_xml: null,
    created_at: '2026-12-10T10:00:00',
    ...overrides,
  };
}

function makeExpense(overrides: Partial<Expense>): Expense {
  return {
    id: 'exp_1',
    client_event_id: 'ce_e1',
    tenant_id: 't1',
    branch_id: 'b1',
    title: 'إيجار المحل',
    category: 'إيجار',
    amount: 4000,
    expense_date: '2026-12-01',
    notes: '',
    created_at: '2026-12-01T08:00:00',
    ...overrides,
  };
}

describe('Batch 3: Fixed vs Variable Expenses, Contribution Margin Break-Even & Monthly P&L', () => {
  beforeEach(async () => {
    await db.delete();
    await db.open();
    await seedInitialDemoDataIfEmpty();
    await useFinanceStore.getState().loadFinance(DEMO_IDS.TENANT_ALASALAH, DEMO_IDS.BRANCH_MAIN_1);
  });

  it('infers fixed vs variable expense cost_type accurately and respects explicit overrides', () => {
    expect(inferExpenseCostType('إيجار')).toBe('fixed');
    expect(inferExpenseCostType('رواتب')).toBe('fixed');
    expect(inferExpenseCostType('اشتراكات وإنترنت')).toBe('fixed');
    expect(inferExpenseCostType('تغليف وعبوات')).toBe('variable');
    expect(inferExpenseCostType('كهرباء ومياه')).toBe('variable');
    expect(inferExpenseCostType('توصيل وشحن')).toBe('variable');

    // Explicit override always wins
    expect(getExpenseCostType({ category: 'كهرباء ومياه', cost_type: 'fixed' })).toBe('fixed');
    expect(getExpenseCostType({ category: 'إيجار', cost_type: 'variable' })).toBe('variable');
  });

  it('computes exact Contribution Margin Ratio Break-Even (Monthly & Daily) and Monthly P&L', () => {
    // Net Revenue (ex-VAT) = 11,000 gross - 1,000 return = 10,000
    // Net COGS = 3,300 - 300 = 3,000
    // Variable Expenses = 1,000 (Packaging 600 + Electricity 400)
    // Total Variable Costs = 4,000 => Variable Cost Ratio = 40%, Contribution Margin Ratio = 60% (0.6)
    // Monthly Fixed Costs = 6,000 (Rent 4,000 + Salaries 2,000)
    // => Monthly Break-Even = 6,000 / 0.6 = 10,000
    // => Daily Break-Even (30 days) = 10,000 / 30 = 333.33
    // => Operating Net Profit = 10,000 - 3,000 - 6,000 - 1,000 = 0
    const orders: Order[] = [
      makeOrder({
        id: 'o1',
        total: 10350, // 9,000 ex-VAT + 1,350 VAT
        vat_amount: 1350,
        total_cost: 2700,
        payment_method: 'cash',
        cash_paid: 10350,
        created_at: '2026-12-05T12:00:00',
      }),
      makeOrder({
        id: 'o2',
        total: 2300, // 2,000 ex-VAT + 300 VAT (on todayIso 2026-12-23, wholesale credit)
        vat_amount: 300,
        total_cost: 600,
        payment_method: 'credit',
        cash_paid: 500,
        card_paid: 0,
        credit_amount: 1800,
        pricing_tier: 'wholesale',
        created_at: '2026-12-23T11:00:00',
      }),
    ];

    const creditNotes: CreditNote[] = [
      {
        id: 'cn1',
        client_event_id: 'ce_cn1',
        tenant_id: 't1',
        branch_id: 'b1',
        shift_id: null,
        original_order_id: 'o1',
        original_invoice_number: 'INV-1',
        credit_note_number: 'CN-1',
        reason: 'مرتجع',
        refund_method: 'cash',
        restock_bom: false,
        items: [],
        subtotal: 1000,
        discount_share: 0,
        vat_amount: 150,
        total: 1150, // 1,000 ex-VAT + 150 VAT
        total_cost: 300,
        actor_staff_id: 'stf_1',
        actor_name: 'Owner',
        zatca_icv: null,
        zatca_uuid: null,
        zatca_hash: null,
        zatca_pih: null,
        zatca_status: 'pending_report',
        created_at: '2026-12-06T12:00:00',
      },
    ];

    const expenses: Expense[] = [
      makeExpense({ id: 'e1', title: 'إيجار ديسمبر', category: 'إيجار', cost_type: 'fixed', amount: 4000, expense_date: '2026-12-01' }),
      makeExpense({ id: 'e2', title: 'رواتب ديسمبر', category: 'رواتب', cost_type: 'fixed', amount: 2000, expense_date: '2026-12-02' }),
      makeExpense({ id: 'e3', title: 'علب حلويات', category: 'تغليف وعبوات', cost_type: 'variable', amount: 600, expense_date: '2026-12-10' }),
      makeExpense({ id: 'e4', title: 'توصيل اليوم', category: 'توصيل وشحن', cost_type: 'variable', amount: 400, expense_date: '2026-12-23' }),
    ];

    const purchases: Purchase[] = [
      {
        id: 'pur_1',
        client_event_id: 'ce_p1',
        tenant_id: 't1',
        branch_id: 'b1',
        reference_number: 'PUR-1',
        purchase_date: '2026-12-03',
        supplier_id: null,
        supplier_name: 'مورد سمن وفستق',
        category: 'مواد خام',
        vat_mode: 'exclusive',
        vat_rate: 15,
        items: [],
        subtotal: 2000,
        vat_amount: 300,
        total: 2300,
        paid_amount: 1500,
        remaining_amount: 800,
        payment_status: 'partial',
        payments: [],
        notes: '',
        created_at: '2026-12-03T09:00:00',
      },
    ];

    const pnl = computeMonthlyPnlAndBreakEven({
      monthKey: '2026-12',
      todayIso: '2026-12-23',
      orders,
      creditNotes,
      expenses,
      purchases,
      workingDays: 30,
      decimals: 2,
    });

    expect(pnl.grossSalesExVat).toBe(11000);
    expect(pnl.returnsExVat).toBe(1000);
    expect(pnl.netRevenueExVat).toBe(10000);
    expect(pnl.wholesaleSalesExVat).toBe(2000);
    expect(pnl.creditSalesWithVat).toBe(1800);
    expect(pnl.totalCogs).toBe(3000);
    expect(pnl.grossProfit).toBe(7000);
    expect(pnl.grossMarginPct).toBe(70);
    expect(pnl.fixedExpenses).toBe(6000);
    expect(pnl.variableExpenses).toBe(1000);
    expect(pnl.totalExpenses).toBe(7000);
    expect(pnl.operatingNetProfit).toBe(0);

    // Break-Even verification
    expect(pnl.breakEven.contributionMarginPct).toBe(60);
    expect(pnl.breakEven.variableCostPct).toBe(40);
    expect(pnl.breakEven.monthlyBreakEvenSales).toBe(10000);
    expect(pnl.breakEven.dailyBreakEvenSales).toBe(333.33);
    expect(pnl.breakEven.dailyFixedShare).toBe(200);
    expect(pnl.breakEven.monthlyStatus).toBe('above');
    expect(pnl.breakEven.monthlyAchievedPct).toBe(100);

    // Today's actual Net Profit = Today Sales (2000) - Today COGS (600) - Today Var Exp (400) - Daily Fixed Share (200) = 800
    expect(pnl.breakEven.todayNetSalesExVat).toBe(2000);
    expect(pnl.breakEven.todayNetProfit).toBe(800);
    expect(pnl.breakEven.todayStatus).toBe('above');

    // VAT Memo: Output (1650 - 150 = 1500) - Input (300) = 1200
    expect(pnl.outputVat).toBe(1500);
    expect(pnl.inputVat).toBe(300);
    expect(pnl.netVatDue).toBe(1200);

    // CSV export rows integrity
    const csv = buildMonthlyPnlCsvRows(pnl, 'SAR');
    expect(csv.headers).toHaveLength(4);
    expect(csv.rows.some((r) => String(r[1]).includes('صافي الربح'))).toBe(true);
    expect(csv.rows.some((r) => String(r[1]).includes('نقطة التعادل اليومية'))).toBe(true);
  });

  it('falls back to catalog margin estimate when a month has zero sales and flags unreachable break-even when variable costs exceed sales', () => {
    const sampleProducts: Product[] = [
      {
        id: 'p1',
        tenant_id: 't1',
        category_id: 'c1',
        name_ar: 'بقلاوة فستق',
        name_en: 'Pistachio Baklava',
        description: '',
        barcode: '',
        emoji: '🍯',
        image_url: '',
        price: 100,
        cost: 40, // 60% margin
        calories: null,
        tags: { spicy: false, isNew: false, veg: true },
        allergens: [],
        modifiers: [],
        removals: [],
        available: true,
        updated_at: '2026-12-01T00:00:00Z',
      },
    ];

    // Zero sales month with planned fixed overhead = 9,000, workingDays = 25
    // Catalog CM = 60% => Monthly Break-Even = 9,000 / 0.6 = 15,000; Daily = 600
    const zeroMonth = computeMonthlyPnlAndBreakEven({
      monthKey: '2026-12',
      todayIso: '2026-12-01',
      orders: [],
      creditNotes: [],
      expenses: [],
      purchases: [],
      products: sampleProducts,
      vatMode: 'exclusive',
      vatRate: 15,
      workingDays: 25,
      fixedOverheadOverride: 9000,
      decimals: 2,
    });
    expect(zeroMonth.breakEven.cmSource).toBe('catalog_estimate');
    expect(zeroMonth.breakEven.usedFixedOverride).toBe(true);
    expect(zeroMonth.breakEven.monthlyBreakEvenSales).toBe(15000);
    expect(zeroMonth.breakEven.dailyBreakEvenSales).toBe(600);
    expect(zeroMonth.breakEven.monthlyStatus).toBe('below');

    // Unreachable break-even when COGS + variable expenses > sales
    const underwater = computeMonthlyPnlAndBreakEven({
      monthKey: '2026-12',
      todayIso: '2026-12-10',
      orders: [makeOrder({ total: 100, vat_amount: 0, total_cost: 80 })],
      creditNotes: [],
      expenses: [
        makeExpense({ id: 'ef', category: 'إيجار', cost_type: 'fixed', amount: 3000 }),
        makeExpense({ id: 'ev', category: 'تغليف', cost_type: 'variable', amount: 50 }),
      ],
      purchases: [],
      workingDays: 30,
      decimals: 2,
    });
    expect(underwater.breakEven.isReachable).toBe(false);
    expect(underwater.breakEven.monthlyBreakEvenSales).toBeNull();
    expect(underwater.breakEven.monthlyStatus).toBe('unreachable');
  });

  it('persists expense cost_type via financeStore and enforces RBAC on AI get_break_even_report tool', async () => {
    const tenant = (await db.tenants.get(DEMO_IDS.TENANT_ALASALAH))!;
    const branch = (await db.branches.get(DEMO_IDS.BRANCH_MAIN_1))!;
    const owner = (await db.staff_members.get(DEMO_IDS.STAFF_OWNER_1))!;
    const cashier = (await db.staff_members.get(DEMO_IDS.STAFF_CASHIER_1))!;

    const savedRent = await useFinanceStore.getState().saveExpense({
      tenantId: tenant.id,
      branchId: branch.id,
      title: 'إيجار المعرض الشهري',
      category: 'إيجار',
      amount: 6000,
      expense_date: '2026-12-01',
      notes: '',
      decimals: 2,
    });
    expect(savedRent.cost_type).toBe('fixed');

    const savedBoxes = await useFinanceStore.getState().saveExpense({
      tenantId: tenant.id,
      branchId: branch.id,
      title: 'علب حلويات فاخرة',
      category: 'تغليف وعبوات',
      cost_type: 'variable',
      amount: 450,
      expense_date: '2026-12-05',
      notes: '',
      decimals: 2,
    });
    expect(savedBoxes.cost_type).toBe('variable');

    // Cashier without canViewReports is denied break-even report
    const denied = await executeAiToolCall(
      { id: 'c1', name: 'get_break_even_report', arguments: { month: '2026-12' } },
      { tenant, branch, staff: cashier, isSuperAdmin: false, planMatrix: DEFAULT_PLAN_MATRIX }
    );
    expect(denied.resultForModel.ok).toBe(false);

    // Owner gets live break-even + P&L payload
    const allowed = await executeAiToolCall(
      { id: 'c2', name: 'get_break_even_report', arguments: { month: '2026-12' } },
      { tenant, branch, staff: owner, isSuperAdmin: false, planMatrix: DEFAULT_PLAN_MATRIX }
    );
    expect(allowed.resultForModel.ok).toBe(true);
    expect(allowed.resultForModel.fixed_expenses).toBeGreaterThanOrEqual(6000);
    expect(allowed.resultForModel.variable_expenses).toBeGreaterThanOrEqual(450);
  });
});
