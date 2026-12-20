import React from 'react';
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
} from 'lucide-react';
import { BrandLogo } from '../components/BrandLogo';
import { BRAND } from '../assets/brand';
import { SIDEBAR_NAV_ITEMS } from '../modules/navigation';
import { PageKey, UserProfile } from '../modules/types';
import { useLanguage } from '../i18n/translations';

interface SidebarProps {
  activePage: PageKey;
  user: UserProfile;
  onNavigate: (page: PageKey) => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  unreadNotifications: number;
  logoSrc?: string | null;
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
  feedback: Star,
  'indianoil-lpg': Flame,
};

const GROUPS: Array<
  | 'Overview'
  | 'Citizen Portal'
  | 'Operations'
  | 'IndianOil LPG Management'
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
  'IndianOil LPG Management',
  'Finance',
  'Catalog & Team',
  'Reports & BI',
  'Security & Access',
  'Quality & Release',
  'System',
];

export const Sidebar: React.FC<SidebarProps> = ({
  activePage,
  user,
  onNavigate,
  mobileOpen,
  onCloseMobile,
  unreadNotifications,
  logoSrc,
}) => {
  const { t } = useLanguage();
  const [collapsedGroups, setCollapsedGroups] = React.useState<Record<string, boolean>>({});

  const toggleGroup = (group: string) => {
    setCollapsedGroups((prev) => ({ ...prev, [group]: !prev[group] }));
  };

  const canSeeNav = (itemId: PageKey, requiredPerm?: string): boolean => {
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
  };

  const navContent = (
    <div className="flex flex-col h-full bg-gradient-to-b from-[#071A4B] via-[#06143D] to-[#040E2B] text-white border-r border-[#122B6D] w-64 select-none">
      {/* Sidebar Brand Header */}
      <div className="h-16 px-3 flex items-center justify-between border-b border-white/10 shrink-0 bg-[#06143D]/80">
        <button
          type="button"
          onClick={() => {
            onNavigate(user.role === 'CUSTOMER' ? 'customer-portal' : 'dashboard');
            onCloseMobile();
          }}
          className="flex items-center gap-2 min-w-0 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 rounded cursor-pointer"
        >
          <BrandLogo size="sm" showWordmark={false} logoSrc={logoSrc} />
          <div className="min-w-0">
            <div className="text-sm font-extrabold tracking-tight text-white whitespace-nowrap truncate">
              MUN COMPUTER ERP
            </div>
            <div className="text-[10px] font-medium text-blue-200/80 whitespace-nowrap truncate">
              Digital Service · Better Tomorrow
            </div>
          </div>
        </button>
        <button
          type="button"
          onClick={onCloseMobile}
          aria-label="Close navigation menu"
          className="lg:hidden p-1.5 rounded-md text-blue-200 hover:text-white hover:bg-white/10 cursor-pointer shrink-0"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Navigation Groups */}
      <nav aria-label="Primary Sidebar" className="flex-1 overflow-y-auto px-2.5 py-3 space-y-2.5">
        {GROUPS.map((group) => {
          const items = SIDEBAR_NAV_ITEMS.filter(
            (item) => item.group === group && canSeeNav(item.id, item.requiredPermission)
          );
          if (items.length === 0) return null;
          const isCollapsed = Boolean(collapsedGroups[group]);

          return (
            <div key={group} className="space-y-1">
              {group !== 'Overview' && (
                <button
                  type="button"
                  onClick={() => toggleGroup(group)}
                  aria-expanded={!isCollapsed}
                  className="w-full flex items-center justify-between px-2.5 py-1.5 rounded bg-white/[0.05] hover:bg-white/[0.1] text-[10.5px] font-bold text-blue-200/85 tracking-wider uppercase transition-colors cursor-pointer"
                >
                  <span className="truncate">{t.navGroups[group] ?? group}</span>
                  {isCollapsed ? (
                    <ChevronRight className="h-3.5 w-3.5 text-blue-300/75 shrink-0" />
                  ) : (
                    <ChevronDown className="h-3.5 w-3.5 text-blue-300/75 shrink-0" />
                  )}
                </button>
              )}
              {!isCollapsed && (
                <ul className="space-y-0.5">
                  {items.map((item) => {
                    const Icon = ICON_MAP[item.id];
                    const isActive = activePage === item.id;
                    return (
                      <li key={item.id}>
                        <button
                          type="button"
                          onClick={() => {
                            onNavigate(item.id);
                            onCloseMobile();
                          }}
                          aria-current={isActive ? 'page' : undefined}
                          className={`w-full flex items-center justify-between gap-2.5 px-3 py-2 rounded-md text-[13px] transition-colors duration-150 cursor-pointer whitespace-nowrap ${
                            isActive
                              ? 'bg-gradient-to-r from-[#1460E0] to-[#0D4BBF] text-white font-semibold shadow-sm'
                              : 'text-slate-200/90 hover:bg-white/10 hover:text-white'
                          }`}
                        >
                          <span className="flex items-center gap-2.5 min-w-0">
                            <Icon
                              className={`h-4 w-4 shrink-0 ${
                                isActive ? 'text-white' : 'text-blue-200/80'
                              }`}
                            />
                            <span className="truncate">
                              {t.navLabels[item.id] ?? item.label}
                            </span>
                          </span>

                          {item.id === 'notifications' && unreadNotifications > 0 && (
                            <span className="text-[10px] font-mono tabular-nums font-bold px-1.5 py-0.5 rounded bg-[#E61C24] text-white">
                              {unreadNotifications}
                            </span>
                          )}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          );
        })}
      </nav>

      {/* Quiet Brand Footer */}
      <div className="px-4 py-3 border-t border-white/10 text-xs text-blue-200/75 shrink-0 bg-[#040E2B]/90">
        <div className="font-semibold text-white truncate">{BRAND.name}</div>
        <div className="mt-0.5 font-mono text-[11px] text-blue-200/80 truncate">
          {user.userId} · {user.role}
        </div>
        <div className="mt-0.5 tabular-nums text-[11px] text-blue-300/70">
          v{BRAND.version} · Phase 09 QA & Release
        </div>
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop Fixed Sidebar */}
      <aside className="hidden lg:block shrink-0 h-full min-h-0 no-print">{navContent}</aside>

      {/* Mobile / Tablet Slide-over Drawer */}
      {mobileOpen && (
        <div
          className="fixed inset-0 z-50 lg:hidden flex no-print"
          role="dialog"
          aria-modal="true"
          aria-label="Mobile Navigation"
        >
          <div
            className="fixed inset-0 bg-[#0B132B]/55"
            onClick={onCloseMobile}
          />
          <div className="relative z-10 h-full">{navContent}</div>
        </div>
      )}
    </>
  );
};
