import type { ErpApplicationItem } from '../modules/types';

export interface QueuedApplicationSubmission {
  queueId: string;
  idempotencyKey: string;
  customerId: string;
  customerName: string;
  serviceId: string;
  submitMode: 'Draft' | 'Submitted';
  payload: Record<string, unknown>;
  queuedAt: string;
  attempts: number;
  lastError: string | null;
  lastAttemptAt: string | null;
}

const SYNC_QUEUE_STORAGE_KEY = 'mun_wbsedcl_app_sync_queue_v1';
const FORBIDDEN_QUEUE_KEYS = new Set([
  'password',
  'token',
  'authToken',
  'csrfToken',
  'secret',
  'totpSecret',
  'aadhaar',
  'aadhaarEncrypted',
]);

function sanitizeQueuePayload(input: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input || {})) {
    if (FORBIDDEN_QUEUE_KEYS.has(k)) continue;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      out[k] = sanitizeQueuePayload(v as Record<string, unknown>);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function getStorage(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function loadApplicationSyncQueue(storage?: Storage | null): QueuedApplicationSubmission[] {
  const target = storage ?? getStorage();
  if (!target) return [];
  try {
    const raw = target.getItem(SYNC_QUEUE_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is QueuedApplicationSubmission =>
        Boolean(
          item &&
            typeof item === 'object' &&
            typeof item.queueId === 'string' &&
            typeof item.idempotencyKey === 'string' &&
            item.payload &&
            typeof item.payload === 'object'
        )
    );
  } catch {
    return [];
  }
}

function saveApplicationSyncQueue(
  items: QueuedApplicationSubmission[],
  storage?: Storage | null
): void {
  const target = storage ?? getStorage();
  if (!target) return;
  try {
    target.setItem(SYNC_QUEUE_STORAGE_KEY, JSON.stringify(items.slice(0, 50)));
  } catch {
    // Ignore quota errors
  }
}

export function enqueueApplicationSubmission(
  entry: {
    idempotencyKey: string;
    customerId: string;
    customerName: string;
    serviceId: string;
    submitMode: 'Draft' | 'Submitted';
    payload: Record<string, unknown>;
    lastError?: string | null;
  },
  storage?: Storage | null
): QueuedApplicationSubmission {
  const queue = loadApplicationSyncQueue(storage);
  const existingIdx = queue.findIndex((item) => item.idempotencyKey === entry.idempotencyKey);
  const now = new Date().toISOString();
  const safePayload = sanitizeQueuePayload(entry.payload);
  if (existingIdx >= 0) {
    const updated: QueuedApplicationSubmission = {
      ...queue[existingIdx],
      payload: safePayload,
      attempts: queue[existingIdx].attempts + 1,
      lastError: entry.lastError ?? queue[existingIdx].lastError,
      lastAttemptAt: now,
    };
    queue[existingIdx] = updated;
    saveApplicationSyncQueue(queue, storage);
    return updated;
  }
  const queued: QueuedApplicationSubmission = {
    queueId: `wbsq-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    idempotencyKey: entry.idempotencyKey,
    customerId: entry.customerId,
    customerName: entry.customerName,
    serviceId: entry.serviceId,
    submitMode: entry.submitMode,
    payload: safePayload,
    queuedAt: now,
    attempts: 1,
    lastError: entry.lastError ?? null,
    lastAttemptAt: now,
  };
  queue.push(queued);
  saveApplicationSyncQueue(queue, storage);
  return queued;
}

export function removeQueuedApplicationSubmission(
  queueId: string,
  storage?: Storage | null
): QueuedApplicationSubmission[] {
  const next = loadApplicationSyncQueue(storage).filter((item) => item.queueId !== queueId);
  saveApplicationSyncQueue(next, storage);
  return next;
}

export function isOfflineOrTransientSyncError(err: unknown): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  const status = (err as { status?: number; statusCode?: number } | null)?.status ??
    (err as { status?: number; statusCode?: number } | null)?.statusCode;
  if (status === 404 || status === 502 || status === 503 || status === 504 || status === 0) {
    return true;
  }
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err || '').toLowerCase();
  return (
    msg.includes('failed to fetch') ||
    msg.includes('network') ||
    msg.includes('offline') ||
    msg.includes('timeout') ||
    msg.includes('timed out') ||
    msg.includes('404') ||
    msg.includes('503') ||
    msg.includes('not found') ||
    msg.includes('unable to reach')
  );
}

export interface ReplayQueueResult {
  synced: ErpApplicationItem[];
  remaining: QueuedApplicationSubmission[];
  errors: Array<{ queueId: string; message: string }>;
}

export async function replayApplicationSyncQueue(
  submitFn: (
    item: QueuedApplicationSubmission
  ) => Promise<ErpApplicationItem>,
  storage?: Storage | null
): Promise<ReplayQueueResult> {
  const queue = loadApplicationSyncQueue(storage);
  const synced: ErpApplicationItem[] = [];
  const remaining: QueuedApplicationSubmission[] = [];
  const errors: Array<{ queueId: string; message: string }> = [];

  for (const item of queue) {
    try {
      const saved = await submitFn(item);
      synced.push(saved);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err || 'Sync failed');
      remaining.push({
        ...item,
        attempts: item.attempts + 1,
        lastError: message.slice(0, 240),
        lastAttemptAt: new Date().toISOString(),
      });
      errors.push({ queueId: item.queueId, message });
    }
  }

  saveApplicationSyncQueue(remaining, storage);
  return { synced, remaining, errors };
}
