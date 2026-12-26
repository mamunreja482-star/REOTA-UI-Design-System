import {
  DOCUMENT_TYPE_TO_REF_PREFIX,
  formatUniversalRef,
  getAsiaKolkataTimestampParts,
  isCutoverReached,
  isLegacyPrefix,
  isReservedPrefix,
  NOTICE_RECORD_TYPE,
  parseUniversalRef,
  REF_PREFIX_REGISTRY,
  REF_REGISTRY_BY_PREFIX,
  REF_REGISTRY_BY_TYPE,
  RefPrefixEntry,
  UNIVERSAL_REF_PREFIX_REGEX,
  VOUCHER_TYPE_TO_REF_PREFIX,
} from '../shared/referenceRegistry.js';

export interface AllocatedUniversalRef {
  readonly referenceNo: string;
  readonly prefix: string;
  readonly recordType: string;
  readonly serial: string;
  readonly fy: string;
  readonly createdAtIst: string;
  readonly gapless: boolean;
  readonly idempotencyKey?: string;
  readonly idempotentReplay: boolean;
}

export interface UniversalRefAllocationOptions {
  readonly idempotencyKey?: string;
  readonly date?: Date;
  readonly actorUserId?: string;
  /** Optional monotonic lower bound (never rewinds counter). */
  readonly minSerial?: bigint;
  /** Internal flag set by createRecord() when incrementing inside the same transaction. */
  readonly insideTransaction?: boolean;
}

export interface UniversalRefSnapshot {
  counters: Record<string, string>;
  issued: string[];
  idempotency: Record<string, AllocatedUniversalRef>;
  switches: Record<string, boolean>;
  cancelledRefs: string[];
  txnCounter: string;
}

export interface CompanionRefAllocationRequest {
  readonly prefix: string;
  readonly idempotencyKey?: string;
  readonly metadata?: Record<string, unknown>;
}

export interface ResolvedCompanionRefAllocationRequest extends CompanionRefAllocationRequest {
  readonly entry: RefPrefixEntry;
}

export interface FirestoreRefCreateRecordOptions<TResult = unknown>
  extends Required<Pick<UniversalRefAllocationOptions, 'date'>> {
  readonly idempotencyKey?: string;
  readonly actorUserId?: string;
  readonly companionAllocations?: readonly ResolvedCompanionRefAllocationRequest[];
  /** Optional read-only replay loader called inside the transaction when idempotencyKey already exists. */
  readonly onReplay?: (tx: unknown, existingRef: AllocatedUniversalRef) => Promise<TResult> | TResult;
}

export interface FirestoreRefStoreAdapter {
  /**
   * Transactional allocator invoked when live Firestore Admin is active.
   * Atomically reads/increments ref_counters/{prefix} and records ref_idempotency_keys/{keyHash}.
   * MUST fail closed (throw) if Firestore is unavailable or transaction fails.
   */
  allocateInTransaction(
    entry: RefPrefixEntry,
    opts: Required<Pick<UniversalRefAllocationOptions, 'date'>> &
      Pick<UniversalRefAllocationOptions, 'idempotencyKey' | 'actorUserId' | 'minSerial'>
  ): Promise<AllocatedUniversalRef>;

  /**
   * Optional transactional record creator (REQUIRED for gapless financial documents when Firestore is active).
   * Reserves the next serial AND runs persistInTx(tx, payload, ref, companionRefs) in the SAME Firestore transaction
   * so any failure rolls back the counter, idempotency record, and target document together.
   */
  createRecordInTransaction?<TData extends Record<string, unknown>, TResult>(
    entry: RefPrefixEntry,
    data: TData,
    persistInTx: (
      tx: unknown,
      payload: TData & {
        referenceNo: string;
        refFy: string;
        refCreatedAtIst: string;
      },
      ref: AllocatedUniversalRef,
      companionRefs?: Record<string, AllocatedUniversalRef>
    ) => Promise<TResult> | TResult,
    opts: FirestoreRefCreateRecordOptions<TResult>
  ): Promise<{
    ref: AllocatedUniversalRef;
    companionRefs?: Record<string, AllocatedUniversalRef>;
    record: TResult;
  }>;

  /** Returns the exact Firestore instance owned by this adapter (used to construct DocRefs inside createRecordWithTransaction). */
  getFirestore?(): unknown;
}

