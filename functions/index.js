'use strict';

const { onRequest } = require('firebase-functions/v2/https');
const { defineSecret } = require('firebase-functions/params');

const fast2smsApiKey = defineSecret('FAST2SMS_API_KEY');

let cachedHandler = null;

function resolveServerHandler() {
  if (cachedHandler) return cachedHandler;
  const fs = require('node:fs');
  const path = require('node:path');
  const localBundle = path.join(__dirname, '_serverHandler.cjs');
  const loaded = fs.existsSync(localBundle)
    ? require('./_serverHandler.cjs')
    : require('../api/_serverHandler.cjs');
  cachedHandler = typeof loaded === 'function' ? loaded : loaded.default || loaded;
  if (typeof cachedHandler !== 'function') {
    throw new Error('Express server handler export is not callable.');
  }
  return cachedHandler;
}

exports.api = onRequest(
  {
    region: 'asia-south1',
    timeoutSeconds: 60,
    memory: '512MiB',
    secrets: [fast2smsApiKey],
  },
  async (req, res) => {
    try {
      const secretValue = fast2smsApiKey.value();
      if (typeof secretValue === 'string' && secretValue.trim()) {
        process.env.FAST2SMS_API_KEY = secretValue.trim();
      }
    } catch {
      // Allow local emulator / unconfigured runtime to fall through to fail-closed SMS checks
    }

    const handler = resolveServerHandler();
    return handler(req, res);
  }
);
