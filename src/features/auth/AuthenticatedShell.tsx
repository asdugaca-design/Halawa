import { useEffect } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { AppLayout } from '../../components/layout/AppLayout';
import { DEFAULT_SUPPORT_WHATSAPP } from '../../contracts/constants';
import { setOutboxRuntimeContext } from '../../db/dexie';
import { isTenantSuspendedOrExpired, type AppSectionKey } from '../../services/entitlements';
import { useAuthStore } from '../../stores/authStore';
import { RouteGuard } from './RouteGuard';

export function AuthenticatedLayoutGuard() {
  const initialized = useAuthStore((s) => s.initialized);
  const bootstrap = useAuthStore((s) => s.bootstrap);
  const session = useAuthStore((s) => s.session);
  const isSuperAdmin = useAuthStore((s) => s.isSuperAdmin);
  const activeTenant = useAuthStore((s) => s.activeTenant);
  const superAdminConfig = useAuthStore((s) => s.superAdminConfig);
  const logout = useAuthStore((s) => s.logout);
  const location = useLocation();
  const navigate = useNavigate();

  useEffect(() => {
    if (!initialized) {
      void bootstrap();
    }
  }, [initialized, bootstrap]);

  // Defense-in-depth: re-assert outbox runtime context whenever entering the authenticated shell
  // (protects against standalone screens like /kds-screen/:slug leaving demoMode or another tenant active)
  useEffect(() => {
    if (!initialized || !session) return;
    setOutboxRuntimeContext({
      tenantId: isSuperAdmin
        ? (activeTenant?.id ?? session.preview_tenant_id ?? null)
        : (activeTenant?.id ?? session.tenant_id ?? null),
      demoMode: Boolean(session.demo_mode),
      isSuperAdmin,
    });
  }, [initialized, session, isSuperAdmin, activeTenant?.id]);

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

  if (isSuperAdmin && !activeTenant) {
    return <Navigate to="/admin-portal" replace />;
  }

  if (!isSuperAdmin && !activeTenant) {
    return (
      <main className="min-h-screen bg-stoneBg flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-white rounded-3xl border border-amber-200 p-6 text-center space-y-4 shadow-sm">
          <div className="w-12 h-12 rounded-2xl bg-amber-50 text-amber-600 mx-auto flex items-center justify-center text-2xl">
            ⚠️
          </div>
          <h1 className="font-extrabold text-base text-gray-900">تعذر تحميل بيانات المنشأة النشطة</h1>
          <p className="text-xs text-gray-600 leading-relaxed">
            انتهت صلاحية الجلسة أو تم تحديث بيانات المنشأة. أعد تسجيل الدخول لإعادة المزامنة بأمان.
          </p>
          <button
            type="button"
            onClick={() => void logout().then(() => navigate('/login', { replace: true }))}
            className="btn btn-primary btn-md w-full"
          >
            🔑 العودة لتسجيل الدخول
          </button>
        </div>
      </main>
    );
  }

  // Block the entire AppLayout chrome (header tools, Ctrl+K, studio modals) when tenant is suspended or expired
  if (!isSuperAdmin && activeTenant && isTenantSuspendedOrExpired(activeTenant)) {
    const isSuspended = activeTenant.subscription_status === 'suspended';
    const supportPhone =
      (superAdminConfig?.support_whatsapp || DEFAULT_SUPPORT_WHATSAPP).replace(/[^0-9]/g, '') ||
      DEFAULT_SUPPORT_WHATSAPP;
    const waText = encodeURIComponent(
      `مرحباً إدارة حلويات POS، نرغب بتجديد/تفعيل اشتراك منشأة: ${activeTenant.name_ar}`
    );
    return (
      <main className="min-h-screen bg-stoneBg flex items-center justify-center p-6">
        <div className="max-w-lg w-full bg-white rounded-3xl border border-rose-200 p-6 text-center space-y-4 shadow-sm">
          <div className="w-14 h-14 rounded-2xl bg-rose-50 text-rose-600 mx-auto flex items-center justify-center text-3xl">
            ⛔
          </div>
          <h1 className="font-extrabold text-base text-gray-900">
            {isSuspended ? 'تم إيقاف اشتراك المنشأة مؤقتاً' : 'انتهت صلاحية اشتراك المنشأة'}
          </h1>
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
      </main>
    );
  }

  return <AppLayout />;
}

export function GuardedRoute({
  section,
  children,
}: {
  section: AppSectionKey;
  children: React.ReactNode;
}) {
  return <RouteGuard section={section}>{children}</RouteGuard>;
}

export function ClearStaleAuthOnPublic() {
  useEffect(() => {
    // Public routes remain stateless and completely isolated from staff sessions
  }, []);
  return null;
}

export default AuthenticatedLayoutGuard;
