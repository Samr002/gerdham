use crate::{util::*, Shared};
use axum::{
    extract::{ConnectInfo, Path, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};

const SESSION_COOKIE: &str = "gh_session";
const SESSION_TTL: i64 = 14 * 24 * 3600;
const INVITE_TTL: i64 = 7 * 24 * 3600;

type R = Result<Json<Value>, (StatusCode, Json<Value>)>;
fn err(c: StatusCode, m: &str) -> (StatusCode, Json<Value>) { (c, Json(json!({ "error": m }))) }
fn internal<E: std::fmt::Debug>(e: E) -> (StatusCode, Json<Value>) {
    tracing::error!("{e:?}");
    err(StatusCode::INTERNAL_SERVER_ERROR, "internal")
}

#[derive(Clone)]
pub struct User { pub id: i64, pub email: String, pub name: String, pub role: String }
impl User {
    fn json(&self) -> Value { json!({"id":self.id,"email":self.email,"name":self.name,"role":self.role}) }
}

pub fn seed_owner(c: &Connection, email: &str, password: &str) {
    let n: i64 = c.query_row("SELECT COUNT(*) FROM users", [], |r| r.get(0)).unwrap_or(1);
    if n > 0 { return; }
    if !valid_email(email) || !valid_password(password) {
        tracing::warn!("no users yet: set GERDHAM_OWNER_EMAIL and GERDHAM_OWNER_PASSWORD (min 8 chars) to create the owner");
        return;
    }
    c.execute("INSERT INTO users(email,name,pass_hash,role,created_at) VALUES(?,?,?,'owner',?)",
        params![email.trim().to_lowercase(), "Owner", hash_password(password), now()]).expect("seed owner");
    tracing::info!("owner created: {email}");
}

fn cookie_token(h: &HeaderMap) -> Option<String> {
    let raw = h.get(header::COOKIE)?.to_str().ok()?;
    raw.split(';').filter_map(|p| p.trim().strip_prefix(&format!("{SESSION_COOKIE}="))).next().map(String::from)
}
pub fn user_from(c: &Connection, h: &HeaderMap) -> Option<User> {
    let t = cookie_token(h)?;
    c.query_row(
        "SELECT u.id,u.email,u.name,u.role FROM sessions s JOIN users u ON u.id=s.user_id
         WHERE s.token_hash=? AND s.expires_at>? AND u.active=1",
        params![sha(&t), now()],
        |r| Ok(User { id: r.get(0)?, email: r.get(1)?, name: r.get(2)?, role: r.get(3)? }),
    ).optional().ok().flatten()
}
fn require_owner(c: &Connection, h: &HeaderMap) -> Result<User, (StatusCode, Json<Value>)> {
    let u = user_from(c, h).ok_or_else(|| err(StatusCode::UNAUTHORIZED, "unauthorized"))?;
    if u.role != "owner" { return Err(err(StatusCode::FORBIDDEN, "forbidden")); }
    Ok(u)
}

pub fn avatar_v(c: &Connection, id: i64) -> i64 { c.query_row("SELECT avatar_v FROM users WHERE id=?", params![id], |r| r.get(0)).unwrap_or(0) }
fn user_json(c: &Connection, u: &User) -> Value { let mut j = u.json(); j["av"] = json!(avatar_v(c, u.id)); j }

fn session_response(s: &Shared, c: &Connection, user: &User) -> Result<Response, (StatusCode, Json<Value>)> {
    let tok = random_token();
    c.execute("INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,?)",
        params![sha(&tok), user.id, now() + SESSION_TTL]).map_err(internal)?;
    let secure = if s.cfg.secure_cookie { "; Secure" } else { "" };
    let cookie = format!("{SESSION_COOKIE}={tok}; HttpOnly; SameSite=Lax; Path=/; Max-Age={SESSION_TTL}{secure}");
    let mut resp = Json(json!({ "user": user_json(c, user) })).into_response();
    resp.headers_mut().insert(header::SET_COOKIE, HeaderValue::from_str(&cookie).unwrap());
    Ok(resp)
}

#[derive(Deserialize)] pub struct LoginIn { email: String, password: String }

/// Sliding-window limiter. Returns false when the limit is exceeded.
pub fn hit(s: &Shared, key: String, window: i64, max: usize) -> bool {
    let mut m = s.limits.lock().unwrap();
    if m.len() > 20_000 { let cutoff = now() - 3600; m.retain(|_, v| v.last().map(|t| *t > cutoff).unwrap_or(false)); }
    let v = m.entry(key).or_default();
    v.retain(|t| *t > now() - window);
    if v.len() >= max { return false; }
    v.push(now());
    true
}
/// Client IP. Only trusts X-Forwarded-For when GERDHAM_TRUST_PROXY=true (i.e. behind our own reverse proxy).
pub fn client_ip(s: &Shared, h: &HeaderMap, addr: std::net::SocketAddr) -> String {
    if s.cfg.trust_proxy {
        if let Some(ip) = h.get("x-forwarded-for").and_then(|v| v.to_str().ok()).and_then(|v| v.split(',').next_back()).map(|v| v.trim().to_string()).filter(|v| !v.is_empty()) { return ip; }
    }
    addr.ip().to_string()
}

pub async fn login(State(s): State<Shared>, ConnectInfo(addr): ConnectInfo<std::net::SocketAddr>, h: HeaderMap, Json(b): Json<LoginIn>) -> Result<Response, (StatusCode, Json<Value>)> {
    let email = b.email.trim().to_lowercase();
    let ip = client_ip(&s, &h, addr);
    if !hit(&s, format!("login-ip:{ip}"), 60, 30) || !hit(&s, format!("login-em:{email}"), 60, 5) {
        return Err(err(StatusCode::TOO_MANY_REQUESTS, "too_many_attempts"));
    }
    let c = s.db.lock().unwrap();
    let row = c.query_row("SELECT id,email,name,role,pass_hash,active FROM users WHERE email=?", params![email],
        |r| Ok((User { id: r.get(0)?, email: r.get(1)?, name: r.get(2)?, role: r.get(3)? }, r.get::<_, String>(4)?, r.get::<_, i64>(5)?)))
        .optional().map_err(internal)?;
    match row {
        Some((u, h, 1)) if verify_password(&b.password, &h) => session_response(&s, &c, &u),
        _ => Err(err(StatusCode::UNAUTHORIZED, "invalid_credentials")),
    }
}

pub async fn logout(State(s): State<Shared>, h: HeaderMap) -> Result<Response, (StatusCode, Json<Value>)> {
    if let Some(t) = cookie_token(&h) {
        s.db.lock().unwrap().execute("DELETE FROM sessions WHERE token_hash=?", params![sha(&t)]).map_err(internal)?;
    }
    let mut resp = Json(json!({"ok":true})).into_response();
    resp.headers_mut().insert(header::SET_COOKIE,
        HeaderValue::from_static("gh_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0"));
    Ok(resp)
}

#[derive(Deserialize)] pub struct ChangePwIn { current: String, new: String }

/// Change own password. Keeps the current session, signs out all other sessions.
pub async fn change_password(State(s): State<Shared>, ConnectInfo(addr): ConnectInfo<std::net::SocketAddr>, h: HeaderMap, Json(b): Json<ChangePwIn>) -> R {
    let c = s.db.lock().unwrap();
    let u = user_from(&c, &h).ok_or_else(|| err(StatusCode::UNAUTHORIZED, "unauthorized"))?;
    drop(c);
    if !hit(&s, format!("chpw:{}", u.id), 600, 5) || !hit(&s, format!("chpw-ip:{}", client_ip(&s, &h, addr)), 600, 20) {
        return Err(err(StatusCode::TOO_MANY_REQUESTS, "too_many_attempts"));
    }
    if !valid_password(&b.new) { return Err(err(StatusCode::BAD_REQUEST, "invalid_input")); }
    let c = s.db.lock().unwrap();
    let cur: String = c.query_row("SELECT pass_hash FROM users WHERE id=?", params![u.id], |r| r.get(0)).map_err(internal)?;
    if !verify_password(&b.current, &cur) { return Err(err(StatusCode::UNAUTHORIZED, "invalid_credentials")); }
    c.execute("UPDATE users SET pass_hash=? WHERE id=?", params![hash_password(&b.new), u.id]).map_err(internal)?;
    let keep = cookie_token(&h).map(|t| sha(&t)).unwrap_or_default();
    c.execute("DELETE FROM sessions WHERE user_id=? AND token_hash<>?", params![u.id, keep]).map_err(internal)?;
    Ok(Json(json!({"ok":true})))
}

#[derive(Deserialize)] pub struct TgLoginIn { init_data: String }

/// Verify Telegram Mini App initData (HMAC with the key derived from the bot token) and return the Telegram user id.
fn verify_init_data(secret_hex: &str, init: &str) -> Option<i64> {
    use hmac::{Hmac, Mac};
    let key = hex::decode(secret_hex).ok()?;
    if key.len() != 32 || init.len() > 4096 { return None; }
    let mut pairs: Vec<(String, String)> = form_urlencoded::parse(init.as_bytes()).map(|(k, v)| (k.into_owned(), v.into_owned())).collect();
    let given = pairs.iter().find(|(k, _)| k == "hash")?.1.clone();
    pairs.retain(|(k, _)| k != "hash");
    pairs.sort();
    let dcs = pairs.iter().map(|(k, v)| format!("{k}={v}")).collect::<Vec<_>>().join("\n");
    let mut mac = Hmac::<sha2::Sha256>::new_from_slice(&key).ok()?;
    mac.update(dcs.as_bytes());
    mac.verify_slice(&hex::decode(given).ok()?).ok()?;
    let auth: i64 = pairs.iter().find(|(k, _)| k == "auth_date")?.1.parse().ok()?;
    if now() - auth > 24 * 3600 || auth - now() > 300 { return None; }
    let user: Value = serde_json::from_str(&pairs.iter().find(|(k, _)| k == "user")?.1).ok()?;
    user["id"].as_i64()
}

/// Mini App sign-in: the owner's Telegram id opens the owner account; other ids must be linked to an account (set at registration from a bot-approved invite).
pub async fn telegram_login(State(s): State<Shared>, ConnectInfo(addr): ConnectInfo<std::net::SocketAddr>, h: HeaderMap, Json(b): Json<TgLoginIn>) -> Result<Response, (StatusCode, Json<Value>)> {
    if !hit(&s, format!("tglogin-ip:{}", client_ip(&s, &h, addr)), 60, 20) { return Err(err(StatusCode::TOO_MANY_REQUESTS, "too_many_attempts")); }
    if s.cfg.tg_webapp_secret.is_empty() { return Err(err(StatusCode::NOT_FOUND, "not_found")); }
    let tg = verify_init_data(&s.cfg.tg_webapp_secret, &b.init_data).ok_or_else(|| err(StatusCode::UNAUTHORIZED, "invalid_credentials"))?;
    let c = s.db.lock().unwrap();
    let row = if s.cfg.tg_owner_id != 0 && tg == s.cfg.tg_owner_id {
        c.query_row("SELECT id,email,name,role FROM users WHERE role='owner' AND active=1 ORDER BY id LIMIT 1", [], |r| Ok(User { id: r.get(0)?, email: r.get(1)?, name: r.get(2)?, role: r.get(3)? })).optional()
    } else {
        c.query_row("SELECT id,email,name,role FROM users WHERE telegram_id=? AND active=1", params![tg], |r| Ok(User { id: r.get(0)?, email: r.get(1)?, name: r.get(2)?, role: r.get(3)? })).optional()
    }.map_err(internal)?;
    let user = row.ok_or_else(|| err(StatusCode::FORBIDDEN, "telegram_not_linked"))?;
    session_response(&s, &c, &user)
}

pub async fn me(State(s): State<Shared>, h: HeaderMap) -> R {
    let c = s.db.lock().unwrap();
    match user_from(&c, &h) {
        Some(u) => Ok(Json(json!({ "user": user_json(&c, &u) }))),
        None => Err(err(StatusCode::UNAUTHORIZED, "unauthorized")),
    }
}

#[derive(Deserialize)] pub struct SignupIn { email: String, name: String, password: String }

pub async fn signup_request(State(s): State<Shared>, ConnectInfo(addr): ConnectInfo<std::net::SocketAddr>, h: HeaderMap, Json(b): Json<SignupIn>) -> R {
    if !hit(&s, format!("signup-ip:{}", client_ip(&s, &h, addr)), 3600, 5) { return Err(err(StatusCode::TOO_MANY_REQUESTS, "too_many_attempts")); }
    let email = b.email.trim().to_lowercase();
    let name = b.name.trim().to_string();
    if !valid_email(&email) || name.is_empty() || name.len() > 80 || !valid_password(&b.password) {
        return Err(err(StatusCode::BAD_REQUEST, "invalid_input"));
    }
    let c = s.db.lock().unwrap();
    let exists: i64 = c.query_row("SELECT COUNT(*) FROM users WHERE email=?", params![email], |r| r.get(0)).map_err(internal)?;
    let pending: i64 = c.query_row("SELECT COUNT(*) FROM signup_requests WHERE email=? AND status='pending'", params![email], |r| r.get(0)).map_err(internal)?;
    // Same response either way: do not reveal whether an email is registered.
    if exists == 0 && pending == 0 {
        c.execute("INSERT INTO signup_requests(email,name,pass_hash,created_at) VALUES(?,?,?,?)",
            params![email, name, hash_password(&b.password), now()]).map_err(internal)?;
    }
    Ok(Json(json!({"ok":true})))
}

#[derive(Deserialize)] pub struct InviteCreate { email: Option<String> }

pub async fn admin_invite_create(State(s): State<Shared>, h: HeaderMap, Json(b): Json<InviteCreate>) -> R {
    let c = s.db.lock().unwrap();
    let owner = require_owner(&c, &h)?;
    let email = b.email.map(|e| e.trim().to_lowercase()).filter(|e| !e.is_empty());
    if let Some(e) = &email { if !valid_email(e) { return Err(err(StatusCode::BAD_REQUEST, "invalid_input")); } }
    let tok = random_token();
    c.execute("INSERT INTO invites(token_hash,email,created_by,expires_at,created_at) VALUES(?,?,?,?,?)",
        params![sha(&tok), email, owner.id, now() + INVITE_TTL, now()]).map_err(internal)?;
    Ok(Json(json!({ "link": format!("{}/register?token={}", s.cfg.public_url.trim_end_matches('/'), tok) })))
}

pub async fn admin_invites(State(s): State<Shared>, h: HeaderMap) -> R {
    let c = s.db.lock().unwrap();
    require_owner(&c, &h)?;
    let mut st = c.prepare("SELECT id,email,expires_at,used_at,created_at FROM invites ORDER BY id DESC LIMIT 200").map_err(internal)?;
    let rows = st.query_map([], |r| Ok(json!({"id":r.get::<_,i64>(0)?,"email":r.get::<_,Option<String>>(1)?,
        "expires_at":r.get::<_,i64>(2)?,"used_at":r.get::<_,Option<i64>>(3)?,"created_at":r.get::<_,i64>(4)?})))
        .map_err(internal)?.collect::<Result<Vec<_>, _>>().map_err(internal)?;
    Ok(Json(json!({ "invites": rows })))
}

pub async fn invite_info(State(s): State<Shared>, Path(token): Path<String>) -> R {
    let c = s.db.lock().unwrap();
    let email: Option<Option<String>> = c.query_row(
        "SELECT email FROM invites WHERE token_hash=? AND used_at IS NULL AND expires_at>?",
        params![sha(&token), now()], |r| r.get(0)).optional().map_err(internal)?;
    match email {
        Some(e) => Ok(Json(json!({ "valid": true, "email": e }))),
        None => Err(err(StatusCode::NOT_FOUND, "invalid_invite")),
    }
}

#[derive(Deserialize)] pub struct AcceptIn { email: Option<String>, name: String, password: String }

pub async fn invite_accept(State(s): State<Shared>, ConnectInfo(addr): ConnectInfo<std::net::SocketAddr>, h: HeaderMap, Path(token): Path<String>, Json(b): Json<AcceptIn>) -> Result<Response, (StatusCode, Json<Value>)> {
    if !hit(&s, format!("invite-ip:{}", client_ip(&s, &h, addr)), 600, 20) { return Err(err(StatusCode::TOO_MANY_REQUESTS, "too_many_attempts")); }
    let name = b.name.trim().to_string();
    if name.is_empty() || name.len() > 80 || !valid_password(&b.password) {
        return Err(err(StatusCode::BAD_REQUEST, "invalid_input"));
    }
    let mut c = s.db.lock().unwrap();
    let tx = c.transaction().map_err(internal)?;
    let inv: Option<(i64, Option<String>, Option<i64>)> = tx.query_row(
        "SELECT id,email,telegram_id FROM invites WHERE token_hash=? AND used_at IS NULL AND expires_at>?",
        params![sha(&token), now()], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).optional().map_err(internal)?;
    let (inv_id, inv_email, inv_tg) = inv.ok_or_else(|| err(StatusCode::NOT_FOUND, "invalid_invite"))?;
    let email = match inv_email {
        Some(e) => e,
        None => b.email.map(|e| e.trim().to_lowercase()).filter(|e| valid_email(e))
            .ok_or_else(|| err(StatusCode::BAD_REQUEST, "invalid_input"))?,
    };
    let dup: i64 = tx.query_row("SELECT COUNT(*) FROM users WHERE email=?", params![email], |r| r.get(0)).map_err(internal)?;
    if dup > 0 { return Err(err(StatusCode::CONFLICT, "email_taken")); }
    tx.execute("INSERT INTO users(email,name,pass_hash,role,created_at) VALUES(?,?,?,'member',?)",
        params![email, name, hash_password(&b.password), now()]).map_err(internal)?;
    let uid = tx.last_insert_rowid();
    // Link the Telegram account the owner approved (ignored if that Telegram id is already linked elsewhere).
    if let Some(tg) = inv_tg { let _ = tx.execute("UPDATE users SET telegram_id=? WHERE id=?", params![tg, uid]); }
    tx.execute("UPDATE invites SET used_at=? WHERE id=?", params![now(), inv_id]).map_err(internal)?;
    tx.commit().map_err(internal)?;
    let user = User { id: uid, email, name, role: "member".into() };
    session_response(&s, &c, &user)
}

pub async fn admin_users(State(s): State<Shared>, h: HeaderMap) -> R {
    let c = s.db.lock().unwrap();
    require_owner(&c, &h)?;
    let mut st = c.prepare("SELECT id,email,name,role,active,created_at,telegram_id IS NOT NULL FROM users ORDER BY id").map_err(internal)?;
    let rows = st.query_map([], |r| Ok(json!({"id":r.get::<_,i64>(0)?,"email":r.get::<_,String>(1)?,"name":r.get::<_,String>(2)?,
        "role":r.get::<_,String>(3)?,"active":r.get::<_,i64>(4)?==1,"created_at":r.get::<_,i64>(5)?,"telegram":r.get::<_,i64>(6)?==1})))
        .map_err(internal)?.collect::<Result<Vec<_>, _>>().map_err(internal)?;
    Ok(Json(json!({ "users": rows })))
}

#[derive(Deserialize)] pub struct UserUpdate { active: bool }

pub async fn admin_user_update(State(s): State<Shared>, h: HeaderMap, Path(id): Path<i64>, Json(b): Json<UserUpdate>) -> R {
    let c = s.db.lock().unwrap();
    let owner = require_owner(&c, &h)?;
    if id == owner.id { return Err(err(StatusCode::BAD_REQUEST, "cannot_change_self")); }
    let n = c.execute("UPDATE users SET active=? WHERE id=? AND role='member'", params![b.active as i64, id]).map_err(internal)?;
    if n == 0 { return Err(err(StatusCode::NOT_FOUND, "not_found")); }
    if !b.active { c.execute("DELETE FROM sessions WHERE user_id=?", params![id]).map_err(internal)?; }
    Ok(Json(json!({"ok":true})))
}

pub async fn admin_requests(State(s): State<Shared>, h: HeaderMap) -> R {
    let c = s.db.lock().unwrap();
    require_owner(&c, &h)?;
    let mut st = c.prepare("SELECT id,email,name,status,created_at,telegram_chat_id IS NOT NULL FROM signup_requests ORDER BY id DESC LIMIT 200").map_err(internal)?;
    let rows = st.query_map([], |r| Ok(json!({"id":r.get::<_,i64>(0)?,"email":r.get::<_,String>(1)?,"name":r.get::<_,String>(2)?,
        "status":r.get::<_,String>(3)?,"created_at":r.get::<_,i64>(4)?,"telegram":r.get::<_,i64>(5)?==1})))
        .map_err(internal)?.collect::<Result<Vec<_>, _>>().map_err(internal)?;
    Ok(Json(json!({ "requests": rows })))
}

/// Approve/reject a pending signup request. Web requests create the user from the stored password hash.
/// Telegram requests have no password: approval creates a single-use invite bound to the email and returns its link (the bot sends it to the applicant).
fn decide(s: &Shared, c: &mut Connection, id: i64, action: &str, from_bot: bool) -> Result<Value, (StatusCode, Json<Value>)> {
    if action != "approve" && action != "reject" { return Err(err(StatusCode::NOT_FOUND, "not_found")); }
    let tx = c.transaction().map_err(internal)?;
    let req: Option<(String, String, String, Option<i64>)> = tx.query_row(
        "SELECT email,name,pass_hash,telegram_chat_id FROM signup_requests WHERE id=? AND status='pending'", params![id],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))).optional().map_err(internal)?;
    let (email, name, hash, chat) = req.ok_or_else(|| err(StatusCode::NOT_FOUND, "not_found"))?;
    let mut link_out: Option<String> = None;
    let mut out = json!({"ok":true, "chat_id": chat});
    if action == "approve" {
        let dup: i64 = tx.query_row("SELECT COUNT(*) FROM users WHERE email=?", params![email], |r| r.get(0)).map_err(internal)?;
        if dup > 0 { return Err(err(StatusCode::CONFLICT, "email_taken")); }
        if chat.is_some() {
            let owner: i64 = tx.query_row("SELECT id FROM users WHERE role='owner' ORDER BY id LIMIT 1", [], |r| r.get(0)).map_err(internal)?;
            let tok = random_token();
            tx.execute("INSERT INTO invites(token_hash,email,created_by,expires_at,created_at,telegram_id) VALUES(?,?,?,?,?,?)",
                params![sha(&tok), email, owner, now() + INVITE_TTL, now(), chat]).map_err(internal)?;
            let link = format!("{}/register?token={}", s.cfg.public_url.trim_end_matches('/'), tok);
            out["link"] = json!(link);
            link_out = Some(link);
        } else {
            tx.execute("INSERT INTO users(email,name,pass_hash,role,created_at) VALUES(?,?,?,'member',?)",
                params![email, name, hash, now()]).map_err(internal)?;
        }
    }
    tx.execute("UPDATE signup_requests SET status=? WHERE id=?",
        params![if action == "approve" { "approved" } else { "rejected" }, id]).map_err(internal)?;
    // Decided on the web: the bot (which can reach Telegram) delivers the outcome and link to a Telegram applicant.
    if chat.is_some() && !from_bot {
        tx.execute("UPDATE signup_requests SET outcome_pending=1, delivery_link=? WHERE id=?", params![link_out, id]).map_err(internal)?;
    }
    tx.commit().map_err(internal)?;
    Ok(out)
}

