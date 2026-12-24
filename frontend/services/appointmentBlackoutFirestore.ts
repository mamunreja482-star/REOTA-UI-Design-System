import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  where,
} from 'firebase/firestore';
import {
  APPOINTMENT_BLACKOUTS_COLLECTION,
  sortBlackoutsChronologically,
  validateAppointmentBlackoutInput,
  type AppointmentBlackout,
  type CreateAppointmentBlackoutInput,
} from '../../shared/appointmentHelpers';
import { resolveApiUrl } from './authTokenStorage';
import { auth, db, isFirebaseConfigured } from './firebase';
import { getTodayIsoIST } from './formatters';
import { SecurityApiError, securityRequest } from './securityApi';

export type { AppointmentBlackout, CreateAppointmentBlackoutInput };

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth?.currentUser?.uid,
      email: auth?.currentUser?.email,
      emailVerified: auth?.currentUser?.emailVerified,
      isAnonymous: auth?.currentUser?.isAnonymous,
      tenantId: auth?.currentUser?.tenantId,
      providerInfo:
        auth?.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

function normalizeTimestampToIso(raw: unknown): string {
  if (!raw) return new Date().toISOString();
  if (typeof raw === 'string') return raw;
  if (raw instanceof Date) return raw.toISOString();
  if (
    typeof raw === 'object' &&
    raw !== null &&
    'toDate' in raw &&
    typeof (raw as { toDate?: unknown }).toDate === 'function'
  ) {
    try {
      return (raw as { toDate: () => Date }).toDate().toISOString();
    } catch {
      return new Date().toISOString();
    }
  }
  return new Date().toISOString();
}

function mapSnapshotDoc(id: string, data: Record<string, unknown>): AppointmentBlackout {
  return {
    id,
    date: String(data.date || '').trim(),
    blockType: data.blockType === 'FULL_DAY' ? 'FULL_DAY' : 'PARTIAL_DAY',
    ...(data.startTime ? { startTime: String(data.startTime).trim() } : {}),
    ...(data.endTime ? { endTime: String(data.endTime).trim() } : {}),
    ...(data.reason ? { reason: String(data.reason).trim() } : {}),
    isActive: data.isActive !== false,
    createdBy: String(data.createdBy || 'Admin').trim(),
    createdAt: normalizeTimestampToIso(data.createdAt),
  };
}

function isPermissionDeniedError(err: unknown): boolean {
  const code = String((err as { code?: string })?.code || '');
  const msg = err instanceof Error ? err.message : String(err);
  return (
    code === 'permission-denied' ||
    code === 'unauthenticated' ||
    /missing or insufficient permissions/i.test(msg)
  );
}

export function formatBlackoutApiError(
  err: unknown,
  action: 'load' | 'create' | 'delete' = 'create'
): string {
  const status = err instanceof SecurityApiError ? err.status : undefined;
  const rawMessage = err instanceof Error ? err.message : String(err || '').trim();
  const lower = rawMessage.toLowerCase();

  if (status === 404 || lower.includes('api endpoint not found')) {
    return (
      'Blackout rule API endpoint (/api/appointments/blackouts) was not found on the server. ' +
      'Please redeploy the backend API (Cloud Functions / server) so the latest booking blackout routes are active. | ' +
      'সার্ভারে ব্লক রুল API (/api/appointments/blackouts) পাওয়া যায়নি। দয়া করে ব্যাকএন্ড API পুনরায় ডিপ্লয় করুন।'
    );
  }
  if (status === 401) {
    return (
      'Your session has expired. Please sign in again to manage blocked dates. | ' +
      'আপনার সেশন শেষ হয়ে গেছে। ব্লক করা তারিখ পরিবর্তন করতে অনুগ্রহ করে আবার লগইন করুন।'
    );
  }
  if (status === 403) {
    return (
      'Only Admin or authorized managers can modify blackout rules. | ' +
      'শুধুমাত্র অ্যাডমিন বা অনুমোদিত ম্যানেজার ব্লক রুল যোগ বা মুছে ফেলতে পারবেন।'
    );
  }
  if (status === 409 || lower.includes('overlapping') || lower.includes('duplicate')) {
    return (
      `${rawMessage || 'A duplicate or overlapping block rule already exists for this date/time.'} | ` +
      'এই তারিখ বা সময়ের সাথে আগের একটি ব্লক রুল মিলে যাচ্ছে বা ওভারল্যাপ করছে।'
    );
  }
  if (status === 400) {
    return (
      `${rawMessage || 'Invalid blackout rule input. Please check the date and IST time range.'} | ` +
      'ব্লক রুলের তথ্য সঠিক নয়। অনুগ্রহ করে তারিখ ও IST সময়সীমা যাচাই করুন।'
    );
  }
  if (status === 503 || lower.includes('auth_persistence_unavailable') || lower.includes('firestore')) {
    return (
      `${rawMessage || 'Database service is temporarily unavailable.'} | ` +
      'ডাটাবেস সার্ভিস সাময়িকভাবে পাওয়া যাচ্ছে না। কিছুক্ষণ পরে আবার চেষ্টা করুন।'
    );
  }
  if (rawMessage) {
    return rawMessage;
  }
  if (action === 'load') {
    return 'Unable to load blocked dates. | ব্লক করা তারিখের তালিকা লোড করা যায়নি।';
  }
  if (action === 'delete') {
    return 'Failed to delete block rule. | ব্লক রুল মুছে ফেলা যায়নি।';
  }
  return 'Failed to save block rule. | ব্লক রুল সংরক্ষণ করা যায়নি।';
}

