import "server-only";
import { z } from "zod";
import { guardedFetch } from "@/lib/network-guard";
import { rawMarketSchema, SERIES, type RawMarket } from "@/lib/desk/contracts";

const BASE = "https://external-api.kalshi.com/trade-api/v2/markets";
const page = z.object({ markets: z.array(rawMarketSchema), cursor: z.string().nullish() });
/** A cloud machine gets answers so fast that a short pause ran into Kalshi's limit (429) on two lists of twelve. */
const PAUSE_MS = 700;
/** Asked to slow down: one longer wait, then one more try. After that the list is named in `gaps`. */
const SLOW_DOWN_MS = 4_000;
const TICKERS_PER_REQUEST = 100;
const pause = (ms = PAUSE_MS) => new Promise((done) => setTimeout(done, ms));

async function read(params: Record<string, string>, again = true): Promise<z.infer<typeof page>> {
  const url = new URL(BASE);
  for (const [k, v] of Object.entries(params)) if (v) url.searchParams.set(k, v);
  const response = await guardedFetch(url.toString(), { cache: "no-store", headers: { Accept: "application/json" }, signal: AbortSignal.timeout(10_000) });
  if (response.status === 429 && again) { await pause(SLOW_DOWN_MS); return read(params, false); }
  if (!response.ok) throw new Error(`Kalshi returned ${response.status}`);
  return page.parse(await response.json());
}

/** Every open NFL contract we can price. A series that fails is named in `gaps`, never silently dropped. */
export async function fetchDeskMarkets(): Promise<{ markets: RawMarket[]; gaps: string[] }> {
  const markets: RawMarket[] = [], gaps: string[] = [];
  for (const series of Object.keys(SERIES)) {
    try {
      let cursor = "";
      const found: RawMarket[] = [];
      do {
        const next = await read({ status: "open", series_ticker: series, mve_filter: "exclude", limit: "1000", cursor });
        found.push(...next.markets);
        cursor = next.cursor ?? "";
        await pause();
      } while (cursor);
      markets.push(...found);
    } catch (error) {
      console.warn(`[desk] ${series} not read:`, error instanceof Error ? error.message : "unknown");
      gaps.push(series);
    }
  }
  return { markets, gaps };
}

/** Current state of named contracts, open or settled. */
export async function fetchDeskTickers(tickers: readonly string[]): Promise<RawMarket[]> {
  const out: RawMarket[] = [];
  for (let i = 0; i < tickers.length; i += TICKERS_PER_REQUEST) {
    out.push(...(await read({ tickers: tickers.slice(i, i + TICKERS_PER_REQUEST).join(","), limit: "1000" })).markets);
    await pause();
  }
  return out;
}
