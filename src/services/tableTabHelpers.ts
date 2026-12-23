import type { OrderItem } from '../contracts/types';
import { roundMoney } from './mathEngine';

/**
 * Normalizes a table label cleanly (converts Arabic/Persian digits, trims whitespace,
 * and preserves sub-check suffixes such as `5-B` or `VIP-1`).
 * Always returns at least '1' for dine-in table keys when input is blank.
 */
export function normalizeTableNumber(raw: string | null | undefined): string {
  const clean = String(raw || '')
    .trim()
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/\s+/g, '');
  return clean || '1';
}

/**
 * Merges incoming order items into an existing Open Table Tab's accumulated items list
 * by `cart_key`, summing quantities safely while preserving modifiers, removals, and item notes.
 */
export function mergeItemsIntoTab(existing: OrderItem[], incoming: OrderItem[]): OrderItem[] {
  const map = new Map<string, OrderItem>();
  for (const item of existing) {
    const qty = Math.max(0, Math.floor(Number(item.qty) || 0));
    if (qty <= 0) continue;
    const prev = map.get(item.cart_key);
    if (prev) {
      prev.qty = Math.min(9999, prev.qty + qty);
    } else {
      map.set(item.cart_key, { ...item, qty: Math.min(9999, qty) });
    }
  }
  for (const item of incoming) {
    const qty = Math.max(0, Math.floor(Number(item.qty) || 0));
    if (qty <= 0) continue;
    const prev = map.get(item.cart_key);
    if (prev) {
      prev.qty = Math.min(9999, prev.qty + qty);
    } else {
      map.set(item.cart_key, { ...item, qty: Math.min(9999, qty) });
    }
  }
  return Array.from(map.values());
}

/**
 * Computes ONLY the exact newly added / unsent item quantities (`qty - sentQty > 0`)
 * that need to be fired to the Kitchen Display System (KDS).
 * Guarantees zero duplicate kitchen cooking across multi-round dine-in tabs & final settlement.
 */
export function computeUnsentDeltaItems(
  items: OrderItem[],
  sentQuantities: Record<string, number> | null | undefined
): OrderItem[] {
  const sent = sentQuantities || {};
  const delta: OrderItem[] = [];
  for (const item of items) {
    const totalQty = Math.max(0, Math.floor(Number(item.qty) || 0));
    const alreadySent = Math.max(0, Math.floor(Number(sent[item.cart_key]) || 0));
    const diff = totalQty - alreadySent;
    if (diff > 0) {
      delta.push({
        ...item,
        qty: diff,
      });
    }
  }
  return delta;
}

/**
 * Produces a complete sent-quantities snapshot matching every item currently on the tab
 * once a kitchen round has been fired.
 */
export function buildSentQuantitiesSnapshot(items: OrderItem[]): Record<string, number> {
  const next: Record<string, number> = {};
  for (const item of items) {
    const qty = Math.max(0, Math.floor(Number(item.qty) || 0));
    if (qty > 0) {
      next[item.cart_key] = (next[item.cart_key] || 0) + qty;
    }
  }
  return next;
}

/**
 * Reconciles `sent_quantities` against an edited items list so removed/reduced items
 * never retain stale sent counts exceeding current item quantities.
 */
export function reconcileSentQuantities(
  items: OrderItem[],
  sentQuantities: Record<string, number> | null | undefined
): Record<string, number> {
  const sent = sentQuantities || {};
  const out: Record<string, number> = {};
  for (const item of items) {
    const qty = Math.max(0, Math.floor(Number(item.qty) || 0));
    const prevSent = Math.max(0, Math.floor(Number(sent[item.cart_key]) || 0));
    const clamped = Math.min(qty, prevSent);
    if (clamped > 0) {
      out[item.cart_key] = clamped;
    }
  }
  return out;
}

/**
 * Merges two sent_quantities maps when combining two occupied tables into one check.
 */
export function mergeSentQuantities(
  targetSent: Record<string, number> | null | undefined,
  sourceSent: Record<string, number> | null | undefined
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(targetSent || {})) {
    const q = Math.max(0, Math.floor(Number(v) || 0));
    if (q > 0) out[k] = q;
  }
  for (const [k, v] of Object.entries(sourceSent || {})) {
    const q = Math.max(0, Math.floor(Number(v) || 0));
    if (q > 0) out[k] = (out[k] || 0) + q;
  }
  return out;
}

