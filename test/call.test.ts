import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { Call } from "../src/call.ts";
import type { Chunk, Model } from "../src/llm.ts";
import { nextSlots, Store } from "../src/store.ts";
import { CallTools } from "../src/tools.ts";
import { validSignature } from "../src/twilio.ts";

const SLOT = "2099-01-05T09:00";
const ana = { name: "Ana Lima", phone: "555 010 1234", problem: "a leaking tap", slot: SLOT };
const use = (name: string, args = {}): Chunk => ({
  toolCalls: [{ id: name, type: "function", function: { name, arguments: JSON.stringify(args) } }],
});

function startCall(steps: Chunk[][]) {
  const store = new Store(":memory:", [SLOT]);
  const sent: Record<string, unknown>[] = [];
  const model: Model = async function* () {
    yield* steps.shift() ?? [];
  };
  const call = new Call(store, model, (m) => sent.push(m));
  const visits = () => store.db.prepare("SELECT * FROM visits").all().length;
  return { call, sent, visits };
}
const say = (voicePrompt: string) => ({ type: "prompt", voicePrompt, last: true });

test("books only after the caller agrees", async () => {
  const { call, visits } = startCall([
    [use("prepare_booking", ana)],
    [{ text: "Is that right?" }],
    [use("confirm_booking")],
    [{ text: "Booked." }],
  ]);
  await call.receive(say("Monday at nine please"));
  assert.equal(visits(), 0);
  await call.receive(say("Yes"));
  assert.equal(visits(), 1);
});

test("the model cannot prepare and confirm in the same turn", async () => {
  const { call, visits } = startCall([
    [use("prepare_booking", ana)],
    [use("confirm_booking")],
    [{ text: "Is that right?" }],
  ]);
  await call.receive(say("Book me in"));
  assert.equal(visits(), 0);
});

test("two callers cannot take the same slot", () => {
  const store = new Store(":memory:", [SLOT]);
  const calls = [new CallTools(store), new CallTools(store)];
  calls.forEach((c) => {
    c.prepare(ana);
    c.turn++;
  });
  assert.deepEqual(calls[0].confirm(), { booked: true, reference: 1 });
  assert.match(JSON.stringify(calls[1].confirm()), /just took/);
});

test("a short phone number is refused", () => {
  const tools = new CallTools(new Store(":memory:", [SLOT]));
  assert.match(JSON.stringify(tools.prepare({ ...ana, phone: "555" })), /too short/);
});

test("an interruption keeps only what was heard", async () => {
  const { call } = startCall([
    [{ text: "A visit costs 80 dollars and the fee comes off the bill." }],
  ]);
  await call.receive(say("How much?"));
  call.receive({ type: "interrupt", utteranceUntilInterrupt: "A visit costs 80" });
  assert.equal(call.history.at(-1)?.content, "A visit costs 80 [caller interrupted]");
});

test("an interruption stops the model while it is writing", async () => {
  const sent: Record<string, unknown>[] = [];
  const slow: Model = async function* (_messages, signal) {
    yield { text: "One" };
    await new Promise((_, stop) =>
      signal.addEventListener("abort", () => stop(new Error("aborted"))),
    );
  };
  const call = new Call(new Store(), slow, (m) => sent.push(m));
  const done = call.receive(say("Hello"));
  await new Promise((r) => setTimeout(r, 10));
  call.receive({ type: "interrupt", utteranceUntilInterrupt: "One" });
  await done;
  assert.equal(sent.length, 1);
  assert.equal(call.history.at(-1)?.content, "One [caller interrupted]");
});

test("asking for a person ends the session with the reason", async () => {
  const { call, sent } = startCall([
    [use("transfer_to_human", { reason: "wants a person" })],
    [{ text: "One moment." }],
  ]);
  await call.receive(say("Give me a human"));
  assert.deepEqual(sent.at(-1), { type: "end", handoffData: '{"reason":"wants a person"}' });
});

test("an emergency goes to a person even if the model forgets the transfer", async () => {
  const { call, sent } = startCall([[{ text: "Leave the house and call 9" }, { text: "11." }]]);
  await call.receive(say("I can smell gas"));
  assert.deepEqual(sent.at(-1), { type: "end", handoffData: '{"reason":"emergency"}' });
});

test("if the model fails, the caller goes to a person", async () => {
  const broken: Model = async function* () {
    throw new Error("down");
  };
  const sent: Record<string, unknown>[] = [];
  await new Call(new Store(), broken, (m) => sent.push(m)).receive(say("Hello"));
  assert.equal(sent.at(-1)?.type, "end");
});

test("Twilio requests need a valid signature", () => {
  const url = "https://example.com/voice";
  const good = createHmac("sha1", "secret").update(`${url}From+1To+2`).digest("base64");
  assert.ok(validSignature("secret", good, url, { To: "+2", From: "+1" }));
  assert.ok(!validSignature("secret", good, url, { To: "+3", From: "+1" }));
});

test("weekends and New Year's Day are never offered", () => {
  const days = nextSlots(new Date(2026, 11, 30)).map((slot) => slot.slice(0, 10));
  assert.deepEqual([...new Set(days)], ["2026-12-31", "2027-01-04", "2027-01-05"]);
});

test("logs never contain what the caller said or their details", async (t) => {
  const lines: string[] = [];
  t.mock.method(console, "log", (line: string) => lines.push(line));
  const { call } = startCall([
    [use("prepare_booking", ana)],
    [{ text: "Ana Lima, is that right?" }],
  ]);
  await call.receive(say("I'm Ana Lima, 555 010 1234"));
  const output = lines.join("\n");
  assert.match(output, /prepare_booking/);
  assert.doesNotMatch(output, /Ana|555|tap/);
});

test("old visits are deleted and recent ones are kept", () => {
  const store = new Store(":memory:", []);
  store.book({ ...ana, phone: "5550101234", slot: "2026-10-01T09:00" });
  store.book({ ...ana, phone: "5550101234", slot: "2026-12-20T09:00" });
  assert.equal(store.deleteOldVisits(30, new Date("2026-12-29T12:00:00Z")), 1);
  assert.equal(store.db.prepare("SELECT * FROM visits").all().length, 1);
});
