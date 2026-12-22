import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Banknote,
  Clock,
  Edit3,
  FileText,
  History,
  LogIn,
  LogOut,
  Plus,
  Printer,
  Settings as SettingsIcon,
  Trash2,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { useRealtimeEvent } from '../hooks/useRealtimeEvent';
import { apiRequest } from '../services/api';
import type {
  CashBox,
  EmployeeAttendanceRecord,
  EmployeeMonthlyReportResponse,
  EmployeePayrollAdjustment,
  EmployeePayrollSummaryRow,
  EmployeeSalaryPayment,
  PayrollAdjustmentType,
  PayrollOverviewResponse,
  PayrollPayMode,
  PayrollPaymentKind,
  PayrollPaymentSource,
} from '../types/omnipos';
import { formatDateTime, formatDZD, inputToCents } from '../utils/format';

type ActiveTab = 'employees' | 'attendance' | 'adjustments' | 'payments' | 'reports' | 'settings';

function getCurrentMonth(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

function getTodayIso(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function toDatetimeLocalValue(raw?: string | null): string {
  if (!raw) {
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}`;
  }
  const normalized = raw.replace(' ', 'T');
  return normalized.slice(0, 16);
}

function formatDuration(minutes: number, hoursUnit: string, minutesUnit: string): string {
  const clean = Math.max(0, Math.floor(Number(minutes || 0)));
  const h = Math.floor(clean / 60);
  const m = clean % 60;
  return `${h}${hoursUnit} ${String(m).padStart(2, '0')}${minutesUnit}`;
}

function centsToInputString(cents: number): string {
  if (!cents) return '0';
  const dzd = cents / 100;
  return Number.isInteger(dzd) ? String(dzd) : dzd.toFixed(2).replace(/\.?0+$/, '');
}

export const PayrollPage: React.FC = () => {
  const {
    lang,
    t,
    settings,
    activeCashSession,
    refreshActiveSession,
    notify,
    confirmAction,
  } = useApp();
  const currency = settings?.currency || 'DZD';
  const p = t.payroll;

  const [tab, setTab] = useState<ActiveTab>('employees');
  const [periodMonth, setPeriodMonth] = useState<string>(() => getCurrentMonth());
  const [filterUserId, setFilterUserId] = useState<string>('');
  const [loading, setLoading] = useState(false);

  const [overview, setOverview] = useState<PayrollOverviewResponse | null>(null);
  const [cashBoxes, setCashBoxes] = useState<CashBox[]>([]);
  const [attendance, setAttendance] = useState<EmployeeAttendanceRecord[]>([]);
  const [adjustments, setAdjustments] = useState<EmployeePayrollAdjustment[]>([]);
  const [payments, setPayments] = useState<EmployeeSalaryPayment[]>([]);
  const [reportUserId, setReportUserId] = useState<string>('');
  const [report, setReport] = useState<EmployeeMonthlyReportResponse | null>(null);
  const [reportLoading, setReportLoading] = useState(false);

  // Settings form
  const [globalMinuteRateInput, setGlobalMinuteRateInput] = useState('0');
  const [workHoursInput, setWorkHoursInput] = useState('8');
  const [savingSettings, setSavingSettings] = useState(false);

  // Configure employee modal
  const [configEmployee, setConfigEmployee] = useState<EmployeePayrollSummaryRow | null>(null);
  const [profileForm, setProfileForm] = useState<{
    pay_mode: PayrollPayMode;
    monthly_salary_dzd: string;
    minute_rate_dzd: string;
    job_title: string;
    notes: string;
  }>({
    pay_mode: 'monthly_fixed',
    monthly_salary_dzd: '0',
    minute_rate_dzd: '',
    job_title: '',
    notes: '',
  });
  const [savingProfile, setSavingProfile] = useState(false);

  // Pay salary modal
  const [payEmployee, setPayEmployee] = useState<EmployeePayrollSummaryRow | null>(null);
  const [payForm, setPayForm] = useState<{
    amount_dzd: string;
    payment_kind: PayrollPaymentKind;
    payment_source: PayrollPaymentSource;
    cash_box_id: string;
    payment_date: string;
    notes: string;
  }>({
    amount_dzd: '',
    payment_kind: 'partial',
    payment_source: 'cash_box',
    cash_box_id: '',
    payment_date: getTodayIso(),
    notes: '',
  });
  const [savingPayment, setSavingPayment] = useState(false);

  // Clock-in selector
  const [clockUserId, setClockUserId] = useState<string>('');
  const [clockSubmitting, setClockSubmitting] = useState(false);

  // Manual attendance modal
  const [showShiftModal, setShowShiftModal] = useState(false);
  const [editingShift, setEditingShift] = useState<EmployeeAttendanceRecord | null>(null);
  const [shiftForm, setShiftForm] = useState({
    user_id: '',
    work_date: getTodayIso(),
    clock_in_at: toDatetimeLocalValue(),
    clock_out_at: toDatetimeLocalValue(),
    break_minutes: '0',
    minute_rate_dzd: '',
    notes: '',
  });
  const [savingShift, setSavingShift] = useState(false);

  // Adjustments form
  const [adjForm, setAdjForm] = useState<{
    user_id: string;
    entry_type: PayrollAdjustmentType;
    entry_date: string;
    amount_dzd: string;
    absence_days: string;
    cash_source: string; // '' | 'register' | 'box:<id>'
    notes: string;
  }>({
    user_id: '',
    entry_type: 'advance',
    entry_date: getTodayIso(),
    amount_dzd: '',
    absence_days: '1',
    cash_source: '',
    notes: '',
  });
  const [savingAdj, setSavingAdj] = useState(false);

  const loadCore = useCallback(async () => {
    setLoading(true);
    try {
      const qsPeriod = `period=${encodeURIComponent(periodMonth)}`;
      const qsUser = filterUserId ? `&userId=${encodeURIComponent(filterUserId)}` : '';
      const [ov, boxes, att, adj, pay] = await Promise.all([
        apiRequest<PayrollOverviewResponse>(`/payroll/overview?${qsPeriod}`),
        apiRequest<CashBox[]>('/cash-boxes/active'),
        apiRequest<EmployeeAttendanceRecord[]>(`/payroll/attendance?${qsPeriod}${qsUser}`),
        apiRequest<EmployeePayrollAdjustment[]>(`/payroll/adjustments?${qsPeriod}${qsUser}`),
        apiRequest<EmployeeSalaryPayment[]>(`/payroll/payments?${qsPeriod}${qsUser}`),
      ]);
      setOverview(ov);
      setCashBoxes(boxes);
      setAttendance(att);
      setAdjustments(adj);
      setPayments(pay);
      setGlobalMinuteRateInput(centsToInputString(ov.settings.payroll_default_minute_rate_cents));
      setWorkHoursInput(String(ov.settings.payroll_default_work_hours_per_day));

      if (!clockUserId && ov.employees.length > 0) {
        setClockUserId(String(ov.employees[0].user_id));
      }
      if (!adjForm.user_id && ov.employees.length > 0) {
        setAdjForm((prev) => (prev.user_id ? prev : { ...prev, user_id: String(ov.employees[0].user_id) }));
      }
      if (!reportUserId && ov.employees.length > 0) {
        setReportUserId(String(ov.employees[0].user_id));
      }
    } catch (err) {
      notify('error', err instanceof Error ? err.message : t.loading);
    } finally {
      setLoading(false);
    }
  }, [adjForm.user_id, clockUserId, filterUserId, notify, periodMonth, reportUserId, t.loading]);

  const loadReport = useCallback(async () => {
    if (!reportUserId) {
      setReport(null);
      return;
    }
    setReportLoading(true);
    try {
      const data = await apiRequest<EmployeeMonthlyReportResponse>(
        `/payroll/reports/${encodeURIComponent(reportUserId)}?period=${encodeURIComponent(periodMonth)}`
      );
      setReport(data);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : t.loading);
    } finally {
      setReportLoading(false);
    }
  }, [notify, periodMonth, reportUserId, t.loading]);

  useEffect(() => {
    void loadCore();
  }, [loadCore]);

  useEffect(() => {
    if (tab === 'reports') {
      void loadReport();
    }
  }, [loadReport, tab]);

  useRealtimeEvent(
    ['payroll:changed', 'cash_box:changed', 'expense:changed', 'cash:changed', 'database:restored'],
    () => {
      void loadCore();
      if (tab === 'reports' && reportUserId) {
        void loadReport();
      }
    },
    { debounceMs: 300 }
  );

  const openShifts = useMemo(
    () => (overview?.employees || []).filter((e) => e.open_shift !== null),
    [overview?.employees]
  );

  const openConfigModal = (emp: EmployeePayrollSummaryRow) => {
    setConfigEmployee(emp);
    setProfileForm({
      pay_mode: emp.pay_mode,
      monthly_salary_dzd: centsToInputString(emp.monthly_salary_cents),
      minute_rate_dzd: emp.minute_rate_cents !== null ? centsToInputString(emp.minute_rate_cents) : '',
      job_title: emp.job_title || '',
      notes: emp.notes || '',
    });
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!configEmployee || savingProfile) return;
    setSavingProfile(true);
    try {
      const minuteRateCents =
        profileForm.minute_rate_dzd.trim() === ''
          ? null
          : inputToCents(profileForm.minute_rate_dzd);
      await apiRequest(`/payroll/profiles/${configEmployee.user_id}`, {
        method: 'PUT',
        body: JSON.stringify({
          pay_mode: profileForm.pay_mode,
          monthly_salary_cents: inputToCents(profileForm.monthly_salary_dzd || '0'),
          minute_rate_cents: minuteRateCents,
          job_title: profileForm.job_title,
          notes: profileForm.notes,
        }),
      });
      notify('success', p.profileSaved);
      setConfigEmployee(null);
      await loadCore();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Error');
    } finally {
      setSavingProfile(false);
    }
  };

  const openPayModal = (emp: EmployeePayrollSummaryRow) => {
    setPayEmployee(emp);
    const defaultBoxId = cashBoxes.length > 0 ? String(cashBoxes[0].id) : '';
    setPayForm({
      amount_dzd: emp.remaining_due_cents > 0 ? centsToInputString(emp.remaining_due_cents) : '',
      payment_kind: emp.remaining_due_cents > 0 ? 'full' : 'partial',
      payment_source: cashBoxes.length > 0 ? 'cash_box' : 'cash_register',
      cash_box_id: defaultBoxId,
      payment_date: getTodayIso(),
      notes: '',
    });
  };

  const handleRecordPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payEmployee || savingPayment) return;
    const amountCents = inputToCents(payForm.amount_dzd);
    if (amountCents <= 0) {
      notify('error', p.paymentAmountLabel);
      return;
    }
    setSavingPayment(true);
    try {
      await apiRequest('/payroll/payments', {
        method: 'POST',
        body: JSON.stringify({
          user_id: payEmployee.user_id,
          period_month: periodMonth,
          payment_date: payForm.payment_date,
          amount_cents: amountCents,
          payment_kind: payForm.payment_kind,
          payment_source: payForm.payment_source,
          cash_box_id:
            payForm.payment_source === 'cash_box' && payForm.cash_box_id
              ? Number(payForm.cash_box_id)
              : null,
          notes: payForm.notes,
        }),
      });
      notify('success', p.paymentSaved);
      setPayEmployee(null);
      await Promise.all([loadCore(), refreshActiveSession()]);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Error');
    } finally {
      setSavingPayment(false);
    }
  };

  const handleClockIn = async (userId: number) => {
    if (clockSubmitting) return;
    setClockSubmitting(true);
    try {
      await apiRequest('/payroll/clock-in', {
        method: 'POST',
        body: JSON.stringify({ user_id: userId }),
      });
      notify('success', p.attendanceSaved);
      await loadCore();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Error');
    } finally {
      setClockSubmitting(false);
    }
  };

  const handleClockOut = async (attendanceId: number) => {
    if (clockSubmitting) return;
    setClockSubmitting(true);
    try {
      await apiRequest(`/payroll/attendance/${attendanceId}/clock-out`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      notify('success', p.attendanceSaved);
      await loadCore();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Error');
    } finally {
      setClockSubmitting(false);
    }
  };

  const openNewShiftModal = () => {
    setEditingShift(null);
    const defaultUser = filterUserId || String(overview?.employees[0]?.user_id || '');
    setShiftForm({
      user_id: defaultUser,
      work_date: getTodayIso(),
      clock_in_at: `${getTodayIso()}T08:00`,
      clock_out_at: `${getTodayIso()}T16:00`,
      break_minutes: '0',
      minute_rate_dzd: '',
      notes: '',
    });
    setShowShiftModal(true);
  };

  const openEditShiftModal = (rec: EmployeeAttendanceRecord) => {
    setEditingShift(rec);
    setShiftForm({
      user_id: String(rec.user_id),
      work_date: rec.work_date,
      clock_in_at: toDatetimeLocalValue(rec.clock_in_at),
      clock_out_at: rec.clock_out_at ? toDatetimeLocalValue(rec.clock_out_at) : '',
      break_minutes: String(rec.break_minutes || 0),
      minute_rate_dzd: centsToInputString(rec.minute_rate_cents_snapshot),
      notes: rec.notes || '',
    });
    setShowShiftModal(true);
  };

  const handleSaveShift = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingShift) return;
    setSavingShift(true);
    try {
      const rateCents =
        shiftForm.minute_rate_dzd.trim() === '' ? null : inputToCents(shiftForm.minute_rate_dzd);
      if (editingShift) {
        await apiRequest(`/payroll/attendance/${editingShift.id}`, {
          method: 'PUT',
          body: JSON.stringify({
            work_date: shiftForm.work_date,
            clock_in_at: shiftForm.clock_in_at,
            clock_out_at: shiftForm.clock_out_at ? shiftForm.clock_out_at : null,
            break_minutes: Number(shiftForm.break_minutes || 0),
            minute_rate_cents: rateCents,
            notes: shiftForm.notes,
          }),
        });
      } else {
        await apiRequest('/payroll/attendance', {
          method: 'POST',
          body: JSON.stringify({
            user_id: Number(shiftForm.user_id),
            work_date: shiftForm.work_date,
            clock_in_at: shiftForm.clock_in_at,
            clock_out_at: shiftForm.clock_out_at,
            break_minutes: Number(shiftForm.break_minutes || 0),
            minute_rate_cents: rateCents,
            notes: shiftForm.notes,
          }),
        });
      }
      notify('success', p.attendanceSaved);
      setShowShiftModal(false);
      await loadCore();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Error');
    } finally {
      setSavingShift(false);
    }
  };

  const handleDeleteShift = (rec: EmployeeAttendanceRecord) => {
    confirmAction({
      message: p.deleteConfirm,
      onConfirm: async () => {
        try {
          await apiRequest(`/payroll/attendance/${rec.id}`, { method: 'DELETE' });
          await loadCore();
        } catch (err) {
          notify('error', err instanceof Error ? err.message : 'Error');
        }
      },
    });
  };

  const handleCreateAdjustment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adjForm.user_id || savingAdj) return;
    setSavingAdj(true);
    try {
      const cashBoxId = adjForm.cash_source.startsWith('box:')
        ? Number(adjForm.cash_source.slice(4))
        : null;
      const deductRegister = adjForm.cash_source === 'register';
      await apiRequest('/payroll/adjustments', {
        method: 'POST',
        body: JSON.stringify({
          user_id: Number(adjForm.user_id),
          entry_type: adjForm.entry_type,
          entry_date: adjForm.entry_date,
          period_month: adjForm.entry_date.slice(0, 7),
          amount_cents: adjForm.amount_dzd.trim() ? inputToCents(adjForm.amount_dzd) : 0,
          absence_days: adjForm.entry_type === 'absence' ? Number(adjForm.absence_days || 1) : 0,
          cash_box_id: adjForm.entry_type === 'advance' ? cashBoxId : null,
          deduct_from_cash_register: adjForm.entry_type === 'advance' ? deductRegister : false,
          notes: adjForm.notes,
        }),
      });
      notify('success', p.adjustmentSaved);
      setAdjForm((prev) => ({ ...prev, amount_dzd: '', absence_days: '1', notes: '', cash_source: '' }));
      await Promise.all([loadCore(), refreshActiveSession()]);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Error');
    } finally {
      setSavingAdj(false);
    }
  };

  const handleDeleteAdjustment = (adj: EmployeePayrollAdjustment) => {
    if (adj.expense_id) {
      notify('error', p.cannotDeletePaidAdvance);
      return;
    }
    confirmAction({
      message: p.deleteConfirm,
      onConfirm: async () => {
        try {
          await apiRequest(`/payroll/adjustments/${adj.id}`, { method: 'DELETE' });
          await loadCore();
        } catch (err) {
          notify('error', err instanceof Error ? err.message : 'Error');
        }
      },
    });
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingSettings) return;
    setSavingSettings(true);
    try {
      await apiRequest('/payroll/settings', {
        method: 'PUT',
        body: JSON.stringify({
          payroll_default_minute_rate_cents: inputToCents(globalMinuteRateInput || '0'),
          payroll_default_work_hours_per_day: Number(workHoursInput || 8),
        }),
      });
      notify('success', p.settingsSaved);
      await loadCore();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Error');
    } finally {
      setSavingSettings(false);
    }
  };

  const openReportFor = (userId: number) => {
    setReportUserId(String(userId));
    setTab('reports');
  };

  const tabItems: Array<{ key: ActiveTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
    { key: 'employees', label: p.tabEmployees, icon: Users },
    { key: 'attendance', label: p.tabAttendance, icon: Clock },
    { key: 'adjustments', label: p.tabAdjustments, icon: Wallet },
    { key: 'payments', label: p.tabPayments, icon: History },
    { key: 'reports', label: p.tabReports, icon: FileText },
    { key: 'settings', label: p.tabSettings, icon: SettingsIcon },
  ];

  const getAdjustmentLabel = (type: PayrollAdjustmentType) => {
    if (type === 'absence') return p.typeAbsence;
    if (type === 'advance') return p.typeAdvance;
    return p.typeDeduction;
  };

  const getAdjustmentTone = (type: PayrollAdjustmentType) => {
    if (type === 'advance') return 'text-amber-700 dark:text-amber-400';
    return 'text-red-600 dark:text-red-400';
  };

  return (
    <div className="space-y-6">
      {/* Header & Month Selector */}
      <div className="no-print flex flex-col gap-4 md:flex-row md:items-end md:justify-between border-b border-slate-200 dark:border-slate-700 pb-4">
        <div className="min-w-0">
          <h2 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            {p.title}
          </h2>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400 max-w-2xl">
            {p.subtitle}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 shrink-0">
          <label className="flex items-center gap-2 text-xs font-medium text-slate-600 dark:text-slate-300">
            <span className="whitespace-nowrap">{p.periodMonth}</span>
            <input
              type="month"
              value={periodMonth}
              onChange={(e) => setPeriodMonth(e.target.value || getCurrentMonth())}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 font-mono text-xs text-slate-900 dark:text-slate-100 focus:border-emerald-600 focus:outline-none"
            />
          </label>

          {tab !== 'employees' && tab !== 'reports' && tab !== 'settings' && (
            <select
              value={filterUserId}
              onChange={(e) => setFilterUserId(e.target.value)}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-xs text-slate-900 dark:text-slate-100 focus:border-emerald-600 focus:outline-none"
            >
              <option value="">{p.allEmployees}</option>
              {(overview?.employees || []).map((emp) => (
                <option key={emp.user_id} value={emp.user_id}>
                  {emp.full_name}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      {/* Clean Segmented Tabs */}
      <div className="no-print overflow-x-auto">
        <div className="inline-flex items-center gap-1 rounded-lg bg-slate-100 dark:bg-slate-800 p-1">
          {tabItems.map((item) => {
            const Icon = item.icon;
            const active = tab === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => setTab(item.key)}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                  active
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                <Icon className="h-3.5 w-3.5 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Tab 1: Employees & Payroll Overview */}
      {tab === 'employees' && (
        <div className="space-y-5">
          {/* 4-Column Summary Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-4 py-3.5">
              <div className="text-xs text-slate-500 dark:text-slate-400">{p.summaryTotalEarned}</div>
              <div className="mt-1 font-mono text-lg font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                {formatDZD(overview?.totals.total_base_earned_cents || 0, lang, currency)}
              </div>
              <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                {overview?.totals.employees_count || 0} {p.colEmployee} ·{' '}
                {formatDuration(overview?.totals.total_worked_minutes || 0, p.hoursUnit, p.minutesUnit)}
              </div>
            </div>
            <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-4 py-3.5">
              <div className="text-xs text-slate-500 dark:text-slate-400">{p.summaryAdvancesDeductions}</div>
              <div className="mt-1 font-mono text-lg font-semibold text-amber-700 dark:text-amber-400 tabular-nums">
                {formatDZD(
                  (overview?.totals.total_advances_cents || 0) +
                    (overview?.totals.total_deductions_cents || 0) +
                    (overview?.totals.total_absence_deductions_cents || 0),
                  lang,
                  currency
                )}
              </div>
              <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                {p.colAbsences}: {overview?.totals.total_absence_days || 0} {p.daysUnit}
              </div>
            </div>
            <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-4 py-3.5">
              <div className="text-xs text-slate-500 dark:text-slate-400">{p.summaryTotalPaid}</div>
              <div className="mt-1 font-mono text-lg font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums">
                {formatDZD(overview?.totals.total_paid_cents || 0, lang, currency)}
              </div>
              <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                {payments.length} {p.tabPayments}
              </div>
            </div>
            <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-4 py-3.5">
              <div className="text-xs text-slate-500 dark:text-slate-400">{p.summaryRemainingDue}</div>
              <div className="mt-1 font-mono text-lg font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                {formatDZD(overview?.totals.total_remaining_due_cents || 0, lang, currency)}
              </div>
              <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                {periodMonth}
              </div>
            </div>
          </div>

          <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 dark:bg-slate-900/50 border-b border-slate-200 dark:border-slate-700 text-xs text-slate-500 dark:text-slate-400">
                  <tr>
                    <th className="px-4 py-3 text-start font-medium">{p.colEmployee}</th>
                    <th className="px-4 py-3 text-start font-medium">{p.colMode}</th>
                    <th className="px-4 py-3 text-end font-medium">{p.colWorked}</th>
                    <th className="px-4 py-3 text-end font-medium">{p.colBase}</th>
                    <th className="px-4 py-3 text-end font-medium">{p.colDeductions}</th>
                    <th className="px-4 py-3 text-end font-medium">{p.colAdvances}</th>
                    <th className="px-4 py-3 text-end font-medium">{p.colPaid}</th>
                    <th className="px-4 py-3 text-end font-medium">{p.colRemaining}</th>
                    <th className="px-4 py-3 text-end font-medium">{t.actions}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-700/70">
                  {loading && !overview ? (
                    <tr>
                      <td colSpan={9} className="py-10 text-center text-xs text-slate-400">
                        {t.loading}
                      </td>
                    </tr>
                  ) : (overview?.employees || []).length === 0 ? (
                    <tr>
                      <td colSpan={9} className="py-10 text-center text-xs text-slate-400">
                        {p.noDataMonth}
                      </td>
                    </tr>
                  ) : (
                    (overview?.employees || []).map((emp) => (
                      <tr key={emp.user_id} className="hover:bg-slate-50/80 dark:hover:bg-slate-700/40">
                        <td className="px-4 py-3">
                          <div className="font-medium text-slate-900 dark:text-slate-100">
                            {emp.full_name}
                          </div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">
                            {t.roles[emp.role]}
                            {emp.job_title ? ` · ${emp.job_title}` : ''}
                            {emp.open_shift ? ` · ${p.shiftOpen}` : ''}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-700 dark:text-slate-300">
                          <div>{emp.pay_mode === 'per_minute' ? p.modePerMinute : p.modeMonthlyFixed}</div>
                          <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                            {emp.pay_mode === 'per_minute'
                              ? `${formatDZD(emp.effective_minute_rate_cents, lang, currency)}/${p.minutesUnit}`
                              : formatDZD(emp.monthly_salary_cents, lang, currency)}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-end font-mono text-xs text-slate-700 dark:text-slate-300 tabular-nums">
                          {formatDuration(emp.worked_minutes, p.hoursUnit, p.minutesUnit)}
                        </td>
                        <td className="px-4 py-3 text-end font-mono text-xs font-medium text-slate-900 dark:text-slate-100 tabular-nums">
                          {formatDZD(emp.base_earned_cents, lang, currency)}
                        </td>
                        <td className="px-4 py-3 text-end font-mono text-xs text-red-600 dark:text-red-400 tabular-nums">
                          {emp.absence_deductions_cents + emp.deductions_cents > 0
                            ? `-${formatDZD(emp.absence_deductions_cents + emp.deductions_cents, lang, currency)}`
                            : '—'}
                        </td>
                        <td className="px-4 py-3 text-end font-mono text-xs text-amber-700 dark:text-amber-400 tabular-nums">
                          {emp.advances_cents > 0 ? `-${formatDZD(emp.advances_cents, lang, currency)}` : '—'}
                        </td>
                        <td className="px-4 py-3 text-end font-mono text-xs text-emerald-700 dark:text-emerald-400 tabular-nums">
                          {formatDZD(emp.paid_cents, lang, currency)}
                        </td>
                        <td className="px-4 py-3 text-end font-mono text-xs font-semibold tabular-nums">
                          {emp.remaining_due_cents > 0 ? (
                            <span className="text-slate-900 dark:text-slate-100">
                              {formatDZD(emp.remaining_due_cents, lang, currency)}
                            </span>
                          ) : emp.overpaid_cents > 0 ? (
                            <span className="text-amber-700 dark:text-amber-400">
                              {p.overpaid} ({formatDZD(emp.overpaid_cents, lang, currency)})
                            </span>
                          ) : (
                            <span className="text-emerald-700 dark:text-emerald-400">{p.settled}</span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-end">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => openPayModal(emp)}
                              className="inline-flex items-center gap-1 rounded-md bg-emerald-700 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-emerald-800 whitespace-nowrap"
                            >
                              <Banknote className="h-3.5 w-3.5" />
                              <span>{p.paySalary}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => openConfigModal(emp)}
                              className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-600 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 whitespace-nowrap"
                              title={p.configureSalary}
                            >
                              <Edit3 className="h-3.5 w-3.5" />
                              <span className="hidden xl:inline">{p.configureSalary}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => openReportFor(emp.user_id)}
                              className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-600 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 whitespace-nowrap"
                              title={p.viewReport}
                            >
                              <FileText className="h-3.5 w-3.5" />
                              <span className="hidden xl:inline">{p.viewReport}</span>
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Tab 2: Attendance (Clock In / Out & Manual Shifts) */}
      {tab === 'attendance' && (
        <div className="space-y-5">
          {/* Quick Clock Panel */}
          <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 p-4 flex flex-wrap items-center justify-between gap-4">
            <div className="flex flex-wrap items-center gap-3">
              <select
                value={clockUserId}
                onChange={(e) => setClockUserId(e.target.value)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
              >
                {(overview?.employees || []).map((emp) => (
                  <option key={emp.user_id} value={emp.user_id}>
                    {emp.full_name} ({t.roles[emp.role]})
                  </option>
                ))}
              </select>
              {(() => {
                const selectedEmp = overview?.employees.find((e) => String(e.user_id) === clockUserId);
                if (selectedEmp?.open_shift) {
                  return (
                    <button
                      type="button"
                      disabled={clockSubmitting}
                      onClick={() => void handleClockOut(selectedEmp.open_shift!.id)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-4 py-2 text-xs font-medium text-white hover:bg-red-700 disabled:opacity-50 whitespace-nowrap"
                    >
                      <LogOut className="h-3.5 w-3.5" />
                      <span>{p.clockOutBtn}</span>
                    </button>
                  );
                }
                return (
                  <button
                    type="button"
                    disabled={clockSubmitting || !clockUserId}
                    onClick={() => void handleClockIn(Number(clockUserId))}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-4 py-2 text-xs font-medium text-white hover:bg-emerald-800 disabled:opacity-50 whitespace-nowrap"
                  >
                    <LogIn className="h-3.5 w-3.5" />
                    <span>{p.clockInBtn}</span>
                  </button>
                );
              })()}
            </div>

            <button
              type="button"
              onClick={openNewShiftModal}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-900 px-3.5 py-2 text-xs font-medium text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 whitespace-nowrap"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>{p.addManualShift}</span>
            </button>
          </div>

          {openShifts.length > 0 && (
            <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="font-medium text-slate-700 dark:text-slate-200">
                {p.shiftOpen}:{' '}
                {openShifts.map((e) => `${e.full_name} (${e.open_shift!.clock_in_at.slice(11, 16)})`).join(' · ')}
              </div>
              <div className="flex flex-wrap gap-2">
                {openShifts.map((e) => (
                  <button
                    key={e.open_shift!.id}
                    type="button"
                    onClick={() => void handleClockOut(e.open_shift!.id)}
                    className="rounded-md border border-red-200 dark:border-red-800 px-2.5 py-1 text-[11px] font-medium text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-900/30 whitespace-nowrap"
                  >
                    {p.clockOutBtn}: {e.full_name}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 dark:bg-slate-900/50 border-b border-slate-200 dark:border-slate-700 text-xs text-slate-500 dark:text-slate-400">
                  <tr>
                    <th className="px-4 py-3 text-start font-medium">{p.colDate}</th>
                    <th className="px-4 py-3 text-start font-medium">{p.colEmployee}</th>
                    <th className="px-4 py-3 text-start font-medium">{p.colClockIn}</th>
                    <th className="px-4 py-3 text-start font-medium">{p.colClockOut}</th>
                    <th className="px-4 py-3 text-end font-medium">{p.colBreak}</th>
                    <th className="px-4 py-3 text-end font-medium">{p.colWorked}</th>
                    <th className="px-4 py-3 text-end font-medium">{p.colRateMin}</th>
                    <th className="px-4 py-3 text-end font-medium">{p.colEarned}</th>
                    <th className="px-4 py-3 text-end font-medium">{t.actions}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-700/70">
                  {attendance.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="py-10 text-center text-xs text-slate-400">
                        {p.noAttendance}
                      </td>
                    </tr>
                  ) : (
                    attendance.map((rec) => (
                      <tr key={rec.id} className="hover:bg-slate-50/80 dark:hover:bg-slate-700/40">
                        <td className="px-4 py-3 font-mono text-xs text-slate-700 dark:text-slate-300 tabular-nums">
                          {rec.work_date}
                        </td>
                        <td className="px-4 py-3 text-xs font-medium text-slate-900 dark:text-slate-100">
                          {rec.user_name}
                        </td>
                        <td className="px-4 py-3 font-mono text-xs text-slate-700 dark:text-slate-300 tabular-nums">
                          {rec.clock_in_at.slice(0, 16)}
                        </td>
                        <td className="px-4 py-3 font-mono text-xs tabular-nums">
                          {rec.clock_out_at ? (
                            <span className="text-slate-700 dark:text-slate-300">
                              {rec.clock_out_at.slice(0, 16)}
                            </span>
                          ) : (
                            <span className="text-emerald-700 dark:text-emerald-400 font-medium">
                              {p.shiftOpen}
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-end font-mono text-xs text-slate-600 dark:text-slate-400 tabular-nums">
                          {rec.break_minutes}
                        </td>
                        <td className="px-4 py-3 text-end font-mono text-xs text-slate-900 dark:text-slate-100 tabular-nums">
                          {rec.status === 'closed'
                            ? `${formatDuration(rec.worked_minutes, p.hoursUnit, p.minutesUnit)} (${rec.worked_minutes})`
                            : '—'}
                        </td>
                        <td className="px-4 py-3 text-end font-mono text-xs text-slate-600 dark:text-slate-400 tabular-nums">
                          {formatDZD(rec.minute_rate_cents_snapshot, lang, currency)}
                        </td>
                        <td className="px-4 py-3 text-end font-mono text-xs font-medium text-slate-900 dark:text-slate-100 tabular-nums">
                          {formatDZD(rec.earned_cents, lang, currency)}
                        </td>
                        <td className="px-4 py-3 text-end">
                          <div className="inline-flex items-center gap-1">
                            {rec.status === 'open' && (
                              <button
                                type="button"
                                onClick={() => void handleClockOut(rec.id)}
                                className="rounded-md bg-red-600 px-2 py-1 text-[11px] font-medium text-white hover:bg-red-700"
                              >
                                {p.clockOutBtn}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => openEditShiftModal(rec)}
                              className="p-1.5 text-slate-500 hover:text-slate-900 dark:hover:text-slate-100"
                              title={t.editBtn}
                            >
                              <Edit3 className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteShift(rec)}
                              className="p-1.5 text-slate-400 hover:text-red-600"
                              title={t.deleteBtn}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Tab 3: Absences / Advances / Deductions */}
      {tab === 'adjustments' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <form
            onSubmit={handleCreateAdjustment}
            className="lg:col-span-4 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 p-5 space-y-4"
          >
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              {p.addAdjustment}
            </h3>

            <div className="space-y-3 text-xs">
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  {p.colEmployee}
                </label>
                <select
                  required
                  value={adjForm.user_id}
                  onChange={(e) => setAdjForm((prev) => ({ ...prev, user_id: e.target.value }))}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
                >
                  {(overview?.employees || []).map((emp) => (
                    <option key={emp.user_id} value={emp.user_id}>
                      {emp.full_name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  {p.colType}
                </label>
                <div className="grid grid-cols-3 gap-1.5">
                  {(['advance', 'absence', 'deduction'] as PayrollAdjustmentType[]).map((type) => (
                    <button
                      key={type}
                      type="button"
                      onClick={() => setAdjForm((prev) => ({ ...prev, entry_type: type }))}
                      className={`rounded-md border px-2 py-2 text-[11px] font-medium transition-colors whitespace-nowrap ${
                        adjForm.entry_type === type
                          ? 'border-emerald-600 bg-emerald-50 dark:bg-emerald-900/30 text-emerald-900 dark:text-emerald-200'
                          : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      {getAdjustmentLabel(type)}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  {p.colDate}
                </label>
                <input
                  type="date"
                  required
                  value={adjForm.entry_date}
                  onChange={(e) => setAdjForm((prev) => ({ ...prev, entry_date: e.target.value }))}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 font-mono text-xs text-slate-900 dark:text-slate-100"
                />
              </div>

              {adjForm.entry_type === 'absence' && (
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    {p.colDays}
                  </label>
                  <input
                    type="number"
                    min="0.5"
                    step="0.5"
                    value={adjForm.absence_days}
                    onChange={(e) => setAdjForm((prev) => ({ ...prev, absence_days: e.target.value }))}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 font-mono text-xs text-slate-900 dark:text-slate-100"
                  />
                </div>
              )}

              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  {p.colAmount} ({currency})
                </label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  required={adjForm.entry_type !== 'absence'}
                  value={adjForm.amount_dzd}
                  onChange={(e) => setAdjForm((prev) => ({ ...prev, amount_dzd: e.target.value }))}
                  placeholder="0"
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 font-mono text-xs text-slate-900 dark:text-slate-100"
                />
              </div>

              {adjForm.entry_type === 'advance' && (
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    {p.advanceDeductOption}
                  </label>
                  <select
                    value={adjForm.cash_source}
                    onChange={(e) => setAdjForm((prev) => ({ ...prev, cash_source: e.target.value }))}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
                  >
                    <option value="">{p.noCashSource}</option>
                    {cashBoxes.map((cb) => (
                      <option key={cb.id} value={`box:${cb.id}`}>
                        {cb.name} ({formatDZD(cb.current_balance_cents, lang, currency)})
                      </option>
                    ))}
                    {activeCashSession && (
                      <option value="register">
                        {p.sourceCashRegister} ({formatDZD(activeCashSession.expected_cash_cents, lang, currency)})
                      </option>
                    )}
                  </select>
                </div>
              )}

              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  {p.colNotes}
                </label>
                <input
                  type="text"
                  value={adjForm.notes}
                  onChange={(e) => setAdjForm((prev) => ({ ...prev, notes: e.target.value }))}
                  placeholder={t.placeholders.notes}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={savingAdj}
              className="w-full rounded-lg bg-slate-900 dark:bg-emerald-700 px-4 py-2.5 text-xs font-semibold text-white hover:bg-slate-800 dark:hover:bg-emerald-800 disabled:opacity-50"
            >
              {t.saveBtn}
            </button>
          </form>

          <div className="lg:col-span-8 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 dark:bg-slate-900/50 border-b border-slate-200 dark:border-slate-700 text-xs text-slate-500 dark:text-slate-400">
                  <tr>
                    <th className="px-4 py-3 text-start font-medium">{p.colDate}</th>
                    <th className="px-4 py-3 text-start font-medium">{p.colEmployee}</th>
                    <th className="px-4 py-3 text-start font-medium">{p.colType}</th>
                    <th className="px-4 py-3 text-end font-medium">{p.colDays}</th>
                    <th className="px-4 py-3 text-end font-medium">{p.colAmount}</th>
                    <th className="px-4 py-3 text-start font-medium">{p.colNotes}</th>
                    <th className="px-4 py-3 text-end font-medium">{t.actions}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-700/70">
                  {adjustments.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-10 text-center text-xs text-slate-400">
                        {p.noAdjustments}
                      </td>
                    </tr>
                  ) : (
                    adjustments.map((adj) => (
                      <tr key={adj.id} className="hover:bg-slate-50/80 dark:hover:bg-slate-700/40">
                        <td className="px-4 py-3 font-mono text-xs text-slate-700 dark:text-slate-300 tabular-nums">
                          {adj.entry_date}
                        </td>
                        <td className="px-4 py-3 text-xs font-medium text-slate-900 dark:text-slate-100">
                          {adj.user_name}
                        </td>
                        <td className={`px-4 py-3 text-xs font-medium ${getAdjustmentTone(adj.entry_type)}`}>
                          {getAdjustmentLabel(adj.entry_type)}
                        </td>
                        <td className="px-4 py-3 text-end font-mono text-xs text-slate-600 dark:text-slate-400 tabular-nums">
                          {adj.absence_days > 0 ? `${adj.absence_days} ${p.daysUnit}` : '—'}
                        </td>
                        <td className="px-4 py-3 text-end font-mono text-xs font-medium text-slate-900 dark:text-slate-100 tabular-nums">
                          {adj.amount_cents > 0 ? formatDZD(adj.amount_cents, lang, currency) : '—'}
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-600 dark:text-slate-400">
                          <div>{adj.notes || '—'}</div>
                          {adj.expense_id && (
                            <div className="font-mono text-[10px] text-slate-500">
                              {p.expenseRef}
                              {adj.expense_id}
                              {adj.cash_box_name ? ` · ${adj.cash_box_name}` : ''}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 text-end">
                          <button
                            type="button"
                            onClick={() => handleDeleteAdjustment(adj)}
                            className={`p-1.5 ${
                              adj.expense_id
                                ? 'text-slate-300 dark:text-slate-600 cursor-not-allowed'
                                : 'text-slate-400 hover:text-red-600'
                            }`}
                            title={adj.expense_id ? p.cannotDeletePaidAdvance : t.deleteBtn}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Tab 4: Payments History */}
      {tab === 'payments' && (
        <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 dark:bg-slate-900/50 border-b border-slate-200 dark:border-slate-700 text-xs text-slate-500 dark:text-slate-400">
                <tr>
                  <th className="px-4 py-3 text-start font-medium">{p.colDate}</th>
                  <th className="px-4 py-3 text-start font-medium">{p.colEmployee}</th>
                  <th className="px-4 py-3 text-start font-medium">{p.periodMonth}</th>
                  <th className="px-4 py-3 text-start font-medium">{p.colType}</th>
                  <th className="px-4 py-3 text-start font-medium">{p.colSource}</th>
                  <th className="px-4 py-3 text-start font-medium">{p.colRecordedBy}</th>
                  <th className="px-4 py-3 text-end font-medium">{p.colAmount}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-700/70">
                {payments.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-10 text-center text-xs text-slate-400">
                      {p.noPayments}
                    </td>
                  </tr>
                ) : (
                  payments.map((pay) => (
                    <tr key={pay.id} className="hover:bg-slate-50/80 dark:hover:bg-slate-700/40">
                      <td className="px-4 py-3 font-mono text-xs text-slate-700 dark:text-slate-300 tabular-nums">
                        {pay.payment_date}
                      </td>
                      <td className="px-4 py-3 text-xs font-medium text-slate-900 dark:text-slate-100">
                        {pay.user_name_snapshot}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-600 dark:text-slate-400 tabular-nums">
                        {pay.period_month}
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-700 dark:text-slate-300">
                        {pay.payment_kind === 'full' ? p.kindFull : p.kindPartial}
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-700 dark:text-slate-300">
                        {pay.payment_source === 'cash_box'
                          ? pay.cash_box_name_snapshot || p.sourceCashBox
                          : p.sourceCashRegister}
                        {pay.expense_id ? (
                          <span className="ms-1.5 font-mono text-[11px] text-slate-500">
                            · {p.expenseRef}
                            {pay.expense_id}
                          </span>
                        ) : null}
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-600 dark:text-slate-400">
                        {pay.paid_by_name_snapshot}
                        {pay.notes ? <div className="text-[11px] text-slate-500">{pay.notes}</div> : null}
                      </td>
                      <td className="px-4 py-3 text-end font-mono text-xs font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums">
                        {formatDZD(pay.amount_cents, lang, currency)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Tab 5: Detailed Printable Monthly Report */}
      {tab === 'reports' && (
        <div className="space-y-5">
          <div className="no-print flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 p-4">
            <div className="flex flex-wrap items-center gap-3">
              <select
                value={reportUserId}
                onChange={(e) => setReportUserId(e.target.value)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
              >
                <option value="">{p.selectEmployeePrompt}</option>
                {(overview?.employees || []).map((emp) => (
                  <option key={emp.user_id} value={emp.user_id}>
                    {emp.full_name} ({t.roles[emp.role]})
                  </option>
                ))}
              </select>
            </div>
            <button
              type="button"
              disabled={!report}
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 dark:bg-emerald-700 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap"
            >
              <Printer className="h-3.5 w-3.5" />
              <span>{p.printReport}</span>
            </button>
          </div>

          {reportLoading ? (
            <div className="py-12 text-center text-xs text-slate-400">{t.loading}</div>
          ) : !report ? (
            <div className="py-12 text-center text-xs text-slate-400">{p.selectEmployeePrompt}</div>
          ) : (
            <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 p-6 space-y-6">
              <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 dark:border-slate-700 pb-4">
                <div>
                  <h3 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
                    {p.reportTitle}
                  </h3>
                  <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                    {settings?.store_name || 'OmniPOS'} · {report.period_month}
                  </div>
                </div>
                <div className="text-end text-xs">
                  <div className="font-semibold text-slate-900 dark:text-slate-100 text-sm">
                    {report.summary.full_name}
                  </div>
                  <div className="text-slate-500 dark:text-slate-400">
                    {t.roles[report.summary.role]}
                    {report.summary.job_title ? ` · ${report.summary.job_title}` : ''}
                  </div>
                  <div className="text-slate-500 dark:text-slate-400">
                    {report.summary.pay_mode === 'per_minute' ? p.modePerMinute : p.modeMonthlyFixed}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4 text-xs border-b border-slate-200 dark:border-slate-700 pb-5">
                <div>
                  <div className="text-slate-500 dark:text-slate-400">{p.colWorked}</div>
                  <div className="mt-1 font-mono font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                    {formatDuration(report.summary.worked_minutes, p.hoursUnit, p.minutesUnit)}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500 dark:text-slate-400">{p.colBase}</div>
                  <div className="mt-1 font-mono font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                    {formatDZD(report.summary.base_earned_cents, lang, currency)}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500 dark:text-slate-400">{p.colAbsences} / {p.colDeductions}</div>
                  <div className="mt-1 font-mono font-semibold text-red-600 dark:text-red-400 tabular-nums">
                    -{formatDZD(report.summary.absence_deductions_cents + report.summary.deductions_cents, lang, currency)}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500 dark:text-slate-400">{p.colAdvances}</div>
                  <div className="mt-1 font-mono font-semibold text-amber-700 dark:text-amber-400 tabular-nums">
                    -{formatDZD(report.summary.advances_cents, lang, currency)}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500 dark:text-slate-400">{p.colPaid}</div>
                  <div className="mt-1 font-mono font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums">
                    {formatDZD(report.summary.paid_cents, lang, currency)}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500 dark:text-slate-400">{p.colRemaining}</div>
                  <div className="mt-1 font-mono text-sm font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                    {formatDZD(report.summary.remaining_due_cents, lang, currency)}
                  </div>
                </div>
              </div>

              {/* Attendance section */}
              <div>
                <h4 className="text-xs font-semibold text-slate-900 dark:text-slate-100 mb-2">
                  {p.reportAttendanceSection}
                </h4>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead className="border-b border-slate-200 dark:border-slate-700 text-slate-500">
                      <tr>
                        <th className="py-2 text-start font-medium">{p.colDate}</th>
                        <th className="py-2 text-start font-medium">{p.colClockIn}</th>
                        <th className="py-2 text-start font-medium">{p.colClockOut}</th>
                        <th className="py-2 text-end font-medium">{p.colWorked}</th>
                        <th className="py-2 text-end font-medium">{p.colEarned}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-700/60">
                      {report.attendance.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="py-4 text-center text-slate-400">
                            {p.noAttendance}
                          </td>
                        </tr>
                      ) : (
                        report.attendance.map((a) => (
                          <tr key={a.id}>
                            <td className="py-2 font-mono tabular-nums">{a.work_date}</td>
                            <td className="py-2 font-mono tabular-nums">{a.clock_in_at.slice(11, 16)}</td>
                            <td className="py-2 font-mono tabular-nums">
                              {a.clock_out_at ? a.clock_out_at.slice(11, 16) : p.shiftOpen}
                            </td>
                            <td className="py-2 text-end font-mono tabular-nums">
                              {formatDuration(a.worked_minutes, p.hoursUnit, p.minutesUnit)}
                            </td>
                            <td className="py-2 text-end font-mono tabular-nums">
                              {formatDZD(a.earned_cents, lang, currency)}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Adjustments section */}
              <div>
                <h4 className="text-xs font-semibold text-slate-900 dark:text-slate-100 mb-2">
                  {p.reportAdjustmentsSection}
                </h4>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead className="border-b border-slate-200 dark:border-slate-700 text-slate-500">
                      <tr>
                        <th className="py-2 text-start font-medium">{p.colDate}</th>
                        <th className="py-2 text-start font-medium">{p.colType}</th>
                        <th className="py-2 text-end font-medium">{p.colDays}</th>
                        <th className="py-2 text-end font-medium">{p.colAmount}</th>
                        <th className="py-2 text-start font-medium ps-3">{p.colNotes}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-700/60">
                      {report.adjustments.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="py-4 text-center text-slate-400">
                            {p.noAdjustments}
                          </td>
                        </tr>
                      ) : (
                        report.adjustments.map((adj) => (
                          <tr key={adj.id}>
                            <td className="py-2 font-mono tabular-nums">{adj.entry_date}</td>
                            <td className={`py-2 font-medium ${getAdjustmentTone(adj.entry_type)}`}>
                              {getAdjustmentLabel(adj.entry_type)}
                            </td>
                            <td className="py-2 text-end font-mono tabular-nums">
                              {adj.absence_days > 0 ? `${adj.absence_days} ${p.daysUnit}` : '—'}
                            </td>
                            <td className="py-2 text-end font-mono tabular-nums">
                              {formatDZD(adj.amount_cents, lang, currency)}
                            </td>
                            <td className="py-2 ps-3 text-slate-500">{adj.notes || '—'}</td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Payments section */}
              <div>
                <h4 className="text-xs font-semibold text-slate-900 dark:text-slate-100 mb-2">
                  {p.reportPaymentsSection}
                </h4>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead className="border-b border-slate-200 dark:border-slate-700 text-slate-500">
                      <tr>
                        <th className="py-2 text-start font-medium">{p.colDate}</th>
                        <th className="py-2 text-start font-medium">{p.colType}</th>
                        <th className="py-2 text-start font-medium">{p.colSource}</th>
                        <th className="py-2 text-end font-medium">{p.colAmount}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-700/60">
                      {report.payments.length === 0 ? (
                        <tr>
                          <td colSpan={4} className="py-4 text-center text-slate-400">
                            {p.noPayments}
                          </td>
                        </tr>
                      ) : (
                        report.payments.map((pay) => (
                          <tr key={pay.id}>
                            <td className="py-2 font-mono tabular-nums">{pay.payment_date}</td>
                            <td className="py-2">
                              {pay.payment_kind === 'full' ? p.kindFull : p.kindPartial}
                            </td>
                            <td className="py-2">
                              {pay.payment_source === 'cash_box'
                                ? pay.cash_box_name_snapshot || p.sourceCashBox
                                : p.sourceCashRegister}
                            </td>
                            <td className="py-2 text-end font-mono font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums">
                              {formatDZD(pay.amount_cents, lang, currency)}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="text-[11px] text-slate-400 pt-2 border-t border-slate-100 dark:border-slate-700/70 font-mono">
                {formatDateTime(new Date().toISOString(), lang)}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Tab 6: Payroll Settings */}
      {tab === 'settings' && (
        <form
          onSubmit={handleSaveSettings}
          className="max-w-xl rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 p-6 space-y-5"
        >
          <div>
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              {p.settingsTitle}
            </h3>
          </div>

          <div className="space-y-4 text-xs">
            <div>
              <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                {p.globalRateLabel}
              </label>
              <input
                type="number"
                min="0"
                step="0.01"
                value={globalMinuteRateInput}
                onChange={(e) => setGlobalMinuteRateInput(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 font-mono text-sm text-slate-900 dark:text-slate-100"
              />
              <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                {p.globalRateHint}
              </p>
            </div>

            <div>
              <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                {p.workHoursPerDayLabel}
              </label>
              <input
                type="number"
                min="1"
                max="24"
                step="0.5"
                value={workHoursInput}
                onChange={(e) => setWorkHoursInput(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 font-mono text-sm text-slate-900 dark:text-slate-100"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={savingSettings}
            className="rounded-lg bg-slate-900 dark:bg-emerald-700 px-5 py-2.5 text-xs font-semibold text-white hover:bg-slate-800 dark:hover:bg-emerald-800 disabled:opacity-50"
          >
            {t.saveBtn}
          </button>
        </form>
      )}

      {/* Modal: Configure Employee Salary Profile */}
      {configEmployee && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 overflow-y-auto">
          <form
            onSubmit={handleSaveProfile}
            className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 p-6 space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-700 pb-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  {p.configTitle}
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {configEmployee.full_name} · {t.roles[configEmployee.role]}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setConfigEmployee(null)}
                className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  {p.colMode}
                </label>
                <div className="grid grid-cols-2 gap-2">
                  {(['monthly_fixed', 'per_minute'] as PayrollPayMode[]).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => setProfileForm((prev) => ({ ...prev, pay_mode: mode }))}
                      className={`rounded-lg border px-3 py-2 text-xs font-medium ${
                        profileForm.pay_mode === mode
                          ? 'border-emerald-600 bg-emerald-50 dark:bg-emerald-900/30 text-emerald-900 dark:text-emerald-200'
                          : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      {mode === 'per_minute' ? p.modePerMinute : p.modeMonthlyFixed}
                    </button>
                  ))}
                </div>
              </div>

              {profileForm.pay_mode === 'monthly_fixed' ? (
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    {p.monthlySalaryLabel}
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={profileForm.monthly_salary_dzd}
                    onChange={(e) =>
                      setProfileForm((prev) => ({ ...prev, monthly_salary_dzd: e.target.value }))
                    }
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 font-mono text-sm text-slate-900 dark:text-slate-100"
                  />
                </div>
              ) : (
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    {p.minuteRateOverrideLabel}
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={profileForm.minute_rate_dzd}
                    onChange={(e) =>
                      setProfileForm((prev) => ({ ...prev, minute_rate_dzd: e.target.value }))
                    }
                    placeholder={centsToInputString(overview?.settings.payroll_default_minute_rate_cents || 0)}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 font-mono text-sm text-slate-900 dark:text-slate-100"
                  />
                  <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                    {p.minuteRateOverrideHint}
                  </p>
                </div>
              )}

              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  {p.jobTitle}
                </label>
                <input
                  type="text"
                  value={profileForm.job_title}
                  onChange={(e) => setProfileForm((prev) => ({ ...prev, job_title: e.target.value }))}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
                />
              </div>

              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  {p.colNotes}
                </label>
                <input
                  type="text"
                  value={profileForm.notes}
                  onChange={(e) => setProfileForm((prev) => ({ ...prev, notes: e.target.value }))}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setConfigEmployee(null)}
                className="rounded-lg border border-slate-200 dark:border-slate-600 px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-200"
              >
                {t.cancelBtn}
              </button>
              <button
                type="submit"
                disabled={savingProfile}
                className="rounded-lg bg-slate-900 dark:bg-emerald-700 px-4 py-2 text-xs font-semibold text-white disabled:opacity-50"
              >
                {t.saveBtn}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal: Pay Salary */}
      {payEmployee && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 overflow-y-auto">
          <form
            onSubmit={handleRecordPayment}
            className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 p-6 space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-700 pb-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  {p.paymentModalTitle}
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {payEmployee.full_name} · {periodMonth}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPayEmployee(null)}
                className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex items-center justify-between text-xs border-b border-slate-100 dark:border-slate-700 pb-3">
              <span className="text-slate-500 dark:text-slate-400">{p.colRemaining}</span>
              <span className="font-mono text-sm font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                {formatDZD(payEmployee.remaining_due_cents, lang, currency)}
              </span>
            </div>

            <div className="space-y-3 text-xs">
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="font-medium text-slate-700 dark:text-slate-300">
                    {p.paymentAmountLabel}
                  </label>
                  {payEmployee.remaining_due_cents > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        setPayForm((prev) => ({
                          ...prev,
                          amount_dzd: centsToInputString(payEmployee.remaining_due_cents),
                          payment_kind: 'full',
                        }))
                      }
                      className="text-[11px] font-medium text-emerald-700 dark:text-emerald-400 hover:underline"
                    >
                      {p.fillRemaining}
                    </button>
                  )}
                </div>
                <input
                  type="number"
                  min="0.01"
                  step="0.01"
                  required
                  value={payForm.amount_dzd}
                  onChange={(e) => setPayForm((prev) => ({ ...prev, amount_dzd: e.target.value }))}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 font-mono text-sm text-slate-900 dark:text-slate-100"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                {(['full', 'partial'] as PayrollPaymentKind[]).map((kind) => (
                  <button
                    key={kind}
                    type="button"
                    onClick={() => setPayForm((prev) => ({ ...prev, payment_kind: kind }))}
                    className={`rounded-lg border px-3 py-2 text-xs font-medium ${
                      payForm.payment_kind === kind
                        ? 'border-emerald-600 bg-emerald-50 dark:bg-emerald-900/30 text-emerald-900 dark:text-emerald-200'
                        : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    {kind === 'full' ? p.kindFull : p.kindPartial}
                  </button>
                ))}
              </div>

              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  {p.paymentSourceLabel}
                </label>
                <select
                  value={payForm.payment_source}
                  onChange={(e) =>
                    setPayForm((prev) => ({
                      ...prev,
                      payment_source: e.target.value as PayrollPaymentSource,
                    }))
                  }
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
                >
                  <option value="cash_box">{p.sourceCashBox}</option>
                  <option value="cash_register">{p.sourceCashRegister}</option>
                </select>
              </div>

              {payForm.payment_source === 'cash_box' && (
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    {p.selectCashBox}
                  </label>
                  <select
                    required
                    value={payForm.cash_box_id}
                    onChange={(e) => setPayForm((prev) => ({ ...prev, cash_box_id: e.target.value }))}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
                  >
                    <option value="">{p.selectCashBox}</option>
                    {cashBoxes.map((cb) => (
                      <option key={cb.id} value={cb.id}>
                        {cb.name} ({formatDZD(cb.current_balance_cents, lang, currency)})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  {p.paymentDateLabel}
                </label>
                <input
                  type="date"
                  required
                  value={payForm.payment_date}
                  onChange={(e) => setPayForm((prev) => ({ ...prev, payment_date: e.target.value }))}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 font-mono text-xs text-slate-900 dark:text-slate-100"
                />
              </div>

              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  {p.colNotes}
                </label>
                <input
                  type="text"
                  value={payForm.notes}
                  onChange={(e) => setPayForm((prev) => ({ ...prev, notes: e.target.value }))}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
                />
              </div>

              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                {p.paymentExpenseNotice}
              </p>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setPayEmployee(null)}
                className="rounded-lg border border-slate-200 dark:border-slate-600 px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-200"
              >
                {t.cancelBtn}
              </button>
              <button
                type="submit"
                disabled={savingPayment}
                className="rounded-lg bg-emerald-700 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
              >
                {p.paySalary}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal: Manual Attendance Add / Edit */}
      {showShiftModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 overflow-y-auto">
          <form
            onSubmit={handleSaveShift}
            className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 p-6 space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-700 pb-3">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                {editingShift ? p.editShift : p.addManualShift}
              </h3>
              <button
                type="button"
                onClick={() => setShowShiftModal(false)}
                className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              {!editingShift && (
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    {p.colEmployee}
                  </label>
                  <select
                    required
                    value={shiftForm.user_id}
                    onChange={(e) => setShiftForm((prev) => ({ ...prev, user_id: e.target.value }))}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
                  >
                    {(overview?.employees || []).map((emp) => (
                      <option key={emp.user_id} value={emp.user_id}>
                        {emp.full_name}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  {p.colDate}
                </label>
                <input
                  type="date"
                  required
                  value={shiftForm.work_date}
                  onChange={(e) => setShiftForm((prev) => ({ ...prev, work_date: e.target.value }))}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 font-mono text-xs text-slate-900 dark:text-slate-100"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    {p.colClockIn}
                  </label>
                  <input
                    type="datetime-local"
                    required
                    value={shiftForm.clock_in_at}
                    onChange={(e) => setShiftForm((prev) => ({ ...prev, clock_in_at: e.target.value }))}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-mono text-xs text-slate-900 dark:text-slate-100"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    {p.colClockOut}
                  </label>
                  <input
                    type="datetime-local"
                    required={!editingShift}
                    value={shiftForm.clock_out_at}
                    onChange={(e) => setShiftForm((prev) => ({ ...prev, clock_out_at: e.target.value }))}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-mono text-xs text-slate-900 dark:text-slate-100"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    {p.colBreak}
                  </label>
                  <input
                    type="number"
                    min="0"
                    value={shiftForm.break_minutes}
                    onChange={(e) => setShiftForm((prev) => ({ ...prev, break_minutes: e.target.value }))}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 font-mono text-xs text-slate-900 dark:text-slate-100"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    {p.colRateMin} ({currency})
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={shiftForm.minute_rate_dzd}
                    onChange={(e) => setShiftForm((prev) => ({ ...prev, minute_rate_dzd: e.target.value }))}
                    placeholder={centsToInputString(overview?.settings.payroll_default_minute_rate_cents || 0)}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 font-mono text-xs text-slate-900 dark:text-slate-100"
                  />
                </div>
              </div>

              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  {p.colNotes}
                </label>
                <input
                  type="text"
                  value={shiftForm.notes}
                  onChange={(e) => setShiftForm((prev) => ({ ...prev, notes: e.target.value }))}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowShiftModal(false)}
                className="rounded-lg border border-slate-200 dark:border-slate-600 px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-200"
              >
                {t.cancelBtn}
              </button>
              <button
                type="submit"
                disabled={savingShift}
                className="rounded-lg bg-slate-900 dark:bg-emerald-700 px-4 py-2 text-xs font-semibold text-white disabled:opacity-50"
              >
                {t.saveBtn}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
