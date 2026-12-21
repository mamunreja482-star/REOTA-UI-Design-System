import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Building2, CheckCircle2, Edit3, Plus, RefreshCw, Search } from 'lucide-react';
import { PvcOrder, PvcRateHistoryEntry, WholesaleShop } from '../../../shared/cscTypes';
import { Button } from '../Button';
import { Modal } from '../Modal';
import { MobileNumberInput } from '../MobileNumberInput';
import { UserProfile } from '../../modules/types';
import { WholesaleShopProfilePayload, cscApi } from '../../services/cscApi';
import {
  savePvcRateHistoryToFirestore,
  saveWholesaleShopToFirestore,
  subscribeWholesaleShopsFromFirestore,
} from '../../services/cscFirestore';
import { useCloudSync } from '../../services/cloudSync';
import { extractFriendlyErrorMessage } from '../../services/firebase';
import { formatDateIST, formatIndianMobile, formatINR } from '../../services/formatters';

export interface WholesaleShopsPanelProps {
  currentUser: UserProfile;
  onShowToast: (type: 'success' | 'error' | 'info', title: string, description?: string) => void;
  /** Optional selection mode when embedded inside the CRM customer registration flow. */
  selectedShopId?: string;
  onSelectShop?: (shop: WholesaleShop) => void;
  /** Optional callback whenever the registered wholesale shops list refreshes/updates. */
  onShopsChange?: (shops: WholesaleShop[]) => void;
  /** Optional orders cache to compute offline fallback shop profile metrics. */
  ordersFallback?: PvcOrder[];
  /** Compact padding for embedding inside modals/drawers. */
  compact?: boolean;
  /** Optional title override. */
  title?: string;
}

export function isWholesaleShopComplete(shop: WholesaleShop | null | undefined): boolean {
  if (!shop) return false;
  const mobileDigits = String(shop.mobile || '').replace(/\D/g, '');
  return Boolean(
    shop.id &&
      shop.shopName?.trim() &&
      shop.ownerName?.trim() &&
      mobileDigits.length >= 10 &&
      shop.address?.trim()
  );
}

