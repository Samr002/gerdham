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
  const A = launch(9341), B = launch(9342);
  try {
    const a = await page(9341), b = await page(9342);
    await post(a, "/api/auth/login", { email: "owner@test.local", password: "e2e-test-pass-123" });
    const inv = await post(a, "/api/admin/invites", { email: null }); const token = new URL(inv.link).searchParams.get("token");
    const email = `m${Date.now()}@test.local`;
    const reg = await post(b, `/api/invites/${token}/accept`, { name: "Sara", password: "member-pass-123", email });
    check("member registered via invite", !!reg.user);
    const slug = (await post(a, "/api/meetings", { title: "Feature test" })).slug;
    const [ja, jb] = await Promise.all([joinRoom(a, slug), joinRoom(b, slug)]);
    check("both joined the room", ja && jb);
    await sleep(2500);
    await clickLabel(a, "Chat"); await clickLabel(b, "Chat"); await sleep(500);
    await a.eval(`(()=>{const i=document.querySelector('.chatin input');const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;set.call(i,'salam from owner');i.dispatchEvent(new Event('input',{bubbles:true}));i.form.requestSubmit();})()`); await sleep(1200);
    check("chat: member receives owner's message", (await b.eval(`document.querySelector('.chatlist').innerText`)).includes("salam from owner"));
    await clickLabel(b, "Raise hand"); await sleep(1000);
    check("raise hand: owner sees hand badge", (await a.eval(`document.querySelectorAll('.handbadge').length`)) >= 1);
    await clickLabel(b, "React"); await b.eval(`document.querySelector('.reactbar button').click()`); await sleep(700);
    check("reaction: owner sees it", (await a.eval(`document.querySelectorAll('.rx').length`)) >= 1);
    await clickLabel(a, "People"); await sleep(500);
    check("people panel lists both", (await a.eval(`document.querySelectorAll('.prow').length`)) === 2);
    check("quality indicator shown", (await a.eval(`document.querySelectorAll('.qual').length`)) >= 1);
    await a.send("Page.captureScreenshot", {}).then((r) => fs.writeFileSync(path.join(out, "room-people.png"), Buffer.from(r.data, "base64")));
    await clickLabel(a, "People"); await clickLabel(a, "Speaker view"); await sleep(800);
    check("speaker view: focus tile + strip", (await a.eval(`!!document.querySelector('.focus .tile') && !!document.querySelector('.strip')`)));
    await a.send("Page.captureScreenshot", {}).then((r) => fs.writeFileSync(path.join(out, "room-speaker.png"), Buffer.from(r.data, "base64")));
    await a.eval(`window.dispatchEvent(new KeyboardEvent('keydown',{key:'g'}))`); await sleep(600);
    check("shortcut G toggles view", (await a.eval(`!document.querySelector('.focus')`)));
    await b.eval(`window.dispatchEvent(new KeyboardEvent('keydown',{key:'c'}))`); await sleep(300);
    check("shortcut C toggles chat", (await b.eval(`!document.querySelector('.side')`)));
  } catch (e) { console.log("ERR", e.message || e); results.push(false); }
  finally { A.kill(); B.kill(); await sleep(500); console.log(results.every(Boolean) ? "ALL PASS" : "SOME FAILED"); process.exit(0); }
})();
