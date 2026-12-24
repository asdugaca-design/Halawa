import { DEFAULT_PLAN_MATRIX } from '../../contracts/constants';
import type { PublicMenuBundle, PublicOrderStatusRow, WaiterCallType } from '../../contracts/types';
import { generateUuidV4 } from '../../services/crypto';
import { normalizePhoneKey, toLocalDateIso } from '../../services/formatters';
import { isOfflineLanMode } from '../../services/offlineLanFlag';

export interface MinimalSupabaseCfg {
  url: string;
  anonKey: string;
}

const RUNTIME_CFG_KEY = 'nuzum_runtime_supabase_cfg_v1';

// Keep zero static import of dexie while still distinguishing built-in local interactive demos
const DEMO_PUBLIC_TENANT_IDS = new Set([
  '11111111-1111-4111-8111-111111111101',
  '11111111-1111-4111-8111-111111111102',
]);
const DEMO_PUBLIC_SLUGS = new Set(['alasalah', 'rashfa', 'demo-alasalah', 'demo-rashfa']);

function isExplicitlyOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

const PUBLIC_FETCH_TIMEOUT_MS = 12_000;
const DEMO_PUBLIC_FETCH_TIMEOUT_MS = 2_500;

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = PUBLIC_FETCH_TIMEOUT_MS
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error('انتهت مهلة الاتصال بالخادم — تحقق من سرعة الإنترنت وحاول مجدداً.');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function buildPublicRestHeaders(anonKey: string): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    apikey: anonKey,
  };
  if (!anonKey.startsWith('sb_publishable_')) {
    headers.Authorization = `Bearer ${anonKey}`;
  }
  return headers;
}

function mapPublicRpcError(rawText: string, fallback: string): string {
  let msg = rawText || '';
  try {
    const parsed = JSON.parse(rawText) as { message?: string; details?: string; hint?: string };
    if (typeof parsed?.message === 'string' && parsed.message.trim()) {
      msg = parsed.message.trim();
    }
  } catch {
    // Plain text error body
  }
  if (msg.includes('PRODUCT_UNAVAILABLE')) {
    return '⚠️ أحد الأصناف في السلة غير متوفر حالياً — راجع السلة وحاول مجدداً.';
  }
  if (msg.includes('TENANT_SUBSCRIPTION_INACTIVE')) {
    return '⚠️ استقبال الطلبات متوقف مؤقتاً لهذه المنشأة.';
  }
  if (msg.includes('MENU_ORDERING_DISABLED')) {
    return 'ℹ️ هذا المنيو للعرض فقط حالياً ولا يقبل الطلبات الإلكترونية.';
  }
  if (msg.includes('BRANCH_NOT_FOUND')) {
    return '⚠️ تعذر تحديد الفرع النشط — أعد مسح باركود الطاولة.';
  }
  if (msg.includes('EMPTY_ORDER_ITEMS')) {
    return '⚠️ السلة فارغة — أضف صنفاً واحداً على الأقل.';
  }
  if (msg.includes('TENANT_NOT_FOUND')) {
    return '⚠️ المنشأة المطلوبة غير موجودة.';
  }
  if (msg.includes('INVALID_RATING')) {
    return '⚠️ يرجى اختيار تقييم من 1 إلى 5 نجوم.';
  }
  if (msg.includes('COUPON_INVALID_OR_EXPIRED')) {
    return '⚠️ كود الخصم غير صالح أو منتهي الصلاحية أو لم يبلغ الحد الأدنى للطلب.';
  }
  if (msg.includes('QR_MENU_DISABLED')) {
    return '⚠️ خدمة منيو QR غير مفعّلة ضمن باقة هذه المنشأة حالياً.';
  }
  return fallback;
}

