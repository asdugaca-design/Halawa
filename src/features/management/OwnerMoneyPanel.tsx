import type { Table } from 'dexie';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import type { Tenant } from '../../contracts/types';
import { db } from '../../db/dexie';
import { findManualBankFees, getCardFeeConfig, withCardFees } from '../../services/cardFees';
import {
  computeCustomerBalanceSummary,
  shareCustomerStatementWhatsApp,
} from '../../services/creditLedger';
import { formatDateTime, toLocalDateIso } from '../../services/formatters';
import { formatMoney, getCurrencyInfo, roundMoney } from '../../services/mathEngine';
import { findDaysNeedingAttention, type DayStatus } from '../../services/dailyClose';
import { loadDailyCloseData } from '../../services/dailyClosingsRepo';
import {
  compareBranches,
  computeMoneyDecisions,
  computeMoneyPosition,
  computeProfitCashBridge,
  type BridgeKey,
  type MoneyDecision,
  type OwnerMoneyData,
} from '../../services/ownerMoney';
import { CardFeesModal } from './CardFeesModal';

interface OwnerMoneyPanelProps {
  tenant: Tenant;
  /** New identity whenever sales, purchases, or payments change, so figures reload */
  refreshToken: object;
  /** Records are still arriving; wait and read them once */
  busy: boolean;
  onEditProduct: (productId: string) => void;
}

interface BankEntry {
  amount: number;
  at: string;
}

const bankKey = (tenantId: string) => `halawa_owner_bank_v1:${tenantId}`;

function readBank(tenantId: string): BankEntry | null {
  try {
    const parsed = JSON.parse(localStorage.getItem(bankKey(tenantId)) || 'null') as BankEntry | null;
    return parsed && Number.isFinite(parsed.amount) ? parsed : null;
  } catch {
    return null;
  }
}

async function loadMoneyData(tenantId: string): Promise<OwnerMoneyData> {
  const mine = <T,>(table: Table<T, string>): Promise<T[]> =>
    table.where('tenant_id').equals(tenantId).toArray();
  const [
    branches, orders, creditNotes, customers, customerPayments, suppliers, purchases,
    expenses, wasteLogs, shifts, rawMaterials, products, productRecipes,
  ] = await Promise.all([
    mine(db.branches), mine(db.orders), mine(db.credit_notes), mine(db.customers),
    mine(db.customer_payments), mine(db.suppliers), mine(db.purchases), mine(db.expenses),
    mine(db.waste_logs), mine(db.shifts), mine(db.raw_materials), mine(db.products),
    mine(db.product_recipes),
  ]);
  return {
    branches, orders, creditNotes, customers, customerPayments, suppliers, purchases,
    expenses, wasteLogs, shifts, rawMaterials, products, productRecipes,
  };
}

const TONE_LABEL: Record<MoneyDecision['tone'], { text: string; cls: string }> = {
  now: { text: 'عاجل', cls: 'bg-rose-100 text-rose-800' },
  plan: { text: 'هذا الأسبوع', cls: 'bg-amber-100 text-amber-900' },
  review: { text: 'للمراجعة', cls: 'bg-blue-50 text-blue-900' },
};

