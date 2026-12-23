/**
 * Workshop Cost Control, Physical Stocktake, Branch Transfers, Staff Payroll/Advances & Tray Custody Engine
 */
import type {
  RawMaterial,
  StaffMember,
  StaffPayrollEntry,
  StocktakeItem,
  Tenant,
  TrayCustody,
  TrayCustodyStatus,
} from '../contracts/types';
import { formatMoney, roundMoney } from './mathEngine';
import { normalizeArabicTextForMatch } from './purchaseOcr';

export const TRAY_TYPE_PRESETS = [
  'صينية ستيل كبيرة',
  'صينية تقديم فاخرة',
  'صينية كنافة / بقلاوة',
  'حافظة تبريد / ثلج',
  'ستاند مناسبات وضيافة',
  'طوفرية تقديم',
] as const;

export const TRAY_CUSTODY_STATUS_META: Record<
  TrayCustodyStatus,
  { label: string; badgeClass: string }
> = {
  open: { label: '🍽️ بذمة العميل', badgeClass: 'bg-amber-50 text-amber-900 border-amber-200' },
  partial: { label: '🌗 إرجاع جزئي', badgeClass: 'bg-blue-50 text-blue-800 border-blue-200' },
  returned: { label: '✅ مُسترجَع بالكامل', badgeClass: 'bg-emerald-50 text-emerald-800 border-emerald-200' },
  lost: { label: '⚠️ تالف / مفقود', badgeClass: 'bg-rose-50 text-rose-800 border-rose-200' },
};

export interface ComputedStocktakeSummary {
  items: StocktakeItem[];
  shortageValue: number;
  surplusValue: number;
  netVarianceValue: number;
  adjustedCount: number;
  shortageItemsCount: number;
}

/**
 * Compares live system stock vs physical warehouse count per raw material and computes exact SAR variance.
 */
export function computeStocktakeSummary(
  materials: RawMaterial[],
  actualQtyByMaterialId: Record<string, number | string>,
  decimals = 2
): ComputedStocktakeSummary {
  const items: StocktakeItem[] = [];
  let shortageValue = 0;
  let surplusValue = 0;
  let adjustedCount = 0;
  let shortageItemsCount = 0;

  for (const m of materials) {
    const sysQty = roundMoney(Math.max(0, Number(m.current_stock) || 0), 3);
    const rawActual = actualQtyByMaterialId[m.id];
    const hasInput =
      rawActual !== undefined &&
      rawActual !== null &&
      String(rawActual).trim() !== '' &&
      Number.isFinite(Number(rawActual));
    const actualQty = hasInput ? roundMoney(Math.max(0, Number(rawActual)), 3) : sysQty;
    const varianceQty = roundMoney(actualQty - sysQty, 3);
    const unitCost = roundMoney(Math.max(0, Number(m.unit_cost) || 0), 4);
    const varianceValue = roundMoney(varianceQty * unitCost, decimals);

    if (varianceQty !== 0) {
      adjustedCount += 1;
      if (varianceQty < 0) {
        shortageItemsCount += 1;
        shortageValue = roundMoney(shortageValue + Math.abs(varianceValue), decimals);
      } else {
        surplusValue = roundMoney(surplusValue + varianceValue, decimals);
      }
    }

    items.push({
      material_id: m.id,
      material_name: m.name,
      unit: m.unit,
      system_qty: sysQty,
      actual_qty: actualQty,
      variance_qty: varianceQty,
      unit_cost: unitCost,
      variance_value: varianceValue,
    });
  }

  return {
    items,
    shortageValue,
    surplusValue,
    netVarianceValue: roundMoney(surplusValue - shortageValue, decimals),
    adjustedCount,
    shortageItemsCount,
  };
}