export function readPublicSupabaseCfg(): MinimalSupabaseCfg | null {
  const envUrl = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.trim().replace(/\/+$/, '') || '';
  const envKey = (
    (import.meta.env.VITE_SUPABASE_ANON_KEY ||
      import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY) as string | undefined
  )?.trim() || '';

  // Match supabaseClient.ts: never let stale localStorage override production build-time Supabase env vars
  if (envUrl && envKey && /^https?:\/\//i.test(envUrl)) {
    return { url: envUrl, anonKey: envKey };
  }

  let url = envUrl;
  let anonKey = envKey;
  try {
    const raw = localStorage.getItem(RUNTIME_CFG_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<MinimalSupabaseCfg>;
      url = (parsed.url || envUrl).trim();
      anonKey = (parsed.anonKey || envKey).trim();
    }
  } catch {
    // Ignore storage restriction
  }

  url = url.replace(/\/+$/, '');
  if (!url || !anonKey || !/^https?:\/\//i.test(url)) return null;
  return { url, anonKey };
}

export async function fetchPublicMenuBundle(slug: string): Promise<PublicMenuBundle | null> {
  if (isOfflineLanMode()) {
    const res = await fetchWithTimeout(
      `/api/local/public/menu/${encodeURIComponent(slug.trim())}`,
      { method: 'GET', cache: 'no-store' },
      8_000
    );
    if (res.status === 404) return null;
    if (!res.ok) {
      throw new Error('تعذر تحميل المنيو من جهاز الكاشير المحلي — تأكد من الاتصال بواي فاي المطعم');
    }
    return (await res.json()) as PublicMenuBundle;
  }

  const normSlug = slug.trim().toLowerCase();
  const isDemoSlug = DEMO_PUBLIC_SLUGS.has(normSlug) || DEMO_PUBLIC_TENANT_IDS.has(slug.trim());
  const cfg = readPublicSupabaseCfg();
  if (cfg) {
    if (isExplicitlyOffline()) {
      if (!isDemoSlug) {
        throw new Error('لا يوجد اتصال بالإنترنت — تحقق من الشبكة وحاول مجدداً');
      }
    } else {
      try {
        const res = await fetchWithTimeout(
          `${cfg.url}/rest/v1/rpc/get_public_menu_bundle`,
          {
            method: 'POST',
            headers: buildPublicRestHeaders(cfg.anonKey),
            body: JSON.stringify({ p_slug: slug }),
          },
          isDemoSlug ? DEMO_PUBLIC_FETCH_TIMEOUT_MS : PUBLIC_FETCH_TIMEOUT_MS
        );
        if (res.ok) {
          const data = (await res.json()) as PublicMenuBundle | null;
          if (data) return data;
          if (!isDemoSlug) return null;
        } else if (!isDemoSlug) {
          throw new Error('تعذر تحميل المنيو من الخادم — حاول مجدداً');
        }
      } catch (err) {
        if (!isDemoSlug) {
          throw err instanceof Error ? err : new Error('تعذر تحميل المنيو من الخادم — حاول مجدداً');
        }
      }
    }
  }

  // Lazy dynamic fallback ONLY when Supabase is unconfigured or browsing a local demo slug
  const { db, seedInitialDemoDataIfEmpty } = await import('../../db/dexie');
  await db.open();
  await seedInitialDemoDataIfEmpty();

  const allTenants = await db.tenants.toArray();
  const tenant =
    allTenants.find((t) => t.slug.toLowerCase() === slug.trim().toLowerCase()) ||
    allTenants.find((t) => t.id === slug) ||
    null;
  if (!tenant) return null;

  const [branches, categories, products, coupons, planRows] = await Promise.all([
    db.branches.where('tenant_id').equals(tenant.id).toArray(),
    db.categories.where('tenant_id').equals(tenant.id).toArray(),
    db.products.where('tenant_id').equals(tenant.id).toArray(),
    db.coupons.where('tenant_id').equals(tenant.id).toArray(),
    db.plan_matrix.toArray(),
  ]);

  const planDef =
    planRows.find((p) => p.plan_id === tenant.plan_id) ||
    DEFAULT_PLAN_MATRIX[tenant.plan_id] ||
    DEFAULT_PLAN_MATRIX.pro;
  const resolveFeature = (key: keyof typeof planDef.features): boolean => {
    const ov = tenant.feature_overrides?.[key];
    return typeof ov === 'boolean' ? ov : Boolean(planDef.features[key]);
  };
  if (!resolveFeature('qrMenu')) {
    return null;
  }
  const walletFeatureEnabled = resolveFeature('walletPass');
  const couponsFeatureEnabled =
    resolveFeature('couponsLoyalty') && tenant.menu_design?.showActiveCouponsInMenu !== false;

  categories.sort((a, b) => a.sort_order - b.sort_order);
  products.sort((a, b) => a.name_ar.localeCompare(b.name_ar, 'ar'));

  const expTs = tenant.expires_at ? new Date(`${tenant.expires_at}T23:59:59`).getTime() : NaN;
  const effectiveStatus =
    tenant.subscription_status === 'suspended'
      ? 'suspended'
      : tenant.subscription_status === 'expired' || (!Number.isNaN(expTs) && Date.now() > expTs)
      ? 'expired'
      : tenant.subscription_status;

  const todayIso = toLocalDateIso();
  const activeCategories = categories.filter((c) => c.active);
  const activeCategoryIds = new Set(activeCategories.map((c) => c.id));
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
      footer_note: tenant.footer_note,
      currency_code: tenant.currency_code,
      currency_symbol: tenant.currency_symbol,
      vat_mode: tenant.vat_mode,
      vat_rate: tenant.vat_rate,
      table_count: tenant.table_count,
      plan_id: tenant.plan_id,
      subscription_status: effectiveStatus,
      menu_design: tenant.menu_design,
      wallet_pass: tenant.wallet_pass || null,
      wallet_feature_enabled: walletFeatureEnabled,
      phone: tenant.phone,
      active_branch_id:
        tenant.active_branch_id || branches.find((b) => b.is_main)?.id || branches[0]?.id || '',
    },
    branches: branches.filter((b) => b.active).map((b) => ({ id: b.id, name: b.name, active: b.active })),
    categories: activeCategories,
    products: products
      .filter((p) => activeCategoryIds.has(p.category_id))
      .map((p) => ({
        ...p,
        cost: 0,
        modifiers: (p.modifiers || []).map((m) => ({
          id: m.id,
          name_ar: m.name_ar,
          name_en: m.name_en,
          price: m.price,
          cost: 0,
          group: m.group,
          kind: m.kind,
        })),
        removals: (p.removals || []).map(({ material_ids: _ids, ...r }) => r),
      })),
    coupons: couponsFeatureEnabled
      ? coupons
          .filter((c) => c.active && (!c.expires_at || c.expires_at >= todayIso))
          .map((c) => ({
            id: c.id,
            code: c.code,
            type: c.type,
            value: c.value,
            min_order: c.min_order,
            expires_at: c.expires_at,
            active: c.active,
          }))
      : [],
  };
}

