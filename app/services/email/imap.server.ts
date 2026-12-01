import dns from "node:dns/promises";
import net from "node:net";
import { ImapFlow } from "imapflow";
import nodemailer from "nodemailer";
import { EmailConnectError } from "./errors.server";
import type { FetchedMail } from "./mail-types";
import { subjectThreadKey } from "./mail-types";

export type ImapCredentials = {
  type: "imap";
  email: string;
  username: string;
  password: string;
  imapHost: string;
  imapPort: number;
  imapSecure: boolean;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
};

const IMAP_PORTS = [993, 143];
const SMTP_PORTS = [465, 587];

// ---- Rate limit (in-memory, per shop). Multi-server deploy par DB/Redis use karein. ----
const attempts = new Map<string, number[]>();
export function checkVerifyRateLimit(shop: string, max = 5, windowMs = 10 * 60_000) {
  const now = Date.now();
  const recent = (attempts.get(shop) ?? []).filter((t) => now - t < windowMs);
  if (recent.length >= max) {
    throw new EmailConnectError("Too many attempts. Please wait a few minutes and try again.");
  }
  recent.push(now);
  attempts.set(shop, recent);
}

// ---- SSRF protection ----
function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return (
      a === 0 || a === 10 || a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      a >= 224
    );
  }
  const v = ip.toLowerCase();
  if (v === "::" || v === "::1") return true;
  if (v.startsWith("::ffff:")) {
    const rest = v.slice(7);
    return rest.includes(".") ? isPrivateIp(rest) : true;
  }
  return /^(fc|fd|fe8|fe9|fea|feb)/.test(v);
}

async function resolvePublicIp(host: string): Promise<string> {
  if (host.length > 253 || !/^[a-z0-9.-]+$/i.test(host)) {
    throw new EmailConnectError("Invalid server address.");
  }
  if (net.isIP(host)) {
    if (isPrivateIp(host)) throw new EmailConnectError("This server address is not allowed.");
    return host;
  }
  let addrs: { address: string }[];
  try {
    addrs = await dns.lookup(host, { all: true });
  } catch {
    throw new EmailConnectError(`Could not find server "${host}".`);
  }
  if (!addrs.length || addrs.some((a) => isPrivateIp(a.address))) {
    throw new EmailConnectError("This server address is not allowed.");
  }
  return addrs[0].address; // isi IP se connect karte hain (DNS rebinding se bachav)
}

export async function verifyImapSmtp(c: ImapCredentials): Promise<void> {
  if (!IMAP_PORTS.includes(c.imapPort)) {
    throw new EmailConnectError("IMAP port must be 993 (SSL) or 143 (STARTTLS).");
  }
  if (!SMTP_PORTS.includes(c.smtpPort)) {
    throw new EmailConnectError("SMTP port must be 465 (SSL) or 587 (STARTTLS).");
  }

  const imapIp = await resolvePublicIp(c.imapHost);
  const smtpIp = await resolvePublicIp(c.smtpHost);

  // ---- IMAP ----
  const client = new ImapFlow({
    host: imapIp,
    port: c.imapPort,
    secure: c.imapSecure,
    doSTARTTLS: c.imapSecure ? undefined : true,
    auth: { user: c.username, pass: c.password },
    tls: { servername: c.imapHost, rejectUnauthorized: true },
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    logger: false,
  });
  let connected = false;
  try {
    await client.connect();
    connected = true;
  } catch (err: any) {
    if (err?.authenticationFailed) {
      throw new EmailConnectError(
        "IMAP login failed. Check your email and password (many providers need an app password).",
      );
    }
    throw new EmailConnectError(
      "Could not connect to the IMAP server. Check host, port and security settings.",
    );
  } finally {
    if (connected) await client.logout().catch(() => {});
    else client.close();
  }

  // ---- SMTP ----
  const transporter = nodemailer.createTransport({
    host: smtpIp,
    port: c.smtpPort,
    secure: c.smtpSecure,
    requireTLS: !c.smtpSecure,
    auth: { user: c.username, pass: c.password },
    tls: { servername: c.smtpHost, rejectUnauthorized: true },
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 15_000,
  });
  try {
    await transporter.verify();
  } catch (err: any) {
    if (err?.responseCode === 535 || err?.code === "EAUTH") {
      throw new EmailConnectError("SMTP login failed. Check your email and password.");
    }
    throw new EmailConnectError(
      "Could not connect to the SMTP server. Check host, port and security settings.",
    );
  } finally {
    transporter.close();
  }
}

