![Gerdham](banner.png)

# Gerdham

Self-hosted video meetings for up to 20 people: LiveKit media, Rust API, React web client, Windows app, drawing on shared screens, client-side recording. Installers are in [Releases](https://github.com/Samr002/gerdham/releases/latest). Start with `deploy/README.md` to run your own server.

Self-hosted meetings. Phase 0-1: Rust API (axum + SQLite) + React web. Auth, invites, signup approval, admin panel. EN + FA (LTR).

## Run (dev)
```powershell
cd web; npm install; npm run build        # builds web/dist
cd ../server
$env:GERDHAM_OWNER_EMAIL="you@example.com"; $env:GERDHAM_OWNER_PASSWORD="change-me-123"   # first start only
cargo run                                   # http://127.0.0.1:8080 serves API + web
```
Web dev with hot reload: `cd web; npm run dev` (proxies /api to :8080).

## Config (env)
GERDHAM_DB (gerdham.db), GERDHAM_BIND (127.0.0.1:8080), GERDHAM_PUBLIC_URL (used in invite links; set to the subdomain later), GERDHAM_COOKIE_SECURE (true behind HTTPS), GERDHAM_WEB_DIR (../web/dist), GERDHAM_OWNER_EMAIL/PASSWORD.

## Telegram approval bot (phase 2)
1. Create a bot with @BotFather, copy the token.
2. Copy `server/.env.example` to `server/.env` (gitignored). Set `TELEGRAM_BOT_TOKEN`, `GERDHAM_BOT_SECRET` (16+ random chars, same file is read by API and bot).
3. Run the API (`cargo run --bin gerdham-server`), then the bot (`cargo run --bin bot`). Send `/start` to the bot; it replies with your chat id. Put it in `TELEGRAM_OWNER_CHAT_ID`, restart the bot.
4. New signup requests arrive in Telegram with Approve / Reject buttons. Web panel approval keeps working.
The bot only needs to reach api.telegram.org and the API URL (`GERDHAM_API_URL`), so it can run on the foreign server.

## Calls (phase 4, dev)
LiveKit server binary lives in `dev/livekit/` (v1.14.1 windows, not committed). `dev/run-dev.ps1` starts LiveKit in `--dev` mode (keys devkey/secret) plus the API. The server only accepts those dev keys when `GERDHAM_DEV=1` is set (the script does that); otherwise it refuses to start without real `LIVEKIT_API_KEY`/`LIVEKIT_API_SECRET`. Open http://localhost:8080 in two Chrome windows, log in as two users, join the same meeting link. Env: LIVEKIT_URL (browser-facing, default ws://127.0.0.1:7880), LIVEKIT_API_KEY, LIVEKIT_API_SECRET. Production: real keys, TLS (wss), UDP 50000-60000 + TCP 7881 open, coturn.

## Recording (phase 6)
Host clicks Record in a meeting (desktop browser, keep the tab visible). Stop -> Download, or Upload for a public link valid GERDHAM_LINK_HOURS (default 24). Uploaded files live in GERDHAM_DATA_DIR/recordings and are deleted automatically at expiry. Unfinished recordings (closed tab/crash) can be recovered from the Home page.

## License
GNU AGPL-3.0 (see `LICENSE`). If you run a modified version as a network service you must offer its source to the users of that service. Bundled MediaPipe files in `web/public/mediapipe` keep their own Apache-2.0 license.
