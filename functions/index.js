'use strict';

const { onRequest } = require('firebase-functions/v2/https');
const { defineSecret } = require('firebase-functions/params');

const fast2smsApiKey = defineSecret('FAST2SMS_API_KEY');
const sessionSecret = defineSecret('SESSION_SECRET');
const smsOutboxCronSecret = defineSecret('SMS_OUTBOX_CRON_SECRET');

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
    secrets: [fast2smsApiKey, sessionSecret, smsOutboxCronSecret],
  },
  async (req, res) => {
    // Cloud Functions has its own service account: use ADC (no JSON key or reserved .env keys needed).
    if (!process.env.FIREBASE_USE_ADC) {
      process.env.FIREBASE_USE_ADC = 'true';
    }
    if (!process.env.FIREBASE_PROJECT_ID) {
      process.env.FIREBASE_PROJECT_ID = 'appmuncomputerorg';
    }

    try {
      const secretValue = fast2smsApiKey.value();
      if (typeof secretValue === 'string' && secretValue.trim()) {
        process.env.FAST2SMS_API_KEY = secretValue.trim();
      }
    } catch {
      // Allow local emulator / unconfigured runtime to fall through to fail-closed SMS checks
    }

    try {
      const sessionSecretValue = sessionSecret.value();
      if (typeof sessionSecretValue === 'string' && sessionSecretValue.trim()) {
        process.env.SESSION_SECRET = sessionSecretValue.trim();
      }
    } catch {
      // Allow local emulator / unconfigured runtime to fall through to fail-closed secret checks
    }

    try {
      const cronSecretValue = smsOutboxCronSecret.value();
      if (typeof cronSecretValue === 'string' && cronSecretValue.trim()) {
        process.env.SMS_OUTBOX_CRON_SECRET = cronSecretValue.trim();
      }
    } catch {
      // Allow local emulator / unconfigured runtime to fall through to fail-closed secret checks
    }

    const handler = resolveServerHandler();
    return handler(req, res);
  }
);