pub async fn admin_request_decide(State(s): State<Shared>, h: HeaderMap, Path((id, action)): Path<(i64, String)>) -> R {
    let mut c = s.db.lock().unwrap();
    require_owner(&c, &h)?;
    let out = decide(&s, &mut c, id, &action, false)?;
    // The owner also gets the one-time link (for a Telegram applicant, the bot sends it as well).
    Ok(Json(json!({"ok":true, "link": out["link"]})))
}

// ---- Telegram bot (separate process, shared secret) ----
fn require_bot(s: &Shared, h: &HeaderMap) -> Result<(), (StatusCode, Json<Value>)> {
    let given = h.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()).and_then(|v| v.strip_prefix("Bearer ")).unwrap_or("");
    if s.cfg.bot_secret.len() < 16 || sha(given) != sha(&s.cfg.bot_secret) { return Err(err(StatusCode::UNAUTHORIZED, "unauthorized")); }
    Ok(())
}
fn pending_rows(c: &Connection, only_new: bool) -> Result<Vec<Value>, (StatusCode, Json<Value>)> {
    let q = format!("SELECT id,name,email,telegram_user FROM signup_requests WHERE status='pending' {} ORDER BY id LIMIT 20", if only_new { "AND notified=0" } else { "" });
    let mut st = c.prepare(&q).map_err(internal)?;
    let rows = st.query_map([], |r| Ok(json!({"id":r.get::<_,i64>(0)?,"name":r.get::<_,String>(1)?,"email":r.get::<_,String>(2)?,"via":r.get::<_,Option<String>>(3)?})))
        .map_err(internal)?.collect::<Result<Vec<_>, _>>().map_err(internal)?;
    Ok(rows)
}
pub async fn bot_pending(State(s): State<Shared>, h: HeaderMap) -> R {
    require_bot(&s, &h)?;
    let c = s.db.lock().unwrap();
    Ok(Json(json!({ "requests": pending_rows(&c, true)? })))
}
pub async fn bot_pending_all(State(s): State<Shared>, h: HeaderMap) -> R {
    require_bot(&s, &h)?;
    let c = s.db.lock().unwrap();
    Ok(Json(json!({ "requests": pending_rows(&c, false)? })))
}
pub async fn bot_notified(State(s): State<Shared>, h: HeaderMap, Path(id): Path<i64>) -> R {
    require_bot(&s, &h)?;
    s.db.lock().unwrap().execute("UPDATE signup_requests SET notified=1 WHERE id=?", params![id]).map_err(internal)?;
    Ok(Json(json!({"ok":true})))
}
pub async fn bot_decide(State(s): State<Shared>, h: HeaderMap, Path((id, action)): Path<(i64, String)>) -> R {
    require_bot(&s, &h)?;
    let out = decide(&s, &mut s.db.lock().unwrap(), id, &action, true)?;
    Ok(Json(out))
}

