import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { NavPage } from '../components/Layout';
import { useApp } from '../context/AppContext';
import type { PermissionKey, TourId, UserTourProgress } from '../types/omnipos';
import {
  applyTourStepProgress,
  createEmptyUserTourProgress,
  loadUserTourProgress,
  markTourCompleted,
  markTourSkipped,
  saveUserTourProgress,
} from '../utils/tourStorage';
import {
  getFilteredTourSteps,
  getTourDefinition,
  isTourAvailableForPermissions,
  TOUR_DEFINITIONS,
  type TourDefinition,
  type TourStepDefinition,
} from './tourDefinitions';

interface ActiveTourState {
  tour: TourDefinition;
  steps: TourStepDefinition[];
  stepIndex: number;
}

interface TourContextValue {
  activeTour: ActiveTourState | null;
  progress: UserTourProgress;
  progressLoaded: boolean;
  availableTours: TourDefinition[];
  isTourAvailable: (tourId: TourId) => boolean;
  getStepsForTour: (tourId: TourId) => TourStepDefinition[];
  startTour: (tourId: TourId, startAtStep?: number) => void;
  nextStep: () => void;
  prevStep: () => void;
  skipTour: () => void;
  finishTour: () => void;
  resetAllTourProgress: () => Promise<void>;
}

const TourContext = createContext<TourContextValue | null>(null);

function resolveAuthorizedLandingPage(hasPerm: (perm: PermissionKey) => boolean): NavPage {
  if (hasPerm('dashboard.view')) return 'dashboard';
  if (hasPerm('pos.sell')) return 'pos';
  if (hasPerm('products.view')) return 'products';
  if (hasPerm('inventory.view')) return 'inventory';
  if (hasPerm('invoices.view')) return 'invoices';
  if (hasPerm('reports.view')) return 'reports';
  return 'about';
}

