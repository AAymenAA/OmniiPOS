import React, { useCallback, useEffect, useState } from 'react';
import { Plus, X } from 'lucide-react';
import { NumericKeypadInput } from '../components/NumericKeypad';
import { useApp } from '../context/AppContext';
import { apiRequest } from '../services/api';
import type { Expense, ExpenseCategory, Supplier } from '../types/omnipos';
import {
  formatDZD,
  inputToCents,
  todayDateInput,
} from '../utils/format';
import { validateNumericInput, validateRequiredText } from '../utils/formValidation';

export const ExpensesPage: React.FC = () => {
  const { lang, t, settings, hasPerm, refreshActiveSession, notify } = useApp();
  const currency = settings?.currency || 'DZD';
  const canManage = hasPerm('expenses.manage');

  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [catFilter, setCatFilter] = useState('all');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [showModal, setShowModal] = useState(false);

  const [form, setForm] = useState({
    category: 'rent' as ExpenseCategory,
    amount: '',
    description: '',
    expense_date: todayDateInput(),
    deduct_from_cash_register: true,
    supplier_id: '',
  });

  const loadData = useCallback(async () => {
    try {
      const qs = new URLSearchParams();
      if (startDate) qs.set('startDate', startDate);
      if (endDate) qs.set('endDate', endDate);
      if (catFilter !== 'all') qs.set('category', catFilter);

      const [expList, supList] = await Promise.all([
        apiRequest<Expense[]>(`/expenses?${qs.toString()}`),
        apiRequest<Supplier[]>('/suppliers').catch(() => [] as Supplier[]),
      ]);
      setExpenses(expList);
      setSuppliers(supList);
      if (supList.length > 0 && !form.supplier_id) {
        setForm((prev) => ({ ...prev, supplier_id: String(supList[0].id) }));
      }
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to load expenses');
    }
  }, [catFilter, endDate, form.supplier_id, notify, startDate]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const submitExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    const amtErr = validateNumericInput(form.amount, t.exp.amount, t, {
      required: true,
      min: 0,
      strictPositive: true,
    });
    if (amtErr) {
      notify('error', amtErr);
      return;
    }
    const descErr = validateRequiredText(form.description, t.exp.description, t);
    if (descErr) {
      notify('error', descErr);
      return;
    }
    if (!form.expense_date) {
      notify('error', `${t.validation.requiredField}: ${t.date}`);
      return;
    }
    const amountCents = inputToCents(form.amount);
    try {
      await apiRequest('/expenses', {
        method: 'POST',
        body: JSON.stringify({
          category: form.category,
          amount_cents: amountCents,
          description: form.description.trim(),
          expense_date: form.expense_date,
          deduct_from_cash_register: form.deduct_from_cash_register,
          supplier_id: form.category === 'supplier_payment' && form.supplier_id ? Number(form.supplier_id) : undefined,
        }),
      });
      setShowModal(false);
      setForm({
        category: 'rent',
        amount: '',
        description: '',
        expense_date: todayDateInput(),
        deduct_from_cash_register: true,
        supplier_id: suppliers[0] ? String(suppliers[0].id) : '',
      });
      notify('success', t.saveBtn);
      await Promise.all([loadData(), refreshActiveSession()]);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to save expense');
    }
  };

  const totalGeneralCents = expenses
    .filter((e) => !e.supplier_payment_id)
    .reduce((s, e) => s + e.amount_cents, 0);

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-slate-200 bg-white p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <select
            value={catFilter}
            onChange={(e) => setCatFilter(e.target.value)}
            className="rounded-lg border border-slate-200 px-3 py-2 bg-white text-xs"
          >
            <option value="all">{t.all}</option>
            {Object.entries(t.exp.categories).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>

          <input
            type="date"
            value={startDate}
            onChange={(e) => setStartDate(e.target.value)}
            className="rounded-lg border border-slate-200 px-2.5 py-1.5 font-mono text-xs"
          />
          <input
            type="date"
            value={endDate}
            onChange={(e) => setEndDate(e.target.value)}
            className="rounded-lg border border-slate-200 px-2.5 py-1.5 font-mono text-xs"
          />

          <div className="ms-2 text-slate-600 tabular-nums">
            {t.total}:{' '}
            <span className="font-mono font-bold text-slate-900">
              {formatDZD(totalGeneralCents, lang, currency)}
            </span>
          </div>
        </div>

        {canManage && (
          <button
            type="button"
            onClick={() => setShowModal(true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800"
          >
            <Plus className="h-4 w-4" />
            <span>{t.exp.newExpense}</span>
          </button>
        )}
      </div>

      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-500">
              <tr>
                <th className="px-4 py-3 text-start font-medium">{t.date}</th>
                <th className="px-4 py-3 text-start font-medium">{t.exp.category}</th>
                <th className="px-4 py-3 text-start font-medium">{t.exp.description}</th>
                <th className="px-4 py-3 text-start font-medium">{t.inv.operator}</th>
                <th className="px-4 py-3 text-end font-medium">{t.exp.amount}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {expenses.map((ex) => (
                <tr key={ex.id} className="hover:bg-slate-50">
                  <td className="px-4 py-3 font-mono text-xs text-slate-600">{ex.expense_date}</td>
                  <td className="px-4 py-3 text-xs font-medium text-slate-800">
                    {t.exp.categories[ex.category]}
                  </td>
                  <td className="px-4 py-3 text-slate-700">{ex.description}</td>
                  <td className="px-4 py-3 text-xs text-slate-600">{ex.user_name}</td>
                  <td className="px-4 py-3 text-end font-mono font-semibold text-red-600 tabular-nums">
                    {formatDZD(ex.amount_cents, lang, currency)}
                  </td>
                </tr>
              ))}
              {expenses.length === 0 && (
                <tr>
                  <td colSpan={5} className="py-10 text-center text-xs text-slate-400">
                    {t.noData}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {showModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form
            noValidate
            onSubmit={submitExpense}
            className="w-full max-w-md rounded-xl border border-slate-200 bg-white shadow-xl overflow-hidden"
          >
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
              <h3 className="text-sm font-semibold text-slate-900">{t.exp.newExpense}</h3>
              <button type="button" onClick={() => setShowModal(false)}>
                <X className="h-4 w-4 text-slate-500" />
              </button>
            </div>

            <div className="p-5 space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  {t.exp.category}
                </label>
                <select
                  value={form.category}
                  onChange={(e) =>
                    setForm({ ...form, category: e.target.value as ExpenseCategory })
                  }
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm bg-white"
                >
                  {Object.entries(t.exp.categories).map(([key, label]) => (
                    <option key={key} value={key}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>

              {form.category === 'supplier_payment' && suppliers.length > 0 && (
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    {t.exp.selectSupplier}
                  </label>
                  <select
                    value={form.supplier_id}
                    onChange={(e) => setForm({ ...form, supplier_id: e.target.value })}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm bg-white"
                  >
                    {suppliers.map((s) => (
                      <option key={s.id} value={String(s.id)}>
                        {s.name} ({formatDZD(s.current_balance_cents, lang, currency)})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  {t.exp.amount}
                </label>
                <NumericKeypadInput
                  allowDecimal={false}
                  required
                  value={form.amount}
                  onChangeValue={(val) => setForm({ ...form, amount: val })}
                  placeholder={t.placeholders.amount}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  {t.exp.description}
                </label>
                <input
                  type="text"
                  required
                  value={form.description}
                  onChange={(e) => setForm({ ...form, description: e.target.value })}
                  placeholder={t.placeholders.expenseDesc}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">{t.date}</label>
                <input
                  type="date"
                  required
                  value={form.expense_date}
                  onChange={(e) => setForm({ ...form, expense_date: e.target.value })}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm"
                />
              </div>

              <label className="flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer pt-1">
                <input
                  type="checkbox"
                  checked={form.deduct_from_cash_register}
                  onChange={(e) =>
                    setForm({ ...form, deduct_from_cash_register: e.target.checked })
                  }
                  className="rounded border-slate-300 text-emerald-600"
                />
                <span>{t.exp.deductCash}</span>
              </label>
            </div>

            <div className="border-t border-slate-200 px-5 py-3.5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowModal(false)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium"
              >
                {t.cancelBtn}
              </button>
              <button
                type="submit"
                className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white"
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