#[derive(Deserialize)] pub struct BotSignup { chat_id: i64, tg_user: Option<String>, email: String, name: String }

/// Signup request typed into the Telegram bot. No password is collected: the owner's approval produces a one-time invite link.
pub async fn bot_signup(State(s): State<Shared>, h: HeaderMap, Json(b): Json<BotSignup>) -> R {
    require_bot(&s, &h)?;
    let email = b.email.trim().to_lowercase();
    let name = b.name.trim().to_string();
    if !valid_email(&email) || name.is_empty() || name.chars().count() > 80 { return Err(err(StatusCode::BAD_REQUEST, "invalid_input")); }
    if !hit(&s, format!("botsignup:{}", b.chat_id), 3600, 3) { return Err(err(StatusCode::TOO_MANY_REQUESTS, "too_many_attempts")); }
    let c = s.db.lock().unwrap();
    let busy: i64 = c.query_row("SELECT COUNT(*) FROM signup_requests WHERE status='pending' AND (email=? OR telegram_chat_id=?)", params![email, b.chat_id], |r| r.get(0)).map_err(internal)?;
    let exists: i64 = c.query_row("SELECT COUNT(*) FROM users WHERE email=?", params![email], |r| r.get(0)).map_err(internal)?;
    // Same answer in every case: do not reveal whether an email is registered.
    if busy == 0 && exists == 0 {
        c.execute("INSERT INTO signup_requests(email,name,pass_hash,created_at,telegram_chat_id,telegram_user) VALUES(?,?,?,?,?,?)",
            params![email, name, "", now(), b.chat_id, b.tg_user.unwrap_or_default()]).map_err(internal)?;
    }
    Ok(Json(json!({"ok":true})))
}

