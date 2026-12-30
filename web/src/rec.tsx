import { I } from "./icons";
import { createPortal } from "react-dom";
import { useEffect, useRef, useState } from "react";
import { api } from "./api";
import { useI18n } from "./i18n";
import { assemble, deleteRecording, listUnfinished, RoomRecorder, upload, type RecMeta } from "./recorder";
import type { Note } from "./annot";
import type { Room } from "livekit-client"; // type only: keeps the 400 kB call library out of the home page bundle

function saveBlob(b: Blob, name: string) {
  const a = document.createElement("a"); a.href = URL.createObjectURL(b); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
const mb = (n: number) => (n / 1048576).toFixed(1) + " MB";


// ---- Popups. They render into the room element (so they stay visible in fullscreen) and never inside the button bar. ----
type Toast = { id: number; kind: "start" | "live" | "stop" | "err"; title: string; sub?: string };
function useToasts() {
  const [list, setList] = useState<Toast[]>([]);
  const push = (kind: Toast["kind"], title: string, sub?: string) => {
    const id = Date.now() + Math.random();
    setList((l) => [...l.slice(-2), { id, kind, title, sub }]);
    setTimeout(() => setList((l) => l.filter((x) => x.id !== id)), 4600);
  };
  const host = (document.querySelector(".room") as HTMLElement | null) ?? document.body;
  const node = createPortal(
    <div className="toasts" role="status" aria-live="polite">
      {list.map((x) => (
        <div key={x.id} className={`toast ${x.kind}`}>
          <span className="ti">{x.kind === "stop" ? I.stop : x.kind === "live" ? I.check : x.kind === "err" ? "!" : <i className="recdot" />}</span>
          <div><b>{x.title}</b>{x.sub && <small>{x.sub}</small>}</div>
        </div>))}
    </div>, host);
  return { push, node };
}
const mmss = (secs: number) => `${String(Math.floor(secs / 60)).padStart(2, "0")}:${String(secs % 60).padStart(2, "0")}`;
function RecPill({ secs, warn }: { secs: number; warn?: string }) {
  const host = (document.querySelector(".room") as HTMLElement | null) ?? document.body;
  return createPortal(<div className={`recpill${warn ? " warn" : ""}`}><i className="recdot" /><b>REC</b><span>{mmss(secs)}</span>{warn && <em>{warn}</em>}</div>, host);
}

/** Result panel: save locally and/or upload for a 1-day link. */
export function RecResult({ meta, onClose }: { meta: RecMeta; onClose: () => void }) {
  const { t, err } = useI18n();
  const [size, setSize] = useState(0); const [prog, setProg] = useState<number | null>(null);
  const [link, setLink] = useState<{ link: string; expires_at: number } | null>(null); const [error, setError] = useState(""); const [copied, setCopied] = useState(false);
  useEffect(() => { assemble(meta).then((b) => setSize(b.size)); }, [meta]);
  const ext = meta.mime.includes("mp4") ? "mp4" : "webm";
  return (
    <div className="perm card">
      <h2>{t("recSaved")}</h2>
      <p>{mb(size)}</p>
      <p className="hint">{t("recHow")}</p>
      <button onClick={async () => saveBlob(await assemble(meta), `${meta.title || meta.slug}.${ext}`)}>{t("download")}</button>{" "}
      <button className="gradbtn" disabled={prog !== null} onClick={async () => {
        setError(""); setProg(0);
        try { setLink(await upload(meta, setProg)); } catch (e) { setError(err((e as Error).message === "storage_full" ? "storage_full" : "error")); setProg(null); }
      }}>{t("uploadLink")}</button>
      {prog !== null && !link && <p>{Math.round(prog * 100)}%</p>}
      {link && <div className="linkbox"><input readOnly value={link.link} onFocus={(e) => e.target.select()} />
        <button onClick={() => { navigator.clipboard?.writeText(link.link); setCopied(true); }}>{copied ? t("copied") : t("copy")}</button></div>}
      {link && <p className="msg ok">{t("expires")}: {new Date(link.expires_at * 1000).toLocaleString()}</p>}
      {error && <div className="msg err">{error}</div>}
      <p><button className="danger sm" onClick={async () => { await deleteRecording(meta.rec); onClose(); }}>{t("discardLocal")}</button>{" "}
        <button className="sm" onClick={onClose}>{t("close")}</button></p>
    </div>
  );
}

/** Server-side recording (LiveKit Egress): started and stopped from here, the finished file shows up in the recordings list with a 1-day link. */
function ServerRecButton({ slug, onStarted }: { slug: string; onStarted?: () => void }) {
  const { t } = useI18n();
  const [active, setActive] = useState(false); const [since, setSince] = useState<number | null>(null); const [busy, setBusy] = useState(false);
  const { push, node } = useToasts(); const [, tick] = useState(0); const wasStarting = useRef(false);
  useEffect(() => {
    let live = true;
    const poll = () => api.recordStatus(slug).then((r) => { if (live) { setActive(r.active); setSince(r.started_at); } }).catch(() => {});
    poll(); const i = setInterval(poll, 5000); const k = setInterval(() => tick((n) => n + 1), 1000);
    return () => { live = false; clearInterval(i); clearInterval(k); };
  }, [slug]);
  const secs = since ? Math.max(0, Math.floor(Date.now() / 1000 - since)) : 0;
  // The egress needs about 14 s to really start capturing; stopping earlier loses the recording, so Stop stays disabled until then.
  const WARM = 16;
  const starting = active && since !== null && Date.now() / 1000 - since < WARM;
  const wait = starting && since !== null ? Math.max(1, Math.ceil(WARM - (Date.now() / 1000 - since))) : 0;
  useEffect(() => { if (starting) wasStarting.current = true; else if (wasStarting.current && active) { wasStarting.current = false; push("live", t("recLiveT")); } }, [starting, active]); // eslint-disable-line react-hooks/exhaustive-deps
  const go = async () => {
    if (starting) return;
    setBusy(true);
    try {
      if (active) { await api.recordStop(slug); setActive(false); push("stop", t("recStoppedT"), t("recServerNote")); }
      else { await api.recordStart(slug); setActive(true); setSince(Math.floor(Date.now() / 1000)); push("start", t("recStartedT"), t("recStartedS")); setTimeout(() => onStarted?.(), 4000); setTimeout(() => onStarted?.(), 10000); }
    } catch (e) { push("err", t("recStartFailT"), (e as Error).message === "recording_busy" ? t("recBusy") : (e as Error).message === "disk_full" || (e as Error).message === "storage_full" ? t("recDisk") : t("recFail")); }
    setBusy(false);
  };
  return (
    <>
      {node}
      {active && <RecPill secs={secs} />}
      <button className={`recbtn${active ? " danger recording" : ""}${starting ? " warming" : ""}`} disabled={busy || starting} onClick={go} title={starting ? t("recStarting") : t("record")} aria-label={t("record")}>
        <span className="ic">{I.rec}</span><span className="tx">{starting ? `${t("recStarting")} ${wait}` : active ? t("stopRec") : t("record")}</span></button>
    </>
  );
}

export function RecButton({ room, slug, title, getNotes, onServerStart }: { room: Room; slug: string; title: string; getNotes: () => Note[]; onServerStart?: () => void }) {
  const { t } = useI18n();
  const [server, setServer] = useState(false);
  useEffect(() => { api.recordStatus(slug).then((r) => setServer(r.enabled)).catch(() => {}); }, [slug]);
  const rec = useRef<RoomRecorder | null>(null);
  const [state, setState] = useState<"idle" | "rec" | "stopping">("idle");
  const [secs, setSecs] = useState(0); const [result, setResult] = useState<RecMeta | null>(null); const [hidden, setHidden] = useState(false);
  const notes = useRef(getNotes); notes.current = getNotes;
  const { push, node } = useToasts();
  useEffect(() => {
    if (state !== "rec") return;
    const i = window.setInterval(() => setSecs((s) => s + 1), 1000);
    const vis = () => setHidden(document.visibilityState === "hidden"); document.addEventListener("visibilitychange", vis);
    const bye = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener("beforeunload", bye);
    return () => { clearInterval(i); document.removeEventListener("visibilitychange", vis); window.removeEventListener("beforeunload", bye); };
  }, [state]);
  const mics = () => {
    const out: MediaStreamTrack[] = [];
    for (const p of [room.localParticipant, ...room.remoteParticipants.values()]) {
      const tr = p.getTrackPublication("microphone" as never)?.track?.mediaStreamTrack; if (tr) out.push(tr);
    }
    return out;
  };
  const start = async () => {
    try { const r = new RoomRecorder(mics, () => notes.current()); rec.current = r; setSecs(0); await r.start(slug, title); setState("rec"); push("start", t("recStartedT"), t("recStartedS")); }
    catch { setState("idle"); push("err", t("recStartFailT"), t("recFail")); }
  };
  const stop = async () => { setState("stopping"); push("stop", t("recStoppedT"), t("recStoppedS")); const m = await rec.current!.stop(); setResult(m); setState("idle"); };
  if (server) return <ServerRecButton slug={slug} onStarted={onServerStart} />;
  return (
    <>
      {node}
      {state === "rec" && <RecPill secs={secs} warn={hidden ? t("keepVisible") : undefined} />}
      {state === "idle" && <button className="recbtn" onClick={start} title={t("record")} aria-label={t("record")}><span className="ic">{I.rec}</span><span className="tx">{t("record")}</span></button>}
      {state === "rec" && <button className="recbtn danger recording" onClick={stop} aria-label={t("stopRec")}><span className="ic">{I.stop}</span><span className="tx">{t("stopRec")}</span></button>}
      {state === "stopping" && <button className="recbtn" disabled><span className="ic">{I.rec}</span><span className="tx">…</span></button>}
      {result && <RecResult meta={result} onClose={() => setResult(null)} />}
    </>
  );
}

/** Home: unfinished local recordings (crash recovery) + server recordings with links. Always visible so people know where recordings are. */
export function RecordingsHome() {
  const { t } = useI18n();
  const [local, setLocal] = useState<RecMeta[]>([]); const [open, setOpen] = useState<RecMeta | null>(null);
  const [remote, setRemote] = useState<Awaited<ReturnType<typeof api.myRecordings>>["recordings"]>([]); const [copied, setCopied] = useState("");
  const [loaded, setLoaded] = useState(false);
  const reload = () => { listUnfinished().then(setLocal).catch(() => {}); api.myRecordings().then((r) => { setRemote(r?.recordings ?? []); setLoaded(true); }).catch(() => setLoaded(true)); };
  useEffect(() => { reload(); const i = setInterval(reload, 15000); return () => clearInterval(i); }, []);
  const now = Date.now() / 1000;
  return (
    <section className="recsec" id="recordings">
      <div className="sec"><h2>{t("recordings")}</h2><button className="sm" onClick={reload}>{t("refresh")}</button></div>
      {loaded && !local.length && !remote.length && <div className="empty">{t("recEmpty")}</div>}
      {local.length > 0 && <div className="reclist">{local.map((m) => (
        <div className="recrow" key={m.rec}>
          <div className="grow"><b dir="auto">{m.title || m.slug}</b><div className="hint">{new Date(m.started).toLocaleString()}</div></div>
          <span className="pill warn">{m.finished ? t("onThisPc") : t("unfinished")}</span>
          <button className="sm" onClick={() => setOpen(m)}>{t("recGetLink")}</button>
        </div>))}</div>}
      {open && <RecResult meta={open} onClose={() => { setOpen(null); reload(); }} />}
      {remote.length > 0 && <div className="reclist">{remote.map((r) => {
        const expired = !!r.expires_at && r.expires_at < now;
        return (
          <div className="recrow" key={r.id}>
            <div className="grow"><b dir="auto">{r.title}</b>
              <div className="hint">{new Date(r.created_at * 1000).toLocaleString()} · {mb(r.size)}{r.expires_at ? ` · ${t("expires")}: ${new Date(r.expires_at * 1000).toLocaleString()}` : ""}</div>
              {r.link && !expired && <div className="linkbox"><input readOnly value={r.link} onFocus={(e) => e.target.select()} />
                <button onClick={() => { navigator.clipboard?.writeText(r.link!); setCopied(r.id); setTimeout(() => setCopied(""), 1500); }}>{copied === r.id ? t("copied") : t("copyLink")}</button>
                <a className="btn" href={r.link} download>{t("download")}</a></div>}</div>
            <span className={`pill ${expired ? "bad" : r.link ? "ok" : "warn"}`}>{expired ? t("recExpired") : r.link ? t("recReady") : t("recProcessing")}</span>
          </div>);
      })}</div>}
    </section>
  );
}
