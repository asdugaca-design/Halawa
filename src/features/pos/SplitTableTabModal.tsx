import { useEffect, useMemo, useState } from 'react';
import { Modal } from '../../components/ui';
import type { DisplayLangMode } from '../../contracts/constants';
import type { TableTab, Tenant } from '../../contracts/types';
import { uiLabel } from '../../services/bilingual';
import {
  normalizeQty,
  computeOrderTotals,
  formatMoney,
  getCurrencyInfo,
} from '../../services/mathEngine';
import {
  buildNextSubTableNumber,
  normalizeTableNumber,
  splitTableTabItems,
} from '../../services/tableTabHelpers';

interface SplitTableTabModalProps {
  open: boolean;
  onClose: () => void;
  tab: TableTab | null;
  tenant: Tenant;
  allOpenTabs: TableTab[];
  tableCount: number;
  langMode?: DisplayLangMode;
  onConfirmSplit: (params: {
    sourceTabId: string;
    splitQtyMap: Record<string, number>;
    targetTableNumber: string | null;
    openForPaymentImmediately: boolean;
  }) => Promise<boolean>;
}

export function SplitTableTabModal({
  open,
  onClose,
  tab,
  tenant,
  allOpenTabs,
  tableCount,
  langMode = 'both',
  onConfirmSplit,
}: SplitTableTabModalProps) {
  const [splitQtyMap, setSplitQtyMap] = useState<Record<string, number>>({});
  const [destMode, setDestMode] = useState<'subtab' | 'table'>('subtab');
  const [selectedDestTable, setSelectedDestTable] = useState<string>('');
  const [submitting, setSubmitting] = useState(false);

  const dec = getCurrencyInfo(tenant.currency_code).decimals;
  const fmt = (v: number) => formatMoney(v, tenant.currency_code, tenant.currency_symbol);

  const occupiedSet = useMemo(() => {
    const s = new Set<string>();
    for (const t of allOpenTabs) s.add(normalizeTableNumber(t.table_number).toUpperCase());
    return s;
  }, [allOpenTabs]);

  const freeTables = useMemo(() => {
    const safeCount = Math.max(1, Math.min(200, Number(tableCount) || 12));
    const list: string[] = [];
    for (let i = 1; i <= safeCount; i++) {
      const num = String(i);
      if (!occupiedSet.has(num.toUpperCase())) list.push(num);
    }
    return list;
  }, [tableCount, occupiedSet]);

  const suggestedSubTable = useMemo(
    () => (tab ? buildNextSubTableNumber(tab.table_number, occupiedSet) : '1-B'),
    [tab, occupiedSet]
  );

  useEffect(() => {
    if (!open) {
      setSplitQtyMap({});
      setDestMode('subtab');
      setSelectedDestTable('');
      setSubmitting(false);
    } else if (freeTables.length > 0) {
      setSelectedDestTable(freeTables[0]);
    }
  }, [open, freeTables]);

  const preview = useMemo(() => {
    if (!tab) return null;
    const { splitItems, remainingItems } = splitTableTabItems(
      tab.items || [],
      tab.sent_quantities,
      splitQtyMap
    );
    const splitTotals = computeOrderTotals({
      items: splitItems,
      discountMode: 'fixed',
      discountValue: 0,
      couponDiscount: 0,
      loyaltyDiscount: 0,
      vatMode: tenant.vat_mode,
      vatRate: tenant.vat_rate,
      decimals: dec,
    });
    const remainingTotals = computeOrderTotals({
      items: remainingItems,
      discountMode: 'fixed',
      discountValue: 0,
      couponDiscount: 0,
      loyaltyDiscount: 0,
      vatMode: tenant.vat_mode,
      vatRate: tenant.vat_rate,
      decimals: dec,
    });
    return {
      splitItems,
      remainingItems,
      splitTotals,
      remainingTotals,
      splitCount: normalizeQty(splitItems.reduce((s, i) => s + i.qty, 0)),
      remainingCount: normalizeQty(remainingItems.reduce((s, i) => s + i.qty, 0)),
    };
  }, [tab, splitQtyMap, tenant.vat_mode, tenant.vat_rate, dec]);

  if (!tab || !preview) return null;

  const canSplit = preview.splitItems.length > 0 && preview.remainingItems.length > 0;

  const updateSplitQty = (cartKey: string, maxQty: number, nextQty: number) => {
    const clamped = Math.min(maxQty, normalizeQty(nextQty));
    setSplitQtyMap((prev) => ({ ...prev, [cartKey]: clamped }));
  };

  const handleHalfQuickPick = () => {
    const next: Record<string, number> = {};
    let pickedAny = false;
    const totalQtyAll = (tab.items || []).reduce((s, i) => s + i.qty, 0);
    if (totalQtyAll <= 1) return;
    for (const item of tab.items || []) {
      if (item.qty >= 2) {
        next[item.cart_key] = Math.floor(item.qty / 2);
        pickedAny = true;
      }
    }
    if (!pickedAny && (tab.items || []).length >= 2) {
      const halfItems = Math.max(1, Math.floor((tab.items || []).length / 2));
      for (let i = 0; i < halfItems; i++) {
        const it = tab.items[i];
        next[it.cart_key] = it.qty;
      }
    }
    setSplitQtyMap(next);
  };

  const runSplit = async (openForPaymentImmediately: boolean) => {
    if (!canSplit || submitting) return;
    setSubmitting(true);
    try {
      const targetTableNumber = destMode === 'table' && selectedDestTable ? selectedDestTable : null;
      const ok = await onConfirmSplit({
        sourceTabId: tab.id,
        splitQtyMap,
        targetTableNumber,
        openForPaymentImmediately,
      });
      if (ok) onClose();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`✂️ تقسيم حساب طاولة ${tab.table_number}`}
      subtitle="اختر الأصناف والكميات المراد فصلها لفاتورة مستقلة (تبقى بقية الأصناف مفتوحة دون إعادة طبخ)"
      maxWidthClass="max-w-lg"
    >
      <div className="space-y-3">
        {/* Quick Select Helpers */}
        <div className="flex items-center justify-between gap-2 bg-stoneBg rounded-xl px-3 py-2 border border-gray-200 text-xs">
          <span className="font-extrabold text-gray-700">
            الأصناف المحددة للفصل: <strong className="text-forest">{preview.splitCount}</strong>
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleHalfQuickPick}
              className="btn btn-soft btn-sm !h-7 text-[11px]"
            >
              ½ اختيار النصف
            </button>
            <button
              type="button"
              onClick={() => setSplitQtyMap({})}
              className="btn btn-ghost btn-sm !h-7 text-[11px]"
            >
              مسح
            </button>
          </div>
        </div>

        {/* Item Picker List */}
        <div className="space-y-1.5 max-h-[38vh] overflow-y-auto pr-0.5">
          {(tab.items || []).map((item) => {
            const chosen = Math.max(0, Math.min(item.qty, splitQtyMap[item.cart_key] || 0));
            return (
              <div
                key={item.cart_key}
                className={`rounded-xl p-2.5 border flex items-center justify-between gap-2 transition-colors ${
                  chosen > 0
                    ? 'bg-emerald-50/70 border-forest/40'
                    : 'bg-white border-gray-200'
                }`}
              >
                <div className="min-w-0">
                  <p className="text-xs font-extrabold text-gray-900 truncate">
                    {item.emoji} {uiLabel(item.name_ar, item.name_en, langMode)}
                  </p>
                  <p className="text-[11px] font-bold text-gray-500">
                    متاح على الطاولة: ×{item.qty} • سعر الوحدة: {fmt(item.unit_price)}
                  </p>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    disabled={chosen <= 0}
                    onClick={() => updateSplitQty(item.cart_key, item.qty, chosen - 1)}
                    className="btn btn-secondary btn-icon-sm !w-7 !h-7 disabled:opacity-40"
                  >
                    −
                  </button>
                  <span className="w-8 text-center text-xs font-black text-forest">
                    {chosen}/{item.qty}
                  </span>
                  <button
                    type="button"
                    disabled={chosen >= item.qty}
                    onClick={() => updateSplitQty(item.cart_key, item.qty, chosen + 1)}
                    className="btn btn-secondary btn-icon-sm !w-7 !h-7 disabled:opacity-40"
                  >
                    +
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      updateSplitQty(item.cart_key, item.qty, chosen === item.qty ? 0 : item.qty)
                    }
                    className={`btn btn-sm !h-7 !px-2 text-[10px] ${
                      chosen === item.qty ? 'btn-primary' : 'btn-ghost'
                    }`}
                  >
                    {chosen === item.qty ? '✓ الكل' : 'الكل'}
                  </button>
                </div>
              </div>
            );
          })}
        </div>

        {/* Destination Selector */}
        <div className="bg-stoneBg rounded-xl p-2.5 border border-gray-200 space-y-2 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="font-extrabold text-gray-700">وجهة الأصناف المفصولة:</span>
            <div className="segmented-group">
              <button
                type="button"
                onClick={() => setDestMode('subtab')}
                className={`segmented-item !h-7 !px-2 text-[11px] ${
                  destMode === 'subtab' ? 'is-active' : ''
                }`}
              >
                شيك فرعي ({suggestedSubTable})
              </button>
              {freeTables.length > 0 && (
                <button
                  type="button"
                  onClick={() => setDestMode('table')}
                  className={`segmented-item !h-7 !px-2 text-[11px] ${
                    destMode === 'table' ? 'is-active' : ''
                  }`}
                >
                  طاولة فارغة
                </button>
              )}
            </div>
          </div>
          {destMode === 'table' && freeTables.length > 0 && (
            <select name="split_table_tab_modal_select_1"
              aria-label="اختيار الطاولة الفارغة لنقل الأصناف المفصولة"
              value={selectedDestTable}
              onChange={(e) => setSelectedDestTable(e.target.value)}
              className="w-full h-8 px-2.5 bg-white border border-gray-200 rounded-lg font-bold text-xs"
            >
              {freeTables.map((ft) => (
                <option key={ft} value={ft}>
                  طاولة {ft} (متاحة)
                </option>
              ))}
            </select>
          )}
        </div>

        {/* Live Split vs Remaining Totals */}
        <div className="grid grid-cols-2 gap-2 text-xs">
          <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-2.5">
            <p className="text-[11px] font-bold text-emerald-800">
              ✂️ الجزء المفصول ({preview.splitCount} صنف)
            </p>
            <p className="text-base font-black text-forest mt-0.5">
              {fmt(preview.splitTotals.grandTotal)}
            </p>
          </div>
          <div className="bg-stoneBg border border-gray-200 rounded-xl p-2.5">
            <p className="text-[11px] font-bold text-gray-600">
              🍽️ المتبقي على طاولة {tab.table_number} ({preview.remainingCount} صنف)
            </p>
            <p className="text-base font-black text-gray-900 mt-0.5">
              {fmt(preview.remainingTotals.grandTotal)}
            </p>
          </div>
        </div>

        {preview.splitItems.length > 0 && preview.remainingItems.length === 0 && (
          <p className="text-[11px] font-bold text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">
            ⚠️ اخترت جميع أصناف الطاولة — يجب إبقاء صنف واحد على الأقل للتقسيم، أو سدّد الطاولة بالكامل مباشرة.
          </p>
        )}

        {/* Action Buttons */}
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <button
            type="button"
            disabled={!canSplit || submitting}
            onClick={() => void runSplit(true)}
            className="btn btn-primary btn-md flex-1 disabled:opacity-50"
          >
            <span>💳</span>
            <span>{submitting ? 'جاري التقسيم...' : 'فصل وفتح للسداد الآن'}</span>
          </button>
          <button
            type="button"
            disabled={!canSplit || submitting}
            onClick={() => void runSplit(false)}
            className="btn btn-secondary btn-md disabled:opacity-50"
          >
            <span>🍽️</span>
            <span>فصل كطاولة مفتوحة</span>
          </button>
        </div>
      </div>
    </Modal>
  );
}