export const UNIVERSAL_REF_ROLLOUT_ORDER = [
  ['FD', 'GR'],
  ['AT'],
  ['AP'],
  ['CU'],
  ['RC', 'RF', 'PC', 'TX'],
  ['RV', 'PV', 'JV', 'CV', 'SV', 'PU', 'EV', 'PR', 'DP', 'FX', 'CL', 'RX', 'OP', 'IN', 'CM', 'DN'],
] as const;

/**
 * Resolves a prefix, recordType, DocumentType, or VoucherType string to its committed RefPrefixEntry.
 * Strictly blocks RESERVED ('MC'), LEGACY (MCC, MCA, FB, etc.), unknown, or inactive entries.
 */
export function resolveAllocatablePrefix(prefixOrType: string): RefPrefixEntry {
  const raw = String(prefixOrType || '').trim();
  const key = raw.toUpperCase();
  if (!key) {
    throw new Error('Reference engine: prefix or recordType is required.');
  }
  if (isReservedPrefix(key)) {
    throw new Error(`Reference engine: prefix "${key}" is RESERVED forever and cannot be allocated.`);
  }
  if (isLegacyPrefix(key)) {
    throw new Error(`Reference engine: prefix "${key}" is LEGACY (frozen) and cannot be allocated.`);
  }
  const byPrefix = REF_REGISTRY_BY_PREFIX.get(key);
  const byType = REF_REGISTRY_BY_TYPE.get(key);
  const mappedDocPrefix = DOCUMENT_TYPE_TO_REF_PREFIX[key];
  const mappedVoucherPrefix = VOUCHER_TYPE_TO_REF_PREFIX[raw] ?? VOUCHER_TYPE_TO_REF_PREFIX[key];
  const entry =
    byPrefix ??
    byType ??
    (mappedDocPrefix ? REF_REGISTRY_BY_PREFIX.get(mappedDocPrefix) : undefined) ??
    (mappedVoucherPrefix ? REF_REGISTRY_BY_PREFIX.get(mappedVoucherPrefix) : undefined);

  if (!entry) {
    throw new Error(`Reference engine: unknown record type or prefix "${key}". Register it in shared/referenceRegistry.ts first.`);
  }
  if (entry.status !== 'active') {
    throw new Error(`Reference engine: prefix "${entry.prefix}" has status "${entry.status}" and cannot be allocated.`);
  }
  if (entry.generatorType !== 'universal_sequence') {
    throw new Error(`Reference engine: prefix "${entry.prefix}" uses "${entry.generatorType}", not universal_sequence.`);
  }
  if (!UNIVERSAL_REF_PREFIX_REGEX.test(entry.prefix)) {
    throw new Error(`Reference engine: invalid prefix format "${entry.prefix}".`);
  }
  return entry;
}

/**
 * Central Universal Reference Number Engine (FINAL v2).
 * Built directly inside/alongside DocumentSequenceGenerator (reusing its lock & FY helpers).
 * Supports gapless financial-document transactions, cutover dates, idempotency replay,
 * immutable cancellation status, and zero access to auth tables/passwords/secrets.
 */
export class UniversalReferenceEngine {
  /** Counter key = PREFIX ONLY (BigInt to auto-expand beyond 9 digits without overflow/wrap). */
  private counters = new Map<string, bigint>();
  private issued = new Set<string>();
  private idempotency = new Map<string, AllocatedUniversalRef>();
  private switches = new Map<string, boolean>();
  private cancelledRefs = new Set<string>();
  private txnCounter = 0n;
  private lock: Promise<void> = Promise.resolve();
  private firestoreAdapter: FirestoreRefStoreAdapter | null = null;
  private extraEntriesByPrefix = new Map<string, RefPrefixEntry>();
  private extraEntriesByType = new Map<string, RefPrefixEntry>();

  constructor() {
    for (const entry of REF_PREFIX_REGISTRY) {
      this.switches.set(entry.prefix, entry.useNewReference);
    }
    this.registerModuleRecordType(NOTICE_RECORD_TYPE);
  }

  public registerModuleRecordType(entry: RefPrefixEntry): void {
    if (
      REF_REGISTRY_BY_PREFIX.has(entry.prefix) ||
      REF_REGISTRY_BY_TYPE.has(entry.recordType) ||
      isReservedPrefix(entry.prefix) ||
      isLegacyPrefix(entry.prefix)
    ) {
      return;
    }
    this.extraEntriesByPrefix.set(entry.prefix, entry);
    this.extraEntriesByType.set(entry.recordType, entry);
    if (!this.switches.has(entry.prefix)) {
      this.switches.set(entry.prefix, entry.useNewReference);
    }
  }

