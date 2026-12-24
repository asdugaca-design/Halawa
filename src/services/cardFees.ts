import type { CardFeeConfig, CustomerPayment, Expense, Order, Tenant } from '../contracts/types';
import { toLocalDateIso } from './formatters';
import { isAppOrder, withAppFees } from './channels';
import { roundMoney } from './mathEngine';

/**
 * Card (mada / Visa / Mastercard) acquiring fees.
 * The bank settles card sales after deducting its fee, so the fee is a real cost of each card sale.
 * It is added to every profit calculation as a computed daily expense, never written to the database.
 */
export const CARD_FEE_CATEGORY = 'رسوم مدى والبنك';
const CARD_FEE_ID_PREFIX = 'cardfee:';
/** VAT charged by the bank on its fees in Saudi Arabia */
export const FEE_VAT_RATE = 15;
export const MAX_FEE_RATE = 10;

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

export function getCardFeeConfig(tenant: Pick<Tenant, 'zatca_config'> | null | undefined): CardFeeConfig | null {
  const cfg = tenant?.zatca_config?.card_fees;
  if (!cfg || typeof cfg !== 'object') return null;
  const rate = num(cfg.rate);
  return rate >= 0 && rate <= MAX_FEE_RATE ? { ...cfg, rate } : null;
}

/** Blended fee % from contract rates. creditShare = Visa/Mastercard share of card sales, 0–100. */
export function rateFromContract(p: {
  mada: number;
  credit: number;
  creditShare: number;
  addVat: boolean;
}): number {
  const share = Math.min(100, Math.max(0, num(p.creditShare))) / 100;
  const base = Math.max(0, num(p.mada)) * (1 - share) + Math.max(0, num(p.credit)) * share;
  return roundMoney(base * (p.addVat ? 1 + FEE_VAT_RATE / 100 : 1), 4);
}

/** Actual fee % from a bank statement; null when the two amounts cannot be right. */
export function rateFromStatement(cardSales: number, received: number): number | null {
  if (!(cardSales > 0) || !(received >= 0) || received > cardSales) return null;
  const rate = roundMoney(((cardSales - received) / cardSales) * 100, 4);
  return rate <= MAX_FEE_RATE ? rate : null;
}

export function isComputedCardFee(expense: Pick<Expense, 'id'>): boolean {
  return expense.id.startsWith(CARD_FEE_ID_PREFIX);
}

/** Card part of a sale, before fees. Money a delivery app collected never passes the shop's terminal */
export function getCardAmount(order: Order): number {
  return isAppOrder(order) ? 0 : nonCashAmount(order);
}

/** What a delivery app collected and still owes the shop, before its commission */
export function getAppAmount(order: Order): number {
  return isAppOrder(order) ? nonCashAmount(order) : 0;
}

function nonCashAmount(order: Order): number {
  if (order.payment_method === 'cash') return 0;
  if (order.payment_method === 'card') return Math.max(0, num(order.total));
  return Math.max(0, num(order.card_paid));
}

/**
 * Returns the recorded expenses plus one computed fee entry per branch and day.
 * Delivery app commissions are added the same way, so no profit figure can miss them.
 * Refunds do not reduce the fee, because banks commonly keep the fee of the original sale.
 */
export function withCardFees(
  expenses: Expense[],
  params: {
    tenant: Pick<Tenant, 'id' | 'zatca_config'> | null | undefined;
    orders: Order[];
    customerPayments: CustomerPayment[];
    /** Limits collections to one branch when the caller works on a single branch */
    branchId?: string | null;
    decimals?: number;
  }
): Expense[] {
  expenses = withAppFees(expenses, { tenantId: params.tenant?.id, orders: params.orders, decimals: params.decimals });
  const cfg = getCardFeeConfig(params.tenant);
  if (!cfg || cfg.rate <= 0 || !params.tenant) return expenses;
  const tenantId = params.tenant.id;

  const byDay = new Map<string, { branchId: string; day: string; amount: number }>();
  const add = (branchId: string, when: string, amount: number) => {
    if (amount <= 0 || !when) return;
    const day = /^\d{4}-\d{2}-\d{2}$/.test(when) ? when : toLocalDateIso(new Date(when));
    const key = `${branchId}:${day}`;
    const row = byDay.get(key) || { branchId, day, amount: 0 };
    row.amount += amount;
    byDay.set(key, row);
  };
  for (const o of params.orders) add(o.branch_id, o.created_at, getCardAmount(o));
  for (const p of params.customerPayments) {
    if (p.method !== 'card') continue;
    if (params.branchId && p.branch_id !== params.branchId) continue;
    add(p.branch_id, p.payment_date || p.created_at, Math.max(0, num(p.amount)));
  }

  const fees: Expense[] = [];
  for (const [key, row] of byDay) {
    const amount = roundMoney((row.amount * cfg.rate) / 100, params.decimals ?? 2);
    if (amount <= 0) continue;
    fees.push({
      id: `${CARD_FEE_ID_PREFIX}${key}`,
      client_event_id: `${CARD_FEE_ID_PREFIX}${key}`,
      tenant_id: tenantId,
      branch_id: row.branchId,
      title: `${CARD_FEE_CATEGORY} (محسوبة)`,
      category: CARD_FEE_CATEGORY,
      cost_type: 'variable',
      amount,
      expense_date: row.day,
      notes: '',
      created_at: `${row.day}T23:59:59`,
    });
  }
  return fees.length > 0 ? [...expenses, ...fees] : expenses;
}

/** Recorded expenses that look like bank fees, which would be counted twice alongside computed fees */
export function findManualBankFees(expenses: Expense[]): Expense[] {
  return expenses.filter(
    (e) =>
      !isComputedCardFee(e) &&
      /(رسوم|عمول[ةه]|خصم|نسب[ةه]).{0,20}(مدى|بنك|شبك[ةه]|نقاط البيع|فيزا)/.test(`${e.title} ${e.category}`)
  );
}
