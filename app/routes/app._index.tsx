import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Link, useFetcher, useLoaderData, useSearchParams } from "react-router";
import { authenticate } from "../shopify.server";
import db from "../db.server";
import {
  getShopSubscription,
  getTrialDaysRemaining,
  isSubscriptionUsable,
} from "../services/billing.server";
import { reasonLabel } from "../services/refund-return";

function money(amount: number | null | undefined, currency = "USD") {
  if (amount == null || Number.isNaN(amount)) return "—";
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: currency || "USD",
    }).format(amount);
  } catch {
    return `${currency} ${amount.toFixed(2)}`;
  }
}

function waitLabel(iso: string) {
  const ms = Date.now() - new Date(iso).getTime();
  const mins = Math.max(0, Math.floor(ms / 60000));
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 48) return `${hrs}h`;
  return `${Math.floor(hrs / 24)}d`;
}

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = session.shop;
  const formData = await request.formData();
  const intent = formData.get("intent");

  if (intent === "reindex") {
    const { indexStoreKnowledge } = await import("../services/store-rag.server");
    const result = await indexStoreKnowledge(shop);
    return { ok: result.ok, count: result.indexedCount, error: result.error };
  }
  return null;
};

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = session.shop;
  const subscription = await getShopSubscription(shop);

  const startOfDay = new Date();
  startOfDay.setHours(0, 0, 0, 0);

  const [
    activeConversations,
    conversationsToday,
    returns,
    pendingReturns,
    storeEmbeddingsCount,
  ] = await Promise.all([
    db.chatConversation.count({
      where: { shop, status: "active" },
    }),
    db.chatConversation.count({
      where: { shop, createdAt: { gte: startOfDay } },
    }),
    db.returnRequestLog.findMany({
      where: { shop },
      orderBy: { updatedAt: "desc" },
      take: 50,
    }),
    db.returnRequestLog.findMany({
      where: { shop, status: "REQUESTED" },
      orderBy: { createdAt: "desc" },
      take: 10,
    }),
    db.storeEmbedding.count({
      where: { shop },
    }),
  ]);

  // Auto-index store knowledge if empty
  if (storeEmbeddingsCount === 0) {
    const { indexStoreKnowledge } = await import("../services/store-rag.server");
    void indexStoreKnowledge(shop);
  }

  const requested = returns.filter((r) => r.status === "REQUESTED").length;
  const approved = returns.filter(
    (r) => r.status === "OPEN" || r.status === "CLOSED",
  ).length;
  const declined = returns.filter((r) => r.status === "DECLINED").length;

  const approvedAmount = returns
    .filter((r) => r.status === "OPEN" || r.status === "CLOSED")
    .reduce((sum, r) => sum + (r.refundAmount || 0), 0);
  const pendingAmount = returns
    .filter((r) => r.status === "REQUESTED")
    .reduce((sum, r) => sum + (r.refundAmount || 0), 0);
  const currency =
    returns.find((r) => r.currency)?.currency ||
    pendingReturns[0]?.currency ||
    "USD";

  // Rough automation: conversations with AI messages / total messages today
  const messagesToday = await db.chatMessage.findMany({
    where: { createdAt: { gte: startOfDay }, conversation: { shop } },
    select: { sender: true },
  });
  const aiCount = messagesToday.filter((m) => m.sender === "ai").length;
  const totalMsg = messagesToday.length;
  const aiAutomationRate =
    totalMsg === 0 ? 0 : Math.round((aiCount / totalMsg) * 100);

  return {
    shop,
    billing: {
      hasAccess: isSubscriptionUsable(subscription),
      planName: subscription?.plan?.name || null,
      trialDaysLeft: getTrialDaysRemaining(subscription?.trialEndsAt ?? null),
    },
    stats: {
      activeConversations,
      conversationsToday,
      aiAutomationRate,
      storeEmbeddingsCount,
      returns: {
        requested,
        approved,
        declined,
        pendingAmount,
        approvedAmount,
        currency,
      },
      pendingApprovals: pendingReturns.map((r) => ({
        id: r.id,
        customer: r.customerEmail,
        topic: `Return ${r.orderName}`,
        wait: waitLabel(r.createdAt.toISOString()),
        amount: r.refundAmount,
        currency: r.currency,
      })),
      recentReturns: returns.slice(0, 15).map((r) => ({
        id: r.id,
        orderName: r.orderName,
        customer: r.customerEmail,
        itemTitle: r.itemTitle,
        quantity: r.quantity,
        reason: r.reason,
        status: r.status,
        amount: r.refundAmount,
        currency: r.currency,
        updatedAt: r.updatedAt.toISOString(),
      })),
    },
  };
};

