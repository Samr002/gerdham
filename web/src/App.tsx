import { createContext, lazy, Suspense, useContext, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link, Navigate, Route, Routes, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { api, ApiError, type User } from "./api";
import { useI18n } from "./i18n";
const MeetingRoom = lazy(() => import("./Room").then((m) => ({ default: m.MeetingRoom })));
import { RecordingsHome } from "./rec";
import { NotesHome } from "./notes";
const TgApp = lazy(() => import("./tgapp").then((m) => ({ default: m.TgApp })));
const EgressPage = lazy(() => import("./egress").then((m) => ({ default: m.EgressPage })));
import { Lobby } from "./lobby";
import { I } from "./icons";
import { Av, squareAvatar } from "./avatar";
import { Landing, DownloadCards, GITHUB } from "./landing";

type Auth = { user: User | null; setUser: (u: User | null) => void };
const AuthCtx = createContext<Auth>(null!);
export const useAuth = () => useContext(AuthCtx);

function Shell({ children }: { children: ReactNode }) {
  const { t, lang, setLang } = useI18n();
  const { user, setUser } = useAuth(); const [prof, setProf] = useState(false);
  const openProf = useRef(() => setProf(true)).current;
  const hidden = /^\/(tg|egress)/.test(useLocation().pathname);
  if (hidden) return <>{children}</>;
  return (
    <ProfileCtx.Provider value={{ open: openProf }}>
      <header className="top">
        <Link to="/" className="brand"><img src="/gerdham-icon.svg" alt="" /><span>{t("appName")}</span></Link>
        <span className="sp" />
        {!user && <nav className="pubnav"><a href="/#features">{t("navFeatures")}</a><a href="/#download">{t("navDownload")}</a><a href={GITHUB} target="_blank" rel="noreferrer">GitHub</a></nav>}
        {user && <button type="button" onClick={openProf} className="userchip"><span className="ava">{user.av ? <img src={`/api/avatars/${user.id}?v=${user.av}`} alt="" /> : user.name.slice(0, 1).toUpperCase()}</span>{user.name}</button>}
        {user?.role === "owner" && <Link to="/admin">{t("admin")}</Link>}
        <button className="lang" onClick={() => setLang(lang === "en" ? "fa" : "en")}>{lang === "en" ? "فارسی" : "English"}</button>
        {user && <button className="sm" onClick={async () => { await api.logout(); setUser(null); }}>{t("logout")}</button>}
      </header>
      {children}
      {user && prof && <ProfileModal onClose={() => setProf(false)} />}
    </ProfileCtx.Provider>
  );
}

function Field(p: { label: string; type?: string; value: string; onChange: (v: string) => void; autoComplete?: string; readOnly?: boolean }) {
  const { t } = useI18n(); const [show, setShow] = useState(false);
  return (
    <>
      <label>{p.label}</label>
      {p.type === "password" ? (
        <div className="pwwrap">
          <input type={show ? "text" : "password"} value={p.value} readOnly={p.readOnly} autoComplete={p.autoComplete} required
            onChange={(e) => p.onChange(e.target.value)} />
          <button type="button" className="eye" onClick={() => setShow(!show)} aria-label={show ? t("hidePw") : t("showPw")} title={show ? t("hidePw") : t("showPw")} aria-pressed={show}>{show ? I.eyeOff : I.eye}</button>
        </div>
      ) : (
        <input type={p.type ?? "text"} value={p.value} readOnly={p.readOnly} autoComplete={p.autoComplete} required
          onChange={(e) => p.onChange(e.target.value)} />
      )}
    </>
  );
}

export function useSubmit(fn: () => Promise<void>) {
  const { err } = useI18n();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setError("");
    try { await fn(); } catch (x) { setError(err(x instanceof ApiError ? x.code : "error")); } finally { setBusy(false); }
  };
  return { busy, error, submit };
}

const ProfileCtx = createContext<{ open: () => void }>({ open: () => {} });
const useProfile = () => useContext(ProfileCtx);
function AccountRoute() { const { open } = useProfile(); useEffect(() => { open(); }, []); return <Navigate to="/" replace />; }

