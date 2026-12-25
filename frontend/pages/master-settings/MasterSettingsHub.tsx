import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  BadgeIndianRupee,
  BarChart3,
  Bell,
  Building2,
  CheckSquare,
  DatabaseBackup,
  FileCode2,
  FileUp,
  Globe,
  History,
  KeyRound,
  LayoutGrid,
  MapPin,
  Palette,
  Printer,
  QrCode,
  Search,
  Settings2,
  Shield,
  Store,
  UserCheck,
  Wallet,
  Wrench,
  Zap,
} from 'lucide-react';
import {
  ApiIntegrationItem,
  BackupRecord,
  BranchItem,
  CompanyProfileSettings,
  CounterItem,
  DailyCashClosingRecord,
  GlobalConfiguration,
  HistoricalTransactionSnapshot,
  LanguageCode,
  MasterSettingsOverview,
  PageKey,
  ServiceRateItem,
  SettingsHistoryEntry,
  SettingsProposalItem,
  ThemeMode,
  UploadedDocumentItem,
  UserProfile,
} from '../../modules/types';
import { securityRequest } from '../../services/securityApi';
import { broadcastCompanyBrandingUpdated } from '../../services/companyBranding';
import {
  saveMasterSettingsToFirestore,
  subscribeDailyCashFromFirestore,
  subscribeMasterSettingsFromFirestore,
} from '../../services/erpFirestore';
import {
  CloudUploadedDocumentItem,
  deleteUploadedDocumentMetaFromFirestore,
  subscribeBranchesFromFirestore,
  subscribeCountersFromFirestore,
  subscribeIntegrationsMetadataFromFirestore,
  subscribeServiceRatesFromFirestore,
  subscribeSettingsProposalsFromFirestore,
  subscribeUploadedDocumentsFromFirestore,
} from '../../services/masterSettingsFirestore';
import { useCloudSync } from '../../services/cloudSync';
import { extractFriendlyErrorMessage } from '../../services/firebase';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { Button } from '../../components/Button';
import { useLanguage } from '../../i18n/translations';
import {
  BranchCountersPanel,
  CompanyProfilePanel,
  DailyCashPanel,
  GlobalLocalizationPanel,
  ServiceRatesPanel,
} from './BusinessSettingsPanels';
import {
  CustomerPrivacyPanel,
  DashboardAndReportsConfigPanel,
  NotificationSettingsPanel,
  PaymentQrPanel,
  PrintAndTemplatesPanel,
} from './TemplatesAndFinancePanels';
import {
  BackupRestorePanel,
  DocumentsPanel,
  IntegrationsPanel,
  MaintenancePanel,
  SecuritySettingsPanel,
  SettingsHistoryPanel,
  SettingsProposalsPanel,
} from './GovernanceSecurityPanels';
import { BlockMunicipalityMasterPanel } from './BlockMunicipalityMasterPanel';
import { WbsedclSlabSettingsPanel } from './WbsedclSlabSettingsPanel';
import { PvcSlabsAndWholesalePanel } from './PvcSlabsAndWholesalePanel';
import { WardMasterPanel } from './WardMasterPanel';
import { AnnapurnaSettingsAdminTab } from '../../components/annapurna/AnnapurnaSettingsAdminTab';
import { annapurnaApi } from '../../services/annapurnaFirestore';
import type { AnnapurnaCaseAuditEntry, AnnapurnaModuleSettings } from '../../../shared/annapurnaTypes';

export type MasterSettingsSectionKey =
  | 'company-profile'
  | 'block-municipalities'
  | 'ward-master'
  | 'service-rates'
  | 'pvc-slabs-wholesale'
  | 'localization'
  | 'global-config'
  | 'notifications'
  | 'print-settings'
  | 'document-templates'
  | 'payment-qr'
  | 'wbsedcl-slabs'
  | 'security-settings'
  | 'approval-management'
  | 'permission-matrix'
  | 'backup-restore'
  | 'branches-counters'
  | 'daily-cash'
  | 'customer-privacy'
  | 'document-uploads'
  | 'api-integrations'
  | 'dashboard-config'
  | 'reports-config'
  | 'appearance'
  | 'maintenance'
  | 'settings-history'
  | 'annapurna-settings'
  | 'annapurna-audit';

type CategoryFilter =
  | 'All'
  | 'Business & Rates'
  | 'Templates & Finance'
  | 'Governance & Security'
  | 'System & History';

interface SectionMeta {
  id: MasterSettingsSectionKey;
  label: string;
  category: Exclude<CategoryFilter, 'All'>;
  managerAllowed: boolean;
  icon: React.ComponentType<{ className?: string }>;
}

