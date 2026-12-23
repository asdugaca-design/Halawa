import 'fake-indexeddb/auto';
import { beforeAll, describe, expect, it } from 'vitest';
import { db, DEMO_IDS, seedInitialDemoDataIfEmpty, writeWithOutbox } from './dexie';
import { computeNextRetryDelayMs } from './syncOutbox';
import { verifyPinHash } from '../services/crypto';
import type { Expense } from '../contracts/types';

describe('Dexie Offline Engine & SyncOutbox', () => {
  beforeAll(async () => {
    await db.open();
    await seedInitialDemoDataIfEmpty();
  });

  it('seeds multi-tenant demo data with SHA-256 hashed PINs (no plain text PIN)', async () => {
    const tenants = await db.tenants.toArray();
    expect(tenants.length).toBeGreaterThanOrEqual(2);

    const cashier = await db.staff_members.get(DEMO_IDS.STAFF_CASHIER_1);
    expect(cashier).toBeDefined();
    expect(cashier?.pin_hash).not.toBe('1111');
    expect(cashier?.pin_hash.length).toBeGreaterThanOrEqual(32);
    expect(await verifyPinHash('1111', cashier!.pin_hash, DEMO_IDS.TENANT_ALASALAH)).toBe(true);
    expect(await verifyPinHash('9999', cashier!.pin_hash, DEMO_IDS.TENANT_ALASALAH)).toBe(false);
  });

  it('writes domain record and sync_outbox entry atomically in a single transaction', async () => {
    const exp: Expense = {
      id: '99999999-9999-4999-8999-999999999001',
      client_event_id: '99999999-9999-4999-8999-999999999002',
      tenant_id: DEMO_IDS.TENANT_ALASALAH,
      branch_id: DEMO_IDS.BRANCH_MAIN_1,
      title: 'صيانة طاحونة قهوة',
      category: 'صيانة',
      amount: 150,
      expense_date: '2026-11-29',
      notes: 'تجربة محلية',
      created_at: new Date().toISOString(),
    };

    const eventId = await writeWithOutbox({
      table: db.expenses,
      record: exp,
      tenantId: exp.tenant_id,
      entityType: 'expense',
      clientEventId: exp.client_event_id,
    });

    const savedExp = await db.expenses.get(exp.id);
    const outbox = await db.sync_outbox.where('client_event_id').equals(eventId).first();

    expect(savedExp?.title).toBe('صيانة طاحونة قهوة');
    expect(outbox).toBeDefined();
    expect(outbox?.status).toBe('pending');
    expect(outbox?.entity_type).toBe('expense');
  });

  it('calculates bounded exponential backoff delays', () => {
    expect(computeNextRetryDelayMs(0)).toBe(1500);
    expect(computeNextRetryDelayMs(1)).toBe(3000);
    expect(computeNextRetryDelayMs(3)).toBe(12000);
    expect(computeNextRetryDelayMs(20)).toBe(60000);
  });
});
