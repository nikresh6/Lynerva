"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Clock3,
  ReceiptText,
  ShieldCheck,
  X,
} from "lucide-react";
import type { WeeklyScorecard } from "@/lib/model/scorecard";
import {auditScorecard} from "@/lib/model/research-audit";
import Link from "next/link";
import {reportRef,reportPath} from "@/lib/research/public-report";
import { cn } from "@/lib/utils";

function percent(value: number) {
  return `${(value / 100).toFixed(1)}%`;
}

function money(value: number) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    signDisplay: "exceptZero",
  }).format(value);
}

function shortTime(value: string) {
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(value));
}

function EquityCurve({ week }: { week: WeeklyScorecard }) {
  const settled = week.picks.filter(
    (pick) => pick.profitOnTen !== null,
  );
  if (!settled.length) {
    return (
      <div className="grid min-h-44 place-items-center rounded-2xl border bg-background p-6 text-center">
        <div>
          <Clock3 className="mx-auto size-5 text-muted" />
          <p className="mt-3 text-sm font-semibold">Waiting for final results</p>
          <p className="mt-1 text-xs text-muted">The line appears as picks settle.</p>
        </div>
      </div>
    );
  }

  const cumulative = [0];
  for (const pick of settled) {
    cumulative.push(cumulative.at(-1)! + (pick.profitOnTen ?? 0));
  }
  const minimum = Math.min(...cumulative, 0);
  const maximum = Math.max(...cumulative, 0);
  const range = Math.max(1, maximum - minimum);
  const points = cumulative
    .map((value, index) => {
      const x = (index / Math.max(1, cumulative.length - 1)) * 100;
      const y = 82 - ((value - minimum) / range) * 64;
      return `${x},${y}`;
    })
    .join(" ");
  const positive = cumulative.at(-1)! >= 0;

  return (
    <div className="rounded-2xl border bg-background p-4">
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="text-[9px] font-semibold uppercase tracking-[0.1em] text-faint">Hypothetical bankroll</p>
          <p className="mt-1 text-xs text-muted">$10 on every settled pick</p>
        </div>
        <p className={cn("text-xl font-semibold tabular", positive ? "text-positive" : "text-negative")}>
          {money(week.profitOnTen)}
        </p>
      </div>
      <svg
        viewBox="0 0 100 92"
        preserveAspectRatio="none"
        className="mt-4 h-36 w-full overflow-visible"
        role="img"
        aria-label={`Cumulative hypothetical profit ${money(week.profitOnTen)}`}
      >
        <line x1="0" x2="100" y1={82 - ((0 - minimum) / range) * 64} y2={82 - ((0 - minimum) / range) * 64} stroke="var(--border)" strokeWidth="0.7" />
        <polyline
          fill="none"
          stroke={positive ? "var(--positive)" : "var(--negative)"}
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
          points={points}
        />
      </svg>
    </div>
  );
}

