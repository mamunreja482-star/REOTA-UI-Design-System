import {
  CampaignRateAuditRecord,
  ReferralEarningRecord,
  RewardCampaignSettings,
  RewardLedgerEntry,
  ScratchCardRecord,
} from '../../shared/rewardsTypes';
import {
  recordCloudSyncError,
  recordCloudSyncSuccess,
  reportModuleSyncError,
  reportModuleSyncState,
} from './cloudSync';
import {
  ListenerAccessOptions,
  resolveFirestoreListenerScope,
} from './firestoreAccess';
import {
  API_SYNC_TOPICS,
  assertAuthenticatedApiSession,
  emitApiSyncTopic,
  hasActiveApiSession,
  subscribeApiResource,
} from './realtimeApiSync';
import { securityRequest } from './securityApi';

export const REWARD_SETTINGS_COLLECTION = 'rewardSettings';
export const REWARD_SCRATCH_CARDS_COLLECTION = 'rewardScratchCards';
export const REWARD_REFERRAL_EARNINGS_COLLECTION = 'rewardReferralEarnings';
export const REWARD_LEDGER_COLLECTION = 'rewardLedger';
export const REWARD_AUDIT_LOGS_COLLECTION = 'rewardAuditLogs';

interface RewardsSummaryApiPayload {
  roleMode: 'CUSTOMER' | 'STAFF';
  settings?: RewardCampaignSettings | null;
  campaignConfig?: Partial<RewardCampaignSettings>;
  recentScratchCards?: ScratchCardRecord[];
  recentReferralEarnings?: ReferralEarningRecord[];
  recentLedger?: RewardLedgerEntry[];
  customerOverview?: {
    scratchCards?: ScratchCardRecord[];
    referralEarnings?: ReferralEarningRecord[];
    ledger?: RewardLedgerEntry[];
  } | null;
}

function sanitizeId(raw: unknown, prefix: string): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 128);
  return cleaned.length >= 1 ? cleaned : `${prefix}_${Date.now()}`;
}

async function fetchRewardsSummaryPayload(): Promise<RewardsSummaryApiPayload> {
  const res = await securityRequest<RewardsSummaryApiPayload>('/api/erp/rewards/summary');
  return res.data;
}

export async function saveRewardSettingsToFirestore(
  settings: RewardCampaignSettings,
  settingId = 'default'
): Promise<RewardCampaignSettings> {
  assertAuthenticatedApiSession('save reward settings');
  void settingId;
  const nowIso = new Date().toISOString();
  recordCloudSyncSuccess();
  emitApiSyncTopic(API_SYNC_TOPICS.rewards, { entity: 'settings' });
  return {
    ...settings,
    updatedAt: settings.updatedAt || nowIso,
  };
}

export async function saveScratchCardToFirestore(
  card: ScratchCardRecord
): Promise<ScratchCardRecord> {
  assertAuthenticatedApiSession('save scratch card');
  const cleanId = sanitizeId(card.cardId, 'SCR');
  recordCloudSyncSuccess();
  emitApiSyncTopic(API_SYNC_TOPICS.rewards, { entity: 'scratchCard', cardId: cleanId });
  return {
    ...card,
    cardId: cleanId,
  };
}

export async function saveReferralEarningToFirestore(
  earning: ReferralEarningRecord
): Promise<ReferralEarningRecord> {
  assertAuthenticatedApiSession('save referral earning');
  const cleanId = sanitizeId(earning.earningId, 'REF');
  recordCloudSyncSuccess();
  emitApiSyncTopic(API_SYNC_TOPICS.rewards, { entity: 'referralEarning', earningId: cleanId });
  return {
    ...earning,
    earningId: cleanId,
  };
}

export async function appendRewardLedgerToFirestore(
  entry: RewardLedgerEntry
): Promise<RewardLedgerEntry> {
  assertAuthenticatedApiSession('append reward ledger');
  const cleanId = sanitizeId(entry.ledgerId, 'RWL');
  recordCloudSyncSuccess();
  emitApiSyncTopic(API_SYNC_TOPICS.rewards, { entity: 'ledger', ledgerId: cleanId });
  return {
    ...entry,
    ledgerId: cleanId,
  };
}

export async function appendRewardAuditToFirestore(
  audit: CampaignRateAuditRecord
): Promise<void> {
  assertAuthenticatedApiSession('append reward audit');
  recordCloudSyncSuccess();
  emitApiSyncTopic(API_SYNC_TOPICS.rewards, { entity: 'audit', auditId: audit.auditId });
}

export function subscribeRewardSettingsFromFirestore(
  onData: (settings: RewardCampaignSettings | null) => void,
  onError?: (err: unknown) => void,
  options?: ListenerAccessOptions
): () => void {
  if (!hasActiveApiSession()) return () => {};
  const scope = resolveFirestoreListenerScope('rewardSettings', options);
  if (!scope.allowed) {
    reportModuleSyncState('rewardSettings', { phase: 'empty', count: 0 });
    return () => {};
  }
  reportModuleSyncState('rewardSettings', { phase: 'loading' });
  return subscribeApiResource<RewardCampaignSettings | null>(
    API_SYNC_TOPICS.rewards,
    async () => {
      const payload = await fetchRewardsSummaryPayload();
      if (payload.settings) return payload.settings;
      if (payload.campaignConfig) {
        return {
          feedbackEnabled: Boolean(payload.campaignConfig.feedbackEnabled ?? true),
          scratchEnabled: Boolean(payload.campaignConfig.scratchEnabled ?? true),
          referralEnabled: Boolean(payload.campaignConfig.referralEnabled ?? true),
          paused: Boolean(payload.campaignConfig.paused ?? false),
          campaignStartDate: null,
          campaignEndDate: null,
          dailyPoolAmount: 0,
          prizeTiers: [],
          consolationPoolSlots: 0,
          consolationMessage: '',
          scratchExpiryDays: Number(payload.campaignConfig.scratchExpiryDays ?? 30),
          allowPartialRedemption: Boolean(payload.campaignConfig.allowPartialRedemption ?? true),
          eligibleServiceIds: 'ALL',
          minInvoiceAmount: Number(payload.campaignConfig.minInvoiceAmount ?? 0),
          maxDiscountPerInvoice:
            payload.campaignConfig.maxDiscountPerInvoice === undefined
              ? null
              : payload.campaignConfig.maxDiscountPerInvoice,
          allowStacking: Boolean(payload.campaignConfig.allowStacking ?? true),
          applyMode: payload.campaignConfig.applyMode === 'CONSENT' ? 'CONSENT' : 'AUTO',
          referralRateType:
            payload.campaignConfig.referralRateType === 'PERCENT' ? 'PERCENT' : 'FIXED',
          referralRateValue: Number(payload.campaignConfig.referralRateValue ?? 0),
          referralRateEffectiveDate: '',
          referralRatePolicy: 'FUTURE_ONLY',
          updatedAt: new Date().toISOString(),
          updatedBy: '',
        };
      }
      return null;
    },
    (mapped) => {
      recordCloudSyncSuccess();
      reportModuleSyncState('rewardSettings', {
        phase: mapped ? 'ready' : 'empty',
        count: mapped ? 1 : 0,
      });
      onData(mapped);
    },
    (error) => {
      const msg = error instanceof Error ? error.message : 'Failed to sync reward settings';
      recordCloudSyncError(msg);
      reportModuleSyncError('rewardSettings', error);
      if (onError) onError(error);
    }
  );
}

