import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { OAuth2Client } from 'google-auth-library';

export interface VerifiedOidcClaims {
  email?: string;
  email_verified?: boolean;
  aud?: string | string[];
  sub?: string;
}

export interface SchedulerAuthConfig {
  expectedAudience?: string;
  expectedServiceAccountEmail?: string;
  verifyOidcToken?: (token: string, expectedAudience: string) => Promise<VerifiedOidcClaims>;
}

function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function extractBearerToken(req: Request): string {
  const raw = String(req.headers.authorization || '').trim();
  if (!raw.toLowerCase().startsWith('bearer ')) return '';
  return raw.slice(7).trim();
}

export function createCloudSchedulerOidcMiddleware(config?: SchedulerAuthConfig) {
  const oauthClient = new OAuth2Client();

  return async (req: Request, res: Response, next: NextFunction) => {
    const token = extractBearerToken(req);
    if (!token) {
      return res.status(401).json({
        success: false,
        message: 'Missing Cloud Scheduler OIDC bearer token.',
      });
    }

    const expectedAudience = (
      config?.expectedAudience ??
      process.env.CLOUD_SCHEDULER_AUDIENCE ??
      ''
    ).trim();
    const expectedEmail = (
      config?.expectedServiceAccountEmail ??
      process.env.CLOUD_SCHEDULER_SA_EMAIL ??
      ''
    )
      .trim()
      .toLowerCase();

    if (!expectedAudience || !expectedEmail) {
      return res.status(503).json({
        success: false,
        message: 'Cloud Scheduler OIDC verifier is not configured.',
      });
    }

    try {
      const claims: VerifiedOidcClaims = config?.verifyOidcToken
        ? await config.verifyOidcToken(token, expectedAudience)
        : (() => {
            throw new Error('__USE_DEFAULT__');
          })();

      const claimEmail = String(claims?.email || '')
        .trim()
        .toLowerCase();
      if (!claimEmail || claims?.email_verified !== true || claimEmail !== expectedEmail) {
        return res.status(403).json({
          success: false,
          message: 'OIDC token service account does not match authorized scheduler principal.',
        });
      }

      return next();
    } catch (err) {
      if (err instanceof Error && err.message === '__USE_DEFAULT__') {
        try {
          const ticket = await oauthClient.verifyIdToken({
            idToken: token,
            audience: expectedAudience,
          });
          const payload = ticket.getPayload();
          const claimEmail = String(payload?.email || '')
            .trim()
            .toLowerCase();
          if (!claimEmail || payload?.email_verified !== true || claimEmail !== expectedEmail) {
            return res.status(403).json({
              success: false,
              message: 'OIDC token service account does not match authorized scheduler principal.',
            });
          }
          return next();
        } catch {
          return res.status(401).json({
            success: false,
            message: 'Invalid Cloud Scheduler OIDC token.',
          });
        }
      }
      return res.status(401).json({
        success: false,
        message: 'Invalid Cloud Scheduler OIDC token.',
      });
    }
  };
}

export function createServiceSecretAuthMiddleware(serviceAuthToken?: string) {
  return (req: Request, res: Response, next: NextFunction) => {
    const expected = (serviceAuthToken ?? process.env.BACKUP_SERVICE_AUTH_TOKEN ?? '').trim();
    if (!expected) {
      return res.status(503).json({
        success: false,
        message: 'BACKUP_SERVICE_AUTH_TOKEN is not configured.',
      });
    }
    const headerToken = String(req.headers['x-backup-service-token'] || '').trim();
    const bearerToken = extractBearerToken(req);
    const provided = headerToken || bearerToken;
    if (!provided || !timingSafeStringEqual(provided, expected)) {
      return res.status(401).json({
        success: false,
        message: 'Invalid or missing backup service authentication token.',
      });
    }
    return next();
  };
}
