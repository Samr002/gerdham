# راه‌اندازی سرور گردهم

[English](self-hosting.md) · **فارسی**

این راهنما گردهم را روی یک سرور لینوکس و بدون Docker نصب می‌کند. نگه‌دارندگان آن را روی Ubuntu 24.04 با ۱ هسته و ۱ گیگابایت رم (به‌علاوهٔ swap) برای چند جلسهٔ همزمان اجرا می‌کنند. ضبط در مرورگر انجام می‌شود، پس سرور ویدیو کدگذاری نمی‌کند.

## هر بخش چه می‌کند

| بخش | کار | درگاه پیش‌فرض |
| --- | --- | --- |
| `gerdham-server` (Rust) | API، WebSocket نقاشی‌ها، سرو برنامهٔ وب، پایگاه داده SQLite | ۸۰۸۰ (محلی) |
| LiveKit | سرور رسانه (SFU) | ۷۸۸۰ سیگنال (محلی)، ۷۸۸۱ TCP، UDP از ۵۰۰۰۰ تا ۵۰۲۰۰ |
| coturn | TURN روی TLS برای شبکه‌هایی که UDP را می‌بندند | ۵۳۴۹ TCP |
| nginx | HTTPS و پراکسی `/api` و websocket لایوکیت | ۸۰ و ۴۴۳ |
| `bot` (اختیاری) | ربات تلگرام برای تأیید | فقط خروجی |

## ۱. سرور و دامنه

- یک دامنه که به سرور اشاره کند، مثلاً `meet.example.com`.
- درگاه‌های TCP ‏۸۰، ۴۴۳، ۵۳۴۹ و UDP ‏۵۰۰۰۰ تا ۵۰۲۰۰ را باز کنید. اگر ارائه‌دهنده آی‌پی عمومی شما را به آی‌پی داخلی دیگری NAT می‌کند، `deploy/gerdham-nat.service` را ببینید؛ بیشتر سرورها به آن نیاز ندارند.

## ۲. ساخت

روی یک ماشین ساخت (لینوکس، یا ویندوز با `cargo zigbuild` برای هدف لینوکس):

```bash
cd web && npm install && npm run build          # web/dist
cd ../server && cargo build --release           # target/release/gerdham-server
```

فایل `gerdham-server` را در `/opt/gerdham/bin/` و `web/dist` را در `/opt/gerdham/web/` بگذارید.

## ۳. رمزها و تنظیمات

کاربر `gerdham` را بسازید، سپس `/etc/gerdham/gerdham.env` (دسترسی ۶۴۰) و `/etc/gerdham/livekit.env`. هر رمز را با `openssl rand -hex 32` تولید کنید.

| متغیر | معنی |
| --- | --- |
| `GERDHAM_BIND` | آدرس گوش دادن، پشت nginx: `127.0.0.1:8080` |
| `GERDHAM_PUBLIC_URL` | آدرس عمومی برای لینک دعوت، `https://meet.example.com` |
| `GERDHAM_DB`، `GERDHAM_DATA_DIR` | فایل SQLite و پوشهٔ داده (ضبط‌ها و پشتیبان‌ها) |
| `GERDHAM_WEB_DIR` | پوشهٔ برنامهٔ وب ساخته‌شده |
| `GERDHAM_COOKIE_SECURE`، `GERDHAM_TRUST_PROXY` | پشت HTTPS و پراکسی هر دو را `true` کنید |
| `GERDHAM_OWNER_EMAIL`، `GERDHAM_OWNER_PASSWORD` | حساب مالک؛ فقط وقتی پایگاه داده خالی است استفاده می‌شود. بعداً رمز را در `/account` عوض کنید |
| `LIVEKIT_API_KEY`، `LIVEKIT_API_SECRET` | کلیدهای LiveKit. سرور با مقدار خالی، کوتاه (زیر ۱۶ نویسه) یا پیش‌فرض بالا نمی‌آید |
| `LIVEKIT_URL` | آدرسی که API با آن به LiveKit می‌رسد، `ws://127.0.0.1:7880` |
| `LIVEKIT_PUBLIC_URL` | آدرسی که مرورگرها استفاده می‌کنند، `wss://meet.example.com` |
| `GERDHAM_TURN_URL`، `GERDHAM_TURN_SECRET` | آدرس TURN و رمز مشترک برای ساخت اعتبارنامهٔ کوتاه‌مدت |
| `GERDHAM_LINK_HOURS` | مدت اعتبار لینک ضبط بارگذاری‌شده، پیش‌فرض ۲۴ |
| `GERDHAM_MAX_RECORDINGS_GB`، `GERDHAM_MIN_FREE_GB` | سقف فضای ضبط‌های بارگذاری‌شده |
| `GERDHAM_DL_DIR` | پوشه‌ای که در `/download` سرو می‌شود (نصب‌کننده و `version.json`) |
| `GERDHAM_BOT_SECRET`، `TELEGRAM_*`، `GERDHAM_TG_WEBAPP_SECRET` | فقط برای ربات تلگرام |
| `GERDHAM_DEV` | مقدار `1` کلیدهای عمومی توسعهٔ LiveKit را مجاز می‌کند. فقط محلی، هرگز روی سرور عمومی |

