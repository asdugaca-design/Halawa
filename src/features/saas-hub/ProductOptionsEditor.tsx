import { useState } from 'react';
import type { MaterialUse, Product, ProductModifier, RawMaterial } from '../../contracts/types';
import { smartTranslateFoodPhraseEn } from '../../services/bilingual';
import { generateUuidV4 } from '../../services/crypto';
import { costOfUses, getChoiceGroups, getSizes } from '../../services/itemOptions';
import { formatMoney, roundMoney } from '../../services/mathEngine';
import { nextRecipeRow, RecipeRowsEditor, rowsFromUses, scaleRows, usesFromRows, type DraftRecipeRow } from './RecipeRowsEditor';

export const SIZE_GROUP = 'المقاس';

export interface DraftOption {
  id: string;
  name_ar: string;
  name_en: string;
  /** Sizes: the full price of that size. Choices: what it adds */
  price_input: string;
  cost_input: string;
  rows: DraftRecipeRow[];
  factor_input: string;
  /** As saved before, to keep what other branches wrote */
  before?: ProductModifier;
  product_id?: string;
}

export interface DraftGroup {
  key: string;
  name: string;
  options: DraftOption[];
}

const num = (v: string): number => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(1_000_000, Math.max(0, n)) : 0;
};

const blank = (name_ar = '', price = '', factor = '1'): DraftOption => ({
  id: generateUuidV4(),
  name_ar,
  name_en: '',
  price_input: price,
  cost_input: '',
  rows: [],
  factor_input: factor,
});

function toDraft(m: ProductModifier, base: { price: number; cost: number }, uses: MaterialUse[] | undefined, materials: RawMaterial[]): DraftOption {
  return {
    id: m.id,
    name_ar: m.name_ar,
    name_en: m.name_en,
    price_input: String(roundMoney(base.price + (Number(m.price) || 0), 3)),
    cost_input: String(roundMoney(base.cost + (Number(m.cost) || 0), 3)),
    rows: rowsFromUses(uses, materials),
    factor_input: String(m.extra_factor || 1),
    before: m,
    product_id: m.product_id,
  };
}

export function draftSizes(product: Product | null, recipe: MaterialUse[], materials: RawMaterial[]): DraftOption[] {
  const base = { price: Number(product?.price) || 0, cost: Number(product?.cost) || 0 };
  return getSizes(product).map((m, i) => toDraft(m, base, m.uses?.length ? m.uses : i === 0 ? recipe : [], materials));
}

export function draftGroups(product: Product | null, materials: RawMaterial[]): DraftGroup[] {
  return getChoiceGroups(product).map((g) => ({
    key: generateUuidV4(),
    name: g.name,
    options: g.options.map((m) => toDraft(m, { price: 0, cost: 0 }, m.uses, materials)),
  }));
}

export interface BuiltSizes {
  /** Price, cost, and recipe of the cheapest size become the item's own */
  price: number;
  cost: number;
  recipe: MaterialUse[];
  modifiers: ProductModifier[];
}

const enName = (o: DraftOption) => o.name_en.trim() || smartTranslateFoodPhraseEn(o.name_ar) || o.name_ar.trim();

/** Returns null when the item has no sizes */
export function buildSizes(sizes: DraftOption[], materials: RawMaterial[], decimals: number): BuiltSizes | null {
  const ready = sizes
    .filter((s) => s.name_ar.trim())
    .map((s) => {
      const uses = usesFromRows(s.rows, s.before?.uses, materials);
      return { s, uses, price: roundMoney(num(s.price_input), decimals), cost: roundMoney(costOfUses(uses, materials) ?? num(s.cost_input), decimals) };
    })
    .sort((a, b) => a.price - b.price);
  if (ready.length === 0) return null;
  const first = ready[0];
  return {
    price: first.price,
    cost: first.cost,
    recipe: first.uses,
    modifiers: ready.map(({ s, uses, price, cost }) => ({
      id: s.id,
      kind: 'size' as const,
      group: SIZE_GROUP,
      name_ar: s.name_ar.trim(),
      name_en: enName(s),
      price: roundMoney(price - first.price, decimals),
      cost: roundMoney(Math.max(0, cost - first.cost), decimals),
      extra_factor: Math.min(20, Math.max(0.1, num(s.factor_input) || 1)),
      ...(uses.length > 0 ? { uses } : {}),
    })),
  };
}

