import { lazy, Suspense } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { ErrorBoundary } from './components/ui/ErrorBoundary';
import { ConfirmDialog } from './components/ui/ConfirmDialog';
import { ToastContainer } from './components/ui/ToastContainer';

const LandingPage = lazy(() => import('./features/marketing/LandingPage'));
const LegalPage = lazy(() => import('./features/marketing/LegalPage'));
const SignupPage = lazy(() => import('./features/auth/SignupPage'));
const LoginPage = lazy(() => import('./features/auth/LoginPage'));
const ResetPasswordPage = lazy(() => import('./features/auth/ResetPasswordPage'));
const AdminPortalPage = lazy(() => import('./features/admin-portal/AdminPortalPage'));
const PosPage = lazy(() => import('./features/pos/PosPage'));
const HomePage = lazy(() => import('./features/start/HomePage'));
const TrainingPage = lazy(() => import('./features/start/TrainingPage'));
const InvoicesPage = lazy(() => import('./features/invoices/InvoicesPage'));
const ShiftsPage = lazy(() => import('./features/shifts-returns-staff/ShiftsPage'));
const KdsInventoryPage = lazy(() => import('./features/kds-pager/KdsInventoryPage'));
const SaasHubPage = lazy(() => import('./features/saas-hub/SaasHubPage'));
const QrStudioPage = lazy(() => import('./features/qr-studio/QrStudioPage'));
const ManagementPage = lazy(() => import('./features/management/ManagementPage'));
const PurchasesPage = lazy(() => import('./features/purchases-suppliers/PurchasesPage'));
const ExpensesPage = lazy(() => import('./features/expenses/ExpensesPage'));
const FeatureSettingsPage = lazy(() => import('./features/settings/FeatureSettingsPage'));
const CloudZatcaPage = lazy(() => import('./features/zatca-escpos/CloudZatcaPage'));

// Strictly isolated public customer menu bundle (< 90 KB gzipped)
const PublicMenuPage = lazy(() => import('./features/menu/PublicMenuPage'));
const B2bPortalPage = lazy(() => import('./features/menu/B2bPortalPage'));
const StandaloneKdsPage = lazy(() => import('./features/kds-pager/StandaloneKdsPage'));
const StandaloneTvPagerPage = lazy(() => import('./features/kds-pager/StandaloneTvPagerPage'));

const AuthenticatedLayoutGuard = lazy(() =>
  import('./features/auth/AuthenticatedShell').then((m) => ({ default: m.AuthenticatedLayoutGuard }))
);
const RouteGuard = lazy(() =>
  import('./features/auth/RouteGuard').then((m) => ({ default: m.RouteGuard }))
);

function RouteLoadingFallback() {
  return (
    <div className="min-h-[240px] flex items-center justify-center p-6">
      <div className="bg-white rounded-2xl border border-gray-200 px-5 py-3 text-xs font-extrabold text-forest">
        ⏳ جاري تحميل الشاشة...
      </div>
    </div>
  );
}

export function App() {
  return (
    <ErrorBoundary scopeName="root">
      <BrowserRouter>
        <Suspense fallback={<RouteLoadingFallback />}>
          <Routes>
            <Route path="/" element={<LandingPage />} />
            <Route path="/privacy" element={<LegalPage mode="privacy" />} />
            <Route path="/terms" element={<LegalPage mode="terms" />} />
            <Route path="/signup" element={<SignupPage />} />
            <Route path="/login" element={<LoginPage />} />
            <Route path="/reset-password" element={<ResetPasswordPage />} />

            <Route
              path="/admin-portal"
              element={
                <RouteGuard section="admin-portal">
                  <AdminPortalPage />
                </RouteGuard>
              }
            />

            {/* Public Customer & Display Routes (isolated from staff shell, Dexie & Supabase upfront) */}
            <Route path="/m/:tenantSlug" element={<PublicMenuPage />} />
            <Route path="/b2b/:tenantSlug" element={<B2bPortalPage />} />
            <Route path="/tv-menu/:tenantSlug" element={<PublicMenuPage initialTvMode />} />
            <Route path="/kds-screen/:tenantSlug" element={<StandaloneKdsPage />} />
            <Route path="/tv-pager/:tenantSlug" element={<StandaloneTvPagerPage />} />

            {/* Authenticated Tenant Shell (lazy-loaded cleanly) */}
            <Route element={<AuthenticatedLayoutGuard />}>
              <Route
                path="/pos"
                element={
                  <RouteGuard section="pos">
                    <PosPage />
                  </RouteGuard>
                }
              />
              <Route
                path="/home"
                element={
                  <RouteGuard section="pos">
                    <HomePage />
                  </RouteGuard>
                }
              />
              <Route
                path="/training"
                element={
                  <RouteGuard section="pos">
                    <TrainingPage />
                  </RouteGuard>
                }
              />
              <Route
                path="/invoices"
                element={
                  <RouteGuard section="invoices">
                    <InvoicesPage />
                  </RouteGuard>
                }
              />
              <Route
                path="/shifts"
                element={
                  <RouteGuard section="shifts">
                    <ShiftsPage />
                  </RouteGuard>
                }
              />
              <Route
                path="/kds"
                element={
                  <RouteGuard section="kds">
                    <KdsInventoryPage />
                  </RouteGuard>
                }
              />
              <Route
                path="/saas-hub"
                element={
                  <RouteGuard section="saas-hub">
                    <SaasHubPage />
                  </RouteGuard>
                }
              />
              <Route
                path="/qr-studio"
                element={
                  <RouteGuard section="qr-studio">
                    <QrStudioPage />
                  </RouteGuard>
                }
              />
              <Route
                path="/management"
                element={
                  <RouteGuard section="management">
                    <ManagementPage />
                  </RouteGuard>
                }
              />
              <Route
                path="/purchases"
                element={
                  <RouteGuard section="purchases">
                    <PurchasesPage />
                  </RouteGuard>
                }
              />
              <Route
                path="/expenses"
                element={
                  <RouteGuard section="expenses">
                    <ExpensesPage />
                  </RouteGuard>
                }
              />
              <Route
                path="/settings"
                element={
                  <RouteGuard section="settings">
                    <FeatureSettingsPage />
                  </RouteGuard>
                }
              />
              <Route
                path="/cloud-zatca"
                element={
                  <RouteGuard section="cloud-zatca">
                    <CloudZatcaPage />
                  </RouteGuard>
                }
              />
            </Route>

            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
        <ToastContainer />
        <ConfirmDialog />
      </BrowserRouter>
    </ErrorBoundary>
  );
}

export default App;
