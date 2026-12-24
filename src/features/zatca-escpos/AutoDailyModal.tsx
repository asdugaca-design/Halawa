import { useEffect, useState, type FormEvent } from 'react';
import { Modal } from '../../components/ui';
import type { Tenant } from '../../contracts/types';
import {
  allowBackupFolder,
  canPickFolder,
  chooseBackupFolder,
  getAutoDailySettings,
  getBackupFolder,
  KEEP_BACKUPS,
  latestSummaryDate,
  patchAutoDailySettings,
  runBackup,
} from '../../services/autoDaily';
import { toLocalDateIso } from '../../services/formatters';
import { getTenantWhatsAppConfig } from '../../services/whatsappAutomation';
import { useUiStore } from '../../stores/uiStore';

const inputCls =
  'w-full h-10 px-3 bg-stoneBg border border-gray-200 rounded-xl font-extrabold focus:outline-none focus:border-forest';

export function AutoDailyModal({ open, onClose, tenant }: { open: boolean; onClose: () => void; tenant: Tenant }) {
  const showToast = useUiStore((s) => s.showToast);
  const [backup, setBackup] = useState(false);
  const [summary, setSummary] = useState(false);
  const [time, setTime] = useState('23:00');
  const [phone, setPhone] = useState('');
  const [folder, setFolder] = useState('');
  const [lastBackup, setLastBackup] = useState('');
  const [saving, setSaving] = useState(false);
  const folders = canPickFolder();
  const cfg = getTenantWhatsAppConfig(tenant);
  const silent = cfg.provider !== 'wa_me' && Boolean(cfg.baseUrl);

  useEffect(() => {
    if (!open) return;
    const s = getAutoDailySettings(tenant.id);
    setBackup(s.backup);
    setSummary(s.summary);
    setTime(s.summaryTime);
    setPhone(s.phone || tenant.phone);
    setLastBackup(s.lastBackupDate);
    void getBackupFolder(tenant.id).then((f) => setFolder(f?.name || ''));
    // Load once per opening; later tenant updates must not wipe what is being typed
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const pick = async () => {
    try {
      setFolder((await chooseBackupFolder(tenant.id)).name);
    } catch (err) {
      if ((err as DOMException)?.name !== 'AbortError') showToast('تعذر فتح المجلد. اختر مجلداً آخر.', 'rose');
    }
  };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    if (backup && folders && !folder) {
      showToast('⚠️ اختر مجلد الحفظ أولاً', 'amber');
      return;
    }
    setSaving(true);
    try {
      let saved = false;
      if (backup && folders) {
        // Save one now, so the owner knows the folder works
        if (!(await allowBackupFolder(tenant.id))) throw new Error('لم يُسمح بالحفظ في المجلد');
        saved = (await runBackup(tenant)) === 'saved';
      }
      const before = getAutoDailySettings(tenant.id);
      patchAutoDailySettings(tenant.id, {
        backup,
        summary,
        summaryTime: time,
        phone: phone.trim(),
        // Start from the next summary time, not from a day that already passed
        ...(summary && !before.summary ? { lastSummaryDate: latestSummaryDate(new Date(), time) } : {}),
      });
      showToast(saved ? '✅ تم الحفظ، وأول نسخة احتياطية موجودة الآن في المجلد' : '✅ تم الحفظ', 'forest');
      onClose();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر الحفظ', 'rose');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="⏰ الملخص والنسخة اليومية"
      subtitle="يعملان من هذا الجهاز فقط. فعّلهما على جهاز واحد يُفتح عليه النظام كل يوم."
      maxWidthClass="max-w-md"
      busy={saving}
    >
      <form onSubmit={save} className="space-y-4 text-sm">
        <section className="border border-gray-200 rounded-2xl p-3 space-y-3">
          <label className="flex items-center gap-2 font-extrabold text-gray-900">
            <input type="checkbox" name="auto_backup" checked={backup} onChange={(e) => setBackup(e.target.checked)} className="w-4 h-4" />
            نسخة احتياطية كل يوم
          </label>
          {backup &&
            (folders ? (
              <>
                <div className="flex items-center justify-between gap-2">
                  <p className="font-bold text-gray-800">{folder ? `المجلد: ${folder}` : 'لم تختر مجلداً بعد'}</p>
                  <button type="button" onClick={() => void pick()} className="btn btn-secondary btn-sm">
                    {folder ? 'تغيير' : 'اختيار مجلد'}
                  </button>
                </div>
                <p className="text-xs text-gray-600">
                  الأفضل مجلد داخل Google Drive أو OneDrive، حتى تبقى النسخة لو تعطل الجهاز. يُحتفظ بآخر {KEEP_BACKUPS} نسخة.
                  النسخة فيها كل بيانات المحل، فلا تشارك المجلد مع أحد.
                </p>
              </>
            ) : (
              <p className="text-xs text-gray-600">
                هذا المتصفح لا يحفظ وحده. سيظهر لك كل يوم زر واحد لحفظ النسخة. للحفظ بدون ضغط استخدم Chrome أو Edge على الكمبيوتر.
              </p>
            ))}
          {lastBackup && (
            <p className="text-xs font-bold text-gray-700">
              آخر نسخة: {lastBackup === toLocalDateIso() ? 'اليوم' : lastBackup}
            </p>
          )}
        </section>

        <section className="border border-gray-200 rounded-2xl p-3 space-y-3">
          <label className="flex items-center gap-2 font-extrabold text-gray-900">
            <input type="checkbox" name="auto_summary" checked={summary} onChange={(e) => setSummary(e.target.checked)} className="w-4 h-4" />
            ملخص المبيعات كل يوم
          </label>
          {summary && (
            <>
              <div className="grid grid-cols-2 gap-3">
                <label className="block font-bold text-gray-800">
                  الوقت
                  <input type="time" name="summary_time" required value={time} onChange={(e) => setTime(e.target.value)} className={inputCls} />
                </label>
                <label className="block font-bold text-gray-800">
                  رقم واتساب
                  <input type="tel" name="summary_phone" required dir="ltr" value={phone} onChange={(e) => setPhone(e.target.value)} className={inputCls} />
                </label>
              </div>
              <p className="text-xs text-gray-600">
                {silent
                  ? 'يُرسل وحده على واتساب.'
                  : 'يظهر لك جاهزاً على الشاشة، وترسله على واتساب بضغطة. للإرسال بدون ضغط فعّل خدمة الإرسال من «أتمتة واتساب».'}{' '}
                لو كان النظام مغلقاً وقتها، يخرج الملخص عند أول فتح.
              </p>
            </>
          )}
        </section>

        <button type="submit" disabled={saving} className="btn btn-primary btn-lg w-full">
          {saving ? 'جاري الحفظ...' : 'حفظ'}
        </button>
      </form>
    </Modal>
  );
}
