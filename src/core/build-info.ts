declare const __AISPP_BUILD_VERSION__: string | undefined;
declare const __AISPP_BUILD_COMMIT__: string | undefined;
declare const __AISPP_BUILD_TIME__: string | undefined;

export const BUILD_VERSION: string =
  typeof __AISPP_BUILD_VERSION__ !== 'undefined' &&
  typeof __AISPP_BUILD_VERSION__ === 'string' &&
  __AISPP_BUILD_VERSION__.trim()
    ? __AISPP_BUILD_VERSION__.trim()
    : 'unknown';

export const BUILD_COMMIT: string =
  typeof __AISPP_BUILD_COMMIT__ !== 'undefined' &&
  typeof __AISPP_BUILD_COMMIT__ === 'string' &&
  __AISPP_BUILD_COMMIT__.trim()
    ? __AISPP_BUILD_COMMIT__.trim()
    : 'unknown';

export const BUILD_TIME: string =
  typeof __AISPP_BUILD_TIME__ !== 'undefined' &&
  typeof __AISPP_BUILD_TIME__ === 'string' &&
  __AISPP_BUILD_TIME__.trim()
    ? __AISPP_BUILD_TIME__.trim()
    : '';

function normalizeVersionValue(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toLowerCase() === 'unknown') return '';
  return trimmed;
}

/**
 * Resolves the extension version by preferring `chrome.runtime.getManifest().version`
 * and falling back to the build-time injected `BUILD_VERSION` before ever returning `'unknown'`.
 */
export function resolveExtensionVersion(
  getManifestVersion?: () => string | undefined,
  buildVersion: string = BUILD_VERSION
): string {
  try {
    const manifestVersion = getManifestVersion
      ? getManifestVersion()
      : globalThis.chrome?.runtime?.getManifest?.()?.version;
    const cleanManifest = normalizeVersionValue(manifestVersion);
    if (cleanManifest) return cleanManifest;
  } catch {
    // Ignore invalidated context or missing chrome.runtime
  }
  const cleanBuild = normalizeVersionValue(buildVersion);
  return cleanBuild || 'unknown';
}

function isRealCommit(commit: string): boolean {
  const c = commit.trim();
  return Boolean(c && c !== 'dev' && c !== 'unknown');
}

function formatUtcMinuteStamp(iso: string): string {
  const trimmed = iso.trim();
  if (!trimmed) return '';
  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms);
  const year = d.getUTCFullYear();
  const month = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  const hours = String(d.getUTCHours()).padStart(2, '0');
  const mins = String(d.getUTCMinutes()).padStart(2, '0');
  return `${year}-${month}-${day} ${hours}:${mins} UTC`;
}

/**
 * Formats the short build commit hash (e.g. `a1b2c3d`), or `''` when unavailable / `'dev'` / `'unknown'`.
 */
export function formatCompactBuildTag(commit: string = BUILD_COMMIT): string {
  const c = typeof commit === 'string' ? commit.trim() : '';
  return isRealCommit(c) ? c : '';
}

/**
 * Formats a version string with build commit & UTC build time:
 * e.g. `1.1.0 (a1b2c3d · 2026-12-26 16:30 UTC)` or `1.1.0` when commit is `'dev'` / `'unknown'`.
 */
export function formatVersionWithBuild(
  version: string,
  commit: string = BUILD_COMMIT,
  builtAt: string = BUILD_TIME
): string {
  const cleanVersion = (version || '').trim() || 'unknown';
  const tag = formatCompactBuildTag(commit);
  if (!tag) return cleanVersion;
  const timeStamp = formatUtcMinuteStamp(builtAt);
  return timeStamp ? `${cleanVersion} (${tag} · ${timeStamp})` : `${cleanVersion} (${tag})`;
}