export const appointmentBlackoutApi = {
  listUpcoming: (fromDate?: string) => {
    const qs = new URLSearchParams();
    if (fromDate) qs.set('fromDate', fromDate);
    const suffix = qs.toString();
    return securityRequest<AppointmentBlackout[]>(
      `/api/appointments/blackouts${suffix ? `?${suffix}` : ''}`,
      { dedupe: false }
    );
  },

  create: (input: CreateAppointmentBlackoutInput) =>
    securityRequest<AppointmentBlackout>('/api/appointments/blackouts', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  remove: (id: string) =>
    securityRequest<{ id: string; deleted: boolean }>(
      `/api/appointments/blackouts/${encodeURIComponent(id)}`,
      { method: 'DELETE' }
    ),

  getPublicForDate: async (date: string): Promise<AppointmentBlackout[]> => {
    const cleanDate = String(date || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDate)) return [];
    const res = await fetch(
      resolveApiUrl(`/api/public/appointments/blackouts?date=${encodeURIComponent(cleanDate)}`),
      { cache: 'no-store' }
    );
    const json = (await res.json().catch(() => null)) as {
      success?: boolean;
      data?: AppointmentBlackout[];
    } | null;
    if (!res.ok || !json?.success || !Array.isArray(json.data)) return [];
    return sortBlackoutsChronologically(json.data);
  },
};

/**
 * Queries upcoming active blackout rules (`isActive == true && date >= fromDateIst`)
 * from `appointment_blackouts`, sorted chronologically.
 * Uses the authenticated ERP API as the authoritative source when direct client
 * Firestore access is restricted by rules or preview auth state.
 */
export async function getUpcomingBlackouts(
  fromDateIst: string = getTodayIsoIST()
): Promise<AppointmentBlackout[]> {
  if (isFirebaseConfigured() && db && auth?.currentUser) {
    try {
      const q = query(
        collection(db, APPOINTMENT_BLACKOUTS_COLLECTION),
        where('isActive', '==', true),
        where('date', '>=', fromDateIst),
        limit(200)
      );
      const snap = await getDocs(q);
      const rows: AppointmentBlackout[] = [];
      snap.forEach((docSnap) => {
        rows.push(mapSnapshotDoc(docSnap.id, docSnap.data() as Record<string, unknown>));
      });
      return sortBlackoutsChronologically(rows);
    } catch (error) {
      if (!isPermissionDeniedError(error)) {
        handleFirestoreError(error, OperationType.LIST, APPOINTMENT_BLACKOUTS_COLLECTION);
      }
    }
  }
  const res = await appointmentBlackoutApi.listUpcoming(fromDateIst);
  return sortBlackoutsChronologically(Array.isArray(res.data) ? res.data : []);
}