  private resolveEntry(prefixOrType: string): RefPrefixEntry {
    const raw = String(prefixOrType || '').trim();
    const key = raw.toUpperCase();
    const extra = this.extraEntriesByPrefix.get(key) ?? this.extraEntriesByType.get(key);
    if (extra) {
      if (isReservedPrefix(extra.prefix) || isLegacyPrefix(extra.prefix)) {
        throw new Error(`Reference engine: prefix "${extra.prefix}" cannot be allocated.`);
      }
      return extra;
    }
    return resolveAllocatablePrefix(prefixOrType);
  }

  public setFirestoreAdapter(adapter: FirestoreRefStoreAdapter | null): void {
    this.firestoreAdapter = adapter;
  }

  public hasFirestoreAdapter(): boolean {
    return this.firestoreAdapter !== null;
  }

  public getFirestore(): unknown {
    return this.firestoreAdapter?.getFirestore ? this.firestoreAdapter.getFirestore() : null;
  }

  public getRegistry(): readonly RefPrefixEntry[] {
    return REF_PREFIX_REGISTRY;
  }

  public isGapless(prefixOrType: string): boolean {
    const entry = this.resolveEntry(prefixOrType);
    return entry.gapless;
  }

  public getCutoverDate(prefixOrType: string): string | null {
    const entry = this.resolveEntry(prefixOrType);
    return entry.cutoverDate;
  }

  public isCutoverActive(prefixOrType: string, date: Date = new Date()): boolean {
    const entry = this.resolveEntry(prefixOrType);
    return isCutoverReached(entry, date);
  }

  public isNewReferenceEnabled(prefixOrType: string): boolean {
    const raw = String(prefixOrType || '').trim();
    const key = raw.toUpperCase();
    const mapped =
      DOCUMENT_TYPE_TO_REF_PREFIX[key] ??
      VOUCHER_TYPE_TO_REF_PREFIX[raw] ??
      VOUCHER_TYPE_TO_REF_PREFIX[key] ??
      key;
    const entry =
      this.extraEntriesByPrefix.get(mapped) ??
      this.extraEntriesByType.get(mapped) ??
      REF_REGISTRY_BY_PREFIX.get(mapped) ??
      REF_REGISTRY_BY_TYPE.get(mapped);
    if (!entry || entry.status !== 'active') return false;
    return this.switches.get(entry.prefix) ?? entry.useNewReference;
  }

  /**
   * Runtime per-type rollout / rollback switch.
   * Turning a type off immediately restores its legacy generator.
   */
  public setPrefixSwitch(prefixOrType: string, enabled: boolean): RefPrefixEntry {
    const entry = this.resolveEntry(prefixOrType);
    this.switches.set(entry.prefix, Boolean(enabled));
    return entry;
  }

  /**
   * Seeds a counter floor (monotonically increasing only — never rewinds or resets).
   */
  public seedCounter(prefixOrType: string, lastSerial: number | bigint): void {
    const entry = this.resolveEntry(prefixOrType);
    const big = typeof lastSerial === 'bigint' ? lastSerial : BigInt(Math.max(0, Math.trunc(lastSerial)));
    const prev = this.counters.get(entry.prefix) ?? 0n;
    if (big > prev) {
      this.counters.set(entry.prefix, big);
    }
    if (big > 0n) {
      this.issued.add(formatUniversalRef(entry.prefix, big));
    }
  }

  public getLastSerial(prefixOrType: string): bigint {
    const entry = this.resolveEntry(prefixOrType);
    return this.counters.get(entry.prefix) ?? 0n;
  }

  public markCancelled(referenceNo: string): void {
    const parsed = parseUniversalRef(referenceNo);
    if (!parsed) {
      throw new Error(`Reference engine: cannot mark invalid reference "${referenceNo}" as cancelled.`);
    }
    // Immutable: never remove from issued, never decrement counter, never reuse number.
    this.cancelledRefs.add(parsed.raw);
  }

  public isCancelled(referenceNo: string): boolean {
    return this.cancelledRefs.has(String(referenceNo || '').trim());
  }

