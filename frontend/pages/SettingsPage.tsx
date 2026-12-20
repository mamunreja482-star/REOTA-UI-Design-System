import React, { useEffect, useState } from 'react';
import { Server, Database, CheckCircle2, RefreshCw, Trash2, Gift } from 'lucide-react';
import { BRAND } from '../assets/brand';
import { UserProfile } from '../modules/types';
import { API_CONFIG } from '../services/apiClient';
import { applyAppUpdateNow, checkForAppUpdate } from '../services/autoUpdater';
import { securityRequest } from '../services/securityApi';
import { extractFriendlyErrorMessage, purgeDemoDataFromClientFirestore } from '../services/firebase';
import { removeDemoCustomersFromCache } from '../services/customerLocalCache';
import { saveRuntimeSnapshotNow } from '../services/runtimeSync';
import { runSafeAdditiveLocalMigration } from '../services/localMigrationService';
import { Button } from '../components/Button';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { RewardsWorkspacePanels } from './rewards/RewardsWorkspacePanels';

interface SettingsPageProps {
  currentUser?: UserProfile;
  initialTab?: 'general' | 'rewards';
  initialTabSeq?: number;
  onShowToast: (type: 'success' | 'error' | 'info', title: string, description?: string) => void;
}

const SCHEMA_TABLES = [
  'users',
  'roles',
  'permissions',
  'user_sessions',
  'customers',
  'services',
  'applications',
  'transactions',
  'cashbook',
  'expenses',
  'income',
  'employees',
  'products',
  'inventory',
  'audit_logs',
  'settings',
  'notifications',
  'company_settings',
  'service_rates',
  'service_rate_history',
  'global_settings',
  'document_sequences',
  'notification_settings',
  'print_settings',
  'document_templates',
  'payment_settings',
  'security_settings',
  'approval_requests',
  'approval_history',
  'settings_history',
  'backup_logs',
  'counters',
  'daily_cash_closings',
  'daily_cash_corrections',
  'document_uploads',
  'api_integrations',
  'user_dashboard_preferences',
  'maintenance_logs',
  'customer_consents',
  'customer_consent_history',
  'customer_contact_history',
  'customer_merge_logs',
  'service_categories',
  'service_form_versions',
  'service_required_documents',
  'service_sla_configs',
  'service_automation_rules',
  'erp_applications',
  'application_status_history',
  'application_assignment_history',
  'reassignment_requests',
  'reference_field_definitions',
  'application_reference_entries',
  'application_documents',
  'application_followups',
  'application_notes',
  'application_deliveries',
  'cancellation_requests',
  'erp_refunds',
  'notification_dispatches',
  'report_export_logs',
];

