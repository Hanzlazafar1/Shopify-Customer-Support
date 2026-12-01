import type { LoaderFunctionArgs } from "react-router";
import { Link, useLoaderData } from "react-router";
import { requireOwner } from "../services/owner-auth.server";
import {
  getBillingSettings,
  listMerchantSubscriptions,
} from "../services/billing.server";
import db from "../db.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  await requireOwner(request);
  const [merchants, settings, plans] = await Promise.all([
    listMerchantSubscriptions(),
    getBillingSettings(),
    db.plan.findMany({ orderBy: { sortOrder: "asc" } }),
  ]);

  const activeCount = merchants.filter(
    (m) => m.subscription?.status === "active",
  ).length;

  return {
    totalMerchants: merchants.length,
    activeCount,
    trialEnabled: settings.trialEnabled,
    trialDays: settings.trialDays,
    plans,
  };
};

export default function OwnerDashboard() {
  const data = useLoaderData<typeof loader>();

  return (
    <div>
      <h2 style={{ marginTop: 0 }}>Dashboard</h2>
      <div className="card">
        <p>
          <strong>{data.totalMerchants}</strong> merchant shop(s) ·{" "}
          <strong>{data.activeCount}</strong> active subscription(s)
        </p>
        <p className="muted">
          Trial:{" "}
          {data.trialEnabled
            ? `ON · ${data.trialDays} day(s)`
            : "OFF (billing starts immediately)"}{" "}
          · Currency: USD
        </p>
        <p>
          <Link to="/owner/merchants">View merchants →</Link>
          {" · "}
          <Link to="/owner/plans">Edit prices & trial →</Link>
        </p>
      </div>

      <div className="card">
        <h3>Plans</h3>
        <table>
          <thead>
            <tr>
              <th>Plan</th>
              <th>Monthly</th>
              <th>Annual</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {data.plans.map((p) => (
              <tr key={p.id}>
                <td>{p.name}</td>
                <td>${p.monthlyPriceUsd.toFixed(2)}</td>
                <td>${p.annualPriceUsd.toFixed(2)}</td>
                <td>
                  <span className={`badge ${p.active ? "ok" : "bad"}`}>
                    {p.active ? "Active" : "Hidden"}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