function ProfileModal({ onClose }: { onClose: () => void }) {
  const { t } = useI18n(); const { user, setUser } = useAuth(); const [tab, setTab] = useState<"profile" | "email" | "pw">("profile");
  useEffect(() => { const k = (e: KeyboardEvent) => e.key === "Escape" && onClose(); window.addEventListener("keydown", k); document.body.style.overflow = "hidden"; return () => { window.removeEventListener("keydown", k); document.body.style.overflow = ""; }; }, [onClose]);
  const [name, setName] = useState(user?.name ?? ""); const [nameOk, setNameOk] = useState(false);
  const [email, setEmail] = useState(user?.email ?? ""); const [emPw, setEmPw] = useState(""); const [emOk, setEmOk] = useState(false);
  const [cur, setCur] = useState(""); const [nw, setNw] = useState(""); const [pwOk, setPwOk] = useState(false);
  const [avErr, setAvErr] = useState(""); const [avBusy, setAvBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const nameS = useSubmit(async () => { setNameOk(false); const r = await api.updateProfile(name); setUser(r.user); setNameOk(true); });
  const emailS = useSubmit(async () => { setEmOk(false); const r = await api.changeEmail(emPw, email); setUser(r.user); setEmPw(""); setEmOk(true); });
  const pwS = useSubmit(async () => { setPwOk(false); await api.changePassword(cur, nw); setCur(""); setNw(""); setPwOk(true); });
  if (!user) return null;
  const pick = async (f?: File) => {
    if (!f) return; setAvErr(""); setAvBusy(true);
    try {
      if (!f.type.startsWith("image/")) throw new Error("type");
      const r = await api.setAvatar(await squareAvatar(f)); setUser({ ...user, av: r.av });
    } catch { setAvErr(t("avatarFail")); } finally { setAvBusy(false); if (file.current) file.current.value = ""; }
  };
  const remove = async () => { setAvBusy(true); try { await api.removeAvatar(); setUser({ ...user, av: 0 }); } catch { setAvErr(t("avatarFail")); } finally { setAvBusy(false); } };
  return (
    <div className="modal-back" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
    <div className="modal account" role="dialog" aria-modal="true">
      <button type="button" className="modal-x" onClick={onClose} aria-label="Close">×</button>
      <div className="acc-top">
        <div className="acc-head">
          <div className="acc-ava">{user.av ? <img src={`/api/avatars/${user.id}?v=${user.av}`} alt="" /> : user.name.slice(0, 1).toUpperCase()}</div>
          <div className="who"><b dir="auto">{user.name}</b><span dir="ltr">{user.email}</span>
            <div className="acc-actions">
              <button type="button" className="primary" disabled={avBusy} onClick={() => file.current?.click()}>{user.av ? t("avatarChange") : t("avatarUpload")}</button>
              {user.av ? <button type="button" disabled={avBusy} onClick={remove}>{t("avatarRemove")}</button> : null}
            </div>
          </div>
        </div>
        <input ref={file} type="file" accept="image/*" hidden onChange={(e) => pick(e.target.files?.[0])} />
        <p className="sub" style={{ marginTop: 10 }}>{t("avatarHint")}</p>
        {avErr && <div className="err">{avErr}</div>}
      </div>
      <div className="tabs" role="tablist">
        <button type="button" className={tab === "profile" ? "on" : ""} onClick={() => setTab("profile")}>{t("displayName")}</button>
        <button type="button" className={tab === "email" ? "on" : ""} onClick={() => setTab("email")}>{t("email")}</button>
        <button type="button" className={tab === "pw" ? "on" : ""} onClick={() => setTab("pw")}>{t("changePw")}</button>
      </div>
      <div className="acc-body" key={tab}>
      {tab === "profile" && <form onSubmit={nameS.submit}>
        <p className="sub">{t("displayNameSub")}</p>
        <Field label={t("nameField")} value={name} onChange={(v) => { setName(v); setNameOk(false); }} autoComplete="name" />
        {nameS.error && <div className="err">{nameS.error}</div>}{nameOk && <div className="okmsg">{t("saved")}</div>}
        <button className="primary" disabled={nameS.busy || !name.trim() || name.trim() === user.name}>{t("save")}</button>
      </form>}
      {tab === "email" && <form onSubmit={emailS.submit}>
        <p className="sub">{t("changeEmailSub")}</p>
        <Field label={t("email")} type="email" value={email} onChange={(v) => { setEmail(v); setEmOk(false); }} autoComplete="email" />
        <Field label={t("currentPw")} type="password" value={emPw} onChange={setEmPw} autoComplete="current-password" />
        {emailS.error && <div className="err">{emailS.error}</div>}{emOk && <div className="okmsg">{t("emailChanged")}</div>}
        <button className="primary" disabled={emailS.busy || email.trim().toLowerCase() === user.email}>{t("changeEmail")}</button>
      </form>}
      {tab === "pw" && <form onSubmit={pwS.submit}>
        <p className="sub">{t("changePwSub")}</p>
        <Field label={t("currentPw")} type="password" value={cur} onChange={setCur} autoComplete="current-password" />
        <Field label={t("newPw")} type="password" value={nw} onChange={setNw} autoComplete="new-password" />
        {pwS.error && <div className="err">{pwS.error}</div>}{pwOk && <div className="okmsg">{t("pwChanged")}</div>}
        <button className="primary" disabled={pwS.busy}>{t("changePw")}</button>
      </form>}
      </div>
    </div>
    </div>
  );
}

function Login({ embedded = false }: { embedded?: boolean }) {
  const { t } = useI18n(); const { setUser } = useAuth(); const nav = useNavigate();
  const [sp] = useSearchParams(); const next = sp.get("next");
  const [email, setEmail] = useState(""); const [password, setPassword] = useState("");
  const { busy, error, submit } = useSubmit(async () => { setUser((await api.login(email, password)).user); nav(next && next.startsWith("/m/") ? next : "/"); });
  return (
    <form className={`card auth${embedded ? " embedded" : ""}`} onSubmit={submit} id="top">
      <img src="/gerdham-icon.svg" alt="" />
      <h1>{t("loginTitle")}</h1>
      <p className="sub2">{t("loginSub")}</p>
      <Field label={t("email")} type="email" value={email} onChange={setEmail} autoComplete="username" />
      <Field label={t("password")} type="password" value={password} onChange={setPassword} autoComplete="current-password" />
      <button className="primary" disabled={busy}>{t("login")}</button>
      {error && <div className="msg err" role="alert">{error}</div>}
      <div className="links"><Link to="/request">{t("noAccount")}</Link></div>
    </form>
  );
}

function RequestAccess() {
  const { t } = useI18n();
  const [email, setEmail] = useState(""); const [name, setName] = useState(""); const [password, setPassword] = useState("");
  const [sent, setSent] = useState(false);
  const { busy, error, submit } = useSubmit(async () => { await api.signupRequest(email, name, password); setSent(true); });
  return (
    <form className="card auth" onSubmit={submit}>
      <img src="/gerdham-icon.svg" alt="" />
      <h1>{t("requestTitle")}</h1>
      {sent ? <div className="msg ok">{t("requestSent")}</div> : <>
        <Field label={t("name")} value={name} onChange={setName} autoComplete="name" />
        <Field label={t("email")} type="email" value={email} onChange={setEmail} autoComplete="email" />
        <Field label={t("password")} type="password" value={password} onChange={setPassword} autoComplete="new-password" />
        <button className="primary" disabled={busy}>{t("requestAccess")}</button>
        {error && <div className="msg err" role="alert">{error}</div>}
      </>}
      <div className="links"><Link to="/login">{t("haveAccount")}</Link></div>
    </form>
  );
}

function Register() {
  const { t, err } = useI18n(); const { setUser } = useAuth(); const nav = useNavigate();
  const [sp] = useSearchParams(); const token = sp.get("token") ?? "";
  const [state, setState] = useState<"loading" | "ok" | "bad">("loading");
  const [fixedEmail, setFixedEmail] = useState<string | null>(null);
  const [email, setEmail] = useState(""); const [name, setName] = useState(""); const [password, setPassword] = useState("");
  useEffect(() => {
    api.inviteInfo(token).then((r) => { setFixedEmail(r.email); setEmail(r.email ?? ""); setState("ok"); }).catch(() => setState("bad"));
  }, [token]);
  const { busy, error, submit } = useSubmit(async () => {
    setUser((await api.inviteAccept(token, name, password, fixedEmail ? undefined : email)).user); nav("/");
  });
  if (state === "loading") return null;
  if (state === "bad") return <div className="card auth"><div className="msg err">{err("invalid_invite")}</div></div>;
  return (
    <form className="card auth" onSubmit={submit}>
      <img src="/gerdham-icon.svg" alt="" />
      <h1>{t("registerTitle")}</h1>
      <Field label={t("name")} value={name} onChange={setName} autoComplete="name" />
      <Field label={t("email")} type="email" value={email} onChange={setEmail} readOnly={!!fixedEmail} autoComplete="email" />
      <Field label={t("password")} type="password" value={password} onChange={setPassword} autoComplete="new-password" />
      <button className="primary" disabled={busy}>{t("register")}</button>
      {error && <div className="msg err" role="alert">{error}</div>}
    </form>
  );
}

type DlInfo = { version: string; file: string; size: number; android?: { version: string; file: string; size: number } };
/** Download card for the Windows app (browser) or an update notice (inside the app). The file is served by our own server. */
function AppDownload() {
  const { t } = useI18n(); const [d, setD] = useState<DlInfo | null>(null);
  const desk = (window as unknown as { gerdhamDesktop?: { version?: string } }).gerdhamDesktop;
  useEffect(() => { fetch("/download/version.json", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).then((j) => j?.file && setD(j)).catch(() => {}); }, []);
  if (!desk || !d || desk.version === d.version) return null;
  const droid = /Android/i.test(navigator.userAgent) && d.android;
  if (droid) return (
    <div className="card dlcard">
      <div className="grow"><h2>{t("getAndroid")} <span className="ver">v{d.android!.version}</span></h2><p className="hint">{t("androidNote")}</p></div>
      <div className="dlbtns">
        <a className="btn big" href={`/download/${d.android!.file}`} download>{t("dlDirect")} · {(d.android!.size / 1048576).toFixed(1)} {t("sizeMb")}</a>
        <a className="btn big alt" href={`https://github.com/Samr002/gerdham/releases/download/v${d.version}/${d.android!.file}`} target="_blank" rel="noreferrer">{t("dlGithub")}</a>
      </div>
    </div>
  );
  return (
    <div className={`card dlcard${desk ? " upd" : ""}`}>
      <div className="grow"><h2>{desk ? t("newVersionAvail") : t("getApp")} <span className="ver">v{d.version}</span></h2>
        <p className="hint">{desk ? "" : t("getAppSub") + " "}{t("installNote")}</p></div>
      <div className="dlbtns">
        <a className="btn big" href={`/download/${d.file}`} download>{t("dlDirect")} · {Math.round(d.size / 1048576)} {t("sizeMb")}</a>
        {!desk && <a className="btn big alt" href={`https://github.com/Samr002/gerdham/releases/download/v${d.version}/${d.file}`} target="_blank" rel="noreferrer">{t("dlGithub")}</a>}
        {!desk && d.android && <a className="btn big alt" href={`/download/${d.android.file}`} download>Android APK · {d.android.size < 1048576 ? `${Math.round(d.android.size / 1024)} KB` : `${(d.android.size / 1048576).toFixed(1)} ${t("sizeMb")}`}</a>}
      </div>
    </div>
  );
}

function parseMeetingRef(v: string): string | null {
  const x = v.trim(); if (!x) return null;
  const m = x.match(/\/m\/([A-Za-z0-9_-]+)/);
  if (m) return m[1];
  return /^[A-Za-z0-9_-]{4,64}$/.test(x) ? x : null;
}

function Home() {
  const { t } = useI18n(); const { user } = useAuth(); const nav = useNavigate(); const { open: openProfile } = useProfile(); const [filt, setFilt] = useState<"all" | "live" | "ended">("all");
  const [title, setTitle] = useState(""); const [when, setWhen] = useState(""); const [code, setCode] = useState(""); const [codeErr, setCodeErr] = useState(false);
  const { rows } = useList(() => api.meetings().then((r) => r.meetings));
  const [copied, setCopied] = useState("");
  const upcoming = rows.filter((m) => !m.ended && m.scheduled_at && m.scheduled_at * 1000 > Date.now());
  const { busy, error, submit } = useSubmit(async () => { const r = await api.createMeeting(title, when ? Math.floor(new Date(when).getTime() / 1000) : null); setTitle(""); setWhen(""); nav(`/m/${r.slug}`); });
  if (!user) return <Landing login={<Login embedded />} />;
  const join = (e: FormEvent) => { e.preventDefault(); const slug = parseMeetingRef(code); if (!slug) { setCodeErr(true); return; } nav(`/m/${slug}`); };
  return (
    <main>
      <div className="dash-head">
        <Av id={user.id} name={user.name} v={user.av} className="dh-ava" />
        <div className="dh-txt"><h1 dir="auto">{t("welcome")}, {user.name}</h1><p>{t("helloSub")}</p></div>
        <div className="dh-stats">
          <div><b>{upcoming.length}</b><span>{t("upcoming")}</span></div>
          <div><b>{rows.filter((m) => !m.ended).length}</b><span>{t("activeNow")}</span></div>
          <div><b>{rows.length}</b><span>{t("allMeetings")}</span></div>
        </div>
        <button type="button" onClick={openProfile} className="btn ghost dh-edit">{t("editProfile")}</button>
      </div>
      <div className="actions">
        <div className="card action">
          <div className="aic">{I.plus}</div><h2>{t("newMeeting")}</h2><p>{t("newMeetingSub")}</p>
          <form onSubmit={submit}>
            <input dir="auto" value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={120} placeholder={t("meetingTitle")} aria-label={t("meetingTitle")} />
            <button disabled={busy}>{t("create")}</button>
          </form>
          <details className="sched" open={!!when}><summary>🗓 {t("scheduleFor")}</summary><input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} /></details>
          {error && <div className="msg err">{error}</div>}
        </div>
        <div className="card action join">
          <div className="aic">{I.link}</div><h2>{t("joinTitle")}</h2><p>{t("joinSub")}</p>
          <form onSubmit={join}>
            <input dir="auto" value={code} onChange={(e) => { setCode(e.target.value); setCodeErr(false); }} placeholder={t("linkOrCode")} aria-label={t("linkOrCode")} />
            <button>{t("join")}</button>
          </form>
          {codeErr && <div className="msg err">{t("badLink")}</div>}
        </div>
      </div>
      <RecordingsHome />
      <NotesHome />
      <div className="sec"><h2>{t("yourMeetings")}</h2>
        <div className="seg">{(["all", "live", "ended"] as const).map((f) => <button key={f} type="button" className={filt === f ? "on" : ""} onClick={() => setFilt(f)}>{t(f === "all" ? "flt_all" : f === "live" ? "flt_live" : "flt_ended")}<i>{f === "all" ? rows.length : rows.filter((m) => (f === "ended") === !!m.ended).length}</i></button>)}</div></div>
      {(() => { const list = rows.filter((m) => filt === "all" || (filt === "ended") === !!m.ended); return list.length === 0 ? <div className="empty">{t("noMeetingsYet")}</div> : (
        <div className="mgrid">{list.map((m) => { const sched = !m.ended && m.scheduled_at && m.scheduled_at * 1000 > Date.now(); return (
          <div key={m.slug} className={`mcard${m.ended ? " ended" : ""}`}>
            <div className="mc-top"><div className="mic">{m.title.slice(0, 1).toUpperCase()}</div>
              <span className={`pill ${m.ended ? "off" : sched ? "soon" : "live"}`}>{m.ended ? t("ended") : sched ? t("flt_sched") : t("flt_open")}</span></div>
            <div className="mt" dir="auto">{m.title}</div>
            <div className="ms">{sched ? `🗓 ${new Date(m.scheduled_at! * 1000).toLocaleString()}` : new Date(m.created_at * 1000).toLocaleString()}</div>
            <div className="mact">
              <button className="sm" onClick={() => { navigator.clipboard?.writeText(`${location.origin}/m/${m.slug}`); setCopied(m.slug); setTimeout(() => setCopied(""), 1500); }}>{copied === m.slug ? t("copied") : t("copyLink")}</button>
              <Link className="btn" to={`/m/${m.slug}`}>{m.ended ? t("open") : t("join")}</Link>
            </div>
          </div>); })}</div>); })()}
      <div className="sec" id="download"><h2>{t("getGerdham")}</h2><a className="ghlink" href={GITHUB} target="_blank" rel="noreferrer">GitHub ↗</a></div>
      <AppDownload />
      <DownloadCards compact />
    </main>
  );
}

