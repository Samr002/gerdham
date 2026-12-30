mod db;
mod routes;
mod maintenance;
mod recordings;
mod egress;
mod notes;
mod util;
mod ws;

use axum::{routing::{get, post, patch}, Router};
use std::sync::{Arc, Mutex};
use tower_http::services::{ServeDir, ServeFile};

impl Config { pub fn public_url_base(&self) -> String { self.public_url.trim_end_matches('/').to_string() } }

pub struct Config {
    pub max_rec_bytes: i64,
    pub trust_proxy: bool,
    pub data_dir: String,
    pub link_hours: i64,
    pub lk_url: String,
    pub lk_public_url: String,
    pub lk_key: String,
    pub lk_secret: String,
    pub turn_url: String,
    pub turn_secret: String,
    pub tg_webapp_secret: String,
    pub tg_owner_id: i64,
    pub bot_secret: String,
    pub secure_cookie: bool,
    pub public_url: String,
}

pub struct AppState {
    pub db: Mutex<rusqlite::Connection>,
    pub cfg: Config,
    pub rooms: Mutex<std::collections::HashMap<String, ws::RoomState>>,
    pub limits: Mutex<std::collections::HashMap<String, Vec<i64>>>,
}
pub type Shared = Arc<AppState>;

fn env(k: &str, d: &str) -> String { std::env::var(k).unwrap_or_else(|_| d.to_string()) }

