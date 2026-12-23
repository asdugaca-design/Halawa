import { useEffect, useState, type FormEvent } from 'react';
import { Modal } from '../../components/ui';
import type { Coupon, Tenant } from '../../contracts/types';
import { hasStaffPermission, hasSubscriptionFeature } from '../../services/entitlements';
import { toLocalDateIso } from '../../services/formatters';
import { formatMoney, getCurrencyInfo } from '../../services/mathEngine';
import { useAuthStore } from '../../stores/authStore';
import { useCatalogStore } from '../../stores/catalogStore';
import { useUiStore } from '../../stores/uiStore';

interface CouponsManagerModalProps {
  open: boolean;
  onClose: () => void;
  inline?: boolean;
  coupons: Coupon[];
  tenant: Tenant;
}

export function CouponsManagerModal({
  open,
  onClose,
  inline = false,
  coupons,
  tenant,
}: CouponsManagerModalProps) {
  const isSuperAdmin = useAuthStore((s) => s.isSuperAdmin);
  const activeStaff = useAuthStore((s) => s.activeStaff);
  const planMatrix = useAuthStore((s) => s.planMatrix);
  const saveCoupon = useCatalogStore((s) => s.saveCoupon);
  const toggleCouponActive = useCatalogStore((s) => s.toggleCouponActive);
  const deleteCoupon = useCatalogStore((s) => s.deleteCoupon);
  const showToast = useUiStore((s) => s.showToast);
  const openConfirm = useUiStore((s) => s.openConfirm);

  const canManageCoupons =
    (isSuperAdmin || hasStaffPermission(activeStaff, 'canManageCatalog')) &&
    (isSuperAdmin || hasSubscriptionFeature(tenant, planMatrix, 'couponsLoyalty'));

  const [code, setCode] = useState('');
  const [type, setType] = useState<'percent' | 'fixed'>('percent');
  const [value, setValue] = useState('');
  const [minOrder, setMinOrder] = useState('0');
  const [expiresAt, setExpiresAt] = useState('');
  const [saving, setSaving] = useState(false);
  const [busyCouponIds, setBusyCouponIds] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    if (!open) {
      setCode('');
      setType('percent');
      setValue('');
      setMinOrder('0');
      setExpiresAt('');
      setBusyCouponIds(new Set());
    }
  }, [open, tenant.id]);

  const tenantCoupons = coupons.filter((c) => c.tenant_id === tenant.id);

  const dec = getCurrencyInfo(tenant.currency_code).decimals;
  const minCurrencyStep = dec === 0 ? 1 : Number((1 / Math.pow(10, dec)).toFixed(dec));
  const todayIso = toLocalDateIso();
  const fmt = (v: number) => formatMoney(v, tenant.currency_code, tenant.currency_symbol);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    if (!canManageCoupons) {
      showToast('⚠️ إدارة أكواد الخصم متاحة فقط للمالك أو مدير الأصناف ضمن باقة تدعم الكوبونات.', 'amber');
      return;
    }
    const parsedVal = Number(value);
    const parsedMin = minOrder.trim() === '' ? 0 : Number(minOrder);
    if (!Number.isFinite(parsedVal) || parsedVal <= 0) {
      showToast('⚠️ أدخل قيمة خصم صحيحة أكبر من صفر.', 'amber');
      return;
    }
    if (type === 'percent' && parsedVal > 100) {
      showToast('⚠️ نسبة الخصم يجب أن لا تتجاوز 100%.', 'amber');
      return;
    }
    if (type === 'fixed' && parsedVal > 1_000_000) {
      showToast('⚠️ قيمة الخصم الثابت كبيرة جداً.', 'amber');
      return;
    }
    if (!Number.isFinite(parsedMin) || parsedMin < 0 || parsedMin > 10_000_000) {
      showToast('⚠️ أدخل حداً أدنى للطلب صحيحاً.', 'amber');
      return;
    }

    setSaving(true);
    try {
      const res = await saveCoupon({
        tenantId: tenant.id,
        code,
        type,
        value: parsedVal,
        min_order: parsedMin,
        expires_at: expiresAt,
        decimals: dec,
      });
      if (!res.ok) {
        showToast(res.error || 'تعذر حفظ الكوبون', 'amber');
        return;
      }
      setCode('');
      setValue('');
      setMinOrder('0');
      setExpiresAt('');
      showToast(`🎟️ تم إنشاء وتفعيل كود الخصم ${res.coupon?.code}`, 'forest');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر حفظ الكوبون', 'rose');
    } finally {
      setSaving(false);
    }
  };

  const innerContent = (
      <div className="space-y-4">
        <form
          onSubmit={handleSubmit}
          className="bg-stoneBg rounded-2xl p-3.5 border border-gray-200 space-y-2.5 text-xs"
        >
          <p className="font-extrabold text-gray-800">+ إنشاء كود خصم جديد:</p>
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
            <input name="coupons_manager_modal_text_1"
              type="text"
              aria-label="كود الخصم"
              required
              dir="ltr"
              maxLength={20}
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase())}
              placeholder="الكود (SAVE15)"
              className="h-9 px-2.5 bg-white border border-gray-200 rounded-xl font-mono font-extrabold uppercase focus:outline-none focus:border-forest"
            />
            <select name="coupons_manager_modal_select_2"
              aria-label="نوع الخصم"
              value={type}
              onChange={(e) => setType(e.target.value as 'percent' | 'fixed')}
              className="h-9 px-2 bg-white border border-gray-200 rounded-xl font-bold focus:outline-none focus:border-forest"
            >
              <option value="percent">نسبة مئوية (%)</option>
              <option value="fixed">مبلغ ثابت ({tenant.currency_symbol})</option>
            </select>
            <input name="coupons_manager_modal_number_3"
              type="number"
              aria-label="قيمة الخصم"
              required
              min={type === 'percent' ? 0.5 : minCurrencyStep}
              max={type === 'percent' ? 100 : 1000000}
              step="any"
              dir="ltr"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              placeholder={type === 'percent' ? 'القيمة (15%)' : `القيمة (${tenant.currency_symbol})`}
              className="h-9 px-2.5 bg-white border border-gray-200 rounded-xl font-extrabold text-forest focus:outline-none focus:border-forest"
            />
            <input name="coupons_manager_modal_number_4"
              type="number"
              aria-label="الحد الأدنى للطلب"
              min="0"
              max="10000000"
              step="any"
              dir="ltr"
              value={minOrder}
              onChange={(e) => setMinOrder(e.target.value)}
              placeholder="الحد الأدنى"
              className="h-9 px-2.5 bg-white border border-gray-200 rounded-xl font-bold focus:outline-none focus:border-forest"
            />
            <input name="coupons_manager_modal_date_5"
              type="date"
              aria-label="تاريخ الانتهاء (اختياري)"
              value={expiresAt}
              onChange={(e) => setExpiresAt(e.target.value)}
              title="تاريخ الانتهاء (اختياري)"
              className="h-9 px-2 bg-white border border-gray-200 rounded-xl font-bold focus:outline-none focus:border-forest"
            />
          </div>
          <button
            type="submit"
            disabled={saving || !canManageCoupons}
            className="btn btn-primary btn-sm w-full"
          >
            + حفظ وتفعيل الكود
          </button>
        </form>

        <div className="space-y-2 max-h-[45vh] overflow-y-auto pr-1">
          {tenantCoupons.length === 0 ? (
            <p className="py-8 text-center text-xs text-gray-600 font-bold">
              لا توجد أكواد خصم مسجلة بعد — أنشئ أول كود بالأعلى!
            </p>
          ) : (
            tenantCoupons.map((c) => {
              const isBusy = busyCouponIds.has(c.id);
              const isExpired = Boolean(c.expires_at && c.expires_at < todayIso);
              const valText = c.type === 'percent' ? `${c.value}% خصم` : `${fmt(c.value)} خصم`;
              const meta = [
                c.min_order > 0 ? `حد أدنى: ${fmt(c.min_order)}` : 'بدون حد أدنى',
                c.expires_at ? `ينتهي: ${c.expires_at}` : 'مفتوح المدة',
                `استُخدم ${c.uses_count || 0} مرة`,
              ].join(' • ');
              return (
                <div
                  key={c.id}
                  className={`bg-white rounded-2xl p-3.5 border flex flex-wrap items-center justify-between gap-2.5 text-xs ${
                    c.active && !isExpired ? 'border-forest/30' : 'border-gray-200 opacity-75'
                  }`}
                >
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-2">
                      <span className="px-2.5 py-0.5 rounded-lg bg-forest-soft text-forest font-mono font-extrabold text-sm">
                        {c.code}
                      </span>
                      <strong className="text-amber-700">{valText}</strong>
                      {isExpired && (
                        <span className="px-2 py-0.5 rounded-full bg-rose-50 text-rose-700 text-[10px] font-extrabold">
                          منتهي الصلاحية
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-gray-500 font-semibold">{meta}</p>
                  </div>
                  {canManageCoupons && (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={async () => {
                          if (busyCouponIds.has(c.id)) return;
                          setBusyCouponIds((prev) => new Set(prev).add(c.id));
                          try {
                            await toggleCouponActive(c.id);
                          } catch {
                            showToast('تعذر تحديث حالة الكوبون', 'rose');
                          } finally {
                            setBusyCouponIds((prev) => {
                              const next = new Set(prev);
                              next.delete(c.id);
                              return next;
                            });
                          }
                        }}
                        className={`btn btn-sm ${c.active ? 'btn-soft' : 'btn-secondary'}`}
                      >
                        {c.active ? '✓ نشط' : 'متوقف'}
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() =>
                          openConfirm({
                            title: 'حذف كود الخصم',
                            message: `هل تريد حذف كود الخصم «${c.code}»؟`,
                            danger: true,
                            confirmLabel: 'حذف',
                            onConfirm: async () => {
                              setBusyCouponIds((prev) => new Set(prev).add(c.id));
                              try {
                                await deleteCoupon(c.id, tenant.id);
                                showToast('🗑️ تم حذف كود الخصم', 'amber');
                              } catch (err) {
                                showToast(
                                  err instanceof Error ? err.message : 'تعذر حذف كود الخصم',
                                  'rose'
                                );
                              } finally {
                                setBusyCouponIds((prev) => {
                                  const next = new Set(prev);
                                  next.delete(c.id);
                                  return next;
                                });
                              }
                            },
                          })
                        }
                        className="btn btn-danger btn-sm"
                      >
                        حذف
                      </button>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
  );

  if (inline) {
    return (
      <div className="space-y-4">
        <div className="bg-white rounded-2xl p-4 border border-gray-200">
          <h1 className="text-lg sm:text-xl font-extrabold text-gray-900 flex items-center gap-2">
            <span>🎟️</span>
            <span>إدارة أكواد الخصم والعروض الترويجية</span>
          </h1>
          <p className="text-xs text-gray-500">
            تعمل تلقائياً في سلة منيو الزبون (QR) وشاشة الكاشير مع متابعة عدد الاستخدامات
          </p>
        </div>
        <div className="bg-white rounded-2xl p-4 border border-gray-200">{innerContent}</div>
      </div>
    );
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="🎟️ إدارة أكواد الخصم والعروض الترويجية"
      subtitle="تعمل تلقائياً في سلة منيو الزبون (QR) وشاشة الكاشير مع متابعة عدد الاستخدامات"
      maxWidthClass="max-w-2xl"
    >
      {innerContent}
    </Modal>
  );
}
