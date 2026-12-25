import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Download, Printer, RefreshCw } from 'lucide-react';
import { PvcOrder, PvcRateSlab, PvcReportKey, WholesaleShop } from '../../../shared/cscTypes';
import { Button } from '../Button';
import { UserProfile } from '../../modules/types';
import { PvcReportResult, cscApi } from '../../services/cscApi';
import {
  subscribePvcOrdersFromFirestore,
  subscribePvcSlabsFromFirestore,
  subscribeWholesaleShopsFromFirestore,
} from '../../services/cscFirestore';
import { useCloudSync } from '../../services/cloudSync';
import { formatDateTimeIST, formatIndianMobile, formatINR } from '../../services/formatters';

export interface PvcReportsPanelProps {
  currentUser: UserProfile;
  initialFromDate?: string;
  initialToDate?: string;
}

export const PVC_REPORT_DEFINITIONS: Array<{ key: PvcReportKey; label: string; desc: string }> = [
  { key: 'daily-summary', label: '1. Daily Summary', desc: 'Date-wise orders, cards, billed, collected & due' },
  { key: 'mode-comparison', label: '2. Individual vs Wholesale', desc: 'Mode revenue share & average rate comparison' },
  { key: 'card-type-volume', label: '3. Card Type Volume', desc: 'Print volume & revenue per PVC card type' },
  { key: 'slab-utilization', label: '4. Rate Slab Utilization', desc: 'Slab & custom-rate tier breakdown' },
  { key: 'wholesale-ledger', label: '5. Wholesale Shop Ledger', desc: 'Partner shop credit, custom rates & due' },
  { key: 'individual-ledger', label: '6. Individual Ledger', desc: 'Walk-in / individual customer billing & dues' },
  { key: 'payment-discount-register', label: '7. Payments & Discounts', desc: 'Order discounts, reasons & collection register' },
  { key: 'delivery-pipeline', label: '8. Delivery Pipeline', desc: 'Pending, Printing, Ready & Delivered breakdown' },
];

