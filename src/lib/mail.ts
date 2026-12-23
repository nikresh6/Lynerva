import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { activationState } from "@/lib/governance/registry";
import { sourceById } from "@/lib/governance/sources";

export type ResetMail = { to: string; url: string; token: string };
export type Mailer = { kind: "local-file" | "resend" | "none"; sendReset(mail: ResetMail): Promise<void> };
type Env = Record<string, string | undefined>;

const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/**
 * Picks how password-reset mail leaves the app.
 * Development and tests: a JSON file per message in .huddlemark-local/mail (owner-only permissions). Nothing is sent.
 * Production: Resend only after the owner records authorization for resend-email in the registry, lists it in
 * HUDDLEMARK_SOURCES and sets RESEND_API_KEY and EMAIL_FROM. Otherwise nothing is sent, silently, so the reset
 * response never reveals whether an address has an account.
 */
export function resetMailer(env: Env = process.env): Mailer {
  if (env.NODE_ENV !== "production") {
    const dir = resolve(env.HUDDLEMARK_MAIL_DIR || join(process.cwd(), ".huddlemark-local", "mail"));
    return {
      kind: "local-file",
      async sendReset(mail) {
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        const name = `${new Date().toISOString().replace(/[:.]/g, "-")}-reset.json`;
        writeFileSync(join(dir, name), JSON.stringify({ transport: "local-file", to: mail.to, url: mail.url, writtenAt: new Date().toISOString() }, null, 2), { mode: 0o600 });
      },
    };
  }
  const entry = sourceById("resend-email");
  const ready = entry && activationState(entry, env).active && env.RESEND_API_KEY && env.EMAIL_FROM;
  if (!ready) {
    return {
      kind: "none",
      async sendReset() {
        console.warn("Password reset email not sent: email delivery is not activated.");
      },
    };
  }
  const apiKey = env.RESEND_API_KEY!;
  const from = env.EMAIL_FROM!;
  return {
    kind: "resend",
    async sendReset(mail) {
      const { Resend } = await import("resend");
      const { error } = await new Resend(apiKey).emails.send({
        from,
        to: mail.to,
        subject: "Reset your Huddlemark password",
        text: `Reset your Huddlemark password: ${mail.url}\n\nThis link expires in one hour and works once. If you did not request it, you can ignore this email.`,
        html: `<p>Reset your Huddlemark password using the link below.</p><p><a href="${escapeHtml(mail.url)}">Reset password</a></p><p>This link expires in one hour and works once. If you did not request it, you can ignore this email.</p>`,
      });
      // The provider's message can echo the address; log only that it failed.
      if (error) console.error("Password reset email failed at the provider.");
    },
  };
}
