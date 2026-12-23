import { useEffect, useId, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { PaginationBar } from '../../components/ui';
import { TABLE_PAGINATION_SIZE } from '../../contracts/constants';
import type {
  Expense,
  ExpenseCostType,
  RecurringExpenseTemplate,
  Tenant,
} from '../../contracts/types';
import { db, writeWithOutbox } from '../../db/dexie';
import { generateUuidV4 } from '../../services/crypto';
import {
  canStaffAccessSection,
  checkSectionSubscriptionAccess,
  hasSubscriptionFeature,
} from '../../services/entitlements';
import {
  getMissingRecurringTemplatesForMonth,
  mapOcrInvoiceToExpenseDraft,
  QUICK_SWEETS_EXPENSE_PRESETS,
  STARTER_RECURRING_EXPENSES,
} from '../../services/expenseHelpers';
import {
  DEFAULT_EXPENSE_CATEGORIES,
  getExpenseCostType,
  inferExpenseCostType,
} from '../../services/financialAnalysis';
import { exportCsvFile, toLocalDateIso } from '../../services/formatters';
import { formatAmountNumber, formatMoney, getCurrencyInfo, roundMoney } from '../../services/mathEngine';
import {
  compressInvoiceImageToDataUrl,
  scanPurchaseInvoiceWithAi,
} from '../../services/purchaseOcr';
import { useAuthStore } from '../../stores/authStore';
import { useCatalogStore } from '../../stores/catalogStore';
import { useFinanceStore } from '../../stores/financeStore';
import { useSyncStore } from '../../stores/syncStore';
import { useUiStore } from '../../stores/uiStore';
import { QuickWasteModal } from '../management/QuickWasteModal';

const EXPENSE_CATEGORY_NAMES = DEFAULT_EXPENSE_CATEGORIES.map((c) => c.name);

export function ExpensesPage() {
  const activeTenant = useAuthStore((s) => s.activeTenant);
  const activeBranch = useAuthStore((s) => s.activeBranch);
  const activeStaff = useAuthStore((s) => s.activeStaff);
  const planMatrix = useAuthStore((s) => s.planMatrix);
  const isSuperAdmin = useAuthStore((s) => s.isSuperAdmin);
  const openFeatureLockedModal = useAuthStore((s) => s.openFeatureLockedModal);
  const products = useCatalogStore((s) => s.products);
  const rawMaterials = useCatalogStore((s) => s.rawMaterials);
  const loadCatalog = useCatalogStore((s) => s.loadCatalog);
  const expenses = useFinanceStore((s) => s.expenses);
  const loadFinance = useFinanceStore((s) => s.loadFinance);
  const saveExpense = useFinanceStore((s) => s.saveExpense);
  const deleteExpense = useFinanceStore((s) => s.deleteExpense);

  const showToast = useUiStore((s) => s.showToast);
  const openConfirm = useUiStore((s) => s.openConfirm);

  const tableCaptionId = useId();
  const amountInputRef = useRef<HTMLInputElement>(null);
  const ocrFileInputRef = useRef<HTMLInputElement>(null);
  const todayIso = toLocalDateIso();
  const currentMonthKey = todayIso.slice(0, 7);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState('إيجار');
  const [costType, setCostType] = useState<ExpenseCostType>('fixed');
  const [amount, setAmount] = useState('');
  const [expenseDate, setExpenseDate] = useState(todayIso);
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [scanningOcr, setScanningOcr] = useState(false);
  const [wasteModalOpen, setWasteModalOpen] = useState(false);

  // Recurring Fixed Expenses manager state
  const [recurringEditorOpen, setRecurringEditorOpen] = useState(false);
  const [postingRecurring, setPostingRecurring] = useState(false);
  const [newRecTitle, setNewRecTitle] = useState('');
  const [newRecCat, setNewRecCat] = useState('إيجار');
  const [newRecAmt, setNewRecAmt] = useState('');

  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [filterCat, setFilterCat] = useState('ALL');
  const [filterCostType, setFilterCostType] = useState<'ALL' | ExpenseCostType>('ALL');
  const [page, setPage] = useState(1);

  useEffect(() => {
    setPage(1);
    setSearchInput('');
    setDebouncedQuery('');
    setFilterCat('ALL');
    setFilterCostType('ALL');
    setEditingId(null);
    setTitle('');
    setCategory('إيجار');
    setCostType('fixed');
    setAmount('');
    setExpenseDate(toLocalDateIso());
    setNotes('');
    if (activeTenant) {
      void loadFinance(activeTenant.id, activeBranch?.id ?? null);
      void loadCatalog(activeTenant.id, activeBranch?.id ?? null);
    }
  }, [activeTenant?.id, activeBranch?.id, loadFinance, loadCatalog]);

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
      if (filterCostType !== 'ALL' && getExpenseCostType(e) !== filterCostType) return false;
      if (!debouncedQuery) return true;
      return `${e.title} ${e.category} ${e.notes}`.toLowerCase().includes(debouncedQuery);
    });
  }, [expenses, filterCat, filterCostType, debouncedQuery]);

  const dec = getCurrencyInfo(activeTenant?.currency_code || 'SAR').decimals;
  const minCurrencyStep = dec === 0 ? 1 : Number((1 / Math.pow(10, dec)).toFixed(dec));

  const totals = useMemo(() => {
    let fixed = 0;
    let variable = 0;
    for (const e of expenses) {
      const amt = Number(e.amount) || 0;
      if (getExpenseCostType(e) === 'fixed') {
        fixed = roundMoney(fixed + amt, dec);
      } else {
        variable = roundMoney(variable + amt, dec);
      }
    }
    return {
      fixed,
      variable,
      grandTotal: roundMoney(fixed + variable, dec),
    };
  }, [expenses, dec]);

  const catTotals = useMemo(() => {
    const map = new Map<string, { sum: number; costType: ExpenseCostType }>();
    for (const e of expenses) {
      const ct = getExpenseCostType(e);
      const prev = map.get(e.category);
      map.set(e.category, {
        sum: roundMoney((prev?.sum || 0) + (Number(e.amount) || 0), dec),
        costType: prev?.costType || ct,
      });
    }
    return Array.from(map.entries()).sort((a, b) => b[1].sum - a[1].sum);
  }, [expenses, dec]);

  const availableCategories = useMemo(() => {
    const set = new Set<string>(EXPENSE_CATEGORY_NAMES);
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
  const canOpenManagement = canStaffAccessSection('management', isSuperAdmin, activeStaff);

  const hasAiOcrFeature =
    isSuperAdmin || hasSubscriptionFeature(activeTenant, planMatrix, 'aiAssistant');
  const canEditRecurring = isSuperAdmin || activeStaff?.role === 'owner' || activeStaff?.role === 'manager';
  const recurringTemplates = activeTenant.menu_design?.recurringExpenses || [];
  const missingThisMonthTemplates = getMissingRecurringTemplatesForMonth(
    recurringTemplates,
    expenses,
    currentMonthKey
  );

  const persistRecurringTemplates = async (nextTemplates: RecurringExpenseTemplate[]) => {
    const updatedTenant: Tenant = {
      ...activeTenant,
      menu_design: {
        ...activeTenant.menu_design,
        recurringExpenses: nextTemplates,
      },
      updated_at: new Date().toISOString(),
    };
    await writeWithOutbox({
      table: db.tenants,
      record: updatedTenant,
      tenantId: activeTenant.id,
      entityType: 'tenant',
      outboxPayload: {
        id: updatedTenant.id,
        menu_design: updatedTenant.menu_design,
        updated_at: updatedTenant.updated_at,
      },
    });
    useAuthStore.setState((prev) => ({
      activeTenant: prev.activeTenant?.id === updatedTenant.id ? updatedTenant : prev.activeTenant,
      tenants: prev.tenants.map((t) => (t.id === updatedTenant.id ? updatedTenant : t)),
    }));
    void useSyncStore.getState().refreshStats();
  };

  const handlePostRecurringForMonth = async () => {
    if (postingRecurring || missingThisMonthTemplates.length === 0) return;
    setPostingRecurring(true);
    try {
      const postDate = `${currentMonthKey}-01`;
      let posted = 0;
      for (const tpl of missingThisMonthTemplates) {
        await saveExpense({
          tenantId: activeTenant.id,
          branchId: activeBranch.id,
          title: tpl.title,
          category: tpl.category,
          cost_type: 'fixed',
          amount: tpl.amount,
          expense_date: postDate,
          notes: `اعتماد تلقائي من المصروفات الشهرية الثابتة (${currentMonthKey})`,
          decimals: dec,
        });
        posted++;
      }
      showToast(
        `✅ تم اعتماد ${posted} مصروف ثابت لشهر ${currentMonthKey} بضغطة واحدة`,
        'forest'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر اعتماد المصروفات الشهرية', 'rose');
    } finally {
      setPostingRecurring(false);
    }
  };

  const handleExpenseOcrFile = async (ev: ChangeEvent<HTMLInputElement>) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (!file || scanningOcr) return;
    setScanningOcr(true);
    try {
      const dataUrl = await compressInvoiceImageToDataUrl(file);
      const res = await scanPurchaseInvoiceWithAi({
        imageDataUrl: dataUrl,
        currencyCode: activeTenant.currency_code,
        vatMode: activeTenant.vat_mode,
        vatRate: activeTenant.vat_rate,
        todayIso,
        rawMaterials: [],
        suppliers: [],
      });
      if (!res.ok) {
        showToast(`⚠️ ${res.error}`, 'amber');
        return;
      }
      const draft = mapOcrInvoiceToExpenseDraft(res.invoice, todayIso);
      setEditingId(null);
      setTitle(draft.title);
      setCategory(draft.category);
      setCostType(draft.costType);
      setAmount(draft.amount > 0 ? String(draft.amount) : '');
      setExpenseDate(draft.expenseDate);
      setNotes(draft.notes);
      showToast('✨ تمت قراءة فاتورة المصروف بالذكاء الاصطناعي — راجع المبلغ واضغط حفظ', 'forest');
      window.setTimeout(() => amountInputRef.current?.focus(), 60);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر مسح صورة المصروف', 'rose');
    } finally {
      setScanningOcr(false);
    }
  };

  const paged = filtered.slice(
    (page - 1) * TABLE_PAGINATION_SIZE,
    page * TABLE_PAGINATION_SIZE
  );

  const resetForm = () => {
    setEditingId(null);
    setTitle('');
    setCategory('إيجار');
    setCostType('fixed');
    setAmount('');
    setExpenseDate(todayIso);
    setNotes('');
  };

  const startEdit = (e: Expense) => {
    setEditingId(e.id);
    setTitle(e.title);
    setCategory(e.category);
    setCostType(getExpenseCostType(e));
    setAmount(String(e.amount));
    setExpenseDate(e.expense_date);
    setNotes(e.notes || '');
  };

  const handleCategoryChange = (nextCat: string) => {
    setCategory(nextCat);
    setCostType(inferExpenseCostType(nextCat));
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
        cost_type: costType,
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
      ['التاريخ', 'بيان المصروف', 'التصنيف', 'نوع التكلفة', 'ملاحظات', 'المبلغ'],
      filtered.map((e) => [
        e.expense_date,
        e.title,
        e.category,
        getExpenseCostType(e) === 'fixed' ? 'ثابت' : 'متغير',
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
              <p className="text-xs text-gray-500">
                يُصنّف ثابتاً أو متغيراً لحساب نقطة التعادل وصافي الربح تلقائياً
              </p>
            </div>
          </div>
          {editingId && (
            <button type="button" onClick={resetForm} className="btn btn-ghost btn-sm">
              إلغاء التعديل
            </button>
          )}
        </div>

        {/* AI Expense OCR + Quick Waste Actions */}
        <div className="grid grid-cols-2 gap-2">
          <input name="expenses_page_file_1"
            ref={ocrFileInputRef}
            type="file"
            accept="image/*"
            capture="environment"
            onChange={(e) => void handleExpenseOcrFile(e)}
            className="hidden"
          />
          <button
            type="button"
            disabled={scanningOcr}
            onClick={() => {
              if (!hasAiOcrFeature) {
                openFeatureLockedModal('aiAssistant');
                return;
              }
              ocrFileInputRef.current?.click();
            }}
            className="btn btn-accent btn-sm"
            title="تصوير فاتورة كهرباء أو غاز أو صيانة لتعبئة المصروف تلقائياً بالذكاء الاصطناعي"
          >
            {scanningOcr ? '⏳ جاري القراءة...' : hasAiOcrFeature ? '📸 تصوير فاتورة OCR' : '🔒 تصوير OCR'}
          </button>
          <button
            type="button"
            onClick={() => setWasteModalOpen(true)}
            className="btn btn-danger btn-sm"
            title="تسجيل هالك أو تالف أو ضيافة ليُخصم من الربح"
          >
            🗑️ تسجيل هالك سريع
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3 text-xs">
          <div className="flex flex-wrap gap-1.5">
            {QUICK_SWEETS_EXPENSE_PRESETS.map((preset) => (
              <button
                key={preset.label}
                type="button"
                onClick={() => {
                  setTitle(preset.title);
                  setCategory(preset.category);
                  setCostType(preset.costType);
                  window.setTimeout(() => amountInputRef.current?.focus(), 30);
                }}
                className="btn btn-secondary btn-sm !h-7"
              >
                {preset.label}
              </button>
            ))}
          </div>

          <div>
            <label htmlFor="exp-title-inp" className="font-bold text-gray-700 block mb-1">
              بيان المصروف *
            </label>
            <input
              id="exp-title-inp"
              name="title"
              type="text"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="مثال: إيجار المحل، علب تغليف، كهرباء..."
              className="w-full h-10 px-3 bg-stoneBg border border-gray-200 rounded-xl font-bold focus:outline-none focus:border-forest"
            />
          </div>

          <fieldset className="bg-stoneBg rounded-xl p-2.5 border border-gray-200 space-y-1.5">
            <legend className="text-[11px] font-extrabold text-gray-800 px-1">
              نوع التكلفة (لحساب نقطة التعادل) *
            </legend>
            <div className="grid grid-cols-2 gap-2">
              <label
                className={`flex items-center gap-1.5 p-2 rounded-lg border cursor-pointer font-bold ${
                  costType === 'fixed'
                    ? 'bg-indigo-50 border-indigo-400 text-indigo-950'
                    : 'bg-white border-gray-200 text-gray-700'
                }`}
              >
                <input
                  type="radio"
                  name="cost_type"
                  value="fixed"
                  checked={costType === 'fixed'}
                  onChange={() => setCostType('fixed')}
                  className="accent-forest"
                />
                <span>🏢 ثابت (إيجار/رواتب)</span>
              </label>
              <label
                className={`flex items-center gap-1.5 p-2 rounded-lg border cursor-pointer font-bold ${
                  costType === 'variable'
                    ? 'bg-amber-50 border-amber-400 text-amber-950'
                    : 'bg-white border-gray-200 text-gray-700'
                }`}
              >
                <input
                  type="radio"
                  name="cost_type"
                  value="variable"
                  checked={costType === 'variable'}
                  onChange={() => setCostType('variable')}
                  className="accent-forest"
                />
                <span>📦 متغير (تشغيل/تغليف)</span>
              </label>
            </div>
          </fieldset>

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
              <label htmlFor="exp-cat-sel" className="font-bold text-gray-700 block mb-1">
                التصنيف *
              </label>
              <select
                id="exp-cat-sel"
                name="category"
                value={category}
                onChange={(e) => handleCategoryChange(e.target.value)}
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
                ref={amountInputRef}
                id="exp-amt-inp"
                name="amount"
                type="number"
                required
                min={minCurrencyStep}
                step="any"
                dir="ltr"
                inputMode="decimal"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder="0.00"
                className="w-full h-10 px-3 bg-stoneBg border border-gray-200 rounded-xl font-extrabold text-forest"
              />
            </div>
          </div>

          <div>
            <label htmlFor="exp-date-inp" className="font-bold text-gray-700 block mb-1">
              التاريخ *
            </label>
            <input
              id="exp-date-inp"
              name="expense_date"
              type="date"
              required
              value={expenseDate}
              onChange={(e) => setExpenseDate(e.target.value)}
              className="w-full h-10 px-3 bg-stoneBg border border-gray-200 rounded-xl font-bold"
            />
          </div>

          <div>
            <label htmlFor="exp-notes-inp" className="font-bold text-gray-700 block mb-1">
              ملاحظات إضافية
            </label>
            <textarea
              id="exp-notes-inp"
              name="notes"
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

      {/* Right Column: Fixed/Variable Summary + Table */}
      <div className="lg:col-span-8 space-y-4">
        {/* Fixed vs Variable KPI Strip */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
          <div className="bg-indigo-50 rounded-2xl p-4 border border-indigo-200">
            <span className="font-bold text-indigo-900">🏢 المصروفات الثابتة (إيجار، رواتب...)</span>
            <p className="text-lg font-black text-indigo-950 mt-1">{fmt(totals.fixed)}</p>
            <span className="text-[11px] font-bold text-indigo-800">
              تُستخدم لحساب نقطة التعادل اليومية والشهرية
            </span>
          </div>
          <div className="bg-amber-50 rounded-2xl p-4 border border-amber-200">
            <span className="font-bold text-amber-900">📦 المصروفات المتغيرة (تغليف، كهرباء...)</span>
            <p className="text-lg font-black text-amber-950 mt-1">{fmt(totals.variable)}</p>
            <span className="text-[11px] font-bold text-amber-800">
              تُضاف لتكلفة المكونات في هامش المساهمة
            </span>
          </div>
          <div className="bg-rose-50 rounded-2xl p-4 border border-rose-200 flex flex-col justify-between">
            <div>
              <span className="font-bold text-rose-900">💸 الإجمالي الكلي للمصروفات</span>
              <p className="text-lg font-black text-rose-700 mt-1">{fmt(totals.grandTotal)}</p>
            </div>
            {canOpenManagement && (
              <Link
                to="/management"
                className="text-[11px] font-extrabold text-forest underline mt-1 inline-block"
              >
                🎯 عرض نقطة التعادل و P&amp;L الشهري ←
              </Link>
            )}
          </div>
        </div>

        {/* Recurring Monthly Fixed Expenses — 1-Click Monthly Posting */}
        <div className="bg-white rounded-2xl p-4 sm:p-5 border border-indigo-200 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-extrabold text-sm sm:text-base text-indigo-950">
                📅 المصروفات الشهرية الثابتة المتكررة (إيجار، رواتب، إنترنت...)
              </h2>
              <p className="text-[11px] text-gray-600">
                سجّل مصاريفك الثابتة مرة واحدة واعتمدها بداية كل شهر بضغطة زر دون تكرار الإدخال
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {missingThisMonthTemplates.length > 0 && (
                <button
                  type="button"
                  disabled={postingRecurring}
                  onClick={() => void handlePostRecurringForMonth()}
                  className="btn btn-primary btn-sm"
                >
                  {postingRecurring
                    ? '⏳ جاري الاعتماد...'
                    : `⚡ اعتماد ${missingThisMonthTemplates.length} مصروف لشهر ${currentMonthKey}`}
                </button>
              )}
              {recurringTemplates.length === 0 && canEditRecurring && (
                <button
                  type="button"
                  onClick={async () => {
                    const seeded: RecurringExpenseTemplate[] = STARTER_RECURRING_EXPENSES.map((t) => ({
                      ...t,
                      id: generateUuidV4(),
                    }));
                    await persistRecurringTemplates(seeded);
                    setRecurringEditorOpen(true);
                    showToast('✨ تم تجهيز قوالب المصروفات الثابتة — عدّل المبالغ حسب محلك', 'forest');
                  }}
                  className="btn btn-soft btn-sm"
                >
                  ✨ قوالب معمل جاهزة
                </button>
              )}
              {canEditRecurring && (
                <button
                  type="button"
                  aria-expanded={recurringEditorOpen}
                  onClick={() => setRecurringEditorOpen((v) => !v)}
                  className="btn btn-secondary btn-sm"
                >
                  {recurringEditorOpen ? 'إخفاء الإدارة' : `⚙️ إدارة القوالب (${recurringTemplates.length})`}
                </button>
              )}
            </div>
          </div>

          {recurringTemplates.length > 0 && !recurringEditorOpen && (
            <div className="flex flex-wrap gap-1.5 text-[11px]">
              {recurringTemplates
                .filter((t) => t.active)
                .map((t) => {
                  const isMissing = missingThisMonthTemplates.some((m) => m.id === t.id);
                  return (
                    <span
                      key={t.id}
                      className={`px-2.5 py-1 rounded-xl border font-bold ${
                        isMissing
                          ? 'bg-amber-50 border-amber-300 text-amber-950'
                          : 'bg-emerald-50 border-emerald-200 text-emerald-800'
                      }`}
                    >
                      {isMissing ? '⏳' : '✅'} {t.title}: {fmt(t.amount)}
                    </span>
                  );
                })}
            </div>
          )}

          {recurringEditorOpen && canEditRecurring && (
            <div className="bg-stoneBg rounded-2xl p-3.5 border border-gray-200 space-y-3 text-xs">
              {recurringTemplates.length > 0 && (
                <div className="space-y-1.5">
                  {recurringTemplates.map((tpl) => (
                    <div
                      key={tpl.id}
                      className="flex flex-wrap items-center gap-2 bg-white rounded-xl p-2 border border-gray-200"
                    >
                      <input name="expenses_page_checkbox_2"
                        type="checkbox"
                        checked={tpl.active}
                        aria-label={`تفعيل ${tpl.title}`}
                        onChange={(e) =>
                          void persistRecurringTemplates(
                            recurringTemplates.map((x) =>
                              x.id === tpl.id ? { ...x, active: e.target.checked } : x
                            )
                          )
                        }
                        className="w-4 h-4 accent-forest rounded"
                      />
                      <span className="font-extrabold text-gray-900 flex-1 min-w-[120px]">
                        {tpl.title}{' '}
                        <span className="text-[10px] font-semibold text-gray-500">({tpl.category})</span>
                      </span>
                      <input name="expenses_page_number_3"
                        type="number"
                        min="1"
                        step="any"
                        dir="ltr"
                        aria-label={`مبلغ ${tpl.title}`}
                        value={tpl.amount}
                        onChange={(e) => {
                          const v = Math.max(0, Number(e.target.value) || 0);
                          void persistRecurringTemplates(
                            recurringTemplates.map((x) => (x.id === tpl.id ? { ...x, amount: v } : x))
                          );
                        }}
                        className="w-24 h-8 px-2 bg-stoneBg border border-gray-200 rounded-lg font-mono font-bold text-center"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          void persistRecurringTemplates(
                            recurringTemplates.filter((x) => x.id !== tpl.id)
                          )
                        }
                        className="btn btn-danger btn-icon-sm !w-7 !h-7"
                        title="حذف القالب"
                      >
                        ✕
                      </button>
                    </div>
                  ))}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end pt-2 border-t border-gray-200">
                <div className="sm:col-span-5">
                  <label htmlFor="rec-new-title" className="block font-bold text-gray-700 mb-1">
                    اسم المصروف الشهري الثابت
                  </label>
                  <input
                    id="rec-new-title"
                    type="text"
                    value={newRecTitle}
                    onChange={(e) => setNewRecTitle(e.target.value)}
                    placeholder="مثال: إيجار المعمل"
                    className="w-full h-9 px-2.5 bg-white border border-gray-200 rounded-xl font-bold"
                  />
                </div>
                <div className="sm:col-span-3">
                  <label htmlFor="rec-new-cat" className="block font-bold text-gray-700 mb-1">
                    التصنيف
                  </label>
                  <select
                    id="rec-new-cat"
                    value={newRecCat}
                    onChange={(e) => setNewRecCat(e.target.value)}
                    className="w-full h-9 px-2 bg-white border border-gray-200 rounded-xl font-bold"
                  >
                    {availableCategories.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="sm:col-span-2">
                  <label htmlFor="rec-new-amt" className="block font-bold text-gray-700 mb-1">
                    المبلغ
                  </label>
                  <input
                    id="rec-new-amt"
                    type="number"
                    min="1"
                    step="any"
                    dir="ltr"
                    value={newRecAmt}
                    onChange={(e) => setNewRecAmt(e.target.value)}
                    placeholder="0"
                    className="w-full h-9 px-2 bg-white border border-gray-200 rounded-xl font-mono font-bold text-center"
                  />
                </div>
                <div className="sm:col-span-2">
                  <button
                    type="button"
                    onClick={async () => {
                      const amtVal = Number(newRecAmt);
                      if (!newRecTitle.trim() || !Number.isFinite(amtVal) || amtVal <= 0) {
                        showToast('⚠️ أدخل اسم المصروف ومبلغاً أكبر من صفر', 'amber');
                        return;
                      }
                      await persistRecurringTemplates([
                        ...recurringTemplates,
                        {
                          id: generateUuidV4(),
                          title: newRecTitle.trim(),
                          category: newRecCat,
                          amount: roundMoney(amtVal, dec),
                          active: true,
                        },
                      ]);
                      setNewRecTitle('');
                      setNewRecAmt('');
                      showToast('✅ تمت إضافة المصروف الشهري المتكرر', 'forest');
                    }}
                    className="btn btn-primary btn-sm w-full h-9"
                  >
                    + إضافة
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        <div className="bg-white rounded-2xl p-4 sm:p-5 border border-gray-200 space-y-3">
          <h2 className="font-extrabold text-base text-gray-900">ملخص المصروفات حسب التصنيف</h2>

          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2.5 text-xs">
            {catTotals.length === 0 ? (
              <p className="col-span-full text-gray-600 font-bold py-2">لا توجد مصروفات مسجلة بعد</p>
            ) : (
              catTotals.map(([cat, info]) => (
                <div key={cat} className="bg-stoneBg rounded-xl p-3 border border-gray-200">
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-[11px] font-bold text-gray-700 truncate">{cat}</span>
                    <span
                      className={`px-1.5 py-0.5 rounded text-[9px] font-extrabold shrink-0 ${
                        info.costType === 'fixed'
                          ? 'bg-indigo-100 text-indigo-900'
                          : 'bg-amber-100 text-amber-900'
                      }`}
                    >
                      {info.costType === 'fixed' ? 'ثابت' : 'متغير'}
                    </span>
                  </div>
                  <p className="font-extrabold text-gray-900 mt-0.5">{fmt(info.sum)}</p>
                </div>
              ))
            )}
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-gray-200 overflow-hidden">
          <search>
            <div className="p-4 border-b border-gray-100 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-extrabold text-base text-gray-900">سجل المصروفات التفصيلي</h3>
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative">
                    <label htmlFor="exp-search-inp" className="visually-hidden">
                      بحث في المصروفات
                    </label>
                    <span
                      aria-hidden="true"
                      className="absolute inset-y-0 right-2.5 flex items-center text-gray-400 text-xs pointer-events-none"
                    >
                      🔍
                    </span>
                    <input
                      id="exp-search-inp"
                      name="expense_search"
                      type="search"
                      value={searchInput}
                      onChange={(e) => setSearchInput(e.target.value)}
                      placeholder="بحث في المصروفات..."
                      className="w-40 sm:w-48 h-9 pr-7 pl-2.5 bg-stoneBg border border-gray-200 rounded-xl text-xs font-bold"
                    />
                  </div>
                  <select name="expenses_page_select_4"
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

              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    ['ALL', 'الكل'],
                    ['fixed', '🏢 ثابتة فقط'],
                    ['variable', '📦 متغيرة فقط'],
                  ] as const
                ).map(([val, lbl]) => (
                  <button
                    key={val}
                    type="button"
                    aria-pressed={filterCostType === val}
                    onClick={() => {
                      setFilterCostType(val);
                      setPage(1);
                    }}
                    className={`px-3 py-1 rounded-full text-[11px] font-extrabold border transition-colors ${
                      filterCostType === val
                        ? 'bg-forest text-white border-forest'
                        : 'bg-stoneBg text-gray-700 border-gray-200 hover:border-forest'
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            </div>
          </search>

          <div
            tabIndex={0}
            role="region"
            aria-labelledby={tableCaptionId}
            className="overflow-x-auto"
          >
            <table className="w-full text-right border-collapse">
              <caption id={tableCaptionId} className="visually-hidden">
                جدول المصروفات التشغيلية الثابتة والمتغيرة
              </caption>
              <thead>
                <tr className="bg-stoneBg text-gray-600 text-xs font-extrabold border-b border-gray-200">
                  <th scope="col" className="py-3 px-4">التاريخ</th>
                  <th scope="col" className="py-3 px-3">بيان المصروف</th>
                  <th scope="col" className="py-3 px-3">التصنيف والنوع</th>
                  <th scope="col" className="py-3 px-3">ملاحظات</th>
                  <th scope="col" className="py-3 px-3">المبلغ</th>
                  <th scope="col" className="py-3 px-4 text-center">إجراءات</th>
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
                  paged.map((exp) => {
                    const ct = getExpenseCostType(exp);
                    return (
                      <tr key={exp.id} className="hover:bg-stoneBg/60">
                        <td className="py-3 px-4 font-mono text-xs font-bold text-gray-600 whitespace-nowrap">
                          {exp.expense_date}
                        </td>
                        <th scope="row" className="py-3 px-3 font-extrabold text-gray-900 text-right">
                          {exp.title}
                        </th>
                        <td className="py-3 px-3 whitespace-nowrap">
                          <div className="flex items-center gap-1.5">
                            <span className="px-2 py-0.5 rounded-lg bg-stoneBg border border-gray-200 text-[11px] font-bold">
                              {exp.category}
                            </span>
                            <span
                              className={`px-1.5 py-0.5 rounded-md text-[10px] font-extrabold ${
                                ct === 'fixed'
                                  ? 'bg-indigo-50 text-indigo-800 border border-indigo-200'
                                  : 'bg-amber-50 text-amber-900 border border-amber-200'
                              }`}
                            >
                              {ct === 'fixed' ? '🏢 ثابت' : '📦 متغير'}
                            </span>
                          </div>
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
                              aria-label={`تعديل مصروف ${exp.title}`}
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
                              aria-label={`حذف مصروف ${exp.title}`}
                              className="btn btn-danger btn-sm"
                            >
                              حذف
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          <PaginationBar page={page} totalItems={filtered.length} onPageChange={setPage} />
        </div>
      </div>

      <QuickWasteModal
        open={wasteModalOpen}
        onClose={() => setWasteModalOpen(false)}
        tenant={activeTenant}
        branchId={activeBranch.id}
        actorName={activeStaff?.name || 'الإدارة'}
        products={products}
        rawMaterials={rawMaterials}
      />
    </div>
  );
}

export default ExpensesPage;
