import React from 'react';

interface LoadingSkeletonProps {
  rows?: number;
}

export const TableSkeleton: React.FC<LoadingSkeletonProps> = ({ rows = 5 }) => {
  return (
    <div className="divide-y divide-slate-100 dark:divide-slate-800" aria-busy="true" aria-label="Loading records">
      {Array.from({ length: rows }).map((_, idx) => (
        <div key={idx} className="flex items-center gap-4 px-4 py-3.5 animate-pulse">
          <div className="h-4 w-24 bg-slate-100 dark:bg-[#101C3D] rounded" />
          <div className="h-4 w-40 bg-slate-100 dark:bg-[#101C3D] rounded flex-1" />
          <div className="h-4 w-28 bg-slate-100 dark:bg-[#101C3D] rounded hidden sm:block" />
          <div className="h-4 w-20 bg-slate-100 dark:bg-[#101C3D] rounded" />
          <div className="h-4 w-16 bg-slate-100 dark:bg-[#101C3D] rounded" />
        </div>
      ))}
    </div>
  );
};

export const KpiSkeletonGrid: React.FC = () => {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
      {Array.from({ length: 4 }).map((_, idx) => (
        <div
          key={idx}
          className="bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 rounded-lg p-5 animate-pulse"
        >
          <div className="h-3.5 w-28 bg-slate-100 dark:bg-[#101C3D] rounded" />
          <div className="mt-3 h-7 w-24 bg-slate-100 dark:bg-[#101C3D] rounded" />
          <div className="mt-2 h-3 w-36 bg-slate-100 dark:bg-[#101C3D] rounded" />
        </div>
      ))}
    </div>
  );
};
