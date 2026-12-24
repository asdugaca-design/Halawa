import { useSyncExternalStore } from 'react';
import { getStaffView, readDevicePosView, saveDevicePosView, type PosView } from '../services/appPrefs';
import { WORDS, type WordKey } from '../services/plainWords';
import { useAuthStore } from './authStore';

let version = 0;
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};

/** Beginner or professional, for whoever is signed in now. It changes by itself when another PIN is entered. */
export function useViewLevel(): { view: PosView; simple: boolean; choose: (view: PosView) => void } {
  const tenant = useAuthStore((s) => s.activeTenant);
  const staffId = useAuthStore((s) => s.activeStaff?.id ?? '');
  useSyncExternalStore(subscribe, () => version, () => version);
  const base = getStaffView(tenant, staffId);
  const view = tenant ? readDevicePosView(tenant.id, staffId, base) : base;
  return {
    view,
    simple: view === 'simple',
    choose: (next) => {
      if (!tenant) return;
      saveDevicePosView(tenant.id, staffId, base, next);
      version += 1;
      listeners.forEach((fn) => fn());
    },
  };
}

/** Everyday words for a beginner, accounting terms for a professional */
export function useWords(): (key: WordKey) => string {
  const { simple } = useViewLevel();
  return (key) => WORDS[key][simple ? 0 : 1];
}
