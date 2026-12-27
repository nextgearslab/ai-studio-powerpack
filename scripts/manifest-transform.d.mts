export type BuildTarget = 'chrome' | 'firefox';

export const VALID_BUILD_TARGETS: readonly BuildTarget[];

export const FIREFOX_GECKO_SETTINGS: {
  readonly id: string;
  readonly strict_min_version: string;
  readonly data_collection_permissions: {
    readonly required: readonly string[];
  };
};

export function getTargetOutDirName(target: BuildTarget): 'dist' | 'dist-firefox';

export function parseBuildTargets(argv?: string[]): BuildTarget[];

export function transformManifest<T extends Record<string, unknown>>(
  baseManifest: T,
  target?: BuildTarget
): Record<string, unknown>;
