import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { Tenant } from '../../contracts/types';
import {
  computeActivityAccounts,
  computeMenuCosts,
  computeWorkshopBoard,
  type AccountRow,
  type ActivityReport,
} from '../../services/activityAccounts';
import { DEFAULT_COST_LIMIT, getAppPrefs } from '../../services/appPrefs';
import { updateAppPrefs } from '../../services/appPrefsRepo';
import { withCardFees } from '../../services/cardFees';
import { toLocalDateIso } from '../../services/formatters';
import { formatMoney, getCurrencyInfo, roundMoney } from '../../services/mathEngine';
import { computeReceivablesAging } from '../../services/workshopAccounting';
import { useAuthStore } from '../../stores/authStore';
import { useCatalogStore } from '../../stores/catalogStore';
import { useFinanceStore } from '../../stores/financeStore';
import { useOpsStore } from '../../stores/opsStore';
import { useUiStore } from '../../stores/uiStore';
import { useViewLevel } from '../../stores/viewLevel';

type Period = 'today' | 'week' | 'month' | 'last';
const PERIODS: ReadonlyArray<[Period, string]> = [
  ['today', 'اليوم'],
  ['week', 'آخر 7 أيام'],
  ['month', 'هذا الشهر'],
  ['last', 'الشهر الماضي'],
];

function Tile({ label, value, note, tone = 'text-gray-900' }: { label: string; value: string; note?: string; tone?: string }) {
  return (
    <div className="rounded-2xl border border-gray-200 bg-white p-3.5 min-w-0">
      <p className="text-sm font-bold text-gray-600">{label}</p>
      <p className={`mt-1 text-xl sm:text-2xl font-extrabold break-words ${tone}`}>{value}</p>
      {note && <p className="mt-1 text-xs font-semibold text-gray-600">{note}</p>}
    </div>
  );
}

function Block({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <section className="rounded-2xl border border-gray-200 bg-white overflow-hidden">
      <header className="border-b border-gray-100 px-4 py-3">
        <h3 className="text-sm font-extrabold text-gray-900">{title}</h3>
        {note && <p className="mt-0.5 text-xs font-semibold text-gray-600">{note}</p>}
      </header>
      {children}
    </section>
  );
}

