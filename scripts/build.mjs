import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { build } from 'vite';

const isWatch = process.argv.includes('--watch');
const rootDir = process.cwd();
const distDir = path.join(rootDir, 'dist');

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

function copyStaticAssets() {
  fs.mkdirSync(distDir, { recursive: true });
  copyDirRecursive(path.join(rootDir, 'public'), distDir);

  const popupOut = path.join(distDir, 'popup');
  fs.mkdirSync(popupOut, { recursive: true });
  for (const file of ['popup.html', 'popup.css']) {
    const src = path.join(rootDir, 'src', 'popup', file);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(popupOut, file));
    }
  }
}

const entries = [
  {
    name: 'AISPPMainWorld',
    entry: path.join(rootDir, 'src', 'entry', 'main-world.ts'),
    outFile: 'main-world.js',
    outDir: distDir,
  },
  {
    name: 'AISPPContent',
    entry: path.join(rootDir, 'src', 'entry', 'content.ts'),
    outFile: 'content.js',
    outDir: distDir,
  },
  {
    name: 'AISPPPopup',
    entry: path.join(rootDir, 'src', 'popup', 'popup.ts'),
    outFile: 'popup.js',
    outDir: path.join(distDir, 'popup'),
  },
];

function createViteConfig(target, buildMeta) {
  return {
    configFile: false,
    root: rootDir,
    logLevel: isWatch ? 'info' : 'warn',
    publicDir: false,
    define: {
      'process.env.NODE_ENV': JSON.stringify(isWatch ? 'development' : 'production'),
      __AISPP_BUILD_COMMIT__: JSON.stringify(buildMeta.commit),
      __AISPP_BUILD_TIME__: JSON.stringify(buildMeta.builtAt),
    },
    build: {
      outDir: target.outDir,
      emptyOutDir: false,
      sourcemap: isWatch ? 'inline' : false,
      minify: isWatch ? false : 'esbuild',
      target: 'es2022',
      watch: isWatch ? { exclude: ['dist/**', 'release/**', 'tests/**'] } : null,
      lib: {
        entry: target.entry,
        name: target.name,
        formats: ['iife'],
        fileName: () => target.outFile,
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
  fs.rmSync(distDir, { recursive: true, force: true });
  copyStaticAssets();

  if (isWatch) {
    console.log(
      `[AI Studio Powerpack] Starting Vite watch build (${buildMeta.commit}) -> dist/ ...`
    );
    const watchers = [];
    for (const target of entries) {
      const watcher = await build(createViteConfig(target, buildMeta));
      watchers.push(watcher);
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
          copyStaticAssets();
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
    console.log('[AI Studio Powerpack] Watching for changes. Load dist/ via chrome://extensions -> Load unpacked.');
  } else {
    const start = Date.now();
    for (const target of entries) {
      await build(createViteConfig(target, buildMeta));
    }
    copyStaticAssets();
    console.log(
      `[AI Studio Powerpack] Built dist/ (${buildMeta.commit}) cleanly in ${Date.now() - start}ms.`
    );
  }
}

run().catch((err) => {
  console.error('[AI Studio Powerpack] Build failed:', err);
  process.exit(1);
});