export async function submitPublicQrOrderRest(params: {
  clientEventId?: string;
  tenantId: string;
  tenantSlug: string;
  branchId: string;
  tableNumber: string;
  customerName: string;
  customerPhone: string;
  notes: string;
  couponCode: string | null;
  subtotal: number;
  discountAmount: number;
  vatAmount: number;
  total: number;
  items: Array<{
    cart_key: string;
    product_id: string;
    name_ar: string;
    name_en: string;
    emoji: string;
    qty: number;
    unit_price: number;
    modifiers: Array<{ id: string; name_ar: string; name_en: string; price: number }>;
    removals: Array<{ id: string; name_ar: string; name_en: string }>;
    item_note: string;
  }>;
}): Promise<{
  qr_order_id: string;
  status_id: string | null;
  pager_number: string;
  subtotal?: number;
  discount_amount?: number;
  vat_amount?: number;
  total?: number;
}> {
  const clientEventId = params.clientEventId || generateUuidV4();
  if (isOfflineLanMode()) {
    const res = await fetchWithTimeout('/api/local/public/qr-order', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_event_id: clientEventId,
        tenant_id: params.tenantId,
        tenant_slug: params.tenantSlug,
        branch_id: params.branchId || null,
        table_number: params.tableNumber,
        customer_name: params.customerName,
        customer_phone: params.customerPhone,
        notes: params.notes,
        coupon_code: params.couponCode,
        items: params.items,
      }),
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error(mapPublicRpcError(txt, 'تعذر إرسال الطلب إلى شاشة الكاشير المحلية — حاول مجدداً.'));
    }
    const out = (await res.json()) as {
      qr_order_id: string;
      status_id: string | null;
      pager_number?: string | null;
      subtotal?: number;
      discount_amount?: number;
      vat_amount?: number;
      total?: number;
    };
    return {
      qr_order_id: out.qr_order_id,
      status_id: out.status_id,
      pager_number: out.pager_number || 'QR',
      subtotal: typeof out.subtotal === 'number' && Number.isFinite(out.subtotal) ? out.subtotal : undefined,
      discount_amount:
        typeof out.discount_amount === 'number' && Number.isFinite(out.discount_amount)
          ? out.discount_amount
          : undefined,
      vat_amount: typeof out.vat_amount === 'number' && Number.isFinite(out.vat_amount) ? out.vat_amount : undefined,
      total: typeof out.total === 'number' && Number.isFinite(out.total) ? out.total : undefined,
    };
  }

  const cfg = readPublicSupabaseCfg();
  const isDemoTenant = DEMO_PUBLIC_TENANT_IDS.has(params.tenantId);

  if (cfg && !isDemoTenant) {
    if (isExplicitlyOffline()) {
      throw new Error('لا يوجد اتصال بالإنترنت — تم حفظ سلتك، تحقق من الشبكة وحاول مجدداً.');
    }
    const res = await fetchWithTimeout(`${cfg.url}/rest/v1/rpc/submit_public_qr_order`, {
      method: 'POST',
      headers: buildPublicRestHeaders(cfg.anonKey),
      body: JSON.stringify({
        p_client_event_id: clientEventId,
        p_tenant_slug: params.tenantSlug,
        p_branch_id: params.branchId || null,
        p_table_number: params.tableNumber,
        p_customer_name: params.customerName,
        p_customer_phone: params.customerPhone,
        p_notes: params.notes,
        p_coupon_code: params.couponCode,
        p_items: params.items.map((i) => ({
          product_id: i.product_id,
          qty: Math.max(1, Math.min(50, Math.floor(Number(i.qty) || 1))),
          modifier_ids: i.modifiers.map((m) => m.id),
          removal_ids: i.removals.map((r) => r.id),
          item_note: i.item_note,
        })),
      }),
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error(mapPublicRpcError(txt, 'تعذر إرسال الطلب إلى المطعم — حاول مجدداً.'));
    }
    const out = (await res.json()) as {
      qr_order_id: string;
      status_id: string | null;
      pager_number?: string | null;
      subtotal?: number;
      discount_amount?: number;
      vat_amount?: number;
      total?: number;
    };
    return {
      qr_order_id: out.qr_order_id,
      status_id: out.status_id,
      pager_number: out.pager_number || 'QR',
      subtotal: typeof out.subtotal === 'number' && Number.isFinite(out.subtotal) ? out.subtotal : undefined,
      discount_amount:
        typeof out.discount_amount === 'number' && Number.isFinite(out.discount_amount)
          ? out.discount_amount
          : undefined,
      vat_amount: typeof out.vat_amount === 'number' && Number.isFinite(out.vat_amount) ? out.vat_amount : undefined,
      total: typeof out.total === 'number' && Number.isFinite(out.total) ? out.total : undefined,
    };
  }

  // Local Demo Mode fallback ONLY when Supabase is not configured or viewing demo tenant
  const { db, writeWithOutbox } = await import('../../db/dexie');
  const qrId = generateUuidV4();
  const pagerNum = String(100 + (Math.floor(Date.now() / 1000) % 800));
  const qrRecord = {
    id: qrId,
    client_event_id: clientEventId,
    tenant_id: params.tenantId,
    branch_id: params.branchId,
    table_number: params.tableNumber,
    customer_name: params.customerName,
    customer_phone: params.customerPhone,
    notes: params.notes,
    coupon_code: params.couponCode,
    items: params.items.map((i) => ({
      ...i,
      unit_cost: 0,
      modifiers: i.modifiers.map((m) => ({ ...m, cost: 0 })),
    })),
    subtotal: params.subtotal,
    discount_amount: params.discountAmount,
    vat_amount: params.vatAmount,
    total: params.total,
    status: 'pending' as const,
    pager_number: pagerNum,
    created_at: new Date().toISOString(),
  };
  if (isDemoTenant) {
    await db.qr_pending_orders.put(qrRecord);
  } else {
    await writeWithOutbox({
      table: db.qr_pending_orders,
      record: qrRecord,
      tenantId: params.tenantId,
      entityType: 'qr_pending_order',
      clientEventId,
    });
  }

  return {
    qr_order_id: qrId,
    status_id: null,
    pager_number: pagerNum,
    subtotal: params.subtotal,
    discount_amount: params.discountAmount,
    vat_amount: params.vatAmount,
    total: params.total,
  };
}

