/**
 * WhatsApp Automation Engine — Dual Mode:
 * 1. Zero-setup instant `wa.me` links (works on desktop, iPad, mobile immediately)
 * 2. Self-hosted Evolution API (`evolution-foundation/evolution-api`) or WAHA (`devlikeapro/waha`)
 *    proxied securely through Cloudflare Pages Function `/api/whatsapp` for automatic background dispatch.
 */
import type { CurrencyCode } from '../contracts/constants';
import type { Customer, KdsTicket, Order, Tenant, WhatsAppAutomationConfig } from '../contracts/types';
import { isAppOrder } from './channels';
import type { CustomerBalanceSummary } from './creditLedger';
import { getOrderCreditPortion } from './creditLedger';
import { normalizePhoneForWhatsApp } from './formatters';
import { formatAmountNumber, formatMoney, getCurrencyInfo, roundMoney } from './mathEngine';

export function getDefaultWhatsAppConfig(): WhatsAppAutomationConfig {
  return {
    provider: 'wa_me',
    baseUrl: '',
    instanceName: 'default',
    apiKey: '',
    autoSendInvoice: false,
    autoSendReadyAlert: false,
    invoiceHeader: 'شكراً لتعاملكم معنا!',
    creditReminderFooter: 'نأمل المبادرة بالسداد أو إرسال إيصال التحويل، ولكم جزيل الشكر.',
  };
}

export function getTenantWhatsAppConfig(tenant: Tenant | null | undefined): WhatsAppAutomationConfig {
  const defaults = getDefaultWhatsAppConfig();
  const raw = tenant?.whatsapp_config;
  if (!raw || typeof raw !== 'object') return defaults;
  return {
    provider:
      raw.provider === 'evolution_api' || raw.provider === 'waha' ? raw.provider : 'wa_me',
    baseUrl: typeof raw.baseUrl === 'string' ? raw.baseUrl.trim() : '',
    instanceName: typeof raw.instanceName === 'string' && raw.instanceName.trim() ? raw.instanceName.trim() : 'default',
    apiKey: typeof raw.apiKey === 'string' ? raw.apiKey.trim() : '',
    autoSendInvoice: Boolean(raw.autoSendInvoice),
    autoSendReadyAlert: Boolean(raw.autoSendReadyAlert),
    invoiceHeader: typeof raw.invoiceHeader === 'string' ? raw.invoiceHeader : defaults.invoiceHeader,
    creditReminderFooter:
      typeof raw.creditReminderFooter === 'string'
        ? raw.creditReminderFooter
        : defaults.creditReminderFooter,
  };
}

export function buildInvoiceWhatsAppMessage(order: Order, tenant: Tenant): string {
  const cfg = getTenantWhatsAppConfig(tenant);
  const dec = getCurrencyInfo(tenant.currency_code).decimals;
  const fmt = (n: number) => formatMoney(n, tenant.currency_code, tenant.currency_symbol);
  const itemsText = (order.items || [])
    .map((i) => {
      const qtyTxt = Number.isInteger(i.qty) ? `${i.qty}×` : `${Number(i.qty.toFixed(3))} كجم ×`;
      return `• ${i.name_ar} (${qtyTxt}) — ${formatAmountNumber(roundMoney(i.unit_price * i.qty, dec), tenant.currency_code)} ${tenant.currency_symbol}`;
    })
    .join('\n');

  const lines = [
    `*${tenant.name_ar}*`,
    ...(cfg.invoiceHeader ? [cfg.invoiceHeader] : []),
    `🧾 فاتورة #${order.invoice_number}${order.pricing_tier === 'wholesale' ? ' (جملة)' : ''}`,
    '━━━━━━━━━━━━',
    itemsText,
    '━━━━━━━━━━━━',
    ...(order.discount_amount > 0 ? [`الخصم: -${fmt(order.discount_amount)}`] : []),
    `الضريبة: ${fmt(order.vat_amount)}`,
    `*الإجمالي: ${fmt(order.total)}*`,
  ];

  if (order.payment_method === 'credit') {
    const creditDue = getOrderCreditPortion(order, dec);
    lines.push(`📋 طريقة الدفع: *آجل (على الحساب)*`);
    lines.push(`المتبقي آجل: *${fmt(creditDue)}*`);
    if (order.due_date) {
      lines.push(`📅 تاريخ الاستحقاق: ${order.due_date}`);
    }
  } else {
    const payLabel =
      order.payment_method === 'cash'
        ? 'نقدي'
        : order.payment_method === 'card'
          ? isAppOrder(order)
            ? `عن طريق ${order.sale_info?.channel_name || 'التطبيق'}`
            : 'شبكة / مدى'
          : 'دفع مقسّم';
    lines.push(`طريقة الدفع: ${payLabel}`);
  }

  if (tenant.footer_note) {
    lines.push('', tenant.footer_note);
  }
  return lines.join('\n');
}

