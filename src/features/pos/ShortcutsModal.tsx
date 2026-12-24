import { Modal } from '../../components/ui';

interface ShortcutsModalProps {
  open: boolean;
  onClose: () => void;
  tablesDisabled?: boolean;
  holdDisabled?: boolean;
}

const SHORTCUTS = [
  { label: 'البحث الشامل والانتقال السريع (Spotlight)', kbd: 'Ctrl+K' },
  { label: 'البحث السريع عن صنف أو باركود', kbd: 'F2 / /' },
  { label: 'إضافة الصنف المطابق من البحث', kbd: 'Enter' },
  { label: 'إعادة طباعة آخر فاتورة', kbd: 'F4' },
  { label: 'إرسال للمطبخ وفتح/تحديث حساب الطاولة', kbd: 'F6' },
  { label: 'تعليق الطلب الحالي', kbd: 'F8' },
  { label: 'إتمام البيع وإصدار الفاتورة', kbd: 'F9 / Ctrl+Enter' },
  { label: 'قفل شاشة الكاشير برمز PIN', kbd: 'F10' },
  { label: 'إغلاق أي نافذة مفتوحة', kbd: 'Esc' },
];

export function ShortcutsModal({ open, onClose, tablesDisabled = false, holdDisabled = false }: ShortcutsModalProps) {
  return (
    <Modal open={open} onClose={onClose} title="⌨️ اختصارات الكاشير السريعة" maxWidthClass="max-w-sm">
      <div className="space-y-2 text-xs">
        {SHORTCUTS.filter((s) => !(tablesDisabled && s.kbd === 'F6') && !(holdDisabled && s.kbd === 'F8')).map((s) => (
          <div key={s.kbd} className="flex items-center justify-between py-2 border-b border-gray-100">
            <span className="font-bold text-gray-700">{s.label}</span>
            <kbd
              dir="ltr"
              className="px-2 py-0.5 rounded-lg bg-stoneBg border border-gray-200 font-mono font-extrabold text-forest"
            >
              {s.kbd}
            </kbd>
          </div>
        ))}
        <div className="pt-3">
          <button type="button" onClick={onClose} className="btn btn-ghost btn-md w-full">
            حسناً
          </button>
        </div>
      </div>
    </Modal>
  );
}
