import type { SupabaseClient } from '@supabase/supabase-js';
import { ZATCA_GENESIS_PIH } from '../contracts/constants';
import type { Tenant } from '../contracts/types';
import { isDemoTenantId, shouldSkipOutboxForTenant } from '../db/dexie';
import { generateUuidV4 } from './crypto';
import { computeSha256Base64 } from './mathEngine';
import { getSupabaseClient, isSupabaseConfigured } from './supabaseClient';

/**
 * Two devices of one shop can sell while one of them is offline, so they cannot share one counter.
 * The first device keeps INV-1001. Every other device gets its own series (INV-2-1001) with its own
 * tax chain, the way ZATCA expects each device to count its own documents.
 */
const STORAGE_PREFIX = 'halawa_invoice_series_v1:';
const MAX_DEVICES = 200;
const CLAIM_WAIT_MS = 4000;

type DocPrefix = 'INV-' | 'CN-';

interface Chain {
  icv: number;
  pih: string;
  /** Last number used per document type, kept in case old invoices are no longer on the device */
  last: Partial<Record<DocPrefix, number>>;
}

interface SeriesState {
  deviceId: string;
  /** '' is the main device, '2', '3'… the others, null until the cloud has given this device its place */
  code: string | null;
  /** Used only while the device has no place yet, for example when it is offline */
  tempCode: string;
  chains: Record<string, Chain>;
}

export interface StampedDoc {
  number: string;
  icv: number | null | undefined;
  hash: string | null | undefined;
}

export interface DocStamp {
  number: string;
  icv: number;
  pih: string;
  /** Whether the shop's own counter follows this document. Only the main device moves it. */
  isMain: boolean;
  commit: (hash: string) => void;
}

const memory = new Map<string, string>();
const claims = new Map<string, Promise<void>>();

function newTempCode(): string {
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const bytes = crypto.getRandomValues(new Uint8Array(4));
  return Array.from(bytes, (b) => letters[b % letters.length]).join('');
}

function readState(tenantId: string): SeriesState {
  const key = STORAGE_PREFIX + tenantId;
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(key);
  } catch {
    // Storage is blocked; the copy in memory is used
  }
  raw = raw ?? memory.get(key) ?? null;
  if (raw) {
    try {
      const saved = JSON.parse(raw) as SeriesState;
      if (saved.deviceId && saved.tempCode && saved.chains) return saved;
    } catch {
      // Unreadable; start over as a new device
    }
  }
  const fresh: SeriesState = { deviceId: generateUuidV4(), code: null, tempCode: newTempCode(), chains: {} };
  writeState(tenantId, fresh);
  return fresh;
}

function writeState(tenantId: string, state: SeriesState): void {
  const key = STORAGE_PREFIX + tenantId;
  const raw = JSON.stringify(state);
  memory.set(key, raw);
  try {
    localStorage.setItem(key, raw);
  } catch {
    // Kept in memory
  }
}

/** '' for INV-1001, '2' for INV-2-1001, null for a number this system did not issue */
export function getSeriesCode(docNumber: string): string | null {
  const m = /^(?:INV|CN)-(?:([A-Z0-9]+)-)?\d+$/.exec(docNumber || '');
  return m ? m[1] ?? '' : null;
}

export function buildSeriesNumber(prefix: DocPrefix, code: string, existing: string[], lastUsed = 0): string {
  const start = `${prefix}${code ? `${code}-` : ''}`;
  let max = Math.max(1000, lastUsed);
  for (const number of existing) {
    if (!number?.startsWith(start)) continue;
    const rest = number.slice(start.length);
    if (/^\d+$/.test(rest)) max = Math.max(max, Number(rest));
  }
  return `${start}${max + 1}`;
}

