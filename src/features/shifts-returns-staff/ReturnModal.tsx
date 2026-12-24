import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Modal } from '../../components/ui';
import type { CreditNote, Order, Tenant } from '../../contracts/types';
import { hasSubscriptionFeature } from '../../services/entitlements';
import { visibleModifiers } from '../../services/itemOptions';
import {
  computeReturnTotalsForOrder,
  formatMoney,
  getCurrencyInfo,
  getOrderItemKey,
  getOrderReturnSummary,
  normalizeQty,
  refundCashByNote,
  roundMoney,
  type DraftReturnRow,
} from '../../services/mathEngine';
import { useAuthStore } from '../../stores/authStore';
import { useUiStore } from '../../stores/uiStore';
import { useWords } from '../../stores/viewLevel';

interface ReturnModalProps {
  open: boolean;
  onClose: () => void;
  order: Order | null;
  creditNotes: CreditNote[];
  tenant: Tenant;
  onSubmit: (params: {
    order: Order;
    draftItems: DraftReturnRow[];
    refundMethod: 'cash' | 'card';
    reason: string;
    restockBom: boolean;
  }) => Promise<boolean | void>;
}

const REASONS = [
  'طلب العميل / إلغاء',
  'خطأ في إدخال الطلب',
  'مشكلة في الجودة / التحضير',
  'تعديل فاتورة',
  'أخرى',
];

