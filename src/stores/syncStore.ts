import { create } from 'zustand';
import { setOutboxAutoSyncCallback } from '../db/dexie';
import {
  flushSyncOutbox,
  getOutboxStats,
  setOutboxFlushCompleteCallback,
  type SyncRunSummary,
} from '../db/syncOutbox';
import { getRuntimeSupabaseConfig } from '../services/supabaseClient';
import type { SyncOutboxItem } from '../contracts/types';

interface SyncState {
  online: boolean;
  isSyncing: boolean;
  pendingCount: number;
  failedCount: number;
  lastSyncedAt: string | null;
  lastError: string | null;
  recentItems: SyncOutboxItem[];
  refreshStats: () => Promise<void>;
  syncNow: (force?: boolean) => Promise<SyncRunSummary>;
  scheduleAutoSync: () => void;
  setOnline: (online: boolean) => void;
  resetSyncState: () => void;
}

let autoSyncDebounceTimer: ReturnType<typeof setTimeout> | null = null;
let syncResetSeq = 0;
let lastSyncFlushSeq = 0;

export const useSyncStore = create<SyncState>((set, get) => ({
  online: typeof navigator !== 'undefined' ? navigator.onLine : true,
  isSyncing: false,
  pendingCount: 0,
  failedCount: 0,
  lastSyncedAt: null,
  lastError: null,
  recentItems: [],

  setOnline: (online) => set({ online }),

  resetSyncState: () => {
    syncResetSeq += 1;
    if (autoSyncDebounceTimer) {
      clearTimeout(autoSyncDebounceTimer);
      autoSyncDebounceTimer = null;
    }
    set({
      isSyncing: false,
      pendingCount: 0,
      failedCount: 0,
      lastSyncedAt: null,
      lastError: null,
      recentItems: [],
    });
  },

  refreshStats: async () => {
    const seq = syncResetSeq;
    try {
      const stats = await getOutboxStats();
      if (seq !== syncResetSeq) return;
      set({
        pendingCount: stats.total,
        failedCount: stats.failed,
        recentItems: stats.items,
      });
    } catch {
      // Ignore if IndexedDB not yet initialized
    }
  },

  scheduleAutoSync: () => {
    const seq = syncResetSeq;
    void get().refreshStats();
    const cfg = getRuntimeSupabaseConfig();
    if (!cfg.autoSync || !cfg.url || !cfg.anonKey) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;

    if (autoSyncDebounceTimer) {
      clearTimeout(autoSyncDebounceTimer);
    }
    autoSyncDebounceTimer = setTimeout(() => {
      autoSyncDebounceTimer = null;
      if (seq !== syncResetSeq) return;
      void get().syncNow(false);
    }, 450);
  },

  syncNow: async (force = false) => {
    const seq = syncResetSeq;
    lastSyncFlushSeq = seq;
    set({ isSyncing: true });
    try {
      const summary = await flushSyncOutbox(force);
      if (seq !== syncResetSeq) return summary;
      await get().refreshStats();
      if (seq !== syncResetSeq) return summary;
      set({
        isSyncing: false,
        lastError: summary.lastError,
        lastSyncedAt: summary.succeeded > 0 ? new Date().toISOString() : get().lastSyncedAt,
      });
      return summary;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Sync failed';
      if (seq === syncResetSeq) {
        set({ isSyncing: false, lastError: msg });
      }
      return {
        processed: 0,
        succeeded: 0,
        failed: 0,
        remaining: get().pendingCount,
        lastError: msg,
      };
    }
  },
}));

// Wire automatic debounced cloud sync for every Dexie outbox mutation across all stores & pages
setOutboxAutoSyncCallback(() => {
  useSyncStore.getState().scheduleAutoSync();
});

setOutboxFlushCompleteCallback((summary) => {
  if (lastSyncFlushSeq !== syncResetSeq) return;
  const st = useSyncStore.getState();
  void st.refreshStats();
  useSyncStore.setState({
    lastError: summary.lastError,
    lastSyncedAt: summary.succeeded > 0 ? new Date().toISOString() : st.lastSyncedAt,
  });
});
