/** On-disk library: one folder per job, holding the original file and our details. */
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Bounds } from "./gcode.ts";
import { readXf, type Job, type JobInfo } from "./xf.ts";

/** The job file does not hold these, so the user supplies them. */
export interface Notes {
  tags: string[];
  material: string;
  thicknessMm: number | null;
  focus: string;
  placement: string;
}

export interface LibraryEntry {
  id: string;
  name: string;
  importedAt: string;
  /** Last time this job was imported or captured. */
  lastSeenAt: string;
  info: JobInfo;
  bounds: Bounds | null;
  minSeconds: number;
  hasPreview: boolean;
  warnings: string[];
  notes: Notes;
}

export interface ImportResult { entry: LibraryEntry; added: boolean }
export interface EntryEdit { name: string; notes: Notes }

export const isJobId = (id: unknown): id is string => typeof id === "string" && /^[0-9a-f]{16}$/.test(id);

export function jobDir(root: string, id: string): string {
  if (!isJobId(id)) throw new Error("Invalid job id");
  return join(root, id);
}

/**
 * Identifies what the laser will do. Studio stamps the time into every file it
 * writes, so hashing the whole file would make each re-send look like a new job.
 */
function fingerprint(job: Job): string {
  const hash = createHash("sha256").update(`${job.info.model}\n`);
  for (const line of job.motionSource.split("\n")) {
    const text = line.trim();
    if (text && !text.startsWith("#")) hash.update(text + "\n");
  }
  return hash.digest("hex").slice(0, 16);
}

export async function importJob(root: string, data: Uint8Array, name: string | ((info: JobInfo) => string)):
  Promise<ImportResult> {
  const job = readXf(data);
  const id = fingerprint(job);
  const dir = jobDir(root, id);
  const now = new Date().toISOString();
  const existing = await readEntry(dir);
  if (existing) {
    const entry = { ...existing, lastSeenAt: now };
    await writeEntry(dir, entry);
    return { entry, added: false };
  }

  const entry: LibraryEntry = {
    id, name: typeof name === "string" ? name : name(job.info), importedAt: now, lastSeenAt: now,
    info: job.info, bounds: job.motion.bounds, minSeconds: job.motion.minSeconds,
    hasPreview: job.preview !== null, warnings: job.motion.warnings,
    notes: { tags: [], material: "", thicknessMm: null, focus: "", placement: "" },
  };
  // Build in a temporary folder so an interrupted import never leaves half a job.
  const temp = `${dir}.partial`;
  await rm(temp, { recursive: true, force: true });
  await mkdir(temp, { recursive: true });
  await writeFile(join(temp, "job.xf"), data);
  if (job.preview) await writeFile(join(temp, "preview.jpg"), job.preview);
  await writeEntry(temp, entry);
  await rename(temp, dir);
  return { entry, added: true };
}

export async function updateJob(root: string, id: string, edit: EntryEdit): Promise<LibraryEntry> {
  const dir = jobDir(root, id);
  const entry = await readEntry(dir);
  if (!entry) throw new Error("This job is no longer in the library");
  const { tags, material, thicknessMm, focus, placement } = edit.notes;
  const updated: LibraryEntry = {
    ...entry,
    name: edit.name.trim() || entry.name,
    notes: {
      tags: [...new Set(tags.map((t) => t.trim()).filter(Boolean))],
      material: material.trim(),
      thicknessMm: thicknessMm !== null && Number.isFinite(thicknessMm) && thicknessMm >= 0 ? thicknessMm : null,
      focus: focus.trim(),
      placement: placement.trim(),
    },
  };
  await writeEntry(dir, updated);
  return updated;
}

export async function listJobs(root: string): Promise<LibraryEntry[]> {
  const dirs = await readdir(root, { withFileTypes: true }).catch((e: NodeJS.ErrnoException) => {
    if (e.code === "ENOENT") return [];
    throw e;
  });
  const entries = await Promise.all(dirs
    .filter((d) => d.isDirectory() && isJobId(d.name))
    .map((d) => readEntry(join(root, d.name))));
  return entries.filter((e) => e !== null).sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt));
}

async function writeEntry(dir: string, entry: LibraryEntry): Promise<void> {
  const file = join(dir, "entry.json");
  await writeFile(`${file}.tmp`, JSON.stringify(entry, null, 2) + "\n");
  await rename(`${file}.tmp`, file);
}

async function readEntry(dir: string): Promise<LibraryEntry | null> {
  try {
    return JSON.parse(await readFile(join(dir, "entry.json"), "utf8")) as LibraryEntry;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}
