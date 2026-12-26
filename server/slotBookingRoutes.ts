import { Express, Request, RequestHandler, Response } from 'express';
import {
  ANNAPURNA_SERVICE_CONFIG_ID,
  computeAnnapurnaBundleTotals,
  computeBookingFeeBreakdown,
  isAnnapurnaServiceCandidate,
  normalizeAnnapurnaServiceConfig,
} from '../shared/annapurnaTypes.js';
import {
  DEFAULT_LUNCH_END_TIME,
  DEFAULT_LUNCH_START_TIME,
  DEFAULT_OFFICE_END_TIME,
  DEFAULT_OFFICE_START_TIME,
  formatSlotRange12h,
  formatTime12h,
  generateOperatingDaySlots,
  normalizeTimeTo24h,
  parseTimeToMinutes,
} from '../shared/appointmentHelpers.js';
import {
  buildAppointmentQrUrl,
  resolveConfiguredAppBaseUrl,
} from '../shared/appointmentQr.js';
import {
  DAILY_SLOTS_COLLECTION,
  DailySlotEntry,
  DailySlotsDoc,
  FamilyBookingMode,
  FamilyMemberInput,
  SERVICE_CONFIGS_COLLECTION,
  UniversalServiceConfigDoc,
  buildSequentialSubCaseIds,
  computeFamilyBookingPlan,
  filterConsecutiveAvailableWindows,
  formatParentCaseId,
  normalizeUniversalServiceConfig,
  resolveParentCaseRefPrefix,
  validateFamilyBookingPlanAgainstClient,
  validateServiceConfigUpdatePayload,
} from '../shared/slotBookingEngine.js';
import { getAsiaKolkataTimestampParts } from '../shared/referenceRegistry.js';
import { AnnapurnaStore } from './annapurnaStore.js';
import { generateToken, sanitizeText, sha256 } from './crypto.js';
import { ErpStore } from './erpStore.js';
import { AppointmentRecord } from './erpTypes.js';
import {
  FirestorePersistenceError,
  getFirebaseAdminFirestore,
  isTestRuntimeWithoutEmulator,
  logSafeFirestoreSyncError,
  stripUndefinedDeep,
} from './firebaseAdminDb.js';
import { Phase03Store } from './phase03Store.js';
import { REF_COUNTERS_COLLECTION } from './referenceFirestoreAdapter.js';
import { SecurityStore } from './securityStore.js';
import { ServerUser } from './types.js';

interface AuthedRequest extends Request {
  authUser?: ServerUser;
}

function ok(res: Response, data: unknown, message = 'OK', status = 200) {
  return res.status(status).json({
    success: true,
    message,
    data,
    meta: { timestamp: new Date().toISOString() },
  });
}

function fail(
  res: Response,
  message: string,
  status = 400,
  code?: string,
  extra?: Record<string, unknown>
) {
  return res.status(status).json({
    success: false,
    message,
    data: code || extra ? { ...(code ? { code } : {}), ...(extra || {}) } : null,
    meta: { timestamp: new Date().toISOString() },
  });
}

function getTodayIstDate(now = new Date()): string {
  const ist = new Date(now.getTime() + 330 * 60 * 1000);
  return ist.toISOString().slice(0, 10);
}

function getCurrentIstMinutes(now = new Date()): number {
  const ist = new Date(now.getTime() + 330 * 60 * 1000);
  return ist.getUTCHours() * 60 + ist.getUTCMinutes();
}

function isValidIsoDate(val: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(val);
}

