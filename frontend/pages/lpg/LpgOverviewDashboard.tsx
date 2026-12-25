import React, { useMemo, useState } from 'react';
import {
  AlarmClock,
  ClipboardList,
  IndianRupee,
  Plus,
  Printer,
  Wallet,
  X,
} from 'lucide-react';
import type { LpgCrmConsumerSnapshot, LpgOverviewPayload } from '../../services/lpgApi';
import {
  computeLpgTodaysWork,
  istTodayIso,
  type LpgCaseRecord,
  type LpgTodaysWorkFilterKey,
} from '../../../shared/lpgTypes';
import { resolveLpgCustomerName, type LpgTabKey } from './LpgSubPanelsA';

interface LpgOverviewDashboardProps {
  data: LpgOverviewPayload;
  consumers: LpgCrmConsumerSnapshot[];
  lpgCases: LpgCaseRecord[];
  canOperate: boolean;
  onNavigateTab: (tab: LpgTabKey, filterKey?: LpgTodaysWorkFilterKey) => void;
  onOpenNewCase?: () => void;
}

type RangeDays = 7 | 30;
type ActivityLimit = 10 | 50 | 100;

interface DailyChartPoint {
  isoDate: string;
  label: string;
  booked: number;
  delivered: number;
  pending: number;
  collection: number;
  due: number;
}

interface ActivityLogItem {
  id: string;
  refId: string;
  customerName: string;
  workType:
    | 'Gas Booking'
    | 'Payment & Slip'
    | 'Gas Delivery'
    | 'New Customer Add'
    | 'Customer Due'
    | 'LPG Case';
  details: string;
  status: string;
  statusTone: 'blue' | 'emerald' | 'amber' | 'red' | 'teal' | 'slate';
  actionType: 'print' | 'view';
  targetTab: LpgTabKey;
  sortTime: number;
  slipMeta?: {
    date: string;
    mobile?: string;
    consumerNumber?: string;
    amount?: number;
    paymentMode?: string;
    officialRef?: string;
    note?: string;
  };
}

function getTodayIstIso(): string {
  return new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
}

function shiftIsoDate(iso: string, deltaDays: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + deltaDays));
  return dt.toISOString().slice(0, 10);
}

function diffDaysIso(fromIso: string, toIso: string): number {
  const [y1, m1, d1] = fromIso.slice(0, 10).split('-').map(Number);
  const [y2, m2, d2] = toIso.slice(0, 10).split('-').map(Number);
  const a = Date.UTC(y1, (m1 || 1) - 1, d1 || 1);
  const b = Date.UTC(y2, (m2 || 1) - 1, d2 || 1);
  return Math.round((b - a) / 86_400_000);
}

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function formatShortDate(iso: string): string {
  const parts = iso.split('-');
  const m = Number(parts[1]) - 1;
  const d = Number(parts[2]);
  return `${d} ${MONTHS_SHORT[m] ?? ''}`;
}

function formatInrCompact(value: number): string {
  if (value >= 1000) {
    const k = value / 1000;
    return `₹${Number.isInteger(k) ? k : k.toFixed(1)}k`;
  }
  return `₹${Math.round(value)}`;
}

function formatInr(value: number): string {
  return `₹${Math.round(value).toLocaleString('en-IN')}`;
}

function computeNiceAxisMax(rawMax: number, minMax: number, steps = 4): number {
  if (rawMax <= 0) return minMax;
  const target = Math.max(rawMax * 1.15, minMax);
  const roughStep = target / steps;
  const mag = Math.pow(10, Math.floor(Math.log10(roughStep)));
  const norm = roughStep / mag;
  const niceNorm = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10;
  return niceNorm * mag * steps;
}

