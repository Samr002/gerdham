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
    await post(b, `/api/meetings/${slug}/join`, {});
    // raw WS clients living in the pages
    const mk = (p, name) => p.eval(`(()=>{window.${name}=[];const s=new WebSocket('ws://'+location.host+'/api/meetings/${slug}/ws');window.${name}ws=s;s.onmessage=(e)=>window.${name}.push(JSON.parse(e.data));return new Promise(r=>s.onopen=()=>r(1))})()`);
    await mk(a, "L"); await mk(b, "L"); await sleep(500);
    const snd = (p, name, m) => p.eval(`${name}ws.send(${J(J(m))})`);
    const seen = (p, f) => p.eval(`window.L.some(${f})`);
    await snd(a, "L", { t: "grant", user: bid, on: true }); await sleep(600);
    await snd(b, "L", { t: "stroke", id: "bs1", color: "#f00", width: 3, pts: [[0.1, 0.1], [0.2, 0.2]] });
    await snd(b, "L", { t: "stroke", id: "bs2", color: "#f00", width: 3, pts: [[0.3, 0.3], [0.4, 0.4]] });
    await snd(b, "L", { t: "note", id: "bn1", x: 0.5, y: 0.5, text: "hi" }); await sleep(600);
    await snd(a, "L", { t: "stroke", id: "as1", color: "#00f", width: 3, pts: [[0.6, 0.6], [0.7, 0.7]] }); await sleep(400);
    check("member's stroke reaches owner", await seen(a, "m=>m.t==='stroke'&&m.id==='bs1'"));
    await snd(b, "L", { t: "stroke_del", id: "as1" }); await sleep(500);
    check("member cannot delete owner's stroke", !(await seen(a, "m=>m.t==='stroke_del'")) && !(await seen(b, "m=>m.t==='stroke_del'")));
    await snd(b, "L", { t: "stroke_del", id: "bs1" }); await sleep(500);
    check("member deletes own stroke (owner told)", await seen(a, "m=>m.t==='stroke_del'&&m.id==='bs1'"));
    await snd(b, "L", { t: "clear_mine" }); await sleep(500);
    check("clear_mine broadcast to owner", await seen(a, `m=>m.t==='clear_user'&&m.u===${bid}`));
    await mk(a, "L2"); await sleep(600);
    const snap = await a.eval(`window.L2.find(m=>m.t==='snapshot')`);
    check("snapshot: only owner's stroke left, member's note gone", snap && snap.strokes.length === 1 && snap.strokes[0].id === "as1" && snap.notes.length === 0, JSON.stringify([snap?.strokes?.length, snap?.notes?.length]));
    await snd(b, "L", { t: "stroke", id: "bs3", color: "#f00", width: 3, pts: [[0.3, 0.3]] }); await sleep(400);
    await snd(a, "L", { t: "stroke_del", id: "bs3" }); await sleep(500);
    check("host deletes member's stroke", await b.eval(`window.L.some(m=>m.t==='stroke_del'&&m.id==='bs3')`));

    // picker window in the app: click Share, picker shows screens and windows
    await clickLabel(a, "Share screen"); await sleep(300);
    let pick = null; for (let i = 0; i < 20 && !pick; i++) { pick = (await (await fetch("http://127.0.0.1:9353/json")).json()).find((t) => t.url.includes("picker.html")); await sleep(300); }
    check("share opens the picker window", !!pick);
    if (pick) {
      const pc = cdp(pick.webSocketDebuggerUrl); await pc.ready;
      const info = await pc.eval(`(()=>({tabs:[...document.querySelectorAll('.tabs button')].map(b=>b.textContent),screens:document.querySelectorAll('.it').length}))()`);
      check("picker lists >=1 screen", info.screens >= 1, JSON.stringify(info));
      await pc.eval(`document.querySelector('#tW').click()`); await sleep(200);
      const wins = await pc.eval(`document.querySelectorAll('.it').length`);
      check("picker lists windows tab", wins >= 1, String(wins));
      // choose a window share
      await pc.eval(`document.querySelector('.it').click(); document.querySelector('#ok').click()`); await sleep(2500);
      const kind = await a.eval(`window.gerdhamDesktop.shareKind()`);
      check("window share: kind=window", kind === "window", String(kind));
      check("window share: floating-board button offered", await a.eval(`!!document.querySelector('.controls button[aria-label=\"Floating board\"]') || document.body.innerText.includes('sharing a window')`));
      check("self tile is a status card, not black board", await a.eval(`!!document.querySelector('.selfcard')`));
      check("window share: live picture of the window shown (not offscreen)", await a.eval(`!!document.querySelector('.tile.screen:not(.offscreen) video')`));
      await a.send("Page.captureScreenshot", {}).then((r) => fs.writeFileSync(path.join(out, "selfshare.png"), Buffer.from(r.data, "base64")));
      await a.eval(`document.querySelector('.selfcard button.danger').click()`); await sleep(1500);
      check("stop button ends the share", await a.eval(`!document.querySelector('.selfcard')`));
    }
  } catch (e) { console.log("ERROR", e); results.push(false); }
  finally { [A, B].forEach((p) => p.kill()); console.log(results.every(Boolean) ? "ALL PASS" : "SOME FAILED"); process.exit(results.every(Boolean) ? 0 : 1); }
})();
