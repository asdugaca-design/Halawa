/**
 * Digital Weight-Scale EAN-13 Barcode Parser, Label Generator & Multi-Unit Conversion Engine
 * Inspired by NexoPOS / POS-Awesome weighted-goods workflows for sweets shops & bakeries.
 *
 * Standard GCC / Retail Variable-Measure EAN-13 layout (13 digits):
 *   [PP][IIIII][VVVVV][C]
 *   - PP    : 2-digit prefix in 20..29 (default: 20-25 weight in grams, 26-29 price in halalas/cents)
 *   - IIIII : 5-digit PLU / product item code (matched against product.barcode with or without leading zeros)
 *   - VVVVV : 5-digit value (weight in grams ÷ 1000 => kg, OR price ÷ 100 => currency)
 *   - C     : EAN-13 modulo-10 check digit
 */
import type { Product } from '../contracts/types';
import { normalizeAsciiDigits } from './phoneAuth';
import { roundMoney } from './mathEngine';

function toAsciiNumeralsPreserveText(raw: string): string {
  return String(raw || '')
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
}

export interface ScaleBarcodeConfig {
  weightPrefixes: string[];
  pricePrefixes: string[];
  weightDivisor: number; // default 1000 (grams -> kg)
  priceDivisor: number; // default 100 (halalas/fils -> SAR/AED)
  requireValidChecksum: boolean;
}

export const DEFAULT_SCALE_BARCODE_CONFIG: ScaleBarcodeConfig = {
  weightPrefixes: ['20', '21', '22', '23', '24', '25'],
  pricePrefixes: ['26', '27', '28', '29'],
  weightDivisor: 1000,
  priceDivisor: 100,
  requireValidChecksum: false,
};

export interface ParsedScaleBarcode {
  raw: string;
  prefix: string;
  pluCode: string;
  pluTrimmed: string;
  mode: 'weight' | 'price';
  weightKg: number | null;
  embeddedPrice: number | null;
  checksumValid: boolean;
}

export function computeEan13CheckDigit(first12Digits: string): number {
  const clean = normalizeAsciiDigits(first12Digits).replace(/\D/g, '');
  if (clean.length !== 12) return -1;
  let sum = 0;
  for (let i = 0; i < 12; i++) {
    const d = Number(clean[i]);
    sum += i % 2 === 0 ? d : d * 3;
  }
  return (10 - (sum % 10)) % 10;
}

export function isValidEan13(code: string): boolean {
  const clean = normalizeAsciiDigits(code).replace(/\D/g, '');
  if (clean.length !== 13) return false;
  return computeEan13CheckDigit(clean.slice(0, 12)) === Number(clean[12]);
}

export function generateScaleEan13(
  plu: string | number,
  value: number,
  options?: { prefix?: string; mode?: 'weight' | 'price'; divisor?: number }
): string {
  const mode = options?.mode ?? 'weight';
  const prefix = (options?.prefix || (mode === 'weight' ? '21' : '27')).slice(0, 2).padStart(2, '2');
  const divisor = options?.divisor ?? (mode === 'weight' ? 1000 : 100);
  const pluDigits = normalizeAsciiDigits(String(plu)).replace(/\D/g, '').slice(-5).padStart(5, '0');
  const scaled = Math.max(0, Math.min(99999, Math.round(value * divisor)));
  const valueDigits = String(scaled).padStart(5, '0');
  const body12 = `${prefix}${pluDigits}${valueDigits}`;
  const check = computeEan13CheckDigit(body12);
  return `${body12}${check}`;
}

