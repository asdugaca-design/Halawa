import { describe, expect, it } from 'vitest';
import type { CreditNote, Order, OrderItem } from '../contracts/types';
import {
  buildCreditNoteItemsFromDraft,
  computeReturnTotalsForOrder,
  getOrderReturnSummary,
  type DraftReturnRow,
} from '../services/mathEngine';
import {
  buildSentQuantitiesSnapshot,
  computeUnsentDeltaItems,
  mergeItemsIntoTab,
  splitTableTabItems,
} from '../services/tableTabHelpers';

const item = (qty: number) =>
  ({ cart_key: 'k1', product_id: 'p1', name_ar: 'بقلاوة', name_en: '', emoji: '', unit_price: 78, unit_cost: 30, qty }) as unknown as OrderItem;

const order = {
  id: 'o1',
  subtotal: 58.5,
  discount_amount: 0,
  vat_amount: 8.78,
  total: 67.28,
  vat_mode: 'exclusive',
  items: [item(0.75)],
} as unknown as Order;

const row = (return_qty: number, max_qty: number): DraftReturnRow => ({
  item_key: 'k1', product_id: 'p1', name_ar: 'بقلاوة', name_en: '', emoji: '',
  unit_price: 78, unit_cost: 30, max_qty, return_qty,
});

describe('items sold by weight', () => {
  it('refunds the full paid amount of a fractional quantity', () => {
    const calc = computeReturnTotalsForOrder(order, [row(0.75, 0.75)]);
    expect(calc.totalRefund).toBe(67.28);
    expect(calc.vatAmount).toBe(8.78);
    expect(buildCreditNoteItemsFromDraft([row(0.75, 0.75)])[0].qty).toBe(0.75);
  });

  it('closes the invoice after partial fractional returns without float drift', () => {
    const big = { ...order, items: [item(0.3)] } as Order;
    const notes = [0.1, 0.2].map((qty) => ({
      original_order_id: 'o1', total: 1, items: [{ item_key: 'k1', product_id: 'p1', qty }],
    })) as unknown as CreditNote[];
    expect(getOrderReturnSummary(big, notes).isFullyReturned).toBe(true);
    expect(getOrderReturnSummary(big, notes.slice(0, 1)).isFullyReturned).toBe(false);
  });

  it('keeps fractional quantities on table tabs, kitchen rounds, and splits', () => {
    const tab = mergeItemsIntoTab([item(0.75)], [item(1.5)]);
    expect(tab[0].qty).toBe(2.25);
    expect(computeUnsentDeltaItems(tab, buildSentQuantitiesSnapshot([item(0.75)]))[0].qty).toBe(1.5);
    const split = splitTableTabItems(tab, { k1: 0.75 }, { k1: 1.25 });
    expect(split.splitItems[0].qty).toBe(1.25);
    expect(split.remainingItems[0].qty).toBe(1);
  });
});
