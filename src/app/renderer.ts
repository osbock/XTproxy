import type { LibraryEntry } from "../core/library.ts";
import type { Api, Notice } from "./api.ts";

const api = (window as unknown as { xtproxy: Api }).xtproxy;
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const search = $<HTMLInputElement>("search");
const grid = $("grid");
const detail = $("detail");

let jobs: LibraryEntry[] = [];
let selected: string | null = null;
/** Edits not yet written; flushed before anything replaces the form. */
let saveTimer: number | undefined;
let pendingSave: (() => Promise<void>) | null = null;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

const LASERS: Record<string, string> = { blue: "Blue", red: "Infrared", mixed: "Blue + infrared" };
const laserName = (laser: string | null) => LASERS[laser ?? ""] ?? laser ?? "Unknown laser";
const laserClass = (laser: string | null) => (laser === "blue" || laser === "red" ? laser : "");
const MODELS: Record<string, string> = { GS006: "F2" };
const modelName = (code: string | null) => MODELS[code ?? ""] ?? code ?? "Unknown";
const LAYERS: Record<string, string> = { FILL_VECTOR_ENGRAVING: "Fill engrave", VECTOR_ENGRAVING: "Line engrave", VECTOR_CUTTING: "Cut", BITMAP_ENGRAVING: "Image engrave" };
const layerName = (t: string) => LAYERS[t] ?? t.toLowerCase().replaceAll("_", " ").replace(/^./, (c) => c.toUpperCase());

function sizeText(e: LibraryEntry): string {
  if (!e.bounds) return "Nothing burned";
  const { minX, minY, maxX, maxY } = e.bounds;
  return `${(maxX - minX).toFixed(1)} × ${(maxY - minY).toFixed(1)} mm`;
}
function timeText(seconds: number): string {
  const s = Math.round(seconds);
  if (s < 60) return `over ${s} s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `over ${m} min ${s % 60} s` : `over ${Math.floor(m / 60)} h ${m % 60} min`;
}

function notice({ kind, text, jobId }: Notice): void {
  const node = el("button", { className: `notice ${kind}`, textContent: text });
  node.onclick = () => { node.remove(); if (jobId) void select(jobId); };
  $("notices").append(node);
  setTimeout(() => node.remove(), kind === "error" ? 12000 : 5000);
}
const report = (action: string) => (e: Error) =>
  notice({ kind: "error", text: `${action}: ${e.message.replace(/^Error invoking remote method '\w+': (Error: )?/, "")}` });

function matches(e: LibraryEntry, words: string[]): boolean {
  const n = e.notes;
  const text = [e.name, ...n.tags, n.material, n.focus, n.placement, laserName(e.info.laser), modelName(e.info.model),
    ...e.info.layers.map((l) => layerName(l.type))].join("\n").toLowerCase();
  return words.every((w) => text.includes(w));
}

function empty(title: string, text: string): HTMLElement {
  return el("div", { className: "empty" }, el("h2", { textContent: title }), text);
}

function renderGrid(): void {
  const words = search.value.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = jobs.filter((j) => matches(j, words));
  if (!jobs.length) {
    grid.replaceChildren(empty("No jobs yet", "Send a job from xTool Studio while this app is open and it appears here. You can also drop .xf files on this window."));
    return;
  }
  if (!shown.length) {
    grid.replaceChildren(empty("No matches", `Nothing matches “${search.value.trim()}”.`));
    return;
  }
  grid.replaceChildren(...shown.map((job) => {
    const art = el("div", { className: "art" }, "No picture");
    if (job.hasPreview) {
      const img = el("img", { src: `job://${job.id}/preview.jpg`, alt: "" });
      img.onerror = () => art.replaceChildren("No picture");
      art.replaceChildren(img);
    }
    const about = el("div", { className: "about" },
      el("b", { textContent: job.name, title: job.name }),
      el("div", { className: "sub" },
        el("span", { className: laserClass(job.info.laser), textContent: laserName(job.info.laser) }),
        ` · ${job.notes.material || sizeText(job)}`));
    const card = el("button", { className: "card" }, art, about);
    card.dataset.id = job.id;
    card.setAttribute("aria-pressed", String(job.id === selected));
    card.onclick = () => void select(job.id);
    return card;
  }));
}

async function flush(): Promise<void> {
  clearTimeout(saveTimer);
  const save = pendingSave;
  pendingSave = null;
  await save?.().catch(report("Couldn't save your changes"));
}

async function refresh(): Promise<void> {
  jobs = await api.list();
  if (selected && !jobs.some((j) => j.id === selected)) { selected = null; detail.hidden = true; }
  renderGrid();
}

async function select(id: string): Promise<void> {
  await flush();
  const job = jobs.find((j) => j.id === id);
  if (!job) return;
  selected = id;
  renderGrid();
  renderDetail(job);
}

function field(label: string, value: string, props: Partial<HTMLInputElement> = {}) {
  const input = el("input", { value, ...props });
  return { input, row: el("label", {}, label, input) };
}