export async function submitPublicWaiterCallRest(params: {
  tenantId: string;
  tenantSlug: string;
  branchId: string;
  tableNumber: string;
  callType: WaiterCallType;
}): Promise<void> {
  if (isOfflineLanMode()) {
    const res = await fetchWithTimeout('/api/local/public/waiter-call', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tenant_id: params.tenantId,
        tenant_slug: params.tenantSlug,
        branch_id: params.branchId || null,
        table_number: params.tableNumber,
        call_type: params.callType,
      }),
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error(mapPublicRpcError(txt, 'تعذر إرسال نداء المضيف إلى الكاشير'));
    }
    return;
  }

  const cfg = readPublicSupabaseCfg();
  const isDemoTenant = DEMO_PUBLIC_TENANT_IDS.has(params.tenantId);
  if (cfg && !isDemoTenant) {
    if (isExplicitlyOffline()) {
      throw new Error('لا يوجد اتصال بالإنترنت — تحقق من الشبكة وحاول مجدداً.');
    }
    const res = await fetchWithTimeout(`${cfg.url}/rest/v1/rpc/submit_public_waiter_call`, {
      method: 'POST',
      headers: buildPublicRestHeaders(cfg.anonKey),
      body: JSON.stringify({
        p_tenant_slug: params.tenantSlug,
        p_branch_id: params.branchId || null,
        p_table_number: params.tableNumber,
        p_call_type: params.callType,
      }),
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error(mapPublicRpcError(txt, 'تعذر إرسال نداء المضيف حالياً'));
    }
    return;
  }

  // Local Demo Mode fallback ONLY when Supabase is not configured or viewing demo tenant
  const { db, writeWithOutbox } = await import('../../db/dexie');
  const callRecord = {
    id: generateUuidV4(),
    tenant_id: params.tenantId,
    branch_id: params.branchId,
    table_number: params.tableNumber,
    call_type: params.callType,
    status: 'open' as const,
    created_at: new Date().toISOString(),
  };
  if (isDemoTenant) {
    await db.waiter_calls.put(callRecord);
  } else {
    await writeWithOutbox({
      table: db.waiter_calls,
      record: callRecord,
      tenantId: params.tenantId,
      entityType: 'waiter_call',
    });
  }
}

