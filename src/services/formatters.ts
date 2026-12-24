import { ZATCA_GENESIS_PIH, type CurrencyCode } from '../contracts/constants';
import type {
  Order,
  OrderItem,
  Product,
  ProductModifier,
  ProductRemoval,
  Shift,
  ShiftSnapshot,
  Tenant,
} from '../contracts/types';
import { smartTranslateFoodPhraseEn } from './bilingual';
import { formatAmountNumber, formatMoney, getCurrencyInfo, roundMoney } from './mathEngine';

export function formatDateTime(isoOrMs: string | number | null | undefined): string {
  if (!isoOrMs) return '--';
  const d = new Date(isoOrMs);
  if (Number.isNaN(d.getTime())) return '--';
  return d.toLocaleString('ar-SA', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatTimeShort(isoOrMs: string | number | null | undefined): string {
  if (!isoOrMs) return '--';
  const d = new Date(isoOrMs);
  if (Number.isNaN(d.getTime())) return '--';
  return d.toLocaleTimeString('ar-SA', {
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function toLocalDateIso(dateOrIso?: Date | string | number | null): string {
  const d =
    dateOrIso === undefined || dateOrIso === null
      ? new Date()
      : dateOrIso instanceof Date
      ? dateOrIso
      : new Date(dateOrIso);
  if (Number.isNaN(d.getTime())) {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  }
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const dayKeyCache = new Map<string, string>();

/** Local calendar day of a stored date. Reports ask for the same invoices many times, so answers are kept. */
export function localDayKey(value: string | null | undefined): string {
  const s = String(value || '').trim();
  if (!s || /^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const known = dayKeyCache.get(s);
  if (known !== undefined) return known;
  const d = new Date(s);
  const key = Number.isNaN(d.getTime()) ? s.slice(0, 10) : toLocalDateIso(d);
  if (dayKeyCache.size >= 50_000) dayKeyCache.clear();
  dayKeyCache.set(s, key);
  return key;
}

export function normalizePhoneKey(phone: string): string {
  const translated = String(phone || '').replace(/[٠-٩۰-۹]/g, (ch) => {
    const code = ch.charCodeAt(0);
    if (code >= 0x0660 && code <= 0x0669) return String(code - 0x0660);
    if (code >= 0x06f0 && code <= 0x06f9) return String(code - 0x06f0);
    return ch;
  });
  let digits = translated.replace(/[^0-9]/g, '');
  if (digits.startsWith('00') && digits.length > 9) {
    digits = digits.slice(2);
  }
  if ((digits.startsWith('966') || digits.startsWith('971') || digits.startsWith('962')) && digits.length >= 12) {
    const nat = digits.slice(3).replace(/^0+/, '');
    if (nat) return '0' + nat;
  }
  if (digits.startsWith('20') && (digits.length === 12 || digits.length === 13)) {
    const nat = digits.slice(2).replace(/^0+/, '');
    if (nat) return '0' + nat;
  }
  return digits;
}

/**
 * Safely opens an external URL (e.g. WhatsApp) in a new tab without hijacking the active POS tab.
 * Note: window.open(..., '_blank', 'noopener,noreferrer') ALWAYS returns null per HTML spec,
 * so checking `if (!opened) window.location.assign(url)` would always navigate away from the app!
 */
export function openExternalLinkSafely(url: string): void {
  if (!/^https?:\/\//i.test(url)) return;
  try {
    if (typeof document !== 'undefined') {
      const a = document.createElement('a');
      a.href = url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      return;
    }
    window.open(url, '_blank', 'noopener,noreferrer');
  } catch {
    // Ignore restricted environments
  }
}

export function normalizePhoneForWhatsApp(rawPhone: string, currencyCode: CurrencyCode = 'SAR'): string {
  const translated = String(rawPhone || '').replace(/[٠-٩۰-۹]/g, (ch) => {
    const code = ch.charCodeAt(0);
    if (code >= 0x0660 && code <= 0x0669) return String(code - 0x0660);
    if (code >= 0x06f0 && code <= 0x06f9) return String(code - 0x06f0);
    return ch;
  });
  let digits = translated.replace(/[^0-9]/g, '');
  if (!digits) return '';
  if (digits.startsWith('00')) digits = digits.slice(2);
  if (digits.startsWith('0') && digits.length >= 9 && digits.length <= 11) {
    const ccMap: Record<string, string> = {
      SA: '966',
      AE: '971',
      KW: '965',
      QA: '974',
      BH: '973',
      OM: '968',
      EG: '20',
      JO: '962',
      SY: '963',
      IQ: '964',
    };
    const info = getCurrencyInfo(currencyCode);
    const cc = ccMap[info.countryCode] || '966';
    return cc + digits.slice(1);
  }
  return digits;
}

export function buildCustomizedOrderItem(
  product: Pick<Product, 'id' | 'name_ar' | 'name_en' | 'emoji' | 'price' | 'cost'>,
  selectedModifiers: ProductModifier[] = [],
  selectedRemovals: ProductRemoval[] = [],
  itemNote = '',
  qty = 1,
  decimals = 3
): OrderItem {
  const cleanNote = String(itemNote || '').trim();
  const modIds = selectedModifiers.map((m) => m.id).sort().join(',');
  const remIds = selectedRemovals.map((r) => r.id).sort().join(',');
  const cart_key =
    modIds || remIds || cleanNote
      ? `${product.id}__m:${modIds}__r:${remIds}__n:${encodeURIComponent(cleanNote)}`
      : product.id;

  const modPrice = selectedModifiers.reduce((s, m) => s + (Number(m.price) || 0), 0);
  const modCost = selectedModifiers.reduce((s, m) => s + (Number(m.cost) || 0), 0);

  const parsedQty = Number(qty);
  const safeQty =
    Number.isFinite(parsedQty) && parsedQty > 0
      ? Math.min(9999, Math.max(0.001, Number(parsedQty.toFixed(3))))
      : 1;

  return {
    cart_key,
    product_id: product.id,
    name_ar: product.name_ar,
    name_en: product.name_en || smartTranslateFoodPhraseEn(product.name_ar) || product.name_ar,
    emoji: product.emoji || '🍽️',
    qty: safeQty,
    unit_price: roundMoney((Number(product.price) || 0) + modPrice, decimals),
    unit_cost: roundMoney((Number(product.cost) || 0) + modCost, decimals),
    modifiers: selectedModifiers,
    removals: selectedRemovals,
    item_note: cleanNote,
  };
}

export function exportCsvFile(
  filename: string,
  headers: string[],
  rows: Array<Array<string | number | null | undefined>>
): void {
  const csvCell = (val: string | number | null | undefined) => {
    let str = String(val ?? '');
    // Neutralize Excel/Calc CSV formula injection (DDE) while preserving plain signed numbers
    if (/^[\s\r\n]*[=+\-@\t\r]/.test(str) && !/^-?\d+(\.\d+)?$/.test(str.trim())) {
      str = `'${str}`;
    }
    return `"${str.replace(/"/g, '""')}"`;
  };
  const csvContent =
    '\uFEFF' + [headers.map(csvCell).join(','), ...rows.map((r) => r.map(csvCell).join(','))].join('\n');
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export function triggerElementPrint(
  elementId: string,
  widthClass: 'print-thermal-80' | 'print-thermal-58' | 'print-a4' = 'print-thermal-80'
): void {
  const target = document.getElementById(elementId);
  if (!target) {
    window.print();
    return;
  }

  // Create detached print container at document.body level so <dialog> top-layer never clips print output
  const clone = target.cloneNode(true) as HTMLElement;
  // Strip duplicated id attributes inside cloned print subtree so live DOM lookups stay unique
  clone.removeAttribute('id');
  clone.querySelectorAll('[id]').forEach((el) => el.removeAttribute('id'));

  // Preserve drawn pixels on any <canvas> elements (cloneNode copies attributes only, not bitmaps)
  const srcCanvases = target.querySelectorAll('canvas');
  const dstCanvases = clone.querySelectorAll('canvas');
  srcCanvases.forEach((srcCanvas, idx) => {
    const dstCanvas = dstCanvases[idx];
    if (!dstCanvas || srcCanvas.width === 0 || srcCanvas.height === 0) return;
    dstCanvas.width = srcCanvas.width;
    dstCanvas.height = srcCanvas.height;
    const ctx = dstCanvas.getContext('2d');
    if (ctx) {
      try {
        ctx.drawImage(srcCanvas, 0, 0);
      } catch {
        // Ignore tainted canvas errors
      }
    }
  });

  // Remove any lingering prior print wrappers
  document.querySelectorAll('.print-area-active').forEach((el) => el.remove());

  const wrapper = document.createElement('div');
  wrapper.className = `print-area-active ${widthClass}`;
  wrapper.appendChild(clone);
  document.body.appendChild(wrapper);

  let cleaned = false;
  let fallbackTimer: number | null = null;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    if (fallbackTimer !== null) {
      window.clearTimeout(fallbackTimer);
      fallbackTimer = null;
    }
    wrapper.remove();
  };

  window.addEventListener('afterprint', cleanup, { once: true });
  window.print();
  // Generous 60s fallback so slow mobile print preview dialogs never print a blank page
  fallbackTimer = window.setTimeout(cleanup, 60_000);
}

export function shareOrderWhatsApp(
  order: Order,
  tenant: Pick<Tenant, 'name_ar' | 'currency_code' | 'currency_symbol' | 'footer_note'>
): void {
  const dec = getCurrencyInfo(tenant.currency_code).decimals;
  const fmt = (v: number) => formatMoney(v, tenant.currency_code, tenant.currency_symbol);
  const lines = [
    `🧾 *فاتورة ${tenant.name_ar}*`,
    `رقم الفاتورة: #${order.invoice_number}` + (order.pager_number ? ` • بيجر: ${order.pager_number}` : ''),
    order.customer_name ? `العميل: ${order.customer_name}` : '',
    '----------------',
    ...(order.items || []).map((i) => `• ${i.name_ar} ×${i.qty} = ${fmt(roundMoney(i.unit_price * i.qty, dec))}`),
    '----------------',
    order.discount_amount > 0 ? `الخصم: -${fmt(order.discount_amount)}` : '',
    `الضريبة: ${fmt(order.vat_amount)}`,
    `*الإجمالي النهائي: ${fmt(order.total)}*`,
    order.payment_method === 'credit'
      ? `📋 طريقة الدفع: آجل${
          (Number(order.cash_paid) || 0) + (Number(order.card_paid) || 0) > 0
            ? ` (دُفع مقدماً ${fmt(roundMoney((Number(order.cash_paid) || 0) + (Number(order.card_paid) || 0), dec))})`
            : ''
        }`
      : '',
    order.payment_method === 'credit'
      ? `*المتبقي بالآجل: ${fmt(
          typeof order.credit_amount === 'number'
            ? order.credit_amount
            : roundMoney(
                Math.max(0, order.total - (Number(order.cash_paid) || 0) - (Number(order.card_paid) || 0)),
                dec
              )
        )}*`
      : '',
    order.payment_method === 'credit' && order.due_date ? `📅 تاريخ الاستحقاق: ${order.due_date}` : '',
    '',
    tenant.footer_note || 'شكراً لزيارتكم!',
  ].filter(Boolean);

  const waPhone = normalizePhoneForWhatsApp(order.customer_phone, tenant.currency_code);
  const url = waPhone
    ? `https://wa.me/${waPhone}?text=${encodeURIComponent(lines.join('\n'))}`
    : `https://wa.me/?text=${encodeURIComponent(lines.join('\n'))}`;
  openExternalLinkSafely(url);
}

export function shareZReportWhatsApp(
  shift: Shift,
  metrics: ShiftSnapshot,
  tenant: Pick<Tenant, 'name_ar' | 'currency_code' | 'currency_symbol'>
): void {
  const dec = getCurrencyInfo(tenant.currency_code).decimals;
  const zeroTol = dec >= 3 ? 0.001 : 0.01;
  const fmt = (v: number) => formatMoney(v, tenant.currency_code, tenant.currency_symbol);
  const diff = shift.variance ?? 0;
  const diffText =
    shift.status !== 'closed'
      ? 'الوردية ما زالت مفتوحة'
      : Math.abs(diff) < zeroTol
      ? `مطابق تماماً (${(0).toFixed(dec)}) ✅`
      : diff < 0
      ? `عجز نقدي: ${fmt(diff)} ⚠️`
      : `زيادة نقدية: +${fmt(diff)} ℹ️`;

  const lines = [
    `📊 *تقرير إغلاق الوردية (Z-Report)*`,
    `المنشأة: ${tenant.name_ar}`,
    `رقم الوردية: ${shift.shift_number}`,
    `الكاشير: ${shift.opened_by_name}` + (shift.closed_by_name ? ` • الإغلاق: ${shift.closed_by_name}` : ''),
    '----------------',
    `🧾 عدد الفواتير: ${metrics.orders_count}`,
    `💵 مبيعات نقدية: ${fmt(metrics.cash_sales)}`,
    `💳 مبيعات شبكة/مدى: ${fmt(metrics.card_sales)}`,
    (metrics.app_sales || 0) > 0 ? `📲 منها تطبيقات التوصيل: ${fmt(metrics.app_sales || 0)}` : '',
    (metrics.credit_sales || 0) > 0 ? `📋 مبيعات آجل (ذمم): ${fmt(metrics.credit_sales || 0)}` : '',
    metrics.total_discounts > 0 ? `🏷️ الخصومات: ${fmt(metrics.total_discounts)}` : '',
    metrics.cash_refunds + metrics.card_refunds + (metrics.credit_refunds || 0) > 0
      ? `↩️ المرتجعات (${metrics.returns_count}): -${fmt(metrics.cash_refunds + metrics.card_refunds + (metrics.credit_refunds || 0))}`
      : '',
    `🏛️ صافي الضريبة: ${fmt(metrics.total_vat_collected)}`,
    `*💰 صافي مبيعات الوردية: ${fmt(metrics.net_sales_with_vat)}*`,
    '----------------',
    `العهدة الافتتاحية: ${fmt(metrics.opening_cash)}`,
    metrics.total_cash_in > 0 ? `+ إيداعات: ${fmt(metrics.total_cash_in)}` : '',
    (metrics.credit_cash_collections || 0) > 0
      ? `+ تحصيلات آجل نقدية: ${fmt(metrics.credit_cash_collections || 0)}`
      : '',
    metrics.total_cash_out > 0 ? `- مسحوبات: ${fmt(metrics.total_cash_out)}` : '',
    `النقد المتوقع بالدرج: ${fmt(metrics.expected_cash)}`,
    (metrics.credit_card_collections || 0) > 0
      ? `تحصيلات آجل (شبكة/تحويل): ${fmt(metrics.credit_card_collections || 0)}`
      : '',
    shift.status === 'closed' && shift.actual_cash !== null
      ? `الجرد الفعلي: ${fmt(shift.actual_cash)}`
      : '',
    `المطابقة: ${diffText}`,
    shift.notes ? `ملاحظة: ${shift.notes}` : '',
  ].filter(Boolean);

  const url = `https://wa.me/?text=${encodeURIComponent(lines.join('\n'))}`;
  openExternalLinkSafely(url);
}

export function getCustomerLoyaltyTier(points: number): {
  label: string;
  badgeClass: string;
} {
  if (points >= 200) {
    return {
      label: '🥇 VIP ذهبي',
      badgeClass: 'bg-amber-100 text-amber-800 border border-amber-300',
    };
  }
  if (points >= 50) {
    return {
      label: '🥈 عميل مميز',
      badgeClass: 'bg-emerald-50 text-emerald-700 border border-emerald-200',
    };
  }
  return {
    label: '🏅 عضو',
    badgeClass: 'bg-stoneBg text-gray-600 border border-gray-200',
  };
}

export function buildSequentialNumber(prefix: string, existingNumbers: string[], base = 1001): string {
  let maxNum = base - 1;
  for (const numStr of existingNumbers) {
    const match = String(numStr || '').match(/(\d+)$/);
    if (match) {
      const n = Number(match[1]);
      if (Number.isFinite(n) && n > maxNum) maxNum = n;
    }
  }
  return `${prefix}${maxNum + 1}`;
}

export function buildNextPagerNumber(existingPagers: string[]): string {
  // Check the most recent numeric pager first so wraparound from 999 -> 101 works cleanly
  const firstNumeric = existingPagers
    .map((p) => Number(String(p || '').replace(/[^0-9]/g, '')))
    .find((n) => Number.isFinite(n) && n >= 100 && n <= 999);
  if (firstNumeric !== undefined) {
    return String(firstNumeric >= 999 ? 101 : firstNumeric + 1);
  }
  return '101';
}

export function buildShiftZatcaGenesis(pih?: string | null): string {
  return pih && pih.trim() ? pih : ZATCA_GENESIS_PIH;
}

export { formatAmountNumber };
