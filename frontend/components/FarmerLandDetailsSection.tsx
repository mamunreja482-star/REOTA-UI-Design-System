import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import type { DynamicFormFieldDef } from '../modules/types';
import {
  sanitizeJlNoInput,
  sanitizeKhatianInput,
  sanitizeMouzaInput,
  shouldExpandDagDetails,
} from '../../shared/farmerFormHelpers';

export interface FarmerLandDetailsSectionProps {
  /** Exact field definitions from activeFormFields (preserves required/label/enabled metadata) */
  fields: {
    mouza?: DynamicFormFieldDef;
    jlNo?: DynamicFormFieldDef;
    khatian?: DynamicFormFieldDef;
    dagDetails?: DynamicFormFieldDef;
  };
  /** Controlled values keyed by exact form state keys: mouza, jlNo, khatian, dagDetails */
  values: {
    mouza: string;
    jlNo: string;
    khatian: string;
    dagDetails: string;
  };
  /** Validation error messages keyed by exact form state keys */
  errors?: Partial<Record<'mouza' | 'jlNo' | 'khatian' | 'dagDetails', string>>;
  /** Preserves existing setFieldValue / manuallyEditedKeys / error-clearing handler */
  onChange: (
    fieldKey: 'mouza' | 'jlNo' | 'khatian' | 'dagDetails',
    value: string
  ) => void;
  /** Optional read-only state per field key (defaults to editable) */
  readOnlyKeys?: Partial<Record<'mouza' | 'jlNo' | 'khatian' | 'dagDetails', boolean>>;
}