const SECTIONS: SectionMeta[] = [
  { id: 'company-profile', label: 'Company Profile', category: 'Business & Rates', managerAllowed: false, icon: Building2 },
  { id: 'block-municipalities', label: 'Block / Municipality Master', category: 'Business & Rates', managerAllowed: false, icon: MapPin },
  { id: 'ward-master', label: 'Ward Master', category: 'Business & Rates', managerAllowed: false, icon: MapPin },
  { id: 'service-rates', label: 'Service Rate Management', category: 'Business & Rates', managerAllowed: true, icon: BadgeIndianRupee },
  { id: 'pvc-slabs-wholesale', label: 'PVC Slabs & Wholesale Control', category: 'Business & Rates', managerAllowed: true, icon: Settings2 },
  { id: 'localization', label: 'Language & Localization', category: 'Business & Rates', managerAllowed: true, icon: Globe },
  { id: 'global-config', label: 'Global Configuration & FY', category: 'Business & Rates', managerAllowed: false, icon: Settings2 },
  { id: 'branches-counters', label: 'Branch & Counter Settings', category: 'Business & Rates', managerAllowed: true, icon: Store },
  { id: 'daily-cash', label: 'Daily Cash Management', category: 'Templates & Finance', managerAllowed: true, icon: Wallet },
  { id: 'notifications', label: 'Notification Settings', category: 'Templates & Finance', managerAllowed: true, icon: Bell },
  { id: 'print-settings', label: 'Print Settings (A4)', category: 'Templates & Finance', managerAllowed: true, icon: Printer },
  { id: 'document-templates', label: 'Document Templates', category: 'Templates & Finance', managerAllowed: false, icon: FileCode2 },
  { id: 'payment-qr', label: 'Payment & QR Settings', category: 'Templates & Finance', managerAllowed: false, icon: QrCode },
  { id: 'wbsedcl-slabs', label: 'WBSEDCL Slab Rules', category: 'Templates & Finance', managerAllowed: true, icon: Zap },
  { id: 'customer-privacy', label: 'Customer & Privacy Policy', category: 'Templates & Finance', managerAllowed: false, icon: UserCheck },
  { id: 'document-uploads', label: 'Document Upload Controls', category: 'Templates & Finance', managerAllowed: true, icon: FileUp },
  { id: 'security-settings', label: 'Security Settings', category: 'Governance & Security', managerAllowed: false, icon: Shield },
  { id: 'approval-management', label: 'Approval Management', category: 'Governance & Security', managerAllowed: true, icon: CheckSquare },
  { id: 'permission-matrix', label: 'Role & Permission Control', category: 'Governance & Security', managerAllowed: false, icon: KeyRound },
  { id: 'backup-restore', label: 'Backup & Restore', category: 'Governance & Security', managerAllowed: false, icon: DatabaseBackup },
  { id: 'api-integrations', label: 'API Integrations', category: 'System & History', managerAllowed: false, icon: Activity },
  { id: 'dashboard-config', label: 'Dashboard Configuration', category: 'System & History', managerAllowed: false, icon: LayoutGrid },
  { id: 'reports-config', label: 'Reports & Export Settings', category: 'System & History', managerAllowed: false, icon: BarChart3 },
  { id: 'appearance', label: 'Appearance Settings', category: 'System & History', managerAllowed: true, icon: Palette },
  { id: 'maintenance', label: 'Maintenance Settings', category: 'System & History', managerAllowed: false, icon: Wrench },
  { id: 'settings-history', label: 'Settings History', category: 'System & History', managerAllowed: false, icon: History },
  { id: 'annapurna-settings', label: 'Settings', category: 'System & History', managerAllowed: false, icon: Settings2 },
  { id: 'annapurna-audit', label: 'Audit Logs', category: 'System & History', managerAllowed: true, icon: Shield },
];

interface MasterSettingsHubProps {
  currentUser: UserProfile;
  theme: ThemeMode;
  initialCategory?: string;
  initialTabSeq?: number;
  onCategoryChange?: (category: string) => void;
  onChangeTheme: (theme: ThemeMode) => void;
  onChangeLanguage: (lang: LanguageCode) => void;
  onNavigate: (page: PageKey) => void;
  onOverviewUpdated: (overview: MasterSettingsOverview) => void;
  onShowToast: (type: 'success' | 'error' | 'info', title: string, description?: string) => void;
}

