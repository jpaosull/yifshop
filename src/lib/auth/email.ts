// Outbound transactional email (sign-in links and order emails). Resend in production; in development with no
// RESEND_API_KEY the message (including the link) is printed to the server console instead.
import { Resend } from "resend";
import { env } from "@/lib/security/env";
import { shop } from "@/shop.config";

export type OutboundEmail = {
  to: string;
  subject: string;
  text: string;
  html: string;
  /** Extra headers, e.g. List-Unsubscribe on marketing email. */
  headers?: Record<string, string>;
};

export type EmailSender = (msg: OutboundEmail) => Promise<void>;

function escapeHtml(s: string): string {
  return s.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
  );
}

export const sendEmail: EmailSender = async (msg) => {
  const key = env.resendApiKey();
  if (!key) {
    if (env.isProd()) throw new Error("RESEND_API_KEY must be set in production");
    const extra = Object.entries(msg.headers ?? {})
      .map(([k, v]) => `${k}: ${v}\n`)
      .join("");
    console.info(`\n[email:dev] to=${msg.to} subject="${msg.subject}"\n${extra}${msg.text}\n`);
    return;
  }
  const resend = new Resend(key);
  const { error } = await resend.emails.send({
    from: env.emailFrom(),
    to: msg.to,
    subject: msg.subject,
    text: msg.text,
    html: msg.html,
    ...(msg.headers ? { headers: msg.headers } : {}),
  });
  if (error) throw new Error(`Resend failed: ${error.name}`);
};

export function signInLinkEmail(opts: {
  to: string;
  url: string;
  audience: "customer" | "admin";
  minutes: number;
}): OutboundEmail {
  const who = opts.audience === "admin" ? `the ${shop.name} admin` : shop.name;
  const subject = opts.audience === "admin" ? "Your admin sign-in link" : "Your sign-in link";
  const text = `Use this link to sign in to ${who}. It works once and expires in ${opts.minutes} minutes.\n\n${opts.url}\n\nIf you didn't ask for this, you can ignore this email.`;
  const html = `<p>Use this link to sign in to ${escapeHtml(who)}. It works once and expires in ${opts.minutes} minutes.</p><p><a href="${escapeHtml(opts.url)}">Sign in</a></p><p>If you didn't ask for this, you can ignore this email.</p>`;
  return { to: opts.to, subject, text, html };
}
