import { useCallback, useRef, useState } from 'react';
import React from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import {
  ThermalReceipt58,
  type ThermalReceipt58Props,
} from '../components/print/ThermalReceipt58';
import {
  type PrintFallbackReason,
  waitForPrintAssetsReady,
} from '../services/printAcknowledgement';

export const THERMAL_PRINT_PORTAL_ID = 'thermal-print-portal';
export const THERMAL_PRINT_STYLE_ID = 'mun-thermal-print-page-style';
export const THERMAL_ACTIVE_BODY_CLASS = 'thermal-print-active';
export const THERMAL_MULTIPAGE_BODY_CLASS = 'thermal-print-multipage';
export const THERMAL_PAGE_HEIGHT_MM = 120;
const MM_TO_PX_96DPI = 96 / 25.4;

/**
 * Builds the ephemeral @page stylesheet injected ONLY while thermal printing
 * is active and removed immediately afterward (since @page cannot be scoped
 * under a body class). Intentionally avoids overflow: hidden, position: fixed,
 * and max-height.
 */
export const buildThermalDynamicPageCss = (allowMultipage = false): string => `
@media print {
  @page {
    size: 58mm ${THERMAL_PAGE_HEIGHT_MM}mm;
    margin: 0mm !important;
    @bottom-left { content: none; }
    @bottom-right { content: none; }
  }
  html,
  html body.${THERMAL_ACTIVE_BODY_CLASS} {
    width: 58mm !important;
    height: auto !important;
    margin: 0 !important;
    padding: 0 !important;
    background: #ffffff !important;
    color: #000000 !important;
    overflow: visible !important;
  }
  html body.${THERMAL_ACTIVE_BODY_CLASS} > *:not(.thermal-print-root) {
    display: none !important;
  }
  html body.${THERMAL_ACTIVE_BODY_CLASS} > .thermal-print-root {
    display: block !important;
    position: static !important;
    width: 58mm !important;
    margin: 0 !important;
    padding: 0 !important;
    overflow: visible !important;
  }
  html body.${THERMAL_ACTIVE_BODY_CLASS} .thermal-print-root .print-thermal-58,
  html body.${THERMAL_ACTIVE_BODY_CLASS} .thermal-print-root .thermal-receipt {
    overflow: visible !important;
    ${allowMultipage ? 'break-inside: auto !important; page-break-inside: auto !important;' : 'break-inside: avoid !important; page-break-inside: avoid !important;'}
  }
}
`;

const waitForNextPaint = (): Promise<void> =>
  new Promise((resolve) => {
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => resolve());
    });
  });

const removeThermalDynamicPageStyle = (): void => {
  if (typeof document === 'undefined') return;
  const el = document.getElementById(THERMAL_PRINT_STYLE_ID);
  if (el && el.parentNode) el.parentNode.removeChild(el);
};

const injectThermalDynamicPageStyle = (allowMultipage = false): HTMLStyleElement => {
  removeThermalDynamicPageStyle();
  const style = document.createElement('style');
  style.id = THERMAL_PRINT_STYLE_ID;
  style.setAttribute('data-thermal-dynamic-page', 'true');
  style.textContent = buildThermalDynamicPageCss(allowMultipage);
  document.head.appendChild(style);
  return style;
};

