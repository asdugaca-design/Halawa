import { describe, expect, it } from 'vitest';
import type { CustomerPayment, Expense, Order, Tenant } from '../contracts/types';
import {
  findManualBankFees,
  getCardFeeConfig,
  isComputedCardFee,
  rateFromContract,
  rateFromStatement,
  withCardFees,
} from '../services/cardFees';
import {
  computeMoneyDecisions,
  computeMoneyPosition,
  computeProfitCashBridge,
  type OwnerMoneyData,
} from '../services/ownerMoney';
import { buildUnifiedCashbook } from '../services/workshopAccounting';

const tenant = (rate?: number) =>
  ({ id: 't', zatca_config: rate === undefined ? {} : { card_fees: { rate, source: 'statement', updated_at: '' } } }) as Tenant;

const sale = (method: string, total: number, card: number, branch = 'b1', day = '2026-12-10') =>
  ({
    id: `${method}${total}${branch}`, branch_id: branch, payment_method: method, total, card_paid: card,
    cash_paid: method === 'cash' ? total : method === 'split' ? total - card : 0, vat_amount: 0, subtotal: total,
    total_cost: 0, items: [], customer_phone: '', created_at: `${day}T12:00:00`,
  }) as unknown as Order;
const paid = (method: string, amount: number, branch = 'b1') =>
  ({ id: method, branch_id: branch, method, amount, payment_date: '2026-12-10', created_at: '2026-12-10T10:00:00' }) as unknown as CustomerPayment;

const orders = [sale('cash', 500, 0), sale('card', 1000, 1000), sale('split', 300, 200)];
const rent = { id: 'r', branch_id: 'b1', title: 'إيجار', category: 'إيجار', amount: 100, expense_date: '2026-12-01', created_at: '' } as Expense;

describe('card fee rate', () => {
  it('derives the real rate from a bank statement and rejects impossible figures', () => {
    expect(rateFromStatement(10000, 9908)).toBe(0.92);
    expect(rateFromStatement(1000, 1200)).toBeNull();
    expect(rateFromStatement(0, 0)).toBeNull();
    expect(rateFromStatement(1000, 500)).toBeNull();
  });
  it('blends mada and credit card rates and adds VAT on the fee', () => {
    expect(rateFromContract({ mada: 0.8, credit: 0, creditShare: 0, addVat: true })).toBe(0.92);
    expect(rateFromContract({ mada: 0.8, credit: 2.2, creditShare: 25, addVat: false })).toBe(1.15);
  });
  it('reads only valid saved settings', () => {
    expect(getCardFeeConfig(tenant())).toBeNull();
    expect(getCardFeeConfig(tenant(50))).toBeNull();
    expect(getCardFeeConfig(tenant(0))?.rate).toBe(0);
  });
});

describe('computed card fees', () => {
  it('charges the card part only: not cash and not transfers', () => {
    const out = withCardFees([rent], {
      tenant: tenant(1), orders, customerPayments: [paid('card', 400), paid('transfer', 900), paid('cash', 50)],
    });
    const fees = out.filter(isComputedCardFee);
    expect(fees).toHaveLength(1);
    expect(fees[0]).toMatchObject({ amount: 16, branch_id: 'b1', expense_date: '2026-12-10', cost_type: 'variable' });
  });
  it('changes nothing when no rate is set, and splits by branch', () => {
    expect(withCardFees([rent], { tenant: tenant(), orders, customerPayments: [] })).toEqual([rent]);
    const two = [sale('card', 1000, 1000), sale('card', 500, 500, 'b2')];
    const all = withCardFees([], { tenant: tenant(1), orders: two, customerPayments: [paid('card', 100, 'b2')] });
    expect(all.map((e) => [e.branch_id, e.amount])).toEqual([['b1', 10], ['b2', 6]]);
    const one = withCardFees([], { tenant: tenant(1), orders: [two[0]], customerPayments: [paid('card', 100, 'b2')], branchId: 'b1' });
    expect(one.map((e) => e.amount)).toEqual([10]);
  });
  it('spots bank fees already typed as expenses', () => {
    const typed = { ...rent, title: 'رسوم مدى شهر 12', category: 'أخرى' };
    const computed = withCardFees([], { tenant: tenant(1), orders, customerPayments: [] });
    expect(findManualBankFees([rent, typed, ...computed])).toEqual([typed]);
  });
});

describe('effect on the owner figures', () => {
  const data = (rate?: number): OwnerMoneyData =>
    ({
      branches: [{ id: 'b1', name: 'أ', active: true }], orders, creditNotes: [], customers: [], customerPayments: [],
      suppliers: [], purchases: [], wasteLogs: [], shifts: [], rawMaterials: [], products: [], productRecipes: [],
      expenses: withCardFees([rent], { tenant: tenant(rate), orders, customerPayments: [] }),
    }) as unknown as OwnerMoneyData;
  const inMonth = (d: string) => d.startsWith('2026-12');

  it('lowers profit, cash, and the bank amount by the same fee, and the bridge still adds up', () => {
    const before = computeProfitCashBridge(data(), inMonth);
    const after = computeProfitCashBridge(data(1), inMonth);
    expect(after.cash.cardGross).toBe(1200);
    expect(after.cash.cardFees).toBe(12);
    expect(before.profit - after.profit).toBe(12);
    expect(before.cash.net - after.cash.net).toBe(12);
    expect(after.cash.bankIn).toBe(1188);
    expect(after.steps.reduce((s, x) => s + x.effect, after.profit)).toBeCloseTo(after.cash.net, 2);
  });
  it('takes the fee out of card money in the cashbook, not the drawer', () => {
    const d = data(1);
    const book = buildUnifiedCashbook({ ...d });
    expect(book.byMethod.cardOut).toBe(12);
    expect(book.byMethod.cashOut).toBe(100);
  });
  it('asks for the rate only when it is missing', () => {
    const d = data();
    const position = computeMoneyPosition(d, { todayIso: '2026-12-24', bank: null, chargesVat: false });
    const kinds = (cardFeesSet: boolean) =>
      computeMoneyDecisions(d, { todayIso: '2026-12-24', position, cardFeesSet }).map((x) => x.kind);
    expect(kinds(false)).toContain('cardFeesUnset');
    expect(kinds(true)).not.toContain('cardFeesUnset');
  });
});
