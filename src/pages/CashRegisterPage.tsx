import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Lock, Monitor, ShieldAlert, Unlock, X } from 'lucide-react';
import { NumericKeypadInput } from '../components/NumericKeypad';
import { useApp } from '../context/AppContext';
import { useRealtimeEvent } from '../hooks/useRealtimeEvent';
import { apiRequest } from '../services/api';
import type { CashBox, CashSession } from '../types/omnipos';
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
  const canCloseSession = hasPerm('cash.close');

  const [history, setHistory] = useState<CashSession[]>([]);
  const [activeAll, setActiveAll] = useState<CashSession[]>([]);
  const [openingCash, setOpeningCash] = useState('');
  const [openNotes, setOpenNotes] = useState('');

  const [actualCash, setActualCash] = useState('');
  const [closeNotes, setCloseNotes] = useState('');
  const [activeCashBoxes, setActiveCashBoxes] = useState<CashBox[]>([]);
  const [selectedBoxId, setSelectedBoxId] = useState('');

  // Admin modal for closing any session across registers
  const [closingTarget, setClosingTarget] = useState<CashSession | null>(null);
  const [modalActualCash, setModalActualCash] = useState('');
  const [modalCloseNotes, setModalCloseNotes] = useState('');
  const [modalSelectedBoxId, setModalSelectedBoxId] = useState('');

  // Admin filters for all sessions table
  const [statusFilter, setStatusFilter] = useState<'all' | 'open' | 'closed'>('all');
  const [terminalFilter, setTerminalFilter] = useState<string>('ALL');

  const mountedRef = useRef(true);
  const cashReqSeqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadData = useCallback(async () => {
    const reqId = ++cashReqSeqRef.current;
    await refreshActiveSession();
    if (!mountedRef.current || reqId !== cashReqSeqRef.current) return;
    if (canCloseSession) {
      try {
        const boxes = await apiRequest<CashBox[]>('/cash-boxes/active');
        if (mountedRef.current && reqId === cashReqSeqRef.current) {
          setActiveCashBoxes(boxes);
          setSelectedBoxId((prev) =>
            prev && boxes.some((b) => String(b.id) === prev)
              ? prev
              : boxes[0]
                ? String(boxes[0].id)
                : ''
          );
        }
      } catch {
        // ignore if not permitted
      }
    }
    if (canViewHistory) {
      try {
        const [allOpen, list] = await Promise.all([
          apiRequest<CashSession[]>('/cash-sessions/active-all'),
          apiRequest<CashSession[]>('/cash-sessions'),
        ]);
        if (!mountedRef.current || reqId !== cashReqSeqRef.current) return;
        setActiveAll(allOpen);
        setHistory(list);
      } catch {
        // ignore if not permitted
      }
    } else {
      setActiveAll([]);
      setHistory([]);
    }
  }, [canCloseSession, canViewHistory, refreshActiveSession]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useRealtimeEvent(
    ['cash:changed', 'cash_box:changed', 'sale:created', 'return:created', 'database:restored'],
    () => {
      void loadData();
    },
    { debounceMs: 350 }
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
    if (!activeCashSession || !canCloseSession) return;
    const actualErr = validateNumericInput(actualCash, t.cash.actualCash, t, {
      required: true,
      min: 0,
    });
    if (actualErr) {
      notify('error', actualErr);
      return;
    }
    const chosenBox = activeCashBoxes.find((b) => String(b.id) === selectedBoxId) || null;
    if (activeCashBoxes.length > 0 && !chosenBox) {
      notify('error', t.cash.selectDestinationCashBox);
      return;
    }
    const boxNote = chosenBox ? ` → ${chosenBox.name}` : '';
    confirmAction({
      message: `${t.cash.closeSession} (${t.cash.actualCash}: ${actualCash}${boxNote})?`,
      onConfirm: async () => {
        try {
          await apiRequest(`/cash-sessions/${activeCashSession.id}/close`, {
            method: 'POST',
            body: JSON.stringify({
              actual_cash_cents: inputToCents(actualCash),
              notes: closeNotes,
              destination_cash_box_id: chosenBox ? chosenBox.id : null,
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

  const openCloseModal = (session: CashSession) => {
    if (!canCloseSession) return;
    setClosingTarget(session);
    setModalActualCash('');
    setModalCloseNotes('');
    setModalSelectedBoxId(activeCashBoxes[0] ? String(activeCashBoxes[0].id) : '');
  };

  const handleCloseTargetSession = (e: React.FormEvent) => {
    e.preventDefault();
    if (!closingTarget || !canCloseSession) return;
    const actualErr = validateNumericInput(modalActualCash, t.cash.actualCash, t, {
      required: true,
      min: 0,
    });
    if (actualErr) {
      notify('error', actualErr);
      return;
    }
    const chosenBox = activeCashBoxes.find((b) => String(b.id) === modalSelectedBoxId) || null;
    if (activeCashBoxes.length > 0 && !chosenBox) {
      notify('error', t.cash.selectDestinationCashBox);
      return;
    }
    const targetId = closingTarget.id;
    const targetLabel = closingTarget.terminal_name_snapshot || closingTarget.terminal_id;
    const boxNote = chosenBox ? ` → ${chosenBox.name}` : '';
    confirmAction({
      message: `${t.cash.closeSession} — ${targetLabel} (${t.cash.actualCash}: ${modalActualCash}${boxNote})?`,
      onConfirm: async () => {
        try {
          await apiRequest(`/cash-sessions/${targetId}/close`, {
            method: 'POST',
            body: JSON.stringify({
              actual_cash_cents: inputToCents(modalActualCash),
              notes: modalCloseNotes,
              destination_cash_box_id: chosenBox ? chosenBox.id : null,
            }),
          });
          setClosingTarget(null);
          setModalActualCash('');
          setModalCloseNotes('');
          setModalSelectedBoxId('');
          notify('success', t.cash.closeSession);
          await loadData();
        } catch (err) {
          notify('error', err instanceof Error ? err.message : 'Failed to close session');
        }
      },
    });
  };

  const terminalOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of [...activeAll, ...history]) {
      if (s.terminal_id && !map.has(s.terminal_id)) {
        map.set(s.terminal_id, s.terminal_name_snapshot || s.terminal_id);
      }
    }
    return Array.from(map.entries());
  }, [activeAll, history]);

  const filteredHistory = useMemo(() => {
    return history.filter((s) => {
      if (statusFilter !== 'all' && s.status !== statusFilter) return false;
      if (terminalFilter !== 'ALL' && s.terminal_id !== terminalFilter) return false;
      return true;
    });
  }, [history, statusFilter, terminalFilter]);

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

          {/* Close Session Form (Admin Only) or Protected Notice */}
          {canCloseSession ? (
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
                      inputToCents(actualCash) - activeCashSession.expected_cash_cents >= 0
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
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  {t.cash.destinationCashBox}
                </label>
                {activeCashBoxes.length > 0 ? (
                  <>
                    <select
                      value={selectedBoxId}
                      onChange={(e) => setSelectedBoxId(e.target.value)}
                      className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm"
                    >
                      <option value="">{t.cash.selectDestinationCashBox}</option>
                      {activeCashBoxes.map((box) => (
                        <option key={box.id} value={String(box.id)}>
                          {box.name} — {formatDZD(box.current_balance_cents, lang, currency)}
                        </option>
                      ))}
                    </select>
                    <p className="mt-1 text-[11px] text-slate-500">
                      {t.cash.transferToCashBoxHint}
                    </p>
                  </>
                ) : (
                  <p className="rounded-lg border border-dashed border-slate-200 bg-slate-50 px-3 py-2 text-[11px] text-slate-500">
                    {t.cash.noActiveCashBoxesHint}
                  </p>
                )}
              </div>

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
          ) : (
            <div className="lg:col-span-5 rounded-xl border border-amber-200 bg-amber-50 p-6 space-y-2.5">
              <div className="flex items-center gap-2 text-sm font-semibold text-amber-900">
                <ShieldAlert className="h-4 w-4 text-amber-700 shrink-0" />
                <span>{t.cash.adminOnlyCloseTitle}</span>
              </div>
              <p className="text-xs leading-relaxed text-amber-800">
                {t.cash.adminOnlyCloseDesc}
              </p>
            </div>
          )}
        </div>
      )}

      {/* Admin: All Open Cash Register Sessions Across Network */}
      {canViewHistory && activeAll.length > 0 && (
        <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
          <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
            <Monitor className="h-4 w-4 text-emerald-600" />
            <span>{t.network.activeTerminalsDrawers}</span>
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {activeAll.map((s) => (
              <div
                key={s.id}
                className="rounded-lg border border-slate-200 bg-slate-50 p-3.5 flex flex-col justify-between gap-3 text-xs"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-bold text-slate-900 truncate">
                      {s.terminal_name_snapshot || s.terminal_id}
                    </div>
                    <div className="text-[11px] text-slate-500 truncate">
                      {s.terminal_id} · {s.user_name_snapshot}
                    </div>
                    <div className="text-[10px] text-slate-500 mt-0.5 tabular-nums">
                      {formatDateTime(s.opened_at, lang)}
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

                {canCloseSession && (
                  <button
                    type="button"
                    onClick={() => openCloseModal(s)}
                    className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 cursor-pointer"
                  >
                    <Lock className="h-3.5 w-3.5" />
                    <span>{t.cash.closeThisSession}</span>
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Admin: All Sessions History (Open & Closed) */}
      {canViewHistory && (
        <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <h3 className="text-sm font-semibold text-slate-900">{t.cash.allSessionsTitle}</h3>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <div className="flex items-center rounded-lg bg-slate-100 p-0.5">
                {(['all', 'open', 'closed'] as const).map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setStatusFilter(st)}
                    className={`rounded-md px-2.5 py-1 font-medium cursor-pointer ${
                      statusFilter === st
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {st === 'all'
                      ? t.all
                      : st === 'open'
                        ? t.rep.stillOpen
                        : t.rep.closedStatus}
                  </button>
                ))}
              </div>
              {terminalOptions.length > 1 && (
                <select
                  value={terminalFilter}
                  onChange={(e) => setTerminalFilter(e.target.value)}
                  className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700"
                >
                  <option value="ALL">{t.cash.allTerminals}</option>
                  {terminalOptions.map(([code, name]) => (
                    <option key={code} value={code}>
                      {name} ({code})
                    </option>
                  ))}
                </select>
              )}
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                <tr>
                  <th className="px-4 py-3 text-start font-medium">{t.network.terminalNameCol}</th>
                  <th className="px-4 py-3 text-start font-medium">{t.cash.openedAt}</th>
                  <th className="px-4 py-3 text-start font-medium">{t.cash.closedAt}</th>
                  <th className="px-4 py-3 text-start font-medium">{t.receipt.cashier}</th>
                  <th className="px-4 py-3 text-start font-medium">{t.status}</th>
                  <th className="px-4 py-3 text-end font-medium">{t.cash.openingCash}</th>
                  <th className="px-4 py-3 text-end font-medium">{t.cash.expectedCash}</th>
                  <th className="px-4 py-3 text-end font-medium">{t.cash.actualCash}</th>
                  <th className="px-4 py-3 text-end font-medium">{t.cash.difference}</th>
                  {canCloseSession && (
                    <th className="px-4 py-3 text-end font-medium">{t.actions}</th>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredHistory.map((s) => (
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
                    <td className="px-4 py-2.5">
                      <span
                        className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                          s.status === 'open'
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-slate-100 text-slate-700'
                        }`}
                      >
                        {s.status === 'open' ? t.rep.stillOpen : t.rep.closedStatus}
                      </span>
                    </td>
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
                    {canCloseSession && (
                      <td className="px-4 py-2.5 text-end">
                        {s.status === 'open' ? (
                          <button
                            type="button"
                            onClick={() => openCloseModal(s)}
                            className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-slate-800 cursor-pointer"
                          >
                            <Lock className="h-3 w-3" />
                            <span>{t.cash.closeSession}</span>
                          </button>
                        ) : s.destination_cash_box_name_snapshot ? (
                          <span className="inline-flex items-center rounded-md bg-emerald-50 px-2 py-0.5 text-[10px] font-medium text-emerald-700">
                            {s.destination_cash_box_name_snapshot}
                          </span>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
                {filteredHistory.length === 0 && (
                  <tr>
                    <td
                      colSpan={canCloseSession ? 10 : 9}
                      className="px-4 py-8 text-center text-slate-400"
                    >
                      {t.noData}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Admin Close Any Session Modal */}
      {closingTarget && canCloseSession && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form
            noValidate
            onSubmit={handleCloseTargetSession}
            className="w-full max-w-md rounded-xl border border-slate-200 bg-white shadow-xl overflow-hidden"
          >
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
              <div className="flex items-center gap-2">
                <Lock className="h-4 w-4 text-slate-700" />
                <h3 className="text-sm font-semibold text-slate-900">{t.cash.closeSession}</h3>
              </div>
              <button
                type="button"
                onClick={() => setClosingTarget(null)}
                className="text-slate-500 hover:text-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs space-y-1.5">
                <div className="flex justify-between">
                  <span className="text-slate-500">{t.network.terminalNameCol}</span>
                  <span className="font-semibold text-slate-900">
                    {closingTarget.terminal_name_snapshot || closingTarget.terminal_id} (
                    {closingTarget.terminal_id})
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">{t.receipt.cashier}</span>
                  <span className="font-medium text-slate-900">
                    {closingTarget.user_name_snapshot}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">{t.cash.openedAt}</span>
                  <span className="tabular-nums text-slate-700">
                    {formatDateTime(closingTarget.opened_at, lang)}
                  </span>
                </div>
                <div className="flex justify-between border-t border-slate-200 pt-1.5 font-bold">
                  <span className="text-slate-700">{t.cash.expectedCash}</span>
                  <span className="font-mono text-emerald-700 tabular-nums">
                    {formatDZD(closingTarget.expected_cash_cents, lang, currency)}
                  </span>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  {t.cash.actualCash}
                </label>
                <NumericKeypadInput
                  allowDecimal={true}
                  required
                  value={modalActualCash}
                  onChangeValue={setModalActualCash}
                  placeholder={t.placeholders.actualCash}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2.5 font-mono text-lg font-bold"
                />
              </div>

              {modalActualCash !== '' && (
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 flex items-center justify-between text-xs">
                  <span className="text-slate-600">{t.cash.difference}</span>
                  <span
                    className={`font-mono text-sm font-bold tabular-nums ${
                      inputToCents(modalActualCash) - closingTarget.expected_cash_cents >= 0
                        ? 'text-emerald-700'
                        : 'text-red-600'
                    }`}
                  >
                    {formatDZD(
                      inputToCents(modalActualCash) - closingTarget.expected_cash_cents,
                      lang,
                      currency
                    )}
                  </span>
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  {t.cash.destinationCashBox}
                </label>
                {activeCashBoxes.length > 0 ? (
                  <>
                    <select
                      value={modalSelectedBoxId}
                      onChange={(e) => setModalSelectedBoxId(e.target.value)}
                      className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm"
                    >
                      <option value="">{t.cash.selectDestinationCashBox}</option>
                      {activeCashBoxes.map((box) => (
                        <option key={box.id} value={String(box.id)}>
                          {box.name} — {formatDZD(box.current_balance_cents, lang, currency)}
                        </option>
                      ))}
                    </select>
                    <p className="mt-1 text-[11px] text-slate-500">
                      {t.cash.transferToCashBoxHint}
                    </p>
                  </>
                ) : (
                  <p className="rounded-lg border border-dashed border-slate-200 bg-slate-50 px-3 py-2 text-[11px] text-slate-500">
                    {t.cash.noActiveCashBoxesHint}
                  </p>
                )}
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">{t.notes}</label>
                <input
                  type="text"
                  value={modalCloseNotes}
                  onChange={(e) => setModalCloseNotes(e.target.value)}
                  placeholder={t.placeholders.notes}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                />
              </div>

              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setClosingTarget(null)}
                  className="flex-1 rounded-lg border border-slate-200 bg-white py-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  {t.cancelBtn}
                </button>
                <button
                  type="submit"
                  className="flex-1 rounded-lg bg-slate-900 py-2.5 text-xs font-semibold text-white hover:bg-slate-800"
                >
                  {t.cash.closeSession}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
