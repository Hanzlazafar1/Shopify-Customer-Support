import db from "../db.server";

export type BillingInterval = "EVERY_30_DAYS" | "ANNUAL";

const DEFAULT_PLANS = [
  {
    code: "basic",
    name: "Basic",
    description: "AI chat widget + core support categories",
    monthlyPriceUsd: 9.99,
    annualPriceUsd: 99.0,
    hasEmailSupport: false,
    maxCategories: 3,
    monthlyAiTokens: 50_000,
    sortOrder: 1,
  },
  {
    code: "pro",
    name: "Pro",
    description: "All categories + order tracking + priority updates",
    monthlyPriceUsd: 19.99,
    annualPriceUsd: 199.0,
    hasEmailSupport: true,
    maxCategories: -1,
    monthlyAiTokens: 200_000,
    sortOrder: 2,
  },
  {
    code: "business",
    name: "Business",
    description: "Everything in Pro + email support for merchants",
    monthlyPriceUsd: 39.99,
    annualPriceUsd: 399.0,
    hasEmailSupport: true,
    maxCategories: -1,
    monthlyAiTokens: 500_000,
    sortOrder: 3,
  },
] as const;

export async function ensureBillingDefaults() {
  await db.billingSettings.upsert({
    where: { id: "default" },
    update: {},
    create: {
      id: "default",
      currency: "USD",
      trialEnabled: true,
      trialDays: 7,
    },
  });

  for (const plan of DEFAULT_PLANS) {
    await db.plan.upsert({
      where: { code: plan.code },
      update: {},
      create: { ...plan },
    });
  }
}

export async function getBillingSettings() {
  await ensureBillingDefaults();
  return db.billingSettings.findUniqueOrThrow({ where: { id: "default" } });
}

export async function getActivePlans() {
  await ensureBillingDefaults();
  return db.plan.findMany({
    where: { active: true },
    orderBy: { sortOrder: "asc" },
  });
}

export async function getShopSubscription(shop: string) {
  return db.shopSubscription.findUnique({
    where: { shop },
    include: { plan: true },
  });
}

export function isSubscriptionUsable(
  sub: {
    status: string;
    trialEndsAt: Date | null;
  } | null,
): boolean {
  if (!sub) return false;
  if (sub.status === "active") return true;
  if (sub.status === "pending") return false;
  return false;
}

export function getTrialDaysRemaining(trialEndsAt: Date | null): number | null {
  if (!trialEndsAt) return null;
  const ms = trialEndsAt.getTime() - Date.now();
  if (ms <= 0) return 0;
  return Math.ceil(ms / (1000 * 60 * 60 * 24));
}

type AdminGraphql = {
  graphql: (
    query: string,
    options?: { variables?: Record<string, unknown> },
  ) => Promise<Response>;
};

export function isDevBillingBypass() {
  // Development: activate plan/trial without Shopify charge UI
  if (process.env.BILLING_DEV_BYPASS === "true") return true;
  if (process.env.BILLING_DEV_BYPASS === "false") return false;
  return process.env.NODE_ENV !== "production";
}

/** Development stores require test:true; real merchants use real charges. */
async function resolveBillingTestMode(
  admin: AdminGraphql,
  isTest?: boolean,
): Promise<boolean> {
  if (typeof isTest === "boolean") return isTest;
  if (process.env.SHOPIFY_BILLING_TEST === "true") return true;
  if (process.env.SHOPIFY_BILLING_TEST === "false") {
    // Still force test on Partner development stores — real charges always fail there.
    return isPartnerDevelopmentStore(admin);
  }
  if (process.env.NODE_ENV !== "production") return true;
  return isPartnerDevelopmentStore(admin);
}

async function isPartnerDevelopmentStore(admin: AdminGraphql): Promise<boolean> {
  try {
    const res = await admin.graphql(
      `#graphql
      query ShopPlanForBilling {
        shop {
          plan {
            partnerDevelopment
          }
        }
      }`,
    );
    const json = await res.json();
    return Boolean(json?.data?.shop?.plan?.partnerDevelopment);
  } catch {
    return false;
  }
}