/**
 * Queries active blackout rules for a single calendar date (`date == selectedDate && isActive == true`).
 */
export async function getBlackoutsForDate(
  selectedDate: string
): Promise<AppointmentBlackout[]> {
  const cleanDate = String(selectedDate || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDate)) return [];

  if (isFirebaseConfigured() && db && auth?.currentUser) {
    try {
      const q = query(
        collection(db, APPOINTMENT_BLACKOUTS_COLLECTION),
        where('date', '==', cleanDate),
        where('isActive', '==', true),
        limit(100)
      );
      const snap = await getDocs(q);
      const rows: AppointmentBlackout[] = [];
      snap.forEach((docSnap) => {
        rows.push(mapSnapshotDoc(docSnap.id, docSnap.data() as Record<string, unknown>));
      });
      return sortBlackoutsChronologically(rows);
    } catch (error) {
      if (!isPermissionDeniedError(error)) {
        handleFirestoreError(error, OperationType.LIST, APPOINTMENT_BLACKOUTS_COLLECTION);
      }
    }
  }
  return appointmentBlackoutApi.getPublicForDate(cleanDate);
}

/**
 * Adds a validated date-specific blackout rule to `appointment_blackouts`.
 * Server API is authoritative for RBAC, overlap validation, and atomic booking sync;
 * when direct client Firestore write access is enabled, writes with Firestore `serverTimestamp()`.
 */
export async function addBlackout(
  input: CreateAppointmentBlackoutInput,
  createdBy: string,
  existingBlackouts: AppointmentBlackout[] = []
): Promise<AppointmentBlackout> {
  const validation = validateAppointmentBlackoutInput(input, getTodayIsoIST(), existingBlackouts);
  if (!validation.ok) {
    throw new Error(validation.message);
  }
  const normalized = validation.normalized;

  // Authoritative server route persists to Admin Firestore + runtime slot generator atomically.
  let apiRes: Awaited<ReturnType<typeof appointmentBlackoutApi.create>>;
  try {
    apiRes = await appointmentBlackoutApi.create(normalized);
  } catch (apiErr) {
    throw new Error(formatBlackoutApiError(apiErr, 'create'));
  }
  if (apiRes.data) {
    return apiRes.data;
  }

  // Fallback direct client Firestore write (for pure client-SDK contexts)
  if (!isFirebaseConfigured() || !db) {
    throw new Error('Unable to save blackout rule.');
  }
  const path = APPOINTMENT_BLACKOUTS_COLLECTION;
  try {
    const payload = {
      date: normalized.date,
      blockType: normalized.blockType,
      ...(normalized.blockType === 'PARTIAL_DAY'
        ? { startTime: normalized.startTime, endTime: normalized.endTime }
        : {}),
      ...(normalized.reason ? { reason: normalized.reason } : {}),
      isActive: true,
      createdBy: String(createdBy || 'Admin').trim(),
      createdAt: serverTimestamp(),
    };
    const docRef = await addDoc(collection(db, path), payload);
    return {
      id: docRef.id,
      date: normalized.date,
      blockType: normalized.blockType,
      ...(normalized.blockType === 'PARTIAL_DAY'
        ? { startTime: normalized.startTime, endTime: normalized.endTime }
        : {}),
      ...(normalized.reason ? { reason: normalized.reason } : {}),
      isActive: true,
      createdBy: String(createdBy || 'Admin').trim(),
      createdAt: new Date().toISOString(),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

/**
 * Deletes a blackout rule by ID from `appointment_blackouts`.
 */
export async function deleteBlackout(id: string): Promise<void> {
  const cleanId = String(id || '').trim();
  if (!cleanId) throw new Error('Blackout rule ID is required.');

  try {
    await appointmentBlackoutApi.remove(cleanId);
    return;
  } catch (apiErr) {
    if (!isFirebaseConfigured() || !db || !auth?.currentUser) {
      throw new Error(formatBlackoutApiError(apiErr, 'delete'));
    }
    const path = `${APPOINTMENT_BLACKOUTS_COLLECTION}/${cleanId}`;
    try {
      await deleteDoc(doc(db, APPOINTMENT_BLACKOUTS_COLLECTION, cleanId));
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, path);
    }
  }
}
