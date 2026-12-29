// Proves, on this machine: (1) overlay covers the display exactly, (2) it is NOT in screen capture, (3) it IS visible on screen
// (control: with capture protection off the same capture contains it), (4) drawing positions map normalized -> pixels.
const { app, BrowserWindow, desktopCapturer, screen } = require("electron");
const ov = require("../overlay-win");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, extra = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name} ${extra}`); };

async function grab(display) {
  const px = { width: Math.round(display.size.width * display.scaleFactor), height: Math.round(display.size.height * display.scaleFactor) };
  const srcs = await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: px });
  const s = srcs.find((x) => x.display_id === String(display.id)) || srcs[0];
  const img = s.thumbnail, size = img.getSize(), bmp = img.toBitmap(); // BGRA
  const at = (nx, ny) => { const x = Math.min(size.width - 1, Math.floor(nx * size.width)), y = Math.min(size.height - 1, Math.floor(ny * size.height)); const o = (y * size.width + x) * 4; return { r: bmp[o + 2], g: bmp[o + 1], b: bmp[o], a: bmp[o + 3] }; };
  return { at, size };
}
const near = (c, r, g, b, t = 40) => Math.abs(c.r - r) < t && Math.abs(c.g - g) < t && Math.abs(c.b - b) < t;

app.whenReady().then(async () => {
  const displays = screen.getAllDisplays();
  console.log("displays:", displays.map((d) => `${d.id} ${JSON.stringify(d.bounds)} x${d.scaleFactor}`).join(" | "));
  for (const d of displays) {
    console.log(`--- display ${d.id}`);
    const bg = new BrowserWindow({ x: d.bounds.x, y: d.bounds.y, width: d.bounds.width, height: d.bounds.height, frame: false, skipTaskbar: true, show: false, backgroundColor: "#0000ff" });
    bg.loadURL("data:text/html,<body style='margin:0;background:%230000ff'></body>"); bg.setBounds(d.bounds); bg.show(); bg.setAlwaysOnTop(true, "floating");
    const state = { me: 1, names: { 2: "Ali" }, notes: [], strokes: [{ id: "a", u: 2, color: "#ff0000", width: 40, pts: [[0.1, 0.25], [0.9, 0.25]] }, { id: "b", u: 2, color: "#ff0000", width: 40, pts: [[0.25, 0.1], [0.25, 0.9]] }] };
    await sleep(600);
    ov.create(d, state); await sleep(1500);
    const w = ov.win(), b = w.getBounds();
    check("overlay bounds == display bounds", b.x === d.bounds.x && b.y === d.bounds.y && b.width === d.bounds.width && b.height === d.bounds.height, JSON.stringify(b));
    check("overlay not focusable", w.isFocusable() === false);
    check("overlay always on top", w.isAlwaysOnTop());
    // Pixels: stroke A crosses (0.5, 0.25), stroke B crosses (0.25, 0.5); background is blue.
    let cap = await grab(d);
    check("capture: blank spot is blue (backdrop ok)", near(cap.at(0.6, 0.6), 0, 0, 255), JSON.stringify(cap.at(0.6, 0.6)));
    check("capture: stroke NOT visible with protection on (A)", near(cap.at(0.5, 0.25), 0, 0, 255), JSON.stringify(cap.at(0.5, 0.25)));
    check("capture: stroke NOT visible with protection on (B)", near(cap.at(0.25, 0.5), 0, 0, 255), JSON.stringify(cap.at(0.25, 0.5)));
    w.setContentProtection(false); await sleep(800);
    cap = await grab(d);
    check("control: stroke visible when protection off (A)", near(cap.at(0.5, 0.25), 255, 0, 0), JSON.stringify(cap.at(0.5, 0.25)));
    check("control: stroke position correct (B at x=.25,y=.5)", near(cap.at(0.25, 0.5), 255, 0, 0), JSON.stringify(cap.at(0.25, 0.5)));
    check("control: off the stroke stays blue", near(cap.at(0.5, 0.5), 0, 0, 255), JSON.stringify(cap.at(0.5, 0.5)));
    ov.destroy(); bg.destroy(); await sleep(300);
  }
  const ok = results.every(Boolean); console.log(ok ? "ALL PASS" : "SOME FAILED"); app.exit(ok ? 0 : 1);
});
