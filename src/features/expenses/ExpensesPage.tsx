import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { PaginationBar } from '../../components/ui';
import { TABLE_PAGINATION_SIZE } from '../../contracts/constants';
import type { Expense } from '../../contracts/types';
import { canStaffAccessSection, checkSectionSubscriptionAccess } from '../../services/entitlements';
import { exportCsvFile, toLocalDateIso } from '../../services/formatters';
import { formatAmountNumber, formatMoney, getCurrencyInfo, roundMoney } from '../../services/mathEngine';
import { useAuthStore } from '../../stores/authStore';
import { useFinanceStore } from '../../stores/financeStore';
import { useUiStore } from '../../stores/uiStore';

const EXPENSE_CATEGORIES = ['إيجار', 'رواتب', 'كهرباء ومياه', 'صيانة', 'تسويق', 'مواد خام', 'أخرى'];

export function ExpensesPage() {
  const activeTenant = useAuthStore((s) => s.activeTenant);
  const activeBranch = useAuthStore((s) => s.activeBranch);
  const activeStaff = useAuthStore((s) => s.activeStaff);
  const planMatrix = useAuthStore((s) => s.planMatrix);
  const isSuperAdmin = useAuthStore((s) => s.isSuperAdmin);
  const expenses = useFinanceStore((s) => s.expenses);
  const loadFinance = useFinanceStore((s) => s.loadFinance);
  const saveExpense = useFinanceStore((s) => s.saveExpense);
  const deleteExpense = useFinanceStore((s) => s.deleteExpense);

  const showToast = useUiStore((s) => s.showToast);
  const openConfirm = useUiStore((s) => s.openConfirm);

  const todayIso = toLocalDateIso();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState('إيجار');
  const [amount, setAmount] = useState('');
  const [expenseDate, setExpenseDate] = useState(todayIso);
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);

  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [filterCat, setFilterCat] = useState('ALL');
  const [page, setPage] = useState(1);

  useEffect(() => {
    setPage(1);
    setSearchInput('');
    setDebouncedQuery('');
    setFilterCat('ALL');
    setEditingId(null);
    setTitle('');
    setCategory('إيجار');
    setAmount('');
    setExpenseDate(toLocalDateIso());
    setNotes('');
    if (activeTenant) {
      void loadFinance(activeTenant.id, activeBranch?.id ?? null);
    }
  }, [activeTenant?.id, activeBranch?.id, loadFinance]);

  useEffect(() => {
    const t = window.setTimeout(() => {
      setDebouncedQuery(searchInput.trim().toLowerCase());
      setPage(1);
    }, 150);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  const filtered = useMemo(() => {
    return expenses.filter((e) => {
      if (filterCat !== 'ALL' && e.category !== filterCat) return false;
      if (!debouncedQuery) return true;
      return `${e.title} ${e.category} ${e.notes}`.toLowerCase().includes(debouncedQuery);
    });
  }, [expenses, filterCat, debouncedQuery]);

  const dec = getCurrencyInfo(activeTenant?.currency_code || 'SAR').decimals;
  const minCurrencyStep = dec === 0 ? 1 : Number((1 / Math.pow(10, dec)).toFixed(dec));

  const grandTotal = roundMoney(
    expenses.reduce((s, e) => s + (Number(e.amount) || 0), 0),
    dec
  );

  const catTotals = useMemo(() => {
    const map = new Map<string, number>();
    for (const e of expenses) {
      map.set(e.category, roundMoney((map.get(e.category) || 0) + (Number(e.amount) || 0), dec));
    }
    return Array.from(map.entries()).sort((a, b) => b[1] - a[1]);
  }, [expenses, dec]);

  const availableCategories = useMemo(() => {
    const set = new Set<string>(EXPENSE_CATEGORIES);
    for (const e of expenses) {
      if (e.category?.trim()) set.add(e.category.trim());
    }
    if (category?.trim()) set.add(category.trim());
    return Array.from(set);
  }, [expenses, category]);

  if (!activeTenant || !activeBranch) return null;

  const fmt = (v: number) =>
    formatMoney(v, activeTenant.currency_code, activeTenant.currency_symbol);
  const canOpenPurchases =
    canStaffAccessSection('purchases', isSuperAdmin, activeStaff) &&
    checkSectionSubscriptionAccess('purchases', isSuperAdmin, activeTenant, planMatrix).allowed;

  const paged = filtered.slice(
    (page - 1) * TABLE_PAGINATION_SIZE,
    page * TABLE_PAGINATION_SIZE
  );

  const resetForm = () => {
    setEditingId(null);
    setTitle('');
    setCategory('إيجار');
    setAmount('');
    setExpenseDate(todayIso);
    setNotes('');
  };

  const startEdit = (e: Expense) => {
    setEditingId(e.id);
    setTitle(e.title);
    setCategory(e.category);
    setAmount(String(e.amount));
    setExpenseDate(e.expense_date);
    setNotes(e.notes || '');
  };

  const handleSubmit = async (ev: FormEvent) => {
    ev.preventDefault();
    const numAmt = Number(amount);
    if (saving || !title.trim()) return;
    if (!Number.isFinite(numAmt) || numAmt <= 0 || numAmt > 100_000_000) {
      showToast('⚠️ أدخل مبلغ مصروف صحيحاً أكبر من صفر', 'amber');
      return;
    }

    setSaving(true);
    try {
      await saveExpense({
        id: editingId || undefined,
        tenantId: activeTenant.id,
        branchId: activeBranch.id,
        title,
        category,
        amount: numAmt,
        expense_date: expenseDate,
        notes,
        decimals: dec,
      });
      showToast(editingId ? '✅ تم تعديل المصروف بنجاح' : '💸 تم تسجيل المصروف بنجاح', 'forest');
      resetForm();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر حفظ المصروف', 'rose');
    } finally {
      setSaving(false);
    }
  };

  const handleExport = () => {
    if (filtered.length === 0) {
      showToast('⚠️ لا توجد مصروفات مطابقة للتصدير', 'amber');
      return;
    }
    exportCsvFile(
      `سجل-المصروفات-${todayIso}.csv`,
      ['التاريخ', 'بيان المصروف', 'التصنيف', 'ملاحظات', 'المبلغ'],
      filtered.map((e) => [
        e.expense_date,
        e.title,
        e.category,
        e.notes,
        formatAmountNumber(e.amount, activeTenant.currency_code),
      ])
    );
    showToast(`✅ تم تصدير ${filtered.length} مصروف إلى ملف CSV`, 'forest');
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
      {/* Left Form */}
      <div className="lg:col-span-4 bg-white rounded-2xl p-5 border border-gray-200 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <span className="w-9 h-9 rounded-xl bg-rose-50 text-rose-600 flex items-center justify-center text-lg">
              💸
            </span>
            <div>
              <h1 className="font-extrabold text-base text-gray-900">
                {editingId ? 'تعديل المصروف' : 'تسجيل مصروف جديد'}
              </h1>
              <p className="text-xs text-gray-500">يُخصم تلقائياً من صافي الربح في الإدارة</p>
            </div>
          </div>
          {editingId && (
            <button type="button" onClick={resetForm} className="btn btn-ghost btn-sm">
              إلغاء التعديل
            </button>
          )}
        </div>

        <form onSubmit={handleSubmit} className="space-y-3 text-xs">
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                ['⚡ كهرباء ومياه', 'فاتورة كهرباء ومياه', 'كهرباء ومياه'],
                ['🏠 إيجار', 'إيجار المحل', 'إيجار'],
                ['👥 رواتب', 'رواتب الموظفين', 'رواتب'],
                ['🔧 صيانة', 'صيانة وإصلاحات', 'صيانة'],
              ] as const
            ).map(([btnLbl, tVal, cVal]) => (
              <button
                key={cVal}
                type="button"
                onClick={() => {
                  setTitle(tVal);
                  setCategory(cVal);
                }}
                className="btn btn-secondary btn-sm !h-7"
              >
                {btnLbl}
              </button>
            ))}
          </div>

          <div>
            <label htmlFor="exp-title-inp" className="font-bold text-gray-700 block mb-1">بيان المصروف *</label>
            <input
              id="exp-title-inp"
              type="text"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="مثال: فاتورة كهرباء، إيجار المحل..."
              className="w-full h-10 px-3 bg-stoneBg border border-gray-200 rounded-xl font-bold focus:outline-none focus:border-forest"
            />
          </div>

          <div className="bg-amber-50 border border-amber-200 rounded-xl p-2.5 text-[11px] text-amber-900 flex items-center justify-between gap-2">
            <span>💡 لتجنب تكرار التكلفة، سجّل المواد الخام في قسم المشتريات.</span>
            {canOpenPurchases && (
              <Link to="/purchases" className="font-extrabold text-forest underline shrink-0">
                المشتريات
              </Link>
            )}
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label htmlFor="exp-cat-sel" className="font-bold text-gray-700 block mb-1">التصنيف *</label>
              <select
                id="exp-cat-sel"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className="w-full h-10 px-2.5 bg-stoneBg border border-gray-200 rounded-xl font-bold"
              >
                {availableCategories.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="exp-amt-inp" className="font-bold text-gray-700 block mb-1">
                المبلغ ({activeTenant.currency_symbol}) *
              </label>
              <input
                id="exp-amt-inp"
                type="number"
                required
                min={minCurrencyStep}
                step="any"
                dir="ltr"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder="0.00"
                className="w-full h-10 px-3 bg-stoneBg border border-gray-200 rounded-xl font-extrabold text-forest"
              />
            </div>
          </div>

          <div>
            <label htmlFor="exp-date-inp" className="font-bold text-gray-700 block mb-1">التاريخ *</label>
            <input
              id="exp-date-inp"
              type="date"
              required
              value={expenseDate}
              onChange={(e) => setExpenseDate(e.target.value)}
              className="w-full h-10 px-3 bg-stoneBg border border-gray-200 rounded-xl font-bold"
            />
          </div>

          <div>
            <label htmlFor="exp-notes-inp" className="font-bold text-gray-700 block mb-1">ملاحظات إضافية</label>
            <textarea
              id="exp-notes-inp"
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="رقم الفاتورة أو اسم المستفيد..."
              className="w-full px-3 py-2 bg-stoneBg border border-gray-200 rounded-xl font-semibold"
            />
          </div>

          <button type="submit" disabled={saving} className="btn btn-primary btn-md w-full">
            {editingId ? '💾 تحديث المصروف' : '+ حفظ المصروف'}
          </button>
        </form>
      </div>

      {/* Right Column: Summary + Table */}
      <div className="lg:col-span-8 space-y-4">
        <div className="bg-white rounded-2xl p-4 sm:p-5 border border-gray-200 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-extrabold text-base text-gray-900">ملخص المصروفات حسب التصنيف</h2>
            <span className="text-sm font-extrabold text-rose-700 bg-rose-50 px-3 py-1 rounded-xl border border-rose-200">
              الإجمالي الكلي: {fmt(grandTotal)}
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2.5 text-xs">
            {catTotals.length === 0 ? (
              <p className="col-span-full text-gray-600 font-bold py-2">لا توجد مصروفات مسجلة بعد</p>
            ) : (
              catTotals.map(([cat, sum]) => (
                <div key={cat} className="bg-stoneBg rounded-xl p-3 border border-gray-200">
                  <span className="text-[11px] font-bold text-gray-600">{cat}</span>
                  <p className="font-extrabold text-gray-900 mt-0.5">{fmt(sum)}</p>
                </div>
              ))
            )}
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-gray-200 overflow-hidden">
          <div className="p-4 border-b border-gray-100 flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-extrabold text-base text-gray-900">سجل المصروفات التفصيلي</h3>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <span className="absolute inset-y-0 right-2.5 flex items-center text-gray-400 text-xs pointer-events-none">
                  🔍
                </span>
                <input
                  type="text"
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  placeholder="بحث في المصروفات..."
                  className="w-40 sm:w-48 h-9 pr-7 pl-2.5 bg-stoneBg border border-gray-200 rounded-xl text-xs font-bold"
                />
              </div>
              <select
                aria-label="تصفية المصروفات حسب التصنيف"
                value={filterCat}
                onChange={(e) => {
                  setFilterCat(e.target.value);
                  setPage(1);
                }}
                className="h-9 px-2.5 bg-stoneBg border border-gray-200 rounded-xl text-xs font-bold"
              >
                <option value="ALL">جميع التصنيفات</option>
                {availableCategories.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
              <button type="button" onClick={handleExport} className="btn btn-soft btn-sm">
                ⬇️ تصدير Excel
              </button>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-right border-collapse">
              <thead>
                <tr className="bg-stoneBg text-gray-600 text-xs font-extrabold border-b border-gray-200">
                  <th className="py-3 px-4">التاريخ</th>
                  <th className="py-3 px-3">بيان المصروف</th>
                  <th className="py-3 px-3">التصنيف</th>
                  <th className="py-3 px-3">ملاحظات</th>
                  <th className="py-3 px-3">المبلغ</th>
                  <th className="py-3 px-4 text-center">إجراءات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 text-xs sm:text-sm">
                {paged.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-8 text-center text-gray-600 font-bold">
                      لا توجد مصروفات مطابقة
                    </td>
                  </tr>
                ) : (
                  paged.map((exp) => (
                    <tr key={exp.id} className="hover:bg-stoneBg/60">
                      <td className="py-3 px-4 font-mono text-xs font-bold text-gray-600 whitespace-nowrap">
                        {exp.expense_date}
                      </td>
                      <td className="py-3 px-3 font-extrabold text-gray-900">{exp.title}</td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        <span className="px-2 py-0.5 rounded-lg bg-stoneBg border border-gray-200 text-[11px] font-bold">
                          {exp.category}
                        </span>
                      </td>
                      <td className="py-3 px-3 text-xs text-gray-500 max-w-[180px] truncate">
                        {exp.notes || '-'}
                      </td>
                      <td className="py-3 px-3 font-extrabold text-rose-600 whitespace-nowrap">
                        {fmt(exp.amount)}
                      </td>
                      <td className="py-3 px-4 text-center whitespace-nowrap">
                        <div className="tbl-actions">
                          <button
                            type="button"
                            onClick={() => startEdit(exp)}
                            className="btn btn-secondary btn-sm"
                          >
                            تعديل
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              openConfirm({
                                title: 'حذف المصروف',
                                message: `هل تريد حذف «${exp.title}» (${fmt(exp.amount)})؟`,
                                danger: true,
                                onConfirm: async () => {
                                  try {
                                    await deleteExpense(exp.id, activeTenant.id);
                                    if (editingId === exp.id) resetForm();
                                    showToast('🗑️ تم حذف المصروف', 'amber');
                                  } catch (err) {
                                    showToast(
                                      err instanceof Error ? err.message : 'تعذر حذف المصروف',
                                      'rose'
                                    );
                                  }
                                },
                              })
                            }
                            className="btn btn-danger btn-sm"
                          >
                            حذف
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          <PaginationBar page={page} totalItems={filtered.length} onPageChange={setPage} />
        </div>
      </div>
    </div>
  );
}

export default ExpensesPage;