export function OwnerMoneyPanel({ tenant, refreshToken, busy, onEditProduct }: OwnerMoneyPanelProps) {
  const dec = getCurrencyInfo(tenant.currency_code).decimals;
  const fmt = (v: number) => formatMoney(v, tenant.currency_code, tenant.currency_symbol);
  const todayIso = toLocalDateIso();

  const [records, setRecords] = useState<OwnerMoneyData | null>(null);
  const [feesOpen, setFeesOpen] = useState(false);
  const [openDays, setOpenDays] = useState<DayStatus[]>([]);
  const [loadError, setLoadError] = useState(false);
  const [month, setMonth] = useState<'current' | 'previous'>('current');
  const [showAll, setShowAll] = useState(false);
  const [bank, setBank] = useState<BankEntry | null>(() => readBank(tenant.id));
  const [bankDraft, setBankDraft] = useState('');
  const [bankEditing, setBankEditing] = useState(false);

  useEffect(() => {
    setBank(readBank(tenant.id));
    setBankEditing(false);
  }, [tenant.id]);

  useEffect(() => {
    if (busy) return;
    let cancelled = false;
    const read = () => loadMoneyData(tenant.id)
      .then((next) => {
        if (cancelled) return;
        setRecords(next);
        setLoadError(false);
        return loadDailyCloseData(tenant.id, next).then((daily) => {
          if (cancelled) return;
          setOpenDays(
            next.branches
              .filter((b) => b.active !== false)
              .flatMap((b) => findDaysNeedingAttention(daily, b.id, toLocalDateIso(), dec))
          );
        });
      })
      .catch(() => {
        if (!cancelled) setLoadError(true);
      });
    const timer = window.setTimeout(() => void read(), 120);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [tenant.id, refreshToken, busy, dec]);

  const feeConfig = getCardFeeConfig(tenant);
  const cardFeesSet = feeConfig !== null;
  const data = useMemo<OwnerMoneyData | null>(
    () =>
      records && {
        ...records,
        expenses: withCardFees(records.expenses, {
          tenant,
          orders: records.orders,
          customerPayments: records.customerPayments,
          decimals: dec,
        }),
      },
    [records, tenant, dec]
  );

  const monthKey = useMemo(() => {
    if (month === 'current') return todayIso.slice(0, 7);
    const [y, m] = todayIso.split('-').map(Number);
    return toLocalDateIso(new Date(y, m - 2, 1)).slice(0, 7);
  }, [month, todayIso]);
  const monthLabel = month === 'current' ? 'هذا الشهر' : 'الشهر الماضي';

  const position = useMemo(
    () =>
      data
        ? computeMoneyPosition(data, {
            todayIso,
            bank: bank?.amount ?? null,
            chargesVat: tenant.vat_mode !== 'none',
            dec,
          })
        : null,
    [data, todayIso, bank, tenant.vat_mode, dec]
  );
  const decisions = useMemo<MoneyDecision[]>(() => {
    if (!data || !position) return [];
    const list = computeMoneyDecisions(data, { todayIso, position, cardFeesSet, dec });
    if (openDays.length === 0) return list;
    const reminder: MoneyDecision = {
      kind: 'daysToClose',
      tone: 'now',
      amount: roundMoney(openDays.reduce((s, d) => s + d.salesTotal, 0), dec),
      unclosed: openDays.filter((d) => d.state === 'unclosed').length,
      changed: openDays.filter((d) => d.state === 'changed').length,
      dates: openDays.slice(0, 3).map((d) => d.date),
    };
    return [reminder, ...list];
  }, [data, position, todayIso, cardFeesSet, dec, openDays]);
  const inMonth = useMemo(() => (d: string) => d.slice(0, 7) === monthKey, [monthKey]);
  const bridge = useMemo(
    () => (data ? computeProfitCashBridge(data, inMonth, dec) : null),
    [data, inMonth, dec]
  );
  const branchRows = useMemo(
    () => (data ? compareBranches(data, inMonth, dec) : []),
    [data, inMonth, dec]
  );

  if (loadError) {
    return (
      <div className="bg-rose-50 border border-rose-200 rounded-2xl p-4 text-sm font-bold text-rose-900">
        تعذرت قراءة البيانات المحفوظة على هذا الجهاز. أعد تحميل الصفحة.
      </div>
    );
  }
  if (!data || !position || !bridge) {
    return (
      <div className="bg-white border border-gray-200 rounded-2xl p-6 text-center text-sm font-bold text-gray-600">
        جاري حساب أموالك...
      </div>
    );
  }

  const saveBank = () => {
    const amount = Number(bankDraft);
    if (bankDraft.trim() === '' || !Number.isFinite(amount)) return;
    const entry: BankEntry = { amount, at: new Date().toISOString() };
    try {
      localStorage.setItem(bankKey(tenant.id), JSON.stringify(entry));
    } catch {
      // Storage may be blocked; the figure still applies until the page closes
    }
    setBank(entry);
    setBankEditing(false);
  };

  // ---------- Headline ----------
  const biggestDrain = [...bridge.steps].sort((a, b) => a.effect - b.effect)[0];
  const drainText: Record<BridgeKey, string> = {
    newDebt: 'بيع بالآجل لم يُحصّل بعد',
    collections: '',
    vat: '',
    stock: 'دفعت للموردين أكثر من تكلفة ما بعته',
  };
  const vatEffect = bridge.steps.find((s) => s.key === 'vat')?.effect ?? 0;
  const profitWord = bridge.profit >= 0 ? 'ربحت' : 'خسرت';
  const cashWord = bridge.cash.net >= 0 ? 'زادت' : 'نقصت';

  const stepText = (key: BridgeKey, effect: number): { title: string; note: string } => {
    if (key === 'newDebt') {
      return { title: 'بعته بالآجل', note: 'محسوب في الربح، لكنه ما زال عند العملاء' };
    }
    if (key === 'collections') {
      return { title: 'حصّلته من ديون العملاء', note: 'مبيعاتها محسوبة في وقتها، والنقد وصل الآن' };
    }
    if (key === 'vat') {
      return { title: 'ضريبة حصّلتها من الزبائن', note: 'معك الآن، لكنها ليست من ربحك' };
    }
    return effect < 0
      ? { title: 'دفعته للموردين زيادة عن تكلفة ما بعته', note: 'تحوّل من نقد إلى بضاعة أو سداد لديون سابقة' }
      : { title: 'بعت بضاعة لم تدفع ثمنها هذا الشهر', note: 'من مخزون سابق أو مشتريات آجلة' };
  };

  // ---------- Decisions ----------
  const describe = (d: MoneyDecision): { title: string; detail: string; amountLabel: string } => {
    switch (d.kind) {
      case 'collect':
        return {
          title: `حصّل من ${d.party.name}`,
          detail:
            d.oldest === '60+'
              ? 'جزء منها متأخر أكثر من 60 يومًا. أوقف البيع الآجل له حتى يسدد.'
              : `متأخر ${d.oldest === '31-60' ? 'أكثر من شهر' : 'حتى 30 يومًا'} عن موعد السداد.`,
          amountLabel: 'تحصّله',
        };
      case 'paySuppliers': {
        const gap = d.amount - d.available;
        const have = d.bankKnown ? 'المتاح في الدرج والبنك' : 'المتاح في الدرج (البنك غير مُدخل)';
        return {
          title: d.overdue > 0 ? 'دفعات موردين متأخرة أو قريبة' : 'دفعات موردين خلال 7 أيام',
          detail: `${d.names.join('، ')}. ${have} ${fmt(d.available)}${
            gap > 0 ? `، وينقصك ${fmt(gap)}` : '، ويكفي للسداد'
          }.`,
          amountLabel: 'مطلوب منك',
        };
      }
      case 'sellingAtLoss':
        return {
          title: `${d.name} يُباع بخسارة`,
          detail: `تكلفته ${fmt(d.unitCost)}، ويدخل لك منه ${fmt(d.avgNet)} بعد الخصم والضريبة. بعت منه ${d.qty}.`,
          amountLabel: 'خسارة 30 يومًا',
        };
      case 'costRose':
        return {
          title: `تكلفة ${d.count === 1 ? 'صنف' : `${d.count} أصناف`} زادت ولم تُحدّث`,
          detail: `${d.names.join('، ')}. أسعار الخامات ارتفعت، فربحها الحقيقي أقل من الظاهر.`,
          amountLabel: 'فرق 30 يومًا',
        };
      case 'frozenStock':
        return {
          title: 'خامات أكثر من حاجتك لشهرين',
          detail: `${d.items
            .map((i) => `${i.name} (${fmt(i.value)}${i.unused ? '، بلا استخدام' : ''})`)
            .join('، ')}. أوقف شراءها حتى تنخفض.`,
          amountLabel: 'مال مجمّد',
        };
      case 'waste':
        return {
          title: `الهالك وصل ${d.pctOfSales}% من المبيعات`,
          detail: `أكبره ${d.topName} بقيمة ${fmt(d.topCost)}. قلّل إنتاجه أو كميته.`,
          amountLabel: 'خسارة 30 يومًا',
        };
      case 'discounts':
        return {
          title: `خصومات ${d.cashier} أعلى من زملائه`,
          detail: `${d.rate}% من مبيعاته، مقابل ${d.othersRate}% للباقين. راجع أسباب الخصم معه.`,
          amountLabel: 'خصومات 30 يومًا',
        };
      case 'drawerShort':
        return {
          title: `عجز في الصندوق مع ${d.person}`,
          detail: `في ${d.shifts === 1 ? 'وردية واحدة' : `${d.shifts} ورديات`}. راجع العدّ والمرتجعات أولًا.`,
          amountLabel: 'عجز 30 يومًا',
        };
      case 'drawerOut':
        return {
          title: 'نقد مسحوب من الدرج',
          detail: `${d.count === 1 ? 'سحب واحد، سببه' : `${d.count} سحوبات، أكبرها`}: ${d.topReason}. تأكد أنه مسجّل كمصروف أو سحب شخصي.`,
          amountLabel: 'خرج من الدرج',
        };
      case 'cardFeesUnset':
        return {
          title: 'أدخل نسبة خصم مدى والبنك',
          detail: 'مبيعات الشبكة محسوبة كاملة، فالربح والمبلغ المتوقع في البنك أعلى من الحقيقي.',
          amountLabel: 'مبيعات شبكة 30 يومًا',
        };
      case 'daysToClose':
        return {
          title:
            d.unclosed > 0
              ? `${d.unclosed === 1 ? 'يوم لم يُقفل' : `${d.unclosed} أيام لم تُقفل`}${d.changed > 0 ? `، و${d.changed} تغيّر بعد القفل` : ''}`
              : `${d.changed === 1 ? 'يوم تغيّرت أرقامه' : `${d.changed} أيام تغيّرت أرقامها`} بعد القفل`,
          detail: `${d.dates.join('، ')}. لم يُراجَع نقدها وشبكتها، فلا تعتمد على أرقامها بعد.`,
          amountLabel: 'مبيعات غير مؤكدة',
        };
      case 'missingCost':
        return {
          title: `${d.count === 1 ? 'صنف مبيع' : `${d.count} أصناف مبيعة`} بدون تكلفة`,
          detail: `${d.names.join('، ')}. أضف تكلفتها، لأن الربح الظاهر أعلى من الحقيقي.`,
          amountLabel: 'مبيعات متأثرة',
        };
    }
  };

  const actionFor = (d: MoneyDecision) => {
    const cls = 'btn btn-secondary btn-sm shrink-0';
    switch (d.kind) {
      case 'collect': {
        const customer = data.customers.find((c) => c.id === d.party.id);
        return customer ? (
          <button
            type="button"
            className="btn btn-primary btn-sm shrink-0"
            onClick={() =>
              shareCustomerStatementWhatsApp({
                tenant,
                customer,
                summary: computeCustomerBalanceSummary({
                  customer,
                  orders: data.orders,
                  creditNotes: data.creditNotes,
                  payments: data.customerPayments,
                  decimals: dec,
                }),
              })
            }
          >
            كشف حساب واتساب
          </button>
        ) : null;
      }
      case 'cardFeesUnset':
        return (
          <button type="button" className="btn btn-primary btn-sm shrink-0" onClick={() => setFeesOpen(true)}>
            إدخال النسبة
          </button>
        );
      case 'daysToClose':
        return <Link to="/shifts?tab=daily" className="btn btn-primary btn-sm shrink-0">قفل اليوم</Link>;
      case 'paySuppliers':
        return <Link to="/purchases?status=due" className={cls}>فواتير الموردين</Link>;
      case 'sellingAtLoss':
        return data.products.some((p) => p.id === d.productId) ? (
          <button type="button" className={cls} onClick={() => onEditProduct(d.productId)}>
            تعديل السعر
          </button>
        ) : null;
      case 'costRose':
      case 'missingCost':
        return <Link to="/saas-hub" className={cls}>الأصناف</Link>;
      case 'frozenStock':
      case 'waste':
        return <Link to="/kds" className={cls}>المخزون</Link>;
      case 'discounts':
        return <Link to="/invoices" className={cls}>الفواتير</Link>;
      case 'drawerShort':
      case 'drawerOut':
        return <Link to="/shifts" className={cls}>الورديات</Link>;
    }
  };

  const cashIn = roundMoney(
    bridge.cash.salesIn + bridge.cash.collectionsIn - bridge.cash.cardGross - bridge.cash.transfersIn,
    dec
  );
  const manualFees = feeConfig
    ? roundMoney(
        findManualBankFees(data.expenses.filter((e) => inMonth(e.expense_date))).reduce(
          (s, e) => s + (Number(e.amount) || 0),
          0
        ),
        dec
      )
    : 0;

  const visible = showAll ? decisions : decisions.slice(0, 5);
  const bankAgeDays = bank ? Math.floor((Date.now() - new Date(bank.at).getTime()) / 86_400_000) : 0;
  // Isolates the sign with its number so Arabic text around it cannot flip the sign to the other side
  const signedText = (v: number, showPlus = true) =>
    fmt(Math.abs(v)).replace(
      /[\d.,]*\d/,
      (n) => `\u2066${v > 0 && showPlus ? '+' : v < 0 ? '−' : ''}${n}\u2069`
    );
  const signed = (v: number) => <span className="tabular-nums whitespace-nowrap">{signedText(v)}</span>;

  return (
    <div className="space-y-5">
      {/* Headline */}
      <section className="bg-white rounded-2xl p-4 sm:p-5 border border-gray-200">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <h1 className="text-lg sm:text-2xl font-extrabold text-gray-900 leading-relaxed">
              {profitWord} <span className={bridge.profit >= 0 ? 'text-forest' : 'text-rose-700'}>{fmt(Math.abs(bridge.profit))}</span>{' '}
              {monthLabel}، وأموالك النقدية {cashWord}{' '}
              <span className={bridge.cash.net >= 0 ? 'text-forest' : 'text-rose-700'}>{fmt(Math.abs(bridge.cash.net))}</span>
            </h1>
            {bridge.cash.net < bridge.profit && biggestDrain.effect < 0 && drainText[biggestDrain.key] && (
              <p className="text-sm font-bold text-gray-600">
                السبب الأكبر للفرق: {drainText[biggestDrain.key]} ({fmt(Math.abs(biggestDrain.effect))}).
              </p>
            )}
            {bridge.cash.net > bridge.profit && vatEffect > 0 && (
              <p className="text-sm font-bold text-gray-600">
                الزيادة ليست كلها لك: منها {fmt(vatEffect)} ضريبة حصّلتها من الزبائن
                {position.payables > 0 ? `، وعليك ${fmt(position.payables)} للموردين` : ''}.
              </p>
            )}
          </div>
          <div className="segmented-group shrink-0">
            {(['current', 'previous'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setMonth(m)}
                className={`segmented-item ${month === m ? 'is-active' : ''}`}
              >
                {m === 'current' ? 'هذا الشهر' : 'الشهر الماضي'}
              </button>
            ))}
          </div>
        </div>
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Where the money is */}
        <section data-tour="money-where" className="lg:col-span-5 bg-white rounded-2xl p-4 sm:p-5 border border-gray-200 space-y-3 text-sm">
          <div>
            <h2 className="text-base font-extrabold text-gray-900">أين أموالك الآن</h2>
            <p className="text-xs text-gray-600">كل الفروع معًا</p>
          </div>

          <dl className="divide-y divide-gray-100">
            <div className="py-2.5 space-y-1">
              <div className="flex justify-between gap-3">
                <dt className="font-bold text-gray-800">في الدرج</dt>
                <dd className="font-extrabold tabular-nums">{fmt(position.drawerTotal)}</dd>
              </div>
              {position.drawers.map((d) => (
                <div key={d.branchId} className="flex justify-between gap-3 text-xs text-gray-600">
                  <span>
                    {d.branchName}:{' '}
                    {d.basis === 'live'
                      ? 'وردية مفتوحة، المتوقع'
                      : d.basis === 'counted'
                        ? `آخر عدّ ${d.at ? formatDateTime(d.at) : ''}`
                        : 'لا توجد ورديات'}
                  </span>
                  <span className="tabular-nums">{fmt(d.amount)}</span>
                </div>
              ))}
            </div>

            <div className="py-2.5 space-y-1.5">
              <div className="flex justify-between items-center gap-3">
                <dt className="font-bold text-gray-800">في البنك</dt>
                <dd>
                  {bankEditing ? (
                    <span className="flex items-center gap-1.5">
                      <input
                        type="number"
                        step="any"
                        dir="ltr"
                        autoFocus
                        aria-label="رصيد البنك الحالي"
                        value={bankDraft}
                        onChange={(e) => setBankDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') saveBank();
                          if (e.key === 'Escape') setBankEditing(false);
                        }}
                        className="w-32 h-9 px-2 bg-stoneBg border border-gray-200 rounded-lg font-extrabold"
                      />
                      <button type="button" onClick={saveBank} className="btn btn-primary btn-sm">
                        حفظ
                      </button>
                    </span>
                  ) : (
                    <span className="flex items-center gap-2">
                      {bank && <strong className="font-extrabold tabular-nums">{fmt(bank.amount)}</strong>}
                      <button
                        type="button"
                        onClick={() => {
                          setBankDraft(bank ? String(bank.amount) : '');
                          setBankEditing(true);
                        }}
                        className="btn btn-secondary btn-sm"
                      >
                        {bank ? 'تحديث' : 'أدخل الرصيد'}
                      </button>
                    </span>
                  )}
                </dd>
              </div>
              {bank && (
                <p className="text-xs text-gray-600">
                  الرصيد مُدخل {formatDateTime(bank.at)}، ومحفوظ على هذا الجهاز فقط.
                </p>
              )}
              {bank && bankAgeDays >= 7 && (
                <p className="text-xs font-bold text-amber-800">الرصيد قديم ({bankAgeDays} يومًا). حدّثه لتصح الأرقام.</p>
              )}
            </div>

            <div className="py-2.5 space-y-1">
              <div className="flex justify-between gap-3">
                <dt className="font-bold text-gray-800">عند العملاء (آجل)</dt>
                <dd className="font-extrabold tabular-nums">{fmt(position.receivables)}</dd>
              </div>
              {position.receivablesOverdue > 0 && (
                <p className="text-xs font-bold text-rose-700">منها متأخر: {fmt(position.receivablesOverdue)}</p>
              )}
            </div>

            <div className="py-2.5 flex justify-between gap-3">
              <dt className="font-bold text-gray-800">في المخزن (خامات بسعر التكلفة)</dt>
              <dd className="font-extrabold tabular-nums">{fmt(position.stock)}</dd>
            </div>

            <div className="py-2.5 space-y-1">
              <div className="flex justify-between gap-3">
                <dt className="font-bold text-gray-800">عليك للموردين</dt>
                <dd className="font-extrabold text-rose-700">{signed(-position.payables)}</dd>
              </div>
              {position.payablesOverdue > 0 && (
                <p className="text-xs font-bold text-rose-700">منها متأخر: {fmt(position.payablesOverdue)}</p>
              )}
            </div>

            {position.vatHeld > 0 && (
              <div className="py-2.5 space-y-1">
                <div className="flex justify-between gap-3">
                  <dt className="font-bold text-gray-800">ضريبة معك وليست لك</dt>
                  <dd className="font-extrabold text-rose-700">{signed(-position.vatHeld)}</dd>
                </div>
                <p className="text-xs text-gray-600">تقدير منذ بداية ربع السنة. راجعه مع محاسبك.</p>
              </div>
            )}

            <div className="pt-3 flex justify-between items-baseline gap-3">
              <dt className="font-extrabold text-gray-900">
                الصافي{position.bank === null ? ' بدون البنك' : ''}
              </dt>
              <dd
                className={`text-xl font-extrabold ${position.net >= 0 ? 'text-forest' : 'text-rose-700'}`}
              >
                <span className="tabular-nums whitespace-nowrap">{signedText(position.net, false)}</span>
              </dd>
            </div>
          </dl>

        </section>

        {/* Decisions */}
        <section className="lg:col-span-7 bg-white rounded-2xl p-4 sm:p-5 border border-gray-200 space-y-3">
          <div>
            <h2 className="text-base font-extrabold text-gray-900">قرارات تنتظرك</h2>
            <p className="text-xs text-gray-600">مرتبة حسب الاستعجال ثم المبلغ، من آخر 30 يومًا</p>
          </div>
          {decisions.length === 0 ? (
            <p className="py-6 text-center text-sm font-bold text-gray-700">
              لا يوجد ما يحتاج قرارًا الآن حسب البيانات المسجلة.
            </p>
          ) : (
            <ul className="divide-y divide-gray-100">
              {visible.map((d, i) => {
                const t = describe(d);
                return (
                  <li key={`${d.kind}-${i}`} className="py-3 flex flex-wrap sm:flex-nowrap items-center gap-3">
                    <div className="min-w-0 w-full sm:w-auto sm:flex-1 space-y-1">
                      <p className="text-sm font-extrabold text-gray-900">
                        <span
                          className={`ml-2 px-2 py-0.5 rounded-md text-[11px] font-extrabold ${TONE_LABEL[d.tone].cls}`}
                        >
                          {TONE_LABEL[d.tone].text}
                        </span>
                        {t.title}
                      </p>
                      <p className="text-xs text-gray-700 leading-relaxed">{t.detail}</p>
                    </div>
                    <div className="text-right sm:text-left shrink-0 ml-auto sm:ml-0">
                      <p className="text-base font-extrabold text-gray-900 tabular-nums">{fmt(d.amount)}</p>
                      <p className="text-[11px] text-gray-600">{t.amountLabel}</p>
                    </div>
                    {actionFor(d)}
                  </li>
                );
              })}
            </ul>
          )}
          {decisions.length > 5 && (
            <button type="button" onClick={() => setShowAll((v) => !v)} className="btn btn-ghost btn-sm w-full">
              {showAll ? 'عرض الأهم فقط' : `عرض الباقي (${decisions.length - 5})`}
            </button>
          )}
        </section>
      </div>

      {/* Cash vs card */}
      <section className="bg-white rounded-2xl p-4 sm:p-5 border border-gray-200 space-y-3 text-sm">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-extrabold text-gray-900">نقدي وشبكة ({monthLabel})</h2>
            <p className="text-xs text-gray-600">
              {feeConfig
                ? `رسوم مدى والبنك ${roundMoney(feeConfig.rate, 2)}% من كل عملية شبكة، ومخصومة من الربح`
                : 'لم تُدخل نسبة مدى والبنك بعد، فالأرقام قبل الخصم'}
            </p>
          </div>
          <button type="button" onClick={() => setFeesOpen(true)} className="btn btn-secondary btn-sm">
            {feeConfig ? 'تعديل النسبة' : 'إدخال النسبة'}
          </button>
        </div>
        <dl className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {[
            { label: 'مقبوض نقدًا', value: fmt(cashIn), cls: 'text-gray-900' },
            { label: 'مبيعات الشبكة', value: fmt(bridge.cash.cardGross), cls: 'text-gray-900' },
            {
              label: 'خصم مدى والبنك',
              value: feeConfig ? signedText(-bridge.cash.cardFees) : 'غير محدد',
              cls: 'text-rose-700',
            },
            { label: 'المتوقع في البنك', value: signedText(bridge.cash.bankIn, false), cls: 'text-forest' },
          ].map((x) => (
            <div key={x.label} className="bg-stoneBg rounded-xl p-3">
              <dt className="text-xs font-bold text-gray-700">{x.label}</dt>
              <dd className={`mt-1 text-base sm:text-lg font-extrabold tabular-nums ${x.cls}`}>{x.value}</dd>
            </div>
          ))}
        </dl>
        <p className="text-xs text-gray-600">
          المتوقع في البنك يشمل التحويلات، وبعد خصم الرسوم ومرتجعات الشبكة. قارنه بكشف الحساب: لو وصل أقل، راجع
          البنك. قد تتأخر مبيعات آخر يوم أو يومين.
        </p>
        {manualFees > 0 && (
          <p className="text-xs font-bold text-amber-950 bg-amber-50 border border-amber-300 rounded-xl p-2.5">
            سجّلت {monthLabel} مصروفات تشبه رسوم البنك بقيمة {fmt(manualFees)}. إن كانت نفس الرسوم فاحذفها من
            المصروفات حتى لا تُخصم مرتين.
          </p>
        )}
      </section>

      {/* Profit to cash */}
      <section className="bg-white rounded-2xl p-4 sm:p-5 border border-gray-200 space-y-3 text-sm">
        <div>
          <h2 className="text-base font-extrabold text-gray-900">لماذا الربح لا يساوي النقد؟ ({monthLabel})</h2>
          <p className="text-xs text-gray-600">من الربح المحاسبي إلى الفرق الفعلي في النقد والبنك</p>
        </div>
        <dl className="divide-y divide-gray-100">
          <div className="py-2.5 flex justify-between gap-3 font-extrabold">
            <dt>صافي الربح</dt>
            <dd>{signed(bridge.profit)}</dd>
          </div>
          {bridge.steps
            .filter((s) => s.effect !== 0)
            .map((s) => {
              const t = stepText(s.key, s.effect);
              return (
                <div key={s.key} className="py-2.5 flex justify-between items-start gap-3">
                  <dt>
                    <span className="font-bold text-gray-800">{t.title}</span>
                    <span className="block text-xs text-gray-600">{t.note}</span>
                  </dt>
                  <dd className={`font-extrabold shrink-0 ${s.effect < 0 ? 'text-rose-700' : 'text-forest'}`}>
                    {signed(s.effect)}
                  </dd>
                </div>
              );
            })}
          <div className="pt-3 flex justify-between gap-3 font-extrabold text-base">
            <dt>التغيّر الفعلي في النقد والبنك</dt>
            <dd className={bridge.cash.net >= 0 ? 'text-forest' : 'text-rose-700'}>{signed(bridge.cash.net)}</dd>
          </div>
        </dl>
        <p className="text-xs text-gray-600">
          لا يشمل السحب الشخصي أو الإيداع في الدرج ما لم يُسجل كمصروف أو بيع.
        </p>
      </section>

      {/* Branches */}
      {branchRows.length > 1 && (
        <section className="bg-white rounded-2xl border border-gray-200 overflow-hidden">
          <h2 className="p-4 sm:p-5 pb-2 text-base font-extrabold text-gray-900">
            أي فرع يكسب؟ ({monthLabel})
          </h2>
          <div className="overflow-x-auto">
            <table className="w-full text-right text-sm whitespace-nowrap">
              <thead>
                <tr className="bg-stoneBg text-xs text-gray-700 border-y border-gray-200">
                  <th className="py-2.5 px-4">الفرع</th>
                  <th className="py-2.5 px-4">الفواتير</th>
                  <th className="py-2.5 px-4">المبيعات بدون ضريبة</th>
                  <th className="py-2.5 px-4">صافي الربح</th>
                  <th className="py-2.5 px-4">الهامش</th>
                  <th className="py-2.5 px-4">الهالك</th>
                  <th className="py-2.5 px-4">عجز الصندوق</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 tabular-nums">
                {branchRows.map((b) => (
                  <tr key={b.id}>
                    <td className="py-2.5 px-4 font-extrabold text-gray-900">{b.name}</td>
                    <td className="py-2.5 px-4">{b.orders}</td>
                    <td className="py-2.5 px-4">{fmt(b.netSales)}</td>
                    <td className={`py-2.5 px-4 font-extrabold ${b.profit >= 0 ? 'text-forest' : 'text-rose-700'}`}>
                      {signed(b.profit)}
                    </td>
                    <td className="py-2.5 px-4" dir="ltr">{b.netSales > 0 ? `${b.marginPct}%` : '—'}</td>
                    <td className="py-2.5 px-4">{fmt(b.waste)}</td>
                    <td className="py-2.5 px-4">{fmt(b.shortage)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <CardFeesModal open={feesOpen} onClose={() => setFeesOpen(false)} tenant={tenant} />
    </div>
  );
}
