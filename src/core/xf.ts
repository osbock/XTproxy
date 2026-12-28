/** Reads an xTool `.xf` job file. See docs/PROTOCOL.md section 5. */
import { parseGcode, type Toolpath } from "./gcode.ts";
import { readTar } from "./tar.ts";

export interface Layer {
  type: string;
  laser: string;
  powerPercent: number | null;
  speedMmPerSec: number | null;
  passes: number | null;
  density: number | null;
}

/** Deliberately excludes the serial number, IP and MAC found in the file. */
export interface JobInfo {
  createdAt: string | null;
  mode: string | null;
  laser: string | null;
  materialId: number | null;
  model: string | null;
  firmware: string | null;
  laserWatts: number[];
  layers: Layer[];
}

export interface Job {
  info: JobInfo;
  preview: Uint8Array | null;
  motion: Toolpath;
  motionSource: string;
  /** Framing path: what the laser traces to show placement. */
  border: Toolpath | null;
}

type Dict = Record<string, unknown>;
const dict = (v: unknown): Dict => (v && typeof v === "object" && !Array.isArray(v) ? (v as Dict) : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

function readInfo(json: string): JobInfo {
  const d = dict(JSON.parse(json));
  const device = dict(d.deviceInfo);
  const watts = Array.isArray(device.power) ? device.power : [device.power];
  return {
    createdAt: str(d.create_time),
    mode: str(d.mode),
    laser: str(d.light),
    materialId: num(d.material),
    model: str(device.machineType),
    firmware: str(device.version),
    laserWatts: watts.filter((w): w is number => typeof w === "number"),
    layers: list(d.processingParams).map(dict).filter((p) => p.processIgnore !== true).map((p) => ({
      type: str(p.processingType) ?? "unknown",
      laser: str(p.processingLightSource) ?? "unknown",
      powerPercent: num(p.power),
      speedMmPerSec: num(p.speed),
      passes: num(p.repeat),
      density: num(p.density),
    })),
  };
}

export function readXf(data: Uint8Array): Job {
  const files = readTar(data);
  const decode = (name: string): string | null => {
    const f = files.get(name);
    return f ? new TextDecoder().decode(f) : null;
  };
  const motion = decode("motion.gcode");
  const description = decode("description.json");
  if (motion === null) throw new Error("Not an .xf job: motion.gcode is missing");
  if (description === null) throw new Error("Not an .xf job: description.json is missing");
  const border = decode("border.gcode");
  return {
    info: readInfo(description),
    preview: files.get("preview.jpg") ?? null,
    motion: parseGcode(motion),
    motionSource: motion,
    border: border === null ? null : parseGcode(border),
  };
}
