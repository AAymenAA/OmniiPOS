import React, { useCallback, useEffect, useState } from 'react';
import { Lock, Unlock } from 'lucide-react';
import { NumericKeypadInput } from '../components/NumericKeypad';
import { useApp } from '../context/AppContext';
import { apiRequest } from '../services/api';
import type { CashSession } from '../types/omnipos';
import {
  formatDateTime,
  formatDZD,
  inputToCents,
} from '../utils/format';
import { validateNumericInput } from '../utils/formValidation';

export const CashRegisterPage: React.FC = () => {
  const { lang, t, settings, hasPerm, activeCashSession, refreshActiveSession, notify, confirmAction } = useApp();
  const currency = settings?.currency || 'DZD';
  const canViewHistory = hasPerm('cash.history');

  const [history, setHistory] = useState<CashSession[]>([]);
  const [openingCash, setOpeningCash] = useState('');
  const [openingFloat, setOpeningFloat] = useState('');
  const [openNotes, setOpenNotes] = useState('');

  const [actualCash, setActualCash] = useState('');
  const [closeNotes, setCloseNotes] = useState('');

  const loadData = useCallback(async () => {
    await refreshActiveSession();
    if (canViewHistory) {
      try {
        const list = await apiRequest<CashSession[]>('/cash-sessions');
        setHistory(list);
      } catch {
        // ignore if not permitted
      }
    }
  }, [canViewHistory, refreshActiveSession]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useEffect(() => {
    setActualCash('');
  }, [activeCashSession?.id]);

  const handleOpenSession = async (e: React.FormEvent) => {
    e.preventDefault();
    const cashErr = validateNumericInput(openingCash, t.cash.openingCash, t, {
      required: true,
      min: 0,
    });
    if (cashErr) {
      notify('error', cashErr);
      return;
    }
    const floatErr = validateNumericInput(openingFloat, t.cash.openingFloat, t, {
      required: false,
      min: 0,
    });
    if (floatErr) {
      notify('error', floatErr);
      return;
    }
    try {
      await apiRequest('/cash-sessions/open', {
        method: 'POST',
        body: JSON.stringify({
          opening_cash_cents: inputToCents(openingCash),
          opening_float_cents: inputToCents(openingFloat),
          notes: openNotes,
        }),
      });
      setOpeningCash('');
      setOpeningFloat('');
      setOpenNotes('');
      notify('success', t.dash.sessionOpen);
      await loadData();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to open session');
    }
  };

  const handleCloseSession = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeCashSession) return;
    const actualErr = validateNumericInput(actualCash, t.cash.actualCash, t, {
      required: true,
      min: 0,
    });
    if (actualErr) {
      notify('error', actualErr);
      return;
    }
    confirmAction({
      message: `${t.cash.closeSession} (${t.cash.actualCash}: ${actualCash})?`,
      onConfirm: async () => {
        try {
          await apiRequest(`/cash-sessions/${activeCashSession.id}/close`, {
            method: 'POST',
            body: JSON.stringify({
              actual_cash_cents: inputToCents(actualCash),
              notes: closeNotes,
            }),
          });
          setActualCash('');
          setCloseNotes('');
          notify('success', t.cash.closeSession);
          await loadData();
        } catch (err) {
          notify('error', err instanceof Error ? err.message : 'Failed to close session');
        }
      },
    });
  };

  return (
    <div className="space-y-6">
      {!activeCashSession ? (
        <form
          noValidate
          onSubmit={handleOpenSession}
          className="max-w-lg rounded-xl border border-slate-200 bg-white p-6 space-y-4"
        >
          <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
            <Unlock className="h-4 w-4 text-emerald-600" />
            <span>{t.cash.openTitle}</span>
          </h2>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                {t.cash.openingCash}
              </label>
              <NumericKeypadInput
                allowDecimal={false}
                required
                value={openingCash}
                onChangeValue={setOpeningCash}
                placeholder={t.placeholders.openingCash}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                {t.cash.openingFloat}
              </label>
              <NumericKeypadInput
                allowDecimal={false}
                value={openingFloat}
                onChangeValue={setOpeningFloat}
                placeholder={t.placeholders.openingFloat}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">{t.notes}</label>
            <input
              type="text"
              value={openNotes}
              onChange={(e) => setOpenNotes(e.target.value)}
              placeholder={t.placeholders.notes}
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
            />
          </div>

          <button
            type="submit"
            className="w-full rounded-lg bg-emerald-600 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700"
          >
            {t.cash.openBtn}
          </button>
        </form>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Active Session Breakdown */}
          <div className="lg:col-span-7 rounded-xl border border-slate-200 bg-white p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h2 className="text-base font-semibold text-slate-900">{t.cash.activeSession}</h2>
                <p className="text-xs text-slate-500">
                  {activeCashSession.user_name_snapshot} · {formatDateTime(activeCashSession.opened_at, lang)}
                </p>
              </div>
              <span className="text-xs font-semibold text-emerald-700">{t.dash.sessionOpen}</span>
            </div>

            <div className="divide-y divide-slate-100 text-sm">
              <div className="py-2.5 flex justify-between">
                <span className="text-slate-600">{t.cash.openingCash}</span>
                <span className="font-mono font-medium tabular-nums">
                  {formatDZD(activeCashSession.opening_cash_cents, lang, currency)}
                </span>
              </div>
              <div className="py-2.5 flex justify-between">
                <span className="text-slate-600">{t.cash.openingFloat}</span>
                <span className="font-mono font-medium tabular-nums">
                  {formatDZD(activeCashSession.opening_float_cents, lang, currency)}
                </span>
              </div>
              <div className="py-2.5 flex justify-between">
                <span className="text-emerald-700">{t.cash.cashSales}</span>
                <span className="font-mono font-semibold text-emerald-700 tabular-nums">
                  +{formatDZD(activeCashSession.cash_sales_cents, lang, currency)}
                </span>
              </div>
              <div className="py-2.5 flex justify-between">
                <span className="text-red-600">{t.cash.cashReturns}</span>
                <span className="font-mono font-semibold text-red-600 tabular-nums">
                  -{formatDZD(activeCashSession.cash_returns_cents, lang, currency)}
                </span>
              </div>
              <div className="py-2.5 flex justify-between">
                <span className="text-red-600">{t.cash.cashExpenses}</span>
                <span className="font-mono font-semibold text-red-600 tabular-nums">
                  -{formatDZD(activeCashSession.cash_expenses_cents, lang, currency)}
                </span>
              </div>
              <div className="py-2.5 flex justify-between">
                <span className="text-red-600">{t.cash.supplierPayments}</span>
                <span className="font-mono font-semibold text-red-600 tabular-nums">
                  -{formatDZD(activeCashSession.supplier_payments_cents, lang, currency)}
                </span>
              </div>
              <div className="pt-3 flex justify-between text-base font-bold">
                <span>{t.cash.expectedCash}</span>
                <span className="font-mono text-slate-900 tabular-nums">
                  {formatDZD(activeCashSession.expected_cash_cents, lang, currency)}
                </span>
              </div>
            </div>
          </div>

          {/* Close Session Form */}
          <form
            noValidate
            onSubmit={handleCloseSession}
            className="lg:col-span-5 rounded-xl border border-slate-200 bg-white p-6 space-y-4"
          >
            <h3 className="text-base font-semibold text-slate-900 flex items-center gap-2">
              <Lock className="h-4 w-4 text-slate-700" />
              <span>{t.cash.closeSession}</span>
            </h3>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                {t.cash.actualCash}
              </label>
              <NumericKeypadInput
                allowDecimal={false}
                required
                value={actualCash}
                onChangeValue={setActualCash}
                placeholder={t.placeholders.actualCash}
                className="w-full rounded-lg border border-slate-300 px-3 py-2.5 font-mono text-lg font-bold"
              />
            </div>

            {actualCash !== '' && (
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 flex items-center justify-between text-xs">
                <span className="text-slate-600">{t.cash.difference}</span>
                <span
                  className={`font-mono text-sm font-bold tabular-nums ${
                    inputToCents(actualCash) - activeCashSession.expected_cash_cents === 0
                      ? 'text-emerald-700'
                      : inputToCents(actualCash) - activeCashSession.expected_cash_cents > 0
                        ? 'text-emerald-700'
                        : 'text-red-600'
                  }`}
                >
                  {formatDZD(
                    inputToCents(actualCash) - activeCashSession.expected_cash_cents,
                    lang,
                    currency
                  )}
                </span>
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">{t.notes}</label>
              <input
                type="text"
                value={closeNotes}
                onChange={(e) => setCloseNotes(e.target.value)}
                placeholder={t.placeholders.notes}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
              />
            </div>

            <button
              type="submit"
              className="w-full rounded-lg bg-slate-900 py-2.5 text-sm font-semibold text-white hover:bg-slate-800"
            >
              {t.cash.closeSession}
            </button>
          </form>
        </div>
      )}

      {/* Historical Sessions */}
      {canViewHistory && (
        <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200">
            <h3 className="text-sm font-semibold text-slate-900">{t.cash.history}</h3>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                <tr>
                  <th className="px-4 py-3 text-start font-medium">{t.cash.openedAt}</th>
                  <th className="px-4 py-3 text-start font-medium">{t.cash.closedAt}</th>
                  <th className="px-4 py-3 text-start font-medium">{t.receipt.cashier}</th>
                  <th className="px-4 py-3 text-end font-medium">{t.cash.openingCash}</th>
                  <th className="px-4 py-3 text-end font-medium">{t.cash.expectedCash}</th>
                  <th className="px-4 py-3 text-end font-medium">{t.cash.actualCash}</th>
                  <th className="px-4 py-3 text-end font-medium">{t.cash.difference}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {history.map((s) => (
                  <tr key={s.id} className="hover:bg-slate-50">
                    <td className="px-4 py-2.5 tabular-nums">{formatDateTime(s.opened_at, lang)}</td>
                    <td className="px-4 py-2.5 tabular-nums">
                      {s.closed_at ? formatDateTime(s.closed_at, lang) : t.dash.sessionOpen}
                    </td>
                    <td className="px-4 py-2.5 font-medium text-slate-900">{s.user_name_snapshot}</td>
                    <td className="px-4 py-2.5 text-end font-mono tabular-nums">
                      {formatDZD(s.opening_cash_cents + s.opening_float_cents, lang, currency)}
                    </td>
                    <td className="px-4 py-2.5 text-end font-mono font-semibold tabular-nums">
                      {formatDZD(s.expected_cash_cents, lang, currency)}
                    </td>
                    <td className="px-4 py-2.5 text-end font-mono tabular-nums">
                      {s.actual_cash_cents !== null
                        ? formatDZD(s.actual_cash_cents, lang, currency)
                        : '—'}
                    </td>
                    <td
                      className={`px-4 py-2.5 text-end font-mono font-bold tabular-nums ${
                        (s.difference_cents || 0) < 0 ? 'text-red-600' : 'text-emerald-700'
                      }`}
                    >
                      {s.difference_cents !== null
                        ? formatDZD(s.difference_cents, lang, currency)
                        : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