export function buildGroups(groups: DraftGroup[], products: Product[], materials: RawMaterial[], decimals: number): ProductModifier[] {
  const seen = new Set<string>([SIZE_GROUP]);
  return groups.flatMap((g, i) => {
    let name = g.name.trim() || `اختيار ${i + 1}`;
    while (seen.has(name)) name = `${name} ${i + 1}`;
    seen.add(name);
    return g.options.flatMap((o): ProductModifier[] => {
      const linked = o.product_id ? products.find((p) => p.id === o.product_id) : undefined;
      if (o.product_id && !linked) return [];
      if (!linked && !o.name_ar.trim()) return [];
      const uses = linked ? [] : usesFromRows(o.rows, o.before?.uses, materials);
      return [
        {
          id: o.id,
          group: name,
          name_ar: linked ? linked.name_ar : o.name_ar.trim(),
          name_en: linked ? linked.name_en : enName(o),
          price: roundMoney(num(o.price_input), decimals),
          cost: linked ? Number(linked.cost) || 0 : roundMoney(costOfUses(uses, materials) ?? num(o.cost_input), decimals),
          ...(uses.length > 0 ? { uses } : {}),
          ...(linked ? { product_id: linked.id } : {}),
        },
      ];
    });
  });
}

interface Shared {
  materials: RawMaterial[];
  canUseMaterials: boolean;
  currencyCode: string;
  currencySymbol: string;
  decimals: number;
}

const box = 'h-9 px-2 bg-white border border-gray-200 rounded-lg font-bold';

/** Materials of one option, folded away until needed */
export function OptionMaterials({
  rows,
  onChange,
  label,
  children,
  shared,
}: {
  rows: DraftRecipeRow[];
  onChange: (update: (prev: DraftRecipeRow[]) => DraftRecipeRow[]) => void;
  label: string;
  children?: React.ReactNode;
  shared: Shared;
}) {
  const [open, setOpen] = useState(false);
  if (!shared.canUseMaterials || shared.materials.length === 0) return null;
  const cost = rows.reduce(
    (s, r) => s + (Number(r.qty_per_unit) || 0) * (Number(shared.materials.find((m) => m.id === r.material_id)?.unit_cost) || 0),
    0
  );
  return (
    <div className="space-y-1.5">
      <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="text-[11px] font-extrabold text-forest underline min-h-[28px]">
        {open ? '▴' : '▾'} {label}
        {rows.length > 0
          ? ` (${rows.length}) — تكلفتها ${formatMoney(roundMoney(cost, shared.decimals), shared.currencyCode, shared.currencySymbol)}`
          : ' (لم تُكتب بعد)'}
      </button>
      {open && (
        <div className="space-y-1.5 rounded-xl border border-gray-200 bg-stoneBg p-2">
          {children}
          <RecipeRowsEditor
            rows={rows}
            onChange={onChange}
            materials={shared.materials}
            currencyCode={shared.currencyCode}
            currencySymbol={shared.currencySymbol}
            decimals={shared.decimals}
          />
          <button
            type="button"
            onClick={() =>
              onChange((prev) => {
                const next = nextRecipeRow(prev, shared.materials);
                return next ? [...prev, next] : prev;
              })
            }
            className="btn btn-soft btn-sm"
          >
            + خامة
          </button>
        </div>
      )}
    </div>
  );
}

const SIZE_PRESETS: Array<[string, Array<[string, string]>]> = [
  ['صغير / وسط / كبير', [['صغير', '1'], ['وسط', '1.5'], ['كبير', '2']]],
  ['سنجل / دبل', [['سنجل', '1'], ['دبل', '1']]],
];

