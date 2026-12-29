//! Optional upload of client-side recordings + expiring download links.
use crate::{routes::{user_from, User}, util::*, Shared};
use axum::{
    body::{Body, Bytes},
    extract::{Path, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};
use tokio::io::AsyncWriteExt;

const MAX_BYTES: i64 = 4 * 1024 * 1024 * 1024;
type R = Result<Json<Value>, (StatusCode, Json<Value>)>;
fn err(c: StatusCode, m: &str) -> (StatusCode, Json<Value>) { (c, Json(json!({ "error": m }))) }
fn internal<E: std::fmt::Debug>(e: E) -> (StatusCode, Json<Value>) { tracing::error!("{e:?}"); err(StatusCode::INTERNAL_SERVER_ERROR, "internal") }

fn path_of(s: &Shared, id: &str) -> String { format!("{}/recordings/{}.bin", s.cfg.data_dir, id) }
fn valid_id(id: &str) -> bool { id.len() == 32 && id.chars().all(|c| c.is_ascii_alphanumeric()) }

fn me(c: &Connection, h: &HeaderMap) -> Result<User, (StatusCode, Json<Value>)> {
    user_from(c, h).ok_or_else(|| err(StatusCode::UNAUTHORIZED, "unauthorized"))
}
/// uploader of a recording, or the owner, may manage it
fn owned(c: &Connection, u: &User, id: &str) -> Result<(String, i64, i64), (StatusCode, Json<Value>)> {
    if !valid_id(id) { return Err(err(StatusCode::NOT_FOUND, "not_found")); }
    let row: Option<(i64, i64, i64)> = c.query_row("SELECT uploader_id,size,next_chunk FROM recordings WHERE id=?", params![id],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).optional().map_err(internal)?;
    let (up, size, next) = row.ok_or_else(|| err(StatusCode::NOT_FOUND, "not_found"))?;
    if up != u.id && u.role != "owner" { return Err(err(StatusCode::NOT_FOUND, "not_found")); }
    Ok((id.to_string(), size, next))
}

#[derive(Deserialize)] pub struct CreateIn { slug: String, title: Option<String>, mime: Option<String> }

pub async fn create(State(s): State<Shared>, h: HeaderMap, Json(b): Json<CreateIn>) -> R {
    let c = s.db.lock().unwrap();
    let u = me(&c, &h)?;
    // Only the meeting's host (or owner) may upload a recording of it.
    let host: Option<i64> = c.query_row("SELECT host_id FROM meetings WHERE slug=?", params![b.slug], |r| r.get(0)).optional().map_err(internal)?;
    let host = host.ok_or_else(|| err(StatusCode::NOT_FOUND, "not_found"))?;
    if host != u.id && u.role != "owner" { return Err(err(StatusCode::FORBIDDEN, "forbidden")); }
    let id: String = random_token().chars().take(32).collect::<String>() + &random_token();
    let id: String = id.chars().take(32).collect();
    let mime = match b.mime.as_deref() { Some(m) if m.starts_with("video/webm") => "video/webm", Some(m) if m.starts_with("video/mp4") => "video/mp4", _ => "video/webm" };
    let title: String = b.title.unwrap_or_default().trim().chars().take(120).collect();
    c.execute("INSERT INTO recordings(id,slug,title,uploader_id,mime,created_at) VALUES(?,?,?,?,?,?)",
        params![id, b.slug, if title.is_empty() { b.slug.clone() } else { title }, u.id, mime, now()]).map_err(internal)?;
    Ok(Json(json!({ "id": id })))
}

pub async fn chunk(State(s): State<Shared>, h: HeaderMap, Path((id, n)): Path<(String, i64)>, body: Bytes) -> R {
    let (id, size, next) = { let c = s.db.lock().unwrap(); let u = me(&c, &h)?; owned(&c, &u, &id)? };
    // Resumable + idempotent: chunk already stored -> ok; gap -> tell client where to resume.
    if n < next { return Ok(Json(json!({ "next": next }))); }
    if n > next { return Err((StatusCode::CONFLICT, Json(json!({ "error": "gap", "next": next })))); }
    if body.is_empty() || size + body.len() as i64 > MAX_BYTES { return Err(err(StatusCode::BAD_REQUEST, "invalid_input")); }
    {
        // Total cap on stored recordings (the server disk is small).
        let c = s.db.lock().unwrap();
        let total: i64 = c.query_row("SELECT COALESCE(SUM(size),0) FROM recordings", [], |r| r.get(0)).map_err(internal)?;
        if total + body.len() as i64 > s.cfg.max_rec_bytes { return Err(err(StatusCode::INSUFFICIENT_STORAGE, "storage_full")); }
    }
    {
        let c = s.db.lock().unwrap();
        let st: String = c.query_row("SELECT status FROM recordings WHERE id=?", params![id], |r| r.get(0)).map_err(internal)?;
        if st != "uploading" { return Err(err(StatusCode::CONFLICT, "already_finished")); }
    }
    let mut f = tokio::fs::OpenOptions::new().create(true).append(true).open(path_of(&s, &id)).await.map_err(internal)?;
    f.write_all(&body).await.map_err(internal)?;
    f.flush().await.map_err(internal)?;
    s.db.lock().unwrap().execute("UPDATE recordings SET size=size+?, next_chunk=next_chunk+1 WHERE id=?", params![body.len() as i64, id]).map_err(internal)?;
    Ok(Json(json!({ "next": next + 1 })))
}

pub async fn finish(State(s): State<Shared>, h: HeaderMap, Path(id): Path<String>) -> R {
    let c = s.db.lock().unwrap();
    let u = me(&c, &h)?;
    let (id, size, _) = owned(&c, &u, &id)?;
    if size == 0 { return Err(err(StatusCode::BAD_REQUEST, "invalid_input")); }
    let tok = random_token();
    let exp = now() + s.cfg.link_hours * 3600;
    c.execute("UPDATE recordings SET status='ready', token=?, expires_at=? WHERE id=? AND status='uploading'", params![tok, exp, id]).map_err(internal)?;
    Ok(Json(json!({ "link": format!("{}/api/dl/{}", s.cfg.public_url_base(), tok), "expires_at": exp })))
}

pub async fn list(State(s): State<Shared>, h: HeaderMap) -> R {
    let c = s.db.lock().unwrap();
    let u = me(&c, &h)?;
    let mut st = c.prepare("SELECT id,title,size,status,token,expires_at,created_at FROM recordings WHERE (uploader_id=? OR ?='owner') ORDER BY created_at DESC LIMIT 100").map_err(internal)?;
    let base = s.cfg.public_url_base();
    let rows = st.query_map(params![u.id, u.role], |r| {
        let tok: Option<String> = r.get(4)?;
        Ok(json!({"id":r.get::<_,String>(0)?,"title":r.get::<_,String>(1)?,"size":r.get::<_,i64>(2)?,"status":r.get::<_,String>(3)?,
            "link":tok.map(|t| format!("{base}/api/dl/{t}")),"expires_at":r.get::<_,Option<i64>>(5)?,"created_at":r.get::<_,i64>(6)?}))
    }).map_err(internal)?.collect::<Result<Vec<_>, _>>().map_err(internal)?;
    Ok(Json(json!({ "recordings": rows })))
}

pub async fn remove(State(s): State<Shared>, h: HeaderMap, Path(id): Path<String>) -> R {
    let id = { let c = s.db.lock().unwrap(); let u = me(&c, &h)?; owned(&c, &u, &id)?.0 };
    s.db.lock().unwrap().execute("DELETE FROM recordings WHERE id=?", params![id]).map_err(internal)?;
    let _ = tokio::fs::remove_file(path_of(&s, &id)).await;
    Ok(Json(json!({"ok":true})))
}

/// Public (anyone with the link) until expiry.
pub async fn download(State(s): State<Shared>, Path(token): Path<String>) -> Result<Response, StatusCode> {
    let row: Option<(String, String, String, i64)> = {
        let c = s.db.lock().unwrap();
        c.query_row("SELECT id,title,mime,size FROM recordings WHERE token=? AND status='ready' AND expires_at>?", params![token, now()],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))).optional().map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
    };
    let (id, title, mime, size) = row.ok_or(StatusCode::NOT_FOUND)?;
    let f = tokio::fs::File::open(path_of(&s, &id)).await.map_err(|_| StatusCode::NOT_FOUND)?;
    let ext = if mime == "video/mp4" { "mp4" } else { "webm" };
    let safe: String = title.chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' }).collect();
    let mut resp = Body::from_stream(tokio_util::io::ReaderStream::new(f)).into_response();
    let hd = resp.headers_mut();
    hd.insert(header::CONTENT_TYPE, HeaderValue::from_str(&mime).unwrap());
    hd.insert(header::CONTENT_LENGTH, HeaderValue::from(size as u64));
    hd.insert(header::CONTENT_DISPOSITION, HeaderValue::from_str(&format!("attachment; filename=\"{safe}.{ext}\"")).unwrap());
    hd.insert(header::CACHE_CONTROL, HeaderValue::from_static("private, no-store"));
    hd.insert("x-content-type-options", HeaderValue::from_static("nosniff"));
    Ok(resp)
}