export function parseScaleBarcode(
  rawCode: string,
  config: Partial<ScaleBarcodeConfig> = {}
): ParsedScaleBarcode | null {
  const cfg = { ...DEFAULT_SCALE_BARCODE_CONFIG, ...config };
  const clean = normalizeAsciiDigits(String(rawCode || '')).replace(/\D/g, '');
  if (clean.length !== 13) return null;

  const prefix = clean.slice(0, 2);
  const isWeight = cfg.weightPrefixes.includes(prefix);
  const isPrice = cfg.pricePrefixes.includes(prefix);
  if (!isWeight && !isPrice) return null;

  const checksumValid = isValidEan13(clean);
  if (cfg.requireValidChecksum && !checksumValid) return null;

  const pluCode = clean.slice(2, 7);
  const pluTrimmed = pluCode.replace(/^0+/, '') || '0';
  const rawVal = Number(clean.slice(7, 12));
  if (!Number.isFinite(rawVal) || rawVal <= 0) return null;

  if (isWeight) {
    const weightKg = Number((rawVal / cfg.weightDivisor).toFixed(3));
    return {
      raw: clean,
      prefix,
      pluCode,
      pluTrimmed,
      mode: 'weight',
      weightKg,
      embeddedPrice: null,
      checksumValid,
    };
  }

  const embeddedPrice = roundMoney(rawVal / cfg.priceDivisor, 3);
  return {
    raw: clean,
    prefix,
    pluCode,
    pluTrimmed,
    mode: 'price',
    weightKg: null,
    embeddedPrice,
    checksumValid,
  };
}

export interface BarcodeScanMatch {
  product: Product;
  qty: number;
  source: 'exact_barcode' | 'scale_weight' | 'scale_price';
  parsedScale: ParsedScaleBarcode | null;
}

/**
 * Matches a scanned barcode (from handheld scanner, camera, or scale label) against catalog products.
 * 1. Exact barcode match first (handles standard retail EAN/Code128/custom SKUs).
 * 2. Scale EAN-13 variable-weight / variable-price match against `product.barcode` (5-digit PLU or trimmed PLU).
 */
export function matchProductFromBarcodeOrScale(
  rawCode: string,
  products: Product[],
  pricingTier: 'retail' | 'wholesale' = 'retail',
  scaleConfig?: Partial<ScaleBarcodeConfig>
): BarcodeScanMatch | null {
  const normalized = toAsciiNumeralsPreserveText(String(rawCode || '')).trim();
  if (!normalized) return null;

  // 1. Exact barcode match (supports both numeric EAN and alphanumeric Code128/SKU barcodes)
  const exact = products.find(
    (p) =>
      p.available &&
      toAsciiNumeralsPreserveText(p.barcode || '').trim().toLowerCase() === normalized.toLowerCase()
  );
  if (exact) {
    return { product: exact, qty: 1, source: 'exact_barcode', parsedScale: null };
  }

  // 2. Variable-weight / variable-price scale EAN-13 match
  const parsed = parseScaleBarcode(normalized, scaleConfig);
  if (!parsed) return null;

  const scaleMatch = products.find((p) => {
    if (!p.available) return false;
    const pCode = normalizeAsciiDigits(p.barcode || '').replace(/\D/g, '');
    if (!pCode) return false;
    const pTrimmed = pCode.replace(/^0+/, '') || '0';
    return (
      pCode === parsed.pluCode ||
      pTrimmed === parsed.pluTrimmed ||
      pCode === `${parsed.prefix}${parsed.pluCode}`
    );
  });

  if (!scaleMatch) return null;

  if (parsed.mode === 'weight' && parsed.weightKg && parsed.weightKg > 0) {
    return {
      product: scaleMatch,
      qty: parsed.weightKg,
      source: 'scale_weight',
      parsedScale: parsed,
    };
  }

  if (parsed.mode === 'price' && parsed.embeddedPrice && parsed.embeddedPrice > 0) {
    const unitPrice =
      pricingTier === 'wholesale' &&
      typeof scaleMatch.wholesale_price === 'number' &&
      scaleMatch.wholesale_price > 0
        ? scaleMatch.wholesale_price
        : scaleMatch.price;
    const computedQty = unitPrice > 0 ? Number((parsed.embeddedPrice / unitPrice).toFixed(3)) : 1;
    return {
      product: scaleMatch,
      qty: Math.max(0.001, computedQty),
      source: 'scale_price',
      parsedScale: parsed,
    };
  }

  return null;
}

/**
 * Multi-Unit Conversion Engine (inspired by NexoPOS purchase/recipe unit packs)
 * Converts purchase pack units (كجم / لتر / شوال / كرتون) into base raw material units (جم / مل / حبة).
 */
