import { useEffect, useState, type FormEvent } from 'react';
import { Modal } from '../../components/ui';
import type { AttendanceConfig, AttendancePersonConfig, Tenant } from '../../contracts/types';
import { db, writeWithOutbox } from '../../db/dexie';
import { DEFAULT_ATTENDANCE, getAttendanceConfig } from '../../services/attendance';
import { toLocalDateIso } from '../../services/formatters';
import { useAuthStore } from '../../stores/authStore';
import { useUiStore } from '../../stores/uiStore';

const DAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
const inputCls =
  'w-full h-10 px-3 bg-stoneBg border border-gray-200 rounded-xl font-extrabold focus:outline-none focus:border-forest';

function DayPicker({ value, onChange, label }: { value: number[]; onChange: (v: number[]) => void; label: string }) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-1.5">
      {DAYS.map((name, i) => (
        <button
          key={name}
          type="button"
          aria-pressed={value.includes(i)}
          onClick={() => onChange(value.includes(i) ? value.filter((d) => d !== i) : [...value, i])}
          className={`btn btn-sm ${value.includes(i) ? 'btn-primary' : 'btn-secondary'}`}
        >
          {name}
        </button>
      ))}
    </div>
  );
}

export function AttendanceSettingsModal({
  open,
  onClose,
  tenant,
  people,
}: {
  open: boolean;
  onClose: () => void;
  tenant: Tenant;
  people: Array<{ key: string; name: string }>;
}) {
  const showToast = useUiStore((s) => s.showToast);
  const reloadTenants = useAuthStore((s) => s.reloadPlanMatrixAndTenants);
  const [cfg, setCfg] = useState<AttendanceConfig>(DEFAULT_ATTENDANCE);
  const [grace, setGrace] = useState('');
  const [multiplier, setMultiplier] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    const saved = getAttendanceConfig(tenant);
    setCfg({ ...saved, counted_from: saved.counted_from || toLocalDateIso() });
    setGrace(String(saved.grace_minutes));
    setMultiplier(String(saved.overtime_multiplier));
    // Load once per opening; later tenant updates must not wipe what is being typed
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const patch = (p: Partial<AttendanceConfig>) => setCfg((c) => ({ ...c, ...p }));
  const patchPerson = (key: string, next: AttendancePersonConfig | null) =>
    setCfg((c) => {
      const all = { ...c.people };
      if (next) all[key] = next;
      else delete all[key];
      return { ...c, people: all };
    });

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      const nowIso = new Date().toISOString();
      const fresh = (await db.tenants.get(tenant.id)) || tenant;
      const attendance: AttendanceConfig = {
        ...cfg,
        grace_minutes: Math.min(120, Math.max(0, Math.round(Number(grace) || 0))),
        overtime_multiplier: Math.min(5, Math.max(1, Number(multiplier) || 1.5)),
      };
      const zatca_config = { ...fresh.zatca_config, attendance };
      const updated: Tenant = { ...fresh, zatca_config, updated_at: nowIso };
      await writeWithOutbox({
        table: db.tenants,
        record: updated,
        tenantId: tenant.id,
        entityType: 'tenant',
        outboxPayload: { id: tenant.id, zatca_config, updated_at: nowIso },
      });
      if (useAuthStore.getState().activeTenant?.id === tenant.id) {
        useAuthStore.setState({ activeTenant: updated });
      }
      await reloadTenants();
      showToast('✅ تم حفظ مواعيد العمل', 'forest');
      onClose();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر حفظ مواعيد العمل', 'rose');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="⚙️ مواعيد العمل وقواعد الخصم" maxWidthClass="max-w-lg" busy={saving}>
      <form onSubmit={save} className="space-y-4 text-sm">
        <div className="grid grid-cols-2 gap-3">
          <label className="block font-bold text-gray-800">
            بداية الدوام
            <input type="time" required name="att_start" value={cfg.start}
              onChange={(e) => patch({ start: e.target.value })} className={inputCls} />
          </label>
          <label className="block font-bold text-gray-800">
            نهاية الدوام
            <input type="time" required name="att_end" value={cfg.end}
              onChange={(e) => patch({ end: e.target.value })} className={inputCls} />
          </label>
          <label className="block font-bold text-gray-800">
            سماح التأخير (دقيقة)
            <input type="number" min="0" max="120" name="att_grace" dir="ltr" value={grace}
              onChange={(e) => setGrace(e.target.value)} className={inputCls} />
          </label>
          <label className="block font-bold text-gray-800">
            الساعة الإضافية تساوي
            <input type="number" min="1" max="5" step="any" name="att_multiplier" dir="ltr" value={multiplier}
              onChange={(e) => setMultiplier(e.target.value)} className={inputCls} />
          </label>
        </div>
        <p className="text-xs text-gray-600">
          لو الدوام يمتد بعد منتصف الليل اكتب وقت النهاية كما هو، مثل 04:00 إلى 02:00، ويُحسب على نفس اليوم.
        </p>

        <div>
          <p className="font-bold text-gray-800 mb-1">الإجازة الأسبوعية</p>
          <DayPicker label="الإجازة الأسبوعية" value={cfg.off_days} onChange={(off_days) => patch({ off_days })} />
        </div>

        <div className="space-y-2">
          {(
            [
              ['deduct_absence', 'خصم يوم كامل عن كل غياب (الراتب ÷ 30)'],
              ['deduct_late', 'خصم دقائق التأخير والانصراف المبكر'],
              ['pay_overtime', 'إضافة أجر الساعات الإضافية'],
            ] as const
          ).map(([k, label]) => (
            <label key={k} className="flex items-center gap-2 font-bold text-gray-800">
              <input type="checkbox" checked={cfg[k]} onChange={(e) => patch({ [k]: e.target.checked })} className="w-4 h-4" />
              {label}
            </label>
          ))}
        </div>

        <label className="block font-bold text-gray-800">
          احسب الغياب ابتداءً من
          <input type="date" required name="att_from" value={cfg.counted_from}
            onChange={(e) => patch({ counted_from: e.target.value })} className={inputCls} />
        </label>

        {people.length > 0 && (
          <details className="border border-gray-200 rounded-xl p-3">
            <summary className="font-extrabold cursor-pointer">مواعيد خاصة لموظف معيّن</summary>
            <div className="space-y-3 pt-3">
              {people.map(({ key, name }) => {
                const own = cfg.people[key];
                const mode = own?.skip ? 'skip' : own ? 'own' : 'default';
                return (
                  <div key={key} className="space-y-2 border-t border-gray-100 pt-2">
                    <div className="flex items-center justify-between gap-2">
                      <strong>{name}</strong>
                      <select
                        aria-label={`مواعيد ${name}`}
                        value={mode}
                        onChange={(e) =>
                          patchPerson(
                            key,
                            e.target.value === 'skip'
                              ? { skip: true }
                              : e.target.value === 'own'
                                ? { start: cfg.start, end: cfg.end, off_days: cfg.off_days }
                                : null
                          )
                        }
                        className="h-9 px-2 bg-stoneBg border border-gray-200 rounded-lg font-bold"
                      >
                        <option value="default">المواعيد العامة</option>
                        <option value="own">مواعيد خاصة</option>
                        <option value="skip">بدون حضور وانصراف</option>
                      </select>
                    </div>
                    {mode === 'own' && own && (
                      <>
                        <div className="grid grid-cols-2 gap-2">
                          <input type="time" required aria-label={`بداية دوام ${name}`} value={own.start}
                            onChange={(e) => patchPerson(key, { ...own, start: e.target.value })} className={inputCls} />
                          <input type="time" required aria-label={`نهاية دوام ${name}`} value={own.end}
                            onChange={(e) => patchPerson(key, { ...own, end: e.target.value })} className={inputCls} />
                        </div>
                        <DayPicker label={`إجازة ${name}`} value={own.off_days || []}
                          onChange={(off_days) => patchPerson(key, { ...own, off_days })} />
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          </details>
        )}

        <button type="submit" disabled={saving} className="btn btn-primary btn-lg w-full">
          {saving ? 'جاري الحفظ...' : 'حفظ'}
        </button>
      </form>
    </Modal>
  );
}
