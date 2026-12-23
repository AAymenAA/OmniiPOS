import React from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { translations } from '../i18n/translations';
import type { Language } from '../types/omnipos';

interface ErrorBoundaryState {
  hasError: boolean;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo): void {
    // Keep error logging minimal and safe without leaking UI internals
    console.error('[OmniPOS UI ErrorBoundary]', error, errorInfo);
  }

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const lang: Language =
      typeof document !== 'undefined' && document.documentElement.lang === 'fr' ? 'fr' : 'ar';
    const copy = translations[lang].usr;

    return (
      <div
        dir={lang === 'ar' ? 'rtl' : 'ltr'}
        className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-[#0b1120] p-6"
      >
        <div className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#162032] p-8 text-center shadow-lg space-y-4">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-red-50 dark:bg-red-950/50 text-red-600 dark:text-red-400">
            <AlertTriangle className="h-6 w-6" />
          </div>
          <div className="space-y-1.5">
            <h1 className="text-lg font-bold text-slate-900 dark:text-slate-100">
              {copy.errorBoundaryTitle}
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-400">
              {copy.errorBoundarySubtitle}
            </p>
          </div>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="inline-flex items-center justify-center gap-2 rounded-lg bg-[#174A83] hover:bg-[#102D55] px-5 py-2.5 text-sm font-semibold text-white transition-colors"
          >
            <RefreshCw className="h-4 w-4" />
            <span>{copy.reloadApp}</span>
          </button>
        </div>
      </div>
    );
  }
}
