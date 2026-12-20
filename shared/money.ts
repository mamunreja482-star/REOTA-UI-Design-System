export function toPaiseInt(rupees: number): number {
  const n = Number(rupees);
  if (!Number.isFinite(n)) return 0;
  // Sign-aware rounding avoids asymmetric drift on negative signed amounts (e.g. -1.005).
  const sign = n < 0 ? -1 : 1;
  return sign * Math.round((Math.abs(n) + Number.EPSILON) * 100);
}

export function fromPaiseInt(paisa: number): number {
  if (!Number.isFinite(paisa)) return 0;
  return Math.round(paisa) / 100;
}

export function readPaisaField(paisaValue: unknown, rupeeFallback: unknown): number {
  if (typeof paisaValue === 'number' && Number.isSafeInteger(paisaValue)) {
    return paisaValue;
  }
  return toPaiseInt(Number(rupeeFallback ?? 0));
}

export function toBpsInt(percent: number): number {
  const n = Number(percent);
  if (!Number.isFinite(n)) return 0;
  const sign = n < 0 ? -1 : 1;
  return sign * Math.round((Math.abs(n) + Number.EPSILON) * 100);
}

export function validateProbabilityTotalBps(
  tierPercentages: Array<number | undefined | null>,
  consolationPercent?: number | null
): { valid: boolean; totalBps: number; totalPercent: number } {
  let totalBps = 0;
  for (const pct of tierPercentages) {
    if (pct === undefined || pct === null) continue;
    const n = Number(pct);
    if (!Number.isFinite(n) || n < 0) {
      return { valid: false, totalBps: -1, totalPercent: Number.NaN };
    }
    totalBps += toBpsInt(n);
  }
  if (consolationPercent !== undefined && consolationPercent !== null) {
    const c = Number(consolationPercent);
    if (!Number.isFinite(c) || c < 0) {
      return { valid: false, totalBps: -1, totalPercent: Number.NaN };
    }
    totalBps += toBpsInt(c);
  }
  return {
    valid: totalBps === 10000,
    totalBps,
    totalPercent: Math.round(totalBps) / 100,
  };
}
