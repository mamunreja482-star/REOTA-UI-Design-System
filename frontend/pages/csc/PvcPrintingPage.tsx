import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BarChart3,
  BookOpen,
  Building2,
  CreditCard,
  Layers,
  Printer,
  RefreshCw,
  Search,
  Sliders,
  Wallet,
} from 'lucide-react';
import { PvcCardType, PvcOrder, WholesaleShop } from '../../../shared/cscTypes';
import { Button } from '../../components/Button';
import { DataTablePagination } from '../../components/DataTablePagination';
import { usePagination } from '../../hooks/usePagination';
import { Modal } from '../../components/Modal';
import { UserProfile } from '../../modules/types';
import {
  CscPaymentMethodItem,
  CscReceiptPayload,
  cscApi,
} from '../../services/cscApi';
import {
  savePvcOrderToFirestore,
  subscribePvcOrdersFromFirestore,
  subscribeWholesaleShopsFromFirestore,
} from '../../services/cscFirestore';
import { useCloudSync } from '../../services/cloudSync';
import { useCompanyBranding } from '../../services/companyBranding';
import { formatIndianMobile, formatINR } from '../../services/formatters';
import { CscReceiptPrintModal } from './CscReceiptPrintModal';
import { extractFriendlyErrorMessage } from '../../services/firebase';

export type PvcWorkspaceNavTarget =
  | 'crm-wholesale'
  | 'master-settings-pvc'
  | 'main-ledger'
  | 'main-reports';

interface PvcPrintingPageProps {
  currentUser: UserProfile;
  embedded?: boolean;
  onShowToast: (type: 'success' | 'error' | 'info', title: string, description?: string) => void;
  /** Optional navigation callback when parent shell provides cross-module routing. */
  onNavigateModule?: (target: PvcWorkspaceNavTarget) => void;
}

export type PvcTabKey = 'orders' | 'cards';

