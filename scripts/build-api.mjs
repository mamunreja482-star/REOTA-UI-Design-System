import fs from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';

const root = process.cwd();

const SHARED_EXTERNALS = [
  'firebase-admin',
  'firebase-admin/*',
  '@google-cloud/*',
  '@google/genai',
  'google-auth-library',
  'pdfkit',
  'exceljs',
  'vite',
  '@tailwindcss/vite',
  '@vitejs/plugin-react',
  'esbuild',
  'tsx',
  'lightningcss',
];

async function main() {
  const apiHandlerOut = path.join(root, 'api', '_serverHandler.cjs');
  await build({
    entryPoints: [path.join(root, 'server', 'vercelHandler.ts')],
    outfile: apiHandlerOut,
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'cjs',
    external: SHARED_EXTERNALS,
    sourcemap: false,
    logLevel: 'info',
  });

  // Copy handler inside functions/ so Cloud Functions deployment tarball includes it
  const functionsDir = path.join(root, 'functions');
  if (fs.existsSync(functionsDir)) {
    fs.copyFileSync(apiHandlerOut, path.join(functionsDir, '_serverHandler.cjs'));
  }

  await build({
    entryPoints: [path.join(root, 'server.ts')],
    outfile: path.join(root, 'dist/server.cjs'),
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'cjs',
    external: SHARED_EXTERNALS,
    sourcemap: false,
    logLevel: 'info',
  });
}

main().catch((err) => {
  console.error('build-api failed:', err);
  process.exit(1);
});