function Meeting() {
  const { t } = useI18n(); const { user } = useAuth(); const { slug = "" } = useParams(); const nav = useNavigate();
  const [m, setM] = useState<Awaited<ReturnType<typeof api.meeting>> | null>(null);
  const [state, setState] = useState<"loading" | "ok" | "missing">("loading");
  const [joined, setJoined] = useState<null | { mic: boolean; cam: boolean; pc: string }>(null);
  const load = () => api.meeting(slug).then((r) => { setM(r); setState("ok"); }).catch(() => setState("missing"));
  useEffect(() => { if (user) load(); }, [slug, user]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!user) return <Navigate to={`/login?next=${encodeURIComponent(`/m/${slug}`)}`} replace />;
  if (state === "loading") return null;
  if (state === "missing" || !m) return <main><div className="card"><div className="msg err">{t("notFound")}</div></div></main>;
  if (joined) return <Suspense fallback={<div className="card"><p className="hint">…</p></div>}><MeetingRoom slug={slug} title={m.title} startMic={joined.mic} startCam={joined.cam} passcode={joined.pc} canEnd={m.is_main_host} onLeave={() => { setJoined(null); load(); }} /></Suspense>;
  return <Lobby slug={slug} title={m.title} host={m.host} userName={user.name} userId={user.id} userAv={user.av} isHost={m.is_host} ended={m.ended}
    hasPasscode={m.has_passcode} scheduledAt={m.scheduled_at} onJoin={(mic, cam, pc) => setJoined({ mic, cam, pc })} onEnd={async () => { await api.endMeeting(slug); load(); }} onHome={() => nav("/")} />;
}

