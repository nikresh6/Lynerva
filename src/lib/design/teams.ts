/** Team facts used for identity color. Logos stay behind IMAGE_RIGHTS_CLEARED. */
export type Team = { code: string; name: string; color: string };

const rows: [string, string, string][] = [
  ["ARI", "Arizona", "#97233F"], ["ATL", "Atlanta", "#A71930"], ["BAL", "Baltimore", "#241773"], ["BUF", "Buffalo", "#00338D"],
  ["CAR", "Carolina", "#0085CA"], ["CHI", "Chicago", "#0B162A"], ["CIN", "Cincinnati", "#FB4F14"], ["CLE", "Cleveland", "#311D00"],
  ["DAL", "Dallas", "#041E42"], ["DEN", "Denver", "#FB4F14"], ["DET", "Detroit", "#0076B6"], ["GB", "Green Bay", "#203731"],
  ["HOU", "Houston", "#03202F"], ["IND", "Indianapolis", "#002C5F"], ["JAX", "Jacksonville", "#006778"], ["KC", "Kansas City", "#E31837"],
  ["LV", "Las Vegas", "#000000"], ["LAC", "Los Angeles Chargers", "#0080C6"], ["LAR", "Los Angeles Rams", "#003594"], ["MIA", "Miami", "#008E97"],
  ["MIN", "Minnesota", "#4F2683"], ["NE", "New England", "#002244"], ["NO", "New Orleans", "#D3BC8D"], ["NYG", "New York Giants", "#0B2265"],
  ["NYJ", "New York Jets", "#125740"], ["PHI", "Philadelphia", "#004C54"], ["PIT", "Pittsburgh", "#FFB612"], ["SF", "San Francisco", "#AA0000"],
  ["SEA", "Seattle", "#002244"], ["TB", "Tampa Bay", "#D50A0A"], ["TEN", "Tennessee", "#4B92DB"], ["WAS", "Washington", "#5A1414"],
];
const ALIASES: Record<string, string> = { WSH: "WAS", LA: "LAR", JAC: "JAX" };

export const TEAMS: Record<string, Team> = Object.fromEntries(rows.map(([code, name, color]) => [code, { code, name, color }]));

export function teamFor(code: string | null | undefined): Team | null {
  const key = (code ?? "").toUpperCase();
  return TEAMS[ALIASES[key] ?? key] ?? null;
}

const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
export const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};
/** White where it reaches 4.5:1 on the team color, otherwise navy ink, black as the last resort. */
export const inkFor = (color: string) =>
  contrast(color, "#FFFFFF") >= 4.5 ? "#FFFFFF" : contrast(color, "#0B1120") >= 4.5 ? "#0B1120" : "#000000";

/** Monogram text for an image slot: first letters of two words, or a short code as is. */
export function initials(name: string) {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 1 && /^[A-Z]{2,3}$/.test(words[0]!)) return words[0]!;
  return words.slice(0, 2).map((word) => word[0]).join("").toUpperCase() || "NFL";
}

/** Photo and logo rights are an open business decision. Image slots show monograms until this is true. */
export const IMAGE_RIGHTS_CLEARED = false;
