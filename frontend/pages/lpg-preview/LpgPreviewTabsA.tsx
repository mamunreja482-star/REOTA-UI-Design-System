import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  Lock,
  Plus,
  Search,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import {
  BookingStatus,
  LpgBooking,
  LpgConnection,
  LpgDelivery,
  LpgDistributor,
  LpgPreviewRole,
  LpgReminderRule,
  LpgSubTabId,
  MockCrmCustomer,
} from './types';

function addDays(dateStr: string, days: number): string {
  const dt = new Date(`${dateStr}T00:00:00`);
  if (Number.isNaN(dt.getTime())) return '—';
  dt.setDate(dt.getDate() + days);
  return dt.toISOString().slice(0, 10);
}

function daysBetween(fromStr: string, toStr: string): number {
  const a = new Date(`${fromStr}T00:00:00`).getTime();
  const b = new Date(`${toStr}T00:00:00`).getTime();
  return Math.round((b - a) / 86400000);
}

const DEMO_TODAY = '2026-12-19';

export interface TabsAProps {
  activeSubTab: LpgSubTabId;
  role: LpgPreviewRole;
  customers: MockCrmCustomer[];
  connections: LpgConnection[];
  bookings: LpgBooking[];
  deliveries: LpgDelivery[];
  distributors: LpgDistributor[];
  reminderRules: LpgReminderRule[];
  onNavigateTab: (tab: LpgSubTabId) => void;
  onAddConnection: (conn: LpgConnection) => void;
  onAddBooking: (booking: LpgBooking) => void;
  onUpdateBookingRef: (bookingId: string, officialRef: string, status: LpgBooking['refVerificationStatus']) => void;
  onUpdateBookingStatus: (bookingId: string, status: BookingStatus, deliveryDate?: string | null) => void;
  onUpdateDeliveryStatus: (deliveryId: string, status: LpgDelivery['status'], serialOut: string, serialIn: string) => void;
  onSaveReminderRule: (rule: Omit<LpgReminderRule, 'version' | 'updatedAt'>) => void;
  onOpenCrmNotice: (customerId?: string) => void;
  showNewConnectionModal: boolean;
  setShowNewConnectionModal: (open: boolean) => void;
  showNewBookingModal: boolean;
  setShowNewBookingModal: (open: boolean) => void;
}

