/**
 * The committed source registry. Evidence and reasoning: docs/DATA_PERMISSIONS.md.
 * Not legal advice. Statuses are deliberately conservative: anything not documented is "unresolved",
 * which enforcement treats as denied. Changing a status needs a dated note and a matching doc update.
 *
 * Collection needs an owner authorization recorded here. Kalshi was authorized on 2026-12-21, owner only.
 */
import { PURPOSES, lookupSource, registerSources, type Permission, type PermissionStatus, type Purpose, type SourceEntry } from "./registry";

const REVIEWED_P2 = "2026-12-14";
const REVIEWED_P12 = "2026-12-16";
const REVIEWED_P14 = "2026-12-16";

/**
 * Phase 14 prompt (2026-12-16): the owner authorized local acquisition, storage, processing and research of
 * nflverse datasets whose license and provenance support it. Recorded only on entries whose upstream we checked.
 */
const PHASE14_AUTHORIZATION = {
  date: "2026-12-16",
  scope: "Local acquisition, storage, processing and research of license-verified nflverse files (Phase 14 prompt). Betting fields excluded. No commercial use.",
  by: "owner",
};
/**
 * 2026-12-21: the owner confirmed in chat that they are a Kalshi member who accepts the Developer Agreement,
 * and approved collecting and storing prices on their own Mac for their own trading research. Never shown to
 * anyone else, never used to train a model, never sent to a language model, and no orders are placed.
 */
const KALSHI_AUTHORIZATION = {
  date: "2026-12-21",
  scope: "Local collection and storage of NFL market prices and settlements on the owner's Mac, for the owner's own trading research. No orders, no sharing, no model training.",
  by: "owner",
};

/**
 * 2026-12-22: the owner asked in chat for the private version to average outside projections with ours, for their own
 * comparison against Kalshi lines. Only sites whose terms allow a personal copy and carry no rule against automated
 * reading are switched on. Never shown to anyone else, never on the public site, no commercial use.
 */
const PROJECTION_AUTHORIZATION = {
  date: "2026-12-22",
  scope: "One personal copy of the current week's projections on the owner's Mac, for the owner's private version only. No sharing, no public use, no commercial use.",
  by: "owner",
};

/**
 * The owner's yes for collecting away from the Mac. In their words on 2026-12-23: "I authorize remote read-only collection
 * where permitted, but absolutely no real trades." One machine collects at a time, so there is still one personal copy.
 */
const KALSHI_CLOUD_AUTHORIZATION = {
  date: "2026-12-23",
  scope: "Read-only market data for the owner's own trading research, collected by the owner's private cloud job and kept in the owner's private database. No orders, no sharing, no model training, no price in a public log, page or database.",
  by: "owner",
};
const PROJECTION_CLOUD_AUTHORIZATION = {
  date: "2026-12-23",
  scope: "The same one personal copy of the current week's projections, read by the owner's cloud job in place of the Mac and kept in the owner's private database. No sharing, no public use, no commercial use.",
  by: "owner",
};

const authorized = (id: string) => ({ ownerAuthorization: PHASE14_AUTHORIZATION, envFlag: id });

/** Betting-market columns that appear inside otherwise eligible files. Never ingested (src/lib/history/fields.ts). */
const MARKET_FIELDS_NOTE = "Excluded at ingestion: spread, total, moneyline and odds columns and every win probability built from them.";

const p = (status: PermissionStatus, note: string): Permission => ({ status, note });

/** Every purpose unresolved unless stated. */
function perms(overrides: Partial<Record<Purpose, Permission>>, fallbackNote = "Not documented in the terms we could read."): Record<Purpose, Permission> {
  const out = {} as Record<Purpose, Permission>;
  for (const purpose of PURPOSES) out[purpose] = overrides[purpose] ?? p("unresolved", fallbackNote);
  return out;
}

const noObligations = { attribution: null, shareAlike: false, retention: null, collectionLimits: null };
const off = (envFlag: string) => ({ ownerAuthorization: null, envFlag });

