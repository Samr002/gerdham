import { useEffect, useState } from "react";
import { api, ApiError, type User } from "./api";
import { useI18n } from "./i18n";
import { Invites, useAuth, useSubmit } from "./App";
import { tgInitData, tgOpenLink, tgReady } from "./tg";

// Telegram Mini App: the same account, a phone-first UI. Owner sees management tabs, everyone sees their meetings.
type Tab = "requests" | "users" | "invites" | "meetings" | "account";
const ICON: Record<Tab, string> = { requests: "📥", users: "👥", invites: "🔗", meetings: "🎥", account: "👤" };

export function TgApp() {
  const { t, lang, setLang } = useI18n(); const { user, setUser } = useAuth();
  const [state, setState] = useState<"loading" | "ok" | "nolaunch" | "notlinked" | "error">(user ? "ok" : "loading");
  const [tab, setTab] = useState<Tab | null>(null);
  const [pending, setPending] = useState(0);
  const owner = user?.role === "owner";

  useEffect(() => {
    tgReady();
    document.body.classList.add("tg");
    if (user) return;
    const init = tgInitData();
    if (!init) { setState("nolaunch"); return; }
    api.telegramLogin(init).then((r) => { setUser(r.user); setState("ok"); })
      .catch((e) => setState(e instanceof ApiError && e.code === "telegram_not_linked" ? "notlinked" : "error"));
    return () => document.body.classList.remove("tg");
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (state !== "ok" || !user) return;
    setTab((cur) => cur ?? (owner ? "requests" : "meetings"));
    if (owner) api.requests().then((r) => setPending(r.requests.filter((x) => x.status === "pending").length)).catch(() => {});
  }, [state, user, owner]);

  if (state !== "ok" || !user || !tab) {
    return (
      <div className="tgshell"><div className="tgcenter">
        <img src="/gerdham-icon.svg" alt="" />
        <h1>{t("appName")}</h1>
        {state === "loading" && <p>{t("tgLoading")}</p>}
        {state === "nolaunch" && <p>{t("tgNoLaunch")}</p>}
        {state === "notlinked" && <p>{t("tgNotLinked")}</p>}
        {state === "error" && <p>{t("err.error" as never) || "Error"}</p>}
        {state !== "loading" && <button onClick={() => tgOpenLink(location.origin)}>{t("tgOpenSite")}</button>}
      </div></div>
    );
  }
  const tabs: Tab[] = owner ? ["requests", "users", "invites", "meetings"] : ["meetings", "account"];
  const label = (k: Tab) => k === "meetings" ? t("tgMeetings") : k === "account" ? t("account") : t(k);
  return (
    <div className="tgshell">
      <header className="tghead">
        <div className="tgav">{user.name.slice(0, 1).toUpperCase()}</div>
        <div className="tgwho"><b>{user.name}</b><span>{owner ? t("tgOwner") : t("tgMember")}</span></div>
        <button className="sm lang" onClick={() => setLang(lang === "en" ? "fa" : "en")}>{lang === "en" ? "فارسی" : "EN"}</button>
      </header>
      <main className="tgmain">
        {tab === "requests" && <TgRequests onChange={(n) => setPending(n)} />}
        {tab === "users" && <TgUsers />}
        {tab === "invites" && <div className="card"><Invites /></div>}
        {tab === "meetings" && <TgMeetings />}
        {tab === "account" && <TgAccount user={user} />}
      </main>
      <nav className="tgnav">
        {tabs.map((k) => (
          <button key={k} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>
            <span className="ic">{ICON[k]}{k === "requests" && pending > 0 && <i className="bd">{pending}</i>}</span>
            <span>{label(k)}</span>
          </button>
        ))}
      </nav>
    </div>
  );
}

