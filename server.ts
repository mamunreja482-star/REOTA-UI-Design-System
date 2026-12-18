import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { createApp } from './server/app.js';
import { SecurityStore } from './server/securityStore.js';

async function startServer() {
  const port = Number(process.env.PORT || 3000);
  const host = '0.0.0.0';
  const store = new SecurityStore();
  const app = createApp(store, {
    enableRateLimit: true,
  });

  // Never let unmatched /api/* paths fall through to Vite or SPA index.html
  app.use('/api', (req, res) => {
    return res.status(404).json({
      success: false,
      message: `API endpoint not found: ${req.method} ${req.originalUrl}`,
      data: null,
      meta: { timestamp: new Date().toISOString() },
    });
  });

  const isProduction = process.env.NODE_ENV === 'production';
  const distDir = path.resolve(process.cwd(), 'dist');

  if (!isProduction) {
    // Dynamic import so production bundles (dist/server.cjs) never require vite at runtime
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR === 'true' ? false : undefined,
      },
      appType: 'spa',
    });
    app.use((req, res, next) => {
      if (req.path === '/api' || req.path.startsWith('/api/')) {
        return res.status(404).json({
          success: false,
          message: `API endpoint not found: ${req.method} ${req.originalUrl}`,
          data: null,
          meta: { timestamp: new Date().toISOString() },
        });
      }
      return vite.middlewares(req, res, next);
    });
  } else if (fs.existsSync(distDir)) {
    app.use(express.static(distDir, { index: false }));
    app.get(/^(?!\/api(?:\/|$)).*/, (_req, res) => {
      const indexHtml = path.join(distDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        return res.sendFile(indexHtml);
      }
      return res.status(404).send('Frontend build not found.');
    });
  }

  app.listen(port, host, () => {
    console.log(`MUN COMPUTER ERP server listening on http://${host}:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