function stripHtml(html: string) {
  return html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

/** Fetch recent INBOX messages (headers + text body when available). */
export async function fetchImapInbox(
  c: ImapCredentials,
  limit = 20,
): Promise<FetchedMail[]> {
  const imapIp = await resolvePublicIp(c.imapHost);
  const client = new ImapFlow({
    host: imapIp,
    port: c.imapPort,
    secure: c.imapSecure,
    doSTARTTLS: c.imapSecure ? undefined : true,
    auth: { user: c.username, pass: c.password },
    tls: { servername: c.imapHost, rejectUnauthorized: true },
    connectionTimeout: 20_000,
    greetingTimeout: 20_000,
    logger: false,
  });

  const out: FetchedMail[] = [];
  try {
    await client.connect();
    const lock = await client.getMailboxLock("INBOX");
    try {
      const status = client.mailbox;
      if (!status || typeof status !== "object" || !("exists" in status)) {
        return out;
      }
      const exists = Number((status as { exists?: number }).exists || 0);
      if (exists < 1) return out;

      const fromSeq = Math.max(1, exists - limit + 1);
      for await (const msg of client.fetch(`${fromSeq}:*`, {
        uid: true,
        envelope: true,
        source: true,
      })) {
        const env = msg.envelope;
        const fromAddr =
          env?.from?.[0]?.address ||
          (env?.from?.[0]?.name ? String(env.from[0].name) : "unknown");
        const subject = env?.subject || "(no subject)";
        let fullBody = "";
        try {
          const raw = msg.source?.toString("utf8") || "";
          const textMatch = raw.match(
            /Content-Type:\s*text\/plain[\s\S]*?\r?\n\r?\n([\s\S]*?)(?=\r?\n--|\r?\nContent-Type:|$)/i,
          );
          const htmlMatch = raw.match(
            /Content-Type:\s*text\/html[\s\S]*?\r?\n\r?\n([\s\S]*?)(?=\r?\n--|\r?\nContent-Type:|$)/i,
          );
          if (textMatch?.[1]) fullBody = textMatch[1].trim();
          else if (htmlMatch?.[1]) fullBody = stripHtml(htmlMatch[1]);
          else {
            const parts = raw.split(/\r?\n\r?\n/);
            fullBody = stripHtml(parts.slice(1).join("\n\n")).slice(0, 5000);
          }
        } catch {
          fullBody = "";
        }

        const uid = msg.uid || fromSeq;
        const subj = String(subject);
        const from = String(fromAddr);
        out.push({
          providerMessageId: `imap:${c.email}:${uid}`,
          threadKey: subjectThreadKey(subj, from),
          direction: "inbound",
          fromAddress: from,
          subject: subj,
          bodyPreview: fullBody.slice(0, 280),
          fullBody: fullBody.slice(0, 20_000),
          receivedAt: env?.date ? new Date(env.date) : new Date(),
        });
      }
    } finally {
      lock.release();
    }
  } catch (err: any) {
    if (err?.authenticationFailed) {
      throw new EmailConnectError(
        "IMAP login failed during sync. Please reconnect with a valid password.",
      );
    }
    throw new EmailConnectError(
      "Could not sync IMAP inbox. Check host settings or reconnect.",
    );
  } finally {
    try {
      await client.logout();
    } catch {
      client.close();
    }
  }

  // Newest first
  return out.sort((a, b) => b.receivedAt.getTime() - a.receivedAt.getTime()).slice(0, limit);
}