export default function Dashboard() {
  const { billing, stats } = useLoaderData<typeof loader>();
  const fetcher = useFetcher<any>();
  const [searchParams] = useSearchParams();
  const justUnlocked = searchParams.get("welcome") === "1";
  const cur = stats.returns.currency;

  const totalIndexed = fetcher.data?.count ?? stats.storeEmbeddingsCount;
  const isSyncing = fetcher.state === "submitting" || fetcher.state === "loading";

  return (
    <s-page heading="Dashboard">
      <style>{pageCss}</style>

      {justUnlocked ? (
        <s-banner tone="success">
          Full access unlocked · Plan: <strong>{billing.planName}</strong>
          {billing.trialDaysLeft != null && billing.trialDaysLeft > 0
            ? ` · ${billing.trialDaysLeft}-day trial active`
            : ""}
          . Configure AI under <Link to="/app/ai-rules">AI Rules</Link>.
        </s-banner>
      ) : null}

      <div className="dash">
        <p className="muted">Live store activity from chat + return requests.</p>

        <div className="stat-row">
          <div className="stat-card">
            <div className="stat-label">Active conversations</div>
            <div className="stat-value">{stats.activeConversations}</div>
            <div className="stat-sub">
              {stats.conversationsToday} started today
            </div>
          </div>
          <div className="stat-card">
            <div className="stat-label">Returns requested</div>
            <div className="stat-value">{stats.returns.requested}</div>
            <div className="stat-sub">
              Pending review · {money(stats.returns.pendingAmount, cur)}
            </div>
          </div>
          <div className="stat-card accent">
            <div className="stat-label">Approved returns</div>
            <div className="stat-value">{stats.returns.approved}</div>
            <div className="stat-sub">
              Est. total {money(stats.returns.approvedAmount, cur)}
            </div>
          </div>
        </div>

        <div className="stat-row three">
          <div className="stat-card">
            <div className="stat-label">Declined returns</div>
            <div className="stat-value">{stats.returns.declined}</div>
            <div className="stat-sub">Merchant declined</div>
          </div>
          <div className="stat-card">
            <div className="stat-label">AI reply share</div>
            <div className="stat-value">{stats.aiAutomationRate}%</div>
            <div className="stat-sub">Of messages today</div>
          </div>
          <div className="stat-card">
            <div className="stat-label">Pending amount</div>
            <div className="stat-value sm">
              {money(stats.returns.pendingAmount, cur)}
            </div>
            <div className="stat-sub">Awaiting approve/decline</div>
          </div>
        </div>

        <div className="panel" style={{ borderLeft: "4px solid #108043", marginBottom: 16 }}>
          <div className="panel-head">
            <div>
              <h2 style={{ display: "flex", alignItems: "center", gap: 8, margin: 0 }}>
                <span>🧠</span> Store Knowledge (AI RAG Engine)
              </h2>
              <p style={{ margin: "4px 0 0", color: "#616161", fontSize: 13 }}>
                Local open-source vector embeddings powering real-time product search and store policy Q&amp;A.
              </p>
            </div>
            <fetcher.Form method="post">
              <input type="hidden" name="intent" value="reindex" />
              <button
                type="submit"
                className="link-btn"
                disabled={isSyncing}
                style={{
                  cursor: isSyncing ? "wait" : "pointer",
                  padding: "6px 14px",
                  fontWeight: 600,
                  background: isSyncing ? "#f1f1f1" : undefined,
                }}
              >
                {isSyncing ? "Indexing Store Knowledge..." : "🔄 Re-Index Store"}
              </button>
            </fetcher.Form>
          </div>
          <div style={{ display: "flex", gap: 24, marginTop: 12, fontSize: 13 }}>
            <div>
              <span className="muted">Indexed Knowledge:</span>{" "}
              <strong style={{ color: "#108043" }}>{totalIndexed} documents</strong>
            </div>
            <div>
              <span className="muted">Model:</span> <strong>all-MiniLM-L6-v2</strong> (Local Open-Source)
            </div>
            <div>
              <span className="muted">Status:</span>{" "}
              <span style={{ color: "#108043", fontWeight: 600 }}>● Active &amp; Ready</span>
            </div>
          </div>
        </div>

        <div className="panel">
          <div className="panel-head">
            <h2>Pending return approvals</h2>
            <Link to="/app/inbox?status=requested">Open Inbox →</Link>
          </div>
          {stats.pendingApprovals.length === 0 ? (
            <p className="empty">No pending return requests.</p>
          ) : (
            <table className="table">
              <thead>
                <tr>
                  <th>Customer</th>
                  <th>Order</th>
                  <th>Est. amount</th>
                  <th>Waiting</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {stats.pendingApprovals.map((row) => (
                  <tr key={row.id}>
                    <td>{row.customer}</td>
                    <td>{row.topic.replace("Return ", "")}</td>
                    <td>{money(row.amount, row.currency)}</td>
                    <td>{row.wait}</td>
                    <td>
                      <Link
                        to={`/app/inbox?status=requested&id=${row.id}`}
                        className="link-btn"
                      >
                        Review
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        <div className="panel" style={{ marginTop: 16 }}>
          <div className="panel-head">
            <h2>Return / refund details</h2>
            <Link to="/app/inbox">All in Inbox →</Link>
          </div>
          {stats.recentReturns.length === 0 ? (
            <p className="empty">
              No return requests yet. Chat Refund &amp; Returns flow will fill
              this list.
            </p>
          ) : (
            <table className="table">
              <thead>
                <tr>
                  <th>Order #</th>
                  <th>Customer</th>
                  <th>Item</th>
                  <th>Reason</th>
                  <th>Status</th>
                  <th>Est. amount</th>
                </tr>
              </thead>
              <tbody>
                {stats.recentReturns.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <Link
                        to={`/app/inbox?id=${r.id}&status=${r.status.toLowerCase()}`}
                        className="link-btn"
                      >
                        {r.orderName}
                      </Link>
                    </td>
                    <td>{r.customer}</td>
                    <td>
                      {r.itemTitle} ×{r.quantity}
                    </td>
                    <td>{reasonLabel(r.reason)}</td>
                    <td>
                      <span className={`badge ${r.status.toLowerCase()}`}>
                        {r.status === "OPEN"
                          ? "APPROVED"
                          : r.status === "CLOSED"
                            ? "REFUNDED/CLOSED"
                            : r.status}
                      </span>
                    </td>
                    <td>{money(r.amount, r.currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </s-page>
  );
}

const pageCss = `
  .dash { max-width: 1000px; margin: 0 auto; padding: 8px 4px 24px; font-family: system-ui, sans-serif; color: #202223; }
  .muted { color: #6d7175; margin: 0 0 16px; }
  .stat-row { display: grid; grid-template-columns: repeat(3, 1fr); gap: 14px; margin-bottom: 14px; }
  .stat-card { background: #fff; border: 1px solid #e1e3e5; border-radius: 12px; padding: 16px 18px; box-shadow: 0 1px 3px rgba(0,0,0,.04); }
  .stat-card.accent { border-color: #a5d6a7; background: linear-gradient(180deg, #f3fbf8, #fff); }
  .stat-label { font-size: 13px; color: #6d7175; font-weight: 600; }
  .stat-value { font-size: 32px; font-weight: 800; margin: 6px 0 2px; letter-spacing: -0.02em; }
  .stat-value.sm { font-size: 22px; }
  .stat-sub { font-size: 12px; color: #8c9196; }
  .panel { background: #fff; border: 1px solid #e1e3e5; border-radius: 12px; padding: 16px 18px; }
  .panel-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px; }
  .panel-head h2 { margin: 0; font-size: 16px; }
  .panel-head a { font-size: 13px; font-weight: 600; color: #008060; text-decoration: none; }
  .panel-head a:hover { text-decoration: underline; }
  .table { width: 100%; border-collapse: collapse; }
  .table th, .table td { text-align: left; padding: 10px 6px; border-bottom: 1px solid #f1f2f3; font-size: 13px; vertical-align: top; }
  .table th { color: #6d7175; font-weight: 600; }
  .link-btn { color: #008060; font-weight: 700; text-decoration: none; }
  .empty { color: #6d7175; font-size: 13px; margin: 8px 0; }
  .badge { display: inline-block; font-size: 11px; font-weight: 700; padding: 2px 8px; border-radius: 999px; background: #eef0f2; }
  .badge.requested { background: #fff4e5; color: #8a6116; }
  .badge.open { background: #e6f4ea; color: #137333; }
  .badge.closed { background: #e8f0fe; color: #174ea6; }
  .badge.declined, .badge.canceled { background: #fbeae5; color: #8e1f0b; }
  @media (max-width: 720px) { .stat-row { grid-template-columns: 1fr; } }
`;
