//! Meeting notes: a transcript of who said what.
//! While notes are on, every participant's own browser records that person's microphone and uploads it in small chunks
//! (so the speaker is known exactly and the sound is clean, before any call compression). When notes stop, a background
//! worker converts each person's audio, runs the speech recognizer (gerdham-asr, tinyasr engine, on this server, no outside
//! service), merges the words by time, stores the text and deletes the audio.
//! Disabled unless GERDHAM_ASR_DIR (folder with the .tzf language pack and silero_vad.onnx) is set.
use crate::{routes::{roles, user_from, User}, util::*, Shared};
use axum::{body::Bytes, extract::{Path, Query, State}, http::{HeaderMap, StatusCode}, Json};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use tokio::io::AsyncWriteExt;

type R = Result<Json<Value>, (StatusCode, Json<Value>)>;
fn err(c: StatusCode, m: &str) -> (StatusCode, Json<Value>) { (c, Json(json!({ "error": m }))) }
fn internal<E: std::fmt::Debug>(e: E) -> (StatusCode, Json<Value>) { tracing::error!("{e:?}"); err(StatusCode::INTERNAL_SERVER_ERROR, "internal") }

fn env(k: &str, d: &str) -> String { std::env::var(k).unwrap_or_else(|_| d.to_string()) }
fn asr_dir() -> String { env("GERDHAM_ASR_DIR", "").trim_end_matches('/').to_string() }
pub fn enabled() -> bool { !asr_dir().is_empty() }
fn keep_days() -> i64 { env("GERDHAM_NOTES_DAYS", "30").parse().unwrap_or(30) }
fn model_for(lang: &str) -> String { format!("{}/{}.tzf", asr_dir(), if lang == "en" { "en-fa" } else { "fa" }) }
const MAX_TRACK_BYTES: i64 = 150 * 1024 * 1024; // ~ 8 h of 40 kbit/s speech
const MAX_PARTS_PER_USER: i64 = 20;
const GRACE_SECS: i64 = 45; // after "stop", wait this long for browsers to send their last chunk
const MAX_HOURS: i64 = 8;

fn now_ms() -> i64 { std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64 }
fn valid_id(id: &str) -> bool { id.len() == 24 && id.chars().all(|c| c.is_ascii_alphanumeric()) }
fn valid_part(p: &str) -> bool { !p.is_empty() && p.len() <= 16 && p.chars().all(|c| c.is_ascii_alphanumeric()) }
fn dir_of(s: &Shared, id: &str) -> String { format!("{}/notes/{}", s.cfg.data_dir, id) }
fn me(c: &Connection, h: &HeaderMap) -> Result<User, (StatusCode, Json<Value>)> { user_from(c, h).ok_or_else(|| err(StatusCode::UNAUTHORIZED, "unauthorized")) }

/// Id of the running notes session of a meeting, if any.
pub fn active_note(s: &Shared, slug: &str) -> Option<String> {
    if !enabled() { return None; }
    s.db.lock().unwrap().query_row("SELECT id FROM notes WHERE slug=? AND status='recording'", params![slug], |r| r.get(0)).optional().ok().flatten()
}

fn free_bytes(path: &str) -> Option<i64> {
    let o = std::process::Command::new("df").args(["--output=avail", "-B1", path]).output().ok()?;
    String::from_utf8_lossy(&o.stdout).lines().nth(1)?.trim().parse().ok()
}

#[derive(Deserialize)] pub struct StartIn { lang: Option<String> }

/// POST /meetings/{slug}/notes/start  (host, co-host, owner)
pub async fn start(State(s): State<Shared>, h: HeaderMap, Path(slug): Path<String>, body: Option<Json<StartIn>>) -> R {
    if !enabled() { return Err(err(StatusCode::NOT_FOUND, "not_found")); }
    crate::routes::require_host(&s, &h, &slug)?;
    let lang = match body.and_then(|b| b.0.lang).as_deref() { Some("en") => "en", _ => "fa" };
    if let Some(f) = free_bytes(&s.cfg.data_dir) { if f < 2 * 1073741824 { return Err(err(StatusCode::INSUFFICIENT_STORAGE, "disk_full")); } }
    let id: String = random_token().chars().filter(|c| c.is_ascii_alphanumeric()).take(24).collect();
    {
        let c = s.db.lock().unwrap();
        let u = me(&c, &h)?;
        let busy: i64 = c.query_row("SELECT COUNT(*) FROM notes WHERE slug=? AND status='recording'", params![slug], |r| r.get(0)).map_err(internal)?;
        if busy > 0 { return Err(err(StatusCode::CONFLICT, "already_recording")); }
        let title: String = c.query_row("SELECT title FROM meetings WHERE slug=?", params![slug], |r| r.get(0)).map_err(internal)?;
        c.execute("INSERT INTO notes(id,slug,title,started_by,started_at,started_ms,lang) VALUES(?,?,?,?,?,?,?)", params![id, slug, title, u.id, now(), now_ms(), lang]).map_err(internal)?;
    }
    tokio::fs::create_dir_all(dir_of(&s, &id)).await.map_err(internal)?;
    crate::ws::set_scribe(&s, &slug, Some(id.clone()));
    Ok(Json(json!({"ok":true,"id":id})))
}

