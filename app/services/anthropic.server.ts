import Anthropic from "@anthropic-ai/sdk";

/** Normalize key from .env (strip quotes/whitespace). */
export function getAnthropicApiKey(): string {
  return (process.env.ANTHROPIC_API_KEY || "")
    .trim()
    .replace(/^["']|["']$/g, "")
    .trim();
}

export function getAnthropicModel(): string {
  return (
    (process.env.ANTHROPIC_MODEL || "claude-sonnet-4-5")
      .trim()
      .replace(/^["']|["']$/g, "") || "claude-sonnet-4-5"
  );
}

export function createAnthropicClient(): Anthropic {
  const apiKey = getAnthropicApiKey();
  if (!apiKey || apiKey.includes("change-this-later")) {
    throw new Error("ANTHROPIC_API_KEY is missing");
  }
  if (!apiKey.startsWith("sk-ant-") || apiKey.length < 40) {
    throw new Error("ANTHROPIC_API_KEY looks incomplete");
  }
  return new Anthropic({ apiKey });
}
