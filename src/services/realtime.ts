import type { RealtimeChannel, RealtimePostgresChangesPayload } from '@supabase/supabase-js';
import type {
  DeliveryRoute,
  KdsTicket,
  Order,
  PreOrder,
  ProductionBatch,
  QrPendingOrder,
  Quotation,
  RawMaterial,
  Shift,
  TableTab,
  TrayCustody,
  WaiterCall,
} from '../contracts/types';
import { db, shouldSkipOutboxForTenant } from '../db/dexie';
import { isOfflineLanMode, subscribeLocalLanOpsRealtime } from './localLanBridge';
import { subscribeLocalBroadcastSync } from './multiTerminalSync';
import { getSupabaseClient } from './supabaseClient';

export type OpsRealtimeTable =
  | 'qr_pending_orders'
  | 'kds_tickets'
  | 'waiter_calls'
  | 'orders'
  | 'table_tabs'
  | 'raw_materials'
  | 'production_batches'
  | 'pre_orders'
  | 'quotations'
  | 'delivery_routes'
  | 'tray_custodies'
  | 'shifts';

export interface OpsRealtimeEventMeta {
  eventType: 'INSERT' | 'UPDATE' | 'DELETE' | 'REFRESH';
  branchId?: string | null;
  recordId?: string | null;
}

let subscriberCounter = 0;

async function getPendingOutboxIdsForTenant(tenantId: string): Promise<Set<string>> {
  const pendingOutbox = await db.sync_outbox.where('tenant_id').equals(tenantId).toArray();
  const pendingIds = new Set<string>();
  for (const item of pendingOutbox) {
    const p = item.payload;
    if (!p) continue;
    if (typeof p.id === 'string' && p.id) pendingIds.add(p.id);
    if (typeof p.qr_order_id === 'string' && p.qr_order_id) pendingIds.add(p.qr_order_id);
    if (typeof p.kds_ticket_id === 'string' && p.kds_ticket_id) pendingIds.add(p.kds_ticket_id);
    if (typeof p.table_tab_id === 'string' && p.table_tab_id) pendingIds.add(p.table_tab_id);
  }
  return pendingIds;
}

