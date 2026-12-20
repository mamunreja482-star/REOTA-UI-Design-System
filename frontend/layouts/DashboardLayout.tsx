import React, { useState } from 'react';
import { Sparkles, ArrowRight } from 'lucide-react';
import { Sidebar } from './Sidebar';
import { TopNavbar } from './TopNavbar';
import { HeroWorkspaceHeader } from './HeroWorkspaceHeader';
import { BRAND } from '../assets/brand';
import {
  ApplicationRecord,
  CustomerRecord,
  NotificationItem,
  PageKey,
  TransactionRecord,
  UserProfile,
} from '../modules/types';
import { QuickCreateMode } from '../components/QuickCreateModal';
import { ScreenBrightnessOverlay } from '../components/ScreenBrightnessControl';
import { LanguageCode } from '../i18n/translations';
import { useCloudSync } from '../services/cloudSync';
import { DEFAULT_SCREEN_BRIGHTNESS, useScreenBrightness } from '../services/screenBrightness';

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? React.useLayoutEffect : React.useEffect;

interface DashboardLayoutProps {
  activePage: PageKey;
  user: UserProfile;
  customers: CustomerRecord[];
  applications: ApplicationRecord[];
  transactions: TransactionRecord[];
  notifications: NotificationItem[];
  mobileMenuOpen: boolean;
  theme: 'light' | 'dark';
  logoSrc?: string | null;
  sessionExpiresAt?: string | null;
  sessionRememberMe?: boolean;
  onChangeTheme: (theme: 'light' | 'dark') => void;
  onChangeLanguage: (lang: LanguageCode) => void;
  onSetMobileMenuOpen: (open: boolean) => void;
  onNavigate: (page: PageKey) => void;
  onOpenQuickCreate: (mode: QuickCreateMode) => void;
  onSelectApplication: (app: ApplicationRecord) => void;
  onMarkAllRead: () => void;
  onRequestLogout: () => void;
  children: React.ReactNode;
}

