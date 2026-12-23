import { Modal } from '../../components/ui';
import { DEFAULT_SUPPORT_WHATSAPP, SAAS_FEATURE_CATALOG } from '../../contracts/constants';
import {
  getActiveTenantLimits,
  getEffectiveSubscriptionStatus,
  getPlanLabelAr,
  getSubscriptionStatusLabel,
  resolveTenantFeatures,
} from '../../services/entitlements';
import { openExternalLinkSafely } from '../../services/formatters';
import { formatMoney } from '../../services/mathEngine';
import { useAuthStore } from '../../stores/authStore';

export function PlanAndFeatureModals() {
  const activeTenant = useAuthStore((s) => s.activeTenant);
  const branches = useAuthStore((s) => s.branches);
  const staffList = useAuthStore((s) => s.staffList);
  const planMatrix = useAuthStore((s) => s.planMatrix);
  const isSuperAdmin = useAuthStore((s) => s.isSuperAdmin);
  const superAdminConfig = useAuthStore((s) => s.superAdminConfig);
  const myPlanModalOpen = useAuthStore((s) => s.myPlanModalOpen);
  const setMyPlanModalOpen = useAuthStore((s) => s.setMyPlanModalOpen);
  const lockedModalFeature = useAuthStore((s) => s.lockedModalFeature);
  const quotaLockInfo = useAuthStore((s) => s.quotaLockInfo);
  const closeFeatureLockedModal = useAuthStore((s) => s.closeFeatureLockedModal);

  const supportPhone =
    (superAdminConfig?.support_whatsapp || DEFAULT_SUPPORT_WHATSAPP).replace(/[^0-9]/g, '') ||
    DEFAULT_SUPPORT_WHATSAPP;

  const openSupportWhatsApp = (subject: string) => {
    const msg = `مرحباً إدارة نظام حلويات POS SaaS،\nالمنشأة: ${activeTenant?.name_ar || '-'}\nالمستخدم: ${activeTenant?.slug || '-'}\nالطلب: ${subject}`;
    openExternalLinkSafely(`https://wa.me/${supportPhone}?text=${encodeURIComponent(msg)}`);
  };

  const featInfo = lockedModalFeature
    ? SAAS_FEATURE_CATALOG.find((f) => f.key === lockedModalFeature)
    : null;

  const lim = getActiveTenantLimits(activeTenant, planMatrix);
  const featuresMap = resolveTenantFeatures(activeTenant, planMatrix);
  const statusInfo = activeTenant
    ? getSubscriptionStatusLabel(getEffectiveSubscriptionStatus(activeTenant))
    : null;

  return (
    <>
      {/* My Plan & Features Modal */}
      <Modal
        open={myPlanModalOpen && Boolean(activeTenant)}
        onClose={() => setMyPlanModalOpen(false)}
        title="📦 باقة اشتراك المنشأة والمميزات المتاحة"
        subtitle={activeTenant ? `${activeTenant.name_ar} • ${getPlanLabelAr(activeTenant.plan_id)}` : ''}
        maxWidthClass="max-w-lg"
      >
        {activeTenant && (
          <div className="space-y-4">
            <div className="bg-stoneBg rounded-2xl p-3.5 border border-gray-200 flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-sm font-extrabold text-forest">
                  {getPlanLabelAr(activeTenant.plan_id)} —{' '}
                  {formatMoney(lim.monthly_price, 'SAR', 'ر.س')} / شهرياً
                </p>
                <p className="text-[11px] text-gray-600 mt-0.5">
                  تاريخ الانتهاء: <span className="font-mono font-bold">{activeTenant.expires_at}</span>
                </p>
              </div>
              {statusInfo && (
                <span className={`px-2.5 py-0.5 rounded-full text-[11px] font-extrabold ${statusInfo.badgeClass}`}>
                  {statusInfo.label}
                </span>
              )}
            </div>

            <div className="grid grid-cols-3 gap-2.5 text-center">
              <div className="bg-stoneBg rounded-2xl p-3 border border-gray-200">
                <span className="block text-[10px] text-gray-600 font-bold">🏬 الفروع</span>
                <strong className="text-sm font-extrabold text-forest">
                  {branches.length} / {lim.max_branches}
                </strong>
              </div>
              <div className="bg-stoneBg rounded-2xl p-3 border border-gray-200">
                <span className="block text-[10px] text-gray-600 font-bold">🍔 أقصى أصناف</span>
                <strong className="text-sm font-extrabold text-forest">{lim.max_products}</strong>
              </div>
              <div className="bg-stoneBg rounded-2xl p-3 border border-gray-200">
                <span className="block text-[10px] text-gray-600 font-bold">👥 الموظفون</span>
                <strong className="text-sm font-extrabold text-forest">
                  {staffList.length} / {lim.max_staff}
                </strong>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
              {SAAS_FEATURE_CATALOG.map((f) => {
                const enabled = Boolean(featuresMap[f.key]);
                return (
                  <div
                    key={f.key}
                    className={`px-3 py-2 rounded-xl border flex items-center justify-between gap-2 ${
                      enabled
                        ? 'bg-emerald-50/70 border-emerald-200 text-emerald-950'
                        : 'bg-gray-50 border-gray-200 text-gray-600'
                    }`}
                  >
                    <span className="font-bold truncate">
                      {f.icon} {f.name}
                    </span>
                    <span className="text-xs font-extrabold shrink-0">{enabled ? '✅ متاح' : '🔒 مقفل'}</span>
                  </div>
                );
              })}
            </div>

            {!isSuperAdmin && (
              <button
                type="button"
                onClick={() => openSupportWhatsApp('طلب ترقية الباقة أو تجديد الاشتراك')}
                className="btn btn-primary btn-md w-full"
              >
                <span>💬</span>
                <span>تواصل مع الدعم لترقية الباقة عبر واتساب</span>
              </button>
            )}
          </div>
        )}
      </Modal>

      {/* Feature / Quota Locked Modal */}
      <Modal
        open={Boolean(lockedModalFeature || quotaLockInfo)}
        onClose={closeFeatureLockedModal}
        title={
          quotaLockInfo
            ? `⚠️ تم الوصول للحد الأقصى لعدد ${quotaLockInfo.entityLabel}`
            : featInfo
            ? `🔒 ${featInfo.name}`
            : '🔒 ميزة غير مفعّلة في باقتك'
        }
        maxWidthClass="max-w-md"
      >
        <div className="space-y-4 text-center">
          <p className="text-xs text-gray-600 leading-relaxed">
            {quotaLockInfo
              ? `باقتك الحالية تسمح بحد أقصى ${quotaLockInfo.max} من ${quotaLockInfo.entityLabel} (المستخدم حالياً: ${quotaLockInfo.current}). قم بترقية الاشتراك لزيادة السعة.`
              : `هذه الميزة غير متاحة حالياً ضمن باقتك (${activeTenant ? getPlanLabelAr(activeTenant.plan_id) : ''}). متوفرة افتراضياً بدءاً من باقة: ${featInfo ? getPlanLabelAr(featInfo.minPlan) : 'احترافي'}.`}
          </p>
          {!isSuperAdmin && (
            <button
              type="button"
              onClick={() =>
                openSupportWhatsApp(
                  quotaLockInfo
                    ? `طلب زيادة الحد الأقصى لـ ${quotaLockInfo.entityLabel}`
                    : featInfo
                    ? `طلب تفعيل ميزة ${featInfo.name}`
                    : 'طلب ترقية الباقة'
                )
              }
              className="btn btn-primary btn-md w-full"
            >
              <span>💬</span>
              <span>طلب الترقية عبر واتساب</span>
            </button>
          )}
        </div>
      </Modal>
    </>
  );
}
