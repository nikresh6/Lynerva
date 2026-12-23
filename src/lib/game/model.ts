/**
 * Team scoring and game prediction (protocol: docs/GAME_PROTOCOL.md). Pure functions, no I/O.
 *
 * Ratings move week by week: every game in a week is predicted from the state after the previous week, then
 * the week's finals update the state. No market price, spread or total is an input anywhere.
 */

export type GameRow = {
  gameId: string; season: number; week: number; kickoff: number;
  home: string; away: string; neutral: boolean; homeRest: number | null; awayRest: number | null;
  homeScore: number | null; awayScore: number | null; homeQb: string | null; awayQb: string | null;
};
/** Offensive play-by-play summary for one team in one game. */
export type TeamPlays = { gameId: string; team: string; epaPerPlay: number; plays: number };
/** One quarterback's dropbacks in one game. */
export type QbGame = { gameId: string; team: string; qb: string; dropbacks: number; epa: number };

export const ELO = { k: 20, home: 48, regress: 1 / 3, mean: 1505 };
export const FORM = { weight: 0.12, carry: 0.6, points: 22 };
export const QB = { prior: -0.05, shrink: 250 };

type Team = { elo: number; off: number; def: number; pf: number; pa: number; qbBase: number | null; season: number };
export type Features = {
  /** Elo difference, team minus opponent, in points (divided by 25). */
  elo: number;
  /** Team offense against opponent defense: both opponent-adjusted EPA per play above average. */
  eff: number;
  /** Recent points scored by the team and allowed by the opponent, above league average. */
  form: number;
  /** +1 home, -1 away, 0 neutral. */
  site: number;
  /** Rest-day difference in weeks. */
  rest: number;
  /** Announced starter's shrunk dropback EPA minus the team's recent quarterback level. */
  qb: number;
};
export type GameFeatures = { game: GameRow; home: Features; away: Features; eloProb: number; eloMargin: number; pregameHomeElo: number; pregameAwayElo: number; homeQbRating: number | null; awayQbRating: number | null };

export const FEATURE_KEYS = ["elo", "eff", "form", "site", "rest", "qb"] as const;
export type FeatureKey = (typeof FEATURE_KEYS)[number];

const blank = (season: number): Team => ({ elo: ELO.mean, off: 0, def: 0, pf: FORM.points, pa: FORM.points, qbBase: null, season });

export type RatingEvent = { team: string; opponent: string; season: number; week: number; kickoff: number; gameId: string; before: number; after: number; expected: number; result: number; margin: number; multiplier: number };

export type Rating = { elo: number; off: number; def: number; pf: number; pa: number };

/** Where a quarterback's rating starts before he has thrown much. */
export type QbPrior = (qb: string, season: number) => number;

export function buildFeatures(games: readonly GameRow[], plays: readonly TeamPlays[], qbs: readonly QbGame[], prior?: QbPrior): GameFeatures[] {
  return buildRatings(games, plays, qbs, prior).features;
}

