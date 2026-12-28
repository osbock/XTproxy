/**
 * A read-only connection to a laser on V2 firmware. See docs/PROTOCOL.md section 3.
 *
 * Only the GET requests listed in READS can be sent. Nothing here can load a
 * job, move the head or fire the laser.
 */
import { EventEmitter } from "node:events";
import WebSocket from "ws";
import { encodeFrame, FRAME_JSON, FrameReader } from "./frame.ts";

const HELLO = "/v1/user/parity";
const PING = "/v1/user/ping";
export const READS = [
  "/v1/device/machineInfo",
  "/v1/device/runtime-infos",
  "/v1/device/alarms",
] as const;
export type ReadUrl = (typeof READS)[number];
const ALLOWED: ReadonlySet<string> = new Set([HELLO, PING, ...READS]);

const PING_ID = 65510;
const LAST_ID = 65500;

/** Something the laser reported without being asked. */
export interface LaserEvent { url: string; module: string; type: string; info: unknown }

export class LaserError extends Error {
  readonly code: number;
  constructor(message: string, code: number) { super(message); this.code = code; }
}

export interface SessionOptions {
  port?: number;
  timeoutMs?: number;
  pingEveryMs?: number;
  pingTimeoutMs?: number;
  /** Sees every message, for recording what a real laser says. */
  onTraffic?: (direction: "sent" | "received", message: unknown) => void;
}

interface Waiting { resolve(data: unknown): void; reject(e: Error): void; timer: NodeJS.Timeout }

export class LaserSession extends EventEmitter<{ event: [LaserEvent]; closed: [Error | null] }> {
  private readonly socket: WebSocket;
  private readonly options: Required<SessionOptions>;
  private readonly reader = new FrameReader();
  private readonly waiting = new Map<number, Waiting>();
  private nextId = 1;
  private pingTimer: NodeJS.Timeout | undefined;
  private ended = false;

  static async connect(host: string, options: SessionOptions = {}): Promise<LaserSession> {
    const session = new LaserSession(host, options);
    try {
      await session.opened(host);
      await session.hello();
    } catch (e) {
      session.end(null);
      throw e;
    }
    session.schedulePing();
    return session;
  }

  private constructor(host: string, options: SessionOptions) {
    super();
    this.options = { port: 28900, timeoutMs: 5000, pingEveryMs: 3000, pingTimeoutMs: 11000, onTraffic: () => {}, ...options };
    this.socket = new WebSocket(`wss://${host}:${this.options.port}/websocket?id=${Date.now()}&function=instruction`, {
      // Lasers use self-signed certificates, so there is no authority to check against.
      rejectUnauthorized: false,
      handshakeTimeout: this.options.timeoutMs,
      perMessageDeflate: false,
    });
    this.socket.on("message", (data) => this.receive(Buffer.isBuffer(data) ? data : Buffer.concat(data as Buffer[])));
    this.socket.on("close", () => this.end(new Error("The laser closed the connection")));
    this.socket.on("error", (e) => this.end(e));
  }

  /** Reads one of the allowed addresses. */
  get(url: ReadUrl): Promise<unknown> { return this.request(url, {}); }

  close(): void { this.end(null); }

  private opened(host: string): Promise<void> {
    return new Promise((resolve, reject) => {
      this.socket.once("open", resolve);
      this.once("closed", (e) => reject(new Error(`Couldn't connect to ${host}: ${e?.message ?? "closed"}`)));
    });
  }

  private async hello(): Promise<void> {
    try {
      // The same guest greeting xTool Studio 1.6.6 sends.
      await this.request(HELLO, {
        userID: "mk-guest", userKey: "bWFrZWJsb2NrLXh0b29s",
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      });
    } catch (e) {
      if (!(e instanceof LaserError)) throw e;
      if (e.code === 406) throw new LaserError("This laser's firmware requires pairing, which XTproxy doesn't support yet", 406);
      if (e.code === 409 || e.code === 503) throw new LaserError("The laser is busy with another program. Close xTool Studio and try again", e.code);
      throw e;
    }
  }

  private request(url: string, data: object, id = this.takeId(), timeoutMs = this.options.timeoutMs): Promise<unknown> {
    if (!ALLOWED.has(url)) return Promise.reject(new Error(`Refused: ${url} is not a read-only request`));
    if (this.ended) return Promise.reject(new Error("Not connected to the laser"));
    const message = { type: "request", method: "GET", url, params: {}, data, timestamp: Date.now(), transactionId: id };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(new Error(`The laser didn't answer ${url}`));
      }, timeoutMs);
      this.waiting.set(id, { resolve, reject, timer });
      this.options.onTraffic("sent", message);
      this.socket.send(encodeFrame(Buffer.from(JSON.stringify(message))));
    });
  }

  private takeId(): number {
    const id = this.nextId;
    this.nextId = id >= LAST_ID ? 1 : id + 1;
    return id;
  }

  private receive(chunk: Buffer): void {
    for (const { type, payload } of this.reader.push(chunk)) {
      if (type !== FRAME_JSON) continue;
      let message: Record<string, any>;
      try { message = JSON.parse(payload.toString()); } catch { continue; }
      if (!message || typeof message !== "object") continue;
      this.options.onTraffic("received", message);
      const id = message.transactionId ?? message.data?.transactionId;
      if (message.type === "response" && typeof id === "number") {
        const waiting = this.waiting.get(id);
        if (!waiting) continue;
        this.waiting.delete(id);
        clearTimeout(waiting.timer);
        const code = Number(message.code ?? 0);
        if (code === 0) waiting.resolve(message.data);
        else waiting.reject(new LaserError(`The laser answered with error ${code}${message.msg ? `: ${message.msg}` : ""}`, code));
      } else if (message.data && typeof message.data === "object") {
        const { module = "", type: kind = "", info } = message.data;
        this.emit("event", { url: String(message.url ?? ""), module: String(module), type: String(kind), info });
      }
    }
  }

  private schedulePing(): void {
    if (this.ended) return;
    this.pingTimer = setTimeout(() => {
      this.request(PING, {}, PING_ID, this.options.pingTimeoutMs).then(
        () => this.schedulePing(),
        () => this.end(new Error("The laser stopped responding")));
    }, this.options.pingEveryMs);
  }

  private end(error: Error | null): void {
    if (this.ended) return;
    this.ended = true;
    clearTimeout(this.pingTimer);
    for (const { reject, timer } of this.waiting.values()) {
      clearTimeout(timer);
      reject(error ?? new Error("Disconnected from the laser"));
    }
    this.waiting.clear();
    const socket = this.socket;
    if (socket.readyState === WebSocket.OPEN) {
      socket.close();
      setTimeout(() => socket.terminate(), 1000).unref();
    } else socket.terminate();
    this.emit("closed", error);
  }
}