  public hasData(): boolean {
    if (
      this.counters.size > 0 ||
      this.issued.size > 0 ||
      this.idempotency.size > 0 ||
      this.cancelledRefs.size > 0 ||
      this.txnCounter > 0n
    ) {
      return true;
    }
    for (const entry of REF_PREFIX_REGISTRY) {
      if ((this.switches.get(entry.prefix) ?? entry.useNewReference) !== entry.useNewReference) {
        return true;
      }
    }
    for (const entry of this.extraEntriesByPrefix.values()) {
      if ((this.switches.get(entry.prefix) ?? entry.useNewReference) !== entry.useNewReference) {
        return true;
      }
    }
    return false;
  }

  public allocateSync(
    prefixOrType: string,
    opts: UniversalRefAllocationOptions = {}
  ): AllocatedUniversalRef {
    if (this.firestoreAdapter && !opts.insideTransaction) {
      throw new Error(
        'Reference engine: Firestore adapter is attached; synchronous in-memory allocation is forbidden. Use async allocate() or createRecordWithTransaction().'
      );
    }
    const entry = this.resolveEntry(prefixOrType);
    const cleanKey = typeof opts.idempotencyKey === 'string' ? opts.idempotencyKey.trim() : '';

    // Idempotency: ALWAYS look up the key first and return the existing document number.
    if (cleanKey) {
      const scopedKey = `${entry.prefix}::${cleanKey}`;
      const existing = this.idempotency.get(scopedKey);
      if (existing) {
        return {
          ...existing,
          idempotentReplay: true,
        };
      }
    }

    const parts = getAsiaKolkataTimestampParts(opts.date ?? new Date());
    let next = (this.counters.get(entry.prefix) ?? 0n) + 1n;
    let referenceNo = formatUniversalRef(entry.prefix, next);

    while (this.issued.has(referenceNo)) {
      next += 1n;
      referenceNo = formatUniversalRef(entry.prefix, next);
    }

    const parsed = parseUniversalRef(referenceNo);
    if (!parsed) {
      throw new Error(`Reference engine: generated invalid universal ref "${referenceNo}".`);
    }

    this.counters.set(entry.prefix, next);
    this.issued.add(referenceNo);

    const record: AllocatedUniversalRef = {
      referenceNo,
      prefix: entry.prefix,
      recordType: entry.recordType,
      serial: parsed.serial,
      fy: parts.fy,
      createdAtIst: parts.isoIst,
      gapless: entry.gapless,
      ...(cleanKey ? { idempotencyKey: cleanKey } : {}),
      idempotentReplay: false,
    };

    if (cleanKey) {
      this.idempotency.set(`${entry.prefix}::${cleanKey}`, record);
    }

    return record;
  }

  public async allocate(
    prefixOrType: string,
    opts: UniversalRefAllocationOptions = {}
  ): Promise<AllocatedUniversalRef> {
    const entry = this.resolveEntry(prefixOrType);
    return this.withLock(async () => {
      if (this.firestoreAdapter) {
        const memFloor = this.counters.get(entry.prefix) ?? 0n;
        const reqFloor = opts.minSerial && opts.minSerial > 0n ? opts.minSerial : 0n;
        const effectiveMinSerial = reqFloor > memFloor ? reqFloor : memFloor;
        const res = await this.firestoreAdapter.allocateInTransaction(entry, {
          date: opts.date ?? new Date(),
          ...(opts.idempotencyKey ? { idempotencyKey: opts.idempotencyKey } : {}),
          ...(opts.actorUserId ? { actorUserId: opts.actorUserId } : {}),
          ...(effectiveMinSerial > 0n ? { minSerial: effectiveMinSerial } : {}),
        });
        const parsed = parseUniversalRef(res.referenceNo);
        if (!parsed) {
          throw new Error(`Reference engine: Firestore adapter returned invalid ref "${res.referenceNo}".`);
        }
        const prev = this.counters.get(entry.prefix) ?? 0n;
        if (parsed.serialNumber > prev) {
          this.counters.set(entry.prefix, parsed.serialNumber);
        }
        this.issued.add(res.referenceNo);
        if (opts.idempotencyKey && opts.idempotencyKey.trim()) {
          this.idempotency.set(`${entry.prefix}::${opts.idempotencyKey.trim()}`, res);
        }
        return res;
      }
      return this.allocateSync(entry.prefix, opts);
    });
  }

