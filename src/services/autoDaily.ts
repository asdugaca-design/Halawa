import type { Order, RawMaterial, Tenant } from '../contracts/types';
import { pullTenantCloudData } from '../db/cloudSync';
import { db, isDemoTenantId } from '../db/dexie';
import { flushSyncOutbox } from '../db/syncOutbox';
import { getSupabaseClient } from './supabaseClient';
import { computeDailyClose, dayMembership, type DailyClose } from './dailyClose';
import { loadDailyCloseData } from './dailyClosingsRepo';
import { toLocalDateIso } from './formatters';
import { formatMoney, getCurrencyInfo, roundMoney } from './mathEngine';
import { buildTenantBackupBundle, markBackupSaved } from './tenantBackup';
import { getTenantWhatsAppConfig, sendWhatsAppMessage } from './whatsappAutomation';

/**
 * Daily summary and backup, run by one device the owner chooses.
 * Settings stay on that device, so two devices never send or save the same thing twice.
 */
export interface AutoDailySettings {
  backup: boolean;
  summary: boolean;
  summaryTime: string;
  phone: string;
  lastBackupDate: string;
  lastSummaryDate: string;
}

export const KEEP_BACKUPS = 14;
const SETTINGS_PREFIX = 'halawa_auto_daily_';
const FOLDER_PREFIX = 'auto_backup_folder:';
/** Closing times before 6 am still belong to the previous day */
const EARLY_LIMIT = '06:00';

const DEFAULTS: AutoDailySettings = {
  backup: false,
  summary: false,
  summaryTime: '23:00',
  phone: '',
  lastBackupDate: '',
  lastSummaryDate: '',
};

export function getAutoDailySettings(tenantId: string): AutoDailySettings {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(SETTINGS_PREFIX + tenantId) || '{}') };
  } catch {
    return DEFAULTS;
  }
}

export function patchAutoDailySettings(tenantId: string, patch: Partial<AutoDailySettings>): AutoDailySettings {
  const next = { ...getAutoDailySettings(tenantId), ...patch };
  localStorage.setItem(SETTINGS_PREFIX + tenantId, JSON.stringify(next));
  return next;
}

function daysBefore(now: Date, days: number): string {
  return toLocalDateIso(new Date(now.getFullYear(), now.getMonth(), now.getDate() - days));
}

/** Latest day whose summary time has passed */
export function latestSummaryDate(now: Date, time: string): string {
  const clock = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  return daysBefore(now, (clock >= time ? 0 : 1) + (time < EARLY_LIMIT ? 1 : 0));
}

export function dueSummaryDate(now: Date, settings: AutoDailySettings): string | null {
  if (!settings.summary) return null;
  const date = latestSummaryDate(now, settings.summaryTime);
  return date > settings.lastSummaryDate ? date : null;
}

// ---------------------------------------------------------------- backup

type PermissionMode = { mode: 'readwrite' };
interface BackupFolder extends FileSystemDirectoryHandle {
  queryPermission(d: PermissionMode): Promise<PermissionState>;
  requestPermission(d: PermissionMode): Promise<PermissionState>;
  keys(): AsyncIterableIterator<string>;
}
type FolderPicker = (o: { id: string; mode: 'readwrite' }) => Promise<BackupFolder>;

const picker = (): FolderPicker | undefined =>
  (window as unknown as { showDirectoryPicker?: FolderPicker }).showDirectoryPicker;

export const canPickFolder = (): boolean => typeof picker() === 'function';

export async function getBackupFolder(tenantId: string): Promise<BackupFolder | null> {
  return ((await db.app_meta.get(FOLDER_PREFIX + tenantId))?.value as BackupFolder | undefined) || null;
}

/** Must run from a click: the browser shows its own folder dialog */
export async function chooseBackupFolder(tenantId: string): Promise<BackupFolder> {
  const folder = await picker()!.call(window, { id: 'halawa-backup', mode: 'readwrite' });
  await db.app_meta.put({ key: FOLDER_PREFIX + tenantId, value: folder });
  return folder;
}

/** Must run from a click when the browser has dropped the permission */
export async function allowBackupFolder(tenantId: string): Promise<boolean> {
  const folder = await getBackupFolder(tenantId);
  return (await folder?.requestPermission({ mode: 'readwrite' })) === 'granted';
}