async function applyRealtimePayloadToDexie(
  tenantId: string,
  table: OpsRealtimeTable,
  payload: RealtimePostgresChangesPayload<Record<string, unknown>>
): Promise<{ applied: boolean; meta: OpsRealtimeEventMeta }> {
  const eventType = payload.eventType;
  try {
    const pendingIds = await getPendingOutboxIdsForTenant(tenantId);

    if (eventType === 'DELETE') {
      const oldRow = payload.old as Record<string, unknown> | null;
      const oldId = oldRow && typeof oldRow.id === 'string' ? oldRow.id : '';
      const oldTenant = oldRow && typeof oldRow.tenant_id === 'string' ? oldRow.tenant_id : '';
      if (!oldId || (oldTenant && oldTenant !== tenantId) || pendingIds.has(oldId)) {
        return { applied: false, meta: { eventType: 'DELETE', recordId: oldId || null } };
      }
      if (table === 'qr_pending_orders') await db.qr_pending_orders.delete(oldId);
      else if (table === 'kds_tickets') await db.kds_tickets.delete(oldId);
      else if (table === 'waiter_calls') await db.waiter_calls.delete(oldId);
      else if (table === 'orders') await db.orders.delete(oldId);
      else if (table === 'table_tabs') await db.table_tabs.delete(oldId);
      else if (table === 'raw_materials') await db.raw_materials.delete(oldId);
      else if (table === 'production_batches') await db.production_batches.delete(oldId);
      else if (table === 'pre_orders') await db.pre_orders.delete(oldId);
      else if (table === 'quotations') await db.quotations.delete(oldId);
      else if (table === 'delivery_routes') await db.delivery_routes.delete(oldId);
      else if (table === 'tray_custodies') await db.tray_custodies.delete(oldId);
      else if (table === 'shifts') await db.shifts.delete(oldId);
      return {
        applied: true,
        meta: {
          eventType: 'DELETE',
          branchId: oldRow && typeof oldRow.branch_id === 'string' ? oldRow.branch_id : null,
          recordId: oldId,
        },
      };
    }

    const row = payload.new;
    if (!row || typeof row !== 'object' || typeof row.id !== 'string') {
      return { applied: false, meta: { eventType } };
    }
    // Enforce strict tenant isolation & protect unsynced local outbox writes from stale echo/overwrite
    if (typeof row.tenant_id === 'string' && row.tenant_id !== tenantId) {
      return { applied: false, meta: { eventType } };
    }
    if (pendingIds.has(row.id)) {
      return {
        applied: false,
        meta: {
          eventType,
          branchId: typeof row.branch_id === 'string' ? row.branch_id : null,
          recordId: row.id,
        },
      };
    }

    if (table === 'qr_pending_orders') {
      await db.qr_pending_orders.put(row as unknown as QrPendingOrder);
    } else if (table === 'kds_tickets') {
      const normalized: KdsTicket = {
        ...(row as unknown as KdsTicket),
        order_id: typeof row.order_id === 'string' ? row.order_id : '',
      };
      await db.kds_tickets.put(normalized);
    } else if (table === 'waiter_calls') {
      await db.waiter_calls.put(row as unknown as WaiterCall);
    } else if (table === 'orders') {
      await db.orders.put(row as unknown as Order);
    } else if (table === 'table_tabs') {
      await db.table_tabs.put(row as unknown as TableTab);
    } else if (table === 'raw_materials') {
      await db.raw_materials.put(row as unknown as RawMaterial);
    } else if (table === 'production_batches') {
      await db.production_batches.put(row as unknown as ProductionBatch);
    } else if (table === 'pre_orders') {
      await db.pre_orders.put(row as unknown as PreOrder);
    } else if (table === 'quotations') {
      await db.quotations.put(row as unknown as Quotation);
    } else if (table === 'delivery_routes') {
      await db.delivery_routes.put(row as unknown as DeliveryRoute);
    } else if (table === 'tray_custodies') {
      await db.tray_custodies.put(row as unknown as TrayCustody);
    } else if (table === 'shifts') {
      await db.shifts.put(row as unknown as Shift);
    }

    return {
      applied: true,
      meta: {
        eventType,
        branchId: typeof row.branch_id === 'string' ? row.branch_id : null,
        recordId: row.id,
      },
    };
  } catch {
    return { applied: false, meta: { eventType } };
  }
}

