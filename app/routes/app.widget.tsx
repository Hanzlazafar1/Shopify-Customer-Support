import { useState } from "react";
import type { LoaderFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  await authenticate.admin(request);
  return {};
};

export default function WidgetPage() {
  const [primary, setPrimary] = useState("#008060");
  const [position, setPosition] = useState<"right" | "left">("right");
  const [greeting, setGreeting] = useState("Hi! How can we help?");
  const [askName, setAskName] = useState(true);
  const [askOrder, setAskOrder] = useState(true);
  const [onlineFrom, setOnlineFrom] = useState("09:00");
  const [onlineTo, setOnlineTo] = useState("18:00");

  const sideStyle =
    position === "left"
      ? ({ left: 20 } as const)
      : ({ right: 20 } as const);

  return (
    <s-page heading="Widget Customization">
      <style>{`
        .w-wrap { max-width: 1000px; margin: 0 auto; padding: 8px 4px 24px; font-family: system-ui, sans-serif; color: #202223; display: grid; grid-template-columns: 1.1fr 0.9fr; gap: 16px; }
        .card { background: #fff; border: 1px solid #e1e3e5; border-radius: 12px; padding: 18px; }
        .card h2 { margin: 0 0 10px; font-size: 16px; }
        .hint { font-size: 12px; color: #6d7175; margin: 0 0 14px; }
        .pill { font-size: 11px; font-weight: 700; background: #fff4e5; color: #8a6116; padding: 2px 8px; border-radius: 999px; }
        .field { margin-bottom: 12px; }
        label { display: block; font-size: 13px; font-weight: 600; margin-bottom: 4px; }
        input, select { width: 100%; padding: 9px 10px; border: 1px solid #babfc3; border-radius: 8px; box-sizing: border-box; font: inherit; }
        .check { display: flex; gap: 8px; align-items: center; margin-bottom: 8px; }
        .btn { background: #c9cccf; color: #5c5f62; border: none; border-radius: 8px; padding: 11px 14px; font-weight: 700; cursor: not-allowed; width: 100%; }
        .preview { position: relative; min-height: 360px; background: linear-gradient(160deg, #f0f4f8, #e8eef3); border-radius: 12px; overflow: hidden; border: 1px solid #e1e3e5; }
        .bubble { position: absolute; bottom: 84px; width: 280px; background: #fff; border-radius: 14px; box-shadow: 0 10px 28px rgba(0,0,0,.12); overflow: hidden; }
        .bubble-head { padding: 12px 14px; color: #fff; font-weight: 700; font-size: 14px; }
        .bubble-body { padding: 12px 14px; font-size: 13px; color: #303030; }
        .bubble-fab { position: absolute; bottom: 18px; width: 52px; height: 52px; border-radius: 50%; display: grid; place-items: center; color: #fff; font-size: 22px; box-shadow: 0 6px 16px rgba(0,0,0,.2); }
        @media (max-width: 800px) { .w-wrap { grid-template-columns: 1fr; } }
      `}</style>

      <div className="w-wrap">
        <div>
          <div className="card" style={{ marginBottom: 14 }}>
            <h2>
              Chat widget design <span className="pill">Demo UI</span>
            </h2>
            <p className="hint">
              Preview only — saving to the live storefront widget comes next.
            </p>
            <div className="field">
              <label htmlFor="primary">Brand color</label>
              <input
                id="primary"
                type="color"
                value={primary}
                onChange={(e) => setPrimary(e.target.value)}
                style={{ height: 40, padding: 4 }}
              />
            </div>
            <div className="field">
              <label htmlFor="position">Launcher position</label>
              <select
                id="position"
                value={position}
                onChange={(e) =>
                  setPosition(e.target.value === "left" ? "left" : "right")
                }
              >
                <option value="right">Bottom right</option>
                <option value="left">Bottom left</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="greeting">Greeting message</label>
              <input
                id="greeting"
                type="text"
                value={greeting}
                onChange={(e) => setGreeting(e.target.value)}
              />
            </div>
          </div>

          <div className="card" style={{ marginBottom: 14 }}>
            <h2>Pre-chat form</h2>
            <div className="check">
              <input
                type="checkbox"
                checked={askName}
                onChange={(e) => setAskName(e.target.checked)}
                id="askName"
              />
              <label htmlFor="askName" style={{ margin: 0 }}>
                Ask for name
              </label>
            </div>
            <div className="check">
              <input
                type="checkbox"
                checked={askOrder}
                onChange={(e) => setAskOrder(e.target.checked)}
                id="askOrder"
              />
              <label htmlFor="askOrder" style={{ margin: 0 }}>
                Ask for Order ID
              </label>
            </div>
          </div>

          <div className="card">
            <h2>Online / offline schedule</h2>
            <div style={{ display: "flex", gap: 10 }}>
              <div className="field" style={{ flex: 1 }}>
                <label htmlFor="from">From</label>
                <input
                  id="from"
                  type="time"
                  value={onlineFrom}
                  onChange={(e) => setOnlineFrom(e.target.value)}
                />
              </div>
              <div className="field" style={{ flex: 1 }}>
                <label htmlFor="to">To</label>
                <input
                  id="to"
                  type="time"
                  value={onlineTo}
                  onChange={(e) => setOnlineTo(e.target.value)}
                />
              </div>
            </div>
            <button type="button" className="btn" disabled>
              Save widget (coming soon)
            </button>
          </div>
        </div>

        <div className="preview">
          <div className="bubble" style={sideStyle}>
            <div className="bubble-head" style={{ background: primary }}>
              Store Support
            </div>
            <div className="bubble-body">
              <div style={{ marginBottom: 8 }}>{greeting}</div>
              {askName ? (
                <input
                  placeholder="Your name"
                  disabled
                  style={{
                    width: "100%",
                    marginBottom: 6,
                    padding: 8,
                    borderRadius: 6,
                    border: "1px solid #ddd",
                    boxSizing: "border-box",
                  }}
                />
              ) : null}
              {askOrder ? (
                <input
                  placeholder="Order ID"
                  disabled
                  style={{
                    width: "100%",
                    padding: 8,
                    borderRadius: 6,
                    border: "1px solid #ddd",
                    boxSizing: "border-box",
                  }}
                />
              ) : null}
              <div style={{ fontSize: 11, color: "#8c9196", marginTop: 8 }}>
                Online {onlineFrom} – {onlineTo}
              </div>
            </div>
          </div>
          <div
            className="bubble-fab"
            style={{ background: primary, ...sideStyle }}
          >
            💬
          </div>
        </div>
      </div>
    </s-page>
  );
}
