import React, { useEffect, useMemo, useState } from 'react';
import { Eye, EyeOff, FilePlus2, Lock, Plus, Search, ShieldAlert } from 'lucide-react';
import type { LpgCrmConsumerSnapshot, LpgOverviewPayload } from '../../services/lpgApi';
import { lpgApi } from '../../services/lpgApi';
import type { PageKey } from '../../modules/types';
import type {
  LpgBookingStatus,
  LpgCaseRecord,
  LpgCategory,
  LpgConnectionType,
  LpgReminderBasis,
  LpgReminderScope,
} from '../../../shared/lpgTypes';
import { FormField, LPG_FORM_GRID_CLASS, LPG_INPUT_CLASS } from './FormField';
import { LpgOverviewDashboard } from './LpgOverviewDashboard';

export type LpgTabKey =
  | 'overview'
  | 'consumers'
  | 'connections'
  | 'bookings'
  | 'booking-ref'
  | 'deliveries'
  | 'reminders'
  | 'followups'
  | 'services'
  | 'replacement'
  | 'services-products'
  | 'replacements'
  | 'payments'
  | 'cash-register'
  | 'passbook'
  | 'distributors'
  | 'complaints'
  | 'reports'
  | 'settings'
  | 'audit-logs';

export function resolveLpgCustomerName(
  record: { customerName?: string; name?: string; fullName?: string; customer_name?: string; customerId?: string; consumerNumber?: string },
  customerMap: Map<string, LpgCrmConsumerSnapshot>
): string {
  const direct =
    record.customerName ||
    record.fullName ||
    record.name ||
    record.customer_name ||
    '';
  if (typeof direct === 'string' && direct.trim()) return direct.trim();
  if (record.customerId) {
    const matched = customerMap.get(record.customerId) as
      | (LpgCrmConsumerSnapshot & { name?: string; customer_name?: string })
      | undefined;
    const fromMap = matched?.fullName || matched?.name || matched?.customer_name || '';
    if (typeof fromMap === 'string' && fromMap.trim()) return fromMap.trim();
    return `Customer ${record.customerId}`;
  }
  if (record.consumerNumber) return `Consumer ${record.consumerNumber}`;
  return 'Unnamed Customer';
}

interface PanelsAProps {
  tab: LpgTabKey;
  data: LpgOverviewPayload;
  consumers: LpgCrmConsumerSnapshot[];
  customersSource?: 'lpg-api' | 'crm-fallback' | 'cache-fallback' | null;
  loadingCustomers?: boolean;
  onRetryCustomers?: () => Promise<void>;
  canOperate: boolean;
  canManage: boolean;
  onRefresh: (msg?: string) => Promise<void>;
  onError: (msg: string) => void;
  onNavigateTab: (tab: LpgTabKey) => void;
  onNavigateErp: (page: PageKey) => void;
  onSearchConsumers: (q: string) => Promise<void>;
  lpgCases?: LpgCaseRecord[];
  onOpenNewCase?: () => void;
}

