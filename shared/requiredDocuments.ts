import {
  ANNAPURNA_REQUIRED_DOCUMENTS,
  isAnnapurnaServiceCandidate,
} from './annapurnaTypes.js';

export interface NormalizedRequiredDocument {
  docKey: string;
  label: string;
  category: string;
  required: boolean;
  instructions: string;
  enabled: boolean;
}

export interface LegacyRequiredDocumentInput {
  docKey?: string;
  id?: string;
  name?: string;
  label?: string;
  category?: string;
  required?: boolean;
  mandatory?: boolean;
  instructions?: string;
  note?: string;
  description?: string;
  enabled?: boolean;
  // Legacy upload-only fields ignored by info-only normalization
  allowMultiple?: boolean;
  allowedFormats?: unknown[];
  formats?: unknown[];
  maxSizeMb?: number;
  maxMb?: number;
}

export type RequiredDocumentLike =
  | string
  | NormalizedRequiredDocument
  | LegacyRequiredDocumentInput;

export interface ServiceRefForDocs {
  serviceId?: string;
  serviceCode?: string;
  name?: string;
  requiredDocuments?: RequiredDocumentLike[] | null;
}

export interface ServiceCatalogEntryForDocs {
  serviceId?: string;
  id?: string | number;
  serviceCode?: string;
  service_code?: string;
  name?: string;
  requiredDocuments?: RequiredDocumentLike[] | null;
}

const LEGACY_UPLOAD_DEFAULT_NOTES = new Set([
  'upload clear readable scan.',
  'upload valid clear copy.',
  'upload clear readable copy.',
  'upload clear copy.',
  'upload readable scan.',
]);

function slugifyDocKey(value: string, fallback: string): string {
  const slug = String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return slug || fallback;
}

function cleanNote(raw: unknown): string {
  const text = String(raw ?? '').trim().slice(0, 300);
  if (!text) return '';
  if (LEGACY_UPLOAD_DEFAULT_NOTES.has(text.toLowerCase())) return '';
  return text;
}

/**
 * Normalizes a single legacy or modern required document definition into an
 * information-only checklist entry. Legacy upload fields (formats,
 * allowedFormats, maxMb, maxSizeMb, allowMultiple) are intentionally ignored.
 */
export function normalizeRequiredDocument(
  raw: unknown,
  idx = 0,
  opts?: { skipDisabled?: boolean }
): NormalizedRequiredDocument | null {
  if (raw === null || raw === undefined) return null;

  if (typeof raw === 'string') {
    const label = raw.trim().slice(0, 120);
    if (!label) return null;
    return {
      docKey: slugifyDocKey(label, `doc_${idx + 1}`),
      label,
      category: '',
      required: true,
      instructions: '',
      enabled: true,
    };
  }

  if (typeof raw !== 'object') return null;
  const d = raw as LegacyRequiredDocumentInput;
  const enabled = d.enabled !== false;
  if (opts?.skipDisabled && !enabled) return null;

  const label = String(d.label || d.name || '').trim().slice(0, 120);
  if (!label) return null;

  const required =
    typeof d.required === 'boolean'
      ? d.required
      : typeof d.mandatory === 'boolean'
        ? d.mandatory
        : true;

  const category = String(d.category || '').trim().slice(0, 80);
  const instructions = cleanNote(d.instructions ?? d.note ?? d.description ?? '');
  const docKey = slugifyDocKey(String(d.docKey || d.id || label), `doc_${idx + 1}`);

  return {
    docKey,
    label,
    category,
    required,
    instructions,
    enabled,
  };
}

/**
 * Normalizes and deduplicates an array of required document entries from any
 * legacy Firestore service doc or incoming API payload.
 */
export function normalizeRequiredDocuments(
  rawList: unknown,
  opts?: { skipDisabled?: boolean; maxItems?: number }
): NormalizedRequiredDocument[] {
  if (!Array.isArray(rawList)) return [];
  const limit = opts?.maxItems ?? 40;
  const out: NormalizedRequiredDocument[] = [];
  const seen = new Map<string, number>();

  for (let i = 0; i < rawList.length; i += 1) {
    const item = normalizeRequiredDocument(rawList[i], i, opts);
    if (!item) continue;
    const dedupeKey = item.label.toLowerCase();
    const existingIdx = seen.get(dedupeKey);
    if (existingIdx !== undefined) {
      const existing = out[existingIdx];
      existing.required = existing.required || item.required;
      if (!existing.category && item.category) existing.category = item.category;
      if (!existing.instructions && item.instructions) existing.instructions = item.instructions;
      continue;
    }
    if (out.length >= limit) break;
    seen.set(dedupeKey, out.length);
    out.push(item);
  }

  return out;
}

/**
 * Collects a deduplicated, info-only requiredDocuments snapshot across one or
 * more selected services (matching by serviceId OR immutable serviceCode).
 */
