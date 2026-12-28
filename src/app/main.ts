import { app, BrowserWindow, dialog, ipcMain, Menu, net, protocol, shell } from "electron";
import { existsSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { StudioCapture } from "../core/capture.ts";
import { importJob, jobDir, listJobs, updateJob, type EntryEdit } from "../core/library.ts";
import { readXf, type JobInfo } from "../core/xf.ts";
import type { Notice } from "./api.ts";

app.setName("XTproxy");
// Both can be overridden so tests never touch the real library or Studio's files.
const dataDir = process.env.XTPROXY_DATA ?? join(app.getPath("appData"), "XTproxy");
const studioDir = process.env.XTPROXY_STUDIO ?? join(app.getPath("appData"), "xTool Studio", "atomm");
app.setPath("userData", dataDir);
const library = join(dataDir, "library");

let window: BrowserWindow | null = null;
const send = (channel: string, ...args: unknown[]) => window?.webContents.send(channel, ...args);
const notify = (notice: Notice) => send("notice", notice);

/** Library writes run one at a time, and quitting waits for them. */
let writes: Promise<unknown> = Promise.resolve();
let writing = 0;
function write<T>(task: () => Promise<T>): Promise<T> {
  writing++;
  const result = writes.then(task).finally(() => { writing--; });
  writes = result.catch(() => {});
  return result;
}

protocol.registerSchemesAsPrivileged([{ scheme: "job", privileges: { standard: true, secure: true } }]);

function capturedName(info: JobInfo): string {
  const [date = "", time = ""] = (info.createdAt ?? "").split(" ");
  return `Untitled ${date.replaceAll("/", "-")} ${time.slice(0, 5)}`.trim();
}

async function importFiles(files: string[]): Promise<void> {
  for (const file of files) {
    try {
      const { entry, added } = await write(async () => importJob(library, await readFile(file), basename(file, extname(file))));
      notify({ kind: "info", text: added ? `Added “${entry.name}”` : `“${entry.name}” is already in your library`, jobId: entry.id });
    } catch (e) {
      notify({ kind: "error", text: `Couldn't import ${basename(file)}: ${(e as Error).message}` });
    }
  }
  send("changed");
}

async function chooseFiles(): Promise<void> {
  if (!window) return;
  const { filePaths } = await dialog.showOpenDialog(window, {
    properties: ["openFile", "multiSelections"],
    filters: [{ name: "xTool jobs", extensions: ["xf"] }],
  });
  await importFiles(filePaths);
}

const capture = new StudioCapture({
  studioDir,
  stateFile: join(dataDir, "captured.json"),
  async onJob(data) {
    const { entry, added } = await write(() => importJob(library, data, capturedName));
    notify({ kind: "info", jobId: entry.id, text: added ? "Captured a new job from Studio" : `Studio sent “${entry.name}” again` });
    send("changed");
  },
  onError: (e) => notify({ kind: "error", text: `Couldn't capture the job from Studio: ${e.message}` }),
});

ipcMain.handle("list", () => listJobs(library));
ipcMain.handle("edit", (_e, id: string, edit: EntryEdit) => write(() => updateJob(library, id, edit)));
ipcMain.handle("importData", (_e, name: string, data: Uint8Array) => write(() => importJob(library, data, name)));
ipcMain.handle("chooseFiles", chooseFiles);
ipcMain.handle("burns", async (_e, id: string) =>
  new Float32Array(readXf(await readFile(join(jobDir(library, id), "job.xf"))).motion.burns));
ipcMain.handle("trash", (_e, id: string) => write(() => shell.trashItem(jobDir(library, id))));
ipcMain.handle("reveal", (_e, id: string) => shell.showItemInFolder(join(jobDir(library, id), "job.xf")));
ipcMain.handle("studioFound", () => existsSync(studioDir));

function createWindow(): void {
  window = new BrowserWindow({
    width: 1180, height: 760, minWidth: 760, minHeight: 480,
    title: "XTproxy", titleBarStyle: "hiddenInset", show: false,
    webPreferences: { preload: join(import.meta.dirname, "preload.cjs"), sandbox: true, contextIsolation: true },
  });
  window.once("ready-to-show", () => window?.show());
  window.on("closed", () => { window = null; });
  // The window only ever shows our own page.
  window.webContents.on("will-navigate", (e) => e.preventDefault());
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  void window.loadFile(join(import.meta.dirname, "index.html"));
}

function createMenu(): void {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { role: "appMenu" },
    { label: "File", submenu: [
      { label: "Import Job…", accelerator: "CmdOrCtrl+O", click: () => void chooseFiles() },
      { type: "separator" }, { role: "close" },
    ] },
    { role: "editMenu" }, { role: "viewMenu" }, { role: "windowMenu" },
  ]));
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", () => window ? window.focus() : createWindow());
  app.on("activate", () => { if (!window) createWindow(); });
  // On a Mac, keep capturing after the window is closed.
  app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
  app.on("will-quit", (e) => {
    capture.stop();
    if (!writing) return;
    e.preventDefault();
    void writes.then(() => app.quit());
  });
  // Not a top-level await: Electron is only ready once this file has finished loading.
  void app.whenReady().then(ready);
}

async function ready(): Promise<void> {
  await mkdir(library, { recursive: true });
  protocol.handle("job", (request) => {
    // job://<id>/preview.jpg
    const url = new URL(request.url);
    try {
      if (url.pathname !== "/preview.jpg") throw new Error("Unknown file");
      return net.fetch(pathToFileURL(join(jobDir(library, url.hostname), "preview.jpg")).href);
    } catch {
      return new Response(null, { status: 404 });
    }
  });
  createMenu();
  createWindow();
  window!.webContents.once("did-finish-load", () => capture.start());
}
