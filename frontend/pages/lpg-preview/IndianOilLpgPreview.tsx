import React, { useMemo, useState } from 'react';
import {
  BarChart3,
  Briefcase,
  ChevronRight,
  FileText,
  Flame,
  LayoutDashboard,
  Menu,
  Moon,
  Plus,
  Printer,
  Settings,
  Sun,
  Users,
  X,
} from 'lucide-react';
import {
  INITIAL_AUDIT_LOGS,
  INITIAL_BOOKINGS,
  INITIAL_CASH_REGISTER,
  INITIAL_CATALOG,
  INITIAL_COMPLAINTS,
  INITIAL_CONNECTIONS,
  INITIAL_DELIVERIES,
  INITIAL_DISTRIBUTORS,
  INITIAL_FOLLOWUPS,
  INITIAL_NOTIFICATIONS,
  INITIAL_PAYMENTS,
  INITIAL_REMINDER_RULES,
  INITIAL_REPLACEMENTS,
  MOCK_CRM_CUSTOMERS,
} from './mockData';
import { LpgPreviewTabsA } from './LpgPreviewTabsA';
import { LpgPreviewTabsB } from './LpgPreviewTabsB';
import { LpgPreviewTabsC } from './LpgPreviewTabsC';
import {
  BookingStatus,
  LpgAuditEntry,
  LpgBooking,
  LpgCashRegisterState,
  LpgComplaint,
  LpgConnection,
  LpgDelivery,
  LpgFollowUp,
  LpgMainNavId,
  LpgNotificationPreview,
  LpgPaymentEntry,
  LpgPreviewRole,
  LpgReminderRule,
  LpgReplacement,
  LpgSubTabId,
} from './types';

// Exact mandatory 7-item main sidebar order — NO separate AI Assistant top-level menu!
const MAIN_SIDEBAR_ITEMS: Array<{
  id: LpgMainNavId;
  label: string;
  icon: React.FC<{ className?: string }>;
  note: string;
}> = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard, note: 'Existing ERP Dashboard (preserved unchanged in live app).' },
  { id: 'crm', label: 'Existing Customer CRM', icon: Users, note: 'Single Customer Master (MCC-YYYY-YY-NNNNNN). LPG reuses this master without duplicating registrations.' },
  { id: 'operation', label: 'Operation', icon: Briefcase, note: 'Existing ERP Operations (Services, Appointments, Annapurna Yojana, Feedback & Rewards, WBSEDCL).' },
  { id: 'application', label: 'Application', icon: FileText, note: 'Existing ERP Application workflows and queues (preserved unchanged).' },
  { id: 'lpg', label: 'IndianOil LPG Management', icon: Flame, note: 'Standalone top-level module immediately AFTER Application. Includes AI Assistant as Sub-Tab 16.' },
  { id: 'reports', label: 'Reports', icon: BarChart3, note: 'Existing Reports & BI Center (BIZ_LPG_REPORT remains gated until Phase 5 approval).' },
  { id: 'settings', label: 'Settings', icon: Settings, note: 'Existing Master Settings, RBAC, and System Architecture.' },
];

// All 19 horizontal Sub-Tabs inside IndianOil LPG Management
const LPG_SUB_TABS: Array<{ id: LpgSubTabId; label: string }> = [
  { id: 'overview', label: 'Overview' },
  { id: 'consumers', label: 'Consumer Management' },
  { id: 'connections', label: 'LPG Connections' },
  { id: 'bookings', label: 'Booking Management' },
  { id: 'booking-ref', label: 'Booking Reference' },
  { id: 'deliveries', label: 'Delivery Management' },
  { id: 'reminders', label: 'LPG Reminders' },
  { id: 'followups', label: 'Follow-up Management' },
  { id: 'services-products', label: 'Services & Products' },
  { id: 'replacements', label: 'Product Replacement' },
  { id: 'payments', label: 'Payment & Due' },
  { id: 'cash-register', label: 'Daily Cash Register' },
  { id: 'passbook', label: 'Digital Passbook' },
  { id: 'distributors', label: 'Distributor Management' },
  { id: 'complaints', label: 'Complaints & Feedback' },
  { id: 'ai-assistant', label: 'AI Assistant' },
  { id: 'reports', label: 'Reports' },
  { id: 'settings', label: 'Settings' },
  { id: 'audit-logs', label: 'Audit Logs' },
];

