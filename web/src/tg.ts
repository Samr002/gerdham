// Minimal Telegram Mini App bridge. No telegram.org script is loaded: Telegram passes launch data in the URL hash and
// listens for events through window.TelegramWebviewProxy (apps) or postMessage (Telegram Web), so the site never depends on a foreign host.
type W = Window & { TelegramWebviewProxy?: { postEvent: (e: string, d: string) => void } };

export function tgInitData(): string {
  return new URLSearchParams(location.hash.replace(/^#/, "")).get("tgWebAppData") ?? "";
}

export function tgPost(event: string, data: Record<string, unknown> = {}) {
  const w = window as W;
  try {
    if (w.TelegramWebviewProxy?.postEvent) w.TelegramWebviewProxy.postEvent(event, JSON.stringify(data));
    else if (window.parent !== window) window.parent.postMessage(JSON.stringify({ eventType: event, eventData: data }), "https://web.telegram.org");
  } catch { /* not inside Telegram */ }
}

export function tgReady() {
  tgPost("web_app_ready");
  tgPost("web_app_expand");
  tgPost("web_app_set_header_color", { color: "#111827" });
  tgPost("web_app_set_background_color", { color: "#111827" });
}

/** Open a page in the phone's normal browser (calls need real camera/mic access, which Telegram's built-in browser may not grant). */
export function tgOpenLink(url: string) {
  const w = window as W;
  if (w.TelegramWebviewProxy?.postEvent || window.parent !== window) tgPost("web_app_open_link", { url });
  else window.open(url, "_blank");
}