/// Outcomes the owner chose on the web for Telegram applicants, waiting for the bot to deliver.
pub async fn bot_deliveries(State(s): State<Shared>, h: HeaderMap) -> R {
    require_bot(&s, &h)?;
    let c = s.db.lock().unwrap();
    let mut st = c.prepare("SELECT id,telegram_chat_id,status,delivery_link FROM signup_requests WHERE outcome_pending=1 AND telegram_chat_id IS NOT NULL ORDER BY id LIMIT 20").map_err(internal)?;
    let rows = st.query_map([], |r| Ok(json!({"id":r.get::<_,i64>(0)?,"chat_id":r.get::<_,i64>(1)?,"status":r.get::<_,String>(2)?,"link":r.get::<_,Option<String>>(3)?})))
        .map_err(internal)?.collect::<Result<Vec<_>, _>>().map_err(internal)?;
    Ok(Json(json!({ "deliveries": rows })))
}
pub async fn bot_delivered(State(s): State<Shared>, h: HeaderMap, Path(id): Path<i64>) -> R {
    require_bot(&s, &h)?;
    s.db.lock().unwrap().execute("UPDATE signup_requests SET outcome_pending=0, delivery_link=NULL WHERE id=?", params![id]).map_err(internal)?;
    Ok(Json(json!({"ok":true})))
}

