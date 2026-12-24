import { useEffect, useState, type FormEvent } from 'react';
import { Modal } from '../../components/ui';
import type { Tenant } from '../../contracts/types';
import { getAppPrefs } from '../../services/appPrefs';
import { formatMoney, getCurrencyInfo, roundMoney } from '../../services/mathEngine';
import { prepCost, prepShortages, runPrep } from '../../services/prep';
import { useCatalogStore } from '../../stores/catalogStore';
import { useUiStore } from '../../stores/uiStore';
import { nextRecipeRow, RecipeRowsEditor, rowsFromUses, scaleRows, usesFromRows, type DraftRecipeRow } from '../saas-hub/RecipeRowsEditor';

interface Props {
  open: boolean;
  onClose: () => void;
  tenant: Tenant;
  branchId: string;
  actorName: string;
}

const NEW = 'new';
const field = 'h-11 w-full rounded-xl border border-gray-300 bg-white px-3 text-sm font-bold';

export function PrepModal({ open, onClose, tenant, branchId, actorName }: Props) {
  const materials = useCatalogStore((s) => s.rawMaterials);
  const showToast = useUiStore((s) => s.showToast);
  const preps = getAppPrefs(tenant).preps || {};
  const known = materials.filter((m) => preps[m.id]);
  const [targetId, setTargetId] = useState(NEW);
  const [name, setName] = useState('');
  const [unit, setUnit] = useState('حبة');
  const [yieldText, setYieldText] = useState('');
  const [rows, setRows] = useState<DraftRecipeRow[]>([]);
  const [saving, setSaving] = useState(false);

  const pick = (id: string) => {
    setTargetId(id);
    setYieldText(preps[id] ? String(preps[id].yield_qty) : '');
    setRows(rowsFromUses(preps[id]?.lines, materials));
  };
  useEffect(() => {
    if (!open) return;
    setName('');
    setUnit('حبة');
    pick(known[0]?.id ?? NEW);
    // Start fresh each time the window opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const cur = getCurrencyInfo(tenant.currency_code);
  const target = materials.find((m) => m.id === targetId);
  const lines = usesFromRows(rows, undefined, materials);
  const yieldQty = Number(yieldText) || 0;
  const total = prepCost(lines, materials);
  const short = prepShortages(lines, materials);
  const unitName = target?.unit ?? unit;
  const usable = materials.filter((m) => m.id !== targetId);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      const made = await runPrep({
        tenant,
        branchId,
        target: target ? { id: target.id } : { name: name.trim(), unit: unit.trim() || 'حبة' },
        yieldQty,
        lines,
        actorName,
      });
      showToast(`✅ تم تجهيز ${yieldQty} ${made.unit} من ${made.name}`, 'forest');
      onClose();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر حفظ التجهيز', 'rose');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="🥣 تجهيز خامة" subtitle="مثال: عجنة طلع منها 40 كرة، أو قدر صوص" maxWidthClass="max-w-lg">
      <form onSubmit={submit} className="space-y-3 text-sm">
        <label className="block space-y-1 font-bold text-gray-800">
          ماذا جهّزت؟
          <select value={targetId} onChange={(e) => pick(e.target.value)} className={field}>
            <option value={NEW}>+ شيء جديد</option>
            {known.length > 0 && (
              <optgroup label="جهّزته من قبل">
                {known.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
              </optgroup>
            )}
            {materials.length > known.length && (
              <optgroup label="خاماتك">
                {materials.filter((m) => !preps[m.id]).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
              </optgroup>
            )}
          </select>
        </label>
        {!target && (
          <div className="grid grid-cols-3 gap-2">
            <label className="col-span-2 space-y-1 font-bold text-gray-800">
              اسمه
              <input required value={name} onChange={(e) => setName(e.target.value)} placeholder="كرة عجين" maxLength={60} className={field} />
            </label>
            <label className="space-y-1 font-bold text-gray-800">
              الوحدة
              <select value={unit} onChange={(e) => setUnit(e.target.value)} className={field}>
                {['حبة', 'كجم', 'لتر'].map((u) => <option key={u}>{u}</option>)}
              </select>
            </label>
          </div>
        )}

        <div className="space-y-2 rounded-2xl border border-gray-200 bg-stoneBg p-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm font-extrabold text-gray-800">ما الذي دخل فيها؟</span>
            <div className="flex gap-1.5">
              {rows.length > 0 && (
                <button type="button" onClick={() => { setRows((prev) => scaleRows(prev, 2, materials)); if (yieldQty > 0) setYieldText(String(roundMoney(yieldQty * 2, 3))); }} className="btn btn-secondary btn-sm">
                  ضعف الكمية
                </button>
              )}
              <button type="button" onClick={() => { const next = nextRecipeRow(rows, usable); if (next) setRows((prev) => [...prev, next]); }} className="btn btn-soft btn-sm">
                + خامة
              </button>
            </div>
          </div>
          {usable.length === 0 && <p className="font-bold text-gray-600">أضف خاماتك الأساسية أولًا، مثل الدقيق والزيت.</p>}
          <RecipeRowsEditor rows={rows} onChange={setRows} materials={usable} currencyCode={tenant.currency_code} currencySymbol={tenant.currency_symbol} decimals={cur.decimals} />
        </div>

        <label className="block space-y-1 font-bold text-gray-800">
          كم طلع منها؟ ({unitName})
          <input type="number" required min="0.001" step="any" inputMode="decimal" value={yieldText} onChange={(e) => setYieldText(e.target.value)} className={field} />
        </label>

        {lines.length > 0 && yieldQty > 0 && (
          <p className="rounded-xl border border-forest/20 bg-forest-soft p-3 font-extrabold text-forest" aria-live="polite">
            تكلفة كل {unitName}: {formatMoney(roundMoney(total / yieldQty, 3), tenant.currency_code, tenant.currency_symbol)}
          </p>
        )}
        {short.length > 0 && (
          <p className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs font-bold text-amber-900">
            الرصيد المسجّل أقل من المطلوب: {short.map((m) => m.name).join('، ')}. سيصبح صفرًا، وراجع المشتريات أو الجرد.
          </p>
        )}
        <button type="submit" disabled={saving || lines.length === 0 || !(yieldQty > 0)} className="btn btn-primary btn-lg w-full">
          {saving ? 'جاري الحفظ...' : 'احفظ التجهيز'}
        </button>
      </form>
    </Modal>
  );
}
