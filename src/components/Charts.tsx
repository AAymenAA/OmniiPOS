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
      <div className="flex h-48 items-center justify-center text-sm text-slate-400">
        {emptyText}
      </div>
    );
  }

  const maxVal = Math.max(...data.map((d) => d.valueCents), 100);

  return (
    <div className="relative">
      <div className="flex h-48 items-end gap-2 pt-6 pb-2 border-b border-slate-200">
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
                <div className="absolute -top-2 z-10 -translate-y-full whitespace-nowrap rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-white shadow-md tabular-nums">
                  {item.label}: {formatDZD(item.valueCents, lang, currency)}
                </div>
              )}
              <div
                style={{ height: `${pct}%` }}
                className={`w-full max-w-[36px] rounded-t-md transition-colors ${
                  isHovered
                    ? 'bg-emerald-600 dark:bg-emerald-400'
                    : 'bg-slate-800 dark:bg-sky-400'
                }`}
              />
            </div>
          );
        })}
      </div>
      <div className="mt-2 flex items-center gap-2">
        {data.map((item) => (
          <div
            key={item.label}
            className="flex-1 truncate text-center font-mono text-[10px] text-slate-500 tabular-nums"
          >
            {item.label.slice(-5)}
          </div>
        ))}
      </div>
    </div>
  );
};