export const DashboardLayout: React.FC<DashboardLayoutProps> = ({
  activePage,
  user,
  customers,
  applications,
  transactions,
  notifications,
  mobileMenuOpen,
  theme,
  logoSrc,
  sessionExpiresAt,
  sessionRememberMe,
  onChangeTheme,
  onChangeLanguage,
  onSetMobileMenuOpen,
  onNavigate,
  onOpenQuickCreate,
  onSelectApplication,
  onMarkAllRead,
  onRequestLogout,
  children,
}) => {
  const cloudSync = useCloudSync();
  const { brightness } = useScreenBrightness();
  const [commandInput, setCommandInput] = useState('');

  const handleCommandSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const q = commandInput.trim().toLowerCase();
    if (!q) return;
    if (q.includes('annapurna') || q.includes('ration')) onNavigate('annapurna-yojana');
    else if (q.includes('wbsedcl') || q.includes('electric') || q.includes('bill')) onNavigate('wbsedcl-billing');
    else if (q.includes('customer') || q.includes('crm')) onNavigate('customers');
    else if (q.includes('appoint') || q.includes('book')) onNavigate('appointments');
    else if (q.includes('app')) onNavigate('applications');
    else if (q.includes('report')) onNavigate('reports');
    else if (q.includes('setting')) onNavigate('settings');
    else onNavigate('dashboard');
    setCommandInput('');
  };

  useIsomorphicLayoutEffect(() => {
    if (typeof document === 'undefined') return;
    const overlays = Array.from(
      document.querySelectorAll<HTMLElement>('[data-testid="mun-brightness-overlay"]')
    );
    if (overlays.length === 0) return;

    const [primary, ...duplicates] = overlays;
    duplicates.forEach((dup) => {
      dup.style.display = 'none';
      dup.setAttribute('data-brightness-duplicate', 'true');
    });

    if (brightness !== DEFAULT_SCREEN_BRIGHTNESS) {
      primary.style.display = '';
      primary.style.backdropFilter = 'none';
      primary.style.setProperty('-webkit-backdrop-filter', 'none');
      if (brightness < DEFAULT_SCREEN_BRIGHTNESS) {
        const dimAlpha = ((DEFAULT_SCREEN_BRIGHTNESS - brightness) / 100).toFixed(3);
        primary.style.backgroundColor = `rgba(0, 0, 0, ${dimAlpha})`;
        primary.style.mixBlendMode = 'normal';
        primary.setAttribute('data-brightness-mode', 'dim-scrim');
      } else {
        const boostAlpha = (((brightness - DEFAULT_SCREEN_BRIGHTNESS) / 100) * 0.45).toFixed(3);
        primary.style.backgroundColor = `rgba(255, 255, 255, ${boostAlpha})`;
        primary.style.mixBlendMode = 'screen';
        primary.setAttribute('data-brightness-mode', 'brighten-screen');
      }
    }

    return () => {
      overlays.forEach((el) => {
        el.style.display = '';
        el.style.backdropFilter = '';
        el.style.removeProperty('-webkit-backdrop-filter');
        el.style.backgroundColor = '';
        el.style.mixBlendMode = '';
        el.removeAttribute('data-brightness-mode');
        el.removeAttribute('data-brightness-duplicate');
      });
    };
  }, [brightness]);

  const unreadNotifications = notifications.filter((n) => !n.isRead).length;
  const remainingMinutes = sessionExpiresAt
    ? Math.max(0, Math.ceil((Date.parse(sessionExpiresAt) - Date.now()) / 60000))
    : null;
  const showExpiryWarning = remainingMinutes !== null && remainingMinutes <= 10;

  return (
    <div className="erp-shell h-dvh min-h-0 overflow-hidden print:h-auto print:overflow-visible flex bg-[#EFF4FB] dark:bg-[#070D1F] text-[#0B132B] dark:text-slate-100 transition-colors">
      <ScreenBrightnessOverlay />
      <Sidebar
        activePage={activePage}
        user={user}
        onNavigate={onNavigate}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => onSetMobileMenuOpen(false)}
        unreadNotifications={unreadNotifications}
        logoSrc={logoSrc}
      />

      <div className="flex-1 flex flex-col min-w-0 min-h-0">
        <TopNavbar
          activePage={activePage}
          user={user}
          customers={customers}
          applications={applications}
          transactions={transactions}
          notifications={notifications}
          theme={theme}
          onChangeTheme={onChangeTheme}
          onChangeLanguage={onChangeLanguage}
          onOpenMobileMenu={() => onSetMobileMenuOpen(true)}
          onNavigate={onNavigate}
          onOpenQuickCreate={onOpenQuickCreate}
          onSelectApplication={onSelectApplication}
          onMarkAllRead={onMarkAllRead}
          logoSrc={logoSrc}
          onRequestLogout={onRequestLogout}
        />

        {user.role !== 'CUSTOMER' && (
          <div className="no-print bg-white dark:bg-[#0B132B] border-b border-slate-200 dark:border-slate-800 px-4 sm:px-6 lg:px-8 h-9 flex items-center gap-3 overflow-x-auto whitespace-nowrap">
            <form onSubmit={handleCommandSubmit} className="flex items-center gap-2 min-w-[220px] flex-1 max-w-md">
              <Sparkles className="h-3.5 w-3.5 text-[#0D2A6C] dark:text-blue-400 shrink-0" />
              <input
                type="text"
                aria-label="Quick command bar"
                value={commandInput}
                onChange={(e) => setCommandInput(e.target.value)}
                placeholder="Quick command: CRM, WBSEDCL, Annapurna, Appointments..."
                className="flex-1 min-w-0 bg-transparent text-xs text-[#0B132B] dark:text-slate-100 placeholder:text-slate-400 focus:outline-none"
              />
              {commandInput.trim() && (
                <button
                  type="submit"
                  aria-label="Run command"
                  className="text-[#0D2A6C] dark:text-blue-300 hover:underline text-[11px] font-semibold inline-flex items-center gap-0.5 cursor-pointer shrink-0"
                >
                  Go <ArrowRight className="h-3 w-3" />
                </button>
              )}
            </form>
            <div className="hidden md:flex items-center gap-2 text-[11px] shrink-0">
              {(
                [
                  { label: 'CRM', page: 'customers' },
                  { label: 'Appointments', page: 'appointments' },
                  { label: 'Annapurna', page: 'annapurna-yojana' },
                  { label: 'WBSEDCL', page: 'wbsedcl-billing' },
                ] as Array<{ label: string; page: PageKey }>
              ).map((item) => (
                <button
                  key={item.page}
                  type="button"
                  onClick={() => onNavigate(item.page)}
                  className={`px-2 py-0.5 rounded border transition-colors cursor-pointer ${
                    activePage === item.page
                      ? 'bg-[#0D2A6C] text-white border-[#0D2A6C]'
                      : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-[#F4F6FA] dark:hover:bg-[#0D2A6C]/40'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>
        )}

        {showExpiryWarning && (
          <div className="no-print bg-amber-50 dark:bg-amber-950/50 border-b border-amber-200 dark:border-amber-900 px-4 sm:px-6 lg:px-8 py-2 text-xs text-amber-900 dark:text-amber-200 flex items-center justify-between gap-2">
            <span>
              Security Notice: Your session expires in{' '}
              <strong className="font-mono">{remainingMinutes} minute(s)</strong>
              {sessionRememberMe ? ' (240-min Remember Me maximum).' : '.'} Save pending work before automatic logout.
            </span>
            <button
              type="button"
              onClick={() => onNavigate('sessions')}
              className="font-semibold underline cursor-pointer shrink-0"
            >
              Manage Session
            </button>
          </div>
        )}

        {cloudSync.status === 'offline' && (
          <div className="no-print border-b px-4 sm:px-6 lg:px-8 py-2 text-xs flex flex-wrap items-center justify-between gap-2 bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-900 text-amber-900 dark:text-amber-200">
            <span>
              Offline Mode: Internet connection lost. Reconnect before saving records.
            </span>
          </div>
        )}

        {cloudSync.status === 'error' && cloudSync.errorMessage && (
          <div className="no-print border-b px-4 sm:px-6 lg:px-8 py-2 text-xs flex flex-wrap items-center justify-between gap-2 bg-[#E61C24]/5 dark:bg-[#E61C24]/15 border-[#E61C24]/25 dark:border-[#E61C24]/40 text-[#E61C24] dark:text-red-200">
            <span>Cloud Sync Notice: {cloudSync.errorMessage}</span>
          </div>
        )}

        <div className="flex-1 min-h-0 overflow-y-auto print:overflow-visible flex flex-col">
        <HeroWorkspaceHeader
          activePage={activePage}
          user={user}
          onNavigate={onNavigate}
        />
        <main className="min-w-0 flex-1 px-4 sm:px-6 lg:px-8 py-5 max-w-[1440px] w-full mx-auto">
          {children}
        </main>

        <footer className="no-print border-t border-[#12337A] px-4 sm:px-6 lg:px-8 py-3 text-xs text-blue-100/85 flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-gradient-to-r from-[#06143D] via-[#081C52] to-[#06143D]">
          <span className="tabular-nums">
            <strong className="font-bold text-white">MUN COMPUTER ERP</strong> · v{BRAND.version} · Updated {BRAND.builtAtLabel}
            {remainingMinutes !== null ? ` · Session TTL: ${remainingMinutes}m` : ''}
          </span>
          <span>
            {BRAND.copyright}{' '}
            <a
              href={BRAND.websiteUrl}
              className="hover:underline text-blue-300 font-medium"
            >
              www.muncomputer.org
            </a>{' '}
            · All rights reserved.
          </span>
        </footer>
        </div>
      </div>
    </div>
  );
};
