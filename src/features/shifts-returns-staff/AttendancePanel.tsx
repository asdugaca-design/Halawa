import { liveQuery } from 'dexie';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Modal } from '../../components/ui';
import type { AttendanceRecord, Branch, StaffMember, StaffPayrollEntry, Tenant } from '../../contracts/types';
import { db } from '../../db/dexie';
import {
  attendanceKey,
  attendancePayrollId,
  computeAttendanceMonth,
  describeDeduction,
  formatMinutes,
  getAttendanceConfig,
  isStillOpen,
  scheduleFor,
  toTimestamps,
  type AttendanceDay,
  type AttendanceMonthRow,
} from '../../services/attendance';
import { deleteAttendance, punch, saveAttendance } from '../../services/attendanceRepo';
import { generateUuidV4 } from '../../services/crypto';
import { toLocalDateIso } from '../../services/formatters';
import { formatMoney, getCurrencyInfo } from '../../services/mathEngine';
import { normalizeAsciiDigits } from '../../services/phoneAuth';
import { buildMonthlyPayrollSummary, type MonthlyEmployeePayrollRow } from '../../services/workshopControl';
import { isFeatureOn } from '../../services/appPrefs';
import { useAuthStore } from '../../stores/authStore';
import { useFinanceStore } from '../../stores/financeStore';
import { useUiStore } from '../../stores/uiStore';
import { AttendanceSettingsModal } from './AttendanceSettingsModal';

interface AttendancePanelProps {
  tenant: Tenant;
  branch: Branch;
  staff: StaffMember | null;
  staffList: StaffMember[];
  payrollEntries: StaffPayrollEntry[];
  /** Can record for others, correct records, and post to payroll */
  canManage: boolean;
  /** Working hours are saved with the business settings, which only the owner can change */
  canEditSettings: boolean;
}

const STATE_LABEL: Record<AttendanceDay['state'], { text: string; cls: string }> = {
  present: { text: 'حضر', cls: 'text-emerald-800' },
  open: { text: 'في العمل الآن', cls: 'text-forest' },
  missing_out: { text: 'لم يسجّل الانصراف', cls: 'text-amber-800' },
  absent: { text: 'غياب', cls: 'text-rose-700' },
  leave: { text: 'إجازة', cls: 'text-blue-700' },
  off: { text: 'إجازة أسبوعية', cls: 'text-gray-500' },
  pending: { text: 'لم يسجّل', cls: 'text-gray-500' },
};

const inputCls =
  'w-full h-10 px-3 bg-stoneBg border border-gray-200 rounded-xl font-extrabold focus:outline-none focus:border-forest';

const clock = (iso: string | null) =>
  iso ? new Date(iso).toLocaleTimeString('ar-EG-u-nu-latn', { hour: 'numeric', minute: '2-digit' }) : '—';
