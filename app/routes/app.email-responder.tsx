import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import {
  Link,
  useFetcher,
  useLoaderData,
  useRevalidator,
} from "react-router";
import { useEffect, useMemo, useState } from "react";
import { authenticate } from "../shopify.server";
import { getShopSubscription, hasEmailAccess } from "../services/billing.server";
import {
  clearQuotaErrorIfAny,
  getPublicConnection,
} from "../services/email/connection.server";
import { syncIfStale, syncShopInbox } from "../services/email/sync.server";
import { sendTicketReply } from "../services/email/send.server";
import { normalizeSubject } from "../services/email/mail-types";
import db from "../db.server";

type View = "inbox" | "drafts" | "sent";

const AUTOSYNC_MS = 90_000;

function formatWhen(iso: Date | string) {
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return String(iso);
  }
}

type TicketRow = {
  id: string;
  threadKey: string;
  direction: string;
  customerEmail: string;
  subject: string;
  body: string;
  status: string;
  category: string;
  date: string;
  receivedAt: string;
  aiDraft: string;
};

type ThreadGroup = {
  key: string;
  subject: string;
  peer: string;
  category: string;
  latestAt: number;
  messages: TicketRow[];
  focus: TicketRow;
};

function groupThreads(tickets: TicketRow[], view: View): ThreadGroup[] {
  const focusRows =
    view === "inbox"
      ? tickets.filter((t) => t.status === "inbox" || t.status === "draft")
      : view === "drafts"
        ? tickets.filter((t) => t.status === "draft")
        : tickets.filter((t) => t.status === "sent");

  const byKey = new Map<string, ThreadGroup>();

  for (const focus of focusRows) {
    const key = focus.threadKey || `solo:${focus.id}`;
    let g = byKey.get(key);
    if (!g) {
      const threadMsgs = tickets
        .filter((t) =>
          focus.threadKey ? t.threadKey === focus.threadKey : t.id === focus.id,
        )
        .slice()
        .sort(
          (a, b) =>
            new Date(a.receivedAt).getTime() - new Date(b.receivedAt).getTime(),
        );
      g = {
        key,
        subject: normalizeSubject(focus.subject),
        peer: focus.customerEmail,
        category: focus.category || "General",
        latestAt: new Date(focus.receivedAt).getTime(),
        messages: threadMsgs.length ? threadMsgs : [focus],
        focus,
      };
      byKey.set(key, g);
    } else if (new Date(focus.receivedAt).getTime() > g.latestAt) {
      g.focus = focus;
      g.latestAt = new Date(focus.receivedAt).getTime();
      g.peer = focus.customerEmail;
      g.subject = normalizeSubject(focus.subject);
      g.category = focus.category || g.category;
    }
  }

  return [...byKey.values()].sort((a, b) => b.latestAt - a.latestAt);
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session, redirect } = await authenticate.admin(request);
  const shop = session.shop;
  const subscription = await getShopSubscription(shop);
  if (!hasEmailAccess(subscription)) throw redirect("/app/settings");

  await clearQuotaErrorIfAny(shop);
  const connection = await getPublicConnection(shop);

  let syncPhase: "idle" | "synced" | "error" = "idle";
  let syncNote: string | null = null;
  if (connection && connection.status !== "ERROR") {
    const sync = await syncIfStale(shop, AUTOSYNC_MS);
    if (sync && !sync.ok) {
      syncPhase = "error";
      syncNote = sync.error || "Sync failed.";
    } else if (sync?.ok) {
      syncPhase = "synced";
      if (sync.error) syncNote = sync.error;
    }
  }

  const rows = await db.emailTicket.findMany({
    where: { shop },
    orderBy: { receivedAt: "desc" },
    take: 200,
  });

  return {
    shop,
    connection,
    syncPhase,
    syncNote,
    autosyncSeconds: AUTOSYNC_MS / 1000,
    tickets: rows.map(
      (t): TicketRow => ({
        id: t.id,
        threadKey: t.threadKey || "",
        direction: t.direction || "inbound",
        customerEmail: t.fromAddress,
        subject: t.subject,
        body: t.fullBody || t.bodyPreview,
        status: t.status,
        category: t.category || "General",
        date: formatWhen(t.receivedAt),
        receivedAt: t.receivedAt.toISOString(),
        aiDraft: t.aiDraft || "",
      }),
    ),
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = session.shop;
  const subscription = await getShopSubscription(shop);
  if (!hasEmailAccess(subscription)) {
    return { success: false, message: "Your plan does not include email support." };
  }

  const form = await request.formData();
  const actionType = String(form.get("actionType") || "");

  if (actionType === "autosync") {
    const result = await syncShopInbox(shop);
    return {
      success: result.ok,
      message: result.ok
        ? result.error || ""
        : result.error || "Sync failed.",
      silent: result.ok && !result.error && result.imported === 0 && result.drafted === 0,
      imported: result.imported,
      drafted: result.drafted,
      preparing: result.ok && result.drafted > 0,
    };
  }

  if (actionType === "regenerate_draft" || actionType === "generate_draft") {
    const ticketId = String(form.get("ticketId") || "");
    const ticket = await db.emailTicket.findFirst({
      where: { id: ticketId, shop },
    });
    if (!ticket) return { success: false, message: "Ticket not found." };
    try {
      const { generateEmailDraft } = await import("../services/email/draft.server");
      let threadHistory = "";
      if (ticket.threadKey) {
        const prior = await db.emailTicket.findMany({
          where: { shop, threadKey: ticket.threadKey, id: { not: ticket.id } },
          orderBy: { receivedAt: "asc" },
          take: 5,
        });
        threadHistory = prior
          .map((m) => {
            const who = m.direction === "outbound" ? "Support" : "Customer";
            const text =
              m.direction === "outbound" && m.aiDraft
                ? m.aiDraft
                : m.fullBody || m.bodyPreview;
            return `[${who}] ${(text || "").slice(0, 1000)}`;
          })
          .join("\n\n---\n\n");
      }
      const result = await generateEmailDraft({
        fromAddress: ticket.fromAddress,
        subject: ticket.subject,
        body: ticket.fullBody || ticket.bodyPreview,
        threadHistory: threadHistory || undefined,
        shop,
      });
      await db.emailTicket.update({
        where: { id: ticket.id },
        data: {
          aiDraft: result.draft,
          category: result.category,
          status: "draft",
        },
      });
      return { success: true, message: "Draft ready." };
    } catch (err) {
      return {
        success: false,
        message: err instanceof Error ? err.message : "Draft generation failed.",
      };
    }
  }

  if (actionType === "send_approved_reply") {
    const ticketId = String(form.get("ticketId") || "");
    const finalMessage = String(form.get("finalMessage") ?? "").trim();
    const result = await sendTicketReply({ shop, ticketId, finalMessage });
    return { success: result.ok, message: result.message };
  }

  if (actionType === "save_draft") {
    const ticketId = String(form.get("ticketId") || "");
    const finalMessage = String(form.get("finalMessage") ?? "").trim();
    if (!ticketId) return { success: false, message: "Ticket missing." };
    await db.emailTicket.updateMany({
      where: { id: ticketId, shop },
      data: { aiDraft: finalMessage, status: "draft" },
    });
    return { success: true, message: "Draft saved." };
  }

  if (actionType === "delete_tickets") {
    const ids = String(form.get("ticketIds") || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (!ids.length) return { success: false, message: "Nothing selected." };

    const rows = await db.emailTicket.findMany({
      where: { shop, id: { in: ids } },
      select: { id: true, threadKey: true },
    });
    const threadKeys = [
      ...new Set(rows.map((r) => r.threadKey).filter((k) => k && k.length > 0)),
    ];

    await db.emailTicket.deleteMany({
      where: {
        shop,
        OR: [
          { id: { in: ids } },
          ...(threadKeys.length ? [{ threadKey: { in: threadKeys } }] : []),
        ],
      },
    });

    return {
      success: true,
      message: `Deleted ${ids.length} conversation(s).`,
    };
  }

  return { success: false, message: "Invalid request." };
};

/** Build Customer → You → Customer → You without duplicates. */
function buildConversationBubbles(messages: TicketRow[]) {
  const sorted = [...messages].sort(
    (a, b) =>
      new Date(a.receivedAt).getTime() - new Date(b.receivedAt).getTime(),
  );
  const bubbles: {
    key: string;
    role: "customer" | "you";
    text: string;
    at: string;
  }[] = [];
  const seenYou = new Set<string>();
  const norm = (t: string) =>
    t.replace(/\s+/g, " ").trim().slice(0, 240).toLowerCase();

  for (const m of sorted) {
    if (m.direction !== "outbound") {
      const text = (m.body || "").trim();
      if (text) {
        bubbles.push({
          key: `${m.id}-in`,
          role: "customer",
          text,
          at: m.receivedAt,
        });
      }
    }

    if (m.status === "sent" && m.aiDraft?.trim()) {
      const text = m.aiDraft.trim();
      const n = norm(text);
      if (!seenYou.has(n)) {
        seenYou.add(n);
        bubbles.push({
          key: `${m.id}-out`,
          role: "you",
          text,
          at: m.receivedAt,
        });
      }
    } else if (m.direction === "outbound") {
      const text = (m.aiDraft || m.body || "").trim();
      const n = norm(text);
      if (text && !seenYou.has(n)) {
        seenYou.add(n);
        bubbles.push({
          key: `${m.id}-out`,
          role: "you",
          text,
          at: m.receivedAt,
        });
      }
    }
  }
  return bubbles;
}

export default function EmailResponderIndex() {
  const { tickets, connection, syncNote, autosyncSeconds } =
    useLoaderData<typeof loader>();
  const fetcher = useFetcher<typeof action>();
  const syncFetcher = useFetcher<typeof action>();
  const revalidator = useRevalidator();

  const sending = fetcher.state !== "idle";
  const syncing = syncFetcher.state !== "idle";

  const [currentView, setCurrentView] = useState<View>("inbox");
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [checkedIds, setCheckedIds] = useState<Set<string>>(new Set());
  const [draftCategoryFilter, setDraftCategoryFilter] = useState<string | null>(
    null,
  );
  const [editedDraft, setEditedDraft] = useState("");
  const [toast, setToast] = useState<{ text: string; ok: boolean } | null>(
    syncNote ? { text: syncNote, ok: !/fail|error|paused|invalid/i.test(syncNote) } : null,
  );

  const allTickets = tickets as TicketRow[];
  const threads = useMemo(
    () => groupThreads(allTickets, currentView),
    [allTickets, currentView],
  );

  const draftThreads = useMemo(
    () => groupThreads(allTickets, "drafts"),
    [allTickets],
  );

  const categories = useMemo(() => {
    const map = new Map<string, number>();
    for (const g of draftThreads) {
      const c = g.category || "General";
      map.set(c, (map.get(c) || 0) + 1);
    }
    return [...map.entries()].sort((a, b) => b[1] - a[1]);
  }, [draftThreads]);

  const visibleThreads = useMemo(() => {
    if (currentView !== "drafts" || !draftCategoryFilter) return threads;
    return threads.filter((t) => t.category === draftCategoryFilter);
  }, [threads, currentView, draftCategoryFilter]);

  const selected = useMemo(
    () => visibleThreads.find((t) => t.key === selectedKey) || null,
    [visibleThreads, selectedKey],
  );
  const focusTicket = selected?.focus || null;

  useEffect(() => {
    setSelectedKey(null);
    setEditedDraft("");
    setCheckedIds(new Set());
    if (currentView !== "drafts") setDraftCategoryFilter(null);
  }, [currentView]);

  useEffect(() => {
    if (!selectedKey) return;
    if (!visibleThreads.some((t) => t.key === selectedKey)) setSelectedKey(null);
  }, [visibleThreads, selectedKey]);

  useEffect(() => {
    if (!toast) return;
    const ms = toast.ok ? 2000 : 3500;
    const id = window.setTimeout(() => setToast(null), ms);
    return () => window.clearTimeout(id);
  }, [toast]);

  useEffect(() => {
    if (fetcher.state === "idle" && fetcher.data) {
      if (fetcher.data.message) {
        setToast({ text: fetcher.data.message, ok: !!fetcher.data.success });
      }
      if (fetcher.data.success) {
        revalidator.revalidate();
        const at = fetcher.formData?.get("actionType");
        if (at === "send_approved_reply") {
          setSelectedKey(null);
          setCurrentView("sent");
        }
        if (at === "delete_tickets") {
          setCheckedIds(new Set());
          setSelectedKey(null);
        }
      }
    }
  }, [fetcher.state, fetcher.data, fetcher.formData, revalidator]);

  useEffect(() => {
    if (!focusTicket) return;
    if (fetcher.state !== "idle") return;
    const action = fetcher.formData?.get("actionType");
    if (action !== "regenerate_draft" && action !== "generate_draft") return;
    const fresh = allTickets.find((t) => t.id === focusTicket.id);
    if (fresh?.aiDraft) setEditedDraft(fresh.aiDraft);
  }, [allTickets, focusTicket, fetcher.state, fetcher.formData]);

  useEffect(() => {
    if (syncFetcher.state !== "idle" || !syncFetcher.data) return;
    if (syncFetcher.data.message && !syncFetcher.data.silent) {
      setToast({
        text: syncFetcher.data.message,
        ok: !!syncFetcher.data.success,
      });
    }
    revalidator.revalidate();
  }, [syncFetcher.state, syncFetcher.data, revalidator]);

  useEffect(() => {
    if (!connection || connection.status === "ERROR") return;
    const tick = () => {
      if (document.hidden) return;
      if (syncFetcher.state !== "idle") return;
      const fd = new FormData();
      fd.set("actionType", "autosync");
      syncFetcher.submit(fd, { method: "post" });
    };
    const id = window.setInterval(tick, autosyncSeconds * 1000);
    return () => window.clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connection?.emailAddress, connection?.status, autosyncSeconds]);

  const inboxCount = groupThreads(allTickets, "inbox").length;
  const draftsCount = draftThreads.length;
  const sentCount = groupThreads(allTickets, "sent").length;

  const statusLine = (() => {
    if (!connection) return "Connect Gmail in Settings to start.";
    if (connection.status === "ERROR") {
      return connection.lastError || "Mailbox needs attention in Settings.";
    }
    if (syncing) return "Syncing…";
    const preparing = allTickets.some((t) => t.status === "inbox");
    if (preparing) return "Connected · Preparing drafts…";
    return `Connected · ${connection.provider} · ${connection.emailAddress}`;
  })();

  const handleSelectThread = (g: ThreadGroup) => {
    setSelectedKey(g.key);
    setEditedDraft(g.focus.aiDraft || "");
  };

  const openDraftFromInbox = () => {
    if (!focusTicket || focusTicket.status !== "draft") return;
    setCurrentView("drafts");
    setDraftCategoryFilter(focusTicket.category || "General");
    setSelectedKey(focusTicket.threadKey || `solo:${focusTicket.id}`);
    setEditedDraft(focusTicket.aiDraft || "");
  };

  const visibleFocusIds = visibleThreads.map((g) => g.focus.id);
  const allVisibleChecked =
    visibleFocusIds.length > 0 &&
    visibleFocusIds.every((id) => checkedIds.has(id));

  const toggleCheck = (id: string, on: boolean) => {
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (allVisibleChecked) {
      setCheckedIds(new Set());
      return;
    }
    setCheckedIds(new Set(visibleFocusIds));
  };

  const deleteSelected = () => {
    if (!checkedIds.size) return;
    if (
      !window.confirm(
        `Delete ${checkedIds.size} conversation(s)? This cannot be undone.`,
      )
    ) {
      return;
    }
    fetcher.submit(
      {
        actionType: "delete_tickets",
        ticketIds: [...checkedIds].join(","),
      },
      { method: "post" },
    );
  };

  const conversationBubbles = selected
    ? buildConversationBubbles(selected.messages)
    : [];

  const isGmail = connection?.provider === "GMAIL";

  const displayName = (from: string) => {
    const name = from.replace(/<[^>]+>/, "").trim();
    if (name) return name;
    const m = from.match(/<([^>]+)>/);
    return m?.[1] || from;
  };

  const shortDate = (d: string) => {
    try {
      return new Date(d).toLocaleString(undefined, {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });
    } catch {
      return d;
    }
  };

  return (
    <s-page heading="AI Email Responder">
      <style>{`
        .resp-shell {
          position: relative;
          font-family: "ShopifySans", system-ui, -apple-system, sans-serif;
          color: #1a1c1d;
          padding: 4px 4px 12px;
          box-sizing: border-box;
        }
        .resp-container {
          display: flex; flex-direction: column;
          height: calc(100vh - 148px); min-height: 520px;
          gap: 16px; box-sizing: border-box;
        }
        .conn-row {
          display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;
        }
        .conn-chip {
          display: inline-flex; align-items: center; gap: 8px;
          padding: 8px 14px; border-radius: 999px; font-size: 12px; font-weight: 600;
          background: #edf7f4; color: #0b6e4f; border: 1px solid #c6e6db;
        }
        .conn-chip.warn { background: #fff8eb; color: #8a6116; border-color: #f0d9a8; }
        .conn-chip.err { background: #fdf0ee; color: #b42818; border-color: #f0c4bc; }
        .pulse {
          width: 7px; height: 7px; border-radius: 50%; background: currentColor;
          animation: pulse 1.2s ease infinite; flex-shrink: 0;
        }
        @keyframes pulse { 0%,100%{opacity:1} 50%{opacity:.3} }
        .toast {
          position: absolute; top: 8px; right: 12px; z-index: 20;
          max-width: min(420px, calc(100% - 24px));
          padding: 12px 16px; border-radius: 12px; font-size: 13px; font-weight: 600;
          box-shadow: 0 8px 28px rgba(16,24,40,.14); animation: toastIn .22s ease;
          display: flex; align-items: flex-start; gap: 10px;
        }
        .toast.ok { background: #0b6e4f; color: #fff; }
        .toast.bad { background: #b42818; color: #fff; }
        @keyframes toastIn { from { opacity: 0; transform: translateY(-8px); } to { opacity: 1; transform: none; } }
        .filter-nav {
          display: inline-flex; gap: 4px; flex-wrap: wrap;
          padding: 4px; background: #f1f2f4; border-radius: 14px; width: fit-content; max-width: 100%;
        }
        .nav-pill {
          background: transparent; border: none; padding: 10px 18px;
          border-radius: 11px; font-size: 13px; font-weight: 650; color: #5c5f62; cursor: pointer;
        }
        .nav-pill:hover { background: rgba(255,255,255,.7); }
        .nav-pill.active {
          background: #fff; color: #0b6e4f;
          box-shadow: 0 1px 3px rgba(16,24,40,.08);
        }
        .cat-chips { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
        .cat-chip {
          border: 1px solid #dde1e6; background: #fff; color: #5c5f62;
          border-radius: 999px; padding: 7px 14px; font-size: 12px; font-weight: 600; cursor: pointer;
        }
        .cat-chip:hover { border-color: #b8bec5; }
        .cat-chip.active { background: #edf7f4; border-color: #0b6e4f; color: #0b6e4f; }
        .workspace {
          display: grid; grid-template-columns: minmax(280px, 360px) minmax(0, 1fr);
          gap: 16px; flex: 1; min-height: 0;
          height: calc(100vh - 190px);
        }
        .threads-pane, .review-pane {
          background: #fff; border: 1px solid #e3e5e8; border-radius: 18px;
          display: flex; flex-direction: column; min-height: 0; height: 100%;
          box-shadow: 0 1px 2px rgba(16,24,40,.04); overflow: hidden;
        }
        .list-toolbar {
          display: flex; align-items: center; justify-content: space-between; gap: 10px;
          padding: 12px 16px; border-bottom: 1px solid #eef0f2; background: #fcfcfd; flex-shrink: 0;
        }
        .list-toolbar label {
          display: flex; align-items: center; gap: 8px; font-size: 12px; font-weight: 650;
          color: #5c5f62; cursor: pointer; user-select: none;
        }
        .list-scroll { overflow-y: auto; flex: 1; min-height: 0; }
        .btn-danger {
          background: #fff; color: #b42818; border: 1px solid #efc5bf;
          padding: 7px 12px; border-radius: 9px; font-weight: 700; font-size: 12px; cursor: pointer;
        }
        .btn-danger:hover:not(:disabled) { background: #fdf0ee; }
        .btn-danger:disabled { opacity: 0.4; cursor: not-allowed; }
        .thread-card {
          padding: 14px 16px; border-bottom: 1px solid #f2f3f5; cursor: pointer;
          display: flex; gap: 12px; align-items: flex-start; transition: background .12s ease;
        }
        .thread-check { margin-top: 4px; flex-shrink: 0; accent-color: #0b6e4f; }
        .thread-main { min-width: 0; flex: 1; }
        .thread-card:last-child { border-bottom: none; }
        .thread-card:hover { background: #f8f9fa; }
        .thread-card.selected { background: #f1faf6; box-shadow: inset 3px 0 0 #0b6e4f; }
        .thread-meta { display: flex; justify-content: space-between; align-items: baseline; gap: 10px; }
        .thread-from {
          font-size: 13px; font-weight: 700; color: #1a1c1d;
          white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
        }
        .thread-when { font-size: 11px; color: #8c9196; flex-shrink: 0; }
        .thread-sub {
          font-size: 13px; font-weight: 600; margin-top: 6px; line-height: 1.35; color: #303335;
          display: -webkit-box; -webkit-line-clamp: 1; -webkit-box-orient: vertical; overflow: hidden;
        }
        .thread-body-snippet {
          font-size: 12px; color: #6d7175; display: -webkit-box; -webkit-line-clamp: 2;
          -webkit-box-orient: vertical; overflow: hidden; margin-top: 5px; line-height: 1.45;
        }
        .badge {
          font-size: 10px; font-weight: 700; padding: 3px 9px; border-radius: 999px;
          text-transform: uppercase; display: inline-block; margin-top: 10px; letter-spacing: .03em;
        }
        .badge.prep { background: #fff4e5; color: #8a6116; }
        .badge.ready { background: #edf7f4; color: #0b6e4f; }
        .badge.sent { background: #eef3ff; color: #2c4ec9; }
        .empty-prompt {
          display: flex; justify-content: center; align-items: center; height: 100%;
          padding: 40px 28px; color: #6d7175; font-size: 14px; text-align: center; line-height: 1.55;
        }
        .review-head {
          padding: 16px 20px 14px; border-bottom: 1px solid #eef0f2; flex-shrink: 0; background: #fff;
        }
        .review-title { font-size: 16px; font-weight: 750; line-height: 1.3; margin: 0; letter-spacing: -.01em; }
        .review-sub { font-size: 12px; color: #6d7175; margin-top: 4px; }
        .timeline {
          flex: 1; overflow-y: auto; background: linear-gradient(180deg, #f7f8fa, #f4f5f7);
          padding: 16px 20px; border-bottom: 1px solid #eef0f2; min-height: 0;
        }
        .timeline.tall { flex: 1; min-height: 0; }
        .bubble {
          margin: 0 0 12px; padding: 13px 15px; border-radius: 14px; font-size: 13px;
          line-height: 1.55; white-space: pre-wrap; border: 1px solid #e8eaed; background: #fff;
        }
        .bubble:last-child { margin-bottom: 0; }
        .bubble.inbound { border-left: 3px solid #5b6bd8; }
        .bubble.outbound { border-left: 3px solid #0b6e4f; background: #f3faf7; }
        .bubble-meta {
          font-size: 11px; color: #6d7175; margin-bottom: 7px;
          display: flex; justify-content: space-between; gap: 8px;
        }
        .bubble-role { font-weight: 750; text-transform: uppercase; letter-spacing: .04em; }
        .ai-workbench {
          flex: 1; display: flex; flex-direction: column; min-height: 160px;
          padding: 14px 20px 6px; background: #fff;
        }
        .workbench-hdr { font-size: 11px; font-weight: 750; color: #0b6e4f; margin-bottom: 8px; text-transform: uppercase; letter-spacing: .04em; }
        .section-label { font-size: 11px; font-weight: 750; text-transform: uppercase; letter-spacing: .05em; color: #8c9196; margin: 0 0 10px; }
        .draft-textarea {
          width: 100%; flex: 1; min-height: 120px; padding: 12px 14px; border: 1px solid #dce0e4;
          border-radius: 12px; font-size: 13px; font-family: inherit; line-height: 1.5;
          resize: vertical; box-sizing: border-box; background: #fafbfc;
        }
        .draft-textarea:focus { outline: none; border-color: #0b6e4f; background: #fff; box-shadow: 0 0 0 3px rgba(11,110,79,.12); }
        .workbench-actions {
          padding: 12px 20px; background: white;
          display: flex; justify-content: flex-end; gap: 10px; flex-wrap: wrap; flex-shrink: 0;
          border-top: 1px solid #f2f3f5;
        }
        .btn {
          background: #fff; color: #1a1c1d; border: 1px solid #c9cccf;
          padding: 10px 16px; border-radius: 10px; font-weight: 700; font-size: 13px; cursor: pointer;
        }
        .btn:hover { background: #f6f6f7; }
        .btn-dispatch {
          background: #0b6e4f; color: white; border: none; padding: 10px 22px;
          border-radius: 10px; font-weight: 700; font-size: 13px; cursor: pointer;
        }
        .btn-dispatch:hover:not(:disabled) { background: #095c42; }
        .btn-dispatch:disabled, .btn:disabled { opacity: 0.5; cursor: not-allowed; }
        .muted { font-size: 12px; color: #6d7175; }
        @media (max-width: 900px) {
          .resp-container { height: auto; min-height: 0; }
          .workspace { grid-template-columns: 1fr; }
          .threads-pane { max-height: 340px; }
          .review-pane { min-height: 420px; }
          .timeline { max-height: 220px; }
          .toast { left: 12px; right: 12px; max-width: none; }
        }
      `}</style>

      <div className="resp-shell">
        {toast ? (
          <div className={`toast ${toast.ok ? "ok" : "bad"}`} role="status">
            <span>{toast.text}</span>
          </div>
        ) : null}

        <div className="resp-container">
        <div className="conn-row">
          {!connection ? (
            <div className="conn-chip warn">
              No mailbox connected · <Link to="/app/settings">Settings</Link>
            </div>
          ) : (
            <div
              className={`conn-chip ${
                connection.status === "ERROR" ? "err" : ""
              }`}
            >
              {syncing ? <span className="pulse" /> : null}
              <span>{statusLine}</span>
            </div>
          )}
        </div>

        <div className="filter-nav">
          <button
            type="button"
            className={`nav-pill ${currentView === "inbox" ? "active" : ""}`}
            onClick={() => setCurrentView("inbox")}
          >
            Inbox ({inboxCount})
          </button>
          <button
            type="button"
            className={`nav-pill ${currentView === "drafts" ? "active" : ""}`}
            onClick={() => setCurrentView("drafts")}
          >
            AI Drafts ({draftsCount})
          </button>
          <button
            type="button"
            className={`nav-pill ${currentView === "sent" ? "active" : ""}`}
            onClick={() => setCurrentView("sent")}
          >
            Sent ({sentCount})
          </button>
        </div>

        {currentView === "drafts" && categories.length > 0 ? (
          <div className="cat-chips">
            <button
              type="button"
              className={`cat-chip ${!draftCategoryFilter ? "active" : ""}`}
              onClick={() => setDraftCategoryFilter(null)}
            >
              All · {draftsCount}
            </button>
            {categories.map(([name, count]) => (
              <button
                key={name}
                type="button"
                className={`cat-chip ${
                  draftCategoryFilter === name ? "active" : ""
                }`}
                onClick={() => setDraftCategoryFilter(name)}
              >
                {name} · {count}
              </button>
            ))}
          </div>
        ) : null}

        <div className="workspace">
          <div className="threads-pane">
            {visibleThreads.length > 0 ? (
              <div className="list-toolbar">
                <label>
                  <input
                    type="checkbox"
                    checked={allVisibleChecked}
                    onChange={toggleSelectAll}
                  />
                  Select all
                </label>
                <button
                  type="button"
                  className="btn-danger"
                  disabled={!checkedIds.size || sending}
                  onClick={deleteSelected}
                >
                  Delete{checkedIds.size ? ` (${checkedIds.size})` : ""}
                </button>
              </div>
            ) : null}

            <div className="list-scroll">
              {visibleThreads.length === 0 ? (
                <div className="empty-prompt">
                  {connection
                    ? currentView === "drafts"
                      ? "No drafts yet. New mail will appear here once AI prepares a reply."
                      : currentView === "sent"
                        ? "No sent replies yet."
                        : "Mailbox is empty. New mail appears here automatically."
                    : "Connect Gmail in Settings."}
                </div>
              ) : (
                visibleThreads.map((g) => {
                  const preparing = g.focus.status === "inbox";
                  const snippet =
                    currentView === "drafts" || currentView === "sent"
                      ? g.focus.aiDraft || g.focus.body
                      : g.focus.body;
                  return (
                    <div
                      key={g.key}
                      className={`thread-card ${selectedKey === g.key ? "selected" : ""}`}
                      onClick={() => handleSelectThread(g)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") handleSelectThread(g);
                      }}
                      role="button"
                      tabIndex={0}
                    >
                      <input
                        className="thread-check"
                        type="checkbox"
                        checked={checkedIds.has(g.focus.id)}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) =>
                          toggleCheck(g.focus.id, e.target.checked)
                        }
                      />
                      <div className="thread-main">
                        <div className="thread-meta">
                          <span className="thread-from">
                            {displayName(g.peer)}
                          </span>
                          <span className="thread-when">
                            {shortDate(g.focus.receivedAt)}
                          </span>
                        </div>
                        <div className="thread-sub">{g.subject}</div>
                        <div className="thread-body-snippet">{snippet}</div>
                        {currentView === "inbox" ? (
                          <span
                            className={`badge ${preparing ? "prep" : "ready"}`}
                          >
                            {preparing ? "Preparing" : "Draft ready"}
                          </span>
                        ) : currentView === "drafts" ? (
                          <span className="badge ready">{g.category}</span>
                        ) : (
                          <span className="badge sent">Sent</span>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          <div className="review-pane">
            {selected && focusTicket ? (
              <>
                <div className="review-head">
                  <h3 className="review-title">{selected.subject}</h3>
                  <div className="review-sub">
                    {displayName(selected.peer)}
                    {conversationBubbles.length
                      ? ` · ${conversationBubbles.length} messages`
                      : ""}
                    {currentView === "drafts"
                      ? ` · ${focusTicket.category}`
                      : ""}
                  </div>
                </div>

                <div
                  className={`timeline ${
                    currentView === "drafts" ? "" : "tall"
                  }`}
                >
                  <p className="section-label">Conversation</p>
                  {conversationBubbles.length === 0 ? (
                    <p className="muted">No messages in this thread yet.</p>
                  ) : (
                    conversationBubbles.map((b) => (
                      <div
                        key={b.key}
                        className={`bubble ${
                          b.role === "you" ? "outbound" : "inbound"
                        }`}
                      >
                        <div className="bubble-meta">
                          <span className="bubble-role">
                            {b.role === "you" ? "You" : "Customer"}
                          </span>
                          <span>{shortDate(b.at)}</span>
                        </div>
                        {b.text}
                      </div>
                    ))
                  )}
                </div>

                {currentView === "inbox" ? (
                  <div className="workbench-actions">
                    {focusTicket.status === "draft" ? (
                      <button
                        type="button"
                        className="btn-dispatch"
                        onClick={openDraftFromInbox}
                      >
                        See draft →
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="btn-dispatch"
                        disabled={sending}
                        onClick={() =>
                          fetcher.submit(
                            {
                              actionType: "generate_draft",
                              ticketId: focusTicket.id,
                            },
                            { method: "post" },
                          )
                        }
                      >
                        {sending ? "Generating with AI..." : "✨ Generate AI Draft"}
                      </button>
                    )}
                  </div>
                ) : currentView === "drafts" ? (
                  <>
                    <div className="ai-workbench">
                      <div className="workbench-hdr">Your reply draft</div>
                      <textarea
                        className="draft-textarea"
                        value={editedDraft}
                        onChange={(e) => setEditedDraft(e.target.value)}
                        placeholder="AI reply draft..."
                      />
                    </div>
                    <div className="workbench-actions">
                      <button
                        type="button"
                        className="btn"
                        disabled={sending}
                        onClick={() =>
                          fetcher.submit(
                            {
                              actionType: "regenerate_draft",
                              ticketId: focusTicket.id,
                            },
                            { method: "post" },
                          )
                        }
                      >
                        Regenerate
                      </button>
                      <button
                        type="button"
                        className="btn"
                        disabled={sending}
                        onClick={() =>
                          fetcher.submit(
                            {
                              actionType: "save_draft",
                              ticketId: focusTicket.id,
                              finalMessage: editedDraft,
                            },
                            { method: "post" },
                          )
                        }
                      >
                        Save
                      </button>
                      <button
                        type="button"
                        className="btn-dispatch"
                        disabled={sending || !editedDraft.trim()}
                        onClick={() =>
                          fetcher.submit(
                            {
                              actionType: "send_approved_reply",
                              ticketId: focusTicket.id,
                              finalMessage: editedDraft,
                            },
                            { method: "post" },
                          )
                        }
                      >
                        {sending
                          ? "Sending…"
                          : isGmail
                            ? "Send via Gmail"
                            : "Send"}
                      </button>
                    </div>
                  </>
                ) : null}
              </>
            ) : (
              <div className="empty-prompt">
                Select a conversation to view it.
              </div>
            )}
          </div>
        </div>
      </div>
      </div>
    </s-page>
  );
}
