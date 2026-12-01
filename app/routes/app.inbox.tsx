import { useMemo, useState } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import {
  Form,
  useActionData,
  useLoaderData,
  useNavigation,
} from "react-router";
import { authenticate } from "../shopify.server";
import db from "../db.server";
import { merchantDecideReturn } from "../services/refund-return.server";
import { reasonLabel } from "../services/refund-return";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = session.shop;
  const url = new URL(request.url);
  const initialStatus = (url.searchParams.get("status") || "all").toLowerCase();
  const initialId = url.searchParams.get("id") || "";

  const returns = await db.returnRequestLog.findMany({
    where: { shop },
    orderBy: { createdAt: "desc" },
    take: 100,
  });

  return {
    initialStatus,
    initialId,
    returns: returns.map((r) => ({
      id: r.id,
      channel: "Return request",
      customer: r.customerEmail,
      subject: `${r.returnName || "Return"} · ${r.orderName}`,
      preview: `${r.itemTitle} ×${r.quantity} · ${r.reason}${r.note ? ` · ${r.note}` : ""}`,
      status: r.status,
      orderName: r.orderName,
      itemTitle: r.itemTitle,
      quantity: r.quantity,
      reason: r.reason,
      note: r.note,
      returnName: r.returnName,
      shopifyReturnId: r.shopifyReturnId,
      refundAmount: r.refundAmount,
      currency: r.currency,
      updated: r.updatedAt.toISOString(),
      created: r.createdAt.toISOString(),
    })),
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const formData = await request.formData();
  const intent = String(formData.get("intent") || "");
  const id = String(formData.get("id") || "");

  if (intent === "approve" || intent === "decline") {
    const result = await merchantDecideReturn({
      shop: session.shop,
      localId: id,
      decision: intent,
    });
    return result.ok
      ? { ok: true, message: `Request ${result.status}` }
      : { ok: false, message: result.summary };
  }

  return { ok: false, message: "Unknown action" };
};

function money(amount: number | null | undefined, currency = "USD") {
  if (amount == null || Number.isNaN(amount)) return "—";
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: currency || "USD",
    }).format(amount);
  } catch {
    return `${currency} ${Number(amount).toFixed(2)}`;
  }
}

function formatWhen(iso: string) {
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return iso;
  }
}

/** Map UI filter → matching statuses */
function matchesFilter(status: string, filter: string) {
  const s = status.toUpperCase();
  if (filter === "all") return true;
  if (filter === "requested") return s === "REQUESTED";
  if (filter === "open") return s === "OPEN" || s === "CLOSED"; // approved (+ closed)
  if (filter === "declined") return s === "DECLINED" || s === "CANCELED";
  return s === filter.toUpperCase();
}

