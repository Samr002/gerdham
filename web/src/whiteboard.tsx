import { useEffect, useRef, useState } from "react";
import type { WbStroke } from "./meetdata";
import { useI18n } from "./i18n";

const COLORS = ["#111827", "#F2542D", "#F5B700", "#14B8A6", "#5B5BD6", "#C13584"];
const rid = () => Math.random().toString(36).slice(2, 10);

/** Shared whiteboard: strokes travel as LiveKit data messages (16:9, normalized coordinates). */
export function Whiteboard({ strokes, onLocal, onSend, onClear, onClose }: {
  strokes: WbStroke[]; onLocal: (s: WbStroke) => void; onSend: (s: WbStroke) => void; onClear: () => void; onClose: () => void;
}) {
  const { t } = useI18n();
  const box = useRef<HTMLDivElement>(null); const cv = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 640, h: 360 }); const [color, setColor] = useState(COLORS[0]);
  const cur = useRef<{ id: string; sent: number; pts: [number, number][] } | null>(null);

  useEffect(() => {
    const el = box.current; if (!el) return;
    const calc = () => { const w = Math.min(el.clientWidth, (el.clientHeight * 16) / 9); setSize({ w: Math.max(1, Math.floor(w)), h: Math.max(1, Math.floor((w * 9) / 16)) }); };
    calc(); const ro = new ResizeObserver(calc); ro.observe(el); return () => ro.disconnect();
  }, []);
  useEffect(() => {
    const c = cv.current; if (!c) return; const dpr = window.devicePixelRatio || 1;
    c.width = size.w * dpr; c.height = size.h * dpr;
    const g = c.getContext("2d")!; g.scale(dpr, dpr); g.lineCap = "round"; g.lineJoin = "round";
    for (const s of strokes) {
      if (!s.p.length) continue; g.strokeStyle = s.c; g.lineWidth = s.w; g.beginPath(); g.moveTo(s.p[0][0] * size.w, s.p[0][1] * size.h);
      for (const q of s.p.slice(1)) g.lineTo(q[0] * size.w, q[1] * size.h);
      if (s.p.length === 1) g.lineTo(s.p[0][0] * size.w + 0.1, s.p[0][1] * size.h); g.stroke();
    }
  }, [strokes, size]);

  const pt = (e: React.PointerEvent): [number, number] => { const b = cv.current!.getBoundingClientRect(); return [Math.min(1, Math.max(0, (e.clientX - b.left) / b.width)), Math.min(1, Math.max(0, (e.clientY - b.top) / b.height))]; };
  const flush = () => { const d = cur.current; if (!d) return; const fresh = d.pts.slice(d.sent); if (!fresh.length) return; d.sent = d.pts.length; onSend({ id: d.id, c: color, w: 3, p: fresh }); };
  const down = (e: React.PointerEvent) => { (e.target as Element).setPointerCapture(e.pointerId); const p = pt(e); cur.current = { id: rid(), sent: 1, pts: [p] }; const st = { id: cur.current.id, c: color, w: 3, p: [p] as [number, number][] }; onLocal(st); onSend(st); };
  const move = (e: React.PointerEvent) => { const d = cur.current; if (!d) return; const p = pt(e); d.pts.push(p); onLocal({ id: d.id, c: color, w: 3, p: [p] }); if (d.pts.length - d.sent >= 4) flush(); };
  const up = () => { flush(); cur.current = null; };

  return (
    <div className="tile screen wbtile">
      <div ref={box} className="board" style={{ width: "100%", height: "100%" }}>
        <canvas ref={cv} className="wbcanvas" style={{ width: size.w, height: size.h, touchAction: "none", cursor: "crosshair" }} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} />
      </div>
      <div className="annbar">
        {COLORS.map((c) => <span key={c} className={`sw${c === color ? " sel" : ""}`} style={{ background: c }} onClick={() => setColor(c)} />)}
        <button onClick={onClear}>{t("clear")}</button><button onClick={onClose}>{t("close")}</button>
      </div>
    </div>
  );
}
