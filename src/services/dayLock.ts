import type { DailyClosing } from '../contracts/types';
import { db } from '../db/dexie';
import { dayKey } from './ownerMoney';

/** Throws when any of the dates belongs to a closed day of the branch */
export async function assertDaysOpen(
  tenantId: string,
  branchId: string,
  dates: Array<string | null | undefined>
): Promise<void> {
  const wanted = new Set(dates.map((d) => dayKey(d)).filter(Boolean));
  if (wanted.size === 0) return;
  const locked: DailyClosing | undefined = await db.daily_closings
    .where('[tenant_id+branch_id]')
    .equals([tenantId, branchId])
    .filter((c) => c.status === 'closed' && wanted.has(c.business_date))
    .first();
  if (locked) {
    throw new Error(
      `🔒 حسابات يوم ${locked.business_date} مقفلة. اطلب من المالك إعادة فتح اليوم من «قفل اليوم» أولًا.`
    );
  }
}
