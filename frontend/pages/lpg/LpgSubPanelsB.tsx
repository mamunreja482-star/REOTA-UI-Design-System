import React, { useEffect, useMemo, useState } from 'react';
import { Download, Lock, PackageCheck, Plus, Printer, RotateCcw } from 'lucide-react';
import type { LpgCrmConsumerSnapshot, LpgOverviewPayload } from '../../services/lpgApi';
import { lpgApi } from '../../services/lpgApi';
import { resolveLpgCustomerName, type LpgTabKey } from './LpgSubPanelsA';
import {
  istTodayIso,
  type LpgComplaintRecord,
  type LpgCylinderVariant,
  type LpgPaymentCategory,
  type LpgPaymentMode,
} from '../../../shared/lpgTypes';

interface PanelsBProps {
  tab: LpgTabKey;
  data: LpgOverviewPayload;
  consumers: LpgCrmConsumerSnapshot[];
  canOperate: boolean;
  canManage: boolean;
  onRefresh: (msg?: string) => Promise<void>;
  onError: (msg: string) => void;
  onOpenAddDistributor?: () => void;
}

function stockVarianceBadge(status: string): string {
  if (status === 'Balanced') {
    return 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800';
  }
  if (status === 'Variance Alert') {
    return 'bg-red-100 text-red-800 dark:bg-red-950/50 dark:text-red-300 border-red-200 dark:border-red-800';
  }
  return 'bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300 border-amber-200 dark:border-amber-800';
}

