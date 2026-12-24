import { useEffect, useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import type { Shift } from '../../contracts/types';
import { db } from '../../db/dexie';
import { isSectionOn } from '../../services/appPrefs';
import {
  canStaffAccessSection,
  checkSectionSubscriptionAccess,
  getDefaultStaffRoute,
  hasStaffPermission,
  type AppSectionKey,
} from '../../services/entitlements';
import { formatTimeShort } from '../../services/formatters';
import { useAuthStore } from '../../stores/authStore';
import { useViewLevel, useWords } from '../../stores/viewLevel';

interface Tile {
  to: string;
  icon: string;
  title: string;
  hint: string;
  tour?: string;
  show: boolean;
  main?: boolean;
}

/** First screen for a beginner: one big button for each thing they actually do */
export function HomePage() {
  const tenant = useAuthStore((s) => s.activeTenant);
  const branchId = useAuthStore((s) => s.activeBranch?.id ?? null);
  const staff = useAuthStore((s) => s.activeStaff);
  const isSuperAdmin = useAuthStore((s) => s.isSuperAdmin);
  const planMatrix = useAuthStore((s) => s.planMatrix);
  const { simple } = useViewLevel();
  const w = useWords();
  const [shift, setShift] = useState<Shift | null | undefined>(undefined);

  useEffect(() => {
    if (!simple || !tenant || !branchId) return;
    let cancelled = false;
    // Only the open shift is read, not years of invoices, so this screen opens at once on a slow device
    const read = () =>
      db.shifts
        .where('[tenant_id+branch_id+status]')
        .equals([tenant.id, branchId, 'open'])
        .first()
        .then((s) => {
          if (!cancelled) setShift(s ?? null);
        })
        .catch(() => undefined);
    void read();
    const every = window.setInterval(() => void read(), 15_000);
    return () => {
      cancelled = true;
      window.clearInterval(every);
    };
  }, [simple, tenant?.id, branchId]);

  // Everyone signs in through this address; professionals go straight to their own screen
  if (!tenant || !staff || !simple) return <Navigate to={getDefaultStaffRoute(isSuperAdmin, staff).path} replace />;

  const can = (section: AppSectionKey) =>
    canStaffAccessSection(section, isSuperAdmin, staff) &&
    checkSectionSubscriptionAccess(section, isSuperAdmin, tenant, planMatrix).allowed &&
    isSectionOn(tenant, section);
  const allowed = (key: Parameters<typeof hasStaffPermission>[1]) => isSuperAdmin || hasStaffPermission(staff, key);

  const canShift = can('shifts') && allowed('canManageShift');
  // Nothing can be sold before the shift is open, so that step leads until it is done
  const shiftFirst = shift === null && canShift;
  const sell: Tile = {
    to: '/pos',
    icon: '🛒',
    title: 'بيع',
    hint: 'اختر الأصناف وخذ الفلوس',
    tour: 'home-sell',
    show: allowed('canSell'),
    main: !shiftFirst,
  };
  const tiles: Tile[] = [
    ...(shiftFirst ? [] : [sell]),
    {
      to: `/shifts?action=${shift ? 'close' : 'open'}`,
      icon: shift ? '🔒' : '🟢',
      title: shift ? w('closeShift') : 'ابدأ الوردية',
      hint: shift ? 'عدّ الدرج آخر الدوام' : 'أول خطوة قبل البيع',
      tour: 'home-shift',
      show: shift !== undefined && canShift,
      main: shiftFirst,
    },
    ...(shiftFirst ? [sell] : []),
    { to: '/shifts?tab=returns', icon: '↩️', title: 'رجّع للعميل', hint: 'عميل رجّع صنفًا', show: can('shifts') && allowed('canRefund') },
    { to: '/expenses', icon: '💸', title: 'سجّل مصروف', hint: 'إيجار، كهرباء، أكياس', show: can('expenses') && allowed('canManageExpenses') },
    { to: '/invoices', icon: '🧾', title: 'الفواتير', hint: 'ابحث عن فاتورة قديمة', show: can('invoices') },
    { to: '/management', icon: '💰', title: 'فلوسي', hint: 'ربحت كم وفلوسك وين', show: can('management') && staff.role === 'owner' },
    { to: '/training', icon: '🎓', title: 'تدرّب', hint: 'جرّب البيع بدون حفظ', tour: 'home-training', show: allowed('canSell') },
  ];

  return (
    <div className="max-w-4xl mx-auto space-y-5">
      <header>
        <h1 className="text-2xl font-black text-gray-900">أهلًا {staff.name}</h1>
        {shift !== undefined && (
          <p className="text-base font-bold text-gray-700">
            {shift ? `الوردية مفتوحة من ${formatTimeShort(shift.opened_at)}` : 'الوردية مقفلة. ابدأها أولًا ثم بِع.'}
          </p>
        )}
      </header>
      <nav aria-label="ماذا تريد أن تفعل؟" className="grid grid-cols-2 sm:grid-cols-3 gap-3">
        {tiles
          .filter((t) => t.show)
          .map((t) => (
            <Link
              key={t.title}
              to={t.to}
              data-tour={t.tour}
              className={`rounded-3xl border-2 p-4 min-h-[150px] flex flex-col items-center justify-center text-center gap-1 transition-colors ${
                t.main
                  ? 'col-span-2 sm:col-span-3 bg-forest border-forest text-white'
                  : 'bg-white border-gray-200 text-gray-900 hover:border-forest'
              }`}
            >
              <span aria-hidden="true" className="text-5xl">{t.icon}</span>
              <span className="text-xl font-black">{t.title}</span>
              <span className={`text-sm font-bold ${t.main ? 'text-white' : 'text-gray-600'}`}>{t.hint}</span>
            </Link>
          ))}
      </nav>
    </div>
  );
}

export default HomePage;
