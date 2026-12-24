import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Modal } from '../../components/ui';
import {
  KDS_ONLY_PERMISSIONS,
  PERMISSION_LABELS_AR,
  ROLE_DEFAULT_PERMISSIONS,
  type StaffPermissions,
  type StaffRole,
} from '../../contracts/constants';
import type { StaffMember } from '../../contracts/types';
import { db, deleteWithOutbox, writeWithOutbox } from '../../db/dexie';
import { getStaffView, type PosView } from '../../services/appPrefs';
import { updateAppPrefs } from '../../services/appPrefsRepo';
import { generateUuidV4, hashPin } from '../../services/crypto';
import {
  canManageSpecificStaff,
  canManageStaffAccounts,
  getActiveTenantLimits,
  getRoleLabelAr,
  hasStaffPermission,
  isKdsOnlyStaff,
  isOwnerOrSuperAdmin,
} from '../../services/entitlements';
import { normalizeAsciiDigits } from '../../services/phoneAuth';
import { getSupabaseClient } from '../../services/supabaseClient';
import { useAuthStore } from '../../stores/authStore';
import { useUiStore } from '../../stores/uiStore';

const PERMISSION_KEYS = Object.keys(PERMISSION_LABELS_AR) as Array<keyof StaffPermissions>;

export function StaffManagerPanel() {
  const activeTenant = useAuthStore((s) => s.activeTenant);
  const activeBranch = useAuthStore((s) => s.activeBranch);
  const activeStaff = useAuthStore((s) => s.activeStaff);
  const staffList = useAuthStore((s) => s.staffList);
  const planMatrix = useAuthStore((s) => s.planMatrix);
  const isSuperAdmin = useAuthStore((s) => s.isSuperAdmin);
  const refreshTenantContext = useAuthStore((s) => s.refreshTenantContext);
  const openQuotaLockedModal = useAuthStore((s) => s.openQuotaLockedModal);
  const recordAuditEvent = useAuthStore((s) => s.recordAuditEvent);

  const showToast = useUiStore((s) => s.showToast);
  const openConfirm = useUiStore((s) => s.openConfirm);

  const [modalOpen, setModalOpen] = useState(false);
  const [editingStaff, setEditingStaff] = useState<StaffMember | null>(null);
  const [name, setName] = useState('');
  const [username, setUsername] = useState('');
  const [pin, setPin] = useState('');
  const [role, setRole] = useState<StaffRole>('cashier');
  const [active, setActive] = useState(true);
  const [permissions, setPermissions] = useState<StaffPermissions>(ROLE_DEFAULT_PERMISSIONS.cashier);
  const [saving, setSaving] = useState(false);
  const [busyToggleIds, setBusyToggleIds] = useState<Set<string>>(() => new Set());
  const staffMutationBusyRef = useRef(false);

  const generateCryptoPin4 = (): string => {
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      const buf = new Uint32Array(1);
      crypto.getRandomValues(buf);
      return String(1000 + (buf[0] % 9000));
    }
    return String(1000 + (Date.now() % 9000));
  };

  useEffect(() => {
    setModalOpen(false);
    setEditingStaff(null);
  }, [activeTenant?.id, activeStaff?.id]);

  if (!activeTenant) return null;

  const canManageAny = canManageStaffAccounts(isSuperAdmin, activeStaff);
  const isOwner = isOwnerOrSuperAdmin(isSuperAdmin, activeStaff);
  const limits = getActiveTenantLimits(activeTenant, planMatrix);

  const generateUniquePin = () => {
    const candidate = generateCryptoPin4();
    setPin(candidate);
    showToast(`🎲 تم توليد رمز PIN جديد: ${candidate} (انسخه قبل الحفظ)`, 'forest');
  };

  const suggestUsername = (targetRole: StaffRole, prefixOverride?: string) => {
    const slug = activeTenant.slug.toLowerCase();
    const prefix =
      prefixOverride ||
      (targetRole === 'cashier' ? 'cashier' : targetRole === 'manager' ? 'manager' : 'owner');
    const used = new Set(staffList.map((s) => s.username.toLowerCase()));
    if (!used.has(`${prefix}@${slug}`)) return `${prefix}@${slug}`;
    for (let n = 2; n < 200; n++) {
      const cand = `${prefix}${n}@${slug}`;
      if (!used.has(cand)) return cand;
    }
    return `${prefix}${Date.now().toString().slice(-3)}@${slug}`;
  };

  const openCreateModal = (
    defaultRole: StaffRole = 'cashier',
    preset: 'default' | 'kds_only' = 'default'
  ) => {
    if (!canManageAny) {
      showToast('🔒 إضافة حسابات الكاشيرين والموظفين مخصصة للمشرف أو المالك.', 'amber');
      return;
    }
    if (!isSuperAdmin && staffList.length >= limits.max_staff) {
      openQuotaLockedModal('الموظفين والكاشيرين', staffList.length, limits.max_staff);
      return;
    }
    const targetRole: StaffRole =
      preset === 'kds_only' ? 'cashier' : isOwner ? defaultRole : 'cashier';
    setEditingStaff(null);
    setName('');
    setRole(targetRole);
    setUsername(suggestUsername(targetRole, preset === 'kds_only' ? 'kitchen' : undefined));
    setPin(generateCryptoPin4());
    setActive(true);
    setPermissions(
      preset === 'kds_only'
        ? { ...KDS_ONLY_PERMISSIONS }
        : { ...ROLE_DEFAULT_PERMISSIONS[targetRole] }
    );
    setModalOpen(true);
  };

  const openEditModal = (target: StaffMember) => {
    if (!canManageSpecificStaff(isSuperAdmin, activeStaff, target)) {
      showToast('🔒 صلاحيتك تتيح تعديل حسابات الكاشيرين فقط.', 'amber');
      return;
    }
    setEditingStaff(target);
    setName(target.name);
    setUsername(target.username);
    setPin(''); // Hash is never reversed; leave blank to keep current PIN or enter new one
    setRole(target.role);
    setActive(target.active);
    setPermissions({
      ...ROLE_DEFAULT_PERMISSIONS[target.role],
      ...target.permissions,
      canViewKds: hasStaffPermission(target, 'canViewKds'),
    });
    setModalOpen(true);
  };

  const handleRoleChange = (nextRole: StaffRole) => {
    const safeRole: StaffRole = isOwner ? nextRole : 'cashier';
    setRole(safeRole);
    setPermissions({ ...ROLE_DEFAULT_PERMISSIONS[safeRole] });
    if (!editingStaff && /^(cashier|kitchen|manager|owner)\d*@/i.test(username)) {
      setUsername(suggestUsername(safeRole));
    }
  };

  const applyPermissionPreset = (preset: 'kds_only' | 'cashier_default') => {
    if (role === 'owner') return;
    if (preset === 'kds_only') {
      if (!isOwner && !hasStaffPermission(activeStaff, 'canViewKds')) {
        showToast('🔒 لا تملك صلاحية منح شاشة المطبخ (KDS).', 'amber');
        return;
      }
      setPermissions({ ...KDS_ONLY_PERMISSIONS });
      if (!editingStaff && /^(cashier|kitchen)\d*@/i.test(username)) {
        setUsername(suggestUsername('cashier', 'kitchen'));
      }
      return;
    }
    const base = ROLE_DEFAULT_PERMISSIONS.cashier;
    setPermissions(
      isOwner
        ? { ...base }
        : {
            canSell: Boolean(base.canSell && hasStaffPermission(activeStaff, 'canSell')),
            canViewKds: Boolean(base.canViewKds && hasStaffPermission(activeStaff, 'canViewKds')),
            canDiscount: Boolean(base.canDiscount && hasStaffPermission(activeStaff, 'canDiscount')),
            canRefund: Boolean(base.canRefund && hasStaffPermission(activeStaff, 'canRefund')),
            canManageShift: Boolean(base.canManageShift && hasStaffPermission(activeStaff, 'canManageShift')),
            canViewReports: Boolean(base.canViewReports && hasStaffPermission(activeStaff, 'canViewReports')),
            canManageCatalog: Boolean(base.canManageCatalog && hasStaffPermission(activeStaff, 'canManageCatalog')),
            canManagePurchases: Boolean(base.canManagePurchases && hasStaffPermission(activeStaff, 'canManagePurchases')),
            canManageExpenses: Boolean(base.canManageExpenses && hasStaffPermission(activeStaff, 'canManageExpenses')),
            canSellCredit: Boolean(base.canSellCredit && hasStaffPermission(activeStaff, 'canSellCredit')),
            canManageStaff: false,
          }
    );
    if (!editingStaff && /^(cashier|kitchen)\d*@/i.test(username)) {
      setUsername(suggestUsername('cashier'));
    }
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (!canManageAny || saving) return;

    if (editingStaff && !canManageSpecificStaff(isSuperAdmin, activeStaff, editingStaff)) {
      showToast('🔒 ليست لديك صلاحية تعديل هذا الحساب.', 'rose');
      setModalOpen(false);
      return;
    }
    if (!editingStaff && !isSuperAdmin && staffList.length >= limits.max_staff) {
      setModalOpen(false);
      openQuotaLockedModal('حسابات الموظفين', staffList.length, limits.max_staff);
      return;
    }

    const cleanName = name.trim();
    const cleanUser = (username.trim().toLowerCase().replace(/\s+/g, '') || suggestUsername(role));
    const cleanPin = normalizeAsciiDigits(pin);
    const safeRole: StaffRole = isOwner ? role : 'cashier';

    if (!cleanName) {
      showToast('⚠️ أدخل اسم الموظف.', 'amber');
      return;
    }
    if (!editingStaff && !/^\d{4,8}$/.test(cleanPin)) {
      showToast('⚠️ رمز PIN يجب أن يتكون من 4 إلى 8 أرقام فقط.', 'amber');
      return;
    }
    if (editingStaff && cleanPin.length > 0 && !/^\d{4,8}$/.test(cleanPin)) {
      showToast('⚠️ رمز PIN الجديد يجب أن يتكون من 4 إلى 8 أرقام فقط.', 'amber');
      return;
    }

    const dupUser = staffList.find(
      (s) => s.id !== editingStaff?.id && s.username.toLowerCase() === cleanUser
    );
    if (dupUser) {
      showToast(`⚠️ اسم المستخدم (${cleanUser}) مستخدم بالفعل للموظف "${dupUser.name}".`, 'amber');
      return;
    }
    if (cleanUser === 'admin' || cleanUser === activeTenant.slug.toLowerCase()) {
      showToast(`⚠️ استخدم صيغة مثل cashier2@${activeTenant.slug} لتجنب تعارض اسم الدخول.`, 'amber');
      return;
    }

    if (editingStaff && editingStaff.id === activeStaff?.id) {
      if (!active) {
        showToast('⚠️ لا يمكنك إيقاف حسابك الحالي أثناء تسجيل الدخول به.', 'amber');
        return;
      }
      if (editingStaff.role === 'owner' && safeRole !== 'owner') {
        showToast('⚠️ لا يمكنك خفض صلاحية حسابك الحالي.', 'amber');
        return;
      }
    }

    if (editingStaff && editingStaff.tenant_id !== activeTenant.id) {
      showToast('⚠️ تم تبديل المنشأة النشطة — أعد فتح بيانات الموظف قبل الحفظ.', 'amber');
      setModalOpen(false);
      return;
    }

    setSaving(true);
    staffMutationBusyRef.current = true;
    try {
      const freshTenantStaff = await db.staff_members
        .where('tenant_id')
        .equals(activeTenant.id)
        .toArray();
      if (cleanPin) {
        const candidateHash = await hashPin(cleanPin, activeTenant.id);
        const dupPinStaff = freshTenantStaff.find(
          (s) => s.id !== editingStaff?.id && s.pin_hash && s.pin_hash === candidateHash
        );
        if (dupPinStaff) {
          showToast(
            `⚠️ رمز PIN هذا مستخدم بالفعل للموظف "${dupPinStaff.name}" — اختر رمزاً مختلفاً.`,
            'amber'
          );
          return;
        }
        // Check cloud PIN uniqueness via dedicated check_staff_pin_in_use RPC (never burns verify_staff_pin rate-limit!)
        const sb = getSupabaseClient();
        if (sb && (typeof navigator === 'undefined' || navigator.onLine)) {
          try {
            const { data: sess } = await sb.auth.getSession();
            if (sess.session) {
              const { data: checkRes, error: checkErr } = await sb.rpc('check_staff_pin_in_use', {
                p_tenant_id: activeTenant.id,
                p_pin_hash: candidateHash,
                p_exclude_staff_id: editingStaff?.id ?? null,
              });
              if (!checkErr && checkRes && typeof checkRes === 'object') {
                const inUse = checkRes as { in_use?: boolean; staff_id?: string; staff_name?: string };
                if (inUse.in_use) {
                  const matchName =
                    inUse.staff_name ||
                    staffList.find((s) => s.id === inUse.staff_id)?.name ||
                    'موظف آخر';
                  showToast(
                    `⚠️ رمز PIN هذا مستخدم بالفعل للموظف "${matchName}" — اختر رمزاً مختلفاً.`,
                    'amber'
                  );
                  return;
                }
              }
            }
          } catch {
            // Non-blocking fallback when offline or RPC not yet deployed
          }
        }
      }

      // Prevent privilege escalation: non-owners can never grant permissions they don't hold
      // and cannot modify their own permissions
      const isEditingSelf = Boolean(editingStaff && editingStaff.id === activeStaff?.id);
      let finalPermissions: StaffPermissions;
      if (safeRole === 'owner') {
        finalPermissions = { ...ROLE_DEFAULT_PERMISSIONS.owner };
      } else if (!isOwner && isEditingSelf && editingStaff) {
        finalPermissions = {
          ...ROLE_DEFAULT_PERMISSIONS[editingStaff.role],
          ...editingStaff.permissions,
          canViewKds: hasStaffPermission(editingStaff, 'canViewKds'),
        };
      } else if (isOwner) {
        finalPermissions = { ...permissions };
      } else {
        finalPermissions = {
          canSell: Boolean(permissions.canSell && hasStaffPermission(activeStaff, 'canSell')),
          canViewKds: Boolean(permissions.canViewKds && hasStaffPermission(activeStaff, 'canViewKds')),
          canDiscount: Boolean(permissions.canDiscount && hasStaffPermission(activeStaff, 'canDiscount')),
          canRefund: Boolean(permissions.canRefund && hasStaffPermission(activeStaff, 'canRefund')),
          canManageShift: Boolean(permissions.canManageShift && hasStaffPermission(activeStaff, 'canManageShift')),
          canViewReports: Boolean(permissions.canViewReports && hasStaffPermission(activeStaff, 'canViewReports')),
          canManageCatalog: Boolean(permissions.canManageCatalog && hasStaffPermission(activeStaff, 'canManageCatalog')),
          canManagePurchases: Boolean(permissions.canManagePurchases && hasStaffPermission(activeStaff, 'canManagePurchases')),
          canManageExpenses: Boolean(permissions.canManageExpenses && hasStaffPermission(activeStaff, 'canManageExpenses')),
          canSellCredit: Boolean(permissions.canSellCredit && hasStaffPermission(activeStaff, 'canSellCredit')),
          canManageStaff: false,
        };
      }

      if (safeRole !== 'owner' && !Object.values(finalPermissions).some(Boolean)) {
        showToast('⚠️ اختر صلاحية واحدة على الأقل للموظف قبل الحفظ.', 'amber');
        return;
      }

      const nowIso = new Date().toISOString();

      if (editingStaff) {
        const activeOwners = freshTenantStaff.filter((s) => s.role === 'owner' && s.active).length;
        if (
          editingStaff.role === 'owner' &&
          editingStaff.active &&
          activeOwners <= 1 &&
          (safeRole !== 'owner' || !active)
        ) {
          showToast('⚠️ لا يمكن إيقاف أو تغيير دور آخر مالك نشط في المنشأة.', 'rose');
          return;
        }
        // Prevent reactivating an inactive account whose PIN collides with an active employee
        if (!editingStaff.active && active && !cleanPin && editingStaff.pin_hash) {
          const activeCollision = freshTenantStaff.find(
            (s) => s.id !== editingStaff.id && s.active && s.pin_hash === editingStaff.pin_hash
          );
          if (activeCollision) {
            showToast(
              `⚠️ رمز PIN هذا الحساب يتعارض الآن مع "${activeCollision.name}" — أدخل رمز PIN جديداً لإعادة التفعيل.`,
              'amber'
            );
            return;
          }
        }

        const nextHash = cleanPin
          ? await hashPin(cleanPin, activeTenant.id)
          : editingStaff.pin_hash;

        const updated: StaffMember = {
          ...editingStaff,
          tenant_id: activeTenant.id,
          name: cleanName,
          username: cleanUser,
          role: safeRole,
          pin_hash: nextHash,
          active,
          permissions: finalPermissions,
          updated_at: nowIso,
        };
        await writeWithOutbox({
          table: db.staff_members,
          record: updated,
          tenantId: activeTenant.id,
          entityType: 'staff_member',
        });
        await recordAuditEvent(
          'tenant_ops',
          `${activeStaff?.name || 'مدير'} (${activeTenant.name_ar})`,
          `تعديل حساب ${getRoleLabelAr(safeRole)}: ${cleanName} (${cleanUser})`,
          activeTenant.id
        );
        showToast(`✅ تم تحديث حساب "${cleanName}" بنجاح`, 'forest');
      } else {
        const targetBranchId = activeBranch?.id || activeTenant.active_branch_id || '';
        if (!targetBranchId) {
          showToast('⚠️ لا يوجد فرع نشط لربط الموظف به.', 'rose');
          return;
        }
        const pinHash = await hashPin(cleanPin, activeTenant.id);
        const created: StaffMember = {
          id: generateUuidV4(),
          tenant_id: activeTenant.id,
          branch_id: targetBranchId,
          auth_user_id: null,
          name: cleanName,
          username: cleanUser,
          role: safeRole,
          pin_hash: pinHash,
          active,
          permissions: finalPermissions,
          created_at: nowIso,
          updated_at: nowIso,
        };
        await writeWithOutbox({
          table: db.staff_members,
          record: created,
          tenantId: activeTenant.id,
          entityType: 'staff_member',
        });
        await recordAuditEvent(
          'tenant_ops',
          `${activeStaff?.name || 'مدير'} (${activeTenant.name_ar})`,
          `إنشاء حساب ${getRoleLabelAr(safeRole)} جديد: ${cleanName} (${cleanUser})`,
          activeTenant.id
        );
        showToast(`✅ تم إنشاء حساب "${cleanName}" (${cleanUser} / PIN: ${cleanPin})`, 'forest');
      }

      await refreshTenantContext(activeTenant.id, activeStaff?.id);
      setModalOpen(false);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر حفظ بيانات الموظف', 'rose');
    } finally {
      staffMutationBusyRef.current = false;
      setSaving(false);
    }
  };

  const handleToggleActive = async (target: StaffMember) => {
    if (staffMutationBusyRef.current || busyToggleIds.has(target.id)) return;
    if (!canManageSpecificStaff(isSuperAdmin, activeStaff, target)) {
      showToast('🔒 صلاحيتك تتيح إدارة حسابات الكاشيرين فقط.', 'amber');
      return;
    }
    if (target.id === activeStaff?.id) {
      showToast('⚠️ لا يمكنك إيقاف حسابك الحالي أثناء تسجيل الدخول به.', 'amber');
      return;
    }

    staffMutationBusyRef.current = true;
    setBusyToggleIds((prev) => new Set(prev).add(target.id));
    try {
      const freshTenantStaff = await db.staff_members
        .where('tenant_id')
        .equals(activeTenant.id)
        .toArray();
      const freshTarget = freshTenantStaff.find((s) => s.id === target.id);
      if (!freshTarget) return;
      const activeOwners = freshTenantStaff.filter((s) => s.role === 'owner' && s.active).length;
      if (freshTarget.role === 'owner' && freshTarget.active && activeOwners <= 1) {
        showToast('⚠️ لا يمكن إيقاف آخر مالك نشط في المنشأة.', 'rose');
        return;
      }
      if (!freshTarget.active && freshTarget.pin_hash) {
        const activeCollision = freshTenantStaff.find(
          (s) => s.id !== freshTarget.id && s.active && s.pin_hash === freshTarget.pin_hash
        );
        if (activeCollision) {
          showToast(
            `⚠️ تعذر التفعيل: رمز PIN يتعارض مع "${activeCollision.name}" — اضغط تعديل لتعيين رمز PIN جديد.`,
            'amber'
          );
          return;
        }
      }
      const updated: StaffMember = {
        ...freshTarget,
        active: !freshTarget.active,
        updated_at: new Date().toISOString(),
      };
      await writeWithOutbox({
        table: db.staff_members,
        record: updated,
        tenantId: activeTenant.id,
        entityType: 'staff_member',
      });
      await recordAuditEvent(
        'tenant_ops',
        `${activeStaff?.name || 'مدير'} (${activeTenant.name_ar})`,
        `${updated.active ? 'إعادة تفعيل' : 'إيقاف'} حساب ${getRoleLabelAr(freshTarget.role)}: ${freshTarget.name}`,
        activeTenant.id
      );
      await refreshTenantContext(activeTenant.id, activeStaff?.id);
      showToast(updated.active ? `✅ تم تفعيل "${target.name}"` : `⛔ تم إيقاف "${target.name}"`, 'forest');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر تحديث حالة الحساب', 'rose');
    } finally {
      staffMutationBusyRef.current = false;
      setBusyToggleIds((prev) => {
        const next = new Set(prev);
        next.delete(target.id);
        return next;
      });
    }
  };

  const handleDelete = (target: StaffMember) => {
    if (!canManageSpecificStaff(isSuperAdmin, activeStaff, target)) {
      showToast('🔒 صلاحيتك تتيح حذف حسابات الكاشيرين فقط.', 'amber');
      return;
    }
    if (target.id === activeStaff?.id) {
      showToast('⚠️ لا يمكنك حذف حسابك النشط حالياً.', 'rose');
      return;
    }
    const activeOwners = staffList.filter((s) => s.role === 'owner' && s.active).length;
    if (target.role === 'owner' && target.active && activeOwners <= 1) {
      showToast('⚠️ لا يمكن حذف آخر مالك نشط في المنشأة.', 'rose');
      return;
    }

    openConfirm({
      title: 'حذف حساب موظف',
      message: `هل أنت متأكد من حذف حساب "${target.name}" (${target.username}) نهائياً؟ ستبقى الفواتير السابقة مسجلة باسمه.`,
      confirmLabel: 'حذف الحساب',
      danger: true,
      onConfirm: async () => {
        if (staffMutationBusyRef.current) return;
        staffMutationBusyRef.current = true;
        try {
          const freshTenantStaff = await db.staff_members
            .where('tenant_id')
            .equals(activeTenant.id)
            .toArray();
          const freshOwners = freshTenantStaff.filter((s) => s.role === 'owner' && s.active).length;
          const freshTarget = freshTenantStaff.find((s) => s.id === target.id);
          if (!freshTarget) return;
          if (freshTarget.role === 'owner' && freshTarget.active && freshOwners <= 1) {
            showToast('⚠️ لا يمكن حذف آخر مالك نشط في المنشأة.', 'rose');
            return;
          }
          await deleteWithOutbox({
            table: db.staff_members,
            id: target.id,
            tenantId: activeTenant.id,
            entityType: 'staff_member',
          });
          await recordAuditEvent(
            'tenant_ops',
            `${activeStaff?.name || 'مدير'} (${activeTenant.name_ar})`,
            `حذف حساب ${getRoleLabelAr(target.role)}: ${target.name}`,
            activeTenant.id
          );
          await refreshTenantContext(activeTenant.id, activeStaff?.id);
          showToast(`🗑️ تم حذف حساب "${target.name}"`, 'amber');
        } finally {
          staffMutationBusyRef.current = false;
        }
      },
    });
  };

  const chooseLevel = async (target: StaffMember, view: PosView) => {
    if (getStaffView(activeTenant, target.id) === view) return;
    try {
      await updateAppPrefs(activeTenant, (p) => ({
        ...p,
        staff_view: { ...p.staff_view, [target.id]: view },
      }));
      showToast(`✅ ${target.name}: ${view === 'simple' ? 'مبتدئ' : 'محترف'}`, 'forest');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر حفظ مستوى الموظف', 'rose');
    }
  };

  const handleCopyUsername = async (target: StaffMember) => {
    const roleTitle = isKdsOnlyStaff(target) ? 'مطبخ فقط (KDS)' : getRoleLabelAr(target.role);
    const txt = `بيانات الدخول إلى ${activeTenant.name_ar} (حلويات POS):\n• الموظف: ${target.name} (${roleTitle})\n• اسم المستخدم: ${target.username}\n• ملاحظة: رمز PIN محفوظ بتشفير آمن`;
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(txt);
      showToast(`📋 تم نسخ بيانات "${target.name}" (${target.username})`, 'forest');
    } catch {
      showToast('⚠️ تعذر النسخ التلقائي في هذا المتصفح', 'amber');
    }
  };

  return (
    <div className="space-y-4">
      <div className="bg-white rounded-2xl p-4 border border-gray-200 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-extrabold text-base text-gray-900">👥 حسابات الكاشيرين والموظفين وصلاحياتهم</h2>
          <p className="text-xs text-gray-500">
            الرموز السرية (PIN) مشفرة بتجزئة SHA-256 ولا تُحفظ نصاً صريحاً • الحد المسموح بالباقة: {staffList.length} / {limits.max_staff}
          </p>
        </div>
        {canManageAny && (
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={() => openCreateModal('cashier')} className="btn btn-primary btn-md">
              ➕ إضافة كاشير
            </button>
            {(isOwner || hasStaffPermission(activeStaff, 'canViewKds')) && (
              <button
                type="button"
                onClick={() => openCreateModal('cashier', 'kds_only')}
                className="btn btn-secondary btn-md"
              >
                👨‍🍳 إضافة موظف مطبخ (KDS)
              </button>
            )}
            {isOwner && (
              <button type="button" onClick={() => openCreateModal('manager')} className="btn btn-soft btn-md">
                ⭐ إضافة مشرف فرع
              </button>
            )}
          </div>
        )}
      </div>

      {isOwner && (
        <p className="text-xs text-gray-600">
          <strong>مبتدئ:</strong> كلام بسيط وأزرار أقل. <strong>محترف:</strong> كل الأدوات والمصطلحات.
          الشكل يتغيّر وحده عندما يدخل الموظف برمزه.
        </p>
      )}

      <div className="bg-white rounded-2xl border border-gray-200 overflow-x-auto">
        <table className="w-full text-right border-collapse text-xs sm:text-sm">
          <thead>
            <tr className="bg-stoneBg text-gray-600 text-xs font-extrabold border-b border-gray-200">
              <th scope="col" className="py-3 px-4">الموظف</th>
              <th scope="col" className="py-3 px-3">اسم المستخدم</th>
              <th scope="col" className="py-3 px-3">الدور</th>
              {isOwner && <th scope="col" className="py-3 px-3 text-center">مستوى الاستخدام</th>}
              <th scope="col" className="py-3 px-3 text-center">الحالة</th>
              <th scope="col" className="py-3 px-4 text-center">إجراءات</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {staffList.map((s) => {
              const manageable = canManageSpecificStaff(isSuperAdmin, activeStaff, s);
              const isMe = s.id === activeStaff?.id;
              const kdsOnly = isKdsOnlyStaff(s);
              return (
                <tr key={s.id} className="hover:bg-stoneBg/50">
                  <td className="py-3 px-4 font-extrabold text-gray-900">
                    {s.role === 'owner' ? '👑' : s.role === 'manager' ? '⭐' : kdsOnly ? '👨‍🍳' : '🖥️'}{' '}
                    {s.name}{' '}
                    {isMe && (
                      <span className="px-1.5 py-0.5 rounded bg-forest text-white text-[10px]">أنت</span>
                    )}
                  </td>
                  <td className="py-3 px-3 font-mono text-xs text-gray-600" dir="ltr">
                    {s.username}
                  </td>
                  <td className="py-3 px-3 font-bold text-gray-700">
                    {kdsOnly ? (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200 text-[11px] font-extrabold">
                        👨‍🍳 مطبخ فقط (KDS)
                      </span>
                    ) : (
                      getRoleLabelAr(s.role)
                    )}
                  </td>
                  {isOwner && (
                    <td className="py-3 px-3 text-center">
                      <div className="segmented-group inline-flex" role="group" aria-label={`مستوى ${s.name}`}>
                        {(
                          [
                            ['simple', 'مبتدئ'],
                            ['pro', 'محترف'],
                          ] as const
                        ).map(([view, label]) => {
                          const on = getStaffView(activeTenant, s.id) === view;
                          return (
                            <button
                              key={view}
                              type="button"
                              aria-pressed={on}
                              onClick={() => void chooseLevel(s, view)}
                              className={`segmented-item ${on ? 'is-active' : ''}`}
                            >
                              {label}
                            </button>
                          );
                        })}
                      </div>
                    </td>
                  )}
                  <td className="py-3 px-3 text-center">
                    <span
                      className={`px-2 py-0.5 rounded-full text-[11px] font-extrabold ${
                        s.active
                          ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                          : 'bg-rose-50 text-rose-700 border border-rose-200'
                      }`}
                    >
                      {s.active ? '✓ نشط' : '⛔ موقوف'}
                    </span>
                  </td>
                  <td className="py-3 px-4 text-center">
                    {manageable ? (
                      <div className="tbl-actions">
                        <button
                          type="button"
                          onClick={() => handleCopyUsername(s)}
                          className="btn btn-secondary btn-sm"
                          title="نسخ بيانات الدخول"
                        >
                          📋 نسخ
                        </button>
                        <button
                          type="button"
                          onClick={() => openEditModal(s)}
                          className="btn btn-soft btn-sm"
                        >
                          ✏️ تعديل
                        </button>
                        {!isMe && (
                          <>
                            <button
                              type="button"
                              disabled={busyToggleIds.has(s.id)}
                              onClick={() => void handleToggleActive(s)}
                              className="btn btn-secondary btn-sm"
                            >
                              {busyToggleIds.has(s.id) ? '...' : s.active ? 'إيقاف' : 'تفعيل'}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDelete(s)}
                              aria-label={`حذف ${s.name}`}
                              className="btn btn-danger btn-icon-sm"
                            >
                              🗑️
                            </button>
                          </>
                        )}
                      </div>
                    ) : (
                      <span className="text-[11px] text-gray-600 font-bold">🔒 محمي</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Add / Edit Staff Modal */}
      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editingStaff ? '✏️ تعديل حساب الموظف وصلاحياته' : '➕ إضافة حساب موظف / كاشير'}
        maxWidthClass="max-w-lg"
      >
        <form onSubmit={handleSave} className="space-y-3.5">
          {!isOwner && (
            <div className="rounded-xl px-3 py-2 bg-blue-50 border border-blue-200 text-blue-900 text-[11px] font-bold">
              ℹ️ بصفتك مشرف فرع، يمكنك إدارة حسابات <strong>الكاشيرين</strong> فقط.
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="stf-name-inp" className="block text-xs font-bold text-gray-700 mb-1">
                اسم الموظف / الكاشير *
              </label>
              <input
                id="stf-name-inp"
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="مثال: خالد - كاشير المساء"
                className="w-full h-10 px-3 bg-stoneBg border border-gray-200 rounded-xl text-sm font-bold focus:outline-none focus:border-forest focus:bg-white"
              />
            </div>
            <div>
              <label htmlFor="stf-pin-inp" className="block text-xs font-bold text-gray-700 mb-1">
                {editingStaff ? 'رمز PIN جديد (اتركه فارغاً للإبقاء)' : 'رمز PIN (4-8 أرقام) *'}
              </label>
              <div className="flex items-center gap-1.5">
                <input
                  id="stf-pin-inp"
                  type="text"
                  required={!editingStaff}
                  minLength={editingStaff ? undefined : 4}
                  maxLength={8}
                  inputMode="numeric"
                  dir="ltr"
                  value={pin}
                  onChange={(e) => setPin(normalizeAsciiDigits(e.target.value).slice(0, 8))}
                  placeholder={editingStaff ? '••••' : '1111'}
                  className="w-full h-10 px-3 bg-stoneBg border border-gray-200 rounded-xl text-sm font-mono font-extrabold focus:outline-none focus:border-forest focus:bg-white"
                />
                <button
                  type="button"
                  onClick={generateUniquePin}
                  className="btn btn-soft h-10 px-2.5 rounded-xl text-xs shrink-0"
                >
                  🎲 توليد
                </button>
              </div>
            </div>
          </div>

          <div>
            <label htmlFor="stf-user-inp" className="block text-xs font-bold text-gray-700 mb-1">
              اسم المستخدم للدخول العام *
            </label>
            <input
              id="stf-user-inp"
              type="text"
              required
              dir="ltr"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder={`cashier@${activeTenant.slug}`}
              className="w-full h-10 px-3 bg-stoneBg border border-gray-200 rounded-xl text-xs font-mono font-bold focus:outline-none focus:border-forest focus:bg-white"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-center">
            <div>
              <label htmlFor="stf-role-sel" className="block text-xs font-bold text-gray-700 mb-1">
                الدور الوظيفي
              </label>
              <select
                id="stf-role-sel"
                value={role}
                onChange={(e) => handleRoleChange(e.target.value as StaffRole)}
                className="w-full h-10 px-3 bg-stoneBg border border-gray-200 rounded-xl text-xs font-extrabold focus:outline-none focus:border-forest"
              >
                <option value="cashier">كاشير (Cashier)</option>
                {isOwner && <option value="manager">مشرف فرع (Manager)</option>}
                {isOwner && <option value="owner">مالك / مدير عام (Owner)</option>}
              </select>
            </div>
            <label className="flex items-center gap-2 cursor-pointer pt-4">
              <input name="staff_manager_panel_checkbox_1"
                type="checkbox"
                checked={active}
                onChange={(e) => setActive(e.target.checked)}
                className="w-4 h-4 accent-forest rounded"
              />
              <span className="text-xs font-bold text-gray-700">حساب نشط ومسموح له بالدخول</span>
            </label>
          </div>

          <div className="bg-stoneBg rounded-2xl p-3.5 border border-gray-200 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-extrabold text-gray-800">مصفوفة الصلاحيات التفصيلية:</p>
              {role !== 'owner' && !(!isOwner && editingStaff && editingStaff.id === activeStaff?.id) && (
                <div className="flex flex-wrap items-center gap-1.5">
                  {(isOwner || hasStaffPermission(activeStaff, 'canViewKds')) && (
                    <button
                      type="button"
                      onClick={() => applyPermissionPreset('kds_only')}
                      className="btn btn-secondary btn-sm !h-7 !px-2.5 !text-[11px]"
                    >
                      👨‍🍳 قالب مطبخ فقط (KDS)
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => applyPermissionPreset('cashier_default')}
                    className="btn btn-ghost btn-sm !h-7 !px-2.5 !text-[11px]"
                  >
                    🖥️ قالب كاشير افتراضي
                  </button>
                </div>
              )}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
              {PERMISSION_KEYS.map((key) => {
                const isSelfNonOwner = !isOwner && Boolean(editingStaff && editingStaff.id === activeStaff?.id);
                const actorLacksPerm = !isOwner && !hasStaffPermission(activeStaff, key);
                const disabled =
                  role === 'owner' ||
                  isSelfNonOwner ||
                  (!isOwner && key === 'canManageStaff') ||
                  actorLacksPerm;
                return (
                  <label key={key} className="flex items-center gap-2 cursor-pointer">
                    <input name="staff_manager_panel_checkbox_2"
                      type="checkbox"
                      disabled={disabled}
                      checked={role === 'owner' ? true : Boolean(permissions[key])}
                      onChange={(e) =>
                        setPermissions((prev) => ({ ...prev, [key]: e.target.checked }))
                      }
                      className="w-4 h-4 accent-forest"
                    />
                    <span className={disabled ? 'opacity-60' : ''}>{PERMISSION_LABELS_AR[key]}</span>
                  </label>
                );
              })}
            </div>
            {role !== 'owner' &&
              permissions.canViewKds &&
              !permissions.canSell &&
              !permissions.canDiscount &&
              !permissions.canRefund &&
              !permissions.canManageShift &&
              !permissions.canViewReports &&
              !permissions.canManageCatalog &&
              !permissions.canManagePurchases &&
              !permissions.canManageExpenses &&
              !permissions.canSellCredit &&
              !permissions.canManageStaff && (
                <div className="rounded-xl px-3 py-2 bg-amber-50 border border-amber-200 text-amber-900 text-[11px] font-bold">
                  👨‍🍳 وضع المطبخ فقط مفعّل: سيفتح لهذا الموظف تلقائياً شاشة تحضير المطبخ (KDS) ولوحة نداء البيجر فقط دون الوصول للكاشير أو المخزون أو الإدارة.
                </div>
              )}
          </div>

          <div className="flex items-center gap-2 pt-1">
            <button type="submit" disabled={saving} className="btn btn-primary btn-md flex-1">
              {saving ? '⏳ جاري الحفظ...' : 'حفظ الموظف والصلاحيات'}
            </button>
            <button type="button" onClick={() => setModalOpen(false)} className="btn btn-ghost btn-md">
              إلغاء
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
