import { LaserError, type LaserEvent, type LaserSession } from "./session.ts";

export interface LaserStatus {
  name: string;
  model: string;
  serial: string;
  firmware: string;
  watts: number[];
  mode: string;
  /** Plain-English version of `mode`. */
  state: string;
  /** Raw alarm data, null when there is none, undefined if this model has no such report. */
  alarm: unknown;
}

const STATES: Record<string, string> = {
  P_BOOT: "Starting up", P_SLEEP: "Asleep", P_IDLE: "Idle", P_READY: "Ready",
  P_WORK: "Job loaded, waiting for the button", P_ONLINE_READY_WORK: "Job loaded, waiting for the button",
  P_OFFLINE_READY_WORK: "Job loaded, waiting for the button", P_WORKING: "Running a job",
  P_WORK_DONE: "Job finished", P_FINISH: "Job finished", P_MEASURE: "Measuring",
  P_UPGRADE: "Updating firmware", P_ERROR: "Error", P_EMERGENCY_STOP: "Emergency stop pressed",
};
export const describeMode = (mode: string) => STATES[mode] ?? (mode ? `Unknown (${mode})` : "Unknown");

type Dict = Record<string, unknown>;
const dict = (v: unknown): Dict => (v && typeof v === "object" ? (v as Dict) : {});
const text = (...values: unknown[]) => values.find((v): v is string => typeof v === "string" && v !== "") ?? "";

export async function readStatus(session: LaserSession): Promise<LaserStatus> {
  const [machine, runtime, alarm] = await Promise.all([
    session.get("/v1/device/machineInfo"), session.get("/v1/device/runtime-infos"),
    session.get("/v1/device/alarms").then((a) => dict(a).alarm ?? null, (e) => {
      if (e instanceof LaserError) return undefined;
      throw e;
    }),
  ]);
  const m = dict(machine), firmware = dict(m.firmware);
  const mode = text(dict(dict(runtime).curMode).mode);
  const power = m.laserPower ?? m.power;
  return {
    name: text(m.deviceName), model: text(m.machineType, m.deviceCode), serial: text(m.sn),
    firmware: text(firmware.package_version, firmware.master_h3_laserservice),
    watts: (Array.isArray(power) ? power : [power]).filter((w): w is number => typeof w === "number"),
    mode, state: describeMode(mode), alarm,
  };
}

/** Turns the events worth showing into a sentence; others give null. */
export function describeEvent({ module, type, info }: LaserEvent): string | null {
  if (module === "STATUS_CONTROLLER" && type === "MODE_CHANGE") return describeMode(text(dict(info).mode));
  if (module === "WORK_RESULT" && type === "WORK_FINISHED") {
    const { timeUse, result } = dict(info);
    return `Job ended${text(result) ? ` (${text(result)})` : ""}${typeof timeUse === "number" ? ` after ${timeUse} s` : ""}`;
  }
  if (module === "BUTTON" && type === "PRESS_DOWN") return "Button pressed";
  return null;
}
