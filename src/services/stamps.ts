import type { OrderItem, Product, StampsConfig } from '../contracts/types';
import { roundMoney } from './mathEngine';

export interface StampResult {
  /** Items in this sale that count */
  eligible: number;
  /** Stamps the customer gains from this sale */
  earned: number;
  used: number;
  discount: number;
  /** Cart line that includes the free unit */
  freeKey: string | null;
  canUse: boolean;
}

/** Buy N, get the next one free. Stamps already saved and items in this same sale both count. */
export function computeStamps(params: {
  config: StampsConfig | null;
  items: OrderItem[];
  products: Array<Pick<Product, 'id' | 'category_id'>>;
  saved: number;
  useFree: boolean;
  decimals?: number;
}): StampResult {
  const none: StampResult = { eligible: 0, earned: 0, used: 0, discount: 0, freeKey: null, canUse: false };
  const { config } = params;
  if (!config) return none;
  const categoryOf = new Map(params.products.map((p) => [p.id, p.category_id]));
  const lines = params.items.filter((i) => {
    const cat = categoryOf.get(i.product_id);
    return cat !== undefined && i.unit_price > 0 && i.qty >= 1 && (config.category_ids.length === 0 || config.category_ids.includes(cat));
  });
  const eligible = lines.reduce((s, i) => s + Math.floor(i.qty), 0);
  if (eligible === 0) return none;
  const canUse = Math.max(0, params.saved) + eligible - 1 >= config.target;
  if (!params.useFree || !canUse) return { ...none, eligible, earned: eligible, canUse };
  const free = lines.reduce((a, b) => (b.unit_price < a.unit_price ? b : a));
  return {
    eligible,
    earned: eligible - 1,
    used: config.target,
    discount: roundMoney(free.unit_price, params.decimals ?? 2),
    freeKey: free.cart_key,
    canUse,
  };
}
