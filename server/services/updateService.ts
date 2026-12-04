import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { DatabaseSync } from 'node:sqlite';
import type { UpdateCheckResult, User } from '../../src/types/omnipos.ts';
import { AppError, getSettings, logAudit, updateSettings } from './posService.ts';

const OWNER_OR_REPO_SEGMENT = /^[a-zA-Z0-9._-]+$/;
const BRANCH_REGEX = /^[a-zA-Z0-9._/-]+$/;

export function parseGitHubRepo(rawInput: string): { owner: string; repo: string; fullName: string } {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) {
    throw new AppError(400, 'GitHub repository (owner/repo) is required');
  }

  let candidate = trimmed;
  if (/^https?:\/\//i.test(candidate)) {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(candidate);
    } catch {
      throw new AppError(400, 'Invalid GitHub repository URL');
    }
    if (parsedUrl.protocol !== 'https:' || parsedUrl.hostname.toLowerCase() !== 'github.com') {
      throw new AppError(400, 'Only https://github.com repositories are supported');
    }
    candidate = parsedUrl.pathname.replace(/^\/+/, '').replace(/\/+$/, '');
  }

  candidate = candidate.replace(/^\/+/, '').replace(/\/+$/, '').replace(/\.git$/i, '');
  const parts = candidate.split('/').filter(Boolean);
  if (parts.length < 2) {
    throw new AppError(400, 'GitHub repository must be in the format owner/repo');
  }

  const [owner, repo] = parts;
  if (
    !OWNER_OR_REPO_SEGMENT.test(owner) ||
    !OWNER_OR_REPO_SEGMENT.test(repo) ||
    owner === '.' ||
    owner === '..' ||
    repo === '.' ||
    repo === '..'
  ) {
    throw new AppError(400, 'Invalid GitHub repository owner or name');
  }

  return { owner, repo, fullName: `${owner}/${repo}` };
}

export function validateGitHubBranch(rawBranch?: string): string {
  const branch = String(rawBranch || 'main').trim() || 'main';
  if (!BRANCH_REGEX.test(branch) || branch.includes('..') || branch.startsWith('/') || branch.endsWith('/')) {
    throw new AppError(400, 'Invalid GitHub branch name');
  }
  return branch;
}

export function compareSemver(a: string, b: string): number {
  const normalize = (v: string) =>
    String(v || '')
      .trim()
      .replace(/^v/i, '')
      .split('-')[0]
      .split('.')
      .map((n) => Number.parseInt(n, 10) || 0);

  const pa = normalize(a);
  const pb = normalize(b);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i += 1) {
    const va = pa[i] || 0;
    const vb = pb[i] || 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

export function isAllowedGitHubDownloadUrl(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== 'https:') return false;
    const host = url.hostname.toLowerCase();
    return (
      host === 'github.com' ||
      host === 'api.github.com' ||
      host.endsWith('.github.com') ||
      host.endsWith('.githubusercontent.com')
    );
  } catch {
    return false;
  }
}

export function getCurrentAppVersion(): string {
  const envVer = process.env.OMNIPOS_APP_VERSION?.trim();
  if (envVer) return envVer;
  const candidates = [
    path.resolve(process.cwd(), 'package.json'),
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../package.json'),
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../package.json'),
  ];
  for (const pkgPath of candidates) {
    try {
      if (fs.existsSync(pkgPath)) {
        const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: string };
        if (parsed.version && parsed.version.trim()) {
          return parsed.version.trim();
        }
      }
    } catch {
      // ignore
    }
  }
  return '1.0.0';
}

export function getLocalGitHeadSha(): string | null {
  try {
    if (process.env.OMNIPOS_BUILD_COMMIT?.trim()) {
      return process.env.OMNIPOS_BUILD_COMMIT.trim();
    }
    const gitDir = path.resolve(process.cwd(), '.git');
    if (!fs.existsSync(gitDir)) return null;
    const sha = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: process.cwd(),
      encoding: 'utf8',
      timeout: 2000,
    }).trim();
    return /^[a-f0-9]{7,40}$/i.test(sha) ? sha : null;
  } catch {
    return null;
  }
}

async function fetchGitHubWithSafeRedirects(
  initialUrl: string,
  accept: string,
  fetchImpl: typeof fetch
): Promise<Response> {
  let currentUrl = initialUrl;
  for (let hop = 0; hop < 6; hop += 1) {
    if (!isAllowedGitHubDownloadUrl(currentUrl)) {
      throw new AppError(400, 'Blocked unsafe redirect host during GitHub request');
    }

    const parsed = new URL(currentUrl);
    const headers: Record<string, string> = {
      Accept: accept,
      'User-Agent': 'OmniPOS-Updater/1.0',
    };
    const token = process.env.GITHUB_TOKEN?.trim();
    if (token && parsed.hostname.toLowerCase() === 'api.github.com') {
      headers.Authorization = `Bearer ${token}`;
    }

    const res = await fetchImpl(currentUrl, {
      method: 'GET',
      headers,
      redirect: 'manual',
    });

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location) {
        throw new AppError(502, 'Invalid redirect response from GitHub');
      }
      currentUrl = new URL(location, currentUrl).toString();
      continue;
    }

    return res;
  }

  throw new AppError(502, 'Too many redirects while contacting GitHub');
}

