import React, { useMemo, useState } from 'react';
import { Lock, Plus, Printer } from 'lucide-react';
import {
  LpgBooking,
  LpgCashRegisterState,
  LpgCatalogItem,
  LpgConnection,
  LpgFollowUp,
  LpgPaymentEntry,
  LpgPreviewRole,
  LpgReplacement,
  LpgSubTabId,
  MockCrmCustomer,
  PaymentCategory,
} from './types';

const DEMO_TODAY = '2026-12-19';

export interface TabsBProps {
  activeSubTab: LpgSubTabId;
  role: LpgPreviewRole;
  customers: MockCrmCustomer[];
  connections: LpgConnection[];
  bookings: LpgBooking[];
  followUps: LpgFollowUp[];
  catalog: LpgCatalogItem[];
  replacements: LpgReplacement[];
  payments: LpgPaymentEntry[];
  cashRegister: LpgCashRegisterState;
  onAddFollowUp: (fu: LpgFollowUp) => void;
  onAdjustStock: (itemId: string, delta: number) => void;
  onAddReplacement: (rep: LpgReplacement) => void;
  onAddPayment: (pay: LpgPaymentEntry) => void;
  onUpdateCashRegister: (next: LpgCashRegisterState) => void;
}

export const LpgPreviewTabsB: React.FC<TabsBProps> = ({
  activeSubTab,
  role,
  customers,
  connections,
  bookings,
  followUps,
  catalog,
  replacements,
  payments,
  cashRegister,
  onAddFollowUp,
  onAdjustStock,
  onAddReplacement,
  onAddPayment,
  onUpdateCashRegister,
}) => {
  const canWrite = role === 'ADMIN' || role === 'MANAGER' || role === 'STAFF';
  const customerMap = useMemo(() => new Map(customers.map((c) => [c.customerId, c])), [customers]);

  // Follow-up form
  const [fuConnId, setFuConnId] = useState(connections[0]?.connectionId ?? '');
  const [fuChannel, setFuChannel] = useState<LpgFollowUp['channel']>('Phone Call');
  const [fuOutcome, setFuOutcome] = useState<LpgFollowUp['outcome']>('Callback Requested');
  const [fuNote, setFuNote] = useState('');

  // Replacement form
  const [repConnId, setRepConnId] = useState(connections[0]?.connectionId ?? '');
  const [repItem, setRepItem] = useState('ISI Suraksha LPG Hose (1.5m)');
  const [repOldSerial, setRepOldSerial] = useState('');
  const [repNewSerial, setRepNewSerial] = useState('');
  const [repReason, setRepReason] = useState('');
  const [repCost, setRepCost] = useState('190');

  // Payment form
  const [payCustId, setPayCustId] = useState(customers[0]?.customerId ?? '');
  const [payCategory, setPayCategory] = useState<PaymentCategory>('Cylinder Value');
  const [payAmount, setPayAmount] = useState('879');
  const [payMode, setPayMode] = useState<LpgPaymentEntry['mode']>('Cash');
  const [payRemarks, setPayRemarks] = useState('');

  // Digital Passbook selection
  const [passbookCustomerId, setPassbookCustomerId] = useState(customers[0]?.customerId ?? '');

  // Live Daily Cash formula:
  // Opening + Cash Received + Other Receipts - Expenses - Refunds - Bank Deposits
  const cashReceivedToday = useMemo(
    () =>
      payments
        .filter((p) => p.mode === 'Cash' && p.category !== 'Refund')
        .reduce((sum, p) => sum + p.amount, 0),
    [payments]
  );
  const paymentRefundsCash = useMemo(
    () =>
      payments
        .filter((p) => p.mode === 'Cash' && p.category === 'Refund')
        .reduce((sum, p) => sum + p.amount, 0),
    [payments]
  );
  const totalRefunds = cashRegister.refunds + paymentRefundsCash;
  const expectedClosingCash =
    cashRegister.openingBalance +
    cashReceivedToday +
    cashRegister.otherReceipts -
    cashRegister.expenses -
    totalRefunds -
    cashRegister.bankDeposits;

  const categoryTotals = useMemo(() => {
    const map = new Map<string, number>();
    for (const p of payments) {
      map.set(p.category, (map.get(p.category) ?? 0) + p.amount);
    }
    return [...map.entries()];
  }, [payments]);

  const submitFollowUp = (e: React.FormEvent) => {
    e.preventDefault();
    const conn = connections.find((c) => c.connectionId === fuConnId);
    if (!conn || !fuNote.trim()) return;
    onAddFollowUp({
      followUpId: `FU-${String(followUps.length + 1).padStart(3, '0')}`,
      connectionId: conn.connectionId,
      customerName: customerMap.get(conn.customerId)?.fullName ?? conn.customerId,
      channel: fuChannel,
      scheduledDate: DEMO_TODAY,
      outcome: fuOutcome,
      note: fuNote.trim(),
      createdBy: `${role} Demo`,
    });
    setFuNote('');
  };

  const submitReplacement = (e: React.FormEvent) => {
    e.preventDefault();
    const conn = connections.find((c) => c.connectionId === repConnId);
    if (!conn || !repOldSerial.trim() || !repNewSerial.trim() || !repReason.trim()) return;
    onAddReplacement({
      replacementId: `REP-${String(replacements.length + 1).padStart(4, '0')}`,
      connectionId: conn.connectionId,
      customerName: customerMap.get(conn.customerId)?.fullName ?? conn.customerId,
      itemName: repItem,
      oldSerial: repOldSerial.trim(),
      newSerial: repNewSerial.trim(),
      reason: repReason.trim(),
      chargeAmount: Math.max(0, Number(repCost) || 0),
      replacedDate: DEMO_TODAY,
      approvedBy: `${role} Demo`,
      immutableLock: true,
    });
    setRepOldSerial('');
    setRepNewSerial('');
    setRepReason('');
  };

  const submitPayment = (e: React.FormEvent) => {
    e.preventDefault();
    const cust = customerMap.get(payCustId);
    if (!cust) return;
    const seq = 901 + payments.length;
    onAddPayment({
      paymentId: `PAY-${String(payments.length + 1).padStart(3, '0')}`,
      erpReceiptNo: `MCR-2026-27-000${seq}`,
      customerId: cust.customerId,
      customerName: cust.fullName,
      bookingId: null,
      category: payCategory,
      amount: Math.max(0, Number(payAmount) || 0),
      mode: payMode,
      date: DEMO_TODAY,
      recordedBy: `${role} Demo`,
      remarks: payRemarks.trim() || 'Recorded in DEMO preview.',
    });
    setPayRemarks('');
  };

  return (
    <>
      {activeSubTab === 'followups' && (
        <div className="space-y-6">
          {canWrite && (
            <form onSubmit={submitFollowUp} className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Log Customer Follow-Up</h2>
              <div className="grid grid-cols-1 md:grid-cols-4 gap-3 text-xs">
                <select
                  value={fuConnId}
                  onChange={(e) => setFuConnId(e.target.value)}
                  className="px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                >
                  {connections.map((cn) => (
                    <option key={cn.connectionId} value={cn.connectionId}>
                      {customerMap.get(cn.customerId)?.fullName} · {cn.consumerNumber}
                    </option>
                  ))}
                </select>
                <select
                  value={fuChannel}
                  onChange={(e) => setFuChannel(e.target.value as LpgFollowUp['channel'])}
                  className="px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                >
                  <option>Phone Call</option>
                  <option>SMS</option>
                  <option>WhatsApp</option>
                  <option>Walk-in</option>
                </select>
                <select
                  value={fuOutcome}
                  onChange={(e) => setFuOutcome(e.target.value as LpgFollowUp['outcome'])}
                  className="px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                >
                  <option>Open</option>
                  <option>Confirmed Booking</option>
                  <option>Callback Requested</option>
                  <option>No Answer</option>
                  <option>Opted Out</option>
                </select>
                <button type="submit" className="px-4 py-2 rounded bg-[#0D2A6C] text-white font-semibold cursor-pointer inline-flex items-center justify-center gap-1.5">
                  <Plus className="h-3.5 w-3.5" /> Save Follow-Up
                </button>
              </div>
              <input
                type="text"
                value={fuNote}
                onChange={(e) => setFuNote(e.target.value)}
                placeholder="Call/visit summary note..."
                className="w-full px-3 py-2 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
              />
            </form>
          )}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-4 py-2.5 font-semibold">ID</th>
                    <th className="px-4 py-2.5 font-semibold">Customer</th>
                    <th className="px-4 py-2.5 font-semibold">Channel</th>
                    <th className="px-4 py-2.5 font-semibold">Outcome</th>
                    <th className="px-4 py-2.5 font-semibold">Note</th>
                    <th className="px-4 py-2.5 font-semibold">Date / By</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {followUps.map((f) => (
                    <tr key={f.followUpId}>
                      <td className="px-4 py-2.5 font-mono tabular-nums font-semibold text-slate-900 dark:text-white">{f.followUpId}</td>
                      <td className="px-4 py-2.5 font-medium text-slate-900 dark:text-white">{f.customerName}</td>
                      <td className="px-4 py-2.5 text-slate-700 dark:text-slate-300">{f.channel}</td>
                      <td className="px-4 py-2.5 font-semibold text-slate-800 dark:text-slate-200">{f.outcome}</td>
                      <td className="px-4 py-2.5 text-slate-600 dark:text-slate-400">{f.note}</td>
                      <td className="px-4 py-2.5 font-mono tabular-nums text-slate-500">{f.scheduledDate} · {f.createdBy}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {activeSubTab === 'services-products' && (
        <div className="space-y-4">
          <div className="bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 rounded-lg px-4 py-3 text-xs text-slate-700 dark:text-slate-300">
            All prices below are configurable local example rates. No amount (such as ₹120 or ₹220) is hardcoded as an official IndianOil charge.
          </div>
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-4 py-2.5 font-semibold">Item / Service</th>
                    <th className="px-4 py-2.5 font-semibold">Kind / Category</th>
                    <th className="px-4 py-2.5 font-semibold text-right">Demo Rate</th>
                    <th className="px-4 py-2.5 font-semibold text-right">Stock</th>
                    <th className="px-4 py-2.5 font-semibold">Pricing Note</th>
                    <th className="px-4 py-2.5 font-semibold text-right">Stock Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {catalog.map((item) => {
                    const lowStock = item.stockQty !== null && item.reorderLevel !== null && item.stockQty <= item.reorderLevel;
                    return (
                      <tr key={item.itemId}>
                        <td className="px-4 py-2.5 font-medium text-slate-900 dark:text-white">
                          {item.name}
                          <div className="font-mono text-[11px] text-slate-500">{item.itemId}</div>
                        </td>
                        <td className="px-4 py-2.5 text-slate-700 dark:text-slate-300">{item.kind} · {item.category}</td>
                        <td className="px-4 py-2.5 text-right font-mono tabular-nums font-semibold text-slate-900 dark:text-white">
                          ₹{item.unitPrice.toLocaleString('en-IN')}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                          {item.stockQty === null ? (
                            <span className="text-slate-400">N/A</span>
                          ) : (
                            <span className={lowStock ? 'font-bold text-[#DC2626] dark:text-red-400' : 'text-slate-900 dark:text-white'}>
                              {item.stockQty}{lowStock ? ' (Low)' : ''}
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-2.5 text-slate-500 dark:text-slate-400">{item.priceSourceNote}</td>
                        <td className="px-4 py-2.5 text-right whitespace-nowrap">
                          {item.stockQty !== null && canWrite ? (
                            <div className="inline-flex gap-1">
                              <button
                                type="button"
                                onClick={() => onAdjustStock(item.itemId, -1)}
                                className="px-2 py-1 rounded border border-slate-300 dark:border-slate-700 font-semibold cursor-pointer"
                              >
                                -1
                              </button>
                              <button
                                type="button"
                                onClick={() => onAdjustStock(item.itemId, 5)}
                                className="px-2 py-1 rounded bg-[#0D2A6C] text-white font-semibold cursor-pointer"
                              >
                                +5
                              </button>
                            </div>
                          ) : (
                            <span className="text-slate-400">—</span>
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

      {activeSubTab === 'replacements' && (
        <div className="space-y-6">
          <div className="bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/60 rounded-lg px-4 py-3 text-xs text-amber-900 dark:text-amber-200 flex items-center gap-2">
            <Lock className="h-4 w-4 shrink-0" />
            <span><strong>Immutable History:</strong> Completed product replacement records cannot be overwritten or deleted — only appended for safety and warranty traceability.</span>
          </div>
          {canWrite && (
            <form onSubmit={submitReplacement} className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Record Product Replacement</h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
                <select
                  value={repConnId}
                  onChange={(e) => setRepConnId(e.target.value)}
                  className="px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                >
                  {connections.map((cn) => (
                    <option key={cn.connectionId} value={cn.connectionId}>
                      {customerMap.get(cn.customerId)?.fullName} · {cn.consumerNumber}
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  value={repItem}
                  onChange={(e) => setRepItem(e.target.value)}
                  placeholder="Product name"
                  className="px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                />
                <input
                  type="number"
                  min={0}
                  value={repCost}
                  onChange={(e) => setRepCost(e.target.value)}
                  placeholder="Charge (₹)"
                  className="px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono tabular-nums text-slate-900 dark:text-white"
                />
                <input
                  type="text"
                  value={repOldSerial}
                  onChange={(e) => setRepOldSerial(e.target.value)}
                  placeholder="Old serial number *"
                  className="px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-slate-900 dark:text-white"
                />
                <input
                  type="text"
                  value={repNewSerial}
                  onChange={(e) => setRepNewSerial(e.target.value)}
                  placeholder="New serial number *"
                  className="px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-slate-900 dark:text-white"
                />
                <input
                  type="text"
                  value={repReason}
                  onChange={(e) => setRepReason(e.target.value)}
                  placeholder="Replacement reason *"
                  className="px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                />
              </div>
              <button type="submit" className="px-4 py-2 rounded bg-[#0D2A6C] text-white text-xs font-semibold cursor-pointer">
                Lock Immutable Replacement Record
              </button>
            </form>
          )}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-4 py-2.5 font-semibold">Replacement ID</th>
                    <th className="px-4 py-2.5 font-semibold">Customer / Product</th>
                    <th className="px-4 py-2.5 font-semibold">Old → New Serial</th>
                    <th className="px-4 py-2.5 font-semibold">Reason</th>
                    <th className="px-4 py-2.5 font-semibold text-right">Charge</th>
                    <th className="px-4 py-2.5 font-semibold">Audit Lock</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {replacements.map((r) => (
                    <tr key={r.replacementId}>
                      <td className="px-4 py-2.5 font-mono tabular-nums font-semibold text-slate-900 dark:text-white">{r.replacementId}</td>
                      <td className="px-4 py-2.5">
                        <div className="font-medium text-slate-900 dark:text-white">{r.customerName}</div>
                        <div className="text-[11px] text-slate-500">{r.itemName}</div>
                      </td>
                      <td className="px-4 py-2.5 font-mono text-slate-700 dark:text-slate-300">
                        {r.oldSerial} → {r.newSerial}
                      </td>
                      <td className="px-4 py-2.5 text-slate-600 dark:text-slate-400">{r.reason}</td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums text-slate-900 dark:text-white">₹{r.chargeAmount}</td>
                      <td className="px-4 py-2.5 text-emerald-700 dark:text-emerald-400 font-semibold">Immutable · {r.approvedBy}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {activeSubTab === 'payments' && (
        <div className="space-y-6">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            {categoryTotals.map(([cat, total]) => (
              <div key={cat} className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-3.5">
                <p className="text-xs text-slate-500 dark:text-slate-400 truncate">{cat}</p>
                <p className="mt-1 text-lg font-bold font-mono tabular-nums text-slate-900 dark:text-white">
                  ₹{total.toLocaleString('en-IN')}
                </p>
              </div>
            ))}
          </div>

          {canWrite && (
            <form onSubmit={submitPayment} className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Record Categorized Payment / Refund (Demo)</h2>
              <div className="grid grid-cols-1 md:grid-cols-5 gap-3 text-xs">
                <select
                  value={payCustId}
                  onChange={(e) => setPayCustId(e.target.value)}
                  className="px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                >
                  {customers.map((c) => (
                    <option key={c.customerId} value={c.customerId}>{c.fullName}</option>
                  ))}
                </select>
                <select
                  value={payCategory}
                  onChange={(e) => setPayCategory(e.target.value as PaymentCategory)}
                  className="px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                >
                  <option>Cylinder Value</option>
                  <option>Delivery / Handling Charge</option>
                  <option>Local Service Fee</option>
                  <option>Product Sale</option>
                  <option>Replacement Charge</option>
                  <option>Refund</option>
                </select>
                <input
                  type="number"
                  min={0}
                  value={payAmount}
                  onChange={(e) => setPayAmount(e.target.value)}
                  placeholder="Amount (₹)"
                  className="px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono tabular-nums text-slate-900 dark:text-white"
                />
                <select
                  value={payMode}
                  onChange={(e) => setPayMode(e.target.value as LpgPaymentEntry['mode'])}
                  className="px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                >
                  <option>Cash</option>
                  <option>UPI</option>
                  <option>Bank Transfer</option>
                </select>
                <button type="submit" className="px-4 py-2 rounded bg-[#0D2A6C] text-white font-semibold cursor-pointer">
                  Save Entry
                </button>
              </div>
              <input
                type="text"
                value={payRemarks}
                onChange={(e) => setPayRemarks(e.target.value)}
                placeholder="Remarks / reference note..."
                className="w-full px-3 py-2 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
              />
            </form>
          )}

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-4 py-2.5 font-semibold">Receipt No.</th>
                    <th className="px-4 py-2.5 font-semibold">Customer</th>
                    <th className="px-4 py-2.5 font-semibold">Separate Category</th>
                    <th className="px-4 py-2.5 font-semibold">Mode</th>
                    <th className="px-4 py-2.5 font-semibold text-right">Amount</th>
                    <th className="px-4 py-2.5 font-semibold">Remarks</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {payments.map((p) => (
                    <tr key={p.paymentId}>
                      <td className="px-4 py-2.5 font-mono tabular-nums font-semibold text-slate-900 dark:text-white">{p.erpReceiptNo}</td>
                      <td className="px-4 py-2.5 font-medium text-slate-900 dark:text-white">{p.customerName}</td>
                      <td className="px-4 py-2.5 text-slate-700 dark:text-slate-300">{p.category}</td>
                      <td className="px-4 py-2.5 text-slate-700 dark:text-slate-300">{p.mode}</td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums font-semibold text-slate-900 dark:text-white">
                        {p.category === 'Refund' ? '-' : ''}₹{p.amount.toLocaleString('en-IN')}
                      </td>
                      <td className="px-4 py-2.5 text-slate-500 dark:text-slate-400">{p.remarks}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {activeSubTab === 'cash-register' && (
        <div className="space-y-6">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Daily Cash Register Formula (Live Demo Calculator)</h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 font-mono mt-0.5">
                Closing Cash = Opening + Cash Received + Other Receipts − Expenses − Refunds − Bank Deposits
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 text-xs">
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Opening Balance (₹)</label>
                <input
                  type="number"
                  disabled={!canWrite}
                  value={cashRegister.openingBalance}
                  onChange={(e) => onUpdateCashRegister({ ...cashRegister, openingBalance: Number(e.target.value) || 0 })}
                  className="w-full px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono tabular-nums text-slate-900 dark:text-white"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Cash Received (Auto from Payment Tab)</label>
                <div className="px-3 py-2 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800 font-mono tabular-nums font-semibold text-emerald-700 dark:text-emerald-400">
                  + ₹{cashReceivedToday.toLocaleString('en-IN')}
                </div>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Other Receipts (₹)</label>
                <input
                  type="number"
                  disabled={!canWrite}
                  value={cashRegister.otherReceipts}
                  onChange={(e) => onUpdateCashRegister({ ...cashRegister, otherReceipts: Number(e.target.value) || 0 })}
                  className="w-full px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono tabular-nums text-slate-900 dark:text-white"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Expenses (₹)</label>
                <input
                  type="number"
                  disabled={!canWrite}
                  value={cashRegister.expenses}
                  onChange={(e) => onUpdateCashRegister({ ...cashRegister, expenses: Number(e.target.value) || 0 })}
                  className="w-full px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono tabular-nums text-slate-900 dark:text-white"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Manual Refunds (₹) + Tab Refunds (₹{paymentRefundsCash})</label>
                <input
                  type="number"
                  disabled={!canWrite}
                  value={cashRegister.refunds}
                  onChange={(e) => onUpdateCashRegister({ ...cashRegister, refunds: Number(e.target.value) || 0 })}
                  className="w-full px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono tabular-nums text-slate-900 dark:text-white"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Bank Deposits (₹)</label>
                <input
                  type="number"
                  disabled={!canWrite}
                  value={cashRegister.bankDeposits}
                  onChange={(e) => onUpdateCashRegister({ ...cashRegister, bankDeposits: Number(e.target.value) || 0 })}
                  className="w-full px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono tabular-nums text-slate-900 dark:text-white"
                />
              </div>
            </div>
            <div className="pt-4 border-t border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {cashRegister.openingBalance} + {cashReceivedToday} + {cashRegister.otherReceipts} − {cashRegister.expenses} − {totalRefunds} − {cashRegister.bankDeposits}
              </p>
              <div className="text-right">
                <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Expected Closing Cash</p>
                <p className="text-2xl font-bold font-mono tabular-nums text-[#0D2A6C] dark:text-white">
                  ₹{expectedClosingCash.toLocaleString('en-IN')}
                </p>
              </div>
            </div>
          </div>
        </div>
      )}

      {activeSubTab === 'passbook' && (
        <div className="space-y-4">
          <div className="no-print flex flex-wrap items-center justify-between gap-3">
            <select
              value={passbookCustomerId}
              onChange={(e) => setPassbookCustomerId(e.target.value)}
              className="px-3 py-2 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
            >
              {customers.map((c) => (
                <option key={c.customerId} value={c.customerId}>
                  {c.fullName} ({c.customerId})
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded bg-[#0D2A6C] text-white text-xs font-semibold cursor-pointer"
            >
              <Printer className="h-3.5 w-3.5" /> Print Passbook Preview
            </button>
          </div>
          {(() => {
            const cust = customerMap.get(passbookCustomerId);
            if (!cust) return null;
            const cConns = connections.filter((c) => c.customerId === cust.customerId);
            const cBooks = bookings.filter((b) => b.customerId === cust.customerId);
            const cPays = payments.filter((p) => p.customerId === cust.customerId);
            return (
              <div className="bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg p-6 space-y-5">
                <div className="flex items-start justify-between border-b border-slate-200 dark:border-slate-800 pb-4">
                  <div>
                    <p className="text-xs font-semibold text-[#E61C24]">DEMO / NOT LIVE / MOCK DATA ONLY</p>
                    <h2 className="text-lg font-bold text-slate-900 dark:text-white mt-0.5">MUN COMPUTER — LPG Digital Passbook</h2>
                    <p className="text-xs text-slate-500">Customer Ref: {cust.erpRefNo} · CRM ID: {cust.customerId}</p>
                  </div>
                  <div className="text-right text-xs text-slate-600 dark:text-slate-300">
                    <p className="font-semibold text-slate-900 dark:text-white">{cust.fullName}</p>
                    <p>{cust.address}</p>
                    <p className="font-mono">{cust.mobile}</p>
                  </div>
                </div>
                <div>
                  <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-300 mb-2">Linked Connections ({cConns.length})</h3>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                    {cConns.map((cn) => (
                      <div key={cn.connectionId} className="p-3 rounded border border-slate-200 dark:border-slate-800">
                        <p className="font-mono font-semibold text-slate-900 dark:text-white">{cn.consumerNumber}</p>
                        <p className="text-slate-600 dark:text-slate-400">{cn.connectionType} · {cn.category} · SV {cn.svNumber}</p>
                      </div>
                    ))}
                  </div>
                </div>
                <div>
                  <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-300 mb-2">Booking History ({cBooks.length})</h3>
                  <table className="w-full text-left text-xs border border-slate-200 dark:border-slate-800">
                    <thead className="bg-slate-50 dark:bg-slate-800">
                      <tr>
                        <th className="px-3 py-2 font-semibold">Internal ERP Ref</th>
                        <th className="px-3 py-2 font-semibold">Official Ref</th>
                        <th className="px-3 py-2 font-semibold">Date</th>
                        <th className="px-3 py-2 font-semibold">Status</th>
                        <th className="px-3 py-2 font-semibold text-right">Total</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {cBooks.map((b) => (
                        <tr key={b.bookingId}>
                          <td className="px-3 py-2 font-mono">{b.internalErpRef}</td>
                          <td className="px-3 py-2 font-mono">{b.officialBookingRef || 'Pending Verification'}</td>
                          <td className="px-3 py-2 font-mono">{b.bookingDate}</td>
                          <td className="px-3 py-2">{b.status}</td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums">₹{b.cylinderAmount + b.serviceFee}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div>
                  <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-300 mb-2">Payment Entries ({cPays.length})</h3>
                  <table className="w-full text-left text-xs border border-slate-200 dark:border-slate-800">
                    <thead className="bg-slate-50 dark:bg-slate-800">
                      <tr>
                        <th className="px-3 py-2 font-semibold">Receipt</th>
                        <th className="px-3 py-2 font-semibold">Category</th>
                        <th className="px-3 py-2 font-semibold">Mode</th>
                        <th className="px-3 py-2 font-semibold text-right">Amount</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {cPays.map((p) => (
                        <tr key={p.paymentId}>
                          <td className="px-3 py-2 font-mono">{p.erpReceiptNo}</td>
                          <td className="px-3 py-2">{p.category}</td>
                          <td className="px-3 py-2">{p.mode}</td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums">₹{p.amount}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })()}
        </div>
      )}
    </>
  );
};
