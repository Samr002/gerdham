// Screenshots of the main screens through the Electron app (CDP). Usage: node test/shots.js <outDir>   (needs the temp e2e server on :8081)
const { spawn } = require("child_process"); const fs = require("fs"); const path = require("path");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = path.resolve(process.argv[2] || "shots"); fs.mkdirSync(out, { recursive: true });
const PORT = 9334;
function cdp(u) { const ws = new WebSocket(u); let id = 0; const pend = new Map(); ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
  const ready = new Promise((r) => (ws.onopen = r));
  const send = (method, params = {}) => new Promise((res) => { const i = ++id; pend.set(i, (m) => res(m.result)); ws.send(JSON.stringify({ id: i, method, params })); });
  return { ready, send, eval: async (x) => (await send("Runtime.evaluate", { expression: x, awaitPromise: true, returnByValue: true, userGesture: true }))?.result?.value };
}
const targets = async () => (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
(async () => {
  const app = spawn(require("../node_modules/electron"), [path.join(__dirname, ".."), `--remote-debugging-port=${PORT}`, "--use-fake-device-for-media-stream"], { env: { ...process.env, GERDHAM_URL: "http://localhost:8081" }, stdio: "ignore" });
  try {
    await sleep(4000);
    const pg = (await targets()).find((t) => t.type === "page"); const p = cdp(pg.webSocketDebuggerUrl); await p.ready;
    const shot = async (name, w, h, mobile) => { await p.send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: !!mobile }); await sleep(900);
      const r = await p.send("Page.captureScreenshot", { format: "png" }); fs.writeFileSync(path.join(out, name + ".png"), Buffer.from(r.data, "base64")); console.log("shot", name); };
    await p.eval(`localStorage.setItem('lang','en'); location.href='/login'`); await sleep(2000);
    await shot("01-login", 1280, 800);
    await p.eval(`fetch('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'owner@test.local',password:'e2e-test-pass-123'})}).then(r=>r.status)`);
    const slug = await p.eval(`fetch('/api/meetings',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({title:'Weekly planning'})}).then(r=>r.json()).then(j=>j.slug)`);
    await p.eval(`fetch('/api/meetings',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({title:'جلسهٔ طراحی'})})`);
    await p.eval(`location.href='/'`); await sleep(2000); await shot("02-home", 1280, 800); await shot("03-home-phone", 390, 800, true);
    await p.eval(`localStorage.setItem('lang','fa'); location.href='/'`); await sleep(2000); await shot("04-home-fa", 1280, 800);
    await p.eval(`localStorage.setItem('lang','en'); location.href='/m/${slug}'`); await sleep(2500); await shot("05-lobby", 1280, 800); await shot("06-lobby-phone", 390, 800, true);
    await p.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    await p.eval(`[...document.querySelectorAll('button')].find(b=>/join|ورود/i.test(b.textContent)&&b.classList.contains('primary')).click()`); await sleep(6000);
    await shot("07-room", 1280, 800); await shot("08-room-phone", 390, 800, true);
    if (process.env.EXTRA) await process.env.EXTRA.split(",").reduce(async (a, n) => { await a; await p.eval(process.env["X_" + n]); await sleep(1000); await shot("09-" + n, 1280, 800); }, Promise.resolve());
  } catch (e) { console.log("ERR", e.message || e); } finally { app.kill(); await sleep(400); process.exit(0); }
})();
