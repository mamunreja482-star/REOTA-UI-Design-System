import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CreditCard,
  ExternalLink,
  Loader2,
  Printer,
  RefreshCw,
  Search,
  Wallet,
} from 'lucide-react';
import { PvcOrder, WholesaleShop } from '../../../shared/cscTypes';
import { Button } from '../Button';
import { DataTablePagination } from '../DataTablePagination';
import { Modal } from '../Modal';
import { usePagination } from '../../hooks/usePagination';
import { UserProfile } from '../../modules/types';
import { CscPaymentMethodItem, CscReceiptPayload, cscApi } from '../../services/cscApi';
import {
  savePvcOrderToFirestore,
  subscribePvcOrdersFromFirestore,
  subscribeWholesaleShopsFromFirestore,
} from '../../services/cscFirestore';
import { useCloudSync } from '../../services/cloudSync';
import { useCompanyBranding } from '../../services/companyBranding';
import { extractFriendlyErrorMessage } from '../../services/firebase';
import { formatIndianMobile, formatINR } from '../../services/formatters';
import { isRevisionConflictError } from '../../utils/revisionConflict';
import { CscReceiptPrintModal } from '../../pages/csc/CscReceiptPrintModal';

export interface PvcOrdersPanelProps {
  currentUser: UserProfile;
  onOpenParentApplication?: (appNo: string) => void;
  onShowToast: (type: 'success' | 'error' | 'info', title: string, description?: string) => void;
}

const DEFAULT_DELIVERY_STATUSES: Array<PvcOrder['deliveryStatus']> = [
  'Pending',
  'Printing',
  'Ready for Delivery',
  'Delivered',
];

