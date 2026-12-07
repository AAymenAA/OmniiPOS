import React, { useCallback, useEffect, useRef, useState } from 'react';
import { BookmarkPlus, CheckCircle2, ClipboardList, Plus, X } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { apiRequest } from '../services/api';
import type { ProductRequest } from '../types/omnipos';

export const MissingProductsFloatingWidget: React.FC = () => {
  const { user, hasPerm, lang, t, notify } = useApp();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<ProductRequest[]>([]);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [productName, setProductName] = useState('');
  const [notes, setNotes] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  const canAccess = Boolean(user) && hasPerm('products.view');

  const fetchRequests = useCallback(async () => {
    if (!canAccess) return;
    setLoading(true);
    try {
      const list = await apiRequest<ProductRequest[]>('/product-requests');
      setItems(list);
    } catch {
      // Keep current list on transient network failure
    } finally {
      setLoading(false);
    }
  }, [canAccess]);

  useEffect(() => {
    if (canAccess) {
      void fetchRequests();
    } else {
      setItems([]);
      setOpen(false);
    }
  }, [canAccess, fetchRequests]);

  useEffect(() => {
    if (!open) return;
    void fetchRequests();
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
    }, 50);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, fetchRequests]);

  if (!canAccess) return null;

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = productName.trim();
    if (!trimmedName) {
      notify('error', t.validation.requiredField);
      inputRef.current?.focus();
      return;
    }

    setSubmitting(true);
    try {
      const created = await apiRequest<ProductRequest>('/product-requests', {
        method: 'POST',
        body: JSON.stringify({
          product_name: trimmedName,
          notes: notes.trim() || undefined,
        }),
      });
      setItems((prev) => [created, ...prev]);
      setProductName('');
      setNotes('');
      notify('success', t.requests.savedToast);
      inputRef.current?.focus();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : t.validation.requiredField);
    } finally {
      setSubmitting(false);
    }
  };

  const handleMarkPurchased = async (id: number) => {
    setBusyId(id);
    try {
      await apiRequest<{ purchased: boolean; id: number }>(`/product-requests/${id}/purchased`, {
        method: 'POST',
      });
      setItems((prev) => prev.filter((item) => item.id !== id));
      notify('success', t.requests.purchasedToast);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : t.noData);
    } finally {
      setBusyId(null);
    }
  };

  const formatTimestamp = (iso: string) => {
    try {
      const normalized = iso.includes('T') ? iso : `${iso.replace(' ', 'T')}Z`;
      const date = new Date(normalized);
      if (Number.isNaN(date.getTime())) return iso;
      return date.toLocaleString(lang === 'ar' ? 'ar-DZ' : 'fr-FR', {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
    } catch {
      return iso;
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        title={t.requests.buttonTooltip}
        aria-label={t.requests.buttonTooltip}
        className="no-print absolute bottom-4 start-4 z-40 h-12 w-12 rounded-full bg-[#102D55] hover:bg-[#174A83] dark:bg-sky-600 dark:hover:bg-sky-500 text-white shadow-lg ring-2 ring-white/90 dark:ring-slate-900 flex items-center justify-center transition-transform hover:scale-105 active:scale-95 cursor-pointer"
      >
        <BookmarkPlus className="h-5 w-5 shrink-0" />
        {items.length > 0 && (
          <span className="absolute -top-1 -end-1 min-w-5 h-5 px-1 rounded-full bg-emerald-500 text-white font-mono text-[11px] font-extrabold tabular-nums flex items-center justify-center shadow-xs ring-2 ring-white dark:ring-slate-900">
            {items.length > 99 ? '99+' : items.length}
          </span>
        )}
      </button>

      {open && (
        <div
          className="no-print fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 backdrop-blur-[2px] p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="missing-products-modal-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) setOpen(false);
          }}
        >
          <div className="w-full max-w-md max-h-[85vh] rounded-2xl border border-[#D8E3F1] dark:border-slate-700 bg-white dark:bg-slate-900 shadow-2xl flex flex-col overflow-hidden">
            {/* Header */}
            <div className="shrink-0 px-5 py-4 border-b border-[#D8E3F1] dark:border-slate-700 flex items-start justify-between gap-3 bg-[#F8FBFF] dark:bg-slate-800/70">
              <div className="flex items-center gap-3 min-w-0">
                <div className="h-10 w-10 rounded-xl bg-[#EAF2FC] dark:bg-sky-900/50 border border-[#D8E3F1] dark:border-sky-800 flex items-center justify-center text-[#102D55] dark:text-sky-300 shrink-0">
                  <ClipboardList className="h-5 w-5" />
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h2
                      id="missing-products-modal-title"
                      className="text-base font-extrabold text-[#102D55] dark:text-white leading-snug"
                    >
                      {t.requests.title}
                    </h2>
                    <span className="rounded-md bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 px-2 py-0.5 font-mono text-xs font-bold text-emerald-700 dark:text-emerald-300 tabular-nums">
                      {items.length}
                    </span>
                  </div>
                  <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                    {t.requests.subtitle}
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label={t.closeBtn}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-200/70 dark:hover:bg-slate-700 hover:text-slate-700 dark:hover:text-white transition-colors cursor-pointer shrink-0"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Quick Add Form */}
            <form
              onSubmit={handleSave}
              className="shrink-0 p-4 border-b border-[#D8E3F1] dark:border-slate-700 space-y-2.5 bg-white dark:bg-slate-900"
            >
              <div>
                <label className="block text-xs font-bold text-[#102D55] dark:text-slate-200 mb-1">
                  {t.requests.productNameLabel}
                </label>
                <input
                  ref={inputRef}
                  type="text"
                  maxLength={160}
                  value={productName}
                  onChange={(e) => setProductName(e.target.value)}
                  placeholder={t.requests.productNamePlaceholder}
                  className="w-full rounded-xl border border-[#94B4D8] dark:border-slate-600 bg-white dark:bg-slate-800 px-3.5 py-2.5 text-sm font-semibold text-[#102D55] dark:text-white placeholder:text-slate-400 focus:border-[#174A83] focus:outline-none focus:ring-2 focus:ring-[#174A83]/20"
                />
              </div>

              <div className="flex items-center gap-2">
                <input
                  type="text"
                  maxLength={300}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder={t.requests.notesPlaceholder}
                  aria-label={t.requests.notesLabel}
                  className="flex-1 min-w-0 rounded-xl border border-[#D8E3F1] dark:border-slate-600 bg-[#F8FAFD] dark:bg-slate-800 px-3 py-2 text-xs text-[#102D55] dark:text-slate-100 placeholder:text-slate-400 focus:border-[#174A83] focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={submitting || !productName.trim()}
                  className="shrink-0 inline-flex items-center gap-1.5 rounded-xl bg-[#102D55] hover:bg-[#174A83] dark:bg-sky-600 dark:hover:bg-sky-500 px-4 py-2 text-xs font-bold text-white shadow-xs disabled:opacity-45 transition-colors cursor-pointer"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>{submitting ? t.loading : t.requests.saveBtn}</span>
                </button>
              </div>
            </form>

            {/* Saved Missing Products List */}
            <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-2.5 bg-slate-50/70 dark:bg-slate-950/40">
              {loading && items.length === 0 ? (
                <div className="py-8 text-center text-xs text-slate-500 dark:text-slate-400">
                  {t.loading}
                </div>
              ) : items.length === 0 ? (
                <div className="py-10 text-center space-y-2">
                  <ClipboardList className="h-9 w-9 mx-auto text-slate-300 dark:text-slate-600" />
                  <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                    {t.requests.emptyList}
                  </p>
                </div>
              ) : (
                items.map((item) => (
                  <div
                    key={item.id}
                    className="rounded-xl border border-[#D8E3F1] dark:border-slate-700 bg-white dark:bg-slate-800 p-3 shadow-2xs flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-bold text-[#102D55] dark:text-white break-words">
                        {item.product_name}
                      </div>
                      {item.notes && (
                        <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-300 break-words">
                          {item.notes}
                        </p>
                      )}
                      <div className="mt-1 flex items-center gap-1.5 text-[11px] text-slate-400 dark:text-slate-400 flex-wrap">
                        <span>
                          {t.requests.requestedBy}: {item.requested_by_name}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span dir="ltr">{formatTimestamp(item.created_at)}</span>
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={busyId === item.id}
                      onClick={() => handleMarkPurchased(item.id)}
                      className="shrink-0 inline-flex items-center gap-1.5 rounded-xl border border-emerald-600 bg-emerald-600 hover:bg-emerald-700 px-3 py-2 text-xs font-bold text-white shadow-xs disabled:opacity-50 transition-colors cursor-pointer"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                      <span>{t.requests.purchasedBtn}</span>
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
};
