import { describe, expect, it } from 'vitest';
import {
  BUILD_COMMIT,
  BUILD_TIME,
  formatCompactBuildTag,
  formatVersionWithBuild,
} from '../../src/core/build-info';

describe('build-info helpers', () => {
  it('exposes injected build metadata or safe fallback strings', () => {
    expect(typeof BUILD_COMMIT).toBe('string');
    expect(BUILD_COMMIT.length).toBeGreaterThan(0);
    expect(typeof BUILD_TIME).toBe('string');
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
