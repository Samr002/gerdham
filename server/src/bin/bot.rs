// Telegram bot for Gerdham. Runs on any machine that can reach api.telegram.org AND the Gerdham API (outbound HTTPS only).
// Env (read from .env or process env): TELEGRAM_BOT_TOKEN, TELEGRAM_OWNER_CHAT_ID,
// GERDHAM_API_URL (default http://127.0.0.1:8080), GERDHAM_BOT_SECRET (same as the API's).
//
// Owner: gets every signup request (web or Telegram) with Approve/Reject buttons, /pending lists the undecided ones.
// Anyone: /signup asks for email + name, files a request; no password is ever typed in Telegram.
// When the owner approves a Telegram request the applicant receives a single-use link to set their own password on the site.
use serde_json::{json, Value};
use std::collections::HashMap;
use std::time::{Duration, Instant};

fn env(k: &str) -> String { std::env::var(k).unwrap_or_default() }
fn esc(s: &str) -> String { s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;") }

enum Step { Email, Name(String), Confirm(String, String) }

#[derive(Clone, Copy, PartialEq)]
enum Act { Menu, Signup, Status, Help, Cancel, Send, Redo, Pending, ChatId }

/// Inline button. `style` (primary/success/danger) is shown as blue/green/red by Telegram clients released after 2026-02-09 and ignored by older ones, which show a plain button.
fn btn(text: &str, data: &str, style: Option<&str>) -> Value {
    let mut b = json!({"text":text,"callback_data":data});
    if let Some(st) = style { b["style"] = json!(st); }
    b
}

const HELP: &str = "این بات برای درخواست حساب در گردهم است. از دکمه‌های منو استفاده کنید؛ رمز هیچ‌وقت در تلگرام تایپ نمی‌شود.\n\nThis bot requests an account on Gerdham. Use the menu buttons; passwords are never typed in Telegram.";
const MENU_BTN: &str = "☰ منو / Menu";

fn plausible_email(e: &str) -> bool {
    e.len() <= 120 && !e.contains(char::is_whitespace) && e.matches('@').count() == 1
        && e.split('@').nth(1).map(|d| d.contains('.') && !d.starts_with('.') && !d.ends_with('.')).unwrap_or(false)
        && !e.starts_with('@')
}

#[tokio::main]
async fn main() {
    let _ = dotenvy::dotenv();
    let token = env("TELEGRAM_BOT_TOKEN");
    let owner: i64 = env("TELEGRAM_OWNER_CHAT_ID").parse().unwrap_or(0);
    let api = std::env::var("GERDHAM_API_URL").unwrap_or_else(|_| "http://127.0.0.1:8080".into());
    let secret = env("GERDHAM_BOT_SECRET");
    if token.is_empty() || secret.len() < 16 { eprintln!("set TELEGRAM_BOT_TOKEN and GERDHAM_BOT_SECRET (16+ chars) in .env"); std::process::exit(1); }
    if owner == 0 { eprintln!("TELEGRAM_OWNER_CHAT_ID not set: send /start to the bot to learn your chat id (/chatid), then put it in .env"); }
    let tg = format!("https://api.telegram.org/bot{token}");
    let http = reqwest::Client::builder().timeout(Duration::from_secs(40)).build().unwrap();
    // Calls to the Iran API get a short deadline so a slow or filtered link never freezes the buttons.
    let http_api = reqwest::Client::builder().timeout(Duration::from_secs(7)).connect_timeout(Duration::from_secs(4)).build().unwrap();
    let auth = format!("Bearer {secret}");

    let tg_call = |method: &str, body: Value| {
        let http = http.clone(); let url = format!("{tg}/{method}");
        async move { http.post(url).json(&body).send().await.ok()?.json::<Value>().await.ok() }
    };
    let say = |chat: i64, text: String| { let f = tg_call("sendMessage", json!({"chat_id":chat,"text":text,"parse_mode":"HTML","disable_web_page_preview":true})); async move { f.await.map(|s| s["ok"] == true).unwrap_or(false) } };
    let api_get = |path: String| { let http = http_api.clone(); let auth = auth.clone(); let url = format!("{api}{path}");
        async move { http.get(url).header("Authorization", auth).send().await.ok()?.json::<Value>().await.ok() } };
    let api_post = |path: String, body: Option<Value>| { let http = http_api.clone(); let auth = auth.clone(); let url = format!("{api}{path}");
        async move {
            let mut r = http.post(url).header("Authorization", auth);
            if let Some(b) = body { r = r.json(&b); }
            let resp = r.send().await.ok()?;
            let code = resp.status().as_u16();
            Some((code, resp.json::<Value>().await.unwrap_or(Value::Null)))
        } };
    let request_card = |q: &Value| {
        let id = q["id"].as_i64().unwrap_or(0);
        let via = q["via"].as_str().filter(|v| !v.is_empty()).map(|v| format!("\nvia Telegram @{}", esc(v))).unwrap_or_default();
        let text = format!("New signup request\n<b>{}</b>\n{}{}", esc(q["name"].as_str().unwrap_or("")), esc(q["email"].as_str().unwrap_or("")), via);
        let kb = json!({"inline_keyboard":[[btn("✅ Approve", &format!("a:{id}"), Some("success")), btn("❌ Reject", &format!("r:{id}"), Some("danger"))]]});
        (text, kb)
    };

    let site = api.clone();
    let reply_kb = json!({"keyboard":[[{"text":MENU_BTN}]],"resize_keyboard":true,"is_persistent":true});
    let menu_for = |chat: i64, pending: usize| -> (String, Value) {
        if chat == owner {
            let label = if pending > 0 { format!("⏳ درخواست‌های منتظر ({pending}) / Pending") } else { "⏳ درخواست‌های منتظر / Pending".to_string() };
            ("منوی مالک گردهم\nGerdham owner menu".to_string(), json!({"inline_keyboard":[
                [btn(&label, "m:pending", Some("primary"))],
                [json!({"text":"🛠 پنل مدیریت / Admin panel","web_app":{"url":format!("{site}/tg")},"style":"success"})],
                [btn("❓ راهنما / Help", "m:help", None)]]}))
        } else {
            ("به گردهم خوش آمدید 👋\nWelcome to Gerdham".to_string(), json!({"inline_keyboard":[
                [json!({"text":"🖥 پنل من / My panel","web_app":{"url":format!("{site}/tg")},"style":"success"})],
                [btn("📝 درخواست حساب / Sign up", "m:signup", Some("primary"))],
                [btn("📋 وضعیت درخواست / Status", "m:status", None), btn("❓ راهنما / Help", "m:help", None)],
                [json!({"text":"🌐 ورود به سایت / Open site","url":site.clone()})]]}))
        }
    };

    // Command list shown in the Telegram "/" menu (applicants: 4, owner: pending + help).
    let _ = tg_call("setMyCommands", json!({"commands":[{"command":"menu","description":"Menu / منو"},{"command":"signup","description":"Request an account / درخواست حساب"},{"command":"status","description":"Request status / وضعیت"},{"command":"cancel","description":"Cancel / انصراف"}]})).await;
    if owner != 0 {
        let _ = tg_call("setMyCommands", json!({"scope":{"type":"chat","chat_id":owner},"commands":[{"command":"menu","description":"Menu"},{"command":"pending","description":"Undecided signup requests"}]})).await;
    }
    // The blue button next to the message box opens the Mini App panel (everything else stays reachable through /menu).
    let _ = tg_call("setChatMenuButton", json!({"menu_button":{"type":"web_app","text":"Gerdham","web_app":{"url":format!("{site}/tg")}}})).await;

    let mut state: HashMap<i64, (Step, Instant)> = HashMap::new();
    let mut offset: i64 = 0;
    let mut next_sync = Instant::now();
    loop {
        state.retain(|_, (_, t)| t.elapsed() < Duration::from_secs(600));
        // Background sync (new requests, web-made decisions) runs every ~5s and backs off 30s if the API is unreachable,
        // so button presses are never queued behind slow API calls.
        let sync_now = Instant::now() >= next_sync;
        if sync_now { next_sync = Instant::now() + Duration::from_secs(5); }
        let mut api_down = false;
        // 1) push new signup requests to the owner
        if owner != 0 && sync_now {
            let pend = api_get("/api/bot/pending".into()).await;
            if pend.is_none() { api_down = true; }
            if let Some(v) = pend {
                for q in v["requests"].as_array().cloned().unwrap_or_default() {
                    let id = q["id"].as_i64().unwrap_or(0);
                    let (text, kb) = request_card(&q);
                    let sent = tg_call("sendMessage", json!({"chat_id":owner,"text":text,"parse_mode":"HTML","reply_markup":kb})).await;
                    if sent.map(|s| s["ok"] == true).unwrap_or(false) { let _ = api_post(format!("/api/bot/notified/{id}"), None).await; }
                }
            }
        }
        // 1b) outcomes the owner chose in the web/Mini App panel: tell the Telegram applicant (and hand over the one-time link)
        if let Some(v) = if sync_now && !api_down { api_get("/api/bot/deliveries".into()).await } else { None } {
            for d in v["deliveries"].as_array().cloned().unwrap_or_default() {
                let (id, applicant) = (d["id"].as_i64().unwrap_or(0), d["chat_id"].as_i64().unwrap_or(0));
                let sent = if d["status"] == "approved" && d["link"].as_str().is_some() {
                    let msg = "درخواست شما تأیید شد ✅\nبرای تعیین رمز و ساخت حساب، دکمهٔ زیر را بزنید (یک‌بار مصرف، ۷ روز اعتبار).\n\nApproved ✅ Tap the button below to set your password (single-use, valid 7 days).";
                    let kb = json!({"inline_keyboard":[[{"text":"🔑 تعیین رمز / Set password","url":d["link"],"style":"success"}]]});
                    tg_call("sendMessage", json!({"chat_id":applicant,"text":msg,"reply_markup":kb})).await.is_some()
                } else if d["status"] == "rejected" {
                    tg_call("sendMessage", json!({"chat_id":applicant,"text":"متأسفانه درخواست شما رد شد.\nSorry, your request was rejected."})).await.is_some()
                } else { true };
                // Delivered, or the applicant blocked the bot / chat is gone (nothing more to try): stop retrying either way unless Telegram itself was unreachable (no answer at all).
                if sent { let _ = api_post(format!("/api/bot/delivered/{id}"), None).await; }
            }
        }
        if api_down { next_sync = Instant::now() + Duration::from_secs(30); }
        // 2) long-poll Telegram
        let upd = http.post(format!("{tg}/getUpdates")).json(&json!({"offset":offset,"timeout":5,"allowed_updates":["message","callback_query"]})).send().await.ok();
        let Some(upd) = upd else { tokio::time::sleep(Duration::from_secs(5)).await; continue };
        let Ok(v) = upd.json::<Value>().await else { tokio::time::sleep(Duration::from_secs(5)).await; continue };
        for u in v["result"].as_array().cloned().unwrap_or_default() {
            offset = u["update_id"].as_i64().unwrap_or(offset) + 1;
            // Turn a text command or a menu button into one action; anything else is plain input for the signup dialog.
            let mut act: Option<(i64, String, Act)> = None;
            let mut cb_msg: Option<i64> = None;
            let mut is_start = false;
            let mut plain: Option<(i64, String, String)> = None;
            if let Some(m) = u.get("message") {
                if m["chat"]["type"] != "private" { continue; }
                let chat = m["chat"]["id"].as_i64().unwrap_or(0);
                let tg_user = m["from"]["username"].as_str().unwrap_or("").to_string();
                let text = m["text"].as_str().unwrap_or("").trim().to_string();
                if text.is_empty() { continue; }
                let cmd = text.split_whitespace().next().unwrap_or("").split('@').next().unwrap_or("").to_string();
                let a = match cmd.as_str() {
                    "/start" | "/menu" => { is_start = cmd == "/start"; Some(Act::Menu) }, "/help" => Some(Act::Help), "/signup" => Some(Act::Signup),
                    "/status" => Some(Act::Status), "/cancel" => Some(Act::Cancel), "/pending" => Some(Act::Pending), "/chatid" => Some(Act::ChatId),
                    _ if text == MENU_BTN => Some(Act::Menu),
                    _ if cmd.starts_with('/') => Some(Act::Help),
                    _ => None,
                };
                match a { Some(a) => act = Some((chat, tg_user, a)), None => plain = Some((chat, tg_user, text)) }
            }
            if let Some(cb) = u.get("callback_query") {
                let from = cb["from"]["id"].as_i64().unwrap_or(0);
                let cid = cb["id"].clone();
                let data = cb["data"].as_str().unwrap_or("").to_string();
                if let Some(rest) = data.strip_prefix("m:") {
                    let a = match rest { "menu" => Some(Act::Menu), "signup" => Some(Act::Signup), "status" => Some(Act::Status), "help" => Some(Act::Help),
                        "cancel" => Some(Act::Cancel), "send" => Some(Act::Send), "redo" => Some(Act::Redo), "pending" => Some(Act::Pending), _ => None };
                    let _ = tg_call("answerCallbackQuery", json!({"callback_query_id":cid})).await;
                    cb_msg = cb["message"]["message_id"].as_i64();
                    if let Some(a) = a { act = Some((from, cb["from"]["username"].as_str().unwrap_or("").to_string(), a)); }
                } else {
                    // Approve / Reject (owner only)
                    if from != owner || owner == 0 { let _ = tg_call("answerCallbackQuery", json!({"callback_query_id":cid,"text":"Not allowed"})).await; continue; }
                    let (action, id) = match data.split_once(':') { Some(("a", i)) => ("approve", i), Some(("r", i)) => ("reject", i), _ => { let _ = tg_call("answerCallbackQuery", json!({"callback_query_id":cid})).await; continue } };
                    let r = api_post(format!("/api/bot/decide/{id}/{action}"), None).await;
                    let ok = matches!(&r, Some((200, _)));
                    let label = if ok { if action == "approve" { "Approved ✅" } else { "Rejected ❌" } } else { "Failed or already handled" };
                    let _ = tg_call("answerCallbackQuery", json!({"callback_query_id":cid,"text":label})).await;
                    if let Some((200, body)) = r {
                        let st = if action == "approve" { "success" } else { "danger" };
                        let _ = tg_call("editMessageReplyMarkup", json!({"chat_id":cb["message"]["chat"]["id"],"message_id":cb["message"]["message_id"],"reply_markup":{"inline_keyboard":[[btn(label, "x", Some(st))]]}})).await;
                        // Telegram applicant: tell them the outcome (approval carries a single-use set-password link).
                        if let Some(applicant) = body["chat_id"].as_i64() {
                            if action == "approve" {
                                let link = body["link"].as_str().unwrap_or("");
                                let msg = format!("درخواست شما تأیید شد ✅\nبرای تعیین رمز و ساخت حساب، دکمهٔ زیر را بزنید (یک‌بار مصرف، ۷ روز اعتبار).\n\nApproved ✅ Tap the button below to set your password (single-use, valid 7 days).");
                                let kb = json!({"inline_keyboard":[[{"text":"🔑 تعیین رمز / Set password","url":link,"style":"success"}]]});
                                let sent = tg_call("sendMessage", json!({"chat_id":applicant,"text":msg,"reply_markup":kb})).await.map(|s| s["ok"] == true).unwrap_or(false);
                                if !sent { let _ = say(owner, format!("Could not deliver the link to the applicant. Send it to them yourself:\n{link}")).await; }
                            } else {
                                say(applicant, "متأسفانه درخواست شما رد شد.\nSorry, your request was rejected.".into()).await;
                            }
                        }
                    }
                    continue;
                }
            }
            if let Some((chat, tg_user, text)) = plain {
                match state.remove(&chat) {
                    Some((Step::Email, _)) => {
                        let email = text.to_lowercase();
                        if plausible_email(&email) {
                            state.insert(chat, (Step::Name(email), Instant::now()));
                            let kb = json!({"inline_keyboard":[[btn("✖ انصراف / Cancel", "m:cancel", Some("danger"))]]});
                            let _ = tg_call("sendMessage", json!({"chat_id":chat,"text":"نام خود را بفرستید.\nSend your name.","reply_markup":kb})).await;
                        } else {
                            state.insert(chat, (Step::Email, Instant::now()));
                            let kb = json!({"inline_keyboard":[[btn("✖ انصراف / Cancel", "m:cancel", Some("danger"))]]});
                            let _ = tg_call("sendMessage", json!({"chat_id":chat,"text":"ایمیل معتبر نیست؛ دوباره بفرستید.\nThat does not look like an email; try again.","reply_markup":kb})).await;
                        }
                    }
                    Some((Step::Name(email), _)) => {
                        if text.chars().count() > 80 { state.insert(chat, (Step::Name(email), Instant::now())); say(chat, "نام خیلی بلند است (حداکثر ۸۰ نویسه).\nName too long (80 max).".into()).await; continue; }
                        let t = format!("اطلاعات شما:\n<b>{}</b>\n{}\n\nارسال شود؟\nSend this request?", esc(&text), esc(&email));
                        let kb = json!({"inline_keyboard":[[btn("✅ ارسال / Send", "m:send", Some("success")), btn("✏️ ویرایش / Edit", "m:redo", None)],[btn("✖ انصراف / Cancel", "m:cancel", Some("danger"))]]});
                        state.insert(chat, (Step::Confirm(email, text), Instant::now()));
                        let _ = tg_call("sendMessage", json!({"chat_id":chat,"text":t,"parse_mode":"HTML","reply_markup":kb})).await;
                    }
                    Some((s, _)) => { state.insert(chat, (s, Instant::now())); say(chat, "از دکمه‌ها استفاده کنید.\nPlease use the buttons.".into()).await; }
                    None => {
                        let (t, kb) = menu_for(chat, 0);
                        let _ = tg_call("sendMessage", json!({"chat_id":chat,"text":t,"reply_markup":kb})).await;
                    }
                }
                let _ = tg_user;
                continue;
            }
            let Some((chat, tg_user, a)) = act else { continue };
            match a {
                Act::Menu => {
                    state.remove(&chat);
                    let pending = if chat == owner { api_get("/api/bot/pending-all".into()).await.map(|v| v["requests"].as_array().map(|x| x.len()).unwrap_or(0)).unwrap_or(0) } else { 0 };
                    let (t, kb) = menu_for(chat, pending);
                    if let Some(mid) = cb_msg {
                        // Button press: refresh the same message instead of piling up new ones.
                        let r = tg_call("editMessageText", json!({"chat_id":chat,"message_id":mid,"text":t,"reply_markup":kb})).await;
                        if r.map(|v| v["ok"] != true).unwrap_or(true) { let _ = tg_call("sendMessage", json!({"chat_id":chat,"text":t,"reply_markup":kb})).await; }
                    } else {
                        // /start installs the persistent Menu button (one tiny message, only here); later menus are a single message.
                        if is_start { let _ = tg_call("sendMessage", json!({"chat_id":chat,"text":"👋","reply_markup":reply_kb})).await; }
                        let _ = tg_call("sendMessage", json!({"chat_id":chat,"text":t,"reply_markup":kb})).await;
                    }
                }
                Act::Help => { say(chat, HELP.into()).await; }
                Act::ChatId => { say(chat, format!("Chat id: <code>{chat}</code>")).await; }
                Act::Cancel => {
                    state.remove(&chat);
                    let kb = json!({"inline_keyboard":[[btn("☰ منو / Menu", "m:menu", None)]]});
                    let _ = tg_call("sendMessage", json!({"chat_id":chat,"text":"انصراف داده شد.\nCancelled.","reply_markup":kb})).await;
                }
                Act::Signup | Act::Redo => {
                    if chat == owner { say(chat, "You are the owner; use the web admin panel to invite people.".into()).await; continue; }
                    state.insert(chat, (Step::Email, Instant::now()));
                    let kb = json!({"inline_keyboard":[[btn("✖ انصراف / Cancel", "m:cancel", Some("danger"))]]});
                    let _ = tg_call("sendMessage", json!({"chat_id":chat,"text":"ایمیل خود را بفرستید (برای ورود به سایت).\nSend your email address.","reply_markup":kb})).await;
                }
                Act::Send => {
                    let Some((Step::Confirm(email, name), _)) = state.remove(&chat) else { say(chat, "درخواستی برای ارسال نیست؛ از منو شروع کنید.\nNothing to send; start from the menu.".into()).await; continue };
                    let r = api_post("/api/bot/signup".into(), Some(json!({"chat_id":chat,"tg_user":tg_user,"email":email,"name":name}))).await;
                    let t = match r.map(|(c, _)| c) {
                        Some(200) => "درخواست ثبت شد ✅ بعد از تأیید مالک، لینک تعیین رمز همین‌جا برایتان می‌آید.\nRequest sent ✅ After the owner approves, you will get a link here to set your password.",
                        Some(429) => "درخواست‌های زیاد. یک ساعت بعد دوباره امتحان کنید.\nToo many requests; try again in an hour.",
                        Some(400) => "اطلاعات معتبر نبود. از منو دوباره شروع کنید.\nInvalid details; start again from the menu.",
                        _ => "ثبت درخواست الان ممکن نشد؛ کمی بعد دوباره امتحان کنید.\nCould not file the request; try again later.",
                    };
                    let kb = json!({"inline_keyboard":[[btn("📋 وضعیت / Status", "m:status", None), btn("☰ منو / Menu", "m:menu", None)]]});
                    let _ = tg_call("sendMessage", json!({"chat_id":chat,"text":t,"reply_markup":kb})).await;
                }
                Act::Status => {
                    let s = api_get(format!("/api/bot/status/{chat}")).await.map(|v| v["status"].as_str().unwrap_or("none").to_string()).unwrap_or_default();
                    let (t, kb) = match s.as_str() {
                        "pending" => ("⏳ درخواست شما در انتظار تأیید مالک است.\nYour request is waiting for the owner.", json!({"inline_keyboard":[[btn("☰ منو / Menu", "m:menu", None)]]})),
                        "approved" => ("✅ درخواست تأیید شده؛ لینک تعیین رمز را قبلاً فرستادم. اگر منقضی شد دوباره درخواست دهید.\nApproved; the link was sent. If it expired, request again.", json!({"inline_keyboard":[[btn("📝 درخواست مجدد / Sign up again", "m:signup", None)]]})),
                        "rejected" => ("❌ درخواست رد شده است.\nYour request was rejected.", json!({"inline_keyboard":[[btn("☰ منو / Menu", "m:menu", None)]]})),
                        "none" => ("درخواستی ثبت نشده.\nNo request yet.", json!({"inline_keyboard":[[btn("📝 درخواست حساب / Sign up", "m:signup", Some("primary"))]]})),
                        _ => ("الان نمی‌توانم وضعیت را بگیرم؛ بعداً دوباره امتحان کنید.\nCannot check right now, try again later.", json!({"inline_keyboard":[[btn("☰ منو / Menu", "m:menu", None)]]})),
                    };
                    let _ = tg_call("sendMessage", json!({"chat_id":chat,"text":t,"reply_markup":kb})).await;
                }
                Act::Pending => {
                    if chat != owner { continue; }
                    let Some(v) = api_get("/api/bot/pending-all".into()).await else {
                        say(chat, "سایت الان پاسخ نمی‌دهد؛ کمی بعد دوباره امتحان کنید.\nThe site is not answering right now; try again shortly.".into()).await; continue };
                    let list = v["requests"].as_array().cloned().unwrap_or_default();
                    if list.is_empty() { say(chat, "درخواست بی‌پاسخی نیست ✅\nNo undecided requests.".into()).await; }
                    for q in list { let (t, kb) = request_card(&q); let _ = tg_call("sendMessage", json!({"chat_id":chat,"text":t,"parse_mode":"HTML","reply_markup":kb})).await; }
                }
            }
        }
    }
}
