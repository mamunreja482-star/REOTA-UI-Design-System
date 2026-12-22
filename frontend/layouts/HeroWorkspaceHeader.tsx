import React, { useMemo } from 'react';
import { SIDEBAR_NAV_ITEMS } from '../modules/navigation';
import { PageKey, UserProfile } from '../modules/types';
import { useLanguage } from '../i18n/translations';

interface HeroWorkspaceHeaderProps {
  activePage: PageKey;
  user: UserProfile;
  onNavigate: (page: PageKey) => void;
}

const OVERVIEW_PRIMARY_TABS: PageKey[] = [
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
  if (itemId === 'manage-notices') {
    return (
      user.role === 'ADMIN' ||
      user.role === 'MANAGER' ||
      Boolean(user.permissions?.['settings.EDIT'])
    );
  }
  if (!requiredPerm) return true;
  if (user.role === 'ADMIN') return true;
  return Boolean(user.permissions?.[requiredPerm]);
}

/**
 * Single-bar, zero-gap workspace navigation strip.
 * - On Overview (`dashboard`) and Customer Portal, renders ONLY the flush primary tab bar directly
 *   beneath the TopNavbar (no faded breadcrumb, no hero banner, no subtitle/description row).
 * - On all other sidebar modules (Operations, Finance, LPG, Reports, Settings, etc.), collapses to
 *   0px (`null`) so ONLY that module's own header and own tab bar are rendered without stacking.
 */
export const HeroWorkspaceHeader: React.FC<HeroWorkspaceHeaderProps> = ({
  activePage,
  user,
  onNavigate,
}) => {
  const { t } = useLanguage();

  const tabs = useMemo<Array<{ id: PageKey; label: string }>>(() => {
    if (user.role === 'CUSTOMER') {
      return [
        { id: 'customer-portal', label: t.navLabels['customer-portal'] ?? 'Customer Portal' },
        { id: 'user-profile', label: t.navLabels['user-profile'] ?? 'My Profile' },
      ];
    }

    if (activePage === 'dashboard') {
      return [];
    }

    const matchedNav = SIDEBAR_NAV_ITEMS.find((item) => item.id === activePage);
    if (matchedNav?.group !== 'Overview') {
      return [];
    }

    return OVERVIEW_PRIMARY_TABS.map((pageId) => {
      const navItem = SIDEBAR_NAV_ITEMS.find((i) => i.id === pageId);
      if (!navItem || !canAccessPage(user, navItem.id, navItem.requiredPermission)) {
        return null;
      }
      return {
        id: navItem.id,
        label: t.navLabels[navItem.id] ?? navItem.label,
      };
    }).filter((item): item is { id: PageKey; label: string } => item !== null);
  }, [activePage, user, t.navLabels]);

  if (tabs.length === 0) {
    return null;
  }

  return (
    <div
      className="no-print bg-white dark:bg-[#0B132B] border-b border-slate-200 dark:border-slate-800 shrink-0 w-full min-w-0"
      aria-label="Primary workspace navigation"
    >
      <nav
        role="tablist"
        aria-label="Primary workspace tabs"
        className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 flex items-center gap-1 overflow-x-auto whitespace-nowrap"
      >
        {tabs.map((tab) => {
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
  );
};
