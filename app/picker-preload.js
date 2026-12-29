const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("gerdhamPicker", {
  onList: (cb) => ipcRenderer.on("picker:list", (_e, l) => cb(l)),
  refresh: () => ipcRenderer.send("picker:refresh"),
  choose: (id) => ipcRenderer.send("picker:choose", id),
});
