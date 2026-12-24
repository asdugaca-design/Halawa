import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import type { DailyClosing } from '../contracts/types';
import { db } from '../db/dexie';
import {
  changedSinceClosing,
  computeDailyClose,
  dailyClosingId,
  explainDifferences,
  findDaysNeedingAttention,
  listDayStatuses,
  type DailyCloseData,
} from '../services/dailyClose';
import { closeDay, reopenDay } from '../services/dailyClosingsRepo';
import { useFinanceStore } from '../stores/financeStore';

const DAY = '2026-12-20';
const T = 'aaaaaaaa-0000-4000-8000-000000000001';
const B = 'bbbbbbbb-0000-4000-8000-000000000001';

let n = 1000;
function order(over: Record<string, unknown> = {}) {
  n += 1;
  const total = Number(over.total ?? 115);
  const method = String(over.payment_method ?? 'cash');
  return {
    id: `o${n}`, client_event_id: `e${n}`, tenant_id: T, branch_id: B, shift_id: 's1', invoice_number: `INV-${n}`,
    subtotal: 100, discount_amount: 0, vat_amount: 15, vat_mode: 'exclusive', total, payment_method: method,
    cash_paid: method === 'cash' ? total : 0, card_paid: method === 'card' ? total : 0, customer_phone: '',
    items: [{ name_ar: 'كنافة', qty: 1, unit_price: 100, unit_cost: 40 }], created_at: `${DAY}T18:00:00`, ...over,
  };
}
function shift(over: Record<string, unknown> = {}) {
  return {
    id: 's1', tenant_id: T, branch_id: B, shift_number: 'SHF-1', status: 'closed', opened_by_name: 'سالم',
    closed_by_name: 'سالم', opening_cash: 200, expected_cash: 315, actual_cash: 315, cash_movements: [],
    opened_at: `${DAY}T10:00:00`, closed_at: `${DAY}T23:00:00`, ...over,
  };
}
function data(over: Record<string, unknown> = {}): DailyCloseData {
  return {
    orders: [], creditNotes: [], customerPayments: [], shifts: [], expenses: [], purchases: [], tableTabs: [],
    closings: [], unsyncedCount: 0, ...over,
  } as unknown as DailyCloseData;
}
const run = (d: DailyCloseData, date = DAY) => computeDailyClose(d, B, date);
const level = (c: ReturnType<typeof run>, key: string) => c.checks.find((x) => x.key === key)?.level;

describe('daily reconciliation', () => {
  it('matches a clean day and separates cash from card', () => {
    const c = run(data({ shifts: [shift()], orders: [order(), order({ payment_method: 'card' })] }));
    expect(c.cash).toMatchObject({ opening: 200, sales: 115, expected: 315, counted: 315, difference: 0 });
    expect(c.card.expected).toBe(115);
    expect(c.recordsClean).toBe(true);
    expect(c.blocked).toBe(false);
  });

  it('keeps sales after midnight on the day the shift was opened', () => {
    const d = data({ shifts: [shift()], orders: [order({ created_at: '2026-12-21T01:30:00' })] });
    expect(run(d).sales.count).toBe(1);
    expect(run(d, '2026-12-21').sales.count).toBe(0);
  });

  it('blocks closing while a shift is open', () => {
    const c = run(data({ shifts: [shift({ status: 'open', actual_cash: null })], orders: [order()] }));
    expect(c.blocked).toBe(true);
    expect(level(c, 'open-shift')).toBe('stop');
  });

  it('counts every drawer movement, and credit returns do not take cash out', () => {
    const c = run(
      data({
        shifts: [shift({ actual_cash: 400, cash_movements: [{ type: 'in', amount: 50, reason: 'فكة' }, { type: 'out', amount: 30, reason: 'بنزين' }] })],
        orders: [order(), order({ id: 'cr', payment_method: 'credit', credit_amount: 115, customer_id: 'c1' })],
        customerPayments: [{ id: 'p', branch_id: B, shift_id: 's1', method: 'cash', amount: 60, customer_phone: '', payment_date: DAY }],
        creditNotes: [{ id: 'r', branch_id: B, shift_id: 's1', original_order_id: 'cr', refund_method: 'cash', total: 20, vat_amount: 0, created_at: `${DAY}T20:00:00` }],
        expenses: [{ id: 'e', branch_id: B, expense_date: DAY, amount: 30, title: 'بنزين' }],
      })
    );
    expect(c.cash.refunds).toBe(0);
    expect(c.cash.expected).toBe(200 + 115 + 60 + 50 - 30);
    expect(c.cash.difference).toBe(5);
    expect(level(c, 'withdrawals')).toBe('ok');
  });

  it('adds up two shifts and reports cash that left between them', () => {
    const c = run(
      data({
        shifts: [
          shift(),
          shift({ id: 's2', shift_number: 'SHF-2', opening_cash: 100, expected_cash: 215, actual_cash: 210, opened_at: `${DAY}T23:10:00` }),
        ],
        orders: [order(), order({ shift_id: 's2' })],
      })
    );
    expect(c.cash).toMatchObject({ betweenShifts: 215, expected: 215, counted: 210, difference: -5 });
    expect(c.checks.find((x) => x.key === 'gap-1')).toMatchObject({ level: 'review', amount: 215 });
  });

  it('finds broken invoices, duplicates, gaps, and records outside a shift', () => {
    const c = run(
      data({
        shifts: [shift()],
        orders: [
          order({ invoice_number: 'INV-1' }),
          order({ invoice_number: 'INV-1' }),
          order({ invoice_number: 'INV-4', total: 100 }),
          order({ invoice_number: 'INV-5', payment_method: 'split', cash_paid: 50, card_paid: 50 }),
          order({ invoice_number: 'INV-6', shift_id: null }),
          order({ invoice_number: 'INV-7', payment_method: 'credit', credit_amount: 115 }),
        ],
      })
    );
    const refs = (k: string) => c.checks.find((x) => x.key === k)?.refs;
    expect(refs('duplicate')).toEqual(['INV-1']);
    expect(refs('missing')).toEqual(['INV-2', 'INV-3']);
    expect(refs('math')).toEqual(['INV-4']);
    expect(refs('paid')).toEqual(['INV-5']);
    expect(refs('no-shift')).toEqual(['INV-6']);
    expect(refs('credit')).toEqual(['INV-7']);
    expect(c.recordsClean).toBe(false);
  });

  it('compares the morning float with what the last closing left', () => {
    const closings = [{ branch_id: B, status: 'closed', business_date: '2026-12-19', left_in_drawer: 300 }];
    const c = run(data({ shifts: [shift()], orders: [order()], closings }));
    expect(c.checks.find((x) => x.key === 'opening')).toMatchObject({ level: 'fix', amount: 100 });
  });
});

