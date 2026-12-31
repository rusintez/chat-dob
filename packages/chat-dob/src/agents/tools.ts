import {
  defineExtension,
  defineTool,
  type Extension,
  type ToolRegistration,
} from "@earendil-works/pi-durable";

import type { IBridgeClient } from "../core/client.ts";

const DEFAULT_CHAT_LIMIT = 20;
const DEFAULT_SEARCH_LIMIT = 50;

export type ICreateBridgeToolsOptions = {
  readonly client: IBridgeClient;
};

const isRecord = (value: unknown): value is Record<string, unknown> => {
  return typeof value === "object" && value !== null && !Array.isArray(value);
};

const readRequiredString = (args: unknown, key: string): string => {
  if (!isRecord(args)) throw new Error("tool arguments must be an object");
  const value = args[key];
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`missing string argument: ${key}`);
  }
  return value;
};

const readOptionalString = (args: unknown, key: string): string | undefined => {
  if (!isRecord(args)) return undefined;
  const value = args[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
};

const readLimit = (args: unknown, fallback: number): number => {
  if (!isRecord(args)) return fallback;
  const value = args.limit;
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(Math.max(Math.floor(value), 1), 100);
};

const createTextResult = (text: string) => {
  return { output: [{ type: "text" as const, text }] };
};

const createSendMessageTool = (client: IBridgeClient): ToolRegistration => {
  return defineTool({
    name: "send_message",
    description: "Send a text message through the chat bridge to a chat id.",
    parameters: {
      type: "object",
      properties: {
        to: { type: "string", description: "Bridge chat id" },
        text: { type: "string", description: "Message text" },
      },
      required: ["to", "text"],
      additionalProperties: false,
    },
    execute: async (args) => {
      const to = readRequiredString(args, "to");
      const text = readRequiredString(args, "text");
      await client.send({ to, text });
      return createTextResult(`sent message to ${to}`);
    },
  });
};

const createListChatsTool = (client: IBridgeClient): ToolRegistration => {
  return defineTool({
    name: "list_chats",
    description: "List recent bridge chats with their message counts.",
    parameters: {
      type: "object",
      properties: {
        limit: { type: "number", description: "Maximum chats to list" },
      },
      additionalProperties: false,
    },
    execute: async (args) => {
      const limit = readLimit(args, DEFAULT_CHAT_LIMIT);
      const chats = await client.chats(limit);
      if (chats.length === 0) return createTextResult("no chats");
      const lines = chats.map(
        (chat) =>
          `${chat.id}: ${chat.name ?? "(unnamed)"} (${chat.messages} messages)`,
      );
      return createTextResult(lines.join("\n"));
    },
  });
};

const createSearchMessagesTool = (client: IBridgeClient): ToolRegistration => {
  return defineTool({
    name: "search_messages",
    description: "Search recent bridge messages for a text query.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Case-insensitive text query" },
        chat: { type: "string", description: "Restrict to one chat id" },
        limit: { type: "number", description: "Maximum messages to scan" },
      },
      required: ["query"],
      additionalProperties: false,
    },
    execute: async (args) => {
      const query = readRequiredString(args, "query").toLowerCase();
      const chat = readOptionalString(args, "chat");
      const limit = readLimit(args, DEFAULT_SEARCH_LIMIT);
      const rows = await client.messages({
        limit,
        ...(chat === undefined ? {} : { chat }),
      });
      const matches = rows.filter(
        (row) =>
          row.body.toLowerCase().includes(query) ||
          (row.sender?.toLowerCase().includes(query) ?? false),
      );
      if (matches.length === 0) return createTextResult("no matching messages");
      const lines = matches.map((row) => `[${row.chat}#${row.id}] ${row.body}`);
      return createTextResult(lines.join("\n"));
    },
  });
};

export const createBridgeTools = ({
  client,
}: ICreateBridgeToolsOptions): ToolRegistration[] => {
  return [
    createSendMessageTool(client),
    createListChatsTool(client),
    createSearchMessagesTool(client),
  ];
};

export const createBridgeExtension = ({
  client,
}: ICreateBridgeToolsOptions): Extension => {
  return defineExtension({
    name: "chat-dob-bridge",
    tools: createBridgeTools({ client }),
  });
};
