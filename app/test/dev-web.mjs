// Serves the web client from source on :5174 (not touching web/dist), proxying /api (incl. WebSocket) to the local server on :8080.
import { pathToFileURL } from "node:url"; import path from "node:path";
const web = path.resolve(import.meta.dirname, "../../web");
const { createServer } = await import(pathToFileURL(path.join(web, "node_modules/vite/dist/node/index.js")).href);
const react = (await import(pathToFileURL(path.join(web, "node_modules/@vitejs/plugin-react/dist/index.js")).href)).default;
const s = await createServer({ root: web, configFile: false, plugins: [react()], server: { port: 5174, strictPort: true, proxy: { "/api": { target: "http://127.0.0.1:8081", ws: true } } } });
await s.listen(); console.log("web dev on 5174");
