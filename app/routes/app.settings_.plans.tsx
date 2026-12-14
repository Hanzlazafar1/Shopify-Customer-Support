import { useEffect } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import {
  Form,
  Link,
  useActionData,
  useLoaderData,
  useNavigation,
  useSearchParams,
} from "react-router";
import { authenticate } from "../shopify.server";
import {
  activateDevSubscription,
  cancelShopifySubscription,
  createShopifySubscription,
  getActivePlans,
  getBillingSettings,
  getShopSubscription,
  getTrialDaysRemaining,
  isDevBillingBypass,
  isSubscriptionUsable,
  type BillingInterval,
} from "../services/billing.server";
import { getAiUsageSnapshot } from "../services/ai-usage.server";
import { AiUsageBar } from "../components/AiUsageBar";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = session.shop;
  const [plans, settings, subscription, aiUsage] = await Promise.all([
    getActivePlans(),
    getBillingSettings(),
    getShopSubscription(shop),
    getAiUsageSnapshot(shop),
  ]);

  const hasAccess = isSubscriptionUsable(subscription);
  const price =
    subscription?.plan == null
      ? null
      : subscription.interval === "ANNUAL"
        ? subscription.plan.annualPriceUsd
        : subscription.plan.monthlyPriceUsd;

  return {
    plans,
    settings: {
      currency: settings.currency,
      trialEnabled: settings.trialEnabled,
      trialDays: settings.trialDays,
    },
    subscription: subscription
      ? {
          planId: subscription.planId,
          planName: subscription.plan?.name ?? "Plan",
          interval: subscription.interval,
          status: subscription.status,
          priceUsd: price,
        }
      : null,
    trialDaysLeft: getTrialDaysRemaining(subscription?.trialEndsAt ?? null),
    hasAccess,
    onboarding: !hasAccess,
    devBypass: isDevBillingBypass(),
    aiUsage,
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { admin, session, redirect } = await authenticate.admin(request);
  const shop = session.shop;
  const formData = await request.formData();
  const intent = String(formData.get("intent") || "");

  try {
    if (intent === "subscribe") {
      const planId = String(formData.get("planId") || "");
      const interval = (String(formData.get("interval") || "EVERY_30_DAYS") ===
      "ANNUAL"
        ? "ANNUAL"
        : "EVERY_30_DAYS") as BillingInterval;

      if (isDevBillingBypass()) {
        await activateDevSubscription({ shop, planId, interval });
        return redirect("/app?welcome=1");
      }

      const appUrl = process.env.SHOPIFY_APP_URL || new URL(request.url).origin;
      const returnUrl = `${appUrl}/app/billing/confirm?shop=${encodeURIComponent(shop)}`;

      const { confirmationUrl } = await createShopifySubscription({
        admin,
        shop,
        planId,
        interval,
        returnUrl,
      });

      if (!confirmationUrl) {
        return {
          ok: false,
          message:
            "Shopify did not return a confirmation URL. Check app billing setup in Partners.",
        };
      }

      // Do NOT use redirect(..., { target: "_top" }) here — it returns HTTP 401
      // for App Bridge, which often renders as a blank "401 Unauthorized" page.
      // Client opens the Shopify Approve URL in the top window instead.
      return { ok: true, confirmationUrl };
    }

    if (intent === "cancel") {
      await cancelShopifySubscription({ admin, shop });
      return redirect("/app/settings/plans");
    }

    return { ok: false, message: "Unknown action" };
  } catch (error) {
    if (error instanceof Response) throw error;
    console.error("[billing] subscribe failed:", error);
    return {
      ok: false,
      message: error instanceof Error ? error.message : "Billing request failed",
    };
  }
};

type PlanCard = {
  id: string;
  code: string;
  name: string;
  description: string;
  monthlyPriceUsd: number;
  annualPriceUsd: number;
  hasEmailSupport: boolean;
  maxCategories: number;
};

function arrangePlansForDisplay(plans: PlanCard[]) {
  if (plans.length < 3) return plans;
  const sorted = [...plans].sort(
    (a, b) => a.monthlyPriceUsd - b.monthlyPriceUsd,
  );
  return [sorted[0], sorted[sorted.length - 1], sorted[1]];
}

