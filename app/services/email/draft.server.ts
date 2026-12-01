import {
  AiQuotaError,
  assertAiBudget,
  recordAiTokens,
  tokensFromAnthropicUsage,
} from "../ai-usage.server";
import {
  createAnthropicClient,
  getAnthropicApiKey,
  getAnthropicModel,
} from "../anthropic.server";
import {
  createGroqChatCompletion,
  getGroqApiKey,
  getGroqModel,
} from "../groq.server";

export class EmailDraftError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EmailDraftError";
  }
}

export const EMAIL_DRAFT_CATEGORIES = [
  "Order / Tracking",
  "Refund / Return",
  "Product Quality",
  "Shipping / Delivery",
  "Billing / Payment",
  "General",
] as const;

export type EmailDraftCategory = (typeof EMAIL_DRAFT_CATEGORIES)[number];

export type EmailDraftResult = {
  draft: string;
  category: EmailDraftCategory;
};

/**
 * Strips quoted reply chains, common mobile signatures, and disclaimers to minimize token usage.
 */
function cleanEmailBody(raw: string): string {
  if (!raw) return "";
  let text = raw.trim();

  // Strip reply chains like "On Mon, Nov ... wrote:" or "-----Original Message-----"
  text = text.split(/\n\s*On\s+.+wrote:/i)[0];
  text = text.split(/\n\s*-----\s*Original Message\s*-----/i)[0];

  // Strip common mobile signatures
  text = text.replace(/\n\s*(Sent from my (iPhone|iPad|Galaxy|Android)|Get Outlook for (iOS|Android)).*$/is, "");

  // Strip boilerplate confidentiality notices
  text = text.replace(/\n\s*(This e-?mail and any files transmitted with it are confidential).*$/is, "");

  return text.trim();
}

function requireAiKey(): string {
  const groqKey = getGroqApiKey();
  if (groqKey) return groqKey;
  try {
    const apiKey = getAnthropicApiKey();
    createAnthropicClient();
    return apiKey;
  } catch (err) {
    const msg = err instanceof Error ? err.message : "";
    if (msg.includes("incomplete")) {
      throw new EmailDraftError(
        "AI drafts paused — Anthropic API key in .env looks incomplete. Paste the full key (no quotes).",
      );
    }
    throw new EmailDraftError(
      "AI drafts paused — API key not configured. Ask the app owner to set GROQ_API_KEY or ANTHROPIC_API_KEY.",
    );
  }
}

function parseCategory(raw: string): EmailDraftCategory {
  const line = raw.trim();
  const found = EMAIL_DRAFT_CATEGORIES.find(
    (c) => c.toLowerCase() === line.toLowerCase(),
  );
  if (found) return found;
  const partial = EMAIL_DRAFT_CATEGORIES.find((c) =>
    line.toLowerCase().includes(c.toLowerCase().split(" / ")[0].toLowerCase()),
  );
  return partial || "General";
}

function parseDraftResponse(text: string): EmailDraftResult {
  const trimmed = text.trim();
  const catMatch = trimmed.match(/CATEGORY:\s*(.+)/i);
  const draftMatch = trimmed.match(/DRAFT:\s*([\s\S]*)/i);
  let category: EmailDraftCategory = "General";
  let draft = trimmed;
  if (catMatch) category = parseCategory(catMatch[1].split("\n")[0]);
  if (draftMatch) draft = draftMatch[1].trim();
  else if (catMatch) draft = trimmed.replace(/CATEGORY:\s*.+/i, "").trim();
  if (!draft) throw new EmailDraftError("AI returned an empty draft.");
  return { draft: draft.slice(0, 5000), category };
}

/**
 * Generate a support reply draft + category via AI (Groq / Anthropic).
 */
export async function generateEmailDraft(params: {
  fromAddress: string;
  subject: string;
  body: string;
  threadHistory?: string;
  shop?: string;
}): Promise<EmailDraftResult> {
  const { fromAddress, subject, body, threadHistory, shop } = params;
  if (shop) {
    try {
      await assertAiBudget(shop);
    } catch (err) {
      if (err instanceof AiQuotaError) throw new EmailDraftError(err.message);
      throw err;
    }
  }

  requireAiKey();
  const cats = EMAIL_DRAFT_CATEGORIES.join(" | ");

  try {
    const historyBlock = threadHistory?.trim()
      ? `\n\nEarlier conversation in this thread (oldest → newest):\n${threadHistory.trim().slice(0, 6000)}\n`
      : "";
    const cleanedBody = cleanEmailBody(body || "");

    const systemPrompt = `You are an AI customer-support email assistant for a Shopify store.
Write a ready-to-send reply draft for the merchant to review, and classify the ticket.

Output format EXACTLY:
CATEGORY: <one of: ${cats}>
DRAFT:
<plain text reply>

Rules:
- Plain text only in the draft (no markdown).
- 2–5 short sentences, warm and professional.
- Use the full thread context when present — reply to the latest customer message.
- Do NOT invent order IDs, tracking numbers, refund amounts, or shipping dates.
- If the customer asks about order status, refund, or return, politely ask for Order ID and checkout email.
- Sign off as "Customer Support".
- Do not include a subject line.
- Reply in the same language as the customer message when possible.`;

    const userPrompt = `Classify and write an email reply draft for this support thread.

From: ${fromAddress}
Subject: ${subject}
${historyBlock}
Latest customer message:
${cleanedBody.slice(0, 2500)}`;

    /* =========================================================================
       [ORIGINAL CLAUDE ANTHROPIC FLOW - COMMENTED OUT FOR TESTING]
       const model = getAnthropicModel();
       const client = createAnthropicClient();
       const response = await client.messages.create({
         model,
         max_tokens: 250,
         system: systemPrompt,
         messages: [{ role: "user", content: userPrompt }],
       });
       if (shop) {
         await recordAiTokens(shop, tokensFromAnthropicUsage(response.usage));
       }
       const block = response.content?.[0];
       if (block && block.type === "text" && block.text.trim()) {
         return parseDraftResponse(block.text);
       }
       ========================================================================= */

    // ⚡ [ACTIVE TEST LLM: GROQ QWEN-3.8-27B]
    const groqModel = getGroqModel();
    console.log(`⚡ [GROQ LLM] Generating email draft with model: "${groqModel}"`);
    const groqResponse = await createGroqChatCompletion({
      model: groqModel,
      max_tokens: 250,
      temperature: 0.3,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
    });

    if (shop) {
      await recordAiTokens(shop, groqResponse.usage.total_tokens);
    }

    if (groqResponse.text?.trim()) {
      return parseDraftResponse(groqResponse.text);
    }

    throw new EmailDraftError("Groq returned an empty draft.");
  } catch (err) {
    if (err instanceof EmailDraftError) throw err;
    if (err instanceof AiQuotaError) {
      throw new EmailDraftError(err.message);
    }
    const msg = err instanceof Error ? err.message : "unknown error";
    console.error("[email-draft] AI draft failed:", msg);
    const soft = /invalid.*api.?key|authentication/i.test(msg)
      ? "AI drafts paused — invalid API key. Contact the app owner."
      : "Could not prepare AI draft right now. Will retry on next sync.";
    throw new EmailDraftError(soft);
  }
}
