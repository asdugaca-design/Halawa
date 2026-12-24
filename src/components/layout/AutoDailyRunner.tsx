import { useCallback, useEffect, useRef, useState } from 'react';
import type { Tenant } from '../../contracts/types';
import {
  allowBackupFolder,
  autoBackupName,
  getAutoDailySettings,
  patchAutoDailySettings,
  runAutoDaily,
  runBackup,
  type AutoDailyPending,
} from '../../services/autoDaily';
import { toLocalDateIso } from '../../services/formatters';
import { exportTenantBackupJson } from '../../services/tenantBackup';
import { buildWaMeUrl } from '../../services/whatsappAutomation';
import { useUiStore } from '../../stores/uiStore';

const NOTHING: AutoDailyPending = { summary: null, backup: null };
const RETRY_MS = 30 * 60_000;

/** Runs the daily summary and backup on the device the owner chose, and asks only when a tap is needed */
export function AutoDailyRunner({ tenant, showOwnerCard }: { tenant: Tenant; showOwnerCard: boolean }) {
  const showToast = useUiStore((s) => s.showToast);
  const [pending, setPending] = useState<AutoDailyPending>(NOTHING);
  const [busy, setBusy] = useState(false);
  const tenantRef = useRef(tenant);
  tenantRef.current = tenant;
  const running = useRef(false);
  const waitUntil = useRef(0);

  const tick = useCallback(async () => {
    if (running.current || Date.now() < waitUntil.current) return;
    running.current = true;
    try {
      const target = tenantRef.current;
      const result = await runAutoDaily(target);
      if (tenantRef.current.id !== target.id) return;
      setPending(result);
      waitUntil.current = result.summary || result.backup ? Date.now() + RETRY_MS : 0;
    } catch {
      waitUntil.current = Date.now() + RETRY_MS;
    } finally {
      running.current = false;
    }
  }, []);

  useEffect(() => {
    setPending(NOTHING);
    waitUntil.current = 0;
    // Let the first sync finish so the day is complete
    const first = window.setTimeout(() => void tick(), 20_000);
    const every = window.setInterval(() => void tick(), 60_000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(every);
    };
  }, [tenant.id, tick]);

  const { summary, backup } = pending;
  if (!showOwnerCard || (!summary && !backup)) return null;

  const finishSummary = () => {
    if (summary) patchAutoDailySettings(tenant.id, { lastSummaryDate: summary.date });
    setPending((p) => ({ ...p, summary: null }));
  };

  const saveBackup = async () => {
    if (busy) return;
    setBusy(true);
    try {
      if (backup === 'needs-download') {
        const date = toLocalDateIso();
        await exportTenantBackupJson(tenant, autoBackupName(tenant.slug, date));
        patchAutoDailySettings(tenant.id, { lastBackupDate: date });
      } else {
        if (!(await allowBackupFolder(tenant.id))) throw new Error('لم يُسمح بالحفظ في المجلد');
        if ((await runBackup(tenant)) !== 'saved') throw new Error('لم تُحفظ النسخة');
      }
      setPending((p) => ({ ...p, backup: null }));
      showToast('✅ تم حفظ النسخة الاحتياطية', 'forest');
    } catch (err) {
      showToast(
        `${err instanceof Error ? err.message : 'تعذر حفظ النسخة'}. راجع المجلد من شاشة «الفوترة الإلكترونية والطباعة» ثم «تشغيل تلقائي».`,
        'rose'
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <aside
      aria-label="الملخص والنسخة اليومية"
      className="bg-white border border-gray-200 rounded-2xl p-4 mb-4 space-y-3 text-sm print:hidden"
    >
      {summary && (
        <div className="space-y-2">
          <pre className="whitespace-pre-wrap font-sans font-semibold text-gray-800">{summary.text.replaceAll('*', '')}</pre>
          {summary.error && <p className="text-xs font-bold text-amber-800">لم يُرسل تلقائياً. أرسله من هنا.</p>}
          <div className="flex gap-2">
            <a
              href={buildWaMeUrl(getAutoDailySettings(tenant.id).phone, summary.text, tenant.currency_code)}
              target="_blank"
              rel="noopener noreferrer"
              onClick={finishSummary}
              className="btn btn-primary btn-sm"
            >
              إرسال على واتساب
            </a>
            <button type="button" onClick={finishSummary} className="btn btn-ghost btn-sm">
              تم الاطلاع
            </button>
          </div>
        </div>
      )}
      {backup && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="font-bold text-gray-800">
            {backup === 'needs-download'
              ? 'نسخة اليوم الاحتياطية جاهزة للحفظ.'
              : backup === 'needs-permission'
                ? 'المتصفح يحتاج موافقتك لحفظ نسخة اليوم في المجلد.'
                : 'لم تُحفظ نسخة اليوم في المجلد.'}
          </p>
          <button type="button" disabled={busy} onClick={() => void saveBackup()} className="btn btn-primary btn-sm">
            {busy ? 'جاري الحفظ...' : 'حفظ النسخة'}
          </button>
        </div>
      )}
    </aside>
  );
}
