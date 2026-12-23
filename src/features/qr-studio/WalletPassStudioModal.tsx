import { useEffect, useRef, useState } from 'react';
import { Modal } from '../../components/ui';
import {
  getDefaultWalletPassConfig,
  type WalletPassConfig,
} from '../../contracts/types';
import { db, writeWithOutbox } from '../../db/dexie';
import { playPagerChime } from '../../services/sound';
import { useAuthStore } from '../../stores/authStore';
import { useSyncStore } from '../../stores/syncStore';
import { useUiStore } from '../../stores/uiStore';
import {
  buildApplePassSpec,
  buildGoogleWalletSpec,
  CustomerWalletModal,
} from '../menu/CustomerWalletModal';

const WORKER_STARTER_CODE = `// Cloudflare Worker (Free Tier: 100,000 req/day)
// POST /google -> signs Google Wallet Loyalty JWT with Service Account RSA key
// POST /apple  -> signs pass.json + manifest.json + WWDR cert into .pkpass ZIP
export default {
  async fetch(request, env) {
    const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type' };
    if (request.method === 'OPTIONS') return new Response(null, { headers: cors });
    const url = new URL(request.url);
    const payload = await request.json();
    // 1. Validate customer phone, points, & geofence { latitude, longitude, relevantText }
    // 2. Sign with env.GOOGLE_SA_PRIVATE_KEY (RS256) or env.APPLE_PASS_P12_BASE64
    // 3. Return { saveUrl: 'https://pay.google.com/gp/v/save/' + jwt } or .pkpass binary
    return Response.json({ ok: true, endpoint: url.pathname, received: payload.serialNumber || payload.id }, { headers: cors });
  }
};`;

