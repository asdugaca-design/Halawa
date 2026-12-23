import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import type {
  CreditNote,
  Customer,
  CustomerPayment,
  Expense,
  Order,
  Purchase,
  Supplier,
  Tenant,
} from '../../contracts/types';
import { exportCsvFile, toLocalDateIso, triggerElementPrint } from '../../services/formatters';
import { formatAmountNumber, formatMoney, getCurrencyInfo, roundMoney } from '../../services/mathEngine';
import {
  buildUnifiedCashbook,
  computePayablesAging,
  computeReceivablesAging,
  computeVatSummary,
} from '../../services/workshopAccounting';
import { useUiStore } from '../../stores/uiStore';

interface WorkshopAccountingPanelProps {
  tenant: Tenant;
  orders: Order[];
  creditNotes: CreditNote[];
  customers: Customer[];
  customerPayments: CustomerPayment[];
  suppliers: Supplier[];
  purchases: Purchase[];
  expenses: Expense[];
}

export function WorkshopAccountingPanel({
  tenant,
  orders,
  creditNotes,
  customers,
  customerPayments,
  suppliers,
  purchases,
  expenses,
}: WorkshopAccountingPanelProps) {
  const showToast = useUiStore((s) => s.showToast);
  const curr = getCurrencyInfo(tenant.currency_code);
  const dec = curr.decimals;
  const fmt = (v: number) => formatMoney(v, tenant.currency_code, tenant.currency_symbol);
  const todayIso = toLocalDateIso();

  const [agingSide, setAgingSide] = useState<'ar' | 'ap'>('ar');
  const [cashRange, setCashRange] = useState<'today' | '7d' | '30d' | 'all'>('30d');
  const [cashDir, setCashDir] = useState<'all' | 'in' | 'out'>('all');

  const dateBounds = useMemo(() => {
    if (cashRange === 'all') return { fromDate: undefined, toDate: undefined };
    const now = new Date();
    const from = new Date(now);
    if (cashRange === '7d') from.setDate(now.getDate() - 6);
    if (cashRange === '30d') from.setDate(now.getDate() - 29);
    return { fromDate: toLocalDateIso(from), toDate: todayIso };
  }, [cashRange, todayIso]);

  const arAging = useMemo(
    () =>
      computeReceivablesAging({
        customers,
        orders,
        creditNotes,
        payments: customerPayments,
        decimals: dec,
        todayIso,
      }),
    [customers, orders, creditNotes, customerPayments, dec, todayIso]
  );

  const apAging = useMemo(
    () =>
      computePayablesAging({
        suppliers,
        purchases,
        decimals: dec,
        todayIso,
      }),
    [suppliers, purchases, dec, todayIso]
  );

  const cashbook = useMemo(
    () =>
      buildUnifiedCashbook({
        orders,
        creditNotes,
        customerPayments,
        purchases,
        expenses,
        fromDate: dateBounds.fromDate,
        toDate: dateBounds.toDate,
        decimals: dec,
      }),
    [orders, creditNotes, customerPayments, purchases, expenses, dateBounds, dec]
  );

  const vatSummary = useMemo(
    () =>
      computeVatSummary({
        orders,
        creditNotes,
        purchases,
        fromDate: dateBounds.fromDate,
        toDate: dateBounds.toDate,
        decimals: dec,
      }),
    [orders, creditNotes, purchases, dateBounds, dec]
  );

  const netCreditPosition = roundMoney(arAging.totals.totalDue - apAging.totals.totalDue, dec);
  const activeAging = agingSide === 'ar' ? arAging : apAging;

  const visibleEntries = useMemo(
    () =>
      cashbook.entries.filter((e) => (cashDir === 'all' ? true : e.direction === cashDir)),
    [cashbook.entries, cashDir]
  );

  const methodAr = (m: string) =>
    m === 'cash' ? 'كاش (نقدي)' : m === 'card' ? 'مدى / شبكة' : m === 'transfer' ? 'تحويل بنكي' : 'مختلط';

  const handleExportCashbookCsv = () => {
    exportCsvFile(
      `workshop-cashbook-${todayIso}.csv`,
      ['التاريخ', 'الحركة', 'النوع', 'المرجع', 'الطرف / البيان', 'الطريقة', 'المبلغ', 'ملاحظات'],
      visibleEntries.map((e) => [
        e.date,
        e.direction === 'in' ? 'داخل (قبض)' : 'خارج (صرف)',
        e.kindLabel,
        e.ref,
        e.party,
        methodAr(e.method),
        formatAmountNumber(e.amount, tenant.currency_code),
        e.note || '',
      ])
    );
    showToast('📥 تم تصدير دفتر حركة الخزينة إلى ملف Excel (CSV)', 'forest');
  };

  return (
    <div id="workshop-accounting-printable" className="space-y-5">
      {/* Executive Financial Position Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="bg-white rounded-2xl p-4 border border-emerald-200 space-y-1">
          <div className="flex items-center justify-between text-xs">
            <span className="font-bold text-gray-600">مستحقات لك عند المحلات</span>
            <Link to="/invoices?tab=customers" className="text-[11px] font-extrabold text-forest hover:underline">
              العملاء ←
            </Link>
          </div>
          <p className="text-xl font-extrabold text-emerald-700">
            <span dir="ltr" className="inline-block">{fmt(arAging.totals.totalDue)}</span>
          </p>
          <p className="text-[11px] text-rose-700 font-bold">
            {arAging.totals.totalOverdue > 0
              ? `⚠️ متأخر: ${fmt(arAging.totals.totalOverdue)}`
              : '✓ لا توجد متأخرات مستحقة'}
          </p>
        </div>

        <div className="bg-white rounded-2xl p-4 border border-amber-200 space-y-1">
          <div className="flex items-center justify-between text-xs">
            <span className="font-bold text-gray-600">مستحقات عليك للموردين</span>
            <Link to="/purchases" className="text-[11px] font-extrabold text-amber-800 hover:underline">
              الموردون ←
            </Link>
          </div>
          <p className="text-xl font-extrabold text-amber-700">
            <span dir="ltr" className="inline-block">{fmt(apAging.totals.totalDue)}</span>
          </p>
          <p className="text-[11px] text-rose-700 font-bold">
            {apAging.totals.totalOverdue > 0
              ? `⚠️ متأخر: ${fmt(apAging.totals.totalOverdue)}`
              : '✓ لا توجد فواتير موردين متأخرة'}
          </p>
        </div>

        <div className="bg-white rounded-2xl p-4 border border-gray-200 space-y-1">
          <span className="text-xs font-bold text-gray-600 block">صافي المركز المالي (لك − عليك)</span>
          <p
            className={`text-xl font-extrabold ${
              netCreditPosition >= 0 ? 'text-forest' : 'text-rose-700'
            }`}
          >
            <span dir="ltr" className="inline-block">{fmt(netCreditPosition)}</span>
          </p>
          <p className="text-[11px] text-gray-500">
            {netCreditPosition >= 0
              ? 'صافي مستحقات لصالح المعمل'
              : 'صافي التزامات يجب تغطيتها للموردين'}
          </p>
        </div>

        <div className="bg-white rounded-2xl p-4 border border-gray-200 space-y-1">
          <span className="text-xs font-bold text-gray-600 block">صافي حركة الخزينة للفترة</span>
          <p
            className={`text-xl font-extrabold ${
              cashbook.netCashflow >= 0 ? 'text-forest' : 'text-rose-700'
            }`}
          >
            <span dir="ltr" className="inline-block">{fmt(cashbook.netCashflow)}</span>
          </p>
          <p className="text-[11px] text-gray-600">
            داخل: <strong className="text-emerald-700">{fmt(cashbook.totalInflow)}</strong> • خارج:{' '}
            <strong className="text-rose-700">{fmt(cashbook.totalOutflow)}</strong>
          </p>
        </div>
      </div>

      {/* VAT Settlement Strip */}
      <div className="bg-white rounded-2xl p-4 border border-gray-200 flex flex-wrap items-center justify-between gap-3 text-xs">
        <div>
          <h3 className="font-extrabold text-sm text-gray-900">🧾 ملخص تسوية ضريبة القيمة المضافة للفترة</h3>
          <p className="text-[11px] text-gray-500">
            صافي ضريبة المبيعات ناقص ضريبة المشتريات القابلة للخصم
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-4">
          <div>
            <span className="text-gray-500 block text-[10px]">ضريبة المبيعات (صافي)</span>
            <strong className="font-extrabold text-gray-900">{fmt(vatSummary.outputVat)}</strong>
          </div>
          <span className="text-gray-400 font-bold">−</span>
          <div>
            <span className="text-gray-500 block text-[10px]">ضريبة المشتريات</span>
            <strong className="font-extrabold text-emerald-700">{fmt(vatSummary.inputVat)}</strong>
          </div>
          <span className="text-gray-400 font-bold">=</span>
          <div className="px-3 py-1.5 rounded-xl bg-stoneBg border border-gray-200">
            <span className="text-gray-500 block text-[10px]">
              {vatSummary.netVatDue >= 0 ? 'صافي مستحق لهيئة الزكاة والضريبة' : 'رصيد دائن / قابل للاسترداد'}
            </span>
            <strong className={`font-extrabold ${vatSummary.netVatDue >= 0 ? 'text-amber-800' : 'text-emerald-700'}`}>
              {fmt(Math.abs(vatSummary.netVatDue))}
            </strong>
          </div>
        </div>
      </div>

      {/* Aging Report (AR & AP) */}
      <div className="bg-white rounded-2xl border border-gray-200 overflow-hidden">
        <div className="p-4 border-b border-gray-100 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-extrabold text-base text-gray-900">⏳ تقرير أعمار الديون والمتأخرات</h2>
            <p className="text-xs text-gray-500">
              توزيع المبالغ المستحقة حسب أيام التأخير لتسهيل متابعة التحصيل والسداد
            </p>
          </div>
          <div className="segmented-group">
            <button
              type="button"
              onClick={() => setAgingSide('ar')}
              className={`segmented-item ${agingSide === 'ar' ? 'is-active' : ''}`}
            >
              🏪 العملاء ({arAging.rows.length})
            </button>
            <button
              type="button"
              onClick={() => setAgingSide('ap')}
              className={`segmented-item ${agingSide === 'ap' ? 'is-active' : ''}`}
            >
              🚚 الموردون ({apAging.rows.length})
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 p-3 bg-stoneBg/60 border-b border-gray-100 text-xs">
          <div className="bg-white rounded-xl p-2.5 border border-gray-200">
            <span className="text-[10px] text-gray-500 block">ضمن المهلة</span>
            <strong className="font-extrabold text-emerald-700">{fmt(activeAging.totals.current)}</strong>
          </div>
          <div className="bg-white rounded-xl p-2.5 border border-amber-200">
            <span className="text-[10px] text-amber-800 block">متأخر 1–30 يوم</span>
            <strong className="font-extrabold text-amber-700">{fmt(activeAging.totals.d1_30)}</strong>
          </div>
          <div className="bg-white rounded-xl p-2.5 border border-orange-200">
            <span className="text-[10px] text-orange-800 block">متأخر 31–60 يوم</span>
            <strong className="font-extrabold text-orange-700">{fmt(activeAging.totals.d31_60)}</strong>
          </div>
          <div className="bg-white rounded-xl p-2.5 border border-rose-200">
            <span className="text-[10px] text-rose-800 block">متأخر +60 يوم</span>
            <strong className="font-extrabold text-rose-700">{fmt(activeAging.totals.d61_plus)}</strong>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-right border-collapse text-xs">
            <thead>
              <tr className="bg-stoneBg text-gray-600 font-extrabold border-b border-gray-200">
                <th className="py-2.5 px-4">{agingSide === 'ar' ? 'العميل / المحل' : 'المورد'}</th>
                <th className="py-2.5 px-3">ضمن المهلة</th>
                <th className="py-2.5 px-3">1–30 يوم</th>
                <th className="py-2.5 px-3">31–60 يوم</th>
                <th className="py-2.5 px-3">+60 يوم</th>
                <th className="py-2.5 px-4">الإجمالي المستحق</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {activeAging.rows.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-6 text-center text-gray-500 font-bold">
                    ✓ لا توجد أرصدة آجلة مفتوحة حالياً
                  </td>
                </tr>
              ) : (
                activeAging.rows.map((r) => (
                  <tr key={r.id} className="hover:bg-stoneBg/60">
                    <td className="py-2.5 px-4 font-extrabold text-gray-900">
                      <div>{r.name}</div>
                      {r.phone && <div className="text-[10px] font-mono text-gray-500">{r.phone}</div>}
                    </td>
                    <td className="py-2.5 px-3 font-semibold text-emerald-700">{fmt(r.current)}</td>
                    <td className="py-2.5 px-3 font-semibold text-amber-700">{fmt(r.d1_30)}</td>
                    <td className="py-2.5 px-3 font-semibold text-orange-700">{fmt(r.d31_60)}</td>
                    <td className="py-2.5 px-3 font-bold text-rose-700">{fmt(r.d61_plus)}</td>
                    <td className="py-2.5 px-4 font-extrabold text-gray-900">{fmt(r.totalDue)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Unified Cashbook */}
      <div className="bg-white rounded-2xl border border-gray-200 overflow-hidden">
        <div className="p-4 border-b border-gray-100 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-extrabold text-base text-gray-900">💵 دفتر حركة الخزينة والبنك الموحّد</h2>
            <p className="text-xs text-gray-500">
              المبيعات الفورية + تحصيلات العملاء − المرتجعات − دفعات الموردين − المصروفات
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 no-print">
            <select
              name="cashbook_range"
              aria-label="فترة دفتر الخزينة"
              value={cashRange}
              onChange={(e) => setCashRange(e.target.value as 'today' | '7d' | '30d' | 'all')}
              className="h-9 px-2.5 bg-stoneBg border border-gray-200 rounded-xl text-xs font-bold"
            >
              <option value="today">اليوم</option>
              <option value="7d">آخر 7 أيام</option>
              <option value="30d">آخر 30 يوماً</option>
              <option value="all">كل الفترات</option>
            </select>
            <select
              name="cashbook_direction"
              aria-label="تصفية اتجاه الحركة"
              value={cashDir}
              onChange={(e) => setCashDir(e.target.value as 'all' | 'in' | 'out')}
              className="h-9 px-2.5 bg-stoneBg border border-gray-200 rounded-xl text-xs font-bold"
            >
              <option value="all">كل الحركات ({cashbook.entries.length})</option>
              <option value="in">الداخل فقط (قبض)</option>
              <option value="out">الخارج فقط (صرف)</option>
            </select>
            <button type="button" onClick={handleExportCashbookCsv} className="btn btn-secondary btn-sm">
              ⬇️ تصدير إكسل
            </button>
            <button
              type="button"
              onClick={() => triggerElementPrint('workshop-accounting-printable', 'print-a4')}
              className="btn btn-primary btn-sm"
            >
              🖨️ طباعة A4
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-right border-collapse text-xs">
            <thead>
              <tr className="bg-stoneBg text-gray-600 font-extrabold border-b border-gray-200">
                <th className="py-2.5 px-4">التاريخ</th>
                <th className="py-2.5 px-3">الحركة</th>
                <th className="py-2.5 px-3">المرجع</th>
                <th className="py-2.5 px-3">الطرف / البيان</th>
                <th className="py-2.5 px-3">الطريقة</th>
                <th className="py-2.5 px-4">المبلغ</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {visibleEntries.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-6 text-center text-gray-500 font-bold">
                    لا توجد حركات مالية ضمن الفترة المختارة
                  </td>
                </tr>
              ) : (
                visibleEntries.slice(0, 100).map((e) => (
                  <tr key={e.id} className="hover:bg-stoneBg/60">
                    <td className="py-2.5 px-4 font-mono text-gray-600 whitespace-nowrap">{e.date}</td>
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold ${
                          e.direction === 'in'
                            ? 'bg-emerald-50 text-emerald-700'
                            : 'bg-rose-50 text-rose-700'
                        }`}
                      >
                        {e.direction === 'in' ? '↙ داخل' : '↗ خارج'} • {e.kindLabel}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 font-mono font-bold text-gray-700 whitespace-nowrap">
                      {e.ref}
                    </td>
                    <td className="py-2.5 px-3 font-bold text-gray-900">
                      <div>{e.party}</div>
                      {e.note && <div className="text-[10px] text-gray-500 font-normal">{e.note}</div>}
                    </td>
                    <td className="py-2.5 px-3 text-gray-600 whitespace-nowrap">{methodAr(e.method)}</td>
                    <td
                      className={`py-2.5 px-4 font-extrabold whitespace-nowrap ${
                        e.direction === 'in' ? 'text-emerald-700' : 'text-rose-700'
                      }`}
                      dir="ltr"
                    >
                      {e.direction === 'in' ? '+' : '−'}
                      {fmt(e.amount)}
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