interface IndianOilLpgPreviewProps {
  onExit: () => void;
}

export const IndianOilLpgPreview: React.FC<IndianOilLpgPreviewProps> = ({ onExit }) => {
  const [activeNav, setActiveNav] = useState<LpgMainNavId>('lpg');
  const [activeSubTab, setActiveSubTab] = useState<LpgSubTabId>('overview');
  const [role, setRole] = useState<LpgPreviewRole>('ADMIN');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [isDark, setIsDark] = useState(() => document.documentElement.classList.contains('dark'));
  const [noticeBanner, setNoticeBanner] = useState<string>('');

  // Shared local DEMO state (zero Firebase/API calls)
  const [customers] = useState(MOCK_CRM_CUSTOMERS);
  const [distributors] = useState(INITIAL_DISTRIBUTORS);
  const [connections, setConnections] = useState<LpgConnection[]>(INITIAL_CONNECTIONS);
  const [bookings, setBookings] = useState<LpgBooking[]>(INITIAL_BOOKINGS);
  const [deliveries, setDeliveries] = useState<LpgDelivery[]>(INITIAL_DELIVERIES);
  const [reminderRules, setReminderRules] = useState<LpgReminderRule[]>(INITIAL_REMINDER_RULES);
  const [followUps, setFollowUps] = useState<LpgFollowUp[]>(INITIAL_FOLLOWUPS);
  const [catalog, setCatalog] = useState(INITIAL_CATALOG);
  const [replacements, setReplacements] = useState<LpgReplacement[]>(INITIAL_REPLACEMENTS);
  const [payments, setPayments] = useState<LpgPaymentEntry[]>(INITIAL_PAYMENTS);
  const [cashRegister, setCashRegister] = useState<LpgCashRegisterState>(INITIAL_CASH_REGISTER);
  const [complaints, setComplaints] = useState<LpgComplaint[]>(INITIAL_COMPLAINTS);
  const [notifications, setNotifications] = useState<LpgNotificationPreview[]>(INITIAL_NOTIFICATIONS);
  const [auditLogs, setAuditLogs] = useState<LpgAuditEntry[]>(INITIAL_AUDIT_LOGS);

  const [showNewConnectionModal, setShowNewConnectionModal] = useState(false);
  const [showNewBookingModal, setShowNewBookingModal] = useState(false);

  const pushAudit = (action: string, entity: string, summary: string) => {
    setAuditLogs((prev) => [
      {
        auditId: `AUD-LPG-${String(prev.length + 1).padStart(3, '0')}`,
        timestamp: new Date().toISOString().slice(0, 16).replace('T', ' '),
        actor: `${role} Demo`,
        role,
        action,
        entity,
        summary,
      },
      ...prev,
    ]);
  };

  const toggleDark = () => {
    const next = !isDark;
    setIsDark(next);
    document.documentElement.classList.toggle('dark', next);
  };

  const handleAddConnection = (conn: LpgConnection) => {
    setConnections((prev) => [conn, ...prev]);
    pushAudit('CONNECTION_LINKED', conn.consumerNumber, `Linked ${conn.connectionType} to CRM customer ${conn.customerId}.`);
    setNoticeBanner(`Demo connection ${conn.consumerNumber} linked to ${conn.customerId} (local mock state only).`);
  };

  const handleAddBooking = (booking: LpgBooking) => {
    setBookings((prev) => [booking, ...prev]);
    if (booking.paidAmount > 0 && booking.paymentMode !== 'Due') {
      const cust = customers.find((c) => c.customerId === booking.customerId);
      setPayments((prev) => [
        {
          paymentId: `PAY-${String(prev.length + 1).padStart(3, '0')}`,
          erpReceiptNo: `MCR-2026-27-000${901 + prev.length}`,
          customerId: booking.customerId,
          customerName: cust?.fullName ?? booking.customerId,
          bookingId: booking.bookingId,
          category: 'Cylinder Value',
          amount: booking.cylinderAmount,
          mode: booking.paymentMode === 'Cash' ? 'Cash' : 'UPI',
          date: booking.bookingDate,
          recordedBy: `${role} Demo`,
          remarks: `Auto-posted demo entry from ${booking.internalErpRef}.`,
        },
        ...prev,
      ]);
    }
    pushAudit('BOOKING_CREATED', booking.internalErpRef, `Status ${booking.status}; Official Ref: ${booking.officialBookingRef || 'Pending Verification'}.`);
    setNoticeBanner(`Created demo booking ${booking.internalErpRef} (NOT saved to Firebase or IndianOil).`);
  };

  const handleUpdateBookingRef = (bookingId: string, officialRef: string, status: LpgBooking['refVerificationStatus']) => {
    setBookings((prev) =>
      prev.map((b) => (b.bookingId === bookingId ? { ...b, officialBookingRef: officialRef, refVerificationStatus: status } : b))
    );
    pushAudit('OFFICIAL_REF_UPDATED', bookingId, `Official ref set to "${officialRef || 'blank'}" (${status}).`);
  };

  const handleUpdateBookingStatus = (bookingId: string, status: BookingStatus, deliveryDate?: string | null) => {
    setBookings((prev) =>
      prev.map((b) => (b.bookingId === bookingId ? { ...b, status, deliveryDate: deliveryDate === undefined ? b.deliveryDate : deliveryDate } : b))
    );
    pushAudit('BOOKING_STATUS_CHANGED', bookingId, `Transitioned booking to ${status}.`);
  };

  const handleUpdateDeliveryStatus = (deliveryId: string, status: LpgDelivery['status'], serialOut: string, serialIn: string) => {
    setDeliveries((prev) =>
      prev.map((d) => (d.deliveryId === deliveryId ? { ...d, status, cylinderSerialOut: serialOut, cylinderSerialIn: serialIn } : d))
    );
    pushAudit('DELIVERY_UPDATED', deliveryId, `Status ${status} (Out: ${serialOut}, In: ${serialIn}).`);
  };

  const handleSaveReminderRule = (rule: Omit<LpgReminderRule, 'version' | 'updatedAt'>) => {
    setReminderRules((prev) => {
      const nextVersion = (prev[0]?.version ?? 0) + 1;
      pushAudit('RULE_VERSION_CREATED', `ReminderRule v${nextVersion}`, `${rule.basis}, ${rule.intervalDays}d interval, ${rule.advanceDays}d advance. Reason: ${rule.reason}`);
      return [
        { ...rule, version: nextVersion, updatedAt: new Date().toISOString().slice(0, 16).replace('T', ' ') },
        ...prev,
      ];
    });
  };

  const handleAddFollowUp = (fu: LpgFollowUp) => {
    setFollowUps((prev) => [fu, ...prev]);
    pushAudit('FOLLOWUP_LOGGED', fu.followUpId, `${fu.channel} · ${fu.outcome} for ${fu.customerName}.`);
  };

  const handleAdjustStock = (itemId: string, delta: number) => {
    setCatalog((prev) =>
      prev.map((item) =>
        item.itemId === itemId && item.stockQty !== null
          ? { ...item, stockQty: Math.max(0, item.stockQty + delta) }
          : item
      )
    );
    pushAudit('STOCK_ADJUSTED', itemId, `Demo stock delta ${delta > 0 ? `+${delta}` : delta}.`);
  };

  const handleAddReplacement = (rep: LpgReplacement) => {
    setReplacements((prev) => [rep, ...prev]);
    pushAudit('REPLACEMENT_LOCKED', rep.replacementId, `Immutable replacement ${rep.oldSerial} -> ${rep.newSerial} for ${rep.customerName}.`);
  };

  const handleAddPayment = (pay: LpgPaymentEntry) => {
    setPayments((prev) => [pay, ...prev]);
    pushAudit('PAYMENT_RECORDED', pay.erpReceiptNo, `${pay.category} ₹${pay.amount} via ${pay.mode}.`);
  };

  const handleUpdateComplaintStatus = (complaintId: string, status: LpgComplaint['status']) => {
    setComplaints((prev) => prev.map((c) => (c.complaintId === complaintId ? { ...c, status } : c)));
    pushAudit('COMPLAINT_UPDATED', complaintId, `Marked complaint ${status}.`);
  };

  const handleLogNotificationPreview = (entry: LpgNotificationPreview) => {
    setNotifications((prev) => [entry, ...prev]);
    pushAudit('NOTIFICATION_TESTED', entry.id, `${entry.channel} for ${entry.customerName}: ${entry.status}.`);
  };

  const activeSubTabMeta = useMemo(
    () => LPG_SUB_TABS.find((t) => t.id === activeSubTab) ?? LPG_SUB_TABS[0],
    [activeSubTab]
  );

  const activeNavMeta = useMemo(
    () => MAIN_SIDEBAR_ITEMS.find((n) => n.id === activeNav) ?? MAIN_SIDEBAR_ITEMS[4],
    [activeNav]
  );

  const canWrite = role === 'ADMIN' || role === 'MANAGER' || role === 'STAFF';
  const pendingRefCount = bookings.filter((b) => b.refVerificationStatus === 'Pending Verification').length;

  return (
    <div className="min-h-screen flex bg-[#F4F7FC] dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      {/* Mobile Sidebar Backdrop */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/50 lg:hidden"
          onClick={() => setMobileMenuOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Exact 7-Item Main Sidebar */}
      <aside
        className={`no-print fixed lg:sticky top-0 left-0 z-50 h-screen w-[264px] shrink-0 bg-[#0B132B] text-white flex flex-col border-r border-slate-800 transition-transform duration-200 ${
          mobileMenuOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'
        }`}
      >
        <div className="h-16 px-4 flex items-center justify-between border-b border-white/10">
          <div className="flex items-center gap-2.5 min-w-0">
            <img
              src="/assets/aistudio/LOGO_0da92117.png"
              alt="MUN COMPUTER"
              className="h-8 w-[58px] object-contain bg-white rounded p-0.5 shrink-0"
            />
            <div className="min-w-0">
              <p className="text-xs font-bold tracking-tight text-white truncate">MUN COMPUTER</p>
              <p className="text-[10px] text-amber-300 font-semibold truncate">LPG Preview (Demo)</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setMobileMenuOpen(false)}
            className="lg:hidden p-1.5 rounded hover:bg-white/10 cursor-pointer"
            aria-label="Close sidebar"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-1" aria-label="Proposed main sidebar order">
          <p className="px-3 pb-2 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Exact Main Sidebar Order (7)
          </p>
          {MAIN_SIDEBAR_ITEMS.map((item, idx) => {
            const Icon = item.icon;
            const isActive = item.id === activeNav;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setActiveNav(item.id);
                  setMobileMenuOpen(false);
                }}
                className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-md text-xs font-medium transition-colors cursor-pointer text-left ${
                  isActive
                    ? 'bg-[#0D2A6C] text-white font-semibold'
                    : 'text-slate-300 hover:bg-white/10 hover:text-white'
                }`}
              >
                <span className="font-mono text-[10px] text-slate-400 w-3 shrink-0">{idx + 1}.</span>
                <Icon className="h-4 w-4 shrink-0" />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-3 border-t border-white/10 text-[11px] text-slate-400 space-y-2">
          <p className="leading-snug">
            No separate AI Assistant top-level menu. AI Assistant is Sub-Tab 16 inside IndianOil LPG Management.
          </p>
          <button
            type="button"
            onClick={onExit}
            className="w-full py-2 px-3 rounded-md bg-white/10 hover:bg-white/20 text-white text-xs font-semibold cursor-pointer"
          >
            Return to Live ERP
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Mandatory Unmistakable DEMO Banner */}
        <div className="no-print bg-[#E61C24] text-white px-4 py-1.5 text-[11px] font-semibold flex flex-wrap items-center justify-between gap-2">
          <span>
            DEMO / NOT LIVE / MOCK DATA ONLY — Interactive architecture preview. Zero changes saved to Firebase, IndianOil, or production ERP.
          </span>
          <span className="font-mono">Phase 3 Preview · Awaiting Owner Approval</span>
        </div>

        {/* Single-Row Top Bar */}
        <header className="no-print h-14 px-4 sm:px-6 lg:px-8 bg-white dark:bg-[#0B132B] border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-2 rounded hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              aria-label="Open menu"
            >
              <Menu className="h-4 w-4" />
            </button>
            <div className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400 truncate">
              <span className="font-semibold text-slate-900 dark:text-white whitespace-nowrap">{activeNavMeta.label}</span>
              {activeNav === 'lpg' && (
                <>
                  <ChevronRight className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{activeSubTabMeta.label}</span>
                </>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <label className="hidden sm:inline-flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300">
              <span>Role:</span>
              <select
                value={role}
                onChange={(e) => setRole(e.target.value as LpgPreviewRole)}
                className="px-2 py-1 text-xs font-semibold rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
              >
                <option value="ADMIN">ADMIN</option>
                <option value="MANAGER">MANAGER</option>
                <option value="STAFF">STAFF</option>
                <option value="AUDITOR">AUDITOR</option>
              </select>
            </label>
            <button
              type="button"
              onClick={toggleDark}
              className="p-2 rounded-md border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              aria-label="Toggle color theme"
            >
              {isDark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
            <button
              type="button"
              onClick={onExit}
              className="px-3 py-1.5 text-xs font-semibold rounded-md border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
            >
              Exit Preview
            </button>
          </div>
        </header>

        {activeNav !== 'lpg' ? (
          <main className="flex-1 p-6 lg:p-8 max-w-4xl">
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-6 space-y-4">
              <p className="text-xs font-semibold text-amber-700 dark:text-amber-400">DEMO SIDEBAR PREVIEW</p>
              <h1 className="text-xl font-bold text-slate-900 dark:text-white">{activeNavMeta.label}</h1>
              <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">{activeNavMeta.note}</p>
              <div className="flex flex-wrap gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setActiveNav('lpg')}
                  className="px-4 py-2 rounded-md bg-[#0D2A6C] text-white text-xs font-semibold cursor-pointer"
                >
                  Open IndianOil LPG Management
                </button>
                <button
                  type="button"
                  onClick={onExit}
                  className="px-4 py-2 rounded-md border border-slate-300 dark:border-slate-700 text-xs font-semibold cursor-pointer"
                >
                  Return to Live ERP
                </button>
              </div>
            </div>
          </main>
        ) : (
          <>
            {/* Hero Header Banner + KPI Strip + All 19 Horizontal Sub-Tabs */}
            <section className="no-print bg-white dark:bg-[#0B132B] border-b border-slate-200 dark:border-slate-800 shrink-0">
              <div className="bg-gradient-to-r from-[#06143D] via-[#0A225F] to-[#0D2A6C] text-white px-4 sm:px-6 lg:px-8 py-4">
                <div className="max-w-[1440px] mx-auto flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                  <div className="min-w-0">
                    <p className="text-[11px] font-semibold tracking-wide text-blue-200">
                      IndianOil LPG Management · {activeSubTabMeta.label} · Single CRM Master
                    </p>
                    <h1 className="mt-1 text-lg sm:text-xl font-bold tracking-tight text-white">
                      {activeSubTabMeta.label}
                    </h1>
                    <p className="mt-0.5 text-xs text-blue-100/85 tabular-nums">
                      {connections.length} Connections · {bookings.length} Bookings · {pendingRefCount} Pending Ref · Rule v{reminderRules[0].version} ({reminderRules[0].basis} +{reminderRules[0].intervalDays}d)
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {canWrite && (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            setActiveSubTab('connections');
                            setShowNewConnectionModal(true);
                          }}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-white/25 bg-white/10 hover:bg-white/20 text-xs font-semibold text-white cursor-pointer whitespace-nowrap"
                        >
                          <Plus className="h-3.5 w-3.5" /> Add Connection
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setActiveSubTab('bookings');
                            setShowNewBookingModal(true);
                          }}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#E61C24] hover:bg-red-700 text-xs font-semibold text-white cursor-pointer whitespace-nowrap"
                        >
                          <Plus className="h-3.5 w-3.5" /> New Booking
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => setActiveSubTab('passbook')}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-white/25 bg-white/10 hover:bg-white/20 text-xs font-semibold text-white cursor-pointer whitespace-nowrap"
                    >
                      <Printer className="h-3.5 w-3.5" /> Passbook
                    </button>
                  </div>
                </div>
              </div>

              {/* All 19 Horizontal Sub-Tabs */}
              <nav
                role="tablist"
                aria-label="IndianOil LPG Management 19 sub-tabs"
                className="px-4 sm:px-6 lg:px-8 max-w-[1440px] mx-auto flex items-center gap-1 overflow-x-auto whitespace-nowrap -mb-px"
              >
                {LPG_SUB_TABS.map((tab) => {
                  const isActive = tab.id === activeSubTab;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      onClick={() => setActiveSubTab(tab.id)}
                      className={`px-3 py-2.5 text-xs font-semibold border-b-2 transition-colors cursor-pointer shrink-0 whitespace-nowrap ${
                        isActive
                          ? 'border-[#E61C24] text-[#0D2A6C] dark:text-white bg-[#F4F7FC]/70 dark:bg-white/5'
                          : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-[#0B132B] dark:hover:text-white hover:border-slate-300 dark:hover:border-slate-600'
                      }`}
                    >
                      {tab.label}
                    </button>
                  );
                })}
              </nav>
            </section>

            {/* Active Sub-Tab Viewport */}
            <main className="flex-1 px-4 sm:px-6 lg:px-8 py-6 max-w-[1440px] w-full mx-auto space-y-4">
              {noticeBanner && (
                <div className="no-print bg-blue-50 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-900 rounded-md px-4 py-2.5 flex items-center justify-between gap-2 text-xs text-blue-900 dark:text-blue-200">
                  <span>{noticeBanner}</span>
                  <button type="button" onClick={() => setNoticeBanner('')} className="font-semibold underline cursor-pointer shrink-0">
                    Dismiss
                  </button>
                </div>
              )}

              <LpgPreviewTabsA
                activeSubTab={activeSubTab}
                role={role}
                customers={customers}
                connections={connections}
                bookings={bookings}
                deliveries={deliveries}
                distributors={distributors}
                reminderRules={reminderRules}
                onNavigateTab={setActiveSubTab}
                onAddConnection={handleAddConnection}
                onAddBooking={handleAddBooking}
                onUpdateBookingRef={handleUpdateBookingRef}
                onUpdateBookingStatus={handleUpdateBookingStatus}
                onUpdateDeliveryStatus={handleUpdateDeliveryStatus}
                onSaveReminderRule={handleSaveReminderRule}
                onOpenCrmNotice={(custId) =>
                  setNoticeBanner(
                    custId
                      ? `DEMO notice: Editing ${custId} redirects to Existing Customer CRM in production (no duplicate LPG edit form).`
                      : 'DEMO notice: Registering a new customer redirects to Existing Customer CRM in production (Single Customer Master).'
                  )
                }
                showNewConnectionModal={showNewConnectionModal}
                setShowNewConnectionModal={setShowNewConnectionModal}
                showNewBookingModal={showNewBookingModal}
                setShowNewBookingModal={setShowNewBookingModal}
              />

              <LpgPreviewTabsB
                activeSubTab={activeSubTab}
                role={role}
                customers={customers}
                connections={connections}
                bookings={bookings}
                followUps={followUps}
                catalog={catalog}
                replacements={replacements}
                payments={payments}
                cashRegister={cashRegister}
                onAddFollowUp={handleAddFollowUp}
                onAdjustStock={handleAdjustStock}
                onAddReplacement={handleAddReplacement}
                onAddPayment={handleAddPayment}
                onUpdateCashRegister={setCashRegister}
              />

              <LpgPreviewTabsC
                activeSubTab={activeSubTab}
                role={role}
                customers={customers}
                connections={connections}
                bookings={bookings}
                payments={payments}
                distributors={distributors}
                complaints={complaints}
                notifications={notifications}
                auditLogs={auditLogs}
                onUpdateComplaintStatus={handleUpdateComplaintStatus}
                onLogNotificationPreview={handleLogNotificationPreview}
              />
            </main>
          </>
        )}
      </div>
    </div>
  );
};