export async function submitPublicFeedbackRest(params: {
  tenantId: string;
  qrOrderId: string;
  pagerNumber: string;
  rating: number;
  comment: string;
}): Promise<void> {
  if (isOfflineLanMode()) {
    const res = await fetchWithTimeout('/api/local/public/feedback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tenant_id: params.tenantId,
        qr_order_id: params.qrOrderId || null,
        pager_number: params.pagerNumber,
        rating: params.rating,
        comment: params.comment,
      }),
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error(mapPublicRpcError(txt, 'تعذر حفظ التقييم حالياً'));
    }
    return;
  }

  const cfg = readPublicSupabaseCfg();
  const isDemoTenant = DEMO_PUBLIC_TENANT_IDS.has(params.tenantId);
  if (cfg && !isDemoTenant) {
    if (isExplicitlyOffline()) {
      throw new Error('لا يوجد اتصال بالإنترنت — تحقق من الشبكة وحاول مجدداً.');
    }
    const res = await fetchWithTimeout(`${cfg.url}/rest/v1/rpc/submit_public_feedback`, {
      method: 'POST',
      headers: buildPublicRestHeaders(cfg.anonKey),
      body: JSON.stringify({
        p_tenant_id: params.tenantId,
        p_qr_order_id: params.qrOrderId || null,
        p_pager_number: params.pagerNumber,
        p_rating: params.rating,
        p_comment: params.comment,
      }),
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error(mapPublicRpcError(txt, 'تعذر حفظ التقييم حالياً'));
    }
    return;
  }

  // Local Demo Mode fallback ONLY when Supabase is not configured or viewing demo tenant
  const { db, writeWithOutbox } = await import('../../db/dexie');
  const fbRecord = {
    id: generateUuidV4(),
    tenant_id: params.tenantId,
    qr_order_id: params.qrOrderId,
    pager_number: params.pagerNumber,
    rating: params.rating,
    comment: params.comment,
    created_at: new Date().toISOString(),
  };
  if (isDemoTenant) {
    await db.feedbacks.put(fbRecord);
  } else {
    await writeWithOutbox({
      table: db.feedbacks,
      record: fbRecord,
      tenantId: params.tenantId,
      entityType: 'feedback',
    });
  }
}

