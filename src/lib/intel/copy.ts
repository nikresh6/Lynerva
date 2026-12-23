/**
 * Stored intelligence in, plain sentences out. Templates only: no model writes this text, every number is a
 * stored value, sentences stay under 25 words, and confidence words come from the shared sample-size scale.
 * Three knowledge levels change vocabulary and how much method is shown, never the numbers.
 */
import { teamFor } from "@/lib/design/teams";
import { confidenceWords } from "@/lib/findings/render";
import type { Expertise } from "@/lib/prefs/prefs";
import type { Counting } from "@/lib/independent/types";
import type { BuildStep, Finding, TeamIntel, WatchEntry } from "./types";

type TeamEvent = TeamIntel["events"][number];

export type Level = Expertise;
export const DEFAULT_LEVEL: Level = "beginner";

export const STAT_LABEL: Record<Counting, string> = {
  attempts: "pass attempts", completions: "completions", passingYards: "passing yards", passingTds: "passing touchdowns", interceptions: "interceptions",
  carries: "carries", rushingYards: "rushing yards", rushingTds: "rushing touchdowns",
  targets: "targets", receptions: "receptions", receivingYards: "receiving yards", receivingTds: "receiving touchdowns",
};
export const STAT_SHORT: Record<Counting, string> = {
  attempts: "Att", completions: "Cmp", passingYards: "Pass yds", passingTds: "Pass TD", interceptions: "INT",
  carries: "Car", rushingYards: "Rush yds", rushingTds: "Rush TD", targets: "Tgt", receptions: "Rec", receivingYards: "Rec yds", receivingTds: "Rec TD",
};

/** What each build step means, by level. */
export const STEP_LABEL: Record<BuildStep["key"], Record<Level, string>> = {
  role: { beginner: "Recent role", intermediate: "Role and team volume", advanced: "Expected workload" },
  opponent: { beginner: "Opponent", intermediate: "Opponent adjustment", advanced: "Opponent adjustment" },
  qb: { beginner: "Who plays quarterback", intermediate: "Quarterback situation", advanced: "Quarterback adjustment" },
  script: { beginner: "Expected play-calling", intermediate: "Margin and play-calling", advanced: "Margin and pass-rate adjustment" },
  earned: { beginner: "Competitive snaps", intermediate: "Neutral-script usage", advanced: "Competitive-situation usage" },
  td: { beginner: "Scoring chances", intermediate: "End zone and goal-line work", advanced: "Scoring opportunities" },
  depth: { beginner: "Throw depth", intermediate: "Target depth", advanced: "Target-depth adjustment" },
  teammates: { beginner: "Teammates out", intermediate: "Teammate availability", advanced: "Vacated share and continuity" },
  room: { beginner: "Share of the work", intermediate: "Share against available teammates", advanced: "Share against available teammates" },
  team: { beginner: "Team strength", intermediate: "Team and matchup strength", advanced: "Schedule-adjusted team strength" },
};

export const METRIC: Record<string, { label: Record<Level, string>; unit: "pct" | "num" | "yds" }> = {
  targetShare: { label: { beginner: "Share of team targets", intermediate: "Target share", advanced: "Target share" }, unit: "pct" },
  airShare: { label: { beginner: "Share of the team's throw distance", intermediate: "Air yards share", advanced: "Air yards share" }, unit: "pct" },
  adot: { label: { beginner: "Average throw depth", intermediate: "Average depth of target", advanced: "aDOT" }, unit: "yds" },
  endZoneShare: { label: { beginner: "Share of end zone throws", intermediate: "End zone target share", advanced: "End zone target share" }, unit: "pct" },
  goalLineShare: { label: { beginner: "Share of team carries inside the 5", intermediate: "Inside-5 carry share", advanced: "Inside-5 carry share" }, unit: "pct" },
  explosiveRate: { label: { beginner: "Catches of 20+ yards, per catch", intermediate: "Explosive catch rate (20+ yards)", advanced: "20+ yard receptions per reception" }, unit: "pct" },
  explosiveRun: { label: { beginner: "Runs of 10+ yards, per carry", intermediate: "Explosive run rate (10+ yards)", advanced: "10+ yard runs per carry" }, unit: "pct" },
  yacOverExpected: { label: { beginner: "Extra yards after the catch", intermediate: "YAC over expected", advanced: "YAC over expected per reception" }, unit: "yds" },
  successRate: { label: { beginner: "Runs that gained expected points", intermediate: "Rush success rate", advanced: "Rush success rate (EPA > 0)" }, unit: "pct" },
};

