import React, { useEffect, useMemo, useState } from 'react';
import { Archive, Download, Lock, MessageCircle, Pencil, Printer, RotateCcw, Search, Trash2 } from 'lucide-react';
import { Modal } from '../../components/Modal';
import { Button } from '../../components/Button';
import type { LpgCrmConsumerSnapshot, LpgOverviewPayload } from '../../services/lpgApi';
import { lpgApi } from '../../services/lpgApi';
import { type LpgTabKey } from './LpgSubPanelsA';
import {
  LPG_PAYMENT_MODES,
  buildLpgWhatsAppUrl,
  buildPaymentDueWhatsAppText,
  computeLpgCollectionSettlement,
  computeLpgPaymentSummary,
  computeLpgRunningBalanceMap,
  isLpgComplaintOpen,
  isLpgFollowUpOpen,
  istTodayIso,
  type LpgCollectionRecord,
  type LpgComplaintRecord,
  type LpgDistributorRecord,
  type LpgPaymentCategory,
  type LpgPaymentMode,
  type LpgProductRecord,
  type LpgServiceRecord,
  type LpgTodaysWorkFilterKey,
} from '../../../shared/lpgTypes';
import { FormField, LPG_FORM_GRID_CLASS, LPG_INPUT_CLASS } from './FormField';
import { LpgDistributorReceiptModal } from './LpgDistributorReceiptModal';
import { LpgReceiptModal } from './LpgReceiptModal';
import {
  LpgCustomerLabel,
  LpgCustomerSelector,
  LpgTableToolbar,
  buildComplaintReceiptInput,
  buildFollowUpReceiptInput,
  buildPaymentReceiptInput,
  buildReplacementReceiptInput,
  buildServiceOrProductReceiptInput,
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
  todaysWorkFilter?: { key: LpgTodaysWorkFilterKey; seq: number } | null;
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
  todaysWorkFilter = null,
}) => {
  // Follow-up
  const [fuCustId, setFuCustId] = useState('');
  const [fuConnId, setFuConnId] = useState('');
  const [fuChannel, setFuChannel] = useState<'Phone Call' | 'SMS' | 'WhatsApp' | 'Walk-in'>('Phone Call');
  const [fuNote, setFuNote] = useState('');
  const [fuStatusFilter, setFuStatusFilter] = useState<'ALL' | 'TODAY' | 'OVERDUE' | 'OPEN'>('ALL');
  const [dueStatusFilter, setDueStatusFilter] = useState<'ALL' | 'OPEN_DUE'>('ALL');
  const [opReceiptTarget, setOpReceiptTarget] = useState<LpgReceiptInput | null>(null);
  const todayIst = useMemo(() => istTodayIso(), []);
  const filteredFollowUps = useMemo(
    () =>
      data.followUps.filter((f) => {
        if (fuStatusFilter === 'ALL') return true;
        if (!isLpgFollowUpOpen(f)) return false;
        if (fuStatusFilter === 'OPEN') return true;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(f.scheduledDate || '')) return false;
        if (fuStatusFilter === 'TODAY') return f.scheduledDate === todayIst;
        return f.scheduledDate < todayIst;
      }),
    [data.followUps, fuStatusFilter, todayIst]
  );
  const fuPagination = useLpgPagination(filteredFollowUps, 10);

  // Services / Products (Phase 6 unified view)
  const [svcName, setSvcName] = useState('');
  const [svcPrice, setSvcPrice] = useState('0');
  const [svcDistId, setSvcDistId] = useState('');
  const [prdName, setPrdName] = useState('');
  const [prdPrice, setPrdPrice] = useState('0');
  const [prdQty, setPrdQty] = useState('0');
  const [prdSku, setPrdSku] = useState('');
  const [prdReorder, setPrdReorder] = useState('5');
  const [prdDistId, setPrdDistId] = useState('');
  const [spSearch, setSpSearch] = useState('');
  const [spKindFilter, setSpKindFilter] = useState<'ALL' | 'Service' | 'Product' | 'Replacement' | 'Complaint'>('ALL');
  const [spShowArchived, setSpShowArchived] = useState(false);

  // Edit / Archive / Choose Sale Receipt modals for Services & Products
  const [editItemTarget, setEditItemTarget] = useState<
    | { kind: 'Service'; record: LpgServiceRecord }
    | { kind: 'Product'; record: LpgProductRecord }
    | null
  >(null);
  const [editItemName, setEditItemName] = useState('');
  const [editItemCat, setEditItemCat] = useState('');
  const [editItemPrice, setEditItemPrice] = useState('0');
  const [editItemDistId, setEditItemDistId] = useState('');
  const [editItemSku, setEditItemSku] = useState('');
  const [editItemReorder, setEditItemReorder] = useState('5');
  const [savingItemEdit, setSavingItemEdit] = useState(false);

  const [archiveTarget, setArchiveTarget] = useState<{
    kind: 'Service' | 'Product';
    id: string;
    name: string;
  } | null>(null);
  const [archiveReason, setArchiveReason] = useState('');
  const [archivingItem, setArchivingItem] = useState(false);

  const [salePickerTarget, setSalePickerTarget] = useState<{
    kind: 'Service' | 'Product';
    id: string;
    name: string;
    category: string;
    unitPrice: number;
    stockQty?: number;
    sku?: string;
    distributorId?: string;
    active: boolean;
  } | null>(null);
  const [quickSaleCustId, setQuickSaleCustId] = useState('');
  const [quickSaleAmount, setQuickSaleAmount] = useState('0');
  const [creatingQuickSale, setCreatingQuickSale] = useState(false);

  // Replacement
  const [repConnId, setRepConnId] = useState('');
  const [repProductId, setRepProductId] = useState('');
  const [repItem, setRepItem] = useState('');
  const [repOld, setRepOld] = useState('');
  const [repNew, setRepNew] = useState('');
  const [repStockDelta, setRepStockDelta] = useState('0');
  const [repDistId, setRepDistId] = useState('');
  const [repReason, setRepReason] = useState('');
  const [repCost, setRepCost] = useState('0');
  const [repSearch, setRepSearch] = useState('');
  const [repTypeFilter, setRepTypeFilter] = useState<'ALL' | 'REPLACEMENT' | 'STOCK_ADJUSTMENT'>('ALL');

  // Payment / Dues & Cash
  const [payCustId, setPayCustId] = useState('');
  const [payCollectionId, setPayCollectionId] = useState('');
  const [payCat, setPayCat] = useState<LpgPaymentCategory>('Cylinder Value');
  const [payAmt, setPayAmt] = useState('0');
  const [payMode, setPayMode] = useState<LpgPaymentMode>('Cash');
  const [payDate, setPayDate] = useState(istTodayIso());
  const [payRem, setPayRem] = useState('');
  const [paySearch, setPaySearch] = useState('');
  const [payModeFilter, setPayModeFilter] = useState<'ALL' | LpgPaymentMode>('ALL');

  // Cash Register
  const [cashOpen, setCashOpen] = useState(String(data.cashRegister.openingBalance));
  const [cashOther, setCashOther] = useState(String(data.cashRegister.otherReceipts));
  const [cashExp, setCashExp] = useState(String(data.cashRegister.expenses));
  const [cashRef, setCashRef] = useState(String(data.cashRegister.refunds));
  const [cashDep, setCashDep] = useState(String(data.cashRegister.bankDeposits));
  const [cashActual, setCashActual] = useState(String(data.cashRegister.expectedClosingCash));
  const [cashCloseNote, setCashCloseNote] = useState('');
  const closingPagination = useLpgPagination(data.cashClosings, 10);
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
  const [cmpCustId, setCmpCustId] = useState('');
  const [cmpConnId, setCmpConnId] = useState('');
  const [cmpType, setCmpType] = useState<LpgComplaintRecord['type']>('Ref Verification');
  const [cmpPriority, setCmpPriority] = useState<LpgComplaintRecord['priority']>('Medium');
  const [cmpSummary, setCmpSummary] = useState('');
  const [cmpSearch, setCmpSearch] = useState('');
  const [cmpStatusFilter, setCmpStatusFilter] = useState<'ALL' | 'OPEN_ACTIVE' | LpgComplaintRecord['status']>('ALL');
  const [editCmpTarget, setEditCmpTarget] = useState<LpgComplaintRecord | null>(null);
  const [editCmpStatus, setEditCmpStatus] = useState<LpgComplaintRecord['status']>('Open');
  const [editCmpPriority, setEditCmpPriority] = useState<LpgComplaintRecord['priority']>('Medium');
  const [editCmpSummary, setEditCmpSummary] = useState('');
  const [editCmpEscalationNote, setEditCmpEscalationNote] = useState('');
  const [editCmpResolutionNote, setEditCmpResolutionNote] = useState('');
  const [savingCmpEdit, setSavingCmpEdit] = useState(false);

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

  useEffect(() => {
    if (!todaysWorkFilter) return;
    if (todaysWorkFilter.key === 'TODAY_FOLLOWUPS') {
      setFuStatusFilter('TODAY');
    } else if (todaysWorkFilter.key === 'OVERDUE_FOLLOWUPS') {
      setFuStatusFilter('OVERDUE');
    } else if (todaysWorkFilter.key === 'PAYMENT_DUES') {
      setDueStatusFilter('OPEN_DUE');
    } else if (todaysWorkFilter.key === 'OPEN_COMPLAINTS') {
      setCmpStatusFilter('OPEN_ACTIVE');
    }
  }, [todaysWorkFilter]);

  const [hoseIntervalDraft, setHoseIntervalDraft] = useState(
    data.settings.surakshaHoseIntervalMonths ? String(data.settings.surakshaHoseIntervalMonths) : ''
  );
  const [savingHoseInterval, setSavingHoseInterval] = useState(false);
  useEffect(() => {
    setHoseIntervalDraft(
      data.settings.surakshaHoseIntervalMonths ? String(data.settings.surakshaHoseIntervalMonths) : ''
    );
  }, [data.settings.surakshaHoseIntervalMonths]);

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
  const connectionsForSelectedCmpCust = useMemo(
    () => (cmpCustId ? data.connections.filter((c) => c.customerId === cmpCustId) : data.connections),
    [cmpCustId, data.connections]
  );
  const getDistributorLabel = (distributorId?: string | null) => {
    if (!distributorId) return '—';
    const d = distributorMap.get(distributorId);
    return d ? `${d.name}${d.code ? ` (${d.code})` : ''}` : distributorId;
  };
  const collectionMap = useMemo(
    () => new Map(data.collections.map((c) => [c.collectionId, c])),
    [data.collections]
  );
  const paymentSummary = useMemo(
    () => data.paymentSummary ?? computeLpgPaymentSummary(data.paymentTransactions),
    [data.paymentSummary, data.paymentTransactions]
  );
  const runningBalanceMap = useMemo(
    () =>
      computeLpgRunningBalanceMap(
        data.paymentTransactions,
        data.cashRegister.openingBalance,
        payModeFilter
      ),
    [data.paymentTransactions, data.cashRegister.openingBalance, payModeFilter]
  );

  // Unified Phase 6 rows for Services, Products, Replacements, Complaints
  const unifiedSpRows = useMemo(() => {
    type UnifiedRow = {
      rowKey: string;
      id: string;
      name: string;
      kind: 'Service' | 'Product' | 'Replacement' | 'Complaint';
      rate: number | null;
      stock: number | null;
      reorderLevel: number | null;
      distributorId: string | null;
      distributorLabel: string;
      due: number | null;
      paymentStatus: 'Paid' | 'Partial' | 'Pending' | 'N/A';
      settlement: 'Settled' | 'Unsettled' | 'N/A';
      hasReversal: boolean;
      active: boolean;
      serviceRef?: LpgServiceRecord;
      productRef?: LpgProductRecord;
      historyRef?: (typeof data.productHistory)[number];
      complaintRef?: LpgComplaintRecord;
      searchText: string;
    };

    const getLinkedSettlement = (kind: 'Service' | 'Product' | 'Replacement', id: string, name: string) => {
      const matchedCollections = data.collections.filter(
        (col) =>
          (col.itemId && col.itemId === id) ||
          (col.itemKind === kind && col.itemName && col.itemName.toLowerCase() === name.toLowerCase())
      );
      if (matchedCollections.length === 0) {
        return { due: 0, paymentStatus: 'N/A' as const, settlement: 'N/A' as const, hasReversal: false };
      }
      let totalDue = 0;
      let totalCollected = 0;
      let totalBalance = 0;
      let hasReversal = false;
      for (const col of matchedCollections) {
        const view = computeLpgCollectionSettlement(col, data.paymentTransactions);
        totalDue += view.amountDue;
        totalCollected += view.amountCollected;
        totalBalance += view.balanceDue;
        if (view.hasReversal) hasReversal = true;
      }
      const paymentStatus: 'Paid' | 'Partial' | 'Pending' =
        totalDue > 0 && totalBalance === 0
          ? 'Paid'
          : totalCollected > 0
            ? 'Partial'
            : 'Pending';
      return {
        due: totalBalance,
        paymentStatus,
        settlement: paymentStatus === 'Paid' ? ('Settled' as const) : ('Unsettled' as const),
        hasReversal,
      };
    };

    const rows: UnifiedRow[] = [];

    for (const s of data.services) {
      if (!spShowArchived && !s.active) continue;
      const distLabel = getDistributorLabel(s.distributorId);
      const st = getLinkedSettlement('Service', s.serviceId, s.name);
      rows.push({
        rowKey: `svc-${s.serviceId}`,
        id: s.serviceId,
        name: s.name,
        kind: 'Service',
        rate: s.unitPrice,
        stock: null,
        reorderLevel: null,
        distributorId: s.distributorId || null,
        distributorLabel: distLabel,
        due: st.due,
        paymentStatus: st.paymentStatus,
        settlement: st.settlement,
        hasReversal: st.hasReversal,
        active: s.active,
        serviceRef: s,
        searchText: `${s.serviceId} ${s.name} ${s.category} service ${distLabel}`.toLowerCase(),
      });
    }

    for (const p of data.products) {
      if (!spShowArchived && !p.active) continue;
      const distLabel = getDistributorLabel(p.distributorId);
      const st = getLinkedSettlement('Product', p.productId, p.name);
      rows.push({
        rowKey: `prd-${p.productId}`,
        id: p.productId,
        name: p.name,
        kind: 'Product',
        rate: p.unitPrice,
        stock: p.stockQty,
        reorderLevel: p.reorderLevel,
        distributorId: p.distributorId || null,
        distributorLabel: distLabel,
        due: st.due,
        paymentStatus: st.paymentStatus,
        settlement: st.settlement,
        hasReversal: st.hasReversal,
        active: p.active,
        productRef: p,
        searchText: `${p.productId} ${p.name} ${p.sku} ${p.category} product ${distLabel}`.toLowerCase(),
      });
    }

    for (const h of data.productHistory) {
      if (h.recordType !== 'REPLACEMENT') continue;
      const conn = h.connectionId ? connectionMap.get(h.connectionId) : undefined;
      const prod = h.productId ? data.products.find((p) => p.productId === h.productId) : undefined;
      const distId = conn?.distributorId || prod?.distributorId || null;
      const distLabel = getDistributorLabel(distId);
      const st = getLinkedSettlement('Replacement', h.historyId, h.itemName);
      rows.push({
        rowKey: `rep-${h.historyId}`,
        id: h.historyId,
        name: `${h.itemName} (${h.oldSerial || '—'} → ${h.newSerial || '—'})`,
        kind: 'Replacement',
        rate: h.chargeAmount,
        stock: h.stockDelta,
        reorderLevel: null,
        distributorId: distId,
        distributorLabel: distLabel,
        due: h.chargeAmount > 0 ? st.due || (st.paymentStatus === 'N/A' ? h.chargeAmount : 0) : 0,
        paymentStatus: h.chargeAmount > 0 ? (st.paymentStatus === 'N/A' ? 'Pending' : st.paymentStatus) : 'N/A',
        settlement: h.chargeAmount > 0 ? (st.settlement === 'N/A' ? 'Unsettled' : st.settlement) : 'N/A',
        hasReversal: st.hasReversal,
        active: true,
        historyRef: h,
        searchText: `${h.historyId} ${h.itemName} ${h.oldSerial} ${h.newSerial} ${h.customerName} ${h.reason} replacement ${distLabel}`.toLowerCase(),
      });
    }

    for (const c of data.complaints) {
      const conn = c.connectionId ? connectionMap.get(c.connectionId) : undefined;
      const distId = c.distributorId || conn?.distributorId || null;
      const distLabel = getDistributorLabel(distId);
      rows.push({
        rowKey: `cmp-${c.complaintId}`,
        id: c.complaintId,
        name: `${c.type}: ${c.summary}`,
        kind: 'Complaint',
        rate: null,
        stock: null,
        reorderLevel: null,
        distributorId: distId,
        distributorLabel: distLabel,
        due: null,
        paymentStatus: 'N/A',
        settlement: 'N/A',
        hasReversal: false,
        active: c.status !== 'Closed',
        complaintRef: c,
        searchText: `${c.complaintId} ${c.type} ${c.priority} ${c.status} ${c.summary} ${c.customerName} ${c.escalationNote || ''} complaint ${distLabel}`.toLowerCase(),
      });
    }

    const q = spSearch.trim().toLowerCase();
    return rows.filter((r) => {
      if (spKindFilter !== 'ALL' && r.kind !== spKindFilter) return false;
      if (q && !r.searchText.includes(q)) return false;
      return true;
    });
  }, [
    data.services,
    data.products,
    data.productHistory,
    data.complaints,
    data.collections,
    data.paymentTransactions,
    connectionMap,
    distributorMap,
    spShowArchived,
    spKindFilter,
    spSearch,
  ]);
  const spPagination = useLpgPagination(unifiedSpRows, 10);

  const filteredHistoryRows = useMemo(() => {
    const q = repSearch.trim().toLowerCase();
    return data.productHistory.filter((h) => {
      if (repTypeFilter !== 'ALL' && h.recordType !== repTypeFilter) return false;
      if (!q) return true;
      return `${h.historyId} ${h.itemName} ${h.oldSerial} ${h.newSerial} ${h.reason} ${h.customerName}`
        .toLowerCase()
        .includes(q);
    });
  }, [data.productHistory, repSearch, repTypeFilter]);
  const repPagination = useLpgPagination(filteredHistoryRows, 10);

  const filteredPaymentRows = useMemo(() => {
    const q = paySearch.trim().toLowerCase();
    return data.paymentTransactions.filter((p) => {
      if (payModeFilter !== 'ALL' && p.mode !== payModeFilter) return false;
      if (!q) return true;
      return `${p.erpReceiptNo} ${p.paymentId} ${p.customerName} ${p.category} ${p.mode} ${p.itemName || ''} ${p.remarks || ''} ${p.reversalReason || ''}`
        .toLowerCase()
        .includes(q);
    });
  }, [data.paymentTransactions, paySearch, payModeFilter]);
  const payPagination = useLpgPagination(filteredPaymentRows, 10);

  const filteredCollections = useMemo(
    () =>
      data.collections.filter((col) => {
        if (dueStatusFilter === 'ALL') return true;
        return computeLpgCollectionSettlement(col, data.paymentTransactions).balanceDue > 0;
      }),
    [data.collections, data.paymentTransactions, dueStatusFilter]
  );

  const filteredComplaintRows = useMemo(() => {
    const q = cmpSearch.trim().toLowerCase();
    return data.complaints.filter((c) => {
      if (cmpStatusFilter === 'OPEN_ACTIVE') {
        if (!isLpgComplaintOpen(c)) return false;
      } else if (cmpStatusFilter !== 'ALL' && c.status !== cmpStatusFilter) {
        return false;
      }
      if (!q) return true;
      const distLabel = getDistributorLabel(c.distributorId || connectionMap.get(c.connectionId)?.distributorId);
      return `${c.complaintId} ${c.customerName} ${c.type} ${c.priority} ${c.status} ${c.summary} ${c.escalationNote || ''} ${c.resolutionNote || ''} ${distLabel}`
        .toLowerCase()
        .includes(q);
    });
  }, [data.complaints, cmpSearch, cmpStatusFilter, connectionMap, distributorMap]);
  const cmpPagination = useLpgPagination(filteredComplaintRows, 10);

  const openEditComplaintModal = (c: LpgComplaintRecord, presetStatus?: LpgComplaintRecord['status']) => {
    setEditCmpTarget(c);
    setEditCmpStatus(presetStatus ?? c.status);
    setEditCmpPriority(c.priority);
    setEditCmpSummary(c.summary);
    setEditCmpEscalationNote(c.escalationNote || '');
    setEditCmpResolutionNote(c.resolutionNote || '');
  };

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
              rightSlot={
                <select
                  id="fu-status-filter"
                  aria-label="Filter follow-ups"
                  value={fuStatusFilter}
                  onChange={(e) => {
                    setFuStatusFilter(e.target.value as typeof fuStatusFilter);
                    fuPagination.resetPage();
                  }}
                  className="h-7 px-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                >
                  <option value="ALL">All Follow-ups</option>
                  <option value="TODAY">Today&apos;s Open (IST)</option>
                  <option value="OVERDUE">Overdue Open</option>
                  <option value="OPEN">All Open</option>
                </select>
              }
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
                  void lpgApi
                    .createService({
                      name: svcName,
                      category: 'LPG Service',
                      unitPrice: Number(svcPrice) || 0,
                      distributorId: svcDistId || undefined,
                    })
                    .then(() => {
                      setSvcName('');
                      setSvcPrice('0');
                      setSvcDistId('');
                      return onRefresh('LPG service saved.');
                    })
                    .catch((err) => onError((err as Error).message));
                }}
                className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3 min-w-0"
              >
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Add LPG Service</h2>
                <div className={LPG_FORM_GRID_CLASS}>
                  <FormField label="Service Name" htmlFor="svc-name" required>
                    <input
                      id="svc-name"
                      required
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
                  <FormField label="Distributor" htmlFor="svc-dist-id" hint="Optional" className="md:col-span-2">
                    <select
                      id="svc-dist-id"
                      value={svcDistId}
                      onChange={(e) => setSvcDistId(e.target.value)}
                      className={LPG_INPUT_CLASS}
                    >
                      <option value="">All / Shop-level Service</option>
                      {data.distributors.map((d) => (
                        <option key={d.distributorId} value={d.distributorId}>
                          {d.name}{d.code ? ` (${d.code})` : ''}
                        </option>
                      ))}
                    </select>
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
                  void lpgApi
                    .createProduct({
                      name: prdName,
                      category: 'Accessory',
                      unitPrice: Number(prdPrice) || 0,
                      stockQty: Number(prdQty) || 0,
                      reorderLevel: Number(prdReorder) || 5,
                      sku: prdSku.trim() || undefined,
                      distributorId: prdDistId || undefined,
                    })
                    .then(() => {
                      setPrdName('');
                      setPrdPrice('0');
                      setPrdQty('0');
                      setPrdSku('');
                      setPrdReorder('5');
                      setPrdDistId('');
                      return onRefresh('LPG product saved.');
                    })
                    .catch((err) => onError((err as Error).message));
                }}
                className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3 min-w-0"
              >
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Add LPG Product / Accessory</h2>
                <div className={LPG_FORM_GRID_CLASS}>
                  <FormField label="Product Name" htmlFor="prd-name" required className="md:col-span-2">
                    <input
                      id="prd-name"
                      required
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
                  <FormField label="SKU" htmlFor="prd-sku" hint="Optional">
                    <input
                      id="prd-sku"
                      value={prdSku}
                      onChange={(e) => setPrdSku(e.target.value)}
                      placeholder="e.g. HOSE-1.5M"
                      className={`${LPG_INPUT_CLASS} font-mono`}
                    />
                  </FormField>
                  <FormField label="Reorder Level" htmlFor="prd-reorder">
                    <input
                      id="prd-reorder"
                      type="number"
                      min={0}
                      value={prdReorder}
                      onChange={(e) => setPrdReorder(e.target.value)}
                      className={`${LPG_INPUT_CLASS} font-mono tabular-nums`}
                    />
                  </FormField>
                  <FormField label="Distributor" htmlFor="prd-dist-id" hint="Optional" className="md:col-span-2">
                    <select
                      id="prd-dist-id"
                      value={prdDistId}
                      onChange={(e) => setPrdDistId(e.target.value)}
                      className={LPG_INPUT_CLASS}
                    >
                      <option value="">All / Shop Stock</option>
                      {data.distributors.map((d) => (
                        <option key={d.distributorId} value={d.distributorId}>
                          {d.name}{d.code ? ` (${d.code})` : ''}
                        </option>
                      ))}
                    </select>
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

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
            <LpgTableToolbar
              idPrefix="lpg-services-products"
              pageSize={spPagination.pageSize}
              onPageSizeChange={spPagination.setPageSize}
              page={spPagination.page}
              totalPages={spPagination.totalPages}
              startIndex={spPagination.startIndex}
              endIndex={spPagination.endIndex}
              total={spPagination.total}
              onPageChange={spPagination.setPage}
              rightSlot={
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative">
                    <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      id="sp-search"
                      type="search"
                      value={spSearch}
                      onChange={(e) => {
                        setSpSearch(e.target.value);
                        spPagination.resetPage();
                      }}
                      placeholder="Search name, ID, serial, distributor..."
                      className="h-7 pl-7 pr-2.5 w-48 sm:w-56 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                    />
                  </div>
                  <select
                    id="sp-kind-filter"
                    aria-label="Filter by Kind"
                    value={spKindFilter}
                    onChange={(e) => {
                      setSpKindFilter(e.target.value as typeof spKindFilter);
                      spPagination.resetPage();
                    }}
                    className="h-7 px-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-medium"
                  >
                    <option value="ALL">All Kinds</option>
                    <option value="Service">Service</option>
                    <option value="Product">Product</option>
                    <option value="Replacement">Replacement</option>
                    <option value="Complaint">Complaint</option>
                  </select>
                  <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-300 cursor-pointer select-none">
                    <input
                      id="sp-show-archived"
                      type="checkbox"
                      checked={spShowArchived}
                      onChange={(e) => {
                        setSpShowArchived(e.target.checked);
                        spPagination.resetPage();
                      }}
                    />
                    Show archived
                  </label>
                </div>
              }
            />
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-4 py-2.5">Name</th>
                    <th className="px-4 py-2.5">Kind</th>
                    <th className="px-4 py-2.5 text-right">Rate</th>
                    <th className="px-4 py-2.5 text-right">Stock</th>
                    <th className="px-4 py-2.5">Distributor</th>
                    <th className="px-4 py-2.5 text-right">Due</th>
                    <th className="px-4 py-2.5">Payment status</th>
                    <th className="px-4 py-2.5">Settlement</th>
                    <th className="px-4 py-2.5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {spPagination.slice.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="px-4 py-8 text-center text-slate-500">
                        No matching services, products, replacements, or complaints found.
                      </td>
                    </tr>
                  ) : (
                    spPagination.slice.map((row) => {
                      const isLowStock =
                        row.kind === 'Product' &&
                        row.stock !== null &&
                        row.reorderLevel !== null &&
                        row.stock <= row.reorderLevel;
                      return (
                        <tr
                          key={row.rowKey}
                          className={!row.active && (row.kind === 'Service' || row.kind === 'Product') ? 'opacity-65 bg-slate-50/70 dark:bg-slate-800/30' : undefined}
                        >
                          <td className="px-4 py-2.5 min-w-[200px] max-w-[300px]">
                            <div className="font-medium text-slate-900 dark:text-slate-100 break-words [overflow-wrap:anywhere]">
                              {row.name}
                            </div>
                            <div className="text-[10px] font-mono text-slate-500 flex flex-wrap gap-1.5">
                              <span>{row.id}</span>
                              {row.productRef?.sku && <span>SKU: {row.productRef.sku}</span>}
                              {!row.active && (row.kind === 'Service' || row.kind === 'Product') && (
                                <span className="text-amber-700 dark:text-amber-400 font-sans font-semibold">Archived</span>
                              )}
                              {row.complaintRef && (
                                <span className="font-sans text-slate-600 dark:text-slate-400">
                                  {row.complaintRef.status} · {row.complaintRef.priority}
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="px-4 py-2.5 whitespace-nowrap font-medium">{row.kind}</td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                            {row.rate !== null ? `₹${row.rate.toLocaleString('en-IN')}` : <span className="text-slate-400">—</span>}
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                            {row.kind === 'Product' && row.productRef ? (
                              <div className="inline-flex items-center justify-end gap-1.5">
                                <span className={isLowStock ? 'text-red-700 dark:text-red-400 font-bold' : ''}>
                                  {row.stock}
                                </span>
                                {canOperate && row.active && (
                                  <>
                                    <button
                                      type="button"
                                      title="Stock -1"
                                      onClick={() =>
                                        void lpgApi
                                          .adjustStock(row.productRef!.productId, -1, 'Sale / Out')
                                          .then(() => onRefresh('Stock updated.'))
                                          .catch((err) => onError((err as Error).message))
                                      }
                                      className="px-1.5 py-0.5 rounded border border-slate-300 dark:border-slate-700 text-[10px] cursor-pointer"
                                    >
                                      -1
                                    </button>
                                    <button
                                      type="button"
                                      title="Stock +5"
                                      onClick={() =>
                                        void lpgApi
                                          .adjustStock(row.productRef!.productId, 5, 'Restock')
                                          .then(() => onRefresh('Stock updated.'))
                                          .catch((err) => onError((err as Error).message))
                                      }
                                      className="px-1.5 py-0.5 rounded bg-[#0D2A6C] text-white text-[10px] cursor-pointer"
                                    >
                                      +5
                                    </button>
                                  </>
                                )}
                              </div>
                            ) : row.kind === 'Replacement' && row.stock !== null && row.stock !== 0 ? (
                              <span>{row.stock > 0 ? `+${row.stock}` : row.stock}</span>
                            ) : (
                              <span className="text-slate-400">N/A</span>
                            )}
                          </td>
                          <td className="px-4 py-2.5 max-w-[180px] break-words [overflow-wrap:anywhere]">
                            {row.distributorLabel}
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                            {row.due !== null ? (
                              <span className={row.due > 0 ? 'text-amber-700 dark:text-amber-400 font-semibold' : 'text-slate-500'}>
                                ₹{row.due.toLocaleString('en-IN')}
                              </span>
                            ) : (
                              <span className="text-slate-400">—</span>
                            )}
                          </td>
                          <td className="px-4 py-2.5 whitespace-nowrap">
                            {row.paymentStatus === 'N/A' ? (
                              <span className="text-slate-400">N/A</span>
                            ) : (
                              <span
                                className={
                                  row.paymentStatus === 'Paid'
                                    ? 'text-emerald-700 dark:text-emerald-400 font-semibold'
                                    : row.paymentStatus === 'Partial'
                                      ? 'text-amber-700 dark:text-amber-400 font-semibold'
                                      : 'text-red-700 dark:text-red-400 font-semibold'
                                }
                              >
                                {row.paymentStatus}
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-2.5 whitespace-nowrap">
                            {row.settlement === 'N/A' ? (
                              <span className="text-slate-400">N/A</span>
                            ) : (
                              <div className="space-y-0.5">
                                <span
                                  className={
                                    row.settlement === 'Settled'
                                      ? 'text-emerald-700 dark:text-emerald-400 font-semibold'
                                      : 'text-slate-700 dark:text-slate-300 font-medium'
                                  }
                                >
                                  {row.settlement}
                                </span>
                                {row.hasReversal && (
                                  <div className="text-[10px] text-amber-700 dark:text-amber-400">Has reversal</div>
                                )}
                              </div>
                            )}
                          </td>
                          <td className="px-4 py-2.5 text-right whitespace-nowrap">
                            <div className="inline-flex items-center justify-end gap-1">
                              {canManage && row.kind === 'Service' && row.serviceRef && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    const s = row.serviceRef!;
                                    setEditItemTarget({ kind: 'Service', record: s });
                                    setEditItemName(s.name);
                                    setEditItemCat(s.category);
                                    setEditItemPrice(String(s.unitPrice));
                                    setEditItemDistId(s.distributorId || '');
                                    setEditItemSku('');
                                    setEditItemReorder('0');
                                  }}
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-[11px] font-semibold cursor-pointer"
                                >
                                  <Pencil className="h-3 w-3" /> Edit
                                </button>
                              )}
                              {canManage && row.kind === 'Product' && row.productRef && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    const p = row.productRef!;
                                    setEditItemTarget({ kind: 'Product', record: p });
                                    setEditItemName(p.name);
                                    setEditItemCat(p.category);
                                    setEditItemPrice(String(p.unitPrice));
                                    setEditItemDistId(p.distributorId || '');
                                    setEditItemSku(p.sku || '');
                                    setEditItemReorder(String(p.reorderLevel ?? 5));
                                  }}
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-[11px] font-semibold cursor-pointer"
                                >
                                  <Pencil className="h-3 w-3" /> Edit
                                </button>
                              )}
                              {canOperate && row.kind === 'Complaint' && row.complaintRef && (
                                <button
                                  type="button"
                                  onClick={() => openEditComplaintModal(row.complaintRef!)}
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-[11px] font-semibold cursor-pointer"
                                >
                                  <Pencil className="h-3 w-3" /> Edit
                                </button>
                              )}
                              {isAdmin && (row.kind === 'Service' || row.kind === 'Product') && row.active && (
                                <button
                                  type="button"
                                  title="Archive item (Admin only; preserves history)"
                                  onClick={() => {
                                    setArchiveReason('');
                                    setArchiveTarget({ kind: row.kind as 'Service' | 'Product', id: row.id, name: row.name });
                                  }}
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded border border-red-300 dark:border-red-800 text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 text-[11px] font-semibold cursor-pointer"
                                >
                                  <Trash2 className="h-3 w-3" /> Delete
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => {
                                  if (row.kind === 'Service' && row.serviceRef) {
                                    const s = row.serviceRef;
                                    setQuickSaleCustId(consumers[0]?.customerId || '');
                                    setQuickSaleAmount(String(s.unitPrice));
                                    setSalePickerTarget({
                                      kind: 'Service',
                                      id: s.serviceId,
                                      name: s.name,
                                      category: s.category,
                                      unitPrice: s.unitPrice,
                                      distributorId: s.distributorId,
                                      active: s.active,
                                    });
                                  } else if (row.kind === 'Product' && row.productRef) {
                                    const p = row.productRef;
                                    setQuickSaleCustId(consumers[0]?.customerId || '');
                                    setQuickSaleAmount(String(p.unitPrice));
                                    setSalePickerTarget({
                                      kind: 'Product',
                                      id: p.productId,
                                      name: p.name,
                                      category: p.category,
                                      unitPrice: p.unitPrice,
                                      stockQty: p.stockQty,
                                      sku: p.sku,
                                      distributorId: p.distributorId,
                                      active: p.active,
                                    });
                                  } else if (row.kind === 'Replacement' && row.historyRef) {
                                    const h = row.historyRef;
                                    const conn = h.connectionId ? connectionMap.get(h.connectionId) : undefined;
                                    const cust = h.customerId ? customerMap.get(h.customerId) : undefined;
                                    const linkedCol = data.collections.find(
                                      (col) => col.itemKind === 'Replacement' && col.itemId === h.historyId
                                    );
                                    const st = linkedCol
                                      ? computeLpgCollectionSettlement(linkedCol, data.paymentTransactions)
                                      : null;
                                    setOpReceiptTarget(
                                      buildReplacementReceiptInput({
                                        historyId: h.historyId,
                                        itemName: h.itemName,
                                        oldSerial: h.oldSerial,
                                        newSerial: h.newSerial,
                                        stockDelta: h.stockDelta,
                                        reason: h.reason,
                                        chargeAmount: h.chargeAmount,
                                        paidAmount: st ? st.amountCollected : 0,
                                        amountDue: st ? st.balanceDue : h.chargeAmount,
                                        settlementStatus: st ? st.settlement : undefined,
                                        distributorLabel: row.distributorLabel === '—' ? '' : row.distributorLabel,
                                        customer: cust || (h.customerId ? { customerId: h.customerId, fullName: h.customerName } : null),
                                        consumerNumber: conn?.consumerNumber,
                                        lpgId: conn?.lpgId,
                                        svNumber: conn?.svNumber,
                                        createdAt: h.createdAt,
                                      })
                                    );
                                  } else if (row.kind === 'Complaint' && row.complaintRef) {
                                    const c = row.complaintRef;
                                    const conn = c.connectionId ? connectionMap.get(c.connectionId) : undefined;
                                    const cust = c.customerId ? customerMap.get(c.customerId) : undefined;
                                    setOpReceiptTarget(
                                      buildComplaintReceiptInput({
                                        complaintId: c.complaintId,
                                        type: c.type,
                                        priority: c.priority,
                                        status: c.status,
                                        summary: c.summary,
                                        escalationNote: c.escalationNote,
                                        resolutionNote: c.resolutionNote,
                                        distributorLabel: row.distributorLabel === '—' ? '' : row.distributorLabel,
                                        customer: cust || { customerId: c.customerId, fullName: c.customerName },
                                        consumerNumber: conn?.consumerNumber,
                                        lpgId: conn?.lpgId,
                                        svNumber: conn?.svNumber,
                                        createdAt: c.createdAt,
                                        resolvedAt: c.resolvedAt,
                                      })
                                    );
                                  }
                                }}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-[11px] font-semibold cursor-pointer"
                              >
                                <Printer className="h-3 w-3" /> Receipt
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Edit Service / Product Modal */}
          <Modal
            isOpen={editItemTarget !== null}
            onClose={() => !savingItemEdit && setEditItemTarget(null)}
            title={editItemTarget ? `Edit ${editItemTarget.kind}` : 'Edit Item'}
            size="md"
            footer={
              <>
                {editItemTarget && !editItemTarget.record.active && (
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={savingItemEdit}
                    onClick={() => {
                      if (!editItemTarget) return;
                      setSavingItemEdit(true);
                      const promise =
                        editItemTarget.kind === 'Service'
                          ? lpgApi.updateService(editItemTarget.record.serviceId, { active: true })
                          : lpgApi.updateProduct(editItemTarget.record.productId, { active: true });
                      void promise
                        .then(() => {
                          setEditItemTarget(null);
                          return onRefresh(`${editItemTarget.kind} restored with audit log.`);
                        })
                        .catch((err) => onError((err as Error).message))
                        .finally(() => setSavingItemEdit(false));
                    }}
                  >
                    Restore Archived
                  </Button>
                )}
                <Button variant="outline" size="sm" disabled={savingItemEdit} onClick={() => setEditItemTarget(null)}>
                  Cancel
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  loading={savingItemEdit}
                  disabled={!editItemName.trim()}
                  onClick={() => {
                    if (!editItemTarget) return;
                    setSavingItemEdit(true);
                    const promise =
                      editItemTarget.kind === 'Service'
                        ? lpgApi.updateService(editItemTarget.record.serviceId, {
                            name: editItemName.trim(),
                            category: editItemCat.trim() || 'LPG Service',
                            unitPrice: Number(editItemPrice) || 0,
                            distributorId: editItemDistId,
                          })
                        : lpgApi.updateProduct(editItemTarget.record.productId, {
                            name: editItemName.trim(),
                            category: editItemCat.trim() || 'Accessory',
                            unitPrice: Number(editItemPrice) || 0,
                            sku: editItemSku.trim(),
                            reorderLevel: Math.max(0, Number(editItemReorder) || 0),
                            distributorId: editItemDistId,
                          });
                    void promise
                      .then(() => {
                        setEditItemTarget(null);
                        return onRefresh(`${editItemTarget.kind} updated with audit log.`);
                      })
                      .catch((err) => onError((err as Error).message))
                      .finally(() => setSavingItemEdit(false));
                  }}
                >
                  Save Changes
                </Button>
              </>
            }
          >
            <div className={LPG_FORM_GRID_CLASS}>
              <FormField label="Name" htmlFor="edit-item-name" required className="md:col-span-2">
                <input
                  id="edit-item-name"
                  value={editItemName}
                  onChange={(e) => setEditItemName(e.target.value)}
                  className={LPG_INPUT_CLASS}
                />
              </FormField>
              <FormField label="Category" htmlFor="edit-item-cat">
                <input
                  id="edit-item-cat"
                  value={editItemCat}
                  onChange={(e) => setEditItemCat(e.target.value)}
                  className={LPG_INPUT_CLASS}
                />
              </FormField>
              <FormField label="Rate (₹)" htmlFor="edit-item-price" required>
                <input
                  id="edit-item-price"
                  type="number"
                  min={0}
                  value={editItemPrice}
                  onChange={(e) => setEditItemPrice(e.target.value)}
                  className={`${LPG_INPUT_CLASS} font-mono tabular-nums`}
                />
              </FormField>
              {editItemTarget?.kind === 'Product' && (
                <>
                  <FormField label="SKU" htmlFor="edit-item-sku">
                    <input
                      id="edit-item-sku"
                      value={editItemSku}
                      onChange={(e) => setEditItemSku(e.target.value)}
                      className={`${LPG_INPUT_CLASS} font-mono`}
                    />
                  </FormField>
                  <FormField label="Reorder Level" htmlFor="edit-item-reorder">
                    <input
                      id="edit-item-reorder"
                      type="number"
                      min={0}
                      value={editItemReorder}
                      onChange={(e) => setEditItemReorder(e.target.value)}
                      className={`${LPG_INPUT_CLASS} font-mono tabular-nums`}
                    />
                  </FormField>
                </>
              )}
              <FormField label="Distributor" htmlFor="edit-item-dist" className="md:col-span-2">
                <select
                  id="edit-item-dist"
                  value={editItemDistId}
                  onChange={(e) => setEditItemDistId(e.target.value)}
                  className={LPG_INPUT_CLASS}
                >
                  <option value="">All / Shop Level</option>
                  {data.distributors.map((d) => (
                    <option key={d.distributorId} value={d.distributorId}>
                      {d.name}{d.code ? ` (${d.code})` : ''}
                    </option>
                  ))}
                </select>
              </FormField>
            </div>
          </Modal>

          {/* Admin-only Archive Modal (never hard-deletes) */}
          <Modal
            isOpen={archiveTarget !== null}
            onClose={() => !archivingItem && setArchiveTarget(null)}
            title={`Archive ${archiveTarget?.kind ?? 'Item'}`}
            size="sm"
            footer={
              <>
                <Button variant="outline" size="sm" disabled={archivingItem} onClick={() => setArchiveTarget(null)}>
                  Cancel
                </Button>
                <Button
                  variant="danger"
                  size="sm"
                  loading={archivingItem}
                  onClick={() => {
                    if (!archiveTarget) return;
                    setArchivingItem(true);
                    const promise =
                      archiveTarget.kind === 'Service'
                        ? lpgApi.archiveService(archiveTarget.id, archiveReason.trim())
                        : lpgApi.archiveProduct(archiveTarget.id, archiveReason.trim());
                    void promise
                      .then(() => {
                        setArchiveTarget(null);
                        setArchiveReason('');
                        return onRefresh(`${archiveTarget.kind} archived (history preserved).`);
                      })
                      .catch((err) => onError((err as Error).message))
                      .finally(() => setArchivingItem(false));
                  }}
                >
                  <Archive className="h-3.5 w-3.5 mr-1 inline" /> Archive Item
                </Button>
              </>
            }
          >
            <div className="space-y-3 text-xs">
              <p className="text-slate-600 dark:text-slate-300">
                Admin-only archive for <strong>{archiveTarget?.name}</strong> (
                <span className="font-mono">{archiveTarget?.id}</span>). Historical stock, sales, and receipt records are
                preserved and never permanently deleted.
              </p>
              <FormField label="Archive Reason" htmlFor="lpg-archive-reason" hint="Optional">
                <input
                  id="lpg-archive-reason"
                  value={archiveReason}
                  onChange={(e) => setArchiveReason(e.target.value)}
                  placeholder="e.g. Discontinued / replaced by newer SKU"
                  className={LPG_INPUT_CLASS}
                />
              </FormField>
            </div>
          </Modal>

          {/* Choose Sale Receipt / Record Quick Sale Due Modal */}
          <Modal
            isOpen={salePickerTarget !== null}
            onClose={() => !creatingQuickSale && setSalePickerTarget(null)}
            title={salePickerTarget ? `Receipt for ${salePickerTarget.name}` : 'Select Sale Receipt'}
            subtitle="Choose an existing sale/payment receipt or print the item rate slip."
            size="md"
            footer={
              <>
                <Button variant="outline" size="sm" onClick={() => setSalePickerTarget(null)}>
                  Close
                </Button>
                {salePickerTarget && (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      const t = salePickerTarget;
                      setSalePickerTarget(null);
                      setOpReceiptTarget(
                        buildServiceOrProductReceiptInput({
                          itemId: t.id,
                          kind: t.kind,
                          name: t.name,
                          category: t.category,
                          sku: t.sku,
                          unitPrice: t.unitPrice,
                          stockQty: t.stockQty,
                          distributorLabel: t.distributorId ? getDistributorLabel(t.distributorId) : '',
                          active: t.active,
                          totalAmount: t.unitPrice,
                          paidAmount: 0,
                          amountDue: t.unitPrice,
                          date: istTodayIso(),
                        })
                      );
                    }}
                  >
                    <Printer className="h-3.5 w-3.5 mr-1 inline" /> Print Item Slip
                  </Button>
                )}
              </>
            }
          >
            {salePickerTarget && (() => {
              const t = salePickerTarget;
              const linkedPayments = data.paymentTransactions.filter(
                (tx) =>
                  tx.itemId === t.id ||
                  (tx.itemKind === t.kind && tx.itemName && tx.itemName.toLowerCase() === t.name.toLowerCase())
              );
              const linkedCols = data.collections.filter(
                (col) =>
                  col.itemId === t.id ||
                  (col.itemKind === t.kind && col.itemName && col.itemName.toLowerCase() === t.name.toLowerCase())
              );
              return (
                <div className="space-y-4 text-xs">
                  <div>
                    <h3 className="font-semibold text-slate-800 dark:text-slate-100 mb-2">
                      Linked Sales &amp; Payments ({linkedPayments.length})
                    </h3>
                    {linkedPayments.length === 0 ? (
                      <p className="text-slate-500 py-2">No payment receipts linked to this {t.kind.toLowerCase()} yet.</p>
                    ) : (
                      <div className="border border-slate-200 dark:border-slate-700 rounded divide-y divide-slate-100 dark:divide-slate-800 max-h-48 overflow-y-auto">
                        {linkedPayments.map((tx) => {
                          const col = tx.collectionId ? collectionMap.get(tx.collectionId) : undefined;
                          const st = col ? computeLpgCollectionSettlement(col, data.paymentTransactions) : null;
                          return (
                            <div key={tx.paymentId} className="px-3 py-2 flex items-center justify-between gap-2">
                              <div className="min-w-0">
                                <div className="font-mono font-semibold">
                                  {tx.erpReceiptNo} · {tx.isReversal ? '−' : ''}₹{tx.amount.toLocaleString('en-IN')} ({tx.mode})
                                </div>
                                <div className="text-[11px] text-slate-500 truncate">
                                  {tx.customerName} · {tx.date}
                                  {tx.isReversal ? ' · Reversal Entry' : tx.reversedByPaymentId ? ' · Reversed' : ''}
                                </div>
                              </div>
                              <button
                                type="button"
                                onClick={() => {
                                  const cust = customerMap.get(tx.customerId) || {
                                    customerId: tx.customerId,
                                    fullName: tx.customerName,
                                  };
                                  setSalePickerTarget(null);
                                  setOpReceiptTarget(
                                    buildServiceOrProductReceiptInput({
                                      itemId: t.id,
                                      kind: t.kind,
                                      name: t.name,
                                      category: t.category,
                                      sku: t.sku,
                                      unitPrice: t.unitPrice,
                                      stockQty: t.stockQty,
                                      distributorLabel: t.distributorId ? getDistributorLabel(t.distributorId) : '',
                                      active: t.active,
                                      saleRef: tx.erpReceiptNo,
                                      paymentMode: tx.mode,
                                      paymentStatus: tx.isReversal
                                        ? 'Reversal Entry'
                                        : tx.reversedByPaymentId
                                          ? 'Reversed'
                                          : st?.paymentStatus || 'Paid',
                                      settlementStatus: st?.settlement || 'Settled',
                                      customer: cust,
                                      consumerNumber: consumerNoByCustomerId.get(tx.customerId),
                                      totalAmount: st?.amountDue ?? tx.amount,
                                      paidAmount: tx.isReversal || tx.reversedByPaymentId ? 0 : st?.amountCollected ?? tx.amount,
                                      amountDue: tx.isReversal || tx.reversedByPaymentId ? 0 : st?.balanceDue ?? 0,
                                      date: tx.date,
                                      notes: tx.remarks,
                                    })
                                  );
                                }}
                                className="px-2.5 py-1 rounded bg-[#0D2A6C] text-white text-[11px] font-semibold cursor-pointer shrink-0"
                              >
                                Open Receipt
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {linkedCols.length > 0 && (
                    <div>
                      <h3 className="font-semibold text-slate-800 dark:text-slate-100 mb-2">
                        Linked Dues / Bills ({linkedCols.length})
                      </h3>
                      <div className="border border-slate-200 dark:border-slate-700 rounded divide-y divide-slate-100 dark:divide-slate-800 max-h-40 overflow-y-auto">
                        {linkedCols.map((col) => {
                          const st = computeLpgCollectionSettlement(col, data.paymentTransactions);
                          const cust = customerMap.get(col.customerId);
                          return (
                            <div key={col.collectionId} className="px-3 py-2 flex items-center justify-between gap-2">
                              <div>
                                <div className="font-mono font-medium">
                                  {col.collectionId} · Due ₹{st.amountDue.toLocaleString('en-IN')} / Bal ₹{st.balanceDue.toLocaleString('en-IN')}
                                </div>
                                <div className="text-[11px] text-slate-500">
                                  {cust?.fullName || col.customerId} · {st.paymentStatus} · {st.settlement}
                                </div>
                              </div>
                              <button
                                type="button"
                                onClick={() => {
                                  setSalePickerTarget(null);
                                  setOpReceiptTarget(
                                    buildServiceOrProductReceiptInput({
                                      itemId: t.id,
                                      kind: t.kind,
                                      name: t.name,
                                      category: t.category,
                                      sku: t.sku,
                                      unitPrice: t.unitPrice,
                                      stockQty: t.stockQty,
                                      distributorLabel: t.distributorId ? getDistributorLabel(t.distributorId) : '',
                                      active: t.active,
                                      saleRef: col.collectionId,
                                      paymentStatus: st.paymentStatus,
                                      settlementStatus: st.settlement,
                                      customer: cust || { customerId: col.customerId, fullName: col.customerId },
                                      consumerNumber: consumerNoByCustomerId.get(col.customerId),
                                      totalAmount: st.amountDue,
                                      paidAmount: st.amountCollected,
                                      amountDue: st.balanceDue,
                                      date: col.date,
                                    })
                                  );
                                }}
                                className="px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 text-[11px] font-semibold cursor-pointer shrink-0"
                              >
                                Due Receipt
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {canOperate && consumers.length > 0 && (
                    <div className="pt-3 border-t border-slate-200 dark:border-slate-700 space-y-2">
                      <h3 className="font-semibold text-slate-800 dark:text-slate-100">Create New Sale Due (for Dues &amp; Cash)</h3>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <select
                          aria-label="Customer for new sale due"
                          value={quickSaleCustId}
                          onChange={(e) => setQuickSaleCustId(e.target.value)}
                          className={LPG_INPUT_CLASS}
                        >
                          {consumers.map((c) => (
                            <option key={c.customerId} value={c.customerId}>
                              {c.fullName} ({c.customerId})
                            </option>
                          ))}
                        </select>
                        <input
                          type="number"
                          min={1}
                          aria-label="Sale due amount"
                          value={quickSaleAmount}
                          onChange={(e) => setQuickSaleAmount(e.target.value)}
                          className={`${LPG_INPUT_CLASS} font-mono tabular-nums`}
                        />
                      </div>
                      <button
                        type="button"
                        disabled={creatingQuickSale || !quickSaleCustId || !(Number(quickSaleAmount) > 0)}
                        onClick={() => {
                          setCreatingQuickSale(true);
                          void lpgApi
                            .createCollection({
                              customerId: quickSaleCustId,
                              category: t.kind === 'Product' ? 'Product Sale' : 'Local Service Fee',
                              amountDue: Number(quickSaleAmount) || t.unitPrice,
                              itemKind: t.kind,
                              itemId: t.id,
                              itemName: t.name,
                              distributorId: t.distributorId || null,
                            })
                            .then((col) => {
                              setSalePickerTarget(null);
                              return onRefresh(`Due ${col.collectionId} created. Collect payment under Dues & Cash.`);
                            })
                            .catch((err) => onError((err as Error).message))
                            .finally(() => setCreatingQuickSale(false));
                        }}
                        className="px-3 py-1.5 rounded bg-[#0D2A6C] text-white font-semibold cursor-pointer disabled:opacity-50"
                      >
                        {creatingQuickSale ? 'Creating...' : 'Create Due Entry'}
                      </button>
                    </div>
                  )}
                </div>
              );
            })()}
          </Modal>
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
                void lpgApi
                  .recordReplacement({
                    connectionId: repConnId || data.connections[0]?.connectionId || '',
                    productId: repProductId || null,
                    itemName: repItem,
                    oldSerial: repOld,
                    newSerial: repNew,
                    reason: repReason,
                    chargeAmount: Number(repCost) || 0,
                    stockDelta: repProductId ? Number(repStockDelta) || 0 : 0,
                    distributorId: repDistId || null,
                  })
                  .then(() => {
                    setRepProductId('');
                    setRepItem('');
                    setRepOld('');
                    setRepNew('');
                    setRepStockDelta('0');
                    setRepDistId('');
                    setRepReason('');
                    setRepCost('0');
                    return onRefresh('Immutable replacement logged.');
                  })
                  .catch((err) => onError((err as Error).message));
              }}
              className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3 text-xs"
            >
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Record Immutable Product Replacement</h2>
              <div className={LPG_FORM_GRID_CLASS}>
                <FormField label="LPG Connection" htmlFor="rep-conn-id" required>
                  <select
                    id="rep-conn-id"
                    value={repConnId || data.connections[0]?.connectionId || ''}
                    onChange={(e) => {
                      const nextConnId = e.target.value;
                      setRepConnId(nextConnId);
                      const c = connectionMap.get(nextConnId);
                      if (c?.distributorId && !repDistId) setRepDistId(c.distributorId);
                    }}
                    className={LPG_INPUT_CLASS}
                  >
                    <option value="">Select Connection...</option>
                    {data.connections.map((c) => (
                      <option key={c.connectionId} value={c.connectionId}>
                        {c.consumerNumber} ({getDistributorLabel(c.distributorId)})
                      </option>
                    ))}
                  </select>
                </FormField>
                <FormField label="Linked Product (Stock Adjustment)" htmlFor="rep-product-id" hint="Optional">
                  <select
                    id="rep-product-id"
                    value={repProductId}
                    onChange={(e) => {
                      const pid = e.target.value;
                      setRepProductId(pid);
                      const p = data.products.find((item) => item.productId === pid);
                      if (p) {
                        setRepItem(p.name);
                        if (!Number(repCost)) setRepCost(String(p.unitPrice));
                        setRepStockDelta('-1');
                        if (p.distributorId) setRepDistId(p.distributorId);
                      } else {
                        setRepStockDelta('0');
                      }
                    }}
                    className={LPG_INPUT_CLASS}
                  >
                    <option value="">None (Manual Item)</option>
                    {data.products
                      .filter((p) => p.active)
                      .map((p) => (
                        <option key={p.productId} value={p.productId}>
                          {p.name} (Stock: {p.stockQty})
                        </option>
                      ))}
                  </select>
                </FormField>
                <FormField label="Item Name" htmlFor="rep-item" required>
                  <input
                    id="rep-item"
                    required
                    value={repItem}
                    onChange={(e) => setRepItem(e.target.value)}
                    placeholder="e.g. Regulator / Hose / Valve"
                    className={LPG_INPUT_CLASS}
                  />
                </FormField>
                <FormField label="Old Serial Number" htmlFor="rep-old" required>
                  <input
                    id="rep-old"
                    required
                    value={repOld}
                    onChange={(e) => setRepOld(e.target.value)}
                    placeholder="Old serial number"
                    className={`${LPG_INPUT_CLASS} font-mono`}
                  />
                </FormField>
                <FormField label="New Serial Number" htmlFor="rep-new" required>
                  <input
                    id="rep-new"
                    required
                    value={repNew}
                    onChange={(e) => setRepNew(e.target.value)}
                    placeholder="New serial number"
                    className={`${LPG_INPUT_CLASS} font-mono`}
                  />
                </FormField>
                <FormField label="Stock Adjustment (Δ)" htmlFor="rep-stock-delta" hint="e.g. -1 issues 1 from stock">
                  <input
                    id="rep-stock-delta"
                    type="number"
                    disabled={!repProductId}
                    value={repStockDelta}
                    onChange={(e) => setRepStockDelta(e.target.value)}
                    className={`${LPG_INPUT_CLASS} font-mono tabular-nums`}
                  />
                </FormField>
                <FormField label="Charge Amount (₹)" htmlFor="rep-cost" hint="Creates due if > 0">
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
                <FormField label="Distributor" htmlFor="rep-dist-id" hint="Optional">
                  <select
                    id="rep-dist-id"
                    value={repDistId}
                    onChange={(e) => setRepDistId(e.target.value)}
                    className={LPG_INPUT_CLASS}
                  >
                    <option value="">Use Connection Distributor</option>
                    {data.distributors.map((d) => (
                      <option key={d.distributorId} value={d.distributorId}>
                        {d.name}{d.code ? ` (${d.code})` : ''}
                      </option>
                    ))}
                  </select>
                </FormField>
                <FormField label="Replacement Reason" htmlFor="rep-reason" required className="md:col-span-2">
                  <input
                    id="rep-reason"
                    required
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
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
            <LpgTableToolbar
              idPrefix="lpg-replacements"
              pageSize={repPagination.pageSize}
              onPageSizeChange={repPagination.setPageSize}
              page={repPagination.page}
              totalPages={repPagination.totalPages}
              startIndex={repPagination.startIndex}
              endIndex={repPagination.endIndex}
              total={repPagination.total}
              onPageChange={repPagination.setPage}
              rightSlot={
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative">
                    <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      id="rep-search"
                      type="search"
                      value={repSearch}
                      onChange={(e) => {
                        setRepSearch(e.target.value);
                        repPagination.resetPage();
                      }}
                      placeholder="Search serial, item, customer..."
                      className="h-7 pl-7 pr-2.5 w-44 sm:w-52 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                    />
                  </div>
                  <select
                    id="rep-type-filter"
                    aria-label="Filter history type"
                    value={repTypeFilter}
                    onChange={(e) => {
                      setRepTypeFilter(e.target.value as typeof repTypeFilter);
                      repPagination.resetPage();
                    }}
                    className="h-7 px-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                  >
                    <option value="ALL">All Types</option>
                    <option value="REPLACEMENT">Replacements</option>
                    <option value="STOCK_ADJUSTMENT">Stock Adjustments</option>
                  </select>
                </div>
              }
            />
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-4 py-2.5">History ID</th>
                    <th className="px-4 py-2.5">Type</th>
                    <th className="px-4 py-2.5">Item</th>
                    <th className="px-4 py-2.5">Old → New / Δ Stock</th>
                    <th className="px-4 py-2.5 text-right">Charge</th>
                    <th className="px-4 py-2.5">Distributor</th>
                    <th className="px-4 py-2.5">Reason</th>
                    <th className="px-4 py-2.5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {repPagination.slice.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="px-4 py-8 text-center text-slate-500">
                        No replacement or stock history yet.
                      </td>
                    </tr>
                  ) : (
                    repPagination.slice.map((h) => {
                      const conn = h.connectionId ? connectionMap.get(h.connectionId) : undefined;
                      const prod = h.productId ? data.products.find((p) => p.productId === h.productId) : undefined;
                      const distLabel = getDistributorLabel(conn?.distributorId || prod?.distributorId);
                      const linkedCol = data.collections.find(
                        (col) => col.itemKind === 'Replacement' && col.itemId === h.historyId
                      );
                      const st = linkedCol
                        ? computeLpgCollectionSettlement(linkedCol, data.paymentTransactions)
                        : null;
                      return (
                        <tr key={h.historyId}>
                          <td className="px-4 py-2.5 font-mono whitespace-nowrap">{h.historyId}</td>
                          <td className="px-4 py-2.5 whitespace-nowrap">{h.recordType}</td>
                          <td className="px-4 py-2.5 font-medium">{h.itemName}</td>
                          <td className="px-4 py-2.5 font-mono whitespace-nowrap">
                            {h.oldSerial ? `${h.oldSerial} → ${h.newSerial}` : '—'}
                            {h.stockDelta != null && h.stockDelta !== 0 && (
                              <span className="ml-2 text-[11px] text-amber-700 dark:text-amber-400">
                                Δ {h.stockDelta > 0 ? `+${h.stockDelta}` : h.stockDelta}
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                            ₹{(h.chargeAmount || 0).toLocaleString('en-IN')}
                          </td>
                          <td className="px-4 py-2.5">{distLabel}</td>
                          <td className="px-4 py-2.5 max-w-[220px] break-words [overflow-wrap:anywhere]">{h.reason}</td>
                          <td className="px-4 py-2.5 text-right whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => {
                                const cust = h.customerId ? customerMap.get(h.customerId) : undefined;
                                setOpReceiptTarget(
                                  buildReplacementReceiptInput({
                                    historyId: h.historyId,
                                    itemName: h.itemName,
                                    oldSerial: h.oldSerial,
                                    newSerial: h.newSerial,
                                    stockDelta: h.stockDelta,
                                    reason: h.reason,
                                    chargeAmount: h.chargeAmount,
                                    paidAmount: st ? st.amountCollected : 0,
                                    amountDue: st ? st.balanceDue : h.chargeAmount,
                                    settlementStatus: st ? st.settlement : undefined,
                                    distributorLabel: distLabel === '—' ? '' : distLabel,
                                    customer: cust || (h.customerId ? { customerId: h.customerId, fullName: h.customerName } : null),
                                    consumerNumber: conn?.consumerNumber,
                                    lpgId: conn?.lpgId,
                                    svNumber: conn?.svNumber,
                                    createdAt: h.createdAt,
                                  })
                                );
                              }}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-[11px] font-semibold cursor-pointer"
                            >
                              <Printer className="h-3 w-3" /> Receipt
                            </button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {tab === 'payments' && (
        <div className="space-y-4">
          {/* Mode summary cards: Cash / UPI / Card / QR / Bank Transfer */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 text-xs">
            {LPG_PAYMENT_MODES.map((mode) => {
              const totals = paymentSummary.byMode[mode];
              return (
                <div
                  key={mode}
                  className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-3"
                >
                  <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">{mode}</div>
                  <div className="mt-1 text-base font-bold font-mono tabular-nums text-slate-900 dark:text-white">
                    ₹{totals.net.toLocaleString('en-IN')}
                  </div>
                  <div className="mt-0.5 text-[10px] font-mono text-slate-500">
                    In ₹{totals.received.toLocaleString('en-IN')} · Rev ₹{totals.reversed.toLocaleString('en-IN')}
                  </div>
                </div>
              );
            })}
            <div className="bg-slate-50 dark:bg-slate-800/70 border border-slate-300 dark:border-slate-700 rounded-lg p-3">
              <div className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">Expected Closing Cash</div>
              <div className="mt-1 text-base font-bold font-mono tabular-nums text-[#0D2A6C] dark:text-amber-300">
                ₹{data.cashRegister.expectedClosingCash.toLocaleString('en-IN')}
              </div>
              <div className="mt-0.5 text-[10px] font-mono text-slate-500">
                Open ₹{data.cashRegister.openingBalance.toLocaleString('en-IN')} · Ref ₹{data.cashRegister.refunds.toLocaleString('en-IN')}
              </div>
            </div>
          </div>

          <div className="bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/60 rounded-lg px-4 py-2 text-xs text-amber-900 dark:text-amber-200 flex items-center gap-2">
            <Lock className="h-3.5 w-3.5 shrink-0" />
            Payments use the existing immutable cash ledger. Never edit or delete payments; only Admin can append a reversal.
          </div>

          {/* Open Dues / Collections */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
            <div className="px-4 py-2.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 flex flex-wrap items-center justify-between gap-2 text-xs">
              <h2 className="font-semibold text-slate-900 dark:text-white">
                Dues &amp; Settlement Tracker ({filteredCollections.length} / {data.collections.length})
              </h2>
              <div className="flex flex-wrap items-center gap-3">
                <select
                  id="due-status-filter"
                  aria-label="Filter payment dues"
                  value={dueStatusFilter}
                  onChange={(e) => setDueStatusFilter(e.target.value as typeof dueStatusFilter)}
                  className="h-7 px-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                >
                  <option value="ALL">All Records</option>
                  <option value="OPEN_DUE">Open Dues Only</option>
                </select>
                <span className="font-mono text-slate-500">
                  Open Due: ₹
                  {data.collections
                    .reduce((sum, c) => sum + computeLpgCollectionSettlement(c, data.paymentTransactions).balanceDue, 0)
                    .toLocaleString('en-IN')}
                </span>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-4 py-2">Due ID</th>
                    <th className="px-4 py-2">Item / Category</th>
                    <th className="px-4 py-2">Customer</th>
                    <th className="px-4 py-2 text-right">Due</th>
                    <th className="px-4 py-2 text-right">Paid</th>
                    <th className="px-4 py-2 text-right">Balance</th>
                    <th className="px-4 py-2">Payment status</th>
                    <th className="px-4 py-2">Settlement</th>
                    <th className="px-4 py-2 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredCollections.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="px-4 py-6 text-center text-slate-500">
                        {dueStatusFilter === 'OPEN_DUE'
                          ? 'No open payment dues.'
                          : 'No open dues or collections recorded yet.'}
                      </td>
                    </tr>
                  ) : (
                    filteredCollections.map((col: LpgCollectionRecord) => {
                      const st = computeLpgCollectionSettlement(col, data.paymentTransactions);
                      const cust = customerMap.get(col.customerId);
                      const primaryConn = data.connections.find((c) => c.customerId === col.customerId);
                      const waOptOut = Boolean(cust?.lpgProfile?.whatsappOptOut || primaryConn?.whatsappOptOut);
                      const wa = buildLpgWhatsAppUrl({
                        mobile: cust?.whatsapp || cust?.mobile || '',
                        optOut: waOptOut,
                        message: buildPaymentDueWhatsAppText({
                          customerName: cust?.fullName || col.customerId,
                          itemName: col.itemName || col.category,
                          balanceDue: st.balanceDue,
                          refId: col.collectionId,
                        }),
                      });
                      return (
                        <tr key={col.collectionId}>
                          <td className="px-4 py-2 font-mono whitespace-nowrap">{col.collectionId}</td>
                          <td className="px-4 py-2">
                            <div className="font-medium">{col.itemName || col.category}</div>
                            <div className="text-[10px] text-slate-500">{col.itemKind ? `${col.itemKind} · ` : ''}{col.category}</div>
                          </td>
                          <td className="px-4 py-2">{cust?.fullName || col.customerId}</td>
                          <td className="px-4 py-2 text-right font-mono tabular-nums">₹{st.amountDue.toLocaleString('en-IN')}</td>
                          <td className="px-4 py-2 text-right font-mono tabular-nums">₹{st.amountCollected.toLocaleString('en-IN')}</td>
                          <td className="px-4 py-2 text-right font-mono tabular-nums font-semibold">
                            ₹{st.balanceDue.toLocaleString('en-IN')}
                          </td>
                          <td className="px-4 py-2 whitespace-nowrap font-semibold">
                            <span
                              className={
                                st.paymentStatus === 'Paid'
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : st.paymentStatus === 'Partial'
                                    ? 'text-amber-700 dark:text-amber-400'
                                    : 'text-red-700 dark:text-red-400'
                              }
                            >
                              {st.paymentStatus}
                            </span>
                          </td>
                          <td className="px-4 py-2 whitespace-nowrap">
                            {st.settlement}
                            {st.hasReversal && (
                              <span className="ml-1 text-[10px] text-amber-700 dark:text-amber-400">(Rev)</span>
                            )}
                          </td>
                          <td className="px-4 py-2 text-right whitespace-nowrap">
                            {st.balanceDue > 0 ? (
                              <div className="inline-flex items-center gap-1">
                                {wa.ok ? (
                                  <a
                                    href={wa.url}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    title="Open WhatsApp due reminder in Bengali (press Send manually)"
                                    className="inline-flex items-center gap-1 px-2 py-1 rounded border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/50 text-[11px] font-semibold"
                                  >
                                    <MessageCircle className="h-3 w-3" /> WhatsApp
                                  </a>
                                ) : (
                                  <span
                                    title={
                                      wa.reason === 'OPTED_OUT'
                                        ? 'Customer opted out of WhatsApp reminders'
                                        : wa.reason === 'MISSING_MOBILE'
                                          ? 'Mobile number missing in CRM'
                                          : 'Invalid Indian mobile number'
                                    }
                                    className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-200 dark:border-slate-700 text-slate-400 text-[11px] cursor-not-allowed"
                                  >
                                    <MessageCircle className="h-3 w-3" />
                                    {wa.reason === 'OPTED_OUT'
                                      ? 'Opted Out'
                                      : wa.reason === 'MISSING_MOBILE'
                                        ? 'No Mobile'
                                        : 'Invalid Mobile'}
                                  </span>
                                )}
                                {canOperate && (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setPayCollectionId(col.collectionId);
                                        setPayCustId(col.customerId);
                                        setPayCat(col.category);
                                        setPayAmt(String(Math.max(1, Math.round(st.balanceDue / 2))));
                                        setPayRem(`Partial payment for ${col.collectionId}`);
                                      }}
                                      className="px-2 py-1 rounded border border-slate-300 dark:border-slate-700 text-[11px] font-semibold cursor-pointer"
                                    >
                                      Partial Pay
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setPayCollectionId(col.collectionId);
                                        setPayCustId(col.customerId);
                                        setPayCat(col.category);
                                        setPayAmt(String(st.balanceDue));
                                        setPayRem(`Full settlement for ${col.collectionId}`);
                                      }}
                                      className="px-2 py-1 rounded bg-[#0D2A6C] text-white text-[11px] font-semibold cursor-pointer"
                                    >
                                      Full Pay
                                    </button>
                                  </>
                                )}
                              </div>
                            ) : (
                              <span className="text-slate-400">—</span>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {canOperate && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const linkedCol = payCollectionId ? collectionMap.get(payCollectionId) : undefined;
                void lpgApi
                  .recordPayment({
                    customerId: payCustId || linkedCol?.customerId || consumers[0]?.customerId || '',
                    collectionId: linkedCol?.collectionId || null,
                    bookingId: linkedCol?.bookingId || null,
                    itemKind: linkedCol?.itemKind,
                    itemId: linkedCol?.itemId || null,
                    itemName: linkedCol?.itemName,
                    distributorId: linkedCol?.distributorId || null,
                    category: payCat,
                    amount: Number(payAmt) || 0,
                    mode: payMode,
                    date: payDate || istTodayIso(),
                    remarks: payRem,
                  })
                  .then(() => {
                    setPayAmt('0');
                    setPayRem('');
                    setPayCollectionId('');
                    return onRefresh('Payment recorded in cash ledger.');
                  })
                  .catch((err) => onError((err as Error).message));
              }}
              className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3 text-xs"
            >
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Record LPG Payment / Receipt</h2>
              <div className={LPG_FORM_GRID_CLASS}>
                <FormField label="Select Existing CRM Customer" htmlFor="pay-cust-search" required className="md:col-span-2">
                  <LpgCustomerSelector
                    id="pay-cust-search"
                    customers={consumers}
                    value={payCustId}
                    onChange={setPayCustId}
                    consumerNoByCustomerId={consumerNoByCustomerId}
                  />
                </FormField>
                <FormField label="Linked Due / Collection" htmlFor="pay-collection-id" hint="Optional (partial or full)">
                  <select
                    id="pay-collection-id"
                    value={payCollectionId}
                    onChange={(e) => {
                      const id = e.target.value;
                      setPayCollectionId(id);
                      const col = collectionMap.get(id);
                      if (col) {
                        const st = computeLpgCollectionSettlement(col, data.paymentTransactions);
                        setPayCustId(col.customerId);
                        setPayCat(col.category);
                        if (st.balanceDue > 0) setPayAmt(String(st.balanceDue));
                      }
                    }}
                    className={LPG_INPUT_CLASS}
                  >
                    <option value="">Standalone Payment</option>
                    {data.collections
                      .filter((c) => computeLpgCollectionSettlement(c, data.paymentTransactions).balanceDue > 0)
                      .map((c) => {
                        const st = computeLpgCollectionSettlement(c, data.paymentTransactions);
                        return (
                          <option key={c.collectionId} value={c.collectionId}>
                            {c.collectionId} · {c.itemName || c.category} (Bal ₹{st.balanceDue})
                          </option>
                        );
                      })}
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
                    {LPG_PAYMENT_MODES.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                </FormField>
                <FormField label="Payment Date" htmlFor="pay-date">
                  <input
                    id="pay-date"
                    type="date"
                    value={payDate}
                    onChange={(e) => setPayDate(e.target.value)}
                    className={`${LPG_INPUT_CLASS} font-mono`}
                  />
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

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
            <LpgTableToolbar
              idPrefix="lpg-payments"
              pageSize={payPagination.pageSize}
              onPageSizeChange={payPagination.setPageSize}
              page={payPagination.page}
              totalPages={payPagination.totalPages}
              startIndex={payPagination.startIndex}
              endIndex={payPagination.endIndex}
              total={payPagination.total}
              onPageChange={payPagination.setPage}
              rightSlot={
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative">
                    <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      id="pay-search"
                      type="search"
                      value={paySearch}
                      onChange={(e) => {
                        setPaySearch(e.target.value);
                        payPagination.resetPage();
                      }}
                      placeholder="Search receipt, customer, ref..."
                      className="h-7 pl-7 pr-2.5 w-44 sm:w-52 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                    />
                  </div>
                  <select
                    id="pay-mode-filter"
                    aria-label="Filter by payment mode"
                    value={payModeFilter}
                    onChange={(e) => {
                      setPayModeFilter(e.target.value as typeof payModeFilter);
                      payPagination.resetPage();
                    }}
                    className="h-7 px-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                  >
                    <option value="ALL">All Modes</option>
                    {LPG_PAYMENT_MODES.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                </div>
              }
            />
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-4 py-2.5">Receipt</th>
                    <th className="px-4 py-2.5">Date</th>
                    <th className="px-4 py-2.5">Customer</th>
                    <th className="px-4 py-2.5">Category / Item</th>
                    <th className="px-4 py-2.5">Mode</th>
                    <th className="px-4 py-2.5 text-right">Amount</th>
                    <th className="px-4 py-2.5 text-right">Running Balance</th>
                    <th className="px-4 py-2.5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {payPagination.slice.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="px-4 py-8 text-center text-slate-500">
                        No payment entries yet.
                      </td>
                    </tr>
                  ) : (
                    payPagination.slice.map((p) => {
                      const run = runningBalanceMap.get(p.paymentId);
                      const col = p.collectionId ? collectionMap.get(p.collectionId) : undefined;
                      const st = col ? computeLpgCollectionSettlement(col, data.paymentTransactions) : null;
                      return (
                        <tr key={p.paymentId} className={p.isReversal ? 'bg-red-50/40 dark:bg-red-950/20' : undefined}>
                          <td className="px-4 py-2.5 font-mono whitespace-nowrap">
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
                          <td className="px-4 py-2.5 font-mono whitespace-nowrap">{p.date}</td>
                          <td className="px-4 py-2.5">{p.customerName}</td>
                          <td className="px-4 py-2.5">
                            <div>{p.category}</div>
                            {(p.itemName || p.collectionId) && (
                              <div className="text-[10px] text-slate-500 font-mono">
                                {[p.itemName, p.collectionId].filter(Boolean).join(' · ')}
                              </div>
                            )}
                          </td>
                          <td className="px-4 py-2.5 whitespace-nowrap">{p.mode}</td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                            {p.isReversal || p.category === 'Refund' ? '−' : ''}₹{p.amount.toLocaleString('en-IN')}
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums font-semibold whitespace-nowrap">
                            {run ? `₹${run.runningBalance.toLocaleString('en-IN')}` : '—'}
                          </td>
                          <td className="px-4 py-2.5 text-right whitespace-nowrap">
                            <div className="inline-flex items-center justify-end gap-1">
                              <button
                                type="button"
                                onClick={() => {
                                  const cust = customerMap.get(p.customerId) || {
                                    customerId: p.customerId,
                                    fullName: p.customerName,
                                  };
                                  setOpReceiptTarget(
                                    buildPaymentReceiptInput({
                                      paymentId: p.paymentId,
                                      erpReceiptNo: p.erpReceiptNo,
                                      category: p.category,
                                      mode: p.mode,
                                      amount: p.amount,
                                      date: p.date,
                                      remarks: p.remarks,
                                      itemKind: p.itemKind,
                                      itemName: p.itemName,
                                      collectionId: p.collectionId,
                                      distributorLabel: p.distributorId ? getDistributorLabel(p.distributorId) : '',
                                      customer: cust,
                                      consumerNumber: consumerNoByCustomerId.get(p.customerId),
                                      isReversal: p.isReversal,
                                      reversedByPaymentId: p.reversedByPaymentId,
                                      reversalReason: p.reversalReason,
                                      totalDue: st?.amountDue,
                                      totalPaid: st?.amountCollected,
                                      remainingDue: st?.balanceDue,
                                    })
                                  );
                                }}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-[11px] font-semibold cursor-pointer"
                              >
                                <Printer className="h-3 w-3" /> Receipt
                              </button>
                              {isAdmin && !p.isReversal && !p.reversedByPaymentId && (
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
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded border border-red-300 dark:border-red-800 text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 text-[11px] font-semibold cursor-pointer"
                                >
                                  <RotateCcw className="h-3 w-3" /> Reverse
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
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

      {tab === 'cash-register' && (() => {
        const dayDate = data.cashRegister.date || istTodayIso();
        const daySummary = computeLpgPaymentSummary(data.paymentTransactions, dayDate);
        const activeClosing = data.cashClosings.find((cl) => cl.date === dayDate && !cl.reopenedAt) || null;
        const isLocked = Boolean(activeClosing);
        const countedNum = cashActual.trim() === '' ? NaN : Number(cashActual);
        const hasCountedInput = Number.isFinite(countedNum) && countedNum >= 0;
        const cashVariance = hasCountedInput ? countedNum - data.cashRegister.expectedClosingCash : 0;
        const requiresMismatchNote = hasCountedInput && cashVariance !== 0;
        const canLockDay =
          canManage &&
          !isLocked &&
          hasCountedInput &&
          (!requiresMismatchNote || cashCloseNote.trim().length > 0);
        const formatIst = (iso?: string | null) => {
          if (!iso) return '—';
          try {
            return new Intl.DateTimeFormat('en-IN', {
              timeZone: 'Asia/Kolkata',
              year: 'numeric',
              month: 'short',
              day: '2-digit',
              hour: '2-digit',
              minute: '2-digit',
              hour12: true,
            }).format(new Date(iso));
          } catch {
            return iso;
          }
        };
        return (
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4 text-xs">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                  Daily Cash Register &amp; Day Closing ({dayDate} · Asia/Kolkata)
                </h2>
                <p className="font-mono text-slate-500">
                  Closing = Opening + Cash Received + Other Receipts − Expenses − Refunds − Bank Deposits
                </p>
              </div>
              {isLocked && activeClosing ? (
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300 font-semibold">
                  <Lock className="h-3.5 w-3.5" /> Day Locked ({activeClosing.closingId})
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300 font-semibold">
                  Open for Entries
                </span>
              )}
            </div>

            {isLocked && activeClosing && (
              <div className="bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/60 rounded-lg px-4 py-2.5 text-xs text-amber-900 dark:text-amber-200 flex items-center gap-2">
                <Lock className="h-4 w-4 shrink-0" />
                <span>
                  Cash day <strong className="font-mono">{dayDate}</strong> (Asia/Kolkata) was locked by{' '}
                  <strong>{activeClosing.closedBy}</strong> on {formatIst(activeClosing.closedAt)}. New entries and
                  register edits are blocked. Only Admin can reopen with a reason, and corrections are made only by
                  reversal.
                </span>
              </div>
            )}

            {/* System totals for Cash, UPI, Card (plus QR / Bank Transfer) */}
            <div className="space-y-1.5">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                System Totals for {dayDate} (Asia/Kolkata)
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
                {(['Cash', 'UPI', 'Card', 'QR', 'Bank Transfer'] as const).map((mode) => {
                  const t = daySummary.byMode[mode];
                  const highlight = mode === 'Cash' || mode === 'UPI' || mode === 'Card';
                  return (
                    <div
                      key={mode}
                      id={`closing-sys-${mode.toLowerCase().replace(/\s+/g, '-')}`}
                      className={`rounded-lg p-3 border ${
                        highlight
                          ? 'bg-slate-50 dark:bg-slate-800/70 border-slate-300 dark:border-slate-700'
                          : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800'
                      }`}
                    >
                      <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">{mode} (System)</div>
                      <div className="mt-1 text-base font-bold font-mono tabular-nums text-slate-900 dark:text-white">
                        ₹{t.net.toLocaleString('en-IN')}
                      </div>
                      <div className="mt-0.5 text-[10px] font-mono text-slate-500">
                        In ₹{t.received.toLocaleString('en-IN')} · Rev ₹{t.reversed.toLocaleString('en-IN')}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className={LPG_FORM_GRID_CLASS}>
              <FormField label="Opening Balance (₹)" htmlFor="cash-open">
                <input
                  id="cash-open"
                  disabled={!canManage || isLocked}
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
                  disabled={!canManage || isLocked}
                  type="number"
                  value={cashOther}
                  onChange={(e) => setCashOther(e.target.value)}
                  className={`${LPG_INPUT_CLASS} font-mono tabular-nums`}
                />
              </FormField>
              <FormField label="Expenses (₹)" htmlFor="cash-exp">
                <input
                  id="cash-exp"
                  disabled={!canManage || isLocked}
                  type="number"
                  value={cashExp}
                  onChange={(e) => setCashExp(e.target.value)}
                  className={`${LPG_INPUT_CLASS} font-mono tabular-nums`}
                />
              </FormField>
              <FormField label="Refunds (₹)" htmlFor="cash-ref">
                <input
                  id="cash-ref"
                  disabled={!canManage || isLocked}
                  type="number"
                  value={cashRef}
                  onChange={(e) => setCashRef(e.target.value)}
                  className={`${LPG_INPUT_CLASS} font-mono tabular-nums`}
                />
              </FormField>
              <FormField label="Bank Deposits (₹)" htmlFor="cash-dep">
                <input
                  id="cash-dep"
                  disabled={!canManage || isLocked}
                  type="number"
                  value={cashDep}
                  onChange={(e) => setCashDep(e.target.value)}
                  className={`${LPG_INPUT_CLASS} font-mono tabular-nums`}
                />
              </FormField>
              <FormField label="Expected Closing Cash" htmlFor="cash-expected">
                <div
                  id="cash-expected"
                  className="w-full min-w-0 h-9 px-3 flex items-center rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800 text-sm font-bold font-mono tabular-nums text-slate-900 dark:text-white"
                >
                  ₹{data.cashRegister.expectedClosingCash.toLocaleString('en-IN')}
                </div>
              </FormField>
              {canManage && (
                <>
                  <FormField
                    label="Actual Counted Cash (₹)"
                    htmlFor="cash-actual"
                    hint="Physical drawer count required to lock daily closing"
                    required
                  >
                    <input
                      id="cash-actual"
                      disabled={isLocked}
                      type="number"
                      min={0}
                      value={cashActual}
                      onChange={(e) => setCashActual(e.target.value)}
                      placeholder="Enter counted cash"
                      className={`${LPG_INPUT_CLASS} font-mono tabular-nums`}
                    />
                  </FormField>
                  <FormField
                    label="Difference (Counted − Expected)"
                    htmlFor="cash-variance"
                    hint={requiresMismatchNote ? 'Mismatch detected — note required below' : 'Matched'}
                  >
                    <div
                      id="cash-variance"
                      className={`w-full min-w-0 h-9 px-3 flex items-center rounded-md border text-sm font-bold font-mono tabular-nums ${
                        requiresMismatchNote
                          ? 'border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-400'
                          : 'border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/20 text-emerald-700 dark:text-emerald-400'
                      }`}
                    >
                      {hasCountedInput
                        ? `${cashVariance > 0 ? '+' : ''}₹${cashVariance.toLocaleString('en-IN')}`
                        : '—'}
                    </div>
                  </FormField>
                  <FormField
                    label={requiresMismatchNote ? 'Mismatch Note (Required)' : 'Closing Note (Optional)'}
                    htmlFor="cash-close-note"
                    required={requiresMismatchNote}
                    className="md:col-span-2"
                    hint={
                      requiresMismatchNote
                        ? 'Explain why physical cash differs from system expected closing cash.'
                        : 'Optional handover note saved on the locked closing snapshot.'
                    }
                  >
                    <input
                      id="cash-close-note"
                      disabled={isLocked}
                      value={cashCloseNote}
                      onChange={(e) => setCashCloseNote(e.target.value)}
                      placeholder={
                        requiresMismatchNote
                          ? 'Required: explain short/excess cash difference'
                          : 'Optional closing note'
                      }
                      className={LPG_INPUT_CLASS}
                    />
                  </FormField>
                </>
              )}
            </div>

            {canManage && (
              <div className="flex flex-wrap items-center gap-2 pt-3 border-t border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  disabled={isLocked}
                  onClick={() =>
                    void lpgApi
                      .updateCashRegister({
                        date: dayDate,
                        openingBalance: Number(cashOpen) || 0,
                        otherReceipts: Number(cashOther) || 0,
                        expenses: Number(cashExp) || 0,
                        refunds: Number(cashRef) || 0,
                        bankDeposits: Number(cashDep) || 0,
                        notes: cashCloseNote.trim(),
                      })
                      .then(() => onRefresh('Cash register updated.'))
                      .catch((err) => onError((err as Error).message))
                  }
                  className="px-4 py-2 rounded bg-[#0D2A6C] hover:bg-[#091f50] text-white font-semibold cursor-pointer disabled:opacity-40"
                >
                  Save Register
                </button>
                <button
                  type="button"
                  disabled={!canLockDay}
                  onClick={() => {
                    if (requiresMismatchNote && !cashCloseNote.trim()) {
                      onError('A note is required when counted cash differs from expected closing cash.');
                      return;
                    }
                    void lpgApi
                      .closeCashRegister({
                        date: dayDate,
                        actualCountedCash: countedNum,
                        notes: cashCloseNote.trim() || 'Daily closing',
                        mismatchNote: requiresMismatchNote ? cashCloseNote.trim() : '',
                      })
                      .then(() => {
                        setCashCloseNote('');
                        return onRefresh(`Immutable day closing locked for ${dayDate} (Asia/Kolkata).`);
                      })
                      .catch((err) => onError((err as Error).message));
                  }}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded bg-emerald-700 hover:bg-emerald-800 text-white font-semibold cursor-pointer disabled:opacity-40"
                >
                  <Lock className="h-3.5 w-3.5" /> Close &amp; Lock Day
                </button>
              </div>
            )}

            {data.cashClosings.length > 0 && (
              <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-2">
                <h3 className="text-xs font-semibold text-slate-900 dark:text-white">
                  Closed Day History (Asia/Kolkata)
                </h3>
                <div className="overflow-hidden border border-slate-200 dark:border-slate-800 rounded-md">
                  <LpgTableToolbar
                    idPrefix="lpg-cash-closings"
                    pageSize={closingPagination.pageSize}
                    onPageSizeChange={closingPagination.setPageSize}
                    page={closingPagination.page}
                    totalPages={closingPagination.totalPages}
                    startIndex={closingPagination.startIndex}
                    endIndex={closingPagination.endIndex}
                    total={closingPagination.total}
                    onPageChange={closingPagination.setPage}
                  />
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                        <tr>
                          <th className="px-3 py-2">Closing ID</th>
                          <th className="px-3 py-2">Date (IST)</th>
                          <th className="px-3 py-2 text-right">Cash</th>
                          <th className="px-3 py-2 text-right">UPI</th>
                          <th className="px-3 py-2 text-right">Card</th>
                          <th className="px-3 py-2 text-right">Expected</th>
                          <th className="px-3 py-2 text-right">Counted</th>
                          <th className="px-3 py-2 text-right">Difference</th>
                          <th className="px-3 py-2">Note / Reopen Reason</th>
                          <th className="px-3 py-2">Status</th>
                          {isAdmin && <th className="px-3 py-2 text-right">Action</th>}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {closingPagination.slice.map((cl) => (
                          <tr key={cl.closingId}>
                            <td className="px-3 py-2 font-mono whitespace-nowrap">{cl.closingId}</td>
                            <td className="px-3 py-2 font-mono tabular-nums whitespace-nowrap">{cl.date}</td>
                            <td className="px-3 py-2 text-right font-mono tabular-nums whitespace-nowrap">
                              ₹{(cl.systemCashTotal ?? cl.cashReceived).toLocaleString('en-IN')}
                            </td>
                            <td className="px-3 py-2 text-right font-mono tabular-nums whitespace-nowrap">
                              ₹{(cl.systemUpiTotal ?? 0).toLocaleString('en-IN')}
                            </td>
                            <td className="px-3 py-2 text-right font-mono tabular-nums whitespace-nowrap">
                              ₹{(cl.systemCardTotal ?? 0).toLocaleString('en-IN')}
                            </td>
                            <td className="px-3 py-2 text-right font-mono tabular-nums whitespace-nowrap">
                              ₹{cl.expectedClosingCash.toLocaleString('en-IN')}
                            </td>
                            <td className="px-3 py-2 text-right font-mono tabular-nums whitespace-nowrap">
                              ₹{cl.actualCountedCash.toLocaleString('en-IN')}
                            </td>
                            <td
                              className={`px-3 py-2 text-right font-mono tabular-nums font-semibold whitespace-nowrap ${
                                cl.variance !== 0
                                  ? 'text-red-700 dark:text-red-400'
                                  : 'text-emerald-700 dark:text-emerald-400'
                              }`}
                            >
                              {cl.variance > 0 ? '+' : ''}₹{cl.variance.toLocaleString('en-IN')}
                            </td>
                            <td className="px-3 py-2 max-w-[220px] break-words [overflow-wrap:anywhere] text-[11px]">
                              {(cl.mismatchNote || cl.notes) && <div>{cl.mismatchNote || cl.notes}</div>}
                              {cl.reopenReason && (
                                <div className="text-amber-700 dark:text-amber-400">
                                  Reopened: {cl.reopenReason} ({cl.reopenedBy})
                                </div>
                              )}
                            </td>
                            <td className="px-3 py-2 whitespace-nowrap">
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
        );
      })()}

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
                      Consumer: {prof.consumerNumber || '—'} · LPG ID: {prof.lpgId || '—'} · SV: {prof.svNumber || '—'} · {prof.connectionType} / {prof.category} · Distributor: {distName} · App: {prof.appRegistrationStatus} · e-KYC: {prof.ekycStatus ?? 'Not checked'}{prof.ekycDate ? ` (${prof.ekycDate})` : ''} · Hose Replaced: {prof.surakshaHoseReplacedDate || '—'} · WhatsApp: {prof.whatsappOptOut ? 'Opted Out' : 'Allowed'}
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
                const targetConn =
                  (cmpConnId ? connectionMap.get(cmpConnId) : undefined) ||
                  (cmpCustId ? data.connections.find((c) => c.customerId === cmpCustId) : undefined) ||
                  data.connections[0];
                if (!targetConn) {
                  onError('Select a CRM customer with a linked LPG connection first.');
                  return;
                }
                void lpgApi
                  .createComplaint({
                    connectionId: targetConn.connectionId,
                    distributorId: targetConn.distributorId || null,
                    type: cmpType,
                    priority: cmpPriority,
                    summary: cmpSummary,
                  })
                  .then(() => {
                    setCmpSummary('');
                    return onRefresh('Complaint recorded.');
                  })
                  .catch((err) => onError((err as Error).message));
              }}
              className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3 text-xs"
            >
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Log Complaint or Feedback</h2>
              <div className={LPG_FORM_GRID_CLASS}>
                <FormField label="Select CRM Customer" htmlFor="cmp-cust-search" className="md:col-span-2">
                  <LpgCustomerSelector
                    id="cmp-cust-search"
                    customers={consumers}
                    value={cmpCustId}
                    onChange={(nextCustId) => {
                      setCmpCustId(nextCustId);
                      const match = nextCustId ? data.connections.filter((c) => c.customerId === nextCustId) : [];
                      setCmpConnId(match[0]?.connectionId || '');
                    }}
                    consumerNoByCustomerId={consumerNoByCustomerId}
                  />
                </FormField>
                <FormField label="LPG Connection" htmlFor="cmp-conn-id" required>
                  <select
                    id="cmp-conn-id"
                    value={cmpConnId || connectionsForSelectedCmpCust[0]?.connectionId || ''}
                    onChange={(e) => setCmpConnId(e.target.value)}
                    className={LPG_INPUT_CLASS}
                  >
                    <option value="">Select Connection...</option>
                    {connectionsForSelectedCmpCust.map((c) => (
                      <option key={c.connectionId} value={c.connectionId}>
                        {c.consumerNumber} ({getDistributorLabel(c.distributorId)})
                      </option>
                    ))}
                  </select>
                </FormField>
                <FormField label="Complaint Type" htmlFor="cmp-type" required>
                  <select
                    id="cmp-type"
                    value={cmpType}
                    onChange={(e) => setCmpType(e.target.value as LpgComplaintRecord['type'])}
                    className={LPG_INPUT_CLASS}
                  >
                    <option value="Delayed Delivery">Delayed Delivery</option>
                    <option value="Ref Verification">Ref Verification</option>
                    <option value="Defective Regulator/Hose">Defective Regulator/Hose</option>
                    <option value="Billing Query">Billing Query</option>
                    <option value="Feedback">Feedback</option>
                  </select>
                </FormField>
                <FormField label="Priority" htmlFor="cmp-priority" required>
                  <select
                    id="cmp-priority"
                    value={cmpPriority}
                    onChange={(e) => setCmpPriority(e.target.value as LpgComplaintRecord['priority'])}
                    className={LPG_INPUT_CLASS}
                  >
                    <option value="Low">Low</option>
                    <option value="Medium">Medium</option>
                    <option value="High">High</option>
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
                    required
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
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
            <LpgTableToolbar
              idPrefix="lpg-complaints"
              pageSize={cmpPagination.pageSize}
              onPageSizeChange={cmpPagination.setPageSize}
              page={cmpPagination.page}
              totalPages={cmpPagination.totalPages}
              startIndex={cmpPagination.startIndex}
              endIndex={cmpPagination.endIndex}
              total={cmpPagination.total}
              onPageChange={cmpPagination.setPage}
              rightSlot={
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative">
                    <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      id="cmp-search"
                      type="search"
                      value={cmpSearch}
                      onChange={(e) => {
                        setCmpSearch(e.target.value);
                        cmpPagination.resetPage();
                      }}
                      placeholder="Search complaint, customer, note..."
                      className="h-7 pl-7 pr-2.5 w-44 sm:w-52 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                    />
                  </div>
                  <select
                    id="cmp-status-filter"
                    aria-label="Filter complaint status"
                    value={cmpStatusFilter}
                    onChange={(e) => {
                      setCmpStatusFilter(e.target.value as typeof cmpStatusFilter);
                      cmpPagination.resetPage();
                    }}
                    className="h-7 px-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                  >
                    <option value="ALL">All Statuses</option>
                    <option value="OPEN_ACTIVE">Open &amp; Escalated</option>
                    <option value="Open">Open</option>
                    <option value="Escalated to Distributor">Escalated to Distributor</option>
                    <option value="Resolved">Resolved</option>
                    <option value="Closed">Closed</option>
                  </select>
                </div>
              }
            />
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-4 py-2.5">ID</th>
                    <th className="px-4 py-2.5">Customer &amp; Distributor</th>
                    <th className="px-4 py-2.5">Type / Priority</th>
                    <th className="px-4 py-2.5">Summary</th>
                    <th className="px-4 py-2.5">Status</th>
                    <th className="px-4 py-2.5">Escalation / Resolution Note</th>
                    <th className="px-4 py-2.5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {cmpPagination.slice.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                        No complaints recorded.
                      </td>
                    </tr>
                  ) : (
                    cmpPagination.slice.map((c) => {
                      const conn = c.connectionId ? connectionMap.get(c.connectionId) : undefined;
                      const distLabel = getDistributorLabel(c.distributorId || conn?.distributorId);
                      return (
                        <tr key={c.complaintId}>
                          <td className="px-4 py-2.5 font-mono whitespace-nowrap">{c.complaintId}</td>
                          <td className="px-4 py-2.5">
                            <div className="font-medium">{c.customerName}</div>
                            <div className="text-[10px] text-slate-500">{distLabel}</div>
                          </td>
                          <td className="px-4 py-2.5 whitespace-nowrap">
                            <div>{c.type}</div>
                            <div className="text-[10px] font-semibold text-slate-500">{c.priority} Priority</div>
                          </td>
                          <td className="px-4 py-2.5 max-w-[220px] break-words [overflow-wrap:anywhere]">{c.summary}</td>
                          <td className="px-4 py-2.5 font-semibold whitespace-nowrap">{c.status}</td>
                          <td className="px-4 py-2.5 max-w-[220px] break-words [overflow-wrap:anywhere] text-[11px]">
                            {c.escalationNote && (
                              <div className="text-amber-700 dark:text-amber-400">Esc: {c.escalationNote}</div>
                            )}
                            {c.resolutionNote && (
                              <div className="text-emerald-700 dark:text-emerald-400">Res: {c.resolutionNote}</div>
                            )}
                            {!c.escalationNote && !c.resolutionNote && <span className="text-slate-400">—</span>}
                          </td>
                          <td className="px-4 py-2.5 text-right whitespace-nowrap">
                            <div className="inline-flex items-center justify-end gap-1">
                              {canOperate && c.status === 'Open' && (
                                <button
                                  type="button"
                                  onClick={() => openEditComplaintModal(c, 'Escalated to Distributor')}
                                  className="px-2 py-1 rounded border border-amber-300 dark:border-amber-700 text-amber-800 dark:text-amber-300 text-[11px] font-semibold cursor-pointer"
                                >
                                  Escalate
                                </button>
                              )}
                              {canOperate && (
                                <button
                                  type="button"
                                  onClick={() => openEditComplaintModal(c)}
                                  className="px-2 py-1 rounded bg-[#0D2A6C] text-white text-[11px] font-semibold cursor-pointer"
                                >
                                  Update
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => {
                                  const cust = c.customerId ? customerMap.get(c.customerId) : undefined;
                                  setOpReceiptTarget(
                                    buildComplaintReceiptInput({
                                      complaintId: c.complaintId,
                                      type: c.type,
                                      priority: c.priority,
                                      status: c.status,
                                      summary: c.summary,
                                      escalationNote: c.escalationNote,
                                      resolutionNote: c.resolutionNote,
                                      distributorLabel: distLabel === '—' ? '' : distLabel,
                                      customer: cust || { customerId: c.customerId, fullName: c.customerName },
                                      consumerNumber: conn?.consumerNumber,
                                      lpgId: conn?.lpgId,
                                      svNumber: conn?.svNumber,
                                      createdAt: c.createdAt,
                                      resolvedAt: c.resolvedAt,
                                    })
                                  );
                                }}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 dark:border-slate-700 text-[11px] font-semibold cursor-pointer"
                              >
                                <Printer className="h-3 w-3" /> Receipt
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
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
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3">
                <div className="flex flex-wrap items-end gap-3">
                  <div className="w-full sm:w-72">
                    <FormField
                      label="Suraksha Hose Replacement Interval (Months)"
                      htmlFor="lpg-hose-interval-months"
                      hint="Leave blank until configured — no default interval is invented."
                    >
                      <input
                        id="lpg-hose-interval-months"
                        type="number"
                        min={1}
                        max={120}
                        step={1}
                        value={hoseIntervalDraft}
                        onChange={(e) => setHoseIntervalDraft(e.target.value)}
                        placeholder="Unset (no due dates computed)"
                        className={`${LPG_INPUT_CLASS} font-mono tabular-nums`}
                      />
                    </FormField>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={savingHoseInterval}
                      onClick={() => {
                        const trimmed = hoseIntervalDraft.trim();
                        const nextVal = trimmed === '' ? null : Number(trimmed);
                        if (nextVal !== null && (!Number.isInteger(nextVal) || nextVal < 1 || nextVal > 120)) {
                          onError('Suraksha hose interval must be a whole number between 1 and 120 months, or left blank.');
                          return;
                        }
                        setSavingHoseInterval(true);
                        void lpgApi
                          .updateSettings({ surakshaHoseIntervalMonths: nextVal })
                          .then(() =>
                            onRefresh(
                              nextVal === null
                                ? 'Suraksha hose replacement interval cleared.'
                                : `Suraksha hose replacement interval set to ${nextVal} months.`
                            )
                          )
                          .catch((err) => onError((err as Error).message))
                          .finally(() => setSavingHoseInterval(false));
                      }}
                      className="px-4 py-2 rounded bg-[#0D2A6C] hover:bg-[#091f50] text-white font-semibold cursor-pointer disabled:opacity-50"
                    >
                      {savingHoseInterval ? 'Saving...' : 'Save'}
                    </button>
                    <button
                      type="button"
                      disabled={savingHoseInterval || (hoseIntervalDraft === '' && !data.settings.surakshaHoseIntervalMonths)}
                      onClick={() => {
                        setSavingHoseInterval(true);
                        void lpgApi
                          .updateSettings({ surakshaHoseIntervalMonths: null })
                          .then(() => {
                            setHoseIntervalDraft('');
                            return onRefresh('Suraksha hose replacement interval cleared.');
                          })
                          .catch((err) => onError((err as Error).message))
                          .finally(() => setSavingHoseInterval(false));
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
                    {data.settings.surakshaHoseIntervalMonths
                      ? `${data.settings.surakshaHoseIntervalMonths} months`
                      : 'Unset (configure in Settings before using the hose due list)'}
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
      {/* Shared Complaint Status / Escalation / Resolution Modal (accessible from both Services & Complaints tabs) */}
      <Modal
        isOpen={editCmpTarget !== null}
        onClose={() => !savingCmpEdit && setEditCmpTarget(null)}
        title={editCmpTarget ? `Update Complaint ${editCmpTarget.complaintId}` : 'Update Complaint'}
        size="md"
        footer={
          <>
            <Button variant="outline" size="sm" disabled={savingCmpEdit} onClick={() => setEditCmpTarget(null)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              size="sm"
              loading={savingCmpEdit}
              onClick={() => {
                if (!editCmpTarget) return;
                setSavingCmpEdit(true);
                void lpgApi
                  .updateComplaint(editCmpTarget.complaintId, {
                    status: editCmpStatus,
                    priority: editCmpPriority,
                    summary: editCmpSummary.trim() || editCmpTarget.summary,
                    escalationNote: editCmpEscalationNote.trim(),
                    resolutionNote: editCmpResolutionNote.trim(),
                  })
                  .then(() => {
                    setEditCmpTarget(null);
                    return onRefresh(`Complaint ${editCmpTarget.complaintId} updated with audit trail.`);
                  })
                  .catch((err) => onError((err as Error).message))
                  .finally(() => setSavingCmpEdit(false));
              }}
            >
              Save Update
            </Button>
          </>
        }
      >
        <div className={LPG_FORM_GRID_CLASS}>
          <FormField label="Status" htmlFor="edit-cmp-status" required>
            <select
              id="edit-cmp-status"
              value={editCmpStatus}
              onChange={(e) => setEditCmpStatus(e.target.value as LpgComplaintRecord['status'])}
              className={LPG_INPUT_CLASS}
            >
              <option value="Open">Open</option>
              <option value="Escalated to Distributor">Escalated to Distributor</option>
              <option value="Resolved">Resolved</option>
              <option value="Closed">Closed</option>
            </select>
          </FormField>
          <FormField label="Priority" htmlFor="edit-cmp-priority" required>
            <select
              id="edit-cmp-priority"
              value={editCmpPriority}
              onChange={(e) => setEditCmpPriority(e.target.value as LpgComplaintRecord['priority'])}
              className={LPG_INPUT_CLASS}
            >
              <option value="Low">Low</option>
              <option value="Medium">Medium</option>
              <option value="High">High</option>
            </select>
          </FormField>
          <FormField label="Summary" htmlFor="edit-cmp-summary" className="md:col-span-2">
            <input
              id="edit-cmp-summary"
              value={editCmpSummary}
              onChange={(e) => setEditCmpSummary(e.target.value)}
              className={LPG_INPUT_CLASS}
            />
          </FormField>
          <FormField label="Escalation Note" htmlFor="edit-cmp-esc-note" hint="Distributor escalation details" className="md:col-span-2">
            <input
              id="edit-cmp-esc-note"
              value={editCmpEscalationNote}
              onChange={(e) => setEditCmpEscalationNote(e.target.value)}
              placeholder="e.g. Escalated to agency manager, ticket #..."
              className={LPG_INPUT_CLASS}
            />
          </FormField>
          <FormField label="Resolution Note" htmlFor="edit-cmp-res-note" hint="Outcome / closing note" className="md:col-span-2">
            <input
              id="edit-cmp-res-note"
              value={editCmpResolutionNote}
              onChange={(e) => setEditCmpResolutionNote(e.target.value)}
              placeholder="e.g. Replaced defective hose / delivered cylinder"
              className={LPG_INPUT_CLASS}
            />
          </FormField>
        </div>
      </Modal>
      <LpgReceiptModal
        isOpen={opReceiptTarget !== null}
        onClose={() => setOpReceiptTarget(null)}
        receipt={opReceiptTarget}
      />
    </>
  );
};
