/** Finds lasers on V2 firmware. See docs/PROTOCOL.md section 2. */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { createSocket, type Socket } from "node:dgram";
import { networkInterfaces } from "node:os";

export interface FoundLaser {
  ip: string;
  name: string;
  /** "GS006" is the F2. */
  model: string;
  serial: string;
  firmware: string;
}

export interface Target { address: string; port: number; ttl?: number }

// Fixed values that every copy of xTool Studio ships with; not secrets of any one laser.
export const REQUEST_KEY = "makeblockmakeblockmakeblock-2025";
export const REPLY_KEY = "makeblocsdbfjssjkkejqbcsdjfbqlla";

const MULTICAST: Target[] = [
  { address: "224.0.0.251", port: 5353, ttl: 1 },
  { address: "224.0.0.252", port: 5354, ttl: 1 },
  { address: "239.0.1.251", port: 25353, ttl: 4 },
  { address: "239.0.1.252", port: 25354, ttl: 4 },
];
const UNICAST_PORTS = [25353, 25454];
/** Wi-Fi drops multicast easily, so ask more than once. */
const SEND_AT_MS = [0, 300, 1000];

export function seal(message: unknown, key: string): Buffer {
  const iv = randomBytes(16);
  const cipher = createCipheriv("aes-256-cbc", key, iv);
  return Buffer.concat([iv, cipher.update(JSON.stringify(message)), cipher.final()]);
}

export function unseal(data: Uint8Array, key: string): unknown {
  const decipher = createDecipheriv("aes-256-cbc", key, data.subarray(0, 16));
  return JSON.parse(Buffer.concat([decipher.update(data.subarray(16)), decipher.final()]).toString());
}

function parseReply(data: Uint8Array, requestId: number, from: string): FoundLaser | null {
  try {
    const message = unseal(data, REPLY_KEY) as { type?: string; method?: string; data?: Record<string, unknown> };
    const d = message.data;
    if (message.type !== "deviceFind" || message.method !== "response" || d?.requestId !== requestId) return null;
    const text = (v: unknown) => (typeof v === "string" ? v : "");
    return {
      // The sender's address is the one known to be reachable.
      ip: from, name: text(d.deviceName) || "xTool laser",
      model: text(d.deviceCode), serial: text(d.deviceSn), firmware: text(d.firmwareVersion),
    };
  } catch {
    return null; // Other traffic shares these ports.
  }
}

export interface DiscoverOptions {
  timeoutMs?: number;
  /** Ask one address instead of the whole network. */
  ip?: string;
  /** For tests. */
  targets?: Target[];
}

export async function discover(options: DiscoverOptions = {}): Promise<FoundLaser[]> {
  const { timeoutMs = 4000, ip } = options;
  const targets: Target[] = options.targets ?? (ip ? UNICAST_PORTS.map((port) => ({ address: ip, port })) : MULTICAST);
  const groups = targets.filter((t) => t.ttl !== undefined);
  const requestId = randomBytes(4).readUInt32BE(0);
  const request = seal({
    type: "deviceFind", method: "request",
    data: { version: "1.0", clientType: "atomnClient", requestId, key: REPLY_KEY },
  }, REQUEST_KEY);

  const found = new Map<string, FoundLaser>();
  const sockets: Socket[] = [];
  const timers: NodeJS.Timeout[] = [];
  let finish = () => {};
  const finished = new Promise<void>((resolve) => { finish = resolve; });

  const open = (port: number): Promise<Socket | null> => new Promise((resolve) => {
    const socket = createSocket({ type: "udp4", reuseAddr: port !== 0 });
    sockets.push(socket);
    socket.on("message", (data, from) => {
      const laser = parseReply(data, requestId, from.address);
      if (!laser) return;
      found.set(laser.serial || laser.ip, laser);
      if (ip) finish();
    });
    socket.on("error", () => resolve(null));
    socket.bind(port, () => resolve(socket));
  });

  try {
    // Ask on every network this Mac is on: a laser on USB appears as its own network.
    const addresses = Object.values(networkInterfaces()).flat()
      .filter((a) => a?.family === "IPv4" && !a.internal).map((a) => a!.address);
    const senders: Socket[] = [];
    let sendError: Error | null = null;
    for (const address of groups.length ? addresses : [null]) {
      const socket = await open(0);
      if (!socket) continue;
      try {
        if (address) socket.setMulticastInterface(address);
        senders.push(socket);
      } catch (e) { sendError = e as Error; }
    }
    // Some lasers answer to the group instead of to us.
    await Promise.all(groups.map(async (group) => {
      const socket = await open(group.port);
      for (const address of addresses) {
        try { socket?.addMembership(group.address, address); } catch { /* network without multicast */ }
      }
    }));

    let sent = 0;
    const send = async () => {
      for (const target of targets) {
        for (const socket of senders) {
          if (target.ttl !== undefined) socket.setMulticastTTL(target.ttl);
          // Wait for each send: the TTL applies to the whole socket.
          await new Promise<void>((resolve) => socket.send(request, target.port, target.address, (e) => {
            if (e) sendError = e; else sent++;
            resolve();
          }));
        }
      }
    };
    const rounds = SEND_AT_MS.filter((ms) => ms < timeoutMs).map((ms) =>
      new Promise<void>((resolve) => { timers.push(setTimeout(() => void send().catch((e) => { sendError = e; }).then(resolve), ms)); }));
    timers.push(setTimeout(finish, timeoutMs));
    // Fail at once if nothing can be sent, rather than reporting "no lasers".
    void Promise.all(rounds).then(() => { if (!sent) finish(); });
    await finished;
    if (!sent) throw new Error(`Couldn't search the network: ${(sendError as Error | null)?.message ?? "no network connection"}`);
    return [...found.values()];
  } finally {
    timers.forEach(clearTimeout);
    for (const socket of sockets) try { socket.close(); } catch { /* never opened */ }
  }
}