/// Status of the latest request from this Telegram chat (for the applicant's /status).
pub async fn bot_status(State(s): State<Shared>, h: HeaderMap, Path(chat): Path<i64>) -> R {
    require_bot(&s, &h)?;
    let c = s.db.lock().unwrap();
    let st: Option<String> = c.query_row("SELECT status FROM signup_requests WHERE telegram_chat_id=? ORDER BY id DESC LIMIT 1", params![chat], |r| r.get(0)).optional().map_err(internal)?;
    Ok(Json(json!({"status": st.unwrap_or_else(|| "none".into())})))
}

// ---- Meetings (registered users only) ----
fn new_slug() -> String {
    use rand::Rng;
    let mut r = rand::rng();
    let mut part = |n: usize| -> String { (0..n).map(|_| (b'a' + r.random_range(0..26)) as char).collect() };
    format!("{}-{}-{}", part(3), part(4), part(3))
}
#[derive(Deserialize)] pub struct MeetingIn { title: String, scheduled_at: Option<i64> }

pub async fn meeting_create(State(s): State<Shared>, h: HeaderMap, Json(b): Json<MeetingIn>) -> R {
    let c = s.db.lock().unwrap();
    let u = user_from(&c, &h).ok_or_else(|| err(StatusCode::UNAUTHORIZED, "unauthorized"))?;
    let title = b.title.trim().to_string();
    if title.is_empty() || title.len() > 120 { return Err(err(StatusCode::BAD_REQUEST, "invalid_input")); }
    for _ in 0..5 {
        let slug = new_slug();
        if c.execute("INSERT INTO meetings(slug,title,host_id,created_at,scheduled_at) VALUES(?,?,?,?,?)", params![slug, title, u.id, now(), b.scheduled_at.filter(|t| *t > 0)]).is_ok() {
            return Ok(Json(json!({ "slug": slug })));
        }
    }
    Err(err(StatusCode::INTERNAL_SERVER_ERROR, "internal"))
}
pub async fn meetings_list(State(s): State<Shared>, h: HeaderMap) -> R {
    let c = s.db.lock().unwrap();
    let u = user_from(&c, &h).ok_or_else(|| err(StatusCode::UNAUTHORIZED, "unauthorized"))?;
    let mut st = c.prepare("SELECT slug,title,created_at,ended_at,scheduled_at FROM meetings WHERE host_id=? ORDER BY id DESC LIMIT 50").map_err(internal)?;
    let rows = st.query_map(params![u.id], |r| Ok(json!({"slug":r.get::<_,String>(0)?,"title":r.get::<_,String>(1)?,
        "created_at":r.get::<_,i64>(2)?,"ended":r.get::<_,Option<i64>>(3)?.is_some(),"scheduled_at":r.get::<_,Option<i64>>(4)?})))
        .map_err(internal)?.collect::<Result<Vec<_>, _>>().map_err(internal)?;
    Ok(Json(json!({ "meetings": rows })))
}
/// Role of `u` in the meeting: (is_main_host, is_moderator). Moderator = host, owner or co-host.
pub fn roles(c: &Connection, slug: &str, host_id: i64, u: &User) -> (bool, bool) {
    let main = host_id == u.id || u.role == "owner";
    let co: i64 = c.query_row("SELECT COUNT(*) FROM meeting_cohosts WHERE slug=? AND user_id=?", params![slug, u.id], |r| r.get(0)).unwrap_or(0);
    (main, main || co > 0)
}
pub async fn meeting_get(State(s): State<Shared>, h: HeaderMap, Path(slug): Path<String>) -> R {
    let c = s.db.lock().unwrap();
    let u = user_from(&c, &h).ok_or_else(|| err(StatusCode::UNAUTHORIZED, "unauthorized"))?;
    let m = c.query_row("SELECT m.title,m.host_id,h.name,m.ended_at,m.locked,m.waiting,m.passcode,m.scheduled_at FROM meetings m JOIN users h ON h.id=m.host_id WHERE m.slug=?",
        params![slug], |r| Ok((r.get::<_,String>(0)?, r.get::<_,i64>(1)?, r.get::<_,String>(2)?, r.get::<_,Option<i64>>(3)?,
            r.get::<_,i64>(4)?, r.get::<_,i64>(5)?, r.get::<_,Option<String>>(6)?, r.get::<_,Option<i64>>(7)?)))
        .optional().map_err(internal)?.ok_or_else(|| err(StatusCode::NOT_FOUND, "not_found"))?;
    let (main, moderator) = roles(&c, &slug, m.1, &u);
    let mut out = json!({"slug":slug,"title":m.0,"host":m.2,"ended":m.3.is_some(),"is_host":moderator,"is_main_host":main,
        "scheduled_at":m.7,"locked":m.4 != 0,"waiting_room":m.5 != 0,"has_passcode":m.6.as_deref().map(|p| !p.is_empty()).unwrap_or(false)});
    if moderator {
        let mut st = c.prepare("SELECT a.user_id,u.name FROM meeting_admits a JOIN users u ON u.id=a.user_id WHERE a.slug=? AND a.status='waiting' ORDER BY a.created_at").map_err(internal)?;
        let waiting = st.query_map(params![slug], |r| Ok(json!({"id":r.get::<_,i64>(0)?,"name":r.get::<_,String>(1)?}))).map_err(internal)?.collect::<Result<Vec<_>,_>>().map_err(internal)?;
        let mut st = c.prepare("SELECT user_id FROM meeting_cohosts WHERE slug=?").map_err(internal)?;
        let cohosts = st.query_map(params![slug], |r| r.get::<_,i64>(0)).map_err(internal)?.collect::<Result<Vec<_>,_>>().map_err(internal)?;
        out["waiting"] = json!(waiting); out["cohosts"] = json!(cohosts); out["passcode"] = json!(m.6.unwrap_or_default());
    }
    Ok(Json(out))
}
pub async fn meeting_end(State(s): State<Shared>, h: HeaderMap, Path(slug): Path<String>) -> R {
    {
        let c = s.db.lock().unwrap();
        let u = user_from(&c, &h).ok_or_else(|| err(StatusCode::UNAUTHORIZED, "unauthorized"))?;
        let n = c.execute("UPDATE meetings SET ended_at=? WHERE slug=? AND ended_at IS NULL AND (host_id=? OR ?='owner')",
            params![now(), slug, u.id, u.role]).map_err(internal)?;
        if n == 0 { return Err(err(StatusCode::NOT_FOUND, "not_found")); }
    }
    crate::egress::stop_for_meeting(&s, &slug).await;
    crate::notes::stop_for_meeting(&s, &slug);
    crate::ws::close_room(&s, &slug);
    // Kick everyone out of the LiveKit room too (best effort).
    let url = s.cfg.lk_url.replacen("ws://", "http://", 1).replacen("wss://", "https://", 1);
    let token = livekit_admin_token(&s, &slug);
    tokio::spawn(async move {
        let r = reqwest::Client::new().post(format!("{url}/twirp/livekit.RoomService/DeleteRoom"))
            .bearer_auth(token).json(&json!({"room": slug})).timeout(std::time::Duration::from_secs(5)).send().await;
        if let Err(e) = r { tracing::warn!("livekit DeleteRoom failed: {e}"); }
    });
    Ok(Json(json!({"ok":true})))
}

