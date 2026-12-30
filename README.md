![Gerdham](banner.png)

# Gerdham

**English** · [فارسی](README.fa.md)

Self-hosted video meetings for up to 20 people. You run the server, you own the data. Everyone draws on a shared screen, the host records, and nothing is loaded from third-party services.

- Windows app and Android APK: [latest release](https://github.com/Samr002/gerdham/releases/latest)
- Run your own server: [docs/self-hosting.md](docs/self-hosting.md)
- Licence: GNU AGPL-3.0

## Features

**Calls**
- Camera, microphone, screen share, active-speaker view, gallery view and pinning
- Pick microphone, camera and speaker; the app follows the system default when a headset is plugged in or out
- Background blur (runs in the browser), noise suppression toggle, full screen
- Chat, raised hand, reactions, people panel, mute all
- Android app (one APK for phones and tablets, Android 7 or newer, no Google services); iPhone uses the browser
- Phone and desktop layouts, English (left to right) and Persian (right to left)
- Calls connect through restrictive networks: UDP, ICE over TCP, and TURN over TLS on port 5349

**Shared screen**
- Everyone can write notes and draw on a shared screen, if the host allows it
- Late joiners see the existing drawing
- A shared whiteboard
- The drawing toolbar can be dragged; a name tag appears for a moment at the start of other people's strokes, and the host can stop someone's drawing access with one click
- Windows app: other people's drawings appear directly on the sharer's desktop in a click-through overlay that is not captured in the shared video
- Shared screen can go full screen with a button or a double click

**Meetings and access**
- Registered users create meetings and share the link; there are no guest accounts
- Waiting room, lock meeting, passcode, scheduled start, co-hosts
- Owner (admin) panel: create users, send invite links, approve or reject sign-up requests, disable users (their sessions end at once)
- Optional Telegram bot and Telegram Mini App for approvals. Telegram is never required: every account has an email and password

**Recording**
- The host records in the browser: video, drawings and all voices are mixed on the host's machine and saved to a WebM file
- Optional upload to the server gives a public link that expires after 24 hours by default (`GERDHAM_LINK_HOURS`)
- Unfinished recordings (closed tab, crash) can be recovered from the home page

**Operations**
- One Rust binary (axum + SQLite) serves the API and the web client; LiveKit does the media
- Rate limits, security headers and a strict content security policy, daily database backups
- Runs on a small server: the maintainers' instance is 1 vCPU and 1 GB RAM

## Use it

Open your server's address in a current Chrome or Edge (best supported; phones use the browser too), sign in, create a meeting and send the link. For the Windows app, download `Gerdham-Setup-<version>.exe` from the [Releases](https://github.com/Samr002/gerdham/releases/latest) page and run it. The installer is not code-signed, so Windows SmartScreen shows a warning: choose "More info", then "Run anyway". The app loads your server's web page, so the interface updates itself; only the app shell needs a new installer.

Set your own server address for the app with the environment variable `GERDHAM_URL`, or edit `app/config.json` before building it.

## Build and run from source

Requirements: Rust (stable), Node.js 20 or newer. On Windows you also need the Visual Studio Build Tools.

```powershell
cd web; npm install; npm run build        # builds web/dist
cd ../server
$env:GERDHAM_OWNER_EMAIL="you@example.com"; $env:GERDHAM_OWNER_PASSWORD="change-me-123"   # first start only
$env:GERDHAM_DEV="1"                      # local development only: allows the public LiveKit dev keys
cargo run                                 # http://127.0.0.1:8080 serves API and web
```

For calls you also need a LiveKit server. `dev/run-dev.ps1` starts one in development mode next to the API (download the LiveKit binary into `dev/livekit/` first). Web development with hot reload: `cd web; npm run dev`, which proxies `/api` to port 8080.

Windows app: see [app/README.md](app/README.md). `npm run dist` in `app/` builds the installer. Android app: see [android/README.md](android/README.md).

## Documentation

- [Self-hosting guide](docs/self-hosting.md) ([فارسی](docs/self-hosting.fa.md))
- [deploy/README.md](deploy/README.md): short checklist and the template files
- [SECURITY.md](SECURITY.md): how to report a problem

## Licence

GNU AGPL-3.0, see `LICENSE`. If you run a modified version as a network service you must offer its source to the users of that service. The MediaPipe files in `web/public/mediapipe` keep their own Apache-2.0 licence.