function getDayOfWeekIst(dateStr: string): number {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export function registerSlotBookingRoutes(
  app: Express,
  options: {
    securityStore: SecurityStore;
    erpStore: ErpStore;
    phase03Store: Phase03Store;
    annapurnaStore: AnnapurnaStore;
    requireAuth: RequestHandler;
    onPersistRuntime?: () => void;
  }
): void {
  const { securityStore, erpStore, phase03Store, annapurnaStore, requireAuth, onPersistRuntime } =
    options;

  const getDb = () => (!isTestRuntimeWithoutEmulator() ? getFirebaseAdminFirestore() : null);

  const loadAllLiveServiceConfigs = async (): Promise<Record<string, UniversalServiceConfigDoc>> => {
    const configs: Record<string, UniversalServiceConfigDoc> = annapurnaStore.getAllServiceConfigs();
    const db = getDb();
    if (db) {
      try {
        const snap = await db.collection(SERVICE_CONFIGS_COLLECTION).limit(200).get();
        snap.docs.forEach((d) => {
          const data = d.data();
          const normalized = normalizeUniversalServiceConfig(d.id, data);
          configs[d.id] = normalized;
          annapurnaStore.setServiceConfigDoc(normalized);
        });
      } catch (err) {
        logSafeFirestoreSyncError('serviceConfigs list read', err);
      }
    }
    return configs;
  };

  const buildBaseDailySlotsDoc = (
    dateStr: string,
    storedDoc?: Partial<DailySlotsDoc> | null
  ): DailySlotsDoc => {
    const settings = erpStore.appointmentSettings;
    const slotDurationMinutes = Math.max(
      5,
      Math.min(120, Math.round(Number(settings.slotDurationMinutes || 15)))
    );
    const startTime = normalizeTimeTo24h(settings.startTime) || DEFAULT_OFFICE_START_TIME;
    const endTime = normalizeTimeTo24h(settings.endTime) || DEFAULT_OFFICE_END_TIME;
    const lunchBreakEnabled = settings.lunchBreakEnabled !== false;
    const lunchStartTime = normalizeTimeTo24h(settings.lunchStartTime || '') || DEFAULT_LUNCH_START_TIME;
    const lunchEndTime = normalizeTimeTo24h(settings.lunchEndTime || '') || DEFAULT_LUNCH_END_TIME;

    const rawSlots = generateOperatingDaySlots({
      startTime,
      endTime,
      slotDurationMinutes,
      lunchBreakEnabled,
      lunchStartTime,
      lunchEndTime,
    });

    const todayIst = getTodayIstDate();
    const nowMinIst = getCurrentIstMinutes();
    const isPastDate = dateStr < todayIst;
    const dayOfWeek = getDayOfWeekIst(dateStr);
    const workingDays = Array.isArray(settings.workingDays) ? settings.workingDays : [1, 2, 3, 4, 5, 6];
    const isWorkingDay = workingDays.includes(dayOfWeek);
    const holiday = (erpStore.appointmentSettings.holidays || []).find(
      (h) => h.date === dateStr && h.isClosed
    );
    const isClosedDay = !isWorkingDay || Boolean(holiday);

    const storedByKey = new Map<string, DailySlotEntry>();
    if (storedDoc && Array.isArray(storedDoc.slots)) {
      for (const s of storedDoc.slots) {
        if (s?.slotStartTime) storedByKey.set(s.slotStartTime, s);
      }
    }

    // Merge active in-memory ERP appointments so both Firestore and local preview stay in sync
    const bookedByKey = new Map<
      string,
      { parentCaseId?: string; subCaseId?: string; memberIndex?: number; appointmentId: string; serviceId?: string }
    >();
    for (const appt of erpStore.appointments) {
      if (appt.appointmentDate !== dateStr) continue;
      if (appt.status === 'Cancelled' || appt.status === 'Rescheduled') continue;
      const reserved = Array.isArray(appt.reservedSlots) && appt.reservedSlots.length > 0
        ? appt.reservedSlots
        : [appt.slotStartTime];
      reserved.forEach((slotTime, idx) => {
        const clean = normalizeTimeTo24h(slotTime) || slotTime;
        if (!clean) return;
        bookedByKey.set(clean, {
          parentCaseId: appt.parentCaseId || appt.appointmentId,
          subCaseId: appt.subCaseIds?.[idx] || `${appt.parentCaseId || appt.appointmentId}-M${idx + 1}`,
          memberIndex: idx + 1,
          appointmentId: appt.appointmentId,
          serviceId: appt.serviceId,
        });
      });
    }

    const slots: DailySlotEntry[] = rawSlots.map((raw) => {
      const fromDb = storedByKey.get(raw.slotStartTime);
      const fromAppt = bookedByKey.get(raw.slotStartTime);
      const isBooked = Boolean(fromDb?.isBooked || fromAppt);
      const startMin = parseTimeToMinutes(raw.slotStartTime);
      const minAdv = Math.max(0, Number(settings.minAdvanceBookingMinutes ?? 30));
      let status: DailySlotEntry['status'] = 'AVAILABLE';
      if (isBooked) status = 'BOOKED';
      else if (isPastDate || (dateStr === todayIst && startMin < nowMinIst + minAdv)) status = 'PAST';
      else if (isClosedDay) status = 'CLOSED';

      return {
        slotKey: raw.slotStartTime,
        slotStartTime: raw.slotStartTime,
        slotEndTime: raw.slotEndTime,
        label: raw.label,
        session: raw.session,
        isBooked,
        status,
        parentCaseId: fromDb?.parentCaseId ?? fromAppt?.parentCaseId ?? null,
        subCaseId: fromDb?.subCaseId ?? fromAppt?.subCaseId ?? null,
        memberIndex: fromDb?.memberIndex ?? fromAppt?.memberIndex ?? null,
        appointmentId: fromDb?.appointmentId ?? fromAppt?.appointmentId ?? null,
        serviceId: fromDb?.serviceId ?? fromAppt?.serviceId ?? null,
        bookedAt: fromDb?.bookedAt ?? null,
      };
    });

    return {
      date: dateStr,
      slotDurationMinutes,
      startTime,
      endTime,
      lunchBreakEnabled,
      lunchStartTime,
      lunchEndTime,
      updatedAt: storedDoc?.updatedAt || new Date().toISOString(),
      slots,
    };
  };

  // =========================================================================
  // 1. UNIVERSAL SERVICE CONFIGS (SINGLE SOURCE OF TRUTH)
  // =========================================================================
  app.get('/api/public/service-configs', async (_req, res) => {
    const configs = await loadAllLiveServiceConfigs();
    res.setHeader('Cache-Control', 'no-store');
    return ok(res, configs);
  });

  app.get('/api/public/service-configs/:serviceId', async (req, res) => {
    const serviceId = sanitizeText(String(req.params.serviceId || '')).trim();
    if (!serviceId) return fail(res, 'serviceId is required.', 400);
    const configs = await loadAllLiveServiceConfigs();
    if (configs[serviceId]) {
      res.setHeader('Cache-Control', 'no-store');
      return ok(res, configs[serviceId]);
    }
    const cat = erpStore.services.find((s) => s.serviceId === serviceId || s.serviceCode === serviceId);
    if (!cat) return fail(res, `Service config "${serviceId}" not found.`, 404);
    const defaultDoc = normalizeUniversalServiceConfig(serviceId, null, {
      name: cat.name,
      category: cat.categoryName,
      durationMinutes: Number(
        (cat as unknown as { durationMinutes?: number; estimatedMinutes?: number }).durationMinutes ||
          erpStore.appointmentSettings.slotDurationMinutes ||
          15
      ),
    });
    res.setHeader('Cache-Control', 'no-store');
    return ok(res, defaultDoc);
  });

  app.put('/api/service-configs/:serviceId', requireAuth, async (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    if (actor.role !== 'ADMIN' && !securityStore.isMasterAdminUser(actor)) {
      return fail(res, 'Forbidden: Only Admin can modify live service configurations.', 403);
    }

    const serviceId = sanitizeText(String(req.params.serviceId || '')).trim();
    const validation = validateServiceConfigUpdatePayload(serviceId, req.body);
    if (!validation.ok || !validation.doc) {
      return fail(res, validation.error || 'Invalid service config payload.', 422);
    }

    const nowIso = new Date().toISOString();
    let savedDoc: UniversalServiceConfigDoc | null = null;

    await annapurnaStore.runAtomic(async () => {
      const db = getDb();
      const existingMem =
        annapurnaStore.getAllServiceConfigs()[serviceId] ||
        normalizeUniversalServiceConfig(serviceId, null, { name: validation.doc!.name });

      if (db && typeof db.runTransaction === 'function') {
        let serverTimestampValue: unknown = nowIso;
        try {
          const fsMod = await import('firebase-admin/firestore');
          if (fsMod?.FieldValue?.serverTimestamp) {
            serverTimestampValue = fsMod.FieldValue.serverTimestamp();
          }
        } catch {
          serverTimestampValue = nowIso;
        }

        const configRef = db.collection(SERVICE_CONFIGS_COLLECTION).doc(serviceId);
        await db.runTransaction(async (tx) => {
          const existingSnap = await tx.get(configRef);
          const beforeDoc = existingSnap.exists
            ? normalizeUniversalServiceConfig(serviceId, existingSnap.data(), existingMem)
            : existingMem;
          const nextVersion = Math.max(1, Math.trunc(Number(beforeDoc.version || 0))) + 1;
          const afterDoc: UniversalServiceConfigDoc = {
            ...validation.doc!,
            version: nextVersion,
            updatedAt: nowIso,
            updatedBy: actor.userId,
          };
          const auditId = `SVC-V${nextVersion}-${Date.now()}`;
          const auditRef = configRef.collection('auditLogs').doc(auditId);
          tx.set(configRef, {
            ...stripUndefinedDeep(afterDoc),
            updatedAt: serverTimestampValue,
          });
          tx.set(auditRef, {
            auditId,
            who: actor.userId,
            actorRole: actor.role,
            action: 'SERVICE_CONFIG_UPDATED',
            version: nextVersion,
            before: stripUndefinedDeep(beforeDoc),
            after: stripUndefinedDeep(afterDoc),
            createdAt: serverTimestampValue,
          });
          savedDoc = afterDoc;
        });

        if (savedDoc) {
          const committed = savedDoc as UniversalServiceConfigDoc;
          annapurnaStore.setServiceConfigDoc(committed);
          if (committed.id === ANNAPURNA_SERVICE_CONFIG_ID) {
            annapurnaStore.serviceConfig = normalizeAnnapurnaServiceConfig(committed);
          }
        }
      } else {
        const beforeDoc = structuredClone(existingMem);
        const nextVersion = Math.max(1, Math.trunc(Number(beforeDoc.version || 0))) + 1;
        const afterDoc: UniversalServiceConfigDoc = {
          ...validation.doc!,
          version: nextVersion,
          updatedAt: nowIso,
          updatedBy: actor.userId,
        };
        annapurnaStore.setServiceConfigDoc(afterDoc);
        annapurnaStore.appendAuditLog({
          auditId: `SVC-V${nextVersion}-${Date.now()}`,
          timestamp: nowIso,
          actorUserId: actor.userId,
          actorRole: actor.role,
          action: 'BUNDLE_CONFIG_UPDATED',
          beforeValues: beforeDoc as unknown as Record<string, unknown>,
          afterValues: afterDoc as unknown as Record<string, unknown>,
          note: `Admin ${actor.userId} updated ${afterDoc.name} to v${nextVersion} (${afterDoc.durationMinutes} min)`,
        });
        savedDoc = afterDoc;
      }
    });

    onPersistRuntime?.();
    const out = savedDoc as unknown as UniversalServiceConfigDoc;
    return ok(res, out, `Service config synced (v${out.version}, ${out.durationMinutes} min).`);
  });

  // =========================================================================
  // 2. LIVE DAILY SLOTS GRID & CONSECUTIVE WINDOW DISCOVERY
  // =========================================================================
  const handleGetDailySlots = async (req: Request, res: Response) => {
    const dateStr = sanitizeText(String(req.params.date || '')).trim();
    if (!isValidIsoDate(dateStr)) {
      return fail(res, 'Valid date (YYYY-MM-DD) is required.', 422);
    }

    const db = getDb();
    let storedDoc: Partial<DailySlotsDoc> | null = null;
    if (db) {
      try {
        const snap = await db.collection(DAILY_SLOTS_COLLECTION).doc(dateStr).get();
        if (snap.exists) storedDoc = snap.data() as Partial<DailySlotsDoc>;
      } catch (err) {
        logSafeFirestoreSyncError(`dailySlots/${dateStr} read`, err);
      }
    }

    const doc = buildBaseDailySlotsDoc(dateStr, storedDoc);
    const requiredSlots = Math.max(1, Math.min(25, Math.trunc(Number(req.query.requiredSlots || 1))));
    const totalDurationMinutes = req.query.totalDurationMinutes
      ? Math.max(1, Math.round(Number(req.query.totalDurationMinutes)))
      : undefined;
    const consecutiveWindows = filterConsecutiveAvailableWindows({
      slots: doc.slots,
      requiredSlots,
      totalDurationMinutes,
    });

    res.setHeader('Cache-Control', 'no-store');
    return ok(res, {
      ...doc,
      requiredSlots,
      consecutiveWindows,
    });
  };

  app.get('/api/public/daily-slots/:date', handleGetDailySlots);
  app.get('/api/daily-slots/:date', requireAuth, handleGetDailySlots);

  // =========================================================================
  // 3. ATOMIC FAMILY MULTI-SLOT BOOKING & LINKED PARENT/MEMBER IDs
  // =========================================================================
  const handleFamilyBooking = async (
    req: AuthedRequest,
    res: Response,
    bookingSource: 'Public Online Booking' | 'Admin Created Booking'
  ) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const actor = req.authUser;
    const appointmentDate = sanitizeText(String(body.appointmentDate || '')).trim();
    if (!isValidIsoDate(appointmentDate)) {
      return fail(res, 'Valid appointmentDate (YYYY-MM-DD) is required.', 422);
    }
    const requestedStart = normalizeTimeTo24h(String(body.slotStartTime || ''));
    if (!requestedStart) {
      return fail(res, 'Valid slotStartTime (HH:mm or 12h AM/PM) is required.', 422);
    }
    const customerName = sanitizeText(String(body.customerName || '')).trim().slice(0, 120);
    if (customerName.length < 2) {
      return fail(res, 'Primary applicant name must be at least 2 characters.', 422);
    }
    const mobile = String(body.mobile || '').replace(/\D/g, '').slice(-10);
    if (!/^[6-9]\d{9}$/.test(mobile)) {
      return fail(res, 'Valid 10-digit Indian mobile number is required.', 422);
    }

    const rawServiceIds = Array.isArray(body.serviceIds)
      ? body.serviceIds.map((s) => sanitizeText(String(s || '')).trim()).filter(Boolean)
      : body.serviceId
        ? [sanitizeText(String(body.serviceId)).trim()]
        : [];
    const primaryServiceIds = Array.from(new Set(rawServiceIds));
    if (primaryServiceIds.length === 0) {
      return fail(res, 'At least one service must be selected.', 422);
    }

    const familyMode: FamilyBookingMode =
      body.familyMode === 'FAMILY' ||
      (Array.isArray(body.familyMembers) && body.familyMembers.length > 1)
        ? 'FAMILY'
        : 'SELF_ONLY';

    const rawMembers = Array.isArray(body.familyMembers)
      ? (body.familyMembers as FamilyMemberInput[])
      : [];

    const selectedOptionalBundleKeys = Array.isArray(body.selectedOptionalBundleKeys)
      ? body.selectedOptionalBundleKeys
          .map((k) => String(k || '').trim().toLowerCase())
          .filter(Boolean)
      : undefined;

    const nowIso = new Date().toISOString();
    const db = getDb();

    let createdRecord: AppointmentRecord | null = null;
    let rejection: { status: number; message: string; code: string; extra?: Record<string, unknown> } | null = null;

    await erpStore.runAppointmentAtomic(async () => {
      await annapurnaStore.runAtomic(async () => {
        const execBooking = async (
          liveConfigs: Record<string, UniversalServiceConfigDoc>,
          storedDailyDoc: Partial<DailySlotsDoc> | null,
          allocateParentCaseId: () => Promise<string>,
          commitDailySlots?: (nextDoc: DailySlotsDoc, apptRecord: AppointmentRecord) => void
        ) => {
          const plan = computeFamilyBookingPlan({
            familyMode,
            primaryApplicantName: customerName,
            primaryMobile: mobile,
            members: rawMembers,
            primaryServiceIds,
            primarySelectedOptionalBundleKeys: selectedOptionalBundleKeys,
            servicesCatalog: erpStore.services,
            serviceConfigs: liveConfigs,
            fallbackDurationMinutes: Number(erpStore.appointmentSettings.slotDurationMinutes || 15),
          });

          // Guard against tampered client totals or stale config versions
          const guard = validateFamilyBookingPlanAgainstClient({
            expected: plan,
            clientTotalDurationMinutes: body.totalDurationMinutes,
            clientTotalSubServiceTasks: body.totalSubServiceTasks,
            clientRequiredSlots: body.requiredSlots,
            clientServiceConfigVersions: body.serviceConfigVersions,
          });
          if (!guard.ok) {
            rejection = {
              status: 422,
              code: 'SERVICE_CONFIG_MISMATCH',
              message: guard.errors.join(' '),
              extra: {
                errors: guard.errors,
                expected: {
                  requiredSlots: plan.requiredSlots,
                  totalSubServiceTasks: plan.totalSubServiceTasks,
                  totalDurationMinutes: plan.totalDurationMinutes,
                  serviceConfigVersions: plan.serviceConfigVersions,
                },
              },
            };
            return;
          }

          // Strict consecutive sub-slot check on dailySlots/{YYYY-MM-DD}
          const dailyDoc = buildBaseDailySlotsDoc(appointmentDate, storedDailyDoc);
          const availableWindows = filterConsecutiveAvailableWindows({
            slots: dailyDoc.slots,
            requiredSlots: plan.requiredSlots,
            totalDurationMinutes: plan.totalDurationMinutes,
          });
          const matchedWindow = availableWindows.find((w) => w.slotStartTime === requestedStart);
          if (!matchedWindow) {
            rejection = {
              status: 409,
              code: 'CONSECUTIVE_SLOTS_UNAVAILABLE',
              message: `Need ${plan.requiredSlots} consecutive free sub-slots starting at ${formatTime12h(requestedStart)}. Please pick an available window.`,
              extra: {
                requiredSlots: plan.requiredSlots,
                availableWindows: availableWindows.slice(0, 12),
              },
            };
            return;
          }

          // Allocate sequential FY parentCaseId + subCaseIds (-M1, -M2, ...)
          const parentCaseId = await allocateParentCaseId();
          const subCaseIds = buildSequentialSubCaseIds(parentCaseId, plan.familyMemberCount);

          const linkedSlots = matchedWindow.linkedSubSlots;
          const bookedSlotKeys = new Set(linkedSlots.map((s) => s.slotStartTime));
          const updatedMembers = plan.members.map((m, idx) => {
            const subSlot = linkedSlots[idx];
            return {
              ...m,
              subCaseId: subCaseIds[idx],
              slotStartTime: subSlot?.slotStartTime,
              slotEndTime: subSlot?.slotEndTime,
              slotLabel: subSlot?.label,
            };
          });

          const primarySvc =
            erpStore.services.find((s) => s.serviceId === primaryServiceIds[0]) || {
              serviceId: primaryServiceIds[0],
              serviceCode: primaryServiceIds[0],
              name: liveConfigs[primaryServiceIds[0]]?.name || primaryServiceIds[0],
              categoryName: liveConfigs[primaryServiceIds[0]]?.category || 'General Services',
              customerCharge: 0,
              totalCustomerCharge: 0,
            };

          const tokenAlloc = erpStore.allocateNextDailyToken(appointmentDate);
          const trackingToken = generateToken(18);
          const financialYear = phase03Store.docSequence.getCurrentFinancialYear();
          const hasAnnapurna = primaryServiceIds.some((sid) => {
            const s = erpStore.services.find((x) => x.serviceId === sid);
            return isAnnapurnaServiceCandidate(s || { serviceId: sid });
          });
          const annapurnaCfg = liveConfigs[ANNAPURNA_SERVICE_CONFIG_ID];
          const familyAnnapurnaBundle =
            hasAnnapurna && annapurnaCfg
              ? computeAnnapurnaBundleTotals({
                  config: normalizeAnnapurnaServiceConfig({
                    id: ANNAPURNA_SERVICE_CONFIG_ID,
                    name: annapurnaCfg.name,
                    version: annapurnaCfg.version,
                    updatedAt: annapurnaCfg.updatedAt,
                    updatedBy: annapurnaCfg.updatedBy,
                    bundledServices: annapurnaCfg.bundledServices || [],
                  }),
                  familyMemberCount: plan.familyMemberCount,
                  selectedOptionalKeys: selectedOptionalBundleKeys,
                  baseSlotMinutes: Number(erpStore.appointmentSettings.slotDurationMinutes || 15),
                })
              : null;
          const familyFeeBreakdown = computeBookingFeeBreakdown({
            items: primaryServiceIds.map((sid) => {
              const s = erpStore.services.find((x) => x.serviceId === sid);
              return {
                serviceId: sid,
                serviceCode: s?.serviceCode,
                name: s?.name || liveConfigs[sid]?.name || sid,
                unitServiceFee: Number(s?.totalCustomerCharge ?? s?.customerCharge ?? 0),
                isAnnapurna: isAnnapurnaServiceCandidate(s || { serviceId: sid }),
              };
            }),
            annapurnaBundle: familyAnnapurnaBundle,
            multiplyAllServicesByMembers: plan.familyMemberCount,
          });
          const serviceFee = familyFeeBreakdown.serviceFee;
          const bundleFee = familyFeeBreakdown.bundleFee;
          const totalFee = familyFeeBreakdown.totalFee;

          const apptRecord: AppointmentRecord = {
            id: erpStore.nextNumericId('appointment'),
            appointmentId: parentCaseId,
            parentCaseId,
            subCaseIds,
            familyMode: plan.familyMode,
            familyMemberCount: plan.familyMemberCount,
            familyMembers: updatedMembers,
            requiredSlots: plan.requiredSlots,
            totalSubServiceTasks: plan.totalSubServiceTasks,
            serviceConfigVersions: plan.serviceConfigVersions,
            financialYear,
            tokenNumber: tokenAlloc.tokenNumber,
            tokenSequence: tokenAlloc.tokenSequence,
            bookingSource,
            confirmationMode: erpStore.appointmentSettings.confirmationMode,
            status: 'Confirmed',
            serviceId: primarySvc.serviceId,
            serviceCode: primarySvc.serviceCode,
            serviceName: primarySvc.name,
            categoryName: primarySvc.categoryName,
            estimatedCharge: totalFee,
            serviceFee,
            bundleFee,
            totalFee,
            totalServices: primaryServiceIds.length,
            appointmentDate,
            slotStartTime: matchedWindow.slotStartTime,
            slotEndTime: matchedWindow.slotEndTime,
            slotStartTimeDisplay: matchedWindow.startTimeDisplay,
            slotEndTimeDisplay: matchedWindow.endTimeDisplay,
            slotLabelDisplay: matchedWindow.windowLabel,
            slotDurationMinutes: plan.totalDurationMinutes,
            totalDurationMinutes: plan.totalDurationMinutes,
            totalMinutes: plan.totalDurationMinutes,
            totalCapacityUnits: plan.requiredSlots,
            totalSlots: plan.requiredSlots,
            totalTasks: plan.totalSubServiceTasks,
            reservedSlots: linkedSlots.map((s) => s.slotStartTime),
            appliedMinutesPerPerson: plan.appliedMinutesPerPerson,
            configVersion:
              hasAnnapurna && annapurnaCfg
                ? annapurnaCfg.version
                : Object.values(plan.serviceConfigVersions)[0] ?? 1,
            ...(hasAnnapurna && familyAnnapurnaBundle
              ? {
                  appliedServices: familyAnnapurnaBundle.appliedServices,
                }
              : {}),
            customerName,
            fatherOrHusbandName: body.fatherOrHusbandName
              ? sanitizeText(String(body.fatherOrHusbandName)).trim().slice(0, 120)
              : undefined,
            mobile,
            remarks: body.remarks ? sanitizeText(String(body.remarks)).trim().slice(0, 300) : undefined,
            otpVerified: bookingSource === 'Admin Created Booking',
            trackingTokenHash: sha256(trackingToken),
            qrPayload: buildAppointmentQrUrl({
              appUrl: resolveConfiguredAppBaseUrl(),
              appointmentId: parentCaseId,
            }),
            auditHistory: [
              {
                at: nowIso,
                actorUserId: actor?.userId || 'PUBLIC_PORTAL',
                actorRole: actor?.role || 'PUBLIC',
                action: 'BOOKED',
                newValue: `${parentCaseId} · ${plan.familyMemberCount} member(s) · ${matchedWindow.windowLabel}`,
                notes: `${plan.requiredSlots} linked consecutive sub-slot(s), ${plan.totalSubServiceTasks} task(s), ${plan.totalDurationMinutes} min`,
              },
            ],
            createdBy: actor?.userId || 'PUBLIC_PORTAL',
            createdAt: nowIso,
            updatedAt: nowIso,
          };

          // Mark all N consecutive sub-slots as isBooked: true with parentCaseId & subCaseId
          const nextSlots = dailyDoc.slots.map((slot) => {
            if (!bookedSlotKeys.has(slot.slotStartTime)) return slot;
            const mIdx = linkedSlots.findIndex((ls) => ls.slotStartTime === slot.slotStartTime);
            return {
              ...slot,
              isBooked: true,
              status: 'BOOKED' as const,
              parentCaseId,
              subCaseId: subCaseIds[mIdx] || `${parentCaseId}-M${mIdx + 1}`,
              memberIndex: mIdx + 1,
              appointmentId: parentCaseId,
              serviceId: primarySvc.serviceId,
              bookedAt: nowIso,
            };
          });

          const nextDailyDoc: DailySlotsDoc = {
            ...dailyDoc,
            updatedAt: nowIso,
            slots: nextSlots,
          };

          if (commitDailySlots) {
            commitDailySlots(nextDailyDoc, apptRecord);
          }

          createdRecord = apptRecord;
        };

        // Universal Reference System prefix: AN for Annapurna Yojana, AT for regular appointments
        const hasAnnapurnaInRequest =
          primaryServiceIds.some((sid) => {
            const cat = erpStore.services.find((s) => s.serviceId === sid);
            return isAnnapurnaServiceCandidate(cat || { serviceId: sid });
          }) ||
          rawMembers.some((m) =>
            (m.serviceIds || []).some((sid) => {
              const cat = erpStore.services.find((s) => s.serviceId === sid);
              return isAnnapurnaServiceCandidate(cat || { serviceId: sid });
            })
          );
        const parentRefPrefix = resolveParentCaseRefPrefix(hasAnnapurnaInRequest);
        const parentRefRecordType =
          parentRefPrefix === 'AN' ? 'ANNAPURNA_CASE' : 'APPOINTMENT';

        if (db && typeof db.runTransaction === 'function') {
          await db.runTransaction(async (tx) => {
            // 1. Read live dailySlots/{YYYY-MM-DD}
            const dailyRef = db.collection(DAILY_SLOTS_COLLECTION).doc(appointmentDate);
            const dailySnap = await tx.get(dailyRef);
            const storedDaily = dailySnap.exists
              ? (dailySnap.data() as Partial<DailySlotsDoc>)
              : null;

            // 2. Read live serviceConfigs/{serviceId}
            const liveConfigs = annapurnaStore.getAllServiceConfigs();
            const cfgIdsToRead = new Set<string>(primaryServiceIds);
            for (const sid of primaryServiceIds) {
              const cat = erpStore.services.find((s) => s.serviceId === sid);
              if (isAnnapurnaServiceCandidate(cat || { serviceId: sid })) {
                cfgIdsToRead.add(ANNAPURNA_SERVICE_CONFIG_ID);
              }
            }
            for (const m of rawMembers) {
              for (const sid of m.serviceIds || []) {
                cfgIdsToRead.add(sid);
              }
            }
            for (const cfgId of cfgIdsToRead) {
              const ref = db.collection(SERVICE_CONFIGS_COLLECTION).doc(cfgId);
              const snap = await tx.get(ref);
              if (snap.exists) {
                liveConfigs[cfgId] = normalizeUniversalServiceConfig(cfgId, snap.data());
              }
            }

            // 3. Read canonical Universal Reference counter: ref_counters/{AT|AN} (fail-closed)
            const counterRef = db.collection(REF_COUNTERS_COLLECTION).doc(parentRefPrefix);
            const counterSnap = await tx.get(counterRef);
            const rawLastSerial = counterSnap.exists
              ? (counterSnap.data() as { lastSerial?: unknown })?.lastSerial
              : undefined;
            let currentSerial = 0n;
            if (rawLastSerial !== undefined && rawLastSerial !== null) {
              const serialStr =
                typeof rawLastSerial === 'bigint'
                  ? rawLastSerial.toString()
                  : String(rawLastSerial).trim();
              if (!/^\d+$/.test(serialStr)) {
                throw new FirestorePersistenceError(
                  `Corrupt universal reference counter for prefix "${parentRefPrefix}". Allocation aborted.`,
                  500,
                  'REFERENCE_COUNTER_CORRUPT'
                );
              }
              currentSerial = BigInt(serialStr);
            }
            let nextSerialAllocated = currentSerial;
            let allocatedParentRef = '';

            await execBooking(
              liveConfigs,
              storedDaily,
              async () => {
                nextSerialAllocated = currentSerial + 1n;
                allocatedParentRef = formatParentCaseId(nextSerialAllocated, parentRefPrefix);
                return allocatedParentRef;
              },
              (nextDailyDoc, apptRecord) => {
                const istParts = getAsiaKolkataTimestampParts(new Date(nowIso));
                tx.set(
                  counterRef,
                  stripUndefinedDeep({
                    prefix: parentRefPrefix,
                    recordType: parentRefRecordType,
                    lastSerial: nextSerialAllocated.toString(),
                    lastReferenceNo: allocatedParentRef,
                    gapless: false,
                    updatedAtIst: istParts.isoIst,
                    updatedAt: nowIso,
                    ...(actor?.userId ? { actorUserId: actor.userId } : {}),
                  }) as unknown as Record<string, unknown>
                );
                tx.set(
                  dailyRef,
                  stripUndefinedDeep(nextDailyDoc) as unknown as Record<string, unknown>
                );
                tx.set(
                  db.collection('appointments').doc(apptRecord.appointmentId),
                  stripUndefinedDeep(apptRecord) as unknown as Record<string, unknown>
                );
              }
            );
          });
        } else {
          const liveConfigs = await loadAllLiveServiceConfigs();
          await execBooking(liveConfigs, null, async () =>
            annapurnaStore.nextParentCaseId(parentRefPrefix)
          );
        }
      });
    });

    if (rejection) {
      const rej = rejection as { status: number; message: string; code: string; extra?: Record<string, unknown> };
      return fail(res, rej.message, rej.status, rej.code, rej.extra);
    }

    if (!createdRecord) {
      return fail(res, 'Failed to confirm family multi-slot booking.', 500);
    }

    const committedAppt = createdRecord as AppointmentRecord;
    erpStore.appointments.unshift(committedAppt);
    onPersistRuntime?.();

    const slip = {
      ...committedAppt,
      slotRangeIst: `${formatSlotRange12h(committedAppt.slotStartTime, committedAppt.slotEndTime)} IST`,
      companyName: phase03Store.companyProfile.companyName || 'MUN COMPUTER',
    };

    return ok(
      res,
      { appointment: committedAppt, slip },
      `Booking ${committedAppt.parentCaseId} confirmed with ${committedAppt.requiredSlots} linked consecutive sub-slot(s).`,
      201
    );
  };

  app.post('/api/public/appointments/family-book', async (req: AuthedRequest, res) => {
    await handleFamilyBooking(req, res, 'Public Online Booking');
  });

  app.post('/api/appointments/family-book', requireAuth, async (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    if (actor.role === 'AUDITOR') {
      return fail(res, 'Forbidden: Auditors cannot create bookings.', 403);
    }
    await handleFamilyBooking(req, res, 'Admin Created Booking');
  });
}
