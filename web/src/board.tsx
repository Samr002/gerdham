import { useEffect, useRef, useState } from "react";
import type { Annot } from "./annot";
import { useI18n } from "./i18n";

/** Drawings and notes on a blank 16:9 frame (no video). The person sharing their screen sees what others draw without
 *  a live copy of their own screen (which would create an endless mirror when the meeting window is itself shared). */
export function DrawingsBoard({ ann, names, aspect: aspect0 = 16 / 9, track }: { ann: Annot; names: Record<number, string>; aspect?: number; track?: MediaStreamTrack | null }) {
  const { t } = useI18n();
  const vid = useRef<HTMLVideoElement>(null);
  const [vaspect, setVaspect] = useState(0);
  const [showScr, setShowScr] = useState(true);
  // Screen shares of a whole monitor contain this very tab, so a live copy would repeat itself; dim it so the repeats fade fast.
  const surface = (track?.getSettings() as { displaySurface?: string } | undefined)?.displaySurface;
  const dim = surface === "monitor";
  useEffect(() => {
    const v = vid.current; if (!v || !track || !showScr) return;
    v.srcObject = new MediaStream([track]); v.play().catch(() => {});
    const m = () => v.videoWidth && setVaspect(v.videoWidth / v.videoHeight);
    v.addEventListener("loadedmetadata", m); v.addEventListener("resize", m); m();
    return () => { v.removeEventListener("loadedmetadata", m); v.removeEventListener("resize", m); v.srcObject = null; };
  }, [track, showScr]);
  const aspect = track && showScr && vaspect ? vaspect : aspect0;
  const box = useRef<HTMLDivElement>(null); const cv = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 320, h: 180 });
  const [who, setWho] = useState<string>("");
  const last = useRef(0);

  useEffect(() => {
    const el = box.current; if (!el) return;
    const calc = () => { const W = el.clientWidth, H = el.clientHeight; const w = Math.min(W, H * aspect); setSize({ w: Math.max(1, w), h: Math.max(1, w / aspect) }); };
    calc(); const ro = new ResizeObserver(calc); ro.observe(el); return () => ro.disconnect();
  }, [aspect]);

  useEffect(() => {
    const c = cv.current; if (!c) return;
    const dpr = window.devicePixelRatio || 1;
    c.width = size.w * dpr; c.height = size.h * dpr;
    const g = c.getContext("2d")!; g.scale(dpr, dpr); g.lineCap = "round"; g.lineJoin = "round";
    for (const s of ann.strokes) {
      if (!s.pts.length) continue;
      g.strokeStyle = s.color; g.lineWidth = Math.max(2, s.width); g.beginPath();
      g.moveTo(s.pts[0][0] * size.w, s.pts[0][1] * size.h);
      for (const p of s.pts.slice(1)) g.lineTo(p[0] * size.w, p[1] * size.h);
      if (s.pts.length === 1) g.lineTo(s.pts[0][0] * size.w + 0.1, s.pts[0][1] * size.h);
      g.stroke();
    }
  }, [ann.strokes, size]);

  // "Name is drawing" hint for a few seconds after someone else adds to the drawing.
  useEffect(() => {
    const s = ann.strokes[ann.strokes.length - 1]; const n = ann.notes[ann.notes.length - 1];
    const sig = ann.strokes.reduce((a, x) => a + x.pts.length, 0) + ann.notes.length * 1000;
    if (sig === last.current) return; last.current = sig;
    const uid = n && !s ? n.u : (s?.u ?? n?.u);
    if (uid === undefined || uid === ann.me) return;
    setWho(names[uid] ?? "…");
    const tm = setTimeout(() => setWho(""), 3000); return () => clearTimeout(tm);
  }, [ann.strokes, ann.notes, ann.me, names]);

  return (
    <div ref={box} className="board">
      <div className="boardframe" style={{ width: size.w, height: size.h }}>
        {track && showScr && <video ref={vid} className={`boardvid${dim ? " dim" : ""}`} muted playsInline autoPlay />}
        <canvas ref={cv} style={{ width: "100%", height: "100%", position: "relative" }} />
        {ann.notes.map((n) => <div key={n.id} className="note" style={{ left: `${n.x * 100}%`, top: `${n.y * 100}%` }}>{n.text}</div>)}
        {who && <div className="whodraws">✏ {who}</div>}
        {track && <button className="boardeye" onClick={() => setShowScr(!showScr)} title={showScr ? t("hideMyScreen") : t("showMyScreen")} aria-label={showScr ? t("hideMyScreen") : t("showMyScreen")}>{showScr ? "◐" : "◯"}</button>}
      </div>
    </div>
  );
}
