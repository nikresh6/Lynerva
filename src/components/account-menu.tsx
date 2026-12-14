"use client";

import { UserRound } from "lucide-react";
import { useSession } from "@/lib/auth-client";

export function AccountMenu() {
  const { data, isPending } = useSession();
  if (isPending) return <div className="size-8 rounded-full bg-border" aria-hidden />;
  if (!data?.user) {
    return (
      <div className="hm-account-actions flex items-center gap-2"><a href="/sign-up" className="hm-create-account rounded-md bg-accent-bg px-3 py-2 text-xs font-semibold text-accent">Create account</a><a href="/sign-in" className="rounded-md border bg-surface px-3 py-1.5 text-xs font-medium transition-colors hover:border-border-strong">
        Sign in
      </a></div>
    );
  }
  return (
    <a href="/account" className="grid size-8 place-items-center rounded-full border bg-surface text-muted transition-colors hover:border-border-strong hover:text-foreground" aria-label="Account" title={data.user.email}>
      <UserRound size={15} strokeWidth={1.7} />
    </a>
  );
}