export async function fetchPublicOrderStatusRest(
  statusId: string
): Promise<PublicOrderStatusRow | null> {
  if (isOfflineLanMode()) {
    if (!statusId) return null;
    try {
      const res = await fetchWithTimeout(
        `/api/local/public/order-status/${encodeURIComponent(statusId)}`,
        { method: 'GET', cache: 'no-store' },
        6_000
      );
      if (!res.ok) return null;
      return ((await res.json()) as PublicOrderStatusRow | null) ?? null;
    } catch {
      return null;
    }
  }
  const cfg = readPublicSupabaseCfg();
  if (!cfg || !statusId || isExplicitlyOffline()) return null;
  try {
    const res = await fetchWithTimeout(
      `${cfg.url}/rest/v1/rpc/get_public_order_status`,
      {
        method: 'POST',
        headers: buildPublicRestHeaders(cfg.anonKey),
        body: JSON.stringify({ p_status_id: statusId }),
      },
      8_000
    );
    if (!res.ok) return null;
    const data = (await res.json()) as PublicOrderStatusRow | null;
    return data ?? null;
  } catch {
    return null;
  }
}

/**
 * Tracks a submitted QR order using the capability-scoped `get_public_order_status`
 * SECURITY DEFINER RPC (strictly compatible with C-10 RLS lockdown on `public_order_status`).
 * Zero WebSocket weight on customer phones, pauses while tab is hidden, and resumes immediately
 * when returning to foreground or reconnecting online.
 */
