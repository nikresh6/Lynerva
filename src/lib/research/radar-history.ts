/** Only called for finalized, reconciled team games. Missing production can be
 * a verified active zero, an inactive player, or simply an incomplete file. */
export function radarGame(
  box: { targets: number; carries: number } | undefined,
  statuses: (string | null)[],
  hasInactives: boolean,
  teamVolume: number,
) {
  if (
    !Number.isFinite(teamVolume) ||
    teamVolume <= 0 ||
    statuses.length !== 1 ||
    statuses[0] !== "ACT"
  )
    return null;
  if (!box && !hasInactives) return null;
  if (
    box &&
    ![box.targets, box.carries].every((n) => Number.isInteger(n) && n >= 0)
  )
    return null;
  const value = box ? box.targets + box.carries : 0;
  return value <= teamVolume ? { value, share: value / teamVolume } : null;
}

export function radarHistory(games: ReturnType<typeof radarGame>[]) {
  const recent = games.slice(-3);
  if (recent.length !== 3 || recent.some((g) => !g)) return null;
  const previous = games.slice(-5, -2);
  const baseline =
    previous.length === 3 && previous.every((g) => g)
      ? previous.reduce((s, g) => s + g!.share, 0) / 3
      : null;
  const [first, second, third] = recent.map((g) => g!.value);
  // A higher plateau can be a change of role even if the last game was flat.
  const sustained =
    baseline !== null &&
    Math.min(recent[1]!.share, recent[2]!.share) >= baseline + 0.03 &&
    Math.min(second!, third!) >= first! + 2;
  return { recent: recent.map((g) => g!.value), sustained };
}
