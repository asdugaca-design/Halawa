import { describe, expect, it } from 'vitest';
import {
  compareBranches,
  computeCashMovement,
  computeMoneyDecisions,
  computeMoneyPosition,
  computeProfitCashBridge,
  type MoneyDecision,
  type OwnerMoneyData,
} from '../services/ownerMoney';

const TODAY = '2026-12-24';
const at = (day: string) => `${day}T12:00:00`;

function order(over: Record<string, unknown> = {}) {
  const total = Number(over.total ?? 115);
  const method = (over.payment_method as string) ?? 'cash';
  return {
    id: `o${Math.random()}`, branch_id: 'b1', shift_id: null, invoice_number: 'INV', customer_id: null,
    customer_phone: '', items: [], subtotal: 100, discount_amount: 0, vat_amount: 15, total, total_cost: 40,
    payment_method: method, cash_paid: method === 'cash' ? total : 0, card_paid: method === 'card' ? total : 0,
    cashier_name: 'سالم', created_at: at('2026-12-10'), ...over,
  };
}

function data(over: Record<string, unknown> = {}): OwnerMoneyData {
  return {
    branches: [{ id: 'b1', name: 'الرئيسي', active: true }],
    orders: [], creditNotes: [], customers: [], customerPayments: [], suppliers: [], purchases: [],
    expenses: [], wasteLogs: [], shifts: [], rawMaterials: [], products: [], productRecipes: [],
    ...over,
  } as unknown as OwnerMoneyData;
}

const december = (d: string) => d.slice(0, 7) === '2026-12';
const decide = (d: OwnerMoneyData, bank: number | null = null) =>
  computeMoneyDecisions(d, {
    todayIso: TODAY,
    position: computeMoneyPosition(d, { todayIso: TODAY, bank, chargesVat: true }),
  });
const find = <K extends MoneyDecision['kind']>(list: MoneyDecision[], kind: K) =>
  list.find((d) => d.kind === kind) as Extract<MoneyDecision, { kind: K }> | undefined;

const mixed = () =>
  data({
    orders: [
      order({ id: 'cash' }),
      order({ id: 'card', payment_method: 'card', total: 230, vat_amount: 30, total_cost: 90 }),
      order({ id: 'credit', payment_method: 'credit', total: 575, vat_amount: 75, total_cost: 200, cash_paid: 100, credit_amount: 475 }),
      order({ id: 'old', created_at: at('2026-11-02') }),
    ],
    creditNotes: [
      { id: 'r1', branch_id: 'b1', original_order_id: 'credit', refund_method: 'cash', total: 57.5, vat_amount: 7.5, total_cost: 20, restock_bom: true, items: [], created_at: at('2026-12-12') },
      { id: 'r2', branch_id: 'b1', original_order_id: 'card', refund_method: 'card', total: 23, vat_amount: 3, total_cost: 9, restock_bom: true, items: [], created_at: at('2026-12-13') },
    ],
    customerPayments: [{ id: 'p', customer_id: 'c', customer_phone: '', amount: 150, method: 'transfer', payment_date: '2026-12-15', created_at: at('2026-12-15') }],
    purchases: [
      { id: 'pu', branch_id: 'b1', supplier_id: null, supplier_name: 'مورد', purchase_date: '2026-12-01', total: 1000, vat_amount: 130, paid_amount: 600, remaining_amount: 400, payments: [{ id: 'x', date: '2026-12-02', amount: 600, method: 'cash' }] },
    ],
    expenses: [{ id: 'e', branch_id: 'b1', expense_date: '2026-12-03', amount: 80 }],
    wasteLogs: [{ id: 'w', branch_id: 'b1', waste_date: '2026-12-04', total_cost: 25, item_name: 'كنافة' }],
  });

