import { toolSchemas } from "./tools.ts";

export type ToolCall = {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
};
export type Message = {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
};
export type Chunk = { text: string } | { toolCalls: ToolCall[] };
export type Model = (messages: Message[], signal: AbortSignal) => AsyncIterable<Chunk>;

const TIMEOUT_MS = 10_000;

export const openrouter: Model = async function* (messages, signal) {
  const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      models: process.env.OPENROUTER_MODELS?.split(","),
      messages,
      tools: toolSchemas,
      stream: true,
      reasoning: { enabled: false },
    }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
  });
  if (!res.ok || !res.body) throw new Error(`OpenRouter returned ${res.status}`);

  const calls: ToolCall[] = [];
  let buffer = "";
  for await (const part of res.body.pipeThrough(new TextDecoderStream())) {
    buffer += part;
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.startsWith("data: ") || line.includes("[DONE]")) continue;
      const data = JSON.parse(line.slice(6));
      if (data.error) throw new Error(`OpenRouter: ${data.error.message}`);
      const delta = data.choices?.[0]?.delta;
      if (delta?.content) yield { text: delta.content };
      for (const c of delta?.tool_calls ?? []) {
        calls[c.index] ??= { id: c.id, type: "function", function: { name: "", arguments: "" } };
        calls[c.index].function.name += c.function?.name ?? "";
        calls[c.index].function.arguments += c.function?.arguments ?? "";
      }
    }
  }
  if (calls.length) yield { toolCalls: calls };
};
