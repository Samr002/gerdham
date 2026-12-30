//! Housekeeping: security headers, daily SQLite backups, expired session/invite cleanup.
use crate::Shared;
use axum::{extract::{Request, State}, http::{header, HeaderValue}, middleware::Next, response::Response};
use rusqlite::params;

pub async fn security_headers(State(s): State<Shared>, req: Request, next: Next) -> Response {
    let host = req.headers().get(header::HOST).and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
    let path = req.uri().path().to_string();
    let mut resp = next.run(req).await;
    let lk = s.cfg.lk_public_url.clone();
    let lk_http = lk.replacen("ws://", "http://", 1).replacen("wss://", "https://", 1);
    let csp = format!(
        "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; \
         worker-src 'self' blob:; connect-src 'self' ws://{host} wss://{host} {lk} {lk_http}; frame-ancestors https://web.telegram.org https://webk.telegram.org https://webz.telegram.org; base-uri 'self'; form-action 'self'"
    );
    let resp_ok = resp.status().is_success();
    let h = resp.headers_mut();
    let mut set = |k: &'static str, v: String| { if let Ok(v) = HeaderValue::from_str(&v) { h.insert(k, v); } };
    set("content-security-policy", csp);
    set("x-content-type-options", "nosniff".into());
    set("referrer-policy", "same-origin".into());
    set("permissions-policy", "camera=(self), microphone=(self), display-capture=(self), geolocation=()".into());
    // Built files have a hash in their name: browsers may keep them for a year. MediaPipe files keep their names: one week.
    if resp_ok && path.starts_with("/assets/") { set("cache-control", "public, max-age=31536000, immutable".into()); }
    else if resp_ok && path.starts_with("/mediapipe/") { set("cache-control", "public, max-age=604800".into()); }
    if s.cfg.secure_cookie { set("strict-transport-security", "max-age=31536000".into()); }
    resp
}

fn civil(days: i64) -> (i64, i64, i64) { // days since 1970-01-01 -> y-m-d
    let z = days + 719468; let era = z.div_euclid(146097); let doe = z.rem_euclid(146097);
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365; let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100); let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1; let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (if m <= 2 { y + 1 } else { y }, m, d)
}

fn backup(s: &Shared) {
    let (y, m, d) = civil(crate::util::now() / 86400);
    let dir = format!("{}/backups", s.cfg.data_dir);
    let _ = std::fs::create_dir_all(&dir);
    let file = format!("{dir}/gerdham-{y:04}-{m:02}-{d:02}.db");
    if std::path::Path::new(&file).exists() { return; }
    let r = s.db.lock().unwrap().execute("VACUUM INTO ?", params![file]);
    match r { Ok(_) => tracing::info!("backup written: {file}"), Err(e) => tracing::error!("backup failed: {e}") }
    // keep the 7 newest
    if let Ok(rd) = std::fs::read_dir(&dir) {
        let mut names: Vec<_> = rd.filter_map(|e| e.ok()).map(|e| e.path()).filter(|p| p.extension().map(|x| x == "db").unwrap_or(false)).collect();
        names.sort();
        while names.len() > 7 { let _ = std::fs::remove_file(names.remove(0)); }
    }
}

pub async fn loop_forever(s: Shared) {
    loop {
        {
            let c = s.db.lock().unwrap();
            let n = crate::util::now();
            let _ = c.execute("DELETE FROM sessions WHERE expires_at<?", params![n]);
            let _ = c.execute("DELETE FROM invites WHERE expires_at<? OR (used_at IS NOT NULL AND used_at<?)", params![n - 30 * 86400, n - 30 * 86400]);
            let _ = c.execute("DELETE FROM signup_requests WHERE status!='pending' AND created_at<?", params![n - 90 * 86400]);
        }
        backup(&s);
        tokio::time::sleep(std::time::Duration::from_secs(6 * 3600)).await;
    }
}
