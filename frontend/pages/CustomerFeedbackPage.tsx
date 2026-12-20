import React from 'react';
import { Building2 } from 'lucide-react';
import { UserProfile } from '../modules/types';
import { RewardsWorkspacePanels } from './rewards/RewardsWorkspacePanels';

interface CustomerFeedbackPageProps {
  currentUser: UserProfile;
  onShowToast: (type: 'success' | 'error' | 'info', title: string, description?: string) => void;
}

export const CustomerFeedbackPage: React.FC<CustomerFeedbackPageProps> = ({
  currentUser,
  onShowToast,
}) => {
  return (
    <div className="space-y-6 max-w-6xl mx-auto pb-12">
      {/* Header Branding Banner */}
      <div className="bg-[#0B1630] text-white rounded-xl p-6 sm:p-8 shadow-xl flex flex-col md:flex-row items-center justify-between gap-6">
        <div>
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-blue-600/30 border border-blue-400/30 text-blue-300 text-xs font-semibold mb-3">
            <Building2 className="h-3.5 w-3.5" /> MUN COMPUTER · Feedback &amp; Rewards
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight">Feedback &amp; Rewards</h1>
          <p className="text-xs sm:text-sm text-neutral-300 mt-1 max-w-xl">
            Immutable reward ledger history showing append-only credit, redemption, reversal, adjustment, and expiry entries.
          </p>
          <div className="mt-3 text-xs font-mono text-[#D9BC7C]">
            One Place, Every Digital Solution.
          </div>
        </div>
      </div>

      {/* Main Content Area: Immutable Reward Ledger History */}
      <RewardsWorkspacePanels
        activeTab="transactions"
        currentUser={currentUser}
        onShowToast={onShowToast}
      />
    </div>
  );
};
