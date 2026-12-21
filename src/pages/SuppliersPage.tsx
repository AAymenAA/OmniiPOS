import React, { useCallback, useEffect, useState } from 'react';
import { Banknote, FileText, Plus, X } from 'lucide-react';
import { NumericKeypadInput } from '../components/NumericKeypad';
import { useApp } from '../context/AppContext';
import { apiRequest } from '../services/api';
import type { CashBox, PurchaseInvoice, Supplier, SupplierPayment } from '../types/omnipos';
import {
  formatDZD,
  inputToCents,
  todayDateInput,
} from '../utils/format';
import { validateNumericInput, validateRequiredText } from '../utils/formValidation';

export const SuppliersPage: React.FC = () => {
  const { lang, t, settings, hasPerm, refreshActiveSession, notify } = useApp();
  const currency = settings?.currency || 'DZD';
  const canManage = hasPerm('suppliers.manage');

  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [activeCashBoxes, setActiveCashBoxes] = useState<CashBox[]>([]);
  const [showSupplierModal, setShowSupplierModal] = useState(false);
  const [showPaymentModal, setShowPaymentModal] = useState<Supplier | null>(null);
  const [statement, setStatement] = useState<{
    supplier: Supplier;
    invoices: PurchaseInvoice[];
    payments: SupplierPayment[];
  } | null>(null);

  const [supForm, setSupForm] = useState({
    name: '',
    phone: '',
    address: '',
    email: '',
    notes: '',
    opening_balance: '',
  });

  const [payForm, setPayForm] = useState({
    amount: '',
    payment_date: todayDateInput(),
    payment_source: 'register' as 'register' | 'cashBox' | 'none',
    cash_box_id: '',
    notes: '',
  });

  const loadSuppliers = useCallback(async () => {
    try {
      const [list, boxList] = await Promise.all([
        apiRequest<Supplier[]>('/suppliers'),
        apiRequest<CashBox[]>('/cash-boxes/active').catch(() => [] as CashBox[]),
      ]);
      setSuppliers(list);
      setActiveCashBoxes(boxList);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to load suppliers');
    }
  }, [notify]);

  useEffect(() => {
    loadSuppliers();
  }, [loadSuppliers]);

  const submitSupplier = async (e: React.FormEvent) => {
    e.preventDefault();
    const nameErr = validateRequiredText(supForm.name, t.sup.name, t);
    if (nameErr) {
      notify('error', nameErr);
      return;
    }
    const balErr = validateNumericInput(supForm.opening_balance, t.sup.openingBalance, t, {
      required: false,
    });
    if (balErr) {
      notify('error', balErr);
      return;
    }
    try {
      await apiRequest('/suppliers', {
        method: 'POST',
        body: JSON.stringify({
          name: supForm.name.trim(),
          phone: supForm.phone.trim(),
          address: supForm.address.trim(),
          email: supForm.email.trim(),
          notes: supForm.notes,
          opening_balance_cents: inputToCents(supForm.opening_balance),
        }),
      });
      setShowSupplierModal(false);
      setSupForm({ name: '', phone: '', address: '', email: '', notes: '', opening_balance: '' });
      notify('success', t.saveBtn);
      loadSuppliers();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to create supplier');
    }
  };

  const submitPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!showPaymentModal) return;
    const amtErr = validateNumericInput(payForm.amount, t.sup.paymentAmount, t, {
      required: true,
      min: 0,
      strictPositive: true,
    });
    if (amtErr) {
      notify('error', amtErr);
      return;
    }
    if (!payForm.payment_date) {
      notify('error', `${t.validation.requiredField}: ${t.date}`);
      return;
    }
    if (payForm.payment_source === 'cashBox' && !payForm.cash_box_id) {
      notify('error', t.cash.selectCashBox);
      return;
    }
    const amountCents = inputToCents(payForm.amount);
    try {
      await apiRequest(`/suppliers/${showPaymentModal.id}/payments`, {
        method: 'POST',
        body: JSON.stringify({
          amount_cents: amountCents,
          payment_date: payForm.payment_date,
          pay_from_cash_register: payForm.payment_source === 'register',
          cash_box_id:
            payForm.payment_source === 'cashBox' && payForm.cash_box_id
              ? Number(payForm.cash_box_id)
              : null,
          notes: payForm.notes,
        }),
      });
      setShowPaymentModal(null);
      notify('success', t.saveBtn);
      await Promise.all([loadSuppliers(), refreshActiveSession()]);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Payment failed');
    }
  };

  const openStatement = async (id: number) => {
    try {
      const data = await apiRequest<{
        supplier: Supplier;
        invoices: PurchaseInvoice[];
        payments: SupplierPayment[];
      }>(`/suppliers/${id}/statement`);
      setStatement(data);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to load statement');
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div className="text-sm text-slate-600 tabular-nums">
          {t.sup.outstandingDebt}:{' '}
          <span className="font-mono font-bold text-slate-900">
            {formatDZD(
              suppliers.reduce((s, x) => s + x.current_balance_cents, 0),
              lang,
              currency
            )}
          </span>
        </div>

        {canManage && (
          <button
            type="button"
            onClick={() => {
              setSupForm({
                name: '',
                phone: '',
                address: '',
                email: '',
                notes: '',
                opening_balance: '',
              });
              setShowSupplierModal(true);
            }}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700"
          >
            <Plus className="h-4 w-4" />
            <span>{t.sup.newSupplier}</span>
          </button>
        )}
      </div>

      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-500">
              <tr>
                <th className="px-4 py-3 text-start font-medium">{t.sup.name}</th>
                <th className="px-4 py-3 text-start font-medium">{t.sup.phone}</th>
                <th className="px-4 py-3 text-start font-medium">{t.sup.address}</th>
                <th className="px-4 py-3 text-end font-medium">{t.sup.outstandingDebt}</th>
                <th className="px-4 py-3 text-end font-medium">{t.actions}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {suppliers.map((s) => (
                <tr key={s.id} className="hover:bg-slate-50">
                  <td className="px-4 py-3 font-medium text-slate-900">{s.name}</td>
                  <td className="px-4 py-3 font-mono text-xs text-slate-600">{s.phone || '—'}</td>
                  <td className="px-4 py-3 text-xs text-slate-600">{s.address || '—'}</td>
                  <td className="px-4 py-3 text-end font-mono font-semibold tabular-nums">
                    <span className={s.current_balance_cents > 0 ? 'text-red-600' : 'text-emerald-700'}>
                      {formatDZD(s.current_balance_cents, lang, currency)}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-end space-x-2">
                    <button
                      type="button"
                      onClick={() => openStatement(s.id)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
                    >
                      <FileText className="h-3.5 w-3.5" />
                      <span>{t.sup.statement}</span>
                    </button>
                    {canManage && (
                      <button
                        type="button"
                        onClick={() => {
                          setPayForm({
                            amount: '',
                            payment_date: todayDateInput(),
                            payment_source: 'register',
                            cash_box_id: activeCashBoxes[0] ? String(activeCashBoxes[0].id) : '',
                            notes: '',
                          });
                          setShowPaymentModal(s);
                        }}
                        className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-2.5 py-1 text-xs font-medium text-white hover:bg-slate-800"
                      >
                        <Banknote className="h-3.5 w-3.5" />
                        <span>{t.sup.recordPayment}</span>
                      </button>
                    )}
                  </td>
                </tr>
              ))}
              {suppliers.length === 0 && (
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

      {/* Add Supplier Modal */}
      {showSupplierModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form
            noValidate
            onSubmit={submitSupplier}
            className="w-full max-w-md rounded-xl border border-slate-200 bg-white shadow-xl overflow-hidden"
          >
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
              <h3 className="text-sm font-semibold text-slate-900">{t.sup.newSupplier}</h3>
              <button type="button" onClick={() => setShowSupplierModal(false)}>
                <X className="h-4 w-4 text-slate-500" />
              </button>
            </div>
            <div className="p-5 space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">{t.sup.name}</label>
                <input
                  type="text"
                  required
                  value={supForm.name}
                  onChange={(e) => setSupForm({ ...supForm, name: e.target.value })}
                  placeholder={t.placeholders.supplierName}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">{t.sup.phone}</label>
                <input
                  type="text"
                  value={supForm.phone}
                  onChange={(e) => setSupForm({ ...supForm, phone: e.target.value })}
                  placeholder={t.placeholders.phone}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">{t.sup.address}</label>
                <input
                  type="text"
                  value={supForm.address}
                  onChange={(e) => setSupForm({ ...supForm, address: e.target.value })}
                  placeholder={t.placeholders.address}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  {t.sup.openingBalance}
                </label>
                <NumericKeypadInput
                  allowDecimal={true}
                  allowNegative
                  value={supForm.opening_balance}
                  onChangeValue={(val) => setSupForm({ ...supForm, opening_balance: val })}
                  placeholder={t.placeholders.openingBalance}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm"
                />
              </div>
            </div>
            <div className="border-t border-slate-200 px-5 py-3.5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowSupplierModal(false)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium"
              >
                {t.cancelBtn}
              </button>
              <button
                type="submit"
                className="rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white"
              >
                {t.saveBtn}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Supplier Payment Modal */}
      {showPaymentModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form
            noValidate
            onSubmit={submitPayment}
            className="w-full max-w-md rounded-xl border border-slate-200 bg-white shadow-xl overflow-hidden"
          >
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
              <h3 className="text-sm font-semibold text-slate-900">
                {t.sup.recordPayment} — {showPaymentModal.name}
              </h3>
              <button type="button" onClick={() => setShowPaymentModal(null)}>
                <X className="h-4 w-4 text-slate-500" />
              </button>
            </div>
            <div className="p-5 space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  {t.sup.paymentAmount}
                </label>
                <NumericKeypadInput
                  allowDecimal={true}
                  required
                  value={payForm.amount}
                  onChangeValue={(val) => setPayForm({ ...payForm, amount: val })}
                  placeholder={t.placeholders.amount}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">{t.date}</label>
                <input
                  type="date"
                  required
                  value={payForm.payment_date}
                  onChange={(e) => setPayForm({ ...payForm, payment_date: e.target.value })}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm"
                />
              </div>
              <div className="space-y-2">
                <label className="block text-xs font-medium text-slate-700">
                  {t.cash.paymentSource}
                </label>
                <select
                  value={payForm.payment_source}
                  onChange={(e) => {
                    const next = e.target.value as 'register' | 'cashBox' | 'none';
                    setPayForm({
                      ...payForm,
                      payment_source: next,
                      cash_box_id:
                        next === 'cashBox' && !payForm.cash_box_id && activeCashBoxes[0]
                          ? String(activeCashBoxes[0].id)
                          : payForm.cash_box_id,
                    });
                  }}
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs"
                >
                  <option value="register">{t.cash.sourceCashRegister}</option>
                  {activeCashBoxes.length > 0 && (
                    <option value="cashBox">{t.cash.sourceCashBox}</option>
                  )}
                  <option value="none">{t.cash.sourceExternal}</option>
                </select>
                {payForm.payment_source === 'cashBox' && (
                  <select
                    value={payForm.cash_box_id}
                    onChange={(e) => setPayForm({ ...payForm, cash_box_id: e.target.value })}
                    className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs"
                  >
                    <option value="">{t.cash.selectCashBox}</option>
                    {activeCashBoxes.map((b) => (
                      <option key={b.id} value={String(b.id)}>
                        {b.name} — {formatDZD(b.current_balance_cents, lang, currency)}
                      </option>
                    ))}
                  </select>
                )}
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">{t.notes}</label>
                <input
                  type="text"
                  value={payForm.notes}
                  onChange={(e) => setPayForm({ ...payForm, notes: e.target.value })}
                  placeholder={t.placeholders.notes}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                />
              </div>
            </div>
            <div className="border-t border-slate-200 px-5 py-3.5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowPaymentModal(null)}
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

      {/* Account Statement Modal */}
      {statement && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 overflow-y-auto">
          <div className="w-full max-w-3xl rounded-xl border border-slate-200 bg-white shadow-xl overflow-hidden my-8">
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  {t.sup.statement} — {statement.supplier.name}
                </h3>
                <p className="text-xs text-slate-500 tabular-nums">
                  {t.sup.outstandingDebt}:{' '}
                  {formatDZD(statement.supplier.current_balance_cents, lang, currency)}
                </p>
              </div>
              <button type="button" onClick={() => setStatement(null)}>
                <X className="h-4 w-4 text-slate-500" />
              </button>
            </div>
            <div className="p-6 grid grid-cols-1 md:grid-cols-2 gap-6 max-h-[70vh] overflow-y-auto">
              <div>
                <h4 className="text-xs font-semibold text-slate-700 mb-2">{t.nav.purchases}</h4>
                <div className="divide-y divide-slate-100 text-xs border border-slate-200 rounded-lg">
                  {statement.invoices.map((inv) => (
                    <div key={inv.id} className="p-3 flex justify-between">
                      <div>
                        <div className="font-mono font-semibold">{inv.invoice_number}</div>
                        <div className="text-slate-500">{inv.invoice_date}</div>
                      </div>
                      <div className="text-end font-mono tabular-nums">
                        <div className="font-semibold">{formatDZD(inv.total_cents, lang, currency)}</div>
                        <div className="text-red-600">
                          {t.pur.remainingDebt}: {formatDZD(inv.remaining_cents, lang, currency)}
                        </div>
                      </div>
                    </div>
                  ))}
                  {statement.invoices.length === 0 && (
                    <div className="p-4 text-center text-slate-400">{t.noData}</div>
                  )}
                </div>
              </div>

              <div>
                <h4 className="text-xs font-semibold text-slate-700 mb-2">{t.sup.recordPayment}</h4>
                <div className="divide-y divide-slate-100 text-xs border border-slate-200 rounded-lg">
                  {statement.payments.map((pay) => (
                    <div key={pay.id} className="p-3 flex justify-between">
                      <div>
                        <div className="font-mono">{pay.payment_date}</div>
                        <div className="text-slate-500">
                          {pay.notes || '—'}
                          {pay.cash_box_name ? ` · ${pay.cash_box_name}` : ''}
                        </div>
                      </div>
                      <div className="font-mono font-semibold text-emerald-700 tabular-nums">
                        {formatDZD(pay.amount_cents, lang, currency)}
                      </div>
                    </div>
                  ))}
                  {statement.payments.length === 0 && (
                    <div className="p-4 text-center text-slate-400">{t.noData}</div>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
