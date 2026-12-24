import type { DailyClosing } from '../contracts/types';
import { db, writeWithOutbox } from '../db/dexie';
import { computeDailyClose, dailyClosingId, type DailyClose, type DailyCloseData } from './dailyClose';
import { roundMoney } from './mathEngine';

type SharedRecords = Pick<
  DailyCloseData,
  'orders' | 'creditNotes' | 'customerPayments' | 'shifts' | 'expenses' | 'purchases'
>;

/** Pass records just read from this device to avoid reading every invoice twice */
export async function loadDailyCloseData(tenantId: string, known?: SharedRecords): Promise<DailyCloseData> {
  const [shared, tableTabs, closings, unsyncedCount] = await Promise.all([
    known || readShared(tenantId),
    db.table_tabs.where('tenant_id').equals(tenantId).toArray(),
    db.daily_closings.where('tenant_id').equals(tenantId).toArray(),
    db.sync_outbox.where('tenant_id').equals(tenantId).count(),
  ]);
  const { orders, creditNotes, customerPayments, shifts, expenses, purchases } = shared;
  return { orders, creditNotes, customerPayments, shifts, expenses, purchases, tableTabs, closings, unsyncedCount };
}

async function readShared(tenantId: string): Promise<SharedRecords> {
  const [orders, creditNotes, customerPayments, shifts, expenses, purchases] = await Promise.all([
    db.orders.where('tenant_id').equals(tenantId).toArray(),
    db.credit_notes.where('tenant_id').equals(tenantId).toArray(),
    db.customer_payments.where('tenant_id').equals(tenantId).toArray(),
    db.shifts.where('tenant_id').equals(tenantId).toArray(),
    db.expenses.where('tenant_id').equals(tenantId).toArray(),
    db.purchases.where('tenant_id').equals(tenantId).toArray(),
  ]);
  return { orders, creditNotes, customerPayments, shifts, expenses, purchases };
}

export interface CloseDayInput {
  tenantId: string;
  branchId: string;
  date: string;
  terminalCardTotal: number;
  handedOver: number;
  note: string;
  actorName: string;
  /** What the person saw on screen; closing stops if the records moved since */
  reviewed: DailyClose;
  decimals?: number;
}

export async function closeDay(input: CloseDayInput): Promise<DailyClosing> {
  const dec = input.decimals ?? 2;
  const data = await loadDailyCloseData(input.tenantId);
  const now = computeDailyClose(data, input.branchId, input.date, dec);
  if (now.blocked) throw new Error('أغلق الوردية وعدّ النقد قبل قفل اليوم.');
  if (JSON.stringify(now.snapshot) !== JSON.stringify(input.reviewed.snapshot)) {
    throw new Error('وصلت حركة جديدة أثناء المراجعة. راجع الأرقام المحدّثة ثم اقفل.');
  }
  const existing = await db.daily_closings.get(dailyClosingId(input.branchId, input.date));
  if (existing?.status === 'closed') throw new Error('هذا اليوم مقفل بالفعل.');

  const cardDifference = roundMoney(input.terminalCardTotal - now.card.expected, dec);
  const handedOver = roundMoney(Math.min(Math.max(0, input.handedOver), now.cash.counted), dec);
  const nowIso = new Date().toISOString();
  const note = input.note.trim();
  const record: DailyClosing = {
    id: dailyClosingId(input.branchId, input.date),
    tenant_id: input.tenantId,
    branch_id: input.branchId,
    business_date: input.date,
    status: 'closed',
    matched: now.recordsClean && now.cash.difference === 0 && cardDifference === 0,
    cash_difference: now.cash.difference,
    terminal_card_total: roundMoney(input.terminalCardTotal, dec),
    card_difference: cardDifference,
    handed_over: handedOver,
    left_in_drawer: roundMoney(now.cash.counted - handedOver, dec),
    note,
    snapshot: now.snapshot,
    history: [...(existing?.history || []), { at: nowIso, by: input.actorName, action: 'closed', note }],
    closed_by_name: input.actorName,
    closed_at: nowIso,
    created_at: existing?.created_at || nowIso,
    updated_at: nowIso,
  };
  await writeWithOutbox({
    table: db.daily_closings,
    record,
    tenantId: input.tenantId,
    entityType: 'daily_closing',
  });
  return record;
}

export async function reopenDay(closing: DailyClosing, actorName: string, reason: string): Promise<DailyClosing> {
  const note = reason.trim();
  if (!note) throw new Error('اكتب سبب إعادة فتح اليوم.');
  const nowIso = new Date().toISOString();
  const record: DailyClosing = {
    ...closing,
    status: 'reopened',
    history: [...(closing.history || []), { at: nowIso, by: actorName, action: 'reopened', note }],
    updated_at: nowIso,
  };
  await writeWithOutbox({
    table: db.daily_closings,
    record,
    tenantId: closing.tenant_id,
    entityType: 'daily_closing',
  });
  return record;
}
