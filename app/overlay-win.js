const { BrowserWindow } = require("electron");
const path = require("path");
let overlay = null;
function create(display, initial) {
  destroy();
  const b = display.bounds;
  overlay = new BrowserWindow({
    x: b.x, y: b.y, width: b.width, height: b.height,
    transparent: true, frame: false, hasShadow: false, resizable: false, movable: false,
    skipTaskbar: true, focusable: false, show: false, fullscreenable: false, thickFrame: false,
    webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  overlay.setAlwaysOnTop(true, "screen-saver");
  overlay.setVisibleOnAllWorkspaces?.(true);
  overlay.setIgnoreMouseEvents(true);          // clicks pass through to whatever is below
  overlay.setContentProtection(true);          // WDA_EXCLUDEFROMCAPTURE: not part of the shared video
  overlay.setBounds(b);                        // twice: first call can land on the wrong scale on mixed-DPI setups
  overlay.loadFile(path.join(__dirname, "overlay.html"));
  overlay.once("ready-to-show", () => {
    if (!overlay) return;
    overlay.setBounds(b);
    overlay.showInactive();
    if (initial) overlay.webContents.send("overlay:state", initial);
  });
  overlay.on("closed", () => { overlay = null; });
}
function destroy() { if (overlay && !overlay.isDestroyed()) overlay.destroy(); overlay = null; }
function send(state) { if (overlay && !overlay.isDestroyed()) overlay.webContents.send("overlay:state", state); }
function win() { return overlay; }
module.exports = { create, destroy, send, win };


