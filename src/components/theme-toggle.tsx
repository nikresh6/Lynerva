"use client";

import { Moon, Sun } from "lucide-react";
import type { MouseEvent } from "react";

export function ThemeToggle() {
  function toggleTheme(event: MouseEvent<HTMLButtonElement>) {
    const root = document.documentElement;
    const next = !root.classList.contains("dark");
    const apply = () => {
      root.classList.toggle("dark", next);
      try { localStorage.setItem("lynerva-theme", next ? "dark" : "light"); } catch {}
    };
    const doc = document as Document & { startViewTransition?: (update: () => void) => { finished: Promise<void> } };
    if (!doc.startViewTransition || matchMedia("(prefers-reduced-motion: reduce)").matches) {
      apply();
      return;
    }
    if (root.classList.contains("hm-theme-changing")) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const x = bounds.left + bounds.width / 2;
    const y = bounds.top + bounds.height / 2;
    const radius = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
    root.style.setProperty("--hm-theme-x", x + "px");
    root.style.setProperty("--hm-theme-y", y + "px");
    root.style.setProperty("--hm-theme-radius", radius + "px");
    root.classList.add("hm-theme-changing");
    const cleanup = () => root.classList.remove("hm-theme-changing");
    try {
      void doc.startViewTransition(apply).finished.then(cleanup, cleanup);
    } catch {
      cleanup();
      apply();
    }
  }

  return (
    <button
      type="button"
      onClick={toggleTheme}
      className="grid size-8 place-items-center rounded-md text-muted transition-colors hover:bg-surface hover:text-foreground"
      aria-label="Toggle color theme"
    >
      <Moon size={16} strokeWidth={1.7} className="dark:hidden" />
      <Sun size={16} strokeWidth={1.7} className="hidden dark:block" />
    </button>
  );
}
