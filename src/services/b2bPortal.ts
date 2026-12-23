/**
 * B2B Wholesale Customer Ordering Portal Service (/b2b/:slug)
 * - Public info endpoint exposes ONLY workshop branding (ZERO prices hidden from public!)
 * - Authenticated wholesale shops see their exact negotiated custom prices, credit balance & past orders
 * - Submitted orders land directly in `pre_orders` (feeding Daily Production Forecast & Delivery Routes!)
 * - Supports both live Supabase RPCs and seamless local Dexie fallback for Interactive Demo / offline mode.
 */
import type { VatMode } from '../contracts/constants';
import type { PreOrder, PreOrderItem, Tenant } from '../contracts/types';
import { resolveCustomerProductPrice } from './b2bDistribution';
import { addDaysIso, computeCustomerBalanceSummary } from './creditLedger';
import { generateUuidV4 } from './crypto';
import { buildSequentialNumber, normalizePhoneKey, toLocalDateIso } from './formatters';
import { calculateTaxBreakdown, formatMoney, getCurrencyInfo, roundMoney } from './mathEngine';
import { isOfflineLanMode } from './offlineLanFlag';

export interface B2bPortalBranch {
  id: string;
  name: string;
  address: string;
  phone: string;
}

export interface B2bPortalTenantInfo {
  id: string;
  slug: string;
  name_ar: string;
  name_en: string;
  logo_url: string;
  logo_emoji: string;
  primary_color: string;
  accent_color: string;
  phone: string;
  address: string;
  currency_code: Tenant['currency_code'];
  currency_symbol: string;
  vat_mode: VatMode;
  vat_rate: number;
  subscription_status: string;
}

export interface B2bPortalCategory {
  id: string;
  name_ar: string;
  name_en: string;
  emoji: string;
  sort_order: number;
}

export interface B2bPortalProduct {
  id: string;
  category_id: string;
  name_ar: string;
  name_en: string;
  description_ar: string;
  emoji: string;
  image_url: string;
  retail_price: number;
  unit_price: number;
  price_source: 'custom' | 'wholesale' | 'retail';
}

export interface B2bPortalCustomerProfile {
  id: string;
  name: string;
  phone: string;
  customer_type: 'retail' | 'wholesale';
  credit_enabled: boolean;
  credit_limit: number;
  payment_terms_days: number;
  current_balance: number;
  overdue_amount: number;
  available_credit: number;
}

export interface B2bPortalRecentOrder {
  id: string;
  order_number: string;
  delivery_date: string;
  delivery_time: string;
  fulfillment_type: 'pickup' | 'delivery';
  status: PreOrder['status'];
  total_amount: number;
  items: PreOrderItem[];
  notes: string;
  created_at: string;
}

export interface B2bPortalAuthResponse {
  ok: boolean;
  code?: string;
  pin_required?: boolean;
  customer_name?: string;
  error?: string;
  customer?: B2bPortalCustomerProfile;
  categories?: B2bPortalCategory[];
  products?: B2bPortalProduct[];
  recent_orders?: B2bPortalRecentOrder[];
}

export interface B2bPortalSubmitOrderResult {
  ok: boolean;
  id?: string;
  order_number?: string;
  total_amount?: number;
  delivery_date?: string;
  delivery_time?: string;
  items?: PreOrderItem[];
  error?: string;
}

const RUNTIME_CFG_KEY = 'nuzum_runtime_supabase_cfg_v1';
const DEMO_SLUGS = new Set(['alasalah', 'rashfa', 'demo-alasalah', 'demo-rashfa']);

