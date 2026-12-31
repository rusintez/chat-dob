import { createBridgeChatAdapter } from "@rusintez/chat-dob/chat-sdk";
import type { ChatBridgeAdapter } from "@rusintez/chat-dob/chat-sdk";
import { createBridgeClient } from "@rusintez/chat-dob/client";
import { Agent, getAgentByName, routeAgentRequest } from "agents";
import { createChatSdkState, type ChatSdkStateAgent } from "agents/chat-sdk";
import { Chat } from "chat";

export { ChatSdkStateAgent } from "agents/chat-sdk";

type IEnv = {
  readonly BRIDGE_URL: string;
  readonly BRIDGE_TOKEN?: string;
  readonly WEBHOOK_SECRET?: string;
  readonly ChatIngressAgent: DurableObjectNamespace<ChatIngressAgent>;
  readonly ChatSdkStateAgent: DurableObjectNamespace<ChatSdkStateAgent>;
};

const BRIDGE_ID = "default";
const BOT_USERNAME = "chat-dob-bot";

export class ChatIngressAgent extends Agent<IEnv> {
  private chat!: Chat;
  private adapter!: ChatBridgeAdapter;

  override async onStart(): Promise<void> {
    const client = createBridgeClient({
      baseUrl: this.env.BRIDGE_URL,
      token: this.env.BRIDGE_TOKEN,
    });
    this.adapter = createBridgeChatAdapter({
      client,
      driver: "wa",
      bridgeId: BRIDGE_ID,
      userName: BOT_USERNAME,
      webhookSecret: this.env.WEBHOOK_SECRET,
    });
    this.chat = new Chat({
      userName: BOT_USERNAME,
      adapters: { wa: this.adapter },
      state: createChatSdkState(),
      concurrency: { strategy: "burst", debounceMs: 600 },
    });
    this.chat.registerSingleton();
    this.chat.onNewMention(async (thread, message) => {
      await thread.subscribe();
      await thread.post(`echo: ${message.text}`);
    });
    this.chat.onDirectMessage(async (thread, message) => {
      await thread.post(`echo: ${message.text}`);
    });
    this.chat.onSubscribedMessage(async (thread, message) => {
      await thread.post(`echo: ${message.text}`);
    });
  }

  async handleBridgeWebhook(request: Request): Promise<Response> {
    return this.adapter.handleWebhook(request);
  }
}

export default {
  async fetch(request: Request, env: IEnv): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/") {
      return Response.json({ ok: true, service: "chat-dob-chat-sdk-bot" });
    }
    if (request.method === "POST" && url.pathname === "/webhooks/wa") {
      const agent = await getAgentByName(env.ChatIngressAgent, BRIDGE_ID);
      return agent.handleBridgeWebhook(request);
    }
    return (
      (await routeAgentRequest(request, env)) ??
      new Response("Not found", { status: 404 })
    );
  },
};
