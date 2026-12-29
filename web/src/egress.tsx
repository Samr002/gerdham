import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { Room, RoomEvent, Track, type Participant, type RemoteTrack, type TrackPublication } from "livekit-client";
import { ScreenTile, useAnnotations } from "./annot";
import type { WbStroke } from "./meetdata";

// Page rendered by LiveKit Egress (server-side recording). It joins as a hidden recorder, shows what the meeting screen
// shows (videos, shared screen with drawings and notes, shared whiteboard) and logs START_RECORDING when ready.
// Route: /egress/:slug/:rec  (egress adds ?url=&token=). The :rec part is a short-lived read-only pass for the annotation socket.
function Vid({ pub }: { pub: TrackPublication }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => { const el = ref.current, tr = pub.track; if (!el || !tr) return; tr.attach(el); return () => { tr.detach(el); }; }, [pub, pub.track]);
  return <video ref={ref} autoPlay playsInline muted />;
}

function Tile({ p }: { p: Participant }) {
  const cam = p.getTrackPublication(Track.Source.Camera);
  const mic = p.getTrackPublication(Track.Source.Microphone);
  return (
    <div className="tile">
      {cam?.track && !cam.isMuted ? <Vid pub={cam} /> : <div className="avatar">{(p.name || p.identity).slice(0, 1).toUpperCase()}</div>}
      <div className="label">{p.name || p.identity}{mic?.isMuted !== false ? " 🔇" : ""}</div>
    </div>
  );
}

function useFit(n: number, strip: boolean) {
  const ref = useRef<HTMLDivElement>(null); const [size, setSize] = useState({ w: 320, h: 180 });
  useLayoutEffect(() => {
    const el = ref.current; if (!el) return;
    const calc = () => {
      const W = el.clientWidth, H = el.clientHeight, gap = 8;
      if (strip) { const h = Math.max(48, Math.min(H, 110)); setSize({ w: Math.round(h * 16 / 9), h }); return; }
      let best = 0;
      for (let c = 1; c <= Math.max(1, n); c++) { const r = Math.ceil(n / c); best = Math.max(best, Math.min((W - gap * (c - 1)) / c, ((H - gap * (r - 1)) / r) * 16 / 9)); }
      setSize({ w: Math.floor(best), h: Math.floor(best * 9 / 16) });
    };
    calc(); const ro = new ResizeObserver(calc); ro.observe(el); return () => ro.disconnect();
  }, [n, strip]);
  return { ref, size };
}

function WbView({ strokes }: { strokes: WbStroke[] }) {
  const box = useRef<HTMLDivElement>(null); const cv = useRef<HTMLCanvasElement>(null); const [size, setSize] = useState({ w: 640, h: 360 });
  useEffect(() => {
    const el = box.current; if (!el) return;
    const calc = () => { const w = Math.min(el.clientWidth, (el.clientHeight * 16) / 9); setSize({ w: Math.max(1, Math.floor(w)), h: Math.max(1, Math.floor((w * 9) / 16)) }); };
    calc(); const ro = new ResizeObserver(calc); ro.observe(el); return () => ro.disconnect();
  }, []);
  useEffect(() => {
    const c = cv.current; if (!c) return; c.width = size.w; c.height = size.h;
    const g = c.getContext("2d")!; g.lineCap = "round"; g.lineJoin = "round";
    for (const s of strokes) {
      if (!s.p.length) continue; g.strokeStyle = s.c; g.lineWidth = s.w; g.beginPath(); g.moveTo(s.p[0][0] * size.w, s.p[0][1] * size.h);
      for (const q of s.p.slice(1)) g.lineTo(q[0] * size.w, q[1] * size.h);
      if (s.p.length === 1) g.lineTo(s.p[0][0] * size.w + 0.1, s.p[0][1] * size.h); g.stroke();
    }
  }, [strokes, size]);
  return <div className="tile screen wbtile"><div ref={box} className="board" style={{ width: "100%", height: "100%" }}><canvas ref={cv} className="wbcanvas" style={{ width: size.w, height: size.h }} /></div></div>;
}

