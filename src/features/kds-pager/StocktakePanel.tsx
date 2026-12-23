import { useId, useMemo, useState, type FormEvent } from 'react';
import type { Branch, RawMaterial, StaffMember, Stocktake, Tenant } from '../../contracts/types';
import { exportCsvFile, toLocalDateIso, triggerElementPrint } from '../../services/formatters';
import { formatAmountNumber, formatMoney, getCurrencyInfo } from '../../services/mathEngine';
import { computeStocktakeSummary } from '../../services/workshopControl';
import { useFinanceStore } from '../../stores/financeStore';
import { useUiStore } from '../../stores/uiStore';

interface StocktakePanelProps {
  tenant: Tenant;
  branch: Branch;
  staff: StaffMember | null;
  rawMaterials: RawMaterial[];
  stocktakes: Stocktake[];
  canManage: boolean;
}

export function StocktakePanel({
  tenant,
  branch,
  staff,
  rawMaterials,
  stocktakes,
  canManage,
}: StocktakePanelProps) {
  const commitStocktake = useFinanceStore((s) => s.commitStocktake);
  const deleteStocktake = useFinanceStore((s) => s.deleteStocktake);
  const showToast = useUiStore((s) => s.showToast);
  const openConfirm = useUiStore((s) => s.openConfirm);

  const searchId = useId();
  const wasteCheckId = useId();
  const todayIso = toLocalDateIso();
  const dec = getCurrencyInfo(tenant.currency_code).decimals;
  const fmt = (v: number) => formatMoney(v, tenant.currency_code, tenant.currency_symbol);

  const [sessionOpen, setSessionOpen] = useState(false);
  const [stocktakeDate, setStocktakeDate] = useState(todayIso);
  const [notes, setNotes] = useState('');
  const [logShortageAsWaste, setLogShortageAsWaste] = useState(true);
  const [actualInputs, setActualInputs] = useState<Record<string, string>>({});
  const [filterQuery, setFilterQuery] = useState('');
  const [saving, setSaving] = useState(false);
  const [previewStocktake, setPreviewStocktake] = useState<Stocktake | null>(null);

  const liveSummary = useMemo(
    () => computeStocktakeSummary(rawMaterials, actualInputs, dec),
    [rawMaterials, actualInputs, dec]
  );

  const visibleItems = useMemo(() => {
    const q = filterQuery.trim().toLowerCase();
    if (!q) return liveSummary.items;
    return liveSummary.items.filter((it) => it.material_name.toLowerCase().includes(q));
  }, [liveSummary.items, filterQuery]);

  const startNewStocktake = () => {
    const prefilled: Record<string, string> = {};
    for (const m of rawMaterials) {
      prefilled[m.id] = String(m.current_stock);
    }
    setActualInputs(prefilled);
    setStocktakeDate(todayIso);
    setNotes('');
    setLogShortageAsWaste(true);
    setPreviewStocktake(null);
    setSessionOpen(true);
  };

  const handleCommit = async (e: FormEvent) => {
    e.preventDefault();
    if (saving || !canManage) return;
    setSaving(true);
    try {
      const { stocktake, wasteLoggedCount } = await commitStocktake({
        tenantId: tenant.id,
        branchId: branch.id,
        stocktakeDate,
        items: liveSummary.items,
        logShortageAsWaste,
        notes,
        actorName: staff?.name || 'الإدارة',
        decimals: dec,
      });
      setSessionOpen(false);
      setPreviewStocktake(stocktake);
      showToast(
        wasteLoggedCount > 0
          ? `✅ تم اعتماد الجرد ${stocktake.stocktake_number} وتسوية ${stocktake.adjusted_count} مادة + ترحيل ${wasteLoggedCount} بند عجز للهالك`
          : `✅ تم اعتماد الجرد ${stocktake.stocktake_number} وتسوية ${stocktake.adjusted_count} مادة بالمخزون`,
        'forest'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر اعتماد الجرد الدوري', 'rose');
    } finally {
      setSaving(false);
    }
  };

  const totalHistoricalShortage = useMemo(
    () => stocktakes.reduce((acc, s) => acc + (Number(s.shortage_value) || 0), 0),
    [stocktakes]
  );
  const totalHistoricalSurplus = useMemo(
    () => stocktakes.reduce((acc, s) => acc + (Number(s.surplus_value) || 0), 0),
    [stocktakes]
  );

  return (
    <div className="space-y-4">
      <div className="bg-white rounded-2xl p-4 border border-gray-200 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base sm:text-lg font-extrabold text-gray-900">
            📋 الجرد المخزني الدوري وفروقات الجرد
          </h2>
          <p className="text-xs text-gray-500">
            أدخل الكميات الفعلية بالمستودع دفعة واحدة ليكشف النظام العجز أو الزيادة بالكمية والريال ويضبط الرصيد تلقائياً
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canManage && rawMaterials.length > 0 && (
            <button type="button" onClick={startNewStocktake} className="btn btn-primary btn-md">
              ➕ بدء جلسة جرد جديدة ({rawMaterials.length} مادة)
            </button>
          )}
        </div>
      </div>

      {/* Historical KPIs */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
        <div className="bg-white rounded-2xl p-3.5 border border-gray-200">
          <span className="font-bold text-gray-500">عدد عمليات الجرد المسجّلة</span>
          <p className="text-xl font-black text-gray-900 mt-1">{stocktakes.length}</p>
        </div>
        <div className="bg-rose-50 rounded-2xl p-3.5 border border-rose-200">
          <span className="font-bold text-rose-900">إجمالي العجز المكتشف بالجرد</span>
          <p className="text-xl font-black text-rose-700 mt-1">{fmt(totalHistoricalShortage)}</p>
        </div>
        <div className="bg-emerald-50 rounded-2xl p-3.5 border border-emerald-200">
          <span className="font-bold text-emerald-900">إجمالي الزيادة المكتشفة</span>
          <p className="text-xl font-black text-emerald-700 mt-1">{fmt(totalHistoricalSurplus)}</p>
        </div>
      </div>

      {/* Inline Full-Page Stocktake Session */}
      {sessionOpen && (
        <div className="bg-white rounded-2xl border-2 border-forest/30 p-5 space-y-4 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-100 pb-3">
            <div>
              <h3 className="text-base font-extrabold text-gray-900">
                📝 جلسة جرد فعلي — {branch.name}
              </h3>
              <p className="text-xs text-gray-500">
                عدّل «الكمية الفعلية بالمستودع» لأي مادة خام فيها فرق عن الرصيد الدفتري
              </p>
            </div>
            <button type="button" onClick={() => setSessionOpen(false)} className="btn btn-secondary btn-sm">
              ← إلغاء الجرد
            </button>
          </div>

          <form onSubmit={handleCommit} className="space-y-4 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label htmlFor="stk-date" className="font-bold text-gray-700 block mb-1">
                  تاريخ الجرد:
                </label>
                <input
                  id="stk-date"
                  type="date"
                  required
                  value={stocktakeDate}
                  onChange={(e) => setStocktakeDate(e.target.value)}
                  className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-bold"
                />
              </div>
              <search className="sm:col-span-2">
                <label htmlFor={searchId} className="font-bold text-gray-700 block mb-1">
                  تصفية سريعة باسم المادة الخام:
                </label>
                <input
                  id={searchId}
                  type="search"
                  value={filterQuery}
                  onChange={(e) => setFilterQuery(e.target.value)}
                  placeholder="ابحث باسم المادة الخام أثناء الجرد..."
                  className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-bold"
                />
              </search>
            </div>

            {/* Live Variance Summary Bar */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <div className="bg-stoneBg rounded-xl p-2.5 border border-gray-200">
                <span className="text-[10px] font-bold text-gray-500 block">مواد بها فرق</span>
                <strong className="text-sm font-black text-gray-900">{liveSummary.adjustedCount} مادة</strong>
              </div>
              <div className="bg-rose-50 rounded-xl p-2.5 border border-rose-200">
                <span className="text-[10px] font-bold text-rose-900 block">قيمة العجز</span>
                <strong className="text-sm font-black text-rose-700">-{fmt(liveSummary.shortageValue)}</strong>
              </div>
              <div className="bg-emerald-50 rounded-xl p-2.5 border border-emerald-200">
                <span className="text-[10px] font-bold text-emerald-900 block">قيمة الزيادة</span>
                <strong className="text-sm font-black text-emerald-700">+{fmt(liveSummary.surplusValue)}</strong>
              </div>
              <div className="bg-forest-soft rounded-xl p-2.5 border border-forest/20">
                <span className="text-[10px] font-bold text-forest block">صافي فرق الجرد</span>
                <strong className="text-sm font-black text-forest">
                  {liveSummary.netVarianceValue >= 0 ? '+' : ''}
                  {fmt(liveSummary.netVarianceValue)}
                </strong>
              </div>
            </div>

            <div className="overflow-x-auto border border-gray-200 rounded-xl">
              <table className="w-full text-right border-collapse">
                <thead>
                  <tr className="bg-stoneBg text-gray-600 font-extrabold border-b border-gray-200">
                    <th scope="col" className="py-2.5 px-3">المادة الخام</th>
                    <th scope="col" className="py-2.5 px-2 text-center">الوحدة</th>
                    <th scope="col" className="py-2.5 px-2 text-center">الرصيد الدفتري</th>
                    <th scope="col" className="py-2.5 px-3 text-center">الكمية الفعلية بالمستودع</th>
                    <th scope="col" className="py-2.5 px-2 text-center">الفرق (كمية)</th>
                    <th scope="col" className="py-2.5 px-3">قيمة الفرق ({tenant.currency_symbol})</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {visibleItems.map((it) => (
                    <tr
                      key={it.material_id}
                      className={
                        it.variance_qty < 0
                          ? 'bg-rose-50/40'
                          : it.variance_qty > 0
                            ? 'bg-emerald-50/40'
                            : 'hover:bg-stoneBg/40'
                      }
                    >
                      <th scope="row" className="py-2 px-3 font-extrabold text-gray-900 text-right">
                        {it.material_name}
                      </th>
                      <td className="py-2 px-2 text-center font-bold text-gray-600">{it.unit}</td>
                      <td className="py-2 px-2 text-center font-mono font-bold text-gray-700">
                        {it.system_qty}
                      </td>
                      <td className="py-2 px-3 text-center">
                        <input
                          type="number"
                          min="0"
                          step="any"
                          dir="ltr"
                          aria-label={`الكمية الفعلية لـ ${it.material_name}`}
                          value={actualInputs[it.material_id] ?? String(it.system_qty)}
                          onChange={(e) =>
                            setActualInputs((prev) => ({ ...prev, [it.material_id]: e.target.value }))
                          }
                          className="w-28 h-8 px-2 bg-white border border-gray-300 rounded-lg text-center font-extrabold text-forest"
                        />
                      </td>
                      <td className="py-2 px-2 text-center font-extrabold whitespace-nowrap">
                        {it.variance_qty === 0 ? (
                          <span className="text-gray-400">✓ مطابق</span>
                        ) : it.variance_qty < 0 ? (
                          <span className="text-rose-700">▼ {it.variance_qty}</span>
                        ) : (
                          <span className="text-emerald-700">▲ +{it.variance_qty}</span>
                        )}
                      </td>
                      <td className="py-2 px-3 font-extrabold whitespace-nowrap">
                        {it.variance_qty === 0 ? (
                          <span className="text-gray-400">—</span>
                        ) : it.variance_value < 0 ? (
                          <span className="text-rose-700">{fmt(it.variance_value)}</span>
                        ) : (
                          <span className="text-emerald-700">+{fmt(it.variance_value)}</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 flex items-start gap-2 text-amber-950">
              <input
                id={wasteCheckId}
                type="checkbox"
                checked={logShortageAsWaste}
                onChange={(e) => setLogShortageAsWaste(e.target.checked)}
                className="w-4 h-4 mt-0.5 accent-forest rounded shrink-0"
              />
              <label htmlFor={wasteCheckId} className="cursor-pointer font-bold">
                🗑️ ترحيل بنود العجز ({liveSummary.shortageItemsCount} بند بقيمة {fmt(liveSummary.shortageValue)}) تلقائياً إلى سجل الهالك لتظهر في تقرير الأرباح والخسائر
              </label>
            </div>

            <input
              type="text"
              aria-label="ملاحظات الجرد"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="ملاحظات الجرد (مثل: جرد أسبوعي مساء الخميس بحضور أمين المستودع)..."
              className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-bold"
            />

            <div className="flex items-center gap-2">
              <button type="submit" disabled={saving} className="btn btn-primary btn-md flex-1">
                {saving
                  ? '⏳ جاري اعتماد الجرد وضبط الأرصدة...'
                  : `✅ اعتماد الجرد وتسوية المخزون (${liveSummary.adjustedCount} مادة متغيرة)`}
              </button>
              <button type="button" onClick={() => setSessionOpen(false)} className="btn btn-ghost btn-md">
                إلغاء
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Printable Report Preview */}
      {previewStocktake && (
        <div className="bg-white rounded-2xl border-2 border-forest/30 p-5 space-y-3 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-100 pb-3">
            <h3 className="text-base font-extrabold text-gray-900">
              🖨️ تقرير فروقات الجرد {previewStocktake.stocktake_number}
            </h3>
            <div className="flex gap-1.5">
              <button
                type="button"
                onClick={() => triggerElementPrint('stocktake-print-area', 'print-a4')}
                className="btn btn-primary btn-sm"
              >
                🖨️ طباعة A4
              </button>
              <button
                type="button"
                onClick={() => {
                  exportCsvFile(
                    `جرد-${previewStocktake.stocktake_number}.csv`,
                    ['المادة', 'الوحدة', 'الرصيد الدفتري', 'الفعلي', 'الفرق', 'قيمة الفرق'],
                    previewStocktake.items.map((it) => [
                      it.material_name,
                      it.unit,
                      it.system_qty,
                      it.actual_qty,
                      it.variance_qty,
                      formatAmountNumber(it.variance_value, tenant.currency_code),
                    ])
                  );
                }}
                className="btn btn-secondary btn-sm"
              >
                ⬇️ تصدير إكسل
              </button>
              <button type="button" onClick={() => setPreviewStocktake(null)} className="btn btn-ghost btn-sm">
                إغلاق
              </button>
            </div>
          </div>

          <div id="stocktake-print-area" className="space-y-3 text-xs p-3" dir="rtl">
            <div className="flex justify-between border-b border-gray-200 pb-2">
              <div>
                <h4 className="text-base font-black text-forest">{tenant.name_ar} — {branch.name}</h4>
                <p className="text-gray-600 font-bold">تقرير الجرد المخزني الدوري وفروقات العجز والزيادة</p>
              </div>
              <div className="text-left font-mono">
                <p className="font-black">{previewStocktake.stocktake_number}</p>
                <p>التاريخ: {previewStocktake.stocktake_date}</p>
                <p className="font-sans">المسؤول: {previewStocktake.actor_name}</p>
              </div>
            </div>

            <table className="w-full text-right border-collapse border border-gray-200">
              <thead>
                <tr className="bg-stoneBg font-extrabold border-b border-gray-200">
                  <th scope="col" className="py-2 px-3">المادة الخام</th>
                  <th scope="col" className="py-2 px-2 text-center">الدفتري</th>
                  <th scope="col" className="py-2 px-2 text-center">الفعلي</th>
                  <th scope="col" className="py-2 px-2 text-center">الفرق</th>
                  <th scope="col" className="py-2 px-3">القيمة</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-200">
                {previewStocktake.items.map((it) => (
                  <tr key={it.material_id}>
                    <td className="py-1.5 px-3 font-bold">{it.material_name} ({it.unit})</td>
                    <td className="py-1.5 px-2 text-center">{it.system_qty}</td>
                    <td className="py-1.5 px-2 text-center font-bold">{it.actual_qty}</td>
                    <td className="py-1.5 px-2 text-center font-extrabold">
                      {it.variance_qty === 0 ? 'مطابق' : it.variance_qty > 0 ? `+${it.variance_qty}` : it.variance_qty}
                    </td>
                    <td className="py-1.5 px-3 font-extrabold">{fmt(it.variance_value)}</td>
                  </tr>
                ))}
              </tbody>
            </table>

            <div className="flex flex-wrap justify-between bg-stoneBg rounded-xl p-3 font-extrabold">
              <span className="text-rose-700">إجمالي العجز: -{fmt(previewStocktake.shortage_value)}</span>
              <span className="text-emerald-700">إجمالي الزيادة: +{fmt(previewStocktake.surplus_value)}</span>
              <span className="text-forest">صافي الفرق: {fmt(previewStocktake.net_variance_value)}</span>
            </div>
          </div>
        </div>
      )}

      {/* Stocktake Archive Table */}
      <div className="bg-white rounded-2xl border border-gray-200 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-right border-collapse text-xs">
            <caption className="visually-hidden">أرشيف عمليات الجرد الدوري</caption>
            <thead>
              <tr className="bg-stoneBg text-gray-600 font-extrabold border-b border-gray-200">
                <th scope="col" className="py-3 px-4">رقم الجرد</th>
                <th scope="col" className="py-3 px-3">التاريخ</th>
                <th scope="col" className="py-3 px-3 text-center">مواد معدّلة</th>
                <th scope="col" className="py-3 px-3">العجز</th>
                <th scope="col" className="py-3 px-3">الزيادة</th>
                <th scope="col" className="py-3 px-3">المسؤول</th>
                <th scope="col" className="py-3 px-4 text-center">إجراءات</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {stocktakes.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-gray-500 font-bold">
                    لم تُسجّل جلسات جرد بعد — اضغط «➕ بدء جلسة جرد جديدة» لمطابقة مخزون المستودع الفعلي.
                  </td>
                </tr>
              ) : (
                stocktakes.map((s) => (
                  <tr key={s.id} className="hover:bg-stoneBg/50">
                    <th scope="row" className="py-3 px-4 font-mono font-extrabold text-forest text-right">
                      {s.stocktake_number}
                    </th>
                    <td className="py-3 px-3 font-mono">{s.stocktake_date}</td>
                    <td className="py-3 px-3 text-center font-bold">{s.adjusted_count} / {s.items.length}</td>
                    <td className="py-3 px-3 font-extrabold text-rose-700">
                      {s.shortage_value > 0 ? `-${fmt(s.shortage_value)}` : '—'}
                    </td>
                    <td className="py-3 px-3 font-extrabold text-emerald-700">
                      {s.surplus_value > 0 ? `+${fmt(s.surplus_value)}` : '—'}
                    </td>
                    <td className="py-3 px-3 text-gray-700 font-semibold">{s.actor_name}</td>
                    <td className="py-3 px-4 text-center whitespace-nowrap">
                      <div className="tbl-actions">
                        <button
                          type="button"
                          onClick={() => setPreviewStocktake(s)}
                          className="btn btn-soft btn-sm"
                        >
                          🖨️ عرض التقرير
                        </button>
                        {canManage && (
                          <button
                            type="button"
                            onClick={() =>
                              openConfirm({
                                title: 'حذف سجل الجرد',
                                message: `هل تريد حذف سجل الجرد ${s.stocktake_number} من الأرشيف؟ (لن يعكس أرصدة المخزون الحالية)`,
                                danger: true,
                                onConfirm: async () => {
                                  await deleteStocktake(s.id, tenant.id);
                                  if (previewStocktake?.id === s.id) setPreviewStocktake(null);
                                  showToast(`🗑️ تم حذف سجل الجرد ${s.stocktake_number}`, 'amber');
                                },
                              })
                            }
                            className="btn btn-danger btn-sm"
                          >
                            حذف
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
