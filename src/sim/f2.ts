/**
 * A pretend F2 for testing. Message shapes come from Studio's logs of a real
 * F2 (firmware 40.56.020.00.ht6) where they show them. The raw layout of the
 * machineInfo reply is inferred from Studio's code; see docs/PROTOCOL.md.
 *
 * Anything but the known read-only requests is refused and recorded.
 */
import { execFileSync } from "node:child_process";
import { createSocket, type Socket } from "node:dgram";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocketServer, type WebSocket } from "ws";
import { REPLY_KEY, REQUEST_KEY, seal, unseal } from "../laser/discovery.ts";
import { encodeFrame, FRAME_JSON, FrameReader } from "../laser/frame.ts";

export const SIM_SERIAL = "SIM0000000000001";
const FIRMWARE = "40.56.020.00.ht6";

export interface SimOptions {
  /** 0 picks a free port. */
  wsPort?: number;
  udpPorts?: number[];
  host?: string;
  /** Join this group too, to test network-wide search. */
  group?: string;
  /** Code to answer the greeting with: 0 accepts, 406 wants pairing, 409 busy. */
  helloCode?: number;
  /** Requests to refuse, as other models do. */
  unsupported?: string[];
  /** Cut every message into pieces of this many bytes, with noise in front. */
  splitBytes?: number;
}

interface Request { method?: string; url?: string; data?: Record<string, unknown>; transactionId?: number }

export class SimulatedF2 {
  readonly violations: string[] = [];
  readonly requests: string[] = [];
  mode = "P_IDLE";
  /** Stop answering, as if the Wi-Fi dropped. */
  silent = false;
  wsPort = 0;
  udpPorts: number[] = [];
  private readonly options: SimOptions;
  private readonly udp: Socket[] = [];
  private readonly clients = new Set<WebSocket>();
  private server!: Server;

  private constructor(options: SimOptions) { this.options = options; }

  static async start(options: SimOptions = {}): Promise<SimulatedF2> {
    const sim = new SimulatedF2(options);
    await sim.listen();
    return sim;
  }

  async stop(): Promise<void> {
    for (const s of this.udp) s.close();
    for (const c of this.clients) c.terminate();
    await new Promise((resolve) => this.server.close(resolve));
  }

  /** Reports something unprompted to every connected program. */
  push(url: string, module: string, type: string, info: unknown): void {
    for (const c of this.clients) this.send(c, { url, data: { module, type, info }, timestamp: Date.now() });
  }

  setMode(mode: string, extra: object = {}): void {
    this.mode = mode;
    this.push("/work/mode", "STATUS_CONTROLLER", "MODE_CHANGE", { mode, taskId: "", timeUse: 0, ...extra });
  }

  /** The events a real F2 sent during a job, in order. */
  async playJob(stepMs = 0): Promise<void> {
    const pause = () => new Promise((r) => setTimeout(r, stepMs));
    this.setMode("P_WORK"); await pause();
    this.push("/button", "BUTTON", "PRESS_DOWN", "3");
    this.setMode("P_WORKING"); await pause();
    this.push("/work/result", "WORK_RESULT", "WORK_FINISHED", { timeUse: 48 });
    this.setMode("P_WORK_DONE", { timeUse: 48 }); await pause();
    this.setMode("P_IDLE");
  }

  private async listen(): Promise<void> {
    const host = this.options.host ?? "127.0.0.1";
    this.server = createServer(makeCertificate());
    const sockets = new WebSocketServer({ server: this.server, path: "/websocket" });
    sockets.on("connection", (socket, request) => {
      const channel = new URL(request.url ?? "", "https://sim").searchParams.get("function");
      if (channel !== "instruction") this.violations.push(`opened channel ${channel}`);
      this.accept(socket);
    });
    await new Promise<void>((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(this.options.wsPort ?? 0, host, resolve);
    });
    this.wsPort = (this.server.address() as AddressInfo).port;

    for (const port of this.options.udpPorts ?? [0]) {
      const udp = createSocket({ type: "udp4", reuseAddr: true });
      this.udp.push(udp);
      udp.on("message", (data, from) => this.answerSearch(udp, data, from.port, from.address));
      await new Promise<void>((resolve, reject) => {
        udp.once("error", reject);
        udp.bind(port, this.options.group ? undefined : host, resolve);
      });
      if (this.options.group) udp.addMembership(this.options.group);
      this.udpPorts.push(udp.address().port);
    }
  }

