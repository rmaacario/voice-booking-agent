import { randomUUID } from "node:crypto";
import type { Message, Model } from "./llm.ts";
import { log } from "./log.ts";
import { Store } from "./store.ts";
import { CallTools } from "./tools.ts";

const PROMPT = `You answer the phone for Oak Street Home Repair, a made-up company used in a demo.
You are an AI assistant. Say so if asked.
Speak in one or two short sentences, with no lists or symbols, and ask one question at a time.
Use search_facts for any question about the company. Never guess.
To book: get the problem, name, phone and time, call prepare_booking, and say read_back word for word.
Call confirm_booking only after the caller says it is right. If they correct something, prepare again.
If there is a gas smell, fire or someone in danger, tell them to leave and call 911, then transfer.
Transfer when the caller asks for a person or when you cannot help.`;

export type Send = (message: Record<string, unknown>) => void;
export type OnTool = (name: string, result: object) => void;

export class Call {
  id = randomUUID();
  history: Message[] = [{ role: "system", content: PROMPT }];
  tools: CallTools;
  model: Model;
  send: Send;
  onTool: OnTool;
  abort: AbortController | null = null;
  heard: string | null = null;
  queue: Promise<void> = Promise.resolve();

  constructor(store: Store, model: Model, send: Send, onTool: OnTool = () => {}) {
    this.tools = new CallTools(store);
    this.model = model;
    this.send = send;
    this.onTool = onTool;
  }

  receive(msg: {
    type: string;
    voicePrompt?: string;
    last?: boolean;
    utteranceUntilInterrupt?: string;
  }) {
    if (msg.type === "interrupt") this.interrupt(msg.utteranceUntilInterrupt ?? "");
    if (msg.type === "prompt" && msg.last !== false && msg.voicePrompt?.trim()) {
      const said = msg.voicePrompt;
      this.queue = this.queue.then(() => this.answer(said));
    }
    return this.queue;
  }

  interrupt(heard: string) {
    if (this.abort) {
      this.heard = heard;
      this.abort.abort();
      return;
    }
    const last = this.history.at(-1);
    if (last?.role === "assistant") last.content = `${heard} [caller interrupted]`;
  }

  close() {
    this.abort?.abort();
  }

  async answer(said: string) {
    this.tools.turn++;
    this.history.push({ role: "user", content: said });
    this.abort = new AbortController();
    this.heard = null;
    const { signal } = this.abort;
    const started = performance.now();
    let first = 0;
    let outcome = "answered";
    const used: string[] = [];
    let reply = "";

    try {
      for (let step = 0; step < 5; step++) {
        let usedTools = false;
        reply = "";
        for await (const chunk of this.model(this.history, signal)) {
          signal.throwIfAborted();
          if ("text" in chunk) {
            first ||= performance.now() - started;
            reply += chunk.text;
            this.send({ type: "text", token: chunk.text, last: false });
            continue;
          }
          usedTools = true;
          this.history.push({
            role: "assistant",
            content: reply || null,
            tool_calls: chunk.toolCalls,
          });
          for (const call of chunk.toolCalls) {
            const result = this.runTool(call.function.name, call.function.arguments);
            used.push("error" in result ? `${call.function.name}:refused` : call.function.name);
            this.onTool(call.function.name, result);
            this.history.push({
              role: "tool",
              tool_call_id: call.id,
              content: JSON.stringify(result),
            });
          }
        }
        // The model sometimes promises a transfer without calling the tool.
        if (/\b911\b|9 1 1/.test(reply)) this.tools.handoff ??= "emergency";
        if (!usedTools) break;
      }
      if (!reply && !this.tools.handoff) this.say("Sorry, could you say that again?");
      else if (reply) this.history.push({ role: "assistant", content: reply });
      this.send({ type: "text", token: "", last: true });
    } catch (error) {
      if (signal.aborted) {
        outcome = "interrupted";
        this.history.push({
          role: "assistant",
          content: `${this.heard ?? ""} [caller interrupted]`,
        });
      } else {
        outcome = "failed";
        log("model_error", { call: this.id, error: (error as Error).message });
        this.say("Sorry, I'm having a technical problem. Let me pass you to a person.");
        this.send({ type: "text", token: "", last: true });
        this.tools.handoff = "technical problem";
      }
    } finally {
      this.abort = null;
      log("turn", {
        call: this.id,
        turn: this.tools.turn,
        outcome,
        first_words_ms: first ? Math.round(first) : null,
        total_ms: Math.round(performance.now() - started),
        tools: used,
      });
    }
    if (this.tools.handoff) {
      this.send({ type: "end", handoffData: JSON.stringify({ reason: this.tools.handoff }) });
    }
  }

  say(text: string) {
    this.history.push({ role: "assistant", content: text });
    this.send({ type: "text", token: text, last: false });
  }

  runTool(name: string, json: string): object {
    try {
      return this.tools.run(name, JSON.parse(json || "{}"));
    } catch {
      return { error: "The arguments were not valid. Try again." };
    }
  }
}
