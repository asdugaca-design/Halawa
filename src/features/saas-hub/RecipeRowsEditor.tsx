import type { MaterialUse, RawMaterial } from '../../contracts/types';
import { generateUuidV4 } from '../../services/crypto';
import { formatMoney, roundMoney } from '../../services/mathEngine';
import {
  convertRecipeQtyToMaterialUnit,
  getCompatibleRecipeUnits,
  pickBestDisplayRecipeUnit,
} from '../../services/sweetsMode';

export interface DraftRecipeRow {
  _rowKey: string;
  material_id: string;
  qty_per_unit: number;
  qty_input?: string;
  input_unit?: string;
}

/** Only this branch's materials can be edited here */
export function rowsFromUses(uses: MaterialUse[] | undefined, materials: RawMaterial[]): DraftRecipeRow[] {
  return (uses || []).flatMap((u) => {
    const mat = materials.find((m) => m.id === u.material_id);
    if (!mat) return [];
    const best = pickBestDisplayRecipeUnit(u.qty, mat.unit || 'وحدة');
    return [
      {
        _rowKey: generateUuidV4(),
        material_id: u.material_id,
        qty_per_unit: u.qty,
        qty_input: String(best.displayQty),
        input_unit: best.unit,
      },
    ];
  });
}

/** The edited rows, plus whatever other branches wrote before */
export function usesFromRows(rows: DraftRecipeRow[], before: MaterialUse[] | undefined, materials: RawMaterial[]): MaterialUse[] {
  const here = new Set(materials.map((m) => m.id));
  const totals = new Map<string, number>();
  for (const r of rows) {
    const q = Number(r.qty_per_unit);
    if (here.has(r.material_id) && Number.isFinite(q) && q > 0) {
      totals.set(r.material_id, (totals.get(r.material_id) || 0) + Math.min(100_000, q));
    }
  }
  return [
    ...Array.from(totals, ([material_id, qty]) => ({ material_id, qty: roundMoney(qty, 4) })),
    ...(before || []).filter((u) => !here.has(u.material_id)),
  ].filter((u) => u.qty > 0);
}

export function scaleRows(rows: DraftRecipeRow[], times: number, materials: RawMaterial[]): DraftRecipeRow[] {
  return rowsFromUses(
    rows.map((r) => ({ material_id: r.material_id, qty: roundMoney((Number(r.qty_per_unit) || 0) * times, 4) })),
    materials
  );
}

export function nextRecipeRow(rows: DraftRecipeRow[], materials: RawMaterial[]): DraftRecipeRow | null {
  const used = new Set(rows.map((r) => r.material_id));
  const mat = materials.find((m) => !used.has(m.id));
  if (!mat) return null;
  const unit = getCompatibleRecipeUnits(mat.unit)[0]?.label || mat.unit;
  const qty = unit === 'جم' || unit === 'مل' ? 100 : 1;
  return {
    _rowKey: generateUuidV4(),
    material_id: mat.id,
    qty_per_unit: convertRecipeQtyToMaterialUnit(qty, unit, mat.unit),
    qty_input: String(qty),
    input_unit: unit,
  };
}

interface Props {
  rows: DraftRecipeRow[];
  onChange: (update: (prev: DraftRecipeRow[]) => DraftRecipeRow[]) => void;
  materials: RawMaterial[];
  currencyCode: string;
  currencySymbol: string;
  decimals: number;
}

export function RecipeRowsEditor({ rows, onChange, materials, currencyCode, currencySymbol, decimals }: Props) {
  const toBase = (raw: string | undefined, unit: string, materialUnit: string) => {
    const parsed = Number(raw ?? 0);
    return convertRecipeQtyToMaterialUnit(Number.isFinite(parsed) && parsed > 0 ? parsed : 0, unit, materialUnit);
  };
  return (
    <>
      {rows.map((row, idx) => {
        const mat = materials.find((m) => m.id === row.material_id);
        const matUnit = mat?.unit || 'وحدة';
        const units = getCompatibleRecipeUnits(matUnit);
        const unit = row.input_unit || units[0]?.label || matUnit;
        const update = (patch: Partial<DraftRecipeRow>) =>
          onChange((prev) => prev.map((r) => (r._rowKey === row._rowKey ? { ...r, ...patch } : r)));
        return (
          <div key={row._rowKey} className="grid grid-cols-12 gap-1.5 items-center">
            <select
              name="recipe_material"
              aria-label={`المادة الخام في الوصفة ${idx + 1}`}
              value={row.material_id}
              onChange={(e) => {
                const next = materials.find((m) => m.id === e.target.value);
                const nextMatUnit = next?.unit || 'وحدة';
                const nextUnit = getCompatibleRecipeUnits(nextMatUnit)[0]?.label || nextMatUnit;
                update({
                  material_id: e.target.value,
                  input_unit: nextUnit,
                  qty_per_unit: toBase(row.qty_input, nextUnit, nextMatUnit),
                });
              }}
              className="col-span-5 h-8 px-2 bg-white border border-gray-200 rounded-lg font-bold"
            >
              {materials.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name} ({m.unit})
                </option>
              ))}
            </select>
            <input
              name="recipe_qty"
              type="number"
              min="0.001"
              max="100000"
              step="any"
              dir="ltr"
              aria-label={`الكمية المستخدمة في الوصفة ${idx + 1}`}
              value={row.qty_input ?? String(row.qty_per_unit)}
              onChange={(e) => update({ qty_input: e.target.value, qty_per_unit: toBase(e.target.value, unit, matUnit) })}
              className="col-span-2 h-8 px-1.5 bg-white border border-gray-200 rounded-lg font-bold text-center"
            />
            <select
              name="recipe_unit"
              aria-label={`وحدة الكمية في الوصفة ${idx + 1}`}
              value={unit}
              onChange={(e) => update({ input_unit: e.target.value, qty_per_unit: toBase(row.qty_input, e.target.value, matUnit) })}
              className="col-span-2 h-8 px-1 bg-white border border-gray-200 rounded-lg font-extrabold text-center text-[11px]"
            >
              {units.map((u) => (
                <option key={u.label} value={u.label}>
                  {u.label}
                </option>
              ))}
            </select>
            <span className="col-span-2 text-[10px] font-extrabold text-forest text-center truncate" title="تكلفة هذا المكون في القطعة">
              {formatMoney(roundMoney((Number(row.qty_per_unit) || 0) * (Number(mat?.unit_cost) || 0), decimals), currencyCode, currencySymbol)}
            </span>
            <button
              type="button"
              aria-label={`حذف مكون الوصفة ${idx + 1}`}
              onClick={() => onChange((prev) => prev.filter((r) => r._rowKey !== row._rowKey))}
              className="col-span-1 btn btn-danger btn-icon-sm !w-full !h-8"
            >
              ✕
            </button>
          </div>
        );
      })}
    </>
  );
}
