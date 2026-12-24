import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Tenant } from '../contracts/types';
import { db } from '../db/dexie';
import {
  FEATURE_SWITCHES,
  getAppPrefs,
  getStaffView,
  isFeatureOn,
  isSectionOn,
  PRESETS,
  readDevicePosView,
  saveDevicePosView,
} from '../services/appPrefs';
import { updateAppPrefs } from '../services/appPrefsRepo';
import { canStaffAccessSection } from '../services/entitlements';

const ID = 'cccccccc-0000-4000-8000-000000000001';
const shop = (zatca: Record<string, unknown> = {}) =>
  ({ id: ID, slug: 'shop', zatca_config: { icv: 7, last_pih: 'abc', ...zatca } }) as unknown as Tenant;
const flip = (key: string) => (p: { pos_view: 'simple' | 'pro'; off: string[] }) => ({ ...p, off: [...p.off, key] });

describe('feature switches', () => {
  beforeEach(async () => {
    await Promise.all([db.tenants.clear(), db.sync_outbox.clear()]);
  });

  it('keeps everything on for a shop that never opened the settings', () => {
    expect(getAppPrefs(shop())).toEqual({ pos_view: 'pro', off: [] });
    expect(FEATURE_SWITCHES.every((f) => isFeatureOn(shop(), f.key))).toBe(true);
  });

  it('hides a page only when everything inside it is off', () => {
    const some = shop({ app_prefs: { pos_view: 'pro', off: ['prepScreen', 'inventory', 'purchases'] } });
    expect(isSectionOn(some, 'purchases')).toBe(false);
    expect(isSectionOn(some, 'kds')).toBe(true);
    const all = ['prepScreen', 'inventory', 'production', 'expiry', 'stocktake', 'transfers'];
    expect(isSectionOn(shop({ app_prefs: { pos_view: 'pro', off: all } }), 'kds')).toBe(false);
    for (const p of PRESETS) {
      const t = shop({ app_prefs: p.prefs });
      expect(isSectionOn(t, 'pos') && isSectionOn(t, 'invoices') && isSectionOn(t, 'settings')).toBe(true);
    }
  });

  it('saves quick taps without losing any, and leaves the invoice chain alone', async () => {
    const t = shop({ card_fees: { rate: 1 } });
    await db.tenants.put(t);
    await Promise.all(['attendance', 'payroll', 'trays'].map((k) => updateAppPrefs(t, flip(k))));
    const saved = (await db.tenants.get(ID))!;
    expect(getAppPrefs(saved).off).toEqual(['attendance', 'payroll', 'trays']);
    expect(saved.zatca_config).toMatchObject({ icv: 7, last_pih: 'abc', card_fees: { rate: 1 } });
    expect(await db.sync_outbox.count()).toBeGreaterThan(0);
  });

  it('lets only the owner open the settings', () => {
    const staff = (role: string) => ({ role, permissions: { canManageCatalog: true } }) as never;
    expect(canStaffAccessSection('settings', false, staff('owner'))).toBe(true);
    expect(canStaffAccessSection('settings', false, staff('manager'))).toBe(false);
  });

  it("follows the owner's new choice over an older choice on the device", () => {
    const store = new Map<string, string>();
    globalThis.localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    } as unknown as Storage;
    saveDevicePosView(ID, 'ali', 'pro', 'simple');
    expect(readDevicePosView(ID, 'ali', 'pro')).toBe('simple');
    expect(readDevicePosView(ID, 'ali', 'simple')).toBe('simple');
    saveDevicePosView(ID, 'ali', 'simple', 'pro');
    expect(readDevicePosView(ID, 'ali', 'simple')).toBe('pro');
    expect(readDevicePosView(ID, 'ali', 'pro')).toBe('pro');
    expect(readDevicePosView('other', 'ali', 'simple')).toBe('simple');
    // Two people sharing one device keep their own screens
    expect(readDevicePosView(ID, 'sara', 'simple')).toBe('simple');
  });

  it('gives each person their own level, kept when a switch changes', async () => {
    const t = shop({ app_prefs: { pos_view: 'pro', off: [], staff_view: { ali: 'simple' } } });
    await db.tenants.put(t);
    await updateAppPrefs(t, flip('trays'));
    const saved = (await db.tenants.get(ID))!;
    expect(getStaffView(saved, 'ali')).toBe('simple');
    expect(getStaffView(saved, 'sara')).toBe('pro');
  });
});
