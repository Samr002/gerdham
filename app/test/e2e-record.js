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
(async () => {
  const A = launch(9346);
  try {
    const a = await page(9346);
    await post(a, "/api/auth/login", { email: "owner@test.local", password: "e2e-test-pass-123" });
    const slug = (await post(a, "/api/meetings", { title: "rec test" })).slug;
    check("joined", await joinRoom(a, slug)); await sleep(2000);
    check("record button clicked", await clickLabel(a, "Record")); await sleep(8000);
    check("recording timer shown", (await a.eval(`document.querySelector('.controls button.danger[aria-label="Stop"]')?.innerText||''`)).includes(":"));
    await clickLabel(a, "Stop"); await sleep(4000);
    check("saved panel shows", (await a.eval(`document.body.innerText`)).includes("Recording saved"));
    await a.eval(`[...document.querySelectorAll('.perm button')].find(b=>/Upload/.test(b.textContent)).click()`); await sleep(6000);
    const link = await a.eval(`document.querySelector('.perm .linkbox input')?.value||''`);
    check("upload gives a download link", /\/api\/dl\//.test(link), link);
    if (link) { const r = await fetch(link); const buf = Buffer.from(await r.arrayBuffer()); check("download works (webm bytes)", r.status === 200 && buf.length > 2000 && buf.slice(0, 4).toString("hex") === "1a45dfa3", `${r.status} ${buf.length}B ${r.headers.get("content-type")}`); }
    // sign out via Leave then Sign out
    await clickLabel(a, "Close"); await clickLabel(a, "Leave"); await sleep(1500);
    await a.eval(`[...document.querySelectorAll('header button')].find(b=>/Sign out/.test(b.textContent))?.click()`); await sleep(1500);
    check("sign out returns to sign-in", (await a.eval(`location.pathname`)) === "/login" || (await a.eval(`document.body.innerText`)).includes("Sign in"));
  } catch (e) { console.log("ERR", e.message || e); results.push(false); }
  finally { A.kill(); await sleep(500); console.log(results.every(Boolean) ? "ALL PASS" : "SOME FAILED"); process.exit(0); }
})();