export interface UnitConversionPreset {
  id: string;
  label: string;
  fromUnit: string;
  toUnit: string;
  factor: number;
}

export const UNIT_CONVERSION_PRESETS: UnitConversionPreset[] = [
  { id: 'kg_to_g', label: 'كيلوجرام ← جرام (×1000)', fromUnit: 'كجم', toUnit: 'جم', factor: 1000 },
  { id: 'g_to_kg', label: 'جرام ← كيلوجرام (÷1000)', fromUnit: 'جم', toUnit: 'كجم', factor: 0.001 },
  { id: 'l_to_ml', label: 'لتر ← ملليلتر (×1000)', fromUnit: 'لتر', toUnit: 'مل', factor: 1000 },
  { id: 'ml_to_l', label: 'ملليلتر ← لتر (÷1000)', fromUnit: 'مل', toUnit: 'لتر', factor: 0.001 },
  { id: 'sack50_to_g', label: 'شوال 50 كجم ← جرام (×50000)', fromUnit: 'شوال 50 كجم', toUnit: 'جم', factor: 50000 },
  { id: 'sack25_to_g', label: 'كيس 25 كجم ← جرام (×25000)', fromUnit: 'كيس 25 كجم', toUnit: 'جم', factor: 25000 },
  { id: 'carton10kg_to_g', label: 'كرتون 10 كجم ← جرام (×10000)', fromUnit: 'كرتون 10 كجم', toUnit: 'جم', factor: 10000 },
  { id: 'carton12_to_pcs', label: 'كرتون 12 حبة ← حبة (×12)', fromUnit: 'كرتون 12', toUnit: 'حبة', factor: 12 },
  { id: 'carton24_to_pcs', label: 'كرتون 24 حبة ← حبة (×24)', fromUnit: 'كرتون 24', toUnit: 'حبة', factor: 24 },
  { id: 'tray30_to_pcs', label: 'طبق بيض 30 حبة ← حبة (×30)', fromUnit: 'طبق 30', toUnit: 'حبة', factor: 30 },
];

function normalizeUnitToken(u: string): string {
  const s = String(u || '').trim().toLowerCase();
  if (['kg', 'كجم', 'كيلو', 'كيلوجرام', 'كغ'].includes(s)) return 'kg';
  if (['g', 'gm', 'gram', 'جم', 'غرام', 'جرام'].includes(s)) return 'g';
  if (['l', 'lt', 'liter', 'litre', 'لتر'].includes(s)) return 'l';
  if (['ml', 'مل', 'ملي', 'ملليلتر'].includes(s)) return 'ml';
  if (['pcs', 'pc', 'piece', 'حبة', 'قطعة', 'علبة', 'كيس', 'عبوة'].includes(s)) return s;
  return s;
}

export function convertMeasurementQty(
  qty: number,
  fromUnit: string,
  toUnit: string,
  customFactor?: number
): { qty: number; converted: boolean; factor: number } {
  const safeQty = Number.isFinite(qty) ? Math.max(0, qty) : 0;
  if (typeof customFactor === 'number' && Number.isFinite(customFactor) && customFactor > 0) {
    return { qty: Number((safeQty * customFactor).toFixed(3)), converted: true, factor: customFactor };
  }
  const from = normalizeUnitToken(fromUnit);
  const to = normalizeUnitToken(toUnit);
  if (!from || !to || from === to) {
    return { qty: safeQty, converted: false, factor: 1 };
  }
  if (from === 'kg' && to === 'g') {
    return { qty: Number((safeQty * 1000).toFixed(3)), converted: true, factor: 1000 };
  }
  if (from === 'g' && to === 'kg') {
    return { qty: Number((safeQty / 1000).toFixed(4)), converted: true, factor: 0.001 };
  }
  if (from === 'l' && to === 'ml') {
    return { qty: Number((safeQty * 1000).toFixed(3)), converted: true, factor: 1000 };
  }
  if (from === 'ml' && to === 'l') {
    return { qty: Number((safeQty / 1000).toFixed(4)), converted: true, factor: 0.001 };
  }
  return { qty: safeQty, converted: false, factor: 1 };
}