  /**
   * Synchronizes the in-memory watermark, issued set, and idempotency cache after
   * an allocation commits inside an external Firestore transaction (e.g., commitRecordRevisionsAtomic).
   */
  public recordCommittedExternalAllocation(
    res: AllocatedUniversalRef,
    idempotencyKey?: string
  ): void {
    const parsed = parseUniversalRef(res.referenceNo);
    if (!parsed) return;
    const prev = this.counters.get(parsed.prefix) ?? 0n;
    if (parsed.serialNumber > prev) {
      this.counters.set(parsed.prefix, parsed.serialNumber);
    }
    this.issued.add(res.referenceNo);
    const cleanKey = typeof idempotencyKey === 'string' ? idempotencyKey.trim() : res.idempotencyKey?.trim() || '';
    if (cleanKey) {
      this.idempotency.set(`${parsed.prefix}::${cleanKey}`, res);
    }
  }

  /** Returns the current in-memory serial watermark for a prefix (for minSerial floors). */
  public getCurrentSerialWatermark(prefixOrType: string): bigint {
    const entry = this.resolveEntry(prefixOrType);
    return this.counters.get(entry.prefix) ?? 0n;
  }

  /** Resolves a registered prefix entry without throwing on callers needing metadata. */
  public getPrefixEntry(prefixOrType: string): RefPrefixEntry {
    return this.resolveEntry(prefixOrType);
  }

  /**
   * Atomic payment transaction ID generator replacing Date.now() IDs.
   * When TX switch is ON -> MC-TX-000000001.
   * When TX switch is OFF -> TXN-000000001 (still atomic, never Date.now()).
   */
  public allocateAtomicTransactionIdSync(date: Date = new Date()): string {
    if (this.isNewReferenceEnabled('TX')) {
      return this.allocateSync('TX', { date }).referenceNo;
    }
    this.txnCounter += 1n;
    const candidate = `TXN-${this.txnCounter.toString().padStart(9, '0')}`;
    this.issued.add(candidate);
    return candidate;
  }

  public async allocateAtomicTransactionId(
    date: Date = new Date(),
    opts: Omit<UniversalRefAllocationOptions, 'date'> = {}
  ): Promise<string> {
    if (this.isNewReferenceEnabled('TX')) {
      const allocated = await this.allocate('TX', { ...opts, date });
      return allocated.referenceNo;
    }
    return this.withLock(async () => this.allocateAtomicTransactionIdSync(date));
  }

  /**
   * Atomic createRecord() contract (MANDATORY for gapless financial documents):
   * 1. Acquires mutex / transaction row lock.
   * 2. Looks up idempotencyKey FIRST (if already persisted, returns existing number without incrementing).
   * 3. Increments counter inside the SAME transaction as persistFn.
   * 4. If persistFn throws, rolls back counter, issued set, and idempotency entry -> ZERO gaps.
   */
  public async createRecord<TData extends Record<string, unknown>, TResult>(
    prefixOrType: string,
    data: TData,
    persistFn: (
      payload: TData & {
        referenceNo: string;
        refFy: string;
        refCreatedAtIst: string;
      },
      ref: AllocatedUniversalRef
    ) => Promise<TResult> | TResult,
    opts: UniversalRefAllocationOptions = {}
  ): Promise<{ ref: AllocatedUniversalRef; record: TResult }> {
    const entry = this.resolveEntry(prefixOrType);
    if (this.firestoreAdapter) {
      if (entry.gapless) {
        throw new Error(
          `Reference engine: gapless prefix "${entry.prefix}" requires createRecordWithTransaction() when Firestore adapter is active so counter reservation and record save share one transaction.`
        );
      }
      const ref = await this.allocate(entry.prefix, opts);
      const record = await persistFn(
        {
          ...data,
          referenceNo: ref.referenceNo,
          refFy: ref.fy,
          refCreatedAtIst: ref.createdAtIst,
        },
        ref
      );
      return { ref, record };
    }
    return this.withLock(async () => {
      const snapshot = this.exportState();
      const ref = this.allocateSync(entry.prefix, { ...opts, insideTransaction: true });
      try {
        const record = await persistFn(
          {
            ...data,
            referenceNo: ref.referenceNo,
            refFy: ref.fy,
            refCreatedAtIst: ref.createdAtIst,
          },
          ref
        );
        return { ref, record };
      } catch (err) {
        this.restoreState(snapshot);
        throw err;
      }
    });
  }

