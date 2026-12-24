import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { ErrorBoundary } from '../ui';
import type { AccountStatementDocument } from '../../contracts/aiTypes';
import { CURRENCY_MAP, SUPPORTED_CURRENCIES, type CurrencyCode } from '../../contracts/constants';
import type { Order } from '../../contracts/types';
import { db, writeWithOutbox } from '../../db/dexie';
import { PlanAndFeatureModals } from '../../features/auth/PlanModals';
import { PosLockOverlay } from '../../features/auth/PosLockOverlay';
import { StaffPinModal } from '../../features/auth/StaffPinModal';
import { MenuDesignerModal } from '../../features/menu-studio/MenuDesignerModal';
import { ReceiptModal } from '../../features/pos/ReceiptModal';
import { WalletPassStudioModal } from '../../features/qr-studio/WalletPassStudioModal';
import {
  canManageStaffAccounts,
  canStaffAccessSection,
  checkSectionSubscriptionAccess,
  getDefaultStaffRoute,
  getPlanLabelAr,
  getRoleLabelAr,
  getSectionKeyFromPathname,
  getTenantDaysUntilExpiry,
  hasStaffPermission,
  hasSubscriptionFeature,
  isKdsOnlyStaff,
  isOwnerOrSuperAdmin,
  type AppSectionKey,
} from '../../services/entitlements';
import { POS_LOCK_PREFIX, TERMINAL_STAFF_PREFIX, useAuthStore } from '../../stores/authStore';
import { useCatalogStore } from '../../stores/catalogStore';
import { useFinanceStore } from '../../stores/financeStore';
import { useOpsStore } from '../../stores/opsStore';
import { usePosStore } from '../../stores/posStore';
import { useSyncStore } from '../../stores/syncStore';
import { useUiStore } from '../../stores/uiStore';
import {
  formatScreenLabelAr,
  subscribeBranchTerminalPresence,
  subscribeLocalBroadcastSync,
  type OnlineTerminal,
} from '../../services/multiTerminalSync';
import { isTauriDesktop } from '../../services/tauriBridge';
import {
  getOfflineLanBootstrap,
  isDesktopAppHost,
  isOfflineLanMode,
  publishActiveTenantMenuToLan,
  syncHostOpsToLan,
} from '../../services/localLanBridge';
import { isFeatureOn, isSectionOn } from '../../services/appPrefs';
import { useAppUpdate } from '../../services/appUpdate';
import { isSweetsOrBakeryBusiness } from '../../services/sweetsMode';
import { hasTour, markTourSeen, startTour, stopTour, wasTourSeen } from '../../services/tours';
import { useViewLevel } from '../../stores/viewLevel';
import { AutoDailyRunner } from './AutoDailyRunner';
import { CommandPaletteModal } from './CommandPaletteModal';

const AiAssistantModal = lazy(() =>
  import('../../features/ai-assistant/AiAssistantModal').then((m) => ({
    default: m.AiAssistantModal,
  }))
);
const AccountStatementModal = lazy(() =>
  import('../../features/ai-assistant/AccountStatementModal').then((m) => ({
    default: m.AccountStatementModal,
  }))
);

interface NavDef {
  to: string;
  section: AppSectionKey;
  icon: string;
  label: string;
}

const HOME_TAB: NavDef = { to: '/home', section: 'pos', icon: '🏠', label: 'البداية' };
const PRIMARY_TABS: NavDef[] = [
  { to: '/pos', section: 'pos', icon: '🖥️', label: 'الكاشير' },
  { to: '/invoices', section: 'invoices', icon: '🧾', label: 'الفواتير' },
  { to: '/kds', section: 'kds', icon: '🧁', label: 'المعمل والمخزون' },
  { to: '/management', section: 'management', icon: '📊', label: 'الحسابات' },
  { to: '/shifts', section: 'shifts', icon: '🔐', label: 'الصندوق' },
];

