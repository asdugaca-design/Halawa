import { useEffect, type ReactNode } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { DEFAULT_SUPPORT_WHATSAPP } from '../../contracts/constants';
import {
  canManageStaffAccounts,
  canStaffAccessSection,
  checkSectionSubscriptionAccess,
  getDefaultStaffRoute,
  isTenantSuspendedOrExpired,
  type AppSectionKey,
} from '../../services/entitlements';
import { isSectionOn } from '../../services/appPrefs';
import { useAuthStore } from '../../stores/authStore';

interface RouteGuardProps {
  section: AppSectionKey;
  children: ReactNode;
}

export function RouteGuard({ section, children }: RouteGuardProps) {
  const initialized = useAuthStore((s) => s.initialized);
  const bootstrap = useAuthStore((s) => s.bootstrap);
  const session = useAuthStore((s) => s.session);
  const isSuperAdmin = useAuthStore((s) => s.isSuperAdmin);
  const activeTenant = useAuthStore((s) => s.activeTenant);
  const activeStaff = useAuthStore((s) => s.activeStaff);
  const planMatrix = useAuthStore((s) => s.planMatrix);
  const superAdminConfig = useAuthStore((s) => s.superAdminConfig);
  const logout = useAuthStore((s) => s.logout);
  const location = useLocation();
  const navigate = useNavigate();

  useEffect(() => {
    if (!initialized) {
      void bootstrap();
    }
  }, [initialized, bootstrap]);

  if (!initialized) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-stoneBg p-6">
        <div className="bg-white rounded-2xl border border-gray-200 px-6 py-4 text-xs font-extrabold text-forest">
          ⏳ جاري تهيئة الجلسة والبيانات المحلية...
        </div>
      </div>
    );
  }

  if (!session) {
    return <Navigate to="/login" state={{ from: location.pathname }} replace />;
  }

  if (section === 'admin-portal') {
    if (!isSuperAdmin) {
      const home = getDefaultStaffRoute(isSuperAdmin, activeStaff);
      return <Navigate to={home.path} replace />;
    }
    return <>{children}</>;
  }

  if (isSuperAdmin && !activeTenant) {
    return <Navigate to="/admin-portal" replace />;
  }

  // Enforce Tenant Subscription Active Check (non-SuperAdmin)
  if (!isSuperAdmin && activeTenant && isTenantSuspendedOrExpired(activeTenant)) {
    const isSuspended = activeTenant.subscription_status === 'suspended';
    const supportPhone =
      (superAdminConfig?.support_whatsapp || DEFAULT_SUPPORT_WHATSAPP).replace(/[^0-9]/g, '') ||
      DEFAULT_SUPPORT_WHATSAPP;
    const waText = encodeURIComponent(
      `مرحباً إدارة حلويات POS، نرغب بتجديد/تفعيل اشتراك منشأة: ${activeTenant.name_ar}`
    );
    return (
      <div className="max-w-lg mx-auto my-12 bg-white rounded-3xl border border-rose-200 p-6 text-center space-y-4 shadow-sm">
        <div className="w-14 h-14 rounded-2xl bg-rose-50 text-rose-600 mx-auto flex items-center justify-center text-3xl">
          ⛔
        </div>
        <h2 className="font-extrabold text-base text-gray-900">
          {isSuspended ? 'تم إيقاف اشتراك المنشأة مؤقتاً' : 'انتهت صلاحية اشتراك المنشأة'}
        </h2>
        <p className="text-xs text-gray-600 leading-relaxed">
          {isSuspended ? (
            <>
              حساب منشأة <strong>{activeTenant.name_ar}</strong> موقوف مؤقتاً من قبل إدارة النظام.
            </>
          ) : (
            <>
              انتهت صلاحية اشتراك منشأة <strong>{activeTenant.name_ar}</strong> ({activeTenant.expires_at || 'غير محدد'}).
            </>
          )}{' '}
          جميع بياناتك المحلية والسحابية محفوظة بأمان وتعود للعمل فوراً فور إعادة التفعيل أو التجديد.
        </p>
        <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
          <a
            href={`https://wa.me/${supportPhone}?text=${waText}`}
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn-primary btn-md"
          >
            💬 تواصل عبر واتساب للتجديد
          </a>
          <button
            type="button"
            onClick={() => void logout().then(() => navigate('/login', { replace: true }))}
            className="btn btn-secondary btn-md"
          >
            🚪 تسجيل الخروج
          </button>
        </div>
      </div>
    );
  }

  // Enforce RBAC role permission
  if (!canStaffAccessSection(section, isSuperAdmin, activeStaff)) {
    const fallbackRoute = getDefaultStaffRoute(isSuperAdmin, activeStaff);
    if (section === 'pos' && fallbackRoute.section !== 'pos') {
      return <Navigate to={fallbackRoute.path} replace />;
    }
    const canGoFallback =
      fallbackRoute.section !== section &&
      canStaffAccessSection(fallbackRoute.section, isSuperAdmin, activeStaff);
    return (
      <div className="max-w-lg mx-auto my-12 bg-white rounded-3xl border border-rose-200 p-6 text-center space-y-3">
        <div className="w-12 h-12 rounded-2xl bg-rose-50 text-rose-600 mx-auto flex items-center justify-center text-2xl">
          🔒
        </div>
        <h2 className="font-extrabold text-base text-gray-900">
          ليس لديك صلاحية للوصول إلى هذا القسم
        </h2>
        <p className="text-xs text-gray-500">
          حسابك الحالي محصور بالصلاحيات الوظيفية المعتمدة من مدير المنشأة.
        </p>
        <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
          {canGoFallback && (
            <Link to={fallbackRoute.path} className="btn btn-primary btn-md">
              {fallbackRoute.label}
            </Link>
          )}
          <button
            type="button"
            onClick={() => void logout().then(() => navigate('/login', { replace: true }))}
            className="btn btn-secondary btn-md"
          >
            🚪 تبديل الحساب
          </button>
        </div>
      </div>
    );
  }

  // Enforce Subscription Plan feature gate
  // Allow `/shifts?tab=staff` when actor can manage staff accounts even if `shiftsReturns` is disabled
  const isStaffSubTab =
    section === 'shifts' &&
    new URLSearchParams(location.search).get('tab') === 'staff' &&
    canManageStaffAccounts(isSuperAdmin, activeStaff);
  const subCheck = isStaffSubTab
    ? { allowed: true }
    : checkSectionSubscriptionAccess(section, isSuperAdmin, activeTenant, planMatrix);
  if (!subCheck.allowed) {
    const fallbackRoute = getDefaultStaffRoute(isSuperAdmin, activeStaff);
    const canGoFallback =
      fallbackRoute.section !== section &&
      canStaffAccessSection(fallbackRoute.section, isSuperAdmin, activeStaff) &&
      checkSectionSubscriptionAccess(fallbackRoute.section, isSuperAdmin, activeTenant, planMatrix).allowed;
    const supportPhone =
      (superAdminConfig?.support_whatsapp || DEFAULT_SUPPORT_WHATSAPP).replace(/[^0-9]/g, '') ||
      DEFAULT_SUPPORT_WHATSAPP;
    const waText = encodeURIComponent(
      `مرحباً إدارة حلويات POS، نرغب بترقية باقة منشأة: ${activeTenant?.name_ar || ''} لتفعيل المزيد من المميزات`
    );
    return (
      <div className="max-w-lg mx-auto my-10 bg-white rounded-3xl border border-amber-200 p-6 text-center space-y-4 shadow-sm">
        <div className="w-12 h-12 rounded-2xl bg-amber-50 text-amber-700 mx-auto flex items-center justify-center text-2xl">
          📦
        </div>
        <h2 className="font-extrabold text-base text-gray-900">هذه الميزة غير مفعّلة في باقتك الحالية</h2>
        <p className="text-xs text-gray-600 leading-relaxed">
          يرجى ترقية اشتراك المنشأة أو التواصل مع مالك النظام لتفعيل هذه الوحدة.
        </p>
        <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
          {canGoFallback && (
            <Link to={fallbackRoute.path} className="btn btn-primary btn-md">
              {fallbackRoute.label}
            </Link>
          )}
          <a
            href={`https://wa.me/${supportPhone}?text=${waText}`}
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn-secondary btn-md"
          >
            💬 تواصل عبر واتساب للترقية
          </a>
        </div>
      </div>
    );
  }

  if (!isSectionOn(activeTenant, section)) {
    const isOwner = canStaffAccessSection('settings', isSuperAdmin, activeStaff);
    return (
      <div className="max-w-lg mx-auto my-12 bg-white rounded-2xl border border-gray-200 p-6 text-center space-y-3">
        <h2 className="font-extrabold text-base text-gray-900">هذا القسم موقوف</h2>
        <p className="text-sm text-gray-600">
          {isOwner
            ? 'بياناته محفوظة، وتقدر تشغّله من جديد في أي وقت.'
            : 'صاحب المحل أوقفه من الإعدادات.'}
        </p>
        <Link to={isOwner ? '/settings' : '/pos'} className="btn btn-primary btn-md">
          {isOwner ? 'تشغيل وإيقاف المميزات' : 'شاشة الكاشير'}
        </Link>
      </div>
    );
  }

  return <>{children}</>;
}
