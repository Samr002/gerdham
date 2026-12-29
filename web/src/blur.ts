import { Track, type LocalVideoTrack, type Room } from "livekit-client";

// Background blur runs on the person's own device (MediaPipe segmentation, files served from our own server under /mediapipe).
let proc: unknown = null;
export async function applyBlur(room: Room, on: boolean): Promise<boolean> {
  const track = room.localParticipant.getTrackPublication(Track.Source.Camera)?.track as LocalVideoTrack | undefined;
  if (!track) return !on;
  try {
    if (on) {
      const m = await import("@livekit/track-processors");
      if (!m.supportsBackgroundProcessors()) return false;
      proc = m.BackgroundProcessor({ mode: "background-blur", blurRadius: 14, assetPaths: { tasksVisionFileSet: "/mediapipe", modelAssetPath: "/mediapipe/selfie_segmenter.tflite" } });
      await track.setProcessor(proc as never);
    } else { await track.stopProcessor(); proc = null; }
    return true;
  } catch { proc = null; return false; }
}

export async function setNoiseSuppression(room: Room, on: boolean) {
  const mic = room.localParticipant.getTrackPublication(Track.Source.Microphone)?.track;
  if (mic && "restartTrack" in mic) await (mic as unknown as { restartTrack: (o: object) => Promise<void> }).restartTrack({ noiseSuppression: on, echoCancellation: true, autoGainControl: true }).catch(() => {});
}