export function ResultsDashboard({ weeks: initialWeeks }: { weeks: WeeklyScorecard[] }) {
  const [weeks, setWeeks] = useState(initialWeeks);
  const [refreshDelayed, setRefreshDelayed] = useState(false);
  const [selectedKey, setSelectedKey] = useState(weeks[0]?.key ?? "");
  const previousNewestKey = useRef(weeks[0]?.key ?? "");

  useEffect(() => {
    let disposed = false;
    let request: AbortController | null = null;
    let nextAttempt = 0;
    let failures = 0;
    const refresh = async () => {
      if (disposed || request || document.visibilityState !== "visible" || Date.now() < nextAttempt) return;
      const controller = new AbortController();
      request = controller;
      const timeout = window.setTimeout(() => controller.abort(), 10_000);
      try {
        const response = await fetch("/api/results/scorecard", { signal: controller.signal });
        if (!response.ok) throw new Error("Scorecard unavailable");
        const body = await response.json() as { weeks?: WeeklyScorecard[] };
        if (!Array.isArray(body.weeks) || !body.weeks.length) throw new Error("Empty scorecard");
        if (!disposed) setWeeks(current => JSON.stringify(current) === JSON.stringify(body.weeks) ? current : body.weeks!);
        if (!disposed) setRefreshDelayed(false);
        failures = 0;
        nextAttempt = Date.now() + 30_000;
      } catch {
        if (!disposed) setRefreshDelayed(true);
        failures++;
        nextAttempt = Date.now() + Math.min(180_000, 30_000 * 2 ** Math.min(failures, 3));
      } finally {
        window.clearTimeout(timeout);
        request = null;
      }
    };
    const timer = window.setInterval(() => { if(document.visibilityState === "visible") void refresh(); }, 120_000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      disposed = true;
      request?.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);

  useEffect(() => {
    const newest = weeks[0]?.key ?? "";
    if (newest !== previousNewestKey.current) {
      if (selectedKey === previousNewestKey.current) setSelectedKey(newest);
      previousNewestKey.current = newest;
    }
  }, [selectedKey, weeks]);
  const selectedIndex = Math.max(
    0,
    weeks.findIndex((week) => week.key === selectedKey),
  );
  const week = weeks[selectedIndex];
  const audit=useMemo(()=>week?auditScorecard(week):null,[week]);
  const record = week ? `${week.hits}–${week.misses}` : "—";
  const modernCard = (week?.expectedPicks ?? 10) === 15;
  const hasSlated = week?.picks.some((pick) => pick.trackingStatus === "slated") ?? false;
  const settledRate = week?.settled
    ? week.hits / week.settled
    : 0;
  const evidenceCopy = useMemo(() => {
    if (!week) return "Nothing is being counted before the answer exists.";
    if (week.recoveryNote) {
      return "Week 3 includes recovered picks reconstructed from pregame signals after the database outage. They are labeled below and kept out of model learning.";
    }
    if (week.outageSlots?.length) {
      return "Week 3 is being shown as an audit record. Missing locks stay visibly missing and do not affect the record or ROI.";
    }
    if (week.settled === 0 && hasSlated) {
      return "Pregame picks are quality-checked and can change until the five-minute lock. Missing slots stay empty rather than being filled with weak bets. No results or ROI are counted yet.";
    }
    if (week.settled === 0) return "Nothing is being counted before the answer exists.";
    if (hasSlated) return "Locked picks remain permanent. New pregame candidates may change until their kickoff windows; only graded bets count toward ROI.";
    if (week.settled < week.picks.length) {
      return `${week.picks.length - week.settled} pick${week.picks.length - week.settled === 1 ? "" : "s"} still waiting. ROI uses settled picks only.`;
    }
    return "Every pick on this card has a final result.";
  }, [week, hasSlated]);

  if (!week) {
    return (
      <div className="space-y-6">
        <section className="results-hero rounded-[28px] border bg-surface p-6 sm:p-10">
          <div className="grid size-11 place-items-center rounded-2xl border bg-background text-accent">
            <ReceiptText className="size-5" />
          </div>
          <h1 className="mt-6 max-w-3xl text-4xl font-semibold tracking-[-0.045em] sm:text-6xl">
            The receipts will live here.
          </h1>
          <p className="mt-4 max-w-xl text-sm leading-6 text-muted">
            Huddlemark has not settled a frozen pregame scorecard yet. The background worker checks completed games and recovers delayed settlements. Opening this page reads saved results.
          </p>
        </section>
        <div className="rounded-2xl border bg-surface p-5 text-xs leading-5 text-muted">
          No cherry-picked demo data is shown. This page stays empty until real, timestamped predictions receive real outcomes.
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <section className="results-hero overflow-hidden rounded-[28px] border bg-surface p-5 sm:p-8 lg:p-10">
        <div className="flex flex-col gap-8 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <div className="inline-flex items-center gap-2 rounded-full border bg-background px-3 py-1.5 text-[10px] font-semibold uppercase tracking-[0.12em] text-muted">
              <ShieldCheck className="size-3.5 text-positive" />
              {hasSlated ? "Upcoming picks are provisional" : "Frozen before the result"}
            </div>
            <h1 className="mt-5 max-w-3xl text-4xl font-semibold tracking-[-0.045em] sm:text-6xl">
              How did the model actually do?
            </h1>
            <p className="mt-4 max-w-2xl text-sm leading-6 text-muted sm:text-base">
              {modernCard
                ? "The weekly card targets up to 15 quality-checked picks: 2 TNF, 8 Sunday noon, 3 Sunday late, 1 SNF and 1 MNF. Weak or stale candidates leave slots unfilled. Picks freeze five minutes before kickoff."
                : "Historical 10-pick cards remain unchanged: 1 TNF, 4 Sunday noon, 3 Sunday late, 1 SNF, and 1 MNF."}
            </p>
            <p className="mt-2 text-[10px] text-faint">
              Frozen historical results stay permanent. Upcoming selections are published by the scheduled worker; this page checks saved results.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={selectedIndex >= weeks.length - 1}
              onClick={() => setSelectedKey(weeks[selectedIndex + 1]!.key)}
              className="grid size-10 place-items-center rounded-xl border bg-background text-muted disabled:opacity-30"
              aria-label="Older week"
            >
              <ChevronLeft className="size-4" />
            </button>
            <div className="min-w-36 rounded-xl border bg-background px-4 py-2.5 text-center">
              <p className="text-[9px] uppercase tracking-[0.1em] text-faint">Scorecard</p>
              <p className="mt-0.5 text-sm font-semibold">{week.label}</p>
            </div>
            <button
              type="button"
              disabled={selectedIndex === 0}
              onClick={() => setSelectedKey(weeks[selectedIndex - 1]!.key)}
              className="grid size-10 place-items-center rounded-xl border bg-background text-muted disabled:opacity-30"
              aria-label="Newer week"
            >
              <ChevronRight className="size-4" />
            </button>
          </div>
        </div>
      </section>

      <div className="flex flex-wrap gap-2"><Link href="/research" prefetch={false} className="rounded-lg border bg-surface px-4 py-2 text-sm">Public research archive</Link>{reportRef("week",week.key)?<Link href={reportPath({kind:"week",key:week.key})} prefetch={false} className="rounded-lg border bg-surface px-4 py-2 text-sm">Share weekly research</Link>:null}</div>
      {refreshDelayed ? <p role="status" className="rounded-xl border bg-surface p-3 text-xs text-muted">Refresh delayed. Showing the last verified scorecard; retrying automatically.</p> : null}
      <section className="grid grid-cols-2 gap-3 lg:grid-cols-4" aria-label="Weekly scorecard summary">
        {[
          ["Record", record, week.settled ? settledRate : null],
          ["Settled", `${week.settled}/${week.expectedPicks ?? week.picks.length}`, null],
          ["Profit", money(week.profitOnTen), week.profitOnTen],
          ["ROI", week.settled ? `${(week.roi * 100).toFixed(1)}%` : "Waiting", week.settled ? week.roi : null],
        ].map(([label, value, tone]) => (
          <div key={String(label)} className="rounded-2xl border bg-surface p-4 sm:p-5">
            <p className="text-[9px] font-semibold uppercase tracking-[0.1em] text-faint">{label}</p>
            <p className={cn(
              "mt-3 text-2xl font-semibold tabular sm:text-3xl",
              typeof tone === "number" && tone > 0 ? "text-positive" : "",
              typeof tone === "number" && tone < 0 ? "text-negative" : "",
            )}>
              {value}
            </p>
          </div>
        ))}
      </section>

      {week.outageSlots?.length ? (
        <section className="rounded-2xl border bg-surface p-5 sm:p-6">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <p className="eyebrow">Week 3 outage record</p>
              <h2 className="mt-1 text-2xl font-semibold tracking-[-0.03em]">
                Missing picks stay missing.
              </h2>
            </div>
            <p className="max-w-xl text-xs leading-5 text-muted">
              The results page preserves what can be proven from the production logs. It does not recreate picks after outcomes are known.
            </p>
          </div>
          <div className="mt-5 grid gap-3 md:grid-cols-2">
            {week.outageSlots.map((item) => (
              <div key={item.slot} className="rounded-xl border bg-background p-4">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <p className="text-[9px] font-semibold uppercase tracking-[0.1em] text-faint">{item.slot}</p>
                    <p className="mt-1 text-sm font-semibold">
                      {item.count} {item.count === 1 ? "slot" : "slots"}
                    </p>
                  </div>
                  <span className={cn(
                    "rounded-full px-2 py-1 text-[9px] font-bold uppercase tracking-[0.08em]",
                    item.status === "legacy_locked"
                      ? "bg-positive-bg text-positive"
                      : "bg-background text-muted",
                  )}>
                    {item.status === "legacy_locked" ? "Locked in legacy DB" : "Not locked"}
                  </span>
                </div>
                <p className="mt-3 text-xs leading-5 text-muted">{item.detail}</p>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {week.recoveryNote ? (
        <div className="rounded-2xl border bg-surface p-4 text-xs leading-5 text-muted">
          <span className="font-semibold text-foreground">Recovered Week 3 card:</span>{" "}
          {week.recoveryNote}
        </div>
      ) : null}

      {audit?<section className="rounded-2xl border bg-surface p-5"><p className="eyebrow">Research audit</p><h2 className="mt-2 text-lg font-semibold">Frozen evidence versus recovered records</h2>
       <div className="mt-4 grid gap-3 sm:grid-cols-2">{([{label:"Frozen",s:audit.frozen},{label:"Recovered",s:audit.recovered}]).map(({label,s})=><div key={label} className="rounded-xl border p-3"><h3 className="font-medium text-sm">{label} · {s.total} records</h3><p className="mt-2 text-xs text-muted">{s.metrics.count} date-valid binary observations · {s.pending} pending · {s.excluded} excluded</p><p className="mt-2 text-xs">Expected hits {s.metrics.expectedHits.toFixed(1)} · observed {s.metrics.hits}</p><p className="mt-1 text-xs text-muted">Brier {s.metrics.brier?.toFixed(3)??"Unavailable"} · log loss {s.metrics.logLoss?.toFixed(3)??"Unavailable"}</p><p className="mt-1 text-xs text-muted">Over {s.sideCounts.over} · under {s.sideCounts.under} · other {s.sideCounts.other}</p>{Math.abs(s.grossDifference)>.01?<p className="mt-2 text-xs text-muted">Accounting discrepancy detected; original record retained.</p>:null}</div>)}</div>
       <p className="mt-3 text-xs text-muted">{audit.unfilled} slots not frozen · {audit.previews} previews excluded · {audit.unknown} unknown provenance · {audit.duplicates} duplicates excluded. Recovered records are descriptive only. Small selected samples do not establish an edge.</p><p className="mt-2 text-xs text-muted">Historical returns are gross hypothetical figures. Fees, fillability and actual execution are unverified.</p></section>:null}
      <section className="grid gap-4 lg:grid-cols-[0.8fr_1.2fr]">
        <EquityCurve week={week} />
        <div className="rounded-2xl border bg-surface p-5">
          <p className="eyebrow">What this means</p>
          <h2 className="mt-2 text-xl font-semibold tracking-[-0.025em]">
            A result, not a victory lap
          </h2>
          <p className="mt-3 text-sm leading-6 text-muted">{evidenceCopy}</p>
          <div className="mt-5 grid gap-3 sm:grid-cols-2">
            <div className="rounded-xl bg-background p-4">
              <p className="text-[9px] uppercase tracking-[0.08em] text-faint">Profit rule</p>
              <p className="mt-2 text-xs leading-5">A fixed $10 at the frozen executable price. No hindsight sizing.</p>
            </div>
            <div className="rounded-xl bg-background p-4">
              <p className="text-[9px] uppercase tracking-[0.08em] text-faint">Selection rule</p>
              <p className="mt-2 text-xs leading-5">{modernCard
                ? "Up to 2 TNF, 8 Sunday noon, 3 Sunday late, 1 SNF and 1 MNF. Picks must pass minimum evidence, price and reliability gates. Once locked, every pick is retained."
                : "1 TNF, 4 Sunday noon, 3 Sunday late, 1 SNF, and 1 MNF. Locked historical picks never change."}</p>
            </div>
          </div>
        </div>
      </section>

      <section>
        <div className="mb-4">
          <p className="eyebrow">The full card</p>
          <h2 className="mt-1 text-2xl font-semibold tracking-[-0.03em]">{hasSlated ? "Live shortlist and locked picks" : "Every pick stays visible."}</h2>
        </div>
        <div className="grid gap-3 lg:grid-cols-2">
          {week.picks.map((pick) => (
            <article key={pick.id} className="rounded-2xl border bg-surface p-4 sm:p-5">
              <div className="flex items-start gap-3">
                <span className="grid size-8 shrink-0 place-items-center rounded-full border bg-background text-xs font-bold">{pick.rank}</span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded-full border bg-background px-2 py-1 text-[9px] font-bold uppercase tracking-[0.08em] text-muted">
                      {pick.slot}
                    </span>
                    {pick.reconstructed ? (
                      <span
                        className="rounded-full border bg-background px-2 py-1 text-[9px] font-bold uppercase tracking-[0.08em] text-muted"
                        title={pick.recoverySource}
                      >
                        Recovered
                      </span>
                    ) : null}
                    <span className={cn(
                      "inline-flex items-center gap-1 rounded-full px-2 py-1 text-[9px] font-bold uppercase tracking-[0.08em]",
                      pick.result === "hit"
                        ? "bg-positive-bg text-positive"
                        : pick.result === "miss"
                          ? "bg-negative-bg text-negative"
                          : "bg-background text-muted",
                    )}>
                      {pick.result === "hit" ? <Check className="size-3" /> : pick.result === "miss" ? <X className="size-3" /> : <Clock3 className="size-3" />}
                      {pick.trackingStatus === "slated" ? "Slated" : pick.result}
                    </span>
                    <span className="text-[9px] text-faint">
                      {pick.reconstructed ? "Recovered cutoff" : pick.trackingStatus === "slated" ? "Projected" : "Frozen"} {shortTime(pick.frozenAt)}
                    </span>
                  </div>
                  <h3 className="mt-2 text-sm font-semibold leading-5">{pick.title}</h3>
                  <p className="mt-1 truncate text-[10px] text-faint">{pick.context}</p>
                </div>
                <div className="text-right">
                  <p className={cn(
                    "text-sm font-semibold tabular",
                    (pick.profitOnTen ?? 0) > 0 ? "text-positive" : "",
                    (pick.profitOnTen ?? 0) < 0 ? "text-negative" : "",
                  )}>
                    {pick.profitOnTen === null ? "—" : money(pick.profitOnTen)}
                  </p>
                  <p className="mt-1 text-[8px] uppercase tracking-[0.08em] text-faint">$10 stake</p>
                </div>
              </div>
              <div className="mt-4 grid grid-cols-3 gap-2 rounded-xl bg-background p-3">
                <div>
                  <p className="text-[8px] uppercase tracking-[0.08em] text-faint">Model</p>
                  <p className="mt-1 text-xs font-semibold tabular">{percent(pick.probabilityBps)}</p>
                </div>
                <div>
                  <p className="text-[8px] uppercase tracking-[0.08em] text-faint">Price</p>
                  <p className="mt-1 text-xs font-semibold tabular">{percent(pick.executablePriceBps)}</p>
                </div>
                <div>
                  <p className="text-[8px] uppercase tracking-[0.08em] text-faint">Score</p>
                  <p className="mt-1 text-xs font-semibold tabular">{pick.score.toFixed(0)}</p>
                </div>
              </div>
            </article>
          ))}
        </div>
      </section>

      <p className="rounded-2xl border bg-surface p-4 text-[11px] leading-5 text-muted">
        Hypothetical returns exclude taxes and assume the frozen ask was fillable for $10. Slated picks are not locked bets and can change before kickoff. This is a model audit, not a promise of profit or a recommendation to wager.
      </p>
    </div>
  );
}
