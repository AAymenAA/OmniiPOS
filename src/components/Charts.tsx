import React, { useState } from 'react';
import { useApp } from '../context/AppContext';
import { formatDZD } from '../utils/format';

interface BarChartProps {
  data: Array<{ label: string; valueCents: number; count?: number }>;
  emptyText: string;
}

export const SalesBarChart: React.FC<BarChartProps> = ({ data, emptyText }) => {
  const { lang, settings } = useApp();
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const currency = settings?.currency || 'DZD';

  if (!data || data.length === 0) {
    return (
      <div className="flex h-52 items-center justify-center text-sm text-slate-400">
        {emptyText}
      </div>
    );
  }

  const maxVal = Math.max(...data.map((d) => d.valueCents), 100);

  return (
    <div className="relative">
      <div className="relative h-52 pt-6 pb-1 border-b border-slate-200 dark:border-slate-700/80">
        {/* Subtle horizontal reference gridlines */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-6 bottom-1 flex flex-col justify-between"
        >
          {[0, 1, 2, 3].map((row) => (
            <div
              key={row}
              className="w-full border-t border-dashed border-slate-200/80 dark:border-slate-700/50"
            />
          ))}
        </div>

        <div className="relative flex h-full items-end gap-1.5 sm:gap-2 px-0.5">
          {data.map((item, idx) => {
            const pct = Math.max(4, Math.round((item.valueCents / maxVal) * 100));
            const isHovered = hoveredIdx === idx;
            return (
              <div
                key={item.label}
                className="relative flex-1 flex flex-col items-center justify-end h-full group cursor-pointer"
                onMouseEnter={() => setHoveredIdx(idx)}
                onMouseLeave={() => setHoveredIdx(null)}
              >
                {isHovered && (
                  <div className="absolute -top-2 z-20 -translate-y-full whitespace-nowrap rounded-lg border border-slate-700/80 bg-[#0f172a] px-2.5 py-1.5 text-[11px] font-medium text-white shadow-lg tabular-nums pointer-events-none">
                    <div className="font-mono text-[10px] text-slate-300">{item.label}</div>
                    <div className="font-mono font-bold text-white">
                      {formatDZD(item.valueCents, lang, currency)}
                    </div>
                  </div>
                )}
                <div
                  style={{ height: `${pct}%` }}
                  className={`w-full max-w-[34px] rounded-t-md transition-all duration-150 ${
                    isHovered
                      ? 'bg-[#00875A] dark:bg-emerald-400 shadow-sm'
                      : 'bg-[#174A83]/90 dark:bg-sky-400/85 hover:bg-[#00875A]'
                  }`}
                />
              </div>
            );
          })}
        </div>
      </div>

      <div className="mt-2 flex items-center gap-1.5 sm:gap-2 px-0.5">
        {data.map((item, idx) => (
          <div
            key={item.label}
            className={`flex-1 truncate text-center font-mono text-[10px] tabular-nums transition-colors ${
              hoveredIdx === idx
                ? 'font-bold text-[#102D55] dark:text-white'
                : 'text-slate-500 dark:text-slate-400'
            }`}
          >
            {item.label.slice(-5)}
          </div>
        ))}
      </div>
    </div>
  );
};
