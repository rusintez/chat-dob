/**
 * Stand-in for `ws` on workerd. Baileys uses a small slice of it: construct
 * with { origin, headers }, EventEmitter methods, send, close, readyState.
 *
 * Workers cannot set Origin on `new WebSocket`, but `fetch()` with an Upgrade
 * header can. WhatsApp's server checks the Origin header.
 */
import { EventEmitter } from "node:events";

type IWebSocketOptions = {
  origin?: string | undefined;
  headers?: Record<string, string | number | undefined> | undefined;
};

type IEvent = { readonly data?: unknown; readonly code?: unknown };

type IWorkerdSocket = {
  binaryType?: string;
  accept(): void;
  send(data: string | ArrayBuffer | ArrayBufferView): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: string, listener: (event: IEvent) => void): void;
};

// workerd augments an Upgrade response with `webSocket`.
type IUpgradeResponse = Response & {
  readonly webSocket?: IWorkerdSocket | null;
};

let lastFrameAt = 0;

/** Timestamp of the most recent inbound WebSocket message, for the DO watchdog. */
export const getLastFrameAt = (): number => {
  return lastFrameAt;
};

export default class WebSocket extends EventEmitter {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;

  readyState = WebSocket.CONNECTING;
  private socket: IWorkerdSocket | null = null;
  private closeEmitted = false;
  private pending: Promise<void> = Promise.resolve();

  constructor(url: string | URL, options: IWebSocketOptions = {}) {
    super();
    const headers: Record<string, string> = { Upgrade: "websocket" };
    for (const [key, value] of Object.entries(options.headers ?? {})) {
      if (value !== undefined) headers[key] = String(value);
    }
    if (options.origin) headers.Origin = options.origin;

    const httpUrl = String(url)
      .replace(/^wss:/, "https:")
      .replace(/^ws:/, "http:");
    fetch(httpUrl, { headers })
      .then((response) => this.openFrom(response))
      .catch((error: unknown) => this.fail(error));
  }

  private openFrom(response: Response): void {
    if (this.closeEmitted) return;
    const socket = (response as IUpgradeResponse).webSocket;
    if (!socket) {
      this.fail(new Error(`websocket upgrade refused (${response.status})`));
      return;
    }
    // workerd defaults to Blob for binary frames; Baileys expects Buffer
    // synchronously in its message handler.
    try {
      socket.binaryType = "arraybuffer";
    } catch {
      // older workerd lacks binaryType; onMessage falls back to Blob conversion
    }
    socket.accept();
    this.socket = socket;
    socket.addEventListener("message", (event) => this.onMessage(event));
    socket.addEventListener("close", (event) => {
      const code = typeof event.code === "number" ? event.code : 1000;
      this.finishClose(code);
    });
    socket.addEventListener("error", () => {
      this.emit("error", new Error("websocket error"));
    });
    this.readyState = WebSocket.OPEN;
    this.emit("open");
  }

  private onMessage(event: IEvent): void {
    lastFrameAt = Date.now();
    const data = event.data;
    if (typeof data === "string") {
      this.emit("message", Buffer.from(data), false);
      return;
    }
    if (data instanceof ArrayBuffer) {
      this.emit("message", Buffer.from(data), true);
      return;
    }
    if (data instanceof Uint8Array) {
      this.emit("message", Buffer.from(data), true);
      return;
    }
    if (typeof Blob !== "undefined" && data instanceof Blob) {
      this.pending = this.pending
        .then(async () => {
          const buffer = await data.arrayBuffer();
          this.emit("message", Buffer.from(buffer), true);
        })
        .catch(() => {});
    }
  }

  private fail(error: unknown): void {
    if (this.closeEmitted) return;
    this.emit(
      "error",
      error instanceof Error ? error : new Error(String(error)),
    );
    this.finishClose(WebSocket.CLOSED);
  }

  private finishClose(code: number): void {
    if (this.closeEmitted) return;
    this.closeEmitted = true;
    this.readyState = WebSocket.CLOSED;
    this.emit("close", code, Buffer.alloc(0));
  }

  private toPayload(
    data: string | ArrayBuffer | ArrayBufferView,
  ): string | ArrayBuffer {
    if (typeof data === "string" || data instanceof ArrayBuffer) return data;
    const copy = new ArrayBuffer(data.byteLength);
    new Uint8Array(copy).set(
      new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
    );
    return copy;
  }

  send(
    data: string | ArrayBuffer | ArrayBufferView,
    callback?: (error?: Error) => void,
  ): void {
    try {
      const payload = this.toPayload(data);
      this.socket?.send(payload);
      callback?.();
    } catch (error) {
      callback?.(error instanceof Error ? error : new Error(String(error)));
    }
  }

  close(): void {
    if (this.closeEmitted) return;
    this.readyState = WebSocket.CLOSING;
    try {
      this.socket?.close(1000);
    } catch {
      // the close event below is what Baileys waits on
    }
    // local workerd does not always deliver the peer close after pairing's 515
    this.finishClose(1000);
  }

  terminate(): void {
    this.close();
  }
}
