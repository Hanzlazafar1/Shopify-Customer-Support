import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Form, useActionData, useLoaderData, useNavigation } from "react-router";
import { requireOwner } from "../services/owner-auth.server";
import { getBillingSettings } from "../services/billing.server";
import db from "../db.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  await requireOwner(request);
  const [settings, plans] = await Promise.all([
    getBillingSettings(),
    db.plan.findMany({ orderBy: { sortOrder: "asc" } }),
  ]);
  return { settings, plans };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  await requireOwner(request);
  const formData = await request.formData();
  const intent = String(formData.get("intent") || "");

  try {
    if (intent === "trial") {
      const trialEnabled = formData.get("trialEnabled") === "on";
      const trialDays = Math.max(
        0,
        Number.parseInt(String(formData.get("trialDays") || "0"), 10) || 0,
      );
      await db.billingSettings.update({
        where: { id: "default" },
        data: {
          trialEnabled,
          trialDays: trialEnabled ? trialDays : 0,
          currency: "USD",
        },
      });
      return {
        ok: true,
        message: trialEnabled
          ? `Trial ON · ${trialDays} day(s)`
          : "Trial period turned OFF",
      };
    }

    if (intent === "plan") {
      const planId = String(formData.get("planId") || "");
      const monthlyPriceUsd = Number(formData.get("monthlyPriceUsd"));
      const annualPriceUsd = Number(formData.get("annualPriceUsd"));
      const name = String(formData.get("name") || "").trim();
      const description = String(formData.get("description") || "").trim();
      const active = formData.get("active") === "on";
      const hasEmailSupport = formData.get("hasEmailSupport") === "on";
      const monthlyAiTokensRaw = String(formData.get("monthlyAiTokens") || "50000");
      const monthlyAiTokens = Number.parseInt(monthlyAiTokensRaw, 10);

      if (!planId || Number.isNaN(monthlyPriceUsd) || Number.isNaN(annualPriceUsd)) {
        return { ok: false, message: "Invalid plan prices" };
      }
      if (Number.isNaN(monthlyAiTokens) || monthlyAiTokens < -1) {
        return {
          ok: false,
          message: "Monthly AI tokens must be ≥ 0 (or -1 for unlimited)",
        };
      }

      await db.plan.update({
        where: { id: planId },
        data: {
          name: name || undefined,
          description,
          monthlyPriceUsd,
          annualPriceUsd,
          active,
          hasEmailSupport,
          monthlyAiTokens,
        },
      });
      return { ok: true, message: "Plan updated" };
    }

    return { ok: false, message: "Unknown action" };
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : "Update failed",
    };
  }
};

export default function OwnerPlans() {
  const { settings, plans } = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const navigation = useNavigation();
  const busy = navigation.state !== "idle";

  return (
    <div>
      <h2 style={{ marginTop: 0 }}>Plans & Trial Settings</h2>
      {actionData?.message ? (
        <div className="card" style={{ borderColor: actionData.ok ? "#166534" : "#7f1d1d" }}>
          {actionData.message}
        </div>
      ) : null}

      <div className="card">
        <h3>Free trial</h3>
        <p className="muted">
          Applies to new Shopify subscription purchases. Currency is fixed to USD.
        </p>
        <Form method="post">
          <input type="hidden" name="intent" value="trial" />
          <div className="row">
            <div className="field">
              <label htmlFor="trialEnabled">Enable trial</label>
              <select
                id="trialEnabled"
                name="trialEnabled"
                defaultValue={settings.trialEnabled ? "on" : "off"}
              >
                <option value="on">ON</option>
                <option value="off">OFF</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="trialDays">Trial days</label>
              <input
                id="trialDays"
                name="trialDays"
                type="number"
                min={0}
                max={365}
                defaultValue={settings.trialDays}
              />
            </div>
            <button type="submit" disabled={busy}>
              Save trial
            </button>
          </div>
        </Form>
      </div>

      {plans.map((plan) => (
        <div className="card" key={plan.id}>
          <h3>
            {plan.name} <span className="muted">({plan.code})</span>
          </h3>
          <Form method="post">
            <input type="hidden" name="intent" value="plan" />
            <input type="hidden" name="planId" value={plan.id} />
            <div className="row">
              <div className="field">
                <label>Name</label>
                <input name="name" defaultValue={plan.name} />
              </div>
              <div className="field">
                <label>Monthly USD</label>
                <input
                  name="monthlyPriceUsd"
                  type="number"
                  step="0.01"
                  min="0"
                  defaultValue={plan.monthlyPriceUsd}
                />
              </div>
              <div className="field">
                <label>Annual USD</label>
                <input
                  name="annualPriceUsd"
                  type="number"
                  step="0.01"
                  min="0"
                  defaultValue={plan.annualPriceUsd}
                />
              </div>
            </div>
            <div className="row">
              <div className="field" style={{ flex: 1 }}>
                <label>Description</label>
                <input name="description" defaultValue={plan.description} />
              </div>
              <div className="field">
                <label>Monthly AI tokens</label>
                <input
                  name="monthlyAiTokens"
                  type="number"
                  step="1000"
                  min={-1}
                  defaultValue={plan.monthlyAiTokens}
                />
                <p className="muted" style={{ margin: "4px 0 0", fontSize: 12 }}>
                  Chat + email drafts. Use -1 for unlimited.
                </p>
              </div>
            </div>
            <div className="row">
              <label>
                <input
                  type="checkbox"
                  name="active"
                  defaultChecked={plan.active}
                />{" "}
                Active (visible to merchants)
              </label>
              <label>
                <input
                  type="checkbox"
                  name="hasEmailSupport"
                  defaultChecked={plan.hasEmailSupport}
                />{" "}
                Email support
              </label>
              <button type="submit" disabled={busy}>
                Save {plan.name}
              </button>
            </div>
          </Form>
        </div>
      ))}
    </div>
  );
}
