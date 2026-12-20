import React, { useMemo, useState } from 'react';
import { Download, MessageSquare, Send, ShieldAlert, ShieldCheck } from 'lucide-react';
import {
  LpgAuditEntry,
  LpgBooking,
  LpgComplaint,
  LpgConnection,
  LpgDistributor,
  LpgNotificationPreview,
  LpgPaymentEntry,
  LpgPreviewRole,
  LpgSubTabId,
  MockCrmCustomer,
} from './types';

export interface TabsCProps {
  activeSubTab: LpgSubTabId;
  role: LpgPreviewRole;
  customers: MockCrmCustomer[];
  connections: LpgConnection[];
  bookings: LpgBooking[];
  payments: LpgPaymentEntry[];
  distributors: LpgDistributor[];
  complaints: LpgComplaint[];
  notifications: LpgNotificationPreview[];
  auditLogs: LpgAuditEntry[];
  onUpdateComplaintStatus: (complaintId: string, status: LpgComplaint['status']) => void;
  onLogNotificationPreview: (entry: LpgNotificationPreview) => void;
}

const DEMO_RBAC_MATRIX: Array<{ module: string; ADMIN: string; MANAGER: string; STAFF: string; AUDITOR: string }> = [
  { module: 'CRM Search (Read-Only Snapshot)', ADMIN: 'Allow', MANAGER: 'Allow', STAFF: 'Allow', AUDITOR: 'Allow' },
  { module: 'LPG Connections & Multi-Link', ADMIN: 'Full', MANAGER: 'Full', STAFF: 'Create/View', AUDITOR: 'Read-only' },
  { module: 'Bookings & Ref Verification', ADMIN: 'Full', MANAGER: 'Full', STAFF: 'Create/Verify', AUDITOR: 'Read-only' },
  { module: 'Reminder Rule Engine Config', ADMIN: 'Allow', MANAGER: 'Allow', STAFF: 'View only', AUDITOR: 'Read-only' },
  { module: 'Product Replacement (Immutable)', ADMIN: 'Append', MANAGER: 'Append', STAFF: 'Append', AUDITOR: 'Read-only' },
  { module: 'Payments & Daily Cash Register', ADMIN: 'Full', MANAGER: 'Full', STAFF: 'Record Cash', AUDITOR: 'Read-only' },
  { module: 'Settings & Audit Logs', ADMIN: 'Full', MANAGER: 'Limited', STAFF: 'Denied', AUDITOR: 'Read-only' },
];

