import { contextBridge, ipcRenderer } from "electron";
import type { Api, Notice } from "./api.ts";

const api: Api = {
  list: () => ipcRenderer.invoke("list"),
  edit: (id, edit) => ipcRenderer.invoke("edit", id, edit),
  importData: (name, data) => ipcRenderer.invoke("importData", name, data),
  chooseFiles: () => ipcRenderer.invoke("chooseFiles"),
  burns: (id) => ipcRenderer.invoke("burns", id),
  trash: (id) => ipcRenderer.invoke("trash", id),
  reveal: (id) => ipcRenderer.invoke("reveal", id),
  studioFound: () => ipcRenderer.invoke("studioFound"),
  onChanged: (callback) => { ipcRenderer.on("changed", () => callback()); },
  onNotice: (callback) => { ipcRenderer.on("notice", (_event, notice: Notice) => callback(notice)); },
};
contextBridge.exposeInMainWorld("xtproxy", api);
