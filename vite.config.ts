import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

function readPackageVersion(): string {
  try {
    const pkg = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf8')
    ) as { version?: string };
    return pkg.version && pkg.version !== '0.0.0' ? pkg.version : '1.1.0';
  } catch {
    return '1.1.0';
  }
}

const baseVersion = readPackageVersion();
const commitSha =
  process.env.CF_PAGES_COMMIT_SHA?.trim().slice(0, 7) ||
  process.env.VERCEL_GIT_COMMIT_SHA?.trim().slice(0, 7) ||
  process.env.GITHUB_SHA?.trim().slice(0, 7) ||
  '';
const builtAt = new Date().toISOString();
const buildId = `${commitSha || 'build'}-${builtAt.replace(/[-:.TZ]/g, '').slice(0, 14)}`;
const appVersion = commitSha ? `${baseVersion}+${commitSha}` : baseVersion;

function emitVersionManifestPlugin(): Plugin {
  return {
    name: 'mun-emit-version-manifest',
    apply: 'build',
    closeBundle() {
      const outDir = path.resolve(process.cwd(), 'dist');
      fs.mkdirSync(outDir, { recursive: true });
      const manifest = {
        version: appVersion,
        baseVersion,
        buildId,
        builtAt,
        commitSha: commitSha || null,
      };
      fs.writeFileSync(
        path.join(outDir, 'version.json'),
        `${JSON.stringify(manifest, null, 2)}\n`,
        'utf8'
      );
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), emitVersionManifestPlugin()],
  define: {
    __APP_VERSION__: JSON.stringify(appVersion),
    __APP_BASE_VERSION__: JSON.stringify(baseVersion),
    __APP_BUILD_ID__: JSON.stringify(buildId),
    __APP_BUILT_AT__: JSON.stringify(builtAt),
  },
  resolve: {
    alias: {
      '@': path.resolve(process.cwd(), '.'),
    },
  },
  server: {
    host: '0.0.0.0',
    port: 3000,
    allowedHosts: true,
    hmr: process.env.DISABLE_HMR === 'true' ? false : undefined,
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          if (id.includes('firebase')) return 'vendor-firebase';
          if (id.includes('lucide-react')) return 'vendor-icons';
          if (id.includes('jspdf') || id.includes('exceljs')) return 'vendor-export';
          if (id.includes('html5-qrcode')) return 'vendor-qr-scanner';
          if (id.includes('react')) return 'vendor-react';
          return 'vendor-misc';
        },
      },
    },
  },
});
