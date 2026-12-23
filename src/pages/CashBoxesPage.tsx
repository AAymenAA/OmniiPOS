import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowDownLeft,
  ArrowLeftRight,
  ArrowUpRight,
  BarChart3,
  Edit3,
  History,
  Landmark,
  Lock,
  Plus,
  Power,
  RefreshCw,
  ShieldAlert,
  Wallet,
  X,
} from 'lucide-react';
import { NumericKeypadInput } from '../components/NumericKeypad';
import { useApp } from '../context/AppContext';
import { useRealtimeEvent } from '../hooks/useRealtimeEvent';
import { apiRequest } from '../services/api';
import type {
  CashBox,
  CashBoxesStatsResponse,
  CashBoxTransactionsResponse,
  CashBoxTxType,
} from '../types/omnipos';
import { formatDateTime, formatDZD, inputToCents } from '../utils/format';
import { validateNumericInput, validateRequiredText } from '../utils/formValidation';

type ActiveTab = 'boxes' | 'stats';

export const CashBoxesPage: React.FC = () => {
  const { lang, t, user, settings, notify, confirmAction } = useApp();
  const currency = settings?.currency || 'DZD';
  const isAdmin = user?.role === 'admin';

  const [tab, setTab] = useState<ActiveTab>('boxes');
  const [boxes, setBoxes] = useState<CashBox[]>([]);
  const [stats, setStats] = useState<CashBoxesStatsResponse | null>(null);
  const [ledger, setLedger] = useState<CashBoxTransactionsResponse | null>(null);
  const [loading, setLoading] = useState(false);

  // Filters for Statistics & Ledger
  const [filterBoxId, setFilterBoxId] = useState<string>('all');
  const [filterTxType, setFilterTxType] = useState<string>('all');
  const [filterStartDate, setFilterStartDate] = useState('');
  const [filterEndDate, setFilterEndDate] = useState('');
  const [page, setPage] = useState(1);

  // Create / Edit Box modal
  const [showBoxModal, setShowBoxModal] = useState(false);
  const [editingBox, setEditingBox] = useState<CashBox | null>(null);
  const [boxForm, setBoxForm] = useState({ name: '', description: '', opening_balance: '' });

  // Deposit / Withdraw modal
  const [moveModal, setMoveModal] = useState<{ box: CashBox; mode: 'deposit' | 'withdraw' } | null>(null);
  const [moveAmount, setMoveAmount] = useState('');
  const [moveNotes, setMoveNotes] = useState('');

  // Transfer modal
  const [showTransferModal, setShowTransferModal] = useState(false);
  const [transferForm, setTransferForm] = useState({
    sourceId: '',
    destId: '',
    amount: '',
    notes: '',
  });

  const activeBoxes = useMemo(() => boxes.filter((b) => b.is_active === 1), [boxes]);

  const loadBoxesAndStats = useCallback(async () => {
    if (!isAdmin) return;
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (filterBoxId !== 'all') qs.set('cashBoxId', filterBoxId);
      if (filterTxType !== 'all') qs.set('txType', filterTxType);
      if (filterStartDate) qs.set('startDate', filterStartDate);
      if (filterEndDate) qs.set('endDate', filterEndDate);

      const txQs = new URLSearchParams(qs);
      txQs.set('page', String(page));
      txQs.set('pageSize', '40');

      const [boxList, statsRes, ledgerRes] = await Promise.all([
        apiRequest<CashBox[]>('/cash-boxes'),
        apiRequest<CashBoxesStatsResponse>(`/cash-boxes/stats?${qs.toString()}`),
        apiRequest<CashBoxTransactionsResponse>(`/cash-boxes/transactions?${txQs.toString()}`),
      ]);
      setBoxes(boxList);
      setStats(statsRes);
      setLedger(ledgerRes);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to load cash boxes');
    } finally {
      setLoading(false);
    }
  }, [filterBoxId, filterEndDate, filterStartDate, filterTxType, isAdmin, notify, page]);

  useEffect(() => {
    void loadBoxesAndStats();
  }, [loadBoxesAndStats]);

  useRealtimeEvent(
    ['cash_box:changed', 'cash:changed', 'database:restored'],
    () => {
      void loadBoxesAndStats();
    },
    { debounceMs: 300 }
  );

  const openCreateModal = () => {
    setEditingBox(null);
    setBoxForm({ name: '', description: '', opening_balance: '' });
    setShowBoxModal(true);
  };

  const openEditModal = (box: CashBox) => {
    setEditingBox(box);
    setBoxForm({
      name: box.name,
      description: box.description || '',
      opening_balance: '',
    });
    setShowBoxModal(true);
  };

  const submitBoxForm = async (e: React.FormEvent) => {
    e.preventDefault();
    const nameErr = validateRequiredText(boxForm.name, t.cashBoxes.name, t);
    if (nameErr) {
      notify('error', nameErr);
      return;
    }
    if (!editingBox && boxForm.opening_balance.trim() !== '') {
      const balErr = validateNumericInput(boxForm.opening_balance, t.cashBoxes.openingBalance, t, {
        required: false,
        min: 0,
      });
      if (balErr) {
        notify('error', balErr);
        return;
      }
    }
    try {
      if (editingBox) {
        await apiRequest(`/cash-boxes/${editingBox.id}`, {
          method: 'PUT',
          body: JSON.stringify({
            name: boxForm.name.trim(),
            description: boxForm.description.trim() || null,
          }),
        });
      } else {
        await apiRequest('/cash-boxes', {
          method: 'POST',
          body: JSON.stringify({
            name: boxForm.name.trim(),
            description: boxForm.description.trim() || null,
            opening_balance_cents: inputToCents(boxForm.opening_balance),
          }),
        });
      }
      setShowBoxModal(false);
      notify('success', t.cashBoxes.savedSuccess);
      await loadBoxesAndStats();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to save cash box');
    }
  };

  const toggleBoxActive = (box: CashBox) => {
    const nextActive = box.is_active === 1 ? 0 : 1;
    confirmAction({
      message: `${nextActive === 0 ? t.cashBoxes.confirmDeactivate : t.cashBoxes.confirmActivate}\n(${box.name})`,
      onConfirm: async () => {
        try {
          await apiRequest(`/cash-boxes/${box.id}`, {
            method: 'PATCH',
            body: JSON.stringify({ is_active: nextActive }),
          });
          notify('success', t.cashBoxes.savedSuccess);
          await loadBoxesAndStats();
        } catch (err) {
          notify('error', err instanceof Error ? err.message : 'Failed to update cash box');
        }
      },
    });
  };

  const openMoveModal = (box: CashBox, mode: 'deposit' | 'withdraw') => {
    setMoveModal({ box, mode });
    setMoveAmount('');
    setMoveNotes('');
  };

  const submitMove = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!moveModal) return;
    const amtErr = validateNumericInput(moveAmount, t.cashBoxes.amount, t, {
      required: true,
      min: 0,
      strictPositive: true,
    });
    if (amtErr) {
      notify('error', amtErr);
      return;
    }
    const amountCents = inputToCents(moveAmount);
    if (moveModal.mode === 'withdraw' && amountCents > moveModal.box.current_balance_cents) {
      notify('error', t.cashBoxes.insufficientBalance);
      return;
    }
    try {
      await apiRequest(`/cash-boxes/${moveModal.box.id}/${moveModal.mode}`, {
        method: 'POST',
        body: JSON.stringify({
          amount_cents: amountCents,
          notes: moveNotes.trim() || null,
        }),
      });
      setMoveModal(null);
      notify(
        'success',
        moveModal.mode === 'deposit' ? t.cashBoxes.depositSuccess : t.cashBoxes.withdrawSuccess
      );
      await loadBoxesAndStats();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Operation failed');
    }
  };

  const openTransferModal = (presetSourceId?: number) => {
    const src = presetSourceId
      ? String(presetSourceId)
      : activeBoxes[0]
        ? String(activeBoxes[0].id)
        : '';
    const dst = activeBoxes.find((b) => String(b.id) !== src);
    setTransferForm({
      sourceId: src,
      destId: dst ? String(dst.id) : '',
      amount: '',
      notes: '',
    });
    setShowTransferModal(true);
  };

  const submitTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!transferForm.sourceId || !transferForm.destId) {
      notify('error', t.cashBoxes.selectSourceDest);
      return;
    }
    if (transferForm.sourceId === transferForm.destId) {
      notify('error', t.cashBoxes.sameBoxError);
      return;
    }
    const amtErr = validateNumericInput(transferForm.amount, t.cashBoxes.amount, t, {
      required: true,
      min: 0,
      strictPositive: true,
    });
    if (amtErr) {
      notify('error', amtErr);
      return;
    }
    const amountCents = inputToCents(transferForm.amount);
    const srcBox = activeBoxes.find((b) => String(b.id) === transferForm.sourceId);
    if (srcBox && amountCents > srcBox.current_balance_cents) {
      notify('error', t.cashBoxes.insufficientBalance);
      return;
    }
    try {
      await apiRequest('/cash-boxes/transfer', {
        method: 'POST',
        body: JSON.stringify({
          source_cash_box_id: Number(transferForm.sourceId),
          destination_cash_box_id: Number(transferForm.destId),
          amount_cents: amountCents,
          notes: transferForm.notes.trim() || null,
        }),
      });
      setShowTransferModal(false);
      notify('success', t.cashBoxes.transferSuccess);
      await loadBoxesAndStats();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Transfer failed');
    }
  };

  const viewBoxHistory = (boxId: number) => {
    setFilterBoxId(String(boxId));
    setPage(1);
    setTab('stats');
  };

  const txTypeLabel = (txType: CashBoxTxType): string => {
    return t.cashBoxes.txTypes[txType] || txType;
  };

  const txBadgeClass = (txType: CashBoxTxType): string => {
    switch (txType) {
      case 'opening_balance':
        return 'bg-slate-100 text-slate-700';
      case 'deposit':
      case 'cashier_closing_deposit':
        return 'bg-emerald-100 text-emerald-800';
      case 'transfer_in':
        return 'bg-sky-100 text-sky-800';
      case 'transfer_out':
        return 'bg-indigo-100 text-indigo-800';
      case 'withdrawal':
      case 'purchase_payment':
      case 'expense_payment':
        return 'bg-red-100 text-red-700';
      default:
        return 'bg-slate-100 text-slate-700';
    }
  };

  if (!isAdmin) {
    return (
      <div className="max-w-lg mx-auto mt-10 rounded-xl border border-amber-200 bg-amber-50 p-6 space-y-2.5">
        <div className="flex items-center gap-2 text-sm font-semibold text-amber-900">
          <ShieldAlert className="h-5 w-5 text-amber-700 shrink-0" />
          <span>{t.cashBoxes.adminOnlyTitle}</span>
        </div>
        <p className="text-xs leading-relaxed text-amber-800">{t.cashBoxes.adminOnlyDesc}</p>
      </div>
    );
  }

  const transferSrcBox = activeBoxes.find((b) => String(b.id) === transferForm.sourceId) || null;
  const transferDstBox = activeBoxes.find((b) => String(b.id) === transferForm.destId) || null;
  const transferAmountCents = inputToCents(transferForm.amount);

  return (
    <div className="space-y-5">
      {/* Header & Tabs */}
      <div className="rounded-xl border border-slate-200 bg-white p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="h-10 w-10 rounded-lg bg-emerald-50 border border-emerald-200 flex items-center justify-center shrink-0">
            <Landmark className="h-5 w-5 text-emerald-700" />
          </div>
          <div>
            <h2 className="text-base font-bold text-slate-900">{t.cashBoxes.title}</h2>
            <p className="text-xs text-slate-500 mt-0.5">{t.cashBoxes.subtitle}</p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void loadBoxesAndStats()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            disabled={activeBoxes.length < 2}
            onClick={() => openTransferModal()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-45"
          >
            <ArrowLeftRight className="h-3.5 w-3.5" />
            <span>{t.cashBoxes.transferBtn}</span>
          </button>
          <button
            type="button"
            onClick={openCreateModal}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700"
          >
            <Plus className="h-4 w-4" />
            <span>{t.cashBoxes.newBox}</span>
          </button>
        </div>
      </div>

      {/* Tab switcher */}
      <div className="inline-flex items-center rounded-xl border border-slate-200 bg-slate-100 p-1">
        <button
          type="button"
          onClick={() => setTab('boxes')}
          className={`inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-semibold transition-colors ${
            tab === 'boxes'
              ? 'bg-white text-slate-900 shadow-xs'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <Wallet className="h-3.5 w-3.5" />
          <span>{t.cashBoxes.tabBoxes}</span>
        </button>
        <button
          type="button"
          onClick={() => setTab('stats')}
          className={`inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-semibold transition-colors ${
            tab === 'stats'
              ? 'bg-white text-slate-900 shadow-xs'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <BarChart3 className="h-3.5 w-3.5" />
          <span>{t.cashBoxes.tabStats}</span>
        </button>
      </div>

      {/* Summary KPI Row */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#162032] p-4 shadow-2xs">
          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
            {t.cashBoxes.totalLiquidity}
          </div>
          <div className="mt-1 font-mono text-lg font-bold text-slate-900 dark:text-white tabular-nums">
            {formatDZD(
              stats?.summary.total_current_balance_cents ??
                boxes.reduce((s, b) => s + b.current_balance_cents, 0),
              lang,
              currency
            )}
          </div>
          <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
            {t.cashBoxes.activeBoxes}: {activeBoxes.length} / {boxes.length}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#162032] p-4 shadow-2xs">
          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
            {t.cashBoxes.totalInflows}
          </div>
          <div className="mt-1 font-mono text-lg font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">
            +{formatDZD(stats?.summary.total_inflows_cents || 0, lang, currency)}
          </div>
          <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
            {t.cashBoxes.depositsCount}: {stats?.summary.deposits_count || 0} ·{' '}
            {t.cashBoxes.closingDepositsCount}: {stats?.summary.closing_deposits_count || 0}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#162032] p-4 shadow-2xs">
          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
            {t.cashBoxes.totalOutflows}
          </div>
          <div className="mt-1 font-mono text-lg font-bold text-red-600 dark:text-red-400 tabular-nums">
            -{formatDZD(stats?.summary.total_outflows_cents || 0, lang, currency)}
          </div>
          <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
            {t.cashBoxes.withdrawalsCount}: {stats?.summary.withdrawals_count || 0} ·{' '}
            {t.cashBoxes.purchasesCount}: {stats?.summary.purchases_count || 0} ·{' '}
            {t.cashBoxes.expensesCount}: {stats?.summary.expenses_count || 0}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#162032] p-4 shadow-2xs">
          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
            {t.cashBoxes.txCount}
          </div>
          <div className="mt-1 font-mono text-lg font-bold text-slate-900 dark:text-white tabular-nums">
            {stats?.summary.tx_count || 0}
          </div>
          <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
            {t.cashBoxes.transfersCount}: {stats?.summary.transfers_count || 0}
          </div>
        </div>
      </div>

      {tab === 'boxes' ? (
        boxes.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-300 dark:border-slate-700 bg-white dark:bg-[#162032] py-14 text-center space-y-3">
            <Landmark className="h-10 w-10 text-slate-300 dark:text-slate-600 mx-auto" />
            <p className="text-sm text-slate-500 dark:text-slate-400">{t.cashBoxes.noBoxesYet}</p>
            <button
              type="button"
              onClick={openCreateModal}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700"
            >
              <Plus className="h-4 w-4" />
              <span>{t.cashBoxes.newBox}</span>
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {boxes.map((box) => {
              const boxStat = stats?.boxes.find((s) => s.cash_box_id === box.id);
              const active = box.is_active === 1;
              return (
                <div
                  key={box.id}
                  className={`rounded-xl border bg-white dark:bg-[#162032] p-5 flex flex-col justify-between gap-4 shadow-2xs transition-shadow hover:shadow-xs ${
                    active
                      ? 'border-slate-200 dark:border-slate-800'
                      : 'border-slate-200 dark:border-slate-800 opacity-75'
                  }`}
                >
                  <div className="space-y-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <h3 className="text-sm font-bold text-slate-900 dark:text-white truncate">
                          {box.name}
                        </h3>
                        {box.description && (
                          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 line-clamp-2">
                            {box.description}
                          </p>
                        )}
                      </div>
                      <span
                        className={`shrink-0 rounded-full px-2.5 py-0.5 text-[10px] font-semibold ${
                          active
                            ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                            : 'bg-slate-200 text-slate-600 dark:bg-slate-800 dark:text-slate-400'
                        }`}
                      >
                        {active ? t.active : t.inactive}
                      </span>
                    </div>

                    <div className="rounded-lg border border-slate-200/80 dark:border-slate-700/80 bg-slate-50 dark:bg-[#0f172a] p-3.5">
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        {t.cashBoxes.currentBalance}
                      </div>
                      <div className="mt-0.5 font-mono text-2xl font-bold text-slate-900 dark:text-white tabular-nums">
                        {formatDZD(box.current_balance_cents, lang, currency)}
                      </div>
                      <div className="mt-2 flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400 border-t border-slate-200/70 dark:border-slate-700/70 pt-2">
                        <span>
                          {t.cashBoxes.totalInflows}:{' '}
                          <span className="font-mono font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums">
                            +{formatDZD(boxStat?.total_inflows_cents || 0, lang, currency)}
                          </span>
                        </span>
                        <span>
                          {t.cashBoxes.totalOutflows}:{' '}
                          <span className="font-mono font-semibold text-red-600 dark:text-red-400 tabular-nums">
                            -{formatDZD(boxStat?.total_outflows_cents || 0, lang, currency)}
                          </span>
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="space-y-2">
                    <div className="grid grid-cols-3 gap-2">
                      <button
                        type="button"
                        disabled={!active}
                        onClick={() => openMoveModal(box, 'deposit')}
                        className="inline-flex items-center justify-center gap-1 rounded-lg bg-emerald-600 px-2 py-2 text-[11px] font-semibold text-white hover:bg-emerald-700 disabled:opacity-40"
                      >
                        <ArrowDownLeft className="h-3.5 w-3.5" />
                        <span>{t.cashBoxes.depositBtn}</span>
                      </button>
                      <button
                        type="button"
                        disabled={!active}
                        onClick={() => openMoveModal(box, 'withdraw')}
                        className="inline-flex items-center justify-center gap-1 rounded-lg bg-slate-900 px-2 py-2 text-[11px] font-semibold text-white hover:bg-slate-800 disabled:opacity-40"
                      >
                        <ArrowUpRight className="h-3.5 w-3.5" />
                        <span>{t.cashBoxes.withdrawBtn}</span>
                      </button>
                      <button
                        type="button"
                        disabled={!active || activeBoxes.length < 2}
                        onClick={() => openTransferModal(box.id)}
                        className="inline-flex items-center justify-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-2 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                      >
                        <ArrowLeftRight className="h-3.5 w-3.5" />
                        <span>{t.cashBoxes.transfersCount}</span>
                      </button>
                    </div>

                    <div className="flex items-center justify-between pt-1 border-t border-slate-100 text-[11px]">
                      <button
                        type="button"
                        onClick={() => viewBoxHistory(box.id)}
                        className="inline-flex items-center gap-1 font-medium text-slate-600 hover:text-slate-900"
                      >
                        <History className="h-3.5 w-3.5" />
                        <span>{t.cashBoxes.viewHistory}</span>
                      </button>
                      <div className="flex items-center gap-3">
                        <button
                          type="button"
                          onClick={() => openEditModal(box)}
                          className="inline-flex items-center gap-1 font-medium text-slate-600 hover:text-slate-900"
                        >
                          <Edit3 className="h-3.5 w-3.5" />
                          <span>{t.editBtn}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => toggleBoxActive(box)}
                          className={`inline-flex items-center gap-1 font-medium ${
                            active
                              ? 'text-amber-700 hover:text-amber-900'
                              : 'text-emerald-700 hover:text-emerald-900'
                          }`}
                        >
                          <Power className="h-3.5 w-3.5" />
                          <span>{active ? t.cashBoxes.deactivate : t.cashBoxes.activate}</span>
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )
      ) : (
        <div className="space-y-5">
          {/* Filters */}
          <div className="rounded-xl border border-slate-200 bg-white p-4 flex flex-wrap items-end gap-3 text-xs">
            <div className="min-w-[160px]">
              <label className="block text-[11px] font-medium text-slate-600 mb-1">
                {t.nav.cashBoxes}
              </label>
              <select
                value={filterBoxId}
                onChange={(e) => {
                  setFilterBoxId(e.target.value);
                  setPage(1);
                }}
                className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs"
              >
                <option value="all">{t.cashBoxes.allBoxes}</option>
                {boxes.map((b) => (
                  <option key={b.id} value={String(b.id)}>
                    {b.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="min-w-[180px]">
              <label className="block text-[11px] font-medium text-slate-600 mb-1">
                {t.cashBoxes.type}
              </label>
              <select
                value={filterTxType}
                onChange={(e) => {
                  setFilterTxType(e.target.value);
                  setPage(1);
                }}
                className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs"
              >
                <option value="all">{t.cashBoxes.allTypes}</option>
                <option value="opening_balance">{t.cashBoxes.txTypes.opening_balance}</option>
                <option value="deposit">{t.cashBoxes.txTypes.deposit}</option>
                <option value="withdrawal">{t.cashBoxes.txTypes.withdrawal}</option>
                <option value="transfers">{t.cashBoxes.txTypes.transfers}</option>
                <option value="transfer_in">{t.cashBoxes.txTypes.transfer_in}</option>
                <option value="transfer_out">{t.cashBoxes.txTypes.transfer_out}</option>
                <option value="cashier_closing_deposit">
                  {t.cashBoxes.txTypes.cashier_closing_deposit}
                </option>
                <option value="purchase_payment">{t.cashBoxes.txTypes.purchase_payment}</option>
                <option value="expense_payment">{t.cashBoxes.txTypes.expense_payment}</option>
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-medium text-slate-600 mb-1">
                {t.cashBoxes.dateFrom}
              </label>
              <input
                type="date"
                value={filterStartDate}
                onChange={(e) => {
                  setFilterStartDate(e.target.value);
                  setPage(1);
                }}
                className="rounded-lg border border-slate-200 px-2.5 py-2 font-mono text-xs"
              />
            </div>

            <div>
              <label className="block text-[11px] font-medium text-slate-600 mb-1">
                {t.cashBoxes.dateTo}
              </label>
              <input
                type="date"
                value={filterEndDate}
                onChange={(e) => {
                  setFilterEndDate(e.target.value);
                  setPage(1);
                }}
                className="rounded-lg border border-slate-200 px-2.5 py-2 font-mono text-xs"
              />
            </div>

            <button
              type="button"
              onClick={() => {
                setFilterBoxId('all');
                setFilterTxType('all');
                setFilterStartDate('');
                setFilterEndDate('');
                setPage(1);
              }}
              className="rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-slate-600 hover:bg-slate-50"
            >
              {t.cashBoxes.resetFilters}
            </button>
          </div>

          {/* Per-box breakdown table */}
          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900">{t.cashBoxes.boxBreakdown}</h3>
              <span className="text-[11px] text-slate-500">{t.cashBoxes.periodStats}</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                  <tr>
                    <th className="px-4 py-3 text-start font-medium">{t.cashBoxes.name}</th>
                    <th className="px-4 py-3 text-start font-medium">{t.status}</th>
                    <th className="px-4 py-3 text-end font-medium">{t.cashBoxes.currentBalance}</th>
                    <th className="px-4 py-3 text-end font-medium">{t.cashBoxes.totalInflows}</th>
                    <th className="px-4 py-3 text-end font-medium">{t.cashBoxes.totalOutflows}</th>
                    <th className="px-4 py-3 text-center font-medium">{t.cashBoxes.depositsCount}</th>
                    <th className="px-4 py-3 text-center font-medium">{t.cashBoxes.withdrawalsCount}</th>
                    <th className="px-4 py-3 text-center font-medium">{t.cashBoxes.transfersCount}</th>
                    <th className="px-4 py-3 text-center font-medium">{t.cashBoxes.closingDepositsCount}</th>
                    <th className="px-4 py-3 text-center font-medium">{t.cashBoxes.purchasesCount}</th>
                    <th className="px-4 py-3 text-center font-medium">{t.cashBoxes.expensesCount}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(stats?.boxes || []).map((b) => (
                    <tr key={b.cash_box_id} className="hover:bg-slate-50">
                      <td className="px-4 py-2.5 font-semibold text-slate-900">{b.name}</td>
                      <td className="px-4 py-2.5">
                        <span
                          className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                            b.is_active === 1
                              ? 'bg-emerald-100 text-emerald-800'
                              : 'bg-slate-200 text-slate-600'
                          }`}
                        >
                          {b.is_active === 1 ? t.active : t.inactive}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 text-end font-mono font-bold tabular-nums text-slate-900">
                        {formatDZD(b.current_balance_cents, lang, currency)}
                      </td>
                      <td className="px-4 py-2.5 text-end font-mono font-semibold tabular-nums text-emerald-700">
                        +{formatDZD(b.total_inflows_cents, lang, currency)}
                      </td>
                      <td className="px-4 py-2.5 text-end font-mono font-semibold tabular-nums text-red-600">
                        -{formatDZD(b.total_outflows_cents, lang, currency)}
                      </td>
                      <td className="px-4 py-2.5 text-center font-mono tabular-nums">
                        {b.deposits_count}
                      </td>
                      <td className="px-4 py-2.5 text-center font-mono tabular-nums">
                        {b.withdrawals_count}
                      </td>
                      <td className="px-4 py-2.5 text-center font-mono tabular-nums">
                        {b.transfers_count}
                      </td>
                      <td className="px-4 py-2.5 text-center font-mono tabular-nums">
                        {b.closing_deposits_count}
                      </td>
                      <td className="px-4 py-2.5 text-center font-mono tabular-nums">
                        {b.purchases_count}
                      </td>
                      <td className="px-4 py-2.5 text-center font-mono tabular-nums">
                        {b.expenses_count}
                      </td>
                    </tr>
                  ))}
                  {(!stats || stats.boxes.length === 0) && (
                    <tr>
                      <td colSpan={11} className="py-8 text-center text-slate-400">
                        {t.noData}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Immutable Transactions Ledger */}
          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-semibold text-slate-900">{t.cashBoxes.ledgerTitle}</h3>
                <span className="font-mono text-[11px] text-slate-500">
                  ({ledger?.total || 0})
                </span>
              </div>
              <div className="inline-flex items-center gap-1.5 text-[11px] text-slate-500">
                <Lock className="h-3 w-3" />
                <span>{t.cashBoxes.immutableNotice}</span>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                  <tr>
                    <th className="px-4 py-3 text-start font-medium">{t.cashBoxes.dateTime}</th>
                    <th className="px-4 py-3 text-start font-medium">{t.cashBoxes.name}</th>
                    <th className="px-4 py-3 text-start font-medium">{t.cashBoxes.type}</th>
                    <th className="px-4 py-3 text-end font-medium">{t.cashBoxes.amount}</th>
                    <th className="px-4 py-3 text-end font-medium">
                      {t.cashBoxes.balanceBeforeAfter}
                    </th>
                    <th className="px-4 py-3 text-start font-medium">{t.cashBoxes.sourceOrDest}</th>
                    <th className="px-4 py-3 text-start font-medium">{t.cashBoxes.user}</th>
                    <th className="px-4 py-3 text-start font-medium">{t.notes}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(ledger?.items || []).map((tx) => (
                    <tr key={tx.id} className="hover:bg-slate-50">
                      <td className="px-4 py-2.5 tabular-nums text-slate-600 whitespace-nowrap">
                        {formatDateTime(tx.created_at, lang)}
                      </td>
                      <td className="px-4 py-2.5 font-semibold text-slate-900 whitespace-nowrap">
                        {tx.cash_box_name}
                      </td>
                      <td className="px-4 py-2.5 whitespace-nowrap">
                        <span
                          className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold ${txBadgeClass(tx.tx_type)}`}
                        >
                          {txTypeLabel(tx.tx_type)}
                        </span>
                      </td>
                      <td
                        className={`px-4 py-2.5 text-end font-mono font-bold tabular-nums whitespace-nowrap ${
                          tx.direction === 'in' ? 'text-emerald-700' : 'text-red-600'
                        }`}
                      >
                        {tx.direction === 'in' ? '+' : '-'}
                        {formatDZD(tx.amount_cents, lang, currency)}
                      </td>
                      <td className="px-4 py-2.5 text-end font-mono text-[11px] text-slate-500 tabular-nums whitespace-nowrap">
                        {formatDZD(tx.balance_before_cents, lang, currency)} →{' '}
                        <span className="font-semibold text-slate-800">
                          {formatDZD(tx.balance_after_cents, lang, currency)}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 text-slate-700">
                        {tx.related_cash_box_name || tx.source_label || '—'}
                      </td>
                      <td className="px-4 py-2.5 text-slate-700 whitespace-nowrap">
                        {tx.user_name_snapshot}
                      </td>
                      <td className="px-4 py-2.5 text-slate-500 max-w-[220px] truncate">
                        {tx.notes || '—'}
                      </td>
                    </tr>
                  ))}
                  {(!ledger || ledger.items.length === 0) && (
                    <tr>
                      <td colSpan={8} className="py-10 text-center text-slate-400">
                        {t.noData}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {ledger && ledger.totalPages > 1 && (
              <div className="px-5 py-3 border-t border-slate-200 flex items-center justify-between text-xs">
                <span className="text-slate-500">
                  {t.cashBoxes.pageOf} {ledger.page} / {ledger.totalPages}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={ledger.page <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    className="rounded-lg border border-slate-200 px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                  >
                    {t.cashBoxes.prev}
                  </button>
                  <button
                    type="button"
                    disabled={ledger.page >= ledger.totalPages}
                    onClick={() => setPage((p) => Math.min(ledger.totalPages, p + 1))}
                    className="rounded-lg border border-slate-200 px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                  >
                    {t.cashBoxes.next}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Create / Edit Cash Box Modal */}
      {showBoxModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form
            noValidate
            onSubmit={submitBoxForm}
            className="w-full max-w-md rounded-xl border border-slate-200 bg-white shadow-xl overflow-hidden"
          >
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
              <h3 className="text-sm font-semibold text-slate-900">
                {editingBox ? t.cashBoxes.editBox : t.cashBoxes.newBox}
              </h3>
              <button type="button" onClick={() => setShowBoxModal(false)}>
                <X className="h-4 w-4 text-slate-500" />
              </button>
            </div>
            <div className="p-5 space-y-3.5">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  {t.cashBoxes.name}
                </label>
                <input
                  type="text"
                  required
                  value={boxForm.name}
                  onChange={(e) => setBoxForm({ ...boxForm, name: e.target.value })}
                  placeholder={t.cashBoxes.namePlaceholder}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  {t.cashBoxes.description}
                </label>
                <textarea
                  rows={2}
                  value={boxForm.description}
                  onChange={(e) => setBoxForm({ ...boxForm, description: e.target.value })}
                  placeholder={t.cashBoxes.descPlaceholder}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm resize-none"
                />
              </div>

              {!editingBox && (
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    {t.cashBoxes.openingBalance}
                  </label>
                  <NumericKeypadInput
                    allowDecimal={true}
                    value={boxForm.opening_balance}
                    onChangeValue={(val) => setBoxForm({ ...boxForm, opening_balance: val })}
                    placeholder="0.00"
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm"
                  />
                </div>
              )}
            </div>
            <div className="border-t border-slate-200 px-5 py-3.5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowBoxModal(false)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium"
              >
                {t.cancelBtn}
              </button>
              <button
                type="submit"
                className="rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700"
              >
                {t.saveBtn}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Deposit / Withdraw Modal */}
      {moveModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form
            noValidate
            onSubmit={submitMove}
            className="w-full max-w-md rounded-xl border border-slate-200 bg-white shadow-xl overflow-hidden"
          >
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
              <h3 className="text-sm font-semibold text-slate-900">
                {moveModal.mode === 'deposit' ? t.cashBoxes.depositBtn : t.cashBoxes.withdrawBtn} —{' '}
                {moveModal.box.name}
              </h3>
              <button type="button" onClick={() => setMoveModal(null)}>
                <X className="h-4 w-4 text-slate-500" />
              </button>
            </div>
            <div className="p-5 space-y-3.5">
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 flex items-center justify-between text-xs">
                <span className="text-slate-600">{t.cashBoxes.currentBalance}</span>
                <span className="font-mono font-bold text-slate-900 tabular-nums">
                  {formatDZD(moveModal.box.current_balance_cents, lang, currency)}
                </span>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  {t.cashBoxes.amount}
                </label>
                <NumericKeypadInput
                  allowDecimal={true}
                  required
                  value={moveAmount}
                  onChangeValue={setMoveAmount}
                  placeholder={t.placeholders.amount}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2.5 font-mono text-base font-bold"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  {t.cashBoxes.noteOptional}
                </label>
                <input
                  type="text"
                  value={moveNotes}
                  onChange={(e) => setMoveNotes(e.target.value)}
                  placeholder={t.placeholders.notes}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                />
              </div>
            </div>
            <div className="border-t border-slate-200 px-5 py-3.5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setMoveModal(null)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium"
              >
                {t.cancelBtn}
              </button>
              <button
                type="submit"
                className={`rounded-lg px-4 py-2 text-xs font-semibold text-white ${
                  moveModal.mode === 'deposit'
                    ? 'bg-emerald-600 hover:bg-emerald-700'
                    : 'bg-slate-900 hover:bg-slate-800'
                }`}
              >
                {moveModal.mode === 'deposit' ? t.cashBoxes.depositBtn : t.cashBoxes.withdrawBtn}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Transfer Between Cash Boxes Modal */}
      {showTransferModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form
            noValidate
            onSubmit={submitTransfer}
            className="w-full max-w-md rounded-xl border border-slate-200 bg-white shadow-xl overflow-hidden"
          >
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
              <div className="flex items-center gap-2">
                <ArrowLeftRight className="h-4 w-4 text-emerald-700" />
                <h3 className="text-sm font-semibold text-slate-900">
                  {t.cashBoxes.transferBtn}
                </h3>
              </div>
              <button type="button" onClick={() => setShowTransferModal(false)}>
                <X className="h-4 w-4 text-slate-500" />
              </button>
            </div>
            <div className="p-5 space-y-3.5">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  {t.cashBoxes.sourceBox}
                </label>
                <select
                  value={transferForm.sourceId}
                  onChange={(e) => {
                    const nextSrc = e.target.value;
                    const nextDst =
                      transferForm.destId === nextSrc
                        ? String(activeBoxes.find((b) => String(b.id) !== nextSrc)?.id || '')
                        : transferForm.destId;
                    setTransferForm({ ...transferForm, sourceId: nextSrc, destId: nextDst });
                  }}
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm"
                >
                  <option value="">{t.cash.selectCashBox}</option>
                  {activeBoxes.map((b) => (
                    <option key={b.id} value={String(b.id)}>
                      {b.name} — {formatDZD(b.current_balance_cents, lang, currency)}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  {t.cashBoxes.destinationBox}
                </label>
                <select
                  value={transferForm.destId}
                  onChange={(e) => setTransferForm({ ...transferForm, destId: e.target.value })}
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm"
                >
                  <option value="">{t.cash.selectCashBox}</option>
                  {activeBoxes
                    .filter((b) => String(b.id) !== transferForm.sourceId)
                    .map((b) => (
                      <option key={b.id} value={String(b.id)}>
                        {b.name} — {formatDZD(b.current_balance_cents, lang, currency)}
                      </option>
                    ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  {t.cashBoxes.amount}
                </label>
                <NumericKeypadInput
                  allowDecimal={true}
                  required
                  value={transferForm.amount}
                  onChangeValue={(val) => setTransferForm({ ...transferForm, amount: val })}
                  placeholder={t.placeholders.amount}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2.5 font-mono text-base font-bold"
                />
              </div>

              {transferSrcBox && transferDstBox && transferAmountCents > 0 && (
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs space-y-1">
                  <div className="text-[11px] font-medium text-slate-500">
                    {t.cashBoxes.afterTransfer}
                  </div>
                  <div className="flex justify-between">
                    <span>{transferSrcBox.name}</span>
                    <span
                      className={`font-mono font-bold tabular-nums ${
                        transferSrcBox.current_balance_cents - transferAmountCents < 0
                          ? 'text-red-600'
                          : 'text-slate-900'
                      }`}
                    >
                      {formatDZD(
                        transferSrcBox.current_balance_cents - transferAmountCents,
                        lang,
                        currency
                      )}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span>{transferDstBox.name}</span>
                    <span className="font-mono font-bold text-emerald-700 tabular-nums">
                      {formatDZD(
                        transferDstBox.current_balance_cents + transferAmountCents,
                        lang,
                        currency
                      )}
                    </span>
                  </div>
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  {t.cashBoxes.noteOptional}
                </label>
                <input
                  type="text"
                  value={transferForm.notes}
                  onChange={(e) => setTransferForm({ ...transferForm, notes: e.target.value })}
                  placeholder={t.placeholders.notes}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                />
              </div>
            </div>
            <div className="border-t border-slate-200 px-5 py-3.5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowTransferModal(false)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium"
              >
                {t.cancelBtn}
              </button>
              <button
                type="submit"
                className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800"
              >
                {t.cashBoxes.transferBtn}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
