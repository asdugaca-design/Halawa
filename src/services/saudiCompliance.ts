import type { Tenant } from '../contracts/types';

/**
 * Saudi e-invoicing guards shared by receipts, thermal printing, and the ZATCA screen.
 * Rule of thumb: never print or send tax data the establishment has not actually entered.
 */

const EASTERN_DIGITS: Record<string, string> = {
  '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4', '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9',
  '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4', '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9',
};

/** Converts Arabic digits to Latin and strips spaces/dashes so pasted numbers validate correctly. */
export function normalizeTaxDigits(raw: string | null | undefined): string {
  return String(raw ?? '')
    .replace(/[٠-٩۰-۹]/g, (d) => EASTERN_DIGITS[d] ?? d)
    .replace(/[\s\-\u200e\u200f]/g, '');
}

/** Placeholder used by older builds — valid in shape, but belongs to no real establishment. */
const PLACEHOLDER_VAT = '300000000000003';

/** Saudi VAT number: 15 digits, starting and ending with 3. */
export function isValidSaudiVat(raw: string | null | undefined): boolean {
  const v = normalizeTaxDigits(raw);
  return /^3\d{13}3$/.test(v) && v !== PLACEHOLDER_VAT;
}

/** Saudi commercial registration / unified number: 10 digits. */
export function isValidSaudiCr(raw: string | null | undefined): boolean {
  return /^\d{10}$/.test(normalizeTaxDigits(raw));
}

type TaxIdentity = Pick<Tenant, 'vat_number' | 'currency_code'>;

/** VAT number to print in the QR, or null when the receipt must not carry a tax QR. */
export function getTaxQrVatNumber(tenant: TaxIdentity): string | null {
  const vat = normalizeTaxDigits(tenant.vat_number);
  if (!vat || vat === PLACEHOLDER_VAT) return null;
  if (tenant.currency_code === 'SAR') return isValidSaudiVat(vat) ? vat : null;
  return vat;
}

export function getReceiptTitleAr(tenant: TaxIdentity): string {
  return getTaxQrVatNumber(tenant) ? 'فاتورة ضريبية مبسطة' : 'إيصال بيع';
}

export function getReceiptTitleEn(tenant: TaxIdentity): string {
  return getTaxQrVatNumber(tenant) ? 'Simplified Tax Invoice' : 'Sales Receipt';
}

/** True when a Saudi shop charges VAT without a valid VAT number on file. */
export function isChargingVatWithoutValidNumber(
  tenant: TaxIdentity & Pick<Tenant, 'vat_mode' | 'vat_rate'>
): boolean {
  return (
    tenant.currency_code === 'SAR' &&
    tenant.vat_mode !== 'none' &&
    Number(tenant.vat_rate) > 0 &&
    !isValidSaudiVat(tenant.vat_number)
  );
}

export interface ReadinessItem {
  key: 'vat' | 'cr' | 'address' | 'gateway' | 'production';
  label: string;
  hint: string;
  ok: boolean;
}

export function getZatcaReadiness(
  tenant: Pick<Tenant, 'vat_number' | 'cr_number' | 'zatca_config'>
): { items: ReadinessItem[]; identityReady: boolean; connected: boolean } {
  const z = tenant.zatca_config;
  const addressOk =
    Boolean(z?.street?.trim() && z?.district?.trim() && z?.city?.trim()) &&
    /^\d{4}$/.test(normalizeTaxDigits(z?.building)) &&
    /^\d{5}$/.test(normalizeTaxDigits(z?.postal_code));
  const gatewayOk = Boolean(z?.proxy_url?.trim());
  const items: ReadinessItem[] = [
    {
      key: 'vat',
      label: 'الرقم الضريبي',
      hint: '15 رقمًا تبدأ وتنتهي بالرقم 3 — من شاشة المنشأة والأصناف',
      ok: isValidSaudiVat(tenant.vat_number),
    },
    {
      key: 'cr',
      label: 'السجل التجاري',
      hint: '10 أرقام — من شاشة المنشأة والأصناف',
      ok: isValidSaudiCr(tenant.cr_number),
    },
    {
      key: 'address',
      label: 'العنوان الوطني',
      hint: 'الشارع والحي والمدينة، رقم مبنى من 4 أرقام، ورمز بريدي من 5 أرقام',
      ok: addressOk,
    },
    {
      key: 'gateway',
      label: 'بوابة التوقيع والإرسال',
      hint: 'الرابط الذي يوقّع الفاتورة ويرسلها لمنصة فاتورة',
      ok: gatewayOk,
    },
    {
      key: 'production',
      label: 'بيئة الإنتاج الفعلي',
      hint: 'البيئة التجريبية والمحاكاة لا تُبلّغ الهيئة بفواتيرك الحقيقية',
      ok: z?.env === 'production',
    },
  ];
  return {
    items,
    identityReady: items.slice(0, 3).every((i) => i.ok),
    connected: items.every((i) => i.ok),
  };
}

export type GatewayVerdict =
  | { status: 'reported' | 'cleared' }
  | { status: 'failed'; reason: string };

/**
 * Interprets the gateway reply. Only an explicit acceptance counts as reported:
 * an empty or unknown 200 response is treated as not sent.
 */
export function interpretGatewayResponse(
  httpOk: boolean,
  httpStatus: number,
  body: unknown
): GatewayVerdict {
  const b = (body && typeof body === 'object' ? body : {}) as {
    ok?: boolean;
    status?: string;
    reportingStatus?: string;
    clearanceStatus?: string;
    error?: string;
  };
  const raw = String(b.clearanceStatus || b.reportingStatus || b.status || '').toUpperCase();
  if (!httpOk) return { status: 'failed', reason: b.error || `رمز الاستجابة ${httpStatus}` };
  if (b.ok === false) return { status: 'failed', reason: b.error || raw || 'مرفوضة' };
  if (raw === 'CLEARED') return { status: 'cleared' };
  if (raw === 'REPORTED') return { status: 'reported' };
  return { status: 'failed', reason: b.error || raw || 'لم تؤكد البوابة قبول الفاتورة' };
}
