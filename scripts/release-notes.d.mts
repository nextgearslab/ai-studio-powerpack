export interface GroupedCommits {
  features: string[];
  fixes: string[];
  other: string[];
}

export interface ReleaseBodyOptions {
  version: string;
  prevTag: string | null;
  commits: string[];
  changelogMarkdown: string | null;
}

export interface ReleaseNotesOptions extends ReleaseBodyOptions {
  zipFileName: string;
  zipSizeKb: string;
  zipSha256: string;
  firefoxZipFileName?: string;
  firefoxZipSizeKb?: string;
  firefoxZipSha256?: string;
}

export function extractChangelogSection(
  changelogMarkdown: string | null | undefined,
  version: string
): string | null;

export function groupCommits(commits: string[]): GroupedCommits;

export function buildGroupedCommitsSection(
  prevTag: string | null,
  commits: string[]
): string;

export function buildCollapsibleCommitLog(commits: string[]): string;

export function buildReleaseBody(options: ReleaseBodyOptions): string;

export function buildReleaseNotes(options: ReleaseNotesOptions): string;