export const PvcPrintingPage: React.FC<PvcPrintingPageProps> = ({
  currentUser,
  embedded = false,
  onShowToast,
  onNavigateModule,
}) => {
  const [tab, setTab] = useState<PvcTabKey>('orders');
  const [loading, setLoading] = useState(true);
  const { companyProfile } = useCompanyBranding();

  const cloudSync = useCloudSync();
  const [cardTypes, setCardTypes] = useState<PvcCardType[]>([]);
  const [baseShops, setBaseShops] = useState<WholesaleShop[]>([]);
  const [cloudShops, setCloudShops] = useState<WholesaleShop[]>([]);
  const [baseOrders, setBaseOrders] = useState<PvcOrder[]>([]);
  const [cloudOrders, setCloudOrders] = useState<PvcOrder[]>([]);
  const [paymentMethods, setPaymentMethods] = useState<CscPaymentMethodItem[]>([]);

  // Order List Filters
  const [ordersFilterMode, setOrdersFilterMode] = useState<'ALL' | 'INDIVIDUAL' | 'WHOLESALE'>('ALL');
  const [ordersSearch, setOrdersSearch] = useState('');

  // Card Type Creation (Admin only, aligned with Master Catalog)
  const [newCardName, setNewCardName] = useState('');
  const [newCardDesc, setNewCardDesc] = useState('');
  const [savingCardType, setSavingCardType] = useState(false);

  // Legacy Standalone Payment Collection & Receipt/Invoice Preview
  const [payOrder, setPayOrder] = useState<PvcOrder | null>(null);
  const [payAmount, setPayAmount] = useState('');
  const [payMethod, setPayMethod] = useState('Cash');
  const [payRef, setPayRef] = useState('');
  const [savingPayment, setSavingPayment] = useState(false);
  const [paymentError, setPaymentError] = useState<string | null>(null);
  const [receiptPreview, setReceiptPreview] = useState<CscReceiptPayload | null>(null);

  const isAdmin = currentUser.role === 'ADMIN';
  const onShowToastRef = useRef(onShowToast);
  onShowToastRef.current = onShowToast;
  const hasLoadedRef = useRef(false);

  // Partner shops sourced strictly from the canonical CRM wholesaleShops collection
  const shops = useMemo(() => {
    const map = new Map<string, WholesaleShop>();
    for (const s of baseShops) map.set(s.id, s);
    for (const s of cloudShops) map.set(s.id, s);
    return Array.from(map.values());
  }, [baseShops, cloudShops]);

  const orders = useMemo(() => {
    const map = new Map<string, PvcOrder>();
    for (const o of baseOrders) map.set(o.orderId, o);
    for (const o of cloudOrders) map.set(o.orderId, o);
    return Array.from(map.values()).sort((a, b) =>
      String(b.createdAt || b.orderDate || '').localeCompare(String(a.createdAt || a.orderDate || ''))
    );
  }, [baseOrders, cloudOrders]);

  const filteredOrders = useMemo(() => {
    const q = ordersSearch.trim().toLowerCase();
    return orders.filter((o) => {
      if (ordersFilterMode !== 'ALL' && o.orderMode !== ordersFilterMode) return false;
      if (!q) return true;
      return [
        o.orderId,
        o.invoiceNo,
        o.parentApplicationNo,
        o.customerName,
        o.shopName,
        o.mobile,
        o.pinCode,
      ]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q));
    });
  }, [orders, ordersFilterMode, ordersSearch]);

  const ordersPagination = usePagination({
    moduleKey: 'pvc_orders',
    totalItems: filteredOrders.length,
    resetDeps: [ordersSearch, ordersFilterMode],
  });
  const pagedOrders = ordersPagination.pageItems(filteredOrders);

  const loadAll = useCallback(async (opts?: { silent?: boolean }) => {
    const silent = opts?.silent ?? hasLoadedRef.current;
    if (!silent) setLoading(true);
    try {
      const [ctRes, shRes, ordRes, pmRes] = await Promise.all([
        cscApi.getPvcCardTypes(),
        cscApi.getWholesaleShops(),
        cscApi.getPvcOrders(),
        cscApi.getPaymentMethods(),
      ]);
      setCardTypes(ctRes.data || []);
      setBaseShops(shRes.data || []);
      setBaseOrders(ordRes.data || []);
      setPaymentMethods(pmRes.data || []);
      hasLoadedRef.current = true;
    } catch (err) {
      onShowToastRef.current('error', 'Failed to load PVC module', extractFriendlyErrorMessage(err));
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll({ silent: hasLoadedRef.current });
  }, [loadAll]);

  const activeSessionUid =
    cloudSync.sessionUserId || currentUser.firebaseUid || currentUser.userId || null;

  useEffect(() => {
    if (!activeSessionUid) return;
    const unsubShops = subscribeWholesaleShopsFromFirestore((items) => setCloudShops(items));
    const unsubOrders = subscribePvcOrdersFromFirestore((items) => setCloudOrders(items));
    return () => {
      unsubShops();
      unsubOrders();
    };
  }, [activeSessionUid]);

  useEffect(() => {
    const onShopsChanged = () => {
      void loadAll({ silent: true });
    };
    window.addEventListener('mun:wholesale-shops-changed', onShopsChanged);
    return () => window.removeEventListener('mun:wholesale-shops-changed', onShopsChanged);
  }, [loadAll]);

  const handleCollectPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payOrder) return;
    if (payOrder.parentApplicationId) {
      setPaymentError(
        `Direct PVC payment collection is disabled for application-linked order ${payOrder.orderId}. Collect payments via Parent Application ${payOrder.parentApplicationNo || payOrder.parentApplicationId}.`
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
      let updatedOrder: PvcOrder;
      let receiptNo = '';
      try {
        const res = await cscApi.collectPvcPayment(payOrder.orderId, {
          amount: amt,
          paymentMethod: payMethod,
          paymentReference: payRef.trim(),
        });
        updatedOrder = res.data.order;
        receiptNo = res.data.receipt.receiptNumber;
      } catch (apiErr) {
        const apiMsg = apiErr instanceof Error ? apiErr.message.toLowerCase() : '';
        if (!apiMsg.includes('not found') && !apiMsg.includes('404')) throw apiErr;
        const nowIso = new Date().toISOString();
        receiptNo = `PVCR-${Date.now().toString(36).toUpperCase()}`;
        const nextPaid = payOrder.totalPaid + amt;
        const nextDue = Math.max(0, payOrder.grandTotal - nextPaid);
        updatedOrder = {
          ...payOrder,
          additionalPayments: payOrder.additionalPayments + amt,
          totalPaid: nextPaid,
          remainingDue: nextDue,
          paymentStatus: nextDue <= 0 ? 'Paid' : 'Partial',
          payments: [
            ...(payOrder.payments || []),
            {
              receiptNumber: receiptNo,
              orderId: payOrder.orderId,
              orderType: 'PVC_ORDER',
              customerId: payOrder.shopId || payOrder.customerId || 'WALKIN',
              customerName: payOrder.shopName || payOrder.customerName,
              mobile: payOrder.mobile,
              amount: amt,
              paymentType: 'Due Collection',
              paymentMethod: payMethod,
              paymentReference: payRef.trim(),
              paymentDate: nowIso.slice(0, 10),
              operatorId: currentUser.userId,
              operatorName: currentUser.fullName,
              remarks: '',
              reprintCount: 0,
              createdAt: nowIso,
            },
          ],
          updatedAt: nowIso,
        };
      }

      const savedOrder = await savePvcOrderToFirestore(updatedOrder);
      setCloudOrders((prev) => [savedOrder, ...prev.filter((o) => o.orderId !== savedOrder.orderId)]);
      onShowToast('success', 'Payment Collected & Synced to Main Ledger', `Receipt ${receiptNo}`);
      setPayOrder(null);
      void loadAll({ silent: true });
    } catch (err) {
      const msg = extractFriendlyErrorMessage(err, 'Unable to collect payment.');
      setPaymentError(msg);
      onShowToast('error', 'Payment Failed', msg);
    } finally {
      setSavingPayment(false);
    }
  };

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

  const handleMasterHomeClick = (target: PvcWorkspaceNavTarget, guidance: string) => {
    if (onNavigateModule) {
      onNavigateModule(target);
      return;
    }
    onShowToast('info', 'Moved to Master Home', guidance);
  };

  return (
    <div className="space-y-5">
      {/* Header — Streamlined Production Tabs Only */}
      <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3">
        <h2
          className={`${
            embedded ? 'text-lg' : 'text-xl'
          } font-bold tracking-tight text-[#0B132B] dark:text-white flex items-center gap-2`}
        >
          <CreditCard className="h-5 w-5 text-[#0D2A6C] dark:text-blue-400 shrink-0" />
          <span>PVC Card Printing Workspace (Individual &amp; Wholesale)</span>
        </h2>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div
            className="inline-flex flex-wrap rounded-md border border-slate-200 dark:border-neutral-700 overflow-hidden bg-[#F4F6FA] dark:bg-[#0B132B]/90"
            role="tablist"
            aria-label="PVC Workspace Tabs"
          >
            {(
              [
                { k: 'orders', label: `Orders (${orders.length})`, Icon: CreditCard },
                { k: 'cards', label: `Cards (${cardTypes.length})`, Icon: Layers },
              ] as const
            ).map((t) => {
              const IconComp = t.Icon;
              return (
                <button
                  key={t.k}
                  type="button"
                  role="tab"
                  aria-selected={tab === t.k}
                  onClick={() => setTab(t.k)}
                  className={`px-3 h-8 text-xs font-medium cursor-pointer whitespace-nowrap inline-flex items-center gap-1.5 border-r last:border-r-0 border-slate-200 dark:border-neutral-700 ${
                    tab === t.k
                      ? 'bg-[#0B132B] text-white dark:bg-[#0D2A6C] dark:text-white'
                      : 'text-neutral-600 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800'
                  }`}
                >
                  <IconComp className="h-3.5 w-3.5" />
                  <span>{t.label}</span>
                </button>
              );
            })}
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void loadAll({ silent: false })}
            loading={loading}
            icon={<RefreshCw className="h-3.5 w-3.5" />}
          >
            Refresh
          </Button>
        </div>
      </div>

      {/* Consolidated Master Homes Strip (No Duplicate Controls Inside PVC Workspace) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-2.5 text-xs">
        <button
          type="button"
          onClick={() =>
            handleMasterHomeClick(
              'crm-wholesale',
              'Open Customers & CRM → Registered Wholesale Partner Shops to add or update partner shops.'
            )
          }
          className="text-left p-2.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B132B]/90 hover:border-[#0D2A6C]/50 transition-colors cursor-pointer"
        >
          <div className="font-semibold text-[#0B132B] dark:text-white flex items-center gap-1.5">
            <Building2 className="h-3.5 w-3.5 text-[#0D2A6C] dark:text-blue-400 shrink-0" />
            <span>CRM → Partner Shops ({shops.length})</span>
          </div>
          <div className="text-[11px] text-neutral-500 mt-0.5">
            Single register for wholesale shop details &amp; linking
          </div>
        </button>

        <button
          type="button"
          onClick={() =>
            handleMasterHomeClick(
              'master-settings-pvc',
              'Open Master Settings → PVC Slabs & Wholesale Control to manage slabs, overrides, and rate audit history.'
            )
          }
          className="text-left p-2.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B132B]/90 hover:border-[#0D2A6C]/50 transition-colors cursor-pointer"
        >
          <div className="font-semibold text-[#0B132B] dark:text-white flex items-center gap-1.5">
            <Sliders className="h-3.5 w-3.5 text-[#0D2A6C] dark:text-blue-400 shrink-0" />
            <span>Master Settings → Slabs &amp; Control</span>
          </div>
          <div className="text-[11px] text-neutral-500 mt-0.5">
            Individual/wholesale slabs &amp; approval rate rules
          </div>
        </button>

        <button
          type="button"
          onClick={() =>
            handleMasterHomeClick(
              'main-ledger',
              'Open Financial Ledger — all PVC payments, discounts, and dues sync automatically into Account 4002 (PVC Card Printing Income).'
            )
          }
          className="text-left p-2.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B132B]/90 hover:border-[#0D2A6C]/50 transition-colors cursor-pointer"
        >
          <div className="font-semibold text-[#0B132B] dark:text-white flex items-center gap-1.5">
            <BookOpen className="h-3.5 w-3.5 text-emerald-700 dark:text-emerald-400 shrink-0" />
            <span>Main Ledger (A/C 4002)</span>
          </div>
          <div className="text-[11px] text-neutral-500 mt-0.5">
            Direct GL sync for PVC payments, discounts &amp; dues
          </div>
        </button>

        <button
          type="button"
          onClick={() =>
            handleMasterHomeClick(
              'main-reports',
              'Open Main Reports → CSC_RPT_16 (Individual PVC Card Report) & CSC_RPT_17 (Wholesale PVC Card Report).'
            )
          }
          className="text-left p-2.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B132B]/90 hover:border-[#0D2A6C]/50 transition-colors cursor-pointer"
        >
          <div className="font-semibold text-[#0B132B] dark:text-white flex items-center gap-1.5">
            <BarChart3 className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400 shrink-0" />
            <span>Main Reports (CSC_RPT_16/17)</span>
          </div>
          <div className="text-[11px] text-neutral-500 mt-0.5">
            Individual &amp; wholesale PVC printing analytics
          </div>
        </button>
      </div>

      {/* TAB 1: ORDERS DESK (Application-Linked Production Queue) */}
      {tab === 'orders' && (
        <div className="space-y-4">
          <div className="px-4 py-3 rounded-lg border border-[#0D2A6C]/25 dark:border-blue-900/60 bg-blue-50/70 dark:bg-blue-950/20 text-xs text-neutral-700 dark:text-neutral-200 flex flex-wrap items-center justify-between gap-2">
            <div>
              <strong className="text-[#0B132B] dark:text-white">
                New PVC Card orders are created via Customers → Add Service
              </strong>{' '}
              with automatic slab and approved CRM wholesale shop pricing. Manage delivery status, mirrored receipts, and A4 invoices below.
            </div>
            <span className="font-mono text-[11px] text-[#0D2A6C] dark:text-blue-300">
              Sequential IDs: PVC-&lt;YYYY&gt;-&lt;6-digit&gt;
            </span>
          </div>

          <div className="bg-white dark:bg-[#0B132B]/90 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-[#0B132B] dark:text-white">
                  Recent PVC Card Orders ({filteredOrders.length})
                </h3>
                <span className="text-[11px] font-mono text-neutral-500">
                  A4 Invoice / Receipt available on every order · Auto-synced to Main Ledger A/C 4002
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search className="h-3.5 w-3.5 text-neutral-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="search"
                    value={ordersSearch}
                    onChange={(e) => setOrdersSearch(e.target.value)}
                    placeholder="Order ID, name, mobile..."
                    className="h-8 pl-7 pr-2.5 text-xs bg-[#F4F6FA] dark:bg-[#070D1F] border border-slate-200 dark:border-neutral-700 rounded"
                  />
                </div>
                <select
                  value={ordersFilterMode}
                  onChange={(e) =>
                    setOrdersFilterMode(e.target.value as 'ALL' | 'INDIVIDUAL' | 'WHOLESALE')
                  }
                  className="h-8 px-2 text-xs bg-[#F4F6FA] dark:bg-[#070D1F] border border-slate-200 dark:border-neutral-700 rounded"
                >
                  <option value="ALL">All Modes</option>
                  <option value="INDIVIDUAL">INDIVIDUAL</option>
                  <option value="WHOLESALE">WHOLESALE</option>
                </select>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="bg-[#F4F6FA] dark:bg-[#070D1F] border-b border-slate-200 dark:border-slate-800 text-neutral-500">
                  <tr>
                    <th className="px-3 py-2.5">Order / Invoice / Party</th>
                    <th className="px-3 py-2.5">Mode &amp; Cards</th>
                    <th className="px-3 py-2.5 text-right">Total</th>
                    <th className="px-3 py-2.5 text-right">Due</th>
                    <th className="px-3 py-2.5">Delivery</th>
                    <th className="px-3 py-2.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800">
                  {pagedOrders.map((o) => {
                    const isAppLinked = Boolean(o.parentApplicationId || o.parentApplicationNo);
                    const resolvedInvoiceNo = o.invoiceNo || `INV-${o.orderId}`;
                    return (
                      <tr key={o.orderId}>
                        <td className="px-3 py-2.5">
                          <div className="font-mono font-semibold text-[#0B132B] dark:text-white">
                            {o.orderId}
                          </div>
                          <div className="text-[11px] font-mono text-neutral-500">
                            {resolvedInvoiceNo}
                            {isAppLinked
                              ? ` · Parent App ${o.parentApplicationNo || o.parentApplicationId}`
                              : ' · Legacy standalone'}
                          </div>
                          <div className="text-neutral-700 dark:text-neutral-300">
                            {o.shopName ? `${o.shopName} (${o.customerName})` : o.customerName}
                          </div>
                          <div className="text-[11px] font-mono text-neutral-500">
                            {formatIndianMobile(o.mobile)}
                            {o.pinCode ? ` · PIN ${o.pinCode}` : ''}
                          </div>
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="font-mono text-[11px] font-semibold">
                            {o.orderMode}
                            {o.appliedRateType === 'SHOP_CUSTOM_RATE' ? ' · CUSTOM' : ''}
                          </div>
                          <div className="text-neutral-500">
                            {o.totalCards} cards · {o.items.map((it) => it.cardTypeName).join(', ')}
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
                          <span
                            className={
                              o.remainingDue > 0
                                ? 'text-amber-700 dark:text-amber-400'
                                : 'text-emerald-700 dark:text-emerald-400'
                            }
                          >
                            {formatINR(o.remainingDue)}
                          </span>
                        </td>
                        <td className="px-3 py-2.5">
                          <select
                            aria-label={`Delivery status for ${o.orderId}`}
                            value={o.deliveryStatus}
                            onChange={async (e) => {
                              const nextDelivery = e.target.value as PvcOrder['deliveryStatus'];
                              try {
                                let updatedOrder: PvcOrder;
                                try {
                                  const res = await cscApi.updatePvcDelivery(o.orderId, nextDelivery);
                                  updatedOrder = res.data;
                                } catch (apiErr) {
                                  const apiMsg =
                                    apiErr instanceof Error ? apiErr.message.toLowerCase() : '';
                                  if (!apiMsg.includes('not found') && !apiMsg.includes('404')) {
                                    throw apiErr;
                                  }
                                  updatedOrder = {
                                    ...o,
                                    deliveryStatus: nextDelivery,
                                    updatedAt: new Date().toISOString(),
                                  };
                                }
                                const savedOrder = await savePvcOrderToFirestore(updatedOrder);
                                setCloudOrders((prev) => [
                                  savedOrder,
                                  ...prev.filter((item) => item.orderId !== savedOrder.orderId),
                                ]);
                                onShowToast(
                                  'success',
                                  'Delivery Status Saved',
                                  `${savedOrder.orderId} → ${nextDelivery}`
                                );
                                void loadAll({ silent: true });
                              } catch (err) {
                                onShowToast(
                                  'error',
                                  'Update Failed',
                                  extractFriendlyErrorMessage(err)
                                );
                              }
                            }}
                            className="h-7 px-1.5 text-[11px] bg-white dark:bg-[#070D1F] border border-slate-200 dark:border-neutral-700 rounded"
                          >
                            {(
                              [
                                'Pending',
                                'Printing',
                                'Ready for Delivery',
                                'Delivered',
                                'Cancelled',
                              ] as const
                            ).map((st) => (
                              <option key={st} value={st}>
                                {st}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="px-3 py-2.5 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            {isAppLinked
                              ? o.remainingDue > 0 && (
                                  <span
                                    className="text-[10px] font-mono text-neutral-500 px-1.5 py-0.5 rounded bg-neutral-100 dark:bg-neutral-800"
                                    title="Payments for this order must be collected via Parent Application"
                                  >
                                    Collect via App
                                  </span>
                                )
                              : o.remainingDue > 0 && (
                                  <Button
                                    variant="primary"
                                    size="sm"
                                    icon={<Wallet className="h-3 w-3" />}
                                    onClick={() => {
                                      setPayOrder(o);
                                      setPayAmount(String(o.remainingDue));
                                    }}
                                  >
                                    Collect
                                  </Button>
                                )}
                            <Button
                              variant="outline"
                              size="sm"
                              icon={<Printer className="h-3 w-3" />}
                              onClick={() => void handleOpenOrderInvoice(o)}
                            >
                              {o.payments.length > 0 ? 'Receipt' : 'A4 Invoice'}
                            </Button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                  {filteredOrders.length === 0 && (
                    <tr>
                      <td colSpan={6} className="px-4 py-8 text-center text-neutral-500">
                        No matching PVC card printing orders found. Create orders from Customers → Add Service.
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
        </div>
      )}

      {/* TAB 2: CARD TYPES (Aligned with Master Catalog) */}
      {tab === 'cards' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {isAdmin && (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!newCardName.trim()) return;
                setSavingCardType(true);
                try {
                  await cscApi.createPvcCardType({
                    name: newCardName.trim(),
                    description: newCardDesc.trim(),
                  });
                  onShowToast('success', 'Card Type Added to Catalog');
                  setNewCardName('');
                  setNewCardDesc('');
                  await loadAll({ silent: true });
                } catch (err) {
                  onShowToast('error', 'Failed', err instanceof Error ? err.message : undefined);
                } finally {
                  setSavingCardType(false);
                }
              }}
              className="lg:col-span-4 bg-white dark:bg-[#0B132B]/90 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3 text-xs"
            >
              <h3 className="text-sm font-semibold">Add Custom PVC Card Type</h3>
              <p className="text-[11px] text-neutral-500">
                Aligned with Master Catalog &amp; sequential order IDs (PVC-&lt;YYYY&gt;-&lt;6-digit&gt;).
              </p>
              <input
                type="text"
                required
                value={newCardName}
                onChange={(e) => setNewCardName(e.target.value)}
                placeholder="Card type name..."
                className="w-full h-9 px-2.5 bg-white dark:bg-[#070D1F] border border-slate-200 dark:border-neutral-700 rounded"
              />
              <input
                type="text"
                value={newCardDesc}
                onChange={(e) => setNewCardDesc(e.target.value)}
                placeholder="Description..."
                className="w-full h-9 px-2.5 bg-white dark:bg-[#070D1F] border border-slate-200 dark:border-neutral-700 rounded"
              />
              <Button type="submit" variant="primary" size="sm" loading={savingCardType} className="w-full">
                Add Card Type
              </Button>
            </form>
          )}
          <div
            className={`${
              isAdmin ? 'lg:col-span-8' : 'lg:col-span-12'
            } bg-white dark:bg-[#0B132B]/90 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden`}
          >
            <table className="w-full text-left text-xs">
              <thead className="bg-[#F4F6FA] dark:bg-[#070D1F] border-b border-slate-200 dark:border-slate-800 text-neutral-500">
                <tr>
                  <th className="px-4 py-2.5">Code</th>
                  <th className="px-4 py-2.5">Card Name</th>
                  <th className="px-4 py-2.5">Description</th>
                  <th className="px-4 py-2.5 text-right">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800">
                {cardTypes.map((ct) => (
                  <tr key={ct.id}>
                    <td className="px-4 py-2.5 font-mono text-neutral-500">{ct.code}</td>
                    <td className="px-4 py-2.5 font-medium text-[#0B132B] dark:text-white">
                      {ct.name}
                    </td>
                    <td className="px-4 py-2.5 text-neutral-500">{ct.description}</td>
                    <td className="px-4 py-2.5 text-right font-mono">
                      {ct.active ? 'ACTIVE' : 'INACTIVE'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Legacy Standalone PVC Payment Collection Modal */}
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
          <p className="text-[11px] text-neutral-500">
            This collection posts directly to Main Ledger (Account 4002 — PVC Card Printing Income).
          </p>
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
