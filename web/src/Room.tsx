import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Room, RoomEvent, Track, VideoPresets, ScreenSharePresets, type Participant, type TrackPublication } from "livekit-client";
import { api, type MeetingInfo } from "./api";
import { Whiteboard } from "./whiteboard";
import { applyBlur, setNoiseSuppression } from "./blur";
import { applyDenoise } from "./denoise";
import { useI18n } from "./i18n";
import { PAv } from "./avatar";
import { ScreenTile, useAnnotations } from "./annot";
import { RecButton } from "./rec";
import { DrawingsBoard } from "./board";
import { createPortal } from "react-dom";
import { canFullscreen, enterFs, exitFs, fsElement } from "./fs";
import { BY_EMOJI, I } from "./icons";
import { useMeetData } from "./meetdata";
import { ChatPanel, PeoplePanel } from "./panels";
import { ScribeUploader } from "./scribe";

function VideoEl({ pub, muted, mirror }: { pub: TrackPublication; muted?: boolean; mirror?: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const el = ref.current, tr = pub.track;
    if (!el || !tr) return;
    tr.attach(el);
    return () => { tr.detach(el); };
  }, [pub, pub.track]);
  const back = (pub.track?.mediaStreamTrack?.getSettings?.().facingMode) === "environment";
  return <video ref={ref} autoPlay playsInline muted={muted} className={mirror && !back ? "mirror" : undefined} />;
}

function AudioEl({ pub }: { pub: TrackPublication }) {
  const ref = useRef<HTMLAudioElement>(null);
  useEffect(() => {
    const el = ref.current, tr = pub.track;
    if (!el || !tr) return;
    tr.attach(el);
    return () => { tr.detach(el); };
  }, [pub, pub.track]);
  return <audio ref={ref} autoPlay />;
}

function Tile({ p, speaking, hand, pinned, onPin }: { p: Participant; speaking: boolean; hand?: boolean; pinned?: boolean; onPin?: () => void }) {
  const cam = p.getTrackPublication(Track.Source.Camera);
  const mic = p.getTrackPublication(Track.Source.Microphone);
  const showVideo = cam?.track && !cam.isMuted;
  const q = String(p.connectionQuality); const bars = q === "excellent" ? 3 : q === "good" ? 2 : q === "poor" ? 1 : q === "lost" ? 0 : -1;
  return (
    <div className={`tile${speaking ? " speaking" : ""}`} onDoubleClick={onPin}>
      {showVideo ? <VideoEl pub={cam!} muted={p.isLocal} mirror={p.isLocal} /> : <PAv p={p} />}
      {!p.isLocal && mic?.track && <AudioEl pub={mic} />}
      {hand && <div className="handbadge">✋</div>}
      {bars >= 0 && <div className={`qual q${bars}`} title={q}><i /><i /><i /></div>}
      {onPin && <button className={`pinbtn${pinned ? " on" : ""}`} onClick={(e) => { e.stopPropagation(); onPin(); }} aria-label="pin">📌</button>}
      <div className="label">{p.name || p.identity}{p.isLocal ? " (you)" : ""}{mic?.isMuted !== false ? " 🔇" : ""}</div>
    </div>
  );
}

/** Fixed-size tiles (16:9, never cropped) laid out to use the whole area without scrolling, for 1 to 20+ people. */
function useFit(n: number, strip: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 320, h: 180 });
  const calc = useCallback(() => {
    const el = ref.current; if (!el) return;
    const W = el.clientWidth, H = el.clientHeight, gap = 8;
    if (strip) { const h = Math.max(48, Math.min(H, 96)); setSize({ w: Math.round(h * 16 / 9), h }); return; }
    let best = { w: 0, h: 0 };
    for (let c = 1; c <= Math.max(1, n); c++) {
      const r = Math.ceil(n / c);
      const w = Math.min((W - gap * (c - 1)) / c, ((H - gap * (r - 1)) / r) * 16 / 9);
      if (w > best.w) best = { w, h: w * 9 / 16 };
    }
    if (best.w > 0) setSize({ w: Math.floor(best.w), h: Math.floor(best.h) });
  }, [n, strip]);
  useLayoutEffect(() => {
    calc();
    const el = ref.current; if (!el) return;
    const ro = new ResizeObserver(calc); ro.observe(el);
    return () => ro.disconnect();
  }, [calc]);
  return { ref, size };
}

