import React, { useEffect, useMemo, useState } from 'react';
import { Plus, Search, ShieldAlert, Trash2, X } from 'lucide-react';
import { lpgApi, type LpgCrmConsumerSnapshot } from '../../services/lpgApi';
import {
  istTodayIso,
  type LpgAgencyType,
  type LpgAppRegStatus,
  type LpgCategory,
  type LpgConnectionRecord,
  type LpgConnectionType,
  type LpgDistributorRecord,
  type LpgDistributorStatus,
  type LpgKycStatus,
} from '../../../shared/lpgTypes';

interface AddDistributorModalProps {
  open: boolean;
  existingDistributors: LpgDistributorRecord[];
  onClose: () => void;
  onCreated: (distributor: LpgDistributorRecord) => Promise<void> | void;
}

export const AddDistributorModal: React.FC<AddDistributorModalProps> = ({
  open,
  existingDistributors,
  onClose,
  onCreated,
}) => {
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [areaCovered, setAreaCovered] = useState('');
  const [agencyType, setAgencyType] = useState<LpgAgencyType>('IOCL');
  const [status, setStatus] = useState<LpgDistributorStatus>('Active');
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setError('');
  }, [open]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    const cleanCode = code.trim().toUpperCase();
    const cleanName = name.trim();
    if (!cleanCode) {
      setError('Distributor code is required (e.g. IOCL-001).');
      return;
    }
    if (!cleanName) {
      setError('Distributor name is required.');
      return;
    }
    if (existingDistributors.some((d) => d.code.trim().toUpperCase() === cleanCode)) {
      setError(`Distributor code "${cleanCode}" already exists. Use a unique code.`);
      return;
    }

    setSubmitting(true);
    try {
      const created = await lpgApi.createDistributor({
        code: cleanCode,
        name: cleanName,
        phone: phone.trim(),
        areaCovered: areaCovered.trim(),
        contactPerson: '',
        serviceWindow: '',
        notes: notes.trim(),
        ...(agencyType ? { agencyType } : {}),
        ...(status ? { status } : {}),
      } as Parameters<typeof lpgApi.createDistributor>[0]);
      setCode('');
      setName('');
      setPhone('');
      setAreaCovered('');
      setAgencyType('IOCL');
      setStatus('Active');
      setNotes('');
      await onCreated(created);
      onClose();
    } catch (err) {
      setError((err as Error).message || 'Failed to add distributor.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="add-dist-title"
    >
      <div className="w-full max-w-lg rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xl overflow-hidden">
        <div className="bg-[#0D2A6C] text-white px-4 py-3 flex items-center justify-between">
          <h3 id="add-dist-title" className="text-sm font-bold">
            + Add Distributor
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded hover:bg-white/15 cursor-pointer"
            aria-label="Close Add Distributor modal"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-4 space-y-3 text-xs">
          {error && (
            <div className="rounded border border-red-200 bg-red-50 dark:bg-red-950/40 dark:border-red-900 px-3 py-2 text-red-800 dark:text-red-300">
              {error}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block font-semibold mb-1 text-slate-700 dark:text-slate-300">
                Code * <span className="font-normal text-slate-400">(unique)</span>
              </label>
              <input
                value={code}
                onChange={(e) => setCode(e.target.value.toUpperCase())}
                placeholder="IOCL-001"
                className="w-full px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                required
              />
            </div>

            <div>
              <label className="block font-semibold mb-1 text-slate-700 dark:text-slate-300">
                Agency Type *
              </label>
              <select
                value={agencyType}
                onChange={(e) => setAgencyType(e.target.value as LpgAgencyType)}
                className="w-full px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                <option value="IOCL">IOCL</option>
                <option value="Indane">Indane</option>
              </select>
            </div>

            <div className="sm:col-span-2">
              <label className="block font-semibold mb-1 text-slate-700 dark:text-slate-300">
                Distributor Name *
              </label>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Haripal Indane Gramin Vitrak"
                className="w-full px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                required
              />
            </div>

            <div>
              <label className="block font-semibold mb-1 text-slate-700 dark:text-slate-300">Phone</label>
              <input
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="10-digit phone"
                className="w-full px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
              />
            </div>

            <div>
              <label className="block font-semibold mb-1 text-slate-700 dark:text-slate-300">
                Area / Block
              </label>
              <input
                value={areaCovered}
                onChange={(e) => setAreaCovered(e.target.value)}
                placeholder="e.g. Haripal Block"
                className="w-full px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>

            <div>
              <label className="block font-semibold mb-1 text-slate-700 dark:text-slate-300">Status</label>
              <select
                value={status}
                onChange={(e) => setStatus(e.target.value as LpgDistributorStatus)}
                className="w-full px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                <option value="Active">Active</option>
                <option value="Inactive">Inactive</option>
              </select>
            </div>

            <div className="sm:col-span-2">
              <label className="block font-semibold mb-1 text-slate-700 dark:text-slate-300">Notes</label>
              <textarea
                rows={2}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Delivery window, godown contact note..."
                className="w-full px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-2 rounded border border-slate-300 dark:border-slate-700 font-semibold cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 rounded bg-[#0D2A6C] text-white font-semibold cursor-pointer disabled:opacity-60"
            >
              {submitting ? 'Saving...' : 'Save Distributor'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

interface NewLpgConsumerModalProps {
  open: boolean;
  consumers: LpgCrmConsumerSnapshot[];
  distributors: LpgDistributorRecord[];
  canManageDistributors: boolean;
  onClose: () => void;
  onSearchConsumers: (q: string) => Promise<void>;
  onOpenAddDistributor: () => void;
  onCreated: (connection: LpgConnectionRecord) => Promise<void> | void;
}

interface LegacyPortalReference {
  id: string;
  label: string;
  referenceValue: string;
  refType: 'PRIMARY' | 'SECONDARY';
  notes: string;
}

function makeEmptyRef(refType: 'PRIMARY' | 'SECONDARY', idx: number): LegacyPortalReference {
  return {
    id: `REF-${Date.now()}-${idx}`,
    label: refType === 'PRIMARY' ? 'Primary Portal Reference' : `Additional Reference ${idx}`,
    referenceValue: '',
    refType,
    notes: '',
  };
}

export const NewLpgConsumerModal: React.FC<NewLpgConsumerModalProps> = ({
  open,
  consumers,
  distributors,
  canManageDistributors,
  onClose,
  onSearchConsumers,
  onOpenAddDistributor,
  onCreated,
}) => {
  // Section A — Beneficiary & linked CRM CID
  const [crmSearch, setCrmSearch] = useState('');
  const [selectedCustomerId, setSelectedCustomerId] = useState('');

  // Section B — Service charges
  const [cscFee, setCscFee] = useState('0');
  const [govtFee, setGovtFee] = useState('0');

  // Section C — Connection details
  const [distributorId, setDistributorId] = useState('');
  const [consumerNumber, setConsumerNumber] = useState('');
  const [lpgId, setLpgId] = useState('');
  const [svNumber, setSvNumber] = useState('');
  const [connectionType, setConnectionType] = useState<LpgConnectionType>('Domestic 14.2 kg');
  const [category, setCategory] = useState<LpgCategory>('General');
  const [kycStatus, setKycStatus] = useState<LpgKycStatus>('Pending');
  const [appRegistrationStatus, setAppRegistrationStatus] = useState<LpgAppRegStatus>('Not Using App');

  // Section D — Portal references (PRIMARY + Add another)
  const [portalRefs, setPortalRefs] = useState<LegacyPortalReference[]>([makeEmptyRef('PRIMARY', 1)]);

  // Section E — Status & follow-up
  const [followUpSlot, setFollowUpSlot] = useState('Morning (10 AM - 1 PM)');
  const [nextRefillDueDate, setNextRefillDueDate] = useState('');
  const [connectionDate, setConnectionDate] = useState(istTodayIso());

  // Section F — Aadhaar LAST 4 ONLY, remarks, SMS/WhatsApp consent
  const [aadhaarLast4, setAadhaarLast4] = useState('');
  const [remarks, setRemarks] = useState('');
  const [smsConsent, setSmsConsent] = useState(false);
  const [whatsappConsent, setWhatsappConsent] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setError('');
    setConnectionDate(istTodayIso());
    if (!selectedCustomerId && consumers[0]?.customerId) {
      setSelectedCustomerId(consumers[0].customerId);
    }
    if (!distributorId && distributors[0]?.distributorId) {
      setDistributorId(distributors[0].distributorId);
    }
  }, [open, consumers, distributors, selectedCustomerId, distributorId]);

  const filteredConsumers = useMemo(() => {
    const q = crmSearch.trim().toLowerCase();
    if (!q) return consumers;
    return consumers.filter((c) =>
      [c.customerId, c.erpRefNo, c.fullName, c.mobile, c.village].some((v) =>
        String(v || '').toLowerCase().includes(q)
      )
    );
  }, [consumers, crmSearch]);

  const selectedCustomer = useMemo(
    () => consumers.find((c) => c.customerId === selectedCustomerId) ?? filteredConsumers[0] ?? null,
    [consumers, selectedCustomerId, filteredConsumers]
  );

  useEffect(() => {
    if (!selectedCustomer) return;
    setSmsConsent(Boolean(selectedCustomer.smsConsent));
    setWhatsappConsent(Boolean(selectedCustomer.whatsappConsent));
  }, [selectedCustomer?.customerId]);

  if (!open) return null;

  const handleAadhaarChange = (val: string) => {
    const digits = val.replace(/\D/g, '');
    if (digits.length > 4) {
      setError('Enter ONLY the last 4 digits of Aadhaar. Never enter a full 12-digit Aadhaar number.');
      return;
    }
    setError('');
    setAadhaarLast4(digits);
  };

  const handleAddPortalRef = () => {
    setPortalRefs((prev) => [...prev, makeEmptyRef('SECONDARY', prev.length + 1)]);
  };

  const handleUpdatePortalRef = (idx: number, patch: Partial<LegacyPortalReference>) => {
    setPortalRefs((prev) => prev.map((item, i) => (i === idx ? { ...item, ...patch } : item)));
  };

  const handleRemovePortalRef = (idx: number) => {
    setPortalRefs((prev) => (prev.length <= 1 ? prev : prev.filter((_, i) => i !== idx)));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    if (!selectedCustomer?.customerId) {
      setError('Section A: Select an existing CRM customer (MCC-...) first.');
      return;
    }
    if (!consumerNumber.trim()) {
      setError('Section C: Consumer Number is required.');
      return;
    }
    if (lpgId.trim() && !/^\d{17}$/.test(lpgId.trim())) {
      setError('Section C: LPG ID must be exactly 17 digits when entered.');
      return;
    }
    if (aadhaarLast4.trim() && !/^\d{4}$/.test(aadhaarLast4.trim())) {
      setError('Section F: Aadhaar last 4 must be exactly 4 numeric digits (or left blank).');
      return;
    }

    setSubmitting(true);
    try {
      const created = await lpgApi.createConnection({
        customerId: selectedCustomer.customerId,
        consumerNumber: consumerNumber.trim(),
        lpgId: lpgId.trim(),
        svNumber: svNumber.trim(),
        connectionType,
        category,
        distributorId,
        connectionDate: connectionDate || istTodayIso(),
        kycStatus,
        appRegistrationStatus,
        appRegistrationNote: 'IndianOil passwords, OTP, MPIN, and tokens are never collected or stored.',
        cscFee: Math.max(0, Number(cscFee) || 0),
        govtFee: Math.max(0, Number(govtFee) || 0),
        portalReferences: portalRefs
          .filter((r) => r.referenceValue.trim())
          .map((r, idx) => ({
            ...r,
            refType: idx === 0 ? 'PRIMARY' : 'SECONDARY',
          })),
        followUpSlot,
        nextRefillDueDate: nextRefillDueDate || null,
        aadhaarLast4: aadhaarLast4.trim(),
        remarks: remarks.trim(),
        smsConsent,
        whatsappConsent,
      } as Parameters<typeof lpgApi.createConnection>[0]);
      setConsumerNumber('');
      setLpgId('');
      setSvNumber('');
      setCscFee('0');
      setGovtFee('0');
      setPortalRefs([makeEmptyRef('PRIMARY', 1)]);
      setNextRefillDueDate('');
      setAadhaarLast4('');
      setRemarks('');
      await onCreated(created);
      onClose();
    } catch (err) {
      setError((err as Error).message || 'Failed to save LPG consumer connection.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3 sm:p-6 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="new-lpg-consumer-title"
    >
      <div className="w-full max-w-3xl rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden my-auto max-h-[92vh] flex flex-col">
        <div className="bg-[#0D2A6C] text-white px-4 py-3 flex items-center justify-between shrink-0">
          <div>
            <h3 id="new-lpg-consumer-title" className="text-sm font-bold">
              + New LPG Consumer (Sections A–F)
            </h3>
            <p className="text-[11px] text-blue-200">
              Links to existing CRM customer only · Generates atomic ID LPG-YYYY-YY-###### (IST FY)
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded hover:bg-white/15 cursor-pointer"
            aria-label="Close New LPG Consumer modal"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-4 space-y-4 text-xs overflow-y-auto flex-1">
          <div className="rounded border border-amber-200 bg-amber-50 dark:bg-amber-950/30 dark:border-amber-900/60 px-3 py-2 text-amber-900 dark:text-amber-200 flex items-center gap-2">
            <ShieldAlert className="h-4 w-4 shrink-0" />
            <span>
              Security policy: Never enter full Aadhaar numbers or IndianOil passwords, OTPs, MPINs, PINs, or tokens.
            </span>
          </div>

          {error && (
            <div className="rounded border border-red-200 bg-red-50 dark:bg-red-950/40 dark:border-red-900 px-3 py-2 text-red-800 dark:text-red-300">
              {error}
            </div>
          )}

          {/* Section A: Beneficiary & Linked CRM CID */}
          <section className="rounded-md border border-slate-200 dark:border-slate-800 p-3 space-y-2">
            <h4 className="font-bold text-slate-900 dark:text-white">
              A. Beneficiary &amp; Linked CRM CID (No Duplicate Customer)
            </h4>
            <div className="flex gap-2">
              <div className="relative flex-1">
                <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  value={crmSearch}
                  onChange={(e) => setCrmSearch(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void onSearchConsumers(crmSearch);
                    }
                  }}
                  placeholder="Search MCC-... ID, name, mobile, village..."
                  className="w-full pl-8 pr-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </div>
              <button
                type="button"
                onClick={() => void onSearchConsumers(crmSearch)}
                className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 font-semibold cursor-pointer"
              >
                Search CRM
              </button>
            </div>
            <select
              value={selectedCustomer?.customerId ?? ''}
              onChange={(e) => setSelectedCustomerId(e.target.value)}
              className="w-full px-3 py-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
              required
            >
              <option value="">Select existing CRM customer...</option>
              {filteredConsumers.map((c) => (
                <option key={c.customerId} value={c.customerId}>
                  {c.customerId} · {c.fullName} · {c.mobile} · {c.village}
                </option>
              ))}
            </select>
            {selectedCustomer && (
              <p className="text-[11px] text-slate-500">
                Linked CID: <strong className="font-mono">{selectedCustomer.customerId}</strong> · Name:{' '}
                <strong>{selectedCustomer.fullName}</strong> · Mobile:{' '}
                <span className="font-mono">{selectedCustomer.mobile}</span>
              </p>
            )}
          </section>

          {/* Section B: Service Charges */}
          <section className="rounded-md border border-slate-200 dark:border-slate-800 p-3 space-y-2">
            <h4 className="font-bold text-slate-900 dark:text-white">B. Service Charges</h4>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block font-semibold mb-1">CSC / Shop Fee (₹)</label>
                <input
                  type="number"
                  min={0}
                  value={cscFee}
                  onChange={(e) => setCscFee(e.target.value)}
                  className="w-full px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono tabular-nums"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">Govt / Distributor Fee (₹)</label>
                <input
                  type="number"
                  min={0}
                  value={govtFee}
                  onChange={(e) => setGovtFee(e.target.value)}
                  className="w-full px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono tabular-nums"
                />
              </div>
              <div className="flex flex-col justify-end">
                <span className="text-[11px] text-slate-500">Total Payable</span>
                <span className="text-base font-bold font-mono tabular-nums text-slate-900 dark:text-white">
                  ₹{((Number(cscFee) || 0) + (Number(govtFee) || 0)).toLocaleString('en-IN')}
                </span>
              </div>
            </div>
          </section>

          {/* Section C: Connection Details */}
          <section className="rounded-md border border-slate-200 dark:border-slate-800 p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h4 className="font-bold text-slate-900 dark:text-white">C. Connection Details</h4>
              {canManageDistributors && (
                <button
                  type="button"
                  onClick={onOpenAddDistributor}
                  className="text-[11px] font-semibold text-[#0D2A6C] dark:text-blue-400 hover:underline cursor-pointer"
                >
                  + Add Distributor
                </button>
              )}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              <div>
                <label className="block font-semibold mb-1">Distributor</label>
                <select
                  value={distributorId}
                  onChange={(e) => setDistributorId(e.target.value)}
                  className="w-full px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                >
                  <option value="">Select distributor...</option>
                  {distributors.map((d) => (
                    <option key={d.distributorId} value={d.distributorId}>
                      {d.code ? `[${d.code}] ` : ''}
                      {d.name} ({(d as LpgDistributorRecord & { agencyType?: string }).agencyType ?? 'IOCL'})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold mb-1">Consumer No. * (unique)</label>
                <input
                  value={consumerNumber}
                  onChange={(e) => setConsumerNumber(e.target.value)}
                  placeholder="IO-712405-1001"
                  className="w-full px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                  required
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">17-digit LPG ID</label>
                <input
                  value={lpgId}
                  onChange={(e) => setLpgId(e.target.value.replace(/\D/g, '').slice(0, 17))}
                  placeholder="Optional 17 digits"
                  className="w-full px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">SV No.</label>
                <input
                  value={svNumber}
                  onChange={(e) => setSvNumber(e.target.value)}
                  placeholder="Subscription Voucher No."
                  className="w-full px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">Cylinder Variant</label>
                <select
                  value={connectionType}
                  onChange={(e) => setConnectionType(e.target.value as LpgConnectionType)}
                  className="w-full px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                >
                  <option value="Domestic 14.2 kg">14.2 kg Domestic</option>
                  <option value="Domestic 5 kg">5.0 kg Domestic</option>
                  <option value="Commercial 19 kg">19 kg Commercial</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold mb-1">Category</label>
                <select
                  value={category}
                  onChange={(e) => setCategory(e.target.value as LpgCategory)}
                  className="w-full px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                >
                  <option value="Ujjwala">Ujjwala</option>
                  <option value="General">General</option>
                  <option value="Commercial">Commercial</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold mb-1">e-KYC Status</label>
                <select
                  value={kycStatus}
                  onChange={(e) => setKycStatus(e.target.value as LpgKycStatus)}
                  className="w-full px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                >
                  <option value="Pending">Pending</option>
                  <option value="Verified">Verified</option>
                  <option value="Incomplete">Incomplete</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold mb-1">IndianOil App Status</label>
                <select
                  value={appRegistrationStatus}
                  onChange={(e) => setAppRegistrationStatus(e.target.value as LpgAppRegStatus)}
                  className="w-full px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                >
                  <option value="Not Using App">Not Using App</option>
                  <option value="Assisted Setup Pending">Assisted Setup Pending</option>
                  <option value="Registered">Registered</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold mb-1">Connection Date (IST)</label>
                <input
                  type="date"
                  value={connectionDate}
                  onChange={(e) => setConnectionDate(e.target.value)}
                  className="w-full px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                />
              </div>
            </div>
          </section>

          {/* Section D: Portal References */}
          <section className="rounded-md border border-slate-200 dark:border-slate-800 p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h4 className="font-bold text-slate-900 dark:text-white">D. Portal References</h4>
              <button
                type="button"
                onClick={handleAddPortalRef}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 font-semibold cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                <Plus className="h-3 w-3" /> Add another
              </button>
            </div>
            <div className="space-y-2">
              {portalRefs.map((ref, idx) => (
                <div key={ref.id} className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                  <span className="sm:col-span-2 px-2 py-1 rounded bg-slate-100 dark:bg-slate-800 font-mono text-[10px] font-bold text-center">
                    {idx === 0 ? 'PRIMARY' : 'SECONDARY'}
                  </span>
                  <input
                    value={ref.label}
                    onChange={(e) => handleUpdatePortalRef(idx, { label: e.target.value })}
                    placeholder="Label"
                    className="sm:col-span-4 px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                  <input
                    value={ref.referenceValue}
                    onChange={(e) => handleUpdatePortalRef(idx, { referenceValue: e.target.value })}
                    placeholder="Portal Reference ID (no passwords/OTP)"
                    className="sm:col-span-5 px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                  />
                  <button
                    type="button"
                    disabled={portalRefs.length <= 1}
                    onClick={() => handleRemovePortalRef(idx)}
                    className="sm:col-span-1 p-1.5 rounded border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-red-600 disabled:opacity-30 cursor-pointer justify-self-end"
                    aria-label="Remove portal reference"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </section>

          {/* Section E: Status & Follow-up */}
          <section className="rounded-md border border-slate-200 dark:border-slate-800 p-3 space-y-2">
            <h4 className="font-bold text-slate-900 dark:text-white">E. Status &amp; Follow-up</h4>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block font-semibold mb-1">Preferred Follow-up Slot</label>
                <select
                  value={followUpSlot}
                  onChange={(e) => setFollowUpSlot(e.target.value)}
                  className="w-full px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                >
                  <option>Morning (10 AM - 1 PM)</option>
                  <option>Afternoon (1 PM - 4 PM)</option>
                  <option>Evening (4 PM - 7 PM)</option>
                  <option>Anytime</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold mb-1">Next Refill Due Date (optional)</label>
                <input
                  type="date"
                  value={nextRefillDueDate}
                  onChange={(e) => setNextRefillDueDate(e.target.value)}
                  className="w-full px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                />
              </div>
            </div>
          </section>

          {/* Section F: Aadhaar Last 4 ONLY, Remarks, Consent */}
          <section className="rounded-md border border-slate-200 dark:border-slate-800 p-3 space-y-2">
            <h4 className="font-bold text-slate-900 dark:text-white">
              F. Aadhaar Last 4 Digits Only, Remarks &amp; Consent
            </h4>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block font-semibold mb-1">
                  Aadhaar Last 4 Digits <span className="font-normal text-slate-400">(never full 12)</span>
                </label>
                <input
                  value={aadhaarLast4}
                  onChange={(e) => handleAadhaarChange(e.target.value)}
                  inputMode="numeric"
                  maxLength={4}
                  placeholder="e.g. 4829"
                  className="w-full px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono tracking-widest"
                />
                {aadhaarLast4 && (
                  <p className="mt-0.5 text-[10px] font-mono text-slate-500">
                    Stored masked as: XXXX-XXXX-{aadhaarLast4}
                  </p>
                )}
              </div>
              <div className="sm:col-span-2">
                <label className="block font-semibold mb-1">Remarks</label>
                <input
                  value={remarks}
                  onChange={(e) => setRemarks(e.target.value)}
                  placeholder="Optional counter notes (no passwords/OTP/full Aadhaar)"
                  className="w-full px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </div>
            </div>
            <div className="flex flex-wrap gap-4 pt-1">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={smsConsent}
                  onChange={(e) => setSmsConsent(e.target.checked)}
                />
                SMS Consent granted
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={whatsappConsent}
                  onChange={(e) => setWhatsappConsent(e.target.checked)}
                />
                WhatsApp Consent granted
              </label>
            </div>
          </section>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-2 rounded border border-slate-300 dark:border-slate-700 font-semibold cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 rounded bg-[#0D2A6C] text-white font-semibold cursor-pointer disabled:opacity-60"
            >
              {submitting ? 'Creating...' : 'Save LPG Consumer'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