function buildSmoothPath(points: Array<{ x: number; y: number }>): string {
  if (points.length === 0) return '';
  if (points.length === 1) return `M ${points[0].x} ${points[0].y}`;
  let d = `M ${points[0].x.toFixed(2)} ${points[0].y.toFixed(2)}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[Math.max(0, i - 1)];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[Math.min(points.length - 1, i + 2)];
    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = p1.y + (p2.y - p0.y) / 6;
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = p2.y - (p3.y - p1.y) / 6;
    d += ` C ${cp1x.toFixed(2)} ${cp1y.toFixed(2)}, ${cp2x.toFixed(2)} ${cp2y.toFixed(2)}, ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`;
  }
  return d;
}

function parseTimestamp(value?: string | null): number {
  if (!value) return 0;
  const ts = Date.parse(value.length === 10 ? `${value}T00:00:00+05:30` : value);
  return Number.isFinite(ts) ? ts : 0;
}

function cylinderShortLabel(type?: string): string {
  if (!type) return '14.2 kg';
  if (type.includes('19')) return '19.0 kg Comm.';
  if (type.includes('5')) return '5.0 kg';
  return '14.2 kg';
}

/** Circular orange-and-blue IndianOil LPG emblem */
const IndianOilEmblem: React.FC = () => (
  <svg
    viewBox="0 0 48 48"
    className="h-10 w-10 shrink-0"
    aria-hidden="true"
  >
    <circle cx="24" cy="24" r="22" fill="#F97316" stroke="#1E3A8A" strokeWidth="2" />
    <circle cx="24" cy="24" r="18.5" fill="none" stroke="#FFFFFF" strokeWidth="1.5" opacity="0.9" />
    <rect x="4.5" y="18.5" width="39" height="11" rx="2" fill="#1E3A8A" />
    <text
      x="24"
      y="26.5"
      textAnchor="middle"
      fill="#FFFFFF"
      fontSize="7.4"
      fontWeight="800"
      fontFamily="system-ui, -apple-system, sans-serif"
      letterSpacing="0.3"
    >
      IndianOil
    </text>
  </svg>
);

/** Crisp Cylinder outline icon matching the KPI card design */
const CylinderIcon: React.FC<{ className?: string }> = ({ className = 'h-5 w-5' }) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.7"
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
    aria-hidden="true"
  >
    <path d="M9 4h6" />
    <path d="M10 4v2.5" />
    <path d="M14 4v2.5" />
    <rect x="7" y="6.5" width="10" height="12.5" rx="3" />
    <path d="M7 11h10" />
    <path d="M9 19v1.5h6V19" />
  </svg>
);

const STATUS_BADGE_CLASS: Record<ActivityLogItem['statusTone'], string> = {
  blue: 'bg-blue-50 text-blue-700 border-blue-200/70 dark:bg-blue-950/50 dark:text-blue-300 dark:border-blue-800/60',
  emerald: 'bg-emerald-50 text-emerald-700 border-emerald-200/70 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800/60',
  amber: 'bg-amber-50 text-amber-800 border-amber-200/70 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800/60',
  red: 'bg-red-50 text-red-700 border-red-200/70 dark:bg-red-950/50 dark:text-red-300 dark:border-red-800/60',
  teal: 'bg-teal-50 text-teal-700 border-teal-200/70 dark:bg-teal-950/50 dark:text-teal-300 dark:border-teal-800/60',
  slate: 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
};

function resolveBookingTone(status: string): ActivityLogItem['statusTone'] {
  if (status === 'Delivered') return 'emerald';
  if (status === 'Booked') return 'blue';
  if (status === 'Pending Verification') return 'amber';
  if (status === 'Cancelled') return 'red';
  return 'slate';
}

export const LpgOverviewDashboard: React.FC<LpgOverviewDashboardProps> = ({
  data,
  consumers,
  lpgCases,
  canOperate,
  onNavigateTab,
  onOpenNewCase,
}) => {
  const [barRange, setBarRange] = useState<RangeDays>(7);
  const [trendRange, setTrendRange] = useState<RangeDays>(7);
  const [activityLimit, setActivityLimit] = useState<ActivityLimit>(10);
  const [hoveredBarIdx, setHoveredBarIdx] = useState<number | null>(null);
  const [hoveredTrendIdx, setHoveredTrendIdx] = useState<number | null>(null);
  const [activeSlip, setActiveSlip] = useState<ActivityLogItem | null>(null);

  const todayIst = useMemo(() => istTodayIso(), []);
  const customerMap = useMemo(() => new Map(consumers.map((c) => [c.customerId, c])), [consumers]);
  const connectionMap = useMemo(() => new Map(data.connections.map((c) => [c.connectionId, c])), [data.connections]);

  const todaysWork = useMemo(
    () =>
      computeLpgTodaysWork({
        followUps: data.followUps,
        deliveries: data.deliveries,
        collections: data.collections,
        paymentTransactions: data.paymentTransactions,
        complaints: data.complaints,
        hoseDue: data.hoseDue,
        todayIso: todayIst,
      }),
    [data.followUps, data.deliveries, data.collections, data.paymentTransactions, data.complaints, data.hoseDue, todayIst]
  );

  const todaysWorkCards: Array<{
    key: LpgTodaysWorkFilterKey;
    label: string;
    count: number;
    sublabel: string;
    tab: LpgTabKey;
    accent: string;
  }> = [
    {
      key: 'TODAY_FOLLOWUPS',
      label: "Today's Follow-ups",
      count: todaysWork.todayFollowUps,
      sublabel: 'Open due today (IST)',
      tab: 'followups',
      accent: 'text-[#0D2A6C] dark:text-blue-300',
    },
    {
      key: 'OVERDUE_FOLLOWUPS',
      label: 'Overdue Follow-ups',
      count: todaysWork.overdueFollowUps,
      sublabel: 'Past due open follow-ups',
      tab: 'followups',
      accent: todaysWork.overdueFollowUps > 0 ? 'text-red-700 dark:text-red-400' : 'text-slate-700 dark:text-slate-300',
    },
    {
      key: 'PENDING_DELIVERIES',
      label: 'Pending Deliveries',
      count: todaysWork.pendingDeliveries,
      sublabel: 'Not yet delivered',
      tab: 'deliveries',
      accent: todaysWork.pendingDeliveries > 0 ? 'text-amber-700 dark:text-amber-400' : 'text-slate-700 dark:text-slate-300',
    },
    {
      key: 'PAYMENT_DUES',
      label: 'Payment Dues',
      count: todaysWork.paymentDues,
      sublabel: 'Open balance records',
      tab: 'payments',
      accent: todaysWork.paymentDues > 0 ? 'text-red-700 dark:text-red-400' : 'text-slate-700 dark:text-slate-300',
    },
    {
      key: 'OPEN_COMPLAINTS',
      label: 'Open Complaints',
      count: todaysWork.openComplaints,
      sublabel: 'Open & escalated',
      tab: 'complaints',
      accent: todaysWork.openComplaints > 0 ? 'text-amber-700 dark:text-amber-400' : 'text-slate-700 dark:text-slate-300',
    },
    {
      key: 'HOSE_DUE',
      label: 'Suraksha Hose Due',
      count: todaysWork.hoseDueCount,
      sublabel: todaysWork.hoseIntervalConfigured
        ? 'Overdue & due soon'
        : 'Interval not set in Settings',
      tab: 'reminders',
      accent: todaysWork.hoseDueCount > 0 ? 'text-red-700 dark:text-red-400' : 'text-slate-700 dark:text-slate-300',
    },
  ];

  const activeRule = data.reminderRules[0];
  const pendingRefCount = useMemo(
    () => data.bookings.filter((b) => b.refVerificationStatus === 'Pending Verification').length,
    [data.bookings]
  );
  const dueSoonCount = useMemo(
    () => data.reminders.filter((r) => r.status !== 'Upcoming').length,
    [data.reminders]
  );

  // Compute live pending customer due from bookings + unlinked collections (no double-counting)
  const pendingCustomerDue = useMemo(() => {
    let total = 0;
    const seenBookingIds = new Set<string>();
    for (const b of data.bookings) {
      if (b.status === 'Cancelled') continue;
      seenBookingIds.add(b.bookingId);
      const due = Math.max(0, (Number(b.cylinderAmount) || 0) + (Number(b.serviceFee) || 0) - (Number(b.paidAmount) || 0));
      total += due;
    }
    for (const col of data.collections) {
      if (col.bookingId && seenBookingIds.has(col.bookingId)) continue;
      total += Math.max(0, (Number(col.amountDue) || 0) - (Number(col.amountCollected) || 0));
    }
    return total;
  }, [data.bookings, data.collections]);

  // Build daily series helper for any range
  const buildSeries = useMemo(() => {
    return (days: RangeDays): DailyChartPoint[] => {
      const startIso = shiftIsoDate(todayIst, -(days - 1));
      const map = new Map<string, DailyChartPoint>();
      const list: DailyChartPoint[] = [];
      for (let i = 0; i < days; i++) {
        const iso = shiftIsoDate(startIso, i);
        const point: DailyChartPoint = {
          isoDate: iso,
          label: formatShortDate(iso),
          booked: 0,
          delivered: 0,
          pending: 0,
          collection: 0,
          due: 0,
        };
        map.set(iso, point);
        list.push(point);
      }

      for (const b of data.bookings) {
        if (b.status === 'Cancelled') continue;
        const bDate = (b.bookingDate || '').slice(0, 10);
        const bp = map.get(bDate);
        if (bp) {
          bp.booked += 1;
          if (b.status !== 'Delivered') {
            bp.pending += 1;
          }
          const bookingDue = Math.max(
            0,
            (Number(b.cylinderAmount) || 0) + (Number(b.serviceFee) || 0) - (Number(b.paidAmount) || 0)
          );
          bp.due += bookingDue;
        }
        if (b.status === 'Delivered' && b.deliveryDate) {
          const dDate = b.deliveryDate.slice(0, 10);
          const dp = map.get(dDate);
          if (dp) dp.delivered += 1;
        }
      }

      // Count delivery records not already counted via booking deliveryDate on same day
      const bookingDeliveredKeys = new Set(
        data.bookings
          .filter((b) => b.status === 'Delivered' && b.deliveryDate)
          .map((b) => `${b.bookingId}|${b.deliveryDate!.slice(0, 10)}`)
      );
      for (const del of data.deliveries) {
        if (del.status !== 'Delivered') continue;
        const dDate = (del.deliveryDate || '').slice(0, 10);
        if (bookingDeliveredKeys.has(`${del.bookingId}|${dDate}`)) continue;
        const dp = map.get(dDate);
        if (dp) dp.delivered += 1;
      }

      for (const pay of data.paymentTransactions) {
        const pDate = (pay.date || pay.createdAt || '').slice(0, 10);
        const pp = map.get(pDate);
        if (!pp) continue;
        if (pay.category === 'Refund') continue;
        pp.collection += Number(pay.amount) || 0;
      }

      const bookingIdsWithDate = new Set(data.bookings.map((b) => b.bookingId));
      for (const col of data.collections) {
        if (col.bookingId && bookingIdsWithDate.has(col.bookingId)) continue;
        const cDate = (col.date || '').slice(0, 10);
        const cp = map.get(cDate);
        if (cp) {
          cp.due += Math.max(0, (Number(col.amountDue) || 0) - (Number(col.amountCollected) || 0));
        }
      }

      return list;
    };
  }, [data.bookings, data.deliveries, data.paymentTransactions, data.collections, todayIst]);

  const barSeries = useMemo(() => buildSeries(barRange), [buildSeries, barRange]);
  const trendSeries = useMemo(() => buildSeries(trendRange), [buildSeries, trendRange]);

  const barMax = useMemo(
    () => computeNiceAxisMax(Math.max(0, ...barSeries.map((p) => Math.max(p.booked, p.delivered))), 20, 4),
    [barSeries]
  );
  const trendMax = useMemo(
    () => computeNiceAxisMax(Math.max(0, ...trendSeries.map((p) => Math.max(p.collection, p.due))), 20_000, 4),
    [trendSeries]
  );

  const hasBarActivity = useMemo(
    () => barSeries.some((p) => p.booked > 0 || p.delivered > 0),
    [barSeries]
  );
  const hasTrendActivity = useMemo(
    () => trendSeries.some((p) => p.collection > 0 || p.due > 0),
    [trendSeries]
  );

  // Unified Recent LPG Work & Activity Log
  const activityRows = useMemo<ActivityLogItem[]>(() => {
    const items: ActivityLogItem[] = [];

    for (const b of data.bookings) {
      const cust = customerMap.get(b.customerId);
      const conn = connectionMap.get(b.connectionId);
      const totalAmt = (Number(b.cylinderAmount) || 0) + (Number(b.serviceFee) || 0);
      items.push({
        id: `bk-${b.bookingId}`,
        refId: b.internalErpRef || b.bookingId,
        customerName: resolveLpgCustomerName({ customerId: b.customerId, consumerNumber: conn?.consumerNumber }, customerMap),
        workType: 'Gas Booking',
        details: `${cylinderShortLabel(b.cylinderType)} · ${formatInr(totalAmt)}`,
        status: b.status,
        statusTone: resolveBookingTone(b.status),
        actionType: 'print',
        targetTab: 'bookings',
        sortTime: parseTimestamp(b.updatedAt || b.createdAt || b.bookingDate),
        slipMeta: {
          date: b.bookingDate,
          mobile: cust?.mobile,
          consumerNumber: conn?.consumerNumber,
          amount: totalAmt,
          paymentMode: b.paymentMode,
          officialRef: b.officialBookingRef || 'Pending Verification',
          note: b.notes,
        },
      });
    }

    for (const p of data.paymentTransactions) {
      const cust = customerMap.get(p.customerId);
      items.push({
        id: `pay-${p.paymentId}`,
        refId: p.erpReceiptNo || p.paymentId,
        customerName: resolveLpgCustomerName({ customerName: p.customerName, customerId: p.customerId }, customerMap),
        workType: 'Payment & Slip',
        details: `${formatInr(p.amount)} · ${p.mode}`,
        status: p.category === 'Refund' ? 'Refund' : 'Paid',
        statusTone: p.category === 'Refund' ? 'red' : 'emerald',
        actionType: 'print',
        targetTab: 'payments',
        sortTime: parseTimestamp(p.createdAt || p.date),
        slipMeta: {
          date: p.date,
          mobile: cust?.mobile,
          amount: p.amount,
          paymentMode: p.mode,
          note: p.remarks || p.category,
        },
      });
    }

    for (const d of data.deliveries) {
      items.push({
        id: `del-${d.deliveryId}`,
        refId: d.deliveryId,
        customerName: resolveLpgCustomerName(
          { customerName: d.customerName, customerId: d.customerId, consumerNumber: d.consumerNumber },
          customerMap
        ),
        workType: 'Gas Delivery',
        details: d.consumerNumber || d.deliveryStaff || 'Cylinder Delivery',
        status: d.status,
        statusTone: d.status === 'Delivered' ? 'emerald' : d.status === 'Failed Attempt' ? 'red' : 'blue',
        actionType: 'view',
        targetTab: 'deliveries',
        sortTime: parseTimestamp(d.updatedAt || d.deliveryDate),
      });
    }

    for (const cn of data.connections) {
      const shortType = cn.connectionType.replace('Domestic ', '').replace('Commercial ', '').replace(' kg', ' kg');
      items.push({
        id: `con-${cn.connectionId}`,
        refId: cn.consumerNumber || cn.connectionId,
        customerName: resolveLpgCustomerName({ customerId: cn.customerId, consumerNumber: cn.consumerNumber }, customerMap),
        workType: 'New Customer Add',
        details: `${cn.category} · ${shortType}`,
        status: cn.activeStatus,
        statusTone: cn.activeStatus === 'Active' ? 'teal' : cn.activeStatus === 'Suspended' ? 'red' : 'amber',
        actionType: 'view',
        targetTab: 'connections',
        sortTime: parseTimestamp(cn.createdAt || cn.connectionDate),
      });
    }

    for (const cs of lpgCases) {
      items.push({
        id: `case-${cs.caseId}`,
        refId: cs.caseId,
        customerName: cs.beneficiaryName || resolveLpgCustomerName({ customerId: cs.customerId }, customerMap),
        workType: 'LPG Case',
        details: `Consumer ${cs.consumerId}`,
        status: cs.status || 'Open',
        statusTone: cs.syncState === 'synced' ? 'blue' : 'amber',
        actionType: 'view',
        targetTab: 'connections',
        sortTime: parseTimestamp(cs.updatedAt || cs.createdAt),
      });
    }

    const bookingIds = new Set(data.bookings.map((b) => b.bookingId));
    for (const col of data.collections) {
      if (col.bookingId && bookingIds.has(col.bookingId)) continue;
      const dueAmt = Math.max(0, (Number(col.amountDue) || 0) - (Number(col.amountCollected) || 0));
      if (dueAmt <= 0) continue;
      items.push({
        id: `due-${col.collectionId}`,
        refId: col.collectionId,
        customerName: resolveLpgCustomerName({ customerId: col.customerId }, customerMap),
        workType: 'Customer Due',
        details: `Due ${formatInr(dueAmt)} · ${col.category}`,
        status: col.status,
        statusTone: col.status === 'Settled' ? 'emerald' : col.status === 'Partial' ? 'amber' : 'red',
        actionType: 'view',
        targetTab: 'payments',
        sortTime: parseTimestamp(col.updatedAt || col.date),
      });
    }

    items.sort((a, b) => b.sortTime - a.sortTime);
    return items.slice(0, activityLimit);
  }, [data.bookings, data.paymentTransactions, data.deliveries, data.connections, data.collections, lpgCases, customerMap, connectionMap, activityLimit]);

  // Refill Reminders (25+ Days Due) — derived strictly from live connections & reminders
  const refillOverdueList = useMemo(() => {
    const byConn = new Map<string, { connectionId: string; customerName: string; daysAgo: number }>();

    for (const r of data.reminders) {
      if (!r.basisDate) continue;
      const daysAgo = diffDaysIso(r.basisDate, todayIst);
      if (daysAgo >= 25 || r.status === 'Overdue') {
        byConn.set(r.connectionId, {
          connectionId: r.connectionId,
          customerName: resolveLpgCustomerName(
            { customerName: r.customerName, customerId: r.customerId, consumerNumber: r.consumerNumber },
            customerMap
          ),
          daysAgo: Math.max(daysAgo, 0),
        });
      }
    }

    for (const cn of data.connections) {
      if (byConn.has(cn.connectionId) || !cn.lastDeliveredDate) continue;
      const daysAgo = diffDaysIso(cn.lastDeliveredDate, todayIst);
      if (daysAgo >= 25) {
        byConn.set(cn.connectionId, {
          connectionId: cn.connectionId,
          customerName: resolveLpgCustomerName(
            { customerId: cn.customerId, consumerNumber: cn.consumerNumber },
            customerMap
          ),
          daysAgo,
        });
      }
    }

    return Array.from(byConn.values()).sort((a, b) => b.daysAgo - a.daysAgo);
  }, [data.reminders, data.connections, customerMap, todayIst]);

  // Today's Cash Snapshot — exact parity with Daily Cash Register formula
  const openingCash = Number(data.cashRegister.openingBalance) || 0;
  const todayCollection = (Number(data.cashRegister.cashReceived) || 0) + (Number(data.cashRegister.otherReceipts) || 0);
  const distributorPay =
    (Number(data.cashRegister.expenses) || 0) +
    (Number(data.cashRegister.bankDeposits) || 0) +
    (Number(data.cashRegister.refunds) || 0);
  const closingBalance = Number(data.cashRegister.expectedClosingCash) || 0;

  // SVG chart geometry constants
  const barW = 600;
  const barH = 220;
  const barPad = { top: 14, right: 12, bottom: 28, left: 36 };
  const barPlotW = barW - barPad.left - barPad.right;
  const barPlotH = barH - barPad.top - barPad.bottom;
  const barSlotW = barPlotW / Math.max(barSeries.length, 1);
  const singleBarW = Math.min(20, Math.max(4, barSlotW * 0.28));
  const pairGap = barRange === 7 ? 5 : 2;
  const xTickStepBar = barRange === 7 ? 1 : 5;

  const trW = 600;
  const trH = 220;
  const trPad = { top: 14, right: 14, bottom: 28, left: 46 };
  const trPlotW = trW - trPad.left - trPad.right;
  const trPlotH = trH - trPad.top - trPad.bottom;
  const xTickStepTrend = trendRange === 7 ? 1 : 5;

  const trendPoints = useMemo(() => {
    const stepX = trendSeries.length > 1 ? trPlotW / (trendSeries.length - 1) : 0;
    const colPts = trendSeries.map((pt, idx) => ({
      x: trPad.left + (trendSeries.length > 1 ? idx * stepX : trPlotW / 2),
      y: trPad.top + trPlotH - (Math.min(pt.collection, trendMax) / trendMax) * trPlotH,
    }));
    const duePts = trendSeries.map((pt, idx) => ({
      x: trPad.left + (trendSeries.length > 1 ? idx * stepX : trPlotW / 2),
      y: trPad.top + trPlotH - (Math.min(pt.due, trendMax) / trendMax) * trPlotH,
    }));
    const colLine = buildSmoothPath(colPts);
    const dueLine = buildSmoothPath(duePts);
    const baseY = trPad.top + trPlotH;
    const colArea =
      colPts.length > 0
        ? `${colLine} L ${colPts[colPts.length - 1].x.toFixed(2)} ${baseY} L ${colPts[0].x.toFixed(2)} ${baseY} Z`
        : '';
    const dueArea =
      duePts.length > 0
        ? `${dueLine} L ${duePts[duePts.length - 1].x.toFixed(2)} ${baseY} L ${duePts[0].x.toFixed(2)} ${baseY} Z`
        : '';
    return { colPts, duePts, colLine, dueLine, colArea, dueArea };
  }, [trendSeries, trendMax, trPad.left, trPad.top, trPlotW, trPlotH]);

  const handleBookAction = () => {
    if (onOpenNewCase) {
      onOpenNewCase();
    } else {
      onNavigateTab('bookings');
    }
  };

  return (
    <div className="space-y-4">
      {/* 1. Page Title & Action Row */}
      <div className="no-print flex flex-wrap items-center justify-between gap-3 py-1">
        <div className="flex items-center gap-3 min-w-0">
          <IndianOilEmblem />
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-white truncate">
            IndianOil LPG Management
          </h1>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          {canOperate && (
            <button
              type="button"
              onClick={handleBookAction}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#F97316] hover:bg-[#EA580C] text-white text-xs font-semibold shadow-sm transition-colors cursor-pointer whitespace-nowrap"
            >
              <Plus className="h-3.5 w-3.5 stroke-[2.5]" /> New LPG Booking
            </button>
          )}
          <button
            type="button"
            onClick={() => onNavigateTab('cash-register')}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-100 text-xs font-semibold shadow-[0_1px_2px_rgba(15,23,42,0.03)] transition-colors cursor-pointer whitespace-nowrap"
          >
            <Wallet className="h-3.5 w-3.5 text-slate-600 dark:text-slate-300" /> Daily Cash Entry
          </button>
        </div>
      </div>

      {/* 2. 4 Equal-Width KPI Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 rounded-xl p-5 shadow-[0_1px_2px_rgba(15,23,42,0.04)] min-w-0">
          <div className="text-slate-600 dark:text-slate-300 mb-3">
            <CylinderIcon className="h-6 w-6" />
          </div>
          <p className="text-xs font-medium text-slate-600 dark:text-slate-400">LPG Connections</p>
          <p className="mt-1 text-[28px] leading-tight font-bold tabular-nums text-slate-900 dark:text-white">
            {data.connections.length.toLocaleString('en-IN')}
          </p>
          <p className="mt-2.5 text-[11px] text-slate-500 dark:text-slate-400">
            Linked to Customer CRM
          </p>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 rounded-xl p-5 shadow-[0_1px_2px_rgba(15,23,42,0.04)] min-w-0">
          <div className="text-slate-600 dark:text-slate-300 mb-3">
            <ClipboardList className="h-6 w-6 stroke-[1.7]" />
          </div>
          <p className="text-xs font-medium text-slate-600 dark:text-slate-400">Total Bookings</p>
          <p className="mt-1 text-[28px] leading-tight font-bold tabular-nums text-slate-900 dark:text-white">
            {data.bookings.length.toLocaleString('en-IN')}
          </p>
          <span className="mt-2.5 inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-[#FEF9C3] text-[#854D0E] border border-[#FDE68A]/80 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800/60">
            {pendingRefCount} Pending Ref Verification
          </span>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 rounded-xl p-5 shadow-[0_1px_2px_rgba(15,23,42,0.04)] min-w-0">
          <div className="text-slate-600 dark:text-slate-300 mb-3">
            <AlarmClock className="h-6 w-6 stroke-[1.7]" />
          </div>
          <p className="text-xs font-medium text-slate-600 dark:text-slate-400">Refill Reminders Due</p>
          <p className="mt-1 text-[28px] leading-tight font-bold tabular-nums text-slate-900 dark:text-white">
            {dueSoonCount.toLocaleString('en-IN')}
          </p>
          <span className="mt-2.5 inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-[#FEE2E2] text-[#991B1B] border border-[#FECACA]/80 dark:bg-red-950/50 dark:text-red-300 dark:border-red-800/60">
            Rule v{activeRule?.version ?? 1} · {activeRule?.basis ?? 'Delivery Date'} +{activeRule?.intervalDays ?? 25}d
          </span>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 rounded-xl p-5 shadow-[0_1px_2px_rgba(15,23,42,0.04)] min-w-0">
          <div className="text-slate-600 dark:text-slate-300 mb-3">
            <div className="h-6 w-6 rounded-full border-[1.7px] border-current inline-flex items-center justify-center">
              <IndianRupee className="h-3.5 w-3.5 stroke-[2]" />
            </div>
          </div>
          <p className="text-xs font-medium text-slate-600 dark:text-slate-400">Pending Customer Due</p>
          <p className="mt-1 text-[28px] leading-tight font-bold tabular-nums text-slate-900 dark:text-white">
            {formatInr(pendingCustomerDue)}
          </p>
          <span className="mt-2.5 inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-[#FEE2E2] text-[#991B1B] border border-[#FECACA]/80 dark:bg-red-950/50 dark:text-red-300 dark:border-red-800/60">
            Live from Payment &amp; Due
          </span>
        </div>
      </div>

      {/* 2b. Today's Work (Asia/Kolkata) — counts match filtered lists 1:1 */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 rounded-xl p-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)] space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-bold text-slate-900 dark:text-white">
              Today&apos;s Work
            </h2>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Click any counter to open the filtered list (Asia/Kolkata: <span className="font-mono">{todaysWork.asOfDate}</span>)
            </p>
          </div>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-2.5">
          {todaysWorkCards.map((card) => (
            <button
              key={card.key}
              type="button"
              data-todays-work={card.key}
              onClick={() => onNavigateTab(card.tab, card.key)}
              className="text-left rounded-lg border border-slate-200 dark:border-slate-800 hover:border-[#F97316] dark:hover:border-amber-500 bg-slate-50/60 dark:bg-slate-800/40 hover:bg-white dark:hover:bg-slate-800 px-3 py-2.5 transition-colors cursor-pointer min-w-0"
            >
              <div className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 truncate">
                {card.label}
              </div>
              <div className={`mt-1 text-2xl leading-tight font-bold tabular-nums ${card.accent}`}>
                {card.key === 'HOSE_DUE' && !todaysWork.hoseIntervalConfigured
                  ? '—'
                  : card.count.toLocaleString('en-IN')}
              </div>
              <div className="mt-0.5 text-[10px] text-slate-500 dark:text-slate-400 truncate">
                {card.sublabel}
              </div>
            </button>
          ))}
        </div>
      </div>

      {/* 3. 2-Column Analytics Charts Row */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        {/* Left Chart: Daily Booking vs. Delivery */}
        <div className="bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 rounded-xl p-5 shadow-[0_1px_2px_rgba(15,23,42,0.04)] min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
            <h2 className="text-sm font-bold text-slate-900 dark:text-white">
              Daily Booking vs. Delivery
            </h2>
            <div className="flex flex-wrap items-center gap-3 text-[11px]">
              <span className="inline-flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
                <span className="h-2.5 w-2.5 rounded-full bg-[#F97316]" /> Gas Booking
              </span>
              <span className="inline-flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
                <span className="h-2.5 w-2.5 rounded-full bg-[#10B981]" /> Gas Delivery
              </span>
              <div className="inline-flex items-center rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 p-0.5">
                {([7, 30] as RangeDays[]).map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => {
                      setBarRange(d);
                      setHoveredBarIdx(null);
                    }}
                    className={`px-2 py-0.5 rounded text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                      barRange === d
                        ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                        : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
                    }`}
                  >
                    {d} Days
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="relative w-full">
            <svg
              viewBox={`0 0 ${barW} ${barH}`}
              className="w-full h-[220px] overflow-visible"
              onMouseLeave={() => setHoveredBarIdx(null)}
            >
              {[0, 1, 2, 3, 4].map((tick) => {
                const value = Math.round((barMax / 4) * tick);
                const y = barPad.top + barPlotH - (tick / 4) * barPlotH;
                return (
                  <g key={tick}>
                    <line
                      x1={barPad.left}
                      x2={barW - barPad.right}
                      y1={y}
                      y2={y}
                      className="stroke-slate-100 dark:stroke-slate-800"
                      strokeWidth="1"
                    />
                    <text
                      x={barPad.left - 8}
                      y={y + 3.5}
                      textAnchor="end"
                      className="fill-slate-400 dark:fill-slate-500"
                      fontSize="10.5"
                    >
                      {value}
                    </text>
                  </g>
                );
              })}

              {barSeries.map((pt, idx) => {
                const centerX = barPad.left + barSlotW * idx + barSlotW / 2;
                const bookH = (pt.booked / barMax) * barPlotH;
                const delH = (pt.delivered / barMax) * barPlotH;
                const bookX = centerX - singleBarW - pairGap / 2;
                const delX = centerX + pairGap / 2;
                const isHovered = hoveredBarIdx === idx;
                const showTick = idx % xTickStepBar === 0 || idx === barSeries.length - 1;
                return (
                  <g
                    key={pt.isoDate}
                    onMouseEnter={() => setHoveredBarIdx(idx)}
                    className="cursor-pointer"
                  >
                    <rect
                      x={barPad.left + barSlotW * idx}
                      y={barPad.top}
                      width={barSlotW}
                      height={barPlotH}
                      fill={isHovered ? 'rgba(241,245,249,0.75)' : 'transparent'}
                      rx="4"
                    />
                    {bookH > 0 && (
                      <rect
                        x={bookX}
                        y={barPad.top + barPlotH - bookH}
                        width={singleBarW}
                        height={bookH}
                        rx={Math.min(4, singleBarW / 2)}
                        fill="#F97316"
                      />
                    )}
                    {delH > 0 && (
                      <rect
                        x={delX}
                        y={barPad.top + barPlotH - delH}
                        width={singleBarW}
                        height={delH}
                        rx={Math.min(4, singleBarW / 2)}
                        fill="#10B981"
                      />
                    )}
                    {showTick && (
                      <text
                        x={centerX}
                        y={barH - 8}
                        textAnchor="middle"
                        className="fill-slate-500 dark:fill-slate-400"
                        fontSize="10.5"
                      >
                        {pt.label}
                      </text>
                    )}
                  </g>
                );
              })}
            </svg>

            {hoveredBarIdx !== null && barSeries[hoveredBarIdx] && (
              <div
                className="pointer-events-none absolute top-2 z-10 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-md px-3 py-2 text-[11px] space-y-1 min-w-[138px]"
                style={{
                  left: `clamp(8px, ${((hoveredBarIdx + 0.5) / barSeries.length) * 100 - 12}%, calc(100% - 148px))`,
                }}
              >
                <p className="font-semibold text-slate-900 dark:text-white">
                  {barSeries[hoveredBarIdx].label}
                </p>
                <p className="flex items-center justify-between gap-3 text-slate-600 dark:text-slate-300 tabular-nums">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-2 w-2 rounded-full bg-[#F97316]" /> Booked
                  </span>
                  <strong>{barSeries[hoveredBarIdx].booked}</strong>
                </p>
                <p className="flex items-center justify-between gap-3 text-slate-600 dark:text-slate-300 tabular-nums">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-2 w-2 rounded-full bg-[#10B981]" /> Delivered
                  </span>
                  <strong>{barSeries[hoveredBarIdx].delivered}</strong>
                </p>
                <p className="flex items-center justify-between gap-3 text-slate-600 dark:text-slate-300 tabular-nums">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-2 w-2 rounded-full bg-amber-400" /> Pending
                  </span>
                  <strong>{barSeries[hoveredBarIdx].pending}</strong>
                </p>
              </div>
            )}

            {!hasBarActivity && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center pb-5">
                <p className="text-xs text-slate-400 dark:text-slate-500 bg-white/85 dark:bg-slate-900/85 px-3 py-1.5 rounded-md border border-slate-100 dark:border-slate-800">
                  No bookings or deliveries recorded in the last {barRange} days
                </p>
              </div>
            )}
          </div>
        </div>

        {/* Right Chart: Cash Collection vs. Due Trend */}
        <div className="bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 rounded-xl p-5 shadow-[0_1px_2px_rgba(15,23,42,0.04)] min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
            <h2 className="text-sm font-bold text-slate-900 dark:text-white">
              Cash Collection vs. Due Trend
            </h2>
            <div className="flex flex-wrap items-center gap-3 text-[11px]">
              <span className="inline-flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
                <span className="h-2.5 w-2.5 rounded-full bg-[#10B981]" /> Cash / UPI Collection
              </span>
              <span className="inline-flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
                <span className="h-2.5 w-2.5 rounded-full bg-[#DC2626]" /> New Customer Due
              </span>
              <div className="inline-flex items-center rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 p-0.5">
                {([7, 30] as RangeDays[]).map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => {
                      setTrendRange(d);
                      setHoveredTrendIdx(null);
                    }}
                    className={`px-2 py-0.5 rounded text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                      trendRange === d
                        ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                        : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
                    }`}
                  >
                    {d} Days
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="relative w-full">
            <svg
              viewBox={`0 0 ${trW} ${trH}`}
              className="w-full h-[220px] overflow-visible"
              onMouseLeave={() => setHoveredTrendIdx(null)}
            >
              <defs>
                <linearGradient id="lpgColFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#10B981" stopOpacity="0.24" />
                  <stop offset="100%" stopColor="#10B981" stopOpacity="0.01" />
                </linearGradient>
                <linearGradient id="lpgDueFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#DC2626" stopOpacity="0.16" />
                  <stop offset="100%" stopColor="#DC2626" stopOpacity="0.01" />
                </linearGradient>
              </defs>

              {[0, 1, 2, 3, 4].map((tick) => {
                const value = (trendMax / 4) * tick;
                const y = trPad.top + trPlotH - (tick / 4) * trPlotH;
                return (
                  <g key={tick}>
                    <line
                      x1={trPad.left}
                      x2={trW - trPad.right}
                      y1={y}
                      y2={y}
                      className="stroke-slate-100 dark:stroke-slate-800"
                      strokeWidth="1"
                    />
                    <text
                      x={trPad.left - 8}
                      y={y + 3.5}
                      textAnchor="end"
                      className="fill-slate-400 dark:fill-slate-500"
                      fontSize="10.5"
                    >
                      {formatInrCompact(value)}
                    </text>
                  </g>
                );
              })}

              {trendPoints.colArea && <path d={trendPoints.colArea} fill="url(#lpgColFill)" />}
              {trendPoints.dueArea && <path d={trendPoints.dueArea} fill="url(#lpgDueFill)" />}
              {trendPoints.colLine && (
                <path
                  d={trendPoints.colLine}
                  fill="none"
                  stroke="#10B981"
                  strokeWidth="2.4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              )}
              {trendPoints.dueLine && (
                <path
                  d={trendPoints.dueLine}
                  fill="none"
                  stroke="#DC2626"
                  strokeWidth="2.4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              )}

              {hoveredTrendIdx !== null && trendPoints.colPts[hoveredTrendIdx] && (
                <g>
                  <line
                    x1={trendPoints.colPts[hoveredTrendIdx].x}
                    x2={trendPoints.colPts[hoveredTrendIdx].x}
                    y1={trPad.top}
                    y2={trPad.top + trPlotH}
                    stroke="#CBD5E1"
                    strokeDasharray="3 3"
                    strokeWidth="1"
                  />
                  <circle
                    cx={trendPoints.colPts[hoveredTrendIdx].x}
                    cy={trendPoints.colPts[hoveredTrendIdx].y}
                    r="4"
                    fill="#10B981"
                    stroke="#FFFFFF"
                    strokeWidth="1.5"
                  />
                  <circle
                    cx={trendPoints.duePts[hoveredTrendIdx].x}
                    cy={trendPoints.duePts[hoveredTrendIdx].y}
                    r="4"
                    fill="#DC2626"
                    stroke="#FFFFFF"
                    strokeWidth="1.5"
                  />
                </g>
              )}

              {trendSeries.map((pt, idx) => {
                const slotW = trPlotW / Math.max(trendSeries.length, 1);
                const x = trendPoints.colPts[idx]?.x ?? trPad.left;
                const showTick = idx % xTickStepTrend === 0 || idx === trendSeries.length - 1;
                return (
                  <g key={pt.isoDate}>
                    {showTick && (
                      <text
                        x={x}
                        y={trH - 8}
                        textAnchor="middle"
                        className="fill-slate-500 dark:fill-slate-400"
                        fontSize="10.5"
                      >
                        {pt.label}
                      </text>
                    )}
                    <rect
                      x={x - slotW / 2}
                      y={trPad.top}
                      width={slotW}
                      height={trPlotH}
                      fill="transparent"
                      className="cursor-pointer"
                      onMouseEnter={() => setHoveredTrendIdx(idx)}
                    />
                  </g>
                );
              })}
            </svg>

            {hoveredTrendIdx !== null && trendSeries[hoveredTrendIdx] && (
              <div
                className="pointer-events-none absolute top-2 z-10 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-md px-3 py-2 text-[11px] space-y-1 min-w-[162px]"
                style={{
                  left: `clamp(8px, ${((hoveredTrendIdx + 0.5) / trendSeries.length) * 100 - 14}%, calc(100% - 172px))`,
                }}
              >
                <p className="font-semibold text-slate-900 dark:text-white">
                  {trendSeries[hoveredTrendIdx].label}
                </p>
                <p className="flex items-center justify-between gap-3 text-slate-600 dark:text-slate-300 tabular-nums">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-2 w-2 rounded-full bg-[#10B981]" /> Collected
                  </span>
                  <strong>{formatInr(trendSeries[hoveredTrendIdx].collection)}</strong>
                </p>
                <p className="flex items-center justify-between gap-3 text-slate-600 dark:text-slate-300 tabular-nums">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-2 w-2 rounded-full bg-[#DC2626]" /> New Due
                  </span>
                  <strong>{formatInr(trendSeries[hoveredTrendIdx].due)}</strong>
                </p>
              </div>
            )}

            {!hasTrendActivity && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center pb-5">
                <p className="text-xs text-slate-400 dark:text-slate-500 bg-white/85 dark:bg-slate-900/85 px-3 py-1.5 rounded-md border border-slate-100 dark:border-slate-800">
                  No collections or dues recorded in the last {trendRange} days
                </p>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* 4. Bottom Split Operational Section (65% Left / 35% Right) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
        {/* Left Card (~66%): Recent LPG Work & Activity Log */}
        <div className="xl:col-span-8 bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 rounded-xl shadow-[0_1px_2px_rgba(15,23,42,0.04)] overflow-hidden min-w-0">
          <div className="px-5 py-4 flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 dark:border-slate-800">
            <h2 className="text-sm font-bold text-slate-900 dark:text-white">
              Recent LPG Work &amp; Activity Log
            </h2>
            <div className="flex items-center gap-3 text-xs">
              <label className="inline-flex items-center gap-1.5 text-slate-500 dark:text-slate-400">
                <span>Show:</span>
                <select
                  value={activityLimit}
                  onChange={(e) => setActivityLimit(Number(e.target.value) as ActivityLimit)}
                  className="h-8 px-2 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-medium text-slate-800 dark:text-slate-200 focus:outline-none focus:border-orange-500"
                >
                  <option value={10}>10</option>
                  <option value={50}>50</option>
                  <option value={100}>100</option>
                </select>
              </label>
              <button
                type="button"
                onClick={() => onNavigateTab('bookings')}
                className="font-semibold text-[#F97316] hover:text-[#EA580C] cursor-pointer whitespace-nowrap"
              >
                View All
              </button>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="bg-slate-50/70 dark:bg-slate-800/40 border-b border-slate-100 dark:border-slate-800 text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                <tr>
                  <th className="px-5 py-3 whitespace-nowrap">Ref / Slip ID</th>
                  <th className="px-4 py-3 whitespace-nowrap">Customer Name</th>
                  <th className="px-4 py-3 whitespace-nowrap">Work / Activity</th>
                  <th className="px-4 py-3 whitespace-nowrap">Details / Amt</th>
                  <th className="px-4 py-3 whitespace-nowrap">Status</th>
                  <th className="px-5 py-3 text-right whitespace-nowrap">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {activityRows.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-5 py-10 text-center text-slate-500 dark:text-slate-400">
                      No LPG bookings, payments, deliveries, or connections recorded yet.
                    </td>
                  </tr>
                ) : (
                  activityRows.map((row) => (
                    <tr key={row.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30 transition-colors">
                      <td className="px-5 py-3 font-mono font-medium text-slate-800 dark:text-slate-200 whitespace-nowrap">
                        {row.refId}
                      </td>
                      <td className="px-4 py-3 font-medium text-slate-900 dark:text-white whitespace-nowrap">
                        {row.customerName}
                      </td>
                      <td className="px-4 py-3 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                        {row.workType}
                      </td>
                      <td className="px-4 py-3 text-slate-700 dark:text-slate-300 font-mono tabular-nums whitespace-nowrap">
                        {row.details}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center px-2.5 py-0.5 rounded-full border text-[11px] font-medium ${STATUS_BADGE_CLASS[row.statusTone]}`}
                        >
                          {row.status}
                        </span>
                      </td>
                      <td className="px-5 py-3 text-right whitespace-nowrap">
                        {row.actionType === 'print' ? (
                          <button
                            type="button"
                            onClick={() => setActiveSlip(row)}
                            className="px-3 py-1 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-[11px] font-semibold text-slate-700 dark:text-slate-200 cursor-pointer transition-colors"
                          >
                            Print Slip
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => onNavigateTab(row.targetTab)}
                            className="px-3 py-1 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-[11px] font-semibold text-slate-700 dark:text-slate-200 cursor-pointer transition-colors"
                          >
                            View
                          </button>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Right Column (~33%): Stacked Reminders + Cash Snapshot */}
        <div className="xl:col-span-4 space-y-4 min-w-0">
          {/* Top Card: Refill Reminders (25+ Days Due) */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 rounded-xl p-5 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
            <h2 className="text-sm font-bold text-slate-900 dark:text-white mb-3.5">
              Refill Reminders (25+ Days Due)
            </h2>
            {refillOverdueList.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400 py-3">
                No customers are 25+ days due for refill yet.
              </p>
            ) : (
              <div className="space-y-2.5">
                {refillOverdueList.slice(0, 5).map((item) => (
                  <div
                    key={item.connectionId}
                    className="flex items-center justify-between gap-2 text-xs min-w-0"
                  >
                    <p className="text-slate-700 dark:text-slate-200 truncate">
                      <span className="font-medium text-slate-900 dark:text-white">{item.customerName}</span>
                      <span className="mx-1 text-slate-400">·</span>
                      <span className="tabular-nums text-slate-500 dark:text-slate-400">
                        {item.daysAgo} Days Ago
                      </span>
                    </p>
                    <button
                      type="button"
                      onClick={handleBookAction}
                      className="shrink-0 px-3 py-1 rounded-md bg-[#F97316] hover:bg-[#EA580C] text-white text-[11px] font-semibold cursor-pointer transition-colors"
                    >
                      Book Now
                    </button>
                  </div>
                ))}
                {refillOverdueList.length > 5 && (
                  <button
                    type="button"
                    onClick={() => onNavigateTab('reminders')}
                    className="pt-1 text-[11px] font-semibold text-[#F97316] hover:text-[#EA580C] cursor-pointer"
                  >
                    View all {refillOverdueList.length} overdue reminders
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Bottom Card: Today's LPG Cash Snapshot */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 rounded-xl p-5 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
            <h2 className="text-sm font-bold text-slate-900 dark:text-white mb-3.5">
              Today&apos;s LPG Cash Snapshot
            </h2>
            <div className="space-y-2 text-xs">
              <div className="flex items-center justify-between gap-3">
                <span className="text-slate-600 dark:text-slate-400">Opening Cash:</span>
                <span className="font-mono tabular-nums font-medium text-slate-900 dark:text-slate-100">
                  {formatInr(openingCash)}
                </span>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="text-slate-600 dark:text-slate-400">Today Collection:</span>
                <span className="font-mono tabular-nums font-medium text-emerald-700 dark:text-emerald-400">
                  +{formatInr(todayCollection)}
                </span>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="text-slate-600 dark:text-slate-400">Distributor Pay:</span>
                <span className="font-mono tabular-nums font-medium text-red-600 dark:text-red-400">
                  -{formatInr(distributorPay)}
                </span>
              </div>
              <div className="flex items-center justify-between gap-3 pt-2.5 mt-2 border-t border-slate-100 dark:border-slate-800">
                <span className="font-bold text-slate-900 dark:text-white">Closing Balance:</span>
                <span className="font-mono tabular-nums text-sm font-bold text-slate-900 dark:text-white">
                  {formatInr(closingBalance)}
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Inline Printable Slip Modal (iframe-safe, zero window.open) */}
      {activeSlip && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-[1px] flex items-center justify-center p-4"
          onClick={() => setActiveSlip(null)}
        >
          <div
            className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl shadow-xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="no-print px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <IndianOilEmblem />
                <span className="text-sm font-bold text-slate-900 dark:text-white">
                  {activeSlip.workType} Slip
                </span>
              </div>
              <button
                type="button"
                onClick={() => setActiveSlip(null)}
                aria-label="Close slip preview"
                className="p-1.5 rounded-md text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-5 space-y-2.5 text-xs">
              <div className="text-center border-b border-dashed border-slate-300 dark:border-slate-700 pb-3">
                <p className="text-sm font-bold text-slate-900 dark:text-white">MUN COMPUTER — IndianOil LPG</p>
                <p className="font-mono text-slate-500 mt-0.5">{activeSlip.refId}</p>
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-slate-500">Customer:</span>
                <span className="font-semibold text-slate-900 dark:text-white">{activeSlip.customerName}</span>
              </div>
              {activeSlip.slipMeta?.mobile && (
                <div className="flex justify-between gap-3">
                  <span className="text-slate-500">Mobile:</span>
                  <span className="font-mono tabular-nums">{activeSlip.slipMeta.mobile}</span>
                </div>
              )}
              {activeSlip.slipMeta?.consumerNumber && (
                <div className="flex justify-between gap-3">
                  <span className="text-slate-500">Consumer No:</span>
                  <span className="font-mono">{activeSlip.slipMeta.consumerNumber}</span>
                </div>
              )}
              <div className="flex justify-between gap-3">
                <span className="text-slate-500">Date:</span>
                <span className="font-mono tabular-nums">{activeSlip.slipMeta?.date || todayIst}</span>
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-slate-500">Details:</span>
                <span className="font-mono">{activeSlip.details}</span>
              </div>
              {activeSlip.slipMeta?.officialRef && (
                <div className="flex justify-between gap-3">
                  <span className="text-slate-500">Official Ref:</span>
                  <span className="font-mono">{activeSlip.slipMeta.officialRef}</span>
                </div>
              )}
              <div className="flex justify-between gap-3">
                <span className="text-slate-500">Status:</span>
                <span className="font-semibold">{activeSlip.status}</span>
              </div>
              {activeSlip.slipMeta?.note && (
                <div className="pt-2 border-t border-slate-100 dark:border-slate-800 text-slate-600 dark:text-slate-300">
                  Note: {activeSlip.slipMeta.note}
                </div>
              )}
            </div>
            <div className="no-print px-5 py-3.5 bg-slate-50 dark:bg-slate-800/50 border-t border-slate-200 dark:border-slate-800 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setActiveSlip(null)}
                className="px-3.5 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
              >
                Close
              </button>
              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-md bg-[#F97316] hover:bg-[#EA580C] text-white text-xs font-semibold cursor-pointer"
              >
                <Printer className="h-3.5 w-3.5" /> Print
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default LpgOverviewDashboard;
