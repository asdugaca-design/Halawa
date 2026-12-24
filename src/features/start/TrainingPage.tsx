import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { Order, OrderItem, Product } from '../../contracts/types';
import { computeShiftMetrics, formatMoney, getCurrencyInfo, getOrderReturnSummary, roundMoney } from '../../services/mathEngine';
import {
  addToPracticeCart,
  EMPTY_TRAINING,
  makePracticeReturn,
  makePracticeSale,
  PRACTICE_STEPS,
  practiceTotals,
  startPracticeShift,
  type TrainingState,
} from '../../services/training';
import { useAuthStore } from '../../stores/authStore';
import { useCatalogStore } from '../../stores/catalogStore';
import { CloseShiftModal } from '../shifts-returns-staff/CloseShiftModal';
import { OpenShiftModal } from '../shifts-returns-staff/OpenShiftModal';
import { ReturnModal } from '../shifts-returns-staff/ReturnModal';

const sample = (id: string, name_ar: string, emoji: string, price: number) =>
  ({ id, name_ar, name_en: '', emoji, price, cost: 0, available: true, image_url: '' }) as Product;
const SAMPLES = [
  sample('practice-1', 'كنافة', '🧁', 20),
  sample('practice-2', 'بسبوسة', '🍰', 15),
  sample('practice-3', 'قهوة', '☕', 10),
];

