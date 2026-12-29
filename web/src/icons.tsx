import type { ReactNode } from "react";

const p = { fill: "none", stroke: "currentColor", strokeWidth: 1.9, strokeLinecap: "round", strokeLinejoin: "round" } as const;
const svg = (c: ReactNode) => <svg viewBox="0 0 24 24" aria-hidden="true" {...p}>{c}</svg>;

export const I = {
  mic: svg(<><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></>),
  micOff: svg(<><path d="M4 4l16 16" /><path d="M9 9v2a3 3 0 0 0 5 2.2M15 9.5V6a3 3 0 0 0-5.7-1.3M5 11a7 7 0 0 0 11 5.7M19 11a7 7 0 0 1-.6 2.8M12 18v3" /></>),
  cam: svg(<><rect x="3" y="6" width="13" height="12" rx="3" /><path d="M16 10.5l5-3v9l-5-3" /></>),
  camOff: svg(<><path d="M4 4l16 16" /><path d="M16 10.5l5-3v9l-3-1.8M16 14v1a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V9a3 3 0 0 1 3-3h4" /></>),
  screen: svg(<><rect x="3" y="4" width="18" height="12" rx="2.5" /><path d="M8 20h8M12 16v4M9.5 10.5L12 8l2.5 2.5M12 8v5" /></>),
  float: svg(<><rect x="3" y="4" width="18" height="14" rx="2.5" /><rect x="11" y="11" width="7" height="5" rx="1.2" fill="currentColor" stroke="none" opacity=".8" /></>),
  pen: svg(<><path d="M4 20l1-4L16.5 4.5a2.1 2.1 0 0 1 3 3L8 19z" /><path d="M14 7l3 3" /></>),
  gear: svg(<><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" /></>),
  full: svg(<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />),
  fullExit: svg(<path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" />),
  stop: svg(<rect x="6" y="6" width="12" height="12" rx="2.5" fill="currentColor" />),
  leave: svg(<><path d="M10 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h4M15 8l4 4-4 4M19 12H9" /></>),
  rec: svg(<circle cx="12" cy="12" r="6" fill="currentColor" stroke="none" />),
  eye: svg(<><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></>),
  eyeOff: svg(<><path d="M3 3l18 18M10.6 5.1A10 10 0 0 1 12 5c6.4 0 10 7 10 7a17 17 0 0 1-3.2 4M6.5 6.6A17 17 0 0 0 2 12s3.6 7 10 7a9.700 9.700 0 0 0 4-.9M9.9 9.9a3 3 0 0 0 4.2 4.2" /></>),
  check: svg(<path d="M5 12.5l4.5 4.5L19 7.5" />),
  plus: svg(<path d="M12 5v14M5 12h14" />),
  link: svg(<><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1" /><path d="M14 10a4 4 0 0 0-5.7 0l-3 3A4 4 0 0 0 11 18.7l1-1" /></>),
};

// The meeting bar passes the old emoji as `icon`; map them to drawn icons.
export const BY_EMOJI: Record<string, ReactNode> = {
  "🎤": I.mic, "🔇": I.micOff, "📷": I.cam, "🚫": I.camOff, "🖥": I.screen, "🗔": I.float, "✏️": I.pen, "⚙️": I.gear,
  "💬": svg(<path d="M21 12a8 8 0 0 1-11.7 7.1L4 20l1-4.6A8 8 0 1 1 21 12z" />),
  "👥": svg(<><circle cx="9" cy="8" r="3.2" /><path d="M3 20a6 6 0 0 1 12 0M16 5.2a3.2 3.2 0 0 1 0 5.6M18 14.5a6 6 0 0 1 3 5.5" /></>),
  "▦": svg(<><rect x="4" y="4" width="7" height="7" rx="1.5" /><rect x="13" y="4" width="7" height="7" rx="1.5" /><rect x="4" y="13" width="7" height="7" rx="1.5" /><rect x="13" y="13" width="7" height="7" rx="1.5" /></>),
  "✋": svg(<path d="M8 12V6a1.5 1.5 0 0 1 3 0v5M11 11V4.5a1.5 1.5 0 0 1 3 0V11M14 11V6a1.5 1.5 0 0 1 3 0v8a6 6 0 0 1-6 6h-.5a6 6 0 0 1-4.6-2.1L3 14.5a1.6 1.6 0 0 1 2.4-2L8 15" />),
  "😊": svg(<><circle cx="12" cy="12" r="9" /><path d="M8.5 14a4 4 0 0 0 7 0M9 9.5h.01M15 9.5h.01" /></>),
  "🧾": svg(<><rect x="3" y="4" width="18" height="14" rx="2.5" /><path d="M7 14c2-5 3-5 4-2s2 2 4-1M9 21h6M12 18v3" /></>),
  "🔒": svg(<><rect x="5" y="11" width="14" height="9" rx="2.5" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></>),
  "⛶": I.full, "⏹": I.stop, "🚪": I.leave,
};
