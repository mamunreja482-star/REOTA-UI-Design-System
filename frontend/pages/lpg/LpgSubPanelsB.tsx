import React, { useEffect, useMemo, useState } from 'react';
import { Download, Lock, Pencil, Printer, RotateCcw } from 'lucide-react';
import { Modal } from '../../components/Modal';
import { Button } from '../../components/Button';
import type { LpgCrmConsumerSnapshot, LpgOverviewPayload } from '../../services/lpgApi';
import { lpgApi } from '../../services/lpgApi';
import { resolveLpgCustomerName, type LpgTabKey } from './LpgSubPanelsA';
import {
  istTodayIso,
  type LpgComplaintRecord,
  type LpgDistributorRecord,
  type LpgPaymentCategory,
  type LpgPaymentMode,
} from '../../../shared/lpgTypes';
import { FormField, LPG_FORM_GRID_CLASS, LPG_INPUT_CLASS } from './FormField';
import { LpgDistributorReceiptModal } from './LpgDistributorReceiptModal';
import { LpgReceiptModal } from './LpgReceiptModal';
import {
  LpgCustomerLabel,
  LpgCustomerSelector,
  LpgTableToolbar,
  buildFollowUpReceiptInput,
  useLpgPagination,
  type LpgReceiptInput,
} from './LpgSharedComponents';

interface PanelsBProps {
  tab: LpgTabKey;
  data: LpgOverviewPayload;
  consumers: LpgCrmConsumerSnapshot[];
  canOperate: boolean;
  canManage: boolean;
  isAdmin?: boolean;
  onRefresh: (msg?: string) => Promise<void>;
  onError: (msg: string) => void;
}

