import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw, Search, Users, Wallet } from 'lucide-react';
import { PvcOrder, WholesaleShop } from '../../../shared/cscTypes';
import { Button } from '../Button';
import { DataTablePagination } from '../DataTablePagination';
import { Modal } from '../Modal';
import { usePagination } from '../../hooks/usePagination';
import { UserProfile } from '../../modules/types';
import {
  CscPaymentMethodItem,
  CscReceiptPayload,
  PvcCustomerProfileSummary,
  cscApi,
} from '../../services/cscApi';
import {
  savePvcOrderToFirestore,
  subscribePvcOrdersFromFirestore,
  subscribeWholesaleShopsFromFirestore,
} from '../../services/cscFirestore';
import { useCloudSync } from '../../services/cloudSync';
import { useCompanyBranding } from '../../services/companyBranding';
import { extractFriendlyErrorMessage } from '../../services/firebase';
import { formatDateIST, formatIndianMobile, formatINR } from '../../services/formatters';
import { CscReceiptPrintModal } from '../../pages/csc/CscReceiptPrintModal';

export interface PvcCustomerLedgerPanelProps {
  currentUser: UserProfile;
  onOpenParentApplication?: (appNo: string) => void;
  onShowToast: (type: 'success' | 'error' | 'info', title: string, description?: string) => void;
}