export const LpgPreviewTabsC: React.FC<TabsCProps> = ({
  activeSubTab,
  role,
  customers,
  connections,
  bookings,
  payments,
  distributors,
  complaints,
  notifications,
  auditLogs,
  onUpdateComplaintStatus,
  onLogNotificationPreview,
}) => {
  const canWrite = role === 'ADMIN' || role === 'MANAGER' || role === 'STAFF';
  const [auditSearch, setAuditSearch] = useState('');
  const [aiQuery, setAiQuery] = useState('');
  const [aiHistory, setAiHistory] = useState<Array<{ q: string; a: string; citations: string[] }>>([
    {
      q: 'Which bookings are pending official IndianOil reference verification?',
      a: 'Based on the current DEMO preview dataset, 1 booking (BK-002 / LPG-2026-27-000102 for Subrata Ghosh (Demo)) is marked Pending Verification because no Official IndianOil Booking Reference has been verified yet. (Note: Live AI model is NOT connected in this preview.)',
      citations: ['BK-002', 'LPG-2026-27-000102'],
    },
  ]);

  const [ntfCustomerId, setNtfCustomerId] = useState(customers[0]?.customerId ?? '');
  const [ntfChannel, setNtfChannel] = useState<'SMS' | 'WhatsApp'>('WhatsApp');
  const [ntfTemplate, setNtfTemplate] = useState('Refill Reminder (3 days before due)');

  const filteredAudit = useMemo(() => {
    const q = auditSearch.trim().toLowerCase();
    if (!q) return auditLogs;
    return auditLogs.filter((l) =>
      [l.auditId, l.actor, l.role, l.action, l.entity, l.summary].some((v) => v.toLowerCase().includes(q))
    );
  }, [auditLogs, auditSearch]);

  const handleAiSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const q = aiQuery.trim();
    if (!q) return;
    const ql = q.toLowerCase();
    let answer = '';
    let citations: string[] = [];

    if (role === 'STAFF' && /cash|revenue|profit|audit|salary|margin/.test(ql)) {
      answer = 'Access restricted for STAFF role in this demo policy preview. Financial margin and full audit summaries require ADMIN, MANAGER, or AUDITOR permission.';
      citations = ['RBAC-POLICY'];
    } else if (/pending|ref|verify/.test(ql)) {
      const pending = bookings.filter((b) => b.refVerificationStatus === 'Pending Verification');
      answer = `Found ${pending.length} booking(s) pending Official IndianOil Reference verification in MOCK data. Internal ERP Ref numbers remain strictly separated.`;
      citations = pending.map((b) => b.internalErpRef);
    } else if (/multiple|connection|duplicate|mobile/.test(ql)) {
      answer = `Found ${connections.length} mock LPG connections across ${new Set(connections.map((c) => c.customerId)).size} CRM customers. Farida Khatun (Demo) holds 2 connections (Domestic 14.2 kg & Commercial 19 kg), and mobile 9800000101 is shared across 2 CRM records (confirming mobile is NOT a unique key).`;
      citations = ['LPGC-0001', 'LPGC-0002', 'LPGC-0004'];
    } else {
      const totalCollected = payments.reduce((s, p) => s + p.amount, 0);
      answer = `DEMO Preview Snapshot (Live AI provider NOT connected): ${connections.length} active mock connections, ${bookings.length} bookings, and ₹${totalCollected.toLocaleString('en-IN')} total recorded demo payments.`;
      citations = ['DEMO-DATASET'];
    }

    setAiHistory((prev) => [{ q, a: answer, citations }, ...prev]);
    setAiQuery('');
  };

  const handleExportDemoCsv = () => {
    const header = ['Internal ERP Ref', 'Official Booking Ref', 'Verification Status', 'Booking Date', 'Status', 'Cylinder Amount', 'Local Fee', 'Paid'];
    const rows = bookings.map((b) => [
      b.internalErpRef,
      b.officialBookingRef || 'Pending Verification',
      b.refVerificationStatus,
      b.bookingDate,
      b.status,
      String(b.cylinderAmount),
      String(b.serviceFee),
      String(b.paidAmount),
    ]);
    const csv = ['# DEMO / NOT LIVE / MOCK DATA ONLY', header.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'lpg-preview-demo-bookings.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleSendNotificationPreview = () => {
    const cust = customers.find((c) => c.customerId === ntfCustomerId);
    if (!cust) return;
    const consented = ntfChannel === 'SMS' ? cust.smsConsent : cust.whatsappConsent;
    onLogNotificationPreview({
      id: `NTF-${String(notifications.length + 1).padStart(3, '0')}`,
      customerName: cust.fullName,
      mobile: cust.mobile,
      channel: ntfChannel,
      template: ntfTemplate,
      consentStatus: consented ? 'Granted' : 'Missing',
      status: consented ? 'Demo Preview Only (Not Sent)' : 'Blocked (No Consent)',
      timestamp: '2026-12-19 Demo',
    });
  };

  return (
    <>
      {activeSubTab === 'distributors' && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {distributors.map((d) => (
            <div key={d.distributorId} className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-2.5 text-xs">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white">{d.name}</h3>
                  <p className="font-mono text-slate-500">{d.code}</p>
                </div>
                <span className="font-mono text-slate-500">{d.distributorId}</span>
              </div>
              <p className="text-slate-700 dark:text-slate-300">Contact: {d.contactPerson} · <span className="font-mono">{d.phone}</span></p>
              <p className="text-slate-600 dark:text-slate-400">Areas: {d.areaCovered}</p>
              <p className="text-slate-600 dark:text-slate-400">Window: {d.serviceWindow}</p>
              <p className="text-slate-500 italic">{d.notes}</p>
            </div>
          ))}
        </div>
      )}

      {activeSubTab === 'complaints' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="px-4 py-2.5 font-semibold">ID</th>
                  <th className="px-4 py-2.5 font-semibold">Customer</th>
                  <th className="px-4 py-2.5 font-semibold">Type / Priority</th>
                  <th className="px-4 py-2.5 font-semibold">Summary</th>
                  <th className="px-4 py-2.5 font-semibold">Status</th>
                  <th className="px-4 py-2.5 font-semibold text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {complaints.map((c) => (
                  <tr key={c.complaintId}>
                    <td className="px-4 py-2.5 font-mono tabular-nums font-semibold text-slate-900 dark:text-white">{c.complaintId}</td>
                    <td className="px-4 py-2.5 font-medium text-slate-900 dark:text-white">{c.customerName}</td>
                    <td className="px-4 py-2.5 text-slate-700 dark:text-slate-300">{c.type} · {c.priority}</td>
                    <td className="px-4 py-2.5 text-slate-600 dark:text-slate-400">{c.summary}</td>
                    <td className="px-4 py-2.5 font-semibold text-slate-900 dark:text-white">{c.status}</td>
                    <td className="px-4 py-2.5 text-right whitespace-nowrap">
                      {canWrite && c.status !== 'Resolved' ? (
                        <button
                          type="button"
                          onClick={() => onUpdateComplaintStatus(c.complaintId, 'Resolved')}
                          className="px-2.5 py-1 rounded bg-emerald-700 text-white text-[11px] font-semibold cursor-pointer"
                        >
                          Mark Resolved
                        </button>
                      ) : (
                        <span className="text-[11px] text-slate-400">Closed</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {activeSubTab === 'ai-assistant' && (
        <div className="space-y-4">
          <div className="bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/60 rounded-lg px-4 py-3 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2">
            <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" />
            <span>
              <strong>AI Assistant Sub-Tab (Inside IndianOil LPG Management — NOT a top-level menu).</strong> Live LLM API is <strong>NOT configured in this DEMO preview</strong>. Responses below are local, permission-aware mock lookups with source citations. Active preview role: <strong>{role}</strong>.
            </span>
          </div>

          <form onSubmit={handleAiSubmit} className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 flex gap-2">
            <input
              type="text"
              value={aiQuery}
              onChange={(e) => setAiQuery(e.target.value)}
              placeholder="Ask about pending refs, multiple connections, or try asking about cash margin as STAFF..."
              className="flex-1 px-3 py-2 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
            />
            <button type="submit" className="px-4 py-2 rounded bg-[#0D2A6C] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap">
              <Send className="h-3.5 w-3.5" /> Ask Demo
            </button>
          </form>

          <div className="space-y-3">
            {aiHistory.map((item, idx) => (
              <div key={idx} className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-2 text-xs">
                <p className="font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
                  <MessageSquare className="h-3.5 w-3.5 text-[#0D2A6C] dark:text-blue-400" /> {item.q}
                </p>
                <p className="text-slate-700 dark:text-slate-300 leading-relaxed">{item.a}</p>
                <p className="text-[11px] font-mono text-slate-500">Citations: {item.citations.join(', ')}</p>
              </div>
            ))}
          </div>
        </div>
      )}

      {activeSubTab === 'reports' && (
        <div className="space-y-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">LPG Reports Preview (Demo Data Only)</h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Existing ERP report engine (<span className="font-mono">BIZ_LPG_REPORT</span>) stays hidden until LPG module is approved and activated in Phase 5.
              </p>
            </div>
            <button
              type="button"
              onClick={handleExportDemoCsv}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded bg-[#0D2A6C] text-white text-xs font-semibold cursor-pointer whitespace-nowrap"
            >
              <Download className="h-3.5 w-3.5" /> Download Demo CSV
            </button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4">
              <p className="text-slate-500">Bookings by Status</p>
              <p className="mt-2 font-mono tabular-nums text-slate-900 dark:text-white">
                Delivered: {bookings.filter((b) => b.status === 'Delivered').length} · Pending Ref: {bookings.filter((b) => b.status === 'Pending Verification').length} · Draft: {bookings.filter((b) => b.status === 'Draft').length} · Cancelled: {bookings.filter((b) => b.status === 'Cancelled').length}
              </p>
            </div>
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4">
              <p className="text-slate-500">Connections by Category</p>
              <p className="mt-2 font-mono tabular-nums text-slate-900 dark:text-white">
                General: {connections.filter((c) => c.category === 'General').length} · Ujjwala: {connections.filter((c) => c.category === 'Ujjwala').length} · Commercial: {connections.filter((c) => c.category === 'Commercial').length}
              </p>
            </div>
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4">
              <p className="text-slate-500">Total Demo Payments</p>
              <p className="mt-2 text-lg font-bold font-mono tabular-nums text-slate-900 dark:text-white">
                ₹{payments.reduce((s, p) => s + p.amount, 0).toLocaleString('en-IN')}
              </p>
            </div>
          </div>
        </div>
      )}

      {activeSubTab === 'settings' && (
        <div className="space-y-6">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Consent-Gated SMS / WhatsApp Notification Preview</h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              External Fast2SMS / WhatsApp gateways are <strong>NOT triggered in this demo</strong>. Customers without explicit consent are automatically blocked.
            </p>
            <div className="grid grid-cols-1 md:grid-cols-4 gap-2 text-xs">
              <select
                value={ntfCustomerId}
                onChange={(e) => setNtfCustomerId(e.target.value)}
                className="px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
              >
                {customers.map((c) => (
                  <option key={c.customerId} value={c.customerId}>
                    {c.fullName} (SMS: {c.smsConsent ? 'Y' : 'N'}, WA: {c.whatsappConsent ? 'Y' : 'N'})
                  </option>
                ))}
              </select>
              <select
                value={ntfChannel}
                onChange={(e) => setNtfChannel(e.target.value as 'SMS' | 'WhatsApp')}
                className="px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
              >
                <option>WhatsApp</option>
                <option>SMS</option>
              </select>
              <input
                type="text"
                value={ntfTemplate}
                onChange={(e) => setNtfTemplate(e.target.value)}
                className="px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
              />
              <button type="button" onClick={handleSendNotificationPreview} className="px-4 py-2 rounded bg-[#0D2A6C] text-white font-semibold cursor-pointer">
                Test Consent Gate
              </button>
            </div>
            <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs pt-2">
              {notifications.map((n) => (
                <div key={n.id} className="py-2 flex flex-col sm:flex-row sm:items-center justify-between gap-1">
                  <span>
                    <strong>{n.customerName}</strong> · {n.channel} · {n.template}
                  </span>
                  <span className={n.consentStatus === 'Missing' ? 'font-semibold text-[#DC2626] dark:text-red-400' : 'text-slate-600 dark:text-slate-400'}>
                    {n.status}
                  </span>
                </div>
              ))}
            </div>
          </div>

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-[#0D2A6C] dark:text-blue-400" />
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Proposed RBAC Permission Matrix</h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-4 py-2.5 font-semibold">LPG Sub-Module</th>
                    <th className="px-4 py-2.5 font-semibold">ADMIN</th>
                    <th className="px-4 py-2.5 font-semibold">MANAGER</th>
                    <th className="px-4 py-2.5 font-semibold">STAFF</th>
                    <th className="px-4 py-2.5 font-semibold">AUDITOR</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {DEMO_RBAC_MATRIX.map((r) => (
                    <tr key={r.module}>
                      <td className="px-4 py-2.5 font-medium text-slate-900 dark:text-white">{r.module}</td>
                      <td className="px-4 py-2.5 text-slate-700 dark:text-slate-300">{r.ADMIN}</td>
                      <td className="px-4 py-2.5 text-slate-700 dark:text-slate-300">{r.MANAGER}</td>
                      <td className="px-4 py-2.5 text-slate-700 dark:text-slate-300">{r.STAFF}</td>
                      <td className="px-4 py-2.5 text-slate-700 dark:text-slate-300">{r.AUDITOR}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {activeSubTab === 'audit-logs' && (
        <div className="space-y-4">
          {role === 'STAFF' ? (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-8 text-center text-xs text-slate-600 dark:text-slate-400">
              Full Audit Logs are restricted for the <strong>STAFF</strong> preview role. Switch role to ADMIN, MANAGER, or AUDITOR in the top bar to inspect immutable logs.
            </div>
          ) : (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
              <div className="p-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Immutable Audit Log (Live Demo Session)</h2>
                <input
                  type="text"
                  value={auditSearch}
                  onChange={(e) => setAuditSearch(e.target.value)}
                  placeholder="Filter action, entity, actor..."
                  className="w-56 px-3 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                />
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                    <tr>
                      <th className="px-4 py-2.5 font-semibold">Timestamp</th>
                      <th className="px-4 py-2.5 font-semibold">Actor / Role</th>
                      <th className="px-4 py-2.5 font-semibold">Action</th>
                      <th className="px-4 py-2.5 font-semibold">Entity</th>
                      <th className="px-4 py-2.5 font-semibold">Summary</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {filteredAudit.map((l) => (
                      <tr key={l.auditId}>
                        <td className="px-4 py-2.5 font-mono tabular-nums text-slate-500">{l.timestamp}</td>
                        <td className="px-4 py-2.5 text-slate-800 dark:text-slate-200">{l.actor} · {l.role}</td>
                        <td className="px-4 py-2.5 font-mono text-slate-900 dark:text-white">{l.action}</td>
                        <td className="px-4 py-2.5 font-mono text-slate-700 dark:text-slate-300">{l.entity}</td>
                        <td className="px-4 py-2.5 text-slate-600 dark:text-slate-400">{l.summary}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}
    </>
  );
};