/// Deletes expired recordings (and abandoned uploads older than 24h) every 5 minutes.
pub async fn cleanup_loop(s: Shared) {
    loop {
        let victims: Vec<String> = {
            let c = s.db.lock().unwrap();
            let mut st = c.prepare("SELECT id FROM recordings WHERE (status='ready' AND expires_at<=?1) OR (status='uploading' AND created_at<?2)").unwrap();
            st.query_map(params![now(), now() - 24 * 3600], |r| r.get::<_, String>(0)).unwrap().filter_map(Result::ok).collect()
        };
        for id in victims {
            let _ = tokio::fs::remove_file(path_of(&s, &id)).await;
            let _ = s.db.lock().unwrap().execute("DELETE FROM recordings WHERE id=?", params![id]);
            tracing::info!("recording {id} expired and deleted");
        }
        tokio::time::sleep(std::time::Duration::from_secs(300)).await;
    }
}

/// Ready recordings the user may see: of meetings they host or co-host, the owner (all), or meetings they joined.
pub async fn mine(State(s): State<Shared>, h: HeaderMap) -> R {
    let c = s.db.lock().unwrap();
    let u = me(&c, &h)?;
    let mut st = c.prepare(
        "SELECT r.id,r.title,r.slug,r.size,r.token,r.expires_at,r.created_at FROM recordings r JOIN meetings m ON m.slug=r.slug
         WHERE r.status='ready' AND r.expires_at>?1 AND (?3='owner' OR m.host_id=?2
           OR EXISTS(SELECT 1 FROM meeting_cohosts c WHERE c.slug=r.slug AND c.user_id=?2)
           OR EXISTS(SELECT 1 FROM meeting_participants p WHERE p.slug=r.slug AND p.user_id=?2))
         ORDER BY r.created_at DESC LIMIT 200").map_err(internal)?;
    let base = s.cfg.public_url_base();
    let rows = st.query_map(params![now(), u.id, u.role], |r| {
        let tok: Option<String> = r.get(4)?;
        Ok(json!({"id":r.get::<_,String>(0)?,"title":r.get::<_,String>(1)?,"slug":r.get::<_,String>(2)?,"size":r.get::<_,i64>(3)?,
            "link":tok.map(|t| format!("{base}/api/dl/{t}")),"expires_at":r.get::<_,Option<i64>>(5)?,"created_at":r.get::<_,i64>(6)?}))
    }).map_err(internal)?.collect::<Result<Vec<_>, _>>().map_err(internal)?;
    Ok(Json(json!({ "recordings": rows })))
}