export function SizesEditor({
  sizes,
  onChange,
  shared,
  startPrice,
  startRows,
}: {
  sizes: DraftOption[];
  onChange: (update: (prev: DraftOption[]) => DraftOption[]) => void;
  shared: Shared;
  startPrice: string;
  startRows: DraftRecipeRow[];
}) {
  const update = (id: string, patch: (o: DraftOption) => Partial<DraftOption>) =>
    onChange((prev) => prev.map((o) => (o.id === id ? { ...o, ...patch(o) } : o)));
  // The first size takes over what was already typed for the item
  const first = (name: string, factor: string): DraftOption => ({ ...blank(name, startPrice, factor), rows: startRows });
  return (
    <div className="bg-stoneBg rounded-2xl p-3 border border-gray-200 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-extrabold text-forest">📏 المقاسات:</span>
        <button
          type="button"
          onClick={() => onChange((prev) => [...prev, prev.length === 0 ? first('', '1') : blank()])}
          className="btn btn-soft btn-sm"
        >
          + مقاس
        </button>
      </div>
      {sizes.length === 0 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] font-semibold text-gray-600">لو الصنف له أكثر من مقاس:</span>
          {SIZE_PRESETS.map(([label, names]) => (
            <button
              key={label}
              type="button"
              onClick={() => onChange(() => names.map(([n, f], i) => (i === 0 ? first(n, f) : blank(n, '', f))))}
              className="btn btn-secondary btn-sm"
            >
              {label}
            </button>
          ))}
        </div>
      ) : (
        <p className="text-[11px] font-semibold text-gray-600">اكتب السعر الكامل لكل مقاس.</p>
      )}
      {sizes.map((s, i) => (
        <div key={s.id} className="rounded-xl border border-gray-200 bg-white p-2 space-y-1.5">
          <div className="flex items-end gap-1.5">
            <label className="flex-1 min-w-0 text-[11px] font-bold text-gray-600">
              اسم المقاس
              <input name="size_name" value={s.name_ar} onChange={(e) => update(s.id, () => ({ name_ar: e.target.value }))} className={`${box} w-full`} />
            </label>
            <label className="w-24 text-[11px] font-bold text-gray-600">
              سعره
              <input name="size_price" type="number" min="0" step="any" dir="ltr" required={Boolean(s.name_ar.trim())} value={s.price_input} onChange={(e) => update(s.id, () => ({ price_input: e.target.value }))} className={`${box} w-full text-center text-forest`} />
            </label>
            {s.rows.length === 0 && (
              <label className="w-20 text-[11px] font-bold text-gray-600">
                تكلفته
                <input name="size_cost" type="number" min="0" step="any" dir="ltr" value={s.cost_input} onChange={(e) => update(s.id, () => ({ cost_input: e.target.value }))} className={`${box} w-full text-center`} />
              </label>
            )}
            <button type="button" aria-label={`حذف مقاس ${s.name_ar || i + 1}`} onClick={() => onChange((prev) => prev.filter((x) => x.id !== s.id))} className="btn btn-danger btn-icon-sm shrink-0">
              ✕
            </button>
          </div>
          <OptionMaterials rows={s.rows} onChange={(fn) => update(s.id, (o) => ({ rows: fn(o.rows) }))} label="مقادير هذا المقاس" shared={shared}>
            {i > 0 && sizes[0].rows.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] font-semibold text-gray-600">انسخ مقادير «{sizes[0].name_ar}» مضروبة في:</span>
                {[1, 1.5, 2, 2.5].map((t) => (
                  <button key={t} type="button" onClick={() => update(s.id, () => ({ rows: scaleRows(sizes[0].rows, t, shared.materials) }))} className="btn btn-secondary btn-sm">
                    ×{t}
                  </button>
                ))}
              </div>
            )}
            <label className="flex flex-wrap items-center gap-1.5 text-[11px] font-semibold text-gray-600">
              الإضافات على هذا المقاس تأخذ خامة ×
              <input name="size_factor" type="number" min="0.1" max="20" step="any" dir="ltr" value={s.factor_input} onChange={(e) => update(s.id, () => ({ factor_input: e.target.value }))} className={`${box} w-16 text-center`} />
            </label>
          </OptionMaterials>
        </div>
      ))}
    </div>
  );
}

const GROUP_PRESETS: Array<[string, string, Array<[string, string]>]> = [
  ['🥛 نوع الحليب', 'نوع الحليب', [['حليب كامل', '0'], ['قليل الدسم', '0'], ['حليب شوفان', '4']]],
  ['🍬 السكر', 'السكر', [['سكر عادي', '0'], ['بدون سكر', '0'], ['سكر زيادة', '0']]],
  ['🍕 الأطراف', 'الأطراف', [['أطراف عادية', '0'], ['أطراف محشوة جبن', '6']]],
];