function downloadJsonSpecFile(filename: string, obj: unknown) {
  const blob = new Blob([JSON.stringify(obj, null, 2)], {
    type: 'application/json;charset=utf-8',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export function WalletPassStudioModal({
  open,
  onClose,
  inline = false,
}: {
  open: boolean;
  onClose: () => void;
  inline?: boolean;
}) {
  const activeTenant = useAuthStore((s) => s.activeTenant);
  const activeStaff = useAuthStore((s) => s.activeStaff);
  const isSuperAdmin = useAuthStore((s) => s.isSuperAdmin);
  const reloadPlanMatrixAndTenants = useAuthStore((s) => s.reloadPlanMatrixAndTenants);
  const refreshStats = useSyncStore((s) => s.refreshStats);
  const showToast = useUiStore((s) => s.showToast);

  const [tab, setTab] = useState<'design' | 'connect'>('design');
  const [draft, setDraft] = useState<WalletPassConfig>(() => getDefaultWalletPassConfig());
  const [latText, setLatText] = useState('26.326');
  const [lngText, setLngText] = useState('43.975');
  const [stampsText, setStampsText] = useState('8');
  const [mapsLinkInput, setMapsLinkInput] = useState('');
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [pingAnim, setPingAnim] = useState(false);
  const [saving, setSaving] = useState(false);
  const [customerPreviewOpen, setCustomerPreviewOpen] = useState(false);
  const wasOpenRef = useRef(false);
  const pingTimerRef = useRef<number | null>(null);

  const toHex6 = (val: string | undefined, fallback: string): string => {
    const s = String(val || '').trim();
    if (/^#[0-9a-fA-F]{6}$/.test(s)) return s;
    if (/^#[0-9a-fA-F]{3}$/.test(s)) {
      return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`;
    }
    return fallback;
  };

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      setCustomerPreviewOpen(false);
      if (pingTimerRef.current !== null) {
        window.clearTimeout(pingTimerRef.current);
        pingTimerRef.current = null;
      }
      setPingAnim(false);
      return;
    }
    if (wasOpenRef.current || !activeTenant) return;
    wasOpenRef.current = true;
    const init = {
      ...getDefaultWalletPassConfig(
        activeTenant.name_ar,
        activeTenant.primary_color,
        activeTenant.accent_color
      ),
      ...(activeTenant.wallet_pass || {}),
    };
    setDraft(init);
    setLatText(String(init.latitude ?? 26.326));
    setLngText(String(init.longitude ?? 43.975));
    setStampsText(String(init.stampsTarget ?? 8));
    setTab('design');
    setMapsLinkInput('');
  }, [open, activeTenant]);

  useEffect(() => {
    setCustomerPreviewOpen(false);
  }, [activeTenant?.id]);

  useEffect(() => {
    return () => {
      if (pingTimerRef.current !== null) {
        window.clearTimeout(pingTimerRef.current);
        pingTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    import('qrcode')
      .then((QR) =>
        QR.toDataURL('LOY-0551234567', {
          width: 120,
          margin: 1,
          errorCorrectionLevel: 'M',
          color: { dark: '#111827', light: '#FFFFFF' },
        })
      )
      .then((url) => {
        if (!cancelled) setQrDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setQrDataUrl('');
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  if (!activeTenant) return null;

  const updateField = <K extends keyof WalletPassConfig>(key: K, val: WalletPassConfig[K]) => {
    setDraft((prev) => ({ ...prev, [key]: val }));
  };

  const handleSave = async () => {
    if (saving) return;
    if (!isSuperAdmin && activeStaff?.role !== 'owner') {
      showToast('⚠️ حفظ إعدادات بطاقة المحفظة متاح لمالك المنشأة فقط', 'amber');
      return;
    }
    const parsedLat = Number(latText);
    const parsedLng = Number(lngText);
    if (latText.trim() === '' || !Number.isFinite(parsedLat) || parsedLat < -90 || parsedLat > 90) {
      showToast('⚠️ خط العرض (Latitude) يجب أن يكون بين -90 و 90', 'amber');
      return;
    }
    if (lngText.trim() === '' || !Number.isFinite(parsedLng) || parsedLng < -180 || parsedLng > 180) {
      showToast('⚠️ خط الطول (Longitude) يجب أن يكون بين -180 و 180', 'amber');
      return;
    }
    const trimmedSigner = (draft.signerEndpointUrl || '').trim();
    if (
      trimmedSigner &&
      !/^https:\/\//i.test(trimmedSigner) &&
      !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(trimmedSigner)
    ) {
      showToast('⚠️ رابط بوابة التوقيع يجب أن يبدأ بـ https:// (أو localhost للتطوير)', 'amber');
      return;
    }
    const tid = activeTenant.id;
    setSaving(true);
    try {
      const parsedStamps = Number(stampsText);
      const clean: WalletPassConfig = {
        ...draft,
        title: draft.title.trim() || `نادي ولاء ${activeTenant.name_ar}`,
        stampsTarget: Math.max(
          3,
          Math.min(12, Math.round(Number.isFinite(parsedStamps) ? parsedStamps : 8))
        ),
        radiusMeters: Math.max(50, Math.min(1000, Number(draft.radiusMeters) || 100)),
        latitude: Number(parsedLat.toFixed(6)),
        longitude: Number(parsedLng.toFixed(6)),
        signerEndpointUrl: trimmedSigner,
        applePassTypeId: (draft.applePassTypeId || '').trim(),
        appleTeamId: (draft.appleTeamId || '').trim(),
        googleIssuerId: (draft.googleIssuerId || '').trim(),
        googleClassId: (draft.googleClassId || '').trim(),
      };
      const nowIso = new Date().toISOString();
      const freshTenant = (await db.tenants.get(tid)) || activeTenant;
      const updated = {
        ...freshTenant,
        wallet_pass: clean,
        updated_at: nowIso,
      };
      await writeWithOutbox({
        table: db.tenants,
        record: updated,
        tenantId: tid,
        entityType: 'tenant',
        outboxPayload: { id: tid, wallet_pass: clean, updated_at: nowIso },
      });
      if (useAuthStore.getState().activeTenant?.id === tid) {
        useAuthStore.setState({ activeTenant: updated });
      }
      await reloadPlanMatrixAndTenants();
      await refreshStats();
      showToast('✅ تم حفظ إعدادات بطاقة المحفظة وإشعار القرب', 'forest');
      onClose();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر حفظ إعدادات المحفظة', 'rose');
    } finally {
      setSaving(false);
    }
  };

  const detectCurrentGps = () => {
    if (!navigator.geolocation) {
      showToast('⚠️ المتصفح لا يدعم تحديد الموقع الجغرافي (GPS)', 'amber');
      return;
    }
    showToast('📍 جاري التقاط إحداثيات موقع المطعم...', 'forest');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const lat = Number(pos.coords.latitude.toFixed(6));
        const lng = Number(pos.coords.longitude.toFixed(6));
        setDraft((prev) => ({ ...prev, latitude: lat, longitude: lng }));
        setLatText(String(lat));
        setLngText(String(lng));
        showToast('✅ تم التقاط إحداثيات موقع الفرع بنجاح!', 'forest');
      },
      () =>
        showToast(
          '⚠️ تعذر قراءة الموقع — اسمح بصلاحية الموقع أو أدخل الإحداثيات يدوياً',
          'rose'
        ),
      { enableHighAccuracy: true, timeout: 8000 }
    );
  };

  const parseMapsUrl = () => {
    const raw = mapsLinkInput.trim();
    if (!raw) return;
    const m =
      raw.match(/@(-?\d+\.\d+),\s*(-?\d+\.\d+)/) ||
      raw.match(/[?&]q=(-?\d+\.\d+),\s*(-?\d+\.\d+)/) ||
      raw.match(/(-?\d+\.\d+),\s*(-?\d+\.\d+)/);
    if (!m) {
      showToast('⚠️ لم يتم العثور على إحداثيات (lat,lng) داخل الرابط', 'amber');
      return;
    }
    const lat = Number(Number(m[1]).toFixed(6));
    const lng = Number(Number(m[2]).toFixed(6));
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      showToast('⚠️ الإحداثيات المستخرجة خارج النطاق الجغرافي الصحيح', 'amber');
      return;
    }
    setDraft((prev) => ({ ...prev, latitude: lat, longitude: lng }));
    setLatText(String(lat));
    setLngText(String(lng));
    showToast('✅ تم استخراج إحداثيات الموقع من رابط الخريطة', 'forest');
  };

  const simulateWelcomePing = () => {
    playPagerChime(activeTenant.sound_enabled ?? true);
    setPingAnim(true);
    if (pingTimerRef.current !== null) {
      window.clearTimeout(pingTimerRef.current);
    }
    pingTimerRef.current = window.setTimeout(() => {
      pingTimerRef.current = null;
      setPingAnim(false);
    }, 1400);
    if ('Notification' in window) {
      const fireNotif = () => {
        try {
          new Notification(activeTenant.name_ar, { body: draft.geofenceMessage });
        } catch {
          // Mobile browsers may require SW notification
        }
      };
      if (Notification.permission === 'granted') {
        fireNotif();
      } else if (Notification.permission !== 'denied') {
        void Notification.requestPermission()
          .then((perm) => {
            if (perm === 'granted') fireNotif();
          })
          .catch(() => {});
      }
    }
    showToast(`📍 إشعار القرب: ${draft.geofenceMessage}`, 'forest');
  };

  const targetStamps = Math.max(3, Math.min(12, Number(draft.stampsTarget) || 8));

  const innerContent = (
        <div className="space-y-4 text-xs">
          <div className="segmented-group">
            <button
              type="button"
              onClick={() => setTab('design')}
              className={`segmented-item ${tab === 'design' ? 'is-active' : ''}`}
            >
              🎨 التصميم وإشعار القرب (GPS)
            </button>
            <button
              type="button"
              onClick={() => setTab('connect')}
              className={`segmented-item ${tab === 'connect' ? 'is-active' : ''}`}
            >
              🔌 الربط الفعلي (Apple & Google API + Worker)
            </button>
          </div>

          {tab === 'design' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
              {/* Left Controls (7 cols) */}
              <div className="lg:col-span-7 space-y-3.5">
                <label className="flex items-center justify-between bg-forest-soft/60 border border-forest/25 rounded-2xl p-3.5 cursor-pointer">
                  <div>
                    <p className="font-extrabold text-forest">
                      تفعيل زر «بطاقة المحفظة» للزبائن في منيو QR
                    </p>
                    <p className="text-[11px] text-gray-600">
                      يسمح لكل زبون بإصدار بطاقته الرقمية وحفظ نقاطه وباركوده الخاص
                    </p>
                  </div>
                  <input name="wallet_pass_studio_modal_checkbox_1"
                    type="checkbox"
                    checked={draft.enabled}
                    onChange={(e) => updateField('enabled', e.target.checked)}
                    className="w-5 h-5 accent-forest rounded"
                  />
                </label>

                <div className="bg-stoneBg rounded-2xl p-3.5 border border-gray-200 space-y-3">
                  <p className="font-extrabold text-gray-800">🏷️ نصوص ومظهر البطاقة داخل المحفظة:</p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div>
                      <label className="block text-[11px] font-bold text-gray-600 mb-1">
                        عنوان البطاقة
                      </label>
                      <input name="wallet_pass_studio_modal_text_2"
                        type="text"
                        value={draft.title}
                        onChange={(e) => updateField('title', e.target.value)}
                        className="w-full h-9 px-3 bg-white border border-gray-200 rounded-xl font-bold"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-gray-600 mb-1">
                        نص المكافأة الظاهر على البطاقة
                      </label>
                      <input name="wallet_pass_studio_modal_text_3"
                        type="text"
                        value={draft.rewardText}
                        onChange={(e) => updateField('rewardText', e.target.value)}
                        className="w-full h-9 px-3 bg-white border border-gray-200 rounded-xl font-bold"
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    <label className="bg-white rounded-xl p-2 border border-gray-200 flex items-center justify-between">
                      <span className="font-bold text-gray-700">الخلفية</span>
                      <input name="wallet_pass_studio_modal_color_4"
                        type="color"
                        value={toHex6(draft.bgColor, '#1E4D3B')}
                        onChange={(e) => updateField('bgColor', e.target.value)}
                      />
                    </label>
                    <label className="bg-white rounded-xl p-2 border border-gray-200 flex items-center justify-between">
                      <span className="font-bold text-gray-700">التمييز</span>
                      <input name="wallet_pass_studio_modal_color_5"
                        type="color"
                        value={toHex6(draft.accentColor, '#D97706')}
                        onChange={(e) => updateField('accentColor', e.target.value)}
                      />
                    </label>
                    <label className="bg-white rounded-xl p-2 border border-gray-200 flex items-center justify-between">
                      <span className="font-bold text-gray-700">النص</span>
                      <input name="wallet_pass_studio_modal_color_6"
                        type="color"
                        value={toHex6(draft.textColor, '#FFFFFF')}
                        onChange={(e) => updateField('textColor', e.target.value)}
                      />
                    </label>
                    <div>
                      <label className="block text-[10px] font-bold text-gray-500 mb-0.5">
                        عدد الأختام
                      </label>
                      <input name="wallet_pass_studio_modal_number_7"
                        type="number"
                        min={3}
                        max={12}
                        step={1}
                        dir="ltr"
                        value={stampsText}
                        onChange={(e) => {
                          setStampsText(e.target.value);
                          const n = Number(e.target.value);
                          if (Number.isFinite(n) && n >= 3 && n <= 12) {
                            updateField('stampsTarget', Math.round(n));
                          }
                        }}
                        className="w-full h-8 px-2 bg-white border border-gray-200 rounded-xl font-extrabold text-center"
                      />
                    </div>
                  </div>
                </div>

                <div className="bg-amber-50/70 rounded-2xl p-3.5 border border-amber-200 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-extrabold text-amber-950">
                      📍 إشعار القرب الجغرافي على شاشة القفل (Geofencing):
                    </p>
                    <button
                      type="button"
                      onClick={detectCurrentGps}
                      className="btn btn-accent btn-sm"
                    >
                      📍 التقاط موقعي الحالي
                    </button>
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-amber-950 mb-1">
                      رسالة الترحيب التلقائية عند اقتراب العميل من المكان (relevantText):
                    </label>
                    <input name="wallet_pass_studio_modal_text_8"
                      type="text"
                      maxLength={140}
                      value={draft.geofenceMessage}
                      onChange={(e) => updateField('geofenceMessage', e.target.value)}
                      className="w-full h-9 px-3 bg-white border border-amber-300 rounded-xl font-bold"
                    />
                    <div className="flex flex-wrap gap-1.5 mt-1.5">
                      {(
                        [
                          [
                            'ترحيب مطعم',
                            'أهلاً وسهلاً بك! أنت بالقرب من مطعمنا — تفضّل واطلب وجبتك الآن 🍽️✨',
                          ],
                          [
                            'ترحيب مقهى',
                            'قهوتك تنتظرك! ☕ مرّ علينا الحين واستفد من نقاط ولائك',
                          ],
                          [
                            'ترحيب بعرض',
                            'أهلاً وسهلاً! تفضّل لدينا خصم خاص لحاملي البطاقة اليوم 🎁',
                          ],
                        ] as const
                      ).map(([lbl, msg]) => (
                        <button
                          key={lbl}
                          type="button"
                          onClick={() => updateField('geofenceMessage', msg)}
                          className="px-2 py-0.5 rounded-lg bg-white hover:bg-forest hover:text-white text-gray-700 border border-amber-200 text-[10px] font-bold"
                        >
                          {lbl}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <div>
                      <label className="block text-[10px] font-bold text-gray-600 mb-0.5">
                        خط العرض (Latitude)
                      </label>
                      <input name="wallet_pass_studio_modal_text_9"
                        type="text"
                        inputMode="decimal"
                        dir="ltr"
                        value={latText}
                        onChange={(e) => {
                          setLatText(e.target.value);
                          const n = Number(e.target.value);
                          if (e.target.value.trim() !== '' && Number.isFinite(n)) updateField('latitude', n);
                        }}
                        className="w-full h-8 px-2.5 bg-white border border-gray-200 rounded-xl font-mono font-bold"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold text-gray-600 mb-0.5">
                        خط الطول (Longitude)
                      </label>
                      <input name="wallet_pass_studio_modal_text_10"
                        type="text"
                        inputMode="decimal"
                        dir="ltr"
                        value={lngText}
                        onChange={(e) => {
                          setLngText(e.target.value);
                          const n = Number(e.target.value);
                          if (e.target.value.trim() !== '' && Number.isFinite(n)) updateField('longitude', n);
                        }}
                        className="w-full h-8 px-2.5 bg-white border border-gray-200 rounded-xl font-mono font-bold"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold text-gray-600 mb-0.5">
                        نطاق التنبيه (متر)
                      </label>
                      <select name="wallet_pass_studio_modal_select_11"
                        value={String(draft.radiusMeters)}
                        onChange={(e) => updateField('radiusMeters', Number(e.target.value) || 100)}
                        className="w-full h-8 px-2 bg-white border border-gray-200 rounded-xl font-extrabold"
                      >
                        <option value="100">100 متر (قياسي Apple)</option>
                        <option value="200">200 متر</option>
                        <option value="300">300 متر</option>
                        <option value="500">500 متر</option>
                      </select>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <input name="wallet_pass_studio_modal_text_12"
                      type="text"
                      dir="ltr"
                      value={mapsLinkInput}
                      onChange={(e) => setMapsLinkInput(e.target.value)}
                      placeholder="أو الصق رابط Google Maps لاستخراج الإحداثيات تلقائياً..."
                      className="flex-1 h-8 px-2.5 bg-white border border-gray-200 rounded-xl text-[11px] font-mono"
                    />
                    <button
                      type="button"
                      onClick={parseMapsUrl}
                      className="btn btn-soft btn-sm shrink-0"
                    >
                      استخراج
                    </button>
                  </div>
                </div>
              </div>

              {/* Right Live Preview + Lock Screen Simulator (5 cols) */}
              <div className="lg:col-span-5 space-y-3.5">
                <div
                  className="rounded-3xl p-5 shadow-xl space-y-3"
                  style={{
                    background: `linear-gradient(135deg, ${draft.bgColor || '#1E4D3B'}, #0F172A)`,
                    color: draft.textColor || '#FFFFFF',
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="w-10 h-10 rounded-xl bg-white/15 flex items-center justify-center text-2xl overflow-hidden shrink-0">
                        {activeTenant.logo_url ? (
                          <img
                            src={activeTenant.logo_url}
                            alt={activeTenant.name_ar}
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          activeTenant.logo_emoji || '🌿'
                        )}
                      </div>
                      <div className="min-w-0">
                        <p className="font-extrabold text-sm truncate">
                          {draft.title || activeTenant.name_ar}
                        </p>
                        <p className="text-[10px] opacity-80 truncate">عضو مميز • Loyalty Pass</p>
                      </div>
                    </div>
                    <span className="px-2 py-0.5 rounded-full bg-white/15 text-[10px] font-extrabold">
                      WALLET
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-2 bg-black/15 rounded-2xl p-3">
                    <div>
                      <span className="block text-[10px] opacity-75">رصيد النقاط</span>
                      <strong className="text-xl font-extrabold">45 نقطة</strong>
                    </div>
                    <div className="text-left">
                      <span className="block text-[10px] opacity-75">المستوى</span>
                      <strong className="text-sm font-extrabold">🥈 عضو فضي</strong>
                    </div>
                    <div className="col-span-2 pt-2 border-t border-white/15">
                      <p className="text-[11px] font-bold opacity-95 mb-1.5">{draft.rewardText}</p>
                      <div className="flex items-center gap-1 flex-wrap">
                        {Array.from({ length: targetStamps }, (_, i) =>
                          i < Math.min(5, targetStamps) ? (
                            <span
                              key={i}
                              className="w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-extrabold text-white"
                              style={{ backgroundColor: draft.accentColor || '#D97706' }}
                            >
                              ✓
                            </span>
                          ) : (
                            <span
                              key={i}
                              className="w-5 h-5 rounded-full border border-white/40 bg-white/10 inline-block"
                            />
                          )
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="bg-white text-gray-900 rounded-2xl p-2.5 flex items-center justify-between gap-3">
                    <div className="text-right space-y-0.5">
                      <p className="text-[10px] font-bold text-gray-500">امسح الكود عند الكاشير</p>
                      <p className="font-mono font-extrabold text-xs text-gray-900" dir="ltr">
                        LOY-0551234567
                      </p>
                      <p className="text-[9px] text-gray-400">إشعار تلقائي عند الاقتراب 📍</p>
                    </div>
                    <div className="w-16 h-16 shrink-0 flex items-center justify-center">
                      {qrDataUrl && <img src={qrDataUrl} alt="QR" className="w-16 h-16 rounded" />}
                    </div>
                  </div>
                </div>

                {/* Lock Screen Simulator */}
                <div className="bg-slate-900 text-white rounded-3xl p-4 border border-slate-700 space-y-2.5">
                  <div className="flex items-center justify-between text-[10px] text-slate-400 font-bold">
                    <span>📱 محاكاة شاشة قفل العميل عند الاقتراب</span>
                    <span className="font-mono">الآن • 📍 &lt; {draft.radiusMeters}م</span>
                  </div>
                  <div
                    className={`bg-white/15 border border-white/20 rounded-2xl p-3 flex items-start gap-3 transition-transform ${
                      pingAnim ? 'ring-2 ring-amberAccent scale-[1.02]' : ''
                    }`}
                  >
                    <div
                      className="w-10 h-10 rounded-xl text-white flex items-center justify-center text-xl shrink-0 overflow-hidden"
                      style={{ backgroundColor: draft.bgColor || '#1E4D3B' }}
                    >
                      {activeTenant.logo_url ? (
                        <img
                          src={activeTenant.logo_url}
                          alt={activeTenant.name_ar}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        activeTenant.logo_emoji || '🌿'
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <p className="font-extrabold text-xs truncate">{activeTenant.name_ar}</p>
                        <span className="text-[9px] text-slate-300 shrink-0">Wallet</span>
                      </div>
                      <p className="text-[11px] text-white/95 leading-snug mt-0.5">
                        {draft.geofenceMessage}
                      </p>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={simulateWelcomePing}
                      className="btn btn-accent btn-sm"
                    >
                      🔔 تجربة الإشعار الآن
                    </button>
                    <button
                      type="button"
                      onClick={() => setCustomerPreviewOpen(true)}
                      className="py-2 px-3 rounded-xl bg-white/15 hover:bg-white/25 text-white text-[11px] font-extrabold"
                    >
                      👁️ معاينة شاشة الزبون
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {tab === 'connect' && (
            <div className="space-y-4">
              <div className="bg-amber-50 border border-amber-300 rounded-2xl p-3.5 text-amber-950 space-y-1">
                <p className="font-extrabold">
                  ℹ️ الربط مع Apple Wallet (.pkpass) و Google Wallet API:
                </p>
                <p>
                  • يعمل النظام تلقائياً بوضع البطاقة الرقمية + حفظ PNG + مسح QR في الكاشير + رادار القرب بالمتصفح مجاناً.
                </p>
                <p>
                  • لإصدار ملفات <code>.pkpass</code> موقّعة أو روابط Google Wallet JWT، اربط عنوان Cloudflare Worker أدناه.
                </p>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div className="bg-stoneBg rounded-2xl p-4 border border-gray-200 space-y-3">
                  <p className="font-extrabold text-gray-900">
                    🔌 بيانات بوابة التوقيع السحابية (Cloudflare Worker):
                  </p>
                  <div>
                    <label className="block text-[11px] font-bold text-gray-700 mb-1">
                      رابط بوابة إصدار البطاقات الموقّعة (Pass Signer URL)
                    </label>
                    <input name="wallet_pass_studio_modal_url_13"
                      type="url"
                      dir="ltr"
                      value={draft.signerEndpointUrl}
                      onChange={(e) => updateField('signerEndpointUrl', e.target.value)}
                      placeholder="https://nuzum-wallet.yourname.workers.dev"
                      className="w-full h-9 px-3 bg-white border border-gray-200 rounded-xl font-mono"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label className="block text-[11px] font-bold text-gray-700 mb-1">
                        Apple Pass Type ID
                      </label>
                      <input name="wallet_pass_studio_modal_text_14"
                        type="text"
                        dir="ltr"
                        value={draft.applePassTypeId}
                        onChange={(e) => updateField('applePassTypeId', e.target.value)}
                        className="w-full h-9 px-3 bg-white border border-gray-200 rounded-xl font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-gray-700 mb-1">
                        Apple Team ID
                      </label>
                      <input name="wallet_pass_studio_modal_text_15"
                        type="text"
                        dir="ltr"
                        maxLength={10}
                        value={draft.appleTeamId}
                        onChange={(e) => updateField('appleTeamId', e.target.value)}
                        placeholder="AB12CD34EF"
                        className="w-full h-9 px-3 bg-white border border-gray-200 rounded-xl font-mono"
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label className="block text-[11px] font-bold text-gray-700 mb-1">
                        Google Wallet Issuer ID
                      </label>
                      <input name="wallet_pass_studio_modal_text_16"
                        type="text"
                        dir="ltr"
                        value={draft.googleIssuerId}
                        onChange={(e) => updateField('googleIssuerId', e.target.value)}
                        placeholder="3388000000022XXXXXX"
                        className="w-full h-9 px-3 bg-white border border-gray-200 rounded-xl font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-gray-700 mb-1">
                        Google Loyalty Class ID
                      </label>
                      <input name="wallet_pass_studio_modal_text_17"
                        type="text"
                        dir="ltr"
                        value={draft.googleClassId}
                        onChange={(e) => updateField('googleClassId', e.target.value)}
                        className="w-full h-9 px-3 bg-white border border-gray-200 rounded-xl font-mono"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => {
                        downloadJsonSpecFile(
                          'pass.json',
                          buildApplePassSpec({
                            wp: draft,
                            tenant: activeTenant,
                            customerName: 'ضيفنا الكريم',
                            customerPhone: '0551234567',
                            points: 45,
                            visits: 5,
                          })
                        );
                        showToast('⬇️ تم تحميل ملف Apple Wallet pass.json', 'forest');
                      }}
                      className="btn btn-secondary btn-md"
                    >
                      ⬇️ Apple pass.json
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        downloadJsonSpecFile(
                          'google-wallet-loyalty-object.json',
                          buildGoogleWalletSpec({
                            wp: draft,
                            tenant: activeTenant,
                            customerName: 'ضيفنا الكريم',
                            customerPhone: '0551234567',
                            points: 45,
                          })
                        );
                        showToast('⬇️ تم تحميل ملف Google Wallet JSON', 'forest');
                      }}
                      className="btn btn-primary btn-md"
                    >
                      ⬇️ Google Wallet JSON
                    </button>
                  </div>
                </div>

                <div className="bg-stoneBg rounded-2xl p-4 border border-gray-200 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <p className="font-extrabold text-gray-900">
                      ☁️ كود Cloudflare Worker جاهز (100k طلب/يوم):
                    </p>
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
                          await navigator.clipboard.writeText(WORKER_STARTER_CODE);
                          showToast('✅ تم نسخ كود Cloudflare Worker', 'forest');
                        } catch {
                          showToast('⚠️ تعذر النسخ التلقائي — حدد الكود وانسخه يدوياً', 'amber');
                        }
                      }}
                      className="btn btn-soft btn-sm"
                    >
                      نسخ الكود
                    </button>
                  </div>
                  <pre
                    dir="ltr"
                    className="bg-gray-900 text-emerald-300 p-3 rounded-xl text-[10px] font-mono max-h-56 overflow-auto leading-relaxed select-all"
                  >
                    {WORKER_STARTER_CODE}
                  </pre>
                </div>
              </div>
            </div>
          )}

          <div className="flex items-center justify-between pt-3 border-t border-gray-200">
            <span className="text-[11px] font-bold text-gray-500">
              يُحفظ التصميم وإحداثيات الموقع لكل منشأة بشكل مستقل
            </span>
            <div className="flex items-center gap-2">
              <button type="button" onClick={onClose} className="btn btn-ghost btn-md">
                إلغاء
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleSave()}
                className="btn btn-primary btn-md"
              >
                {saving ? 'جاري الحفظ...' : '✅ حفظ وإغلاق'}
              </button>
            </div>
          </div>
        </div>
  );

  return (
    <>
      {inline ? (
        <div className="bg-white rounded-2xl border border-gray-200 p-5 space-y-4">
          <div className="border-b border-gray-100 pb-3">
            <h2 className="text-base font-extrabold text-gray-900">
              💳 استوديو بطاقة المحفظة الذكية وإشعار القرب (Apple / Google Wallet)
            </h2>
            <p className="text-xs text-gray-500">
              بطاقة ولاء يضيفها الزبون لمحفظة جواله وتُظهر إشعار الترحيب تلقائياً عند اقترابه من الفرع
            </p>
          </div>
          {innerContent}
        </div>
      ) : (
        <Modal
          open={open}
          onClose={onClose}
          title="💳 استوديو بطاقة المحفظة الذكية وإشعار القرب (Apple / Google Wallet)"
          subtitle="بطاقة ولاء يضيفها الزبون لمحفظة جواله وتُظهر إشعار الترحيب تلقائياً عند اقترابه من الفرع"
          maxWidthClass="max-w-4xl"
        >
          {innerContent}
        </Modal>
      )}

      <CustomerWalletModal
        open={open && customerPreviewOpen}
        onClose={() => setCustomerPreviewOpen(false)}
        tenant={{ ...activeTenant, wallet_pass: draft }}
        overridePoints={45}
        overrideVisits={5}
        onNotify={(m) => showToast(m, 'forest')}
      />
    </>
  );
}
