/**
 * Achievement badges shown on the leaderboard sidebar.
 * Rules are pure functions of a rep's scoreboard snapshot so the same
 * definitions can be re-used by a backend cron later without drift.
 */
import {
  Flame,
  Crown,
  Pill,
  ClipboardCheck,
  Car,
  type LucideIcon,
} from "lucide-react";

export type BadgeType =
  | "hot_streak"
  | "top_rep"
  | "sample_king"
  | "dcr_master"
  | "road_warrior";

export interface BadgeDefinition {
  type: BadgeType;
  label: string;
  description: string;
  Icon: LucideIcon;
  tone: "success" | "warning" | "neutral";
  /** Pure check against a per-rep snapshot. */
  earned: (snap: LeaderboardSnapshot) => boolean;
}

export interface LeaderboardSnapshot {
  /** Visits in the current period. */
  periodVisits: number;
  /** Visits in the most-recent 7 consecutive working days. */
  weekStreakVisits: number;
  /** Approved DCR rate (0–1) for the period. */
  dcrApprovalRate: number;
  /** Samples distributed in the period. */
  periodSamples: number;
  /** Distinct cities visited in the period. */
  distinctCities: number;
  /** True if rep currently holds rank #1 for the metric. */
  isRankOne: boolean;
}

export const BADGES: BadgeDefinition[] = [
  {
    type: "hot_streak",
    label: "Hot Streak",
    description: "10+ visits in the last 7 working days",
    Icon: Flame,
    tone: "warning",
    earned: (s) => s.weekStreakVisits >= 10,
  },
  {
    type: "top_rep",
    label: "Top Rep",
    description: "Rank #1 on the active leaderboard",
    Icon: Crown,
    tone: "success",
    earned: (s) => s.isRankOne,
  },
  {
    type: "sample_king",
    label: "Sample King",
    description: "100+ samples distributed this period",
    Icon: Pill,
    tone: "neutral",
    earned: (s) => s.periodSamples >= 100,
  },
  {
    type: "dcr_master",
    label: "DCR Master",
    description: "≥95% DCR approval rate this period",
    Icon: ClipboardCheck,
    tone: "success",
    earned: (s) => s.dcrApprovalRate >= 0.95,
  },
  {
    type: "road_warrior",
    label: "Road Warrior",
    description: "Visited 5+ distinct cities this period",
    Icon: Car,
    tone: "neutral",
    earned: (s) => s.distinctCities >= 5,
  },
];

export function getBadgeDefinition(type: string): BadgeDefinition | undefined {
  return BADGES.find((b) => b.type === type);
}
