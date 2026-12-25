import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  CreditCard,
  Database,
  Edit3,
  FileText,
  Filter,
  Layers,
  Search,
  Settings2,
  Trash2,
  Zap,
} from 'lucide-react';
import { Button } from '../Button';
import type {
  ErpServiceItem,
  ServiceCategoryItem,
  ServiceSubcategoryItem,
} from '../../modules/types';
import { formatCurrency } from '../../services/apiClient';

export type ServicesBrowserTabKey =
  | 'form'
  | 'docs'
  | 'sla'
  | 'automation'
  | 'pricing';

export type ServicesRateFilter = 'ALL' | 'CONFIGURED' | 'BLANK';
export type ServicesStatusFilter =
  | 'ALL'
  | 'Active'
  | 'Inactive'
  | 'Temporarily Suspended'
  | 'Archived';

export const SERVICES_OPTION_ITEMS: ReadonlyArray<{
  key: ServicesBrowserTabKey;
  label: string;
  Icon: React.ComponentType<{ className?: string }>;
}> = [
  { key: 'form', label: 'Form Builder', Icon: FileText },
  { key: 'docs', label: 'Required Documents', Icon: Layers },
  { key: 'sla', label: 'SLA Timeline', Icon: Settings2 },
  { key: 'automation', label: 'Automation Rules', Icon: Zap },
  { key: 'pricing', label: 'Pricing & Rates', Icon: Edit3 },
];

interface ServicesCategoryBrowserProps {
  activeOption: ServicesBrowserTabKey;
  editorOpen: boolean;
  onBackToList: () => void;
  onOpenOption: (svc: ErpServiceItem, option: ServicesBrowserTabKey) => void;
  dirtyTabs: Record<ServicesBrowserTabKey, boolean>;
  loading: boolean;
  canManageServices: boolean;
  canSyncCatalog: boolean;
  syncingCatalog: boolean;
  hasTombstones: boolean;
  onSyncCatalog: () => void;

  // Search & filters (rendered on top)
  searchQuery: string;
  onSearchQueryChange: (value: string) => void;
  statusFilter: ServicesStatusFilter;
  onStatusFilterChange: (value: ServicesStatusFilter) => void;
  rateFilter: ServicesRateFilter;
  onRateFilterChange: (value: ServicesRateFilter) => void;

  // Collapsible Category Navigation header state (preserved on Back)
  categoryNavExpanded: boolean;
  onToggleCategoryNav: () => void;

  // Real categories & subcategories
  categories: ServiceCategoryItem[];
  categoryCountMap: Map<number, number>;
  selectedCategoryFilter: string;
  selectedCategoryObj: ServiceCategoryItem | null;
  onSelectCategory: (categoryId: string) => void;

  // PVC Card Printing desk (stays first, keeps exact look & behaviour)
  pvcWorkspaceOpen: boolean;
  onSelectPvc: () => void;
  pvcWorkspaceContent: React.ReactNode;

  // Subcategories (inside open category)
  subcategories: ServiceSubcategoryItem[];
  subcategoryCountMap: Map<number, number>;
  selectedSubcategoryFilter: string;
  selectedSubcategoryObj: ServiceSubcategoryItem | null;
  onSelectSubcategory: (subcategoryId: string) => void;

  // Category / Subcategory Admin CRUD hooks
  onEditCategory: (cat: ServiceCategoryItem) => void;
  onDeleteCategory: (cat: ServiceCategoryItem) => void;
  onEditSubcategory: (sub: ServiceSubcategoryItem) => void;
  onDeleteSubcategory: (sub: ServiceSubcategoryItem) => void;

  // Full services list (filtered client-side per category with NO pagination)
  allServices: ErpServiceItem[];
  selectedServiceId: string | null;
  expandedServiceId: string | null;
  onToggleService: (svc: ErpServiceItem) => void;
  onDeleteService: (svc: ErpServiceItem) => void;
  onApplyService: (svc: ErpServiceItem) => void;

