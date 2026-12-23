import { useId, useMemo, useState, type FormEvent } from 'react';
import type {
  Branch,
  CreditNote,
  Order,
  Product,
  ProductRecipe,
  ProductionBatch,
  RawMaterial,
  StaffMember,
  Tenant,
  WasteLog,
} from '../../contracts/types';
import { exportCsvFile, formatDateTime, toLocalDateIso } from '../../services/formatters';
import { formatMoney, getCurrencyInfo, roundMoney } from '../../services/mathEngine';
import {
  addDaysToIsoDate,
  computeDailyProductionReconciliation,
  computeProductBomUnitCost,
  computeProductionYieldMetrics,
  type ReconciliationAnomaly,
} from '../../services/workshopOps';
import { useFinanceStore } from '../../stores/financeStore';
import { useUiStore } from '../../stores/uiStore';
import { LabelStudioModal } from './LabelStudioModal';

interface DailyProductionTabProps {
  tenant: Tenant;
  branch: Branch;
  staff: StaffMember;
  products: Product[];
  rawMaterials: RawMaterial[];
  productRecipes: ProductRecipe[];
  orders: Order[];
  creditNotes: CreditNote[];
  wasteLogs: WasteLog[];
  productionBatches: ProductionBatch[];
  canManage: boolean;
}

const ANOMALY_BADGE: Record<
  ReconciliationAnomaly,
  { label: string; cls: string }
> = {
  ok: {
    label: '✅ متوازن',
    cls: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  },
  oversold: {
    label: '🔴 مباع أكثر من المُنتَج',
    cls: 'bg-rose-50 text-rose-700 border-rose-200',
  },
  unlogged_production: {
    label: '🟠 مبيعات بلا تسجيل إنتاج',
    cls: 'bg-amber-50 text-amber-800 border-amber-200',
  },
  high_remaining: {
    label: '🟡 متبقي مرتفع (>40%)',
    cls: 'bg-yellow-50 text-yellow-800 border-yellow-200',
  },
};

