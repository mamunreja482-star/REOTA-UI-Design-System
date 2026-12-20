import React, { useMemo } from 'react';
import { ArrowLeft, ChevronRight } from 'lucide-react';
import { SIDEBAR_NAV_ITEMS } from '../modules/navigation';
import { PageKey, UserProfile } from '../modules/types';
import { useLanguage } from '../i18n/translations';

interface HeroWorkspaceHeaderProps {
  activePage: PageKey;
  user: UserProfile;
  onNavigate: (page: PageKey) => void;
}

interface ExtraRouteMeta {
  group: string;
  label: string;
  description: string;
}

const EXTRA_ROUTE_META: Partial<Record<PageKey, ExtraRouteMeta>> = {
  'csc-pvc': {
    group: 'Operations',
    label: 'PVC Card Printing',
    description: 'Manage individual & wholesale PVC card orders, slab rates, receipts, and customer ledger.',
  },
  'csc-orders': {
    group: 'Operations',
    label: 'CSC Orders',
    description: 'Digital Seva service orders, tracking, payment status, and receipt management.',
  },
  'csc-operators': {
    group: 'Security & Access',
    label: 'Operator Control',
    description: 'Admin and Manager controls for CSC counter operators and daily limits.',
  },
};

const OVERVIEW_QUICK_TABS: PageKey[] = [
  'dashboard',
  'customers',
  'services',
  'applications',
  'appointments',
  'transactions',
  'reports',
];

function canAccessPage(user: UserProfile, itemId: PageKey, requiredPerm?: string): boolean {
  if (user.role === 'CUSTOMER') {
    return itemId === 'customer-portal' || itemId === 'user-profile';
  }
  if (itemId === 'customer-portal') return false;
  if (itemId === 'csc-operators') {
    return user.role === 'ADMIN' || user.role === 'MANAGER';
  }
  if (!requiredPerm) return true;
  if (user.role === 'ADMIN') return true;
  return Boolean(user.permissions?.[requiredPerm]);
}

export const HeroWorkspaceHeader: React.FC<HeroWorkspaceHeaderProps> = ({
  activePage,
  user,
  onNavigate,
}) => {
  const { t } = useLanguage();

  const { activeGroup, title, description, subTabs } = useMemo(() => {
    const matchedNav = SIDEBAR_NAV_ITEMS.find((item) => item.id === activePage);
    const extra = EXTRA_ROUTE_META[activePage];
    const group = matchedNav?.group ?? extra?.group ?? 'Workspace';
    const localizedTitle =
      t.navLabels[activePage] ??
      matchedNav?.label ??
      extra?.label ??
      activePage
        .split('-')
        .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
        .join(' ');
    const desc =
      matchedNav?.description ??
      extra?.description ??
      'MUN COMPUTER unified workspace module.';

    let tabs: Array<{ id: PageKey; label: string }> = [];

    if (user.role === 'CUSTOMER') {
      tabs = [
        { id: 'customer-portal', label: t.navLabels['customer-portal'] ?? 'Customer Portal' },
        { id: 'user-profile', label: t.navLabels['user-profile'] ?? 'My Profile' },
      ];
    } else if (group === 'Overview') {
      tabs = OVERVIEW_QUICK_TABS.map((pageId) => {
        const navItem = SIDEBAR_NAV_ITEMS.find((i) => i.id === pageId);
        if (!navItem || !canAccessPage(user, navItem.id, navItem.requiredPermission)) {
          return null;
        }
        return {
          id: navItem.id,
          label: t.navLabels[navItem.id] ?? navItem.label,
        };
      }).filter((item): item is { id: PageKey; label: string } => item !== null);
    } else {
      tabs = SIDEBAR_NAV_ITEMS.filter(
        (item) =>
          item.group === group && canAccessPage(user, item.id, item.requiredPermission)
      ).map((item) => ({
        id: item.id,
        label: t.navLabels[item.id] ?? item.label,
      }));

      // Keep extra operational sub-route visible when active
      if (extra && !tabs.some((tab) => tab.id === activePage)) {
        tabs.push({ id: activePage, label: localizedTitle });
      }
    }

    return {
      activeGroup: group,
      title: localizedTitle,
      description: desc,
      subTabs: tabs,
    };
  }, [activePage, user, t.navLabels]);

  const localizedGroup =
    (t.navGroups as Record<string, string>)[activeGroup] ?? activeGroup;

  return (
    <section
      className="no-print bg-white dark:bg-[#0B132B] border-b border-slate-200 dark:border-slate-800 shrink-0"
      aria-label="Workspace header"
    >
      {/* Hero Banner */}
      <div className="bg-gradient-to-r from-[#06143D] via-[#0A225F] to-[#0D2A6C] text-white px-4 sm:px-6 lg:px-8 py-4">
        <div className="max-w-[1440px] mx-auto flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-blue-200/90">
              <span>{localizedGroup}</span>
              <ChevronRight className="h-3 w-3 opacity-70 shrink-0" aria-hidden="true" />
              <span className="text-white/95 truncate">{title}</span>
            </div>
            <h1 className="mt-1 text-lg sm:text-xl font-bold tracking-tight text-white truncate">
              {title}
            </h1>
            <p className="mt-0.5 text-xs text-blue-100/80 line-clamp-1 max-w-3xl">
              {description}
            </p>
          </div>

          {user.role !== 'CUSTOMER' && activePage !== 'dashboard' && (
            <button
              type="button"
              onClick={() => onNavigate('dashboard')}
              className="self-start sm:self-center inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-white/20 bg-white/10 hover:bg-white/20 text-xs font-semibold text-white transition-colors cursor-pointer shrink-0 whitespace-nowrap"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Dashboard
            </button>
          )}
        </div>
      </div>

      {/* Horizontal Sub-Tabs */}
      {subTabs.length > 0 && (
        <div className="bg-white dark:bg-[#0B132B] px-4 sm:px-6 lg:px-8 border-t border-slate-100/10">
          <nav
            role="tablist"
            aria-label={`${localizedGroup} sub-tabs`}
            className="max-w-[1440px] mx-auto flex items-center gap-1 overflow-x-auto whitespace-nowrap -mb-px"
          >
            {subTabs.map((tab) => {
              const isActive = tab.id === activePage;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  onClick={() => onNavigate(tab.id)}
                  className={`relative px-3.5 py-2.5 text-xs font-semibold border-b-2 transition-colors cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#0D2A6C] dark:focus-visible:ring-blue-400 ${
                    isActive
                      ? 'border-[#E61C24] text-[#0D2A6C] dark:text-white bg-[#F4F7FC]/70 dark:bg-white/5'
                      : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-[#0B132B] dark:hover:text-white hover:border-slate-300 dark:hover:border-slate-600'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </nav>
        </div>
      )}
    </section>
  );
};
