import { useId, useMemo, useState, type FormEvent } from 'react';
import type { Branch, Customer, StaffMember, Tenant, TrayCustody, TrayCustodyStatus } from '../../contracts/types';
import { addDaysIso } from '../../services/creditLedger';
import { exportCsvFile, toLocalDateIso, triggerElementPrint } from '../../services/formatters';
import { formatAmountNumber, formatMoney, getCurrencyInfo } from '../../services/mathEngine';
import { sendWhatsAppMessage } from '../../services/whatsappAutomation';
import {
  buildTrayReminderWhatsAppText,
  summarizeTrayCustodies,
  TRAY_CUSTODY_STATUS_META,
  TRAY_TYPE_PRESETS,
} from '../../services/workshopControl';
import { useFinanceStore } from '../../stores/financeStore';
import { useUiStore } from '../../stores/uiStore';

interface TrayCustodyPanelProps {
  tenant: Tenant;
  branch: Branch;
  staff: StaffMember | null;
  customers: Customer[];
  trayCustodies: TrayCustody[];
  canManage: boolean;
}

export function TrayCustodyPanel({
  tenant,
  branch,
  staff,
  customers,
  trayCustodies,
  canManage,
}: TrayCustodyPanelProps) {
  const saveTrayCustody = useFinanceStore((s) => s.saveTrayCustody);
  const recordTrayReturn = useFinanceStore((s) => s.recordTrayReturn);
  const deleteTrayCustody = useFinanceStore((s) => s.deleteTrayCustody);
  const showToast = useUiStore((s) => s.showToast);
  const openConfirm = useUiStore((s) => s.openConfirm);

  const searchId = useId();
  const todayIso = toLocalDateIso();
  const dec = getCurrencyInfo(tenant.currency_code).decimals;
  const fmt = (v: number) => formatMoney(v, tenant.currency_code, tenant.currency_symbol);

  const [statusFilter, setStatusFilter] = useState<'active' | 'ALL' | TrayCustodyStatus>('active');
  const [searchQuery, setSearchQuery] = useState('');
  const [formOpen, setFormOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [returningTarget, setReturningTarget] = useState<TrayCustody | null>(null);
  const [returnQtyInput, setReturnQtyInput] = useState('1');
  const [refundDepositCheck, setRefundDepositCheck] = useState(true);
  const [printingCustody, setPrintingCustody] = useState<TrayCustody | null>(null);

  // New Custody Form State
  const [customerId, setCustomerId] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [trayType, setTrayType] = useState<string>(TRAY_TYPE_PRESETS[0]);
  const [qtyOut, setQtyOut] = useState('2');
  const [depositAmount, setDepositAmount] = useState('0');
  const [issueDate, setIssueDate] = useState(todayIso);
  const [expectedReturnDate, setExpectedReturnDate] = useState(addDaysIso(todayIso, 3));
  const [notes, setNotes] = useState('');

  const summary = useMemo(
    () => summarizeTrayCustodies(trayCustodies, todayIso, dec),
    [trayCustodies, todayIso, dec]
  );

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return trayCustodies.filter((t) => {
      if (statusFilter === 'active') {
        if (t.status !== 'open' && t.status !== 'partial') return false;
      } else if (statusFilter !== 'ALL' && t.status !== statusFilter) {
        return false;
      }
      if (!q) return true;
      return `${t.custody_number} ${t.customer_name} ${t.customer_phone} ${t.tray_type}`
        .toLowerCase()
        .includes(q);
    });
  }, [trayCustodies, statusFilter, searchQuery]);

  const handleSaveNew = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      const saved = await saveTrayCustody({
        tenantId: tenant.id,
        branchId: branch.id,
        customer_id: customerId || null,
        customer_name: customerName,
        customer_phone: customerPhone,
        tray_type: trayType,
        qty_out: Number(qtyOut) || 1,
        deposit_amount: Number(depositAmount) || 0,
        issue_date: issueDate,
        expected_return_date: expectedReturnDate || null,
        notes,
        actor_name: staff?.name || 'الإدارة',
        decimals: dec,
      });
      setFormOpen(false);
      setPrintingCustody(saved);
      showToast(`🍽️ تم تسجيل سند عُهدة صواني ${saved.custody_number} للعميل «${saved.customer_name}»`, 'forest');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر تسجيل العُهدة', 'rose');
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmReturn = async (e: FormEvent) => {
    e.preventDefault();
    if (!returningTarget) return;
    const qtyDelta = Math.max(1, Math.floor(Number(returnQtyInput) || 0));
    const updated = await recordTrayReturn({
      custodyId: returningTarget.id,
      returnedQtyDelta: qtyDelta,
      refundDeposit: refundDepositCheck && returningTarget.deposit_amount > 0,
    });
    if (updated) {
      showToast(
        updated.status === 'returned'
          ? `✅ تم استلام جميع الصواني وإغلاق العُهدة ${updated.custody_number}`
          : `🌗 تم تسجيل إرجاع ${qtyDelta} — المتبقي بذمة العميل: ${updated.qty_out - updated.qty_returned}`,
        'forest'
      );
    }
    setReturningTarget(null);
  };

  return (
    <div className="space-y-4">
      <div className="bg-white rounded-2xl p-4 border border-gray-200 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg sm:text-xl font-extrabold text-gray-900">
            🍽️ متابعة عُهدة الصواني والحافظات عند العملاء
          </h1>
          <p className="text-xs text-gray-500">
            سجّل الصواني وحافظات التبريد وستاندات المناسبات المسلمة أمانة للمحلات والعملاء مع التأمين والتذكير عبر واتساب لمنع ضياعها
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => {
              if (filtered.length === 0) return;
              exportCsvFile(
                `عهدة-الصواني-${todayIso}.csv`,
                ['رقم السند', 'العميل', 'الجوال', 'النوع', 'المسلّم', 'المسترجع', 'المتبقي', 'التأمين', 'تاريخ الإرجاع', 'الحالة'],
                filtered.map((t) => [
                  t.custody_number,
                  t.customer_name,
                  t.customer_phone,
                  t.tray_type,
                  t.qty_out,
                  t.qty_returned,
                  t.qty_out - t.qty_returned,
                  formatAmountNumber(t.deposit_amount, tenant.currency_code),
                  t.expected_return_date || '',
                  TRAY_CUSTODY_STATUS_META[t.status].label,
                ])
              );
            }}
            className="btn btn-secondary btn-md"
          >
            ⬇️ تصدير إكسل
          </button>
          <button
            type="button"
            onClick={() => {
              setCustomerId('');
              setCustomerName('');
              setCustomerPhone('');
              setTrayType(TRAY_TYPE_PRESETS[0]);
              setQtyOut('2');
              setDepositAmount('0');
              setIssueDate(todayIso);
              setExpectedReturnDate(addDaysIso(todayIso, 3));
              setNotes('');
              setFormOpen(true);
            }}
            className="btn btn-primary btn-md"
          >
            ➕ تسليم صواني عُهدة
          </button>
        </div>
      </div>

      {/* KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
        <div className="bg-amber-50 rounded-2xl p-3.5 border border-amber-200">
          <span className="font-bold text-amber-900">إجمالي الصواني خارج المعمل</span>
          <p className="text-xl font-black text-amber-900 mt-1">{summary.totalTraysOut} قطعة</p>
          <span className="text-[10px] font-bold text-amber-800">في {summary.openRecordsCount} سند مفتوح</span>
        </div>
        <div className="bg-rose-50 rounded-2xl p-3.5 border border-rose-200">
          <span className="font-bold text-rose-900">عُهد متأخرة عن موعد الإرجاع</span>
          <p className="text-xl font-black text-rose-700 mt-1">{summary.overdueRecordsCount}</p>
        </div>
        <div className="bg-emerald-50 rounded-2xl p-3.5 border border-emerald-200">
          <span className="font-bold text-emerald-900">مبالغ التأمين المحتفظ بها</span>
          <p className="text-xl font-black text-emerald-700 mt-1">{fmt(summary.heldDepositsTotal)}</p>
        </div>
        <div className="bg-white rounded-2xl p-3.5 border border-gray-200">
          <span className="font-bold text-gray-500">إجمالي السندات المسجّلة</span>
          <p className="text-xl font-black text-gray-900 mt-1">{trayCustodies.length}</p>
        </div>
      </div>

      {/* Inline New Custody Form */}
      {formOpen && (
        <div className="bg-white rounded-2xl border-2 border-forest/30 p-5 space-y-4 shadow-sm">
          <div className="flex items-center justify-between border-b border-gray-100 pb-3">
            <h2 className="text-base font-extrabold text-gray-900">🍽️ تسجيل تسليم صواني / حافظات أمانة</h2>
            <button type="button" onClick={() => setFormOpen(false)} className="btn btn-secondary btn-sm">
              ← إغلاق
            </button>
          </div>
          <form onSubmit={handleSaveNew} className="space-y-3 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label htmlFor="tr-cust-sel" className="font-bold text-gray-700 block mb-1">
                  اختر من العملاء (اختياري):
                </label>
                <select
                  id="tr-cust-sel"
                  value={customerId}
                  onChange={(e) => {
                    const picked = customers.find((c) => c.id === e.target.value) || null;
                    setCustomerId(picked?.id || '');
                    if (picked) {
                      setCustomerName(picked.name);
                      setCustomerPhone(picked.phone || '');
                    }
                  }}
                  className="w-full h-9 px-2.5 bg-stoneBg border border-gray-200 rounded-xl font-bold"
                >
                  <option value="">— عميل مباشر / كتابة يدوية —</option>
                  {customers.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.customer_type === 'wholesale' ? '🏪 ' : '👤 '}
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="tr-cust-name" className="font-bold text-gray-700 block mb-1">
                  اسم العميل / المحل: *
                </label>
                <input
                  id="tr-cust-name"
                  type="text"
                  required
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                  placeholder="مثال: أم خالد / محلات قصر الضيافة"
                  className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-bold"
                />
              </div>
              <div>
                <label htmlFor="tr-cust-phone" className="font-bold text-gray-700 block mb-1">
                  رقم الجوال (للتذكير بالواتساب):
                </label>
                <input
                  id="tr-cust-phone"
                  type="tel"
                  dir="ltr"
                  value={customerPhone}
                  onChange={(e) => setCustomerPhone(e.target.value)}
                  placeholder="05XXXXXXXX"
                  className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-mono font-bold"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
              <div className="lg:col-span-2">
                <label htmlFor="tr-type" className="font-bold text-gray-700 block mb-1">
                  نوع الصينية / الحافظة: *
                </label>
                <input
                  id="tr-type"
                  type="text"
                  required
                  list="tray-type-presets"
                  value={trayType}
                  onChange={(e) => setTrayType(e.target.value)}
                  className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-bold"
                />
                <datalist id="tray-type-presets">
                  {TRAY_TYPE_PRESETS.map((p) => (
                    <option key={p} value={p} />
                  ))}
                </datalist>
              </div>
              <div>
                <label htmlFor="tr-qty" className="font-bold text-gray-700 block mb-1">
                  العدد المسلّم: *
                </label>
                <input
                  id="tr-qty"
                  type="number"
                  required
                  min="1"
                  dir="ltr"
                  value={qtyOut}
                  onChange={(e) => setQtyOut(e.target.value)}
                  className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-extrabold text-center text-forest"
                />
              </div>
              <div>
                <label htmlFor="tr-dep" className="font-bold text-gray-700 block mb-1">
                  التأمين ({tenant.currency_symbol}):
                </label>
                <input
                  id="tr-dep"
                  type="number"
                  min="0"
                  step="any"
                  dir="ltr"
                  value={depositAmount}
                  onChange={(e) => setDepositAmount(e.target.value)}
                  className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-bold text-center"
                />
              </div>
              <div>
                <label htmlFor="tr-exp-date" className="font-bold text-gray-700 block mb-1">
                  موعد الإرجاع المتوقع:
                </label>
                <input
                  id="tr-exp-date"
                  type="date"
                  value={expectedReturnDate}
                  onChange={(e) => setExpectedReturnDate(e.target.value)}
                  className="w-full h-9 px-2.5 bg-stoneBg border border-gray-200 rounded-xl font-bold"
                />
              </div>
            </div>

            <input
              type="text"
              aria-label="ملاحظات العهدة"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="ملاحظات (مثال: صينيتين ستيل مذهّب لحفل زواج)..."
              className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-bold"
            />

            <div className="flex items-center gap-2">
              <button type="submit" disabled={saving} className="btn btn-primary btn-md flex-1">
                {saving ? '⏳ جاري الحفظ...' : '✅ حفظ سند العُهدة وطباعة الإيصال'}
              </button>
              <button type="button" onClick={() => setFormOpen(false)} className="btn btn-ghost btn-md">
                إلغاء
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Inline Record Return Card */}
      {returningTarget && (
        <div className="bg-emerald-50 rounded-2xl border-2 border-emerald-300 p-4 space-y-3 text-xs">
          <div className="flex items-center justify-between">
            <h3 className="font-extrabold text-emerald-950">
              ↩️ تسجيل إرجاع صواني — {returningTarget.customer_name} ({returningTarget.custody_number})
            </h3>
            <button type="button" onClick={() => setReturningTarget(null)} className="btn btn-ghost btn-sm">
              إغلاق
            </button>
          </div>
          <form onSubmit={handleConfirmReturn} className="flex flex-wrap items-end gap-3">
            <div>
              <label htmlFor="tr-ret-qty" className="font-bold text-emerald-900 block mb-1">
                العدد المُسترجَع الآن (المتبقي: {returningTarget.qty_out - returningTarget.qty_returned}):
              </label>
              <input
                id="tr-ret-qty"
                type="number"
                min="1"
                max={returningTarget.qty_out - returningTarget.qty_returned}
                dir="ltr"
                value={returnQtyInput}
                onChange={(e) => setReturnQtyInput(e.target.value)}
                className="w-32 h-9 px-3 bg-white border border-emerald-300 rounded-xl font-extrabold text-center"
              />
            </div>
            {returningTarget.deposit_amount > 0 && !returningTarget.deposit_refunded && (
              <label className="flex items-center gap-2 font-bold text-emerald-950 h-9 cursor-pointer">
                <input
                  type="checkbox"
                  checked={refundDepositCheck}
                  onChange={(e) => setRefundDepositCheck(e.target.checked)}
                  className="w-4 h-4 accent-forest rounded"
                />
                <span>تم رد مبلغ التأمين ({fmt(returningTarget.deposit_amount)}) للعميل</span>
              </label>
            )}
            <button type="submit" className="btn btn-primary btn-md">
              ✅ تأكيد الاستلام
            </button>
          </form>
        </div>
      )}

      {/* Printable Custody Receipt */}
      {printingCustody && (
        <div className="bg-white rounded-2xl border-2 border-forest/30 p-5 space-y-3 shadow-sm">
          <div className="flex items-center justify-between border-b border-gray-100 pb-2">
            <h3 className="text-base font-extrabold text-gray-900">
              🖨️ إيصال تسليم عُهدة صواني {printingCustody.custody_number}
            </h3>
            <div className="flex gap-1.5">
              <button
                type="button"
                onClick={() => triggerElementPrint('tray-custody-print', 'print-thermal-80')}
                className="btn btn-primary btn-sm"
              >
                🧾 طباعة حرارية (80 مم)
              </button>
              <button
                type="button"
                onClick={() => triggerElementPrint('tray-custody-print', 'print-a4')}
                className="btn btn-secondary btn-sm"
              >
                🖨️ طباعة A4
              </button>
              <button type="button" onClick={() => setPrintingCustody(null)} className="btn btn-ghost btn-sm">
                إغلاق
              </button>
            </div>
          </div>
          <div id="tray-custody-print" className="p-4 border border-gray-200 rounded-xl space-y-2 text-xs" dir="rtl">
            <p className="text-base font-black text-forest">{tenant.name_ar}</p>
            <p className="font-extrabold">سند استلام عُهدة صواني / حافظات — #{printingCustody.custody_number}</p>
            <p>العميل: <strong>{printingCustody.customer_name}</strong> ({printingCustody.customer_phone || '—'})</p>
            <p>النوع والعدد: <strong>{printingCustody.tray_type} × {printingCustody.qty_out}</strong></p>
            <p>تاريخ التسليم: {printingCustody.issue_date} • موعد الإرجاع: <strong>{printingCustody.expected_return_date || '—'}</strong></p>
            {printingCustody.deposit_amount > 0 && (
              <p>مبلغ التأمين: <strong>{fmt(printingCustody.deposit_amount)}</strong> (يُسترد عند الإرجاع سليمة)</p>
            )}
            <p className="pt-4 border-t border-dashed border-gray-300 font-bold">
              توقيع المستلم: ___________________________
            </p>
          </div>
        </div>
      )}

      {/* Custody Table */}
      <div className="bg-white rounded-2xl border border-gray-200 overflow-hidden">
        <div className="p-4 border-b border-gray-100 flex flex-wrap items-center justify-between gap-2">
          <search className="flex-1 min-w-[200px] max-w-sm">
            <label htmlFor={searchId} className="visually-hidden">بحث في عُهدة الصواني</label>
            <input
              id={searchId}
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="ابحث باسم العميل أو رقم السند أو نوع الصينية..."
              className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl text-xs font-bold"
            />
          </search>
          <div className="flex flex-wrap gap-1.5 text-xs">
            {(
              [
                ['active', 'بذمة العملاء'],
                ['returned', 'تم الإرجاع'],
                ['lost', 'تالف / مفقود'],
                ['ALL', 'الكل'],
              ] as const
            ).map(([val, lbl]) => (
              <button
                key={val}
                type="button"
                onClick={() => setStatusFilter(val)}
                className={`px-3 py-1.5 rounded-xl font-extrabold border ${
                  statusFilter === val
                    ? 'bg-forest text-white border-forest'
                    : 'bg-stoneBg text-gray-700 border-gray-200 hover:bg-gray-100'
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-right border-collapse text-xs">
            <caption className="visually-hidden">جدول عُهدة الصواني والحافظات عند العملاء</caption>
            <thead>
              <tr className="bg-stoneBg text-gray-600 font-extrabold border-b border-gray-200">
                <th scope="col" className="py-3 px-4">رقم السند</th>
                <th scope="col" className="py-3 px-3">العميل / المحل</th>
                <th scope="col" className="py-3 px-3">النوع</th>
                <th scope="col" className="py-3 px-2.5 text-center">المتبقي / المسلّم</th>
                <th scope="col" className="py-3 px-2.5">التأمين</th>
                <th scope="col" className="py-3 px-2.5">الإرجاع المتوقع</th>
                <th scope="col" className="py-3 px-2.5 text-center">الحالة</th>
                <th scope="col" className="py-3 px-4 text-center">إجراءات</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-10 text-center text-gray-500 font-bold">
                    لا توجد عُهد صواني مطابقة حالياً.
                  </td>
                </tr>
              ) : (
                filtered.map((t) => {
                  const remaining = Math.max(0, t.qty_out - t.qty_returned);
                  const isOverdue = Boolean(
                    (t.status === 'open' || t.status === 'partial') &&
                      t.expected_return_date &&
                      t.expected_return_date < todayIso
                  );
                  return (
                    <tr key={t.id} className={isOverdue ? 'bg-rose-50/40' : 'hover:bg-stoneBg/50'}>
                      <th scope="row" className="py-3 px-4 font-mono font-extrabold text-forest text-right">
                        {t.custody_number}
                      </th>
                      <td className="py-3 px-3">
                        <div className="font-extrabold text-gray-900">{t.customer_name}</div>
                        <div className="text-[10px] font-mono text-gray-500">{t.customer_phone || '—'}</div>
                      </td>
                      <td className="py-3 px-3 font-bold text-gray-800">{t.tray_type}</td>
                      <td className="py-3 px-2.5 text-center font-black">
                        <span className={remaining > 0 ? 'text-amber-800' : 'text-emerald-700'}>
                          {remaining}
                        </span>{' '}
                        <span className="text-gray-400 font-normal">/ {t.qty_out}</span>
                      </td>
                      <td className="py-3 px-2.5 font-bold whitespace-nowrap">
                        {t.deposit_amount > 0 ? (
                          <span>
                            {fmt(t.deposit_amount)}
                            {t.deposit_refunded && (
                              <span className="block text-[10px] text-emerald-700">✓ تم الرد</span>
                            )}
                          </span>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td className="py-3 px-2.5 font-mono whitespace-nowrap">
                        <span className={isOverdue ? 'text-rose-700 font-extrabold' : 'text-gray-600'}>
                          {isOverdue ? `⚠️ ${t.expected_return_date}` : t.expected_return_date || '—'}
                        </span>
                      </td>
                      <td className="py-3 px-2.5 text-center whitespace-nowrap">
                        <span
                          className={`inline-block px-2 py-0.5 rounded-full border text-[10px] font-extrabold ${
                            TRAY_CUSTODY_STATUS_META[t.status].badgeClass
                          }`}
                        >
                          {TRAY_CUSTODY_STATUS_META[t.status].label}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-center whitespace-nowrap">
                        <div className="tbl-actions">
                          {(t.status === 'open' || t.status === 'partial') && (
                            <button
                              type="button"
                              onClick={() => {
                                setReturningTarget(t);
                                setReturnQtyInput(String(remaining));
                                setRefundDepositCheck(true);
                              }}
                              className="btn btn-primary btn-sm"
                            >
                              ↩️ استلام
                            </button>
                          )}
                          {t.customer_phone && (t.status === 'open' || t.status === 'partial') && (
                            <button
                              type="button"
                              onClick={async () => {
                                const text = buildTrayReminderWhatsAppText(t, tenant);
                                const res = await sendWhatsAppMessage({
                                  phone: t.customer_phone,
                                  text,
                                  tenant,
                                  allowFallbackToWaMe: true,
                                });
                                if (res.ok && res.via !== 'wa_me') {
                                  showToast(`💬 تم إرسال تذكير الصواني لـ ${t.customer_name}`, 'forest');
                                }
                              }}
                              className="btn btn-secondary btn-sm"
                              title="تذكير العميل بالواتساب"
                            >
                              💬
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setPrintingCustody(t)}
                            className="btn btn-soft btn-sm"
                            title="طباعة الإيصال"
                          >
                            🖨️
                          </button>
                          {canManage && (
                            <button
                              type="button"
                              onClick={() =>
                                openConfirm({
                                  title: 'حذف سند العُهدة',
                                  message: `هل تريد حذف السند ${t.custody_number}؟`,
                                  danger: true,
                                  onConfirm: async () => {
                                    await deleteTrayCustody(t.id, tenant.id);
                                    showToast(`🗑️ تم حذف السند ${t.custody_number}`, 'amber');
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
