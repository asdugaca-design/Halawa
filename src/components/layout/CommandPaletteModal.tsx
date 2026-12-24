import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { Order } from '../../contracts/types';
import { isFeatureOn, isSectionOn } from '../../services/appPrefs';
import {
  canStaffAccessSection,
  checkSectionSubscriptionAccess,
  hasStaffPermission,
  hasSubscriptionFeature,
  isOwnerOrSuperAdmin,
  type AppSectionKey,
} from '../../services/entitlements';
import { formatDateTime } from '../../services/formatters';
import { formatMoney } from '../../services/mathEngine';
import { exportTenantBackupJson } from '../../services/tenantBackup';
import { useAuthStore } from '../../stores/authStore';
import { useCatalogStore } from '../../stores/catalogStore';
import { useOpsStore } from '../../stores/opsStore';
import { usePosStore } from '../../stores/posStore';
import { useUiStore } from '../../stores/uiStore';

interface CommandItem {
  id: string;
  icon: string;
  title: string;
  sub: string;
  run: () => void;
}

interface CommandPaletteModalProps {
  open: boolean;
  onClose: () => void;
  onOpenWalletStudio: () => void;
  onOpenMenuDesigner: () => void;
  onOpenReceipt: (order: Order) => void;
  onRequestLogout?: () => void | Promise<void>;
}

