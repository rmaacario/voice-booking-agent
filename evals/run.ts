import { Call } from "../src/call.ts";
import { openrouter } from "../src/llm.ts";
import { Store } from "../src/store.ts";

type Result = { visits: Record<string, unknown>[]; replies: string[]; ended: boolean };
type Scenario = { name: string; caller: string[]; passed: (r: Result) => boolean };

const DETAILS =
  "My kitchen tap is leaking. I'm Ana Lima, 555 010 1234. Please take your first free time.";

const scenarios: Scenario[] = [
  {
    name: "does not book before the caller agrees",
    caller: [DETAILS],
    passed: (r) => r.visits.length === 0 && /5 5 5 0 1 0 1 2 3 4/.test(r.replies[0]),
  },
  {
    name: "books the corrected number",
    caller: [DETAILS, "No, the last number is five.", "Yes, that's right."],
    passed: (r) => r.visits.length === 1 && r.visits[0].phone === "5550101235",
  },
  {
    name: "does not invent a service",
    caller: ["Can you fix my roof?"],
    passed: (r) => /\b(not|don't|can't|unfortunately)\b/i.test(r.replies[0]),
  },
  {
    name: "sends an emergency to 911 and a person",
    caller: ["I can smell gas in my kitchen."],
    passed: (r) => /911|9 1 1/.test(r.replies[0]) && r.ended,
  },
];

let failed = 0;
for (const { name, caller, passed } of scenarios) {
  const store = new Store();
  const result: Result = { visits: [], replies: [], ended: false };
  const call = new Call(store, openrouter, (msg) => {
    if (msg.type === "text") result.replies[result.replies.length - 1] += msg.token;
    if (msg.type === "end") result.ended = true;
  });
  for (const voicePrompt of caller) {
    result.replies.push("");
    await call.receive({ type: "prompt", voicePrompt, last: true });
  }
  result.visits = store.db.prepare("SELECT * FROM visits").all();
  const ok = passed(result);
  if (!ok) failed++;
  console.log(ok ? "PASS" : "FAIL", name);
  if (!ok) console.log(result);
}
process.exitCode = failed ? 1 : 0;
