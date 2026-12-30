// After `vite build`: write .gz copies next to compressible files so nginx can serve them with `gzip_static on` (no CPU per request on the 1-CPU server).
import { readdirSync, statSync, readFileSync, writeFileSync } from "node:fs"; import { join } from "node:path"; import { gzipSync, constants } from "node:zlib";
const walk = (d) => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
let n = 0, a = 0, b = 0;
for (const p of walk("dist")) {
  if (!/\.(js|css|html|svg|json|wasm|map)$/.test(p) || statSync(p).size < 1024) continue;
  const raw = readFileSync(p), gz = gzipSync(raw, { level: constants.Z_BEST_COMPRESSION });
  if (gz.length < raw.length * 0.9) { writeFileSync(p + ".gz", gz); n++; a += raw.length; b += gz.length; }
}
console.log(`precompressed ${n} files: ${(a / 1048576).toFixed(1)} MB -> ${(b / 1048576).toFixed(1)} MB`);