export const FarmerLandDetailsSection: React.FC<FarmerLandDetailsSectionProps> = ({
  fields,
  values,
  errors = {},
  onChange,
  readOnlyKeys = {},
}) => {
  const [allowKhatianSubNo, setAllowKhatianSubNo] = useState<boolean>(() =>
    String(values.khatian || '').includes('/')
  );
  const [dagExpandedManual, setDagExpandedManual] = useState<boolean | null>(null);
  const dagInputRef = useRef<HTMLInputElement | null>(null);
  const dagTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const pendingDagFocusRef = useRef<{ pos: number } | null>(null);

  // Keep sub-number toggle enabled if a restored draft or edit already contains "/"
  useEffect(() => {
    if (String(values.khatian || '').includes('/')) {
      setAllowKhatianSubNo(true);
    }
  }, [values.khatian]);

  const dagAutoExpanded = shouldExpandDagDetails(values.dagDetails);
  const isDagExpanded =
    dagExpandedManual === true || (dagExpandedManual === null && dagAutoExpanded) || dagAutoExpanded;

  // Restore focus & caret position seamlessly when Dag Details auto-expands mid-keystroke
  useEffect(() => {
    if (!pendingDagFocusRef.current) return;
    const { pos } = pendingDagFocusRef.current;
    pendingDagFocusRef.current = null;
    const el = isDagExpanded ? dagTextareaRef.current : dagInputRef.current;
    if (el) {
      el.focus();
      try {
        el.setSelectionRange(pos, pos);
      } catch {
        // Ignore selection range errors on unsupported environments
      }
    }
  }, [isDagExpanded]);

  const hasAnyField = Boolean(
    fields.mouza || fields.jlNo || fields.khatian || fields.dagDetails
  );
  if (!hasAnyField) return null;

  const getInputClass = (
    fieldKey: 'mouza' | 'jlNo' | 'khatian' | 'dagDetails',
    extra = ''
  ) => {
    const hasError = Boolean(errors[fieldKey]);
    const isReadOnly = Boolean(readOnlyKeys[fieldKey]);
    const borderCls = hasError
      ? 'border-[#E61C24] dark:border-[#E61C24]'
      : 'border-slate-300 dark:border-neutral-700';
    const surfaceCls = isReadOnly
      ? 'bg-neutral-100 dark:bg-neutral-800/70 text-neutral-700 dark:text-neutral-300 cursor-not-allowed'
      : 'bg-white dark:bg-[#070D1F] text-[#0B132B] dark:text-white';
    return `w-full min-w-0 px-3 border ${borderCls} rounded ${surfaceCls} text-xs focus:outline-none focus:ring-1 focus:ring-[#0D2A6C]/40 ${extra}`;
  };

  const handleToggleKhatianSubNo = () => {
    if (readOnlyKeys.khatian) return;
    const next = !allowKhatianSubNo;
    setAllowKhatianSubNo(next);
    if (!next && values.khatian.includes('/')) {
      // Switching back to digits-only keeps main Khatian number up to 7 digits
      const sanitized = sanitizeKhatianInput(values.khatian.split('/')[0], false);
      onChange('khatian', sanitized);
    }
  };

  const handleDagChange = (nextRaw: string, selectionStart: number | null) => {
    const willAutoExpand = shouldExpandDagDetails(nextRaw);
    if (willAutoExpand !== isDagExpanded && selectionStart !== null) {
      pendingDagFocusRef.current = { pos: selectionStart };
    }
    onChange('dagDetails', nextRaw);
  };

  const mouzaRequired = Boolean(fields.mouza?.required);
  const jlRequired = Boolean(fields.jlNo?.required);
  const khatianRequired = Boolean(fields.khatian?.required);
  const dagRequired = Boolean(fields.dagDetails?.required);

  return (
    <div
      className="sm:col-span-2 min-w-0 rounded-lg border border-slate-200 dark:border-slate-800 bg-[#F4F6FA]/70 dark:bg-[#070D1F]/50 p-3.5"
      data-testid="farmer-land-details-section"
    >
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-[#0B132B] dark:text-slate-200">
          Land / Farmer Details
        </span>
        <span className="text-[10px] text-neutral-500 dark:text-neutral-400">
          Mouza, J.L. No, Khatian &amp; Dag
        </span>
      </div>

      <div className="grid grid-cols-12 gap-3 min-w-0">
        {/* 1. Mouza: Full-width (uppercase), wider than J.L. No and Khatian */}
        {fields.mouza && (
          <div className="col-span-12 min-w-0">
            <label
              htmlFor="farmer-field-mouza"
              className="block font-medium mb-1 text-xs"
            >
              {fields.mouza.label || 'Mouza'}{' '}
              {mouzaRequired && <span className="text-[#E61C24]">*</span>}
            </label>
            <input
              id="farmer-field-mouza"
              name="mouza"
              type="text"
              required={mouzaRequired}
              readOnly={Boolean(readOnlyKeys.mouza)}
              aria-readonly={readOnlyKeys.mouza || undefined}
              aria-invalid={Boolean(errors.mouza) || undefined}
              value={values.mouza}
              onChange={(e) => {
                if (readOnlyKeys.mouza) return;
                onChange('mouza', sanitizeMouzaInput(e.target.value));
              }}
              placeholder="ENTER MOUZA NAME (UPPERCASE)"
              autoComplete="off"
              className={getInputClass('mouza', 'h-9 uppercase')}
            />
            {errors.mouza && (
              <p className="mt-1 text-[11px] font-medium text-[#E61C24] dark:text-red-400">
                {errors.mouza}
              </p>
            )}
          </div>
        )}

        {/* 2. J.L. No (4 cols, max 4 digits) + Khatian (8 cols, max 7 digits + optional "/" sub-no.) */}
        {fields.jlNo && (
          <div className="col-span-4 min-w-0">
            <label
              htmlFor="farmer-field-jlNo"
              className="block font-medium mb-1 text-xs truncate"
            >
              {fields.jlNo.label || 'J.L. No'}{' '}
              {jlRequired && <span className="text-[#E61C24]">*</span>}
            </label>
            <input
              id="farmer-field-jlNo"
              name="jlNo"
              type="text"
              inputMode="numeric"
              maxLength={4}
              pattern="\d{1,4}"
              required={jlRequired}
              readOnly={Boolean(readOnlyKeys.jlNo)}
              aria-readonly={readOnlyKeys.jlNo || undefined}
              aria-invalid={Boolean(errors.jlNo) || undefined}
              value={values.jlNo}
              onChange={(e) => {
                if (readOnlyKeys.jlNo) return;
                onChange('jlNo', sanitizeJlNoInput(e.target.value));
              }}
              placeholder="e.g. 48"
              autoComplete="off"
              className={getInputClass('jlNo', 'h-9 font-mono tabular-nums')}
            />
            {errors.jlNo && (
              <p className="mt-1 text-[11px] font-medium text-[#E61C24] dark:text-red-400">
                {errors.jlNo}
              </p>
            )}
          </div>
        )}

        {fields.khatian && (
          <div className={`${fields.jlNo ? 'col-span-8' : 'col-span-12'} min-w-0`}>
            <div className="flex items-center justify-between gap-2 mb-1 min-w-0">
              <label
                htmlFor="farmer-field-khatian"
                className="block font-medium text-xs truncate"
              >
                {fields.khatian.label || 'Khatian'}{' '}
                {khatianRequired && <span className="text-[#E61C24]">*</span>}
              </label>
              <button
                type="button"
                disabled={Boolean(readOnlyKeys.khatian)}
                onClick={handleToggleKhatianSubNo}
                aria-pressed={allowKhatianSubNo}
                className={`shrink-0 text-[10px] font-medium px-1.5 py-0.5 rounded border cursor-pointer transition-colors disabled:opacity-50 ${
                  allowKhatianSubNo
                    ? 'border-[#0D2A6C] bg-[#0D2A6C]/10 text-[#0D2A6C] dark:border-blue-400 dark:bg-blue-950/40 dark:text-blue-200'
                    : 'border-slate-300 bg-white text-neutral-600 hover:text-[#0B132B] dark:border-neutral-700 dark:bg-[#0B132B]/90 dark:text-neutral-300'
                }`}
                title='Allow "/" sub-number in Khatian (e.g. 1045/1)'
              >
                {allowKhatianSubNo ? 'Sub-no. / ON' : '+ Sub-no. /'}
              </button>
            </div>
            <input
              id="farmer-field-khatian"
              name="khatian"
              type="text"
              inputMode={allowKhatianSubNo ? 'text' : 'numeric'}
              maxLength={allowKhatianSubNo ? 12 : 7}
              pattern={allowKhatianSubNo ? '\\d{1,7}(/\\d{1,4})?' : '\\d{1,7}'}
              required={khatianRequired}
              readOnly={Boolean(readOnlyKeys.khatian)}
              aria-readonly={readOnlyKeys.khatian || undefined}
              aria-invalid={Boolean(errors.khatian) || undefined}
              value={values.khatian}
              onChange={(e) => {
                if (readOnlyKeys.khatian) return;
                onChange(
                  'khatian',
                  sanitizeKhatianInput(e.target.value, allowKhatianSubNo)
                );
              }}
              placeholder={allowKhatianSubNo ? 'e.g. 1045 or 1045/1' : 'Up to 7 digits'}
              autoComplete="off"
              className={getInputClass('khatian', 'h-9 font-mono tabular-nums')}
            />
            {errors.khatian && (
              <p className="mt-1 text-[11px] font-medium text-[#E61C24] dark:text-red-400">
                {errors.khatian}
              </p>
            )}
          </div>
        )}

        {/* 3. Dag Details: Compact single-line input by default; auto-expands or toggles to 2-row textarea */}
        {fields.dagDetails && (
          <div className="col-span-12 min-w-0">
            <div className="flex items-center justify-between gap-2 mb-1 min-w-0">
              <label
                htmlFor="farmer-field-dagDetails"
                className="block font-medium text-xs truncate"
              >
                {fields.dagDetails.label || 'Dag Details'}{' '}
                {dagRequired && <span className="text-[#E61C24]">*</span>}
              </label>
              <button
                type="button"
                disabled={Boolean(readOnlyKeys.dagDetails) || dagAutoExpanded}
                onClick={() => {
                  if (dagAutoExpanded) return;
                  pendingDagFocusRef.current = { pos: values.dagDetails.length };
                  setDagExpandedManual((prev) => !(prev ?? dagAutoExpanded));
                }}
                aria-expanded={isDagExpanded}
                className="inline-flex items-center gap-1 shrink-0 text-[10px] font-medium text-neutral-600 hover:text-[#0B132B] dark:text-neutral-300 dark:hover:text-white cursor-pointer disabled:opacity-50 disabled:cursor-default"
                title={
                  dagAutoExpanded
                    ? 'Expanded automatically for multiple plot numbers or notes'
                    : isDagExpanded
                      ? 'Switch to compact single-line input'
                      : 'Expand to 2-row textarea for multiple plots/notes'
                }
              >
                {isDagExpanded ? (
                  <>
                    <ChevronUp className="h-3 w-3" />
                    {dagAutoExpanded ? 'Auto 2-row' : 'Compact'}
                  </>
                ) : (
                  <>
                    <ChevronDown className="h-3 w-3" />
                    Expand 2-row
                  </>
                )}
              </button>
            </div>
            {isDagExpanded ? (
              <textarea
                ref={dagTextareaRef}
                id="farmer-field-dagDetails"
                name="dagDetails"
                rows={2}
                required={dagRequired}
                readOnly={Boolean(readOnlyKeys.dagDetails)}
                aria-readonly={readOnlyKeys.dagDetails || undefined}
                aria-invalid={Boolean(errors.dagDetails) || undefined}
                value={values.dagDetails}
                onChange={(e) => {
                  if (readOnlyKeys.dagDetails) return;
                  handleDagChange(e.target.value, e.target.selectionStart);
                }}
                placeholder="Plot / Dag numbers & area notes (e.g. Plot 211, 212 — 0.45 Acre)"
                className={getInputClass('dagDetails', 'py-2 resize-y')}
              />
            ) : (
              <input
                ref={dagInputRef}
                id="farmer-field-dagDetails"
                name="dagDetails"
                type="text"
                required={dagRequired}
                readOnly={Boolean(readOnlyKeys.dagDetails)}
                aria-readonly={readOnlyKeys.dagDetails || undefined}
                aria-invalid={Boolean(errors.dagDetails) || undefined}
                value={values.dagDetails}
                onChange={(e) => {
                  if (readOnlyKeys.dagDetails) return;
                  handleDagChange(e.target.value, e.target.selectionStart);
                }}
                placeholder="Plot / Dag no. (auto-expands for multiple plots)"
                autoComplete="off"
                className={getInputClass('dagDetails', 'h-9')}
              />
            )}
            {errors.dagDetails && (
              <p className="mt-1 text-[11px] font-medium text-[#E61C24] dark:text-red-400">
                {errors.dagDetails}
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
