# Self-hosting Gerdham

**English** · [فارسی](self-hosting.fa.md)

This guide installs Gerdham on one Linux server without Docker. The maintainers run it on Ubuntu 24.04 with 1 vCPU and 1 GB of RAM (plus swap) for a few meetings at once. Recording is done in the browser, so the server does not encode video.

## What runs where

| Part | What it does | Default port |
| --- | --- | --- |
| `gerdham-server` (Rust) | API, WebSocket for drawings, serves the web client, SQLite database | 8080 (local) |
| LiveKit | Media server (SFU) | 7880 signalling (local), 7881 TCP, UDP 50000-50200 |
| coturn | TURN over TLS for networks that block UDP | 5349 TCP |
| nginx | HTTPS, proxies `/api` and the LiveKit websocket | 80, 443 |
| `bot` (optional) | Telegram bot for approvals | outbound only |

## 1. Server and DNS

- A domain name pointing at the server, for example `meet.example.com`.
- Open TCP 80, 443, 5349 and UDP 50000-50200. If the provider NAT-maps your public address to a different internal one, see `deploy/gerdham-nat.service`; most servers do not need it.

## 2. Build

On a build machine (Linux, or Windows with `cargo zigbuild` for a Linux target):

```bash
cd web && npm install && npm run build          # web/dist
cd ../server && cargo build --release           # target/release/gerdham-server
```

Copy `gerdham-server` to `/opt/gerdham/bin/` and `web/dist` to `/opt/gerdham/web/`.

## 3. Secrets and configuration

Create a user `gerdham`, then `/etc/gerdham/gerdham.env` (permissions 640) and `/etc/gerdham/livekit.env`. Generate every secret with `openssl rand -hex 32`.

| Variable | Meaning |
| --- | --- |
| `GERDHAM_BIND` | Listen address, `127.0.0.1:8080` behind nginx |
| `GERDHAM_PUBLIC_URL` | Public address, used in invite links, `https://meet.example.com` |
| `GERDHAM_DB`, `GERDHAM_DATA_DIR` | SQLite file and data folder (recordings, backups) |
| `GERDHAM_WEB_DIR` | Folder with the built web client |
| `GERDHAM_COOKIE_SECURE`, `GERDHAM_TRUST_PROXY` | Set both to `true` behind HTTPS and a reverse proxy |
| `GERDHAM_OWNER_EMAIL`, `GERDHAM_OWNER_PASSWORD` | The owner account, used only while the database is empty. Change the password afterwards at `/account` |
| `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` | LiveKit credentials. The server refuses to start with empty, short (under 16 characters) or default values |
| `LIVEKIT_URL` | Where the API reaches LiveKit, `ws://127.0.0.1:7880` |
| `LIVEKIT_PUBLIC_URL` | What browsers use, `wss://meet.example.com` |
| `GERDHAM_TURN_URL`, `GERDHAM_TURN_SECRET` | TURN server address and the shared secret for short-lived credentials |
| `GERDHAM_LINK_HOURS` | How long an uploaded recording link works, default 24 |
| `GERDHAM_MAX_RECORDINGS_GB`, `GERDHAM_MIN_FREE_GB` | Disk limits for uploaded recordings |
| `GERDHAM_DL_DIR` | Folder served at `/download` (installers and `version.json`) |
| `GERDHAM_BOT_SECRET`, `TELEGRAM_*`, `GERDHAM_TG_WEBAPP_SECRET` | Only for the Telegram bot |
| `GERDHAM_DEV` | `1` allows the public LiveKit development keys. Local work only, never on a public server |

`LIVEKIT_KEYS` in `livekit.env` has the form `key: secret` and must match the two LiveKit variables above.

## 4. Services

The folder `deploy/` has templates. Replace `YOUR_PUBLIC_IP`, `YOUR_INTERNAL_IP` and `gerdham.example.com` first.

```bash
cp deploy/gerdham-api.service deploy/gerdham-livekit.service deploy/gerdham-turn.service /etc/systemd/system/
cp deploy/livekit.yaml /etc/gerdham/ ; cp deploy/turnserver.conf /etc/gerdham/
systemctl daemon-reload
systemctl enable --now gerdham-livekit gerdham-turn gerdham-api
```

Install LiveKit server and coturn from their official releases or your distribution first.

## 5. nginx and HTTPS

Use `deploy/nginx-gerdham.conf` as a vhost, get a certificate with `certbot --nginx -d meet.example.com`, and install `deploy/certbot-deploy-hook.sh` so coturn gets the renewed certificate. The server itself serves the web client gzip-compressed (`npm run build` writes `.gz` copies next to each file) and sets long cache headers for `/assets/` and `/mediapipe/`, so nginx needs no extra compression settings. Keep `proxy_buffering` at its default for `/`.

## 6. First sign-in

Open `https://meet.example.com`, sign in as the owner, change the password at `/account`. In the admin panel create users: each gets an invite link that works once.

## 7. Windows installer on your site (optional)

Put the installer in `GERDHAM_DL_DIR` and write `version.json` next to it:

```json
{ "version": "0.3.0", "file": "Gerdham-Setup-0.3.0.exe", "size": 102000000, "sha256": "<hash>",
  "android": { "version": "0.1.0", "file": "Gerdham-0.1.0.apk", "size": 35089 } }
```

The `android` part is optional. The home page then shows a download card (Android phones get the APK first). The app contacts only your server.

## 8. Telegram bot (optional)

Create a bot with @BotFather, set `TELEGRAM_BOT_TOKEN`, `GERDHAM_BOT_SECRET` (16 or more random characters) and `TELEGRAM_OWNER_CHAT_ID` (send `/start` to the bot to see your id). Run `bot` on any machine that can reach Telegram and your server (`GERDHAM_API_URL`); it only makes outbound connections. Without the bot, approvals work in the web admin panel.

## Operations

- Backups: the server writes a daily database backup to `GERDHAM_DATA_DIR/backups`. Copy them off the server.
- Updating the web client: replace `web/dist`; users get it on the next load. Updating the server: stop when no meeting is running, swap the binary, start. Restarting the API during a call drops drawings (they live in memory) but not the media.
- Capacity: with 1 vCPU, plan for a few meetings of up to 20 people.
- Security: keep `GERDHAM_BOT_SECRET` long, never set `GERDHAM_DEV` on a public server, keep the env files at permissions 640. Report problems as described in `SECURITY.md`.
