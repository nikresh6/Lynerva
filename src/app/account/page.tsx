import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { AccountPanel } from "@/components/account-panel";
import { PageHeading } from "@/components/page-heading";
import { getAuth } from "@/lib/auth";

export const metadata: Metadata = { title: "Account" };
export const dynamic = "force-dynamic";

export default async function AccountPage() {
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (!session?.user) redirect("/sign-in");

  return (
    <>
      <PageHeading title="Account" />
      <AccountPanel name={session.user.name} email={session.user.email} />
      <a href="/saved" className="mx-auto mt-4 block max-w-2xl rounded-xl border bg-surface p-4 text-sm">Private saved research</a>
      <a href="/app-settings" className="mt-4 block rounded-xl border bg-surface p-4 text-sm">Install app and manage research notifications</a>
    </>
  );
}