const confirmThermalOverflowWithUser = (estimatedMm: number): Promise<boolean> => {
  if (typeof document === 'undefined') return Promise.resolve(true);
  const existing = document.getElementById('thermal-print-overflow-warning');
  if (existing && existing.parentNode) existing.parentNode.removeChild(existing);

  return new Promise<boolean>((resolve) => {
    const overlay = document.createElement('div');
    overlay.id = 'thermal-print-overflow-warning';
    overlay.className = 'no-print fixed inset-0 z-[9999] flex items-center justify-center bg-black/50 p-4';
    overlay.setAttribute('role', 'alertdialog');
    overlay.setAttribute('aria-modal', 'true');

    const card = document.createElement('div');
    card.className = 'w-full max-w-sm rounded-lg border-2 border-zinc-900 bg-white p-4 text-zinc-900 shadow-2xl';

    const title = document.createElement('h3');
    title.className = 'text-sm font-bold uppercase tracking-wide';
    title.textContent = 'Receipt Exceeds Single 120mm Page';

    const msg = document.createElement('p');
    msg.className = 'mt-2 text-xs leading-relaxed text-zinc-700';
    msg.textContent = `Even after tightening spacing, this receipt is about ${Math.ceil(estimatedMm)}mm tall (limit: ${THERMAL_PAGE_HEIGHT_MM}mm). Print across 2 pages so no services, totals, or balance due are cut off?`;

    const actions = document.createElement('div');
    actions.className = 'mt-4 flex items-center justify-end gap-2';

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'rounded border border-zinc-400 px-3 py-1.5 text-xs font-semibold text-zinc-700 hover:bg-zinc-100';
    cancelBtn.textContent = 'Cancel';

    const proceedBtn = document.createElement('button');
    proceedBtn.type = 'button';
    proceedBtn.className = 'rounded bg-zinc-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-zinc-800';
    proceedBtn.textContent = 'Print Across Pages';

    const finish = (choice: boolean) => {
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
      resolve(choice);
    };
    cancelBtn.addEventListener('click', () => finish(false));
    proceedBtn.addEventListener('click', () => finish(true));

    actions.append(cancelBtn, proceedBtn);
    card.append(title, msg, actions);
    overlay.appendChild(card);
    document.body.appendChild(overlay);
  });
};

export interface ThermalPrintOptions {
  assetTimeoutMs?: number;
  onBlockedOrError?: (info: PrintFallbackReason) => void;
  onOverflowWarning?: (estimatedMm: number) => void;
  onAfterPrint?: () => void;
}

let activePortalEl: HTMLDivElement | null = null;
let activePortalRoot: Root | null = null;
let activeCleanupFn: (() => void) | null = null;

function unmountThermalPortal(): void {
  if (activePortalRoot) {
    try {
      activePortalRoot.unmount();
    } catch {
      // Ignore unmount errors during teardown.
    }
    activePortalRoot = null;
  }
  if (activePortalEl && activePortalEl.parentNode) {
    activePortalEl.parentNode.removeChild(activePortalEl);
  }
  activePortalEl = null;
}

/**
 * Reusable hook to print any standardized ThermalReceipt58 payload via an
 * isolated direct-child portal under document.body:
 * 1. Mounts ThermalReceipt58 under document.body inside .thermal-print-root.
 * 2. Waits for logo + QR images (and web fonts) to load & decode.
 * 3. Tightens spacing first to fit 58mm x 120mm; if it still overflows,
 *    warns the user before allowing a second page (never cuts off items/totals).
 * 4. Injects @page ONLY during printing and adds body.thermal-print-active.
 * 5. Cleans up body class, @page style, and portal DOM after printing.
 */
