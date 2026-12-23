import React, { useMemo } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useApp } from '../context/AppContext';

export const DEFAULT_PAGE_SIZE_OPTIONS = [10, 20, 50, 100] as const;

interface PaginationProps {
  page: number;
  totalPages: number;
  total: number;
  pageSize: number;
  pageSizeOptions?: readonly number[];
  loading?: boolean;
  onPageChange: (page: number) => void;
  onPageSizeChange: (pageSize: number) => void;
}

type PageToken = number | 'ellipsis-start' | 'ellipsis-end';

function buildPageTokens(currentPage: number, totalPages: number): PageToken[] {
  if (totalPages <= 7) {
    return Array.from({ length: totalPages }, (_, idx) => idx + 1);
  }

  const tokens: PageToken[] = [1];
  const windowStart = Math.max(2, currentPage - 1);
  const windowEnd = Math.min(totalPages - 1, currentPage + 1);

  if (windowStart > 2) {
    tokens.push('ellipsis-start');
  }

  for (let p = windowStart; p <= windowEnd; p += 1) {
    tokens.push(p);
  }

  if (windowEnd < totalPages - 1) {
    tokens.push('ellipsis-end');
  }

  tokens.push(totalPages);
  return tokens;
}

export const Pagination: React.FC<PaginationProps> = ({
  page,
  totalPages,
  total,
  pageSize,
  pageSizeOptions = DEFAULT_PAGE_SIZE_OPTIONS,
  loading = false,
  onPageChange,
  onPageSizeChange,
}) => {
  const { t } = useApp();

  const safeTotalPages = Math.max(1, totalPages);
  const safePage = Math.min(Math.max(1, page), safeTotalPages);
  const startItem = total === 0 ? 0 : (safePage - 1) * pageSize + 1;
  const endItem = total === 0 ? 0 : Math.min(total, safePage * pageSize);

  const tokens = useMemo(
    () => buildPageTokens(safePage, safeTotalPages),
    [safePage, safeTotalPages]
  );

  if (total === 0) {
    return null;
  }

  return (
    <div className="border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0f172a] px-4 py-3 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 text-xs text-slate-600 dark:text-slate-300">
      {/* Info & Page Size */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <span className="tabular-nums">
          {t.prod.showing}{' '}
          <strong className="font-semibold text-slate-900 dark:text-white">
            {startItem.toLocaleString()}–{endItem.toLocaleString()}
          </strong>{' '}
          {t.prod.of}{' '}
          <strong className="font-semibold text-slate-900 dark:text-white">
            {total.toLocaleString()}
          </strong>{' '}
          {t.prod.totalItems}
          <span className="mx-2 text-slate-300 dark:text-slate-600">|</span>
          {t.prod.pageOf}{' '}
          <strong className="font-semibold text-slate-900 dark:text-white">{safePage}</strong> /{' '}
          <strong className="font-semibold text-slate-900 dark:text-white">
            {safeTotalPages}
          </strong>
        </span>

        <label className="inline-flex items-center gap-2 text-slate-600 dark:text-slate-400">
          <select
            value={pageSize}
            disabled={loading}
            onChange={(e) => onPageSizeChange(Number(e.target.value))}
            aria-label={t.prod.perPage}
            className="h-8 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#162032] px-2.5 text-xs font-medium text-slate-800 dark:text-slate-100 focus:border-[#174A83] dark:focus:border-blue-500 focus:outline-none disabled:opacity-50"
          >
            {pageSizeOptions.map((size) => (
              <option key={size} value={size}>
                {size}
              </option>
            ))}
          </select>
          <span>{t.prod.perPage}</span>
        </label>
      </div>

      {/* Navigation Controls */}
      <nav
        aria-label="Pagination"
        className="flex flex-wrap items-center justify-start lg:justify-end gap-1.5"
      >
        <button
          type="button"
          disabled={safePage <= 1 || loading}
          onClick={() => onPageChange(Math.max(1, safePage - 1))}
          className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#162032] px-2.5 font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
        >
          <ChevronLeft className="h-3.5 w-3.5 rtl:rotate-180" />
          <span>{t.prod.prevPage}</span>
        </button>

        <div className="flex items-center gap-1">
          {tokens.map((token) => {
            if (typeof token !== 'number') {
              return (
                <span
                  key={token}
                  aria-hidden="true"
                  className="inline-flex h-8 w-6 items-center justify-center text-slate-400 dark:text-slate-500 select-none"
                >
                  …
                </span>
              );
            }
            const isActive = token === safePage;
            return (
              <button
                key={token}
                type="button"
                disabled={loading}
                aria-current={isActive ? 'page' : undefined}
                aria-label={`${t.prod.pageOf} ${token}`}
                onClick={() => {
                  if (!isActive) onPageChange(token);
                }}
                className={`inline-flex h-8 min-w-[2rem] items-center justify-center rounded-lg border px-2 font-mono text-xs tabular-nums transition-colors disabled:cursor-not-allowed ${
                  isActive
                    ? 'border-[#174A83] bg-[#174A83] text-white font-semibold shadow-2xs dark:border-blue-500 dark:bg-blue-600 dark:text-white'
                    : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-[#162032] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40'
                }`}
              >
                {token}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          disabled={safePage >= safeTotalPages || loading}
          onClick={() => onPageChange(Math.min(safeTotalPages, safePage + 1))}
          className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#162032] px-2.5 font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
        >
          <span>{t.prod.nextPage}</span>
          <ChevronRight className="h-3.5 w-3.5 rtl:rotate-180" />
        </button>
      </nav>
    </div>
  );
};
