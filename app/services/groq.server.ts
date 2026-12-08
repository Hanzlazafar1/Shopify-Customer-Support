/**
 * Groq API service for LLM completions & tool calling.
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

export type GroqToolDefinition = {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
};

export type GroqRawToolCall = {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
};

export type GroqToolCall = {
  id: string;
  name: string;
  rawArguments: string;
  arguments: Record<string, unknown>;
};

export type GroqChatMessage =
  | {
      role: "system" | "user";
      content: string;
    }
  | {
      role: "assistant";
      content: string | null;
      tool_calls?: GroqRawToolCall[];
    }
  | {
      role: "tool";
      tool_call_id: string;
      name?: string;
      content: string;
    };

export type GroqToolChoice =
  | "auto"
  | "none"
  | "required"
  | { type: "function"; function: { name: string } };

export type GroqUsage = {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
};

export type GroqChatResponse = {
  text: string;
  tool_calls: GroqToolCall[];
  raw_tool_calls: GroqRawToolCall[];
  finish_reason: string | null;
  usage: GroqUsage;
};

function parseToolArguments(raw: string | undefined): Record<string, unknown> {
  if (!raw || typeof raw !== "string") return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function cleanAssistantText(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
}

export async function createGroqChatCompletion(params: {
  messages: GroqChatMessage[];
  model?: string;
  max_tokens?: number;
  temperature?: number;
  tools?: GroqToolDefinition[];
  tool_choice?: GroqToolChoice;
  parallel_tool_calls?: boolean;
}): Promise<GroqChatResponse> {
  const apiKey = getGroqApiKey();
  if (!apiKey) {
    throw new Error("GROQ_API_KEY is missing");
  }

  const model = params.model || getGroqModel();
  const maxTokens = params.max_tokens ?? 250;
  const temperature = params.temperature ?? 0.5;

  const payload: Record<string, unknown> = {
    model,
    messages: params.messages,
    max_tokens: maxTokens,
    temperature,
  };

  if (params.tools && params.tools.length > 0) {
    payload.tools = params.tools;
    payload.tool_choice = params.tool_choice ?? "auto";
    if (typeof params.parallel_tool_calls === "boolean") {
      payload.parallel_tool_calls = params.parallel_tool_calls;
    }
  }

  const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    const errorText = await res.text();
    console.error("[Groq API Error]", res.status, errorText);
    throw new Error(`Groq API error (${res.status}): ${errorText}`);
  }

  const json = await res.json();
  const choice = json?.choices?.[0];
  const msg = choice?.message;
  const text = cleanAssistantText(msg?.content);

  const rawToolCalls: GroqRawToolCall[] = Array.isArray(msg?.tool_calls)
    ? msg.tool_calls
        .filter((tc: any) => tc?.id && tc?.function?.name)
        .map((tc: any) => ({
          id: String(tc.id),
          type: "function" as const,
          function: {
            name: String(tc.function.name),
            arguments: String(tc.function.arguments || "{}"),
          },
        }))
    : [];

  const toolCalls: GroqToolCall[] = rawToolCalls.map((tc) => ({
    id: tc.id,
    name: tc.function.name,
    rawArguments: tc.function.arguments,
    arguments: parseToolArguments(tc.function.arguments),
  }));

  const usage = json?.usage || {
    prompt_tokens: 0,
    completion_tokens: 0,
    total_tokens: 0,
  };

  return {
    text,
    tool_calls: toolCalls,
    raw_tool_calls: rawToolCalls,
    finish_reason: choice?.finish_reason ? String(choice.finish_reason) : null,
    usage: {
      prompt_tokens: Number(usage.prompt_tokens || 0),
      completion_tokens: Number(usage.completion_tokens || 0),
      total_tokens: Number(usage.total_tokens || 0),
    },
  };
}

/**
 * 2nd-pass helper: sends tool execution results back to Groq so Qwen can
 * format a natural, language-matched response for the customer.
 */
export async function createGroqToolResponse(params: {
  messages: GroqChatMessage[];
  assistantToolCalls: GroqRawToolCall[];
  toolResults: Array<{
    tool_call_id: string;
    name: string;
    result: unknown;
  }>;
  model?: string;
  max_tokens?: number;
  temperature?: number;
}): Promise<GroqChatResponse> {
  const followUpMessages: GroqChatMessage[] = [
    ...params.messages,
    {
      role: "assistant",
      content: null,
      tool_calls: params.assistantToolCalls,
    },
    ...params.toolResults.map((tr) => ({
      role: "tool" as const,
      tool_call_id: tr.tool_call_id,
      name: tr.name,
      content:
        typeof tr.result === "string" ? tr.result : JSON.stringify(tr.result),
    })),
  ];

  return createGroqChatCompletion({
    messages: followUpMessages,
    model: params.model,
    max_tokens: params.max_tokens ?? 250,
    temperature: params.temperature ?? 0.3,
  });
}