export function DailyProductionTab({
  tenant,
  branch,
  staff,
  products,
  rawMaterials,
  productRecipes,
  orders,
  creditNotes,
  wasteLogs,
  productionBatches,
  canManage,
}: DailyProductionTabProps) {
  const saveProductionBatch = useFinanceStore((s) => s.saveProductionBatch);
  const deleteProductionBatch = useFinanceStore((s) => s.deleteProductionBatch);
  const showToast = useUiStore((s) => s.showToast);
  const openConfirm = useUiStore((s) => s.openConfirm);

  const reconCaptionId = useId();
  const batchesCaptionId = useId();
  const dateInputId = useId();
  const formHeadingId = useId();

  const todayIso = toLocalDateIso();
  const [selectedDate, setSelectedDate] = useState<string>(todayIso);

  // New batch modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [selectedProductId, setSelectedProductId] = useState<string>('');
  const [customProductName, setCustomProductName] = useState('');
  const [unit, setUnit] = useState('كجم');
  const [plannedQty, setPlannedQty] = useState('10');
  const [actualQty, setActualQty] = useState('9');
  const [bomCostManual, setBomCostManual] = useState('');
  const [deductBom, setDeductBom] = useState(true);
  const [batchDate, setBatchDate] = useState(todayIso);
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);

  // Sticker Label Studio state
  const [labelTarget, setLabelTarget] = useState<{
    product?: Product | null;
    batch?: ProductionBatch | null;
  } | null>(null);

  const dec = getCurrencyInfo(tenant.currency_code).decimals;
  const fmt = (v: number) => formatMoney(v, tenant.currency_code, tenant.currency_symbol);

  const reconciliation = useMemo(
    () =>
      computeDailyProductionReconciliation({
        dateIso: selectedDate,
        batches: productionBatches,
        orders,
        creditNotes,
        wasteLogs,
        products,
        decimals: dec,
      }),
    [selectedDate, productionBatches, orders, creditNotes, wasteLogs, products, dec]
  );

  const dayBatches = useMemo(
    () => productionBatches.filter((b) => b.production_date === selectedDate),
    [productionBatches, selectedDate]
  );

  const selectedProduct = useMemo(
    () => products.find((p) => p.id === selectedProductId) || null,
    [products, selectedProductId]
  );

  const selectedProductBomInfo = useMemo(() => {
    if (!selectedProduct) {
      return { unitCost: 0, hasBom: false, matchedIngredientsCount: 0 };
    }
    return computeProductBomUnitCost(
      selectedProduct.id,
      productRecipes,
      rawMaterials,
      selectedProduct.cost,
      dec
    );
  }, [selectedProduct, productRecipes, rawMaterials, dec]);

  const parsedPlanned = Math.max(0, Number(plannedQty) || 0);
  const parsedActual = Math.max(0, Number(actualQty) || 0);
  const autoBomCostTotal = roundMoney(parsedPlanned * selectedProductBomInfo.unitCost, dec);
  const effectiveBomCostTotal =
    bomCostManual.trim() !== ''
      ? roundMoney(Math.max(0, Number(bomCostManual) || 0), dec)
      : autoBomCostTotal;

  const liveYield = useMemo(
    () =>
      computeProductionYieldMetrics(
        parsedPlanned,
        parsedActual,
        effectiveBomCostTotal,
        dec
      ),
    [parsedPlanned, parsedActual, effectiveBomCostTotal, dec]
  );

  const openNewBatchModal = (prefillProductId?: string | null) => {
    const prod =
      (prefillProductId ? products.find((p) => p.id === prefillProductId) : null) ||
      products[0] ||
      null;
    setSelectedProductId(prod?.id || '__custom__');
    setCustomProductName('');
    setUnit('كجم');
    setPlannedQty('10');
    setActualQty('9');
    setBomCostManual('');
    setDeductBom(true);
    setBatchDate(selectedDate);
    setNotes('');
    setModalOpen(true);
  };

  const handleSubmitBatch = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;

    const isCustom = selectedProductId === '__custom__' || !selectedProduct;
    const finalName = isCustom ? customProductName.trim() : selectedProduct.name_ar;
    if (!finalName) {
      showToast('⚠️ يرجى اختيار الصنف أو كتابة اسم الصنف المُنتَج.', 'amber');
      return;
    }
    if (parsedPlanned <= 0) {
      showToast('⚠️ أدخل الكمية قبل الفرن (الخام) أكبر من صفر.', 'amber');
      return;
    }
    if (parsedActual < 0) {
      showToast('⚠️ الكمية الفعلية بعد الفرن لا يمكن أن تكون سالبة.', 'amber');
      return;
    }

    setSaving(true);
    try {
      const { batch, deductedMaterialsCount } = await saveProductionBatch({
        tenantId: tenant.id,
        branchId: branch.id,
        product_id: isCustom ? null : selectedProduct.id,
        product_name: finalName,
        unit: unit.trim() || 'كجم',
        planned_qty: parsedPlanned,
        actual_qty: parsedActual,
        bom_cost_total: effectiveBomCostTotal,
        deductBom: !isCustom && deductBom && selectedProductBomInfo.hasBom,
        production_date: batchDate || selectedDate,
        actor_name: staff.name,
        notes,
        decimals: dec,
      });

      setModalOpen(false);
      setSelectedDate(batch.production_date);
      showToast(
        deductedMaterialsCount > 0
          ? `✅ تم تسجيل إنتاج "${batch.product_name}" (${batch.actual_qty} ${batch.unit}) وخصم ${deductedMaterialsCount} خامة من المخزون`
          : `✅ تم تسجيل إنتاج "${batch.product_name}" (${batch.actual_qty} ${batch.unit}) — فاقد الفرن ${batch.shrinkage_pct}%`,
        'forest'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر حفظ سجل الإنتاج', 'rose');
    } finally {
      setSaving(false);
    }
  };

  const handleExportCsv = () => {
    exportCsvFile(
      `مطابقة-إنتاج-المعمل-${selectedDate}.csv`,
      [
        'الصنف',
        'الوحدة',
        'المخطط قبل الفرن',
        'المُنتَج الفعلي',
        'فاقد الفرن %',
        'المباع صافي',
        'الهالك المسجل',
        'المتبقي المتوقع',
        'تكلفة الإنتاج',
        'الحالة',
      ],
      reconciliation.rows.map((r) => [
        r.productName,
        r.unit,
        r.plannedQty,
        r.producedQty,
        `${r.avgShrinkagePct}%`,
        r.soldQty,
        r.wastedQty,
        r.expectedRemainingQty,
        r.productionCost,
        ANOMALY_BADGE[r.anomaly].label,
      ])
    );
    showToast('✅ تم تصدير تقرير مطابقة إنتاج اليوم إلى CSV', 'forest');
  };

  return (
    <div className="space-y-4">
      {/* Date Filter + Quick Actions Bar */}
      <search className="bg-white rounded-2xl p-3.5 border border-gray-200 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor={dateInputId} className="text-xs font-extrabold text-gray-700">
            📅 تاريخ الإنتاج والمطابقة:
          </label>
          <input
            id={dateInputId}
            name="production_date_filter"
            type="date"
            value={selectedDate}
            onChange={(e) => setSelectedDate(e.target.value || todayIso)}
            className="h-10 px-3 rounded-xl bg-stoneBg border border-gray-200 text-sm font-bold text-gray-900"
          />
          <button
            type="button"
            onClick={() => setSelectedDate(todayIso)}
            className={`btn btn-sm ${selectedDate === todayIso ? 'btn-primary' : 'btn-secondary'}`}
          >
            اليوم
          </button>
          <button
            type="button"
            onClick={() => setSelectedDate(addDaysToIsoDate(todayIso, -1))}
            className={`btn btn-sm ${
              selectedDate === addDaysToIsoDate(todayIso, -1) ? 'btn-primary' : 'btn-secondary'
            }`}
          >
            أمس
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setLabelTarget({ product: products[0] || null, batch: null })}
            className="btn btn-secondary btn-sm"
          >
            🏷️ طباعة ملصقات العلب
          </button>
          {reconciliation.rows.length > 0 && (
            <button type="button" onClick={handleExportCsv} className="btn btn-soft btn-sm">
              ⬇️ تصدير إكسل
            </button>
          )}
          {canManage && (
            <button
              type="button"
              onClick={() => openNewBatchModal(null)}
              className="btn btn-primary btn-md"
            >
              <span>🔥</span>
              <span>تسجيل دفعة إنتاج جديدة</span>
            </button>
          )}
        </div>
      </search>

      {/* KPI Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white rounded-2xl p-3.5 border border-gray-200">
          <p className="text-[11px] font-bold text-gray-500">إجمالي الإنتاج الفعلي</p>
          <p className="text-xl font-extrabold text-forest mt-1">
            {reconciliation.totals.totalProduced}
          </p>
          <p className="text-[11px] text-gray-500 mt-0.5">
            {reconciliation.totals.batchesCount} دفعة مسجّلة
          </p>
        </div>

        <div className="bg-white rounded-2xl p-3.5 border border-gray-200">
          <p className="text-[11px] font-bold text-gray-500">المباع (صافي الفواتير)</p>
          <p className="text-xl font-extrabold text-emerald-700 mt-1">
            {reconciliation.totals.totalSold}
          </p>
          <p className="text-[11px] text-gray-500 mt-0.5">
            المتبقي المتوقع: <strong className="text-gray-800">{reconciliation.totals.totalRemaining}</strong>
          </p>
        </div>

        <div className="bg-white rounded-2xl p-3.5 border border-gray-200">
          <p className="text-[11px] font-bold text-gray-500">الهالك المُسجَّل (منتج جاهز)</p>
          <p className="text-xl font-extrabold text-rose-600 mt-1">
            {reconciliation.totals.totalWasted}
          </p>
          <p className="text-[11px] text-gray-500 mt-0.5">
            {reconciliation.totals.anomaliesCount > 0
              ? `⚠️ ${reconciliation.totals.anomaliesCount} صنف يحتاج مراجعة`
              : '✅ جميع الأصناف متوازنة'}
          </p>
        </div>

        <div className="bg-white rounded-2xl p-3.5 border border-gray-200">
          <p className="text-[11px] font-bold text-gray-500">متوسط فاقد الفرن وتكلفة الإنتاج</p>
          <p
            className={`text-xl font-extrabold mt-1 ${
              reconciliation.totals.avgShrinkagePct > 15
                ? 'text-rose-600'
                : reconciliation.totals.avgShrinkagePct > 8
                  ? 'text-amber-700'
                  : 'text-forest'
            }`}
          >
            {reconciliation.totals.avgShrinkagePct}%
          </p>
          <p className="text-[11px] text-gray-500 mt-0.5">
            تكلفة الخامات: <strong className="text-gray-800">{fmt(reconciliation.totals.totalCost)}</strong>
          </p>
        </div>
      </div>

      {/* End-of-Day Reconciliation Table */}
      <div className="bg-white rounded-2xl border border-gray-200 overflow-hidden">
        <div className="px-4 py-3 border-b border-gray-100 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-extrabold text-gray-900">
              ⚖️ مطابقة نهاية اليوم: المُنتَج مقابل المُباع والهالك ({selectedDate})
            </h2>
            <p className="text-[11px] text-gray-500">
              يكشف فوراً أي فجوة بين صواني المعمل ومبيعات الكاشير أو الهالك غير المسجل
            </p>
          </div>
          {reconciliation.totals.anomaliesCount > 0 && (
            <span className="px-2.5 py-1 rounded-full bg-amber-50 border border-amber-200 text-amber-800 text-xs font-extrabold">
              ⚠️ {reconciliation.totals.anomaliesCount} تنبيه مطابقة
            </span>
          )}
        </div>

        <div
          tabIndex={0}
          role="region"
          aria-labelledby={reconCaptionId}
          className="overflow-x-auto max-h-[460px] focus:outline-none focus-visible:ring-2 focus-visible:ring-forest"
        >
          <table className="w-full text-right border-collapse">
            <caption id={reconCaptionId} className="sr-only">
              جدول مطابقة الإنتاج اليومي مقابل المبيعات والهالك بتاريخ {selectedDate}
            </caption>
            <thead className="sticky top-0 z-10 bg-stoneBg">
              <tr className="text-gray-600 text-xs font-extrabold border-b border-gray-200">
                <th scope="col" className="py-3 px-4">الصنف</th>
                <th scope="col" className="py-3 px-3 text-center">المُنتَج الفعلي</th>
                <th scope="col" className="py-3 px-3 text-center">فاقد الفرن %</th>
                <th scope="col" className="py-3 px-3 text-center">المباع (صافي)</th>
                <th scope="col" className="py-3 px-3 text-center">الهالك</th>
                <th scope="col" className="py-3 px-3 text-center">المتبقي المتوقع</th>
                <th scope="col" className="py-3 px-3 text-center">تكلفة الإنتاج</th>
                <th scope="col" className="py-3 px-4 text-center">الحالة</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 text-xs sm:text-sm">
              {reconciliation.rows.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-10 text-center text-gray-400 font-bold">
                    لا توجد دفعات إنتاج أو مبيعات مسجلة في تاريخ {selectedDate}. ابدأ بتسجيل أول دفعة إنتاج للمعمل!
                  </td>
                </tr>
              ) : (
                reconciliation.rows.map((row) => {
                  const badge = ANOMALY_BADGE[row.anomaly];
                  return (
                    <tr key={row.key} className="hover:bg-stoneBg/60">
                      <th
                        scope="row"
                        className="sticky start-0 bg-white py-3 px-4 font-extrabold text-gray-900 whitespace-nowrap"
                      >
                        <span className="me-1">{row.emoji}</span>
                        <span>{row.productName}</span>
                        <span className="text-[11px] font-normal text-gray-400 ms-1.5">
                          ({row.unit})
                        </span>
                      </th>
                      <td className="py-3 px-3 text-center font-extrabold text-forest whitespace-nowrap">
                        {row.producedQty}
                      </td>
                      <td className="py-3 px-3 text-center whitespace-nowrap">
                        {row.plannedQty > 0 ? (
                          <span
                            className={`px-2 py-0.5 rounded-full text-xs font-extrabold ${
                              row.avgShrinkagePct > 15
                                ? 'bg-rose-50 text-rose-700'
                                : row.avgShrinkagePct < 0
                                  ? 'bg-sky-50 text-sky-700'
                                  : 'bg-stoneBg text-gray-700'
                            }`}
                          >
                            {row.avgShrinkagePct > 0
                              ? `-${row.avgShrinkagePct}%`
                              : row.avgShrinkagePct < 0
                                ? `+${Math.abs(row.avgShrinkagePct)}%`
                                : '0%'}
                          </span>
                        ) : (
                          <span className="text-gray-400">—</span>
                        )}
                      </td>
                      <td className="py-3 px-3 text-center font-bold text-emerald-700 whitespace-nowrap">
                        {row.soldQty}
                      </td>
                      <td className="py-3 px-3 text-center font-bold text-rose-600 whitespace-nowrap">
                        {row.wastedQty > 0 ? row.wastedQty : '0'}
                      </td>
                      <td
                        className={`py-3 px-3 text-center font-extrabold whitespace-nowrap ${
                          row.expectedRemainingQty < 0
                            ? 'text-rose-600'
                            : row.expectedRemainingQty > 0
                              ? 'text-amber-700'
                              : 'text-gray-700'
                        }`}
                      >
                        {row.expectedRemainingQty}
                      </td>
                      <td className="py-3 px-3 text-center font-bold text-gray-800 whitespace-nowrap">
                        {row.productionCost > 0 ? fmt(row.productionCost) : '—'}
                      </td>
                      <td className="py-3 px-4 text-center whitespace-nowrap">
                        <div className="flex items-center justify-center gap-1.5">
                          <span
                            className={`inline-block px-2.5 py-0.5 rounded-full border text-[11px] font-extrabold ${badge.cls}`}
                          >
                            {badge.label}
                          </span>
                          {canManage && row.anomaly === 'unlogged_production' && row.productId && (
                            <button
                              type="button"
                              onClick={() => openNewBatchModal(row.productId)}
                              className="btn btn-soft btn-xs"
                              title="تسجيل دفعة إنتاج لهذا الصنف"
                            >
                              + إنتاج
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Recorded Production Batches List */}
      <div className="bg-white rounded-2xl border border-gray-200 overflow-hidden">
        <div className="px-4 py-3 border-b border-gray-100 flex items-center justify-between gap-2">
          <h2 className="text-sm font-extrabold text-gray-900">
            🔥 سجل دفعات الإنتاج المسجّلة ({dayBatches.length})
          </h2>
          <span className="text-[11px] text-gray-500">
            يحسب التكلفة الحقيقية للوحدة بعد احتساب فاقد الفرن الفعلي
          </span>
        </div>

        <div
          tabIndex={0}
          role="region"
          aria-labelledby={batchesCaptionId}
          className="overflow-x-auto focus:outline-none focus-visible:ring-2 focus-visible:ring-forest"
        >
          <table className="w-full text-right border-collapse">
            <caption id={batchesCaptionId} className="sr-only">
              سجل دفعات الإنتاج بتاريخ {selectedDate}
            </caption>
            <thead className="sticky top-0 z-10 bg-stoneBg">
              <tr className="text-gray-600 text-xs font-extrabold border-b border-gray-200">
                <th scope="col" className="py-3 px-4">الصنف</th>
                <th scope="col" className="py-3 px-3 text-center">قبل الفرن</th>
                <th scope="col" className="py-3 px-3 text-center">الصافي بعد الفرن</th>
                <th scope="col" className="py-3 px-3 text-center">فاقد الفرن %</th>
                <th scope="col" className="py-3 px-3 text-center">تكلفة الخامات</th>
                <th scope="col" className="py-3 px-3 text-center">التكلفة الحقيقية/وحدة</th>
                <th scope="col" className="py-3 px-3 text-center">خصم BOM</th>
                <th scope="col" className="py-3 px-3">المسجّل والوقت</th>
                {canManage && <th scope="col" className="py-3 px-3 text-center">إجراء</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 text-xs">
              {dayBatches.length === 0 ? (
                <tr>
                  <td colSpan={canManage ? 9 : 8} className="py-8 text-center text-gray-400 font-bold">
                    لم تُسجَّل أي دفعات إنتاج بعد لهذا التاريخ.
                  </td>
                </tr>
              ) : (
                dayBatches.map((b) => (
                  <tr key={b.id} className="hover:bg-stoneBg/50">
                    <th
                      scope="row"
                      className="sticky start-0 bg-white py-2.5 px-4 font-extrabold text-gray-900 whitespace-nowrap"
                    >
                      <div>{b.product_name}</div>
                      {b.notes && (
                        <div className="text-[10px] font-normal text-gray-500">{b.notes}</div>
                      )}
                    </th>
                    <td className="py-2.5 px-3 text-center font-bold text-gray-700 whitespace-nowrap">
                      {b.planned_qty} {b.unit}
                    </td>
                    <td className="py-2.5 px-3 text-center font-extrabold text-forest whitespace-nowrap">
                      {b.actual_qty} {b.unit}
                    </td>
                    <td className="py-2.5 px-3 text-center whitespace-nowrap">
                      <span
                        className={`px-2 py-0.5 rounded-full font-extrabold ${
                          b.shrinkage_pct > 15
                            ? 'bg-rose-50 text-rose-700'
                            : b.shrinkage_pct > 6
                              ? 'bg-amber-50 text-amber-700'
                              : b.shrinkage_pct < 0
                                ? 'bg-sky-50 text-sky-700'
                                : 'bg-emerald-50 text-emerald-700'
                        }`}
                      >
                        {b.shrinkage_pct > 0
                          ? `فاقد ${b.shrinkage_pct}%`
                          : b.shrinkage_pct < 0
                            ? `زيادة ${Math.abs(b.shrinkage_pct)}%`
                            : '0%'}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-center font-bold text-gray-800 whitespace-nowrap">
                      {fmt(b.bom_cost_total)}
                    </td>
                    <td className="py-2.5 px-3 text-center font-extrabold text-amber-800 whitespace-nowrap">
                      {fmt(b.unit_cost_actual)} / {b.unit}
                    </td>
                    <td className="py-2.5 px-3 text-center whitespace-nowrap">
                      {b.deducted_bom ? (
                        <span className="px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-700 font-bold">
                          ✓ خُصمت
                        </span>
                      ) : (
                        <span className="text-gray-400">يدوي</span>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-gray-500 whitespace-nowrap">
                      <div>{b.actor_name}</div>
                      <div className="text-[10px]">{formatDateTime(b.created_at)}</div>
                    </td>
                    {canManage && (
                      <td className="py-2.5 px-3 text-center whitespace-nowrap">
                        <div className="flex items-center justify-center gap-1">
                          <button
                            type="button"
                            onClick={() =>
                              setLabelTarget({
                                product: products.find((p) => p.id === b.product_id) || null,
                                batch: b,
                              })
                            }
                            className="btn btn-soft btn-icon-sm"
                            aria-label={`طباعة ملصقات علب لدفعة ${b.product_name}`}
                            title="طباعة ملصقات العلب بتاريخ إنتاج هذه الدفعة"
                          >
                            🏷️
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              openConfirm({
                                title: 'حذف سجل الدفعة',
                                message: `هل تريد حذف سجل إنتاج "${b.product_name}" (${b.actual_qty} ${b.unit})؟`,
                                confirmLabel: 'حذف السجل',
                                danger: true,
                                onConfirm: async () => {
                                  await deleteProductionBatch(b.id, tenant.id);
                                  showToast('تم حذف سجل الدفعة', 'forest');
                                },
                              })
                            }
                            className="btn btn-ghost btn-icon-sm text-rose-600"
                            aria-label={`حذف دفعة ${b.product_name}`}
                            title="حذف السجل"
                          >
                            🗑️
                          </button>
                        </div>
                      </td>
                    )}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Record Production Batch Full-Page Inline Form */}
      {modalOpen && canManage && (
      <div className="bg-white rounded-2xl border-2 border-forest/30 p-5 space-y-4 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-100 pb-3">
          <div>
            <h2 className="text-base sm:text-lg font-extrabold text-gray-900">
              🔥 تسجيل دفعة إنتاج يومية بالمعمل
            </h2>
            <p className="text-xs text-gray-500">
              احسب فاقد الفرن الفعلي والتكلفة الحقيقية للكيلو أو الصينية بعد الخبز
            </p>
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={() => setModalOpen(false)}
            className="btn btn-secondary btn-sm"
          >
            ← إغلاق النموذج
          </button>
        </div>
        <form onSubmit={handleSubmitBatch} aria-labelledby={formHeadingId} className="space-y-3.5 text-sm">
          <h2 id={formHeadingId} className="sr-only">
            نموذج تسجيل دفعة إنتاج يومية
          </h2>

          <div>
            <label htmlFor="prod-batch-product" className="block text-xs font-extrabold text-gray-700 mb-1">
              الصنف المُنتَج *
            </label>
            <select
              id="prod-batch-product"
              name="product_id"
              required
              value={selectedProductId}
              onChange={(e) => {
                setSelectedProductId(e.target.value);
                setBomCostManual('');
              }}
              className="w-full min-h-[44px] px-3 bg-stoneBg border border-gray-300 rounded-xl text-base font-bold"
            >
              {products.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.emoji} {p.name_ar}
                </option>
              ))}
              <option value="__custom__">✍️ صنف مخصص (غير مدرج في المنيو)</option>
            </select>
          </div>

          {(selectedProductId === '__custom__' || !selectedProduct) && (
            <div>
              <label htmlFor="prod-batch-custom-name" className="block text-xs font-extrabold text-gray-700 mb-1">
                اسم الصنف المخصص *
              </label>
              <input
                id="prod-batch-custom-name"
                name="custom_product_name"
                type="text"
                required
                value={customProductName}
                onChange={(e) => setCustomProductName(e.target.value)}
                placeholder="مثال: بقلاوة فستق ملكي صاج كبير"
                className="w-full min-h-[44px] px-3 bg-stoneBg border border-gray-300 rounded-xl text-base font-bold"
              />
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <div>
              <label htmlFor="prod-batch-unit" className="block text-xs font-extrabold text-gray-700 mb-1">
                وحدة القياس
              </label>
              <select
                id="prod-batch-unit"
                name="unit"
                value={unit}
                onChange={(e) => setUnit(e.target.value)}
                className="w-full min-h-[44px] px-3 bg-stoneBg border border-gray-300 rounded-xl text-base font-bold"
              >
                <option value="كجم">كجم</option>
                <option value="صينية">صينية</option>
                <option value="علبة">علبة</option>
                <option value="قطعة">قطعة</option>
                <option value="حبة">حبة</option>
              </select>
            </div>

            <div>
              <label htmlFor="prod-batch-planned" className="block text-xs font-extrabold text-gray-700 mb-1">
                الكمية قبل الفرن (خام) *
              </label>
              <input
                id="prod-batch-planned"
                name="planned_qty"
                type="number"
                inputMode="decimal"
                required
                min="0.001"
                step="0.001"
                dir="ltr"
                value={plannedQty}
                onChange={(e) => setPlannedQty(e.target.value)}
                className="w-full min-h-[44px] px-3 bg-stoneBg border border-gray-300 rounded-xl text-base font-extrabold text-gray-900"
              />
            </div>

            <div>
              <label htmlFor="prod-batch-actual" className="block text-xs font-extrabold text-gray-700 mb-1">
                الصافي بعد الفرن *
              </label>
              <input
                id="prod-batch-actual"
                name="actual_qty"
                type="number"
                inputMode="decimal"
                required
                min="0"
                step="0.001"
                dir="ltr"
                value={actualQty}
                onChange={(e) => setActualQty(e.target.value)}
                className="w-full min-h-[44px] px-3 bg-stoneBg border border-gray-300 rounded-xl text-base font-extrabold text-forest"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label htmlFor="prod-batch-cost" className="block text-xs font-extrabold text-gray-700 mb-1">
                تكلفة المواد الخام للدفعة ({tenant.currency_symbol})
              </label>
              <input
                id="prod-batch-cost"
                name="bom_cost_total"
                type="number"
                inputMode="decimal"
                min="0"
                step="0.01"
                dir="ltr"
                value={bomCostManual}
                onChange={(e) => setBomCostManual(e.target.value)}
                placeholder={`تلقائي: ${autoBomCostTotal}`}
                className="w-full min-h-[44px] px-3 bg-stoneBg border border-gray-300 rounded-xl text-base font-bold"
              />
              <p className="text-[11px] text-gray-500 mt-1">
                {selectedProductBomInfo.hasBom
                  ? `محسوبة تلقائياً من ${selectedProductBomInfo.matchedIngredientsCount} خامات في الوصفة (${fmt(selectedProductBomInfo.unitCost)} / ${unit})`
                  : 'تعتمد على تكلفة الصنف المسجلة، ويمكنك إدخال الإجمالي يدوياً'}
              </p>
            </div>

            <div>
              <label htmlFor="prod-batch-date" className="block text-xs font-extrabold text-gray-700 mb-1">
                تاريخ الإنتاج *
              </label>
              <input
                id="prod-batch-date"
                name="production_date"
                type="date"
                required
                value={batchDate}
                onChange={(e) => setBatchDate(e.target.value)}
                className="w-full min-h-[44px] px-3 bg-stoneBg border border-gray-300 rounded-xl text-base font-bold"
              />
            </div>
          </div>

          {/* Live Oven Shrinkage & True Unit Cost Preview */}
          <div className="rounded-xl bg-amber-50/70 border border-amber-200 p-3 grid grid-cols-3 gap-2 text-center">
            <div>
              <p className="text-[10px] font-bold text-amber-900">فاقد / فرق الفرن</p>
              <p
                className={`text-sm font-extrabold mt-0.5 ${
                  liveYield.shrinkagePct > 15
                    ? 'text-rose-700'
                    : liveYield.shrinkagePct < 0
                      ? 'text-sky-700'
                      : 'text-amber-900'
                }`}
              >
                {liveYield.shrinkagePct > 0
                  ? `-${liveYield.shrinkagePct}% (${liveYield.shrinkageQty} ${unit})`
                  : liveYield.shrinkagePct < 0
                    ? `+${Math.abs(liveYield.shrinkagePct)}%`
                    : '0%'}
              </p>
            </div>
            <div>
              <p className="text-[10px] font-bold text-amber-900">إجمالي التكلفة</p>
              <p className="text-sm font-extrabold text-gray-900 mt-0.5">
                {fmt(effectiveBomCostTotal)}
              </p>
            </div>
            <div>
              <p className="text-[10px] font-bold text-amber-900">التكلفة الحقيقية / {unit}</p>
              <p className="text-sm font-extrabold text-forest mt-0.5">
                {fmt(liveYield.actualUnitCost)}
              </p>
            </div>
          </div>

          {selectedProduct && selectedProductBomInfo.hasBom && (
            <div className="flex items-center gap-2.5 bg-emerald-50/70 border border-emerald-200 rounded-xl px-3 py-2.5">
              <input
                id="prod-batch-deduct-bom"
                name="deduct_bom"
                type="checkbox"
                checked={deductBom}
                onChange={(e) => setDeductBom(e.target.checked)}
                className="w-5 h-5 accent-forest shrink-0"
              />
              <label
                htmlFor="prod-batch-deduct-bom"
                className="text-xs font-extrabold text-emerald-900 cursor-pointer"
              >
                خصم مكونات الوصفة ({selectedProductBomInfo.matchedIngredientsCount} خامات × {parsedPlanned}) تلقائياً من مخزون المواد الخام
              </label>
            </div>
          )}

          <div>
            <label htmlFor="prod-batch-notes" className="block text-xs font-extrabold text-gray-700 mb-1">
              ملاحظات المعمل / الشيف (اختياري)
            </label>
            <input
              id="prod-batch-notes"
              name="notes"
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="مثال: دفعة الصباح - فرن رقم 2"
              className="w-full min-h-[44px] px-3 bg-stoneBg border border-gray-300 rounded-xl text-base font-bold"
            />
          </div>

          <div className="flex items-center gap-2 pt-1">
            <button type="submit" disabled={saving} className="btn btn-primary btn-md flex-1">
              {saving ? 'جاري التسجيل...' : '✓ اعتماد وتسجيل دفعة الإنتاج'}
            </button>
            <button
              type="button"
              onClick={() => setModalOpen(false)}
              disabled={saving}
              className="btn btn-ghost btn-md"
            >
              إلغاء
            </button>
          </div>
        </form>
      </div>
      )}

      <LabelStudioModal
        open={Boolean(labelTarget)}
        onClose={() => setLabelTarget(null)}
        tenant={tenant}
        product={labelTarget?.product || null}
        batch={labelTarget?.batch || null}
      />
    </div>
  );
}