export const autoBackupName = (slug: string, date: string) => `${slug}-auto-backup-${date}.json`;

/** Only files this feature created, oldest beyond the limit */
export function backupsToRemove(names: string[], slug: string, keep = KEEP_BACKUPS): string[] {
  const prefix = `${slug}-auto-backup-`;
  return names
    .filter((n) => n.startsWith(prefix) && /^\d{4}-\d{2}-\d{2}\.json$/.test(n.slice(prefix.length)))
    .sort()
    .slice(0, -keep);
}

export type BackupOutcome = 'saved' | 'needs-permission' | 'needs-download' | 'empty';

export async function runBackup(tenant: Tenant, now = new Date()): Promise<BackupOutcome> {
  const folder = canPickFolder() ? await getBackupFolder(tenant.id) : null;
  if (!folder) return 'needs-download';
  if ((await folder.queryPermission({ mode: 'readwrite' })) !== 'granted') return 'needs-permission';

  const bundle = await buildTenantBackupBundle(tenant);
  // A device that has not loaded its data yet must not write an empty backup
  if (bundle.products.length + bundle.orders.length === 0) return 'empty';

  const date = toLocalDateIso(now);
  const text = JSON.stringify(bundle);
  const file = await folder.getFileHandle(autoBackupName(tenant.slug, date), { create: true });
  const writer = await file.createWritable();
  await writer.write(text);
  await writer.close();
  if ((await file.getFile()).size !== new Blob([text]).size) throw new Error('النسخة لم تُحفظ كاملة');

  const names: string[] = [];
  for await (const name of folder.keys()) names.push(name);
  for (const old of backupsToRemove(names, tenant.slug)) await folder.removeEntry(old).catch(() => undefined);

  patchAutoDailySettings(tenant.id, { lastBackupDate: date });
  markBackupSaved(tenant.id);
  return 'saved';
}

// ---------------------------------------------------------------- summary

export function buildDailySummaryText(params: {
  tenant: Tenant;
  date: string;
  branches: Array<{ name: string; close: DailyClose }>;
  orders: Order[];
  materials: Array<Pick<RawMaterial, 'name' | 'current_stock' | 'min_threshold'>>;
}): string {
  const { tenant, date, orders, materials } = params;
  const branches = params.branches.filter((b) => b.close.hasActivity);
  const dec = getCurrencyInfo(tenant.currency_code).decimals;
  const fmt = (v: number) => formatMoney(v, tenant.currency_code, tenant.currency_symbol);
  const sum = (pick: (c: DailyClose) => number) => roundMoney(branches.reduce((s, b) => s + pick(b.close), 0), dec);

  const total = sum((c) => c.sales.total);
  const returns = sum((c) => c.sales.returns);
  const difference = sum((c) => c.cash.difference);
  const openShift = branches.some((b) => b.close.shifts.some((s) => s.counted === null));

  const sold = new Map<string, number>();
  for (const o of orders) {
    for (const i of o.items || []) sold.set(i.name_ar, (sold.get(i.name_ar) || 0) + (Number(i.qty) || 0));
  }
  const top = [...sold].sort((a, b) => b[1] - a[1]).slice(0, 3);
  const low = materials.filter((m) => m.min_threshold > 0 && m.current_stock <= m.min_threshold);

  const [y, m, d] = date.split('-').map(Number);
  const weekday = new Date(y, m - 1, d).toLocaleDateString('ar', { weekday: 'long' });
  const line = (label: string, value: number) => (value ? [`• ${label}: ${fmt(value)}`] : []);

  return [
    `📊 *ملخص ${weekday} ${date}*`,
    `*${tenant.name_ar}*`,
    '━━━━━━━━━━━━',
    `*المبيعات: ${fmt(total)}* (${sum((c) => c.sales.count)} فاتورة)`,
    ...line('المرتجعات', returns),
    ...(branches.length > 1 ? branches.map((b) => `• ${b.name}: ${fmt(b.close.sales.total)}`) : []),
    ...line('شبكة', sum((c) => c.card.sales)),
    ...line('نقدي', sum((c) => c.cash.sales)),
    ...line('آجل', sum((c) => c.credit.total)),
    ...line('تحويلات من العملاء', sum((c) => c.transfers.total)),
    ...line('المصروفات', sum((c) => c.expensesTotal)),
    ...line('سداد الموردين', sum((c) => c.suppliersPaid)),
    ...(openShift
      ? ['⚠️ توجد وردية لم تُغلق']
      : difference
        ? [`⚠️ ${difference < 0 ? 'عجز' : 'زيادة'} في الدرج: ${fmt(Math.abs(difference))}`]
        : []),
    ...(top.length ? ['━━━━━━━━━━━━', 'الأكثر مبيعاً:', ...top.map(([n, q]) => `• ${n}: ${roundMoney(q, 3)}`)] : []),
    ...(low.length
      ? [
          `📦 خامات قاربت على النفاد: ${low.slice(0, 8).map((x) => x.name).join('، ')}${low.length > 8 ? ` و${low.length - 8} غيرها` : ''}`,
        ]
      : []),
  ].join('\n');
}

