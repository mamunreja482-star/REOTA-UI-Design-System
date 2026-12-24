import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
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

const LEGACY_DEADLOCK_REGEX = /please\s+select\s+a\s+service\s+before\s+requesting\s+otp/i;

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function assertOtpContractInBundles({ apiHandlerOut, functionsHandlerOut, nodeServerOut }) {
  const bundles = [apiHandlerOut, nodeServerOut];
  if (functionsHandlerOut && fs.existsSync(functionsHandlerOut)) {
    const apiHash = sha256File(apiHandlerOut);
    const fnHash = sha256File(functionsHandlerOut);
    if (apiHash !== fnHash) {
      throw new Error(
        `Serverless handler drift detected: api/_serverHandler.cjs (${apiHash.slice(0, 12)}) !== functions/_serverHandler.cjs (${fnHash.slice(0, 12)})`
      );
    }
    bundles.push(functionsHandlerOut);
  }

  for (const filePath of bundles) {
    const content = fs.readFileSync(filePath, 'utf8');
    if (LEGACY_DEADLOCK_REGEX.test(content)) {
      throw new Error(`Legacy OTP deadlock validation detected in ${path.relative(root, filePath)}`);
    }
    for (const marker of [
      '/api/public/appointments/otp/send',
      '/api/public/appointments/otp/verify',
      'requiresServiceBeforeOtp',
      '/api/appointments/blackouts',
      '/api/public/appointments/blackouts',
    ]) {
      if (!content.includes(marker)) {
        throw new Error(`Missing required OTP contract marker "${marker}" in ${path.relative(root, filePath)}`);
      }
    }
  }

  const distAssetsDir = path.join(root, 'dist', 'assets');
  if (fs.existsSync(distAssetsDir)) {
    for (const name of fs.readdirSync(distAssetsDir)) {
      if (!name.endsWith('.js')) continue;
      const assetPath = path.join(distAssetsDir, name);
      const assetText = fs.readFileSync(assetPath, 'utf8');
      if (LEGACY_DEADLOCK_REGEX.test(assetText)) {
        throw new Error(`Legacy OTP deadlock validation detected in dist/assets/${name}`);
      }
    }
  }

  console.log('OTP-first build parity & contract check passed across all bundles.');
}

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
  let functionsHandlerOut = null;
  if (fs.existsSync(functionsDir)) {
    functionsHandlerOut = path.join(functionsDir, '_serverHandler.cjs');
    fs.copyFileSync(apiHandlerOut, functionsHandlerOut);
  }

  const nodeServerOut = path.join(root, 'dist/server.cjs');
  await build({
    entryPoints: [path.join(root, 'server.ts')],
    outfile: nodeServerOut,
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'cjs',
    external: SHARED_EXTERNALS,
    sourcemap: false,
    logLevel: 'info',
  });

  assertOtpContractInBundles({ apiHandlerOut, functionsHandlerOut, nodeServerOut });
}

main().catch((err) => {
  console.error('build-api failed:', err);
  process.exit(1);
});
