import type { Counting } from "@/lib/independent/types";

/** Oldest first. The label says what changed, since readers never see version numbers. */
export const PLAYER_VERSIONS = [
  { id: "independent-v1", label: "First model" }, { id: "independent-v2.2", label: "Game context" }, { id: "independent-v2.3", label: "Week 15 revision" },
  { id: "independent-v2.4", label: "Missing teammates" }, { id: "independent-v3", label: "Team strength" }, { id: "independent-v3.1", label: "Starting quarterbacks" },
  { id: "independent-v3.2", label: "Quarterback pace" },
] as const;
export type VersionCell = { stat: Counting; n: number; games: number; miss: [older: number, newer: number]; change: [value: number, lo: number, hi: number] };
export type VersionPair = { newer: string; older: string; weeks: number[]; stats: VersionCell[] };
export type VersionRecord = { pairs: VersionPair[]; waiting: { week: number; versions: string[]; forecasts: number } | null };
