import React from 'react';

export const LPG_INPUT_CLASS =
  'w-full min-w-0 h-9 px-3 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-amber-500/30 focus:border-amber-600 dark:focus:border-amber-500 disabled:opacity-60 disabled:cursor-not-allowed transition-colors';

export const LPG_TEXTAREA_CLASS =
  'w-full min-w-0 px-3 py-2 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-amber-500/30 focus:border-amber-600 dark:focus:border-amber-500 disabled:opacity-60 disabled:cursor-not-allowed transition-colors';

export const LPG_FORM_GRID_CLASS = 'grid grid-cols-1 md:grid-cols-2 gap-3';

export interface FormFieldProps {
  label: string;
  htmlFor?: string;
  required?: boolean;
  hint?: string;
  error?: string;
  className?: string;
  children: React.ReactNode;
}

export const FormField: React.FC<FormFieldProps> = ({
  label,
  htmlFor,
  required = false,
  hint,
  error,
  className = '',
  children,
}) => {
  return (
    <div className={`flex flex-col gap-1 min-w-0 ${className}`.trim()}>
      <label
        htmlFor={htmlFor}
        className="text-[11px] font-semibold text-slate-700 dark:text-slate-200 leading-tight break-words"
      >
        {label}
        {required && (
          <span className="ml-0.5 text-red-600 dark:text-red-400" aria-hidden="true">
            *
          </span>
        )}
      </label>
      <div className="min-w-0 w-full">{children}</div>
      {error ? (
        <p className="text-[10px] font-medium text-red-600 dark:text-red-400 leading-snug">
          {error}
        </p>
      ) : hint ? (
        <p className="text-[10px] text-slate-500 dark:text-slate-400 leading-snug">
          {hint}
        </p>
      ) : null}
    </div>
  );
};

export default FormField;
