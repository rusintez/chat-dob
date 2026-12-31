# chat-sdk-bot

Example Cloudflare Agent that runs the Vercel Chat SDK adapter from
`@rusintez/chat-dob` against a `chat-dob` bridge over HTTP webhooks.

## What it does

- Builds a `Chat` instance with `createBridgeChatAdapter` (`driver: "wa"`).
- Stores Chat SDK state in a `ChatSdkStateAgent` sub-agent via
  `createChatSdkState()`.
- Replies with `echo: <text>` from `onNewMention`, `onDirectMessage`, and
  `onSubscribedMessage`.
- Routes `POST /webhooks/wa` to `ChatIngressAgent`, which forwards the request
  to the adapter (`handleWebhook` verifies the HMAC signature when
  `WEBHOOK_SECRET` is set).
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

## Subscribe the bridge webhook

After deploying, register the Worker URL on the bridge. The bridge signs each
batch with `x-chat-dob-signature: sha256=<hex hmac-sha256(secret, body)>`.

```sh
curl -X POST "$BRIDGE_URL/webhooks" \
  -H "Authorization: Bearer $BRIDGE_TOKEN" \
  -H "content-type: application/json" \
  -d '{
    "url": "https://chat-dob-chat-sdk-bot.example.workers.dev/webhooks/wa",
    "secret": "replace-with-webhook-hmac-secret",
    "kinds": ["message"]
  }'
```

Pull mode is also available: call `adapter.ingest(events)` with rows from
`client.events({ since, kinds: ["message"] })` when webhooks are not possible.

## Notes

- The adapter only talks to `IBridgeClient`; it never opens sockets or reads
  Durable Object storage itself.
- `sentByBridge: true` messages map to `isMe: true, isBot: true`; other
  `fromMe` messages stay `isMe: false`.
- WhatsApp bridges use unofficial user-account APIs. They can get accounts
  limited or blocked and are intended only for the operator's own accounts.
