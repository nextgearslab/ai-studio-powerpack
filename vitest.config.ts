import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'vitest/config';

function getBuildVersion(): string {
  for (const candidate of [
    path.join(process.cwd(), 'public', 'manifest.json'),
    path.join(process.cwd(), 'package.json'),
  ]) {
    try {
      const parsed = JSON.parse(fs.readFileSync(candidate, 'utf8')) as { version?: unknown };
      if (typeof parsed?.version === 'string' && parsed.version.trim()) {
        return parsed.version.trim();
      }
    } catch {
      // Try next candidate
    }
  }
  return 'unknown';
}

function getBuildCommit(): string {
  try {
    const out = execSync('git rev-parse --short HEAD', {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return out || 'unknown';
  } catch {
    return 'unknown';
  }
}

export default defineConfig({
  define: {
    __AISPP_BUILD_VERSION__: JSON.stringify(getBuildVersion()),
    __AISPP_BUILD_COMMIT__: JSON.stringify(getBuildCommit()),
    __AISPP_BUILD_TIME__: JSON.stringify(new Date().toISOString()),
  },
  test: {
    environment: 'jsdom',
    include: ['tests/**/*.test.ts'],
    exclude: ['reference/**', 'dist/**', 'dist-firefox/**', 'node_modules/**'],
  },
});
