import React from 'react';
import { getDueBadgePresentation } from '../../shared/paymentLedger';

interface PaymentDueBadgeProps {
  dueAmount: number;
  className?: string;
  testId?: string;
}

/**
 * Permanently visible, color-coded payment due status pill:
 * - due > 0: red badge showing "Due ₹{due}"
 * - due === 0: green badge showing "Settled"
 * - due < 0: amber badge showing "Due {due}" (overpaid / advance)
 */
export const PaymentDueBadge: React.FC<PaymentDueBadgeProps> = ({
  dueAmount,
  className = '',
  testId,
}) => {
  const badge = getDueBadgePresentation(dueAmount);
  return (
    <span
      data-testid={testId}
      data-due-tone={badge.tone}
      className={`inline-flex items-center px-2 py-0.5 rounded-full border text-[11px] leading-tight font-mono tabular-nums whitespace-nowrap ${badge.className} ${className}`}
    >
      {badge.label}
    </span>
  );
};