export const LpgSubPanelsA: React.FC<PanelsAProps> = ({
  tab,
  data,
  consumers,
  customersSource = null,
  loadingCustomers = false,
  onRetryCustomers,
  canOperate,
  canManage,
  onRefresh,
  onError,
  onNavigateTab,
  onNavigateErp,
  onSearchConsumers,
  lpgCases = [],
  onOpenNewCase,
}) => {
  const [consumerQ, setConsumerQ] = useState('');
  const [selectedCustId, setSelectedCustId] = useState('');
  const [refDrafts, setRefDrafts] = useState<Record<string, string>>({});

  // Connection form
  const [connCustId, setConnCustId] = useState('');
  const [connNo, setConnNo] = useState('');
  const [connLpgId, setConnLpgId] = useState('');
  const [connType, setConnType] = useState<LpgConnectionType>('Domestic 14.2 kg');
  const [connCat, setConnCat] = useState<LpgCategory>('General');
  const [connDistId, setConnDistId] = useState('');
  const [connSv, setConnSv] = useState('');
  const [connAppStatus, setConnAppStatus] = useState<'Registered' | 'Assisted Setup Pending' | 'Not Using App'>('Not Using App');
  const [connAppPassword, setConnAppPassword] = useState('');
  const [showConnAppPassword, setShowConnAppPassword] = useState(false);

  // Booking form
  const [bkConnId, setBkConnId] = useState('');
  const [bkOfficialRef, setBkOfficialRef] = useState('');
  const [bkStatus, setBkStatus] = useState<LpgBookingStatus>('Pending Verification');
  const [bkCylAmt, setBkCylAmt] = useState('0');
  const [bkFeeAmt, setBkFeeAmt] = useState('0');
  const [bkPayMode, setBkPayMode] = useState<'Cash' | 'UPI' | 'Bank Transfer' | 'Due'>('Due');
  const [bkNotes, setBkNotes] = useState('');

  // Reminder rule form
  const activeRule = data.reminderRules[0];
  const [rBasis, setRBasis] = useState<LpgReminderBasis>(activeRule?.basis ?? 'Delivery Date');
  const [rInterval, setRInterval] = useState(String(activeRule?.intervalDays ?? 25));
  const [rAdvance, setRAdvance] = useState(String(activeRule?.advanceDays ?? 3));
  const [rScope, setRScope] = useState<LpgReminderScope>(activeRule?.scope ?? 'All Domestic');
  const [rEffective, setREffective] = useState(new Date().toISOString().slice(0, 10));
  const [rReason, setRReason] = useState('');
  useEffect(() => {
    if (!activeRule) return;
    setRBasis(activeRule.basis);
    setRInterval(String(activeRule.intervalDays));
    setRAdvance(String(activeRule.advanceDays));
    setRScope(activeRule.scope);
  }, [activeRule?.version]);

  // Delivery form
  const [dlBkId, setDlBkId] = useState('');
  const [dlSerialOut, setDlSerialOut] = useState('');
  const [dlSerialIn, setDlSerialIn] = useState('');
  const [dlStaff, setDlStaff] = useState('');

  const customerMap = useMemo(() => new Map(consumers.map((c) => [c.customerId, c])), [consumers]);
  const activeCust = customerMap.get(selectedCustId) ?? consumers[0];
  const pendingRefCount = data.bookings.filter((b) => b.refVerificationStatus === 'Pending Verification').length;
  const dueSoonCount = data.reminders.filter((r) => r.status !== 'Upcoming').length;

  const submitConnection = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const custId = connCustId || consumers[0]?.customerId || '';
      const trimmedAppPassword = connAppStatus === 'Registered' ? connAppPassword.trim() : '';
      await lpgApi.createConnection({
        customerId: custId,
        consumerNumber: connNo,
        lpgId: connLpgId,
        connectionType: connType,
        category: connCat,
        distributorId: connDistId || data.distributors[0]?.distributorId || '',
        svNumber: connSv,
        connectionDate: new Date().toISOString().slice(0, 10),
        kycStatus: 'Pending',
        appRegistrationStatus: connAppStatus,
        appRegistrationNote: trimmedAppPassword
          ? 'Optional IndianOil app password stored encrypted.'
          : 'No password/OTP/MPIN/PIN stored.',
        ...(trimmedAppPassword ? { indianOilAppPassword: trimmedAppPassword } : {}),
      });
      setConnNo('');
      setConnLpgId('');
      setConnSv('');
      setConnAppPassword('');
      setShowConnAppPassword(false);
      await onRefresh('LPG connection saved to database.');
    } catch (err) {
      onError((err as Error).message);
    }
  };

  const submitBooking = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const conn = data.connections.find((c) => c.connectionId === (bkConnId || data.connections[0]?.connectionId));
      if (!conn) throw new Error('Create at least one LPG connection first.');
      await lpgApi.createBooking({
        connectionId: conn.connectionId,
        customerId: conn.customerId,
        cylinderType:
          conn.connectionType === 'Commercial 19 kg'
            ? '19 kg Commercial'
            : conn.connectionType === 'Domestic 5 kg'
            ? '5 kg Domestic'
            : '14.2 kg Domestic',
        bookingDate: new Date().toISOString().slice(0, 10),
        status: bkStatus,
        officialBookingRef: bkOfficialRef,
        cylinderAmount: Number(bkCylAmt) || 0,
        serviceFee: Number(bkFeeAmt) || 0,
        paymentMode: bkPayMode,
        notes: bkNotes,
      });
      setBkOfficialRef('');
      setBkNotes('');
      await onRefresh('LPG booking created with separate Internal ERP Ref.');
    } catch (err) {
      onError((err as Error).message);
    }
  };

  const submitReminderRule = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await lpgApi.saveReminderRule({
        basis: rBasis,
        intervalDays: Number(rInterval) || 25,
        advanceDays: Number(rAdvance) || 3,
        scope: rScope,
        effectiveDate: rEffective,
        reason: rReason,
      });
      setRReason('');
      await onRefresh('Saved new Reminder Rule version.');
    } catch (err) {
      onError((err as Error).message);
    }
  };

  const submitDelivery = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const booking = data.bookings.find((b) => b.bookingId === (dlBkId || data.bookings[0]?.bookingId));
      if (!booking) throw new Error('Select a valid booking first.');
      await lpgApi.saveDelivery({
        bookingId: booking.bookingId,
        connectionId: booking.connectionId,
        deliveryDate: new Date().toISOString().slice(0, 10),
        cylinderSerialOut: dlSerialOut,
        cylinderSerialIn: dlSerialIn,
        deliveryStaff: dlStaff,
        status: 'Delivered',
        receiverNote: 'Recorded from Delivery Management.',
      });
      setDlSerialOut('');
      setDlSerialIn('');
      setDlStaff('');
      await onRefresh('Delivery record saved.');
    } catch (err) {
      onError((err as Error).message);
    }
  };

  return (
    <>
      {tab === 'overview' && (
        <LpgOverviewDashboard
          data={data}
          consumers={consumers}
          lpgCases={lpgCases}
          canOperate={canOperate}
          onNavigateTab={onNavigateTab}
          onOpenNewCase={onOpenNewCase}
        />
      )}

      {tab === 'consumers' && (
        <div className="space-y-4">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void onSearchConsumers(consumerQ);
            }}
            className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3 text-xs"
          >
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
              Search Existing Customer Register (CRM)
            </h2>
            <div className={LPG_FORM_GRID_CLASS}>
              <FormField
                label="Search Existing CRM Customer"
                htmlFor="lpg-consumer-search"
                hint="Search by Customer ID, ERP Ref, Name, Mobile, or Village"
                className="md:col-span-2"
              >
                <div className="relative min-w-0">
                  <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="lpg-consumer-search"
                    type="text"
                    value={consumerQ}
                    onChange={(e) => setConsumerQ(e.target.value)}
                    placeholder="e.g. MCC-2026-27-000001, Name, or 10-digit Mobile"
                    className={`${LPG_INPUT_CLASS} pl-9`}
                  />
                </div>
              </FormField>
            </div>
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="submit"
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded bg-slate-800 hover:bg-slate-900 dark:bg-slate-700 dark:hover:bg-slate-600 text-white text-xs font-semibold cursor-pointer whitespace-nowrap"
              >
                <Search className="h-3.5 w-3.5" /> Search CRM
              </button>
              {canOperate && onOpenNewCase && (
                <button
                  type="button"
                  onClick={onOpenNewCase}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded bg-amber-700 hover:bg-amber-800 text-white text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors"
                >
                  <FilePlus2 className="h-3.5 w-3.5" /> New LPG Booking / Case
                </button>
              )}
            </div>
          </form>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg divide-y divide-slate-100 dark:divide-slate-800 max-h-[380px] overflow-y-auto">
              {consumers.length === 0 ? (
                <p className="p-6 text-xs text-slate-500 text-center">No customers found in Existing Customer CRM yet. Register customers in Existing Customer CRM first.</p>
              ) : (
                consumers.map((c) => (
                  <button
                    key={c.customerId}
                    type="button"
                    onClick={() => setSelectedCustId(c.customerId)}
                    className={`w-full text-left px-4 py-3 text-xs cursor-pointer ${activeCust?.customerId === c.customerId ? 'bg-amber-50 dark:bg-amber-950/30' : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'}`}
                  >
                    <p className="font-semibold text-slate-900 dark:text-white">{c.fullName}</p>
                    <p className="font-mono text-slate-500">{c.customerId} · {c.mobile} · {c.village}</p>
                  </button>
                ))
              )}
            </div>
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 text-xs space-y-2">
              {activeCust ? (
                <>
                  <p className="text-slate-500">Read-Only CRM Snapshot</p>
                  <h3 className="text-base font-bold text-slate-900 dark:text-white">{activeCust.fullName}</h3>
                  <p className="font-mono">Customer ID: {activeCust.customerId} · Ref: {activeCust.erpRefNo}</p>
                  <p>Mobile: {activeCust.mobile} · Address: {activeCust.address}, {activeCust.district} {activeCust.pinCode}</p>
                  <p>SMS Consent: <strong>{activeCust.smsConsent ? 'Granted' : 'Missing'}</strong> · WhatsApp Consent: <strong>{activeCust.whatsappConsent ? 'Granted' : 'Missing'}</strong></p>
                </>
              ) : (
                <p className="text-slate-500">Select a CRM customer to view read-only snapshot.</p>
              )}
            </div>
          </div>

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                LPG Booking / Case Snapshots ({lpgCases.length})
              </h3>
              {canOperate && onOpenNewCase && (
                <button
                  type="button"
                  onClick={onOpenNewCase}
                  className="text-xs font-semibold text-amber-700 dark:text-amber-400 hover:underline cursor-pointer"
                >
                  + Create Case
                </button>
              )}
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                  <tr>
                    <th className="px-4 py-2.5">Case ID &amp; Customer</th>
                    <th className="px-4 py-2.5">Beneficiary</th>
                    <th className="px-4 py-2.5">Consumer / Install No</th>
                    <th className="px-4 py-2.5">Portal Ref</th>
                    <th className="px-4 py-2.5">Charges</th>
                    <th className="px-4 py-2.5">Follow-up</th>
                    <th className="px-4 py-2.5">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {lpgCases.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                        No LPG cases recorded yet. Click &ldquo;New LPG Booking / Case&rdquo; to link an existing Customer and create a case.
                      </td>
                    </tr>
                  ) : (
                    lpgCases.map((c) => (
                      <tr key={c.caseId} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="px-4 py-3 font-mono">
                          <div className="font-semibold text-slate-900 dark:text-white">{c.caseId}</div>
                          <div className="text-[11px] text-slate-500">{c.customerId}</div>
                        </td>
                        <td className="px-4 py-3">
                          <div className="font-semibold text-slate-900 dark:text-white">{c.beneficiaryName}</div>
                          <div className="text-[11px] text-slate-500 font-mono">{c.mobile}</div>
                        </td>
                        <td className="px-4 py-3 font-mono tabular-nums">
                          <div className="font-semibold">{c.consumerId}</div>
                          <div className="text-[11px] text-slate-500">Inst: {c.installationNo}</div>
                        </td>
                        <td className="px-4 py-3 font-mono">
                          {c.portalReferences.length > 0 ? (
                            <div className="space-y-0.5">
                              {c.portalReferences.map((pr, idx) => (
                                <div key={`${pr.scope}-${idx}`} className="text-[11px]">
                                  {pr.scope}: {pr.refNo}
                                </div>
                              ))}
                            </div>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td className="px-4 py-3 font-mono tabular-nums">
                          <div>CSC {c.serviceCharge !== null ? `₹${c.serviceCharge}` : '—'}</div>
                          <div className="text-[11px] text-slate-500">
                            Fee {c.govtFee !== null ? `₹${c.govtFee}` : '—'}
                          </div>
                        </td>
                        <td className="px-4 py-3 font-mono tabular-nums">
                          {c.nextFollowUpDate || '—'}
                          {c.followUpSlot && (
                            <div className="text-[11px] text-slate-500 font-sans">{c.followUpSlot}</div>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <div className="font-semibold text-slate-900 dark:text-white">{c.status}</div>
                          <div className="text-[11px] text-amber-700 dark:text-amber-400">
                            {c.syncState === 'synced' ? 'Synced' : 'Local Draft'}
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {tab === 'connections' && (
        <div className="space-y-4">
          {canOperate && (
            <form onSubmit={submitConnection} className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Link LPG Connection to Existing CRM Customer</h2>
                  <p className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                    {loadingCustomers
                      ? 'Loading CRM customers...'
                      : `${consumers.length} CRM customer${consumers.length === 1 ? '' : 's'} loaded`}
                    {customersSource === 'crm-fallback' && ' · Fallback: Customer CRM / Firestore'}
                    {customersSource === 'cache-fallback' && ' · Fallback: Local CRM Cache'}
                  </p>
                </div>
                <span className="text-slate-500 flex items-center gap-1"><ShieldAlert className="h-3.5 w-3.5" /> Optional app password saved only for Registered users (no OTP/MPIN/PIN stored)</span>
              </div>
              {!loadingCustomers && consumers.length === 0 && (
                <div className="rounded-md border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 px-3 py-2.5 flex flex-wrap items-center justify-between gap-2 text-amber-900 dark:text-amber-200">
                  <span>
                    No CRM customers loaded yet. Retry loading from Customer CRM/Firestore or register customers first.
                  </span>
                  <div className="flex items-center gap-2">
                    {onRetryCustomers && (
                      <button
                        type="button"
                        onClick={() => void onRetryCustomers()}
                        className="px-2.5 py-1 rounded bg-amber-900 text-white dark:bg-amber-600 font-semibold cursor-pointer"
                      >
                        Retry Load Customers
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onNavigateErp('customers')}
                      className="underline font-semibold cursor-pointer"
                    >
                      Open CRM
                    </button>
                  </div>
                </div>
              )}
              <div className={LPG_FORM_GRID_CLASS}>
                <FormField label="Select Existing CRM Customer" htmlFor="conn-cust-id" required>
                  <select
                    id="conn-cust-id"
                    value={connCustId || consumers[0]?.customerId || ''}
                    onChange={(e) => setConnCustId(e.target.value)}
                    className={LPG_INPUT_CLASS}
                  >
                    <option value="">Select CRM customer...</option>
                    {consumers.map((c) => (
                      <option key={c.customerId} value={c.customerId}>
                        {c.fullName} ({c.customerId})
                      </option>
                    ))}
                  </select>
                </FormField>
                <FormField label="Consumer Number" htmlFor="conn-no" required>
                  <input
                    id="conn-no"
                    value={connNo}
                    onChange={(e) => setConnNo(e.target.value)}
                    placeholder="Enter consumer number"
                    className={`${LPG_INPUT_CLASS} font-mono`}
                  />
                </FormField>
                <FormField label="17-Digit LPG ID" htmlFor="conn-lpg-id" hint="Optional">
                  <input
                    id="conn-lpg-id"
                    value={connLpgId}
                    onChange={(e) => setConnLpgId(e.target.value)}
                    placeholder="17-digit LPG ID"
                    className={`${LPG_INPUT_CLASS} font-mono`}
                  />
                </FormField>
                <FormField label="SV Number" htmlFor="conn-sv" hint="Optional">
                  <input
                    id="conn-sv"
                    value={connSv}
                    onChange={(e) => setConnSv(e.target.value)}
                    placeholder="Subscription Voucher number"
                    className={`${LPG_INPUT_CLASS} font-mono`}
                  />
                </FormField>
                <FormField label="Connection Type" htmlFor="conn-type" required>
                  <select
                    id="conn-type"
                    value={connType}
                    onChange={(e) => setConnType(e.target.value as LpgConnectionType)}
                    className={LPG_INPUT_CLASS}
                  >
                    <option>Domestic 14.2 kg</option>
                    <option>Domestic 5 kg</option>
                    <option>Commercial 19 kg</option>
                  </select>
                </FormField>
                <FormField label="Category" htmlFor="conn-cat" required>
                  <select
                    id="conn-cat"
                    value={connCat}
                    onChange={(e) => setConnCat(e.target.value as LpgCategory)}
                    className={LPG_INPUT_CLASS}
                  >
                    <option>General</option>
                    <option>Ujjwala</option>
                    <option>Commercial</option>
                  </select>
                </FormField>
                <div className="md:col-span-2 grid grid-cols-1 md:grid-cols-2 gap-3">
                  <FormField label="IndianOil App Register Status" htmlFor="conn-app-status">
                    <select
                      id="conn-app-status"
                      value={connAppStatus}
                      onChange={(e) => {
                        const next = e.target.value as typeof connAppStatus;
                        setConnAppStatus(next);
                        if (next !== 'Registered') {
                          setConnAppPassword('');
                          setShowConnAppPassword(false);
                        }
                      }}
                      className={LPG_INPUT_CLASS}
                    >
                      <option>Not Using App</option>
                      <option>Assisted Setup Pending</option>
                      <option>Registered</option>
                    </select>
                  </FormField>
                  {connAppStatus === 'Registered' && (
                    <FormField
                      label="IndianOil App Password"
                      htmlFor="conn-app-password"
                      hint="Optional · Stored encrypted"
                    >
                      <div className="relative min-w-0">
                        <input
                          id="conn-app-password"
                          type={showConnAppPassword ? 'text' : 'password'}
                          value={connAppPassword}
                          onChange={(e) => setConnAppPassword(e.target.value)}
                          placeholder="Enter optional app password"
                          autoComplete="new-password"
                          maxLength={128}
                          className={`${LPG_INPUT_CLASS} pr-9 font-mono`}
                        />
                        <button
                          type="button"
                          onClick={() => setShowConnAppPassword((prev) => !prev)}
                          aria-label={showConnAppPassword ? 'Hide IndianOil app password' : 'Show IndianOil app password'}
                          title={showConnAppPassword ? 'Hide password' : 'Show password'}
                          className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200 cursor-pointer"
                        >
                          {showConnAppPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                        </button>
                      </div>
                    </FormField>
                  )}
                </div>
                <FormField label="Distributor" htmlFor="conn-dist-id" hint="Optional">
                  <select
                    id="conn-dist-id"
                    value={connDistId}
                    onChange={(e) => setConnDistId(e.target.value)}
                    className={LPG_INPUT_CLASS}
                  >
                    <option value="">Select distributor (optional)</option>
                    {data.distributors.map((d) => (
                      <option key={d.distributorId} value={d.distributorId}>
                        {d.name}
                      </option>
                    ))}
                  </select>
                </FormField>
              </div>
              <div className="pt-1 flex flex-wrap items-center gap-2">
                <button
                  type="submit"
                  className="px-4 py-2 rounded bg-[#0D2A6C] hover:bg-[#091f50] text-white font-semibold cursor-pointer inline-flex items-center gap-1.5"
                >
                  <Plus className="h-3.5 w-3.5" /> Save Connection
                </button>
              </div>
            </form>
          )}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                <tr><th className="px-4 py-2.5">Consumer No.</th><th className="px-4 py-2.5">CRM Customer ID</th><th className="px-4 py-2.5">Type / Category</th><th className="px-4 py-2.5">App Status</th><th className="px-4 py-2.5">App Password</th><th className="px-4 py-2.5">Last Delivered</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {data.connections.length === 0 ? (
                  <tr><td colSpan={6} className="px-4 py-8 text-center text-slate-500">No LPG connections recorded yet.</td></tr>
                ) : data.connections.map((cn) => (
                  <tr key={cn.connectionId}>
                    <td className="px-4 py-2.5 font-mono font-semibold">{cn.consumerNumber}</td>
                    <td className="px-4 py-2.5 font-mono">{cn.customerId}</td>
                    <td className="px-4 py-2.5">{cn.connectionType} · {cn.category}</td>
                    <td className="px-4 py-2.5">{cn.appRegistrationStatus}</td>
                    <td className="px-4 py-2.5">
                      {cn.hasIndianOilAppPassword ? (
                        <span className="inline-flex items-center gap-1.5 font-mono text-slate-700 dark:text-slate-300" title="Encrypted password saved">
                          <Lock className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
                          <span>••••••••</span>
                          <span className="font-sans text-[10px] font-semibold text-emerald-700 dark:text-emerald-400">Saved</span>
                        </span>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                    <td className="px-4 py-2.5 font-mono tabular-nums">{cn.lastDeliveredDate ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'bookings' && (
        <div className="space-y-4">
          {canOperate && (
            <form onSubmit={submitBooking} className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3 text-xs">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Create LPG Booking (Separate Internal ERP Ref &amp; Official Ref)</h2>
              <div className={LPG_FORM_GRID_CLASS}>
                <FormField label="LPG Connection" htmlFor="bk-conn-id" required>
                  <select
                    id="bk-conn-id"
                    value={bkConnId || data.connections[0]?.connectionId || ''}
                    onChange={(e) => setBkConnId(e.target.value)}
                    className={LPG_INPUT_CLASS}
                  >
                    <option value="">Select LPG Connection...</option>
                    {data.connections.map((c) => (
                      <option key={c.connectionId} value={c.connectionId}>
                        {c.consumerNumber} ({c.connectionType})
                      </option>
                    ))}
                  </select>
                </FormField>
                <FormField
                  label="Official IndianOil Ref"
                  htmlFor="bk-official-ref"
                  hint="Optional — verify later under Booking Reference"
                >
                  <input
                    id="bk-official-ref"
                    value={bkOfficialRef}
                    onChange={(e) => setBkOfficialRef(e.target.value)}
                    placeholder="Official IndianOil booking ref"
                    className={`${LPG_INPUT_CLASS} font-mono`}
                  />
                </FormField>
                <FormField label="Booking Status" htmlFor="bk-status" required>
                  <select
                    id="bk-status"
                    value={bkStatus}
                    onChange={(e) => setBkStatus(e.target.value as LpgBookingStatus)}
                    className={LPG_INPUT_CLASS}
                  >
                    <option>Pending Verification</option>
                    <option>Draft</option>
                    <option>Booked</option>
                    <option>Delivered</option>
                  </select>
                </FormField>
                <FormField label="Payment Mode" htmlFor="bk-pay-mode" required>
                  <select
                    id="bk-pay-mode"
                    value={bkPayMode}
                    onChange={(e) => setBkPayMode(e.target.value as typeof bkPayMode)}
                    className={LPG_INPUT_CLASS}
                  >
                    <option>Due</option>
                    <option>Cash</option>
                    <option>UPI</option>
                    <option>Bank Transfer</option>
                  </select>
                </FormField>
                <FormField label="Cylinder Amount (₹)" htmlFor="bk-cyl-amt">
                  <input
                    id="bk-cyl-amt"
                    type="number"
                    min={0}
                    value={bkCylAmt}
                    onChange={(e) => setBkCylAmt(e.target.value)}
                    placeholder="0"
                    className={`${LPG_INPUT_CLASS} font-mono tabular-nums`}
                  />
                </FormField>
                <FormField label="Local Shop Fee (₹)" htmlFor="bk-fee-amt">
                  <input
                    id="bk-fee-amt"
                    type="number"
                    min={0}
                    value={bkFeeAmt}
                    onChange={(e) => setBkFeeAmt(e.target.value)}
                    placeholder="0"
                    className={`${LPG_INPUT_CLASS} font-mono tabular-nums`}
                  />
                </FormField>
                <FormField label="Notes" htmlFor="bk-notes" className="md:col-span-2">
                  <input
                    id="bk-notes"
                    value={bkNotes}
                    onChange={(e) => setBkNotes(e.target.value)}
                    placeholder="Optional booking notes"
                    className={LPG_INPUT_CLASS}
                  />
                </FormField>
              </div>
              <div className="pt-1 flex flex-wrap items-center gap-2">
                <button
                  type="submit"
                  className="px-4 py-2 rounded bg-[#0D2A6C] hover:bg-[#091f50] text-white font-semibold cursor-pointer"
                >
                  Create Booking
                </button>
              </div>
            </form>
          )}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                <tr><th className="px-4 py-2.5">Internal ERP Ref</th><th className="px-4 py-2.5">Official Ref</th><th className="px-4 py-2.5">Dates</th><th className="px-4 py-2.5">Status</th><th className="px-4 py-2.5 text-right">Amount</th><th className="px-4 py-2.5 text-right">Action</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {data.bookings.length === 0 ? (
                  <tr><td colSpan={6} className="px-4 py-8 text-center text-slate-500">No LPG bookings yet.</td></tr>
                ) : data.bookings.map((b) => (
                  <tr key={b.bookingId}>
                    <td className="px-4 py-2.5 font-mono font-semibold">{b.internalErpRef}</td>
                    <td className="px-4 py-2.5 font-mono">{b.officialBookingRef || 'Pending Verification'}<div className="text-[11px] text-amber-700 dark:text-amber-400">{b.refVerificationStatus}</div></td>
                    <td className="px-4 py-2.5 font-mono tabular-nums">B: {b.bookingDate}<div className="text-[11px] text-slate-500">D: {b.deliveryDate ?? '—'}</div></td>
                    <td className="px-4 py-2.5 font-semibold">{b.status}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums">₹{b.cylinderAmount} + ₹{b.serviceFee}</td>
                    <td className="px-4 py-2.5 text-right whitespace-nowrap">
                      {canOperate && b.status !== 'Delivered' && b.status !== 'Cancelled' ? (
                        <div className="inline-flex gap-1">
                          <button type="button" onClick={() => void lpgApi.updateBookingStatus(b.bookingId, { status: 'Delivered' }).then(() => onRefresh('Marked Delivered.')).catch((err) => onError((err as Error).message))} className="px-2 py-1 rounded bg-emerald-700 text-white text-[11px] font-semibold cursor-pointer">Deliver</button>
                          <button type="button" onClick={() => void lpgApi.updateBookingStatus(b.bookingId, { status: 'Cancelled' }).then(() => onRefresh('Booking Cancelled.')).catch((err) => onError((err as Error).message))} className="px-2 py-1 rounded border border-slate-300 dark:border-slate-700 text-[11px] font-semibold cursor-pointer">Cancel</button>
                        </div>
                      ) : <span className="text-slate-400">—</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'booking-ref' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
              <tr><th className="px-4 py-2.5">Internal ERP Ref</th><th className="px-4 py-2.5">Official IndianOil Booking Ref</th><th className="px-4 py-2.5">Verification</th><th className="px-4 py-2.5 text-right">Action</th></tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {data.bookings.length === 0 ? (
                <tr><td colSpan={4} className="px-4 py-8 text-center text-slate-500">No bookings to verify.</td></tr>
              ) : data.bookings.map((b) => {
                const draft = refDrafts[b.bookingId] ?? b.officialBookingRef;
                return (
                  <tr key={b.bookingId}>
                    <td className="px-4 py-2.5 font-mono font-semibold">{b.internalErpRef}</td>
                    <td className="px-4 py-2.5 min-w-[190px]">
                      <FormField label="Official IndianOil Ref" htmlFor={`bk-ref-${b.bookingId}`}>
                        <input
                          id={`bk-ref-${b.bookingId}`}
                          disabled={!canOperate}
                          value={draft}
                          onChange={(e) => setRefDrafts((p) => ({ ...p, [b.bookingId]: e.target.value }))}
                          placeholder="Enter official ref"
                          className={`${LPG_INPUT_CLASS} font-mono`}
                        />
                      </FormField>
                    </td>
                    <td className="px-4 py-2.5 font-semibold">{b.refVerificationStatus}</td>
                    <td className="px-4 py-2.5 text-right whitespace-nowrap">
                      {canOperate && (
                        <div className="inline-flex gap-1.5">
                          <button type="button" onClick={() => void lpgApi.updateBookingRef(b.bookingId, { officialBookingRef: draft, refVerificationStatus: 'Verified' }).then(() => onRefresh('Reference verified.')).catch((err) => onError((err as Error).message))} className="px-2.5 py-1 rounded bg-[#0D2A6C] text-white text-[11px] font-semibold cursor-pointer">Verify</button>
                          <button type="button" onClick={() => void lpgApi.updateBookingRef(b.bookingId, { officialBookingRef: draft, refVerificationStatus: 'Mismatch' }).then(() => onRefresh('Marked mismatch.')).catch((err) => onError((err as Error).message))} className="px-2.5 py-1 rounded border border-red-300 text-red-700 dark:text-red-400 text-[11px] font-semibold cursor-pointer">Mismatch</button>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'deliveries' && (
        <div className="space-y-4">
          {canOperate && (
            <form onSubmit={submitDelivery} className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3 text-xs">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Record Cylinder Delivery</h2>
              <div className={LPG_FORM_GRID_CLASS}>
                <FormField label="Select Booking" htmlFor="dl-bk-id" required>
                  <select
                    id="dl-bk-id"
                    value={dlBkId || data.bookings[0]?.bookingId || ''}
                    onChange={(e) => setDlBkId(e.target.value)}
                    className={LPG_INPUT_CLASS}
                  >
                    <option value="">Select Booking...</option>
                    {data.bookings.map((b) => (
                      <option key={b.bookingId} value={b.bookingId}>
                        {b.internalErpRef}
                      </option>
                    ))}
                  </select>
                </FormField>
                <FormField label="Delivery Staff" htmlFor="dl-staff">
                  <input
                    id="dl-staff"
                    value={dlStaff}
                    onChange={(e) => setDlStaff(e.target.value)}
                    placeholder="Staff name"
                    className={LPG_INPUT_CLASS}
                  />
                </FormField>
                <FormField label="Filled Cylinder Serial Out" htmlFor="dl-serial-out">
                  <input
                    id="dl-serial-out"
                    value={dlSerialOut}
                    onChange={(e) => setDlSerialOut(e.target.value)}
                    placeholder="Filled cylinder serial"
                    className={`${LPG_INPUT_CLASS} font-mono`}
                  />
                </FormField>
                <FormField label="Empty Cylinder Serial In" htmlFor="dl-serial-in">
                  <input
                    id="dl-serial-in"
                    value={dlSerialIn}
                    onChange={(e) => setDlSerialIn(e.target.value)}
                    placeholder="Empty cylinder serial"
                    className={`${LPG_INPUT_CLASS} font-mono`}
                  />
                </FormField>
              </div>
              <div className="pt-1 flex flex-wrap items-center gap-2">
                <button
                  type="submit"
                  className="px-4 py-2 rounded bg-[#0D2A6C] hover:bg-[#091f50] text-white font-semibold cursor-pointer"
                >
                  Log Delivery
                </button>
              </div>
            </form>
          )}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                <tr><th className="px-4 py-2.5">Delivery ID</th><th className="px-4 py-2.5">Consumer</th><th className="px-4 py-2.5">Serial Out / In</th><th className="px-4 py-2.5">Staff</th><th className="px-4 py-2.5">Status</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {data.deliveries.length === 0 ? (
                  <tr><td colSpan={5} className="px-4 py-8 text-center text-slate-500">No deliveries logged yet.</td></tr>
                ) : data.deliveries.map((d) => (
                  <tr key={d.deliveryId}>
                    <td className="px-4 py-2.5 font-mono font-semibold">{d.deliveryId}</td>
                    <td className="px-4 py-2.5">{d.customerName} · <span className="font-mono">{d.consumerNumber}</span></td>
                    <td className="px-4 py-2.5 font-mono">{d.cylinderSerialOut} / {d.cylinderSerialIn}</td>
                    <td className="px-4 py-2.5">{d.deliveryStaff}</td>
                    <td className="px-4 py-2.5 font-semibold">{d.status}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'reminders' && (
        <div className="space-y-4">
          {canManage && (
            <form onSubmit={submitReminderRule} className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3 text-xs">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Reminder Engine Rule Configuration (Admin / Manager)</h2>
              <div className={LPG_FORM_GRID_CLASS}>
                <FormField label="Calculation Basis" htmlFor="rem-basis" required>
                  <select
                    id="rem-basis"
                    value={rBasis}
                    onChange={(e) => setRBasis(e.target.value as LpgReminderBasis)}
                    className={LPG_INPUT_CLASS}
                  >
                    <option value="Delivery Date">Basis B: Delivery Date</option>
                    <option value="Booking Date">Basis A: Booking Date</option>
                  </select>
                </FormField>
                <FormField label="Connection Scope" htmlFor="rem-scope" required>
                  <select
                    id="rem-scope"
                    value={rScope}
                    onChange={(e) => setRScope(e.target.value as LpgReminderScope)}
                    className={LPG_INPUT_CLASS}
                  >
                    <option>All Domestic</option>
                    <option>All Connections</option>
                    <option>Ujjwala Only</option>
                    <option>Commercial Only</option>
                  </select>
                </FormField>
                <FormField
                  label="Interval Days"
                  htmlFor="rem-interval"
                  required
                  hint="Typical: 25, 45, or custom (1–365)"
                >
                  <input
                    id="rem-interval"
                    type="number"
                    min={1}
                    max={365}
                    value={rInterval}
                    onChange={(e) => setRInterval(e.target.value)}
                    placeholder="25"
                    className={`${LPG_INPUT_CLASS} font-mono tabular-nums`}
                  />
                </FormField>
                <FormField
                  label="Advance Reminder Days"
                  htmlFor="rem-advance"
                  required
                  hint="Typical: 3, 7, or 10 days before due"
                >
                  <input
                    id="rem-advance"
                    type="number"
                    min={0}
                    max={90}
                    value={rAdvance}
                    onChange={(e) => setRAdvance(e.target.value)}
                    placeholder="3"
                    className={`${LPG_INPUT_CLASS} font-mono tabular-nums`}
                  />
                </FormField>
                <FormField label="Effective Date" htmlFor="rem-effective" required>
                  <input
                    id="rem-effective"
                    type="date"
                    value={rEffective}
                    onChange={(e) => setREffective(e.target.value)}
                    className={`${LPG_INPUT_CLASS} font-mono`}
                  />
                </FormField>
                <FormField
                  label="Reason for Rule Change"
                  htmlFor="rem-reason"
                  required
                  hint="Required for rule version history"
                  className="md:col-span-2"
                >
                  <input
                    id="rem-reason"
                    value={rReason}
                    onChange={(e) => setRReason(e.target.value)}
                    placeholder="Enter reason for updating reminder rule"
                    className={LPG_INPUT_CLASS}
                  />
                </FormField>
              </div>
              <div className="pt-1 flex flex-wrap items-center gap-2">
                <button
                  type="submit"
                  className="px-4 py-2 rounded bg-[#0D2A6C] hover:bg-[#091f50] text-white font-semibold cursor-pointer whitespace-nowrap"
                >
                  Save New Version
                </button>
              </div>
            </form>
          )}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                <tr><th className="px-4 py-2.5">Consumer</th><th className="px-4 py-2.5">Basis Date</th><th className="px-4 py-2.5">Remind On</th><th className="px-4 py-2.5">Due Date</th><th className="px-4 py-2.5">Status</th><th className="px-4 py-2.5">Ignored Draft/Cancel</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {data.reminders.length === 0 ? (
                  <tr><td colSpan={6} className="px-4 py-8 text-center text-slate-500">No reminders computed yet.</td></tr>
                ) : data.reminders.map((r) => (
                  <tr key={r.connectionId}>
                    <td className="px-4 py-2.5">
                      {resolveLpgCustomerName(r as any, customerMap)} · <span className="font-mono">{r.consumerNumber}</span>
                    </td>
                    <td className="px-4 py-2.5 font-mono tabular-nums">{r.basisDate}</td>
                    <td className="px-4 py-2.5 font-mono tabular-nums">{r.remindOnDate}</td>
                    <td className="px-4 py-2.5 font-mono tabular-nums font-semibold">{r.dueDate}</td>
                    <td className="px-4 py-2.5 font-semibold">{r.status}</td>
                    <td className="px-4 py-2.5 tabular-nums">{r.ignoredDraftCancelledCount}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </>
  );
};
