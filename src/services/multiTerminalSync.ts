/**
 * Multi-Cashier / Multi-Terminal Live Sync Engine
 * 1. Zero-latency same-device cross-tab synchronization via `BroadcastChannel` (works 100% offline!)
 * 2. Live multi-cashier online presence via Supabase Realtime Presence (`presence:<tenantId>:<branchId>`)
 *    showing all active POS cashiers, KDS kitchen screens, and branch managers in real time.
 */
import type { RealtimeChannel } from '@supabase/supabase-js';
import { getSupabaseClient } from './supabaseClient';
import { isTauriDesktop } from './tauriBridge';

const BROADCAST_CHANNEL_NAME = 'halawa_pos_live_sync_v1';
const TERMINAL_ID_STORAGE_KEY = 'halawa_terminal_device_id_v1';

export interface LocalBroadcastSyncMessage {
  sourceId: string;
  tenantId: string;
  entityType: string;
  recordId: string | null;
  ts: number;
}

export interface OnlineTerminal {
  terminalId: string;
  staffName: string;
  staffRole: string;
  screen: string;
  runtime: 'desktop' | 'web';
  onlineAt: string;
}

let cachedTerminalId: string | null = null;

export function getTerminalDeviceId(): string {
  if (cachedTerminalId) return cachedTerminalId;
  if (typeof sessionStorage !== 'undefined') {
    try {
      const existing = sessionStorage.getItem(TERMINAL_ID_STORAGE_KEY);
      if (existing) {
        cachedTerminalId = existing;
        return existing;
      }
    } catch {
      // Ignore storage access errors
    }
  }
  const fresh = `term_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  cachedTerminalId = fresh;
  if (typeof sessionStorage !== 'undefined') {
    try {
      sessionStorage.setItem(TERMINAL_ID_STORAGE_KEY, fresh);
    } catch {
      // Ignore storage quota errors
    }
  }
  return fresh;
}

/**
 * Notifies sibling tabs/windows on the same device immediately after any Dexie mutation (<10ms).
 * Safe no-op in non-browser or restricted environments without BroadcastChannel.
 */
export function broadcastLocalChange(
  tenantId: string,
  entityType: string,
  recordId?: string | null
): void {
  if (!tenantId || typeof BroadcastChannel === 'undefined') return;
  try {
    const ch = new BroadcastChannel(BROADCAST_CHANNEL_NAME);
    const msg: LocalBroadcastSyncMessage = {
      sourceId: getTerminalDeviceId(),
      tenantId,
      entityType,
      recordId: recordId ?? null,
      ts: Date.now(),
    };
    ch.postMessage(msg);
    ch.close();
  } catch {
    // Ignore restricted BroadcastChannel environments
  }
}

export function subscribeLocalBroadcastSync(
  tenantId: string,
  onRemoteTabChange: (msg: LocalBroadcastSyncMessage) => void
): () => void {
  if (!tenantId || typeof BroadcastChannel === 'undefined') {
    return () => undefined;
  }
  const myId = getTerminalDeviceId();
  let ch: BroadcastChannel | null = null;
  try {
    ch = new BroadcastChannel(BROADCAST_CHANNEL_NAME);
    ch.onmessage = (event: MessageEvent<LocalBroadcastSyncMessage>) => {
      const msg = event.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.sourceId === myId || msg.tenantId !== tenantId) return;
      onRemoteTabChange(msg);
    };
  } catch {
    return () => undefined;
  }
  return () => {
    try {
      ch?.close();
    } catch {
      // Ignore close error
    }
  };
}

export function formatScreenLabelAr(pathname: string): string {
  if (pathname.startsWith('/home')) return 'البداية';
  if (pathname.startsWith('/training')) return 'التدريب';
  if (pathname.startsWith('/pos')) return 'الكاشير';
  if (pathname.startsWith('/kds')) return 'المطبخ والإنتاج';
  if (pathname.startsWith('/invoices')) return 'الفواتير والحجوزات';
  if (pathname.startsWith('/management')) return 'الإدارة والأرباح';
  if (pathname.startsWith('/purchases')) return 'المشتريات';
  if (pathname.startsWith('/expenses')) return 'المصروفات';
  if (pathname.startsWith('/shifts')) return 'الورديات';
  if (pathname.startsWith('/saas-hub')) return 'الأصناف والهوية';
  if (pathname.startsWith('/qr-studio')) return 'باركود المنيو';
  if (pathname.startsWith('/settings')) return 'الإعدادات';
  if (pathname.startsWith('/cloud')) return 'السحابة والطابعات';
  return 'النظام';
}

/**
 * Tracks all active online cashiers/terminals for a branch via Supabase Realtime Presence.
 */
export function subscribeBranchTerminalPresence(params: {
  tenantId: string;
  branchId: string;
  staffName: string;
  staffRole: string;
  screen: string;
  isDemo?: boolean;
  onTerminalsChange: (terminals: OnlineTerminal[]) => void;
}): () => void {
  const client = getSupabaseClient();
  const terminalId = getTerminalDeviceId();
  const selfTerminal: OnlineTerminal = {
    terminalId,
    staffName: params.staffName || 'جهاز نشط',
    staffRole: params.staffRole || 'cashier',
    screen: params.screen || 'الكاشير',
    runtime: isTauriDesktop() ? 'desktop' : 'web',
    onlineAt: new Date().toISOString(),
  };

  if (
    !client ||
    !params.tenantId ||
    !params.branchId ||
    params.isDemo ||
    (typeof navigator !== 'undefined' && !navigator.onLine)
  ) {
    params.onTerminalsChange([selfTerminal]);
    return () => undefined;
  }

  let disposed = false;
  const topic = `presence:${params.tenantId}:${params.branchId}`;
  const channel: RealtimeChannel = client.channel(topic, {
    config: { presence: { key: terminalId } },
  });

  const emitPresenceList = () => {
    if (disposed) return;
    const rawState = channel.presenceState<OnlineTerminal>();
    const map = new Map<string, OnlineTerminal>();
    for (const entries of Object.values(rawState)) {
      for (const entry of entries) {
        if (entry && typeof entry.terminalId === 'string') {
          map.set(entry.terminalId, entry);
        }
      }
    }
    if (!map.has(terminalId)) {
      map.set(terminalId, selfTerminal);
    }
    params.onTerminalsChange(Array.from(map.values()));
  };

  channel
    .on('presence', { event: 'sync' }, emitPresenceList)
    .on('presence', { event: 'join' }, emitPresenceList)
    .on('presence', { event: 'leave' }, emitPresenceList)
    .subscribe((status) => {
      if (disposed) return;
      if (status === 'SUBSCRIBED') {
        void channel.track(selfTerminal).catch(() => undefined);
      }
    });

  return () => {
    disposed = true;
    void client.removeChannel(channel);
  };
}
