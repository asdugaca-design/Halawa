import { useEffect, useState } from 'react';
import type { AppPrefs, Tenant } from '../../contracts/types';
import { DEFAULT_STAMPS, getActivities, getAppPrefs, isFeatureOn, type SwitchKey } from '../../services/appPrefs';
import { generateUuidV4 } from '../../services/crypto';
import { useCatalogStore } from '../../stores/catalogStore';

export type ChangePrefs = (fn: (prev: AppPrefs) => AppPrefs, done?: string) => Promise<void>;

const field = 'h-11 rounded-xl border border-gray-300 bg-white px-3 text-sm font-bold text-gray-900';

/** Saves when the person leaves the box, so half-typed numbers are never stored */
function NumberBox({ value, min, max, label, onSave }: { value: number; min: number; max: number; label: string; onSave: (n: number) => void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  return (
    <input
      type="number"
      inputMode="decimal"
      min={min}
      max={max}
      aria-label={label}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => {
        const n = Math.min(max, Math.max(min, Number(text)));
        if (text.trim() === '' || !Number.isFinite(n)) return setText(String(value));
        setText(String(n));
        if (n !== value) onSave(n);
      }}
      className={`${field} w-20 text-center`}
    />
  );
}

function DeliveryAppsOptions({ prefs, change }: { prefs: AppPrefs; change: ChangePrefs }) {
  const apps = prefs.delivery_apps || [];
  const [name, setName] = useState('');
  const [rate, setRate] = useState('');
  const add = () => {
    const clean = name.trim();
    if (!clean || apps.some((a) => a.name === clean)) return;
    const app = { id: generateUuidV4().slice(0, 8), name: clean, rate: Math.min(100, Math.max(0, Number(rate) || 0)) };
    setName('');
    setRate('');
    void change((p) => ({ ...p, delivery_apps: [...(p.delivery_apps || []), app] }), `✅ تمت إضافة ${clean}`);
  };
  return (
    <div className="space-y-2">
      {apps.map((a) => (
        <div key={a.id} className="flex items-center gap-2 text-sm font-bold text-gray-900">
          <span className="flex-1 min-w-0 truncate">{a.name}</span>
          <NumberBox
            label={`عمولة ${a.name}`}
            value={a.rate}
            min={0}
            max={100}
            onSave={(n) =>
              void change((p) => ({ ...p, delivery_apps: (p.delivery_apps || []).map((x) => (x.id === a.id ? { ...x, rate: n } : x)) }))
            }
          />
          <span>%</span>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => void change((p) => ({ ...p, delivery_apps: (p.delivery_apps || []).filter((x) => x.id !== a.id) }))}
          >
            حذف
          </button>
        </div>
      ))}
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          add();
        }}
      >
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} aria-label="اسم التطبيق" placeholder="اسم التطبيق" className={`${field} flex-1 min-w-[9rem]`} />
        <input value={rate} onChange={(e) => setRate(e.target.value)} type="number" min={0} max={100} step="any" aria-label="العمولة %" placeholder="العمولة %" className={`${field} w-28`} />
        <button type="submit" disabled={!name.trim()} className="btn btn-secondary btn-md">إضافة</button>
      </form>
      <p className="text-xs text-gray-600">اكتب النسبة شاملة أي رسوم يأخذها التطبيق. تُحسب من البيع قبل الضريبة، وتتثبت على كل فاتورة وقت البيع.</p>
    </div>
  );
}

