import {
  CorpusExportWorkflow,
  RagIndexWorkflow,
} from "@rusintez/chat-dob/rag/workflows";
import { TgBridge } from "@rusintez/chat-dob/telegram";
import { MediaWorkflow, WaBridge } from "@rusintez/chat-dob/whatsapp";

import { createApp } from "./app.ts";

export {
  CorpusExportWorkflow,
  MediaWorkflow,
  RagIndexWorkflow,
  TgBridge,
  WaBridge,
};

export default createApp();
