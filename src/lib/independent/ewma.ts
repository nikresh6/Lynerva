/**
 * Recency-weighted sums for several decay settings at once, so the half-life can be chosen on training data
 * without replaying history for each candidate. One event is one game (an active game for a player, a
 * played game for a team). At a season boundary the old weight is multiplied by `seasonCarry`.
 */

export type Decay = { halfLife: number; seasonCarry: number };

export const DECAYS: readonly Decay[] = [
  { halfLife: 2, seasonCarry: 0.5 },
  { halfLife: 4, seasonCarry: 0.5 },
  { halfLife: 6, seasonCarry: 0.5 },
  { halfLife: 10, seasonCarry: 0.5 },
  { halfLife: 16, seasonCarry: 0.5 },
  { halfLife: 4, seasonCarry: 0.8 },
  { halfLife: 8, seasonCarry: 0.8 },
  { halfLife: 16, seasonCarry: 0.8 },
  { halfLife: Infinity, seasonCarry: 1 },
  // Season to date: no decay within a season, nothing carried across.
  { halfLife: Infinity, seasonCarry: 0 },
];

/** Team histories use fewer settings: they only feed volume, which has many events per season. */
export const TEAM_DECAYS: readonly Decay[] = [
  { halfLife: 4, seasonCarry: 0.5 },
  { halfLife: 8, seasonCarry: 0.5 },
  { halfLife: 8, seasonCarry: 0.8 },
  { halfLife: 16, seasonCarry: 0.8 },
];

const factorsOf = (decays: readonly Decay[]) => decays.map((d) => (Number.isFinite(d.halfLife) ? 0.5 ** (1 / d.halfLife) : 1));

export class Accumulator {
  readonly width: number;
  readonly decays: readonly Decay[];
  private readonly factors: number[];
  private readonly sums: Float64Array;
  events = 0;
  lastSeason: number | null = null;

  constructor(width: number, decays: readonly Decay[] = DECAYS) {
    this.width = width;
    this.decays = decays;
    this.factors = factorsOf(decays);
    this.sums = new Float64Array(decays.length * width);
  }

  add(season: number, values: readonly number[]) {
    const boundary = this.lastSeason !== null && season !== this.lastSeason;
    for (let d = 0; d < this.decays.length; d += 1) {
      const factor = this.factors[d]! * (boundary ? this.decays[d]!.seasonCarry ** (season - this.lastSeason!) : 1);
      const base = d * this.width;
      for (let j = 0; j < this.width; j += 1) this.sums[base + j] = this.sums[base + j]! * factor + (values[j] ?? 0);
    }
    this.lastSeason = season;
    this.events += 1;
  }

  sum(decay: number, field: number) {
    return this.sums[decay * this.width + field]!;
  }

  /** A copy of every sum, for a snapshot. */
  copy(): Float64Array {
    return this.sums.slice();
  }

  /** All fields for one decay setting. */
  row(decay: number): number[] {
    return Array.from(this.sums.subarray(decay * this.width, (decay + 1) * this.width));
  }
}