const fmt = (s: number) => new Date(s * 1000).toLocaleString();

function Admin() {
  const { t } = useI18n(); const { user } = useAuth();
  const [tab, setTab] = useState<"requests" | "users" | "invites">("requests");
  if (!user) return <Navigate to="/login" replace />;
  if (user.role !== "owner") return <Navigate to="/" replace />;
  return (
    <main>
      <div className="tabs">
        {(["requests", "users", "invites"] as const).map((k) => (
          <button key={k} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>{t(k)}</button>
        ))}
      </div>
      <div className="card">{tab === "requests" ? <Requests /> : tab === "users" ? <Users /> : <Invites />}</div>
    </main>
  );
}

function useList<T>(load: () => Promise<T[]>) {
  const [rows, setRows] = useState<T[]>([]);
  const reload = () => load().then(setRows).catch(() => setRows([]));
  useEffect(() => { reload(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return { rows, reload };
}

function Requests() {
  const { t } = useI18n();
  const { rows, reload } = useList(() => api.requests().then((r) => r.requests));
  const [link, setLink] = useState(""); const [copied, setCopied] = useState(false);
  if (!rows.length) return <p>{t("none")}</p>;
  return (<>
    {link && <div className="linkbox"><input readOnly value={link} onFocus={(e) => e.target.select()} />
      <button onClick={() => { navigator.clipboard?.writeText(link); setCopied(true); }}>{copied ? t("copied") : t("tgLinkCopy")}</button></div>}
    {link && <p className="hint">{t("tgLinkReady")}</p>}
    <table><thead><tr><th>{t("name")}</th><th>{t("email")}</th><th>{t("status")}</th><th></th></tr></thead>
      <tbody>{rows.map((r) => (
        <tr key={r.id}><td>{r.name}{r.telegram ? " ✈" : ""}</td><td>{r.email}</td><td>{t(r.status as "pending")}</td>
          <td>{r.status === "pending" && <>
            <button className="sm" onClick={async () => { const d = await api.decide(r.id, "approve"); if (d.link) { setLink(d.link); setCopied(false); } reload(); }}>{t("approve")}</button>{" "}
            <button className="sm danger" onClick={async () => { await api.decide(r.id, "reject"); reload(); }}>{t("reject")}</button>
          </>}</td></tr>))}
      </tbody></table>
  </>);
}

function Users() {
  const { t } = useI18n();
  const { rows, reload } = useList(() => api.users().then((r) => r.users));
  return (
    <table><thead><tr><th>{t("name")}</th><th>{t("email")}</th><th>{t("role")}</th><th>{t("status")}</th><th></th></tr></thead>
      <tbody>{rows.map((u) => (
        <tr key={u.id}><td>{u.name}</td><td>{u.email}</td><td>{u.role}</td><td>{u.active ? t("active") : t("disabled")}</td>
          <td>{u.role === "member" && <button className="sm" onClick={async () => { await api.setActive(u.id, !u.active); reload(); }}>{u.active ? t("disable") : t("enable")}</button>}</td></tr>))}
      </tbody></table>
  );
}

export function Invites() {
  const { t } = useI18n();
  const { rows, reload } = useList(() => api.invites().then((r) => r.invites));
  const [email, setEmail] = useState(""); const [link, setLink] = useState(""); const [copied, setCopied] = useState(false);
  const { busy, error, submit } = useSubmit(async () => { setLink((await api.createInvite(email)).link); setCopied(false); setEmail(""); reload(); });
  return (
    <>
      <form onSubmit={submit}>
        <div className="row"><div><label>{t("inviteEmailOpt")}</label>
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} /></div>
          <button disabled={busy}>{t("newInvite")}</button></div>
        {error && <div className="msg err">{error}</div>}
      </form>
      {link && <div className="linkbox"><input readOnly value={link} onFocus={(e) => e.target.select()} />
        <button onClick={() => { navigator.clipboard?.writeText(link); setCopied(true); }}>{copied ? t("copied") : t("copy")}</button></div>}
      {rows.length > 0 && <table style={{ marginTop: 16 }}><thead><tr><th>{t("email")}</th><th>{t("expires")}</th><th>{t("used")}</th></tr></thead>
        <tbody>{rows.map((i) => <tr key={i.id}><td>{i.email ?? "—"}</td><td>{fmt(i.expires_at)}</td><td>{i.used_at ? fmt(i.used_at) : "—"}</td></tr>)}</tbody></table>}
    </>
  );
}

export function App() {
  const [user, setUser] = useState<User | null>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => { api.me().then((r) => setUser(r.user)).catch(() => {}).finally(() => setReady(true)); }, []);
  if (!ready) return null;
  return (
    <AuthCtx.Provider value={{ user, setUser }}>
      <Shell>
        <Suspense fallback={null}><Routes>
          <Route path="/" element={<Home />} />
          <Route path="/login" element={<Login />} />
          <Route path="/request" element={<RequestAccess />} />
          <Route path="/register" element={<Register />} />
          <Route path="/m/:slug" element={<Meeting />} />
          <Route path="/admin" element={<Admin />} />
          <Route path="/account" element={<AccountRoute />} />
          <Route path="/tg" element={<TgApp />} />
          <Route path="/egress/:slug/:rec" element={<EgressPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes></Suspense>
      </Shell>
    </AuthCtx.Provider>
  );
}
