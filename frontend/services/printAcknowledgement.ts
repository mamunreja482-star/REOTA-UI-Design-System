export interface PrintFallbackReason {
  reason: 'unavailable' | 'error' | 'blocked';
  message: string;
}

export interface IsolatedA4PrintOptions {
  containerId: string;
  bodyClass: string;
  extraBodyClasses?: string[];
  assetTimeoutMs?: number;
  onBlockedOrError?: (info: PrintFallbackReason) => void;
  onAfterPrint?: () => void;
}

const wait = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });

const waitForNextPaint = (): Promise<void> =>
  new Promise((resolve) => {
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => resolve());
    });
  });

const waitForSingleImage = (img: HTMLImageElement, timeoutMs: number): Promise<void> => {
  const tryDecode = () => {
    if (typeof img.decode === 'function') {
      return img.decode().catch(() => undefined);
    }
    return Promise.resolve();
  };

  if (img.complete) {
    return tryDecode();
  }

  return new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      img.removeEventListener('load', onLoad);
      img.removeEventListener('error', onError);
      window.clearTimeout(timer);
      resolve();
    };
    const onLoad = () => {
      void tryDecode().finally(finish);
    };
    const onError = finish;
    const timer = window.setTimeout(finish, timeoutMs);

    img.addEventListener('load', onLoad, { once: true });
    img.addEventListener('error', onError, { once: true });
  });
};

export const waitForPrintAssetsReady = async (
  container: HTMLElement | null,
  timeoutMs = 4000
): Promise<void> => {
  if (!container || typeof window === 'undefined') return;

  const deadline = Date.now() + timeoutMs;

  // Wait for any PaymentQrBox data URL generation inside the print container.
  while (Date.now() < deadline) {
    const pendingQr = container.querySelector('[data-qr-box="true"][data-qr-state="loading"]');
    if (!pendingQr) break;
    await wait(60);
  }

  // Wait for all images (logo, stamp, signature, static/dynamic UPI QR) to load & decode.
  const remainingForImages = Math.max(400, deadline - Date.now());
  const images = Array.from(container.querySelectorAll('img'));
  if (images.length > 0) {
    await Promise.race([
      Promise.all(images.map((img) => waitForSingleImage(img, remainingForImages))),
      wait(remainingForImages),
    ]);
  }

  // Wait briefly for web fonts (e.g., Plus Jakarta Sans, JetBrains Mono, Noto Sans Bengali).
  if (document.fonts && typeof document.fonts.ready?.then === 'function') {
    const remainingForFonts = Math.max(250, deadline - Date.now());
    await Promise.race([document.fonts.ready.catch(() => undefined), wait(Math.min(800, remainingForFonts))]);
  }
};

export const triggerIsolatedA4Print = async ({
  containerId,
  bodyClass,
  extraBodyClasses = [],
  assetTimeoutMs = 4000,
  onBlockedOrError,
  onAfterPrint,
}: IsolatedA4PrintOptions): Promise<boolean> => {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return false;
  }

  if (typeof window.print !== 'function') {
    onBlockedOrError?.({
      reason: 'unavailable',
      message: 'Browser print is unavailable here. Open this page in a standard browser tab and press Ctrl+P.',
    });
    return false;
  }

  const container = document.getElementById(containerId);
  await waitForPrintAssetsReady(container, assetTimeoutMs);

  let cleaned = false;
  let beforePrintFired = false;
  let afterPrintFired = false;
  let safetyTimer: number | undefined;
  let blockedTimer: number | undefined;

  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    document.body.classList.remove(bodyClass, ...extraBodyClasses);
    window.removeEventListener('beforeprint', onBeforePrint);
    window.removeEventListener('afterprint', onAfterPrintEvent);
    if (safetyTimer !== undefined) window.clearTimeout(safetyTimer);
    if (blockedTimer !== undefined) window.clearTimeout(blockedTimer);
    onAfterPrint?.();
  };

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

  document.body.classList.add(bodyClass, ...extraBodyClasses);
  window.addEventListener('beforeprint', onBeforePrint);
  window.addEventListener('afterprint', onAfterPrintEvent);
  safetyTimer = window.setTimeout(cleanup, 60_000);

  // Give the browser two animation frames to apply the print-isolated body class & decoded images.
  await waitForNextPaint();

  try {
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
      // Allow a brief grace tick for browsers that fire afterprint asynchronously, then clean up.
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
};

