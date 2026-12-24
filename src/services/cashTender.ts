/**
 * Suggests the banknote amounts a customer is likely to hand over for a total:
 * the next round-ups above it, never an amount that would not cover the bill.
 */
export function suggestCashTenders(total: number, bills: number[], max = 4): number[] {
  if (!Number.isFinite(total) || total <= 0) return [];
  const rounded = Array.from(
    new Set(
      bills
        .filter((b) => b > 0)
        .map((b) => Math.ceil(Number((total / b).toFixed(6))) * b)
        .filter((v) => v > total)
    )
  ).sort((a, b) => a - b);
  if (rounded.length <= max) return rounded;
  const head = Math.ceil(max / 2);
  return [...rounded.slice(0, head), ...rounded.slice(rounded.length - (max - head))];
}