function getPublicSupabaseConfig(): { url: string; anonKey: string } | null {
  try {
    const raw = localStorage.getItem(RUNTIME_CFG_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { url?: string; anonKey?: string };
      if (parsed.url?.trim() && parsed.anonKey?.trim()) {
        return { url: parsed.url.trim().replace(/\/+$/, ''), anonKey: parsed.anonKey.trim() };
      }
    }
  } catch {
    // Ignore storage read failure
  }
  const envUrl = String(import.meta.env.VITE_SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const envKey = String(
    import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || import.meta.env.VITE_SUPABASE_ANON_KEY || ''
  ).trim();
  if (envUrl && envKey) return { url: envUrl, anonKey: envKey };
  return null;
}

function buildRestHeaders(anonKey: string): Record<string, string> {
  const h: Record<string, string> = {
    'Content-Type': 'application/json',
    apikey: anonKey,
  };
  if (!anonKey.startsWith('sb_publishable_')) {
    h.Authorization = `Bearer ${anonKey}`;
  }
  return h;
}

export function normalizeB2bPhone(raw: string): string {
  let digits = normalizePhoneKey(raw);
  if (digits.startsWith('009665') && digits.length === 14) digits = `0${digits.slice(5)}`;
  else if (digits.startsWith('9665') && digits.length === 12) digits = `0${digits.slice(3)}`;
  else if (digits.startsWith('5') && digits.length === 9) digits = `0${digits}`;
  return digits;
}

export function buildB2bPortalUrl(tenantSlug: string): string {
  const origin =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'https://halawa-51w.pages.dev';
  return `${origin}/b2b/${encodeURIComponent(tenantSlug)}`;
}

export function buildB2bPortalInviteWhatsAppText(params: {
  customerName: string;
  customerPhone: string;
  portalPin?: string;
  tenantName: string;
  portalUrl: string;
}): string {
  return [
    `السلام عليكم *${params.customerName}* 🌿`,
    `يسعدنا في *${params.tenantName}* تفعيل حسابكم على *بوابة طلبات عملاء الجملة* الخاصة بكم:`,
    '',
    `🔗 رابط البوابة: ${params.portalUrl}`,
    `📱 رقم الدخول (جوالكم المسجّل): *${params.customerPhone}*`,
    ...(params.portalPin ? [`🔐 رمز الدخول السري: *${params.portalPin}*`] : []),
    '',
    'من خلال البوابة يمكنكم:',
    '• الاطلاع على أسعاركم الخاصة المتفق عليها (مخفية عن العامة)',
    '• متابعة رصيدكم الآجل والحد الائتماني المتاح',
    '• إرسال طلبيتكم الصباحية أو تكرار آخر طلبية بضغطة زر لتجهيزها مباشرة في المعمل 🧁',
  ].join('\n');
}

export function buildB2bOrderConfirmationWhatsAppText(params: {
  tenant: B2bPortalTenantInfo;
  customerName: string;
  orderNumber: string;
  deliveryDate: string;
  deliveryTime: string;
  fulfillmentType: 'pickup' | 'delivery';
  items: PreOrderItem[];
  totalAmount: number;
  notes?: string;
}): string {
  const fmt = (n: number) =>
    formatMoney(n, params.tenant.currency_code, params.tenant.currency_symbol);
  return [
    `🏪 *طلبية جملة جديدة من بوابة المحلات*`,
    `رقم الطلبية: *${params.orderNumber}*`,
    `المحل: *${params.customerName}*`,
    `الموعد: *${params.deliveryDate}* الساعة *${params.deliveryTime}* (${params.fulfillmentType === 'delivery' ? 'توصيل للمحل' : 'استلام من المعمل'})`,
    '━━━━━━━━━━━━',
    ...params.items.map(
      (it) => `• ${it.name_ar} (${it.qty} ${it.unit}) = ${fmt(it.line_total)}`
    ),
    '━━━━━━━━━━━━',
    `*الإجمالي: ${fmt(params.totalAmount)}*`,
    ...(params.notes ? [`ملاحظات: ${params.notes}`] : []),
  ].join('\n');
}

/**
 * Step 1: Fetch public workshop branding ONLY (no prices exposed before authentication).
 */
export async function fetchB2bPortalTenantInfo(
  slug: string
): Promise<{ tenant: B2bPortalTenantInfo; branches: B2bPortalBranch[]; isLocalDemo: boolean } | null> {
  const cleanSlug = slug.trim().toLowerCase();
  const cfg = getPublicSupabaseConfig();
  const tryCloud =
    Boolean(cfg) &&
    !isOfflineLanMode() &&
    !(typeof navigator !== 'undefined' && navigator.onLine === false) &&
    !DEMO_SLUGS.has(cleanSlug);

  if (tryCloud && cfg) {
    try {
      const res = await fetch(`${cfg.url}/rest/v1/rpc/get_b2b_portal_tenant_info`, {
        method: 'POST',
        headers: buildRestHeaders(cfg.anonKey),
        body: JSON.stringify({ p_slug: cleanSlug }),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          tenant?: B2bPortalTenantInfo;
          branches?: B2bPortalBranch[];
        } | null;
        if (data?.tenant) {
          return { tenant: data.tenant, branches: data.branches || [], isLocalDemo: false };
        }
      }
    } catch {
      // Fall through to local Dexie lookup
    }
  }

  // Local Dexie fallback (Interactive Demo or Offline Mode)
  const { db, seedInitialDemoDataIfEmpty } = await import('../db/dexie');
  await seedInitialDemoDataIfEmpty();
  const allTenants = await db.tenants.toArray();
  const tenant = allTenants.find((t) => t.slug.toLowerCase() === cleanSlug);
  if (!tenant) return null;

  const branches = (await db.branches.where('tenant_id').equals(tenant.id).toArray())
    .filter((b) => b.active)
    .map((b) => ({ id: b.id, name: b.name, address: b.address, phone: b.phone }));

  const today = toLocalDateIso();
  const effectiveStatus =
    tenant.subscription_status === 'suspended'
      ? 'suspended'
      : tenant.subscription_status === 'expired' || tenant.expires_at < today
        ? 'expired'
        : tenant.subscription_status;

  return {
    tenant: {
      id: tenant.id,
      slug: tenant.slug,
      name_ar: tenant.name_ar,
      name_en: tenant.name_en,
      logo_url: tenant.logo_url,
      logo_emoji: tenant.logo_emoji,
      primary_color: tenant.primary_color,
      accent_color: tenant.accent_color,
      phone: tenant.phone,
      address: tenant.address,
      currency_code: tenant.currency_code,
      currency_symbol: tenant.currency_symbol,
      vat_mode: tenant.vat_mode,
      vat_rate: tenant.vat_rate,
      subscription_status: effectiveStatus,
    },
    branches,
    isLocalDemo: true,
  };
}

/**
 * Step 2: Authenticate a registered B2B wholesale customer by phone (+ optional PIN)
 * and return their personalized custom-priced catalog, live credit balance & recent orders.
 */
export async function authenticateB2bPortalCustomer(params: {
  slug: string;
  phone: string;
  pin?: string;
}): Promise<B2bPortalAuthResponse> {
  const cleanSlug = params.slug.trim().toLowerCase();
  const normPhone = normalizeB2bPhone(params.phone);
  const cleanPin = normalizePhoneKey(params.pin || '');

  if (normPhone.length < 7) {
    return { ok: false, code: 'INVALID_PHONE', error: 'يرجى إدخال رقم جوال صحيح.' };
  }

  const cfg = getPublicSupabaseConfig();
  const tryCloud =
    Boolean(cfg) &&
    !isOfflineLanMode() &&
    !(typeof navigator !== 'undefined' && navigator.onLine === false) &&
    !DEMO_SLUGS.has(cleanSlug);

  if (tryCloud && cfg) {
    try {
      const res = await fetch(`${cfg.url}/rest/v1/rpc/authenticate_b2b_portal_customer`, {
        method: 'POST',
        headers: buildRestHeaders(cfg.anonKey),
        body: JSON.stringify({
          p_slug: cleanSlug,
          p_phone: normPhone,
          p_pin: cleanPin,
        }),
      });
      const data = (await res.json()) as B2bPortalAuthResponse;
      if (res.ok && data) return data;
    } catch {
      // Fall back to local Dexie if offline/demo
    }
  }

  // Local Dexie fallback (Interactive Demo / tests)
  const { db, seedInitialDemoDataIfEmpty } = await import('../db/dexie');
  await seedInitialDemoDataIfEmpty();
  const allTenants = await db.tenants.toArray();
  const tenant = allTenants.find((t) => t.slug.toLowerCase() === cleanSlug);
  if (!tenant) {
    return { ok: false, code: 'TENANT_NOT_FOUND', error: 'المعمل غير موجود.' };
  }

  const customers = await db.customers.where('tenant_id').equals(tenant.id).toArray();
  const cust = customers.find(
    (c) =>
      (c.customer_type === 'wholesale' || c.credit_enabled) &&
      normalizeB2bPhone(c.phone) === normPhone
  );
  if (!cust) {
    return {
      ok: false,
      code: 'CUSTOMER_NOT_FOUND',
      error: 'رقم الجوال غير مسجّل ضمن عملاء الجملة المعتمدين لدى هذا المعمل.',
    };
  }

  const requiredPin = normalizePhoneKey(cust.portal_pin || '');
  if (requiredPin) {
    if (!cleanPin) {
      return {
        ok: false,
        code: 'PIN_REQUIRED',
        pin_required: true,
        customer_name: cust.name,
        error: 'يرجى إدخال رمز الدخول الخاص بحسابك للمتابعة.',
      };
    }
    if (requiredPin !== cleanPin) {
      return {
        ok: false,
        code: 'INVALID_PIN',
        pin_required: true,
        error: 'رمز الدخول غير صحيح — تأكد من الرمز أو تواصل مع المعمل.',
      };
    }
  }

  const dec = getCurrencyInfo(tenant.currency_code).decimals;
  const [cats, prods, orders, creditNotes, payments, preOrders] = await Promise.all([
    db.categories.where('tenant_id').equals(tenant.id).toArray(),
    db.products.where('tenant_id').equals(tenant.id).toArray(),
    db.orders.where('tenant_id').equals(tenant.id).toArray(),
    db.credit_notes.where('tenant_id').equals(tenant.id).toArray(),
    db.customer_payments.where('tenant_id').equals(tenant.id).toArray(),
    db.pre_orders.where('tenant_id').equals(tenant.id).toArray(),
  ]);

  const balSummary = computeCustomerBalanceSummary({
    customer: cust,
    orders,
    creditNotes,
    payments,
    decimals: dec,
  });

  const activeCats = cats.filter((c) => c.active).sort((a, b) => a.sort_order - b.sort_order);
  const activeCatIds = new Set(activeCats.map((c) => c.id));
  const personalizedProducts: B2bPortalProduct[] = prods
    .filter((p) => p.available && activeCatIds.has(p.category_id))
    .sort((a, b) => a.name_ar.localeCompare(b.name_ar, 'ar'))
    .map((p) => {
      const resolved = resolveCustomerProductPrice(p, cust, 'wholesale');
      return {
        id: p.id,
        category_id: p.category_id,
        name_ar: p.name_ar,
        name_en: p.name_en,
        description_ar: p.description,
        emoji: p.emoji,
        image_url: p.image_url,
        retail_price: p.price,
        unit_price: roundMoney(resolved.unitPrice, dec),
        price_source: resolved.source,
      };
    });

  // Recent pre-orders + fallback to recent wholesale orders so "Repeat Last Order" works immediately even on first visit!
  const recentPreOrders: B2bPortalRecentOrder[] = preOrders
    .filter(
      (po) => po.customer_id === cust.id || normalizeB2bPhone(po.customer_phone) === normPhone
    )
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .slice(0, 6)
    .map((po) => ({
      id: po.id,
      order_number: po.order_number,
      delivery_date: po.delivery_date,
      delivery_time: po.delivery_time,
      fulfillment_type: po.fulfillment_type,
      status: po.status,
      total_amount: po.total_amount,
      items: po.items,
      notes: po.notes,
      created_at: po.created_at,
    }));

  if (recentPreOrders.length === 0) {
    const pastWholesaleOrders = orders
      .filter(
        (o) => o.customer_id === cust.id || normalizeB2bPhone(o.customer_phone) === normPhone
      )
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .slice(0, 3);
    for (const o of pastWholesaleOrders) {
      recentPreOrders.push({
        id: o.id,
        order_number: o.invoice_number,
        delivery_date: o.created_at.slice(0, 10),
        delivery_time: '07:00',
        fulfillment_type: 'delivery',
        status: 'delivered',
        total_amount: o.total,
        items: o.items.map((it) => ({
          product_id: it.product_id,
          name_ar: it.name_ar,
          unit: 'علبة',
          qty: it.qty,
          unit_price: it.unit_price,
          line_total: roundMoney(it.qty * it.unit_price, dec),
        })),
        notes: o.notes,
        created_at: o.created_at,
      });
    }
  }

  return {
    ok: true,
    customer: {
      id: cust.id,
      name: cust.name,
      phone: cust.phone,
      customer_type: cust.customer_type || 'wholesale',
      credit_enabled: Boolean(cust.credit_enabled),
      credit_limit: cust.credit_limit ?? 0,
      payment_terms_days: cust.payment_terms_days ?? 14,
      current_balance: balSummary.currentBalance,
      overdue_amount: balSummary.overdueAmount,
      available_credit:
        (cust.credit_limit ?? 0) > 0
          ? roundMoney(Math.max(0, (cust.credit_limit ?? 0) - balSummary.currentBalance), dec)
          : 0,
    },
    categories: activeCats.map((c) => ({
      id: c.id,
      name_ar: c.name_ar,
      name_en: c.name_en,
      emoji: c.emoji,
      sort_order: c.sort_order,
    })),
    products: personalizedProducts,
    recent_orders: recentPreOrders,
  };
}

/**
 * Step 3: Submit a wholesale order straight into `pre_orders` (feeds Daily Production & Delivery Routes!).
 */
export async function submitB2bPortalOrder(params: {
  slug: string;
  phone: string;
  pin?: string;
  branchId: string;
  deliveryDate: string;
  deliveryTime: string;
  fulfillmentType: 'pickup' | 'delivery';
  deliveryAddress?: string;
  notes?: string;
  items: Array<{ product_id: string; qty: number; unit?: string; notes?: string }>;
}): Promise<B2bPortalSubmitOrderResult> {
  const cleanSlug = params.slug.trim().toLowerCase();
  const normPhone = normalizeB2bPhone(params.phone);
  const cleanPin = normalizePhoneKey(params.pin || '');
  const clientEventId = generateUuidV4();

  if (!params.items || params.items.length === 0) {
    return { ok: false, error: '⚠️ أضف صنفاً واحداً على الأقل قبل إرسال الطلبية.' };
  }

  const cfg = getPublicSupabaseConfig();
  const tryCloud =
    Boolean(cfg) &&
    !isOfflineLanMode() &&
    !(typeof navigator !== 'undefined' && navigator.onLine === false) &&
    !DEMO_SLUGS.has(cleanSlug);

  if (tryCloud && cfg) {
    try {
      const res = await fetch(`${cfg.url}/rest/v1/rpc/submit_b2b_portal_order`, {
        method: 'POST',
        headers: buildRestHeaders(cfg.anonKey),
        body: JSON.stringify({
          p_payload: {
            slug: cleanSlug,
            phone: normPhone,
            pin: cleanPin,
            branch_id: params.branchId,
            client_event_id: clientEventId,
            delivery_date: params.deliveryDate,
            delivery_time: params.deliveryTime,
            fulfillment_type: params.fulfillmentType,
            delivery_address: params.deliveryAddress || '',
            notes: params.notes || '',
            items: params.items,
          },
        }),
      });
      const data = (await res.json()) as B2bPortalSubmitOrderResult & { message?: string };
      if (res.ok && data?.ok) return data;
      return {
        ok: false,
        error: data?.error || data?.message || 'تعذر إرسال الطلبية — حاول مرة أخرى.',
      };
    } catch {
      // Fall back to local Dexie when offline/demo
    }
  }

  // Local Dexie fallback (Interactive Demo / tests)
  const { db, seedInitialDemoDataIfEmpty } = await import('../db/dexie');
  await seedInitialDemoDataIfEmpty();
  const allTenants = await db.tenants.toArray();
  const tenant = allTenants.find((t) => t.slug.toLowerCase() === cleanSlug);
  if (!tenant) return { ok: false, error: 'المعمل غير موجود.' };

  const customers = await db.customers.where('tenant_id').equals(tenant.id).toArray();
  const cust = customers.find(
    (c) =>
      (c.customer_type === 'wholesale' || c.credit_enabled) &&
      normalizeB2bPhone(c.phone) === normPhone
  );
  if (!cust) return { ok: false, error: 'العميل غير مسجّل ضمن محلات الجملة.' };

  const reqPin = normalizePhoneKey(cust.portal_pin || '');
  if (reqPin && reqPin !== cleanPin) {
    return { ok: false, error: 'رمز الدخول غير صحيح.' };
  }

  const dec = getCurrencyInfo(tenant.currency_code).decimals;
  const products = await db.products.where('tenant_id').equals(tenant.id).toArray();
  const prodMap = new Map(products.map((p) => [p.id, p]));

  const cleanItems: PreOrderItem[] = [];
  for (const inp of params.items) {
    const prod = prodMap.get(inp.product_id);
    if (!prod || !prod.available) continue;
    const qty = roundMoney(Math.max(0.1, Number(inp.qty) || 1), 3);
    const { unitPrice } = resolveCustomerProductPrice(prod, cust, 'wholesale');
    const cleanPrice = roundMoney(unitPrice, dec);
    cleanItems.push({
      product_id: prod.id,
      name_ar: prod.name_ar,
      unit: inp.unit?.trim() || 'علبة',
      qty,
      unit_price: cleanPrice,
      line_total: roundMoney(qty * cleanPrice, dec),
      ...(inp.notes?.trim() ? { notes: inp.notes.trim() } : {}),
    });
  }
  if (cleanItems.length === 0) {
    return { ok: false, error: '⚠️ لم يتم العثور على أصناف متوفرة في الطلبية.' };
  }

  const itemsSum = roundMoney(
    cleanItems.reduce((s, it) => s + it.line_total, 0),
    dec
  );
  const tax = calculateTaxBreakdown(itemsSum, tenant.vat_mode, tenant.vat_rate, dec);
  const existingPreOrders = await db.pre_orders.where('tenant_id').equals(tenant.id).toArray();
  const orderNumber = buildSequentialNumber(
    'B2B-',
    existingPreOrders.filter((p) => p.order_number.startsWith('B2B-')).map((p) => p.order_number),
    101
  );

  const nowIso = new Date().toISOString();
  const deliveryDate = params.deliveryDate || addDaysIso(toLocalDateIso(), 1);
  const record: PreOrder = {
    id: generateUuidV4(),
    client_event_id: clientEventId,
    tenant_id: tenant.id,
    branch_id: params.branchId,
    order_number: orderNumber,
    customer_id: cust.id,
    customer_name: cust.name,
    customer_phone: cust.phone,
    occasion_label: 'طلبية جملة (بوابة المحلات)',
    delivery_date: deliveryDate,
    delivery_time: params.deliveryTime || '07:00',
    fulfillment_type: params.fulfillmentType,
    delivery_address: params.deliveryAddress?.trim() || '',
    items: cleanItems,
    total_amount: tax.grandTotal,
    deposit_amount: 0,
    deposit_method: 'transfer',
    remaining_amount: tax.grandTotal,
    status: 'booked',
    settled_order_id: null,
    actor_name: 'بوابة عملاء الجملة',
    notes: params.notes?.trim() || '',
    created_at: nowIso,
    updated_at: nowIso,
  };

  await db.pre_orders.put(record);
  return {
    ok: true,
    id: record.id,
    order_number: record.order_number,
    total_amount: record.total_amount,
    delivery_date: record.delivery_date,
    delivery_time: record.delivery_time,
    items: cleanItems,
  };
}
