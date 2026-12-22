import React from 'react';
import { Clock, Layers, Plus, Trash2, User, Users } from 'lucide-react';
import {
  FAMILY_RELATION_OPTIONS,
  FamilyBookingMode,
  FamilyBookingPlan,
  FamilyMemberInput,
  MAX_FAMILY_MEMBERS,
  ServiceCatalogLike,
} from '../../../shared/slotBookingEngine';

interface FamilyMemberSlotPanelProps {
  familyMode: FamilyBookingMode;
  onChangeMode: (mode: FamilyBookingMode) => void;
  members: FamilyMemberInput[];
  onChangeMembers: (members: FamilyMemberInput[]) => void;
  primaryApplicantName?: string;
  primaryMobile?: string;
  primaryServiceIds: string[];
  availableServices: ServiceCatalogLike[];
  plan: FamilyBookingPlan;
  compact?: boolean;
}

export const FamilyMemberSlotPanel: React.FC<FamilyMemberSlotPanelProps> = ({
  familyMode,
  onChangeMode,
  members,
  onChangeMembers,
  primaryApplicantName,
  primaryMobile,
  primaryServiceIds,
  availableServices,
  plan,
  compact = false,
}) => {
  const handleToggleMode = (nextMode: FamilyBookingMode) => {
    onChangeMode(nextMode);
    if (nextMode === 'SELF_ONLY') {
      onChangeMembers([
        {
          memberIndex: 1,
          name: members[0]?.name || primaryApplicantName || '',
          relation: 'Self',
          mobile: members[0]?.mobile || primaryMobile || '',
          serviceIds: members[0]?.serviceIds,
        },
      ]);
      return;
    }
    if (members.length < 2) {
      onChangeMembers([
        {
          memberIndex: 1,
          name: members[0]?.name || primaryApplicantName || '',
          relation: 'Self',
          mobile: members[0]?.mobile || primaryMobile || '',
          serviceIds: members[0]?.serviceIds,
        },
        {
          memberIndex: 2,
          name: '',
          relation: 'Spouse',
          mobile: '',
        },
      ]);
    }
  };

  const handleAddMember = () => {
    if (members.length >= MAX_FAMILY_MEMBERS) return;
    onChangeMembers([
      ...members,
      {
        memberIndex: members.length + 1,
        name: '',
        relation: 'Son',
        mobile: '',
      },
    ]);
  };

  const handleRemoveMember = (idx: number) => {
    if (idx === 0 || members.length <= 2) {
      if (members.length <= 2) {
        onChangeMode('SELF_ONLY');
        onChangeMembers([
          {
            memberIndex: 1,
            name: members[0]?.name || primaryApplicantName || '',
            relation: 'Self',
            mobile: members[0]?.mobile || primaryMobile || '',
            serviceIds: members[0]?.serviceIds,
          },
        ]);
      }
      return;
    }
    const next = members
      .filter((_, i) => i !== idx)
      .map((m, i) => ({ ...m, memberIndex: i + 1 }));
    onChangeMembers(next);
  };

  const handleUpdateMember = (
    idx: number,
    patch: Partial<FamilyMemberInput>
  ) => {
    const next = members.map((m, i) => (i === idx ? { ...m, ...patch } : m));
    onChangeMembers(next);
  };

  return (
    <div
      className={`rounded-xl border border-slate-200 bg-white ${compact ? 'p-3 space-y-3' : 'p-4 space-y-4'}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h4 className="text-xs sm:text-sm font-bold text-[#0A2E8A] flex items-center gap-1.5">
            <Users className="w-4 h-4 text-[#2563EB]" />
            Applicants &amp; Family Multi-Slot Booking
          </h4>
          <p className="text-[11px] text-slate-600">
            Selected service(s) are default-copied to every member. Each member reserves 1 consecutive sub-slot.
          </p>
        </div>

        <div className="inline-flex rounded-xl border border-slate-200 bg-slate-50 p-0.5 text-[11px] font-semibold">
          <button
            type="button"
            onClick={() => handleToggleMode('SELF_ONLY')}
            className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 transition-colors ${
              familyMode === 'SELF_ONLY'
                ? 'bg-[#0A2E8A] text-white shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <User className="w-3.5 h-3.5" />
            Apply for Self Only
          </button>
          <button
            type="button"
            onClick={() => handleToggleMode('FAMILY')}
            className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 transition-colors ${
              familyMode === 'FAMILY'
                ? 'bg-[#0A2E8A] text-white shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Users className="w-3.5 h-3.5" />
            Include Family Members
          </button>
        </div>
      </div>

      {/* Member Rows */}
      {familyMode === 'FAMILY' && (
        <div className="space-y-2">
          {members.map((member, idx) => {
            const memberPlan = plan.members[idx];
            const usingOverride = Boolean(member.serviceIds && member.serviceIds.length > 0);
            const activeIds = usingOverride ? member.serviceIds! : primaryServiceIds;

            return (
              <div
                key={`member-${idx + 1}`}
                className="rounded-lg border border-slate-200 bg-slate-50/70 p-2.5 space-y-2"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-bold text-slate-800 font-mono">
                    #M{idx + 1} {idx === 0 ? '· Primary Applicant' : `· Family Member ${idx + 1}`}
                  </span>
                  <div className="flex items-center gap-2 text-[10px] font-mono text-slate-600">
                    {memberPlan ? (
                      <>
                        <span>{memberPlan.tasksCount} task(s)</span>
                        <span>•</span>
                        <span className="font-semibold text-[#0A2E8A]">
                          {memberPlan.durationMinutes} min
                        </span>
                      </>
                    ) : null}
                    {idx > 0 && (
                      <button
                        type="button"
                        onClick={() => handleRemoveMember(idx)}
                        className="p-1 rounded text-rose-600 hover:bg-rose-50"
                        title="Remove member"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                  <div className="sm:col-span-5">
                    <input
                      type="text"
                      value={idx === 0 ? member.name || primaryApplicantName || '' : member.name}
                      onChange={(e) => handleUpdateMember(idx, { name: e.target.value })}
                      placeholder={idx === 0 ? 'Primary applicant name' : 'Member full name'}
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs focus:border-[#2563EB] focus:outline-none"
                    />
                  </div>
                  <div className="sm:col-span-3">
                    <select
                      value={idx === 0 ? 'Self' : member.relation}
                      disabled={idx === 0}
                      onChange={(e) => handleUpdateMember(idx, { relation: e.target.value })}
                      className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs focus:border-[#2563EB] focus:outline-none disabled:bg-slate-100"
                    >
                      {FAMILY_RELATION_OPTIONS.map((rel) => (
                        <option key={rel} value={rel}>
                          {rel}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="sm:col-span-4">
                    <input
                      type="tel"
                      value={idx === 0 ? member.mobile || primaryMobile || '' : member.mobile || ''}
                      onChange={(e) =>
                        handleUpdateMember(idx, {
                          mobile: e.target.value.replace(/\D/g, '').slice(0, 10),
                        })
                      }
                      placeholder="Optional 10-digit mobile"
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-mono focus:border-[#2563EB] focus:outline-none"
                    />
                  </div>
                </div>

                {/* Optional Per-Member Service Override */}
                <div className="flex flex-wrap items-center gap-2 pt-0.5 text-[11px]">
                  <span className="text-slate-500">Service:</span>
                  <select
                    value={usingOverride ? activeIds[0] || '' : '__DEFAULT__'}
                    onChange={(e) => {
                      const val = e.target.value;
                      if (val === '__DEFAULT__') {
                        handleUpdateMember(idx, { serviceIds: undefined });
                      } else {
                        handleUpdateMember(idx, { serviceIds: [val] });
                      }
                    }}
                    className="rounded-md border border-slate-300 bg-white px-2 py-1 text-[11px] focus:border-[#2563EB] focus:outline-none max-w-[260px]"
                  >
                    <option value="__DEFAULT__">
                      Same as Primary ({primaryServiceIds.length} service{primaryServiceIds.length === 1 ? '' : 's'})
                    </option>
                    {availableServices.map((svc) => (
                      <option key={svc.serviceId} value={svc.serviceId}>
                        Override: {svc.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            );
          })}

          {members.length < MAX_FAMILY_MEMBERS && (
            <button
              type="button"
              onClick={handleAddMember}
              className="inline-flex items-center gap-1.5 rounded-lg border border-dashed border-[#2563EB]/60 bg-blue-50/50 px-3 py-1.5 text-xs font-semibold text-[#0A2E8A] hover:bg-blue-50 transition-colors"
            >
              <Plus className="w-3.5 h-3.5" />
              Add Family Member
            </button>
          )}
        </div>
      )}

      {/* Live Auto-Calculated Totals */}
      <div className="grid grid-cols-3 gap-2">
        <div className="rounded-lg border border-blue-200 bg-blue-50/60 px-2.5 py-2 text-center">
          <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-600 flex items-center justify-center gap-1">
            <Users className="w-3 h-3 text-[#2563EB]" />
            Required Slots
          </div>
          <div className="text-sm font-bold font-mono text-[#0A2E8A] mt-0.5">
            {plan.requiredSlots}
          </div>
          <div className="text-[10px] text-slate-600">
            Linked Sub-Slot{plan.requiredSlots === 1 ? '' : 's'}
          </div>
        </div>

        <div className="rounded-lg border border-indigo-200 bg-indigo-50/60 px-2.5 py-2 text-center">
          <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-600 flex items-center justify-center gap-1">
            <Layers className="w-3 h-3 text-indigo-600" />
            Total Tasks
          </div>
          <div className="text-sm font-bold font-mono text-indigo-900 mt-0.5">
            {plan.totalSubServiceTasks}
          </div>
          <div className="text-[10px] text-slate-600">
            Sub-Service Task{plan.totalSubServiceTasks === 1 ? '' : 's'}
          </div>
        </div>

        <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 px-2.5 py-2 text-center">
          <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-600 flex items-center justify-center gap-1">
            <Clock className="w-3 h-3 text-emerald-700" />
            Total Duration
          </div>
          <div className="text-sm font-bold font-mono text-emerald-900 mt-0.5">
            {plan.totalDurationMinutes} min
          </div>
          <div className="text-[10px] text-slate-600">
            Live from Config
          </div>
        </div>
      </div>
    </div>
  );
};
