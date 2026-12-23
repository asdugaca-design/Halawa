import { useEffect, useMemo, useState } from 'react';
import { Modal, PaginationBar } from '../../components/ui';
import { TABLE_PAGINATION_SIZE } from '../../contracts/constants';
import type { CreditNote, Customer, Order, Tenant } from '../../contracts/types';
import {
  exportCsvFile,
  formatDateTime,
  getCustomerLoyaltyTier,
  normalizePhoneForWhatsApp,
  normalizePhoneKey,
  toLocalDateIso,
} from '../../services/formatters';
import {
  formatAmountNumber,
  formatMoney,
  getCurrencyInfo,
  roundMoney,
} from '../../services/mathEngine';
import { hasSubscriptionFeature } from '../../services/entitlements';
import { useAuthStore } from '../../stores/authStore';
import { useUiStore } from '../../stores/uiStore';
import { CustomerWalletModal } from '../menu/CustomerWalletModal';

interface CustomersDirectoryModalProps {
  open: boolean;
  onClose: () => void;
  orders: Order[];
  creditNotes?: CreditNote[];
  customers: Customer[];
  tenant: Tenant;
  onFilterByCustomer: (query: string) => void;
}

interface MergedCustomerRow {
  key: string;
  name: string;
  phone: string;
  ordersCount: number;
  totalSpent: number;
  points: number;
  lastAt: string;
  fromCustomersTable?: boolean;
}

