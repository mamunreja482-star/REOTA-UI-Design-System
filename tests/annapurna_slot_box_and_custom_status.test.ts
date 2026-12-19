import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import path from 'node:path';
import test from 'node:test';
import { AnnapurnaCalendarEngine } from '../server/annapurnaCalendar.js';
import { AnnapurnaStore } from '../server/annapurnaStore.js';
import { createApp } from '../server/app.js';
import { CscStore } from '../server/cscStore.js';
import { ErpStore } from '../server/erpStore.js';
import { FinanceStore } from '../server/finance/financeStore.js';
import { Phase03Store } from '../server/phase03Store.js';
import { Phase08Store } from '../server/phase08/phase08Store.js';
import { QaStore } from '../server/phase09/qaStore.js';
import { ReportStore } from '../server/reports/reportStore.js';
import { SecurityStore } from '../server/securityStore.js';
import { createTestUser, performFourLayerLogin } from './testAuthHelper.js';

async function apiJson(
  baseUrl: string,
  method: string,
  route: string,
  body?: unknown,
  cookies: Record<string, string> = {}
): Promise<{ status: number; body: any }> {
  const cookieHeader = Object.entries(cookies)
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join('; ');
  const res = await fetch(`${baseUrl}${route}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(cookieHeader ? { Cookie: cookieHeader } : {}),
      ...(cookies.mun_csrf ? { 'X-CSRF-Token': cookies.mun_csrf } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let parsed: any = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    // non-json
  }
  return { status: res.status, body: parsed };
}

function buildTestEnvironment() {
  const securityStore = new SecurityStore();
  const phase03Store = new Phase03Store();
  const erpStore = new ErpStore(securityStore, phase03Store);
  const financeStore = new FinanceStore(securityStore, phase03Store, erpStore);
  const reportStore = new ReportStore();
  const cscStore = new CscStore();
  const annapurnaStore = new AnnapurnaStore();
  const phase08Store = new Phase08Store(
    securityStore,
    phase03Store,
    erpStore,
    financeStore,
    reportStore
  );
  const qaStore = new QaStore();
  const app = createApp(securityStore, {
    phase03Store,
    erpStore,
    financeStore,
    reportStore,
    cscStore,
    annapurnaStore,
    phase08Store,
    qaStore,
    enableRateLimit: false,
    enableReportScheduler: false,
    enableBackupScheduler: false,
  });
  const server = http.createServer(app);
  return { server, securityStore, phase03Store, erpStore, annapurnaStore };
}

async function createCustomer(
  baseUrl: string,
  cookies: Record<string, string>,
  overrides: { fullName: string; mobile: string }
): Promise<string> {
  const res = await apiJson(
    baseUrl,
    'POST',
    '/api/erp/customers',
    {
      fullName: overrides.fullName,
      fatherOrHusbandName: 'Test Guardian',
      mobile: overrides.mobile,
      village: 'Domkal',
      postOffice: 'Domkal',
      policeStation: 'Domkal',
      district: 'Murshidabad',
      pinCode: '742406',
      smsConsent: true,
      whatsappConsent: false,
    },
    cookies
  );
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.data.customerId;
}

test('POST /api/annapurna/settings/statuses validates, deduplicates, strips privileged flags for non-Admin, audits, and unlocks status for case creation', async () => {
  const env = buildTestEnvironment();
  await new Promise<void>((resolve) => env.server.listen(0, '127.0.0.1', resolve));
  const { port } = env.server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const admin = await performFourLayerLogin(
      baseUrl,
      env.securityStore,
      'MC2627110001',
      process.env.ADMIN_DEFAULT_PASSWORD || '8101352105'
    );
    const staffAcc = await createTestUser(baseUrl, admin.cookies, {
      role: 'STAFF',
      fullName: 'Status Operator',
      password: 'StaffStatusUser#2026',
    });
    const staff = await performFourLayerLogin(
      baseUrl,
      env.securityStore,
      staffAcc.userId,
      'StaffStatusUser#2026'
    );

    // Empty / too short rejected
    const emptyRes = await apiJson(
      baseUrl,
      'POST',
      '/api/annapurna/settings/statuses',
      { label: '   ' },
      staff.cookies
    );
    assert.equal(emptyRes.status, 422);

    const shortRes = await apiJson(
      baseUrl,
      'POST',
      '/api/annapurna/settings/statuses',
      { label: 'X' },
      staff.cookies
    );
    assert.equal(shortRes.status, 422);

    // Case-insensitive duplicate against default status rejected
    const dupDefaultRes = await apiJson(
      baseUrl,
      'POST',
      '/api/annapurna/settings/statuses',
      { label: '  new   application  ' },
      staff.cookies
    );
    assert.equal(dupDefaultRes.status, 409);
    assert.equal(dupDefaultRes.body.data.code, 'DUPLICATE_STATUS');

    // Non-Admin adding custom status: trimmed, normalized spaces, privileged flags forced false
    const addRes = await apiJson(
      baseUrl,
      'POST',
      '/api/annapurna/settings/statuses',
      {
        label: '  Field   Enquiry Pending  ',
        requiresApprovalPermission: true,
        requiresConfirmation: true,
      },
      staff.cookies
    );
    assert.equal(addRes.status, 201, JSON.stringify(addRes.body));
    assert.equal(addRes.body.data.status.label, 'Field Enquiry Pending');
    assert.equal(addRes.body.data.status.code, 'FIELD_ENQUIRY_PENDING');
    assert.equal(addRes.body.data.status.requiresApprovalPermission, false);
    assert.equal(addRes.body.data.status.requiresConfirmation, false);
    assert.equal(addRes.body.data.status.isDefault, false);
    assert.equal(addRes.body.data.status.active, true);
    assert.ok(
      addRes.body.data.statuses.some((s: any) => s.label === 'Field Enquiry Pending'),
      'Returned statuses list must contain newly added custom status'
    );

    // Duplicate against newly added custom status rejected (case-insensitive)
    const dupCustomRes = await apiJson(
      baseUrl,
      'POST',
      '/api/annapurna/settings/statuses',
      { label: 'field enquiry pending' },
      admin.cookies
    );
    assert.equal(dupCustomRes.status, 409);

    // Non-ASCII label still generates a valid unique code
    const bnRes = await apiJson(
      baseUrl,
      'POST',
      '/api/annapurna/settings/statuses',
      { label: 'তদন্ত চলমান' },
      admin.cookies
    );
    assert.equal(bnRes.status, 201, JSON.stringify(bnRes.body));
    assert.ok(bnRes.body.data.status.code.startsWith('CUSTOM_'));

    // Audit log appended
    const statusAudit = env.annapurnaStore.auditLogs.find(
      (a) => a.action === 'STATUS_ADDED' && String(a.note || '').includes('Field Enquiry Pending')
    );
    assert.ok(statusAudit, 'STATUS_ADDED audit log entry must be recorded');

    // Newly added status persists in settings GET and is accepted by POST /api/annapurna/cases
    const settingsRes = await apiJson(baseUrl, 'GET', '/api/annapurna/settings', undefined, staff.cookies);
    assert.equal(settingsRes.status, 200);
    assert.ok(
      settingsRes.body.data.settings.statuses.some((s: any) => s.label === 'Field Enquiry Pending')
    );

    const customerId = await createCustomer(baseUrl, staff.cookies, {
      fullName: 'Sita Devi',
      mobile: '9830099112',
    });
    const caseRes = await apiJson(
      baseUrl,
      'POST',
      '/api/annapurna/cases',
      {
        caseFormMode: 'CASE_MANAGEMENT',
        customerId,
        beneficiaryName: 'Sita Devi',
        mobile: '9830099112',
        rationCardCategory: 'PHH',
        status: 'Field Enquiry Pending',
      },
      staff.cookies
    );
    assert.equal(caseRes.status, 201, JSON.stringify(caseRes.body));
    assert.equal(caseRes.body.data.status, 'Field Enquiry Pending');

    // PATCH /api/annapurna/settings/statuses also blocks case-insensitive duplicate labels
    const patchDupRes = await apiJson(
      baseUrl,
      'PATCH',
      '/api/annapurna/settings/statuses',
      {
        statuses: [
          { code: 'A', label: 'Alpha Status', displayOrder: 1, active: true },
          { code: 'B', label: 'alpha status', displayOrder: 2, active: true },
        ],
      },
      admin.cookies
    );
    assert.equal(patchDupRes.status, 409);
    assert.equal(patchDupRes.body.data.code, 'DUPLICATE_STATUS');
  } finally {
    await new Promise<void>((resolve) => env.server.close(() => resolve()));
  }
});

test('POST /api/annapurna/cases enforces Admin-only full (1/1) slot override with reason & audit trail', async () => {
  const env = buildTestEnvironment();
  await new Promise<void>((resolve) => env.server.listen(0, '127.0.0.1', resolve));
  const { port } = env.server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const admin = await performFourLayerLogin(
      baseUrl,
      env.securityStore,
      'MC2627110001',
      process.env.ADMIN_DEFAULT_PASSWORD || '8101352105'
    );
    const staffAcc = await createTestUser(baseUrl, admin.cookies, {
      role: 'STAFF',
      fullName: 'Slot Staff',
      password: 'StaffSlotUser#2026',
    });
    const staff = await performFourLayerLogin(
      baseUrl,
      env.securityStore,
      staffAcc.userId,
      'StaffSlotUser#2026'
    );

    const cust1 = await createCustomer(baseUrl, staff.cookies, {
      fullName: 'First Applicant',
      mobile: '9830010001',
    });
    const cust2 = await createCustomer(baseUrl, staff.cookies, {
      fullName: 'Second Applicant',
      mobile: '9830010002',
    });
    const cust3 = await createCustomer(baseUrl, staff.cookies, {
      fullName: 'Third Applicant',
      mobile: '9830010003',
    });

    // Pick a working day within advance window (7 days from today, shifted off Sunday/holiday)
    const previewRes = await apiJson(
      baseUrl,
      'GET',
      '/api/annapurna/follow-ups/preview?intervalDays=7',
      undefined,
      staff.cookies
    );
    assert.equal(previewRes.status, 200, JSON.stringify(previewRes.body));
    const targetDate: string = previewRes.body.data.scheduledDate;

    const slotsRes = await apiJson(
      baseUrl,
      'GET',
      `/api/annapurna/slots?date=${encodeURIComponent(targetDate)}&context=followup`,
      undefined,
      staff.cookies
    );
    assert.equal(slotsRes.status, 200, JSON.stringify(slotsRes.body));
    const firstSlot = slotsRes.body.data.slots.find((s: any) => s.status === 'AVAILABLE');
    assert.ok(firstSlot, 'Expected at least one available slot on target date');

    // First case books the slot (fills 1/1)
    const firstCaseRes = await apiJson(
      baseUrl,
      'POST',
      '/api/annapurna/cases',
      {
        caseFormMode: 'CASE_MANAGEMENT',
        customerId: cust1,
        beneficiaryName: 'First Applicant',
        mobile: '9830010001',
        rationCardCategory: 'PHH',
        nextFollowUpDate: targetDate,
        followUpSlotMode: 'MANUAL',
        followUpSlotStartTime: firstSlot.slotStartTime,
        followUpSlotId: `${targetDate}_${firstSlot.slotStartTime}`,
      },
      staff.cookies
    );
    assert.equal(firstCaseRes.status, 201, JSON.stringify(firstCaseRes.body));
    assert.equal(firstCaseRes.body.data.followUpSlotStatus, 'CONFIRMED');
    assert.equal(firstCaseRes.body.data.followUpSlotTimeRange, firstSlot.label);
    assert.equal(firstCaseRes.body.data.scheduledDate, targetDate);

    // Non-Admin without override flag -> 409 SLOT_UNAVAILABLE
    const staffNoOverride = await apiJson(
      baseUrl,
      'POST',
      '/api/annapurna/cases',
      {
        caseFormMode: 'CASE_MANAGEMENT',
        customerId: cust2,
        beneficiaryName: 'Second Applicant',
        mobile: '9830010002',
        rationCardCategory: 'PHH',
        nextFollowUpDate: targetDate,
        followUpSlotMode: 'MANUAL',
        followUpSlotStartTime: firstSlot.slotStartTime,
        followUpSlotId: `${targetDate}_${firstSlot.slotStartTime}`,
      },
      staff.cookies
    );
    assert.equal(staffNoOverride.status, 409);
    assert.equal(staffNoOverride.body.data.code, 'SLOT_UNAVAILABLE');

    // Non-Admin attempting override flag -> 403 SLOT_CAPACITY_OVERRIDE_FORBIDDEN
    const staffOverrideAttempt = await apiJson(
      baseUrl,
      'POST',
      '/api/annapurna/cases',
      {
        caseFormMode: 'CASE_MANAGEMENT',
        customerId: cust2,
        beneficiaryName: 'Second Applicant',
        mobile: '9830010002',
        rationCardCategory: 'PHH',
        nextFollowUpDate: targetDate,
        followUpSlotMode: 'MANUAL',
        followUpSlotStartTime: firstSlot.slotStartTime,
        followUpSlotId: `${targetDate}_${firstSlot.slotStartTime}`,
        slotCapacityOverride: true,
        slotCapacityOverrideReason: 'Trying to override as staff',
      },
      staff.cookies
    );
    assert.equal(staffOverrideAttempt.status, 403);
    assert.equal(staffOverrideAttempt.body.data.code, 'SLOT_CAPACITY_OVERRIDE_FORBIDDEN');

    // Admin override without reason -> 422
    const adminNoReason = await apiJson(
      baseUrl,
      'POST',
      '/api/annapurna/cases',
      {
        caseFormMode: 'CASE_MANAGEMENT',
        customerId: cust3,
        beneficiaryName: 'Third Applicant',
        mobile: '9830010003',
        rationCardCategory: 'PHH',
        nextFollowUpDate: targetDate,
        followUpSlotMode: 'MANUAL',
        followUpSlotStartTime: firstSlot.slotStartTime,
        followUpSlotId: `${targetDate}_${firstSlot.slotStartTime}`,
        slotCapacityOverride: true,
        slotCapacityOverrideReason: 'no',
      },
      admin.cookies
    );
    assert.equal(adminNoReason.status, 422);

    // Admin override with valid reason -> 201 + audit trail + persisted fields
    const adminOverrideOk = await apiJson(
      baseUrl,
      'POST',
      '/api/annapurna/cases',
      {
        caseFormMode: 'CASE_MANAGEMENT',
        customerId: cust3,
        beneficiaryName: 'Third Applicant',
        mobile: '9830010003',
        rationCardCategory: 'PHH',
        nextFollowUpDate: targetDate,
        followUpSlotMode: 'MANUAL',
        followUpSlotStartTime: firstSlot.slotStartTime,
        followUpSlotId: `${targetDate}_${firstSlot.slotStartTime}`,
        slotCapacityOverride: true,
        slotCapacityOverrideReason: 'Urgent senior citizen hearing',
      },
      admin.cookies
    );
    assert.equal(adminOverrideOk.status, 201, JSON.stringify(adminOverrideOk.body));
    assert.equal(adminOverrideOk.body.data.followUpSlotStatus, 'CONFIRMED');
    assert.equal(adminOverrideOk.body.data.followUpSlotOverrideUsed, true);
    assert.equal(adminOverrideOk.body.data.followUpSlotOverrideReason, 'Urgent senior citizen hearing');
    assert.equal(adminOverrideOk.body.data.followUpSlotTimeRange, firstSlot.label);
    assert.equal(adminOverrideOk.body.data.scheduledDate, targetDate);

    const overrideAudit = env.annapurnaStore.auditLogs.find(
      (a) =>
        a.action === 'SLOT_CAPACITY_OVERRIDE' &&
        a.caseId === adminOverrideOk.body.data.caseId
    );
    assert.ok(overrideAudit, 'SLOT_CAPACITY_OVERRIDE audit log must be recorded');

    // Confirm slot capacity now reflects 2/1 via Calendar Engine
    const afterSlots = AnnapurnaCalendarEngine.buildSlotsForDate({
      dateStr: targetDate,
      schedulerSettings: env.erpStore.appointmentSettings,
      calendar: env.annapurnaStore.settings.calendar,
      existingAppointments: env.erpStore.appointments,
    });
    const updatedSlot = afterSlots.slots.find((s) => s.slotStartTime === firstSlot.slotStartTime);
    assert.ok(updatedSlot && updatedSlot.bookedCount >= 2);
  } finally {
    await new Promise<void>((resolve) => env.server.close(() => resolve()));
  }
});

test('AnnapurnaYojanaPage UI contains visual Slot Box System and inline + Add Application Status flow', () => {
  const pageSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'frontend/pages/csc/AnnapurnaYojanaPage.tsx'),
    'utf8'
  );
  // Visual slot box grid replaces legacy dropdown select
  assert.ok(pageSrc.includes('id="annapurna-followup-slot-grid"'));
  assert.ok(!pageSrc.includes('id="annapurna-followup-slot-select"'));
  assert.ok(pageSrc.includes('Auto-Assign Next Available Slot'));
  assert.ok(pageSrc.includes("'Morning', 'Afternoon', 'Evening'"));
  assert.ok(pageSrc.includes('Admin Override: allow selecting full (1/1) slot'));
  // Inline custom status creation flow on Field 19
  assert.ok(pageSrc.includes('Add Application Status'));
  assert.ok(pageSrc.includes('annapurnaApi.addStatus'));
  assert.ok(pageSrc.includes('New application status name'));
  // Existing presets & working-day adjustment preserved
  assert.ok(pageSrc.includes('[7, 14, 16, 30, 35, 45]'));
  assert.ok(pageSrc.includes('Shifted to next working day:'));
});
