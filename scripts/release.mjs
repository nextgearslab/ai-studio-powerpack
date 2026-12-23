import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const rootDir = process.cwd();
const distDir = path.join(rootDir, 'dist');
const releaseBaseDir = path.join(rootDir, 'release');

function runStep(label, command, args, options = {}) {
  console.log(`\n[release] ${label}...`);
  const result =
    process.platform === 'win32'
      ? spawnSync('cmd.exe', ['/d', '/s', '/c', `${command} ${args.join(' ')}`], {
          cwd: rootDir,
          stdio: 'inherit',
          shell: false,
          ...options,
        })
      : spawnSync(command, args, {
          cwd: rootDir,
          stdio: 'inherit',
          shell: false,
          ...options,
        });
  if (result.error) {
    throw new Error(`${label} failed to launch: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(`${label} exited with code ${result.status}`);
  }
}

function runCapture(command, args) {
  const result = spawnSync(command, args, {
    cwd: rootDir,
    encoding: 'utf8',
    shell: false,
  });
  if (result.error || result.status !== 0) {
    return null;
  }
  return (result.stdout || '').trim();
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function sha256File(filePath) {
  const hash = createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function createZipFromDist(zipPath) {
  if (process.platform === 'win32') {
    const psScript = [
      "$ErrorActionPreference = 'Stop'",
      "$ProgressPreference = 'SilentlyContinue'",
      `Compress-Archive -Path '${distDir.replace(/'/g, "''")}\\*' -DestinationPath '${zipPath.replace(/'/g, "''")}' -Force`,
    ].join('; ');
    const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], {
      cwd: rootDir,
      stdio: 'inherit',
      shell: false,
    });
    if (result.error || result.status !== 0) {
      throw new Error(`PowerShell Compress-Archive failed (exit ${result.status ?? 'error'}).`);
    }
    return;
  }

  const result = spawnSync('zip', ['-r', '-q', zipPath, '.'], {
    cwd: distDir,
    stdio: 'inherit',
    shell: false,
  });
  if (result.error || result.status !== 0) {
    throw new Error(`zip command failed (exit ${result.status ?? 'error'}). Ensure 'zip' is installed.`);
  }
}

function getPreviousVersionTag(currentVersion) {
  const rawTags = runCapture('git', ['tag', '--list', 'v*', '--sort=-version:refname']);
  if (!rawTags) return null;
  const tags = rawTags
    .split(/\r?\n/)
    .map((t) => t.trim())
    .filter(Boolean);
  const currentTag = `v${currentVersion}`;
  return tags.find((t) => t !== currentTag) ?? null;
}

function getCommitSubjectsSince(prevTag) {
  const range = prevTag ? `${prevTag}..HEAD` : 'HEAD';
  const raw = runCapture('git', ['log', range, '--pretty=format:%h %s']);
  if (!raw) return [];
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function buildChangelogSection(version, prevTag, commits) {
  if (!prevTag && version === '1.0.0') {
    const lines = [
      '## Highlights',
      '',
      '- **8 Modular Plugins (live-toggleable, zero page reload):**',
      '  - **Config Save** — Auto-saves & restores model, thinking level, and tool toggles with zero-flash `document_start` model redirect.',
      '  - **Draft Guard** — Auto-saves unsent drafts per chat and across new Playground tabs.',
      '  - **Real Sidebar Links** — Native `<a>` overlays for middle-click, Ctrl/Cmd+click, and right-click with route learning.',
      '  - **No Idle FX** — Disables seasonal frost/diorama and idle prompt-box animations.',
      '  - **Handoff Workflow** — Full-Chat Memory Transfer briefs (`Universal`, `Coding / Repo`, `Custom`) with mid-run quota-limit fallback model picker and autosave wait.',
      '  - **Usage Meter** — Live per-turn token tracker, Midnight Pacific reset countdown, 5-tab analytics dashboard, learned weekday/weekend daily caps, lockout detection, and CSV/JSON import & export.',
      '  - **Read Aloud** — On-demand speech playback per model reply with floating mini-player, ranked voice picker, and live voice preview.',
      '  - **Voice Chat** *(OFF by default)* — Hands-free voice loop with auto-read, auto-mic, and silence auto-send.',
      '- **Privacy & Security:** `storage`-only manifest permission, scoped strictly to `https://aistudio.google.com/*`, zero external network calls, zero telemetry, zero `innerHTML`, and Shadow DOM UI isolation.',
    ];

    if (commits.length > 0) {
      lines.push('', '## Included Commits', '');
      for (const c of commits) {
        lines.push(`- ${c}`);
      }
    }
    return lines.join('\n');
  }

  const features = [];
  const fixes = [];
  const other = [];

  for (const line of commits) {
    const match = line.match(/^([0-9a-f]+)\s+(.+)$/i);
    if (!match) continue;
    const [, hash, subject] = match;
    if (/^feat(\([^)]+\))?:/i.test(subject)) {
      features.push(`- ${subject} (\`${hash}\`)`);
    } else if (/^fix(\([^)]+\))?:/i.test(subject)) {
      fixes.push(`- ${subject} (\`${hash}\`)`);
    } else {
      other.push(`- ${subject} (\`${hash}\`)`);
    }
  }

  const sections = [
    prevTag ? `## Changes Since ${prevTag}` : '## Changelog',
    '',
  ];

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