export function collectRequiredDocumentsSnapshot(params: {
  serviceRefs: ServiceRefForDocs[];
  servicesCatalog?: ServiceCatalogEntryForDocs[] | null;
  includeAnnapurnaDocs?: boolean;
}): NormalizedRequiredDocument[] {
  const { serviceRefs, servicesCatalog, includeAnnapurnaDocs } = params;
  const byKey = new Map<string, ServiceCatalogEntryForDocs>();

  if (Array.isArray(servicesCatalog)) {
    for (const svc of servicesCatalog) {
      for (const rawKey of [svc.serviceId, svc.id, svc.serviceCode, svc.service_code]) {
        const key = String(rawKey ?? '').trim().toLowerCase();
        if (key) byKey.set(key, svc);
      }
    }
  }

  const collected: NormalizedRequiredDocument[] = [];
  const seen = new Map<string, number>();

  const pushDoc = (raw: unknown) => {
    const item = normalizeRequiredDocument(raw, collected.length, { skipDisabled: true });
    if (!item) return;
    const key = item.label.toLowerCase();
    const existingIdx = seen.get(key);
    if (existingIdx !== undefined) {
      const existing = collected[existingIdx];
      existing.required = existing.required || item.required;
      if (!existing.category && item.category) existing.category = item.category;
      if (!existing.instructions && item.instructions) existing.instructions = item.instructions;
      return;
    }
    seen.set(key, collected.length);
    collected.push(item);
  };

  let hasAnnapurna = Boolean(includeAnnapurnaDocs);

  for (const ref of serviceRefs || []) {
    if (
      !hasAnnapurna &&
      isAnnapurnaServiceCandidate({
        serviceId: ref.serviceId,
        serviceCode: ref.serviceCode,
        name: ref.name,
      })
    ) {
      hasAnnapurna = true;
    }

    if (Array.isArray(ref.requiredDocuments)) {
      for (const d of ref.requiredDocuments) pushDoc(d);
    }

    const idKey = String(ref.serviceId || '').trim().toLowerCase();
    const codeKey = String(ref.serviceCode || '').trim().toLowerCase();
    const match = (idKey && byKey.get(idKey)) || (codeKey && byKey.get(codeKey)) || undefined;
    if (match) {
      if (
        !hasAnnapurna &&
        isAnnapurnaServiceCandidate({
          serviceId: match.serviceId || (match.id !== undefined ? String(match.id) : undefined),
          serviceCode: match.serviceCode || match.service_code,
          name: match.name,
        })
      ) {
        hasAnnapurna = true;
      }
      if (Array.isArray(match.requiredDocuments)) {
        for (const d of match.requiredDocuments) pushDoc(d);
      }
    }
  }

  if (hasAnnapurna) {
    for (const label of ANNAPURNA_REQUIRED_DOCUMENTS) {
      pushDoc({ label, category: 'Annapurna Yojana', required: true });
    }
  }

  return collected;
}

/**
 * Resolves the required documents checklist for an appointment view or slip.
 * Strictly prefers the immutable booking-time snapshot (`snapshot`) whenever
 * present so later catalog edits never alter past bookings.
 */
export function resolveAppointmentRequiredDocuments(params: {
  snapshot?: unknown;
  serviceRefs?: ServiceRefForDocs[];
  servicesCatalog?: ServiceCatalogEntryForDocs[] | null;
  includeAnnapurnaDocs?: boolean;
}): NormalizedRequiredDocument[] {
  if (Array.isArray(params.snapshot)) {
    const normalizedSnap = normalizeRequiredDocuments(params.snapshot, { skipDisabled: true });
    if (normalizedSnap.length > 0 || !params.includeAnnapurnaDocs) {
      return normalizedSnap;
    }
  }
  return collectRequiredDocumentsSnapshot({
    serviceRefs: params.serviceRefs || [],
    servicesCatalog: params.servicesCatalog,
    includeAnnapurnaDocs: params.includeAnnapurnaDocs,
  });
}

/**
 * Formats a required documents checklist for WhatsApp/SMS booking summaries.
 */
export function formatRequiredDocumentsForMessage(rawDocs: unknown): string {
  const docs = normalizeRequiredDocuments(rawDocs, { skipDisabled: true });
  if (docs.length === 0) return '';
  const lines = [
    'Documents to Bring / প্রয়োজনীয় ডকুমেন্ট:',
    ...docs.map((d, idx) => {
      const badge = d.required ? 'Mandatory' : 'Optional';
      const note = d.instructions ? ` — ${d.instructions}` : '';
      return `${idx + 1}. ${d.label} (${badge})${note}`;
    }),
  ];
  return lines.join('\n');
}

/**
 * Builds a complete bilingual WhatsApp/SMS appointment summary message with
 * the snapshotted "Documents to Bring" checklist.
 */
export function buildAppointmentSummaryMessage(params: {
  appointmentId: string;
  tokenNumber?: string;
  customerName?: string;
  serviceName?: string;
  serviceNames?: string[];
  appointmentDateDisplay?: string;
  slotLabel?: string;
  totalFee?: number;
  requiredDocuments?: unknown;
  companyName?: string;
  companyPhone?: string;
}): string {
  const shopName = params.companyName || 'MUN COMPUTER';
  const serviceText =
    Array.isArray(params.serviceNames) && params.serviceNames.length > 0
      ? params.serviceNames.join(', ')
      : params.serviceName || 'Service Appointment';

  const lines: string[] = [
    `${shopName} — Appointment Confirmation`,
    `ID: ${params.appointmentId}${params.tokenNumber ? ` | Token: ${params.tokenNumber}` : ''}`,
  ];
  if (params.customerName) lines.push(`Name: ${params.customerName}`);
  lines.push(`Service: ${serviceText}`);
  if (params.appointmentDateDisplay || params.slotLabel) {
    lines.push(
      `Date/Time: ${[params.appointmentDateDisplay, params.slotLabel].filter(Boolean).join(' · ')} IST`
    );
  }
  if (typeof params.totalFee === 'number' && Number.isFinite(params.totalFee)) {
    lines.push(`Estimated Fee: Rs. ${params.totalFee.toFixed(2)}`);
  }

  const docsBlock = formatRequiredDocumentsForMessage(params.requiredDocuments);
  if (docsBlock) {
    lines.push('');
    lines.push(docsBlock);
  }

  lines.push('');
  lines.push('Please arrive 10 minutes before your slot.');
  if (params.companyPhone) {
    lines.push(`Helpdesk: ${params.companyPhone}`);
  }
  return lines.join('\n');
}
