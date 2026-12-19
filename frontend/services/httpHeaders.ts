import { getAuthToken, getCsrfToken } from './authTokenStorage';

export interface StructuredApiErrorDetails {
  code: string;
  message: string;
  status: number;
  data?: unknown;
  errors?: Record<string, string[]>;
}

export function buildApiHeaders(options?: {
  contentType?: string | null;
  accept?: string;
  includeAuth?: boolean;
  includeCsrf?: boolean;
  extra?: HeadersInit;
}): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: options?.accept || 'application/json',
  };
  if (options?.contentType !== null) {
    headers['Content-Type'] = options?.contentType || 'application/json';
  }
  if (options?.includeAuth !== false) {
    const token = getAuthToken();
    if (token) headers.Authorization = `Bearer ${token}`;
  }
  if (options?.includeCsrf) {
    const csrf = getCsrfToken();
    if (csrf) headers['X-CSRF-Token'] = csrf;
  }
  if (options?.extra) {
    const merged = new Headers(options.extra);
    merged.forEach((value, key) => {
      headers[key] = value;
    });
  }
  return headers;
}

export function extractApiErrorDetails(
  status: number,
  body: unknown,
  fallbackMessage: string
): StructuredApiErrorDetails {
  const obj =
    body && typeof body === 'object' && !Array.isArray(body)
      ? (body as {
          code?: unknown;
          message?: unknown;
          data?: unknown;
          error?: { code?: unknown; message?: unknown };
          errors?: Record<string, string[]>;
        })
      : null;

  const dataObj =
    obj?.data && typeof obj.data === 'object' && !Array.isArray(obj.data)
      ? (obj.data as { code?: unknown })
      : null;

  const errorCodeFromErrors =
    obj?.errors && Array.isArray(obj.errors.code) && typeof obj.errors.code[0] === 'string'
      ? obj.errors.code[0].trim()
      : '';

  const rawCode =
    (typeof obj?.error?.code === 'string' && obj.error.code.trim()) ||
    (typeof obj?.code === 'string' && obj.code.trim()) ||
    (typeof dataObj?.code === 'string' && dataObj.code.trim()) ||
    errorCodeFromErrors ||
    '';

  const rawMessage =
    (typeof obj?.message === 'string' && obj.message.trim()) ||
    (typeof obj?.error?.message === 'string' && obj.error.message.trim()) ||
    fallbackMessage;

  const code =
    rawCode ||
    (status === 401
      ? 'UNAUTHENTICATED'
      : status === 403 && /origin policy|cross-origin/i.test(rawMessage)
        ? 'ORIGIN_NOT_ALLOWED'
        : status === 403 && /csrf/i.test(rawMessage)
          ? 'CSRF_TOKEN_INVALID'
          : status === 403
            ? 'FORBIDDEN'
            : status === 503
              ? 'SERVICE_UNAVAILABLE'
              : `HTTP_${status}`);

  const message =
    (code === 'ORIGIN_NOT_ALLOWED' || code === 'ORIGIN_MALFORMED' || code === 'CSRF_TOKEN_INVALID') &&
    !rawMessage.includes(code)
      ? `[${code}] ${rawMessage}`
      : rawMessage;

  return {
    code,
    message,
    status,
    data: obj?.data,
    errors: obj?.errors,
  };
}
