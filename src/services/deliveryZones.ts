/**
 * Commission-Free Self-Delivery & Delivery Zones Engine
 * Inspired by TastyIgniter's local delivery-area rules (fee, min order, ETA, free-delivery threshold).
 */
import type { DeliveryZone, DeliveryZonesConfig, Tenant } from '../contracts/types';
import { roundMoney } from './mathEngine';

export function getDefaultDeliveryConfig(): DeliveryZonesConfig {
  return {
    enabled: false,
    free_delivery_threshold: 150,
    default_eta_minutes: 35,
    zones: [],
  };
}

export function getTenantDeliveryConfig(
  menuDesign: Tenant['menu_design'] | null | undefined
): DeliveryZonesConfig {
  const defaults = getDefaultDeliveryConfig();
  const raw = menuDesign?.deliveryConfig;
  if (!raw || typeof raw !== 'object') return defaults;
  return {
    enabled: Boolean(raw.enabled),
    free_delivery_threshold: Math.max(0, Number(raw.free_delivery_threshold) || 0),
    default_eta_minutes: Math.max(5, Number(raw.default_eta_minutes) || 35),
    zones: Array.isArray(raw.zones)
      ? raw.zones.filter((z): z is DeliveryZone => Boolean(z && typeof z.id === 'string' && z.name_ar))
      : [],
  };
}

export interface DeliveryQuoteResult {
  valid: boolean;
  zone: DeliveryZone | null;
  deliveryFee: number;
  isFreeDelivery: boolean;
  minOrderShortfall: number;
  etaMinutes: number;
}

export function computeDeliveryQuote(params: {
  config: DeliveryZonesConfig;
  zoneId: string | null;
  orderSubtotal: number;
  decimals?: number;
}): DeliveryQuoteResult {
  const dec = params.decimals ?? 2;
  const activeZones = params.config.zones.filter((z) => z.active);
  const zone = activeZones.find((z) => z.id === params.zoneId) ?? null;
  if (!params.config.enabled || !zone) {
    return {
      valid: false,
      zone: null,
      deliveryFee: 0,
      isFreeDelivery: false,
      minOrderShortfall: 0,
      etaMinutes: params.config.default_eta_minutes,
    };
  }

  const subtotal = Math.max(0, Number(params.orderSubtotal) || 0);
  const minOrder = Math.max(0, Number(zone.min_order) || 0);
  const minOrderShortfall = subtotal < minOrder ? roundMoney(minOrder - subtotal, dec) : 0;
  const freeThreshold = Math.max(0, Number(params.config.free_delivery_threshold) || 0);
  const isFreeDelivery = freeThreshold > 0 && subtotal >= freeThreshold;
  const deliveryFee = isFreeDelivery ? 0 : roundMoney(Math.max(0, Number(zone.fee) || 0), dec);

  return {
    valid: minOrderShortfall <= 0,
    zone,
    deliveryFee,
    isFreeDelivery,
    minOrderShortfall,
    etaMinutes: Math.max(5, Number(zone.eta_minutes) || params.config.default_eta_minutes),
  };
}

export function formatDeliveryOrderNote(params: {
  zoneName: string;
  address: string;
  deliveryFee: number;
  currencySymbol: string;
  etaMinutes: number;
  extraNotes?: string;
}): string {
  const parts = [
    `🚚 [توصيل ذاتي] الحي: ${params.zoneName.trim()}`,
    `📍 العنوان: ${params.address.trim()}`,
    params.deliveryFee > 0
      ? `رسوم التوصيل: ${params.deliveryFee} ${params.currencySymbol}`
      : 'توصيل مجاني',
    `الوقت المتوقع: ~${params.etaMinutes} د`,
  ];
  if (params.extraNotes?.trim()) {
    parts.push(`ملاحظة: ${params.extraNotes.trim()}`);
  }
  return parts.join(' | ');
}
