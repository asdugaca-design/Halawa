import { useId, useMemo, useState, type FormEvent } from 'react';
import type {
  Branch,
  PayrollEntryType,
  StaffMember,
  StaffPayrollEntry,
  Tenant,
} from '../../contracts/types';
import { exportCsvFile, toLocalDateIso, triggerElementPrint } from '../../services/formatters';
import { formatAmountNumber, formatMoney, getCurrencyInfo } from '../../services/mathEngine';
import {
  buildMonthlyPayrollSummary,
  type MonthlyEmployeePayrollRow,
} from '../../services/workshopControl';
import { useFinanceStore } from '../../stores/financeStore';
import { useUiStore } from '../../stores/uiStore';

interface StaffPayrollPanelProps {
  tenant: Tenant;
  branch: Branch;
  staff: StaffMember | null;
  staffList: StaffMember[];
  payrollEntries: StaffPayrollEntry[];
  canManage: boolean;
}

const ENTRY_TYPE_LABELS: Record<PayrollEntryType, { label: string; cls: string }> = {
  base_salary: { label: '💼 راتب أساسي', cls: 'bg-gray-100 text-gray-800 border-gray-200' },
  advance: { label: '💵 سلفة', cls: 'bg-amber-50 text-amber-900 border-amber-200' },
  bonus: { label: '🎁 مكافأة / إضافي', cls: 'bg-emerald-50 text-emerald-800 border-emerald-200' },
  deduction: { label: '➖ خصم / غياب', cls: 'bg-rose-50 text-rose-800 border-rose-200' },
  salary_payout: { label: '✅ صرف راتب', cls: 'bg-forest-soft text-forest border-forest/20' },
};

