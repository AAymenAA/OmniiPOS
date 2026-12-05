import React from 'react';
import {
  BarChart3,
  Boxes,
  Building2,
  CheckCircle2,
  Compass,
  Package,
  Play,
  Receipt,
  RotateCcw,
  ShieldCheck,
  ShoppingCart,
  Users,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { useTour } from '../tours/TourProvider';
import type { TourId } from '../types/omnipos';

const TOUR_ICONS: Record<TourId, React.ComponentType<{ className?: string }>> = {
  welcome: Compass,
  pos: ShoppingCart,
  products: Package,
  inventory: Boxes,
  invoices: Receipt,
  reports: BarChart3,
};

export const AboutPage: React.FC = () => {
  const { lang, t, notify } = useApp();
  const { availableTours, progress, getStepsForTour, startTour, resetAllTourProgress } = useTour();

  const moduleTours = availableTours.filter((tour) => tour.id !== 'welcome');

  return (
    <div className="space-y-6 max-w-4xl">
      {/* Interactive Guided Tours & Help Center */}
      <div
        data-tour="help-tour-center"
        className="rounded-xl border border-slate-200 bg-white p-6 space-y-5"
      >
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-emerald-700">
              <Compass className="h-4 w-4" />
              <span>{t.tour.sectionTitle}</span>
            </div>
            <p className="text-sm text-slate-600 leading-relaxed max-w-2xl">
              {t.tour.sectionSubtitle}
            </p>
            <p className="text-xs text-slate-400">{t.tour.savedLocally}</p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => startTour('welcome')}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800 transition-colors"
            >
              <Play className="h-3.5 w-3.5" />
              <span>{t.tour.restartWelcome}</span>
            </button>
            <button
              type="button"
              onClick={async () => {
                await resetAllTourProgress();
                notify('info', t.tour.resetSuccess);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 transition-colors"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>{t.tour.resetProgress}</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
          {moduleTours.map((tour) => {
            const Icon = TOUR_ICONS[tour.id] || Compass;
            const steps = getStepsForTour(tour.id);
            const isCompleted = progress.completedTours.includes(tour.id);
            const isSkipped = !isCompleted && progress.dismissedTours.includes(tour.id);

            return (
              <div
                key={tour.id}
                className="flex flex-col justify-between rounded-xl border border-slate-200 bg-slate-50/70 p-4 gap-3"
              >
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="h-8 w-8 rounded-lg bg-white border border-slate-200 flex items-center justify-center text-emerald-600 shrink-0">
                      <Icon className="h-4 w-4" />
                    </div>
                    <span
                      className={`rounded-md px-2 py-0.5 text-[11px] font-semibold ${
                        isCompleted
                          ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                          : isSkipped
                            ? 'bg-amber-50 text-amber-700 border border-amber-200'
                            : 'bg-slate-100 text-slate-600'
                      }`}
                    >
                      {isCompleted
                        ? t.tour.completedBadge
                        : isSkipped
                          ? t.tour.skippedBadge
                          : t.tour.pendingBadge}
                    </span>
                  </div>

                  <div>
                    <h4 className="text-sm font-semibold text-slate-900">{tour.title[lang]}</h4>
                    <p className="mt-1 text-xs text-slate-600 leading-relaxed">
                      {tour.subtitle[lang]}
                    </p>
                  </div>
                </div>

                <div className="pt-2 border-t border-slate-200/70 flex items-center justify-between gap-2">
                  <span className="text-[11px] font-mono text-slate-500 tabular-nums">
                    {steps.length} {t.tour.stepsCount}
                  </span>
                  <button
                    type="button"
                    onClick={() => startTour(tour.id)}
                    className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 transition-colors"
                  >
                    <Play className="h-3 w-3" />
                    <span>{isCompleted ? t.tour.restartGuide : t.tour.startGuide}</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Hero / Company Header */}
      <div className="rounded-xl border border-slate-200 bg-white p-6 sm:p-8">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-2">
            <div className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-emerald-700">
              <Building2 className="h-4 w-4" />
              <span>{t.about.companyLabel}</span>
            </div>
            <h2 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900">
              {t.about.companyName}
            </h2>
            <p className="text-sm text-slate-600 max-w-2xl leading-relaxed">
              {t.about.companyDesc}
            </p>
          </div>

          <div className="flex flex-col items-end gap-1.5 text-end">
            <img
              src="/assets/aistudio/OmniPOS_Dynamic_Shopping_Cart_Logo_f6fea460.png"
              alt="OmniPOS"
              className="h-20 sm:h-24 w-auto object-contain dark:drop-shadow-[0_0_8px_rgba(255,255,255,0.45)]"
            />
            <div className="text-xs text-slate-500">{t.tagline}</div>
          </div>
        </div>

        <div className="mt-5 pt-5 border-t border-slate-100 text-xs text-slate-500 flex items-center gap-2">
          <ShieldCheck className="h-4 w-4 text-emerald-600 shrink-0" />
          <span>{t.about.subtitle}</span>
        </div>
      </div>

      {/* Modérateurs */}
      <div className="rounded-xl border border-slate-200 bg-white p-6">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-900 mb-4">
          <Users className="h-4 w-4 text-emerald-600 shrink-0" />
          <span>Modérateurs</span>
        </h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {[
            { name: 'Lamoudi Isra', initials: 'LI' },
            { name: 'Bendjellab Aymen', initials: 'BA' },
          ].map((mod) => (
            <div
              key={mod.name}
              className="flex items-center gap-3 rounded-lg border border-slate-100 bg-slate-50 px-4 py-3"
            >
              <div className="h-9 w-9 rounded-lg bg-white border border-slate-200 flex items-center justify-center text-xs font-bold text-emerald-600 shrink-0">
                {mod.initials}
              </div>
              <span dir="ltr" className="text-sm font-semibold text-slate-900">
                {mod.name}
              </span>
            </div>
          ))}
        </div>
      </div>

      {/* System Capabilities */}
      <div className="rounded-xl border border-slate-200 bg-white p-6">
        <h3 className="text-sm font-semibold text-slate-900 mb-4">{t.about.featuresTitle}</h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {t.about.features.map((feat) => (
            <div
              key={feat}
              className="flex items-start gap-2.5 rounded-lg border border-slate-100 bg-slate-50 p-3 text-xs text-slate-700 leading-relaxed"
            >
              <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0 mt-0.5" />
              <span>{feat}</span>
            </div>
          ))}
        </div>

        <div className="mt-5 pt-4 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
          <span>
            © {new Date().getFullYear()} {t.about.companyName} · {t.appName}
          </span>
          <span>{t.about.rights}</span>
        </div>
      </div>
    </div>
  );
};
