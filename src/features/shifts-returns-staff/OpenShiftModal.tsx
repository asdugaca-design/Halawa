import { useEffect, useState, type FormEvent } from 'react';
import { Modal } from '../../components/ui';
import type { CurrencyCode } from '../../contracts/constants';
import { formatMoney, getCurrencyInfo, roundMoney } from '../../services/mathEngine';
import { useUiStore } from '../../stores/uiStore';
import { useViewLevel } from '../../stores/viewLevel';

interface OpenShiftModalProps {
  open: boolean;
  onClose: () => void;
  staffName: string;
  currencyCode?: CurrencyCode;
  currencySymbol: string;
  onSubmit: (params: { openingCash: number; notes: string }) => Promise<boolean | void>;
}

export function OpenShiftModal({
  open,
  onClose,
  staffName,
  currencyCode = 'SAR',
  currencySymbol,
  onSubmit,
}: OpenShiftModalProps) {
  const [openingCash, setOpeningCash] = useState('');
  const { simple } = useViewLevel();
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) {
      setOpeningCash('');
      setNotes('');
    }
  }, [open]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    const rawVal = Number(openingCash);
    if (
      openingCash.trim() === '' ||
      !Number.isFinite(rawVal) ||
      rawVal < 0 ||
      rawVal > 999_999_999
    ) {
      useUiStore
        .getState()
        .showToast('⚠️ عدّ الدرج واكتب المبلغ. لو فاضي اكتب 0', 'amber');
      return;
    }
    const dec = getCurrencyInfo(currencyCode).decimals;
    setSubmitting(true);
    try {
      const ok = await onSubmit({
        openingCash: roundMoney(rawVal, dec),
        notes: notes.trim(),
      });
      if (ok !== false) {
        setNotes('');
        onClose();
      }
    } catch (err) {
      useUiStore
        .getState()
        .showToast(err instanceof Error ? err.message : 'تعذر فتح الوردية', 'rose');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title={simple ? '🟢 ابدأ الوردية' : '🟢 فتح وردية كاشير جديدة'} maxWidthClass="max-w-md">
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="bg-stoneBg rounded-2xl p-3.5 border border-gray-200 text-xs space-y-1">
          <p className="text-gray-600">الموظف المسؤول عن الوردية:</p>
          <strong className="text-sm text-forest">{staffName}</strong>
        </div>

        <div>
          <label htmlFor="open-shift-cash-input" className="block text-xs font-bold text-gray-700 mb-1">
            {simple ? 'عدّ الفلوس التي في الدرج الآن. كم طلعت؟' : 'العهدة النقدية الافتتاحية في الدرج'} ({currencySymbol}) *
          </label>
          <input
            id="open-shift-cash-input"
            type="number"
            required
            min="0"
            max="999999999"
            step="any"
            dir="ltr"
            value={openingCash}
            onChange={(e) => setOpeningCash(e.target.value)}
            className="w-full h-11 px-4 bg-stoneBg border border-gray-200 rounded-xl text-base font-extrabold text-forest focus:outline-none focus:border-forest focus:bg-white"
          />
          {simple ? (
            <button
              type="button"
              aria-pressed={openingCash === '0'}
              onClick={() => setOpeningCash('0')}
              className="btn btn-soft btn-md w-full mt-2"
            >
              الدرج فاضي
            </button>
          ) : (
            openingCash.trim() !== '' && (
              <p className="text-[11px] text-gray-500 mt-1">
                معاينة العهدة:{' '}
                <strong>
                  {formatMoney(
                    Number.isFinite(Number(openingCash)) ? Math.max(0, Number(openingCash)) : 0,
                    currencyCode,
                    currencySymbol
                  )}
                </strong>
              </p>
            )
          )}
        </div>

        {!simple && (
        <div>
          <label htmlFor="open-shift-notes-input" className="block text-xs font-bold text-gray-700 mb-1">
            ملاحظات الفتح (اختياري)
          </label>
          <input
            id="open-shift-notes-input"
            type="text"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="مثال: وردية الصباح - فكة جاهزة"
            className="w-full h-10 px-3.5 bg-stoneBg border border-gray-200 rounded-xl text-xs focus:outline-none focus:border-forest focus:bg-white"
          />
        </div>
        )}

        <div className="flex items-center gap-2.5 pt-1">
          <button type="submit" disabled={submitting} className="btn btn-primary btn-md flex-1">
            {simple ? 'ابدأ البيع' : 'فتح الوردية الآن'}
          </button>
          <button type="button" onClick={onClose} className="btn btn-ghost btn-md min-w-[90px]">
            إلغاء
          </button>
        </div>
      </form>
    </Modal>
  );
}
