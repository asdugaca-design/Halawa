import { useEffect, useState, type FormEvent } from 'react';
import { Modal } from '../../components/ui';
import type {
  Product,
  RawMaterial,
  Tenant,
  WasteLogKind,
  WasteReason,
} from '../../contracts/types';
import { toLocalDateIso } from '../../services/formatters';
import { formatMoney, getCurrencyInfo, roundMoney } from '../../services/mathEngine';
import { useFinanceStore } from '../../stores/financeStore';
import { useUiStore } from '../../stores/uiStore';

interface QuickWasteModalProps {
  open: boolean;
  onClose: () => void;
  tenant: Tenant;
  branchId: string;
  actorName: string;
  products: Product[];
  rawMaterials: RawMaterial[];
}

const WASTE_REASONS: Array<{ value: WasteReason; label: string }> = [
  { value: 'overproduction', label: '🧁 فائض إنتاج آخر اليوم' },
  { value: 'expired', label: '⏳ انتهاء صلاحية' },
  { value: 'damaged', label: '💔 تالف / كسر / حرق فرن' },
  { value: 'sampling', label: '☕ ضيافة وتذوق عملاء' },
  { value: 'other', label: '📝 سبب آخر' },
];

export function QuickWasteModal({
  open,
  onClose,
  tenant,
  branchId,
  actorName,
  products,
  rawMaterials,
}: QuickWasteModalProps) {
  const saveWasteLog = useFinanceStore((s) => s.saveWasteLog);
  const showToast = useUiStore((s) => s.showToast);

  const [kind, setKind] = useState<WasteLogKind>('product');
  const [selectedId, setSelectedId] = useState('');
  const [customName, setCustomName] = useState('');
  const [unit, setUnit] = useState('كجم');
  const [qty, setQty] = useState('1');
  const [unitCost, setUnitCost] = useState('');
  const [reason, setReason] = useState<WasteReason>('overproduction');
  const [wasteDate, setWasteDate] = useState(() => toLocalDateIso());
  const [notes, setNotes] = useState('');
  const [deductStock, setDeductStock] = useState(true);
  const [saving, setSaving] = useState(false);

  const dec = getCurrencyInfo(tenant.currency_code).decimals;
  const fmt = (v: number) => formatMoney(v, tenant.currency_code, tenant.currency_symbol);

  useEffect(() => {
    if (!open) return;
    setWasteDate(toLocalDateIso());
    setReason('overproduction');
    setNotes('');
    setQty('1');
    if (products.length > 0) {
      setKind('product');
      const first = products[0];
      setSelectedId(first.id);
      setCustomName(first.name_ar);
      setUnit('قطعة/كجم');
      setUnitCost(String(first.cost || 0));
    } else if (rawMaterials.length > 0) {
      setKind('material');
      const first = rawMaterials[0];
      setSelectedId(first.id);
      setCustomName(first.name);
      setUnit(first.unit || 'جم');
      setUnitCost(String(first.unit_cost || 0));
    }
  }, [open, products, rawMaterials]);

  const handleKindChange = (nextKind: WasteLogKind) => {
    setKind(nextKind);
    if (nextKind === 'product') {
      const first = products[0];
      setSelectedId(first?.id || '');
      setCustomName(first?.name_ar || '');
      setUnit('قطعة/كجم');
      setUnitCost(first ? String(first.cost || 0) : '');
    } else {
      const first = rawMaterials[0];
      setSelectedId(first?.id || '');
      setCustomName(first?.name || '');
      setUnit(first?.unit || 'جم');
      setUnitCost(first ? String(first.unit_cost || 0) : '');
    }
  };

  const handleSelectItem = (id: string) => {
    setSelectedId(id);
    if (kind === 'product') {
      const p = products.find((x) => x.id === id);
      if (p) {
        setCustomName(p.name_ar);
        setUnitCost(String(p.cost || 0));
      }
    } else {
      const m = rawMaterials.find((x) => x.id === id);
      if (m) {
        setCustomName(m.name);
        setUnit(m.unit || 'جم');
        setUnitCost(String(m.unit_cost || 0));
      }
    }
  };

  const estimatedTotalCost = roundMoney(
    Math.max(0, Number(qty) || 0) * Math.max(0, Number(unitCost) || 0),
    dec
  );

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    const cleanQty = Number(qty);
    const cleanCost = Number(unitCost);
    if (!customName.trim()) {
      showToast('⚠️ اختر الصنف أو أدخل اسم البند التالف', 'amber');
      return;
    }
    if (!Number.isFinite(cleanQty) || cleanQty <= 0) {
      showToast('⚠️ أدخل كمية أو وزناً صالحاً أكبر من صفر', 'amber');
      return;
    }
    if (!Number.isFinite(cleanCost) || cleanCost < 0) {
      showToast('⚠️ أدخل تكلفة وحدة صالحة', 'amber');
      return;
    }

    setSaving(true);
    try {
      const saved = await saveWasteLog({
        tenantId: tenant.id,
        branchId,
        kind,
        item_id: selectedId || null,
        item_name: customName,
        unit,
        qty: cleanQty,
        unit_cost: cleanCost,
        reason,
        waste_date: wasteDate,
        actor_name: actorName,
        notes,
        deductStock: kind === 'material' && deductStock,
        decimals: dec,
      });
      showToast(
        `🗑️ تم تسجيل الهالك (${saved.item_name} — ${fmt(saved.total_cost)}) وخُصم تلقائياً من صافي الربح`,
        'amber'
      );
      onClose();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر تسجيل الهالك', 'rose');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="🗑️ تسجيل هالك / تالف / ضيافة سريع"
      subtitle="يُخصم تلقائياً من صافي ربح اليوم وقائمة الأرباح والخسائر الشهرية (P&L)"
      maxWidthClass="max-w-md"
    >
      <form onSubmit={handleSubmit} className="space-y-3 text-xs">
        <fieldset className="space-y-1.5">
          <legend className="font-bold text-gray-700 mb-1">نوع الهالك</legend>
          <div className="grid grid-cols-2 gap-2">
            <label
              className={`flex items-center justify-center gap-1.5 rounded-xl border p-2.5 cursor-pointer font-extrabold ${
                kind === 'product'
                  ? 'border-forest bg-forest-soft text-forest'
                  : 'border-gray-200 bg-stoneBg text-gray-700'
              }`}
            >
              <input
                type="radio"
                name="waste_kind"
                checked={kind === 'product'}
                onChange={() => handleKindChange('product')}
                className="accent-forest"
              />
              <span>🧁 صنف جاهز (حلويات)</span>
            </label>
            <label
              className={`flex items-center justify-center gap-1.5 rounded-xl border p-2.5 cursor-pointer font-extrabold ${
                kind === 'material'
                  ? 'border-forest bg-forest-soft text-forest'
                  : 'border-gray-200 bg-stoneBg text-gray-700'
              }`}
            >
              <input
                type="radio"
                name="waste_kind"
                checked={kind === 'material'}
                onChange={() => handleKindChange('material')}
                className="accent-forest"
              />
              <span>🧈 مادة خام (مخزون)</span>
            </label>
          </div>
        </fieldset>

        <div>
          <label htmlFor="waste-item-sel" className="block font-bold text-gray-700 mb-1">
            {kind === 'product' ? 'اختر الصنف الجاهز' : 'اختر المادة الخام'}
          </label>
          <select
            id="waste-item-sel"
            value={selectedId}
            onChange={(e) => handleSelectItem(e.target.value)}
            className="w-full h-10 px-3 bg-stoneBg border border-gray-200 rounded-xl font-bold"
          >
            <option value="">— إدخال اسم مخصص —</option>
            {kind === 'product'
              ? products.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.emoji} {p.name_ar} (التكلفة: {fmt(p.cost || 0)})
                  </option>
                ))
              : rawMaterials.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name} (متبقي: {m.current_stock} {m.unit} • التكلفة: {fmt(m.unit_cost)})
                  </option>
                ))}
          </select>
        </div>

        <div className="grid grid-cols-3 gap-2">
          <div className="col-span-2">
            <label htmlFor="waste-name-inp" className="block font-bold text-gray-700 mb-1">
              البيان / الاسم *
            </label>
            <input
              id="waste-name-inp"
              type="text"
              required
              value={customName}
              onChange={(e) => setCustomName(e.target.value)}
              placeholder="مثال: صينية كنافة بالقشطة"
              className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-bold"
            />
          </div>
          <div>
            <label htmlFor="waste-unit-inp" className="block font-bold text-gray-700 mb-1">
              الوحدة
            </label>
            <input
              id="waste-unit-inp"
              type="text"
              value={unit}
              onChange={(e) => setUnit(e.target.value)}
              className="w-full h-9 px-2.5 bg-stoneBg border border-gray-200 rounded-xl font-bold text-center"
            />
          </div>
        </div>

        <div className="grid grid-cols-3 gap-2">
          <div>
            <label htmlFor="waste-qty-inp" className="block font-bold text-gray-700 mb-1">
              الكمية / الوزن *
            </label>
            <input
              id="waste-qty-inp"
              type="number"
              step="any"
              min="0.001"
              required
              dir="ltr"
              inputMode="decimal"
              value={qty}
              onChange={(e) => setQty(e.target.value)}
              className="w-full h-9 px-2.5 bg-stoneBg border border-gray-200 rounded-xl font-mono font-bold text-center"
            />
          </div>
          <div>
            <label htmlFor="waste-cost-inp" className="block font-bold text-gray-700 mb-1">
              تكلفة الوحدة *
            </label>
            <input
              id="waste-cost-inp"
              type="number"
              step="any"
              min="0"
              required
              dir="ltr"
              inputMode="decimal"
              value={unitCost}
              onChange={(e) => setUnitCost(e.target.value)}
              className="w-full h-9 px-2.5 bg-stoneBg border border-gray-200 rounded-xl font-mono font-bold text-center"
            />
          </div>
          <div>
            <label htmlFor="waste-date-inp" className="block font-bold text-gray-700 mb-1">
              التاريخ
            </label>
            <input
              id="waste-date-inp"
              type="date"
              dir="ltr"
              value={wasteDate}
              onChange={(e) => setWasteDate(e.target.value)}
              className="w-full h-9 px-2 bg-stoneBg border border-gray-200 rounded-xl font-mono text-[11px]"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <div>
            <label htmlFor="waste-reason-sel" className="block font-bold text-gray-700 mb-1">
              السبب
            </label>
            <select
              id="waste-reason-sel"
              value={reason}
              onChange={(e) => setReason(e.target.value as WasteReason)}
              className="w-full h-9 px-2.5 bg-stoneBg border border-gray-200 rounded-xl font-bold"
            >
              {WASTE_REASONS.map((r) => (
                <option key={r.value} value={r.value}>
                  {r.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="waste-notes-inp" className="block font-bold text-gray-700 mb-1">
              ملاحظة (اختياري)
            </label>
            <input
              id="waste-notes-inp"
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="مثال: ضيافة معرض أو تالف بالفرن"
              className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl"
            />
          </div>
        </div>

        {kind === 'material' && selectedId && (
          <label className="flex items-center gap-2 bg-stoneBg rounded-xl p-2.5 border border-gray-200 cursor-pointer font-bold text-gray-700">
            <input name="quick_waste_modal_checkbox_1"
              type="checkbox"
              checked={deductStock}
              onChange={(e) => setDeductStock(e.target.checked)}
              className="w-4 h-4 accent-forest rounded"
            />
            <span>خصم الكمية تلقائياً من رصيد المادة الخام بالمخزون</span>
          </label>
        )}

        <div className="bg-rose-50 border border-rose-200 rounded-xl p-3 flex items-center justify-between">
          <span className="font-extrabold text-rose-900">إجمالي تكلفة الهالك (تُخصم من الربح):</span>
          <strong className="text-base font-black text-rose-700">{fmt(estimatedTotalCost)}</strong>
        </div>

        <button type="submit" disabled={saving} className="btn btn-danger-solid btn-md w-full">
          {saving ? '⏳ جاري التسجيل...' : '🗑️ اعتماد تسجيل الهالك'}
        </button>
      </form>
    </Modal>
  );
}
