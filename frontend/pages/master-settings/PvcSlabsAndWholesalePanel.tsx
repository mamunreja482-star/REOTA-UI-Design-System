import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { History, IndianRupee, Layers, Lock, Plus, RefreshCw, Sliders } from 'lucide-react';
import { PvcCardType, PvcRateHistoryEntry, PvcRateSlab, WholesaleShop } from '../../../shared/cscTypes';
import { Button } from '../../components/Button';
import { UserProfile } from '../../modules/types';
import { cscApi } from '../../services/cscApi';
import {
  deletePvcSlabFromFirestore,
  savePvcRateHistoryToFirestore,
  savePvcSlabToFirestore,
  saveWholesaleShopToFirestore,
  subscribePvcRateHistoryFromFirestore,
  subscribePvcSlabsFromFirestore,
  subscribeWholesaleShopsFromFirestore,
} from '../../services/cscFirestore';
import { useCloudSync } from '../../services/cloudSync';
import { extractFriendlyErrorMessage } from '../../services/firebase';
import { formatDateTimeIST, formatIndianMobile, formatINR } from '../../services/formatters';

export interface PvcSlabsAndWholesalePanelProps {
  currentUser: UserProfile;
  isAdmin: boolean;
  initialSubTab?: 'slabs' | 'wholesale-control' | 'cards';
  onShowToast: (type: 'success' | 'error' | 'info', title: string, description?: string) => void;
}