#[tokio::main]
async fn main() {
    let _ = dotenvy::dotenv();
    tracing_subscriber::fmt::init();
    std::panic::set_hook(Box::new(|i| tracing::error!("panic: {i}")));
    // Without real LiveKit keys anyone could mint call tokens (the dev defaults are public). Only allowed in explicit development mode.
    let dev = env("GERDHAM_DEV", "") == "1";
    if !dev {
        let (k, sec) = (env("LIVEKIT_API_KEY", ""), env("LIVEKIT_API_SECRET", ""));
        if k.is_empty() || sec.is_empty() || sec.len() < 16 || (k == "devkey" && sec == "secret") {
            eprintln!("refusing to start: set LIVEKIT_API_KEY and LIVEKIT_API_SECRET (secret at least 16 chars), or GERDHAM_DEV=1 for local development");
            std::process::exit(1);
        }
    }
    let conn = db::open(&env("GERDHAM_DB", "gerdham.db")).expect("db");
    routes::seed_owner(&conn, &env("GERDHAM_OWNER_EMAIL", ""), &env("GERDHAM_OWNER_PASSWORD", ""));
    let state: Shared = Arc::new(AppState {
        db: Mutex::new(conn),
        cfg: Config {
            bot_secret: env("GERDHAM_BOT_SECRET", ""),
            trust_proxy: env("GERDHAM_TRUST_PROXY", "false") == "true",
            data_dir: env("GERDHAM_DATA_DIR", "data"),
            max_rec_bytes: (env("GERDHAM_MAX_RECORDINGS_GB", "5").parse::<f64>().unwrap_or(5.0) * 1073741824.0) as i64,
            link_hours: env("GERDHAM_LINK_HOURS", "24").parse().unwrap_or(24),
            lk_url: env("LIVEKIT_URL", "ws://127.0.0.1:7880"),
            lk_public_url: env("LIVEKIT_PUBLIC_URL", &env("LIVEKIT_URL", "ws://127.0.0.1:7880")),
            lk_key: env("LIVEKIT_API_KEY", "devkey"),
            lk_secret: env("LIVEKIT_API_SECRET", "secret"),
            turn_url: env("GERDHAM_TURN_URL", ""),
            turn_secret: env("GERDHAM_TURN_SECRET", ""),
            tg_webapp_secret: env("GERDHAM_TG_WEBAPP_SECRET", ""),
            tg_owner_id: env("TELEGRAM_OWNER_CHAT_ID", "0").parse().unwrap_or(0),
            secure_cookie: env("GERDHAM_COOKIE_SECURE", "false") == "true",
            public_url: env("GERDHAM_PUBLIC_URL", "http://localhost:5173"),
        },
        rooms: Mutex::new(Default::default()),
        limits: Mutex::new(Default::default()),
    });

    let api = Router::new()
        .route("/auth/login", post(routes::login))
        .route("/auth/logout", post(routes::logout))
        .route("/auth/me", get(routes::me))
        .route("/auth/change-password", post(routes::change_password))
        .route("/auth/change-email", post(routes::change_email))
        .route("/auth/profile", post(routes::profile_update))
        .route("/auth/avatar", axum::routing::put(routes::avatar_put).delete(routes::avatar_delete))
        .route("/avatars/{id}", get(routes::avatar_get))
        .route("/auth/telegram", post(routes::telegram_login))
        .route("/auth/signup-request", post(routes::signup_request))
        .route("/invites/{token}", get(routes::invite_info))
        .route("/invites/{token}/accept", post(routes::invite_accept))
        .route("/meetings", get(routes::meetings_list).post(routes::meeting_create))
        .route("/meetings/{slug}", get(routes::meeting_get))
        .route("/meetings/{slug}/join", post(routes::meeting_join))
        .route("/meetings/{slug}/ws", get(ws::handler))
        .route("/recordings", get(recordings::list).post(recordings::create))
        .route("/recordings/{id}", axum::routing::delete(recordings::remove))
        .route("/recordings/{id}/chunk/{n}", axum::routing::put(recordings::chunk).layer(axum::extract::DefaultBodyLimit::max(16 * 1024 * 1024)))
        .route("/recordings/{id}/finish", post(recordings::finish))
        .route("/dl/{token}", get(recordings::download))
        .route("/my-recordings", get(recordings::mine))
        .route("/meetings/{slug}/end", post(routes::meeting_end))
        .route("/meetings/{slug}/record", get(egress::status))
        .route("/meetings/{slug}/record/start", post(egress::start))
        .route("/meetings/{slug}/record/stop", post(egress::stop))
        .route("/meetings/{slug}/notes/start", post(notes::start))
        .route("/meetings/{slug}/notes/stop", post(notes::stop))
        .route("/notes", get(notes::list))
        .route("/notes/{id}", get(notes::get).delete(notes::remove))
        .route("/notes/{id}/audio/{part}/{seq}", axum::routing::put(notes::audio).layer(axum::extract::DefaultBodyLimit::max(4 * 1024 * 1024)))
        .route("/notes/{id}/audio/{part}/done", post(notes::audio_done))
        .route("/meetings/{slug}/settings", post(routes::meeting_settings))
        .route("/meetings/{slug}/admit", post(routes::meeting_admit))
        .route("/meetings/{slug}/cohost", post(routes::meeting_cohost))
        .route("/meetings/{slug}/mute", post(routes::meeting_mute))
        .route("/meetings/{slug}/remove", post(routes::meeting_remove))
        .route("/bot/pending", get(routes::bot_pending))
        .route("/bot/pending-all", get(routes::bot_pending_all))
        .route("/bot/signup", post(routes::bot_signup))
        .route("/bot/deliveries", get(routes::bot_deliveries))
        .route("/bot/delivered/{id}", post(routes::bot_delivered))
        .route("/bot/status/{chat}", get(routes::bot_status))
        .route("/bot/notified/{id}", post(routes::bot_notified))
        .route("/bot/decide/{id}/{action}", post(routes::bot_decide))
        .route("/admin/users", get(routes::admin_users))
        .route("/admin/users/{id}", patch(routes::admin_user_update))
        .route("/admin/invites", get(routes::admin_invites).post(routes::admin_invite_create))
        .route("/admin/signup-requests", get(routes::admin_requests))
        .route("/admin/signup-requests/{id}/{action}", post(routes::admin_request_decide));

    std::fs::create_dir_all(format!("{}/recordings", state.cfg.data_dir)).expect("data dir");
    tokio::spawn(recordings::cleanup_loop(state.clone()));
    tokio::spawn(egress::finalize_loop(state.clone()));
    tokio::spawn(notes::worker_loop(state.clone()));
    tokio::spawn(maintenance::loop_forever(state.clone()));
    let web_dir = env("GERDHAM_WEB_DIR", "../web/dist");
    let index = format!("{web_dir}/index.html");
    let app = Router::new()
        .nest("/api", api)
        .nest_service("/download", ServeDir::new(env("GERDHAM_DL_DIR", "downloads")))
        .fallback_service(ServeDir::new(&web_dir).precompressed_gzip().fallback(ServeFile::new(index)))
        .layer(axum::middleware::from_fn_with_state(state.clone(), maintenance::security_headers))
        .with_state(state);

    let bind = env("GERDHAM_BIND", "127.0.0.1:8080");
    let l = tokio::net::TcpListener::bind(&bind).await.expect("bind");
    tracing::info!("listening on {bind}");
    axum::serve(l, app.into_make_service_with_connect_info::<std::net::SocketAddr>()).with_graceful_shutdown(async { let _ = tokio::signal::ctrl_c().await; tracing::info!("shutting down (Ctrl+C)"); }).await.unwrap();
}