/**
 * Computes raw pre-tax subtotal for an open table tab (used for live floor-grid badges).
 */
export function computeTableTabSubtotal(items: OrderItem[], decimals = 2): number {
  let sum = 0;
  for (const item of items) {
    sum += (Number(item.unit_price) || 0) * Math.max(0, Number(item.qty) || 0);
  }
  return roundMoney(sum, decimals);
}

/**
 * Splits selected item quantities off an Open Table Tab into a separate sub-check
 * while conserving `sent_quantities` proportionally so neither the split check nor
 * the remaining table ever duplicates kitchen cooking (Delta-KDS conservation).
 */
export function splitTableTabItems(
  items: OrderItem[],
  sentQuantities: Record<string, number> | null | undefined,
  splitQtyMap: Record<string, number>
): {
  splitItems: OrderItem[];
  splitSentQuantities: Record<string, number>;
  remainingItems: OrderItem[];
  remainingSentQuantities: Record<string, number>;
} {
  const sent = sentQuantities || {};
  const splitItems: OrderItem[] = [];
  const remainingItems: OrderItem[] = [];
  const splitSentQuantities: Record<string, number> = {};
  const remainingSentQuantities: Record<string, number> = {};

  for (const item of items) {
    const totalQty = Math.max(0, Math.floor(Number(item.qty) || 0));
    if (totalQty <= 0) continue;
    const requestedSplit = Math.max(0, Math.floor(Number(splitQtyMap[item.cart_key]) || 0));
    const takeQty = Math.min(totalQty, requestedSplit);
    const stayQty = totalQty - takeQty;
    const totalSent = Math.min(totalQty, Math.max(0, Math.floor(Number(sent[item.cart_key]) || 0)));

    // Assign sent kitchen count proportionally so total splitSent + remainSent === totalSent
    const splitSent = Math.min(takeQty, totalSent);
    const remainSent = Math.min(stayQty, Math.max(0, totalSent - splitSent));

    if (takeQty > 0) {
      splitItems.push({ ...item, qty: takeQty });
      if (splitSent > 0) splitSentQuantities[item.cart_key] = splitSent;
    }
    if (stayQty > 0) {
      remainingItems.push({ ...item, qty: stayQty });
      if (remainSent > 0) remainingSentQuantities[item.cart_key] = remainSent;
    }
  }

  return {
    splitItems,
    splitSentQuantities,
    remainingItems,
    remainingSentQuantities,
  };
}

/**
 * Allocates the next available sub-table label (e.g. `5-B`, `5-C`, ..., `5-Z`, `5-2`)
 * so split checks never collide with existing open tables under the unique open-table index.
 */
export function buildNextSubTableNumber(
  baseTableNumber: string,
  occupiedTableNumbers: Iterable<string>
): string {
  const normBase = normalizeTableNumber(baseTableNumber).replace(/-[A-Z0-9]+$/i, '') || '1';
  const occupied = new Set<string>();
  for (const t of occupiedTableNumbers) {
    occupied.add(normalizeTableNumber(t).toUpperCase());
  }
  const letters = 'BCDEFGHIJKLMNOPQRSTUVWXYZ';
  for (const ch of letters) {
    const candidate = `${normBase}-${ch}`;
    if (!occupied.has(candidate.toUpperCase())) return candidate;
  }
  for (let n = 2; n <= 99; n++) {
    const candidate = `${normBase}-${n}`;
    if (!occupied.has(candidate.toUpperCase())) return candidate;
  }
  return `${normBase}-${Date.now().toString().slice(-4)}`;
}

/**
 * Extracts table number and kitchen round from Open Table Tab KDS ticket invoice numbers (`TAB-5#2`).
 */
export function parseTableTabRoundFromInvoice(
  invoiceNumber: string | null | undefined
): { tableNumber: string; round: number } | null {
  const m = /^TAB-(.+)#(\d+)$/i.exec(String(invoiceNumber || '').trim());
  if (!m) return null;
  return { tableNumber: m[1], round: Number(m[2]) || 1 };
}