function TgRequests({ onChange }: { onChange: (pending: number) => void }) {
  const { t } = useI18n();
  const [rows, setRows] = useState<Awaited<ReturnType<typeof api.requests>>["requests"]>([]);
  const [link, setLink] = useState(""); const [copied, setCopied] = useState(false); const [busy, setBusy] = useState(0);
  const load = () => api.requests().then((r) => { setRows(r.requests); onChange(r.requests.filter((x) => x.status === "pending").length); }).catch(() => {});
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const decide = async (id: number, action: "approve" | "reject") => {
    setBusy(id);
    try { const d = await api.decide(id, action); if (d.link) { setLink(d.link); setCopied(false); } } finally { setBusy(0); load(); }
  };
  return (
    <>
      {link && <div className="card okbox"><p>{t("tgLinkReady")}</p>
        <div className="linkbox"><input readOnly value={link} onFocus={(e) => e.target.select()} />
          <button onClick={() => { navigator.clipboard?.writeText(link); setCopied(true); }}>{copied ? t("copied") : t("tgLinkCopy")}</button></div></div>}
      {rows.length === 0 && <p className="muted">{t("tgNoRequests")}</p>}
      {rows.map((r) => (
        <div className="item" key={r.id}>
          <div className="top"><b>{r.name}</b>
            <span className={`pill ${r.status}`}>{t(r.status as "pending")}</span></div>
          <div className="sub">{r.email}</div>
          <div className="meta"><span className="tag">{r.telegram ? "✈ " + t("viaTelegram") : "🌐 " + t("viaWeb")}</span><span>{new Date(r.created_at * 1000).toLocaleString()}</span></div>
          {r.status === "pending" && <div className="acts">
            <button className="ok" disabled={busy === r.id} onClick={() => decide(r.id, "approve")}>✅ {t("approve")}</button>
            <button className="danger" disabled={busy === r.id} onClick={() => decide(r.id, "reject")}>❌ {t("reject")}</button></div>}
        </div>))}
    </>
  );
}

function TgUsers() {
  const { t } = useI18n();
  const [rows, setRows] = useState<Awaited<ReturnType<typeof api.users>>["users"]>([]);
  const load = () => api.users().then((r) => setRows(r.users)).catch(() => {});
  useEffect(() => { load(); }, []);
  return (
    <>
      <p className="muted">{rows.filter((u) => u.active).length} {t("active")} · {rows.length} {t("users")}</p>
      {rows.map((u) => (
        <div className={`item ${u.active ? "" : "off"}`} key={u.id}>
          <div className="top"><div className="tgav sm">{u.name.slice(0, 1).toUpperCase()}</div>
            <div className="grow"><b>{u.name}</b><div className="sub">{u.email}</div></div>
            {u.role === "member" && <button className="sm" onClick={async () => { await api.setActive(u.id, !u.active); load(); }}>{u.active ? t("disable") : t("enable")}</button>}</div>
          <div className="meta"><span className="tag">{u.role === "owner" ? t("tgOwner") : t("tgMember")}</span>
            {u.telegram && <span className="tag">✈ {t("telegramLinked")}</span>}
            {!u.active && <span className="tag bad">{t("disabled")}</span>}</div>
        </div>))}
    </>
  );
}

function TgMeetings() {
  const { t } = useI18n();
  const [title, setTitle] = useState("");
  const [rows, setRows] = useState<Awaited<ReturnType<typeof api.meetings>>["meetings"]>([]);
  const [copied, setCopied] = useState("");
  const load = () => api.meetings().then((r) => setRows(r.meetings)).catch(() => {});
  useEffect(() => { load(); }, []);
  const { busy, error, submit } = useSubmit(async () => { const r = await api.createMeeting(title); setTitle(""); await load(); tgOpenLink(`${location.origin}/m/${r.slug}`); });
  return (
    <>
      <form className="card" onSubmit={submit}>
        <label>{t("meetingTitle")}</label>
        <input value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={120} />
        <button className="primary" disabled={busy}>{t("newMeeting")}</button>
        {error && <div className="msg err">{error}</div>}
      </form>
      {rows.length === 0 && <p className="muted">{t("tgNoMeetings")}</p>}
      {rows.map((m) => (
        <div className="item" key={m.slug}>
          <div className="top"><b>{m.title}</b>{m.ended && <span className="pill rejected">{t("ended")}</span>}</div>
          <div className="meta"><span>{new Date(m.created_at * 1000).toLocaleString()}</span></div>
          <div className="acts">
            {!m.ended && <button className="ok" onClick={() => tgOpenLink(`${location.origin}/m/${m.slug}`)}>🎥 {t("tgOpenBrowser")}</button>}
            <button onClick={() => { navigator.clipboard?.writeText(`${location.origin}/m/${m.slug}`); setCopied(m.slug); }}>{copied === m.slug ? t("copied") : t("copyLink")}</button></div>
        </div>))}
    </>
  );
}

function TgAccount({ user }: { user: User }) {
  const { t } = useI18n();
  return (
    <div className="card">
      <h2>{user.name}</h2>
      <p className="sub">{user.email}</p>
      <p className="muted">{t("tgPasswordNote")}</p>
      <button onClick={() => tgOpenLink(`${location.origin}/account`)}>{t("tgSetPw")}</button>
    </div>
  );
}