#[derive(Deserialize)] pub struct HostAct { identity: String, track_sid: Option<String> }

/// Only the meeting's host (or the owner) may moderate it.
pub fn require_host(s: &Shared, h: &HeaderMap, slug: &str) -> Result<(), (StatusCode, Json<Value>)> {
    let c = s.db.lock().unwrap();
    let u = user_from(&c, h).ok_or_else(|| err(StatusCode::UNAUTHORIZED, "unauthorized"))?;
    let host: Option<i64> = c.query_row("SELECT host_id FROM meetings WHERE slug=? AND ended_at IS NULL", params![slug], |r| r.get(0)).optional().map_err(internal)?;
    match host { Some(hid) if roles(&c, slug, hid, &u).1 => Ok(()), Some(_) => Err(err(StatusCode::FORBIDDEN, "forbidden")), None => Err(err(StatusCode::NOT_FOUND, "not_found")) }
}

async fn lk_call(s: &Shared, slug: &str, method: &str, body: Value) -> bool {
    let url = s.cfg.lk_url.replacen("ws://", "http://", 1).replacen("wss://", "https://", 1);
    let r = reqwest::Client::new().post(format!("{url}/twirp/livekit.RoomService/{method}")).bearer_auth(livekit_admin_token(s, slug))
        .json(&body).timeout(std::time::Duration::from_secs(5)).send().await;
    matches!(r, Ok(x) if x.status().is_success())
}

fn valid_identity(i: &str) -> Option<i64> { i.strip_prefix('u')?.parse().ok() }

pub async fn meeting_mute(State(s): State<Shared>, h: HeaderMap, Path(slug): Path<String>, Json(b): Json<HostAct>) -> R {
    require_host(&s, &h, &slug)?;
    valid_identity(&b.identity).ok_or_else(|| err(StatusCode::BAD_REQUEST, "invalid_input"))?;
    let sid = b.track_sid.ok_or_else(|| err(StatusCode::BAD_REQUEST, "invalid_input"))?;
    if !lk_call(&s, &slug, "MutePublishedTrack", json!({"room":slug,"identity":b.identity,"track_sid":sid,"muted":true})).await { return Err(err(StatusCode::BAD_GATEWAY, "error")); }
    Ok(Json(json!({"ok":true})))
}

/// Remove a participant and keep them out of this meeting (host and owner are never removable).
pub async fn meeting_remove(State(s): State<Shared>, h: HeaderMap, Path(slug): Path<String>, Json(b): Json<HostAct>) -> R {
    require_host(&s, &h, &slug)?;
    let uid = valid_identity(&b.identity).ok_or_else(|| err(StatusCode::BAD_REQUEST, "invalid_input"))?;
    {
        let c = s.db.lock().unwrap();
        let protected: i64 = c.query_row("SELECT COUNT(*) FROM meetings m, users u WHERE m.slug=? AND u.id=? AND (m.host_id=u.id OR u.role='owner')", params![slug, uid], |r| r.get(0)).map_err(internal)?;
        if protected > 0 { return Err(err(StatusCode::BAD_REQUEST, "invalid_input")); }
        c.execute("INSERT OR IGNORE INTO meeting_bans(slug,user_id) VALUES(?,?)", params![slug, uid]).map_err(internal)?;
    }
    lk_call(&s, &slug, "RemoveParticipant", json!({"room":slug,"identity":b.identity})).await;
    crate::ws::kick_user(&s, &slug, uid);
    Ok(Json(json!({"ok":true})))
}