/// Used by server recording: join the notes already running in this meeting, or start new ones. Returns (note id, started_by_us).
pub fn begin_for_recording(s: &Shared, slug: &str, user_id: i64, lang: &str) -> Option<(String, bool)> {
    if !enabled() { return None; }
    if let Some(id) = active_note(s, slug) { return Some((id, false)); }
    if free_bytes(&s.cfg.data_dir).map(|f| f < 2 * 1073741824).unwrap_or(false) { return None; }
    let id: String = random_token().chars().filter(|c| c.is_ascii_alphanumeric()).take(24).collect();
    {
        let c = s.db.lock().unwrap();
        let title: String = c.query_row("SELECT title FROM meetings WHERE slug=?", params![slug], |r| r.get(0)).ok()?;
        c.execute("INSERT INTO notes(id,slug,title,started_by,started_at,started_ms,lang) VALUES(?,?,?,?,?,?,?)", params![id, slug, title, user_id, now(), now_ms(), lang]).ok()?;
    }
    std::fs::create_dir_all(dir_of(s, &id)).ok()?;
    crate::ws::set_scribe(s, slug, Some(id.clone()));
    Some((id, true))
}

/// (status, started_ms, lang, segments) of a note, for building subtitles.
pub fn for_subtitles(s: &Shared, id: &str) -> Option<(String, i64, String, Option<Value>)> {
    let c = s.db.lock().unwrap();
    c.query_row("SELECT status,started_ms,lang,segments FROM notes WHERE id=?", params![id], |r| {
        let segs: Option<String> = r.get(3)?;
        Ok((r.get(0)?, r.get(1)?, r.get(2)?, segs.and_then(|t| serde_json::from_str(&t).ok())))
    }).ok()
}

/// POST /meetings/{slug}/notes/stop
pub async fn stop(State(s): State<Shared>, h: HeaderMap, Path(slug): Path<String>) -> R {
    crate::routes::require_host(&s, &h, &slug)?;
    stop_for_meeting(&s, &slug);
    Ok(Json(json!({"ok":true})))
}

/// Also called when a meeting ends.
pub fn stop_for_meeting(s: &Shared, slug: &str) {
    if !enabled() { return; }
    let n = s.db.lock().unwrap().execute("UPDATE notes SET status='stopping', stopped_at=? WHERE slug=? AND status='recording'", params![now(), slug]).unwrap_or(0);
    if n > 0 { crate::ws::set_scribe(s, slug, None); }
}

/// May this user take part in / read notes of this meeting? (host, co-host, owner, or someone who joined it.)
fn member_of(c: &Connection, u: &User, slug: &str) -> bool {
    let host: Option<i64> = c.query_row("SELECT host_id FROM meetings WHERE slug=?", params![slug], |r| r.get(0)).optional().ok().flatten();
    let Some(host) = host else { return false };
    if roles(c, slug, host, u).1 { return true; }
    c.query_row("SELECT COUNT(*) FROM meeting_participants WHERE slug=? AND user_id=?", params![slug, u.id], |r| r.get::<_, i64>(0)).unwrap_or(0) > 0
}

#[derive(Deserialize)] pub struct AudioQ { age: Option<i64> }

