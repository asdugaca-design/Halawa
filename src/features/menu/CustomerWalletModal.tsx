import { useEffect, useState } from 'react';
import { Modal } from '../../components/ui/Modal';
import {
  getDefaultWalletPassConfig,
  type WalletPassConfig,
} from '../../contracts/types';
import { getCustomerLoyaltyTier, normalizePhoneKey } from '../../services/formatters';
import { lookupPublicCustomerLoyalty } from './publicMenuHelpers';

export interface WalletTenantSummary {
  id: string;
  name_ar: string;
  logo_url: string;
  logo_emoji: string;
  primary_color: string;
  accent_color: string;
  wallet_pass?: WalletPassConfig | null;
}

interface CustomerWalletModalProps {
  open: boolean;
  onClose: () => void;
  tenant: WalletTenantSummary;
  initialName?: string;
  initialPhone?: string;
  overridePoints?: number;
  overrideVisits?: number;
  onNotify?: (msg: string) => void;
}

const GUEST_PROFILE_KEY = 'nuzum_guest_profile_v1';

function hexToRgbString(hex: string): string {
  const clean = String(hex || '#1E4D3B').replace('#', '');
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean.padEnd(6, '0').slice(0, 6);
  const pr = parseInt(full.slice(0, 2), 16);
  const pg = parseInt(full.slice(2, 4), 16);
  const pb = parseInt(full.slice(4, 6), 16);
  const r = Number.isNaN(pr) ? 30 : pr;
  const g = Number.isNaN(pg) ? 77 : pg;
  const b = Number.isNaN(pb) ? 59 : pb;
  return `rgb(${r}, ${g}, ${b})`;
}