export function ChoiceGroupsEditor({
  groups,
  onChange,
  products,
  selfId,
  shared,
}: {
  groups: DraftGroup[];
  onChange: (update: (prev: DraftGroup[]) => DraftGroup[]) => void;
  products: Product[];
  selfId: string | undefined;
  shared: Shared;
}) {
  const setGroup = (key: string, fn: (g: DraftGroup) => DraftGroup) => onChange((prev) => prev.map((g) => (g.key === key ? fn(g) : g)));
  const setOption = (key: string, id: string, patch: (o: DraftOption) => Partial<DraftOption>) =>
    setGroup(key, (g) => ({ ...g, options: g.options.map((o) => (o.id === id ? { ...o, ...patch(o) } : o)) }));
  const menu = products.filter((p) => p.id !== selfId && !p.box_config?.components?.length);
  const presets = GROUP_PRESETS.filter(([, name]) => !groups.some((g) => g.name.trim() === name));
  return (
    <div className="bg-stoneBg rounded-2xl p-3 border border-gray-200 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-extrabold text-forest">🔘 اختيار واحد من مجموعة:</span>
        <button type="button" onClick={() => onChange((prev) => [...prev, { key: generateUuidV4(), name: '', options: [blank('', '0'), blank('', '0')] }])} className="btn btn-soft btn-sm">
          + مجموعة
        </button>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {presets.map(([label, name, options]) => (
          <button
            key={name}
            type="button"
            onClick={() => onChange((prev) => [...prev, { key: generateUuidV4(), name, options: options.map(([n, p]) => blank(n, p)) }])}
            className="btn btn-secondary btn-sm"
          >
            {label}
          </button>
        ))}
        {menu.length > 0 && (
          <button
            type="button"
            onClick={() => onChange((prev) => [...prev, { key: generateUuidV4(), name: 'المشروب', options: [{ ...blank('', '0'), product_id: menu[0].id }] }])}
            className="btn btn-secondary btn-sm"
          >
            🥤 يختار صنفًا من المنيو
          </button>
        )}
      </div>
      {groups.map((g) => (
        <div key={g.key} className="rounded-xl border border-gray-200 bg-white p-2 space-y-2">
          <div className="flex items-end gap-1.5">
            <label className="flex-1 min-w-0 text-[11px] font-bold text-gray-600">
              اسم المجموعة
              <input name="group_name" value={g.name} placeholder="مثال: نوع الخبز" onChange={(e) => setGroup(g.key, (x) => ({ ...x, name: e.target.value }))} className={`${box} w-full`} />
            </label>
            <button type="button" onClick={() => onChange((prev) => prev.filter((x) => x.key !== g.key))} className="btn btn-danger btn-sm">حذف</button>
          </div>
          {g.options.map((o, i) => (
            <div key={o.id} className="space-y-1">
              <div className="flex items-center gap-1.5">
                {o.product_id !== undefined ? (
                  <select name="option_product" aria-label={`الصنف ${i + 1} في ${g.name}`} value={o.product_id} onChange={(e) => setOption(g.key, o.id, () => ({ product_id: e.target.value }))} className={`${box} flex-1 min-w-0`}>
                    {!menu.some((p) => p.id === o.product_id) && <option value={o.product_id}>صنف محذوف</option>}
                    {menu.map((p) => (
                      <option key={p.id} value={p.id}>{p.name_ar}</option>
                    ))}
                  </select>
                ) : (
                  <input name="option_name" aria-label={`الاختيار ${i + 1} في ${g.name}`} value={o.name_ar} onChange={(e) => setOption(g.key, o.id, () => ({ name_ar: e.target.value }))} className={`${box} flex-1 min-w-0`} />
                )}
                <span className="text-[11px] font-bold text-gray-600">يزيد</span>
                <input name="option_price" type="number" min="0" step="any" dir="ltr" aria-label={`زيادة سعر الاختيار ${i + 1} في ${g.name}`} value={o.price_input} onChange={(e) => setOption(g.key, o.id, () => ({ price_input: e.target.value }))} className={`${box} w-16 text-center text-forest`} />
                <button type="button" aria-label={`حذف الاختيار ${i + 1} من ${g.name}`} onClick={() => setGroup(g.key, (x) => ({ ...x, options: x.options.filter((y) => y.id !== o.id) }))} className="btn btn-danger btn-icon-sm shrink-0">
                  ✕
                </button>
              </div>
              {o.product_id === undefined && (
                <OptionMaterials rows={o.rows} onChange={(fn) => setOption(g.key, o.id, (x) => ({ rows: fn(x.rows) }))} label="الخامة التي يستهلكها" shared={shared}>
                  <p className="text-[11px] font-semibold text-gray-600">لو الاختيار يبدّل خامة، مثل نوع الحليب، اكتبها هنا فقط ولا تكررها في مقادير الصنف.</p>
                </OptionMaterials>
              )}
            </div>
          ))}
          <button
            type="button"
            onClick={() => {
              const fromMenu = g.options.some((o) => o.product_id !== undefined);
              const next = fromMenu ? menu.find((p) => !g.options.some((o) => o.product_id === p.id)) : undefined;
              if (fromMenu && !next) return;
              setGroup(g.key, (x) => ({ ...x, options: [...x.options, { ...blank('', '0'), ...(next ? { product_id: next.id } : {}) }] }));
            }}
            className="btn btn-soft btn-sm"
          >
            + اختيار
          </button>
        </div>
      ))}
      {groups.length > 0 && <p className="text-[11px] font-semibold text-gray-600">أول اختيار في كل مجموعة يكون محددًا تلقائيًا عند البيع.</p>}
    </div>
  );
}
