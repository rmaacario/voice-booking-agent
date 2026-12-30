import { createHmac, timingSafeEqual } from "node:crypto";

export const GREETING = "Hi, this is the AI assistant at Oak Street Home Repair. How can I help?";

export const connectTwiml = (host: string) => `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Connect action="https://${host}/handoff">
    <ConversationRelay url="wss://${host}/relay" welcomeGreeting="${GREETING}" ttsProvider="ElevenLabs" interruptible="speech" />
  </Connect>
</Response>`;

export const handoffTwiml = `<?xml version="1.0" encoding="UTF-8"?>
<Response><Say>In a real company, a person would pick up now. Thanks for trying the demo.</Say><Hangup/></Response>`;

export function validSignature(
  token: string,
  signature: string,
  url: string,
  params: Record<string, string> = {},
) {
  const data =
    url +
    Object.keys(params)
      .sort()
      .map((k) => k + params[k])
      .join("");
  const expected = Buffer.from(createHmac("sha1", token).update(data).digest("base64"));
  const given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given);
}
