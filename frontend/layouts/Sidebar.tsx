import React, { useEffect, useState } from 'react';
import {
  LayoutDashboard,
  Users,
  Briefcase,
  CalendarClock,
  FileText,
  ArrowLeftRight,
  BookOpen,
  Receipt,
  TrendingUp,
  UserCheck,
  Package,
  Boxes,
  BarChart3,
  Bell,
  Star,
  Settings,
  SlidersHorizontal,
  X,
  ChevronDown,
  ChevronRight,
  UserPlus,
  Shield,
  KeyRound,
  ClipboardList,
  CheckSquare,
  History,
  ShieldAlert,
  Laptop,
  User,
  Landmark,
  Layers,
  FileSpreadsheet,
  PieChart,
  Wrench,
  Clock,
  Archive,
  FolderKanban,
  ShieldCheck,
  Smartphone,
  HardDriveDownload,
  ArchiveRestore,
  FlaskConical,
  ListChecks,
  Bug,
  Rocket,
  CreditCard,
  ClipboardCheck,
  MessageSquareWarning,
  Flame,
  UserCog,
  UserSquare2,
  FolderTree,
  ListTree,
  Zap,
  PlusCircle,
  Files,
  UserCheck2,
  Inbox,
  FileCheck2,
  AlertTriangle,
  Repeat2,
  Sliders,
  ListOrdered,
  CalendarDays,
  Wallet,
  Sparkles,
  Tag,
  Banknote,
  Building2,
  DatabaseBackup,
  HardDrive,
} from 'lucide-react';
import { BrandLogo } from '../components/BrandLogo';
import { BRAND } from '../assets/brand';
import {
  NavLiveCountKey,
  NavSubItemConfig,
  SIDEBAR_NAV_ITEMS,
  SIDEBAR_SUBMENUS,
} from '../modules/navigation';
import { PageKey, UserProfile } from '../modules/types';
import { useLanguage } from '../i18n/translations';

interface SidebarProps {
  activePage: PageKey;
  activeSubmenu?: string | null;
  liveCounts?: Partial<Record<NavLiveCountKey, number>>;
  user: UserProfile;
  onNavigate: (page: PageKey) => void;
  onNavigateSubmenu?: (page: PageKey, subItem: NavSubItemConfig) => void;
  mobileOpen: boolean;
  desktopCollapsed?: boolean;
  onCloseMobile: () => void;
  unreadNotifications: number;
  logoSrc?: string | null;
}

const SUBMENU_ICON_MAP: Record<string, React.ComponentType<{ className?: string }>> = {
  new: PlusCircle,
  all: Files,
  mine: UserCheck2,
  unassigned: Inbox,
  pending_docs: FileCheck2,
  overdue: AlertTriangle,
  reassignments: Repeat2,
  ref_config: Sliders,
  calendar: CalendarDays,
  queue: ListOrdered,
  register: ClipboardList,
  cases: FolderKanban,
  settings: Settings,
  'annapurna-settings': Settings,
  audit: ShieldAlert,
  'annapurna-audit': ShieldAlert,
  feedback: Star,
  dashboard: LayoutDashboard,
  'scratch-cards': Sparkles,
  wallets: Wallet,
  'pos-redemption': CreditCard,
  campaigns: Tag,
  expiry: Clock,
  transactions: ArrowLeftRight,
  reports: BarChart3,
  form: FileText,
  docs: FileCheck2,
  sla: Clock,
  automation: Zap,
  pricing: Banknote,
  statements: BarChart3,
  'ar-ap-tax': Receipt,
  treasury: Landmark,
  'governance-portal': ShieldCheck,
  'audit-94': CheckSquare,
  vouchers: FileSpreadsheet,
  coa: ListTree,
  ledger: BookOpen,
  periods: CalendarClock,
  'pnb-csp': Building2,
  counters: Banknote,
  brs: ArrowLeftRight,
  payroll: Banknote,
  advances: Receipt,
  attendance: CalendarCheckIcon,
  employeeMgmt: Users,
  leave: CalendarClock,
  staffAttendance: UserCheck,
  archives: Archive,
  chain: ShieldCheck,
  security: ShieldAlert,
  rewards: Sparkles,
  'kpi-trends': TrendingUp,
  'qa-checklist': ListChecks,
  'defect-log': Bug,
  'release-notes': Rocket,
  general: Settings,
  devices: Smartphone,
  otp: KeyRound,
  FIREBASE_CLOUD: HardDriveDownload,
  ERP_VAULT: HardDrive,
  'Business & Rates': Building2,
  'Templates & Finance': FileText,
  'Governance & Security': Shield,
  'System & History': DatabaseBackup,
  overview: LayoutDashboard,
  consumers: Users,
  connections: Flame,
  bookings: ClipboardList,
  'booking-ref': FileCheck2,
  deliveries: ClipboardCheck,
  reminders: Bell,
  followups: CalendarClock,
  services: Briefcase,
  replacement: Repeat2,
  payments: Banknote,
  'cash-register': Wallet,
  passbook: BookOpen,
  distributors: Building2,
  complaints: MessageSquareWarning,
};

