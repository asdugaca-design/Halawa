import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { AppPrefs } from '../../contracts/types';
import {
  ALL_SWITCHES,
  FEATURE_GROUPS,
  getAppPrefs,
  isFeatureOn,
  PRESETS,
  toggleSwitch,
  type PosView,
} from '../../services/appPrefs';
import { updateAppPrefs } from '../../services/appPrefsRepo';
import { useAuthStore } from '../../stores/authStore';
import { useCatalogStore } from '../../stores/catalogStore';
import { useUiStore } from '../../stores/uiStore';
import { ActivityPicker } from './ActivityPicker';
import { SwitchOptions } from './SwitchOptions';

function Switch({ on, label, onToggle }: { on: boolean; label: string; onToggle: () => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={onToggle}
      className="shrink-0 inline-flex items-center gap-2 h-11 px-1"
    >
      <span className={`w-10 text-xs font-extrabold ${on ? 'text-emerald-700' : 'text-gray-500'}`}>
        {on ? 'شغّال' : 'موقوف'}
      </span>
      <span
        className={`relative w-12 h-7 rounded-full transition-colors ${on ? 'bg-emerald-600' : 'bg-gray-300'}`}
      >
        <span
          className={`absolute top-1 w-5 h-5 rounded-full bg-white shadow transition-all ${on ? 'left-6' : 'left-1'}`}
        />
      </span>
    </button>
  );
}

const VIEWS: ReadonlyArray<{ id: PosView; icon: string; name: string; hint: string }> = [
  { id: 'simple', icon: '👌', name: 'مبتدئ', hint: 'كلام بسيط وخطوات واضحة وأزرار أقل. الباقي داخل «أدوات أكثر».' },
  { id: 'pro', icon: '🧮', name: 'محترف', hint: 'كل الأدوات والمصطلحات المحاسبية ظاهرة.' },
];

export function FeatureSettingsPage() {
  const tenant = useAuthStore((s) => s.activeTenant);
  const showToast = useUiStore((s) => s.showToast);
  const openConfirm = useUiStore((s) => s.openConfirm);
  const branchId = useAuthStore((s) => s.activeBranch?.id ?? null);
  const loadCatalog = useCatalogStore((s) => s.loadCatalog);
  const [saving, setSaving] = useState(0);
  const tenantId = tenant?.id;
  // The stamp card and the accounts of each activity ask about menu categories
  useEffect(() => {
    if (tenantId) void loadCatalog(tenantId, branchId);
  }, [tenantId, branchId, loadCatalog]);
  if (!tenant) return null;

  const prefs = getAppPrefs(tenant);
  const change = async (fn: (prev: AppPrefs) => AppPrefs, done?: string) => {
    setSaving((n) => n + 1);
    try {
      await updateAppPrefs(tenant, fn);
      if (done) showToast(done, 'forest');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر حفظ الإعداد', 'rose');
    } finally {
      setSaving((n) => n - 1);
    }
  };
  const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((k) => b.includes(k));
  const activePreset = PRESETS.find(
    (p) => p.prefs.pos_view === prefs.pos_view && same(p.prefs.off, prefs.off) && same(p.prefs.on, prefs.on || [])
  );

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      <header className="space-y-1">
        <h1 className="text-xl font-black text-gray-900">تشغيل وإيقاف المميزات</h1>
        <p className="text-sm text-gray-600">
          أوقف ما لا تستخدمه ليختفي من كل الأجهزة. بياناتك لا تُحذف، وترجع كما هي عند التشغيل.
        </p>
        <p className="text-xs text-gray-500" aria-live="polite">
          {saving > 0 ? 'جاري الحفظ...' : 'كل تغيير يُحفظ مباشرة.'}
        </p>
      </header>

      <ActivityPicker prefs={prefs} change={change} />

      <section className="space-y-2">
        <h2 className="text-base font-extrabold text-gray-900">اختيار سريع</h2>
        <div className="grid gap-2 sm:grid-cols-3">
          {PRESETS.map((p) => {
            const active = activePreset?.id === p.id;
            return (
              <button
                key={p.id}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  if (active) return;
                  openConfirm({
                    title: `تطبيق «${p.name}»؟`,
                    message: 'سيتم تغيير كل أزرار التشغيل والإيقاف حسب هذا الاختيار. بياناتك لا تتأثر، وتقدر تعدل أي زر بعدها.',
                    confirmLabel: 'تطبيق',
                    onConfirm: () =>
                      void change((prev) => ({ ...prev, ...p.prefs }), `✅ تم تطبيق «${p.name}»`),
                  });
                }}
                className={`text-right rounded-2xl border p-4 space-y-1 transition-colors ${
                  active ? 'border-forest bg-forest-soft' : 'border-gray-200 bg-white hover:border-forest'
                }`}
              >
                <span className="block text-sm font-extrabold text-gray-900">
                  {p.icon} {p.name} {active && '✓'}
                </span>
                <span className="block text-xs text-gray-600 leading-relaxed">{p.hint}</span>
              </button>
            );
          })}
        </div>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-extrabold text-gray-900">شكل النظام</h2>
        <div className="grid gap-2 sm:grid-cols-2">
          {VIEWS.map((v) => (
            <button
              key={v.id}
              type="button"
              aria-pressed={prefs.pos_view === v.id}
              onClick={() => void change((p) => ({ ...p, pos_view: v.id }))}
              className={`text-right rounded-2xl border p-4 space-y-1 transition-colors ${
                prefs.pos_view === v.id ? 'border-forest bg-forest-soft' : 'border-gray-200 bg-white hover:border-forest'
              }`}
            >
              <span className="block text-sm font-extrabold text-gray-900">
                {v.icon} {v.name} {prefs.pos_view === v.id && '✓'}
              </span>
              <span className="block text-xs text-gray-600 leading-relaxed">{v.hint}</span>
            </button>
          ))}
        </div>
        <p className="text-xs text-gray-500">
          هذا الشكل لكل الموظفين. ولو موظف يحتاج شكلًا مختلفًا، غيّره له من{' '}
          <Link to="/shifts?tab=staff" className="font-extrabold text-forest underline">صفحة الموظفين</Link>.
        </p>
      </section>

      {FEATURE_GROUPS.map((g) => (
        <section key={g.id} className="space-y-2">
          <h2 className="text-base font-extrabold text-gray-900">{g.title}</h2>
          <ul className="bg-white rounded-2xl border border-gray-200 divide-y divide-gray-100">
            {ALL_SWITCHES.filter((f) => f.group === g.id).map((f) => (
              <li key={f.key} className="px-4 py-2 space-y-2">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-extrabold text-gray-900">
                      {f.icon} {f.name}
                    </p>
                    <p className="text-xs text-gray-600">{f.hint}</p>
                  </div>
                  <Switch
                    on={isFeatureOn(tenant, f.key)}
                    label={f.name}
                    onToggle={() => void change((p) => toggleSwitch(p, f.key))}
                  />
                </div>
                <SwitchOptions tenant={tenant} switchKey={f.key} change={change} />
              </li>
            ))}
          </ul>
        </section>
      ))}

      <p className="text-xs text-gray-600">
        لو فيه شيء مفتوح، مثل حجز لم يُسلَّم أو دين على عميل، يظل قسمه ظاهرًا حتى ينتهي.
        والمخزون يستمر في الخصم تلقائيًا حتى لو أخفيت قسم الخامات.
      </p>
    </div>
  );
}

export default FeatureSettingsPage;
