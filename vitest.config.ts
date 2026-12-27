import { execSync } from 'node:child_process';
import { defineConfig } from 'vitest/config';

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
    __AISPP_BUILD_COMMIT__: JSON.stringify(getBuildCommit()),
    __AISPP_BUILD_TIME__: JSON.stringify(new Date().toISOString()),
  },
  test: {
    environment: 'jsdom',
    include: ['tests/**/*.test.ts'],
    exclude: ['reference/**', 'dist/**', 'dist-firefox/**', 'node_modules/**'],
  },
});