describe('cash movement', () => {
  it('counts credit sales only when collected and treats credit returns as debt relief', () => {
    const c = computeCashMovement(mixed(), december);
    expect(c.salesIn).toBe(445); // 115 cash + 230 card + 100 paid upfront
    expect(c.collectionsIn).toBe(150);
    expect(c.refundsOut).toBe(23); // the 57.50 return only lowers the customer's debt
    expect(c.net).toBe(445 + 150 - 600 - 80 - 23);
    expect(c.bankIn).toBe(230 + 150 - 23);
  });
});

describe('profit to cash bridge', () => {
  it('adds up exactly and each reason matches an independent calculation', () => {
    const b = computeProfitCashBridge(mixed(), december);
    const cogs = 40 + 90 + 200 - 20 - 9;
    expect(b.profit).toBe(800 - 70 - cogs - 80 - 25); // ex-VAT sales less ex-VAT returns, costs, expenses, waste
    const step = Object.fromEntries(b.steps.map((s) => [s.key, s.effect]));
    expect(step.newDebt).toBe(-(475 - 57.5));
    expect(step.collections).toBe(150);
    expect(step.vat).toBe(120 - 10.5);
    expect(step.stock).toBe(cogs + 25 - 600);
    const sum = b.steps.reduce((s, x) => s + x.effect, b.profit);
    expect(sum).toBeCloseTo(b.cash.net, 2);
  });
});

describe('money position', () => {
  it('uses the live drawer, else the last count', () => {
    const d = data({
      branches: [{ id: 'b1', name: 'أ', active: true }, { id: 'b2', name: 'ب', active: true }],
      shifts: [
        { id: 's1', branch_id: 'b1', status: 'open', opening_cash: 200, cash_movements: [{ type: 'out', amount: 50, reason: 'مالك', created_at: at(TODAY) }], opened_at: at(TODAY) },
        { id: 's2', branch_id: 'b2', status: 'closed', actual_cash: 310, expected_cash: 330, variance: -20, closed_at: at('2026-12-23'), closed_by_name: 'فهد', cash_movements: [] },
      ],
      orders: [order({ shift_id: 's1', created_at: at(TODAY) })],
      rawMaterials: [{ id: 'm', branch_id: 'b1', name: 'فستق', current_stock: 4, unit_cost: 90 }, { id: 'n', branch_id: 'b1', name: 'سكر', current_stock: -3, unit_cost: 5 }],
      purchases: [{ id: 'pu', branch_id: 'b1', supplier_id: null, supplier_name: 'بدون ملف', purchase_date: '2026-12-01', total: 100, vat_amount: 0, paid_amount: 0, remaining_amount: 100, payments: [] }],
    });
    const p = computeMoneyPosition(d, { todayIso: TODAY, bank: 1000, chargesVat: true });
    expect(p.drawers.map((x) => [x.amount, x.basis])).toEqual([[265, 'live'], [310, 'counted']]);
    expect(p.stock).toBe(360);
    expect(p.payables).toBe(100);
    expect(p.vatHeld).toBe(15);
    expect(p.net).toBe(575 + 1000 + 360 - 100 - 15);
  });
});

