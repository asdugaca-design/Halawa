import { useEffect, useState, type FormEvent } from 'react';
import { Modal } from '../../components/ui';
import type { CardFeeConfig, Tenant } from '../../contracts/types';
import { db, writeWithOutbox } from '../../db/dexie';
import {
  FEE_VAT_RATE,
  getCardFeeConfig,
  MAX_FEE_RATE,
  rateFromContract,
  rateFromStatement,
} from '../../services/cardFees';
import { formatMoney, roundMoney } from '../../services/mathEngine';
import { useAuthStore } from '../../stores/authStore';
import { useUiStore } from '../../stores/uiStore';

interface CardFeesModalProps {
  open: boolean;
  onClose: () => void;
  tenant: Tenant;
}

const inputCls =
  'w-full h-10 px-3 bg-stoneBg border border-gray-200 rounded-xl text-sm font-extrabold focus:outline-none focus:border-forest';

export function CardFeesModal({ open, onClose, tenant }: CardFeesModalProps) {
  const showToast = useUiStore((s) => s.showToast);
  const reloadTenants = useAuthStore((s) => s.reloadPlanMatrixAndTenants);
  const fmt = (v: number) => formatMoney(v, tenant.currency_code, tenant.currency_symbol);

  const [source, setSource] = useState<CardFeeConfig['source']>('statement');
  const [cardSales, setCardSales] = useState('');
  const [received, setReceived] = useState('');
  const [mada, setMada] = useState('');
  const [credit, setCredit] = useState('');
  const [creditShare, setCreditShare] = useState('');
  const [addVat, setAddVat] = useState(true);
  const [saving, setSaving] = useState(false);
  const saved = getCardFeeConfig(tenant);

  useEffect(() => {
    if (!open) return;
    const cfg = getCardFeeConfig(tenant);
    setSource(cfg?.source ?? 'statement');
    setCardSales('');
    setReceived('');
    setMada(cfg?.mada != null ? String(cfg.mada) : '');
    setCredit(cfg?.credit != null ? String(cfg.credit) : '');
    setCreditShare(cfg?.creditShare != null ? String(cfg.creditShare) : '');
    setAddVat(cfg?.addVat ?? true);
    // Load once per opening; later tenant updates must not wipe what is being typed
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const contractFilled = mada.trim() !== '' || (credit.trim() !== '' && Number(creditShare) > 0);
  const statementFilled = cardSales.trim() !== '' && received.trim() !== '';
  const rate =
    source === 'statement'
      ? statementFilled
        ? rateFromStatement(Number(cardSales), Number(received))
        : null
      : contractFilled
        ? rateFromContract({
            mada: Number(mada),
            credit: Number(credit),
            creditShare: Number(creditShare),
            addVat,
          })
        : null;
  const valid = rate !== null && rate >= 0 && rate <= MAX_FEE_RATE;
  const fee = valid ? roundMoney(10 * rate, 2) : 0;

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!valid || saving) return;
    setSaving(true);
    try {
      const nowIso = new Date().toISOString();
      const fresh = (await db.tenants.get(tenant.id)) || tenant;
      const cardFees: CardFeeConfig = {
        rate,
        source,
        updated_at: nowIso,
        ...(source === 'contract'
          ? {
              mada: Number(mada) || 0,
              credit: Number(credit) || 0,
              creditShare: Number(creditShare) || 0,
              addVat,
            }
          : {}),
      };
      const zatca_config = { ...fresh.zatca_config, card_fees: cardFees };
      const updated: Tenant = { ...fresh, zatca_config, updated_at: nowIso };
      await writeWithOutbox({
        table: db.tenants,
        record: updated,
        tenantId: tenant.id,
        entityType: 'tenant',
        outboxPayload: { id: tenant.id, zatca_config, updated_at: nowIso },
      });
      if (useAuthStore.getState().activeTenant?.id === tenant.id) {
        useAuthStore.setState({ activeTenant: updated });
      }
      await reloadTenants();
      showToast('تم حفظ رسوم الشبكة وتحديث الأرباح', 'forest');
      onClose();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر حفظ رسوم الشبكة', 'rose');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="رسوم الشبكة (مدى والبنك)"
      subtitle="تُخصم من الربح ومن المبلغ المتوقع وصوله للبنك، في كل الفترات"
      maxWidthClass="max-w-md"
      busy={saving}
    >
      <form onSubmit={save} className="space-y-4 text-sm">
        <div className="segmented-group w-full grid grid-cols-2">
          {(
            [
              ['statement', 'من كشف البنك (الأدق)'],
              ['contract', 'أعرف النسب'],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              onClick={() => setSource(k)}
              className={`segmented-item ${source === k ? 'is-active' : ''}`}
            >
              {label}
            </button>
          ))}
        </div>

        {source === 'statement' ? (
          <div className="space-y-3">
            <p className="text-xs text-gray-700">
              اختر شهرًا مكتملًا، ثم اكتب الرقمين لنفس الفترة. النسبة الناتجة تشمل مدى والبطاقات والضريبة.
            </p>
            <div>
              <label htmlFor="fee-sales" className="block font-bold text-gray-800 mb-1">
                مبيعات الشبكة حسب الجهاز
              </label>
              <input id="fee-sales" type="number" min="0" step="any" dir="ltr" value={cardSales}
                onChange={(e) => setCardSales(e.target.value)} className={inputCls} />
            </div>
            <div>
              <label htmlFor="fee-received" className="block font-bold text-gray-800 mb-1">
                المبلغ الذي وصل حسابك
              </label>
              <input id="fee-received" type="number" min="0" step="any" dir="ltr" value={received}
                onChange={(e) => setReceived(e.target.value)} className={inputCls} />
            </div>
            {statementFilled && rate === null && (
              <p role="alert" className="text-xs font-bold text-rose-700">
                راجع الرقمين: المبلغ الواصل يجب أن يكون أقل من المبيعات، والفرق لا يتجاوز {MAX_FEE_RATE}%.
              </p>
            )}
          </div>
        ) : (
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="fee-mada" className="block font-bold text-gray-800 mb-1">نسبة مدى %</label>
                <input id="fee-mada" type="number" min="0" max={MAX_FEE_RATE} step="any" dir="ltr" placeholder="0.8"
                  value={mada} onChange={(e) => setMada(e.target.value)} className={inputCls} />
              </div>
              <div>
                <label htmlFor="fee-credit" className="block font-bold text-gray-800 mb-1">فيزا وماستركارد %</label>
                <input id="fee-credit" type="number" min="0" max={MAX_FEE_RATE} step="any" dir="ltr"
                  value={credit} onChange={(e) => setCredit(e.target.value)} className={inputCls} />
              </div>
            </div>
            <div>
              <label htmlFor="fee-share" className="block font-bold text-gray-800 mb-1">
                كم % من مبيعات الشبكة فيزا وماستركارد؟
              </label>
              <input id="fee-share" type="number" min="0" max="100" step="any" dir="ltr" placeholder="0"
                value={creditShare} onChange={(e) => setCreditShare(e.target.value)} className={inputCls} />
              {Number(credit) > 0 && !(Number(creditShare) > 0) && (
                <p className="mt-1 text-xs font-bold text-amber-800">
                  اكتب الحصة، وإلا لن تُحسب نسبة فيزا وماستركارد.
                </p>
              )}
            </div>
            <label className="flex items-center gap-2 font-bold text-gray-800">
              <input type="checkbox" checked={addVat} onChange={(e) => setAddVat(e.target.checked)} className="w-4 h-4" />
              أضف ضريبة {FEE_VAT_RATE}% على الرسوم
            </label>
            <p className="text-xs text-gray-600">النسب موجودة في عقد جهاز نقاط البيع. لا يُحسب حد أقصى لكل عملية.</p>
          </div>
        )}

        <div className="bg-stoneBg border border-gray-200 rounded-xl p-3" aria-live="polite">
          {valid ? (
            <p className="font-bold text-gray-900">
              النسبة الفعلية {roundMoney(rate, 2)}%. من كل {fmt(1000)} شبكة يُخصم {fmt(fee)} ويصلك {fmt(1000 - fee)}.
            </p>
          ) : (
            <p className="text-gray-700">
              {saved ? `النسبة المحفوظة الآن ${roundMoney(saved.rate, 2)}%.` : 'أكمل الأرقام لترى ما يُخصم منك.'}
            </p>
          )}
        </div>

        <button type="submit" disabled={!valid || saving} className="btn btn-primary btn-lg w-full disabled:opacity-50">
          {saving ? 'جاري الحفظ...' : 'حفظ'}
        </button>
      </form>
    </Modal>
  );
}
