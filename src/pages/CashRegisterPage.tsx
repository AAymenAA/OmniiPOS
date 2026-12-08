import React, { useCallback, useEffect, useState } from 'react';
import { Lock, Monitor, Unlock } from 'lucide-react';
import { NumericKeypadInput } from '../components/NumericKeypad';
import { useApp } from '../context/AppContext';
import { useRealtimeEvent } from '../hooks/useRealtimeEvent';
import { apiRequest } from '../services/api';
import type { CashSession } from '../types/omnipos';
import {
  formatDateTime,
  formatDZD,
  inputToCents,
} from '../utils/format';
import { validateNumericInput } from '../utils/formValidation';

export const CashRegisterPage: React.FC = () => {
  const {
    lang,
    t,
    settings,
    hasPerm,
    activeCashSession,
    refreshActiveSession,
    notify,
    confirmAction,
    networkConfig,
  } = useApp();
  const currency = settings?.currency || 'DZD';
  const canViewHistory = hasPerm('cash.history');

  const [history, setHistory] = useState<CashSession[]>([]);
  const [activeAll, setActiveAll] = useState<CashSession[]>([]);
  const [openingCash, setOpeningCash] = useState('');
  const [openNotes, setOpenNotes] = useState('');

  const [actualCash, setActualCash] = useState('');
  const [closeNotes, setCloseNotes] = useState('');

  const loadData = useCallback(async () => {
    await refreshActiveSession();
    try {
      const allOpen = await apiRequest<CashSession[]>('/cash-sessions/active-all');
      setActiveAll(allOpen);
    } catch {
      // ignore if unavailable
    }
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

  useRealtimeEvent(
    ['cash:changed', 'sale:created', 'return:created', 'database:restored'],
    () => {
      void loadData();
    }
  );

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
    try {
      await apiRequest('/cash-sessions/open', {
        method: 'POST',
        body: JSON.stringify({
          opening_cash_cents: inputToCents(openingCash),
          opening_float_cents: 0,
          notes: openNotes,
        }),
      });
      setOpeningCash('');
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
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-5 py-3">
        <div className="flex items-center gap-2 text-xs text-slate-600">
          <Monitor className="h-4 w-4 text-slate-500" />
          <span className="font-semibold text-slate-900">{networkConfig.terminalName}</span>
          <span className="rounded bg-slate-100 px-2 py-0.5 font-mono text-[11px] font-semibold text-slate-700">
            {networkConfig.terminalId}
          </span>
        </div>
        <span
          className={`text-xs font-semibold ${
            activeCashSession ? 'text-emerald-700' : 'text-amber-600'
          }`}
        >
          {activeCashSession ? t.dash.sessionOpen : t.dash.sessionClosed}
        </span>
      </div>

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

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              {t.cash.openingCash}
            </label>
            <NumericKeypadInput
              allowDecimal={true}
              required
              value={openingCash}
              onChangeValue={setOpeningCash}
              placeholder={t.placeholders.openingCash}
              className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm"
            />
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
                  {formatDZD(
                    activeCashSession.opening_cash_cents + activeCashSession.opening_float_cents,
                    lang,
                    currency
                  )}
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
                allowDecimal={true}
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

      {activeAll.length > 0 && (
        <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
          <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
            <Monitor className="h-4 w-4 text-emerald-600" />
            <span>{t.network.activeTerminalsDrawers}</span>
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {activeAll.map((s) => (
              <div
                key={s.id}
                className="rounded-lg border border-slate-200 bg-slate-50 p-3 flex items-center justify-between gap-2 text-xs"
              >
                <div className="min-w-0">
                  <div className="font-bold text-slate-900 truncate">
                    {s.terminal_name_snapshot || s.terminal_id}
                  </div>
                  <div className="text-[11px] text-slate-500 truncate">
                    {s.terminal_id} · {s.user_name_snapshot}
                  </div>
                </div>
                <div className="text-end shrink-0">
                  <div className="font-mono font-bold text-emerald-700 tabular-nums">
                    {formatDZD(s.expected_cash_cents, lang, currency)}
                  </div>
                  <div className="text-[10px] text-emerald-600 font-semibold">
                    {t.dash.sessionOpen}
                  </div>
                </div>
              </div>
            ))}
          </div>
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
                  <th className="px-4 py-3 text-start font-medium">{t.network.terminalNameCol}</th>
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
                    <td className="px-4 py-2.5">
                      <span className="font-medium text-slate-900">
                        {s.terminal_name_snapshot || s.terminal_id}
                      </span>
                      <span className="ms-1.5 font-mono text-[10px] text-slate-500">
                        {s.terminal_id}
                      </span>
                    </td>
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
