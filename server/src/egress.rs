//! Server-side meeting recording with LiveKit Egress (RoomComposite + our own template page /egress/{slug}/{rec}).
//! Disabled unless GERDHAM_EGRESS_OUT is set (the path where the egress container sees the recordings folder).
//! The finished MP4 is stored as a normal recording row, so the existing 1-day public link and cleanup apply.
use crate::{routes::{b64, require_host, user_from}, util::*, Shared};
use axum::{extract::{Path, State}, http::{HeaderMap, StatusCode}, Json};
use hmac::{Hmac, Mac};
use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};

type R = Result<Json<Value>, (StatusCode, Json<Value>)>;
fn err(c: StatusCode, m: &str) -> (StatusCode, Json<Value>) { (c, Json(json!({ "error": m }))) }
fn internal<E: std::fmt::Debug>(e: E) -> (StatusCode, Json<Value>) { tracing::error!("{e:?}"); err(StatusCode::INTERNAL_SERVER_ERROR, "internal") }

fn out_dir() -> String { std::env::var("GERDHAM_EGRESS_OUT").unwrap_or_default().trim_end_matches('/').to_string() }
pub fn enabled() -> bool { !out_dir().is_empty() }
fn max_concurrent() -> i64 { std::env::var("GERDHAM_EGRESS_MAX").ok().and_then(|v| v.parse().ok()).unwrap_or(4) }
const MAX_HOURS: i64 = 6;

/// Free bytes on the volume holding the recordings (Linux `df`; None where unavailable, then only the size cap applies).
fn free_bytes(path: &str) -> Option<i64> {
    let o = std::process::Command::new("df").args(["--output=avail", "-B1", path]).output().ok()?;
    String::from_utf8_lossy(&o.stdout).lines().nth(1)?.trim().parse().ok()
}
fn min_free() -> i64 { (std::env::var("GERDHAM_MIN_FREE_GB").ok().and_then(|v| v.parse::<f64>().ok()).unwrap_or(6.0) * 1073741824.0) as i64 }

fn file_path(s: &Shared, id: &str, ext: &str) -> String { format!("{}/recordings/{}.{}", s.cfg.data_dir, id, ext) }

/// Short-lived read-only pass for the recorder page's annotation WebSocket (it has no user session).
pub fn rec_token(s: &Shared, slug: &str, exp: i64) -> String {
    let mut mac = Hmac::<sha2::Sha256>::new_from_slice(s.cfg.lk_secret.as_bytes()).unwrap();
    mac.update(format!("rec:{slug}:{exp}").as_bytes());
    format!("{exp}.{}", hex::encode(mac.finalize().into_bytes()))
}
pub fn verify_rec_token(s: &Shared, slug: &str, tok: &str) -> bool {
    let Some((exp, mac)) = tok.split_once('.') else { return false };
    let Ok(exp_n) = exp.parse::<i64>() else { return false };
    if exp_n < now() { return false; }
    let want = rec_token(s, slug, exp_n);
    want.split_once('.').map(|(_, m)| m.len() == mac.len() && m.bytes().zip(mac.bytes()).fold(0, |a, (x, y)| a | (x ^ y)) == 0).unwrap_or(false)
}

