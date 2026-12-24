import { useEffect, useState, type FormEvent } from 'react';
import { Modal } from '../../components/ui';
import type { CurrencyCode } from '../../contracts/constants';
import { getCurrencyInfo, roundMoney } from '../../services/mathEngine';
import { useUiStore } from '../../stores/uiStore';
import { useWords } from '../../stores/viewLevel';
import { SupervisorPinModal } from '../auth/SupervisorPinModal';

interface CashMovementModalProps {
  open: boolean;
  onClose: () => void;
  currencyCode?: CurrencyCode;
  currencySymbol: string;
  requireSupervisorOnCashOut: boolean;
  onSubmit: (params: {
    type: 'in' | 'out';
    amount: number;
    reason: string;
    approvedBy?: string;
  }) => Promise<boolean | void>;
}

export function CashMovementModal({
  open,
  onClose,
  currencyCode = 'SAR',
  currencySymbol,
  requireSupervisorOnCashOut,
  onSubmit,
}: CashMovementModalProps) {
  const w = useWords();
  const [type, setType] = useState<'in' | 'out'>('in');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [pinOpen, setPinOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const dec = getCurrencyInfo(currencyCode).decimals;
  const minCurrencyStep = dec === 0 ? 1 : Number((1 / Math.pow(10, dec)).toFixed(dec));
  const amountPlaceholder = dec === 0 ? '0' : (0).toFixed(dec);

  useEffect(() => {
    if (!open) {
      setAmount('');
      setReason('');
      setType('in');
      setPinOpen(false);
    }
  }, [open]);

  const parseValidMovement = (): { numAmt: number; cleanReason: string } | null => {
    const rawAmt = Number(amount);
    if (!Number.isFinite(rawAmt) || rawAmt <= 0 || rawAmt > 999_999_999) {
      useUiStore
        .getState()
        .showToast('⚠️ أدخل مبلغاً صحيحاً أكبر من صفر (بحد أقصى 999,999,999)', 'amber');
      return null;
    }
    const numAmt = roundMoney(rawAmt, dec);
    if (numAmt < minCurrencyStep) {
      useUiStore
        .getState()
        .showToast(`⚠️ الحد الأدنى للحركة هو ${minCurrencyStep} ${currencySymbol}`, 'amber');
      return null;
    }
    const cleanReason = reason.trim();
    if (!cleanReason) {
      useUiStore.getState().showToast('⚠️ يرجى إدخال سبب/بيان الحركة النقدية', 'amber');
      return null;
    }
    return { numAmt, cleanReason };
  };

  const performSave = async (approvedBy?: string) => {
    if (submitting) return;
    const validated = parseValidMovement();
    if (!validated) return;
    setSubmitting(true);
    try {
      const ok = await onSubmit({
        type,
        amount: validated.numAmt,
        reason: validated.cleanReason,
        approvedBy,
      });
      if (ok !== false) {
        setAmount('');
        setReason('');
        setType('in');
        onClose();
      }
    } catch (err) {
      useUiStore
        .getState()
        .showToast(err instanceof Error ? err.message : 'تعذر تسجيل حركة الصندوق', 'rose');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    const validated = parseValidMovement();
    if (!validated) return;
    if (type === 'out' && requireSupervisorOnCashOut) {
      setPinOpen(true);
      return;
    }
    await performSave();
  };

  return (
    <>
      <Modal
        open={open}
        onClose={onClose}
        title={`💵 ${w('cashMoveTitle')}`}
        maxWidthClass="max-w-md"
      >
        <form onSubmit={handleSubmit} className="space-y-3.5">
          <div>
            <label htmlFor="cm-type-select" className="block text-xs font-bold text-gray-700 mb-1">
              نوع الحركة *
            </label>
            <select
              id="cm-type-select"
              value={type}
              onChange={(e) => setType(e.target.value as 'in' | 'out')}
              className="w-full h-10 px-3.5 bg-stoneBg border border-gray-200 rounded-xl text-xs font-extrabold focus:outline-none focus:border-forest"
            >
              <option value="in">➕ {w('cashIn')}</option>
              <option value="out">➖ {w('cashOut')}</option>
            </select>
          </div>

          {type === 'out' && requireSupervisorOnCashOut && (
            <div className="bg-amber-50 border border-amber-200 rounded-xl p-2.5 text-[11px] font-bold text-amber-900">
              🛡️ يتطلب سحب النقد من الدرج موافقة رمز PIN للمشرف أو المالك.
            </div>
          )}

          <div>
            <label htmlFor="cm-amount-input" className="block text-xs font-bold text-gray-700 mb-1">
              المبلغ ({currencySymbol}) *
            </label>
            <input
              id="cm-amount-input"
              type="number"
              required
              min={minCurrencyStep}
              max={999999999}
              step="any"
              dir="ltr"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder={amountPlaceholder}
              className="w-full h-10 px-3.5 bg-stoneBg border border-gray-200 rounded-xl text-sm font-extrabold text-forest focus:outline-none focus:border-forest focus:bg-white"
            />
          </div>

          <div>
            <label htmlFor="cm-reason-input" className="block text-xs font-bold text-gray-700 mb-1">
              السبب / البيان *
            </label>
            <input
              id="cm-reason-input"
              type="text"
              required
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="مثال: سحب فائض نقدي للخزينة الرئيسية"
              className="w-full h-10 px-3.5 bg-stoneBg border border-gray-200 rounded-xl text-xs font-bold focus:outline-none focus:border-forest focus:bg-white"
            />
          </div>

          <div className="flex items-center gap-2.5 pt-1">
            <button type="submit" disabled={submitting} className="btn btn-primary btn-md flex-1">
              {submitting ? '⏳ جاري الحفظ...' : 'حفظ الحركة'}
            </button>
            <button type="button" onClick={onClose} className="btn btn-ghost btn-md min-w-[90px]">
              إلغاء
            </button>
          </div>
        </form>
      </Modal>

      <SupervisorPinModal
        open={pinOpen}
        title="موافقة سحب نقدي من الدرج"
        actionDescription={`سحب مبلغ ${amount} ${currencySymbol} — ${reason}`}
        onVerified={async (supName) => {
          setPinOpen(false);
          await performSave(supName);
        }}
        onCancel={() => setPinOpen(false)}
      />
    </>
  );
}