export const DEFENSE: Record<string, Record<Level, string>> = {
  runEpaInside: { beginner: "Runs up the middle", intermediate: "Inside run defense", advanced: "EPA per inside run allowed" },
  runEpaOutside: { beginner: "Runs to the edge", intermediate: "Outside run defense", advanced: "EPA per outside run allowed" },
  explosiveRunRate: { beginner: "Long runs allowed", intermediate: "Explosive runs allowed", advanced: "Explosive run rate allowed" },
  pressureRate: { beginner: "How often they reach the quarterback", intermediate: "Pressure rate (sacks and hits)", advanced: "Sack or hit rate per dropback" },
  passEpa: { beginner: "Pass defense overall", intermediate: "Pass defense", advanced: "EPA per dropback allowed" },
  deepEpa: { beginner: "Deep throws", intermediate: "Deep pass defense", advanced: "EPA per deep attempt (20+ air yds)" },
  shortEpa: { beginner: "Short throws", intermediate: "Short pass defense", advanced: "EPA per short attempt" },
  wrEpa: { beginner: "Throws to wide receivers", intermediate: "Against wide receivers", advanced: "EPA per WR target allowed" },
  teEpa: { beginner: "Throws to tight ends", intermediate: "Against tight ends", advanced: "EPA per TE target allowed" },
  rbTargetEpa: { beginner: "Throws to running backs", intermediate: "Against running back targets", advanced: "EPA per RB target allowed" },
};

export const KIND: Record<WatchEntry["kind"], { title: string; line: string }> = {
  emerging: { title: "Emerging", line: "A young player's role is growing with the depth chart intact." },
  earned: { title: "Earned", line: "A bigger role with every competing teammate healthy." },
  conditional: { title: "Injury opening", line: "A bigger role while a teammate is out. It depends on that absence." },
  vacated: { title: "Vacated role", line: "A teammate left the team, and the work has moved." },
  fading: { title: "Fading", line: "A shrinking share with no teammate absence to explain it." },
};

const pct = (v: number) => `${Math.round(v)}%`;
const s = (v: string | number) => String(v);
const teamName = (v: string | number) => teamFor(String(v))?.name ?? String(v);

/** Renders one stored finding. Returns null for an unknown template, so nothing unreviewed is shown. */
export function findingText(f: Finding, name: string, level: Level): string | null {
  const v = f.values;
  const games = (n: unknown) => `${n} ${Number(n) === 1 ? "game" : "games"}`;
  switch (f.id) {
    case "role-emerging":
      return `${name} has drawn ${pct(+v.recent)} of team opportunities over the last three games, up from ${pct(+v.earlier)}. No competing teammate missed time. Since 2020, rises like this kept about ${pct(+v.kept)} of the gain.`;
    case "role-earned":
      return `${name} is up to ${pct(+v.recent)} of team opportunities from ${pct(+v.earlier)}, with competing teammates healthy. Since 2020, similar rises kept about ${pct(+v.kept)} of the gain.`;
    case "role-conditionalExpectedBack":
      return `${name} rose to ${pct(+v.recent)} of team opportunities from ${pct(+v.earlier)} while ${s(v.teammate)} missed games. ${s(v.teammate)} is listed as ${s(v.state)}. Rises like this since 2020 kept about ${pct(+v.kept)} of the gain.`;
    case "role-conditionalStillOut":
      return `${name} rose to ${pct(+v.recent)} of team opportunities from ${pct(+v.earlier)} while ${s(v.teammate)} has been out. ${s(v.teammate)} is ${v.state === "injured reserve" ? "on injured reserve" : s(v.state)}, and rises like this kept about ${pct(+v.kept)} of the gain.`;
    case "role-change":
      return `${name} has drawn ${pct(+v.recent)} of team opportunities over the last three games, ${+v.recent >= +v.earlier ? "up" : "down"} from ${pct(+v.earlier)}.`;
    case "role-vacated":
      return `${name} rose to ${pct(+v.recent)} of team opportunities from ${pct(+v.earlier)} after ${s(v.teammate)} left. Since 2020, rises like this kept about ${pct(+v.kept)} of the gain.`;
    case "role-fading":
      return `${name} has drawn ${pct(+v.recent)} of team opportunities over three games, down from ${pct(+v.earlier)}. No teammate absence lines up with the drop.`;
    case "teammate-returning":
    case "teammate-out":
    case "teammate-ir": {
      const state = f.id === "teammate-returning" ? "is expected back" : f.id === "teammate-out" ? "is ruled out" : "is on injured reserve";
      return `${pct(+v.withShare)} of team opportunities with ${s(v.teammate)} (${games(v.withGames)}), ${pct(+v.withoutShare)} without (${games(v.withoutGames)}). ${s(v.teammate)} ${state}.${+v.withoutGames < 3 ? " Small absence sample." : ""}`;
    }
    case "rusher-present":
      return level === "beginner"
        ? `${s(v.defender)} accounts for ${pct(+v.share)} of ${teamName(v.team)}'s sacks and quarterback hits, and is expected to play.`
        : `${s(v.defender)} has ${pct(+v.share)} of ${teamName(v.team)}'s sacks and QB hits. ${teamName(v.team)} has hit or sacked the passer on ${pct(+v.withRate)} of dropbacks with ${s(v.defender)} active.`;
    case "rusher-absent":
      return +v.withoutRate < 0
        ? `${s(v.defender)} accounts for ${pct(+v.share)} of ${teamName(v.team)}'s sacks and QB hits, and is unavailable. ${teamName(v.team)} has not played without ${s(v.defender)} this season.`
        : `${s(v.defender)} is unavailable. ${teamName(v.team)} hit or sacked the passer on ${pct(+v.withoutRate)} of dropbacks without ${s(v.defender)} (${games(v.withoutGames)}) and ${pct(+v.withRate)} with.`;
    case "qb-script":
      return `${s(v.dropbacks)} dropbacks in the last two games (margins up to ${s(v.margin)} points). ${name} took ${+v.share >= 99.5 ? "all" : `at least ${pct(+v.share)} of`} team dropbacks in both.`;
    case "qb-next":
      return `${name} is projected to start with ${v.replacing ? s(v.replacing) : "the starter"} unavailable. Backups in this situation have historically taken most dropbacks.`;
    case "td-above":
      return `${name} has ${s(v.tds)} touchdowns where this usage would expect about ${s(v.expected)}, over ${games(v.games)}. Since 2020, players this far above kept scoring slightly above expectation.`;
    case "td-below":
      return `${name} has ${s(v.tds)} touchdowns where this usage would expect about ${s(v.expected)}, over ${games(v.games)}. Since 2020, players this far below tended to stay slightly below.`;
    case "run-inside":
      return level === "beginner"
        ? `${name} runs up the middle on ${pct(+v.inside)} of carries. ${teamName(v.team)} ranks ${ordinal(+v.rank)} of ${s(v.teams)} in yielding value on those runs.`
        : `${name} runs inside on ${pct(+v.inside)} of carries. ${teamName(v.team)} ranks ${ordinal(+v.rank)} of ${s(v.teams)} in EPA allowed per inside run, where 1st is most generous.`;
    default:
      return null;
  }
}

