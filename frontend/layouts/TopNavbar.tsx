import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bell,
  ChevronDown,
  ChevronRight,
  Cloud,
  CloudOff,
  Globe,
  Laptop,
  LogOut,
  Menu,
  Moon,
  Plus,
  RefreshCw,
  Search,
  Settings,
  SlidersHorizontal,
  Sun,
  User,
} from 'lucide-react';
import { BrandLogo } from '../components/BrandLogo';
import { Dropdown, DropdownMenuItem } from '../components/Dropdown';
import { HeaderBrightnessControl } from '../components/ScreenBrightnessControl';
import {
  ApplicationRecord,
  CustomerRecord,
  GlobalSearchResult,
  NotificationItem,
  PageKey,
  TransactionRecord,
  UserProfile,
} from '../modules/types';
import { SIDEBAR_NAV_ITEMS } from '../modules/navigation';
import { QuickCreateMode } from '../components/QuickCreateModal';
import { formatCurrency } from '../services/apiClient';
import { LanguageCode, useLanguage } from '../i18n/translations';
import { useCloudSync } from '../services/cloudSync';

interface TopNavbarProps {
  activePage: PageKey;
  user: UserProfile;
  customers: CustomerRecord[];
  applications: ApplicationRecord[];
  transactions: TransactionRecord[];
  notifications: NotificationItem[];
  theme: 'light' | 'dark';
  onChangeTheme: (theme: 'light' | 'dark') => void;
  onChangeLanguage: (lang: LanguageCode) => void;
  onOpenMobileMenu: () => void;
  onNavigate: (page: PageKey) => void;
  onOpenQuickCreate: (mode: QuickCreateMode) => void;
  onSelectApplication: (app: ApplicationRecord) => void;
  onMarkAllRead: () => void;
  logoSrc?: string | null;
  onRequestLogout: () => void;
}