/** Practice with the real windows and real sums. Everything stays in this page and vanishes on leaving. */
export function TrainingPage() {
  const tenant = useAuthStore((s) => s.activeTenant);
  const branchId = useAuthStore((s) => s.activeBranch?.id ?? null);
  const staff = useAuthStore((s) => s.activeStaff);
  const products = useCatalogStore((s) => s.products);
  const loadedTenantId = useCatalogStore((s) => s.loadedTenantId);
  const loadCatalog = useCatalogStore((s) => s.loadCatalog);

  const [state, setState] = useState<TrainingState>(EMPTY_TRAINING);
  const [cart, setCart] = useState<OrderItem[]>([]);
  const [method, setMethod] = useState<'cash' | 'card'>('cash');
  const [message, setMessage] = useState('');
  const [opening, setOpening] = useState(false);
  const [closing, setClosing] = useState(false);
  const [returning, setReturning] = useState<Order | null>(null);

  useEffect(() => {
    if (tenant && loadedTenantId !== tenant.id) void loadCatalog(tenant.id, branchId);
  }, [tenant?.id, branchId, loadedTenantId, loadCatalog]);

  // The next person at this device starts their own practice
  useEffect(() => {
    setState(EMPTY_TRAINING);
    setCart([]);
    setMessage('');
    setOpening(false);
    setClosing(false);
    setReturning(null);
  }, [tenant?.id, staff?.id]);

  if (!tenant || !staff) return null;

  const { decimals: dec } = getCurrencyInfo(tenant.currency_code);
  const fmt = (v: number) => formatMoney(v, tenant.currency_code, tenant.currency_symbol);
  const own = products.filter((p) => p.available).slice(0, 12);
  const items = own.length > 0 ? own : SAMPLES;
  const total = practiceTotals(tenant, cart, dec).grandTotal;
  const current = PRACTICE_STEPS.findIndex((s) => !s.done(state));
  const finished = current === -1;
  const selling = Boolean(state.shift) && !state.closed;

  const sell = () => {
    if (!state.shift || cart.length === 0) return;
    const order = makePracticeSale({
      tenant,
      staff,
      shift: state.shift,
      cart,
      method,
      number: state.orders.length + 1,
      decimals: dec,
    });
    setState((s) => ({ ...s, orders: [order, ...s.orders] }));
    setCart([]);
    setMessage(
      method === 'cash'
        ? `✅ تم البيع. حط ${fmt(order.total)} في الدرج.`
        : `✅ تم البيع بالشبكة: ${fmt(order.total)}. الدرج لا يزيد.`
    );
  };
  const restart = () => {
    setState(EMPTY_TRAINING);
    setCart([]);
    setMessage('');
  };

  return (
    <div className="space-y-4 rounded-3xl border-4 border-dashed border-amber-400 bg-amber-50 p-3 sm:p-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-black text-amber-950">🎓 تدريب</h1>
          <p className="text-sm font-bold text-amber-900">جرّب براحتك. لا شيء هنا يُحفظ أو يدخل في حساباتك.</p>
        </div>
        <Link to="/pos" className="btn btn-secondary btn-md">
          خروج إلى البيع الحقيقي
        </Link>
      </header>

      <ol className="grid gap-2 sm:grid-cols-5">
        {PRACTICE_STEPS.map((s, i) => {
          const done = s.done(state);
          return (
            <li
              key={s.title}
              aria-current={i === current ? 'step' : undefined}
              className={`rounded-xl border px-3 py-2 text-sm font-extrabold ${
                done
                  ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                  : i === current
                  ? 'border-forest bg-white text-forest'
                  : 'border-amber-200 bg-amber-50 text-amber-900'
              }`}
            >
              {done ? '✓' : i + 1}. {s.title}
            </li>
          );
        })}
      </ol>

      <div role="status" className="rounded-2xl bg-white border border-amber-200 px-4 py-3 text-base font-extrabold text-gray-900">
        {message && <p>{message}</p>}
        <p className={message ? 'text-sm text-gray-700' : ''}>
          {finished
            ? '🎉 أحسنت، خلّصت التدريب. أنت جاهز للبيع.'
            : state.closed
            ? `بقي لك: ${PRACTICE_STEPS.filter((s) => !s.done(state)).map((s) => s.title).join('، ')}. أعد التدريب لتجرّبها.`
            : `الخطوة التالية: ${PRACTICE_STEPS[current].hint}`}
        </p>
      </div>

      {!selling ? (
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={state.closed ? restart : () => setOpening(true)} className="btn btn-primary btn-lg flex-1">
            {state.closed ? 'أعد التدريب من البداية' : '🟢 ابدأ الوردية'}
          </button>
          {state.closed && (
            <Link to="/pos" className="btn btn-secondary btn-lg flex-1">
              ابدأ البيع الحقيقي
            </Link>
          )}
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-3">
          <div className="lg:col-span-2 grid grid-cols-2 sm:grid-cols-3 gap-2.5 content-start">
            {items.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => {
                  setCart((c) => addToPracticeCart(c, p));
                  setMessage('');
                }}
                className="bg-white rounded-2xl border border-gray-200 hover:border-forest p-3 text-center space-y-1"
              >
                <span className="block h-16 text-5xl leading-[4rem] overflow-hidden rounded-xl">
                  {p.image_url ? (
                    <img src={p.image_url} alt="" loading="lazy" className="w-full h-full object-cover" />
                  ) : (
                    p.emoji || '🍽️'
                  )}
                </span>
                <span className="block text-sm font-extrabold text-gray-900">{p.name_ar}</span>
                <span className="block text-base font-extrabold text-forest">{fmt(p.price)}</span>
              </button>
            ))}
          </div>

          <div className="space-y-3">
            <section className="bg-white rounded-2xl border border-gray-200 p-4 space-y-3">
              <h2 className="font-extrabold text-gray-900">السلة</h2>
              {cart.length === 0 ? (
                <p className="text-sm text-gray-600">اضغط على أي صنف ليظهر هنا.</p>
              ) : (
                <ul className="space-y-2">
                  {cart.map((i) => (
                    <li key={i.cart_key} className="flex items-center justify-between gap-2 text-sm font-bold">
                      <span className="min-w-0 truncate">{i.name_ar} × {i.qty}</span>
                      <span className="flex items-center gap-2 shrink-0">
                        {fmt(roundMoney(i.unit_price * i.qty, dec))}
                        <button
                          type="button"
                          aria-label={`إزالة ${i.name_ar}`}
                          onClick={() => setCart((c) => c.filter((x) => x.cart_key !== i.cart_key))}
                          className="btn btn-danger btn-icon-sm"
                        >
                          ✕
                        </button>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              <div className="segmented-group" role="group" aria-label="طريقة الدفع">
                {(
                  [
                    ['cash', '💵 نقدي'],
                    ['card', '💳 شبكة'],
                  ] as const
                ).map(([m, label]) => (
                  <button
                    key={m}
                    type="button"
                    aria-pressed={method === m}
                    onClick={() => setMethod(m)}
                    className={`segmented-item flex-1 ${method === m ? 'is-active' : ''}`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <p className="flex justify-between text-lg font-black text-forest">
                <span>المطلوب</span>
                <span>{fmt(total)}</span>
              </p>
              <button type="button" disabled={cart.length === 0} onClick={sell} className="btn btn-primary btn-lg w-full">
                ✅ إتمام البيع
              </button>
            </section>

            {state.orders.length > 0 && (
              <section className="bg-white rounded-2xl border border-gray-200 p-4 space-y-2">
                <h2 className="font-extrabold text-gray-900">فواتير التدريب</h2>
                <ul className="space-y-2">
                  {state.orders.map((o) => (
                    <li key={o.id} className="flex items-center justify-between gap-2 text-sm font-bold">
                      <span>{o.invoice_number}: {fmt(o.total)}</span>
                      <button
                        type="button"
                        disabled={getOrderReturnSummary(o, state.returns, dec).isFullyReturned}
                        onClick={() => setReturning(o)}
                        className="btn btn-secondary btn-sm"
                      >
                        ↩️ رجّع
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            <button type="button" onClick={() => setClosing(true)} className="btn btn-danger btn-md w-full">
              🔒 اقفل الوردية
            </button>
          </div>
        </div>
      )}

      <OpenShiftModal
        open={opening}
        onClose={() => setOpening(false)}
        staffName={staff.name}
        currencyCode={tenant.currency_code}
        currencySymbol={tenant.currency_symbol}
        onSubmit={async ({ openingCash }) => {
          setState({ ...EMPTY_TRAINING, shift: startPracticeShift(tenant, staff, openingCash) });
          setMessage('✅ بدأت الوردية.');
          return true;
        }}
      />
      <ReturnModal
        open={Boolean(returning)}
        onClose={() => setReturning(null)}
        order={returning}
        creditNotes={state.returns}
        tenant={tenant}
        onSubmit={async ({ order, draftItems, refundMethod, reason }) => {
          const note = makePracticeReturn({ order, draftItems, refundMethod, reason, previous: state.returns, decimals: dec });
          setState((s) => ({ ...s, returns: [note, ...s.returns] }));
          setMessage(
            refundMethod === 'cash'
              ? `✅ تم المرتجع. أعطِ العميل ${fmt(note.total)} من الدرج.`
              : `✅ تم المرتجع على بطاقة العميل: ${fmt(note.total)}.`
          );
          return true;
        }}
      />
      <CloseShiftModal
        open={closing}
        onClose={() => setClosing(false)}
        shift={state.shift}
        metrics={state.shift ? computeShiftMetrics(state.shift, state.orders, state.returns, dec) : null}
        openTableTabs={[]}
        currencyCode={tenant.currency_code}
        currencySymbol={tenant.currency_symbol}
        onSubmit={async () => {
          setState((s) => ({ ...s, closed: true }));
          setMessage('✅ قفلت الوردية.');
          return true;
        }}
      />
    </div>
  );
}

export default TrainingPage;
