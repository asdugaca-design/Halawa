import type { AttendanceConfig, AttendancePersonConfig, AttendanceRecord, Tenant } from '../contracts/types';
import { bytesToHex, sha256BytesSync } from './crypto';
import { toLocalDateIso } from './formatters';
import { roundMoney } from './mathEngine';
import { normalizeArabicTextForMatch } from './purchaseOcr';

/**
 * Attendance rules: a day belongs to the date the person clocked in (night shifts stay on one day).
 * Daily wage = salary / 30, hourly wage = daily wage / scheduled hours.
 */
export const DEFAULT_ATTENDANCE: AttendanceConfig = {
  start: '08:00',
  end: '17:00',
  grace_minutes: 10,
  off_days: [5],
  overtime_multiplier: 1.5,
  deduct_late: true,
  deduct_absence: true,
  pay_overtime: true,
  counted_from: '',
  people: {},
};

const DAY_MIN = 24 * 60;

export function getAttendanceConfig(tenant: Pick<Tenant, 'zatca_config'>): AttendanceConfig {
  const raw = tenant.zatca_config?.attendance;
  return raw ? { ...DEFAULT_ATTENDANCE, ...raw, people: raw.people || {} } : DEFAULT_ATTENDANCE;
}

export interface Schedule {
  startMin: number;
  /** Minutes from the start of the work date; above 1440 when the shift ends after midnight */
  endMin: number;
  offDays: number[];
}

const toMin = (hhmm: string): number => {
  const [h, m] = hhmm.split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
};

export function scheduleFor(cfg: AttendanceConfig, employeeKey: string): Schedule {
  const own: AttendancePersonConfig = cfg.people[employeeKey] || {};
  const startMin = toMin(own.start || cfg.start);
  let endMin = toMin(own.end || cfg.end);
  if (endMin <= startMin) endMin += DAY_MIN;
  return { startMin, endMin, offDays: own.off_days || cfg.off_days };
}

function shiftDate(iso: string, days: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  return toLocalDateIso(new Date(y, m - 1, d + days));
}

/** Clocking in after midnight during a night shift counts for the evening it started */
export function workDateFor(now: Date, schedule: Schedule): string {
  const today = toLocalDateIso(now);
  const nowMin = now.getHours() * 60 + now.getMinutes();
  return schedule.endMin > DAY_MIN && nowMin < schedule.endMin - DAY_MIN ? shiftDate(today, -1) : today;
}

/** Minutes between midnight of the work date and a timestamp */
function minutesOn(workDate: string, iso: string): number {
  const [y, m, d] = workDate.split('-').map(Number);
  return Math.floor((new Date(iso).getTime() - new Date(y, m - 1, d).getTime()) / 60_000);
}

const MAX_SHIFT_MS = 16 * 60 * 60_000;

/** An open clock-in older than 16 hours is a forgotten clock-out, not a running shift */
export function isStillOpen(r: AttendanceRecord, now: Date): boolean {
  return (
    r.kind === 'work' && Boolean(r.check_in) && !r.check_out && now.getTime() - new Date(r.check_in!).getTime() < MAX_SHIFT_MS
  );
}

/** Turns typed times into timestamps, moving past-midnight times of a night shift to the next day */
export function toTimestamps(
  workDate: string,
  inTime: string,
  outTime: string,
  schedule: Schedule
): { check_in: string; check_out: string | null } {
  const [y, m, d] = workDate.split('-').map(Number);
  const at = (minutes: number) => new Date(y, m - 1, d, 0, minutes).toISOString();
  let inMin = toMin(inTime);
  if (schedule.endMin > DAY_MIN && inMin < schedule.endMin - DAY_MIN) inMin += DAY_MIN;
  if (!outTime) return { check_in: at(inMin), check_out: null };
  let outMin = toMin(outTime);
  while (outMin <= inMin) outMin += DAY_MIN;
  return { check_in: at(inMin), check_out: at(outMin) };
}

export type AttendanceDayState = 'present' | 'absent' | 'leave' | 'off' | 'open' | 'missing_out' | 'pending';

export interface AttendanceDay {
  date: string;
  state: AttendanceDayState;
  records: AttendanceRecord[];
  lateMinutes: number;
  earlyMinutes: number;
  overtimeMinutes: number;
}

export interface AttendanceEmployee {
  key: string;
  staffId: string | null;
  name: string;
  role: string;
  baseSalary: number;
  /** Date of the first attendance record; empty when there is none */
  since: string;
}

export interface AttendanceMonthRow extends AttendanceEmployee {
  days: AttendanceDay[];
  presentDays: number;
  absentDays: number;
  leaveDays: number;
  missingOutDays: number;
  lateMinutes: number;
  earlyMinutes: number;
  overtimeMinutes: number;
  deduction: number;
  bonus: number;
}

