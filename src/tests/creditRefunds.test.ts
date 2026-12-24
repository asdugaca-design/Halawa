import { describe, expect, it } from 'vitest';
import type { CreditNote, Order, Shift } from '../contracts/types';
import { computeShiftMetrics } from '../services/mathEngine';
import { buildUnifiedCashbook } from '../services/workshopAccounting';

const day = new Date().toISOString();
const shift = { id: 's2', status: 'open', opening_cash: 100, cash_movements: [], z_snapshot: null } as unknown as Shift;
const orders = [
  { id: 'debt', shift_id: 's1', payment_method: 'credit', total: 100, cash_paid: 30, card_paid: 0, credit_amount: 70, created_at: day },
  { id: 'cash', shift_id: 's2', payment_method: 'cash', total: 50, cash_paid: 50, card_paid: 0, credit_amount: 0, created_at: day },
] as unknown as Order[];
const note = (id: string, original_order_id: string, total: number, refund_method: string) =>
  ({ id, original_order_id, total, refund_method, shift_id: 's2', vat_amount: 0, created_at: `${day}${id}` });
const notes = [note('a', 'debt', 80, 'cash'), note('b', 'cash', 50, 'card')] as unknown as CreditNote[];

describe('refunds of credit invoices', () => {
  it('cancel debt first and only take the remainder out of the drawer', () => {
    const m = computeShiftMetrics(shift, orders, notes);
    expect(m.credit_refunds).toBe(70);
    expect(m.cash_refunds).toBe(10);
    expect(m.card_refunds).toBe(50);
    expect(m.expected_cash).toBe(140); // 100 + 50 - 10
    expect(m.net_sales_with_vat).toBe(-80); // every return still lowers sales
  });

  it('reach the cashbook with the real amount and method', () => {
    const report = buildUnifiedCashbook({
      orders, creditNotes: notes, customerPayments: [], purchases: [], expenses: [], suppliers: [],
    } as unknown as Parameters<typeof buildUnifiedCashbook>[0]);
    const refunds = report.entries.filter((e) => e.kind === 'refund').map((e) => [e.method, e.amount]);
    expect(refunds).toEqual(expect.arrayContaining([['cash', 10], ['card', 50]]));
    expect(refunds).toHaveLength(2);
  });
});