export function haversineDistanceMeters(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  const toRad = (v: number) => (v * Math.PI) / 180;
  const R = 6371000;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

export function buildApplePassSpec(params: {
  wp: WalletPassConfig;
  tenant: WalletTenantSummary;
  customerName: string;
  customerPhone: string;
  points: number;
  visits: number;
}) {
  const { wp, tenant, customerName, customerPhone, points, visits } = params;
  const cleanPhone = normalizePhoneKey(customerPhone) || 'GUEST';
  const target = Math.max(3, wp.stampsTarget || 8);
  return {
    formatVersion: 1,
    passTypeIdentifier: wp.applePassTypeId || 'pass.com.nuzum.loyalty',
    serialNumber: `LOY-${tenant.id}-${cleanPhone}`,
    teamIdentifier: wp.appleTeamId || 'YOUR_TEAM_ID',
    organizationName: tenant.name_ar,
    description: wp.title || 'بطاقة الولاء الرقمية',
    backgroundColor: hexToRgbString(wp.bgColor || '#1E4D3B'),
    foregroundColor: hexToRgbString(wp.textColor || '#FFFFFF'),
    labelColor: hexToRgbString(wp.accentColor || '#D97706'),
    maxDistance: Number(wp.radiusMeters) || 100,
    locations: [
      {
        latitude: Number.isFinite(Number(wp.latitude)) ? Number(wp.latitude) : 26.326,
        longitude: Number.isFinite(Number(wp.longitude)) ? Number(wp.longitude) : 43.975,
        relevantText: wp.geofenceMessage || `أهلاً وسهلاً بك في ${tenant.name_ar}!`,
      },
    ],
    barcode: {
      message: `LOY-${cleanPhone}`,
      format: 'PKBarcodeFormatQR',
      messageEncoding: 'iso-8859-1',
    },
    storeCard: {
      headerFields: [{ key: 'points', label: 'النقاط', value: points }],
      primaryFields: [
        { key: 'holder', label: wp.title, value: customerName || 'عضو مميز' },
      ],
      secondaryFields: [
        {
          key: 'stamps',
          label: 'الأختام',
          value: `${visits > 0 && visits % target === 0 ? target : visits % target} / ${target}`,
        },
        { key: 'reward', label: 'المكافأة', value: wp.rewardText || '' },
      ],
    },
  };
}

export function buildGoogleWalletSpec(params: {
  wp: WalletPassConfig;
  tenant: WalletTenantSummary;
  customerName: string;
  customerPhone: string;
  points: number;
}) {
  const { wp, tenant, customerName, customerPhone, points } = params;
  const cleanPhone = normalizePhoneKey(customerPhone) || 'GUEST';
  const issuer = wp.googleIssuerId || 'YOUR_ISSUER_ID';
  const classId = `${issuer}.${wp.googleClassId || 'nuzum_loyalty_v1'}`;
  return {
    id: `${issuer}.LOY_${tenant.id}_${cleanPhone}`,
    classId,
    state: 'ACTIVE',
    accountId: cleanPhone,
    accountName: customerName || 'عضو مميز',
    hexBackgroundColor: wp.bgColor || '#1E4D3B',
    loyaltyPoints: {
      label: 'النقاط',
      balance: { int: points },
    },
    barcode: {
      type: 'QR_CODE',
      value: `LOY-${cleanPhone}`,
      alternateText: `LOY-${cleanPhone}`,
    },
    locations: [
      {
        latitude: Number.isFinite(Number(wp.latitude)) ? Number(wp.latitude) : 26.326,
        longitude: Number.isFinite(Number(wp.longitude)) ? Number(wp.longitude) : 43.975,
      },
    ],
    messages: [
      {
        header: tenant.name_ar,
        body: wp.geofenceMessage || 'أهلاً وسهلاً بك في مطعمنا!',
        messageType: 'TEXT_AND_NOTIFY',
      },
    ],
  };
}

export function CustomerWalletModal({
  open,
  onClose,
  tenant,
  initialName = '',
  initialPhone = '',
  overridePoints,
  overrideVisits,
  onNotify,
}: CustomerWalletModalProps) {
  const wp: WalletPassConfig = {
    ...getDefaultWalletPassConfig(tenant.name_ar, tenant.primary_color, tenant.accent_color),
    ...(tenant.wallet_pass || {}),
  };

  const [name, setName] = useState(initialName);
  const [phone, setPhone] = useState(initialPhone);
  const [points, setPoints] = useState(overridePoints ?? 0);
  const [visits, setVisits] = useState(overrideVisits ?? 0);
  const [qrUrl, setQrUrl] = useState('');
  const [walletBusy, setWalletBusy] = useState(false);
  const [proxState, setProxState] = useState<{
    tone: 'emerald' | 'blue' | 'amber';
    text: string;
  } | null>(null);

  const isPreviewMode = overridePoints !== undefined && overrideVisits !== undefined;

  useEffect(() => {
    if (!open) return;
    setProxState(null);
    let savedName = initialName;
    let savedPhone = initialPhone;
    if (!isPreviewMode && !savedName && !savedPhone) {
      try {
        const parsed = JSON.parse(localStorage.getItem(GUEST_PROFILE_KEY) || '{}') as {
          name?: string;
          phone?: string;
        };
        savedName = parsed.name || '';
        savedPhone = parsed.phone || '';
      } catch {
        // Ignore
      }
    }
    setName(savedName);
    setPhone(savedPhone);
  }, [open, initialName, initialPhone, isPreviewMode]);

  const cleanPhone = normalizePhoneKey(phone);
  const serial = cleanPhone ? `LOY-${cleanPhone}` : 'LOY-GUEST';

  useEffect(() => {
    if (!open || isPreviewMode) return;
    if (name.trim() || phone.trim()) {
      try {
        localStorage.setItem(
          GUEST_PROFILE_KEY,
          JSON.stringify({ name: name.trim(), phone: phone.trim() })
        );
      } catch {
        // Ignore
      }
    }
  }, [open, isPreviewMode, name, phone]);

  useEffect(() => {
    if (!open) return;
    if (overridePoints !== undefined && overrideVisits !== undefined) {
      setPoints(overridePoints);
      setVisits(overrideVisits);
      return;
    }
    // Reset prior customer's / tenant's balance immediately before debounced lookup resolves
    setPoints(0);
    setVisits(0);
    if (cleanPhone.length < 7) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void lookupPublicCustomerLoyalty({ tenantId: tenant.id, phone: cleanPhone }).then((res) => {
        if (!cancelled) {
          setPoints(res.points);
          setVisits(res.visits);
        }
      });
    }, 400);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, tenant.id, cleanPhone, overridePoints, overrideVisits]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    import('qrcode')
      .then((QR) =>
        QR.toDataURL(serial, {
          width: 160,
          margin: 1,
          errorCorrectionLevel: 'M',
          color: { dark: '#111827', light: '#FFFFFF' },
        })
      )
      .then((url) => {
        if (!cancelled) setQrUrl(url);
      })
      .catch(() => {
        if (!cancelled) setQrUrl('');
      });
    return () => {
      cancelled = true;
    };
  }, [open, serial]);

  const target = Math.max(3, wp.stampsTarget || 8);
  const stampsFilled = visits > 0 && visits % target === 0 ? target : visits % target;
  const tierLabel = getCustomerLoyaltyTier(points).label;

  const notify = (msg: string) => {
    onNotify?.(msg);
  };

  const downloadCardPng = (silent = false) => {
    try {
      const canvas = document.createElement('canvas');
      canvas.width = 760;
      canvas.height = 460;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const grad = ctx.createLinearGradient(0, 0, 760, 460);
      grad.addColorStop(0, wp.bgColor || '#1E4D3B');
      grad.addColorStop(1, '#0F172A');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, 760, 460);

      ctx.fillStyle = wp.accentColor || '#D97706';
      ctx.fillRect(0, 0, 760, 12);

      ctx.fillStyle = wp.textColor || '#FFFFFF';
      ctx.textAlign = 'right';
      ctx.font = '800 32px Cairo, Tahoma, sans-serif';
      ctx.fillText(wp.title || tenant.name_ar, 715, 76);

      ctx.font = '600 20px Cairo, Tahoma, sans-serif';
      ctx.globalAlpha = 0.88;
      ctx.fillText(`${name.trim() || 'ضيفنا الكريم'}  •  ${phone.trim() || 'عضو مميز'}`, 715, 118);

      ctx.globalAlpha = 1;
      ctx.fillStyle = wp.accentColor || '#D97706';
      ctx.font = '800 42px Cairo, Tahoma, sans-serif';
      ctx.fillText(`${points} نقطة`, 715, 190);

      ctx.fillStyle = wp.textColor || '#FFFFFF';
      ctx.font = '600 18px Cairo, Tahoma, sans-serif';
      ctx.fillText(wp.rewardText || '', 715, 236);

      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(36, 286, 688, 140);

      const finishDownload = () => {
        try {
          ctx.fillStyle = '#111827';
          ctx.font = '800 22px Cairo, Tahoma, sans-serif';
          ctx.fillText(tenant.name_ar, 700, 336);
          ctx.fillStyle = '#4B5563';
          ctx.font = '700 17px monospace';
          ctx.fillText(serial, 700, 372);
          ctx.fillStyle = '#047857';
          ctx.font = '700 15px Cairo, Tahoma, sans-serif';
          ctx.fillText('أبرز هذا الكود للكاشير لاحتساب واستبدال نقاطك', 700, 405);

          const a = document.createElement('a');
          a.href = canvas.toDataURL('image/png');
          a.download = `wallet-pass-${serial}.png`;
          document.body.appendChild(a);
          a.click();
          a.remove();
          if (!silent) notify('⬇️ تم حفظ صورة بطاقة الولاء في جهازك بنجاح!');
        } catch {
          if (!silent) notify('⚠️ تعذر حفظ صورة بطاقة الولاء');
        }
      };

      if (qrUrl) {
        const img = new Image();
        img.onload = () => {
          ctx.drawImage(img, 56, 300, 112, 112);
          finishDownload();
        };
        img.onerror = finishDownload;
        img.src = qrUrl;
      } else {
        finishDownload();
      }
    } catch {
      if (!silent) notify('⚠️ تعذر تجهيز صورة بطاقة الولاء');
    }
  };

  const handleAppleWallet = async () => {
    if (walletBusy) return;
    if (cleanPhone.length < 7) {
      notify('⚠️ أدخل رقم جوالك أولاً لربط البطاقة بنقاطك');
      return;
    }
    const passObj = buildApplePassSpec({
      wp,
      tenant,
      customerName: name.trim() || 'ضيفنا الكريم',
      customerPhone: phone,
      points,
      visits,
    });
    const signerBase = (wp.signerEndpointUrl || '').trim().replace(/\/+$/, '');
    const isSecureSigner =
      Boolean(signerBase) &&
      (/^https:\/\//i.test(signerBase) ||
        /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(signerBase));
    if (isSecureSigner) {
      setWalletBusy(true);
      const ctrl = new AbortController();
      const timeoutId = window.setTimeout(() => ctrl.abort(), 15_000);
      try {
        notify('⏳ جاري توقيع وتوليد ملف Apple Wallet (.pkpass)...');
        const res = await fetch(`${signerBase}/apple`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: ctrl.signal,
          body: JSON.stringify(passObj),
        });
        const ct = (res.headers.get('content-type') || '').toLowerCase();
        if (!res.ok || ct.includes('application/json') || ct.includes('text/html')) {
          throw new Error(`Invalid pass response (${res.status})`);
        }
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${passObj.serialNumber}.pkpass`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 1500);
        notify('✅ تم تحميل بطاقة Apple Wallet (.pkpass) بنجاح!');
        return;
      } catch {
        notify('⚠️ تعذر الاتصال ببوابة التوقيع — تم حفظ البطاقة كصورة جاهزة بديلة');
        downloadCardPng(true);
        return;
      } finally {
        window.clearTimeout(timeoutId);
        setWalletBusy(false);
      }
    } else {
      notify('ℹ️ تم حفظ بطاقتك كصورة جاهزة للاستخدام ومسح الباركود في الكاشير!');
    }
    downloadCardPng(true);
  };

  const handleGoogleWallet = async () => {
    if (walletBusy) return;
    if (cleanPhone.length < 7) {
      notify('⚠️ أدخل رقم جوالك أولاً لربط البطاقة بنقاطك');
      return;
    }
    const gObj = buildGoogleWalletSpec({
      wp,
      tenant,
      customerName: name.trim() || 'ضيفنا الكريم',
      customerPhone: phone,
      points,
    });
    const signerBase = (wp.signerEndpointUrl || '').trim().replace(/\/+$/, '');
    const isSecureSigner =
      Boolean(signerBase) &&
      (/^https:\/\//i.test(signerBase) ||
        /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(signerBase));
    if (isSecureSigner) {
      setWalletBusy(true);
      const ctrl = new AbortController();
      const timeoutId = window.setTimeout(() => ctrl.abort(), 15_000);
      try {
        notify('⏳ جاري إنشاء رابط الحفظ في Google Wallet...');
        const res = await fetch(`${signerBase}/google`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: ctrl.signal,
          body: JSON.stringify(gObj),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as { saveUrl?: string };
        const saveUrl = data?.saveUrl?.trim() || '';
        // Strictly restrict redirect target to official Google Wallet host (prevents open redirect)
        if (saveUrl && /^https:\/\/pay\.google\.com\//i.test(saveUrl)) {
          const a = document.createElement('a');
          a.href = saveUrl;
          a.target = '_blank';
          a.rel = 'noopener noreferrer';
          a.style.display = 'none';
          document.body.appendChild(a);
          a.click();
          a.remove();
          return;
        }
        throw new Error('رابط الحفظ غير صالح');
      } catch {
        notify('⚠️ تعذر الاتصال ببوابة Google Wallet — تم حفظ البطاقة كصورة بديلة');
        downloadCardPng(true);
        return;
      } finally {
        window.clearTimeout(timeoutId);
        setWalletBusy(false);
      }
    } else {
      notify('ℹ️ تم حفظ بطاقتك الرقمية كصورة جاهزة للاستخدام!');
    }
    downloadCardPng(true);
  };

  const handleCheckProximity = () => {
    const targetLat = Number(wp.latitude);
    const targetLng = Number(wp.longitude);
    if (
      !Number.isFinite(targetLat) ||
      !Number.isFinite(targetLng) ||
      (targetLat === 0 && targetLng === 0)
    ) {
      setProxState({
        tone: 'amber',
        text: '⚠️ لم يتم ضبط إحداثيات موقع المطعم بعد — تواصل مع إدارة المتجر.',
      });
      return;
    }
    if (!navigator.geolocation) {
      setProxState({
        tone: 'amber',
        text: `⚠️ المتصفح لا يدعم تحديد الموقع — رسالة القرب المفعّلة: «${wp.geofenceMessage}»`,
      });
      return;
    }
    setProxState({
      tone: 'blue',
      text: '📡 جاري قياس المسافة الفعلية بينك وبين موقع المطعم...',
    });
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const dist = haversineDistanceMeters(
          pos.coords.latitude,
          pos.coords.longitude,
          targetLat,
          targetLng
        );
        const radius = Number(wp.radiusMeters) || 100;
        if (dist <= radius) {
          setProxState({
            tone: 'emerald',
            text: `🔔 أنت داخل نطاق الترحيب (${dist} متر)! — ${wp.geofenceMessage}`,
          });
          if ('Notification' in window && Notification.permission === 'granted') {
            try {
              new Notification(tenant.name_ar, { body: wp.geofenceMessage });
            } catch {
              // Some mobile browsers require ServiceWorkerRegistration.showNotification
            }
          }
        } else {
          const distText = dist >= 1000 ? `${(dist / 1000).toFixed(2)} كم` : `${dist} متر`;
          setProxState({
            tone: 'blue',
            text: `📍 المسافة الحالية للمطعم: ${distText} • سيظهر لك الإشعار تلقائياً عند الاقتراب ضمن ${radius} متر: «${wp.geofenceMessage}»`,
          });
        }
      },
      () => {
        setProxState({
          tone: 'amber',
          text: `📍 لم يتم السماح بقراءة GPS — عند إضافة البطاقة للمحفظة سيظهر إشعار القفل تلقائياً ضمن ${wp.radiusMeters || 100}م: «${wp.geofenceMessage}»`,
        });
      },
      { enableHighAccuracy: true, timeout: 8000 }
    );
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      busy={walletBusy}
      title="💳 بطاقة الولاء الرقمية"
      subtitle="أضفها لمحفظة جوالك واكسب نقاطاً وإشعارات عند زيارتنا"
      maxWidthClass="max-w-md"
    >
      <div className="space-y-4 text-xs">
        <div className="grid grid-cols-2 gap-2 bg-stoneBg p-3 rounded-2xl border border-gray-200">
          <div>
            <label className="block text-[10px] font-bold text-gray-600 mb-0.5">الاسم</label>
            <input name="customer_wallet_modal_text_1"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="اسمك الكريم"
              className="w-full h-9 px-2.5 bg-white border border-gray-200 rounded-xl font-bold focus:outline-none focus:border-forest"
            />
          </div>
          <div>
            <label className="block text-[10px] font-bold text-gray-600 mb-0.5">
              رقم الجوال (لحساب نقاطك) *
            </label>
            <input name="customer_wallet_modal_tel_2"
              type="tel"
              dir="ltr"
              inputMode="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="05XXXXXXXX"
              className="w-full h-9 px-2.5 bg-white border border-gray-200 rounded-xl font-mono font-bold text-right focus:outline-none focus:border-forest"
            />
          </div>
        </div>

        <div
          className="rounded-3xl p-5 shadow-xl space-y-3.5"
          style={{
            background: `linear-gradient(135deg, ${wp.bgColor || '#1E4D3B'}, #0F172A)`,
            color: wp.textColor || '#FFFFFF',
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-11 h-11 rounded-2xl bg-white/15 flex items-center justify-center text-2xl overflow-hidden shrink-0">
                {tenant.logo_url ? (
                  <img
                    src={tenant.logo_url}
                    alt={tenant.name_ar}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  tenant.logo_emoji || '🌿'
                )}
              </div>
              <div className="min-w-0">
                <p className="font-extrabold text-sm truncate">{wp.title || tenant.name_ar}</p>
                <p className="text-[11px] opacity-85 truncate">
                  {name.trim() || (cleanPhone ? phone : 'ضيفنا الكريم')}
                </p>
              </div>
            </div>
            <span className="px-2.5 py-1 rounded-full bg-white/15 text-[10px] font-extrabold shrink-0">
              {tierLabel}
            </span>
          </div>

          <div className="bg-black/15 rounded-2xl p-3 space-y-2">
            <div className="flex items-center justify-between">
              <div>
                <span className="block text-[10px] opacity-75">نقاطك المتاحة</span>
                <strong className="text-xl font-extrabold">{points} نقطة</strong>
              </div>
              <div className="text-left">
                <span className="block text-[10px] opacity-75">الزيارات / الأختام</span>
                <strong className="text-base font-extrabold">
                  {stampsFilled} / {target}
                </strong>
              </div>
            </div>
            <div className="flex items-center gap-1 flex-wrap">
              {Array.from({ length: target }, (_, i) =>
                i < stampsFilled ? (
                  <span
                    key={i}
                    className="w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-extrabold text-white"
                    style={{ backgroundColor: wp.accentColor || '#D97706' }}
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
            {wp.rewardText && (
              <p className="text-[11px] font-bold opacity-95 pt-1 border-t border-white/15">
                {wp.rewardText}
              </p>
            )}
          </div>

          <div className="bg-white text-gray-900 rounded-2xl p-3 flex items-center justify-between gap-3">
            <div className="space-y-0.5 text-right">
              <p className="text-[10px] font-bold text-gray-500">أبرِز الكود للكاشير عند الطلب</p>
              <p className="font-mono font-extrabold text-xs text-gray-900" dir="ltr">
                {serial}
              </p>
              <p className="text-[9px] text-emerald-700 font-bold">
                📍 إشعار ترحيب تلقائي قرب الفرع
              </p>
            </div>
            <div className="w-20 h-20 shrink-0 flex items-center justify-center">
              {qrUrl ? (
                <img src={qrUrl} alt={serial} className="w-20 h-20 rounded" />
              ) : (
                <span className="text-[10px] text-gray-400">QR</span>
              )}
            </div>
          </div>
        </div>

        <div className="space-y-2">
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              disabled={walletBusy}
              onClick={() => void handleAppleWallet()}
              className="py-2.5 px-3 rounded-2xl bg-black hover:bg-slate-800 disabled:opacity-60 text-white font-extrabold text-xs flex items-center justify-center gap-1.5"
            >
              <span></span>
              <span>{walletBusy ? '⏳ ...' : 'Apple Wallet'}</span>
            </button>
            <button
              type="button"
              disabled={walletBusy}
              onClick={() => void handleGoogleWallet()}
              className="py-2.5 px-3 rounded-2xl bg-slate-800 hover:bg-slate-900 disabled:opacity-60 text-white font-extrabold text-xs flex items-center justify-center gap-1.5"
            >
              <span>G</span>
              <span>{walletBusy ? '⏳ ...' : 'Google Wallet'}</span>
            </button>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => downloadCardPng(false)}
              className="btn btn-primary btn-md"
            >
              <span>⬇️</span>
              <span>حفظ البطاقة كصورة</span>
            </button>
            <button
              type="button"
              onClick={handleCheckProximity}
              className="btn btn-soft btn-md"
            >
              <span>📍</span>
              <span>فحص القرب والإشعار</span>
            </button>
          </div>

          {proxState && (
            <div
              className={`rounded-2xl p-3 text-xs font-bold border ${
                proxState.tone === 'emerald'
                  ? 'bg-emerald-50 border-emerald-400 text-emerald-900'
                  : proxState.tone === 'amber'
                  ? 'bg-amber-50 border-amber-300 text-amber-950'
                  : 'bg-blue-50 border-blue-200 text-blue-900'
              }`}
            >
              {proxState.text}
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}
