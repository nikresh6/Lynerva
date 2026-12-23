import type { Leaderboard, PlayerGame, PlayerProfile, Stat } from "@/lib/read/players";
import type { Matchups } from "@/lib/read/matchups";

const players = [
  { id: "hm-sample-data-qb", name: "Josh Allen", team: "BUF", position: "QB", base: { passingYards: 262, passingTouchdowns: 2, passingAttempts: 34, rushingYards: 38, rushingAttempts: 7 } },
  { id: "hm-sample-data-rb", name: "Saquon Barkley", team: "PHI", position: "RB", base: { rushingYards: 98, rushingAttempts: 19, receptions: 3, targets: 4, receivingYards: 24 } },
  { id: "hm-sample-data-wr", name: "Puka Nacua", team: "LAR", position: "WR", base: { receivingYards: 92, receptions: 7, targets: 9 } },
  { id: "hm-sample-data-wr2", name: "Ja'Marr Chase", team: "CIN", position: "WR", base: { receivingYards: 81, receptions: 6, targets: 10 } },
];
const stats: Stat[] = ["passingYards", "passingTouchdowns", "passingAttempts", "rushingYards", "rushingAttempts", "receivingYards", "receptions", "targets"];
const swings = [1.08, 0.82, 1.17, 0.95, 1.02];

function games(player: (typeof players)[number]): PlayerGame[] {
  return swings.map((swing, index) => ({
    id: `${player.id}-game-${index}`,
    week: 5 - index,
    date: `2026-10-0${5 - index}T17:00:00.000Z`,
    home: index % 2 ? "KC" : player.team,
    team: player.team,
    opponent: ["KC", "NYG", "MIA", "DEN", "NYJ"][index]!,
    ...(Object.fromEntries(stats.map((stat) => {
      const base = (player.base as Partial<Record<Stat, number>>)[stat];
      return [stat, base === undefined ? null : Math.round(base * swing)];
    })) as Record<Stat, number | null>),
  }));
}

export function sampleLeaderboard(stat: Stat): Leaderboard {
  return {
    season: 2026,
    stat,
    players: players
      .flatMap(({ base, ...player }) => {
        const average = (base as Partial<Record<Stat, number>>)[stat];
        return average === undefined ? [] : [{ ...player, average, games: swings.length }];
      })
      .sort((a, b) => b.average - a.average),
  };
}

export function sampleProfile(id: string): PlayerProfile | null {
  const found = players.find((player) => player.id === id);
  if (!found) return null;
  const { id: playerId, name, team, position } = found;
  return { season: 2026, player: { id: playerId, name, team, position }, games: games(found) };
}

export const sampleMatchups: Matchups = {
  season: 2026,
  matchups: [["BUF", "KC"], ["LAR", "SEA"], ["CIN", "BAL"], ["PHI", "DAL"]].map(([away, home], index) => ({
    id: `hm-sample-data-game-${index}`, away: away!, home: home!,
    kickoff: `2026-10-11T${17 + index}:00:00.000Z`, week: 6, stadium: null, roof: null,
  })),
};
