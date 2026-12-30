# Meeting notes: deploy steps (NOT done yet, waiting for owner's OK)

What it is: host/co-host starts "Meeting notes" (Persian or English). Every participant's own browser records their own mic
(Opus, 8 s chunks, only while unmuted and not opted out) and uploads it. When notes stop, the API worker converts each speaker's
audio with ffmpeg, runs `gerdham-asr` (tinyasr, Apache-2.0) on the server, merges by time into "who said what", stores the text,
deletes the sound. Text kept 30 days (GERDHAM_NOTES_DAYS). Readable by host, co-hosts, owner, people who joined that meeting.
No outside service at runtime.

## One-time on the Iran server (do not touch nginx/RustDesk/other sites)
1. `apt-get install -y ffmpeg` (check it works from the Iran mirror first; otherwise a static ffmpeg binary into /opt/gerdham/bin).
2. `mkdir -p /opt/gerdham/asr` and put there: `fa.tzf`, `en-fa.tzf`, `silero_vad.onnx` (gunzip from
   https://huggingface.co/TelegramMessenger/TinyASR/resolve/main/models/{fa.tzf.gz,en-fa.tzf.gz,silero_vad.onnx.gz}; the server reached HF on 2026-12-30).
3. Copy `gerdham-asr` (built from server/src/bin/asr.rs, `cargo zigbuild --release --target x86_64-unknown-linux-gnu.2.35`) to /opt/gerdham/bin/gerdham-asr.
4. Add to /etc/gerdham/gerdham.env: `GERDHAM_ASR_DIR=/opt/gerdham/asr` and `GERDHAM_ASR_BIN=/opt/gerdham/bin/gerdham-asr`
   (optional: GERDHAM_FFMPEG, GERDHAM_NOTES_DAYS, GERDHAM_NOTES_FILTER).
5. Normal release routine: back up DB, deploy new server binary (restart API only when no call is running) and web dist.
Without GERDHAM_ASR_DIR the feature stays hidden.

## Measured (Iran server, 2026-12-30)
Persian FLEURS read speech 7.5 min: CER 1.9 %, WER about 8-10 %; with phone-band + noise 23 %. 12x realtime on one thread, 183 MB RAM.
Server-side denoise/filters did NOT help recognition (21.4 % none, 22.4-23.5 % filtered), so none by default.
Notes use the raw mic (before AI noise removal) for the same reason.
Limits: only people who stay on the page upload; closing the tab loses their later audio; mobile Safari in the background may stop recording.
No summary / action items: that needs a language model, not available offline here.