fn lk_token(s: &Shared) -> String {
    let n = now();
    let header = b64(br#"{"alg":"HS256","typ":"JWT"}"#);
    let claims = json!({"iss": s.cfg.lk_key, "sub": "gerdham-server", "nbf": n - 10, "exp": n + 60, "video": {"roomRecord": true}});
    let signing = format!("{header}.{}", b64(claims.to_string().as_bytes()));
    let mut mac = Hmac::<sha2::Sha256>::new_from_slice(s.cfg.lk_secret.as_bytes()).unwrap();
    mac.update(signing.as_bytes());
    format!("{signing}.{}", b64(&mac.finalize().into_bytes()))
}

async fn egress_call(s: &Shared, method: &str, body: Value) -> Option<Value> {
    let url = s.cfg.lk_url.replacen("ws://", "http://", 1).replacen("wss://", "https://", 1);
    let r = reqwest::Client::new().post(format!("{url}/twirp/livekit.Egress/{method}")).bearer_auth(lk_token(s)).json(&body)
        .timeout(std::time::Duration::from_secs(10)).send().await.ok()?;
    if !r.status().is_success() { tracing::warn!("egress {method}: {}", r.text().await.unwrap_or_default()); return None; }
    r.json().await.ok()
}

/// GET /meetings/{slug}/record
pub async fn status(State(s): State<Shared>, h: HeaderMap, Path(slug): Path<String>) -> R {
    require_host(&s, &h, &slug)?;
    let c = s.db.lock().unwrap();
    let row: Option<(String, i64)> = c.query_row("SELECT id,created_at FROM recordings WHERE slug=? AND kind='server' AND status='uploading' AND rec_start_ms IS NULL ORDER BY created_at DESC LIMIT 1",
        params![slug], |r| Ok((r.get(0)?, r.get(1)?))).optional().map_err(internal)?;
    Ok(Json(json!({ "enabled": enabled(), "active": row.is_some(), "started_at": row.map(|x| x.1) })))
}

/// POST /meetings/{slug}/record/start
pub async fn start(State(s): State<Shared>, h: HeaderMap, Path(slug): Path<String>, body: Option<Json<Value>>) -> R {
    if !enabled() { return Err(err(StatusCode::NOT_FOUND, "not_found")); }
    require_host(&s, &h, &slug)?;
    let lang = match body.as_ref().and_then(|b| b.0["lang"].as_str()) { Some("en") => "en", _ => "fa" };
    let (id, title, uid) = {
        let c = s.db.lock().unwrap();
        let u = user_from(&c, &h).ok_or_else(|| err(StatusCode::UNAUTHORIZED, "unauthorized"))?;
        let active_here: i64 = c.query_row("SELECT COUNT(*) FROM recordings WHERE slug=? AND kind='server' AND status='uploading' AND rec_start_ms IS NULL", params![slug], |r| r.get(0)).map_err(internal)?;
        if active_here > 0 { return Err(err(StatusCode::CONFLICT, "already_recording")); }
        let active: i64 = c.query_row("SELECT COUNT(*) FROM recordings WHERE kind='server' AND status='uploading' AND rec_start_ms IS NULL", [], |r| r.get(0)).map_err(internal)?;
        if active >= max_concurrent() { return Err(err(StatusCode::TOO_MANY_REQUESTS, "recording_busy")); }
        let total: i64 = c.query_row("SELECT COALESCE(SUM(size),0) FROM recordings", [], |r| r.get(0)).map_err(internal)?;
        if total + (active + 1) * 2 * 1073741824 > s.cfg.max_rec_bytes { return Err(err(StatusCode::INSUFFICIENT_STORAGE, "storage_full")); }
        if let Some(f) = free_bytes(&s.cfg.data_dir) { if f < min_free() { return Err(err(StatusCode::INSUFFICIENT_STORAGE, "disk_full")); } }
        let title: String = c.query_row("SELECT title FROM meetings WHERE slug=?", params![slug], |r| r.get(0)).map_err(internal)?;
        let id: String = (random_token() + &random_token()).chars().filter(|c| c.is_ascii_alphanumeric()).take(32).collect();
        c.execute("INSERT INTO recordings(id,slug,title,uploader_id,mime,kind,created_at) VALUES(?,?,?,?, 'video/mp4','server',?)", params![id, slug, title, u.id, now()]).map_err(internal)?;
        (id, title, u.id)
    };
    let _ = title;
    let exp = now() + MAX_HOURS * 3600 + 600;
    let page = format!("{}/egress/{}/{}", s.cfg.public_url_base(), slug, rec_token(&s, &slug, exp));
    let body = json!({
        "room_name": slug, "layout": "", "custom_base_url": page, "preset": "H264_720P_30",
        "file_outputs": [{ "file_type": "MP4", "filepath": format!("{}/{}.mp4", out_dir(), id) }],
    });
    match egress_call(&s, "StartRoomCompositeEgress", body).await.and_then(|v| v["egress_id"].as_str().map(String::from)) {
        Some(eid) => {
            s.db.lock().unwrap().execute("UPDATE recordings SET egress_id=? WHERE id=?", params![eid, id]).map_err(internal)?;
            // Subtitles: the meeting notes run alongside the recording (people who leave themselves out of the notes stay out of the subtitles).
            if let Some((nid, auto)) = crate::notes::begin_for_recording(&s, &slug, uid, lang) {
                let _ = s.db.lock().unwrap().execute("UPDATE recordings SET notes_id=?, notes_auto=? WHERE id=?", params![nid, auto as i64, id]);
            }
            Ok(Json(json!({"ok":true,"id":id})))
        }
        None => { s.db.lock().unwrap().execute("DELETE FROM recordings WHERE id=?", params![id]).map_err(internal)?; Err(err(StatusCode::BAD_GATEWAY, "recording_failed")) }
    }
}

/// POST /meetings/{slug}/record/stop (the finish step runs in the background loop)
pub async fn stop(State(s): State<Shared>, h: HeaderMap, Path(slug): Path<String>) -> R {
    require_host(&s, &h, &slug)?;
    stop_for_meeting(&s, &slug).await;
    Ok(Json(json!({"ok":true})))
}

/// Also called when a meeting ends.
pub async fn stop_for_meeting(s: &Shared, slug: &str) {
    if !enabled() { return; }
    let ids: Vec<String> = {
        let c = s.db.lock().unwrap();
        let mut st = c.prepare("SELECT egress_id FROM recordings WHERE slug=? AND kind='server' AND status='uploading' AND rec_start_ms IS NULL AND egress_id IS NOT NULL").unwrap();
        st.query_map(params![slug], |r| r.get::<_, String>(0)).unwrap().filter_map(Result::ok).collect()
    };
    for e in ids { egress_call(s, "StopEgress", json!({ "egress_id": e })).await; }
    stop_auto_notes(s, slug);
}

/// Notes that this recording started stop with it (notes started by the host by hand keep running).
fn stop_auto_notes(s: &Shared, slug: &str) {
    let auto: i64 = s.db.lock().unwrap().query_row("SELECT COUNT(*) FROM recordings WHERE slug=? AND kind='server' AND notes_auto=1 AND status='uploading'", params![slug], |r| r.get(0)).unwrap_or(0);
    if auto > 0 { crate::notes::stop_for_meeting(s, slug); }
}

/// Every 5 s: finish recordings whose egress completed (rename file, make the 1-day link), drop failed ones, stop overlong ones.
pub async fn finalize_loop(s: Shared) {
    if !enabled() { return; }
    // Subtitles interrupted by a restart: pick them up again.
    let waiting: Vec<(String, String, i64)> = {
        let c = s.db.lock().unwrap();
        let mut st = c.prepare("SELECT id,COALESCE(notes_id,''),COALESCE(rec_start_ms,created_at*1000) FROM recordings WHERE kind='server' AND status='uploading' AND rec_start_ms IS NOT NULL").unwrap();
        st.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).unwrap().filter_map(Result::ok).collect()
    };
    for (id, nid, start) in waiting { tokio::spawn(add_subtitles(s.clone(), id, nid, start)); }
    loop {
        tokio::time::sleep(std::time::Duration::from_secs(5)).await;
        let rows: Vec<(String, Option<String>, i64, String, Option<String>)> = {
            let c = s.db.lock().unwrap();
            let mut st = c.prepare("SELECT id,egress_id,created_at,slug,notes_id FROM recordings WHERE kind='server' AND status='uploading' AND rec_start_ms IS NULL").unwrap();
            st.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))).unwrap().filter_map(Result::ok).collect()
        };
        // Disk nearly full while recording: stop everything cleanly so the live site never runs out of space.
        if !rows.is_empty() && free_bytes(&s.cfg.data_dir).map(|f| f < min_free() / 3).unwrap_or(false) {
            tracing::warn!("disk almost full: stopping server recordings");
            for (_, eid, _, _, _) in &rows { if let Some(e) = eid { egress_call(&s, "StopEgress", json!({"egress_id": e})).await; } }
        }
        for (id, eid, created, slug, notes_id) in rows {
            let Some(eid) = eid else { if created < now() - 120 { drop_row(&s, &id).await; } continue };
            if created < now() - MAX_HOURS * 3600 { egress_call(&s, "StopEgress", json!({"egress_id": eid})).await; }
            let Some(v) = egress_call(&s, "ListEgress", json!({"egress_id": eid})).await else { continue };
            let status = v["items"][0]["status"].as_str().unwrap_or("");
            match status {
                "EGRESS_COMPLETE" | "EGRESS_LIMIT_REACHED" => {
                    let (src, dst) = (file_path(&s, &id, "mp4"), file_path(&s, &id, "bin"));
                    let size = tokio::fs::metadata(&src).await.map(|m| m.len() as i64).unwrap_or(0);
                    if size == 0 || tokio::fs::rename(&src, &dst).await.is_err() { drop_row(&s, &id).await; continue; }
                    stop_auto_notes(&s, &slug);
                    if let (Some(nid), true) = (notes_id.clone(), crate::notes::enabled()) {
                        // When the video file really starts (ns since epoch), so the subtitle times line up with it.
                        let fr = &v["items"][0]["file_results"][0];
                        let start_ms = fr["started_at"].as_str().and_then(|x| x.parse::<i64>().ok()).or(fr["started_at"].as_i64()).map(|ns| ns / 1_000_000).unwrap_or(created * 1000 + 4200);
                        let _ = s.db.lock().unwrap().execute("UPDATE recordings SET size=?, rec_start_ms=? WHERE id=? AND status='uploading'", params![size, start_ms, id]);
                        tracing::info!("server recording {id} saved ({size} bytes), waiting for subtitles");
                        tokio::spawn(add_subtitles(s.clone(), id.clone(), nid, start_ms));
                        continue;
                    }
                    let (tok, exp) = (random_token(), now() + s.cfg.link_hours * 3600);
                    let _ = s.db.lock().unwrap().execute("UPDATE recordings SET status='ready', size=?, token=?, expires_at=? WHERE id=? AND status='uploading'", params![size, tok, exp, id]);
                    tracing::info!("server recording {id} ready ({size} bytes)");
                }
                "EGRESS_FAILED" | "EGRESS_ABORTED" => { tracing::warn!("server recording {id} {status}"); drop_row(&s, &id).await; }
                _ => {}
            }
        }
    }
}

