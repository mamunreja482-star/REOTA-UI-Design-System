import React from 'react';
import { Zap } from 'lucide-react';
import {
  WBSEDCL_DEFAULT_BILL_DATE,
  WBSEDCL_SERVICE_ID,
  sanitizeWbsedclConsumerId,
  sanitizeWbsedclInstallationNo,
} from '../../shared/wbsedclConfig';

export interface WbsedclPaymentFieldsSectionProps {
  values: {
    consumerId: string;
    installationNo: string;
    billDate: string;
    installmentId: string;
  };
  errors?: Partial<
    Record<'consumerId' | 'installationNo' | 'billDate' | 'installmentId', string>
  >;
  onChange: (
    fieldKey: 'consumerId' | 'installationNo' | 'billDate' | 'installmentId',
    value: string
  ) => void;
}

export const WbsedclPaymentFieldsSection: React.FC<WbsedclPaymentFieldsSectionProps> = ({
  values,
  errors = {},
  onChange,
}) => {
  const inputCls = (
    fieldKey: 'consumerId' | 'installationNo' | 'billDate' | 'installmentId',
    extra = ''
  ) => {
    const borderCls = errors[fieldKey]
      ? 'border-[#E61C24] dark:border-[#E61C24]'
      : 'border-slate-300 dark:border-neutral-700';
    return `w-full min-w-0 h-9 px-3 border ${borderCls} rounded bg-white dark:bg-[#070D1F] text-[#0B132B] dark:text-white text-xs focus:outline-none focus:ring-1 focus:ring-[#0D2A6C]/40 ${extra}`;
  };

  return (
    <div
      className="rounded-lg border border-amber-200 dark:border-amber-900/60 bg-amber-50/40 dark:bg-amber-950/15 p-3.5 text-xs min-w-0"
      data-testid="wbsedcl-payment-fields-section"
    >
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 min-w-0">
        <div className="flex items-center gap-1.5 font-semibold text-[#0B132B] dark:text-amber-200">
          <Zap className="h-3.5 w-3.5 text-amber-500 shrink-0" />
          <span>WBSEDCL Payment Details</span>
        </div>
        <span className="text-[10px] font-mono text-neutral-500 dark:text-neutral-400">
          {WBSEDCL_SERVICE_ID}
        </span>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 min-w-0">
        {/* 1. Consumer ID * — digits-only, max 9 digits */}
        <div className="min-w-0">
          <label
            htmlFor="wbsedcl-field-consumerId"
            className="block font-medium mb-1 text-xs"
          >
            Consumer ID <span className="text-[#E61C24]">*</span>
          </label>
          <input
            id="wbsedcl-field-consumerId"
            name="consumerId"
            type="text"
            inputMode="numeric"
            maxLength={9}
            pattern="\d{9}"
            required
            aria-invalid={Boolean(errors.consumerId) || undefined}
            value={values.consumerId}
            onChange={(e) => onChange('consumerId', sanitizeWbsedclConsumerId(e.target.value))}
            placeholder="9-digit Consumer ID"
            autoComplete="off"
            className={inputCls('consumerId', 'font-mono tabular-nums')}
          />
          {errors.consumerId && (
            <p className="mt-1 text-[11px] font-medium text-[#E61C24] dark:text-red-400">
              {errors.consumerId}
            </p>
          )}
        </div>

        {/* 2. Installation No (Optional) — digits-only, max 8 digits, defaults to Consumer ID on draft/submit */}
        <div className="min-w-0">
          <label
            htmlFor="wbsedcl-field-installationNo"
            className="block font-medium mb-1 text-xs"
          >
            Installation No (Optional)
          </label>
          <input
            id="wbsedcl-field-installationNo"
            name="installationNo"
            type="text"
            inputMode="numeric"
            maxLength={8}
            pattern="\d{8}"
            aria-invalid={Boolean(errors.installationNo) || undefined}
            value={values.installationNo}
            onChange={(e) =>
              onChange('installationNo', sanitizeWbsedclInstallationNo(e.target.value))
            }
            placeholder="8-digit Installation No"
            autoComplete="off"
            className={inputCls('installationNo', 'font-mono tabular-nums')}
          />
          <p className="mt-1 text-[10px] text-neutral-500 dark:text-neutral-400">
            Defaults to Consumer ID
          </p>
          {errors.installationNo && (
            <p className="mt-0.5 text-[11px] font-medium text-[#E61C24] dark:text-red-400">
              {errors.installationNo}
            </p>
          )}
        </div>

        {/* 3. Bill Date — defaults to 2026-12-21 */}
        <div className="min-w-0">
          <label
            htmlFor="wbsedcl-field-billDate"
            className="block font-medium mb-1 text-xs"
          >
            Bill Date
          </label>
          <input
            id="wbsedcl-field-billDate"
            name="billDate"
            type="date"
            aria-invalid={Boolean(errors.billDate) || undefined}
            value={values.billDate || WBSEDCL_DEFAULT_BILL_DATE}
            onChange={(e) => onChange('billDate', e.target.value)}
            className={inputCls('billDate', 'font-mono')}
          />
          {errors.billDate && (
            <p className="mt-1 text-[11px] font-medium text-[#E61C24] dark:text-red-400">
              {errors.billDate}
            </p>
          )}
        </div>

        {/* 4. Installment / Bill ID * — required text input */}
        <div className="min-w-0">
          <label
            htmlFor="wbsedcl-field-installmentId"
            className="block font-medium mb-1 text-xs"
          >
            Installment / Bill ID <span className="text-[#E61C24]">*</span>
          </label>
          <input
            id="wbsedcl-field-installmentId"
            name="installmentId"
            type="text"
            required
            aria-invalid={Boolean(errors.installmentId) || undefined}
            value={values.installmentId}
            onChange={(e) => onChange('installmentId', e.target.value)}
            placeholder="Enter Installment / Bill ID"
            autoComplete="off"
            className={inputCls('installmentId')}
          />
          {errors.installmentId && (
            <p className="mt-1 text-[11px] font-medium text-[#E61C24] dark:text-red-400">
              {errors.installmentId}
            </p>
          )}
        </div>
      </div>
    </div>
  );
};
