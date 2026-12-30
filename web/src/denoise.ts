import { Track, type AudioProcessorOptions, type LocalAudioTrack, type Room, type TrackProcessor } from "livekit-client";
import { RnnoiseWorkletNode, loadRnnoise } from "@sapphi-red/web-noise-suppressor";
import workletUrl from "@sapphi-red/web-noise-suppressor/rnnoiseWorklet.js?url";
import wasmUrl from "@sapphi-red/web-noise-suppressor/rnnoise.wasm?url";
import simdUrl from "@sapphi-red/web-noise-suppressor/rnnoise_simd.wasm?url";

/** The microphone as captured, before AI noise removal. Meeting notes use it: speech recognition does better on unprocessed sound. */
export let rawMicTrack: MediaStreamTrack | null = null;

/**
 * AI noise removal (RNNoise, runs in the browser, files served by our own server). Steady and sudden noise (fans, keys, street)
 * is removed from the voice before it is sent. In a test with Persian speech plus pink noise the noise floor fell from -48 to -90 dBFS
 * with the speech level unchanged.
 */
function rnnoiseProcessor(): TrackProcessor<Track.Kind.Audio, AudioProcessorOptions> {
  let ctx: AudioContext | null = null; let node: RnnoiseWorkletNode | null = null; let src: MediaStreamAudioSourceNode | null = null;
  const self: TrackProcessor<Track.Kind.Audio, AudioProcessorOptions> = {
    name: "gerdham-rnnoise",
    processedTrack: undefined,
    async init(opts) {
      rawMicTrack = opts.track;
      ctx = new AudioContext({ sampleRate: 48000 }); // RNNoise works on 48 kHz
      await ctx.audioWorklet.addModule(workletUrl);
      const wasmBinary = await loadRnnoise({ url: wasmUrl, simdUrl });
      node = new RnnoiseWorkletNode(ctx, { maxChannels: 1, wasmBinary });
      src = ctx.createMediaStreamSource(new MediaStream([opts.track]));
      const dst = ctx.createMediaStreamDestination();
      src.connect(node); node.connect(dst);
      await ctx.resume().catch(() => {});
      self.processedTrack = dst.stream.getAudioTracks()[0];
    },
    async restart(opts) { await self.destroy(); await self.init(opts); },
    async destroy() {
      try { src?.disconnect(); node?.disconnect(); node?.destroy(); } catch { /* */ }
      await ctx?.close().catch(() => {});
      ctx = null; node = null; src = null; rawMicTrack = null; self.processedTrack = undefined;
    },
  };
  return self;
}

/**
 * Can this page compile WebAssembly at all? A strict Content-Security-Policy (no 'wasm-unsafe-eval') makes the compile fail, and the
 * RNNoise worklet then keeps running without a model and sends SILENCE. So this is checked before the processor is installed.
 */
let wasmOk: Promise<boolean> | null = null;
function canRunWasm(): Promise<boolean> {
  wasmOk ??= loadRnnoise({ url: wasmUrl, simdUrl }).then((bin) => WebAssembly.compile(bin)).then(() => true, () => false);
  return wasmOk;
}

/** Loudest sample of a track over ms milliseconds (used to prove the processed microphone is not silent). */
async function peakOf(track: MediaStreamTrack, ms: number): Promise<number> {
  const ctx = new AudioContext(); await ctx.resume().catch(() => {});
  const an = ctx.createAnalyser(); ctx.createMediaStreamSource(new MediaStream([track])).connect(an);
  const buf = new Float32Array(an.fftSize); let mx = 0; const t0 = Date.now();
  while (Date.now() - t0 < ms) { await new Promise((r) => setTimeout(r, 60)); an.getFloatTimeDomainData(buf); for (const v of buf) mx = Math.max(mx, Math.abs(v)); }
  await ctx.close().catch(() => {}); return mx;
}

/** Turns AI noise removal on or off for the published microphone. Returns false when the browser cannot do it (then the browser's own suppression stays). */
export async function applyDenoise(room: Room, on: boolean): Promise<boolean> {
  const track = room.localParticipant.getTrackPublication(Track.Source.Microphone)?.track as LocalAudioTrack | undefined;
  if (!track) return !on;
  try {
    if (on) {
      if (typeof AudioWorkletNode === "undefined") return false;
      if (!(await canRunWasm())) return false; // blocked by the page policy: keep the browser's own suppression
      if (track.getProcessor()?.name === "gerdham-rnnoise") return true;
      // The browser's own suppression is switched off so the two do not stack (echo cancellation and gain control stay on).
      await track.setProcessor(rnnoiseProcessor());
      await track.restartTrack({ noiseSuppression: false, echoCancellation: true, autoGainControl: true }).catch(() => {});
      // Safety net: if the processed sound is silent while the microphone itself is not, switch back at once.
      const raw = rawMicTrack, out = track.mediaStreamTrack;
      if (raw && out && out !== raw) {
        const [a, b] = await Promise.all([peakOf(raw, 2500), peakOf(out, 2500)]);
        if (a > 0.02 && b < a * 0.01) { try { await track.stopProcessor(); await track.restartTrack({ noiseSuppression: true, echoCancellation: true, autoGainControl: true }); } catch { /* */ } return false; }
      }
    } else if (track.getProcessor()) {
      await track.stopProcessor();
      await track.restartTrack({ noiseSuppression: true, echoCancellation: true, autoGainControl: true }).catch(() => {});
    }
    return true;
  } catch { try { await track.stopProcessor(); } catch { /* */ } return false; }
}
