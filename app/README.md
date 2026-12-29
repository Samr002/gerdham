# Gerdham desktop (Windows)

Electron shell around the existing web client (`../web`). It loads the site from the server (default `https://gerdham.infowild.ir`, see `config.json`; override with env `GERDHAM_URL`). Nothing else is loaded from the network: no telemetry, crash upload or auto-update.

Why it exists: when you share your screen, what others draw/write appears **directly on your desktop** (transparent, click-through overlay on the shared monitor), so you can keep explaining in any program. The overlay is excluded from capture (`setContentProtection` = `WDA_EXCLUDEFROMCAPTURE`), so drawings are not sent back in the shared video (no endless mirror). Sign-in, admin drawing permission and recording work as on the web (same page).

## Run / build
```
npm install && node node_modules/electron/install.js   # npm blocks install scripts, run the Electron downloader by hand
npm start                    # run
npm run test:overlay         # overlay: bounds, hidden from capture, pixel positions (needs a desktop session)
npm run dist                 # installer -> dist/Gerdham Setup x.y.z.exe (unsigned: SmartScreen warns)
```
E2E (`node test/e2e.js`) needs a local API on :8081 serving a web build, LiveKit dev on :7880; see header of the file.

## Design notes
- Whole-screen share only (one screen: automatic; several: native chooser). Window share is not offered because keeping the overlay aligned with a moving window is not done.
- Overlay coordinates are normalized 0..1 over the shared screen, same as the web annotations, so positions are right at any scale/resolution.
- The web page pushes `{me,strokes,notes,names}` to `window.gerdhamDesktop.overlay()` while sharing; `null` when it stops. Web change is in `web/src/Room.tsx` (desktop only, a no-op in browsers).
- Not done: sharer drawing directly on the desktop; system-audio share; code signing; multi-monitor / mixed-DPI tested only by logic (one monitor available).
