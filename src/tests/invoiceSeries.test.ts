import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ZATCA_GENESIS_PIH } from '../contracts/constants';
import type { Tenant } from '../contracts/types';

const rows = new Map<string, { details: string }>();
let online = true;
vi.mock('../services/supabaseClient', () => ({
  isSupabaseConfigured: () => true,
  getSupabaseClient: () => ({
    from: () => ({
      insert: async (row: { id: string; details: string }) => {
        if (!online) return { error: { code: '', message: 'Failed to fetch' } };
        if (rows.has(row.id)) return { error: { code: '23505' } };
        rows.set(row.id, row);
        return { error: null };
      },
      select: () => ({
        eq: (_: string, id: string) => ({ maybeSingle: async () => ({ data: rows.get(id) ?? null }) }),
      }),
    }),
  }),
}));

const tenant = (icv = 0, pih = '') =>
  ({ id: 'shop-1', zatca_config: { icv, last_pih: pih } }) as unknown as Tenant;

/** Every device has its own storage and its own copy of the module */
async function newDevice() {
  const store = new Map<string, string>();
  const use = () =>
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    });
  use();
  vi.resetModules();
  const mod = await import('../services/invoiceSeries');
  return { mod, use };
}

beforeEach(() => {
  rows.clear();
  online = true;
});

describe('invoice series per device', () => {
  it('keeps INV-1001 on the first device and gives every other device its own numbers and chain', async () => {
    const a = await newDevice();
    const a1 = await a.mod.nextDocStamp(tenant(7, 'H7'), 'INV-', [{ number: 'INV-1007', icv: 7, hash: 'H7' }]);
    expect([a1.number, a1.icv, a1.pih, a1.isMain]).toEqual(['INV-1008', 8, 'H7', true]);
    a1.commit('H8');

    const known = [{ number: 'INV-1007', icv: 7, hash: 'H7' }];
    const b = await newDevice();
    const b1 = await b.mod.nextDocStamp(tenant(7, 'H7'), 'INV-', known);
    expect([b1.number, b1.icv, b1.pih, b1.isMain]).toEqual(['INV-2-1001', 1, ZATCA_GENESIS_PIH, false]);
    b1.commit('B1');
    const b2 = await b.mod.nextDocStamp(tenant(7, 'H7'), 'CN-', known);
    expect([b2.number, b2.icv, b2.pih]).toEqual(['CN-2-1001', 2, 'B1']);

    // The main device ignores the other device's documents and a shop counter moved by it
    a.use();
    const a2 = await a.mod.nextDocStamp(tenant(90, 'OTHER'), 'INV-', [
      ...known,
      { number: 'INV-2-1050', icv: 90, hash: 'OTHER' },
    ]);
    expect([a2.number, a2.icv, a2.pih]).toEqual(['INV-1009', 9, 'H8']);
  });

  it('never shares a number when a new device starts offline, then takes its place once online', async () => {
    const a = await newDevice();
    await a.mod.ensureInvoiceSeries('shop-1');
    const b = await newDevice();
    online = false;
    const temp = await b.mod.nextDocStamp(tenant(), 'INV-', []);
    expect(temp.number).toMatch(/^INV-[A-Z]{4}-1001$/);
    temp.commit('T1');
    online = true;
    const next = await b.mod.nextDocStamp(tenant(), 'INV-', []);
    expect([next.number, next.icv]).toEqual(['INV-2-1001', 1]);
  });

  it('claims one place even when asked twice, and starts counting again after a wipe', async () => {
    const a = await newDevice();
    await Promise.all([a.mod.ensureInvoiceSeries('shop-1'), a.mod.ensureInvoiceSeries('shop-1')]);
    expect(rows.size).toBe(1);
    (await a.mod.nextDocStamp(tenant(), 'INV-', [])).commit('X');
    a.mod.resetDeviceChain('shop-1');
    expect((await a.mod.nextDocStamp(tenant(), 'INV-', [])).number).toBe('INV-1001');
  });
});

describe('checks that read numbers', () => {
  it('verifies each device chain on its own', async () => {
    const { verifyZatcaHashChain } = await import('../services/mathEngine');
    const doc = (number: string, zatca_icv: number, zatca_pih: string, zatca_hash: string) => ({
      number, zatca_icv, zatca_pih, zatca_hash,
    });
    const good = [
      doc('INV-1001', 1, ZATCA_GENESIS_PIH, 'a1'), doc('CN-1001', 2, 'a1', 'a2'),
      doc('INV-2-1001', 1, ZATCA_GENESIS_PIH, 'b1'), doc('INV-2-1002', 2, 'b1', 'b2'),
    ];
    expect(verifyZatcaHashChain(good)).toEqual({ valid: true, count: 4 });
    const bad = [...good.slice(0, 3), doc('INV-2-1002', 2, 'changed', 'b2')];
    expect(verifyZatcaHashChain(bad)).toMatchObject({ valid: false, brokenDocNumber: 'INV-2-1002' });
  });
});
