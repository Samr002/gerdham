//! Annotation channel. All drawing/notes go through the server so permissions are enforced here,
//! late joiners get a snapshot, and (later) recording can replay the same events.
use crate::{routes::user_from, Shared};
use axum::{
    extract::{ws::{Message, WebSocket, WebSocketUpgrade}, Path, Query, State},
    http::{header, HeaderMap, StatusCode},
    response::Response,
};
use futures_util::{SinkExt, StreamExt};
use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use tokio::sync::mpsc::{unbounded_channel, UnboundedSender};

const MAX_STROKES: usize = 2000;
const MAX_POINTS: usize = 5000;
const MAX_NOTES: usize = 200;

#[derive(Default)]
pub struct RoomState {
    strokes: Vec<(String, Value)>,          // (id, {id,u,color,width,pts})
    notes: HashMap<String, Value>,          // id -> {id,u,x,y,text}
    drawers: HashSet<i64>,                  // non-host users allowed to draw
    clients: HashMap<u64, (i64, UnboundedSender<String>)>,
    next_client: u64,
}

fn broadcast(r: &RoomState, msg: &Value, except: Option<u64>) {
    let text = msg.to_string();
    for (cid, (_, tx)) in &r.clients {
        if Some(*cid) != except { let _ = tx.send(text.clone()); }
    }
}
fn drawers_json(r: &RoomState) -> Value { json!(r.drawers.iter().collect::<Vec<_>>()) }

pub async fn handler(State(s): State<Shared>, h: HeaderMap, Path(slug): Path<String>, Query(q): Query<HashMap<String, String>>, ws: WebSocketUpgrade) -> Result<Response, StatusCode> {
    // Same-origin check (blocks cross-site websocket hijacking).
    if let (Some(o), Some(host)) = (h.get(header::ORIGIN).and_then(|v| v.to_str().ok()), h.get(header::HOST).and_then(|v| v.to_str().ok())) {
        let oh = o.split("://").nth(1).unwrap_or("");
        let dev_proxy = oh.starts_with("localhost:5173") || oh.starts_with("127.0.0.1:5173");
        if oh != host && !dev_proxy { return Err(StatusCode::FORBIDDEN); }
    }
    // The server-side recorder page has no user session: a short-lived signed token gives it a read-only view.
    if let Some(tok) = q.get("rec") {
        if !crate::egress::verify_rec_token(&s, &slug, tok) { return Err(StatusCode::UNAUTHORIZED); }
        return Ok(ws.max_message_size(64 * 1024).on_upgrade(move |sock| run(s, slug, 0, false, sock)));
    }
    let (uid, is_host) = {
        let c = s.db.lock().unwrap();
        let u = user_from(&c, &h).ok_or(StatusCode::UNAUTHORIZED)?;
        let m = c.query_row("SELECT host_id,ended_at FROM meetings WHERE slug=?", params![slug],
            |r| Ok((r.get::<_, i64>(0)?, r.get::<_, Option<i64>>(1)?))).optional().ok().flatten().ok_or(StatusCode::NOT_FOUND)?;
        if m.1.is_some() { return Err(StatusCode::GONE); }
        let co: i64 = c.query_row("SELECT COUNT(*) FROM meeting_cohosts WHERE slug=? AND user_id=?", params![slug, u.id], |r| r.get(0)).unwrap_or(0);
        (u.id, m.0 == u.id || u.role == "owner" || co > 0)
    };
    Ok(ws.max_message_size(64 * 1024).on_upgrade(move |sock| run(s, slug, uid, is_host, sock)))
}

