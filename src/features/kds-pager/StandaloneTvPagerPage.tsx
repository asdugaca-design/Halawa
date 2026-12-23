import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { DEFAULT_PLAN_MATRIX, type PlanDefinition, type PlanId } from '../../contracts/constants';
import { db, isDemoTenantId, seedInitialDemoDataIfEmpty } from '../../db/dexie';
import { hasSubscriptionFeature, isTenantSuspendedOrExpired } from '../../services/entitlements';
import { subscribeTenantOpsRealtime } from '../../services/realtime';
import { isOfflineLanMode } from '../../services/offlineLanFlag';
import { playPagerChime, unlockPagerAudio } from '../../services/sound';
import { getRuntimeSupabaseConfig, isSupabaseConfigured } from '../../services/supabaseClient';
import { isProductionCloudSaasMode, useAuthStore } from '../../stores/authStore';
import { useOpsStore } from '../../stores/opsStore';

interface PublicTvTicket {
  id: string;
  pager_number: string;
  table_number: string;
  order_type: 'dine_in' | 'takeaway';
  status: 'pending' | 'preparing' | 'ready';
  last_ring_at: string | null;
  ready_at?: string | null;
  updated_at?: string | null;
}

type CloudBoardFetchStatus = 'ok' | 'not_found' | 'transient_error' | 'unconfigured' | 'aborted';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function StandaloneTvPagerPage() {
  const { tenantSlug = 'alasalah' } = useParams();
  const [searchParams] = useSearchParams();
  const rawBranchParam = searchParams.get('branch');
  const branchParam = rawBranchParam && UUID_RE.test(rawBranchParam) ? rawBranchParam : null;
  const activeTenantId = useAuthStore((s) => s.activeTenant?.id ?? null);
  const activeTenantSlug = useAuthStore((s) => s.activeTenant?.slug ?? null);
  const activeBranchId = useAuthStore((s) => s.activeBranch?.id ?? null);
  const kdsTickets = useOpsStore((s) => s.kdsTickets);
  const loadOps = useOpsStore((s) => s.loadOps);

  const [resolvedTenantId, setResolvedTenantId] = useState<string>('');
  const [resolvedBranchId, setResolvedBranchId] = useState<string | null>(null);
  const [storeName, setStoreName] = useState<string>('');
  const [soundEnabled, setSoundEnabled] = useState<boolean>(true);
  const [audioUnlocked, setAudioUnlocked] = useState<boolean>(false);
  const [cloudTickets, setCloudTickets] = useState<PublicTvTicket[] | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [networkRetryMode, setNetworkRetryMode] = useState(false);

  const prevReadyMapRef = useRef<Map<string, string>>(new Map());
  const initializedRef = useRef(false);
  const initialDataLoadedRef = useRef(false);
  const soundOverriddenByUserRef = useRef(false);
  const fetchSeqRef = useRef(0);
  const abortControllerRef = useRef<AbortController | null>(null);

  const fetchPublicCloudBoard = useCallback(async (): Promise<CloudBoardFetchStatus> => {
    const offlineLan = isOfflineLanMode();
    const cfg = offlineLan ? null : getRuntimeSupabaseConfig();
    if (!offlineLan && (!cfg?.url || !cfg?.anonKey)) {
      return 'unconfigured';
    }
    if (!offlineLan && typeof navigator !== 'undefined' && !navigator.onLine) {
      return 'transient_error';
    }
    const seq = ++fetchSeqRef.current;
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;
    const timeoutId = window.setTimeout(() => controller.abort(), 12_000);
    try {
      let res: Response;
      if (offlineLan) {
        const bq = branchParam ? `?branch=${encodeURIComponent(branchParam)}` : '';
        res = await fetch(
          `/api/local/public/tv-board/${encodeURIComponent(tenantSlug.trim().toLowerCase())}${bq}`,
          { method: 'GET', cache: 'no-store', signal: controller.signal }
        );
      } else {
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          apikey: cfg!.anonKey,
        };
        if (!cfg!.anonKey.startsWith('sb_publishable_')) {
          headers.Authorization = `Bearer ${cfg!.anonKey}`;
        }
        res = await fetch(`${cfg!.url}/rest/v1/rpc/get_public_tv_pager_board`, {
          method: 'POST',
          headers,
          signal: controller.signal,
          body: JSON.stringify({
            p_slug: tenantSlug.trim().toLowerCase(),
            p_branch_id: branchParam || null,
          }),
        });
      }
      if (seq !== fetchSeqRef.current) return 'aborted';
      if (!res.ok) return 'transient_error';
      const data = (await res.json()) as {
        tenant?: { id: string; name_ar: string; sound_enabled?: boolean };
        branch_id?: string | null;
        tickets?: PublicTvTicket[];
      } | null;
      if (seq !== fetchSeqRef.current) return 'aborted';
      if (!data?.tenant) {
        setNotFound(true);
        setNetworkRetryMode(false);
        return 'not_found';
      }
      setNotFound(false);
      setNetworkRetryMode(false);
      setResolvedTenantId(data.tenant.id);
      setResolvedBranchId(data.branch_id ?? branchParam ?? null);
      setStoreName(data.tenant.name_ar);
      if (!soundOverriddenByUserRef.current) {
        setSoundEnabled(data.tenant.sound_enabled !== false);
      }
      const list = Array.isArray(data.tickets) ? data.tickets : [];
      if (!initialDataLoadedRef.current) {
        const initMap = new Map<string, string>();
        for (const r of list.filter((x) => x.status === 'ready')) {
          initMap.set(r.id, r.last_ring_at || r.updated_at || r.ready_at || 'ready');
        }
        prevReadyMapRef.current = initMap;
        initialDataLoadedRef.current = true;
        initializedRef.current = true;
      }
      setCloudTickets(list);
      return 'ok';
    } catch {
      return seq !== fetchSeqRef.current ? 'aborted' : 'transient_error';
    } finally {
      window.clearTimeout(timeoutId);
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
    }
  }, [tenantSlug, branchParam]);

  useEffect(() => {
    let cancelled = false;
    prevReadyMapRef.current = new Map();
    initializedRef.current = false;
    initialDataLoadedRef.current = false;
    soundOverriddenByUserRef.current = false;
    setNotFound(false);
    setNetworkRetryMode(false);
    setResolvedTenantId('');
    setResolvedBranchId(null);
    setCloudTickets(null);

    void (async () => {
      const cloudStatus = await fetchPublicCloudBoard();
      if (cancelled || cloudStatus === 'aborted') return;
      if (cloudStatus === 'ok' || cloudStatus === 'not_found') return;

      await db.open();
      if (!isProductionCloudSaasMode()) {
        await seedInitialDemoDataIfEmpty();
      }
      const allTenants = await db.tenants.toArray();
      const authTenant = useAuthStore.getState().activeTenant;
      const t =
        allTenants.find((x) => x.slug.toLowerCase() === tenantSlug.trim().toLowerCase()) ||
        (authTenant?.slug.toLowerCase() === tenantSlug.trim().toLowerCase() ? authTenant : null);
      if (cancelled) return;

      if (t) {
        const demoTenant = isDemoTenantId(t.id);
        if (!demoTenant) {
          const matrix: Record<PlanId, PlanDefinition> = {
            ...DEFAULT_PLAN_MATRIX,
            ...(useAuthStore.getState().planMatrix || {}),
          };
          const localPlans = await db.plan_matrix.toArray();
          for (const p of localPlans) {
            if (p.plan_id) matrix[p.plan_id] = p;
          }
          if (isTenantSuspendedOrExpired(t) || !hasSubscriptionFeature(t, matrix, 'kdsPager')) {
            setNotFound(true);
            return;
          }
        }
        const targetBranch =
          branchParam ||
          (activeTenantId === t.id ? activeBranchId : null) ||
          t.active_branch_id ||
          null;
        setResolvedTenantId(t.id);
        setResolvedBranchId(targetBranch);
        setStoreName(t.name_ar);
        if (!soundOverriddenByUserRef.current) {
          setSoundEnabled(t.sound_enabled !== false);
        }
        setCloudTickets(null);
        await loadOps(t.id, targetBranch);
        if (cancelled) return;
        const initLocalReady = useOpsStore
          .getState()
          .kdsTickets.filter((k) => k.tenant_id === t.id && k.status === 'ready');
        const initMap = new Map<string, string>();
        for (const r of initLocalReady) {
          initMap.set(r.id, r.last_ring_at || r.ready_at || 'ready');
        }
        prevReadyMapRef.current = initMap;
        initialDataLoadedRef.current = true;
        initializedRef.current = true;
      } else if (cloudStatus === 'transient_error') {
        // Keep TV recoverable on transient Wi-Fi blip instead of permanently bricking into 404
        setNetworkRetryMode(true);
      } else {
        setNotFound(true);
      }
    })();

    return () => {
      cancelled = true;
      fetchSeqRef.current += 1;
      abortControllerRef.current?.abort();
    };
  }, [fetchPublicCloudBoard, tenantSlug, branchParam, activeTenantId, activeTenantSlug, activeBranchId, loadOps]);

  // Automatic recovery when initial cloud boot hit a transient network blip
  useEffect(() => {
    if (!networkRetryMode) return;
    const retry = () => void fetchPublicCloudBoard();
    const timer = window.setInterval(retry, 5000);
    window.addEventListener('online', retry);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('online', retry);
    };
  }, [networkRetryMode, fetchPublicCloudBoard]);

  const isCloudBoard = cloudTickets !== null;

  useEffect(() => {
    if (!resolvedTenantId) return;
    if (isCloudBoard) {
      const poll = window.setInterval(() => {
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
        void fetchPublicCloudBoard();
      }, 4000);
      const onOnline = () => void fetchPublicCloudBoard();
      window.addEventListener('online', onOnline);
      return () => {
        window.clearInterval(poll);
        window.removeEventListener('online', onOnline);
      };
    }
    const unsub = subscribeTenantOpsRealtime({
      tenantId: resolvedTenantId,
      onSyncEvent: (tbl) => {
        if (tbl === 'kds_tickets') {
          void loadOps(resolvedTenantId, resolvedBranchId);
        }
      },
    });
    const shouldRetryCloud = isSupabaseConfigured() && !isDemoTenantId(resolvedTenantId);
    const poll = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void loadOps(resolvedTenantId, resolvedBranchId);
      if (shouldRetryCloud) {
        void fetchPublicCloudBoard();
      }
    }, 4000);
    const onOnline = () => {
      if (shouldRetryCloud) {
        void fetchPublicCloudBoard();
      }
    };
    window.addEventListener('online', onOnline);
    return () => {
      unsub();
      window.clearInterval(poll);
      window.removeEventListener('online', onOnline);
    };
  }, [resolvedTenantId, resolvedBranchId, isCloudBoard, fetchPublicCloudBoard, loadOps]);

  const effectiveTickets: PublicTvTicket[] =
    cloudTickets !== null
      ? cloudTickets
      : resolvedTenantId
      ? kdsTickets
          .filter(
            (k) =>
              k.tenant_id === resolvedTenantId &&
              (k.status === 'pending' || k.status === 'preparing' || k.status === 'ready')
          )
          .map((k) => ({
            id: k.id,
            pager_number: k.pager_number,
            table_number: k.table_number,
            order_type: k.order_type,
            status: k.status as 'pending' | 'preparing' | 'ready',
            last_ring_at: k.last_ring_at,
            ready_at: k.ready_at,
          }))
      : [];

  const prepList = effectiveTickets.filter((k) => k.status === 'pending' || k.status === 'preparing');
  const readyList = effectiveTickets.filter((k) => k.status === 'ready');

  // Chime ONLY when a ticket newly becomes ready OR gets a newer last_ring_at (never on initial boot or pickup!)
  useEffect(() => {
    if (!initialDataLoadedRef.current) return;
    const nextMap = new Map<string, string>();
    let shouldRing = false;
    for (const r of readyList) {
      const ringStamp = r.last_ring_at || r.updated_at || r.ready_at || 'ready';
      nextMap.set(r.id, ringStamp);
      if (initializedRef.current) {
        const prevStamp = prevReadyMapRef.current.get(r.id);
        if (!prevStamp || prevStamp !== ringStamp) {
          shouldRing = true;
        }
      }
    }
    if (shouldRing) {
      playPagerChime(soundEnabled);
    }
    prevReadyMapRef.current = nextMap;
    initializedRef.current = true;
  }, [readyList, soundEnabled]);

  const soundActive = audioUnlocked && soundEnabled;

  return (
    <div className="min-h-screen bg-stoneBg p-4 sm:p-6 space-y-5">
      <div className="bg-forest text-white rounded-3xl px-5 py-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="text-3xl">📺</span>
          <div>
            <h1 className="font-extrabold text-lg sm:text-xl">
              شاشة نداء الطلبات {storeName ? `— ${storeName}` : ''}
            </h1>
            <p className="text-xs text-white/80">تحديث فوري لأرقام الطلبات الجاهزة للاستلام</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              soundOverriddenByUserRef.current = true;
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
            {soundActive ? '🔊 الصوت مفعّل' : '🔇 تفعيل صوت النداء'}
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

      {networkRetryMode ? (
        <div className="max-w-md mx-auto bg-white rounded-3xl border border-amber-200 p-6 text-center space-y-3">
          <p className="text-sm font-extrabold text-gray-900">
            📡 جاري إعادة الاتصال بشاشة النداء...
          </p>
          <p className="text-xs font-bold text-gray-500">
            تعذر الوصول للخادم حالياً — سيتم التحديث تلقائياً فور استقرار الاتصال.
          </p>
          <button
            type="button"
            onClick={() => void fetchPublicCloudBoard()}
            className="btn btn-primary btn-md"
          >
            🔄 إعادة المحاولة الآن
          </button>
        </div>
      ) : notFound ? (
        <div className="max-w-md mx-auto bg-white rounded-3xl border border-amber-200 p-6 text-center space-y-3">
          <p className="text-sm font-extrabold text-gray-900">
            ⚠️ لم يتم العثور على شاشة نداء نشطة لهذا الرابط ({tenantSlug}).
          </p>
          <Link to="/" className="btn btn-primary btn-md">
            العودة للرئيسية
          </Link>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <div className="bg-white rounded-3xl p-5 border-2 border-blue-200 space-y-4">
            <div className="flex items-center justify-between border-b border-gray-100 pb-3">
              <h2 className="font-extrabold text-lg text-blue-900">⏳ قيد التحضير (Preparing)</h2>
              <span className="px-3 py-1 rounded-full bg-blue-50 text-blue-700 text-xs font-extrabold">
                {prepList.length}
              </span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              {prepList.length === 0 ? (
                <p className="col-span-full text-center text-xs text-gray-400 py-10">
                  لا توجد طلبات قيد التحضير حالياً
                </p>
              ) : (
                prepList.map((k) => (
                  <div
                    key={k.id}
                    className="bg-blue-50 border border-blue-200 rounded-2xl p-4 text-center space-y-1"
                  >
                    <p className="font-mono text-2xl font-extrabold text-blue-900">{k.pager_number}</p>
                    <p className="text-[11px] font-bold text-blue-700">
                      {k.order_type === 'dine_in' ? `طاولة ${k.table_number || '1'}` : 'سفري'}
                    </p>
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="bg-forest text-white rounded-3xl p-5 border-4 border-amberAccent space-y-4">
            <div className="flex items-center justify-between border-b border-white/15 pb-3">
              <h2 className="font-extrabold text-lg">🔔 جاهز للاستلام الآن (Ready)</h2>
              <span className="px-3 py-1 rounded-full bg-amberAccent text-white text-xs font-extrabold">
                {readyList.length}
              </span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              {readyList.length === 0 ? (
                <p className="col-span-full text-center text-xs text-white/75 py-10">
                  ستظهر أرقام الطلبات الجاهزة هنا فور انتهاء المطبخ
                </p>
              ) : (
                readyList.map((k) => (
                  <div
                    key={k.id}
                    className="bg-white/15 border-2 border-amberAccent rounded-2xl p-4 text-center space-y-1"
                  >
                    <p className="font-mono text-3xl font-extrabold text-white tracking-wider">
                      {k.pager_number}
                    </p>
                    <p className="text-xs font-bold text-amber-200">
                      {k.order_type === 'dine_in' ? `طاولة ${k.table_number || '1'}` : 'جاهز للاستلام'}
                    </p>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default StandaloneTvPagerPage;