async function refreshTenantLiveOpsFromCloud(tenantId: string): Promise<void> {
  if (!tenantId || shouldSkipOutboxForTenant(tenantId)) return;
  const client = getSupabaseClient();
  if (!client || (typeof navigator !== 'undefined' && !navigator.onLine)) return;
  try {
    const { data: sess } = await client.auth.getSession();
    if (!sess.session) return;

    const preFetchPendingIds = await getPendingOutboxIdsForTenant(tenantId);

    const [qrRes, waiterRes, kdsRes, tabsRes] = await Promise.all([
      client.from('qr_pending_orders').select('*').eq('tenant_id', tenantId).eq('status', 'pending'),
      client.from('waiter_calls').select('*').eq('tenant_id', tenantId).eq('status', 'open'),
      client
        .from('kds_tickets')
        .select('*')
        .eq('tenant_id', tenantId)
        .order('created_at', { ascending: false })
        .limit(100),
      client.from('table_tabs').select('*').eq('tenant_id', tenantId).eq('status', 'open'),
    ]);

    await db.transaction(
      'rw',
      [db.sync_outbox, db.qr_pending_orders, db.waiter_calls, db.kds_tickets, db.table_tabs],
      async () => {
        const postFetchPendingIds = await getPendingOutboxIdsForTenant(tenantId);
        const pendingIds = new Set<string>([...preFetchPendingIds, ...postFetchPendingIds]);

        if (!qrRes.error && qrRes.data) {
          const rows = qrRes.data as QrPendingOrder[];
          const ids = new Set(rows.map((r) => r.id));
          const local = await db.qr_pending_orders.where('tenant_id').equals(tenantId).toArray();
          const stale = local
            .filter((l) => l.status === 'pending' && !ids.has(l.id) && !pendingIds.has(l.id))
            .map((l) => l.id);
          if (stale.length > 0) await db.qr_pending_orders.bulkDelete(stale);
          const toPut = rows.filter((r) => !pendingIds.has(r.id));
          if (toPut.length > 0) await db.qr_pending_orders.bulkPut(toPut);
        }
        if (!waiterRes.error && waiterRes.data) {
          const rows = waiterRes.data as WaiterCall[];
          const ids = new Set(rows.map((r) => r.id));
          const local = await db.waiter_calls.where('tenant_id').equals(tenantId).toArray();
          const stale = local
            .filter((l) => l.status === 'open' && !ids.has(l.id) && !pendingIds.has(l.id))
            .map((l) => l.id);
          if (stale.length > 0) await db.waiter_calls.bulkDelete(stale);
          const toPut = rows.filter((r) => !pendingIds.has(r.id));
          if (toPut.length > 0) await db.waiter_calls.bulkPut(toPut);
        }
        if (!kdsRes.error && kdsRes.data) {
          const allCloudKds = (kdsRes.data as KdsTicket[]).map((k) => ({
            ...k,
            order_id: k.order_id || '',
          }));
          const cloudIds = new Set(allCloudKds.map((k) => k.id));
          if (allCloudKds.length < 100) {
            const localKds = await db.kds_tickets.where('tenant_id').equals(tenantId).toArray();
            const stale = localKds
              .filter((l) => !cloudIds.has(l.id) && !pendingIds.has(l.id))
              .map((l) => l.id);
            if (stale.length > 0) await db.kds_tickets.bulkDelete(stale);
          }
          const rows = allCloudKds.filter((k) => !pendingIds.has(k.id));
          if (rows.length > 0) await db.kds_tickets.bulkPut(rows);
        }
        if (!tabsRes.error && tabsRes.data) {
          const rows = tabsRes.data as TableTab[];
          const ids = new Set(rows.map((r) => r.id));
          const local = await db.table_tabs.where('tenant_id').equals(tenantId).toArray();
          const stale = local
            .filter((l) => l.status === 'open' && !ids.has(l.id) && !pendingIds.has(l.id))
            .map((l) => l.id);
          if (stale.length > 0) await db.table_tabs.bulkDelete(stale);
          const toPut = rows.filter((r) => !pendingIds.has(r.id));
          if (toPut.length > 0) await db.table_tabs.bulkPut(toPut);
        }
      }
    );
  } catch {
    // Ignore transient network errors
  }
}

/**
 * Conserves Supabase free-tier Realtime connections (max 200 concurrent):
 * Opens ONE single multiplexed channel per active operational screen (`POS`, `KDS`, `TV Pager`)
 * scoped strictly to `tenant_id` with a unique channel topic to avoid `removeChannel`/`join` races,
 * hydrates incoming `postgres_changes` rows safely into Dexie, and recovers cleanly on visibility & online events.
 */
