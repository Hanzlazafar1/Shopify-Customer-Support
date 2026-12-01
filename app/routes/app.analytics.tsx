import type { LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { authenticate } from "../shopify.server";

const DUMMY = {
  csat: 4.6,
  frtMinutes: 1.8,
  ticketsThisWeek: 142,
  commonQueries: [
    { label: "Where is my order?", count: 48, pct: 34 },
    { label: "Refund / return", count: 31, pct: 22 },
    { label: "Shipping estimate", count: 24, pct: 17 },
    { label: "Product availability", count: 19, pct: 13 },
    { label: "Store policies", count: 12, pct: 8 },
  ],
};

export const loader = async ({ request }: LoaderFunctionArgs) => {
  await authenticate.admin(request);
  return { report: DUMMY };
};

export default function AnalyticsPage() {
  const { report } = useLoaderData<typeof loader>();

  return (
    <s-page heading="Analytics & Reports">
      <style>{`
        .an { max-width: 980px; margin: 0 auto; padding: 8px 4px 24px; font-family: system-ui, sans-serif; color: #202223; }
        .pill { font-size: 11px; font-weight: 700; background: #fff4e5; color: #8a6116; padding: 2px 8px; border-radius: 999px; }
        .muted { color: #6d7175; margin: 0 0 16px; font-size: 13px; }
        .row { display: grid; grid-template-columns: repeat(3, 1fr); gap: 14px; margin-bottom: 16px; }
        .card { background: #fff; border: 1px solid #e1e3e5; border-radius: 12px; padding: 16px 18px; }
        .label { font-size: 12px; color: #6d7175; font-weight: 600; }
        .val { font-size: 28px; font-weight: 800; margin-top: 6px; }
        .bar-row { display: flex; align-items: center; gap: 10px; margin-bottom: 10px; font-size: 13px; }
        .bar-label { width: 160px; flex-shrink: 0; }
        .bar-track { flex: 1; height: 10px; background: #f1f2f3; border-radius: 999px; overflow: hidden; }
        .bar-fill { height: 100%; background: #008060; border-radius: 999px; }
        .bar-count { width: 70px; text-align: right; color: #6d7175; font-size: 12px; }
        @media (max-width: 720px) { .row { grid-template-columns: 1fr; } .bar-label { width: 110px; } }
      `}</style>

      <div className="an">
        <p className="muted">
          Support performance overview · <span className="pill">Demo data</span>
        </p>

        <div className="row">
          <div className="card">
            <div className="label">CSAT score</div>
            <div className="val">{report.csat}/5</div>
          </div>
          <div className="card">
            <div className="label">First response time</div>
            <div className="val">{report.frtMinutes}m</div>
          </div>
          <div className="card">
            <div className="label">Tickets this week</div>
            <div className="val">{report.ticketsThisWeek}</div>
          </div>
        </div>

        <div className="card">
          <h2 style={{ margin: "0 0 14px", fontSize: 16 }}>
            Common queries
          </h2>
          {report.commonQueries.map((q) => (
            <div className="bar-row" key={q.label}>
              <div className="bar-label">{q.label}</div>
              <div className="bar-track">
                <div className="bar-fill" style={{ width: `${q.pct}%` }} />
              </div>
              <div className="bar-count">
                {q.count} · {q.pct}%
              </div>
            </div>
          ))}
        </div>
      </div>
    </s-page>
  );
}