function renderDetail(job: LibraryEntry): void {
  const name = el("input", { id: "name", value: job.name, ariaLabel: "Job name" });
  const canvas = el("canvas", { ariaLabel: "Laser path" });
  canvas.setAttribute("role", "img");

  const facts = el("dl");
  const fact = (k: string, v: string, className = "") =>
    facts.append(el("dt", { textContent: k }), el("dd", { textContent: v, className }));
  fact("Made for", modelName(job.info.model));
  fact("Laser", laserName(job.info.laser), laserClass(job.info.laser));
  fact("Size", sizeText(job));
  if (job.bounds) fact("Position", `X ${job.bounds.minX.toFixed(1)}, Y ${job.bounds.minY.toFixed(1)}`);
  fact("Time", timeText(job.minSeconds));
  for (const l of job.info.layers) {
    const settings = [
      l.powerPercent !== null ? `${l.powerPercent}%` : "", l.speedMmPerSec !== null ? `${l.speedMmPerSec} mm/s` : "",
      l.passes !== null && l.passes > 1 ? `${l.passes} passes` : "",
    ].filter(Boolean).join(", ");
    fact(layerName(l.type), settings, laserClass(l.laser));
  }

  const n = job.notes;
  const tags = field("Tags, separated by commas", n.tags.join(", "));
  const material = field("Material", n.material);
  const thickness = field("Thickness (mm)", n.thicknessMm?.toString() ?? "", { type: "number", min: "0", step: "0.1" });
  const focus = field("Focus", n.focus, { placeholder: "e.g. autofocus, or height used" });
  const placement = el("textarea", { value: n.placement });

  const changed = () => {
    pendingSave = async () => {
      const saved = await api.edit(job.id, {
        name: name.value,
        notes: {
          tags: tags.input.value.split(","), material: material.input.value,
          thicknessMm: thickness.input.value === "" ? null : Number(thickness.input.value),
          focus: focus.input.value, placement: placement.value,
        },
      });
      jobs = jobs.map((j) => (j.id === saved.id ? saved : j));
      renderGrid();
    };
    clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => void flush(), 400);
  };
  for (const input of [name, tags.input, material.input, thickness.input, focus.input, placement]) input.oninput = changed;

  const reveal = el("button", { textContent: "Show in Finder" });
  reveal.onclick = () => void api.reveal(job.id).catch(report("Couldn't show the file"));
  const trash = el("button", { textContent: "Move to Trash" });
  trash.onclick = async () => {
    await flush();
    await api.trash(job.id).catch(report("Couldn't move the job to the Trash"));
    await refresh();
  };

  detail.replaceChildren(name, canvas, facts,
    ...job.warnings.map((w) => el("p", { className: "warn", textContent: w })),
    el("h3", { textContent: "Your notes" }),
    tags.row, material.row, thickness.row, focus.row, el("label", {}, "Placement or jig", placement),
    el("div", { className: "actions" }, reveal, trash));
  detail.hidden = false;
  detail.scrollTop = 0;
  void draw(canvas, job).catch(report("Couldn't draw the laser path"));
}

async function draw(canvas: HTMLCanvasElement, job: LibraryEntry): Promise<void> {
  const b = job.bounds;
  if (!b) { canvas.hidden = true; return; }
  const margin = 2;
  const w = b.maxX - b.minX + 2 * margin, h = b.maxY - b.minY + 2 * margin;
  const cssWidth = canvas.clientWidth;
  // Tall, thin jobs would otherwise push everything else off the panel.
  const cssHeight = Math.min(cssWidth, Math.max(60, (cssWidth * h) / w));
  canvas.width = cssWidth * devicePixelRatio;
  canvas.height = cssHeight * devicePixelRatio;
  const burns = await api.burns(job.id);
  if (!canvas.isConnected) return;

  const scale = Math.min(canvas.width / w, canvas.height / h);
  const ctx = canvas.getContext("2d")!;
  ctx.translate((canvas.width - w * scale) / 2, (canvas.height - h * scale) / 2);
  ctx.scale(scale, scale);
  ctx.translate(margin - b.minX, margin - b.minY);
  // At least a bit over one pixel, so neighbouring lines leave no gaps.
  ctx.lineWidth = Math.max(0.1, 1.3 / scale);
  // Mixed with white rather than transparent, so overlapping lines don't show as streaks.
  const ink = job.info.laser === "red" ? "#8f2416" : "#123a7a";
  let maxPower = 0;
  for (let i = 4; i < burns.length; i += 5) maxPower = Math.max(maxPower, burns[i]!);

  let shade = -1;
  for (let i = 0; i < burns.length; i += 5) {
    const next = Math.max(1, Math.ceil((burns[i + 4]! / maxPower) * 10)) / 10;
    // Many short paths draw far faster than one enormous path.
    if (next !== shade || i % 5000 === 0) {
      if (i) ctx.stroke();
      ctx.beginPath();
      shade = next;
      ctx.strokeStyle = `color-mix(in srgb, ${ink} ${shade * 100}%, white)`;
    }
    ctx.moveTo(burns[i]!, burns[i + 1]!);
    ctx.lineTo(burns[i + 2]!, burns[i + 3]!);
  }
  ctx.stroke();
}

search.oninput = renderGrid;
$("import").onclick = () => void api.chooseFiles().catch(report("Couldn't import"));
window.addEventListener("beforeunload", () => void flush());

let dragDepth = 0;
const dragging = (on: boolean) => { $("drop").hidden = !on; };
window.addEventListener("dragenter", () => { dragDepth++; dragging(true); });
window.addEventListener("dragleave", () => { if (--dragDepth === 0) dragging(false); });
window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("drop", async (e) => {
  e.preventDefault();
  dragDepth = 0;
  dragging(false);
  for (const file of [...(e.dataTransfer?.files ?? [])]) {
    try {
      const { entry, added } = await api.importData(file.name.replace(/\.xf$/i, ""), new Uint8Array(await file.arrayBuffer()));
      notice({ kind: "info", text: added ? `Added “${entry.name}”` : `“${entry.name}” is already in your library`, jobId: entry.id });
    } catch (err) {
      report(`Couldn't import ${file.name}`)(err as Error);
    }
  }
  await refresh();
});

api.onChanged(() => void refresh().catch(report("Couldn't read the library")));
api.onNotice(notice);
void refresh().catch(report("Couldn't read the library"));
void api.studioFound().then((found) => {
  $("status").textContent = found ? "Watching xTool Studio" : "xTool Studio not found on this Mac";
});