export function subscribeTenantOpsRealtime(params: {
  tenantId: string;
  onSyncEvent: (table: OpsRealtimeTable, meta?: OpsRealtimeEventMeta) => void;
}): () => void {
  if (isOfflineLanMode() && params.tenantId) {
    return subscribeLocalLanOpsRealtime(params);
  }
  const client = getSupabaseClient();
  if (!client || !params.tenantId || shouldSkipOutboxForTenant(params.tenantId)) {
    return () => undefined;
  }

  let channel: RealtimeChannel | null = null;
  let disposed = false;
  let reconnectAttempt = 0;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  const clearReconnectTimer = () => {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  };

  const handleChange =
    (table: OpsRealtimeTable) => (payload: RealtimePostgresChangesPayload<Record<string, unknown>>) => {
      void applyRealtimePayloadToDexie(params.tenantId, table, payload).then(({ applied, meta }) => {
        if (!disposed && applied) {
          params.onSyncEvent(table, meta);
        }
      });
    };

  const triggerCatchupRefresh = () => {
    void refreshTenantLiveOpsFromCloud(params.tenantId).then(() => {
      if (!disposed) {
        params.onSyncEvent('kds_tickets', { eventType: 'REFRESH' });
      }
    });
  };

  const disconnect = () => {
    clearReconnectTimer();
    if (!channel) return;
    const old = channel;
    channel = null;
    void client.removeChannel(old);
  };

  const connect = () => {
    if (disposed || channel) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;
    subscriberCounter += 1;
    const topic = `ops:${params.tenantId}:${subscriberCounter}`;
    const ch = client
      .channel(topic)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'qr_pending_orders', filter: `tenant_id=eq.${params.tenantId}` },
        handleChange('qr_pending_orders')
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'kds_tickets', filter: `tenant_id=eq.${params.tenantId}` },
        handleChange('kds_tickets')
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'waiter_calls', filter: `tenant_id=eq.${params.tenantId}` },
        handleChange('waiter_calls')
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'orders', filter: `tenant_id=eq.${params.tenantId}` },
        handleChange('orders')
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'table_tabs', filter: `tenant_id=eq.${params.tenantId}` },
        handleChange('table_tabs')
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'raw_materials', filter: `tenant_id=eq.${params.tenantId}` },
        handleChange('raw_materials')
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'production_batches', filter: `tenant_id=eq.${params.tenantId}` },
        handleChange('production_batches')
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'pre_orders', filter: `tenant_id=eq.${params.tenantId}` },
        handleChange('pre_orders')
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'quotations', filter: `tenant_id=eq.${params.tenantId}` },
        handleChange('quotations')
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'delivery_routes', filter: `tenant_id=eq.${params.tenantId}` },
        handleChange('delivery_routes')
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'tray_custodies', filter: `tenant_id=eq.${params.tenantId}` },
        handleChange('tray_custodies')
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'shifts', filter: `tenant_id=eq.${params.tenantId}` },
        handleChange('shifts')
      );

    channel = ch;
    ch.subscribe((status) => {
      if (disposed || channel !== ch) return;
      if (status === 'SUBSCRIBED') {
        reconnectAttempt = 0;
        return;
      }
      if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        disconnect();
        if (typeof document === 'undefined' || document.visibilityState !== 'hidden') {
          clearReconnectTimer();
          const delay = Math.min(60_000, 4000 * Math.pow(2, Math.min(reconnectAttempt, 4)));
          reconnectAttempt += 1;
          reconnectTimer = setTimeout(() => {
            reconnectTimer = null;
            if (!disposed && (typeof navigator === 'undefined' || navigator.onLine)) {
              void client.auth.getSession().then(({ data }) => {
                if (disposed || !data.session) return;
                connect();
                triggerCatchupRefresh();
              });
            }
          }, delay);
        }
      }
    });
  };

  const handleVisibility = () => {
    if (document.visibilityState === 'hidden') {
      disconnect();
    } else {
      connect();
      triggerCatchupRefresh();
    }
  };

  const handleOnline = () => {
    if (disposed) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    disconnect();
    connect();
    triggerCatchupRefresh();
  };

  // Same-device offline/online instant cross-tab BroadcastChannel listener
  const entityToTableMap: Record<string, OpsRealtimeTable> = {
    order: 'orders',
    kds_ticket: 'kds_tickets',
    qr_pending_order: 'qr_pending_orders',
    waiter_call: 'waiter_calls',
    table_tab: 'table_tabs',
    raw_material: 'raw_materials',
    production_batch: 'production_batches',
    pre_order: 'pre_orders',
    quotation: 'quotations',
    delivery_route: 'delivery_routes',
    tray_custody: 'tray_custodies',
    shift: 'shifts',
  };
  const unsubscribeBroadcast = subscribeLocalBroadcastSync(params.tenantId, (msg) => {
    if (disposed) return;
    const mapped = entityToTableMap[msg.entityType];
    if (mapped) {
      params.onSyncEvent(mapped, { eventType: 'REFRESH', recordId: msg.recordId });
    }
  });

  connect();
  // Initial lightweight cloud catch-up on screen mount so pending QR/waiter/KDS rows appear immediately
  triggerCatchupRefresh();
  document.addEventListener('visibilitychange', handleVisibility);
  window.addEventListener('online', handleOnline);

  return () => {
    disposed = true;
    unsubscribeBroadcast();
    document.removeEventListener('visibilitychange', handleVisibility);
    window.removeEventListener('online', handleOnline);
    disconnect();
  };
}