مقدار `LIVEKIT_KEYS` در `livekit.env` به شکل `key: secret` است و باید با دو متغیر بالا یکی باشد.

## ۴. سرویس‌ها

پوشهٔ `deploy/` الگو دارد. اول `YOUR_PUBLIC_IP`، `YOUR_INTERNAL_IP` و `gerdham.example.com` را عوض کنید.

```bash
cp deploy/gerdham-api.service deploy/gerdham-livekit.service deploy/gerdham-turn.service /etc/systemd/system/
cp deploy/livekit.yaml /etc/gerdham/ ; cp deploy/turnserver.conf /etc/gerdham/
systemctl daemon-reload
systemctl enable --now gerdham-livekit gerdham-turn gerdham-api
```

قبلش LiveKit server و coturn را از نسخهٔ رسمی یا مخزن توزیع نصب کنید.

## ۵. nginx و HTTPS

فایل `deploy/nginx-gerdham.conf` را به‌عنوان vhost بگذارید، با `certbot --nginx -d meet.example.com` گواهی بگیرید و `deploy/certbot-deploy-hook.sh` را نصب کنید تا coturn گواهی تمدیدشده را بگیرد. خود سرور برنامهٔ وب را فشرده (gzip) می‌دهد (`npm run build` کنار هر فایل نسخهٔ `.gz` می‌نویسد) و برای `/assets/` و `/mediapipe/` کش بلندمدت می‌گذارد؛ پس nginx تنظیم فشرده‌سازی جدا لازم ندارد.

## ۶. اولین ورود

`https://meet.example.com` را باز کنید، با حساب مالک وارد شوید و رمز را در `/account` عوض کنید. در پنل ادمین کاربر بسازید: هر کدام لینک دعوت یک‌بارمصرف می‌گیرد.

## ۷. نصب‌کنندهٔ ویندوز روی سایت (اختیاری)

نصب‌کننده را در `GERDHAM_DL_DIR` بگذارید و کنارش `version.json` بنویسید:

```json
{ "version": "0.3.0", "file": "Gerdham-Setup-0.3.0.exe", "size": 102000000, "sha256": "<hash>",
  "android": { "version": "0.1.0", "file": "Gerdham-0.1.0.apk", "size": 35089 } }
```

بخش `android` اختیاری است. صفحهٔ اصلی کارت دانلود نشان می‌دهد (گوشی‌های اندروید اول APK را می‌بینند). برنامه فقط با سرور شما ارتباط می‌گیرد.

## ۸. ربات تلگرام (اختیاری)

با @BotFather ربات بسازید، `TELEGRAM_BOT_TOKEN`، `GERDHAM_BOT_SECRET` (۱۶ نویسهٔ تصادفی یا بیشتر) و `TELEGRAM_OWNER_CHAT_ID` را بگذارید (با `/start` به ربات شناسه‌تان را می‌بینید). `bot` را روی ماشینی اجرا کنید که هم به تلگرام و هم به سرور شما (`GERDHAM_API_URL`) برسد؛ فقط اتصال خروجی می‌زند. بدون ربات، تأیید از پنل ادمین وب انجام می‌شود.

## نگه‌داری

- پشتیبان: سرور هر روز یک پشتیبان پایگاه داده در `GERDHAM_DATA_DIR/backups` می‌نویسد. آن‌ها را از روی سرور کپی کنید.
- به‌روزرسانی وب: `web/dist` را عوض کنید؛ کاربران در بارگذاری بعدی می‌گیرند. به‌روزرسانی سرور: وقتی جلسه‌ای در جریان نیست متوقف کنید، فایل را عوض کنید و دوباره راه بیندازید. راه‌اندازی مجدد API در میانهٔ تماس نقاشی‌ها را (که در حافظه‌اند) می‌برد ولی رسانه را نه.
- ظرفیت: با ۱ هسته چند جلسهٔ تا ۲۰ نفره را برنامه‌ریزی کنید.
- امنیت: `GERDHAM_BOT_SECRET` را بلند نگه دارید، `GERDHAM_DEV` را روی سرور عمومی هرگز نگذارید، فایل‌های env را با دسترسی ۶۴۰ نگه دارید. مشکل امنیتی را طبق `SECURITY.md` گزارش کنید.
