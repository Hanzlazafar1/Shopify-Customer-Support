import crypto from "node:crypto";
import prisma from "../../db.server";

export type EmailProvider = "GMAIL" | "OUTLOOK" | "IMAP";

const TTL_MS = 10 * 60 * 1000;

function secret(): string {
  const s = process.env.EMAIL_STATE_SECRET;
  if (!s) throw new Error("EMAIL_STATE_SECRET is not set");
  return s;
}

function sign(body: string): string {
  return crypto.createHmac("sha256", secret()).update(body).digest("base64url");
}

/** Signed state: shop + provider + nonce + 10 min expiry. Nonce DB mein save hota hai. */
export async function createState(
  shop: string,
  provider: EmailProvider,
): Promise<string> {
  const nonce = crypto.randomBytes(16).toString("hex");
  const exp = Date.now() + TTL_MS;

  await prisma.emailOAuthNonce.deleteMany({
    where: { expiresAt: { lt: new Date() } },
  });
  await prisma.emailOAuthNonce.create({
    data: { nonce, expiresAt: new Date(exp) },
  });

  const body = Buffer.from(
    JSON.stringify({ shop, provider, nonce, exp }),
  ).toString("base64url");
  return `${body}.${sign(body)}`;
}

/** State verify karta hai aur nonce sirf EK baar use hone deta hai (replay se bachav). */
export async function consumeState(
  state: string,
  expectedProvider: EmailProvider,
): Promise<{ shop: string } | null> {
  const [body, sig] = state.split(".");
  if (!body || !sig) return null;

  const a = Buffer.from(sig);
  const b = Buffer.from(sign(body));
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

  let payload: any;
  try {
    payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    return null;
  }

  if (
    payload?.provider !== expectedProvider ||
    typeof payload.shop !== "string" ||
    typeof payload.nonce !== "string" ||
    typeof payload.exp !== "number" ||
    payload.exp < Date.now()
  ) {
    return null;
  }

  const deleted = await prisma.emailOAuthNonce.deleteMany({
    where: { nonce: payload.nonce, expiresAt: { gt: new Date() } },
  });
  if (deleted.count !== 1) return null;

  return { shop: payload.shop };
}
