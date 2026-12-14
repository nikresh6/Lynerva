"use client";

import { usePathname } from "next/navigation";
import {
  Activity,
  BarChart3,
  Database,
  Layers3,
  Radio,
  Trophy,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { AccountMenu } from "./account-menu";
import { ThemeToggle } from "./theme-toggle";
import "./site-header.css";
import {
  ScoreTicker,
  useTickerGames,
} from "./score-ticker";

const desktopLinks = [
  ["Home", "/", BarChart3],
  ["Live", "/live", Radio],
  ["Builder", "/builder", Layers3],
  ["Results", "/results", Trophy],
  ["Sources", "/sources", Database],
  ["Tracker", "/tracker", Activity],
] as const;

const mobileLinks = desktopLinks.filter(
  ([, href]) => href !== "/sources",
);

export function SiteHeader() {
  const pathname = usePathname();
  const tickerGames = useTickerGames();

  return (
    <>
      <header className="hm-site-header sticky top-0 z-40 border-b bg-[var(--header)] backdrop-blur-2xl">
        <div className="mx-auto max-w-[1480px] px-4 sm:px-6 lg:px-8">
          <div className="hm-header-row">
          <a
            href="/"
            className="hm-header-brand group inline-flex items-center gap-2.5 font-semibold"
          >
            <span className="relative grid size-7 place-items-center rounded-[9px] border bg-surface shadow-[inset_0_1px_0_rgb(255_255_255/0.06)]">
              <span className="absolute inset-[5px] rotate-45 rounded-[3px] border border-accent/45" />
              <span className="size-1.5 rounded-full bg-accent shadow-[0_0_10px_var(--accent-glow)]" />
            </span>
            HUDDLEMARK
          </a>

          <nav
            className="hm-header-nav items-center gap-1"
            aria-label="Primary navigation"
          >
            {desktopLinks.map(([label, href]) => {
              const active = pathname === href;
              return (
                <a
                  key={href}
                  href={href}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "relative rounded-lg px-3 py-1.5 text-[13px] transition-colors",
                    active
                      ? "bg-accent-bg text-accent"
                      : "text-muted hover:bg-surface hover:text-foreground",
                  )}
                >
                  {label}
                  {active ? (
                    <span className="absolute inset-x-3 -bottom-[9px] h-0.5 rounded-full bg-accent" />
                  ) : null}
                </a>
              );
            })}
          </nav>

          <div className="hm-header-actions ml-auto flex shrink-0 items-center gap-1.5">
            <a
              href="/sources"
              aria-label="Projection sources"
              className={cn(
                "grid size-9 place-items-center rounded-lg text-muted transition-colors hover:bg-surface hover:text-foreground hm-header-source",
                pathname === "/sources" && "bg-accent-bg text-accent",
              )}
            >
              <Database className="size-4" />
            </a>
            <ThemeToggle />
            <AccountMenu />
          </div>
          </div>
        </div>
        {tickerGames.length > 0 && <div className="hm-header-ticker"><ScoreTicker games={tickerGames} /></div>}
      </header>

      <nav
        className="hm-header-mobile mobile-nav-shell fixed inset-x-0 bottom-0 z-50 grid min-h-[64px] grid-cols-5 border-t px-2 pt-1.5 pb-[max(6px,env(safe-area-inset-bottom))] sm:hidden"
        aria-label="Mobile navigation"
      >
        {mobileLinks.map(([label, href, Icon]) => {
          const active = pathname === href;
          return (
            <a
              key={href}
              href={href}
              aria-current={active ? "page" : undefined}
              className="mobile-nav-item flex min-w-0 flex-col items-center justify-center gap-1 rounded-xl text-[9px] font-medium text-muted"
            >
              <Icon className="size-[17px]" strokeWidth={active ? 2.3 : 1.8} />
              <span className="truncate">{label}</span>
            </a>
          );
        })}
      </nav>
    </>
  );
}
