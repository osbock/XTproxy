import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { discover, type FoundLaser } from "./laser/discovery.ts";
import { LaserSession } from "./laser/session.ts";
import { describeEvent, readStatus } from "./laser/status.ts";

const USAGE = `Read-only: these commands never load a job, move the head or fire the laser.

  npm run laser -- find   [ip]                    List lasers on this network
  npm run laser -- status [ip] [--record file]    Show one laser's state
  npm run laser -- watch  [ip] [--record file]    Show changes until Control-C

--record saves every message to a file. It includes the laser's serial number.`;

const HELP = `No lasers answered. Check that:
  - the laser is on, awake, and on the same network as this Mac
  - System Settings > Privacy & Security > Local Network allows the app you are running this from
  - or give its address: npm run laser -- status 192.168.1.50`;

const describe = (l: FoundLaser) => `${l.name}  ${l.ip}  model ${l.model}  firmware ${l.firmware}  serial ${l.serial}`;

async function pick(): Promise<string> {
  const lasers = await discover();
  if (!lasers.length) throw new Error(HELP);
  if (lasers.length > 1) throw new Error(`Found several lasers; give the address of one:\n${lasers.map((l) => `  ${describe(l)}`).join("\n")}`);
  return lasers[0]!.ip;
}

async function main(): Promise<void> {
  const { positionals: [command, address], values } = parseArgs({
    allowPositionals: true, options: { record: { type: "string" } },
  });
  if (command === "find") {
    const lasers = await discover(address ? { ip: address } : {});
    console.log(lasers.length ? lasers.map(describe).join("\n") : HELP);
    if (!lasers.length) process.exitCode = 1;
    return;
  }
  if (command !== "status" && command !== "watch") {
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }

  const record = values.record;
  if (record) mkdirSync(dirname(record), { recursive: true });
  const session = await LaserSession.connect(address ?? await pick(), {
    onTraffic: (direction, message) => {
      if (record) appendFileSync(record, JSON.stringify({ at: new Date().toISOString(), direction, message }) + "\n");
    },
  });
  const time = () => new Date().toLocaleTimeString();
  const closed = new Promise<Error | null>((resolve) => session.once("closed", resolve));
  if (command === "watch") session.on("event", (e) => {
    const text = describeEvent(e);
    if (text) console.log(`${time()}  ${text}`);
  });
  try {
    const s = await readStatus(session);
    console.log(`Name:      ${s.name}\nModel:     ${s.model}${s.watts.length ? ` (${s.watts.join(" W + ")} W)` : ""}\nSerial:    ${s.serial}
Firmware:  ${s.firmware}\nState:     ${s.state}\nAlarm:     ${s.alarm === undefined ? "not reported by this model" : s.alarm === null ? "none" : JSON.stringify(s.alarm)}`);
    if (command === "watch") {
      console.log("\nWatching for changes. Press Control-C to stop.");
      process.once("SIGINT", () => session.close());
      const error = await closed;
      if (error) throw error;
    }
  } finally {
    session.close();
  }
}

main().catch((e: Error) => {
  console.error(e.message);
  process.exitCode = 1;
});
