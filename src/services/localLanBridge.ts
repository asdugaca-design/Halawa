import { DEFAULT_PLAN_MATRIX } from '../contracts/constants';
import type {
  Feedback,
  KdsTicket,
  PublicMenuBundle,
  QrPendingOrder,
  Tenant,
  WaiterCall,
} from '../contracts/types';
import { db } from '../db/dexie';
import { normalizePhoneKey, toLocalDateIso } from './formatters';
import {
  getOfflineLanBootstrap,
  isDesktopAppHost,
  isOfflineLanMode,
  type DesktopBridgeApi,
  type OfflineLanBootstrap,
  type OfflineLanLicenseMeta,
} from './offlineLanFlag';
import type { OpsRealtimeEventMeta, OpsRealtimeTable } from './realtime';

export {
  getOfflineLanBootstrap,
  isDesktopAppHost,
  isOfflineLanMode,
  type DesktopBridgeApi,
  type OfflineLanBootstrap,
  type OfflineLanLicenseMeta,
};

export interface LocalNetworkInfo {
  ok: boolean;
  port: number;
  adapters: Array<{ name: string; ip: string }>;
  lanIps: string[];
  primaryIp: string;
  primaryLanUrl: string;
  localUrl: string;
  defaultSlug: string;
  license?: OfflineLanLicenseMeta;
}

let cachedHostToken: string | null = null;

export async function getLocalHostToken(): Promise<string | null> {
  if (!isOfflineLanMode()) return null;
  if (cachedHostToken) return cachedHostToken;
  if (typeof window !== 'undefined' && typeof window.nuzumDesktop?.getHostToken === 'function') {
    try {
      const tok = await window.nuzumDesktop.getHostToken();
      if (tok) {
        cachedHostToken = tok;
        return tok;
      }
    } catch {
      return null;
    }
  }
  return null;
}

export async function fetchLocalLanNetworkInfo(): Promise<LocalNetworkInfo | null> {
  if (!isOfflineLanMode()) return null;
  try {
    const res = await fetch('/api/local/network-info', { cache: 'no-store' });
    if (!res.ok) return null;
    return (await res.json()) as LocalNetworkInfo;
  } catch {
    return null;
  }
}

export async function buildLocalPublicMenuBundle(tenantId: string): Promise<PublicMenuBundle | null> {
  const tenant = await db.tenants.get(tenantId);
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
  const walletFeatureEnabled = resolveFeature('walletPass');
  const couponsFeatureEnabled =
    resolveFeature('couponsLoyalty') && tenant.menu_design?.showActiveCouponsInMenu !== false;

  categories.sort((a, b) => a.sort_order - b.sort_order);
  products.sort((a, b) => a.name_ar.localeCompare(b.name_ar, 'ar'));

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
      subscription_status: 'active',
      menu_design: tenant.menu_design,
      wallet_pass: tenant.wallet_pass || null,
      wallet_feature_enabled: walletFeatureEnabled,
      phone: tenant.phone,
      active_branch_id:
        tenant.active_branch_id || branches.find((b) => b.is_main)?.id || branches[0]?.id || '',
    },
    branches: branches
      .filter((b) => b.active)
      .map((b) => ({ id: b.id, name: b.name, active: b.active })),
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

