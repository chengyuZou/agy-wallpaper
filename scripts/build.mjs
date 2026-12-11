import { rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { build as buildVite } from 'vite';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const distDir = path.join(rootDir, 'dist');

async function buildAll() {
  await rm(distDir, { recursive: true, force: true });

  await esbuild.build({
    entryPoints: [path.join(rootDir, 'src/main.ts')],
    outfile: path.join(distDir, 'sidecar.js'),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    sourcemap: true,
  });

  // Bundle the main-window injector into a single IIFE script so CDP can evaluate it directly.
  await esbuild.build({
    entryPoints: [path.join(rootDir, 'injector/src/index.ts')],
    outfile: path.join(distDir, 'injector.js'),
    bundle: true,
    platform: 'browser',
    format: 'iife',
    target: 'es2022',
    loader: { '.css': 'text' },
    sourcemap: false,
  });

  await buildVite({
    configFile: path.join(rootDir, 'ui/vite.config.ts'),
  });
}

await buildAll();