export function EgressPage() {
  const { slug = "", rec = "" } = useParams(); const [sp] = useSearchParams();
  const url = sp.get("url") ?? "", token = sp.get("token") ?? "";
  const [room] = useState(() => new Room({ adaptiveStream: false, dynacast: false }));
  const [, force] = useState(0); const [ready, setReady] = useState(false);
  const [wbOpen, setWbOpen] = useState(false); const [wb, setWb] = useState<WbStroke[]>([]);
  const ann = useAnnotations(slug, true, rec);

  useEffect(() => {
    document.body.classList.add("egressbody");
    const rerender = () => force((n) => n + 1);
    [RoomEvent.ParticipantConnected, RoomEvent.ParticipantDisconnected, RoomEvent.TrackSubscribed, RoomEvent.TrackUnsubscribed, RoomEvent.TrackPublished,
      RoomEvent.TrackUnpublished, RoomEvent.TrackMuted, RoomEvent.TrackUnmuted].forEach((e) => room.on(e, rerender));
    room.on(RoomEvent.TrackSubscribed, (t: RemoteTrack) => { if (t.kind === Track.Kind.Audio) { const el = t.attach(); el.style.display = "none"; document.body.appendChild(el); } });
    room.on(RoomEvent.TrackUnsubscribed, (t: RemoteTrack) => { t.detach().forEach((e) => e.remove()); });
    room.on(RoomEvent.DataReceived, ((payload: Uint8Array, _p: unknown, _k: unknown, topic?: string) => {
      if (topic !== "wb") return; let m: any; try { m = JSON.parse(new TextDecoder().decode(payload)); } catch { return; } // eslint-disable-line @typescript-eslint/no-explicit-any
      if (m.t === "open") setWbOpen(true); else if (m.t === "close") setWbOpen(false); else if (m.t === "clear") setWb([]);
      else if (m.t === "s" && Array.isArray(m.p)) setWb((cur) => { const i = cur.findIndex((x) => x.id === m.id); if (i < 0) return [...cur, { id: String(m.id), c: String(m.c), w: Number(m.w) || 3, p: m.p }]; const n = cur.slice(); n[i] = { ...n[i], p: [...n[i].p, ...m.p] }; return n; });
      else if (m.t === "full" && Array.isArray(m.strokes)) { setWb((cur) => (cur.length ? cur : m.strokes)); setWbOpen(true); }
    }) as never);
    room.on(RoomEvent.Disconnected, () => console.log("END_RECORDING"));
    room.connect(url, token).then(() => { setReady(true); rerender(); setTimeout(() => console.log("START_RECORDING"), 1500); }).catch(() => console.log("END_RECORDING"));
    return () => { room.disconnect(); };
  }, [room, url, token]);

  const all: Participant[] = [...room.remoteParticipants.values()];
  const shares = all.map((p) => ({ p, pub: p.getTrackPublication(Track.Source.ScreenShare) })).filter((x) => x.pub?.track);
  const strip = shares.length > 0 || wbOpen;
  const { ref, size } = useFit(all.length, strip);
  if (!ready) return <div className="egressroot" />;
  return (
    <div className="room egressroot" style={{ position: "fixed", inset: 0 }}>
      <div className="stage">
        {wbOpen ? <div className="screens"><WbView strokes={wb} /></div> : shares.length > 0 && (
          <div className="screens">{shares.map(({ p, pub }) => <ScreenTile key={p.identity} pub={pub!} label={`${p.name || p.identity}`} ann={ann} />)}</div>
        )}
        <div ref={ref} className={strip ? "strip" : "fit"}>
          {all.map((p) => <div key={p.identity} className="slot" style={{ width: size.w, height: size.h }}><Tile p={p} /></div>)}
        </div>
      </div>
    </div>
  );
}