export async function publishActiveTenantMenuToLan(tenantId: string): Promise<boolean> {
  const token = await getLocalHostToken();
  if (!token || !tenantId) return false;
  try {
    const bundle = await buildLocalPublicMenuBundle(tenantId);
    if (!bundle) return false;
    const customers = await db.customers.where('tenant_id').equals(tenantId).toArray();
    const loyalty: Record<string, { points: number; visits: number }> = {};
    for (const c of customers) {
      const k = normalizePhoneKey(c.phone);
      if (k) {
        loyalty[k] = { points: c.loyalty_points || 0, visits: c.visits_count || 0 };
      }
    }
    const res = await fetch('/api/local/host/publish-menu', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Nuzum-Host-Token': token,
      },
      body: JSON.stringify({ bundle, loyalty }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function syncHostOpsToLan(params: {
  tenantId: string;
  qrOrderUpdates?: Array<{ id: string; status: string }>;
  waiterCallUpdates?: Array<{ id: string; status: string }>;
  kdsTickets?: KdsTicket[];
}): Promise<boolean> {
  const token = await getLocalHostToken();
  if (!token || !params.tenantId) return false;
  try {
    const res = await fetch('/api/local/host/sync-ops', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Nuzum-Host-Token': token,
      },
      body: JSON.stringify(params),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function pullPendingLanOpsIntoDexie(tenantId: string): Promise<boolean> {
  const token = await getLocalHostToken();
  if (!token || !tenantId) return false;
  try {
    const res = await fetch(
      `/api/local/host/pending-ops?tenantId=${encodeURIComponent(tenantId)}`,
      {
        headers: { 'X-Nuzum-Host-Token': token },
        cache: 'no-store',
      }
    );
    if (!res.ok) return false;
    const data = (await res.json()) as {
      ok?: boolean;
      qr_pending_orders?: QrPendingOrder[];
      waiter_calls?: WaiterCall[];
      feedbacks?: Feedback[];
      kds_tickets?: KdsTicket[];
    };
    if (!data?.ok) return false;

    await db.transaction(
      'rw',
      [db.qr_pending_orders, db.waiter_calls, db.feedbacks, db.kds_tickets],
      async () => {
        if (Array.isArray(data.qr_pending_orders) && data.qr_pending_orders.length > 0) {
          const existing = await db.qr_pending_orders.where('tenant_id').equals(tenantId).toArray();
          const existingMap = new Map(existing.map((r) => [r.id, r]));
          const toPut = data.qr_pending_orders.filter((row) => {
            const local = existingMap.get(row.id);
            // Never revert a locally accepted/rejected order back to pending
            if (local && local.status !== 'pending' && row.status === 'pending') return false;
            return true;
          });
          if (toPut.length > 0) await db.qr_pending_orders.bulkPut(toPut);
        }
        if (Array.isArray(data.waiter_calls) && data.waiter_calls.length > 0) {
          const existing = await db.waiter_calls.where('tenant_id').equals(tenantId).toArray();
          const existingMap = new Map(existing.map((r) => [r.id, r]));
          const toPut = data.waiter_calls.filter((row) => {
            const local = existingMap.get(row.id);
            if (local && local.status === 'resolved' && row.status === 'open') return false;
            return true;
          });
          if (toPut.length > 0) await db.waiter_calls.bulkPut(toPut);
        }
        if (Array.isArray(data.feedbacks) && data.feedbacks.length > 0) {
          await db.feedbacks.bulkPut(data.feedbacks);
        }
        if (Array.isArray(data.kds_tickets) && data.kds_tickets.length > 0) {
          const existing = await db.kds_tickets.where('tenant_id').equals(tenantId).toArray();
          const existingMap = new Map(existing.map((r) => [r.id, r]));
          const toPut = data.kds_tickets.filter((row) => {
            const local = existingMap.get(row.id);
            if (!local) return true;
            const localTs = local.last_ring_at || local.ready_at || local.created_at || '';
            const remoteTs = row.last_ring_at || row.ready_at || row.created_at || '';
            return remoteTs >= localTs;
          });
          if (toPut.length > 0) await db.kds_tickets.bulkPut(toPut);
        }
      }
    );
    return true;
  } catch {
    return false;
  }
}

export function subscribeLocalLanOpsRealtime(params: {
  tenantId: string;
  onSyncEvent: (table: OpsRealtimeTable, meta?: OpsRealtimeEventMeta) => void;
}): () => void {
  if (!isOfflineLanMode() || !params.tenantId || typeof EventSource === 'undefined') {
    return () => undefined;
  }

  let disposed = false;
  const es = new EventSource(`/api/local/events?tenantId=${encodeURIComponent(params.tenantId)}`);

  const handleOpsEvent = (ev: MessageEvent) => {
    if (disposed) return;
    try {
      const msg = JSON.parse(String(ev.data || '{}')) as {
        tenantId?: string;
        table?: OpsRealtimeTable | 'feedbacks';
        eventType?: OpsRealtimeEventMeta['eventType'];
        branchId?: string | null;
        recordId?: string | null;
        row?: Record<string, unknown> | null;
      };
      if (msg.tenantId && msg.tenantId !== params.tenantId) return;
      const tbl = msg.table;
      const row = msg.row;
      void (async () => {
        if (row && typeof row.id === 'string') {
          if (tbl === 'qr_pending_orders') {
            await db.qr_pending_orders.put(row as unknown as QrPendingOrder);
          } else if (tbl === 'waiter_calls') {
            await db.waiter_calls.put(row as unknown as WaiterCall);
          } else if (tbl === 'kds_tickets') {
            await db.kds_tickets.put(row as unknown as KdsTicket);
          } else if (tbl === 'feedbacks') {
            await db.feedbacks.put(row as unknown as Feedback);
          }
        }
        if (!disposed && tbl && tbl !== 'feedbacks') {
          params.onSyncEvent(tbl, {
            eventType: msg.eventType || 'REFRESH',
            branchId: msg.branchId ?? null,
            recordId: msg.recordId ?? null,
          });
        }
      })();
    } catch {
      // Ignore malformed SSE frame
    }
  };

  es.addEventListener('ops', handleOpsEvent as EventListener);

  // Initial catch-up pull in case orders arrived while viewing another screen
  void pullPendingLanOpsIntoDexie(params.tenantId).then((changed) => {
    if (!disposed && changed) {
      params.onSyncEvent('qr_pending_orders', { eventType: 'REFRESH' });
    }
  });

  return () => {
    disposed = true;
    es.removeEventListener('ops', handleOpsEvent as EventListener);
    es.close();
  };
}

function escapeWifiQrField(val: string): string {
  return String(val || '').replace(/([\\;,:"'])/g, '\\$1');
}

export function buildShortLocalTableUrl(baseOrigin: string, table: string): string {
  const cleanBase = String(baseOrigin || '').trim().replace(/\/+$/, '');
  const seg =
    !table || /^(سفري|takeaway|pickup|delivery)$/i.test(table.trim())
      ? 'takeaway'
      : encodeURIComponent(table.trim());
  return `${cleanBase}/t/${seg}`;
}

export function buildWifiQrPayload(params: {
  ssid: string;
  password?: string;
  security?: 'WPA' | 'WEP' | 'nopass';
}): string {
  const ssid = escapeWifiQrField(params.ssid.trim());
  const sec = params.security || (params.password ? 'WPA' : 'nopass');
  if (sec === 'nopass' || !params.password) {
    return `WIFI:T:nopass;S:${ssid};;`;
  }
  const pass = escapeWifiQrField(params.password);
  return `WIFI:T:${sec};S:${ssid};P:${pass};;`;
}

export async function printTwoStepLocalQrTablesSheet(params: {
  tenant: Tenant;
  branchId: string | null;
  lanBaseUrl: string;
  wifiSsid: string;
  wifiPassword: string;
  wifiSecurity: 'WPA' | 'nopass';
  tableCount: number;
  /** Shops without tables get one menu card instead of one card per table */
  noTables?: boolean;
}): Promise<void> {
  const QR = await import('qrcode');
  const wifiPayload = buildWifiQrPayload({
    ssid: params.wifiSsid,
    password: params.wifiPassword,
    security: params.wifiSecurity,
  });
  const wifiQrUrl = await QR.toDataURL(wifiPayload, {
    width: 240,
    margin: 1,
    errorCorrectionLevel: 'M',
    color: { dark: '#111827', light: '#FFFFFF' },
  });

  const cleanBase = params.lanBaseUrl.replace(/\/+$/, '');
  const total = Math.max(1, Math.min(60, Math.floor(params.tableCount || 12)));
  const cards: Array<{ label: string; menuQrUrl: string; url: string }> = [];

  const targets = params.noTables
    ? [{ label: 'منيو المحل', url: `${cleanBase}/menu` }]
    : Array.from({ length: total }, (_, i) => ({
        label: `طاولة ${i + 1}`,
        url: buildShortLocalTableUrl(cleanBase, String(i + 1)),
      }));
  for (const { label, url } of targets) {
    const menuQrUrl = await QR.toDataURL(url, {
      width: 240,
      margin: 1,
      errorCorrectionLevel: 'M',
      color: { dark: params.tenant.primary_color || '#1E4D3B', light: '#FFFFFF' },
    });
    cards.push({ label, menuQrUrl, url });
  }

  const esc = (s: string) =>
    String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');

  const html = `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
<meta charset="UTF-8" />
<title>بطاقات المنيو المحلية (Wi-Fi + QR Menu) — ${esc(params.tenant.name_ar)}</title>
<style>
  @page { size: A4; margin: 10mm; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: 'Cairo', 'Segoe UI', Tahoma, sans-serif; background: #fff; color: #111827; }
  .grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 10mm; }
  .card {
    border: 2px solid ${esc(params.tenant.primary_color || '#1E4D3B')};
    border-radius: 14px; padding: 12px; page-break-inside: avoid; break-inside: avoid;
    text-align: center;
  }
  .hdr { display: flex; align-items: center; justify-content: space-between; margin-bottom: 10px; border-bottom: 1px dashed #d1d5db; padding-bottom: 6px; }
  .brand { font-weight: 800; font-size: 14px; color: ${esc(params.tenant.primary_color || '#1E4D3B')}; }
  .tbl { background: ${esc(params.tenant.accent_color || '#D97706')}; color: #fff; padding: 2px 10px; border-radius: 999px; font-weight: 800; font-size: 12px; }
  .steps { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
  .step { border: 1px solid #e5e7eb; border-radius: 10px; padding: 8px; background: #f9fafb; }
  .step-num { font-size: 11px; font-weight: 800; color: #1e4d3b; margin-bottom: 4px; }
  .step img { width: 128px; height: 128px; display: block; margin: 0 auto; }
  .step-sub { font-size: 10px; color: #4b5563; margin-top: 4px; font-weight: 700; }
  .foot { margin-top: 8px; font-size: 10px; color: #6b7280; }
</style>
</head>
<body>
  <div class="grid">
    ${cards
      .map(
        (c) => `
      <div class="card">
        <div class="hdr">
          <span class="brand">${esc(params.tenant.logo_emoji || '☕')} ${esc(params.tenant.name_ar)}</span>
          <span class="tbl">${esc(c.label)}</span>
        </div>
        <div class="steps">
          <div class="step">
            <div class="step-num">1️⃣ اتصل بواي فاي المطعم</div>
            <img src="${wifiQrUrl}" alt="Wi-Fi QR" />
            <div class="step-sub">شبكة: ${esc(params.wifiSsid)}</div>
          </div>
          <div class="step">
            <div class="step-num">2️⃣ افتح المنيو واطلب</div>
            <img src="${c.menuQrUrl}" alt="Menu QR" />
            <div class="step-sub">الطلب يصل فوراً للكاشير</div>
          </div>
        </div>
        <div class="foot">بدون إنترنت — عبر شبكة المطعم الداخلية</div>
      </div>`
      )
      .join('')}
  </div>
  <script>window.onload = function () { setTimeout(function () { window.print(); }, 250); };</script>
</body>
</html>`;

  const w = window.open('', '_blank', 'width=960,height=760');
  if (!w) return;
  w.document.open();
  w.document.write(html);
  w.document.close();
}
