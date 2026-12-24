import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Branch, Tenant } from '../../contracts/types';
import { getCardFeeConfig } from '../../services/cardFees';
import {
  changedSinceClosing,
  computeDailyClose,
  explainDifferences,
  findDaysNeedingAttention,
  listDayStatuses,
  type CheckLevel,
  type DailyCheck,
  type DailyCloseData,
  type DayStatus,
  type SnapshotKey,
} from '../../services/dailyClose';
import { closeDay, loadDailyCloseData, reopenDay } from '../../services/dailyClosingsRepo';
import {
  formatDateTime,
  openExternalLinkSafely,
  toLocalDateIso,
  triggerElementPrint,
} from '../../services/formatters';
import { formatMoney, getCurrencyInfo, roundMoney } from '../../services/mathEngine';
import { useUiStore } from '../../stores/uiStore';

interface DailyClosePanelProps {
  tenant: Tenant;
  branch: Branch;
  staffName: string;
  canClose: boolean;
  canReopen: boolean;
  /** New identity whenever shifts, sales, or money records change */
  refreshToken: object;
  onCloseShift: () => void;
}

const LEVEL: Record<CheckLevel, { mark: string; label: string; cls: string }> = {
  stop: { mark: '✕', label: 'يمنع القفل', cls: 'bg-rose-100 text-rose-800' },
  fix: { mark: '✕', label: 'خطأ', cls: 'bg-rose-100 text-rose-800' },
  review: { mark: '!', label: 'راجعه', cls: 'bg-amber-100 text-amber-900' },
  ok: { mark: '✓', label: 'سليم', cls: 'bg-emerald-100 text-emerald-800' },
};
const LEVEL_ORDER: CheckLevel[] = ['stop', 'fix', 'review', 'ok'];

const DAY_STATE: Record<DayStatus['state'], { label: string; cls: string }> = {
  matched: { label: 'مطابق', cls: 'bg-emerald-50 border-emerald-300 text-emerald-900' },
  difference: { label: 'مقفل بفرق', cls: 'bg-amber-50 border-amber-300 text-amber-950' },
  changed: { label: 'تغيّر بعد القفل', cls: 'bg-rose-50 border-rose-300 text-rose-900' },
  unclosed: { label: 'غير مقفل', cls: 'bg-white border-gray-300 text-gray-800' },
};

const SNAPSHOT_LABEL: Record<SnapshotKey, string> = {
  orders_count: 'عدد الفواتير',
  sales_total: 'المبيعات',
  returns_total: 'المرتجعات',
  cash_expected: 'النقد المتوقع',
  cash_counted: 'النقد المعدود',
  card_expected: 'الشبكة',
  transfers_total: 'التحويلات',
  credit_total: 'الآجل',
  collections_total: 'التحصيلات',
  expenses_total: 'المصروفات',
  suppliers_paid: 'سداد الموردين',
};

function dayLabel(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('ar-SA-u-ca-gregory-nu-latn', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  });
}

