// Screenshot as a plain browser would see it (no desktop bridge). Usage: electron test/browser-shot.js <out.png> [path]
const { app, BrowserWindow } = require("electron"); const fs = require("fs");
app.whenReady().then(async () => {
  const w = new BrowserWindow({ width: 1280, height: 900, show: false });
  await w.loadURL("http://localhost:8081/login");
  await w.webContents.executeJavaScript(`fetch('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'owner@test.local',password:'e2e-test-pass-123'})}).then(r=>r.status)`);
  await w.loadURL("http://localhost:8081" + (process.argv[3] || "/")); await new Promise((r) => setTimeout(r, 2500));
  fs.writeFileSync(process.argv[2], (await w.webContents.capturePage()).toPNG()); app.exit(0);
});
