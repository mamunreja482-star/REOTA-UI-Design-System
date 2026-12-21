import type { ErpApplicationItem } from '../modules/types';

export type SyncQueueItemStatus = 'pending' | 'retrying' | 'conflict' | 'failed';

export interface QueuedApplicationSubmission {
  queueId: string;
  idempotencyKey: string;
  dedupeKey?: string;
  customerId: string;
  customerName: string;
  serviceId: string;
  submitMode: 'Draft' | 'Submitted';
  payload: Record<string, unknown>;
  queuedAt: string;
  attempts: number;
  status: SyncQueueItemStatus;
  conflictReason: string | null;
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

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(',')}}`;
}

export function buildApplicationSyncDedupeKey(
  customerId: string,
  serviceId: string,
  submitMode: 'Draft' | 'Submitted',
  payload: Record<string, unknown>
): string {
  const safe = sanitizeQueuePayload(payload);
  const raw = `${String(customerId || '').trim().toUpperCase()}|${String(serviceId || '').trim().toUpperCase()}|${submitMode}|${stableStringify(safe)}`;
  // Lightweight deterministic FNV-1a 32-bit hash for browser/Node compatibility
  let hash = 0x811c9dc5;
  for (let i = 0; i < raw.length; i += 1) {
    hash ^= raw.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `dedupe-${(hash >>> 0).toString(36)}-${raw.length}`;
}

function normalizeLoadedItem(raw: unknown): QueuedApplicationSubmission | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as Partial<QueuedApplicationSubmission>;
  if (
    typeof item.queueId !== 'string' ||
    typeof item.idempotencyKey !== 'string' ||
    !item.payload ||
    typeof item.payload !== 'object'
  ) {
    return null;
  }
  const customerId = String(item.customerId || '');
  const serviceId = String(item.serviceId || '');
  const submitMode: 'Draft' | 'Submitted' = item.submitMode === 'Draft' ? 'Draft' : 'Submitted';
  const safePayload = sanitizeQueuePayload(item.payload as Record<string, unknown>);
  const status: SyncQueueItemStatus =
    item.status === 'conflict' || item.status === 'failed' || item.status === 'retrying'
      ? item.status
      : 'pending';
  return {
    queueId: item.queueId,
    idempotencyKey: item.idempotencyKey,
    dedupeKey:
      typeof item.dedupeKey === 'string' && item.dedupeKey.trim()
        ? item.dedupeKey
        : buildApplicationSyncDedupeKey(customerId, serviceId, submitMode, safePayload),
    customerId,
    customerName: String(item.customerName || 'Unknown Customer'),
    serviceId,
    submitMode,
    payload: safePayload,
    queuedAt: typeof item.queuedAt === 'string' ? item.queuedAt : new Date().toISOString(),
    attempts: Math.max(0, Number(item.attempts || 0)),
    status,
    conflictReason: typeof item.conflictReason === 'string' ? item.conflictReason : null,
    lastError: typeof item.lastError === 'string' ? item.lastError : null,
    lastAttemptAt: typeof item.lastAttemptAt === 'string' ? item.lastAttemptAt : null,
  };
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
    const seenKeys = new Set<string>();
    const out: QueuedApplicationSubmission[] = [];
    for (const entry of parsed) {
      const normalized = normalizeLoadedItem(entry);
      if (!normalized) continue;
      const key = normalized.idempotencyKey;
      const dedupe = normalized.dedupeKey || key;
      if (seenKeys.has(key) || seenKeys.has(dedupe)) continue;
      seenKeys.add(key);
      seenKeys.add(dedupe);
      out.push(normalized);
    }
    return out;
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
  const safePayload = sanitizeQueuePayload(entry.payload);
  const dedupeKey = buildApplicationSyncDedupeKey(
    entry.customerId,
    entry.serviceId,
    entry.submitMode,
    safePayload
  );
  const existingIdx = queue.findIndex(
    (item) => item.idempotencyKey === entry.idempotencyKey || item.dedupeKey === dedupeKey
  );
  const now = new Date().toISOString();
  if (existingIdx >= 0) {
    const existing = queue[existingIdx];
    const updated: QueuedApplicationSubmission = {
      ...existing,
      dedupeKey,
      payload: safePayload,
      attempts: existing.attempts + 1,
      status: existing.status === 'conflict' ? 'conflict' : 'pending',
      lastError: entry.lastError ?? existing.lastError,
      lastAttemptAt: now,
    };
    queue[existingIdx] = updated;
    saveApplicationSyncQueue(queue, storage);
    return updated;
  }
  const queued: QueuedApplicationSubmission = {
    queueId: `wbsq-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    idempotencyKey: entry.idempotencyKey,
    dedupeKey,
    customerId: entry.customerId,
    customerName: entry.customerName,
    serviceId: entry.serviceId,
    submitMode: entry.submitMode,
    payload: safePayload,
    queuedAt: now,
    attempts: 1,
    status: 'pending',
    conflictReason: null,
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
  const status =
    (err as { status?: number; statusCode?: number } | null)?.status ??
    (err as { status?: number; statusCode?: number } | null)?.statusCode;
  if (status === 400 || status === 401 || status === 403 || status === 404 || status === 409 || status === 422) {
    return false;
  }
  if (status === 502 || status === 503 || status === 504 || status === 408 || status === 429 || status === 0) {
    return true;
  }
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err || '').toLowerCase();
  return (
    msg.includes('failed to fetch') ||
    msg.includes('network') ||
    msg.includes('offline') ||
    msg.includes('timeout') ||
    msg.includes('timed out') ||
    msg.includes('502') ||
    msg.includes('503') ||
    msg.includes('504') ||
    msg.includes('unable to reach') ||
    msg.includes('econnreset')
  );
}