export const HOIN58_PRINT_STYLE_ID = 'mun-hoin58-print-style';
export const HOIN58_PAGE_HEIGHT_MM = 120;
const MM_TO_PX_96DPI = 96 / 25.4;

/**
 * Builds the ephemeral thermal print stylesheet injected ONLY while printing
 * via triggerHoin58Print() and removed immediately afterward so A4 printing
 * stays completely unchanged.
 * Intentionally avoids position: fixed, max-height, and overflow: hidden.
 */
export const buildHoin58DynamicPrintCss = (allowMultipage = false): string => `
@media print {
  @page {
    size: 58mm 120mm;
    margin: 0mm !important;
    @bottom-left { content: none; }
    @bottom-right { content: none; }
  }
  html,
  body {
    width: 58mm !important;
    height: auto !important;
    margin: 0 !important;
    padding: 0 !important;
    background: #ffffff !important;
    color: #000000 !important;
    overflow: visible !important;
  }
  body > *:not(.thermal-print-root),
  .no-print,
  .mun-print-modal-backdrop,
  #print-acknowledgement,
  #print-csc-receipt,
  .mun-slip-viewer-print {
    display: none !important;
  }
  .thermal-print-root,
  #hoin-print-portal {
    display: block !important;
    position: static !important;
    width: 58mm !important;
    max-width: 58mm !important;
    margin: 0 !important;
    padding: 0 !important;
    background: #ffffff !important;
    color: #000000 !important;
    overflow: visible !important;
  }
  .thermal-print-root .hoin-receipt-stack {
    width: 48mm !important;
    max-width: 48mm !important;
    margin: 0 auto !important;
    padding: 0 !important;
    overflow: visible !important;
  }
  .thermal-print-root .print-thermal-58,
  .thermal-print-root .hoin-receipt {
    display: block !important;
    position: static !important;
    width: 48mm !important;
    max-width: 48mm !important;
    margin: 0 auto !important;
    padding: 2mm 2mm 1mm 2mm !important;
    box-sizing: border-box !important;
    background: #ffffff !important;
    color: #000000 !important;
    box-shadow: none !important;
    font-family: "Courier New", Courier, monospace !important;
    font-size: 9.5px !important;
    font-weight: 700 !important;
    line-height: 1.2 !important;
    overflow: visible !important;
    ${allowMultipage ? 'break-inside: auto !important; page-break-inside: auto !important;' : 'break-inside: avoid !important; page-break-inside: avoid !important;'}
    -webkit-print-color-adjust: exact !important;
    print-color-adjust: exact !important;
  }
  .thermal-print-root .hoin-receipt.hoin-tight {
    padding: 1mm 1.5mm !important;
    font-size: 8px !important;
    line-height: 1.12 !important;
  }
  .thermal-print-root .print-thermal-58 hr,
  .thermal-print-root .thermal-divider {
    border: none !important;
    border-top: 1px dashed #000000 !important;
    margin: 2px 0 !important;
  }
  .thermal-print-root .hoin-tight .thermal-divider,
  .thermal-print-root .hoin-tight hr {
    margin: 1px 0 !important;
  }
  .thermal-print-root .hoin-receipt * {
    color: #000000 !important;
    background: transparent !important;
    box-sizing: border-box !important;
    -webkit-print-color-adjust: exact !important;
    print-color-adjust: exact !important;
  }
}
`;

const removeHoin58DynamicStyle = (): void => {
  if (typeof document === 'undefined') return;
  const el = document.getElementById(HOIN58_PRINT_STYLE_ID);
  if (el && el.parentNode) el.parentNode.removeChild(el);
};

const injectHoin58DynamicStyle = (allowMultipage = false): HTMLStyleElement => {
  removeHoin58DynamicStyle();
  const style = document.createElement('style');
  style.id = HOIN58_PRINT_STYLE_ID;
  style.setAttribute('data-hoin58-dynamic', 'true');
  style.textContent = buildHoin58DynamicPrintCss(allowMultipage);
  document.head.appendChild(style);
  return style;
};