  /**
   * Canonical transaction-bound creator for gapless financial documents (and any record needing
   * atomic number reservation + document save in the SAME Firestore transaction).
   * - When a Firestore adapter is attached, MUST execute through createRecordInTransaction()
   *   and NEVER fall back to in-memory or Date.now() numbering.
   * - On idempotencyKey replay, returns the existing reference without incrementing the counter
   *   or re-writing the target record.
   * - If persistInTx throws, the entire Firestore transaction rolls back (zero gaps).
   */
  public async createRecordWithTransaction<TData extends Record<string, unknown>, TResult>(
    prefixOrType: string,
    data: TData,
    persistInTx: (
      tx: unknown,
      payload: TData & {
        referenceNo: string;
        refFy: string;
        refCreatedAtIst: string;
      },
      ref: AllocatedUniversalRef,
      companionRefs?: Record<string, AllocatedUniversalRef>
    ) => Promise<TResult> | TResult,
    opts: UniversalRefAllocationOptions & {
      readonly companionAllocations?: readonly CompanionRefAllocationRequest[];
      readonly onReplay?: (tx: unknown, existingRef: AllocatedUniversalRef) => Promise<TResult> | TResult;
    } = {}
  ): Promise<{
    ref: AllocatedUniversalRef;
    companionRefs?: Record<string, AllocatedUniversalRef>;
    record: TResult;
  }> {
    const entry = this.resolveEntry(prefixOrType);
    const resolvedCompanions: ResolvedCompanionRefAllocationRequest[] = (
      opts.companionAllocations || []
    ).map((req) => ({
      ...req,
      entry: this.resolveEntry(req.prefix),
    }));
    const recordAllocatedLocally = (targetEntry: RefPrefixEntry, allocated: AllocatedUniversalRef, idemKey?: string) => {
      const parsed = parseUniversalRef(allocated.referenceNo);
      if (!parsed) {
        throw new Error(`Reference engine: Firestore adapter returned invalid ref "${allocated.referenceNo}".`);
      }
      const prev = this.counters.get(targetEntry.prefix) ?? 0n;
      if (parsed.serialNumber > prev) {
        this.counters.set(targetEntry.prefix, parsed.serialNumber);
      }
      this.issued.add(allocated.referenceNo);
      const cleanKey = typeof idemKey === 'string' ? idemKey.trim() : '';
      if (cleanKey) {
        this.idempotency.set(`${targetEntry.prefix}::${cleanKey}`, allocated);
      }
    };

    if (this.firestoreAdapter) {
      if (typeof this.firestoreAdapter.createRecordInTransaction !== 'function') {
        throw new Error(
          `Reference engine: attached Firestore adapter does not implement createRecordInTransaction() required for "${entry.prefix}".`
        );
      }
      const res = await this.firestoreAdapter.createRecordInTransaction(
        entry,
        data,
        persistInTx,
        {
          date: opts.date ?? new Date(),
          ...(opts.idempotencyKey ? { idempotencyKey: opts.idempotencyKey } : {}),
          ...(opts.actorUserId ? { actorUserId: opts.actorUserId } : {}),
          ...(resolvedCompanions.length > 0 ? { companionAllocations: resolvedCompanions } : {}),
          ...(opts.onReplay ? { onReplay: opts.onReplay } : {}),
        }
      );
      recordAllocatedLocally(entry, res.ref, opts.idempotencyKey);
      if (res.companionRefs) {
        for (const comp of resolvedCompanions) {
          const compRef = res.companionRefs[comp.entry.prefix];
          if (compRef) {
            recordAllocatedLocally(comp.entry, compRef, comp.idempotencyKey);
          }
        }
      }
      return res;
    }
    return this.withLock(async () => {
      const cleanKey = typeof opts.idempotencyKey === 'string' ? opts.idempotencyKey.trim() : '';
      if (cleanKey) {
        const existing = this.idempotency.get(`${entry.prefix}::${cleanKey}`);
        if (existing) {
          const replayRef: AllocatedUniversalRef = { ...existing, idempotentReplay: true };
          const replayRecord = opts.onReplay
            ? await opts.onReplay(null, replayRef)
            : (undefined as unknown as TResult);
          return { ref: replayRef, record: replayRecord };
        }
      }
      const snapshot = this.exportState();
      const ref = this.allocateSync(entry.prefix, { ...opts, insideTransaction: true });
      const companionRefs: Record<string, AllocatedUniversalRef> = {};
      for (const comp of resolvedCompanions) {
        companionRefs[comp.entry.prefix] = this.allocateSync(comp.entry.prefix, {
          date: opts.date,
          actorUserId: opts.actorUserId,
          idempotencyKey: comp.idempotencyKey,
          insideTransaction: true,
        });
      }
      try {
        const record = await persistInTx(
          null,
          {
            ...data,
            referenceNo: ref.referenceNo,
            refFy: ref.fy,
            refCreatedAtIst: ref.createdAtIst,
          },
          ref,
          resolvedCompanions.length > 0 ? companionRefs : undefined
        );
        return {
          ref,
          ...(resolvedCompanions.length > 0 ? { companionRefs } : {}),
          record,
        };
      } catch (err) {
        this.restoreState(snapshot);
        throw err;
      }
    });
  }

