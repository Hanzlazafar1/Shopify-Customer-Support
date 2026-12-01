import { useState } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { data } from "react-router";
import { useActionData, useLoaderData, useSubmit } from "react-router";
import { authenticate } from "../shopify.server";
import db from "../db.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = session.shop;

  let settings = await db.appSettings.findUnique({ where: { shop } });
  if (!settings) {
    settings = await db.appSettings.create({ data: { shop } });
  }

  return { settings };
};

function buildEnabledCategories(flags: {
  allowOrderTracking: boolean;
  allowRefundRequests: boolean;
  allowProductLookup: boolean;
  allowShippingEstimates: boolean;
  allowStorePolicies: boolean;
}) {
  const list: string[] = [];
  if (flags.allowOrderTracking) list.push("Tracking");
  if (flags.allowRefundRequests) list.push("Refund");
  if (flags.allowProductLookup) list.push("Inquiry");
  if (flags.allowShippingEstimates) list.push("Shipping");
  if (flags.allowStorePolicies) list.push("Policies");
  return list.join(",") || "None";
}

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = session.shop;
  const formData = await request.formData();

  const aiAgentName = formData.get("aiAgentName") as string;
  const systemPrompt = formData.get("systemPrompt") as string;
  const allowOrderTracking = formData.get("allowOrderTracking") === "true";
  const allowRefundRequests = formData.get("allowRefundRequests") === "true";
  const allowProductLookup = formData.get("allowProductLookup") === "true";
  const allowShippingEstimates =
    formData.get("allowShippingEstimates") === "true";
  const allowStorePolicies = formData.get("allowStorePolicies") === "true";
  const returnWindowDays = Math.max(
    1,
    Math.min(
      365,
      Number.parseInt(String(formData.get("returnWindowDays") || "30"), 10) ||
        30,
    ),
  );
  const enabledCategories = buildEnabledCategories({
    allowOrderTracking,
    allowRefundRequests,
    allowProductLookup,
    allowShippingEstimates,
    allowStorePolicies,
  });

  await db.appSettings.upsert({
    where: { shop },
    update: {
      aiAgentName,
      systemPrompt,
      allowOrderTracking,
      allowRefundRequests,
      allowProductLookup,
      allowShippingEstimates,
      allowStorePolicies,
      returnWindowDays,
      enabledCategories,
    },
    create: {
      shop,
      aiAgentName,
      systemPrompt,
      allowOrderTracking,
      allowRefundRequests,
      allowProductLookup,
      allowShippingEstimates,
      allowStorePolicies,
      returnWindowDays,
      enabledCategories,
    },
  });

  return data({ success: true });
};

