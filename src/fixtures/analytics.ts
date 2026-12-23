// Fictional players and games for testing the analytics screens. Never shown unless fixtures are on.
import { STAT_IDS } from "@/lib/analytics/stats";
import type { GameInfo, GameRow, SeasonData } from "@/lib/analytics/types";

const TEAMS = ["KC", "BUF", "PHI", "DAL", "SF", "GB", "MIA", "CIN"];
const ROLES = [
  { key: "QB", position: "QB", pass: 34, rush: 4, targets: 0 },
  { key: "RB", position: "RB", pass: 0, rush: 16, targets: 4 },
  { key: "WR1", position: "WR", pass: 0, rush: 0, targets: 9 },
  { key: "WR2", position: "WR", pass: 0, rush: 0, targets: 6 },
  { key: "TE", position: "TE", pass: 0, rush: 0, targets: 5 },
];

let seed = 7;
const rand = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
const around = (mean: number, spread: number) => Math.max(0, Math.round(mean * (1 - spread + rand() * spread * 2)));

function build(): SeasonData {
  seed = 7;
  const games: GameInfo[] = [];
  const rows: GameRow[] = [];
  const teams: Record<string, string | null> = {};
  const WEEKS = 8;
  for (let week = 1; week <= WEEKS + 1; week += 1) {
    const order = [...TEAMS];
    for (let i = 0; i < (week - 1) % 7; i += 1) order.splice(1, 0, order.pop()!);
    for (let i = 0; i < 4; i += 1) {
      const home = order[i]!, away = order[7 - i]!;
      const final = week <= WEEKS;
      const kickoff = new Date(Date.UTC(2026, 8, 6 + week * 7, 17, 0)).toISOString();
      const hs = final ? 10 + Math.floor(rand() * 24) : null, as = final ? 10 + Math.floor(rand() * 24) : null;
      const id = `hm-sample-data-${week}-${away}-${home}`;
      games.push({ id, week, kickoff, home, away, homeScore: hs, awayScore: as, status: final ? "final" : "scheduled", stadium: `${home} Field`, roof: i % 2 ? "dome" : "outdoors" });
      if (!final) continue;
      for (const [team, opp, isHome, tf, of] of [[home, away, true, hs, as], [away, home, false, as, hs]] as const) {
        // One team is missing its whole Week 5 record so incomplete data is exercised.
        if (team === "CIN" && week === 5) continue;
        for (const role of ROLES) {
          const pid = `hm-sample-data-${team}-${role.key}`;
          teams[pid] = team;
          if (team === "GB" && role.key === "WR2" && (week === 3 || week === 4)) continue;
          const strength = 1 + (TEAMS.indexOf(team) % 4) * 0.12;
          const attempts = around(role.pass * strength, 0.25), carries = around(role.rush * strength, 0.4), targets = around(role.targets * strength, 0.5);
          const rec = Math.round(targets * (0.55 + rand() * 0.25));
          rows.push(Object.assign({
            playerId: pid, name: `Fixture ${team} ${role.key}`, position: role.position, team, gameId: id, week, kickoff, home: isHome,
            opponent: opp, teamScore: tf, opponentScore: of,
          }, Object.fromEntries(STAT_IDS.map((s) => [s, 0])), {
            passingAttempts: attempts, passingYards: Math.round(attempts * (6 + rand() * 3)), passingTouchdowns: attempts ? Math.floor(rand() * 3.2) : 0, passingInterceptions: attempts ? Math.floor(rand() * 1.8) : 0,
            rushingAttempts: carries, rushingYards: Math.round(carries * (3.2 + rand() * 2.6)), rushingTouchdowns: carries > 8 ? Math.floor(rand() * 1.8) : 0,
            targets, receptions: rec, receivingYards: Math.round(rec * (8 + rand() * 6)), receivingTouchdowns: targets > 5 ? Math.floor(rand() * 1.5) : 0,
          }) as GameRow);
        }
      }
    }
  }
  return { season: 2026, throughWeek: WEEKS, rows, games, teams };
}

export const sampleSeason: SeasonData = build();
