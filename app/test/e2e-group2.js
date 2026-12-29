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
  const A = launch(9343), B = launch(9344);
  try {
    const a = await page(9343), b = await page(9344);
    await post(a, "/api/auth/login", { email: "owner@test.local", password: "e2e-test-pass-123" });
    const inv = await post(a, "/api/admin/invites", { email: null }); const token = new URL(inv.link).searchParams.get("token");
    await post(b, `/api/invites/${token}/accept`, { name: "Sara", password: "member-pass-123", email: `m${Date.now()}@test.local` });
    const when = Math.floor(Date.now() / 1000) + 86400;
    const slug = (await post(a, "/api/meetings", { title: "Group2", scheduled_at: when })).slug;
    const info = await a.eval(`fetch('/api/meetings/${slug}').then(r=>r.json())`);
    check("schedule stored and returned", info.scheduled_at === when && info.is_main_host === true);
    // passcode
    await post(a, `/api/meetings/${slug}/settings`, { passcode: "4321" });
    const j0 = await post(b, `/api/meetings/${slug}/join`, {}); const j1 = await post(b, `/api/meetings/${slug}/join`, { passcode: "nope" }); const j2 = await post(b, `/api/meetings/${slug}/join`, { passcode: "4321" });
    check("passcode: required / wrong / right", j0.error === "passcode_required" && j1.error === "wrong_passcode" && !!j2.token, JSON.stringify([j0.error, j1.error, !!j2.token]));
    // lock
    await post(a, `/api/meetings/${slug}/settings`, { locked: true });
    check("lock: member refused", (await post(b, `/api/meetings/${slug}/join`, { passcode: "4321" })).error === "meeting_locked");
    await post(a, `/api/meetings/${slug}/settings`, { locked: false, passcode: "", waiting_room: true });
    // waiting room through the UI
    const ja = await joinRoom(a, slug);
    check("owner joined", ja);
    await b.eval(`location.href='/m/${slug}'`); await sleep(2500);
    await b.eval(`document.querySelector('button.bigjoin').click()`); await sleep(2500);
    check("member sees waiting state", (await b.eval(`document.body.innerText`)).includes("Waiting for the host"));
    await sleep(3500);
    check("owner sees waiting banner", (await a.eval(`!!document.querySelector('.waitbanner')`)));
    await a.send("Page.captureScreenshot", {}).then((r) => fs.writeFileSync(path.join(out, "waiting-banner.png"), Buffer.from(r.data, "base64")));
    await a.eval(`document.querySelector('.waitbanner button.ok').click()`); await sleep(5000);
    check("member admitted into the room", await b.eval(`!!document.querySelector('.controls')`));
    // cohost
    await sleep(1500);
    await post(a, `/api/meetings/${slug}/cohost`, { user_id: (await b.eval(`fetch('/api/auth/me').then(r=>r.json()).then(j=>j.user.id)`)), on: true });
    const mi = await b.eval(`fetch('/api/meetings/${slug}').then(r=>r.json())`);
    check("co-host: member is moderator but not main host", mi.is_host === true && mi.is_main_host === false && Array.isArray(mi.waiting));
    // whiteboard
    await clickLabel(a, "Whiteboard"); await sleep(1200);
    check("whiteboard opens for everyone", await b.eval(`!!document.querySelector('.wbcanvas')`));
    const box = await a.eval(`(()=>{const r=document.querySelector('.wbcanvas').getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height}})()`);
    await mouse(a, "mousePressed", box.x + box.w * 0.2, box.y + box.h * 0.5);
    for (let i = 1; i <= 12; i++) { await mouse(a, "mouseMoved", box.x + box.w * (0.2 + i * 0.05), box.y + box.h * 0.5); await sleep(30); }
    await mouse(a, "mouseReleased", box.x + box.w * 0.8, box.y + box.h * 0.5); await sleep(1200);
    const dark = await b.eval(`(()=>{const c=document.querySelector('.wbcanvas');const g=c.getContext('2d');const d=g.getImageData(0,0,c.width,c.height).data;let n=0;for(let i=0;i<d.length;i+=4){if(d[i]<80&&d[i+1]<80&&d[i+2]<80&&d[i+3]>200)n++}return n})()`);
    check("whiteboard stroke reaches the other person", dark > 50, String(dark));
    await a.send("Page.captureScreenshot", {}).then((r) => fs.writeFileSync(path.join(out, "whiteboard.png"), Buffer.from(r.data, "base64")));
    await clickLabel(a, "Whiteboard"); await sleep(600);
    // blur
    await clickLabel(a, "Settings"); await sleep(300);
    await a.eval(`[...document.querySelectorAll('.perm label.chk')].find(l=>l.textContent.includes('Blur')).querySelector('input').click()`);
    await sleep(12000);
    const fx = await a.eval(`document.querySelector('.perm .hint:last-child')?.innerText || ''`);
    const blurOn = await a.eval(`[...document.querySelectorAll('.perm label.chk')].find(l=>l.textContent.includes('Blur')).querySelector('input').checked`);
    check("background blur stays on without error", blurOn && !/Could not/.test(fx), fx);
    await a.send("Page.captureScreenshot", {}).then((r) => fs.writeFileSync(path.join(out, "blur.png"), Buffer.from(r.data, "base64")));
  } catch (e) { console.log("ERR", e.message || e); results.push(false); }
  finally { A.kill(); B.kill(); await sleep(500); console.log(results.every(Boolean) ? "ALL PASS" : "SOME FAILED"); process.exit(0); }
})();
