import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parseGcode } from "../src/core/gcode.ts";
import { StudioCapture } from "../src/core/capture.ts";
import { importJob, listJobs, updateJob } from "../src/core/library.ts";
import { toolpathSvg } from "../src/core/svg.ts";
import { readXf } from "../src/core/xf.ts";
import { MOTION, sample, tar } from "./sample.ts";

const tempDir = () => mkdtemp(join(tmpdir(), "xtproxy-"));

test("tracks position, sticky power and speed", () => {
  const t = parseGcode(MOTION);
  assert.deepEqual(t.burns, [10, 20, 20, 20, 350, 20, 21, 10, 21, 100]);
  assert.deepEqual(t.bounds, { minX: 10, minY: 20, maxX: 20, maxY: 21 });
  assert.equal(t.maxPower, 350);
  assert.equal(t.burnMm, 20);
  assert.deepEqual(t.warnings, []);
});

test("handles relative moves and reports axes it cannot draw", () => {
  const t = parseGcode("G91\nG1X5Y5S10F100\nG1X5\nG90\nG0Z3");
  assert.deepEqual(t.bounds, { minX: 0, minY: 0, maxX: 10, maxY: 5 });
  assert.match(t.warnings.join(), /Z axis/);
});

test("reads a job", () => {
  const job = readXf(sample());
  assert.equal(job.info.model, "GS006");
  assert.deepEqual(job.info.laserWatts, [5, 15]);
  assert.equal(job.info.layers.length, 1);
  assert.equal(job.info.layers[0]?.powerPercent, 35);
  assert.equal(job.border?.maxPower, 42);
});

test("rejects damaged and unrelated files", () => {
  const whole = sample();
  for (const length of [700, 1500, whole.length - 1024])
    assert.throws(() => readXf(whole.subarray(0, length)), /cut short/);
  assert.throws(() => readXf(Buffer.from("hi")), /Not a valid job file/);
  assert.throws(() => readXf(Buffer.alloc(2048, "x")), /Not a valid job file/);
  assert.throws(() => readXf(tar({ "a.txt": "hi" })), /motion.gcode is missing/);
});

test("draws only laser-on moves", () => {
  const svg = toolpathSvg(parseGcode(MOTION));
  assert.equal(svg.match(/M[\d.]+ /g)?.length, 2);
});

test("library keeps the original, skips duplicates and leaks no device details", async () => {
  const root = await tempDir();
  const data = sample();
  const first = await importJob(root, data, "One");
  assert.equal(first.added, true);
  assert.equal((await importJob(root, data, "Two")).added, false);
  assert.deepEqual((await listJobs(root)).map((e) => e.name), ["One"]);
  assert.deepEqual(await readFile(join(root, first.entry.id, "job.xf")), Buffer.from(data));
  const saved = await readFile(join(root, first.entry.id, "entry.json"), "utf8");
  assert.doesNotMatch(saved, /SECRET-SN|10\.9\.8\.7|AA:BB/);
});

test("a re-sent job is recognised, a changed one is new", async () => {
  const root = await tempDir();
  await importJob(root, sample("# date=2026_01_01\n" + MOTION), "One");
  assert.equal((await importJob(root, sample("# date=2026_02_02\n" + MOTION), "Two")).added, false);
  assert.equal((await importJob(root, sample(MOTION.replace("S350", "S400")), "Hotter")).added, true);
});

test("edits are cleaned and saved; bad ids are refused", async () => {
  const root = await tempDir();
  const { entry } = await importJob(root, sample(), "One");
  const notes = { tags: [" slate", "slate", ""], material: " Slate ", thicknessMm: -1, focus: "", placement: "" };
  await updateJob(root, entry.id, { name: "  ", notes });
  const [saved] = await listJobs(root);
  assert.equal(saved?.name, "One");
  assert.deepEqual(saved?.notes, { ...notes, tags: ["slate"], material: "Slate", thicknessMm: null });
  await assert.rejects(updateJob(root, "../../etc", { name: "x", notes }), /Invalid job id/);
});

test("capture waits for a settled file, takes each version once, and remembers", async () => {
  const root = await tempDir();
  const dir = join(root, "GS006", "serial");
  await mkdir(dir, { recursive: true });
  const jobs: number[] = [], errors: string[] = [];
  const make = () => new StudioCapture({
    studioDir: root, stateFile: join(root, "state.json"),
    onJob: async (d) => { readXf(d); jobs.push(d.length); }, onError: (e) => errors.push(e.message),
  });
  const capture = make();
  await capture.poll();
  await writeFile(join(dir, "xtool.xf"), sample());
  await capture.poll();
  assert.equal(jobs.length, 0);
  await capture.poll(); await capture.poll();
  assert.equal(jobs.length, 1);

  const restarted = make();
  await restarted.poll(); await restarted.poll();
  assert.equal(jobs.length, 1);

  await writeFile(join(dir, "xtool.xf"), sample().subarray(0, 1500));
  await restarted.poll(); await restarted.poll(); await restarted.poll();
  assert.deepEqual(errors, ["Job file is cut short"]);
  await writeFile(join(dir, "xtool.xf"), sample(MOTION + "G1X50S10\n"));
  await restarted.poll(); await restarted.poll();
  assert.equal(jobs.length, 2);
});
