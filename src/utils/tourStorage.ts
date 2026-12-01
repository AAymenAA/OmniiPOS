import type { TourId, TourProgressStore, User, UserTourProgress } from '../types/omnipos';

export const TOUR_STORAGE_KEY = 'omnipos_tour_progress_v1';

export function getTourUserKey(user: Pick<User, 'id' | 'username'>): string {
  return `${user.id}:${user.username.toLowerCase()}`;
}

export function createEmptyUserTourProgress(): UserTourProgress {
  return {
    firstLoginCompleted: false,
    completedTours: [],
    dismissedTours: [],
    lastStepByTour: {},
    updatedAt: new Date().toISOString(),
  };
}

function normalizeUserProgress(raw: unknown): UserTourProgress {
  const base = createEmptyUserTourProgress();
  if (!raw || typeof raw !== 'object') return base;
  const obj = raw as Partial<UserTourProgress>;
  const validTourIds = new Set<TourId>([
    'welcome',
    'pos',
    'products',
    'inventory',
    'invoices',
    'reports',
  ]);

  const completedTours = Array.isArray(obj.completedTours)
    ? Array.from(new Set(obj.completedTours.filter((id): id is TourId => validTourIds.has(id))))
    : [];

  const dismissedTours = Array.isArray(obj.dismissedTours)
    ? Array.from(new Set(obj.dismissedTours.filter((id): id is TourId => validTourIds.has(id))))
    : [];

  const lastStepByTour: Partial<Record<TourId, number>> = {};
  if (obj.lastStepByTour && typeof obj.lastStepByTour === 'object') {
    for (const [k, v] of Object.entries(obj.lastStepByTour)) {
      if (validTourIds.has(k as TourId) && typeof v === 'number' && Number.isFinite(v) && v >= 0) {
        lastStepByTour[k as TourId] = Math.floor(v);
      }
    }
  }

  return {
    firstLoginCompleted: Boolean(obj.firstLoginCompleted),
    completedTours,
    dismissedTours,
    lastStepByTour,
    updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : base.updatedAt,
  };
}

function readLocalStore(): TourProgressStore {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(TOUR_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return {};
    const normalized: TourProgressStore = {};
    for (const [key, value] of Object.entries(parsed)) {
      normalized[key] = normalizeUserProgress(value);
    }
    return normalized;
  } catch {
    return {};
  }
}

function writeLocalStore(store: TourProgressStore): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(TOUR_STORAGE_KEY, JSON.stringify(store));
  } catch {
    // ignore storage quota / privacy mode errors
  }
}

export async function loadUserTourProgress(user: Pick<User, 'id' | 'username'>): Promise<UserTourProgress> {
  const userKey = getTourUserKey(user);
  const localStore = readLocalStore();

  try {
    if (typeof window !== 'undefined' && window.omniposDesktop?.getTourProgress) {
      const electronStore = await window.omniposDesktop.getTourProgress();
      if (electronStore && typeof electronStore === 'object') {
        const merged: TourProgressStore = { ...localStore };
        for (const [k, v] of Object.entries(electronStore)) {
          merged[k] = normalizeUserProgress(v);
        }
        writeLocalStore(merged);
        return merged[userKey] ? normalizeUserProgress(merged[userKey]) : createEmptyUserTourProgress();
      }
    }
  } catch {
    // fallback to localStore
  }

  return localStore[userKey] ? normalizeUserProgress(localStore[userKey]) : createEmptyUserTourProgress();
}

export async function saveUserTourProgress(
  user: Pick<User, 'id' | 'username'>,
  progress: UserTourProgress
): Promise<UserTourProgress> {
  const userKey = getTourUserKey(user);
  const normalized = normalizeUserProgress({
    ...progress,
    updatedAt: new Date().toISOString(),
  });

  const store = readLocalStore();
  try {
    if (typeof window !== 'undefined' && window.omniposDesktop?.getTourProgress) {
      const electronStore = await window.omniposDesktop.getTourProgress();
      if (electronStore && typeof electronStore === 'object') {
        Object.assign(store, electronStore);
      }
    }
  } catch {
    // ignore
  }

  store[userKey] = normalized;
  writeLocalStore(store);

  try {
    if (typeof window !== 'undefined' && window.omniposDesktop?.saveTourProgress) {
      await window.omniposDesktop.saveTourProgress(store);
    }
  } catch {
    // local fallback already persisted
  }

  return normalized;
}

export function applyTourStepProgress(
  current: UserTourProgress,
  tourId: TourId,
  stepIndex: number
): UserTourProgress {
  return normalizeUserProgress({
    ...current,
    lastStepByTour: {
      ...current.lastStepByTour,
      [tourId]: Math.max(0, Math.floor(stepIndex)),
    },
  });
}

export function markTourCompleted(
  current: UserTourProgress,
  tourId: TourId
): UserTourProgress {
  const completedTours = Array.from(new Set([...current.completedTours, tourId]));
  const dismissedTours = current.dismissedTours.filter((id) => id !== tourId);
  const nextSteps = { ...current.lastStepByTour };
  delete nextSteps[tourId];

  return normalizeUserProgress({
    ...current,
    firstLoginCompleted: tourId === 'welcome' ? true : current.firstLoginCompleted,
    completedTours,
    dismissedTours,
    lastStepByTour: nextSteps,
  });
}

export function markTourSkipped(
  current: UserTourProgress,
  tourId: TourId,
  stepIndex: number
): UserTourProgress {
  const dismissedTours = Array.from(new Set([...current.dismissedTours, tourId]));
  return normalizeUserProgress({
    ...current,
    firstLoginCompleted: tourId === 'welcome' ? true : current.firstLoginCompleted,
    dismissedTours,
    lastStepByTour: {
      ...current.lastStepByTour,
      [tourId]: Math.max(0, Math.floor(stepIndex)),
    },
  });
}
