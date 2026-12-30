// Gerdham desktop app (Electron).
// - Loads the Gerdham web client from the server (nothing else is ever loaded from the network).
// - Share screen: picks a whole screen and puts a transparent, click-through, capture-excluded overlay on it,
//   so the sharer sees other people's drawings and notes right on their desktop without them being sent back
//   in the shared video (no endless mirror).
const { app, BrowserWindow, ipcMain, session, desktopCapturer, screen, shell, dialog, Menu } = require("electron");
const path = require("path");
const fs = require("fs");
const ov = require("./overlay-win");

function baseUrl() {
  if (process.env.GERDHAM_URL) return process.env.GERDHAM_URL;
  try { return JSON.parse(fs.readFileSync(path.join(__dirname, "config.json"), "utf8")).url; } catch { return "https://gerdham.infowild.ir"; }
}
const BASE = new URL(baseUrl());
const isOurs = (u) => { try { return new URL(u).origin === BASE.origin; } catch { return false; } };

// gerdham://m/<slug> (from the "Open in app" button on a meeting page) opens that meeting in this window.
const PROTO = "gerdham";
if (process.defaultApp) { if (process.argv.length >= 2) app.setAsDefaultProtocolClient(PROTO, process.execPath, [path.resolve(process.argv[1])]); }
else app.setAsDefaultProtocolClient(PROTO);
const linkToUrl = (arg) => { const m = /^gerdham:\/\/m\/([A-Za-z0-9_-]{4,64})(?:[\/?#]|$)/i.exec(String(arg || "")); return m ? new URL("/m/" + m[1], BASE).href : null; };
let pendingUrl = process.argv.map(linkToUrl).find(Boolean) || null;
function openLink(u) { if (!u) return; if (win) { if (win.isMinimized()) win.restore(); win.focus(); win.loadURL(u); } else pendingUrl = u; }

let win = null;
let lastState = null; // latest annotations from the meeting page

// ---- overlay -------------------------------------------------------------------------------------------------
ipcMain.on("overlay:state", (e, state) => {
  if (!win || e.sender !== win.webContents) return;
  if (state === null) { lastState = null; shareKind = null; ov.destroy(); return; }
  lastState = state;
  if (shareKind === "screen") ov.send(state);
});

// ---- screen share --------------------------------------------------------------------------------------------
// Own picker window: screens AND windows with thumbnails (Electron has no built-in picker).
let pickerResolve = null;
let pickerWin = null;
let pickerById = new Map();
async function listSources() {
  const raw = await desktopCapturer.getSources({ types: ["screen", "window"], thumbnailSize: { width: 320, height: 180 }, fetchWindowIcons: false });
  const mine = win ? win.getMediaSourceId() : "";
  pickerById = new Map(raw.map((s) => [s.id, s]));
  return raw.filter((s) => s.id !== mine && !(s.id.startsWith("window:") && !s.name.trim())).map((s) => ({
    id: s.id, kind: s.id.startsWith("screen:") ? "screen" : "window", name: s.name,
    thumb: s.thumbnail.isEmpty() ? "" : s.thumbnail.toDataURL(),
  }));
}
async function pickSource() {
  const items = await listSources();
  const id = await new Promise((resolve) => {
    const pw = new BrowserWindow({
      parent: win || undefined, modal: !!win, width: 760, height: 560, minWidth: 520, minHeight: 380, title: "Gerdham", autoHideMenuBar: true, show: false, backgroundColor: "#0b0d14",
      webPreferences: { preload: path.join(__dirname, "picker-preload.js"), contextIsolation: true, sandbox: true, nodeIntegration: false },
    });
    pickerWin = pw;
    pw.setMenu(null);
    pw.webContents.on("did-finish-load", () => { pw.webContents.send("picker:list", items); pw.show(); });
    pw.on("closed", () => { pickerWin = null; if (pickerResolve) { pickerResolve(null); pickerResolve = null; } });
    pw.loadFile(path.join(__dirname, "picker.html"));
    pickerResolve = (v) => { pickerResolve = null; resolve(v); if (!pw.isDestroyed()) pw.destroy(); };
  });
  return id ? pickerById.get(id) || null : null;
}
// The picker asks for a fresh list every couple of seconds (minimised windows are not capturable, so users open them and they appear).
ipcMain.on("picker:refresh", async (e) => {
  if (!pickerWin || e.sender !== pickerWin.webContents) return;
  try { const l = await listSources(); if (pickerWin && !pickerWin.isDestroyed()) pickerWin.webContents.send("picker:list", l); } catch {}
});
ipcMain.on("picker:choose", (_e, id) => { if (pickerResolve) pickerResolve(typeof id === "string" ? id : null); });

let shareKind = null; // "screen" | "window" | null
ipcMain.on("share:kind", (e) => { e.returnValue = shareKind; });

function setupSession() {
  const ses = session.defaultSession;
  const allowed = new Set(["media", "display-capture", "fullscreen", "clipboard-sanitized-write", "speaker-selection"]);
  ses.setPermissionRequestHandler((wc, perm, cb, details) => cb(allowed.has(perm) && isOurs(details.requestingUrl || wc.getURL())));
  ses.setPermissionCheckHandler((wc, perm, origin) => allowed.has(perm) && isOurs(origin));
  ses.setDisplayMediaRequestHandler(async (req, cb) => {
    try {
      if (!isOurs(req.securityOrigin || (win && win.webContents.getURL()))) return cb({});
      const src = await pickSource();
      if (!src) { shareKind = null; return cb({}); }
      if (src.id.startsWith("screen:")) {
        shareKind = "screen";
        const d = screen.getAllDisplays().find((x) => String(x.id) === src.display_id) || screen.getPrimaryDisplay();
        ov.create(d, lastState);
      } else { shareKind = "window"; ov.destroy(); } // a window share has no overlay: the page shows a floating board instead
      cb({ video: src });
    } catch { cb({}); }
  }, { useSystemPicker: false });
}

// ---- main window ---------------------------------------------------------------------------------------------
function createWindow() {
  win = new BrowserWindow({
    width: 1280, height: 800, minWidth: 360, minHeight: 500, backgroundColor: "#0b0b0f", title: "Gerdham", show: false, icon: path.join(__dirname, "build", "icon.png"),
    titleBarStyle: "hidden", titleBarOverlay: { color: "#080A11", symbolColor: "#EDF0F8", height: 44 }, // page draws the title area; OS draws min/max/close
   
    webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false },
  });
  Menu.setApplicationMenu(null);
  win.once("ready-to-show", () => win.show());
  win.loadURL(pendingUrl || BASE.href); pendingUrl = null;
  win.webContents.on("did-fail-load", (_e, code, desc, url, isMain) => {
    if (!isMain || code === -3) return;
    win.loadFile(path.join(__dirname, "offline.html"), { query: { url: BASE.href, err: desc } });
  });
  win.webContents.on("will-navigate", (e, url) => { if (!isOurs(url) && !url.startsWith("file:")) { e.preventDefault(); if (/^https?:/.test(url)) shell.openExternal(url); } });
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url) && !isOurs(url)) shell.openExternal(url); return { action: "deny" }; });
  win.on("closed", () => { win = null; ov.destroy(); });
  // Page reload / navigation away ends any share, so drop the overlay.
  win.webContents.on("did-start-navigation", (_e, _u, inPlace, isMain) => { if (isMain && !inPlace) { lastState = null; ov.destroy(); } });
}
ipcMain.on("app:version", (e) => { e.returnValue = app.getVersion(); });
ipcMain.on("app:retry", () => { if (win) win.loadURL(BASE.href); });

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", (e, argv) => { const u = (argv || []).map(linkToUrl).find(Boolean); if (u) openLink(u); else if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(() => { setupSession(); createWindow(); });
  app.on("window-all-closed", () => app.quit());
  // No crash reports, no telemetry, no auto-update: nothing leaves for hosts other than the Gerdham server.
}