export function AppLayout() {
  const navigate = useNavigate();
  const location = useLocation();
  const session = useAuthStore((s) => s.session);
  const posLocked = useAuthStore((s) => s.posLocked);
  const activeTenant = useAuthStore((s) => s.activeTenant);
  const tenants = useAuthStore((s) => s.tenants);
  const branches = useAuthStore((s) => s.branches);
  const activeBranch = useAuthStore((s) => s.activeBranch);
  const activeStaff = useAuthStore((s) => s.activeStaff);
  const planMatrix = useAuthStore((s) => s.planMatrix);
  const isSuperAdmin = useAuthStore((s) => s.isSuperAdmin);
  const enterTenantAsSuperAdmin = useAuthStore((s) => s.enterTenantAsSuperAdmin);
  const returnToSuperAdminPortal = useAuthStore((s) => s.returnToSuperAdminPortal);
  const switchActiveBranch = useAuthStore((s) => s.switchActiveBranch);
  const reloadPlanMatrixAndTenants = useAuthStore((s) => s.reloadPlanMatrixAndTenants);
  const setMyPlanModalOpen = useAuthStore((s) => s.setMyPlanModalOpen);
  const openFeatureLockedModal = useAuthStore((s) => s.openFeatureLockedModal);
  const setPosLocked = useAuthStore((s) => s.setPosLocked);
  const logout = useAuthStore((s) => s.logout);
  const ringPagerForOrder = useOpsStore((s) => s.ringPagerForOrder);
  const kdsTickets = useOpsStore((s) => s.kdsTickets);
  const qrPendingOrders = useOpsStore((s) => s.qrPendingOrders);
  const waiterCalls = useOpsStore((s) => s.waiterCalls);
  const products = useCatalogStore((s) => s.products);
  const categories = useCatalogStore((s) => s.categories);

  const darkSlate = useUiStore((s) => s.darkSlate);
  const toggleDarkSlate = useUiStore((s) => s.toggleDarkSlate);
  const showToast = useUiStore((s) => s.showToast);
  const openConfirm = useUiStore((s) => s.openConfirm);

  const online = useSyncStore((s) => s.online);
  const pendingCount = useSyncStore((s) => s.pendingCount);
  const failedCount = useSyncStore((s) => s.failedCount);
  const isSyncing = useSyncStore((s) => s.isSyncing);
  const setOnline = useSyncStore((s) => s.setOnline);
  const refreshStats = useSyncStore((s) => s.refreshStats);
  const syncNow = useSyncStore((s) => s.syncNow);

  const [moreOpen, setMoreOpen] = useState(false);
  const [prefsOpen, setPrefsOpen] = useState(false);
  const [staffModalOpen, setStaffModalOpen] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);
  const [aiAssistantOpen, setAiAssistantOpen] = useState(false);
  const [aiAssistantMounted, setAiAssistantMounted] = useState(false);
  const [activeStatement, setActiveStatement] = useState<AccountStatementDocument | null>(null);
  const [walletStudioOpen, setWalletStudioOpen] = useState(false);
  const [menuDesignerOpen, setMenuDesignerOpen] = useState(false);
  const [globalReceiptOrder, setGlobalReceiptOrder] = useState<Order | null>(null);
  const [onlineTerminals, setOnlineTerminals] = useState<OnlineTerminal[]>([]);
  const inTauriDesktop = isTauriDesktop();

  const moreRef = useRef<HTMLDivElement>(null);
  const prefsRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLElement>(null);
  const mainRef = useRef<HTMLElement>(null);

  // Reset all shell modals/popovers on tenant, branch, staff, or lock transitions
  useEffect(() => {
    setMoreOpen(false);
    setPrefsOpen(false);
    setStaffModalOpen(false);
    setCommandOpen(false);
    setAiAssistantOpen(false);
    setAiAssistantMounted(false);
    setActiveStatement(null);
    setWalletStudioOpen(false);
    setMenuDesignerOpen(false);
    setGlobalReceiptOrder(null);
    if (posLocked) {
      useUiStore.getState().closeConfirm();
    }
  }, [activeTenant?.id, activeBranch?.id, activeStaff?.id, posLocked]);

  // Multi-Cashier Live Presence & Instant Cross-Tab BroadcastChannel Sync
  useEffect(() => {
    if (!activeTenant || !activeBranch) {
      setOnlineTerminals([]);
      return;
    }
    const unsubPresence = subscribeBranchTerminalPresence({
      tenantId: activeTenant.id,
      branchId: activeBranch.id,
      staffName: activeStaff?.name || (isSuperAdmin ? 'مدير المنصة' : 'كاشير'),
      staffRole: activeStaff?.role || (isSuperAdmin ? 'owner' : 'cashier'),
      screen: formatScreenLabelAr(location.pathname),
      isDemo: Boolean(session?.demo_mode),
      onTerminalsChange: setOnlineTerminals,
    });
    const unsubBroadcast = subscribeLocalBroadcastSync(activeTenant.id, (msg) => {
      if (
        msg.entityType === 'production_batch' ||
        msg.entityType === 'pre_order' ||
        msg.entityType === 'waste_log' ||
        msg.entityType === 'expense' ||
        msg.entityType === 'purchase'
      ) {
        void useFinanceStore.getState().loadFinance(activeTenant.id, activeBranch.id);
      } else if (
        msg.entityType === 'raw_material' ||
        msg.entityType === 'product' ||
        msg.entityType === 'inventory_batch'
      ) {
        void useCatalogStore.getState().loadCatalog(activeTenant.id, activeBranch.id);
      } else if (
        msg.entityType === 'order' ||
        msg.entityType === 'kds_ticket' ||
        msg.entityType === 'table_tab' ||
        msg.entityType === 'shift'
      ) {
        void useOpsStore.getState().loadOps(activeTenant.id, activeBranch.id);
      }
    });
    return () => {
      unsubPresence();
      unsubBroadcast();
    };
  }, [
    activeTenant?.id,
    activeBranch?.id,
    activeStaff?.name,
    activeStaff?.role,
    isSuperAdmin,
    location.pathname,
    session?.demo_mode,
  ]);

  // Apply native `inert` to shell chrome and main content while POS is locked
  useEffect(() => {
    if (headerRef.current) {
      (headerRef.current as HTMLElement & { inert: boolean }).inert = posLocked;
    }
    if (mainRef.current) {
      (mainRef.current as HTMLElement & { inert: boolean }).inert = posLocked;
    }
  }, [posLocked]);

  // Keep POS PIN lock & active terminal staff synchronized across browser tabs for the active tenant
  useEffect(() => {
    const tid = activeTenant?.id;
    if (!tid) return;
    const lockKey = `${POS_LOCK_PREFIX}${tid}`;
    const staffKey = `${TERMINAL_STAFF_PREFIX}${tid}`;
    const onStorage = (e: StorageEvent) => {
      const authState = useAuthStore.getState();
      if (e.key === staffKey) {
        if (!e.newValue) {
          // Another tab logged out -> lock this tab cleanly
          useAuthStore.setState({ posLocked: true });
          return;
        }
        const matched = authState.staffList.find((s) => s.id === e.newValue && s.active);
        if (matched && !authState.isSuperAdmin) {
          const nextSess =
            authState.session && authState.session.type === 'tenant_staff'
              ? { ...authState.session, staff_id: matched.id }
              : authState.session;
          if (nextSess) {
            try {
              sessionStorage.setItem('nuzum_unified_session_v2', JSON.stringify(nextSess));
            } catch {
              // Ignore
            }
          }
          useAuthStore.setState({ activeStaff: matched, session: nextSess });
          const curSec = getSectionKeyFromPathname(window.location.pathname);
          if (curSec && !canStaffAccessSection(curSec, false, matched)) {
            navigate(getDefaultStaffRoute(false, matched).path, { replace: true });
          }
        }
        return;
      }
      if (e.key === lockKey) {
        if (e.newValue === '1') {
          useAuthStore.setState({ posLocked: true });
        } else {
          // Only unlock peer tab after reconciling to the staff member who unlocked Tab 1
          let nextStaffId: string | null = null;
          try {
            nextStaffId = localStorage.getItem(staffKey);
          } catch {
            nextStaffId = null;
          }
          if (!authState.isSuperAdmin && nextStaffId) {
            const matched = authState.staffList.find((s) => s.id === nextStaffId && s.active);
            if (matched) {
              const nextSess =
                authState.session && authState.session.type === 'tenant_staff'
                  ? { ...authState.session, staff_id: matched.id }
                  : authState.session;
              if (nextSess) {
                try {
                  sessionStorage.setItem('nuzum_unified_session_v2', JSON.stringify(nextSess));
                } catch {
                  // Ignore
                }
              }
              useAuthStore.setState({ activeStaff: matched, session: nextSess, posLocked: false });
              const curSec = getSectionKeyFromPathname(window.location.pathname);
              if (curSec && !canStaffAccessSection(curSec, false, matched)) {
                navigate(getDefaultStaffRoute(false, matched).path, { replace: true });
              }
            } else {
              // Keep locked if peer staff cannot be verified locally
              useAuthStore.setState({ posLocked: true });
            }
          } else if (authState.isSuperAdmin) {
            useAuthStore.setState({ posLocked: false });
          } else {
            // Peer tab logged out (cleared both staffKey and lockKey) -> keep locked
            useAuthStore.setState({ posLocked: true });
          }
        }
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [activeTenant?.id, navigate]);

  useEffect(() => {
    void refreshStats();
    if (typeof navigator === 'undefined' || navigator.onLine) {
      void syncNow(false);
    }
    const onOnline = () => {
      setOnline(true);
      showToast('🟢 عاد الاتصال بالإنترنت — جاري مزامنة العمليات المعلقة...', 'forest');
      void syncNow(true);
    };
    const onOffline = () => {
      setOnline(false);
      showToast('🟠 انقطع الاتصال — يعمل النظام محلياً بأمان (Offline-First)', 'amber');
    };
    const retryInterval = window.setInterval(() => {
      if (navigator.onLine && useSyncStore.getState().pendingCount > 0 && !useSyncStore.getState().isSyncing) {
        void syncNow(false);
      }
    }, 45_000);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.clearInterval(retryInterval);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [refreshStats, setOnline, showToast, syncNow]);

  useEffect(() => {
    if (activeTenant?.id) {
      usePosStore.getState().syncScope(activeTenant.id, activeBranch?.id ?? null);
    }
  }, [activeTenant?.id, activeBranch?.id]);

  // Publish active tenant menu & live operational updates to the embedded Local LAN server in Offline Desktop Mode
  useEffect(() => {
    if (!isOfflineLanMode() || !activeTenant?.id) return;
    const tid = activeTenant.id;
    const timer = window.setTimeout(() => {
      void publishActiveTenantMenuToLan(tid);
    }, 350);
    return () => window.clearTimeout(timer);
  }, [activeTenant, activeBranch?.id, products, categories]);

  useEffect(() => {
    if (!isOfflineLanMode() || !activeTenant?.id) return;
    const tid = activeTenant.id;
    const timer = window.setTimeout(() => {
      void syncHostOpsToLan({
        tenantId: tid,
        qrOrderUpdates: qrPendingOrders
          .filter((q) => q.tenant_id === tid && q.status !== 'pending')
          .map((q) => ({ id: q.id, status: q.status })),
        waiterCallUpdates: waiterCalls
          .filter((w) => w.tenant_id === tid && w.status !== 'open')
          .map((w) => ({ id: w.id, status: w.status })),
        kdsTickets: kdsTickets.filter((k) => k.tenant_id === tid),
      });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [activeTenant?.id, kdsTickets, qrPendingOrders, waiterCalls]);

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (moreRef.current && !moreRef.current.contains(target)) setMoreOpen(false);
      if (prefsRef.current && !prefsRef.current.contains(target)) setPrefsOpen(false);
    };
    const handleEsc = (e: KeyboardEvent) => {
      // Block all global shortcuts while POS terminal is PIN-locked
      if (useAuthStore.getState().posLocked) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && activeTenant) {
        if (!commandOpen && document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]')) {
          return;
        }
        e.preventDefault();
        setMoreOpen(false);
        setPrefsOpen(false);
        setCommandOpen((v) => !v);
        return;
      }
      if (e.key === 'Escape') {
        setMoreOpen(false);
        setPrefsOpen(false);
        setCommandOpen(false);
      }
      if (e.key === 'F10' && activeTenant) {
        e.preventDefault();
        setCommandOpen(false);
        setAiAssistantOpen(false);
        setActiveStatement(null);
        setWalletStudioOpen(false);
        setMenuDesignerOpen(false);
        setStaffModalOpen(false);
        setGlobalReceiptOrder(null);
        setPosLocked(true);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [activeTenant, commandOpen, setPosLocked]);

  const { simple } = useViewLevel();
  const updateReady = useAppUpdate();
  const staffId = activeStaff?.id;
  const path = location.pathname;
  const pathSection = getSectionKeyFromPathname(path);
  const canLearn =
    hasTour(path) &&
    (!pathSection ||
      (canStaffAccessSection(pathSection, isSuperAdmin, activeStaff) && isSectionOn(activeTenant, pathSection)));
  const learnScreen = () => {
    startTour(path)
      .then((shown) => {
        if (!shown) showToast('انتظر حتى تظهر الشاشة ثم اضغط مرة ثانية', 'amber');
      })
      .catch(() => showToast('تعذر فتح الشرح. تأكد من الإنترنت وحاول مرة ثانية', 'amber'));
  };

  // A beginner sees the explanation by itself once on the start screen and once on the sales screen
  useEffect(() => {
    const firstTime =
      simple && !posLocked && staffId && (path === '/home' || path === '/pos') && !wasTourSeen(staffId, path);
    const timer = firstTime
      ? window.setTimeout(() => {
          if (document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]')) return;
          startTour(path)
            .then((shown) => shown && markTourSeen(staffId, path))
            .catch(() => undefined);
        }, 1500)
      : undefined;
    return () => {
      window.clearTimeout(timer);
      stopTour();
    };
  }, [simple, posLocked, staffId, path]);

  const canMutateTenantSettings = isOwnerOrSuperAdmin(isSuperAdmin, activeStaff);

  const handleCurrencyChange = async (code: CurrencyCode) => {
    if (!activeTenant || !canMutateTenantSettings) return;
    const info = CURRENCY_MAP[code];
    if (!info) return;
    try {
      const fresh = (await db.tenants.get(activeTenant.id)) || activeTenant;
      const nowIso = new Date().toISOString();
      const updated = {
        ...fresh,
        currency_code: info.code,
        currency_symbol: info.symbol,
        updated_at: nowIso,
      };
      await writeWithOutbox({
        table: db.tenants,
        record: updated,
        tenantId: activeTenant.id,
        entityType: 'tenant',
        outboxPayload: {
          id: activeTenant.id,
          currency_code: info.code,
          currency_symbol: info.symbol,
          updated_at: nowIso,
        },
      });
      await reloadPlanMatrixAndTenants();
      await refreshStats();
      showToast(`${info.flag} تم تغيير العملة إلى ${info.nameAr} (${info.symbol})`, 'forest');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر تغيير العملة', 'rose');
    }
  };

  const handleToggleSound = async () => {
    if (!activeTenant || !canMutateTenantSettings) return;
    try {
      const fresh = (await db.tenants.get(activeTenant.id)) || activeTenant;
      const nextSound = !(fresh.sound_enabled ?? true);
      const nowIso = new Date().toISOString();
      const updated = {
        ...fresh,
        sound_enabled: nextSound,
        updated_at: nowIso,
      };
      await writeWithOutbox({
        table: db.tenants,
        record: updated,
        tenantId: activeTenant.id,
        entityType: 'tenant',
        outboxPayload: {
          id: activeTenant.id,
          sound_enabled: nextSound,
          updated_at: nowIso,
        },
      });
      await reloadPlanMatrixAndTenants();
      showToast(nextSound ? '🔊 تم تفعيل أصوات التنبيه' : '🔇 تم كتم أصوات التنبيه', 'forest');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر تحديث إعداد الصوت', 'rose');
    }
  };

  const handleToggleFullscreen = () => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen?.().catch(() => undefined);
    } else {
      document.exitFullscreen?.().catch(() => undefined);
    }
  };

  const performLogoutNow = async () => {
    await logout();
    navigate('/login', { replace: true });
    showToast('🚪 تم تسجيل الخروج بنجاح', 'amber');
  };

  const handleLogout = async () => {
    const curPending = useSyncStore.getState().pendingCount;
    if (!session?.demo_mode && curPending > 0) {
      if (typeof navigator === 'undefined' || navigator.onLine) {
        await syncNow(true);
      }
      const stillPending = useSyncStore.getState().pendingCount;
      if (stillPending > 0) {
        openConfirm({
          title: 'توجد عمليات غير متزامنة',
          message: `يوجد ${stillPending} عملية معلّقة لم تُرفع إلى السحابة بعد. تسجيل الخروج الآن سيبقيها على هذا الجهاز حتى تسجيل الدخول مجدداً. هل تريد المتابعة؟`,
          confirmLabel: 'متابعة تسجيل الخروج',
          danger: true,
          onConfirm: performLogoutNow,
        });
        return;
      }
    }
    await performLogoutNow();
  };

  const activeBranches = branches.filter((b) => b.active);
  const planBadgeMap = { free: 'FREE', basic: 'BASIC', pro: 'PRO', enterprise: 'ENT' };
  const moreDefs: NavDef[] = [
    { to: '/settings', section: 'settings', icon: '🎛️', label: 'تشغيل وإيقاف المميزات' },
    { to: '/saas-hub', section: 'saas-hub', icon: '🏢', label: 'المنشأة والأصناف' },
    { to: '/purchases', section: 'purchases', icon: '🛒', label: 'المشتريات والموردون' },
    { to: '/expenses', section: 'expenses', icon: '💸', label: 'المصروفات' },
    { to: '/cloud-zatca', section: 'cloud-zatca', icon: '🏛️', label: 'الفوترة الإلكترونية والطباعة' },
    { to: '/qr-studio', section: 'qr-studio', icon: '🔳', label: 'باركود المنيو والنسخ الاحتياطي' },
  ];
  const moreItems = moreDefs.filter(
    (item) =>
      canStaffAccessSection(item.section, isSuperAdmin, activeStaff) &&
      isSectionOn(activeTenant, item.section)
  );

  const canManageStaff = canManageStaffAccounts(isSuperAdmin, activeStaff);
  const canManageInventory =
    isSuperAdmin ||
    hasStaffPermission(activeStaff, 'canManageCatalog') ||
    hasStaffPermission(activeStaff, 'canManagePurchases');
  const isSweetsShop = isSweetsOrBakeryBusiness(activeTenant);
  const accessiblePrimaryTabs = (simple ? [HOME_TAB, ...PRIMARY_TABS] : PRIMARY_TABS).filter(
    (tab) =>
      canStaffAccessSection(tab.section, isSuperAdmin, activeStaff) &&
      isSectionOn(activeTenant, tab.section)
  ).map((tab) =>
    tab.section === 'kds'
      ? !canManageInventory
        ? { ...tab, icon: isSweetsShop ? '🧁' : '👨‍🍳', label: 'شاشة التحضير' }
        : { ...tab, icon: isSweetsShop ? '🧁' : '👨‍🍳', label: isSweetsShop ? 'المعمل والمخزون' : 'المطبخ والمخزون' }
      : tab
  );

  return (
    <div className="min-h-screen flex flex-col bg-stoneBg overflow-x-clip">
      {/* Super Admin Preview Banner */}
      {isSuperAdmin && activeTenant && (
        <div className="bg-slate-900 text-amber-200 border-b border-amber-500/40 px-4 py-2 text-xs">
          <div className="max-w-[1440px] mx-auto flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-extrabold">
              <span>👑</span>
              <span>
                وضع معاينة مالك النظام • تتصفح الآن:{' '}
                <strong className="text-white">{activeTenant.name_ar}</strong>
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  returnToSuperAdminPortal();
                  navigate('/admin-portal');
                }}
                className="btn btn-secondary btn-sm"
              >
                ← العودة للوحة مالك النظام
              </button>
              <button type="button" onClick={() => void handleLogout()} className="btn btn-danger-solid btn-sm">
                🚪 خروج
              </button>
            </div>
          </div>
        </div>
      )}

      {updateReady && (
        <div role="status" className="bg-forest text-white">
          <div className="max-w-[1440px] mx-auto px-3 sm:px-4 py-2 flex flex-wrap items-center justify-between gap-2 text-xs font-bold">
            <span>🔄 وصل تحديث جديد للنظام. سلتك الحالية لن تضيع.</span>
            <button type="button" onClick={() => window.location.reload()} className="btn btn-secondary btn-sm">
              تحديث الآن
            </button>
          </div>
        </div>
      )}

      {/* Interactive Demo Mode Banner (Zero Super-Admin exposure, local-only sandbox) */}
      {session?.demo_mode && !isSuperAdmin && (
        <div className="bg-amber-50 border-b border-amber-200 text-amber-950">
          <div className="max-w-[1440px] mx-auto px-3 sm:px-4 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 font-bold">
              <span>🧪</span>
              <span>
                أنت تتصفح الآن <strong>وضع المعاينة التجريبية</strong> (بيانات محلية على جهازك فقط).
              </span>
            </div>
            <button
              type="button"
              onClick={async () => {
                await logout();
                navigate('/signup');
              }}
              className="btn btn-primary btn-sm !whitespace-normal !h-auto py-1.5 sm:!whitespace-nowrap sm:!h-8 sm:py-0"
            >
              🚀 أنشئ حساب مطعمك السحابي مجاناً (7 أيام Enterprise)
            </button>
          </div>
        </div>
      )}

      {/* Active Cloud Trial Countdown Banner */}
      {!session?.demo_mode &&
        !isSuperAdmin &&
        activeTenant &&
        activeTenant.subscription_status === 'trial' && (
          <div className="bg-forest-soft border-b border-forest/20 text-forest">
            <div className="max-w-[1440px] mx-auto px-3 sm:px-4 py-1.5 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 font-extrabold">
                <span>🎁</span>
                <span>
                  فترة التجربة المجانية (باقة {getPlanLabelAr(activeTenant.plan_id)}) — متبقي{' '}
                  {Math.max(0, getTenantDaysUntilExpiry(activeTenant))} يوم (حتى {activeTenant.expires_at})
                </span>
              </div>
              <button
                type="button"
                onClick={() => setMyPlanModalOpen(true)}
                className="btn btn-primary btn-sm !h-7"
              >
                📦 تفاصيل الباقة والترقية
              </button>
            </div>
          </div>
        )}

      {/* Top Matte Navigation Bar */}
      <header ref={headerRef} className="sticky top-0 z-40 bg-white border-b border-gray-200">
        <div className="max-w-[1440px] mx-auto px-2 sm:px-4">
          <div className="flex items-center justify-between h-14 sm:h-16 gap-1.5 sm:gap-2">
            {/* Brand & Tenant/Branch Selector */}
            <div className="flex items-center gap-1.5 sm:gap-2 min-w-0 flex-1 overflow-hidden lg:flex-initial lg:shrink-0">
              <div className="w-8 h-8 sm:w-9 sm:h-9 rounded-xl bg-forest text-white flex items-center justify-center text-base sm:text-lg font-extrabold overflow-hidden shrink-0">
                {activeTenant?.logo_url ? (
                  <img
                    src={activeTenant.logo_url}
                    alt={activeTenant.name_ar}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  activeTenant?.logo_emoji || '🌿'
                )}
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1 sm:gap-1.5 min-w-0">
                  <span className="font-extrabold text-xs sm:text-sm text-forest leading-tight truncate max-w-[84px] sm:max-w-[115px] xl:max-w-[155px]">
                    {activeTenant?.name_ar || 'حلويات POS'}
                  </span>
                  {activeTenant && (
                    <button
                      type="button"
                      onClick={() => setMyPlanModalOpen(true)}
                      title="عرض باقة الاشتراك والمميزات"
                      className="inline-flex items-center px-1 sm:px-1.5 py-0.5 rounded-md bg-forest-soft text-forest text-[9px] sm:text-[10px] font-extrabold shrink-0"
                    >
                      {planBadgeMap[activeTenant.plan_id]}
                    </button>
                  )}
                </div>
                <div className="flex items-center gap-1 mt-0.5">
                  {isSuperAdmin && tenants.length > 0 && (
                    <select name="app_layout_select_1"
                      aria-label="التبديل بين المنشآت"
                      value={activeTenant?.id || ''}
                      onChange={(e) => void enterTenantAsSuperAdmin(e.target.value)}
                      className="text-[10px] font-bold text-gray-600 bg-stoneBg border border-gray-200 rounded-lg px-1.5 py-0.5 max-w-[92px] sm:max-w-[115px] focus:outline-none"
                    >
                      {tenants.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.logo_emoji} {t.name_ar}
                        </option>
                      ))}
                    </select>
                  )}
                  {activeBranches.length > 1 && (
                    <select name="app_layout_select_2"
                      aria-label="التبديل بين فروع المنشأة"
                      value={activeBranch?.id || ''}
                      onChange={(e) => {
                        const nextBranchId = e.target.value;
                        if (activeTenant) {
                          usePosStore.getState().syncScope(activeTenant.id, nextBranchId || null);
                        }
                        void switchActiveBranch(nextBranchId);
                      }}
                      className="text-[10px] font-extrabold text-forest bg-forest-soft border border-forest/20 rounded-lg px-1 sm:px-1.5 py-0.5 max-w-[88px] sm:max-w-[125px] xl:max-w-[145px] min-w-0 truncate focus:outline-none"
                    >
                      {activeBranches.map((b) => (
                        <option key={b.id} value={b.id}>
                          🏬 {b.name}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              </div>
            </div>

            {/* Desktop Primary Navigation Tabs */}
            <nav
              aria-label="التنقل الرئيسي"
              className="hidden lg:flex items-center gap-1 min-w-0 overflow-x-auto no-scrollbar py-1"
            >
              {accessiblePrimaryTabs.map((tab) => {
                const subOk = checkSectionSubscriptionAccess(
                  tab.section,
                  isSuperAdmin,
                  activeTenant,
                  planMatrix
                ).allowed;
                return (
                  <NavLink
                    key={tab.to}
                    to={tab.to}
                    className={({ isActive }) =>
                      `inline-flex items-center gap-1 h-9 px-1.5 xl:px-2 2xl:px-3 rounded-xl text-[11px] xl:text-xs font-extrabold whitespace-nowrap shrink-0 transition-colors ${
                        isActive
                          ? 'bg-forest text-white'
                          : 'text-gray-600 hover:bg-gray-100'
                      } ${!subOk ? 'opacity-60' : ''}`
                    }
                  >
                    <span>{tab.icon}</span>
                    <span>{tab.label}</span>
                  </NavLink>
                );
              })}
            </nav>

            {/* Utility Cluster (Compact on mobile so all controls fit cleanly within 390px) */}
            <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
              {(moreItems.length > 0 || canManageStaff || activeTenant) && (
                <div ref={moreRef} className="relative shrink-0">
                  <button
                    type="button"
                    aria-expanded={moreOpen}
                    aria-label="قائمة المزيد"
                    onClick={() => {
                      setPrefsOpen(false);
                      setMoreOpen((v) => !v);
                    }}
                    className="btn btn-secondary h-8 px-1.5 sm:h-9 sm:px-2.5 rounded-xl text-xs shrink-0"
                  >
                    <span>⚙️</span>
                    <span className="hidden sm:inline">المزيد</span>
                    <span className="text-[10px] opacity-75">▾</span>
                  </button>

                  {moreOpen && (
                    <div className="absolute left-0 mt-2 w-60 max-w-[calc(100vw-1rem)] bg-white rounded-2xl shadow-xl border border-gray-200 p-2 z-50 space-y-1">
                      {canManageStaff && (
                        <Link
                          to="/shifts?tab=staff"
                          onClick={() => setMoreOpen(false)}
                          className="w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl text-xs font-bold text-gray-700 hover:bg-forest-soft hover:text-forest"
                        >
                          <span className="flex items-center gap-2">
                            <span>👥</span>
                            <span>الكاشيرون والموظفون</span>
                          </span>
                        </Link>
                      )}
                      {activeTenant && isFeatureOn(activeTenant, 'qrMenu') && (
                        <Link
                          to={`/m/${encodeURIComponent(activeTenant.slug)}${
                            activeBranch?.id ? `?branch=${encodeURIComponent(activeBranch.id)}` : ''
                          }`}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={() => setMoreOpen(false)}
                          className="w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl text-xs font-bold text-gray-700 hover:bg-gray-100"
                        >
                          <span className="flex items-center gap-2">
                            <span>📱</span>
                            <span>منيو الزبون العام (QR)</span>
                          </span>
                          <span className="text-[10px] text-gray-500">↗</span>
                        </Link>
                      )}
                      {activeTenant && isFeatureOn(activeTenant, 'loyalty') && (isSuperAdmin || hasStaffPermission(activeStaff, 'canManageCatalog')) && (
                        <button
                          type="button"
                          onClick={() => {
                            setMoreOpen(false);
                            if (!isSuperAdmin && !hasSubscriptionFeature(activeTenant, planMatrix, 'walletPass')) {
                              openFeatureLockedModal('walletPass');
                              return;
                            }
                            setWalletStudioOpen(true);
                          }}
                          className="w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl text-xs font-bold text-gray-700 hover:bg-forest-soft hover:text-forest"
                        >
                          <span className="flex items-center gap-2">
                            <span>💳</span>
                            <span>بطاقة المحفظة والولاء (Wallet)</span>
                          </span>
                        </button>
                      )}
                      {canStaffAccessSection('pos', isSuperAdmin, activeStaff) && (
                        <Link
                          to="/training"
                          onClick={() => setMoreOpen(false)}
                          className="w-full flex items-center gap-2 px-3 py-2 rounded-xl text-xs font-bold text-gray-700 hover:bg-stoneBg"
                        >
                          <span>🎓</span>
                          <span>تدريب على البيع (لا يُحفظ)</span>
                        </Link>
                      )}
                      {moreItems.map((item) => (
                        <Link
                          key={item.to}
                          to={item.to}
                          onClick={() => setMoreOpen(false)}
                          className="w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl text-xs font-bold text-gray-700 hover:bg-gray-100"
                        >
                          <span className="flex items-center gap-2">
                            <span>{item.icon}</span>
                            <span>{item.label}</span>
                          </span>
                        </Link>
                      ))}
                      {isDesktopAppHost() && (
                        <button
                          type="button"
                          onClick={() => {
                            setMoreOpen(false);
                            void window.nuzumDesktop?.openLauncher?.();
                          }}
                          className="w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl text-xs font-extrabold text-forest bg-forest-soft/60 hover:bg-forest-soft border-t border-gray-100 mt-1"
                        >
                          <span className="flex items-center gap-2">
                            <span>🖥️</span>
                            <span>
                              {isOfflineLanMode()
                                ? 'الترخيص وبوابة Online / Offline'
                                : 'استدعاء النظام Offline (بدون إنترنت)'}
                            </span>
                          </span>
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}

              {isOfflineLanMode() && (
                <button
                  type="button"
                  onClick={() => void window.nuzumDesktop?.openLauncher?.()}
                  title="الوضع المحلي الأوفلاين — اضغط لعرض كود الجهاز (UID) وتفاصيل الترخيص"
                  className="btn btn-sm h-8 px-2 sm:h-9 sm:px-2.5 rounded-xl text-[11px] font-extrabold bg-emerald-900 text-amber-200 border border-emerald-700 shrink-0"
                >
                  <span>🖥️</span>
                  <span className="hidden md:inline">
                    أوفلاين
                    {getOfflineLanBootstrap()?.license?.daysRemaining
                      ? ` • ${getOfflineLanBootstrap()?.license?.daysRemaining} يوم`
                      : ''}
                  </span>
                </button>
              )}

              {activeTenant && isFeatureOn(activeTenant, 'aiAssistant') && (() => {
                const hasAiAccess =
                  isSuperAdmin || hasSubscriptionFeature(activeTenant, planMatrix, 'aiAssistant');
                return (
                  <button
                    type="button"
                    onClick={() => {
                      if (!hasAiAccess) {
                        openFeatureLockedModal('aiAssistant');
                        return;
                      }
                      setAiAssistantMounted(true);
                      setAiAssistantOpen(true);
                    }}
                    aria-label="المساعد الذكي حلويات AI"
                    title={
                      hasAiAccess
                        ? 'المساعد الذكي (Cloudflare AI)'
                        : 'المساعد الذكي وماسح الفواتير (متاح في باقة المؤسسات Enterprise)'
                    }
                    className={`btn h-8 w-8 px-0 sm:h-9 sm:w-auto sm:px-2 xl:px-2.5 rounded-xl text-xs font-extrabold border shrink-0 transition-colors ${
                      hasAiAccess
                        ? 'bg-forest-soft text-forest border-forest/25 hover:bg-forest hover:text-white'
                        : 'bg-stoneBg text-gray-500 border-gray-200 hover:border-amber-400 hover:text-amber-800'
                    }`}
                  >
                    <span>{hasAiAccess ? '✨' : '🔒'}</span>
                    <span className={`hidden text-[11px] ${simple ? '2xl:inline' : 'xl:inline'}`}>مساعد AI</span>
                  </button>
                );
              })()}

              {activeTenant && (
                <button
                  type="button"
                  onClick={() => setCommandOpen(true)}
                  aria-label="البحث السريع ولوحة الأوامر"
                  title="البحث السريع ولوحة الأوامر (Ctrl+K)"
                  className="btn btn-secondary h-8 w-8 px-0 sm:h-9 sm:w-auto sm:px-2 2xl:px-2.5 rounded-xl text-xs shrink-0"
                >
                  <span>🔍</span>
                  <span className="hidden 2xl:inline text-[10px] font-mono opacity-75">Ctrl+K</span>
                </button>
              )}

              {inTauriDesktop && (
                <span
                  title="تطبيق سطح المكتب الأصلي (Tauri v2 — طباعة صامتة USB/TCP وفتح درج الكاشير)"
                  className="hidden lg:inline-flex items-center gap-1 h-9 px-2.5 rounded-xl text-[11px] font-extrabold bg-emerald-900 text-amber-200 border border-emerald-700 shrink-0"
                >
                  <span>⚡</span>
                  <span>Desktop</span>
                </span>
              )}

              {activeTenant && online && onlineTerminals.length > 1 && (
                <span
                  title={`الأجهزة المتصلة لحظياً بالفرع:\n${onlineTerminals
                    .map((t) => `• ${t.staffName} (${t.screen}${t.runtime === 'desktop' ? ' - Desktop' : ''})`)
                    .join('\n')}`}
                  className="hidden md:inline-flex items-center gap-1 h-9 px-2.5 rounded-xl text-[11px] font-extrabold bg-emerald-50 text-emerald-800 border border-emerald-200 shrink-0"
                >
                  <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                  <span>{onlineTerminals.length} أجهزة حية</span>
                </span>
              )}

              {/* Quiet Offline-First Sync Status Pill */}
              <button
                type="button"
                disabled={isSyncing}
                onClick={async () => {
                  if (isSyncing) return;
                  if (!online) {
                    showToast('📴 الجهاز غير متصل — سيتم المزامنة تلقائياً فور عودة الإنترنت', 'amber');
                    return;
                  }
                  await syncNow(true);
                  const st = useSyncStore.getState();
                  if (st.failedCount > 0) {
                    showToast(`⚠️ توجد ${st.failedCount} عمليات متعثرة — راجع شاشة السحابة`, 'rose');
                  } else if (st.lastError) {
                    showToast(`⚠️ ${st.lastError}`, 'amber');
                  } else if (st.pendingCount > 0) {
                    showToast(`⏳ متبقي ${st.pendingCount} عمليات بانتظار المزامنة`, 'amber');
                  } else {
                    showToast('✅ جميع البيانات متزامنة مع السحابة', 'forest');
                  }
                }}
                aria-label={
                  !online
                    ? 'غير متصل بالإنترنت'
                    : failedCount > 0
                    ? `عمليات متعثرة (${failedCount})`
                    : pendingCount > 0
                    ? `عمليات معلقة (${pendingCount})`
                    : 'متصل ومتزامن'
                }
                title={
                  !online
                    ? 'يعمل بدون إنترنت — البيانات محفوظة في IndexedDB'
                    : failedCount > 0
                    ? `توجد ${failedCount} عمليات متعثرة — اضغط لإعادة المحاولة`
                    : pendingCount > 0
                    ? `${pendingCount} عمليات بانتظار المزامنة — اضغط للمزامنة الآن`
                    : 'متصل ومتزامن'
                }
                className={`btn btn-sm h-8 w-8 px-0 sm:h-9 sm:w-auto sm:px-2.5 rounded-xl text-[11px] shrink-0 ${
                  !online
                    ? 'bg-amber-50 text-amber-800 border-amber-200'
                    : failedCount > 0
                    ? 'bg-rose-50 text-rose-700 border-rose-200'
                    : pendingCount > 0
                    ? 'bg-amber-50 text-amber-800 border-amber-200'
                    : 'bg-emerald-50 text-emerald-700 border-emerald-200'
                }`}
              >
                <span
                  className={`w-2 h-2 rounded-full ${
                    !online
                      ? 'bg-amber-500'
                      : failedCount > 0
                      ? 'bg-rose-500'
                      : pendingCount > 0
                      ? 'bg-amber-500'
                      : 'bg-emerald-500'
                  }`}
                />
                <span className="hidden 2xl:inline">
                  {isSyncing
                    ? 'مزامنة...'
                    : !online
                    ? 'أوفلاين'
                    : failedCount > 0
                    ? `متعثر (${failedCount})`
                    : pendingCount > 0
                    ? `معلق (${pendingCount})`
                    : 'متصل'}
                </span>
              </button>

              {isSuperAdmin && (
                <button
                  type="button"
                  onClick={() => {
                    returnToSuperAdminPortal();
                    navigate('/admin-portal');
                  }}
                  aria-label="العودة للوحة مالك النظام"
                  className="btn h-8 w-8 px-0 sm:h-9 sm:w-auto sm:px-2.5 rounded-xl bg-slate-900 text-amber-300 border-amber-400/50 text-xs shrink-0"
                >
                  <span>👑</span>
                  <span className="hidden xl:inline text-[11px]">مالك النظام</span>
                </button>
              )}

              {/* Display / Currency / Dark Mode Popover */}
              <div ref={prefsRef} className="relative shrink-0">
                <button
                  type="button"
                  aria-expanded={prefsOpen}
                  aria-label="تفضيلات العرض والعملة"
                  onClick={() => {
                    setMoreOpen(false);
                    setPrefsOpen((v) => !v);
                  }}
                  className="btn btn-secondary h-8 w-8 px-0 sm:h-9 sm:w-auto sm:px-2 2xl:px-2.5 rounded-xl text-xs shrink-0"
                >
                  <span>🎛️</span>
                  <span className="hidden 2xl:inline text-[11px]">العرض</span>
                </button>

                {prefsOpen && (
                  <div className="absolute left-0 mt-2 w-64 max-w-[calc(100vw-1rem)] bg-white rounded-2xl shadow-xl border border-gray-200 p-3 z-50 space-y-2.5">
                    {activeTenant && canMutateTenantSettings && (
                      <div className="space-y-1">
                        <label htmlFor="nav-curr-select" className="block text-[10px] font-extrabold text-gray-500">
                          💱 عملة النظام النشطة
                        </label>
                        <select
                          id="nav-curr-select"
                          value={activeTenant.currency_code}
                          onChange={(e) => void handleCurrencyChange(e.target.value as CurrencyCode)}
                          className="w-full h-9 text-xs font-extrabold text-forest bg-forest-soft border border-forest/25 rounded-xl px-2.5 focus:outline-none"
                        >
                          {SUPPORTED_CURRENCIES.map((c) => (
                            <option key={c.code} value={c.code}>
                              {c.flag} {c.countryAr} ({c.symbol})
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                    <div className="border-t border-gray-100 pt-2 space-y-1.5">
                      <button
                        type="button"
                        onClick={toggleDarkSlate}
                        className="btn btn-ghost btn-sm w-full justify-between px-3"
                      >
                        <span className="flex items-center gap-2">
                          <span>{darkSlate ? '☀️' : '🌙'}</span>
                          <span>الوضع الليلي الهادئ</span>
                        </span>
                        <span className="text-[10px] opacity-70">{darkSlate ? 'ليلي' : 'نهاري'}</span>
                      </button>
                      {activeTenant && canMutateTenantSettings && (
                        <button
                          type="button"
                          onClick={() => void handleToggleSound()}
                          className="btn btn-ghost btn-sm w-full justify-between px-3"
                        >
                          <span className="flex items-center gap-2">
                            <span>{activeTenant.sound_enabled !== false ? '🔊' : '🔇'}</span>
                            <span>أصوات التنبيه</span>
                          </span>
                          <span className="text-[10px] text-emerald-700">
                            {activeTenant.sound_enabled !== false ? 'مفعّل' : 'مكتوم'}
                          </span>
                        </button>
                      )}
                      {!simple && canLearn && (
                        <button
                          type="button"
                          onClick={() => {
                            setPrefsOpen(false);
                            learnScreen();
                          }}
                          className="btn btn-ghost btn-sm w-full justify-start gap-2 px-3"
                        >
                          <span>💡</span>
                          <span>علّمني هذه الشاشة</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={handleToggleFullscreen}
                        className="btn btn-ghost btn-sm w-full justify-between px-3"
                      >
                        <span className="flex items-center gap-2">
                          <span>⛶</span>
                          <span>ملء الشاشة</span>
                        </span>
                        <span className="text-[10px] opacity-70">F11</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Active Staff Switcher */}
              <button
                type="button"
                onClick={() => setStaffModalOpen(true)}
                aria-label="تبديل الموظف أو قفل الشاشة"
                title="تبديل الموظف / قفل الشاشة / PIN"
                className="btn btn-secondary h-8 w-8 px-0 sm:h-9 sm:w-auto sm:px-2.5 rounded-xl gap-2 shrink-0"
              >
                <span className="w-6 h-6 rounded-lg bg-forest text-white text-xs font-extrabold flex items-center justify-center shrink-0">
                  {activeStaff?.role === 'owner'
                    ? '👑'
                    : activeStaff?.role === 'manager'
                      ? '⭐'
                      : isKdsOnlyStaff(activeStaff)
                        ? '👨‍🍳'
                        : '👤'}
                </span>
                <div className="text-right hidden sm:block leading-tight">
                  <p className="text-[11px] font-extrabold text-gray-800 max-w-[85px] truncate">
                    {activeStaff?.name || 'الموظف'}
                  </p>
                  <p className="text-[9px] font-bold text-forest">
                    {activeStaff
                      ? isKdsOnlyStaff(activeStaff)
                        ? 'مطبخ فقط (KDS)'
                        : getRoleLabelAr(activeStaff.role)
                      : ''}
                  </p>
                </div>
              </button>

              <button
                type="button"
                onClick={() => void handleLogout()}
                aria-label="تسجيل الخروج"
                title="تسجيل الخروج"
                className="btn btn-danger btn-icon !w-8 !h-8 sm:!w-9 sm:!h-9"
              >
                🚪
              </button>
            </div>
          </div>
        </div>

        {/* Mobile / Tablet Dedicated Scrollable Primary Navigation Strip */}
        {accessiblePrimaryTabs.length > 0 && (
          <nav
            aria-label="التنقل الرئيسي للجوال"
            className="lg:hidden border-t border-gray-100 bg-white"
          >
            <div className="max-w-[1440px] mx-auto px-2 py-1.5 flex items-center gap-1 overflow-x-auto no-scrollbar">
              {accessiblePrimaryTabs.map((tab) => {
                const subOk = checkSectionSubscriptionAccess(
                  tab.section,
                  isSuperAdmin,
                  activeTenant,
                  planMatrix
                ).allowed;
                return (
                  <NavLink
                    key={tab.to}
                    to={tab.to}
                    className={({ isActive }) =>
                      `inline-flex items-center gap-1.5 h-8 px-2.5 rounded-xl text-xs font-extrabold whitespace-nowrap shrink-0 transition-colors ${
                        isActive
                          ? 'bg-forest text-white'
                          : 'text-gray-600 hover:bg-gray-100'
                      } ${!subOk ? 'opacity-60' : ''}`
                    }
                  >
                    <span>{tab.icon}</span>
                    <span>{tab.label}</span>
                  </NavLink>
                );
              })}
            </div>
          </nav>
        )}
      </header>

      <main ref={mainRef} className="flex-1 max-w-[1440px] w-full mx-auto px-3 sm:px-6 py-4 sm:py-6">
        {/* Outside the per-page boundary, so moving between screens does not restart it */}
        {activeTenant && (
          <AutoDailyRunner tenant={activeTenant} showOwnerCard={canMutateTenantSettings && !posLocked} />
        )}
        {simple && canLearn && (
          <div className="flex justify-end mb-3 print:hidden">
            <button type="button" data-tour="learn" onClick={learnScreen} className="btn btn-secondary btn-sm">
              <span aria-hidden="true">💡</span>
              <span>علّمني</span>
            </button>
          </div>
        )}
        <ErrorBoundary key={location.pathname} scopeName="main-route">
          <Suspense
            fallback={
              <div className="min-h-[45vh] flex items-center justify-center">
                <div className="bg-white border border-gray-200 rounded-2xl px-6 py-4 text-xs font-extrabold text-forest shadow-sm">
                  ⏳ جاري تحميل الشاشة...
                </div>
              </div>
            }
          >
            <Outlet />
          </Suspense>
        </ErrorBoundary>
      </main>

      {!posLocked && (
        <>
          <StaffPinModal open={staffModalOpen} onClose={() => setStaffModalOpen(false)} />
          <CommandPaletteModal
            open={commandOpen}
            onClose={() => setCommandOpen(false)}
            onOpenWalletStudio={() => setWalletStudioOpen(true)}
            onOpenMenuDesigner={() => setMenuDesignerOpen(true)}
            onOpenReceipt={(order) => setGlobalReceiptOrder(order)}
            onRequestLogout={() => void handleLogout()}
          />
          <WalletPassStudioModal open={walletStudioOpen} onClose={() => setWalletStudioOpen(false)} />
          <MenuDesignerModal open={menuDesignerOpen} onClose={() => setMenuDesignerOpen(false)} />
          {aiAssistantMounted && (
            <Suspense fallback={null}>
              <AiAssistantModal
                open={aiAssistantOpen}
                onClose={() => setAiAssistantOpen(false)}
                onOpenReceipt={(order) => setGlobalReceiptOrder(order)}
                onOpenStatement={(stmt) => setActiveStatement(stmt)}
              />
            </Suspense>
          )}
          {activeStatement && (
            <Suspense fallback={null}>
              <AccountStatementModal
                open={Boolean(activeStatement)}
                onClose={() => setActiveStatement(null)}
                statement={activeStatement}
              />
            </Suspense>
          )}
          {activeTenant && (
            <ReceiptModal
              open={Boolean(globalReceiptOrder)}
              onClose={() => setGlobalReceiptOrder(null)}
              order={globalReceiptOrder}
              tenant={activeTenant}
              langMode={activeTenant.pos_lang_mode}
              onRingPager={async (ord) => {
                try {
                  const res = await ringPagerForOrder(ord.id);
                  if (res.ok) {
                    showToast(`🔔 تم إرسال نداء البيجر (${ord.pager_number || ord.invoice_number})`, 'forest');
                  } else {
                    showToast(res.error || 'لا توجد تذكرة مطبخ لإرسال النداء', 'amber');
                  }
                } catch (err) {
                  showToast(err instanceof Error ? err.message : 'تعذر إرسال نداء البيجر', 'rose');
                }
              }}
            />
          )}
          <PlanAndFeatureModals />
        </>
      )}
      <PosLockOverlay />
    </div>
  );
}