function CalendarCheckIcon({ className }: { className?: string }) {
  return <CalendarDays className={className} />;
}

const ICON_MAP: Record<PageKey, React.ComponentType<{ className?: string }>> = {
  dashboard: LayoutDashboard,
  customers: Users,
  services: Briefcase,
  applications: FileText,
  appointments: CalendarClock,
  transactions: ArrowLeftRight,
  'bills-receipts': Receipt,
  'wbsedcl-billing': Zap,
  cashbook: BookOpen,
  expenses: Receipt,
  income: TrendingUp,
  'finance-hub': Layers,
  'chart-of-accounts': FileSpreadsheet,
  'banking-csp': Landmark,
  employees: UserCheck,
  products: Package,
  inventory: Boxes,
  reports: BarChart3,
  'reports-catalog': FolderKanban,
  'reports-analytics': PieChart,
  'reports-builder': Wrench,
  'reports-scheduler': Clock,
  'reports-archive': Archive,
  notifications: Bell,
  'master-settings': SlidersHorizontal,
  settings: Settings,
  users: Users,
  'add-user': UserPlus,
  'user-profile': User,
  roles: Shield,
  permissions: KeyRound,
  'registration-requests': ClipboardList,
  approvals: CheckSquare,
  'login-history': History,
  'security-logs': ShieldAlert,
  sessions: Laptop,
  'security-dashboard': ShieldCheck,
  'device-monitoring': Smartphone,
  'backup-recovery': HardDriveDownload,
  'data-recovery': ArchiveRestore,
  'qa-dashboard': FlaskConical,
  'qa-workbench': ListChecks,
  'qa-bugs': Bug,
  'qa-release': Rocket,
  'csc-service-categories': FolderTree,
  'csc-services': ListTree,
  'csc-pvc': CreditCard,
  'csc-orders': ClipboardCheck,
  'csc-grievances': MessageSquareWarning,
  'csc-schemes': Landmark,
  'csc-operators': UserCog,
  'annapurna-yojana': ClipboardCheck,
  'customer-portal': UserSquare2,
  'manage-notices': Bell,
  feedback: Star,
  'indianoil-lpg': Flame,
};

const GROUPS: Array<
  | 'Overview'
  | 'Citizen Portal'
  | 'Operations'
  | 'Finance'
  | 'Catalog & Team'
  | 'Reports & BI'
  | 'Security & Access'
  | 'Quality & Release'
  | 'System'
> = [
  'Overview',
  'Citizen Portal',
  'Operations',
  'Finance',
  'Catalog & Team',
  'Reports & BI',
  'Security & Access',
  'Quality & Release',
  'System',
];

const DEFAULT_COLLAPSED_GROUPS: Record<string, boolean> = {
  Operations: true,
  Finance: true,
  'Catalog & Team': true,
  'Reports & BI': true,
  'Security & Access': true,
  'Quality & Release': true,
  System: true,
};

function formatIstClock(date: Date): string {
  try {
    return new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: true,
    })
      .format(date)
      .toUpperCase();
  } catch {
    return date.toLocaleTimeString('en-IN', { hour12: true }).toUpperCase();
  }
}

