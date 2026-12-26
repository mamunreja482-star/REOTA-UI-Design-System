import { collection, doc, limit, onSnapshot, query } from 'firebase/firestore';
import {
  ConsecutiveWindowOption,
  DAILY_SLOTS_COLLECTION,
  DailySlotsDoc,
  FamilyBookingMode,
  FamilyMemberInput,
  SERVICE_CONFIGS_COLLECTION,
  UniversalServiceConfigDoc,
  normalizeUniversalServiceConfig,
} from '../../shared/slotBookingEngine';
import { db, isFirebaseConfigured } from './firebase';
import { recordCloudSyncError, recordCloudSyncSuccess } from './cloudSync';
import { securityRequest } from './securityApi';

export interface DailySlotsApiResponse extends DailySlotsDoc {
  requiredSlots: number;
  consecutiveWindows: ConsecutiveWindowOption[];
}

export interface FamilyBookingRequestPayload {
  appointmentDate: string;
  slotStartTime: string;
  customerName: string;
  fatherOrHusbandName?: string;
  mobile: string;
  remarks?: string;
  serviceIds: string[];
  selectedOptionalBundleKeys?: string[];
  familyMode: FamilyBookingMode;
  familyMembers: FamilyMemberInput[];
  requiredSlots: number;
  totalSubServiceTasks: number;
  totalDurationMinutes: number;
  serviceConfigVersions: Record<string, number>;
  serviceFee?: number;
  bundleFee?: number;
  totalFee?: number;
}

export async function fetchAllPublicServiceConfigs(): Promise<
  Record<string, UniversalServiceConfigDoc>
> {
  const res = await fetch('/api/public/service-configs', { cache: 'no-store' });
  const json = (await res.json().catch(() => null)) as {
    success?: boolean;
    data?: Record<string, unknown>;
  } | null;
  if (!res.ok || !json?.success || !json.data) {
    throw new Error('Unable to load live service configurations.');
  }
  const out: Record<string, UniversalServiceConfigDoc> = {};
  for (const [id, raw] of Object.entries(json.data)) {
    out[id] = normalizeUniversalServiceConfig(id, raw);
  }
  return out;
}

export async function fetchPublicDailySlots(
  dateStr: string,
  requiredSlots = 1,
  totalDurationMinutes?: number
): Promise<DailySlotsApiResponse> {
  const params = new URLSearchParams({ requiredSlots: String(Math.max(1, requiredSlots)) });
  if (totalDurationMinutes && totalDurationMinutes > 0) {
    params.set('totalDurationMinutes', String(Math.round(totalDurationMinutes)));
  }
  const res = await fetch(
    `/api/public/daily-slots/${encodeURIComponent(dateStr)}?${params.toString()}`,
    { cache: 'no-store' }
  );
  const json = (await res.json().catch(() => null)) as {
    success?: boolean;
    data?: DailySlotsApiResponse;
    message?: string;
  } | null;
  if (!res.ok || !json?.success || !json.data) {
    throw new Error(json?.message || 'Unable to load daily slot grid.');
  }
  return json.data;
}

export async function saveLiveServiceConfig(
  serviceId: string,
  payload: {
    name: string;
    category?: string;
    isBundled?: boolean;
    durationMinutes: number;
    departmentEmail?: string;
    linkedCaseTrackingRefs?: string[];
  }
): Promise<UniversalServiceConfigDoc> {
  const res = await securityRequest<UniversalServiceConfigDoc>(
    `/api/service-configs/${encodeURIComponent(serviceId)}`,
    {
      method: 'PUT',
      body: JSON.stringify(payload),
    }
  );
  return normalizeUniversalServiceConfig(serviceId, res.data);
}