/// PUT /notes/{id}/audio/{part}/{seq}?age=ms   (the speaker's own browser; age = ms since its recorder started when this chunk was sent)
pub async fn audio(State(s): State<Shared>, h: HeaderMap, Path((id, part, seq)): Path<(String, String, i64)>, Query(q): Query<AudioQ>, body: Bytes) -> R {
    if !valid_id(&id) || !valid_part(&part) || body.is_empty() { return Err(err(StatusCode::BAD_REQUEST, "invalid_input")); }
    let (uid, next, size) = {
        let c = s.db.lock().unwrap();
        let u = me(&c, &h)?;
        let (slug, status): (String, String) = c.query_row("SELECT slug,status FROM notes WHERE id=?", params![id], |r| Ok((r.get(0)?, r.get(1)?))).optional().map_err(internal)?
            .ok_or_else(|| err(StatusCode::NOT_FOUND, "not_found"))?;
        if status != "recording" && status != "stopping" { return Err(err(StatusCode::CONFLICT, "notes_closed")); }
        if !member_of(&c, &u, &slug) { return Err(err(StatusCode::FORBIDDEN, "forbidden")); }
        let row: Option<(i64, i64)> = c.query_row("SELECT next_seq,size FROM note_tracks WHERE note_id=? AND user_id=? AND part=?", params![id, u.id, part], |r| Ok((r.get(0)?, r.get(1)?))).optional().map_err(internal)?;
        match row {
            Some((n, sz)) => (u.id, n, sz),
            None => {
                if seq != 0 { return Err((StatusCode::CONFLICT, Json(json!({"error":"gap","next":0})))); }
                let parts: i64 = c.query_row("SELECT COUNT(*) FROM note_tracks WHERE note_id=? AND user_id=?", params![id, u.id], |r| r.get(0)).map_err(internal)?;
                if parts >= MAX_PARTS_PER_USER { return Err(err(StatusCode::TOO_MANY_REQUESTS, "too_many")); }
                let start = now_ms() - q.age.unwrap_or(0).clamp(0, 600_000);
                c.execute("INSERT INTO note_tracks(note_id,user_id,part,name,start_ms) VALUES(?,?,?,?,?)", params![id, u.id, part, u.name, start]).map_err(internal)?;
                (u.id, 0, 0)
            }
        }
    };
    if seq < next { return Ok(Json(json!({"next": next}))); }
    if seq > next { return Err((StatusCode::CONFLICT, Json(json!({"error":"gap","next":next})))); }
    if size + body.len() as i64 > MAX_TRACK_BYTES { return Err(err(StatusCode::PAYLOAD_TOO_LARGE, "too_big")); }
    let mut f = tokio::fs::OpenOptions::new().create(true).append(true).open(format!("{}/{}_{}.webm", dir_of(&s, &id), uid, part)).await.map_err(internal)?;
    f.write_all(&body).await.map_err(internal)?;
    f.flush().await.map_err(internal)?;
    s.db.lock().unwrap().execute("UPDATE note_tracks SET next_seq=next_seq+1, size=size+? WHERE note_id=? AND user_id=? AND part=?", params![body.len() as i64, id, uid, part]).map_err(internal)?;
    Ok(Json(json!({"next": next + 1})))
}

/// POST /notes/{id}/audio/{part}/done
pub async fn audio_done(State(s): State<Shared>, h: HeaderMap, Path((id, part)): Path<(String, String)>) -> R {
    let c = s.db.lock().unwrap();
    let u = me(&c, &h)?;
    c.execute("UPDATE note_tracks SET done=1 WHERE note_id=? AND user_id=? AND part=?", params![id, u.id, part]).map_err(internal)?;
    Ok(Json(json!({"ok":true})))
}

/// GET /notes : notes the user may read (their meetings, meetings they joined; the owner sees all).
pub async fn list(State(s): State<Shared>, h: HeaderMap) -> R {
    let c = s.db.lock().unwrap();
    let u = me(&c, &h)?;
    let mut st = c.prepare(
        "SELECT n.id,n.title,n.slug,n.started_at,n.stopped_at,n.status FROM notes n JOIN meetings m ON m.slug=n.slug
         WHERE (?2='owner' OR m.host_id=?1 OR EXISTS(SELECT 1 FROM meeting_cohosts c WHERE c.slug=n.slug AND c.user_id=?1)
           OR EXISTS(SELECT 1 FROM meeting_participants p WHERE p.slug=n.slug AND p.user_id=?1))
         ORDER BY n.started_at DESC LIMIT 100").map_err(internal)?;
    let rows = st.query_map(params![u.id, u.role], |r| Ok(json!({"id":r.get::<_,String>(0)?,"title":r.get::<_,String>(1)?,"slug":r.get::<_,String>(2)?,
        "started_at":r.get::<_,i64>(3)?,"stopped_at":r.get::<_,Option<i64>>(4)?,"status":r.get::<_,String>(5)?}))).map_err(internal)?.collect::<Result<Vec<_>, _>>().map_err(internal)?;
    Ok(Json(json!({"notes": rows, "enabled": enabled()})))
}

/// GET /notes/{id}
pub async fn get(State(s): State<Shared>, h: HeaderMap, Path(id): Path<String>) -> R {
    let c = s.db.lock().unwrap();
    let u = me(&c, &h)?;
    let row: Option<(String, String, i64, Option<i64>, String, Option<String>, Option<String>, String)> = c.query_row(
        "SELECT slug,title,started_at,stopped_at,status,segments,error,lang FROM notes WHERE id=?", params![id],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?, r.get(7)?))).optional().map_err(internal)?;
    let (slug, title, a, b, status, segs, error, lang) = row.ok_or_else(|| err(StatusCode::NOT_FOUND, "not_found"))?;
    if !member_of(&c, &u, &slug) { return Err(err(StatusCode::NOT_FOUND, "not_found")); }
    let segments: Value = segs.and_then(|t| serde_json::from_str(&t).ok()).unwrap_or(json!([]));
    Ok(Json(json!({"id":id,"slug":slug,"title":title,"started_at":a,"stopped_at":b,"status":status,"error":error,"lang":lang,"segments":segments})))
}