export const SettingsPage: React.FC<SettingsPageProps> = ({
  currentUser,
  initialTab,
  initialTabSeq = 0,
  onShowToast,
}) => {
  const [settingsTab, setSettingsTab] = useState<'general' | 'rewards'>(
    initialTab ?? 'general'
  );
  useEffect(() => {
    if (initialTab) {
      setSettingsTab(initialTab);
    }
  }, [initialTab, initialTabSeq]);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [confirmClearDemoOpen, setConfirmClearDemoOpen] = useState(false);
  const [clearingDemo, setClearingDemo] = useState(false);
  const [migratingCloud, setMigratingCloud] = useState(false);

  const handleSafeCloudMigration = async () => {
    if (!currentUser || currentUser.role !== 'ADMIN') {
      onShowToast('error', 'Admin Only', 'Manual cloud migration is restricted to Master Admin.');
      return;
    }
    setMigratingCloud(true);
    try {
      const report = await runSafeAdditiveLocalMigration(currentUser, {
        force: true,
        manualAdminTrigger: true,
      });
      if (report.skippedReason) {
        onShowToast('info', 'Cloud Migration Skipped', report.skippedReason);
        return;
      }
      const totalMigrated = Object.values(report.migrated).reduce((sum, n) => sum + n, 0);
      onShowToast(
        'success',
        'Safe Cloud Migration Complete',
        `Added ${totalMigrated} missing record(s) to Firestore; skipped ${report.skippedExisting} existing doc(s) untouched.`
      );
    } catch (err) {
      onShowToast('error', 'Cloud Migration Failed', extractFriendlyErrorMessage(err));
    } finally {
      setMigratingCloud(false);
    }
  };

  const handleClearDemoData = async () => {
    setClearingDemo(true);
    try {
      const serverRes = await securityRequest<{
        purged: boolean;
        removedCounts?: { erpCustomers?: number; erpApplications?: number; erpPayments?: number };
        firebaseAdmin?: { executed: boolean; deletedDocs: number };
      }>('/api/v1/security/purge-demo-data', {
        method: 'POST',
        body: JSON.stringify({ mode: 'demo_only', confirmationText: 'CLEAR DEMO DATA' }),
      });
      const clientRes = await purgeDemoDataFromClientFirestore({ demoOnly: true });
      const cachedRemoved = removeDemoCustomersFromCache();
      await saveRuntimeSnapshotNow().catch(() => false);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('mun:customers-changed'));
        window.dispatchEvent(new CustomEvent('mun:applications-changed'));
      }
      const totalDeleted =
        (serverRes.data.firebaseAdmin?.deletedDocs ?? 0) +
        clientRes.deletedDocs +
        (serverRes.data.removedCounts?.erpCustomers ?? 0) +
        (serverRes.data.removedCounts?.erpApplications ?? 0) +
        cachedRemoved.removedIds.length;
      setConfirmClearDemoOpen(false);
      onShowToast(
        'success',
        'Demo Data Cleared',
        `Cleared ${totalDeleted} demo/sample record(s). Real records & Admin/Manager setup preserved.`
      );
    } catch (err) {
      onShowToast('error', 'Clear Demo Data Failed', extractFriendlyErrorMessage(err));
    } finally {
      setClearingDemo(false);
    }
  };

  const handleCheckUpdate = async () => {
    setCheckingUpdate(true);
    try {
      const update = await checkForAppUpdate(true);
      if (update) {
        onShowToast(
          'info',
          `Update Found: v${update.nextVersion}`,
          'Reloading to apply the latest version…'
        );
        setTimeout(() => {
          void applyAppUpdateNow(update.nextBuildId);
        }, 900);
      } else {
        onShowToast(
          'success',
          'Up to Date',
          `Running latest build v${BRAND.version} (Auto-Update active).`
        );
      }
    } finally {
      setCheckingUpdate(false);
    }
  };

  return (
    <div className="space-y-6 max-w-5xl">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <h2 className="text-xl font-bold text-[#0B132B] dark:text-white">
          System Settings &amp; Architecture
        </h2>
        <div className="inline-flex items-center gap-1 bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 p-1 rounded-lg">
          <button
            type="button"
            onClick={() => setSettingsTab('general')}
            className={`px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer transition-colors ${
              settingsTab === 'general'
                ? 'bg-[#0B132B] text-white dark:bg-[#2563EB]'
                : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            General &amp; Architecture
          </button>
          <button
            type="button"
            onClick={() => setSettingsTab('rewards')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer transition-colors ${
              settingsTab === 'rewards'
                ? 'bg-[#0B132B] text-white dark:bg-[#2563EB]'
                : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <Gift className="h-3.5 w-3.5" />
            Rewards Settings
          </button>
        </div>
      </div>

      {settingsTab === 'rewards' ? (
        currentUser ? (
          <RewardsWorkspacePanels
            activeTab="settings"
            currentUser={currentUser}
            onShowToast={onShowToast}
          />
        ) : (
          <div className="p-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B132B] text-xs text-slate-500">
            Sign in as Master Admin to manage expiry rules, scratch card policy, and wallet limits.
          </div>
        )
      ) : (
        <>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Company & Branding */}
        <section className="bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-[#0B132B] dark:text-white">
              Application Identity
            </h3>
            <Button
              type="button"
              variant="outline"
              size="sm"
              loading={checkingUpdate}
              onClick={handleCheckUpdate}
              icon={<RefreshCw className="h-3.5 w-3.5" />}
            >
              Check Update
            </Button>
          </div>
          <dl className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
            <div className="py-2.5 flex items-center justify-between">
              <dt className="text-slate-500 dark:text-slate-400">Company Name</dt>
              <dd className="font-medium text-[#0B132B] dark:text-white">{BRAND.name}</dd>
            </div>
            <div className="py-2.5 flex items-center justify-between">
              <dt className="text-slate-500 dark:text-slate-400">Version</dt>
              <dd className="font-mono text-xs text-[#0B132B] dark:text-slate-100">v{BRAND.version}</dd>
            </div>
            <div className="py-2.5 flex items-center justify-between">
              <dt className="text-slate-500 dark:text-slate-400">Last Updated</dt>
              <dd className="font-mono text-xs text-slate-700 dark:text-slate-300">{BRAND.builtAtLabel}</dd>
            </div>
            <div className="py-2.5 flex items-center justify-between">
              <dt className="text-slate-500 dark:text-slate-400">Release Phase</dt>
              <dd className="text-[#0B132B] dark:text-slate-100">{BRAND.phase}</dd>
            </div>
            <div className="py-2.5 flex items-center justify-between">
              <dt className="text-slate-500 dark:text-slate-400">Copyright</dt>
              <dd className="text-slate-700 dark:text-slate-300">{BRAND.copyright}</dd>
            </div>
          </dl>
        </section>

        {/* Backend API Connection Readiness */}
        <section className="bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
          <div className="flex items-center gap-2">
            <Server className="h-4 w-4 text-[#0D2A6C] dark:text-blue-400" />
            <h3 className="text-sm font-semibold text-[#0B132B] dark:text-white">
              PHP / MySQL API Configuration
            </h3>
          </div>
          <dl className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
            <div className="py-2.5 flex items-center justify-between gap-4">
              <dt className="text-slate-500 dark:text-slate-400">Base URL</dt>
              <dd className="font-mono text-xs text-[#0B132B] dark:text-slate-100 truncate">
                {API_CONFIG.baseUrl}
              </dd>
            </div>
            <div className="py-2.5 flex items-center justify-between">
              <dt className="text-slate-500 dark:text-slate-400">Request Timeout</dt>
              <dd className="font-mono text-xs text-[#0B132B] dark:text-slate-100 tabular-nums">
                {API_CONFIG.timeoutMs} ms
              </dd>
            </div>
            <div className="py-2.5 flex items-center justify-between">
              <dt className="text-slate-500 dark:text-slate-400">Runtime Mode</dt>
              <dd className="text-xs font-medium text-emerald-700 dark:text-emerald-400">
                Express Security &amp; Master Settings API
              </dd>
            </div>
            <div className="py-2.5 flex items-center justify-between">
              <dt className="text-slate-500 dark:text-slate-400">Response Envelope</dt>
              <dd className="font-mono text-xs text-slate-700 dark:text-slate-300">
                JSON · Standard v1
              </dd>
            </div>
          </dl>
        </section>
      </div>

      {/* Database Schema Blueprint */}
      <section className="bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 rounded-lg p-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-4">
          <div className="flex items-center gap-2">
            <Database className="h-4 w-4 text-slate-800 dark:text-slate-200" />
            <h3 className="text-sm font-semibold text-[#0B132B] dark:text-white">
              MySQL Database Schema Architecture ({SCHEMA_TABLES.length} Tables Documented)
            </h3>
          </div>
          <span className="text-xs text-slate-500 dark:text-slate-400 font-mono">
            database/schema + migrations/003
          </span>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-2">
          {SCHEMA_TABLES.map((tbl) => (
            <div
              key={tbl}
              className="px-3 py-2 bg-[#F4F6FA] dark:bg-[#070D1F] border border-slate-200 dark:border-slate-800 rounded text-xs font-mono text-slate-800 dark:text-slate-200 flex items-center gap-1.5"
            >
              <CheckCircle2 className="h-3 w-3 text-emerald-700 dark:text-emerald-400 shrink-0" />
              <span className="truncate">{tbl}</span>
            </div>
          ))}
        </div>
      </section>

      {/* Notification Diagnostics */}
      <section className="bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 rounded-lg p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <h3 className="text-sm font-semibold text-[#0B132B] dark:text-white">
          Notification &amp; Alert Diagnostics
        </h3>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              onShowToast('success', 'Success Notification', 'Operation completed cleanly.')
            }
          >
            Test Success Toast
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              onShowToast('error', 'Error Notification', 'Sample validation alert preview.')
            }
          >
            Test Error Toast
          </Button>
        </div>
      </section>

      {currentUser?.role === 'ADMIN' && (
        <section className="bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-100 dark:border-slate-800">
            <h3 className="text-sm font-semibold text-[#0B132B] dark:text-white">
              Safe Cloud Firestore Migration (Additive Only)
            </h3>
            <Button
              variant="outline"
              size="sm"
              loading={migratingCloud}
              onClick={handleSafeCloudMigration}
              icon={<Database className="h-3.5 w-3.5" />}
            >
              Sync Missing Records to Cloud
            </Button>
          </div>
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <h3 className="text-sm font-semibold text-[#0B132B] dark:text-white">
              Demo &amp; Sample Data Cleanup
            </h3>
            <Button
              variant="outline"
              size="sm"
              loading={clearingDemo}
              onClick={() => setConfirmClearDemoOpen(true)}
              icon={<Trash2 className="h-3.5 w-3.5" />}
            >
              Clear Demo Data
            </Button>
          </div>
        </section>
      )}

      <ConfirmDialog
        isOpen={confirmClearDemoOpen}
        onClose={() => !clearingDemo && setConfirmClearDemoOpen(false)}
        onConfirm={handleClearDemoData}
        loading={clearingDemo}
        title="Clear All Demo & Sample Data?"
        description="Removes demo/sample records from server memory, browser cache, and Firestore while keeping real user records, core configuration, Admin (MC2627110001), and Manager (MC2627110002)."
        confirmLabel="Clear Demo Data"
        variant="danger"
      />
        </>
      )}
    </div>
  );
};