describe('explanations', () => {
  it('recognises a card sale recorded as cash', () => {
    const d = data({ shifts: [shift({ actual_cash: 200 })], orders: [order({ invoice_number: 'INV-77' })] });
    expect(explainDifferences(d, run(d), 115)[0]).toContain('INV-77');
  });
  it('recognises an expense paid from the drawer without a withdrawal', () => {
    const d = data({
      shifts: [shift({ actual_cash: 275 })], orders: [order()],
      expenses: [{ id: 'e', branch_id: B, expense_date: DAY, amount: 40, title: 'غاز' }],
    });
    expect(explainDifferences(d, run(d), 0)[0]).toContain('غاز');
  });
});

describe('closing, locking and follow-up', () => {
  afterEach(async () => {
    await Promise.all(db.tables.map((t) => t.clear()));
  });
  const seed = async () => {
    await db.shifts.put(shift() as never);
    await db.orders.bulkPut([order(), order({ payment_method: 'card' })] as never[]);
  };
  const live = async () => (await import('../services/dailyClosingsRepo')).loadDailyCloseData(T);
  const close = async (terminal: number, over: Record<string, unknown> = {}) =>
    closeDay({
      tenantId: T, branchId: B, date: DAY, terminalCardTotal: terminal, handedOver: 115, note: 'ملاحظة',
      actorName: 'المالك', reviewed: run(await live()), ...over,
    });
  const expense = (date: string) =>
    useFinanceStore.getState().saveExpense({
      tenantId: T, branchId: B, title: 'كهرباء', category: 'أخرى', amount: 10, expense_date: date, notes: '',
    });

  it('stores a matched day, locks its date, and frees it when reopened', async () => {
    await seed();
    const saved = await close(115);
    expect(saved).toMatchObject({ id: dailyClosingId(B, DAY), matched: true, left_in_drawer: 200, status: 'closed' });
    await expect(expense(DAY)).rejects.toThrow('مقفلة');
    await expect(expense('2026-12-21')).resolves.toBeTruthy();
    await expect(close(115)).rejects.toThrow('مقفل بالفعل');
    await expect(reopenDay(saved, 'المالك', ' ')).rejects.toThrow();
    await reopenDay(saved, 'المالك', 'نسيت مصروف');
    await expect(expense(DAY)).resolves.toBeTruthy();
    const again = await close(115);
    expect(again.history.map((h) => h.action)).toEqual(['closed', 'reopened', 'closed']);
  });

  it('refuses to move or delete an expense of a closed day', async () => {
    await seed();
    const exp = await expense(DAY);
    await close(115);
    await expect(useFinanceStore.getState().deleteExpense(exp.id, T)).rejects.toThrow('مقفلة');
    expect(await db.expenses.count()).toBe(1);
  });

  it('records the difference and stops if a sale arrives during review', async () => {
    await seed();
    const reviewed = run(await live());
    await db.orders.put(order() as never);
    await expect(close(115, { reviewed })).rejects.toThrow('حركة جديدة');
    const saved = await close(100);
    expect(saved).toMatchObject({ matched: false, card_difference: -15 });
  });

  it('notices records that change after closing', async () => {
    await seed();
    const saved = (await close(115)) as DailyClosing;
    await db.orders.put(order({ payment_method: 'card' }) as never);
    const d = await live();
    expect(changedSinceClosing(saved, run(d).snapshot).map((c) => c.key)).toEqual(['orders_count', 'sales_total', 'card_expected']);
    expect(listDayStatuses(d, B, DAY)[0].state).toBe('changed');
    expect(findDaysNeedingAttention(d, B, '2026-12-22')).toHaveLength(1);
  });

  it('does not nag shops that never closed a day', async () => {
    await seed();
    expect(findDaysNeedingAttention(await live(), B, '2026-12-22')).toEqual([]);
  });
});