export function computeAttendanceDay(
  date: string,
  records: AttendanceRecord[],
  cfg: AttendanceConfig,
  schedule: Schedule,
  now: Date,
  countedFrom: string
): AttendanceDay {
  const today = toLocalDateIso(now);
  const [y, m, d] = date.split('-').map(Number);
  const isOff = schedule.offDays.includes(new Date(y, m - 1, d).getDay());
  const day: AttendanceDay = { date, state: 'pending', records, lateMinutes: 0, earlyMinutes: 0, overtimeMinutes: 0 };
  const work = records
    .filter((r) => r.kind === 'work' && r.check_in)
    .sort((a, b) => a.check_in!.localeCompare(b.check_in!));

  if (work.length === 0) {
    if (records.some((r) => r.kind === 'leave')) day.state = 'leave';
    else if (isOff) day.state = 'off';
    else if (countedFrom && date >= countedFrom && date < today) day.state = 'absent';
    return day;
  }

  const first = minutesOn(date, work[0].check_in!);
  if (!isOff && first - schedule.startMin > cfg.grace_minutes) day.lateMinutes = first - schedule.startMin;

  if (work.some((r) => !r.check_out)) {
    day.state = work.some((r) => !r.check_out && !isStillOpen(r, now)) ? 'missing_out' : 'open';
    return day;
  }
  day.state = 'present';
  if (isOff) {
    day.overtimeMinutes = work.reduce(
      (s, r) => s + Math.max(0, minutesOn(date, r.check_out!) - minutesOn(date, r.check_in!)),
      0
    );
    return day;
  }
  const last = Math.max(...work.map((r) => minutesOn(date, r.check_out!)));
  if (schedule.endMin - last > cfg.grace_minutes) {
    day.earlyMinutes = schedule.endMin - Math.max(last, schedule.startMin);
  }
  // Arriving after the scheduled end is one long delay, never more than a full day
  day.lateMinutes = Math.min(day.lateMinutes, schedule.endMin - schedule.startMin);
  if (last - schedule.endMin > cfg.grace_minutes) day.overtimeMinutes = last - Math.max(schedule.endMin, first);
  return day;
}

export function computeAttendanceMonth(params: {
  month: string;
  now: Date;
  employees: AttendanceEmployee[];
  records: AttendanceRecord[];
  config: AttendanceConfig;
  decimals?: number;
}): AttendanceMonthRow[] {
  const { month, now, records, config, decimals = 2 } = params;
  const employees = params.employees.filter((e) => !config.people[e.key]?.skip);
  const [y, m] = month.split('-').map(Number);
  const count = new Date(y, m, 0).getDate();
  const dates = Array.from({ length: count }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`).filter(
    (d) => d <= toLocalDateIso(now)
  );

  return employees.map((emp) => {
    const schedule = scheduleFor(config, emp.key);
    const own = records.filter((r) => attendanceKey(r.staff_id, r.employee_name) === emp.key);
    // Nobody is absent before their first recorded day, or before the owner set the hours
    const countedFrom =
      config.counted_from && emp.since ? (emp.since > config.counted_from ? emp.since : config.counted_from) : '';
    const days = dates.map((date) =>
      computeAttendanceDay(date, own.filter((r) => r.work_date === date), config, schedule, now, countedFrom)
    );
    const sum = (pick: (d: AttendanceDay) => number) => days.reduce((s, d) => s + pick(d), 0);
    const absentDays = days.filter((d) => d.state === 'absent').length;
    const lateMinutes = sum((d) => d.lateMinutes);
    const earlyMinutes = sum((d) => d.earlyMinutes);
    const overtimeMinutes = sum((d) => d.overtimeMinutes);

    const daily = emp.baseSalary / 30;
    const perMinute = daily / (schedule.endMin - schedule.startMin);
    const deduction =
      (config.deduct_absence ? absentDays * daily : 0) +
      (config.deduct_late ? (lateMinutes + earlyMinutes) * perMinute : 0);
    return {
      ...emp,
      days,
      presentDays: days.filter((d) => d.state === 'present' || d.state === 'open' || d.state === 'missing_out').length,
      absentDays,
      leaveDays: days.filter((d) => d.state === 'leave').length,
      missingOutDays: days.filter((d) => d.state === 'missing_out').length,
      lateMinutes,
      earlyMinutes,
      overtimeMinutes,
      deduction: roundMoney(Math.min(deduction, emp.baseSalary), decimals),
      bonus: roundMoney(config.pay_overtime ? overtimeMinutes * perMinute * config.overtime_multiplier : 0, decimals),
    };
  });
}

/** Same key the payroll sheet uses, so both screens talk about the same person */
export function attendanceKey(staffId: string | null, name: string): string {
  return staffId ? `staff:${staffId}` : `emp:${normalizeArabicTextForMatch(name)}`;
}

export function formatMinutes(total: number): string {
  const h = Math.floor(total / 60);
  const m = Math.round(total % 60);
  if (h === 0) return `${m} د`;
  return m === 0 ? `${h} س` : `${h} س ${m} د`;
}

export function describeDeduction(row: AttendanceMonthRow, cfg: AttendanceConfig): string {
  const parts = [
    cfg.deduct_absence && row.absentDays > 0 ? `غياب ${row.absentDays} يوم` : '',
    cfg.deduct_late && row.lateMinutes > 0 ? `تأخير ${formatMinutes(row.lateMinutes)}` : '',
    cfg.deduct_late && row.earlyMinutes > 0 ? `انصراف مبكر ${formatMinutes(row.earlyMinutes)}` : '',
  ].filter(Boolean);
  return `من الحضور: ${parts.join('، ')}`;
}

/** One payroll row per person, month, and type: posting again updates it instead of adding another */
export function attendancePayrollId(
  tenantId: string,
  employeeKey: string,
  month: string,
  type: 'deduction' | 'bonus'
): string {
  const h = bytesToHex(
    sha256BytesSync(new TextEncoder().encode(`attendance-payroll:${tenantId}:${employeeKey}:${month}:${type}`))
  );
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
