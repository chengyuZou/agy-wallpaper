import { execFileSync } from 'node:child_process';
import { cp, mkdir, readFile, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const releaseDir = path.join(rootDir, 'release');

// Runtime-only files included in the distributable plugin archive (no node_modules or source files).
const RUNTIME_ENTRIES = [
  'plugin.json',
  'assets/logo.svg',
  'LICENSE',
  'README.md',
  'README-zh.md',
  'sidecars/wallpaper/sidecar.json',
  'dist/sidecar.js',
  'dist/injector.js',
  'dist/ui',
];

async function readManifestVersion(filePath) {
  const raw = await readFile(filePath, 'utf8');
  const parsed = JSON.parse(raw);
  if (typeof parsed.version !== 'string' || parsed.version.trim().length === 0) {
    throw new Error(`Missing "version" in ${filePath}.`);
  }
  return parsed.version.trim();
}

function createZipArchive(stageDir, zipPath) {
  if (process.platform === 'win32') {
    const escapedSrc = path.join(stageDir, '*').replace(/'/g, "''");
    const escapedDst = zipPath.replace(/'/g, "''");
    execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `Compress-Archive -Path '${escapedSrc}' -DestinationPath '${escapedDst}' -Force`,
      ],
      { stdio: 'inherit' },
    );
    return;
  }

  execFileSync('zip', ['-r', '-q', zipPath, '.'], {
    cwd: stageDir,
    stdio: 'inherit',
  });
}

async function packRelease() {
  const pkgVersion = await readManifestVersion(path.join(rootDir, 'package.json'));
  const pluginVersion = await readManifestVersion(path.join(rootDir, 'plugin.json'));
  if (pkgVersion !== pluginVersion) {
    throw new Error(
      `Version mismatch: package.json (${pkgVersion}) !== plugin.json (${pluginVersion}).`,
    );
  }

  // Always rebuild fresh bundles so the release zip never ships stale artifacts.
  execFileSync(process.execPath, [path.join(rootDir, 'scripts/build.mjs')], {
    cwd: rootDir,
    stdio: 'inherit',
  });

  const stageDir = path.join(releaseDir, `stage-${pkgVersion}`);
  const zipPath = path.join(releaseDir, `agy-wallpaper-v${pkgVersion}.zip`);

  await mkdir(releaseDir, { recursive: true });
  await rm(stageDir, { recursive: true, force: true });
  await rm(zipPath, { force: true });
  await mkdir(stageDir, { recursive: true });

  try {
    for (const relPath of RUNTIME_ENTRIES) {
      const srcPath = path.join(rootDir, relPath);
      const dstPath = path.join(stageDir, relPath);
      await mkdir(path.dirname(dstPath), { recursive: true });
      await cp(srcPath, dstPath, { recursive: true });
    }

    createZipArchive(stageDir, zipPath);
  } finally {
    await rm(stageDir, { recursive: true, force: true });
  }

  const info = await stat(zipPath);
  const sizeKb = (info.size / 1024).toFixed(1);
  console.log(`[agy-wallpaper] Packed release archive: ${zipPath} (${sizeKb} KB)`);
}

await packRelease();
