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
    let row: Option<(String, i64)> = c.query_row("SELECT id,created_at FROM recordings WHERE slug=? AND kind='server' AND status='uploading' ORDER BY created_at DESC LIMIT 1",
        params![slug], |r| Ok((r.get(0)?, r.get(1)?))).optional().map_err(internal)?;
    Ok(Json(json!({ "enabled": enabled(), "active": row.is_some(), "started_at": row.map(|x| x.1) })))
}

/// POST /meetings/{slug}/record/start
pub async fn start(State(s): State<Shared>, h: HeaderMap, Path(slug): Path<String>) -> R {
    if !enabled() { return Err(err(StatusCode::NOT_FOUND, "not_found")); }
    require_host(&s, &h, &slug)?;
    let (id, title) = {
        let c = s.db.lock().unwrap();
        let u = user_from(&c, &h).ok_or_else(|| err(StatusCode::UNAUTHORIZED, "unauthorized"))?;
        let active_here: i64 = c.query_row("SELECT COUNT(*) FROM recordings WHERE slug=? AND kind='server' AND status='uploading'", params![slug], |r| r.get(0)).map_err(internal)?;
        if active_here > 0 { return Err(err(StatusCode::CONFLICT, "already_recording")); }
        let active: i64 = c.query_row("SELECT COUNT(*) FROM recordings WHERE kind='server' AND status='uploading'", [], |r| r.get(0)).map_err(internal)?;
        if active >= max_concurrent() { return Err(err(StatusCode::TOO_MANY_REQUESTS, "recording_busy")); }
        let total: i64 = c.query_row("SELECT COALESCE(SUM(size),0) FROM recordings", [], |r| r.get(0)).map_err(internal)?;
        if total + (active + 1) * 2 * 1073741824 > s.cfg.max_rec_bytes { return Err(err(StatusCode::INSUFFICIENT_STORAGE, "storage_full")); }
        if let Some(f) = free_bytes(&s.cfg.data_dir) { if f < min_free() { return Err(err(StatusCode::INSUFFICIENT_STORAGE, "disk_full")); } }
        let title: String = c.query_row("SELECT title FROM meetings WHERE slug=?", params![slug], |r| r.get(0)).map_err(internal)?;
        let id: String = (random_token() + &random_token()).chars().filter(|c| c.is_ascii_alphanumeric()).take(32).collect();
        c.execute("INSERT INTO recordings(id,slug,title,uploader_id,mime,kind,created_at) VALUES(?,?,?,?, 'video/mp4','server',?)", params![id, slug, title, u.id, now()]).map_err(internal)?;
        (id, title)
    };
    let _ = title;
    let exp = now() + MAX_HOURS * 3600 + 600;
    let page = format!("{}/egress/{}/{}", s.cfg.public_url_base(), slug, rec_token(&s, &slug, exp));
    let body = json!({
        "room_name": slug, "layout": "", "custom_base_url": page, "preset": "H264_720P_30",
        "file_outputs": [{ "file_type": "MP4", "filepath": format!("{}/{}.mp4", out_dir(), id) }],
    });
    match egress_call(&s, "StartRoomCompositeEgress", body).await.and_then(|v| v["egress_id"].as_str().map(String::from)) {
        Some(eid) => { s.db.lock().unwrap().execute("UPDATE recordings SET egress_id=? WHERE id=?", params![eid, id]).map_err(internal)?; Ok(Json(json!({"ok":true,"id":id}))) }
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
        let mut st = c.prepare("SELECT egress_id FROM recordings WHERE slug=? AND kind='server' AND status='uploading' AND egress_id IS NOT NULL").unwrap();
        st.query_map(params![slug], |r| r.get::<_, String>(0)).unwrap().filter_map(Result::ok).collect()
    };
    for e in ids { egress_call(s, "StopEgress", json!({ "egress_id": e })).await; }
}

/// Every 5 s: finish recordings whose egress completed (rename file, make the 1-day link), drop failed ones, stop overlong ones.
pub async fn finalize_loop(s: Shared) {
    if !enabled() { return; }
    loop {
        tokio::time::sleep(std::time::Duration::from_secs(5)).await;
        let rows: Vec<(String, Option<String>, i64)> = {
            let c = s.db.lock().unwrap();
            let mut st = c.prepare("SELECT id,egress_id,created_at FROM recordings WHERE kind='server' AND status='uploading'").unwrap();
            st.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).unwrap().filter_map(Result::ok).collect()
        };
        // Disk nearly full while recording: stop everything cleanly so the live site never runs out of space.
        if !rows.is_empty() && free_bytes(&s.cfg.data_dir).map(|f| f < min_free() / 3).unwrap_or(false) {
            tracing::warn!("disk almost full: stopping server recordings");
            for (_, eid, _) in &rows { if let Some(e) = eid { egress_call(&s, "StopEgress", json!({"egress_id": e})).await; } }
        }
        for (id, eid, created) in rows {
            let Some(eid) = eid else { if created < now() - 120 { drop_row(&s, &id).await; } continue };
            if created < now() - MAX_HOURS * 3600 { egress_call(&s, "StopEgress", json!({"egress_id": eid})).await; }
            let Some(v) = egress_call(&s, "ListEgress", json!({"egress_id": eid})).await else { continue };
            let status = v["items"][0]["status"].as_str().unwrap_or("");
            match status {
                "EGRESS_COMPLETE" | "EGRESS_LIMIT_REACHED" => {
                    let (src, dst) = (file_path(&s, &id, "mp4"), file_path(&s, &id, "bin"));
                    let size = tokio::fs::metadata(&src).await.map(|m| m.len() as i64).unwrap_or(0);
                    if size == 0 || tokio::fs::rename(&src, &dst).await.is_err() { drop_row(&s, &id).await; continue; }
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
