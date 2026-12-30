import type { Room } from "livekit-client";
import { Track, RoomEvent } from "livekit-client";
import { rawMicTrack } from "./denoise";

/**
 * Meeting notes, browser side: while notes are on, this person's own microphone is recorded (small Opus chunks) and sent to
 * the server, which transcribes it. Nothing is sent while the mic is off. The audio is deleted on the server after transcription.
 */
export class ScribeUploader {
  private ctx: AudioContext;
  private gain: GainNode;
  private src: MediaStreamAudioSourceNode | null = null;
  private rec: MediaRecorder;
  private part = Date.now().toString(36);
  private t0 = performance.now();
  private queue: Blob[] = [];
  private seq = 0;
  private busy = false;
  private stopped = false;
  private offRoom: () => void;
  private doneWaiters: (() => void)[] = [];

  constructor(private room: Room, private noteId: string) {
    const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    this.ctx = new AC();
    const dest = this.ctx.createMediaStreamDestination();
    this.gain = this.ctx.createGain();
    this.gain.connect(dest);
    this.ctx.resume().catch(() => {});
    const mime = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"].find((m) => MediaRecorder.isTypeSupported(m)) ?? "";
    this.rec = new MediaRecorder(dest.stream, { mimeType: mime || undefined, audioBitsPerSecond: 32000 });
    this.rec.ondataavailable = (e) => { if (e.data.size) { this.queue.push(e.data); this.pump(); } };
    this.rec.onstop = () => { this.stopped = true; this.pump(); };
    const sync = () => this.syncTrack();
    const evs = [RoomEvent.LocalTrackPublished, RoomEvent.LocalTrackUnpublished, RoomEvent.TrackMuted, RoomEvent.TrackUnmuted];
    evs.forEach((e) => room.on(e, sync));
    this.offRoom = () => evs.forEach((e) => room.off(e, sync));
    this.syncTrack();
    this.rec.start(8000);
  }

  /** Follows the published microphone (device switches, mute). Muted or no mic: silence, never the muted sound. */
  private syncTrack() {
    const pub = this.room.localParticipant.getTrackPublication(Track.Source.Microphone);
    // Speech recognition works better on the sound as captured (before AI noise removal), so use that when there is one.
    const mt = (rawMicTrack && rawMicTrack.readyState === "live" ? rawMicTrack : pub?.track?.mediaStreamTrack) ?? null;
    const live = !!mt && mt.readyState === "live" && !pub?.isMuted;
    if (this.src) { try { this.src.disconnect(); } catch { /* */ } this.src = null; }
    if (mt && live) { this.src = this.ctx.createMediaStreamSource(new MediaStream([mt])); this.src.connect(this.gain); }
    this.gain.gain.value = live ? 1 : 0;
  }

  private async pump() {
    if (this.busy) return; this.busy = true;
    try {
      while (this.queue.length) {
        const blob = this.queue[0];
        const age = Math.round(performance.now() - this.t0 - (this.seq === 0 ? 0 : 0));
        let ok = false;
        for (let attempt = 0; attempt < 6 && !ok; attempt++) {
          try {
            const r = await fetch(`/api/notes/${this.noteId}/audio/${this.part}/${this.seq}?age=${age}`, { method: "PUT", body: blob, credentials: "same-origin" });
            if (r.ok) { this.seq = (await r.json()).next ?? this.seq + 1; ok = true; }
            else if (r.status === 409) { const j = await r.json().catch(() => ({})); if (typeof j.next === "number") this.seq = j.next; else break; }
            else if (r.status >= 400 && r.status < 500 && r.status !== 429) { this.queue.length = 0; ok = true; break; } // closed or not allowed: stop trying
          } catch { /* offline: retry */ }
          if (!ok) await new Promise((res) => setTimeout(res, 1500 * (attempt + 1)));
        }
        if (ok) this.queue.shift(); else break;
      }
    } finally { this.busy = false; }
    if (this.stopped && !this.queue.length) {
      await fetch(`/api/notes/${this.noteId}/audio/${this.part}/done`, { method: "POST", credentials: "same-origin" }).catch(() => {});
      this.doneWaiters.splice(0).forEach((f) => f());
    } else if (this.queue.length && !this.stopped) setTimeout(() => this.pump(), 3000);
  }

  /** Sends what is left and tells the server this speaker is finished. */
  async stop() {
    this.offRoom();
    if (this.src) { try { this.src.disconnect(); } catch { /* */ } }
    const finished = new Promise<void>((res) => { this.doneWaiters.push(res); setTimeout(res, 20000); });
    if (this.rec.state !== "inactive") this.rec.stop(); else { this.stopped = true; this.pump(); }
    await finished;
    this.ctx.close().catch(() => {});
  }
}
