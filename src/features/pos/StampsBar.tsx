import type { StampResult } from '../../services/stamps';

interface Props {
  phone: string;
  onPhone: (phone: string) => void;
  saved: number;
  target: number;
  result: StampResult;
  useFree: boolean;
  onUseFree: (use: boolean) => void;
  formatPrice: (n: number) => string;
}

export function StampsBar({ phone, onPhone, saved, target, result, useFree, onUseFree, formatPrice }: Props) {
  if (result.eligible === 0) return null;
  const known = phone.trim() !== '';
  const after = Math.max(0, saved + result.earned - result.used);
  return (
    <div className="rounded-xl border border-gray-200 bg-stoneBg px-2.5 py-2 space-y-1.5 text-xs font-bold text-gray-800">
      <div className="flex items-center gap-2">
        <label htmlFor="pos-stamps-phone" className="shrink-0">🎫 الأختام</label>
        <input
          id="pos-stamps-phone"
          type="tel"
          dir="ltr"
          value={phone}
          onChange={(e) => onPhone(e.target.value)}
          placeholder="جوال العميل"
          className="h-9 min-w-0 flex-1 rounded-xl border border-gray-200 bg-white px-2.5"
        />
      </div>
      {known && (
        <div className="flex flex-wrap items-center justify-between gap-2" aria-live="polite">
          <span>
            {useFree && result.canUse
              ? `واحد مجاني (وفّر ${formatPrice(result.discount)})، ويبقى معه ${after} من ${target}`
              : `بعد هذا الطلب يصبح معه ${after} من ${target}`}
          </span>
          {result.canUse && (
            <button type="button" aria-pressed={useFree} onClick={() => onUseFree(!useFree)} className={`btn btn-sm ${useFree ? 'btn-accent' : 'btn-primary'}`}>
              {useFree ? 'إلغاء المجاني' : '🎁 أعطه المجاني الآن'}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
