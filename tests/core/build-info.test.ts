import { describe, expect, it } from 'vitest';
import {
  BUILD_COMMIT,
  BUILD_TIME,
  BUILD_VERSION,
  formatCompactBuildTag,
  formatVersionWithBuild,
  resolveExtensionVersion,
} from '../../src/core/build-info';

describe('build-info helpers', () => {
  it('exposes injected build metadata including version and safe fallback strings', () => {
    expect(typeof BUILD_VERSION).toBe('string');
    expect(BUILD_VERSION.length).toBeGreaterThan(0);
    expect(BUILD_VERSION).not.toBe('unknown');
    expect(typeof BUILD_COMMIT).toBe('string');
    expect(BUILD_COMMIT.length).toBeGreaterThan(0);
    expect(typeof BUILD_TIME).toBe('string');
  });

  it('resolves extension version preferring manifest version and falling back to build version', () => {
    expect(resolveExtensionVersion(() => '2.3.4', '1.2.0')).toBe('2.3.4');
    expect(resolveExtensionVersion(() => undefined, '1.2.0')).toBe('1.2.0');
    expect(resolveExtensionVersion(() => '', '1.2.0')).toBe('1.2.0');
    expect(resolveExtensionVersion(() => 'unknown', '1.2.0')).toBe('1.2.0');
    expect(
      resolveExtensionVersion(() => {
        throw new Error('Extension context invalidated');
      }, '1.2.0')
    ).toBe('1.2.0');
    expect(resolveExtensionVersion(() => undefined)).toBe(BUILD_VERSION);
    expect(resolveExtensionVersion(() => undefined, 'unknown')).toBe('unknown');
  });

  it('formats compact build tags and suppresses dev/unknown placeholders', () => {
    expect(formatCompactBuildTag('a1b2c3d')).toBe('a1b2c3d');
    expect(formatCompactBuildTag('  deadbee  ')).toBe('deadbee');
    expect(formatCompactBuildTag('dev')).toBe('');
    expect(formatCompactBuildTag('unknown')).toBe('');
    expect(formatCompactBuildTag('')).toBe('');
  });

  it('formats version with build commit and compact UTC timestamp', () => {
    expect(formatVersionWithBuild('1.1.0', 'a1b2c3d', '2026-12-26T16:30:45.123Z')).toBe(
      '1.1.0 (a1b2c3d · 2026-12-26 16:30 UTC)'
    );
    expect(formatVersionWithBuild('1.1.0', 'a1b2c3d', '')).toBe('1.1.0 (a1b2c3d)');
    expect(formatVersionWithBuild('1.1.0', 'a1b2c3d', 'not-a-date')).toBe('1.1.0 (a1b2c3d)');
    expect(formatVersionWithBuild('1.1.0', 'dev', '2026-12-26T16:30:00Z')).toBe('1.1.0');
    expect(formatVersionWithBuild('1.1.0', 'unknown', '2026-12-26T16:30:00Z')).toBe('1.1.0');
    expect(formatVersionWithBuild('', 'unknown', '')).toBe('unknown');
  });
});
