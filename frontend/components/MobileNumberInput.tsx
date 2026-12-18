import React from 'react';

export interface MobileNumberInputProps {
  id?: string;
  value: string;
  onChange: (digitsOnly: string) => void;
  placeholder?: string;
  required?: boolean;
  disabled?: boolean;
  maxLength?: number;
  className?: string;
  inputClassName?: string;
  heightClassName?: string;
  allowOptionalEmpty?: boolean;
  onFocus?: () => void;
  onBlur?: () => void;
  'aria-label'?: string;
}

export function sanitizeIndianMobileInput(raw: string, maxLength = 10): string {
  const trimmed = String(raw ?? '').trim();
  const plus91 = /^\+91[\s-]*(.*)$/.exec(trimmed);
  const candidate = plus91 ? plus91[1] : trimmed;
  return candidate.replace(/\D/g, '').slice(0, maxLength);
}

export const MobileNumberInput: React.FC<MobileNumberInputProps> = ({
  id,
  value,
  onChange,
  placeholder = '9830000000',
  required = false,
  disabled = false,
  maxLength = 10,
  className = '',
  inputClassName = '',
  heightClassName = 'h-9',
  onFocus,
  onBlur,
  'aria-label': ariaLabel,
}) => {
  return (
    <div
      className={`flex rounded-md border border-slate-300 dark:border-slate-700 overflow-hidden bg-white dark:bg-[#070D1F] focus-within:border-[#0D2A6C] ${className}`.trim()}
    >
      <span className="inline-flex items-center px-3 bg-slate-100 dark:bg-[#101C3D] text-slate-600 dark:text-slate-300 text-xs font-mono font-medium border-r border-slate-300 dark:border-slate-700 select-none shrink-0">
        +91
      </span>
      <input
        id={id}
        type="tel"
        inputMode="numeric"
        autoComplete="off"
        spellCheck={false}
        required={required}
        disabled={disabled}
        maxLength={maxLength}
        value={value}
        aria-label={ariaLabel}
        onFocus={onFocus}
        onBlur={onBlur}
        onChange={(e) => onChange(sanitizeIndianMobileInput(e.target.value, maxLength))}
        placeholder={placeholder}
        className={`w-full ${heightClassName} px-3 border-0 bg-transparent text-sm font-mono text-[#0B132B] dark:text-white focus:outline-none disabled:opacity-70 ${inputClassName}`.trim()}
      />
    </div>
  );
};
