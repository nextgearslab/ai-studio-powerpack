/**
 * Pure manifest transformation & target parsing helpers for dual-target
 * Chrome + Firefox MV3 builds from a single shared codebase.
 */

export const VALID_BUILD_TARGETS = Object.freeze(['chrome', 'firefox']);

export const FIREFOX_GECKO_SETTINGS = Object.freeze({
  id: 'ai-studio-powerpack@nextgearslab.github.io',
  strict_min_version: '140.0',
  data_collection_permissions: Object.freeze({
    required: Object.freeze(['none']),
  }),
});

/**
 * Return the output directory name for a build target.
 * @param {'chrome' | 'firefox'} target
 */
export function getTargetOutDirName(target) {
  if (target === 'chrome') return 'dist';
  if (target === 'firefox') return 'dist-firefox';
  throw new RangeError(`Unsupported build target "${target}". Expected "chrome" or "firefox".`);
}

/**
 * Parse `--target=chrome|firefox|all` (or `--target <value>`) from CLI arguments.
 * Defaults to `['chrome']`.
 * @param {string[]} argv
 * @returns {Array<'chrome' | 'firefox'>}
 */
export function parseBuildTargets(argv = []) {
  let rawTarget = 'chrome';

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith('--target=')) {
      rawTarget = arg.slice('--target='.length).trim().toLowerCase();
    } else if (arg === '--target' && i + 1 < argv.length) {
      rawTarget = String(argv[i + 1]).trim().toLowerCase();
      i += 1;
    }
  }

  if (rawTarget === 'all') {
    return ['chrome', 'firefox'];
  }
  if (rawTarget === 'chrome' || rawTarget === 'firefox') {
    return [rawTarget];
  }
  throw new Error(
    `Invalid --target "${rawTarget}". Supported values: chrome, firefox, all.`
  );
}

/**
 * Pure transformation of `public/manifest.json` for Chrome or Firefox MV3.
 * Never mutates the input manifest object.
 *
 * - `chrome`: strips any `browser_specific_settings` to keep Chrome `dist/manifest.json` clean.
 * - `firefox`:
 *   - injects `browser_specific_settings.gecko` (id, strict_min_version 140.0, data_collection_permissions)
 *   - transforms `background.service_worker` (if present) into `background: { scripts: [worker], type: "module" }`
 *   - preserves `content_scripts` including `world: "MAIN"` (natively supported in Firefox 128+)
 *   - preserves minimal `permissions` and `host_permissions`
 *
 * @param {Record<string, any>} baseManifest
 * @param {'chrome' | 'firefox'} target
 */
export function transformManifest(baseManifest, target = 'chrome') {
  if (!baseManifest || typeof baseManifest !== 'object' || Array.isArray(baseManifest)) {
    throw new TypeError('baseManifest must be a plain object.');
  }
  if (target !== 'chrome' && target !== 'firefox') {
    throw new RangeError(`Unsupported build target "${target}". Expected "chrome" or "firefox".`);
  }

  const manifest = JSON.parse(JSON.stringify(baseManifest));

  if (target === 'chrome') {
    delete manifest.browser_specific_settings;
    return manifest;
  }

  // Firefox MV3 target
  manifest.browser_specific_settings = {
    gecko: {
      id: FIREFOX_GECKO_SETTINGS.id,
      strict_min_version: FIREFOX_GECKO_SETTINGS.strict_min_version,
      data_collection_permissions: {
        required: [...FIREFOX_GECKO_SETTINGS.data_collection_permissions.required],
      },
    },
  };

  if (
    manifest.background &&
    typeof manifest.background === 'object' &&
    typeof manifest.background.service_worker === 'string' &&
    manifest.background.service_worker.trim().length > 0
  ) {
    const worker = manifest.background.service_worker.trim();
    const { service_worker: _unused, ...restBackground } = manifest.background;
    manifest.background = {
      ...restBackground,
      scripts: [worker],
      type: 'module',
    };
  }

  return manifest;
}