export default function InboxPage() {
  const { returns, initialStatus, initialId } = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const navigation = useNavigation();
  const busy = navigation.state !== "idle";

  const validInitial = ["requested", "open", "declined", "all"].includes(
    initialStatus,
  )
    ? initialStatus
    : "all";

  const [filter, setFilter] = useState(validInitial);
  const [selectedId, setSelectedId] = useState<string | null>(
    initialId || null,
  );

  const filters = [
    { key: "requested", label: "Requested" },
    { key: "open", label: "Approved" },
    { key: "declined", label: "Declined" },
    { key: "all", label: "All" },
  ] as const;

  const filtered = useMemo(
    () => returns.filter((t) => matchesFilter(t.status, filter)),
    [returns, filter],
  );

  // Selection must stay inside current filter list
  const selected = useMemo(() => {
    if (selectedId) {
      const inFilter = filtered.find((t) => t.id === selectedId);
      if (inFilter) return inFilter;
    }
    return filtered[0] || null;
  }, [filtered, selectedId]);

  return (
    <s-page heading="Inbox">
      <style>{`
        .inbox { display: grid; grid-template-columns: 300px 1fr; gap: 0; min-height: 520px; border: 1px solid #e1e3e5; border-radius: 12px; overflow: hidden; background: #fff; max-width: 1100px; margin: 8px auto 24px; font-family: system-ui, sans-serif; color: #202223; }
        .side { border-right: 1px solid #e1e3e5; background: #fafbfb; display: flex; flex-direction: column; }
        .filters { display: flex; gap: 6px; padding: 12px; flex-wrap: wrap; border-bottom: 1px solid #e1e3e5; }
        .chip { border: 1px solid #c9cccf; background: #fff; border-radius: 999px; padding: 4px 10px; font-size: 12px; font-weight: 600; cursor: pointer; }
        .chip.on { background: #008060; color: #fff; border-color: #008060; }
        .list { overflow: auto; flex: 1; }
        .item { padding: 12px 14px; border-bottom: 1px solid #f1f2f3; cursor: pointer; text-align: left; width: 100%; background: transparent; border-left: 0; border-right: 0; border-top: 0; font: inherit; color: inherit; }
        .item:hover, .item.on { background: #eefbf6; }
        .item .who { font-weight: 700; font-size: 13px; }
        .item .sub { font-size: 12px; color: #6d7175; margin-top: 2px; }
        .item .meta { display: flex; justify-content: space-between; margin-top: 6px; font-size: 11px; color: #8c9196; }
        .main { padding: 18px 20px; display: flex; flex-direction: column; gap: 10px; }
        .badge { display: inline-block; font-size: 11px; font-weight: 700; padding: 2px 8px; border-radius: 999px; background: #eef0f2; }
        .badge.requested { background: #fff4e5; color: #8a6116; }
        .badge.open, .badge.closed { background: #e6f4ea; color: #137333; }
        .badge.declined, .badge.canceled { background: #fbeae5; color: #8e1f0b; }
        .thread-title { margin: 8px 0 4px; font-size: 20px; font-weight: 800; }
        .detail { background: #f6f6f7; border-radius: 10px; padding: 14px; font-size: 14px; line-height: 1.55; }
        .detail dt { font-size: 11px; color: #6d7175; font-weight: 700; margin-top: 8px; }
        .detail dd { margin: 2px 0 0; }
        .actions { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 8px; }
        .btn { border: none; border-radius: 8px; padding: 10px 14px; font-weight: 700; cursor: pointer; font-size: 13px; }
        .btn:disabled { opacity: 0.6; cursor: not-allowed; }
        .btn.ok { background: #008060; color: #fff; }
        .btn.bad { background: #d72c0d; color: #fff; }
        .banner { max-width: 1100px; margin: 0 auto 8px; padding: 10px 12px; border-radius: 8px; font-size: 13px; font-family: system-ui, sans-serif; }
        .banner.ok { background: #e6f4ea; color: #137333; }
        .banner.bad { background: #fbeae5; color: #8e1f0b; }
        .topnote { max-width: 1100px; margin: 0 auto 8px; color: #6d7175; font-size: 13px; font-family: system-ui, sans-serif; }
        .empty { padding: 28px; color: #6d7175; text-align: center; }
        @media (max-width: 800px) { .inbox { grid-template-columns: 1fr; } .side { max-height: 260px; } }
      `}</style>

      <p className="topnote">
        Return / refund requests from the storefront chat appear here for
        merchant review.
      </p>

      {actionData?.message ? (
        <div className={`banner ${actionData.ok ? "ok" : "bad"}`}>
          {actionData.message}
        </div>
      ) : null}

      <div className="inbox">
        <aside className="side">
          <div className="filters">
            {filters.map((f) => (
              <button
                key={f.key}
                type="button"
                className={`chip${filter === f.key ? " on" : ""}`}
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setFilter(f.key);
                  // Reset selection to first item in the new filter
                  const nextList = returns.filter((t) =>
                    matchesFilter(t.status, f.key),
                  );
                  setSelectedId(nextList[0]?.id || null);
                }}
              >
                {f.label}
                {f.key !== "all"
                  ? ` (${returns.filter((t) => matchesFilter(t.status, f.key)).length})`
                  : ` (${returns.length})`}
              </button>
            ))}
          </div>
          <div className="list">
            {filtered.length === 0 ? (
              <div className="empty">No return requests in this filter.</div>
            ) : (
              filtered.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  className={`item${selected?.id === t.id ? " on" : ""}`}
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setSelectedId(t.id);
                  }}
                >
                  <div className="who">{t.customer}</div>
                  <div className="sub">{t.subject}</div>
                  <div className="meta">
                    <span>{t.channel}</span>
                    <span>
                      {t.status === "OPEN"
                        ? "APPROVED"
                        : t.status === "CLOSED"
                          ? "CLOSED"
                          : t.status}
                    </span>
                  </div>
                </button>
              ))
            )}
          </div>
        </aside>

        <section className="main">
          {selected ? (
            <>
              <div>
                <span className={`badge ${selected.status.toLowerCase()}`}>
                  {selected.status === "OPEN"
                    ? "APPROVED"
                    : selected.status === "CLOSED"
                      ? "CLOSED"
                      : selected.status}
                </span>{" "}
                <span className="badge">{selected.channel}</span>
              </div>
              <h2 className="thread-title">{selected.subject}</h2>
              <div style={{ fontSize: 13, color: "#6d7175" }}>
                {selected.customer} · {formatWhen(selected.created)}
              </div>

              <dl className="detail">
                <dt>Order</dt>
                <dd>{selected.orderName}</dd>
                <dt>Item</dt>
                <dd>
                  {selected.itemTitle} ×{selected.quantity}
                </dd>
                <dt>Reason</dt>
                <dd>{reasonLabel(selected.reason)}</dd>
                {selected.note ? (
                  <>
                    <dt>Customer note</dt>
                    <dd>{selected.note}</dd>
                  </>
                ) : null}
                {selected.returnName ? (
                  <>
                    <dt>Shopify return</dt>
                    <dd>{selected.returnName}</dd>
                  </>
                ) : null}
                <dt>Est. refund amount</dt>
                <dd>{money(selected.refundAmount, selected.currency)}</dd>
                <dt>Decision</dt>
                <dd>
                  {selected.status === "REQUESTED"
                    ? "Pending merchant approve / decline"
                    : selected.status === "OPEN" || selected.status === "CLOSED"
                      ? "Approved"
                      : selected.status === "DECLINED"
                        ? "Declined"
                        : selected.status}
                </dd>
              </dl>

              {selected.status === "REQUESTED" ? (
                <div className="actions">
                  <Form method="post">
                    <input type="hidden" name="id" value={selected.id} />
                    <input type="hidden" name="intent" value="approve" />
                    <button type="submit" className="btn ok" disabled={busy}>
                      Approve return
                    </button>
                  </Form>
                  <Form method="post">
                    <input type="hidden" name="id" value={selected.id} />
                    <input type="hidden" name="intent" value="decline" />
                    <button type="submit" className="btn bad" disabled={busy}>
                      Decline
                    </button>
                  </Form>
                </div>
              ) : (
                <p style={{ fontSize: 13, color: "#6d7175" }}>
                  No further action needed in app (status:{" "}
                  {selected.status === "OPEN" ? "APPROVED" : selected.status}).
                </p>
              )}
            </>
          ) : (
            <div className="empty">
              No return requests in this filter. Try <strong>All</strong> or
              another tab.
            </div>
          )}
        </section>
      </div>
    </s-page>
  );
}
