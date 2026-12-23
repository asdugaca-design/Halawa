import { useId, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type {
  Order,
  PreOrder,
  Product,
  ProductRecipe,
  RawMaterial,
  Supplier,
  Tenant,
  WasteLog,
} from '../../contracts/types';
import {
  buildAutoProcurementWhatsAppMessage,
  computeAutoProcurementPlan,
  computeDailyProductionForecast,
  SMART_PO_DRAFT_STORAGE_KEY,
  type ProcurementUrgency,
} from '../../services/bakeryIntelligence';
import { exportCsvFile, toLocalDateIso } from '../../services/formatters';
import { formatMoney, getCurrencyInfo } from '../../services/mathEngine';
import { sendWhatsAppMessage } from '../../services/whatsappAutomation';
import { addDaysToIsoDate } from '../../services/workshopOps';
import { useUiStore } from '../../stores/uiStore';

interface SmartBakeryErpPanelProps {
  tenant: Tenant;
  products: Product[];
  rawMaterials: RawMaterial[];
  productRecipes: ProductRecipe[];
  orders: Order[];
  preOrders: PreOrder[];
  wasteLogs: WasteLog[];
  suppliers: Supplier[];
  canManagePurchases: boolean;
}

const URGENCY_META: Record<ProcurementUrgency, { label: string; cls: string }> = {
  critical: { label: '🔴 عاجل', cls: 'bg-rose-50 text-rose-700 border-rose-200' },
  high: { label: '🟠 نقص مخزون', cls: 'bg-amber-50 text-amber-800 border-amber-200' },
  planned: { label: '🔵 للتجهيز', cls: 'bg-blue-50 text-blue-700 border-blue-200' },
};

export function SmartBakeryErpPanel({
  tenant,
  products,
  rawMaterials,
  productRecipes,
  orders,
  preOrders,
  wasteLogs,
  suppliers,
  canManagePurchases,
}: SmartBakeryErpPanelProps) {
  const navigate = useNavigate();
  const showToast = useUiStore((s) => s.showToast);

  const forecastCaptionId = useId();
  const poCaptionId = useId();
  const targetDateId = useId();

  const todayIso = toLocalDateIso();
  const tomorrowIso = addDaysToIsoDate(todayIso, 1);

  const [targetDate, setTargetDate] = useState(tomorrowIso);
  const [includeForecastInPo, setIncludeForecastInPo] = useState(true);
  const [selectedSupplierId, setSelectedSupplierId] = useState(suppliers[0]?.id || '');

  const dec = getCurrencyInfo(tenant.currency_code).decimals;
  const fmt = (v: number) => formatMoney(v, tenant.currency_code, tenant.currency_symbol);

  const forecast = useMemo(
    () =>
      computeDailyProductionForecast({
        targetDateIso: targetDate,
        orders,
        preOrders,
        wasteLogs,
        products,
      }),
    [targetDate, orders, preOrders, wasteLogs, products]
  );

  const procurement = useMemo(
    () =>
      computeAutoProcurementPlan({
        targetDateIso: targetDate,
        rawMaterials,
        productRecipes,
        preOrders,
        forecastItems: forecast.items,
        includeForecastDemand: includeForecastInPo,
        decimals: dec,
      }),
    [targetDate, rawMaterials, productRecipes, preOrders, forecast.items, includeForecastInPo, dec]
  );

  const handleConvertToPurchaseDraft = () => {
    if (procurement.items.length === 0) {
      showToast('✅ جميع الخامات متوفرة ولا توجد نواقص للشراء حالياً.', 'forest');
      return;
    }
    try {
      sessionStorage.setItem(
        SMART_PO_DRAFT_STORAGE_KEY,
        JSON.stringify({
          targetDateIso: targetDate,
          supplierId: selectedSupplierId || '',
          items: procurement.items.map((it) => ({
            materialId: it.materialId,
            name: it.materialName,
            unit: it.unit,
            qty: it.recommendedBuyQty,
            unit_cost: it.unitCost,
          })),
        })
      );
    } catch {
      // Ignore storage quota error
    }
    navigate('/purchases?autofill=smart-po');
  };

  const handleSendPoWhatsApp = async () => {
    if (procurement.items.length === 0) return;
    const supplier = suppliers.find((s) => s.id === selectedSupplierId);
    const text = buildAutoProcurementWhatsAppMessage(procurement.items, tenant, targetDate);
    const res = await sendWhatsAppMessage({
      phone: supplier?.phone || '',
      text,
      tenant,
      allowFallbackToWaMe: true,
    });
    if (res.ok && res.via !== 'wa_me') {
      showToast(`💬 تم إرسال قائمة الشراء للمورد ${supplier?.name || ''} عبر واتساب`, 'forest');
    }
  };

  return (
    <div className="space-y-4">
      {/* Control Bar */}
      <search className="bg-white rounded-2xl p-3.5 border border-gray-200 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor={targetDateId} className="text-xs font-extrabold text-gray-700">
            🔮 خطة الإنتاج والشراء لتاريخ:
          </label>
          <input
            id={targetDateId}
            name="smart_erp_target_date"
            type="date"
            value={targetDate}
            onChange={(e) => setTargetDate(e.target.value || tomorrowIso)}
            className="h-10 px-3 rounded-xl bg-stoneBg border border-gray-200 text-sm font-bold"
          />
          <button
            type="button"
            onClick={() => setTargetDate(todayIso)}
            className={`btn btn-sm ${targetDate === todayIso ? 'btn-primary' : 'btn-secondary'}`}
          >
            اليوم
          </button>
          <button
            type="button"
            onClick={() => setTargetDate(tomorrowIso)}
            className={`btn btn-sm ${targetDate === tomorrowIso ? 'btn-primary' : 'btn-secondary'}`}
          >
            غداً
          </button>
          <span className="px-2.5 py-1 rounded-lg bg-forest-soft text-forest text-xs font-extrabold">
            يوم {forecast.weekdayAr}
          </span>
        </div>

        <div className="flex items-center gap-2">
          <input
            id="po-include-forecast-chk"
            type="checkbox"
            checked={includeForecastInPo}
            onChange={(e) => setIncludeForecastInPo(e.target.checked)}
            className="w-4 h-4 accent-forest"
          />
          <label htmlFor="po-include-forecast-chk" className="text-xs font-bold text-gray-700 cursor-pointer">
            احتساب خامات التوقع مع حجوزات المناسبات
          </label>
        </div>
      </search>

      {/* KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white rounded-2xl p-3.5 border border-gray-200">
          <p className="text-[11px] font-bold text-gray-500">الإنتاج الموصى به ليوم {forecast.weekdayAr}</p>
          <p className="text-xl font-extrabold text-forest mt-1">
            {forecast.totals.totalRecommendedQty}
          </p>
          <p className="text-[11px] text-gray-500 mt-0.5">
            توقع مبيعات: {forecast.totals.totalForecastCounter} + حجوزات: {forecast.totals.totalPreOrderQty}
          </p>
        </div>

        <div className="bg-white rounded-2xl p-3.5 border border-gray-200">
          <p className="text-[11px] font-bold text-gray-500">أصناف تم تقليصها لمنع الهالك</p>
          <p className="text-xl font-extrabold text-emerald-700 mt-1">
            {forecast.totals.wasteTrimmedProductsCount}
          </p>
          <p className="text-[11px] text-gray-500 mt-0.5">
            تعديل ذكي تلقائي بناءً على هالك آخر 14 يوماً
          </p>
        </div>

        <div className="bg-white rounded-2xl p-3.5 border border-gray-200">
          <p className="text-[11px] font-bold text-gray-500">خامات مطلوبة للشراء التلقائي</p>
          <p className="text-xl font-extrabold text-amber-700 mt-1">
            {procurement.totals.totalItemsCount}
          </p>
          <p className={`text-[11px] font-bold mt-0.5 ${procurement.totals.criticalCount > 0 ? 'text-rose-600' : procurement.totals.totalItemsCount > 0 ? 'text-amber-700' : 'text-emerald-700'}`}>
            {procurement.totals.criticalCount > 0
              ? `⚠️ ${procurement.totals.criticalCount} خامة عاجلة لحجوزات أو رصيد 0`
              : procurement.totals.totalItemsCount > 0
                ? `🟠 ${procurement.totals.totalItemsCount} خامات يوصى بتوريدها`
                : '✅ جميع الخامات متوفرة بالكامل'}
          </p>
        </div>

        <div className="bg-white rounded-2xl p-3.5 border border-gray-200">
          <p className="text-[11px] font-bold text-gray-500">التكلفة التقديرية لقائمة الشراء</p>
          <p className="text-xl font-extrabold text-gray-900 mt-1">
            {fmt(procurement.totals.totalEstimatedCost)}
          </p>
          <p className="text-[11px] text-gray-500 mt-0.5">
            مبنية على آخر أسعار توريد الخامات
          </p>
        </div>
      </div>

      {/* Section 1: Smart Day-of-Week Production Forecast */}
      <div className="bg-white rounded-2xl border border-gray-200 overflow-hidden">
        <div className="px-4 py-3 border-b border-gray-100 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-extrabold text-gray-900">
              🔮 التنبؤ الذكي بكميات الإنتاج المطلوبة ليوم {forecast.weekdayAr} ({targetDate})
            </h2>
            <p className="text-[11px] text-gray-500">
              يحلل مبيعات أيام {forecast.weekdayAr} السابقة + يخصم الهالك المتكرر + يضيف حجوزات المناسبات المؤكدة
            </p>
          </div>
          {forecast.items.length > 0 && (
            <button
              type="button"
              onClick={() => {
                exportCsvFile(
                  `خطة-إنتاج-المعمل-${targetDate}.csv`,
                  ['الصنف', 'متوسط يوم الأسبوع', 'تخفيض منع الهالك', 'توقع الكاشير', 'حجوزات مؤكدة', 'الإنتاج الموصى به'],
                  forecast.items.map((it) => [
                    it.productName,
                    it.sameWeekdayAvgQty,
                    it.wasteTrimAppliedQty,
                    it.forecastCounterQty,
                    it.confirmedPreOrderQty,
                    it.recommendedQty,
                  ])
                );
                showToast('✅ تم تصدير خطة الإنتاج الذكية CSV', 'forest');
              }}
              className="btn btn-soft btn-sm"
            >
              ⬇️ تصدير إكسل
            </button>
          )}
        </div>

        <div
          tabIndex={0}
          role="region"
          aria-labelledby={forecastCaptionId}
          className="overflow-x-auto max-h-[380px] focus:outline-none focus-visible:ring-2 focus-visible:ring-forest"
        >
          <table className="w-full text-right border-collapse">
            <caption id={forecastCaptionId} className="sr-only">
              توقعات الإنتاج اليومي المقترح لكل صنف بتاريخ {targetDate}
            </caption>
            <thead className="sticky top-0 z-10 bg-stoneBg">
              <tr className="text-gray-600 text-xs font-extrabold border-b border-gray-200">
                <th scope="col" className="py-3 px-4">الصنف</th>
                <th scope="col" className="py-3 px-3 text-center">متوسط {forecast.weekdayAr}</th>
                <th scope="col" className="py-3 px-3 text-center">تخفيض الهالك</th>
                <th scope="col" className="py-3 px-3 text-center">توقع الكاشير</th>
                <th scope="col" className="py-3 px-3 text-center">حجوزات مؤكدة</th>
                <th scope="col" className="py-3 px-3 text-center">الإنتاج الموصى به</th>
                <th scope="col" className="py-3 px-3 text-center">الدقة</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 text-xs sm:text-sm">
              {forecast.items.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-8 text-center text-gray-400 font-bold">
                    لا توجد مبيعات سابقة أو حجوزات مؤكدة لهذا التاريخ بعد. كلما زادت مبيعاتك زادت دقة التنبؤ تلقائياً!
                  </td>
                </tr>
              ) : (
                forecast.items.map((it) => (
                  <tr key={it.productId || it.productName} className="hover:bg-stoneBg/50">
                    <th
                      scope="row"
                      className="sticky start-0 bg-white py-2.5 px-4 font-extrabold text-gray-900 whitespace-nowrap"
                    >
                      <span className="me-1">{it.emoji}</span>
                      <span>{it.productName}</span>
                    </th>
                    <td className="py-2.5 px-3 text-center font-bold text-gray-700">
                      {it.sameWeekdayAvgQty}
                    </td>
                    <td className="py-2.5 px-3 text-center">
                      {it.wasteTrimAppliedQty > 0 ? (
                        <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 text-xs font-extrabold">
                          <span dir="ltr" className="inline-block">-{it.wasteTrimAppliedQty}</span> (تقليل هالك)
                        </span>
                      ) : (
                        <span className="text-gray-400">—</span>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-center font-bold text-gray-800">
                      {it.forecastCounterQty}
                    </td>
                    <td className="py-2.5 px-3 text-center font-extrabold text-amber-700">
                      {it.confirmedPreOrderQty > 0 ? (
                        <span dir="ltr" className="inline-block">+{it.confirmedPreOrderQty}</span>
                      ) : (
                        '0'
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-center font-extrabold text-forest text-base">
                      {it.recommendedQty}{' '}
                      <span className="text-[11px] font-bold text-gray-500">{it.unit}</span>
                    </td>
                    <td className="py-2.5 px-3 text-center whitespace-nowrap">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold border ${
                          it.confidence === 'high'
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                            : it.confidence === 'medium'
                              ? 'bg-blue-50 text-blue-700 border-blue-200'
                              : 'bg-amber-50 text-amber-800 border-amber-200'
                        }`}
                      >
                        {it.confidence === 'high'
                          ? `عالية (${it.weekdaySamplesCount} أسابيع)`
                          : it.confidence === 'medium'
                            ? 'متوسطة'
                            : 'حسب الحجز'}
                      </span>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Section 2: Automatic Raw Material Procurement List (Grocy-inspired) */}
      <div className="bg-white rounded-2xl border border-gray-200 overflow-hidden">
        <div className="px-4 py-3 border-b border-gray-100 flex flex-wrap items-center justify-between gap-2.5">
          <div>
            <h2 className="text-sm font-extrabold text-gray-900">
              🛒 قائمة الشراء التلقائية للخامات (نواقص المخزون + احتياج حجوزات وتوقع {targetDate})
            </h2>
            <p className="text-[11px] text-gray-500">
              تفكّك وصفات BOM تلقائياً وتقارنها بالرصيد الحالي لتجهيز طلبية المورد بضغطة زر
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {suppliers.length > 0 && (
              <select name="smart_bakery_erp_panel_select_1"
                aria-label="اختيار المورد لإرسال طلب الشراء"
                value={selectedSupplierId}
                onChange={(e) => setSelectedSupplierId(e.target.value)}
                className="h-9 px-2.5 rounded-xl bg-stoneBg border border-gray-300 text-xs font-bold"
              >
                <option value="">— مورد عام (واتساب) —</option>
                {suppliers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            )}
            <button
              type="button"
              disabled={procurement.items.length === 0}
              onClick={() => void handleSendPoWhatsApp()}
              className="btn btn-soft btn-sm"
            >
              💬 إرسال للمورد واتساب
            </button>
            {canManagePurchases && (
              <button
                type="button"
                disabled={procurement.items.length === 0}
                onClick={handleConvertToPurchaseDraft}
                className="btn btn-primary btn-sm"
              >
                📥 تحويل إلى فاتورة مشتريات
              </button>
            )}
          </div>
        </div>

        <div
          tabIndex={0}
          role="region"
          aria-labelledby={poCaptionId}
          className="overflow-x-auto focus:outline-none focus-visible:ring-2 focus-visible:ring-forest"
        >
          <table className="w-full text-right border-collapse">
            <caption id={poCaptionId} className="sr-only">
              قائمة شراء المواد الخام المقترحة تلقائياً بتاريخ {targetDate}
            </caption>
            <thead className="sticky top-0 z-10 bg-stoneBg">
              <tr className="text-gray-600 text-xs font-extrabold border-b border-gray-200">
                <th scope="col" className="py-3 px-4">المادة الخام</th>
                <th scope="col" className="py-3 px-3 text-center">الرصيد الحالي</th>
                <th scope="col" className="py-3 px-3 text-center">احتياج الحجوزات</th>
                <th scope="col" className="py-3 px-3 text-center">احتياج التوقع</th>
                <th scope="col" className="py-3 px-3 text-center">المقترح شراؤه</th>
                <th scope="col" className="py-3 px-3 text-center">التكلفة التقديرية</th>
                <th scope="col" className="py-3 px-4 text-center">الأولوية والسبب</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 text-xs">
              {procurement.items.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-8 text-center text-emerald-700 font-extrabold">
                    ✅ مخزون المواد الخام كافٍ لتغطية الحد الأدنى وحجوزات {targetDate} بالكامل!
                  </td>
                </tr>
              ) : (
                procurement.items.map((it) => {
                  const urg = URGENCY_META[it.urgency];
                  return (
                    <tr key={it.materialId} className="hover:bg-stoneBg/50">
                      <th
                        scope="row"
                        className="sticky start-0 bg-white py-2.5 px-4 font-extrabold text-gray-900 whitespace-nowrap"
                      >
                        <div>{it.materialName}</div>
                        <div className="text-[10px] font-normal text-gray-500">{it.category}</div>
                      </th>
                      <td className="py-2.5 px-3 text-center font-bold text-gray-700 whitespace-nowrap">
                        {it.currentStock} {it.unit}
                        <div className="text-[10px] text-gray-400">حد أدنى: {it.minThreshold}</div>
                      </td>
                      <td className="py-2.5 px-3 text-center font-extrabold text-amber-800 whitespace-nowrap">
                        {it.requiredForPreOrders > 0 ? `${it.requiredForPreOrders} ${it.unit}` : '—'}
                      </td>
                      <td className="py-2.5 px-3 text-center font-bold text-gray-700 whitespace-nowrap">
                        {it.requiredForForecast > 0 ? `${it.requiredForForecast} ${it.unit}` : '—'}
                      </td>
                      <td className="py-2.5 px-3 text-center font-extrabold text-forest text-sm whitespace-nowrap">
                        {it.recommendedBuyQty} {it.unit}
                      </td>
                      <td className="py-2.5 px-3 text-center font-bold text-gray-900 whitespace-nowrap">
                        {fmt(it.estimatedCost)}
                      </td>
                      <td className="py-2.5 px-4 text-center whitespace-nowrap">
                        <span
                          className={`inline-block px-2 py-0.5 rounded-full border text-[10px] font-extrabold ${urg.cls}`}
                        >
                          {urg.label}
                        </span>
                        <div className="text-[10px] text-gray-500 mt-0.5">{it.reasonLabel}</div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
