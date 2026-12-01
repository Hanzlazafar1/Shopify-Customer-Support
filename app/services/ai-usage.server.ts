import db from "../db.server";
import { getShopSubscription, isSubscriptionUsable } from "./billing.server";

export class AiQuotaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AiQuotaError";
  }
}

function periodStartUtc(d = new Date()): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
}

export type AiUsageSnapshot = {
  used: number;
  limit: number; // -1 = unlimited
  percent: number; // 0–100 (100 if over)
  remaining: number;
  unlimited: boolean;
  planName: string | null;
  periodLabel: string;
};

export async function getAiUsageSnapshot(shop: string): Promise<AiUsageSnapshot> {
  const sub = await getShopSubscription(shop);
  const plan = sub?.plan;
  const limit =
    plan && isSubscriptionUsable(sub) ? Number(plan.monthlyAiTokens ?? 50000) : 0;
  const unlimited = limit < 0;
  const start = periodStartUtc();
  const row = await db.shopAiUsage.findUnique({
    where: { shop_periodStart: { shop, periodStart: start } },
  });
  const used = row?.tokensUsed ?? 0;
  const percent = unlimited
    ? 0
    : limit <= 0
      ? 100
      : Math.min(100, Math.round((used / limit) * 100));
  const remaining = unlimited ? Number.MAX_SAFE_INTEGER : Math.max(0, limit - used);
  const periodLabel = start.toLocaleString("en-US", {
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
  return {
    used,
    limit: unlimited ? -1 : limit,
    percent,
    remaining,
    unlimited,
    planName: plan?.name ?? null,
    periodLabel,
  };
}

/** Throw if shop cannot spend more AI tokens this period. */
export async function assertAiBudget(shop: string): Promise<void> {
  const snap = await getAiUsageSnapshot(shop);
  if (snap.unlimited) return;
  if (snap.limit <= 0 || snap.used >= snap.limit) {
    throw new AiQuotaError(
      "AI limit reached for this plan. Upgrade to continue drafts and chat.",
    );
  }
}

/** Record tokens after a successful Anthropic call. */
export async function recordAiTokens(shop: string, tokens: number): Promise<void> {
  const n = Math.max(0, Math.floor(tokens));
  if (!n || !shop) return;
  const start = periodStartUtc();
  await db.shopAiUsage.upsert({
    where: { shop_periodStart: { shop, periodStart: start } },
    create: { shop, periodStart: start, tokensUsed: n },
    update: { tokensUsed: { increment: n } },
  });
}

/** Prefer Anthropic usage fields; fall back to estimate. */
export function tokensFromAnthropicUsage(
  usage: { input_tokens?: number; output_tokens?: number } | null | undefined,
  estimate = 800,
): number {
  const input = Number(usage?.input_tokens || 0);
  const output = Number(usage?.output_tokens || 0);
  const sum = input + output;
  return sum > 0 ? sum : estimate;
}

export function formatTokenCount(n: number): string {
  if (n < 0) return "∞";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1000) return `${Math.round(n / 100) / 10}k`;
  return String(n);
}
