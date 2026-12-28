import type { EntryEdit, ImportResult, LibraryEntry } from "../core/library.ts";

export interface Notice { kind: "info" | "error"; text: string; jobId?: string }

/** What the window may ask of the main process. */
export interface Api {
  list(): Promise<LibraryEntry[]>;
  edit(id: string, edit: EntryEdit): Promise<LibraryEntry>;
  importData(name: string, data: Uint8Array): Promise<ImportResult>;
  chooseFiles(): Promise<void>;
  /** Laser-on moves; see Toolpath.burns. */
  burns(id: string): Promise<Float32Array>;
  trash(id: string): Promise<void>;
  reveal(id: string): Promise<void>;
  studioFound(): Promise<boolean>;
  onChanged(callback: () => void): void;
  onNotice(callback: (notice: Notice) => void): void;
}