function Table({ head, rows }: { head: string[]; rows: Array<{ key: string; cells: ReactNode[] }> }) {
  const [all, setAll] = useState(false);
  const shown = all ? rows : rows.slice(0, 8);
  return (
    <>
      <div className="overflow-x-auto">
        <table className="w-full text-right text-sm">
          <thead>
            <tr className="bg-stoneBg text-xs font-extrabold text-gray-600">
              {head.map((h) => <th key={h} className="px-4 py-2.5 whitespace-nowrap">{h}</th>)}
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {shown.map((r) => (
              <tr key={r.key}>
                {r.cells.map((c, i) => (
                  <td key={head[i]} className={`px-4 py-2.5 ${i === 0 ? 'font-extrabold text-gray-900' : 'font-bold text-gray-700 whitespace-nowrap'}`}>{c}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.length > 8 && (
        <button type="button" onClick={() => setAll((v) => !v)} className="w-full border-t border-gray-100 py-2.5 text-xs font-extrabold text-forest">
          {all ? 'عرض أقل' : `عرض الكل (${rows.length})`}
        </button>
      )}
    </>
  );
}

export function ActivityAccountsPanel({ tenant, onEditProduct }: { tenant: Tenant; onEditProduct: (id: string) => void }) {
  const branchId = useAuthStore((s) => s.activeBranch?.id ?? null);
  const { products, productRecipes, rawMaterials, customers, categories, loadCatalog, loading: catalogBusy } = useCatalogStore();
  const { orders, creditNotes, loadOps, loading: opsBusy } = useOpsStore();
  const { expenses: recorded, wasteLogs, stocktakes, productionBatches, deliveryRoutes, customerPayments, loadFinance, loading: financeBusy } = useFinanceStore();
  const showToast = useUiStore((s) => s.showToast);
  const { simple } = useViewLevel();
  const [period, setPeriod] = useState<Period>('month');
  const [more, setMore] = useState(false);

  useEffect(() => {
    void loadCatalog(tenant.id, branchId);
    void loadOps(tenant.id, branchId);
    void loadFinance(tenant.id, branchId);
  }, [tenant.id, branchId, loadCatalog, loadOps, loadFinance]);

  const dec = getCurrencyInfo(tenant.currency_code).decimals;
  const fmt = (v: number) => formatMoney(v, tenant.currency_code, tenant.currency_symbol);
  const prefs = getAppPrefs(tenant);
  const limit = prefs.cost_limit ?? DEFAULT_COST_LIMIT;

  const inPeriod = useMemo(() => {
    const today = toLocalDateIso();
    const weekStart = toLocalDateIso(new Date(Date.now() - 6 * 86_400_000));
    const [y, m] = today.split('-').map(Number);
    const lastMonth = toLocalDateIso(new Date(y, m - 2, 1)).slice(0, 7);
    return (raw: string) => {
      const day = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : toLocalDateIso(new Date(raw));
      if (period === 'today') return day === today;
      if (period === 'week') return day >= weekStart && day <= today;
      return day.slice(0, 7) === (period === 'month' ? today.slice(0, 7) : lastMonth);
    };
  }, [period]);

  const data = useMemo(
    () => ({
      tenant,
      products,
      recipes: productRecipes,
      materials: rawMaterials,
      orders,
      creditNotes,
      expenses: withCardFees(recorded, { tenant, orders, customerPayments, branchId, decimals: dec }),
      wasteLogs,
      stocktakes,
    }),
    [tenant, products, productRecipes, rawMaterials, orders, creditNotes, recorded, customerPayments, branchId, dec, wasteLogs, stocktakes]
  );
  const accounts = useMemo(() => computeActivityAccounts(data, inPeriod, dec), [data, inPeriod, dec]);
  const hasWorkshop = accounts.reports.some((r) => r.accounts === 'workshop');
  const board = useMemo(
    () => (hasWorkshop ? computeWorkshopBoard({ ...data, batches: productionBatches, routes: deliveryRoutes }, inPeriod, dec) : null),
    [hasWorkshop, data, productionBatches, deliveryRoutes, inPeriod, dec]
  );
  const debts = useMemo(
    () => (hasWorkshop ? computeReceivablesAging({ customers, orders, creditNotes, payments: customerPayments, decimals: dec }) : null),
    [hasWorkshop, customers, orders, creditNotes, customerPayments, dec]
  );

  const busy = catalogBusy || opsBusy || financeBusy;
  const showDetails = !simple || more;
  const several = accounts.reports.length > 1;

  const saveLimit = async (text: string) => {
    const n = Math.round(Number(text));
    if (!(n >= 1 && n <= 100) || n === limit) return;
    try {
      await updateAppPrefs(tenant, (p) => ({ ...p, cost_limit: n }));
      showToast(`✅ سننبهك إذا زادت الخامات عن ${n}% من البيع`, 'forest');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر حفظ الحد', 'rose');
    }
  };

  const pct = (r: { costPct: number | null }) =>
    r.costPct === null ? '—' : (
      <span className={r.costPct > limit ? 'text-rose-700' : 'text-emerald-700'}>
        {r.costPct}% {r.costPct > limit && '⚠️ عالية'}
      </span>
    );
  const profitCell = (r: AccountRow) => (r.missingCost ? <span className="text-amber-800">التكلفة ناقصة</span> : <span className={r.profit < 0 ? 'text-rose-700' : ''}>{fmt(r.profit)}</span>);
  const each = (r: AccountRow) => (r.missingCost || r.qty <= 0 ? '—' : fmt(roundMoney(r.cost / r.qty, dec)));

  const details = (r: ActivityReport) => {
    const menu = computeMenuCosts(data, r.id, dec);
    const coffee = r.accounts === 'coffee';
    const channelled = r.channels.some((c) => c.name !== 'بدون تحديد');
    return (
      <div className="space-y-3">
        {r.accounts === 'workshop' && board && debts && (
          <>
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
              <Tile label="تكلفة الإنتاج" value={fmt(board.productionCost)} note={`${board.batches} دفعة إنتاج`} />
              <Tile label="نقص في الفرن" value={board.shrinkagePct === null ? '—' : `${board.shrinkagePct}%`} note={`المخطط ${board.planned} والناتج ${board.produced}`} />
              <Tile label="ديون لك عند المحلات" value={fmt(debts.totals.totalDue)} note={debts.totals.totalOverdue > 0 ? `منها متأخر ${fmt(debts.totals.totalOverdue)}` : 'لا يوجد متأخر'} tone={debts.totals.totalOverdue > 0 ? 'text-rose-700' : undefined} />
              <Tile label="نقد مع المناديب" value={fmt(board.courierCash)} note={board.openRoutes > 0 ? `${board.openRoutes} خط لم يُسلَّم نقده` : 'كله مُسلَّم'} />
            </div>
            <Block title="كم أنتجت وكم بعت؟" note="الباقي = المنتج ناقص المباع والهالك في نفس الفترة.">
              {board.rows.length === 0 ? (
                <p className="p-4 text-sm font-bold text-gray-600">لم تُسجَّل دفعات إنتاج في هذه الفترة. سجّلها من قسم الإنتاج لتظهر هنا.</p>
              ) : (
                <Table
                  head={['الصنف', 'أنتجت', 'بعت', 'هالك', 'الباقي']}
                  rows={board.rows.map((x) => ({
                    key: x.key,
                    cells: [x.name, `${x.produced} ${x.unit}`, x.sold, x.wasted, x.left < 0 ? <span className="text-rose-700">{x.left} ⚠️ بيع أكثر من الإنتاج المسجّل</span> : x.left],
                  }))}
                />
              )}
            </Block>
          </>
        )}

        {r.beans && (
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
            <Tile label="أكواب بالقهوة" value={String(r.beans.cups)} />
            <Tile label={`المتوقع من كل ${r.beans.unit}`} value={`${r.beans.expectedPerUnit} كوب`} note={r.beans.name} />
            <Tile
              label={`الفعلي من كل ${r.beans.unit}`}
              value={r.beans.actualPerUnit === null ? 'يحتاج جردًا' : `${r.beans.actualPerUnit} كوب`}
              note={r.beans.actualPerUnit === null ? 'الجرد يوضح الضائع من البن' : 'حسب آخر جرد في الفترة'}
              tone={r.beans.actualPerUnit !== null && r.beans.actualPerUnit < r.beans.expectedPerUnit ? 'text-rose-700' : undefined}
            />
            <Tile label="أكواب مجانية (الأختام)" value={String(r.free.qty)} note={`كلفتك ${fmt(r.free.cost)}`} />
          </div>
        )}

        {r.sizes.length > 0 && (
          <Block title={coffee ? 'كم يكلّفك الكوب من كل حجم؟' : 'كم ربحت من كل مقاس؟'}>
            <Table
              head={[coffee ? 'الحجم' : 'المقاس', 'العدد', 'بعت بـ', coffee ? 'تكلفة الكوب' : 'تكلفة الواحد', 'الخامات من البيع', 'الربح']}
              rows={r.sizes.map((s) => ({ key: s.key, cells: [s.name, s.qty, fmt(s.net), each(s), pct(s), profitCell(s)] }))}
            />
          </Block>
        )}

        {(r.combos || r.extras.qty > 0) && (
          <div className="grid grid-cols-2 gap-2.5">
            {r.combos && <Tile label={`ربح الكومبو (${r.combos.qty} وجبة)`} value={r.combos.missingCost ? 'التكلفة ناقصة' : fmt(r.combos.profit)} note={`بعت بـ ${fmt(r.combos.net)}`} />}
            {r.extras.qty > 0 && <Tile label="بيع الإضافات" value={fmt(r.extras.net)} note={`${r.extras.qty} إضافة`} />}
          </div>
        )}

        {channelled && (
          <Block title="كم ربحت من كل طريقة بيع؟" note="الربح هنا بعد الخامات وعمولة التطبيق.">
            <Table
              head={['نوع الطلب', 'الطلبات', 'بعت بـ', 'العمولة', 'الربح']}
              rows={r.channels.map((c) => ({ key: c.name, cells: [c.name, c.orders, fmt(c.net), c.fee > 0 ? fmt(c.fee) : '—', <span className={c.profit < 0 ? 'text-rose-700' : ''}>{fmt(c.profit)}</span>] }))}
            />
          </Block>
        )}

        {r.items.length > 0 && (
          <Block title="الأصناف من الأكثر ربحًا للأقل">
            <Table
              head={['الصنف', 'العدد', 'بعت بـ', 'تكلفة الواحد', 'الخامات من البيع', 'الربح']}
              rows={r.items.map((i) => ({ key: i.key, cells: [i.name, i.qty, fmt(i.net), each(i), pct(i), profitCell(i)] }))}
            />
          </Block>
        )}

        {menu.length > 0 && (
          <Block title="تكلفة كل صنف الآن" note={`بأسعار الخامات الحالية، والسعر بدون الضريبة. الأعلى تكلفة أولًا.`}>
            <Table
              head={['الصنف', 'السعر', 'التكلفة', 'الخامات من السعر', 'تعديل']}
              rows={menu.map((m) => ({
                key: m.key,
                cells: [
                  m.name,
                  fmt(m.price),
                  m.cost > 0 ? fmt(m.cost) : <span className="text-amber-800">التكلفة ناقصة</span>,
                  pct(m),
                  <button type="button" onClick={() => onEditProduct(m.productId)} className="btn btn-soft btn-sm">فتح الصنف</button>,
                ],
              }))}
            />
          </Block>
        )}

        {r.materials.length > 0 && (
          <Block
            title="الخامات: المتوقع استهلاكه والناقص"
            note={accounts.counted ? 'الناقص حسب الجرد المسجّل في الفترة.' : 'سجّل جردًا للمخزون ليظهر الناقص من كل خامة.'}
          >
            <Table
              head={['الخامة', 'المتوقع استهلاكه', 'الناقص', 'قيمته']}
              rows={r.materials.map((m) => ({
                key: m.id,
                cells: [
                  m.name,
                  `${m.expected} ${m.unit}`,
                  !accounts.counted ? '—' : m.missing > 0 ? <span className="text-rose-700">{m.missing} {m.unit}</span> : m.missing < 0 ? `زيادة ${-m.missing} ${m.unit}` : 'مضبوط',
                  m.missingValue > 0 ? fmt(m.missingValue) : '—',
                ],
              }))}
            />
          </Block>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="segmented-group">
          {PERIODS.map(([id, label]) => (
            <button key={id} type="button" aria-pressed={period === id} onClick={() => setPeriod(id)} className={`segmented-item ${period === id ? 'is-active' : ''}`}>
              {label}
            </button>
          ))}
        </div>
        <label className="flex items-center gap-2 text-sm font-bold text-gray-700">
          نبّهني إذا زادت الخامات عن
          <input
            key={limit}
            type="number"
            min={1}
            max={100}
            defaultValue={limit}
            onBlur={(e) => void saveLimit(e.target.value)}
            className="h-10 w-16 rounded-xl border border-gray-300 bg-white text-center font-extrabold"
          />
          % من البيع
        </label>
      </div>

      {busy && orders.length === 0 && <p className="text-sm font-bold text-gray-600">جاري حساب الأرقام...</p>}

      {accounts.unassigned && several && (
        <p className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-bold text-amber-900">
          يوجد بيع بـ {fmt(accounts.unassigned.net)} في أقسام لم تحدد نشاطها
          {accounts.unassigned.categoryIds.length > 0 && `: ${accounts.unassigned.categoryIds.map((id) => categories.find((c) => c.id === id)?.name_ar || 'قسم محذوف').join('، ')}`}.{' '}
          <Link to="/settings" className="underline">حدّد نشاط كل قسم</Link>
        </p>
      )}

      {accounts.reports.map((r) => {
        const known = r.items.filter((i) => !i.missingCost);
        const best = known[0];
        const worst = known.length > 1 ? known[known.length - 1] : undefined;
        const over = r.costPct !== null && r.costPct > limit;
        return (
          <section key={r.id} aria-label={`حسابات ${r.name}`} className="space-y-3">
            <h2 className="text-lg font-extrabold text-gray-900">{r.icon} حسابات {r.name}</h2>
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
              <Tile label="بعت بـ" value={fmt(r.net)} note="بدون الضريبة، بعد الخصم والمرتجع" />
              <Tile label="كلّفتك الخامات" value={fmt(r.cost)} />
              <Tile label="ربحت من البيع" value={fmt(r.profit)} note={r.appFees > 0 ? `بعد الخامات و${fmt(r.appFees)} عمولة تطبيقات` : 'بعد الخامات، وقبل المصروفات'} tone={r.profit < 0 ? 'text-rose-700' : 'text-forest'} />
              <Tile
                label={`من كل 100 ${tenant.currency_symbol} بيع`}
                value={r.costPct === null ? '—' : `${r.costPct} خامات`}
                note={r.costPct === null ? 'يظهر بعد أول بيع له تكلفة' : over ? `⚠️ أعلى من حدّك (${limit})` : `ضمن حدّك (${limit})`}
                tone={over ? 'text-rose-700' : undefined}
              />
            </div>
            {r.missingCostNames.length > 0 && (
              <p className="rounded-2xl border border-amber-200 bg-amber-50 p-3.5 text-sm font-bold text-amber-900">
                ⚠️ التكلفة ناقصة في {r.missingCostNames.length === 1 ? 'صنف' : `${r.missingCostNames.length} أصناف`}: {r.missingCostNames.slice(0, 4).join('، ')}. ربحك الحقيقي أقل من الظاهر حتى تكتبها.
              </p>
            )}
            {best && (
              <p className="text-sm font-bold text-gray-700">
                أكثر صنف ربحت منه: <strong className="text-gray-900">{best.name}</strong> ({fmt(best.profit)})
                {worst && <>، وأقلهم: <strong className="text-gray-900">{worst.name}</strong> ({fmt(worst.profit)})</>}.
              </p>
            )}
            {showDetails && details(r)}
          </section>
        );
      })}

      <section aria-label="الحساب النهائي" className="rounded-2xl border border-gray-200 bg-white p-4 space-y-2.5">
        <h2 className="text-base font-extrabold text-gray-900">الحساب النهائي {several && 'لكل الأنشطة'}</h2>
        <dl className="space-y-1.5 text-sm font-bold text-gray-700">
          {accounts.reports.map((r) => (
            <div key={r.id} className="flex justify-between gap-3"><dt>ربح بيع {r.name}</dt><dd>{fmt(r.profit)}</dd></div>
          ))}
          {accounts.unassigned && <div className="flex justify-between gap-3"><dt>ربح أقسام بدون نشاط</dt><dd>{fmt(accounts.unassigned.profit)}</dd></div>}
          <div className="flex justify-between gap-3"><dt>ناقص مصروفات المحل {several && '(مشتركة)'}</dt><dd>{fmt(accounts.sharedExpenses)}</dd></div>
          {accounts.waste > 0 && <div className="flex justify-between gap-3"><dt>ناقص الهالك</dt><dd>{fmt(accounts.waste)}</dd></div>}
          <div className="flex justify-between gap-3 border-t border-gray-200 pt-2 text-lg font-extrabold text-gray-900">
            <dt>{accounts.netProfit >= 0 ? 'صافي ربحك' : 'صافي خسارتك'}</dt>
            <dd className={accounts.netProfit < 0 ? 'text-rose-700' : 'text-forest'}>{fmt(Math.abs(accounts.netProfit))}</dd>
          </div>
        </dl>
      </section>

      {simple && (
        <button type="button" aria-expanded={more} onClick={() => setMore((v) => !v)} className="btn btn-secondary btn-lg w-full">
          {more ? 'إخفاء التفاصيل' : 'عرض التفاصيل: المقاسات والأصناف والخامات'}
        </button>
      )}
    </div>
  );
}