/** Returns null when nothing happened that day */
export async function prepareDailySummary(tenant: Tenant, date: string): Promise<string | null> {
  const dec = getCurrencyInfo(tenant.currency_code).decimals;
  const [data, branches, materials] = await Promise.all([
    loadDailyCloseData(tenant.id),
    db.branches.where('tenant_id').equals(tenant.id).toArray(),
    db.raw_materials.where('tenant_id').equals(tenant.id).toArray(),
  ]);
  const closes = branches.map((b) => ({ name: b.name, close: computeDailyClose(data, b.id, date, dec) }));
  if (!closes.some((c) => c.close.hasActivity)) return null;
  const orders = branches.flatMap((b) => {
    const dayOf = dayMembership(data, b.id);
    return data.orders.filter((o) => dayOf(o, o.created_at) === date);
  });
  return buildDailySummaryText({ tenant, date, branches: closes, orders, materials });
}

// ---------------------------------------------------------------- daily run

export interface AutoDailyPending {
  summary: { date: string; text: string; error?: string } | null;
  backup: Exclude<BackupOutcome, 'saved' | 'empty'> | 'failed' | null;
}

async function refreshFromCloud(tenantId: string): Promise<void> {
  if (isDemoTenantId(tenantId) || !navigator.onLine) return;
  const client = getSupabaseClient();
  if (!client || !(await client.auth.getSession()).data.session) return;
  await flushSyncOutbox(false);
  await pullTenantCloudData(client, tenantId);
}

export async function runAutoDaily(tenant: Tenant, now = new Date()): Promise<AutoDailyPending> {
  const pending: AutoDailyPending = { summary: null, backup: null };
  const work = async () => {
    // Read inside the lock: another tab may have just finished today's work
    const settings = getAutoDailySettings(tenant.id);
    const summaryDate = dueSummaryDate(now, settings);
    const backupDue = settings.backup && settings.lastBackupDate < toLocalDateIso(now);
    if (!summaryDate && !backupDue) return;
    await refreshFromCloud(tenant.id).catch(() => undefined);

    if (summaryDate) {
      const text = await prepareDailySummary(tenant, summaryDate);
      if (!text) {
        patchAutoDailySettings(tenant.id, { lastSummaryDate: summaryDate });
      } else {
        const cfg = getTenantWhatsAppConfig(tenant);
        const silent = cfg.provider !== 'wa_me' && Boolean(cfg.baseUrl) && Boolean(settings.phone);
        const sent = silent
          ? await sendWhatsAppMessage({ phone: settings.phone, text, tenant, allowFallbackToWaMe: false })
          : null;
        if (sent?.ok) patchAutoDailySettings(tenant.id, { lastSummaryDate: summaryDate });
        else pending.summary = { date: summaryDate, text, error: sent?.error };
      }
    }
    if (backupDue) {
      const outcome = await runBackup(tenant, now).catch(() => 'failed' as const);
      if (outcome !== 'saved' && outcome !== 'empty') pending.backup = outcome;
    }
  };
  if (navigator.locks) {
    await navigator.locks.request(`halawa-auto-daily-${tenant.id}`, { ifAvailable: true }, async (lock) => {
      if (lock) await work();
    });
  } else {
    await work();
  }
  return pending;
}