export const TourProvider: React.FC<{
  currentPage: NavPage;
  onNavigate: (page: NavPage) => void;
  children: React.ReactNode;
}> = ({ currentPage, onNavigate, children }) => {
  const { user, hasPerm } = useApp();
  const [progress, setProgress] = useState<UserTourProgress>(createEmptyUserTourProgress);
  const [progressLoaded, setProgressLoaded] = useState(false);
  const [activeTour, setActiveTour] = useState<ActiveTourState | null>(null);
  const autoTriggeredUserRef = useRef<string | null>(null);

  const landingPage = useMemo(() => resolveAuthorizedLandingPage(hasPerm), [hasPerm]);

  const availableTours = useMemo(
    () =>
      TOUR_DEFINITIONS.filter((tour) =>
        isTourAvailableForPermissions(tour, hasPerm, user?.role)
      ),
    [hasPerm, user?.role]
  );

  const getStepsForTour = useCallback(
    (tourId: TourId): TourStepDefinition[] => {
      const def = getTourDefinition(tourId);
      if (!def) return [];
      return getFilteredTourSteps(def, hasPerm, user?.role);
    },
    [hasPerm, user?.role]
  );

  const isTourAvailable = useCallback(
    (tourId: TourId) => {
      const def = getTourDefinition(tourId);
      if (!def) return false;
      return isTourAvailableForPermissions(def, hasPerm, user?.role);
    },
    [hasPerm, user?.role]
  );

  const persistProgress = useCallback(
    async (next: UserTourProgress) => {
      setProgress(next);
      if (user) {
        const saved = await saveUserTourProgress(user, next);
        setProgress(saved);
      }
    },
    [user]
  );

  const navigateForStep = useCallback(
    (step: TourStepDefinition) => {
      const targetPage = step.page ?? landingPage;
      if (targetPage !== currentPage) {
        onNavigate(targetPage);
      }
    },
    [currentPage, landingPage, onNavigate]
  );

  const startTour = useCallback(
    (tourId: TourId, startAtStep = 0) => {
      const def = getTourDefinition(tourId);
      if (!def || !isTourAvailableForPermissions(def, hasPerm, user?.role)) return;
      const steps = getFilteredTourSteps(def, hasPerm, user?.role);
      if (steps.length === 0) return;

      const safeIndex = Math.max(0, Math.min(startAtStep, steps.length - 1));
      const firstStep = steps[safeIndex];
      const targetPage = firstStep.page ?? def.defaultPage ?? landingPage;
      if (targetPage !== currentPage) {
        onNavigate(targetPage);
      }
      setActiveTour({ tour: def, steps, stepIndex: safeIndex });
      void persistProgress(applyTourStepProgress(progress, tourId, safeIndex));
    },
    [currentPage, hasPerm, landingPage, onNavigate, persistProgress, progress, user?.role]
  );

  // Load saved progress when user logs in & auto-trigger first-login welcome tour
  useEffect(() => {
    if (!user) {
      setActiveTour(null);
      setProgressLoaded(false);
      setProgress(createEmptyUserTourProgress());
      autoTriggeredUserRef.current = null;
      return;
    }

    let cancelled = false;
    const userSessionKey = `${user.id}:${user.username}`;
    setProgressLoaded(false);

    loadUserTourProgress(user).then((loaded) => {
      if (cancelled) return;
      setProgress(loaded);
      setProgressLoaded(true);

      if (!loaded.firstLoginCompleted && autoTriggeredUserRef.current !== userSessionKey) {
        autoTriggeredUserRef.current = userSessionKey;
        const welcomeDef = getTourDefinition('welcome');
        if (welcomeDef && isTourAvailableForPermissions(welcomeDef, hasPerm, user.role)) {
          const steps = getFilteredTourSteps(welcomeDef, hasPerm, user.role);
          if (steps.length > 0) {
            window.setTimeout(() => {
              if (!cancelled) {
                setActiveTour({ tour: welcomeDef, steps, stepIndex: 0 });
              }
            }, 350);
          }
        }
      }
    });

    return () => {
      cancelled = true;
    };
  }, [hasPerm, user]);

  const finishTour = useCallback(() => {
    if (!activeTour) return;
    const tourId = activeTour.tour.id;
    setActiveTour(null);
    void persistProgress(markTourCompleted(progress, tourId));
  }, [activeTour, persistProgress, progress]);

  const skipTour = useCallback(() => {
    if (!activeTour) return;
    const { tour, stepIndex } = activeTour;
    setActiveTour(null);
    void persistProgress(markTourSkipped(progress, tour.id, stepIndex));
  }, [activeTour, persistProgress, progress]);

  const nextStep = useCallback(() => {
    if (!activeTour) return;
    const nextIndex = activeTour.stepIndex + 1;
    if (nextIndex >= activeTour.steps.length) {
      finishTour();
      return;
    }
    const targetStep = activeTour.steps[nextIndex];
    navigateForStep(targetStep);
    setActiveTour({ ...activeTour, stepIndex: nextIndex });
    void persistProgress(applyTourStepProgress(progress, activeTour.tour.id, nextIndex));
  }, [activeTour, finishTour, navigateForStep, persistProgress, progress]);

  const prevStep = useCallback(() => {
    if (!activeTour || activeTour.stepIndex <= 0) return;
    const prevIndex = activeTour.stepIndex - 1;
    const targetStep = activeTour.steps[prevIndex];
    navigateForStep(targetStep);
    setActiveTour({ ...activeTour, stepIndex: prevIndex });
    void persistProgress(applyTourStepProgress(progress, activeTour.tour.id, prevIndex));
  }, [activeTour, navigateForStep, persistProgress, progress]);

  const resetAllTourProgress = useCallback(async () => {
    const empty = createEmptyUserTourProgress();
    await persistProgress(empty);
  }, [persistProgress]);

  return (
    <TourContext.Provider
      value={{
        activeTour,
        progress,
        progressLoaded,
        availableTours,
        isTourAvailable,
        getStepsForTour,
        startTour,
        nextStep,
        prevStep,
        skipTour,
        finishTour,
        resetAllTourProgress,
      }}
    >
      {children}
    </TourContext.Provider>
  );
};

export function useTour() {
  const ctx = useContext(TourContext);
  if (!ctx) throw new Error('useTour must be used inside TourProvider');
  return ctx;
}
