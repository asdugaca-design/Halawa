import type { MaterialUse, RawMaterial, Tenant } from '../contracts/types';
import { useCatalogStore } from '../stores/catalogStore';
import { updateAppPrefs } from './appPrefsRepo';
import { roundMoney } from './mathEngine';

/** Materials the kitchen makes itself, such as dough balls or sauce, from other materials */
export interface PrepRun {
  tenant: Tenant;
  branchId: string;
  /** Existing material to add to, or the name and unit of a new one */
  target: { id: string } | { name: string; unit: string };
  yieldQty: number;
  lines: MaterialUse[];
  actorName: string;
}

export function prepCost(lines: MaterialUse[], materials: RawMaterial[]): number {
  return lines.reduce((s, l) => s + l.qty * (Number(materials.find((m) => m.id === l.material_id)?.unit_cost) || 0), 0);
}

/** What the batch needs beyond the recorded stock */
export function prepShortages(lines: MaterialUse[], materials: RawMaterial[]): RawMaterial[] {
  return lines.flatMap((l) => {
    const mat = materials.find((m) => m.id === l.material_id);
    return mat && (Number(mat.current_stock) || 0) + 0.0005 < l.qty ? [mat] : [];
  });
}

/** Takes the ingredients out, adds what was made at its real cost, and remembers the recipe for next time */
export async function runPrep({ tenant, branchId, target, yieldQty, lines, actorName }: PrepRun): Promise<RawMaterial> {
  const catalog = useCatalogStore.getState();
  const targetId = 'id' in target ? target.id : null;
  const used = lines.filter((l) => l.qty > 0 && l.material_id !== targetId);
  if (used.length === 0 || !(yieldQty > 0)) throw new Error('اكتب الخامات وكم طلع منها.');
  const total = prepCost(used, catalog.rawMaterials);
  const existing = targetId ? catalog.rawMaterials.find((m) => m.id === targetId) : undefined;
  if (targetId && !existing) throw new Error('الخامة غير موجودة. أعد فتح النافذة.');

  const had = Math.max(0, Number(existing?.current_stock) || 0);
  const unitCost = roundMoney((had * (Number(existing?.unit_cost) || 0) + total) / (had + yieldQty), 3);
  const made = await catalog.saveRawMaterial({
    id: existing?.id,
    tenantId: tenant.id,
    branchId,
    name: existing?.name ?? ('name' in target ? target.name : ''),
    category: existing?.category ?? 'تجهيزات',
    unit: existing?.unit ?? ('unit' in target ? target.unit : 'حبة'),
    current_stock: 0,
    min_threshold: Number(existing?.min_threshold) || 0,
    unit_cost: unitCost,
  });
  const stockOf = (id: string) => Number(useCatalogStore.getState().rawMaterials.find((m) => m.id === id)?.current_stock) || 0;
  for (const l of used) {
    await catalog.adjustRawMaterialStock({
      materialId: l.material_id,
      newStock: roundMoney(Math.max(0, stockOf(l.material_id) - l.qty), 3),
      note: `تجهيز ${made.name}`,
      actorName,
    });
  }
  await catalog.adjustRawMaterialStock({
    materialId: made.id,
    newStock: roundMoney(stockOf(made.id) + yieldQty, 3),
    note: `تجهيز: طلع ${yieldQty} ${made.unit}`,
    actorName,
  });
  await updateAppPrefs(tenant, (p) => ({
    ...p,
    preps: { ...(p.preps || {}), [made.id]: { yield_qty: yieldQty, lines: used } },
  }));
  return made;
}