function Tiles({ people, speakers, strip, hands, pinned, onPin }: { people: Participant[]; speakers: string[]; strip: boolean; hands: Set<string>; pinned: string | null; onPin: (id: string | null) => void }) {
  const { ref, size } = useFit(people.length, strip);
  return (
    <div ref={ref} className={strip ? "strip" : "fit"}>
      {people.map((p) => (
        <div key={p.identity} className="slot" style={{ width: size.w, height: size.h }}>
          <Tile p={p} speaking={speakers.includes(p.identity)} hand={hands.has(p.identity)} pinned={pinned === p.identity} onPin={() => onPin(pinned === p.identity ? null : p.identity)} />
        </div>
      ))}
    </div>
  );
}

function Btn({ icon, label, badge, ...rest }: { icon: string; label: string; badge?: number } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button {...rest} title={label} aria-label={label}><span className="ic">{BY_EMOJI[icon] ?? icon}{badge ? <em className="bdg">{badge > 9 ? "9+" : badge}</em> : null}</span><span className="tx">{label}</span></button>;
}

// Shared screen: full HD, detail over smoothness (text stays readable).
const SHARE_OPTS = { contentHint: "detail" as const, resolution: ScreenSharePresets.h1080fps30.resolution };
const IOS = typeof navigator !== "undefined" && (/iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1));