async fn drop_row(s: &Shared, id: &str) {
    let _ = tokio::fs::remove_file(file_path(s, id, "mp4")).await;
    let _ = tokio::fs::remove_file(file_path(s, id, "bin")).await;
    let _ = s.db.lock().unwrap().execute("DELETE FROM recordings WHERE id=?", params![id]);
}

fn srt_time(ms: i64) -> String { let ms = ms.max(0); format!("{:02}:{:02}:{:02},{:03}", ms / 3_600_000, ms / 60_000 % 60, ms / 1000 % 60, ms % 1000) }

/// Meeting-notes segments (seconds from the notes' start) to an SRT file positioned on the recording's own timeline.
/// Long paragraphs are cut into short lines; the time of a paragraph is shared between its lines by length.
fn build_srt(segs: &Value, notes_start_ms: i64, rec_start_ms: i64) -> String {
    let mut out = String::new(); let mut n = 0;
    for seg in segs.as_array().map(|a| a.as_slice()).unwrap_or(&[]) {
        let (Some(a), Some(b), Some(t)) = (seg["s"].as_f64(), seg["e"].as_f64(), seg["t"].as_str()) else { continue };
        let name = seg["name"].as_str().unwrap_or("");
        let (s0, e0) = (notes_start_ms + (a * 1000.0) as i64 - rec_start_ms, notes_start_ms + (b * 1000.0) as i64 - rec_start_ms);
        if e0 <= 0 { continue; }
        let mut lines: Vec<String> = Vec::new(); let mut cur = String::new();
        for w in t.split_whitespace() {
            if !cur.is_empty() && cur.chars().count() + 1 + w.chars().count() > 46 { lines.push(std::mem::take(&mut cur)); }
            if !cur.is_empty() { cur.push(' '); }
            cur.push_str(w);
        }
        if !cur.is_empty() { lines.push(cur); }
        let total: usize = lines.iter().map(|l| l.chars().count()).sum::<usize>().max(1);
        let (span, mut at) = ((e0 - s0).max(800 * lines.len().max(1) as i64), s0);
        for l in &lines {
            let d = span * l.chars().count() as i64 / total as i64;
            let (cs, ce) = (at.max(0), (at + d).max(0));
            at += d;
            if ce <= cs { continue; }
            n += 1;
            out.push_str(&format!("{n}\n{} --> {}\n{}: {}\n\n", srt_time(cs), srt_time(ce), name, l));
        }
    }
    out
}

