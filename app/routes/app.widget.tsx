import { useEffect, useState } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { data, useActionData, useLoaderData, useNavigation, useSubmit } from "react-router";
import { authenticate } from "../shopify.server";
import db from "../db.server";

const DEFAULT_WIDGET = {
  widgetThemeMode: "store" as "store" | "custom",
  widgetPrimaryColor: "#008060",
  widgetPosition: "right" as "left" | "right",
  widgetGreeting: "Hi! How can we help?",
};

function normalizeHex(raw: string): string {
  const v = raw.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(v)) return v.toLowerCase();
  if (/^#[0-9a-fA-F]{3}$/.test(v)) {
    const r = v[1],
      g = v[2],
      b = v[3];
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  return DEFAULT_WIDGET.widgetPrimaryColor;
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = session.shop;

  let settings = await db.appSettings.findUnique({ where: { shop } });
  if (!settings) {
    settings = await db.appSettings.create({ data: { shop } });
  }

  return {
    widget: {
      widgetThemeMode:
        settings.widgetThemeMode === "custom" ? ("custom" as const) : ("store" as const),
      widgetPrimaryColor: settings.widgetPrimaryColor || DEFAULT_WIDGET.widgetPrimaryColor,
      widgetPosition:
        settings.widgetPosition === "left" ? ("left" as const) : ("right" as const),
      widgetGreeting: settings.widgetGreeting || DEFAULT_WIDGET.widgetGreeting,
    },
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = session.shop;
  const formData = await request.formData();

  const widgetThemeMode =
    String(formData.get("widgetThemeMode") || "store") === "custom" ? "custom" : "store";
  const widgetPrimaryColor = normalizeHex(
    String(formData.get("widgetPrimaryColor") || DEFAULT_WIDGET.widgetPrimaryColor),
  );
  const widgetPosition =
    String(formData.get("widgetPosition") || "right") === "left" ? "left" : "right";
  const widgetGreeting = String(
    formData.get("widgetGreeting") || DEFAULT_WIDGET.widgetGreeting,
  ).slice(0, 500);

  await db.appSettings.upsert({
    where: { shop },
    update: {
      widgetThemeMode,
      widgetPrimaryColor,
      widgetPosition,
      widgetGreeting,
    },
    create: {
      shop,
      widgetThemeMode,
      widgetPrimaryColor,
      widgetPosition,
      widgetGreeting,
    },
  });

  return data({ success: true });
};

export default function WidgetPage() {
  const { widget } = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const navigation = useNavigation();
  const submit = useSubmit();
  const busy = navigation.state !== "idle";

  const [themeMode, setThemeMode] = useState<"store" | "custom">(widget.widgetThemeMode);
  const [primary, setPrimary] = useState(widget.widgetPrimaryColor);
  const [position, setPosition] = useState<"right" | "left">(widget.widgetPosition);
  const [greeting, setGreeting] = useState(widget.widgetGreeting);

  useEffect(() => {
    setThemeMode(widget.widgetThemeMode);
    setPrimary(widget.widgetPrimaryColor);
    setPosition(widget.widgetPosition);
    setGreeting(widget.widgetGreeting);
  }, [widget]);

  const previewColor = themeMode === "store" ? "#1a1a1a" : primary;
  const sideStyle =
    position === "left"
      ? ({ left: 20 } as const)
      : ({ right: 20 } as const);

  const handleSave = () => {
    const formData = new FormData();
    formData.append("widgetThemeMode", themeMode);
    formData.append("widgetPrimaryColor", primary);
    formData.append("widgetPosition", position);
    formData.append("widgetGreeting", greeting);
    submit(formData, { method: "POST" });
  };

  return (
    <s-page heading="Widget Customization">
      <style>{`
        .w-wrap { max-width: 1000px; margin: 0 auto; padding: 8px 4px 24px; font-family: system-ui, sans-serif; color: #202223; display: grid; grid-template-columns: 1.1fr 0.9fr; gap: 16px; }
        .card { background: #fff; border: 1px solid #e1e3e5; border-radius: 12px; padding: 18px; }
        .card h2 { margin: 0 0 10px; font-size: 16px; }
        .hint { font-size: 12px; color: #6d7175; margin: 0 0 14px; }
        .ok { padding: 12px 14px; background: #e6f4ea; color: #137333; border-radius: 8px; margin-bottom: 14px; font-weight: 500; grid-column: 1 / -1; }
        .field { margin-bottom: 12px; }
        label { display: block; font-size: 13px; font-weight: 600; margin-bottom: 4px; }
        input, select { width: 100%; padding: 9px 10px; border: 1px solid #babfc3; border-radius: 8px; box-sizing: border-box; font: inherit; }
        .mode-row { display: flex; flex-direction: column; gap: 8px; margin-bottom: 14px; }
        .mode-opt { display: flex; gap: 10px; align-items: flex-start; padding: 10px 12px; border: 1px solid #e1e3e5; border-radius: 10px; cursor: pointer; }
        .mode-opt.active { border-color: #008060; background: #f3faf7; }
        .mode-opt input { width: auto; margin-top: 2px; }
        .mode-opt strong { display: block; font-size: 13px; }
        .mode-opt span { font-size: 12px; color: #6d7175; font-weight: 400; }
        .btn { background: #008060; color: #fff; border: none; border-radius: 8px; padding: 11px 14px; font-weight: 700; cursor: pointer; width: 100%; }
        .btn:disabled { opacity: 0.65; cursor: wait; }
        .preview { position: relative; min-height: 360px; background: linear-gradient(160deg, #f0f4f8, #e8eef3); border-radius: 12px; overflow: hidden; border: 1px solid #e1e3e5; }
        .bubble { position: absolute; bottom: 84px; width: 280px; background: #fff; border-radius: 14px; box-shadow: 0 10px 28px rgba(0,0,0,.12); overflow: hidden; }
        .bubble-head { padding: 12px 14px; color: #fff; font-weight: 700; font-size: 14px; }
        .bubble-body { padding: 12px 14px; font-size: 13px; color: #303030; }
        .bubble-fab { position: absolute; bottom: 18px; width: 52px; height: 52px; border-radius: 50%; display: grid; place-items: center; color: #fff; font-size: 22px; box-shadow: 0 6px 16px rgba(0,0,0,.2); }
        @media (max-width: 800px) { .w-wrap { grid-template-columns: 1fr; } }
      `}</style>

      <div className="w-wrap">
        {actionData?.success ? (
          <div className="ok">
            ✓ Widget saved — storefront chat theme updates after you refresh the store page.
          </div>
        ) : null}

        <div className="card">
          <h2>Chat widget design</h2>
          <p className="hint">
            Choose store brand colors or a custom color. The full chatbot UI follows this theme.
          </p>

          <div className="mode-row">
            <label
              className={`mode-opt${themeMode === "store" ? " active" : ""}`}
              htmlFor="mode-store"
            >
              <input
                id="mode-store"
                type="radio"
                name="themeMode"
                checked={themeMode === "store"}
                onChange={() => setThemeMode("store")}
              />
              <div>
                <strong>Match store theme</strong>
                <span>
                  Uses your Shopify brand / theme colors so the chat matches the storefront.
                </span>
              </div>
            </label>
            <label
              className={`mode-opt${themeMode === "custom" ? " active" : ""}`}
              htmlFor="mode-custom"
            >
              <input
                id="mode-custom"
                type="radio"
                name="themeMode"
                checked={themeMode === "custom"}
                onChange={() => setThemeMode("custom")}
              />
              <div>
                <strong>Custom color</strong>
                <span>Pick a brand color for the chatbot only.</span>
              </div>
            </label>
          </div>

          {themeMode === "custom" ? (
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
          ) : null}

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
          <button type="button" className="btn" disabled={busy} onClick={handleSave}>
            {busy ? "Saving…" : "Save widget"}
          </button>
        </div>

        <div className="preview">
          <div className="bubble" style={sideStyle}>
            <div className="bubble-head" style={{ background: previewColor }}>
              {themeMode === "store" ? "Store theme" : "Custom theme"}
            </div>
            <div className="bubble-body">{greeting}</div>
          </div>
          <div
            className="bubble-fab"
            style={{ background: previewColor, ...sideStyle }}
          >
            💬
          </div>
        </div>
      </div>
    </s-page>
  );
}