/** Pregame features for every game, plus each team's ratings after the last final game. */
export function buildRatings(games: readonly GameRow[], plays: readonly TeamPlays[], qbs: readonly QbGame[], prior: QbPrior = () => QB.prior): { features: GameFeatures[]; ratings: Record<string, Rating>; ratingHistory: RatingEvent[] } {
  const playBy = new Map(plays.map((p) => [`${p.gameId}|${p.team}`, p]));
  const qbBy = new Map<string, QbGame[]>();
  for (const q of qbs) qbBy.set(`${q.gameId}|${q.team}`, [...(qbBy.get(`${q.gameId}|${q.team}`) ?? []), q]);
  const teams = new Map<string, Team>();
  const qbRating = new Map<string, { epa: number; n: number }>();
  let league = 0;
  const out: GameFeatures[] = [];
  const ratingHistory: RatingEvent[] = [];
  const sorted = [...games].sort((a, b) => a.season - b.season || a.week - b.week || a.kickoff - b.kickoff);
  const groups: GameRow[][] = [];
  for (const g of sorted) {
    const last = groups.at(-1);
    if (last && last[0]!.season === g.season && last[0]!.week === g.week) last.push(g);
    else groups.push([g]);
  }
  const team = (code: string, season: number) => {
    let t = teams.get(code);
    if (!t) { t = blank(season); teams.set(code, t); }
    if (t.season !== season) {
      t.elo = ELO.mean + (1 - ELO.regress) * (t.elo - ELO.mean);
      t.off *= FORM.carry; t.def *= FORM.carry;
      t.pf = FORM.points + FORM.carry * (t.pf - FORM.points); t.pa = FORM.points + FORM.carry * (t.pa - FORM.points);
      t.season = season;
    }
    return t;
  };
  const rate = (qb: string | null, season: number) => {
    if (!qb) return null;
    const r = qbRating.get(qb), p = prior(qb, season);
    return r ? (r.epa + p * QB.shrink) / (r.n + QB.shrink) : p;
  };
  const side = (t: Team, o: Team, site: number, rest: number, qb: number | null): Features => ({
    elo: (t.elo - o.elo) / 25, eff: t.off + o.def, form: (t.pf - FORM.points) + (o.pa - FORM.points), site, rest,
    qb: qb === null || t.qbBase === null ? 0 : qb - t.qbBase,
  });

  for (const group of groups) {
    for (const g of group) {
      const h = team(g.home, g.season), a = team(g.away, g.season);
      const rest = g.homeRest !== null && g.awayRest !== null ? (g.homeRest - g.awayRest) / 7 : 0;
      const site = g.neutral ? 0 : 1;
      const hq = rate(g.homeQb, g.season), aq = rate(g.awayQb, g.season);
      const diff = h.elo - a.elo + site * ELO.home;
      out.push({ game: g, home: side(h, a, site, rest, hq), away: side(a, h, -site, -rest, aq), eloProb: 1 / (1 + 10 ** (-diff / 400)), eloMargin: diff / 25, pregameHomeElo: h.elo, pregameAwayElo: a.elo, homeQbRating: hq, awayQbRating: aq });
    }
    // The week's finals update ratings only after every game in the week has been predicted.
    for (const g of group) {
      if (g.homeScore === null || g.awayScore === null) continue;
      const h = team(g.home, g.season), a = team(g.away, g.season);
      const margin = g.homeScore - g.awayScore;
      const diff = h.elo - a.elo + (g.neutral ? 0 : ELO.home);
      const expected = 1 / (1 + 10 ** (-diff / 400));
      const result = margin > 0 ? 1 : margin < 0 ? 0 : 0.5;
      const winnerDiff = margin >= 0 ? diff : -diff;
      const mov = Math.log(Math.abs(margin) + 1) * (2.2 / (winnerDiff * 0.001 + 2.2));
      const shift = ELO.k * mov * (result - expected);
      const beforeHome = h.elo, beforeAway = a.elo;
      h.elo += shift; a.elo -= shift;
      ratingHistory.push(
        { team: g.home, opponent: g.away, season: g.season, week: g.week, kickoff: g.kickoff, gameId: g.gameId, before: beforeHome, after: h.elo, expected, result, margin, multiplier: mov },
        { team: g.away, opponent: g.home, season: g.season, week: g.week, kickoff: g.kickoff, gameId: g.gameId, before: beforeAway, after: a.elo, expected: 1 - expected, result: 1 - result, margin: -margin, multiplier: mov },
      );
      const hp = playBy.get(`${g.gameId}|${g.home}`), ap = playBy.get(`${g.gameId}|${g.away}`);
      if (hp && ap) {
        const hOff = hp.epaPerPlay - league - a.def, aOff = ap.epaPerPlay - league - h.def;
        const hDef = ap.epaPerPlay - league - a.off, aDef = hp.epaPerPlay - league - h.off;
        h.off += FORM.weight * (hOff - h.off); a.off += FORM.weight * (aOff - a.off);
        h.def += FORM.weight * (hDef - h.def); a.def += FORM.weight * (aDef - a.def);
        league += 0.02 * ((hp.epaPerPlay + ap.epaPerPlay) / 2 - league);
      }
      h.pf += FORM.weight * (g.homeScore - h.pf); h.pa += FORM.weight * (g.awayScore - h.pa);
      a.pf += FORM.weight * (g.awayScore - a.pf); a.pa += FORM.weight * (g.homeScore - a.pa);
      for (const [t, code] of [[h, g.home], [a, g.away]] as const) {
        const list = qbBy.get(`${g.gameId}|${code}`) ?? [];
        const main = [...list].sort((x, y) => y.dropbacks - x.dropbacks)[0];
        for (const q of list) {
          const r = qbRating.get(q.qb) ?? { epa: 0, n: 0 };
          // Older dropbacks fade: each game keeps 97 percent of the history.
          qbRating.set(q.qb, { epa: r.epa * 0.97 + q.epa, n: r.n * 0.97 + q.dropbacks });
        }
        const level = main ? rate(main.qb, g.season) : null;
        if (level !== null) t.qbBase = t.qbBase === null ? level : t.qbBase + 0.25 * (level - t.qbBase);
      }
    }
  }
  const ratings = Object.fromEntries([...teams].map(([code, t]) => [code, { elo: t.elo, off: t.off, def: t.def, pf: t.pf, pa: t.pa }]));
  return { features: out, ratings, ratingHistory };
}