export function DailyClosePanel({
  tenant,
  branch,
  staffName,
  canClose,
  canReopen,
  refreshToken,
  onCloseShift,
}: DailyClosePanelProps) {
  const showToast = useUiStore((s) => s.showToast);
  const openConfirm = useUiStore((s) => s.openConfirm);
  const dec = getCurrencyInfo(tenant.currency_code).decimals;
  const fmt = (v: number) => formatMoney(v, tenant.currency_code, tenant.currency_symbol);
  // Keeps the sign attached to its number inside Arabic text
  const signed = (v: number) =>
    fmt(Math.abs(v)).replace(/[\d.,]*\d/, (n) => `\u2066${v > 0 ? '+' : v < 0 ? '−' : ''}${n}\u2069`);
  const todayIso = toLocalDateIso();

  const [data, setData] = useState<DailyCloseData | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [date, setDate] = useState<string | null>(null);
  const [terminal, setTerminal] = useState('');
  const [handedOver, setHandedOver] = useState('');
  const [note, setNote] = useState('');
  const [reopenReason, setReopenReason] = useState('');
  const [reopening, setReopening] = useState(false);
  const [busy, setBusy] = useState(false);

  const reload = useCallback(async () => {
    try {
      const next = await loadDailyCloseData(tenant.id);
      setData(next);
      setLoadError(false);
    } catch {
      setLoadError(true);
    }
  }, [tenant.id]);
  useEffect(() => {
    void reload();
  }, [reload, refreshToken]);

  // Start on today; right after midnight or before opening, start on the last day still waiting to be closed
  const autoPickedFor = useRef('');
  useEffect(() => {
    if (!data || autoPickedFor.current === branch.id) return;
    autoPickedFor.current = branch.id;
    const recent = listDayStatuses(data, branch.id, todayIso, 3, dec);
    const today = recent.find((d) => d.date === todayIso);
    setDate(today ? todayIso : recent.find((d) => d.state === 'unclosed')?.date ?? todayIso);
  }, [data, branch.id, todayIso, dec]);

  const activeDate = date ?? todayIso;
  useEffect(() => {
    setTerminal('');
    setHandedOver('');
    setNote('');
    setReopenReason('');
    setReopening(false);
  }, [activeDate, branch.id]);

  const close = useMemo(
    () => (data ? computeDailyClose(data, branch.id, activeDate, dec) : null),
    [data, branch.id, activeDate, dec]
  );
  const statuses = useMemo(
    () => (data ? listDayStatuses(data, branch.id, todayIso, 14, dec) : []),
    [data, branch.id, todayIso, dec]
  );
  const attention = useMemo(
    () => (data ? findDaysNeedingAttention(data, branch.id, todayIso, dec) : []),
    [data, branch.id, todayIso, dec]
  );

  if (loadError) {
    return (
      <p className="bg-rose-50 border border-rose-200 rounded-2xl p-4 text-sm font-bold text-rose-900">
        تعذرت قراءة بيانات اليوم من هذا الجهاز. أعد تحميل الصفحة.
      </p>
    );
  }
  if (!data || !close) {
    return (
      <p className="bg-white border border-gray-200 rounded-2xl p-6 text-center text-sm font-bold text-gray-600">
        جاري مراجعة حسابات اليوم...
      </p>
    );
  }

  const closing = data.closings.find(
    (c) => c.branch_id === branch.id && c.business_date === activeDate && c.status === 'closed'
  );
  const changes = closing ? changedSinceClosing(closing, close.snapshot, dec) : [];
  const terminalEntered = terminal.trim() !== '' && Number.isFinite(Number(terminal)) && Number(terminal) >= 0;
  const cardDiff = closing
    ? closing.card_difference
    : terminalEntered
      ? roundMoney(Number(terminal) - close.card.expected, dec)
      : null;
  const cashDiff = closing ? closing.cash_difference : close.cash.difference;
  const hints = closing ? [] : explainDifferences(data, close, cardDiff, dec);
  const handed = Number(handedOver) || 0;
  const handedInvalid = handed < 0 || handed > close.cash.counted;
  const needsNote =
    close.checks.some((c) => c.level === 'fix') ||
    close.cash.difference !== 0 ||
    (cardDiff !== null && cardDiff !== 0) ||
    close.checks.some((c) => c.level === 'review' && (c.amount ?? 0) > 0);
  const cardFree = close.card.expected === 0;
  const ready =
    canClose &&
    close.hasActivity &&
    !close.blocked &&
    activeDate <= todayIso &&
    (terminalEntered || (cardFree && terminal.trim() === '')) &&
    !handedInvalid &&
    (!needsNote || note.trim().length >= 3);
  const fee = getCardFeeConfig(tenant);
  const checks = [...close.checks].sort((a, b) => LEVEL_ORDER.indexOf(a.level) - LEVEL_ORDER.indexOf(b.level));
  const problems = checks.filter((c) => c.level !== 'ok');
  const passed = checks.filter((c) => c.level === 'ok');

  const move = (days: number) => {
    const [y, m, d] = activeDate.split('-').map(Number);
    const next = toLocalDateIso(new Date(y, m - 1, d + days));
    if (next <= todayIso) setDate(next);
  };

  const runClose = async () => {
    setBusy(true);
    try {
      const saved = await closeDay({
        tenantId: tenant.id,
        branchId: branch.id,
        date: activeDate,
        terminalCardTotal: Number(terminal) || 0,
        handedOver: handed,
        note,
        actorName: staffName,
        reviewed: close,
        decimals: dec,
      });
      showToast(saved.matched ? 'تم قفل اليوم، والحسابات مطابقة' : 'تم قفل اليوم مع تسجيل الفرق', saved.matched ? 'forest' : 'amber');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر قفل اليوم', 'rose');
    } finally {
      await reload();
      setBusy(false);
    }
  };

  const runReopen = async () => {
    if (!closing) return;
    setBusy(true);
    try {
      await reopenDay(closing, staffName, reopenReason);
      showToast('أُعيد فتح اليوم. راجعه واقفله من جديد', 'amber');
      setReopening(false);
      setReopenReason('');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر إعادة فتح اليوم', 'rose');
    } finally {
      await reload();
      setBusy(false);
    }
  };

  const shareWhatsApp = () => {
    if (!closing) return;
    const lines = [
      `*قفل يوم ${dayLabel(activeDate)}*`,
      `${tenant.name_ar} - ${branch.name}`,
      closing.matched ? '✅ الحسابات مطابقة' : '⚠️ مقفل بفرق',
      '',
      `المبيعات: ${fmt(closing.snapshot.sales_total)} (${closing.snapshot.orders_count} فاتورة)`,
      `النقد المعدود: ${fmt(closing.snapshot.cash_counted)}، الفرق: ${fmt(closing.cash_difference)}`,
      `الشبكة حسب الجهاز: ${fmt(closing.terminal_card_total)}، الفرق: ${fmt(closing.card_difference)}`,
      `الآجل: ${fmt(closing.snapshot.credit_total)}`,
      `سُلّم: ${fmt(closing.handed_over)}، والباقي في الدرج: ${fmt(closing.left_in_drawer)}`,
      ...(closing.note ? [`ملاحظة: ${closing.note}`] : []),
      `أقفله: ${closing.closed_by_name}`,
    ];
    openExternalLinkSafely(`https://wa.me/?text=${encodeURIComponent(lines.join('\n'))}`);
  };

  const row = (label: string, value: string, opts: { strong?: boolean; tone?: 'bad' | 'good' } = {}) => (
    <div className={`flex justify-between gap-3 py-1.5 ${opts.strong ? 'font-extrabold text-gray-900' : 'text-gray-700'}`}>
      <dt>{label}</dt>
      <dd
        className={`tabular-nums whitespace-nowrap font-extrabold ${
          opts.tone === 'bad' ? 'text-rose-700' : opts.tone === 'good' ? 'text-emerald-700' : 'text-gray-900'
        }`}
      >
        {value}
      </dd>
    </div>
  );
  const diffLine = (diff: number, short: string, over: string) => (
    <p
      className={`rounded-xl px-3 py-2 text-sm font-extrabold ${
        diff === 0 ? 'bg-emerald-50 text-emerald-800' : 'bg-rose-50 text-rose-800'
      }`}
    >
      {diff === 0 ? 'مطابق تمامًا' : `${diff < 0 ? short : over} ${fmt(Math.abs(diff))}`}
    </p>
  );
  const checkItem = (c: DailyCheck) => (
    <li key={c.key} className="py-2.5 flex items-start gap-2.5">
      <span className={`shrink-0 px-2 py-0.5 rounded-md text-[11px] font-extrabold ${LEVEL[c.level].cls}`}>
        <span aria-hidden="true">{LEVEL[c.level].mark} </span>
        {LEVEL[c.level].label}
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-bold text-gray-900">
          {c.title}
          {c.amount ? ` (${fmt(c.amount)})` : ''}
        </p>
        {c.refs && c.refs.length > 0 && (
          <p className="text-xs text-gray-600 break-words">
            {c.refs.slice(0, 8).join('، ')}
            {c.refs.length > 8 ? ` و${c.refs.length - 8} غيرها` : ''}
          </p>
        )}
      </div>
      {c.key === 'open-shift' && c.level === 'stop' && (
        <button type="button" onClick={onCloseShift} className="btn btn-primary btn-sm shrink-0 print:hidden">
          إغلاق الوردية
        </button>
      )}
    </li>
  );

  const card = 'bg-white rounded-2xl p-4 sm:p-5 border border-gray-200';

  return (
    <div id="printable-daily-close" className="space-y-4">
      {/* Day and verdict */}
      <section className={`${card} space-y-3`}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-extrabold text-gray-900">قفل {dayLabel(activeDate)}</h2>
            <p className="text-xs text-gray-600">
              {branch.name} • {close.sales.count} فاتورة بقيمة {fmt(close.sales.total)}
            </p>
          </div>
          <div className="flex items-center gap-1.5 print:hidden">
            <button type="button" onClick={() => move(-1)} className="btn btn-secondary btn-sm">
              اليوم السابق
            </button>
            <input
              type="date"
              aria-label="تاريخ اليوم"
              value={activeDate}
              max={todayIso}
              onChange={(e) => e.target.value && e.target.value <= todayIso && setDate(e.target.value)}
              className="h-9 px-2 bg-stoneBg border border-gray-200 rounded-xl text-xs font-bold"
            />
            <button
              type="button"
              onClick={() => move(1)}
              disabled={activeDate >= todayIso}
              className="btn btn-secondary btn-sm disabled:opacity-40"
            >
              التالي
            </button>
          </div>
        </div>

        {closing && (
          <div
            className={`rounded-xl border px-3.5 py-3 text-sm ${
              changes.length > 0
                ? 'bg-rose-50 border-rose-300 text-rose-900'
                : closing.matched
                  ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                  : 'bg-amber-50 border-amber-300 text-amber-950'
            }`}
          >
            <p className="font-extrabold">
              {changes.length > 0
                ? 'اليوم مقفل، لكن أرقامه تغيّرت بعد القفل'
                : closing.matched
                  ? 'اليوم مقفل والحسابات مطابقة'
                  : 'اليوم مقفل مع فرق مسجّل'}
            </p>
            <p className="text-xs mt-0.5">
              أقفله {closing.closed_by_name} في {formatDateTime(closing.closed_at)}
              {closing.note ? `. ملاحظته: ${closing.note}` : ''}
            </p>
            {changes.length > 0 && (
              <ul className="mt-2 text-xs font-bold space-y-0.5">
                {changes.map((c) => (
                  <li key={c.key}>
                    {SNAPSHOT_LABEL[c.key]}: كان {c.key === 'orders_count' ? c.before : fmt(c.before)}، والآن{' '}
                    {c.key === 'orders_count' ? c.after : fmt(c.after)}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {attention.some((d) => d.date !== activeDate) && (
          <div className="rounded-xl bg-amber-50 border border-amber-300 px-3.5 py-2.5 text-xs text-amber-950 print:hidden">
            <p className="font-extrabold">أيام تحتاج مراجعتك:</p>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {attention
                .filter((d) => d.date !== activeDate)
                .map((d) => (
                  <button key={d.date} type="button" onClick={() => setDate(d.date)} className="btn btn-secondary btn-sm">
                    {dayLabel(d.date)}: {DAY_STATE[d.state].label}
                  </button>
                ))}
            </div>
          </div>
        )}
      </section>

      {!close.hasActivity ? (
        <p className={`${card} text-center text-sm font-bold text-gray-700`}>لا توجد حركة في هذا اليوم، فلا يحتاج قفلًا.</p>
      ) : (
        <>
          {/* 1. Automatic review */}
          <section className={card}>
            <h3 className="text-base font-extrabold text-gray-900">
              1. مراجعة السجلات
              <span className={`mr-2 text-sm ${problems.length === 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                {problems.length === 0 ? 'كلها سليمة' : `${problems.length} نقطة تحتاج انتباهك`}
              </span>
            </h3>
            {problems.length > 0 && <ul className="mt-2 divide-y divide-gray-100">{problems.map(checkItem)}</ul>}
            {passed.length > 0 && (
              <details className="mt-2" open={problems.length === 0}>
                <summary className="cursor-pointer text-xs font-bold text-gray-700">
                  فحوصات سليمة ({passed.length})
                </summary>
                <ul className="divide-y divide-gray-100">{passed.map(checkItem)}</ul>
              </details>
            )}
          </section>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
            {/* 2. Cash */}
            <section className={`${card} space-y-3 text-sm`}>
              <h3 className="text-base font-extrabold text-gray-900">2. النقد</h3>
              <dl className="divide-y divide-gray-100">
                {row('عهدة بداية اليوم', fmt(close.cash.opening))}
                {row('مبيعات نقدية', signed(close.cash.sales))}
                {close.cash.collections > 0 && row('تحصيل ديون نقدًا', signed(close.cash.collections))}
                {close.cash.deposited > 0 && row('إيداع في الدرج', signed(close.cash.deposited))}
                {close.cash.refunds > 0 && row('مرتجعات نقدية', signed(-close.cash.refunds))}
                {close.cash.withdrawn > 0 && row('سحب من الدرج', signed(-close.cash.withdrawn))}
                {close.cash.betweenShifts !== 0 && row('خرج بين الورديات', signed(-close.cash.betweenShifts))}
                {!close.blocked && row('المفروض في الدرج', fmt(close.cash.expected), { strong: true })}
                {!close.blocked && row('المعدود عند إغلاق الوردية', fmt(close.cash.counted), { strong: true })}
              </dl>
              {close.blocked ? (
                <p className="rounded-xl px-3 py-2 bg-stoneBg text-xs font-bold text-gray-700">
                  المفروض في الدرج والنتيجة يظهران بعد إغلاق الوردية وعدّ النقد.
                </p>
              ) : (
                diffLine(cashDiff, 'عجز', 'زيادة')
              )}
              {close.shifts.length > 1 && (
                <ul className="text-xs text-gray-700 space-y-1">
                  {close.shifts.map((s) => (
                    <li key={s.shift.id} className="flex justify-between gap-2">
                      <span>
                        {s.shift.shift_number} • {s.shift.closed_by_name || s.shift.opened_by_name}
                      </span>
                      <span className="font-bold">
                        {s.difference === null ? 'مفتوحة' : s.difference === 0 ? 'مطابقة' : signed(s.difference)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {/* 3. Card */}
            <section className={`${card} space-y-3 text-sm`}>
              <h3 className="text-base font-extrabold text-gray-900">3. الشبكة</h3>
              {!closing && (
                <div>
                  <label htmlFor="terminal-total" className="block font-bold text-gray-800 mb-1">
                    إجمالي اليوم من تقرير جهاز الشبكة
                  </label>
                  <input
                    id="terminal-total"
                    type="number"
                    min="0"
                    step="any"
                    dir="ltr"
                    inputMode="decimal"
                    value={terminal}
                    disabled={!canClose}
                    onChange={(e) => setTerminal(e.target.value)}
                    className="w-full h-11 px-3 bg-stoneBg border border-gray-300 rounded-xl text-lg font-extrabold focus:outline-none focus:border-forest"
                  />
                  <p className="mt-1 text-xs text-gray-600">
                    اعمل موازنة على الجهاز واكتب الرقم المطبوع. رقم النظام يظهر بعدها حتى تكون المقارنة حقيقية.
                  </p>
                </div>
              )}
              {(closing || terminalEntered) && cardDiff !== null && (
                <>
                  <dl className="divide-y divide-gray-100">
                    {row('المسجّل في النظام', fmt(closing ? closing.snapshot.card_expected : close.card.expected), { strong: true })}
                    {closing && row('حسب جهاز الشبكة', fmt(closing.terminal_card_total), { strong: true })}
                    {close.card.refunds > 0 && row('منها مرتجعات شبكة', signed(-close.card.refunds))}
                    {fee &&
                      row(
                        `المتوقع وصوله للبنك بعد خصم ${roundMoney(fee.rate, 2)}%`,
                        fmt(
                          roundMoney(
                            (closing ? closing.terminal_card_total : Number(terminal)) * (1 - fee.rate / 100),
                            dec
                          )
                        )
                      )}
                  </dl>
                  {diffLine(cardDiff, 'ناقص على الجهاز', 'زائد على الجهاز')}
                </>
              )}
              {!closing && !terminalEntered && cardFree && (
                <p className="text-xs font-bold text-gray-700">لا توجد مبيعات شبكة مسجّلة. اترك الخانة فارغة لو الجهاز صفر.</p>
              )}
            </section>
          </div>

          {/* 4. Everything else */}
          <section className={`${card} text-sm`}>
            <h3 className="text-base font-extrabold text-gray-900 mb-2">4. باقي حركة اليوم</h3>
            <dl className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              {[
                ['بيع آجل', fmt(close.credit.total), `${close.credit.count} فاتورة`],
                ['تحويلات بنكية', fmt(close.transfers.total), close.transfers.count > 0 ? 'تأكد أنها وصلت البنك' : 'لا يوجد'],
                ...(close.apps.total > 0 ? [['مع تطبيقات التوصيل', fmt(close.apps.total), `${close.apps.count} طلب، ليست على جهاز الشبكة`]] : []),
                ['مصروفات اليوم', fmt(close.expensesTotal), ''],
                ['سداد موردين', fmt(close.suppliersPaid), ''],
              ].map(([label, value, sub]) => (
                <div key={label} className="bg-stoneBg rounded-xl p-3">
                  <dt className="text-xs font-bold text-gray-700">{label}</dt>
                  <dd className="mt-1 text-base font-extrabold text-gray-900 tabular-nums">{value}</dd>
                  {sub && <p className="text-[11px] text-gray-600">{sub}</p>}
                </div>
              ))}
            </dl>
          </section>

          {/* 5. Close */}
          {!closing ? (
            <section className={`${card} space-y-3 text-sm`}>
              <h3 className="text-base font-extrabold text-gray-900">5. القفل</h3>
              {hints.length > 0 && (
                <ul className="rounded-xl bg-amber-50 border border-amber-300 p-3 space-y-1 text-amber-950 font-bold">
                  {hints.map((h) => (
                    <li key={h}>{h}</li>
                  ))}
                </ul>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="handed-over" className="block font-bold text-gray-800 mb-1">
                    النقد المُسلّم للخزنة أو البنك أو المالك
                  </label>
                  <input
                    id="handed-over"
                    type="number"
                    min="0"
                    step="any"
                    dir="ltr"
                    inputMode="decimal"
                    placeholder="0"
                    value={handedOver}
                    disabled={!canClose || close.blocked}
                    onChange={(e) => setHandedOver(e.target.value)}
                    className="w-full h-11 px-3 bg-stoneBg border border-gray-300 rounded-xl font-extrabold focus:outline-none focus:border-forest"
                  />
                  <p className={`mt-1 text-xs ${handedInvalid ? 'font-bold text-rose-700' : 'text-gray-600'}`}>
                    {close.blocked
                      ? 'بعد إغلاق الوردية'
                      : handedInvalid
                        ? `لا يمكن أن يتجاوز المعدود ${fmt(close.cash.counted)}`
                        : `يبقى في الدرج لبداية الغد: ${fmt(roundMoney(close.cash.counted - handed, dec))}`}
                  </p>
                </div>
                <div>
                  <label htmlFor="close-note" className="block font-bold text-gray-800 mb-1">
                    {needsNote ? 'سبب الفرق أو الملاحظات (مطلوب)' : 'ملاحظة (اختياري)'}
                  </label>
                  <textarea
                    id="close-note"
                    rows={2}
                    value={note}
                    disabled={!canClose}
                    onChange={(e) => setNote(e.target.value)}
                    className="w-full px-3 py-2 bg-stoneBg border border-gray-300 rounded-xl font-bold focus:outline-none focus:border-forest"
                  />
                </div>
              </div>
              <button
                type="button"
                disabled={!ready || busy}
                onClick={() =>
                  openConfirm({
                    title: `قفل ${dayLabel(activeDate)}؟`,
                    message:
                      cashDiff === 0 && (cardDiff ?? 0) === 0 && close.recordsClean
                        ? 'الحسابات مطابقة. بعد القفل لا يمكن إضافة أو حذف مصروفات أو مشتريات أو تحصيلات بتاريخ هذا اليوم.'
                        : `سيُحفظ فرق النقد ${fmt(cashDiff)} وفرق الشبكة ${fmt(cardDiff ?? 0)} باسم ${staffName}. الأفضل تصحيح الخطأ أولًا إن كان معروفًا.`,
                    confirmLabel: 'قفل اليوم',
                    onConfirm: runClose,
                  })
                }
                className="btn btn-primary btn-lg w-full disabled:opacity-50"
              >
                {busy
                  ? 'جاري القفل...'
                  : close.blocked
                    ? 'أغلق الوردية أولًا'
                    : !terminalEntered && !cardFree
                      ? 'اكتب إجمالي جهاز الشبكة'
                      : needsNote && note.trim().length < 3
                        ? 'اكتب سبب الفرق'
                        : 'قفل اليوم'}
              </button>
              {!canClose && (
                <p className="text-xs font-bold text-gray-700">القفل متاح لمن لديه صلاحية إدارة الورديات.</p>
              )}
            </section>
          ) : (
            <section className={`${card} space-y-3 text-sm`}>
              <h3 className="text-base font-extrabold text-gray-900">5. تسليم النقد</h3>
              <dl className="divide-y divide-gray-100">
                {row('سُلّم للخزنة أو البنك أو المالك', fmt(closing.handed_over))}
                {row('باقٍ في الدرج لليوم التالي', fmt(closing.left_in_drawer))}
              </dl>
              <div className="flex flex-wrap gap-2 print:hidden">
                <button type="button" onClick={shareWhatsApp} className="btn btn-primary btn-md">
                  إرسال واتساب
                </button>
                <button
                  type="button"
                  onClick={() => triggerElementPrint('printable-daily-close', 'print-a4')}
                  className="btn btn-secondary btn-md"
                >
                  طباعة
                </button>
                {canReopen && !reopening && (
                  <button type="button" onClick={() => setReopening(true)} className="btn btn-ghost btn-md">
                    إعادة فتح اليوم
                  </button>
                )}
              </div>
              {reopening && (
                <div className="flex flex-wrap items-end gap-2 print:hidden">
                  <div className="flex-1 min-w-[200px]">
                    <label htmlFor="reopen-reason" className="block font-bold text-gray-800 mb-1">
                      سبب إعادة الفتح
                    </label>
                    <input
                      id="reopen-reason"
                      type="text"
                      value={reopenReason}
                      onChange={(e) => setReopenReason(e.target.value)}
                      className="w-full h-10 px-3 bg-stoneBg border border-gray-300 rounded-xl font-bold"
                    />
                  </div>
                  <button
                    type="button"
                    disabled={busy || reopenReason.trim().length < 3}
                    onClick={() => void runReopen()}
                    className="btn btn-danger btn-md disabled:opacity-50"
                  >
                    فتح اليوم
                  </button>
                  <button type="button" onClick={() => setReopening(false)} className="btn btn-ghost btn-md">
                    إلغاء
                  </button>
                </div>
              )}
              {closing.history.length > 1 && (
                <ul className="text-xs text-gray-700 space-y-1">
                  {closing.history.map((h) => (
                    <li key={`${h.at}-${h.action}`}>
                      {formatDateTime(h.at)}: {h.action === 'closed' ? 'أقفله' : 'أعاد فتحه'} {h.by}
                      {h.note ? ` (${h.note})` : ''}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}
        </>
      )}

      {/* Follow-up */}
      {statuses.length > 0 && (
        <section className={`${card} print:hidden`}>
          <h3 className="text-base font-extrabold text-gray-900">متابعة آخر 14 يومًا</h3>
          <ul className="mt-3 grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2">
            {statuses.map((d) => (
              <li key={d.date}>
                <button
                  type="button"
                  onClick={() => {
                    setDate(d.date);
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                  }}
                  aria-current={d.date === activeDate ? 'date' : undefined}
                  className={`w-full rounded-xl border p-2.5 text-right ${DAY_STATE[d.state].cls} ${
                    d.date === activeDate ? 'ring-2 ring-forest' : ''
                  }`}
                >
                  <span className="block text-xs font-extrabold">{dayLabel(d.date)}</span>
                  <span className="block text-xs font-bold mt-0.5">{DAY_STATE[d.state].label}</span>
                  <span className="block text-[11px] tabular-nums">{fmt(d.salesTotal)}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