export const WholesaleShopsPanel: React.FC<WholesaleShopsPanelProps> = ({
  currentUser,
  onShowToast,
  selectedShopId,
  onSelectShop,
  onShopsChange,
  ordersFallback = [],
  compact = false,
  title = 'Registered Wholesale Partner Shops',
}) => {
  const isAdmin = currentUser.role === 'ADMIN';
  const cloudSync = useCloudSync();
  const onShowToastRef = useRef(onShowToast);
  onShowToastRef.current = onShowToast;
  const onShopsChangeRef = useRef(onShopsChange);
  onShopsChangeRef.current = onShopsChange;

  const [baseShops, setBaseShops] = useState<WholesaleShop[]>([]);
  const [cloudShops, setCloudShops] = useState<WholesaleShop[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');

  // Add / Edit Shop Modal state
  const [shopModalOpen, setShopModalOpen] = useState(false);
  const [editingShop, setEditingShop] = useState<WholesaleShop | null>(null);
  const [shopName, setShopName] = useState('');
  const [shopOwner, setShopOwner] = useState('');
  const [shopMobile, setShopMobile] = useState('');
  const [shopWhatsapp, setShopWhatsapp] = useState('');
  const [shopAltMobile, setShopAltMobile] = useState('');
  const [shopAddress, setShopAddress] = useState('');
  const [shopCountry, setShopCountry] = useState('India');
  const [shopPinCode, setShopPinCode] = useState('');
  const [shopGstNumber, setShopGstNumber] = useState('');
  const [shopRegDate, setShopRegDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [shopCustomRate, setShopCustomRate] = useState('');
  const [shopApprovalStatus, setShopApprovalStatus] = useState<
    NonNullable<WholesaleShop['approvalStatus']>
  >('Approved');
  const [shopRemarks, setShopRemarks] = useState('');
  const [savingShop, setSavingShop] = useState(false);
  const [shopError, setShopError] = useState<string | null>(null);

  // Shop Profile Drilldown Modal
  const [shopProfile, setShopProfile] = useState<WholesaleShopProfilePayload | null>(null);

  const shops = useMemo(() => {
    const map = new Map<string, WholesaleShop>();
    for (const s of baseShops) map.set(s.id, s);
    for (const s of cloudShops) map.set(s.id, s);
    return Array.from(map.values()).sort((a, b) =>
      String(a.shopCode || a.shopName || '').localeCompare(String(b.shopCode || b.shopName || ''))
    );
  }, [baseShops, cloudShops]);

  useEffect(() => {
    onShopsChangeRef.current?.(shops);
  }, [shops]);

  const filteredShops = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return shops;
    return shops.filter((sh) =>
      [
        sh.shopCode,
        sh.shopName,
        sh.ownerName,
        sh.mobile,
        sh.whatsapp,
        sh.address,
        sh.pinCode,
        sh.gstNumber,
        sh.approvalStatus,
      ]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q))
    );
  }, [shops, searchQuery]);

  const loadShops = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await cscApi.getWholesaleShops();
      setBaseShops(res.data || []);
    } catch (err) {
      if (!silent) {
        onShowToastRef.current(
          'error',
          'Failed to load Wholesale Shops',
          extractFriendlyErrorMessage(err)
        );
      }
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadShops(false);
  }, [loadShops]);

  const activeSessionUid =
    cloudSync.sessionUserId || currentUser.firebaseUid || currentUser.userId || null;

  useEffect(() => {
    if (!activeSessionUid) return;
    const unsub = subscribeWholesaleShopsFromFirestore((items) => setCloudShops(items));
    return () => unsub();
  }, [activeSessionUid]);

  useEffect(() => {
    const onChanged = () => {
      void loadShops(true);
    };
    window.addEventListener('mun:wholesale-shops-changed', onChanged);
    return () => window.removeEventListener('mun:wholesale-shops-changed', onChanged);
  }, [loadShops]);

  const openShopModal = (shopToEdit?: WholesaleShop) => {
    setShopError(null);
    if (shopToEdit) {
      setEditingShop(shopToEdit);
      setShopName(shopToEdit.shopName);
      setShopOwner(shopToEdit.ownerName);
      setShopMobile(shopToEdit.mobile);
      setShopWhatsapp(shopToEdit.whatsapp || shopToEdit.mobile);
      setShopAltMobile(shopToEdit.altMobile || '');
      setShopAddress(shopToEdit.address);
      setShopCountry(shopToEdit.country || 'India');
      setShopPinCode(shopToEdit.pinCode || '');
      setShopGstNumber(shopToEdit.gstNumber || '');
      setShopRegDate(shopToEdit.registrationDate || new Date().toISOString().slice(0, 10));
      setShopCustomRate(
        shopToEdit.customRatePerCard !== null && shopToEdit.customRatePerCard !== undefined
          ? String(shopToEdit.customRatePerCard)
          : ''
      );
      setShopApprovalStatus(shopToEdit.approvalStatus || 'Approved');
      setShopRemarks(shopToEdit.remarks || '');
    } else {
      setEditingShop(null);
      setShopName('');
      setShopOwner('');
      setShopMobile('');
      setShopWhatsapp('');
      setShopAltMobile('');
      setShopAddress('');
      setShopCountry('India');
      setShopPinCode('');
      setShopGstNumber('');
      setShopRegDate(new Date().toISOString().slice(0, 10));
      setShopCustomRate('');
      setShopApprovalStatus('Approved');
      setShopRemarks('');
    }
    setShopModalOpen(true);
  };

  const handleSaveShop = async (e: React.FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setShopError(null);
    const mobileDigits = shopMobile.replace(/\D/g, '');
    if (!shopName.trim() || !shopOwner.trim() || mobileDigits.length < 10) {
      setShopError('Shop Name, Owner Name, and valid 10-digit Mobile are required.');
      return;
    }
    if (!shopAddress.trim()) {
      setShopError('Full Shop Address is required for wholesale partner registration.');
      return;
    }
    if (shopPinCode.trim() && !/^\d{6}$/.test(shopPinCode.trim())) {
      setShopError('PIN Code must be 6 digits.');
      return;
    }
    const cleanGst = shopGstNumber.trim().toUpperCase();
    if (cleanGst && cleanGst.length !== 15) {
      setShopError('GSTIN must be 15 characters when provided.');
      return;
    }
    const parsedCustomRate = shopCustomRate.trim() === '' ? null : Number(shopCustomRate);
    if (
      parsedCustomRate !== null &&
      (!Number.isFinite(parsedCustomRate) || parsedCustomRate < 0)
    ) {
      setShopError('Custom Rate Per Card must be 0 or greater.');
      return;
    }

    setSavingShop(true);
    try {
      let savedShopPayload: WholesaleShop;
      if (editingShop) {
        try {
          const res = await cscApi.updateWholesaleShop(editingShop.id, {
            shopName: shopName.trim(),
            ownerName: shopOwner.trim(),
            mobile: shopMobile.trim(),
            whatsapp: shopWhatsapp.trim() || shopMobile.trim(),
            altMobile: shopAltMobile.trim(),
            address: shopAddress.trim(),
            country: shopCountry.trim() || 'India',
            pinCode: shopPinCode.trim() || undefined,
            gstNumber: cleanGst || undefined,
            registrationDate: shopRegDate,
            remarks: shopRemarks.trim(),
            ...(isAdmin
              ? {
                  customRatePerCard: parsedCustomRate,
                  approvalStatus: shopApprovalStatus,
                  reason: 'Updated via CRM Wholesale Partner Shops register',
                }
              : {}),
          });
          savedShopPayload = res.data;
        } catch (apiErr) {
          const msg = apiErr instanceof Error ? apiErr.message.toLowerCase() : '';
          if (!msg.includes('not found') && !msg.includes('404')) throw apiErr;
          savedShopPayload = {
            ...editingShop,
            shopName: shopName.trim(),
            ownerName: shopOwner.trim(),
            mobile: shopMobile.trim(),
            whatsapp: shopWhatsapp.trim() || shopMobile.trim(),
            altMobile: shopAltMobile.trim(),
            address: shopAddress.trim(),
            country: shopCountry.trim() || 'India',
            pinCode: shopPinCode.trim() || undefined,
            gstNumber: cleanGst || undefined,
            registrationDate: shopRegDate,
            remarks: shopRemarks.trim(),
            customRatePerCard: isAdmin ? parsedCustomRate : editingShop.customRatePerCard,
            approvalStatus: isAdmin ? shopApprovalStatus : editingShop.approvalStatus,
          };
        }
      } else {
        const res = await cscApi.createWholesaleShop({
          shopName: shopName.trim(),
          ownerName: shopOwner.trim(),
          mobile: shopMobile.trim(),
          whatsapp: shopWhatsapp.trim() || shopMobile.trim(),
          altMobile: shopAltMobile.trim(),
          address: shopAddress.trim(),
          country: shopCountry.trim() || 'India',
          pinCode: shopPinCode.trim() || undefined,
          gstNumber: cleanGst || undefined,
          registrationDate: shopRegDate,
          customRatePerCard: isAdmin ? parsedCustomRate : null,
          approvalStatus: isAdmin ? shopApprovalStatus : 'Approved',
          remarks: shopRemarks.trim(),
        });
        savedShopPayload = res.data;
      }

      const savedShop = await saveWholesaleShopToFirestore(savedShopPayload);
      setCloudShops((prev) => [...prev.filter((s) => s.id !== savedShop.id), savedShop]);
      if (isAdmin && editingShop && editingShop.customRatePerCard !== parsedCustomRate) {
        const histEntry: PvcRateHistoryEntry = {
          id: `PVCRH-${Date.now().toString(36).toUpperCase()}`,
          targetType: 'SHOP_CUSTOM_RATE',
          targetId: savedShop.id,
          label: `${savedShop.shopName} (${savedShop.shopCode})`,
          oldRate: editingShop.customRatePerCard ?? null,
          newRate: parsedCustomRate,
          reason: 'Wholesale Shop Rate Updated from CRM',
          adminId: currentUser.userId,
          changedAt: new Date().toISOString(),
        };
        await savePvcRateHistoryToFirestore(histEntry);
      }

      window.dispatchEvent(new CustomEvent('mun:wholesale-shops-changed', { detail: savedShop }));
      onShowToast(
        'success',
        editingShop ? 'Wholesale Shop Updated & Synced' : 'Wholesale Shop Registered & Synced',
        `${savedShop.shopName} (${savedShop.shopCode})`
      );
      if (!editingShop && onSelectShop) {
        onSelectShop(savedShop);
      }
      setShopModalOpen(false);
      setEditingShop(null);
      void loadShops(true);
    } catch (err) {
      const msg = extractFriendlyErrorMessage(err, 'Unable to save wholesale shop.');
      setShopError(msg);
      onShowToast('error', 'Shop Save Error', msg);
    } finally {
      setSavingShop(false);
    }
  };

  const handleInspectShop = async (id: string) => {
    try {
      const res = await cscApi.getWholesaleShopProfile(id);
      const raw = res.data as WholesaleShopProfilePayload & {
        totalOrders?: number;
        totalCardsPrinted?: number;
        totalAmount?: number;
        totalPaid?: number;
        pendingDue?: number;
      };
      setShopProfile(
        raw.metrics
          ? raw
          : {
              shop: raw.shop,
              metrics: {
                totalOrders: raw.totalOrders ?? 0,
                totalCardsPrinted: raw.totalCardsPrinted ?? 0,
                totalBilled: raw.totalAmount ?? 0,
                totalPaid: raw.totalPaid ?? 0,
                pendingDue: raw.pendingDue ?? 0,
              },
              orders: raw.orders || [],
            }
      );
    } catch (err) {
      const shop = shops.find((s) => s.id === id);
      if (shop) {
        const shopOrders = ordersFallback.filter((o) => o.shopId === id);
        setShopProfile({
          shop,
          metrics: {
            totalOrders: shopOrders.length,
            totalCardsPrinted: shopOrders.reduce((s, o) => s + o.totalCards, 0),
            totalBilled: shopOrders.reduce((s, o) => s + o.grandTotal, 0),
            totalPaid: shopOrders.reduce((s, o) => s + o.totalPaid, 0),
            pendingDue: shopOrders.reduce((s, o) => s + o.remainingDue, 0),
          },
          orders: shopOrders,
        });
        return;
      }
      onShowToast('error', 'Failed to load Shop Profile', extractFriendlyErrorMessage(err));
    }
  };

  return (
    <div className="bg-white dark:bg-[#0B132B]/90 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
      <div
        className={`${
          compact ? 'px-3 py-2.5' : 'px-4 py-3'
        } border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2`}
      >
        <div className="min-w-0">
          <h3 className="text-sm font-semibold flex items-center gap-2 text-[#0B132B] dark:text-white">
            <Building2 className="h-4 w-4 text-[#0D2A6C] dark:text-blue-400 shrink-0" />
            <span>
              {title} ({shops.length})
            </span>
          </h3>
          {!compact && (
            <p className="text-[11px] text-neutral-500 mt-0.5">
              Single source of truth for wholesale partner shops used by PVC Card Printing and Master Settings.
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="h-3.5 w-3.5 text-neutral-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search shop, code, mobile, GST..."
              className="h-8 pl-7 pr-2.5 text-xs bg-[#F4F6FA] dark:bg-[#070D1F] border border-slate-200 dark:border-neutral-700 rounded min-w-[180px]"
            />
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            loading={loading}
            icon={<RefreshCw className="h-3.5 w-3.5" />}
            onClick={() => void loadShops(false)}
          >
            Refresh
          </Button>
          <Button
            type="button"
            variant="primary"
            size="sm"
            icon={<Plus className="h-3.5 w-3.5" />}
            onClick={() => openShopModal()}
          >
            Add Wholesale Shop
          </Button>
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="bg-[#F4F6FA] dark:bg-[#070D1F] border-b border-slate-200 dark:border-slate-800 text-neutral-500">
            <tr>
              <th className="px-4 py-2.5 whitespace-nowrap">Code / Shop</th>
              <th className="px-4 py-2.5 whitespace-nowrap">Owner &amp; Contacts</th>
              <th className="px-4 py-2.5 whitespace-nowrap">Address / PIN / GST</th>
              <th className="px-4 py-2.5 whitespace-nowrap">Rate &amp; Approval</th>
              <th className="px-4 py-2.5 text-right whitespace-nowrap">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800">
            {filteredShops.map((sh) => {
              const isSelected = Boolean(selectedShopId && selectedShopId === sh.id);
              const isApproved = (sh.approvalStatus || 'Approved') === 'Approved';
              return (
                <tr
                  key={sh.id}
                  className={isSelected ? 'bg-blue-50/70 dark:bg-blue-950/30' : undefined}
                >
                  <td className="px-4 py-2.5 min-w-[160px]">
                    <div className="font-mono text-[11px] text-neutral-500">
                      {sh.shopCode} · Reg {sh.registrationDate || '—'}
                    </div>
                    <div className="font-semibold text-[#0B132B] dark:text-white flex items-center gap-1.5">
                      <span>{sh.shopName}</span>
                      {isSelected && (
                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                      )}
                    </div>
                  </td>
                  <td className="px-4 py-2.5 min-w-[170px]">
                    <div>{sh.ownerName}</div>
                    <div className="font-mono text-[11px] text-neutral-500">
                      M: {formatIndianMobile(sh.mobile)}
                      {sh.whatsapp ? ` · WA: ${formatIndianMobile(sh.whatsapp)}` : ''}
                    </div>
                    {sh.altMobile && (
                      <div className="font-mono text-[11px] text-neutral-500">
                        Alt: {formatIndianMobile(sh.altMobile)}
                      </div>
                    )}
                  </td>
                  <td className="px-4 py-2.5 text-neutral-600 dark:text-neutral-300 min-w-[200px]">
                    <div>
                      {sh.address}
                      {sh.country ? `, ${sh.country}` : ', India'}
                    </div>
                    <div className="font-mono text-[11px] text-neutral-500">
                      {sh.pinCode ? `PIN: ${sh.pinCode}` : 'No PIN'}
                      {sh.gstNumber ? ` · GST: ${sh.gstNumber}` : ''}
                    </div>
                  </td>
                  <td className="px-4 py-2.5 whitespace-nowrap">
                    <div className="font-mono font-semibold">
                      {sh.customRatePerCard !== null && sh.customRatePerCard !== undefined
                        ? `${formatINR(sh.customRatePerCard)} / card`
                        : 'Wholesale Slab'}
                    </div>
                    <div
                      className={`text-[11px] font-mono ${
                        isApproved
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-amber-700 dark:text-amber-400'
                      }`}
                    >
                      {sh.approvalStatus || 'Approved'}
                    </div>
                  </td>
                  <td className="px-4 py-2.5 text-right whitespace-nowrap">
                    <div className="inline-flex items-center gap-1.5">
                      {onSelectShop && (
                        <Button
                          type="button"
                          variant={isSelected ? 'primary' : 'secondary'}
                          size="sm"
                          onClick={() => onSelectShop(sh)}
                        >
                          {isSelected ? 'Linked' : 'Link Shop'}
                        </Button>
                      )}
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        icon={<Edit3 className="h-3 w-3" />}
                        onClick={() => openShopModal(sh)}
                      >
                        Edit
                      </Button>
                      {!compact && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => void handleInspectShop(sh.id)}
                        >
                          Profile
                        </Button>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
            {!loading && filteredShops.length === 0 && (
              <tr>
                <td colSpan={5} className="px-4 py-8 text-center text-neutral-500">
                  {shops.length === 0
                    ? 'No wholesale partner shops registered yet. Click "Add Wholesale Shop" to register one.'
                    : 'No wholesale shops match your search.'}
                </td>
              </tr>
            )}
            {loading && shops.length === 0 && (
              <tr>
                <td colSpan={5} className="px-4 py-8 text-center text-neutral-500">
                  Loading registered wholesale partner shops...
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Add / Edit Wholesale Shop Modal */}
      <Modal
        isOpen={shopModalOpen}
        onClose={() => {
          setShopError(null);
          setEditingShop(null);
          setShopModalOpen(false);
        }}
        title={
          editingShop ? `Edit Wholesale Shop — ${editingShop.shopCode}` : 'Add Wholesale Shop'
        }
      >
        <form onSubmit={handleSaveShop} className="space-y-3 text-xs" noValidate>
          {shopError && (
            <div
              role="alert"
              className="px-3 py-2 rounded border border-[#E61C24]/25 dark:border-red-900 bg-[#E61C24]/5 dark:bg-red-950/40 text-[#E61C24] dark:text-red-300"
            >
              {shopError}
            </div>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="min-w-0">
              <label className="block font-medium mb-1">Shop Name *</label>
              <input
                type="text"
                required
                value={shopName}
                onChange={(e) => setShopName(e.target.value)}
                placeholder="Shop Name *"
                className="w-full h-9 px-2.5 bg-white dark:bg-[#070D1F] border border-slate-200 dark:border-neutral-700 rounded"
              />
            </div>
            <div className="min-w-0">
              <label className="block font-medium mb-1">Owner Name *</label>
              <input
                type="text"
                required
                value={shopOwner}
                onChange={(e) => setShopOwner(e.target.value)}
                placeholder="Owner Name *"
                className="w-full h-9 px-2.5 bg-white dark:bg-[#070D1F] border border-slate-200 dark:border-neutral-700 rounded"
              />
            </div>
            <div className="min-w-0">
              <label className="block font-medium mb-1">Shop Mobile (+91) *</label>
              <MobileNumberInput
                required
                value={shopMobile}
                onChange={setShopMobile}
                aria-label="Wholesale shop mobile number"
              />
            </div>
            <div className="min-w-0">
              <label className="block font-medium mb-1">WhatsApp (+91)</label>
              <MobileNumberInput
                value={shopWhatsapp}
                onChange={setShopWhatsapp}
                aria-label="Wholesale shop WhatsApp number"
              />
            </div>
            <div className="min-w-0">
              <label className="block font-medium mb-1">Alternate Mobile (Optional)</label>
              <MobileNumberInput
                value={shopAltMobile}
                onChange={setShopAltMobile}
                aria-label="Wholesale shop alternate mobile number"
              />
            </div>
            <div className="min-w-0">
              <label className="block font-medium mb-1">Registration Date</label>
              <input
                type="date"
                value={shopRegDate}
                onChange={(e) => setShopRegDate(e.target.value)}
                className="w-full h-9 px-2.5 bg-white dark:bg-[#070D1F] border border-slate-200 dark:border-neutral-700 rounded"
              />
            </div>
          </div>

          <div>
            <label className="block font-medium mb-1">Full Shop Address *</label>
            <input
              type="text"
              required
              value={shopAddress}
              onChange={(e) => setShopAddress(e.target.value)}
              placeholder="Village / Street / District"
              className="w-full h-9 px-2.5 bg-white dark:bg-[#070D1F] border border-slate-200 dark:border-neutral-700 rounded"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="min-w-0">
              <label className="block font-medium mb-1">Country</label>
              <input
                type="text"
                value={shopCountry}
                onChange={(e) => setShopCountry(e.target.value)}
                placeholder="India"
                className="w-full h-9 px-2.5 bg-white dark:bg-[#070D1F] border border-slate-200 dark:border-neutral-700 rounded"
              />
            </div>
            <div className="min-w-0">
              <label className="block font-medium mb-1">PIN Code (6 digits)</label>
              <input
                type="text"
                maxLength={6}
                value={shopPinCode}
                onChange={(e) => setShopPinCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="e.g. 742101"
                className="w-full h-9 px-2.5 font-mono bg-white dark:bg-[#070D1F] border border-slate-200 dark:border-neutral-700 rounded"
              />
            </div>
            <div className="min-w-0">
              <label className="block font-medium mb-1">GSTIN (Optional)</label>
              <input
                type="text"
                maxLength={15}
                value={shopGstNumber}
                onChange={(e) => setShopGstNumber(e.target.value.toUpperCase())}
                placeholder="15-char GSTIN"
                className="w-full h-9 px-2.5 font-mono uppercase bg-white dark:bg-[#070D1F] border border-slate-200 dark:border-neutral-700 rounded"
              />
            </div>
          </div>

          {isAdmin && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-2.5 rounded bg-[#F4F6FA] dark:bg-[#070D1F] border border-slate-200 dark:border-slate-800">
              <div className="min-w-0">
                <label className="block font-medium mb-1">Custom Rate / Card (₹) — Admin</label>
                <input
                  type="number"
                  min="0"
                  step="0.5"
                  value={shopCustomRate}
                  onChange={(e) => setShopCustomRate(e.target.value)}
                  placeholder="Blank = Use Wholesale Slabs"
                  className="w-full h-9 px-2.5 font-mono bg-white dark:bg-[#0B132B]/90 border border-slate-200 dark:border-neutral-700 rounded"
                />
              </div>
              <div className="min-w-0">
                <label className="block font-medium mb-1">Approval Status — Admin</label>
                <select
                  value={shopApprovalStatus}
                  onChange={(e) =>
                    setShopApprovalStatus(
                      e.target.value as NonNullable<WholesaleShop['approvalStatus']>
                    )
                  }
                  className="w-full h-9 px-2 bg-white dark:bg-[#0B132B]/90 border border-slate-200 dark:border-neutral-700 rounded"
                >
                  <option value="Approved">Approved</option>
                  <option value="Pending">Pending</option>
                  <option value="Rejected">Rejected</option>
                  <option value="Suspended">Suspended</option>
                </select>
              </div>
            </div>
          )}

          <input
            type="text"
            value={shopRemarks}
            onChange={(e) => setShopRemarks(e.target.value)}
            placeholder="Remarks (optional)"
            className="w-full h-9 px-2.5 bg-white dark:bg-[#070D1F] border border-slate-200 dark:border-neutral-700 rounded"
          />
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setShopError(null);
                setEditingShop(null);
                setShopModalOpen(false);
              }}
            >
              Cancel
            </Button>
            <Button type="submit" variant="primary" size="sm" loading={savingShop}>
              {editingShop ? 'Save Changes' : 'Register Shop'}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Shop Profile Summary Modal */}
      <Modal
        isOpen={Boolean(shopProfile)}
        onClose={() => setShopProfile(null)}
        title={`Shop Profile — ${shopProfile?.shop.shopName || ''}`}
      >
        {shopProfile && (
          <div className="space-y-4 text-xs">
            <div className="p-2.5 rounded bg-[#F4F6FA] dark:bg-[#070D1F] border border-slate-200 dark:border-slate-800 flex flex-wrap justify-between gap-2">
              <div>
                <div className="font-semibold">
                  {shopProfile.shop.shopCode} · {shopProfile.shop.ownerName}
                </div>
                <div className="text-neutral-500">
                  {shopProfile.shop.address}, {shopProfile.shop.country || 'India'}
                  {shopProfile.shop.pinCode ? ` - ${shopProfile.shop.pinCode}` : ''}
                  {shopProfile.shop.gstNumber ? ` · GST: ${shopProfile.shop.gstNumber}` : ''}
                </div>
              </div>
              <div className="font-mono text-right">
                <div>{formatIndianMobile(shopProfile.shop.mobile)}</div>
                <div className="text-[11px] text-neutral-500">
                  {shopProfile.shop.customRatePerCard !== null &&
                  shopProfile.shop.customRatePerCard !== undefined
                    ? `Custom Rate: ${formatINR(shopProfile.shop.customRatePerCard)}`
                    : 'Wholesale Slabs'}
                </div>
              </div>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
              <div className="p-2.5 rounded border border-slate-200 dark:border-slate-800">
                <div className="text-neutral-500">Orders</div>
                <div className="text-base font-bold font-mono">
                  {shopProfile.metrics.totalOrders}
                </div>
              </div>
              <div className="p-2.5 rounded border border-slate-200 dark:border-slate-800">
                <div className="text-neutral-500">Cards Printed</div>
                <div className="text-base font-bold font-mono">
                  {shopProfile.metrics.totalCardsPrinted}
                </div>
              </div>
              <div className="p-2.5 rounded border border-slate-200 dark:border-slate-800">
                <div className="text-neutral-500">Total Billed</div>
                <div className="text-base font-bold font-mono">
                  {formatINR(shopProfile.metrics.totalBilled)}
                </div>
              </div>
              <div className="p-2.5 rounded border border-slate-200 dark:border-slate-800">
                <div className="text-neutral-500">Total Paid</div>
                <div className="text-base font-bold font-mono text-emerald-700">
                  {formatINR(shopProfile.metrics.totalPaid)}
                </div>
              </div>
              <div className="p-2.5 rounded border border-slate-200 dark:border-slate-800">
                <div className="text-neutral-500">Pending Due</div>
                <div className="text-base font-bold font-mono text-amber-700">
                  {formatINR(shopProfile.metrics.pendingDue)}
                </div>
              </div>
            </div>
            <p className="text-[11px] text-neutral-500">
              All PVC payments, discounts, and dues for this partner shop sync directly into the Main Ledger (Account 4002 — PVC Card Printing Income) and Main Reports (CSC_RPT_17).
            </p>
            {shopProfile.orders.length > 0 && (
              <div className="max-h-60 overflow-y-auto border border-slate-200 dark:border-slate-800 rounded">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[#F4F6FA] dark:bg-[#070D1F] border-b border-slate-200 dark:border-slate-800">
                    <tr>
                      <th className="px-3 py-2">Order</th>
                      <th className="px-3 py-2">Date</th>
                      <th className="px-3 py-2 text-right">Cards</th>
                      <th className="px-3 py-2 text-right">Total</th>
                      <th className="px-3 py-2 text-right">Due</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800">
                    {shopProfile.orders.map((o) => (
                      <tr key={o.orderId}>
                        <td className="px-3 py-2 font-mono">{o.orderId}</td>
                        <td className="px-3 py-2 font-mono">{formatDateIST(o.orderDate)}</td>
                        <td className="px-3 py-2 text-right font-mono">{o.totalCards}</td>
                        <td className="px-3 py-2 text-right font-mono">
                          {formatINR(o.grandTotal)}
                        </td>
                        <td className="px-3 py-2 text-right font-mono">
                          {formatINR(o.remainingDue)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
};
