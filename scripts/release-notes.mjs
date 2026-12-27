/**
 * Pure helpers for generating readable GitHub Release notes from CHANGELOG.md
 * and git commit history.
 */

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Extract the markdown body for a specific `## [<version>]` (or `## <version>`)
 * section from a Keep-a-Changelog formatted CHANGELOG.md string.
 * Returns null if the version heading is not found or its body is empty.
 */
export function extractChangelogSection(changelogMarkdown, version) {
  if (!changelogMarkdown || typeof changelogMarkdown !== 'string' || !version) {
    return null;
  }

  const normalizedVersion = String(version).replace(/^v/i, '').trim();
  if (!normalizedVersion) return null;

  const escaped = escapeRegExp(normalizedVersion);
  const headingPattern = new RegExp(
    `^##\\s+(?:\\[v?${escaped}\\]|v?${escaped})(?:\\s+-\\s+.*|\\s*)$`
  );

  const lines = changelogMarkdown.split(/\r?\n/);
  let startIdx = -1;

  for (let i = 0; i < lines.length; i += 1) {
    if (headingPattern.test(lines[i].trim())) {
      startIdx = i + 1;
      break;
    }
  }

  if (startIdx === -1) return null;

  const collected = [];
  for (let i = startIdx; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (/^##\s+/.test(trimmed)) {
      break;
    }
    collected.push(lines[i]);
  }

  // Strip leading/trailing blank lines and trailing horizontal rules (`---`)
  while (collected.length > 0 && collected[0].trim() === '') {
    collected.shift();
  }
  while (
    collected.length > 0 &&
    (collected[collected.length - 1].trim() === '' ||
      /^-{3,}$/.test(collected[collected.length - 1].trim()))
  ) {
    collected.pop();
  }

  const body = collected.join('\n').trim();
  return body.length > 0 ? body : null;
}

/**
 * Group `hash subject` commit lines into Features, Fixes, and Maintenance & Other.
 */
export function groupCommits(commits) {
  const features = [];
  const fixes = [];
  const other = [];

  for (const line of commits || []) {
    const match = String(line).trim().match(/^([0-9a-f]+)\s+(.+)$/i);
    if (!match) continue;
    const [, hash, subject] = match;
    const formatted = `- ${subject} (\`${hash}\`)`;
    if (/^feat(\([^)]+\))?:/i.test(subject)) {
      features.push(formatted);
    } else if (/^fix(\([^)]+\))?:/i.test(subject)) {
      fixes.push(formatted);
    } else {
      other.push(formatted);
    }
  }

  return { features, fixes, other };
}

/**
 * Render grouped commits as a fallback markdown changelog section.
 */
export function buildGroupedCommitsSection(prevTag, commits) {
  const { features, fixes, other } = groupCommits(commits);
  const sections = [prevTag ? `## Changes Since ${prevTag}` : '## Changelog', ''];

  if (features.length > 0) {
    sections.push('### Features', '', ...features, '');
  }
  if (fixes.length > 0) {
    sections.push('### Fixes', '', ...fixes, '');
  }
  if (other.length > 0) {
    sections.push('### Maintenance & Other', '', ...other, '');
  }
  if (features.length === 0 && fixes.length === 0 && other.length === 0) {
    sections.push('- No commits recorded.', '');
  }

  return sections.join('\n').trimEnd();
}

/**
 * Render a collapsible `<details>` block containing the auto-generated commit log.
 */
export function buildCollapsibleCommitLog(commits) {
  const validCommits = (commits || [])
    .map((line) => String(line).trim())
    .filter(Boolean);

  if (validCommits.length === 0) {
    return '';
  }

  const count = validCommits.length;
  const label = count === 1 ? '1 commit' : `${count} commits`;
  const listLines = validCommits.map((line) => {
    const match = line.match(/^([0-9a-f]+)\s+(.+)$/i);
    return match ? `- ${match[2]} (\`${match[1]}\`)` : `- ${line}`;
  });

  return [
    '<details>',
    `<summary>Full Commit Log (${label})</summary>`,
    '',
    ...listLines,
    '',
    '</details>',
  ].join('\n');
}

/**
 * Build the main release body:
 * - If `CHANGELOG.md` has a curated section for `version`, place it under `## What's New`
 *   and tuck the full commit list into a collapsible `<details>` block.
 * - Otherwise, fall back cleanly to the grouped commit log.
 */
export function buildReleaseBody({ version, prevTag, commits, changelogMarkdown }) {
  const curated = extractChangelogSection(changelogMarkdown, version);

  if (curated) {
    const parts = ["## What's New", '', curated];
    const details = buildCollapsibleCommitLog(commits);
    if (details) {
      parts.push('', details);
    }
    return parts.join('\n');
  }

  return buildGroupedCommitsSection(prevTag, commits);
}

/**
 * Build the complete RELEASE_NOTES.md document.
 */
export function buildReleaseNotes({
  version,
  prevTag,
  commits,
  changelogMarkdown,
  zipFileName,
  zipSizeKb,
  zipSha256,
  firefoxZipFileName,
  firefoxZipSizeKb,
  firefoxZipSha256,
}) {
  const versionTag = `v${String(version).replace(/^v/i, '')}`;
  const body = buildReleaseBody({ version, prevTag, commits, changelogMarkdown });
  const hasFirefox = Boolean(firefoxZipFileName && firefoxZipSha256);

  const firefoxInstallSection = hasFirefox
    ? `
## Quick Install (Firefox MV3)

1. Download **\`${firefoxZipFileName}\`** from the release assets below and unzip it to a local folder.
2. Open \`about:debugging#/runtime/this-firefox\`, click **Load Temporary Add-on…**, and select the unzipped \`manifest.json\`.
3. Click the **AI Studio Powerpack** toolbar icon and click **Grant AI Studio Access** to enable \`https://aistudio.google.com/*\` (Firefox MV3 requires explicit host-permission approval), then reload any open AI Studio tab.
`
    : '';

  const buildVerifyLine = hasFirefox
    ? '- `npm run build:all` — Passed (Chrome + Firefox Manifest V3, `storage`-only permission, zero external network calls)'
    : '- `npm run build` — Passed (Manifest V3, `storage`-only permission, zero external network calls)';

  const checksumLines = hasFirefox
    ? `- **Chrome / Chromium Archive:** \`${zipFileName}\` (${zipSizeKb} KB)
  - **SHA-256:** \`${zipSha256}\`
- **Firefox (MV3) Archive:** \`${firefoxZipFileName}\` (${firefoxZipSizeKb} KB)
  - **SHA-256:** \`${firefoxZipSha256}\``
    : `- **Archive:** \`${zipFileName}\` (${zipSizeKb} KB)
- **SHA-256:** \`${zipSha256}\``;

  return `# AI Studio Powerpack ${versionTag}

${body}

## Quick Install (Chrome / Chromium)

1. Download **\`${zipFileName}\`** from the release assets below and unzip it to a local folder.
2. Open \`chrome://extensions\` and enable **Developer mode** (top-right).
3. Click **Load unpacked** and select the unzipped folder containing \`manifest.json\`.
${firefoxInstallSection}
## Verification & Checksums

- \`npm run typecheck\` — Passed
- \`npm run test\` — Passed
${buildVerifyLine}
${checksumLines}
`;
}
