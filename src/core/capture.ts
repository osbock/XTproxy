/** Watches the job file xTool Studio rewrites each time it sends a job. */
import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

export interface CaptureOptions {
  /** Studio's `atomm` folder; job files are at `<model>/<serial>/xtool.xf`. */
  studioDir: string;
  /** Remembers what was captured, so deleted jobs don't return on restart. */
  stateFile: string;
  onJob: (data: Uint8Array) => Promise<void>;
  onError: (error: Error) => void;
}

type Stamps = Record<string, string>;

export class StudioCapture {
  private readonly options: CaptureOptions;
  private done: Stamps | null = null;
  private pending: Stamps = {};
  private timer: NodeJS.Timeout | undefined;
  private running = false;

  constructor(options: CaptureOptions) { this.options = options; }

  start(intervalMs = 1500): void {
    this.stop();
    const tick = async () => {
      await this.poll().catch((e: Error) => this.options.onError(e));
      if (this.running) this.timer = setTimeout(tick, intervalMs);
    };
    this.running = true;
    void tick();
  }

  stop(): void {
    this.running = false;
    clearTimeout(this.timer);
  }

  /** A file is read only once it has stayed the same for two polls in a row. */
  async poll(): Promise<void> {
    this.done ??= await this.loadState();
    const seen: Stamps = {};
    for (const file of await this.jobFiles()) {
      const info = await stat(file).catch(() => null);
      if (!info?.isFile()) continue;
      const stamp = `${info.mtimeMs}:${info.size}`;
      if (this.done[file] === stamp) continue;
      if (this.pending[file] !== stamp) { seen[file] = stamp; continue; }
      try {
        await this.options.onJob(await readFile(file));
      } catch (e) {
        this.options.onError(e as Error);
      }
      // Also after a failure: the same bytes would only fail again.
      this.done[file] = stamp;
      await writeFile(this.options.stateFile, JSON.stringify(this.done));
    }
    this.pending = seen;
  }

  private async jobFiles(): Promise<string[]> {
    const folders = async (dir: string) =>
      (await readdir(dir, { withFileTypes: true }).catch(() => []))
        .filter((d) => d.isDirectory()).map((d) => join(dir, d.name));
    const models = await folders(this.options.studioDir);
    return (await Promise.all(models.map(folders))).flat().map((d) => join(d, "xtool.xf"));
  }

  private async loadState(): Promise<Stamps> {
    try {
      return JSON.parse(await readFile(this.options.stateFile, "utf8")) as Stamps;
    } catch {
      return {};
    }
  }
}