export function useThermalPrint() {
  const [isPrinting, setIsPrinting] = useState(false);
  const printingRef = useRef(false);

  const printThermalReceipt = useCallback(
    async (data: ThermalReceipt58Props, options: ThermalPrintOptions = {}): Promise<boolean> => {
      const {
        assetTimeoutMs = 4000,
        onBlockedOrError,
        onOverflowWarning,
        onAfterPrint,
      } = options;

      if (typeof window === 'undefined' || typeof document === 'undefined') {
        return false;
      }

      if (typeof window.print !== 'function') {
        onBlockedOrError?.({
          reason: 'unavailable',
          message:
            'Browser print is unavailable here. Open this page in a standard browser tab and press Ctrl+P.',
        });
        return false;
      }

      if (activeCleanupFn) {
        activeCleanupFn();
      }

      printingRef.current = true;
      setIsPrinting(true);

      // Mount directly under document.body inside div.thermal-print-root
      const portal = document.createElement('div');
      portal.id = THERMAL_PRINT_PORTAL_ID;
      portal.className = 'thermal-print-root';
      portal.setAttribute('aria-hidden', 'true');
      document.body.appendChild(portal);
      activePortalEl = portal;

      const root = createRoot(portal);
      activePortalRoot = root;
      flushSync(() => {
        root.render(React.createElement(ThermalReceipt58, data));
      });

      let cleaned = false;
      let beforePrintFired = false;
      let afterPrintFired = false;
      let safetyTimer: number | undefined;
      let blockedTimer: number | undefined;

      const cleanup = () => {
        if (cleaned) return;
        cleaned = true;
        activeCleanupFn = null;
        document.body.classList.remove(THERMAL_ACTIVE_BODY_CLASS, THERMAL_MULTIPAGE_BODY_CLASS);
        removeThermalDynamicPageStyle();
        window.removeEventListener('beforeprint', onBeforePrint);
        window.removeEventListener('afterprint', onAfterPrintEvent);
        if (safetyTimer !== undefined) window.clearTimeout(safetyTimer);
        if (blockedTimer !== undefined) window.clearTimeout(blockedTimer);
        unmountThermalPortal();
        printingRef.current = false;
        setIsPrinting(false);
        onAfterPrint?.();
      };
      activeCleanupFn = cleanup;

      const onBeforePrint = () => {
        beforePrintFired = true;
        if (blockedTimer !== undefined) {
          window.clearTimeout(blockedTimer);
          blockedTimer = undefined;
        }
      };
      const onAfterPrintEvent = () => {
        afterPrintFired = true;
        cleanup();
      };

      try {
        // Wait for logo and QR data URL to load & decode before measuring or printing.
        await waitForPrintAssetsReady(portal, assetTimeoutMs);

        // Temporarily show the portal off-print to measure natural height accurately.
        const receiptEl = portal.querySelector('.print-thermal-58, .thermal-receipt') as HTMLElement | null;
        const prevPortalDisplay = portal.style.display;
        portal.style.display = 'block';
        await waitForNextPaint();

        let allowMultipage = false;
        if (receiptEl) {
          const limitPx = THERMAL_PAGE_HEIGHT_MM * MM_TO_PX_96DPI;
          if (receiptEl.scrollHeight > limitPx && !receiptEl.classList.contains('thermal-tight')) {
            receiptEl.classList.add('thermal-tight');
            await waitForNextPaint();
          }
          const finalHeightPx = receiptEl.scrollHeight;
          if (finalHeightPx > limitPx) {
            const estimatedMm = finalHeightPx / MM_TO_PX_96DPI;
            onOverflowWarning?.(estimatedMm);
            const proceed = await confirmThermalOverflowWithUser(estimatedMm);
            if (!proceed) {
              portal.style.display = prevPortalDisplay;
              cleanup();
              return false;
            }
            allowMultipage = true;
          }
        }
        portal.style.display = prevPortalDisplay;

        injectThermalDynamicPageStyle(allowMultipage);
        document.body.classList.add(
          THERMAL_ACTIVE_BODY_CLASS,
          ...(allowMultipage ? [THERMAL_MULTIPAGE_BODY_CLASS] : [])
        );

        window.addEventListener('beforeprint', onBeforePrint);
        window.addEventListener('afterprint', onAfterPrintEvent);
        safetyTimer = window.setTimeout(cleanup, 60_000);

        // Wait two frames for CSS class + dynamic @page style to take effect.
        await waitForNextPaint();

        const startedAt = Date.now();
        window.print();
        const elapsedMs = Date.now() - startedAt;

        if (!beforePrintFired && !afterPrintFired && elapsedMs < 150) {
          blockedTimer = window.setTimeout(() => {
            if (!beforePrintFired && !afterPrintFired) {
              onBlockedOrError?.({
                reason: 'blocked',
                message:
                  'Print dialog did not open (may be blocked by browser or embedded preview). Press Ctrl+P (⌘+P) or open this ERP in a dedicated browser tab.',
              });
              cleanup();
            }
          }, 250);
        } else if (!afterPrintFired) {
          window.setTimeout(cleanup, 800);
        }
        return true;
      } catch (err) {
        cleanup();
        const detail = err instanceof Error && err.message ? ` (${err.message})` : '';
        onBlockedOrError?.({
          reason: 'error',
          message: `Unable to open print dialog${detail}. Press Ctrl+P (⌘+P) or open in a dedicated browser tab.`,
        });
        return false;
      }
    },
    []
  );

  return { printThermalReceipt, isPrinting };
}