// Personal, noncommercial licenses that ban automated extraction (ESPN, Dimers).
const personalOnlyBanned = (who: string, clause: string) =>
  perms({
    collect: p("denied", `${who} terms ban automated extraction (${clause}).`),
    store: p("unresolved", "Terms grant a personal license; storing scraped copies is not addressed."),
    research: p("interpretation", "Personal, noncommercial license; owner's own local study of already stored rows only."),
    train: p("unresolved", "Model training on the content is not addressed."),
    derive: p("interpretation", "Derived numbers for the owner's own local study only."),
    displayPrivate: p("interpretation", "Owner on this machine only; not for invited users."),
    displayPublic: p("denied", "Personal, noncommercial license only."),
    commercial: p("denied", "Personal, noncommercial license only."),
    redistribute: p("denied", "Content belongs to the site owner."),
    api: p("denied", "Content belongs to the site owner."),
  });

// Terms unread or restrictive, with no explicit bot ban found.
const restrictedOrUnread = (why: string) =>
  perms({
    collect: p("unresolved", why),
    research: p("interpretation", "Owner's own local study of already stored rows only."),
    derive: p("interpretation", "Derived numbers for the owner's own local study only."),
    displayPrivate: p("interpretation", "Owner on this machine only; not for invited users."),
    displayPublic: p("denied", "No public license found."),
    commercial: p("denied", "No commercial license held."),
    redistribute: p("denied", "No redistribution license held."),
    api: p("denied", "No redistribution license held."),
  });

/** Terms read in full on 2026-12-22: a personal, noncommercial copy is allowed and no clause names automated reading. */
const personalCopy = (clause: string) => ({
  ...restrictedOrUnread(clause),
  collect: p("interpretation", `${clause} No clause names robots, scripts or scraping. A few pages a day, for the owner only.`),
  store: p("interpretation", "One personal copy of the current week, replaced on each read, and what is needed to grade it."),
});

/** The two outside sites in the private mix, and every site whose terms were read on 2026-12-22. */
const PERSONAL_COPY = new Set<string>(["fantasypros-projections", "rotoballer-projections"]);
const REVIEWED_1222 = new Set<string>([...PERSONAL_COPY, "numberfire-projections", "cbs-projections", "covers-props"]);

const nflverseRepo = "https://github.com/nflverse/nflverse-data";
const ccBy = (dataset: string): Record<Purpose, Permission> =>
  perms({
    collect: p("conditional", `Public release file; CC-BY-4.0 for ${dataset}. Activation still needs the owner.`),
    store: p("conditional", "CC-BY-4.0, with attribution."),
    research: p("conditional", "CC-BY-4.0, with attribution."),
    train: p("conditional", "CC-BY-4.0, with attribution."),
    derive: p("conditional", "CC-BY-4.0, with attribution."),
    displayPrivate: p("conditional", "CC-BY-4.0, with attribution."),
    displayPublic: p("conditional", "CC-BY-4.0, with attribution in the app."),
    commercial: p("unresolved", "The repo license covers the compiled files; rights in the underlying league data need a legal check."),
    redistribute: p("unresolved", "CC-BY allows it for the compiled files; underlying league data rights unconfirmed."),
    api: p("unresolved", "Same as redistribution."),
    ownTrading: p("conditional", "CC-BY-4.0, with attribution."),
  });

const nflverseEntry = (id: string, dataset: string, release: string, extra: Partial<SourceEntry> = {}): SourceEntry => ({
  id,
  provider: "nflverse",
  dataset,
  kind: "nfl-data",
  endpoints: [{ host: "github.com", pathPrefix: `/nflverse/nflverse-data/releases/download/${release}/` }],
  terms: { name: "nflverse-data repository license (CC-BY-4.0)", urls: [nflverseRepo], reviewed: REVIEWED_P12 },
  permissions: ccBy(dataset),
  obligations: { attribution: "Data: nflverse, CC-BY-4.0", shareAlike: false, retention: null, collectionLimits: "GitHub release downloads; once a day is enough" },
  activation: off(id),
  questions: ["Do rights in the underlying NFL data limit commercial use? Needs a lawyer before charging."],
  ...extra,
});