/** Pro/Business (or any plan with hasEmailSupport). Dev bypass unlocks email for testing. */
export function hasEmailAccess(
  sub: {
    status: string;
    trialEndsAt: Date | null;
    plan?: { hasEmailSupport?: boolean } | null;
  } | null,
): boolean {
  if (isDevBillingBypass() && isSubscriptionUsable(sub)) return true;
  if (!isSubscriptionUsable(sub)) return false;
  return Boolean(sub?.plan?.hasEmailSupport);
}

export async function activateDevSubscription(params: {
  shop: string;
  planId: string;
  interval: BillingInterval;
}) {
  const { shop, planId, interval } = params;
  const plan = await db.plan.findUnique({ where: { id: planId } });
  if (!plan || !plan.active) {
    throw new Error("Plan not found or inactive");
  }

  const settings = await getBillingSettings();
  const trialDays = settings.trialEnabled ? settings.trialDays : 0;
  const trialEndsAt =
    trialDays > 0
      ? new Date(Date.now() + trialDays * 24 * 60 * 60 * 1000)
      : null;

  return db.shopSubscription.upsert({
    where: { shop },
    update: {
      planId: plan.id,
      interval,
      status: "active",
      shopifySubscriptionId: `dev-bypass-${plan.code}`,
      confirmationUrl: null,
      trialEndsAt,
      currentPeriodEnd: null,
    },
    create: {
      shop,
      planId: plan.id,
      interval,
      status: "active",
      shopifySubscriptionId: `dev-bypass-${plan.code}`,
      trialEndsAt,
    },
    include: { plan: true },
  });
}

export async function createShopifySubscription(params: {
  admin: AdminGraphql;
  shop: string;
  planId: string;
  interval: BillingInterval;
  returnUrl: string;
  isTest?: boolean;
}) {
  const { admin, shop, planId, interval, returnUrl, isTest } = params;
  const plan = await db.plan.findUnique({ where: { id: planId } });
  if (!plan || !plan.active) {
    throw new Error("Plan not found or inactive");
  }

  const settings = await getBillingSettings();
  const amount =
    interval === "ANNUAL" ? plan.annualPriceUsd : plan.monthlyPriceUsd;
  const trialDays = settings.trialEnabled ? settings.trialDays : 0;

  const mutation = `#graphql
    mutation AppSubscriptionCreate(
      $name: String!
      $returnUrl: URL!
      $trialDays: Int
      $test: Boolean
      $lineItems: [AppSubscriptionLineItemInput!]!
    ) {
      appSubscriptionCreate(
        name: $name
        returnUrl: $returnUrl
        trialDays: $trialDays
        test: $test
        lineItems: $lineItems
      ) {
        confirmationUrl
        appSubscription {
          id
          status
          trialDays
          currentPeriodEnd
        }
        userErrors {
          field
          message
        }
      }
    }
  `;

  const useTestCharge = await resolveBillingTestMode(admin, isTest);

  const response = await admin.graphql(mutation, {
    variables: {
      name: `${plan.name} (${interval === "ANNUAL" ? "Annual" : "Monthly"})`,
      returnUrl,
      trialDays: trialDays > 0 ? trialDays : 0,
      // Development stores can ONLY accept test charges ($0, no card).
      test: useTestCharge,
      lineItems: [
        {
          plan: {
            appRecurringPricingDetails: {
              price: {
                amount,
                currencyCode: "USD",
              },
              interval,
            },
          },
        },
      ],
    },
  });

  const json = await response.json();
  const topErrors = (json?.errors || []) as { message?: string }[];
  if (topErrors.length) {
    throw new Error(
      topErrors.map((e) => e.message || "GraphQL error").join(", "),
    );
  }

  const payload = json?.data?.appSubscriptionCreate;
  const errors = payload?.userErrors || [];
  if (errors.length) {
    throw new Error(errors.map((e: { message: string }) => e.message).join(", "));
  }

  const confirmationUrl = payload?.confirmationUrl as string | undefined;
  const shopifySubscriptionId = payload?.appSubscription?.id as
    | string
    | undefined;

  if (!confirmationUrl || !shopifySubscriptionId) {
    throw new Error(
      "Shopify did not return a billing confirmation URL. Check Partners app distribution/billing.",
    );
  }

  const trialEndsAt =
    trialDays > 0
      ? new Date(Date.now() + trialDays * 24 * 60 * 60 * 1000)
      : null;

  await db.shopSubscription.upsert({
    where: { shop },
    update: {
      planId: plan.id,
      interval,
      status: "pending",
      shopifySubscriptionId,
      confirmationUrl,
      trialEndsAt,
    },
    create: {
      shop,
      planId: plan.id,
      interval,
      status: "pending",
      shopifySubscriptionId,
      confirmationUrl,
      trialEndsAt,
    },
  });

  return { confirmationUrl, shopifySubscriptionId };
}

