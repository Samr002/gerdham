import { useEffect, useRef, useState } from "react";
import { Track, type Participant } from "livekit-client";
import { api } from "./api";
import { Av, PAv } from "./avatar";
import { useI18n } from "./i18n";
import type { ChatMsg } from "./meetdata";
import type { MeetingInfo } from "./api";

export function ChatPanel({ chat, onSend, onClose, open = true }: { chat: ChatMsg[]; onSend: (t: string) => void; onClose: () => void; open?: boolean }) {
  const { t } = useI18n(); const [v, setV] = useState(""); const end = useRef<HTMLDivElement>(null);
  const inp = useRef<HTMLInputElement>(null);
  useEffect(() => { end.current?.scrollIntoView({ block: "end" }); }, [chat.length, open]);
  useEffect(() => { if (open) { const id = setTimeout(() => inp.current?.focus(), 260); return () => clearTimeout(id); } }, [open]);
  return (
    <aside className="side">
      <div className="sidehead"><h2>{t("chat")}</h2><button className="sm" onClick={onClose} aria-label={t("close")}>✕</button></div>
      <div className="chatlist">
        {chat.length === 0 && <p className="hint" style={{ textAlign: "center", marginTop: 24 }}>{t("chatEmpty")}</p>}
        {chat.map((m) => (
          <div key={m.id} className={`msgb${m.mine ? " mine" : ""}`}>
            <div className="who">{m.uid ? <Av id={m.uid} name={m.name} v={m.av} className="cava" /> : null}{m.mine ? t("you") : m.name} <span>{new Date(m.ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span></div>
            <div className="txt" dir="auto">{m.text}</div>
          </div>))}
        <div ref={end} />
      </div>
      <form className="chatin" onSubmit={(e) => { e.preventDefault(); onSend(v); setV(""); }}>
        <input dir="auto" value={v} onChange={(e) => setV(e.target.value)} placeholder={t("typeMessage")} maxLength={2000} ref={inp} />
        <button className="primary" style={{ width: "auto", margin: 0, padding: "10px 16px" }}>{t("send")}</button>
      </form>
    </aside>
  );
}

export function PeoplePanel({ people, hands, isHost, slug, drawers, canGrant, info, mainHost, onChanged, onGrant, pinned, onPin, onClose }: {
  people: Participant[]; hands: Set<string>; isHost: boolean; slug: string; drawers: number[]; canGrant: boolean; info: MeetingInfo | null; mainHost: boolean; onChanged: () => void;
  onGrant: (uid: number, on: boolean) => void; pinned: string | null; onPin: (id: string | null) => void; onClose: () => void;
}) {
  const { t } = useI18n();
  const remote = people.filter((p) => !p.isLocal);
  const live = (p: Participant) => { const m = p.getTrackPublication(Track.Source.Microphone); return m && !m.isMuted ? m : undefined; };
  const muteAll = () => { if (confirm(t("muteAll") + "?")) remote.forEach((p) => { const m = live(p); if (m) api.muteParticipant(slug, p.identity, m.trackSid).catch(() => {}); }); };
  return (
    <aside className="side">
      <div className="sidehead"><h2>{t("participants")} ({people.length})</h2><button className="sm" onClick={onClose} aria-label={t("close")}>✕</button></div>
      {isHost && remote.length > 0 && <div style={{ padding: "0 14px 8px" }}><button className="sm" onClick={muteAll}>🔇 {t("muteAll")}</button></div>}
      {isHost && info?.waiting && info.waiting.length > 0 && (
        <div className="waitlist"><div className="wl">{t("waitingTitle")} ({info.waiting.length})</div>
          {info.waiting.map((w) => (
            <div key={w.id} className="prow"><div className="pa">{w.name.slice(0, 1).toUpperCase()}</div><div className="grow pn" dir="auto">{w.name}</div>
              <button className="sm ok" onClick={() => api.admit(slug, { user_id: w.id, allow: true }).then(onChanged)}>{t("admit")}</button>
              <button className="sm danger" onClick={() => api.admit(slug, { user_id: w.id, allow: false }).then(onChanged)}>{t("deny")}</button></div>))}
        </div>)}
      <div className="plist">
        {people.map((p) => {
          const uid = Number(p.identity.replace(/^u/, "")); const mic = live(p);
          return (
            <div key={p.identity} className="prow">
              <PAv p={p} className="pa" />
              <div className="grow"><div className="pn" dir="auto">{p.name || p.identity}{p.isLocal ? ` (${t("you")})` : ""}</div>
                <div className="ps">{hands.has(p.identity) ? "✋ " : ""}{info?.cohosts?.includes(uid) ? `⭐ ${t("cohost")} ` : ""}{mic ? "" : "🔇"}{drawers.includes(uid) ? " ✏" : ""}</div></div>
              <button className={`sm${pinned === p.identity ? " on" : ""}`} title={t("pin")} onClick={() => onPin(pinned === p.identity ? null : p.identity)}>📌</button>
              {isHost && !p.isLocal && <>
                {mainHost && <button className={`sm${info?.cohosts?.includes(uid) ? " on" : ""}`} title={info?.cohosts?.includes(uid) ? t("removeCohost") : t("makeCohost")} onClick={() => api.cohost(slug, uid, !info?.cohosts?.includes(uid)).then(onChanged)}>⭐</button>}
                {canGrant && <button className={`sm${drawers.includes(uid) ? " on" : ""}`} title={t("drawAccess")} onClick={() => onGrant(uid, !drawers.includes(uid))}>✏</button>}
                {mic && <button className="sm" title={t("muteThem")} onClick={() => api.muteParticipant(slug, p.identity, mic.trackSid).catch(() => {})}>🔇</button>}
                <button className="sm danger" title={t("removeThem")} onClick={() => { if (confirm(`${t("removeThem")}: ${p.name || p.identity}?`)) api.removeParticipant(slug, p.identity).catch(() => {}); }}>✖</button>
              </>}
            </div>);
        })}
      </div>
    </aside>
  );
}