function main() {
  // 1. Run full verification & production build
  runStep('Typechecking (npm run typecheck)', 'npm', ['run', 'typecheck']);
  runStep('Running tests (npm run test)', 'npm', ['run', 'test']);
  runStep('Building extension (npm run build)', 'npm', ['run', 'build']);

  // 2. Read & verify version consistency across public/manifest.json, package.json, and dist/manifest.json
  const manifest = readJson(path.join(rootDir, 'public', 'manifest.json'));
  const pkg = readJson(path.join(rootDir, 'package.json'));
  const distManifestPath = path.join(distDir, 'manifest.json');

  if (!manifest.version || typeof manifest.version !== 'string') {
    throw new Error('public/manifest.json is missing a valid "version" string.');
  }
  if (manifest.version !== pkg.version) {
    throw new Error(
      `Version mismatch: public/manifest.json has "${manifest.version}" but package.json has "${pkg.version}".`
    );
  }
  if (!fs.existsSync(distManifestPath)) {
    throw new Error('dist/manifest.json not found after build.');
  }

  const version = manifest.version;
  const versionTag = `v${version}`;
  const releaseDir = path.join(releaseBaseDir, versionTag);
  const zipFileName = `ai-studio-powerpack-${versionTag}.zip`;
  const zipPath = path.join(releaseDir, zipFileName);
  const notesPath = path.join(releaseDir, 'RELEASE_NOTES.md');

  // 3. Cleanly recreate release/v<version>/
  fs.rmSync(releaseDir, { recursive: true, force: true });
  fs.mkdirSync(releaseDir, { recursive: true });

  // 4. Zip dist/ with manifest.json at archive root
  console.log(`\n[release] Packaging dist/ -> release/${versionTag}/${zipFileName}...`);
  createZipFromDist(zipPath);

  if (!fs.existsSync(zipPath)) {
    throw new Error(`Expected zip file was not created at ${zipPath}`);
  }

  const zipStats = fs.statSync(zipPath);
  const zipSha256 = sha256File(zipPath);
  const zipSizeKb = (zipStats.size / 1024).toFixed(1);

  // 5. Generate release/v<version>/RELEASE_NOTES.md
  const prevTag = getPreviousVersionTag(version);
  const commits = getCommitSubjectsSince(prevTag);
  const changelog = buildChangelogSection(version, prevTag, commits);

  const releaseNotes = `# AI Studio Powerpack ${versionTag}

${changelog}

## Quick Install (Chrome / Chromium)

1. Download **\`${zipFileName}\`** from the release assets below and unzip it to a local folder.
2. Open \`chrome://extensions\` and enable **Developer mode** (top-right).
3. Click **Load unpacked** and select the unzipped folder containing \`manifest.json\`.

## Verification & Checksum

- \`npm run typecheck\` — Passed
- \`npm run test\` — Passed
- \`npm run build\` — Passed (Manifest V3, \`storage\`-only permission, zero external network calls)
- **Archive:** \`${zipFileName}\` (${zipSizeKb} KB)
- **SHA-256:** \`${zipSha256}\`
`;

  fs.writeFileSync(notesPath, releaseNotes, 'utf8');

  // 6. Print exact output file paths
  console.log('\n[release] Release bundle ready:');
  console.log(`  ZIP:   ${path.relative(rootDir, zipPath).replace(/\\/g, '/')}`);
  console.log(`  NOTES: ${path.relative(rootDir, notesPath).replace(/\\/g, '/')}`);
  console.log(`  SHA256: ${zipSha256}`);
}

try {
  main();
} catch (err) {
  console.error('\n[release] Release failed:', err instanceof Error ? err.message : err);
  process.exit(1);
}
