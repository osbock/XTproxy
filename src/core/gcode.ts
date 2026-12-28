/** Interprets the motion part of xTool G-code. See docs/PROTOCOL.md section 6. */

export interface Bounds { minX: number; minY: number; maxX: number; maxY: number }

export interface Toolpath {
  /** Laser-on moves, five numbers each: x1, y1, x2, y2, power (0-1000). */
  burns: number[];
  bounds: Bounds | null;
  maxPower: number;
  burnMm: number;
  travelMm: number;
  /** Distance / speed only. Ignores acceleration, so real jobs take longer. */
  minSeconds: number;
  /** How often each command appears. */
  commands: Record<string, number>;
  /** Things this reader does not model, so the drawing may be incomplete. */
  warnings: string[];
}

export const BURN_STRIDE = 5;
const KNOWN_WORDS = new Set(["X", "Y", "F", "S"]);

export function parseGcode(source: string): Toolpath {
  const burns: number[] = [];
  const commands: Record<string, number> = {};
  const warnings = new Set<string>();
  const b: Bounds = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  let x = 0, y = 0, power = 0, relative = false, inches = false;
  let maxPower = 0, burnMm = 0, travelMm = 0, minutes = 0;
  // Studio sets the G0 and G1 speeds separately, so keep one of each.
  const feed = { G0: 0, G1: 0 };

  for (let start = 0; start < source.length; ) {
    let end = source.indexOf("\n", start);
    if (end < 0) end = source.length;
    // Drop comments, and quoted commands that are relayed to accessories.
    const line = source.slice(start, end).replace(/"[^"]*"/g, "").replace(/[#;].*/, "").trim();
    start = end + 1;
    if (!line) continue;

    const words = [...line.matchAll(/([A-Z])\s*(-?(?:\d+\.?\d*|\.\d+))/g)];
    const first = words[0];
    if (!first) { warnings.add(`Unreadable line: ${line.slice(0, 40)}`); continue; }
    const command = first[1]! + Number(first[2]);
    commands[command] = (commands[command] ?? 0) + 1;

    if (command === "G90") relative = false;
    else if (command === "G91") relative = true;
    else if (command === "G20") inches = true;
    else if (command === "G21") inches = false;
    else if (command === "G2" || command === "G3") warnings.add("Contains arcs, which are not drawn");
    if (command === "M4" || command === "M3") {
      const s = words.find((w) => w[1] === "S");
      if (s) power = Number(s[2]);
    }
    if (command !== "G0" && command !== "G1") continue;

    const scale = inches ? 25.4 : 1;
    let nx = x, ny = y;
    for (const [, letter, value] of words.slice(1)) {
      const v = Number(value);
      if (letter === "X") nx = relative ? x + v * scale : v * scale;
      else if (letter === "Y") ny = relative ? y + v * scale : v * scale;
      else if (letter === "F") feed[command] = v * scale;
      else if (letter === "S") power = v;
      if (!KNOWN_WORDS.has(letter!)) warnings.add(`Moves the ${letter} axis, which is not drawn`);
    }
    const mm = Math.hypot(nx - x, ny - y);
    if (mm > 0) {
      if (feed[command] > 0) minutes += mm / feed[command];
      if (command === "G1" && power > 0) {
        burns.push(x, y, nx, ny, power);
        burnMm += mm;
        maxPower = Math.max(maxPower, power);
        b.minX = Math.min(b.minX, x, nx); b.maxX = Math.max(b.maxX, x, nx);
        b.minY = Math.min(b.minY, y, ny); b.maxY = Math.max(b.maxY, y, ny);
      } else travelMm += mm;
    }
    x = nx; y = ny;
  }
  return {
    burns, bounds: burns.length ? b : null, maxPower, burnMm, travelMm,
    minSeconds: minutes * 60, commands, warnings: [...warnings],
  };
}