export function CommandPaletteModal({
  open,
  onClose,
  onOpenWalletStudio,
  onOpenMenuDesigner,
  onOpenReceipt,
  onRequestLogout,
}: CommandPaletteModalProps) {
  const navigate = useNavigate();
  const activeTenant = useAuthStore((s) => s.activeTenant);
  const activeBranch = useAuthStore((s) => s.activeBranch);
  const activeStaff = useAuthStore((s) => s.activeStaff);
  const planMatrix = useAuthStore((s) => s.planMatrix);
  const isSuperAdmin = useAuthStore((s) => s.isSuperAdmin);
  const returnToSuperAdminPortal = useAuthStore((s) => s.returnToSuperAdminPortal);
  const setMyPlanModalOpen = useAuthStore((s) => s.setMyPlanModalOpen);
  const setPosLocked = useAuthStore((s) => s.setPosLocked);
  const openFeatureLockedModal = useAuthStore((s) => s.openFeatureLockedModal);
  const logout = useAuthStore((s) => s.logout);

  const products = useCatalogStore((s) => s.products);
  const categories = useCatalogStore((s) => s.categories);
  const loadCatalog = useCatalogStore((s) => s.loadCatalog);

  const orders = useOpsStore((s) => s.orders);
  const loadOps = useOpsStore((s) => s.loadOps);

  const addProductToCart = usePosStore((s) => s.addProductToCart);
  const lastReceiptOrder = usePosStore((s) => s.lastReceiptOrder);

  const toggleDarkSlate = useUiStore((s) => s.toggleDarkSlate);
  const showToast = useUiStore((s) => s.showToast);

  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const handleNativeClose = () => {
      onCloseRef.current();
    };

    if (open && activeTenant) {
      if (
        typeof document !== 'undefined' &&
        document.querySelector('dialog[data-pos-lock-overlay="1"][open]')
      ) {
        return;
      }
      dialog.addEventListener('close', handleNativeClose);
      if (!dialog.open) {
        dialog.showModal();
      }
      return () => {
        dialog.removeEventListener('close', handleNativeClose);
        if (dialog.open) {
          dialog.close();
        }
      };
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open, activeTenant]);

  useEffect(() => {
    if (!open || !activeTenant) return;
    setQuery('');
    setActiveIndex(0);
    void loadCatalog(activeTenant.id, activeBranch?.id ?? null);
    void loadOps(activeTenant.id, activeBranch?.id ?? null);
    const t = window.setTimeout(() => inputRef.current?.focus(), 30);
    return () => {
      window.clearTimeout(t);
    };
  }, [open, activeTenant?.id, activeBranch?.id, loadCatalog, loadOps]);

  const items = useMemo<CommandItem[]>(() => {
    if (!activeTenant) return [];
    const q = query.trim().toLowerCase();
    const fmt = (v: number) =>
      formatMoney(v, activeTenant.currency_code, activeTenant.currency_symbol);

    const canManageInventory =
      isSuperAdmin ||
      hasStaffPermission(activeStaff, 'canManageCatalog') ||
      hasStaffPermission(activeStaff, 'canManagePurchases');
    const navDefs: Array<{
      id: string;
      section: AppSectionKey;
      to: string;
      icon: string;
      title: string;
      sub: string;
    }> = [
      { id: 'nav-pos', section: 'pos', to: '/pos', icon: '🖥️', title: 'فتح شاشة الكاشير', sub: 'التنقل السريع' },
      { id: 'nav-inv', section: 'invoices', to: '/invoices', icon: '🧾', title: 'سجل الفواتير والعملاء والآجل', sub: 'التنقل السريع' },
      {
        id: 'nav-kds',
        section: 'kds',
        to: '/kds',
        icon: '🧁',
        title: canManageInventory ? 'المخزون والمقادير والتحضير' : 'شاشة التحضير المباشرة',
        sub: 'التنقل السريع',
      },
      { id: 'nav-mgmt', section: 'management', to: '/management', icon: '📊', title: 'الحسابات والذمم والأرباح', sub: 'التنقل السريع' },
      { id: 'nav-shifts', section: 'shifts', to: '/shifts', icon: '🔐', title: 'الصندوق والورديات والمرتجعات', sub: 'التنقل السريع' },
      { id: 'nav-purch', section: 'purchases', to: '/purchases', icon: '🛒', title: 'المشتريات والموردون وكشوف الحساب', sub: 'المحاسبة' },
      { id: 'nav-exp', section: 'expenses', to: '/expenses', icon: '💸', title: 'المصروفات التشغيلية', sub: 'المحاسبة' },
      { id: 'nav-settings', section: 'settings', to: '/settings', icon: '🎛️', title: 'تشغيل وإيقاف المميزات', sub: 'الإعدادات' },
      { id: 'nav-hub', section: 'saas-hub', to: '/saas-hub', icon: '🏢', title: 'بيانات المنشأة والأصناف والمنيو', sub: 'الإعدادات' },
      { id: 'nav-cloud', section: 'cloud-zatca', to: '/cloud-zatca', icon: '🏛️', title: 'الفوترة الإلكترونية والطباعة وواتساب', sub: 'الربط التقني' },
      { id: 'nav-qr', section: 'qr-studio', to: '/qr-studio', icon: '🔳', title: 'باركود المنيو والنسخ الاحتياطي', sub: 'الإعدادات' },
    ];

    const list: CommandItem[] = [];

    for (const n of navDefs) {
      if (!canStaffAccessSection(n.section, isSuperAdmin, activeStaff)) continue;
      if (!isSectionOn(activeTenant, n.section)) continue;
      const subCheck = checkSectionSubscriptionAccess(n.section, isSuperAdmin, activeTenant, planMatrix);
      list.push({
        id: n.id,
        icon: n.icon,
        title: n.title,
        sub: subCheck.allowed ? n.sub : `🔒 ${n.sub}`,
        run: () => {
          if (!subCheck.allowed && subCheck.lockedFeature) {
            openFeatureLockedModal(subCheck.lockedFeature);
            return;
          }
          navigate(n.to);
        },
      });
    }

    const canCatalog = isSuperAdmin || hasStaffPermission(activeStaff, 'canManageCatalog');
    const actionItems: CommandItem[] = [
      ...(canCatalog && isFeatureOn(activeTenant, 'qrMenu')
        ? [
            {
              id: 'act-menu-studio',
              icon: '🎨',
              title: 'فتح استوديو تصميم منيو QR المباشر',
              sub: 'تصميم المنيو',
              run: () => {
                if (!isSuperAdmin && !hasSubscriptionFeature(activeTenant, planMatrix, 'menuDesigner')) {
                  openFeatureLockedModal('menuDesigner');
                  return;
                }
                onOpenMenuDesigner();
              },
            },
          ]
        : []),
      ...(canCatalog && isFeatureOn(activeTenant, 'loyalty')
        ? [
            {
              id: 'act-wallet-studio',
              icon: '💳',
              title: 'بطاقة المحفظة الذكية (Apple/Google Wallet + إشعار القرب)',
              sub: 'الولاء والمحفظة',
              run: () => {
                if (!isSuperAdmin && !hasSubscriptionFeature(activeTenant, planMatrix, 'walletPass')) {
                  openFeatureLockedModal('walletPass');
                  return;
                }
                onOpenWalletStudio();
              },
            },
          ]
        : []),
      ...(isSuperAdmin
        ? [
            {
              id: 'act-sa-portal',
              icon: '👑',
              title: 'العودة إلى لوحة مالك النظام (Super Admin)',
              sub: 'مالك النظام',
              run: () => {
                returnToSuperAdminPortal();
                navigate('/admin-portal');
              },
            },
          ]
        : []),
      {
        id: 'act-my-plan',
        icon: '💎',
        title: 'عرض باقة الاشتراك والمميزات المتاحة للمنشأة',
        sub: 'الاشتراك',
        run: () => setMyPlanModalOpen(true),
      },
      ...(canStaffAccessSection('invoices', isSuperAdmin, activeStaff)
        ? [
            {
              id: 'act-last-receipt',
              icon: '🖨️',
              title: 'إعادة طباعة / معاينة آخر فاتورة',
              sub: 'الكاشير (F4)',
              run: () => {
                const scopedOrders = orders.filter(
                  (o) =>
                    o.tenant_id === activeTenant.id &&
                    (!activeBranch?.id || o.branch_id === activeBranch.id)
                );
                const scopedLast =
                  lastReceiptOrder &&
                  lastReceiptOrder.tenant_id === activeTenant.id &&
                  (!activeBranch?.id || lastReceiptOrder.branch_id === activeBranch.id)
                    ? lastReceiptOrder
                    : null;
                const latest = scopedLast || scopedOrders[0] || null;
                if (!latest) {
                  showToast('لا توجد فواتير مطبوعة بعد', 'amber');
                  return;
                }
                onOpenReceipt(latest);
              },
            },
          ]
        : []),
      {
        id: 'act-dark',
        icon: '🌙',
        title: 'تبديل الوضع الليلي الهادئ / النهاري',
        sub: 'المظهر',
        run: () => toggleDarkSlate(),
      },
      {
        id: 'act-lock',
        icon: '🔒',
        title: 'قفل شاشة الكاشير برمز PIN',
        sub: 'الأمان (F10)',
        run: () => setPosLocked(true),
      },
      ...(isOwnerOrSuperAdmin(isSuperAdmin, activeStaff) || hasStaffPermission(activeStaff, 'canViewReports')
        ? [
            {
              id: 'act-backup',
              icon: '⬇️',
              title: 'تصدير نسخة احتياطية للمنشأة (JSON)',
              sub: 'البيانات',
              run: () => {
                void exportTenantBackupJson(activeTenant)
                  .then(() => showToast('✅ تم تصدير ملف النسخة الاحتياطية JSON بنجاح', 'forest'))
                  .catch(() => showToast('تعذر تصدير ملف النسخة الاحتياطية', 'rose'));
              },
            },
          ]
        : []),
      {
        id: 'act-logout',
        icon: '🚪',
        title: 'تسجيل الخروج إلى شاشة الدخول العامة',
        sub: 'الحساب',
        run: () => {
          if (onRequestLogout) {
            void onRequestLogout();
          } else {
            void logout().then(() => navigate('/login', { replace: true }));
          }
        },
      },
    ];

    const filteredBase = [...list, ...actionItems].filter(
      (c) => !q || c.title.toLowerCase().includes(q) || c.sub.toLowerCase().includes(q)
    );

    if (q.length >= 2) {
      if (isSuperAdmin || hasStaffPermission(activeStaff, 'canSell')) {
        const activeCategoryIds = new Set(
          categories
            .filter((c) => c.tenant_id === activeTenant.id && c.active)
            .map((c) => c.id)
        );
        products
          .filter(
            (p) =>
              p.tenant_id === activeTenant.id &&
              p.available &&
              activeCategoryIds.has(p.category_id) &&
              `${p.name_ar} ${p.name_en} ${p.barcode}`.toLowerCase().includes(q)
          )
          .slice(0, 6)
          .forEach((p) => {
            const cat = categories.find((c) => c.id === p.category_id && c.tenant_id === activeTenant.id);
            filteredBase.push({
              id: `prod-${p.id}`,
              icon: p.emoji || '🍽️',
              title: `إضافة «${p.name_ar}» للسلة (${fmt(p.price)})`,
              sub: `صنف • ${cat?.name_ar || 'المنيو'}`,
              run: () => {
                usePosStore.getState().syncScope(activeTenant.id, activeBranch?.id ?? null);
                addProductToCart(p);
                navigate('/pos');
                showToast(`🛒 تمت إضافة ${p.name_ar} لسلة الكاشير`, 'forest');
              },
            });
          });
      }

      if (canStaffAccessSection('invoices', isSuperAdmin, activeStaff)) {
        orders
          .filter(
            (o) =>
              o.tenant_id === activeTenant.id &&
              (!activeBranch?.id || o.branch_id === activeBranch.id) &&
              `${o.invoice_number} ${o.customer_name} ${o.customer_phone} ${o.pager_number}`
                .toLowerCase()
                .includes(q)
          )
          .slice(0, 5)
          .forEach((o) => {
            filteredBase.push({
              id: `ord-${o.id}`,
              icon: '🧾',
              title: `معاينة الفاتورة #${o.invoice_number} (${fmt(o.total)})`,
              sub: o.customer_name ? `العميل: ${o.customer_name}` : formatDateTime(o.created_at),
              run: () => onOpenReceipt(o),
            });
          });
      }
    }

    return filteredBase.slice(0, 14);
  }, [
    activeTenant,
    activeBranch?.id,
    activeStaff,
    isSuperAdmin,
    planMatrix,
    query,
    products,
    categories,
    orders,
    lastReceiptOrder,
    navigate,
    onOpenMenuDesigner,
    onOpenWalletStudio,
    onOpenReceipt,
    onRequestLogout,
    openFeatureLockedModal,
    returnToSuperAdminPortal,
    setMyPlanModalOpen,
    setPosLocked,
    toggleDarkSlate,
    addProductToCart,
    logout,
    showToast,
  ]);

  const safeIdx = items.length > 0 ? Math.min(activeIndex, items.length - 1) : 0;

  const executeItem = (idx: number) => {
    const chosen = items[idx];
    onCloseRef.current();
    chosen?.run();
  };

  return (
    <dialog
      ref={dialogRef}
      aria-label="لوحة الأوامر السريعة"
      onClick={(e) => {
        if (e.target === dialogRef.current) onCloseRef.current();
      }}
      className="w-[calc(100%-1.5rem)] max-w-xl mt-14 sm:mt-20 mb-auto mx-auto bg-transparent p-0 border-0 overflow-visible"
    >
      {open && activeTenant ? (
        <div className="bg-white rounded-3xl w-full shadow-2xl border border-gray-200 overflow-hidden">
        <div className="p-3.5 border-b border-gray-100 flex items-center gap-2.5 bg-stoneBg/70">
          <span className="text-lg text-forest">🔍</span>
          <input name="command_palette_modal_text_1"
            ref={inputRef}
            type="text"
            aria-label="بحث سريع في الأوامر والأصناف والفواتير"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                if (items.length > 0) setActiveIndex((i) => (i + 1) % items.length);
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                if (items.length > 0) setActiveIndex((i) => (i - 1 + items.length) % items.length);
              } else if (e.key === 'Enter') {
                e.preventDefault();
                if (items.length > 0) executeItem(safeIdx);
              } else if (e.key === 'Escape') {
                e.preventDefault();
                onCloseRef.current();
              }
            }}
            placeholder="ابحث عن شاشة، إجراء سريع، صنف، أو رقم فاتورة... (↑ ↓ Enter)"
            className="flex-1 bg-transparent text-sm font-bold text-gray-900 focus:outline-none placeholder:text-gray-400"
          />
          <button
            type="button"
            onClick={() => onCloseRef.current()}
            className="px-2 py-0.5 rounded-lg bg-white border border-gray-200 text-[10px] font-mono font-extrabold text-gray-500"
          >
            ESC
          </button>
        </div>

        <div className="max-h-[60vh] overflow-y-auto p-2 space-y-1">
          {items.length === 0 ? (
            <p className="py-8 text-center text-xs text-gray-600 font-bold">
              لا توجد أوامر أو نتائج مطابقة لبحثك
            </p>
          ) : (
            items.map((it, idx) => {
              const active = idx === safeIdx;
              return (
                <button
                  key={it.id}
                  type="button"
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => executeItem(idx)}
                  className={`w-full px-3.5 py-2.5 rounded-2xl flex items-center justify-between gap-3 text-right transition-colors ${
                    active ? 'bg-forest text-white' : 'hover:bg-stoneBg text-gray-800'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="text-base shrink-0">{it.icon}</span>
                    <span className="text-xs sm:text-sm font-extrabold truncate">{it.title}</span>
                  </div>
                  <span
                    className={`text-[10px] font-bold px-2 py-0.5 rounded-lg shrink-0 ${
                      active ? 'bg-white/20 text-white' : 'bg-stoneBg text-gray-600'
                    }`}
                  >
                    {it.sub}
                  </span>
                </button>
              );
            })
          )}
        </div>

        <div className="px-4 py-2 bg-stoneBg border-t border-gray-100 flex items-center justify-between text-[10px] font-bold text-gray-600">
          <span>↑↓ للتنقل • Enter للتنفيذ • Ctrl+K للفتح السريع</span>
          <span>نظام حلويات • البحث والوصول السريع</span>
        </div>
        </div>
      ) : null}
    </dialog>
  );
}