/// DELETE /notes/{id}  (the meeting's host, or the owner)
pub async fn remove(State(s): State<Shared>, h: HeaderMap, Path(id): Path<String>) -> R {
    if !valid_id(&id) { return Err(err(StatusCode::NOT_FOUND, "not_found")); }
    {
        let c = s.db.lock().unwrap();
        let u = me(&c, &h)?;
        let host: Option<i64> = c.query_row("SELECT m.host_id FROM notes n JOIN meetings m ON m.slug=n.slug WHERE n.id=?", params![id], |r| r.get(0)).optional().map_err(internal)?;
        let host = host.ok_or_else(|| err(StatusCode::NOT_FOUND, "not_found"))?;
        if host != u.id && u.role != "owner" { return Err(err(StatusCode::FORBIDDEN, "forbidden")); }
        let slug: String = c.query_row("SELECT slug FROM notes WHERE id=?", params![id], |r| r.get(0)).map_err(internal)?;
        c.execute("DELETE FROM note_tracks WHERE note_id=?", params![id]).map_err(internal)?;
        c.execute("DELETE FROM notes WHERE id=?", params![id]).map_err(internal)?;
        drop(c);
        crate::ws::set_scribe(&s, &slug, None);
    }
    let _ = tokio::fs::remove_dir_all(dir_of(&s, &id)).await;
    Ok(Json(json!({"ok":true})))
}

// ---- background worker ----

