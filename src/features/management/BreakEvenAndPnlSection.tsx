import { useEffect, useId, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import type { Branch, Tenant, WasteLog } from '../../contracts/types';
import { db, writeWithOutbox } from '../../db/dexie';
import {
  buildMonthlyPnlCsvRows,
  buildOwnerDailyPulseWhatsAppMessage,
  type BreakEvenMetrics,
  type CashFlowSummary,
  type MonthlyPnlReport,
  type ProductProfitabilityItem,
} from '../../services/financialAnalysis';
import {
  exportCsvFile,
  formatDateTime,
  openExternalLinkSafely,
  toLocalDateIso,
  triggerElementPrint,
} from '../../services/formatters';
import { formatMoney, getCurrencyInfo, roundMoney } from '../../services/mathEngine';
import { sendWhatsAppMessage } from '../../services/whatsappAutomation';
import { useAuthStore } from '../../stores/authStore';
import { useSyncStore } from '../../stores/syncStore';
import { useUiStore } from '../../stores/uiStore';

interface BreakEvenDashboardCardProps {
  tenant: Tenant;
  pnl: MonthlyPnlReport;
  breakEven: BreakEvenMetrics;
  cashFlow: CashFlowSummary;
  canEditConfig: boolean;
  canOpenExpenses: boolean;
  onOpenPnlTab: () => void;
  onOpenWasteModal: () => void;
  onPreviewConfigChange: (workingDays: number, fixedOverride: number | null) => void;
}

export function BreakEvenDashboardCard({
  tenant,
  pnl,
  breakEven,
  cashFlow,
  canEditConfig,
  canOpenExpenses,
  onOpenPnlTab,
  onOpenWasteModal,
  onPreviewConfigChange,
}: BreakEvenDashboardCardProps) {
  const showToast = useUiStore((s) => s.showToast);
  const [sendingPulse, setSendingPulse] = useState(false);
  const [configOpen, setConfigOpen] = useState(false);
  const [workingDaysInput, setWorkingDaysInput] = useState(String(breakEven.workingDays));
  const [fixedBudgetInput, setFixedBudgetInput] = useState(
    tenant.menu_design?.monthlyFixedOverheadOverride
      ? String(tenant.menu_design.monthlyFixedOverheadOverride)
      : ''
  );
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setWorkingDaysInput(String(tenant.menu_design?.workingDaysPerMonth || 30));
    setFixedBudgetInput(
      tenant.menu_design?.monthlyFixedOverheadOverride
        ? String(tenant.menu_design.monthlyFixedOverheadOverride)
        : ''
    );
  }, [
    tenant.id,
    tenant.menu_design?.workingDaysPerMonth,
    tenant.menu_design?.monthlyFixedOverheadOverride,
  ]);

  const fmt = (v: number) => formatMoney(v, tenant.currency_code, tenant.currency_symbol);
  const dec = getCurrencyInfo(tenant.currency_code).decimals;

  const handleSaveConfig = async (e: FormEvent) => {
    e.preventDefault();
    const safeDays = Math.min(31, Math.max(1, Math.round(Number(workingDaysInput) || 30)));
    const parsedBudget = Number(fixedBudgetInput);
    const safeBudget =
      fixedBudgetInput.trim() !== '' && Number.isFinite(parsedBudget) && parsedBudget > 0
        ? roundMoney(parsedBudget, dec)
        : null;

    onPreviewConfigChange(safeDays, safeBudget);

    if (!canEditConfig) {
      showToast('✅ تم تطبيق الإعدادات للمعاينة في هذه الجلسة', 'forest');
      setConfigOpen(false);
      return;
    }

    setSaving(true);
    try {
      const updatedTenant: Tenant = {
        ...tenant,
        menu_design: {
          ...tenant.menu_design,
          workingDaysPerMonth: safeDays,
          monthlyFixedOverheadOverride: safeBudget,
        },
        updated_at: new Date().toISOString(),
      };
      await writeWithOutbox({
        table: db.tenants,
        record: updatedTenant,
        tenantId: tenant.id,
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
      showToast('✅ تم حفظ إعدادات نقطة التعادل بنجاح', 'forest');
      setConfigOpen(false);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر حفظ إعدادات نقطة التعادل', 'rose');
    } finally {
      setSaving(false);
    }
  };

  const dailyPctBar = Math.min(100, Math.max(0, breakEven.todayAchievedPct));
  const monthlyPctBar = Math.min(100, Math.max(0, breakEven.monthlyAchievedPct));
  const todayProfitable = breakEven.todayNetProfit >= 0;

  const handleSendDailyPulseWhatsApp = async () => {
    if (sendingPulse) return;
    setSendingPulse(true);
    try {
      const text = buildOwnerDailyPulseWhatsAppMessage({ tenant, pnl, cashFlow });
      const res = await sendWhatsAppMessage({
        phone: tenant.phone || '',
        text,
        tenant,
        allowFallbackToWaMe: true,
      });
      if (res.ok && res.via !== 'wa_me') {
        showToast('💬 تم إرسال ملخص نبض اليوم لواتساب المالك آلياً', 'forest');
      } else if (res.error) {
        showToast(`ℹ️ ${res.error}`, 'amber');
      }
    } finally {
      setSendingPulse(false);
    }
  };

  return (
    <div className="bg-white rounded-2xl p-4 sm:p-5 border border-gray-200 space-y-4">
      {/* Owner 10-Second Daily Pulse Verdict Banner */}
      <div
        className={`rounded-2xl p-3.5 sm:p-4 border-2 flex flex-wrap items-center justify-between gap-3 ${
          todayProfitable
            ? 'bg-emerald-50/80 border-emerald-300'
            : 'bg-rose-50/80 border-rose-300'
        }`}
      >
        <div className="space-y-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`px-2.5 py-0.5 rounded-full text-xs font-black ${
                todayProfitable
                  ? 'bg-emerald-700 text-white'
                  : 'bg-rose-700 text-white'
              }`}
            >
              {todayProfitable ? '✅ نبض اليوم: رابح' : '⚠️ نبض اليوم: دون نقطة الربح'}
            </span>
            <span
              dir="ltr"
              className={`inline-block text-base sm:text-lg font-black ${
                todayProfitable ? 'text-emerald-900' : 'text-rose-800'
              }`}
            >
              {breakEven.todayNetProfit >= 0 ? '+' : ''}
              {fmt(breakEven.todayNetProfit)}
            </span>
          </div>
          <p className="text-[11px] font-bold text-gray-700 leading-relaxed flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span>
              💵 سيولة اليوم: داخل{' '}
              <strong dir="ltr" className="inline-block text-emerald-800">
                {fmt(cashFlow.todayCashIn)}
              </strong>
            </span>
            <span>
              • خارج{' '}
              <strong dir="ltr" className="inline-block text-rose-700">
                {fmt(cashFlow.todayCashOut)}
              </strong>
            </span>
            <span>
              • الصافي{' '}
              <strong
                dir="ltr"
                className={`inline-block ${cashFlow.todayNetCash >= 0 ? 'text-forest' : 'text-rose-700'}`}
              >
                {cashFlow.todayNetCash >= 0 ? '+' : ''}
                {fmt(cashFlow.todayNetCash)}
              </strong>
            </span>
            {breakEven.todayWasteCost > 0 && (
              <span>
                • 🗑️ هالك اليوم:{' '}
                <strong dir="ltr" className="inline-block text-rose-700">
                  {fmt(breakEven.todayWasteCost)}
                </strong>
              </span>
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 print:hidden shrink-0">
          <button
            type="button"
            onClick={onOpenWasteModal}
            className="btn btn-danger btn-sm"
            title="تسجيل هالك جاهز أو تالف أو ضيافة ليُخصم من صافي الربح"
          >
            🗑️ تسجيل هالك / ضيافة
          </button>
          <button
            type="button"
            disabled={sendingPulse}
            onClick={() => void handleSendDailyPulseWhatsApp()}
            className="btn btn-primary btn-sm"
          >
            {sendingPulse ? '⏳ جاري...' : '💬 ملخص اليوم واتساب'}
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-extrabold text-sm sm:text-base text-gray-900 flex items-center gap-2">
            <span>🎯</span>
            <span>نقطة التعادل اليومية والشهرية (Break-Even Point)</span>
          </h2>
          <p className="text-[11px] text-gray-500">
            محسوبة بدقة محاسبية عبر هامش المساهمة = المصروفات الثابتة ÷ (1 − نسبة التكاليف المتغيرة) ÷ {breakEven.workingDays} يوم عمل
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 print:hidden">
          <button
            type="button"
            aria-expanded={configOpen}
            onClick={() => setConfigOpen((v) => !v)}
            className="btn btn-secondary btn-sm"
          >
            ⚙️ إعدادات التعادل
          </button>
          <button type="button" onClick={onOpenPnlTab} className="btn btn-soft btn-sm">
            📑 تقرير P&amp;L الشهري
          </button>
        </div>
      </div>

      {configOpen && (
        <form
          onSubmit={handleSaveConfig}
          className="bg-stoneBg rounded-2xl p-3.5 border border-gray-200 grid grid-cols-1 sm:grid-cols-12 gap-3 items-end text-xs print:hidden"
        >
          <div className="sm:col-span-4">
            <label htmlFor="be-working-days" className="block font-bold text-gray-700 mb-1">
              أيام العمل الفعلية في الشهر *
            </label>
            <input
              id="be-working-days"
              name="working_days"
              type="number"
              min="1"
              max="31"
              step="1"
              dir="ltr"
              inputMode="numeric"
              value={workingDaysInput}
              onChange={(e) => setWorkingDaysInput(e.target.value)}
              className="w-full h-9 px-3 bg-white border border-gray-200 rounded-xl font-extrabold text-forest"
            />
          </div>
          <div className="sm:col-span-5">
            <label htmlFor="be-fixed-budget" className="block font-bold text-gray-700 mb-1">
              ميزانية المصروفات الثابتة الشهرية (اختياري)
            </label>
            <input
              id="be-fixed-budget"
              name="fixed_budget"
              type="number"
              min="0"
              step="any"
              dir="ltr"
              inputMode="decimal"
              aria-describedby="be-fixed-budget-hint"
              value={fixedBudgetInput}
              onChange={(e) => setFixedBudgetInput(e.target.value)}
              placeholder={`تلقائي من المصروفات المسجلة (${fmt(breakEven.loggedFixedExpenses)})`}
              className="w-full h-9 px-3 bg-white border border-gray-200 rounded-xl font-extrabold text-indigo-900"
            />
            <span id="be-fixed-budget-hint" className="text-[10px] text-gray-500">
              اتركه فارغاً ليُحسب تلقائياً من مجموع المصروفات «الثابتة» المسجلة في الشهر
            </span>
          </div>
          <div className="sm:col-span-3 flex items-center gap-1.5">
            <button type="submit" disabled={saving} className="btn btn-primary btn-sm flex-1 h-9">
              {saving ? '...' : '💾 حفظ'}
            </button>
            <button
              type="button"
              onClick={() => setConfigOpen(false)}
              className="btn btn-ghost btn-sm h-9"
            >
              إغلاق
            </button>
          </div>
        </form>
      )}

      {breakEven.monthlyStatus === 'no_fixed_costs' ? (
        <div className="bg-amber-50 border border-amber-200 rounded-2xl p-3.5 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="space-y-0.5">
            <p className="font-extrabold text-amber-950">
              ℹ️ لم تُسجّل مصروفات ثابتة (إيجار / رواتب) لهذا الشهر بعد
            </p>
            <p className="text-[11px] text-amber-800">
              سجّل مصروفاتك الثابتة من صفحة المصروفات أو أدخل ميزانية ثابتة تقديرية من زر «⚙️ إعدادات التعادل» ليظهر هدف المبيعات اليومي فوراً.
            </p>
          </div>
          {canOpenExpenses && (
            <Link to="/expenses" className="btn btn-accent btn-sm shrink-0">
              + تسجيل مصروف ثابت
            </Link>
          )}
        </div>
      ) : breakEven.monthlyStatus === 'unreachable' ? (
        <div className="bg-rose-50 border border-rose-200 rounded-2xl p-3.5 text-xs space-y-1">
          <p className="font-extrabold text-rose-900">
            ⚠️ تنبيه تسعير: هامش المساهمة الحالي ({breakEven.contributionMarginPct}%) غير كافٍ لتغطية المصروفات الثابتة
          </p>
          <p className="text-[11px] text-rose-800">
            تكلفة المكونات والمصروفات المتغيرة تساوي أو تتجاوز صافي المبيعات ({breakEven.variableCostPct}%). راجع تكلفة الوصفات أو أسعار البيع.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5 text-xs">
          {/* Today's Break-Even Tracker */}
          <div className="bg-stoneBg rounded-2xl p-3.5 border border-gray-200 space-y-2.5">
            <div className="flex items-start justify-between gap-2">
              <div>
                <span className="font-bold text-gray-600 block">🎯 نقطة التعادل اليومية (المطلوب يومياً)</span>
                <p className="text-lg font-black text-forest mt-0.5">
                  {fmt(breakEven.dailyBreakEvenSales || 0)}
                </p>
              </div>
              <span
                className={`px-2.5 py-1 rounded-full text-[11px] font-extrabold ${
                  breakEven.todayStatus === 'above'
                    ? 'bg-emerald-100 text-emerald-800 border border-emerald-200'
                    : 'bg-amber-100 text-amber-900 border border-amber-300'
                }`}
              >
                {breakEven.todayStatus === 'above' ? '✅ تجاوزت التعادل اليوم' : `متبقي ${fmt(breakEven.todayGapToBreakEven)}`}
              </span>
            </div>

            <div className="space-y-1">
              <div className="flex justify-between text-[11px] font-bold text-gray-700">
                <span>مبيعات اليوم (قبل الضريبة): {fmt(breakEven.todayNetSalesExVat)}</span>
                <span>{breakEven.todayAchievedPct}%</span>
              </div>
              <div className="h-2.5 bg-gray-200 rounded-full overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all ${
                    breakEven.todayStatus === 'above' ? 'bg-emerald-600' : 'bg-amber-500'
                  }`}
                  style={{ width: `${dailyPctBar}%` }}
                />
              </div>
            </div>

            <div className="pt-1.5 border-t border-gray-200 flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <span className="text-gray-600 font-semibold">
                ثابت اليوم: <strong>{fmt(breakEven.dailyFixedShare)}</strong> • مكونات:{' '}
                <strong>{fmt(breakEven.todayCogs)}</strong>
                {breakEven.todayWasteCost > 0 ? (
                  <>
                    {' • '}هالك: <strong className="text-rose-700">{fmt(breakEven.todayWasteCost)}</strong>
                  </>
                ) : null}
              </span>
              <span
                className={`font-black ${
                  breakEven.todayNetProfit >= 0 ? 'text-emerald-700' : 'text-rose-700'
                }`}
              >
                صافي اليوم: {breakEven.todayNetProfit >= 0 ? '+' : ''}
                {fmt(breakEven.todayNetProfit)}
              </span>
            </div>
          </div>

          {/* Monthly Break-Even Tracker */}
          <div className="bg-stoneBg rounded-2xl p-3.5 border border-gray-200 space-y-2.5">
            <div className="flex items-start justify-between gap-2">
              <div>
                <span className="font-bold text-gray-600 block">📅 نقطة التعادل الشهرية (المطلوب للشهر)</span>
                <p className="text-lg font-black text-indigo-950 mt-0.5">
                  {fmt(breakEven.monthlyBreakEvenSales || 0)}
                </p>
              </div>
              <span
                className={`px-2.5 py-1 rounded-full text-[11px] font-extrabold ${
                  breakEven.monthlyStatus === 'above'
                    ? 'bg-emerald-100 text-emerald-800 border border-emerald-200'
                    : 'bg-indigo-100 text-indigo-900 border border-indigo-200'
                }`}
              >
                {breakEven.monthlyStatus === 'above'
                  ? `هامش أمان +${fmt(breakEven.monthlySafetyMargin)}`
                  : `متبقي ${fmt(breakEven.monthlyGapToBreakEven)}`}
              </span>
            </div>

            <div className="space-y-1">
              <div className="flex justify-between text-[11px] font-bold text-gray-700">
                <span>صافي مبيعات الشهر (قبل الضريبة): {fmt(breakEven.netSalesExVat)}</span>
                <span>{breakEven.monthlyAchievedPct}%</span>
              </div>
              <div className="h-2.5 bg-gray-200 rounded-full overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all ${
                    breakEven.monthlyStatus === 'above' ? 'bg-emerald-600' : 'bg-indigo-600'
                  }`}
                  style={{ width: `${monthlyPctBar}%` }}
                />
              </div>
            </div>

            <div className="pt-1.5 border-t border-gray-200 flex flex-wrap items-center justify-between gap-2 text-[11px] text-gray-600 font-semibold">
              <span>
                الثابتة ({breakEven.usedFixedOverride ? 'تقديري' : 'مسجّل'}):{' '}
                <strong>{fmt(breakEven.effectiveFixedCosts)}</strong>
              </span>
              <span>
                هامش المساهمة:{' '}
                <strong className="text-forest">
                  {breakEven.contributionMarginPct}%
                  {breakEven.cmSource === 'catalog_estimate' ? ' (تقدير المنيو)' : ''}
                </strong>
              </span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

interface MonthlyPnlReportTabProps {
  tenant: Tenant;
  branch: Branch | null;
  pnl: MonthlyPnlReport;
  cashFlow: CashFlowSummary;
  profitability: ProductProfitabilityItem[];
  monthWasteLogs: WasteLog[];
  monthKey: string;
  onChangeMonthKey: (nextMonthKey: string) => void;
  onOpenWasteModal: () => void;
  onDeleteWasteLog?: (wasteId: string) => void;
}

export function MonthlyPnlReportTab({
  tenant,
  branch,
  pnl,
  cashFlow,
  profitability,
  monthWasteLogs,
  monthKey,
  onChangeMonthKey,
  onOpenWasteModal,
  onDeleteWasteLog,
}: MonthlyPnlReportTabProps) {
  const showToast = useUiStore((s) => s.showToast);
  const pnlCaptionId = useId();
  const profCaptionId = useId();
  const fmt = (v: number) => formatMoney(v, tenant.currency_code, tenant.currency_symbol);
  const pctOfRev = (v: number) =>
    pnl.netRevenueExVat > 0 ? `${roundMoney((v / pnl.netRevenueExVat) * 100, 1)}%` : '0%';

  const currentMonthIso = toLocalDateIso().slice(0, 7);
  const prevMonthDate = new Date();
  prevMonthDate.setDate(1);
  prevMonthDate.setMonth(prevMonthDate.getMonth() - 1);
  const prevMonthIso = toLocalDateIso(prevMonthDate).slice(0, 7);

  const handleExportCsv = () => {
    const { headers, rows } = buildMonthlyPnlCsvRows(pnl, tenant.currency_code);
    exportCsvFile(`قائمة-الأرباح-والخسائر-${pnl.monthKey}.csv`, headers, rows);
    showToast(`✅ تم تصدير قائمة الأرباح والخسائر لشهر ${pnl.monthLabelAr} بصيغة CSV`, 'forest');
  };

  const handleShareWhatsApp = () => {
    const be = pnl.breakEven;
    const lines = [
      `📑 *قائمة الأرباح والخسائر (P&L) — ${tenant.name_ar}*`,
      `الفترة: ${pnl.monthLabelAr} (${pnl.monthKey})`,
      '----------------',
      `صافي الإيرادات (قبل الضريبة): ${fmt(pnl.netRevenueExVat)}`,
      `(-) تكلفة البضاعة والمكونات (COGS): ${fmt(pnl.totalCogs)}`,
      `مجمل الربح (Gross Profit): ${fmt(pnl.grossProfit)} (${pnl.grossMarginPct}%)`,
      `(-) مصروفات ثابتة: ${fmt(pnl.fixedExpenses)}`,
      `(-) مصروفات متغيرة: ${fmt(pnl.variableExpenses)}`,
      ...(pnl.wasteCost > 0 ? [`(-) الهالك والتالف والضيافة: ${fmt(pnl.wasteCost)}`] : []),
      '----------------',
      `*💰 صافي الربح التشغيلي: ${fmt(pnl.operatingNetProfit)} (${pnl.netProfitMarginPct}%)*`,
      `💵 صافي السيولة النقدية (Cash Flow): ${fmt(cashFlow.netCashFlow)}`,
      be.monthlyBreakEvenSales !== null
        ? `🎯 نقطة التعادل الشهرية: ${fmt(be.monthlyBreakEvenSales)} • اليومية: ${fmt(be.dailyBreakEvenSales || 0)}`
        : '',
      `🏛️ صافي الضريبة التقديري: ${fmt(pnl.netVatDue)}`,
    ].filter(Boolean);
    openExternalLinkSafely(`https://wa.me/?text=${encodeURIComponent(lines.join('\n'))}`);
  };

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <div className="bg-white rounded-2xl p-4 border border-gray-200 flex flex-wrap items-center justify-between gap-3 print:hidden">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <label htmlFor="pnl-month-picker" className="font-extrabold text-gray-800">
            اختر الشهر:
          </label>
          <input
            id="pnl-month-picker"
            name="pnl_month"
            type="month"
            dir="ltr"
            value={monthKey}
            onChange={(e) => {
              if (e.target.value) onChangeMonthKey(e.target.value);
            }}
            className="h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-extrabold text-forest"
          />
          <button
            type="button"
            onClick={() => onChangeMonthKey(currentMonthIso)}
            className={`btn btn-sm ${monthKey === currentMonthIso ? 'btn-primary' : 'btn-secondary'}`}
          >
            هذا الشهر
          </button>
          <button
            type="button"
            onClick={() => onChangeMonthKey(prevMonthIso)}
            className={`btn btn-sm ${monthKey === prevMonthIso ? 'btn-primary' : 'btn-secondary'}`}
          >
            الشهر السابق
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => triggerElementPrint('printable-monthly-pnl', 'print-a4')}
            className="btn btn-primary btn-sm"
          >
            🖨️ طباعة P&amp;L (A4)
          </button>
          <button type="button" onClick={handleExportCsv} className="btn btn-secondary btn-sm">
            ⬇️ تصدير Excel / CSV
          </button>
          <button type="button" onClick={handleShareWhatsApp} className="btn btn-soft btn-sm">
            💬 واتساب
          </button>
        </div>
      </div>

      {/* Printable Official Monthly Income Statement (A4) */}
      <div
        id="printable-monthly-pnl"
        className="bg-white rounded-2xl p-5 sm:p-6 border border-gray-200 space-y-5 text-right"
      >
        {/* Document Header */}
        <div className="border-b-2 border-gray-200 pb-4 flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <h2 className="text-lg sm:text-xl font-black text-forest">
              📑 قائمة الدخل والأرباح والخسائر الشهرية (P&amp;L)
            </h2>
            <p className="text-sm font-extrabold text-gray-900">
              {tenant.name_ar} {branch ? `— ${branch.name}` : ''}
            </p>
            {tenant.vat_number && (
              <p className="text-xs text-gray-600 font-semibold">
                الرقم الضريبي: <span className="font-mono">{tenant.vat_number}</span>
              </p>
            )}
          </div>
          <div className="text-xs text-gray-600 space-y-1 text-right sm:text-left">
            <p className="font-extrabold text-gray-900 text-sm">{pnl.monthLabelAr}</p>
            <p>
              الفواتير: <strong>{pnl.ordersCount}</strong> • المرتجعات: <strong>{pnl.returnsCount}</strong> • القطع:{' '}
              <strong>{pnl.totalPiecesSold}</strong>
            </p>
            <p className="text-[11px] text-gray-500">تاريخ الطباعة: {formatDateTime(new Date().toISOString())}</p>
          </div>
        </div>

        {/* Semantic P&L Table */}
        <div
          tabIndex={0}
          role="region"
          aria-labelledby={pnlCaptionId}
          className="overflow-x-auto border border-gray-200 rounded-2xl"
        >
          <table className="w-full text-right border-collapse text-xs sm:text-sm">
            <caption id={pnlCaptionId} className="visually-hidden">
              قائمة الأرباح والخسائر الشهرية لشهر {pnl.monthLabelAr}
            </caption>
            <thead>
              <tr className="bg-stoneBg text-gray-700 text-xs font-extrabold border-b border-gray-200">
                <th scope="col" className="py-3 px-4">البند المحاسبي</th>
                <th scope="col" className="py-3 px-3 text-left whitespace-nowrap">المبلغ</th>
                <th scope="col" className="py-3 px-4 text-center whitespace-nowrap">النسبة من الإيراد</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {/* Revenue */}
              <tr className="bg-emerald-50/40">
                <th scope="row" className="py-2.5 px-4 font-extrabold text-gray-900">
                  إجمالي المبيعات (قبل الضريبة)
                </th>
                <td className="py-2.5 px-3 text-left font-bold whitespace-nowrap">
                  {fmt(pnl.grossSalesExVat)}
                </td>
                <td className="py-2.5 px-4 text-center text-gray-500">—</td>
              </tr>
              <tr>
                <th scope="row" className="py-2 px-6 font-semibold text-rose-700">
                  (-) المرتجعات وإشعارات الدائن (قبل الضريبة)
                </th>
                <td className="py-2 px-3 text-left font-bold text-rose-700 whitespace-nowrap">
                  {pnl.returnsExVat > 0 ? `- ${fmt(pnl.returnsExVat)}` : fmt(0)}
                </td>
                <td className="py-2 px-4 text-center text-gray-500">—</td>
              </tr>
              <tr className="bg-stoneBg/80 font-extrabold">
                <th scope="row" className="py-3 px-4 text-gray-900">
                  صافي الإيرادات (Net Revenue)
                  <span className="block text-[11px] font-semibold text-gray-500 mt-0.5">
                    قطاعي: {fmt(pnl.retailSalesExVat)} • جملة: {fmt(pnl.wholesaleSalesExVat)}
                  </span>
                </th>
                <td className="py-3 px-3 text-left text-forest font-black whitespace-nowrap">
                  {fmt(pnl.netRevenueExVat)}
                </td>
                <td className="py-3 px-4 text-center font-extrabold text-forest">100%</td>
              </tr>

              {/* COGS & Gross Profit */}
              <tr>
                <th scope="row" className="py-2.5 px-6 font-bold text-amber-800">
                  (-) تكلفة البضاعة والمكونات (COGS)
                </th>
                <td className="py-2.5 px-3 text-left font-bold text-amber-800 whitespace-nowrap">
                  - {fmt(pnl.totalCogs)}
                </td>
                <td className="py-2.5 px-4 text-center font-bold text-amber-800">
                  {pctOfRev(pnl.totalCogs)}
                </td>
              </tr>
              <tr className="bg-emerald-50/70 font-extrabold">
                <th scope="row" className="py-3 px-4 text-emerald-950">
                  مجمل الربح (Gross Profit)
                </th>
                <td className="py-3 px-3 text-left text-emerald-800 font-black whitespace-nowrap">
                  {fmt(pnl.grossProfit)}
                </td>
                <td className="py-3 px-4 text-center font-black text-emerald-800">
                  {pnl.grossMarginPct}%
                </td>
              </tr>

              {/* Fixed Expenses */}
              <tr className="bg-indigo-50/50">
                <th scope="row" colSpan={3} className="py-2 px-4 text-xs font-black text-indigo-950">
                  🏢 المصروفات الثابتة (Fixed Operating Expenses)
                </th>
              </tr>
              {pnl.fixedBreakdown.length === 0 ? (
                <tr>
                  <td colSpan={3} className="py-2 px-6 text-xs text-gray-500">
                    لا توجد مصروفات ثابتة مسجّلة في هذا الشهر
                  </td>
                </tr>
              ) : (
                pnl.fixedBreakdown.map((item) => (
                  <tr key={`fix_${item.category}`}>
                    <th scope="row" className="py-2 px-6 font-semibold text-gray-700">
                      {item.category} <span className="text-[11px] text-gray-400">({item.count})</span>
                    </th>
                    <td className="py-2 px-3 text-left font-bold text-rose-700 whitespace-nowrap">
                      - {fmt(item.amount)}
                    </td>
                    <td className="py-2 px-4 text-center text-gray-600">{pctOfRev(item.amount)}</td>
                  </tr>
                ))
              )}
              <tr className="bg-indigo-50/30 font-extrabold">
                <th scope="row" className="py-2.5 px-4 text-indigo-950">
                  إجمالي المصروفات الثابتة
                </th>
                <td className="py-2.5 px-3 text-left text-indigo-950 whitespace-nowrap">
                  - {fmt(pnl.fixedExpenses)}
                </td>
                <td className="py-2.5 px-4 text-center text-indigo-950">
                  {pctOfRev(pnl.fixedExpenses)}
                </td>
              </tr>

              {/* Variable Expenses */}
              <tr className="bg-amber-50/50">
                <th scope="row" colSpan={3} className="py-2 px-4 text-xs font-black text-amber-950">
                  📦 المصروفات المتغيرة (Variable Operating Expenses)
                </th>
              </tr>
              {pnl.variableBreakdown.length === 0 ? (
                <tr>
                  <td colSpan={3} className="py-2 px-6 text-xs text-gray-500">
                    لا توجد مصروفات متغيرة مسجّلة في هذا الشهر
                  </td>
                </tr>
              ) : (
                pnl.variableBreakdown.map((item) => (
                  <tr key={`var_${item.category}`}>
                    <th scope="row" className="py-2 px-6 font-semibold text-gray-700">
                      {item.category} <span className="text-[11px] text-gray-400">({item.count})</span>
                    </th>
                    <td className="py-2 px-3 text-left font-bold text-rose-700 whitespace-nowrap">
                      - {fmt(item.amount)}
                    </td>
                    <td className="py-2 px-4 text-center text-gray-600">{pctOfRev(item.amount)}</td>
                  </tr>
                ))
              )}
              <tr className="bg-amber-50/30 font-extrabold">
                <th scope="row" className="py-2.5 px-4 text-amber-950">
                  إجمالي المصروفات المتغيرة
                </th>
                <td className="py-2.5 px-3 text-left text-amber-950 whitespace-nowrap">
                  - {fmt(pnl.variableExpenses)}
                </td>
                <td className="py-2.5 px-4 text-center text-amber-950">
                  {pctOfRev(pnl.variableExpenses)}
                </td>
              </tr>

              {/* Waste & Sampling Cost */}
              <tr className="bg-rose-50/50 font-extrabold">
                <th scope="row" className="py-2.5 px-4 text-rose-900">
                  (-) 🗑️ تكلفة الهالك والتالف والضيافة ({pnl.wasteCount} حركة)
                </th>
                <td className="py-2.5 px-3 text-left text-rose-700 whitespace-nowrap">
                  {pnl.wasteCost > 0 ? `- ${fmt(pnl.wasteCost)}` : fmt(0)}
                </td>
                <td className="py-2.5 px-4 text-center text-rose-700">
                  {pctOfRev(pnl.wasteCost)}
                </td>
              </tr>

              {/* Net Profit / Loss */}
              <tr
                className={`text-white font-black ${
                  pnl.operatingNetProfit >= 0 ? 'bg-forest' : 'bg-rose-700'
                }`}
              >
                <th scope="row" className="py-3.5 px-4 text-sm sm:text-base">
                  {pnl.operatingNetProfit >= 0
                    ? '💰 صافي الربح التشغيلي للشهر (Net Profit)'
                    : '⚠️ صافي الخسارة التشغيلية للشهر (Net Loss)'}
                </th>
                <td className="py-3.5 px-3 text-left text-base sm:text-lg whitespace-nowrap">
                  {fmt(pnl.operatingNetProfit)}
                </td>
                <td className="py-3.5 px-4 text-center text-sm">{pnl.netProfitMarginPct}%</td>
              </tr>
            </tbody>
          </table>
        </div>

        {/* Real Cash Flow vs Paper Profit Comparison Panel */}
        <div className="bg-emerald-50/60 border border-emerald-200 rounded-2xl p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="font-extrabold text-sm text-emerald-950">
                💵 موقف السيولة النقدية الحقيقية (Cash Flow) مقابل الربح الدفتري
              </h3>
              <p className="text-[11px] text-emerald-900">
                يوضح المال الفعلي الذي دخل وخرج من الصندوق والبنك خلال {pnl.monthLabelAr} (بعيداً عن الفواتير الآجلة التي لم تُحصّل بعد)
              </p>
            </div>
            <span
              className={`px-3 py-1 rounded-full text-xs font-black ${
                cashFlow.netCashFlow >= 0
                  ? 'bg-emerald-700 text-white'
                  : 'bg-rose-700 text-white'
              }`}
            >
              صافي السيولة: {cashFlow.netCashFlow >= 0 ? '+' : ''}
              {fmt(cashFlow.netCashFlow)}
            </span>
          </div>

          <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 text-xs">
            <div className="bg-white rounded-xl p-3 border border-emerald-200">
              <span className="text-[11px] font-bold text-gray-500">كاش داخل فعلياً</span>
              <p className="text-sm font-black text-emerald-700 mt-0.5">{fmt(cashFlow.totalCashIn)}</p>
              <p className="text-[10px] text-gray-500 mt-0.5">
                مبيعات فورية: {fmt(cashFlow.salesCashAndCardIn)} • تحصيل آجل: {fmt(cashFlow.creditCollectionsIn)}
              </p>
            </div>
            <div className="bg-white rounded-xl p-3 border border-rose-200">
              <span className="text-[11px] font-bold text-gray-500">كاش خارج فعلياً</span>
              <p className="text-sm font-black text-rose-700 mt-0.5">{fmt(cashFlow.totalCashOut)}</p>
              <p className="text-[10px] text-gray-500 mt-0.5">
                مشتريات: {fmt(cashFlow.purchasesPaidOut)} • مصروفات: {fmt(cashFlow.expensesPaidOut)}
              </p>
            </div>
            <div className="bg-white rounded-xl p-3 border border-amber-200">
              <span className="text-[11px] font-bold text-gray-500">لنا عند العملاء (آجل مفتوح)</span>
              <p className="text-sm font-black text-amber-800 mt-0.5">
                {fmt(cashFlow.totalReceivablesFromCustomers)}
              </p>
              {cashFlow.overdueReceivablesFromCustomers > 0 && (
                <p className="text-[10px] font-extrabold text-rose-700 mt-0.5">
                  ⚠️ متأخر: {fmt(cashFlow.overdueReceivablesFromCustomers)}
                </p>
              )}
            </div>
            <div className="bg-white rounded-xl p-3 border border-indigo-200">
              <span className="text-[11px] font-bold text-gray-500">علينا للموردين (آجل)</span>
              <p className="text-sm font-black text-indigo-900 mt-0.5">
                {fmt(cashFlow.totalPayablesToSuppliers)}
              </p>
              <p className="text-[10px] text-gray-500 mt-0.5">
                صافي المركز: {fmt(roundMoney(cashFlow.totalReceivablesFromCustomers - cashFlow.totalPayablesToSuppliers, 2))}
              </p>
            </div>
          </div>
        </div>

        {/* Bottom Summary Boxes: Break-Even + Channels + VAT */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
          <div className="bg-stoneBg rounded-xl p-3.5 border border-gray-200 space-y-1">
            <p className="font-extrabold text-gray-900">🎯 ملخص نقطة التعادل للشهر</p>
            <p className="text-gray-700">
              نسبة هامش المساهمة: <strong className="text-forest">{pnl.breakEven.contributionMarginPct}%</strong>
            </p>
            <p className="text-gray-700">
              التعادل الشهري:{' '}
              <strong>
                {pnl.breakEven.monthlyBreakEvenSales !== null
                  ? fmt(pnl.breakEven.monthlyBreakEvenSales)
                  : 'غير قابل للتحقق'}
              </strong>
            </p>
            <p className="text-gray-700">
              التعادل اليومي ({pnl.breakEven.workingDays} يوم):{' '}
              <strong>
                {pnl.breakEven.dailyBreakEvenSales !== null
                  ? fmt(pnl.breakEven.dailyBreakEvenSales)
                  : '—'}
              </strong>
            </p>
          </div>

          <div className="bg-stoneBg rounded-xl p-3.5 border border-gray-200 space-y-1">
            <p className="font-extrabold text-gray-900">💳 توزيع التحصيل (شامل الضريبة)</p>
            <p className="text-gray-700">
              نقدي: <strong>{fmt(pnl.cashSalesWithVat)}</strong>
            </p>
            <p className="text-gray-700">
              شبكة / مدى: <strong>{fmt(pnl.cardSalesWithVat)}</strong>
            </p>
            <p className="text-amber-900">
              مبيعات آجل (ذمم): <strong>{fmt(pnl.creditSalesWithVat)}</strong>
            </p>
          </div>

          <div className="bg-stoneBg rounded-xl p-3.5 border border-gray-200 space-y-1">
            <p className="font-extrabold text-gray-900">🏛️ مذكرة الضريبة والمشتريات</p>
            <p className="text-gray-700">
              ضريبة المخرجات: <strong>{fmt(pnl.outputVat)}</strong> • المدخلات:{' '}
              <strong>{fmt(pnl.inputVat)}</strong>
            </p>
            <p className="text-amber-800 font-extrabold">
              صافي الضريبة التقديري: {fmt(pnl.netVatDue)}
            </p>
            <p className="text-gray-600">
              مشتريات الشهر: {fmt(pnl.purchasesTotal)} (آجل للموردين: {fmt(pnl.purchasesUnpaid)})
            </p>
          </div>
        </div>

        <p className="text-[10px] text-center text-gray-500 pt-2 border-t border-dashed border-gray-200">
          تقرير الأرباح والخسائر الشهري (P&amp;L) — حلويات POS ({tenant.currency_symbol})
        </p>
      </div>

      {/* Product Profitability & Menu Engineering Matrix */}
      <div className="bg-white rounded-2xl border border-gray-200 overflow-hidden print:hidden">
        <div className="p-4 border-b border-gray-100 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-extrabold text-sm text-gray-900">
              🌟 مصفوفة ربحية أصناف المعمل ({pnl.monthLabelAr})
            </h3>
            <p className="text-[11px] text-gray-500">
              تُظهر أي الأصناف تصنع أرباح المعمل وأيها يبيع كثيراً بهامش ضعيف أو يخسر بعد ارتفاع أسعار المكونات
            </p>
          </div>
          <span className="text-xs font-extrabold text-forest bg-forest-soft px-2.5 py-1 rounded-xl">
            {profitability.length} صنف مباع
          </span>
        </div>

        {profitability.length === 0 ? (
          <div className="p-6 text-center text-xs font-bold text-gray-500">
            لا توجد مبيعات مسجلة في {pnl.monthLabelAr} لتحليل ربحية الأصناف.
          </div>
        ) : (
          <div
            tabIndex={0}
            role="region"
            aria-labelledby={profCaptionId}
            className="overflow-x-auto"
          >
            <table className="w-full text-right border-collapse text-xs sm:text-sm">
              <caption id={profCaptionId} className="visually-hidden">
                تحليل ربحية الأصناف وتصنيفها حسب الهامش وحجم المبيعات
              </caption>
              <thead>
                <tr className="bg-stoneBg text-gray-600 text-xs font-extrabold border-b border-gray-200">
                  <th scope="col" className="py-2.5 px-4">الصنف</th>
                  <th scope="col" className="py-2.5 px-3 text-center">الكمية / الوزن</th>
                  <th scope="col" className="py-2.5 px-3">المبيعات</th>
                  <th scope="col" className="py-2.5 px-3">التكلفة</th>
                  <th scope="col" className="py-2.5 px-3">مجمل الربح</th>
                  <th scope="col" className="py-2.5 px-3 text-center">الهامش %</th>
                  <th scope="col" className="py-2.5 px-4">التصنيف والتوصية</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {profitability.slice(0, 20).map((item) => {
                  const clsBadge =
                    item.classification === 'star'
                      ? 'bg-emerald-100 text-emerald-900 border-emerald-300'
                      : item.classification === 'loss'
                        ? 'bg-rose-100 text-rose-800 border-rose-300'
                        : item.classification === 'plowhorse'
                          ? 'bg-amber-100 text-amber-950 border-amber-300'
                          : item.classification === 'puzzle'
                            ? 'bg-indigo-100 text-indigo-900 border-indigo-200'
                            : 'bg-gray-100 text-gray-700 border-gray-200';
                  return (
                    <tr key={item.productId} className="hover:bg-stoneBg/60">
                      <th scope="row" className="py-2.5 px-4 font-extrabold text-gray-900">
                        {item.emoji} {item.nameAr}
                      </th>
                      <td className="py-2.5 px-3 text-center font-mono font-bold">{item.qtySold}</td>
                      <td className="py-2.5 px-3 font-bold">{fmt(item.revenue)}</td>
                      <td className="py-2.5 px-3 text-gray-600 font-semibold">{fmt(item.totalCost)}</td>
                      <td
                        className={`py-2.5 px-3 font-black ${
                          item.grossProfit >= 0 ? 'text-forest' : 'text-rose-700'
                        }`}
                      >
                        {fmt(item.grossProfit)}
                      </td>
                      <td className="py-2.5 px-3 text-center font-mono font-extrabold">
                        {item.marginPct}%
                      </td>
                      <td className="py-2.5 px-4">
                        <span
                          className={`inline-block px-2 py-0.5 rounded-full text-[11px] font-extrabold border ${clsBadge}`}
                        >
                          {item.classificationLabel}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Waste & Sampling Log Strip for Selected Month */}
      <div className="bg-white rounded-2xl p-4 border border-gray-200 space-y-3 print:hidden">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-extrabold text-sm text-gray-900">
              🗑️ سجل الهالك والتالف والضيافة ({pnl.monthLabelAr})
            </h3>
            <p className="text-[11px] text-gray-500">
              الإجمالي المخصوم من ربح الشهر: <strong className="text-rose-700">{fmt(pnl.wasteCost)}</strong> ({monthWasteLogs.length} حركة)
            </p>
          </div>
          <button type="button" onClick={onOpenWasteModal} className="btn btn-danger btn-sm">
            ➕ تسجيل هالك / ضيافة
          </button>
        </div>

        {monthWasteLogs.length === 0 ? (
          <p className="text-xs text-gray-500 font-semibold text-center py-3">
            ✓ لا توجد حركات هالك أو تالف مسجّلة خلال {pnl.monthLabelAr}.
          </p>
        ) : (
          <div className="space-y-1.5 max-h-56 overflow-y-auto text-xs">
            {monthWasteLogs.map((w) => (
              <div
                key={w.id}
                className="flex flex-wrap items-center justify-between gap-2 bg-rose-50/50 border border-rose-200/70 rounded-xl px-3 py-2"
              >
                <div className="space-y-0.5">
                  <p className="font-extrabold text-gray-900">
                    {w.kind === 'product' ? '🧁' : '🧈'} {w.item_name}{' '}
                    <span className="font-mono text-rose-700">
                      ({w.qty} {w.unit})
                    </span>
                  </p>
                  <p className="text-[11px] text-gray-600">
                    {w.waste_date} • {w.actor_name}
                    {w.notes ? ` • ${w.notes}` : ''}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <strong className="text-rose-700 font-black">- {fmt(w.total_cost)}</strong>
                  {onDeleteWasteLog && (
                    <button
                      type="button"
                      onClick={() => onDeleteWasteLog(w.id)}
                      className="btn btn-ghost btn-icon-sm !w-7 !h-7"
                      title="حذف الحركة"
                      aria-label={`حذف حركة هالك ${w.item_name}`}
                    >
                      ✕
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
