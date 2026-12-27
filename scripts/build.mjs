import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { build } from 'vite';
import {
  getTargetOutDirName,
  parseBuildTargets,
  transformManifest,
} from './manifest-transform.mjs';

const args = process.argv.slice(2);
const isWatch = args.includes('--watch');
const targets = parseBuildTargets(args);
const rootDir = process.cwd();

function getBuildVersion() {
  for (const candidate of [
    path.join(rootDir, 'public', 'manifest.json'),
    path.join(rootDir, 'package.json'),
  ]) {
    try {
      const parsed = JSON.parse(fs.readFileSync(candidate, 'utf8'));
      if (typeof parsed?.version === 'string' && parsed.version.trim()) {
        return parsed.version.trim();
      }
    } catch {
      // Try next candidate
    }
  }
  return 'unknown';
}

function getBuildMeta() {
  let commit = 'unknown';
  try {
    const out = execSync('git rev-parse --short HEAD', {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (out) commit = out;
  } catch {
    commit = 'unknown';
  }
  return {
    version: getBuildVersion(),
    commit,
    builtAt: new Date().toISOString(),
  };
}

function copyDirRecursive(src, dest) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function writeTargetManifest(outDir, target) {
  const srcManifestPath = path.join(rootDir, 'public', 'manifest.json');
  const baseManifest = JSON.parse(fs.readFileSync(srcManifestPath, 'utf8'));
  const transformed = transformManifest(baseManifest, target);
  fs.writeFileSync(
    path.join(outDir, 'manifest.json'),
    `${JSON.stringify(transformed, null, 2)}\n`,
    'utf8'
  );
}

function copyStaticAssets(outDir, target) {
  fs.mkdirSync(outDir, { recursive: true });
  copyDirRecursive(path.join(rootDir, 'public'), outDir);
  writeTargetManifest(outDir, target);

  const popupOut = path.join(outDir, 'popup');
  fs.mkdirSync(popupOut, { recursive: true });
  for (const file of ['popup.html', 'popup.css']) {
    const src = path.join(rootDir, 'src', 'popup', file);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(popupOut, file));
    }
  }
}

function getEntries(outDir) {
  return [
    {
      name: 'AISPPMainWorld',
      entry: path.join(rootDir, 'src', 'entry', 'main-world.ts'),
      outFile: 'main-world.js',
      outDir,
    },
    {
      name: 'AISPPContent',
      entry: path.join(rootDir, 'src', 'entry', 'content.ts'),
      outFile: 'content.js',
      outDir,
    },
    {
      name: 'AISPPPopup',
      entry: path.join(rootDir, 'src', 'popup', 'popup.ts'),
      outFile: 'popup.js',
      outDir: path.join(outDir, 'popup'),
    },
  ];
}

function createViteConfig(entryTarget, buildMeta) {
  return {
    configFile: false,
    root: rootDir,
    logLevel: isWatch ? 'info' : 'warn',
    publicDir: false,
    define: {
      'process.env.NODE_ENV': JSON.stringify(isWatch ? 'development' : 'production'),
      __AISPP_BUILD_VERSION__: JSON.stringify(buildMeta.version),
      __AISPP_BUILD_COMMIT__: JSON.stringify(buildMeta.commit),
      __AISPP_BUILD_TIME__: JSON.stringify(buildMeta.builtAt),
    },
    build: {
      outDir: entryTarget.outDir,
      emptyOutDir: false,
      sourcemap: isWatch ? 'inline' : false,
      minify: isWatch ? false : 'esbuild',
      target: 'es2022',
      watch: isWatch ? { exclude: ['dist/**', 'dist-firefox/**', 'release/**', 'tests/**'] } : null,
      lib: {
        entry: entryTarget.entry,
        name: entryTarget.name,
        formats: ['iife'],
        fileName: () => entryTarget.outFile,
      },
      rollupOptions: {
        output: {
          extend: false,
          inlineDynamicImports: true,
        },
      },
    },
  };
}

async function run() {
  const buildMeta = getBuildMeta();
  const targetDirs = targets.map((target) => {
    const dirName = getTargetOutDirName(target);
    return {
      target,
      dirName,
      outDir: path.join(rootDir, dirName),
    };
  });

  if (isWatch) {
    const labelList = targetDirs.map((t) => `${t.dirName}/`).join(', ');
    console.log(
      `[AI Studio Powerpack] Starting Vite watch build (${buildMeta.commit}) -> ${labelList} ...`
    );
    const watchers = [];
    for (const { target, outDir } of targetDirs) {
      fs.rmSync(outDir, { recursive: true, force: true });
      copyStaticAssets(outDir, target);
      for (const entryTarget of getEntries(outDir)) {
        const watcher = await build(createViteConfig(entryTarget, buildMeta));
        watchers.push(watcher);
      }
    }

    const staticDirs = [
      path.join(rootDir, 'public'),
      path.join(rootDir, 'src', 'popup'),
    ];
    for (const dir of staticDirs) {
      if (!fs.existsSync(dir)) continue;
      fs.watch(dir, { recursive: true }, (_evt, filename) => {
        if (!filename) return;
        if (filename.endsWith('.ts')) return;
        try {
          for (const { target, outDir } of targetDirs) {
            copyStaticAssets(outDir, target);
          }
          console.log(`[AI Studio Powerpack] Synced static asset: ${filename}`);
        } catch (err) {
          console.warn('[AI Studio Powerpack] Failed syncing static asset:', err);
        }
      });
    }

    const shutdown = () => {
      for (const w of watchers) {
        if (w && typeof w.close === 'function') w.close();
      }
      process.exit(0);
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
    if (targets.includes('firefox') && !targets.includes('chrome')) {
      console.log(
        '[AI Studio Powerpack] Watching for changes. Load dist-firefox/manifest.json via about:debugging.'
      );
    } else {
      console.log(
        '[AI Studio Powerpack] Watching for changes. Load dist/ via chrome://extensions -> Load unpacked.'
      );
    }
  } else {
    for (const { target, dirName, outDir } of targetDirs) {
      const start = Date.now();
      fs.rmSync(outDir, { recursive: true, force: true });
      copyStaticAssets(outDir, target);
      for (const entryTarget of getEntries(outDir)) {
        await build(createViteConfig(entryTarget, buildMeta));
      }
      copyStaticAssets(outDir, target);
      console.log(
        `[AI Studio Powerpack] Built ${dirName}/ (${target}, ${buildMeta.commit}) cleanly in ${Date.now() - start}ms.`
      );
    }
  }
}

run().catch((err) => {
  console.error('[AI Studio Powerpack] Build failed:', err);
  process.exit(1);
});