#[derive(Deserialize)] pub struct SettingsIn { locked: Option<bool>, waiting_room: Option<bool>, passcode: Option<String> }
/// Moderators: lock the meeting, switch the waiting room, set or clear the passcode.
pub async fn meeting_settings(State(s): State<Shared>, h: HeaderMap, Path(slug): Path<String>, Json(b): Json<SettingsIn>) -> R {
    require_host(&s, &h, &slug)?;
    let c = s.db.lock().unwrap();
    if let Some(v) = b.locked { c.execute("UPDATE meetings SET locked=? WHERE slug=?", params![v as i64, slug]).map_err(internal)?; }
    if let Some(v) = b.waiting_room { c.execute("UPDATE meetings SET waiting=? WHERE slug=?", params![v as i64, slug]).map_err(internal)?; }
    if let Some(p) = b.passcode {
        let p = p.trim().to_string();
        if p.len() > 32 { return Err(err(StatusCode::BAD_REQUEST, "invalid_input")); }
        c.execute("UPDATE meetings SET passcode=? WHERE slug=?", params![if p.is_empty() { None } else { Some(p) }, slug]).map_err(internal)?;
    }
    Ok(Json(json!({"ok":true})))
}
#[derive(Deserialize)] pub struct AdmitIn { user_id: Option<i64>, all: Option<bool>, allow: bool }
/// Moderators: let people from the waiting room in, or turn them away.
pub async fn meeting_admit(State(s): State<Shared>, h: HeaderMap, Path(slug): Path<String>, Json(b): Json<AdmitIn>) -> R {
    require_host(&s, &h, &slug)?;
    let c = s.db.lock().unwrap();
    let st = if b.allow { "admitted" } else { "denied" };
    if b.all.unwrap_or(false) { c.execute("UPDATE meeting_admits SET status=? WHERE slug=? AND status='waiting'", params![st, slug]).map_err(internal)?; }
    else if let Some(uid) = b.user_id { c.execute("UPDATE meeting_admits SET status=? WHERE slug=? AND user_id=? AND status='waiting'", params![st, slug, uid]).map_err(internal)?; }
    else { return Err(err(StatusCode::BAD_REQUEST, "invalid_input")); }
    Ok(Json(json!({"ok":true})))
}
#[derive(Deserialize)] pub struct CohostIn { user_id: i64, on: bool }
/// Only the host (or owner) appoints co-hosts.
pub async fn meeting_cohost(State(s): State<Shared>, h: HeaderMap, Path(slug): Path<String>, Json(b): Json<CohostIn>) -> R {
    let c = s.db.lock().unwrap();
    let u = user_from(&c, &h).ok_or_else(|| err(StatusCode::UNAUTHORIZED, "unauthorized"))?;
    let hid: i64 = c.query_row("SELECT host_id FROM meetings WHERE slug=? AND ended_at IS NULL", params![slug], |r| r.get(0)).optional().map_err(internal)?.ok_or_else(|| err(StatusCode::NOT_FOUND, "not_found"))?;
    if !roles(&c, &slug, hid, &u).0 { return Err(err(StatusCode::FORBIDDEN, "forbidden")); }
    if b.on { c.execute("INSERT OR IGNORE INTO meeting_cohosts(slug,user_id) VALUES(?,?)", params![slug, b.user_id]).map_err(internal)?; }
    else { c.execute("DELETE FROM meeting_cohosts WHERE slug=? AND user_id=?", params![slug, b.user_id]).map_err(internal)?; }
    Ok(Json(json!({"ok":true})))
}

