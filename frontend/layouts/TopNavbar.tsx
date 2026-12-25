import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bell,
  ChevronDown,
  Cloud,
  CloudOff,
  CreditCard,
  FilePlus2,
  Globe,
  Laptop,
  LogOut,
  Menu,
  Moon,
  Receipt,
  RefreshCw,
  Search,
  Settings,
  SlidersHorizontal,
  Sun,
  User,
  UserPlus,
  X,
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
import {
  NavSubItemConfig,
  SIDEBAR_NAV_ITEMS,
  SIDEBAR_SUBMENUS,
} from '../modules/navigation';
import { QuickCreateMode } from '../components/QuickCreateModal';
import { formatCurrency } from '../services/apiClient';
import { LanguageCode, useLanguage } from '../i18n/translations';
import { useCloudSync } from '../services/cloudSync';
import { cacheUiPrefs } from '../services/firebase';
import { financeApi } from '../services/financeApi';
import { lpgApi, type LpgConnectionSearchRow } from '../services/lpgApi';
import {
  API_SYNC_TOPICS,
  hasActiveApiSession,
  subscribeApiResource,
} from '../services/realtimeApiSync';

function normalizePhoneDigits(raw: string): string {
  const digits = String(raw || '').replace(/\D+/g, '');
  if (digits.length > 10 && digits.startsWith('91')) {
    return digits.slice(2);
  }
  if (digits.length > 10 && digits.startsWith('0')) {
    return digits.slice(1);
  }
  return digits;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (target.isContentEditable) return true;
  return Boolean(target.closest('[contenteditable="true"]'));
}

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
  onToggleDesktopSidebar?: () => void;
  onNavigate: (page: PageKey) => void;
  onNavigateSubmenu?: (page: PageKey, subItem: NavSubItemConfig) => void;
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
  onToggleDesktopSidebar,
  onNavigate,
  onNavigateSubmenu,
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
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const [searchEmployees, setSearchEmployees] = useState<any[]>([]);
  const [searchPayrollRuns, setSearchPayrollRuns] = useState<any[]>([]);
  const [searchLpgConnections, setSearchLpgConnections] = useState<LpgConnectionSearchRow[]>([]);
  const searchRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const mobileSearchInputRef = useRef<HTMLInputElement>(null);
  const userMenuRef = useRef<HTMLDivElement>(null);

  const currentNav = SIDEBAR_NAV_ITEMS.find((n) => n.id === activePage);
  const unreadCount = notifications.filter((n) => !n.isRead).length;

  useEffect(() => {
    if (user.role === 'CUSTOMER' || !hasActiveApiSession()) {
      setSearchEmployees([]);
      setSearchPayrollRuns([]);
      return;
    }
    const canViewHr =
      user.role === 'ADMIN' ||
      user.role === 'MANAGER' ||
      Boolean(user.permissions?.['employees.VIEW']) ||
      Boolean(user.permissions?.['finance_engine.VIEW']);
    if (!canViewHr) {
      setSearchEmployees([]);
      setSearchPayrollRuns([]);
      return;
    }
    return subscribeApiResource<{ employees: any[]; payrollRuns: any[] }>(
      [API_SYNC_TOPICS.employees, API_SYNC_TOPICS.payroll, API_SYNC_TOPICS.finance],
      async () => {
        const res = await financeApi.getEmployees();
        return {
          employees: Array.isArray(res.data?.employees) ? res.data.employees : [],
          payrollRuns: Array.isArray(res.data?.payrollRuns) ? res.data.payrollRuns : [],
        };
      },
      (data) => {
        setSearchEmployees(data.employees);
        setSearchPayrollRuns(data.payrollRuns);
      },
      () => {
        // Silent background preload failure so header stays non-blocking
      }
    );
  }, [user.role, user.permissions, cloudSync.appAuthenticated]);

  useEffect(() => {
    if (user.role === 'CUSTOMER' || !hasActiveApiSession()) {
      setSearchLpgConnections([]);
      return;
    }
    return subscribeApiResource<LpgConnectionSearchRow[]>(
      [API_SYNC_TOPICS.lpg, API_SYNC_TOPICS.customers],
      async () => lpgApi.listConnections(),
      (rows) => {
        setSearchLpgConnections(Array.isArray(rows) ? rows : []);
      },
      () => {
        // Non-blocking preload failure for header global search
      },
      { resourceKey: 'header-lpg-search', pollIntervalMs: 30_000 }
    );
  }, [user.role, cloudSync.appAuthenticated]);

  useEffect(() => {
    const focusSearch = () => {
      const isCompact =
        typeof window !== 'undefined' && window.matchMedia('(max-width: 767px)').matches;
      setUserMenuOpen(false);
      if (isCompact) {
        setMobileSearchOpen(true);
        setTimeout(() => mobileSearchInputRef.current?.focus(), 0);
      } else {
        setSearchFocused(true);
        setTimeout(() => searchInputRef.current?.focus(), 0);
      }
    };

    const handleClickOutside = (e: MouseEvent) => {
      if (searchRef.current && !searchRef.current.contains(e.target as Node)) {
        setSearchFocused(false);
      }
      if (userMenuRef.current && !userMenuRef.current.contains(e.target as Node)) {
        setUserMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        focusSearch();
      } else if (
        e.key === '/' &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        !isEditableTarget(e.target)
      ) {
        e.preventDefault();
        focusSearch();
      } else if (e.key === 'Escape') {
        if (mobileSearchOpen) setMobileSearchOpen(false);
        if (searchFocused) {
          setSearchFocused(false);
          searchInputRef.current?.blur();
        }
        if (userMenuOpen) setUserMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [userMenuOpen, mobileSearchOpen, searchFocused]);

  const searchResults = useMemo<GlobalSearchResult[]>(() => {
    const raw = searchQuery.trim();
    const q = raw.toLowerCase();
    if (!q) return [];
    const qPhone = normalizePhoneDigits(raw);
    const hasPhoneDigits = qPhone.length >= 3 && /^[\d\s+\-()]+$/.test(raw);

    const ranked: Array<{ tier: number; item: GlobalSearchResult }> = [];
    const pushIfMatch = (
      item: GlobalSearchResult,
      primaryIds: Array<string | undefined | null>,
      titles: Array<string | undefined | null>,
      extras: Array<string | undefined | null>,
      phones: Array<string | undefined | null> = []
    ) => {
      const idsLower = primaryIds.map((v) => String(v || '').trim().toLowerCase()).filter(Boolean);
      const titlesLower = titles.map((v) => String(v || '').trim().toLowerCase()).filter(Boolean);
      const extrasLower = extras.map((v) => String(v || '').trim().toLowerCase()).filter(Boolean);
      const phonesNorm = phones.map((v) => normalizePhoneDigits(String(v || ''))).filter(Boolean);

      if (
        idsLower.some((id) => id === q) ||
        (hasPhoneDigits && phonesNorm.some((p) => p === qPhone))
      ) {
        ranked.push({ tier: 0, item });
        return;
      }
      if (
        idsLower.some((id) => id.startsWith(q)) ||
        titlesLower.some((tStr) => tStr.startsWith(q)) ||
        (hasPhoneDigits && phonesNorm.some((p) => p.startsWith(qPhone)))
      ) {
        ranked.push({ tier: 1, item });
        return;
      }
      if (
        idsLower.some((id) => id.includes(q)) ||
        titlesLower.some((tStr) => tStr.includes(q)) ||
        extrasLower.some((ex) => ex.includes(q)) ||
        (hasPhoneDigits && phonesNorm.some((p) => p.includes(qPhone)))
      ) {
        ranked.push({ tier: 2, item });
      }
    };

    // 1. Sidebar Modules & Tabs
    SIDEBAR_NAV_ITEMS.forEach((nav) => {
      const allowed =
        user.role === 'CUSTOMER'
          ? nav.id === 'customer-portal' || nav.id === 'user-profile'
          : nav.id !== 'customer-portal' &&
            (nav.id !== 'csc-operators' || user.role === 'ADMIN' || user.role === 'MANAGER') &&
            (nav.id === 'manage-notices'
              ? user.role === 'ADMIN' ||
                user.role === 'MANAGER' ||
                Boolean(user.permissions?.['settings.EDIT'])
              : !nav.requiredPermission ||
                user.role === 'ADMIN' ||
                Boolean(user.permissions?.[nav.requiredPermission]));
      if (!allowed) return;
      const localized = t.navLabels[nav.id] ?? nav.label;
      pushIfMatch(
        {
          id: `page-${nav.id}`,
          type: 'Page',
          title: localized,
          subtitle: t.navGroups[nav.group] ?? nav.group,
          targetPage: nav.id,
        },
        [nav.id],
        [localized, nav.label],
        [nav.description, nav.group]
      );

      const submenus = SIDEBAR_SUBMENUS[nav.id];
      if (submenus && user.role !== 'CUSTOMER') {
        submenus.forEach((sub) => {
          if (sub.adminOnly && user.role !== 'ADMIN') return;
          if (sub.managerOrAdminOnly && user.role !== 'ADMIN' && user.role !== 'MANAGER') return;
          if (
            sub.requiredPermission &&
            user.role !== 'ADMIN' &&
            !user.permissions?.[sub.requiredPermission]
          ) {
            return;
          }
          pushIfMatch(
            {
              id: `sub-${nav.id}-${sub.key}`,
              type: 'Page',
              title: `${localized} — ${sub.label}`,
              subtitle: `Tab · ${t.navGroups[nav.group] ?? nav.group}`,
              targetPage: nav.id,
              submenuKey: sub.key,
            },
            [sub.key],
            [sub.label, `${localized} ${sub.label}`],
            [nav.label, nav.group]
          );
        });
      }
    });

    // 2. Customers (Name, Mobile/Phone normalized, Customer Code MCC-...)
    customers.forEach((cust) => {
      pushIfMatch(
        {
          id: `cust-${cust.id}`,
          type: 'Customer',
          title: `${cust.fullName} (${cust.customerCode})`,
          subtitle: `${cust.segment} · ${cust.phone}`,
          targetPage: 'customers',
          recordId: cust.id,
          recordCode: cust.customerCode,
        },
        [cust.customerCode],
        [cust.fullName],
        [cust.email, cust.segment, cust.status, cust.phone, cust.lpgProfile?.consumerNumber, cust.lpgProfile?.lpgId, cust.lpgProfile?.svNumber],
        [cust.phone]
      );
    });

    // 3. Applications / Work Refs (MCA-..., Service Name, Customer Name)
    applications.forEach((app) => {
      pushIfMatch(
        {
          id: `app-${app.id}`,
          type: 'Application',
          title: `${app.applicationNo} — ${app.customerName}`,
          subtitle: `${app.serviceName} · ${app.status}`,
          targetPage: 'applications',
          recordId: app.id,
          recordCode: app.applicationNo,
        },
        [app.applicationNo, app.customerCode],
        [app.customerName, app.serviceName],
        [app.status]
      );
    });

    // 4. Transactions / Receipts (MCR-..., Customer Name, Payment Method)
    if (user.role === 'ADMIN' || user.permissions?.['transactions.VIEW']) {
      transactions.forEach((txn) => {
        pushIfMatch(
          {
            id: `txn-${txn.id}`,
            type: 'Transaction',
            title: `${txn.referenceNo} — ${formatCurrency(txn.amount)}`,
            subtitle: `${txn.customerName} · ${txn.paymentMethod}`,
            targetPage: 'transactions',
            recordId: txn.id,
            recordCode: txn.referenceNo,
          },
          [txn.referenceNo],
          [txn.customerName],
          [txn.paymentMethod, txn.status]
        );
      });
    }

    // 5. Employees (EMP-001, Name, Mobile, Department, Designation)
    if (user.role !== 'CUSTOMER') {
      searchEmployees.forEach((emp) => {
        pushIfMatch(
          {
            id: `emp-${emp.empId}`,
            type: 'Employee',
            title: `${emp.fullName} (${emp.empId})`,
            subtitle: `${emp.designation || 'Staff'} · ${emp.department || 'Operations'}${emp.mobile ? ` · ${emp.mobile}` : ''}`,
            targetPage: 'employees',
            submenuKey: 'employeeMgmt',
            recordCode: emp.empId,
          },
          [emp.empId, emp.userId],
          [emp.fullName],
          [emp.designation, emp.department, emp.status, emp.mobile],
          [emp.mobile]
        );
      });

      // 6. Payroll Batches (PAY-0001) & GL Vouchers (MC-PR-2026-00001 / Reversal / Expense)
      searchPayrollRuns.forEach((run) => {
        const runTitle = `${run.runId} — Month ${run.monthCode}`;
        const runSubtitle = `${run.status || 'Paid'} · Net ${formatCurrency(Number(run.netPayableTotal || 0))} · GL ${run.voucherNo}`;
        pushIfMatch(
          {
            id: `pay-${run.runId}`,
            type: 'Payroll',
            title: runTitle,
            subtitle: runSubtitle,
            targetPage: 'employees',
            submenuKey: 'payroll',
            recordCode: run.runId,
          },
          [run.runId],
          [run.runId, `Payroll ${run.monthCode}`],
          [run.monthCode, run.status, run.voucherNo, run.reversalVoucherNo, run.expenseVoucherNo]
        );

        const voucherRefs = [
          run.voucherNo,
          run.reversalVoucherNo,
          run.expenseVoucherNo,
        ].filter(Boolean) as string[];
        voucherRefs.forEach((vNo) => {
          pushIfMatch(
            {
              id: `vch-${run.runId}-${vNo}`,
              type: 'Voucher',
              title: `${vNo} — Payroll ${run.runId}`,
              subtitle: `GL / Expense Voucher · ${run.monthCode} · ${run.status || 'Paid'}`,
              targetPage: 'employees',
              submenuKey: 'payroll',
              recordCode: vNo,
            },
            [vNo],
            [vNo],
            [run.runId, run.monthCode, run.status]
          );
        });
      });
      // 7. LPG Connections (sanitized single-source records — never indexes passwords)
      searchLpgConnections.forEach((cn) => {
        pushIfMatch(
          {
            id: `lpg-${cn.connectionId}`,
            type: 'LPG',
            title: `${cn.consumerNumber} — ${cn.customerName || cn.customerId}`,
            subtitle: `CRM ${cn.customerId} · ${cn.connectionType} · ${cn.appRegistrationStatus}`,
            targetPage: 'indianoil-lpg',
            submenuKey: 'connections',
            recordCode: cn.consumerNumber,
          },
          [cn.consumerNumber, cn.lpgId, cn.svNumber, cn.customerId, cn.connectionId],
          [cn.customerName, cn.consumerNumber],
          [cn.connectionType, cn.category, cn.appRegistrationStatus]
        );
      });
    }

    ranked.sort((a, b) => {
      if (a.tier !== b.tier) return a.tier - b.tier;
      return a.item.title.localeCompare(b.item.title, 'en', { sensitivity: 'base' });
    });

    const dedup = new Map<string, GlobalSearchResult>();
    for (const entry of ranked) {
      if (!dedup.has(entry.item.id)) {
        dedup.set(entry.item.id, entry.item);
      }
      if (dedup.size >= 20) break;
    }
    return Array.from(dedup.values());
  }, [
    searchQuery,
    applications,
    customers,
    transactions,
    searchEmployees,
    searchPayrollRuns,
    searchLpgConnections,
    user,
    t,
  ]);

  const handleSearchSelect = (res: GlobalSearchResult) => {
    setSearchQuery('');
    setSearchFocused(false);
    setMobileSearchOpen(false);
    setUserMenuOpen(false);
    if (res.type === 'Application' && res.recordId) {
      const found = applications.find((a) => a.id === res.recordId);
      if (found) {
        onSelectApplication(found);
        return;
      }
    }
    if (res.submenuKey && onNavigateSubmenu) {
      const list = SIDEBAR_SUBMENUS[res.targetPage] || [];
      const foundSub = list.find((s) => s.key === res.submenuKey);
      if (foundSub) {
        onNavigateSubmenu(res.targetPage, foundSub);
        return;
      }
    }
    onNavigate(res.targetPage);
  };

  const handleToggleTheme = () => {
    const nextTheme: 'light' | 'dark' = theme === 'dark' ? 'light' : 'dark';
    cacheUiPrefs({ theme: nextTheme });
    if (typeof document !== 'undefined') {
      document.documentElement.classList.toggle('dark', nextTheme === 'dark');
      document.documentElement.style.colorScheme = nextTheme;
    }
    onChangeTheme(nextTheme);
  };

  const quickActionIcons = [
    {
      id: 'add-customer',
      label: t.addCustomer || 'Add Customer',
      icon: UserPlus,
      onClick: () => onOpenQuickCreate('customer'),
      allowed: true,
      colorClass: 'text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/60',
    },
    {
      id: 'new-application',
      label: t.newApplication || 'New Application',
      icon: FilePlus2,
      onClick: () => onOpenQuickCreate('application'),
      allowed: true,
      colorClass: 'text-emerald-600 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/60',
    },
    {
      id: 'new-payment',
      label: 'New Payment',
      icon: CreditCard,
      onClick: () => onNavigate('transactions'),
      allowed: user.role === 'ADMIN' || Boolean(user.permissions?.['transactions.VIEW']),
      colorClass: 'text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-950/60',
    },
    {
      id: 'receipt',
      label: 'Receipt',
      icon: Receipt,
      onClick: () => onNavigate('bills-receipts'),
      allowed: user.role === 'ADMIN' || Boolean(user.permissions?.['transactions.VIEW']),
      colorClass: 'text-amber-600 dark:text-amber-400 hover:bg-amber-50 dark:hover:bg-amber-950/60',
    },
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
    <header className="no-print h-14 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 border-b border-slate-200 dark:border-slate-800 px-3 sm:px-5 flex items-center justify-between gap-3 shrink-0 sticky top-0 z-30 transition-colors">
      {/* Left: Hamburger Toggle + MUN COMPUTER ERP Logo */}
      <div className="flex items-center gap-2.5 min-w-0">
        <button
          type="button"
          onClick={onOpenMobileMenu}
          aria-label="Open navigation menu"
          className="lg:hidden h-9 w-9 inline-flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 cursor-pointer shrink-0 transition-colors"
        >
          <Menu className="h-4 w-4" />
        </button>

        {onToggleDesktopSidebar && (
          <button
            type="button"
            onClick={onToggleDesktopSidebar}
            aria-label="Toggle sidebar"
            className="hidden lg:inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700 cursor-pointer shrink-0 transition-colors"
          >
            <Menu className="h-4 w-4" />
          </button>
        )}

        <button
          type="button"
          onClick={() => onNavigate(user.role === 'CUSTOMER' ? 'customer-portal' : 'dashboard')}
          aria-label="MUN COMPUTER ERP Home"
          className="inline-flex items-center gap-2.5 min-w-0 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 cursor-pointer"
        >
          <BrandLogo size="sm" showWordmark={false} logoSrc={logoSrc} />
          <div className="min-w-0 text-left leading-tight">
            <div className="text-[13.5px] font-extrabold tracking-tight text-slate-900 dark:text-white whitespace-nowrap truncate">
              MUN COMPUTER ERP
            </div>
            <div className="hidden sm:block text-[10px] font-medium text-slate-500 dark:text-slate-400 whitespace-nowrap truncate">
              Digital Service · Better Tomorrow
            </div>
          </div>
        </button>
      </div>

      {/* Right: Compact Responsive Global Search + Notification Bell + Profile Dropdown */}
      <div className="flex items-center gap-2 sm:gap-2.5 min-w-0 shrink-0">
        {/* Desktop Inline Search Bar */}
        <div ref={searchRef} className="hidden md:block relative w-52 lg:w-72 xl:w-80 min-w-0">
          <Search
            className="h-3.5 w-3.5 text-slate-400 dark:text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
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
            placeholder={t.searchPlaceholder || 'Search customers, MCA, EMP, PAY...'}
            aria-label="Global search"
            className="w-full h-9 pl-8 pr-16 text-xs bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:bg-white dark:focus:bg-slate-900 focus:border-blue-500 dark:focus:border-blue-400 transition-colors"
          />
          {searchQuery ? (
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => {
                setSearchQuery('');
                searchInputRef.current?.focus();
              }}
              className="absolute right-2 top-1/2 -translate-y-1/2 h-5 w-5 inline-flex items-center justify-center rounded text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          ) : (
            <kbd className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-slate-200/75 dark:bg-slate-700/80 text-[9px] font-mono text-slate-600 dark:text-slate-300 border border-slate-300/60 dark:border-slate-600">
              / · ⌘K
            </kbd>
          )}

          {searchFocused && searchQuery.trim().length > 0 && (
            <div className="absolute right-0 top-full mt-1.5 w-96 max-w-[calc(100vw-24px)] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl shadow-xl overflow-hidden z-50">
              {searchResults.length === 0 ? (
                <div className="px-3.5 py-3 text-xs text-slate-500 dark:text-slate-400">
                  No matching records found for “{searchQuery}”.
                </div>
              ) : (
                <ul className="divide-y divide-slate-100 dark:divide-slate-800 max-h-80 overflow-y-auto">
                  {searchResults.map((res) => (
                    <li key={res.id}>
                      <button
                        type="button"
                        onClick={() => handleSearchSelect(res)}
                        className="w-full px-3.5 py-2.5 text-left hover:bg-slate-50 dark:hover:bg-slate-800/80 flex items-center justify-between gap-2 cursor-pointer transition-colors"
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                            {res.title}
                          </div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                            {res.subtitle}
                          </div>
                        </div>
                        <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 shrink-0">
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

        {/* Mobile Compact Search Trigger */}
        <button
          type="button"
          onClick={() => {
            setMobileSearchOpen(true);
            setTimeout(() => mobileSearchInputRef.current?.focus(), 0);
          }}
          aria-label="Open global search"
          className="md:hidden h-9 w-9 inline-flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 cursor-pointer shrink-0 transition-colors"
        >
          <Search className="h-4 w-4" />
        </button>

        <Dropdown
          align="right"
          widthClass="w-80"
          trigger={
            <button
              type="button"
              aria-label={t.notifications}
              className="relative h-9 w-9 inline-flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 cursor-pointer shrink-0 transition-colors"
            >
              <Bell className="h-4 w-4" />
              {unreadCount > 0 && (
                <span className="sr-only">{unreadCount} unread notifications</span>
              )}
              {unreadCount > 0 && (
                <span className="absolute -top-1 -right-1 h-4 min-w-4 px-1 rounded-full bg-[#E61C24] text-white text-[10px] font-bold font-mono tabular-nums flex items-center justify-center">
                  {unreadCount}
                </span>
              )}
            </button>
          }
          header={
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-900 dark:text-white">
                {t.notifications}
              </span>
              {unreadCount > 0 && (
                <button
                  type="button"
                  onClick={onMarkAllRead}
                  className="text-xs text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                >
                  {t.markAllRead}
                </button>
              )}
            </div>
          }
          customContent={
            <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-72 overflow-y-auto">
              {notifications.length === 0 ? (
                <div className="px-4 py-6 text-center text-xs text-slate-500 dark:text-slate-400">
                  No notifications yet. New bookings, payments, and due reminders will appear here.
                </div>
              ) : (
                notifications.map((n) => (
                  <button
                    key={n.id}
                    type="button"
                    onClick={() => onNavigate('notifications')}
                    className="w-full px-3.5 py-2.5 text-left hover:bg-slate-50 dark:hover:bg-slate-800/70 cursor-pointer transition-colors"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`text-xs font-medium ${
                          n.isRead
                            ? 'text-slate-600 dark:text-slate-400'
                            : 'text-slate-900 dark:text-white'
                        }`}
                      >
                        {n.title}
                      </span>
                      <span className="text-[11px] text-slate-400 dark:text-slate-500 shrink-0 tabular-nums">
                        {n.createdAt}
                      </span>
                    </div>
                    <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 line-clamp-2">
                      {n.message}
                    </p>
                  </button>
                ))
              )}
            </div>
          }
        />

        {/* User Profile Pill & Consolidated Utility Dropdown */}
        <div ref={userMenuRef} className="relative inline-block">
          <button
            type="button"
            aria-label="User account menu"
            aria-expanded={userMenuOpen}
            aria-haspopup="menu"
            onClick={() => setUserMenuOpen((prev) => !prev)}
            className="h-9 pl-1.5 pr-2.5 inline-flex items-center gap-2 rounded-full border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 cursor-pointer shrink-0 transition-colors"
          >
            <span className="h-6 w-6 rounded-full bg-slate-100 dark:bg-slate-700 text-slate-800 dark:text-slate-100 border border-slate-200 dark:border-slate-600 text-[11px] font-bold flex items-center justify-center shrink-0">
              {user.avatarInitials}
            </span>
            <div className="hidden sm:flex flex-col items-start leading-none text-left">
              <span className="text-[11.5px] font-bold text-slate-900 dark:text-white whitespace-nowrap uppercase">
                {user.fullName}
              </span>
              <span className="text-[9.5px] font-medium text-slate-500 dark:text-slate-400 whitespace-nowrap uppercase tracking-wide mt-0.5">
                {user.role}
              </span>
            </div>
            <ChevronDown className="h-3.5 w-3.5 text-slate-400 dark:text-slate-400 shrink-0" />
          </button>

          {userMenuOpen && (
            <div
              role="menu"
              aria-label="Account and workspace controls"
              className="absolute right-0 left-auto z-40 mt-2 w-72 min-w-[288px] max-w-[calc(100vw-16px)] max-h-[82vh] overflow-y-auto bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200 border border-slate-200 dark:border-slate-800 rounded-xl shadow-lg py-1.5"
            >
              {/* User Info Block */}
              <div className="px-3.5 py-2.5 border-b border-slate-100 dark:border-slate-800">
                <div className="text-sm font-bold text-slate-900 dark:text-white truncate uppercase">
                  {user.fullName}
                </div>
                <div className="text-xs font-mono text-slate-600 dark:text-slate-300 mt-0.5">
                  {user.userId}
                </div>
                <div className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
                  {user.role} · {user.branch}
                </div>
              </div>

              {/* 4 Icon-Only Quick Action Buttons Row (No Text Labels) */}
              {user.role !== 'CUSTOMER' && (
                <div className="px-3.5 py-2.5 border-b border-slate-100 dark:border-slate-800">
                  <div
                    role="group"
                    aria-label="Quick actions"
                    className="grid grid-cols-4 gap-2"
                  >
                    {quickActionIcons.map((action) => {
                      const Icon = action.icon;
                      return (
                        <button
                          key={action.id}
                          type="button"
                          role="menuitem"
                          disabled={!action.allowed}
                          title={action.label}
                          aria-label={action.label}
                          onClick={() => {
                            setUserMenuOpen(false);
                            action.onClick();
                          }}
                          className={`h-9 inline-flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/80 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${action.colorClass}`}
                        >
                          <Icon className="h-4 w-4 shrink-0" />
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Utility Controls */}
              <div className="px-3.5 py-2.5 space-y-2.5">
                {/* Workspace / Breadcrumb Label */}
                <div className="flex items-center gap-1.5 text-xs min-w-0">
                  <span className="text-slate-500 dark:text-slate-400 whitespace-nowrap">
                    {t.workspace}
                  </span>
                  <span className="text-slate-400 dark:text-slate-500" aria-hidden="true">
                    /
                  </span>
                  <span className="font-semibold text-slate-900 dark:text-white truncate">
                    {currentPageLabel}
                  </span>
                </div>

                {/* Cloud Auth Status Pill */}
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
                    className={`w-full h-8 px-2.5 inline-flex items-center gap-1.5 rounded-lg border text-xs font-medium whitespace-nowrap transition-colors ${
                      isHealthySync
                        ? 'border-emerald-200 dark:border-emerald-500/35 bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                        : cloudSync.status === 'syncing' || cloudSync.status === 'connecting'
                          ? 'border-blue-200 dark:border-blue-400/35 bg-blue-50 dark:bg-blue-500/15 text-blue-700 dark:text-blue-200'
                          : cloudSync.status === 'offline'
                            ? 'border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200'
                            : 'border-red-200 dark:border-red-500/40 bg-red-50 dark:bg-red-500/15 text-red-700 dark:text-red-300 cursor-pointer'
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

                {/* Dark/Light Toggle + Language Switcher Row */}
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={handleToggleTheme}
                    aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
                    title={theme === 'dark' ? t.lightMode : t.darkMode}
                    className="h-8 px-2.5 inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-700 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                  >
                    {theme === 'dark' ? (
                      <>
                        <Sun className="h-3.5 w-3.5 text-amber-400 shrink-0" />
                        <span>{t.lightMode}</span>
                      </>
                    ) : (
                      <>
                        <Moon className="h-3.5 w-3.5 text-slate-600 shrink-0" />
                        <span>{t.darkMode}</span>
                      </>
                    )}
                  </button>

                  <div
                    role="group"
                    aria-label="Language switcher"
                    className="inline-flex items-center border border-slate-200 dark:border-slate-700 rounded-lg overflow-hidden bg-slate-50 dark:bg-slate-800 shrink-0"
                  >
                    <span className="px-1.5 text-slate-500 dark:text-slate-400 inline-flex items-center">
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
                          data-active={active ? 'true' : 'false'}
                          onClick={() => onChangeLanguage(item.code)}
                          className={`h-8 px-2 text-xs font-medium whitespace-nowrap transition-colors cursor-pointer ${
                            active
                              ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900 font-semibold'
                              : 'text-slate-700 dark:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-700'
                          }`}
                        >
                          {item.short}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Screen Brightness Control */}
                <div className="flex items-center justify-between pt-0.5">
                  <span className="text-[11px] text-slate-500 dark:text-slate-400">
                    {t.screenBrightness}
                  </span>
                  <HeaderBrightnessControl />
                </div>
              </div>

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
                      setUserMenuOpen(false);
                      item.onClick();
                    }}
                    className={`w-full flex items-center gap-2.5 px-3.5 py-2 text-left text-[13px] transition-colors cursor-pointer ${
                      item.danger
                        ? 'text-[#E61C24] hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/40'
                        : 'text-slate-700 hover:bg-slate-50 hover:text-slate-900 dark:text-slate-200 dark:hover:bg-slate-800 dark:hover:text-white'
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

      {/* Mobile Global Search Modal */}
      {mobileSearchOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Global search"
          className="md:hidden fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-[1px] p-4 flex items-start justify-center pt-16"
          onClick={(e) => {
            if (e.target === e.currentTarget) setMobileSearchOpen(false);
          }}
        >
          <div className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl shadow-2xl overflow-hidden">
            <div className="p-3 border-b border-slate-200 dark:border-slate-800 flex items-center gap-2">
              <Search className="h-4 w-4 text-slate-400 shrink-0" />
              <input
                ref={mobileSearchInputRef}
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t.searchPlaceholder || 'Search customers, MCA, EMP, PAY...'}
                aria-label="Global search input"
                className="flex-1 min-w-0 h-8 text-sm bg-transparent text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none"
              />
              <button
                type="button"
                aria-label="Close search"
                onClick={() => setMobileSearchOpen(false)}
                className="h-8 w-8 inline-flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer shrink-0"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="max-h-72 overflow-y-auto">
              {searchQuery.trim().length === 0 ? (
                <div className="px-4 py-6 text-center text-xs text-slate-500 dark:text-slate-400">
                  Search customers, mobile numbers, applications (MCA), receipts (MCR), employees (EMP), payroll batches (PAY), GL vouchers, or modules.
                </div>
              ) : searchResults.length === 0 ? (
                <div className="px-4 py-6 text-center text-xs text-slate-500 dark:text-slate-400">
                  No matching records found for “{searchQuery}”.
                </div>
              ) : (
                <ul className="divide-y divide-slate-100 dark:divide-slate-800">
                  {searchResults.map((res) => (
                    <li key={res.id}>
                      <button
                        type="button"
                        onClick={() => handleSearchSelect(res)}
                        className="w-full px-4 py-3 text-left hover:bg-slate-50 dark:hover:bg-slate-800/80 flex items-center justify-between gap-2 cursor-pointer"
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                            {res.title}
                          </div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                            {res.subtitle}
                          </div>
                        </div>
                        <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 shrink-0">
                          {res.type}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>
      )}
    </header>
  );
};
