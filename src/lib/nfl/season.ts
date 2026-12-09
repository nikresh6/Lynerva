export function currentNflSeason() {
  const now = new Date();
  return now.getUTCMonth() < 6 ? now.getUTCFullYear() - 1 : now.getUTCFullYear();
}
