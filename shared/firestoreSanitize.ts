/**
 * Recursive Firestore payload sanitizer for appointments & queue records.
 *
 * Strips all `undefined` properties at every nesting depth while preserving
 * `null`, primitives, `Date`, `RegExp`, binary buffers, and Firestore SDK
 * special types (Timestamp, GeoPoint, DocumentReference, FieldValue, Bytes).
 */
export function sanitizeFirestorePayload<T>(
  value: T,
  seen = new WeakMap<object, unknown>()
): T {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  const obj = value as unknown as object;
  if (seen.has(obj)) {
    return seen.get(obj) as T;
  }
  if (Array.isArray(value)) {
    const out = new Array(value.length);
    seen.set(obj, out);
    for (let i = 0; i < value.length; i++) {
      out[i] = sanitizeFirestorePayload(value[i], seen);
    }
    return out as unknown as T;
  }
  if (
    value instanceof Date ||
    value instanceof RegExp ||
    value instanceof ArrayBuffer ||
    ArrayBuffer.isView(value) ||
    (typeof Buffer !== 'undefined' && Buffer.isBuffer(value))
  ) {
    return value;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    // Preserve Firestore special class instances
    return value;
  }
  const out = (proto === null ? Object.create(null) : {}) as Record<string, unknown>;
  seen.set(obj, out);
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (v !== undefined) {
      out[k] = sanitizeFirestorePayload(v, seen);
    }
  }
  return out as T;
}

/**
 * Sanitizes a single appointment `auditHistory` entry so no property is `undefined`.
 * Normalizes missing/undefined `reason` to `""` so Firestore never throws on
 * `auditHistory.<index>.reason`.
 */
export function sanitizeAuditHistoryEntry<T extends object>(entry: T): T {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    return entry;
  }
  const raw = entry as Record<string, unknown>;
  const base: Record<string, unknown> = {
    ...raw,
    reason: raw.reason === undefined || raw.reason === null ? '' : String(raw.reason),
  };
  return sanitizeFirestorePayload(base) as T;
}

export function sanitizeAppointmentAuditHistory<T>(
  entries: T
): T {
  if (!Array.isArray(entries)) {
    return entries;
  }
  return entries.map((item) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? sanitizeAuditHistoryEntry(item as Record<string, unknown>)
      : sanitizeFirestorePayload(item)
  ) as unknown as T;
}

/**
 * Sanitizes an entire appointment document (including every `auditHistory` entry)
 * before writing via Firestore `set` / `setDoc` / `update` / `updateDoc`.
 */
export function sanitizeAppointmentForFirestore<
  T extends { auditHistory?: unknown }
>(appointment: T): T {
  if (!appointment || typeof appointment !== 'object') {
    return appointment;
  }
  const next: Record<string, unknown> = {
    ...(appointment as Record<string, unknown>),
  };
  if (Array.isArray(next.auditHistory)) {
    next.auditHistory = sanitizeAppointmentAuditHistory(next.auditHistory);
  }
  return sanitizeFirestorePayload(next) as T;
}