const confirmThermalOverflowWithUser = (estimatedMm: number): Promise<boolean> => {
  if (typeof document === 'undefined') return Promise.resolve(true);
  const existing = document.getElementById('hoin-print-overflow-warning');
  if (existing && existing.parentNode) existing.parentNode.removeChild(existing);

  return new Promise<boolean>((resolve) => {
    const overlay = document.createElement('div');
    overlay.id = 'hoin-print-overflow-warning';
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
    msg.textContent = `Even after tightening spacing, this receipt is about ${Math.ceil(estimatedMm)}mm tall (limit: ${HOIN58_PAGE_HEIGHT_MM}mm). Print across 2 pages so no services, totals, or balance due are cut off?`;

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

export interface Hoin58PrintOptions
  extends Omit<IsolatedA4PrintOptions, 'containerId' | 'bodyClass' | 'extraBodyClasses'> {
  onOverflowWarning?: (estimatedMm: number) => void;
}

/**
 * Triggers isolated HOIN POS 58 (58mm x 120mm) monochrome thermal receipt output:
 * 1. Waits for the logo and QR code to load & decode before printing.
 * 2. Tightens vertical spacing first to fit on a single 58mm x 120mm page.
 * 3. If it still exceeds 120mm, warns the user before printing and allows a second page.
 * 4. Injects @page + html/body print CSS ONLY during printing and removes it afterward.
 */
export const triggerHoin58Print = async (options: Hoin58PrintOptions = {}): Promise<boolean> => {
  const { assetTimeoutMs = 4000, onBlockedOrError, onAfterPrint, onOverflowWarning } = options;
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return false;
  }

  if (typeof window.print !== 'function') {
    onBlockedOrError?.({
      reason: 'unavailable',
      message: 'Browser print is unavailable here. Open this page in a standard browser tab and press Ctrl+P.',
    });
    return false;
  }

  const portal =
    (document.querySelector('.thermal-print-root') as HTMLElement | null) ||
    document.getElementById('hoin-print-portal');
  if (!portal) {
    onBlockedOrError?.({
      reason: 'unavailable',
      message: 'Thermal receipt content is not ready yet. Please try again.',
    });
    return false;
  }

  // Wait for both logo and QR image decoding before measuring height and calling window.print().
  await waitForPrintAssetsReady(portal, assetTimeoutMs);

  let allowMultipage = false;
  const receiptEl = portal.querySelector('.print-thermal-58, .hoin-receipt') as HTMLElement | null;
  const prevPortalDisplay = portal.style.display;
  portal.style.display = 'block';
  await waitForNextPaint();

  let addedTightClass = false;
  if (receiptEl) {
    const limitPx = HOIN58_PAGE_HEIGHT_MM * MM_TO_PX_96DPI;
    if (receiptEl.scrollHeight > limitPx && !receiptEl.classList.contains('hoin-tight')) {
      receiptEl.classList.add('hoin-tight');
      addedTightClass = true;
      await waitForNextPaint();
    }
    const finalHeightPx = receiptEl.scrollHeight;
    if (finalHeightPx > limitPx) {
      const estimatedMm = finalHeightPx / MM_TO_PX_96DPI;
      onOverflowWarning?.(estimatedMm);
      const proceed = await confirmThermalOverflowWithUser(estimatedMm);
      if (!proceed) {
        if (addedTightClass) receiptEl.classList.remove('hoin-tight');
        portal.style.display = prevPortalDisplay;
        onAfterPrint?.();
        return false;
      }
      allowMultipage = true;
    }
  }
  portal.style.display = prevPortalDisplay;

  injectHoin58DynamicStyle(allowMultipage);

  return triggerIsolatedA4Print({
    containerId: portal.id || 'hoin-print-portal',
    bodyClass: 'mun-printing-hoin58',
    extraBodyClasses: allowMultipage ? ['mun-hoin58-multipage'] : [],
    assetTimeoutMs,
    onBlockedOrError,
    onAfterPrint: () => {
      removeHoin58DynamicStyle();
      if (addedTightClass && receiptEl) receiptEl.classList.remove('hoin-tight');
      onAfterPrint?.();
    },
  });
};
