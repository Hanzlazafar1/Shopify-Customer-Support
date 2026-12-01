import type { LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { requireOwner } from "../services/owner-auth.server";
import {
  getTrialDaysRemaining,
  listMerchantSubscriptions,
} from "../services/billing.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  await requireOwner(request);
  const merchants = await listMerchantSubscriptions();
  return {
    merchants: merchants.map((m) => ({
      shop: m.shop,
      status: m.subscription?.status || "none",
      planName: m.subscription?.plan?.name || "—",
      interval: m.subscription?.interval || null,
      price:
        m.subscription?.plan && m.subscription.interval
          ? m.subscription.interval === "ANNUAL"
            ? m.subscription.plan.annualPriceUsd
            : m.subscription.plan.monthlyPriceUsd
          : null,
      trialDaysLeft: getTrialDaysRemaining(
        m.subscription?.trialEndsAt ?? null,
      ),
      updatedAt: m.subscription?.updatedAt?.toISOString() || null,
    })),
  };
};

export default function OwnerMerchants() {
  const { merchants } = useLoaderData<typeof loader>();

  return (
    <div>
      <h2 style={{ marginTop: 0 }}>Merchants</h2>
      <div className="card">
        {merchants.length === 0 ? (
          <p className="muted">No shops installed yet.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Shop</th>
                <th>Plan</th>
                <th>Billing</th>
                <th>Status</th>
                <th>Trial left</th>
              </tr>
            </thead>
            <tbody>
              {merchants.map((m) => (
                <tr key={m.shop}>
                  <td>{m.shop}</td>
                  <td>{m.planName}</td>
                  <td>
                    {m.price != null
                      ? `$${m.price.toFixed(2)} USD / ${
                          m.interval === "ANNUAL" ? "yr" : "mo"
                        }`
                      : "—"}
                  </td>
                  <td>
                    <span
                      className={`badge ${
                        m.status === "active"
                          ? "ok"
                          : m.status === "pending"
                            ? "warn"
                            : "bad"
                      }`}
                    >
                      {m.status}
                    </span>
                  </td>
                  <td>
                    {m.trialDaysLeft == null
                      ? "—"
                      : m.trialDaysLeft > 0
                        ? `${m.trialDaysLeft}d`
                        : "ended"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
