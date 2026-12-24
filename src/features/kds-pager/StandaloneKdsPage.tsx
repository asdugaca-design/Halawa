import { channelLabel } from '../../services/channels';
import { visibleModifiers } from '../../services/itemOptions';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import {
  DEFAULT_PLAN_MATRIX,
  type DisplayLangMode,
  type PlanDefinition,
  type PlanId,
} from '../../contracts/constants';
import type { KdsTicket, Tenant } from '../../contracts/types';
import {
  db,
  getOutboxRuntimeContext,
  isDemoTenantId,
  seedInitialDemoDataIfEmpty,
  setOutboxRuntimeContext,
  shouldSkipOutboxForTenant,
} from '../../db/dexie';
import { flushSyncOutbox } from '../../db/syncOutbox';
import { smartTranslateFoodPhraseEn, uiLabel } from '../../services/bilingual';
import {
  canStaffAccessSection,
  hasSubscriptionFeature,
  isTenantSuspendedOrExpired,
} from '../../services/entitlements';
import { subscribeTenantOpsRealtime } from '../../services/realtime';
import { isOfflineLanMode } from '../../services/offlineLanFlag';
import { playPagerChime, unlockPagerAudio } from '../../services/sound';
import { parseTableTabRoundFromInvoice } from '../../services/tableTabHelpers';
import { getSupabaseClient } from '../../services/supabaseClient';
import { isProductionCloudSaasMode, useAuthStore } from '../../stores/authStore';
import { useOpsStore } from '../../stores/opsStore';
import { useUiStore } from '../../stores/uiStore';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function StandaloneKdsPage() {
  const { tenantSlug = 'alasalah' } = useParams();
  const [searchParams] = useSearchParams();
  const rawBranchParam = searchParams.get('branch');
  const branchParam = rawBranchParam && UUID_RE.test(rawBranchParam) ? rawBranchParam : null;
  const activeTenantId = useAuthStore((s) => s.activeTenant?.id ?? null);
  const activeTenantSlug = useAuthStore((s) => s.activeTenant?.slug ?? null);
  const activeBranchId = useAuthStore((s) => s.activeBranch?.id ?? null);
  const kdsTickets = useOpsStore((s) => s.kdsTickets);
  const loadOps = useOpsStore((s) => s.loadOps);
  const advanceKdsTicketStatus = useOpsStore((s) => s.advanceKdsTicketStatus);
  const ringKdsTicketPager = useOpsStore((s) => s.ringKdsTicketPager);
  const showToast = useUiStore((s) => s.showToast);

  const [resolvedTenantId, setResolvedTenantId] = useState<string>('');
  const [resolvedBranchId, setResolvedBranchId] = useState<string | null>(null);
  const [storeName, setStoreName] = useState<string>('');
  const [soundEnabled, setSoundEnabled] = useState<boolean>(true);
  const [audioUnlocked, setAudioUnlocked] = useState<boolean>(false);
  const [langMode, setLangMode] = useState<DisplayLangMode>('both');
  const [notFoundError, setNotFoundError] = useState<string>('');
  const [nowTick, setNowTick] = useState<number>(() => Date.now());
  const [busyTicketIds, setBusyTicketIds] = useState<Set<string>>(() => new Set());

  const seenPendingIdsRef = useRef<Set<string>>(new Set());
  const initializedPendingRef = useRef<boolean>(false);
  const initialLoadDoneRef = useRef<boolean>(false);
  const pollingInFlightRef = useRef<boolean>(false);

  const pullCloudKdsTickets = useCallback(async (tenantId: string, branchId: string | null) => {
    if (isOfflineLanMode()) {
      try {
        const bq = branchId ? `?branch=${encodeURIComponent(branchId)}` : '';
        const res = await fetch(
          `/api/local/public/kds-board/${encodeURIComponent(tenantSlug.trim().toLowerCase())}${bq}`,
          { method: 'GET', cache: 'no-store' }
        );
        if (!res.ok) return;
        const data = (await res.json()) as { tickets?: KdsTicket[] };
        if (Array.isArray(data?.tickets)) {
          const toPut = data.tickets.map((k) => ({ ...k, order_id: k.order_id || '' }));
          await db.kds_tickets.bulkPut(toPut);
        }
      } catch {
        // Non-blocking LAN refresh
      }
      return;
    }
    if (!tenantId || shouldSkipOutboxForTenant(tenantId)) return;
    const sb = getSupabaseClient();
    if (!sb || (typeof navigator !== 'undefined' && !navigator.onLine)) return;
    try {
      const { data: sess } = await sb.auth.getSession();
      if (!sess.session) return;
      let query = sb
        .from('kds_tickets')
        .select('*')
        .eq('tenant_id', tenantId)
        .order('created_at', { ascending: false })
        .limit(120);
      if (branchId) query = query.eq('branch_id', branchId);
      const { data: rows } = await query;
      if (!rows?.length) return;
      const pendingOutbox = await db.sync_outbox.where('tenant_id').equals(tenantId).toArray();
      const pendingTicketIds = new Set<string>();
      for (const item of pendingOutbox) {
        const p = item.payload;
        if (!p) continue;
        if (typeof p.id === 'string' && p.id) pendingTicketIds.add(p.id);
        if (typeof p.kds_ticket_id === 'string' && p.kds_ticket_id) pendingTicketIds.add(p.kds_ticket_id);
      }
      const toPut = (rows as KdsTicket[])
        .filter((k) => !pendingTicketIds.has(k.id))
        .map((k) => ({ ...k, order_id: k.order_id || '' }));
      if (toPut.length > 0) {
        await db.kds_tickets.bulkPut(toPut);
      }
    } catch {
      // Non-blocking network pull
    }
  }, []);

  useEffect(() => {
    const clock = window.setInterval(() => setNowTick(Date.now()), 30000);
    return () => window.clearInterval(clock);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const prevOutboxCtx = getOutboxRuntimeContext();
    let modifiedOutboxCtx = false;
    initializedPendingRef.current = false;
    initialLoadDoneRef.current = false;
    seenPendingIdsRef.current = new Set();

    void (async () => {
      setNotFoundError('');
      setResolvedTenantId('');
      setResolvedBranchId(null);
      await db.open();
      if (isOfflineLanMode()) {
        try {
          const bq = branchParam ? `?branch=${encodeURIComponent(branchParam)}` : '';
          const res = await fetch(
            `/api/local/public/kds-board/${encodeURIComponent(tenantSlug.trim().toLowerCase())}${bq}`,
            { method: 'GET', cache: 'no-store' }
          );
          if (res.ok) {
            const lanData = (await res.json()) as {
              tenant?: { id: string; name_ar: string; sound_enabled?: boolean };
              branch_id?: string | null;
              tickets?: KdsTicket[];
            };
            if (lanData?.tenant && !cancelled) {
              const rows = Array.isArray(lanData.tickets)
                ? lanData.tickets.map((k) => ({ ...k, order_id: k.order_id || '' }))
                : [];
              if (rows.length > 0) await db.kds_tickets.bulkPut(rows);
              const targetBranch = lanData.branch_id ?? branchParam ?? null;
              setStoreName(lanData.tenant.name_ar);
              setSoundEnabled(lanData.tenant.sound_enabled !== false);
              await loadOps(lanData.tenant.id, targetBranch);
              if (cancelled) return;
              const initialPending = useOpsStore
                .getState()
                .kdsTickets.filter((k) => k.tenant_id === lanData.tenant!.id && k.status === 'pending');
              seenPendingIdsRef.current = new Set(initialPending.map((k) => k.id));
              initialLoadDoneRef.current = true;
              initializedPendingRef.current = true;
              setResolvedTenantId(lanData.tenant.id);
              setResolvedBranchId(targetBranch);
              return;
            }
          }
        } catch {
          // Fall through to local Dexie check
        }
      }
      const prodCloud = isProductionCloudSaasMode();
      if (!prodCloud) {
        await seedInitialDemoDataIfEmpty();
      }
      // Hydrate auth/staff state on direct standalone KDS URL opens so staff RBAC is always enforced
      if (!useAuthStore.getState().initialized) {
        await useAuthStore.getState().bootstrap();
        if (cancelled) return;
      }

      const normalizedSlug = tenantSlug.trim().toLowerCase();
      const sb = getSupabaseClient();
      const isOnline = typeof navigator === 'undefined' || navigator.onLine;
      let isSuperAdminJwt = false;
      let hasCloudSession = false;

      if (sb) {
        try {
          const { data: sess } = await sb.auth.getSession();
          hasCloudSession = Boolean(sess.session);
          isSuperAdminJwt = sess.session?.user?.app_metadata?.role === 'super_admin';
        } catch {
          hasCloudSession = false;
        }
      }

      const authState = useAuthStore.getState();
      const allTenants = await db.tenants.toArray();
      const cachedLocal =
        allTenants.find((x) => x.slug.toLowerCase() === normalizedSlug) ||
        (authState.activeTenant?.slug.toLowerCase() === normalizedSlug
          ? authState.activeTenant
          : null);
      const isKnownDemoSlug = Boolean(cachedLocal && isDemoTenantId(cachedLocal.id));

      let t: Tenant | null = null;
      let cloudChecked = false;

      // Always verify live tenant membership & subscription status from Supabase when online with a cloud session
      if (sb && hasCloudSession && isOnline && !isKnownDemoSlug) {
        try {
          const { data: cloudTenant, error: cloudErr } = await sb
            .from('tenants')
            .select('*')
            .eq('slug', normalizedSlug)
            .maybeSingle();
          if (!cloudErr) {
            cloudChecked = true;
            if (cloudTenant) {
              t = cloudTenant as Tenant;
              const conflicting = await db.tenants.where('slug').equals(t.slug).first();
              if (conflicting && conflicting.id !== t.id) {
                await db.tenants.delete(conflicting.id);
              }
              await db.tenants.put(t);
            }
          }
        } catch {
          // Network failure — allow verified offline fallback below
        }
      }

      if (!t && !cloudChecked) {
        t = cachedLocal;
      }

      if (cancelled) return;

      if (!t) {
        setNotFoundError('يرجى تسجيل الدخول بحساب المنشأة على هذا الجهاز أولاً لفتح شاشة المطبخ.');
        return;
      }

      const demoTenant = isDemoTenantId(t.id);
      if (prodCloud && !demoTenant && !hasCloudSession) {
        setNotFoundError('انتهت جلسة الدخول — يرجى تسجيل الدخول بحساب المنشأة لفتح شاشة المطبخ.');
        return;
      }

      // Offline cross-tenant isolation: ensure cached local tenant matches active session (unless Super Admin / Demo)
      if (!cloudChecked && !isSuperAdminJwt && !demoTenant) {
        const sessionTenantId = authState.session?.tenant_id ?? authState.activeTenant?.id ?? null;
        if (!sessionTenantId || sessionTenantId !== t.id) {
          setNotFoundError('غير مصرح بفتح شاشة مطبخ لمنشأة أخرى — سجّل الدخول بحساب المنشأة المطلوبة.');
          return;
        }
      }

      // Enforce staff RBAC if an active staff session is loaded for this tenant
      if (
        !isSuperAdminJwt &&
        !demoTenant &&
        authState.activeStaff &&
        authState.activeStaff.tenant_id === t.id &&
        !canStaffAccessSection('kds', false, authState.activeStaff)
      ) {
        setNotFoundError('حساب الموظف الحالي لا يملك صلاحية الوصول إلى شاشة المطبخ (KDS).');
        return;
      }

      // Hydrate latest plan_matrix from Supabase (when online) or Dexie so overrides are respected on standalone boots
      const matrix: Record<PlanId, PlanDefinition> = {
        ...DEFAULT_PLAN_MATRIX,
        ...(authState.planMatrix || {}),
      };
      try {
        const localPlans = await db.plan_matrix.toArray();
        for (const p of localPlans) {
          if (p.plan_id) matrix[p.plan_id] = p;
        }
        if (sb && hasCloudSession && isOnline && !demoTenant) {
          const { data: cloudPlans } = await sb.from('plan_matrix').select('*');
          if (Array.isArray(cloudPlans) && cloudPlans.length > 0) {
            await db.plan_matrix.bulkPut(cloudPlans as PlanDefinition[]);
            for (const p of cloudPlans as PlanDefinition[]) {
              if (p.plan_id) matrix[p.plan_id] = p;
            }
          }
        }
      } catch {
        // Use best available plan matrix
      }

      if (cancelled) return;

      if (!isSuperAdminJwt && !demoTenant) {
        if (isTenantSuspendedOrExpired(t)) {
          setNotFoundError('اشتراك المنشأة موقوف أو منتهٍ — يرجى التجديد لتشغيل شاشة المطبخ.');
          return;
        }
        if (!hasSubscriptionFeature(t, matrix, 'kdsPager')) {
          setNotFoundError('شاشة المطبخ (KDS) غير متاحة ضمن باقة الاشتراك الحالية للمنشأة.');
          return;
        }
      }

      // Initialize outbox runtime context so standalone KDS writes flush to Supabase cleanly
      setOutboxRuntimeContext({
        tenantId: t.id,
        demoMode: demoTenant,
        isSuperAdmin: isSuperAdminJwt,
      });
      modifiedOutboxCtx = true;

      const targetBranch =
        branchParam ||
        (activeTenantId === t.id ? activeBranchId : null) ||
        t.active_branch_id ||
        null;

      setStoreName(t.name_ar);
      setSoundEnabled(t.sound_enabled !== false);
      setLangMode(t.kds_lang_mode || 'both');

      await pullCloudKdsTickets(t.id, targetBranch);
      await loadOps(t.id, targetBranch);
      if (cancelled) return;

      const initialPending = useOpsStore
        .getState()
        .kdsTickets.filter((k) => k.tenant_id === t!.id && k.status === 'pending');
      seenPendingIdsRef.current = new Set(initialPending.map((k) => k.id));
      initialLoadDoneRef.current = true;
      initializedPendingRef.current = true;
      setResolvedTenantId(t.id);
      setResolvedBranchId(targetBranch);

      if (!demoTenant && isOnline) {
        void flushSyncOutbox(false, t.id);
      }
    })();

    return () => {
      cancelled = true;
      if (modifiedOutboxCtx) {
        const st = useAuthStore.getState();
        if (st.session) {
          setOutboxRuntimeContext({
            tenantId: st.isSuperAdmin
              ? (st.activeTenant?.id ?? st.session.preview_tenant_id ?? null)
              : (st.activeTenant?.id ?? st.session.tenant_id ?? null),
            demoMode: Boolean(st.session.demo_mode),
            isSuperAdmin: st.isSuperAdmin,
          });
        } else {
          setOutboxRuntimeContext(prevOutboxCtx);
        }
      }
    };
  }, [tenantSlug, branchParam, activeTenantId, activeTenantSlug, activeBranchId, loadOps, pullCloudKdsTickets]);

  useEffect(() => {
    if (!resolvedTenantId) return;
    const syncAndRefresh = async (pullCloud: boolean) => {
      if (pollingInFlightRef.current) return;
      pollingInFlightRef.current = true;
      try {
        if (pullCloud) {
          if (
            !shouldSkipOutboxForTenant(resolvedTenantId) &&
            (typeof navigator === 'undefined' || navigator.onLine)
          ) {
            const pendingCount = await db.sync_outbox
              .where('tenant_id')
              .equals(resolvedTenantId)
              .filter((row) => row.status === 'pending')
              .count();
            if (pendingCount > 0) {
              await flushSyncOutbox(false, resolvedTenantId);
            }
          }
          await pullCloudKdsTickets(resolvedTenantId, resolvedBranchId);
        }
        await loadOps(resolvedTenantId, resolvedBranchId);
      } finally {
        pollingInFlightRef.current = false;
      }
    };
    const handleOnline = () => {
      void syncAndRefresh(true);
    };
    const unsub = subscribeTenantOpsRealtime({
      tenantId: resolvedTenantId,
      onSyncEvent: (tbl) => {
        if (tbl === 'kds_tickets' || tbl === 'orders') {
          // Realtime already hydrated Dexie; reload ops store without redundant 120-row cloud query
          void syncAndRefresh(false);
        }
      },
    });
    const poll = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void syncAndRefresh(true);
    }, 5000);
    window.addEventListener('online', handleOnline);
    return () => {
      unsub();
      window.clearInterval(poll);
      window.removeEventListener('online', handleOnline);
    };
  }, [resolvedTenantId, resolvedBranchId, loadOps, pullCloudKdsTickets]);

  const scopedTickets = resolvedTenantId
    ? kdsTickets.filter((k) => k.tenant_id === resolvedTenantId)
    : [];
  const pending = scopedTickets.filter((k) => k.status === 'pending');
  const preparing = scopedTickets.filter((k) => k.status === 'preparing');
  const ready = scopedTickets.filter((k) => k.status === 'ready');

  // Chime kitchen tablet whenever a brand-new pending ticket arrives after initial load
  useEffect(() => {
    if (!resolvedTenantId || !initialLoadDoneRef.current) return;
    const nextIds = new Set(pending.map((k) => k.id));
    if (initializedPendingRef.current) {
      let hasNewTicket = false;
      for (const id of nextIds) {
        if (!seenPendingIdsRef.current.has(id)) {
          hasNewTicket = true;
          break;
        }
      }
      if (hasNewTicket) {
        playPagerChime(soundEnabled);
      }
    }
    seenPendingIdsRef.current = nextIds;
    initializedPendingRef.current = true;
  }, [pending, soundEnabled, resolvedTenantId]);

  const advanceTicketSmart = async (
    ticketId: string,
    nextStatus: 'pending' | 'preparing' | 'ready' | 'completed'
  ) => {
    if (isOfflineLanMode()) {
      const res = await fetch('/api/local/public/kds-action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ticket_id: ticketId, action: nextStatus }),
      });
      if (!res.ok) throw new Error('تعذر تحديث حالة التذكرة على الشبكة المحلية');
      const data = (await res.json()) as { ticket?: KdsTicket };
      if (data?.ticket) {
        await db.kds_tickets.put({ ...data.ticket, order_id: data.ticket.order_id || '' });
        if (resolvedTenantId) await loadOps(resolvedTenantId, resolvedBranchId);
      }
      return;
    }
    await advanceKdsTicketStatus(ticketId, nextStatus);
  };

  const ringTicketSmart = async (ticketId: string) => {
    if (isOfflineLanMode()) {
      const res = await fetch('/api/local/public/kds-action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ticket_id: ticketId, action: 'ring' }),
      });
      if (!res.ok) throw new Error('تعذر إرسال نداء البيجر على الشبكة المحلية');
      const data = (await res.json()) as { ticket?: KdsTicket };
      if (data?.ticket) {
        await db.kds_tickets.put({ ...data.ticket, order_id: data.ticket.order_id || '' });
        if (resolvedTenantId) await loadOps(resolvedTenantId, resolvedBranchId);
      }
      return;
    }
    await ringKdsTicketPager(ticketId);
  };

  const runTicketAction = async (ticketId: string, action: () => Promise<unknown>) => {
    if (busyTicketIds.has(ticketId)) return;
    setBusyTicketIds((prev) => new Set(prev).add(ticketId));
    try {
      await action();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر تحديث حالة الطلب بالمطبخ', 'rose');
    } finally {
      setBusyTicketIds((prev) => {
        const next = new Set(prev);
        next.delete(ticketId);
        return next;
      });
    }
  };

  const elapsedMinutes = (iso: string): number => {
    const ms = new Date(iso).getTime();
    if (!Number.isFinite(ms)) return 0;
    return Math.max(0, Math.floor((nowTick - ms) / 60000));
  };

  const soundActive = audioUnlocked && soundEnabled;

  return (
    <div className="min-h-screen bg-stoneBg p-3 sm:p-4 space-y-4 overflow-x-clip">
      <div className="bg-forest text-white rounded-2xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="text-2xl shrink-0">👨‍🍳</span>
          <div className="min-w-0">
            <h1 className="font-extrabold text-sm sm:text-base leading-snug">
              شاشة تحضير المطبخ المستقلة (KDS) {storeName ? `— ${storeName}` : ''}
            </h1>
            <p className="text-xs text-white/95">تحديث لحظي تلقائي مع الكاشير</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 max-w-full">
          <div className="segmented-group">
            {(['ar', 'en', 'both'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setLangMode(m)}
                className={`segmented-item !h-8 !px-2.5 ${langMode === m ? 'is-active' : ''}`}
              >
                {m === 'ar' ? 'عربي' : m === 'en' ? 'EN' : 'مزدوج'}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => {
              if (soundActive) {
                setSoundEnabled(false);
              } else {
                unlockPagerAudio();
                setAudioUnlocked(true);
                setSoundEnabled(true);
                playPagerChime(true);
              }
            }}
            className="btn btn-secondary btn-sm"
          >
            {soundActive ? '🔊 الصوت مفعّل' : '🔇 تفعيل التنبيه'}
          </button>
          <button
            type="button"
            onClick={() => {
              unlockPagerAudio();
              setAudioUnlocked(true);
              if (!document.fullscreenElement) {
                document.documentElement.requestFullscreen?.().catch(() => undefined);
              } else {
                document.exitFullscreen?.().catch(() => undefined);
              }
            }}
            className="btn btn-secondary btn-sm"
            title="ملء الشاشة"
          >
            ⛶
          </button>
          <Link to="/kds" className="btn btn-secondary btn-sm">
            العودة للإدارة
          </Link>
        </div>
      </div>

      {notFoundError ? (
        <div className="max-w-md mx-auto bg-white rounded-3xl border border-amber-200 p-6 text-center space-y-3">
          <p className="text-sm font-extrabold text-gray-900">⚠️ {notFoundError}</p>
          <Link to="/login" className="btn btn-primary btn-md">
            تسجيل الدخول
          </Link>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 items-start">
          {(
            [
              ['pending', '🕒 طلبات جديدة', pending, 'bg-amber-50/70 border-amber-200'],
              ['preparing', '🔥 قيد التحضير', preparing, 'bg-blue-50/70 border-blue-200'],
              ['ready', '🔔 جاهز للاستلام', ready, 'bg-emerald-50/70 border-emerald-200'],
            ] as const
          ).map(([colKey, title, items, colCls]) => (
            <div key={colKey} className={`rounded-2xl p-3.5 border ${colCls} space-y-3 min-h-[380px]`}>
              <div className="flex items-center justify-between border-b border-black/10 pb-2">
                <h2 className="font-extrabold text-sm text-gray-900">{title}</h2>
                <span className="px-2.5 py-0.5 rounded-full bg-white border border-gray-200 text-xs font-extrabold">
                  {items.length}
                </span>
              </div>

              {items.length === 0 ? (
                <p className="py-12 text-center text-xs text-gray-600 font-bold">لا توجد طلبات</p>
              ) : (
                items.map((k) => {
                  const mins = elapsedMinutes(k.created_at);
                  const isLate = colKey !== 'ready' && mins >= 15;
                  const isBusy = busyTicketIds.has(k.id);
                  const tabRoundInfo = parseTableTabRoundFromInvoice(k.invoice_number);
                  return (
                    <div
                      key={k.id}
                      className={`bg-white rounded-2xl p-3.5 border space-y-2.5 ${
                        isLate ? 'border-rose-400 ring-2 ring-rose-100' : 'border-gray-200'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="px-2.5 py-1 rounded-xl bg-forest text-white font-mono text-xs font-extrabold">
                          📟 {k.pager_number}
                        </span>
                        <div className="flex items-center gap-1.5 flex-wrap justify-end">
                          <span
                            className={`text-[11px] font-extrabold px-2 py-0.5 rounded-lg ${
                              isLate ? 'bg-rose-100 text-rose-700' : 'bg-gray-100 text-gray-600'
                            }`}
                          >
                            ⏱ {mins} د
                          </span>
                          <span className="text-[11px] font-bold text-gray-600 bg-stoneBg px-2 py-0.5 rounded-lg">
                            {channelLabel(k) || (k.order_type === 'dine_in' ? `🍽️ طاولة ${k.table_number || '1'}` : '🛍️ سفري')}
                          </span>
                          {tabRoundInfo && (
                            <span className="text-[10px] font-extrabold text-emerald-800 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-lg">
                              جولة #{tabRoundInfo.round}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="space-y-1.5 py-2 border-y border-gray-100 text-xs">
                        {k.items.map((i, idx) => (
                          <div key={`${i.cart_key}_${idx}`} className="flex items-start justify-between gap-2">
                            <div className="font-extrabold text-gray-900">
                              {i.emoji} {uiLabel(i.name_ar, i.name_en, langMode)}
                              {visibleModifiers(i.modifiers).map((m) => (
                                <span key={m.id} className="block text-[11px] text-emerald-700 pr-2">
                                  + {uiLabel(m.name_ar, m.name_en || smartTranslateFoodPhraseEn(m.name_ar), langMode)}
                                </span>
                              ))}
                              {i.removals?.map((r) => (
                                <span key={r.id} className="block text-[11px] text-rose-700 pr-2">
                                  🚫 {uiLabel(r.name_ar, r.name_en || smartTranslateFoodPhraseEn(r.name_ar), langMode)}
                                </span>
                              ))}
                              {i.item_note && (
                                <span className="block text-[11px] text-amber-800 pr-2">
                                  📝 {i.item_note}
                                </span>
                              )}
                            </div>
                            <span className="px-2 py-0.5 rounded-md bg-forest-soft text-forest font-extrabold">
                              ×{i.qty}
                            </span>
                          </div>
                        ))}
                      </div>

                      {k.notes && (
                        <p className="text-[11px] font-bold text-amber-900 bg-amber-50 p-2 rounded-xl border border-amber-200">
                          📝 {k.notes}
                        </p>
                      )}

                      <div className="flex items-center gap-1.5">
                        {colKey === 'pending' && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void runTicketAction(k.id, () => advanceTicketSmart(k.id, 'preparing'))}
                            className="btn btn-primary btn-sm flex-1"
                          >
                            🔥 بدء التحضير
                          </button>
                        )}
                        {colKey === 'preparing' && (
                          <>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void runTicketAction(k.id, () => advanceTicketSmart(k.id, 'pending'))}
                              className="btn btn-ghost btn-sm"
                              title="إرجاع لطلبات جديدة"
                            >
                              ↩️
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() =>
                                void runTicketAction(k.id, async () => {
                                  await advanceTicketSmart(k.id, 'ready');
                                  if (soundEnabled) {
                                    unlockPagerAudio();
                                    setAudioUnlocked(true);
                                    playPagerChime(true);
                                  }
                                })
                              }
                              className="btn btn-accent btn-sm flex-1"
                            >
                              🔔 جاهز + رن البيجر
                            </button>
                          </>
                        )}
                        {colKey === 'ready' && (
                          <>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void runTicketAction(k.id, () => advanceTicketSmart(k.id, 'preparing'))}
                              className="btn btn-ghost btn-sm"
                              title="إرجاع لقيد التحضير"
                            >
                              ↩️
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() =>
                                void runTicketAction(k.id, async () => {
                                  await ringTicketSmart(k.id);
                                  if (soundEnabled) {
                                    unlockPagerAudio();
                                    setAudioUnlocked(true);
                                    playPagerChime(true);
                                  }
                                })
                              }
                              className="btn btn-accent btn-sm flex-1"
                            >
                              🔔 رن البيجر
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void runTicketAction(k.id, () => advanceTicketSmart(k.id, 'completed'))}
                              className="btn btn-primary btn-sm flex-1"
                            >
                              ✅ تم التسليم
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default StandaloneKdsPage;