function computeLocalPvcReport(
  reportKey: PvcReportKey,
  orders: PvcOrder[],
  shops: WholesaleShop[],
  slabs: PvcRateSlab[],
  filter: { fromDate?: string; toDate?: string; mode?: string }
): PvcReportResult {
  const from = filter.fromDate?.trim() || '';
  const to = filter.toDate?.trim() || '';
  const mode = filter.mode && filter.mode !== 'ALL' ? filter.mode : '';
  const filtered = orders.filter((o) => {
    if (mode && o.orderMode !== mode) return false;
    const d = (o.orderDate || o.createdAt || '').slice(0, 10);
    if (from && d && d < from) return false;
    if (to && d && d > to) return false;
    return true;
  });

  const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
  const summary = {
    totalOrders: filtered.length,
    totalCards: filtered.reduce((s, o) => s + (o.totalCards || 0), 0),
    totalRevenue: round2(filtered.reduce((s, o) => s + (o.grandTotal || 0), 0)),
    totalCollected: round2(filtered.reduce((s, o) => s + (o.totalPaid || 0), 0)),
    totalDue: round2(filtered.reduce((s, o) => s + (o.remainingDue || 0), 0)),
    totalDiscount: round2(filtered.reduce((s, o) => s + (o.discountAmount || 0), 0)),
  };

  const title = PVC_REPORT_DEFINITIONS.find((r) => r.key === reportKey)?.label || 'PVC Report';
  const generatedAt = new Date().toISOString();

  if (reportKey === 'daily-summary') {
    const byDate = new Map<string, { orders: number; cards: number; billed: number; paid: number; due: number; disc: number }>();
    for (const o of filtered) {
      const k = (o.orderDate || '').slice(0, 10) || 'Unknown';
      const cur = byDate.get(k) || { orders: 0, cards: 0, billed: 0, paid: 0, due: 0, disc: 0 };
      cur.orders += 1;
      cur.cards += o.totalCards || 0;
      cur.billed += o.grandTotal || 0;
      cur.paid += o.totalPaid || 0;
      cur.due += o.remainingDue || 0;
      cur.disc += o.discountAmount || 0;
      byDate.set(k, cur);
    }
    return {
      reportKey,
      title,
      generatedAt,
      summary,
      columns: ['Date', 'Orders', 'Cards', 'Discount (₹)', 'Billed (₹)', 'Collected (₹)', 'Pending Due (₹)'],
      rows: Array.from(byDate.entries())
        .sort(([a], [b]) => b.localeCompare(a))
        .map(([d, v]) => [d, v.orders, v.cards, round2(v.disc), round2(v.billed), round2(v.paid), round2(v.due)]),
    };
  }

  if (reportKey === 'mode-comparison') {
    const rows: Array<Array<string | number>> = (['INDIVIDUAL', 'WHOLESALE'] as const).map((m) => {
      const list = filtered.filter((o) => o.orderMode === m);
      const cards = list.reduce((s, o) => s + o.totalCards, 0);
      const billed = round2(list.reduce((s, o) => s + o.grandTotal, 0));
      const paid = round2(list.reduce((s, o) => s + o.totalPaid, 0));
      const due = round2(list.reduce((s, o) => s + o.remainingDue, 0));
      const avg = cards > 0 ? round2(billed / cards) : 0;
      return [m, list.length, cards, avg, billed, paid, due];
    });
    return {
      reportKey,
      title,
      generatedAt,
      summary,
      columns: ['Mode', 'Orders', 'Cards', 'Avg Rate/Card (₹)', 'Billed (₹)', 'Collected (₹)', 'Due (₹)'],
      rows,
    };
  }

  if (reportKey === 'card-type-volume') {
    const byType = new Map<string, { name: string; orders: number; qty: number; rev: number }>();
    for (const o of filtered) {
      for (const it of o.items) {
        const cur = byType.get(it.cardTypeId) || { name: it.cardTypeName, orders: 0, qty: 0, rev: 0 };
        cur.orders += 1;
        cur.qty += it.quantity;
        cur.rev += it.lineTotal;
        byType.set(it.cardTypeId, cur);
      }
    }
    return {
      reportKey,
      title,
      generatedAt,
      summary,
      columns: ['Card Type', 'Line Entries', 'Total Cards', 'Avg Rate (₹)', 'Line Revenue (₹)'],
      rows: Array.from(byType.values())
        .sort((a, b) => b.qty - a.qty)
        .map((v) => [v.name, v.orders, v.qty, v.qty > 0 ? round2(v.rev / v.qty) : 0, round2(v.rev)]),
    };
  }

  if (reportKey === 'slab-utilization') {
    const bySlab = new Map<string, { label: string; mode: string; rate: number; lines: number; cards: number; rev: number }>();
    for (const o of filtered) {
      for (const it of o.items) {
        const slab = slabs.find((s) => s.id === it.slabId);
        const key = `${o.orderMode}:${it.slabId}:${it.ratePerCard}`;
        const label =
          it.slabId === 'SHOP_CUSTOM'
            ? 'Wholesale Shop Custom Rate'
            : slab
            ? `${slab.minQty}–${slab.maxQty} Cards Slab`
            : it.slabId || 'Custom / Historical Slab';
        const cur = bySlab.get(key) || { label, mode: o.orderMode, rate: it.ratePerCard, lines: 0, cards: 0, rev: 0 };
        cur.lines += 1;
        cur.cards += it.quantity;
        cur.rev += it.lineTotal;
        bySlab.set(key, cur);
      }
    }
    return {
      reportKey,
      title,
      generatedAt,
      summary,
      columns: ['Mode', 'Slab / Rate Tier', 'Rate/Card (₹)', 'Lines', 'Cards', 'Revenue (₹)'],
      rows: Array.from(bySlab.values()).map((v) => [v.mode, v.label, v.rate, v.lines, v.cards, round2(v.rev)]),
    };
  }

  if (reportKey === 'wholesale-ledger') {
    const rows = shops.map((sh) => {
      const shOrders = filtered.filter((o) => o.shopId === sh.id);
      return [
        sh.shopCode,
        sh.shopName,
        sh.ownerName,
        formatIndianMobile(sh.mobile),
        sh.customRatePerCard !== null && sh.customRatePerCard !== undefined ? sh.customRatePerCard : 'Slab',
        sh.approvalStatus || 'Pending',
        shOrders.length,
        shOrders.reduce((s, o) => s + o.totalCards, 0),
        round2(shOrders.reduce((s, o) => s + o.grandTotal, 0)),
        round2(shOrders.reduce((s, o) => s + o.totalPaid, 0)),
        round2(shOrders.reduce((s, o) => s + o.remainingDue, 0)),
      ];
    });
    return {
      reportKey,
      title,
      generatedAt,
      summary,
      columns: ['Shop Code', 'Shop Name', 'Owner', 'Mobile', 'Rate', 'Status', 'Orders', 'Cards', 'Billed (₹)', 'Paid (₹)', 'Due (₹)'],
      rows,
    };
  }

  if (reportKey === 'individual-ledger') {
    const byCust = new Map<string, { name: string; mobile: string; pin: string; orders: number; cards: number; billed: number; paid: number; due: number }>();
    for (const o of filtered.filter((x) => x.orderMode === 'INDIVIDUAL')) {
      const key = `${(o.mobile || '').replace(/\D/g, '') || o.customerName}`;
      const cur = byCust.get(key) || {
        name: o.customerName,
        mobile: formatIndianMobile(o.mobile),
        pin: o.pinCode || '—',
        orders: 0,
        cards: 0,
        billed: 0,
        paid: 0,
        due: 0,
      };
      cur.orders += 1;
      cur.cards += o.totalCards;
      cur.billed += o.grandTotal;
      cur.paid += o.totalPaid;
      cur.due += o.remainingDue;
      byCust.set(key, cur);
    }
    return {
      reportKey,
      title,
      generatedAt,
      summary,
      columns: ['Customer', 'Mobile', 'PIN', 'Orders', 'Cards', 'Billed (₹)', 'Paid (₹)', 'Due (₹)'],
      rows: Array.from(byCust.values()).map((c) => [c.name, c.mobile, c.pin, c.orders, c.cards, round2(c.billed), round2(c.paid), round2(c.due)]),
    };
  }

  if (reportKey === 'payment-discount-register') {
    return {
      reportKey,
      title,
      generatedAt,
      summary,
      columns: ['Order ID', 'Date', 'Party', 'Mode', 'Subtotal (₹)', 'Discount (₹)', 'Discount Reason', 'Grand Total (₹)', 'Paid (₹)', 'Due (₹)'],
      rows: filtered.map((o) => [
        o.orderId,
        o.orderDate,
        o.shopName || o.customerName,
        o.orderMode,
        round2(o.subtotalAmount ?? o.grandTotal + (o.discountAmount || 0)),
        round2(o.discountAmount || 0),
        o.discountReason || '—',
        round2(o.grandTotal),
        round2(o.totalPaid),
        round2(o.remainingDue),
      ]),
    };
  }

  const stages: Array<PvcOrder['deliveryStatus']> = ['Pending', 'Printing', 'Ready for Delivery', 'Delivered', 'Cancelled'];
  return {
    reportKey,
    title,
    generatedAt,
    summary,
    columns: ['Delivery Stage', 'Orders', 'Total Cards', 'Billed (₹)', 'Remaining Due (₹)'],
    rows: stages.map((st) => {
      const list = filtered.filter((o) => o.deliveryStatus === st);
      return [
        st,
        list.length,
        list.reduce((s, o) => s + o.totalCards, 0),
        round2(list.reduce((s, o) => s + o.grandTotal, 0)),
        round2(list.reduce((s, o) => s + o.remainingDue, 0)),
      ];
    }),
  };
}

