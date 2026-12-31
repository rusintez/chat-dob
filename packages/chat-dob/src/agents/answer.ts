import { isRecord } from "../core/utils.ts";

const collectText = (content: unknown, parts: string[]) => {
  if (!Array.isArray(content)) return;
  for (const item of content) {
    if (
      isRecord(item) &&
      item.type === "text" &&
      typeof item.text === "string"
    ) {
      parts.push(item.text);
    }
  }
};

/** Extract assistant text content from a transcript entry's model messages. */
export const extractAssistantText = (model: readonly unknown[] | undefined) => {
  if (!model) return "";
  const parts: string[] = [];
  for (const message of model) {
    if (!isRecord(message) || message.role !== "assistant") continue;
    collectText(message.content, parts);
  }
  return parts.join("\n").trim();
};
