import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage } from "node:http";
import { WebSocketServer } from "ws";
import { Call } from "./call.ts";
import { openrouter } from "./llm.ts";
import { log } from "./log.ts";
import { Store } from "./store.ts";
import { connectTwiml, handoffTwiml, validSignature } from "./twilio.ts";

const { ELEVENLABS_API_KEY, ELEVENLABS_VOICE_ID, TWILIO_AUTH_TOKEN, PUBLIC_HOST } = process.env;
const PORT = Number(process.env.PORT || 3000);
const MAX_CALLS = 20;
const MAX_CALL_MS = 5 * 60_000;
const KEEP_VISITS_DAYS = 30;

const store = new Store("visits.db");
const deleteOldVisits = () =>
  log("retention", { deleted: store.deleteOldVisits(KEEP_VISITS_DAYS) });
deleteOldVisits();
setInterval(deleteOldVisits, 86_400_000);

const PAGES: Record<string, { file: string; type: string }> = {
  "/": { file: "index.html", type: "text/html; charset=utf-8" },
  "/style.css": { file: "style.css", type: "text/css" },
  "/app.js": { file: "app.js", type: "text/javascript" },
};

const LOCAL = [`localhost:${PORT}`, `127.0.0.1:${PORT}`];
const isLocal = (req: IncomingMessage) =>
  LOCAL.includes(req.headers.host ?? "") &&
  (!req.headers.origin || LOCAL.includes(req.headers.origin.replace("http://", "")));

const fromTwilio = (req: IncomingMessage, scheme: string, params = {}) =>
  Boolean(TWILIO_AUTH_TOKEN && PUBLIC_HOST) &&
  validSignature(
    TWILIO_AUTH_TOKEN!,
    String(req.headers["x-twilio-signature"] ?? ""),
    `${scheme}://${PUBLIC_HOST}${req.url}`,
    params,
  );

async function body(req: IncomingMessage) {
  let data = "";
  for await (const chunk of req) {
    data += chunk;
    if (data.length > 20_000) throw new Error("body too large");
  }
  return data;
}

const server = createServer(async (req, res) => {
  try {
    const page = PAGES[req.url ?? ""];
    if (req.method === "GET" && page && isLocal(req)) {
      res.setHeader("Content-Type", page.type);
      return res.end(await readFile(new URL(`../public/${page.file}`, import.meta.url)));
    }
    if (req.method === "POST" && req.url === "/tts" && isLocal(req)) {
      const speech = await fetch(
        `https://api.elevenlabs.io/v1/text-to-speech/${ELEVENLABS_VOICE_ID}/stream`,
        {
          method: "POST",
          headers: { "xi-api-key": ELEVENLABS_API_KEY ?? "", "Content-Type": "application/json" },
          body: JSON.stringify({
            text: (await body(req)).slice(0, 600),
            model_id: "eleven_flash_v2_5",
          }),
          signal: AbortSignal.timeout(10_000),
        },
      );
      if (!speech.ok) {
        log("voice_error", { status: speech.status });
        res.statusCode = 502;
        return res.end();
      }
      res.setHeader("Content-Type", "audio/mpeg");
      return res.end(Buffer.from(await speech.arrayBuffer()));
    }
    if (req.method === "POST" && (req.url === "/voice" || req.url === "/handoff")) {
      const params = Object.fromEntries(new URLSearchParams(await body(req)));
      if (fromTwilio(req, "https", params)) {
        res.setHeader("Content-Type", "text/xml");
        return res.end(req.url === "/voice" ? connectTwiml(PUBLIC_HOST!) : handoffTwiml);
      }
      res.statusCode = 403;
      return res.end();
    }
    res.statusCode = 404;
    res.end();
  } catch (error) {
    log("request_error", { error: (error as Error).message });
    res.statusCode = 500;
    res.end();
  }
});

const sockets = new WebSocketServer({ noServer: true, maxPayload: 64_000 });
server.on("upgrade", (req, socket, head) => {
  const allowed =
    (req.url === "/browser" && isLocal(req)) || (req.url === "/relay" && fromTwilio(req, "wss"));
  if (!allowed || sockets.clients.size >= MAX_CALLS) return socket.destroy();
  sockets.handleUpgrade(req, socket, head, (ws) => {
    const send = (msg: object) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(msg));
    // Twilio rejects unknown message types.
    const showTool = (name: string, result: object) =>
      req.url === "/browser" && send({ type: "tool", name, result });
    const call = new Call(store, openrouter, send, showTool);
    const started = Date.now();
    const limit = setTimeout(() => {
      send({ type: "end", handoffData: JSON.stringify({ reason: "time limit" }) });
    }, MAX_CALL_MS);
    log("call_started", { call: call.id });
    ws.on("message", (raw) => {
      try {
        call.receive(JSON.parse(raw.toString()));
      } catch {
        log("bad_message", { call: call.id });
      }
    });
    ws.on("close", () => {
      clearTimeout(limit);
      call.close();
      log("call_ended", {
        call: call.id,
        seconds: Math.round((Date.now() - started) / 1000),
        turns: call.tools.turn,
        handoff: call.tools.handoff !== null,
      });
    });
    ws.on("error", () => call.close());
  });
});

server.listen(PORT, "127.0.0.1", () => console.log(`http://localhost:${PORT}`));
