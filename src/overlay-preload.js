const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("overlayApi", {
  onCmd: (cb) => {
    ipcRenderer.on("overlay-cmd", (_, msg) => cb(msg));
  },
  done: (id, ok) => ipcRenderer.send("overlay-done", { id, ok: ok !== false }),
  firstStroke: (id) => ipcRenderer.send("overlay-first-stroke", { id }),
});
