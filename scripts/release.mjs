import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { buildReleaseNotes } from './release-notes.mjs';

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

function readChangelogIfPresent() {
  const changelogPath = path.join(rootDir, 'CHANGELOG.md');
  if (!fs.existsSync(changelogPath)) {
    return null;
  }
  return fs.readFileSync(changelogPath, 'utf8');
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
  const distManifest = readJson(distManifestPath);
  if (distManifest.version !== manifest.version) {
    throw new Error(
      `Version mismatch: dist/manifest.json has "${distManifest.version}" but public/manifest.json has "${manifest.version}".`
    );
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
  const changelogMarkdown = readChangelogIfPresent();

  const releaseNotes = buildReleaseNotes({
    version,
    prevTag,
    commits,
    changelogMarkdown,
    zipFileName,
    zipSizeKb,
    zipSha256,
  });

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
