import { describe, expect, it } from 'vitest';
import manifestJsonRaw from '../../public/manifest.json?raw';
import {
  FIREFOX_GECKO_SETTINGS,
  getTargetOutDirName,
  parseBuildTargets,
  transformManifest,
} from '../../scripts/manifest-transform.mjs';

describe('scripts/manifest-transform', () => {
  const baseManifest = JSON.parse(manifestJsonRaw) as Record<string, unknown>;

  it('keeps Chrome manifest free of browser_specific_settings and preserves minimal permissions', () => {
    const withGecko = {
      ...baseManifest,
      browser_specific_settings: { gecko: { id: 'should-be-stripped@example.com' } },
    };
    const chromeManifest = transformManifest(withGecko, 'chrome');

    expect('browser_specific_settings' in chromeManifest).toBe(false);
    expect(chromeManifest.manifest_version).toBe(3);
    expect(chromeManifest.permissions).toEqual(['storage']);
    expect(chromeManifest.host_permissions).toEqual(['https://aistudio.google.com/*']);
    expect(chromeManifest.content_scripts).toEqual(baseManifest.content_scripts);
    // Does not mutate input
    expect('browser_specific_settings' in withGecko).toBe(true);
  });

  it('injects Firefox gecko metadata and preserves storage permission and world MAIN content script', () => {
    const firefoxManifest = transformManifest(baseManifest, 'firefox') as Record<string, unknown>;

    expect(firefoxManifest.browser_specific_settings).toEqual({
      gecko: {
        id: FIREFOX_GECKO_SETTINGS.id,
        strict_min_version: '140.0',
        data_collection_permissions: {
          required: ['none'],
        },
      },
    });
    expect(firefoxManifest.permissions).toEqual(['storage']);
    expect(firefoxManifest.host_permissions).toEqual(['https://aistudio.google.com/*']);
    expect('background' in firefoxManifest).toBe(false);

    const contentScripts = firefoxManifest.content_scripts as Array<{ world?: string; js?: string[] }>;
    expect(contentScripts).toHaveLength(2);
    expect(contentScripts[0]).toMatchObject({ js: ['main-world.js'], world: 'MAIN' });
    expect(contentScripts[1]).toMatchObject({ js: ['content.js'], world: 'ISOLATED' });
    // Original baseManifest untouched
    expect('browser_specific_settings' in baseManifest).toBe(false);
  });

  it('transforms background.service_worker into background.scripts with type module for Firefox', () => {
    const withSw = {
      ...baseManifest,
      background: {
        service_worker: 'background.js',
      },
    };
    const firefoxManifest = transformManifest(withSw, 'firefox') as {
      background?: { scripts?: string[]; type?: string; service_worker?: string };
    };

    expect(firefoxManifest.background).toEqual({
      scripts: ['background.js'],
      type: 'module',
    });
    expect(firefoxManifest.background?.service_worker).toBeUndefined();
    // Chrome keeps background.service_worker intact
    const chromeManifest = transformManifest(withSw, 'chrome') as {
      background?: { service_worker?: string };
    };
    expect(chromeManifest.background).toEqual({ service_worker: 'background.js' });
  });

  it('parses CLI --target flags and maps targets to output directories', () => {
    expect(parseBuildTargets([])).toEqual(['chrome']);
    expect(parseBuildTargets(['--target=chrome'])).toEqual(['chrome']);
    expect(parseBuildTargets(['--target=firefox'])).toEqual(['firefox']);
    expect(parseBuildTargets(['--target', 'firefox'])).toEqual(['firefox']);
    expect(parseBuildTargets(['--target=all'])).toEqual(['chrome', 'firefox']);
    expect(() => parseBuildTargets(['--target=safari'])).toThrow(/Invalid --target/);

    expect(getTargetOutDirName('chrome')).toBe('dist');
    expect(getTargetOutDirName('firefox')).toBe('dist-firefox');
  });
});