  public exportState(): UniversalRefSnapshot {
    const counters: Record<string, string> = {};
    for (const [k, v] of this.counters.entries()) {
      counters[k] = v.toString();
    }
    const idempotency: Record<string, AllocatedUniversalRef> = {};
    for (const [k, v] of this.idempotency.entries()) {
      idempotency[k] = { ...v };
    }
    const switches: Record<string, boolean> = {};
    for (const [k, v] of this.switches.entries()) {
      switches[k] = v;
    }
    return {
      counters,
      issued: Array.from(this.issued.values()),
      idempotency,
      switches,
      cancelledRefs: Array.from(this.cancelledRefs.values()),
      txnCounter: this.txnCounter.toString(),
    };
  }

  public hydrateState(state?: Partial<UniversalRefSnapshot>): void {
    if (!state || typeof state !== 'object') return;
    if (state.counters && typeof state.counters === 'object') {
      for (const [k, v] of Object.entries(state.counters)) {
        try {
          const big = BigInt(v);
          const prev = this.counters.get(k) ?? 0n;
          if (big > prev) this.counters.set(k, big);
        } catch {
          // Ignore malformed persisted counter string
        }
      }
    }
    if (Array.isArray(state.issued)) {
      for (const refNo of state.issued) {
        if (typeof refNo === 'string' && refNo) this.issued.add(refNo);
      }
    }
    if (Array.isArray(state.cancelledRefs)) {
      for (const refNo of state.cancelledRefs) {
        if (typeof refNo === 'string' && refNo) this.cancelledRefs.add(refNo);
      }
    }
    if (state.idempotency && typeof state.idempotency === 'object') {
      for (const [k, v] of Object.entries(state.idempotency)) {
        if (v && typeof v === 'object' && typeof v.referenceNo === 'string') {
          this.idempotency.set(k, { ...v });
        }
      }
    }
    if (state.switches && typeof state.switches === 'object') {
      for (const [k, v] of Object.entries(state.switches)) {
        if (typeof v === 'boolean' && (REF_REGISTRY_BY_PREFIX.has(k) || this.extraEntriesByPrefix.has(k))) {
          this.switches.set(k, v);
        }
      }
    }
    if (typeof state.txnCounter === 'string') {
      try {
        const big = BigInt(state.txnCounter);
        if (big > this.txnCounter) this.txnCounter = big;
      } catch {
        // Ignore malformed counter
      }
    }
  }

  public restoreState(state?: Partial<UniversalRefSnapshot>): void {
    this.counters.clear();
    this.issued.clear();
    this.idempotency.clear();
    this.cancelledRefs.clear();
    this.txnCounter = 0n;
    for (const entry of REF_PREFIX_REGISTRY) {
      this.switches.set(entry.prefix, entry.useNewReference);
    }
    for (const entry of this.extraEntriesByPrefix.values()) {
      this.switches.set(entry.prefix, entry.useNewReference);
    }
    this.hydrateState(state);
  }

  private async withLock<T>(fn: () => Promise<T>): Promise<T> {
    let release!: () => void;
    const wait = this.lock;
    this.lock = new Promise<void>((r) => {
      release = r;
    });
    await wait;
    try {
      return await fn();
    } finally {
      release();
    }
  }
}