export const PvcOrdersPanel: React.FC<PvcOrdersPanelProps> = ({
  currentUser,
  onOpenParentApplication,
  onShowToast,
}) => {
  const cloudSync = useCloudSync();
  const { companyProfile } = useCompanyBranding();
  const onShowToastRef = useRef(onShowToast);
  onShowToastRef.current = onShowToast;

  const [baseOrders, setBaseOrders] = useState<PvcOrder[]>([]);
  const [cloudOrders, setCloudOrders] = useState<PvcOrder[]>([]);
  const [baseShops, setBaseShops] = useState<WholesaleShop[]>([]);
  const [cloudShops, setCloudShops] = useState<WholesaleShop[]>([]);
  const [paymentMethods, setPaymentMethods] = useState<CscPaymentMethodItem[]>([
    { id: 'PM-CASH', name: 'Cash', active: true },
    { id: 'PM-UPI', name: 'UPI', active: true },
  ]);
  const [loading, setLoading] = useState(true);

  const [ordersSearch, setOrdersSearch] = useState('');
  const [ordersFilterMode, setOrdersFilterMode] = useState<'ALL' | 'INDIVIDUAL' | 'WHOLESALE'>('ALL');
  const [ordersLinkFilter, setOrdersLinkFilter] = useState<'ALL' | 'LINKED' | 'STANDALONE'>('ALL');

  // Standalone payment modal
  const [payOrder, setPayOrder] = useState<PvcOrder | null>(null);
  const [payAmount, setPayAmount] = useState('');
  const [payMethod, setPayMethod] = useState('Cash');
  const [payRef, setPayRef] = useState('');
  const [savingPayment, setSavingPayment] = useState(false);
  const [paymentError, setPaymentError] = useState<string | null>(null);
  const [savingDeliveryIds, setSavingDeliveryIds] = useState<Record<string, boolean>>({});
  const [deliveryErrorBanner, setDeliveryErrorBanner] = useState<{
    orderId: string;
    message: string;
    isConflict: boolean;
  } | null>(null);
  const pvcPayIdemRef = useRef<{ signature: string; key: string } | null>(null);

  // Receipt / A4 Invoice modal
  const [receiptPreview, setReceiptPreview] = useState<CscReceiptPayload | null>(null);

  const orders = useMemo(() => {
    const map = new Map<string, PvcOrder>();
    const pickNewer = (existing: PvcOrder | undefined, candidate: PvcOrder): PvcOrder => {
      if (!existing) return candidate;
      const existingRev = Number(existing._rev || 0);
      const candidateRev = Number(candidate._rev || 0);
      if (candidateRev !== existingRev) {
        return candidateRev > existingRev ? candidate : existing;
      }
      return String(candidate.updatedAt || '').localeCompare(String(existing.updatedAt || '')) >= 0
        ? candidate
        : existing;
    };
    for (const o of baseOrders) map.set(o.orderId, pickNewer(map.get(o.orderId), o));
    for (const o of cloudOrders) map.set(o.orderId, pickNewer(map.get(o.orderId), o));
    return Array.from(map.values()).sort((a, b) =>
      String(b.createdAt || b.orderDate || '').localeCompare(String(a.createdAt || a.orderDate || ''))
    );
  }, [baseOrders, cloudOrders]);

  const shops = useMemo(() => {
    const map = new Map<string, WholesaleShop>();
    for (const s of baseShops) map.set(s.id, s);
    for (const s of cloudShops) map.set(s.id, s);
    return Array.from(map.values());
  }, [baseShops, cloudShops]);

  const loadAll = useCallback(async (opts?: { silent?: boolean }) => {
    if (!opts?.silent) setLoading(true);
    try {
      const [ordRes, shRes, pmRes] = await Promise.all([
        cscApi.getPvcOrders().catch(() => ({ data: [] as PvcOrder[] })),
        cscApi.getWholesaleShops().catch(() => ({ data: [] as WholesaleShop[] })),
        cscApi.getPaymentMethods().catch(() => ({ data: [] as CscPaymentMethodItem[] })),
      ]);
      setBaseOrders(ordRes.data || []);
      setBaseShops(shRes.data || []);
      if (Array.isArray(pmRes.data) && pmRes.data.length > 0) {
        const active = pmRes.data.filter((m) => m.active);
        if (active.length > 0) {
          setPaymentMethods(active);
          setPayMethod((prev) => (active.some((m) => m.name === prev) ? prev : active[0].name));
        }
      }
    } catch (err) {
      if (!opts?.silent) {
        onShowToastRef.current('error', 'Failed to load PVC orders', extractFriendlyErrorMessage(err));
      }
    } finally {
      if (!opts?.silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const activeSessionUid =
    cloudSync.sessionUserId || currentUser.firebaseUid || currentUser.userId || null;

  useEffect(() => {
    if (!activeSessionUid) return;
    const unsubOrders = subscribePvcOrdersFromFirestore((items) => setCloudOrders(items));
    const unsubShops = subscribeWholesaleShopsFromFirestore((items) => setCloudShops(items));
    return () => {
      unsubOrders();
      unsubShops();
    };
  }, [activeSessionUid]);

  const standaloneCount = useMemo(
    () => orders.filter((o) => !o.parentApplicationId && !o.parentApplicationNo).length,
    [orders]
  );

  const filteredOrders = useMemo(() => {
    const q = ordersSearch.trim().toLowerCase();
    return orders.filter((o) => {
      if (ordersFilterMode !== 'ALL' && o.orderMode !== ordersFilterMode) return false;
      const isAppLinked = Boolean(o.parentApplicationId || o.parentApplicationNo);
      if (ordersLinkFilter === 'LINKED' && !isAppLinked) return false;
      if (ordersLinkFilter === 'STANDALONE' && isAppLinked) return false;
      if (!q) return true;
      return [
        o.orderId,
        o.invoiceNo,
        o.parentApplicationNo,
        o.parentApplicationId,
        o.customerName,
        o.shopName,
        o.mobile,
        o.deliveryStatus,
        o.orderMode,
      ]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q));
    });
  }, [orders, ordersFilterMode, ordersLinkFilter, ordersSearch]);

  const ordersPagination = usePagination({
    moduleKey: 'pvc_orders_hub',
    totalItems: filteredOrders.length,
    resetDeps: [ordersFilterMode, ordersLinkFilter, ordersSearch],
  });

  const pagedOrders = useMemo(
    () => ordersPagination.pageItems(filteredOrders),
    [ordersPagination.pageItems, filteredOrders]
  );

  const buildLocalOrderInvoicePayload = (o: PvcOrder): CscReceiptPayload => {
    const shopObj = o.shopId ? shops.find((s) => s.id === o.shopId) : undefined;
    const lastPayment = o.payments?.length ? o.payments[o.payments.length - 1] : null;
    const subtotal = o.subtotalAmount ?? o.items.reduce((s, it) => s + it.lineTotal, 0);
    const resolvedInvoiceNo = o.invoiceNo || `INV-${o.orderId}`;
    return {
      receipt: lastPayment || {
        receiptNumber: resolvedInvoiceNo,
        orderId: o.orderId,
        orderType: 'PVC_ORDER',
        customerId: o.shopId || o.customerId || '',
        customerName: o.shopName || o.customerName,
        mobile: o.mobile,
        amount: 0,
        paymentType: 'Advance',
        paymentMethod: 'Unpaid / Credit Invoice',
        paymentReference: '',
        paymentDate: o.orderDate || new Date().toISOString().slice(0, 10),
        operatorId: o.operatorId || currentUser.userId,
        operatorName: o.operatorName || currentUser.fullName,
        remarks: o.remarks || 'PVC Print Order Invoice',
        reprintCount: 0,
        createdAt: o.createdAt || new Date().toISOString(),
      },
      invoiceNo: resolvedInvoiceNo,
      parentApplicationNo: o.parentApplicationNo,
      center: {
        name: companyProfile.companyName || 'MUN COMPUTER',
        address:
          [
            companyProfile.addressLine,
            companyProfile.district,
            companyProfile.stateName,
            companyProfile.countryName,
            companyProfile.pinCode ? `PIN ${companyProfile.pinCode}` : '',
          ]
            .filter(Boolean)
            .join(', ') || 'Authorized CSC & PVC Card Desk, India',
        mobile: companyProfile.mobile || '',
        email: companyProfile.email || '',
        website: companyProfile.website || '',
      },
      orderSummary: {
        orderId: o.orderId,
        invoiceNo: resolvedInvoiceNo,
        parentApplicationNo: o.parentApplicationNo,
        customerName: o.shopName ? `${o.shopName} (${o.customerName})` : o.customerName,
        mobile: o.mobile,
        address: o.address || shopObj?.address,
        country: o.country || shopObj?.country || 'India',
        pinCode: o.pinCode || shopObj?.pinCode,
        gstNumber: shopObj?.gstNumber,
        items: o.items.map((it) => ({
          name: it.cardTypeName,
          qty: it.quantity,
          serviceCharge: it.ratePerCard,
          govtFee: 0,
          total: it.lineTotal,
        })),
        subtotalAmount: subtotal,
        discountType: o.discountType,
        discountValue: o.discountValue,
        discountAmount: o.discountAmount ?? 0,
        discountReason: o.discountReason,
        totalAmount: o.grandTotal,
        paidAmount: o.totalPaid,
        remainingDue: o.remainingDue,
      },
    };
  };

  const handleOpenOrderInvoice = async (o: PvcOrder) => {
    try {
      if (o.payments && o.payments.length > 0) {
        const res = await cscApi.reprintReceipt(o.payments[o.payments.length - 1].receiptNumber);
        setReceiptPreview(res.data);
      } else {
        const res = await cscApi.getPvcOrderInvoice(o.orderId);
        setReceiptPreview(res.data);
      }
    } catch {
      setReceiptPreview(buildLocalOrderInvoicePayload(o));
    }
  };

  const handleCollectPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payOrder) return;
    if (payOrder.parentApplicationId || payOrder.parentApplicationNo) {
      setPaymentError(
        `Direct collection is disabled for application-linked order ${payOrder.orderId}. Collect via Parent Application ${payOrder.parentApplicationNo || payOrder.parentApplicationId}.`
      );
      return;
    }
    setPaymentError(null);
    const amt = Number(payAmount);
    if (!Number.isFinite(amt) || amt <= 0) {
      setPaymentError('Enter a valid positive payment amount.');
      return;
    }
    setSavingPayment(true);
    try {
      const paySig = `${payOrder.orderId}|${amt}|${payMethod}|${payRef.trim()}`;
      if (!pvcPayIdemRef.current || pvcPayIdemRef.current.signature !== paySig) {
        pvcPayIdemRef.current = { signature: paySig, key: `cr-po-${crypto.randomUUID()}` };
      }
      const res = await cscApi.collectPvcPayment(
        payOrder.orderId,
        {
          amount: amt,
          paymentMethod: payMethod,
          paymentReference: payRef.trim(),
          idempotencyKey: pvcPayIdemRef.current.key,
        },
        { idempotencyKey: pvcPayIdemRef.current.key }
      );
      const updatedOrder: PvcOrder = res.data.order;
      const receiptNo = res.data.receipt.receiptNumber;
      const savedOrder = await savePvcOrderToFirestore(updatedOrder);
      pvcPayIdemRef.current = null;
      setCloudOrders((prev) => [savedOrder, ...prev.filter((o) => o.orderId !== savedOrder.orderId)]);
      onShowToast('success', 'Payment Collected & Synced', `Receipt ${receiptNo}`);
      setPayOrder(null);
      setPayRef('');
      void loadAll({ silent: true });
    } catch (err) {
      const msg = extractFriendlyErrorMessage(err, 'Unable to collect payment.');
      setPaymentError(msg);
      onShowToast('error', 'Payment Failed', msg);
    } finally {
      setSavingPayment(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="px-4 py-3 rounded-lg border border-[#0D2A6C]/25 dark:border-blue-900/60 bg-blue-50/70 dark:bg-blue-950/20 text-xs text-neutral-700 dark:text-neutral-200 flex flex-wrap items-center justify-between gap-2">
        <div>
          <strong className="text-[#0B132B] dark:text-white inline-flex items-center gap-1.5">
            <CreditCard className="h-3.5 w-3.5 text-[#0D2A6C] dark:text-blue-400" />
            PVC Card Printing Orders
          </strong>{' '}
          — Manage delivery status, parent application links, mirrored receipts, and A4 invoices. Orders without a parent application stay visible below and are never auto-converted.
        </div>
        {standaloneCount > 0 && (
          <span className="font-mono text-[11px] px-2 py-0.5 rounded border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-200">
            Standalone (no parent app): {standaloneCount}
          </span>
        )}
      </div>

      <div className="bg-white dark:bg-[#0B132B]/90 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex flex-col lg:flex-row lg:items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-[#0B132B] dark:text-white">
              PVC Orders ({filteredOrders.length})
            </h3>
            <span className="text-[11px] font-mono text-neutral-500">
              A4 Invoice / Receipt available on every order · Application-linked collections sync via Parent App
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="h-3.5 w-3.5 text-neutral-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={ordersSearch}
                onChange={(e) => setOrdersSearch(e.target.value)}
                placeholder="Order ID, parent app, name, mobile..."
                className="h-8 pl-7 pr-2.5 text-xs bg-[#F4F6FA] dark:bg-[#070D1F] border border-slate-200 dark:border-neutral-700 rounded"
              />
            </div>
            <select
              value={ordersFilterMode}
              onChange={(e) => setOrdersFilterMode(e.target.value as 'ALL' | 'INDIVIDUAL' | 'WHOLESALE')}
              className="h-8 px-2 text-xs bg-[#F4F6FA] dark:bg-[#070D1F] border border-slate-200 dark:border-neutral-700 rounded"
            >
              <option value="ALL">All Modes</option>
              <option value="INDIVIDUAL">INDIVIDUAL</option>
              <option value="WHOLESALE">WHOLESALE</option>
            </select>
            <select
              value={ordersLinkFilter}
              onChange={(e) => setOrdersLinkFilter(e.target.value as 'ALL' | 'LINKED' | 'STANDALONE')}
              className="h-8 px-2 text-xs bg-[#F4F6FA] dark:bg-[#070D1F] border border-slate-200 dark:border-neutral-700 rounded"
            >
              <option value="ALL">All Orders</option>
              <option value="LINKED">App-Linked Only</option>
              <option value="STANDALONE">Standalone (No Parent App)</option>
            </select>
            <Button
              type="button"
              variant="outline"
              size="sm"
              loading={loading}
              icon={<RefreshCw className="h-3.5 w-3.5" />}
              onClick={() => void loadAll()}
            >
              Refresh
            </Button>
          </div>
        </div>

        {deliveryErrorBanner && (
          <div
            role="alert"
            className="mx-4 mt-3 px-3 py-2.5 rounded border border-rose-300 bg-rose-50 dark:border-rose-700/60 dark:bg-rose-950/30 text-xs text-rose-800 dark:text-rose-200 flex flex-wrap items-center justify-between gap-2"
          >
            <div className="flex items-start gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>
                <strong className="font-mono">{deliveryErrorBanner.orderId}:</strong>{' '}
                {deliveryErrorBanner.message}
              </span>
            </div>
            <div className="inline-flex items-center gap-2">
              {deliveryErrorBanner.isConflict && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setDeliveryErrorBanner(null);
                    void loadAll({ silent: false });
                  }}
                >
                  Reload Orders
                </Button>
              )}
              <button
                type="button"
                onClick={() => setDeliveryErrorBanner(null)}
                className="text-[11px] font-medium underline cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          </div>
        )}

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead className="bg-[#F4F6FA] dark:bg-[#070D1F] border-b border-slate-200 dark:border-slate-800 text-neutral-500">
              <tr>
                <th className="px-3 py-2.5">Order / Invoice / Parent App</th>
                <th className="px-3 py-2.5">Party &amp; Cards</th>
                <th className="px-3 py-2.5 text-right">Total</th>
                <th className="px-3 py-2.5 text-right">Due</th>
                <th className="px-3 py-2.5">Status</th>
                <th className="px-3 py-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800">
              {pagedOrders.map((o) => {
                const parentAppRef = o.parentApplicationNo || o.parentApplicationId || '';
                const isAppLinked = Boolean(parentAppRef);
                const resolvedInvoiceNo = o.invoiceNo || `INV-${o.orderId}`;
                const statusOptions =
                  o.deliveryStatus === 'Cancelled'
                    ? [...DEFAULT_DELIVERY_STATUSES, 'Cancelled' as const]
                    : DEFAULT_DELIVERY_STATUSES;
                return (
                  <tr key={o.orderId}>
                    <td className="px-3 py-2.5">
                      <div className="font-mono font-semibold text-[#0B132B] dark:text-white">
                        {o.orderId}
                      </div>
                      <div className="text-[11px] font-mono text-neutral-500">{resolvedInvoiceNo}</div>
                      {isAppLinked ? (
                        onOpenParentApplication ? (
                          <button
                            type="button"
                            onClick={() => onOpenParentApplication(parentAppRef)}
                            className="mt-0.5 inline-flex items-center gap-1 text-[11px] font-mono text-[#0D2A6C] dark:text-blue-400 hover:underline cursor-pointer"
                          >
                            <span>App: {parentAppRef}</span>
                            <ExternalLink className="h-3 w-3" />
                          </button>
                        ) : (
                          <div className="mt-0.5 text-[11px] font-mono text-[#0D2A6C] dark:text-blue-400">
                            App: {parentAppRef}
                          </div>
                        )
                      ) : (
                        <div className="mt-0.5 inline-flex items-center px-1.5 py-0.5 rounded bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-[10px] font-mono text-amber-800 dark:text-amber-300">
                          Standalone (no parent app)
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-2.5">
                      <div className="text-neutral-800 dark:text-neutral-200 font-medium">
                        {o.shopName ? `${o.shopName} (${o.customerName})` : o.customerName}
                      </div>
                      <div className="text-[11px] font-mono text-neutral-500">
                        {formatIndianMobile(o.mobile)} · {o.orderMode}
                        {o.appliedRateType === 'SHOP_CUSTOM_RATE' ? ' · CUSTOM' : ''}
                      </div>
                      <div className="text-[11px] text-neutral-500">
                        {o.totalCards} card{o.totalCards === 1 ? '' : 's'} ·{' '}
                        {o.items.map((it) => it.cardTypeName).join(', ')}
                      </div>
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                      <div>{formatINR(o.grandTotal)}</div>
                      {(o.discountAmount ?? 0) > 0 && (
                        <div className="text-[10px] text-rose-600 dark:text-rose-400">
                          Disc -{formatINR(o.discountAmount ?? 0)}
                        </div>
                      )}
                      <div className="text-[11px] text-emerald-700 dark:text-emerald-400">
                        Paid {formatINR(o.totalPaid)} ({o.payments.length} rcpt
                        {o.payments.length === 1 ? '' : 's'})
                      </div>
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums font-semibold">
                      <div
                        className={
                          o.remainingDue > 0
                            ? 'text-amber-700 dark:text-amber-400'
                            : 'text-emerald-700 dark:text-emerald-400'
                        }
                      >
                        Due: {formatINR(o.remainingDue)}
                      </div>
                      <div className="text-[10px] font-normal text-neutral-500">
                        {o.paymentStatus}
                      </div>
                    </td>
                    <td className="px-3 py-2.5">
                      <div className="inline-flex items-center gap-1.5">
                        <select
                          aria-label={`Delivery status for ${o.orderId}`}
                          value={o.deliveryStatus}
                          disabled={Boolean(savingDeliveryIds[o.orderId])}
                          onChange={async (e) => {
                            const nextDelivery = e.target.value as PvcOrder['deliveryStatus'];
                            if (nextDelivery === o.deliveryStatus || savingDeliveryIds[o.orderId]) return;
                            setSavingDeliveryIds((prev) => ({ ...prev, [o.orderId]: true }));
                            setDeliveryErrorBanner((prev) =>
                              prev?.orderId === o.orderId ? null : prev
                            );
                            try {
                              const res = await cscApi.updatePvcDelivery(o.orderId, nextDelivery, {
                                expectedRev: o._rev,
                              });
                              const savedOrder = await savePvcOrderToFirestore(res.data);
                              setBaseOrders((prev) => [
                                savedOrder,
                                ...prev.filter((item) => item.orderId !== savedOrder.orderId),
                              ]);
                              setCloudOrders((prev) => [
                                savedOrder,
                                ...prev.filter((item) => item.orderId !== savedOrder.orderId),
                              ]);
                              onShowToast(
                                'success',
                                'Delivery Status Saved',
                                `${savedOrder.orderId} → ${savedOrder.deliveryStatus}`
                              );
                              await loadAll({ silent: true });
                            } catch (err) {
                              const isConflict = isRevisionConflictError(err);
                              const msg = isConflict
                                ? 'This order was updated by another user. Reload orders before changing delivery status.'
                                : extractFriendlyErrorMessage(
                                    err,
                                    'Failed to save delivery status.'
                                  );
                              setDeliveryErrorBanner({
                                orderId: o.orderId,
                                message: msg,
                                isConflict,
                              });
                              onShowToast('error', 'Update Failed', msg);
                            } finally {
                              setSavingDeliveryIds((prev) => {
                                const next = { ...prev };
                                delete next[o.orderId];
                                return next;
                              });
                            }
                          }}
                          className="h-7 px-1.5 text-[11px] bg-white dark:bg-[#070D1F] border border-slate-200 dark:border-neutral-700 rounded disabled:opacity-60 disabled:cursor-not-allowed"
                        >
                          {statusOptions.map((st) => (
                            <option key={st} value={st}>
                              {st}
                            </option>
                          ))}
                        </select>
                        {savingDeliveryIds[o.orderId] && (
                          <Loader2
                            className="h-3.5 w-3.5 animate-spin text-[#0D2A6C] dark:text-blue-400 shrink-0"
                            aria-label="Saving delivery status"
                          />
                        )}
                      </div>
                    </td>
                    <td className="px-3 py-2.5 text-right">
                      <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                        {isAppLinked ? (
                          o.remainingDue > 0 && (
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => onOpenParentApplication?.(parentAppRef)}
                              title={`Collect payment via Parent Application ${parentAppRef}`}
                            >
                              Collect via App
                            </Button>
                          )
                        ) : (
                          o.remainingDue > 0 && (
                            <Button
                              variant="primary"
                              size="sm"
                              icon={<Wallet className="h-3 w-3" />}
                              onClick={() => {
                                setPaymentError(null);
                                setPayOrder(o);
                                setPayAmount(String(o.remainingDue));
                              }}
                            >
                              Collect
                            </Button>
                          )
                        )}
                        <Button
                          variant="outline"
                          size="sm"
                          icon={<Printer className="h-3 w-3" />}
                          onClick={() => void handleOpenOrderInvoice(o)}
                        >
                          Receipt
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          icon={<Printer className="h-3 w-3" />}
                          onClick={() => void handleOpenOrderInvoice(o)}
                        >
                          A4 Invoice
                        </Button>
                      </div>
                    </td>
                  </tr>
                );
              })}
              {filteredOrders.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-neutral-500">
                    {loading ? 'Loading PVC orders...' : 'No matching PVC card printing orders found.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <DataTablePagination
          totalItems={filteredOrders.length}
          page={ordersPagination.page}
          pageSize={ordersPagination.pageSize}
          onPageChange={ordersPagination.setPage}
          onPageSizeChange={ordersPagination.setPageSize}
          variant="bottom"
        />
      </div>

      {/* Collect Standalone Payment Modal */}
      <Modal
        isOpen={Boolean(payOrder)}
        onClose={() => {
          setPaymentError(null);
          setPayOrder(null);
        }}
        title={`Collect Due — ${payOrder?.orderId || ''}`}
      >
        <form onSubmit={handleCollectPayment} className="space-y-3 text-xs" noValidate>
          {paymentError && (
            <div
              role="alert"
              className="px-3 py-2 rounded border border-[#E61C24]/25 dark:border-red-900 bg-[#E61C24]/5 dark:bg-red-950/40 text-[#E61C24] dark:text-red-300"
            >
              {paymentError}
            </div>
          )}
          <div>
            Remaining Due: <strong className="font-mono">{formatINR(payOrder?.remainingDue ?? 0)}</strong>
          </div>
          <input
            type="number"
            min="1"
            step="0.01"
            required
            value={payAmount}
            onChange={(e) => setPayAmount(e.target.value)}
            className="w-full h-9 px-3 font-mono bg-white dark:bg-[#070D1F] border border-slate-200 dark:border-neutral-700 rounded"
          />
          <select
            value={payMethod}
            onChange={(e) => setPayMethod(e.target.value)}
            className="w-full h-9 px-2.5 bg-white dark:bg-[#070D1F] border border-slate-200 dark:border-neutral-700 rounded"
          >
            {paymentMethods.map((m) => (
              <option key={m.id} value={m.name}>
                {m.name}
              </option>
            ))}
          </select>
          <input
            type="text"
            value={payRef}
            onChange={(e) => setPayRef(e.target.value)}
            placeholder="Payment reference (optional)"
            className="w-full h-9 px-3 font-mono bg-white dark:bg-[#070D1F] border border-slate-200 dark:border-neutral-700 rounded"
          />
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setPaymentError(null);
                setPayOrder(null);
              }}
            >
              Cancel
            </Button>
            <Button type="submit" variant="primary" size="sm" loading={savingPayment}>
              Record Payment
            </Button>
          </div>
        </form>
      </Modal>

      <CscReceiptPrintModal
        isOpen={Boolean(receiptPreview)}
        receiptPayload={receiptPreview}
        onClose={() => setReceiptPreview(null)}
      />
    </div>
  );
};
