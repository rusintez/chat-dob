import type {
  IBridgeEnv,
  IBridgeRpc,
  IBridgeSendResult,
} from "../core/types.ts";

/**
 * Telegram MTProto user-account bridge environment.
 *
 * Credentials are read from env only (never from source). `TG_PASSWORD` is an
 * optional 2FA password used once per login when set; prefer the RPC prompt.
 * Read receipts and online presence stay off unless explicitly enabled.
 */
export type ITgBridgeEnv = IBridgeEnv & {
  readonly TG_API_ID?: string | undefined;
  readonly TG_API_HASH?: string | undefined;
  readonly TG_PASSWORD?: string | undefined;
  /** "1" marks inbound private/group messages read. Off by default. */
  readonly TG_MARK_READ_ON_INBOUND?: string | undefined;
  /** Base64 `downloadMedia` responses are capped to this size. */
  readonly TG_MEDIA_MAX_BYTES?: string | undefined;
};

export type ITgLoginPhase =
  | "idle"
  | "qr"
  | "scanned"
  | "password"
  | "done"
  | "error";

export type ITgLoginMethod = "qr" | "phone";

export type ITgMeInfo = {
  readonly id: string;
  readonly displayName: string;
  readonly username: string | null;
};

/** State of the interactive login flow, safe to return without secrets. */
export type ITgLoginStatus = {
  readonly phase: ITgLoginPhase;
  readonly method: ITgLoginMethod | null;
  readonly configured: boolean;
  readonly paired: boolean;
  readonly qrUrl: string | null;
  readonly qrSvg: string | null;
  /** Unix milliseconds when the current QR token expires. */
  readonly expiresAt: number | null;
  readonly error: string | null;
  readonly me: ITgMeInfo | null;
  /** Present while a phone login is waiting for its confirmation code. */
  readonly phoneCodeHash: string | null;
  /** Increments after each rejected password/code prompt. */
  readonly attempt: number;
};

/** Bounded base64 media response for small files; larger media is rejected. */
export type ITgDownloadedMedia = {
  readonly chat: string;
  readonly messageId: string;
  readonly mime: string | null;
  readonly fileName: string | null;
  readonly size: number;
  readonly data: string;
};

export type ITgCreatedGroup = {
  readonly chat: string;
  readonly id: number;
  readonly title: string;
  readonly kind: string;
};

export type ITgSendMediaKind =
  | "photo"
  | "document"
  | "video"
  | "audio"
  | "voice";

export type ITgSendMediaInput = {
  readonly to: string;
  readonly kind: ITgSendMediaKind;
  readonly fileName?: string | undefined;
  readonly mime?: string | undefined;
  readonly dataBase64: string;
  readonly caption?: string | undefined;
};

/** Driver RPC surface: core bridge methods plus Telegram login/media calls. */
export type ITgBridgeRpc = IBridgeRpc & {
  loginQr(): Promise<ITgLoginStatus>;
  loginPhone(args: { phone: string }): Promise<ITgLoginStatus>;
  loginCode(args: { code: string }): Promise<ITgLoginStatus>;
  loginPassword(args: { password: string }): Promise<ITgLoginStatus>;
  loginStatus(): Promise<ITgLoginStatus>;
  relogin(): Promise<ITgLoginStatus>;
  importSession(args: { session: string }): Promise<ITgLoginStatus>;
  createGroup(args: {
    title: string;
    description?: string | undefined;
  }): Promise<ITgCreatedGroup>;
  sendMedia(input: ITgSendMediaInput): Promise<IBridgeSendResult>;
  downloadMedia(args: {
    chat: string;
    id: string;
  }): Promise<ITgDownloadedMedia>;
};

/** Alias kept for callers that name the DO stub type. */
export type ITgBridgeStub = ITgBridgeRpc;
