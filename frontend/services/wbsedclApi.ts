import { apiRequest } from './apiClient';

interface ApiResponseEnvelope<T> {
  success: boolean;
  message?: string;
  data: T;
  meta?: { timestamp: string };
}
import {
  WBSEDCL_RECEIPT_CHARGE_DEFAULT,
  computeWbsedclPricing,
  createDefaultWbsedclSlabConfig,
  normalizeWbsedclConfig,
  type WbsedclChargeSlab,
  type WbsedclFormFieldSchema,
  type WbsedclOverflowRule,
  type WbsedclSlabConfig,
  type WbsedclSlabConfigVersion,
} from '../../shared/wbsedclConfig';

export type WbsedclChargeSlabItem = WbsedclChargeSlab;

export interface WbsedclConfigPayload {
  serviceId: string;
  serviceName: string;
  formVersion: number;
  formSchema: WbsedclFormFieldSchema[];
  config: Omit<WbsedclSlabConfig, 'history'>;
  history: WbsedclSlabConfigVersion[];
}

export interface WbsedclTransactionItem {
  transactionId: string;
  receiptNo: string;
  applicationNo?: string;
  customerId: string;
  consumerId?: string;
  installationNo?: string;
  billDate?: string;
  installmentId: string;
  billAmount: number;
  serviceCharge: number;
  receiptCharge: number;
  amount: number;
  slabId: string;
  slabVersion: number;
  slabConfigVersion?: number;
  effectiveDate?: string;
  overflowApplied?: boolean;
  overflowSteps?: number;
  overflowAmount?: number;
  paymentMethod: string;
  verificationStatus: string;
  serviceId: string;
  serviceName: string;
  customerName: string;
  recordedBy: string;
  createdAt: string;
  idempotencyKey?: string;
}

export type WbsedclPaymentMethod = 'Cash' | 'UPI' | 'Card' | 'Bank Transfer';

export const WBSEDCL_RECEIPT_CHARGE = WBSEDCL_RECEIPT_CHARGE_DEFAULT;

const WBSEDCL_CONFIG_CACHE_KEY = 'mun_wbsedcl_config_cache_v1';

export function saveCachedWbsedclConfig(config: WbsedclSlabConfig): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(WBSEDCL_CONFIG_CACHE_KEY, JSON.stringify(config));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadCachedWbsedclConfig(): WbsedclSlabConfig | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(WBSEDCL_CONFIG_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return normalizeWbsedclConfig(parsed);
  } catch {
    return null;
  }
}

export function estimateWbsedclFeeBreakdown(
  slabs: WbsedclChargeSlabItem[],
  rawBillAmount: number,
  options?: {
    overflowRule?: Partial<WbsedclOverflowRule>;
    receiptCharge?: number;
    currentVersion?: number;
    effectiveDate?: string;
  }
): {
  billAmount: number;
  serviceCharge: number;
  receiptCharge: number;
  netPayable: number;
  totalAmount: number;
  slabId: string;
  slabVersion: number;
  slabConfigVersion: number;
  effectiveDate: string;
  overflowApplied: boolean;
  overflowSteps: number;
  overflowAmount: number;
  overflowRule: WbsedclOverflowRule;
} {
  const defaults = createDefaultWbsedclSlabConfig();
  return computeWbsedclPricing(
    {
      slabs: slabs.length > 0 ? slabs : defaults.slabs,
      overflowRule: {
        ...defaults.overflowRule,
        ...(options?.overflowRule ?? {}),
      },
      receiptCharge: options?.receiptCharge ?? defaults.receiptCharge,
      currentVersion: options?.currentVersion ?? defaults.currentVersion,
      effectiveDate: options?.effectiveDate ?? defaults.effectiveDate,
    },
    rawBillAmount
  );
}

export const wbsedclApi = {
  async getConfig(): Promise<ApiResponseEnvelope<WbsedclConfigPayload>> {
    const res = await apiRequest<WbsedclConfigPayload>('/api/wbsedcl/config');
    if (res?.data?.config) {
      saveCachedWbsedclConfig({
        ...res.data.config,
        history: res.data.history || [],
      });
    }
    return res;
  },

  async updateConfig(payload: {
    slabs: WbsedclChargeSlabItem[];
    overflowRule?: Partial<WbsedclOverflowRule>;
    receiptCharge?: number;
    effectiveDate?: string;
    reason?: string;
  }): Promise<ApiResponseEnvelope<WbsedclConfigPayload>> {
    const res = await apiRequest<WbsedclConfigPayload>('/api/wbsedcl/config', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
    if (res?.data?.config) {
      saveCachedWbsedclConfig({
        ...res.data.config,
        history: res.data.history || [],
      });
    }
    return res;
  },

  getSlabs(): Promise<ApiResponseEnvelope<WbsedclChargeSlabItem[]>> {
    return apiRequest<WbsedclChargeSlabItem[]>('/api/wbsedcl/slabs');
  },

  createSlab(payload: {
    fromAmount: number;
    toAmount: number;
    charge: number;
    effectiveDate?: string;
    reason?: string;
  }): Promise<ApiResponseEnvelope<WbsedclChargeSlabItem>> {
    return apiRequest<WbsedclChargeSlabItem>('/api/wbsedcl/slabs', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updateSlab(
    slabId: string,
    payload: {
      fromAmount?: number;
      toAmount?: number;
      charge?: number;
      status?: 'active' | 'inactive';
      effectiveDate?: string;
      reason?: string;
    }
  ): Promise<ApiResponseEnvelope<WbsedclChargeSlabItem>> {
    return apiRequest<WbsedclChargeSlabItem>(
      `/api/wbsedcl/slabs/${encodeURIComponent(slabId)}`,
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      }
    );
  },

  disableSlab(slabId: string): Promise<ApiResponseEnvelope<WbsedclChargeSlabItem>> {
    return apiRequest<WbsedclChargeSlabItem>(
      `/api/wbsedcl/slabs/${encodeURIComponent(slabId)}/disable`,
      {
        method: 'PATCH',
      }
    );
  },

  payBill(payload: {
    customerId: string;
    consumerId?: string;
    installationNo?: string;
    billDate?: string;
    installmentId: string;
    billAmount: number;
    paymentMethod: WbsedclPaymentMethod;
    idempotencyKey?: string;
  }): Promise<ApiResponseEnvelope<WbsedclTransactionItem>> {
    return apiRequest<WbsedclTransactionItem>('/api/wbsedcl/pay', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
};