const unverifiedNflverse = (id: string, dataset: string, release: string, origin: string): SourceEntry =>
  nflverseEntry(id, dataset, release, {
    terms: { name: `nflverse release; data originates from ${origin}`, urls: [nflverseRepo], reviewed: REVIEWED_P12 },
    permissions: perms({}, `No license statement found for this file; the data comes from ${origin}, whose own terms may apply.`),
    obligations: { attribution: `nflverse; ${origin}`, shareAlike: false, retention: null, collectionLimits: null },
    questions: [`What license covers the ${release} release, and do ${origin}'s terms apply?`],
  });

// Sports Reference Site Terms clause 5 (read 2026-12-16): no databases or services that substitute for the site,
// and no use "supporting machine learning methods used to predict, classify, label, or score". A CC-BY
// label on the nflverse copy cannot grant rights nflverse does not hold.
const pfrDenied = (what: string): Record<Purpose, Permission> =>
  perms({
    collect: p("unresolved", `The ${what} come from Pro Football Reference; nflverse cannot relicense them.`),
    train: p("denied", "Sports Reference terms bar use supporting machine learning methods used to predict."),
    derive: p("denied", "Sports Reference terms bar databases or services built from its data."),
    displayPublic: p("denied", "Sports Reference terms bar a substitute data service."),
    commercial: p("denied", "Sports Reference sells data licenses; none held."),
    redistribute: p("denied", "Sports Reference terms bar it."),
    api: p("denied", "Sports Reference terms bar it."),
  }, `Pro Football Reference data; Sports Reference terms apply.`);