export interface MonthlyEmployeePayrollRow {
  employeeKey: string;
  staffId: string | null;
  employeeName: string;
  employeeRole: string;
  employeePhone: string;
  baseSalary: number;
  baseSalaryEntryId: string | null;
  totalAdvances: number;
  totalBonuses: number;
  totalDeductions: number;
  totalPaidOut: number;
  netPayable: number;
  isSettled: boolean;
  monthEntries: StaffPayrollEntry[];
}

export interface MonthlyPayrollSummary {
  month: string;
  employees: MonthlyEmployeePayrollRow[];
  totalBaseSalaries: number;
  totalAdvances: number;
  totalBonuses: number;
  totalDeductions: number;
  totalPaidOut: number;
  totalNetRemaining: number;
}

export function buildMonthlyPayrollSummary(params: {
  entries: StaffPayrollEntry[];
  staffList: StaffMember[];
  month: string; // YYYY-MM
  decimals?: number;
}): MonthlyPayrollSummary {
  const dec = params.decimals ?? 2;
  const map = new Map<string, MonthlyEmployeePayrollRow>();

  const makeKey = (staffId: string | null, name: string) =>
    staffId ? `staff:${staffId}` : `emp:${normalizeArabicTextForMatch(name)}`;

  // Pre-seed active staff members from POS staff table so they appear immediately ready for salary setup
  for (const st of params.staffList) {
    const key = makeKey(st.id, st.name);
    map.set(key, {
      employeeKey: key,
      staffId: st.id,
      employeeName: st.name,
      employeeRole: st.role === 'owner' ? 'مالك' : st.role === 'manager' ? 'مشرف / مدير' : 'كاشير / موظف',
      employeePhone: '',
      baseSalary: 0,
      baseSalaryEntryId: null,
      totalAdvances: 0,
      totalBonuses: 0,
      totalDeductions: 0,
      totalPaidOut: 0,
      netPayable: 0,
      isSettled: false,
      monthEntries: [],
    });
  }

  // Sort entries chronologically so latest base_salary wins
  const sorted = [...params.entries].sort(
    (a, b) => a.entry_date.localeCompare(b.entry_date) || a.created_at.localeCompare(b.created_at)
  );

  for (const e of sorted) {
    const key = makeKey(e.staff_id, e.employee_name);
    let row = map.get(key);
    if (!row) {
      row = {
        employeeKey: key,
        staffId: e.staff_id,
        employeeName: e.employee_name,
        employeeRole: e.employee_role || 'معلم حلويات / عامل',
        employeePhone: e.employee_phone || '',
        baseSalary: 0,
        baseSalaryEntryId: null,
        totalAdvances: 0,
        totalBonuses: 0,
        totalDeductions: 0,
        totalPaidOut: 0,
        netPayable: 0,
        isSettled: false,
        monthEntries: [],
      };
      map.set(key, row);
    }

    if (e.employee_role) row.employeeRole = e.employee_role;
    if (e.employee_phone) row.employeePhone = e.employee_phone;

    if (e.entry_type === 'base_salary') {
      row.baseSalary = roundMoney(Math.max(0, Number(e.amount) || 0), dec);
      row.baseSalaryEntryId = e.id;
      continue;
    }

    if (e.payroll_month !== params.month) continue;

    row.monthEntries.push(e);
    const amt = roundMoney(Math.max(0, Number(e.amount) || 0), dec);
    if (e.entry_type === 'advance') row.totalAdvances = roundMoney(row.totalAdvances + amt, dec);
    else if (e.entry_type === 'bonus') row.totalBonuses = roundMoney(row.totalBonuses + amt, dec);
    else if (e.entry_type === 'deduction') row.totalDeductions = roundMoney(row.totalDeductions + amt, dec);
    else if (e.entry_type === 'salary_payout') row.totalPaidOut = roundMoney(row.totalPaidOut + amt, dec);
  }

  let totalBaseSalaries = 0;
  let totalAdvances = 0;
  let totalBonuses = 0;
  let totalDeductions = 0;
  let totalPaidOut = 0;
  let totalNetRemaining = 0;

  const employees = Array.from(map.values())
    .map((r) => {
      const grossDue = roundMoney(
        Math.max(0, r.baseSalary + r.totalBonuses - r.totalAdvances - r.totalDeductions),
        dec
      );
      const netPayable = roundMoney(Math.max(0, grossDue - r.totalPaidOut), dec);
      const isSettled = r.baseSalary > 0 && r.totalPaidOut > 0 && netPayable === 0;
      totalBaseSalaries = roundMoney(totalBaseSalaries + r.baseSalary, dec);
      totalAdvances = roundMoney(totalAdvances + r.totalAdvances, dec);
      totalBonuses = roundMoney(totalBonuses + r.totalBonuses, dec);
      totalDeductions = roundMoney(totalDeductions + r.totalDeductions, dec);
      totalPaidOut = roundMoney(totalPaidOut + r.totalPaidOut, dec);
      totalNetRemaining = roundMoney(totalNetRemaining + netPayable, dec);
      return {
        ...r,
        netPayable,
        isSettled,
      };
    })
    .sort((a, b) => b.baseSalary - a.baseSalary || a.employeeName.localeCompare(b.employeeName, 'ar'));

  return {
    month: params.month,
    employees,
    totalBaseSalaries,
    totalAdvances,
    totalBonuses,
    totalDeductions,
    totalPaidOut,
    totalNetRemaining,
  };
}