export function StaffPayrollPanel({
  tenant,
  branch,
  staff,
  staffList,
  payrollEntries,
  canManage,
}: StaffPayrollPanelProps) {
  const savePayrollEntry = useFinanceStore((s) => s.savePayrollEntry);
  const deletePayrollEntry = useFinanceStore((s) => s.deletePayrollEntry);
  const showToast = useUiStore((s) => s.showToast);
  const openConfirm = useUiStore((s) => s.openConfirm);

  const postExpId = useId();
  const todayIso = toLocalDateIso();
  const dec = getCurrencyInfo(tenant.currency_code).decimals;
  const fmt = (v: number) => formatMoney(v, tenant.currency_code, tenant.currency_symbol);

  const [selectedMonth, setSelectedMonth] = useState(todayIso.slice(0, 7));
  const [formOpen, setFormOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [printingRow, setPrintingRow] = useState<MonthlyEmployeePayrollRow | null>(null);

  // Entry form state
  const [entryType, setEntryType] = useState<PayrollEntryType>('advance');
  const [selectedStaffId, setSelectedStaffId] = useState('');
  const [empName, setEmpName] = useState('');
  const [empRole, setEmpRole] = useState('معلم حلويات');
  const [empPhone, setEmpPhone] = useState('');
  const [amount, setAmount] = useState('');
  const [entryDate, setEntryDate] = useState(todayIso);
  const [payMethod, setPayMethod] = useState<'cash' | 'transfer' | 'card'>('cash');
  const [postToExpenses, setPostToExpenses] = useState(true);
  const [notes, setNotes] = useState('');
  const [editingEntryId, setEditingEntryId] = useState<string | undefined>(undefined);

  const summary = useMemo(
    () =>
      buildMonthlyPayrollSummary({
        entries: payrollEntries,
        staffList,
        month: selectedMonth,
        decimals: dec,
      }),
    [payrollEntries, staffList, selectedMonth, dec]
  );

  const monthLogEntries = useMemo(
    () =>
      payrollEntries.filter(
        (e) => e.entry_type !== 'base_salary' && e.payroll_month === selectedMonth
      ),
    [payrollEntries, selectedMonth]
  );

  const openQuickEntryForm = (
    type: PayrollEntryType,
    row?: MonthlyEmployeePayrollRow
  ) => {
    setEntryType(type);
    setEditingEntryId(type === 'base_salary' && row?.baseSalaryEntryId ? row.baseSalaryEntryId : undefined);
    setSelectedStaffId(row?.staffId || '');
    setEmpName(row?.employeeName || '');
    setEmpRole(row?.employeeRole || 'معلم حلويات');
    setEmpPhone(row?.employeePhone || '');
    setAmount(
      type === 'base_salary'
        ? row && row.baseSalary > 0
          ? String(row.baseSalary)
          : ''
        : type === 'salary_payout' && row
          ? String(row.netPayable)
          : ''
    );
    setEntryDate(todayIso);
    setPayMethod(type === 'salary_payout' ? 'transfer' : 'cash');
    setPostToExpenses(type === 'salary_payout');
    setNotes('');
    setFormOpen(true);
  };

  const handleSaveEntry = async (e: FormEvent) => {
    e.preventDefault();
    if (saving || !canManage) return;
    setSaving(true);
    try {
      await savePayrollEntry({
        id: editingEntryId,
        tenantId: tenant.id,
        branchId: branch.id,
        staff_id: selectedStaffId || null,
        employee_name: empName,
        employee_role: empRole,
        employee_phone: empPhone,
        entry_type: entryType,
        payroll_month: selectedMonth,
        entry_date: entryDate,
        amount: Number(amount) || 0,
        payment_method: payMethod,
        notes,
        actor_name: staff?.name || 'الإدارة',
        postToExpenses: entryType === 'salary_payout' && postToExpenses,
        decimals: dec,
      });
      setFormOpen(false);
      showToast(
        entryType === 'salary_payout' && postToExpenses
          ? `✅ تم اعتماد صرف راتب «${empName}» وترحيله تلقائياً إلى المصروفات الثابتة`
          : `✅ تم حفظ ${ENTRY_TYPE_LABELS[entryType].label} للموظف «${empName}»`,
        'forest'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر حفظ حركة الرواتب', 'rose');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="bg-white rounded-2xl p-4 border border-gray-200 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base sm:text-lg font-extrabold text-gray-900">
            💼 الرواتب والسلف ومسيّر الموظفين والمعلمين
          </h2>
          <p className="text-xs text-gray-500">
            سجّل الرواتب الشهرية والسلف والخصومات للمعلمين والعمال (حتى بدون حساب كاشير) مع خصم السلف تلقائياً وترحيل الراتب للمصروفات
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5">
            <label htmlFor="payroll-month-inp" className="text-xs font-bold text-gray-600">
              الشهر:
            </label>
            <input
              id="payroll-month-inp"
              type="month"
              value={selectedMonth}
              onChange={(e) => setSelectedMonth(e.target.value)}
              className="h-9 px-2.5 bg-stoneBg border border-gray-200 rounded-xl text-xs font-mono font-bold"
            />
          </div>
          <button
            type="button"
            onClick={() => {
              exportCsvFile(
                `مسيّر-الرواتب-${selectedMonth}.csv`,
                ['الموظف', 'المسمى', 'الراتب الأساسي', 'المكافآت', 'السلف', 'الخصومات', 'المصروف فعلياً', 'الصافي المتبقي'],
                summary.employees.map((r) => [
                  r.employeeName,
                  r.employeeRole,
                  formatAmountNumber(r.baseSalary, tenant.currency_code),
                  formatAmountNumber(r.totalBonuses, tenant.currency_code),
                  formatAmountNumber(r.totalAdvances, tenant.currency_code),
                  formatAmountNumber(r.totalDeductions, tenant.currency_code),
                  formatAmountNumber(r.totalPaidOut, tenant.currency_code),
                  formatAmountNumber(r.netPayable, tenant.currency_code),
                ])
              );
              showToast(`✅ تم تصدير مسيّر رواتب ${selectedMonth}`, 'forest');
            }}
            className="btn btn-secondary btn-md"
          >
            ⬇️ تصدير المسيّر
          </button>
          {canManage && (
            <>
              <button
                type="button"
                onClick={() => openQuickEntryForm('base_salary')}
                className="btn btn-soft btn-md"
              >
                ➕ إضافة معلم / موظف براتب
              </button>
              <button
                type="button"
                onClick={() => openQuickEntryForm('advance')}
                className="btn btn-primary btn-md"
              >
                💵 تسجيل سلفة / حركة
              </button>
            </>
          )}
        </div>
      </div>

      {/* KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
        <div className="bg-white rounded-2xl p-3.5 border border-gray-200">
          <span className="font-bold text-gray-500">إجمالي الرواتب الأساسية</span>
          <p className="text-xl font-black text-gray-900 mt-1">{fmt(summary.totalBaseSalaries)}</p>
        </div>
        <div className="bg-amber-50 rounded-2xl p-3.5 border border-amber-200">
          <span className="font-bold text-amber-900">سلف {selectedMonth}</span>
          <p className="text-xl font-black text-amber-800 mt-1">{fmt(summary.totalAdvances)}</p>
        </div>
        <div className="bg-emerald-50 rounded-2xl p-3.5 border border-emerald-200">
          <span className="font-bold text-emerald-900">المصروف من الرواتب</span>
          <p className="text-xl font-black text-emerald-700 mt-1">{fmt(summary.totalPaidOut)}</p>
        </div>
        <div className="bg-forest-soft rounded-2xl p-3.5 border border-forest/20">
          <span className="font-bold text-forest">الصافي المتبقي للصرف</span>
          <p className="text-xl font-black text-forest mt-1">{fmt(summary.totalNetRemaining)}</p>
        </div>
      </div>

      {/* Inline Full-Page Entry Form */}
      {formOpen && (
        <div className="bg-white rounded-2xl border-2 border-forest/30 p-5 space-y-4 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-100 pb-3">
            <h3 className="text-base font-extrabold text-gray-900">
              {ENTRY_TYPE_LABELS[entryType].label} — شهر {selectedMonth}
            </h3>
            <button type="button" onClick={() => setFormOpen(false)} className="btn btn-secondary btn-sm">
              ← إغلاق
            </button>
          </div>

          <form onSubmit={handleSaveEntry} className="space-y-3 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div>
                <label htmlFor="pr-type" className="font-bold text-gray-700 block mb-1">
                  نوع الحركة:
                </label>
                <select
                  id="pr-type"
                  value={entryType}
                  onChange={(e) => {
                    const nextType = e.target.value as PayrollEntryType;
                    setEntryType(nextType);
                    setPostToExpenses(nextType === 'salary_payout');
                  }}
                  className="w-full h-9 px-2.5 bg-stoneBg border border-gray-200 rounded-xl font-bold"
                >
                  <option value="base_salary">💼 تحديد / تعديل الراتب الشهري</option>
                  <option value="advance">💵 سلفة نقدية (تُخصم من الراتب)</option>
                  <option value="bonus">🎁 مكافأة / عمل إضافي</option>
                  <option value="deduction">➖ خصم / غياب</option>
                  <option value="salary_payout">✅ صرف صافي راتب الشهر</option>
                </select>
              </div>
              <div>
                <label htmlFor="pr-emp-name" className="font-bold text-gray-700 block mb-1">
                  اسم الموظف / المعلم: *
                </label>
                <input
                  id="pr-emp-name"
                  type="text"
                  required
                  value={empName}
                  onChange={(e) => setEmpName(e.target.value)}
                  placeholder="مثال: الشيف أبو علي (معلم كنافة)"
                  className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-bold"
                />
              </div>
              <div>
                <label htmlFor="pr-emp-role" className="font-bold text-gray-700 block mb-1">
                  الوظيفة / القسم:
                </label>
                <input
                  id="pr-emp-role"
                  type="text"
                  value={empRole}
                  onChange={(e) => setEmpRole(e.target.value)}
                  placeholder="معلم حلويات / سائق توصيل / كاشير"
                  className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-bold"
                />
              </div>
              <div>
                <label htmlFor="pr-amount" className="font-bold text-gray-700 block mb-1">
                  المبلغ ({tenant.currency_symbol}): *
                </label>
                <input
                  id="pr-amount"
                  type="number"
                  required
                  min="0"
                  step="any"
                  dir="ltr"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-extrabold text-forest"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label htmlFor="pr-date" className="font-bold text-gray-700 block mb-1">
                  التاريخ:
                </label>
                <input
                  id="pr-date"
                  type="date"
                  value={entryDate}
                  onChange={(e) => setEntryDate(e.target.value)}
                  className="w-full h-9 px-2.5 bg-stoneBg border border-gray-200 rounded-xl font-bold"
                />
              </div>
              <div>
                <label htmlFor="pr-method" className="font-bold text-gray-700 block mb-1">
                  طريقة الصرف:
                </label>
                <select
                  id="pr-method"
                  value={payMethod}
                  onChange={(e) => setPayMethod(e.target.value as 'cash' | 'transfer' | 'card')}
                  className="w-full h-9 px-2.5 bg-stoneBg border border-gray-200 rounded-xl font-bold"
                >
                  <option value="cash">💵 نقدي</option>
                  <option value="transfer">🏦 تحويل بنكي</option>
                  <option value="card">💳 شبكة</option>
                </select>
              </div>
              <div>
                <label htmlFor="pr-notes" className="font-bold text-gray-700 block mb-1">
                  ملاحظات:
                </label>
                <input
                  id="pr-notes"
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="مثال: سلفة منتصف الشهر"
                  className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-bold"
                />
              </div>
            </div>

            {entryType === 'salary_payout' && (
              <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-2.5 flex items-center gap-2 text-emerald-950">
                <input
                  id={postExpId}
                  type="checkbox"
                  checked={postToExpenses}
                  onChange={(e) => setPostToExpenses(e.target.checked)}
                  className="w-4 h-4 accent-forest rounded shrink-0"
                />
                <label htmlFor={postExpId} className="cursor-pointer font-bold">
                  ✅ ترحيل صرف الراتب تلقائياً إلى سجل المصروفات الثابتة (بند: رواتب وأجور) لتحديث نقطة التعادل وصافي الربح
                </label>
              </div>
            )}

            <div className="flex items-center gap-2">
              <button type="submit" disabled={saving} className="btn btn-primary btn-md flex-1">
                {saving ? '⏳ جاري الحفظ...' : '✅ حفظ الحركة'}
              </button>
              <button type="button" onClick={() => setFormOpen(false)} className="btn btn-ghost btn-md">
                إلغاء
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Printable Salary Slip */}
      {printingRow && (
        <div className="bg-white rounded-2xl border-2 border-forest/30 p-5 space-y-3 shadow-sm">
          <div className="flex items-center justify-between border-b border-gray-100 pb-2">
            <h3 className="text-base font-extrabold text-gray-900">
              🖨️ قسيمة راتب شهر {selectedMonth} — {printingRow.employeeName}
            </h3>
            <div className="flex gap-1.5">
              <button
                type="button"
                onClick={() => triggerElementPrint('salary-slip-print', 'print-a4')}
                className="btn btn-primary btn-sm"
              >
                🖨️ طباعة
              </button>
              <button type="button" onClick={() => setPrintingRow(null)} className="btn btn-ghost btn-sm">
                إغلاق
              </button>
            </div>
          </div>
          <div id="salary-slip-print" className="p-4 border border-gray-200 rounded-xl space-y-3 text-xs" dir="rtl">
            <div className="flex justify-between border-b border-gray-200 pb-2">
              <div>
                <h4 className="text-base font-black text-forest">{tenant.name_ar}</h4>
                <p className="font-bold">قسيمة راتب وسلف شهر {selectedMonth}</p>
              </div>
              <div className="text-left">
                <p className="font-black text-gray-900">{printingRow.employeeName}</p>
                <p className="text-gray-600">{printingRow.employeeRole}</p>
              </div>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 bg-stoneBg rounded-xl p-3 font-bold">
              <div>الراتب الأساسي: <strong>{fmt(printingRow.baseSalary)}</strong></div>
              <div className="text-emerald-700">المكافآت: <strong>+{fmt(printingRow.totalBonuses)}</strong></div>
              <div className="text-amber-800">السلف: <strong>-{fmt(printingRow.totalAdvances)}</strong></div>
              <div className="text-rose-700">الخصومات: <strong>-{fmt(printingRow.totalDeductions)}</strong></div>
              <div className="text-forest">المصروف: <strong>{fmt(printingRow.totalPaidOut)}</strong></div>
              <div className="text-forest font-black">الصافي المتبقي: <strong>{fmt(printingRow.netPayable)}</strong></div>
            </div>
            <div className="grid grid-cols-2 gap-6 pt-5 border-t border-dashed border-gray-300 text-center font-bold text-gray-600">
              <div>
                <p>اعتماد الإدارة</p>
                <p className="mt-5 border-t border-gray-300 pt-1">{staff?.name || 'المدير'}</p>
              </div>
              <div>
                <p>توقيع الموظف بالاستلام</p>
                <p className="mt-5 border-t border-gray-300 pt-1">{printingRow.employeeName}</p>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Monthly Payroll Sheet */}
      <div className="bg-white rounded-2xl border border-gray-200 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-right border-collapse text-xs">
            <caption className="visually-hidden">مسيّر الرواتب والسلف الشهري</caption>
            <thead>
              <tr className="bg-stoneBg text-gray-600 font-extrabold border-b border-gray-200">
                <th scope="col" className="py-3 px-4">الموظف / المعلم</th>
                <th scope="col" className="py-3 px-3">الراتب الأساسي</th>
                <th scope="col" className="py-3 px-2.5">مكافآت</th>
                <th scope="col" className="py-3 px-2.5">السلف</th>
                <th scope="col" className="py-3 px-2.5">الخصومات</th>
                <th scope="col" className="py-3 px-2.5">المصروف</th>
                <th scope="col" className="py-3 px-3">الصافي المستحق</th>
                <th scope="col" className="py-3 px-4 text-center">إجراءات</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {summary.employees.map((r) => (
                <tr key={r.employeeKey} className="hover:bg-stoneBg/50">
                  <th scope="row" className="py-3 px-4 text-right">
                    <div className="font-extrabold text-gray-900">{r.employeeName}</div>
                    <div className="text-[10px] text-gray-500">{r.employeeRole}</div>
                  </th>
                  <td className="py-3 px-3 font-extrabold text-gray-900 whitespace-nowrap">
                    {r.baseSalary > 0 ? fmt(r.baseSalary) : <span className="text-gray-400">غير محدد</span>}
                  </td>
                  <td className="py-3 px-2.5 font-bold text-emerald-700">
                    {r.totalBonuses > 0 ? `+${fmt(r.totalBonuses)}` : '—'}
                  </td>
                  <td className="py-3 px-2.5 font-bold text-amber-800">
                    {r.totalAdvances > 0 ? `-${fmt(r.totalAdvances)}` : '—'}
                  </td>
                  <td className="py-3 px-2.5 font-bold text-rose-700">
                    {r.totalDeductions > 0 ? `-${fmt(r.totalDeductions)}` : '—'}
                  </td>
                  <td className="py-3 px-2.5 font-bold text-forest">
                    {r.totalPaidOut > 0 ? fmt(r.totalPaidOut) : '—'}
                  </td>
                  <td className="py-3 px-3 font-black whitespace-nowrap">
                    {r.isSettled ? (
                      <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 text-[10px] font-extrabold">
                        ✅ تم الصرف
                      </span>
                    ) : (
                      <span className="text-forest">{fmt(r.netPayable)}</span>
                    )}
                  </td>
                  <td className="py-3 px-4 text-center whitespace-nowrap">
                    <div className="tbl-actions">
                      {canManage && (
                        <>
                          <button
                            type="button"
                            onClick={() => openQuickEntryForm('base_salary', r)}
                            className="btn btn-secondary btn-sm"
                          >
                            💼 الراتب
                          </button>
                          <button
                            type="button"
                            onClick={() => openQuickEntryForm('advance', r)}
                            className="btn btn-soft btn-sm"
                          >
                            💵 سلفة
                          </button>
                          {r.netPayable > 0 && (
                            <button
                              type="button"
                              onClick={() => openQuickEntryForm('salary_payout', r)}
                              className="btn btn-primary btn-sm"
                            >
                              ✅ صرف الراتب
                            </button>
                          )}
                        </>
                      )}
                      <button
                        type="button"
                        onClick={() => setPrintingRow(r)}
                        className="btn btn-ghost btn-sm"
                        title="طباعة قسيمة الراتب"
                      >
                        🖨️
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Month Entries Log */}
      {monthLogEntries.length > 0 && (
        <div className="bg-white rounded-2xl border border-gray-200 p-4 space-y-2 text-xs">
          <h3 className="font-extrabold text-gray-800">
            🧾 سجل حركات الرواتب والسلف لشهر {selectedMonth} ({monthLogEntries.length})
          </h3>
          <div className="divide-y divide-gray-100">
            {monthLogEntries.map((e) => (
              <div key={e.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className={`px-2 py-0.5 rounded-full border text-[10px] font-extrabold ${ENTRY_TYPE_LABELS[e.entry_type].cls}`}>
                    {ENTRY_TYPE_LABELS[e.entry_type].label}
                  </span>
                  <strong className="text-gray-900">{e.employee_name}</strong>
                  <span className="font-mono text-gray-500">{e.entry_date}</span>
                  {e.notes && <span className="text-gray-500">• {e.notes}</span>}
                </div>
                <div className="flex items-center gap-2">
                  <strong className="text-forest">{fmt(e.amount)}</strong>
                  {canManage && (
                    <button
                      type="button"
                      onClick={() =>
                        openConfirm({
                          title: 'حذف حركة راتب/سلفة',
                          message: `هل تريد حذف هذه الحركة للموظف «${e.employee_name}»؟`,
                          danger: true,
                          onConfirm: async () => {
                            await deletePayrollEntry(e.id, tenant.id);
                            showToast('🗑️ تم حذف الحركة', 'amber');
                          },
                        })
                      }
                      className="btn btn-danger btn-sm"
                    >
                      حذف
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
