const GREETING = "Hi, this is the AI assistant at Oak Street Home Repair. How can I help?";
const STEPS = {
  search_facts: "Looked up company information",
  list_slots: "Checked free times",
  prepare_booking: "Prepared the booking",
  confirm_booking: "Confirmed the booking",
  transfer_to_human: "Passed the call to a person",
};
const $ = (id) => document.getElementById(id);
let ws, mic, sound, source, meter, clock, line, draft;
let live = false;
let ending = false;
let greeted = false;
let playing = false;
let round = 0;
let pending = "";
let queue = [];
let spoken = [];
let details = "";

const bars = Array.from({ length: 17 }, () => $("wave").appendChild(document.createElement("i")));

function setState(text) {
  $("state").textContent = text;
}

function setButton(calling) {
  $("call").className = calling ? "end" : "";
  $("label").textContent = calling ? "Hang up" : "Call";
  $("call").setAttribute("aria-label", $("label").textContent);
}

function drawWave() {
  const levels = new Uint8Array(meter.frequencyBinCount);
  meter.getByteFrequencyData(levels);
  bars.forEach((bar, i) => {
    const level = levels[Math.abs(i - 8) + 1] / 255;
    bar.style.transform = `scaleY(${Math.max(0.07, level)})`;
  });
  if (live) requestAnimationFrame(drawWave);
}

function write(who, text) {
  const p = document.createElement("p");
  p.className = who;
  p.textContent = text;
  $("log").append(p);
  p.scrollIntoView({ block: "nearest" });
  return p;
}

function showStep({ name, result }) {
  const li = document.createElement("li");
  const small = document.createElement("small");
  li.textContent = STEPS[name] || name;
  small.textContent = result.error ? "Not done: " + result.error : result.facts?.[0] || "";
  if (small.textContent) li.append(small);
  $("steps").append(li);
  if (result.read_back) {
    details = result.read_back.replace(" Is that right?", "");
    $("visit").textContent = "Waiting for the caller to agree: " + details;
  }
  if (result.booked) {
    $("visit").textContent = `Booked, reference ${result.reference}. ${details}`;
    $("booking").classList.add("done");
  }
}

function flush(all) {
  const parts = pending.match(/[^.!?]+[.!?]+(\s|$)/g) || [];
  parts.forEach((s) => enqueue(s.trim()));
  pending = pending.slice(parts.join("").length);
  if (all && pending.trim()) {
    enqueue(pending.trim());
    pending = "";
  }
}

function enqueue(text) {
  const audio = fetch("/tts", { method: "POST", body: text })
    .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject()))
    .then((b) => sound.decodeAudioData(b))
    .catch(() => null);
  queue.push({ text, audio });
  play();
}

async function play() {
  if (playing || !queue.length) return;
  playing = true;
  const mine = round;
  const { text, audio } = queue.shift();
  const clip = await audio;
  if (mine !== round) return;
  if (clip) {
    setState("Speaking");
    source = sound.createBufferSource();
    source.buffer = clip;
    source.connect(meter);
    await new Promise((done) => {
      source.onended = done;
      source.start();
    });
    if (mine !== round) return;
  }
  spoken.push(text);
  playing = false;
  if (queue.length) return play();
  if (ending) return hangUp();
  greeted = true;
  setState(clip ? "Listening" : "Listening. The voice failed, check the terminal.");
}

function stopSpeech() {
  round++;
  queue = [];
  pending = "";
  playing = false;
  source?.stop();
  source = null;
}

function interrupt() {
  if (!playing && !queue.length) return;
  stopSpeech();
  ws.send(JSON.stringify({ type: "interrupt", utteranceUntilInterrupt: spoken.join(" ") }));
}

function hangUp(reason = "Call ended") {
  if (!live) return;
  live = false;
  stopSpeech();
  clearInterval(clock);
  mic?.stop();
  ws?.close();
  sound?.close();
  setButton(false);
  bars.forEach((bar) => (bar.style.transform = ""));
  setState(reason);
}

function greet() {
  write("agent", GREETING);
  enqueue(GREETING);
  const start = Date.now();
  clock = setInterval(() => {
    const s = Math.floor((Date.now() - start) / 1000);
    $("time").textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  }, 1000);
}

function start() {
  const Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Speech) return setState("This browser can't hear you. Please use Chrome.");
  // Safari blocks audio that isn't started by the click.
  sound = new AudioContext();
  sound.resume();
  meter = sound.createAnalyser();
  meter.fftSize = 64;
  meter.connect(sound.destination);
  live = true;
  ending = greeted = false;
  spoken = [];
  line = draft = null;
  details = "";
  $("log").textContent = "";
  $("steps").textContent = "";
  $("visit").textContent = "Nothing booked yet.";
  $("booking").classList.remove("done");
  $("time").textContent = "0:00";
  setButton(true);
  drawWave();
  setState("Calling...");

  ws = new WebSocket(`ws://${location.host}/browser`);
  const connected = new Promise((done) => {
    ws.onopen = done;
  });
  ws.onclose = () => !ending && hangUp("The connection dropped");
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.type === "tool") showStep(m);
    if (m.type === "text") {
      if (m.token) {
        line ??= write("agent", "");
        line.textContent += m.token;
        line.scrollIntoView({ block: "nearest" });
        pending += m.token;
      }
      flush(m.last);
      if (m.last) line = null;
    }
    if (m.type === "end") {
      ending = true;
      write("note", "Passed to a person");
      if (!playing && !queue.length) hangUp();
    }
  };

  mic = new Speech();
  mic.lang = "en-US";
  mic.continuous = true;
  mic.interimResults = true;
  let first = true;
  mic.onstart = () => {
    if (first) {
      first = false;
      connected.then(() => live && greet());
    }
  };
  mic.onresult = (e) => {
    if (!greeted) return;
    const r = e.results[e.results.length - 1];
    const text = r[0].transcript.trim();
    if (!text) return;
    if (text.split(" ").length > 1 || r.isFinal) interrupt();
    draft ??= write("you live", "");
    draft.textContent = text;
    if (!r.isFinal) return;
    draft.className = "you";
    draft = line = null;
    spoken = [];
    setState("Thinking");
    ws.send(JSON.stringify({ type: "prompt", voicePrompt: text, last: true }));
  };
  mic.onerror = (e) => e.error === "not-allowed" && hangUp("Allow the microphone and call again");
  mic.onend = () => live && mic.start();
  mic.start();
}

$("call").onclick = () => (live ? hangUp() : start());
