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

/**
 * Triggers isolated HOIN POS 58 (58mm x 100mm max per page / 48mm printable width)
 * monochrome thermal receipt output via #hoin-print-portal.
 */
export const triggerHoin58Print = (
  options: Omit<IsolatedA4PrintOptions, 'containerId' | 'bodyClass' | 'extraBodyClasses'> = {}
): Promise<boolean> =>
  triggerIsolatedA4Print({
    ...options,
    containerId: 'hoin-print-portal',
    bodyClass: 'mun-printing-hoin58',
  });
