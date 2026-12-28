import { readFile, writeFile } from "node:fs/promises";
import { basename } from "node:path";
import { parseArgs } from "node:util";
import type { Bounds } from "./core/gcode.ts";
import { importJob, listJobs } from "./core/library.ts";
import { toolpathSvg } from "./core/svg.ts";
import { readXf } from "./core/xf.ts";

const USAGE = `Usage:
  npm run xtproxy -- info <job.xf>
  npm run xtproxy -- draw <job.xf> <out.svg>
  npm run xtproxy -- import <job.xf> [--name "Job name"] [--library folder]
  npm run xtproxy -- list [--library folder]`;

const size = (b: Bounds | null) =>
  b ? `${(b.maxX - b.minX).toFixed(1)} x ${(b.maxY - b.minY).toFixed(1)} mm at X${b.minX.toFixed(1)} Y${b.minY.toFixed(1)}` : "nothing burned";

async function main(): Promise<void> {
  const { positionals: [command, file, out], values } = parseArgs({
    allowPositionals: true,
    options: { name: { type: "string" }, library: { type: "string", default: "library" } },
  });
  if (command === "info" && file) {
    const { info, motion, border } = readXf(await readFile(file));
    console.log(`Model:     ${info.model} (firmware ${info.firmware})`);
    console.log(`Created:   ${info.createdAt}`);
    console.log(`Mode:      ${info.mode}, ${info.laser} laser`);
    for (const l of info.layers)
      console.log(`Layer:     ${l.type}, ${l.laser}, ${l.powerPercent}% power, ${l.speedMmPerSec} mm/s, ${l.passes} pass(es), density ${l.density}`);
    console.log(`Burn area: ${size(motion.bounds)}`);
    console.log(`Framing:   ${border ? `${size(border.bounds)}, ${border.maxPower / 10}% power` : "none"}`);
    console.log(`Max power: ${motion.maxPower / 10}%`);
    console.log(`Time:      at least ${Math.round(motion.minSeconds)} s`);
    for (const w of motion.warnings) console.log(`Warning:   ${w}`);
  } else if (command === "draw" && file && out) {
    await writeFile(out, toolpathSvg(readXf(await readFile(file)).motion));
    console.log(`Wrote ${out}`);
  } else if (command === "import" && file) {
    const { entry, added } = await importJob(values.library, await readFile(file), values.name ?? basename(file, ".xf"));
    console.log(`${added ? "Added" : "Already in library"}: ${entry.name} (${entry.id})`);
  } else if (command === "list") {
    for (const e of await listJobs(values.library))
      console.log(`${e.id}  ${e.name}  [${e.info.model}, ${e.info.laser}]  ${size(e.bounds)}`);
  } else {
    console.error(USAGE);
    process.exitCode = 2;
  }
}

main().catch((e: Error) => {
  console.error(`Error: ${e.message}`);
  process.exitCode = 1;
});