export function ordinal(n: number) {
  const m = n % 100;
  if (m >= 11 && m <= 13) return `${n}th`;
  return `${n}${({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[n % 10] ?? "th"}`;
}

/** Sample-size words for a with or without split. */
export const evidence = (games: number) => confidenceWords(games);

/** Plain description of a forecast range. */
export function rangeText(stat: Counting, q10: number, q90: number, mean: number, level: Level) {
  const label = STAT_LABEL[stat];
  if (level === "beginner") return `Most likely between ${q10} and ${q90} ${label}. The average outcome is ${fmt(mean)}.`;
  return `80% range ${q10} to ${q90} ${label}, mean ${fmt(mean)}.`;
}

export const fmt = (v: number, d = 1) => (Math.abs(v) >= 10 ? Math.round(v).toString() : v.toFixed(d));

export const EVENT: Record<TeamEvent["kind"], string> = {
  returning: "Expected back", unresolved: "Status unresolved", ir: "Injured reserve", out: "Ruled out", questionable: "Questionable", "new-team": "New to the team", "qb-change": "Quarterback change",
};

export function eventText(e: TeamEvent) {
  const d = e.detail;
  if (e.kind === "returning") return `Missed week ${d.missedWeek}${d.injury ? ` (${String(d.injury).toLowerCase()})` : ""}. On the active roster now.`;
  if (e.kind === "unresolved") return `Missed week ${d.missedWeek}${d.injury ? ` (${String(d.injury).toLowerCase()})` : ""}. Listed as injured in this snapshot; current game status unresolved.`;
  if (e.kind === "ir") return d.lastActive ? `Last played week ${d.lastActive}.` : "On injured reserve in the latest roster.";
  if (e.kind === "qb-change") return d.replacing ? `Projected to replace ${d.replacing}.` : "Projected to start.";
  return d.injury ? `${String(d.injury)}.` : "";
}

/** One plain sentence per radar input, filled from the stored value. Unknown keys say nothing. */
export function radarReason(r: { key: string; value: number }, group: "RB" | "REC"): string | null {
  const unit = group === "RB" ? "carries and targets" : "targets";
  const pct = (v: number) => `${Math.round(v * 100)}%`;
  switch (r.key) {
    case "s3": return `Took ${pct(r.value)} of the team's ${unit} last game.`;
    case "last": return `Had ${fmt(r.value, 0)} ${unit} last game.`;
    case "base": return `Has averaged ${fmt(r.value)} ${unit} over the last three.`;
    case "tpd": return `Targeted on ${pct(r.value)} of team dropbacks.`;
    case "ays": return `Drew ${pct(r.value)} of the team's air yards.`;
    case "rzs": return `Got ${pct(r.value)} of the team's red zone chances.`;
    case "rank": return r.value <= 1 ? "No teammate at his position had more work." : r.value === 2 ? "One teammate at his position had more work." : null;
    case "early": return r.value ? "Drafted in the first two rounds." : null;
    case "rookie": return r.value ? "A rookie." : null;
    default: return null;
  }
}