export const PvcSlabsAndWholesalePanel: React.FC<PvcSlabsAndWholesalePanelProps> = ({
  currentUser,
  isAdmin,
  initialSubTab,
  onShowToast,
}) => {
  const canEditSlabs = isAdmin || Boolean(currentUser.permissions?.['csc.rateEdit']);
  const cloudSync = useCloudSync();
  const onShowToastRef = useRef(onShowToast);
  onShowToastRef.current = onShowToast;

  const [subTab, setSubTab] = useState<'slabs' | 'wholesale-control' | 'cards'>(
    initialSubTab || 'slabs'
  );
  useEffect(() => {
    if (initialSubTab) {
      setSubTab(initialSubTab);
    }
  }, [initialSubTab]);
  const [loading, setLoading] = useState(true);
  const [cardTypes, setCardTypes] = useState<PvcCardType[]>([]);
  const [newCardName, setNewCardName] = useState('');
  const [newCardDesc, setNewCardDesc] = useState('');
  const [savingCardType, setSavingCardType] = useState(false);

  const [baseSlabs, setBaseSlabs] = useState<PvcRateSlab[]>([]);
  const [cloudSlabs, setCloudSlabs] = useState<PvcRateSlab[]>([]);
  const [deletedSlabIds, setDeletedSlabIds] = useState<string[]>([]);

  const [baseShops, setBaseShops] = useState<WholesaleShop[]>([]);
  const [cloudShops, setCloudShops] = useState<WholesaleShop[]>([]);

  const [baseRateHistory, setBaseRateHistory] = useState<PvcRateHistoryEntry[]>([]);
  const [cloudRateHistory, setCloudRateHistory] = useState<PvcRateHistoryEntry[]>([]);

  // Slab editor form
  const [editingSlabId, setEditingSlabId] = useState<string | null>(null);
  const [slabMode, setSlabMode] = useState<'INDIVIDUAL' | 'WHOLESALE'>('INDIVIDUAL');
  const [slabMin, setSlabMin] = useState('1');
  const [slabMax, setSlabMax] = useState('50');
  const [slabRate, setSlabRate] = useState('');
  const [slabReason, setSlabReason] = useState('');
  const [savingSlab, setSavingSlab] = useState(false);

  // Per-shop wholesale rate control drafts
  const [shopRateDrafts, setShopRateDrafts] = useState<
    Record<
      string,
      { rate: string; approvalStatus: NonNullable<WholesaleShop['approvalStatus']>; reason: string }
    >
  >({});
  const [savingShopRateId, setSavingShopRateId] = useState<string | null>(null);

  const slabs = useMemo(() => {
    const map = new Map<string, PvcRateSlab>();
    for (const s of baseSlabs) map.set(s.id, s);
    for (const s of cloudSlabs) map.set(s.id, s);
    for (const delId of deletedSlabIds) map.delete(delId);
    return Array.from(map.values()).sort((a, b) => a.minQty - b.minQty);
  }, [baseSlabs, cloudSlabs, deletedSlabIds]);

  const individualSlabs = useMemo(
    () => slabs.filter((s) => s.mode === 'INDIVIDUAL' && s.active),
    [slabs]
  );
  const wholesaleSlabs = useMemo(
    () => slabs.filter((s) => s.mode === 'WHOLESALE' && s.active),
    [slabs]
  );

  // Sourced directly from the single CRM Wholesale Shops register (zero disconnected list)
  const shops = useMemo(() => {
    const map = new Map<string, WholesaleShop>();
    for (const s of baseShops) map.set(s.id, s);
    for (const s of cloudShops) map.set(s.id, s);
    return Array.from(map.values()).sort((a, b) =>
      String(a.shopCode || a.shopName || '').localeCompare(String(b.shopCode || b.shopName || ''))
    );
  }, [baseShops, cloudShops]);

  const rateHistory = useMemo(() => {
    const map = new Map<string, PvcRateHistoryEntry>();
    for (const h of baseRateHistory) map.set(h.id, h);
    for (const h of cloudRateHistory) map.set(h.id, h);
    return Array.from(map.values()).sort((a, b) =>
      String(b.changedAt || '').localeCompare(String(a.changedAt || ''))
    );
  }, [baseRateHistory, cloudRateHistory]);

  const loadAll = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const [slRes, shRes, histRes, ctRes] = await Promise.all([
        cscApi.getPvcSlabs(),
        cscApi.getWholesaleShops(),
        cscApi.getPvcRateHistory().catch(() => ({ data: [] as PvcRateHistoryEntry[] })),
        cscApi.getPvcCardTypes().catch(() => ({ data: [] as PvcCardType[] })),
      ]);
      setBaseSlabs(slRes.data || []);
      setBaseShops(shRes.data || []);
      setBaseRateHistory(histRes.data || []);
      setCardTypes(ctRes.data || []);
    } catch (err) {
      if (!silent) {
        onShowToastRef.current(
          'error',
          'Failed to load PVC settings',
          extractFriendlyErrorMessage(err)
        );
      }
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll(false);
  }, [loadAll]);

  const activeSessionUid =
    cloudSync.sessionUserId || currentUser.firebaseUid || currentUser.userId || null;

  useEffect(() => {
    if (!activeSessionUid) return;
    const unsubSlabs = subscribePvcSlabsFromFirestore((items) => setCloudSlabs(items));
    const unsubShops = subscribeWholesaleShopsFromFirestore((items) => setCloudShops(items));
    const unsubHistory = subscribePvcRateHistoryFromFirestore((items) =>
      setCloudRateHistory(items)
    );
    return () => {
      unsubSlabs();
      unsubShops();
      unsubHistory();
    };
  }, [activeSessionUid]);

  useEffect(() => {
    const onShopsChanged = () => {
      void loadAll(true);
    };
    window.addEventListener('mun:wholesale-shops-changed', onShopsChanged);
    return () => window.removeEventListener('mun:wholesale-shops-changed', onShopsChanged);
  }, [loadAll]);

  const handleSaveSlab = async (e: React.FormEvent) => {
    e.preventDefault();
    const minQty = Number(slabMin);
    const maxQty = Number(slabMax);
    const ratePerCard = Number(slabRate);
    if (!Number.isInteger(minQty) || !Number.isInteger(maxQty) || minQty < 1 || maxQty < minQty) {
      onShowToast('error', 'Invalid Range', 'Min Qty must be >= 1 and Max Qty must be >= Min Qty.');
      return;
    }
    if (!Number.isFinite(ratePerCard) || ratePerCard < 0) {
      onShowToast('error', 'Invalid Rate', 'Rate per card must be 0 or greater.');
      return;
    }
    const overlap = slabs.find(
      (s) =>
        s.id !== editingSlabId &&
        s.mode === slabMode &&
        s.active &&
        !(maxQty < s.minQty || minQty > s.maxQty)
    );
    if (overlap) {
      onShowToast(
        'error',
        'Overlapping Slab Range',
        `Range ${minQty}–${maxQty} overlaps existing ${slabMode} slab (${overlap.minQty}–${overlap.maxQty} Cards @ ₹${overlap.ratePerCard}).`
      );
      return;
    }

    setSavingSlab(true);
    try {
      const existingSlab = editingSlabId ? slabs.find((s) => s.id === editingSlabId) : undefined;
      const reason =
        slabReason.trim() ||
        (editingSlabId ? 'Slab rate/range updated in Master Settings' : 'New PVC slab configured in Master Settings');
      let savedData: PvcRateSlab;
      try {
        const res = await cscApi.savePvcSlab({
          id: editingSlabId || undefined,
          mode: slabMode,
          minQty,
          maxQty,
          ratePerCard,
          active: true,
          reason,
        });
        savedData = res.data;
      } catch (apiErr) {
        const msg = apiErr instanceof Error ? apiErr.message.toLowerCase() : '';
        if (!msg.includes('not found') && !msg.includes('404')) throw apiErr;
        savedData = {
          id:
            editingSlabId ||
            `SLAB-${slabMode === 'WHOLESALE' ? 'W' : 'I'}-${Date.now().toString(36).toUpperCase()}`,
          mode: slabMode,
          minQty,
          maxQty,
          ratePerCard,
          active: true,
          createdAt: existingSlab?.createdAt || new Date().toISOString(),
          updatedBy: currentUser.userId,
          updatedAt: new Date().toISOString(),
        };
      }

      const savedSlab = await savePvcSlabToFirestore(savedData);
      const historyEntry: PvcRateHistoryEntry = {
        id: `PVCRH-${Date.now().toString(36).toUpperCase()}`,
        targetType: slabMode === 'INDIVIDUAL' ? 'INDIVIDUAL_SLAB' : 'WHOLESALE_SLAB',
        targetId: savedSlab.id,
        label: `${slabMode} ${savedSlab.minQty}–${savedSlab.maxQty} Cards`,
        oldRate: existingSlab?.ratePerCard ?? null,
        newRate: savedSlab.ratePerCard,
        oldRange: existingSlab ? `${existingSlab.minQty}–${existingSlab.maxQty}` : undefined,
        newRange: `${savedSlab.minQty}–${savedSlab.maxQty}`,
        reason,
        adminId: currentUser.userId,
        changedAt: new Date().toISOString(),
      };
      await savePvcRateHistoryToFirestore(historyEntry);

      setDeletedSlabIds((prev) => prev.filter((id) => id !== savedSlab.id));
      setCloudSlabs((prev) => [...prev.filter((s) => s.id !== savedSlab.id), savedSlab]);
      setCloudRateHistory((prev) => [historyEntry, ...prev.filter((h) => h.id !== historyEntry.id)]);
      onShowToast(
        'success',
        editingSlabId ? `${slabMode} Slab Updated` : `${slabMode} Slab Saved & Synced`
      );
      setEditingSlabId(null);
      setSlabRate('');
      setSlabReason('');
      void loadAll(true);
    } catch (err) {
      onShowToast('error', 'Slab Validation Error', extractFriendlyErrorMessage(err));
    } finally {
      setSavingSlab(false);
    }
  };

  const handleDeleteSlab = async (id: string) => {
    try {
      await cscApi.deletePvcSlab(id).catch(() => null);
      await deletePvcSlabFromFirestore(id);
      setDeletedSlabIds((prev) => Array.from(new Set([...prev, id])));
      setCloudSlabs((prev) => prev.filter((s) => s.id !== id));
      if (editingSlabId === id) {
        setEditingSlabId(null);
        setSlabRate('');
      }
      onShowToast('info', 'Slab Deleted from Cloud & Server');
      void loadAll(true);
    } catch (err) {
      onShowToast('error', 'Delete Failed', extractFriendlyErrorMessage(err));
    }
  };

  const handleSaveAdminShopRate = async (shop: WholesaleShop) => {
    if (!isAdmin) return;
    const draft = shopRateDrafts[shop.id];
    if (!draft) return;
    const nextRate = draft.rate.trim() === '' ? null : Number(draft.rate);
    if (nextRate !== null && (!Number.isFinite(nextRate) || nextRate < 0)) {
      onShowToast(
        'error',
        'Invalid Rate',
        'Custom Rate must be empty (use Wholesale Slabs) or >= 0.'
      );
      return;
    }
    const reason = draft.reason.trim() || 'Admin wholesale rate/approval update';
    setSavingShopRateId(shop.id);
    try {
      let updatedShop: WholesaleShop;
      try {
        const res = await cscApi.updateWholesaleShop(shop.id, {
          customRatePerCard: nextRate,
          approvalStatus: draft.approvalStatus,
          reason,
        });
        updatedShop = res.data;
      } catch (apiErr) {
        const msg = apiErr instanceof Error ? apiErr.message.toLowerCase() : '';
        if (!msg.includes('not found') && !msg.includes('404')) throw apiErr;
        updatedShop = {
          ...shop,
          customRatePerCard: nextRate,
          approvalStatus: draft.approvalStatus,
        };
      }
      const saved = await saveWholesaleShopToFirestore(updatedShop);
      const histEntry: PvcRateHistoryEntry = {
        id: `PVCRH-${Date.now().toString(36).toUpperCase()}`,
        targetType: 'SHOP_CUSTOM_RATE',
        targetId: shop.id,
        label: `${shop.shopName} (${shop.shopCode})`,
        oldRate: shop.customRatePerCard ?? null,
        newRate: nextRate,
        reason,
        adminId: currentUser.userId,
        changedAt: new Date().toISOString(),
      };
      await savePvcRateHistoryToFirestore(histEntry);
      setCloudShops((prev) => [...prev.filter((s) => s.id !== saved.id), saved]);
      setCloudRateHistory((prev) => [histEntry, ...prev]);
      setShopRateDrafts((prev) => ({
        ...prev,
        [shop.id]: { ...draft, reason: '' },
      }));
      window.dispatchEvent(new CustomEvent('mun:wholesale-shops-changed', { detail: saved }));
      onShowToast(
        'success',
        'Wholesale Shop Rate Updated',
        `${shop.shopName} saved & logged to Rate History.`
      );
      void loadAll(true);
    } catch (err) {
      onShowToast('error', 'Update Blocked', extractFriendlyErrorMessage(err));
    } finally {
      setSavingShopRateId(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-base font-bold text-[#0B132B] dark:text-white flex items-center gap-2">
            <Sliders className="h-4 w-4 text-[#0D2A6C] dark:text-blue-400" />
            PVC Slabs &amp; Wholesale Control
          </h3>
          <p className="text-xs text-neutral-500 mt-0.5">
            Master pricing rules for PVC Card Printing. Wholesale Partner Shops are sourced directly from CRM → Registered Wholesale Partner Shops.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-md border border-slate-200 dark:border-neutral-700 overflow-hidden bg-[#F4F6FA] dark:bg-[#070D1F]">
            <button
              type="button"
              onClick={() => setSubTab('slabs')}
              className={`px-3 h-8 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer ${
                subTab === 'slabs'
                  ? 'bg-[#0B132B] text-white dark:bg-[#0D2A6C]'
                  : 'text-neutral-600 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800'
              }`}
            >
              <Sliders className="h-3.5 w-3.5" />
              <span>Slabs ({slabs.length})</span>
            </button>
            <button
              type="button"
              onClick={() => setSubTab('wholesale-control')}
              className={`px-3 h-8 text-xs font-medium inline-flex items-center gap-1.5 border-l border-slate-200 dark:border-neutral-700 cursor-pointer ${
                subTab === 'wholesale-control'
                  ? 'bg-[#0B132B] text-white dark:bg-[#0D2A6C]'
                  : 'text-neutral-600 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800'
              }`}
            >
              <History className="h-3.5 w-3.5" />
              <span>Wholesale Control ({shops.length})</span>
            </button>
            <button
              type="button"
              onClick={() => setSubTab('cards')}
              className={`px-3 h-8 text-xs font-medium inline-flex items-center gap-1.5 border-l border-slate-200 dark:border-neutral-700 cursor-pointer ${
                subTab === 'cards'
                  ? 'bg-[#0B132B] text-white dark:bg-[#0D2A6C]'
                  : 'text-neutral-600 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800'
              }`}
            >
              <Layers className="h-3.5 w-3.5" />
              <span>Cards ({cardTypes.length})</span>
            </button>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            loading={loading}
            icon={<RefreshCw className="h-3.5 w-3.5" />}
            onClick={() => void loadAll(false)}
          >
            Refresh
          </Button>
        </div>
      </div>

      {subTab === 'slabs' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          <div className="lg:col-span-4 bg-white dark:bg-[#0B132B]/90 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3 text-xs">
            <div className="flex items-center justify-between">
              <h4 className="text-sm font-semibold text-[#0B132B] dark:text-white">
                {editingSlabId ? 'Edit PVC Rate Slab' : 'Add PVC Rate Slab (Non-Overlapping)'}
              </h4>
              {editingSlabId && (
                <button
                  type="button"
                  onClick={() => {
                    setEditingSlabId(null);
                    setSlabRate('');
                    setSlabReason('');
                  }}
                  className="text-neutral-500 hover:underline cursor-pointer"
                >
                  Cancel Edit
                </button>
              )}
            </div>
            {canEditSlabs ? (
              <form onSubmit={handleSaveSlab} className="space-y-3">
                <div>
                  <label className="block font-medium mb-1">Mode</label>
                  <select
                    value={slabMode}
                    onChange={(e) => setSlabMode(e.target.value as 'INDIVIDUAL' | 'WHOLESALE')}
                    className="w-full h-9 px-2.5 bg-white dark:bg-[#070D1F] border border-slate-200 dark:border-neutral-700 rounded"
                  >
                    <option value="INDIVIDUAL">INDIVIDUAL</option>
                    <option value="WHOLESALE">WHOLESALE</option>
                  </select>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block font-medium mb-1">Min Qty *</label>
                    <input
                      type="number"
                      min="1"
                      required
                      value={slabMin}
                      onChange={(e) => setSlabMin(e.target.value)}
                      className="w-full h-9 px-2.5 font-mono bg-white dark:bg-[#070D1F] border border-slate-200 dark:border-neutral-700 rounded"
                    />
                  </div>
                  <div>
                    <label className="block font-medium mb-1">Max Qty *</label>
                    <input
                      type="number"
                      min="1"
                      required
                      value={slabMax}
                      onChange={(e) => setSlabMax(e.target.value)}
                      className="w-full h-9 px-2.5 font-mono bg-white dark:bg-[#070D1F] border border-slate-200 dark:border-neutral-700 rounded"
                    />
                  </div>
                </div>
                <div>
                  <label className="block font-medium mb-1">Rate Per Card (INR ₹) *</label>
                  <input
                    type="number"
                    min="0"
                    step="0.5"
                    required
                    value={slabRate}
                    onChange={(e) => setSlabRate(e.target.value)}
                    placeholder="e.g. 77.5"
                    className="w-full h-9 px-2.5 font-mono bg-white dark:bg-[#070D1F] border border-slate-200 dark:border-neutral-700 rounded"
                  />
                </div>
                <div>
                  <label className="block font-medium mb-1">Change Reason</label>
                  <input
                    type="text"
                    value={slabReason}
                    onChange={(e) => setSlabReason(e.target.value)}
                    placeholder="Audit log note (optional)"
                    className="w-full h-9 px-2.5 bg-white dark:bg-[#070D1F] border border-slate-200 dark:border-neutral-700 rounded"
                  />
                </div>
                <Button
                  type="submit"
                  variant="primary"
                  size="sm"
                  loading={savingSlab}
                  className="w-full"
                  icon={<Plus className="h-3.5 w-3.5" />}
                >
                  {editingSlabId ? 'Update Rate Slab' : 'Save Rate Slab'}
                </Button>
              </form>
            ) : (
              <div className="p-3 bg-[#F4F6FA] dark:bg-[#070D1F] border border-slate-200 dark:border-slate-800 rounded text-neutral-500">
                Only ADMIN or Rate-Edit authorized users can modify slabs.
              </div>
            )}
          </div>

          <div className="lg:col-span-8 space-y-4">
            <div className="bg-white dark:bg-[#0B132B]/90 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 font-semibold text-xs flex justify-between">
                <span>Individual PVC Rate Slabs</span>
                <span className="font-mono text-neutral-500">{individualSlabs.length} active</span>
              </div>
              <table className="w-full text-left text-xs">
                <thead className="bg-[#F4F6FA] dark:bg-[#070D1F] text-neutral-500 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-4 py-2">Quantity Range</th>
                    <th className="px-4 py-2 text-right">Rate / Card</th>
                    <th className="px-4 py-2 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800">
                  {individualSlabs.map((s) => (
                    <tr key={s.id}>
                      <td className="px-4 py-2 font-mono">
                        {s.minQty} – {s.maxQty} Cards
                      </td>
                      <td className="px-4 py-2 text-right font-mono font-semibold">
                        {formatINR(s.ratePerCard)}
                      </td>
                      <td className="px-4 py-2 text-right">
                        <div className="inline-flex items-center gap-3">
                          {canEditSlabs && (
                            <button
                              type="button"
                              onClick={() => {
                                setEditingSlabId(s.id);
                                setSlabMode(s.mode);
                                setSlabMin(String(s.minQty));
                                setSlabMax(String(s.maxQty));
                                setSlabRate(String(s.ratePerCard));
                              }}
                              className="text-[#0D2A6C] dark:text-blue-400 hover:underline cursor-pointer"
                            >
                              Edit
                            </button>
                          )}
                          {isAdmin && (
                            <button
                              type="button"
                              onClick={() => void handleDeleteSlab(s.id)}
                              className="text-[#E61C24] hover:underline cursor-pointer"
                            >
                              Delete
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                  {individualSlabs.length === 0 && (
                    <tr>
                      <td colSpan={3} className="px-4 py-5 text-center text-neutral-500">
                        No Individual PVC slabs configured yet.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            <div className="bg-white dark:bg-[#0B132B]/90 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 font-semibold text-xs flex justify-between">
                <span>Wholesale PVC Slabs</span>
                <span className="font-mono text-neutral-500">
                  {wholesaleSlabs.length} configured
                </span>
              </div>
              <table className="w-full text-left text-xs">
                <thead className="bg-[#F4F6FA] dark:bg-[#070D1F] text-neutral-500 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-4 py-2">Quantity Range</th>
                    <th className="px-4 py-2 text-right">Rate / Card</th>
                    <th className="px-4 py-2 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800">
                  {wholesaleSlabs.map((s) => (
                    <tr key={s.id}>
                      <td className="px-4 py-2 font-mono">
                        {s.minQty} – {s.maxQty} Cards
                      </td>
                      <td className="px-4 py-2 text-right font-mono font-semibold">
                        {formatINR(s.ratePerCard)}
                      </td>
                      <td className="px-4 py-2 text-right">
                        <div className="inline-flex items-center gap-3">
                          {canEditSlabs && (
                            <button
                              type="button"
                              onClick={() => {
                                setEditingSlabId(s.id);
                                setSlabMode(s.mode);
                                setSlabMin(String(s.minQty));
                                setSlabMax(String(s.maxQty));
                                setSlabRate(String(s.ratePerCard));
                              }}
                              className="text-[#0D2A6C] dark:text-blue-400 hover:underline cursor-pointer"
                            >
                              Edit
                            </button>
                          )}
                          {isAdmin && (
                            <button
                              type="button"
                              onClick={() => void handleDeleteSlab(s.id)}
                              className="text-[#E61C24] hover:underline cursor-pointer"
                            >
                              Delete
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                  {wholesaleSlabs.length === 0 && (
                    <tr>
                      <td colSpan={3} className="px-4 py-6 text-center text-amber-700 dark:text-amber-400">
                        No Wholesale PVC Slabs configured yet. Use the form on the left to add non-overlapping Wholesale slabs.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {subTab === 'wholesale-control' && (
        <div className="space-y-5">
          {!isAdmin && (
            <div className="px-4 py-2.5 bg-[#F4F6FA] dark:bg-[#0B132B]/90 border border-slate-200 dark:border-slate-800 rounded-md flex items-center gap-2 text-xs text-neutral-600 dark:text-neutral-300">
              <Lock className="h-4 w-4 text-amber-600 shrink-0" />
              <span>
                Admin-Only Rate Control: Only ADMIN can modify wholesale partner custom rates, shop approval statuses, or wholesale rate overrides. Rate history remains viewable below for audit transparency.
              </span>
            </div>
          )}

          <div className="bg-white dark:bg-[#0B132B]/90 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-sm font-semibold flex items-center gap-2">
                <IndianRupee className="h-4 w-4 text-[#0D2A6C] dark:text-blue-400" />
                Wholesale Partner Rate &amp; Approval Control
              </h4>
              <span className="text-[11px] text-neutral-500">
                Add/edit shop identity &amp; address in CRM → Registered Wholesale Partner Shops
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#F4F6FA] dark:bg-[#070D1F] border-b border-slate-200 dark:border-slate-800 text-neutral-500">
                  <tr>
                    <th className="px-4 py-2.5">Shop</th>
                    <th className="px-4 py-2.5">Approval Status</th>
                    <th className="px-4 py-2.5">Custom Rate / Card (₹)</th>
                    <th className="px-4 py-2.5">Audit Reason</th>
                    <th className="px-4 py-2.5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800">
                  {shops.map((sh) => {
                    const draft = shopRateDrafts[sh.id] || {
                      rate:
                        sh.customRatePerCard !== null && sh.customRatePerCard !== undefined
                          ? String(sh.customRatePerCard)
                          : '',
                      approvalStatus: sh.approvalStatus || 'Approved',
                      reason: '',
                    };
                    return (
                      <tr key={sh.id}>
                        <td className="px-4 py-2.5">
                          <div className="font-mono text-[11px] text-neutral-500">{sh.shopCode}</div>
                          <div className="font-semibold text-[#0B132B] dark:text-white">
                            {sh.shopName}
                          </div>
                          <div className="text-[11px] text-neutral-500">
                            {sh.ownerName} · {formatIndianMobile(sh.mobile)}
                          </div>
                        </td>
                        <td className="px-4 py-2.5">
                          <select
                            disabled={!isAdmin}
                            value={draft.approvalStatus}
                            onChange={(e) =>
                              setShopRateDrafts((prev) => ({
                                ...prev,
                                [sh.id]: {
                                  ...draft,
                                  approvalStatus: e.target.value as NonNullable<
                                    WholesaleShop['approvalStatus']
                                  >,
                                },
                              }))
                            }
                            className="h-8 px-2 bg-white dark:bg-[#070D1F] border border-slate-200 dark:border-neutral-700 rounded disabled:opacity-60"
                          >
                            <option value="Approved">Approved</option>
                            <option value="Pending">Pending</option>
                            <option value="Rejected">Rejected</option>
                            <option value="Suspended">Suspended</option>
                          </select>
                        </td>
                        <td className="px-4 py-2.5">
                          <input
                            type="number"
                            min="0"
                            step="0.5"
                            disabled={!isAdmin}
                            value={draft.rate}
                            onChange={(e) =>
                              setShopRateDrafts((prev) => ({
                                ...prev,
                                [sh.id]: { ...draft, rate: e.target.value },
                              }))
                            }
                            placeholder="Use Slabs"
                            className="w-28 h-8 px-2 font-mono bg-white dark:bg-[#070D1F] border border-slate-200 dark:border-neutral-700 rounded disabled:opacity-60"
                          />
                        </td>
                        <td className="px-4 py-2.5">
                          <input
                            type="text"
                            disabled={!isAdmin}
                            value={draft.reason}
                            onChange={(e) =>
                              setShopRateDrafts((prev) => ({
                                ...prev,
                                [sh.id]: { ...draft, reason: e.target.value },
                              }))
                            }
                            placeholder="Reason for change..."
                            className="w-full min-w-[160px] h-8 px-2 bg-white dark:bg-[#070D1F] border border-slate-200 dark:border-neutral-700 rounded disabled:opacity-60"
                          />
                        </td>
                        <td className="px-4 py-2.5 text-right">
                          {isAdmin ? (
                            <Button
                              size="sm"
                              variant="primary"
                              loading={savingShopRateId === sh.id}
                              onClick={() => void handleSaveAdminShopRate(sh)}
                            >
                              Save Rate
                            </Button>
                          ) : (
                            <span className="text-neutral-400">View Only</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {shops.length === 0 && (
                    <tr>
                      <td colSpan={5} className="px-4 py-6 text-center text-neutral-500">
                        No wholesale partner shops registered yet. Register a shop under CRM → Registered Wholesale Partner Shops.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="bg-white dark:bg-[#0B132B]/90 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h4 className="text-sm font-semibold flex items-center gap-2">
                <History className="h-4 w-4" />
                PVC Rate Change Audit History ({rateHistory.length})
              </h4>
              <span className="text-[11px] text-neutral-500">
                Tracks all Individual Slab, Wholesale Slab &amp; Shop Custom Rate updates
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#F4F6FA] dark:bg-[#070D1F] border-b border-slate-200 dark:border-slate-800 text-neutral-500">
                  <tr>
                    <th className="px-4 py-2.5">Date / Time</th>
                    <th className="px-4 py-2.5">Type &amp; Target</th>
                    <th className="px-4 py-2.5 text-right">Previous Rate</th>
                    <th className="px-4 py-2.5 text-right">New Rate</th>
                    <th className="px-4 py-2.5">Reason</th>
                    <th className="px-4 py-2.5">Admin ID</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800">
                  {rateHistory.map((h) => (
                    <tr key={h.id}>
                      <td className="px-4 py-2.5 font-mono text-neutral-500 whitespace-nowrap">
                        {formatDateTimeIST(h.changedAt)}
                      </td>
                      <td className="px-4 py-2.5">
                        <div className="font-mono text-[10px] text-neutral-500">{h.targetType}</div>
                        <div className="font-medium text-[#0B132B] dark:text-white">{h.label}</div>
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono text-neutral-500">
                        {h.oldRate !== null && h.oldRate !== undefined
                          ? formatINR(h.oldRate)
                          : 'Slab / Blank'}
                        {h.oldRange ? ` (${h.oldRange})` : ''}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono font-semibold text-emerald-700 dark:text-emerald-400">
                        {h.newRate !== null && h.newRate !== undefined
                          ? formatINR(h.newRate)
                          : 'Use Slabs'}
                        {h.newRange ? ` (${h.newRange})` : ''}
                      </td>
                      <td className="px-4 py-2.5 text-neutral-600 dark:text-neutral-300">
                        {h.reason}
                      </td>
                      <td className="px-4 py-2.5 font-mono">{h.adminId}</td>
                    </tr>
                  ))}
                  {rateHistory.length === 0 && (
                    <tr>
                      <td colSpan={6} className="px-4 py-8 text-center text-neutral-500">
                        No PVC rate updates logged yet.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {subTab === 'cards' && (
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
                  onShowToast('success', 'Card Type Added');
                  setNewCardName('');
                  setNewCardDesc('');
                  await loadAll(true);
                } catch (err) {
                  onShowToast('error', 'Failed', extractFriendlyErrorMessage(err));
                } finally {
                  setSavingCardType(false);
                }
              }}
              className="lg:col-span-4 bg-white dark:bg-[#0B132B]/90 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3 text-xs"
            >
              <h4 className="text-sm font-semibold text-[#0B132B] dark:text-white">
                Add Custom PVC Card Type
              </h4>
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
                  {isAdmin && <th className="px-4 py-2.5 text-right">Toggle</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800">
                {cardTypes.map((ct) => (
                  <tr key={ct.id}>
                    <td className="px-4 py-2.5 font-mono text-neutral-500">{ct.code}</td>
                    <td className="px-4 py-2.5 font-medium text-[#0B132B] dark:text-white">{ct.name}</td>
                    <td className="px-4 py-2.5 text-neutral-500">{ct.description}</td>
                    <td className="px-4 py-2.5 text-right font-mono">
                      {ct.active ? 'ACTIVE' : 'INACTIVE'}
                    </td>
                    {isAdmin && (
                      <td className="px-4 py-2.5 text-right">
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={async () => {
                            try {
                              await cscApi.updatePvcCardType(ct.id, { active: !ct.active });
                              onShowToast('success', 'Card Type Updated', `${ct.name} → ${!ct.active ? 'ACTIVE' : 'INACTIVE'}`);
                              await loadAll(true);
                            } catch (err) {
                              onShowToast('error', 'Update Failed', extractFriendlyErrorMessage(err));
                            }
                          }}
                        >
                          {ct.active ? 'Deactivate' : 'Activate'}
                        </Button>
                      </td>
                    )}
                  </tr>
                ))}
                {cardTypes.length === 0 && (
                  <tr>
                    <td colSpan={isAdmin ? 5 : 4} className="px-4 py-8 text-center text-neutral-500">
                      No PVC card types loaded yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
