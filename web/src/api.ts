export type User = { id: number; email: string; name: string; role: "owner" | "member"; av?: number };

export type MeetingInfo = {
  slug: string; title: string; host: string; ended: boolean; is_host: boolean; is_main_host: boolean; scheduled_at: number | null;
  locked: boolean; waiting_room: boolean; has_passcode: boolean;
  waiting?: { id: number; name: string }[]; cohosts?: number[]; passcode?: string;
};

export class ApiError extends Error {
  constructor(public status: number, public code: string) { super(code); }
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch("/api" + path, {
    method,
    credentials: "same-origin",
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new ApiError(r.status, data.error ?? "error");
  return data as T;
}

export const api = {
  me: () => call<{ user: User }>("GET", "/auth/me"),
  login: (email: string, password: string) => call<{ user: User }>("POST", "/auth/login", { email, password }),
  changeEmail: (password: string, email: string) => call<{ user: User }>("POST", "/auth/change-email", { password, email }),
  updateProfile: (name: string) => call<{ user: User }>("POST", "/auth/profile", { name }),
  setAvatar: async (blob: Blob) => {
    const r = await fetch("/api/auth/avatar", { method: "PUT", credentials: "same-origin", headers: { "Content-Type": blob.type }, body: blob });
    const d = await r.json().catch(() => ({})); if (!r.ok) throw new ApiError(r.status, d.error ?? "error"); return d as { av: number };
  },
  removeAvatar: () => call<{ av: number }>("DELETE", "/auth/avatar"),
  changePassword: (current: string, next: string) => call<{ ok: true }>("POST", "/auth/change-password", { current, new: next }),
  telegramLogin: (init_data: string) => call<{ user: User }>("POST", "/auth/telegram", { init_data }),
  logout: () => call<{ ok: true }>("POST", "/auth/logout"),
  signupRequest: (email: string, name: string, password: string) => call<{ ok: true }>("POST", "/auth/signup-request", { email, name, password }),
  inviteInfo: (t: string) => call<{ valid: boolean; email: string | null }>("GET", `/invites/${encodeURIComponent(t)}`),
  inviteAccept: (t: string, name: string, password: string, email?: string) =>
    call<{ user: User }>("POST", `/invites/${encodeURIComponent(t)}/accept`, { name, password, email }),
  meetings: () => call<{ meetings: { slug: string; title: string; created_at: number; ended: boolean; scheduled_at: number | null }[] }>("GET", "/meetings"),
  createMeeting: (title: string, scheduled_at?: number | null) => call<{ slug: string }>("POST", "/meetings", { title, scheduled_at: scheduled_at ?? null }),
  meeting: (slug: string) => call<MeetingInfo>("GET", `/meetings/${encodeURIComponent(slug)}`),
  meetingSettings: (slug: string, b: { locked?: boolean; waiting_room?: boolean; passcode?: string }) => call<{ ok: true }>("POST", `/meetings/${encodeURIComponent(slug)}/settings`, b),
  admit: (slug: string, b: { user_id?: number; all?: boolean; allow: boolean }) => call<{ ok: true }>("POST", `/meetings/${encodeURIComponent(slug)}/admit`, b),
  cohost: (slug: string, user_id: number, on: boolean) => call<{ ok: true }>("POST", `/meetings/${encodeURIComponent(slug)}/cohost`, { user_id, on }),
  join: (slug: string, passcode?: string) => call<{ waiting?: boolean; token: string; url: string; is_host: boolean; ice_servers?: RTCIceServer[] }>("POST", `/meetings/${encodeURIComponent(slug)}/join`, { passcode: passcode ?? "" }),
  muteParticipant: (slug: string, identity: string, track_sid: string) => call<{ ok: true }>("POST", `/meetings/${encodeURIComponent(slug)}/mute`, { identity, track_sid }),
  removeParticipant: (slug: string, identity: string) => call<{ ok: true }>("POST", `/meetings/${encodeURIComponent(slug)}/remove`, { identity }),
  recordStatus: (slug: string) => call<{ enabled: boolean; active: boolean; started_at: number | null }>("GET", `/meetings/${encodeURIComponent(slug)}/record`),
  recordStart: (slug: string) => call<{ ok: true; id: string }>("POST", `/meetings/${encodeURIComponent(slug)}/record/start`),
  recordStop: (slug: string) => call<{ ok: true }>("POST", `/meetings/${encodeURIComponent(slug)}/record/stop`),
  notesStart: (slug: string, lang: "fa" | "en") => call<{ ok: true; id: string }>("POST", `/meetings/${encodeURIComponent(slug)}/notes/start`, { lang }),
  notesStop: (slug: string) => call<{ ok: true }>("POST", `/meetings/${encodeURIComponent(slug)}/notes/stop`),
  notes: () => call<{ enabled: boolean; notes: { id: string; title: string; slug: string; started_at: number; stopped_at: number | null; status: string }[] }>("GET", "/notes"),
  note: (id: string) => call<{ id: string; title: string; slug: string; started_at: number; status: string; error: string | null; segments: { u: number; name: string; s: number; e: number; t: string }[] }>("GET", `/notes/${id}`),
  deleteNote: (id: string) => call<{ ok: true }>("DELETE", `/notes/${id}`),
  endMeeting: (slug: string) => call<{ ok: true }>("POST", `/meetings/${encodeURIComponent(slug)}/end`),
  recordings: () => call<{ recordings: { id: string; title: string; size: number; status: string; link: string | null; expires_at: number | null }[] }>("GET", "/recordings"),
  myRecordings: () => call<{ recordings: { id: string; title: string; slug: string; size: number; link: string | null; expires_at: number | null; created_at: number }[] }>("GET", "/my-recordings"),
  deleteRecording: (id: string) => call<{ ok: true }>("DELETE", `/recordings/${id}`),
  users: () => call<{ users: (User & { active: boolean; created_at: number; telegram: boolean })[] }>("GET", "/admin/users"),
  setActive: (id: number, active: boolean) => call<{ ok: true }>("PATCH", `/admin/users/${id}`, { active }),
  invites: () => call<{ invites: { id: number; email: string | null; expires_at: number; used_at: number | null; created_at: number }[] }>("GET", "/admin/invites"),
  createInvite: (email?: string) => call<{ link: string }>("POST", "/admin/invites", { email: email || null }),
  requests: () => call<{ requests: { id: number; email: string; name: string; status: string; created_at: number; telegram: boolean }[] }>("GET", "/admin/signup-requests"),
  decide: (id: number, action: "approve" | "reject") => call<{ ok: true; link?: string | null }>("POST", `/admin/signup-requests/${id}/${action}`),
};
