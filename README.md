# Voice booking agent

An AI agent that answers the phone for a home repair company. It answers questions, books visits and passes the caller to a person when it can't help. The company is made up.

[![A call where the agent books a visit](https://cdn.loom.com/sessions/thumbnails/89fb8e59d9e24ed3bf228840af80d22c-a42b9d8d133a4d5b.gif)](https://www.loom.com/share/89fb8e59d9e24ed3bf228840af80d22c)

[Watch a call with sound](https://www.loom.com/share/89fb8e59d9e24ed3bf228840af80d22c) (1 min 44 s)

## How it works

```mermaid
flowchart LR
    caller([Caller]) -->|speech to text| agent[Agent]
    agent <--> model[LLM on OpenRouter]
    agent <--> tools[Tools]
    tools <--> db[(SQLite)]
    agent -->|sentence by sentence| voice[ElevenLabs]
    voice --> caller
    agent -->|emergency, failure or request| person([Person])
```

The model runs the conversation, but the code decides what gets booked:

- It reads the name, number and time back, and can't book until the caller has answered.
- Two callers can't take the same time, because the database allows one visit per slot.
- If the caller interrupts, it stops talking and remembers only what the caller heard.
- If it tells someone to call 911, the call goes to a person. The model once forgot that step in a test, so the code does it now.
- If the model fails or takes more than 10 seconds, the call goes to a person.
- Logs have timings and tool names, never what the caller said.

## Run it

You need Node 24, Chrome or Safari, and keys for OpenRouter and ElevenLabs.

```
cp .env.example .env
npm install
npm start
```

Fill in `.env` before starting, then open http://localhost:3000 and click **Call**.

`npm test` runs without any keys. `npm run evals` makes four calls to the real model: waiting for a yes, correcting a phone number, a service the company doesn't offer, and a gas leak.

## What's missing

- The Twilio route is written and checks signatures, but I haven't tried it on a real phone line.
- Passing the call to a person only plays a message.
- The company information is five lines matched by keyword.
- Four evals catch a broken prompt. They don't measure quality.
- The free models have low daily limits, and their providers may keep the prompts. Real calls would need a paid one.