export default function AiRulesPage() {
  const { settings } = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const submit = useSubmit();

  const [agentName, setAgentName] = useState(settings.aiAgentName);
  const [prompt, setPrompt] = useState(settings.systemPrompt);
  const [trackOrder, setTrackOrder] = useState(settings.allowOrderTracking);
  const [refundReq, setRefundReq] = useState(settings.allowRefundRequests);
  const [productLook, setProductLook] = useState(settings.allowProductLookup);
  const [shippingEst, setShippingEst] = useState(settings.allowShippingEstimates);
  const [storePolicies, setStorePolicies] = useState(settings.allowStorePolicies);
  const [returnWindowDays, setReturnWindowDays] = useState(
    settings.returnWindowDays ?? 30,
  );
  const [confidence, setConfidence] = useState(70);
  const [tone, setTone] = useState("polite");

  const handleSave = () => {
    const formData = new FormData();
    formData.append("aiAgentName", agentName);
    formData.append("systemPrompt", prompt);
    formData.append("allowOrderTracking", String(trackOrder));
    formData.append("allowRefundRequests", String(refundReq));
    formData.append("allowProductLookup", String(productLook));
    formData.append("allowShippingEstimates", String(shippingEst));
    formData.append("allowStorePolicies", String(storePolicies));
    formData.append("returnWindowDays", String(returnWindowDays));
    submit(formData, { method: "POST" });
  };

  return (
    <s-page heading="AI Rules & Categories">
      <style>{`
        .ai-wrap { max-width: 1000px; margin: 0 auto; padding: 8px 4px 24px; font-family: system-ui, sans-serif; color: #202223; }
        .grid { display: flex; gap: 16px; flex-wrap: wrap; }
        .card { flex: 1; min-width: 260px; background: #fff; border: 1px solid #e1e3e5; border-radius: 12px; padding: 18px; box-shadow: 0 1px 3px rgba(0,0,0,.04); }
        .card h2 { margin: 0 0 12px; font-size: 16px; }
        .hint { font-size: 12px; color: #6d7175; margin: 0 0 12px; }
        label { display: block; margin-bottom: 5px; font-weight: 500; font-size: 13px; }
        input[type=text], textarea, select { width: 100%; padding: 10px; border-radius: 8px; border: 1px solid #babfc3; box-sizing: border-box; font: inherit; }
        .field { margin-bottom: 14px; }
        .check { display: flex; align-items: center; gap: 10px; margin-bottom: 10px; }
        .btn { width: 100%; background: #008060; color: #fff; border: none; padding: 12px; border-radius: 8px; font-weight: 700; cursor: pointer; }
        .ok { padding: 12px 14px; background: #e6f4ea; color: #137333; border-radius: 8px; margin-bottom: 14px; font-weight: 500; }
        .soon { opacity: 0.75; border-style: dashed; }
        .pill { font-size: 11px; font-weight: 700; background: #eef0f2; color: #5c5f62; padding: 2px 8px; border-radius: 999px; margin-left: 8px; }
      `}</style>

      <div className="ai-wrap">
        {actionData?.success ? (
          <div className="ok">✓ AI rules saved — storefront categories updated.</div>
        ) : null}

        <div className="grid">
          <div className="card" style={{ flex: 2 }}>
            <h2>Agent personality</h2>
            <div className="field">
              <label htmlFor="agentName">AI agent name</label>
              <input
                id="agentName"
                type="text"
                value={agentName}
                onChange={(e) => setAgentName(e.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="prompt">System prompt</label>
              <textarea
                id="prompt"
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                rows={5}
              />
              <p className="hint">How the AI should talk to customers.</p>
            </div>
          </div>

          <div className="card">
            <h2>Auto-categorization tags</h2>
            <p className="hint">
              Enabled options appear as buttons on the storefront chat widget.
            </p>
            <div className="check">
              <input
                type="checkbox"
                id="track"
                checked={trackOrder}
                onChange={(e) => setTrackOrder(e.target.checked)}
              />
              <label htmlFor="track" style={{ margin: 0 }}>
                Order Tracking / Status
              </label>
            </div>
            <div className="check">
              <input
                type="checkbox"
                id="refund"
                checked={refundReq}
                onChange={(e) => setRefundReq(e.target.checked)}
              />
              <label htmlFor="refund" style={{ margin: 0 }}>
                Returns & Refunds
              </label>
            </div>
            <div className="check">
              <input
                type="checkbox"
                id="lookup"
                checked={productLook}
                onChange={(e) => setProductLook(e.target.checked)}
              />
              <label htmlFor="lookup" style={{ margin: 0 }}>
                Product Info / Availability
              </label>
            </div>
            <div className="check">
              <input
                type="checkbox"
                id="shipping"
                checked={shippingEst}
                onChange={(e) => setShippingEst(e.target.checked)}
              />
              <label htmlFor="shipping" style={{ margin: 0 }}>
                Shipping & Delivery Estimates
              </label>
            </div>
            <div className="check">
              <input
                type="checkbox"
                id="policies"
                checked={storePolicies}
                onChange={(e) => setStorePolicies(e.target.checked)}
              />
              <label htmlFor="policies" style={{ margin: 0 }}>
                Store Policies (FAQ)
              </label>
            </div>
            <div className="field" style={{ marginTop: 14 }}>
              <label htmlFor="returnWindowDays">
                Return / refund window (days)
              </label>
              <input
                id="returnWindowDays"
                type="number"
                min={1}
                max={365}
                value={returnWindowDays}
                onChange={(e) =>
                  setReturnWindowDays(
                    Number.parseInt(e.target.value || "30", 10) || 30,
                  )
                }
              />
              <p className="hint">
                Default 30. Customers can request a return only if the order is
                Paid and within this many days from the order date.
              </p>
            </div>
            <button type="button" className="btn" onClick={handleSave}>
              Save AI rules
            </button>
          </div>
        </div>

        <div className="grid" style={{ marginTop: 16 }}>
          <div className="card soon">
            <h2>
              Confidence threshold <span className="pill">Coming soon</span>
            </h2>
            <p className="hint">
              Below this score, AI drafts wait for merchant approval.
            </p>
            <label htmlFor="confidence">
              Threshold: {confidence}%
            </label>
            <input
              id="confidence"
              type="range"
              min={40}
              max={95}
              value={confidence}
              onChange={(e) => setConfidence(Number(e.target.value))}
              disabled
              style={{ width: "100%" }}
            />
          </div>
          <div className="card soon">
            <h2>
              Tone <span className="pill">Coming soon</span>
            </h2>
            <p className="hint">Default writing style for AI drafts.</p>
            <select
              value={tone}
              onChange={(e) => setTone(e.target.value)}
              disabled
            >
              <option value="polite">Polite</option>
              <option value="casual">Casual</option>
              <option value="formal">Formal</option>
            </select>
          </div>
        </div>
      </div>
    </s-page>
  );
}