pub async fn worker_loop(s: Shared) {
    if !enabled() { return; }
    tracing::info!("meeting notes enabled (model dir {})", asr_dir());
    let mut last_clean = 0;
    loop {
        tokio::time::sleep(std::time::Duration::from_secs(4)).await;
        // 1. a note whose meeting ended, or that ran too long, is stopped
        let _ = s.db.lock().unwrap().execute(
            "UPDATE notes SET status='stopping', stopped_at=?1 WHERE status='recording' AND (started_at<?2 OR slug IN (SELECT slug FROM meetings WHERE ended_at IS NOT NULL))", params![now(), now() - MAX_HOURS * 3600]);
        // 2. stopped notes whose speakers are all done (or the grace time is over) start processing
        let _ = s.db.lock().unwrap().execute(
            "UPDATE notes SET status='processing' WHERE status='stopping' AND (stopped_at<?1 OR NOT EXISTS(SELECT 1 FROM note_tracks t WHERE t.note_id=notes.id AND t.done=0))", params![now() - GRACE_SECS]);
        let job: Option<(String, String, i64)> = s.db.lock().unwrap().query_row("SELECT id,lang,started_ms FROM notes WHERE status='processing' ORDER BY started_at LIMIT 1", [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).optional().ok().flatten();
        if let Some((id, lang, started_ms)) = job {
            let res = process(&s, &id, &lang, started_ms).await;
            {
                let c = s.db.lock().unwrap();
                match res {
                    Ok(segs) => { let _ = c.execute("UPDATE notes SET status='ready', segments=?, error=NULL WHERE id=?", params![segs.to_string(), id]); tracing::info!("notes {id} ready"); }
                    Err(e) => { tracing::warn!("notes {id} failed: {e}"); let _ = c.execute("UPDATE notes SET status='failed', error=? WHERE id=?", params![e, id]); }
                }
            }
            let _ = tokio::fs::remove_dir_all(dir_of(&s, &id)).await; // the sound is never kept
        }
        if now() - last_clean > 3600 {
            last_clean = now();
            let c = s.db.lock().unwrap();
            let _ = c.execute("DELETE FROM note_tracks WHERE note_id IN (SELECT id FROM notes WHERE started_at<?)", params![now() - keep_days() * 86400]);
            let _ = c.execute("DELETE FROM notes WHERE started_at<?", params![now() - keep_days() * 86400]);
        }
    }
}

async fn run(cmd: &str, args: &[&str]) -> Result<std::process::Output, String> {
    // Low priority where possible: the same machine runs live calls.
    let mut c = if cfg!(unix) && cmd != "nice" { let mut c = tokio::process::Command::new("nice"); c.arg("-n").arg("15").arg(cmd); c } else { tokio::process::Command::new(cmd) };
    c.args(args).stdin(std::process::Stdio::null());
    c.output().await.map_err(|e| format!("{cmd}: {e}"))
}

async fn process(s: &Shared, id: &str, lang: &str, started_ms: i64) -> Result<Value, String> {
    let tracks: Vec<(i64, String, String, i64)> = {
        let c = s.db.lock().unwrap();
        let mut st = c.prepare("SELECT user_id,part,name,start_ms FROM note_tracks WHERE note_id=? AND size>0 ORDER BY start_ms").map_err(|e| e.to_string())?;
        let v: Vec<(i64, String, String, i64)> = st.query_map(params![id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))).map_err(|e| e.to_string())?.filter_map(Result::ok).collect();
        v
    };
    let dir = dir_of(s, id);
    let (ffmpeg, asr, vad) = (env("GERDHAM_FFMPEG", "ffmpeg"), env("GERDHAM_ASR_BIN", "gerdham-asr"), format!("{}/silero_vad.onnx", asr_dir()));
    let model = model_for(lang);
    // Optional ffmpeg audio filter before recognition. Default none: in tests, filtering and denoising made recognition slightly worse.
    let filter = env("GERDHAM_NOTES_FILTER", "");
    let mut segs: Vec<(f64, f64, i64, String, String)> = Vec::new();
    for (uid, part, name, start_ms) in tracks {
        let src = format!("{dir}/{uid}_{part}.webm"); let pcm = format!("{dir}/{uid}_{part}.f32");
        let mut args: Vec<&str> = vec!["-v", "error", "-y", "-i", &src, "-vn"];
        if !filter.is_empty() { args.extend(["-af", &filter]); }
        args.extend(["-ac", "1", "-ar", "16000", "-f", "f32le", &pcm]);
        let o = run(&ffmpeg, &args).await?;
        if !o.status.success() || std::fs::metadata(&pcm).map(|m| m.len()).unwrap_or(0) < 3200 { tracing::warn!("notes {id}: no usable audio from user {uid}: {}", String::from_utf8_lossy(&o.stderr).trim()); continue; }
        let o = run(&asr, &[&model, &vad, lang, &pcm]).await?;
        let _ = tokio::fs::remove_file(&pcm).await;
        if !o.status.success() { return Err(format!("asr failed: {}", String::from_utf8_lossy(&o.stderr).trim())); }
        let base = (start_ms - started_ms) as f64 / 1000.0;
        for line in String::from_utf8_lossy(&o.stdout).lines() {
            let Ok(v) = serde_json::from_str::<Value>(line) else { continue };
            let (a, b, t) = (v["s"].as_f64().unwrap_or(0.0), v["e"].as_f64().unwrap_or(0.0), v["t"].as_str().unwrap_or("").trim().to_string());
            if !t.is_empty() { segs.push((base + a, base + b, uid, name.clone(), t)); }
        }
    }
    segs.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
    // Same person talking on without a real pause becomes one paragraph.
    let mut out: Vec<Value> = Vec::new(); let mut last_user: HashMap<i64, usize> = HashMap::new();
    for (a, b, uid, name, t) in segs {
        if let Some(&i) = last_user.get(&uid) {
            let prev_end = out[i]["e"].as_f64().unwrap_or(0.0);
            let is_last = i + 1 == out.len();
            if is_last && a - prev_end < 2.0 { let merged = format!("{} {}", out[i]["t"].as_str().unwrap_or(""), t); out[i]["t"] = json!(merged); out[i]["e"] = json!(b); continue; }
        }
        last_user.insert(uid, out.len());
        out.push(json!({"u": uid, "name": name, "s": (a * 10.0).round() / 10.0, "e": (b * 10.0).round() / 10.0, "t": t}));
    }
    Ok(Value::Array(out))
}