  private answerSearch(udp: Socket, data: Buffer, port: number, address: string): void {
    let request: { type?: string; method?: string; data?: { requestId?: number } };
    try { request = unseal(data, REQUEST_KEY) as typeof request; } catch { return; }
    if (request.type !== "deviceFind" || request.method !== "request") return;
    udp.send(Buffer.from("noise"), port, address);
    udp.send(seal({
      type: "deviceFind", method: "response",
      data: {
        deviceCode: "GS006", deviceId: "", deviceIp: address, deviceName: "Simulated_F2", deviceSn: SIM_SERIAL,
        firmwareVersion: FIRMWARE, key: "", netType: "wlan", platformVersion: "1.5",
        requestId: request.data?.requestId, version: "1.1",
      },
    }, REPLY_KEY), port, address);
  }

  private accept(socket: WebSocket): void {
    this.clients.add(socket);
    const reader = new FrameReader();
    let greeted = false;
    socket.on("close", () => this.clients.delete(socket));
    socket.on("message", (data) => {
      for (const { type, payload } of reader.push(data as Buffer)) {
        if (type !== FRAME_JSON) { this.violations.push(`sent frame type ${type}`); continue; }
        const request = JSON.parse(payload.toString()) as Request;
        const { method, url = "", transactionId } = request;
        this.requests.push(`${method} ${url}`);
        if (this.silent) continue;
        const reply = (code: number, body: unknown, msg = "ok") =>
          this.send(socket, { type: "response", code, msg, transactionId, data: body });

        if (url === "/v1/user/parity") {
          const code = request.data?.userKey === "bWFrZWJsb2NrLXh0b29s" ? this.options.helloCode ?? 0 : 1;
          greeted = code === 0;
          reply(code, {});
        } else if (!greeted) {
          this.violations.push(`${method} ${url} before greeting`);
        } else if (this.options.unsupported?.includes(url)) {
          reply(404, {}, "not found");
        } else if (method === "GET" && url in this.answers) {
          reply(0, this.answers[url]!());
        } else {
          this.violations.push(`${method} ${url}`);
          reply(404, {}, "not found");
        }
      }
    });
  }

  private readonly answers: Record<string, () => unknown> = {
    "/v1/user/ping": () => ({}),
    "/v1/device/machineInfo": () => ({
      deviceName: "Simulated_F2", sn: SIM_SERIAL, mac: "02:00:00:00:00:01", machineType: "GS006", machineSubType: "",
      laserPower: [5, 15], laserType: ["RED", "BLUE"], sku: "",
      firmware: { package_version: FIRMWARE, master_rk3562_laserservice: "40.56.020.2038.01.B06" },
    }),
    "/v1/device/runtime-infos": () => ({ curMode: { mode: this.mode, subMode: "", desc: "normal", taskId: "" } }),
    "/v1/device/alarms": () => ({ alarm: null, desc: "Warnings that exist while the system is running" }),
  };

  private send(socket: WebSocket, message: unknown): void {
    const frame = encodeFrame(Buffer.from(JSON.stringify(message)));
    const size = this.options.splitBytes;
    if (!size) { socket.send(frame); return; }
    const noisy = Buffer.concat([Buffer.from([0xba, 0xbe, 0x00, 0xff, 0xba]), frame]);
    for (let i = 0; i < noisy.length; i += size) socket.send(noisy.subarray(i, i + size));
  }
}

/** Made fresh each time, so no private key is kept in the project. */
function makeCertificate(): { key: Buffer; cert: Buffer } {
  const dir = mkdtempSync(join(tmpdir(), "xtproxy-cert-"));
  try {
    const key = join(dir, "key.pem"), cert = join(dir, "cert.pem");
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2",
      "-subj", "/CN=simulated-f2", "-keyout", key, "-out", cert], { stdio: "ignore" });
    return { key: readFileSync(key), cert: readFileSync(cert) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
