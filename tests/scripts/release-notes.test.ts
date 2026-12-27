import { describe, expect, it } from 'vitest';
import changelogRaw from '../../CHANGELOG.md?raw';
import packageJsonRaw from '../../package.json?raw';
import manifestJsonRaw from '../../public/manifest.json?raw';
import {
  buildCollapsibleCommitLog,
  buildGroupedCommitsSection,
  buildReleaseBody,
  buildReleaseNotes,
  extractChangelogSection,
} from '../../scripts/release-notes.mjs';

const SAMPLE_CHANGELOG = `# Changelog

## [1.2.0] - 2026-12-27

### New Plugins

- **Reply Notify** — completion chime and smart titles.

### Fixes & Performance

- Eliminated streaming reflow storms.

---

## [1.1.0] - 2026-12-25

- Added Wide Chat and Stale Tab Guard.

---

## [1.0.0] - 2026-12-23

- Initial release.
`;

describe('scripts/release-notes', () => {
  it('extracts a matching version section and strips trailing horizontal rules', () => {
    const body = extractChangelogSection(SAMPLE_CHANGELOG, '1.2.0');
    expect(body).toContain('### New Plugins');
    expect(body).toContain('Reply Notify');
    expect(body).toContain('Eliminated streaming reflow storms.');
    expect(body).not.toContain('---');
    expect(body).not.toContain('Wide Chat');
  });

  it('extracts sections with or without a leading v prefix and returns null when missing', () => {
    expect(extractChangelogSection(SAMPLE_CHANGELOG, 'v1.1.0')).toBe(
      '- Added Wide Chat and Stale Tab Guard.'
    );
    expect(extractChangelogSection(SAMPLE_CHANGELOG, '1.0.0')).toBe('- Initial release.');
    expect(extractChangelogSection(SAMPLE_CHANGELOG, '9.9.9')).toBeNull();
    expect(extractChangelogSection(null, '1.2.0')).toBeNull();
  });

  it("renders curated What's New notes with a collapsible Full Commit Log when changelog matches", () => {
    const commits = [
      'abc1234 feat(core): add Command Palette',
      'def5678 fix(handoff): guard mid-stream extraction',
    ];
    const body = buildReleaseBody({
      version: '1.2.0',
      prevTag: 'v1.1.0',
      commits,
      changelogMarkdown: SAMPLE_CHANGELOG,
    });

    expect(body.startsWith("## What's New\n\n")).toBe(true);
    expect(body).toContain('### New Plugins');
    expect(body).toContain('<details>');
    expect(body).toContain('<summary>Full Commit Log (2 commits)</summary>');
    expect(body).toContain('- feat(core): add Command Palette (`abc1234`)');
    expect(body).toContain('- fix(handoff): guard mid-stream extraction (`def5678`)');
    expect(body).toContain('</details>');
  });

  it('uses singular commit label for a single commit and omits details when commit list is empty', () => {
    expect(buildCollapsibleCommitLog(['abc1234 chore: bump version'])).toContain(
      '<summary>Full Commit Log (1 commit)</summary>'
    );
    expect(buildCollapsibleCommitLog([])).toBe('');
  });

  it('falls back cleanly to grouped commits when changelog has no matching version', () => {
    const commits = [
      'aaa1111 feat(ui): add cool feature',
      'bbb2222 fix(core): fix bug',
      'ccc3333 perf(core): speed up render',
    ];
    const body = buildReleaseBody({
      version: '2.0.0',
      prevTag: 'v1.2.0',
      commits,
      changelogMarkdown: SAMPLE_CHANGELOG,
    });

    expect(body).toBe(buildGroupedCommitsSection('v1.2.0', commits));
    expect(body).toContain('## Changes Since v1.2.0');
    expect(body).toContain('### Features');
    expect(body).toContain('### Fixes');
    expect(body).toContain('### Maintenance & Other');
    expect(body).not.toContain('<details>');
  });

  it('builds complete RELEASE_NOTES.md with Quick Install and Checksum sections', () => {
    const notes = buildReleaseNotes({
      version: '1.2.0',
      prevTag: 'v1.1.0',
      commits: ['abc1234 feat(core): release prep'],
      changelogMarkdown: SAMPLE_CHANGELOG,
      zipFileName: 'ai-studio-powerpack-v1.2.0.zip',
      zipSizeKb: '180.5',
      zipSha256: 'deadbeef',
    });

    expect(notes).toContain('# AI Studio Powerpack v1.2.0');
    expect(notes).toContain("## What's New");
    expect(notes).toContain('## Quick Install (Chrome / Chromium)');
    expect(notes).toContain('## Verification & Checksum');
    expect(notes).toContain('`ai-studio-powerpack-v1.2.0.zip` (180.5 KB)');
    expect(notes).toContain('**SHA-256:** `deadbeef`');
  });

  it('builds dual-artifact Chrome + Firefox RELEASE_NOTES.md with both install guides and checksums', () => {
    const notes = buildReleaseNotes({
      version: '1.2.0',
      prevTag: 'v1.1.0',
      commits: ['abc1234 feat(build): add Firefox MV3 support'],
      changelogMarkdown: SAMPLE_CHANGELOG,
      zipFileName: 'ai-studio-powerpack-v1.2.0.zip',
      zipSizeKb: '180.5',
      zipSha256: 'chrome_sha_123',
      firefoxZipFileName: 'ai-studio-powerpack-v1.2.0-firefox.zip',
      firefoxZipSizeKb: '181.2',
      firefoxZipSha256: 'firefox_sha_456',
    });

    expect(notes).toContain('## Quick Install (Chrome / Chromium)');
    expect(notes).toContain('## Quick Install (Firefox MV3)');
    expect(notes).toContain('about:debugging#/runtime/this-firefox');
    expect(notes).toContain('Grant AI Studio Access');
    expect(notes).toContain('`ai-studio-powerpack-v1.2.0.zip` (180.5 KB)');
    expect(notes).toContain('**SHA-256:** `chrome_sha_123`');
    expect(notes).toContain('`ai-studio-powerpack-v1.2.0-firefox.zip` (181.2 KB)');
    expect(notes).toContain('**SHA-256:** `firefox_sha_456`');
    expect(notes).toContain('`npm run build:all`');
  });

  it('repo CHANGELOG.md contains a valid section matching package.json and public/manifest.json', () => {
    const pkg = JSON.parse(packageJsonRaw) as { version: string };
    const manifest = JSON.parse(manifestJsonRaw) as { version: string; permissions: string[] };

    expect(pkg.version).toBe('1.2.0');
    expect(manifest.version).toBe(pkg.version);
    expect(manifest.permissions).toEqual(['storage']);

    const section = extractChangelogSection(changelogRaw, pkg.version);
    expect(section).not.toBeNull();
    expect(section).toContain('### New Plugins');
    expect(section).toContain('### Major Upgrades');
    expect(section).toContain('### Fixes & Performance');
  });
});