export function MeetingRoom({ slug, title, onLeave, startMic = true, startCam = true, passcode = "", canEnd = false }: { slug: string; title: string; onLeave: () => void; startMic?: boolean; startCam?: boolean; passcode?: string; canEnd?: boolean }) {
  const { t } = useI18n();
  const [room] = useState(() => new Room({
    // pauseVideoInBackground off: a host who shares another window has this tab hidden but must still record everyone's video.
    adaptiveStream: { pauseVideoInBackground: false }, dynacast: true,
    audioCaptureDefaults: { noiseSuppression: true, echoCancellation: true, autoGainControl: true },
    // Picture quality: 720p camera (phones 360p) at a higher bitrate; screen shares keep full resolution (sharp text) and drop frames first when the network is short.
    publishDefaults: { simulcast: true, videoEncoding: (/Android|iPhone|iPad|Mobile/i.test(navigator.userAgent) ? VideoPresets.h360 : VideoPresets.h720).encoding, screenShareEncoding: ScreenSharePresets.h1080fps30.encoding, degradationPreference: "maintain-resolution", dtx: true, red: true, audioPreset: { maxBitrate: 40_000 } },
    // Phones: 360p capture is plenty for a tile and saves battery, heat and uplink.
    videoCaptureDefaults: { resolution: (/Android|iPhone|iPad|Mobile/i.test(navigator.userAgent) ? VideoPresets.h360 : VideoPresets.h720).resolution },
  }));
  const [, force] = useState(0);
  const [error, setError] = useState("");
  const [connected, setConnected] = useState(false);
  const [lost, setLost] = useState(false);
  const [mics, setMics] = useState<MediaDeviceInfo[]>([]);
  const [cams, setCams] = useState<MediaDeviceInfo[]>([]);
  const [outs, setOuts] = useState<MediaDeviceInfo[]>([]);
  const [settings, setSettings] = useState(false);
  const [pip, setPip] = useState<Window | null>(null);
  const [needAudio, setNeedAudio] = useState(false);
  const picked = useRef({ audioinput: false, audiooutput: false, videoinput: false });
  const [speakers, setSpeakers] = useState<string[]>([]);
  const box = useRef<HTMLDivElement>(null);
  const ann = useAnnotations(slug, connected);
  const [side, setSide] = useState<null | "chat" | "people">(null);
  const [sideShown, setSideShown] = useState<null | "chat" | "people">(null); // kept after closing so the panel can slide out
  useEffect(() => { if (side) setSideShown(side); }, [side]);
  const [view, setView] = useState<"gallery" | "speaker">("gallery");
  const [pinned, setPinned] = useState<string | null>(null);
  const [reactOpen, setReactOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const lastSp = useRef<string | null>(null);
  const md = useMeetData(room, connected);
  const [info, setInfo] = useState<MeetingInfo | null>(null);
  const [secOpen, setSecOpen] = useState(false);
  const [blur, setBlur] = useState(false); const [fxMsg, setFxMsg] = useState(""); const [noise, setNoise] = useState(true); const [aiNoise, setAiNoise] = useState(false);
  const [pcDraft, setPcDraft] = useState(""); const [saved, setSaved] = useState(false);
  useEffect(() => { md.setChatOpen(side === "chat"); }, [side]); // eslint-disable-line react-hooks/exhaustive-deps
  const annRef = useRef(ann); annRef.current = ann;
  const rerender = () => force((n) => n + 1);
  const isMod = ann.host;
  // Meeting notes: while the server says notes are on, my own microphone is sent for transcription (unless I leave myself out).
  const [inNotes, setInNotes] = useState(true); const [notesEnabled, setNotesEnabled] = useState(false); const [askLang, setAskLang] = useState(false);
  useEffect(() => { setInNotes(true); }, [ann.scribe]);
  useEffect(() => { if (connected && isMod) api.notes().then((r) => setNotesEnabled(r.enabled)).catch(() => {}); }, [connected, isMod]);
  useEffect(() => {
    if (!connected || !ann.scribe || !inNotes) return;
    let up: ScribeUploader | null = null;
    try { up = new ScribeUploader(room, ann.scribe); } catch { /* browser cannot record */ }
    return () => { up?.stop(); };
  }, [connected, ann.scribe, inNotes, room]);
  // AI noise removal follows the published mic (it is re-applied when the mic track is created again).
  const micSid = room.localParticipant.getTrackPublication(Track.Source.Microphone)?.trackSid;
  useEffect(() => {
    if (!connected || !micSid) return;
    applyDenoise(room, aiNoise).then((ok) => { if (!ok && aiNoise) setAiNoise(false); });
  }, [connected, micSid, aiNoise]); // eslint-disable-line react-hooks/exhaustive-deps
  const loadInfo = () => api.meeting(slug).then(setInfo).catch(() => {});
  useEffect(() => {
    if (!connected || !isMod) return;
    loadInfo(); const i = setInterval(() => { if (!document.hidden) loadInfo(); }, 3000); return () => clearInterval(i);
  }, [connected, isMod, slug]); // eslint-disable-line react-hooks/exhaustive-deps
  const camOnNow = room.localParticipant.isCameraEnabled;
  useEffect(() => {
    if (!connected || !camOnNow) return;
    let live = true; setFxMsg(blur ? t("bgLoading") : "");
    applyBlur(room, blur).then((ok) => { if (!live) return; setFxMsg(ok ? "" : blur ? t("bgFail") : ""); if (!ok && blur) setBlur(false); });
    return () => { live = false; };
  }, [blur, camOnNow, connected]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    let dead = false;
    const evs = [RoomEvent.ParticipantConnected, RoomEvent.ParticipantDisconnected, RoomEvent.TrackSubscribed, RoomEvent.TrackUnsubscribed,
      RoomEvent.TrackPublished, RoomEvent.TrackUnpublished, RoomEvent.LocalTrackPublished, RoomEvent.LocalTrackUnpublished,
      RoomEvent.TrackMuted, RoomEvent.TrackUnmuted, RoomEvent.ActiveSpeakersChanged, RoomEvent.ConnectionQualityChanged];
    // Quality and speaker events fire several times a second with 10-20 people: batch them into at most one redraw per 250 ms.
    let timer: number | undefined;
    const soon = () => { if (timer === undefined) timer = window.setTimeout(() => { timer = undefined; rerender(); }, 250); };
    const noisy = new Set<string>([RoomEvent.ConnectionQualityChanged, RoomEvent.ActiveSpeakersChanged]);
    evs.forEach((e) => room.on(e, (...a: unknown[]) => {
      if (e === RoomEvent.ActiveSpeakersChanged) {
        const ids = (a[0] as Participant[]).map((x) => x.identity);
        setSpeakers((cur) => (cur.length === ids.length && cur.every((x, i) => x === ids[i]) ? cur : ids));
      }
      if (noisy.has(e)) soon(); else rerender();
    }));
    const refreshDevices = async () => {
      const [a, v, o] = await Promise.all([Room.getLocalDevices("audioinput", false), Room.getLocalDevices("videoinput", false), Room.getLocalDevices("audiooutput", false)].map((p) => p.catch(() => [] as MediaDeviceInfo[])));
      setMics(a); setCams(v); setOuts(o);
      // Headset plugged in/out: unless the user chose a device by hand, follow the system default (mic and speaker).
      for (const [kind, list] of [["audioinput", a], ["audiooutput", o]] as const) {
        const cur = room.getActiveDevice(kind);
        const gone = cur && cur !== "default" && !list.some((d) => d.deviceId === cur);
        if (list.length && (gone || (!picked.current[kind] && cur && cur !== "default"))) room.switchActiveDevice(kind, "default").catch(() => {});
      }
      rerender();
    };
    room.on(RoomEvent.MediaDevicesChanged, refreshDevices);
    room.on(RoomEvent.AudioPlaybackStatusChanged, () => setNeedAudio(!room.canPlaybackAudio));
    room.on(RoomEvent.Disconnected, () => { setConnected(false); if (!dead) setLost(true); });
    (async () => {
      try {
        // Ask for microphone and camera together, once, before anything else (also unlocks device names for Bluetooth headsets).
        // iOS Safari: stopping a probe stream and re-opening the mic right away often fails or leaves a silent track, so there LiveKit asks for permission itself.
        if (!IOS) {
          try { const st = await navigator.mediaDevices.getUserMedia({ audio: true, video: true }); st.getTracks().forEach((x) => x.stop()); }
          catch { try { const st = await navigator.mediaDevices.getUserMedia({ audio: true }); st.getTracks().forEach((x) => x.stop()); } catch { /* continue without */ } }
        }
        const j = await api.join(slug, passcode);
        await room.connect(j.url, j.token, j.ice_servers?.length ? { rtcConfig: { iceServers: j.ice_servers } } : undefined);
        if (dead) { room.disconnect(); return; }
        setConnected(true);
        await room.localParticipant.setMicrophoneEnabled(startMic).catch(async () => { await new Promise((res) => setTimeout(res, 700)); await room.localParticipant.setMicrophoneEnabled(startMic).catch(() => { setMicErr(true); setTimeout(() => setMicErr(false), 6000); }); });
        await room.localParticipant.setCameraEnabled(startCam).catch(() => {});
        await refreshDevices();
        setNeedAudio(!room.canPlaybackAudio);
      } catch { setError("connect"); }
    })();
    return () => { dead = true; room.disconnect(); };
  }, [room, slug]);

  // Phones: a call, Siri or switching apps can kill the mic/camera track. When the page is visible again, bring back what was on.
  useEffect(() => {
    const back = async () => {
      if (document.hidden || !connected) return;
      const p = room.localParticipant;
      try { await room.startAudio(); } catch { /* needs a tap, the button shows */ }
      for (const src of [Track.Source.Microphone, Track.Source.Camera] as const) {
        const pub = p.getTrackPublication(src); const mt = pub?.track?.mediaStreamTrack;
        if (pub?.track && !pub.isMuted && mt && mt.readyState === "ended") {
          await p.unpublishTrack(pub.track, true).catch(() => {});
          await (src === Track.Source.Microphone ? p.setMicrophoneEnabled(true) : p.setCameraEnabled(true)).catch(() => {});
        }
      }
      rerender();
    };
    document.addEventListener("visibilitychange", back); window.addEventListener("pageshow", back);
    return () => { document.removeEventListener("visibilitychange", back); window.removeEventListener("pageshow", back); };
  }, [room, connected]); // eslint-disable-line react-hooks/exhaustive-deps

  const canShare = typeof navigator.mediaDevices?.getDisplayMedia === "function";
  useEffect(() => { document.body.classList.add("inroom"); return () => document.body.classList.remove("inroom"); }, []);
  const lp = room.localParticipant;
  const all: Participant[] = [lp, ...Array.from(room.remoteParticipants.values())];
  const shares = all.map((p) => ({ p, pub: p.getTrackPublication(Track.Source.ScreenShare) })).filter((x) => x.pub?.track);
  const micOn = lp.isMicrophoneEnabled, camOn = lp.isCameraEnabled, sharing = lp.isScreenShareEnabled;
  const names: Record<number, string> = {};
  for (const p of all) names[Number(p.identity.replace(/^u/, ""))] = p.name || p.identity;
  // Windows desktop app: others' drawings are shown by a click-through overlay on the shared screen instead of a floating board.
  const desk = (window as unknown as { gerdhamDesktop?: { overlay: (s: unknown) => void; shareKind?: () => string | null } }).gerdhamDesktop;
  const [winShare, setWinShare] = useState(false); // desktop app: a single window is shared (no overlay, so use the floating board)
  const annNow = JSON.stringify([ann.strokes, ann.notes, ann.me, sharing, names]);
  useEffect(() => {
    if (!desk) return;
    desk.overlay(sharing ? { me: ann.me, strokes: ann.strokes, notes: ann.notes, names } : null);
  }, [annNow]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { desk?.overlay(null); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const openPip = async () => {
    const dpip = (window as unknown as { documentPictureInPicture?: { requestWindow: (o: object) => Promise<Window> } }).documentPictureInPicture;
    if (!dpip || pip) return;
    try {
      const w = await dpip.requestWindow({ width: 360, height: 230 });
      const st = w.document.createElement("style");
      st.textContent = Array.from(document.styleSheets).map((ss) => { try { return Array.from(ss.cssRules).map((r) => r.cssText).join("\n"); } catch { return ""; } }).join("\n");
      w.document.head.appendChild(st); w.document.body.className = "pipbody";
      w.addEventListener("pagehide", () => setPip(null));
      setPip(w);
    } catch { /* needs a user gesture or unsupported */ }
  };
  useEffect(() => { if (!sharing && pip) { pip.close(); setPip(null); } }, [sharing]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { pip?.close(); }, [pip]);

  if (speakers[0]) lastSp.current = speakers[0];
  const [micErr, setMicErr] = useState(false);
  // Phones: a muted or interrupted mic track can come back dead. Re-create it and retry once before giving up.
  const toggleMic = async () => {
    const want = !micOn; setMicErr(false);
    const enable = async () => {
      const pub = lp.getTrackPublication(Track.Source.Microphone);
      const mt = pub?.track?.mediaStreamTrack;
      if (want && pub?.track && mt && mt.readyState === "ended") await lp.unpublishTrack(pub.track, true).catch(() => {});
      await lp.setMicrophoneEnabled(want);
    };
    try { await enable(); } catch {
      await new Promise((res) => setTimeout(res, 600));
      try { await enable(); } catch { if (want) { setMicErr(true); setTimeout(() => setMicErr(false), 6000); } }
    }
    rerender();
  };
  const toggleShare = async () => {
    if (!connected) return;
    if (!canShare) { alert(t("noShareMobile")); return; }
    if (!sharing && !desk) openPip();
    await lp.setScreenShareEnabled(!sharing, SHARE_OPTS).catch(() => {});
    if (desk && !sharing) { const ws = desk.shareKind?.() === "window"; setWinShare(ws); if (ws) openPip(); } else if (sharing) setWinShare(false);
    rerender();
  };
  // Change what is shared (another window or screen) without leaving the meeting.
  const switchShare = async () => {
    await lp.setScreenShareEnabled(false).catch(() => {});
    const ok = await lp.setScreenShareEnabled(true, SHARE_OPTS).then(() => true, () => false);
    if (desk) { const ws = ok && desk.shareKind?.() === "window"; setWinShare(ws); if (ws) openPip(); }
    rerender();
  };
  const localShare = shares.find((x) => x.p.isLocal)?.pub;
  const kb = useRef<(e: KeyboardEvent) => void>(() => {});
  kb.current = (e) => {
    const tg = e.target as HTMLElement | null; if (tg && /^(INPUT|TEXTAREA|SELECT)$/.test(tg.tagName)) return;
    if (e.ctrlKey || e.metaKey || e.altKey || !connected) return;
    switch (e.key.toLowerCase()) {
      case "m": toggleMic(); break;
      case "v": lp.setCameraEnabled(!camOn).then(rerender); break;
      case "s": toggleShare(); break;
      case "h": md.toggleHand(); break;
      case "c": setSide((x) => (x === "chat" ? null : "chat")); break;
      case "p": setSide((x) => (x === "people" ? null : "people")); break;
      case "g": setView((v) => (v === "gallery" ? "speaker" : "gallery")); break;
      case "f": fsElement() ? exitFs() : box.current && enterFs(box.current); break;
      default: return;
    }
    e.preventDefault();
  };
  useEffect(() => { const h = (e: KeyboardEvent) => kb.current(e); window.addEventListener("keydown", h); return () => window.removeEventListener("keydown", h); }, []);
  const focus = all.find((p) => p.identity === pinned) ?? all.find((p) => p.identity === lastSp.current && !p.isLocal) ?? all.find((p) => !p.isLocal) ?? lp;
  const myHand = md.hands.has(lp.identity);

  if (error) return <div className="card"><div className="msg err">{t("connectFailed")}</div><button onClick={onLeave}>{t("leave")}</button></div>;
  return (
    <div className="room" ref={box}>
      <div className="body">
      <div className="stage">
        {md.wb.open && <div className="screens"><Whiteboard strokes={md.wb.strokes} onLocal={md.wbLocal} onSend={md.wbSend} onClear={md.wbClear} onClose={() => md.wbSet(false)} /></div>}
        {shares.length > 0 && (
          <div className={`screens${winShare && sharing ? " winshare" : ""}`}>
            {shares.map(({ p, pub }) => (
              <ScreenTile key={p.identity + "-screen"} pub={pub!} label={`${p.name || p.identity} — ${t("screen")}`} ann={ann} names={names} offscreen={p.isLocal && !winShare} />
            ))}
            {sharing && (
              <div className="tile selfshare">
                <div className={`selfcard${winShare ? " win" : ""}`}>
                  <div className="big">🖥</div>
                  <h3>{desk && !winShare ? t("sharingScreenNow") : winShare ? t("sharingWindowNow") : t("sharingScreenNow")}</h3>
                  <p className="hint">{desk && !winShare ? t("sharingDesktopHint") : winShare ? t("sharingWinHint") : t("sharingBoardHint")}</p>
                  {desk && !winShare && null}
                  {!desk && <DrawingsBoard ann={ann} names={names} track={localShare?.track?.mediaStreamTrack} />}
                  <div className="row"><button onClick={switchShare}>{t("switchShare")}</button><button className="danger" onClick={toggleShare}>{t("stopSharingBtn")}</button></div>
                </div>
              </div>
            )}
          </div>
        )}
        {shares.length === 0 && !md.wb.open && view === "speaker" && all.length > 1 ? (<>
          <div className="focus"><Tile p={focus} speaking={speakers.includes(focus.identity)} hand={md.hands.has(focus.identity)} pinned={pinned === focus.identity} onPin={() => setPinned(pinned === focus.identity ? null : focus.identity)} /></div>
          <Tiles people={all.filter((p) => p !== focus)} speakers={speakers} strip hands={md.hands} pinned={pinned} onPin={setPinned} />
        </>) : <Tiles people={all} speakers={speakers} strip={shares.length > 0 || md.wb.open} hands={md.hands} pinned={pinned} onPin={setPinned} />}
      </div>
      <div className={`sidewrap${side ? " open" : ""}`} inert={!side}>
        {sideShown === "chat" && <ChatPanel chat={md.chat} onSend={md.sendChat} onClose={() => setSide(null)} open={side === "chat"} />}
        {sideShown === "people" && <PeoplePanel people={all} hands={md.hands} isHost={ann.host} slug={slug} drawers={ann.drawers} canGrant={ann.host} info={info} mainHost={canEnd} onChanged={loadInfo} onGrant={(uid, on) => ann.send({ t: "grant", user: uid, on })} pinned={pinned} onPin={setPinned} onClose={() => setSide(null)} />}
      </div>
      </div>
      <div className="reacts" aria-hidden="true">{md.reactions.map((r) => <div key={r.id} className="rx" style={{ left: `${r.x}%` }}>{r.emoji}<small>{r.name}</small></div>)}</div>
      {micErr && <div className="toasts"><div className="toast err"><span className="ti">!</span><div><b>{t("micFail")}</b><small>{t("micFailHint")}</small></div></div></div>}
      {needAudio && <button className="enable-sound" onClick={() => room.startAudio().then(() => setNeedAudio(false))}>🔈 {t("enableSound")}</button>}
      {settings && (
        <div className="perm card">
          <h2>{t("settings")}</h2>
          <p className="hint">{t("shortcuts")}</p>
          <label className="chk"><input type="checkbox" checked={blur} onChange={(e) => setBlur(e.target.checked)} />{t("blur")}</label>
          <label className="chk"><input type="checkbox" checked={aiNoise} onChange={(e) => setAiNoise(e.target.checked)} />{t("aiNoise")}</label>
          <label className="chk"><input type="checkbox" checked={noise} disabled={aiNoise} onChange={(e) => { setNoise(e.target.checked); setNoiseSuppression(room, e.target.checked); }} />{t("noiseSup")}</label>
          {fxMsg && <p className="hint">{fxMsg}</p>}
          <label>{t("microphone")}</label>
          <select value={room.getActiveDevice("audioinput") ?? "default"} onChange={(e) => { picked.current.audioinput = true; room.switchActiveDevice("audioinput", e.target.value).then(rerender); }}>
            <option value="default">{t("defaultDevice")}</option>
            {mics.filter((d) => d.deviceId !== "default").map((d) => <option key={d.deviceId} value={d.deviceId}>{d.label || t("microphone")}</option>)}
          </select>
          {outs.length > 0 && <>
            <label>{t("speaker")}</label>
            <select value={room.getActiveDevice("audiooutput") ?? "default"} onChange={(e) => { picked.current.audiooutput = true; room.switchActiveDevice("audiooutput", e.target.value).then(rerender); }}>
              <option value="default">{t("defaultDevice")}</option>
              {outs.filter((d) => d.deviceId !== "default").map((d) => <option key={d.deviceId} value={d.deviceId}>{d.label || t("speaker")}</option>)}
            </select></>}
          <label>{t("camera")}</label>
          <select value={room.getActiveDevice("videoinput") ?? ""} onChange={(e) => { picked.current.videoinput = true; room.switchActiveDevice("videoinput", e.target.value).then(rerender); }}>
            {cams.map((d) => <option key={d.deviceId} value={d.deviceId}>{d.label || t("camera")}</option>)}
          </select>
          {"selectAudioOutput" in (navigator.mediaDevices ?? {}) && <button className="sm" onClick={async () => {
            try { const d = await (navigator.mediaDevices as unknown as { selectAudioOutput: () => Promise<MediaDeviceInfo> }).selectAudioOutput(); picked.current.audiooutput = true; await room.switchActiveDevice("audiooutput", d.deviceId); rerender(); } catch { /* cancelled */ }
          }}>🔈 {t("pickSpeaker")}</button>}
          <p className="hint">{t("deviceNote")}</p>
        </div>
      )}
      {isMod && info?.waiting && info.waiting.length > 0 && (
        <div className="waitbanner">
          <span>👤 <b>{info.waiting[0].name}</b> {t("waitingFor")}{info.waiting.length > 1 ? ` (+${info.waiting.length - 1})` : ""}</span>
          <button className="sm ok" onClick={() => api.admit(slug, { user_id: info.waiting![0].id, allow: true }).then(loadInfo)}>{t("admit")}</button>
          {info.waiting.length > 1 && <button className="sm" onClick={() => api.admit(slug, { all: true, allow: true }).then(loadInfo)}>{t("admitAll")}</button>}
          <button className="sm danger" onClick={() => api.admit(slug, { user_id: info.waiting![0].id, allow: false }).then(loadInfo)}>{t("deny")}</button>
        </div>)}
      {secOpen && isMod && (
        <div className="perm card">
          <h2>{t("security")}</h2>
          <label className="chk"><input type="checkbox" checked={!!info?.locked} onChange={(e) => api.meetingSettings(slug, { locked: e.target.checked }).then(loadInfo)} />{t("lockMeeting")}</label>
          <label className="chk"><input type="checkbox" checked={!!info?.waiting_room} onChange={(e) => api.meetingSettings(slug, { waiting_room: e.target.checked }).then(loadInfo)} />{t("waitingRoom")}</label>
          <label>{t("passcode")}</label>
          <div className="row"><div><input dir="auto" value={pcDraft} placeholder={info?.passcode || t("passcodeHint")} onChange={(e) => { setPcDraft(e.target.value); setSaved(false); }} maxLength={32} /></div>
            <button className="sm" onClick={() => api.meetingSettings(slug, { passcode: pcDraft }).then(() => { setSaved(true); loadInfo(); })}>{saved ? t("saved") : t("save")}</button></div>
          {info?.passcode ? <p className="hint">{t("passcode")}: <b>{info.passcode}</b></p> : null}
        </div>)}
      {ann.scribe && (
        <div className="scribepill"><i className="recdot" /><b>{t("notesOn")}</b><span>{inNotes ? t("notesYouIn") : t("notesYouOut")}</span>
          <button className="sm" onClick={() => setInNotes(!inNotes)}>{inNotes ? t("notesLeaveMeOut") : t("notesIncludeMe")}</button></div>)}
      {askLang && (
        <div className="perm card">
          <h2>{t("notesStart")}</h2><p className="hint">{t("notesAsk")}</p>
          <div className="row"><button className="gradbtn" onClick={() => { setAskLang(false); api.notesStart(slug, "fa").catch(() => {}); }}>فارسی</button>
            <button className="gradbtn" onClick={() => { setAskLang(false); api.notesStart(slug, "en").catch(() => {}); }}>English</button>
            <button onClick={() => setAskLang(false)}>{t("close")}</button></div>
        </div>)}
      {lost && <div className="msg err" style={{ textAlign: "center", padding: 8 }}>{t("callEnded")}</div>}
      {pip && createPortal(<div className="pipwrap">{winShare && localShare ? <ScreenTile pub={localShare} label={t("sharingWindowNow")} ann={ann} names={names} offscreen={false} /> : <DrawingsBoard ann={ann} names={names} track={localShare?.track?.mediaStreamTrack} />}</div>, pip.document.body)}
      <div className="controls">
        <Btn icon={micOn ? "🎤" : "🔇"} label={micOn ? t("mute") : t("unmute")} disabled={!connected} className={micOn ? "" : "off"} onClick={toggleMic} />
        <Btn icon={camOn ? "📷" : "🚫"} label={camOn ? t("camOff") : t("camOn")} disabled={!connected} className={camOn ? "" : "off"} onClick={async () => { await lp.setCameraEnabled(!camOn); rerender(); }} />
        <Btn icon="🖥" label={sharing ? t("stopShare") : t("shareScreen")} disabled={!connected} className={sharing ? "on" : ""} onClick={toggleShare} />
        {sharing && (!desk || winShare) && "documentPictureInPicture" in window && <Btn icon="🗔" label={t("floatBoard")} className={pip ? "on" : ""} onClick={() => (pip ? pip.close() : openPip())} />}
        {ann.host && connected && <RecButton room={room} slug={slug} title={title} onServerStart={md.wbResync} getNotes={() => annRef.current.notes} />}
        <div className="reactwrap">
          {reactOpen && <div className="reactbar">{["👍", "👏", "❤️", "😂", "😮", "🎉", "🖕"].map((e) => <button key={e} onClick={() => { md.react(e); setReactOpen(false); }}>{e}</button>)}</div>}
          <Btn icon="😊" label={t("react")} className={reactOpen ? "on" : ""} disabled={!connected} onClick={() => setReactOpen(!reactOpen)} />
        </div>
        <Btn icon="💬" label={t("chat")} className={side === "chat" ? "on" : ""} badge={md.unread || undefined} onClick={() => setSide(side === "chat" ? null : "chat")} />
        <Btn icon="👥" label={t("participants")} className={side === "people" ? "on" : ""} onClick={() => setSide(side === "people" ? null : "people")} />
        <div className="reactwrap">
          {moreOpen && (
            <div className="morebar" onClick={() => setMoreOpen(false)}>
              <Btn icon="✋" label={myHand ? t("lowerHand") : t("raiseHand")} className={myHand ? "on" : ""} disabled={!connected} onClick={md.toggleHand} />
              {shares.length === 0 && <Btn icon="▦" label={view === "gallery" ? t("speakerView") : t("galleryView")} onClick={() => setView(view === "gallery" ? "speaker" : "gallery")} />}
              <Btn icon="🧾" label={t("whiteboard")} className={md.wb.open ? "on" : ""} disabled={!connected} onClick={() => md.wbSet(!md.wb.open)} />
              {isMod && notesEnabled && <Btn icon="📝" label={ann.scribe ? t("notesStop") : t("notesStart")} className={ann.scribe ? "on" : ""} disabled={!connected} onClick={() => { if (ann.scribe) api.notesStop(slug).catch(() => {}); else setAskLang(true); }} />}
              {isMod && <Btn icon="🔒" label={t("security")} className={secOpen ? "on" : ""} badge={info?.waiting?.length || undefined} onClick={() => { setSecOpen(!secOpen); setSettings(false); }} />}
              <Btn icon="⚙️" label={t("settings")} className={settings ? "on" : ""} onClick={() => { setSettings(!settings); setSecOpen(false); }} />
              {canFullscreen() && <Btn icon="⛶" label={t("fullscreen")} onClick={() => (fsElement() ? exitFs() : box.current && enterFs(box.current))} />}
            </div>
          )}
          <Btn icon="⋯" label={t("more")} className={moreOpen ? "on" : ""} badge={(isMod && info?.waiting?.length) || undefined} onClick={() => setMoreOpen(!moreOpen)} />
        </div>
        {canEnd && <Btn icon="⏹" label={t("endMeeting")} className="danger" onClick={async () => { if (confirm(t("endMeeting") + "?")) { await api.endMeeting(slug).catch(() => {}); room.disconnect(); onLeave(); } }} />}
        <Btn icon="🚪" label={t("leave")} className="danger" onClick={() => { room.disconnect(); onLeave(); }} />
      </div>
    </div>
  );
}
