import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, Compass, ShieldCheck, SkipForward, X } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { getLocalizedStepCopy, type TourPlacement } from '../tours/tourDefinitions';
import { useTour } from '../tours/TourProvider';

interface TargetRect {
  top: number;
  left: number;
  width: number;
  height: number;
}

const SPOTLIGHT_PADDING = 6;
const POPOVER_MAX_WIDTH = 390;
const VIEWPORT_MARGIN = 16;

export const GuidedTourOverlay: React.FC = () => {
  const { lang, t, user } = useApp();
  const { activeTour, nextStep, prevStep, skipTour, finishTour } = useTour();
  const isRtl = lang === 'ar';

  const [targetRect, setTargetRect] = useState<TargetRect | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const [popoverSize, setPopoverSize] = useState<{ width: number; height: number }>({
    width: 372,
    height: 240,
  });

  const currentStep = activeTour ? activeTour.steps[activeTour.stepIndex] : null;
  const totalSteps = activeTour?.steps.length ?? 0;
  const stepIndex = activeTour?.stepIndex ?? 0;
  const isFirst = stepIndex === 0;
  const isLast = stepIndex >= totalSteps - 1;

  const measureTarget = useCallback(() => {
    if (!currentStep) {
      setTargetRect(null);
      return false;
    }
    const el = document.querySelector(currentStep.targetSelector) as HTMLElement | null;
    if (!el) {
      setTargetRect(null);
      return false;
    }
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      setTargetRect(null);
      return false;
    }
    setTargetRect({
      top: Math.max(0, rect.top - SPOTLIGHT_PADDING),
      left: Math.max(0, rect.left - SPOTLIGHT_PADDING),
      width: rect.width + SPOTLIGHT_PADDING * 2,
      height: rect.height + SPOTLIGHT_PADDING * 2,
    });
    return true;
  }, [currentStep]);

  // Locate target element after page transitions & keep spotlight synced on resize/scroll
  useEffect(() => {
    if (!currentStep) {
      setTargetRect(null);
      return;
    }

    let attempts = 0;
    let rafId = 0;
    let retryTimer: number | null = null;
    let resizeObserver: ResizeObserver | null = null;

    const locateAndObserve = () => {
      const el = document.querySelector(currentStep.targetSelector) as HTMLElement | null;
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
        rafId = window.requestAnimationFrame(() => {
          measureTarget();
        });
        if (typeof ResizeObserver !== 'undefined') {
          resizeObserver = new ResizeObserver(() => measureTarget());
          resizeObserver.observe(el);
        }
        return;
      }
      attempts += 1;
      if (attempts < 16) {
        retryTimer = window.setTimeout(locateAndObserve, 60);
      } else {
        setTargetRect(null);
      }
    };

    locateAndObserve();

    const handleSync = () => measureTarget();
    window.addEventListener('resize', handleSync);
    window.addEventListener('scroll', handleSync, true);

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      if (retryTimer !== null) window.clearTimeout(retryTimer);
      resizeObserver?.disconnect();
      window.removeEventListener('resize', handleSync);
      window.removeEventListener('scroll', handleSync, true);
    };
  }, [currentStep, measureTarget]);

  // Measure rendered popover dimensions for exact viewport clamping
  useLayoutEffect(() => {
    if (!popoverRef.current || !currentStep) return;
    const rect = popoverRef.current.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      setPopoverSize({ width: rect.width, height: rect.height });
    }
  }, [currentStep, lang, stepIndex]);

  // Intercept keyboard shortcuts while tour is active so POS/page shortcuts never fire accidentally
  useEffect(() => {
    if (!activeTour) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        skipTour();
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        if (isLast) finishTour();
        else nextStep();
        return;
      }
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        e.stopPropagation();
        if (isRtl) prevStep();
        else if (isLast) finishTour();
        else nextStep();
        return;
      }
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        e.stopPropagation();
        if (isRtl) {
          if (isLast) finishTour();
          else nextStep();
        } else {
          prevStep();
        }
        return;
      }
      if (['F1', 'F2', 'F4', 'F8', 'F9', 'F12'].includes(e.key)) {
        e.preventDefault();
        e.stopPropagation();
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [activeTour, finishTour, isLast, isRtl, nextStep, prevStep, skipTour]);

  const popoverStyle = useMemo<React.CSSProperties>(() => {
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
    const cardW = Math.min(POPOVER_MAX_WIDTH, vw - VIEWPORT_MARGIN * 2);
    const cardH = popoverSize.height || 240;

    if (!targetRect || currentStep?.placement === 'center') {
      return {
        top: Math.max(VIEWPORT_MARGIN, (vh - cardH) / 2),
        left: Math.max(VIEWPORT_MARGIN, (vw - cardW) / 2),
        width: cardW,
      };
    }

    const gap = 14;
    const placement: TourPlacement = currentStep?.placement || 'bottom';

    // Convert logical start/end into horizontal direction aware of RTL/LTR
    const horizontalPlacement =
      placement === 'start'
        ? isRtl
          ? 'right'
          : 'left'
        : placement === 'end'
          ? isRtl
            ? 'left'
            : 'right'
          : null;

    let top = targetRect.top + targetRect.height + gap;
    let left = targetRect.left;

    if (horizontalPlacement === 'right') {
      left = targetRect.left + targetRect.width + gap;
      top = targetRect.top;
      if (left + cardW > vw - VIEWPORT_MARGIN) {
        // Flip left or fallback below/above
        if (targetRect.left - gap - cardW >= VIEWPORT_MARGIN) {
          left = targetRect.left - gap - cardW;
        } else {
          left = Math.max(VIEWPORT_MARGIN, Math.min(targetRect.left, vw - cardW - VIEWPORT_MARGIN));
          top =
            targetRect.top + targetRect.height + gap + cardH <= vh - VIEWPORT_MARGIN
              ? targetRect.top + targetRect.height + gap
              : Math.max(VIEWPORT_MARGIN, targetRect.top - gap - cardH);
        }
      }
    } else if (horizontalPlacement === 'left') {
      left = targetRect.left - gap - cardW;
      top = targetRect.top;
      if (left < VIEWPORT_MARGIN) {
        if (targetRect.left + targetRect.width + gap + cardW <= vw - VIEWPORT_MARGIN) {
          left = targetRect.left + targetRect.width + gap;
        } else {
          left = Math.max(VIEWPORT_MARGIN, Math.min(targetRect.left, vw - cardW - VIEWPORT_MARGIN));
          top =
            targetRect.top + targetRect.height + gap + cardH <= vh - VIEWPORT_MARGIN
              ? targetRect.top + targetRect.height + gap
              : Math.max(VIEWPORT_MARGIN, targetRect.top - gap - cardH);
        }
      }
    } else if (placement === 'top') {
      top = targetRect.top - gap - cardH;
      left = targetRect.left + (targetRect.width - cardW) / 2;
      if (top < VIEWPORT_MARGIN) {
        top = targetRect.top + targetRect.height + gap;
      }
    } else {
      // 'bottom'
      top = targetRect.top + targetRect.height + gap;
      left = targetRect.left + (targetRect.width - cardW) / 2;
      if (top + cardH > vh - VIEWPORT_MARGIN) {
        const aboveTop = targetRect.top - gap - cardH;
        if (aboveTop >= VIEWPORT_MARGIN) {
          top = aboveTop;
        } else {
          top = Math.max(VIEWPORT_MARGIN, vh - cardH - VIEWPORT_MARGIN);
        }
      }
    }

    const clampedTop = Math.max(VIEWPORT_MARGIN, Math.min(top, vh - cardH - VIEWPORT_MARGIN));
    const clampedLeft = Math.max(VIEWPORT_MARGIN, Math.min(left, vw - cardW - VIEWPORT_MARGIN));

    return {
      top: clampedTop,
      left: clampedLeft,
      width: cardW,
    };
  }, [currentStep?.placement, isRtl, popoverSize.height, targetRect]);

  if (!activeTour || !currentStep) return null;

  const { title, description } = getLocalizedStepCopy(currentStep, lang, user?.role);
  const tourBadge = activeTour.tour.badge[lang];
  const progressPercent = Math.round(((stepIndex + 1) / Math.max(1, totalSteps)) * 100);
  const PrevIcon = isRtl ? ArrowRight : ArrowLeft;
  const NextIcon = isRtl ? ArrowLeft : ArrowRight;

  return (
    <div
      className="no-print fixed inset-0 z-[70]"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      dir={isRtl ? 'rtl' : 'ltr'}
    >
      {/* Click-blocking backdrop so no underlying buttons mutate real data while touring */}
      {targetRect ? (
        <>
          <div
            aria-hidden="true"
            className="fixed inset-0 bg-transparent pointer-events-auto"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
            }}
          />
          <div
            aria-hidden="true"
            className="fixed rounded-xl pointer-events-none transition-all duration-200 ease-out ring-2 ring-emerald-400 shadow-[0_0_0_9999px_rgba(2,6,23,0.66)]"
            style={{
              top: targetRect.top,
              left: targetRect.left,
              width: targetRect.width,
              height: targetRect.height,
            }}
          />
        </>
      ) : (
        <div
          aria-hidden="true"
          className="fixed inset-0 bg-slate-950/65 backdrop-blur-[1px] pointer-events-auto"
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
        />
      )}

      {/* Guided Tour Popover Card */}
      <div
        ref={popoverRef}
        style={popoverStyle}
        className="fixed z-[72] rounded-2xl border border-slate-200 bg-white shadow-2xl overflow-hidden transition-all duration-200 ease-out"
      >
        {/* Header Bar */}
        <div className="px-4 py-3 bg-slate-900 text-white flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <div className="h-7 w-7 rounded-lg bg-emerald-600/20 border border-emerald-500/40 flex items-center justify-center shrink-0">
              <Compass className="h-4 w-4 text-emerald-400" />
            </div>
            <div className="min-w-0">
              <div className="text-[11px] font-semibold text-emerald-400 truncate">
                {tourBadge}
              </div>
              <div className="text-[11px] text-slate-300 tabular-nums">
                {t.tour.stepOf
                  .replace('{current}', String(stepIndex + 1))
                  .replace('{total}', String(totalSteps))}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={skipTour}
            title={t.tour.skip}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white transition-colors"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Progress Bar */}
        <div className="h-1 w-full bg-slate-100">
          <div
            className="h-full bg-emerald-600 transition-all duration-300"
            style={{ width: `${progressPercent}%` }}
          />
        </div>

        {/* Content */}
        <div className="p-4 space-y-2.5">
          <h3 className="text-sm font-bold text-slate-900 leading-snug">{title}</h3>
          <p className="text-xs text-slate-600 leading-relaxed">{description}</p>

          <div className="pt-1 flex items-center gap-1.5 text-[11px] text-emerald-700 bg-emerald-50 border border-emerald-100 rounded-lg px-2.5 py-1.5">
            <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
            <span>{t.tour.readOnlyNotice}</span>
          </div>
        </div>

        {/* Footer Controls */}
        <div className="px-4 py-3 border-t border-slate-100 bg-slate-50 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={skipTour}
            className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium text-slate-500 hover:bg-slate-200/70 hover:text-slate-800 transition-colors"
          >
            <SkipForward className="h-3.5 w-3.5" />
            <span>{t.tour.skip}</span>
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={isFirst}
              onClick={prevStep}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40 transition-colors"
            >
              <PrevIcon className="h-3.5 w-3.5" />
              <span>{t.tour.previous}</span>
            </button>

            {isLast ? (
              <button
                type="button"
                onClick={finishTour}
                className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 transition-colors"
              >
                <Check className="h-3.5 w-3.5" />
                <span>{t.tour.finish}</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={nextStep}
                className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 transition-colors"
              >
                <span>{t.tour.next}</span>
                <NextIcon className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