export const Sidebar: React.FC<SidebarProps> = ({
  activePage,
  activeSubmenu = null,
  liveCounts,
  user,
  onNavigate,
  onNavigateSubmenu,
  mobileOpen,
  desktopCollapsed = false,
  onCloseMobile,
  unreadNotifications,
  logoSrc,
}) => {
  const { t } = useLanguage();
  const [istClock, setIstClock] = useState<string>(() => formatIstClock(new Date()));

  useEffect(() => {
    const timer = window.setInterval(() => {
      setIstClock(formatIstClock(new Date()));
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>(() => {
    const activeGroup = SIDEBAR_NAV_ITEMS.find((i) => i.id === activePage)?.group;
    return {
      ...DEFAULT_COLLAPSED_GROUPS,
      ...(activeGroup ? { [activeGroup]: false } : {}),
    };
  });

  const SIDEBAR_EXPANDED_KEY = 'mun_sidebar_expanded_parent';
  const [expandedParent, setExpandedParent] = useState<PageKey | null>(() => {
    if (SIDEBAR_SUBMENUS[activePage]) return activePage;
    if (typeof window !== 'undefined') {
      try {
        const saved = window.localStorage.getItem(SIDEBAR_EXPANDED_KEY) as PageKey | null;
        if (saved && SIDEBAR_SUBMENUS[saved]) return saved;
      } catch {
        // Ignore storage errors
      }
    }
    return null;
  });

  useEffect(() => {
    if (SIDEBAR_SUBMENUS[activePage]) {
      setExpandedParent(activePage);
      if (typeof window !== 'undefined') {
        try {
          window.localStorage.setItem(SIDEBAR_EXPANDED_KEY, activePage);
        } catch {
          // Ignore storage errors
        }
      }
    }
    const activeGroup = SIDEBAR_NAV_ITEMS.find((i) => i.id === activePage)?.group;
    if (activeGroup) {
      setCollapsedGroups((prev) => (prev[activeGroup] ? { ...prev, [activeGroup]: false } : prev));
    }
  }, [activePage]);

  const toggleGroup = (group: string) => {
    setCollapsedGroups((prev) => ({ ...prev, [group]: !prev[group] }));
  };

  const toggleParent = (pageId: PageKey) => {
    setExpandedParent((prev) => {
      const next = prev === pageId ? null : pageId;
      if (typeof window !== 'undefined') {
        try {
          if (next) {
            window.localStorage.setItem(SIDEBAR_EXPANDED_KEY, next);
          } else {
            window.localStorage.removeItem(SIDEBAR_EXPANDED_KEY);
          }
        } catch {
          // Ignore storage errors
        }
      }
      return next;
    });
  };

  const canSeeNav = (itemId: PageKey, requiredPerm?: string): boolean => {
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
  };

  const canSeeSubItem = (sub: NavSubItemConfig): boolean => {
    if (sub.adminOnly && user.role !== 'ADMIN') return false;
    if (
      sub.managerOrAdminOnly &&
      user.role !== 'ADMIN' &&
      user.role !== 'MANAGER' &&
      user.role !== 'AUDITOR'
    ) {
      return false;
    }
    if (sub.requiredPermission && user.role !== 'ADMIN') {
      return Boolean(user.permissions?.[sub.requiredPermission]);
    }
    return true;
  };

  const renderNavBody = (showMobileBrandHeader: boolean) => (
    <div className="flex flex-col h-full bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-r border-slate-200 dark:border-slate-800 w-60 select-none transition-colors">
      {/* Mobile drawer brand header only (desktop brand sits cleanly in full-width TopNavbar) */}
      {showMobileBrandHeader && (
        <div className="h-14 px-3 flex items-center justify-between border-b border-slate-200 dark:border-slate-800 shrink-0 bg-white dark:bg-slate-900">
          <button
            type="button"
            onClick={() => {
              onNavigate(user.role === 'CUSTOMER' ? 'customer-portal' : 'dashboard');
              onCloseMobile();
            }}
            className="flex items-center gap-2 min-w-0 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 rounded cursor-pointer"
          >
            <BrandLogo size="sm" showWordmark={false} logoSrc={logoSrc} />
            <div className="min-w-0">
              <div className="text-[13px] font-extrabold tracking-tight text-slate-900 dark:text-white whitespace-nowrap truncate">
                MUN COMPUTER ERP
              </div>
              <div className="text-[10px] font-medium text-slate-500 dark:text-slate-400 whitespace-nowrap truncate">
                Digital Service · Better Tomorrow
              </div>
            </div>
          </button>
          <button
            type="button"
            onClick={onCloseMobile}
            aria-label="Close navigation menu"
            className="p-1.5 rounded-md text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer shrink-0"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Navigation Groups — Dashboard directly followed by collapsible enterprise groups */}
      <nav aria-label="Primary Sidebar" className="flex-1 overflow-y-auto px-3 py-3 space-y-2">
        {GROUPS.map((group) => {
          const items = SIDEBAR_NAV_ITEMS.filter((item) => {
            if (item.group !== group) return false;
            if (!canSeeNav(item.id, item.requiredPermission)) return false;
            // On Overview, keep the clean single Dashboard entry at top (other items live in their collapsible groups)
            if (group === 'Overview' && item.id !== 'dashboard' && user.role !== 'CUSTOMER') {
              return false;
            }
            return true;
          });
          if (items.length === 0) return null;
          const isCollapsed = Boolean(collapsedGroups[group]);

          return (
            <div key={group} className="space-y-1">
              {group !== 'Overview' && (
                <button
                  type="button"
                  onClick={() => toggleGroup(group)}
                  aria-expanded={!isCollapsed}
                  className="w-full flex items-center justify-between px-2 py-1.5 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800/70 text-[10.5px] font-bold text-slate-500 dark:text-slate-400 tracking-wider uppercase transition-colors cursor-pointer"
                >
                  <span className="truncate">{t.navGroups[group] ?? group}</span>
                  <ChevronRight
                    className={`h-3.5 w-3.5 text-slate-400 dark:text-slate-500 shrink-0 transition-transform duration-200 ${
                      isCollapsed ? 'rotate-0' : 'rotate-90'
                    }`}
                  />
                </button>
              )}
              <div
                className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out ${
                  isCollapsed ? 'grid-rows-[0fr] opacity-0' : 'grid-rows-[1fr] opacity-100'
                }`}
              >
                <div className="overflow-hidden">
                  <ul className="space-y-0.5">
                    {items.map((item) => {
                      const Icon = ICON_MAP[item.id];
                      const isActive = activePage === item.id;
                      const visibleSubItems = (SIDEBAR_SUBMENUS[item.id] ?? []).filter(canSeeSubItem);
                      const hasSubmenus = visibleSubItems.length > 0;
                      const isParentExpanded = expandedParent === item.id;
                      const defaultSubItem =
                        visibleSubItems.find((s) => s.isDefault) ?? visibleSubItems[0];
                      const parentLiveCount = visibleSubItems.reduce((sum, s) => {
                        if (!s.liveCountKey) return sum;
                        const val = liveCounts?.[s.liveCountKey];
                        return typeof val === 'number' && val > 0 ? sum + val : sum;
                      }, 0);

                      const handleParentClick = () => {
                        if (!hasSubmenus) {
                          onNavigate(item.id);
                          onCloseMobile();
                          return;
                        }
                        setExpandedParent(item.id);
                        if (typeof window !== 'undefined') {
                          try {
                            window.localStorage.setItem(SIDEBAR_EXPANDED_KEY, item.id);
                          } catch {
                            // Ignore storage errors
                          }
                        }
                        if (!isActive) {
                          if (defaultSubItem && onNavigateSubmenu) {
                            onNavigateSubmenu(item.id, defaultSubItem);
                          } else {
                            onNavigate(item.id);
                          }
                        }
                      };

                      return (
                        <li key={item.id}>
                          <div className="flex items-center">
                            <button
                              type="button"
                              onClick={handleParentClick}
                              aria-current={isActive && !hasSubmenus ? 'page' : undefined}
                              aria-expanded={hasSubmenus ? isParentExpanded : undefined}
                              className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded-lg text-[13px] transition-colors duration-150 cursor-pointer whitespace-nowrap ${
                                isActive
                                  ? 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-white font-semibold border border-slate-200 dark:border-slate-700'
                                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/70 hover:text-slate-900 dark:hover:text-white border border-transparent'
                              }`}
                            >
                              <span className="flex items-center gap-2.5 min-w-0">
                                <Icon
                                  className={`h-4 w-4 shrink-0 ${
                                    isActive
                                      ? 'text-slate-900 dark:text-white'
                                      : 'text-slate-400 dark:text-slate-400'
                                  }`}
                                />
                                <span className="truncate">
                                  {t.navLabels[item.id] ?? item.label}
                                </span>
                              </span>

                              <span className="flex items-center gap-1.5 shrink-0">
                                {item.id === 'notifications' && unreadNotifications > 0 && (
                                  <span className="text-[10px] font-mono tabular-nums font-bold px-1.5 py-0.5 rounded bg-[#E61C24] text-white">
                                    {unreadNotifications}
                                  </span>
                                )}
                                {hasSubmenus && !isParentExpanded && parentLiveCount > 0 && (
                                  <span
                                    title="Pending requests"
                                    className="text-[10px] font-mono tabular-nums font-bold px-1.5 py-0.5 rounded bg-amber-500 text-slate-950"
                                  >
                                    {parentLiveCount}
                                  </span>
                                )}
                                {hasSubmenus && (
                                  <span
                                    role="button"
                                    tabIndex={0}
                                    aria-label={isParentExpanded ? `Collapse ${item.label}` : `Expand ${item.label}`}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      toggleParent(item.id);
                                    }}
                                    onKeyDown={(e) => {
                                      if (e.key === 'Enter' || e.key === ' ') {
                                        e.preventDefault();
                                        e.stopPropagation();
                                        toggleParent(item.id);
                                      }
                                    }}
                                    className="p-0.5 rounded hover:bg-slate-200 dark:hover:bg-slate-700"
                                  >
                                    <ChevronDown
                                      className={`h-3.5 w-3.5 text-slate-400 transition-transform duration-200 ${
                                        isParentExpanded ? 'rotate-0' : '-rotate-90'
                                      }`}
                                    />
                                  </span>
                                )}
                              </span>
                            </button>
                          </div>

                          {hasSubmenus && (
                            <div
                              className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out ${
                                isParentExpanded
                                  ? 'grid-rows-[1fr] opacity-100 mt-0.5'
                                  : 'grid-rows-[0fr] opacity-0'
                              }`}
                            >
                              <div className="overflow-hidden">
                                <ul className="ml-4 pl-2.5 border-l border-slate-200 dark:border-slate-700 space-y-0.5 py-0.5">
                                  {visibleSubItems.map((sub) => {
                                    const SubIcon = SUBMENU_ICON_MAP[sub.key] ?? ChevronRight;
                                    const isSubActive =
                                      isActive &&
                                      (activeSubmenu
                                        ? activeSubmenu === sub.key ||
                                          (sub.tabValue && activeSubmenu === sub.tabValue)
                                        : Boolean(sub.isDefault));
                                    const liveVal = sub.liveCountKey
                                      ? liveCounts?.[sub.liveCountKey]
                                      : undefined;

                                    return (
                                      <li key={sub.key}>
                                        <button
                                          type="button"
                                          onClick={() => {
                                            if (onNavigateSubmenu) {
                                              onNavigateSubmenu(item.id, sub);
                                            } else {
                                              onNavigate(item.id);
                                            }
                                            onCloseMobile();
                                          }}
                                          aria-current={isSubActive ? 'page' : undefined}
                                          className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md text-[12px] transition-colors duration-150 cursor-pointer whitespace-nowrap ${
                                            isSubActive
                                              ? 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-white font-semibold'
                                              : 'text-slate-600 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-800/70 hover:text-slate-900 dark:hover:text-white'
                                          }`}
                                        >
                                          <span className="flex items-center gap-2 min-w-0">
                                            <SubIcon
                                              className={`h-3.5 w-3.5 shrink-0 ${
                                                isSubActive
                                                  ? 'text-slate-900 dark:text-white'
                                                  : 'text-slate-400 dark:text-slate-500'
                                              }`}
                                            />
                                            <span className="truncate">{sub.label}</span>
                                          </span>
                                          {typeof liveVal === 'number' && (
                                            <span
                                              data-testid={`sidebar-count-${item.id}-${sub.key}`}
                                              className={`text-[10px] font-mono tabular-nums font-bold px-1.5 py-0.5 rounded shrink-0 ${
                                                liveVal > 0
                                                  ? 'bg-amber-500 text-slate-950'
                                                  : 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400'
                                              }`}
                                            >
                                              {liveVal}
                                            </span>
                                          )}
                                        </button>
                                      </li>
                                    );
                                  })}
                                </ul>
                              </div>
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              </div>
            </div>
          );
        })}
      </nav>

      {/* Bottom-left Footer with Live Ticking IST Clock */}
      <div className="mun-sidebar-footer px-4 py-3 border-t border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400 shrink-0 bg-white dark:bg-slate-900">
        <div className="font-bold text-slate-900 dark:text-white truncate uppercase tracking-tight">
          {BRAND.name}
        </div>
        <div className="mt-0.5 font-mono text-[11px] text-slate-500 dark:text-slate-400 truncate uppercase">
          {user.userId} · {user.role}
        </div>
        <div
          className="mt-0.5 font-mono tabular-nums text-[11px] text-slate-500 dark:text-slate-400 whitespace-nowrap"
          aria-live="off"
        >
          v{BRAND.version} · {istClock} IST
        </div>
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop Sidebar */}
      {!desktopCollapsed && (
        <aside className="hidden lg:block shrink-0 h-full min-h-0 no-print">
          {renderNavBody(false)}
        </aside>
      )}

      {/* Mobile / Tablet Slide-over Drawer */}
      {mobileOpen && (
        <div
          className="fixed inset-0 z-50 lg:hidden flex no-print"
          role="dialog"
          aria-modal="true"
          aria-label="Mobile Navigation"
        >
          <div
            className="fixed inset-0 bg-slate-950/50"
            onClick={onCloseMobile}
          />
          <div className="relative z-10 h-full">{renderNavBody(true)}</div>
        </div>
      )}
    </>
  );
};