export const LpgSubPanelsB: React.FC<PanelsBProps> = ({
  tab,
  data,
  consumers,
  canOperate,
  canManage,
  onRefresh,
  onError,
  onOpenAddDistributor,
}) => {
  // Follow-up
  const [fuConnId, setFuConnId] = useState('');
  const [fuChannel, setFuChannel] = useState<'Phone Call' | 'SMS' | 'WhatsApp' | 'Walk-in'>('Phone Call');
  const [fuNote, setFuNote] = useState('');

  // Services / Products
  const [svcName, setSvcName] = useState('');
  const [svcPrice, setSvcPrice] = useState('0');
  const [prdName, setPrdName] = useState('');
  const [prdPrice, setPrdPrice] = useState('0');
  const [prdQty, setPrdQty] = useState('0');

  // Replacement
  const [repConnId, setRepConnId] = useState('');
  const [repItem, setRepItem] = useState('');
  const [repOld, setRepOld] = useState('');
  const [repNew, setRepNew] = useState('');
  const [repReason, setRepReason] = useState('');
  const [repCost, setRepCost] = useState('0');

  // Payment
  const [payCustId, setPayCustId] = useState('');
  const [payCat, setPayCat] = useState<LpgPaymentCategory>('Cylinder Value');
  const [payAmt, setPayAmt] = useState('0');
  const [payMode, setPayMode] = useState<LpgPaymentMode>('Cash');
  const [payRem, setPayRem] = useState('');

  // Cash Register
  const [cashOpen, setCashOpen] = useState(String(data.cashRegister.openingBalance));
  const [cashOther, setCashOther] = useState(String(data.cashRegister.otherReceipts));
  const [cashExp, setCashExp] = useState(String(data.cashRegister.expenses));
  const [cashRef, setCashRef] = useState(String(data.cashRegister.refunds));
  const [cashDep, setCashDep] = useState(String(data.cashRegister.bankDeposits));
  const [cashActual, setCashActual] = useState(String(data.cashRegister.expectedClosingCash));
  useEffect(() => {
    setCashOpen(String(data.cashRegister.openingBalance));
    setCashOther(String(data.cashRegister.otherReceipts));
    setCashExp(String(data.cashRegister.expenses));
    setCashRef(String(data.cashRegister.refunds));
    setCashDep(String(data.cashRegister.bankDeposits));
    setCashActual(String(data.cashRegister.expectedClosingCash));
  }, [data.cashRegister.date, data.cashRegister.updatedAt, data.cashRegister.expectedClosingCash]);

  // Stock forms (Daily Cash & Stock)
  const [stRecvVariant, setStRecvVariant] = useState<LpgCylinderVariant>('14.2 kg');
  const [stRecvQty, setStRecvQty] = useState('1');
  const [stRecvRef, setStRecvRef] = useState('');
  const [stRecvReason, setStRecvReason] = useState('Filled cylinder lot received');

  const [stRetVariant, setStRetVariant] = useState<LpgCylinderVariant>('14.2 kg');
  const [stRetQty, setStRetQty] = useState('1');
  const [stRetRef, setStRetRef] = useState('');
  const [stRetReason, setStRetReason] = useState('Empty cylinders returned to distributor');

  const [stVerVariant, setStVerVariant] = useState<LpgCylinderVariant>('14.2 kg');
  const [stVerFilled, setStVerFilled] = useState('0');
  const [stVerEmpty, setStVerEmpty] = useState('0');
  const [stVerNotes, setStVerNotes] = useState('');

  const [revMoveId, setRevMoveId] = useState('');
  const [revReason, setRevReason] = useState('');

  // Passbook
  const [pbCustId, setPbCustId] = useState('');

  // Distributor quick inline fallback
  const [dName, setDName] = useState('');
  const [dCode, setDCode] = useState('');
  const [dPhone, setDPhone] = useState('');
  const [dArea, setDArea] = useState('');

  // Complaint
  const [cmpConnId, setCmpConnId] = useState('');
  const [cmpSummary, setCmpSummary] = useState('');

  // Notifications
  const [ntfCustId, setNtfCustId] = useState('');
  const [ntfChannel, setNtfChannel] = useState<'SMS' | 'WhatsApp'>('WhatsApp');

  const customerMap = useMemo(() => new Map(consumers.map((c) => [c.customerId, c])), [consumers]);

  const handleCsvExport = () => {
    const header = ['Internal ERP Ref', 'Official Booking Ref', 'Verification', 'Date', 'Status', 'Cylinder', 'Local Fee', 'Paid'];
    const rows = data.bookings.map((b) => [
      b.internalErpRef,
      b.officialBookingRef || 'Pending Verification',
      b.refVerificationStatus,
      b.bookingDate,
      b.status,
      String(b.cylinderAmount),
      String(b.serviceFee),
      String(b.paidAmount),
    ]);
    const csv = [header.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'mun-computer-lpg-bookings.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  const selectedPbCust = consumers.find((c) => c.customerId === (pbCustId || consumers[0]?.customerId));

  return (
    <>
      {tab === 'followups' && (
        <div className="space-y-4">
          {canOperate && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void lpgApi.createFollowUp({
                  connectionId: fuConnId || data.connections[0]?.connectionId || '',
                  channel: fuChannel,
                  scheduledDate: istTodayIso(),
                  outcome: 'Open',
                  note: fuNote,
                }).then(() => { setFuNote(''); return onRefresh('Follow-up logged.'); }).catch((err) => onError((err as Error).message));
              }}
              className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 flex flex-wrap gap-2 text-xs"
            >
              <select value={fuConnId || data.connections[0]?.connectionId || ''} onChange={(e) => setFuConnId(e.target.value)} className="px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950">
                <option value="">Select Connection...</option>
                {data.connections.map((c) => <option key={c.connectionId} value={c.connectionId}>{c.consumerNumber}</option>)}
              </select>
              <select value={fuChannel} onChange={(e) => setFuChannel(e.target.value as typeof fuChannel)} className="px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950">
                <option>Phone Call</option><option>SMS</option><option>WhatsApp</option><option>Walk-in</option>
              </select>
              <input value={fuNote} onChange={(e) => setFuNote(e.target.value)} placeholder="Follow-up note..." className="flex-1 min-w-[200px] px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
              <button type="submit" className="px-4 py-2 rounded bg-[#0D2A6C] text-white font-semibold cursor-pointer">Save Follow-up</button>
            </form>
          )}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                <tr><th className="px-4 py-2.5">ID</th><th className="px-4 py-2.5">Customer</th><th className="px-4 py-2.5">Channel</th><th className="px-4 py-2.5">Outcome</th><th className="px-4 py-2.5">Note</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {data.followUps.length === 0 ? <tr><td colSpan={5} className="px-4 py-8 text-center text-slate-500">No follow-ups logged yet.</td></tr> : data.followUps.map((f) => (
                  <tr key={f.followUpId}><td className="px-4 py-2.5 font-mono">{f.followUpId}</td><td className="px-4 py-2.5">{resolveLpgCustomerName(f as any, customerMap)}</td><td className="px-4 py-2.5">{f.channel}</td><td className="px-4 py-2.5">{f.outcome}</td><td className="px-4 py-2.5">{f.note}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {(tab === 'services' || tab === 'services-products') && (
        <div className="space-y-4">
          <p className="text-xs text-slate-600 dark:text-slate-400">{data.settings.officialChargeDisclaimer}</p>
          {canManage && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void lpgApi.createService({ name: svcName, category: 'LPG Service', unitPrice: Number(svcPrice) || 0 }).then(() => { setSvcName(''); setSvcPrice('0'); return onRefresh('LPG service saved.'); }).catch((err) => onError((err as Error).message));
                }}
                className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 flex gap-2"
              >
                <input value={svcName} onChange={(e) => setSvcName(e.target.value)} placeholder="Service name" className="flex-1 px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
                <input type="number" value={svcPrice} onChange={(e) => setSvcPrice(e.target.value)} placeholder="Fee ₹" className="w-24 px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono" />
                <button type="submit" className="px-3 py-2 rounded bg-[#0D2A6C] text-white font-semibold cursor-pointer">Add Service</button>
              </form>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void lpgApi.createProduct({ name: prdName, category: 'Accessory', unitPrice: Number(prdPrice) || 0, stockQty: Number(prdQty) || 0, reorderLevel: 5 }).then(() => { setPrdName(''); setPrdPrice('0'); setPrdQty('0'); return onRefresh('LPG product saved.'); }).catch((err) => onError((err as Error).message));
                }}
                className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 flex gap-2"
              >
                <input value={prdName} onChange={(e) => setPrdName(e.target.value)} placeholder="Product name" className="flex-1 px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
                <input type="number" value={prdPrice} onChange={(e) => setPrdPrice(e.target.value)} placeholder="MRP ₹" className="w-20 px-2 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono" />
                <input type="number" value={prdQty} onChange={(e) => setPrdQty(e.target.value)} placeholder="Qty" className="w-16 px-2 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono" />
                <button type="submit" className="px-3 py-2 rounded bg-[#0D2A6C] text-white font-semibold cursor-pointer">Add Product</button>
              </form>
            </div>
          )}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                <tr><th className="px-4 py-2.5">Name</th><th className="px-4 py-2.5">Kind</th><th className="px-4 py-2.5 text-right">Rate</th><th className="px-4 py-2.5 text-right">Stock</th><th className="px-4 py-2.5 text-right">Adjust</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {data.services.map((s) => (
                  <tr key={s.serviceId}><td className="px-4 py-2.5 font-medium">{s.name}</td><td className="px-4 py-2.5">Service</td><td className="px-4 py-2.5 text-right font-mono tabular-nums">₹{s.unitPrice}</td><td className="px-4 py-2.5 text-right text-slate-400">N/A</td><td className="px-4 py-2.5 text-right text-slate-400">—</td></tr>
                ))}
                {data.products.map((p) => (
                  <tr key={p.productId}>
                    <td className="px-4 py-2.5 font-medium">{p.name}</td>
                    <td className="px-4 py-2.5">Product</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums">₹{p.unitPrice}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums">{p.stockQty}</td>
                    <td className="px-4 py-2.5 text-right">
                      {canOperate && (
                        <div className="inline-flex gap-1">
                          <button type="button" onClick={() => void lpgApi.adjustStock(p.productId, -1, 'Sale / Out').then(() => onRefresh('Stock updated.')).catch((err) => onError((err as Error).message))} className="px-2 py-1 rounded border border-slate-300 dark:border-slate-700 cursor-pointer">-1</button>
                          <button type="button" onClick={() => void lpgApi.adjustStock(p.productId, 5, 'Restock').then(() => onRefresh('Stock updated.')).catch((err) => onError((err as Error).message))} className="px-2 py-1 rounded bg-[#0D2A6C] text-white cursor-pointer">+5</button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
                {data.services.length === 0 && data.products.length === 0 && (
                  <tr><td colSpan={5} className="px-4 py-8 text-center text-slate-500">No LPG services or products added yet.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {(tab === 'replacement' || tab === 'replacements') && (
        <div className="space-y-4">
          <div className="bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/60 rounded-lg px-4 py-2.5 text-xs text-amber-900 dark:text-amber-200 flex items-center gap-2">
            <Lock className="h-4 w-4 shrink-0" /> Immutable replacement history: records are append-only and cannot be deleted or overwritten.
          </div>
          {canOperate && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void lpgApi.recordReplacement({
                  connectionId: repConnId || data.connections[0]?.connectionId || '',
                  itemName: repItem,
                  oldSerial: repOld,
                  newSerial: repNew,
                  reason: repReason,
                  chargeAmount: Number(repCost) || 0,
                }).then(() => { setRepItem(''); setRepOld(''); setRepNew(''); setRepReason(''); setRepCost('0'); return onRefresh('Immutable replacement logged.'); }).catch((err) => onError((err as Error).message));
              }}
              className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 grid grid-cols-1 md:grid-cols-3 gap-2 text-xs"
            >
              <select value={repConnId || data.connections[0]?.connectionId || ''} onChange={(e) => setRepConnId(e.target.value)} className="px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950">
                <option value="">Select Connection...</option>
                {data.connections.map((c) => <option key={c.connectionId} value={c.connectionId}>{c.consumerNumber}</option>)}
              </select>
              <input value={repItem} onChange={(e) => setRepItem(e.target.value)} placeholder="Item name *" className="px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
              <input type="number" value={repCost} onChange={(e) => setRepCost(e.target.value)} placeholder="Charge ₹" className="px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono" />
              <input value={repOld} onChange={(e) => setRepOld(e.target.value)} placeholder="Old serial *" className="px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono" />
              <input value={repNew} onChange={(e) => setRepNew(e.target.value)} placeholder="New serial *" className="px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono" />
              <input value={repReason} onChange={(e) => setRepReason(e.target.value)} placeholder="Reason *" className="px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
              <button type="submit" className="md:col-span-3 justify-self-start px-4 py-2 rounded bg-[#0D2A6C] text-white font-semibold cursor-pointer">Lock Immutable Replacement</button>
            </form>
          )}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                <tr><th className="px-4 py-2.5">History ID</th><th className="px-4 py-2.5">Type</th><th className="px-4 py-2.5">Item</th><th className="px-4 py-2.5">Old → New</th><th className="px-4 py-2.5">Reason</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {data.productHistory.length === 0 ? <tr><td colSpan={5} className="px-4 py-8 text-center text-slate-500">No replacement or stock history yet.</td></tr> : data.productHistory.map((h) => (
                  <tr key={h.historyId}><td className="px-4 py-2.5 font-mono">{h.historyId}</td><td className="px-4 py-2.5">{h.recordType}</td><td className="px-4 py-2.5">{h.itemName}</td><td className="px-4 py-2.5 font-mono">{h.oldSerial ? `${h.oldSerial} → ${h.newSerial}` : h.stockDelta}</td><td className="px-4 py-2.5">{h.reason}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'payments' && (
        <div className="space-y-4">
          {canOperate && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void lpgApi.recordPayment({
                  customerId: payCustId || consumers[0]?.customerId || '',
                  category: payCat,
                  amount: Number(payAmt) || 0,
                  mode: payMode,
                  remarks: payRem,
                }).then(() => { setPayAmt('0'); setPayRem(''); return onRefresh('Payment recorded.'); }).catch((err) => onError((err as Error).message));
              }}
              className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 grid grid-cols-1 md:grid-cols-5 gap-2 text-xs"
            >
              <select value={payCustId || consumers[0]?.customerId || ''} onChange={(e) => setPayCustId(e.target.value)} className="px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950">
                <option value="">Select CRM Customer...</option>
                {consumers.map((c) => <option key={c.customerId} value={c.customerId}>{c.fullName}</option>)}
              </select>
              <select value={payCat} onChange={(e) => setPayCat(e.target.value as LpgPaymentCategory)} className="px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950">
                <option>Cylinder Value</option><option>Delivery / Handling Charge</option><option>Local Service Fee</option><option>Product Sale</option><option>Replacement Charge</option><option>Refund</option>
              </select>
              <input type="number" min={1} value={payAmt} onChange={(e) => setPayAmt(e.target.value)} placeholder="Amount ₹" className="px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono" />
              <select value={payMode} onChange={(e) => setPayMode(e.target.value as LpgPaymentMode)} className="px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950">
                <option>Cash</option><option>UPI</option><option>Bank Transfer</option>
              </select>
              <button type="submit" className="px-4 py-2 rounded bg-[#0D2A6C] text-white font-semibold cursor-pointer">Save Payment</button>
              <input value={payRem} onChange={(e) => setPayRem(e.target.value)} placeholder="Remarks..." className="md:col-span-5 px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
            </form>
          )}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                <tr><th className="px-4 py-2.5">Receipt</th><th className="px-4 py-2.5">Customer</th><th className="px-4 py-2.5">Category</th><th className="px-4 py-2.5">Mode</th><th className="px-4 py-2.5 text-right">Amount</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {data.paymentTransactions.length === 0 ? <tr><td colSpan={5} className="px-4 py-8 text-center text-slate-500">No payment entries yet.</td></tr> : data.paymentTransactions.map((p) => (
                  <tr key={p.paymentId}><td className="px-4 py-2.5 font-mono">{p.erpReceiptNo}</td><td className="px-4 py-2.5">{p.customerName}</td><td className="px-4 py-2.5">{p.category}</td><td className="px-4 py-2.5">{p.mode}</td><td className="px-4 py-2.5 text-right font-mono tabular-nums">₹{p.amount.toLocaleString('en-IN')}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'cash-register' && (
        <div className="space-y-5">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4 text-xs">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Daily Cash Register ({data.cashRegister.date})</h2>
              <p className="font-mono text-slate-500">Closing = Opening + Cash Received + Other Receipts − Expenses − Refunds − Bank Deposits</p>
            </div>
            <div className="grid grid-cols-2 lg:grid-cols-3 gap-3">
              <div><label className="block font-semibold mb-1">Opening Balance</label><input disabled={!canManage} type="number" value={cashOpen} onChange={(e) => setCashOpen(e.target.value)} className="w-full px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono" /></div>
              <div><label className="block font-semibold mb-1">Cash Received (Auto)</label><div className="px-3 py-2 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800 font-mono font-semibold">₹{data.cashRegister.cashReceived}</div></div>
              <div><label className="block font-semibold mb-1">Other Receipts</label><input disabled={!canManage} type="number" value={cashOther} onChange={(e) => setCashOther(e.target.value)} className="w-full px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono" /></div>
              <div><label className="block font-semibold mb-1">Expenses</label><input disabled={!canManage} type="number" value={cashExp} onChange={(e) => setCashExp(e.target.value)} className="w-full px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono" /></div>
              <div><label className="block font-semibold mb-1">Refunds</label><input disabled={!canManage} type="number" value={cashRef} onChange={(e) => setCashRef(e.target.value)} className="w-full px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono" /></div>
              <div><label className="block font-semibold mb-1">Bank Deposits</label><input disabled={!canManage} type="number" value={cashDep} onChange={(e) => setCashDep(e.target.value)} className="w-full px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono" /></div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-200 dark:border-slate-800">
              <div className="text-lg font-bold font-mono tabular-nums">Expected Closing: ₹{data.cashRegister.expectedClosingCash.toLocaleString('en-IN')}</div>
              {canManage && (
                <div className="flex flex-wrap items-center gap-2">
                  <button type="button" onClick={() => void lpgApi.updateCashRegister({ date: data.cashRegister.date, openingBalance: Number(cashOpen) || 0, otherReceipts: Number(cashOther) || 0, expenses: Number(cashExp) || 0, refunds: Number(cashRef) || 0, bankDeposits: Number(cashDep) || 0, notes: '' }).then(() => onRefresh('Cash register updated.')).catch((err) => onError((err as Error).message))} className="px-3 py-2 rounded bg-[#0D2A6C] text-white font-semibold cursor-pointer">Save Register</button>
                  <input type="number" value={cashActual} onChange={(e) => setCashActual(e.target.value)} placeholder="Counted ₹" className="w-28 px-2 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono" />
                  <button type="button" onClick={() => void lpgApi.closeCashRegister({ date: data.cashRegister.date, actualCountedCash: Number(cashActual) || 0, notes: 'Daily closing' }).then(() => onRefresh('Immutable cash closing locked.')).catch((err) => onError((err as Error).message))} className="px-3 py-2 rounded bg-emerald-700 text-white font-semibold cursor-pointer">Close Day</button>
                </div>
              )}
            </div>
          </div>

          {/* Cylinder Stock Ledger & Physical Verification */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
                  <PackageCheck className="h-4 w-4 text-[#0D2A6C] dark:text-blue-400" />
                  Cylinder Stock Ledger &amp; Physical Verification
                </h2>
                <p className="text-slate-500">As of IST date {data.stock?.asOfDate ?? data.cashRegister.date}</p>
              </div>
              <span className={`px-2.5 py-1 rounded border text-[11px] font-bold ${stockVarianceBadge(data.stock?.overallStatus ?? 'Not verified')}`}>
                {data.stock?.overallStatus ?? 'Not verified'}
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-3 py-2">Variant</th>
                    <th className="px-3 py-2 text-right">Filled</th>
                    <th className="px-3 py-2 text-right">Empty</th>
                    <th className="px-3 py-2 text-right">Total</th>
                    <th className="px-3 py-2 text-right">Today (In / Deliv / Emp Ret)</th>
                    <th className="px-3 py-2 text-right">Last Physical Variance</th>
                    <th className="px-3 py-2 text-right">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {(data.stock?.variants ?? []).map((v) => (
                    <tr key={v.variant}>
                      <td className="px-3 py-2 font-mono font-semibold">{v.variant}</td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums font-bold">{v.filled}</td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums">{v.empty}</td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums">{v.total}</td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-500">
                        +{v.receivedFilledToday} / -{v.deliveredFilledToday} / -{v.emptiesReturnedToday}
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums">
                        {v.lastVerification
                          ? `F: ${v.lastVerification.varianceFilled >= 0 ? '+' : ''}${v.lastVerification.varianceFilled}, E: ${v.lastVerification.varianceEmpty >= 0 ? '+' : ''}${v.lastVerification.varianceEmpty}`
                          : '—'}
                      </td>
                      <td className="px-3 py-2 text-right">
                        <span className={`inline-block px-2 py-0.5 rounded border text-[10px] font-semibold ${stockVarianceBadge(v.varianceStatus)}`}>
                          {v.varianceStatus}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {canOperate && (
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 pt-2">
                {/* (a) Record Received Filled */}
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void lpgApi
                      .recordStockMovement({
                        variant: stRecvVariant,
                        bucket: 'FILLED',
                        movementType: 'RECEIVED_FILLED',
                        quantity: Number(stRecvQty) || 0,
                        referenceId: stRecvRef,
                        reason: stRecvReason,
                      })
                      .then(() => {
                        setStRecvQty('1');
                        setStRecvRef('');
                        return onRefresh(`Recorded received filled ${stRecvVariant} cylinders.`);
                      })
                      .catch((err) => onError((err as Error).message));
                  }}
                  className="rounded-md border border-slate-200 dark:border-slate-800 p-3 space-y-2"
                >
                  <p className="font-bold text-slate-900 dark:text-white">(a) Record Received Filled</p>
                  <div className="grid grid-cols-2 gap-2">
                    <select value={stRecvVariant} onChange={(e) => setStRecvVariant(e.target.value as LpgCylinderVariant)} className="px-2 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950">
                      <option value="14.2 kg">14.2 kg</option>
                      <option value="5.0 kg">5.0 kg</option>
                      <option value="19 kg">19 kg</option>
                    </select>
                    <input type="number" min={1} value={stRecvQty} onChange={(e) => setStRecvQty(e.target.value)} placeholder="Qty" className="px-2 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono" />
                  </div>
                  <input value={stRecvRef} onChange={(e) => setStRecvRef(e.target.value)} placeholder="Challan / Invoice ref (optional)" className="w-full px-2 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono" />
                  <input value={stRecvReason} onChange={(e) => setStRecvReason(e.target.value)} placeholder="Reason *" className="w-full px-2 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" required />
                  <button type="submit" className="w-full px-3 py-1.5 rounded bg-[#0D2A6C] text-white font-semibold cursor-pointer">Add Filled Stock</button>
                </form>

                {/* (b) Record Empties Sent Back */}
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void lpgApi
                      .recordStockMovement({
                        variant: stRetVariant,
                        bucket: 'EMPTY',
                        movementType: 'EMPTY_RETURNED',
                        quantity: Number(stRetQty) || 0,
                        referenceId: stRetRef,
                        reason: stRetReason,
                      })
                      .then(() => {
                        setStRetQty('1');
                        setStRetRef('');
                        return onRefresh(`Recorded empty ${stRetVariant} cylinders sent back.`);
                      })
                      .catch((err) => onError((err as Error).message));
                  }}
                  className="rounded-md border border-slate-200 dark:border-slate-800 p-3 space-y-2"
                >
                  <p className="font-bold text-slate-900 dark:text-white">(b) Empties Sent Back</p>
                  <div className="grid grid-cols-2 gap-2">
                    <select value={stRetVariant} onChange={(e) => setStRetVariant(e.target.value as LpgCylinderVariant)} className="px-2 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950">
                      <option value="14.2 kg">14.2 kg</option>
                      <option value="5.0 kg">5.0 kg</option>
                      <option value="19 kg">19 kg</option>
                    </select>
                    <input type="number" min={1} value={stRetQty} onChange={(e) => setStRetQty(e.target.value)} placeholder="Qty" className="px-2 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono" />
                  </div>
                  <input value={stRetRef} onChange={(e) => setStRetRef(e.target.value)} placeholder="Return challan ref (optional)" className="w-full px-2 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono" />
                  <input value={stRetReason} onChange={(e) => setStRetReason(e.target.value)} placeholder="Reason *" className="w-full px-2 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" required />
                  <button type="submit" className="w-full px-3 py-1.5 rounded bg-slate-800 dark:bg-slate-700 text-white font-semibold cursor-pointer">Return Empties</button>
                </form>

                {/* (c) Enter Physical Count per Variant */}
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void lpgApi
                      .verifyStock({
                        variant: stVerVariant,
                        countedFilled: Number(stVerFilled) || 0,
                        countedEmpty: Number(stVerEmpty) || 0,
                        notes: stVerNotes,
                      })
                      .then((rec) => {
                        setStVerNotes('');
                        return onRefresh(`Physical verification ${rec.variant}: ${rec.status}`);
                      })
                      .catch((err) => onError((err as Error).message));
                  }}
                  className="rounded-md border border-slate-200 dark:border-slate-800 p-3 space-y-2"
                >
                  <p className="font-bold text-slate-900 dark:text-white">(c) Physical Count Verify</p>
                  <select value={stVerVariant} onChange={(e) => setStVerVariant(e.target.value as LpgCylinderVariant)} className="w-full px-2 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950">
                    <option value="14.2 kg">14.2 kg</option>
                    <option value="5.0 kg">5.0 kg</option>
                    <option value="19 kg">19 kg</option>
                  </select>
                  <div className="grid grid-cols-2 gap-2">
                    <input type="number" min={0} value={stVerFilled} onChange={(e) => setStVerFilled(e.target.value)} placeholder="Counted Filled" className="px-2 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono" />
                    <input type="number" min={0} value={stVerEmpty} onChange={(e) => setStVerEmpty(e.target.value)} placeholder="Counted Empty" className="px-2 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono" />
                  </div>
                  <input value={stVerNotes} onChange={(e) => setStVerNotes(e.target.value)} placeholder="Verification note (optional)" className="w-full px-2 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
                  <button type="submit" className="w-full px-3 py-1.5 rounded bg-emerald-700 text-white font-semibold cursor-pointer">Verify Stock</button>
                </form>
              </div>
            )}

            {/* (d) Reverse a Movement with Mandatory Reason */}
            {canOperate && (data.stock?.movements ?? []).length > 0 && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const idToReverse = revMoveId || data.stock.movements.find((m) => m.movementType !== 'REVERSAL' && !m.reversedByMovementId)?.movementId || '';
                  if (!idToReverse) {
                    onError('Select a non-reversed stock movement first.');
                    return;
                  }
                  if (!revReason.trim()) {
                    onError('Enter a mandatory reason to reverse a stock movement.');
                    return;
                  }
                  void lpgApi
                    .reverseStockMovement(idToReverse, revReason.trim())
                    .then(() => {
                      setRevMoveId('');
                      setRevReason('');
                      return onRefresh(`Reversed stock movement ${idToReverse}.`);
                    })
                    .catch((err) => onError((err as Error).message));
                }}
                className="rounded-md border border-amber-200 dark:border-amber-900/60 bg-amber-50/50 dark:bg-amber-950/20 p-3 flex flex-wrap items-center gap-2"
              >
                <span className="font-bold flex items-center gap-1 text-amber-900 dark:text-amber-200">
                  <RotateCcw className="h-3.5 w-3.5" /> (d) Reverse Movement:
                </span>
                <select
                  value={revMoveId}
                  onChange={(e) => setRevMoveId(e.target.value)}
                  className="px-2 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                >
                  <option value="">Select movement...</option>
                  {data.stock.movements
                    .filter((m) => m.movementType !== 'REVERSAL' && !m.reversedByMovementId)
                    .map((m) => (
                      <option key={m.movementId} value={m.movementId}>
                        {m.movementId} · {m.variant} {m.bucket} {m.quantityDelta > 0 ? `+${m.quantityDelta}` : m.quantityDelta} ({m.movementType})
                      </option>
                    ))}
                </select>
                <input
                  value={revReason}
                  onChange={(e) => setRevReason(e.target.value)}
                  placeholder="Mandatory reversal reason *"
                  className="flex-1 min-w-[200px] px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                  required
                />
                <button type="submit" className="px-3 py-1.5 rounded bg-amber-700 text-white font-semibold cursor-pointer">
                  Reverse Entry
                </button>
              </form>
            )}

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-3 py-2">Movement ID</th>
                    <th className="px-3 py-2">IST Time</th>
                    <th className="px-3 py-2">Variant / Bucket</th>
                    <th className="px-3 py-2">Type</th>
                    <th className="px-3 py-2 text-right">Delta</th>
                    <th className="px-3 py-2">Reason</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {(data.stock?.movements ?? []).length === 0 ? (
                    <tr><td colSpan={6} className="px-3 py-5 text-center text-slate-500">No cylinder stock movements recorded yet.</td></tr>
                  ) : (
                    data.stock.movements.slice(0, 25).map((m) => (
                      <tr key={m.movementId} className={m.reversedByMovementId ? 'opacity-60 line-through' : ''}>
                        <td className="px-3 py-2 font-mono">{m.movementId}</td>
                        <td className="px-3 py-2 font-mono text-slate-500">{m.istTimestamp.slice(0, 19).replace('T', ' ')}</td>
                        <td className="px-3 py-2 font-mono">{m.variant} · {m.bucket}</td>
                        <td className="px-3 py-2">{m.movementType}</td>
                        <td className={`px-3 py-2 text-right font-mono font-bold tabular-nums ${m.quantityDelta > 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'}`}>
                          {m.quantityDelta > 0 ? `+${m.quantityDelta}` : m.quantityDelta}
                        </td>
                        <td className="px-3 py-2">{m.reason}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {tab === 'passbook' && (
        <div className="space-y-4">
          <div className="no-print flex flex-wrap gap-2 justify-between">
            <select value={pbCustId || consumers[0]?.customerId || ''} onChange={(e) => setPbCustId(e.target.value)} className="px-3 py-2 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950">
              {consumers.map((c) => <option key={c.customerId} value={c.customerId}>{c.fullName} ({c.customerId})</option>)}
            </select>
            <button type="button" onClick={() => window.print()} className="inline-flex items-center gap-1.5 px-4 py-2 rounded bg-[#0D2A6C] text-white text-xs font-semibold cursor-pointer">
              <Printer className="h-3.5 w-3.5" /> Print Passbook
            </button>
          </div>
          <div className="bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg p-6 text-xs space-y-3">
            <h2 className="text-base font-bold text-slate-900 dark:text-white">MUN COMPUTER — LPG Digital Passbook</h2>
            {selectedPbCust ? (
              <>
                <p className="font-semibold">{selectedPbCust.fullName} · {selectedPbCust.customerId} · {selectedPbCust.mobile}</p>
                <p>Connections: {data.connections.filter((c) => c.customerId === selectedPbCust.customerId).length} · Bookings: {data.bookings.filter((b) => b.customerId === selectedPbCust.customerId).length} · Payments: {data.paymentTransactions.filter((p) => p.customerId === selectedPbCust.customerId).length}</p>
              </>
            ) : <p className="text-slate-500">Select an existing CRM customer to generate passbook.</p>}
          </div>
        </div>
      )}

      {tab === 'distributors' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">LPG Distributors ({data.distributors.length})</h2>
            {canManage && onOpenAddDistributor && (
              <button
                type="button"
                onClick={onOpenAddDistributor}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded bg-[#0D2A6C] text-white text-xs font-semibold cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" /> Add Distributor
              </button>
            )}
          </div>
          {canManage && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void lpgApi.createDistributor({ name: dName, code: dCode, agencyType: 'IOCL', status: 'Active', contactPerson: '', phone: dPhone, areaCovered: dArea, serviceWindow: '', notes: '' }).then(() => { setDName(''); setDCode(''); setDPhone(''); setDArea(''); return onRefresh('Distributor saved.'); }).catch((err) => onError((err as Error).message));
              }}
              className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 grid grid-cols-1 md:grid-cols-5 gap-2 text-xs"
            >
              <input value={dName} onChange={(e) => setDName(e.target.value)} placeholder="Distributor name *" className="px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
              <input value={dCode} onChange={(e) => setDCode(e.target.value.toUpperCase())} placeholder="Code (e.g. IOCL-001)" className="px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono" />
              <input value={dPhone} onChange={(e) => setDPhone(e.target.value)} placeholder="Phone" className="px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono" />
              <input value={dArea} onChange={(e) => setDArea(e.target.value)} placeholder="Area / Block" className="px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
              <button type="submit" className="px-4 py-2 rounded bg-[#0D2A6C] text-white font-semibold cursor-pointer">Quick Add</button>
            </form>
          )}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="px-4 py-2.5">Code / ID</th>
                  <th className="px-4 py-2.5">Name</th>
                  <th className="px-4 py-2.5">Agency Type</th>
                  <th className="px-4 py-2.5">Phone</th>
                  <th className="px-4 py-2.5">Area / Block</th>
                  <th className="px-4 py-2.5">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {data.distributors.length === 0 ? <tr><td colSpan={6} className="px-4 py-8 text-center text-slate-500">No distributors configured yet.</td></tr> : data.distributors.map((d) => (
                  <tr key={d.distributorId}>
                    <td className="px-4 py-2.5 font-mono font-semibold">{d.code || d.distributorId}</td>
                    <td className="px-4 py-2.5 font-medium">{d.name}</td>
                    <td className="px-4 py-2.5">{d.agencyType ?? 'IOCL'}</td>
                    <td className="px-4 py-2.5 font-mono">{d.phone || '—'}</td>
                    <td className="px-4 py-2.5">{d.areaCovered || '—'}</td>
                    <td className="px-4 py-2.5 font-semibold">{d.status ?? (d.active ? 'Active' : 'Inactive')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'complaints' && (
        <div className="space-y-4">
          {canOperate && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void lpgApi.createComplaint({
                  connectionId: cmpConnId || data.connections[0]?.connectionId || '',
                  type: 'Ref Verification',
                  priority: 'Medium',
                  summary: cmpSummary,
                }).then(() => { setCmpSummary(''); return onRefresh('Complaint recorded.'); }).catch((err) => onError((err as Error).message));
              }}
              className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 flex flex-wrap gap-2 text-xs"
            >
              <select value={cmpConnId || data.connections[0]?.connectionId || ''} onChange={(e) => setCmpConnId(e.target.value)} className="px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950">
                <option value="">Select Connection...</option>
                {data.connections.map((c) => <option key={c.connectionId} value={c.connectionId}>{c.consumerNumber}</option>)}
              </select>
              <input value={cmpSummary} onChange={(e) => setCmpSummary(e.target.value)} placeholder="Complaint / feedback summary..." className="flex-1 min-w-[200px] px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950" />
              <button type="submit" className="px-4 py-2 rounded bg-[#0D2A6C] text-white font-semibold cursor-pointer">Log Complaint</button>
            </form>
          )}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                <tr><th className="px-4 py-2.5">ID</th><th className="px-4 py-2.5">Customer</th><th className="px-4 py-2.5">Summary</th><th className="px-4 py-2.5">Status</th><th className="px-4 py-2.5 text-right">Update</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {data.complaints.length === 0 ? <tr><td colSpan={5} className="px-4 py-8 text-center text-slate-500">No complaints recorded.</td></tr> : data.complaints.map((c) => (
                  <tr key={c.complaintId}>
                    <td className="px-4 py-2.5 font-mono">{c.complaintId}</td>
                    <td className="px-4 py-2.5">{c.customerName}</td>
                    <td className="px-4 py-2.5">{c.summary}</td>
                    <td className="px-4 py-2.5 font-semibold">{c.status}</td>
                    <td className="px-4 py-2.5 text-right">
                      {canOperate && c.status !== 'Resolved' && (
                        <button type="button" onClick={() => void lpgApi.updateComplaint(c.complaintId, { status: 'Resolved' as LpgComplaintRecord['status'] }).then(() => onRefresh('Complaint resolved.')).catch((err) => onError((err as Error).message))} className="px-2.5 py-1 rounded bg-emerald-700 text-white text-[11px] font-semibold cursor-pointer">Resolve</button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'reports' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 text-xs">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">LPG Reports &amp; Export</h2>
            <p className="text-slate-500 mt-0.5">Export live bookings with separate Internal ERP Ref and Official IndianOil Ref columns.</p>
          </div>
          <button type="button" onClick={handleCsvExport} className="inline-flex items-center gap-1.5 px-4 py-2 rounded bg-[#0D2A6C] text-white font-semibold cursor-pointer">
            <Download className="h-3.5 w-3.5" /> Export Bookings CSV
          </button>
        </div>
      )}

      {tab === 'settings' && (
        <div className="space-y-4 text-xs">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Consent-Gated Notification Dispatch Check</h2>
            <p className="text-slate-500">
              SMS Configured: <strong>{data.settings.smsProviderConfigured ? 'Yes' : 'No'}</strong> · WhatsApp Configured: <strong>{data.settings.whatsappProviderConfigured ? 'Yes' : 'No'}</strong>
            </p>
            {canOperate && (
              <div className="flex flex-wrap gap-2">
                <select value={ntfCustId || consumers[0]?.customerId || ''} onChange={(e) => setNtfCustId(e.target.value)} className="px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950">
                  {consumers.map((c) => <option key={c.customerId} value={c.customerId}>{c.fullName}</option>)}
                </select>
                <select value={ntfChannel} onChange={(e) => setNtfChannel(e.target.value as 'SMS' | 'WhatsApp')} className="px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950">
                  <option>WhatsApp</option><option>SMS</option>
                </select>
                <button type="button" onClick={() => void lpgApi.sendNotification({ customerId: ntfCustId || consumers[0]?.customerId || '', channel: ntfChannel, template: 'LPG Refill Reminder' }).then((rec) => onRefresh(`${rec.status}: ${rec.reason}`)).catch((err) => onError((err as Error).message))} className="px-4 py-2 rounded bg-[#0D2A6C] text-white font-semibold cursor-pointer">Test Consent Gate</button>
              </div>
            )}
          </div>
          {canManage && (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 flex items-center justify-between gap-4">
              <span>Require Official IndianOil Booking Ref verification before marking Delivered</span>
              <button
                type="button"
                onClick={() => void lpgApi.updateSettings({ requireRefVerificationBeforeDelivery: !data.settings.requireRefVerificationBeforeDelivery }).then(() => onRefresh('Policy updated.')).catch((err) => onError((err as Error).message))}
                className={`px-3 py-1.5 rounded font-semibold cursor-pointer ${data.settings.requireRefVerificationBeforeDelivery ? 'bg-emerald-700 text-white' : 'border border-slate-300 dark:border-slate-700'}`}
              >
                {data.settings.requireRefVerificationBeforeDelivery ? 'Enabled' : 'Disabled'}
              </button>
            </div>
          )}
        </div>
      )}

      {tab === 'audit-logs' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
              <tr><th className="px-4 py-2.5">IST Timestamp</th><th className="px-4 py-2.5">Actor / Role</th><th className="px-4 py-2.5">Action</th><th className="px-4 py-2.5">Entity</th><th className="px-4 py-2.5">Summary</th><th className="px-4 py-2.5">Before / After</th></tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {data.auditLogs.length === 0 ? <tr><td colSpan={6} className="px-4 py-8 text-center text-slate-500">No audit entries visible for your role.</td></tr> : data.auditLogs.map((l) => (
                <tr key={l.auditId}>
                  <td className="px-4 py-2.5 font-mono tabular-nums text-slate-500">{(l.istTimestamp || l.timestamp).slice(0, 19).replace('T', ' ')}</td>
                  <td className="px-4 py-2.5">{l.actor} · {l.role}</td>
                  <td className="px-4 py-2.5 font-mono">{l.action}</td>
                  <td className="px-4 py-2.5 font-mono">{l.entity}</td>
                  <td className="px-4 py-2.5">{l.summary}</td>
                  <td className="px-4 py-2.5 font-mono text-[10px] text-slate-500">
                    {l.before || l.after
                      ? `${l.before ? `B:${JSON.stringify(l.before)}` : ''}${l.before && l.after ? ' → ' : ''}${l.after ? `A:${JSON.stringify(l.after)}` : ''}`
                      : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
};