// ---- LiveKit join token (HS256 JWT) ----
pub fn b64(b: &[u8]) -> String { use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine}; URL_SAFE_NO_PAD.encode(b) }
fn livekit_token(s: &Shared, room: &str, user: &User, host: bool, av: i64) -> String {
    use hmac::{Hmac, Mac};
    let n = now();
    let header = b64(br#"{"alg":"HS256","typ":"JWT"}"#);
    let claims = json!({
        "iss": s.cfg.lk_key, "sub": format!("u{}", user.id), "name": user.name, "metadata": json!({"av": av}).to_string(),
        "nbf": n - 10, "exp": n + 6 * 3600,
        "video": { "roomJoin": true, "room": room, "canPublish": true, "canSubscribe": true,
                   "canPublishData": true, "roomAdmin": host }
    });
    let payload = b64(claims.to_string().as_bytes());
    let signing = format!("{header}.{payload}");
    let mut mac = Hmac::<sha2::Sha256>::new_from_slice(s.cfg.lk_secret.as_bytes()).unwrap();
    mac.update(signing.as_bytes());
    format!("{signing}.{}", b64(&mac.finalize().into_bytes()))
}
#[derive(Deserialize, Default)] pub struct JoinIn { passcode: Option<String> }
pub async fn meeting_join(State(s): State<Shared>, h: HeaderMap, Path(slug): Path<String>, body: Option<Json<JoinIn>>) -> R {
    let passcode_in = body.and_then(|b| b.0.passcode).unwrap_or_default();
    let c = s.db.lock().unwrap();
    let u = user_from(&c, &h).ok_or_else(|| err(StatusCode::UNAUTHORIZED, "unauthorized"))?;
    let m = c.query_row("SELECT host_id,ended_at,locked,waiting,passcode FROM meetings WHERE slug=?", params![slug],
        |r| Ok((r.get::<_,i64>(0)?, r.get::<_,Option<i64>>(1)?, r.get::<_,i64>(2)?, r.get::<_,i64>(3)?, r.get::<_,Option<String>>(4)?))).optional().map_err(internal)?
        .ok_or_else(|| err(StatusCode::NOT_FOUND, "not_found"))?;
    if m.1.is_some() { return Err(err(StatusCode::GONE, "meeting_ended")); }
    let (main, moderator) = roles(&c, &slug, m.0, &u);
    let banned: i64 = c.query_row("SELECT COUNT(*) FROM meeting_bans WHERE slug=? AND user_id=?", params![slug, u.id], |r| r.get(0)).map_err(internal)?;
    if banned > 0 && !main { return Err(err(StatusCode::FORBIDDEN, "removed_from_meeting")); }
    if !moderator {
        if m.2 != 0 { return Err(err(StatusCode::FORBIDDEN, "meeting_locked")); }
        if let Some(p) = m.4.as_deref().filter(|p| !p.is_empty()) {
            if passcode_in.is_empty() { return Err(err(StatusCode::FORBIDDEN, "passcode_required")); }
            if passcode_in.trim() != p { return Err(err(StatusCode::FORBIDDEN, "wrong_passcode")); }
        }
        if m.3 != 0 {
            let st: Option<String> = c.query_row("SELECT status FROM meeting_admits WHERE slug=? AND user_id=?", params![slug, u.id], |r| r.get(0)).optional().map_err(internal)?;
            match st.as_deref() {
                Some("admitted") => {}
                Some("denied") => return Err(err(StatusCode::FORBIDDEN, "entry_denied")),
                Some(_) => return Ok(Json(json!({"waiting": true}))),
                None => { c.execute("INSERT OR IGNORE INTO meeting_admits(slug,user_id,status,created_at) VALUES(?,?,'waiting',?)", params![slug, u.id, now()]).map_err(internal)?; return Ok(Json(json!({"waiting": true}))); }
            }
        }
    }
    let _ = c.execute("INSERT OR IGNORE INTO meeting_participants(slug,user_id) VALUES(?,?)", params![slug, u.id]);
    Ok(Json(json!({ "token": livekit_token(&s, &slug, &u, moderator, avatar_v(&c, u.id)), "url": s.cfg.lk_public_url, "is_host": moderator, "ice_servers": turn_servers(&s, u.id) })))
}

/// Short-lived coturn REST credentials (use-auth-secret): username "<expiry>:<user id>", password = base64(HMAC-SHA1(secret, username)).
fn turn_servers(s: &Shared, uid: i64) -> Value {
    use base64::{engine::general_purpose::STANDARD, Engine};
    use hmac::{Hmac, Mac};
    if s.cfg.turn_url.is_empty() || s.cfg.turn_secret.is_empty() { return json!([]); }
    let user = format!("{}:{}", now() + 6 * 3600, uid);
    let mut mac = Hmac::<sha1::Sha1>::new_from_slice(s.cfg.turn_secret.as_bytes()).unwrap();
    mac.update(user.as_bytes());
    let cred = STANDARD.encode(mac.finalize().into_bytes());
    json!([{ "urls": [s.cfg.turn_url], "username": user, "credential": cred }])
}

fn livekit_admin_token(s: &Shared, room: &str) -> String {
    use hmac::{Hmac, Mac};
    let n = now();
    let header = b64(br#"{"alg":"HS256","typ":"JWT"}"#);
    let claims = json!({"iss": s.cfg.lk_key, "sub": "gerdham-server", "nbf": n - 10, "exp": n + 60,
        "video": {"roomCreate": true, "roomAdmin": true, "room": room}});
    let signing = format!("{header}.{}", b64(claims.to_string().as_bytes()));
    let mut mac = Hmac::<sha2::Sha256>::new_from_slice(s.cfg.lk_secret.as_bytes()).unwrap();
    mac.update(signing.as_bytes());
    format!("{signing}.{}", b64(&mac.finalize().into_bytes()))
}


// ---- Profile: picture, name, email ----

fn sniff_image(b: &[u8]) -> Option<&'static str> {
    if b.len() > 12 && b[..3] == [0xFF, 0xD8, 0xFF] { Some("image/jpeg") }
    else if b.len() > 12 && &b[..4] == b"RIFF" && &b[8..12] == b"WEBP" { Some("image/webp") }
    else if b.len() > 12 && b[..8] == [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A] { Some("image/png") }
    else { None }
}

pub async fn avatar_get(State(s): State<Shared>, h: HeaderMap, Path(id): Path<i64>) -> Result<Response, (StatusCode, Json<Value>)> {
    let c = s.db.lock().unwrap();
    user_from(&c, &h).ok_or_else(|| err(StatusCode::UNAUTHORIZED, "unauthorized"))?;
    let b: Option<Vec<u8>> = c.query_row("SELECT avatar FROM users WHERE id=? AND active=1", params![id], |r| r.get(0)).optional().map_err(internal)?.flatten();
    let b = b.filter(|b| !b.is_empty()).ok_or_else(|| err(StatusCode::NOT_FOUND, "not_found"))?;
    let ct = sniff_image(&b).unwrap_or("image/jpeg");
    Ok(([(header::CONTENT_TYPE, ct), (header::CACHE_CONTROL, "private, max-age=31536000, immutable")], b).into_response())
}

pub async fn avatar_put(State(s): State<Shared>, h: HeaderMap, body: axum::body::Bytes) -> R {
    let c = s.db.lock().unwrap();
    let u = user_from(&c, &h).ok_or_else(|| err(StatusCode::UNAUTHORIZED, "unauthorized"))?;
    if body.len() > 300 * 1024 || sniff_image(&body).is_none() { return Err(err(StatusCode::BAD_REQUEST, "invalid_input")); }
    let v = now();
    c.execute("UPDATE users SET avatar=?, avatar_v=? WHERE id=?", params![body.to_vec(), v, u.id]).map_err(internal)?;
    Ok(Json(json!({ "av": v })))
}

pub async fn avatar_delete(State(s): State<Shared>, h: HeaderMap) -> R {
    let c = s.db.lock().unwrap();
    let u = user_from(&c, &h).ok_or_else(|| err(StatusCode::UNAUTHORIZED, "unauthorized"))?;
    c.execute("UPDATE users SET avatar=NULL, avatar_v=0 WHERE id=?", params![u.id]).map_err(internal)?;
    Ok(Json(json!({ "av": 0 })))
}

#[derive(Deserialize)] pub struct ProfileIn { name: String }

pub async fn profile_update(State(s): State<Shared>, h: HeaderMap, Json(b): Json<ProfileIn>) -> R {
    let c = s.db.lock().unwrap();
    let u = user_from(&c, &h).ok_or_else(|| err(StatusCode::UNAUTHORIZED, "unauthorized"))?;
    let name = b.name.trim().to_string();
    if name.is_empty() || name.chars().count() > 80 { return Err(err(StatusCode::BAD_REQUEST, "invalid_input")); }
    c.execute("UPDATE users SET name=? WHERE id=?", params![name, u.id]).map_err(internal)?;
    let nu = User { name, ..u };
    Ok(Json(json!({ "user": user_json(&c, &nu) })))
}

#[derive(Deserialize)] pub struct ChangeEmailIn { password: String, email: String }

pub async fn change_email(State(s): State<Shared>, ConnectInfo(addr): ConnectInfo<std::net::SocketAddr>, h: HeaderMap, Json(b): Json<ChangeEmailIn>) -> R {
    let u = { let c = s.db.lock().unwrap(); user_from(&c, &h).ok_or_else(|| err(StatusCode::UNAUTHORIZED, "unauthorized"))? };
    if !hit(&s, format!("chem:{}", u.id), 600, 5) || !hit(&s, format!("chem-ip:{}", client_ip(&s, &h, addr)), 600, 20) {
        return Err(err(StatusCode::TOO_MANY_REQUESTS, "too_many_attempts"));
    }
    let email = b.email.trim().to_lowercase();
    if !valid_email(&email) { return Err(err(StatusCode::BAD_REQUEST, "invalid_input")); }
    let c = s.db.lock().unwrap();
    let cur: String = c.query_row("SELECT pass_hash FROM users WHERE id=?", params![u.id], |r| r.get(0)).map_err(internal)?;
    if !verify_password(&b.password, &cur) { return Err(err(StatusCode::UNAUTHORIZED, "invalid_credentials")); }
    let taken: i64 = c.query_row("SELECT COUNT(*) FROM users WHERE email=? AND id<>?", params![email, u.id], |r| r.get(0)).map_err(internal)?;
    if taken > 0 { return Err(err(StatusCode::CONFLICT, "email_taken")); }
    c.execute("UPDATE users SET email=? WHERE id=?", params![email, u.id]).map_err(internal)?;
    let nu = User { email, ..u };
    Ok(Json(json!({ "user": user_json(&c, &nu) })))
}
