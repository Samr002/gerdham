// Client-side meeting recorder: composites the visible call (videos + annotations) onto a canvas,
// mixes all mic audio with WebAudio, records with MediaRecorder and stores chunks in IndexedDB
// so a closed tab or crash does not lose the recording.
import type { Note } from "./annot";

const W = 1280, H = 720, FPS = 24;
const DB = "gerdham-rec";

function idb(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => { r.result.createObjectStore("chunks", { keyPath: ["rec", "seq"] }); r.result.createObjectStore("meta", { keyPath: "rec" }); };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
}
const done = (tx: IDBTransaction) => new Promise<void>((res, rej) => { tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); });

export type RecMeta = { rec: string; slug: string; title: string; mime: string; started: number; parts: number; finished: boolean };

async function putChunk(rec: string, seq: number, blob: Blob) {
  const d = await idb(); const tx = d.transaction("chunks", "readwrite"); tx.objectStore("chunks").put({ rec, seq, blob }); await done(tx); d.close();
}
async function putMeta(m: RecMeta) { const d = await idb(); const tx = d.transaction("meta", "readwrite"); tx.objectStore("meta").put(m); await done(tx); d.close(); }

export async function listUnfinished(): Promise<RecMeta[]> {
  const d = await idb();
  const all = await new Promise<RecMeta[]>((res, rej) => { const r = d.transaction("meta").objectStore("meta").getAll(); r.onsuccess = () => res(r.result as RecMeta[]); r.onerror = () => rej(r.error); });
  d.close(); return all;
}
export async function loadChunks(rec: string): Promise<Blob[]> {
  const d = await idb();
  const rows = await new Promise<{ seq: number; blob: Blob }[]>((res, rej) => {
    const r = d.transaction("chunks").objectStore("chunks").getAll(IDBKeyRange.bound([rec, 0], [rec, Number.MAX_SAFE_INTEGER]));
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  d.close(); return rows.sort((a, b) => a.seq - b.seq).map((x) => x.blob);
}
export async function deleteRecording(rec: string) {
  const d = await idb(); const tx = d.transaction(["chunks", "meta"], "readwrite");
  tx.objectStore("chunks").delete(IDBKeyRange.bound([rec, 0], [rec, Number.MAX_SAFE_INTEGER])); tx.objectStore("meta").delete(rec);
  await done(tx); d.close();
}

function cover(g: CanvasRenderingContext2D, v: HTMLVideoElement, x: number, y: number, w: number, h: number) {
  const ar = v.videoWidth / v.videoHeight, tar = w / h; let sw = v.videoWidth, sh = v.videoHeight, sx = 0, sy = 0;
  if (ar > tar) { sw = sh * tar; sx = (v.videoWidth - sw) / 2; } else { sh = sw / tar; sy = (v.videoHeight - sh) / 2; }
  g.drawImage(v, sx, sy, sw, sh, x, y, w, h);
}
function avatar(g: CanvasRenderingContext2D, ch: string, x: number, y: number, w: number, h: number) {
  g.fillStyle = "#1F2937"; g.fillRect(x, y, w, h);
  const r = Math.min(w, h) * 0.18; g.fillStyle = "#F5B700"; g.beginPath(); g.arc(x + w / 2, y + h / 2, r, 0, Math.PI * 2); g.fill();
  g.fillStyle = "#111"; g.font = `700 ${r}px sans-serif`; g.textAlign = "center"; g.textBaseline = "middle"; g.fillText(ch, x + w / 2, y + h / 2 + 2);
}
function label(g: CanvasRenderingContext2D, text: string, x: number, y: number, h: number) {
  g.font = "14px sans-serif"; g.textAlign = "left"; g.textBaseline = "middle";
  const w = g.measureText(text).width + 14; g.fillStyle = "rgba(0,0,0,.6)"; g.fillRect(x + 8, y + h - 30, w, 22);
  g.fillStyle = "#fff"; g.fillText(text, x + 15, y + h - 19);
}

export class RoomRecorder {
  private canvas = document.createElement("canvas");
  private g = this.canvas.getContext("2d")!;
  private ac = new AudioContext(); private dest = this.ac.createMediaStreamDestination();
  private srcs = new Map<string, MediaStreamAudioSourceNode>();
  private mr: MediaRecorder | null = null; private worker: Worker | null = null; private ticks = 0;
  private seq = 0; private pending: Promise<unknown> = Promise.resolve();
  meta!: RecMeta;
  constructor(private getMics: () => MediaStreamTrack[], private getNotes: () => Note[]) { this.canvas.width = W; this.canvas.height = H; }

  private syncAudio() {
    const live = new Map(this.getMics().filter((t) => t.readyState === "live").map((t) => [t.id, t]));
    for (const [id, s] of this.srcs) if (!live.has(id)) { s.disconnect(); this.srcs.delete(id); }
    for (const [id, t] of live) if (!this.srcs.has(id)) { const s = this.ac.createMediaStreamSource(new MediaStream([t])); s.connect(this.dest); this.srcs.set(id, s); }
  }

  private draw() {
    const g = this.g; g.fillStyle = "#000"; g.fillRect(0, 0, W, H);
    const tiles = Array.from(document.querySelectorAll<HTMLElement>(".stage .tile"));
    const screen = tiles.find((t) => t.classList.contains("screen"));
    const people = tiles.filter((t) => !t.classList.contains("screen"));
    const drawTile = (t: HTMLElement, x: number, y: number, w: number, h: number) => {
      const v = t.querySelector("video");
      if (v && v.videoWidth > 0) cover(g, v, x, y, w, h); else avatar(g, (t.querySelector(".avatar") as HTMLElement | null)?.dataset.ch ?? "?", x, y, w, h);
      label(g, (t.querySelector(".label")?.textContent ?? "").replace(/ 🔇/, ""), x, y, h);
    };
    if (screen) {
      const aw = people.length ? W - 240 : W;
      const v = screen.querySelector("video");
      if (v && v.videoWidth > 0) {
        const ar = v.videoWidth / v.videoHeight; const w = Math.min(aw, H * ar), h = w / ar, x = (aw - w) / 2, y = (H - h) / 2;
        g.drawImage(v, x, y, w, h);
        const ann = screen.querySelector<HTMLCanvasElement>(".ann canvas"); if (ann && ann.width > 1) g.drawImage(ann, x, y, w, h);
        g.font = "15px sans-serif"; g.textBaseline = "middle"; g.textAlign = "left";
        for (const n of this.getNotes()) {
          const tw = Math.min(200, g.measureText(n.text).width + 16);
          g.fillStyle = "#F5B700"; g.fillRect(x + n.x * w, y + n.y * h, tw, 26); g.fillStyle = "#111"; g.fillText(n.text.slice(0, 28), x + n.x * w + 8, y + n.y * h + 13);
        }
      }
      const ph = Math.min(135, H / Math.max(1, people.length));
      people.slice(0, 5).forEach((t, i) => drawTile(t, aw + 0, i * ph, 240, ph));
    } else if (people.length) {
      const cols = Math.ceil(Math.sqrt(people.length)), rows = Math.ceil(people.length / cols), cw = W / cols, ch = H / rows;
      people.forEach((t, i) => drawTile(t, (i % cols) * cw, Math.floor(i / cols) * ch, cw, ch));
    }
  }

  async start(slug: string, title: string) {
    await this.ac.resume();
    // Always feed the destination something: MediaRecorder emits nothing when the audio graph has no input
    // (e.g. everyone muted), which would silently produce an empty recording.
    const keep = this.ac.createConstantSource(); keep.offset.value = 0; keep.connect(this.dest); keep.start();
    const mimes = ["video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"];
    const mime = mimes.find((m) => MediaRecorder.isTypeSupported(m)) ?? "";
    const rec = crypto.randomUUID();
    this.meta = { rec, slug, title, mime: mime || "video/webm", started: Date.now(), parts: 0, finished: false };
    await putMeta(this.meta);
    this.syncAudio();
    this.draw();
    // Tick from a Worker: page timers are throttled to ~1/s (then 1/min) when the tab is hidden, e.g. while the host
    // shares another window. Worker timers are not throttled.
    const url = URL.createObjectURL(new Blob([`setInterval(() => postMessage(0), ${Math.round(1000 / FPS)})`], { type: "text/javascript" }));
    this.worker = new Worker(url); URL.revokeObjectURL(url);
    this.worker.onmessage = () => { this.draw(); if (++this.ticks % 48 === 0) this.syncAudio(); (window as unknown as { __recFrames?: number }).__recFrames = ((window as unknown as { __recFrames?: number }).__recFrames ?? 0) + 1; };
    const stream = new MediaStream([...this.canvas.captureStream(FPS).getVideoTracks(), ...this.dest.stream.getAudioTracks()]);
    this.mr = new MediaRecorder(stream, { mimeType: mime || undefined, videoBitsPerSecond: 1_500_000, audioBitsPerSecond: 96_000 });
    this.mr.ondataavailable = (e) => {
      if (!e.data.size) return; const seq = this.seq++;
      this.pending = this.pending.then(() => putChunk(rec, seq, e.data)).then(() => { this.meta.parts = this.seq; return putMeta(this.meta); });
    };
    this.mr.start(5000);
  }

  async stop(): Promise<RecMeta> {
    const mr = this.mr!;
    await new Promise<void>((res) => { mr.onstop = () => res(); mr.stop(); });
    await this.pending;
    this.worker?.terminate();
    this.srcs.forEach((s) => s.disconnect()); this.srcs.clear(); void this.ac.close();
    this.meta.finished = true; this.meta.parts = this.seq; await putMeta(this.meta);
    return this.meta;
  }
}

export async function assemble(m: RecMeta): Promise<Blob> { return new Blob(await loadChunks(m.rec), { type: m.mime.split(";")[0] }); }

/** Resumable upload in ~8 MB parts. Returns the download link. */
export async function upload(m: RecMeta, onProgress: (f: number) => void): Promise<{ link: string; expires_at: number }> {
  const call = async (method: string, path: string, body?: BodyInit, json = true) => {
    const r = await fetch("/api" + path, { method, body, credentials: "same-origin", headers: json && typeof body === "string" ? { "Content-Type": "application/json" } : undefined });
    const data = await r.json().catch(() => ({})); return { ok: r.ok, status: r.status, data };
  };
  const c = await call("POST", "/recordings", JSON.stringify({ slug: m.slug, title: m.title, mime: m.mime }));
  if (!c.ok) throw new Error("create");
  const id = c.data.id as string;
  const chunks = await loadChunks(m.rec);
  const groups: Blob[] = []; for (let i = 0; i < chunks.length; i += 8) groups.push(new Blob(chunks.slice(i, i + 8)));
  for (let i = 0; i < groups.length; ) {
    let ok = false;
    for (let attempt = 0; attempt < 4 && !ok; attempt++) {
      try {
        const r = await call("PUT", `/recordings/${id}/chunk/${i}`, groups[i], false);
        if (r.ok) ok = true; else if (r.status === 507) throw new Error("storage_full"); else if (r.status === 409 && typeof r.data.next === "number") { i = r.data.next; ok = true; i--; } else throw new Error("part");
      } catch (e) { if ((e as Error).message === "storage_full") throw e; await new Promise((s) => setTimeout(s, 1000 * (attempt + 1))); }
    }
    if (!ok) throw new Error("upload");
    i++; onProgress(Math.min(1, i / groups.length));
  }
  const f = await call("POST", `/recordings/${id}/finish`);
  if (!f.ok) throw new Error("finish");
  return f.data as { link: string; expires_at: number };
}