export const LpgPreviewTabsA: React.FC<TabsAProps> = ({
  activeSubTab,
  role,
  customers,
  connections,
  bookings,
  deliveries,
  distributors,
  reminderRules,
  onNavigateTab,
  onAddConnection,
  onAddBooking,
  onUpdateBookingRef,
  onUpdateBookingStatus,
  onUpdateDeliveryStatus,
  onSaveReminderRule,
  onOpenCrmNotice,
  showNewConnectionModal,
  setShowNewConnectionModal,
  showNewBookingModal,
  setShowNewBookingModal,
}) => {
  const canWrite = role === 'ADMIN' || role === 'MANAGER' || role === 'STAFF';
  const isAdminOrManager = role === 'ADMIN' || role === 'MANAGER';
  const currentRule = reminderRules[0];

  // Search states
  const [consumerSearch, setConsumerSearch] = useState('');
  const [selectedCustomerId, setSelectedCustomerId] = useState(customers[0]?.customerId ?? '');
  const [connSearch, setConnSearch] = useState('');
  const [bookingSearch, setBookingSearch] = useState('');
  const [bookingStatusFilter, setBookingStatusFilter] = useState<string>('ALL');
  const [refDrafts, setRefDrafts] = useState<Record<string, string>>({});

  // New connection form state
  const [ncCustomerId, setNcCustomerId] = useState(customers[0]?.customerId ?? '');
  const [ncConsumerNo, setNcConsumerNo] = useState('');
  const [ncLpgId, setNcLpgId] = useState('');
  const [ncType, setNcType] = useState<LpgConnection['connectionType']>('Domestic 14.2 kg');
  const [ncCategory, setNcCategory] = useState<LpgConnection['category']>('General');
  const [ncDistId, setNcDistId] = useState(distributors[0]?.distributorId ?? 'DIST-001');
  const [ncSvNo, setNcSvNo] = useState('');
  const [ncAppStatus, setNcAppStatus] = useState<LpgConnection['appRegistrationStatus']>('Not Using App');
  const [ncError, setNcError] = useState('');

  // New booking form state
  const [nbConnId, setNbConnId] = useState(connections[0]?.connectionId ?? '');
  const [nbOfficialRef, setNbOfficialRef] = useState('');
  const [nbStatus, setNbStatus] = useState<BookingStatus>('Pending Verification');
  const [nbCylAmount, setNbCylAmount] = useState('879');
  const [nbServiceFee, setNbServiceFee] = useState('20');
  const [nbPayMode, setNbPayMode] = useState<LpgBooking['paymentMode']>('Cash');
  const [nbNotes, setNbNotes] = useState('');

  // Reminder rule editor state
  const [ruleBasis, setRuleBasis] = useState<'Booking Date' | 'Delivery Date'>(currentRule?.basis ?? 'Delivery Date');
  const [ruleIntervalMode, setRuleIntervalMode] = useState<'25' | '45' | 'custom'>(
    currentRule?.intervalDays === 25 ? '25' : currentRule?.intervalDays === 45 ? '45' : 'custom'
  );
  const [ruleIntervalCustom, setRuleIntervalCustom] = useState(String(currentRule?.intervalDays ?? 25));
  const [ruleAdvanceMode, setRuleAdvanceMode] = useState<'3' | '7' | '10' | 'custom'>(
    currentRule?.advanceDays === 3 ? '3' : currentRule?.advanceDays === 7 ? '7' : currentRule?.advanceDays === 10 ? '10' : 'custom'
  );
  const [ruleAdvanceCustom, setRuleAdvanceCustom] = useState(String(currentRule?.advanceDays ?? 3));
  const [ruleScope, setRuleScope] = useState<LpgReminderRule['scope']>(currentRule?.scope ?? 'All Domestic');
  const [ruleEffectiveDate, setRuleEffectiveDate] = useState(DEMO_TODAY);
  const [ruleReason, setRuleReason] = useState('');
  const [ruleMessage, setRuleMessage] = useState('');

  const customerMap = useMemo(() => new Map(customers.map((c) => [c.customerId, c])), [customers]);
  const connectionMap = useMemo(() => new Map(connections.map((c) => [c.connectionId, c])), [connections]);
  const distributorMap = useMemo(() => new Map(distributors.map((d) => [d.distributorId, d])), [distributors]);

  const effectiveInterval = ruleIntervalMode === 'custom' ? Math.max(1, Number(ruleIntervalCustom) || 25) : Number(ruleIntervalMode);
  const effectiveAdvance = ruleAdvanceMode === 'custom' ? Math.max(0, Number(ruleAdvanceCustom) || 3) : Number(ruleAdvanceMode);

  // Reminder calculation — strictly ignores Draft & Cancelled bookings!
  const reminderRows = useMemo(() => {
    return connections.map((conn) => {
      const cust = customerMap.get(conn.customerId);
      const validBookings = bookings
        .filter(
          (b) =>
            b.connectionId === conn.connectionId &&
            b.status !== 'Draft' &&
            b.status !== 'Cancelled'
        )
        .sort((a, b) => (b.deliveryDate ?? b.bookingDate).localeCompare(a.deliveryDate ?? a.bookingDate));
      const latestValid = validBookings[0];
      const baseDate =
        ruleBasis === 'Delivery Date'
          ? latestValid?.deliveryDate ?? conn.lastDeliveredDate ?? latestValid?.bookingDate ?? conn.connectionDate
          : latestValid?.bookingDate ?? conn.lastDeliveredDate ?? conn.connectionDate;
      const dueDate = addDays(baseDate, effectiveInterval);
      const remindDate = addDays(dueDate, -effectiveAdvance);
      const daysUntilDue = daysBetween(DEMO_TODAY, dueDate);
      const ignoredDraftCancelledCount = bookings.filter(
        (b) => b.connectionId === conn.connectionId && (b.status === 'Draft' || b.status === 'Cancelled')
      ).length;
      const stateLabel =
        daysUntilDue < 0
          ? 'Overdue'
          : daysUntilDue <= effectiveAdvance
          ? 'Due Soon'
          : 'Upcoming';
      return {
        conn,
        customerName: cust?.fullName ?? conn.customerId,
        baseDate,
        dueDate,
        remindDate,
        daysUntilDue,
        stateLabel,
        ignoredDraftCancelledCount,
      };
    });
  }, [connections, bookings, customerMap, ruleBasis, effectiveInterval, effectiveAdvance]);

  const filteredConsumers = useMemo(() => {
    const q = consumerSearch.trim().toLowerCase();
    if (!q) return customers;
    return customers.filter((c) =>
      [c.customerId, c.erpRefNo, c.fullName, c.mobile, c.altMobile, c.village, c.address].some((val) =>
        val.toLowerCase().includes(q)
      )
    );
  }, [customers, consumerSearch]);

  const filteredConnections = useMemo(() => {
    const q = connSearch.trim().toLowerCase();
    if (!q) return connections;
    return connections.filter((cn) => {
      const cust = customerMap.get(cn.customerId);
      return [cn.connectionId, cn.consumerNumber, cn.lpgId, cn.customerId, cust?.fullName ?? '', cust?.mobile ?? ''].some(
        (v) => v.toLowerCase().includes(q)
      );
    });
  }, [connections, connSearch, customerMap]);

  const filteredBookings = useMemo(() => {
    const q = bookingSearch.trim().toLowerCase();
    return bookings.filter((b) => {
      if (bookingStatusFilter !== 'ALL' && b.status !== bookingStatusFilter) return false;
      if (!q) return true;
      const cust = customerMap.get(b.customerId);
      const conn = connectionMap.get(b.connectionId);
      return [
        b.bookingId,
        b.internalErpRef,
        b.officialBookingRef,
        cust?.fullName ?? '',
        cust?.customerId ?? '',
        conn?.consumerNumber ?? '',
      ].some((v) => v.toLowerCase().includes(q));
    });
  }, [bookings, bookingSearch, bookingStatusFilter, customerMap, connectionMap]);

  const handleSubmitConnection = (e: React.FormEvent) => {
    e.preventDefault();
    setNcError('');
    const consumerNo = ncConsumerNo.trim().toUpperCase();
    const lpgId = ncLpgId.trim();
    if (!consumerNo) {
      setNcError('Consumer Number is required (mobile number is never used as unique key).');
      return;
    }
    if (connections.some((c) => c.consumerNumber.toUpperCase() === consumerNo)) {
      setNcError(`Duplicate blocked: Consumer Number "${consumerNo}" already exists.`);
      return;
    }
    if (lpgId && connections.some((c) => c.lpgId === lpgId)) {
      setNcError(`Duplicate blocked: 17-digit LPG ID "${lpgId}" already exists.`);
      return;
    }
    const nextNum = connections.length + 1;
    onAddConnection({
      connectionId: `LPGC-${String(nextNum).padStart(4, '0')}`,
      customerId: ncCustomerId,
      consumerNumber: consumerNo,
      lpgId: lpgId || `100000000000${String(nextNum).padStart(5, '0')}`,
      connectionType: ncType,
      category: ncCategory,
      distributorId: ncDistId,
      svNumber: ncSvNo.trim() || `SV-DEMO-${nextNum}`,
      connectionDate: DEMO_TODAY,
      kycStatus: 'Pending',
      appRegistrationStatus: ncAppStatus,
      appRegisteredMobileNote: 'No password, OTP, MPIN, PIN, or token collected.',
      activeStatus: 'Active',
      lastDeliveredDate: null,
    });
    setNcConsumerNo('');
    setNcLpgId('');
    setNcSvNo('');
    setShowNewConnectionModal(false);
  };

  const handleSubmitBooking = (e: React.FormEvent) => {
    e.preventDefault();
    const conn = connectionMap.get(nbConnId);
    if (!conn) return;
    const seq = 101 + bookings.length;
    const official = nbOfficialRef.trim();
    const cylAmt = Math.max(0, Number(nbCylAmount) || 0);
    const feeAmt = Math.max(0, Number(nbServiceFee) || 0);
    const isPaid = nbPayMode !== 'Due' && nbStatus !== 'Draft' && nbStatus !== 'Cancelled';
    onAddBooking({
      bookingId: `BK-${String(bookings.length + 1).padStart(3, '0')}`,
      internalErpRef: `LPG-2026-27-000${seq}`,
      officialBookingRef: official,
      refVerificationStatus: official ? 'Pending Verification' : nbStatus === 'Draft' ? 'Not Issued' : 'Pending Verification',
      connectionId: conn.connectionId,
      customerId: conn.customerId,
      cylinderType:
        conn.connectionType === 'Commercial 19 kg'
          ? '19 kg Commercial'
          : conn.connectionType === 'Domestic 5 kg'
          ? '5 kg Domestic'
          : '14.2 kg Domestic',
      bookingDate: DEMO_TODAY,
      deliveryDate: nbStatus === 'Delivered' ? DEMO_TODAY : null,
      status: nbStatus,
      cylinderAmount: cylAmt,
      serviceFee: feeAmt,
      paidAmount: isPaid ? cylAmt + feeAmt : 0,
      paymentMode: nbPayMode,
      notes: nbNotes.trim() || 'Created in interactive DEMO preview.',
      createdBy: `${role} Demo`,
    });
    setNbOfficialRef('');
    setNbNotes('');
    setShowNewBookingModal(false);
  };

  const handleSaveRule = (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdminOrManager) {
      setRuleMessage('Only Admin or Manager roles can update Reminder Engine rules.');
      return;
    }
    if (!ruleReason.trim()) {
      setRuleMessage('Please enter a change reason for audit version history.');
      return;
    }
    onSaveReminderRule({
      basis: ruleBasis,
      intervalDays: effectiveInterval,
      advanceDays: effectiveAdvance,
      scope: ruleScope,
      effectiveDate: ruleEffectiveDate,
      reason: ruleReason.trim(),
      updatedBy: `${role} Demo`,
    });
    setRuleReason('');
    setRuleMessage(`Saved Reminder Rule v${(currentRule?.version ?? 0) + 1} (demo state only).`);
  };

  const pendingVerificationCount = bookings.filter((b) => b.refVerificationStatus === 'Pending Verification').length;
  const dueSoonOrOverdueCount = reminderRows.filter((r) => r.stateLabel !== 'Upcoming').length;
  const totalDue = bookings
    .filter((b) => b.status !== 'Cancelled' && b.status !== 'Draft')
    .reduce((sum, b) => sum + Math.max(0, b.cylinderAmount + b.serviceFee - b.paidAmount), 0);

  return (
    <>
      {activeSubTab === 'overview' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4">
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Active LPG Connections</p>
              <p className="mt-1 text-2xl font-bold text-slate-900 dark:text-white tabular-nums">{connections.length}</p>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                Linked to {new Set(connections.map((c) => c.customerId)).size} existing CRM customers
              </p>
            </div>
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4">
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Pending Ref Verification</p>
              <p className="mt-1 text-2xl font-bold text-amber-700 dark:text-amber-400 tabular-nums">{pendingVerificationCount}</p>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">Internal ERP Ref kept separate</p>
            </div>
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4">
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Reminders Due / Overdue</p>
              <p className="mt-1 text-2xl font-bold text-[#DC2626] dark:text-red-400 tabular-nums">{dueSoonOrOverdueCount}</p>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                Rule v{currentRule.version} · {currentRule.basis} +{currentRule.intervalDays}d
              </p>
            </div>
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4">
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Outstanding Demo Due</p>
              <p className="mt-1 text-2xl font-bold text-slate-900 dark:text-white tabular-nums">
                ₹{totalDue.toLocaleString('en-IN')}
              </p>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">Draft &amp; Cancelled excluded</p>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <div className="lg:col-span-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Recent LPG Bookings</h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Internal ERP Ref vs Official IndianOil Booking Reference
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => onNavigateTab('bookings')}
                  className="text-xs font-semibold text-[#0D2A6C] dark:text-blue-400 hover:underline inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                >
                  Open Bookings <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                    <tr>
                      <th className="px-4 py-2.5 font-semibold">Internal ERP Ref</th>
                      <th className="px-4 py-2.5 font-semibold">Official Ref</th>
                      <th className="px-4 py-2.5 font-semibold">Customer</th>
                      <th className="px-4 py-2.5 font-semibold">Status</th>
                      <th className="px-4 py-2.5 font-semibold text-right">Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {bookings.slice(0, 6).map((b) => {
                      const cust = customerMap.get(b.customerId);
                      return (
                        <tr key={b.bookingId} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                          <td className="px-4 py-2.5 font-mono tabular-nums text-slate-900 dark:text-slate-100">
                            {b.internalErpRef}
                          </td>
                          <td className="px-4 py-2.5 font-mono tabular-nums text-slate-600 dark:text-slate-300">
                            {b.officialBookingRef || 'Pending Verification'}
                          </td>
                          <td className="px-4 py-2.5 text-slate-800 dark:text-slate-200">{cust?.fullName}</td>
                          <td className="px-4 py-2.5 text-slate-700 dark:text-slate-300 font-medium">{b.status}</td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums text-slate-900 dark:text-white">
                            ₹{(b.cylinderAmount + b.serviceFee).toLocaleString('en-IN')}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-4">
              <div className="flex items-start gap-2.5">
                <ShieldCheck className="h-4 w-4 text-[#0D2A6C] dark:text-blue-400 shrink-0 mt-0.5" />
                <div>
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Architecture Guards Active</h2>
                  <p className="mt-1 text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                    Single Customer Master reused from existing CRM (<span className="font-mono">MCC-YYYY-YY-NNNNNN</span>). Multiple LPG connections allowed per customer. No IndianOil password, OTP, MPIN, PIN, or tokens stored anywhere.
                  </p>
                </div>
              </div>
              <div className="border-t border-slate-200 dark:border-slate-800 pt-3 space-y-2 text-xs">
                <div className="flex justify-between">
                  <span className="text-slate-500 dark:text-slate-400">AI Assistant location</span>
                  <span className="font-semibold text-slate-900 dark:text-white">Sub-Tab 16 (inside LPG)</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500 dark:text-slate-400">Sidebar position</span>
                  <span className="font-semibold text-slate-900 dark:text-white">#5 (after Application)</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500 dark:text-slate-400">Reminder Rule active</span>
                  <span className="font-semibold tabular-nums text-slate-900 dark:text-white">
                    v{currentRule.version} ({currentRule.intervalDays}d)
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500 dark:text-slate-400">Official charge hardcoding</span>
                  <span className="font-semibold text-emerald-700 dark:text-emerald-400">Disabled</span>
                </div>
              </div>
              <div className="pt-2 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => onNavigateTab('consumers')}
                  className="px-3 py-2 text-xs font-semibold rounded-md bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700 cursor-pointer whitespace-nowrap"
                >
                  Search CRM Consumer
                </button>
                <button
                  type="button"
                  onClick={() => onNavigateTab('reminders')}
                  className="px-3 py-2 text-xs font-semibold rounded-md bg-[#0D2A6C] text-white hover:bg-[#0A225F] cursor-pointer whitespace-nowrap"
                >
                  Configure Reminders
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {activeSubTab === 'consumers' && (
        <div className="space-y-4">
          <div className="bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/60 rounded-lg px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-amber-900 dark:text-amber-200">
            <div className="flex items-start gap-2">
              <Lock className="h-4 w-4 shrink-0 mt-0.5" />
              <span>
                <strong>Single Customer Master Rule:</strong> No second LPG Customer Registration form exists. Select an existing CRM customer below; edits and new registrations must redirect to Existing Customer CRM.
              </span>
            </div>
            <button
              type="button"
              onClick={() => onOpenCrmNotice()}
              className="px-3 py-1.5 rounded-md bg-amber-900 text-white dark:bg-amber-600 font-semibold whitespace-nowrap cursor-pointer shrink-0"
            >
              + New in Existing CRM
            </button>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-5 gap-6">
            <div className="lg:col-span-3 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
              <div className="p-3 border-b border-slate-200 dark:border-slate-800">
                <div className="relative">
                  <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={consumerSearch}
                    onChange={(e) => setConsumerSearch(e.target.value)}
                    placeholder="Search Customer ID, ERP Ref, Name, Mobile, Village, Address..."
                    className="w-full pl-9 pr-3 py-2 text-xs rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#0D2A6C]"
                  />
                </div>
              </div>
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {filteredConsumers.map((cust) => {
                  const linkedCount = connections.filter((cn) => cn.customerId === cust.customerId).length;
                  const isSelected = cust.customerId === selectedCustomerId;
                  return (
                    <button
                      key={cust.customerId}
                      type="button"
                      onClick={() => setSelectedCustomerId(cust.customerId)}
                      className={`w-full text-left px-4 py-3 flex items-center justify-between gap-3 transition-colors cursor-pointer ${
                        isSelected
                          ? 'bg-[#F4F7FC] dark:bg-blue-950/30'
                          : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                      }`}
                    >
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-slate-900 dark:text-white truncate">{cust.fullName}</p>
                        <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                          {cust.customerId} · {cust.mobile} · {cust.village}
                        </p>
                      </div>
                      <span className="text-xs font-semibold text-slate-700 dark:text-slate-300 tabular-nums shrink-0">
                        {linkedCount} {linkedCount === 1 ? 'connection' : 'connections'}
                      </span>
                    </button>
                  );
                })}
                {filteredConsumers.length === 0 && (
                  <p className="p-6 text-center text-xs text-slate-500">No matching CRM customers found.</p>
                )}
              </div>
            </div>

            <div className="lg:col-span-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4">
              {(() => {
                const cust = customerMap.get(selectedCustomerId);
                if (!cust) return <p className="text-xs text-slate-500">Select a customer from the left list.</p>;
                const custConns = connections.filter((c) => c.customerId === cust.customerId);
                return (
                  <div className="space-y-4">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="text-xs text-slate-500 dark:text-slate-400">Read-Only CRM Snapshot</p>
                        <h3 className="text-base font-bold text-slate-900 dark:text-white">{cust.fullName}</h3>
                      </div>
                      <button
                        type="button"
                        onClick={() => onOpenCrmNotice(cust.customerId)}
                        className="px-2.5 py-1.5 text-xs font-semibold border border-slate-300 dark:border-slate-700 rounded-md text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
                      >
                        Edit in CRM
                      </button>
                    </div>
                    <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 text-xs border-t border-slate-200 dark:border-slate-800 pt-3">
                      <div>
                        <dt className="text-slate-500 dark:text-slate-400">Customer ID</dt>
                        <dd className="font-mono tabular-nums font-medium text-slate-900 dark:text-white">{cust.customerId}</dd>
                      </div>
                      <div>
                        <dt className="text-slate-500 dark:text-slate-400">Existing ERP Ref No.</dt>
                        <dd className="font-mono tabular-nums font-medium text-slate-900 dark:text-white">{cust.erpRefNo}</dd>
                      </div>
                      <div>
                        <dt className="text-slate-500 dark:text-slate-400">Primary Mobile</dt>
                        <dd className="font-mono tabular-nums text-slate-900 dark:text-white">{cust.mobile}</dd>
                      </div>
                      <div>
                        <dt className="text-slate-500 dark:text-slate-400">Alt Mobile</dt>
                        <dd className="font-mono tabular-nums text-slate-900 dark:text-white">{cust.altMobile || '—'}</dd>
                      </div>
                      <div className="col-span-2">
                        <dt className="text-slate-500 dark:text-slate-400">Address</dt>
                        <dd className="text-slate-900 dark:text-white">{cust.address}, {cust.district} - {cust.pinCode}</dd>
                      </div>
                      <div>
                        <dt className="text-slate-500 dark:text-slate-400">SMS Consent</dt>
                        <dd className="font-semibold text-slate-900 dark:text-white">{cust.smsConsent ? 'Granted' : 'Not Granted'}</dd>
                      </div>
                      <div>
                        <dt className="text-slate-500 dark:text-slate-400">WhatsApp Consent</dt>
                        <dd className="font-semibold text-slate-900 dark:text-white">{cust.whatsappConsent ? 'Granted' : 'Not Granted'}</dd>
                      </div>
                    </dl>
                    <div className="border-t border-slate-200 dark:border-slate-800 pt-3">
                      <div className="flex items-center justify-between mb-2">
                        <p className="text-xs font-semibold text-slate-900 dark:text-white">
                          Linked LPG Connections ({custConns.length})
                        </p>
                        {canWrite && (
                          <button
                            type="button"
                            onClick={() => {
                              setNcCustomerId(cust.customerId);
                              setShowNewConnectionModal(true);
                            }}
                            className="text-xs font-semibold text-[#0D2A6C] dark:text-blue-400 hover:underline cursor-pointer"
                          >
                            + Link Connection
                          </button>
                        )}
                      </div>
                      <div className="space-y-2">
                        {custConns.map((cn) => (
                          <div key={cn.connectionId} className="text-xs py-2 border-b border-slate-100 dark:border-slate-800 last:border-0">
                            <p className="font-mono tabular-nums font-semibold text-slate-900 dark:text-white">
                              {cn.consumerNumber} · {cn.connectionType}
                            </p>
                            <p className="text-slate-500 dark:text-slate-400">
                              {cn.category} · KYC {cn.kycStatus} · App: {cn.appRegistrationStatus}
                            </p>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                );
              })()}
            </div>
          </div>
        </div>
      )}

      {activeSubTab === 'connections' && (
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="relative flex-1 max-w-md">
              <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={connSearch}
                onChange={(e) => setConnSearch(e.target.value)}
                placeholder="Search Consumer No, LPG ID, CRM Customer ID, Mobile..."
                className="w-full pl-9 pr-3 py-2 text-xs rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
              />
            </div>
            {canWrite && (
              <button
                type="button"
                onClick={() => setShowNewConnectionModal(true)}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-[#0D2A6C] hover:bg-[#0A225F] text-white text-xs font-semibold cursor-pointer whitespace-nowrap"
              >
                <Plus className="h-3.5 w-3.5" /> Add LPG Connection
              </button>
            )}
          </div>

          <p className="text-xs text-slate-600 dark:text-slate-400 flex items-center gap-1.5">
            <ShieldAlert className="h-4 w-4 text-amber-600 shrink-0" />
            Multiple connections allowed per CRM customer. Notice <span className="font-mono">Farida Khatun (Demo)</span> owns 2 connections, and <span className="font-mono">9800000101</span> is shared by two separate family CRM customers. No IndianOil password, OTP, MPIN, or PIN is ever collected.
          </p>

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-4 py-2.5 font-semibold">Consumer No.</th>
                    <th className="px-4 py-2.5 font-semibold">CRM Customer</th>
                    <th className="px-4 py-2.5 font-semibold">Type / Category</th>
                    <th className="px-4 py-2.5 font-semibold">Distributor</th>
                    <th className="px-4 py-2.5 font-semibold">KYC</th>
                    <th className="px-4 py-2.5 font-semibold">App Registration (No Creds)</th>
                    <th className="px-4 py-2.5 font-semibold">Last Delivered</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredConnections.map((cn) => {
                    const cust = customerMap.get(cn.customerId);
                    const dist = distributorMap.get(cn.distributorId);
                    return (
                      <tr key={cn.connectionId} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="px-4 py-2.5 font-mono tabular-nums font-semibold text-slate-900 dark:text-white">
                          {cn.consumerNumber}
                          <div className="text-[11px] font-normal text-slate-500">{cn.lpgId}</div>
                        </td>
                        <td className="px-4 py-2.5">
                          <div className="font-medium text-slate-900 dark:text-white">{cust?.fullName}</div>
                          <div className="font-mono tabular-nums text-[11px] text-slate-500">
                            {cn.customerId} · {cust?.mobile}
                          </div>
                        </td>
                        <td className="px-4 py-2.5 text-slate-700 dark:text-slate-300">
                          {cn.connectionType} · {cn.category}
                        </td>
                        <td className="px-4 py-2.5 text-slate-700 dark:text-slate-300">{dist?.name ?? cn.distributorId}</td>
                        <td className="px-4 py-2.5 font-medium text-slate-800 dark:text-slate-200">{cn.kycStatus}</td>
                        <td className="px-4 py-2.5 text-slate-700 dark:text-slate-300">
                          <div className="font-medium">{cn.appRegistrationStatus}</div>
                          <div className="text-[11px] text-slate-500">{cn.appRegisteredMobileNote}</div>
                        </td>
                        <td className="px-4 py-2.5 font-mono tabular-nums text-slate-700 dark:text-slate-300">
                          {cn.lastDeliveredDate ?? '—'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {activeSubTab === 'bookings' && (
        <div className="space-y-4">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2 flex-1">
              <div className="relative flex-1 min-w-[220px] max-w-sm">
                <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={bookingSearch}
                  onChange={(e) => setBookingSearch(e.target.value)}
                  placeholder="Search Internal Ref, Official Ref, Customer..."
                  className="w-full pl-9 pr-3 py-2 text-xs rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                />
              </div>
              <div className="flex items-center gap-1 bg-slate-100 dark:bg-slate-800 p-1 rounded-md">
                {['ALL', 'Pending Verification', 'Draft', 'Delivered', 'Cancelled'].map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setBookingStatusFilter(st)}
                    className={`px-2.5 py-1 text-xs font-medium rounded cursor-pointer whitespace-nowrap ${
                      bookingStatusFilter === st
                        ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                        : 'text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    {st}
                  </button>
                ))}
              </div>
            </div>
            {canWrite && (
              <button
                type="button"
                onClick={() => setShowNewBookingModal(true)}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-[#0D2A6C] hover:bg-[#0A225F] text-white text-xs font-semibold cursor-pointer whitespace-nowrap"
              >
                <Plus className="h-3.5 w-3.5" /> New Booking
              </button>
            )}
          </div>

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-4 py-2.5 font-semibold">Internal ERP Ref</th>
                    <th className="px-4 py-2.5 font-semibold">Official IndianOil Ref</th>
                    <th className="px-4 py-2.5 font-semibold">Customer / Consumer No.</th>
                    <th className="px-4 py-2.5 font-semibold">Dates</th>
                    <th className="px-4 py-2.5 font-semibold">Status</th>
                    <th className="px-4 py-2.5 font-semibold text-right">Cylinder + Fee</th>
                    <th className="px-4 py-2.5 font-semibold text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredBookings.map((b) => {
                    const cust = customerMap.get(b.customerId);
                    const conn = connectionMap.get(b.connectionId);
                    return (
                      <tr key={b.bookingId} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="px-4 py-2.5 font-mono tabular-nums font-semibold text-slate-900 dark:text-white">
                          {b.internalErpRef}
                        </td>
                        <td className="px-4 py-2.5">
                          <div className="font-mono tabular-nums text-slate-800 dark:text-slate-200">
                            {b.officialBookingRef || '—'}
                          </div>
                          <div className="text-[11px] text-amber-700 dark:text-amber-400">
                            {b.refVerificationStatus}
                          </div>
                        </td>
                        <td className="px-4 py-2.5">
                          <div className="font-medium text-slate-900 dark:text-white">{cust?.fullName}</div>
                          <div className="font-mono text-[11px] text-slate-500">{conn?.consumerNumber}</div>
                        </td>
                        <td className="px-4 py-2.5 font-mono tabular-nums text-slate-700 dark:text-slate-300">
                          B: {b.bookingDate}
                          <div className="text-[11px] text-slate-500">D: {b.deliveryDate ?? 'Pending'}</div>
                        </td>
                        <td className="px-4 py-2.5 font-semibold text-slate-900 dark:text-white">{b.status}</td>
                        <td className="px-4 py-2.5 text-right font-mono tabular-nums text-slate-900 dark:text-white">
                          ₹{b.cylinderAmount} + ₹{b.serviceFee}
                          <div className="text-[11px] text-slate-500">{b.paymentMode}</div>
                        </td>
                        <td className="px-4 py-2.5 text-right whitespace-nowrap">
                          {canWrite && b.status !== 'Delivered' && b.status !== 'Cancelled' ? (
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => onUpdateBookingStatus(b.bookingId, 'Delivered', DEMO_TODAY)}
                                className="px-2 py-1 text-[11px] font-semibold rounded bg-emerald-700 text-white hover:bg-emerald-800 cursor-pointer"
                              >
                                Mark Delivered
                              </button>
                              <button
                                type="button"
                                onClick={() => onUpdateBookingStatus(b.bookingId, 'Cancelled', null)}
                                className="px-2 py-1 text-[11px] font-semibold rounded border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <span className="text-[11px] text-slate-400">Locked / View</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {activeSubTab === 'booking-ref' && (
        <div className="space-y-4">
          <div className="bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 rounded-lg px-4 py-3 text-xs text-slate-700 dark:text-slate-300">
            <strong>Strict Reference Separation:</strong> Internal ERP Ref (<span className="font-mono">LPG-2026-27-XXXXXX</span>) and Official IndianOil Booking Reference are stored in separate columns. Missing or unconfirmed official references always remain labeled <strong>Pending Verification</strong>.
          </div>
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-4 py-2.5 font-semibold">Internal ERP Ref</th>
                    <th className="px-4 py-2.5 font-semibold">Customer</th>
                    <th className="px-4 py-2.5 font-semibold">Official IndianOil Booking Ref</th>
                    <th className="px-4 py-2.5 font-semibold">Verification Status</th>
                    <th className="px-4 py-2.5 font-semibold text-right">Verify / Update</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {bookings.map((b) => {
                    const cust = customerMap.get(b.customerId);
                    const draft = refDrafts[b.bookingId] ?? b.officialBookingRef;
                    return (
                      <tr key={b.bookingId}>
                        <td className="px-4 py-2.5 font-mono tabular-nums font-semibold text-slate-900 dark:text-white">
                          {b.internalErpRef}
                        </td>
                        <td className="px-4 py-2.5 text-slate-800 dark:text-slate-200">{cust?.fullName}</td>
                        <td className="px-4 py-2.5">
                          <input
                            type="text"
                            disabled={!canWrite}
                            value={draft}
                            onChange={(e) => setRefDrafts((prev) => ({ ...prev, [b.bookingId]: e.target.value }))}
                            placeholder="Enter official IndianOil ref..."
                            className="w-48 px-2.5 py-1.5 text-xs font-mono rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white disabled:opacity-60"
                          />
                        </td>
                        <td className="px-4 py-2.5 font-semibold text-slate-800 dark:text-slate-200">
                          {b.refVerificationStatus}
                        </td>
                        <td className="px-4 py-2.5 text-right whitespace-nowrap">
                          {canWrite ? (
                            <div className="inline-flex gap-1.5">
                              <button
                                type="button"
                                onClick={() => onUpdateBookingRef(b.bookingId, draft.trim(), draft.trim() ? 'Verified' : 'Pending Verification')}
                                className="px-2.5 py-1 rounded bg-[#0D2A6C] text-white text-[11px] font-semibold cursor-pointer"
                              >
                                Verify
                              </button>
                              <button
                                type="button"
                                onClick={() => onUpdateBookingRef(b.bookingId, draft.trim(), 'Mismatch')}
                                className="px-2.5 py-1 rounded border border-red-300 text-red-700 dark:text-red-400 text-[11px] font-semibold cursor-pointer"
                              >
                                Flag Mismatch
                              </button>
                            </div>
                          ) : (
                            <span className="text-[11px] text-slate-400">Read-only</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {activeSubTab === 'deliveries' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Delivery Register</h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">Tracks filled cylinder out-serial and empty return serial per booking.</p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="px-4 py-2.5 font-semibold">Delivery ID</th>
                  <th className="px-4 py-2.5 font-semibold">Customer / Consumer No.</th>
                  <th className="px-4 py-2.5 font-semibold">Date</th>
                  <th className="px-4 py-2.5 font-semibold">Out / Return Serial</th>
                  <th className="px-4 py-2.5 font-semibold">Staff</th>
                  <th className="px-4 py-2.5 font-semibold">Status</th>
                  <th className="px-4 py-2.5 font-semibold text-right">Update</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {deliveries.map((d) => (
                  <tr key={d.deliveryId}>
                    <td className="px-4 py-2.5 font-mono tabular-nums font-semibold text-slate-900 dark:text-white">{d.deliveryId}</td>
                    <td className="px-4 py-2.5">
                      <div className="font-medium text-slate-900 dark:text-white">{d.customerName}</div>
                      <div className="font-mono text-[11px] text-slate-500">{d.consumerNumber}</div>
                    </td>
                    <td className="px-4 py-2.5 font-mono tabular-nums text-slate-700 dark:text-slate-300">{d.deliveryDate}</td>
                    <td className="px-4 py-2.5 font-mono text-slate-700 dark:text-slate-300">
                      Out: {d.cylinderSerialOut}
                      <div className="text-[11px] text-slate-500">In: {d.cylinderSerialIn}</div>
                    </td>
                    <td className="px-4 py-2.5 text-slate-700 dark:text-slate-300">{d.deliveryStaff}</td>
                    <td className="px-4 py-2.5 font-semibold text-slate-900 dark:text-white">{d.status}</td>
                    <td className="px-4 py-2.5 text-right">
                      {canWrite && d.status !== 'Delivered' ? (
                        <button
                          type="button"
                          onClick={() => onUpdateDeliveryStatus(d.deliveryId, 'Delivered', `IND-14K-${Math.floor(10000 + Math.random() * 89999)}`, `IND-14K-${Math.floor(10000 + Math.random() * 89999)}`)}
                          className="px-2.5 py-1 rounded bg-emerald-700 text-white text-[11px] font-semibold cursor-pointer whitespace-nowrap"
                        >
                          Complete Delivery
                        </button>
                      ) : (
                        <span className="text-[11px] text-slate-400">Logged</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {activeSubTab === 'reminders' && (
        <div className="space-y-6">
          <form onSubmit={handleSaveRule} className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
                  <CalendarClock className="h-4 w-4 text-[#0D2A6C] dark:text-blue-400" />
                  Admin-Configurable Reminder Engine (Live Recalculation Preview)
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Draft and Cancelled bookings are strictly excluded and NEVER reset a customer’s refill cycle.
                </p>
              </div>
              <span className="text-xs font-mono text-slate-600 dark:text-slate-300">
                Active: v{currentRule.version} · {role}
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Calculation Basis</label>
                <div className="flex gap-1 bg-slate-100 dark:bg-slate-800 p-1 rounded-md">
                  {(['Booking Date', 'Delivery Date'] as const).map((basis) => (
                    <button
                      key={basis}
                      type="button"
                      onClick={() => setRuleBasis(basis)}
                      className={`flex-1 py-1.5 px-2 rounded font-medium cursor-pointer whitespace-nowrap ${
                        ruleBasis === basis ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm' : 'text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      {basis === 'Booking Date' ? 'A: Booking' : 'B: Delivery'}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Interval (Days)</label>
                <div className="flex items-center gap-1.5">
                  {(['25', '45', 'custom'] as const).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => setRuleIntervalMode(mode)}
                      className={`px-2.5 py-1.5 rounded border cursor-pointer ${
                        ruleIntervalMode === mode
                          ? 'border-[#0D2A6C] bg-[#0D2A6C] text-white'
                          : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                      }`}
                    >
                      {mode === 'custom' ? 'Custom' : `${mode}d`}
                    </button>
                  ))}
                  {ruleIntervalMode === 'custom' && (
                    <input
                      type="number"
                      min={1}
                      max={180}
                      value={ruleIntervalCustom}
                      onChange={(e) => setRuleIntervalCustom(e.target.value)}
                      className="w-16 px-2 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono tabular-nums"
                    />
                  )}
                </div>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Advance Notice (Days)</label>
                <div className="flex items-center gap-1">
                  {(['3', '7', '10', 'custom'] as const).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => setRuleAdvanceMode(mode)}
                      className={`px-2 py-1.5 rounded border cursor-pointer ${
                        ruleAdvanceMode === mode
                          ? 'border-[#0D2A6C] bg-[#0D2A6C] text-white'
                          : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                      }`}
                    >
                      {mode === 'custom' ? 'C' : `${mode}d`}
                    </button>
                  ))}
                  {ruleAdvanceMode === 'custom' && (
                    <input
                      type="number"
                      min={0}
                      max={30}
                      value={ruleAdvanceCustom}
                      onChange={(e) => setRuleAdvanceCustom(e.target.value)}
                      className="w-14 px-2 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono tabular-nums"
                    />
                  )}
                </div>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Scope &amp; Effective Date</label>
                <div className="flex gap-1.5">
                  <select
                    value={ruleScope}
                    onChange={(e) => setRuleScope(e.target.value as LpgReminderRule['scope'])}
                    className="flex-1 px-2 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                  >
                    <option>All Domestic</option>
                    <option>All Connections</option>
                    <option>Ujjwala Only</option>
                    <option>Commercial Only</option>
                  </select>
                  <input
                    type="date"
                    value={ruleEffectiveDate}
                    onChange={(e) => setRuleEffectiveDate(e.target.value)}
                    className="w-32 px-2 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                  />
                </div>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center gap-3">
              <input
                type="text"
                value={ruleReason}
                onChange={(e) => setRuleReason(e.target.value)}
                placeholder="Reason for new rule version (required for audit history)..."
                className="flex-1 px-3 py-2 text-xs rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
              />
              <button
                type="submit"
                disabled={!isAdminOrManager}
                className="px-4 py-2 rounded-md bg-[#0D2A6C] hover:bg-[#0A225F] disabled:opacity-50 text-white text-xs font-semibold cursor-pointer whitespace-nowrap"
              >
                Save New Rule Version
              </button>
            </div>
            {ruleMessage && (
              <p className="text-xs font-medium text-emerald-700 dark:text-emerald-400 flex items-center gap-1.5">
                <CheckCircle2 className="h-3.5 w-3.5" /> {ruleMessage}
              </p>
            )}
          </form>

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                Recalculated Due Dates ({ruleBasis} + {effectiveInterval}d, notify {effectiveAdvance}d prior)
              </h3>
              <span className="text-xs text-slate-500">Demo Today: {DEMO_TODAY}</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-4 py-2.5 font-semibold">Consumer / Customer</th>
                    <th className="px-4 py-2.5 font-semibold">Basis Date</th>
                    <th className="px-4 py-2.5 font-semibold">Remind On</th>
                    <th className="px-4 py-2.5 font-semibold">Due Date</th>
                    <th className="px-4 py-2.5 font-semibold">Status</th>
                    <th className="px-4 py-2.5 font-semibold">Draft/Cancelled Guard</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {reminderRows.map((row) => (
                    <tr key={row.conn.connectionId}>
                      <td className="px-4 py-2.5">
                        <div className="font-medium text-slate-900 dark:text-white">{row.customerName}</div>
                        <div className="font-mono text-[11px] text-slate-500">{row.conn.consumerNumber}</div>
                      </td>
                      <td className="px-4 py-2.5 font-mono tabular-nums text-slate-700 dark:text-slate-300">{row.baseDate}</td>
                      <td className="px-4 py-2.5 font-mono tabular-nums text-slate-700 dark:text-slate-300">{row.remindDate}</td>
                      <td className="px-4 py-2.5 font-mono tabular-nums font-semibold text-slate-900 dark:text-white">{row.dueDate}</td>
                      <td className="px-4 py-2.5 font-semibold">
                        <span
                          className={
                            row.stateLabel === 'Overdue'
                              ? 'text-[#DC2626] dark:text-red-400'
                              : row.stateLabel === 'Due Soon'
                              ? 'text-amber-700 dark:text-amber-400'
                              : 'text-emerald-700 dark:text-emerald-400'
                          }
                        >
                          {row.stateLabel} ({row.daysUntilDue >= 0 ? `in ${row.daysUntilDue}d` : `${Math.abs(row.daysUntilDue)}d late`})
                        </span>
                      </td>
                      <td className="px-4 py-2.5 text-slate-600 dark:text-slate-400">
                        {row.ignoredDraftCancelledCount > 0
                          ? `Ignored ${row.ignoredDraftCancelledCount} Draft/Cancelled`
                          : 'No skipped entries'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white mb-3">Rule Version History</h3>
            <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
              {reminderRules.map((r) => (
                <div key={r.version} className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-1">
                  <div>
                    <span className="font-mono font-semibold text-slate-900 dark:text-white">v{r.version}</span>
                    <span className="mx-1.5 text-slate-400">·</span>
                    <span className="text-slate-700 dark:text-slate-300">
                      {r.basis}, {r.intervalDays}d interval, {r.advanceDays}d advance ({r.scope})
                    </span>
                    <p className="text-slate-500 dark:text-slate-400 mt-0.5">{r.reason}</p>
                  </div>
                  <div className="text-slate-500 font-mono tabular-nums shrink-0">
                    Eff. {r.effectiveDate} · {r.updatedBy}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Modal: Add LPG Connection */}
      {showNewConnectionModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <form
            onSubmit={handleSubmitConnection}
            className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg max-w-lg w-full p-5 space-y-4 shadow-xl"
          >
            <div className="flex items-start justify-between">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white">Link New LPG Connection (Demo)</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">Reuses existing CRM Customer Master — NO credentials collected.</p>
              </div>
              <button type="button" onClick={() => setShowNewConnectionModal(false)} className="text-xs text-slate-500 hover:text-slate-800 cursor-pointer">
                Close
              </button>
            </div>
            {ncError && (
              <div className="p-2.5 rounded bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300 flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0" /> {ncError}
              </div>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div className="sm:col-span-2">
                <label className="block font-semibold mb-1 text-slate-700 dark:text-slate-300">Existing CRM Customer</label>
                <select
                  value={ncCustomerId}
                  onChange={(e) => setNcCustomerId(e.target.value)}
                  className="w-full px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                >
                  {customers.map((c) => (
                    <option key={c.customerId} value={c.customerId}>
                      {c.fullName} ({c.customerId} · {c.mobile})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold mb-1 text-slate-700 dark:text-slate-300">Consumer Number *</label>
                <input
                  type="text"
                  value={ncConsumerNo}
                  onChange={(e) => setNcConsumerNo(e.target.value)}
                  placeholder="e.g. IO-712405-00999"
                  className="w-full px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-slate-900 dark:text-white"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1 text-slate-700 dark:text-slate-300">17-Digit LPG ID (Optional)</label>
                <input
                  type="text"
                  value={ncLpgId}
                  onChange={(e) => setNcLpgId(e.target.value)}
                  placeholder="100000000000..."
                  className="w-full px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-slate-900 dark:text-white"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1 text-slate-700 dark:text-slate-300">Connection Type</label>
                <select
                  value={ncType}
                  onChange={(e) => setNcType(e.target.value as LpgConnection['connectionType'])}
                  className="w-full px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                >
                  <option>Domestic 14.2 kg</option>
                  <option>Domestic 5 kg</option>
                  <option>Commercial 19 kg</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold mb-1 text-slate-700 dark:text-slate-300">Category</label>
                <select
                  value={ncCategory}
                  onChange={(e) => setNcCategory(e.target.value as LpgConnection['category'])}
                  className="w-full px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                >
                  <option>General</option>
                  <option>Ujjwala</option>
                  <option>Commercial</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold mb-1 text-slate-700 dark:text-slate-300">Distributor</label>
                <select
                  value={ncDistId}
                  onChange={(e) => setNcDistId(e.target.value)}
                  className="w-full px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                >
                  {distributors.map((d) => (
                    <option key={d.distributorId} value={d.distributorId}>
                      {d.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold mb-1 text-slate-700 dark:text-slate-300">SV Number</label>
                <input
                  type="text"
                  value={ncSvNo}
                  onChange={(e) => setNcSvNo(e.target.value)}
                  placeholder="SV-2026-..."
                  className="w-full px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-slate-900 dark:text-white"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block font-semibold mb-1 text-slate-700 dark:text-slate-300">IndianOil App Registration Status</label>
                <select
                  value={ncAppStatus}
                  onChange={(e) => setNcAppStatus(e.target.value as LpgConnection['appRegistrationStatus'])}
                  className="w-full px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                >
                  <option>Registered</option>
                  <option>Assisted Setup Pending</option>
                  <option>Not Using App</option>
                </select>
                <p className="mt-1 text-[11px] text-slate-500">Security lock: Password, OTP, MPIN, PIN, and access token fields are intentionally omitted.</p>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
              <button type="button" onClick={() => setShowNewConnectionModal(false)} className="px-3 py-2 text-xs font-semibold rounded border border-slate-300 dark:border-slate-700 cursor-pointer">
                Cancel
              </button>
              <button type="submit" className="px-4 py-2 text-xs font-semibold rounded bg-[#0D2A6C] text-white hover:bg-[#0A225F] cursor-pointer">
                Save Demo Connection
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal: New Booking */}
      {showNewBookingModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <form
            onSubmit={handleSubmitBooking}
            className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg max-w-lg w-full p-5 space-y-4 shadow-xl"
          >
            <div className="flex items-start justify-between">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white">New Refill Booking (Demo)</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">Generates a separate Internal ERP Ref; Official Ref stays Pending Verification if blank.</p>
              </div>
              <button type="button" onClick={() => setShowNewBookingModal(false)} className="text-xs text-slate-500 hover:text-slate-800 cursor-pointer">
                Close
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div className="sm:col-span-2">
                <label className="block font-semibold mb-1 text-slate-700 dark:text-slate-300">LPG Connection</label>
                <select
                  value={nbConnId}
                  onChange={(e) => setNbConnId(e.target.value)}
                  className="w-full px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                >
                  {connections.map((cn) => (
                    <option key={cn.connectionId} value={cn.connectionId}>
                      {cn.consumerNumber} · {customerMap.get(cn.customerId)?.fullName} ({cn.connectionType})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold mb-1 text-slate-700 dark:text-slate-300">Official IndianOil Ref (Optional)</label>
                <input
                  type="text"
                  value={nbOfficialRef}
                  onChange={(e) => setNbOfficialRef(e.target.value)}
                  placeholder="Leave blank if unverified"
                  className="w-full px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-slate-900 dark:text-white"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1 text-slate-700 dark:text-slate-300">Booking Status</label>
                <select
                  value={nbStatus}
                  onChange={(e) => setNbStatus(e.target.value as BookingStatus)}
                  className="w-full px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                >
                  <option>Pending Verification</option>
                  <option>Draft</option>
                  <option>Booked</option>
                  <option>Delivered</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold mb-1 text-slate-700 dark:text-slate-300">Cylinder Value (₹)</label>
                <input
                  type="number"
                  min={0}
                  value={nbCylAmount}
                  onChange={(e) => setNbCylAmount(e.target.value)}
                  className="w-full px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono tabular-nums text-slate-900 dark:text-white"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1 text-slate-700 dark:text-slate-300">Local Shop Fee (₹, configurable)</label>
                <input
                  type="number"
                  min={0}
                  value={nbServiceFee}
                  onChange={(e) => setNbServiceFee(e.target.value)}
                  className="w-full px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono tabular-nums text-slate-900 dark:text-white"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1 text-slate-700 dark:text-slate-300">Payment Mode</label>
                <select
                  value={nbPayMode}
                  onChange={(e) => setNbPayMode(e.target.value as LpgBooking['paymentMode'])}
                  className="w-full px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                >
                  <option>Cash</option>
                  <option>UPI</option>
                  <option>Card</option>
                  <option>Due</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold mb-1 text-slate-700 dark:text-slate-300">Notes</label>
                <input
                  type="text"
                  value={nbNotes}
                  onChange={(e) => setNbNotes(e.target.value)}
                  placeholder="Optional counter note"
                  className="w-full px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
              <button type="button" onClick={() => setShowNewBookingModal(false)} className="px-3 py-2 text-xs font-semibold rounded border border-slate-300 dark:border-slate-700 cursor-pointer">
                Cancel
              </button>
              <button type="submit" className="px-4 py-2 text-xs font-semibold rounded bg-[#0D2A6C] text-white hover:bg-[#0A225F] cursor-pointer">
                Create Demo Booking
              </button>
            </div>
          </form>
        </div>
      )}
    </>
  );
};