export const TopNavbar: React.FC<TopNavbarProps> = ({
  activePage,
  user,
  customers,
  applications,
  transactions,
  notifications,
  theme,
  onChangeTheme,
  onChangeLanguage,
  onOpenMobileMenu,
  onNavigate,
  onOpenQuickCreate,
  onSelectApplication,
  onMarkAllRead,
  logoSrc,
  onRequestLogout,
}) => {
  const { language, t } = useLanguage();
  const cloudSync = useCloudSync();
  const [searchQuery, setSearchQuery] = useState('');
  const [searchFocused, setSearchFocused] = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const [quickAddOpen, setQuickAddOpen] = useState(false);
  const searchRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const userMenuRef = useRef<HTMLDivElement>(null);

  const currentNav = SIDEBAR_NAV_ITEMS.find((n) => n.id === activePage);
  const unreadCount = notifications.filter((n) => !n.isRead).length;

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (searchRef.current && !searchRef.current.contains(e.target as Node)) {
        setSearchFocused(false);
      }
      if (userMenuRef.current && !userMenuRef.current.contains(e.target as Node)) {
        setUserMenuOpen(false);
        setQuickAddOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setUserMenuOpen(true);
        setSearchFocused(true);
        setTimeout(() => searchInputRef.current?.focus(), 0);
      } else if (e.key === 'Escape') {
        if (quickAddOpen) {
          setQuickAddOpen(false);
        } else if (userMenuOpen) {
          setUserMenuOpen(false);
        }
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [quickAddOpen, userMenuOpen]);

  const searchResults = useMemo<GlobalSearchResult[]>(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return [];

    const results: GlobalSearchResult[] = [];

    SIDEBAR_NAV_ITEMS.forEach((nav) => {
      const allowed =
        user.role === 'CUSTOMER'
          ? nav.id === 'customer-portal' || nav.id === 'user-profile'
          : nav.id !== 'customer-portal' &&
            (nav.id !== 'csc-operators' || user.role === 'ADMIN' || user.role === 'MANAGER') &&
            (!nav.requiredPermission ||
              user.role === 'ADMIN' ||
              Boolean(user.permissions?.[nav.requiredPermission]));
      const localized = t.navLabels[nav.id] ?? nav.label;
      if (
        allowed &&
        (nav.label.toLowerCase().includes(q) ||
          localized.toLowerCase().includes(q) ||
          nav.description.toLowerCase().includes(q))
      ) {
        results.push({
          id: `page-${nav.id}`,
          type: 'Page',
          title: localized,
          subtitle: t.navGroups[nav.group] ?? nav.group,
          targetPage: nav.id,
        });
      }
    });

    applications.forEach((app) => {
      if (
        app.applicationNo.toLowerCase().includes(q) ||
        app.customerName.toLowerCase().includes(q) ||
        app.serviceName.toLowerCase().includes(q)
      ) {
        results.push({
          id: `app-${app.id}`,
          type: 'Application',
          title: `${app.applicationNo} — ${app.customerName}`,
          subtitle: `${app.serviceName} · ${app.status}`,
          targetPage: 'applications',
          recordId: app.id,
        });
      }
    });

    customers.forEach((cust) => {
      if (
        cust.fullName.toLowerCase().includes(q) ||
        cust.customerCode.toLowerCase().includes(q) ||
        cust.phone.toLowerCase().includes(q)
      ) {
        results.push({
          id: `cust-${cust.id}`,
          type: 'Customer',
          title: `${cust.fullName} (${cust.customerCode})`,
          subtitle: `${cust.segment} · ${cust.phone}`,
          targetPage: 'customers',
          recordId: cust.id,
        });
      }
    });

    if (user.role === 'ADMIN' || user.permissions?.['transactions.VIEW']) {
      transactions.forEach((txn) => {
        if (
          txn.referenceNo.toLowerCase().includes(q) ||
          txn.customerName.toLowerCase().includes(q)
        ) {
          results.push({
            id: `txn-${txn.id}`,
            type: 'Transaction',
            title: `${txn.referenceNo} — ${formatCurrency(txn.amount)}`,
            subtitle: `${txn.customerName} · ${txn.paymentMethod}`,
            targetPage: 'transactions',
            recordId: txn.id,
          });
        }
      });
    }

    return results.slice(0, 8);
  }, [searchQuery, applications, customers, transactions, user, t]);

  const handleSearchSelect = (res: GlobalSearchResult) => {
    setSearchQuery('');
    setSearchFocused(false);
    setUserMenuOpen(false);
    setQuickAddOpen(false);
    if (res.type === 'Application' && res.recordId) {
      const found = applications.find((a) => a.id === res.recordId);
      if (found) {
        onSelectApplication(found);
        return;
      }
    }
    onNavigate(res.targetPage);
  };

  const quickCreateItems: DropdownMenuItem[] = [
    {
      id: 'new-application',
      label: t.newApplication,
      onClick: () => onOpenQuickCreate('application'),
    },
    {
      id: 'new-customer',
      label: t.addCustomer,
      onClick: () => onOpenQuickCreate('customer'),
    },
    ...(user.role === 'ADMIN' || user.permissions?.['users.ADD']
      ? [
          {
            id: 'new-user',
            label: t.navLabels['add-user'] ?? 'Add User / Register Staff',
            onClick: () => onNavigate('add-user'),
          },
        ]
      : []),
  ];

  const userMenuItems: DropdownMenuItem[] = [
    {
      id: 'profile',
      label: t.navLabels['user-profile'] ?? 'My Profile & Password',
      icon: <User className="h-4 w-4" />,
      onClick: () => onNavigate('user-profile'),
    },
    {
      id: 'sessions',
      label: t.navLabels['sessions'] ?? 'Session Management',
      icon: <Laptop className="h-4 w-4" />,
      onClick: () => onNavigate('sessions'),
    },
    ...(user.role === 'ADMIN' || user.permissions?.['settings_proposal.VIEW']
      ? [
          {
            id: 'master-settings',
            label: t.navLabels['master-settings'] ?? 'Master Settings',
            icon: <SlidersHorizontal className="h-4 w-4" />,
            onClick: () => onNavigate('master-settings'),
          },
        ]
      : []),
    ...(user.role === 'ADMIN'
      ? [
          {
            id: 'system-settings',
            label: t.navLabels['settings'] ?? 'System Architecture',
            icon: <Settings className="h-4 w-4" />,
            onClick: () => onNavigate('settings'),
          },
        ]
      : []),
    {
      id: 'logout',
      label: t.signOut,
      icon: <LogOut className="h-4 w-4 text-[#E61C24]" />,
      onClick: onRequestLogout,
      danger: true,
      dividerAbove: true,
    },
  ];

  const currentPageLabel = t.navLabels[activePage] ?? currentNav?.label ?? t.navLabels.dashboard;
  const activeSyncUid = cloudSync.sessionUserId || user.firebaseUid || user.userId;
  const isHealthySync = cloudSync.status === 'connected' && Boolean(activeSyncUid);

  return (
    <header className="no-print h-16 bg-gradient-to-r from-[#06143D] via-[#0A225F] to-[#06143D] text-white border-b border-[#14307A] px-4 sm:px-6 flex items-center justify-between gap-3 shrink-0 sticky top-0 z-30">
      {/* Left: Menu Trigger + Mobile Brand Logo (hidden on desktop to avoid duplicating Sidebar logo) */}
      <div className="flex items-center gap-2.5 min-w-0">
        <button
          type="button"
          onClick={onOpenMobileMenu}
          aria-label="Open navigation menu"
          className="lg:hidden h-10 w-10 inline-flex items-center justify-center rounded-md border border-white/20 text-white hover:bg-white/10 cursor-pointer shrink-0"
        >
          <Menu className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={() => onNavigate(user.role === 'CUSTOMER' ? 'customer-portal' : 'dashboard')}
          aria-label="MUN COMPUTER Home"
          className="lg:hidden inline-flex items-center min-w-0 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 cursor-pointer"
        >
          <BrandLogo size="sm" showWordmark={false} logoSrc={logoSrc} />
        </button>
      </div>

      {/* Right: Notifications Bell + User Profile Dropdown */}
      <div className="flex items-center gap-2 shrink-0">
        <Dropdown
          align="right"
          widthClass="w-80"
          trigger={
            <button
              type="button"
              aria-label={t.notifications}
              className="relative h-9 w-9 inline-flex items-center justify-center rounded-md border border-white/15 bg-white/10 text-white hover:bg-white/20 cursor-pointer shrink-0"
            >
              <Bell className="h-4 w-4" />
              {unreadCount > 0 && (
                <span className="sr-only">{unreadCount} unread notifications</span>
              )}
              {unreadCount > 0 && (
                <span className="absolute -top-1 -right-1 h-4 min-w-4 px-1 rounded bg-[#E61C24] text-white text-[10px] font-mono tabular-nums flex items-center justify-center">
                  {unreadCount}
                </span>
              )}
            </button>
          }
          header={
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-[#0B132B] dark:text-white">
                {t.notifications}
              </span>
              {unreadCount > 0 && (
                <button
                  type="button"
                  onClick={onMarkAllRead}
                  className="text-xs text-[#0D2A6C] dark:text-blue-400 hover:underline cursor-pointer"
                >
                  {t.markAllRead}
                </button>
              )}
            </div>
          }
          customContent={
            <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-72 overflow-y-auto">
              {notifications.map((n) => (
                <button
                  key={n.id}
                  type="button"
                  onClick={() => onNavigate('notifications')}
                  className="w-full px-3.5 py-2.5 text-left hover:bg-slate-50 dark:hover:bg-[#0D2A6C]/30 cursor-pointer"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`text-xs font-medium ${
                        n.isRead
                          ? 'text-slate-600 dark:text-slate-400'
                          : 'text-[#0B132B] dark:text-white'
                      }`}
                    >
                      {n.title}
                    </span>
                    <span className="text-[11px] text-slate-400 shrink-0">
                      {n.createdAt}
                    </span>
                  </div>
                  <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 line-clamp-2">
                    {n.message}
                  </p>
                </button>
              ))}
            </div>
          }
        />

        {/* User Profile Trigger & Consolidated Utility Menu */}
        <div ref={userMenuRef} className="relative inline-block">
          <button
            type="button"
            aria-label="User account menu"
            aria-expanded={userMenuOpen}
            aria-haspopup="menu"
            onClick={() =>
              setUserMenuOpen((prev) => {
                if (prev) setQuickAddOpen(false);
                return !prev;
              })
            }
            className="h-9 pl-1.5 pr-2.5 inline-flex items-center gap-2 rounded-md border border-white/15 bg-white/10 hover:bg-white/20 cursor-pointer shrink-0"
          >
            <span className="h-6 w-6 rounded-full bg-white text-[#06143D] text-xs font-bold flex items-center justify-center shrink-0">
              {user.avatarInitials}
            </span>
            <div className="hidden sm:flex flex-col items-start leading-none text-left">
              <span className="text-xs font-semibold text-white whitespace-nowrap">
                {user.fullName}
              </span>
              <span className="text-[10px] text-blue-200/80 whitespace-nowrap">
                {user.role}
              </span>
            </div>
            <ChevronDown className="h-3.5 w-3.5 text-blue-200 shrink-0" />
          </button>

          {userMenuOpen && (
            <div
              role="menu"
              aria-label="Account and workspace controls"
              className="absolute right-0 left-auto z-40 mt-2 w-72 min-w-[288px] max-w-[calc(100vw-16px)] max-h-[80vh] overflow-y-auto bg-white dark:bg-[#0B132B] text-slate-800 dark:text-slate-200 border border-slate-200 dark:border-slate-800 rounded-lg shadow-lg py-1.5"
            >
              {/* Header Block */}
              <div className="px-3.5 py-2.5 border-b border-slate-100 dark:border-slate-800">
                <div className="text-sm font-semibold text-[#0B132B] dark:text-white truncate">
                  {user.fullName}
                </div>
                <div className="text-xs font-mono text-slate-600 dark:text-slate-300 mt-0.5">
                  {user.userId}
                </div>
                <div className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
                  {user.role} · {user.branch}
                </div>
              </div>

              {/* Moved Utility Controls */}
              <div className="px-3.5 py-2.5 space-y-2.5">
                {/* Workspace / Breadcrumb Label */}
                <div className="flex items-center gap-1.5 text-xs min-w-0">
                  <span className="text-slate-500 dark:text-slate-400 whitespace-nowrap">
                    {t.workspace}
                  </span>
                  <span className="text-slate-400 dark:text-slate-500" aria-hidden="true">
                    /
                  </span>
                  <span className="font-semibold text-[#0B132B] dark:text-white truncate">
                    {currentPageLabel}
                  </span>
                </div>

                {/* Cloud Auth Active Status Pill */}
                {cloudSync.appAuthenticated && (
                  <button
                    type="button"
                    onClick={() => {
                      if (cloudSync.status === 'error' || !activeSyncUid) {
                        if (typeof window !== 'undefined') {
                          window.dispatchEvent(new CustomEvent('mun:cloud-reconnected'));
                        }
                      }
                    }}
                    title={
                      isHealthySync
                        ? 'Cloud Auth Active — Real-time Cloud Firestore synchronization connected'
                        : cloudSync.status === 'syncing'
                          ? 'Synchronizing changes with Cloud Firestore'
                          : cloudSync.errorMessage || 'Connecting to Cloud Firestore'
                    }
                    className={`w-full h-8 px-2.5 inline-flex items-center gap-1.5 rounded-md border text-xs font-medium whitespace-nowrap transition-colors ${
                      isHealthySync
                        ? 'border-emerald-200 dark:border-emerald-400/35 bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-200'
                        : cloudSync.status === 'syncing' || cloudSync.status === 'connecting'
                          ? 'border-blue-200 dark:border-blue-300/35 bg-blue-50 dark:bg-blue-500/20 text-blue-700 dark:text-blue-100'
                          : cloudSync.status === 'offline'
                            ? 'border-slate-200 dark:border-white/20 bg-slate-100 dark:bg-white/10 text-slate-700 dark:text-slate-200'
                            : 'border-red-200 dark:border-red-400/45 bg-red-50 dark:bg-red-500/20 text-red-700 dark:text-red-200 cursor-pointer'
                    }`}
                  >
                    {cloudSync.status === 'syncing' || cloudSync.status === 'connecting' ? (
                      <RefreshCw className="h-3.5 w-3.5 animate-spin shrink-0" />
                    ) : cloudSync.status === 'offline' || cloudSync.status === 'disabled' ? (
                      <CloudOff className="h-3.5 w-3.5 shrink-0" />
                    ) : (
                      <Cloud className="h-3.5 w-3.5 shrink-0" />
                    )}
                    <span className="truncate">
                      {cloudSync.status === 'syncing'
                        ? 'Syncing...'
                        : cloudSync.status === 'connecting'
                          ? 'Connecting...'
                          : cloudSync.status === 'offline'
                            ? 'Offline'
                            : cloudSync.status === 'disabled'
                              ? 'Config Needed'
                              : cloudSync.status === 'error'
                                ? 'Sync Error'
                                : activeSyncUid
                                  ? 'Cloud Auth Active'
                                  : 'Connecting...'}
                    </span>
                  </button>
                )}

                {/* Compact Theme Toggle + Language Switcher Row */}
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => onChangeTheme(theme === 'dark' ? 'light' : 'dark')}
                    aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
                    title={theme === 'dark' ? t.lightMode : t.darkMode}
                    className="h-8 px-2.5 inline-flex items-center gap-1.5 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-white/10 text-slate-800 dark:text-white hover:bg-slate-100 dark:hover:bg-white/20 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {theme === 'dark' ? (
                      <>
                        <Sun className="h-3.5 w-3.5 shrink-0" />
                        <span>{t.lightMode}</span>
                      </>
                    ) : (
                      <>
                        <Moon className="h-3.5 w-3.5 shrink-0" />
                        <span>{t.darkMode}</span>
                      </>
                    )}
                  </button>

                  <div
                    role="group"
                    aria-label="Language switcher"
                    className="inline-flex items-center border border-slate-200 dark:border-white/15 rounded-md overflow-hidden bg-slate-50 dark:bg-white/10 shrink-0"
                  >
                    <span className="px-1.5 text-slate-500 dark:text-blue-200/80 inline-flex items-center">
                      <Globe className="h-3.5 w-3.5" />
                    </span>
                    {(
                      [
                        { code: 'en', short: 'EN' },
                        { code: 'bn', short: 'বাংলা' },
                        { code: 'hi', short: 'हि' },
                      ] as Array<{ code: LanguageCode; short: string }>
                    ).map((item) => {
                      const active = language === item.code;
                      return (
                        <button
                          key={item.code}
                          type="button"
                          onClick={() => onChangeLanguage(item.code)}
                          className={`h-8 px-2 text-xs font-medium whitespace-nowrap transition-colors cursor-pointer ${
                            active
                              ? 'bg-[#0D2A6C] text-white dark:bg-white dark:text-[#06143D] font-semibold'
                              : 'text-slate-700 dark:text-blue-100 hover:bg-slate-200/70 dark:hover:bg-slate-700/70'
                          }`}
                        >
                          {item.short}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Global Search inside menu */}
                <div ref={searchRef} className="relative">
                  <Search
                    className="h-3.5 w-3.5 text-slate-400 dark:text-blue-200/75 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                    aria-hidden="true"
                  />
                  <input
                    ref={searchInputRef}
                    type="search"
                    value={searchQuery}
                    onFocus={() => setSearchFocused(true)}
                    onChange={(e) => {
                      setSearchQuery(e.target.value);
                      setSearchFocused(true);
                    }}
                    placeholder={t.searchPlaceholder}
                    aria-label="Global search"
                    className="w-full h-8 pl-8 pr-12 text-xs bg-slate-50 dark:bg-[#070D1F] border border-slate-200 dark:border-slate-700 rounded-md text-[#0B132B] dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-[#0D2A6C] dark:focus:border-blue-400 transition-colors"
                  />
                  <kbd className="pointer-events-none absolute right-1.5 top-1/2 -translate-y-1/2 inline-flex items-center px-1 py-0.5 rounded bg-slate-200/70 dark:bg-white/10 text-[9px] font-mono text-slate-600 dark:text-blue-100/90 border border-slate-300/70 dark:border-white/15">
                    Ctrl+K
                  </kbd>

                  {searchFocused && searchQuery.trim().length > 0 && (
                    <div className="mt-1.5 bg-white dark:bg-[#070D1F] border border-slate-200 dark:border-slate-700 rounded-md overflow-hidden">
                      {searchResults.length === 0 ? (
                        <div className="px-3 py-2.5 text-xs text-slate-500 dark:text-slate-400">
                          No matching records found for “{searchQuery}”.
                        </div>
                      ) : (
                        <ul className="divide-y divide-slate-100 dark:divide-slate-800 max-h-48 overflow-y-auto">
                          {searchResults.map((res) => (
                            <li key={res.id}>
                              <button
                                type="button"
                                onClick={() => handleSearchSelect(res)}
                                className="w-full px-3 py-2 text-left hover:bg-slate-50 dark:hover:bg-[#0D2A6C]/30 flex items-center justify-between gap-2 cursor-pointer"
                              >
                                <div className="min-w-0">
                                  <div className="text-xs font-medium text-[#0B132B] dark:text-slate-100 truncate">
                                    {res.title}
                                  </div>
                                  <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                                    {res.subtitle}
                                  </div>
                                </div>
                                <span className="text-[10px] font-medium text-slate-500 dark:text-slate-400 shrink-0">
                                  {res.type}
                                </span>
                              </button>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}
                </div>

                {/* Quick Add Expandable Action */}
                {user.role !== 'CUSTOMER' && (
                  <div className="space-y-1.5">
                    <button
                      type="button"
                      aria-expanded={quickAddOpen}
                      onClick={() => setQuickAddOpen((prev) => !prev)}
                      className="w-full h-8 px-2.5 inline-flex items-center justify-between gap-2 rounded-md border border-[#9E0B22] bg-gradient-to-b from-[#EF233C] to-[#C8102E] text-white text-xs font-medium shadow-sm cursor-pointer hover:brightness-105 transition"
                    >
                      <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                        <Plus className="h-3.5 w-3.5 shrink-0" />
                        <span>{t.quickAdd}</span>
                      </span>
                      <ChevronRight
                        className={`h-3.5 w-3.5 opacity-90 transition-transform ${
                          quickAddOpen ? 'rotate-90' : ''
                        }`}
                      />
                    </button>

                    {quickAddOpen && (
                      <div className="rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#070D1F] py-1">
                        {quickCreateItems.map((item) => (
                          <button
                            key={item.id}
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setQuickAddOpen(false);
                              setUserMenuOpen(false);
                              item.onClick();
                            }}
                            className="w-full px-3 py-1.5 text-left text-xs font-medium text-slate-800 dark:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-[#0D2A6C]/80 hover:text-[#0B132B] dark:hover:text-white transition-colors cursor-pointer"
                          >
                            {item.label}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* Screen Brightness Control */}
                <div className="flex items-center justify-end">
                  <HeaderBrightnessControl />
                </div>
              </div>

              {/* Subtle Divider before Navigation / Account Actions */}
              <div className="my-1 border-t border-slate-200 dark:border-slate-800" />

              {userMenuItems.map((item) => (
                <React.Fragment key={item.id}>
                  {item.dividerAbove && (
                    <div className="my-1 border-t border-slate-100 dark:border-slate-800" />
                  )}
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setQuickAddOpen(false);
                      setUserMenuOpen(false);
                      item.onClick();
                    }}
                    className={`w-full flex items-center gap-2.5 px-3.5 py-2 text-left text-sm transition-colors cursor-pointer ${
                      item.danger
                        ? 'text-[#E61C24] hover:bg-[#E61C24]/5 dark:text-red-400 dark:hover:bg-red-950/40'
                        : 'text-slate-800 hover:bg-[#F4F6FA] hover:text-[#0B132B] dark:text-slate-200 dark:hover:bg-[#0D2A6C]/90 dark:hover:text-white'
                    }`}
                  >
                    {item.icon && (
                      <span className="shrink-0 text-slate-500 dark:text-slate-400">{item.icon}</span>
                    )}
                    <span className="truncate">{item.label}</span>
                  </button>
                </React.Fragment>
              ))}
            </div>
          )}
        </div>
      </div>
    </header>
  );
};
