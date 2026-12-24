interface StatsStreak {
  current: number;
  longest: number;
  lastActiveDate: string | null;
  lastCleanupDate: string | null;
  milestones: number[];
}

export interface StatsData {
  totalBlocks: number;
  siteBlocks: Record<string, number>;
  dailyLog: Record<string, Record<string, number> & { _total: number }>;
  monthlyLog: Record<string, Record<string, number>>;
  streak: StatsStreak;
}

export const MILESTONE_THRESHOLDS: readonly number[];

export function recordBlock(websiteName: string): Promise<{
  newBlockedTimes: number;
  streak: StatsStreak;
}>;

export function getStats(): Promise<StatsData>;

export function getStatsForOverlay(
  totalBlockedTimes: number,
  streak: StatsStreak
): { streak: number; timeSaved: string };

export function migrateStats(): Promise<void>;
