import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { UpdateCheckResult, User } from '../../src/types/omnipos.ts';
import type { DbClient } from '../dbClient.ts';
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
  const appRootEnv = process.env.OMNIPOS_APP_ROOT?.trim();
  const metaDir =
    typeof import.meta !== 'undefined' && import.meta.url
      ? path.dirname(fileURLToPath(import.meta.url))
      : process.cwd();
  const candidates = [
    ...(appRootEnv ? [path.resolve(appRootEnv, 'package.json')] : []),
    path.resolve(process.cwd(), 'package.json'),
    path.resolve(metaDir, '../package.json'),
    path.resolve(metaDir, '../../package.json'),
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

function resolveGitHubAcceptHeader(url: URL, mode: 'api' | 'download'): string {
  if (mode === 'api') {
    return 'application/vnd.github+json';
  }
  const host = url.hostname.toLowerCase();
  if (host === 'api.github.com') {
    if (/\/releases\/assets\/\d+$/i.test(url.pathname)) {
      return 'application/octet-stream';
    }
    return 'application/vnd.github+json';
  }
  return 'application/octet-stream, */*;q=0.8';
}

async function fetchGitHubWithSafeRedirects(
  initialUrl: string,
  mode: 'api' | 'download',
  fetchImpl: typeof fetch
): Promise<Response> {
  let currentUrl = initialUrl;
  for (let hop = 0; hop < 6; hop += 1) {
    if (!isAllowedGitHubDownloadUrl(currentUrl)) {
      throw new AppError(400, 'Blocked unsafe redirect host during GitHub request');
    }

    const parsed = new URL(currentUrl);
    const headers: Record<string, string> = {
      Accept: resolveGitHubAcceptHeader(parsed, mode),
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

function selectPreferredPatchAsset(assets: GitHubReleaseApi['assets'] = []) {
  if (!Array.isArray(assets) || assets.length === 0) return null;
  return (
    assets.find(
      (a) =>
        a.name.toLowerCase().endsWith('.tar.gz') &&
        a.name.toLowerCase().includes('omnipos-patch') &&
        isAllowedGitHubDownloadUrl(a.browser_download_url)
    ) ||
    assets.find(
      (a) => a.name.toLowerCase().endsWith('.tar.gz') && isAllowedGitHubDownloadUrl(a.browser_download_url)
    ) ||
    null
  );
}

async function resolveGitHubUpdatePayload(
  db: DbClient,
  options: {
    repo?: string;
    branch?: string;
    fetchImpl?: typeof fetch;
    localCommitSha?: string | null;
    persistBaselineIfEmpty?: boolean;
    liveAppDir?: string;
  } = {}
): Promise<{
  result: UpdateCheckResult;
  downloadUrl: string;
  patchDownloadUrl: string | null;
}> {
  const settings = await getSettings(db);
  const rawRepo = options.repo !== undefined ? options.repo : settings.github_repo || '';
  const { owner, repo, fullName } = parseGitHubRepo(rawRepo);
  const branch = validateGitHubBranch(options.branch !== undefined ? options.branch : settings.github_branch);
  const fetchImpl = options.fetchImpl ?? fetch;

  const releaseUrl = `https://api.github.com/repos/${owner}/${repo}/releases/latest`;
  const commitUrl = `https://api.github.com/repos/${owner}/${repo}/commits/${encodeURIComponent(branch)}`;

  let releaseData: GitHubReleaseApi | null = null;
  const releaseRes = await fetchGitHubWithSafeRedirects(releaseUrl, 'api', fetchImpl);
  if (releaseRes.ok) {
    releaseData = (await releaseRes.json()) as GitHubReleaseApi;
  } else if (releaseRes.status !== 404) {
    throw new AppError(
      releaseRes.status === 403 ? 429 : 502,
      `GitHub release check failed (HTTP ${releaseRes.status})`
    );
  }

  let commitData: GitHubCommitApi | null = null;
  const commitRes = await fetchGitHubWithSafeRedirects(commitUrl, 'api', fetchImpl);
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
  const patchAsset = releaseData ? selectPreferredPatchAsset(releaseData.assets) : null;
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

  const liveDir = options.liveAppDir ?? process.env.OMNIPOS_LIVE_APP_DIR?.trim();
  const hasPatchPackage = Boolean(hasNewRelease && patchAsset);
  const canApplyInApp = Boolean(liveDir && hasPatchPackage);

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
    hasPatchPackage,
    canApplyInApp,
  };

  return {
    result,
    downloadUrl,
    patchDownloadUrl: patchAsset?.browser_download_url || null,
  };
}

export async function checkGitHubUpdates(
  db: DbClient,
  actor: User,
  options: {
    repo?: string;
    branch?: string;
    fetchImpl?: typeof fetch;
    localCommitSha?: string | null;
    liveAppDir?: string;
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
  await updateSettings(db, actor, updatesToSave);

  await logAudit(db, actor, 'CHECK_UPDATES', 'system', result.repo, {
    branch: result.branch,
    updateAvailable: result.updateAvailable,
    reason: result.reason,
  });

  return result;
}

export async function downloadGitHubUpdatePackage(
  db: DbClient,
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

  const res = await fetchGitHubWithSafeRedirects(downloadUrl, 'download', options.fetchImpl ?? fetch);
  if (!res.ok) {
    throw new AppError(502, `Failed to download update package from GitHub (HTTP ${res.status})`);
  }

  const arrayBuf = await res.arrayBuffer();
  const buffer = Buffer.from(arrayBuf);
  if (buffer.length === 0) {
    throw new AppError(502, 'Downloaded update package was empty');
  }

  const contentType = res.headers.get('content-type') || 'application/octet-stream';
  await logAudit(db, actor, 'DOWNLOAD_UPDATE', 'system', result.repo, {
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

const MAX_PATCH_UNCOMPRESSED_BYTES = 50 * 1024 * 1024;

function parsePaxPath(buf: Buffer): string | null {
  const str = buf.toString('utf8');
  for (const line of str.split('\n')) {
    const eqIdx = line.indexOf('=');
    if (eqIdx === -1) continue;
    const spaceIdx = line.indexOf(' ');
    if (spaceIdx === -1 || spaceIdx > eqIdx) continue;
    const key = line.slice(spaceIdx + 1, eqIdx);
    if (key === 'path') {
      return line.slice(eqIdx + 1);
    }
  }
  return null;
}

function sanitizePatchEntryPath(rawPath: string): string {
  const normalized = String(rawPath || '')
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/\/+$/, '');
  if (!normalized || normalized === '.') return '';
  if (normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized) || normalized.includes('\0')) {
    throw new AppError(400, 'Unsafe path inside update archive');
  }
  const parts = normalized.split('/');
  if (parts.some((seg) => seg === '..' || seg === '')) {
    throw new AppError(400, 'Invalid path traversal in update archive');
  }
  const allowed =
    normalized === 'package.json' ||
    normalized === 'server.cjs' ||
    normalized === 'server.jsc' ||
    normalized === 'dist' ||
    normalized.startsWith('dist/');
  if (!allowed) {
    throw new AppError(400, `Unexpected file in update archive: ${normalized}`);
  }
  return normalized;
}

export function extractSafeTarGz(tarGzBuffer: Buffer, destDir: string): void {
  let tarBuf: Buffer;
  try {
    tarBuf = zlib.gunzipSync(tarGzBuffer, { maxOutputLength: MAX_PATCH_UNCOMPRESSED_BYTES });
  } catch {
    throw new AppError(400, 'Invalid or oversized gzip update archive');
  }

  const resolvedRoot = path.resolve(destDir);
  fs.mkdirSync(resolvedRoot, { recursive: true });

  let offset = 0;
  let nextPaxPath: string | null = null;

  while (offset + 512 <= tarBuf.length) {
    const header = tarBuf.subarray(offset, offset + 512);
    offset += 512;

    if (header.every((b) => b === 0)) {
      break;
    }

    const readString = (start: number, len: number) => {
      const slice = header.subarray(start, start + len);
      const zeroIdx = slice.indexOf(0);
      return slice.subarray(0, zeroIdx === -1 ? len : zeroIdx).toString('utf8');
    };

    const namePart = readString(0, 100);
    const sizeOctal = readString(124, 12).trim();
    const typeFlag = readString(156, 1) || '0';
    const prefixPart = readString(345, 155);
    const size = Number.parseInt(sizeOctal || '0', 8);
    if (!Number.isFinite(size) || size < 0 || offset + size > tarBuf.length) {
      throw new AppError(400, 'Corrupt tar entry inside update archive');
    }

    const dataSlice = tarBuf.subarray(offset, offset + size);
    const paddedSize = Math.ceil(size / 512) * 512;
    offset += paddedSize;

    if (typeFlag === 'x') {
      nextPaxPath = parsePaxPath(dataSlice);
      continue;
    }
    if (typeFlag === 'g') {
      continue;
    }

    const combinedName = nextPaxPath || (prefixPart ? `${prefixPart}/${namePart}` : namePart);
    nextPaxPath = null;

    const cleanRel = sanitizePatchEntryPath(combinedName);
    if (!cleanRel) continue;

    const targetPath = path.resolve(resolvedRoot, cleanRel);
    if (targetPath !== resolvedRoot && !targetPath.startsWith(resolvedRoot + path.sep)) {
      throw new AppError(400, 'Path escape detected while extracting update');
    }

    if (typeFlag === '5') {
      fs.mkdirSync(targetPath, { recursive: true });
    } else if (typeFlag === '0' || typeFlag === '\0') {
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      fs.writeFileSync(targetPath, dataSlice);
    } else {
      throw new AppError(400, 'Unsupported symlink or special entry in update archive');
    }
  }
}

export async function applyGitHubUpdateInApp(
  db: DbClient,
  actor: User,
  options: {
    repo?: string;
    branch?: string;
    fetchImpl?: typeof fetch;
    liveAppDir?: string;
  } = {}
): Promise<{
  applied: boolean;
  version: string;
  relaunchRequired: boolean;
}> {
  const liveAppDir = (options.liveAppDir ?? process.env.OMNIPOS_LIVE_APP_DIR ?? '').trim();
  if (!liveAppDir) {
    throw new AppError(400, 'In-app patching is only available in the installed desktop app');
  }

  const { result, patchDownloadUrl } = await resolveGitHubUpdatePayload(db, {
    ...options,
    persistBaselineIfEmpty: false,
    liveAppDir,
  });

  if (!result.updateAvailable || result.reason !== 'new_release' || !patchDownloadUrl) {
    throw new AppError(400, 'No ready in-app release patch package found on GitHub');
  }

  const res = await fetchGitHubWithSafeRedirects(patchDownloadUrl, 'download', options.fetchImpl ?? fetch);
  if (!res.ok) {
    throw new AppError(502, `Failed to download update patch from GitHub (HTTP ${res.status})`);
  }
  const patchBuf = Buffer.from(await res.arrayBuffer());
  if (patchBuf.length === 0) {
    throw new AppError(502, 'Downloaded update patch archive was empty');
  }

  const parentDir = path.dirname(path.resolve(liveAppDir));
  fs.mkdirSync(parentDir, { recursive: true });
  const stagingDir = path.join(parentDir, `live-app-staging-${Date.now()}`);
  const oldBackupDir = path.join(parentDir, `live-app-old-${Date.now()}`);

  try {
    extractSafeTarGz(patchBuf, stagingDir);

    const pkgPath = path.join(stagingDir, 'package.json');
    const serverCjsPath = path.join(stagingDir, 'server.cjs');
    const indexHtmlPath = path.join(stagingDir, 'dist', 'index.html');
    if (!fs.existsSync(pkgPath) || !fs.existsSync(serverCjsPath) || !fs.existsSync(indexHtmlPath)) {
      throw new AppError(400, 'Update patch is missing required application files');
    }

    const parsedPkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: string };
    const nextVersion = String(parsedPkg.version || result.release?.version || '').trim();
    if (!nextVersion) {
      throw new AppError(400, 'Update patch package.json is missing version');
    }

    if (fs.existsSync(liveAppDir)) {
      fs.renameSync(liveAppDir, oldBackupDir);
    }
    try {
      fs.renameSync(stagingDir, liveAppDir);
    } catch (swapErr) {
      if (fs.existsSync(oldBackupDir) && !fs.existsSync(liveAppDir)) {
        fs.renameSync(oldBackupDir, liveAppDir);
      }
      throw swapErr;
    }
    if (fs.existsSync(oldBackupDir)) {
      fs.rmSync(oldBackupDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    }

    const updatesToSave: Record<string, string> = {
      github_repo: result.repo,
      github_branch: result.branch,
      github_last_checked_at: new Date().toISOString(),
    };
    if (result.latestCommit?.sha) {
      updatesToSave.github_installed_sha = result.latestCommit.sha;
    }
    await updateSettings(db, actor, updatesToSave);

    await logAudit(db, actor, 'APPLY_UPDATE', 'system', result.repo, {
      version: nextVersion,
      sha: result.latestCommit?.sha || null,
    });

    return {
      applied: true,
      version: nextVersion,
      relaunchRequired: true,
    };
  } finally {
    if (fs.existsSync(stagingDir)) {
      fs.rmSync(stagingDir, { recursive: true, force: true });
    }
  }
}
