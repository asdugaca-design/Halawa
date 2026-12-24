import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Modal } from '../../components/ui';
import { CASH_DENOMINATIONS_BY_CURRENCY, type CurrencyCode } from '../../contracts/constants';
import type { Shift, ShiftSnapshot, TableTab } from '../../contracts/types';
import { formatMoney, getCurrencyInfo, roundMoney } from '../../services/mathEngine';
import { computeTableTabSubtotal } from '../../services/tableTabHelpers';
import { useUiStore } from '../../stores/uiStore';
import { useViewLevel } from '../../stores/viewLevel';

interface CloseShiftModalProps {
  open: boolean;
  onClose: () => void;
  shift: Shift | null;
  metrics: ShiftSnapshot | null;
  openTableTabs?: TableTab[];
  currencyCode: CurrencyCode;
  currencySymbol: string;
  onSubmit: (params: { actualCash: number; notes: string }) => Promise<boolean | void>;
}

export function CloseShiftModal({
  open,
  onClose,
  shift,
  metrics,
  openTableTabs = [],
  currencyCode,
  currencySymbol,
  onSubmit,
}: CloseShiftModalProps) {
  const [actualCash, setActualCash] = useState('');
  const { simple } = useViewLevel();
  // A beginner counts first, then sees the result. A professional sees both together.
  const [counted, setCounted] = useState(false);
  const [notes, setNotes] = useState('');
  const [showDenoms, setShowDenoms] = useState(false);
  const [denomCounts, setDenomCounts] = useState<Record<number, number>>({});
  const [coins, setCoins] = useState('');
  const [ackOpenTabs, setAckOpenTabs] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const wasOpenRef = useRef(false);

  const denoms = CASH_DENOMINATIONS_BY_CURRENCY[currencyCode] || [5, 10, 50, 100, 500];
  const dec = getCurrencyInfo(currencyCode).decimals;
  const varianceTolerance = Math.pow(10, -dec) / 2;

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      return;
    }
    if (wasOpenRef.current || !metrics) return;
    wasOpenRef.current = true;
    // Starts empty on purpose: a prefilled figure would report a match nobody counted
    setActualCash('');
    setNotes('');
    setShowDenoms(simple);
    setCounted(false);
    setDenomCounts({});
    setCoins('');
    setAckOpenTabs(false);
  }, [open, metrics, simple]);

  if (!shift || !metrics) return null;

  const fmt = (v: number) => formatMoney(v, currencyCode, currencySymbol);
  const rawActual = Number(actualCash);
  const isActualValid =
    actualCash.trim() !== '' &&
    Number.isFinite(rawActual) &&
    rawActual >= 0 &&
    rawActual <= 999_999_999;
  const actualNum = isActualValid ? roundMoney(rawActual, dec) : 0;
  const diff = roundMoney(actualNum - metrics.expected_cash, dec);
  const absZero = Math.abs(diff) < varianceTolerance;

  const showCount = !simple || !counted;
  const showResult = !simple || counted;

  const addUp = (counts: Record<number, number>, coinsText: string) => {
    const loose = Number(coinsText);
    const total = denoms.reduce((sum, d) => sum + d * (counts[d] || 0), 0) + (loose > 0 ? loose : 0);
    setActualCash(String(roundMoney(Math.min(999_999_999, total), dec)));
  };

  const handleDenomChange = (denom: number, countVal: number) => {
    const safeCount = Number.isFinite(countVal)
      ? Math.max(0, Math.min(1_000_000, Math.floor(countVal)))
      : 0;
    const next = { ...denomCounts, [denom]: safeCount };
    setDenomCounts(next);
    addUp(next, coins);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    if (!isActualValid) {
      useUiStore
        .getState()
        .showToast('⚠️ أدخل مبلغ جرد نقدي صحيحاً (من 0 حتى 999,999,999)', 'amber');
      return;
    }
    if (!showResult) {
      setCounted(true);
      return;
    }
    if (openTableTabs.length > 0 && !ackOpenTabs) {
      useUiStore
        .getState()
        .showToast('⚠️ يرجى تأكيد الإقرار بوجود طاولات مفتوحة قبل إغلاق الوردية', 'amber');
      return;
    }
    setSubmitting(true);
    try {
      const ok = await onSubmit({ actualCash: actualNum, notes: notes.trim() });
      if (ok !== false) {
        onClose();
      }
    } catch (err) {
      useUiStore
        .getState()
        .showToast(err instanceof Error ? err.message : 'تعذر إغلاق الوردية', 'rose');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={
        !simple
          ? '🔒 إغلاق الوردية وجرد الصندوق (Z-Report)'
          : counted
          ? '🔒 قفل الوردية: 2 من 2'
          : '🔒 قفل الوردية: 1 من 2'
      }
      maxWidthClass="max-w-lg"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        {!simple && (
          <p className="text-sm font-bold text-gray-800">
            عُدّ النقد في الدرج واكتب العدد الفعلي للوردية {shift.shift_number}. المبلغ المتوقع يظهر بعد الكتابة.
          </p>
        )}
        {simple && !counted && (
          <p className="text-sm font-bold text-gray-800">
            اكتب كم ورقة عندك من كل فئة وسنجمعها لك. أو اكتب المجموع مباشرة.
          </p>
        )}

        {showCount && (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <label htmlFor="close-shift-actual-input" className="text-xs font-extrabold text-gray-800">
              {simple ? 'مجموع الفلوس في الدرج' : 'المبلغ النقدي المعدود فعلياً في الدرج'} ({currencySymbol}) *
            </label>
            <button
              type="button"
              onClick={() => setShowDenoms((v) => !v)}
              className="btn btn-soft btn-sm"
            >
              🧮 عدّ الفئات النقدية
            </button>
          </div>
          <input
            id="close-shift-actual-input"
            type="number"
            required
            min="0"
            max="999999999"
            step="any"
            dir="ltr"
            value={actualCash}
            onChange={(e) => setActualCash(e.target.value)}
            className="w-full h-11 px-4 bg-white border-2 border-forest rounded-xl text-lg font-extrabold text-forest focus:outline-none"
          />

          {showDenoms && (
            <div className="bg-stoneBg rounded-2xl p-3 border border-gray-200 space-y-2">
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-extrabold text-gray-700">أدخل عدد الأوراق / العملات لكل فئة:</span>
                <button
                  type="button"
                  onClick={() => {
                    setDenomCounts({});
    setCoins('');
                    setActualCash('');
                  }}
                  className="text-rose-600 font-bold hover:underline"
                >
                  تصفير
                </button>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs">
                {denoms.map((d) => (
                  <label key={d} className="bg-white rounded-xl p-2 border border-gray-200 flex items-center justify-between gap-2">
                    <span className="font-extrabold text-gray-700">{d}</span>
                    <input name="close_shift_modal_number_1"
                      type="number"
                      min="0"
                      step="1"
                      dir="ltr"
                      value={denomCounts[d] || ''}
                      onChange={(e) => handleDenomChange(d, Number(e.target.value))}
                      placeholder="0"
                      className="w-16 h-8 px-2 bg-stoneBg border border-gray-200 rounded-lg text-center font-bold"
                    />
                  </label>
                ))}
                <label className="col-span-2 bg-white rounded-xl p-2 border border-gray-200 flex items-center justify-between gap-2">
                  <span className="font-extrabold text-gray-700">فكة ومعدن (المبلغ)</span>
                  <input
                    name="close_shift_coins"
                    type="number"
                    min="0"
                    step="any"
                    dir="ltr"
                    value={coins}
                    onChange={(e) => {
                      setCoins(e.target.value);
                      addUp(denomCounts, e.target.value);
                    }}
                    placeholder="0"
                    className="w-20 h-8 px-2 bg-stoneBg border border-gray-200 rounded-lg text-center font-bold"
                  />
                </label>
              </div>
            </div>
          )}
        </div>
        )}

        {showResult && isActualValid && (
          <>
            <div
              className={`rounded-2xl p-3.5 border text-center space-y-0.5 ${
                absZero
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                  : diff < 0
                  ? 'border-rose-300 bg-rose-50 text-rose-800'
                  : 'border-amber-300 bg-amber-50 text-amber-900'
              }`}
            >
              <p className="text-xs font-extrabold">
                {absZero
                  ? simple
                    ? '✅ ممتاز، الفلوس مضبوطة'
                    : '✅ الصندوق مطابق تماماً (بدون عجز أو زيادة)'
                  : diff < 0
                  ? simple
                    ? '⚠️ الدرج ناقص'
                    : '⚠️ يوجد عجز نقدي في الصندوق (Shortage)'
                  : simple
                  ? 'ℹ️ الدرج زايد'
                  : 'ℹ️ توجد زيادة نقدية في الصندوق (Surplus)'}
              </p>
              <p className="text-lg font-extrabold">
                {simple ? fmt(absZero ? actualNum : Math.abs(diff)) : absZero ? fmt(0) : diff > 0 ? `+${fmt(diff)}` : fmt(diff)}
              </p>
            </div>

            {simple && (
              <dl className="bg-stoneBg rounded-2xl p-4 border border-gray-200 space-y-2 text-sm">
                {(
                  [
                    ['كان في الدرج أول الوردية', metrics.opening_cash],
                    ['بعت نقدًا', metrics.cash_sales],
                    ['فلوس حطيتها في الدرج', metrics.total_cash_in],
                    ['عملاء سددوا دينًا نقدًا', metrics.credit_cash_collections || 0],
                    ['رجّعت للعملاء', -metrics.cash_refunds],
                    ['فلوس أخذتها من الدرج', -metrics.total_cash_out],
                  ] as const
                )
                  .filter(([, amount], i) => i < 2 || amount !== 0)
                  .map(([label, amount]) => (
                    <div key={label} className="flex justify-between gap-3">
                      <dt className="text-gray-700">{label}</dt>
                      <dd className="font-extrabold">{fmt(amount)}</dd>
                    </div>
                  ))}
                <div className="flex justify-between gap-3 pt-2 border-t border-gray-300 font-extrabold text-forest">
                  <dt>المفروض يكون في الدرج</dt>
                  <dd>{fmt(metrics.expected_cash)}</dd>
                </div>
                <div className="flex justify-between gap-3 font-extrabold text-gray-900">
                  <dt>أنت عدّيت</dt>
                  <dd>{fmt(actualNum)}</dd>
                </div>
              </dl>
            )}
            {simple && (
              <button type="button" onClick={() => setCounted(false)} className="btn btn-soft btn-md w-full">
                عدّ مرة ثانية
              </button>
            )}

            {!simple && (
            <div className="bg-stoneBg rounded-2xl p-4 border border-gray-200 space-y-2 text-xs">
              <div className="flex justify-between">
                <span className="text-gray-600">رقم الوردية:</span>
                <strong className="font-mono text-forest">{shift.shift_number}</strong>
              </div>
              <div className="flex justify-between">
                <span className="text-gray-600">العهدة الافتتاحية:</span>
                <strong>{fmt(metrics.opening_cash)}</strong>
              </div>
              <div className="flex justify-between text-emerald-700">
                <span>+ المبيعات النقدية ({metrics.orders_count} فاتورة بالوردية):</span>
                <strong>{fmt(metrics.cash_sales)}</strong>
              </div>
              <div className="flex justify-between text-emerald-700">
                <span>+ إيداعات نقدية إضافية:</span>
                <strong>{fmt(metrics.total_cash_in)}</strong>
              </div>
              {(metrics.credit_cash_collections || 0) > 0 && (
                <div className="flex justify-between text-emerald-700">
                  <span>+ تحصيلات آجل نقدية:</span>
                  <strong>{fmt(metrics.credit_cash_collections || 0)}</strong>
                </div>
              )}
              <div className="flex justify-between text-rose-700">
                <span>- المرتجعات النقدية:</span>
                <strong>{fmt(metrics.cash_refunds)}</strong>
              </div>
              <div className="flex justify-between text-rose-700">
                <span>- مسحوبات نقدية من الدرج:</span>
                <strong>{fmt(metrics.total_cash_out)}</strong>
              </div>
              <div className="flex justify-between text-sm font-extrabold text-forest pt-2 border-t border-gray-300">
                <span>النقد المتوقع داخل الصندوق:</span>
                <strong>{fmt(metrics.expected_cash)}</strong>
              </div>
              <div className="flex justify-between text-gray-600 pt-1">
                <span>صافي مبيعات الشبكة / مدى:</span>
                <strong>{fmt(roundMoney(metrics.card_sales - metrics.card_refunds, dec))}</strong>
              </div>
              {(metrics.app_sales || 0) > 0 && (
                <div className="flex justify-between text-gray-600">
                  <span>منها عن طريق تطبيقات التوصيل (ليست في جهاز الشبكة):</span>
                  <strong>{fmt(metrics.app_sales || 0)}</strong>
                </div>
              )}
              {(metrics.credit_sales || 0) > 0 && (
                <div className="flex justify-between text-amber-800">
                  <span>مبيعات آجل بالوردية (خارج الصندوق):</span>
                  <strong>{fmt(metrics.credit_sales || 0)}</strong>
                </div>
              )}
              {(metrics.credit_card_collections || 0) > 0 && (
                <div className="flex justify-between text-blue-700">
                  <span>تحصيلات آجل شبكة / تحويل:</span>
                  <strong>{fmt(metrics.credit_card_collections || 0)}</strong>
                </div>
              )}
            </div>
            )}
          </>
        )}

        {(!simple || (counted && !absZero)) && (
        <div>
          <label htmlFor="close-shift-notes-input" className="block text-xs font-bold text-gray-700 mb-1">
            {simple ? 'تعرف السبب؟ اكتبه هنا (اختياري)' : 'ملاحظات الإغلاق وتبرير الفروقات (اختياري)'}
          </label>
          <input
            id="close-shift-notes-input"
            type="text"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder={simple ? 'مثال: اشتريت أكياس بـ 10' : 'مثال: تم تسليم العهدة للإدارة...'}
            className="w-full h-10 px-3.5 bg-stoneBg border border-gray-200 rounded-xl text-xs focus:outline-none focus:border-forest focus:bg-white"
          />
        </div>
        )}

        {showResult && openTableTabs.length > 0 && (
          <div className="bg-amber-50 border border-amber-300 rounded-2xl p-3 space-y-2 text-xs">
            <div className="flex items-start justify-between gap-2">
              <p className="font-extrabold text-amber-950">
                ⚠️ تنبيه: توجد {openTableTabs.length} طاولة مفتوحة لم تُسدَّد بعد!
              </p>
              <span className="font-black text-amber-900 shrink-0">
                {fmt(
                  openTableTabs.reduce(
                    (sum, t) => sum + computeTableTabSubtotal(t.items || [], dec),
                    0
                  )
                )}
              </span>
            </div>
            <p className="text-[11px] font-bold text-amber-900">
              الطاولات المفتوحة:{' '}
              {openTableTabs
                .slice(0, 8)
                .map((t) => `طاولة ${t.table_number}`)
                .join(' • ')}
              {openTableTabs.length > 8 ? ` (+${openTableTabs.length - 8})` : ''}
            </p>
            <label className="flex items-center gap-2 pt-1 text-[11px] font-extrabold text-amber-950 cursor-pointer select-none">
              <input name="close_shift_modal_checkbox_2"
                type="checkbox"
                checked={ackOpenTabs}
                onChange={(e) => setAckOpenTabs(e.target.checked)}
                className="w-4 h-4 accent-forest rounded"
              />
              <span>أقر بوجود طاولات مفتوحة وستستمر للوردية التالية</span>
            </label>
          </div>
        )}

        <div className="flex items-center gap-2.5 pt-1">
          <button
            type="submit"
            disabled={submitting || (showResult && openTableTabs.length > 0 && !ackOpenTabs)}
            className="btn btn-primary btn-md flex-1 disabled:opacity-50"
          >
            {submitting
              ? '⏳ جاري الإغلاق...'
              : !simple
              ? '🔒 اعتماد الإغلاق وإصدار Z-Report'
              : counted
              ? '🔒 اقفل الوردية'
              : 'التالي'}
          </button>
          <button type="button" onClick={onClose} className="btn btn-ghost btn-md min-w-[90px]">
            إلغاء
          </button>
        </div>
      </form>
    </Modal>
  );
}
