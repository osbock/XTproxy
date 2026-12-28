import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { discover } from "../src/laser/discovery.ts";
import { crc16, encodeFrame, FrameReader } from "../src/laser/frame.ts";
import { LaserSession, type SessionOptions } from "../src/laser/session.ts";
import { describeEvent, readStatus } from "../src/laser/status.ts";
import { SimulatedF2, SIM_SERIAL, type SimOptions } from "../src/sim/f2.ts";

async function sim(t: TestContext, options: SimOptions = {}): Promise<SimulatedF2> {
  const s = await SimulatedF2.start(options);
  t.after(() => s.stop());
  return s;
}
async function connect(t: TestContext, s: SimulatedF2, options: SessionOptions = {}): Promise<LaserSession> {
  const session = await LaserSession.connect("127.0.0.1", { port: s.wsPort, ...options });
  t.after(() => session.close());
  return session;
}

test("frames: known checksum, split, joined, noisy and damaged input", () => {
  assert.equal(crc16(Buffer.from("123456789")), 0xbb3d);
  const a = encodeFrame(Buffer.from("one")), b = encodeFrame(Buffer.from("two"));
  const read = (r: FrameReader, d: Buffer) => r.push(d).map((f) => f.payload.toString());
  const bytewise = new FrameReader();
  assert.deepEqual([...Buffer.concat([a, b])].flatMap((x) => read(bytewise, Buffer.from([x]))), ["one", "two"]);
  assert.deepEqual(read(new FrameReader(), Buffer.concat([Buffer.from([0xba, 0xbe, 1, 2]), a, b])), ["one", "two"]);
  const damaged = Buffer.from(a);
  damaged[11]! ^= 1;
  assert.deepEqual(read(new FrameReader(), Buffer.concat([damaged, b])), ["two"]);
});

test("finds a laser by address", async (t) => {
  const s = await sim(t);
  const [laser, ...rest] = await discover({ ip: "127.0.0.1", targets: [{ address: "127.0.0.1", port: s.udpPorts[0]! }] });
  assert.deepEqual(rest, []);
  assert.deepEqual(laser, { ip: "127.0.0.1", name: "Simulated_F2", model: "GS006", serial: SIM_SERIAL, firmware: "40.56.020.00.ht6" });
});

test("finds a laser by searching the network, once despite repeats", async (t) => {
  const group = "239.0.1.251";
  const s = await sim(t, { group });
  // TTL 0 keeps the packets on this computer.
  const lasers = await discover({ timeoutMs: 1300, targets: [{ address: group, port: s.udpPorts[0]!, ttl: 0 }] });
  assert.deepEqual(lasers.map((l) => l.serial), [SIM_SERIAL]);
});

test("reports an empty network", async () => {
  assert.deepEqual(await discover({ timeoutMs: 200, targets: [{ address: "127.0.0.1", port: 9 }] }), []);
});

test("reads status using only read-only requests", async (t) => {
  const s = await sim(t);
  const status = await readStatus(await connect(t, s));
  assert.deepEqual(status, {
    name: "Simulated_F2", model: "GS006", serial: SIM_SERIAL, firmware: "40.56.020.00.ht6",
    watts: [5, 15], mode: "P_IDLE", state: "Idle", alarm: null,
  });
  assert.deepEqual(s.violations, []);
  assert.ok(s.requests.every((r) => r.startsWith("GET ")));
});

test("refuses to send anything that isn't on the read-only list", async (t) => {
  const s = await sim(t);
  const session = await connect(t, s);
  for (const url of ["/v1/processing/state", "/v1/processing/upload/config", "/v1/filetransfer/upload", "/v1/cnc/cmd"])
    await assert.rejects(session.get(url as never), /not a read-only request/);
  await session.get("/v1/device/alarms");
  assert.deepEqual(s.requests, ["GET /v1/user/parity", "GET /v1/device/alarms"]);
});

test("copes with split and noisy traffic", async (t) => {
  const s = await sim(t, { splitBytes: 7 });
  assert.equal((await readStatus(await connect(t, s))).state, "Idle");
});

test("still gives status from a model without an alarm report", async (t) => {
  const status = await readStatus(await connect(t, await sim(t, { unsupported: ["/v1/device/alarms"] })));
  assert.equal(status.state, "Idle");
  assert.equal(status.alarm, undefined);
});

test("follows a job", async (t) => {
  const s = await sim(t);
  const session = await connect(t, s);
  const seen: (string | null)[] = [];
  const done = new Promise<void>((resolve) => session.on("event", (e) => {
    seen.push(describeEvent(e));
    if (seen.at(-1) === "Idle") resolve();
  }));
  await s.playJob();
  await done;
  assert.deepEqual(seen, ["Job loaded, waiting for the button", "Button pressed", "Running a job", "Job ended after 48 s", "Job finished", "Idle"]);
});

test("stays connected by pinging, and notices a laser that goes quiet", async (t) => {
  const s = await sim(t);
  const session = await connect(t, s, { pingEveryMs: 20, pingTimeoutMs: 150 });
  const closed = new Promise<Error | null>((resolve) => session.once("closed", resolve));
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(s.requests.filter((r) => r === "GET /v1/user/ping").length >= 3);
  s.silent = true;
  assert.match((await closed)!.message, /stopped responding/);
  await assert.rejects(session.get("/v1/device/alarms"), /Not connected/);
});

test("explains why a connection failed", async (t) => {
  await assert.rejects(connect(t, await sim(t, { helloCode: 406 })), /requires pairing/);
  await assert.rejects(connect(t, await sim(t, { helloCode: 409 })), /Close xTool Studio/);
  const quiet = await sim(t);
  quiet.silent = true;
  await assert.rejects(connect(t, quiet, { timeoutMs: 200 }), /didn't answer/);
  const gone = await SimulatedF2.start();
  await gone.stop();
  await assert.rejects(LaserSession.connect("127.0.0.1", { port: gone.wsPort }), /Couldn't connect to 127\.0\.0\.1/);
});

test("fails pending requests when the laser disappears", async (t) => {
  const s = await SimulatedF2.start();
  const session = await connect(t, s);
  s.silent = true;
  const pending = assert.rejects(session.get("/v1/device/alarms"), /closed the connection/);
  await s.stop();
  await pending;
});
