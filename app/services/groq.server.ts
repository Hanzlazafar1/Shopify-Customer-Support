/**
 * Groq API service for LLM completions.
 * Uses Groq's OpenAI-compatible chat completion endpoint with native fetch.
 */

export function getGroqApiKey(): string {
  return (process.env.GROQ_API_KEY || "")
    .trim()
    .replace(/^["']|["']$/g, "")
    .trim();
}

export function getGroqModel(): string {
  return (
    (process.env.GROQ_MODEL || "qwen/qwen3.8-27b")
      .trim()
      .replace(/^["']|["']$/g, "") || "qwen/qwen3.8-27b"
  );
}

export type GroqChatMessage = {
  role: "system" | "user" | "assistant";
  content: string;
};

export type GroqChatResponse = {
  text: string;
  usage: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
};

export async function createGroqChatCompletion(params: {
  messages: GroqChatMessage[];
  model?: string;
  max_tokens?: number;
  temperature?: number;
}): Promise<GroqChatResponse> {
  const apiKey = getGroqApiKey();
  if (!apiKey) {
    throw new Error("GROQ_API_KEY is missing");
  }

  const model = params.model || getGroqModel();
  const maxTokens = params.max_tokens ?? 250;
  const temperature = params.temperature ?? 0.5;

  const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      messages: params.messages,
      max_tokens: maxTokens,
      temperature,
    }),
  });

  if (!res.ok) {
    const errorText = await res.text();
    console.error("[Groq API Error]", res.status, errorText);
    throw new Error(`Groq API error (${res.status}): ${errorText}`);
  }

  const json = await res.json();
  const text = json?.choices?.[0]?.message?.content || "";
  const usage = json?.usage || {
    prompt_tokens: 0,
    completion_tokens: 0,
    total_tokens: 0,
  };

  return {
    text,
    usage: {
      prompt_tokens: Number(usage.prompt_tokens || 0),
      completion_tokens: Number(usage.completion_tokens || 0),
      total_tokens: Number(usage.total_tokens || 0),
    },
  };
}
