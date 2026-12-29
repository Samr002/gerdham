// Opens the app against the configured (live) URL and reports what loaded. No login.
const { spawn } = require("child_process"); const path = require("path");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const app = spawn(process.env.APP_EXE || require("../node_modules/electron"), [...(process.env.APP_EXE ? [] : [path.join(__dirname, "..")]), "--remote-debugging-port=9350"], { stdio: "ignore" });
  try {
    await sleep(8000);
    const t = (await (await fetch("http://127.0.0.1:9350/json")).json()).find((x) => x.type === "page");
    const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
    const ev = (e) => new Promise((res) => { ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id === 1) res(d.result.result.value); }; ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: e, returnByValue: true } })); });
    console.log(JSON.stringify({ url: t.url, bridge: await ev("typeof window.gerdhamDesktop?.overlay"), desktopClass: await ev("document.body.classList.contains('desktop')"), h1: await ev("document.querySelector('h1')?.innerText") }));
  } catch (e) { console.log("ERR", e.message); } finally { app.kill(); process.exit(0); }
})();
