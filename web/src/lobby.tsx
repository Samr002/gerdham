import { useEffect, useRef, useState } from "react";
import { useI18n } from "./i18n";
import { I } from "./icons";
import { Av } from "./avatar";
import { api, ApiError } from "./api";

/** Windows browser (not the desktop app): offer to open this meeting in the installed Gerdham app (gerdham://m/<slug>). */
const inBrowserOnWindows = () => !(window as unknown as { gerdhamDesktop?: unknown }).gerdhamDesktop && /Windows/i.test(navigator.userAgent);

/** Pre-join screen: camera preview, mic level, toggles. Camera and mic are released before the call starts. */
export function Lobby({ slug, title, host, userName, userId = 0, userAv = 0, isHost, ended, hasPasscode, scheduledAt, onJoin, onEnd, onHome }: {
  slug: string; title: string; host: string; userName: string; userId?: number; userAv?: number; isHost: boolean; ended: boolean; hasPasscode: boolean; scheduledAt: number | null;
  onJoin: (mic: boolean, cam: boolean, passcode: string) => void; onEnd: () => void; onHome: () => void;
}) {
  const { t, err } = useI18n();
  const [pc, setPc] = useState(""); const [phase, setPhase] = useState<"idle" | "waiting">("idle"); const [msg, setMsg] = useState("");
  const alive = useRef(true); useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const enter = async () => {
    setMsg("");
    try {
      for (;;) {
        const r = await api.join(slug, pc);
        if (!alive.current) return;
        if (!r.waiting) { onJoin(mic, cam && !camErr, pc); return; }
        setPhase("waiting"); await new Promise((res) => setTimeout(res, 2000)); if (!alive.current || phaseCancel.current) return;
      }
    } catch (x) { setPhase("idle"); setMsg(err(x instanceof ApiError ? x.code : "error")); }
  };
  const phaseCancel = useRef(false);
  const [cam, setCam] = useState(true); const [mic, setMic] = useState(true);
  const [camErr, setCamErr] = useState(false); const [level, setLevel] = useState(0);
  const [copied, setCopied] = useState(false);
  const video = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    if (!cam) return;
    let stream: MediaStream | null = null, dead = false;
    navigator.mediaDevices?.getUserMedia({ video: { width: 640, height: 360 } }).then((s) => {
      if (dead) { s.getTracks().forEach((x) => x.stop()); return; }
      stream = s; setCamErr(false); if (video.current) video.current.srcObject = s;
    }).catch(() => setCamErr(true));
    return () => { dead = true; stream?.getTracks().forEach((x) => x.stop()); if (video.current) video.current.srcObject = null; };
  }, [cam]);

  useEffect(() => {
    if (!mic) { setLevel(0); return; }
    let stream: MediaStream | null = null, ctx: AudioContext | null = null, raf = 0, dead = false;
    navigator.mediaDevices?.getUserMedia({ audio: true }).then((s) => {
      if (dead) { s.getTracks().forEach((x) => x.stop()); return; }
      stream = s; ctx = new AudioContext(); const an = ctx.createAnalyser(); an.fftSize = 512;
      ctx.createMediaStreamSource(s).connect(an); const buf = new Uint8Array(an.fftSize);
      const tick = () => { an.getByteTimeDomainData(buf); let m = 0; for (const v of buf) m = Math.max(m, Math.abs(v - 128)); setLevel(Math.min(1, m / 60)); raf = requestAnimationFrame(tick); };
      tick();
    }).catch(() => {});
    return () => { dead = true; cancelAnimationFrame(raf); stream?.getTracks().forEach((x) => x.stop()); ctx?.close().catch(() => {}); };
  }, [mic]);

  const url = `${location.origin}/m/${slug}`;
  const showVideo = cam && !camErr;
  return (
    <main>
      <div className="lobby">
        <div className="pv">
          {showVideo ? <video ref={video} autoPlay playsInline muted /> : (
            <div className="off"><div><Av id={userId} name={userName} v={userAv} style={{ width: 84, height: 84 }} />{camErr ? t("previewNoCam") : t("previewCamOff")}</div></div>
          )}
          <div className="meter" aria-hidden="true">{[0.15, 0.3, 0.45, 0.6, 0.8].map((th, i) => <i key={i} className={level > th ? "on" : ""} style={{ height: `${40 + i * 15}%` }} />)}</div>
          <div className="pvbar">
            <button className={`rbtn${mic ? "" : " off"}`} onClick={() => setMic(!mic)} title={mic ? t("mute") : t("unmute")} aria-label={mic ? t("mute") : t("unmute")}>{mic ? I.mic : I.micOff}</button>
            <button className={`rbtn${cam ? "" : " off"}`} onClick={() => setCam(!cam)} title={cam ? t("camOff") : t("camOn")} aria-label={cam ? t("camOff") : t("camOn")}>{cam ? I.cam : I.camOff}</button>
          </div>
        </div>
        <div>
          <h1 dir="auto">{title}</h1>
          <div className="who">{t("host")}: {host} · {t("youJoinAs")} <b>{userName}</b></div>
          {scheduledAt && !ended && <div className="sched">🗓 {t("startsAt")}: {new Date(scheduledAt * 1000).toLocaleString()}</div>}
          {ended ? <div className="msg err">{t("ended")}</div> : phase === "waiting" ? (
            <div className="waitbox"><div className="spin" />{t("waitingHost")}<button className="sm" onClick={() => { phaseCancel.current = true; setPhase("idle"); }}>{t("cancel")}</button></div>
          ) : (<>
            {hasPasscode && !isHost && <input dir="auto" value={pc} onChange={(e) => setPc(e.target.value)} placeholder={t("enterPasscode")} aria-label={t("passcode")} style={{ marginBottom: 10 }} />}
            <button className="primary bigjoin" onClick={() => { phaseCancel.current = false; enter(); }}>{t("join")}</button>
            {msg && <div className="msg err" role="alert">{msg}</div>}
          </>)}
          {!ended && inBrowserOnWindows() && <a className="openapp" href={`gerdham://m/${slug}`}><span>{t("openInApp")}</span><small>{t("openInAppHint")}</small></a>}
          <div className="shareurl"><input readOnly value={url} onFocus={(e) => e.target.select()} aria-label={t("shareLink")} />
            <button onClick={() => { navigator.clipboard?.writeText(url); setCopied(true); setTimeout(() => setCopied(false), 1500); }}>{copied ? t("copied") : t("copy")}</button></div>
          <div style={{ display: "flex", gap: 8, marginTop: 14 }}>
            <button className="sm" onClick={onHome}>← {t("appName")}</button>
            {isHost && !ended && <button className="sm danger" onClick={onEnd}>{t("endMeeting")}</button>}
          </div>
        </div>
      </div>
    </main>
  );
}
