import { createModels, type Models } from "@earendil-works/pi-ai/models";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { openDurableObjectSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/cloudflare";
import { verifyWebhook } from "@rusintez/chat-dob";
import {
  createBridgeHarness,
  createBridgeInbox,
  parseBridgeWebhookBatch,
  type IBridgeHarness,
} from "@rusintez/chat-dob/agents";
import { createBridgeClient } from "@rusintez/chat-dob/client";
import type { IBridgeEventRow, IBridgeWebhookBatch } from "@rusintez/chat-dob";
import { Agent, getAgentByName, routeAgentRequest } from "agents";

type IEnv = {
  readonly BRIDGE_URL: string;
  readonly BRIDGE_TOKEN?: string;
  readonly WEBHOOK_SECRET?: string;
  readonly OPENAI_API_KEY: string;
  readonly OPENAI_MODEL?: string;
  readonly PiDurableAgent: DurableObjectNamespace<PiDurableAgent>;
};

const AGENT_NAME = "default";
const DEFAULT_MODEL = "gpt-4o-mini";
const SYSTEM_PROMPT =
  "You are a helpful assistant replying over a chat bridge. Your final answer " +
  "is sent back to the chat that wrote to you. Use send_message only to " +
  "message another chat; list_chats and search_messages inspect the bridge.";

const createBridgeModels = ({
  apiKey,
}: {
  readonly apiKey: string;
}): Models => {
  const models = createModels({
    authContext: {
      env: async (name) => (name === "OPENAI_API_KEY" ? apiKey : undefined),
      fileExists: async () => false,
    },
  });
  models.setProvider(openaiProvider());
  return models;
};

export class PiDurableAgent extends Agent<IEnv> {
  private bridge!: IBridgeHarness;

  override async onStart(): Promise<void> {
    const client = createBridgeClient({
      baseUrl: this.env.BRIDGE_URL,
      token: this.env.BRIDGE_TOKEN,
    });
    const storage = await openDurableObjectSqliteStorage(this.ctx.storage, {
      prefix: "pi_",
    });
    const inbox = createBridgeInbox({ sql: this.ctx.storage.sql });
    const models = createBridgeModels({ apiKey: this.env.OPENAI_API_KEY });
    this.bridge = await createBridgeHarness({
      storage,
      models,
      client,
      inbox,
      model: {
        provider: "openai",
        modelId: this.env.OPENAI_MODEL ?? DEFAULT_MODEL,
      },
      instructions: SYSTEM_PROMPT,
    });
  }

  async handleBridgeEvents(
    events: readonly IBridgeEventRow[],
  ): Promise<{ delivered: number }> {
    const delivered = await this.bridge.deliver(events);
    return { delivered };
  }

  async pollBridge(
    limit?: number,
  ): Promise<{ delivered: number; cursor: number }> {
    return this.bridge.poll(limit === undefined ? {} : { limit });
  }
}

const parseJsonBatch = (body: string): IBridgeWebhookBatch | null => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return null;
  }
  return parseBridgeWebhookBatch(parsed);
};

const verifySignature = async ({
  request,
  body,
  env,
}: {
  readonly request: Request;
  readonly body: string;
  readonly env: IEnv;
}): Promise<boolean> => {
  const secret = env.WEBHOOK_SECRET;
  if (secret === undefined) return true;
  return verifyWebhook({
    secret,
    body,
    signature: request.headers.get("x-chat-dob-signature"),
  });
};

const handleWebhook = async ({
  request,
  env,
}: {
  readonly request: Request;
  readonly env: IEnv;
}): Promise<Response> => {
  const body = await request.text();
  if (!(await verifySignature({ request, body, env }))) {
    return new Response("invalid signature", { status: 401 });
  }
  const batch = parseJsonBatch(body);
  if (!batch) return new Response("invalid batch", { status: 400 });
  const agent = await getAgentByName(env.PiDurableAgent, AGENT_NAME);
  const result = await agent.handleBridgeEvents(batch.events);
  return Response.json({ ok: true, delivered: result.delivered });
};

export default {
  async fetch(request: Request, env: IEnv): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/") {
      return Response.json({
        ok: true,
        service: "chat-dob-pi-durable-agent",
      });
    }
    if (request.method === "POST" && url.pathname === "/webhooks/wa") {
      return handleWebhook({ request, env });
    }
    return (
      (await routeAgentRequest(request, env)) ??
      new Response("Not found", { status: 404 })
    );
  },
};
