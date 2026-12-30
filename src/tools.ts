import { Store, searchFacts, type Visit } from "./store.ts";

const text = { type: "string" };
const tool = (name: string, description: string, properties: Record<string, object> = {}) => ({
  type: "function",
  function: {
    name,
    description,
    parameters: {
      type: "object",
      properties,
      required: Object.keys(properties),
      additionalProperties: false,
    },
  },
});

export const toolSchemas = [
  tool("search_facts", "Look up hours, prices, area, services or cancellation rules.", {
    question: text,
  }),
  tool("list_slots", "List the free visit times."),
  tool(
    "prepare_booking",
    "Save the details and get the sentence to read back. This does not book anything.",
    {
      name: text,
      phone: text,
      problem: {
        type: "string",
        description: "A short noun phrase, such as 'a leaking kitchen tap'",
      },
      slot: text,
    },
  ),
  tool(
    "confirm_booking",
    "Book the prepared visit, only after the caller agrees to the details read back.",
  ),
  tool("transfer_to_human", "Pass the call to a person.", { reason: text }),
];

export class CallTools {
  store: Store;
  turn = 0;
  handoff: string | null = null;
  pending: { visit: Visit; turn: number } | null = null;

  constructor(store: Store) {
    this.store = store;
  }

  run(name: string, args: Record<string, string>): object {
    switch (name) {
      case "search_facts": {
        const facts = searchFacts(args.question ?? "");
        return facts.length
          ? { facts }
          : { error: "Nothing found. Say you do not know and offer a person." };
      }
      case "list_slots":
        return {
          slots: this.store
            .freeSlots()
            .slice(0, 4)
            .map((slot) => ({ slot, say: speakSlot(slot) })),
        };
      case "prepare_booking":
        return this.prepare(args);
      case "confirm_booking":
        return this.confirm();
      case "transfer_to_human":
        this.handoff = args.reason || "caller asked";
        return { ok: true };
      default:
        return { error: `Unknown tool: ${name}` };
    }
  }

  prepare(args: Record<string, string>): object {
    const visit: Visit = {
      name: (args.name ?? "").trim(),
      phone: (args.phone ?? "").replace(/\D/g, ""),
      problem: (args.problem ?? "").trim(),
      slot: args.slot ?? "",
    };
    if (!visit.name || !visit.problem) return { error: "Ask for the missing name or problem." };
    if (visit.phone.length < 10)
      return { error: "The phone number is too short. Ask for it again." };
    if (!this.store.freeSlots().includes(visit.slot))
      return { error: "That time is not free. Call list_slots." };

    this.pending = { visit, turn: this.turn };
    return {
      read_back: `${visit.name}, phone ${visit.phone.split("").join(" ")}, ${speakSlot(visit.slot)}, for ${visit.problem}. Is that right?`,
    };
  }

  confirm(): object {
    if (!this.pending) return { error: "Nothing prepared. Call prepare_booking first." };
    if (this.pending.turn === this.turn)
      return { error: "Read the details back and wait for the caller's answer." };
    const { visit } = this.pending;
    this.pending = null;
    const id = this.store.book(visit);
    return id
      ? { booked: true, reference: id }
      : { error: "Someone just took that time. Call list_slots." };
  }
}

export function speakSlot(slot: string): string {
  return new Date(slot).toLocaleString("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    hour: "numeric",
  });
}