/** The same id on every device, so the database lets only one device take each place */
async function placeId(tenantId: string, place: number): Promise<string> {
  const hex = Array.from(atob(await computeSha256Base64(`${tenantId}:invoice-device:${place}`)), (c) =>
    c.charCodeAt(0).toString(16).padStart(2, '0')
  ).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

async function claimPlace(client: SupabaseClient, tenantId: string): Promise<void> {
  const { deviceId } = readState(tenantId);
  for (let place = 1; place <= MAX_DEVICES; place++) {
    const id = await placeId(tenantId, place);
    const { error } = await client.from('audit_logs').insert({
      id,
      tenant_id: tenantId,
      event_type: 'tenant_ops',
      actor_label: 'ترقيم الفواتير',
      details: `جهاز فواتير رقم ${place} (${deviceId})`,
    });
    if (error && error.code !== '23505') return; // Offline or refused; tried again on the next sale or sync
    if (!error) {
      writeState(tenantId, { ...readState(tenantId), code: place === 1 ? '' : String(place) });
      return;
    }
    // Taken. It can still be ours when the first answer never arrived
    const { data } = await client.from('audit_logs').select('details').eq('id', id).maybeSingle();
    if (String(data?.details || '').includes(deviceId)) {
      writeState(tenantId, { ...readState(tenantId), code: place === 1 ? '' : String(place) });
      return;
    }
  }
}

const usesOneCounter = (tenantId: string): boolean =>
  !isSupabaseConfigured() || isDemoTenantId(tenantId) || shouldSkipOutboxForTenant(tenantId);

/** Gives this device its own invoice series. Needs the internet once; safe to call again. */
export async function ensureInvoiceSeries(tenantId: string): Promise<void> {
  if (usesOneCounter(tenantId) || readState(tenantId).code !== null) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  const client = getSupabaseClient();
  if (!client) return;
  let running = claims.get(tenantId);
  if (!running) {
    running = claimPlace(client, tenantId)
      .catch(() => undefined)
      .finally(() => claims.delete(tenantId));
    claims.set(tenantId, running);
  }
  await running;
}

function currentChain(tenant: Tenant, state: SeriesState, code: string, docs: StampedDoc[]): Chain {
  const saved = state.chains[code];
  const chain: Chain = saved
    ? { ...saved, last: { ...saved.last } }
    : code === ''
      ? {
          icv: tenant.zatca_config?.icv ?? 0,
          pih: tenant.zatca_config?.last_pih || ZATCA_GENESIS_PIH,
          last: {},
        }
      : { icv: 0, pih: ZATCA_GENESIS_PIH, last: {} };
  for (const doc of docs) {
    if ((doc.icv ?? 0) > chain.icv && doc.hash && getSeriesCode(doc.number) === code) {
      chain.icv = doc.icv!;
      chain.pih = doc.hash;
    }
  }
  return chain;
}

/** Number and chain position for the next invoice or credit note on this device */
export async function nextDocStamp(tenant: Tenant, prefix: DocPrefix, docs: StampedDoc[]): Promise<DocStamp> {
  const numbers = docs.map((d) => d.number);
  if (usesOneCounter(tenant.id)) {
    return {
      number: buildSeriesNumber(prefix, '', numbers),
      icv: (tenant.zatca_config?.icv ?? 0) + 1,
      pih: tenant.zatca_config?.last_pih || ZATCA_GENESIS_PIH,
      isMain: true,
      commit: () => undefined,
    };
  }
  if (readState(tenant.id).code === null) {
    // A slow connection must not hold up the customer
    await Promise.race([
      ensureInvoiceSeries(tenant.id),
      new Promise<void>((resolve) => setTimeout(resolve, CLAIM_WAIT_MS)),
    ]);
  }
  const state = readState(tenant.id);
  const code = state.code ?? state.tempCode;
  const chain = currentChain(tenant, state, code, docs);
  const number = buildSeriesNumber(prefix, code, numbers, chain.last[prefix]);
  const icv = chain.icv + 1;
  return {
    number,
    icv,
    pih: chain.pih,
    isMain: code === '',
    commit: (hash) => {
      const latest = readState(tenant.id);
      latest.chains[code] = {
        icv,
        pih: hash,
        last: { ...chain.last, [prefix]: Number(/(\d+)$/.exec(number)![1]) },
      };
      writeState(tenant.id, latest);
    },
  };
}

/** Where this device's tax chain stands, for the tax page */
export function getDeviceChain(tenant: Tenant): { code: string; icv: number; pih: string } {
  if (usesOneCounter(tenant.id)) {
    return {
      code: '',
      icv: tenant.zatca_config?.icv ?? 0,
      pih: tenant.zatca_config?.last_pih || ZATCA_GENESIS_PIH,
    };
  }
  const state = readState(tenant.id);
  const code = state.code ?? state.tempCode;
  const { icv, pih } = currentChain(tenant, state, code, []);
  return { code, icv, pih };
}

/** After the tax page stamps old documents on this device */
export function advanceDeviceChain(tenant: Tenant, icv: number, pih: string): void {
  if (usesOneCounter(tenant.id)) return;
  const state = readState(tenant.id);
  const code = state.code ?? state.tempCode;
  state.chains[code] = { icv, pih, last: state.chains[code]?.last ?? {} };
  writeState(tenant.id, state);
}

/** Counting starts over after the shop's records are wiped. The device keeps its place. */
export function resetDeviceChain(tenantId: string): void {
  if (usesOneCounter(tenantId)) return;
  writeState(tenantId, { ...readState(tenantId), chains: {} });
}
