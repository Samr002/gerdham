# Deploying Gerdham

The files here are templates. Replace `YOUR_PUBLIC_IP`, `YOUR_INTERNAL_IP` and `gerdham.example.com` with your own values and generate your own secrets. Nothing in this folder contains real keys.

Layout used by the maintainers (no Docker): systemd units for the API (`gerdham-api`), LiveKit (`gerdham-livekit`), coturn (`gerdham-turn`) and, when the public IP is NAT'd by the host, `gerdham-nat`; nginx terminates HTTPS and proxies `/api` and the LiveKit websocket.

1. Copy `.env.example`, fill in every value. Use long random values for `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`, `GERDHAM_BOT_SECRET`, `GERDHAM_TURN_SECRET` and `GERDHAM_TG_WEBAPP_SECRET`. The server refuses to start without real LiveKit keys (secret of at least 16 characters). `GERDHAM_DEV=1` allows the public development keys for local work only; never set it on a public server.
2. Set `GERDHAM_COOKIE_SECURE=true` and `GERDHAM_TRUST_PROXY=true` behind HTTPS and a reverse proxy.
3. Open TCP 80, 443, 5349 and UDP 50000-50200 (see `livekit.yaml`, `turnserver.conf`).
4. Add `nginx-gerdham.conf` as a vhost and get a certificate with certbot (`certbot-deploy-hook.sh` copies it for coturn).
5. Sign in with the owner from the environment file. The owner password is only used when the database is empty; change it afterwards at `/account`.
6. The Telegram bot is optional and needs a machine that can reach Telegram. `/api/bot/*` is protected only by `GERDHAM_BOT_SECRET`, so keep it long.
7. The API writes daily database backups to `GERDHAM_DATA_DIR/backups`. Copy them off the server.
