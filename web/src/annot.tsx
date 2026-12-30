import { useCallback, useEffect, useRef, useState } from "react";
import type { TrackPublication } from "livekit-client";
import { useI18n } from "./i18n";
import { I } from "./icons";
import { enterFs, exitFs, fsElement } from "./fs";

export type Stroke = { id: string; u: number; color: string; width: number; pts: [number, number][] };
export type Note = { id: string; u: number; x: number; y: number; text: string };

export type Annot = {
  scribe: string | null;
  me: number; host: boolean; drawers: number[]; strokes: Stroke[]; notes: Note[];
  canDraw: boolean;
  send: (m: unknown) => void;
  logMine: (kind: "stroke" | "note", id: string) => void; undo: () => void; redo: () => void; clearMine: () => void; canUndo: boolean; canRedo: boolean;
  apply: (m: any) => void; // eslint-disable-line @typescript-eslint/no-explicit-any
};

const rid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

export function useAnnotations(slug: string, enabled: boolean, rec?: string): Annot {
  const ws = useRef<WebSocket | null>(null);
  const [me, setMe] = useState(0); const [host, setHost] = useState(false);
  const [drawers, setDrawers] = useState<number[]>([]); const [scribe, setScribe] = useState<string | null>(null);
  const [strokes, setStrokes] = useState<Stroke[]>([]); const [notes, setNotes] = useState<Note[]>([]);

  const apply = useCallback((m: any) => { // eslint-disable-line @typescript-eslint/no-explicit-any
    switch (m.t) {
      case "stroke": setStrokes((cur) => {
        const i = cur.findIndex((x) => x.id === m.id);
        if (i < 0) return [...cur, { id: m.id, u: m.u, color: m.color, width: m.width, pts: m.pts }];
        if (!m.pts.length) return cur;
        const c = cur.slice(); c[i] = { ...c[i], pts: [...c[i].pts, ...m.pts] }; return c;
      }); break;
      case "note": setNotes((cur) => [...cur.filter((n) => n.id !== m.note.id), m.note]); break;
      case "note_del": setNotes((cur) => cur.filter((n) => n.id !== m.id)); break;
      case "clear": setStrokes([]); setNotes([]); break;
      case "stroke_del": setStrokes((cur) => cur.filter((x) => x.id !== m.id)); break;
      case "clear_user": setStrokes((cur) => cur.filter((x) => x.u !== m.u)); setNotes((cur) => cur.filter((n) => n.u !== m.u)); break;
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    let closed = false; let retry = 0;
    const open = () => {
      const s = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/meetings/${encodeURIComponent(slug)}/ws${rec ? `?rec=${encodeURIComponent(rec)}` : ""}`);
      ws.current = s;
      s.onmessage = (e) => {
        const m = JSON.parse(e.data);
        switch (m.t) {
          case "snapshot": setScribe(m.scribe ?? null); setMe(m.you); setHost(m.host); setDrawers(m.drawers); setStrokes(m.strokes); setNotes(m.notes); retry = 0; break;
          case "stroke": case "note": case "note_del": case "clear": case "stroke_del": case "clear_user": apply(m); break;
          case "perm": setDrawers(m.drawers); break;
          case "scribe": setScribe(m.id ?? null); break;
        }
      };
      s.onclose = () => { if (!closed && retry < 5) setTimeout(open, 1000 * ++retry); };
    };
    open();
    return () => { closed = true; ws.current?.close(); };
  }, [slug, enabled, apply, rec]);

  const send = useCallback((m: unknown) => { if (ws.current?.readyState === 1) ws.current.send(JSON.stringify(m)); }, []);

  // Undo / redo of my own marks (Ctrl+Z, Ctrl+Y or Ctrl+Shift+Z), and "clear mine".
  const cur = useRef({ strokes, notes, me }); cur.current = { strokes, notes, me };
  const log = useRef<{ kind: "stroke" | "note"; id: string }[]>([]);
  const redoStack = useRef<({ kind: "stroke"; s: Stroke } | { kind: "note"; n: Note })[]>([]);
  const [, bump] = useState(0);
  const logMine = useCallback((kind: "stroke" | "note", id: string) => { log.current.push({ kind, id }); redoStack.current = []; bump((n) => n + 1); }, []);
  const undo = useCallback(() => {
    while (log.current.length) {
      const e = log.current.pop()!;
      if (e.kind === "stroke") {
        const s = cur.current.strokes.find((x) => x.id === e.id); if (!s) continue;
        redoStack.current.push({ kind: "stroke", s }); apply({ t: "stroke_del", id: e.id }); send({ t: "stroke_del", id: e.id }); break;
      } else {
        const n = cur.current.notes.find((x) => x.id === e.id); if (!n) continue;
        redoStack.current.push({ kind: "note", n }); apply({ t: "note_del", id: e.id }); send({ t: "note_del", id: e.id }); break;
      }
    }
    bump((n) => n + 1);
  }, [apply, send]);
  const redo = useCallback(() => {
    const r = redoStack.current.pop(); if (!r) return;
    if (r.kind === "stroke") {
      const s = r.s; apply({ t: "stroke", id: s.id, u: cur.current.me, color: s.color, width: s.width, pts: s.pts });
      for (let i = 0; i < Math.max(1, s.pts.length); i += 400) send({ t: "stroke", id: s.id, color: s.color, width: s.width, pts: s.pts.slice(i, i + 400) });
      log.current.push({ kind: "stroke", id: s.id });
    } else { apply({ t: "note", note: r.n }); send({ t: "note", ...r.n }); log.current.push({ kind: "note", id: r.n.id }); }
    bump((n) => n + 1);
  }, [apply, send]);
  const clearMine = useCallback(() => { apply({ t: "clear_user", u: cur.current.me }); send({ t: "clear_mine" }); log.current = []; redoStack.current = []; bump((n) => n + 1); }, [apply, send]);
  const canDrawNow = host || drawers.includes(me);
  useEffect(() => {
    if (!enabled || !canDrawNow) return;
    const h = (e: KeyboardEvent) => {
      const tg = e.target as HTMLElement | null; if (tg && /^(INPUT|TEXTAREA|SELECT)$/.test(tg.tagName)) return;
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === "z" && !e.shiftKey) { e.preventDefault(); undo(); }
      else if (k === "y" || (k === "z" && e.shiftKey)) { e.preventDefault(); redo(); }
    };
    window.addEventListener("keydown", h); return () => window.removeEventListener("keydown", h);
  }, [enabled, canDrawNow, undo, redo]);
  return { scribe, me, host, drawers, strokes, notes, canDraw: canDrawNow, send, apply, logMine, undo, redo, clearMine, canUndo: log.current.length > 0, canRedo: redoStack.current.length > 0 };
}

/** Who is drawing: a name tag at the start of every other person's stroke (about 1.5 s), plus the people who drew in the last minute (for the host). */
function useDrawActivity(ann: Annot, names: Record<number, string>) {
  const seen = useRef<Set<string>>(new Set()); const first = useRef(true);
  const [tags, setTags] = useState<{ id: string; x: number; y: number; name: string; color: string }[]>([]);
  const [last, setLast] = useState<Record<number, number>>({});
  const nm = useRef(names); nm.current = names;
  useEffect(() => {
    const fresh = ann.strokes.filter((s) => !seen.current.has(s.id));
    if (!fresh.length) return;
    fresh.forEach((s) => seen.current.add(s.id));
    if (first.current) { first.current = false; if (fresh.length > 1) return; } // snapshot for a late joiner: no tags
    const others = fresh.filter((s) => s.u !== ann.me && s.pts.length);
    if (!others.length) return;
    setLast((l) => { const n = { ...l }; others.forEach((s) => { n[s.u] = Date.now(); }); return n; });
    const add = others.map((s) => ({ id: s.id, x: s.pts[0][0], y: s.pts[0][1], name: nm.current[s.u] || `#${s.u}`, color: s.color }));
    setTags((c) => [...c, ...add]);
    const ids = new Set(add.map((a) => a.id));
    setTimeout(() => setTags((c) => c.filter((x) => !ids.has(x.id))), 1500);
  }, [ann.strokes, ann.me]);
  const [, tick] = useState(0);
  useEffect(() => { const i = setInterval(() => tick((n) => n + 1), 5000); return () => clearInterval(i); }, []);
  const recent = Object.entries(last).filter(([, ts]) => Date.now() - ts < 60000).map(([u]) => Number(u));
  return { tags, recent };
}

const COLORS = ["#F2542D", "#F5B700", "#14B8A6", "#5B5BD6", "#C13584", "#FFFFFF"];

export function ScreenTile({ pub, label, ann, offscreen, names = {} }: { pub: TrackPublication; label: string; ann: Annot; offscreen?: boolean; names?: Record<number, string> }) {
  const { t } = useI18n();
  const tile = useRef<HTMLDivElement>(null); const video = useRef<HTMLVideoElement>(null); const canvas = useRef<HTMLCanvasElement>(null);
  const [rect, setRect] = useState({ x: 0, y: 0, w: 1, h: 1 });
  const [tool, setTool] = useState<"off" | "pen" | "note">("pen");
  const [color, setColor] = useState(COLORS[0]);
  const [realFs, setRealFs] = useState(false); const [pfs, setPfs] = useState(false); const [hint, setHint] = useState(true);
  const isFs = realFs || pfs;
  const { tags, recent } = useDrawActivity(ann, names);
  // The toolbar can be dragged by its handle; the place is remembered.
  const [barPos, setBarPos] = useState<{ x: number; y: number } | null>(() => { try { return JSON.parse(localStorage.getItem("gerdham.annbar") || "null"); } catch { return null; } });
  const barEl = useRef<HTMLDivElement>(null); const dragBar = useRef<{ dx: number; dy: number } | null>(null);
  const barDown = (e: React.PointerEvent) => {
    const b = barEl.current, tl = tile.current; if (!b || !tl) return;
    const r = b.getBoundingClientRect(), tr = tl.getBoundingClientRect();
    dragBar.current = { dx: e.clientX - r.left + tr.left, dy: e.clientY - r.top + tr.top };
    (e.currentTarget as Element).setPointerCapture(e.pointerId); e.preventDefault();
  };
  const barMove = (e: React.PointerEvent) => {
    const d = dragBar.current, b = barEl.current, tl = tile.current; if (!d || !b || !tl) return;
    setBarPos({ x: Math.max(0, Math.min(tl.clientWidth - b.offsetWidth, e.clientX - d.dx)), y: Math.max(0, Math.min(tl.clientHeight - b.offsetHeight, e.clientY - d.dy)) });
  };
  const barUp = () => { if (dragBar.current) { dragBar.current = null; try { localStorage.setItem("gerdham.annbar", JSON.stringify(barPos)); } catch { /* private mode */ } } };
  // Real full screen where the browser allows it; otherwise (iPhone Safari) the tile fills the page instead.
  useEffect(() => {
    const h = () => setRealFs(fsElement() === tile.current);
    document.addEventListener("fullscreenchange", h); document.addEventListener("webkitfullscreenchange", h);
    return () => { document.removeEventListener("fullscreenchange", h); document.removeEventListener("webkitfullscreenchange", h); };
  }, []);
  useEffect(() => { if (!pfs) return; const k = (e: KeyboardEvent) => { if (e.key === "Escape") setPfs(false); }; window.addEventListener("keydown", k); return () => window.removeEventListener("keydown", k); }, [pfs]);
  useEffect(() => { const id = setTimeout(() => setHint(false), 7000); return () => clearTimeout(id); }, []);
  const toggleFs = async () => {
    const el = tile.current; if (!el) return;
    if (pfs) { setPfs(false); return; }
    if (fsElement() === el) { exitFs(); return; }
    if (!(await enterFs(el))) setPfs(true);
  };
  const drawing = useRef<{ id: string; sent: number; pts: [number, number][]; line?: boolean } | null>(null);

  useEffect(() => {
    const el = video.current, tr = pub.track;
    if (!el || !tr) return;
    tr.attach(el);
    return () => { tr.detach(el); };
  }, [pub, pub.track]);

  // Content rect of the video inside the tile (object-fit: contain).
  const measure = useCallback(() => {
    const tl = tile.current, v = video.current; if (!tl || !v || !v.videoWidth) return;
    const W = tl.clientWidth, H = tl.clientHeight, ar = v.videoWidth / v.videoHeight;
    const w = Math.min(W, H * ar), h = w / ar;
    setRect({ x: (W - w) / 2, y: (H - h) / 2, w, h });
  }, []);
  useEffect(() => {
    const tl = tile.current, v = video.current; if (!tl || !v) return;
    const ro = new ResizeObserver(measure); ro.observe(tl);
    v.addEventListener("loadedmetadata", measure); v.addEventListener("resize", measure);
    measure();
    return () => { ro.disconnect(); v.removeEventListener("loadedmetadata", measure); v.removeEventListener("resize", measure); };
  }, [measure]);

  const [prev, setPrev] = useState<[[number, number], [number, number]] | null>(null); // Shift-held straight line preview
  // Draw strokes.
  useEffect(() => {
    const c = canvas.current; if (!c) return;
    const dpr = window.devicePixelRatio || 1;
    c.width = Math.max(1, rect.w * dpr); c.height = Math.max(1, rect.h * dpr);
    const g = c.getContext("2d")!; g.scale(dpr, dpr); g.lineCap = "round"; g.lineJoin = "round";
    for (const s of ann.strokes) {
      if (!s.pts.length) continue;
      g.strokeStyle = s.color; g.lineWidth = s.width; g.beginPath();
      g.moveTo(s.pts[0][0] * rect.w, s.pts[0][1] * rect.h);
      for (const p of s.pts.slice(1)) g.lineTo(p[0] * rect.w, p[1] * rect.h);
      if (s.pts.length === 1) g.lineTo(s.pts[0][0] * rect.w + 0.1, s.pts[0][1] * rect.h);
      g.stroke();
    }
    if (prev) { g.strokeStyle = color; g.lineWidth = 3; g.setLineDash([6, 6]); g.beginPath(); g.moveTo(prev[0][0] * rect.w, prev[0][1] * rect.h); g.lineTo(prev[1][0] * rect.w, prev[1][1] * rect.h); g.stroke(); g.setLineDash([]); }
  }, [ann.strokes, rect, prev, color]);

  const norm = (e: React.PointerEvent): [number, number] => {
    const b = canvas.current!.getBoundingClientRect();
    return [Math.min(1, Math.max(0, (e.clientX - b.left) / b.width)), Math.min(1, Math.max(0, (e.clientY - b.top) / b.height))];
  };
  const flush = (final: boolean) => {
    const d = drawing.current; if (!d) return;
    const fresh = d.pts.slice(d.sent);
    if (fresh.length || final) { ann.send({ t: "stroke", id: d.id, color, width: 3, pts: fresh }); d.sent = d.pts.length; }
  };
  const active = ann.canDraw && tool !== "off";
  const onDown = (e: React.PointerEvent) => {
    if (!active) return;
    const p = norm(e);
    if (tool === "note") {
      const text = window.prompt(t("noteText"));
      if (text?.trim()) { const note = { id: rid(), u: ann.me, x: p[0], y: p[1], text: text.trim() }; ann.apply({ t: "note", note }); ann.send({ t: "note", ...note }); ann.logMine("note", note.id); }
      return;
    }
    (e.target as Element).setPointerCapture(e.pointerId);
    const nd = { id: rid(), sent: 0, pts: [p], line: e.shiftKey }; drawing.current = nd;
    ann.apply({ t: "stroke", id: nd.id, u: ann.me, color, width: 3, pts: [p] });
    ann.logMine("stroke", nd.id);
  };
  const onMove = (e: React.PointerEvent) => {
    const d = drawing.current; if (!d) return;
    const p = norm(e);
    if (d.line) { setPrev([d.pts[0], p]); return; } // Shift: straight line, committed on release
    d.pts.push(p);
    ann.apply({ t: "stroke", id: d.id, u: ann.me, color, width: 3, pts: [p] });
    if (d.pts.length - d.sent >= 4) flush(false);
  };
  const onUp = (e?: React.PointerEvent) => {
    const d = drawing.current;
    if (d && d.line && prev) { d.pts.push(prev[1]); ann.apply({ t: "stroke", id: d.id, u: ann.me, color, width: 3, pts: [prev[1]] }); }
    setPrev(null); flush(true); drawing.current = null; void e;
  };

  return (
    <div className={`tile screen${offscreen ? " offscreen" : ""}${isFs ? " isfs" : ""}${pfs ? " pfs" : ""}`} ref={tile} onDoubleClick={() => { if (!active) toggleFs(); }}>
      <video ref={video} autoPlay playsInline muted />
      <div className="ann" style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h, pointerEvents: active ? "auto" : "none", cursor: tool === "pen" ? "crosshair" : tool === "note" ? "text" : "default" }}
        onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
        <canvas ref={canvas} style={{ width: "100%", height: "100%" }} />
        {tags.map((g) => <span key={g.id} className="drawtag" style={{ left: `${g.x * 100}%`, top: `${g.y * 100}%`, borderColor: g.color }}>{g.name}</span>)}
        {ann.notes.map((n) => (
          <div key={n.id} className="note" style={{ left: `${n.x * 100}%`, top: `${n.y * 100}%`, pointerEvents: "auto" }}>
            {n.text}
            {(ann.host || n.u === ann.me) && ann.canDraw && <button aria-label="delete" onClick={() => { ann.apply({ t: "note_del", id: n.id }); ann.send({ t: "note_del", id: n.id }); }}>×</button>}
          </div>
        ))}
      </div>
      <div className="label">{label}</div>
      {!offscreen && <button className="fsbtn" onClick={toggleFs} title={isFs ? t("exitFullscreenShare") : t("fullscreenShare")} aria-label={isFs ? t("exitFullscreenShare") : t("fullscreenShare")}>{isFs ? I.fullExit : I.full}<span>{isFs ? t("exitFullscreenShare") : t("fullscreenShare")}</span></button>}
      {!offscreen && hint && !isFs && !active && <div className="fshint">{t("fsHint")}</div>}
      {ann.canDraw && (
        <div className="annbar" ref={barEl} style={barPos ? { left: barPos.x, top: barPos.y } : undefined}>
          <span className="grip" title={t("moveBar")} onPointerDown={barDown} onPointerMove={barMove} onPointerUp={barUp} onPointerCancel={barUp}>⠿</span>
          <button className={tool === "pen" ? "on" : ""} onClick={() => setTool(tool === "pen" ? "off" : "pen")} title="Shift = straight line">✏ {t("pen")}</button>
          <button className={tool === "note" ? "on" : ""} onClick={() => setTool(tool === "note" ? "off" : "note")}>{t("note")}</button>
          {COLORS.map((c) => <span key={c} className={`sw${c === color ? " sel" : ""}`} style={{ background: c }} onClick={() => setColor(c)} />)}
          <button onClick={ann.undo} disabled={!ann.canUndo} title="Ctrl+Z" aria-label={t("undo")}>↶</button>
          <button onClick={ann.redo} disabled={!ann.canRedo} title="Ctrl+Y" aria-label={t("redo")}>↷</button>
          <button onClick={ann.clearMine}>{t("clearMine")}</button>
          {ann.host && <button className="danger" onClick={() => ann.send({ t: "clear" })}>{t("clearAll")}</button>}
          {ann.host && recent.filter((u) => ann.drawers.includes(u)).map((u) => (
            <button key={u} className="drawer" title={t("revokeDraw")} onClick={() => ann.send({ t: "grant", user: u, on: false })}>✏ {names[u] || `#${u}`} ✕</button>
          ))}
        </div>
      )}
    </div>
  );
}
