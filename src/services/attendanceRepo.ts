import type { AttendanceRecord, Tenant } from '../contracts/types';
import { db, deleteWithOutbox, writeWithOutbox } from '../db/dexie';
import { attendanceKey, getAttendanceConfig, isStillOpen, scheduleFor, workDateFor } from './attendance';
import { generateUuidV4 } from './crypto';

const DOUBLE_TAP_MS = 2 * 60_000;

export async function saveAttendance(record: AttendanceRecord): Promise<void> {
  await writeWithOutbox({
    table: db.staff_attendance,
    record: { ...record, updated_at: new Date().toISOString() },
    tenantId: record.tenant_id,
    entityType: 'staff_attendance',
  });
}

export async function deleteAttendance(record: AttendanceRecord): Promise<void> {
  await deleteWithOutbox({
    table: db.staff_attendance,
    id: record.id,
    tenantId: record.tenant_id,
    entityType: 'staff_attendance',
  });
}

/** Clocks the person out when they are in, otherwise clocks them in */
export async function punch(params: {
  tenant: Tenant;
  branchId: string;
  staffId: string | null;
  name: string;
  recordedBy: string;
  now?: Date;
}): Promise<'in' | 'out'> {
  const { tenant, branchId, staffId, name, recordedBy, now = new Date() } = params;
  const key = attendanceKey(staffId, name);
  const nowIso = now.toISOString();
  const own = (await db.staff_attendance.where('tenant_id').equals(tenant.id).toArray()).filter(
    (r) => r.kind === 'work' && attendanceKey(r.staff_id, r.employee_name) === key
  );
  const lastPunch = Math.max(0, ...own.flatMap((r) => [r.check_in, r.check_out]).map((t) => (t ? Date.parse(t) : 0)));
  if (now.getTime() - lastPunch < DOUBLE_TAP_MS) {
    throw new Error(`سُجّلت حركة لـ ${name} قبل أقل من دقيقتين. انتظر قليلاً ثم أعد المحاولة.`);
  }

  const open = own.find((r) => isStillOpen(r, now));
  if (open) {
    await saveAttendance({ ...open, check_out: nowIso, recorded_by: recordedBy });
    return 'out';
  }
  await saveAttendance({
    id: generateUuidV4(),
    tenant_id: tenant.id,
    branch_id: branchId,
    staff_id: staffId,
    employee_name: name,
    work_date: workDateFor(now, scheduleFor(getAttendanceConfig(tenant), key)),
    kind: 'work',
    check_in: nowIso,
    check_out: null,
    note: '',
    recorded_by: recordedBy,
    created_at: nowIso,
    updated_at: nowIso,
  });
  return 'in';
}
