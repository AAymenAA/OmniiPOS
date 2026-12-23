import React, { useCallback, useEffect, useState } from 'react';
import {
  Award,
  CreditCard,
  Edit3,
  Gift,
  History,
  Plus,
  Power,
  Printer,
  RefreshCw,
  Search,
  Settings as SettingsIcon,
  Sliders,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { Pagination } from '../components/Pagination';
import { useApp } from '../context/AppContext';
import { useRealtimeEvent } from '../hooks/useRealtimeEvent';
import { apiRequest } from '../services/api';
import type {
  LoyaltyCustomer,
  LoyaltyCustomerDetail,
  LoyaltyCustomersSummary,
  LoyaltyReward,
  LoyaltySettingsPayload,
  LoyaltyTxType,
  PaginatedLoyaltyCustomers,
} from '../types/omnipos';
import { Code128Barcode } from '../utils/barcode';
import { formatDateTime, formatDZD, inputToCents } from '../utils/format';

type ActiveTab = 'customers' | 'rewards' | 'settings';

export const LoyaltyPage: React.FC = () => {
  const { lang, t, user, settings, notify, confirmAction } = useApp();
  const currency = settings?.currency || 'DZD';
  const isAdmin = user?.role === 'admin';
  const isManagerOrAdmin = user?.role === 'admin' || user?.role === 'manager';

  const [tab, setTab] = useState<ActiveTab>('customers');
  const [customers, setCustomers] = useState<LoyaltyCustomer[]>([]);
  const [summary, setSummary] = useState<LoyaltyCustomersSummary>({
    totalCount: 0,
    activeCount: 0,
    totalPoints: 0,
    totalEarned: 0,
  });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [rewards, setRewards] = useState<LoyaltyReward[]>([]);
  const [loyaltySettings, setLoyaltySettings] = useState<LoyaltySettingsPayload>({
    loyalty_enabled: true,
    loyalty_earn_amount_dzd: 100,
    loyalty_min_redeem_points: 0,
    loyalty_point_value_cents: 0,
    loyalty_allow_earn: true,
    loyalty_allow_redeem: true,
  });
  const [pointValueInput, setPointValueInput] = useState('0');
  const [search, setSearch] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [loading, setLoading] = useState(false);

  // Customer create/edit modal
  const [showCustomerModal, setShowCustomerModal] = useState(false);
  const [editingCustomer, setEditingCustomer] = useState<LoyaltyCustomer | null>(null);
  const [customerForm, setCustomerForm] = useState({
    full_name: '',
    phone: '',
    address: '',
    card_number: '',
    card_barcode: '',
    notes: '',
  });
  const [saving, setSaving] = useState(false);

  // Printable card modal
  const [cardCustomer, setCardCustomer] = useState<LoyaltyCustomer | null>(null);

  // Reissue card modal
  const [reissueCustomer, setReissueCustomer] = useState<LoyaltyCustomer | null>(null);
  const [reissueReason, setReissueReason] = useState('');

  // History modal
  const [historyDetail, setHistoryDetail] = useState<LoyaltyCustomerDetail | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);

  // Manual adjust modal (Admin)
  const [adjustCustomer, setAdjustCustomer] = useState<LoyaltyCustomer | null>(null);
  const [adjustDelta, setAdjustDelta] = useState('');
  const [adjustNotes, setAdjustNotes] = useState('');

  // Reward modal (Admin)
  const [showRewardModal, setShowRewardModal] = useState(false);
  const [editingReward, setEditingReward] = useState<LoyaltyReward | null>(null);
  const [rewardForm, setRewardForm] = useState({
    name_fr: '',
    name_ar: '',
    description: '',
    points_cost: '',
    discount_dzd: '',
    is_active: true,
  });

  const loadCustomers = useCallback(
    async (query = appliedSearch, pageToLoad = page, sizeToLoad = pageSize) => {
      setLoading(true);
      try {
        const params = new URLSearchParams({
          paginated: 'true',
          page: String(pageToLoad),
          pageSize: String(sizeToLoad),
        });
        if (query.trim()) params.set('q', query.trim());
        const data = await apiRequest<PaginatedLoyaltyCustomers>(`/loyalty/customers?${params.toString()}`);
        setCustomers(data.items);
        setSummary(data.summary);
        setTotal(data.total);
        setTotalPages(data.totalPages);
        if (data.page !== pageToLoad) {
          setPage(data.page);
        }
      } catch (err) {
        notify('error', err instanceof Error ? err.message : t.loading);
      } finally {
        setLoading(false);
      }
    },
    [appliedSearch, notify, page, pageSize, t.loading]
  );

  const loadRewards = useCallback(async () => {
    try {
      const list = await apiRequest<LoyaltyReward[]>('/loyalty/rewards');
      setRewards(list);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : t.loading);
    }
  }, [notify, t.loading]);

  const loadSettings = useCallback(async () => {
    try {
      const data = await apiRequest<LoyaltySettingsPayload>('/loyalty/settings');
      setLoyaltySettings(data);
      setPointValueInput(String(data.loyalty_point_value_cents / 100));
    } catch (err) {
      notify('error', err instanceof Error ? err.message : t.loading);
    }
  }, [notify, t.loading]);

  const reloadAll = useCallback(() => {
    void loadCustomers(appliedSearch, page, pageSize);
    void loadRewards();
    void loadSettings();
  }, [appliedSearch, loadCustomers, loadRewards, loadSettings, page, pageSize]);

  useEffect(() => {
    void loadCustomers(appliedSearch, page, pageSize);
  }, [appliedSearch, loadCustomers, page, pageSize]);

  useEffect(() => {
    void loadRewards();
    void loadSettings();
  }, [loadRewards, loadSettings]);

  useRealtimeEvent('loyalty:changed', () => {
    void loadCustomers(appliedSearch, page, pageSize);
    void loadRewards();
    void loadSettings();
    if (historyDetail?.customer.id) {
      apiRequest<LoyaltyCustomerDetail>(`/loyalty/customers/${historyDetail.customer.id}`)
        .then(setHistoryDetail)
        .catch(() => {});
    }
  });

  const openNewCustomer = () => {
    setEditingCustomer(null);
    setCustomerForm({
      full_name: '',
      phone: '',
      address: '',
      card_number: '',
      card_barcode: '',
      notes: '',
    });
    setShowCustomerModal(true);
  };

  const openEditCustomer = (customer: LoyaltyCustomer) => {
    setEditingCustomer(customer);
    setCustomerForm({
      full_name: customer.full_name,
      phone: customer.phone,
      address: customer.address || '',
      card_number: customer.card_number,
      card_barcode: customer.card_barcode,
      notes: customer.notes || '',
    });
    setShowCustomerModal(true);
  };

  const handleSaveCustomer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!customerForm.full_name.trim() || !customerForm.phone.trim()) return;
    setSaving(true);
    try {
      if (editingCustomer) {
        await apiRequest(`/loyalty/customers/${editingCustomer.id}`, {
          method: 'PUT',
          body: JSON.stringify({
            full_name: customerForm.full_name.trim(),
            phone: customerForm.phone.trim(),
            address: customerForm.address.trim() || null,
            card_number: customerForm.card_number.trim() || undefined,
            notes: customerForm.notes.trim() || null,
          }),
        });
      } else {
        await apiRequest('/loyalty/customers', {
          method: 'POST',
          body: JSON.stringify({
            full_name: customerForm.full_name.trim(),
            phone: customerForm.phone.trim(),
            address: customerForm.address.trim() || null,
            card_number: customerForm.card_number.trim() || null,
            card_barcode: customerForm.card_barcode.trim() || null,
            notes: customerForm.notes.trim() || null,
          }),
        });
      }
      setShowCustomerModal(false);
      notify('success', t.saveBtn);
      await loadCustomers();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : t.saveBtn);
    } finally {
      setSaving(false);
    }
  };

  const handleToggleCustomerActive = async (customer: LoyaltyCustomer) => {
    if (!isManagerOrAdmin) return;
    try {
      await apiRequest(`/loyalty/customers/${customer.id}`, {
        method: 'PUT',
        body: JSON.stringify({ is_active: customer.is_active === 1 ? 0 : 1 }),
      });
      notify('success', t.saveBtn);
      await loadCustomers();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : t.saveBtn);
    }
  };

  const handleReissueCard = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reissueCustomer) return;
    setSaving(true);
    try {
      const updated = await apiRequest<LoyaltyCustomer>(
        `/loyalty/customers/${reissueCustomer.id}/reissue`,
        {
          method: 'POST',
          body: JSON.stringify({ reason: reissueReason.trim() || undefined }),
        }
      );
      setReissueCustomer(null);
      setReissueReason('');
      setCardCustomer(updated);
      notify('success', t.saveBtn);
      await loadCustomers();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : t.saveBtn);
    } finally {
      setSaving(false);
    }
  };

  const openHistory = async (customer: LoyaltyCustomer) => {
    setHistoryLoading(true);
    setHistoryDetail({ customer, transactions: [] });
    try {
      const detail = await apiRequest<LoyaltyCustomerDetail>(`/loyalty/customers/${customer.id}`);
      setHistoryDetail(detail);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : t.loading);
      setHistoryDetail(null);
    } finally {
      setHistoryLoading(false);
    }
  };

  const handleAdjustPoints = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adjustCustomer) return;
    const delta = Math.trunc(Number(adjustDelta));
    if (!Number.isFinite(delta) || delta === 0 || !adjustNotes.trim()) return;
    setSaving(true);
    try {
      const detail = await apiRequest<LoyaltyCustomerDetail>(
        `/loyalty/customers/${adjustCustomer.id}/adjust`,
        {
          method: 'POST',
          body: JSON.stringify({ points_delta: delta, notes: adjustNotes.trim() }),
        }
      );
      setAdjustCustomer(null);
      setAdjustDelta('');
      setAdjustNotes('');
      if (historyDetail?.customer.id === detail.customer.id) {
        setHistoryDetail(detail);
      }
      notify('success', t.saveBtn);
      await loadCustomers();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : t.saveBtn);
    } finally {
      setSaving(false);
    }
  };

  const openNewReward = () => {
    setEditingReward(null);
    setRewardForm({
      name_fr: '',
      name_ar: '',
      description: '',
      points_cost: '',
      discount_dzd: '',
      is_active: true,
    });
    setShowRewardModal(true);
  };

  const openEditReward = (reward: LoyaltyReward) => {
    setEditingReward(reward);
    setRewardForm({
      name_fr: reward.name_fr,
      name_ar: reward.name_ar,
      description: reward.description || '',
      points_cost: String(reward.points_cost),
      discount_dzd: String(reward.discount_cents / 100),
      is_active: reward.is_active === 1,
    });
    setShowRewardModal(true);
  };

  const handleSaveReward = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const payload = {
        name_fr: rewardForm.name_fr.trim(),
        name_ar: rewardForm.name_ar.trim() || rewardForm.name_fr.trim(),
        description: rewardForm.description.trim() || null,
        points_cost: Math.floor(Number(rewardForm.points_cost)),
        discount_cents: inputToCents(rewardForm.discount_dzd),
        is_active: rewardForm.is_active ? 1 : 0,
      };
      if (editingReward) {
        await apiRequest(`/loyalty/rewards/${editingReward.id}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
      } else {
        await apiRequest('/loyalty/rewards', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
      }
      setShowRewardModal(false);
      notify('success', t.saveBtn);
      await loadRewards();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : t.saveBtn);
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteReward = (reward: LoyaltyReward) => {
    confirmAction({
      message: t.loyalty.deleteRewardConfirm,
      onConfirm: async () => {
        try {
          await apiRequest(`/loyalty/rewards/${reward.id}`, { method: 'DELETE' });
          notify('success', t.deleteBtn);
          await loadRewards();
        } catch (err) {
          notify('error', err instanceof Error ? err.message : t.deleteBtn);
        }
      },
    });
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin) return;
    setSaving(true);
    try {
      const updated = await apiRequest<LoyaltySettingsPayload>('/loyalty/settings', {
        method: 'PUT',
        body: JSON.stringify({
          loyalty_enabled: loyaltySettings.loyalty_enabled,
          loyalty_allow_earn: loyaltySettings.loyalty_allow_earn,
          loyalty_allow_redeem: loyaltySettings.loyalty_allow_redeem,
          loyalty_earn_amount_dzd: Math.max(1, Math.floor(Number(loyaltySettings.loyalty_earn_amount_dzd) || 100)),
          loyalty_min_redeem_points: Math.max(0, Math.floor(Number(loyaltySettings.loyalty_min_redeem_points) || 0)),
          loyalty_point_value_cents: Math.max(0, inputToCents(pointValueInput)),
        }),
      });
      setLoyaltySettings(updated);
      setPointValueInput(String(updated.loyalty_point_value_cents / 100));
      notify('success', t.loyalty.settingsSaved);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : t.saveBtn);
    } finally {
      setSaving(false);
    }
  };

  const txTypeLabel = (type: LoyaltyTxType): string => {
    return t.loyalty.txTypes[type] || type;
  };

  const txBadgeClass = (type: LoyaltyTxType, delta: number): string => {
    if (type === 'card_reissue') return 'bg-slate-100 text-slate-700';
    if (delta > 0) return 'bg-emerald-50 text-emerald-700';
    if (delta < 0) return 'bg-rose-50 text-rose-700';
    return 'bg-slate-100 text-slate-700';
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="no-print flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900 flex items-center gap-2">
            <CreditCard className="h-5 w-5 text-emerald-600" />
            {t.loyalty.title}
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">{t.loyalty.subtitle}</p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={reloadAll}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            {lang === 'ar' ? 'تحديث' : 'Actualiser'}
          </button>
          {tab === 'customers' && (
            <button
              type="button"
              onClick={openNewCustomer}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-700"
            >
              <Plus className="h-4 w-4" />
              {t.loyalty.newCustomer}
            </button>
          )}
          {tab === 'rewards' && isAdmin && (
            <button
              type="button"
              onClick={openNewReward}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-700"
            >
              <Plus className="h-4 w-4" />
              {t.loyalty.newReward}
            </button>
          )}
        </div>
      </div>

      {/* Summary cards */}
      <div className="no-print grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>{t.loyalty.tabCustomers}</span>
            <Users className="h-4 w-4 text-sky-600" />
          </div>
          <div className="mt-1 text-2xl font-bold text-slate-900 tabular-nums">
            {summary.activeCount}
            <span className="ms-1.5 text-xs font-normal text-slate-400">/ {summary.totalCount}</span>
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>{t.loyalty.pointsBalance}</span>
            <Award className="h-4 w-4 text-emerald-600" />
          </div>
          <div className="mt-1 text-2xl font-bold text-emerald-700 tabular-nums">
            {summary.totalPoints.toLocaleString()} {t.loyalty.points}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>{t.loyalty.totalEarned}</span>
            <Gift className="h-4 w-4 text-amber-600" />
          </div>
          <div className="mt-1 text-2xl font-bold text-slate-900 tabular-nums">
            {summary.totalEarned.toLocaleString()} {t.loyalty.points}
          </div>
        </div>
      </div>

      {/* Tabs */}
      <div className="no-print flex items-center gap-1 rounded-xl border border-slate-200 bg-white p-1 w-fit">
        <button
          type="button"
          onClick={() => setTab('customers')}
          className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors ${
            tab === 'customers' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'
          }`}
        >
          <Users className="h-3.5 w-3.5" />
          {t.loyalty.tabCustomers}
        </button>
        <button
          type="button"
          onClick={() => setTab('rewards')}
          className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors ${
            tab === 'rewards' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'
          }`}
        >
          <Gift className="h-3.5 w-3.5" />
          {t.loyalty.tabRewards}
        </button>
        {isAdmin && (
          <button
            type="button"
            onClick={() => setTab('settings')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors ${
              tab === 'settings' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            <SettingsIcon className="h-3.5 w-3.5" />
            {t.loyalty.tabSettings}
          </button>
        )}
      </div>

      {/* Customers Tab */}
      {tab === 'customers' && (
        <div className="no-print rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="p-3 border-b border-slate-100 flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[220px]">
              <Search className="h-4 w-4 text-slate-400 absolute start-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    setPage(1);
                    setAppliedSearch(search);
                    void loadCustomers(search, 1, pageSize);
                  }
                }}
                placeholder={t.loyalty.searchPlaceholder}
                className="w-full rounded-lg border border-slate-200 ps-9 pe-3 py-2 text-xs focus:border-emerald-500 focus:outline-none"
              />
            </div>
            <button
              type="button"
              onClick={() => {
                setPage(1);
                setAppliedSearch(search);
                void loadCustomers(search, 1, pageSize);
              }}
              className="rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800"
            >
              {t.loyalty.posFindCustomer}
            </button>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                <tr>
                  <th className="text-start px-3 py-2.5 font-semibold">{t.loyalty.fullName}</th>
                  <th className="text-start px-3 py-2.5 font-semibold">{t.loyalty.phone}</th>
                  <th className="text-start px-3 py-2.5 font-semibold">{t.loyalty.cardNumber}</th>
                  <th className="text-start px-3 py-2.5 font-semibold">{t.loyalty.cardBarcode}</th>
                  <th className="text-end px-3 py-2.5 font-semibold">{t.loyalty.pointsBalance}</th>
                  <th className="text-center px-3 py-2.5 font-semibold">{t.status}</th>
                  <th className="text-end px-3 py-2.5 font-semibold">{t.actions}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loading && customers.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-10 text-center text-slate-400">
                      {t.loading}
                    </td>
                  </tr>
                ) : customers.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-10 text-center text-slate-400">
                      {t.loyalty.noCustomers}
                    </td>
                  </tr>
                ) : (
                  customers.map((c) => (
                    <tr key={c.id} className={c.is_active === 1 ? 'hover:bg-slate-50/70' : 'bg-slate-50 text-slate-400'}>
                      <td className="px-3 py-2.5 font-semibold text-slate-900">
                        <div>{c.full_name}</div>
                        {c.address && <div className="text-[11px] font-normal text-slate-500">{c.address}</div>}
                      </td>
                      <td className="px-3 py-2.5 font-mono" dir="ltr">{c.phone}</td>
                      <td className="px-3 py-2.5 font-mono font-semibold text-slate-700" dir="ltr">{c.card_number}</td>
                      <td className="px-3 py-2.5 font-mono text-slate-600" dir="ltr">{c.card_barcode}</td>
                      <td className="px-3 py-2.5 text-end font-bold text-emerald-700 tabular-nums">
                        {c.points_balance.toLocaleString()} {t.loyalty.points}
                      </td>
                      <td className="px-3 py-2.5 text-center">
                        <span
                          className={`inline-flex rounded px-2 py-0.5 text-[11px] font-medium ${
                            c.is_active === 1
                              ? 'bg-emerald-50 text-emerald-700'
                              : 'bg-slate-200 text-slate-600'
                          }`}
                        >
                          {c.is_active === 1 ? t.loyalty.active : t.loyalty.inactive}
                        </span>
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="flex items-center justify-end gap-1">
                          <button
                            type="button"
                            onClick={() => setCardCustomer(c)}
                            title={t.loyalty.viewCard}
                            className="rounded-lg p-1.5 text-sky-600 hover:bg-sky-50"
                          >
                            <CreditCard className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void openHistory(c)}
                            title={t.loyalty.viewHistory}
                            className="rounded-lg p-1.5 text-slate-600 hover:bg-slate-100"
                          >
                            <History className="h-3.5 w-3.5" />
                          </button>
                          {isAdmin && (
                            <button
                              type="button"
                              onClick={() => {
                                setAdjustCustomer(c);
                                setAdjustDelta('');
                                setAdjustNotes('');
                              }}
                              title={t.loyalty.adjustPoints}
                              className="rounded-lg p-1.5 text-amber-600 hover:bg-amber-50"
                            >
                              <Sliders className="h-3.5 w-3.5" />
                            </button>
                          )}
                          {isManagerOrAdmin && (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  setReissueCustomer(c);
                                  setReissueReason('');
                                }}
                                title={t.loyalty.reissueCard}
                                className="rounded-lg p-1.5 text-[#174A83] dark:text-sky-400 hover:bg-blue-50 dark:hover:bg-slate-800 transition-colors"
                              >
                                <RefreshCw className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => openEditCustomer(c)}
                                title={t.editBtn}
                                className="rounded-lg p-1.5 text-slate-600 hover:bg-slate-100"
                              >
                                <Edit3 className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleToggleCustomerActive(c)}
                                title={c.is_active === 1 ? t.loyalty.deactivate : t.loyalty.activate}
                                className={`rounded-lg p-1.5 ${
                                  c.is_active === 1
                                    ? 'text-rose-600 hover:bg-rose-50'
                                    : 'text-emerald-600 hover:bg-emerald-50'
                                }`}
                              >
                                <Power className="h-3.5 w-3.5" />
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          <Pagination
            page={page}
            totalPages={totalPages}
            total={total}
            pageSize={pageSize}
            loading={loading}
            onPageChange={setPage}
            onPageSizeChange={(size) => {
              setPageSize(size);
              setPage(1);
            }}
          />
        </div>
      )}

      {/* Rewards Tab */}
      {tab === 'rewards' && (
        <div className="no-print grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
          {rewards.length === 0 ? (
            <div className="col-span-full rounded-xl border border-slate-200 bg-white p-10 text-center text-xs text-slate-400">
              {t.loyalty.noRewards}
            </div>
          ) : (
            rewards.map((r) => (
              <div
                key={r.id}
                className={`rounded-xl border bg-white p-4 flex flex-col justify-between gap-3 ${
                  r.is_active === 1 ? 'border-slate-200' : 'border-slate-200 opacity-60'
                }`}
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div className="font-bold text-sm text-slate-900">
                      {lang === 'ar' ? r.name_ar : r.name_fr}
                    </div>
                    <span className="rounded bg-amber-50 px-2 py-0.5 text-[11px] font-bold text-amber-700 tabular-nums">
                      {r.points_cost} {t.loyalty.points}
                    </span>
                  </div>
                  {r.description && <p className="text-xs text-slate-500 mt-1">{r.description}</p>}
                  <div className="mt-2 text-xs font-semibold text-emerald-700">
                    {t.loyalty.discountAmount}: {formatDZD(r.discount_cents, lang, currency)}
                  </div>
                </div>
                {isAdmin && (
                  <div className="flex items-center justify-end gap-1 pt-2 border-t border-slate-100">
                    <button
                      type="button"
                      onClick={() => openEditReward(r)}
                      className="rounded-lg p-1.5 text-slate-600 hover:bg-slate-100"
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeleteReward(r)}
                      className="rounded-lg p-1.5 text-rose-600 hover:bg-rose-50"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      )}

      {/* Settings Tab (Admin) */}
      {tab === 'settings' && isAdmin && (
        <form
          onSubmit={handleSaveSettings}
          className="no-print max-w-2xl rounded-xl border border-slate-200 bg-white p-5 space-y-4"
        >
          <h2 className="text-sm font-bold text-slate-900">{t.loyalty.settingsTitle}</h2>

          <div className="space-y-2.5">
            <label className="flex items-center justify-between rounded-lg border border-slate-200 px-3.5 py-2.5 cursor-pointer">
              <span className="text-xs font-semibold text-slate-800">{t.loyalty.enableSystem}</span>
              <input
                type="checkbox"
                checked={loyaltySettings.loyalty_enabled}
                onChange={(e) =>
                  setLoyaltySettings((prev) => ({ ...prev, loyalty_enabled: e.target.checked }))
                }
                className="h-4 w-4 accent-emerald-600"
              />
            </label>
            <label className="flex items-center justify-between rounded-lg border border-slate-200 px-3.5 py-2.5 cursor-pointer">
              <span className="text-xs font-semibold text-slate-800">{t.loyalty.allowEarn}</span>
              <input
                type="checkbox"
                checked={loyaltySettings.loyalty_allow_earn}
                onChange={(e) =>
                  setLoyaltySettings((prev) => ({ ...prev, loyalty_allow_earn: e.target.checked }))
                }
                className="h-4 w-4 accent-emerald-600"
              />
            </label>
            <label className="flex items-center justify-between rounded-lg border border-slate-200 px-3.5 py-2.5 cursor-pointer">
              <span className="text-xs font-semibold text-slate-800">{t.loyalty.allowRedeem}</span>
              <input
                type="checkbox"
                checked={loyaltySettings.loyalty_allow_redeem}
                onChange={(e) =>
                  setLoyaltySettings((prev) => ({ ...prev, loyalty_allow_redeem: e.target.checked }))
                }
                className="h-4 w-4 accent-emerald-600"
              />
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                {t.loyalty.earnAmountLabel}
              </label>
              <input
                type="number"
                min={1}
                step={1}
                value={loyaltySettings.loyalty_earn_amount_dzd}
                onChange={(e) =>
                  setLoyaltySettings((prev) => ({
                    ...prev,
                    loyalty_earn_amount_dzd: Number(e.target.value),
                  }))
                }
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs"
              />
              <p className="text-[11px] text-slate-500 mt-1">{t.loyalty.earnAmountHint}</p>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                {t.loyalty.minRedeemLabel}
              </label>
              <input
                type="number"
                min={0}
                step={1}
                value={loyaltySettings.loyalty_min_redeem_points}
                onChange={(e) =>
                  setLoyaltySettings((prev) => ({
                    ...prev,
                    loyalty_min_redeem_points: Number(e.target.value),
                  }))
                }
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                {t.loyalty.pointValueLabel}
              </label>
              <input
                type="number"
                min={0}
                step="0.01"
                value={pointValueInput}
                onChange={(e) => setPointValueInput(e.target.value)}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs"
              />
              <p className="text-[11px] text-slate-500 mt-1">{t.loyalty.pointValueHint}</p>
            </div>
          </div>

          <div className="pt-2">
            <button
              type="submit"
              disabled={saving}
              className="rounded-lg bg-emerald-600 px-5 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              {saving ? t.loading : t.saveBtn}
            </button>
          </div>
        </form>
      )}

      {/* Customer Add / Edit Modal */}
      {showCustomerModal && (
        <div className="no-print fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4">
          <form
            onSubmit={handleSaveCustomer}
            className="w-full max-w-md rounded-xl bg-white border border-slate-200 shadow-xl overflow-hidden"
          >
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
              <h3 className="text-sm font-bold text-slate-900">
                {editingCustomer ? t.loyalty.editCustomer : t.loyalty.newCustomer}
              </h3>
              <button
                type="button"
                onClick={() => setShowCustomerModal(false)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-5 space-y-3 text-xs">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">{t.loyalty.fullName} *</label>
                <input
                  type="text"
                  required
                  value={customerForm.full_name}
                  onChange={(e) => setCustomerForm((p) => ({ ...p, full_name: e.target.value }))}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">{t.loyalty.phone} *</label>
                <input
                  type="text"
                  required
                  dir="ltr"
                  value={customerForm.phone}
                  onChange={(e) => setCustomerForm((p) => ({ ...p, phone: e.target.value }))}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">{t.loyalty.address}</label>
                <input
                  type="text"
                  value={customerForm.address}
                  onChange={(e) => setCustomerForm((p) => ({ ...p, address: e.target.value }))}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">{t.loyalty.cardNumber}</label>
                  <input
                    type="text"
                    dir="ltr"
                    value={customerForm.card_number}
                    onChange={(e) => setCustomerForm((p) => ({ ...p, card_number: e.target.value }))}
                    placeholder={t.loyalty.cardNumberHint}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono"
                  />
                </div>
                {!editingCustomer && (
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">{t.loyalty.cardBarcode}</label>
                    <input
                      type="text"
                      dir="ltr"
                      value={customerForm.card_barcode}
                      onChange={(e) => setCustomerForm((p) => ({ ...p, card_barcode: e.target.value }))}
                      placeholder={t.loyalty.cardBarcodeHint}
                      className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono"
                    />
                  </div>
                )}
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">{t.loyalty.notes}</label>
                <textarea
                  rows={2}
                  value={customerForm.notes}
                  onChange={(e) => setCustomerForm((p) => ({ ...p, notes: e.target.value }))}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2"
                />
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 border-t border-slate-200 px-5 py-3">
              <button
                type="button"
                onClick={() => setShowCustomerModal(false)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                {t.cancelBtn}
              </button>
              <button
                type="submit"
                disabled={saving}
                className="rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                {saving ? t.loading : t.saveBtn}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Printable Loyalty Card Modal */}
      {cardCustomer && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 print:static print:bg-transparent print:p-0">
          <div className="w-full max-w-md rounded-xl bg-white border border-slate-200 shadow-xl overflow-hidden print:border-0 print:shadow-none">
            <div className="no-print flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
              <h3 className="text-sm font-bold text-slate-900">{t.loyalty.viewCard}</h3>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
                >
                  <Printer className="h-3.5 w-3.5" />
                  {t.loyalty.printCard}
                </button>
                <button
                  type="button"
                  onClick={() => setCardCustomer(null)}
                  className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            <div className="p-6 flex justify-center bg-slate-100 print:bg-white print:p-0">
              <div className="w-[340px] rounded-2xl bg-gradient-to-br from-slate-900 via-slate-800 to-emerald-900 text-white p-5 shadow-lg print:shadow-none print:border print:border-slate-300">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-[11px] uppercase tracking-wider text-emerald-300 font-semibold">
                      {settings?.store_name || 'OmniPOS Market'}
                    </div>
                    <div className="text-base font-bold mt-0.5">{t.nav.loyalty}</div>
                  </div>
                  <div className="text-end">
                    <div className="text-[10px] text-slate-300">{t.loyalty.pointsBalance}</div>
                    <div className="text-lg font-extrabold text-emerald-300 tabular-nums">
                      {cardCustomer.points_balance.toLocaleString()} {t.loyalty.points}
                    </div>
                  </div>
                </div>

                <div className="mt-4 pt-3 border-t border-white/15">
                  <div className="text-sm font-bold">{cardCustomer.full_name}</div>
                  <div className="flex items-center justify-between text-xs text-slate-300 mt-1">
                    <span className="font-mono" dir="ltr">{cardCustomer.card_number}</span>
                    <span className="font-mono" dir="ltr">{cardCustomer.phone}</span>
                  </div>
                </div>

                <div className="mt-4 flex justify-center">
                  <Code128Barcode value={cardCustomer.card_barcode} height={54} showText />
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Reissue Lost Card Modal */}
      {reissueCustomer && (
        <div className="no-print fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4">
          <form
            onSubmit={handleReissueCard}
            className="w-full max-w-md rounded-xl bg-white border border-slate-200 shadow-xl overflow-hidden"
          >
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
              <h3 className="text-sm font-bold text-slate-900">{t.loyalty.reissueConfirmTitle}</h3>
              <button
                type="button"
                onClick={() => setReissueCustomer(null)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-5 space-y-3 text-xs">
              <p className="text-slate-600">{t.loyalty.reissueConfirmDesc}</p>
              <div className="rounded-lg bg-slate-50 border border-slate-200 p-3">
                <div className="font-bold text-slate-900">{reissueCustomer.full_name}</div>
                <div className="text-slate-600 mt-0.5 font-mono" dir="ltr">
                  {reissueCustomer.card_number} — {reissueCustomer.points_balance} {t.loyalty.points}
                </div>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">{t.loyalty.reissueReason}</label>
                <input
                  type="text"
                  value={reissueReason}
                  onChange={(e) => setReissueReason(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2"
                />
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 border-t border-slate-200 px-5 py-3">
              <button
                type="button"
                onClick={() => setReissueCustomer(null)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700"
              >
                {t.cancelBtn}
              </button>
              <button
                type="submit"
                disabled={saving}
                className="rounded-lg bg-[#174A83] px-4 py-2 text-xs font-semibold text-white hover:bg-[#102D55] transition-colors"
              >
                {t.loyalty.reissueCard}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Manual Points Adjust Modal (Admin) */}
      {adjustCustomer && (
        <div className="no-print fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4">
          <form
            onSubmit={handleAdjustPoints}
            className="w-full max-w-md rounded-xl bg-white border border-slate-200 shadow-xl overflow-hidden"
          >
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
              <h3 className="text-sm font-bold text-slate-900">{t.loyalty.adjustPoints}</h3>
              <button
                type="button"
                onClick={() => setAdjustCustomer(null)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-5 space-y-3 text-xs">
              <div className="rounded-lg bg-slate-50 border border-slate-200 p-3 flex items-center justify-between">
                <span className="font-bold text-slate-900">{adjustCustomer.full_name}</span>
                <span className="font-bold text-emerald-700 tabular-nums">
                  {adjustCustomer.points_balance} {t.loyalty.points}
                </span>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">{t.loyalty.adjustDelta} *</label>
                <input
                  type="number"
                  required
                  step={1}
                  value={adjustDelta}
                  onChange={(e) => setAdjustDelta(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">{t.loyalty.adjustReason} *</label>
                <textarea
                  rows={2}
                  required
                  value={adjustNotes}
                  onChange={(e) => setAdjustNotes(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2"
                />
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 border-t border-slate-200 px-5 py-3">
              <button
                type="button"
                onClick={() => setAdjustCustomer(null)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700"
              >
                {t.cancelBtn}
              </button>
              <button
                type="submit"
                disabled={saving}
                className="rounded-lg bg-amber-600 px-4 py-2 text-xs font-semibold text-white hover:bg-amber-700"
              >
                {t.saveBtn}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* History Ledger Modal */}
      {historyDetail && (
        <div className="no-print fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4">
          <div className="w-full max-w-4xl max-h-[85vh] flex flex-col rounded-xl bg-white border border-slate-200 shadow-xl overflow-hidden">
            <div className="shrink-0 flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  {t.loyalty.historyTitle} — {historyDetail.customer.full_name}
                </h3>
                <div className="text-xs text-slate-500 mt-0.5 font-mono" dir="ltr">
                  {historyDetail.customer.card_number} • {historyDetail.customer.points_balance}{' '}
                  {t.loyalty.points}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setHistoryDetail(null)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 min-h-0 overflow-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 text-slate-600 border-b border-slate-200 sticky top-0">
                  <tr>
                    <th className="text-start px-3 py-2 font-semibold">{t.loyalty.colDate}</th>
                    <th className="text-start px-3 py-2 font-semibold">{t.loyalty.colType}</th>
                    <th className="text-start px-3 py-2 font-semibold">{t.loyalty.colRef}</th>
                    <th className="text-end px-3 py-2 font-semibold">{t.loyalty.colEligible}</th>
                    <th className="text-end px-3 py-2 font-semibold">{t.loyalty.colDelta}</th>
                    <th className="text-end px-3 py-2 font-semibold">{t.loyalty.colBalance}</th>
                    <th className="text-start px-3 py-2 font-semibold">{t.loyalty.colUser}</th>
                    <th className="text-start px-3 py-2 font-semibold">{t.loyalty.colNotes}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {historyLoading ? (
                    <tr>
                      <td colSpan={8} className="py-10 text-center text-slate-400">
                        {t.loading}
                      </td>
                    </tr>
                  ) : historyDetail.transactions.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-10 text-center text-slate-400">
                        {t.loyalty.noHistory}
                      </td>
                    </tr>
                  ) : (
                    historyDetail.transactions.map((tx) => (
                      <tr key={tx.id}>
                        <td className="px-3 py-2 whitespace-nowrap text-slate-600">
                          {formatDateTime(tx.created_at, lang)}
                        </td>
                        <td className="px-3 py-2">
                          <span
                            className={`inline-flex rounded px-2 py-0.5 text-[11px] font-medium ${txBadgeClass(
                              tx.tx_type,
                              tx.points_delta
                            )}`}
                          >
                            {txTypeLabel(tx.tx_type)}
                          </span>
                        </td>
                        <td className="px-3 py-2 font-mono text-slate-700" dir="ltr">
                          {tx.reference_label || '—'}
                        </td>
                        <td className="px-3 py-2 text-end tabular-nums text-slate-700">
                          {tx.eligible_amount_cents > 0
                            ? formatDZD(tx.eligible_amount_cents, lang, currency)
                            : '—'}
                        </td>
                        <td
                          className={`px-3 py-2 text-end font-bold tabular-nums ${
                            tx.points_delta > 0
                              ? 'text-emerald-700'
                              : tx.points_delta < 0
                              ? 'text-rose-700'
                              : 'text-slate-500'
                          }`}
                          dir="ltr"
                        >
                          {tx.points_delta > 0 ? `+${tx.points_delta}` : tx.points_delta}
                        </td>
                        <td className="px-3 py-2 text-end font-semibold tabular-nums">
                          {tx.balance_after}
                        </td>
                        <td className="px-3 py-2 text-slate-600">{tx.user_name_snapshot}</td>
                        <td className="px-3 py-2 text-slate-500">{tx.notes || '—'}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Reward Add / Edit Modal */}
      {showRewardModal && (
        <div className="no-print fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4">
          <form
            onSubmit={handleSaveReward}
            className="w-full max-w-md rounded-xl bg-white border border-slate-200 shadow-xl overflow-hidden"
          >
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
              <h3 className="text-sm font-bold text-slate-900">
                {editingReward ? t.loyalty.editReward : t.loyalty.newReward}
              </h3>
              <button
                type="button"
                onClick={() => setShowRewardModal(false)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-5 space-y-3 text-xs">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">{t.loyalty.rewardNameFr} *</label>
                <input
                  type="text"
                  required
                  value={rewardForm.name_fr}
                  onChange={(e) => setRewardForm((p) => ({ ...p, name_fr: e.target.value }))}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">{t.loyalty.rewardNameAr}</label>
                <input
                  type="text"
                  value={rewardForm.name_ar}
                  onChange={(e) => setRewardForm((p) => ({ ...p, name_ar: e.target.value }))}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">{t.loyalty.pointsCost} *</label>
                  <input
                    type="number"
                    min={1}
                    required
                    value={rewardForm.points_cost}
                    onChange={(e) => setRewardForm((p) => ({ ...p, points_cost: e.target.value }))}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">{t.loyalty.discountAmount} *</label>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    required
                    value={rewardForm.discount_dzd}
                    onChange={(e) => setRewardForm((p) => ({ ...p, discount_dzd: e.target.value }))}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2"
                  />
                </div>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">{t.loyalty.rewardDesc}</label>
                <textarea
                  rows={2}
                  value={rewardForm.description}
                  onChange={(e) => setRewardForm((p) => ({ ...p, description: e.target.value }))}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2"
                />
              </div>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={rewardForm.is_active}
                  onChange={(e) => setRewardForm((p) => ({ ...p, is_active: e.target.checked }))}
                  className="h-4 w-4 accent-emerald-600"
                />
                <span className="font-semibold text-slate-700">{t.loyalty.active}</span>
              </label>
            </div>
            <div className="flex items-center justify-end gap-2 border-t border-slate-200 px-5 py-3">
              <button
                type="button"
                onClick={() => setShowRewardModal(false)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700"
              >
                {t.cancelBtn}
              </button>
              <button
                type="submit"
                disabled={saving}
                className="rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700"
              >
                {saving ? t.loading : t.saveBtn}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