export function classifySyncQueueError(err: unknown): {
  status: Exclude<SyncQueueItemStatus, 'retrying'>;
  conflictReason: string | null;
  message: string;
} {
  const statusCode =
    (err as { status?: number; statusCode?: number } | null)?.status ??
    (err as { status?: number; statusCode?: number } | null)?.statusCode;
  const message = (err instanceof Error ? err.message : String(err || 'Sync failed')).slice(0, 240);
  const lower = message.toLowerCase();
  if (
    statusCode === 409 ||
    lower.includes('conflict') ||
    lower.includes('duplicate') ||
    lower.includes('already exists') ||
    lower.includes('idempotency')
  ) {
    return { status: 'conflict', conflictReason: message, message };
  }
  if (isOfflineOrTransientSyncError(err)) {
    return { status: 'pending', conflictReason: null, message };
  }
  return { status: 'failed', conflictReason: null, message };
}

export interface ReplayQueueResult {
  synced: ErpApplicationItem[];
  remaining: QueuedApplicationSubmission[];
  conflicts: QueuedApplicationSubmission[];
  errors: Array<{ queueId: string; status: SyncQueueItemStatus; message: string }>;
}

export async function replayApplicationSyncQueue(
  submitFn: (item: QueuedApplicationSubmission) => Promise<ErpApplicationItem>,
  storage?: Storage | null,
  options?: { targetQueueId?: string; includeConflicts?: boolean }
): Promise<ReplayQueueResult> {
  const queue = loadApplicationSyncQueue(storage);
  const synced: ErpApplicationItem[] = [];
  const remaining: QueuedApplicationSubmission[] = [];
  const conflicts: QueuedApplicationSubmission[] = [];
  const errors: Array<{ queueId: string; status: SyncQueueItemStatus; message: string }> = [];
  const seenSucceededKeys = new Set<string>();

  for (const item of queue) {
    const isTarget = !options?.targetQueueId || item.queueId === options.targetQueueId;
    const itemKey = item.dedupeKey || item.idempotencyKey;
    if (seenSucceededKeys.has(itemKey)) {
      continue;
    }
    if (!isTarget) {
      remaining.push(item);
      if (item.status === 'conflict') conflicts.push(item);
      continue;
    }
    if (item.status === 'conflict' && !options?.targetQueueId && !options?.includeConflicts) {
      remaining.push(item);
      conflicts.push(item);
      errors.push({
        queueId: item.queueId,
        status: 'conflict',
        message: item.conflictReason || item.lastError || 'Conflict requires manual review before retry.',
      });
      continue;
    }
    try {
      const saved = await submitFn({ ...item, status: 'retrying' });
      synced.push(saved);
      seenSucceededKeys.add(itemKey);
    } catch (err) {
      const classified = classifySyncQueueError(err);
      const nextItem: QueuedApplicationSubmission = {
        ...item,
        attempts: item.attempts + 1,
        status: classified.status,
        conflictReason: classified.conflictReason,
        lastError: classified.message,
        lastAttemptAt: new Date().toISOString(),
      };
      remaining.push(nextItem);
      if (classified.status === 'conflict') conflicts.push(nextItem);
      errors.push({ queueId: item.queueId, status: classified.status, message: classified.message });
    }
  }

  saveApplicationSyncQueue(remaining, storage);
  return { synced, remaining, conflicts, errors };
}