export async function confirmShopifySubscription(params: {
  admin: AdminGraphql;
  shop: string;
  chargeId?: string | null;
}) {
  const { admin, shop, chargeId } = params;

  const query = `#graphql
    query CurrentAppInstallation {
      currentAppInstallation {
        activeSubscriptions {
          id
          name
          status
          trialDays
          currentPeriodEnd
          lineItems {
            plan {
              pricingDetails {
                ... on AppRecurringPricing {
                  price {
                    amount
                    currencyCode
                  }
                  interval
                }
              }
            }
          }
        }
      }
    }
  `;

  const response = await admin.graphql(query);
  const json = await response.json();
  const subs =
    json?.data?.currentAppInstallation?.activeSubscriptions || [];

  let matched =
    (chargeId &&
      subs.find(
        (s: { id: string }) =>
          s.id === chargeId || s.id.endsWith(`/${chargeId}`),
      )) ||
    subs.find((s: { status: string }) => s.status === "ACTIVE") ||
    subs[0];

  if (!matched) {
    const existing = await getShopSubscription(shop);
    if (existing?.status === "pending" && chargeId) {
      await db.shopSubscription.update({
        where: { shop },
        data: {
          status: "active",
          shopifySubscriptionId: chargeId.startsWith("gid://")
            ? chargeId
            : `gid://shopify/AppSubscription/${chargeId}`,
        },
      });
      return getShopSubscription(shop);
    }
    return null;
  }

  const existing = await getShopSubscription(shop);
  const trialDays = matched.trialDays ?? 0;
  const trialEndsAt =
    trialDays > 0
      ? new Date(Date.now() + trialDays * 24 * 60 * 60 * 1000)
      : existing?.trialEndsAt ?? null;

  if (existing) {
    await db.shopSubscription.update({
      where: { shop },
      data: {
        status: matched.status === "ACTIVE" ? "active" : String(matched.status).toLowerCase(),
        shopifySubscriptionId: matched.id,
        currentPeriodEnd: matched.currentPeriodEnd
          ? new Date(matched.currentPeriodEnd)
          : null,
        trialEndsAt,
        confirmationUrl: null,
      },
    });
  }

  return getShopSubscription(shop);
}

export async function cancelShopifySubscription(params: {
  admin: AdminGraphql;
  shop: string;
}) {
  const { admin, shop } = params;
  const existing = await getShopSubscription(shop);
  if (!existing) return;

  // Dev bypass IDs never exist on Shopify
  if (
    !existing.shopifySubscriptionId ||
    existing.shopifySubscriptionId.startsWith("dev-bypass-")
  ) {
    await db.shopSubscription.update({
      where: { shop },
      data: { status: "cancelled" },
    });
    return;
  }

  const mutation = `#graphql
    mutation AppSubscriptionCancel($id: ID!) {
      appSubscriptionCancel(id: $id) {
        appSubscription {
          id
          status
        }
        userErrors {
          field
          message
        }
      }
    }
  `;

  const response = await admin.graphql(mutation, {
    variables: { id: existing.shopifySubscriptionId },
  });
  const json = await response.json();
  const errors = json?.data?.appSubscriptionCancel?.userErrors || [];
  if (errors.length) {
    throw new Error(errors.map((e: { message: string }) => e.message).join(", "));
  }

  await db.shopSubscription.update({
    where: { shop },
    data: { status: "cancelled" },
  });
}

export async function listMerchantSubscriptions() {
  await ensureBillingDefaults();
  const sessions = await db.session.findMany({
    distinct: ["shop"],
    select: { shop: true },
  });
  const subs = await db.shopSubscription.findMany({
    include: { plan: true },
    orderBy: { updatedAt: "desc" },
  });
  const byShop = new Map(subs.map((s) => [s.shop, s]));

  const shops = new Set([
    ...sessions.map((s) => s.shop),
    ...subs.map((s) => s.shop),
  ]);

  return [...shops].sort().map((shop) => ({
    shop,
    subscription: byShop.get(shop) || null,
  }));
}
