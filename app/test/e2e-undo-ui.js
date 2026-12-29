// Two app instances (owner + invited member) in one meeting: chat, hand, reaction, people panel, speaker view. Fake camera/mic.
const { spawn } = require("child_process"); const fs = require("fs"); const path = require("path"); const os = require("os");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = path.resolve(process.argv[2] || path.join(__dirname, ".tmp/shots2")); fs.mkdirSync(out, { recursive: true });
const results = []; const check = (n, ok, x = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${n} ${x}`); };
function cdp(u) { const ws = new WebSocket(u); let id = 0; const pend = new Map(); ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
  const ready = new Promise((r) => (ws.onopen = r)); const send = (method, params = {}) => new Promise((res) => { const i = ++id; pend.set(i, (m) => res(m.result)); ws.send(JSON.stringify({ id: i, method, params })); });
  return { ready, send, eval: async (x) => (await send("Runtime.evaluate", { expression: x, awaitPromise: true, returnByValue: true, userGesture: true }))?.result?.value }; }
const launch = (port) => spawn(process.env.APP_EXE || require("../node_modules/electron"), [...(process.env.APP_EXE ? [] : [path.join(__dirname, "..")]), `--remote-debugging-port=${port}`, "--use-fake-device-for-media-stream", `--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), "gerd-"))}`], { env: { ...process.env, GERDHAM_URL: "http://localhost:8081" }, stdio: "ignore" });
async function page(port) { for (let i = 0; i < 60; i++) { try { const t = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((x) => x.type === "page" && x.url.startsWith("http://localhost:8081")); if (t) { await sleep(1500); const c = cdp(t.webSocketDebuggerUrl); await c.ready; return c; } } catch {} await sleep(500); } throw new Error("no page " + port); }
const J = (o) => JSON.stringify(o);
const post = (p, path, body) => p.eval(`fetch('${path}',{method:'POST',headers:{'Content-Type':'application/json'},body:${J(J(body))}}).then(r=>r.json().catch(()=>({})))`);
const joinRoom = async (p, slug) => { await p.eval(`location.href='/m/${slug}'`); await sleep(2500); await p.eval(`[...document.querySelectorAll('button.primary')].find(b=>b.classList.contains('bigjoin')).click()`); for (let i = 0; i < 40; i++) { if (await p.eval(`(()=>{const b=[...document.querySelectorAll('.controls button')].find(b=>b.textContent.includes('Share'));return !!b&&!b.disabled})()`)) return true; await sleep(500); } return false; };
const clickLabel = (p, label) => p.eval(`(async()=>{const f=()=>[...document.querySelectorAll('.controls button')].find(b=>b.getAttribute('aria-label')===${J(label)});let b=f();if(!b){const m=document.querySelector('.controls button[aria-label="More"]');if(m){m.click();await new Promise(r=>setTimeout(r,150));b=f()}}if(b)b.click();return !!b})()`);
const mouse = (p, type, x, y) => p.send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1 });
(async () => {
  const A = launch(9353), B = launch(9354);
  try {
    const a = await page(9353), b = await page(9354);
    await post(a, "/api/auth/login", { email: "owner@test.local", password: "e2e-test-pass-123" });
    const inv = await post(a, "/api/admin/invites", { email: null }); const token = new URL(inv.link).searchParams.get("token");
    await post(b, `/api/invites/${token}/accept`, { name: "Sara", password: "member-pass-123", email: `m${Date.now()}@test.local` });
    const slug = (await post(a, "/api/meetings", { title: "Undo" })).slug;
    check("owner joined", await joinRoom(a, slug));
    const bid = await b.eval(`fetch('/api/auth/me').then(r=>r.json()).then(j=>j.user.id)`);
    check("member joined", await joinRoom(b, slug));
    await a.eval(`window.Lws=new WebSocket('ws://'+location.host+'/api/meetings/${slug}/ws');window.L=[];Lws.onmessage=(e)=>L.push(JSON.parse(e.data));new Promise(r=>Lws.onopen=r)`); await sleep(500);
    await a.eval(`Lws.send(${J(J({ t: "grant", user: bid, on: true }))})`); await sleep(500);
    await clickLabel(a, "Share screen"); let pk = null; for (let i = 0; i < 20 && !pk; i++) { pk = (await (await fetch("http://127.0.0.1:9353/json")).json()).find((t) => t.url.includes("picker.html")); await sleep(300); }
    const pc = cdp(pk.webSocketDebuggerUrl); await pc.ready; await sleep(800); await pc.eval(`document.querySelector('.it').click();document.querySelector('#ok').click()`); await sleep(4000);
    check("member sees owner's screen tile with undo buttons", await b.eval(`!!document.querySelector('.annbar button[title="Ctrl+Z"]')`));
    const box = await b.eval(`(()=>{const r=document.querySelector('.ann').getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height}})()`);
    const draw = async (y) => { await mouse(b, "mousePressed", box.x + box.w * 0.2, box.y + box.h * y); for (let i = 1; i <= 8; i++) { await mouse(b, "mouseMoved", box.x + box.w * (0.2 + i * 0.05), box.y + box.h * y); await sleep(30); } await mouse(b, "mouseReleased", box.x + box.w * 0.6, box.y + box.h * y); await sleep(500); };
    await draw(0.3); await draw(0.6);
    const strokes = () => a.eval(`new Set(L.filter(m=>m.t==='stroke').map(m=>m.id)).size`);
    const dels = () => a.eval(`L.filter(m=>m.t==='stroke_del').length`);
    check("two strokes drawn by member arrive", (await strokes()) === 2, String(await strokes()));
    await b.send("Input.dispatchKeyEvent", { type: "keyDown", key: "z", code: "KeyZ", modifiers: 2, windowsVirtualKeyCode: 90 }); await b.send("Input.dispatchKeyEvent", { type: "keyUp", key: "z", code: "KeyZ", modifiers: 2, windowsVirtualKeyCode: 90 }); await sleep(600);
    check("Ctrl+Z removes the last stroke for everyone", (await dels()) === 1, String(await dels()));
    await b.eval(`document.querySelector('.annbar button[title="Ctrl+Y"]').click()`); await sleep(700);
    check("redo re-sends the stroke", (await a.eval(`L.filter(m=>m.t==='stroke').length`)) >= 3 && (await dels()) === 1);
    const before = await a.eval(`L.length`);
    await b.send("Input.dispatchMouseEvent", { type: "mousePressed", x: box.x + box.w * 0.2, y: box.y + box.h * 0.2, button: "left", buttons: 1, clickCount: 1, modifiers: 8 });
    for (let i = 1; i <= 6; i++) { await b.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: box.x + box.w * (0.2 + i * 0.1), y: box.y + box.h * (0.2 + (i % 2) * 0.1 + i * 0.05), button: "left", buttons: 1, modifiers: 8 }); await sleep(30); }
    await b.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: box.x + box.w * 0.8, y: box.y + box.h * 0.5, button: "left", buttons: 0, clickCount: 1, modifiers: 8 }); await sleep(700);
    const ls = await a.eval(`(()=>{const m=L.slice(${before}).filter(m=>m.t==='stroke');return {n:m.length,pts:m.flatMap(x=>x.pts)}})()`);
    check("Shift draws a straight line (start + end only)", ls.pts.length === 2, JSON.stringify(ls));
    await b.eval(`[...document.querySelectorAll('.annbar button')].find(b=>/Clear mine|پاک/.test(b.textContent)).click()`); await sleep(600);
    check("Clear mine broadcasts", await a.eval(`L.some(m=>m.t==='clear_user')`));
    await b.send("Page.captureScreenshot", {}).then((r) => fs.writeFileSync(path.join(out, "undo-ui.png"), Buffer.from(r.data, "base64")));
  } catch (e) { console.log("ERROR", e); results.push(false); }
  finally { [A, B].forEach((p) => p.kill()); console.log(results.every(Boolean) ? "ALL PASS" : "SOME FAILED"); process.exit(results.every(Boolean) ? 0 : 1); }
})();
