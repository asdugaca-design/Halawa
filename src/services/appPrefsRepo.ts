import type { AppPrefs, Tenant } from '../contracts/types';
import { db, writeWithOutbox } from '../db/dexie';
import { useAuthStore } from '../stores/authStore';
import { getAppPrefs } from './appPrefs';

let queue: Promise<unknown> = Promise.resolve();

/** Quick taps are saved one after another, each on top of the last, so none is lost */
export function updateAppPrefs(tenant: Tenant, change: (prev: AppPrefs) => AppPrefs): Promise<void> {
  const run = async () => {
    const nowIso = new Date().toISOString();
    const fresh = (await db.tenants.get(tenant.id)) || tenant;
    const zatca_config = { ...fresh.zatca_config, app_prefs: change(getAppPrefs(fresh)) };
    const updated: Tenant = { ...fresh, zatca_config, updated_at: nowIso };
    await writeWithOutbox({
      table: db.tenants,
      record: updated,
      tenantId: tenant.id,
      entityType: 'tenant',
      outboxPayload: { id: tenant.id, zatca_config, updated_at: nowIso },
    });
    if (useAuthStore.getState().activeTenant?.id === tenant.id) {
      useAuthStore.setState({ activeTenant: updated });
    }
  };
  const next = queue.then(run);
  queue = next.catch(() => undefined);
  return next;
}
