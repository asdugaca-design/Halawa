import { useEffect, useState } from 'react';
import type { AppPrefs } from '../../contracts/types';
import { ACTIVITIES, ALL_SWITCHES, getActivityPrefs, previewSwitches, type SwitchKey } from '../../services/appPrefs';
import { CategoryActivityMap, type ChangePrefs } from './SwitchOptions';

const nameOf = (key: SwitchKey) => {
  const f = ALL_SWITCHES.find((x) => x.key === key)!;
  return `${f.icon} ${f.name}`;
};

function NameList({ title, keys, tone }: { title: string; keys: SwitchKey[]; tone: string }) {
  if (keys.length === 0) return null;
  return (
    <div className="space-y-1">
      <p className={`text-sm font-extrabold ${tone}`}>{title}</p>
      <ul className="flex flex-wrap gap-1.5">
        {keys.map((k) => (
          <li key={k} className="rounded-lg bg-white border border-gray-200 px-2 py-1 text-xs font-bold text-gray-800">{nameOf(k)}</li>
        ))}
      </ul>
    </div>
  );
}

/** Pick what the shop does, read what will change, then apply */
export function ActivityPicker({ prefs, change }: { prefs: AppPrefs; change: ChangePrefs }) {
  const current = prefs.activities || [];
  const [draft, setDraft] = useState<string[]>(current);
  const currentKey = current.join();
  useEffect(() => setDraft(currentKey ? currentKey.split(',') : []), [currentKey]);

  const dirty = [...draft].sort().join() !== [...current].sort().join();
  const next = getActivityPrefs(draft);
  const { shown, hidden } = previewSwitches(prefs, next);
  const names = ACTIVITIES.filter((a) => draft.includes(a.id)).map((a) => a.name).join(' + ');

  return (
    <section className="space-y-2">
      <h2 className="text-base font-extrabold text-gray-900">نشاطك</h2>
      <p className="text-sm text-gray-600">اختر نشاطًا أو أكثر. سنعرض عليك ما سيتغير قبل التطبيق، وكل نشاط له حساباته الخاصة.</p>
      <div className="grid gap-2 grid-cols-2 sm:grid-cols-3">
        {ACTIVITIES.map((a) => {
          const on = draft.includes(a.id);
          return (
            <button
              key={a.id}
              type="button"
              aria-pressed={on}
              onClick={() => setDraft((d) => (on ? d.filter((x) => x !== a.id) : [...d, a.id]))}
              className={`text-right rounded-2xl border p-3 space-y-1 transition-colors ${on ? 'border-forest bg-forest-soft' : 'border-gray-200 bg-white hover:border-forest'}`}
            >
              <span className="block text-sm font-extrabold text-gray-900">{a.icon} {a.name} {on && '✓'}</span>
              <span className="block text-xs text-gray-600 leading-relaxed">{a.hint}</span>
            </button>
          );
        })}
      </div>

      {dirty && draft.length > 0 && (
        <div className="rounded-2xl border border-forest bg-forest-soft p-4 space-y-3" aria-live="polite">
          <p className="text-sm font-extrabold text-gray-900">ما سيحدث عند اختيار «{names}»</p>
          <NameList title="سيظهر" keys={shown} tone="text-emerald-800" />
          <NameList title="سيختفي (بياناته محفوظة)" keys={hidden} tone="text-gray-700" />
          {shown.length + hidden.length === 0 && <p className="text-sm text-gray-700">لن تتغير الأزرار. ستظهر لك حسابات هذا النشاط فقط.</p>}
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn btn-primary btn-md" onClick={() => void change((p) => ({ ...p, ...next }), `✅ تم ضبط النظام على «${names}»`)}>
              تطبيق
            </button>
            {hidden.length > 0 && (
              <button
                type="button"
                className="btn btn-secondary btn-md"
                onClick={() =>
                  void change(
                    (p) => ({
                      ...p,
                      activities: next.activities,
                      off: p.off.filter((k) => next.off.includes(k)),
                      on: [...new Set([...(p.on || []), ...next.on])],
                    }),
                    `✅ تم تشغيل ما يخص «${names}» بدون إخفاء شيء`
                  )
                }
              >
                شغّل الجديد ولا تُخفِ شيئًا
              </button>
            )}
            <button type="button" className="btn btn-ghost btn-md" onClick={() => setDraft(current)}>إلغاء</button>
          </div>
        </div>
      )}
      {dirty && draft.length === 0 && (
        <div className="rounded-2xl border border-gray-200 bg-white p-4 flex flex-wrap items-center gap-2">
          <p className="text-sm text-gray-700 flex-1">بدون نشاط تختفي شاشة «حسابات نشاطي» فقط، والأزرار تبقى كما هي.</p>
          <button type="button" className="btn btn-secondary btn-md" onClick={() => void change((p) => ({ ...p, activities: [] }), '✅ تم الحفظ')}>حفظ</button>
          <button type="button" className="btn btn-ghost btn-md" onClick={() => setDraft(current)}>إلغاء</button>
        </div>
      )}
      <CategoryActivityMap prefs={prefs} change={change} />
    </section>
  );
}
