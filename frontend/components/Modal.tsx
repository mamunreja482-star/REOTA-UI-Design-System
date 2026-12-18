import React, { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';

interface ModalProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  description?: string;
  size?: 'sm' | 'md' | 'lg';
  maxWidthClass?: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
}

const SIZE_MAP = {
  sm: 'max-w-md',
  md: 'max-w-lg',
  lg: 'max-w-2xl',
};

export const Modal: React.FC<ModalProps> = ({
  isOpen,
  onClose,
  title,
  subtitle,
  description,
  size = 'md',
  maxWidthClass,
  children,
  footer,
}) => {
  const onCloseRef = useRef(onClose);
  const backdropMouseDownRef = useRef(false);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseRef.current();
    };
    document.addEventListener('keydown', handleKeyDown);
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = '';
    };
  }, [isOpen]);

  if (!isOpen) return null;
  const subText = subtitle ?? description;

  const modalNode = (
    <div
      className="mun-print-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0B132B]/55 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="modal-title"
      onMouseDown={(e) => {
        backdropMouseDownRef.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        const shouldClose = backdropMouseDownRef.current && e.target === e.currentTarget;
        backdropMouseDownRef.current = false;
        if (shouldClose) onCloseRef.current();
      }}
    >
      <div
        className={`mun-print-modal-card w-full ${maxWidthClass ?? SIZE_MAP[size]} bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 rounded-lg shadow-lg overflow-hidden transition-transform duration-150`}
      >
        <div className="mun-modal-chrome-header flex items-start justify-between gap-4 px-6 py-4 border-b border-slate-200 dark:border-slate-800 bg-[#F4F6FA]/70 dark:bg-[#070D1F]">
          <div>
            <h2 id="modal-title" className="text-base font-semibold text-[#0B132B] dark:text-white">
              {title}
            </h2>
            {subText && (
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">{subText}</p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close dialog"
            className="no-print h-8 w-8 inline-flex items-center justify-center rounded-md text-slate-500 hover:text-[#0B132B] hover:bg-[#0D2A6C]/10 dark:text-slate-400 dark:hover:text-white dark:hover:bg-[#0D2A6C]/30 transition-colors cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mun-print-modal-scroll px-6 py-5 max-h-[72vh] overflow-y-auto text-slate-900 dark:text-slate-100">{children}</div>

        {footer && (
          <div className="mun-modal-chrome-footer no-print flex items-center justify-end gap-2.5 px-6 py-3.5 bg-[#F4F6FA] dark:bg-[#070D1F] border-t border-slate-200 dark:border-slate-800">
            {footer}
          </div>
        )}
      </div>
    </div>
  );

  if (typeof document !== 'undefined') {
    return createPortal(modalNode, document.body);
  }
  return modalNode;
};
