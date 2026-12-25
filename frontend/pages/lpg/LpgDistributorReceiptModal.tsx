import React, { useMemo } from 'react';
import { LpgReceiptModal } from './LpgReceiptModal';
import type { LpgReceiptInput } from './LpgSharedComponents';
import type { LpgOverviewPayload } from '../../services/lpgApi';
import type { LpgDistributorRecord } from '../../../shared/lpgTypes';

interface LpgDistributorReceiptModalProps {
  distributor: LpgDistributorRecord | null;
  data: LpgOverviewPayload;
  onClose: () => void;
}

function formatInr(amount: number): string {
  return `₹${Number(amount || 0).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatIst(iso?: string): string {
  if (!iso) return '—';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return `${dt.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
    timeZone: 'Asia/Kolkata',
  })} IST`;
}

export const LpgDistributorReceiptModal: React.FC<LpgDistributorReceiptModalProps> = ({
  distributor,
  data,
  onClose,
}) => {
  const receipt = useMemo<LpgReceiptInput | null>(() => {
    if (!distributor) return null;
    const connIds = new Set(
      data.connections
        .filter((c) => c.distributorId === distributor.distributorId)
        .map((c) => c.connectionId)
    );
    const bookings = data.bookings.filter((b) => connIds.has(b.connectionId));
    const activeBookings = bookings.filter((b) => b.status !== 'Cancelled' && b.status !== 'Draft');
    const deliveredBookings = bookings.filter((b) => b.status === 'Delivered').length;
    const totalBilled = activeBookings.reduce(
      (sum, b) => sum + Number(b.cylinderAmount || 0) + Number(b.serviceFee || 0),
      0
    );
    const totalPaid = activeBookings.reduce((sum, b) => sum + Number(b.paidAmount || 0), 0);
    const latestBookingRef = activeBookings[0]?.internalErpRef || '';

    return {
      title: 'IndianOil LPG Distributor Record Receipt',
      receiptRef: distributor.distributorId,
      statusLabel: distributor.active ? 'Active' : 'Inactive',
      linkedBookingRef: latestBookingRef,
      fields: [
        { label: 'Distributor ID', value: distributor.distributorId, mono: true },
        { label: 'Distributor / Agency Name', value: distributor.name, fullWidth: false },
        { label: 'Distributor Code', value: distributor.code || '—', mono: true },
        { label: 'Phone Number', value: distributor.phone || '—', mono: true },
        { label: 'Area Covered', value: distributor.areaCovered || '—' },
        { label: 'Area Office Name', value: distributor.areaOfficeName || '—' },
        { label: 'Area Office Address', value: distributor.areaOfficeAddress || '—', fullWidth: true },
      ],
      stats: [
        { label: 'Connections', value: String(connIds.size) },
        { label: 'Bookings', value: String(bookings.length) },
        { label: 'Delivered', value: String(deliveredBookings) },
        { label: 'Billed', value: formatInr(totalBilled) },
        { label: 'Paid', value: formatInr(totalPaid), tone: 'paid' },
        {
          label: 'Due',
          value: formatInr(Math.max(0, totalBilled - totalPaid)),
          tone: totalBilled - totalPaid > 0 ? 'due' : 'default',
        },
      ],
      dates: [{ label: 'Last Updated', value: formatIst(distributor.updatedAt) }],
      totalAmount: totalBilled,
      paidAmount: totalPaid,
    };
  }, [distributor, data.connections, data.bookings]);

  return (
    <LpgReceiptModal
      isOpen={Boolean(distributor)}
      onClose={onClose}
      receipt={receipt}
      modalTitle="LPG Distributor Receipt (2-Copy A4)"
      subtitle={distributor ? `${distributor.distributorId} · ${distributor.name}` : undefined}
    />
  );
};