export function buildCreditReminderMessage(
  customer: Customer,
  summary: CustomerBalanceSummary,
  tenant: Tenant
): string {
  const cfg = getTenantWhatsAppConfig(tenant);
  const fmt = (n: number) => formatMoney(n, tenant.currency_code, tenant.currency_symbol);

  const lines = [
    `السلام عليكم *${customer.name}*،`,
    `تحية طيبة من *${tenant.name_ar}* 🌿`,
    '',
    `📋 *تذكير بكشف حساب الآجل:*`,
    `• إجمالي فواتير الآجل (${summary.creditOrdersCount}): ${fmt(summary.totalCreditInvoiced)}`,
    ...(summary.openingBalance > 0 ? [`• رصيد افتتاحي: ${fmt(summary.openingBalance)}`] : []),
    `• إجمالي التحصيلات والمرتجعات: ${fmt(summary.totalCollected + summary.totalCreditReturns)}`,
    `• *الرصيد المستحق حالياً:* *${fmt(summary.currentBalance)}*`,
    ...(summary.overdueAmount > 0
      ? [
          `• ⚠️ *المبلغ المتأخر عن الاستحقاق:* *${fmt(summary.overdueAmount)}* (${summary.overdueInvoicesCount} فاتورة متأخرة)`,
        ]
      : []),
    ...(summary.creditLimit > 0 ? [`• الحد الائتماني المعتمد: ${fmt(summary.creditLimit)}`] : []),
    '',
    cfg.creditReminderFooter || 'نأمل المبادرة بالسداد أو إرسال إيصال التحويل، ولكم جزيل الشكر.',
    ...(tenant.phone ? [`📞 للتواصل: ${tenant.phone}`] : []),
  ];
  return lines.join('\n');
}

export function buildOrderReadyWhatsAppMessage(
  ticket: Pick<KdsTicket, 'invoice_number' | 'pager_number' | 'table_number' | 'order_type'>,
  tenant: Tenant
): string {
  const lines = [
    `✨ *طلبك جاهز للاستلام الآن!*`,
    `*${tenant.name_ar}*`,
    `🧾 فاتورة #${ticket.invoice_number}${ticket.pager_number ? ` • رقم النداء: *${ticket.pager_number}*` : ''}`,
    ticket.order_type === 'dine_in' && ticket.table_number
      ? `🍽️ طاولة ${ticket.table_number}`
      : '🛍️ تفضّل بالاستلام من الكاشير — بالعافية!',
  ];
  return lines.join('\n');
}

export interface SendWhatsAppResult {
  ok: boolean;
  via: 'evolution_api' | 'waha' | 'wa_me';
  error?: string;
  fallbackUrl?: string;
}

export function buildWaMeUrl(phone: string, text: string, currencyCode: CurrencyCode = 'SAR'): string {
  const normalized = normalizePhoneForWhatsApp(phone, currencyCode);
  return normalized
    ? `https://wa.me/${normalized}?text=${encodeURIComponent(text)}`
    : `https://wa.me/?text=${encodeURIComponent(text)}`;
}

/**
 * Dispatches a WhatsApp message using the tenant's configured automation provider.
 * - `evolution_api` / `waha`: sends via server-side Cloudflare Function `/api/whatsapp` (no CORS issues, silent automation).
 * - `wa_me` (or missing API URL): opens prefilled `wa.me` chat directly in a new tab.
 */
export async function sendWhatsAppMessage(params: {
  phone: string;
  text: string;
  tenant: Tenant;
  configOverride?: WhatsAppAutomationConfig;
  allowFallbackToWaMe?: boolean;
}): Promise<SendWhatsAppResult> {
  const cfg = params.configOverride ?? getTenantWhatsAppConfig(params.tenant);
  const normalizedPhone = normalizePhoneForWhatsApp(params.phone, params.tenant.currency_code);
  const waUrl = buildWaMeUrl(params.phone, params.text, params.tenant.currency_code);

  if (cfg.provider !== 'wa_me' && cfg.baseUrl && normalizedPhone) {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 12_000);
      let res: Response;
      try {
        res = await fetch('/api/whatsapp', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            provider: cfg.provider,
            baseUrl: cfg.baseUrl,
            instanceName: cfg.instanceName || 'default',
            apiKey: cfg.apiKey,
            phone: normalizedPhone,
            text: params.text,
          }),
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timeoutId);
      }

      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (res.ok && data.ok) {
        return { ok: true, via: cfg.provider };
      }

      if (params.allowFallbackToWaMe && typeof window !== 'undefined') {
        window.open(waUrl, '_blank', 'noopener,noreferrer');
        return {
          ok: true,
          via: 'wa_me',
          error: data.error || `تعذر الإرسال الآلي (${res.status}) — تم الفتح عبر wa.me`,
          fallbackUrl: waUrl,
        };
      }
      return {
        ok: false,
        via: cfg.provider,
        error: data.error || `فشل إرسال رسالة واتساب (${res.status})`,
        fallbackUrl: waUrl,
      };
    } catch (err) {
      const msg =
        err instanceof Error && err.name === 'AbortError'
          ? 'انتهت مهلة الاتصال بخادم واتساب (12 ثانية).'
          : err instanceof Error
            ? err.message
            : 'تعذر الوصول لخادم أتمتة واتساب';
      if (params.allowFallbackToWaMe && typeof window !== 'undefined') {
        window.open(waUrl, '_blank', 'noopener,noreferrer');
        return { ok: true, via: 'wa_me', error: `${msg} — تم الفتح عبر wa.me`, fallbackUrl: waUrl };
      }
      return { ok: false, via: cfg.provider, error: msg, fallbackUrl: waUrl };
    }
  }

  if (typeof window !== 'undefined') {
    window.open(waUrl, '_blank', 'noopener,noreferrer');
  }
  return { ok: true, via: 'wa_me', fallbackUrl: waUrl };
}