interface GitHubReleaseApi {
  tag_name?: string;
  name?: string;
  body?: string;
  published_at?: string;
  html_url?: string;
  zipball_url?: string;
  assets?: Array<{
    name: string;
    size: number;
    browser_download_url: string;
    content_type?: string;
  }>;
}

interface GitHubCommitApi {
  sha: string;
  html_url?: string;
  commit?: {
    message?: string;
    author?: {
      name?: string;
      date?: string;
    };
  };
}

function selectPreferredReleaseAsset(assets: GitHubReleaseApi['assets'] = []) {
  if (!Array.isArray(assets) || assets.length === 0) return null;
  const priorityExts = ['.exe', '.msi', '.appimage', '.dmg', '.zip'];
  for (const ext of priorityExts) {
    const match = assets.find((a) => a.name.toLowerCase().endsWith(ext) && isAllowedGitHubDownloadUrl(a.browser_download_url));
    if (match) return match;
  }
  return assets.find((a) => isAllowedGitHubDownloadUrl(a.browser_download_url)) || null;
}

async function resolveGitHubUpdatePayload(
  db: DatabaseSync,
  options: {
    repo?: string;
    branch?: string;
    fetchImpl?: typeof fetch;
    localCommitSha?: string | null;
    persistBaselineIfEmpty?: boolean;
  } = {}
): Promise<{
  result: UpdateCheckResult;
  downloadUrl: string;
}> {
  const settings = getSettings(db);
  const rawRepo = options.repo !== undefined ? options.repo : settings.github_repo || '';
  const { owner, repo, fullName } = parseGitHubRepo(rawRepo);
  const branch = validateGitHubBranch(options.branch !== undefined ? options.branch : settings.github_branch);
  const fetchImpl = options.fetchImpl ?? fetch;

  const releaseUrl = `https://api.github.com/repos/${owner}/${repo}/releases/latest`;
  const commitUrl = `https://api.github.com/repos/${owner}/${repo}/commits/${encodeURIComponent(branch)}`;

  let releaseData: GitHubReleaseApi | null = null;
  const releaseRes = await fetchGitHubWithSafeRedirects(releaseUrl, 'application/vnd.github+json', fetchImpl);
  if (releaseRes.ok) {
    releaseData = (await releaseRes.json()) as GitHubReleaseApi;
  } else if (releaseRes.status !== 404) {
    throw new AppError(
      releaseRes.status === 403 ? 429 : 502,
      `GitHub release check failed (HTTP ${releaseRes.status})`
    );
  }

  let commitData: GitHubCommitApi | null = null;
  const commitRes = await fetchGitHubWithSafeRedirects(commitUrl, 'application/vnd.github+json', fetchImpl);
  if (commitRes.ok) {
    commitData = (await commitRes.json()) as GitHubCommitApi;
  } else if (commitRes.status === 404 && !releaseData) {
    throw new AppError(404, `GitHub repository or branch "${fullName}:${branch}" was not found`);
  } else if (!commitRes.ok && commitRes.status !== 404) {
    throw new AppError(
      commitRes.status === 403 ? 429 : 502,
      `GitHub commit check failed (HTTP ${commitRes.status})`
    );
  }

  const currentVersion = getCurrentAppVersion();
  const repoChanged = Boolean(settings.github_repo && settings.github_repo !== fullName);
  const localHead = options.localCommitSha !== undefined ? options.localCommitSha : getLocalGitHeadSha();
  const storedBaseline = repoChanged ? '' : settings.github_installed_sha || '';
  const effectiveBaseline = localHead || storedBaseline;

  const preferredAsset = releaseData ? selectPreferredReleaseAsset(releaseData.assets) : null;
  const releaseTag = releaseData?.tag_name || '';
  const releaseVersion = releaseTag.replace(/^v/i, '');
  const hasNewRelease = Boolean(releaseData && releaseVersion && compareSemver(releaseVersion, currentVersion) > 0);
  const hasNewCommit = Boolean(commitData?.sha && effectiveBaseline && commitData.sha !== effectiveBaseline);

  let reason: UpdateCheckResult['reason'] = 'up_to_date';
  let updateAvailable = false;
  if (hasNewRelease) {
    reason = 'new_release';
    updateAvailable = true;
  } else if (hasNewCommit) {
    reason = 'new_commit';
    updateAvailable = true;
  }

  const checkedAt = new Date().toISOString();

  let installedSha: string | null = effectiveBaseline || null;
  if (options.persistBaselineIfEmpty !== false && !effectiveBaseline && commitData?.sha) {
    installedSha = commitData.sha;
  }

  const fallbackZipUrl = `https://api.github.com/repos/${owner}/${repo}/zipball/${encodeURIComponent(branch)}`;
  const useReleasePackage = hasNewRelease || !hasNewCommit;
  const downloadUrl =
    useReleasePackage && preferredAsset?.browser_download_url
      ? preferredAsset.browser_download_url
      : useReleasePackage && releaseData?.zipball_url && isAllowedGitHubDownloadUrl(releaseData.zipball_url)
        ? releaseData.zipball_url
        : fallbackZipUrl;

  const safeShortSha = commitData?.sha ? commitData.sha.slice(0, 7) : 'latest';
  const downloadFilename =
    useReleasePackage && preferredAsset?.name
      ? preferredAsset.name
      : useReleasePackage && releaseTag
        ? `${repo}-${releaseTag}.zip`
        : `${repo}-${branch.replace(/\//g, '-')}-${safeShortSha}.zip`;

  const result: UpdateCheckResult = {
    repo: fullName,
    branch,
    currentVersion,
    installedSha,
    updateAvailable,
    reason,
    checkedAt,
    release: releaseData
      ? {
          tagName: releaseTag,
          version: releaseVersion || releaseTag,
          name: releaseData.name || releaseTag,
          body: releaseData.body || '',
          publishedAt: releaseData.published_at || null,
          assetName: preferredAsset?.name || null,
          assetSize: preferredAsset?.size ?? null,
          htmlUrl: releaseData.html_url || `https://github.com/${fullName}/releases/latest`,
        }
      : null,
    latestCommit: commitData
      ? {
          sha: commitData.sha,
          shortSha: commitData.sha.slice(0, 7),
          message: String(commitData.commit?.message || '').split('\n')[0],
          authorName: commitData.commit?.author?.name || 'GitHub',
          date: commitData.commit?.author?.date || null,
          htmlUrl: commitData.html_url || `https://github.com/${fullName}/commit/${commitData.sha}`,
        }
      : null,
    downloadFilename,
    downloadSizeBytes: preferredAsset?.size ?? null,
  };

  return { result, downloadUrl };
}