export const MasterSettingsHub: React.FC<MasterSettingsHubProps> = ({
  currentUser,
  theme,
  initialCategory,
  initialTabSeq = 0,
  onCategoryChange,
  onChangeTheme,
  onChangeLanguage,
  onNavigate,
  onOverviewUpdated,
  onShowToast,
}) => {
  const { t } = useLanguage();
  const cloudSync = useCloudSync();
  const isAdmin = currentUser.role === 'ADMIN';
  const isStaff = currentUser.role === 'STAFF';

  const [activeSection, setActiveSection] = useState<MasterSettingsSectionKey>(
    isAdmin ? 'company-profile' : 'service-rates'
  );
  const [wardMunicipalityFilter, setWardMunicipalityFilter] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>(() => {
    const valid: CategoryFilter[] = [
      'All',
      'Business & Rates',
      'Templates & Finance',
      'Governance & Security',
      'System & History',
    ];
    return initialCategory && valid.includes(initialCategory as CategoryFilter)
      ? (initialCategory as CategoryFilter)
      : 'All';
  });
  const [pvcInitialSubTab, setPvcInitialSubTab] = useState<'slabs' | 'wholesale-control' | 'cards' | undefined>(undefined);
  useEffect(() => {
    const valid: CategoryFilter[] = [
      'All',
      'Business & Rates',
      'Templates & Finance',
      'Governance & Security',
      'System & History',
    ];
    if (
      initialCategory === 'pvc-slabs-wholesale' ||
      initialCategory === 'pvc-slabs' ||
      initialCategory === 'pvc-wholesale-control' ||
      initialCategory === 'pvc-cards'
    ) {
      setCategoryFilter('Business & Rates');
      setActiveSection('pvc-slabs-wholesale');
      setPvcInitialSubTab(
        initialCategory === 'pvc-wholesale-control'
          ? 'wholesale-control'
          : initialCategory === 'pvc-cards'
            ? 'cards'
            : 'slabs'
      );
      return;
    }
    if (initialCategory === 'annapurna-settings' && isAdmin) {
      setCategoryFilter('System & History');
      setActiveSection('annapurna-settings');
      return;
    }
    if (initialCategory === 'annapurna-audit') {
      setCategoryFilter('System & History');
      setActiveSection('annapurna-audit');
      return;
    }
    if (initialCategory && valid.includes(initialCategory as CategoryFilter)) {
      const cat = initialCategory as CategoryFilter;
      setCategoryFilter(cat);
      if (cat !== 'All') {
        const firstAllowed = SECTIONS.find(
          (s) => s.category === cat && (isAdmin || s.managerAllowed)
        );
        if (firstAllowed) {
          setActiveSection(firstAllowed.id);
        }
      }
    }
  }, [initialCategory, initialTabSeq, isAdmin]);

  const [annapurnaSettings, setAnnapurnaSettings] = useState<AnnapurnaModuleSettings | null>(null);
  const [annapurnaAuditLogs, setAnnapurnaAuditLogs] = useState<AnnapurnaCaseAuditEntry[]>([]);
  const [annapurnaLoading, setAnnapurnaLoading] = useState(false);

  const loadAnnapurnaSettings = useCallback(async () => {
    setAnnapurnaLoading(true);
    try {
      const res = await annapurnaApi.getSettings();
      setAnnapurnaSettings(res.data.settings);
    } catch (err) {
      onShowToast('error', 'Load Failed', extractFriendlyErrorMessage(err));
    } finally {
      setAnnapurnaLoading(false);
    }
  }, [onShowToast]);

  const loadAnnapurnaAuditLogs = useCallback(async () => {
    setAnnapurnaLoading(true);
    try {
      const res = await annapurnaApi.getAuditLogs();
      setAnnapurnaAuditLogs(Array.isArray(res.data) ? res.data : []);
    } catch (err) {
      onShowToast('error', 'Load Failed', extractFriendlyErrorMessage(err));
    } finally {
      setAnnapurnaLoading(false);
    }
  }, [onShowToast]);

  useEffect(() => {
    if (activeSection === 'annapurna-settings' && isAdmin) {
      void loadAnnapurnaSettings();
    } else if (activeSection === 'annapurna-audit') {
      void loadAnnapurnaAuditLogs();
    }
  }, [activeSection, isAdmin, loadAnnapurnaSettings, loadAnnapurnaAuditLogs]);
  const [loading, setLoading] = useState(true);

  const [baseOverview, setBaseOverview] = useState<MasterSettingsOverview | null>(null);
  const [cloudOverview, setCloudOverview] = useState<Partial<MasterSettingsOverview> | null>(null);
  const [baseServiceRates, setBaseServiceRates] = useState<ServiceRateItem[]>([]);
  const [cloudServiceRates, setCloudServiceRates] = useState<ServiceRateItem[]>([]);
  const [rateSnapshots, setRateSnapshots] = useState<HistoricalTransactionSnapshot[]>([]);
  const [baseProposals, setBaseProposals] = useState<SettingsProposalItem[]>([]);
  const [cloudProposals, setCloudProposals] = useState<SettingsProposalItem[]>([]);
  const [history, setHistory] = useState<SettingsHistoryEntry[]>([]);
  const [backups, setBackups] = useState<BackupRecord[]>([]);
  const [lastBackupAt, setLastBackupAt] = useState<string | null>(null);
  const [nextBackupNote, setNextBackupNote] = useState('');
  const [baseDailyCash, setBaseDailyCash] = useState<DailyCashClosingRecord[]>([]);
  const [cloudDailyCash, setCloudDailyCash] = useState<DailyCashClosingRecord[]>([]);
  const [baseIntegrations, setBaseIntegrations] = useState<ApiIntegrationItem[]>([]);
  const [cloudIntegrations, setCloudIntegrations] = useState<Record<string, Partial<ApiIntegrationItem>> | null>(null);
  const [baseDocuments, setBaseDocuments] = useState<UploadedDocumentItem[]>([]);
  const [cloudDocuments, setCloudDocuments] = useState<CloudUploadedDocumentItem[]>([]);
  const [cloudBranches, setCloudBranches] = useState<BranchItem[]>([]);
  const [cloudCounters, setCloudCounters] = useState<CounterItem[]>([]);

  const serviceRates = useMemo(() => {
    const map = new Map<string, ServiceRateItem>();
    for (const r of baseServiceRates) map.set(r.serviceCode, r);
    for (const r of cloudServiceRates) {
      const existing = map.get(r.serviceCode);
      if (!existing || (r.currentVersion ?? 0) >= (existing.currentVersion ?? 0)) {
        map.set(r.serviceCode, r);
      }
    }
    return Array.from(map.values());
  }, [baseServiceRates, cloudServiceRates]);

  const proposals = useMemo(() => {
    const map = new Map<string, SettingsProposalItem>();
    for (const p of baseProposals) map.set(p.proposalId, p);
    for (const p of cloudProposals) map.set(p.proposalId, p);
    return Array.from(map.values()).sort((a, b) =>
      String(b.proposedDate || '').localeCompare(String(a.proposedDate || ''))
    );
  }, [baseProposals, cloudProposals]);

  const documents = useMemo(() => {
    const map = new Map<string, UploadedDocumentItem>();
    for (const d of baseDocuments) map.set(d.fileUuid, d);
    for (const d of cloudDocuments) map.set(d.fileUuid, d);
    return Array.from(map.values()).sort((a, b) =>
      String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
    );
  }, [baseDocuments, cloudDocuments]);

  const integrations = useMemo(() => {
    if (!cloudIntegrations) return baseIntegrations;
    return baseIntegrations.map((item) => {
      const cloudPatch = cloudIntegrations[item.channel];
      if (!cloudPatch) return item;
      return {
        ...item,
        ...cloudPatch,
        hasSecret: item.hasSecret,
      };
    });
  }, [baseIntegrations, cloudIntegrations]);

  const overview = useMemo<MasterSettingsOverview | null>(() => {
    if (!baseOverview) return null;
    const mergedBranches = (() => {
      const map = new Map<string, BranchItem>();
      for (const b of baseOverview.branches) map.set(b.branchCode, b);
      for (const b of cloudBranches) map.set(b.branchCode, b);
      return Array.from(map.values());
    })();
    const mergedCounters = (() => {
      const map = new Map<string, CounterItem>();
      for (const c of baseOverview.counters) map.set(c.counterCode, c);
      for (const c of cloudCounters) map.set(c.counterCode, c);
      return Array.from(map.values());
    })();
    if (!cloudOverview) {
      return {
        ...baseOverview,
        branches: mergedBranches,
        counters: mergedCounters,
      };
    }
    return {
      ...baseOverview,
      branches: mergedBranches,
      counters: mergedCounters,
      companyProfile: cloudOverview.companyProfile
        ? { ...baseOverview.companyProfile, ...cloudOverview.companyProfile }
        : baseOverview.companyProfile,
      globalConfig: cloudOverview.globalConfig
        ? { ...baseOverview.globalConfig, ...cloudOverview.globalConfig }
        : baseOverview.globalConfig,
      userLanguage: cloudOverview.userLanguage ?? baseOverview.userLanguage,
      appearanceTheme: cloudOverview.appearanceTheme ?? baseOverview.appearanceTheme,
      securityPolicy: cloudOverview.securityPolicy
        ? { ...baseOverview.securityPolicy, ...cloudOverview.securityPolicy }
        : baseOverview.securityPolicy,
      printSettings: cloudOverview.printSettings
        ? { ...baseOverview.printSettings, ...cloudOverview.printSettings }
        : baseOverview.printSettings,
      paymentQrSettings: cloudOverview.paymentQrSettings
        ? { ...baseOverview.paymentQrSettings, ...cloudOverview.paymentQrSettings }
        : baseOverview.paymentQrSettings,
      customerPrivacy: cloudOverview.customerPrivacy
        ? { ...baseOverview.customerPrivacy, ...cloudOverview.customerPrivacy }
        : baseOverview.customerPrivacy,
      reportSettings: cloudOverview.reportSettings
        ? { ...baseOverview.reportSettings, ...cloudOverview.reportSettings }
        : baseOverview.reportSettings,
      maintenanceSettings: cloudOverview.maintenanceSettings
        ? { ...baseOverview.maintenanceSettings, ...cloudOverview.maintenanceSettings }
        : baseOverview.maintenanceSettings,
      documentTemplates:
        Array.isArray(cloudOverview.documentTemplates) && cloudOverview.documentTemplates.length > 0
          ? cloudOverview.documentTemplates
          : baseOverview.documentTemplates,
      notificationTemplates:
        Array.isArray(cloudOverview.notificationTemplates) &&
        cloudOverview.notificationTemplates.length > 0
          ? cloudOverview.notificationTemplates
          : baseOverview.notificationTemplates,
      dashboardPreferences: cloudOverview.dashboardPreferences
        ? { ...baseOverview.dashboardPreferences, ...cloudOverview.dashboardPreferences }
        : baseOverview.dashboardPreferences,
    };
  }, [baseOverview, cloudBranches, cloudCounters, cloudOverview]);

  const dailyCash = useMemo(() => {
    const map = new Map<string, DailyCashClosingRecord>();
    for (const c of baseDailyCash) map.set(c.closingCode, c);
    for (const c of cloudDailyCash) map.set(c.closingCode, c);
    return Array.from(map.values()).sort((a, b) =>
      String(b.createdAt || b.closingDate || '').localeCompare(
        String(a.createdAt || a.closingDate || '')
      )
    );
  }, [baseDailyCash, cloudDailyCash]);

  // Confirmation Dialog States
  const [pendingCompanySave, setPendingCompanySave] = useState<{
    draft: CompanyProfileSettings;
    reason: string;
  } | null>(null);
  const [pendingGlobalSave, setPendingGlobalSave] = useState<GlobalConfiguration | null>(null);
  const [pendingRestoreCode, setPendingRestoreCode] = useState<string | null>(null);
  const [pendingDeleteDocUuid, setPendingDeleteDocUuid] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [ovRes, ratesRes, cashRes, docsRes] = await Promise.all([
        securityRequest<MasterSettingsOverview>('/api/master-settings/overview'),
        securityRequest<{ rates: ServiceRateItem[]; completedSnapshots: HistoricalTransactionSnapshot[] }>('/api/service-rates'),
        securityRequest<DailyCashClosingRecord[]>('/api/daily-cash'),
        securityRequest<UploadedDocumentItem[]>('/api/documents'),
      ]);

      setBaseOverview(ovRes.data);
      setBaseServiceRates(ratesRes.data.rates);
      setRateSnapshots(ratesRes.data.completedSnapshots);
      setBaseDailyCash(cashRes.data);
      setBaseDocuments(docsRes.data);

      if (!isStaff) {
        const propRes = await securityRequest<SettingsProposalItem[]>('/api/settings-proposals');
        setBaseProposals(propRes.data);
      }

      if (isAdmin) {
        const [histRes, bakRes, intRes] = await Promise.all([
          securityRequest<SettingsHistoryEntry[]>('/api/master-settings/history'),
          securityRequest<{ backups: BackupRecord[]; lastSuccessfulBackup: string | null; nextScheduledBackup: string }>('/api/backups'),
          securityRequest<ApiIntegrationItem[]>('/api/integrations'),
        ]);
        setHistory(histRes.data);
        setBackups(bakRes.data.backups);
        setLastBackupAt(bakRes.data.lastSuccessfulBackup);
        setNextBackupNote(bakRes.data.nextScheduledBackup);
        setBaseIntegrations(intRes.data);
      }
    } catch (err) {
      onShowToast('error', 'Failed to load Master Settings', extractFriendlyErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [isAdmin, isStaff, onShowToast]);

  useEffect(() => {
    if (overview) {
      onOverviewUpdated(overview);
    }
  }, [overview, onOverviewUpdated]);

  useEffect(() => {
    if (!isStaff) {
      loadAll();
    } else {
      setLoading(false);
    }
  }, [isStaff, loadAll]);

  const activeSessionUid =
    cloudSync.sessionUserId || currentUser.firebaseUid || currentUser.userId || null;

  useEffect(() => {
    if (isStaff || !activeSessionUid) return;
    const accessOpts = {
      role: currentUser.role,
      status: currentUser.status,
      uid: activeSessionUid,
    };
    let lastErrorAt = 0;
    const notifySyncError = (label: string, err: unknown) => {
      const now = Date.now();
      if (now - lastErrorAt > 8000) {
        lastErrorAt = now;
        onShowToast('error', `${label} Sync Error`, extractFriendlyErrorMessage(err));
      }
    };
    const unsubSettings = subscribeMasterSettingsFromFirestore((data) => {
      if (data) setCloudOverview(data);
    }, undefined, accessOpts);
    const unsubCash = subscribeDailyCashFromFirestore(
      (items) => setCloudDailyCash(items),
      (err) => notifySyncError('Daily Cash', err),
      accessOpts
    );
    const unsubRates = subscribeServiceRatesFromFirestore(
      (items) => setCloudServiceRates(items),
      (err) => notifySyncError('Service Rates', err),
      accessOpts
    );
    const unsubBranches = subscribeBranchesFromFirestore(
      (items) => setCloudBranches(items),
      (err) => notifySyncError('Branches', err),
      accessOpts
    );
    const unsubCounters = subscribeCountersFromFirestore(
      (items) => setCloudCounters(items),
      (err) => notifySyncError('Counters', err),
      accessOpts
    );
    const unsubProposals = subscribeSettingsProposalsFromFirestore(
      (items) => setCloudProposals(items),
      (err) => notifySyncError('Settings Proposals', err),
      accessOpts
    );
    const unsubDocs = subscribeUploadedDocumentsFromFirestore(
      (items) => setCloudDocuments(items),
      (err) => notifySyncError('Documents', err),
      accessOpts
    );
    const unsubIntegrations = isAdmin
      ? subscribeIntegrationsMetadataFromFirestore(
          (cfg) => setCloudIntegrations(cfg),
          (err) => notifySyncError('Integrations', err),
          accessOpts
        )
      : () => {};
    return () => {
      unsubSettings();
      unsubCash();
      unsubRates();
      unsubBranches();
      unsubCounters();
      unsubProposals();
      unsubDocs();
      unsubIntegrations();
    };
  }, [activeSessionUid, currentUser.role, currentUser.status, isAdmin, isStaff, onShowToast]);

  const visibleSections = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return SECTIONS.filter((s) => {
      if (!isAdmin && !s.managerAllowed) return false;
      const matchesCat = categoryFilter === 'All' || s.category === categoryFilter;
      const matchesQ = !q || s.label.toLowerCase().includes(q) || s.category.toLowerCase().includes(q);
      return matchesCat && matchesQ;
    });
  }, [isAdmin, searchQuery, categoryFilter]);

  if (isStaff) {
    return (
      <div className="max-w-lg bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 rounded-lg p-6">
        <h2 className="text-base font-semibold text-[#0B132B] dark:text-white">Access Restricted</h2>
        <p className="mt-1.5 text-sm text-slate-600 dark:text-slate-300">
          Master Settings and Global Configuration are restricted to Admin (and permitted proposals for Manager). Staff accounts cannot access Master Settings.
        </p>
        <div className="mt-4">
          <Button variant="outline" size="sm" onClick={() => onNavigate('dashboard')}>
            Return to Dashboard
          </Button>
        </div>
      </div>
    );
  }

  const handleConfirmCompanySave = async () => {
    if (!pendingCompanySave) return;
    try {
      await securityRequest('/api/master-settings/company-profile', {
        method: 'PUT',
        body: JSON.stringify({
          ...pendingCompanySave.draft,
          changeReason: pendingCompanySave.reason,
        }),
      });
      await saveMasterSettingsToFirestore({ companyProfile: pendingCompanySave.draft });
      setCloudOverview((prev) => ({
        ...(prev || {}),
        companyProfile: pendingCompanySave.draft,
      }));
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('mun:company-branding-updated', {
            detail: { companyProfile: pendingCompanySave.draft },
          })
        );
      }
      onShowToast('success', 'Company Profile Saved', 'Updated company branding and official address synced to cloud.');
      setPendingCompanySave(null);
      void loadAll();
    } catch (err) {
      onShowToast('error', 'Save Failed', extractFriendlyErrorMessage(err));
      setPendingCompanySave(null);
    }
  };

  const handleConfirmGlobalSave = async () => {
    if (!pendingGlobalSave) return;
    try {
      await securityRequest('/api/master-settings/global-config', {
        method: 'PUT',
        body: JSON.stringify({
          ...pendingGlobalSave,
          changeReason: 'Admin global prefix/language update',
        }),
      });
      await saveMasterSettingsToFirestore({ globalConfig: pendingGlobalSave });
      setCloudOverview((prev) => ({
        ...(prev || {}),
        globalConfig: pendingGlobalSave,
      }));
      broadcastCompanyBrandingUpdated({
        maxDiscountPercent: pendingGlobalSave.maxDiscountPercent,
      });
      onShowToast('success', 'Global Config Saved', 'FY prefixes and default localization synced to cloud.');
      setPendingGlobalSave(null);
      void loadAll();
    } catch (err) {
      onShowToast('error', 'Save Failed', extractFriendlyErrorMessage(err));
      setPendingGlobalSave(null);
    }
  };

  const handleConfirmRestore = async () => {
    if (!pendingRestoreCode) return;
    try {
      await securityRequest(`/api/backups/${pendingRestoreCode}/restore`, { method: 'POST', body: '{}' });
      onShowToast('success', 'Backup Restored', `${pendingRestoreCode} verified via SHA-256 and restored.`);
      setPendingRestoreCode(null);
      loadAll();
    } catch (err) {
      onShowToast('error', 'Restore Failed', err instanceof Error ? err.message : undefined);
      setPendingRestoreCode(null);
    }
  };

  const handleConfirmDeleteDoc = async () => {
    if (!pendingDeleteDocUuid) return;
    try {
      await securityRequest(`/api/documents/${pendingDeleteDocUuid}`, { method: 'DELETE' });
      if (activeSessionUid) {
        await deleteUploadedDocumentMetaFromFirestore(pendingDeleteDocUuid);
      }
      onShowToast('success', 'Document Deleted', 'Removed from cloud & private document registry.');
      setPendingDeleteDocUuid(null);
      loadAll();
    } catch (err) {
      onShowToast('error', 'Delete Failed', extractFriendlyErrorMessage(err));
      setPendingDeleteDocUuid(null);
    }
  };

  const renderSection = () => {
    if (loading || !overview) {
      return (
        <div className="bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 rounded-lg p-8 text-xs text-slate-500">
          Loading Master Settings configuration...
        </div>
      );
    }

    switch (activeSection) {
      case 'company-profile':
        return (
          <CompanyProfilePanel
            initial={overview.companyProfile}
            isAdmin={isAdmin}
            onRequestSave={(draft, reason) => setPendingCompanySave({ draft, reason })}
            onShowToast={onShowToast}
          />
        );
      case 'block-municipalities':
        return (
          <BlockMunicipalityMasterPanel
            isAdmin={isAdmin}
            onManageWards={(mId) => {
              setWardMunicipalityFilter(mId);
              setActiveSection('ward-master');
            }}
            onShowToast={onShowToast}
          />
        );
      case 'ward-master':
        return (
          <WardMasterPanel
            isAdmin={isAdmin}
            initialMunicipalityId={wardMunicipalityFilter}
            onShowToast={onShowToast}
          />
        );
      case 'service-rates':
        return (
          <ServiceRatesPanel
            rates={serviceRates}
            snapshots={rateSnapshots}
            isAdmin={isAdmin}
            onRefresh={loadAll}
            onShowToast={onShowToast}
          />
        );
      case 'localization':
      case 'global-config':
        return (
          <GlobalLocalizationPanel
            mode={activeSection === 'localization' ? 'localization' : 'global'}
            globalConfig={overview.globalConfig}
            userLanguage={overview.userLanguage}
            documentCounters={overview.documentCounters}
            isAdmin={isAdmin}
            currentUserName={currentUser.fullName || currentUser.userId}
            onChangeLanguage={onChangeLanguage}
            onSaveGlobal={(cfg) => setPendingGlobalSave(cfg)}
            onRefresh={loadAll}
            onShowToast={onShowToast}
          />
        );
      case 'branches-counters':
        return (
          <BranchCountersPanel
            branches={overview.branches}
            counters={overview.counters}
            isAdmin={isAdmin}
            onRefresh={loadAll}
            onShowToast={onShowToast}
          />
        );
      case 'daily-cash':
        return (
          <DailyCashPanel
            closings={dailyCash}
            counters={overview.counters}
            currentUser={currentUser}
            onRefresh={loadAll}
            onNavigate={onNavigate}
            onShowToast={onShowToast}
          />
        );
      case 'notifications':
        return (
          <NotificationSettingsPanel
            templates={overview.notificationTemplates}
            isAdmin={isAdmin}
            onRefresh={loadAll}
            onShowToast={onShowToast}
          />
        );
      case 'print-settings':
      case 'document-templates':
        return (
          <PrintAndTemplatesPanel
            mode={activeSection === 'print-settings' ? 'print' : 'templates'}
            printSettings={overview.printSettings}
            templates={overview.documentTemplates}
            company={overview.companyProfile}
            paymentQr={overview.paymentQrSettings}
            nextReceiptSample={
              overview.documentCounters.find((c) => c.docType === 'RECEIPT')?.nextPreview ??
              'MCR-2026-27-000001'
            }
            nextInvoiceSample={
              overview.documentCounters.find((c) => c.docType === 'INVOICE')?.nextPreview ??
              'MCI-2026-27-000001'
            }
            isAdmin={isAdmin}
            onRefresh={loadAll}
            onShowToast={onShowToast}
          />
        );
      case 'payment-qr':
        return (
          <PaymentQrPanel
            initial={overview.paymentQrSettings}
            isAdmin={isAdmin}
            onRefresh={loadAll}
            onShowToast={onShowToast}
          />
        );
      case 'wbsedcl-slabs':
        return (
          <WbsedclSlabSettingsPanel
            isAdmin={isAdmin}
            onShowToast={onShowToast}
          />
        );
      case 'customer-privacy':
        return (
          <CustomerPrivacyPanel
            initial={overview.customerPrivacy}
            isAdmin={isAdmin}
            onRefresh={loadAll}
            onShowToast={onShowToast}
          />
        );
      case 'document-uploads':
        return (
          <DocumentsPanel
            documents={documents}
            isAdmin={isAdmin}
            onRequestDeleteDoc={(uuid) => setPendingDeleteDocUuid(uuid)}
            onRefresh={loadAll}
            onShowToast={onShowToast}
          />
        );
      case 'security-settings':
        return (
          <SecuritySettingsPanel
            policy={overview.securityPolicy}
            currentUserEmail={currentUser.email}
            currentUserId={currentUser.userId}
            currentUserRole={currentUser.role}
            onShowToast={onShowToast}
          />
        );
      case 'approval-management':
        return (
          <SettingsProposalsPanel
            proposals={proposals}
            isAdmin={isAdmin}
            onRefresh={loadAll}
            onShowToast={onShowToast}
          />
        );
      case 'permission-matrix':
        return (
          <div className="bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 rounded-lg p-6 space-y-3">
            <h3 className="text-sm font-semibold text-[#0B132B] dark:text-white">
              Role-Based &amp; Individual Permission Matrix
            </h3>
            <Button variant="primary" size="sm" onClick={() => onNavigate('permissions')} icon={<KeyRound className="h-3.5 w-3.5" />}>
              Open Full Permission Matrix
            </Button>
          </div>
        );
      case 'backup-restore':
        return (
          <BackupRestorePanel
            backups={backups}
            lastSuccessfulBackup={lastBackupAt}
            nextScheduledBackup={nextBackupNote}
            onRequestRestore={(code) => setPendingRestoreCode(code)}
            onRefresh={loadAll}
            onShowToast={onShowToast}
          />
        );
      case 'api-integrations':
        return (
          <IntegrationsPanel
            integrations={integrations}
            onRefresh={loadAll}
            onShowToast={onShowToast}
          />
        );
      case 'dashboard-config':
      case 'reports-config':
      case 'appearance':
        return (
          <DashboardAndReportsConfigPanel
            mode={
              activeSection === 'dashboard-config'
                ? 'dashboard'
                : activeSection === 'reports-config'
                  ? 'reports'
                  : 'appearance'
            }
            dashboardPref={overview.dashboardPreferences}
            reportSettings={overview.reportSettings}
            theme={theme}
            isAdmin={isAdmin}
            onChangeTheme={onChangeTheme}
            onNavigate={onNavigate}
            onRefresh={loadAll}
            onShowToast={onShowToast}
          />
        );
      case 'maintenance':
        return (
          <MaintenancePanel
            initial={overview.maintenanceSettings}
            onRefresh={loadAll}
            onShowToast={onShowToast}
          />
        );
      case 'pvc-slabs-wholesale':
        return (
          <PvcSlabsAndWholesalePanel
            currentUser={currentUser}
            isAdmin={isAdmin}
            initialSubTab={pvcInitialSubTab}
            onShowToast={onShowToast}
          />
        );
      case 'settings-history':
        return <SettingsHistoryPanel history={history} />;
      case 'annapurna-settings':
        if (!isAdmin) {
          return (
            <div className="bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 rounded-lg p-6 text-xs text-slate-600 dark:text-slate-300">
              Admin access is required to manage Annapurna module settings.
            </div>
          );
        }
        if (annapurnaLoading && !annapurnaSettings) {
          return (
            <div className="bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 rounded-lg p-6 text-xs text-slate-500">
              Loading settings...
            </div>
          );
        }
        return annapurnaSettings ? (
          <AnnapurnaSettingsAdminTab
            settings={annapurnaSettings}
            onSettingsUpdated={loadAnnapurnaSettings}
            onShowToast={onShowToast}
          />
        ) : (
          <div className="bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 rounded-lg p-6 text-xs text-slate-500">
            Settings could not be loaded.
          </div>
        );
      case 'annapurna-audit':
        return (
          <div className="bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-[#0B132B] dark:text-white">
                Audit Logs (Append-Only)
              </h3>
              <Button
                variant="outline"
                size="sm"
                onClick={() => void loadAnnapurnaAuditLogs()}
                loading={annapurnaLoading}
              >
                Refresh
              </Button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-[#F4F6FA] dark:bg-[#070D1F] text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-3 py-2 font-semibold">Time</th>
                    <th className="px-3 py-2 font-semibold">Actor</th>
                    <th className="px-3 py-2 font-semibold">Action</th>
                    <th className="px-3 py-2 font-semibold">Case</th>
                    <th className="px-3 py-2 font-semibold">Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {annapurnaAuditLogs.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-3 py-6 text-center text-slate-500">
                        {annapurnaLoading ? 'Loading audit logs...' : 'No audit logs recorded yet.'}
                      </td>
                    </tr>
                  ) : (
                    annapurnaAuditLogs.map((entry, idx) => (
                      <tr key={entry.auditId || `${entry.timestamp}-${idx}`} className="hover:bg-slate-50 dark:hover:bg-slate-900/50">
                        <td className="px-3 py-2 font-mono whitespace-nowrap">
                          {entry.timestamp ? new Date(entry.timestamp).toLocaleString('en-IN') : '—'}
                        </td>
                        <td className="px-3 py-2 font-mono whitespace-nowrap">
                          {entry.actorUserId} ({entry.actorRole})
                        </td>
                        <td className="px-3 py-2 font-semibold whitespace-nowrap">{entry.action}</td>
                        <td className="px-3 py-2 font-mono whitespace-nowrap">{entry.caseId || '—'}</td>
                        <td className="px-3 py-2 text-slate-600 dark:text-slate-300">
                          {entry.note || entry.reason || (entry.toStatus ? `${entry.fromStatus || '—'} → ${entry.toStatus}` : '—')}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        );
    }
  };

  return (
    <div className="space-y-5">
      {/* Header + Search + Category Filter */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <h2 className="text-xl sm:text-2xl font-bold tracking-tight text-[#0B132B] dark:text-white">
          {t.masterSettingsTitle}
        </h2>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-full sm:w-64">
            <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t.searchSettingsPlaceholder}
              className="w-full h-9 pl-8 pr-3 text-xs bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-700 rounded-md focus:outline-none focus:border-[#0D2A6C]"
            />
          </div>
          <select
            value={categoryFilter}
            onChange={(e) => {
              const next = e.target.value as CategoryFilter;
              setCategoryFilter(next);
              onCategoryChange?.(next);
            }}
            className="h-9 px-3 text-xs bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-700 rounded-md"
          >
            <option value="All">All Categories</option>
            <option value="Business & Rates">Business &amp; Rates</option>
            <option value="Templates & Finance">Templates &amp; Finance</option>
            <option value="Governance & Security">Governance &amp; Security</option>
            <option value="System & History">System &amp; History</option>
          </select>
        </div>
      </div>

      {!isAdmin && (
        <div className="px-4 py-3 bg-[#F4F6FA] dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 rounded-lg text-xs text-slate-700 dark:text-slate-300">
          {t.managerProposalBanner}
        </div>
      )}

      {/* Split Layout: Vertical Section Nav + Active Panel */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <aside className="lg:col-span-3 bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 rounded-lg p-2 space-y-0.5">
          {visibleSections.map((sec) => {
            const Icon = sec.icon;
            const active = activeSection === sec.id;
            return (
              <button
                key={sec.id}
                type="button"
                onClick={() => setActiveSection(sec.id)}
                className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded-md text-xs transition-colors cursor-pointer text-left ${
                  active
                    ? 'bg-[#0B132B] text-white dark:bg-white dark:text-[#0B132B] font-medium'
                    : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#0D2A6C]/90'
                }`}
              >
                <span className="flex items-center gap-2 min-w-0">
                  <Icon className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{sec.label}</span>
                </span>
                {sec.id === 'approval-management' && (overview?.pendingProposalsCount ?? 0) > 0 && (
                  <span className="font-mono text-[11px] font-bold tabular-nums">
                    {overview?.pendingProposalsCount}
                  </span>
                )}
              </button>
            );
          })}
        </aside>

        <div className="lg:col-span-9 min-w-0">{renderSection()}</div>
      </div>

      {/* Confirmation Dialogs */}
      <ConfirmDialog
        isOpen={Boolean(pendingCompanySave)}
        onClose={() => setPendingCompanySave(null)}
        onConfirm={handleConfirmCompanySave}
        title="Confirm Company Profile Update?"
        description="Updated company details, logo, signature, and stamp will apply to all newly generated A4 receipts and invoices."
        confirmLabel="Save Company Profile"
        variant="primary"
      />
      <ConfirmDialog
        isOpen={Boolean(pendingGlobalSave)}
        onClose={() => setPendingGlobalSave(null)}
        onConfirm={handleConfirmGlobalSave}
        title="Confirm Global Configuration Update?"
        description="Updating Financial Year prefixes affects newly allocated receipt, invoice, and application serial numbers."
        confirmLabel="Save Global Config"
        variant="primary"
      />
      <ConfirmDialog
        isOpen={Boolean(pendingRestoreCode)}
        onClose={() => setPendingRestoreCode(null)}
        onConfirm={handleConfirmRestore}
        title={`Verify SHA-256 & Restore ${pendingRestoreCode ?? ''}?`}
        description="The server will verify the SHA-256 checksum, decrypt the AES-256-GCM bundle, and restore the saved configuration snapshot."
        confirmLabel="Restore Snapshot"
        variant="danger"
      />
      <ConfirmDialog
        isOpen={Boolean(pendingDeleteDocUuid)}
        onClose={() => setPendingDeleteDocUuid(null)}
        onConfirm={handleConfirmDeleteDoc}
        title="Delete Stored Document?"
        description="This Admin-only action deletes the document from private server storage and appends an entry to Audit Logs."
        confirmLabel="Delete Document"
        variant="danger"
      />
    </div>
  );
};