export async function submitPublicFamilyBooking(payload: FamilyBookingRequestPayload) {
  const res = await fetch('/api/public/appointments/family-book', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const json = (await res.json().catch(() => null)) as {
    success?: boolean;
    message?: string;
    data?: any;
  } | null;
  if (!res.ok || !json?.success) {
    const err = new Error(json?.message || 'Unable to confirm family booking.') as Error & {
      status?: number;
      data?: any;
    };
    err.status = res.status;
    err.data = json?.data;
    throw err;
  }
  return json.data as { appointment: any; slip: any };
}

export async function submitAdminFamilyBooking(payload: FamilyBookingRequestPayload) {
  const res = await securityRequest<{ appointment: any; slip: any }>(
    '/api/appointments/family-book',
    {
      method: 'POST',
      body: JSON.stringify(payload),
    }
  );
  return res.data;
}

/**
 * Live-subscribes to ALL `serviceConfigs/{serviceId}` documents via Firestore `onSnapshot`
 * with immediate public API hydration & gentle fallback polling when Firestore rules/auth aren't active.
 */
export function subscribeAllServiceConfigs(
  onData: (configs: Record<string, UniversalServiceConfigDoc>) => void,
  onError?: (err: unknown) => void
): () => void {
  let cancelled = false;
  let cache: Record<string, UniversalServiceConfigDoc> = {};

  const mergeAndEmit = (incoming: Record<string, UniversalServiceConfigDoc>) => {
    if (cancelled) return;
    let changed = false;
    const next = { ...cache };
    for (const [id, docData] of Object.entries(incoming)) {
      const prev = next[id];
      if (!prev || docData.version >= prev.version) {
        next[id] = docData;
        changed = true;
      }
    }
    if (changed || Object.keys(cache).length === 0) {
      cache = next;
      onData(cache);
    }
  };

  void fetchAllPublicServiceConfigs()
    .then((data) => mergeAndEmit(data))
    .catch((err) => {
      if (!cancelled) onError?.(err);
    });

  let unsubSnap: (() => void) | null = null;
  if (isFirebaseConfigured() && db) {
    try {
      const colRef = query(collection(db, SERVICE_CONFIGS_COLLECTION), limit(200));
      unsubSnap = onSnapshot(
        colRef,
        (snap) => {
          if (cancelled) return;
          const incoming: Record<string, UniversalServiceConfigDoc> = {};
          snap.docs.forEach((d) => {
            incoming[d.id] = normalizeUniversalServiceConfig(d.id, d.data());
          });
          if (Object.keys(incoming).length > 0) {
            recordCloudSyncSuccess();
            mergeAndEmit(incoming);
          }
        },
        (err) => {
          if (cancelled) return;
          recordCloudSyncError(`serviceConfigs: ${err.message}`);
          onError?.(err);
        }
      );
    } catch (err) {
      onError?.(err);
    }
  }

  const timer =
    typeof window !== 'undefined'
      ? window.setInterval(() => {
          if (cancelled) return;
          void fetchAllPublicServiceConfigs()
            .then((data) => mergeAndEmit(data))
            .catch(() => {});
        }, 30000)
      : null;

  return () => {
    cancelled = true;
    unsubSnap?.();
    if (timer !== null) window.clearInterval(timer);
  };
}

/**
 * Live-subscribes to `dailySlots/{YYYY-MM-DD}` via Firestore `onSnapshot`
 * with immediate API hydration & fallback polling.
 */
export function subscribeDailySlots(
  dateStr: string,
  requiredSlots: number,
  totalDurationMinutes: number | undefined,
  onData: (docData: DailySlotsDoc) => void,
  onError?: (err: unknown) => void
): () => void {
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return () => {};
  let cancelled = false;

  const loadFromApi = () => {
    void fetchPublicDailySlots(dateStr, requiredSlots, totalDurationMinutes)
      .then((data) => {
        if (!cancelled) onData(data);
      })
      .catch((err) => {
        if (!cancelled) onError?.(err);
      });
  };

  loadFromApi();

  let unsubSnap: (() => void) | null = null;
  if (isFirebaseConfigured() && db) {
    try {
      const ref = doc(db, DAILY_SLOTS_COLLECTION, dateStr);
      unsubSnap = onSnapshot(
        ref,
        (snap) => {
          if (cancelled) return;
          if (snap.exists()) {
            recordCloudSyncSuccess();
            onData(snap.data() as DailySlotsDoc);
          }
        },
        (err) => {
          if (cancelled) return;
          recordCloudSyncError(`dailySlots/${dateStr}: ${err.message}`);
          onError?.(err);
        }
      );
    } catch (err) {
      onError?.(err);
    }
  }

  const timer =
    typeof window !== 'undefined'
      ? window.setInterval(() => {
          if (!cancelled) loadFromApi();
        }, 20000)
      : null;

  return () => {
    cancelled = true;
    unsubSnap?.();
    if (timer !== null) window.clearInterval(timer);
  };
}