export function CustomersDirectoryModal({
  open,
  onClose,
  orders,
  creditNotes = [],
  customers,
  tenant,
  onFilterByCustomer,
}: CustomersDirectoryModalProps) {
  const showToast = useUiStore((s) => s.showToast);
  const isSuperAdmin = useAuthStore((s) => s.isSuperAdmin);
  const planMatrix = useAuthStore((s) => s.planMatrix);
  const openFeatureLockedModal = useAuthStore((s) => s.openFeatureLockedModal);

  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [page, setPage] = useState(1);
  const [walletPreviewCustomer, setWalletPreviewCustomer] = useState<MergedCustomerRow | null>(null);

  useEffect(() => {
    const t = window.setTimeout(() => {
      setDebouncedQuery(searchInput.trim().toLowerCase());
      setPage(1);
    }, 150);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  useEffect(() => {
    setWalletPreviewCustomer(null);
    if (open) {
      setSearchInput('');
      setDebouncedQuery('');
      setPage(1);
    }
  }, [open, tenant.id]);

  const dec = getCurrencyInfo(tenant.currency_code).decimals;

  const mergedRows = useMemo(() => {
    const map = new Map<string, MergedCustomerRow>();
    const refundedByOrderId = new Map<string, number>();
    for (const cn of creditNotes) {
      refundedByOrderId.set(
        cn.original_order_id,
        roundMoney((refundedByOrderId.get(cn.original_order_id) || 0) + (Number(cn.total) || 0), dec)
      );
    }

    for (const c of customers) {
      const pKey = normalizePhoneKey(c.phone);
      const key = pKey ? `p:${pKey}` : `n:${c.name.trim().toLowerCase()}`;
      map.set(key, {
        key,
        name: c.name || 'عميل مسجّل',
        phone: c.phone || '',
        ordersCount: c.visits_count || 0,
        totalSpent: roundMoney(c.total_spent || 0, dec),
        points: c.loyalty_points || 0,
        lastAt: c.last_order_at || c.created_at || '',
        fromCustomersTable: true,
      });
    }

    for (const ord of orders) {
      const name = String(ord.customer_name || '').trim();
      const phone = String(ord.customer_phone || '').trim();
      if (!name && !phone) continue;
      const pKey = normalizePhoneKey(phone);
      const key = pKey ? `p:${pKey}` : `n:${name.toLowerCase()}`;
      const netOrdTotal = Math.max(
        0,
        roundMoney((Number(ord.total) || 0) - (refundedByOrderId.get(ord.id) || 0), dec)
      );
      const earnedForOrder = pKey ? Math.floor(netOrdTotal / 10) : 0;
      const existing = map.get(key);
      if (!existing) {
        map.set(key, {
          key,
          name: name || 'عميل مسجّل',
          phone,
          ordersCount: 1,
          totalSpent: netOrdTotal,
          points: earnedForOrder,
          lastAt: ord.created_at,
          fromCustomersTable: false,
        });
      } else {
        if (name && existing.name === 'عميل مسجّل') existing.name = name;
        if (!existing.fromCustomersTable) {
          existing.ordersCount += 1;
          existing.totalSpent = roundMoney(existing.totalSpent + netOrdTotal, dec);
          existing.points += earnedForOrder;
          if (ord.created_at > existing.lastAt) existing.lastAt = ord.created_at;
        }
      }
    }

    const normQueryPhone = normalizePhoneKey(debouncedQuery);
    return Array.from(map.values())
      .filter((r) => {
        if (!debouncedQuery) return true;
        if (r.name.toLowerCase().includes(debouncedQuery)) return true;
        if (r.phone.toLowerCase().includes(debouncedQuery)) return true;
        if (normQueryPhone) {
          const rowPhoneKey = normalizePhoneKey(r.phone);
          if (rowPhoneKey && rowPhoneKey.includes(normQueryPhone)) return true;
        }
        return false;
      })
      .sort((a, b) => b.totalSpent - a.totalSpent);
  }, [customers, orders, creditNotes, debouncedQuery, dec]);

  const paged = mergedRows.slice(
    (page - 1) * TABLE_PAGINATION_SIZE,
    page * TABLE_PAGINATION_SIZE
  );
  const fmt = (v: number) => formatMoney(v, tenant.currency_code, tenant.currency_symbol);

  const handleExport = () => {
    if (mergedRows.length === 0) {
      showToast('⚠️ لا توجد بيانات عملاء للتصدير', 'amber');
      return;
    }
    const today = toLocalDateIso();
    exportCsvFile(
      `دليل-العملاء-${today}.csv`,
      ['اسم العميل', 'رقم الجوال', 'عدد الطلبات', 'إجمالي الإنفاق', 'نقاط الولاء', 'آخر زيارة'],
      mergedRows.map((c) => [
        c.name,
        c.phone,
        c.ordersCount,
        formatAmountNumber(c.totalSpent, tenant.currency_code),
        c.points,
        c.lastAt ? formatDateTime(c.lastAt) : '--',
      ])
    );
    showToast(`✅ تم تصدير ${mergedRows.length} عميل إلى ملف CSV`, 'forest');
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="👥 دليل العملاء المتكررين ونقاط الولاء"
      subtitle="تجميع تلقائي لعملاء الكاشير ومنيو QR مع عدد الطلبات ونقاط الولاء"
      maxWidthClass="max-w-2xl"
    >
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="relative flex-1 min-w-[200px]">
            <span className="absolute inset-y-0 right-3 flex items-center text-gray-400 text-xs pointer-events-none">
              🔍
            </span>
            <input
              type="text"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="ابحث باسم العميل أو رقم الجوال..."
              className="w-full h-9 pr-9 pl-3 bg-stoneBg border border-gray-200 rounded-xl text-xs font-bold focus:outline-none focus:border-forest focus:bg-white"
            />
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <span className="px-3 py-1.5 rounded-xl bg-forest-soft text-forest text-xs font-extrabold">
              {mergedRows.length} عميل
            </span>
            <button type="button" onClick={handleExport} className="btn btn-primary btn-sm">
              ⬇️ تصدير Excel
            </button>
          </div>
        </div>

        <div className="overflow-x-auto border border-gray-200 rounded-2xl">
          <table className="w-full text-right border-collapse text-xs sm:text-sm">
            <thead>
              <tr className="bg-stoneBg text-gray-600 text-xs font-extrabold border-b border-gray-200">
                <th className="py-2.5 px-4">العميل / الجوال</th>
                <th className="py-2.5 px-3 text-center">الطلبات</th>
                <th className="py-2.5 px-3">إجمالي الإنفاق</th>
                <th className="py-2.5 px-3">آخر زيارة</th>
                <th className="py-2.5 px-4 text-center">إجراءات</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {paged.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-10 text-center text-gray-400 font-bold text-xs">
                    لا توجد بيانات عملاء مسجّلة في الفواتير بعد
                  </td>
                </tr>
              ) : (
                paged.map((c) => {
                  const tier = getCustomerLoyaltyTier(c.points);
                  const waPhone = normalizePhoneForWhatsApp(c.phone, tenant.currency_code);
                  return (
                    <tr key={c.key} className="hover:bg-stoneBg/60">
                      <td className="py-2.5 px-4">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-extrabold text-gray-900">👤 {c.name}</span>
                          {c.phone && (
                            <span className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold ${tier.badgeClass}`}>
                              {tier.label}
                            </span>
                          )}
                        </div>
                        {c.phone && (
                          <p className="text-[11px] font-mono text-gray-500 mt-0.5" dir="ltr">
                            📱 {c.phone} •{' '}
                            <span className="text-amber-700 font-extrabold">🏆 {c.points} نقطة</span>
                          </p>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-center">
                        <span className="px-2.5 py-0.5 rounded-full bg-forest-soft text-forest text-xs font-extrabold">
                          {c.ordersCount}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 font-extrabold text-forest whitespace-nowrap">
                        {fmt(c.totalSpent)}
                      </td>
                      <td className="py-2.5 px-3 text-xs text-gray-500 whitespace-nowrap">
                        {c.lastAt ? formatDateTime(c.lastAt) : '-'}
                      </td>
                      <td className="py-2.5 px-4 text-center whitespace-nowrap">
                        <div className="tbl-actions">
                          <button
                            type="button"
                            onClick={() => {
                              if (!isSuperAdmin && !hasSubscriptionFeature(tenant, planMatrix, 'walletPass')) {
                                openFeatureLockedModal('walletPass');
                                return;
                              }
                              setWalletPreviewCustomer(c);
                            }}
                            className="btn btn-secondary btn-sm"
                            title="معاينة وإصدار بطاقة الولاء والمحفظة للعميل"
                          >
                            💳 بطاقته
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              onFilterByCustomer(c.phone || c.name);
                              onClose();
                            }}
                            className="btn btn-soft btn-sm"
                          >
                            🧾 فواتيره
                          </button>
                          {waPhone && (
                            <a
                              href={`https://wa.me/${waPhone}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="btn btn-secondary btn-icon-sm"
                              title="تواصل واتساب"
                            >
                              💬
                            </a>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
          <PaginationBar page={page} totalItems={mergedRows.length} onPageChange={setPage} />
        </div>
      </div>

      {walletPreviewCustomer && (
        <CustomerWalletModal
          open={Boolean(walletPreviewCustomer)}
          onClose={() => setWalletPreviewCustomer(null)}
          tenant={tenant}
          initialName={walletPreviewCustomer.name}
          initialPhone={walletPreviewCustomer.phone}
          overridePoints={walletPreviewCustomer.points}
          overrideVisits={walletPreviewCustomer.ordersCount}
          onNotify={(msg) => showToast(msg, 'forest')}
        />
      )}
    </Modal>
  );
}
