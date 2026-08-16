import React from 'react';
import { Play, Plus, Clock, Search, ShieldCheck, Loader2 } from 'lucide-react';
import { COLOR_BADGES, CheckProgress } from '../types';

interface AgentControlPanelProps {
  onRunAgent: () => void;
  onCancelCheck?: () => void;
  isRunning: boolean;
  isInitializing?: boolean;
  hasProducts?: boolean;
  checkProgress?: CheckProgress | null;
  onOpenAddModal: () => void;
  onOpenBackupModal: () => void;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  selectedColorBadge: string;
  onColorBadgeChange: (color: string) => void;
  scheduleInterval: string;
  onScheduleChange: (interval: string) => void;
  nextRunSeconds: number;
}

export const AgentControlPanel: React.FC<AgentControlPanelProps> = ({
  onRunAgent,
  onCancelCheck,
  isRunning,
  isInitializing = false,
  hasProducts = true,
  checkProgress,
  onOpenAddModal,
  onOpenBackupModal,
  searchQuery,
  onSearchChange,
  selectedColorBadge,
  onColorBadgeChange,
  scheduleInterval,
  onScheduleChange,
  nextRunSeconds,
}) => {
  const formatTime = (totalSecs: number) => {
    const hours = Math.floor(totalSecs / 3600);
    const mins = Math.floor((totalSecs % 3600) / 60);
    const secs = totalSecs % 60;
    if (hours > 0) {
      return `${hours}h ${mins}m ${secs}s`;
    }
    return `${mins > 0 ? `${mins}m ` : ''}${secs}s`;
  };

  const isButtonDisabled = isRunning || isInitializing || !hasProducts;

  return (
    <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 mb-6 shadow-sm">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        {/* Main Agent Trigger */}
        <div className="flex flex-wrap items-center gap-3">
          <button
            onClick={onRunAgent}
            disabled={isButtonDisabled}
            className="inline-flex items-center space-x-2 bg-emerald-600 hover:bg-emerald-500 text-white font-semibold px-5 py-2.5 rounded-xl shadow-sm hover:shadow transition-all cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed text-sm"
          >
            {isRunning || isInitializing ? (
              <Loader2 className="w-4 h-4 animate-spin text-white" />
            ) : (
              <Play className="w-4 h-4 fill-white" />
            )}
            <span>
              {isInitializing
                ? 'Initializing...'
                : isRunning
                ? checkProgress
                  ? `Checking (${checkProgress.current}/${checkProgress.total} - ${Math.round((Math.min(checkProgress.current, checkProgress.total) / (checkProgress.total || 1)) * 100)}%)`
                  : 'Starting price check...'
                : !hasProducts
                ? 'No products to check'
                : 'Run Price Check'}
            </span>
          </button>

          {isRunning && onCancelCheck && (
            <button
              onClick={onCancelCheck}
              className="inline-flex items-center space-x-1.5 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 font-medium px-3 py-2.5 rounded-xl transition-all cursor-pointer text-xs"
              title="Stop check in progress and reset status"
            >
              <span>Cancel Check</span>
            </button>
          )}

          <button
            onClick={onOpenAddModal}
            className="inline-flex items-center space-x-2 bg-slate-900 hover:bg-slate-800 text-white font-medium px-4 py-2.5 rounded-xl shadow-sm transition-all cursor-pointer text-sm"
          >
            <Plus className="w-4 h-4" />
            <span>Add Product Link</span>
          </button>

          <button
            onClick={onOpenBackupModal}
            className="inline-flex items-center space-x-2 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 font-medium px-3.5 py-2.5 rounded-xl transition-all cursor-pointer text-sm"
            title="Backup and restore products"
          >
            <ShieldCheck className="w-4 h-4 text-emerald-600" />
            <span>Backup & Restore</span>
          </button>

          {/* Schedule selector */}
          <div className="flex items-center space-x-2 bg-slate-50 border border-slate-200 px-3 py-1.5 rounded-xl text-xs text-slate-700">
            <Clock className="w-3.5 h-3.5 text-emerald-600" />
            <span className="font-medium text-slate-500">Schedule:</span>
            <select
              value={scheduleInterval}
              onChange={(e) => onScheduleChange(e.target.value)}
              className="bg-transparent font-semibold text-slate-800 focus:outline-none cursor-pointer"
            >
              <option value="3hr">Every 3 hours (Default)</option>
              <option value="1hr">Every 1 hour</option>
              <option value="6hr">Every 6 hours</option>
              <option value="12hr">Every 12 hours</option>
              <option value="24hr">Every 24 hours</option>
              <option value="15min">Every 15 minutes (Demo)</option>
              <option value="daily_noon_cet">Daily at 12:00 PM (CET)</option>
              <option value="manual">Manual run only</option>
            </select>
          </div>

          {scheduleInterval !== 'manual' && (
            <div className="text-xs text-slate-600 bg-emerald-50 border border-emerald-200/60 px-2.5 py-1.5 rounded-xl font-mono flex items-center space-x-1.5">
              <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
              <span>Next run in: <strong className="text-emerald-900">{formatTime(nextRunSeconds)}</strong></span>
            </div>
          )}
        </div>

        {/* Search & Color Filter */}
        <div className="flex items-center space-x-3 w-full lg:w-auto">
          <div className="relative flex-1 lg:w-64">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="Search products..."
              value={searchQuery}
              onChange={(e) => onSearchChange(e.target.value)}
              className="w-full bg-slate-50 border border-slate-200 rounded-xl pl-9 pr-3 py-2 text-xs text-slate-800 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
            />
          </div>

          <div className="relative">
            <select
              value={selectedColorBadge}
              onChange={(e) => onColorBadgeChange(e.target.value)}
              className="bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs text-slate-700 font-medium focus:outline-none focus:ring-2 focus:ring-emerald-500/20 cursor-pointer"
            >
              <option value="all">All colors</option>
              <option value="none">No tag</option>
              {COLOR_BADGES.map((badge) => (
                <option key={badge.id} value={badge.id}>
                  Tag: {badge.name}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>
    </div>
  );
};
