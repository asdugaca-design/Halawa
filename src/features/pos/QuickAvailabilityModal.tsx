import { useEffect, useMemo, useState } from 'react';
import { Modal } from '../../components/ui';
import type { Product } from '../../contracts/types';
import { formatMoney } from '../../services/mathEngine';
import { useUiStore } from '../../stores/uiStore';

interface QuickAvailabilityModalProps {
  open: boolean;
  onClose: () => void;
  products: Product[];
  currencyCode: string;
  currencySymbol: string;
  onToggleAvailability: (productId: string) => void | Promise<void>;
}

export function QuickAvailabilityModal({
  open,
  onClose,
  products,
  currencyCode,
  currencySymbol,
  onToggleAvailability,
}: QuickAvailabilityModalProps) {
  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [busyIds, setBusyIds] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    if (open) {
      setSearchInput('');
      setDebouncedQuery('');
    }
  }, [open]);

  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedQuery(searchInput.trim().toLowerCase()), 150);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  const filtered = useMemo(() => {
    if (!debouncedQuery) return products;
    return products.filter(
      (p) =>
        (p.name_ar || '').toLowerCase().includes(debouncedQuery) ||
        (p.name_en || '').toLowerCase().includes(debouncedQuery)
    );
  }, [products, debouncedQuery]);

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="🚫 إدارة توفر الأصناف السريعة (86'd)"
      subtitle="أوقف أي صنف نفد من المطبخ فوراً ليختفي من الطلب في الكاشير ومنيو QR"
      maxWidthClass="max-w-md"
    >
      <div className="space-y-3">
        <div className="relative">
          <span className="absolute inset-y-0 right-3 flex items-center text-gray-400 text-xs pointer-events-none">
            🔍
          </span>
          <input name="quick_availability_modal_text_1"
            type="text"
            aria-label="بحث عن صنف لتعديل التوفر"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="ابحث باسم الصنف لإيقافه أو تفعيله..."
            className="w-full h-9 pr-9 pl-3 bg-stoneBg border border-gray-200 rounded-xl text-xs font-bold focus:outline-none focus:border-forest focus:bg-white"
          />
        </div>

        <div className="space-y-2 max-h-[55vh] overflow-y-auto pr-1">
          {filtered.length === 0 ? (
            <p className="py-8 text-center text-xs font-bold text-gray-400">لا توجد أصناف مطابقة</p>
          ) : (
            filtered.map((p) => (
              <div
                key={p.id}
                className={`p-3 rounded-2xl border flex items-center justify-between gap-2 ${
                  p.available
                    ? 'bg-white border-gray-200'
                    : 'bg-rose-50/60 border-rose-200'
                }`}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className="text-xl shrink-0">{p.emoji || '🍽️'}</span>
                  <div className="min-w-0">
                    <p className="text-xs font-extrabold text-gray-900 truncate">{p.name_ar}</p>
                    <p className="text-[11px] font-bold text-gray-500">
                      {formatMoney(p.price, currencyCode, currencySymbol)}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  aria-label={`تبديل توفر ${p.name_ar}`}
                  disabled={busyIds.has(p.id)}
                  onClick={async () => {
                    if (busyIds.has(p.id)) return;
                    setBusyIds((prev) => new Set(prev).add(p.id));
                    try {
                      await onToggleAvailability(p.id);
                    } catch (err) {
                      useUiStore
                        .getState()
                        .showToast(err instanceof Error ? err.message : 'تعذر تحديث توفر الصنف', 'rose');
                    } finally {
                      setBusyIds((prev) => {
                        const next = new Set(prev);
                        next.delete(p.id);
                        return next;
                      });
                    }
                  }}
                  className={`btn btn-sm ${p.available ? 'btn-soft' : 'btn-danger'}`}
                >
                  {busyIds.has(p.id) ? '...' : p.available ? '✓ متوفر' : '🚫 نفد'}
                </button>
              </div>
            ))
          )}
        </div>

        <div className="pt-2 border-t border-gray-100 flex justify-end">
          <button type="button" onClick={onClose} className="btn btn-secondary btn-sm">
            إغلاق
          </button>
        </div>
      </div>
    </Modal>
  );
}