export interface TrayCustodySummary {
  openRecordsCount: number;
  totalTraysOut: number;
  overdueRecordsCount: number;
  heldDepositsTotal: number;
}

export function summarizeTrayCustodies(
  custodies: TrayCustody[],
  todayIso: string,
  decimals = 2
): TrayCustodySummary {
  let openRecordsCount = 0;
  let totalTraysOut = 0;
  let overdueRecordsCount = 0;
  let heldDepositsTotal = 0;

  for (const c of custodies) {
    const remaining = Math.max(0, (Number(c.qty_out) || 0) - (Number(c.qty_returned) || 0));
    if (c.status === 'open' || c.status === 'partial') {
      openRecordsCount += 1;
      totalTraysOut += remaining;
      if (c.expected_return_date && c.expected_return_date < todayIso) {
        overdueRecordsCount += 1;
      }
      if (!c.deposit_refunded && (Number(c.deposit_amount) || 0) > 0) {
        heldDepositsTotal = roundMoney(heldDepositsTotal + (Number(c.deposit_amount) || 0), decimals);
      }
    }
  }

  return {
    openRecordsCount,
    totalTraysOut,
    overdueRecordsCount,
    heldDepositsTotal,
  };
}

export function buildTrayReminderWhatsAppText(custody: TrayCustody, tenant: Tenant): string {
  const fmt = (n: number) => formatMoney(n, tenant.currency_code, tenant.currency_symbol);
  const remaining = Math.max(0, custody.qty_out - custody.qty_returned);
  const lines = [
    `السلام عليكم *${custody.customer_name}*،`,
    `تحية طيبة من *${tenant.name_ar}* 🌿`,
    '',
    `🍽️ *تذكير لطيف بعُهدة الصواني / الحافظات:*`,
    `• رقم السند: *${custody.custody_number}*`,
    `• النوع: ${custody.tray_type}`,
    `• العدد المتبقي لديكم: *${remaining}* (من أصل ${custody.qty_out})`,
    ...(custody.expected_return_date ? [`• تاريخ الإرجاع المتوقع: ${custody.expected_return_date}`] : []),
    ...(custody.deposit_amount > 0 && !custody.deposit_refunded
      ? [`• مبلغ التأمين المحفوظ لدينا: *${fmt(custody.deposit_amount)}* (يُرد فور الإرجاع)`]
      : []),
    '',
    'نأمل التنسيق لإرجاعها مع المندوب أو للمعمل، ولكم جزيل الشكر والتقدير 🙏',
  ];
  return lines.join('\n');
}