const inputTime = (iso: string | null) => {
  if (!iso) return '';
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

interface EditTarget {
  row: AttendanceMonthRow;
  record: AttendanceRecord | null;
  date: string;
}

export function AttendancePanel({
  tenant,
  branch,
  staff,
  staffList,
  payrollEntries,
  canManage,
  canEditSettings,
}: AttendancePanelProps) {
  const verifyStaffPin = useAuthStore((s) => s.verifyStaffPin);
  const savePayrollEntry = useFinanceStore((s) => s.savePayrollEntry);
  const deletePayrollEntry = useFinanceStore((s) => s.deletePayrollEntry);
  const showToast = useUiStore((s) => s.showToast);
  const openConfirm = useUiStore((s) => s.openConfirm);

  const [records, setRecords] = useState<AttendanceRecord[]>([]);
  const [now, setNow] = useState(() => new Date());
  const [month, setMonth] = useState(() => toLocalDateIso().slice(0, 7));
  const [pin, setPin] = useState('');
  const [pinMsg, setPinMsg] = useState<{ text: string; ok: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [edit, setEdit] = useState<EditTarget | null>(null);

  useEffect(() => {
    const sub = liveQuery(() => db.staff_attendance.where('tenant_id').equals(tenant.id).toArray()).subscribe({
      next: setRecords,
      error: () => showToast('تعذر قراءة سجل الحضور', 'rose'),
    });
    return () => sub.unsubscribe();
  }, [tenant.id, showToast]);

  useEffect(() => {
    const t = window.setInterval(() => setNow(new Date()), 60_000);
    return () => window.clearInterval(t);
  }, []);
  useEffect(() => setNow(new Date()), [records]);

  const dec = getCurrencyInfo(tenant.currency_code).decimals;
  const fmt = (v: number) => formatMoney(v, tenant.currency_code, tenant.currency_symbol);
  const config = useMemo(() => getAttendanceConfig(tenant), [tenant]);
  const today = toLocalDateIso(now);
  const actor = staff?.name || 'الإدارة';

  const payrollRows = useMemo(() => {
    const activeStaff = staffList.filter((s) => s.active);
    const summary = buildMonthlyPayrollSummary({ entries: payrollEntries, staffList: activeStaff, month, decimals: dec });
    return new Map(summary.employees.map((r) => [r.employeeKey, r]));
  }, [payrollEntries, staffList, month, dec]);

  const employees = useMemo(() => {
    const inactive = new Set(staffList.filter((s) => !s.active).map((s) => s.id));
    const map = new Map<string, { key: string; staffId: string | null; name: string; role: string; baseSalary: number; since: string }>();
    for (const r of payrollRows.values()) {
      if (r.staffId && inactive.has(r.staffId)) continue;
      map.set(r.employeeKey, {
        key: r.employeeKey,
        staffId: r.staffId,
        name: r.employeeName,
        role: r.employeeRole,
        baseSalary: r.baseSalary,
        since: '',
      });
    }
    for (const rec of records) {
      const key = attendanceKey(rec.staff_id, rec.employee_name);
      let emp = map.get(key);
      if (!emp) {
        // Someone who left still shows in the months they worked
        if (!rec.work_date.startsWith(month)) continue;
        const pay = payrollRows.get(key);
        emp = { key, staffId: rec.staff_id, name: rec.employee_name, role: '', baseSalary: pay?.baseSalary || 0, since: '' };
        map.set(key, emp);
      }
      if (!emp.since || rec.work_date < emp.since) emp.since = rec.work_date;
    }
    return [...map.values()];
  }, [payrollRows, records, staffList, month]);

  const rows = useMemo(
    () => computeAttendanceMonth({ month, now, employees, records, config, decimals: dec }),
    [month, now, employees, records, config, dec]
  );

  const run = async (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try {
      await work();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر تنفيذ العملية', 'rose');
    } finally {
      setBusy(false);
    }
  };

  const punchFor = async (staffId: string | null, name: string, recordedBy: string) => {
    const result = await punch({ tenant, branchId: branch.id, staffId, name, recordedBy });
    return `${result === 'in' ? '✅ تم تسجيل حضور' : '👋 تم تسجيل انصراف'} ${name} — ${clock(new Date().toISOString())}`;
  };

  const submitPin = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || !pin) return;
    setBusy(true);
    setPinMsg(null);
    try {
      const res = await verifyStaffPin(pin);
      if (!res.ok || !res.staff) throw new Error(res.error || '❌ رمز PIN غير صحيح');
      setPinMsg({ ok: true, text: await punchFor(res.staff.id, res.staff.name, res.staff.name) });
    } catch (err) {
      setPinMsg({ ok: false, text: err instanceof Error ? err.message : 'تعذر تسجيل الحضور' });
    } finally {
      setPin('');
      setBusy(false);
    }
  };

  const markLeave = (row: AttendanceMonthRow) =>
    run(async () => {
      const iso = new Date().toISOString();
      await saveAttendance({
        id: generateUuidV4(),
        tenant_id: tenant.id,
        branch_id: branch.id,
        staff_id: row.staffId,
        employee_name: row.name,
        work_date: today,
        kind: 'leave',
        check_in: null,
        check_out: null,
        note: '',
        recorded_by: actor,
        created_at: iso,
        updated_at: iso,
      });
      showToast(`تم تسجيل إجازة ${row.name} اليوم بدون خصم`, 'forest');
    });

  const postingOf = (row: AttendanceMonthRow) => {
    const pay = payrollRows.get(row.key);
    const find = (type: 'deduction' | 'bonus') =>
      payrollEntries.find((p) => p.id === attendancePayrollId(tenant.id, row.key, month, type));
    const deduction = find('deduction');
    const bonus = find('bonus');
    const same = (Number(deduction?.amount) || 0) === row.deduction && (Number(bonus?.amount) || 0) === row.bonus;
    const status = same
      ? deduction || bonus
        ? 'posted'
        : 'nothing'
      : !row.baseSalary
        ? 'no-salary'
        : pay?.isSettled
          ? 'paid'
          : deduction || bonus
            ? 'changed'
            : 'ready';
    return { pay, deduction, bonus, status } as const;
  };

  const postRow = async (row: AttendanceMonthRow) => {
    const { pay, deduction, bonus } = postingOf(row);
    const branchId =
      payrollEntries.find((p) => p.id === (pay as MonthlyEmployeePayrollRow | undefined)?.baseSalaryEntryId)?.branch_id ||
      branch.id;
    const lastDay = row.days[row.days.length - 1]?.date || today;
    for (const [type, amount, existing, notes] of [
      ['deduction', row.deduction, deduction, describeDeduction(row, config)],
      ['bonus', row.bonus, bonus, `من الحضور: ساعات إضافية ${formatMinutes(row.overtimeMinutes)}`],
    ] as const) {
      if (amount > 0) {
        await savePayrollEntry({
          id: attendancePayrollId(tenant.id, row.key, month, type),
          tenantId: tenant.id,
          branchId,
          staff_id: row.staffId,
          employee_name: row.name,
          employee_role: row.role,
          employee_phone: pay?.employeePhone || '',
          entry_type: type,
          payroll_month: month,
          entry_date: lastDay,
          amount,
          notes,
          actor_name: actor,
          decimals: dec,
        });
      } else if (existing) {
        await deletePayrollEntry(existing.id, tenant.id);
      }
    }
  };

  const configured = Boolean(config.counted_from);
  // With payroll switched off, attendance still shows the totals but posts nothing
  const postable = configured && isFeatureOn(tenant, 'payroll')
    ? rows.filter((r) => ['ready', 'changed'].includes(postingOf(r).status))
    : [];

  const confirmPost = (targets: AttendanceMonthRow[]) =>
    openConfirm({
      title: 'ترحيل الحضور إلى الرواتب',
      message:
        targets
          .map((r) => `${r.name}: خصم ${fmt(r.deduction)}، إضافي ${fmt(r.bonus)}`)
          .join(' — ') +
        (month === today.slice(0, 7) ? '. الشهر لم ينتهِ بعد، ويمكنك التحديث لاحقاً بدون تكرار.' : '.'),
      confirmLabel: 'ترحيل',
      onConfirm: async () => {
        for (const r of targets) await postRow(r);
        showToast('✅ أُضيفت الخصومات والإضافي إلى مسيّر الرواتب', 'forest');
      },
    });

  return (
    <div className="space-y-5">
      <form
        onSubmit={submitPin}
        className="bg-white rounded-2xl border border-gray-200 p-5 max-w-md mx-auto text-center space-y-3"
      >
        <h2 className="font-extrabold text-base text-gray-900">🕒 سجّل حضورك أو انصرافك</h2>
        <label htmlFor="att-pin" className="block text-xs font-bold text-gray-600">
          اكتب رمز PIN الخاص بك
        </label>
        <input
          id="att-pin"
          type="password"
          inputMode="numeric"
          autoComplete="off"
          dir="ltr"
          maxLength={8}
          value={pin}
          onChange={(e) => setPin(normalizeAsciiDigits(e.target.value).slice(0, 8))}
          placeholder="••••"
          className="w-full h-12 px-3 bg-stoneBg border border-gray-200 rounded-xl text-center text-xl font-mono font-extrabold tracking-widest focus:outline-none focus:border-forest"
        />
        <button type="submit" disabled={busy || !pin} className="btn btn-primary btn-lg w-full disabled:opacity-50">
          {busy ? 'جاري التسجيل...' : 'تسجيل'}
        </button>
        <p role="status" className={`text-sm font-extrabold ${pinMsg?.ok ? 'text-forest' : 'text-rose-700'}`}>
          {pinMsg?.text}
        </p>
      </form>

      {canManage && (
        <>
          {!configured && (
            <div className="bg-amber-50 border border-amber-300 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm font-bold text-amber-950">
                {canEditSettings
                  ? 'حدد مواعيد العمل أولاً، حتى يُحسب التأخير والغياب صح.'
                  : 'اطلب من المالك تحديد مواعيد العمل، حتى يُحسب التأخير والغياب صح.'}
              </p>
              {canEditSettings && (
                <button type="button" onClick={() => setSettingsOpen(true)} className="btn btn-primary btn-sm">
                  تحديد المواعيد
                </button>
              )}
            </div>
          )}

          <section className="bg-white rounded-2xl border border-gray-200 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-extrabold text-base text-gray-900">اليوم</h2>
              {canEditSettings && configured && (
                <button type="button" onClick={() => setSettingsOpen(true)} className="btn btn-secondary btn-sm">
                  ⚙️ مواعيد العمل
                </button>
              )}
            </div>
            <p className="text-xs text-gray-600">
              العامل الذي ليس له حساب يظهر هنا بعد إضافة راتبه الأساسي من «الرواتب والسلف».
            </p>
            <ul className="divide-y divide-gray-100">
              {employees
                .filter((e) => !config.people[e.key]?.skip)
                .map((emp) => {
                  const own = records.filter((r) => attendanceKey(r.staff_id, r.employee_name) === emp.key);
                  const running = own.find((r) => isStillOpen(r, now));
                  const todays = own.filter((r) => r.work_date === today);
                  const onLeave = todays.some((r) => r.kind === 'leave');
                  const last = running || todays.filter((r) => r.kind === 'work').at(-1);
                  const row = rows.find((r) => r.key === emp.key);
                  return (
                    <li key={emp.key} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                      <div>
                        <p className="font-extrabold text-sm text-gray-900">{emp.name}</p>
                        <p className="text-xs text-gray-600">
                          {last
                            ? `حضور ${clock(last.check_in)}${last.check_out ? ` • انصراف ${clock(last.check_out)}` : ' • في العمل الآن'}`
                            : onLeave
                              ? 'إجازة اليوم'
                              : 'لم يسجّل اليوم'}
                        </p>
                      </div>
                      <div className="flex gap-1.5">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            void run(async () => showToast(await punchFor(emp.staffId, emp.name, actor), 'forest'))
                          }
                          className={`btn btn-sm ${running ? 'btn-secondary' : 'btn-primary'}`}
                        >
                          {running ? 'انصراف' : 'حضور'}
                        </button>
                        {!last && !onLeave && row && (
                          <button type="button" disabled={busy} onClick={() => void markLeave(row)} className="btn btn-ghost btn-sm">
                            إجازة
                          </button>
                        )}
                      </div>
                    </li>
                  );
                })}
            </ul>
          </section>

          <section className="bg-white rounded-2xl border border-gray-200 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-extrabold text-base text-gray-900">ملخص الشهر والرواتب</h2>
              <div className="flex items-center gap-2">
                <input
                  type="month"
                  aria-label="الشهر"
                  value={month}
                  max={today.slice(0, 7)}
                  onChange={(e) => e.target.value && setMonth(e.target.value)}
                  className="h-9 px-2 bg-stoneBg border border-gray-200 rounded-xl font-bold text-sm"
                />
                {postable.length > 0 && (
                  <button type="button" onClick={() => confirmPost(postable)} className="btn btn-primary btn-sm">
                    ترحيل الكل ({postable.length})
                  </button>
                )}
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-sm text-right">
                <thead className="text-xs text-gray-600">
                  <tr>
                    {['الموظف', 'حضور', 'غياب', 'تأخير', 'انصراف مبكر', 'إضافي', 'الخصم', 'المستحق', ''].map((h, i) => (
                      <th key={i} className="p-2 font-bold whitespace-nowrap">{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => {
                    const { status } = postingOf(row);
                    return (
                      <tr key={row.key} className="border-t border-gray-100 align-middle">
                        <td className="p-2">
                          <button
                            type="button"
                            onClick={() => setOpenKey(row.key)}
                            className="font-extrabold text-forest underline underline-offset-4"
                          >
                            {row.name}
                          </button>
                          {row.missingOutDays > 0 && (
                            <p className="text-xs font-bold text-amber-800">{row.missingOutDays} يوم بدون انصراف</p>
                          )}
                        </td>
                        <td className="p-2">{row.presentDays}</td>
                        <td className="p-2">{row.absentDays}</td>
                        <td className="p-2 whitespace-nowrap">{formatMinutes(row.lateMinutes)}</td>
                        <td className="p-2 whitespace-nowrap">{formatMinutes(row.earlyMinutes)}</td>
                        <td className="p-2 whitespace-nowrap">{formatMinutes(row.overtimeMinutes)}</td>
                        <td className="p-2 whitespace-nowrap font-bold text-rose-700">{fmt(row.deduction)}</td>
                        <td className="p-2 whitespace-nowrap font-bold text-emerald-800">{fmt(row.bonus)}</td>
                        <td className="p-2 whitespace-nowrap text-xs font-bold">
                          {!configured || status === 'nothing' ? null : status === 'posted' ? (
                            <span className="text-emerald-800">✅ مُرحّل</span>
                          ) : status === 'paid' ? (
                            <span className="text-amber-800">الراتب صُرف، راجع الفرق يدوياً</span>
                          ) : status === 'no-salary' ? (
                            <span className="text-gray-600">أضف الراتب الأساسي</span>
                          ) : (
                            <button type="button" onClick={() => confirmPost([row])} className="btn btn-soft btn-sm">
                              {status === 'changed' ? 'تحديث الراتب' : 'ترحيل للراتب'}
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p className="text-xs text-gray-600">اضغط على اسم الموظف لمراجعة أيامه أو تصحيحها.</p>
          </section>
        </>
      )}

      <DaysModal
        row={rows.find((r) => r.key === openKey) || null}
        onClose={() => setOpenKey(null)}
        onEdit={(row, date, record) => setEdit({ row, date, record })}
      />
      <EditModal
        target={edit}
        onClose={() => setEdit(null)}
        tenant={tenant}
        branchId={branch.id}
        actor={actor}
      />
      <AttendanceSettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        tenant={tenant}
        people={employees.map((e) => ({ key: e.key, name: e.name }))}
      />
    </div>
  );
}

function DaysModal({
  row,
  onClose,
  onEdit,
}: {
  row: AttendanceMonthRow | null;
  onClose: () => void;
  onEdit: (row: AttendanceMonthRow, date: string, record: AttendanceRecord | null) => void;
}) {
  return (
    <Modal open={Boolean(row)} onClose={onClose} title={row ? `أيام ${row.name}` : ''} maxWidthClass="max-w-xl">
      <ul className="divide-y divide-gray-100 text-sm">
        {[...(row?.days || [])].reverse().map((d) => (
          <li key={d.date} className="py-2 flex items-start justify-between gap-3">
            <div>
              <p className="font-extrabold" dir="ltr">{d.date}</p>
              <p className={`text-xs font-bold ${STATE_LABEL[d.state].cls}`}>{STATE_LABEL[d.state].text}</p>
              {(d.lateMinutes > 0 || d.earlyMinutes > 0 || d.overtimeMinutes > 0) && (
                <p className="text-xs text-gray-700">
                  {[
                    d.lateMinutes > 0 && `تأخير ${formatMinutes(d.lateMinutes)}`,
                    d.earlyMinutes > 0 && `انصراف مبكر ${formatMinutes(d.earlyMinutes)}`,
                    d.overtimeMinutes > 0 && `إضافي ${formatMinutes(d.overtimeMinutes)}`,
                  ]
                    .filter(Boolean)
                    .join('، ')}
                </p>
              )}
            </div>
            <div className="flex flex-col items-end gap-1">
              {d.records.map((r) => (
                <button key={r.id} type="button" onClick={() => row && onEdit(row, d.date, r)} className="btn btn-secondary btn-sm">
                  {r.kind === 'leave' ? 'إجازة' : `${clock(r.check_in)} ← ${clock(r.check_out)}`} ✏️
                </button>
              ))}
              {d.records.length === 0 && (
                <button type="button" onClick={() => row && onEdit(row, d.date, null)} className="btn btn-ghost btn-sm">
                  + إضافة
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>
    </Modal>
  );
}

function EditModal({
  target,
  onClose,
  tenant,
  branchId,
  actor,
}: {
  target: EditTarget | null;
  onClose: () => void;
  tenant: Tenant;
  branchId: string;
  actor: string;
}) {
  const showToast = useUiStore((s) => s.showToast);
  const [kind, setKind] = useState<AttendanceRecord['kind']>('work');
  const [inTime, setInTime] = useState('');
  const [outTime, setOutTime] = useState('');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!target) return;
    setKind(target.record?.kind || 'work');
    setInTime(inputTime(target.record?.check_in || null));
    setOutTime(inputTime(target.record?.check_out || null));
    setNote(target.record?.note || '');
  }, [target]);

  const finish = async (work: () => Promise<void>, message: string) => {
    setSaving(true);
    try {
      await work();
      showToast(message, 'forest');
      onClose();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر حفظ التعديل', 'rose');
    } finally {
      setSaving(false);
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!target || saving) return;
    const { row, record, date } = target;
    const schedule = scheduleFor(getAttendanceConfig(tenant), row.key);
    const times = kind === 'work' ? toTimestamps(date, inTime, outTime, schedule) : { check_in: null, check_out: null };
    const latest = times.check_out || times.check_in;
    if (latest && Date.parse(latest) > Date.now() + 60_000) {
      showToast('⚠️ الوقت المكتوب لم يأتِ بعد. راجع الحضور والانصراف.', 'amber');
      return;
    }
    const iso = new Date().toISOString();
    void finish(
      () =>
        saveAttendance({
          id: record?.id || generateUuidV4(),
          tenant_id: tenant.id,
          branch_id: record?.branch_id || branchId,
          staff_id: row.staffId,
          employee_name: row.name,
          work_date: date,
          kind,
          ...times,
          note: note.trim(),
          recorded_by: actor,
          created_at: record?.created_at || iso,
          updated_at: iso,
        }),
      '✅ تم حفظ التعديل'
    );
  };

  return (
    <Modal
      open={Boolean(target)}
      onClose={onClose}
      title={target ? `${target.row.name} — ${target.date}` : ''}
      subtitle={target?.record ? `آخر تسجيل بواسطة ${target.record.recorded_by}` : undefined}
      maxWidthClass="max-w-sm"
      busy={saving}
    >
      <form onSubmit={submit} className="space-y-3 text-sm">
        <div className="segmented-group w-full grid grid-cols-2">
          {(['work', 'leave'] as const).map((k) => (
            <button key={k} type="button" onClick={() => setKind(k)} className={`segmented-item ${kind === k ? 'is-active' : ''}`}>
              {k === 'work' ? 'يوم عمل' : 'إجازة بدون خصم'}
            </button>
          ))}
        </div>
        {kind === 'work' && (
          <div className="grid grid-cols-2 gap-3">
            <label className="block font-bold">
              الحضور
              <input type="time" name="att_in" required value={inTime} onChange={(e) => setInTime(e.target.value)} className={inputCls} />
            </label>
            <label className="block font-bold">
              الانصراف
              <input type="time" name="att_out" value={outTime} onChange={(e) => setOutTime(e.target.value)} className={inputCls} />
            </label>
          </div>
        )}
        <label className="block font-bold">
          ملاحظة
          <input type="text" name="att_note" maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} className={inputCls} />
        </label>
        <div className="flex gap-2">
          <button type="submit" disabled={saving} className="btn btn-primary btn-md flex-1">
            {saving ? 'جاري الحفظ...' : 'حفظ'}
          </button>
          {target?.record && (
            <button
              type="button"
              disabled={saving}
              onClick={() => void finish(() => deleteAttendance(target.record!), 'تم حذف التسجيل')}
              className="btn btn-danger btn-md"
            >
              حذف
            </button>
          )}
        </div>
      </form>
    </Modal>
  );
}