describe('decisions', () => {
  it('is empty for a shop with nothing recorded', () => {
    expect(decide(data())).toEqual([]);
  });

  it('flags overdue customers and suppliers due within a week', () => {
    const list = decide(
      data({
        customers: [{ id: 'c1', name: 'مقهى الركن', phone: '0500000001' }],
        orders: [order({ customer_id: 'c1', payment_method: 'credit', cash_paid: 0, credit_amount: 115, due_date: '2026-10-01', created_at: at('2026-09-20') })],
        purchases: [
          { id: 'a', supplier_name: 'مورد الدقيق', supplier_id: null, purchase_date: '2026-12-01', due_date: '2026-12-28', remaining_amount: 900, total: 900, payments: [] },
          { id: 'b', supplier_name: 'لاحقًا', supplier_id: null, purchase_date: '2026-12-01', due_date: '2027-02-01', remaining_amount: 5000, total: 5000, payments: [] },
        ],
      }),
      300
    );
    expect(find(list, 'collect')).toMatchObject({ amount: 115, oldest: '60+' });
    expect(find(list, 'paySuppliers')).toMatchObject({ amount: 900, overdue: 0, available: 300, bankKnown: true });
  });

  it('finds products sold below cost after discounts, and products with no cost', () => {
    const line = (id: string, unit_price: number, unit_cost: number) => ({ product_id: id, name_ar: id, qty: 2, unit_price, unit_cost });
    const list = decide(
      data({
        orders: [
          order({ items: [line('loss', 50, 30)], subtotal: 100, discount_amount: 50, vat_amount: 7.5, total: 57.5 }),
          order({ items: [line('fine', 50, 30)] }),
          order({ items: [line('nocost', 50, 0)] }),
        ],
      })
    );
    expect(list.filter((d) => d.kind === 'sellingAtLoss')).toHaveLength(1);
    expect(find(list, 'sellingAtLoss')).toMatchObject({ productId: 'loss', amount: 10, avgNet: 25, unitCost: 30 });
    expect(find(list, 'missingCost')).toMatchObject({ amount: 100, count: 1 });
  });

  it('values only the stock beyond two months of use, and stays quiet without history', () => {
    const base = {
      rawMaterials: [
        { id: 'm1', name: 'دقيق', current_stock: 100, unit_cost: 2 },
        { id: 'm2', name: 'زعفران', current_stock: 1, unit_cost: 500 },
        { id: 'm3', name: 'غير مربوط', current_stock: 50, unit_cost: 10 },
      ],
      products: [{ id: 'p', name_ar: 'p', price: 50, cost: 22 }, { id: 'q', name_ar: 'q', price: 50, cost: 22 }],
      productRecipes: [
        { product_id: 'p', material_id: 'm1', qty_per_unit: 1 },
        { product_id: 'q', material_id: 'm2', qty_per_unit: 0.01 },
      ],
    };
    const sale = (day: string, qty: number) =>
      order({ created_at: at(day), items: [{ product_id: 'p', name_ar: 'p', qty, unit_price: 50, unit_cost: 22 }] });
    const withHistory = decide(data({ ...base, orders: [sale('2026-10-01', 1), sale('2026-12-10', 30)] }));
    // 30 kg used in 30 days → 60 kg covers two months, so 40 kg × 2 is excess; saffron is unused
    expect(find(withHistory, 'frozenStock')).toMatchObject({
      amount: 580,
      items: [{ name: 'زعفران', value: 500, unused: true }, { name: 'دقيق', value: 80, unused: false }],
    });
    expect(find(decide(data({ ...base, orders: [sale('2026-12-20', 1)] })), 'frozenStock')).toBeUndefined();
  });

  it('compares discount rates with colleagues and needs enough invoices', () => {
    const many = (name: string, count: number, discount: number) =>
      Array.from({ length: count }, () => order({ cashier_name: name, discount_amount: discount }));
    expect(find(decide(data({ orders: [...many('أ', 25, 12), ...many('ب', 25, 2)] })), 'discounts')).toMatchObject({
      cashier: 'أ', rate: 12, othersRate: 2, amount: 300,
    });
    expect(find(decide(data({ orders: [...many('أ', 5, 12), ...many('ب', 25, 2)] })), 'discounts')).toBeUndefined();
  });
});

describe('branch comparison', () => {
  it('splits results by branch and ranks by profit', () => {
    const rows = compareBranches(
      data({
        branches: [{ id: 'b1', name: 'أ', active: true }, { id: 'b2', name: 'ب', active: true }],
        orders: [order(), order({ branch_id: 'b2' }), order({ branch_id: 'b2' })],
        expenses: [{ branch_id: 'b2', expense_date: '2026-12-02', amount: 100 }],
      }),
      december
    );
    expect(rows.map((x) => [x.id, x.netSales, x.profit])).toEqual([['b1', 100, 60], ['b2', 200, 20]]);
  });
});
