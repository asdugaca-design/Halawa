import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { BUSINESS_TYPES } from '../contracts/constants';
import type { OrderItem, Product, StaffMember, Tenant } from '../contracts/types';
import { db } from '../db/dexie';
import { BUSINESS_SETUP, FEATURE_SWITCHES, getStarterPrefs, isFeatureOn } from '../services/appPrefs';
import { updateAppPrefs } from '../services/appPrefsRepo';
import { computeShiftMetrics, getOrderReturnSummary } from '../services/mathEngine';
import {
  addToPracticeCart,
  EMPTY_TRAINING,
  makePracticeReturn,
  makePracticeSale,
  PRACTICE_STEPS,
  startPracticeShift,
  type TrainingState,
} from '../services/training';

const tenant = {
  id: 'cccccccc-0000-4000-8000-000000000002',
  slug: 'shop',
  vat_mode: 'exclusive',
  vat_rate: 15,
  currency_code: 'SAR',
  zatca_config: {},
} as unknown as Tenant;
const staff = { id: 's1', name: 'سارة', role: 'cashier' } as unknown as StaffMember;
const cake = { id: 'p1', name_ar: 'كيك', name_en: '', emoji: '🎂', price: 20, cost: 8 } as unknown as Product;

describe('activity question at signup', () => {
  beforeEach(async () => {
    await Promise.all([db.tenants.clear(), db.sync_outbox.clear()]);
  });

  it('has a setup for every activity and never drops expenses', () => {
    for (const type of BUSINESS_TYPES) {
      expect(BUSINESS_SETUP[type].on).toContain('expenses');
      const beginner = getStarterPrefs(type, 'simple');
      expect(beginner.pos_view).toBe('simple');
      expect(beginner.off).toHaveLength(FEATURE_SWITCHES.length - BUSINESS_SETUP[type].on.length);
      expect(getStarterPrefs(type, 'pro')).toMatchObject({ pos_view: 'pro', off: [], activities: [BUSINESS_SETUP[type].id] });
    }
  });

  it('saves the choice and sends it to the cloud', async () => {
    await db.tenants.put(tenant);
    await updateAppPrefs(tenant, (p) => ({ ...p, ...getStarterPrefs('بقالة وتموينات', 'simple') }));
    const saved = await db.tenants.get(tenant.id);
    expect(isFeatureOn(saved, 'weightSales')).toBe(true);
    expect(isFeatureOn(saved, 'production')).toBe(false);
    expect(await db.sync_outbox.count()).toBe(1);
  });
});

describe('training', () => {
  it('gives real totals through a whole practice day', () => {
    const shift = startPracticeShift(tenant, staff, 100);
    let cart: OrderItem[] = [];
    cart = addToPracticeCart(cart, cake);
    cart = addToPracticeCart(cart, cake);
    expect(cart).toHaveLength(1);
    const base = { tenant, staff, shift, cart, decimals: 2 };
    const cash = makePracticeSale({ ...base, method: 'cash', number: 1 });
    const card = makePracticeSale({ ...base, method: 'card', number: 2 });
    expect(cash.total).toBe(46);

    const row = { ...cart[0], item_key: 'p1', max_qty: 2, return_qty: 1 };
    const back = makePracticeReturn({
      order: cash,
      draftItems: [row],
      refundMethod: 'cash',
      reason: '',
      previous: [],
      decimals: 2,
    });
    expect(back.total).toBe(23);
    expect(getOrderReturnSummary(cash, [back]).isFullyReturned).toBe(false);
    // 100 in the drawer + 46 cash sale - 23 returned; the card sale stays out of the drawer
    expect(computeShiftMetrics(shift, [cash, card], [back], 2).expected_cash).toBe(123);

    const state: TrainingState = { shift, orders: [cash, card], returns: [back], closed: true };
    expect(PRACTICE_STEPS.every((s) => s.done(state))).toBe(true);
    expect(PRACTICE_STEPS.some((s) => s.done(EMPTY_TRAINING))).toBe(false);
  });

  it('has no way to save anything', () => {
    for (const file of ['src/services/training.ts', 'src/features/start/TrainingPage.tsx']) {
      const src = readFileSync(file, 'utf8');
      expect(src).not.toMatch(/db\/dexie|opsStore|posStore|financeStore|writeWithOutbox|supabase|syncStore|localStorage/);
    }
  });
});