export type Fitted = { keys: FeatureKey[]; beta: number[]; sigma: number; trainGames: number };

const row = (f: Features, keys: readonly FeatureKey[]) => [1, ...keys.map((k) => f[k])];

/** Least squares for team points with a small ridge, one row per team per game. */
export function fitPoints(rows: readonly GameFeatures[], keys: readonly FeatureKey[]): Fitted {
  const X: number[][] = [], y: number[] = [];
  for (const r of rows) {
    if (r.game.homeScore === null || r.game.awayScore === null) continue;
    X.push(row(r.home, keys)); y.push(r.game.homeScore);
    X.push(row(r.away, keys)); y.push(r.game.awayScore);
  }
  const p = keys.length + 1;
  const A = Array.from({ length: p }, () => new Array<number>(p).fill(0)), b = new Array<number>(p).fill(0);
  for (let i = 0; i < X.length; i++) for (let j = 0; j < p; j++) { b[j]! += X[i]![j]! * y[i]!; for (let k = 0; k < p; k++) A[j]![k]! += X[i]![j]! * X[i]![k]!; }
  for (let j = 1; j < p; j++) A[j]![j]! += 1;
  const beta = solve(A, b);
  const fitted: Fitted = { keys: [...keys], beta, sigma: 0, trainGames: X.length / 2 };
  const resid = rows.filter((r) => r.game.homeScore !== null).map((r) => (r.game.homeScore! - r.game.awayScore!) - predict(fitted, r).margin);
  fitted.sigma = Math.sqrt(resid.reduce((s, v) => s + v * v, 0) / Math.max(1, resid.length - 1));
  return fitted;
}

export type Prediction = { home: number; away: number; margin: number; total: number; homeWin: number; factors: { key: FeatureKey; margin: number }[] };

export function predict(m: Fitted, r: GameFeatures): Prediction {
  const pts = (f: Features) => row(f, m.keys).reduce((s, v, i) => s + v * m.beta[i]!, 0);
  const home = pts(r.home), away = pts(r.away), margin = home - away;
  const factors = m.keys.map((k, i) => ({ key: k, margin: m.beta[i + 1]! * (r.home[k] - r.away[k]) }));
  return { home, away, margin, total: home + away, homeWin: phi(margin / (m.sigma || 13.5)), factors };
}

function solve(A: number[][], b: number[]) {
  const n = b.length, M = A.map((r, i) => [...r, b[i]!]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r]![c]!) > Math.abs(M[piv]![c]!)) piv = r;
    [M[c], M[piv]] = [M[piv]!, M[c]!];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r]![c]! / M[c]![c]!;
      for (let k = c; k <= n; k++) M[r]![k]! -= f * M[c]![k]!;
    }
  }
  return M.map((r, i) => r[n]! / r[i]!);
}

/** Standard normal cumulative distribution (Abramowitz and Stegun 7.1.26). */
export function phi(z: number) {
  const t = 1 / (1 + 0.3275911 * Math.abs(z) / Math.SQRT2);
  const e = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(z * z) / 2);
  return z >= 0 ? (1 + e) / 2 : (1 - e) / 2;
}
