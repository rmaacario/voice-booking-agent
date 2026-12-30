import { DatabaseSync } from "node:sqlite";

export type Visit = { name: string; phone: string; problem: string; slot: string };

const FACTS = [
  {
    topic: "hours opening weekend",
    text: "We work Monday to Friday, 8 am to 6 pm. We are closed at weekends.",
  },
  {
    topic: "price cost fee visit charge",
    text: "A visit costs 80 dollars. The fee is taken off the bill if you go ahead with the repair.",
  },
  {
    topic: "area city location cover",
    text: "We cover Springfield and towns up to 20 miles away.",
  },
  {
    topic: "services plumbing heating electrical repair",
    text: "We repair plumbing, heating and electrical problems. We do not do roofing.",
  },
  {
    topic: "cancel reschedule change",
    text: "You can cancel or move a visit for free up to 24 hours before.",
  },
];

export class Store {
  db: DatabaseSync;

  constructor(path = ":memory:", slots = nextSlots()) {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS slots (slot TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS visits (
        id INTEGER PRIMARY KEY, name TEXT, phone TEXT, problem TEXT, slot TEXT UNIQUE
      );`);
    const add = this.db.prepare("INSERT OR IGNORE INTO slots VALUES (?)");
    for (const slot of slots) add.run(slot);
  }

  freeSlots(): string[] {
    return this.db
      .prepare("SELECT slot FROM slots WHERE slot NOT IN (SELECT slot FROM visits) ORDER BY slot")
      .all()
      .map((row) => String(row.slot))
      .filter((slot) => new Date(slot) > new Date());
  }

  book(v: Visit): number | null {
    const result = this.db
      .prepare("INSERT OR IGNORE INTO visits (name, phone, problem, slot) VALUES (?, ?, ?, ?)")
      .run(v.name, v.phone, v.problem, v.slot);
    return result.changes ? Number(result.lastInsertRowid) : null;
  }

  deleteOldVisits(days: number, now = new Date()): number {
    const cutoff = new Date(now.getTime() - days * 86_400_000).toISOString().slice(0, 16);
    return Number(this.db.prepare("DELETE FROM visits WHERE slot < ?").run(cutoff).changes);
  }
}

export function searchFacts(question: string): string[] {
  const words = question.toLowerCase().match(/[a-z]{4,}/g) ?? [];
  return FACTS.map((f) => ({
    text: f.text,
    score: words.filter((w) => `${f.topic} ${f.text}`.toLowerCase().includes(w)).length,
  }))
    .filter((f) => f.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 2)
    .map((f) => f.text);
}

export function nextSlots(from = new Date()): string[] {
  const slots: string[] = [];
  const day = new Date(from);
  while (slots.length < 6) {
    day.setDate(day.getDate() + 1);
    const newYear = day.getMonth() === 0 && day.getDate() === 1;
    if (day.getDay() === 0 || day.getDay() === 6 || newYear) continue;
    const date = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
    slots.push(`${date}T09:00`, `${date}T14:00`);
  }
  return slots;
}
