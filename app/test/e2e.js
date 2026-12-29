// End-to-end on the local dev stack: app -> login -> meeting -> share screen -> a stroke arrives over the meeting WebSocket -> overlay draws it.
// Needs: local API on :8080 + LiveKit dev + `node dev-web.mjs`. Run: node test/e2e.js
const { spawn } = require("child_process"); const fs = require("fs"); const path = require("path");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const env = { GERDHAM_OWNER_EMAIL: "owner@test.local", GERDHAM_OWNER_PASSWORD: "e2e-test-pass-123" }; // throwaway account of the temp e2e server (test/.tmp), see README
const results = []; const check = (n, ok, x = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${n} ${x}`); };
const PORT = 9333;

function cdp(wsUrl) {
  const ws = new WebSocket(wsUrl); let id = 0; const pend = new Map();
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (process.env.DEBUG && (m.method === 'Runtime.consoleAPICalled' || m.method==='Log.entryAdded')) console.log('  [console]', JSON.stringify(m.params).slice(0, 300)); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
  const ready = new Promise((r) => (ws.onopen = () => { ws.send(JSON.stringify({ id: 9999, method: 'Runtime.enable' })); ws.send(JSON.stringify({ id: 9998, method: 'Log.enable' })); r(); }));
  return { ready, close: () => ws.close(), eval: (expr) => new Promise((res, rej) => { const i = ++id; setTimeout(() => rej(new Error('cdp eval timeout: ' + expr.slice(0, 60))), 10000); pend.set(i, (m) => (m.result?.exceptionDetails ? rej(new Error(JSON.stringify(m.result.exceptionDetails.exception?.description || m.result.exceptionDetails))) : res(m.result?.result?.value))); ws.send(JSON.stringify({ id: i, method: "Runtime.evaluate", params: { expression: expr, awaitPromise: true, returnByValue: true, userGesture: true } })); }) };
}
const targets = async () => (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
async function waitTarget(pred, ms = 20000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { const t = (await targets()).find(pred); if (t) return t; } catch {} await sleep(300); } return null; }

(async () => {
  const electron = require("../node_modules/electron");
  const app = spawn(process.env.APP_EXE || electron, [...(process.env.APP_EXE ? [] : [path.join(__dirname, "..")]), `--remote-debugging-port=${PORT}`, "--use-fake-device-for-media-stream"], { env: { ...process.env, GERDHAM_URL: "http://localhost:8081" }, stdio: "ignore" });
  try {
    const page = await waitTarget((t) => t.type === "page" && t.url.startsWith("http://localhost:8081"));
    check("app window loads the web client", !!page); if (!page) throw 0;
    await sleep(2000); const p = cdp(page.webSocketDebuggerUrl); await p.ready;
    check("preload bridge present (gerdhamDesktop)", (await p.eval("typeof window.gerdhamDesktop?.overlay")) === "function");
    const login = await p.eval(`fetch('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:${JSON.stringify(env.GERDHAM_OWNER_EMAIL)},password:${JSON.stringify(env.GERDHAM_OWNER_PASSWORD)}})}).then(r=>r.status)`);
    check("login (local dev account)", login === 200, String(login)); if (login !== 200) throw 0;
    const slug = await p.eval(`fetch('/api/meetings',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({title:'overlay e2e'})}).then(r=>r.json()).then(j=>j.slug)`);
    await p.eval(`location.href='/m/${slug}'`); await sleep(2500);
    const p2 = cdp((await waitTarget((t) => t.type === "page" && t.url.includes("/m/" + slug))).webSocketDebuggerUrl); await p2.ready;
    // lobby may need a Join click
    await p2.eval(`(()=>{const b=[...document.querySelectorAll('button')].find(b=>/join|ورود|پیوستن/i.test(b.textContent));if(b)b.click();return !!b})()`); await sleep(5000);
    const hasControls = await p2.eval(`!!document.querySelector('.controls')`);
    check("in the room", hasControls); if (!hasControls) throw 0;
    let clicked = false;
    for (let i = 0; i < 40 && !clicked; i++) { clicked = await p2.eval(`(()=>{const b=[...document.querySelectorAll('.controls button')].find(b=>(b.getAttribute('aria-label')||'').match(/Share screen|Stop sharing/));if(b&&!b.disabled){b.click();return true}return false})()`); if (!clicked) await sleep(500); }
    if (!clicked) console.log("page text:", await p2.eval("document.body.innerText.slice(0,300)"));
    check("share-screen button clicked", clicked);
    const pk = await waitTarget((t) => t.url.includes("picker.html"), 10000); check("picker shown", !!pk);
    if (pk) { const pc = cdp(pk.webSocketDebuggerUrl); await pc.ready; await sleep(800); await pc.eval(`document.querySelector('.it').click();document.querySelector('#ok').click()`); }
    const ovT = await waitTarget((t) => t.url.endsWith("overlay.html"), 15000);
    check("overlay window created when sharing starts", !!ovT); if (!ovT) throw 0;
    const o = cdp(ovT.webSocketDebuggerUrl); await o.ready;
    // Another participant draws: send a stroke over the meeting WebSocket.
    const wsr = await p2.eval(`new Promise((res)=>{setTimeout(()=>res('timeout'),6000);const s=new WebSocket('ws://'+location.host+'/api/meetings/${slug}/ws');s.onerror=()=>res('wserror');s.onclose=(e)=>res('closed '+e.code);s.onopen=()=>{s.send(JSON.stringify({t:'note',id:'n1',x:0.6,y:0.7,text:'hello from e2e'}));s.send(JSON.stringify({t:'stroke',id:'s1',color:'#ff0000',width:6,pts:[[0.2,0.3],[0.8,0.3]]}));setTimeout(()=>{s.close();res(1)},500)}})`);
    console.log('ws result:', wsr);
    await sleep(1500);
    const px = await o.eval(`(()=>{const c=document.getElementById('c'),g=c.getContext('2d');const d=g.getImageData(Math.floor(c.width*0.5),Math.floor(c.height*0.3),1,1).data;const n=document.querySelector('.note');return {rgba:[...d],note:n&&n.textContent,w:innerWidth,h:innerHeight}})()`);
    check("overlay shows the stroke at normalized position", px.rgba[0] > 200 && px.rgba[3] > 200, JSON.stringify(px));
    check("overlay shows the note", /hello from e2e/.test(px.note || ""));
    // Stop sharing -> overlay goes away.
    await p2.eval(`(()=>{const b=[...document.querySelectorAll('.controls button')].find(b=>(b.getAttribute('aria-label')||'').match(/Share screen|Stop sharing/));b.click()})()`); await sleep(2500);
    const gone = !(await targets()).some((t) => t.url.endsWith("overlay.html"));
    check("overlay removed when sharing stops", gone);
  } catch (e) { if (e) console.log("ERR", e.message || e); results.push(false); }
  finally { app.kill(); await sleep(500); console.log(results.every(Boolean) ? "ALL PASS" : "SOME FAILED"); process.exit(results.every(Boolean) ? 0 : 1); }
})();
