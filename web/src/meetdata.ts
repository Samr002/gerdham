import { avOf, uidOf } from "./avatar";
import { useCallback, useEffect, useRef, useState } from "react";
import { RoomEvent, type Room, type RemoteParticipant } from "livekit-client";

// In-meeting chat, raised hands and reactions travel over LiveKit data messages: no server code, nothing stored.
// (A person who joins later does not see earlier chat messages.)
export type ChatMsg = { id: string; from: string; name: string; text: string; ts: number; mine: boolean; uid?: number; av?: number };
export type WbStroke = { id: string; c: string; w: number; p: [number, number][] };
export type Reaction = { id: string; emoji: string; name: string; x: number };

const enc = new TextEncoder(), dec = new TextDecoder();
const rid = () => Math.random().toString(36).slice(2, 10);

export function useMeetData(room: Room, enabled: boolean) {
  const [chat, setChat] = useState<ChatMsg[]>([]);
  const [unread, setUnread] = useState(0);
  const [hands, setHands] = useState<Set<string>>(new Set());
  const [reactions, setReactions] = useState<Reaction[]>([]);
  const chatOpen = useRef(false);
  const [wbOpen, setWbOpen] = useState(false);
  const [wbStrokes, setWbStrokes] = useState<WbStroke[]>([]);
  const wbRef = useRef({ open: false, strokes: [] as WbStroke[] });
  wbRef.current = { open: wbOpen, strokes: wbStrokes };

  const pubWb = useCallback((obj: unknown) => room.localParticipant.publishData(enc.encode(JSON.stringify(obj)), { reliable: true, topic: "wb" }).catch(() => {}), [room]);
  const pushReaction = useCallback((emoji: string, name: string) => {
    const r = { id: rid(), emoji, name, x: 10 + Math.random() * 80 };
    setReactions((c) => [...c.slice(-12), r]);
    setTimeout(() => setReactions((c) => c.filter((x) => x.id !== r.id)), 3200);
  }, []);

  useEffect(() => {
    if (!enabled) return;
    const onData = (payload: Uint8Array, p?: RemoteParticipant, _k?: unknown, topic?: string) => {
      if (!p) return;
      let m: any; try { m = JSON.parse(dec.decode(payload)); } catch { return; } // eslint-disable-line @typescript-eslint/no-explicit-any
      if (topic === "chat" && typeof m.text === "string") {
        setChat((c) => [...c.slice(-199), { id: String(m.id ?? rid()), from: p.identity, name: p.name || p.identity, text: m.text.slice(0, 2000), ts: Date.now(), mine: false, uid: uidOf(p.identity), av: avOf(p) }]);
        if (!chatOpen.current) setUnread((n) => n + 1);
      } else if (topic === "hand") {
        setHands((h) => { const n = new Set(h); if (m.up) n.add(p.identity); else n.delete(p.identity); return n; });
      } else if (topic === "wb") {
        if (m.t === "open") setWbOpen(true);
        else if (m.t === "close") setWbOpen(false);
        else if (m.t === "clear") setWbStrokes([]);
        else if (m.t === "s" && Array.isArray(m.p)) setWbStrokes((cur) => {
          const i = cur.findIndex((x) => x.id === m.id);
          if (i < 0) return [...cur, { id: String(m.id), c: String(m.c), w: Number(m.w) || 3, p: m.p }];
          const n = cur.slice(); n[i] = { ...n[i], p: [...n[i].p, ...m.p] }; return n;
        });
        else if (m.t === "req") { if (wbRef.current.open) pubWb({ t: "full", strokes: wbRef.current.strokes }); }
        else if (m.t === "full" && Array.isArray(m.strokes)) setWbStrokes((cur) => (cur.length ? cur : m.strokes));
      } else if (topic === "react" && typeof m.e === "string") {
        pushReaction(m.e.slice(0, 8), p.name || p.identity);
      }
    };
    const onLeft = (p: RemoteParticipant) => setHands((h) => { if (!h.has(p.identity)) return h; const n = new Set(h); n.delete(p.identity); return n; });
    room.on(RoomEvent.DataReceived, onData as never); room.on(RoomEvent.ParticipantDisconnected, onLeft);
    return () => { room.off(RoomEvent.DataReceived, onData as never); room.off(RoomEvent.ParticipantDisconnected, onLeft); };
  }, [room, enabled, pushReaction, pubWb]);

  const pub = (topic: string, obj: unknown) => room.localParticipant.publishData(enc.encode(JSON.stringify(obj)), { reliable: true, topic }).catch(() => {});
  const sendChat = (text: string) => {
    const t = text.trim(); if (!t) return; const id = rid();
    setChat((c) => [...c.slice(-199), { id, from: room.localParticipant.identity, name: room.localParticipant.name || "me", text: t, ts: Date.now(), mine: true, uid: uidOf(room.localParticipant.identity), av: avOf(room.localParticipant) }]);
    pub("chat", { id, text: t });
  };
  const toggleHand = () => {
    const me = room.localParticipant.identity; const up = !hands.has(me);
    setHands((h) => { const n = new Set(h); if (up) n.add(me); else n.delete(me); return n; }); pub("hand", { up });
  };
  const react = (emoji: string) => { pushReaction(emoji, room.localParticipant.name || "me"); pub("react", { e: emoji }); };
  const wbSet = (open: boolean) => { setWbOpen(open); pubWb({ t: open ? "open" : "close" }); if (open) pubWb({ t: "req" }); };
  const wbLocal = (stroke: WbStroke) => setWbStrokes((cur) => { const i = cur.findIndex((x) => x.id === stroke.id); if (i < 0) return [...cur, stroke]; const n = cur.slice(); n[i] = { ...n[i], p: [...n[i].p, ...stroke.p] }; return n; });
  // Late-joining observers (the server recorder) cannot ask for the board: re-announce it when a recording starts.
  const wbResync = () => { if (wbRef.current.open) { pubWb({ t: "open" }); pubWb({ t: "full", strokes: wbRef.current.strokes }); } };
  const wbSend = (stroke: WbStroke) => pubWb({ t: "s", ...stroke });
  const wbClear = () => { setWbStrokes([]); pubWb({ t: "clear" }); };
  const setChatOpen = (o: boolean) => { chatOpen.current = o; if (o) setUnread(0); };
  return { chat, unread, hands, reactions, sendChat, toggleHand, react, setChatOpen, wb: { open: wbOpen, strokes: wbStrokes }, wbSet, wbLocal, wbSend, wbClear, wbResync };
}