async fn run(s: Shared, slug: String, uid: i64, is_host: bool, sock: WebSocket) {
    let scribe = crate::notes::active_note(&s, &slug);
    let (mut sink, mut stream) = sock.split();
    let (tx, mut rx) = unbounded_channel::<String>();
    let cid = {
        let mut rooms = s.rooms.lock().unwrap();
        let r = rooms.entry(slug.clone()).or_default();
        r.next_client += 1;
        let cid = r.next_client;
        r.clients.insert(cid, (uid, tx.clone()));
        let snap = json!({"t":"snapshot","you":uid,"host":is_host,"drawers":drawers_json(r),"scribe":scribe,
            "strokes": r.strokes.iter().map(|x| x.1.clone()).collect::<Vec<_>>(), "notes": r.notes.values().cloned().collect::<Vec<_>>()});
        let _ = tx.send(snap.to_string());
        cid
    };
    let writer = tokio::spawn(async move {
        while let Some(m) = rx.recv().await { if sink.send(Message::Text(m.into())).await.is_err() { break; } }
    });

    while let Some(Ok(msg)) = stream.next().await {
        let Message::Text(txt) = msg else { continue };
        let Ok(v) = serde_json::from_str::<Value>(&txt) else { continue };
        let mut rooms = s.rooms.lock().unwrap();
        let Some(r) = rooms.get_mut(&slug) else { break };
        let can_draw = uid != 0 && (is_host || r.drawers.contains(&uid));
        match v["t"].as_str().unwrap_or("") {
            "stroke" if can_draw => {
                let id = v["id"].as_str().unwrap_or("").chars().take(40).collect::<String>();
                if id.is_empty() { continue; }
                let pts: Vec<Value> = v["pts"].as_array().cloned().unwrap_or_default().into_iter()
                    .filter(|p| p.as_array().map(|a| a.len() == 2 && a.iter().all(|n| n.as_f64().map(|f| (0.0..=1.0).contains(&f)).unwrap_or(false))).unwrap_or(false))
                    .take(500).collect();
                if let Some(pos) = r.strokes.iter().position(|x| x.0 == id) {
                    if r.strokes[pos].1["u"].as_i64() != Some(uid) { continue; }
                    let cur = r.strokes[pos].1["pts"].as_array_mut().unwrap();
                    if cur.len() + pts.len() > MAX_POINTS { continue; }
                    cur.extend(pts.iter().cloned());
                } else {
                    if r.strokes.len() >= MAX_STROKES { continue; }
                    let color: String = v["color"].as_str().unwrap_or("#F2542D").chars().filter(|c| c.is_ascii_hexdigit() || *c == '#').take(9).collect();
                    let width = v["width"].as_f64().unwrap_or(3.0).clamp(1.0, 24.0);
                    r.strokes.push((id.clone(), json!({"id":id,"u":uid,"color":color,"width":width,"pts":pts.clone()})));
                }
                let color = r.strokes.iter().find(|x| x.0 == id).map(|x| x.1["color"].clone()).unwrap_or(json!("#F2542D"));
                let width = r.strokes.iter().find(|x| x.0 == id).map(|x| x.1["width"].clone()).unwrap_or(json!(3));
                broadcast(r, &json!({"t":"stroke","id":id,"u":uid,"color":color,"width":width,"pts":pts}), Some(cid));
            }
            "note" if can_draw => {
                let id = v["id"].as_str().unwrap_or("").chars().take(40).collect::<String>();
                let text: String = v["text"].as_str().unwrap_or("").chars().take(300).collect();
                let (x, y) = (v["x"].as_f64().unwrap_or(0.5).clamp(0.0, 1.0), v["y"].as_f64().unwrap_or(0.5).clamp(0.0, 1.0));
                if id.is_empty() { continue; }
                if let Some(old) = r.notes.get(&id) { if old["u"].as_i64() != Some(uid) && !is_host { continue; } }
                else if r.notes.len() >= MAX_NOTES { continue; }
                let n = json!({"id":id,"u":uid,"x":x,"y":y,"text":text});
                r.notes.insert(id, n.clone());
                broadcast(r, &json!({"t":"note","note":n}), Some(cid));
            }
            "note_del" if can_draw => {
                let id = v["id"].as_str().unwrap_or("");
                let ok = r.notes.get(id).map(|n| is_host || n["u"].as_i64() == Some(uid)).unwrap_or(false);
                if ok { r.notes.remove(id); broadcast(r, &json!({"t":"note_del","id":id}), Some(cid)); }
            }
            "stroke_del" if can_draw => {
                let id = v["id"].as_str().unwrap_or("").to_string();
                if let Some(pos) = r.strokes.iter().position(|x| x.0 == id) {
                    if is_host || r.strokes[pos].1["u"].as_i64() == Some(uid) { r.strokes.remove(pos); broadcast(r, &json!({"t":"stroke_del","id":id}), Some(cid)); }
                }
            }
            "clear_mine" if can_draw => {
                r.strokes.retain(|x| x.1["u"].as_i64() != Some(uid));
                r.notes.retain(|_, n| n["u"].as_i64() != Some(uid));
                broadcast(r, &json!({"t":"clear_user","u":uid}), Some(cid));
            }
            "clear" if is_host => {
                r.strokes.clear(); r.notes.clear();
                broadcast(r, &json!({"t":"clear"}), None);
            }
            "grant" if is_host => {
                let target = v["user"].as_i64().unwrap_or(0);
                if v["on"].as_bool().unwrap_or(false) { r.drawers.insert(target); } else { r.drawers.remove(&target); }
                broadcast(r, &json!({"t":"perm","drawers":drawers_json(r)}), None);
            }
            _ => {}
        }
    }
    {
        let mut rooms = s.rooms.lock().unwrap();
        if let Some(r) = rooms.get_mut(&slug) {
            r.clients.remove(&cid);
            if r.clients.is_empty() { rooms.remove(&slug); }
        }
    }
    writer.abort();
}

/// Called when a meeting ends: tell clients, drop the annotation state (dropping senders closes the sockets).
pub fn close_room(s: &Shared, slug: &str) {
    let mut rooms = s.rooms.lock().unwrap();
    if let Some(r) = rooms.remove(slug) { broadcast(&r, &json!({"t":"ended"}), None); }
}

/// A removed participant loses drawing rights and annotation updates immediately.
pub fn kick_user(s: &Shared, slug: &str, uid: i64) {
    let mut rooms = s.rooms.lock().unwrap();
    if let Some(r) = rooms.get_mut(slug) {
        for (_, (u, tx)) in r.clients.iter() { if *u == uid { let _ = tx.send(json!({"t":"ended"}).to_string()); } }
        r.clients.retain(|_, (u, _)| *u != uid);
        r.drawers.remove(&uid);
        let d = drawers_json(r);
        broadcast(r, &json!({"t":"perm","drawers":d}), None);
    }
}

/// Meeting notes switched on/off: every client in the room is told (so they start/stop sending their own mic audio and show the notice).
pub fn set_scribe(s: &Shared, slug: &str, id: Option<String>) {
    let rooms = s.rooms.lock().unwrap();
    if let Some(r) = rooms.get(slug) { broadcast(r, &json!({"t":"scribe","id":id}), None); }
}