export function ReturnModal({
  open,
  onClose,
  order,
  creditNotes,
  tenant,
  onSubmit,
}: ReturnModalProps) {
  const [draftItems, setDraftItems] = useState<DraftReturnRow[]>([]);
  const [refundMethod, setRefundMethod] = useState<'cash' | 'card'>('cash');
  const [reason, setReason] = useState(REASONS[0]);
  const [restockBom, setRestockBom] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const initOrderIdRef = useRef<string | null>(null);

  const w = useWords();
  const isSuperAdmin = useAuthStore((s) => s.isSuperAdmin);
  const planMatrix = useAuthStore((s) => s.planMatrix);
  const hasBomFeature = isSuperAdmin || hasSubscriptionFeature(tenant, planMatrix, 'inventoryBom');

  useEffect(() => {
    if (!open || !order) {
      initOrderIdRef.current = null;
      return;
    }
    if (initOrderIdRef.current === order.id) return;
    initOrderIdRef.current = order.id;

    const decLocal = getCurrencyInfo(tenant.currency_code).decimals;
    const summary = getOrderReturnSummary(order, creditNotes, decLocal);
    const rows: DraftReturnRow[] = (order.items || []).map((item, idx) => {
      const key = getOrderItemKey(item, idx);
      const alreadyRet =
        summary.returnedQtyByKey[key] ??
        (!item.cart_key ? summary.returnedQtyByKey[item.product_id] ?? 0 : 0);
      const remainingQty = normalizeQty((Number(item.qty) || 0) - alreadyRet);
      return {
        item_key: key,
        product_id: item.product_id,
        name_ar: item.name_ar,
        name_en: item.name_en,
        emoji: item.emoji || '🍽️',
        unit_price: Number(item.unit_price) || 0,
        unit_cost: Number(item.unit_cost) || 0,
        max_qty: remainingQty,
        return_qty: 0,
      };
    });
    setDraftItems(rows);
    setRefundMethod(order.payment_method === 'cash' ? 'cash' : 'card');
    setReason(REASONS[0]);
    setRestockBom(false);
    // Initialize form only when opening for a new order — never wipe user inputs on Realtime creditNotes refresh
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, order?.id]);

  if (!order) return null;

  const dec = getCurrencyInfo(tenant.currency_code).decimals;
  const fmt = (v: number) => formatMoney(v, tenant.currency_code, tenant.currency_symbol);
  const calc = computeReturnTotalsForOrder(order, draftItems, dec, creditNotes);
  // Same rule as the drawer and the daily close: unpaid credit is cancelled first, only the rest is handed back
  const handedBack =
    refundCashByNote(
      [order],
      [
        ...creditNotes.filter((c) => c.original_order_id === order.id),
        { id: 'draft', original_order_id: order.id, total: calc.totalRefund, created_at: '9999' } as CreditNote,
      ],
      dec
    ).get('draft') ?? calc.totalRefund;
  const debtCut = roundMoney(calc.totalRefund - handedBack, dec);
  // Two lines of the same item differ only in what was added or removed
  const lineDetails = (key: string) => {
    const line = (order.items || []).find((it, i) => getOrderItemKey(it, i) === key);
    return line ? [...visibleModifiers(line.modifiers), ...(line.removals || [])].map((m) => m.name_ar).join('، ') : '';
  };
  const totalSelected = draftItems.reduce((s, r) => s + r.return_qty, 0);

  const handleQtyChange = (idx: number, rawVal: number) => {
    setDraftItems((prev) =>
      prev.map((r, i) =>
        i === idx
          ? { ...r, return_qty: Math.min(r.max_qty, normalizeQty(rawVal)) }
          : r
      )
    );
  };

  const handleSelectAll = () => {
    setDraftItems((prev) => prev.map((r) => ({ ...r, return_qty: r.max_qty })));
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting || totalSelected <= 0) return;

    setSubmitting(true);
    try {
      const ok = await onSubmit({
        order,
        draftItems,
        refundMethod,
        reason,
        restockBom: hasBomFeature ? restockBom : false,
      });
      if (ok !== false) {
        onClose();
      }
    } catch (err) {
      useUiStore
        .getState()
        .showToast(err instanceof Error ? err.message : 'تعذر اعتماد المرتجع', 'rose');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`↩️ ${w('returnTitle')}`}
      subtitle={`للفاتورة #${order.invoice_number} • الإجمالي الأصلي: ${fmt(order.total)}`}
      maxWidthClass="max-w-lg"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-extrabold text-gray-800">{w('returnPick')}</span>
            <button
              type="button"
              onClick={handleSelectAll}
              className="text-[11px] font-extrabold text-rose-600 hover:underline"
            >
              {w('returnAll')}
            </button>
          </div>

          <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
            {draftItems.map((row, idx) => (
              <div
                key={row.item_key}
                className="flex items-center justify-between gap-3 bg-stoneBg p-3 rounded-xl border border-gray-200"
              >
                <div className="min-w-0">
                  <p className="text-xs font-extrabold text-gray-900 truncate">
                    {row.emoji} {row.name_ar}
                  </p>
                  {lineDetails(row.item_key) && <p className="text-[11px] font-bold text-gray-700">{lineDetails(row.item_key)}</p>}
                  <p className="text-[11px] text-gray-600">
                    السعر: {fmt(row.unit_price)} • المتاح للمرتجع: <strong>{row.max_qty}</strong>
                  </p>
                </div>
                <input name="return_modal_number_1"
                  type="number"
                  min={0}
                  max={row.max_qty}
                  step={Number.isInteger(row.max_qty) ? 1 : 'any'}
                  dir="ltr"
                  aria-label={`كمية المرتجع لـ ${row.name_ar}`}
                  disabled={row.max_qty <= 0}
                  value={row.return_qty}
                  onChange={(e) => handleQtyChange(idx, Number(e.target.value))}
                  className="w-16 h-9 px-2 bg-white border border-gray-300 rounded-xl text-center text-xs font-extrabold text-rose-700 focus:outline-none focus:border-rose-500"
                />
              </div>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label htmlFor="ret-refund-method-select" className="block text-xs font-bold text-gray-700 mb-1">
              {w('returnHow')}
            </label>
            <select
              id="ret-refund-method-select"
              value={refundMethod}
              onChange={(e) => setRefundMethod(e.target.value as 'cash' | 'card')}
              className="w-full h-10 px-3 bg-stoneBg border border-gray-200 rounded-xl text-xs font-extrabold focus:outline-none focus:border-forest"
            >
              <option value="cash">💵 {w('returnCash')}</option>
              <option value="card">💳 {w('returnCard')}</option>
            </select>
          </div>
          <div>
            <label htmlFor="ret-reason-select" className="block text-xs font-bold text-gray-700 mb-1">
              سبب المرتجع *
            </label>
            <select
              id="ret-reason-select"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              className="w-full h-10 px-3 bg-stoneBg border border-gray-200 rounded-xl text-xs font-bold focus:outline-none focus:border-forest"
            >
              {REASONS.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          </div>
        </div>

        {hasBomFeature && (
          <label className="flex items-center gap-2 bg-stoneBg p-2.5 rounded-xl border border-gray-200 cursor-pointer text-xs">
            <input name="return_modal_checkbox_2"
              type="checkbox"
              checked={restockBom}
              onChange={(e) => setRestockBom(e.target.checked)}
              className="w-4 h-4 rounded"
            />
            <span className="font-bold text-gray-700">
              {w('returnRestock')}
            </span>
          </label>
        )}

        <div className="bg-rose-50 rounded-2xl p-3.5 border border-rose-200 space-y-1 text-xs">
          {calc.discountShare > 0 && (
            <div className="flex justify-between text-gray-600">
              <span>حصة الخصم النسبي المستقطعة:</span>
              <strong>-{fmt(calc.discountShare)}</strong>
            </div>
          )}
          <div className="flex justify-between text-gray-700">
            <span>صافي الأصناف المرتجعة:</span>
            <strong>{fmt(Math.max(0, roundMoney(calc.totalRefund - calc.vatAmount, dec)))}</strong>
          </div>
          <div className="flex justify-between text-gray-700">
            <span>الضريبة المستردة (VAT):</span>
            <strong>{fmt(calc.vatAmount)}</strong>
          </div>
          <div className="flex justify-between text-sm font-extrabold text-rose-700 pt-1.5 border-t border-rose-200">
            <span>{debtCut > 0 ? 'إجمالي المرتجع:' : 'إجمالي المبلغ المسترد للعميل:'}</span>
            <strong>{fmt(calc.totalRefund)}</strong>
          </div>
          {debtCut > 0 && (
            <>
              <div className="flex justify-between text-gray-700">
                <span>يُخصم من حساب العميل الآجل:</span>
                <strong>{fmt(debtCut)}</strong>
              </div>
              <div className="flex justify-between text-gray-900 font-extrabold">
                <span>المبلغ الذي تسلّمه للعميل:</span>
                <strong>{fmt(handedBack)}</strong>
              </div>
            </>
          )}
        </div>

        <div className="flex items-center gap-2.5 pt-1">
          <button
            type="submit"
            disabled={submitting || totalSelected <= 0}
            className="btn btn-danger-solid btn-md flex-1"
          >
            {submitting ? '⏳ جاري الاعتماد...' : w('returnSubmit')}
          </button>
          <button type="button" onClick={onClose} className="btn btn-ghost btn-md min-w-[90px]">
            إلغاء
          </button>
        </div>
      </form>
    </Modal>
  );
}