export async function subscribePublicPagerRealtime(params: {
  statusId: string;
  onStatusUpdate: (row: PublicOrderStatusRow) => void;
}): Promise<() => void> {
  const offlineLan = isOfflineLanMode();
  const cfg = offlineLan ? null : readPublicSupabaseCfg();
  if ((!offlineLan && !cfg) || !params.statusId) {
    return () => undefined;
  }

  let disposed = false;
  let terminal = false;
  let inFlight = false;
  let pollTimer: ReturnType<typeof setInterval> | null = null;

  const applyRow = (row: PublicOrderStatusRow | null) => {
    if (disposed || !row) return;
    params.onStatusUpdate(row);
    if (row.status === 'completed' || row.status === 'rejected') {
      terminal = true;
      cleanup();
    }
  };

  const pollNow = () => {
    if (disposed || terminal || inFlight) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    inFlight = true;
    void fetchPublicOrderStatusRest(params.statusId)
      .then(applyRow)
      .finally(() => {
        inFlight = false;
      });
  };

  const handleVisibility = () => {
    if (disposed || terminal) return;
    if (document.visibilityState === 'visible') {
      pollNow();
    }
  };

  const handleOnline = () => {
    if (disposed || terminal) return;
    pollNow();
  };

  const cleanup = () => {
    if (disposed) return;
    disposed = true;
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', handleVisibility);
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', handleOnline);
    }
  };

  // Sync latest snapshot immediately (handles page reloads) and poll every 6s while visible
  pollNow();
  pollTimer = setInterval(pollNow, 6_000);

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', handleVisibility);
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('online', handleOnline);
  }
  return cleanup;
}

export async function lookupPublicCustomerLoyalty(params: {
  tenantId: string;
  phone: string;
}): Promise<{ points: number; visits: number }> {
  const norm = normalizePhoneKey(params.phone);
  if (!norm || norm.length < 7) return { points: 0, visits: 0 };

  if (isOfflineLanMode()) {
    try {
      const res = await fetchWithTimeout(
        '/api/local/public/customer-loyalty',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ tenant_id: params.tenantId, phone: norm }),
        },
        6_000
      );
      if (res.ok) {
        const data = (await res.json()) as { points?: number; visits?: number } | null;
        return {
          points: Math.max(0, Number(data?.points) || 0),
          visits: Math.max(0, Number(data?.visits) || 0),
        };
      }
    } catch {
      // Fall through cleanly
    }
    return { points: 0, visits: 0 };
  }

  // Prefer zero-PII Supabase RPC when online so customer mobile devices get live cloud points
  const cfg = readPublicSupabaseCfg();
  if (cfg && !DEMO_PUBLIC_TENANT_IDS.has(params.tenantId) && !isExplicitlyOffline()) {
    try {
      const res = await fetchWithTimeout(
        `${cfg.url}/rest/v1/rpc/get_public_customer_loyalty`,
        {
          method: 'POST',
          headers: buildPublicRestHeaders(cfg.anonKey),
          body: JSON.stringify({
            p_tenant_id: params.tenantId,
            p_phone: norm,
          }),
        },
        8_000
      );
      if (res.ok) {
        const data = (await res.json()) as { points?: number; visits?: number } | null;
        return {
          points: Math.max(0, Number(data?.points) || 0),
          visits: Math.max(0, Number(data?.visits) || 0),
        };
      }
    } catch {
      // Fallback to local Dexie lookup below
    }
  }

  try {
    const { db } = await import('../../db/dexie');
    await db.open();
    const custs = await db.customers.where('tenant_id').equals(params.tenantId).toArray();
    const matched = custs.find((c) => normalizePhoneKey(c.phone) === norm);
    if (matched) {
      return {
        points: matched.loyalty_points || 0,
        visits: matched.visits_count || 0,
      };
    }
    const orders = await db.orders.where('tenant_id').equals(params.tenantId).toArray();
    const custOrders = orders.filter((o) => normalizePhoneKey(o.customer_phone) === norm);
    if (custOrders.length > 0) {
      const spent = custOrders.reduce((s, o) => s + (Number(o.total) || 0), 0);
      return {
        points: Math.max(0, Math.floor(spent / 10)),
        visits: custOrders.length,
      };
    }
  } catch {
    // Ignore local DB unavailability
  }
  return { points: 0, visits: 0 };
}