export const PvcCustomerLedgerPanel: React.FC<PvcCustomerLedgerPanelProps> = ({
  currentUser,
  onOpenParentApplication,
  onShowToast,
}) => {
  const cloudSync = useCloudSync();
  const { companyProfile } = useCompanyBranding();
  const onShowToastRef = useRef(onShowToast);
  onShowToastRef.current = onShowToast;

  const [apiProfiles, setApiProfiles] = useState<PvcCustomerProfileSummary[]>([]);
  const [baseOrders, setBaseOrders] = useState<PvcOrder[]>([]);
  const [cloudOrders, setCloudOrders] = useState<PvcOrder[]>([]);
  const [baseShops, setBaseShops] = useState<WholesaleShop[]>([]);
  const [cloudShops, setCloudShops] = useState<WholesaleShop[]>([]);
  const [paymentMethods, setPaymentMethods] = useState<CscPaymentMethodItem[]>([
    { id: 'PM-CASH', name: 'Cash', active: true },
    { id: 'PM-UPI', name: 'UPI', active: true },
  ]);
  const [loading, setLoading] = useState(true);

  const [profileSearch, setProfileSearch] = useState('');
  const [profileModeFilter, setProfileModeFilter] = useState<'ALL' | 'INDIVIDUAL' | 'WHOLESALE'>('ALL');
  const [selectedCustomerProfile, setSelectedCustomerProfile] =
    useState<PvcCustomerProfileSummary | null>(null);

  const [payOrder, setPayOrder] = useState<PvcOrder | null>(null);
  const [payAmount, setPayAmount] = useState('');
  const [payMethod, setPayMethod] = useState('Cash');
  const [payRef, setPayRef] = useState('');
  const [savingPayment, setSavingPayment] = useState(false);
  const [paymentError, setPaymentError] = useState<string | null>(null);
  const pvcPayIdemRef = useRef<{ signature: string; key: string } | null>(null);
  const [receiptPreview, setReceiptPreview] = useState<CscReceiptPayload | null>(null);

  const loadAll = useCallback(async (opts?: { silent?: boolean }) => {
    if (!opts?.silent) setLoading(true);
    try {
      const [profRes, ordRes, shRes, pmRes] = await Promise.all([
        cscApi.getPvcCustomerProfiles().catch(() => ({ data: [] as PvcCustomerProfileSummary[] })),
        cscApi.getPvcOrders().catch(() => ({ data: [] as PvcOrder[] })),
        cscApi.getWholesaleShops().catch(() => ({ data: [] as WholesaleShop[] })),
        cscApi.getPaymentMethods().catch(() => ({ data: [] as CscPaymentMethodItem[] })),
      ]);
      setApiProfiles(profRes.data || []);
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
        onShowToastRef.current('error', 'Failed to load PVC Ledger', extractFriendlyErrorMessage(err));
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

  const orders = useMemo(() => {
    const map = new Map<string, PvcOrder>();
    for (const o of baseOrders) map.set(o.orderId, o);
    for (const o of cloudOrders) map.set(o.orderId, o);
    return Array.from(map.values());
  }, [baseOrders, cloudOrders]);

  const shops = useMemo(() => {
    const map = new Map<string, WholesaleShop>();
    for (const s of baseShops) map.set(s.id, s);
    for (const s of cloudShops) map.set(s.id, s);
    return Array.from(map.values());
  }, [baseShops, cloudShops]);

  // Same entries as the original PVC Ledger tab; falls back to computing from the same PVC orders
  const customerProfiles = useMemo<PvcCustomerProfileSummary[]>(() => {
    if (apiProfiles.length > 0 && cloudOrders.length === 0) return apiProfiles;
    const map = new Map<string, PvcCustomerProfileSummary>();
    const shopById = new Map(shops.map((s) => [s.id, s]));
    const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

    for (const o of orders) {
      const isWholesale = o.orderMode === 'WHOLESALE';
      const key = isWholesale && o.shopId
        ? `W:${o.shopId}`
        : `I:${(o.customerId || o.mobile || o.customerName || o.orderId).trim()}`;
      const shop = o.shopId ? shopById.get(o.shopId) : undefined;
      const existing: PvcCustomerProfileSummary = map.get(key) || {
        profileKey: key,
        orderMode: o.orderMode,
        displayName: isWholesale ? o.shopName || shop?.shopName || o.customerName : o.customerName,
        shopId: o.shopId,
        shopCode: shop?.shopCode,
        ownerName: shop?.ownerName,
        mobile: o.mobile,
        address: o.address || shop?.address || '',
        country: o.country || shop?.country || 'India',
        pinCode: o.pinCode || shop?.pinCode,
        totalOrders: 0,
        totalCards: 0,
        totalDiscount: 0,
        totalBilled: 0,
        totalPaid: 0,
        pendingDue: 0,
        lastOrderDate: o.orderDate || o.createdAt || '',
        orders: [],
      };
      existing.totalOrders += 1;
      existing.totalCards += o.totalCards || 0;
      existing.totalDiscount = round2(existing.totalDiscount + (o.discountAmount || 0));
      existing.totalBilled = round2(existing.totalBilled + (o.grandTotal || 0));
      existing.totalPaid = round2(existing.totalPaid + (o.totalPaid || 0));
      existing.pendingDue = round2(existing.pendingDue + (o.remainingDue || 0));
      const ordDate = o.orderDate || o.createdAt || '';
      if (ordDate && (!existing.lastOrderDate || ordDate > existing.lastOrderDate)) {
        existing.lastOrderDate = ordDate;
      }
      existing.orders.push(o);
      map.set(key, existing);
    }

    if (map.size === 0 && apiProfiles.length > 0) return apiProfiles;
    return Array.from(map.values()).sort((a, b) => b.totalBilled - a.totalBilled);
  }, [apiProfiles, orders, cloudOrders.length, shops]);

  const filteredProfiles = useMemo(() => {
    const q = profileSearch.trim().toLowerCase();
    return customerProfiles.filter((prof) => {
      if (profileModeFilter !== 'ALL' && prof.orderMode !== profileModeFilter) return false;
      if (!q) return true;
      return [prof.displayName, prof.shopCode, prof.ownerName, prof.mobile, prof.pinCode]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q));
    });
  }, [customerProfiles, profileModeFilter, profileSearch]);

  const profilesPagination = usePagination({
    moduleKey: 'pvc_ledger_accounts',
    totalItems: filteredProfiles.length,
    resetDeps: [profileModeFilter, profileSearch],
  });

  const pagedProfiles = useMemo(
    () => profilesPagination.pageItems(filteredProfiles),
    [profilesPagination.pageItems, filteredProfiles]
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
      const savedOrder = await savePvcOrderToFirestore(updatedOrder);
      pvcPayIdemRef.current = null;
      setCloudOrders((prev) => [savedOrder, ...prev.filter((o) => o.orderId !== savedOrder.orderId)]);
      onShowToast('success', 'Payment Collected & Synced', `Receipt ${res.data.receipt.receiptNumber}`);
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
    <div className="bg-white dark:bg-[#0B132B]/90 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
      <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold flex items-center gap-2 text-[#0B132B] dark:text-white">
            <Users className="h-4 w-4 text-[#0D2A6C] dark:text-blue-400" />
            PVC Ledger — Individual &amp; Wholesale ({filteredProfiles.length})
          </h3>
          <p className="text-[11px] text-neutral-500 mt-0.5">
            Shows the same existing PVC order &amp; payment entries (no duplicate ledger).
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="h-3.5 w-3.5 text-neutral-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={profileSearch}
              onChange={(e) => setProfileSearch(e.target.value)}
              placeholder="Name, shop code, mobile, PIN..."
              className="h-8 pl-7 pr-2.5 text-xs bg-[#F4F6FA] dark:bg-[#070D1F] border border-slate-200 dark:border-neutral-700 rounded"
            />
          </div>
          <select
            value={profileModeFilter}
            onChange={(e) => setProfileModeFilter(e.target.value as 'ALL' | 'INDIVIDUAL' | 'WHOLESALE')}
            className="h-8 px-2 text-xs bg-[#F4F6FA] dark:bg-[#070D1F] border border-slate-200 dark:border-neutral-700 rounded"
          >
            <option value="ALL">All Types</option>
            <option value="INDIVIDUAL">Individual Customers</option>
            <option value="WHOLESALE">Wholesale Shops</option>
          </select>
          <Button
            type="button"
            size="sm"
            variant="outline"
            loading={loading}
            icon={<RefreshCw className="h-3.5 w-3.5" />}
            onClick={() => void loadAll()}
          >
            Refresh
          </Button>
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="bg-[#F4F6FA] dark:bg-[#070D1F] border-b border-slate-200 dark:border-slate-800 text-neutral-500">
            <tr>
              <th className="px-4 py-2.5">Customer / Shop</th>
              <th className="px-4 py-2.5">Mode &amp; Region</th>
              <th className="px-4 py-2.5 text-right">Orders / Cards</th>
              <th className="px-4 py-2.5 text-right">Billed</th>
              <th className="px-4 py-2.5 text-right">Paid</th>
              <th className="px-4 py-2.5 text-right">Pending Due</th>
              <th className="px-4 py-2.5 text-right">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800">
            {pagedProfiles.map((prof) => (
              <tr key={prof.profileKey}>
                <td className="px-4 py-2.5">
                  <div className="font-semibold text-[#0B132B] dark:text-white">{prof.displayName}</div>
                  <div className="font-mono text-[11px] text-neutral-500">
                    {prof.shopCode ? `${prof.shopCode} · ` : ''}
                    {formatIndianMobile(prof.mobile)}
                  </div>
                </td>
                <td className="px-4 py-2.5">
                  <div className="font-mono text-[11px] font-semibold">{prof.orderMode}</div>
                  <div className="text-[11px] text-neutral-500">
                    {prof.country || 'India'}
                    {prof.pinCode ? ` · PIN ${prof.pinCode}` : ''}
                  </div>
                </td>
                <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                  {prof.totalOrders} ord · {prof.totalCards} cards
                </td>
                <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                  {formatINR(prof.totalBilled)}
                </td>
                <td className="px-4 py-2.5 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                  {formatINR(prof.totalPaid)}
                </td>
                <td className="px-4 py-2.5 text-right font-mono tabular-nums font-semibold">
                  <span
                    className={
                      prof.pendingDue > 0
                        ? 'text-amber-700 dark:text-amber-400'
                        : 'text-emerald-700 dark:text-emerald-400'
                    }
                  >
                    {formatINR(prof.pendingDue)}
                  </span>
                </td>
                <td className="px-4 py-2.5 text-right">
                  <Button variant="outline" size="sm" onClick={() => setSelectedCustomerProfile(prof)}>
                    View Ledger
                  </Button>
                </td>
              </tr>
            ))}
            {filteredProfiles.length === 0 && (
              <tr>
                <td colSpan={7} className="px-4 py-8 text-center text-neutral-500">
                  {loading ? 'Loading PVC ledger entries...' : 'No PVC customer or wholesale profiles match your filter.'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <DataTablePagination
        totalItems={filteredProfiles.length}
        page={profilesPagination.page}
        pageSize={profilesPagination.pageSize}
        onPageChange={profilesPagination.setPage}
        onPageSizeChange={profilesPagination.setPageSize}
        variant="bottom"
      />

      <Modal
        isOpen={Boolean(selectedCustomerProfile)}
        onClose={() => setSelectedCustomerProfile(null)}
        title={`PVC Ledger — ${selectedCustomerProfile?.displayName || ''}`}
      >
        {selectedCustomerProfile && (
          <div className="space-y-4 text-xs">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <div className="p-2.5 rounded border border-slate-200 dark:border-slate-800">
                <div className="text-neutral-500">Mode</div>
                <div className="font-bold font-mono">{selectedCustomerProfile.orderMode}</div>
              </div>
              <div className="p-2.5 rounded border border-slate-200 dark:border-slate-800">
                <div className="text-neutral-500">Total Billed</div>
                <div className="font-bold font-mono">{formatINR(selectedCustomerProfile.totalBilled)}</div>
              </div>
              <div className="p-2.5 rounded border border-slate-200 dark:border-slate-800">
                <div className="text-neutral-500">Paid</div>
                <div className="font-bold font-mono text-emerald-700">{formatINR(selectedCustomerProfile.totalPaid)}</div>
              </div>
              <div className="p-2.5 rounded border border-slate-200 dark:border-slate-800">
                <div className="text-neutral-500">Pending Due</div>
                <div className="font-bold font-mono text-amber-700">{formatINR(selectedCustomerProfile.pendingDue)}</div>
              </div>
            </div>

            <div className="max-h-72 overflow-y-auto border border-slate-200 dark:border-slate-800 rounded">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#F4F6FA] dark:bg-[#070D1F] border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-3 py-2">Order</th>
                    <th className="px-3 py-2">Date</th>
                    <th className="px-3 py-2 text-right">Cards</th>
                    <th className="px-3 py-2 text-right">Total</th>
                    <th className="px-3 py-2 text-right">Due</th>
                    <th className="px-3 py-2 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800">
                  {selectedCustomerProfile.orders.map((o) => {
                    const parentRef = o.parentApplicationNo || o.parentApplicationId || '';
                    return (
                      <tr key={o.orderId}>
                        <td className="px-3 py-2 font-mono">{o.orderId}</td>
                        <td className="px-3 py-2 font-mono">{formatDateIST(o.orderDate)}</td>
                        <td className="px-3 py-2 text-right font-mono">{o.totalCards}</td>
                        <td className="px-3 py-2 text-right font-mono">{formatINR(o.grandTotal)}</td>
                        <td className="px-3 py-2 text-right font-mono">{formatINR(o.remainingDue)}</td>
                        <td className="px-3 py-2 text-right">
                          <div className="inline-flex items-center gap-1">
                            {parentRef ? (
                              o.remainingDue > 0 && (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  onClick={() => {
                                    setSelectedCustomerProfile(null);
                                    onOpenParentApplication?.(parentRef);
                                  }}
                                >
                                  Collect via App
                                </Button>
                              )
                            ) : (
                              o.remainingDue > 0 && (
                                <Button
                                  size="sm"
                                  variant="primary"
                                  icon={<Wallet className="h-3 w-3" />}
                                  onClick={() => {
                                    setSelectedCustomerProfile(null);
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
                              size="sm"
                              variant="outline"
                              onClick={() => void handleOpenOrderInvoice(o)}
                            >
                              A4 Invoice
                            </Button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </Modal>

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