export async function checkGitHubUpdates(
  db: DatabaseSync,
  actor: User,
  options: {
    repo?: string;
    branch?: string;
    fetchImpl?: typeof fetch;
    localCommitSha?: string | null;
  } = {}
): Promise<UpdateCheckResult> {
  const { result } = await resolveGitHubUpdatePayload(db, {
    ...options,
    persistBaselineIfEmpty: true,
  });

  const updatesToSave: Record<string, string> = {
    github_repo: result.repo,
    github_branch: result.branch,
    github_last_checked_at: result.checkedAt,
  };
  if (result.installedSha) {
    updatesToSave.github_installed_sha = result.installedSha;
  }
  updateSettings(db, actor, updatesToSave);

  logAudit(db, actor, 'CHECK_UPDATES', 'system', result.repo, {
    branch: result.branch,
    updateAvailable: result.updateAvailable,
    reason: result.reason,
  });

  return result;
}

export async function downloadGitHubUpdatePackage(
  db: DatabaseSync,
  actor: User,
  options: {
    repo?: string;
    branch?: string;
    fetchImpl?: typeof fetch;
  } = {}
): Promise<{
  filename: string;
  contentType: string;
  buffer: Buffer;
  latestSha: string | null;
}> {
  const { result, downloadUrl } = await resolveGitHubUpdatePayload(db, {
    ...options,
    persistBaselineIfEmpty: false,
  });

  const res = await fetchGitHubWithSafeRedirects(downloadUrl, 'application/octet-stream', options.fetchImpl ?? fetch);
  if (!res.ok) {
    throw new AppError(502, `Failed to download update package from GitHub (HTTP ${res.status})`);
  }

  const arrayBuf = await res.arrayBuffer();
  const buffer = Buffer.from(arrayBuf);
  if (buffer.length === 0) {
    throw new AppError(502, 'Downloaded update package was empty');
  }

  const contentType = res.headers.get('content-type') || 'application/octet-stream';
  logAudit(db, actor, 'DOWNLOAD_UPDATE', 'system', result.repo, {
    filename: result.downloadFilename,
    bytes: buffer.length,
  });

  return {
    filename: result.downloadFilename,
    contentType,
    buffer,
    latestSha: result.latestCommit?.sha || null,
  };
}
