import { getChannelOptions, isAppChannel } from '../../services/channels';
import type { Tenant } from '../../contracts/types';

interface Props {
  tenant: Tenant;
  value: string;
  onChange: (channel: string) => void;
}

/** How the order reached the shop. Own channels are buttons; delivery apps share one list to save space */
export function ChannelPicker({ tenant, value, onChange }: Props) {
  const options = getChannelOptions(tenant);
  const own = options.filter((o) => !isAppChannel(o.id));
  const apps = options.filter((o) => isAppChannel(o.id));
  return (
    <div role="group" aria-label="نوع الطلب" className="flex flex-wrap items-center gap-1.5">
      <div className="segmented-group">
        {own.map((o) => (
          <button
            key={o.id}
            type="button"
            aria-pressed={value === o.id}
            onClick={() => onChange(o.id)}
            className={`segmented-item !h-9 !px-2.5 ${value === o.id ? 'is-active' : ''}`}
          >
            {o.icon} {o.name}
          </button>
        ))}
      </div>
      {apps.length > 0 && (
        <select
          name="pos_channel_app"
          aria-label="تطبيق التوصيل"
          value={isAppChannel(value) ? value : ''}
          onChange={(e) => onChange(e.target.value || own[0].id)}
          className={`h-9 rounded-xl border px-2 text-xs font-extrabold ${
            isAppChannel(value) ? 'border-forest bg-forest text-white' : 'border-gray-200 bg-white text-gray-700'
          }`}
        >
          <option value="">📲 تطبيق توصيل</option>
          {apps.map((a) => (
            <option key={a.id} value={a.id}>{a.name}</option>
          ))}
        </select>
      )}
    </div>
  );
}