function StampsOptions({ prefs, change }: { prefs: AppPrefs; change: ChangePrefs }) {
  const categories = useCatalogStore((s) => s.categories);
  const cfg = prefs.stamps || DEFAULT_STAMPS;
  const save = (next: Partial<typeof cfg>) => void change((p) => ({ ...p, stamps: { ...(p.stamps || DEFAULT_STAMPS), ...next } }));
  return (
    <div className="space-y-2">
      <label className="flex items-center gap-2 text-sm font-bold text-gray-900">
        اشترِ
        <NumberBox label="عدد الأصناف قبل المجاني" value={cfg.target} min={1} max={50} onSave={(n) => save({ target: Math.round(n) })} />
        والذي بعدها مجانًا
      </label>
      {categories.length > 0 && (
        <div className="space-y-1">
          <p className="text-xs text-gray-600">الأقسام التي تأخذ ختمًا (بدون اختيار = كل الأصناف):</p>
          <div className="flex flex-wrap gap-2">
            {categories.map((c) => {
              const on = cfg.category_ids.includes(c.id);
              return (
                <button
                  key={c.id}
                  type="button"
                  aria-pressed={on}
                  onClick={() => save({ category_ids: on ? cfg.category_ids.filter((x) => x !== c.id) : [...cfg.category_ids, c.id] })}
                  className={`h-11 rounded-xl border px-3 text-sm font-bold ${on ? 'border-forest bg-forest-soft text-forest' : 'border-gray-200 bg-white text-gray-700'}`}
                >
                  {c.emoji} {c.name_ar}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

function HalfOptions({ prefs, change }: { prefs: AppPrefs; change: ChangePrefs }) {
  return (
    <label className="flex flex-wrap items-center gap-2 text-sm font-bold text-gray-900">
      سعر البيتزا النص ونص
      <select
        value={prefs.half_price || 'max'}
        onChange={(e) => void change((p) => ({ ...p, half_price: e.target.value === 'avg' ? 'avg' : 'max' }))}
        className={field}
      >
        <option value="max">سعر النوع الأغلى</option>
        <option value="avg">متوسط السعرين</option>
      </select>
    </label>
  );
}

/** The few details a switch needs once it is on */
export function SwitchOptions({ tenant, switchKey, change }: { tenant: Tenant; switchKey: SwitchKey; change: ChangePrefs }) {
  if (!isFeatureOn(tenant, switchKey)) return null;
  const props = { prefs: getAppPrefs(tenant), change };
  if (switchKey === 'deliveryApps') return <DeliveryAppsOptions {...props} />;
  if (switchKey === 'stamps') return <StampsOptions {...props} />;
  if (switchKey === 'halfHalf') return <HalfOptions {...props} />;
  return null;
}

/** With more than one activity, each menu category must say whose accounts it belongs to */
export function CategoryActivityMap({ prefs, change }: { prefs: AppPrefs; change: ChangePrefs }) {
  const categories = useCatalogStore((s) => s.categories);
  const activities = getActivities(prefs.activities);
  if (activities.length < 2 || categories.length === 0) return null;
  return (
    <div className="bg-white rounded-2xl border border-gray-200 p-4 space-y-2">
      <h3 className="text-sm font-extrabold text-gray-900">كل قسم يتبع أي نشاط؟</h3>
      <p className="text-xs text-gray-600">علشان حسابات كل نشاط تطلع لوحدها.</p>
      <ul className="space-y-2">
        {categories.map((c) => (
          <li key={c.id} className="flex items-center justify-between gap-2">
            <span className="min-w-0 truncate text-sm font-bold text-gray-900">{c.emoji} {c.name_ar}</span>
            <select
              aria-label={`نشاط قسم ${c.name_ar}`}
              value={prefs.category_activity?.[c.id] || ''}
              onChange={(e) => {
                const value = e.target.value;
                void change((p) => {
                  const { [c.id]: _old, ...rest } = p.category_activity || {};
                  return { ...p, category_activity: value ? { ...rest, [c.id]: value } : rest };
                });
              }}
              className={field}
            >
              <option value="">لم يُحدَّد</option>
              {activities.map((a) => (
                <option key={a.id} value={a.id}>{a.icon} {a.name}</option>
              ))}
            </select>
          </li>
        ))}
      </ul>
    </div>
  );
}