export const PvcReportsPanel: React.FC<PvcReportsPanelProps> = ({
  currentUser,
  initialFromDate = '',
  initialToDate = '',
}) => {
  const cloudSync = useCloudSync();
  const [activeReportKey, setActiveReportKey] = useState<PvcReportKey>('daily-summary');
  const [reportFromDate, setReportFromDate] = useState(initialFromDate);
  const [reportToDate, setReportToDate] = useState(initialToDate);
  const [reportModeFilter, setReportModeFilter] = useState<'ALL' | 'INDIVIDUAL' | 'WHOLESALE'>('ALL');
  const [loadingReport, setLoadingReport] = useState(false);
  const [reportData, setReportData] = useState<PvcReportResult | null>(null);

  const [baseOrders, setBaseOrders] = useState<PvcOrder[]>([]);
  const [cloudOrders, setCloudOrders] = useState<PvcOrder[]>([]);
  const [baseShops, setBaseShops] = useState<WholesaleShop[]>([]);
  const [cloudShops, setCloudShops] = useState<WholesaleShop[]>([]);
  const [baseSlabs, setBaseSlabs] = useState<PvcRateSlab[]>([]);
  const [cloudSlabs, setCloudSlabs] = useState<PvcRateSlab[]>([]);

  useEffect(() => {
    setReportFromDate(initialFromDate);
  }, [initialFromDate]);
  useEffect(() => {
    setReportToDate(initialToDate);
  }, [initialToDate]);

  useEffect(() => {
    Promise.all([
      cscApi.getPvcOrders().catch(() => ({ data: [] as PvcOrder[] })),
      cscApi.getWholesaleShops().catch(() => ({ data: [] as WholesaleShop[] })),
      cscApi.getPvcSlabs().catch(() => ({ data: [] as PvcRateSlab[] })),
    ]).then(([oRes, sRes, slRes]) => {
      setBaseOrders(oRes.data || []);
      setBaseShops(sRes.data || []);
      setBaseSlabs(slRes.data || []);
    });
  }, []);

  const activeSessionUid =
    cloudSync.sessionUserId || currentUser.firebaseUid || currentUser.userId || null;

  useEffect(() => {
    if (!activeSessionUid) return;
    const unsubO = subscribePvcOrdersFromFirestore((items) => setCloudOrders(items));
    const unsubS = subscribeWholesaleShopsFromFirestore((items) => setCloudShops(items));
    const unsubSl = subscribePvcSlabsFromFirestore((items) => setCloudSlabs(items));
    return () => {
      unsubO();
      unsubS();
      unsubSl();
    };
  }, [activeSessionUid]);

  const orders = useMemo(() => {
    const map = new Map<string, PvcOrder>();
    for (const o of baseOrders) map.set(o.orderId, o);
    for (const o of cloudOrders) map.set(o.orderId, o);
    return Array.from(map.values());
  }, [baseOrders, cloudOrders]);

  const shops = useMemo(() => {
    const map = new Map<string, WholesaleShop>();
    for (const s of baseShops) map.set(s.id, s);
    for (const s of cloudShops) map.set(s.id, s);
    return Array.from(map.values());
  }, [baseShops, cloudShops]);

  const slabs = useMemo(() => {
    const map = new Map<string, PvcRateSlab>();
    for (const s of baseSlabs) map.set(s.id, s);
    for (const s of cloudSlabs) map.set(s.id, s);
    return Array.from(map.values());
  }, [baseSlabs, cloudSlabs]);

  const runPvcReport = useCallback(
    async (
      key: PvcReportKey = activeReportKey,
      from: string = reportFromDate,
      to: string = reportToDate,
      mode: 'ALL' | 'INDIVIDUAL' | 'WHOLESALE' = reportModeFilter
    ) => {
      setLoadingReport(true);
      try {
        const res = await cscApi.getPvcReport(key, {
          fromDate: from || undefined,
          toDate: to || undefined,
          mode: mode === 'ALL' ? undefined : mode,
        });
        setReportData(res.data);
      } catch {
        setReportData(
          computeLocalPvcReport(key, orders, shops, slabs, {
            fromDate: from,
            toDate: to,
            mode,
          })
        );
      } finally {
        setLoadingReport(false);
      }
    },
    [activeReportKey, reportFromDate, reportToDate, reportModeFilter, orders, shops, slabs]
  );

  useEffect(() => {
    void runPvcReport(activeReportKey, reportFromDate, reportToDate, reportModeFilter);
  }, [activeReportKey, reportFromDate, reportToDate, reportModeFilter, runPvcReport]);

  const handleExportReportCsv = () => {
    if (!reportData) return;
    const escapeCell = (v: string | number) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const csvLines = [
      reportData.columns.map(escapeCell).join(','),
      ...reportData.rows.map((r) => r.map(escapeCell).join(',')),
    ];
    const blob = new Blob([csvLines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `mun-pvc-${reportData.reportKey}-${new Date().toISOString().slice(0, 10)}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 text-xs">
        {PVC_REPORT_DEFINITIONS.map((def) => {
          const active = activeReportKey === def.key;
          return (
            <button
              key={def.key}
              type="button"
              onClick={() => setActiveReportKey(def.key)}
              className={`p-3 rounded-lg border text-left transition-colors cursor-pointer ${
                active
                  ? 'bg-[#0B132B] text-white border-[#0B132B] dark:bg-[#0D2A6C] dark:text-white dark:border-white'
                  : 'bg-white dark:bg-[#0B132B]/90 border-slate-200 dark:border-slate-800 hover:border-neutral-400'
              }`}
            >
              <div className="font-semibold">{def.label}</div>
              <div className={`text-[11px] mt-0.5 ${active ? 'opacity-80' : 'text-neutral-500'}`}>
                {def.desc}
              </div>
            </button>
          );
        })}
      </div>

      <div className="bg-white dark:bg-[#0B132B]/90 border border-slate-200 dark:border-slate-800 rounded-lg p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <div>
            <label className="block text-[10px] text-neutral-500 mb-0.5">From Date</label>
            <input
              type="date"
              value={reportFromDate}
              onChange={(e) => setReportFromDate(e.target.value)}
              className="h-8 px-2 bg-[#F4F6FA] dark:bg-[#070D1F] border border-slate-200 dark:border-neutral-700 rounded"
            />
          </div>
          <div>
            <label className="block text-[10px] text-neutral-500 mb-0.5">To Date</label>
            <input
              type="date"
              value={reportToDate}
              onChange={(e) => setReportToDate(e.target.value)}
              className="h-8 px-2 bg-[#F4F6FA] dark:bg-[#070D1F] border border-slate-200 dark:border-neutral-700 rounded"
            />
          </div>
          <div>
            <label className="block text-[10px] text-neutral-500 mb-0.5">Mode Filter</label>
            <select
              value={reportModeFilter}
              onChange={(e) => setReportModeFilter(e.target.value as 'ALL' | 'INDIVIDUAL' | 'WHOLESALE')}
              className="h-8 px-2 bg-[#F4F6FA] dark:bg-[#070D1F] border border-slate-200 dark:border-neutral-700 rounded"
            >
              <option value="ALL">ALL</option>
              <option value="INDIVIDUAL">INDIVIDUAL</option>
              <option value="WHOLESALE">WHOLESALE</option>
            </select>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            loading={loadingReport}
            onClick={() => void runPvcReport()}
            icon={<RefreshCw className="h-3.5 w-3.5" />}
          >
            Refresh Report
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={handleExportReportCsv}
            disabled={!reportData}
            icon={<Download className="h-3.5 w-3.5" />}
          >
            Export CSV
          </Button>
          <Button
            size="sm"
            variant="primary"
            onClick={() => window.print()}
            icon={<Printer className="h-3.5 w-3.5" />}
          >
            Print Report
          </Button>
        </div>
      </div>

      {reportData && (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 text-xs">
            <div className="p-3 bg-white dark:bg-[#0B132B]/90 border border-slate-200 dark:border-slate-800 rounded-lg">
              <div className="text-neutral-500">Orders</div>
              <div className="text-lg font-bold font-mono">{reportData.summary.totalOrders}</div>
            </div>
            <div className="p-3 bg-white dark:bg-[#0B132B]/90 border border-slate-200 dark:border-slate-800 rounded-lg">
              <div className="text-neutral-500">Total Cards</div>
              <div className="text-lg font-bold font-mono">{reportData.summary.totalCards}</div>
            </div>
            <div className="p-3 bg-white dark:bg-[#0B132B]/90 border border-slate-200 dark:border-slate-800 rounded-lg">
              <div className="text-neutral-500">Revenue Billed</div>
              <div className="text-lg font-bold font-mono">{formatINR(reportData.summary.totalRevenue)}</div>
            </div>
            <div className="p-3 bg-white dark:bg-[#0B132B]/90 border border-slate-200 dark:border-slate-800 rounded-lg">
              <div className="text-neutral-500">Collected</div>
              <div className="text-lg font-bold font-mono text-emerald-700 dark:text-emerald-400">
                {formatINR(reportData.summary.totalCollected)}
              </div>
            </div>
            <div className="p-3 bg-white dark:bg-[#0B132B]/90 border border-slate-200 dark:border-slate-800 rounded-lg">
              <div className="text-neutral-500">Pending Due</div>
              <div className="text-lg font-bold font-mono text-amber-700 dark:text-amber-400">
                {formatINR(reportData.summary.totalDue)}
              </div>
            </div>
            <div className="p-3 bg-white dark:bg-[#0B132B]/90 border border-slate-200 dark:border-slate-800 rounded-lg">
              <div className="text-neutral-500">Discounts Given</div>
              <div className="text-lg font-bold font-mono text-rose-700 dark:text-rose-400">
                {formatINR(reportData.summary.totalDiscount)}
              </div>
            </div>
          </div>

          <div className="bg-white dark:bg-[#0B132B]/90 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs">
              <span className="font-semibold text-[#0B132B] dark:text-white">{reportData.title}</span>
              <span className="font-mono text-neutral-500">
                Generated: {formatDateTimeIST(reportData.generatedAt)} · {reportData.rows.length} rows
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#F4F6FA] dark:bg-[#070D1F] border-b border-slate-200 dark:border-slate-800 text-neutral-500">
                  <tr>
                    {reportData.columns.map((col, idx) => (
                      <th key={idx} className="px-3.5 py-2.5 font-semibold whitespace-nowrap">
                        {col}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800">
                  {reportData.rows.map((row, rIdx) => (
                    <tr key={rIdx}>
                      {row.map((cell, cIdx) => (
                        <td key={cIdx} className="px-3.5 py-2 font-mono tabular-nums whitespace-nowrap">
                          {String(cell ?? '—')}
                        </td>
                      ))}
                    </tr>
                  ))}
                  {reportData.rows.length === 0 && (
                    <tr>
                      <td colSpan={reportData.columns.length} className="px-4 py-8 text-center text-neutral-500">
                        No rows matched for this report &amp; date range.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
};
