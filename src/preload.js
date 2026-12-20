const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("air", {
  send: (op, data) => ipcRenderer.send("ui", op, data),
  on: (cb) => ipcRenderer.on("state", (_, s) => cb(s)),
  onRt: (cb) => ipcRenderer.on("rt", (_, m) => cb(m)),
});