export const LpgSubPanelsB: React.FC<PanelsBProps> = ({
  tab,
  data,
  consumers,
  canOperate,
  canManage,
  isAdmin = false,
  onRefresh,
  onError,
}) => {
  // Follow-up
  const [fuCustId, setFuCustId] = useState('');
  const [fuConnId, setFuConnId] = useState('');
  const [fuChannel, setFuChannel] = useState<'Phone Call' | 'SMS' | 'WhatsApp' | 'Walk-in'>('Phone Call');
  const [fuNote, setFuNote] = useState('');
  const [opReceiptTarget, setOpReceiptTarget] = useState<LpgReceiptInput | null>(null);
  const fuPagination = useLpgPagination(data.followUps, 10);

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

  // Admin-only reversal / reopen modals
  const [reverseTarget, setReverseTarget] = useState<{ paymentId: string; erpReceiptNo: string; amount: number } | null>(null);
  const [reverseReason, setReverseReason] = useState('');
  const [reversing, setReversing] = useState(false);
  const [reopenTarget, setReopenTarget] = useState<{ closingId: string; date: string } | null>(null);
  const [reopenReason, setReopenReason] = useState('');
  const [reopening, setReopening] = useState(false);

  // Passbook
  const [pbCustId, setPbCustId] = useState('');

  // Distributor
  const [dName, setDName] = useState('');
  const [dCode, setDCode] = useState('');
  const [dPhone, setDPhone] = useState('');
  const [dArea, setDArea] = useState('');
  const [dAreaOfficeName, setDAreaOfficeName] = useState('');
  const [dAreaOfficeAddress, setDAreaOfficeAddress] = useState('');
  const distPagination = useLpgPagination(data.distributors, 10);
  const [editDistTarget, setEditDistTarget] = useState<LpgDistributorRecord | null>(null);
  const [editDistName, setEditDistName] = useState('');
  const [editDistCode, setEditDistCode] = useState('');
  const [editDistPhone, setEditDistPhone] = useState('');
  const [editDistArea, setEditDistArea] = useState('');
  const [editDistOfficeName, setEditDistOfficeName] = useState('');
  const [editDistOfficeAddress, setEditDistOfficeAddress] = useState('');
  const [savingDistEdit, setSavingDistEdit] = useState(false);
  const [receiptDist, setReceiptDist] = useState<LpgDistributorRecord | null>(null);
  const canEditDistributors = Boolean(data.canEditDistributors ?? isAdmin);

  // Complaint
  const [cmpConnId, setCmpConnId] = useState('');
  const [cmpSummary, setCmpSummary] = useState('');

  // Notifications
  const [ntfCustId, setNtfCustId] = useState('');
  const [ntfChannel, setNtfChannel] = useState<'SMS' | 'WhatsApp'>('WhatsApp');
  const [minGapDraft, setMinGapDraft] = useState(
    data.settings.minBookingGapDays ? String(data.settings.minBookingGapDays) : ''
  );
  const [savingMinGap, setSavingMinGap] = useState(false);
  useEffect(() => {
    setMinGapDraft(data.settings.minBookingGapDays ? String(data.settings.minBookingGapDays) : '');
  }, [data.settings.minBookingGapDays]);

  const customerMap = useMemo(() => new Map(consumers.map((c) => [c.customerId, c])), [consumers]);
  const connectionMap = useMemo(
    () => new Map(data.connections.map((c) => [c.connectionId, c])),
    [data.connections]
  );
  const distributorMap = useMemo(
    () => new Map(data.distributors.map((d) => [d.distributorId, d])),
    [data.distributors]
  );
  const consumerNoByCustomerId = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of data.connections) {
      if (c.customerId && c.consumerNumber && !map.has(c.customerId)) {
        map.set(c.customerId, c.consumerNumber);
      }
    }
    return map;
  }, [data.connections]);
  const connectionsForSelectedFuCust = useMemo(
    () => (fuCustId ? data.connections.filter((c) => c.customerId === fuCustId) : data.connections),
    [fuCustId, data.connections]
  );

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
                const targetConn =
                  (fuConnId ? connectionMap.get(fuConnId) : undefined) ||
                  (fuCustId ? data.connections.find((c) => c.customerId === fuCustId) : undefined) ||
                  data.connections[0];
                if (!targetConn) {
                  onError('Select a CRM customer with a linked LPG connection first.');
                  return;
                }
                void lpgApi.createFollowUp({
                  connectionId: targetConn.connectionId,
                  channel: fuChannel,
                  scheduledDate: istTodayIso(),
                  outcome: 'Open',
                  note: fuNote,
                }).then(() => { setFuNote(''); return onRefresh('Follow-up logged.'); }).catch((err) => onError((err as Error).message));
              }}
              className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3 text-xs"
            >
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Log Customer Follow-up</h2>
              <div className={LPG_FORM_GRID_CLASS}>
                <FormField
                  label="Select CRM Customer &amp; Linked Connection"
                  htmlFor="fu-cust-search"
                  required
                  className="md:col-span-2"
                >
                  <LpgCustomerSelector
                    id="fu-cust-search"
                    customers={consumers}
                    value={fuCustId}
                    onChange={(nextCustId) => {
                      setFuCustId(nextCustId);
                      const matching = nextCustId
                        ? data.connections.filter((c) => c.customerId === nextCustId)
                        : [];
                      setFuConnId(matching[0]?.connectionId || '');
                    }}
                    consumerNoByCustomerId={consumerNoByCustomerId}
                  />
                  {fuCustId && connectionsForSelectedFuCust.length === 0 && (
                    <p className="mt-1 text-[11px] text-amber-700 dark:text-amber-400">
                      No LPG connection linked to this CRM customer yet. Link one under Connections first.
                    </p>
                  )}
                  {connectionsForSelectedFuCust.length > 1 && (
                    <div className="mt-2">
                      <label htmlFor="fu-conn-id" className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                        Choose Linked Connection
                      </label>
                      <select
                        id="fu-conn-id"
                        value={fuConnId || connectionsForSelectedFuCust[0]?.connectionId || ''}
                        onChange={(e) => setFuConnId(e.target.value)}
                        className={LPG_INPUT_CLASS}
                      >
                        {connectionsForSelectedFuCust.map((c) => (
                          <option key={c.connectionId} value={c.connectionId}>
                            {c.consumerNumber} ({c.connectionType} · {c.category})
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </FormField>
                <FormField label="Follow-up Channel" htmlFor="fu-channel" required>
                  <select
                    id="fu-channel"
                    value={fuChannel}
                    onChange={(e) => setFuChannel(e.target.value as typeof fuChannel)}
                    className={LPG_INPUT_CLASS}
                  >
                    <option>Phone Call</option>
                    <option>SMS</option>
                    <option>WhatsApp</option>
                    <option>Walk-in</option>
                  </select>
                </FormField>
                <FormField label="Follow-up Note" htmlFor="fu-note" required>
                  <input
                    id="fu-note"
                    value={fuNote}
                    onChange={(e) => setFuNote(e.target.value)}
                    placeholder="Enter follow-up summary or customer response"
                    className={LPG_INPUT_CLASS}
                  />
                </FormField>
              </div>
              <div className="pt-1 flex flex-wrap items-center gap-2">
                <button
                  type="submit"
                  className="px-4 py-2 rounded bg-[#0D2A6C] hover:bg-[#091f50] text-white font-semibold cursor-pointer"
                >
                  Save Follow-up
                </button>
              </div>
            </form>
          )}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
            <LpgTableToolbar
              idPrefix="lpg-followups"
              pageSize={fuPagination.pageSize}
              onPageSizeChange={fuPagination.setPageSize}
              page={fuPagination.page}
              totalPages={fuPagination.totalPages}
              startIndex={fuPagination.startIndex}
              endIndex={fuPagination.endIndex}
              total={fuPagination.total}
              onPageChange={fuPagination.setPage}
            />
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-4 py-2.5">ID</th>
                    <th className="px-4 py-2.5">Customer</th>
                    <th className="px-4 py-2.5">Channel</th>
                    <th className="px-4 py-2.5">Outcome</th>
                    <th className="px-4 py-2.5">Note</th>
                    <th className="px-4 py-2.5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {fuPagination.slice.length === 0 ? (
                    <tr><td colSpan={6} className="px-4 py-8 text-center text-slate-500">No follow-ups logged yet.</td></tr>
                  ) : fuPagination.slice.map((f) => {
                    const conn = connectionMap.get(f.connectionId);
                    const cust = customerMap.get(f.customerId) || {
                      customerId: f.customerId,
                      fullName: f.customerName,
                      consumerNumber: conn?.consumerNumber,
                    };
                    const dist = conn?.distributorId ? distributorMap.get(conn.distributorId) : undefined;
                    return (
                      <tr key={f.followUpId}>
                        <td className="px-4 py-2.5 font-mono whitespace-nowrap">{f.followUpId}</td>
                        <td className="px-4 py-2.5 min-w-[220px] max-w-[340px]">
                          <LpgCustomerLabel customer={cust} consumerNumber={conn?.consumerNumber} compact />
                        </td>
                        <td className="px-4 py-2.5 whitespace-nowrap">{f.channel}</td>
                        <td className="px-4 py-2.5 whitespace-nowrap">{f.outcome}</td>
                        <td className="px-4 py-2.5 max-w-[260px] break-words [overflow-wrap:anywhere]">{f.note}</td>
                        <td className="px-4 py-2.5 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() =>
                              setOpReceiptTarget(
                                buildFollowUpReceiptInput({
                                  followUpId: f.followUpId,
                                  connectionId: f.connectionId,
                                  consumerNumber: conn?.consumerNumber,
                                  lpgId: conn?.lpgId,
                                  svNumber: conn?.svNumber,
                                  distributorLabel: dist ? `${dist.name}${dist.code ? ` (${dist.code})` : ''}` : '',
                                  customer: cust,
                                  channel: f.channel,
                                  outcome: f.outcome,
                                  note: f.note,
                                  scheduledDate: f.scheduledDate,
                                })
                              )
                            }
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-[11px] font-semibold cursor-pointer"
                          >
                            <Printer className="h-3 w-3" /> Receipt
                          </button>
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
                className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3 min-w-0"
              >
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Add LPG Service</h2>
                <div className={LPG_FORM_GRID_CLASS}>
                  <FormField label="Service Name" htmlFor="svc-name" required>
                    <input
                      id="svc-name"
                      value={svcName}
                      onChange={(e) => setSvcName(e.target.value)}
                      placeholder="e.g. e-KYC Assistance"
                      className={LPG_INPUT_CLASS}
                    />
                  </FormField>
                  <FormField label="Service Fee (₹)" htmlFor="svc-price" required>
                    <input
                      id="svc-price"
                      type="number"
                      min={0}
                      value={svcPrice}
                      onChange={(e) => setSvcPrice(e.target.value)}
                      placeholder="0"
                      className={`${LPG_INPUT_CLASS} font-mono tabular-nums`}
                    />
                  </FormField>
                </div>
                <div className="pt-1 flex flex-wrap items-center gap-2">
                  <button
                    type="submit"
                    className="px-4 py-2 rounded bg-[#0D2A6C] hover:bg-[#091f50] text-white font-semibold cursor-pointer"
                  >
                    Add Service
                  </button>
                </div>
              </form>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void lpgApi.createProduct({ name: prdName, category: 'Accessory', unitPrice: Number(prdPrice) || 0, stockQty: Number(prdQty) || 0, reorderLevel: 5 }).then(() => { setPrdName(''); setPrdPrice('0'); setPrdQty('0'); return onRefresh('LPG product saved.'); }).catch((err) => onError((err as Error).message));
                }}
                className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3 min-w-0"
              >
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Add LPG Product / Accessory</h2>
                <div className={LPG_FORM_GRID_CLASS}>
                  <FormField label="Product Name" htmlFor="prd-name" required className="md:col-span-2">
                    <input
                      id="prd-name"
                      value={prdName}
                      onChange={(e) => setPrdName(e.target.value)}
                      placeholder="e.g. Suraksha Hose Pipe"
                      className={LPG_INPUT_CLASS}
                    />
                  </FormField>
                  <FormField label="MRP / Unit Price (₹)" htmlFor="prd-price" required>
                    <input
                      id="prd-price"
                      type="number"
                      min={0}
                      value={prdPrice}
                      onChange={(e) => setPrdPrice(e.target.value)}
                      placeholder="0"
                      className={`${LPG_INPUT_CLASS} font-mono tabular-nums`}
                    />
                  </FormField>
                  <FormField label="Opening Stock Qty" htmlFor="prd-qty" required>
                    <input
                      id="prd-qty"
                      type="number"
                      min={0}
                      value={prdQty}
                      onChange={(e) => setPrdQty(e.target.value)}
                      placeholder="0"
                      className={`${LPG_INPUT_CLASS} font-mono tabular-nums`}
                    />
                  </FormField>
                </div>
                <div className="pt-1 flex flex-wrap items-center gap-2">
                  <button
                    type="submit"
                    className="px-4 py-2 rounded bg-[#0D2A6C] hover:bg-[#091f50] text-white font-semibold cursor-pointer"
                  >
                    Add Product
                  </button>
                </div>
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
              className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3 text-xs"
            >
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Record Immutable Product Replacement</h2>
              <div className={LPG_FORM_GRID_CLASS}>
                <FormField label="LPG Connection" htmlFor="rep-conn-id" required>
                  <select
                    id="rep-conn-id"
                    value={repConnId || data.connections[0]?.connectionId || ''}
                    onChange={(e) => setRepConnId(e.target.value)}
                    className={LPG_INPUT_CLASS}
                  >
                    <option value="">Select Connection...</option>
                    {data.connections.map((c) => (
                      <option key={c.connectionId} value={c.connectionId}>
                        {c.consumerNumber}
                      </option>
                    ))}
                  </select>
                </FormField>
                <FormField label="Item Name" htmlFor="rep-item" required>
                  <input
                    id="rep-item"
                    value={repItem}
                    onChange={(e) => setRepItem(e.target.value)}
                    placeholder="e.g. Regulator / Hose / Valve"
                    className={LPG_INPUT_CLASS}
                  />
                </FormField>
                <FormField label="Old Serial Number" htmlFor="rep-old" required>
                  <input
                    id="rep-old"
                    value={repOld}
                    onChange={(e) => setRepOld(e.target.value)}
                    placeholder="Old serial number"
                    className={`${LPG_INPUT_CLASS} font-mono`}
                  />
                </FormField>
                <FormField label="New Serial Number" htmlFor="rep-new" required>
                  <input
                    id="rep-new"
                    value={repNew}
                    onChange={(e) => setRepNew(e.target.value)}
                    placeholder="New serial number"
                    className={`${LPG_INPUT_CLASS} font-mono`}
                  />
                </FormField>
                <FormField label="Charge Amount (₹)" htmlFor="rep-cost">
                  <input
                    id="rep-cost"
                    type="number"
                    min={0}
                    value={repCost}
                    onChange={(e) => setRepCost(e.target.value)}
                    placeholder="0"
                    className={`${LPG_INPUT_CLASS} font-mono tabular-nums`}
                  />
                </FormField>
                <FormField label="Replacement Reason" htmlFor="rep-reason" required>
                  <input
                    id="rep-reason"
                    value={repReason}
                    onChange={(e) => setRepReason(e.target.value)}
                    placeholder="Reason for replacement"
                    className={LPG_INPUT_CLASS}
                  />
                </FormField>
              </div>
              <div className="pt-1 flex flex-wrap items-center gap-2">
                <button
                  type="submit"
                  className="px-4 py-2 rounded bg-[#0D2A6C] hover:bg-[#091f50] text-white font-semibold cursor-pointer"
                >
                  Lock Immutable Replacement
                </button>
              </div>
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
              className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3 text-xs"
            >
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Record LPG Payment / Receipt</h2>
              <div className={LPG_FORM_GRID_CLASS}>
                <FormField label="Select Existing CRM Customer" htmlFor="pay-cust-id" required>
                  <select
                    id="pay-cust-id"
                    value={payCustId || consumers[0]?.customerId || ''}
                    onChange={(e) => setPayCustId(e.target.value)}
                    className={LPG_INPUT_CLASS}
                  >
                    <option value="">Select CRM Customer...</option>
                    {consumers.map((c) => (
                      <option key={c.customerId} value={c.customerId}>
                        {c.fullName} ({c.customerId})
                      </option>
                    ))}
                  </select>
                </FormField>
                <FormField label="Payment Category" htmlFor="pay-cat" required>
                  <select
                    id="pay-cat"
                    value={payCat}
                    onChange={(e) => setPayCat(e.target.value as LpgPaymentCategory)}
                    className={LPG_INPUT_CLASS}
                  >
                    <option>Cylinder Value</option>
                    <option>Delivery / Handling Charge</option>
                    <option>Local Service Fee</option>
                    <option>Product Sale</option>
                    <option>Replacement Charge</option>
                    <option>Refund</option>
                  </select>
                </FormField>
                <FormField label="Amount (₹)" htmlFor="pay-amt" required>
                  <input
                    id="pay-amt"
                    type="number"
                    min={1}
                    value={payAmt}
                    onChange={(e) => setPayAmt(e.target.value)}
                    placeholder="0"
                    className={`${LPG_INPUT_CLASS} font-mono tabular-nums`}
                  />
                </FormField>
                <FormField label="Payment Mode" htmlFor="pay-mode" required>
                  <select
                    id="pay-mode"
                    value={payMode}
                    onChange={(e) => setPayMode(e.target.value as LpgPaymentMode)}
                    className={LPG_INPUT_CLASS}
                  >
                    <option>Cash</option>
                    <option>UPI</option>
                    <option>Bank Transfer</option>
                  </select>
                </FormField>
                <FormField label="Remarks" htmlFor="pay-rem" hint="Optional" className="md:col-span-2">
                  <input
                    id="pay-rem"
                    value={payRem}
                    onChange={(e) => setPayRem(e.target.value)}
                    placeholder="Optional payment remarks"
                    className={LPG_INPUT_CLASS}
                  />
                </FormField>
              </div>
              <div className="pt-1 flex flex-wrap items-center gap-2">
                <button
                  type="submit"
                  className="px-4 py-2 rounded bg-[#0D2A6C] hover:bg-[#091f50] text-white font-semibold cursor-pointer"
                >
                  Save Payment
                </button>
              </div>
            </form>
          )}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="px-4 py-2.5">Receipt</th>
                  <th className="px-4 py-2.5">Customer</th>
                  <th className="px-4 py-2.5">Category</th>
                  <th className="px-4 py-2.5">Mode</th>
                  <th className="px-4 py-2.5 text-right">Amount</th>
                  {isAdmin && <th className="px-4 py-2.5 text-right">Action</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {data.paymentTransactions.length === 0 ? (
                  <tr>
                    <td colSpan={isAdmin ? 6 : 5} className="px-4 py-8 text-center text-slate-500">
                      No payment entries yet.
                    </td>
                  </tr>
                ) : (
                  data.paymentTransactions.map((p) => (
                    <tr key={p.paymentId} className={p.isReversal ? 'bg-red-50/40 dark:bg-red-950/20' : undefined}>
                      <td className="px-4 py-2.5 font-mono">
                        <div>{p.erpReceiptNo}</div>
                        {p.isReversal && (
                          <div className="text-[10px] font-sans font-semibold text-red-700 dark:text-red-400">
                            Reversal Entry
                          </div>
                        )}
                        {p.reversedByPaymentId && (
                          <div className="text-[10px] font-sans text-amber-700 dark:text-amber-400">
                            Reversed
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-2.5">{p.customerName}</td>
                      <td className="px-4 py-2.5">{p.category}</td>
                      <td className="px-4 py-2.5">{p.mode}</td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                        {p.isReversal ? '−' : ''}₹{p.amount.toLocaleString('en-IN')}
                      </td>
                      {isAdmin && (
                        <td className="px-4 py-2.5 text-right whitespace-nowrap">
                          {!p.isReversal && !p.reversedByPaymentId ? (
                            <button
                              type="button"
                              onClick={() => {
                                setReverseReason('');
                                setReverseTarget({
                                  paymentId: p.paymentId,
                                  erpReceiptNo: p.erpReceiptNo,
                                  amount: p.amount,
                                });
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-red-300 dark:border-red-800 text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 text-[11px] font-semibold cursor-pointer"
                            >
                              <RotateCcw className="h-3 w-3" /> Reverse
                            </button>
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>
                      )}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          <Modal
            isOpen={reverseTarget !== null}
            onClose={() => {
              if (!reversing) setReverseTarget(null);
            }}
            title={`Reverse Payment ${reverseTarget?.erpReceiptNo ?? ''}`}
            size="sm"
            footer={
              <>
                <Button variant="outline" size="sm" onClick={() => setReverseTarget(null)} disabled={reversing}>
                  Cancel
                </Button>
                <Button
                  variant="danger"
                  size="sm"
                  loading={reversing}
                  disabled={!reverseReason.trim()}
                  onClick={() => {
                    if (!reverseTarget || !reverseReason.trim()) return;
                    setReversing(true);
                    void lpgApi
                      .reversePayment(reverseTarget.paymentId, reverseReason.trim())
                      .then(() => {
                        setReverseTarget(null);
                        setReverseReason('');
                        return onRefresh('Payment reversed with immutable audit trail.');
                      })
                      .catch((err) => onError((err as Error).message))
                      .finally(() => setReversing(false));
                  }}
                >
                  Confirm Reversal
                </Button>
              </>
            }
          >
            <div className="space-y-3 text-xs">
              <p className="text-slate-600 dark:text-slate-300">
                This appends an immutable reversing entry of{' '}
                <strong className="font-mono">₹{reverseTarget?.amount.toLocaleString('en-IN')}</strong>. The original
                payment record is preserved.
              </p>
              <FormField label="Reversal Reason" htmlFor="lpg-reverse-reason" required>
                <input
                  id="lpg-reverse-reason"
                  value={reverseReason}
                  onChange={(e) => setReverseReason(e.target.value)}
                  placeholder="Enter reason for reversal"
                  className={LPG_INPUT_CLASS}
                />
              </FormField>
            </div>
          </Modal>
        </div>
      )}

      {tab === 'cash-register' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4 text-xs">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Daily Cash Register ({data.cashRegister.date})</h2>
            <p className="font-mono text-slate-500">Closing = Opening + Cash Received + Other Receipts − Expenses − Refunds − Bank Deposits</p>
          </div>
          <div className={LPG_FORM_GRID_CLASS}>
            <FormField label="Opening Balance (₹)" htmlFor="cash-open">
              <input
                id="cash-open"
                disabled={!canManage}
                type="number"
                value={cashOpen}
                onChange={(e) => setCashOpen(e.target.value)}
                className={`${LPG_INPUT_CLASS} font-mono tabular-nums`}
              />
            </FormField>
            <FormField label="Cash Received (Auto)" htmlFor="cash-received" hint="Computed from today's cash payments">
              <div
                id="cash-received"
                className="w-full min-w-0 h-9 px-3 flex items-center rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800 font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100"
              >
                ₹{data.cashRegister.cashReceived.toLocaleString('en-IN')}
              </div>
            </FormField>
            <FormField label="Other Receipts (₹)" htmlFor="cash-other">
              <input
                id="cash-other"
                disabled={!canManage}
                type="number"
                value={cashOther}
                onChange={(e) => setCashOther(e.target.value)}
                className={`${LPG_INPUT_CLASS} font-mono tabular-nums`}
              />
            </FormField>
            <FormField label="Expenses (₹)" htmlFor="cash-exp">
              <input
                id="cash-exp"
                disabled={!canManage}
                type="number"
                value={cashExp}
                onChange={(e) => setCashExp(e.target.value)}
                className={`${LPG_INPUT_CLASS} font-mono tabular-nums`}
              />
            </FormField>
            <FormField label="Refunds (₹)" htmlFor="cash-ref">
              <input
                id="cash-ref"
                disabled={!canManage}
                type="number"
                value={cashRef}
                onChange={(e) => setCashRef(e.target.value)}
                className={`${LPG_INPUT_CLASS} font-mono tabular-nums`}
              />
            </FormField>
            <FormField label="Bank Deposits (₹)" htmlFor="cash-dep">
              <input
                id="cash-dep"
                disabled={!canManage}
                type="number"
                value={cashDep}
                onChange={(e) => setCashDep(e.target.value)}
                className={`${LPG_INPUT_CLASS} font-mono tabular-nums`}
              />
            </FormField>
            {canManage && (
              <FormField
                label="Actual Counted Cash (₹)"
                htmlFor="cash-actual"
                hint="Physical drawer count required to lock daily closing"
              >
                <input
                  id="cash-actual"
                  type="number"
                  value={cashActual}
                  onChange={(e) => setCashActual(e.target.value)}
                  placeholder="Enter counted cash"
                  className={`${LPG_INPUT_CLASS} font-mono tabular-nums`}
                />
              </FormField>
            )}
            <FormField label="Expected Closing Cash" htmlFor="cash-expected">
              <div
                id="cash-expected"
                className="w-full min-w-0 h-9 px-3 flex items-center rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800 text-sm font-bold font-mono tabular-nums text-slate-900 dark:text-white"
              >
                ₹{data.cashRegister.expectedClosingCash.toLocaleString('en-IN')}
              </div>
            </FormField>
          </div>
          {canManage && (
            <div className="flex flex-wrap items-center gap-2 pt-3 border-t border-slate-200 dark:border-slate-800">
              <button
                type="button"
                onClick={() =>
                  void lpgApi
                    .updateCashRegister({
                      date: data.cashRegister.date,
                      openingBalance: Number(cashOpen) || 0,
                      otherReceipts: Number(cashOther) || 0,
                      expenses: Number(cashExp) || 0,
                      refunds: Number(cashRef) || 0,
                      bankDeposits: Number(cashDep) || 0,
                      notes: '',
                    })
                    .then(() => onRefresh('Cash register updated.'))
                    .catch((err) => onError((err as Error).message))
                }
                className="px-4 py-2 rounded bg-[#0D2A6C] hover:bg-[#091f50] text-white font-semibold cursor-pointer"
              >
                Save Register
              </button>
              <button
                type="button"
                onClick={() =>
                  void lpgApi
                    .closeCashRegister({
                      date: data.cashRegister.date,
                      actualCountedCash: Number(cashActual) || 0,
                      notes: 'Daily closing',
                    })
                    .then(() => onRefresh('Immutable cash closing locked.'))
                    .catch((err) => onError((err as Error).message))
                }
                className="px-4 py-2 rounded bg-emerald-700 hover:bg-emerald-800 text-white font-semibold cursor-pointer"
              >
                Close Day
              </button>
            </div>
          )}
          {data.cashClosings.length > 0 && (
            <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-2">
              <h3 className="text-xs font-semibold text-slate-900 dark:text-white">Closed Day History</h3>
              <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-md">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                    <tr>
                      <th className="px-3 py-2">Closing ID</th>
                      <th className="px-3 py-2">Date</th>
                      <th className="px-3 py-2 text-right">Expected</th>
                      <th className="px-3 py-2 text-right">Counted</th>
                      <th className="px-3 py-2">Status</th>
                      {isAdmin && <th className="px-3 py-2 text-right">Action</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {data.cashClosings.map((cl) => (
                      <tr key={cl.closingId}>
                        <td className="px-3 py-2 font-mono">{cl.closingId}</td>
                        <td className="px-3 py-2 font-mono tabular-nums">{cl.date}</td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums">
                          ₹{cl.expectedClosingCash.toLocaleString('en-IN')}
                        </td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums">
                          ₹{cl.actualCountedCash.toLocaleString('en-IN')}
                        </td>
                        <td className="px-3 py-2">
                          {cl.reopenedAt ? (
                            <span className="text-amber-700 dark:text-amber-400 font-semibold">Reopened</span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400 font-semibold">
                              <Lock className="h-3 w-3" /> Locked
                            </span>
                          )}
                        </td>
                        {isAdmin && (
                          <td className="px-3 py-2 text-right whitespace-nowrap">
                            {!cl.reopenedAt ? (
                              <button
                                type="button"
                                onClick={() => {
                                  setReopenReason('');
                                  setReopenTarget({ closingId: cl.closingId, date: cl.date });
                                }}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-amber-300 dark:border-amber-800 text-amber-800 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/40 text-[11px] font-semibold cursor-pointer"
                              >
                                <RotateCcw className="h-3 w-3" /> Reopen Day
                              </button>
                            ) : (
                              <span className="text-slate-400">—</span>
                            )}
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
          <Modal
            isOpen={reopenTarget !== null}
            onClose={() => {
              if (!reopening) setReopenTarget(null);
            }}
            title={`Reopen Closed Day ${reopenTarget?.date ?? ''}`}
            size="sm"
            footer={
              <>
                <Button variant="outline" size="sm" onClick={() => setReopenTarget(null)} disabled={reopening}>
                  Cancel
                </Button>
                <Button
                  variant="danger"
                  size="sm"
                  loading={reopening}
                  disabled={!reopenReason.trim()}
                  onClick={() => {
                    if (!reopenTarget || !reopenReason.trim()) return;
                    setReopening(true);
                    void lpgApi
                      .reopenCashClosing(reopenTarget.closingId, reopenReason.trim())
                      .then(() => {
                        setReopenTarget(null);
                        setReopenReason('');
                        return onRefresh('Closed day reopened (original closing snapshot preserved).');
                      })
                      .catch((err) => onError((err as Error).message))
                      .finally(() => setReopening(false));
                  }}
                >
                  Confirm Reopen
                </Button>
              </>
            }
          >
            <div className="space-y-3 text-xs">
              <p className="text-slate-600 dark:text-slate-300">
                Only Admin can reopen a locked day. The original closing record{' '}
                <strong className="font-mono">{reopenTarget?.closingId}</strong> remains preserved for audit.
              </p>
              <FormField label="Reopen Reason" htmlFor="lpg-reopen-reason" required>
                <input
                  id="lpg-reopen-reason"
                  value={reopenReason}
                  onChange={(e) => setReopenReason(e.target.value)}
                  placeholder="Enter reason for reopening"
                  className={LPG_INPUT_CLASS}
                />
              </FormField>
            </div>
          </Modal>
        </div>
      )}

      {tab === 'passbook' && (
        <div className="space-y-4">
          <div className="no-print bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3 text-xs">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Generate Customer Digital Passbook</h2>
            <div className={LPG_FORM_GRID_CLASS}>
              <FormField label="Select Existing CRM Customer" htmlFor="pb-cust-id" required>
                <select
                  id="pb-cust-id"
                  value={pbCustId || consumers[0]?.customerId || ''}
                  onChange={(e) => setPbCustId(e.target.value)}
                  className={LPG_INPUT_CLASS}
                >
                  {consumers.map((c) => (
                    <option key={c.customerId} value={c.customerId}>
                      {c.fullName} ({c.customerId})
                    </option>
                  ))}
                </select>
              </FormField>
            </div>
            <div className="pt-1 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded bg-[#0D2A6C] hover:bg-[#091f50] text-white text-xs font-semibold cursor-pointer"
              >
                <Printer className="h-3.5 w-3.5" /> Print Passbook
              </button>
            </div>
          </div>
          <div className="bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg p-6 text-xs space-y-3">
            <h2 className="text-base font-bold text-slate-900 dark:text-white">MUN COMPUTER — LPG Digital Passbook</h2>
            {selectedPbCust ? (() => {
              const primaryConn = data.connections.find((c) => c.customerId === selectedPbCust.customerId);
              const prof = selectedPbCust.lpgProfile ?? primaryConn;
              const distName = prof?.distributorId
                ? data.distributors.find((d) => d.distributorId === prof.distributorId)?.name || prof.distributorId
                : '—';
              return (
                <>
                  <p className="font-semibold">{selectedPbCust.fullName} · {selectedPbCust.customerId} · {selectedPbCust.mobile}</p>
                  {prof && (
                    <p className="text-slate-700 dark:text-slate-300 font-mono text-[11px]">
                      Consumer: {prof.consumerNumber || '—'} · LPG ID: {prof.lpgId || '—'} · SV: {prof.svNumber || '—'} · {prof.connectionType} / {prof.category} · Distributor: {distName} · App: {prof.appRegistrationStatus}
                    </p>
                  )}
                  <p>Connections: {data.connections.filter((c) => c.customerId === selectedPbCust.customerId).length} · Bookings: {data.bookings.filter((b) => b.customerId === selectedPbCust.customerId).length} · Payments: {data.paymentTransactions.filter((p) => p.customerId === selectedPbCust.customerId).length}</p>
                </>
              );
            })() : <p className="text-slate-500">Select an existing CRM customer to generate passbook.</p>}
          </div>
        </div>
      )}

      {tab === 'distributors' && (() => {
        const pagedDistributors = distPagination.slice;
        const openEditDist = (d: LpgDistributorRecord) => {
          setEditDistTarget(d);
          setEditDistName(d.name || '');
          setEditDistCode(d.code || '');
          setEditDistPhone(d.phone || '');
          setEditDistArea(d.areaCovered || '');
          setEditDistOfficeName(d.areaOfficeName || '');
          setEditDistOfficeAddress(d.areaOfficeAddress || '');
        };
        return (
          <div className="space-y-4">
            {canManage && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void lpgApi
                    .createDistributor({
                      name: dName,
                      code: dCode,
                      contactPerson: '',
                      phone: dPhone,
                      areaCovered: dArea,
                      areaOfficeName: dAreaOfficeName,
                      areaOfficeAddress: dAreaOfficeAddress,
                      serviceWindow: '',
                      notes: '',
                    })
                    .then(() => {
                      setDName('');
                      setDCode('');
                      setDPhone('');
                      setDArea('');
                      setDAreaOfficeName('');
                      setDAreaOfficeAddress('');
                      distPagination.resetPage();
                      return onRefresh('Distributor saved.');
                    })
                    .catch((err) => onError((err as Error).message));
                }}
                className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3 text-xs"
              >
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Add LPG Distributor / Agency</h2>
                <div className={LPG_FORM_GRID_CLASS}>
                  <FormField label="Distributor Name" htmlFor="dist-name" required>
                    <input
                      id="dist-name"
                      required
                      value={dName}
                      onChange={(e) => setDName(e.target.value)}
                      placeholder="Enter distributor / agency name"
                      className={LPG_INPUT_CLASS}
                    />
                  </FormField>
                  <FormField label="Distributor Code" htmlFor="dist-code" hint="Optional">
                    <input
                      id="dist-code"
                      value={dCode}
                      onChange={(e) => setDCode(e.target.value)}
                      placeholder="Agency code"
                      className={`${LPG_INPUT_CLASS} font-mono`}
                    />
                  </FormField>
                  <FormField label="Phone Number" htmlFor="dist-phone">
                    <input
                      id="dist-phone"
                      value={dPhone}
                      onChange={(e) => setDPhone(e.target.value)}
                      placeholder="Contact phone number"
                      className={`${LPG_INPUT_CLASS} font-mono`}
                    />
                  </FormField>
                  <FormField label="Area Covered" htmlFor="dist-area">
                    <input
                      id="dist-area"
                      value={dArea}
                      onChange={(e) => setDArea(e.target.value)}
                      placeholder="Villages / wards / block"
                      className={LPG_INPUT_CLASS}
                    />
                  </FormField>
                  <FormField label="Area Office Name" htmlFor="dist-area-office-name" hint="Optional">
                    <input
                      id="dist-area-office-name"
                      value={dAreaOfficeName}
                      onChange={(e) => setDAreaOfficeName(e.target.value)}
                      placeholder="IndianOil / Area Office name"
                      className={LPG_INPUT_CLASS}
                    />
                  </FormField>
                  <FormField label="Area Office Address" htmlFor="dist-area-office-address" hint="Optional">
                    <input
                      id="dist-area-office-address"
                      value={dAreaOfficeAddress}
                      onChange={(e) => setDAreaOfficeAddress(e.target.value)}
                      placeholder="Area office full address"
                      className={LPG_INPUT_CLASS}
                    />
                  </FormField>
                </div>
                <div className="pt-1 flex flex-wrap items-center gap-2">
                  <button
                    type="submit"
                    className="px-4 py-2 rounded bg-[#0D2A6C] hover:bg-[#091f50] text-white font-semibold cursor-pointer"
                  >
                    Add Distributor
                  </button>
                </div>
              </form>
            )}

            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
              <LpgTableToolbar
                idPrefix="dist"
                pageSize={distPagination.pageSize}
                onPageSizeChange={distPagination.setPageSize}
                page={distPagination.page}
                totalPages={distPagination.totalPages}
                startIndex={distPagination.startIndex}
                endIndex={distPagination.endIndex}
                total={distPagination.total}
                onPageChange={distPagination.setPage}
              />

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                    <tr>
                      <th className="px-4 py-2.5">ID</th>
                      <th className="px-4 py-2.5">Name</th>
                      <th className="px-4 py-2.5">Code</th>
                      <th className="px-4 py-2.5">Phone</th>
                      <th className="px-4 py-2.5">Area Covered</th>
                      <th className="px-4 py-2.5">Area Office</th>
                      <th className="px-4 py-2.5 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {pagedDistributors.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                          No distributors configured yet.
                        </td>
                      </tr>
                    ) : (
                      pagedDistributors.map((d) => (
                        <tr key={d.distributorId} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/30">
                          <td className="px-4 py-2.5 font-mono whitespace-nowrap">{d.distributorId}</td>
                          <td className="px-4 py-2.5 font-medium">{d.name}</td>
                          <td className="px-4 py-2.5 font-mono">{d.code || '—'}</td>
                          <td className="px-4 py-2.5 font-mono whitespace-nowrap">{d.phone || '—'}</td>
                          <td className="px-4 py-2.5">{d.areaCovered || '—'}</td>
                          <td className="px-4 py-2.5 max-w-[260px]">
                            {d.areaOfficeName || d.areaOfficeAddress ? (
                              <div className="space-y-0.5 leading-snug">
                                {d.areaOfficeName && (
                                  <div className="font-medium text-slate-900 dark:text-slate-100">
                                    {d.areaOfficeName}
                                  </div>
                                )}
                                {d.areaOfficeAddress && (
                                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                                    {d.areaOfficeAddress}
                                  </div>
                                )}
                              </div>
                            ) : (
                              <span className="text-slate-400">—</span>
                            )}
                          </td>
                          <td className="px-4 py-2.5 text-right whitespace-nowrap">
                            <div className="inline-flex items-center justify-end gap-1.5">
                              {canEditDistributors && (
                                <button
                                  type="button"
                                  onClick={() => openEditDist(d)}
                                  title="Edit distributor (Admin only, audited)"
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/30 hover:bg-amber-100 dark:hover:bg-amber-900/40 text-amber-800 dark:text-amber-300 text-[11px] font-semibold cursor-pointer"
                                >
                                  <Pencil className="h-3 w-3" /> Edit
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => setReceiptDist(d)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-[11px] font-semibold cursor-pointer"
                              >
                                <Printer className="h-3 w-3" /> Receipt
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            <Modal
              isOpen={Boolean(editDistTarget)}
              onClose={() => !savingDistEdit && setEditDistTarget(null)}
              title="Edit LPG Distributor"
              subtitle={
                editDistTarget
                  ? `${editDistTarget.distributorId} · Changes are saved with a before/after Audit Log entry.`
                  : undefined
              }
              size="lg"
              footer={
                <>
                  <Button
                    variant="secondary"
                    disabled={savingDistEdit}
                    onClick={() => setEditDistTarget(null)}
                  >
                    Cancel
                  </Button>
                  <Button
                    variant="primary"
                    disabled={savingDistEdit || !editDistName.trim()}
                    onClick={() => {
                      if (!editDistTarget) return;
                      setSavingDistEdit(true);
                      void lpgApi
                        .updateDistributor(editDistTarget.distributorId, {
                          name: editDistName.trim(),
                          code: editDistCode.trim(),
                          phone: editDistPhone.trim(),
                          areaCovered: editDistArea.trim(),
                          areaOfficeName: editDistOfficeName.trim(),
                          areaOfficeAddress: editDistOfficeAddress.trim(),
                        })
                        .then(() => {
                          setEditDistTarget(null);
                          return onRefresh(`Updated ${editDistTarget.distributorId} with audit log.`);
                        })
                        .catch((err) => onError((err as Error).message))
                        .finally(() => setSavingDistEdit(false));
                    }}
                  >
                    {savingDistEdit ? 'Saving...' : 'Save Changes'}
                  </Button>
                </>
              }
            >
              <div className={LPG_FORM_GRID_CLASS}>
                <FormField label="Distributor Name" htmlFor="edit-dist-name" required>
                  <input
                    id="edit-dist-name"
                    value={editDistName}
                    onChange={(e) => setEditDistName(e.target.value)}
                    placeholder="Enter distributor / agency name"
                    className={LPG_INPUT_CLASS}
                  />
                </FormField>
                <FormField label="Distributor Code" htmlFor="edit-dist-code" hint="Optional">
                  <input
                    id="edit-dist-code"
                    value={editDistCode}
                    onChange={(e) => setEditDistCode(e.target.value)}
                    placeholder="Agency code"
                    className={`${LPG_INPUT_CLASS} font-mono`}
                  />
                </FormField>
                <FormField label="Phone Number" htmlFor="edit-dist-phone">
                  <input
                    id="edit-dist-phone"
                    value={editDistPhone}
                    onChange={(e) => setEditDistPhone(e.target.value)}
                    placeholder="Contact phone number"
                    className={`${LPG_INPUT_CLASS} font-mono`}
                  />
                </FormField>
                <FormField label="Area Covered" htmlFor="edit-dist-area">
                  <input
                    id="edit-dist-area"
                    value={editDistArea}
                    onChange={(e) => setEditDistArea(e.target.value)}
                    placeholder="Villages / wards / block"
                    className={LPG_INPUT_CLASS}
                  />
                </FormField>
                <FormField label="Area Office Name" htmlFor="edit-dist-office-name" hint="Optional">
                  <input
                    id="edit-dist-office-name"
                    value={editDistOfficeName}
                    onChange={(e) => setEditDistOfficeName(e.target.value)}
                    placeholder="IndianOil / Area Office name"
                    className={LPG_INPUT_CLASS}
                  />
                </FormField>
                <FormField label="Area Office Address" htmlFor="edit-dist-office-address" hint="Optional">
                  <input
                    id="edit-dist-office-address"
                    value={editDistOfficeAddress}
                    onChange={(e) => setEditDistOfficeAddress(e.target.value)}
                    placeholder="Area office full address"
                    className={LPG_INPUT_CLASS}
                  />
                </FormField>
              </div>
            </Modal>

            <LpgDistributorReceiptModal
              distributor={receiptDist}
              data={data}
              onClose={() => setReceiptDist(null)}
            />
          </div>
        );
      })()}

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
              className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3 text-xs"
            >
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Log Complaint or Feedback</h2>
              <div className={LPG_FORM_GRID_CLASS}>
                <FormField label="LPG Connection" htmlFor="cmp-conn-id" required>
                  <select
                    id="cmp-conn-id"
                    value={cmpConnId || data.connections[0]?.connectionId || ''}
                    onChange={(e) => setCmpConnId(e.target.value)}
                    className={LPG_INPUT_CLASS}
                  >
                    <option value="">Select Connection...</option>
                    {data.connections.map((c) => (
                      <option key={c.connectionId} value={c.connectionId}>
                        {c.consumerNumber}
                      </option>
                    ))}
                  </select>
                </FormField>
                <FormField
                  label="Complaint / Feedback Summary"
                  htmlFor="cmp-summary"
                  required
                  className="md:col-span-2"
                >
                  <input
                    id="cmp-summary"
                    value={cmpSummary}
                    onChange={(e) => setCmpSummary(e.target.value)}
                    placeholder="Describe the complaint or feedback clearly"
                    className={LPG_INPUT_CLASS}
                  />
                </FormField>
              </div>
              <div className="pt-1 flex flex-wrap items-center gap-2">
                <button
                  type="submit"
                  className="px-4 py-2 rounded bg-[#0D2A6C] hover:bg-[#091f50] text-white font-semibold cursor-pointer"
                >
                  Log Complaint
                </button>
              </div>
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
              <div className="space-y-3">
                <div className={LPG_FORM_GRID_CLASS}>
                  <FormField label="Select Existing CRM Customer" htmlFor="ntf-cust-id" required>
                    <select
                      id="ntf-cust-id"
                      value={ntfCustId || consumers[0]?.customerId || ''}
                      onChange={(e) => setNtfCustId(e.target.value)}
                      className={LPG_INPUT_CLASS}
                    >
                      {consumers.map((c) => (
                        <option key={c.customerId} value={c.customerId}>
                          {c.fullName} ({c.customerId})
                        </option>
                      ))}
                    </select>
                  </FormField>
                  <FormField label="Notification Channel" htmlFor="ntf-channel" required>
                    <select
                      id="ntf-channel"
                      value={ntfChannel}
                      onChange={(e) => setNtfChannel(e.target.value as 'SMS' | 'WhatsApp')}
                      className={LPG_INPUT_CLASS}
                    >
                      <option>WhatsApp</option>
                      <option>SMS</option>
                    </select>
                  </FormField>
                </div>
                <div className="pt-1 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      void lpgApi
                        .sendNotification({
                          customerId: ntfCustId || consumers[0]?.customerId || '',
                          channel: ntfChannel,
                          template: 'LPG Refill Reminder',
                        })
                        .then((rec) => onRefresh(`${rec.status}: ${rec.reason}`))
                        .catch((err) => onError((err as Error).message))
                    }
                    className="px-4 py-2 rounded bg-[#0D2A6C] hover:bg-[#091f50] text-white font-semibold cursor-pointer"
                  >
                    Test Consent Gate
                  </button>
                </div>
              </div>
            )}
          </div>
          {canManage && (
            <>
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
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3">
                <div className="flex flex-wrap items-end gap-3">
                  <div className="w-full sm:w-72">
                    <FormField
                      label="Minimum Booking Gap (Days, Optional)"
                      htmlFor="lpg-min-booking-gap"
                      hint="Leave blank to warn only when an open booking exists."
                    >
                      <input
                        id="lpg-min-booking-gap"
                        type="number"
                        min={1}
                        max={365}
                        step={1}
                        value={minGapDraft}
                        onChange={(e) => setMinGapDraft(e.target.value)}
                        placeholder="Unset (open-booking warning only)"
                        className={`${LPG_INPUT_CLASS} font-mono tabular-nums`}
                      />
                    </FormField>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={savingMinGap}
                      onClick={() => {
                        const trimmed = minGapDraft.trim();
                        const nextVal = trimmed === '' ? null : Number(trimmed);
                        if (nextVal !== null && (!Number.isInteger(nextVal) || nextVal < 1 || nextVal > 365)) {
                          onError('Minimum booking gap must be a whole number between 1 and 365 days, or left blank.');
                          return;
                        }
                        setSavingMinGap(true);
                        void lpgApi
                          .updateSettings({ minBookingGapDays: nextVal })
                          .then(() =>
                            onRefresh(
                              nextVal === null
                                ? 'Minimum booking gap cleared (open-booking warning only).'
                                : `Minimum booking gap set to ${nextVal} days.`
                            )
                          )
                          .catch((err) => onError((err as Error).message))
                          .finally(() => setSavingMinGap(false));
                      }}
                      className="px-4 py-2 rounded bg-[#0D2A6C] hover:bg-[#091f50] text-white font-semibold cursor-pointer disabled:opacity-50"
                    >
                      {savingMinGap ? 'Saving...' : 'Save'}
                    </button>
                    <button
                      type="button"
                      disabled={savingMinGap || (minGapDraft === '' && !data.settings.minBookingGapDays)}
                      onClick={() => {
                        setSavingMinGap(true);
                        void lpgApi
                          .updateSettings({ minBookingGapDays: null })
                          .then(() => {
                            setMinGapDraft('');
                            return onRefresh('Minimum booking gap cleared (open-booking warning only).');
                          })
                          .catch((err) => onError((err as Error).message))
                          .finally(() => setSavingMinGap(false));
                      }}
                      className="px-3 py-2 rounded border border-slate-300 dark:border-slate-700 font-semibold cursor-pointer disabled:opacity-40"
                    >
                      Clear
                    </button>
                  </div>
                </div>
                <p className="text-[11px] text-slate-500">
                  Current status:{' '}
                  <strong>
                    {data.settings.minBookingGapDays
                      ? `${data.settings.minBookingGapDays} days`
                      : 'Unset (warns only when an open booking exists)'}
                  </strong>
                </p>
              </div>
            </>
          )}
        </div>
      )}

      {tab === 'audit-logs' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
              <tr><th className="px-4 py-2.5">Timestamp</th><th className="px-4 py-2.5">Actor / Role</th><th className="px-4 py-2.5">Action</th><th className="px-4 py-2.5">Entity</th><th className="px-4 py-2.5">Summary</th></tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {data.auditLogs.length === 0 ? <tr><td colSpan={5} className="px-4 py-8 text-center text-slate-500">No audit entries visible for your role.</td></tr> : data.auditLogs.map((l) => (
                <tr key={l.auditId}>
                  <td className="px-4 py-2.5 font-mono tabular-nums text-slate-500">{l.timestamp.slice(0, 19).replace('T', ' ')}</td>
                  <td className="px-4 py-2.5">{l.actor} · {l.role}</td>
                  <td className="px-4 py-2.5 font-mono">{l.action}</td>
                  <td className="px-4 py-2.5 font-mono">{l.entity}</td>
                  <td className="px-4 py-2.5">{l.summary}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <LpgReceiptModal
        isOpen={opReceiptTarget !== null}
        onClose={() => setOpReceiptTarget(null)}
        receipt={opReceiptTarget}
      />
    </>
  );
};
