import type { UpdateCheckResult } from '../types/omnipos';

export function getUpdateVersionLabel(update: UpdateCheckResult | null | undefined): string {
  if (!update) return '';
  if (update.release?.tagName) return update.release.tagName;
  if (update.release?.version) return `v${update.release.version}`;
  if (update.latestCommit?.shortSha) return `#${update.latestCommit.shortSha}`;
  return `v${update.currentVersion}`;
}

export function shouldShowLoginUpdateModal(params: {
  hasUser: boolean;
  canManageUpdates: boolean;
  availableUpdate: UpdateCheckResult | null;
  dismissed: boolean;
}): boolean {
  return Boolean(
    params.hasUser &&
      params.canManageUpdates &&
      params.availableUpdate?.updateAvailable &&
      !params.dismissed
  );
}