export default function SettingsPlansPage() {
  const {
    plans,
    settings,
    subscription,
    trialDaysLeft,
    hasAccess,
    onboarding,
    devBypass,
    aiUsage,
  } = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const navigation = useNavigation();
  const busy = navigation.state !== "idle";
  const [searchParams] = useSearchParams();
  const billingIncomplete = searchParams.get("billing") === "incomplete";

  useEffect(() => {
    const url =
      actionData &&
      "confirmationUrl" in actionData &&
      typeof actionData.confirmationUrl === "string"
        ? actionData.confirmationUrl
        : null;
    if (!url) return;
    window.open(url, "_top");
  }, [actionData]);

  const trialLabel = settings.trialEnabled
    ? `${settings.trialDays}-Day Free Trial`
    : null;

  const displayPlans = arrangePlansForDisplay(plans);
  const expensivePrice =
    plans.length > 0
      ? Math.max(...plans.map((p) => p.monthlyPriceUsd))
      : 0;

  return (
    <div className="plans-page">
      <style>{`
        .plans-page { font-family: system-ui, sans-serif; color: #202223; max-width: 1100px; margin: 0 auto; padding: 16px 12px 32px; }
        .plans-page h1 { margin: 0 0 12px; font-size: 24px; font-weight: 800; }
        .banner { padding: 12px 14px; border-radius: 10px; margin-bottom: 12px; font-size: 14px; }
        .banner.info { background: #eaf4ff; color: #00527c; }
        .banner.warn { background: #fff4e5; color: #8a6116; }
        .banner.ok { background: #e6f4ea; color: #137333; }
        .banner.bad { background: #fbeae5; color: #8e1f0b; }
        .back { display: inline-block; margin-bottom: 12px; font-size: 13px; font-weight: 600; color: #008060; text-decoration: none; }
        .plans-row {
          display: flex; align-items: stretch; justify-content: center; gap: 18px;
          flex-wrap: nowrap; padding: 12px 0 8px;
        }
        .plan-card {
          flex: 1 1 0; max-width: 300px; display: flex; flex-direction: column;
          border-radius: 16px; border: 1px solid #e3e5e8; background: #fff;
          box-shadow: 0 4px 14px rgba(22, 29, 37, 0.06); padding: 22px 20px 20px;
          position: relative; transition: transform 0.18s ease, box-shadow 0.18s ease; align-self: center;
        }
        .plan-card:hover { transform: translateY(-3px); box-shadow: 0 10px 28px rgba(22, 29, 37, 0.1); }
        .plan-card.featured {
          flex: 1.22 1 0; max-width: 360px; padding: 28px 24px 24px;
          border: 2px solid #008060;
          background: linear-gradient(180deg, #f3fbf8 0%, #ffffff 42%);
          box-shadow: 0 14px 36px rgba(0, 128, 96, 0.18);
          transform: scale(1.06); z-index: 2;
        }
        .plan-card.featured:hover { transform: scale(1.07) translateY(-2px); }
        .plan-badge {
          position: absolute; top: -11px; left: 50%; transform: translateX(-50%);
          background: #008060; color: #fff; font-size: 11px; font-weight: 700;
          letter-spacing: 0.04em; text-transform: uppercase; padding: 4px 12px;
          border-radius: 999px; white-space: nowrap;
        }
        .plan-name { margin: 8px 0 6px; font-size: 20px; font-weight: 800; text-align: center; }
        .plan-card.featured .plan-name { font-size: 24px; }
        .plan-desc { text-align: center; color: #6d7175; font-size: 13px; line-height: 1.45; min-height: 40px; margin-bottom: 14px; }
        .plan-price { text-align: center; margin-bottom: 4px; }
        .plan-price .amount { font-size: 32px; font-weight: 800; letter-spacing: -0.02em; }
        .plan-card.featured .plan-price .amount { font-size: 40px; color: #008060; }
        .plan-price .period { font-size: 14px; color: #6d7175; font-weight: 500; }
        .plan-annual { text-align: center; font-size: 12px; color: #8c9196; margin-bottom: 14px; }
        .plan-features { list-style: none; padding: 0; margin: 0 0 18px; flex: 1; }
        .plan-features li {
          display: flex; gap: 8px; align-items: flex-start; font-size: 13px;
          padding: 6px 0; border-top: 1px solid #f1f2f3;
        }
        .plan-features li:first-child { border-top: 0; }
        .plan-features .tick { color: #008060; font-weight: 700; flex-shrink: 0; }
        .plan-actions { display: flex; flex-direction: column; gap: 8px; margin-top: auto; }
        .plan-btn {
          width: 100%; border: none; border-radius: 10px; padding: 11px 14px;
          font-size: 14px; font-weight: 700; cursor: pointer; font-family: inherit;
        }
        .plan-btn:disabled { opacity: 0.65; cursor: not-allowed; }
        .plan-btn.primary { background: #008060; color: #fff; }
        .plan-btn.primary:hover:not(:disabled) { background: #006e52; }
        .plan-card.featured .plan-btn.primary { background: #004c3f; padding: 13px 14px; font-size: 15px; }
        .plan-btn.ghost { background: #f6f6f7; color: #202223; border: 1px solid #c9cccf; }
        .plan-btn.ghost:hover:not(:disabled) { background: #ededee; }
        .trial-hero {
          text-align: center; padding: 14px 18px; border-radius: 12px;
          background: linear-gradient(135deg, #e8f5e9, #f1f8e9); border: 1px solid #a5d6a7; margin: 8px 0 4px;
        }
        .trial-hero h3 { margin: 0; font-size: 22px; font-weight: 800; color: #1b5e20; }
        .trial-hero p { margin: 4px 0 0; font-size: 14px; color: #2e7d32; }
        .cancel-btn {
          background: #d72c0d; color: #fff; border: none; border-radius: 8px;
          padding: 10px 14px; font-weight: 700; cursor: pointer;
        }
        .empty { padding: 24px; text-align: center; color: #6d7175; border: 1px dashed #c9cccf; border-radius: 12px; }
        @media (max-width: 900px) {
          .plans-row { flex-wrap: wrap; flex-direction: column; align-items: center; }
          .plan-card, .plan-card.featured { max-width: 420px; width: 100%; transform: none; flex: none; }
          .plan-card.featured:hover { transform: translateY(-3px); }
        }
      `}</style>

      {hasAccess ? (
        <Link className="back" to="/app/settings">
          ← Back to Settings
        </Link>
      ) : null}

      <h1>{onboarding ? "Choose your plan" : "Plans & Billing"}</h1>

      {devBypass ? (
        <div className="banner warn">
          <strong>Dev mode:</strong> Trial / plan activates instantly — no real
          Shopify charge.
        </div>
      ) : null}

      {onboarding ? (
        <div className="banner info">
          <strong>Step 2 — Plan selection.</strong> Pick a plan to continue
          {trialLabel ? ` — ${trialLabel}, $0 today.` : "."}
        </div>
      ) : (
        <div className="banner ok">
          Active: <strong>{subscription?.planName}</strong> (
          {subscription?.interval === "ANNUAL" ? "Annual" : "Monthly"})
          {subscription?.priceUsd != null
            ? ` — $${Number(subscription.priceUsd).toFixed(2)} USD`
            : ""}
          {trialDaysLeft != null && trialDaysLeft > 0
            ? ` · Trial: ${trialDaysLeft} day(s) left`
            : ""}
        </div>
      )}

      {billingIncomplete ? (
        <div className="banner bad">
          Billing was not approved. Select a plan again.
        </div>
      ) : null}

      {actionData &&
      "confirmationUrl" in actionData &&
      actionData.confirmationUrl ? (
        <div className="banner info">
          Opening Shopify to approve your 7-day free trial…
        </div>
      ) : null}

      {actionData?.message ? (
        <div className={`banner ${actionData.ok ? "ok" : "bad"}`}>
          {actionData.message}
        </div>
      ) : null}

      {hasAccess ? (
        <AiUsageBar
          percent={aiUsage.percent}
          unlimited={aiUsage.unlimited}
          planName={aiUsage.planName}
        />
      ) : null}

      {onboarding && trialLabel ? (
        <div className="trial-hero">
          <h3>{trialLabel}</h3>
          <p>$0 upfront · Cancel anytime · Prices in USD</p>
        </div>
      ) : null}

      {displayPlans.length === 0 ? (
        <div className="empty">No plans configured yet.</div>
      ) : (
        <div className="plans-row">
          {displayPlans.map((plan) => {
            const isFeatured = plan.monthlyPriceUsd === expensivePrice;
            const isCurrent =
              hasAccess &&
              subscription?.planId === plan.id &&
              subscription.status === "active";

            return (
              <div
                key={plan.id}
                className={`plan-card${isFeatured ? " featured" : ""}`}
              >
                {isFeatured ? (
                  <span className="plan-badge">Most popular</span>
                ) : null}
                <div className="plan-name">{plan.name}</div>
                <div className="plan-desc">{plan.description}</div>
                <div className="plan-price">
                  <span className="amount">
                    ${plan.monthlyPriceUsd.toFixed(2)}
                  </span>
                  <span className="period"> /mo</span>
                </div>
                <div className="plan-annual">
                  or ${plan.annualPriceUsd.toFixed(2)} / year
                </div>
                <ul className="plan-features">
                  <li>
                    <span className="tick">✓</span>
                    <span>
                      Categories:{" "}
                      {plan.maxCategories < 0
                        ? "All enabled"
                        : `Up to ${plan.maxCategories}`}
                    </span>
                  </li>
                  <li>
                    <span className="tick">✓</span>
                    <span>Storefront AI chat widget</span>
                  </li>
                  <li>
                    <span className="tick">✓</span>
                    <span>
                      {plan.hasEmailSupport
                        ? "Email support included"
                        : "Standard support"}
                    </span>
                  </li>
                  <li>
                    <span className="tick">✓</span>
                    <span>
                      AI tokens / month:{" "}
                      {plan.monthlyAiTokens < 0
                        ? "Unlimited"
                        : plan.monthlyAiTokens >= 1000
                          ? `${Math.round(plan.monthlyAiTokens / 1000)}k`
                          : plan.monthlyAiTokens}
                    </span>
                  </li>
                  {trialLabel ? (
                    <li>
                      <span className="tick">✓</span>
                      <span>{trialLabel} included</span>
                    </li>
                  ) : null}
                </ul>
                <div className="plan-actions">
                  <Form method="post">
                    <input type="hidden" name="intent" value="subscribe" />
                    <input type="hidden" name="planId" value={plan.id} />
                    <input
                      type="hidden"
                      name="interval"
                      value="EVERY_30_DAYS"
                    />
                    <button
                      type="submit"
                      className="plan-btn primary"
                      disabled={busy}
                    >
                      {onboarding
                        ? trialLabel
                          ? `Start ${settings.trialDays}-day trial`
                          : "Choose monthly"
                        : isCurrent &&
                            subscription?.interval === "EVERY_30_DAYS"
                          ? "Current plan"
                          : "Choose monthly"}
                    </button>
                  </Form>
                  <Form method="post">
                    <input type="hidden" name="intent" value="subscribe" />
                    <input type="hidden" name="planId" value={plan.id} />
                    <input type="hidden" name="interval" value="ANNUAL" />
                    <button
                      type="submit"
                      className="plan-btn ghost"
                      disabled={busy}
                    >
                      {isCurrent && subscription?.interval === "ANNUAL"
                        ? "Current (Annual)"
                        : "Choose annual"}
                    </button>
                  </Form>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {hasAccess ? (
        <div style={{ marginTop: 24 }}>
          <Form method="post">
            <input type="hidden" name="intent" value="cancel" />
            <button type="submit" className="cancel-btn" disabled={busy}>
              Cancel subscription
            </button>
          </Form>
        </div>
      ) : (
        <div className="banner info" style={{ marginTop: 16 }}>
          After you pick a plan, full Dashboard / Returns access unlocks.
        </div>
      )}
    </div>
  );
}
