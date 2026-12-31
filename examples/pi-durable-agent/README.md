# pi-durable-agent

Example Cloudflare Worker with an Agent Durable Object running
`@earendil-works/pi-durable` over a `chat-dob` bridge.

## What it does

- Opens pi-durable SQLite storage on the Agent's Durable Object storage with
  the `pi_` table prefix.
- Builds pi-ai models with the OpenAI provider using `OPENAI_API_KEY`.
- Creates a bridge harness (`createBridgeHarness`) with the root conversation,
  a system prompt, and the optional bridge tools (`send_message`, `list_chats`,
  `search_messages`).
- Keeps a pull cursor in `bridge_inbox` (`createBridgeInbox`) for `pollBridge`.
- Routes `POST /webhooks/wa` to `PiDurableAgent.handleBridgeEvents`, which
  feeds non-echo user messages to the root conversation and sends answers back
  through `IBridgeClient.send`.
- Serves `GET /` as a health check.

## Setup

```sh
bun install
cp .dev.vars.example .dev.vars
bunx wrangler dev
bunx wrangler deploy
```

Fill in `.dev.vars`:

- `BRIDGE_URL` — base URL of your deployed `apps/bridge` Worker.
- `BRIDGE_TOKEN` — bearer token configured on the bridge (secret).
- `WEBHOOK_SECRET` — shared HMAC secret used to sign webhook batches (secret).
- `OPENAI_API_KEY` — OpenAI API key (secret).
- `OPENAI_MODEL` — optional model id, defaults to `gpt-4o-mini`.

## Subscribe the bridge webhook

```sh
curl -X POST "$BRIDGE_URL/webhooks" \
  -H "Authorization: Bearer $BRIDGE_TOKEN" \
  -H "content-type: application/json" \
  -d '{
    "url": "https://chat-dob-pi-durable-agent.example.workers.dev/webhooks/wa",
    "secret": "replace-with-webhook-hmac-secret",
    "kinds": ["message"]
  }'
```

Alternatively, pull events without webhooks by calling the agent's
`pollBridge(limit)` RPC method. It polls `client.events({ since, kinds:
["message"] })` from the persisted cursor and acks after delivery.

## Notes

- Echoes (`sentByBridge: true` with `fromMe: true`) are never submitted to the
  model.
- Replies go through `IBridgeClient.send({ to: chatId, text })`; the example
  never opens a driver socket.
- WhatsApp bridges use unofficial user-account APIs. They can get accounts
  limited or blocked and are intended only for the operator's own accounts.
