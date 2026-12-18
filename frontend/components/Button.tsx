import React from 'react';
import { Loader2 } from 'lucide-react';

export type ButtonVariant = 'primary' | 'secondary' | 'outline' | 'danger' | 'ghost';
export type ButtonSize = 'sm' | 'md' | 'lg';

interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  icon?: React.ReactNode;
  iconRight?: React.ReactNode;
}

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary:
    'bg-[#0B132B] text-white hover:bg-[#0D2A6C] border border-[#0B132B] hover:border-[#0D2A6C] dark:bg-[#0D2A6C] dark:text-white dark:hover:bg-[#143B94] dark:border-[#0D2A6C] focus-visible:ring-[#0D2A6C]',
  secondary:
    'bg-[#0D2A6C] text-white hover:bg-[#0B132B] border border-[#0D2A6C] dark:bg-[#143B94] dark:hover:bg-[#0D2A6C] dark:border-[#143B94] focus-visible:ring-[#0D2A6C]',
  outline:
    'bg-white text-[#0B132B] hover:bg-[#F4F6FA] border border-slate-200 dark:bg-[#0B132B] dark:text-slate-100 dark:border-slate-700 dark:hover:bg-[#0D2A6C]/30 focus-visible:ring-[#0D2A6C]',
  danger:
    'bg-[#E61C24] text-white hover:bg-[#c8151c] border border-[#E61C24] focus-visible:ring-[#E61C24]',
  ghost:
    'bg-transparent text-slate-700 hover:bg-[#0D2A6C]/10 hover:text-[#0B132B] dark:text-slate-300 dark:hover:bg-[#0D2A6C]/30 dark:hover:text-white border border-transparent focus-visible:ring-[#0D2A6C]',
};

const SIZE_CLASSES: Record<ButtonSize, string> = {
  sm: 'h-9 px-3 text-xs gap-1.5',
  md: 'h-10 px-4 text-sm gap-2',
  lg: 'h-11 px-5 text-sm gap-2',
};

export const Button: React.FC<ButtonProps> = ({
  variant = 'primary',
  size = 'md',
  loading = false,
  disabled,
  icon,
  iconRight,
  children,
  className = '',
  type = 'button',
  ...props
}) => {
  const isDisabled = disabled || loading;

  return (
    <button
      type={type}
      disabled={isDisabled}
      className={`inline-flex items-center justify-center font-medium rounded-md transition-colors duration-150 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 ${VARIANT_CLASSES[variant]} ${SIZE_CLASSES[size]} ${className}`}
      {...props}
    >
      {loading ? (
        <Loader2 className="h-4 w-4 animate-spin shrink-0" aria-hidden="true" />
      ) : (
        icon && <span className="shrink-0 inline-flex items-center">{icon}</span>
      )}
      {children}
      {!loading && iconRight && (
        <span className="shrink-0 inline-flex items-center">{iconRight}</span>
      )}
    </button>
  );
};
