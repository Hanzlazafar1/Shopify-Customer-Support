import prisma from "../../db.server";
import { encryptJson, decryptJson } from "./crypto.server";
import type { EmailProvider } from "./state.server";

export type PublicConnection = {
  provider: EmailProvider;
  emailAddress: string;
  status: "CONNECTED" | "ERROR";
  lastError: string | null;
  lastVerifiedAt: string | null;
  lastSyncedAt: string | null;
};

/** Settings UI ke liye: credentials kabhi shamil nahi. */
export async function getPublicConnection(
  shop: string,
): Promise<PublicConnection | null> {
  const row = await prisma.emailConnection.findUnique({ where: { shop } });
  if (!row) return null;
  return {
    provider: row.provider as EmailProvider,
    emailAddress: row.emailAddress,
    status: row.status === "ERROR" ? "ERROR" : "CONNECTED",
    lastError: row.lastError,
    lastVerifiedAt: row.lastVerifiedAt?.toISOString() ?? null,
    lastSyncedAt: row.lastSyncedAt?.toISOString() ?? null,
  };
}

export async function markSynced(shop: string) {
  await prisma.emailConnection.updateMany({
    where: { shop },
    data: { lastSyncedAt: new Date(), status: "CONNECTED", lastError: null },
  });
}

export async function saveConnection(args: {
  shop: string;
  provider: EmailProvider;
  emailAddress: string;
  credentials: unknown;
}) {
  const data = {
    provider: args.provider,
    emailAddress: args.emailAddress,
    encryptedCredentials: encryptJson(args.credentials),
    status: "CONNECTED",
    lastError: null,
    lastVerifiedAt: new Date(),
  };
  await prisma.emailConnection.upsert({
    where: { shop: args.shop },
    create: { shop: args.shop, ...data },
    update: data,
  });
}

/** Sirf server-side (sync/send) ke liye. Client ko kabhi mat bhejna. */
export async function getCredentials<T>(shop: string): Promise<T | null> {
  const row = await prisma.emailConnection.findUnique({ where: { shop } });
  if (!row) return null;
  return decryptJson<T>(row.encryptedCredentials);
}

export async function markConnectionError(shop: string, message: string) {
  await prisma.emailConnection.updateMany({
    where: { shop },
    data: { status: "ERROR", lastError: message.slice(0, 300) },
  });
}

/** Quota / rate-limit is temporary — clear so Sync works without full reconnect. */
export async function clearQuotaErrorIfAny(shop: string) {
  const row = await prisma.emailConnection.findUnique({ where: { shop } });
  if (!row || row.status !== "ERROR") return;
  if (!/quota exceeded|units per minute|rate limit/i.test(row.lastError || "")) {
    return;
  }
  await prisma.emailConnection.updateMany({
    where: { shop },
    data: { status: "CONNECTED", lastError: null },
  });
}

export async function deleteConnection(shop: string) {
  await prisma.emailConnection.deleteMany({ where: { shop } });
}