/// Wait for the meeting notes of a recording, then put them into the saved file as a subtitle track (no re-encoding).
/// Whatever happens, the recording is made available in the end (without subtitles if the notes failed).
async fn add_subtitles(s: Shared, id: String, notes_id: String, rec_start_ms: i64) {
    let deadline = now() + 45 * 60;
    let notes = loop {
        match crate::notes::for_subtitles(&s, &notes_id) {
            Some((st, start, lang, Some(segs))) if st == "ready" => break Some((start, lang, segs)),
            Some((st, ..)) if st == "failed" => break None,
            None => break None,
            _ => {}
        }
        if now() > deadline { break None; }
        tokio::time::sleep(std::time::Duration::from_secs(5)).await;
    };
    let mut size = s.db.lock().unwrap().query_row("SELECT size FROM recordings WHERE id=?", params![id], |r| r.get::<_, i64>(0)).unwrap_or(0);
    if let Some((notes_start, lang, segs)) = notes {
        let srt = build_srt(&segs, notes_start, rec_start_ms);
        if !srt.is_empty() {
            let (src, tmp_srt, tmp_out) = (file_path(&s, &id, "bin"), file_path(&s, &id, "srt"), file_path(&s, &id, "sub.mp4"));
            let ok = async {
                tokio::fs::write(&tmp_srt, srt.as_bytes()).await.ok()?;
                let ffmpeg = std::env::var("GERDHAM_FFMPEG").unwrap_or_else(|_| "ffmpeg".into());
                let tag = format!("language={}", if lang == "en" { "eng" } else { "per" });
                let mut c = if cfg!(unix) { let mut c = tokio::process::Command::new("nice"); c.arg("-n").arg("10").arg(&ffmpeg); c } else { tokio::process::Command::new(&ffmpeg) };
                let o = c.args(["-v", "error", "-y", "-i", &src, "-i", &tmp_srt, "-map", "0", "-map", "1", "-c", "copy", "-c:s", "mov_text", "-metadata:s:s:0", &tag, "-f", "mp4", &tmp_out])
                    .stdin(std::process::Stdio::null()).output().await.ok()?;
                if !o.status.success() { tracing::warn!("subtitles for {id}: {}", String::from_utf8_lossy(&o.stderr).trim()); return None; }
                let m = tokio::fs::metadata(&tmp_out).await.ok()?.len() as i64;
                if m < size / 2 { return None; }
                tokio::fs::rename(&tmp_out, &src).await.ok()?;
                Some(m)
            }.await;
            if let Some(m) = ok { size = m; tracing::info!("subtitles added to recording {id}"); }
            let _ = tokio::fs::remove_file(&tmp_srt).await; let _ = tokio::fs::remove_file(&tmp_out).await;
        }
    }
    let (tok, exp) = (random_token(), now() + s.cfg.link_hours * 3600);
    let _ = s.db.lock().unwrap().execute("UPDATE recordings SET status='ready', size=?, token=?, expires_at=? WHERE id=? AND status='uploading'", params![size, tok, exp, id]);
    tracing::info!("server recording {id} ready ({size} bytes)");
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn srt_lines_and_offsets() {
        let segs = json!([{"u":1,"name":"Sara","s":1.0,"e":9.0,"t":"سلام به همه دوستان عزیز امیدوارم حالتان خوب باشد و بتوانیم جلسه را شروع کنیم"},{"u":2,"name":"Ali","s":10.0,"e":12.0,"t":"ok"},{"u":2,"name":"Ali","s":-30.0,"e":-20.0,"t":"before recording"}]);
        // notes started 5 s after the recording began
        let srt = build_srt(&segs, 105_000, 100_000);
        assert!(srt.starts_with("1\n00:00:06,000 --> "), "{srt}");
        assert!(srt.contains("Ali: ok"));
        assert!(!srt.contains("before recording"));
        println!("{srt}");
    }
}
