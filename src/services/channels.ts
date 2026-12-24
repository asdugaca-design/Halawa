import { APP_CHANNEL_PREFIX } from '../contracts/constants';
import type { Expense, KdsTicket, Order, OrderType, SaleInfo, Tenant } from '../contracts/types';
import { getDeliveryApps, isFeatureOn } from './appPrefs';
import { toLocalDateIso } from './formatters';
import { roundMoney } from './mathEngine';

/** How an order reached the shop. Kept beside order_type, which still only knows dine-in and takeaway. */
export const CHANNELS = [
  { id: 'dine_in', icon: '🍽️', name: 'محلي' },
  { id: 'takeaway', icon: '🛍️', name: 'سفري' },
  { id: 'delivery', icon: '🛵', name: 'توصيل' },
  { id: 'car', icon: '🚗', name: 'سيارة' },
] as const;

export const APP_FEE_CATEGORY = 'عمولة تطبيقات التوصيل';
const APP_FEE_ID_PREFIX = 'appfee:';

export interface ChannelOption {
  id: string;
  icon: string;
  name: string;
  /** App commission as % of the sale before VAT */
  rate: number;
}

type ChannelTenant = Pick<Tenant, 'zatca_config'> | null | undefined;

export function getChannelOptions(tenant: ChannelTenant): ChannelOption[] {
  const own = isFeatureOn(tenant, 'channels') ? CHANNELS.map((c) => ({ ...c, rate: 0 })) : [];
  const apps = getDeliveryApps(tenant).map((a) => ({
    id: `${APP_CHANNEL_PREFIX}${a.id}`,
    icon: '📲',
    name: a.name,
    rate: Math.min(100, Math.max(0, Number(a.rate) || 0)),
  }));
  // With apps only, the shop still needs a way to say "not through an app"
  return own.length === 0 && apps.length > 0 ? [{ ...CHANNELS[1], rate: 0 }, ...apps] : [...own, ...apps];
}

export const isAppChannel = (channel: string | undefined): boolean => Boolean(channel?.startsWith(APP_CHANNEL_PREFIX));
export const isAppOrder = (order: Pick<Order, 'sale_info'>): boolean => isAppChannel(order.sale_info?.channel);

/** The channel in force: what the cashier picked, or the plain counter sale */
export function getActiveChannel(tenant: ChannelTenant, picked: string, orderType: OrderType): ChannelOption | undefined {
  const options = getChannelOptions(tenant);
  return options.find((o) => o.id === (picked || orderType)) || options.find((o) => o.id === 'takeaway');
}

/** The channel as it stood when the order was sold, so a later change of commission never rewrites the past */
export function buildChannelInfo(option: ChannelOption | undefined, netSale: number, decimals = 2): SaleInfo {
  if (!option) return {};
  return {
    channel: option.id,
    channel_name: option.name,
    ...(option.rate > 0
      ? { fee_rate: option.rate, fee: roundMoney((Math.max(0, netSale) * option.rate) / 100, decimals) }
      : {}),
  };
}

/** Words for receipts, tickets and lists; null when the order carries no channel */
export function channelLabel(doc: Pick<Order, 'sale_info'> | Pick<KdsTicket, 'channel'>): string | null {
  const name = 'sale_info' in doc ? doc.sale_info?.channel_name : 'channel' in doc ? doc.channel : undefined;
  return name || null;
}

/** For receipt printers without Arabic letters */
export function channelLabelEn(order: Pick<Order, 'sale_info'>): string | null {
  const id = order.sale_info?.channel;
  if (!id) return null;
  if (isAppChannel(id)) return 'Delivery app';
  return { dine_in: 'Dine-in', takeaway: 'Takeaway', delivery: 'Delivery', car: 'Car' }[id] ?? null;
}

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/** App commissions enter every profit figure as one computed expense per branch and day, never saved as an expense */
export function withAppFees(expenses: Expense[], params: { tenantId: string | undefined; orders: Order[]; decimals?: number }): Expense[] {
  if (!params.tenantId) return expenses;
  const byDay = new Map<string, { branchId: string; day: string; amount: number }>();
  for (const o of params.orders) {
    const fee = num(o.sale_info?.fee);
    if (fee <= 0) continue;
    const day = toLocalDateIso(new Date(o.created_at));
    const key = `${o.branch_id}:${day}`;
    const row = byDay.get(key) || { branchId: o.branch_id, day, amount: 0 };
    row.amount += fee;
    byDay.set(key, row);
  }
  if (byDay.size === 0) return expenses;
  return [
    ...expenses,
    ...Array.from(byDay, ([key, row]): Expense => ({
      id: `${APP_FEE_ID_PREFIX}${key}`,
      client_event_id: `${APP_FEE_ID_PREFIX}${key}`,
      tenant_id: params.tenantId!,
      branch_id: row.branchId,
      title: `${APP_FEE_CATEGORY} (محسوبة)`,
      category: APP_FEE_CATEGORY,
      cost_type: 'variable',
      amount: roundMoney(row.amount, params.decimals ?? 2),
      expense_date: row.day,
      notes: '',
      created_at: `${row.day}T23:59:59`,
    })),
  ];
}

export const isComputedAppFee = (expense: Pick<Expense, 'id'>): boolean => expense.id.startsWith(APP_FEE_ID_PREFIX);