  // Focused option editor panel (rendered when editorOpen is true)
  children: React.ReactNode;
}

/**
 * Services catalog layout:
 * 1. Search & Filters on top
 * 2. Collapsible "Category Navigation (N Categories)" header -> vertical list
 *    with PVC Card Printing first, followed by all categories in real order with real counts.
 * 3. Clicking a category expands all its services directly under it (one open at a time,
 *    no pagination inside a category). Active search/filters expand all matching categories.
 * 4. Clicking a service expands the 5 options directly under it in exact order:
 *    Form Builder, Required Documents, SLA Timeline, Automation Rules, Pricing & Rates.
 * 5. Clicking an option opens that option's existing editor with a Back button returning
 *    to the same open category and expanded service.
 */
export const ServicesCategoryBrowser: React.FC<ServicesCategoryBrowserProps> = ({
  activeOption,
  editorOpen,
  onBackToList,
  onOpenOption,
  dirtyTabs,
  loading,
  canManageServices,
  canSyncCatalog,
  syncingCatalog,
  hasTombstones,
  onSyncCatalog,
  searchQuery,
  onSearchQueryChange,
  statusFilter,
  onStatusFilterChange,
  rateFilter,
  onRateFilterChange,
  categoryNavExpanded,
  onToggleCategoryNav,
  categories,
  categoryCountMap,
  selectedCategoryFilter,
  selectedCategoryObj,
  onSelectCategory,
  pvcWorkspaceOpen,
  onSelectPvc,
  pvcWorkspaceContent,
  subcategories,
  subcategoryCountMap,
  selectedSubcategoryFilter,
  selectedSubcategoryObj,
  onSelectSubcategory,
  onEditCategory,
  onDeleteCategory,
  onEditSubcategory,
  onDeleteSubcategory,
  allServices,
  selectedServiceId,
  expandedServiceId,
  onToggleService,
  onDeleteService,
  onApplyService,
  children,
}) => {
  const normalizedQuery = searchQuery.trim().toLowerCase();
  const isFiltering =
    Boolean(normalizedQuery) || statusFilter !== 'ALL' || rateFilter !== 'ALL';
  const filterSignature = `${normalizedQuery}|${statusFilter}|${rateFilter}`;

  // Allow user to manually collapse/expand matching categories while a filter is active
  const [filterCollapsedCats, setFilterCollapsedCats] = useState<Set<string>>(
    () => new Set()
  );
  // Allow collapsing the header even when filtering if clicked explicitly
  const [filterHeaderCollapsed, setFilterHeaderCollapsed] = useState(false);

  useEffect(() => {
    setFilterCollapsedCats(new Set());
    setFilterHeaderCollapsed(false);
  }, [filterSignature]);

  // Filter services by search + status + rate across all categories
  const matchedServices = useMemo(() => {
    return allServices.filter((s) => {
      if (statusFilter !== 'ALL' && s.status !== statusFilter) return false;
      const charge = s.totalCustomerCharge ?? s.customerCharge ?? 0;
      if (rateFilter === 'CONFIGURED' && charge <= 0) return false;
      if (rateFilter === 'BLANK' && charge > 0) return false;
      if (normalizedQuery) {
        const hit =
          (s.serialNumber || '').toLowerCase().includes(normalizedQuery) ||
          s.serviceId.toLowerCase().includes(normalizedQuery) ||
          s.serviceCode.toLowerCase().includes(normalizedQuery) ||
          s.name.toLowerCase().includes(normalizedQuery) ||
          s.categoryName.toLowerCase().includes(normalizedQuery) ||
          (s.subcategoryName || '').toLowerCase().includes(normalizedQuery);
        if (!hit) return false;
      }
      return true;
    });
  }, [allServices, statusFilter, rateFilter, normalizedQuery]);

  // Group matched services by categoryId (preserving real order)
  const servicesByCategoryId = useMemo(() => {
    const map = new Map<number, ErpServiceItem[]>();
    for (const svc of matchedServices) {
      const list = map.get(svc.categoryId);
      if (list) list.push(svc);
      else map.set(svc.categoryId, [svc]);
    }
    return map;
  }, [matchedServices]);

  const effectiveNavExpanded = isFiltering
    ? !filterHeaderCollapsed
    : categoryNavExpanded;

  const visibleCategories = useMemo(() => {
    if (!isFiltering) return categories;
    return categories.filter((cat) => (servicesByCategoryId.get(cat.id)?.length ?? 0) > 0);
  }, [categories, isFiltering, servicesByCategoryId]);

  const handleHeaderToggle = () => {
    if (isFiltering) {
      setFilterHeaderCollapsed((prev) => !prev);
    } else {
      onToggleCategoryNav();
    }
  };

  const handleCategoryRowClick = (catIdStr: string) => {
    if (isFiltering) {
      setFilterCollapsedCats((prev) => {
        const next = new Set(prev);
        if (next.has(catIdStr)) next.delete(catIdStr);
        else next.add(catIdStr);
        return next;
      });
      return;
    }
    onSelectCategory(catIdStr);
  };

  const activeOptionLabel =
    SERVICES_OPTION_ITEMS.find((item) => item.key === activeOption)?.label ??
    'Form Builder';

  const backLabel = selectedCategoryObj
    ? `Back to ${selectedCategoryObj.name}`
    : 'Back to Services';

  // Focused editor view with Back button returning to the exact open category & service
  if (editorOpen) {
    return (
      <div className="space-y-4" data-services-browser-option={activeOption} data-services-view="editor">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={onBackToList}
            icon={<ArrowLeft className="h-3.5 w-3.5" />}
          >
            {backLabel}
          </Button>
          <span className="text-xs font-medium text-neutral-500 dark:text-neutral-400">
            {activeOptionLabel}
          </span>
        </div>

        <div className="bg-white dark:bg-[#0B132B]/90 border border-slate-200 dark:border-slate-800 rounded-lg p-4 sm:p-5 space-y-4">
          {children}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4" data-services-browser-option={activeOption} data-services-view="list">
      {/* 1. Search & Filters Bar (top) */}
      <div className="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3 bg-white dark:bg-[#0B132B]/90 border border-slate-200 dark:border-slate-800 rounded-lg p-3">
        <div className="relative w-full md:w-96">
          <Search className="absolute left-3 top-2.5 h-4 w-4 text-neutral-400" />
          <input
            value={searchQuery}
            onChange={(e) => onSearchQueryChange(e.target.value)}
            placeholder="Search S.No, service name, MC2627SRV code, MCS ID, category..."
            className="w-full h-9 pl-9 pr-3 text-xs bg-[#F4F6FA] dark:bg-[#070D1F] border border-slate-200 dark:border-slate-800 rounded-md focus:outline-none focus:ring-1 focus:ring-neutral-950 dark:focus:ring-blue-500 text-[#0B132B] dark:text-slate-100"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2 w-full md:w-auto">
          <div className="flex items-center gap-1.5 text-xs text-neutral-500">
            <Filter className="h-3.5 w-3.5" />
            <span>Filters:</span>
          </div>
          <select
            value={statusFilter}
            onChange={(e) =>
              onStatusFilterChange(e.target.value as ServicesStatusFilter)
            }
            className="h-9 px-3 text-xs bg-[#F4F6FA] dark:bg-[#070D1F] border border-slate-200 dark:border-slate-800 rounded-md text-[#0B132B] dark:text-slate-100 flex-1 sm:flex-none min-w-0"
          >
            <option value="ALL">All Statuses</option>
            <option value="Active">Active Only</option>
            <option value="Inactive">Inactive Only</option>
            <option value="Temporarily Suspended">Temporarily Suspended</option>
            <option value="Archived">Archived Only</option>
          </select>
          <select
            value={rateFilter}
            onChange={(e) => onRateFilterChange(e.target.value as ServicesRateFilter)}
            className="h-9 px-3 text-xs bg-[#F4F6FA] dark:bg-[#070D1F] border border-slate-200 dark:border-slate-800 rounded-md text-[#0B132B] dark:text-slate-100 flex-1 sm:flex-none min-w-0"
          >
            <option value="ALL">All Rates</option>
            <option value="CONFIGURED">Configured (Charge &gt; 0)</option>
            <option value="BLANK">Blank / Unconfigured (₹0)</option>
          </select>
        </div>
      </div>

      {/* 2. Collapsible Category Navigation (Vertical Accordion List) */}
      <div className="bg-white dark:bg-[#0B132B]/90 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
        <button
          type="button"
          onClick={handleHeaderToggle}
          aria-expanded={effectiveNavExpanded}
          className="w-full px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-left hover:bg-[#F4F6FA] dark:hover:bg-neutral-800/40 transition-colors cursor-pointer"
        >
          <span className="inline-flex items-center gap-2 text-xs font-semibold text-neutral-700 dark:text-neutral-200">
            <span>Category Navigation ({categories.length} Categories)</span>
            {effectiveNavExpanded ? (
              <ChevronUp className="h-4 w-4 text-neutral-500" />
            ) : (
              <ChevronDown className="h-4 w-4 text-neutral-500" />
            )}
          </span>
          <span className="text-xs text-neutral-500 dark:text-neutral-400 tabular-nums">
            Showing {matchedServices.length} of {allServices.length} Service(s)
          </span>
        </button>

        {effectiveNavExpanded && (
          <div className="border-t border-slate-200 dark:border-slate-800 p-3 space-y-2 bg-[#F4F6FA]/50 dark:bg-[#070D1F]/50">
            {loading ? (
              <div className="p-6 text-xs text-neutral-500 text-center bg-white dark:bg-[#0B132B]/90 rounded-lg border border-slate-200 dark:border-slate-800">
                Loading central services catalog...
              </div>
            ) : (
              <>
                {/* PVC Card Printing stays FIRST and keeps its current look & desk */}
                <div className="rounded-lg border border-[#0D2A6C]/25 dark:border-[#0D2A6C] overflow-hidden bg-white dark:bg-[#0B132B]/90">
                  <button
                    type="button"
                    onClick={onSelectPvc}
                    aria-expanded={pvcWorkspaceOpen}
                    className={`w-full px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-left text-xs font-semibold transition-colors cursor-pointer ${
                      pvcWorkspaceOpen
                        ? 'bg-[#0D2A6C] text-white dark:bg-blue-500 dark:text-white'
                        : 'bg-[#0D2A6C]/5 dark:bg-blue-950/40 text-[#0D2A6C] dark:text-blue-300 hover:bg-[#0D2A6C]/10 dark:hover:bg-[#0D2A6C]/50'
                    }`}
                  >
                    <span className="inline-flex flex-wrap items-center gap-2 min-w-0">
                      <CreditCard className="h-4 w-4 shrink-0" />
                      <span>PVC Card Printing</span>
                      <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-black/10 dark:bg-white/15">
                        Desk &amp; 8 Reports
                      </span>
                    </span>
                    {pvcWorkspaceOpen ? (
                      <ChevronUp className="h-4 w-4 shrink-0" />
                    ) : (
                      <ChevronDown className="h-4 w-4 shrink-0" />
                    )}
                  </button>
                  {pvcWorkspaceOpen && (
                    <div className="border-t border-[#0D2A6C]/20 dark:border-[#0D2A6C] p-3 sm:p-4 bg-white dark:bg-[#0B132B]/90">
                      {pvcWorkspaceContent}
                    </div>
                  )}
                </div>

                {/* Empty / Seed state */}
                {isFiltering && visibleCategories.length === 0 ? (
                  <div className="p-6 text-xs text-neutral-500 text-center bg-white dark:bg-[#0B132B]/90 rounded-lg border border-slate-200 dark:border-slate-800 space-y-3">
                    <p>No services found matching filters.</p>
                    {allServices.length === 0 && canSyncCatalog && (
                      <Button
                        type="button"
                        size="sm"
                        variant="primary"
                        loading={syncingCatalog}
                        onClick={onSyncCatalog}
                        icon={<Database className="h-3.5 w-3.5" />}
                      >
                        {hasTombstones ? 'Restore Deleted & Seed Catalog' : 'Sync / Seed Master Services'}
                      </Button>
                    )}
                  </div>
                ) : allServices.length === 0 && visibleCategories.length === 0 ? (
                  <div className="p-6 text-xs text-neutral-500 text-center bg-white dark:bg-[#0B132B]/90 rounded-lg border border-slate-200 dark:border-slate-800 space-y-3">
                    <p>No categories or services found.</p>
                    {canSyncCatalog && (
                      <Button
                        type="button"
                        size="sm"
                        variant="primary"
                        loading={syncingCatalog}
                        onClick={onSyncCatalog}
                        icon={<Database className="h-3.5 w-3.5" />}
                      >
                        {hasTombstones ? 'Restore Deleted & Seed Catalog' : 'Sync / Seed Master Services'}
                      </Button>
                    )}
                  </div>
                ) : (
                  visibleCategories.map((cat) => {
                    const catIdStr = String(cat.id);
                    const totalCount = categoryCountMap.get(cat.id) || 0;
                    const catMatches = servicesByCategoryId.get(cat.id) ?? [];
                    const isOpen = isFiltering
                      ? !filterCollapsedCats.has(catIdStr)
                      : !pvcWorkspaceOpen && String(selectedCategoryFilter) === catIdStr;

                    const catSubcategories = subcategories.filter(
                      (sc) => Number(sc.categoryId) === Number(cat.id)
                    );
                    const applySubFilter =
                      !isFiltering &&
                      selectedCategoryFilter === catIdStr &&
                      selectedSubcategoryFilter !== 'ALL';
                    const displayedCatServices = applySubFilter
                      ? catMatches.filter(
                          (s) => String(s.subcategoryId ?? '') === String(selectedSubcategoryFilter)
                        )
                      : catMatches;

                    return (
                      <div
                        key={cat.id}
                        className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B132B]/90 overflow-hidden"
                      >
                        {/* Category Header Row */}
                        <div
                          className={`flex items-center justify-between gap-2 px-4 py-3 transition-colors ${
                            isOpen
                              ? 'bg-[#0B132B] text-white dark:bg-[#0D2A6C] dark:text-white'
                              : 'hover:bg-[#F4F6FA] dark:hover:bg-neutral-800/40 text-[#0B132B] dark:text-slate-100'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => handleCategoryRowClick(catIdStr)}
                            aria-expanded={isOpen}
                            className="flex-1 min-w-0 flex items-center justify-between gap-2 text-left text-xs sm:text-sm font-semibold cursor-pointer"
                          >
                            <span className="break-words min-w-0">
                              {cat.name}{' '}
                              <span
                                className={`font-mono text-[11px] font-normal ${
                                  isOpen
                                    ? 'text-white/80'
                                    : 'text-neutral-500 dark:text-neutral-400'
                                }`}
                              >
                                ({isFiltering ? `${catMatches.length} of ${totalCount}` : totalCount})
                              </span>
                            </span>
                            {isOpen ? (
                              <ChevronUp className="h-4 w-4 shrink-0" />
                            ) : (
                              <ChevronDown className="h-4 w-4 shrink-0 text-neutral-400" />
                            )}
                          </button>

                          {canManageServices && isOpen && !isFiltering && (
                            <span className="inline-flex items-center gap-1 bg-white/15 px-2 py-0.5 rounded shrink-0">
                              <span className="hidden sm:inline font-mono text-[10px]">
                                {cat.code}
                              </span>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onEditCategory(cat);
                                }}
                                className="p-0.5 text-white/85 hover:text-white cursor-pointer"
                                title={`Edit category ${cat.name}`}
                              >
                                <Edit3 className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onDeleteCategory(cat);
                                }}
                                className="p-0.5 text-white/85 hover:text-red-300 cursor-pointer"
                                title={`Delete category ${cat.name}`}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </span>
                          )}
                        </div>

                        {/* Expanded Category Content: Subcategory filter + ALL services (NO pagination) */}
                        {isOpen && (
                          <div className="border-t border-slate-200 dark:border-slate-800">
                            {!isFiltering && catSubcategories.length > 0 && (
                              <div className="px-3 sm:px-4 py-2.5 bg-[#F4F6FA]/70 dark:bg-[#070D1F]/60 border-b border-slate-200/80 dark:border-slate-800 space-y-2">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <span className="text-[11px] font-medium text-neutral-500 dark:text-neutral-400">
                                    Subcategories ({catSubcategories.length})
                                  </span>
                                  {selectedSubcategoryObj &&
                                    Number(selectedSubcategoryObj.categoryId) === Number(cat.id) &&
                                    canManageServices && (
                                      <span className="inline-flex items-center gap-1 bg-neutral-100 dark:bg-neutral-800 px-2 py-0.5 rounded text-xs">
                                        <span className="font-mono text-[11px]">
                                          {selectedSubcategoryObj.code}
                                        </span>
                                        <button
                                          type="button"
                                          onClick={() => onEditSubcategory(selectedSubcategoryObj)}
                                          className="p-0.5 text-neutral-600 hover:text-[#0B132B] dark:text-neutral-300 dark:hover:text-white cursor-pointer"
                                          title={`Edit subcategory ${selectedSubcategoryObj.name}`}
                                        >
                                          <Edit3 className="h-3.5 w-3.5" />
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => onDeleteSubcategory(selectedSubcategoryObj)}
                                          className="p-0.5 text-neutral-500 hover:text-[#E61C24] dark:hover:text-red-400 cursor-pointer"
                                          title={`Delete subcategory ${selectedSubcategoryObj.name}`}
                                        >
                                          <Trash2 className="h-3.5 w-3.5" />
                                        </button>
                                      </span>
                                    )}
                                </div>
                                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                                  <button
                                    type="button"
                                    onClick={() => onSelectSubcategory('ALL')}
                                    className={`px-2.5 py-1 rounded-md font-medium transition-colors cursor-pointer ${
                                      selectedSubcategoryFilter === 'ALL'
                                        ? 'bg-neutral-800 text-white dark:bg-neutral-200 dark:text-[#0B132B]'
                                        : 'bg-white dark:bg-neutral-800/70 text-neutral-600 dark:text-neutral-300 border border-slate-200 dark:border-slate-700 hover:bg-neutral-100 dark:hover:bg-neutral-700'
                                    }`}
                                  >
                                    All Subcategories
                                  </button>
                                  {catSubcategories.map((sub) => {
                                    const subCount = subcategoryCountMap.get(sub.id) || 0;
                                    const isSubSel =
                                      String(selectedSubcategoryFilter) === String(sub.id);
                                    return (
                                      <button
                                        key={sub.id}
                                        type="button"
                                        onClick={() => onSelectSubcategory(String(sub.id))}
                                        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md font-medium transition-colors cursor-pointer ${
                                          isSubSel
                                            ? 'bg-neutral-800 text-white dark:bg-neutral-200 dark:text-[#0B132B]'
                                            : 'bg-white dark:bg-neutral-800/70 text-neutral-600 dark:text-neutral-300 border border-slate-200 dark:border-slate-700 hover:bg-neutral-100 dark:hover:bg-neutral-700'
                                        }`}
                                      >
                                        <span>{sub.name}</span>
                                        <span className="text-[10px] opacity-75 font-mono">
                                          ({subCount})
                                        </span>
                                      </button>
                                    );
                                  })}
                                </div>
                              </div>
                            )}

                            {/* Services List (no pagination inside a category) */}
                            {displayedCatServices.length === 0 ? (
                              <div className="px-4 py-5 text-xs text-neutral-500 text-center">
                                No services in this category.
                              </div>
                            ) : (
                              <div className="divide-y divide-neutral-100 dark:divide-neutral-800">
                                {displayedCatServices.map((svc) => {
                                  const isSelected = selectedServiceId === svc.serviceId;
                                  const isExpanded = expandedServiceId === svc.serviceId;
                                  const totalFee =
                                    svc.totalCustomerCharge ?? svc.customerCharge ?? 0;

                                  return (
                                    <div
                                      key={svc.serviceId}
                                      className={`transition-colors ${
                                        isExpanded
                                          ? 'bg-[#F4F6FA]/80 dark:bg-neutral-800/40'
                                          : 'bg-white dark:bg-[#0B132B]/90'
                                      }`}
                                    >
                                      {/* Service Row */}
                                      <div
                                        onClick={() => onToggleService(svc)}
                                        role="button"
                                        tabIndex={0}
                                        aria-expanded={isExpanded}
                                        onKeyDown={(e) => {
                                          if (e.key === 'Enter' || e.key === ' ') {
                                            e.preventDefault();
                                            onToggleService(svc);
                                          }
                                        }}
                                        className={`p-3 sm:p-4 cursor-pointer transition-colors ${
                                          isExpanded
                                            ? 'border-l-2 border-[#0B132B] dark:border-blue-400'
                                            : 'hover:bg-[#F4F6FA]/70 dark:hover:bg-neutral-800/30'
                                        }`}
                                      >
                                        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                                          <div className="min-w-0 flex-1">
                                            <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-neutral-500 dark:text-neutral-400">
                                              <span className="px-1.5 py-0.5 rounded bg-neutral-100 dark:bg-neutral-800 text-neutral-800 dark:text-neutral-200 font-semibold">
                                                #{svc.serialNumber || String(svc.displayOrder ?? svc.id).padStart(3, '0')}
                                              </span>
                                              <span className="break-all sm:break-normal">
                                                {svc.serviceCode}
                                                {svc.subcategoryName
                                                  ? ` · ${svc.subcategoryName}`
                                                  : ''}
                                              </span>
                                            </div>
                                            <div className="flex items-center gap-1.5 font-semibold text-sm text-[#0B132B] dark:text-white mt-1 break-words">
                                              <span>{svc.name}</span>
                                              {isExpanded ? (
                                                <ChevronUp className="h-3.5 w-3.5 shrink-0 text-neutral-500" />
                                              ) : (
                                                <ChevronDown className="h-3.5 w-3.5 shrink-0 text-neutral-400" />
                                              )}
                                            </div>
                                          </div>

                                          <div className="flex items-center justify-between sm:justify-end gap-2 shrink-0">
                                            <div className="sm:text-right">
                                              <div className="font-mono text-xs font-semibold text-[#0B132B] dark:text-white">
                                                {formatCurrency(totalFee)}
                                              </div>
                                              {canManageServices && (
                                                <div className="font-mono text-[10px] text-emerald-700 dark:text-emerald-400">
                                                  Prof: {formatCurrency(svc.profitAmount)}
                                                </div>
                                              )}
                                            </div>

                                            <div className="flex items-center gap-1.5">
                                              {svc.status === 'Active' &&
                                                svc.availability === 'Available' && (
                                                  <Button
                                                    size="sm"
                                                    variant="primary"
                                                    onClick={(e) => {
                                                      e.stopPropagation();
                                                      onApplyService(svc);
                                                    }}
                                                  >
                                                    Apply Service
                                                  </Button>
                                                )}
                                              {canManageServices && (
                                                <button
                                                  type="button"
                                                  onClick={(e) => {
                                                    e.stopPropagation();
                                                    onDeleteService(svc);
                                                  }}
                                                  className="p-1.5 text-neutral-400 hover:text-[#E61C24] dark:hover:text-red-400 rounded transition-colors cursor-pointer"
                                                  title={`Delete service ${svc.serviceCode || svc.serviceId}`}
                                                >
                                                  <Trash2 className="h-4 w-4" />
                                                </button>
                                              )}
                                            </div>
                                          </div>
                                        </div>

                                        <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-[11px] text-neutral-500 dark:text-neutral-400">
                                          <span
                                            className={`inline-block font-mono px-1.5 py-0.5 rounded text-[10px] ${
                                              svc.status === 'Active'
                                                ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
                                                : 'bg-neutral-200 text-neutral-700 dark:bg-neutral-800 dark:text-neutral-300'
                                            }`}
                                          >
                                            {svc.status}
                                          </span>
                                          {svc.isDailyLimitEnabled &&
                                          svc.dailyBookingLimit !== null &&
                                          svc.dailyBookingLimit !== undefined &&
                                          Number(svc.dailyBookingLimit) > 0 ? (
                                            <span className="inline-block font-mono px-1.5 py-0.5 rounded text-[10px] bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-300 border border-amber-300/60 dark:border-amber-800">
                                              Limit: {Math.floor(Number(svc.dailyBookingLimit))}/day
                                            </span>
                                          ) : (
                                            <span className="inline-block font-mono px-1.5 py-0.5 rounded text-[10px] bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                                              Unlimited
                                            </span>
                                          )}
                                          <span>
                                            Form v{svc.currentFormVersion} ·{' '}
                                            {svc.requiredDocuments.length} docs · SLA{' '}
                                            {svc.sla?.expectedDays ?? 3}d
                                          </span>
                                        </div>
                                      </div>

                                      {/* 5 Inline Options directly under the expanded service */}
                                      {isExpanded && (
                                        <div className="px-3 sm:px-4 pb-3.5 pt-2 border-t border-slate-200/70 dark:border-slate-800/80 border-l-2 border-l-[#0B132B] dark:border-l-blue-400">
                                          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2">
                                            {SERVICES_OPTION_ITEMS.map(({ key, label, Icon }) => {
                                              const isDirtyOption =
                                                isSelected && Boolean(dirtyTabs[key]);
                                              const isActiveOpt =
                                                isSelected && activeOption === key;
                                              return (
                                                <button
                                                  key={key}
                                                  type="button"
                                                  onClick={() => onOpenOption(svc, key)}
                                                  className={`inline-flex items-center justify-center sm:justify-start gap-2 px-3 py-2 rounded-md border text-xs font-medium transition-colors cursor-pointer ${
                                                    isActiveOpt
                                                      ? 'bg-[#0B132B] text-white border-[#0B132B] dark:bg-[#0D2A6C] dark:text-white dark:border-[#0D2A6C]'
                                                      : 'bg-white dark:bg-[#070D1F] border-slate-200 dark:border-slate-700 text-[#0B132B] dark:text-slate-200 hover:bg-neutral-100 dark:hover:bg-neutral-800'
                                                  }`}
                                                >
                                                  <Icon className="h-3.5 w-3.5 shrink-0" />
                                                  <span className="truncate">{label}</span>
                                                  {isDirtyOption && (
                                                    <span
                                                      title="Unsaved changes"
                                                      className="inline-block h-2 w-2 rounded-full bg-amber-500 shrink-0 ml-auto"
                                                    />
                                                  )}
                                                </button>
                                              );
                                            })}
                                          </div>
                                        </div>
                                      )}
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