export const SOURCES: SourceEntry[] = [
  {
    id: "kalshi-markets",
    provider: "Kalshi",
    dataset: "NFL markets, quotes and settlement",
    kind: "market",
    endpoints: [{ host: "external-api.kalshi.com", pathPrefix: "/trade-api/" }],
    terms: {
      name: "Kalshi Developer Agreement v1.1 and Data Terms of Use",
      urls: ["https://kalshi-public-docs.s3.amazonaws.com/Kalshi-Developer-Agreement.pdf", "https://kalshi-public-docs.s3.amazonaws.com/Kalshi-Data-Terms-of-Use.pdf"],
      reviewed: REVIEWED_P12,
    },
    permissions: perms({
      collect: p("interpretation", "Developer Agreement section 3: API use is limited to facilitating the member's own trading. Collecting for the owner's own trading only. Kalshi support granted no extra authorization."),
      store: p("interpretation", "Section 3.1 allows storing only to facilitate the member's own trading."),
      research: p("interpretation", "The owner's own study of stored markets, to inform their own trading."),
      train: p("denied", "Data Terms of Use bar using Kalshi data for machine learning or AI. Whether that reaches API data is unsettled, so it is treated as barred."),
      derive: p("interpretation", "Numbers derived for the owner's own trading only."),
      displayPrivate: p("interpretation", "The owner only. Showing it to invited users needs Kalshi's written consent."),
      displayPublic: p("denied", "Sharing API data needs Kalshi's written consent (section 3.1)."),
      commercial: p("denied", "No commercial data license; a personal trading agreement does not grant one."),
      redistribute: p("denied", "Sharing needs written consent; sublicensing is prohibited."),
      api: p("denied", "Sublicensing the API for third-party use is prohibited."),
      ownTrading: p("conditional", "Developer Agreement section 3 allows use that facilitates your own trading. You must be a Kalshi member who accepted the agreement."),
    }),
    obligations: { ...noObligations, collectionLimits: "Kalshi may limit API access; follow published rate limits" },
    activation: { ownerAuthorization: KALSHI_AUTHORIZATION, cloudAuthorization: KALSHI_CLOUD_AUTHORIZATION, envFlag: "kalshi-markets" },
    questions: [
      "Do the Data Terms of Use (no machine learning or AI use) apply to data received through the API?",
      "Does running your own collector on Vercel and Neon stay within facilitating your own trading?",
      "Public statements that mention Kalshi need prior written approval (section 6.4).",
    ],
    implementation: ["src/lib/kalshi/index.ts", "src/lib/markets/service.ts", "src/lib/markets/persist.ts"],
  },
  ...(
    [
      ["fantasypros-projections", "FantasyPros", "Weekly projections HTML", [{ host: "www.fantasypros.com", pathPrefix: "/nfl/projections/" }], "FantasyPros legal terms, sections 4, 6, 19", ["https://www.fantasypros.com/about/legal/"], "Section 6 allows a single copy for personal use; section 19 bars commercial use."],
      ["numberfire-projections", "numberFire (FanDuel Research)", "Projection widgets HTML", [{ host: "www.numberfire.com" }], "FanDuel terms", ["https://www.fanduel.com/terms"], "Terms ban robots, spiders and scrapers without written permission."],
      ["cbs-projections", "CBS Sports", "Projection tables HTML", [{ host: "www.cbssports.com", pathPrefix: "/fantasy/football/stats/" }], "CBS Interactive terms of use", ["https://legal.paramount.com/us/en/cbsi/terms-of-use"], "Terms ban unauthorized automated gathering and storing content in a database."],
      ["rotoballer-projections", "RotoBaller", "Projection articles HTML", [{ host: "www.rotoballer.com" }], "RotoBaller Terms of Use, section 3.2", ["https://www.rotoballer.com/terms-of-use"], "Section 3.2 allows one downloaded copy for personal, noncommercial use and bars mirroring."],
      ["covers-props", "Covers", "Player props page HTML", [{ host: "www.covers.com" }], "Covers terms", ["https://www.covers.com/terms"], "Terms bar access by any means other than the site's own pages."],
      ["fftoday-projections", "FFToday", "Projections HTML (inactive code)", [{ host: "www.fftoday.com" }], "Not reviewed", ["https://www.fftoday.com/"], "Never reviewed; code is not called."],
      ["nflcom-projections", "NFL.com", "Fantasy projections (inactive code)", [{ host: "fantasy.nfl.com" }], "Not reviewed", ["https://www.nfl.com/legal/terms/"], "Never reviewed; code is not called."],
    ] as const
  ).map(([id, provider, dataset, endpoints, termsName, urls, why]): SourceEntry => ({
    id,
    provider,
    dataset,
    kind: "projection",
    endpoints: [...endpoints],
    terms: { name: termsName, urls: [...urls], reviewed: REVIEWED_1222.has(id) ? "2026-12-22" : REVIEWED_P2 },
    permissions: PERSONAL_COPY.has(id) ? personalCopy(why) : REVIEWED_1222.has(id) ? { ...restrictedOrUnread(why), collect: p("denied", why) } : restrictedOrUnread(why),
    obligations: PERSONAL_COPY.has(id) ? { ...noObligations, collectionLimits: "A few pages a day, one at a time, five seconds apart" } : noObligations,
    activation: PERSONAL_COPY.has(id) ? { ownerAuthorization: PROJECTION_AUTHORIZATION, cloudAuthorization: PROJECTION_CLOUD_AUTHORIZATION, envFlag: id } : off(id),
    questions: [`Does ${provider} allow automated collection, storage and display, and on what license?`],
    implementation: ["src/lib/model/external-projections.ts"],
  })),
  {
    id: "espn-projections",
    provider: "ESPN",
    dataset: "Fantasy player info JSON (undocumented)",
    kind: "projection",
    endpoints: [{ host: "lm-api-reads.fantasy.espn.com" }],
    terms: { name: "Disney Terms of Use, sections 2.A, 2.B, 3", urls: ["https://disneytermsofuse.com/"], reviewed: REVIEWED_P2 },
    permissions: personalOnlyBanned("Disney", "section 2.B(x)"),
    obligations: noObligations,
    activation: off("espn-projections"),
    questions: ["A licensed feed is the only path to product use."],
    implementation: ["src/lib/model/external-projections.ts"],
  },
  {
    id: "dimers-projections",
    provider: "Dimers",
    dataset: "Player projections JSON feed and HTML",
    kind: "projection",
    endpoints: [{ host: "levy-edge.statsinsider.com.au" }, { host: "www.dimers.com" }],
    terms: { name: "Dimers Terms of Service, sections 3 and 7", urls: ["https://www.dimers.com/terms-of-service"], reviewed: REVIEWED_P2 },
    permissions: personalOnlyBanned("Dimers", "sections 3 and 7"),
    obligations: noObligations,
    activation: off("dimers-projections"),
    questions: ["Would Dimers for Business license product use?"],
    implementation: ["src/lib/model/external-projections.ts"],
  },
  {
    id: "sleeper-projections",
    provider: "Sleeper",
    dataset: "Weekly projections JSON (endpoint not in public docs)",
    kind: "projection",
    endpoints: [{ host: "api.sleeper.com", pathPrefix: "/projections/" }],
    terms: { name: "Sleeper general terms and API docs", urls: ["https://support.sleeper.com/en/articles/5486620-general-terms-of-use", "https://docs.sleeper.com/"], reviewed: "2026-12-22" },
    permissions: { ...restrictedOrUnread("API docs say free for noncommercial use, but the projections endpoint is not documented."), collect: p("denied", "General terms updated 2026-12-22 ban automated access without written consent.") },
    obligations: { ...noObligations, collectionLimits: "Under about 1,000 calls a minute" },
    activation: off("sleeper-projections"),
    questions: ["Does the noncommercial API grant cover the undocumented projections endpoint?", "Price of a commercial license?"],
    implementation: ["src/lib/model/external-projections.ts"],
  },
  {
    id: "sleeper-players",
    provider: "Sleeper",
    dataset: "Players and injury status JSON",
    kind: "context",
    endpoints: [{ host: "api.sleeper.app", pathPrefix: "/v1/" }],
    terms: { name: "Sleeper API docs", urls: ["https://docs.sleeper.com/"], reviewed: REVIEWED_P2 },
    permissions: perms({
      collect: p("unresolved", "Documented read-only API, free for noncommercial use; owner has not decided whether the product counts as noncommercial."),
      research: p("interpretation", "Noncommercial API grant; owner's own local study."),
      displayPrivate: p("interpretation", "Owner on this machine only."),
      displayPublic: p("unresolved", "Noncommercial grant only."),
      commercial: p("denied", "Commercial use needs a license by email."),
      redistribute: p("denied", "No redistribution grant."),
      api: p("denied", "No redistribution grant."),
    }),
    obligations: { ...noObligations, collectionLimits: "Under about 1,000 calls a minute; players endpoint at most once a day" },
    activation: off("sleeper-players"),
    questions: ["Commercial license terms."],
    implementation: ["src/lib/nfl/pregame-injuries.ts"],
  },
  ...(
    [
      ["espn-scoreboard", "Scoreboard JSON (score ticker, slate)", "/apis/site/v2/sports/football/nfl/scoreboard", ["src/lib/nfl/live.ts"]],
      ["espn-game-summary", "Game summary and box score JSON", "/apis/site/v2/sports/football/nfl/summary", ["src/lib/nfl/live-player-stats.ts", "src/lib/model/game-projections.ts"]],
      ["espn-injuries", "Injuries JSON", "/apis/site/v2/sports/football/nfl/injuries", ["src/lib/nfl/pregame-injuries.ts"]],
      ["espn-news", "News JSON", "/apis/site/v2/sports/football/nfl/news", ["src/lib/nfl/injury-news.ts"]],
    ] as const
  ).map(([id, dataset, pathPrefix, implementation]): SourceEntry => ({
    id,
    provider: "ESPN",
    dataset,
    kind: "context",
    endpoints: [{ host: "site.api.espn.com", pathPrefix }],
    terms: { name: "Disney Terms of Use, sections 2.A, 2.B, 3", urls: ["https://disneytermsofuse.com/"], reviewed: REVIEWED_P2 },
    permissions: personalOnlyBanned("Disney", "section 2.B(x)"),
    obligations: noObligations,
    activation: off(id),
    questions: ["Owner decided (Phase 12 brief) that scoreboard calls stay off by default while permissions are unresolved."],
    implementation: [...implementation],
  })),
  {
    id: "fantasypros-injury-news",
    provider: "FantasyPros",
    dataset: "Injury news HTML",
    kind: "context",
    endpoints: [{ host: "www.fantasypros.com", pathPrefix: "/nfl/injury-news" }],
    terms: { name: "FantasyPros legal terms", urls: ["https://www.fantasypros.com/about/legal/"], reviewed: REVIEWED_P2 },
    permissions: restrictedOrUnread("Written permission needed for reproduction."),
    obligations: noObligations,
    activation: off("fantasypros-injury-news"),
    questions: ["Same as FantasyPros projections."],
    implementation: ["src/lib/nfl/injury-news.ts"],
  },
  nflverseEntry("nflverse-player-stats", "Weekly player stats (nflfastR calculate_stats on NFL play-by-play)", "stats_player", { implementation: ["src/lib/nfl/nflverse.ts", "src/lib/history/acquire.ts"], activation: authorized("nflverse-player-stats") }),
  nflverseEntry("nflverse-schedules", "Schedules and results (maintained by Lee Sharpe)", "schedules", {
    implementation: ["src/lib/nfl/nflverse.ts", "src/lib/nfl/schedule.ts", "src/lib/nfl/current-season-team.ts", "src/lib/history/acquire.ts"],
    activation: authorized("nflverse-schedules"),
    questions: ["Do rights in the underlying NFL data limit commercial use? Needs a lawyer before charging.", MARKET_FIELDS_NOTE],
  }),
  nflverseEntry("nflverse-rosters", "Season rosters (headshot URLs point at NFL images, which are not covered)", "rosters", { implementation: ["src/lib/nfl/player-visuals.ts"] }),
  nflverseEntry("nflverse-weekly-rosters", "Week-level rosters via the NFL Shield API", "weekly_rosters", { implementation: ["src/lib/history/acquire.ts"], activation: authorized("nflverse-weekly-rosters") }),
  nflverseEntry("nflverse-players", "Player identities and ID crosswalk", "players", { implementation: ["src/lib/history/acquire.ts"], activation: authorized("nflverse-players") }),
  nflverseEntry("nflverse-snap-counts", "Snap counts (Pro Football Reference, not used)", "snap_counts", {
    terms: { name: "nflverse release of Pro Football Reference data; Sports Reference Site Terms clause 5", urls: [nflverseRepo, "https://www.sports-reference.com/data_use.html"], reviewed: REVIEWED_P14 },
    permissions: pfrDenied("snap counts"),
    obligations: { attribution: "Pro Football Reference via nflverse", shareAlike: false, retention: null, collectionLimits: null },
    questions: ["Sports Reference licenses data for a fee; not pursued (no paid data)."],
  }),
  nflverseEntry("nflverse-injuries", "Official NFL injury reports (final weekly report)", "injuries", { implementation: ["src/lib/history/acquire.ts"], activation: authorized("nflverse-injuries") }),
  nflverseEntry("nflverse-depth-charts", "Depth charts (2025 and later come from ESPN; not used)", "depth_charts", {
    terms: { name: "nflverse release; NFL Data Exchange through 2024, ESPN from 2025 (nflreadr changelog)", urls: [nflverseRepo, "https://nflreadr.nflverse.com/news/index.html"], reviewed: REVIEWED_P14 },
    permissions: perms({
      research: p("interpretation", "Owner's own local study only. The current files come from ESPN, whose terms deny automated collection."),
    }, "From 2025 the files come from ESPN, whose terms ban automated extraction; a model cannot train on one era and serve on another."),
    questions: ["An NFL-sourced depth chart for 2025 and later would let a model use roles; none is published under a clear license."],
  }),
  nflverseEntry("nflverse-team-stats", "Weekly team stats (nflfastR calculate_stats)", "stats_team", { implementation: ["src/lib/history/acquire.ts"], activation: authorized("nflverse-team-stats") }),
  nflverseEntry("nflverse-pbp", "Play-by-play (nflfastR)", "pbp", {
    implementation: ["src/lib/history/acquire.ts", "src/lib/history/fields.ts"],
    activation: authorized("nflverse-pbp"),
    questions: ["Do rights in the underlying NFL data limit commercial use? Needs a lawyer before charging.", MARKET_FIELDS_NOTE],
  }),
  {
    ...nflverseEntry("nflverse-release-index", "Release file listing (names, sizes, update times) from the GitHub REST API", "index"),
    endpoints: [{ host: "api.github.com", pathPrefix: "/repos/nflverse/nflverse-data/releases" }],
    terms: { name: "GitHub REST API, unauthenticated (60 requests an hour); metadata about CC-BY-4.0 files", urls: [nflverseRepo, "https://docs.github.com/en/rest/releases/releases"], reviewed: REVIEWED_P14 },
    obligations: { attribution: null, shareAlike: false, retention: null, collectionLimits: "GitHub unauthenticated limit: 60 requests an hour" },
    activation: authorized("nflverse-release-index"),
    implementation: ["src/lib/history/acquire.ts"],
  },
  nflverseEntry("nflverse-participation", "Play participation (not used)", "pbp_participation", {
    permissions: perms({}, "Before 2023 from NFL Next Gen Stats (no license found); 2023 on from FTN under CC-BY-SA 4.0, published after each season."),
    questions: ["Which seasons are covered, and under which upstream terms?"],
  }),
  nflverseEntry("nflverse-ftn-charting", "FTN charting (not used)", "ftn_charting", {
    terms: { name: "CC-BY-SA 4.0, credit FTN Data via nflverse (nflreadr docs)", urls: [nflverseRepo, "https://cran.r-project.org/package=nflreadr"], reviewed: REVIEWED_P12 },
    permissions: perms({
      collect: p("conditional", "CC-BY-SA 4.0 release file. Activation still needs the owner."),
      store: p("conditional", "CC-BY-SA 4.0 with attribution."),
      research: p("conditional", "CC-BY-SA 4.0 with attribution."),
      train: p("unresolved", "Whether model weights trained on share-alike data must be shared alike is unsettled."),
      derive: p("unresolved", "Derived datasets may need to be released under CC-BY-SA."),
      displayPrivate: p("conditional", "With attribution."),
      displayPublic: p("conditional", "With attribution and share-alike for adapted data."),
      commercial: p("unresolved", "Allowed by CC-BY-SA, but share-alike may force derived data open."),
      redistribute: p("conditional", "Only under CC-BY-SA."),
      api: p("unresolved", "Share-alike would apply to served adaptations."),
    }),
    obligations: { attribution: "Data: FTN Data via nflverse, CC-BY-SA 4.0", shareAlike: true, retention: null, collectionLimits: null },
    questions: ["Does share-alike reach model outputs or only adapted datasets?"],
  }),
  unverifiedNflverse("nflverse-nextgen-stats", "Next Gen Stats (not wired)", "nextgen_stats", "NFL Next Gen Stats"),
  nflverseEntry("nflverse-pfr-advstats", "Pro Football Reference advanced stats (not used)", "pfr_advstats", {
    terms: { name: "nflverse release of Pro Football Reference data; Sports Reference Site Terms clause 5", urls: [nflverseRepo, "https://www.sports-reference.com/data_use.html"], reviewed: REVIEWED_P14 },
    permissions: pfrDenied("advanced stats"),
    obligations: { attribution: "Pro Football Reference via nflverse", shareAlike: false, retention: null, collectionLimits: null },
    questions: ["Sports Reference licenses data for a fee; not pursued (no paid data)."],
  }),
  {
    id: "nfl-headshots",
    provider: "NFL",
    dataset: "Player headshots at static.www.nfl.com (URLs in nflverse rosters)",
    kind: "context",
    endpoints: [{ host: "static.www.nfl.com" }],
    terms: { name: "NFL terms; photo and trademark rights belong to the league", urls: ["https://www.nfl.com/legal/terms/"], reviewed: REVIEWED_P2 },
    permissions: perms({}, "Photo rights belong to the NFL; CC-BY on the roster file does not cover them."),
    obligations: noObligations,
    activation: off("nfl-headshots"),
    questions: ["License from the NFL or an image agency, or stay on monograms (current)."],
    implementation: ["src/lib/design/teams.ts (IMAGE_RIGHTS_CLEARED = false)"],
  },
  ...(
    [
      ["open-meteo-forecast", "Weather forecast", "api.open-meteo.com"],
      ["open-meteo-geocoding", "Geocoding", "geocoding-api.open-meteo.com"],
    ] as const
  ).map(([id, dataset, host]): SourceEntry => ({
    id,
    provider: "Open-Meteo",
    dataset,
    kind: "context",
    endpoints: [{ host }],
    terms: { name: "Open-Meteo terms: free API non-commercial; data CC BY 4.0", urls: ["https://open-meteo.com/en/terms", "https://open-meteo.com/en/pricing"], reviewed: REVIEWED_P12 },
    permissions: perms({
      collect: p("conditional", "Free API for non-commercial use within limits; activation still needs the owner."),
      store: p("conditional", "Data CC BY 4.0 with attribution."),
      research: p("conditional", "Data CC BY 4.0 with attribution."),
      train: p("conditional", "Data CC BY 4.0 with attribution."),
      derive: p("conditional", "Data CC BY 4.0 with attribution."),
      displayPrivate: p("conditional", "With attribution."),
      displayPublic: p("conditional", "With attribution, while the product is non-commercial."),
      commercial: p("denied", "Commercial use of the free API needs a paid subscription."),
      redistribute: p("conditional", "CC BY 4.0 data with attribution."),
      api: p("unresolved", "Serving weather through a commercial API needs the paid plan."),
    }),
    obligations: { attribution: "Weather data by Open-Meteo.com, CC BY 4.0", shareAlike: false, retention: null, collectionLimits: "Under 10,000 calls a day, 5,000 an hour, 600 a minute" },
    activation: off(id),
    questions: ["Weather terms are off in model v21; is weather needed at all before a paid plan?"],
    implementation: ["src/lib/weather/index.ts"],
  })),
  {
    id: "resend-email",
    provider: "Resend",
    dataset: "Transactional email (password reset). Not a data source.",
    kind: "service",
    endpoints: [{ host: "api.resend.com" }],
    terms: { name: "Resend terms", urls: ["https://resend.com/legal/terms-of-service"], reviewed: null },
    permissions: perms(
      {
        collect: p("unresolved", "Outbound email service; needs an account the owner has not configured."),
      },
      "Not a data source; no data is collected from it.",
    ),
    obligations: noObligations,
    activation: off("resend-email"),
    questions: ["Which sender domain and plan (free tier) will the owner use?"],
    implementation: ["src/lib/auth.ts", "src/lib/mail.ts"],
  },
];

registerSources(SOURCES);

export function sourceById(id: string): SourceEntry | undefined {
  return lookupSource(id);
}
