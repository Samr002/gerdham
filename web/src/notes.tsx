import { useEffect, useState } from "react";
import { api } from "./api";
import { useI18n } from "./i18n";

type Seg = { u: number; name: string; s: number; e: number; t: string };
const mmss = (x: number) => { const s = Math.max(0, Math.floor(x)); const h = Math.floor(s / 3600); const m = Math.floor((s % 3600) / 60); const r = s % 60; return `${h ? h + ":" : ""}${String(m).padStart(h ? 2 : 1, "0")}:${String(r).padStart(2, "0")}`; };
const hue = (u: number) => (u * 67) % 360;

export function toText(title: string, when: number, segs: Seg[]) {
  return `${title}\n${new Date(when * 1000).toLocaleString()}\n\n` + segs.map((x) => `[${mmss(x.s)}] ${x.name}: ${x.t}`).join("\n\n") + "\n";
}

function Viewer({ id, onClose, onDeleted }: { id: string; onClose: () => void; onDeleted: () => void }) {
  const { t } = useI18n();
  const [n, setN] = useState<Awaited<ReturnType<typeof api.note>> | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => { api.note(id).then(setN).catch(() => onClose()); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!n) return null;
  const txt = toText(n.title, n.started_at, n.segments);
  return (
    <div className="perm card notesview">
      <h2 dir="auto">{n.title}</h2>
      <p className="hint">{new Date(n.started_at * 1000).toLocaleString()}</p>
      {n.status !== "ready" && <p>{n.status === "failed" ? t("notesFailed") : t("notesProcessing")}</p>}
      {n.status === "ready" && n.segments.length === 0 && <p>{t("notesNoSpeech")}</p>}
      <div className="transcript">
        {(n.segments as Seg[]).map((x, i) => (
          <div className="seg" key={i}><span className="who" style={{ color: `hsl(${hue(x.u)} 80% 70%)` }}>{x.name}</span><span className="ts">{mmss(x.s)}</span><p dir="auto">{x.t}</p></div>))}
      </div>
      <div className="row">
        <button onClick={() => { const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob(["\ufeff" + txt], { type: "text/plain;charset=utf-8" })); a.download = `${n.title || "notes"}.txt`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); }}>{t("download")}</button>
        <button onClick={() => { navigator.clipboard?.writeText(txt); setCopied(true); setTimeout(() => setCopied(false), 1500); }}>{copied ? t("copied") : t("copyText")}</button>
        <button className="danger" onClick={async () => { if (confirm(t("delete") + "?")) { await api.deleteNote(id).catch(() => {}); onDeleted(); } }}>{t("delete")}</button>
        <button onClick={onClose}>{t("close")}</button>
      </div>
    </div>
  );
}

/** Home page list of meeting notes the user may read. */
export function NotesHome() {
  const { t } = useI18n();
  const [rows, setRows] = useState<Awaited<ReturnType<typeof api.notes>>["notes"]>([]); const [enabled, setEnabled] = useState(false); const [open, setOpen] = useState<string | null>(null);
  const reload = () => api.notes().then((r) => { setRows(r.notes); setEnabled(r.enabled); }).catch(() => {});
  useEffect(() => { reload(); const i = setInterval(reload, 8000); return () => clearInterval(i); }, []);
  if (!enabled && !rows.length) return null;
  return (
    <section className="recsec" id="notes">
      <div className="sec"><h2>{t("notesTitle")}</h2><button className="sm" onClick={reload}>{t("refresh")}</button></div>
      {rows.length === 0 && <div className="empty">{t("notesEmpty")}</div>}
      {open && <Viewer id={open} onClose={() => setOpen(null)} onDeleted={() => { setOpen(null); reload(); }} />}
      <div className="reclist">{rows.map((r) => (
        <div className="recrow" key={r.id}>
          <div className="grow"><b dir="auto">{r.title}</b><div className="hint">{new Date(r.started_at * 1000).toLocaleString()}</div></div>
          <span className={`pill ${r.status === "ready" ? "ok" : r.status === "failed" ? "bad" : "warn"}`}>{r.status === "ready" ? t("notesReady") : r.status === "failed" ? t("notesFailed") : r.status === "recording" ? t("notesOn") : t("notesProcessing")}</span>
          {r.status === "ready" && <button className="sm" onClick={() => setOpen(r.id)}>{t("notesOpen")}</button>}
        </div>))}</div>
    </section>
  );
}
