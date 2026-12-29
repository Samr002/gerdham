const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("gerdhamDesktop", {
  version: ipcRenderer.sendSync("app:version"),
  // Meeting page -> overlay: { me, strokes, notes, names } while sharing, null when sharing stops.
  overlay: (state) => ipcRenderer.send("overlay:state", state),
  // Overlay page only.
  onOverlayState: (cb) => { ipcRenderer.on("overlay:state", (_e, s) => cb(s)); },
  // "screen" | "window" | null: what the current share is (window shares get no overlay).
  shareKind: () => ipcRenderer.sendSync("share:kind"),
  retry: () => ipcRenderer.send("app:retry"),
});
